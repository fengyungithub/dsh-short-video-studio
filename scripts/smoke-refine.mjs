/**
 * scripts/smoke-refine.mjs — `video.refine` 尺寸契约的纯函数冒烟测试。**不跑 GPU、不连 ComfyUI。**
 *
 * 锁住的语义（对应 docs/unified-refine-contract.md §2.6–§2.7、§4.2）：
 *  1) 命名目标表：720p/1080p/1440p/2k/4k 的短边与精确框（横竖各一套）
 *  2) `fit=keep`：保比例 + 双轴 32 对齐（1.75:1 源 1080p ⇒ 1920×1088，**永不**等于精确框）
 *  3) `fit=cover`：精确框；keep 装得下就只裁（零重采样），装不下才 fill 再裁
 *  4) 三种 sizing：factor（源×N）/ target（按目标渲染）/ grid（命名网格，图内裁切）
 *  5) 实现默认：{factor} / {shortSide} / {grid}；倍率请求 "2x"
 *  6) 护栏：帧率/帧数/prompt/入口/对齐/精确框不可达（fail-closed，不静默降级）
 *  7) `supportsRequest`：候选过滤（preserve≠redraw、grid 命中、cover 需要 crop 注入点）
 *  8) 旧块归一化：upscale(factor/short-side)、regenerate(video/latent)
 *
 * 用法：node scripts/smoke-refine.mjs
 */
import {
  REFINE_ALIGN, NAMED_TARGETS, parseTargetRequest, keepSize, fillSize, centerCrop,
  geometryFor, aspectDrift, orientationOf,
} from '../lib/refine-targets.js'
import { normalizeRefineBlock, planRefine, supportsRequest, REFINE_SIZINGS } from '../lib/refine.js'
import { validateManifest } from '../lib/manifest.js'

let pass = 0
let fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}
const eq = (name, got, want) => ok(name, got === want, `期望 ${String(want)}，实际 ${String(got)}`)
const eqSize = (name, size, w, h) => ok(name, size && size.w === w && size.h === h, `期望 ${w}×${h}，实际 ${size ? size.w + '×' + size.h : 'null'}`)
const throws = (name, fn, needle = '') => {
  try { fn(); ok(name, false, '本应抛错但没有') }
  catch (e) { ok(name, !needle || String(e.message).includes(needle), `错误信息不含 "${needle}"：${e.message}`) }
}

const H175 = { w: 1344, h: 768, frames: 124, fps: 24 }
const V0571 = { w: 768, h: 1344, frames: 124, fps: 24 }
const S169 = { w: 2560, h: 1440, frames: 124, fps: 24 }
const N173 = { w: 832, h: 480, frames: 124, fps: 24 }

/** 常用实现描述工厂（模拟清单归一化后的结果）。 */
const implFactor = (factor = 2, extra = {}) => normalizeRefineBlock({
  refine: {
    redraw: false, prompt: { required: false }, chunking: 'caller',
    output: { sizing: 'factor', default: { factor }, factor, align: 32, crop: 'graph' },
    ...extra,
  },
})
const implTarget = (extra = {}) => normalizeRefineBlock({
  refine: {
    redraw: false, prompt: { required: false }, chunking: 'internal',
    output: { sizing: 'target', default: { shortSide: 1088 }, align: 32, crop: 'graph', maxEdge: 0 },
    ...extra,
  },
})
const implGrid = (extra = {}) => normalizeRefineBlock({
  refine: {
    redraw: true, prompt: { required: true }, chunking: 'internal',
    input: { accepts: ['video'] },
    output: {
      sizing: 'grid', default: { grid: '2k' }, align: 32, crop: 'builtin',
      grids: {
        '1080p': { graph: [1920, 1088], delivery: [1920, 1080] },
        '2k': { graph: [2560, 1440], delivery: [2560, 1440] },
      },
    },
    temporal: { fps: 24, minFrames: 121, maxFrames: 362 },
    ...extra,
  },
})

