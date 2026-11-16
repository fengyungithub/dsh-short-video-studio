/**
 * lib/refine-targets.js — 「目标分辨率」的唯一真相源（`video.refine` 的纯几何层）。
 *
 * 为什么单独一个文件：目标尺寸目前散在 4 处副本（清单 `targets`、`smoke-regenerate.mjs` 的硬编码表、
 * `e2e-b-handoff.mjs` 的 `TARGETS`、skills 文案），加一个目标要改四处、还容易漂。这里把它收敛成
 * **一张表 + 一组纯函数**，runner / 测试 / 脚本都从这里取。
 *
 * 三条口径（详见 `docs/unified-refine-contract.md` §2.7）：
 *   · 交付网格统一 32 对齐（`REFINE_ALIGN`）——与 H3 VAE 16× × DiT patch 2×2 的像素网格一致；
 *   · `fit=keep`  保比例，短边到目标、长边按比例再对齐（1.75:1 源 1080p ⇒ 1920×1088，**不是** 1920×1080）；
 *   · `fit=cover` 交付精确框：`keep` 装得下框就只裁（零重采样），装不下才 fill 到覆盖尺寸再裁。
 *
 * 1080 不是 32 的倍数（1080/32 = 33.75），所以「精确 1080p」只能靠 cover 裁 8 px——这是网格事实，
 * 不是实现偷懒（上游 Open-H3 的 `"1080p": (1088, 1920, 1080)` 也是这么做的）。
 */

import { snapToAlign } from './upscale.js'

/** 交付网格的全局对齐粒度（像素）。见 §2.7。 */
export const REFINE_ALIGN = 32

/** 实现的「尺寸来源」：factor（源×N）/ target（按目标渲染）/ grid（命名网格）。 */
export const REFINE_SIZINGS = ['factor', 'target', 'grid']

/** 分块归属：caller（逐帧独立，外层可切）/ internal（自带跨帧时间窗，外层不切）。 */
export const REFINE_CHUNKINGS = ['caller', 'internal']

/** 裁剪能力：graph（清单自带可注入 ImageCrop）/ builtin（实现内部裁切）/ none（不能裁）。 */
export const REFINE_CROPS = ['graph', 'builtin', 'none']

/** 入口交接物：video（上传源片）/ latent（吃服务端 draft latent）。 */
export const REFINE_INPUTS = ['video', 'latent']

/**
 * 命名目标表。`shortSide` 是「保比例口径的短边」，横竖框（box）是「精确交付框」。
 * 横屏按高度 1080 算，竖屏按宽度 1080 算——这是行业惯例（YouTube/TikTok 都是这么数的）。
 * `2k` 是 `1440p` 的别名（DCI 2K 名义上是 2048 宽，但短剧行业口语里 2k≈1440p 竖屏 1440×2560）。
 */
export const NAMED_TARGETS = Object.freeze({
  '720p': { shortSide: 720, landscape: [1280, 720], portrait: [720, 1280] },
  '1080p': { shortSide: 1080, landscape: [1920, 1080], portrait: [1080, 1920] },
  '1440p': { shortSide: 1440, landscape: [2560, 1440], portrait: [1440, 2560] },
  '2k': { shortSide: 1440, landscape: [2560, 1440], portrait: [1440, 2560], aliasOf: '1440p' },
  '4k': { shortSide: 2160, landscape: [3840, 2160], portrait: [2160, 3840] },
})

/** 目标名的规范写法（大小写不敏感，两侧空白忽略）。 */
export function normalizeTargetLabel(raw) {
  return String(raw ?? '').trim().toLowerCase()
}

/** 方向：竖版（portrait）/ 横版（landscape，含正方）。**注意符号**：`h > w` 才是竖版。 */
export function orientationOf(source) {
  const w = Number(source?.w)
  const h = Number(source?.h)
  if (!(w > 0) || !(h > 0)) throw new Error('refine-target: 源尺寸未知')
  return h > w ? 'portrait' : 'landscape'
}

/** 源片比例（w/h）。 */
export function ratioOf(source) {
  const w = Number(source?.w)
  const h = Number(source?.h)
  if (!(w > 0) || !(h > 0)) throw new Error('refine-target: 源尺寸未知')
  return w / h
}

/**
 * 把调用面的 `target` 归一化成四类请求：
 *   `{kind:'default'}`           不传 ⇒ 用实现声明的默认（清单 `refine.output.default`）
 *   `{kind:'named', label, def}` 720p / 1080p / 1440p / 2k / 4k
 *   `{kind:'box', label, box}`   `"1920x1080"` 或 `{width, height}`
 *   `{kind:'factor', factor}`    `"2x"` / `"4x"`（只对 sizing≠grid 的实现有意义）
 *
 * 非法值**直接抛错**（不静默忽略——静默忽略会让「我要 1080p」变成「实现默认」）。
 */
