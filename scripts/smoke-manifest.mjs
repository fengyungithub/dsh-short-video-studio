/**
 * scripts/smoke-manifest.mjs — M1 冒烟测试。
 *
 * 验证三件事：
 *  1) 内置清单可加载且通过校验；
 *  2) buildGraphFromManifest 编译出的图「无残留哨兵 / 连线完整 / 注入值落到正确字段」；
 *  3) 编译图与旧 builder（buildFluxImageWorkflow / buildH3VideoWorkflow /
 *     buildH3ImageToVideoWorkflow）的节点类别多重集等价（翻译保真）。
 *
 * 纯图编译，不触网、不调 ComfyUI。
 * 用法：node scripts/smoke-manifest.mjs
 */

// 测试隔离：不读本机 ~/.dsh 里的真实配置（里面可能有用户自建策略/档位选择，
// 会把「未指定档位」「档位列表」等断言前提改掉）。纯逻辑测试一律跑在空配置上。
process.env.DSH_SVS_CONFIG = process.env.DSH_SVS_CONFIG || '/nonexistent/svs-smoke-config.json'

import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { loadBuiltinManifests, buildGraphFromManifest, validateManifest } from '../lib/manifest.js'
import { _internals } from '../lib/index.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const workflowsDir = join(__dirname, '..', 'workflows')

let failures = 0
function ok(cond, msg) {
  if (cond) { console.log('  ✓ ' + msg) }
  else { failures++; console.error('  ✗ ' + msg) }
}

function classTypes(graph) {
  return Object.values(graph).map((n) => n.class_type).sort()
}
function sameMultiset(a, b) {
  if (a.length !== b.length) return false
  const m = new Map()
  for (const x of a) m.set(x, (m.get(x) || 0) + 1)
  for (const x of b) { const c = m.get(x) || 0; if (c === 0) return false; m.set(x, c - 1) }
  return true
}

