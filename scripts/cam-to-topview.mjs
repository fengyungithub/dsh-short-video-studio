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
 */

// ---------------------------------------------------------------------------
// 受控词表（与 camera-direction §5.1 / §6 逐字一致）
// ---------------------------------------------------------------------------
const SHOT_SIZES = ['ECU', 'CU', 'MCU', 'MS', 'MWS', 'WS', 'EWS']
const FOCALS = [14, 24, 35, 50, 85, 135]
const HEIGHTS = { low: 0.40, eye: 1.60, high: 2.60, overhead: 4.00 }
const AMPLITUDES = { small: 0.6, mid: 1.4, large: 2.8 }
const SPEEDS = ['slow', 'mid', 'fast']
const ENDINGS = ['settle', 'hold', 'continue', 'moving']

/**
 * 运动 token → Topview 内置运镜预设。
 * 左边是 camera-direction 的受控词表，右边是 `decorate_shot` 里 CAMERA_MOTIONS 的 id。
 * 没有对应预设的用 null 标记（诚实降级，不硬凑）。
 */
const MOTION_MAP = {
  Static: 'static_shot',
  PushIn: 'dolly_in',
  PullOut: 'dolly_out',
  ZoomIn: 'zoom_in',
  ZoomOut: 'zoom_out',
  PanL: 'pan_left',
  PanR: 'pan_right',
  TruckL: 'truck_left',
  TruckR: 'truck_right',
  TiltUp: 'tilt_up',
  TiltDown: 'tilt_down',
  PedestalUp: 'crane_up',
  PedestalDown: 'crane_down',
  Arc: 'orbit_180',
  Tracking: 'follow_tracking',
  ShakeSlight: 'handheld_shot',
  ShakeStrong: 'handheld_shot',
  POV: 'fpv_flythrough',
  RollCW: null,   // 无对应预设（可用 dutch 角度近似，但那是静态倾斜不是滚转）
  RollCCW: null,
}

/** 主体在各景别下应占的画面高度（米），按 1.7 m 成人标定。 */
const FRAMED_HEIGHT = { ECU: 0.30, CU: 0.60, MCU: 1.00, MS: 1.30, MWS: 1.55, WS: 2.20, EWS: 4.50 }

const FOV_MIN = 12
const FOV_MAX = 120
/** 全画幅 35mm 的垂直感光高 24mm —— Topview 的 fov 是**垂直**视场角。 */
const FULLFRAME_HEIGHT_MM = 24

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const rad2deg = (r) => (r * 180) / Math.PI
const deg2rad = (d) => (d * Math.PI) / 180

/** 焦段（mm）→ 垂直视场角（度）。135mm 会低于 Topview 下限，夹到 12。 */
export function focalToFov(focal) {
  const raw = rad2deg(2 * Math.atan(FULLFRAME_HEIGHT_MM / 2 / focal))
  return { fov: Number(clamp(raw, FOV_MIN, FOV_MAX).toFixed(2)), clamped: raw < FOV_MIN || raw > FOV_MAX }
}

/** 景别 + 垂直 fov → 机位到主体的水平距离（米）。 */
export function framingDistance(shotSize, fov) {
  const framed = FRAMED_HEIGHT[shotSize]
  return framed / (2 * Math.tan(deg2rad(fov) / 2))
}

/**
 * 解析一行 CAM。
 * 返回 { shotSize, focal, height, dutch, motion, amplitude, speed, ending, why } 或抛错。
 */
export function parseCam(line) {
  const text = String(line == null ? '' : line).replace(/^\s*CAM\s*[:：]\s*/i, '')
  const [head, ...rest] = text.split('|')
  const why = rest.join('|').replace(/^\s*why\s*[:：]\s*/i, '').trim()
  const tokens = head.split('·').map((t) => t.trim()).filter(Boolean)
  if (tokens.length < 7) throw new Error(`CAM 需要 7 个 token（景别·焦段·高度·运动·幅度·速度·收尾），实际 ${tokens.length}：${head.trim()}`)

  const [shotSize, focalTok, heightTok, motion, amplitude, speed, ending] = tokens
  if (!SHOT_SIZES.includes(shotSize)) throw new Error(`未知景别 ${shotSize}（允许 ${SHOT_SIZES.join('/')}）`)

  const fm = focalTok.match(/^(\d+)\s*mm$/i)
  if (!fm) throw new Error(`焦段要写成 "50mm"，实际 ${focalTok}`)
  const focal = Number(fm[1])
  if (!FOCALS.includes(focal)) throw new Error(`焦段 ${focal}mm 不在受控表（${FOCALS.join('/')}）`)

  // 高度可能带 dutch3° 后缀
  const hm = heightTok.match(/^(low|eye|high|overhead)(?:\+?dutch(-?\d+(?:\.\d+)?)°?)?$/i)
  if (!hm) throw new Error(`机位高度要写成 low/eye/high/overhead（可带 dutch3°），实际 ${heightTok}`)
  const height = hm[1].toLowerCase()
  const dutch = hm[2] === undefined ? null : Number(hm[2])

  if (!(motion in MOTION_MAP)) throw new Error(`未知运动 ${motion}（允许 ${Object.keys(MOTION_MAP).join('/')}）`)
  if (!(amplitude in AMPLITUDES)) throw new Error(`未知幅度 ${amplitude}（允许 small/mid/large）`)
  if (!SPEEDS.includes(speed)) throw new Error(`未知速度 ${speed}（允许 ${SPEEDS.join('/')}）`)
  if (!ENDINGS.includes(ending)) throw new Error(`未知收尾 ${ending}（允许 ${ENDINGS.join('/')}）`)

  return { shotSize, focal, height, dutch, motion, amplitude, speed, ending, why }
}

