/**
 * scripts/blockout-build.mjs — 空间地理卡 3D 蓝图 → Topview 场景
 *
 * 用法：
 *   # 只看转换结果，不调用 Topview（默认；安全）
 *   node scripts/blockout-build.mjs --card <地理卡文本文件> [--aspect 16:9] [--json]
 *
 *   # 真建场景（需要 topview-3d-cli 与一个已 init 的工程目录）
 *   node scripts/blockout-build.mjs --card card.md --project .tmp-topview/proj --apply
 *
 *   # 自测
 *   node scripts/blockout-build.mjs --selftest
 *
 * 输出：Topview `node batch` 的 changes 数组（--json 时打印完整 JSON）。
 */

import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { requireTopviewCli } from '../lib/topview.js'
import {
  parseBlockoutBlueprint, blueprintToNodeBatch, posesFromBlueprint, overviewCamera, stagingCamera, sceneFootprint, BLUEPRINT_SHAPE, selectBlueprintParts, documentFingerprint,
} from '../lib/blockout.js'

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

export function aspectToNumber(s) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*[:：/x×]\s*(\d+(?:\.\d+)?)\s*$/.exec(String(s || ''))
  if (!m) return 16 / 9
  const a = Number(m[1]), b = Number(m[2])
  return a > 0 && b > 0 ? a / b : 16 / 9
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

  console.log('# 蓝图解析')
  const card = (json) => '## 空间地理卡\n\n```json\n' + JSON.stringify(json, null, 1) + '\n```\n'
  const good = {
    units: 'm',
    boxes: [
      { id: 'floor', x: [-5, 5], y: [-0.12, 0], z: [-5, 5] },
      { id: 'north-wall', x: [-5, 5], y: [0, 3.2], z: [-5.12, -4.88] },
      { id: 'short-wall', x: [-2.2, 2.2], y: [0, 1.0], z: [-3.12, -2.88] },
    ],
    cylinders: [{ id: 'bamboo-1', x: 3.6, z: -4.2, r: 0.06, y: [0, 3.2] }],
    actors: [{ id: 'scholar', character: 'Man', x: 0, z: -3.9, yaw: 180, pose: 'a3d_pose_loco-walk-fwd' }],
    overview: { height: 9, fov: 60 },
  }
  const r1 = parseBlockoutBlueprint(card(good))
  ok(r1.error === null, '合法蓝图解析成功', String(r1.error))
  ok(r1.blueprint.boxes.length === 3, '3 个 box')
  ok(r1.blueprint.cylinders.length === 1, '1 个 cylinder')
  ok(r1.blueprint.actors[0].libraryId.startsWith('a3d_char_'), 'actor 映射到 Topview libraryId')

  ok(parseBlockoutBlueprint('没有 json 的卡').blueprint === null, '没有 json 块 → blueprint=null')
  ok(parseBlockoutBlueprint(card({ boxes: [] })).error !== null, '没有几何 → error')

  const badRange = parseBlockoutBlueprint(card({ boxes: [{ id: 'a', x: [5, 1], y: [0, 1], z: [0, 1] }] }))
  ok(badRange.error !== null && /max>min/.test(badRange.error), 'x 范围反了 → error', String(badRange.error))

  const dup = parseBlockoutBlueprint(card({ boxes: [{ id: 'a', x: [0, 1], y: [0, 1], z: [0, 1] }, { id: 'a', x: [1, 2], y: [0, 1], z: [0, 1] }] }))
  ok(dup.error !== null && /重复/.test(dup.error), '重复 id → error', String(dup.error))

  const badActor = parseBlockoutBlueprint(card({ boxes: [{ id: 'f', x: [0, 1], y: [0, 1], z: [0, 1] }], actors: [{ id: 'x', character: 'Dragon', x: 0, z: 0 }] }))
  ok(badActor.error !== null && /character/.test(badActor.error), '未知角色 → error', String(badActor.error))

  console.log('# node batch 生成')
  const bp = r1.blueprint
  const changes = blueprintToNodeBatch(bp, { aspect: 16 / 9 })
  ok(changes.length === 3 + 1 + 1 + 1, '3 box + 1 cylinder + 1 actor + 1 鸟瞰机位 = 6', String(changes.length))
  const setOnly = selectBlueprintParts(bp, { set: true, actors: false })
  ok(setOnly.actors.length === 0 && setOnly.boxes.length === bp.boxes.length, '--no-actors：只留 set（无人物）')
  const castOnly = selectBlueprintParts(bp, { set: false, actors: true })
  ok(castOnly.boxes.length === 0 && castOnly.cylinders.length === 0 && castOnly.actors.length === 1, '--only-actors：只留 cast')
  const floor = changes.find((c) => c.nodeId === 'floor')
  ok(floor.primitive.kind === 'BoxGeometry', 'box → BoxGeometry')
  ok(floor.primitive.parameters.width === 10 && floor.primitive.parameters.depth === 10, 'floor 尺寸 10×10', JSON.stringify(floor.primitive.parameters))
  ok(Math.abs(floor.position.y - (-0.06)) < 1e-6, 'floor 中心 y=-0.06', String(floor.position.y))

  const bam = changes.find((c) => c.nodeId === 'bamboo-1')
  ok(bam.primitive.kind === 'CylinderGeometry', 'cylinder → CylinderGeometry')
  ok(bam.primitive.parameters.height === 3.2 && bam.primitive.parameters.radiusTop === 0.06, 'cylinder 尺寸')

  const sch = changes.find((c) => c.nodeId === 'scholar')
  ok(sch.action === 'add_library' && sch.kind === 'characters', 'actor → add_library characters')
  ok(sch.rotation.y === 180, 'actor 朝向 180')
  ok(sch.position.y === 0, 'actor 立在地面')

  const cam = changes.find((c) => c.action === 'add_camera')
  ok(cam && cam.nodeId === 'cam-overview', '生成鸟瞰机位')
  ok(cam.presetId === 'bird-eye', '鸟瞰用 bird-eye 预设')
  ok(cam.view.position.y > 2, '鸟瞰高度合理', String(cam.view.position.y))

  console.log('# 鸟瞰取景')
  const ov = overviewCamera(bp, { aspect: 16 / 9, fov: 60 })
  const fp = sceneFootprint(bp)
  ok(Math.abs(fp.width - 10) < 1e-6, 'footprint 宽 10', String(fp.width))
  ok(fp.depth > 10 && fp.depth < 10.2, 'footprint 进深含墙体厚度', String(fp.depth))
  // 高度公式：1.15 * max(D/2, W/(2a)) / tan(v/2)
  // 用实际 footprint（北墙 z 到 -5.12，会略微加长进深），别用假设值
  const want = (1.15 * Math.max(fp.depth / 2, fp.width / (2 * 16 / 9))) / Math.tan((60 * Math.PI / 180) / 2)
  ok(Math.abs(ov.view.position.y - want) < 0.01, '鸟瞰高度符合 Topview 公式', `${ov.view.position.y} vs ${want.toFixed(3)}`)
  ok(ov.view.position.z === Number((fp.cz + 0.01).toFixed(3)), '鸟瞰略偏 0.01 避免正下方向量退化')

  console.log('# staging 代表帧机位')
  const withStaging = parseBlockoutBlueprint(card({ ...good, staging: { lens: '50mm', height: 1.6, from: [3, 2], lookAt: 'north-wall' } }))
  ok(withStaging.error === null, 'staging 合法解析', String(withStaging.error))
  const sg = stagingCamera(withStaging.blueprint, { aspect: 16 / 9 })
  ok(!!sg && sg.nodeId === 'cam-staging', '生成 cam-staging')
  ok(Math.abs(sg.fov - 26.99) < 0.01, '50mm → 垂直 fov 26.99', String(sg.fov))
  ok(sg.view.position.x === 3 && sg.view.position.y === 1.6 && sg.view.position.z === 2, 'from [x,z] 作为机位')
  ok(sg.view.target.z === -5 && sg.view.target.y === 1.6, 'lookAt 地标中心', JSON.stringify(sg.view.target))
  const ch2 = blueprintToNodeBatch(withStaging.blueprint, { aspect: 16 / 9 })
  ok(ch2.length === 7 && ch2.some((c) => c.nodeId === 'cam-staging'), 'staging 时多一个相机')
  ok(blueprintToNodeBatch(withStaging.blueprint, { includeStaging: false }).length === 6, 'includeStaging=false 不加')
  const sgS = stagingCamera(parseBlockoutBlueprint(card({ ...good, staging: { from: 's', fov: 40 } })).blueprint)
  ok(!!sgS && sgS.view.position.z > 0, 'from=s 放在 +z 侧')
  ok(!!sgS && Math.abs(sgS.view.position.y - 1.6) < 1e-9, 'staging 缺省高度 1.6')
  ok(parseBlockoutBlueprint(card({ ...good, staging: { lens: 'abc' } })).error !== null, 'lens 非法 → error')
  ok(parseBlockoutBlueprint(card({ ...good, staging: { from: [1] } })).error !== null, 'from 非法 → error')
  const actorLook = parseBlockoutBlueprint(card({ ...good, staging: { from: [3, 2], lookAt: 'scholar' } })).blueprint
  const setPart = selectBlueprintParts(actorLook, { set: true, actors: false })
  const chActor = blueprintToNodeBatch(setPart, { stagingBp: actorLook })
  const camActor = chActor.find((c) => c.nodeId === 'cam-staging')
  ok(!!camActor && camActor.view.target.z === -3.9, 'set 阶段 staging 仍能按 actor 地标取景', JSON.stringify(camActor?.view?.target))
  const unknownLook = parseBlockoutBlueprint(card({ ...good, staging: { lookAt: 'nope' } }))
  ok(unknownLook.error === null && unknownLook.warnings.some((w) => /lookAt/.test(w)), 'lookAt 未知 id → warning + 场景中心')

  console.log('# 姿势')
  const poses = posesFromBlueprint(bp)
  ok(poses.length === 1 && poses[0].nodeId === 'scholar', 'pose batch items 正确')
  const noPose = blueprintToNodeBatch({ ...bp, actors: [{ ...bp.actors[0], pose: '' }] })
  ok(posesFromBlueprint({ actors: [{ id: 'a', pose: '' }] }).length === 0, '没写 pose 的跳过')
  ok(noPose.length === 6, '没写 pose 也照样建场景')

  console.log('# 场景指纹')
  const fpA = documentFingerprint({ sceneSequence: 1, document: { a: 1 }, fcurves: {} })
  const fpB = documentFingerprint({ sceneSequence: 1, document: { a: 1 }, fcurves: {} })
  const fpC = documentFingerprint({ sceneSequence: 2, document: { a: 1 }, fcurves: {} })
  ok(/^[0-9a-f]{64}$/.test(fpA), '输出 64 位 hex')
  ok(fpA === fpB, '同内容 → 同指纹')
  ok(fpA !== fpC, 'seq 变 → 指纹变')

  console.log('# 上限')
  const many = { boxes: Array.from({ length: 65 }, (_, i) => ({ id: 'b' + i, x: [0, 1], y: [0, 1], z: [0, 1] })) }
  ok(parseBlockoutBlueprint(card(many)).error !== null, '超过 64 节点 → error')

  console.log(`\n${passed} checks passed, ${failed} failed`)
  if (failed) process.exit(1)
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--selftest')) return runSelftest()
  const args = parseArgv(argv)

  if (!args.card) {
    console.error('用法：node scripts/blockout-build.mjs --card <地理卡文本文件> [--aspect 16:9] [--project <topview 工程>] [--apply] [--json]')
    console.error('\n蓝图模板：\n```json\n' + BLUEPRINT_SHAPE + '\n```')
    process.exit(2)
  }
  if (!existsSync(args.card)) {
    console.error(`找不到地理卡文件：${args.card}`)
    process.exit(2)
  }

  const text = readFileSync(args.card, 'utf8')
  const { blueprint, error, warnings } = parseBlockoutBlueprint(text)
  if (error) {
    console.error('蓝图解析失败：' + error)
    process.exit(2)
  }
  if (!blueprint) {
    console.error('地理卡里没有可用的 3D 蓝图：' + (warnings[0] || '未知原因'))
    process.exit(2)
  }

  const setOnly = Boolean(args['no-actors'])
  const castOnly = Boolean(args['only-actors'])
  if (setOnly && castOnly) {
    console.error('--no-actors 与 --only-actors 不能同时给（一个是 set 阶段，一个是 cast 阶段）')
    process.exit(2)
  }
  const part = selectBlueprintParts(blueprint, { set: !castOnly, actors: !setOnly })
  const aspect = aspectToNumber(args.aspect || '16:9')
  const changes = blueprintToNodeBatch(part, { aspect, overviewFov: 60, includeOverview: !castOnly, includeStaging: !castOnly, stagingBp: blueprint })
  const poses = posesFromBlueprint(part)
  const ov = overviewCamera(blueprint, { aspect })
  const sg = stagingCamera(blueprint, { aspect })

  if (args.json) {
    process.stdout.write(JSON.stringify({ changes, poses, overview: ov, staging: sg, warnings }, null, 2) + '\n')
  } else {
    console.log(`蓝图：${part.boxes.length} box / ${part.cylinders.length} cylinder / ${part.actors.length} actor` + (setOnly ? '（--no-actors：只建 set）' : castOnly ? '（--only-actors：只加 cast）' : ''))
    console.log(`鸟瞰机位：y=${ov?.view.position.y} fov=${ov?.fov}`)
    if (sg) console.log(`代表帧机位：cam-staging pos=(${sg.view.position.x}, ${sg.view.position.y}, ${sg.view.position.z}) fov=${sg.fov}`)
    console.log(`node batch changes：${changes.length} 条；pose batch items：${poses.length} 条`)
    for (const w of warnings) console.log('  warning:', w)
    console.log('\n（加 --json 看完整 payload；加 --apply --project <dir> 真建场景）')
  }

  if (!args.apply) return

  if (!args.project) {
    console.error('--apply 需要同时给 --project <topview 工程目录>')
    process.exit(2)
  }
  let cli
  try { cli = requireTopviewCli().path } catch (e) { console.error(e.message); process.exit(2) }
  const run = (cmdArgs, label) => {
    const r = spawnSync(cli, cmdArgs, { encoding: 'utf8' })
    if (r.error) {
      console.error(`${label} 失败：${r.error.message}（topview-3d-cli 是否已安装？）`)
      process.exit(1)
    }
    const out = (r.stdout || '').trim()
    try {
      const j = JSON.parse(out)
      if (!j.ok) { console.error(`${label} 失败：${j.code} ${j.error || ''}`); process.exit(1) }
      console.log(`${label} ok（sceneSequence=${j.sceneSequence}）`)
      return j
    } catch {
      console.error(`${label} 输出不是 JSON：${out.slice(0, 300)}${(r.stderr || '').slice(0, 300)}`)
      process.exit(1)
    }
  }

  const tmp = `/tmp/blockout-node-batch-${Date.now()}.json`
  const tmpPose = `/tmp/blockout-pose-batch-${Date.now()}.json`
  writeFileSync(tmp, JSON.stringify({ changes }))
  run(['node', 'batch', args.project, tmp], 'node batch')
  if (poses.length) {
    writeFileSync(tmpPose, JSON.stringify({ items: poses }))
    run(['pose', 'batch', args.project, tmpPose], 'pose batch')
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main()
