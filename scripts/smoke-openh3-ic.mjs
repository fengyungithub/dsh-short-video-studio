/**
 * scripts/smoke-openh3-ic.mjs — Open-H3-Regenerate-2K-IC 清单冒烟测试。**不跑 GPU、不连 ComfyUI。**
 *
 * 锁住的语义（IC 版与上一代 dense 版的关键差异，改错会静默出废片）：
 *  1) 清单契约：只有 2k 一张网格、crop=none（2K 网格 = 交付尺寸）、训练域 113–124 帧 / 24fps、
 *     必须有提示词、redraw=true；不得声明 upscale / regenerate / resolutionLock
 *  2) 注入点齐全：source_video / prompt / seed / out_width / out_height / prefix 都指向图里真实存在的节点字段
 *  3) 图：IC 条件节点（PrepareDraft → Encode → upscale → TargetLatent）+ HyperFlow 适配器 + IC LoRA + 曲线分支
 *     + HyperFlow 训练网格 SIGMAS + 快解码 + 按真实帧数裁回 + 接回源音轨；seed 由一个 PrimitiveInt 同时喂
 *     后验采样与噪声（上游口径：同一个 seed）
 *  4) 编译：$assets 全部解析、注入值落到正确字段、图内无残留 null / 哨兵
 *  5) 尺寸规划：横版 2k → 2560×1440；竖版按 runner 口径翻转成 1440×2560（IC 只支持横版 2K ⇒ 由节点显式报错）
 *  6) 校验器 fail-closed：缺 refine 块 / 网格不对齐 / 缺注入点 / 误声明旧块
 *  7) 注册表：与 dense 版并列（priority<0）、requiresNodes 含 IC 节点（缺节点如实置灰）
 *
 * 用法：node scripts/smoke-openh3-ic.mjs
 */
// 测试隔离：不读本机 ~/.dsh 的真实配置（发布门必须与本机设置无关）。
process.env.DSH_SVS_CONFIG = process.env.DSH_SVS_CONFIG || '/nonexistent/svs-smoke-openh3-ic.json'

const { _internals } = await import('../lib/index.js')
const { validateManifest, buildGraphFromManifest } = await import('../lib/manifest.js')
const { normalizeRefineBlock, planRefine } = await import('../lib/refine.js')

const I = _internals
let pass = 0
let fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}
const eq = (name, got, want) => ok(name, got === want, `期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`)
const throws = (name, fn, re) => {
  let err = null
  try { fn() } catch (e) { err = e }
  ok(name, !!err && (!re || re.test(String(err.message || err))), err ? String(err.message || err) : '没有抛错')
}
const clone = (x) => JSON.parse(JSON.stringify(x))

const ID = 'open-h3-regenerate-2k-ic'
const reg = I.getRegistry()
const m = reg.byId[ID]
const graph = m?.graph || {}
const classOf = (id) => graph[id]?.class_type
const inputsOf = (id) => graph[id]?.inputs || {}

console.log('\n[1] 清单契约：2K 单网格 / 113–124 帧 / 必须提示词 / 会重画')
ok(`${ID} 已注册`, Boolean(m))
eq('capability=video.refine', m?.capability, 'video.refine')
eq('tier=quality', m?.tier, 'quality')
ok('priority<0（与 dense 版并列，不做隐式默认）', Number(m?.priority) < 0, String(m?.priority))
ok('不声明旧块（upscale / regenerate）', m?.upscale === undefined && m?.regenerate === undefined)
ok('不声明 resolutionLock', m?.resolutionLock === undefined)
ok('refine.input.accepts 只有 video', JSON.stringify(m?.refine?.input?.accepts) === '["video"]')
ok('声明 1080p + 2k 两张网格（4K 不声明：单卡 80GB 不可行）',
  JSON.stringify(Object.keys(m?.refine?.output?.grids || {})) === '["1080p","2k"]', JSON.stringify(Object.keys(m?.refine?.output?.grids || {})))
