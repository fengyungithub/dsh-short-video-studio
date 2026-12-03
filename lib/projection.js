/**
 * lib/projection.js —— values 读时投影（P3 安全版）
 *
 * 目标：`params.values` 不再是第二真相源。读取时按 `source.dataset/path` 从数据集重算；
 * 只有**dirty 字段**（人改过但还没回写）保留画布值，避免吞掉未回写的编辑。
 *
 * 本次只提供只读投影（GET /canvas?values=project），默认读路径不变；
 * 等测试稳定后再考虑把默认读也切过去、退役 canvas_pull。
 */
import { datasetOf, readDataset, getPath } from './dataset.js'

/**
 * @returns {{project:object, stats:{nodes:number, fields:number, dirtyKept:number, errors:number}}}
 */
export function projectValues(project, root) {
  const copy = JSON.parse(JSON.stringify(project || {}))
  const stats = { nodes: 0, fields: 0, dirtyKept: 0, errors: 0 }
  for (const node of (copy.nodes || [])) {
    const src = node.params?.source
    if (!src?.dataset || !src.path) continue
    const fields = Array.isArray(node.params?.fields) ? node.params.fields : []
    if (!fields.length) continue
    const ds = datasetOf(copy, src.dataset)
    if (!ds) { stats.errors += 1; continue }
    const read = readDataset(root, ds)
    if (!read.ok) { stats.errors += 1; continue }
    const at = getPath(read.json, src.path)
    if (!at.ok || !at.value || typeof at.value !== 'object') { stats.errors += 1; continue }
    const dirty = new Set(Array.isArray(node.params?.dirty) ? node.params.dirty : [])
    if (!node.params.values || typeof node.params.values !== 'object') node.params.values = {}
    let touched = false
    for (const f of fields) {
      if (!f?.key || !f.path) continue
      if (dirty.has(String(f.key))) { stats.dirtyKept += 1; continue }
      const got = getPath(at.value, f.path)
      if (!got.ok) continue
      node.params.values[f.key] = got.value
      stats.fields += 1
      touched = true
    }
    if (touched) stats.nodes += 1
  }
  return { project: copy, stats }
}
