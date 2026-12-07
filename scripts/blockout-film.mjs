/**
 * scripts/blockout-film.mjs — 从 Topview 工程渲「白模视频」（每镜一支）
 *
 * Topview CLI 的 render 一次只吃 1–9 帧，视频要自己攒。本脚本负责：
 *   按相机 × 帧区间分批渲帧 → ffmpeg 编码成 24fps 的 mp4 → 拷进会话画布目录。
 *
 * 用法：
 *   node scripts/blockout-film.mjs \
 *     --project .tmp-topview/lr \
 *     --shots "S01:cam-s01:0-124,S02:cam-s02:0-124" \
 *     --out-dir /tmp/blockout \
 *     [--width 832] [--height 480] [--step 4] [--session <canvas sessionId>]
 *
 *   # 自测（不调 Topview、不调 ffmpeg）
 *   node scripts/blockout-film.mjs --selftest
 *
 * 产物：每镜一个 mp4；给了 --session 就顺手放到 <repo>/canvas/<session>/blockout-<shot>.mp4，
 * 供之后 comfy_generate_video(ref_video_nodes=[…]) 使用。
 */

import { existsSync, mkdirSync, readdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join, basename, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { requireTopviewCli } from '../lib/topview.js'
import { documentFingerprint } from '../lib/blockout.js'

const MAX_FRAMES_PER_CALL = 9 // Topview render 的硬上限："contact sheet requires 1–9 frames"

// ---------------------------------------------------------------------------
// 纯函数（可测）
// ---------------------------------------------------------------------------

/** 解析 --shots "S01:cam-s01:0-124,S02:cam-s02:0-124" */
export function parseShots(spec) {
  const out = []
  for (const part of String(spec || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const seg = part.split(':').map((s) => s.trim())
    if (seg.length < 2) throw new Error(`--shots 段格式应为 "S01:cam-s01[:0-124]"，实际 "${part}"`)
    const [shotId, cameraNodeId, range] = seg
    if (!/^S\d{2}[A-Za-z]?$/.test(shotId)) throw new Error(`镜头号应形如 S01 / S02a，实际 "${shotId}"`)
    if (!/^[A-Za-z0-9_-]+$/.test(cameraNodeId)) throw new Error(`相机节点 id 非法："${cameraNodeId}"`)
    let start = 0
    let end = 124
    if (range) {
      const m = /^(\d+)\s*-\s*(\d+)$/.exec(range)
      if (!m) throw new Error(`帧区间应形如 0-124，实际 "${range}"`)
      start = Number(m[1]); end = Number(m[2])
      if (end < start) throw new Error(`帧区间 ${range}：结束帧小于起始帧`)
    }
    out.push({ shotId, cameraNodeId, start, end })
  }
  if (!out.length) throw new Error('--shots 为空')
  return out
}

/** 把 [start,end] 按步长取样（含端点），再按每次 ≤9 帧切批。 */
export function planBatches({ start, end, step = 4 }) {
  if (!Number.isInteger(step) || step < 1) throw new Error('step 必须是正整数')
  const frames = []
  for (let f = start; f <= end; f += step) frames.push(f)
  if (frames[frames.length - 1] !== end) frames.push(end)
  const batches = []
  for (let i = 0; i < frames.length; i += MAX_FRAMES_PER_CALL) {
    batches.push(frames.slice(i, i + MAX_FRAMES_PER_CALL))
  }
  return { frames, batches }
}

/** 由取样帧数推算编码帧率，使视频时长与原帧区间一致（原时间线 24fps）。 */
export function encodeFps(frameCount, spanFrames, timelineFps = 24) {
  if (!frameCount || !spanFrames) return timelineFps
  // 取样后覆盖的时间 = spanFrames / timelineFps 秒；用它作时长、按取样数定 fps
  const seconds = spanFrames / timelineFps
  return Number((frameCount / seconds).toFixed(6))
}

/** 从 Topview render 输出里取帧文件（兼容 {frames:[{path}]} 与 {result:{frames:[…]}}）。 */
export function framesFromRenderOutput(obj) {
  const list = obj?.result?.frames || obj?.frames || []
  return list
    .map((f) => ({ frame: Number(f.frame), path: String(f.path || '') }))
    .filter((f) => f.path)
    .sort((a, b) => a.frame - b.frame)
}

/** 校验 blockout:check 报告：ok / 工程 / sceneSequence 三项都要对得上。 */
export function checkReportProblems(report, { project, sceneSequence, documentSha256 } = {}) {
  const issues = []
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ['检查报告不是 JSON 对象']
  if (report.ok !== true) issues.push('检查报告 ok !== true（先修 blockout:check 里的阻断项）')
  if (report.project && resolve(String(report.project)) !== resolve(String(project || '.'))) {
    issues.push(`报告工程 ${report.project} ≠ ${resolve(String(project || '.'))}`)
  }
  if (Number.isFinite(Number(sceneSequence)) && Number(report.sceneSequence) !== Number(sceneSequence)) {
    issues.push(`报告 sceneSequence=${report.sceneSequence} ≠ 当前 ${sceneSequence}（场景改过后要重跑 blockout:check）`)
  }
  if (documentSha256 && report.documentSha256 && report.documentSha256 !== documentSha256) {
    issues.push('报告 documentSha256 ≠ 当前工程（场景内容改过，重跑 blockout:check）')
  }
  return issues
}

// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------

function run(cmd, args, { label, allowFail = false } = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' })
  if (r.error) {
    if (allowFail) return { ok: false, error: r.error.message }
    throw new Error(`${label || cmd} 无法执行：${r.error.message}`)
  }
  if (r.status !== 0) {
    const msg = (r.stderr || r.stdout || '').trim().slice(0, 400)
    if (allowFail) return { ok: false, error: msg }
    throw new Error(`${label || cmd} 失败（exit ${r.status}）：${msg}`)
  }
  return { ok: true, stdout: r.stdout || '', stderr: r.stderr || '' }
}

function runTopview(cli, args, label) {
  const r = spawnSync(cli, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.error) throw new Error(`${label} 失败：${r.error.message}（topview-3d-cli 是否已安装？）`)
  const out = (r.stdout || '').trim()
  let j
  try { j = JSON.parse(out) } catch {
    throw new Error(`${label} 输出不是 JSON：${out.slice(0, 200)}${(r.stderr || '').slice(0, 200)}`)
  }
  if (!j.ok) throw new Error(`${label} 失败：${j.code} ${j.error || ''}`)
  return j
}

function renderShot({ cli, project, shot, width, height, workRoot, step, dryRun }) {
  const { frames, batches } = planBatches({ start: shot.start, end: shot.end, step })
  const collected = []
  const warnings = []
  for (const [bi, batch] of batches.entries()) {
    const payload = join(workRoot, `${shot.shotId}-batch${bi}.json`)
    writeFileSync(payload, JSON.stringify({ frames: batch, width, height, cameraNodeId: shot.cameraNodeId }))
    if (dryRun) { warnings.push(`[dry-run] 批次 ${bi}: ${batch.join(',')}`); continue }
    const j = runTopview(cli, ['render', project, payload], `render ${shot.shotId} 批次 ${bi}`)
    collected.push(...framesFromRenderOutput(j))
    for (const w of j.warnings || []) warnings.push(String(w))
  }
  // 去重 + 排序 + 只留本镜范围内的帧
  const byFrame = new Map()
  for (const f of collected) if (!byFrame.has(f.frame)) byFrame.set(f.frame, f)
  const ordered = [...byFrame.values()].sort((a, b) => a.frame - b.frame)
  return { frames, batches: batches.length, rendered: ordered, warnings }
}

function encodeVideo({ shot, rendered, spanFrames, outFile, timelineFps }) {
  if (!rendered.length) throw new Error(`${shot.shotId} 没有渲出任何帧`)
  // ffmpeg 的 image2 序列要连号：按排序后的顺序重命名到临时目录，文件名即序号
  const seqDir = join(resolve(outFile, '..'), `${shot.shotId}-seq`)
  mkdirSync(seqDir, { recursive: true })
  for (let i = 0; i < rendered.length; i++) {
    copyFileSync(rendered[i].path, join(seqDir, `f${String(i).padStart(4, '0')}.png`))
  }
  const fps = encodeFps(rendered.length, spanFrames, timelineFps)
  run('ffmpeg', [
    '-v', 'error', '-framerate', String(fps), '-i', join(seqDir, 'f%04d.png'),
    '-vf', `fps=${timelineFps}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', outFile,
  ], { label: `ffmpeg ${shot.shotId}` })
  return { fps: timelineFps, sampledFps: fps, frames: rendered.length, outFile }
}

// ---------------------------------------------------------------------------
// 自测
// ---------------------------------------------------------------------------
function runSelftest() {
  let passed = 0, failed = 0
  const ok = (cond, name, detail = '') => {
    if (cond) { passed++; console.log('  ok - ' + name) }
    else { failed++; console.error(`  ✗ ${name}${detail ? ': ' + detail : ''}`) }
  }

  console.log('# --shots 解析')
  const s1 = parseShots('S01:cam-s01:0-124,S02:cam-s02:0-124')
  ok(s1.length === 2, '两镜')
  ok(s1[0].shotId === 'S01' && s1[0].cameraNodeId === 'cam-s01' && s1[0].start === 0 && s1[0].end === 124, 'S01 字段')
  const s2 = parseShots('S03:cam-s03')
  ok(s2[0].start === 0 && s2[0].end === 124, '省略区间时默认 0-124')
  let threw = false
  try { parseShots('bad') } catch { threw = true }
  ok(threw, '格式不对 → 抛错')
  threw = false
  try { parseShots('X01:cam') } catch { threw = true }
  ok(threw, '镜头号格式不对 → 抛错')

  console.log('# 分批')
  const p1 = planBatches({ start: 0, end: 120, step: 4 })
  ok(p1.frames.length === 31, '0..120 步长 4 → 31 帧', String(p1.frames.length))
  ok(p1.batches.length === 4, '31 帧 → 4 批（9/9/9/4）', String(p1.batches.length))
  ok(p1.batches.every((b) => b.length <= MAX_FRAMES_PER_CALL), '每批 ≤9 帧')
  ok(p1.batches.flat().length === 31, '批次展开等于总帧数')
  ok(p1.frames[0] === 0 && p1.frames[p1.frames.length - 1] === 120, '首尾正确')

  const p2 = planBatches({ start: 0, end: 125, step: 4 })
  ok(p2.frames[p2.frames.length - 1] === 125, '末端不是整数倍时补上末帧', String(p2.frames[p2.frames.length - 1]))

  const p3 = planBatches({ start: 0, end: 8, step: 4 })
  ok(p3.batches.length === 1, '9 帧以内一批')
  threw = false
  try { planBatches({ start: 0, end: 10, step: 0 }) } catch { threw = true }
  ok(threw, 'step=0 → 抛错')

  console.log('# 编码帧率')
  ok(encodeFps(31, 120) === 6.2, '31 帧覆盖 120/24=5s → 6.2fps', String(encodeFps(31, 120)))
  ok(encodeFps(124, 124) === 24, '124 帧覆盖 124 帧 → 24fps', String(encodeFps(124, 124)))
  ok(encodeFps(0, 120) === 24, '空输入兜底 24fps')

  console.log('# render 输出解析')
  const a = framesFromRenderOutput({ frames: [{ frame: 4, path: '/a/4.png' }, { frame: 0, path: '/a/0.png' }] })
  ok(a.length === 2 && a[0].frame === 0, '排序后首帧在前', JSON.stringify(a.map((x) => x.frame)))
  const b = framesFromRenderOutput({ result: { frames: [{ frame: 8, path: '/b/8.png' }] } })
  ok(b.length === 1 && b[0].path === '/b/8.png', '兼容 result.frames 外壳')
  ok(framesFromRenderOutput({}).length === 0, '空输出 → 空数组')
  ok(framesFromRenderOutput({ frames: [{ frame: 1 }] }).length === 0, '无 path 的帧被丢掉')

  console.log('# 检查报告校验')
  ok(checkReportProblems({ ok: true, project: '/a', sceneSequence: 3 }, { project: '/a', sceneSequence: 3 }).length === 0, '报告对得上 → 通过')
  ok(checkReportProblems({ ok: false, project: '/a', sceneSequence: 3 }, { project: '/a', sceneSequence: 3 }).length === 1, 'ok=false → 拒绝')
  ok(checkReportProblems({ ok: true, project: '/b', sceneSequence: 3 }, { project: '/a', sceneSequence: 3 }).some((x) => /工程/.test(x)), '工程不匹配 → 拒绝')
  ok(checkReportProblems({ ok: true, project: '/a', sceneSequence: 2 }, { project: '/a', sceneSequence: 3 }).some((x) => /sceneSequence/.test(x)), 'seq 过期 → 拒绝')
  ok(checkReportProblems({ ok: true, project: '/a', sceneSequence: 3, documentSha256: 'x' }, { project: '/a', sceneSequence: 3, documentSha256: 'y' }).some((x) => /documentSha256/.test(x)), 'sha 不匹配 → 拒绝')

  console.log(`\n${passed} checks passed, ${failed} failed`)
  if (failed) process.exit(1)
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
function parseArgv(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) out[key] = true
    else { out[key] = next; i++ }
  }
  return out
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--selftest')) return runSelftest()
  const args = parseArgv(argv)

  if (!args.project || !args.shots) {
    console.error('用法：node scripts/blockout-film.mjs --project <topview 工程> --shots "S01:cam-s01:0-124,S02:cam-s02:0-124" --out-dir <目录> [--check-report <report.json>] [--width] [--height] [--step] [--session <sessionId>]')
    process.exit(2)
  }
  if (!existsSync(args.project)) {
    console.error(`找不到 Topview 工程：${args.project}`)
    process.exit(2)
  }
  const outDir = String(args['out-dir'] || '/tmp/blockout')
  mkdirSync(outDir, { recursive: true })
  let cli
  try { cli = requireTopviewCli().path } catch (e) { console.error(e.message); process.exit(2) }
  const fullDoc = runTopview(cli, ['document', 'get', args.project], 'document get')
  const documentSha256 = documentFingerprint(fullDoc)
  const width = Number(args.width || 832)
  const height = Number(args.height || 480)
  const step = Number(args.step || 4)
  const dryRun = Boolean(args['dry-run'])

  let shots
  try { shots = parseShots(args.shots) } catch (e) { console.error(e.message); process.exit(2) }

  // 渲前检查门：有 --check-report 就必须通过且未过期；没有则只警告（向后兼容）
  if (args['check-report']) {
    if (!existsSync(String(args['check-report']))) {
      console.error(`找不到检查报告：${args['check-report']}`)
      process.exit(2)
    }
    let rep = null
    try { rep = JSON.parse(readFileSync(String(args['check-report']), 'utf8')) } catch (e) {
      console.error(`检查报告不是合法 JSON：${e.message}`)
      process.exit(2)
    }
    const doc = runTopview(cli, ['document', 'get', args.project, '--summary'], 'document get')
    const issues = checkReportProblems(rep, { project: args.project, sceneSequence: doc.sceneSequence, documentSha256 })
    if (issues.length) {
      console.error('检查报告未通过：\n- ' + issues.join('\n- '))
      process.exit(2)
    }
    console.log(`检查报告通过（sceneSequence=${doc.sceneSequence}）`)
  } else if (args.session && !dryRun) {
    console.error('缺少 --check-report：生产渲染（--session）必须先跑 blockout:check，把报告传进来；否则不允许把白模写进画布')
    process.exit(2)
  } else if (!dryRun) {
    console.log('warning: 未传 --check-report（建议先跑 blockout:check，再把报告传进来）')
  }

  const results = []
  for (const shot of shots) {
    const t0 = Date.now()
    const r = renderShot({ cli, project: args.project, shot, width, height, workRoot: outDir, step, dryRun })
    if (r.rendered.length === 0 && !dryRun) {
      console.error(`${shot.shotId}: 一帧都没渲出来`)
      process.exit(1)
    }
    let enc = null
    if (!dryRun) {
      const outFile = join(outDir, `blockout-${shot.shotId}.mp4`)
      enc = encodeVideo({ shot, rendered: r.rendered, spanFrames: shot.end - shot.start, outFile, timelineFps: 24 })
      results.push({ shot: shot.shotId, ...enc, seconds: ((Date.now() - t0) / 1000).toFixed(1), warnings: r.warnings })
      console.log(`${shot.shotId}: ${enc.frames} 帧 → ${basename(outFile)}（${((Date.now() - t0) / 1000).toFixed(1)}s）`)
      for (const w of r.warnings) console.log('  warning:', w)
    } else {
      console.log(`${shot.shotId}: [dry-run] ${r.batches} 批 / ${r.frames.length} 帧`)
      for (const w of r.warnings) console.log('  ', w)
    }
  }

  if (args.session && !dryRun) {
    const repoRoot = resolve(import.meta.dirname || '.', '..')
    const canvasDir = join(repoRoot, 'canvas', String(args.session))
    mkdirSync(canvasDir, { recursive: true })
    for (const r of results) {
      const dst = join(canvasDir, `blockout-${r.shot}.mp4`)
      copyFileSync(r.outFile, dst)
      console.log(`已放到画布目录：${dst}`)
    }
  }

  console.log('场景指纹：' + documentSha256)
  console.log('\n' + JSON.stringify({ ok: true, documentSha256, sceneSequence: fullDoc.sceneSequence ?? null, shots: results }, null, 1))
}

if (import.meta.url === `file://${process.argv[1]}`) main()
