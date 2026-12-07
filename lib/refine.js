/**
 * lib/refine.js — `video.refine` 的统一尺寸规划（纯函数）。
 *
 * 取代 `planUpscale` + `resolveRegenerateTarget` + `planRegenerate` 的**目标解析部分**：
 * 调用面给的是人类语言（`1080p` / `1920x1080` / `2x` / 省略），实现给的是能力声明
 * （`refine.output.sizing` ∈ factor | target | grid），这里把两者合成一份可执行的计划：
 *
 *   target（人类语言） → natural/render（注入实现的目标尺寸） → delivery（交付尺寸）
 *                      → crop（cover 时要裁的矩形） → exact（是否等于精确框）
 *
 * 三种 sizing 的语义（与 docs/unified-refine-contract.md §2.6 一一对应）：
 *   · factor  源 × 倍率（模型只给固定倍率；delivery 可能要事后重采样）
 *   · target  按目标渲染（模型在目标尺寸上工作，没有事后重采样）
 *   · grid    固定命名网格（扩散精修：训练分布要求；delivery 由网格声明，裁切在图里）
 *
 * 与旧函数的关系：分块预算仍用 `lib/upscale.js` 的 `planUpscaleChunks`（同一套像素-帧包线），
 * 容器探测仍用 `probeMp4`；这里只新写「尺寸从哪来」的那一半。
 */

import {
  REFINE_ALIGN, REFINE_SIZINGS, REFINE_CHUNKINGS, REFINE_CROPS, REFINE_INPUTS,
  parseTargetRequest, normalizeTargetLabel, orientationOf,
  keepSize, fillSize, centerCrop, geometryFor, boxFor, shortSideFor, edgeSize, sizeLabel,
} from './refine-targets.js'
import { planUpscaleChunks, snapToAlign } from './upscale.js'

/** 枚举的**唯一来源**在 refine-targets.js；这里转出，方便调用方只 import 一个模块。 */
export { REFINE_SIZINGS, REFINE_CHUNKINGS, REFINE_CROPS, REFINE_INPUTS }

/**
 * 把清单的能力块归一化成**统一描述**（新 `refine` 块 / 旧 `upscale` 块 / 旧 `regenerate` 块都能读）。
 *
 * 归一化只做「字段搬家」，不做业务判断——判断留给 `planRefine`，这样旧清单在迁移期也能被新规划器读懂。
 * `legacy` 标记只用于告警文案与诊断，不改变语义。
 */
