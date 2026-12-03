/**
 * lib/projection.js —— values 读时投影（P3）
 *
 * `params.values` 不再是第二真相源：读取时按 `source.dataset/path` 从数据集重算。
 * 只有 **dirty 字段**（人改过但还没回写）保留画布值，避免吞掉未回写的编辑。
 *
 * 失败必须出声：数据集缺失/读取失败/字段路径取不到都进 `failed`，不再静默保留幽灵值。
 */
import { datasetOf, readDataset, getPath, dirtyFieldsOf } from './dataset.js'

/** 节点没有 params.fields 时，用 source.fields（老 text 节点）兜底成字段表。 */
function fieldsOf(node) {
  const fields = Array.isArray(node.params?.fields) ? node.params.fields : null
  if (fields && fields.length) return fields
  const srcFields = Array.isArray(node.params?.source?.fields) ? node.params.source.fields : []
  return srcFields.map((k) => ({ key: String(k).split('.').pop(), path: String(k), editable: true }))
}

function datasetCache(root) {
  const cache = new Map()
  return (ds) => {
    if (cache.has(ds.jsonPath)) return cache.get(ds.jsonPath)
    const read = readDataset(root, ds, { hash: false })
    const entry = read.ok ? { ok: true, json: read.json } : { ok: false, error: read.error }
    cache.set(ds.jsonPath, entry)
    return entry
  }
}

/**
 * 单节点投影。
 * @returns {{values:object, failed:Array<{nodeId:string,dataset?:string,field?:string,reason:string}>}}
 */
export function projectNodeValues(node, project, root, readCache = null) {
  const src = node?.params?.source
  if (!src?.dataset || !src.path) return { values: { ...(node?.params?.values || {}) }, failed: [] }
  const fields = fieldsOf(node)
  if (!fields.length) return { values: { ...(node?.params?.values || {}) }, failed: [] }
  const ds = datasetOf(project, src.dataset)
  if (!ds) return { values: { ...(node?.params?.values || {}) }, failed: [{ nodeId: node.id, dataset: src.dataset, reason: '数据集未注册' }] }
  const read = (readCache || datasetCache(root))(ds)
  if (!read.ok) return { values: { ...(node?.params?.values || {}) }, failed: [{ nodeId: node.id, dataset: src.dataset, reason: read.error }] }
  const at = getPath(read.json, src.path)
  if (!at.ok || !at.value || typeof at.value !== 'object') {
    return { values: { ...(node?.params?.values || {}) }, failed: [{ nodeId: node.id, dataset: src.dataset, reason: `路径取不到：${src.path}` }] }
  }
  // 两套 dirty 模型合并：编辑接口写的 params.dirty + 指纹兜底（dataset.dirtyFieldsOf）。
  const dirty = new Set(Array.isArray(node.params?.dirty) ? node.params.dirty : [])
  for (const f of dirtyFieldsOf(node).dirty) dirty.add(String(f))
  const values = { ...(node.params?.values || {}) }
  const failed = []
  for (const f of fields) {
    if (!f?.key || !f.path) continue
    if (dirty.has(String(f.key))) continue
    const got = getPath(at.value, f.path)
    if (!got.ok) {
      // JSON 里没有这个字段：不能保留旧值（幽灵值），删掉并报告。
      delete values[f.key]
      failed.push({ nodeId: node.id, field: String(f.key), reason: `字段路径取不到：${f.path}` })
      continue
    }
    values[f.key] = got.value
  }
  return { values, failed }
}

/**
 * 整份项目投影（只读，不改入参）。
 * @returns {{project:object, stats:object}}
 */
export function projectValues(project, root) {
  const copy = JSON.parse(JSON.stringify(project || {}))
  const readCache = datasetCache(root)
  const stats = { nodes: 0, fields: 0, dirtyKept: 0, errors: 0, failed: [] }
  for (const node of (copy.nodes || [])) {
    const src = node.params?.source
    if (!src?.dataset || !src.path) continue
    const res = projectNodeValues(node, copy, root, readCache)
    node.params = { ...(node.params || {}) }
    node.params.values = res.values
    if (res.failed.length) {
      stats.errors += res.failed.length
      for (const f of res.failed) if (stats.failed.length < 50) stats.failed.push(f)
    }
    const fields = fieldsOf(node)
    const dirty = new Set([...(Array.isArray(node.params?.dirty) ? node.params.dirty : []), ...dirtyFieldsOf(node).dirty])
    stats.dirtyKept += fields.filter((f) => f?.key && dirty.has(String(f.key))).length
    stats.fields += fields.filter((f) => f?.key && f.path && !dirty.has(String(f.key))).length
    stats.nodes += 1
  }
  if (stats.errors) console.warn(`[canvas] values 投影有 ${stats.errors} 个字段失败（示例：${JSON.stringify(stats.failed[0])}）`)
  return { project: copy, stats }
}