console.log('\n[1] 命名目标表与解析')
eq('720p 短边', NAMED_TARGETS['720p'].shortSide, 720)
eq('1080p 横框', NAMED_TARGETS['1080p'].landscape.join('x'), '1920x1080')
eq('1080p 竖框', NAMED_TARGETS['1080p'].portrait.join('x'), '1080x1920')
eq('2k 是 1440p 别名', NAMED_TARGETS['2k'].aliasOf, '1440p')
eq('4k 竖框', NAMED_TARGETS['4k'].portrait.join('x'), '2160x3840')
eq('统一网格 32', REFINE_ALIGN, 32)
eq('解析命名（大小写不敏感）', parseTargetRequest('1080P').def.shortSide, 1080)
eq('解析精确框', JSON.stringify(parseTargetRequest('1920x1080').box), JSON.stringify({ w: 1920, h: 1080 }))
eq('解析对象框', JSON.stringify(parseTargetRequest({ width: 1080, height: 1920 }).box), JSON.stringify({ w: 1080, h: 1920 }))
eq('解析倍率', parseTargetRequest('2x').factor, 2)
eq('省略 = 实现默认', parseTargetRequest(undefined).kind, 'default')
throws('未知目标名报错', () => parseTargetRequest('1080'), '未知目标')
throws('非法对象报错', () => parseTargetRequest({ foo: 1 }), 'width/height')

console.log('\n[2] fit=keep：保比例 + 32 对齐')
eqSize('1.75 横 1080p', keepSize(H175, 1080), 1920, 1088)
eqSize('0.571 竖 1080p', keepSize(V0571, 1080), 1088, 1920)
eqSize('16:9 源 1080p', keepSize(S169, 1080), 1920, 1088)
eqSize('1.733 横 1080p', keepSize(N173, 1080), 1888, 1088)
eqSize('1.75 横 720p', keepSize(H175, 720), 1280, 736)
eqSize('1.75 横 1440p', keepSize(H175, 1440), 2528, 1440)
eqSize('0.571 竖 1440p', keepSize(V0571, 1440), 1440, 2528)
const drift175 = aspectDrift(H175, { w: 1920, h: 1088 })
ok('32 对齐会带来 ≤0.9% 比例偏移', Math.abs(drift175) > 0.005 && Math.abs(drift175) < 0.009, String(drift175))

console.log('\n[3] fit=cover：精确框（keep 优先裁、装不下才 fill）')
const cover = (src, target) => geometryFor({ source: src, parsed: parseTargetRequest(target), fit: 'cover' })
{
  const g = cover(H175, '1080p')
  eqSize('1.75→1080p 交付', g.delivery, 1920, 1080)
  eq('1.75→1080p 走 keep+crop', g.path, 'keep+crop')
  eqSize('keep+crop 渲染尺寸', g.render, 1920, 1088)
  eq('裁切 y=4', g.crop.y, 4)
  eq('exact=true', g.exact, true)
}
{
  const g = cover(V0571, '1080p')
  eqSize('竖→1080p 交付', g.delivery, 1080, 1920)
  eq('竖裁切 x=4', g.crop.x, 4)
  eq('竖走 keep+crop', g.path, 'keep+crop')
}
{
  const g = cover(N173, '1080p')
  eqSize('1.733→1080p 交付', g.delivery, 1920, 1080)
  eq('1.733 需要 fill+crop', g.path, 'fill+crop')
  eqSize('1.733 fill 渲染', g.render, 1920, 1120)
  eq('1.733 裁切 y=20', g.crop.y, 20)
}
{
  const g = cover(H175, '1440p')
  eq('1.75→1440p 需要 fill（keep 2528 装不下 2560）', g.path, 'fill+crop')
  eqSize('1440p fill 渲染', g.render, 2560, 1472)
  eqSize('1440p 交付', g.delivery, 2560, 1440)
  eq('1440p 裁切 y=16', g.crop.y, 16)
}
{
  const g = cover(H175, '4k')
  eq('4k 走 fill+crop', g.path, 'fill+crop')
  eqSize('4k fill 渲染', g.render, 3840, 2208)
  eqSize('4k 交付', g.delivery, 3840, 2160)
}
{
  const g = cover(V0571, '1440p')
  eqSize('竖 1440p 交付', g.delivery, 1440, 2560)
  eqSize('竖 1440p fill 渲染', g.render, 1472, 2560)
  eq('竖 1440p 裁切 x=16', g.crop.x, 16)
}
{
  const g = cover(H175, '720p')
  eqSize('720p 交付', g.delivery, 1280, 720)
  eq('720p 裁切 y=8', g.crop.y, 8)
}
throws('centerCrop 框大于渲染要抛错', () => centerCrop({ w: 100, h: 100 }, { w: 200, h: 200 }), '大于渲染')