ok('1080p graph = 1920×1088（32 对齐，多渲 8 行）', JSON.stringify(m?.refine?.output?.grids?.['1080p']?.graph) === '[1920,1088]')
ok('1080p delivery = 1920×1080（图内裁 4+4 行）', JSON.stringify(m?.refine?.output?.grids?.['1080p']?.delivery) === '[1920,1080]')
ok('2k graph = 2560×1440（32 对齐）', JSON.stringify(m?.refine?.output?.grids?.['2k']?.graph) === '[2560,1440]')
ok('2k delivery = 2560×1440（不裁）', JSON.stringify(m?.refine?.output?.grids?.['2k']?.delivery) === '[2560,1440]')
eq('默认网格 = 2k', m?.refine?.output?.default?.grid, '2k')
eq('crop=graph（1080p 要裁 1088→1080；2K 是恒等裁切）', m?.refine?.output?.crop, 'graph')
eq('sizing=grid', m?.refine?.output?.sizing, 'grid')
eq('training fps = 24', m?.refine?.temporal?.fps, 24)
ok('训练域 113–124 帧（IC 口径，不是 dense 的 121–362）',
  m?.refine?.temporal?.minFrames === 113 && m?.refine?.temporal?.maxFrames === 124,
  `${m?.refine?.temporal?.minFrames}–${m?.refine?.temporal?.maxFrames}`)
eq('requiresPrompt=true', m?.refine?.prompt?.required, true)
eq('redraw=true（会改内容）', m?.refine?.redraw, true)
ok('chunking=internal（显存由实现自管）', m?.refine?.chunking === 'internal')

console.log('\n[2] 注入点：声明的 params 都指向图里真实字段')
for (const key of ['source_video', 'prompt', 'seed', 'out_width', 'out_height', 'prefix', 'crop_x', 'crop_y', 'crop_w', 'crop_h']) {
  const to = m?.params?.[key]?.to
  ok(`params.${key} → 节点 ${to?.node}.${to?.field}`,
    Boolean(to && graph[to.node] && Object.prototype.hasOwnProperty.call(inputsOf(to.node), to.field)),
    JSON.stringify(to))
}

console.log('\n[3] 图：IC 条件 → 放大 → TargetLatent → HyperFlow/IC LoRA → 训练网格 → 解码 → 裁回')
for (const n of ['OpenH3ICPrepareDraft', 'OpenH3ICEncode', 'OpenH3ICTargetLatentGrid', 'OpenH3ICHyperFlow',
  'OpenH3ICHyperFlowSigmas', 'OpenH3ICVideoVAELoader', 'OpenH3RegenLora', 'OpenH3RegenFinish',
  'OpenH3RegenFastVAEDecode', 'LatentUpscaleModelLoader', 'MiniMaxH3LatentUpscaleWithModel',
  'CLIPLoader', 'UNETLoader', 'VAELoader', 'PrimitiveInt', 'ImageCrop']) {
  ok(`requiresNodes 含 ${n}`, m?.requiresNodes?.includes(n), JSON.stringify(m?.requiresNodes))
}
const nodeOf = (cls) => Object.keys(graph).find((id) => classOf(id) === cls)
const prep = nodeOf('OpenH3ICPrepareDraft')
const enc = nodeOf('OpenH3ICEncode')
const up = nodeOf('MiniMaxH3LatentUpscaleWithModel')
const tgt = nodeOf('OpenH3ICTargetLatentGrid')
const hf = nodeOf('OpenH3ICHyperFlow')
const lora = nodeOf('OpenH3RegenLora')
const sig = nodeOf('OpenH3ICHyperFlowSigmas')
const samp = nodeOf('SamplerCustomAdvanced')
const dec = nodeOf('OpenH3RegenFastVAEDecode')
const fin = nodeOf('OpenH3RegenFinish')
const save = nodeOf('SaveVideo')
const seed = nodeOf('PrimitiveInt')
ok('参考 = 草稿 latent（TargetLatent.reference 接回 Encode.draft）',
  JSON.stringify(inputsOf(tgt).reference_latent) === JSON.stringify([enc, 1]))
ok('目标 = 放大后的 latent（TargetLatent.target 接 upscale）',
  JSON.stringify(inputsOf(tgt).target_latent) === JSON.stringify([up, 0]))
ok('upscale 吃 Encode 的 draft latent',
  JSON.stringify(inputsOf(up).samples) === JSON.stringify([enc, 1]))
