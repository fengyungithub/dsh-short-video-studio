/**
 * scripts/smoke-capability-contract.mjs —— 能力面契约（V2）回归
 *
 * 覆盖三件事：
 *   1. 契约解析：优先级（调用 > 项目 > 清单 > 形状兜底）、拼错 id 不静默、
 *      内联 requiredSections、free 放行；
 *   2. 时序约束：lengthGrid → timing，含 maxDurationFrames 的兼容；
 *   3. 形状与契约解耦：r2v 形状 + i2va 契约是合法组合（V1 实证的核心修复）。
 *
 * 不渲染、不调 ComfyUI、不写画布。
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  BUILTIN_PROMPT_CONTRACTS,
  resolvePromptContract,
  normalizeContract,
  timingFromManifest,
  missingSections,
  missingAlignment,
} from '../lib/capability-contract.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const loadManifest = (id) => JSON.parse(readFileSync(join(root, 'workflows', `${id}.json`), 'utf8'))

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; return true }
  fail++
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`)
  return false
}
function eq(name, actual, expected) {
  return ok(name, JSON.stringify(actual) === JSON.stringify(expected),
    `实际 ${JSON.stringify(actual)} / 期望 ${JSON.stringify(expected)}`)
}

// ---------------------------------------------------------------------------
// [1] 契约解析优先级
// ---------------------------------------------------------------------------
console.log('[1] 契约解析优先级')
const ref2v = loadManifest('minimax-h3-ref2v-balanced')
const i2v = loadManifest('minimax-h3-i2v-balanced')

// v1.23（Q5 拍板）：形状兜底 = 该形状的官方结构（r2v 六段式 / i2v 三段式）。
// 旧行为（free）会漏检结构漂移；外部 skill 有自己的规范时在 gates.json 里声明 h3.contract。
eq('无声明 → r2v 兜底六段式',
  resolvePromptContract({ capability: 'video.reference2video', manifest: null }).id, 'minimax-h3-ref2va')
eq('无声明 → i2v 兜底三段式',
  resolvePromptContract({ capability: 'video.image2video', manifest: null }).id, 'minimax-h3-i2va')
eq('形状兜底的 source 标记', resolvePromptContract({ capability: 'video.reference2video' }).source, 'shape-default')

// 项目声明覆盖形状兜底
eq('项目声明优先于形状兜底',
  resolvePromptContract({ capability: 'video.reference2video', settings: { promptContract: 'minimax-h3-i2va' } }).id,
  'minimax-h3-i2va')
eq('项目声明的 source', 
  resolvePromptContract({ capability: 'video.reference2video', settings: { promptContract: 'minimax-h3-i2va' } }).source,
  'project')

// 调用参数覆盖项目声明
eq('调用参数优先于项目声明',
  resolvePromptContract({
    capability: 'video.reference2video',
    settings: { promptContract: 'minimax-h3-i2va' },
    override: 'minimax-h3-ref2va',
  }).id, 'minimax-h3-ref2va')
eq('调用参数的 source',
  resolvePromptContract({ capability: 'video.reference2video', override: 'minimax-h3-i2va' }).source, 'call')

// 清单声明
eq('清单声明生效',
  resolvePromptContract({ capability: 'video.reference2video', manifest: { promptContract: 'free' } }).id, 'free')
eq('清单声明的 source',
  resolvePromptContract({ capability: 'video.reference2video', manifest: { promptContract: 'free' } }).source, 'manifest')

// ---------------------------------------------------------------------------
// [2] 拼错 / 非法输入不静默
// ---------------------------------------------------------------------------
console.log('[2] 非法契约不静默')
const typo = resolvePromptContract({ capability: 'video.reference2video', override: 'minimax-h3-ref2vaa' })
ok('拼错的 id 标记 unknown', typo.unknown === true)
ok('拼错的 id 不当作 free 放行', typo.requiredSections.length === 0 && typo.unknown === true)
eq('空字符串不覆盖（回落形状 → 六段式）',
  resolvePromptContract({ capability: 'video.reference2video', override: '' }).id, 'minimax-h3-ref2va')

// 内联 requiredSections
const inline = resolvePromptContract({ capability: 'video.reference2video', override: { requiredSections: ['a_sec', 'b_sec'] } })
eq('内联 requiredSections 生效', inline.requiredSections, ['a_sec', 'b_sec'])
ok('内联不标记 unknown', !inline.unknown)
// 数组简写
eq('数组简写 = inline', normalizeContract(['x', 'y']).requiredSections, ['x', 'y'])

// ---------------------------------------------------------------------------
// [3] 内置契约表自洽
// ---------------------------------------------------------------------------
console.log('[3] 内置契约表')
eq('ref2va 六段', BUILTIN_PROMPT_CONTRACTS['minimax-h3-ref2va'].requiredSections.length, 6)
eq('i2va 三段', BUILTIN_PROMPT_CONTRACTS['minimax-h3-i2va'].requiredSections.length, 3)
eq('i2va 需要对齐指令', BUILTIN_PROMPT_CONTRACTS['minimax-h3-i2va'].requiresAlignmentLine, true)
eq('ref2va 不需要对齐指令', BUILTIN_PROMPT_CONTRACTS['minimax-h3-ref2va'].requiresAlignmentLine, false)
eq('free 不校验任何段', BUILTIN_PROMPT_CONTRACTS.free.requiredSections, [])

// ---------------------------------------------------------------------------
// [4] 时序约束（从 lengthGrid 推导）
// ---------------------------------------------------------------------------
console.log('[4] 时序约束')
const timing = timingFromManifest(ref2v)
eq('frameStep 来自 lengthGrid', timing.frameStep, 17)
eq('minFrames 来自 offset', timing.minFrames, 5)
eq('maxFrames 认 maxDurationFrames', timing.maxFrames, 310)
eq('fps 默认 24', timing.fps, 24)
eq('无 lengthGrid → null', timingFromManifest({}), null)
eq('非法 lengthGrid → null', timingFromManifest({ lengthGrid: [0, 0] }), null)
// 显式 minFrames/maxFrames 优先
eq('显式 maxFrames 优先于 maxDurationFrames',
  timingFromManifest({ lengthGrid: [17, 5], constraints: { maxFrames: 400, maxDurationFrames: 310 } }).maxFrames, 400)

// ---------------------------------------------------------------------------
// [5] 段校验语义
// ---------------------------------------------------------------------------
console.log('[5] 段校验')
const sixSection = 'subject_definitions: a\nsummary: b\nretention_analysis: c\ndetailed_description: d\noverall_soundscape: e\nnon_diegetic_music: f'
eq('六段齐全 → 无缺失', missingSections(sixSection, BUILTIN_PROMPT_CONTRACTS['minimax-h3-ref2va']), [])
eq('缺统一点名', missingSections('overall_soundscape: e', BUILTIN_PROMPT_CONTRACTS['minimax-h3-ref2va']).length, 5)
eq('free 契约永远不缺失', missingSections('随便什么', BUILTIN_PROMPT_CONTRACTS.free), [])
// 大小写 / 行首缩进容差
eq('缩进与大小写容差', missingSections('  Subject_Definitions: a', { requiredSections: ['subject_definitions'] }), [])

// 对齐指令
ok('i2va 缺对齐指令被点名',
  missingAlignment('integrated_multimodal_description: x', BUILTIN_PROMPT_CONTRACTS['minimax-h3-i2va']) === true)
ok('i2va 有对齐指令通过',
  missingAlignment('For the target video, at 0.00 seconds...\nintegrated_multimodal_description: x', BUILTIN_PROMPT_CONTRACTS['minimax-h3-i2va']) === false)
ok('ref2va 不查对齐指令',
  missingAlignment('nothing', BUILTIN_PROMPT_CONTRACTS['minimax-h3-ref2va']) === false)

// ---------------------------------------------------------------------------
// [6] 核心：形状与契约解耦（V1 实证的修复点）
// ---------------------------------------------------------------------------
console.log('[6] 形状 × 契约解耦')
// shuohao-skills 的真实形态：参考图绑定（r2v 形状）+ 三段式提示词（i2va 契约）
const shuohaoPrompt = 'integrated_multimodal_description: a\noverall_soundscape: b\nnon_diegetic_music: c'
const asR2vDefault = resolvePromptContract({ capability: 'video.reference2video', manifest: ref2v })
// v1.23：r2v 默认契约回到六段式——三段式会被拒；要支持就得在 gates.json 里声明 i2va。
ok('v1.23：r2v 形状 + 默认六段式会拒绝三段式（回归到可检出的状态）',
  missingSections(shuohaoPrompt, asR2vDefault).length > 0,
  '形状兜底是 ref2va；外部 skill 应声明 h3.contract')
const asR2vDeclared = resolvePromptContract({
  capability: 'video.reference2video',
  manifest: ref2v,
  override: 'minimax-h3-i2va',
})
eq('修复：r2v 形状 + 声明 i2va 契约 → 三段式通过',
  missingSections(shuohaoPrompt, asR2vDeclared), [])
eq('该组合的契约 id', asR2vDeclared.id, 'minimax-h3-i2va')

// i2v 清单自己声明契约时，能力形状不同也能各自正确
// 清单自己声明契约时仍按清单走（能力形状不参与猜测）
eq('i2v 清单声明了契约就按清单',
  resolvePromptContract({ capability: 'video.image2video', manifest: i2v }).id,
  (i2v && i2v.promptContract && (i2v.promptContract.id || i2v.promptContract)) || 'minimax-h3-i2va')

// ---------------------------------------------------------------------------
// [7] 与插件 snapLengthToGrid 交叉验证（防本模块与真实实现漂移）
// ---------------------------------------------------------------------------
console.log('[7] 与真实实现交叉验证')
const { _internals, apply } = await import('../lib/index.js')
const snap = _internals?.snapLengthToGrid
ok('snapLengthToGrid 可取得', typeof snap === 'function')
if (typeof snap === 'function') {
  const t = timingFromManifest(ref2v)
  const bad = []
  for (let fr = 1; fr <= 400; fr++) {
    const mine = fr <= t.minFrames ? t.minFrames : t.minFrames + Math.ceil((fr - t.minFrames) / t.frameStep) * t.frameStep
    const theirs = snap(fr, [t.frameStep, t.minFrames])
    if (mine !== theirs) bad.push({ fr, mine, theirs })
  }
  ok('向上取整逐帧一致（1–400 帧）', bad.length === 0, bad.length ? `前几处：${JSON.stringify(bad.slice(0, 3))}` : '')
}

// ---------------------------------------------------------------------------
// [8] 全量 H3 清单都能推出 timing
// ---------------------------------------------------------------------------
console.log('[8] 全量清单覆盖率')
import { readdirSync } from 'node:fs'
const files = readdirSync(join(root, 'workflows')).filter((f) => f.endsWith('.json'))
let h3Total = 0
let h3WithTiming = 0
const noTiming = []
for (const f of files) {
  const m = JSON.parse(readFileSync(join(root, 'workflows', f), 'utf8'))
  if (!String(m.id || '').startsWith('minimax-h3-')) continue
  h3Total++
  if (timingFromManifest(m)) h3WithTiming++
  else noTiming.push(m.id)
}
ok(`H3 清单 ${h3WithTiming}/${h3Total} 能推出 timing`, h3Total > 0 && h3WithTiming / h3Total > 0.9,
  noTiming.length ? `缺 lengthGrid：${noTiming.slice(0, 5).join(', ')}…` : '')

// ---------------------------------------------------------------------------
// [9] check_shot_plan 工具：注册、schema、纯计算行为
// ---------------------------------------------------------------------------
console.log('[9] check_shot_plan 工具')
{
  // 用最小 mock ctx 走真实 execute（同 e2e-interpolate 的模式）：验证工具层而不碰真实画布
  const os = await import('node:os')
  const fsmod = await import('node:fs')
  const pmod = await import('node:path')
  const tmpRoot = fsmod.mkdtempSync(pmod.join(os.tmpdir(), 'svs-contract-'))
  const sid = 'selftest-contract'
  fsmod.mkdirSync(pmod.join(tmpRoot, 'canvas', sid), { recursive: true })
  const mockCtx = new Proxy({
    baseUrl: 'http://127.0.0.1:1',
    log: { info() {}, warn() {}, error() {}, debug() {} },
    webServer: { register: () => () => {} },
    tools: { register: () => () => {}, get: () => undefined, execute: async () => ({}) },
    systemPrompt: { section: () => () => {} },
    workspaceRegistry: {
      get: () => ({ id: 'ws', path: tmpRoot, sessionIds: [sid] }),
      list: () => [{ id: 'ws', path: tmpRoot, sessionIds: [sid] }],
    },
    effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
  }, { get(target, prop) { return prop in target ? target[prop] : () => () => {} } })
  // 关掉 skill 安装：本测试只需要工具注册，不该碰 ~/.dsh/skills（沙箱会拦，也属越界副作用）
  process.env.DSH_SVS_SKILL_INSTALL = 'off'
  apply(mockCtx)

  const tools = _internals.makeTools()
  const t = tools.find((x) => x.name === 'check_shot_plan')
  ok('工具已注册', Boolean(t))
  ok('schema 里 shots 必填', JSON.stringify(t?.parameters?.required || []) === '["shots"]')
  ok('暴露 capability/promptContract，不再暴露 tier',
    ['capability', 'promptContract'].every((k) => t?.parameters?.properties?.[k])
    && !t?.parameters?.properties?.tier)
  ok('有 output.render', typeof t?.output?.render === 'function')

  // 直接驱动 execute：不渲染、不写画布、不碰 ComfyUI
  const six = 'subject_definitions: a\nsummary: b\nretention_analysis: c\ndetailed_description: d\noverall_soundscape: e\nnon_diegetic_music: f'
  const r1 = await t.execute({
    shots: [
      { id: 'A', length: 124, prompt: six },          // 124 帧 = 5+17*7，在网格上
      { id: 'B', durationSec: 10, prompt: six },      // 240 帧，不在网格上
      { id: 'C', durationSec: 20, prompt: six },      // 480 帧，超上限
    ],
  }, { agent: { id: sid, session: { id: sid, meta: { cwd: tmpRoot } } } })
  ok('execute 返回 ok（=跑成功）与 valid（=计划合格）两个字段', r1.ok === true && r1.valid === false)
  eq('三段的统计', r1.stats.shots, 3)
  eq('只有 A 在网格上', r1.stats.onGrid, 1)
  ok('B 报 off-grid', r1.issues.some((i) => i.shotId === 'B' && i.code === 'duration-off-grid'))
  ok('C 报 over-max', r1.issues.some((i) => i.shotId === 'C' && i.code === 'duration-over-max'))
  ok('timing 来自清单', r1.timing && r1.timing.frameStep === 17 && r1.timing.minFrames === 5)
  // v1.23：形状兜底是六段式
  ok('契约来自形状兜底（ref2va）', r1.promptContract === 'minimax-h3-ref2va')
  eq('契约来源标记', r1.contractSource, 'shape-default')

  // promptContract 覆盖
  const three = 'For the target video, at 0.00 seconds, <Picture 1> is fully referenced.\nintegrated_multimodal_description: x\noverall_soundscape: y\nnon_diegetic_music: z'
  const r2 = await t.execute({
    shots: [{ id: 'S', length: 124, prompt: three }],
    promptContract: 'minimax-h3-i2va',
  }, { agent: { id: sid, session: { id: sid, meta: { cwd: tmpRoot } } } })
  eq('声明 i2va 后三段式通过', r2.issues.length, 0)
  ok('r2v 形状 + i2va 契约 = valid', r2.ok === true && r2.valid === true)

  // 拼错契约
  const r3 = await t.execute({ shots: [{ id: 'X', length: 124, prompt: 'x' }], promptContract: 'nope' }, { agent: { id: sid, session: { id: sid, meta: { cwd: tmpRoot } } } })
  ok('拼错契约返回明确错误', r3.ok === false && /未知的提示词契约/.test(r3.error))

  // 空 shots
  const r4 = await t.execute({ shots: [] }, { agent: { id: sid, session: { id: sid, meta: { cwd: tmpRoot } } } })
  ok('空 shots 报错', r4.ok === false && /shots 为空/.test(r4.error))

  // render 不抛，且必须返回**内容块数组**（不是裸字符串）
  //
  // 修正历史：这里原来断言 `typeof render(...) === 'string'`，把错误的返回形态
  // 当成了契约。裸字符串进入宿主消息的 content 字段后，传输层做 content.some(...)
  // 会抛 `content.some is not a function`——用户会话里 canvas_put 就是这么挂的。
  // 契约是 [{ type: 'text', text }]；见 scripts/smoke-render-contract.mjs。
  const isTextBlocks = (out) => Array.isArray(out)
    && out.length > 0
    && out.every((b) => b && typeof b.type === 'string' && (b.type !== 'text' || typeof b.text === 'string'))
  const out1 = t.output.render({}, r1)
  const out4 = t.output.render({}, r4)
  ok('render 正常输出为内容块数组', isTextBlocks(out1) && JSON.stringify(out1).includes('预检'),
    `实际：${JSON.stringify(out1)?.slice(0, 120)}`)
  ok('render 在失败时也不抛且为数组', isTextBlocks(out4),
    `实际：${JSON.stringify(out4)?.slice(0, 120)}`)
}


// ---------------------------------------------------------------------------
// [10] 链约束（「同链各镜必须同档」的代码依据）
//      SKILL.md 已把这条事实收敛到单一权威落点，数字改为查询；
//      这里用导出的 chainGraphMismatch 锁住它背后真正的判据：**首遍尺寸一致**。
// ---------------------------------------------------------------------------
console.log('[10] 链约束（首遍尺寸判据）')
{
  const { chainGraphMismatch } = await import('../lib/index.js')
  ok('chainGraphMismatch 可取', typeof chainGraphMismatch === 'function')

  // 同首遍尺寸 → 可续接（即便交付尺寸不同：graphWidth 优先于 width）
  eq('首遍相同、交付不同 → 允许',
    chainGraphMismatch({ width: 2688, height: 1536, graphWidth: 1344, graphHeight: 768 }, { w: 1344, h: 768 }), null)
  // 首遍不同（≈跨档）→ 拒绝
  ok('首遍不同 → 报错',
    typeof chainGraphMismatch({ width: 832, height: 480 }, { w: 1344, h: 768 }) === 'string')
  ok('报错信息点明首遍尺寸',
    /首遍尺寸/.test(chainGraphMismatch({ width: 832, height: 480 }, { w: 1344, h: 768 })))
  // 旧节点没记尺寸 → 不判死
  eq('旧节点缺尺寸 → 放行', chainGraphMismatch({}, { w: 100, h: 100 }), null)

  // 与 SKILL.md「同档」说法对齐：fast 与 balanced/quality 的首遍尺寸确实不同
  const refFast = loadManifest('minimax-h3-ref2v-fast-pika')
  const refBal = loadManifest('minimax-h3-ref2v-balanced')
  const longOf = (m) => (m.modes && m.modes[m.tier] && m.modes[m.tier].longSide) || m.resolution?.longSide || null
  const lf = longOf(refFast)
  const lb = longOf(refBal)
  ok(`fast 首遍长边(${lf}) 与 balanced(${lb}) 不同 → 混档必然踩线`, lf !== lb)
}


// ---------------------------------------------------------------------------
// [11] 卡片面积 ↔ 视频档位：断言「判据两侧都可查」
//      SKILL.md 已把该事实的权威落点收到 story-short-generator 一处，
//      三个 skill 的硬编码 MP 数字清零。这里锁住「可查」这个前提本身——
//      如果哪天注册表不再暴露 longSide / area，那些指向就会失效。
// ---------------------------------------------------------------------------
console.log('[11] 卡片面积判据两侧可查')
{
  const desc = await _internals.describeWorkflowsApi(undefined, { probe: false })
  const vid = desc.capabilities.find((c) => c.capability === 'video.reference2video')
  const img = desc.capabilities.find((c) => c.capability === 'image.text2image')

  // 视频侧：每档都必须能推出采样面积（longSide 或 area）
  const vidOk = (vid?.tiers || []).every((t) => {
    const g = (vid.groups || []).find((x) => x.tiers?.[t])
    const w = g?.tiers?.[t]?.[0]
    return Boolean(w && (w.longSide || w.area))
  })
  ok('视频侧每档都能推出采样面积（longSide/area）', vidOk)

  // 图片侧：每档都必须给默认面积
  const imgOk = (img?.tiers || []).every((t) => {
    const g = (img.groups || []).find((x) => x.tiers?.[t])
    const w = g?.tiers?.[t]?.[0]
    return Boolean(w && w.area)
  })
  ok('图片侧每档都给默认面积（area）', imgOk)

  // 采样面积确实等于「预算」——用 fast 档交叉验证（0.40MP 那个数）
  const gFast = (vid.groups || []).find((x) => x.tiers?.fast)
  const wFast = gFast?.tiers?.fast?.[0]
  if (wFast?.longSide) {
    // 16:9 下 long × snap32(long*9/16)
    const long = wFast.longSide
    const short = Math.round((long * 9) / 16 / 32) * 32
    const mp = (long * short) / 1e6
    ok(`fast 采样面积 ≈0.40MP（实际 ${mp.toFixed(2)}MP, ${long}×${short}）`, Math.abs(mp - 0.4) < 0.02)
  }

  // 视频参考预算不再硬编码在 skill 里（v1.21 起 11 个自带 skill 已归档，见
  // docs/archive/bundled-skills-v1.20/）。这条断言改为查**能力面自己的唯一落点**：
  // 预算数字只能出现在 workflow manifest 的 constraints.referencePixels 与
  // comfy_list_workflows 的输出里，不能出现在 GUIDANCE 散文里（散文里写数字必然漂）。
  // 注意：GUIDANCE 是 lib/index.js 里的模板字符串，这里只做「不含 MP 预算数字」的粗检。
  {
    const guid = readFileSync(join(root, 'lib/index.js'), 'utf8')
    const budgetLines = guid.split('\n').filter((l) => /0\.40MP|0\.79MP/.test(l) && !/实测|预算/.test(l))
    ok('GUIDANCE 无「视频参考预算」硬编码', budgetLines.length === 0,
      budgetLines.length ? `发现：${budgetLines[0].slice(0, 80)}…` : '')
  }
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
