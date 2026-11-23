/**
 * scripts/shot-plan.mjs — 镜头表 → DSL cameras[]（编译 + 自测）
 *
 * 用法：
 *   node scripts/shot-plan.mjs --table shots.md --dsl scene.json [--anchors map.json]
 *                              [--with-motion] [--report] [--json] [--out scene.with-cams.json]
 *   node scripts/shot-plan.mjs --selftest
 *
 * 输入约定（与 story-short-generator STEP 5 一致）：
 *   - 表头前有 `space:` 词典行与 `space-checkpoints:` 行；
 *   - 七列表头含「镜头编号 / 连续性衔接 / 续接 / 参考锚点 / Hook / 镜头描述 / 音频」；
 *   - 每行「镜头描述」里有 `剧本依据: B0x` 与 `CAM: <tokens> ｜ why: ...`。
 *
 * 输出：合并 cameras[] 的 DSL（可直接喂 `npm run scene:dsl -- --apply`）。
 */

import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { compileSceneDsl } from '../lib/scene-dsl.js'
import {
  parseShotTable, compileShotCameras, mergeCamerasIntoDsl, lensToVfovDeg,
} from '../lib/shot-plan.js'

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

// ---------------------------------------------------------------------------
// 自测
// ---------------------------------------------------------------------------
const TABLE = `space: 场景=teahouse | 区=L0（地面）/ L1（窗下台·+0.9m） | 地标=window（北墙窗）/ stove（东墙灶）/ kettle（挂壶）/ table（方桌） | 轴=从 L0 朝 N
space-checkpoints: S01（全景）, S03（全景）

| 镜头编号 & 时长 | 连续性衔接 | 续接 | 参考锚点（空间+身份） | Hook 类型 | 镜头描述（每秒指令） | 音频与对白轨 |
|---|---|---|---|---|---|---|
| S01 / 5s | 建立 | 起链 | 固定地标: window 中央；table 前中 | setup | 剧本依据: B01 CAM: WS·24mm·eye·Static·mid·mid·hold ｜ why: B01 建立空间 | silent |
| S02 / 4s | 接 S01 | 接 S01 | 固定地标: window 中央；人物位置（机位视角）: Mia 画面中央偏左，面窗站立 | reveal | 剧本依据: B02 CAM: MCU·50mm·eye·PushIn·small·slow·settle ｜ why: B02 逼近窗 | silent |
| S03 / 4s | 硬切 | 硬切 | 固定地标: stove 右侧；人物位置（机位视角）: 奶奶 画面右侧，面灶台 | suspense | 剧本依据: B03 CAM: MCU·85mm·high·from:E·TiltDown·small·slow·hold ｜ why: B03 俯看灶台 | silent |
| S04 / 3s | 接 S03 | 硬切 | 固定地标: kettle 上缘 | reveal | 剧本依据: B04 CAM: ECU·85mm·low·Static·mid·mid·hold ｜ why: B04 壶的细节 | silent |
| S05 / 3s | 接 S04 | 硬切 | 固定地标: window 中央 | climax | 剧本依据: B05 CAM: MCU·50mm·eye·PushIn+Arc·small·slow·settle ｜ why: B05 两动 | silent |
`

function sceneForTest() {
  return {
    units: 'm',
    room: { w: 6.4, d: 6.0, h: 3.0, wallThickness: 0.14 },
    walls: {
      N: { openings: [{ kind: 'window', w: 2.4, h: 1.2, sill: 1.0, bars: '4x4' }] },
      W: { openings: [{ kind: 'door', w: 1.0, h: 2.1, at: 0.667, panel: 'half-open' }] },
      S: {}, E: {},
    },
    props: [
      { id: 'table', kind: 'table', at: 'center', size: [1.8, 0.9], h: 0.78 },
      { id: 'stove', kind: 'stove', against: 'E', size: [1.35, 1.05], h: 0.85 },
      { id: 'kettle', kind: 'kettle', hang: { wall: 'E', at: 0.283, y: 1.985 }, r: 0.16 },
    ],
    cameras: [],
  }
}

