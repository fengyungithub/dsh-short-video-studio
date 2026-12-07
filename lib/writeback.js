/**
 * lib/writeback.js —— 字段回写（P3：从路由里抽出来）
 *
 * `/canvas/node/:id/fields` 与 `POST /canvas/commit (op=fields)` 共用这一份逻辑：
 *   · 只写 fields 声明为 editable 的字段；
 *   · baseHash 与 JSON 当前值不一致 → 409（force 才覆盖）；
 *   · 写成功 → 更新 source.baseRev / params.base / dirty / audit；
 *   · 带 ctxId → 盖 authoredWith（不存在的 ctxId 直接拒）。
 *
 * 只做内存修改 + 写数据集文件；project.json 由调用方 saveProject（保持串行化）。
 * 返回结构带 status，调用方负责转成 HTTP 响应。
 */

import { datasetOf, readDataset, writeDataset, getPath, setPath, hashValueV2, baseMatches } from './dataset.js'
import { sameValue } from './canvas-plan.js'

/**
 * @returns {{ok:true, changed:boolean, node:object, wroteBack?:object, authoredWith?:object}
 *          |{ok:false, status:number, error:string, conflict?:object, conflicts?:object[]}}
 */
export function writeNodeFields(project, root, { nodeId, changes, force = false, ctxId = '' } = {}) {
  const fail = (status, error, extra = {}) => ({ ok: false, status, error, ...extra })
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return fail(400, 'changes 必须是 {字段key: 新值} 对象')
  const id = String(nodeId || '')
  const node = (project?.nodes || []).find((n) => n.id === id)
  if (!node) return fail(404, 'node not found')
  const entry = ctxId ? project?.ctxLedger?.[ctxId] : null
  if (ctxId && !entry) return fail(400, `ctxId 不存在或已过期：${ctxId}`)
  // ctxId 必须属于该节点：拿 A 卡的上下文给 B 卡盖章会让 B 的 prompt-review 张冠李戴。
  if (ctxId && entry.nodeId && String(entry.nodeId) !== node.id) {
    return fail(400, `ctxId 不属于该节点（ctx 属于 ${entry.nodeId}，当前 ${node.id}）`)
  }
  const src = node.params?.source
  if (!src?.dataset || !src.path) return fail(400, '该节点没有数据坐标（source.dataset/path）')
  const ds = datasetOf(project, src.dataset)
  if (!ds) return fail(400, `数据集未注册：${src.dataset}（先用 canvas_apply 投影一次）`)
  const read = readDataset(root, ds)
  if (!read.ok) return fail(400, read.error)
  const sourceAt = getPath(read.json, src.path)
  if (!sourceAt.ok || !sourceAt.value || typeof sourceAt.value !== 'object') {
    return fail(400, `路径取不到：${sourceAt.reason || src.path}`)
  }
  const fields = Array.isArray(node.params?.fields) ? node.params.fields : []
  const plan = []
  const conflicts = []
  const dirtyCleared = []
  for (const [key, value] of Object.entries(changes)) {
    const f = fields.find((x) => x.key === key)
    if (!f) return fail(400, `未知字段：${key}`)
    if (f.editable !== true) return fail(400, `字段不可编辑：${key}`)
    if (!f.path) return fail(400, `字段没有数据坐标：${key}`)
    const got = getPath(sourceAt.value, f.path)
    if (!got.ok) return fail(400, `字段路径取不到：${f.path}`)
    const oldHash = node.params?.base?.[key]?.hash
    if (!force && oldHash && !baseMatches(oldHash, got.value)) {
      conflicts.push({ field: key, base: oldHash, canvas: value, json: got.value })
      continue
    }
    // 与 JSON 当前值相同 → 不是一次真实写入（不计 changed、不重写数据集/audit）；
    // 但如果还挂着 dirty，必须顺手清掉，否则投影会一直保留被钉住的画布值。
    if (sameValue(got.value, value)) {
      if ((node.params?.dirty || []).includes(key)) {
        node.params.dirty = node.params.dirty.filter((x) => x !== key)
        dirtyCleared.push(key)
      }
      continue
    }
    plan.push({ key, value, path: f.path })
  }
  if (conflicts.length) {
    return fail(409, 'JSON 侧已变化，需人工确认', { conflict: conflicts[0], conflicts })
  }
  for (const p of plan) {
    if (!sameValue(getPath(sourceAt.value, p.path).value, p.value)) setPath(sourceAt.value, p.path, p.value)
    if (!node.params.values) node.params.values = {}
    node.params.values[p.key] = p.value
    if (!node.params.base) node.params.base = {}
    node.params.base[p.key] = { hash: hashValueV2(p.value), rev: (Number(ds.rev) || 0) + 1 }
    node.params.dirty = (node.params.dirty || []).filter((f) => f !== p.key)
  }
  if (!plan.length) return { ok: true, changed: false, node, ...(dirtyCleared.length ? { dirtyCleared } : {}) }

  // 参考图集：layers 改了，先在本节点版本记录上标「待重出」；下次 plan/apply 会算真实状态。
  if (node.params?.meta?.assetType === 'character-refs' && Array.isArray(node.params?.values?.catalog)) {
    node.params.values.catalog = node.params.values.catalog.map((v) => ({ ...v, stale: true, staleText: ' ｜ 待重出' }))
  }
  if (ctxId) node.params.authoredWith = { ctxId, at: Date.now(), inputs: entry.inputs }
  else if (node.params?.needs) {
    // 没带 ctxId 是人工编辑：保留上一次 authoredWith（它记的是「提示词当初依据的上游」），
    // 只标 promptEdited，让 prompt-review 仍可比较；不再把 authoredWith 清成 null。
    node.params.promptEdited = true
  }

  const w = writeDataset(root, project, src.dataset, read.json)
  if (!w.ok) return fail(500, w.error)
  node.params.source = { ...src, baseRev: w.rev }
  for (const p of plan) node.params.base[p.key] = { hash: hashValueV2(p.value), rev: w.rev }
  if (!Array.isArray(project.audit)) project.audit = []
  project.audit.push({
    at: new Date().toISOString(), kind: 'field-writeback', nodeId: node.id,
    dataset: src.dataset, path: src.path, fields: plan.map((p) => p.key), rev: w.rev,
  })
  return {
    ok: true,
    changed: true,
    node,
    wroteBack: { dataset: src.dataset, path: src.path, rev: w.rev, fields: plan.map((p) => p.key) },
    ...(ctxId ? { authoredWith: node.params.authoredWith } : {}),
    ...(dirtyCleared.length ? { dirtyCleared } : {}),
    // 半写回滚：project.json 保存失败时，调用方用这份旧文本把数据集还原。
    rollback: { abs: read.abs, text: read.text },
  }
}
