/**
 * scripts/check-shot-plan.mjs —— 用外部镜计划验证能力面契约（V1 取证工具）
 *
 * 立场：
 *   - 本脚本**不认识任何片型的词汇**。它只认「集 → 段 → 切」这个通用形状，
 *     外部 skill 只要给出同形状的 JSON，就能拿来跑预检。
 *   - 不渲染、不调 ComfyUI、不写画布 —— 纯只读取证，零成本。
 *
 * 用法：
 *   node scripts/check-shot-plan.mjs --plan <storyboard.json> [--json]
 *   node scripts/check-shot-plan.mjs --plan <file> --capability video.reference2video --tier balanced
 *   node scripts/check-shot-plan.mjs --selftest
 *
 * 退出码：0 = 全部通过；1 = 有 error；2 = 用法错误或输入解析失败。
 */

import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkPlan, snapDuration } from '../lib/shot-plan-check.js'
import { _internals } from '../lib/index.js'

const snapLengthToGrid = _internals?.snapLengthToGrid

// ---------------------------------------------------------------------------
// 能力面探针：**从清单实时推导**，不再照抄数字（V2 起 timing / 契约由清单决定，
// 这样换实现或改 lengthGrid 时本工具自动跟上，不会成为新的漂移源）。
// ---------------------------------------------------------------------------

import { readdirSync } from 'node:fs'
import { resolvePromptContract, timingFromManifest } from '../lib/capability-contract.js'

const REF_BUDGET = {
  'video.reference2video': { images: 9, videos: 3, audios: 3 },
  'video.image2video': {},
}

/** 取该能力某档位的一个代表实现（与注册表「档位 → 实现」同源）。 */
function pickManifest(capability, tier) {
  const dir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'workflows')
  let best = null
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    let m
    try { m = JSON.parse(readFileSync(resolve(dir, f), 'utf8')) } catch { continue }
    if (!m.capability || m.capability !== capability) continue
    if (m.tier !== tier && m.tier !== undefined) continue
    if (!best || (m.priority || 0) > (best.priority || 0)) best = m
  }
  return best
}

/** 构造探针：timing 与契约都从清单来；契约可用 override 覆盖（V2 解耦点）。 */
function buildProbe(capability, tier, override) {
  const man = pickManifest(capability, tier)
  return {
    capability,
    tier,
    timing: man ? timingFromManifest(man) : null,
    promptContract: resolvePromptContract({ capability, manifest: man, override }),
    references: REF_BUDGET[capability] || {},
    _manifestId: man?.id || null,
  }
}

/**
 * 通用镜计划：容忍几种常见外部形状，抽成 { shots: [{ id, durationSec, prompt, refs }] }。
 *
 * 已知形状：
 *   A. shuohao storyboard.json —— episodes[].segments[]，段有时长（cuts 求和）与 h3Prompt
 *   B. 扁平 shots[] —— 每项自带 durationSec / prompt
 *
 * 抽取失败时**不猜**，直接报清楚缺哪个字段。
 */
export function normalizePlan(doc) {
  const shots = []
  const notes = []

  // 形状 B：已经是通用镜计划
  if (Array.isArray(doc?.shots)) {
    for (const s of doc.shots) {
      shots.push({
        id: String(s.id ?? shots.length + 1),
        durationSec: s.durationSec ?? s.seconds ?? null,
        prompt: s.prompt ?? '',
        refs: s.refs,
      })
    }
    return { shots, notes: ['输入已是通用镜计划形状（shots[]）'] }
  }

  // 形状 A：episodes[].segments[]
  if (Array.isArray(doc?.episodes)) {
    for (const ep of doc.episodes) {
      for (const seg of ep?.segments ?? []) {
        const durationSec = Array.isArray(seg.cuts)
          ? seg.cuts.reduce((a, c) => a + (Number(c?.seconds) || 0), 0)
          : (seg.durationSec ?? null)
        // 提示词字段名可能是 h3Prompt / prompt / videoPrompt —— 都认
        const prompt = seg.h3Prompt ?? seg.prompt ?? seg.videoPrompt ?? ''
        shots.push({
          id: String(seg.id ?? `${ep?.ep ?? '?'}-${shots.length + 1}`),
          durationSec,
          prompt: String(prompt),
          refs: seg.refs,
          _cuts: Array.isArray(seg.cuts) ? seg.cuts.length : null,
        })
      }
    }
    if (shots.length) {
      notes.push(`输入为 episodes[].segments[] 形状：${doc.episodes.length} 集 / ${shots.length} 段`)
    }
    return { shots, notes }
  }

  return { shots, notes: ['无法识别的计划形状：既没有 shots[] 也没有 episodes[]'] }
}

