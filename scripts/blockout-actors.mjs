/**
 * scripts/blockout-actors.mjs — 给白模里的演员写「根位移 + 转向」关键帧
 *
 * 为什么需要：Topview 没有动作库，人物是静态姿势。镜头表里写了 `IN → OUT`
 * 走位的镜，如果白模只给「站在终点」，`ref_videos` 说「站着不动」、prompt 说
 * 「走过去」，两个条件会打架。本脚本只补**根节点**位移（整体平移 + 转向，
 * 姿势仍是定格，即"滑步"），不产生肢体动画。
 *
 * 用法：
 *   # 只看生成的 fcurves（不落库）
 *   node scripts/blockout-actors.mjs \
 *     --moves "scholar:0,-3.9:0,-2.4:180,180:0-124:linear"
 *
 *   # 真写进 Topview 工程（document apply）
 *   node scripts/blockout-actors.mjs --project .tmp-topview/lr --apply \
 *     --scene-sequence 29 \
 *     --moves "scholar:0,-3.9:0,-2.4:180,180:0-124:linear"
 *
 *   # 自测（不调 CLI）
 *   node scripts/blockout-actors.mjs --selftest
 *
 * moves 语法（分号分隔多条）：
 *   <nodeId>:<x0>,<z0>:<x1>,<z1>:<yaw0>,<yaw1>:<start>-<end>:<linear|bezier>
 * 说明：y 恒为地面（0）；yaw 单位度；帧号与 24fps 时间轴一致（124 ≈ 5.17s）。
 */

import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { requireTopviewCli } from '../lib/topview.js'

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const EASINGS = new Set(['linear', 'bezier'])

export function parseMoves(spec) {
  const parts = String(spec || '').split(';').map((x) => x.trim()).filter(Boolean)
  if (!parts.length) throw new Error('--moves 为空')
  return parts.map((part, index) => {
    const seg = part.split(':').map((x) => x.trim())
    if (seg.length < 5) throw new Error(`第 ${index + 1} 条 move 字段不足（需要 nodeId:from:to:yaw:frames[:easing]），实际 "${part}"`)
    const [nodeId, from, to, yaw, frames, easing = 'linear'] = seg
    if (!ID_RE.test(nodeId)) throw new Error(`第 ${index + 1} 条 nodeId 非法："${nodeId}"`)
    const pair = (s, label) => {
      const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(s)
      if (!m) throw new Error(`第 ${index + 1} 条 ${label} 需要 "x,z"，实际 "${s}"`)
      return [Number(m[1]), Number(m[2])]
    }
    const [x0, z0] = pair(from, 'from')
    const [x1, z1] = pair(to, 'to')
    const yawM = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(yaw)
    if (!yawM) throw new Error(`第 ${index + 1} 条 yaw 需要 "yaw0,yaw1"，实际 "${yaw}"`)
    const fm = /^(\d+)\s*-\s*(\d+)$/.exec(frames)
    if (!fm) throw new Error(`第 ${index + 1} 条 frames 需要 "start-end"，实际 "${frames}"`)
    const start = Number(fm[1])
    const end = Number(fm[2])
    if (end <= start) throw new Error(`第 ${index + 1} 条 frames 结束帧必须大于起始帧（${frames}）`)
    if (!EASINGS.has(easing)) throw new Error(`第 ${index + 1} 条 easing 只接受 linear / bezier，实际 "${easing}"`)
    return { nodeId, x0, z0, x1, z1, yaw0: Number(yawM[1]), yaw1: Number(yawM[2]), start, end, easing }
  })
}

/** 一条 move → director.fcurves.set 的 3 条曲线（position x/z + rotation y）。 */
export function buildFcurves(move) {
  const { nodeId, x0, z0, x1, z1, yaw0, yaw1, start, end, easing } = move
  return [
    { id: `${nodeId}-pos-x`, t: ['node', nodeId], p: 'transform.position', i: 0, k: [[start, x0, easing], [end, x1, easing]] },
    { id: `${nodeId}-pos-z`, t: ['node', nodeId], p: 'transform.position', i: 2, k: [[start, z0, easing], [end, z1, easing]] },
    { id: `${nodeId}-rot-y`, t: ['node', nodeId], p: 'transform.rotation', i: 1, k: [[start, yaw0, easing], [end, yaw1, easing]] },
  ]
}