export function normalizeRefineBlock(manifest) {
  if (!manifest || typeof manifest !== 'object') throw new Error('refine: 清单为空')
  if (manifest.refine && typeof manifest.refine === 'object') {
    const r = manifest.refine
    const out = r.output && typeof r.output === 'object' ? r.output : {}
    const sizing = String(out.sizing || 'factor')
    if (!REFINE_SIZINGS.includes(sizing)) throw new Error(`refine: output.sizing 只能是 ${REFINE_SIZINGS.join(' | ')}（实际 "${sizing}"）`)
    const t = r.temporal && typeof r.temporal === 'object' ? r.temporal : {}
    const prompt = r.prompt && typeof r.prompt === 'object' ? r.prompt : {}
    return {
      sizing,
      redraw: r.redraw === true,
      promptRequired: prompt.required === true,
      chunking: REFINE_CHUNKINGS.includes(r.chunking) ? r.chunking : 'caller',
      audio: r.audio || 'passthrough',
      accepts: Array.isArray(r.input?.accepts) && r.input.accepts.length ? r.input.accepts.map(String) : ['video'],
      output: {
        factor: Number(out.factor) > 0 ? Number(out.factor) : 0,
        default: out.default && typeof out.default === 'object' ? { ...out.default } : {},
        align: Number(out.align) > 0 ? Number(out.align) : REFINE_ALIGN,
        maxEdge: Number(out.maxEdge) > 0 ? Number(out.maxEdge) : 0,
        crop: REFINE_CROPS.includes(out.crop) ? out.crop : 'none',
        shortSideOnly: out.shortSideOnly === true,
        grids: out.grids && typeof out.grids === 'object' ? out.grids : {},
      },
      temporal: {
        fps: Number(t.fps) > 0 ? Number(t.fps) : 0,
        fpsTolerance: Number(t.fpsTolerance) >= 0 ? Number(t.fpsTolerance) : 0.02,
        minFrames: Number(t.minFrames) > 0 ? Number(t.minFrames) : 0,
        maxFrames: Number(t.maxFrames) > 0 ? Number(t.maxFrames) : 0,
      },
      legacy: false,
    }
  }

  // 旧块：upscale（迁移期读兼容）
  if (manifest.upscale && typeof manifest.upscale === 'object') {
    const u = manifest.upscale
    const shortSideOnly = u.sizing === 'short-side'
    return {
      sizing: shortSideOnly ? 'target' : 'factor',
      redraw: false,
      promptRequired: false,
      chunking: REFINE_CHUNKINGS.includes(u.chunking) ? u.chunking : 'caller',
      audio: 'passthrough',
      accepts: ['video'],
      output: {
        factor: Number(u.factor) > 0 ? Number(u.factor) : 0,
        default: shortSideOnly ? { shortSide: Number(u.shortSide) || 0 } : {},
        align: Number(u.align) > 0 ? Number(u.align) : REFINE_ALIGN,
        maxEdge: Number(u.maxEdge) > 0 ? Number(u.maxEdge) : 0,
        // 旧清单图里没有裁剪节点 ⇒ cover 不可用（迁移后由生成器插入 ImageCrop 再改成 'graph'）
        crop: 'none',
        shortSideOnly,
        grids: {},
      },
      temporal: { fps: 0, fpsTolerance: 0.02, minFrames: 0, maxFrames: 0 },
      legacy: true,
    }
  }

  // 旧块：regenerate（迁移期读兼容）
  if (manifest.regenerate && typeof manifest.regenerate === 'object') {
    const r = manifest.regenerate
    return {
      sizing: 'grid',
      redraw: true,
      promptRequired: r.requiresPrompt !== false,
      chunking: 'internal',
      audio: 'passthrough',
      accepts: [r.input === 'latent' ? 'latent' : 'video'],
      output: {
        factor: 0,
        default: r.default ? { grid: String(r.default) } : {},
        align: REFINE_ALIGN,
        maxEdge: 0,
        crop: 'builtin',
        shortSideOnly: false,
        grids: r.targets && typeof r.targets === 'object' ? r.targets : {},
      },
      temporal: {
        fps: Number(r.inputFps) > 0 ? Number(r.inputFps) : 24,
        fpsTolerance: Number(r.fpsTolerance) >= 0 ? Number(r.fpsTolerance) : 0.02,
        minFrames: Number(r.minFrames) > 0 ? Number(r.minFrames) : 0,
        maxFrames: Number(r.maxFrames) > 0 ? Number(r.maxFrames) : 0,
      },
      legacy: true,
    }
  }

  throw new Error('refine: 清单必须声明 refine 块（迁移期也接受 upscale / regenerate 旧块）')
}

/** 该实现能否满足这次请求（不抛错，给解析器做候选过滤）。 */
export function supportsRequest(impl, req = {}) {
  const reasons = []
  const no = (m) => { reasons.push(m); return { verdict: 'no', reasons } }

  const strategy = req.strategy || 'preserve'
  if (strategy === 'preserve' && impl.redraw) return no('该实现会重画内容（redraw=true），preserve 策略不允许')
  if (strategy === 'regenerate' && !impl.redraw) return no('该实现只做保内容放大（redraw=false），regenerate 策略需要重画实现')
  const wanted = Array.isArray(req.accepts) && req.accepts.length
    ? req.accepts
    : (req.input ? [req.input] : [])
  if (wanted.length) {
    const missing = wanted.filter((k) => !impl.accepts.includes(k))
    if (missing.length) return no(`该实现不接受 ${missing.join('/')} 入口（只接受 ${impl.accepts.join('/')}）`)
  }
  if (impl.promptRequired && req.hasPrompt === false) return no('该实现需要提示词（会重画），本次没给 prompt，且源节点没有记录')

  const g = impl.temporal
  if (g.fps > 0 && Number(req.source?.fps) > 0 && Math.abs(Number(req.source.fps) - g.fps) > g.fpsTolerance) {
    return no(`该实现只训练过 ${g.fps}fps，源片是 ${req.source.fps}fps`)
  }
  const frames = Number(req.source?.frames) || 0
  if (frames > 0 && g.minFrames > 0 && frames < g.minFrames) return no(`源片 ${frames} 帧低于该实现的训练区间（≥${g.minFrames}）`)
  if (frames > 0 && g.maxFrames > 0 && frames > g.maxFrames) return no(`源片 ${frames} 帧超过该实现上限（≤${g.maxFrames}）`)

  if (impl.output.align > 0 && REFINE_ALIGN % impl.output.align !== 0) {
    return no(`该实现的最小对齐 ${impl.output.align} 不整除统一交付网格 ${REFINE_ALIGN}（交付尺寸无法与其它实现一致）`)
  }

  const parsed = req.parsedTarget || parseTargetRequest(req.target)
  if (impl.sizing === 'grid') {
    if (parsed.kind === 'factor') return no('grid 实现不接受倍率目标（它只有命名网格）')
    const name = parsed.kind === 'named' ? parsed.label : (respDefaultGrid(impl) || '')
    if (!name) return no('grid 实现没有默认网格，必须显式给命名目标')
    if (!impl.output.grids[name]) {
      return no(`该实现的网格只有 ${Object.keys(impl.output.grids).join(' / ') || '（无）'}，不含 "${name}"`)
    }
  }
  if ((req.fit || 'keep') === 'cover' && impl.output.crop === 'none') {
    return no('该实现没有裁剪注入点（output.crop="none"），无法交付精确框；请改用 fit=keep 或换实现')
  }
  if (parsed.kind === 'factor' && impl.sizing === 'grid') return no('grid 实现不接受倍率目标')
  return { verdict: 'approx', reasons }
}

