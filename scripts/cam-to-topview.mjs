#!/usr/bin/env node
/**
 * CAM 行 → Topview 3D 场景参数
 *
 * 把 `camera-direction` skill 输出的 CAM 行（7 token）翻译成 Topview CLI 能吃的
 * 相机节点 + 相机运动烘焙配置。
 *
 * CAM 格式（见 camera-direction §5.1）：
 *   CAM: 景别·焦段·机位高度·运动·幅度·速度·收尾 | why: …
 *
 * 输出两份 JSON：
 *   camera — 可直接放进 `node batch` 的 add_camera/update 变更
 *   motion — 可喂给 `director-cli bake` 的 {cameraNodeId, presetId, frameStart, config}
 *
 * 用法：
 *   node scripts/cam-to-topview.mjs \
 *     --cam "MCU·50mm·eye·PushIn·small·slow·settle" \
 *     --subject 0,0,-3.9 --side back --duration 5166 --camera-id cam-s02
 *
 *   node scripts/cam-to-topview.mjs --selftest
 *
 * 纯函数（词表 / 换算 / parseCam / toTopview）都在 lib/cam.js，这里只是 CLI 与自测。
 */

import {
  SHOT_SIZES, FOCALS, HEIGHTS, AMPLITUDES, SPEEDS, ENDINGS, MOTION_MAP, FRAMED_HEIGHT,
  focalToFov, framingDistance, parseCam, toTopview,
} from '../lib/cam.js'

// 保持旧导出面（有人从脚本 import 过这些名字）
export { focalToFov, framingDistance, parseCam, toTopview }
export { SHOT_SIZES, FOCALS, HEIGHTS, AMPLITUDES, SPEEDS, ENDINGS, MOTION_MAP, FRAMED_HEIGHT }

// ---------------------------------------------------------------------------
// CLI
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