ok('采样器 latent = TargetLatent（AV + mask）', JSON.stringify(inputsOf(samp).latent_image) === JSON.stringify([tgt, 0]))
ok('采样器 SIGMAS = HyperFlow 网格', JSON.stringify(inputsOf(samp).sigmas) === JSON.stringify([sig, 0]))
ok('HyperFlow 在 UNET 之后、IC LoRA 之前（合并顺序）',
  classOf(inputsOf(hf).model?.[0]) === 'UNETLoader' && JSON.stringify(inputsOf(lora).model) === JSON.stringify([hf, 0]))
ok('sampler 用 euler（CFG 1）', classOf(inputsOf(samp).sampler?.[0]) === 'KSamplerSelect' &&
  inputsOf(inputsOf(samp).sampler?.[0]).sampler_name === 'euler')
ok('解码吃采样器输出', JSON.stringify(inputsOf(dec).samples) === JSON.stringify([samp, 0]))
ok('Finish 按 PrepareDraft.frame_count 裁回真实帧数',
  JSON.stringify(inputsOf(fin).frame_count) === JSON.stringify([prep, 1]))
ok('Finish 的 crop=none（2K 无行裁切）', inputsOf(fin).crop === 'none')
ok('Finish 接回源音轨（GetVideoComponents.audio）',
  classOf(inputsOf(inputsOf(fin).audio?.[0])?.video?.[0]) === 'LoadVideo')
const cropNode = nodeOf('ImageCrop')
ok('CreateVideo 的 images 过图内裁切（Finish.images -> ImageCrop -> CreateVideo）',
  classOf(nodeOf('CreateVideo')) !== undefined &&
  JSON.stringify(inputsOf(nodeOf('CreateVideo')).images) === JSON.stringify([cropNode, 0]) &&
  JSON.stringify(inputsOf(cropNode).image) === JSON.stringify([fin, 0]))
ok('CreateVideo 用 Finish 的 audio', JSON.stringify(inputsOf(nodeOf('CreateVideo')).audio) === JSON.stringify([fin, 1]))
ok('裁切矩形由 crop_x/y/w/h 注入（图里是 null 哨兵）',
  ['x', 'y', 'width', 'height'].every((k) => inputsOf(cropNode)[k] === null))
ok('同一个 seed 同时喂后验采样与噪声',
  JSON.stringify(inputsOf(enc).seed) === JSON.stringify([seed, 0]) &&
  JSON.stringify(inputsOf(nodeOf('RandomNoise')).noise_seed) === JSON.stringify([seed, 0]))
ok('目标网格尺寸由 out_width/out_height 注入', JSON.stringify([inputsOf(up).width, inputsOf(up).height]) === '[null,null]')
ok('HyperFlow / IC LoRA 用同一份 hyperflow_lora 资产',
  inputsOf(hf).hyperflow_lora === '$assets.hyperflow_lora' && inputsOf(sig).hyperflow_lora === '$assets.hyperflow_lora')

console.log('\n[4] 编译：资产解析 / 注入落位 / 无残留哨兵')
const built = buildGraphFromManifest(m, {
  source_video: 'u06.mp4', prompt: 'a woman speaks toward the camera', seed: 42,
  out_width: 1920, out_height: 1088, crop_x: 0, crop_y: 4, crop_w: 1920, crop_h: 1080, prefix: 'ic/u06',
})
const flat = JSON.stringify(built)
ok('无残留 $assets.', !flat.includes('$assets.'))
ok('source_video 落到 LoadVideo.file', built[nodeOf('LoadVideo')].inputs.file === 'u06.mp4')
ok('prompt 落到 IC Encode.caption', built[enc].inputs.caption === 'a woman speaks toward the camera')
ok('seed 落到 PrimitiveInt.value', built[seed].inputs.value === 42)
ok('out_width / out_height 落到放大器（1080p 口径 1920×1088）', built[up].inputs.width === 1920 && built[up].inputs.height === 1088)
ok('crop 矩形落到 ImageCrop（1088 -> 1080，y=4）',
  built[cropNode].inputs.x === 0 && built[cropNode].inputs.y === 4 &&
  built[cropNode].inputs.width === 1920 && built[cropNode].inputs.height === 1080)