console.log('\n[4] sizing=factor：交付 = 源×N（必要时事后重采样）')
{
  const plan = planRefine({ source: H175, request: { target: '1080p' }, impl: implFactor(2) })
  eq('factor 1080p keep 交付 1920×1088', `${plan.delivery.w}x${plan.delivery.h}`, '1920x1088')
  eq('factor 天然尺寸 2688×1536', `${plan.natural.w}x${plan.natural.h}`, '2688x1536')
  eq('factor 不是 exact', plan.exact, false)
  eq('factor 不触发插值告警（天然够大）', plan.warnings.some((w) => w.includes('插值')), false)
}
{
  const plan = planRefine({ source: N173, request: { target: '1080p' }, impl: implFactor(2) })
  ok('factor 不够时告警「插值」', plan.warnings.some((w) => w.includes('插值')), plan.warnings.join(' | '))
}
{
  const plan = planRefine({ source: H175, request: { target: '2x' }, impl: implFactor(2) })
  eq('倍率请求 2x 交付 = 天然尺寸', `${plan.delivery.w}x${plan.delivery.h}`, '2688x1536')
  eq('倍率请求 factor=2', plan.factor, 2)
}
{
  const plan = planRefine({ source: H175, request: {}, impl: implFactor(2) })
  eq('省略 target ⇒ 实现默认 factor 2', `${plan.delivery.w}x${plan.delivery.h}`, '2688x1536')
  eq('默认路径 = factor', plan.path, 'factor')
}

console.log('\n[5] sizing=target：按目标渲染（默认短边 / 精确框）')
{
  const plan = planRefine({ source: H175, request: { target: '1080p' }, impl: implTarget() })
  eq('target 1080p keep 交付', `${plan.delivery.w}x${plan.delivery.h}`, '1920x1088')
  eq('target 天然尺寸 = 渲染尺寸', `${plan.natural.w}x${plan.natural.h}`, '1920x1088')
  eq('target 无插值告警', plan.warnings.some((w) => w.includes('插值')), false)
}
{
  const plan = planRefine({ source: H175, request: {}, impl: implTarget() })
  eq('省略 target ⇒ 默认短边 1088', `${plan.delivery.w}x${plan.delivery.h}`, '1920x1088')
}
{
  const plan = planRefine({ source: H175, request: { target: '1080p' }, impl: implTarget({ output: { sizing: 'target', align: 32, crop: 'graph', maxEdge: 1500, default: { shortSide: 1088 } } }) })
  ok('maxEdge 压回并告警', plan.warnings.some((w) => w.includes('maxEdge')), plan.warnings.join(' | '))
  ok('压回后不是 exact', plan.exact === false)
}
{
  const plan = planRefine({ source: H175, request: { target: '1080p', fit: 'cover' }, impl: implTarget() })
  eq('target + cover 精确 1080', `${plan.delivery.w}x${plan.delivery.h}`, '1920x1080')
  eq('target + cover exact', plan.exact, true)
  eq('target + cover 走 keep+crop', plan.path, 'keep+crop')
}

console.log('\n[6] sizing=grid：命名网格（图内裁切）')
{
  const plan = planRefine({ source: H175, request: { target: '1080p' }, impl: implGrid() })
  eq('grid 图内渲染 1920×1088', `${plan.render.w}x${plan.render.h}`, '1920x1088')
  eq('grid 交付 1920×1080', `${plan.delivery.w}x${plan.delivery.h}`, '1920x1080')
  eq('grid 精确', plan.exact, true)
  eq('grid 不需要外部裁切', plan.crop === null, true)
  eq('grid 路径', plan.path, 'grid')
}
{
  const plan = planRefine({ source: V0571, request: { target: '1080p' }, impl: implGrid() })
  eq('grid 竖版图内 1088×1920', `${plan.render.w}x${plan.render.h}`, '1088x1920')
  eq('grid 竖版交付 1080×1920', `${plan.delivery.w}x${plan.delivery.h}`, '1080x1920')
}
{
  const plan = planRefine({ source: H175, request: {}, impl: implGrid() })
  eq('grid 省略 target ⇒ 清单默认 2k', `${plan.delivery.w}x${plan.delivery.h}`, '2560x1440')
}
throws('grid 不含的目标报错', () => planRefine({ source: H175, request: { target: '4k' }, impl: implGrid() }), '不含')
throws('grid 不接受倍率目标', () => planRefine({ source: H175, request: { target: '2x' }, impl: implGrid() }), '倍率')

