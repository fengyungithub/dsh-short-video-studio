/**
 * lib/canvas-plan.js —— skill 产出的 canvas-plan.json 的解析、校验与节点构造
 *
 * 设计（见 docs/canvas-first-projection-design.md）：
 *   - **解析归 skill，寻址归插件**：plan 已经把 values/source/fields 具体化；
 *     插件只校验、按 JSON Pointer 读基线、构造节点规格，不认识任何片型。
 *   - 这里不写 project.json、不落盘，只做纯计算 + 受控读取；
 *     真正写节点仍走 putNodeInProject / canvas_put。
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { FIELD_TYPES, canonicalKind } from './canvas-api.js'
import { getPath, hashFile, hashValue, hashValueV2, baseMatches, resolveInside, stableStringify } from './dataset.js'

export const PLAN_SCHEMA_VERSION = 1

/** 深度相等（对象键序无关）；用于字段三方比较。 */
export function sameValue(a, b) {
  return stableStringify(a) === stableStringify(b)
}

function readJsonFile(abs) {
  try {
    return { ok: true, json: JSON.parse(readFileSync(abs, 'utf8')), text: readFileSync(abs, 'utf8') }
  } catch (error) {
    return { ok: false, error: `JSON 读取/解析失败：${abs} — ${error?.message || error}` }
  }
}

/** 工作区内相对路径 → 绝对路径（绝对路径也接受，但必须仍在 root 内）。 */
export function resolvePlanPath(root, p) {
  const raw = String(p || '').trim()
  if (!raw) return { error: '路径为空' }
  if (isAbsolute(raw)) {
    const rel = relative(resolve(root), resolve(raw))
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { error: `路径越界：${raw}` }
    return { abs: resolve(raw), rel: rel.split(sep).join('/') }
  }
  const abs = resolveInside(root, raw)
  if (!abs) return { error: `路径越界：${raw}` }
  return { abs, rel: raw.replace(/^[/\\]+/, '').split(sep).join('/') }
}

/** 读 plan 文件。 */
export function loadPlanFile(root, planPath) {
  const r = resolvePlanPath(root, planPath)
  if (r.error) return { ok: false, error: r.error }
  if (!existsSync(r.abs)) return { ok: false, error: `plan 文件不存在：${planPath}` }
  const parsed = readJsonFile(r.abs)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  return { ok: true, plan: parsed.json, abs: r.abs, rel: r.rel }
}

