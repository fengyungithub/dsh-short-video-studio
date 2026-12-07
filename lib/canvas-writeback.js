/**
 * lib/canvas-writeback.js —— 整块「可写回字段」的基线（viewBase）与冲突判定
 *
 * 背景：分镜段卡的 `cuts`、站位卡的 `places/extras/why` 走的是
 * `node.params.data` → JSON 的**整块**回写（`params.view.writeback`），
 * 与 `POST /canvas/node/<id>/fields` 的字段级 CAS 不是同一条路。
 * 没有基线时，旧画布数据、并发编辑或上游重跑都会静默覆盖 JSON。
 *
 * 这里只做纯计算：
 *   - `viewBaseOf(jsonValue, keys)`：记录「上一次同步时」各键的指纹；
 *   - `viewConflicts(node, jsonValue, keys)`：JSON 侧当前值与基线不一致 → 冲突。
 *
 * 基线存在 `node.params.viewBase = { <key>: hash }`，由 `canvas_apply` 在投影时写入，
 * 回写成功后刷新。没有基线的老节点**不拦截**（迁移期），下一次成功回写后自然获得基线。
 */

import { hashValueV2 } from './dataset.js'

const has = (obj, key) => Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key)

/** 从数据对象里取可写回键的基线指纹；取不到的键不记录（避免把「新增键」当冲突）。 */
export function viewBaseOf(jsonValue, keys) {
  const out = {}
  if (!jsonValue || typeof jsonValue !== 'object') return out
  for (const key of Array.isArray(keys) ? keys : []) {
    if (!has(jsonValue, key)) continue
    out[key] = hashValueV2(jsonValue[key])
  }
  return out
}

/**
 * 找出「JSON 侧已经变了」的键。
 * 只对三类键判冲突：有基线、JSON 里存在、画布 data 里也有（否则不是本次要写的键）。
 */
export function viewConflicts(node, jsonValue, keys) {
  const out = []
  const base = node?.params?.viewBase
  const data = node?.params?.data
  if (!base || typeof base !== 'object') return out
  if (!jsonValue || typeof jsonValue !== 'object') return out
  if (!data || typeof data !== 'object') return out
  for (const key of Array.isArray(keys) ? keys : []) {
    if (!has(jsonValue, key) || !has(data, key)) continue
    const recorded = base[key]
    if (!recorded) continue
    if (hashValueV2(jsonValue[key]) === recorded) continue
    out.push({ field: key, reason: 'JSON 侧已变化', json: jsonValue[key], canvas: data[key] })
  }
  return out
}