console.log('\n[7] 护栏（fail-closed，不静默降级）')
throws('源帧数低于 minFrames', () => planRefine({ source: { ...H175, frames: 100 }, request: {}, impl: implGrid() }), '低于')
throws('源帧数超过 maxFrames', () => planRefine({ source: { ...H175, frames: 400 }, request: {}, impl: implGrid() }), '超过')
throws('帧率不匹配', () => planRefine({ source: { ...H175, fps: 30 }, request: {}, impl: implGrid() }), 'fps')
throws('需要 prompt 但没给', () => planRefine({ source: H175, request: { hasPrompt: false }, impl: implGrid() }), '需要提示词')
throws('入口不接受 latent', () => planRefine({ source: H175, request: { input: 'latent' }, impl: implGrid() }), '不接受')
{
  const impl = normalizeRefineBlock({ refine: { redraw: false, output: { sizing: 'factor', factor: 2, align: 32, crop: 'none' } } })
  throws('cover 但实现无裁剪注入点', () => planRefine({ source: H175, request: { target: '1080p', fit: 'cover' }, impl }), '裁剪注入点')
  const plan = planRefine({ source: H175, request: { target: '1080p', fit: 'keep' }, impl })
  eq('无裁剪注入点时 keep 仍可用', `${plan.delivery.w}x${plan.delivery.h}`, '1920x1088')
}
{
  const impl = normalizeRefineBlock({ refine: { output: { sizing: 'factor', factor: 2, align: 48, crop: 'none' } } })
  eq('align 不整除统一网格 ⇒ supports=no', supportsRequest(impl, { target: '1080p', source: H175 }).verdict, 'no')
}

console.log('\n[8] supportsRequest（候选过滤）')
{
  const grid = implGrid()
  eq('preserve 不允许 redraw 实现', supportsRequest(grid, { strategy: 'preserve', source: H175, target: '1080p', hasPrompt: true }).verdict, 'no')
  eq('regenerate 需要 redraw 实现', supportsRequest(implFactor(2), { strategy: 'regenerate', source: H175, target: '1080p' }).verdict, 'no')
  eq('grid 命中目标 ⇒ 通过', supportsRequest(grid, { strategy: 'regenerate', source: H175, target: '1080p', hasPrompt: true }).verdict, 'approx')
  eq('grid 未命中目标 ⇒ no', supportsRequest(grid, { strategy: 'regenerate', source: H175, target: '4k', hasPrompt: true }).verdict, 'no')
  eq('redraw 但无 prompt ⇒ no', supportsRequest(grid, { strategy: 'regenerate', source: H175, target: '1080p', hasPrompt: false }).verdict, 'no')
  const noCrop = normalizeRefineBlock({ refine: { output: { sizing: 'factor', factor: 2, align: 32, crop: 'none' } } })
  eq('cover 无裁剪点 ⇒ no', supportsRequest(noCrop, { source: H175, target: '1080p', fit: 'cover' }).verdict, 'no')
  eq('keep 无裁剪点 ⇒ 通过', supportsRequest(noCrop, { source: H175, target: '1080p', fit: 'keep' }).verdict, 'approx')
  const badAlign = normalizeRefineBlock({ refine: { output: { sizing: 'factor', factor: 2, align: 48, crop: 'none' } } })
  eq('align 不整除 32 ⇒ no', supportsRequest(badAlign, { source: H175, target: '1080p' }).verdict, 'no')
  eq('latent 入口 mismatch ⇒ no', supportsRequest(implGrid({ input: { accepts: ['latent'] } }), { strategy: 'regenerate', source: H175, input: 'video', target: '1080p', hasPrompt: true }).verdict, 'no')
}

