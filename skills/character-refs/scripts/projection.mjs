#!/usr/bin/env node
// projection.mjs —— 单卡投影对象（P2）。
//
// 问题：参考图集卡原先的 source 是 asset.json›layers，只能挂到 face/hair/build/skin/backCue，
// 而 identity 没声明、outfit.top/bottom/details 住在 outfits.<id>.*，跨不过去——8 个输入槽只看到 4 个。
//
// 解：asset.json 里维护一份 cardProjection（8 槽 + 背面线索 + 画风），画布节点挂它。
//   - 建资产时 mirror：真实字段 → 投影
//   - 画布改完（canvas_pull 写进投影）后跑 reconcile：投影 → 真实字段，再重新 mirror
//   - 双向靠 __realHash 判定：投影记录的 hash 与当前真实字段一致 → 说明真实字段没动过，
//     差异只可能来自画布（提升投影）；不一致 → 真实字段被直接改过（以真实为准，镜像覆盖投影，并告警）。
import { createHash } from 'node:crypto'

const H = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16)
const S = (x) => (x == null ? '' : String(x))

/** 默认四个细节槽（与 core.DETAIL_SLOTS 一致；这里不 import，避免循环依赖）。 */
export const DEFAULT_SLOTS = ['hair', 'neck', 'sleeve', 'feet']
const SLOT_KEY = { hair: 'detailHair', neck: 'detailNeck', sleeve: 'detailSleeve', feet: 'detailFeet' }

/** 真实字段的指纹：任何一项变了，投影就该重新镜像。 */
export function realHashOf(asset, oid = 'default') {
  const L = asset?.layers ?? {}
  const o = asset?.outfits?.[oid] ?? {}
  const details = (o.details ?? []).map((d) => [String(d?.slot ?? d?.id ?? ''), S(d?.en)])
  return H([
    oid,
    S(L?.identity?.en), S(L?.face?.en), S(L?.hair?.en), S(L?.build?.en), S(L?.skin?.en), S(L?.backCue?.en),
    S(o?.top?.en), S(o?.bottom?.en), details,
  ])
}

/** 真实字段 → 投影（平面字符串，便于画布编辑）。 */
export function buildProjection(asset, oid = 'default') {
  const L = asset?.layers ?? {}
  const o = asset?.outfits?.[oid] ?? {}
  const pick = (slot) => S((o.details ?? []).find((d) => d?.slot === slot)?.en)
  return {
    identity: S(L?.identity?.en),
    age: L?.identity?.age ?? null,
    gender: L?.identity?.gender ?? null,
    face: S(L?.face?.en),
    hair: S(L?.hair?.en),
    build: S(L?.build?.en),
    skin: S(L?.skin?.en),
    backCue: S(L?.backCue?.en),
    top: S(o?.top?.en),
    bottom: S(o?.bottom?.en),
    detailHair: pick('hair'),
    detailNeck: pick('neck'),
    detailSleeve: pick('sleeve'),
    detailFeet: pick('feet'),
    __realHash: realHashOf(asset, oid),
  }
}

const setEn = (obj, en) => { obj.en = en; return obj }

/** 投影 → 真实字段。返回变更的字段名列表。 */
export function applyProjection(asset, oid = 'default') {
  const p = asset?.cardProjection
  if (!p) throw new Error('asset.json 没有 cardProjection，先跑 card-sync')
  const before = buildProjection(asset, oid)
  const L = (asset.layers ??= {})
  for (const k of ['identity', 'face', 'hair', 'build', 'skin', 'backCue']) {
    if (typeof p[k] !== 'string' || !p[k].trim()) continue
    L[k] = setEn(L[k] ?? { en: '', text: '' }, p[k].trim())
  }
  const o = asset.outfits?.[oid]
  if (!o) throw new Error(`没有造型 ${oid}`)
  for (const k of ['top', 'bottom']) {
    if (typeof p[k] !== 'string' || !p[k].trim()) continue
    o[k] = setEn(o[k] ?? { en: '', text: '' }, p[k].trim())
  }
  // 细节：四个默认槽按投影重建，自定义槽原样保留
  const custom = (o.details ?? []).filter((d) => d?.slot === 'custom')
  const next = []
  for (const slot of DEFAULT_SLOTS) {
    const en = S(p[SLOT_KEY[slot]]).trim()
    if (en) next.push({ slot, en, text: (o.details ?? []).find((d) => d?.slot === slot)?.text ?? '' , source: 'inferred' })
  }
  o.details = [...next, ...custom]
  const after = buildProjection(asset, oid)
  const keys = ['identity', 'face', 'hair', 'build', 'skin', 'backCue', 'top', 'bottom', 'detailHair', 'detailNeck', 'detailSleeve', 'detailFeet']
  return keys.filter((k) => S(before[k]) !== S(after[k]))
}

/**
 * 双向对账。
 * @returns {{ direction: 'created'|'mirrored'|'promoted'|'conflict', changed: string[] }}
 */
export function reconcile(asset, oid = 'default', { prefer = null } = {}) {
  const proj = asset.cardProjection
  const fresh = buildProjection(asset, oid)
  if (!proj) { asset.cardProjection = fresh; return { direction: 'created', changed: [] } }
  if (proj.__realHash === fresh.__realHash) {
    // 真实字段自上次镜像后没动过 → 差异只可能来自画布
    const changed = applyProjection(asset, oid)
    asset.cardProjection = buildProjection(asset, oid)
    return { direction: 'promoted', changed }
  }
  // 真实字段被直接改过（或投影过期）
  const projectionDiffers = ['face', 'hair', 'build', 'skin', 'top', 'bottom', 'detailHair', 'detailNeck', 'detailSleeve', 'detailFeet']
    .some((k) => S(proj[k]) !== S(fresh[k]))
  if (projectionDiffers && prefer !== 'real') {
    if (prefer === 'canvas') {
      const changed = applyProjection(asset, oid)
      asset.cardProjection = buildProjection(asset, oid)
      return { direction: 'promoted', changed }
    }
    return { direction: 'conflict', changed: [] }
  }
  asset.cardProjection = fresh
  return { direction: 'mirrored', changed: [] }
}

/** 供 CLI 打印。 */
export function describeReconcile(r) {
  switch (r.direction) {
    case 'created': return '✓ 已生成 cardProjection（8 槽投影）'
    case 'mirrored': return '✓ 真实字段 → 投影（镜像）'
    case 'promoted': return `✓ 投影 → 真实字段（画布改动已落地：${r.changed.join('、')}）`
    case 'conflict': return '✗ 冲突：投影和真实字段都被改过。用 --prefer canvas 保留画布改动，或 --prefer real 以文件为准'
    default: return r.direction
  }
}