function respDefaultGrid(impl) {
  const d = impl.output?.default
  return d && typeof d.grid === 'string' ? normalizeTargetLabel(d.grid) : ''
}

/** maxEdge 压回（只对 target 实现有意义；factor 的天然尺寸由倍率决定）。 */
function clampToMaxEdge(size, maxEdge, align) {
  const m = Math.max(size.w, size.h)
  if (!(maxEdge > 0) || m <= maxEdge) return { size, clamped: false }
  const s = maxEdge / m
  return { size: { w: snapToAlign(Math.round(size.w * s), align), h: snapToAlign(Math.round(size.h * s), align) }, clamped: true }
}

/**
 * 统一尺寸规划。**非法请求直接抛错**（不静默降级）；能规划但达不到精确框时返回 `feasible:'approx'` + warnings。
 *
 * @param {object} p
 * @param {{w:number,h:number,frames?:number,fps?:number}} p.source
 * @param {{target?:any, fit?:'keep'|'cover', hasPrompt?:boolean, input?:'video'|'latent', explicitChunkFrames?:number}} p.request
 * @param {object} p.impl `normalizeRefineBlock()` 的产物
 * @param {{pixelFrameWarn?:number, pixelFrameChunk?:number}} [p.limits]
 * @returns {object} plan
 */