console.log('\n[9] 旧块归一化（迁移期读兼容）')
{
  const legacyFactor = normalizeRefineBlock({ upscale: { sizing: 'factor', factor: 2, align: 32, chunking: 'internal' } })
  eq('旧 upscale factor → sizing=factor', legacyFactor.sizing, 'factor')
  eq('旧 upscale 无裁剪点', legacyFactor.output.crop, 'none')
  eq('旧 upscale chunking 保留', legacyFactor.chunking, 'internal')
  eq('旧 upscale legacy=true', legacyFactor.legacy, true)
}
{
  const legacyShort = normalizeRefineBlock({ upscale: { sizing: 'short-side', shortSide: 1080, maxEdge: 2160 } })
  eq('旧 short-side → sizing=target', legacyShort.sizing, 'target')
  eq('旧 short-side 标记', legacyShort.output.shortSideOnly, true)
  eq('旧 short-side 默认短边', legacyShort.output.default.shortSide, 1080)
}
{
  const legacyRegen = normalizeRefineBlock({ regenerate: { targets: { '1080p': { graph: [1920, 1088], delivery: [1920, 1080] } }, default: '1080p', inputFps: 24, minFrames: 121, maxFrames: 362, requiresPrompt: true } })
  eq('旧 regenerate → sizing=grid', legacyRegen.sizing, 'grid')
  eq('旧 regenerate 会重画', legacyRegen.redraw, true)
  eq('旧 regenerate 需要 prompt', legacyRegen.promptRequired, true)
  eq('旧 regenerate 时间护栏', `${legacyRegen.temporal.minFrames}-${legacyRegen.temporal.maxFrames}`, '121-362')
}
{
  const legacyLatent = normalizeRefineBlock({ regenerate: { input: 'latent', targets: {}, requiresPrompt: true } })
  eq('旧 latent 入口只接受 latent', legacyLatent.accepts.join(','), 'latent')
}
throws('三种块都没有 ⇒ 报错', () => normalizeRefineBlock({}), '必须声明 refine 块')
throws('sizing 非法 ⇒ 报错', () => normalizeRefineBlock({ refine: { output: { sizing: 'magic' } } }), 'sizing')

console.log('\n[10] 端到端计划：竖屏 9:16 项目（红果口径）')
{
  const plan = planRefine({ source: V0571, request: { target: '1080p', fit: 'cover' }, impl: implFactor(2) })
  eq('竖 1080p cover 交付', `${plan.delivery.w}x${plan.delivery.h}`, '1080x1920')
  eq('竖 cover 裁切 x=4', plan.crop.x, 4)
  eq('竖 cover 帧数分块计划存在', Boolean(plan.chunkPlan), true)
  ok('chunkPlan 按交付尺寸算像素-帧', plan.chunkPlan.pixelFrames > 0, JSON.stringify(plan.chunkPlan))
}