ok('prefix 落到 SaveVideo.filename_prefix', built[save].inputs.filename_prefix === 'ic/u06')
ok('资产文件名已替换（UNET 用 full Ref2VA int8）',
  String(built[nodeOf('UNETLoader')].inputs.unet_name).includes('ref2va_int8_convrot'))
ok('IC LoRA / 曲线 / 解码器解析成非空文件名',
  [built[lora].inputs.lora_name, built[lora].inputs.curve_name, built[dec].inputs.vae_name].every((x) => x && !x.includes('$')))

console.log('\n[5] 尺寸规划：横版 2k；竖版由 runner 翻转（IC 只支持横版，节点会显式报错）')
const impl = normalizeRefineBlock(m)
const land = planRefine({ source: { w: 1344, h: 768, frames: 121, fps: 24 }, request: { target: '2k', fit: 'keep', input: 'video', hasPrompt: true }, impl })
ok('2k：render = 2560×1440', land.render.w === 2560 && land.render.h === 1440, JSON.stringify(land.render))
ok('2k：delivery = 2560×1440', land.delivery.w === 2560 && land.delivery.h === 1440)
ok('2k：裁切是恒等矩形（crop=graph 的固定注入）',
  JSON.stringify(land.crop) === JSON.stringify({ x: 0, y: 0, w: 2560, h: 1440 }), JSON.stringify(land.crop))
const hd = planRefine({ source: { w: 1344, h: 768, frames: 121, fps: 24 }, request: { target: '1080p', fit: 'keep', input: 'video', hasPrompt: true }, impl })
ok('1080p：render = 1920×1088（图内多渲 8 行）', hd.render.w === 1920 && hd.render.h === 1088, JSON.stringify(hd.render))
ok('1080p：delivery = 1920×1080', hd.delivery.w === 1920 && hd.delivery.h === 1080)
ok('1080p：居中裁 4+4 行（y=4 / h=1080）',
  JSON.stringify(hd.crop) === JSON.stringify({ x: 0, y: 4, w: 1920, h: 1080 }), JSON.stringify(hd.crop))
const port = planRefine({ source: { w: 768, h: 1344, frames: 121, fps: 24 }, request: { target: '2k', fit: 'keep', input: 'video', hasPrompt: true }, impl })
ok('竖版：按 runner 口径翻转为 1440×2560（IC TargetLatent 会拒绝）',
  port.render.w === 1440 && port.render.h === 2560, JSON.stringify(port.render))
throws('帧数低于 113 → 显式报错', () => planRefine({ source: { w: 1344, h: 768, frames: 80, fps: 24 }, request: { target: '2k', hasPrompt: true }, impl }), /低于/)
throws('帧数高于 124 → 显式报错', () => planRefine({ source: { w: 1344, h: 768, frames: 200, fps: 24 }, request: { target: '2k', hasPrompt: true }, impl }), /超过/)
throws('没有提示词 → 显式报错', () => planRefine({ source: { w: 1344, h: 768, frames: 121, fps: 24 }, request: { target: '2k', hasPrompt: false }, impl }), /提示词/)

console.log('\n[6] 校验器 fail-closed')
ok('原清单通过校验', validateManifest(m, ID).ok)
const noRefine = clone(m); delete noRefine.refine
ok('缺 refine 块 → 拒绝', !validateManifest(noRefine, ID).ok)
const badGrid = clone(m); badGrid.refine.output.grids['2k'].graph = [2550, 1440]
ok('graph 不对齐 32 → 拒绝', !validateManifest(badGrid, ID).ok)
const biggerDelivery = clone(m); biggerDelivery.refine.output.grids['2k'].delivery = [2560, 1600]
ok('delivery > graph → 拒绝', !validateManifest(biggerDelivery, ID).ok)
const noParam = clone(m); delete noParam.params.out_width
ok('缺 out_width 注入点 → 拒绝', !validateManifest(noParam, ID).ok)
const legacyBlock = clone(m); legacyBlock.upscale = { factor: 2 }
ok('同时声明旧块 upscale → 拒绝', !validateManifest(legacyBlock, ID).ok)

