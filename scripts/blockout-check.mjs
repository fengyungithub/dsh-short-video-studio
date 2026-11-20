/**
 * scripts/blockout-check.mjs — 白模渲前 / 渲后的自动检查（数值 + 视觉证据）
 *
 * 做什么：
 *   1) `evaluate`：坐标有限、scale 为正、穿地 / 悬浮（按节点类型分级）
 *   2) `inspect views`：每个相机渲一帧，检查 renderStatus / blank / numerical issues
 *   3) 输出一份 JSON 报告；`ok: true` 才允许 `blockout:film --check-report <报告>`
 *
 * 用法：
 *   node scripts/blockout-check.mjs --project .tmp-topview/lr \
 *     --camera cam-s01 --camera cam-s02 --primary cam-s01 \
 *     --frames 0,62,124 --out /tmp/lr-check.json
 *
 *   # 只做数值（不渲图，秒级）
 *   node scripts/blockout-check.mjs --project .tmp-topview/lr --skip-visual
 *
 *   # 自测（不调 CLI）
 *   node scripts/blockout-check.mjs --selftest
 */

import { existsSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { documentFingerprint } from '../lib/blockout.js'
import { requireTopviewCli } from '../lib/topview.js'

const HARD_VIEW_CODES = new Set(['MESH_BELOW_GROUND', 'ORIGIN_BELOW_GROUND'])

/** evaluate 的 JSON → { blocking, warnings }；按官方语义分级。 */
export function judgeEvaluate(evaluation) {
  const blocking = []
  const warnings = []
  for (const issue of evaluation?.issues || []) {
    const code = String(issue.code || '')
    const sev = String(issue.severity || 'warning')
    const who = issue.nodeId || (issue.nodeIds || []).join(',') || '?'
    if (sev === 'error' || code === 'MESH_BELOW_GROUND') blocking.push(`${who}: ${code}`)
    else warnings.push(`${who}: ${code}`)
  }
  for (const frame of evaluation?.frames || []) {
    for (const n of frame.nodes || []) {
      if (n.finite === false) blocking.push(`${n.nodeId}: 非有限坐标`)
      if (n.positiveScale === false) blocking.push(`${n.nodeId}: scale 非正`)
      if (n.groundPenetration === true) {
        // evaluate 对角色按 origin 量，坐姿 / 蹲姿可能误报；只对道具算阻断
        const msg = `${n.nodeId}: groundPenetration（frame ${frame.frame}）`
        if (n.type === 'character') warnings.push(msg + '（角色按 origin 量，可能是坐姿误报）')
        else blocking.push(msg)
      }
    }
  }
  return { blocking, warnings }
}

/** inspect views 的 JSON → { ok, blocking, warnings, views }。 */
export function judgeViews(viewsDoc) {
  const blocking = []
  const warnings = []
  if (viewsDoc?.stale) blocking.push('场景在检查期间变了（stale）')
  for (const g of viewsDoc?.geometry?.issues || []) {
    const sev = String(g.severity || 'warning')
    const msg = `${g.nodeId || '?'}: ${g.code || 'geometry'}`
    if (sev === 'error') blocking.push(msg)
    else warnings.push(msg)
  }
  const views = (viewsDoc?.views || []).map((v) => {
    const cam = v.cameraNodeId || '?'
    const issues = v.numerical?.issues || []
    const hard = issues.filter((i) => i.severity === 'error' || HARD_VIEW_CODES.has(String(i.code)))
    const soft = issues.filter((i) => !hard.includes(i))
    for (const i of hard) blocking.push(`${cam}: ${i.code}${i.nodeIds ? ' ' + i.nodeIds.join(',') : ''}`)
    for (const i of soft) warnings.push(`${cam}: ${i.code}${i.nodeIds ? ' ' + i.nodeIds.join(',') : ''}`)
    if (v.renderStatus !== 'complete') blocking.push(`${cam}: renderStatus=${v.renderStatus}`)
    if (v.render?.blank) blocking.push(`${cam}: 渲染为空（blank）`)
    const frames = (v.render?.frames || []).map((f) => f.path).filter(Boolean)
    return { cameraNodeId: cam, renderStatus: v.renderStatus, blank: !!v.render?.blank, numericalOk: v.numerical?.ok !== false, hard: hard.length, soft: soft.length, frames, contactSheet: v.render?.contactSheet?.path || '' }
  })
  if (!views.length) blocking.push('没有任何相机视图')
  return { ok: blocking.length === 0, blocking, warnings, views }
}

/** inspect views 只接受 1–3 帧：多了取首 / 中 / 末。 */
export function viewFrameSelection(frames, max = 3) {
  const list = (frames || []).filter((n) => Number.isFinite(n))
  if (list.length <= max) return list
  return [list[0], list[Math.floor(list.length / 2)], list[list.length - 1]]
}

// ---------------------------------------------------------------------------
// 自测
// ---------------------------------------------------------------------------
function runSelftest() {
  let passed = 0
  let failed = 0
  const ok = (cond, name, detail = '') => {
    if (cond) { passed++; console.log('  ok - ' + name) }
    else { failed++; console.error(`  ✗ ${name}${detail ? ': ' + detail : ''}`) }
  }

  console.log('# evaluate 分级')
  const e1 = judgeEvaluate({
    issues: [{ code: 'ORIGIN_OUTSIDE_FRUSTUM', severity: 'warning', nodeId: 'pond' }],
    frames: [{ frame: 0, nodes: [{ nodeId: 'ncj', type: 'character', finite: true, positiveScale: true, groundPenetration: false }] }],
  })
  ok(e1.blocking.length === 0 && e1.warnings.length === 1, '只有 warning → 不阻断')
  const e2 = judgeEvaluate({ frames: [{ frame: 0, nodes: [{ nodeId: 'x', type: 'primitive', finite: false }] }] })
  ok(e2.blocking.some((s) => /非有限/.test(s)), '非有限坐标 → 阻断')
  const e3 = judgeEvaluate({ frames: [{ frame: 0, nodes: [{ nodeId: 'chair', type: 'primitive', groundPenetration: true }] }] })
  ok(e3.blocking.some((s) => /groundPenetration/.test(s)), '道具穿地 → 阻断')
  const e4 = judgeEvaluate({ frames: [{ frame: 0, nodes: [{ nodeId: 'seated', type: 'character', groundPenetration: true }] }] })
  ok(e4.blocking.length === 0 && e4.warnings.some((s) => /坐姿/.test(s)), '角色 origin 穿地 → 只 warning')
  const e5 = judgeEvaluate({ issues: [{ code: 'MESH_BELOW_GROUND', severity: 'warning', nodeId: 'hero' }] })
  ok(e5.blocking.length === 1, 'MESH_BELOW_GROUND 即使 warning 也阻断')

  console.log('# 视图帧选择')
  ok(JSON.stringify(viewFrameSelection([0, 62, 124])) === JSON.stringify([0, 62, 124]), '≤3 帧原样')
  ok(JSON.stringify(viewFrameSelection([0, 31, 62, 93, 124])) === JSON.stringify([0, 62, 124]), '5 帧取首/中/末')
  ok(viewFrameSelection([]).length === 0, '空帧列表')

  console.log('# inspect views 分级')
  const v1 = judgeViews({
    stale: false,
    geometry: { issues: [{ code: 'BOX_TOP_COPLANAR_WITH_GROUND', nodeId: 'floor', severity: 'warning' }] },
    views: [{ cameraNodeId: 'cam-s01', renderStatus: 'complete', numerical: { ok: true, issues: [{ code: 'ORIGIN_OUTSIDE_FRUSTUM', severity: 'warning', nodeIds: ['pond'] }] }, render: { blank: false, frames: [{ path: '/a.png' }], contactSheet: { path: '/c.png' } } }],
  })
  ok(v1.ok && v1.blocking.length === 0 && v1.warnings.length === 2, '只有 warning（含地板共面）→ 通过')
  const v2 = judgeViews({ views: [{ cameraNodeId: 'cam-s01', renderStatus: 'failed', numerical: { issues: [] }, render: {} }] })
  ok(!v2.ok && v2.blocking.some((s) => /renderStatus/.test(s)), '渲染失败 → 阻断')
  const v3 = judgeViews({ views: [{ cameraNodeId: 'cam-s01', renderStatus: 'complete', numerical: { issues: [{ code: 'MESH_BELOW_GROUND', severity: 'warning', nodeIds: ['hero'] }] }, render: { blank: false, frames: [] } }] })
  ok(!v3.ok && v3.blocking.some((s) => /MESH_BELOW_GROUND/.test(s)), 'MESH_BELOW_GROUND → 阻断')
  const v4 = judgeViews({ views: [] })
  ok(!v4.ok && v4.blocking.some((s) => /没有任何相机/.test(s)), '空视图 → 阻断')
  const v5 = judgeViews({ stale: true, views: [{ cameraNodeId: 'c', renderStatus: 'complete', numerical: { issues: [] }, render: { blank: false, frames: [] } }] })
  ok(!v5.ok && v5.blocking.some((s) => /stale/.test(s)), 'stale → 阻断')

  console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}`)
  if (failed) process.exit(1)
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
function parseArgv(argv) {
  const out = { _: [], camera: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) out[key] = true
    else {
      if (key === 'camera') out.camera.push(next)
      else out[key] = next
      i++
    }
  }
  return out
}

function runCli(cli, args) {
  const r = spawnSync(cli, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.error) throw new Error(`${args.join(' ')} 无法执行：${r.error.message}（topview-3d-cli 是否已安装？）`)
  const out = (r.stdout || '').trim()
  let j
  try { j = JSON.parse(out) } catch {
    throw new Error(`${args.join(' ')} 输出不是 JSON：${out.slice(0, 200)}${(r.stderr || '').slice(0, 200)}`)
  }
  return j
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--selftest')) return runSelftest()
  const args = parseArgv(argv)
  if (!args.project) {
    console.error('用法：node scripts/blockout-check.mjs --project <topview 工程> [--camera <id>]... [--frames 0,62,124] [--primary <id>] [--skip-visual] [--out <report.json>]')
    process.exit(2)
  }
  if (!existsSync(args.project)) {
    console.error(`找不到工程：${args.project}`)
    process.exit(2)
  }
  let cli
  try { cli = requireTopviewCli().path } catch (e) { console.error(e.message); process.exit(2) }
  const frames = String(args.frames || '0,62,124')
  const report = {
    ok: false,
    project: resolve(args.project),
    sceneSequence: null,
    frames: frames.split(',').map(Number).filter((n) => Number.isFinite(n)),
    evaluate: { blocking: [], warnings: [] },
    views: { ok: false, blocking: [], warnings: [], views: [] },
    evidence: { contactSheets: [], frames: [] },
    checkedAt: new Date().toISOString(),
    blocking: [],
    warnings: [],
  }

  try {
    const full = runCli(cli, ['document', 'get', args.project])
    report.sceneSequence = full.sceneSequence ?? null
    report.documentSha256 = documentFingerprint(full)
    const evaluateArgs = ['evaluate', args.project, '--frames', frames]
    if (args.camera.length) evaluateArgs.push('--camera', args.camera[0])
    const ev = runCli(cli, evaluateArgs)
    const evj = judgeEvaluate(ev.evaluation || ev)
    report.evaluate = { blocking: evj.blocking, warnings: evj.warnings }
    report.blocking.push(...evj.blocking)
    report.warnings.push(...evj.warnings)

    if (!args['skip-visual']) {
      const viewArgs = ['inspect', 'views', args.project, '--frames', viewFrameSelection(report.frames).join(',')]
      for (const cam of args.camera) viewArgs.push('--camera', cam)
      if (args.primary) viewArgs.push('--primary', args.primary)
      const vd = runCli(cli, viewArgs)
      const vj = judgeViews(vd)
      report.views = { ok: vj.ok, blocking: vj.blocking, warnings: vj.warnings, views: vj.views }
      report.blocking.push(...vj.blocking)
      report.warnings.push(...vj.warnings)
      report.evidence.contactSheets = vj.views.map((v) => v.contactSheet).filter(Boolean)
      report.evidence.frames = vj.views.flatMap((v) => v.frames)
      report.checksComplete = vd.checksComplete === true
      report.checksBlockedBy = vd.checksBlockedBy || []
    } else {
      report.views.ok = true
    }
    report.ok = report.blocking.length === 0
  } catch (error) {
    report.ok = false
    report.blocking.push(error?.message || String(error))
  }

  if (args.out) {
    writeFileSync(resolve(String(args.out)), JSON.stringify(report, null, 2))
    console.log(`报告已写入 ${resolve(String(args.out))}`)
  }
  console.log(JSON.stringify(report, null, 2))
  if (!report.ok) process.exit(1)
}

if (import.meta.url === `file://${process.argv[1]}`) main()
