/**
 * lib/cam.js — CAM 行 ↔ Topview 3D 场景参数（纯函数，无 I/O）
 *
 * `camera-direction` skill 输出一行受控 token：
 *   CAM: 景别·焦段·机位高度·运动·幅度·速度·收尾 | why: …
 *
 * Static 机位可以省参数（静止镜头没有幅度/速度可言，硬凑会写错）：
 *   CAM: 景别·焦段·机位高度·Static·收尾          → 5 token，补 amplitude=small / speed=slow
 *   CAM: 景别·焦段·机位高度·Static·幅度·收尾      → 6 token，补 speed=slow
 *   CAM: 景别·焦段·机位高度·Static·速度·收尾      → 6 token，补 amplitude=small
 * 补出来的档位记在 `implicit`（调用方要区分「用户写的」与「默认值」时用它）。
 * 6 token 判定顺序：先查幅度表（AMPLITUDES）再查速度表（SPEEDS）。注意两表在 `mid`
 * 上是**重叠**的（small/mid/large vs slow/mid/fast），所以 `Static·mid·收尾` 一律按
 * 幅度理解为 amplitude=mid / speed=slow——文档里「两表不相交」的说法不成立，这里按
 * 上面的先后顺序定死，不随实现漂移（Static 镜头 distance=0，两种解读对渲染都无影响）。
 * 只有 Static 享受这个容忍；非 Static 的 5/6 token 直接报错，避免漏写幅度/速度。
 *
 * 本模块把它翻成 Topview CLI 能吃的两样东西：
 *   camera —— `node batch` 的 add_camera / update 变更
 *   motion —— `director-cli bake` 的 {cameraNodeId, presetId, frameStart, config}
 *
 * 设计约束（别踩）：
 *   - Topview 的 `fov` 是**垂直**视场角（12–120），不是焦段；按全画幅 24mm 感光高换算。
 *   - `bake` 的 `distance` 是**相对倍率不是米**，所以幅度→米，再由调用方决定倍率。
 *   - 有些 CAM 运动在 Topview 没有对应预设（滚转），必须**诚实降级 + warning**，不硬凑。
 */

// ---------------------------------------------------------------------------
// 受控词表（与 camera-direction §5.1 / §6 逐字一致）
// ---------------------------------------------------------------------------
export const SHOT_SIZES = ['ECU', 'CU', 'MCU', 'MS', 'MWS', 'WS', 'EWS']
export const FOCALS = [14, 24, 35, 50, 85, 135]
export const HEIGHTS = { low: 0.40, eye: 1.60, high: 2.60, overhead: 4.00 }
export const AMPLITUDES = { small: 0.6, mid: 1.4, large: 2.8 }
export const SPEEDS = ['slow', 'mid', 'fast']
export const ENDINGS = ['settle', 'hold', 'continue', 'moving']

/** 运动 token → Topview 内置运镜预设 id。null = 没有对应预设（诚实降级）。 */
export const MOTION_MAP = {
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
  RollCW: null,
  RollCCW: null,
}

/** 各景别下主体应占的画面高度（米），按 1.7 m 成人标定。 */
export const FRAMED_HEIGHT = { ECU: 0.30, CU: 0.60, MCU: 1.00, MS: 1.30, MWS: 1.55, WS: 2.20, EWS: 4.50 }

export const FOV_MIN = 12
export const FOV_MAX = 120
/** 全画幅 35mm 的垂直感光高 24mm —— Topview 的 fov 是垂直视场角。 */
export const FULLFRAME_HEIGHT_MM = 24

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const rad2deg = (r) => (r * 180) / Math.PI
const deg2rad = (d) => (d * Math.PI) / 180
const toVec = (a) => ({ x: a[0], y: a[1], z: a[2] })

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

/** 报错里固定给出的两条示例：完整 7 token 与 Static 5 token。 */
const CAM_EXAMPLE_FULL = 'CAM: WS·35mm·eye·PushIn·mid·slow·settle'
const CAM_EXAMPLE_STATIC = 'CAM: WS·35mm·eye·Static·hold'