export function parseTargetRequest(target) {
  if (target === undefined || target === null || target === '') return { kind: 'default', label: '' }
  if (typeof target === 'object' && !Array.isArray(target)) {
    const w = Math.round(Number(target.width ?? target.w))
    const h = Math.round(Number(target.height ?? target.h))
    // 只给一边 = 「按该边收敛、另一边跟比例」（兼容旧 target_width 语义）
    if ((w > 0) !== (h > 0)) {
      return w > 0
        ? { kind: 'edge', label: `w${w}`, edge: { side: 'width', value: w } }
        : { kind: 'edge', label: `h${h}`, edge: { side: 'height', value: h } }
    }
    if (!(w > 0) || !(h > 0)) throw new Error(`refine-target: 目标对象必须给正整数 width/height（实际 ${JSON.stringify(target)}）`)
    return { kind: 'box', label: `${w}x${h}`, box: { w, h } }
  }
  const raw = String(target).trim()

  const mFactor = /^(\d+(?:\.\d+)?)x$/i.exec(raw)
  if (mFactor) {
    const factor = Number(mFactor[1])
    if (!(factor > 0)) throw new Error(`refine-target: 倍率必须为正数（实际 "${raw}"）`)
    return { kind: 'factor', label: `${factor}x`, factor }
  }

  const mBox = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(raw)
  if (mBox) {
    const w = Number(mBox[1])
    const h = Number(mBox[2])
    if (!(w > 0) || !(h > 0)) throw new Error(`refine-target: 精确框必须为正整数（实际 "${raw}"）`)
    return { kind: 'box', label: `${w}x${h}`, box: { w, h } }
  }

  const label = normalizeTargetLabel(raw)
  const def = NAMED_TARGETS[label]
  if (!def) {
    throw new Error(
      `refine-target: 未知目标 "${raw}"（可选 ${Object.keys(NAMED_TARGETS).join(' / ')}，或 "1920x1080"、"{width,height}"、"2x"）`,
    )
  }
  return { kind: 'named', label, def }
}

/** 命名/精确框请求在该方向上的**精确框**；倍率/默认请求没有框（返回 null）。 */
export function boxFor(parsed, orientation = 'landscape') {
  if (!parsed || parsed.kind === 'default' || parsed.kind === 'factor' || parsed.kind === 'edge') return null
  if (parsed.kind === 'box') return { w: parsed.box.w, h: parsed.box.h }
  const pair = orientation === 'portrait' ? parsed.def.portrait : parsed.def.landscape
  return { w: pair[0], h: pair[1] }
}

/** 命名/精确框请求的短边；倍率/默认请求返回 null。 */
export function shortSideFor(parsed, orientation = 'landscape') {
  const box = boxFor(parsed, orientation)
  if (box) return Math.min(box.w, box.h)
  return null
}

/**
 * `fit=keep` 的渲染尺寸：短边按目标、长边按源比例，**双轴 32 对齐**。
 *
 * 对齐会让比例轻微偏移（1.75:1 ⇒ 1920/1088 = 1.7647，约 +0.84%），这是「跨实现交付尺寸统一」的代价，
 * 由 `geometryFor` 如实写进 warnings。
 */
export function keepSize(source, shortSide, align = REFINE_ALIGN) {
  const a = Math.max(1, Math.floor(Number(align) || REFINE_ALIGN))
  const s = Number(shortSide)
  if (!(s > 0)) throw new Error(`refine-target: 短边必须为正数（实际 ${shortSide}）`)
  const ratio = ratioOf(source)
  const orientation = orientationOf(source)
  if (orientation === 'portrait') {
    const w = snapToAlign(Math.round(s), a)
    return { w, h: snapToAlign(Math.round(w / ratio), a) }
  }
  const h = snapToAlign(Math.round(s), a)
  return { w: snapToAlign(Math.round(h * ratio), a), h }
}

/**
 * `fit=cover` 且 `keep` 装不下精确框时的**覆盖尺寸**：按比例放大到两边都 ≥ 框，再 32 对齐。
 *
 * 只在「源比框更窄/更矮」时用到（例：1.733:1 的 832×480 要 1920×1080 ⇒ keep 是 1888×1088，
 * 宽度不够，需要 fill 到 1920×1120 再裁 40 行）。
 */
export function fillSize(source, box, align = REFINE_ALIGN) {
  const a = Math.max(1, Math.floor(Number(align) || REFINE_ALIGN))
  const bw = Number(box?.w)
  const bh = Number(box?.h)
  if (!(bw > 0) || !(bh > 0)) throw new Error('refine-target: fillSize 需要正数 box')
  const sw = Number(source?.w)
  const sh = Number(source?.h)
  if (!(sw > 0) || !(sh > 0)) throw new Error('refine-target: fillSize 需要正数源尺寸')
  const ratio = sw / sh
  const scale = Math.max(bw / sw, bh / sh)
  let w = snapToAlign(Math.round(sw * scale), a)
  let h = snapToAlign(Math.round(sh * scale), a)
  // 两次对齐可能又把某一边压回框内（32 的粒度比 1 px 粗）——补齐，宁大勿小
  if (w < bw) { w = snapToAlign(bw, a); h = snapToAlign(Math.round(w / ratio), a) }
  if (h < bh) { h = snapToAlign(bh, a); w = snapToAlign(Math.round(h * ratio), a) }
  return { w, h }
}