/** 从 JSON 里的提示词猜它符合哪个契约（只用于选 probe，不做判定）。 */
export function guessContract(doc) {
  const sample = normalizePlan(doc).shots.map((s) => s.prompt).join('\n')
  if (/\bsubject_definitions\s*:/i.test(sample)) return 'video.reference2video'
  if (/\bintegrated_multimodal_description\s*:/i.test(sample)) return 'video.image2video'
  return null
}

function parseArgv(argv) {
  const out = { json: false, selftest: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') out.json = true
    else if (a === '--selftest') out.selftest = true
    else if (a === '--plan') out.plan = argv[++i]
    else if (a === '--capability') out.capability = argv[++i]
    else if (a === '--tier') out.tier = argv[++i]
    else if (a === '--contract') out.contract = argv[++i]
  }
  return out
}

function report(result, plan, notes) {
  const lines = []
  lines.push(`能力：${result.capability ?? '(未指定)'} · 档位：${result.tier ?? '(未指定)'}`)
  for (const n of notes) lines.push(`  ${n}`)
  lines.push('')
  lines.push(`段 ${result.stats.shots} · 帧网格对齐 ${result.stats.onGrid}/${result.stats.shots} · `
    + `错误 ${result.stats.errors} · 警告 ${result.stats.warnings}`)
  if (!result.issues.length) {
    lines.push('')
    lines.push('✓ 全部通过')
    return lines.join('\n')
  }
  lines.push('')
  for (const i of result.issues) {
    lines.push(`  [${i.severity}] ${i.shotId} · ${i.code}`)
    lines.push(`      ${i.message}`)
    if (i.hint) lines.push(`      → ${i.hint}`)
  }
  return lines.join('\n')
}