function camTokenCountError(head, count) {
  return new Error(
    `CAM 需要 7 个 token（景别·焦段·高度·运动·幅度·速度·收尾），实际 ${count}：${head.trim()}\n` +
    `  只有 Static 机位可以省幅度/速度（5 或 6 token）。示例：\n` +
    `    ${CAM_EXAMPLE_FULL}\n` +
    `    ${CAM_EXAMPLE_STATIC}`,
  )
}

/**
 * 解析一行 CAM（容忍 "CAM:" 前缀与 "| why:" 尾巴）。
 * 返回 { shotSize, focal, height, dutch, motion, amplitude, speed, ending, why, implicit }；非法输入抛错。
 * `implicit` 列出被补出来的档位（目前只有 Static 的 5/6 token 形式会非空）。
 */
export function parseCam(line) {
  const text = String(line == null ? '' : line).replace(/^\s*CAM\s*[:：]\s*/i, '')
  const [head, ...rest] = text.split('|')
  const why = rest.join('|').replace(/^\s*why\s*[:：]\s*/i, '').trim()
  const tokens = head.split('·').map((t) => t.trim()).filter(Boolean)

  let shotSize, focalTok, heightTok, motion, amplitude, speed, ending
  const implicit = []

  if (tokens.length >= 7) {
    // 完整形式：行为与旧版逐字一致（多余的尾巴 token 仍按旧行为忽略）
    ;[shotSize, focalTok, heightTok, motion, amplitude, speed, ending] = tokens
  } else if (tokens.length === 5 || tokens.length === 6) {
    // 容忍形式：只有 Static 能用。先看运动 token，非 Static 直接按数量报错。
    if (tokens[3] !== 'Static') throw camTokenCountError(head, tokens.length)
    ;[shotSize, focalTok, heightTok, motion] = tokens
    if (tokens.length === 5) {
      // 景别·焦段·高度·Static·收尾
      amplitude = 'small'
      speed = 'slow'
      ending = tokens[4]
      implicit.push('amplitude', 'speed')
    } else {
      // 景别·焦段·高度·Static·(幅度|速度)·收尾
      // 判定顺序固定：先幅度表再速度表（`mid` 在两表都有，按幅度理解）
      const fifth = tokens[4]
      ending = tokens[5]
      if (Object.hasOwn(AMPLITUDES, fifth)) {
        amplitude = fifth
        speed = 'slow'
        implicit.push('speed')
      } else if (SPEEDS.includes(fifth)) {
        speed = fifth
        amplitude = 'small'
        implicit.push('amplitude')
      } else {
        throw new Error(
          `Static 的第 5 个 token 只能是幅度（${Object.keys(AMPLITUDES).join('/')}）或速度（${SPEEDS.join('/')}），实际 ${fifth}：${head.trim()}\n` +
          `  示例：${CAM_EXAMPLE_STATIC}（5 token）或 CAM: WS·35mm·eye·Static·mid·hold（6 token）`,
        )
      }
    }
  } else {
    throw camTokenCountError(head, tokens.length)
  }

  if (!SHOT_SIZES.includes(shotSize)) throw new Error(`未知景别 ${shotSize}（允许 ${SHOT_SIZES.join('/')}）`)

  const fm = focalTok.match(/^(\d+)\s*mm$/i)
  if (!fm) throw new Error(`焦段要写成 "50mm"，实际 ${focalTok}`)
  const focal = Number(fm[1])
  if (!FOCALS.includes(focal)) throw new Error(`焦段 ${focal}mm 不在受控表（${FOCALS.join('/')}）`)

  const hm = heightTok.match(/^(low|eye|high|overhead)(?:\+?dutch(-?\d+(?:\.\d+)?)°?)?$/i)
  if (!hm) throw new Error(`机位高度要写成 low/eye/high/overhead（可带 dutch3°），实际 ${heightTok}`)
  const height = hm[1].toLowerCase()
  const dutch = hm[2] === undefined ? null : Number(hm[2])

  if (!Object.hasOwn(MOTION_MAP, motion)) throw new Error(`未知运动 ${motion}（允许 ${Object.keys(MOTION_MAP).join('/')}）`)
  if (!Object.hasOwn(AMPLITUDES, amplitude)) throw new Error(`未知幅度 ${amplitude}（允许 small/mid/large）`)
  if (!SPEEDS.includes(speed)) throw new Error(`未知速度 ${speed}（允许 ${SPEEDS.join('/')}）`)
  if (!ENDINGS.includes(ending)) throw new Error(`未知收尾 ${ending}（允许 ${ENDINGS.join('/')}）`)

  return { shotSize, focal, height, dutch, motion, amplitude, speed, ending, why, implicit }
}