/** 简单 glob（只支持 `*`，与 apply-canvas-spec 的约定一致），在 baseDir 与 reports/ 下查找。 */
export function findPageFile(root, baseDir, globs) {
  const dirs = [baseDir, join(baseDir, 'reports')]
  for (const g of Array.isArray(globs) ? globs : []) {
    const raw = String(g || '').trim()
    if (!raw) continue
    // 显式路径：直接检查
    if (!raw.includes('*')) {
      const hit = resolveInside(root, raw)
      if (hit && existsSync(hit)) return { file: relative(resolve(root), hit).split(sep).join('/') }
      for (const dir of dirs) {
        const p = join(dir, raw)
        if (existsSync(p)) return { file: relative(resolve(root), p).split(sep).join('/') }
      }
      continue
    }
    const re = new RegExp('^' + raw.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
    for (const dir of dirs) {
      if (!existsSync(dir)) continue
      try {
        const hit = readdirSync(dir).find((f) => re.test(f))
        if (hit) return { file: relative(resolve(root), join(dir, hit)).split(sep).join('/') }
      } catch { /* 目录不可读就跳过 */ }
    }
  }
  return null
}

/** 取 JSON 对象里的相对字段值（field.path 相对于 source.path）。 */
export function readFieldValue(json, sourcePath, fieldPath) {
  const base = getPath(json, sourcePath)
  if (!base.ok) return { ok: false, reason: `source.path 取不到：${base.reason}` }
  const target = fieldPath ? getPath(base.value, fieldPath) : { ok: true, value: base.value }
  if (!target.ok) return { ok: false, reason: `字段路径取不到：${target.reason}` }
  return { ok: true, value: target.value }
}

/**
 * 校验 plan 的结构（不读数据集内容）。
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validatePlan(plan) {
  const errors = []
  const warnings = []
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return { errors: ['plan 必须是对象'], warnings }
  if (plan.schemaVersion !== PLAN_SCHEMA_VERSION) errors.push(`schemaVersion 必须是 ${PLAN_SCHEMA_VERSION}`)
  if (!String(plan.skill || '').trim()) errors.push('缺 skill')
  if (!plan.dataset || !String(plan.dataset.name || '').trim() || !String(plan.dataset.path || '').trim()) {
    errors.push('缺 dataset.name / dataset.path')
  }
  if (!Array.isArray(plan.nodes) || !plan.nodes.length) errors.push('nodes 必须是非空数组')
  const keys = new Set()
  for (const [i, n] of (plan.nodes || []).entries()) {
    const at = `nodes[${i}]`
    if (!n || typeof n !== 'object') { errors.push(`${at} 必须是对象`); continue }
    const key = String(n.key || '').trim()
    if (!key) errors.push(`${at} 缺 key`)
    else if (keys.has(key)) errors.push(`${at} key 重复：${key}`)
    else keys.add(key)
    const kind = canonicalKind(n.kind)
    if (!['text', 'entity', 'table', 'image', 'video', 'audio', 'page'].includes(kind)) {
      errors.push(`${at} kind 不支持：${n.kind}`)
    }
    if (!String(n.title || '').trim()) errors.push(`${at} 缺 title`)
    if (!String(n.group || '').trim()) warnings.push(`${at} 缺 group（会落 ungrouped）`)
    if (kind === 'entity') {
      if (!Array.isArray(n.fields)) errors.push(`${at} entity 需要 fields 数组`)
      else {
        const fkeys = new Set()
        for (const [j, f] of n.fields.entries()) {
          const fat = `${at}.fields[${j}]`
          if (!f || typeof f !== 'object') { errors.push(`${fat} 必须是对象`); continue }
          if (!String(f.key || '').trim()) errors.push(`${fat} 缺 key`)
          else if (fkeys.has(f.key)) errors.push(`${fat} key 重复：${f.key}`)
          else fkeys.add(f.key)
          if (!FIELD_TYPES.includes(String(f.type))) errors.push(`${fat} 字段类型不支持：${f.type}`)
          // media/mediaList 是附件字段，可以没有 JSON 源路径；其余非派生字段必须有 path
          if (!['derived', 'media', 'mediaList', 'refMedia', 'list'].includes(String(f.type)) && !String(f.path || '').trim()) errors.push(`${fat} 缺 path`)
        }
      }
    }
    if (kind === 'page') {
      const hasReport = Array.isArray(n.page?.report?.blocks) && n.page.report.blocks.length > 0
      const file = n.page?.file || n.page?.globs || hasReport
      if (!file) errors.push(`${at} page 需要 page.file / page.globs / page.report`)
    }
  }
  return { errors, warnings }
}

/**
 * 根据 plan + 数据集 JSON 构造一个节点的写入规格。
 * 只做纯计算；page 的 HTML 落地由调用方处理。
 *
 * @returns {{ ok:true, spec, conflicts:Array } | { ok:false, error }}
 */
export function buildNodeSpec(planNode, { json, datasetName, datasetRev }) {
  const kind = canonicalKind(planNode.kind)
  const sourcePath = planNode.source?.path
  // 媒体节点（image / video / audio）：没有数据坐标，内容就是 path/media。
  // 之前 validatePlan 放行这几种 kind，但构造器不认识它们 → 投影出没有 media 的空节点。
  if (kind === 'image' || kind === 'video' || kind === 'audio') {
    const media = String(planNode.path || planNode.media || '').trim()
    if (!media) return { ok: false, error: `节点 ${planNode.key}（${kind}）缺 path/media` }
    return {
      ok: true,
      spec: {
        kind,
        title: String(planNode.title),
        group: String(planNode.group || 'ungrouped'),
        key: String(planNode.key),
        layout: '',
        source: null,
        fields: [],
        values: planNode.values && typeof planNode.values === 'object' ? { ...planNode.values } : {},
        base: {},
        derived: {},
        media,
        meta: { ...(planNode.meta || {}), planKey: String(planNode.key) },
        dependsOn: Array.isArray(planNode.dependsOn) ? planNode.dependsOn.map(String) : [],
      },
      conflicts: [],
    }
  }
  // text 节点可以没有数据坐标（自由文本）；entity 的附件字段也可以没有（如参考图集）
  if (!sourcePath && kind !== 'text' && kind !== 'entity') return { ok: false, error: `节点 ${planNode.key} 缺 source.path` }
  if (!sourcePath && kind === 'entity') {
    const fields = (planNode.fields || []).map((f) => {
      if (!['derived', 'media', 'mediaList', 'refMedia', 'list'].includes(String(f.type))) {
        return { ...f, error: `无 source 的 entity 只允许 media/mediaList/derived 字段：${f.key}` }
      }
      return {
        key: String(f.key), label: String(f.label || f.key), type: String(f.type),
        path: '', editable: f.editable === true,
        ...(Number.isInteger(f.rows) ? { rows: f.rows } : {}),
        ...(Array.isArray(f.options) ? { options: f.options } : {}),
        ...(f.item && typeof f.item === 'object' ? { item: f.item } : {}),
        ...(Array.isArray(f.actions) ? { actions: f.actions } : {}),
        ...(f.derive ? { derive: String(f.derive) } : {}),
      }
    })
    const bad = fields.find((f) => f.error)
    if (bad) return { ok: false, error: `节点 ${planNode.key} 的字段 ${bad.key}：${bad.error}` }
    return {
      ok: true,
      spec: {
        kind: 'entity', editor: 'form', title: String(planNode.title), group: String(planNode.group || 'ungrouped'),
        key: String(planNode.key), layout: planNode.layout ? String(planNode.layout) : 'gallery',
        entityId: planNode.entityId ? String(planNode.entityId) : undefined,
        source: null, fields, values: { ...(planNode.values || {}) }, base: {},
        derived: planNode.derived && typeof planNode.derived === 'object' ? planNode.derived : {},
        data: planNode.data && typeof planNode.data === 'object' ? planNode.data : undefined,
        view: planNode.view && typeof planNode.view === 'object' ? planNode.view : undefined,
        meta: { ...(planNode.meta || {}), planKey: String(planNode.key) },
      },
      conflicts: [],
    }
  }
  if (!sourcePath && kind === 'text') {
    return {
      ok: true,
      spec: {
        kind: 'text', title: String(planNode.title), group: String(planNode.group || 'ungrouped'),
        key: String(planNode.key), layout: '', source: null, fields: [], values: {}, base: {}, derived: {},
        meta: { ...(planNode.meta || {}), planKey: String(planNode.key) },
        content: String(planNode.content ?? planNode.values?.content ?? ''),
      },
      conflicts: [],
    }
  }
  const sourceValue = getPath(json, sourcePath)
  if (!sourceValue.ok || sourceValue.value === null || typeof sourceValue.value !== 'object') {
    return { ok: false, error: `节点 ${planNode.key} 的 source.path 不是对象：${sourceValue.reason || sourcePath}` }
  }
  const values = {}
  const base = {}
  const conflicts = []
  const fields = (planNode.fields || []).map((f) => {
    const fieldPath = f.type === 'derived' ? '' : String(f.path || '')
    const got = fieldPath ? getPath(sourceValue.value, fieldPath) : { ok: true, value: undefined }
    if (fieldPath && !got.ok) return { ...f, error: `字段路径取不到：${got.reason}` }
    const jsonVal = got.value
    const planVal = planNode.values && Object.prototype.hasOwnProperty.call(planNode.values, f.key)
      ? planNode.values[f.key]
      : jsonVal
    // JSON 是真相：字段在 JSON 里存在就以 JSON 为准；plan 的 values 只作缺省/兼容。
    values[f.key] = fieldPath ? jsonVal : planVal
    if (f.editable === true && fieldPath) {
      // v2 是类型安全的；legacyHash 只为与老基线比较（见 mergePlanValues）。
      base[f.key] = { hash: hashValueV2(jsonVal), legacyHash: hashValue(jsonVal), rev: datasetRev || 0 }
    }
    return {
      key: String(f.key),
      label: String(f.label || f.key),
      type: String(f.type),
      path: fieldPath,
      editable: f.editable === true,
      ...(Number.isInteger(f.rows) ? { rows: f.rows } : {}),
      ...(Array.isArray(f.options) ? { options: f.options } : {}),
      ...(f.item && typeof f.item === 'object' ? { item: f.item } : {}),
      ...(Array.isArray(f.actions) ? { actions: f.actions } : {}),
      ...(f.derive ? { derive: String(f.derive) } : {}),
    }
  })
  const badField = fields.find((f) => f.error)
  if (badField) return { ok: false, error: `节点 ${planNode.key} 的字段 ${badField.key}：${badField.error}` }
  for (const k of Object.keys(values)) if (values[k] === undefined) delete values[k]

  const spec = {
    kind,
    editor: kind === 'entity' ? 'form' : '',
    title: String(planNode.title),
    group: String(planNode.group || 'ungrouped'),
    key: String(planNode.key),
    layout: planNode.layout ? String(planNode.layout) : '',
    entityId: planNode.entityId ? String(planNode.entityId) : undefined,
    source: {
      dataset: datasetName,
      path: sourcePath,
      fields: fields.filter((f) => f.editable).map((f) => f.path),
      // 业务身份断言：source.path 现在指向的对象必须仍是这个 id（数组重排/换作品时 fail closed）
      ...(planNode.source?.expectedId ? {
        expectedId: String(planNode.source.expectedId),
        expectedIdField: String(planNode.source.expectedIdField || 'id'),
      } : {}),
    },
    fields,
    values,
    base,
    derived: planNode.derived && typeof planNode.derived === 'object' ? planNode.derived : {},
    data: planNode.data && typeof planNode.data === 'object' ? planNode.data : undefined,
    meta: { ...(planNode.meta || {}), planKey: String(planNode.key), projectedAt: new Date().toISOString() },
    dependsOn: Array.isArray(planNode.dependsOn) ? planNode.dependsOn.map(String) : [],
    template: planNode.template && typeof planNode.template === 'object' && !Array.isArray(planNode.template) ? planNode.template : undefined,
    card: planNode.card && typeof planNode.card === 'object' && !Array.isArray(planNode.card) ? planNode.card : undefined,
    generate: planNode.generate && typeof planNode.generate === 'object' && !Array.isArray(planNode.generate) ? planNode.generate : undefined,
    view: planNode.view && typeof planNode.view === 'object' && !Array.isArray(planNode.view) ? planNode.view : undefined,
    page: kind === 'page' ? { ...(planNode.page || {}) } : undefined,
  }
  return { ok: true, spec, conflicts }
}

/**
 * 新节点 / 干净节点的三方合并。
 * 现有节点（可能有人改）的冲突判定在 lib/index.js 的 apply 流程里做；
 * 这里只负责「按 plan 得到的候选值」。
 */
export function mergePlanValues(node, spec) {
  const fields = spec.fields || []
  const oldValues = node?.params?.values || {}
  const oldBase = node?.params?.base || {}
  const dirty = new Set(Array.isArray(node?.params?.dirty) ? node.params.dirty : [])
  const values = {}
  const base = {}
  const conflicts = []
  for (const f of fields) {
    const key = f.key
    if (f.type === 'derived') { values[key] = spec.derived?.[key]; continue }
    const planVal = spec.values?.[key]
    const canvasVal = oldValues[key]
    const jsonHash = spec.base?.[key]?.hash
    const jsonLegacy = spec.base?.[key]?.legacyHash
    const oldHash = oldBase[key]?.hash
    // 老项目的基线是 v1 哈希；与本次 plan 的 v2 哈希不能直接比，用 legacyHash 兜一层。
    const jsonMatchesOld = Boolean(oldHash) && (jsonHash === oldHash || (jsonLegacy && oldHash === jsonLegacy))
    const dirtyField = dirty.has(key) && oldHash
    if (f.type === 'refMedia') {
      // plan 给的是 `key:<planKey>` 表示「这一轮还没解析」：画布上已有解析好的 id 就保留，
      // 否则分批重投（只投卡片、不带产物节点）会把已解析的 id 打回字面量。
      const isUnresolvedKey = typeof planVal === 'string' && planVal.startsWith('key:')
      if (planVal !== undefined && !isUnresolvedKey) values[key] = planVal
      else if (canvasVal !== undefined) values[key] = canvasVal
      else if (planVal !== undefined) values[key] = planVal
      else delete values[key]
      continue
    }
    if (f.type === 'list' || f.type === 'mediaList' || f.type === 'media') {
      // 只读/展示字段：plan 给了值就跟随 plan；plan 没给（例如运行时生成的 entity media）
      // 就保留画布上已有的值，否则重投会把生成结果抹掉。
      if (planVal !== undefined) values[key] = planVal
      else if (canvasVal !== undefined) values[key] = canvasVal
      else delete values[key]
      continue
    }
    if (f.editable !== true) { values[key] = planVal; continue }
    if (!dirtyField || !oldHash) {
      values[key] = planVal
      base[key] = { hash: jsonHash, rev: 0 }
      continue
    }
    if (jsonMatchesOld) {
      // JSON 没变，人改的值保留（尚未回写）
      values[key] = sameValue(canvasVal, planVal) ? canvasVal : canvasVal
      // 保留旧格式哈希：apply 的 dirty 判定用「旧 base === 新 base」，
      // 若这里升级成 v2，两边永远不相等，dirty 会被误清。
      base[key] = { hash: oldHash, rev: 0 }
      continue
    }
    // JSON 变了，人也改了：同值则视为一致，否则冲突
    if (sameValue(canvasVal, planVal)) {
      values[key] = canvasVal
      base[key] = { hash: jsonHash, rev: 0 }
    } else {
      conflicts.push({ field: key, base: oldHash, canvas: canvasVal, json: planVal })
      values[key] = canvasVal
      base[key] = { hash: oldHash, rev: 0 }
    }
  }
  return { values, base, conflicts }
}

export { hashFile, hashValue }