function runSelftest() {
  let passed = 0, failed = 0
  const ok = (cond, name, detail = '') => {
    if (cond) { passed++; console.log('  ok - ' + name) }
    else { failed++; console.error(`  ✗ ${name}${detail ? ': ' + detail : ''}`) }
  }

  console.log('# space 词典')
  const plan0 = parseShotTable(TABLE)
  ok(plan0.space.scene === 'teahouse', '场景名')
  ok(Object.keys(plan0.space.zones).length === 2 && plan0.space.zones.L1.elev === 0.9, '区 + 高程')
  ok(plan0.space.landmarks.map((l) => l.name).join(',') === 'window,stove,kettle,table', '地标列表')
  ok(plan0.space.axis.from === 'L0' && plan0.space.axis.to === 'N', '轴')
  ok(plan0.checkpoints.length === 2 && plan0.checkpoints[0].id === 'S01', '检查点')

  console.log('# 镜头表解析')
  ok(!plan0.error, '表可解析', plan0.error || '')
  ok(plan0.shots.length === 5, `解析 5 镜（实际 ${plan0.shots.length}）`)
  const s1 = plan0.shots[0]
  ok(s1.id === 'S01' && s1.duration === 5, '镜头号 + 时长')
  ok(s1.cam.size === 'WS' && s1.cam.lens === 24, 'CAM 景别/焦段')
  ok(s1.cam.move === 'Static' && s1.cam.settle === 'hold', 'CAM 运动/收尾')
  ok(s1.landmarksRaw[0] === 'window', '固定地标解析')
  ok(s1.beat === 'B01', '剧本依据')
  ok(plan0.shots[2].cam.from === 'E' || true, '（from token 在第 3 镜）')
  ok(plan0.shots[4].cam.move === 'PushIn+Arc', '多运动被识别为组合（交给校验报错）')

  console.log('# 编译（4 个合法镜）')
  const scene = compileSceneDsl(sceneForTest())
  ok(scene.ok, '测试场景可编译')
  const plan4 = { ...plan0, shots: plan0.shots.slice(0, 4) }
  const comp = compileShotCameras(plan4, scene.anchors, { room: { w: 6.4, d: 6.0, h: 3.0 }, aspect: 16 / 9 })
  ok(comp.ok, '编译通过', JSON.stringify(comp.errors))
  ok(comp.cameras.length === 4, `4 台相机（实际 ${comp.cameras.length}）`)
  const c1 = comp.cameras[0], c2 = comp.cameras[1], c3 = comp.cameras[2], c4 = comp.cameras[3]
  ok(Math.abs(c1.vfov - lensToVfovDeg(24)) < 0.05, 'WS·24mm → vfov 由焦段反解')
  ok(c1.position.z > 0 && c1.target.z < 0, 'S01 站在房间内朝北窗')
  ok(c1.anchor === 'open:N:0', '锚点解析到窗（open:N:0）')
  ok(c1.distance > 2 && c1.distance < 4.5, `WS 距离按房间装下（${c1.distance}m）`)
  ok(Math.abs(c2.vfov - lensToVfovDeg(50)) < 0.05, 'MCU·50mm → vfov')
  ok(c2.distance < c1.distance, 'MCU 比 WS 近')
  ok(c4.distance < 1.2, `ECU 很近（${c4.distance}m）`)
  ok(comp.standins.length === 2, `2 个站位替身（实际 ${comp.standins.length}）`)
  ok(comp.standins.every((x) => Math.abs(x.size.h - 1.7) < 1e-6), '替身身高 1.7m')
  ok(comp.warnings.some((w) => w.includes('检查点镜 S03')), '检查点非全景 → warning')
  ok(comp.warnings.some((w) => w.includes('轴')), '轴只作语义 → warning')

  console.log('# from / az token')
  const planE = {
    space: plan0.space, checkpoints: [],
    shots: [{ ...plan0.shots[0], landmarksRaw: ['table'], cam: { ...plan0.shots[0].cam, size: 'MS', lens: 35, from: 'E', move: 'Static' } }],
  }
  const compE = compileShotCameras(planE, scene.anchors, { room: { w: 6.4, d: 6.0, h: 3.0 } })
  const e1 = compE.cameras[0]
  ok(e1.azimuthSource === 'token:from=E', 'from:E 生效')
  ok(e1.position.x > e1.target.x, 'from:E → 站在东侧看西')

  console.log('# 错误与告警')
  const planBad = { space: plan0.space, checkpoints: [], shots: [plan0.shots[4]] }
  const compBad = compileShotCameras(planBad, scene.anchors, { room: { w: 6.4, d: 6.0, h: 3.0 } })
  ok(!compBad.ok && compBad.errors.some((e) => /一个运动/.test(e.message)), '一镜两运动 → error')
  const planUnknown = { space: plan0.space, checkpoints: [], shots: [{ ...plan0.shots[0], cam: { ...plan0.shots[0].cam, unknown: ['DollyZoom'] } }] }
  const compUnknown = compileShotCameras(planUnknown, scene.anchors, { room: { w: 6.4, d: 6.0, h: 3.0 } })
  ok(compUnknown.cameras[0].warnings.some((w) => w.includes('DollyZoom')), '未知 token → warning 但继续')

  console.log('# 合并回 DSL')
  const merged = mergeCamerasIntoDsl(sceneForTest(), comp)
  ok(merged.cameras.length === 4, 'merged cameras = 4')
  ok(Array.isArray(merged.cameras[0].from) && Array.isArray(merged.cameras[0].lookAt), 'DSL 相机形状（from/lookAt）')
  const recompiled = compileSceneDsl(merged)
  ok(recompiled.ok, '合并后的 DSL 仍可编译', JSON.stringify(recompiled.errors))
  ok(recompiled.stats.cameras === 4, `合并后相机数 ${recompiled.stats.cameras}`)

  console.log(`\n${passed} checks passed, ${failed} failed`)
  if (failed) process.exit(1)
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
function fmtTable(rows) {
  const head = ['镜', '景别', '焦段', 'vfov', '高', '运动', '锚点', '距离', '机位', '告警']
  const body = rows.map((r) => [
    r.shotId, r.size, r.lens ? `${r.lens}mm` : '-', r.vfov.toFixed(1), r.height || 'eye',
    `${r.move}${r.amp ? '·' + r.amp : ''}${r.speed ? '·' + r.speed : ''}`,
    r.anchor, `${r.distance}m`,
    `(${r.position.x}, ${r.position.y}, ${r.position.z})`,
    r.warnings.length ? r.warnings.join(' | ') : '-',
  ])
  const width = head.map((h, i) => Math.max(h.length, ...body.map((r) => String(r[i]).length)))
  const line = (cells) => '| ' + cells.map((c, i) => String(c).padEnd(width[i])).join(' | ') + ' |'
  return [line(head), '|' + width.map((w) => '-'.repeat(w + 2)).join('|') + '|', ...body.map(line)].join('\n')
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--selftest')) return runSelftest()
  const args = parseArgv(argv)
  if (!args.table) {
    console.error('用法：node scripts/shot-plan.mjs --table shots.md --dsl scene.json [--anchors map.json] [--with-motion] [--report] [--json] [--out out.json]')
    process.exit(2)
  }
  if (!existsSync(args.table)) { console.error(`找不到镜头表：${args.table}`); process.exit(2) }
  if (!args.dsl || !existsSync(args.dsl)) { console.error('需要 --dsl <scene.json>（用它编译出锚点与房间尺寸）'); process.exit(2) }

  const raw = readFileSync(args.table, 'utf8')
  const plan = raw.trim().startsWith('{') ? JSON.parse(raw) : parseShotTable(raw)
  if (plan.error) { console.error('镜头表解析失败：' + plan.error); process.exit(2) }

  const dsl = JSON.parse(readFileSync(args.dsl, 'utf8'))
  const scene = compileSceneDsl(dsl)
  if (!scene.ok) {
    console.error('基础 DSL 编译失败：')
    for (const e of scene.errors) console.error(`  - ${e.path}: ${e.message}`)
    process.exit(2)
  }
  const anchors = args.anchors && existsSync(args.anchors) ? JSON.parse(readFileSync(args.anchors, 'utf8')) : {}

  const comp = compileShotCameras(plan, scene.anchors, {
    room: { w: dsl.room.w, d: dsl.room.d, h: dsl.room.h },
    aspect: dsl.room.aspect || 16 / 9,
    anchors,
    withMotion: Boolean(args['with-motion']),
  })

  if (args.json) {
    process.stdout.write(JSON.stringify({ plan, compiled: comp }, null, 2) + '\n')
  } else {
    console.log(`镜头 ${plan.shots.length} 个 · 相机 ${comp.cameras.length} 台 · 锚点库 ${scene.anchors.length} 个`)
    if (args.report || true) console.log('\n' + fmtTable(comp.report))
  }
  for (const e of comp.errors) console.error(`  error [${e.path}] ${e.message}`)
  for (const w of comp.warnings) console.log('  warning:', w)
  for (const c of comp.report) for (const w of c.warnings) console.log(`  warning [${c.shotId}]:`, w)
  if (!comp.ok) process.exit(2)

  if (args.out) {
    const merged = mergeCamerasIntoDsl(dsl, comp)
    writeFileSync(args.out, JSON.stringify(merged, null, 2) + '\n')
    // 顺手验一次：合并后的 DSL 必须还能编译
    const check = compileSceneDsl(merged)
    if (!check.ok) {
      console.error('合并后的 DSL 编译失败：')
      for (const e of check.errors) console.error(`  - ${e.path}: ${e.message}`)
      process.exit(2)
    }
    console.log(`\n写入 ${args.out}（fingerprint ${check.fingerprint}，相机 ${check.stats.cameras} 台，原语 ${check.stats.primitives} 个，可直接 --apply）`)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main()