/**
 * CAM → Topview 参数。
 * @param {object} cam   parseCam 的结果
 * @param {object} opts  { subject:[x,y,z], side:'back'|'front', yaw, duration(ms), cameraId, cameraName, motionStrength }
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
  // 从主体沿「相机所在侧」后退 dist：back = 看到背（相机在主体背后）
  // azimuth：绕主体再偏转多少度（+ 顺时针看俯视图）。正反打 / 过肩镜必须给非零值，
  // 否则相机与被摄者、对话双方落在同一条轴线上，拍出来是正后背或正脸。
  const azimuth = Number.isFinite(Number(opts.azimuth)) ? Number(opts.azimuth) : 0
  const sign = side === 'front' ? 1 : -1
  const baseAngle = Math.atan2(sign * fwd[0], sign * fwd[2])
  // Topview 的相机朝向由渲染器按 lookAt 反算（y = atan2(-Δx, -Δz)），本文件只负责**摆位置**。
  // azimuth 是「绕主体偏转多少度」，正负号在一次取反/还原后为基准——
  // 现场核对口径：偏 90° 时相机应落在该被摄者的**正面**一侧（屏幕里能看到脸）。
  const rot = baseAngle + deg2rad(azimuth)
  const pos = [
    Number((subject[0] + Math.sin(rot) * dist).toFixed(3)),
    Number(camY.toFixed(3)),
    Number((subject[2] + Math.cos(rot) * dist).toFixed(3)),
  ]
  // 机位越高，越往主体脚下瞄；eye 及以下瞄眼睛
  // aimOffset：主体脚底 → 眼睛的垂直偏移。站立成人 1.5m（默认，向后兼容）；
  // 坐姿角色约 0.95–1.05m，否则相机仰角会把画面全拍到天花板上。
  const aimOffset = Number.isFinite(Number(opts.aimOffset)) && Number(opts.aimOffset) > 0
    ? Number(opts.aimOffset)
    : 1.5
  const aimY = cam.height === 'overhead' ? subject[1] : Number((subject[1] + aimOffset).toFixed(2))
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
      strength: Number.isFinite(Number(opts.motionStrength)) ? Number(opts.motionStrength) : 0.55,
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

/**
 * 把 bake 出来的相机运动曲线「重定向」成精确的水平位移（米），高度不变。
 *
 * 为什么需要：Topview `bake` 的 `config.distance` 是**相对倍率不是米**
 * （实测 ×3.9 左右，且随预设/场景变化），而且相机会沿 --look 向量移动，
 * 于是「推 1.4m」可能变成「推 5.3m 并下沉 1.8m」——直接撞进主体。
 *
 * 这里保留烘焙出来的时间轴与缓动（关键帧 time 不变），只重写 position 的端点：
 * 起点不动，终点 = 起点朝主体方向前进 meters 米（水平），y 保持起点值。
 * lookAt 默认保持不变（dolly 时视线仍锁在主体上）。
 */