/** 居中裁切矩形（偶数对齐由 32 网格保证，这里只做整除取中）。 */
export function centerCrop(render, box) {
  const rw = Number(render?.w)
  const rh = Number(render?.h)
  const bw = Number(box?.w)
  const bh = Number(box?.h)
  if (!(rw > 0) || !(rh > 0) || !(bw > 0) || !(bh > 0)) throw new Error('refine-target: centerCrop 需要正数尺寸')
  if (bw > rw || bh > rh) throw new Error(`refine-target: 裁切框 ${bw}×${bh} 大于渲染尺寸 ${rw}×${rh}（应先 fill）`)
  return { x: Math.floor((rw - bw) / 2), y: Math.floor((rh - bh) / 2), w: bw, h: bh }
}

/** 比例偏移是否值得告警（相对偏差 > 0.5%）。 */
const ASPECT_WARN_RATIO = 0.005

/** `delivery / source` 的比例偏差（正数=交付更宽）。 */
export function aspectDrift(source, delivery) {
  const src = ratioOf(source)
  const out = Number(delivery?.w) / Number(delivery?.h)
  if (!Number.isFinite(out) || !(src > 0)) return 0
  return out / src - 1
}

function driftWarning(source, delivery) {
  const d = aspectDrift(source, delivery)
  if (Math.abs(d) <= ASPECT_WARN_RATIO) return null
  const pct = (d * 100).toFixed(2)
  const dir = d >= 0 ? '更宽' : '更窄'
  return `保比例经 32 对齐后交付比例${dir}了 ${Math.abs(Number(pct))}%（源 ${ratioOf(source).toFixed(3)}:1 → 交付 ${(Number(delivery.w) / Number(delivery.h)).toFixed(4)}:1）`
}

/**
 * 几何规划：把「命名/精确框目标 + fit」变成 `{render, delivery, crop, exact, path}`。
 *
 * 只处理 named / box 两类请求；`default` 与倍率请求由 `planRefine` 处理（它们没有精确框可比）。
 *
 * @returns {{render:{w,h}, delivery:{w,h}, crop:{x,y,w,h}|null, exact:boolean,
 *            path:'keep'|'keep+crop'|'fill+crop', box:{w,h}, warnings:string[]}}
 */
export function geometryFor({ source, parsed, fit = 'keep', align = REFINE_ALIGN }) {
  if (!parsed || parsed.kind === 'default' || parsed.kind === 'factor') {
    throw new Error('refine-target: geometryFor 只接受 named / box 目标')
  }
  const orientation = orientationOf(source)
  const box = boxFor(parsed, orientation)
  const shortSide = Math.min(box.w, box.h)
  const keep = keepSize(source, shortSide, align)
  const warnings = []

  if (fit === 'keep') {
    const w = driftWarning(source, keep)
    if (w) warnings.push(w)
    return { render: keep, delivery: { ...keep }, crop: null, exact: keep.w === box.w && keep.h === box.h, path: 'keep', box, warnings }
  }

  if (fit !== 'cover') throw new Error(`refine-target: 未知 fit "${fit}"（只有 keep | cover）`)

  const covers = keep.w >= box.w && keep.h >= box.h
  const render = covers ? keep : fillSize(source, box, align)
  const crop = centerCrop(render, box)
  const delivery = { w: crop.w, h: crop.h }
  if (!covers) warnings.push(`keep 尺寸 ${keep.w}×${keep.h} 装不下精确框 ${box.w}×${box.h}，改为 fill 到 ${render.w}×${render.h} 再裁`)
  return { render, delivery, crop, exact: true, path: covers ? 'keep+crop' : 'fill+crop', box, warnings }
}

/**
 * 「按单边收敛」的尺寸：给的那一边对齐到 32，另一边按源比例推导再对齐。
 * 这是旧 `target_width` 的语义（只给宽度），保留它让旧工具能平滑迁到新规划器。
 */
export function edgeSize(source, edge, align = REFINE_ALIGN) {
  const a = Math.max(1, Math.floor(Number(align) || REFINE_ALIGN))
  const v = Number(edge?.value)
  if (!(v > 0)) throw new Error('refine-target: edgeSize 需要正数边值')
  const ratio = ratioOf(source)
  const portrait = orientationOf(source) === 'portrait'
  if (edge.side === 'width') {
    const w = snapToAlign(v, a)
    return { w, h: snapToAlign(Math.round(w / ratio), a) }
  }
  const h = snapToAlign(v, a)
  void portrait
  return { w: snapToAlign(Math.round(h * ratio), a), h }
}

/** 交付尺寸的一行文案（标题/日志用）。 */
export function sizeLabel(size) {
  return `${Number(size?.w) || 0}×${Number(size?.h) || 0}`
}