function runSelftest() {
  let pass = 0
  let fail = 0
  const eq = (name, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected)
    if (ok) pass++
    else { fail++; console.log(`  ✗ ${name}\n      实际 ${JSON.stringify(actual)}\n      期望 ${JSON.stringify(expected)}`) }
  }
  const ok = (name, cond) => {
    if (cond) pass++
    else { fail++; console.log(`  ✗ ${name}`) }
  }

  // --- snapDuration ---
  eq('360 帧不在 5+17k 网格', snapDuration(15, { fps: 24, frameStep: 17, minFrames: 5 }).exact, false)
  eq('192 帧在网格上', snapDuration(8, { fps: 24, frameStep: 17, minFrames: 5 }).exact, true)
  eq('5s = 120 帧不在网格（124 才是）', snapDuration(5, { fps: 24, frameStep: 17, minFrames: 5 }).exact, false)
  eq('124 帧在网格上', snapDuration(124 / 24, { fps: 24, frameStep: 17, minFrames: 5 }).exact, true)
  eq('向上取整：120 帧 → 124', snapDuration(5, { fps: 24, frameStep: 17, minFrames: 5 }).snapped, 124)
  eq('336 帧最近可用 328/345', snapDuration(14, { fps: 24, frameStep: 17, minFrames: 5 }).nearest, [328, 345])
  eq('向上取整：336 帧 → 345', snapDuration(14, { fps: 24, frameStep: 17, minFrames: 5 }).snapped, 345)
  eq('非法时长', snapDuration(0, { fps: 24, frameStep: 17, minFrames: 5 }).frames, null)

  // --- 通用形状 A ---
  const shapeA = {
    episodes: [{ ep: 1, segments: [
      { id: 'E01-01', cuts: [{ seconds: 3 }, { seconds: 3 }, { seconds: 3 }, { seconds: 4 }], h3Prompt: 'a: 1\nb: 2' },
    ] }],
  }
  const nA = normalizePlan(shapeA)
  eq('形状 A 抽出 1 段', nA.shots.length, 1)
  eq('形状 A 段时长 = 切求和 = 13', nA.shots[0].durationSec, 13)
  eq('形状 A 认 h3Prompt 字段', nA.shots[0].prompt, 'a: 1\nb: 2')

  // --- 通用形状 B ---
  const nB = normalizePlan({ shots: [{ id: 'S01', durationSec: 5, prompt: 'x' }] })
  eq('形状 B 直通', nB.shots[0].id, 'S01')

  // --- 无法识别 ---
  eq('无法识别时 shots 为空', normalizePlan({ foo: 1 }).shots.length, 0)

  // --- checkPlan：帧网格报 error ---
  // v1.21（决策 D1 推论 3'）：形状兜底契约已改为 free（不猜结构），
  // 要校验段落就必须**显式声明**契约。这里用 override 声明 ref2va。
  const probe = buildProbe('video.reference2video', 'balanced', 'minimax-h3-ref2va')
  const offGrid = checkPlan({ shots: [{ id: 'E01-02', durationSec: 10, prompt: 'subject_definitions: x\nsummary: y\nretention_analysis: z\ndetailed_description: w\noverall_soundscape: s\nnon_diegetic_music: n' }] }, probe)
  ok('10s 段报 duration-off-grid', offGrid.issues.some((i) => i.code === 'duration-off-grid'))
  ok('off-grid 是 error 不是 warning', offGrid.issues.find((i) => i.code === 'duration-off-grid')?.severity === 'error')
  eq('六段齐全时无 prompt 问题', offGrid.issues.filter((i) => i.code.startsWith('prompt-')).length, 0)

  // --- checkPlan：契约缺段 ---
  const missing = checkPlan({ shots: [{ id: 'X', durationSec: 15, prompt: 'integrated_multimodal_description: a\noverall_soundscape: b\nnon_diegetic_music: c' }] }, probe)
  const miss = missing.issues.find((i) => i.code === 'prompt-sections-missing')
  ok('缺 4 段被点名', miss && /subject_definitions/.test(miss.message) && /retention_analysis/.test(miss.message))

  // v1.23：不声明契约时按形状兜底（r2v → 六段式），不再一律 free
  const freeProbe = buildProbe('video.reference2video', 'balanced')
  eq('不声明契约时按形状兜底（r2v 六段式）', freeProbe.promptContract.id, 'minimax-h3-ref2va')
  const freePlan = checkPlan({ shots: [{ id: 'X', durationSec: 15, prompt: 'whatever text' }] }, freeProbe)
  ok('形状兜底会点名缺段', freePlan.issues.some((i) => i.code === 'prompt-sections-missing'))

  // --- 超上限 ---
  const big = checkPlan({ shots: [{ id: 'BIG', durationSec: 20, prompt: 'subject_definitions: x' }] }, probe)
  ok('20s 超单段上限', big.issues.some((i) => i.code === 'duration-over-max'))

  // --- 参考预算 ---
  const refs = checkPlan({ shots: [{ id: 'R', durationSec: 124 / 24, prompt: 'subject_definitions: x', refs: { images: Array(10).fill('a') } }] }, probe)
  ok('10 张参考图超上限', refs.issues.some((i) => i.code === 'refs-over-limit'))

  // --- 编号格式不校验 ---
  const anyId = checkPlan({ shots: [{ id: '随便什么编号', durationSec: 124 / 24, prompt: 'subject_definitions: a\nsummary: b\nretention_analysis: c\ndetailed_description: d\noverall_soundscape: e\nnon_diegetic_music: f' }] }, probe)
  ok('非 Sxx / E01 编号不被拦', anyId.ok)

  // --- 与插件真实实现交叉验证（防止本模块的网格知识与 lib/index.js 漂移） ---
  // snapLengthToGrid(len, [step, offset]) 是插件实际用的取整函数，必须与 snapDuration 同结果。
  ok('snapLengthToGrid 可从 lib/index.js 的 _internals 取到', typeof snapLengthToGrid === 'function')
  if (typeof snapLengthToGrid === 'function') {
    const timing = { fps: 24, frameStep: 17, minFrames: 5 }
    let mismatch = []
    for (let sec = 2; sec <= 15; sec++) {
      for (let fr = 1; fr <= 400; fr++) {
        const mine = snapDuration(fr / 24, timing).snapped
        const theirs = snapLengthToGrid(fr, [timing.frameStep, timing.minFrames])
        if (mine !== null && mine !== theirs && fr <= timing.maxFrames) mismatch.push({ fr, mine, theirs })
      }
    }
    ok('网格取整与 snapLengthToGrid 逐帧一致（1–400 帧）', mismatch.length === 0)
    if (mismatch.length) console.log(`      前几处不一致：${JSON.stringify(mismatch.slice(0, 3))}`)
  }

  // --- guessContract ---
  eq('猜 Ref2VA', guessContract({ shots: [{ prompt: 'subject_definitions: x' }] }), 'video.reference2video')
  eq('猜 I2VA', guessContract({ shots: [{ prompt: 'integrated_multimodal_description: x' }] }), 'video.image2video')
  eq('猜不出返回 null', guessContract({ shots: [{ prompt: 'whatever' }] }), null)

  console.log(`\n${pass} 项通过${fail ? `，${fail} 项失败` : ''}`)
  return fail === 0 ? 0 : 1
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--selftest')) process.exit(runSelftest())

  const args = parseArgv(argv)
  if (!args.plan) {
    console.error('用法：node scripts/check-shot-plan.mjs --plan <storyboard.json> [--capability <能力>] [--tier <档位>] [--contract <契约>] [--json]')
    console.error('      node scripts/check-shot-plan.mjs --selftest')
    process.exit(2)
  }
  const path = resolve(args.plan)
  if (!existsSync(path)) {
    console.error(`找不到计划文件：${path}`)
    process.exit(2)
  }
  let doc
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'))
  } catch (e) {
    console.error(`JSON 解析失败：${e.message}`)
    process.exit(2)
  }

  const { shots, notes } = normalizePlan(doc)
  if (!shots.length) {
    console.error(`无法从 ${path} 抽出任何镜计划。${notes.join('；')}`)
    process.exit(2)
  }

  const capability = args.capability || guessContract(doc)
  if (!capability) {
    console.error(`无法确定能力：提示词里没有可识别的契约段。用 --capability 显式指定。`)
    console.error(`可选：video.reference2video / video.image2video`)
    process.exit(2)
  }
  const tier = args.tier ?? 'balanced'
  const probe = buildProbe(capability, tier, args.contract)
  if (!probe.timing) {
    console.error(`能力 ${capability} 在 ${tier} 档找不到声明 lengthGrid 的清单，无法校验时长。`)
    process.exit(2)
  }
  if (probe.promptContract?.unknown) {
    console.error(`未知的契约 id「${args.contract}」。可选：minimax-h3-ref2va / minimax-h3-i2va / free`)
    process.exit(2)
  }
  if (args.contract) notes.push(`提示词契约由 --contract 覆盖为 ${probe.promptContract.id}`)
  notes.push(`时序：帧数 = ${probe.timing.minFrames} + ${probe.timing.frameStep}k` + (probe.timing.maxFrames ? ` ≤ ${probe.timing.maxFrames}` : ''))

  const result = checkPlan({ shots }, probe)

  if (args.json) {
    console.log(JSON.stringify({ ...result, notes }, null, 2))
  } else {
    console.log(report(result, { shots }, notes))
  }
  process.exit(result.ok ? 0 : 1)
}

main()