export function retargetCameraMotion(clip, { subject = [0, 0, 0], meters = 0.6, keepY = true, keepLookAt = true, settleRatio = 1, totalMs = null, cameraNodeId = null } = {}) {
  const warnings = []
  const motion = clip?.motion
  if (!motion || !Array.isArray(motion.curves)) throw new Error('retargetCameraMotion: clip.motion.curves 缺失')
  const posCurve = (axis) => motion.curves.find((c) => c.group === 'position' && c.arrayIndex === axis)
  const [cx, cy, cz] = [posCurve(0), posCurve(1), posCurve(2)]
  if (!cx || !cy || !cz) throw new Error('retargetCameraMotion: 缺少 position 曲线')
  const first = (c) => c.keyframes[0]
  const last = (c) => c.keyframes[c.keyframes.length - 1]

  const start = [Number(first(cx).value), Number(first(cy).value), Number(first(cz).value)]
  const subj = [Number(subject[0]) || 0, Number(subject[1]) || 0, Number(subject[2]) || 0]
  // 水平方向：主体 → 相机起点
  let dx = start[0] - subj[0]
  let dz = start[2] - subj[2]
  const len = Math.hypot(dx, dz)
  if (len < 1e-6) {
    warnings.push('相机与主体水平重合，无法确定推镜方向；保持原曲线')
    return { clip, warnings }
  }
  dx /= len; dz /= len
  // 安全上限：不能推到主体身上（留 0.35m）
  const maxPush = Math.max(0, len - 0.35)
  const push = Math.min(Math.max(0, Number(meters) || 0), maxPush)
  if (push < (Number(meters) || 0) - 1e-6) {
    warnings.push(`推镜幅度 ${meters}m 超过「到主体距离 ${len.toFixed(2)}m − 0.35m」，已夹到 ${push.toFixed(2)}m（否则相机会穿进主体）`)
  }

  // 推镜 = 朝主体移动：方向是「起点 − 主体」，所以要减去这个方向
  // 先把 bake 原始的终点记下来（重写后就取不到了）
  const originalEnd = [Number(last(cx).value), Number(last(cy).value), Number(last(cz).value)]
  const originalHorizontal = Math.hypot(originalEnd[0] - start[0], originalEnd[2] - start[2])

  const endX = start[0] - dx * push
  const endZ = start[2] - dz * push
  const endY = keepY ? start[1] : Number(last(cy).value)

  last(cx).value = Number(endX.toFixed(4))
  last(cz).value = Number(endZ.toFixed(4))
  if (keepY) last(cy).value = Number(start[1].toFixed(4))
  // 收尾：settle 不能靠提前结束 clip —— Topview 的 clip 一旦在 frameEnd 结束，
  // 相机就**弹回基础位姿**（实测 3.6s 后画面瞬回起点）。所以 clip 必须覆盖全镜，
  // 改为把运动在 settleRatio × 全时长 处收住（末关键帧前移 + 补一个同值关键帧到结尾）。
  const T = Number(totalMs) > 0 ? Number(totalMs) : Number(last(cx).time) || 0
  const ratio = Math.min(1, Math.max(0.1, Number(settleRatio) || 1))
  let settleApplied = false
  if (ratio < 1 && T > 0) {
    for (const c of motion.curves) {
      const ks = c.keyframes
      if (!Array.isArray(ks) || ks.length < 2) continue
      const lastK = ks[ks.length - 1]
      const holdValue = lastK.value
      lastK.time = Math.round(T * ratio)
      ks.push({ ...lastK, id: String(lastK.id || 'k') + ':hold', time: Math.round(T), value: holdValue })
      settleApplied = true
    }
    // clip 覆盖全镜，避免结束后弹回
    clip.frameStart = 0
    clip.frameEnd = Math.max(2, Math.round((T / 1000) * 24))
    clip.trimStartMs = 0
    clip.trimEndMs = Math.round(T)
    if (clip.playback) clip.playback.baseDurationFrames = Math.max(2, Math.round((T / 1000) * 24))
    if (clip.motion?.metadata) clip.motion.metadata.durationMs = Math.round(T)
  }

  const moved = {
    startPosition: start.map((v) => Number(v.toFixed(3))),
    endPosition: [Number(endX.toFixed(3)), Number(endY.toFixed(3)), Number(endZ.toFixed(3))],
    meters: Number(push.toFixed(3)),
    // 记录重定向前的水平位移，便于对照 bake 原始的倍率语义
    originalHorizontalMeters: Number(originalHorizontal.toFixed(3)),
    settleRatio: ratio,
    settleApplied,
    clipFrames: [Number(clip.frameStart), Number(clip.frameEnd)],
  }
  if (keepLookAt) {
    // lookAt 不变 = 视线仍指向主体
  }
  // clip 必须带上相机绑定，否则 document apply 后 cameraNodeId=null，
  // 渲染器不会把这段运镜挂到任何相机上（表现为：镜头里相机纹丝不动或画面全空）。
  // bake 出来的 clip 通常已有该字段；重定向只是原地改关键帧，所以这里只补缺不覆盖。
  if (!clip.cameraNodeId && cameraNodeId) clip.cameraNodeId = String(cameraNodeId)
  return { clip, warnings, moved }
}