console.log('\n[7] 注册表：与 dense 版并列，缺节点如实置灰')
ok('quality 档能解析到本清单（按 id 可查）', Boolean(reg.byId[ID]))
ok('dense 版仍在（不被替代）', Boolean(reg.byId['open-h3-regenerate-2k']))
ok(`priority 低于 dense 版（${m?.priority} < ${reg.byId['open-h3-regenerate-2k']?.priority}）`,
  Number(m?.priority) < Number(reg.byId['open-h3-regenerate-2k']?.priority))
ok('requiresNodes 声明了 IC 采样适配节点（没装补丁会置灰而不是静默换实现）',
  ['OpenH3ICHyperFlow', 'OpenH3ICHyperFlowSigmas', 'OpenH3ICVideoVAELoader'].every((n) => m?.requiresNodes?.includes(n)))

console.log('\n[8] Sol-Attn 变体：与 dense IC 同一张图，只在 LoRA 与 guider 之间插 BlockSparseAttention')
{
  const ID2 = 'open-h3-regenerate-2k-ic-solattn'
  const m2 = reg.byId[ID2]
  ok(`${ID2} 已注册`, Boolean(m2))
  eq('capability=video.refine', m2?.capability, 'video.refine')
  eq('tier=quality', m2?.tier, 'quality')
  ok('priority 低于 dense IC（-36 < -35，不做隐式默认）',
    Number(m2?.priority) < Number(m?.priority), `${m2?.priority} vs ${m?.priority}`)
  ok('网格与 dense IC 一致（1080p + 2k）',
    JSON.stringify(Object.keys(m2?.refine?.output?.grids || {})) === '["1080p","2k"]')
  eq('crop=graph', m2?.refine?.output?.crop, 'graph')
  ok('训练域/提示词护栏与 dense IC 一致',
    m2?.refine?.temporal?.minFrames === 113 && m2?.refine?.temporal?.maxFrames === 124 &&
    m2?.refine?.temporal?.fps === 24 && m2?.refine?.prompt?.required === true && m2?.refine?.redraw === true)
  const g2 = m2?.graph || {}
  const cls2 = (id) => g2[id]?.class_type
  const nodeOf2 = (cls) => Object.keys(g2).find((id) => cls2(id) === cls)
  const bsa = nodeOf2('BlockSparseAttention')
  const lora2 = nodeOf2('OpenH3RegenLora')
  const guider2 = nodeOf2('BasicGuider')
  ok('插入了原生 BlockSparseAttention', Boolean(bsa))
  const bsaIn = bsa ? g2[bsa].inputs : {}
  eq('selection=sol-attn', bsaIn.selection, 'sol-attn')
  eq('tau=1', bsaIn['selection.tau'], 1)
  eq('start_percent=0.2', bsaIn.start_percent, 0.2)
  eq('min_tokens=12288', bsaIn.min_tokens, 12288)
  eq('extra_tokens=256', bsaIn.extra_tokens, 256)
  eq('sink_conditioning=exact_kv_and_rows', bsaIn.sink_conditioning, 'exact_kv_and_rows')
  ok('BSA 吃 IC LoRA 的输出', JSON.stringify(bsaIn.model) === JSON.stringify([lora2, 0]))
  ok('guider 吃 BSA 的输出', JSON.stringify(g2[guider2]?.inputs?.model) === JSON.stringify([bsa, 0]))
  ok('dense IC 清单里没有 BSA（两份清单不是同一份文件）',
    !Object.values(graph).some((n) => n.class_type === 'BlockSparseAttention'))
  ok('requiresNodes 含 BlockSparseAttention', m2?.requiresNodes?.includes('BlockSparseAttention'))
  const built2 = buildGraphFromManifest(m2, {
    source_video: 'u06.mp4', prompt: 'p', seed: 7,
    out_width: 2560, out_height: 1440, crop_x: 0, crop_y: 0, crop_w: 2560, crop_h: 1440, prefix: 'ic/sol',
  })
  ok('编译：无残留 $assets.', !JSON.stringify(built2).includes('$assets.'))
  ok('编译：BSA 参数与注入都落到图上',
    built2[bsa].inputs.selection === 'sol-attn' && built2[bsa].inputs.min_tokens === 12288 &&
    JSON.stringify(built2[bsa].inputs.model) === JSON.stringify([lora2, 0]))
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