/**
 * 把解析后的 CAM 转成 Topview 参数。
 * @param {object} cam  parseCam 的结果
 * @param {object} opts { subject:[x,y,z], side:'back'|'front', yaw: 主体朝向(度，0=+Z；Topview rotation.y),
 *                        duration: 镜头时长(ms), cameraId, cameraName }
 */
export function toTopview(cam, opts = {}) {
  const warnings = []
  const subject = Array.isArray(opts.subject) && opts.subject.length === 3
    ? opts.subject.map(Number)
    : [0, 0, 0]
  const side = opts.side === 'front' ? 'front' : 'back'
  const yaw = Number.isFinite(Number(opts.yaw)) ? Number(opts.yaw) : 0
  const duration = Number.isFinite(Number(opts.duration)) && Number(opts.duration) > 0
    ? Number(opts.duration)
    : 5166
  const cameraId = String(opts.cameraId || 'cam-cam')

  const { fov, clamped } = focalToFov(cam.focal)
  if (clamped) warnings.push(`焦段 ${cam.focal}mm 的垂直 fov 越过 Topview 的 12–120 区间，已夹到 ${fov}`)

  const dist = framingDistance(cam.shotSize, fov)
  const camY = HEIGHTS[cam.height]

  // 主体朝向向量（Topview：rotation.y=180 → 面向 -Z）
  const fwd = [Math.sin(deg2rad(yaw)), 0, Math.cos(deg2rad(yaw))]
  // 从主体沿"相机所在侧"后退 dist：back = 看到背（相机在主体背后）
  const sign = side === 'front' ? 1 : -1
  const pos = [
    Number((subject[0] + sign * fwd[0] * dist).toFixed(3)),
    Number(camY.toFixed(3)),
    Number((subject[2] + sign * fwd[2] * dist).toFixed(3)),
  ]
  // 机位越高，越往主体脚下瞄；eye 及以下瞄眼睛
  const aimY = cam.height === 'overhead' ? subject[1] : Number((subject[1] + 1.5).toFixed(2))
  const target = [Number(subject[0].toFixed(3)), aimY, Number(subject[2].toFixed(3))]

  const preset = MOTION_MAP[cam.motion]
  const isStatic = cam.motion === 'Static' || cam.ending === 'hold'
  if (preset === null) {
    warnings.push(`运动 ${cam.motion} 在 Topview 没有对应预设；降级为 static_shot，请用 dutch 角度或关键帧手动补`)
  }

  // 收尾 → 运动占镜头时长的比例（settle 提前收住，continue/moving 走满）
  const ratio = cam.ending === 'settle' ? 0.7 : cam.ending === 'hold' ? 0 : 1
  const totalFrames = Math.max(2, Math.round((duration / 1000) * 24))
  const motionFrames = Math.max(2, Math.round(totalFrames * ratio))

  const motion = {
    cameraNodeId: cameraId,
    presetId: isStatic ? 'static_shot' : (preset || 'static_shot'),
    frameStart: 0,
    frameEnd: isStatic ? 0 : motionFrames,
    config: {
      durationMs: isStatic ? 0 : Math.round(duration * ratio),
      strength: 0.55,
      distance: isStatic ? 0 : AMPLITUDES[cam.amplitude],
      easing: cam.speed === 'fast' ? 'ease-out' : 'ease-in-out',
    },
  }
  if (isStatic && cam.motion !== 'Static') {
    warnings.push(`收尾为 hold，按静态处理（原运动 ${cam.motion} 被忽略）`)
  }

  const camera = {
    nodeId: cameraId,
    name: opts.cameraName || `${cam.shotSize} ${cam.focal}mm ${cam.height}`,
    presetId: 'front-medium',
    view: { mode: 'world', position: toVec(pos), target: toVec(target) },
    fov,
  }

  return {
    camera,
    motion,
    derived: {
      fov,
      distanceToSubject: Number(dist.toFixed(3)),
      cameraHeight: camY,
      side,
      totalFrames,
      motionFrames,
      amplitudeMeters: AMPLITUDES[cam.amplitude],
      note: '这是起始值，必须用 inspect views 复核构图（Topview 官方：预设只是起点）',
    },
    warnings,
  }
}

const toVec = (a) => ({ x: a[0], y: a[1], z: a[2] })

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