export function planRefine({ source, request = {}, impl, limits = {} }) {
  if (!impl || !REFINE_SIZINGS.includes(impl.sizing)) throw new Error('planRefine: 需要归一化后的实现描述（先跑 normalizeRefineBlock）')
  const sw = Number(source?.w)
  const sh = Number(source?.h)
  if (!(sw > 0) || !(sh > 0)) throw new Error('planRefine: 源尺寸未知')
  const frames = Math.max(0, Math.floor(Number(source?.frames) || 0))
  const fps = Number(source?.fps) > 0 ? Number(source.fps) : 0
  const align = impl.output.align > 0 ? impl.output.align : REFINE_ALIGN
  const fit = request.fit === 'cover' ? 'cover' : 'keep'
  const warnings = []

  // ① 入口与提示词
  const input = request.input === 'latent' ? 'latent' : 'video'
  if (!impl.accepts.includes(input)) {
    throw new Error(`refine-invalid: 该实现不接受 ${input} 入口（只接受 ${impl.accepts.join('/')}）`)
  }
  if (impl.promptRequired && request.hasPrompt === false) {
    throw new Error('refine-invalid: 该实现会重画、需要提示词；请传 prompt（或改 preserve 类实现）')
  }

  // ② 时间域护栏（0 = 不限）
  const g = impl.temporal
  if (g.fps > 0 && fps > 0 && Math.abs(fps - g.fps) > g.fpsTolerance) {
    throw new Error(`refine-invalid: 该实现只训练过 ${g.fps}fps，源片是 ${fps}fps（先 video_interpolate / 转码到该帧率）`)
  }
  if (frames > 0 && g.minFrames > 0 && frames < g.minFrames) {
    throw new Error(`refine-invalid: 源片 ${frames} 帧低于该实现训练区间（≥${g.minFrames} 帧）；短片段请走 preserve 类实现`)
  }
  if (frames > 0 && g.maxFrames > 0 && frames > g.maxFrames) {
    throw new Error(`refine-invalid: 源片 ${frames} 帧超过该实现上限（≤${g.maxFrames} 帧）；请先按分镜拆开`)
  }

  // ③ 目标解析 → 精确框
  const parsed = parseTargetRequest(request.target)
  const orientation = orientationOf(source)
  const box = ['default', 'factor', 'edge'].includes(parsed.kind) ? null : boxFor(parsed, orientation)
  const targetLabel = parsed.kind === 'box' ? parsed.label : parsed.kind === 'named' ? parsed.label : ''

  let sizing = impl.sizing
  let natural = { w: 0, h: 0 }
  let factor = 0
  let render
  let delivery
  let crop = null
  let exact = false
  let path = ''
  let planTargetShortSide = null

  if (sizing === 'grid') {
    // ④a grid：交付由网格声明（图内裁切），调用方不能改尺寸
    if (parsed.kind === 'factor') throw new Error(`refine-invalid: grid 实现不接受倍率目标 "${parsed.label}"（只有命名网格：${Object.keys(impl.output.grids).join(' / ')}）`)
    const name = parsed.kind === 'named' ? parsed.label : respDefaultGrid(impl)
    const grid = impl.output.grids[name]
    if (!grid) {
      throw new Error(`refine-invalid: 该实现的网格只有 ${Object.keys(impl.output.grids).join(' / ') || '（无）'}，不含 "${name || '(空)'}"`)
    }
    const portrait = sh > sw
    const graph = portrait ? { w: grid.graph[1], h: grid.graph[0] } : { w: grid.graph[0], h: grid.graph[1] }
    const del = portrait ? { w: grid.delivery[1], h: grid.delivery[0] } : { w: grid.delivery[0], h: grid.delivery[1] }
    render = graph
    natural = { ...graph }
    delivery = del
    exact = box ? del.w === box.w && del.h === box.h : true
    path = 'grid'
    factor = 0
    // 网格交付的裁切：实现内部裁（builtin）→ 不注入；我们控制图（graph）→ 注入居中矩形
    if (impl.output.crop === 'graph') crop = centerCrop(graph, del)
    if (box && !exact) warnings.push(`网格交付 ${sizeLabel(del)} 与精确框 ${sizeLabel(box)} 不一致（该实现只支持它声明的网格）`)
  } else if (parsed.kind === 'factor' || (parsed.kind === 'default' && Number(impl.output.default?.factor) > 0) ||
             (impl.output.shortSideOnly && parsed.kind === 'default')) {
    // ④b 倍率请求（或「实现默认 = 源×N」）：交付 = 天然尺寸
    const f = parsed.kind === 'factor'
      ? parsed.factor
      : (Number(impl.output.default?.factor) || (Number(impl.output.factor) || 2))
    natural = { w: snapToAlign(Math.round(sw * f), align), h: snapToAlign(Math.round(sh * f), align) }
    render = { ...natural }
    delivery = { ...natural }
    factor = f
    exact = false
    path = 'factor'
    if (parsed.kind === 'factor' && sizing === 'target') {
      warnings.push(`按倍率 ${f}× 请求：target 实现会在 ${sizeLabel(natural)} 上渲染（不是精确框口径）`)
    }
  } else if (parsed.kind === 'edge') {
    // 只给一条边（旧 target_width 语义）：该边对齐、另一边跟比例，交付 = 渲染
    const size = edgeSize(source, parsed.edge, align)
    const clamped = clampToMaxEdge(size, impl.output.maxEdge, align)
    render = clamped.size
    delivery = { ...clamped.size }
    natural = { ...render }
    exact = false
    path = 'keep'
    if (clamped.clamped) warnings.push(`maxEdge=${impl.output.maxEdge}：目标被压回 ${sizeLabel(render)}`)
  } else if (parsed.kind === 'default' && Number(impl.output.default?.shortSide) > 0) {
    // ④c 实现默认 = 短边
    const s = Number(impl.output.default.shortSide)
    const keep = keepSize(source, s, align)
    const clamped = clampToMaxEdge(keep, impl.output.maxEdge, align)
    render = clamped.size
    delivery = { ...clamped.size }
    natural = { ...render }
    exact = false
    path = 'keep'
    // 短边形态要把「实际生效的短边」回传（runner 靠它注入 out_short_side，画布也如实记账）
    planTargetShortSide = Math.min(render.w, render.h)
    if (clamped.clamped) warnings.push(`maxEdge=${impl.output.maxEdge}：默认短边被压回 ${sizeLabel(render)}`)
  } else {
    // ④d 命名/精确框目标 → 几何规划
    if (fit === 'cover' && impl.output.crop === 'none') {
      throw new Error('refine-invalid: 该实现没有裁剪注入点（output.crop="none"），无法交付精确框；请改用 fit=keep，或换一个带 crop 的实现')
    }
    const geo = geometryFor({ source, parsed, fit, align })
    warnings.push(...geo.warnings)
    render = { ...geo.render }
    delivery = { ...geo.delivery }
    crop = geo.crop
    exact = geo.exact
    path = geo.path

    if (sizing === 'factor') {
      // 天然尺寸 = 源 × 倍率；不够就是插值（告警不拦——插值放大仍是合法诉求）
      const f = Number(impl.output.default?.factor) > 0 ? Number(impl.output.default.factor) : (Number(impl.output.factor) || 2)
      natural = { w: snapToAlign(Math.round(sw * f), align), h: snapToAlign(Math.round(sh * f), align) }
      factor = f
      if (natural.w < delivery.w || natural.h < delivery.h) {
        warnings.push(
          `该实现原生只给 ${sizeLabel(natural)}（${f}×），交付 ${sizeLabel(delivery)} 需要放大插值：超出部分没有新信息`,
        )
      }
    } else {
      // target：天然尺寸 = 渲染尺寸，受 maxEdge 约束
      const clamped = clampToMaxEdge(render, impl.output.maxEdge, align)
      natural = { ...render }
      if (clamped.clamped) {
        warnings.push(`maxEdge=${impl.output.maxEdge}：目标被压回 ${sizeLabel(clamped.size)}（精确框不可达）`)
        render = clamped.size
        delivery = { ...clamped.size }
        crop = null
        exact = false
        path = 'keep'
      }
    }
  }

  // ⑤ 精确性判定（cover/grid 才有机会精确；keep 永远不精确）
  const feasible = exact ? 'exact' : 'approx'
  if (!exact && box) {
    warnings.push(`交付 ${sizeLabel(delivery)} ≠ 精确框 ${sizeLabel(box)}（fit=${fit}；要精确请用 fit=cover）`)
  }

  // ⑥ 分块（只有逐帧独立的实现才允许外层切）
  let chunkPlan = null
  if (impl.chunking === 'caller' && frames > 0) {
    chunkPlan = planUpscaleChunks({
      frames,
      deliveryW: delivery.w,
      deliveryH: delivery.h,
      chunking: impl.chunking,
      explicitChunkFrames: Number(request.explicitChunkFrames) > 0 ? Number(request.explicitChunkFrames) : 0,
      warn: limits.pixelFrameWarn,
      budget: limits.pixelFrameChunk,
    })
    warnings.push(...(chunkPlan.warnings || []))
  } else if (impl.chunking === 'internal' && frames > 0) {
    const cp = planUpscaleChunks({ frames, deliveryW: delivery.w, deliveryH: delivery.h, chunking: 'internal' })
    warnings.push(...(cp.warnings || []))
  }

  if (impl.output.shortSideOnly) warnings.push('该实现按「短边」驱动（历史 short-side 形态）：交付尺寸由短边推导，不能指定精确框')

  return {
    sizing,
    redraw: impl.redraw,
    target: { label: targetLabel, shortSide: box ? Math.min(box.w, box.h) : planTargetShortSide, box },
    render,
    natural,
    delivery,
    crop,
    exact,
    feasible,
    path,
    factor: factor || 0,
    guards: { ok: true, errors: [], warnings: [] },
    chunkPlan,
    warnings,
  }
}

/** 记录/标题用的一行尺寸标签：`1080p 1920×1088（keep）`。 */
export function refineSizeLabel(plan) {
  if (!plan) return ''
  const label = plan.target?.label ? `${plan.target.label} ` : ''
  return `${label}${sizeLabel(plan.delivery)}（${plan.path || plan.sizing}${plan.exact ? '，精确' : ''}）`
}