/** 多条 move → document apply 的 operations（按节点分组；fcurves.set 整节点替换）。 */
export function buildPayload(moves, { sceneSequence } = {}) {
  const byNode = new Map()
  for (const m of moves) {
    if (!byNode.has(m.nodeId)) byNode.set(m.nodeId, [])
    byNode.get(m.nodeId).push(...buildFcurves(m))
  }
  const payload = {
    operations: [...byNode.entries()].map(([nodeId, fcurves]) => ({
      kind: 'director.fcurves.set',
      entityId: `fcurves__${nodeId}`,
      payload: { version: 1, encoding: 'compact-v1', fcurves },
    })),
  }
  const seq = Number(sceneSequence)
  if (Number.isFinite(seq) && seq > 0) payload.expectedSceneSequence = seq
  return payload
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

  console.log('# moves 解析')
  const m1 = parseMoves('scholar:0,-3.9:0,-2.4:180,180:0-124:linear')
  ok(m1.length === 1, '一条 move')
  ok(m1[0].nodeId === 'scholar' && m1[0].x0 === 0 && m1[0].z0 === -3.9 && m1[0].x1 === 0 && m1[0].z1 === -2.4, '坐标字段')
  ok(m1[0].yaw0 === 180 && m1[0].yaw1 === 180 && m1[0].start === 0 && m1[0].end === 124, 'yaw / 帧区间')
  ok(m1[0].easing === 'linear', '缺省 easing=linear')
  const m2 = parseMoves('a:1,2:3,4:0,90:10-20:bezier; b:-1,-2:-3,-4:-90,0:0-48')
  ok(m2.length === 2 && m2[0].easing === 'bezier' && m2[1].easing === 'linear', '多条 + 混合 easing')

  console.log('# 非法输入')
  const bad = (spec, re) => {
    let err = null
    try { parseMoves(spec) } catch (e) { err = e.message }
    ok(!!err && re.test(err), `拒绝 "${spec}"`, String(err))
  }
  bad('', /为空/)
  bad('scholar:0,-3.9:0,-2.4:180,180', /字段不足/)
  bad('a:1:2:3:4', /from/)
  bad('a:1,2:3,4:0,0:20-10', /结束帧/)
  bad('a:1,2:3,4:0,0:0-10:spring', /easing/)
  bad('bad id:1,2:3,4:0,0:0-10', /nodeId/)

  console.log('# fcurves')
  const curves = buildFcurves(m1[0])
  ok(curves.length === 3, '一条 move → 3 条曲线')
  ok(curves[0].p === 'transform.position' && curves[0].i === 0 && curves[0].k.length === 2, 'x 轴曲线')
  ok(curves[1].p === 'transform.position' && curves[1].i === 2, 'z 轴曲线')
  ok(curves[2].p === 'transform.rotation' && curves[2].i === 1, 'yaw 曲线')
  ok(curves[0].id === 'scholar-pos-x' && curves[0].t[1] === 'scholar', 'curve id / target')
  ok(curves[0].k[0][1] === 0 && curves[0].k[1][1] === 0, 'x 起点/终点值')

  console.log('# payload')
  const payload = buildPayload(m1, { sceneSequence: 29 })
  ok(payload.expectedSceneSequence === 29, '带 expectedSceneSequence')
  ok(payload.operations.length === 1 && payload.operations[0].entityId === 'fcurves__scholar', '按节点分组')
  ok(payload.operations[0].payload.encoding === 'compact-v1', 'compact-v1 编码')
  const payload2 = buildPayload(m2, {})
  ok(payload2.operations.length === 2, '两个节点 → 两条 operations')
  ok(payload2.expectedSceneSequence === undefined, '没给 seq 就不写')

  console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}`)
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
  if (!args.moves) {
    console.error('用法：node scripts/blockout-actors.mjs --moves "<nodeId>:<x0>,<z0>:<x1>,<z1>:<yaw0>,<yaw1>:<start>-<end>:<linear|bezier>[;…]" [--project <topview 工程> --apply] [--scene-sequence N]')
    process.exit(2)
  }
  let moves
  try { moves = parseMoves(args.moves) } catch (e) { console.error(e.message); process.exit(2) }
  const payload = buildPayload(moves, { sceneSequence: args['scene-sequence'] })

  if (!args.apply) {
    console.log(JSON.stringify(payload, null, 2))
    console.log('\n（加 --project <dir> --apply 真写进工程；document apply 会整节点替换 fcurves）')
    return
  }
  if (!args.project) {
    console.error('--apply 需要同时给 --project <topview 工程目录>')
    process.exit(2)
  }
  if (!existsSync(args.project)) {
    console.error(`找不到工程：${args.project}`)
    process.exit(2)
  }
  let cli
  try { cli = requireTopviewCli().path } catch (e) { console.error(e.message); process.exit(2) }
  console.log('注意：fcurves.set 会整节点替换——本脚本只写 x/z 位移与 yaw；该节点已有的 y / scale 曲线会被覆盖。')
  const tmp = join(tmpdir(), `blockout-actors-${Date.now()}.json`)
  writeFileSync(tmp, JSON.stringify(payload))
  const r = spawnSync(cli, ['document', 'apply', args.project, tmp], { encoding: 'utf8' })
  if (r.error) {
    console.error(`document apply 无法执行：${r.error.message}（topview-3d-cli 是否已安装？）`)
    process.exit(1)
  }
  const out = (r.stdout || '').trim()
  let j
  try { j = JSON.parse(out) } catch {
    console.error(`document apply 输出不是 JSON：${out.slice(0, 300)}${(r.stderr || '').slice(0, 300)}`)
    process.exit(1)
  }
  if (!j.ok) {
    console.error(`document apply 失败：${j.code} ${j.error || ''}`)
    process.exit(1)
  }
  console.log(JSON.stringify({ ok: true, sceneSequence: j.sceneSequence, moves: moves.map((m) => ({ nodeId: m.nodeId, frames: [m.start, m.end] })) }, null, 2))
}

if (import.meta.url === `file://${process.argv[1]}`) main()