// 检查无残留哨兵 + 连线完整
function assertCleanGraph(graph, label) {
  const ids = new Set(Object.keys(graph))
  let sentinel = null
  const walk = (v) => {
    if (sentinel) return
    if (typeof v === 'string' && (v.includes('$assets.') || v === '$model')) sentinel = v
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  for (const node of Object.values(graph)) {
    for (const v of Object.values(node.inputs || {})) {
      walk(v)
      if (Array.isArray(v) && v.length >= 1 && typeof v[0] === 'string' && !ids.has(v[0])) {
        sentinel = `dangling wire ${JSON.stringify(v)}`
      }
    }
  }
  ok(!sentinel, `${label}: 无残留哨兵/悬空连线${sentinel ? '（发现: ' + sentinel + '）' : ''}`)
}

console.log('== 1) 加载 + 校验内置清单 ==')
const report = loadBuiltinManifests(workflowsDir)
ok(report.errors.length === 0, `无校验错误${report.errors.length ? '\n    ' + report.errors.join('\n    ') : ''}`)
// 图片与视频现在是**同一套档位契约**：一实现一文件（<家族>-<档位>[-<实现后缀>]），group=家族
// （见 docs/unified-tier-tool-design.md §3、docs/analysis/image-tier-resolution-contract.md v2）
const TIER_IMAGE_FAMILIES = ['flux-text2image', 'flux2-img2img', 'qwen-image-21-t2i', 'qwen-image-21-i2i']
// MiniMax-H3-Image：**只有 quality 一档 × 三实现**（面积 4 / 8 / 16 MP），id = <family>-quality-<suffix>
const H3_IMAGE_FAMILIES = ['minimax-h3-image-t2i', 'minimax-h3-image-i2i']
const H3_DEFAULT_AREA = 8430000   // 单份 quality 清单的默认面积（4K·8.4MP）
const H3_AREA = { '4mp': 4040000, '8mp': 8430000, '16mp': 16810000 }
// 同族内 8mp 首选（0 > -1 > -2）；同时避免顶掉 flux/qwen 的全局缺省（与它们的 0 打平后按 id 升序 ⇒ flux 仍第一）
const H3_PRIORITY = { '4mp': -1, '8mp': 0, '16mp': -2 }
const H3_LABEL = { '4mp': '2.7K · 4.2MP', '8mp': '4K · 8.4MP', '16mp': '5.5K · 16.8MP' }
const H3_16x9 = { '4mp': [2688, 1504], '8mp': [3872, 2176], '16mp': [5472, 3072] }
const H3_EST = {
  'minimax-h3-image-t2i': { '4mp': 6, '8mp': 12, '16mp': 28 },
  'minimax-h3-image-i2i': { '4mp': 46, '8mp': 57, '16mp': 81 },
}
const H3_NATIVE = { minArea: 4000000, maxArea: 20000000, preferredArea: 16810000 }
// qwen / flux 文生图：档位默认从「长边」迁到「面积」，16:9 反解必须与旧长边逐像素一致（零回归）
const TIER_AREAS = {
  'flux-text2image': { fast: 589824, balanced: 1032192, quality: 2359296 },
  'qwen-image-21-t2i': { fast: 589824, balanced: 1032192, quality: 2359296 },
}
const LEGACY_LONGSIDE = { fast: 1024, balanced: 1344, quality: 2048 }
const IMAGE_FAMILIES = [...TIER_IMAGE_FAMILIES, ...H3_IMAGE_FAMILIES]
const BUILTIN_IDS = [
  'extract-frame',
  ...TIER_IMAGE_FAMILIES.flatMap((f) => [`${f}-fast`, `${f}-balanced`, `${f}-quality`]),
  ...H3_IMAGE_FAMILIES.map((f) => `${f}-quality`),
  'minimax-h3-ref2v-fast-pika', 'minimax-h3-ref2v-balanced', 'minimax-h3-ref2v-balanced-sol',
  'minimax-h3-ref2v-quality', 'minimax-h3-ref2v-quality-sol',
  'minimax-h3-i2v-fast-pika', 'minimax-h3-i2v-quality', 'minimax-h3-i2v-quality-sol',
]
for (const id of BUILTIN_IDS) {
  ok(Boolean(report.byId[id]), `内置清单含 ${id}`)
}
// 旧的 fast / balanced 两档 H3 图片清单必须已删除（收敛为 quality 单清单，分辨率走面积轴）
for (const f of H3_IMAGE_FAMILIES) {
  for (const tier of ['fast', 'balanced']) {
    ok(!report.byId[`${f}-${tier}`], `${f}-${tier} 已删除（H3 图片收敛为 quality 单清单 + 面积轴）`)
  }
}
// 档位契约：每份**分档**清单必须声明 tier/group，且 modes 只剩本档（图片与视频同一把尺子）
for (const id of BUILTIN_IDS.filter((x) => x.startsWith('minimax-h3') || IMAGE_FAMILIES.some((f) => x.startsWith(f)))) {
  const m = report.byId[id]
  if (!m) continue
  ok(Boolean(m.tier && m.group), `${id} 声明 tier/group（tier=${m.tier} group=${m.group}）`)
  ok(Object.keys(m.modes || {}).join(',') === m.tier, `${id} 只有一个 mode 且名称＝档位`)
  // 已弃用的第三方 Sol 清单是 internal（不进产品面），不要求第三方节点预检
  if (id.endsWith('-sol') && !m.internal) ok(Array.isArray(m.requiresNodes) && m.requiresNodes.length > 0, `${id} 声明 requiresNodes（${(m.requiresNodes || []).join(',')}）`)
}
// 面积 → 16:9 画幅（仅用于锁死「与旧长边口径一致」，真实尺寸由引擎按画布比例反解）
const areaTo16x9 = (area) => {
  const w = Math.max(32, Math.round(Math.sqrt((area * 16) / 9) / 32) * 32)
  return [w, Math.max(32, Math.round(((w * 9) / 16) / 32) * 32)]
}
const nativeOk = (m, name) => {
  const n = m.resolution?.native
  return ok(Boolean(n && Number.isInteger(n.minArea) && Number.isInteger(n.maxArea) && n.minArea > 0 && n.minArea <= n.maxArea),
    `${name} 声明 resolution.native 区间（${JSON.stringify(n)}）`)
}
// 图片清单的分辨率契约（v2）：t2i 只写「默认面积」（不再写 longSide），面积 → 宽高由引擎反解
for (const [f, areas] of Object.entries(TIER_AREAS)) {
  for (const tier of ['fast', 'balanced', 'quality']) {
    const m = report.byId[`${f}-${tier}`]
    if (!m) continue
    ok(m.resolution?.policy === 'aspect-ratio', `${f}-${tier} resolution.policy=aspect-ratio（跟随画布比例）`)
    ok(m.modes?.[tier]?.area === areas[tier] && m.resolution?.area === areas[tier],
      `${f}-${tier} 面积语义：modes.${tier}.area = resolution.area = ${areas[tier]}`)
    ok(m.modes?.[tier]?.longSide === undefined && m.resolution?.longSide === undefined,
      `${f}-${tier} 不再声明 longSide（尺寸由引擎按面积反解）`)
    const [w] = areaTo16x9(areas[tier])
    ok(w === LEGACY_LONGSIDE[tier], `${f}-${tier} 16:9 反解长边=${w}＝旧长边 ${LEGACY_LONGSIDE[tier]}（零回归）`)
    nativeOk(m, `${f}-${tier}`)
    ok(m.resolution?.native?.minArea === 589824 && m.resolution?.native?.maxArea === 4194304 && m.resolution?.native?.preferredArea === 2359296,
      `${f}-${tier} native = 0.59–4.19MP（preferred 2.36MP）`)
  }
}
// i2i（qwen / flux2）：**v1.21 起全部 aspect-ratio**。
//
// 为什么改：以前这两个家族的 i2i 是 follow-input（输出尺寸跟随第一张参考图），
// 后果是「参考图 2:3、想要 4:5 的大头照」根本做不到——只能先把参考图裁成 4:5 再喂。
// 而尺寸口径（aspect-ratio / follow-input）本就该是**与档位正交的一个维度**，
// 不该由实现家族决定。改法（图结构层面）：
//   qwen：KSampler.latent_image 从 TextEncodeQwenImage21 的第 3 路（参考图 latent）
//         改为 EmptySD3LatentImage(width,height)；resolution 设 0 = 参考图保留原尺寸
//   flux2：ImageScaleToTotalPixels(megapixels) 改为 ImageScale(width,height)
// 两者都让「参考图提供内容，宽高由调用方给」。
for (const f of ['flux2-img2img', 'qwen-image-21-i2i']) {
  for (const tier of ['fast', 'balanced', 'quality']) {
    const m = report.byId[`${f}-${tier}`]
    if (!m) continue
    ok(m.resolution?.policy === 'aspect-ratio', `${f}-${tier} resolution.policy=aspect-ratio（画布比例 × 目标面积）`)
    ok(m.params?.width !== undefined && m.params?.height !== undefined,
      `${f}-${tier} 有 width/height 注入点（显式宽高可覆盖）`)
    ok(m.resolution?.native?.minArea === 500000 && m.resolution?.native?.maxArea === 4194304, `${f}-${tier} native = 0.5–4.19MP`)
    // 参考图的编码尺寸仍要可控（不挤占输出尺寸）：qwen 用 resolution，flux2 用 ImageScale 的宽高本身
    ok(m.params?.width?.inject === 'scalar' && m.params?.height?.inject === 'scalar',
      `${f}-${tier} width/height 是 scalar 注入`)
  }
}
// MiniMax-H3-Image：quality **一份清单**（默认面积 8.43MP）——分辨率由 area/long_side/imageCanvas 表达，
// 不再用三份"同名不同分辨率"的清单冒充三个实现。
for (const f of H3_IMAGE_FAMILIES) {
  const id = `${f}-quality`
  const m = report.byId[id]
  ok(Boolean(m), `内置清单含 ${id}`)
  if (!m) continue
  ok(m.tier === 'quality' && m.group === f, `${id} tier=quality group=${f}`)
  ok(m.modes?.quality?.area === H3_DEFAULT_AREA && m.resolution?.area === H3_DEFAULT_AREA, `${id} 默认面积 ${H3_DEFAULT_AREA}px（4K·8.4MP，可用 area 覆盖）`)
  ok(m.resolution?.policy === 'aspect-ratio', `${id} resolution.policy=aspect-ratio（画布比例 × 面积）`)
  ok(JSON.stringify(m.resolution?.native) === JSON.stringify(H3_NATIVE), `${id} native=${JSON.stringify(m.resolution?.native)}`)
  ok(m.modes?.quality?.longSide === undefined && m.resolution?.longSide === undefined, `${id} 不写 longSide（面积 → 尺寸由引擎反解）`)
  const [w, h] = areaTo16x9(H3_DEFAULT_AREA)
  ok(w === 3872 && h === 2176, `${id} 16:9 反解=${w}×${h}`)
  ok(m.params?.width !== undefined && m.params?.height !== undefined, `${id} 有 width/height 注入点（显式宽高可覆盖）`)
  ok((m.requiresNodes || []).includes('MiniMaxH3ImageConditioning'), `${id} requiresNodes 含 MiniMaxH3ImageConditioning（ComfyUI 0.45.0+）`)
  ok(!report.byId[`${f}-quality-4mp`] && !report.byId[`${f}-quality-8mp`] && !report.byId[`${f}-quality-16mp`],
    `${f}: 旧的 3 份 quality 变体已删除（收敛为单清单）`)
}
// H3 i2i 必须有参考图槽（comfy_generate_image 的 ref_nodes → capability=image.image2image 的接线目标）
{
  const id = 'minimax-h3-image-i2i-quality'
  const m = report.byId[id]
  ok(Boolean(m), `内置清单含 ${id}`)
  if (m) {
    ok(m.capability === 'image.image2image', `${id} capability=image.image2image`)
    ok(m.params?.refs !== undefined && m.params.refs.inject === 'image', `${id} 声明参考图槽 refs（inject=image）`)
  }
}
// 同族内 quality 档必须比 fast 档大（面积/预算单调递增）——防止生成器写反
for (const f of IMAGE_FAMILIES) {
  const fast = report.byId[`${f}-fast`]
  const quality = report.byId[`${f}-quality`]
  if (!fast || !quality) continue
  const sizeOf = (m) => m.modes[m.tier]?.area ?? m.modes[m.tier]?.referencePixels
  ok(sizeOf(quality) > sizeOf(fast), `${f}: quality 档预算 > fast 档（${sizeOf(fast)} → ${sizeOf(quality)}）`)
}

console.log('== 2) FLUX 文生图 vs buildFluxImageWorkflow ==')
{
  const m = report.byId['flux-text2image-balanced']
  const job = { prompt: '一只狐狸', width: 1344, height: 768, seed: 7, steps: 20, guidance: 3.5, prefix: 'canvas/s/x' }
  const g = buildGraphFromManifest(m, job)
  assertCleanGraph(g, 'flux')
  ok(g['5'].inputs.text === job.prompt, 'prompt 注入到 CLIPTextEncode.text')
  ok(g['8'].inputs.noise_seed === job.seed, 'seed 注入到 RandomNoise')
  ok(g['5b'].inputs.guidance === job.guidance, 'guidance 注入到 FluxGuidance')
  ok(g['7'].inputs.steps === job.steps, 'steps 注入到 Flux2Scheduler')
  ok(g['4'].inputs.width === job.width && g['6'].inputs.width === job.width && g['7'].inputs.width === job.width, 'width 多目标注入（3 处）')
  ok(g['13'].inputs.filename_prefix === job.prefix, 'prefix 注入到 SaveImage')
  const ref = _internals.buildFluxImageWorkflow({ ...job, filenamePrefix: job.prefix })
  ok(sameMultiset(classTypes(g), classTypes(ref)), `节点类别多重集与旧 builder 一致（${classTypes(g).length} 节点）`)
}

console.log('== 2b) Qwen-Image 2.1 文生图 / 图生图（官方模板图结构）==')
{
  // 文生图：官方模板 image_qwen_image_2_1_t2i 的形状（Latent 由 EmptyLatentImage 给，尺寸可注入）
  const m = report.byId['qwen-image-21-t2i-quality']
  ok(m.capability === 'image.text2image', 't2i 能力=image.text2image')
  ok(Array.isArray(m.requiresNodes) && m.requiresNodes.includes('TextEncodeQwenImage21'), 't2i 声明 requiresNodes=TextEncodeQwenImage21')
  const g = buildGraphFromManifest(m, { prompt: '一只狐狸', width: 1344, height: 768, seed: 11, steps: 40, prefix: 'canvas/s/q' })
  assertCleanGraph(g, 'qwen t2i')
  ok(g['4'].class_type === 'TextEncodeQwenImage21' && g['4'].inputs.prompt === '一只狐狸', 'prompt 注入 TextEncodeQwenImage21')
  ok(g['2'].inputs.type === 'qwen_image', 'CLIPLoader type=qwen_image')
  ok(g['5'].inputs.width === 1344 && g['5'].inputs.height === 768, 'width/height 注入 EmptyLatentImage（任意画幅）')
  ok(g['6'].inputs.steps === 40 && g['6'].inputs.seed === 11, 'steps/seed 注入 KSampler')
  ok(g['6'].inputs.model[0] === '1' && g['1'].class_type === 'UNETLoader', '$model 哨兵解析到 UNETLoader')
  ok(g['6'].inputs.cfg === 1 && g['6'].inputs.sampler_name === 'euler', 'cfg=1 + euler（官方路径，shift 由模型内部固定）')
  ok(g['6'].inputs.latent_image[0] === '5' && g['7'].inputs.samples[0] === '6', '采样/解码连线完整')
  ok(!Object.keys(g['4'].inputs).some((k) => k.startsWith('images.')), 't2i 不挂参考图槽位（Latent 由 EmptyLatentImage 给）')

  // 图生图：官方模板 image_qwen_image_2_1_image_edit 的形状（Latent 由 text encode 节点给 = 跟随 image_1 尺寸）
  const m2 = report.byId['qwen-image-21-i2i-quality']
  ok(m2.capability === 'image.image2image', 'i2i 能力=image.image2image')
  ok((m2.requiresNodes || []).includes('QwenImage21Cache'), 'i2i 声明 requiresNodes 含 QwenImage21Cache')
  const g2 = buildGraphFromManifest(m2, { prompt: '换衣服', seed: 5, prefix: 'canvas/s/q', refs: ['a.png', 'b.png', 'c.png'] })
  assertCleanGraph(g2, 'qwen i2i')
  for (const [i, name] of ['a.png', 'b.png', 'c.png'].entries()) {
    const wire = g2['5'].inputs[`images.image_${i + 1}`]
    ok(Array.isArray(wire) && g2[wire[0]] && g2[wire[0]].class_type === 'LoadImage' && g2[wire[0]].inputs.image === name,
      `refs[${i}] 落到 images.image_${i + 1}（内嵌算术 ${'${i+1}'}，节点槽位 1 起）`)
  }
  ok(g2['5'].inputs['images.image_0'] === undefined, '不产生越界的 images.image_0（节点槽位从 1 开始）')
  ok(g2['5'].inputs.vae[0] === '3', 'TextEncodeQwenImage21 接 VAE（参考图要进 reference_latents）')
  // v1.21：KSampler 的 latent 不再取参考图那一路，而是取一个可注入宽高的空 latent（aspect-ratio）
  ok(g2[g2['6'].inputs.latent_image[0]]?.class_type === 'EmptySD3LatentImage',
    'KSampler.latent 取空 latent（输出尺寸由 width/height 注入，不跟随参考图）')
  ok(g2['5'].inputs.resolution === 0, 'TextEncodeQwenImage21 的 resolution=0（参考图保留原尺寸，只提供内容）')
  ok(g2['6'].inputs.model[0] === '4' && g2['4'].class_type === 'QwenImage21Cache', 'model 经 QwenImage21Cache 进采样器')
  ok(g2['4'].inputs.model[0] === '1' && g2['4'].inputs.dtype === 'int8', 'cache 吃 $model 哨兵，dtype=int8')
  // v1.21：resolution 固定 0 = 参考图保留原尺寸（尺寸改由空 latent 的 width/height 决定）
  ok(g2['5'].inputs.resolution === 0, `quality 档 resolution=${g2['5'].inputs.resolution}（参考图保留原尺寸，尺寸走空 latent）`)
  const gFast = buildGraphFromManifest(report.byId['qwen-image-21-i2i-fast'], { prompt: 'x', seed: 1, prefix: 'p', refs: ['a.png'] })
  ok(gFast['5'].inputs.resolution === 0, `fast 档 resolution=${gFast['5'].inputs.resolution}`)
  const g3 = buildGraphFromManifest(m2, { prompt: 'x', seed: 1, prefix: 'p' })
  ok(!Object.keys(g3['5'].inputs).some((k) => k.startsWith('images.')), '无 refs 时不留 null 槽位（ComfyUI 会拒 null 输入）')
  // v1.21：i2i **要**把 width/height 注入图（aspect-ratio：参考图给内容，宽高由调用方给）
  const gW = buildGraphFromManifest(m2, { prompt: 'x', width: 2048, height: 2048, seed: 1, prefix: 'p', refs: ['a.png'] })
  ok(Object.values(gW).some((n) => n.inputs && n.inputs.width === 2048),
    'i2i 把 width/height 注入空 latent（aspect-ratio：参考图不再决定输出尺寸）')
}

console.log('== 2c) MiniMax-H3-Image 文生图 / 图生图（官方路线图结构）==')
{
  // 文生图：同一个条件节点同时吃 prompt 与画布推导的 width/height，latent 由它的输出给（官方模板形状）
  const m = report.byId['minimax-h3-image-t2i-quality']
  const g = buildGraphFromManifest(m, { prompt: '一只狐狸', width: 1344, height: 768, seed: 11, steps: 6, prefix: 'canvas/s/h3' })
  assertCleanGraph(g, 'h3 t2i')
  ok(g['4'].class_type === 'MiniMaxH3ImageConditioning' && g['4'].inputs.prompt === '一只狐狸', 'prompt 注入 MiniMaxH3ImageConditioning')
  ok(g['4'].inputs.width === 1344 && g['4'].inputs.height === 768, 'width/height 注入条件节点（画布比例 × 本档长边）')
  ok(g['6'].inputs.seed === 11 && g['6'].inputs.steps === 6, 'seed/steps 注入 KSampler（6 步是权重烘死的网格）')
  ok(g['6'].inputs.latent_image[0] === '4' && g['6'].inputs.latent_image[1] === 1, 'KSampler.latent 取条件节点的 latent 输出')
  ok(g['4'].inputs.vae[0] === '3' && g['3'].class_type === 'VAELoader', '条件节点接 VAE（文本条件与参考图编码同一入口）')
  ok(g['2'].class_type === 'CLIPLoader' && g['2'].inputs.type === 'minimax', 'CLIPLoader type=minimax（与 H3 视频共用文本编码器）')

  // 图生图：refs → LoadImage → 条件节点 images.image_N（1 起）；尺寸仍可注入（Q7），无 refs 不留空槽
  const m2 = report.byId['minimax-h3-image-i2i-quality']
  const g2 = buildGraphFromManifest(m2, { prompt: '换外套', width: 1344, height: 768, seed: 5, steps: 6, prefix: 'canvas/s/h3', refs: ['a.png', 'b.png'] })
  assertCleanGraph(g2, 'h3 i2i')
  ok(g2['4'].inputs.prompt === '换外套' && g2['4'].inputs.width === 1344 && g2['4'].inputs.height === 768, 'i2i prompt/尺寸同样注入条件节点')
  for (const [i, name] of ['a.png', 'b.png'].entries()) {
    const wire = g2['4'].inputs[`images.image_${i + 1}`]
    ok(Array.isArray(wire) && g2[wire[0]] && g2[wire[0]].class_type === 'LoadImage' && g2[wire[0]].inputs.image === name,
      `refs[${i}] 落到 images.image_${i + 1}（节点槽位 1 起）`)
  }
  ok(g2['4'].inputs['images.image_0'] === undefined, '不产生越界的 images.image_0（节点槽位从 1 开始）')
  ok(g2['4'].inputs.vae[0] === '3', 'i2i 条件节点接 VAE（参考图要进 reference latents）')
  const gNoRef = buildGraphFromManifest(m2, { prompt: 'x', seed: 1, steps: 6, prefix: 'p' })
  ok(!Object.keys(gNoRef['4'].inputs).some((k) => k.startsWith('images.')), '无 refs 时不留 null 槽位（ComfyUI 会拒 null 输入）')
}

console.log('== 3) H3 参考绑定视频 vs buildH3VideoWorkflow ==')
for (const mode of ['quality', 'fast']) {
  const m = report.byId[mode === 'fast' ? 'minimax-h3-ref2v-fast-pika' : 'minimax-h3-ref2v-quality']
  const job = { prompt: '狐狸说话', width: mode === 'fast' ? 832 : 1344, height: mode === 'fast' ? 480 : 768, length: 124, seed: 3, steps: mode === 'fast' ? 4 : 20, fps: 24, refs: ['a.png', 'b.png'], prefix: 'canvas/s/s01', mode }
  const g = buildGraphFromManifest(m, job)
  assertCleanGraph(g, `ref2v-${mode}`)
  ok(g['5'].inputs.prompt === job.prompt, `[${mode}] prompt 注入`)
  ok(g['5'].inputs.width === job.width && g['5'].inputs.height === job.height, `[${mode}] width/height 注入`)
  ok(Array.isArray(g['5'].inputs['ref_images.ref_image_0']) && Array.isArray(g['5'].inputs['ref_images.ref_image_1']), `[${mode}] refs 展开为两条连线`)
  // 节点 id 随实现不同（Pika 系会多插 LoRA/VAE 节点）——按清单声明的注入目标找，不写死 id
  const stepId = m.params?.steps?.to?.node
    || Object.keys(g).find((id) => g[id].class_type === 'BasicScheduler')
  if (stepId) ok(g[stepId].inputs.steps === job.steps, `[${mode}] steps 注入（${job.steps}）`)
  else ok(true, `[${mode}] steps 由实现内建（无独立 scheduler 注入点）`)
  const fpsId = Object.keys(g).find((id) => g[id].inputs && g[id].inputs.fps !== undefined)
  ok(Boolean(fpsId) && g[fpsId].inputs.fps === 24, `[${mode}] fps 注入`)
  // 旧 builder 只覆盖无加速件的基础图；Pika 系（多 LoRA/VAE 节点）不参与该等价性比较
  if (mode === 'quality') {
    const ref = _internals.buildH3VideoWorkflow({ ...job, filenamePrefix: job.prefix, refComfyNames: job.refs })
    ok(sameMultiset(classTypes(g), classTypes(ref)), `[${mode}] 节点类别多重集与旧 builder 一致（${classTypes(g).length} 节点）`)
  }
}

console.log('== 4) H3 首/末帧串联 vs buildH3ImageToVideoWorkflow ==')
for (const mode of ['quality', 'fast']) {
  const m = report.byId[mode === 'fast' ? 'minimax-h3-i2v-fast-pika' : 'minimax-h3-i2v-quality']
  const job = { prompt: '续接镜头', width: mode === 'fast' ? 832 : 1344, height: mode === 'fast' ? 480 : 768, length: 124, seed: 5, steps: mode === 'fast' ? 4 : 20, fps: 24, first_frame: 'f.png', last_frame: 'l.png', prefix: 'canvas/s/s02', mode }
  const g = buildGraphFromManifest(m, job)
  assertCleanGraph(g, `i2v-${mode}`)
  ok(Array.isArray(g['5'].inputs.first_frame), `[${mode}] first_frame 注入为连线`)
  ok(Array.isArray(g['5'].inputs.last_frame), `[${mode}] last_frame 注入为连线`)
  // first_frame 链：LoadImage → ImageScale(宽高=${width}/${height}) → 5.first_frame
  const ffId = g['5'].inputs.first_frame[0]
  ok(g[ffId] && g[ffId].class_type === 'ImageScale', `[${mode}] first_frame 末端是 ImageScale`)
  ok(g[ffId].inputs.width === job.width && g[ffId].inputs.height === job.height, `[${mode}] ImageScale 宽高来自 ${job.width}/${job.height} 模板`)
  if (mode === 'quality') {   // 旧 builder 不含 Pika LoRA；fast 用 Pika 实现，不参与等价比较
    const ref = _internals.buildH3ImageToVideoWorkflow({ ...job, filenamePrefix: job.prefix, firstFrameComfyName: job.first_frame, lastFrameComfyName: job.last_frame })
    ok(sameMultiset(classTypes(g), classTypes(ref)), `[${mode}] 节点类别多重集与旧 builder 一致（${classTypes(g).length} 节点）`)
  }
}

console.log('== 5) 校验器拒绝坏清单 ==')
{
  const bad = validateManifest({ id: 'x', capability: 'video.reference2video', graph: { "1": { class_type: "Foo", inputs: { a: "$assets.missing" } } }, params: {} }, 'bad')
  ok(!bad.ok, '拒绝引用未声明资产的清单')
  const bad2 = validateManifest({ id: 'x', capability: 'not.a.capability', graph: {}, params: {} }, 'bad2')
  ok(!bad2.ok, '拒绝未知 capability')
}

console.log('')
if (failures) {
  console.error(`✗ 失败 ${failures} 项`)
  process.exit(1)
} else {
  console.log(`✓ 全部通过：${report.manifests.length} 份清单校验通过，编译图与旧 builder 等价`)
}
