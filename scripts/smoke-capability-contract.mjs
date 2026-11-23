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

eq('无声明 → 按形状兜底 ref2va',
  resolvePromptContract({ capability: 'video.reference2video', manifest: null }).id, 'minimax-h3-ref2va')
eq('无声明 → 按形状兜底 i2va',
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
eq('空字符串不覆盖（回落形状）',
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
ok('旧行为：r2v 形状 + 默认契约会拒绝三段式',
  missingSections(shuohaoPrompt, asR2vDefault).length > 0,
  '这条断言记录的是修复前的失败形态')
const asR2vDeclared = resolvePromptContract({
  capability: 'video.reference2video',
  manifest: ref2v,
  override: 'minimax-h3-i2va',
})
eq('修复：r2v 形状 + 声明 i2va 契约 → 三段式通过',
  missingSections(shuohaoPrompt, asR2vDeclared), [])
eq('该组合的契约 id', asR2vDeclared.id, 'minimax-h3-i2va')

// i2v 清单自己声明契约时，能力形状不同也能各自正确
eq('i2v 清单默认契约独立',
  resolvePromptContract({ capability: 'video.image2video', manifest: i2v }).id, 'minimax-h3-i2va')

// ---------------------------------------------------------------------------
// [7] 与插件 snapLengthToGrid 交叉验证（防本模块与真实实现漂移）
// ---------------------------------------------------------------------------
console.log('[7] 与真实实现交叉验证')
const { _internals } = await import('../lib/index.js')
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

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