console.log('\n[11] 清单校验：video.refine 块的 fail-closed 规则')
{
  const graph = {
    1: { class_type: 'LoadVideo', inputs: { file: 'a.mp4' } },
    2: { class_type: 'CLIPTextEncode', inputs: { text: 'x' } },
    3: { class_type: 'LoadLatent', inputs: { latent_file: 'x.latent' } },
    5: { class_type: 'ImageScale', inputs: { width: 32, height: 32 } },
    6: { class_type: 'ImageCrop', inputs: { width: 32, height: 32, x: 0, y: 0 } },
    7: { class_type: 'SaveVideo', inputs: { filename_prefix: 'p' } },
  }
  const params = {
    source_video: { inject: 'scalar', to: { node: '1', field: 'file' } },
    prompt: { inject: 'scalar', to: { node: '2', field: 'text' } },
    latent_file: { inject: 'scalar', to: { node: '3', field: 'latent_file' } },
    out_width: { inject: 'scalar', to: { node: '5', field: 'width' } },
    out_height: { inject: 'scalar', to: { node: '5', field: 'height' } },
    crop_x: { inject: 'scalar', to: { node: '6', field: 'x' } },
    crop_y: { inject: 'scalar', to: { node: '6', field: 'y' } },
    crop_w: { inject: 'scalar', to: { node: '6', field: 'width' } },
    crop_h: { inject: 'scalar', to: { node: '6', field: 'height' } },
    prefix: { inject: 'scalar', to: { node: '7', field: 'filename_prefix' } },
  }
  const base = (cap, refine) => ({ id: 'probe-refine', capability: cap, tier: 'quality', graph, params, ...(refine ? { refine } : {}) })
  const factorRefine = { redraw: false, prompt: { required: false }, chunking: 'caller', output: { sizing: 'factor', factor: 2, align: 32, crop: 'graph', default: { factor: 2 } } }
  const gridRefine = { redraw: true, prompt: { required: true }, chunking: 'internal', input: { accepts: ['video'] }, output: { sizing: 'grid', align: 32, crop: 'graph', default: { grid: '1080p' }, grids: { '1080p': { graph: [1920, 1088], delivery: [1920, 1080] } } }, temporal: { fps: 24, minFrames: 121, maxFrames: 362 } }
  const v = (m) => validateManifest(m)
  const errs = (m) => v(m).errors.join(' | ')

  ok('合法 factor refine 清单通过', v(base('video.refine', factorRefine)).ok, errs(base('video.refine', factorRefine)))
  ok('合法 grid refine 清单通过', v(base('video.refine', gridRefine)).ok, errs(base('video.refine', gridRefine)))
  ok('缺 refine 块 ⇒ 拒', !v({ ...base('video.refine'), refine: undefined }).ok)
  ok('refine 块放到 video.upscale ⇒ 拒', !v(base('video.upscale', factorRefine)).ok)
  ok('video.refine 声明旧 upscale 块 ⇒ 拒', !v({ ...base('video.refine', factorRefine), upscale: { sizing: 'factor', factor: 2 } }).ok)
  ok('sizing=factor 缺 factor ⇒ 拒', !v(base('video.refine', { ...factorRefine, output: { sizing: 'factor', align: 32 } })).ok)
  ok('sizing=grid 无 grids ⇒ 拒', !v(base('video.refine', { ...gridRefine, output: { sizing: 'grid', align: 32 } })).ok)
  ok('grid graph 非 32 对齐 ⇒ 拒', !v(base('video.refine', { ...gridRefine, output: { ...gridRefine.output, grids: { '1080p': { graph: [1920, 1080], delivery: [1920, 1080] } } } })).ok)
  ok('delivery > graph ⇒ 拒', !v(base('video.refine', { ...gridRefine, output: { ...gridRefine.output, grids: { '1080p': { graph: [1920, 1088], delivery: [1920, 1090] } } } })).ok)
  ok('default 同时含两键 ⇒ 拒', !v(base('video.refine', { ...factorRefine, output: { ...factorRefine.output, default: { factor: 2, shortSide: 1080 } } })).ok)
  ok('align 48（不整除 32）⇒ 拒', !v(base('video.refine', { ...factorRefine, output: { ...factorRefine.output, align: 48 } })).ok)
  ok('crop=graph 缺 crop_* 注入点 ⇒ 拒', !v({ ...base('video.refine', factorRefine), params: { ...params, crop_x: undefined, crop_y: undefined, crop_w: undefined, crop_h: undefined } }).ok)
  ok('prompt.required 缺 prompt 注入点 ⇒ 拒', !v({ ...base('video.refine', gridRefine), params: { ...params, prompt: undefined } }).ok)
  ok('latent 入口缺 latent_file ⇒ 拒', !v({ ...base('video.refine', { ...factorRefine, input: { accepts: ['latent'] } }), params: { ...params, latent_file: undefined } }).ok)
  ok('to.node 不在 graph 里 ⇒ 拒', !v({ ...base('video.refine', factorRefine), params: { ...params, out_width: { inject: 'scalar', to: { node: '99', field: 'width' } } } }).ok)
  ok('未知 sizing ⇒ 拒', !v(base('video.refine', { ...factorRefine, output: { ...factorRefine.output, sizing: 'magic' } })).ok)
  ok('旧 video.upscale 清单仍可校验（回归）', v({ id: 'legacy-x2', capability: 'video.upscale', tier: 'quality', graph, params: { source_video: params.source_video, out_width: params.out_width, out_height: params.out_height }, upscale: { sizing: 'factor', factor: 2, align: 32, chunking: 'caller' } }).ok)
  ok('旧 video.regenerate 清单仍可校验（回归）', v({ id: 'legacy-regen', capability: 'video.regenerate', tier: 'quality', graph, params: { source_video: params.source_video, prompt: params.prompt, width: params.out_width, height: params.out_height, prefix: params.prefix }, regenerate: { targets: { '1080p': { graph: [1920, 1088], delivery: [1920, 1080] } }, default: '1080p', inputFps: 24, minFrames: 121, maxFrames: 362, requiresPrompt: true } }).ok)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