function runSelftest() {
  let passed = 0
  const ok = (cond, name, detail = '') => {
    if (!cond) { console.error(`  FAIL - ${name}${detail ? `：${detail}` : ''}`); process.exitCode = 1; return }
    passed++
    console.log(`  ok - ${name}`)
  }

  console.log('# 焦段 → fov')
  ok(Math.abs(focalToFov(50).fov - 27) < 0.05, '50mm → 27.0°', String(focalToFov(50).fov))
  ok(Math.abs(focalToFov(85).fov - 16.1) < 0.05, '85mm → 16.1°', String(focalToFov(85).fov))
  ok(focalToFov(135).fov === 12, '135mm 夹到 12°', String(focalToFov(135).fov))
  ok(focalToFov(135).clamped === true, '135mm 标记 clamped')

  console.log('# 景别 → 距离')
  ok(Math.abs(framingDistance('MCU', 27) - 2.08) < 0.02, 'MCU@50mm ≈ 2.08m', framingDistance('MCU', 27).toFixed(3))
  ok(Math.abs(framingDistance('WS', 37.8) - 3.21) < 0.05, 'WS@35mm ≈ 3.21m', framingDistance('WS', 37.8).toFixed(3))
  ok(framingDistance('ECU', 27) < framingDistance('EWS', 27), 'ECU 比 EWS 近')

  console.log('# parseCam')
  const c1 = parseCam('CAM: MCU·50mm·eye·PushIn·small·slow·settle | why: B03 她确认名字')
  ok(c1.shotSize === 'MCU' && c1.focal === 50 && c1.height === 'eye', '7 token 解析')
  ok(c1.motion === 'PushIn' && c1.amplitude === 'small' && c1.speed === 'slow' && c1.ending === 'settle', '运动/幅度/速度/收尾')
  ok(c1.why.includes('B03'), 'why 保留 beat 编号')
  const c2 = parseCam('CU·85mm·low+dutch3°·Static·small·slow·hold')
  ok(c2.dutch === 3, 'dutch 角度后缀', String(c2.dutch))
  let threw = false
  try { parseCam('MCU·50mm·eye·PushIn·small') } catch { threw = true }
  ok(threw, 'token 不足 7 个 → 抛错')
  threw = false
  try { parseCam('XXL·50mm·eye·PushIn·small·slow·settle') } catch { threw = true }
  ok(threw, '未知景别 → 抛错')

  console.log('# toTopview')
  const r1 = toTopview(c1, { subject: [0, 0, -3.9], side: 'back', yaw: 180, duration: 5166, cameraId: 'cam-s02' })
  ok(Math.abs(r1.camera.fov - 27) < 0.05, 'output fov', String(r1.camera.fov))
  ok(Math.abs(r1.camera.view.position.z - (-3.9 + 2.08)) < 0.02, 'back 侧机位在主体背后（+Z 方向）', String(r1.camera.view.position.z))
  ok(r1.camera.view.position.y === 1.6, 'eye 高度 1.6')
  ok(r1.motion.presetId === 'dolly_in', 'PushIn → dolly_in')
  ok(r1.motion.config.distance === 0.6, 'small → 0.6m')
  ok(r1.motion.frameEnd === 87, 'settle → 走 70% 的 124 帧 ≈ 87', String(r1.motion.frameEnd))
  ok(r1.motion.frameStart === 0, 'frameStart 0')

  const r2 = toTopview(c1, { subject: [0, 0, -3.9], side: 'front', yaw: 180, duration: 5166 })
  ok(Math.abs(r2.camera.view.position.z - (-3.9 - 2.08)) < 0.02, 'front 侧机位在主体前方（-Z 方向）', String(r2.camera.view.position.z))

  const cHold = parseCam('MS·35mm·eye·PullOut·mid·slow·hold')
  const r3 = toTopview(cHold, { subject: [0, 0, 0], side: 'back', duration: 4000 })
  ok(r3.motion.presetId === 'static_shot', 'hold → static_shot')
  ok(r3.motion.frameEnd === 0, 'hold → 无运动帧')
  ok(r3.warnings.some((w) => w.includes('按静态处理')), 'hold 覆盖原运动 → warning')

  const cRoll = parseCam('WS·24mm·high·RollCW·large·fast·continue')
  const r4 = toTopview(cRoll, { subject: [1, 0, 2], side: 'back', duration: 5000 })
  ok(r4.warnings.some((w) => w.includes('没有对应预设')), 'RollCW 无预设 → 诚实降级 + warning')
  ok(r4.motion.presetId === 'static_shot', 'RollCW 降级为 static_shot')

  const cCont = parseCam('WS·35mm·eye·TruckL·large·mid·continue')
  const r5 = toTopview(cCont, { subject: [0, 0, 0], side: 'back', duration: 5000 })
  ok(r5.motion.frameEnd === 120, 'continue → 走满 120 帧', String(r5.motion.frameEnd))
  ok(r5.motion.config.distance === 2.8, 'large → 2.8m')

  console.log(`\n${passed} checks passed`)
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--selftest')) return runSelftest()
  const args = parseArgv(argv)
  if (!args.cam) {
    console.error('用法：node scripts/cam-to-topview.mjs --cam "MCU·50mm·eye·PushIn·small·slow·settle" --subject 0,0,-3.9 [--side back|front] [--yaw 180] [--duration 5166] [--camera-id cam-s02]')
    process.exit(2)
  }
  let cam
  try { cam = parseCam(args.cam) } catch (e) { console.error(`CAM 解析失败：${e.message}`); process.exit(2) }
  const subject = typeof args.subject === 'string' ? args.subject.split(',').map(Number) : [0, 0, 0]
  if (subject.length !== 3 || subject.some((n) => !Number.isFinite(n))) {
    console.error('--subject 需要 "x,y,z" 三个数字')
    process.exit(2)
  }
  const result = toTopview(cam, {
    subject,
    side: args.side,
    yaw: args.yaw,
    duration: args.duration,
    cameraId: args['camera-id'],
    cameraName: args['camera-name'],
  })
  process.stdout.write(JSON.stringify({ cam, ...result }, null, 2) + '\n')
}

if (import.meta.url === `file://${process.argv[1]}`) main()
