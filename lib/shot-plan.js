/**
 * lib/shot-plan.js — 镜头表 → DSL cameras[]（纯函数，无 I/O）
 *
 * 输入：
 *   - 镜头表 markdown（七列，表头 `space:` 词典 + `space-checkpoints`）
 *   - 场景锚点（来自 `compileSceneDsl().anchors`：wall / opening / prop）
 *   - 可选别名表 `{ "window": "open:N:0", "stove": "prop:stove" }`
 *
 * 输出：
 *   - DSL 格式的 cameras[]（id / from / lookAt / fov / name）
 *   - 每镜的推导报告（锚点来源、方位来源、距离、fov、告警）
 *
 * 设计立场：
 *   - 只做「镜头表 → 静态取景相机」。镜内运动记录在报告里；`--with-motion` 才额外生成 end 机位。
 *   - 景别不是标签，是**距离**：size → 假定主体高度 × 画面占比 → 距离（由 fov 反解）。
 *   - 方位不从文字里猜：`from:N|S|E|W`（编译器扩展 token）优先；否则「从房间中心看向锚点」。
 *   - 所有降级都进 warnings，不静默。
 */

const SIZE = {
  ECU: { subjectH: 0.16, fill: 0.95 },
  CU: { subjectH: 0.38, fill: 0.80 },
  MCU: { subjectH: 0.62, fill: 0.62 },
  MS: { subjectH: 1.15, fill: 0.50 },
  MWS: { subjectH: 1.75, fill: 0.38 },
  WS: { subjectH: 2.60, fill: 0.30 },
  EWS: { subjectH: 5.00, fill: 0.20 },
}
const DEFAULT_VFOV = { ECU: 14, CU: 20, MCU: 27, MS: 33, MWS: 37, WS: 40, EWS: 50 }
const HEIGHT = { low: 1.0, eye: 1.5, high: 2.2, overhead: 2.9 }
const MOVES = new Set([
  'Static', 'PushIn', 'PullOut', 'ZoomIn', 'ZoomOut', 'PanL', 'PanR', 'TruckL', 'TruckR',
  'TiltUp', 'TiltDown', 'PedestalUp', 'PedestalDown', 'Arc', 'Tracking', 'ShakeSlight', 'ShakeStrong',
  'POV', 'RollCW', 'RollCCW',
])
const AMPS = new Set(['small', 'mid', 'large'])
const SPEEDS = new Set(['slow', 'mid', 'fast'])
const SETTLES = new Set(['settle', 'hold', 'continue', 'moving'])
const WIDE = new Set(['WS', 'MWS', 'EWS'])
const AMP_FACTOR = { small: 0.15, mid: 0.3, large: 0.5 }

const r3 = (v) => Math.round(Number(v) * 1000) / 1000
const rad = (d) => (Number(d) * Math.PI) / 180
const deg = (r) => (Number(r) * 180) / Math.PI
const norm = (s) => String(s || '').toLowerCase().replace(/[\s_\-·・:：（）()]/g, '')

export function lensToVfovDeg(lens) {
  const f = Number(lens)
  if (!Number.isFinite(f) || f <= 0) return 40
  return deg(2 * Math.atan(12 / f))
}

// ---------------------------------------------------------------- 解析：space 词典

export function parseSpaceLine(text) {
  const line = /^\s*space\s*[:：]\s*(.+)$/m.exec(String(text || ''))?.[1] || ''
  const out = { scene: '', zones: {}, landmarks: [], axis: null, raw: line }
  if (!line) return out
  for (const seg of line.split(/[|｜]/)) {
    const m = /^\s*([^=：:]+?)\s*[=：:]\s*(.+?)\s*$/.exec(seg)
    if (!m) continue
    const key = m[1].trim(), val = m[2].trim()
    if (key === '场景') out.scene = val
    else if (key === '区') {
      for (const z of val.split(/[\/／]/)) {
        const zm = /^\s*([A-Za-z0-9_\-]+)\s*(?:[（(]([^）)]*)[）)])?/.exec(z)
        if (!zm) continue
        const elev = /([+-]\d+(?:\.\d+)?)\s*m/.exec(zm[2] || '')
        out.zones[zm[1]] = { desc: (zm[2] || '').trim(), elev: elev ? Number(elev[1]) : null }
      }
    } else if (key === '地标') {
      for (const lm of val.split(/[\/／]/)) {
        const lm2 = /^\s*([^\s（(：:]+)\s*(?:[（(]([^）)]*)[）)])?/.exec(lm)
        if (!lm2) continue
        out.landmarks.push({ name: lm2[1], desc: (lm2[2] || '').trim() })
      }
    } else if (key === '轴') {
      const am = /从\s*([^\s，,]+)\s*朝\s*([^\s，,]+)/.exec(val)
      out.axis = am ? { from: am[1], to: am[2], raw: val } : { from: '', to: '', raw: val }
    }
  }
  return out
}

export function parseCheckpoints(text) {
  const line = /^\s*space-checkpoints\s*[:：]\s*(.+)$/m.exec(String(text || ''))?.[1] || ''
  if (!line) return []
  return line.split(/[,，]/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = /^(S\d+)\s*(?:[（(]([^）)]*)[）)])?/.exec(s)
    return m ? { id: m[1], note: (m[2] || '').trim() } : { id: s, note: '' }
  })
}

// ---------------------------------------------------------------- 解析：七列镜头表

function splitRow(line) {
  const cells = []
  let cur = ''
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\\' && line[i + 1] === '|') { cur += '|'; i++; continue }
    if (ch === '|') { cells.push(cur); cur = ''; continue }
    cur += ch
  }
  cells.push(cur)
  if (cells.length && cells[0].trim() === '') cells.shift()
  if (cells.length && cells[cells.length - 1].trim() === '') cells.pop()
  return cells.map((c) => c.trim())
}

function pickColumn(header, keys) {
  for (let i = 0; i < header.length; i++) if (keys.some((k) => header[i].includes(k))) return i
  return -1
}

export function parseShotTable(markdown) {
  const text = String(markdown || '')
  const plan = { space: parseSpaceLine(text), checkpoints: parseCheckpoints(text), shots: [] }
  const lines = text.split(/\r?\n/)
  const headerIdx = lines.findIndex((l) => l.includes('|') && /镜头编号/.test(l))
  if (headerIdx < 0) return { ...plan, error: '找不到七列镜头表表头（需要含「镜头编号」的 | 分隔行）' }
  const header = splitRow(lines[headerIdx])
  const cols = {
    id: pickColumn(header, ['镜头编号']),
    continuity: pickColumn(header, ['连续性衔接']),
    chain: pickColumn(header, ['续接']),
    refs: pickColumn(header, ['参考锚点']),
    hook: pickColumn(header, ['Hook']),
    desc: pickColumn(header, ['镜头描述']),
    audio: pickColumn(header, ['音频']),
  }
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim().startsWith('|')) break
    if (/^\s*\|?[\s:|-]+\|?\s*$/.test(line)) continue
    const cells = splitRow(line)
    const idCell = cells[cols.id] ?? ''
    const m = /^(S\d+)\s*(?:\/\s*([\d.]+)\s*s?)?/.exec(idCell)
    if (!m) continue
    const raw = line
    const cam = parseCamLine(raw)
    const refsCell = cells[cols.refs] ?? ''
    plan.shots.push({
      id: m[1],
      duration: m[2] ? Number(m[2]) : null,
      continuity: cells[cols.continuity] ?? '',
      chain: cells[cols.chain] ?? '',
      landmarksRaw: extractLandmarks(refsCell),
      subjectRaw: extractSubject(refsCell),
      hasSubject: hasSubject(refsCell),
      refsRaw: refsCell,
      hook: cells[cols.hook] ?? '',
      desc: cells[cols.desc] ?? '',
      audio: cells[cols.audio] ?? '',
      beat: /剧本依据\s*[:：]\s*((?:B\d+[\s,，、]*)+)/.exec(raw)?.[1]?.trim() || '',
      cam,
    })
  }
  if (!plan.shots.length) plan.error = '表头之后没有解析到任何 Sxx 行'
  return plan
}

function extractLandmarks(refsCell) {
  const m = /固定地标\s*[:：]\s*([\s\S]*?)(?=\s*(?:人物位置|退场人物状态|光位基线|绑定|背景人物)\s*[:：]|$)/.exec(refsCell || '')
  const raw = (m?.[1] || '').trim()
  if (!raw) return []
  return raw.split(/[；;、]/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const n = /^([A-Za-z0-9_\-:.]+)/.exec(s)
    return n ? n[1] : s.split(/\s/)[0]
  }).filter(Boolean)
}

function extractSubject(refsCell) {
  const m = /人物位置[^:：]*[:：]\s*([\s\S]*?)(?=\s*(?:退场人物状态|光位基线|绑定|背景人物)\s*[:：]|$)/.exec(refsCell || '')
  return (m?.[1] || '').trim()
}

function hasSubject(refsCell) {
  const t = extractSubject(refsCell)
  if (!t) return false
  const stripped = t.replace(/[—\-\s]/g, '')
  return stripped.length > 0 && !/^(无|none|na|n\/a)$/i.test(stripped)
}

export function parseCamLine(raw) {
  const m = /CAM\s*[:：]\s*([^\n]+)/.exec(raw || '')
  if (!m) return null
  let body = m[1]
  let why = ''
  const w = /[|｜]\s*why\s*[:：]\s*(.*)$/.exec(body)
  if (w) { why = w[1].trim(); body = body.slice(0, w.index) }
  const tokens = body.split(/[·・•]/).map((s) => s.trim()).filter(Boolean)
  const cam = { size: '', lens: null, height: '', dutch: null, move: '', amp: '', speed: '', settle: '', from: '', az: null, why, tokens, unknown: [] }
  for (const t of tokens) {
    const low = t.toLowerCase()
    if (SIZE[t]) cam.size = t
    else if (/^(\d+(?:\.\d+)?)\s*mm$/i.test(t)) cam.lens = Number(/(\d+(?:\.\d+)?)/.exec(t)[1])
    else if (HEIGHT[low]) cam.height = low
    else if (/^dutch\s*(-?\d+)\s*°?$/i.test(t)) cam.dutch = Number(/dutch\s*(-?\d+)/i.exec(t)[1])
    else if (t.includes('+') && t.split('+').every((x) => MOVES.has(x.trim()))) {
      cam.move = cam.move ? `${cam.move}+${t}` : t
      cam.multiMove = true
    } else if (MOVES.has(t)) cam.move = cam.move ? `${cam.move}+${t}` : t
    else if (AMPS.has(low)) cam.amp = low
    else if (SPEEDS.has(low)) cam.speed = low
    else if (SETTLES.has(low)) cam.settle = low
    else if (/^from\s*[:：]?\s*([NSEW])$/i.test(t)) cam.from = /([NSEW])/i.exec(t)[1].toUpperCase()
    else if (/^az\s*[:：]?\s*(-?\d+(?:\.\d+)?)$/i.test(t)) cam.az = Number(/az\s*[:：]?\s*(-?\d+(?:\.\d+)?)/i.exec(t)[1])
    else cam.unknown.push(t)
  }
  return cam
}

// ---------------------------------------------------------------- 编译：镜头 → 相机

// `from:X` 的语义：相机**站在 X 侧**，朝锚点看 → 视线方向是它的反方向。
function viewDirFromToken(from) {
  if (!from) return null
  if (from === 'N') return { x: 0, z: 1 }
  if (from === 'S') return { x: 0, z: -1 }
  if (from === 'E') return { x: -1, z: 0 }
  return { x: 1, z: 0 }
}

function normalize2(x, z) {
  const L = Math.hypot(x, z)
  if (!(L > 1e-6)) return null
  return { x: x / L, z: z / L }
}

export function compileShotCameras(plan, anchors, opts = {}) {
  const errors = []
  const warnings = []
  const report = []
  const cameras = []
  const standins = []
  const room = opts.room || deriveRoom(anchors)
  if (!room) return { ok: false, errors: [{ path: '', message: '无法从锚点推导房间尺寸：请传 opts.room 或先编译 DSL' }], warnings, cameras, report, plan }

  const byId = new Map()
  const byShort = new Map()
  for (const a of anchors || []) {
    byId.set(a.id, a)
    byShort.set(norm(a.id), a)
    const short = String(a.id).split(':').slice(1).join(':')
    if (short && !byShort.has(norm(short))) byShort.set(norm(short), a)
  }
  const alias = new Map()
  for (const [k, v] of Object.entries(opts.anchors || {})) alias.set(norm(k), v)

  const OPENING_WORDS = { window: 'window', windows: 'window', 窗: 'window', 窗户: 'window', door: 'door', doors: 'door', 门: 'door' }
  const WALL_WORDS = {
    n: 'N', north: 'N', 北: 'N', 北墙: 'N', s: 'S', south: 'S', 南: 'S', 南墙: 'S',
    e: 'E', east: 'E', 东: 'E', 东墙: 'E', w: 'W', west: 'W', 西: 'W', 西墙: 'W',
  }
  const resolveAnchor = (names) => {
    for (const name of names || []) {
      const target = alias.get(norm(name)) || name
      const hit = byId.get(target) || byShort.get(norm(target))
      if (hit) return { anchor: hit, source: `landmark:${name}` }
      // 语义回退 1：window/door → 唯一的同类开口
      const low = norm(name)
      const kind = OPENING_WORDS[low] || (low.includes('window') ? 'window' : low.includes('door') ? 'door' : '')
      if (kind) {
        const list = (anchors || []).filter((a) => a.kind === 'opening' && a.openingKind === kind)
        if (list.length === 1) return { anchor: list[0], source: `opening-kind:${kind}` }
      }
      // 语义回退 2：北/南/东/西墙
      if (WALL_WORDS[low]) {
        const a = byId.get(`wall:${WALL_WORDS[low]}`)
        if (a) return { anchor: a, source: `wall-name:${WALL_WORDS[low]}` }
      }
    }
    return null
  }

  // 供碰撞检测用的实心件（prop 锚点之外的 prop）
  const solids = (anchors || []).filter((a) => a.kind === 'prop')
  // 只在三维体积内算碰撞：相机在桌面上方 1.5m 时，桌面（高 0.78）不是障碍
  const insideSolid = (x, y, z, pad = 0.15, skipId = '') => {
    for (const a of solids) {
      if (a.id === skipId) continue
      if (!Number.isFinite(y)) continue
      const halfY = a.size.h / 2 + pad
      if (Math.abs(y - a.center.y) > halfY) continue
      const half = { w: a.size.w / 2 + pad, d: a.size.d / 2 + pad }
      if (Math.abs(x - a.center.x) <= half.w && Math.abs(z - a.center.z) <= half.d) return a
    }
    return null
  }

  const half = { w: room.w / 2 - 0.25, d: room.d / 2 - 0.25 }
  let prev = null
  for (const shot of plan.shots || []) {
    const shotWarnings = []
    const cam = shot.cam || {}
    const size = SIZE[cam.size] ? cam.size : 'MS'
    if (!SIZE[cam.size]) shotWarnings.push(`CAM 缺景别（或非法）→ 按 MS 处理`)
    if (cam.multiMove || (cam.move && cam.move.includes('+'))) errors.push({ path: shot.id, message: `一镜只允许一个运动（CAM 里出现 "${cam.move}"）` })
    if (cam.unknown.length) shotWarnings.push(`未识别的 CAM token：${cam.unknown.join(', ')}（已忽略）`)
    if (Number.isFinite(cam.dutch) && cam.dutch !== 0) shotWarnings.push(`dutch ${cam.dutch}° 未落地：Topview 的 world view 不支持 roll`)
    if (cam.why && !/\bB\d+/i.test(cam.why)) shotWarnings.push('CAM why 里没有 beat 编号（E3）')

    const resolved = resolveAnchor(shot.landmarksRaw)
    let anchor, anchorSource
    if (resolved) { anchor = resolved.anchor; anchorSource = resolved.source }
    else {
      anchor = {
        id: 'room:center', kind: 'room',
        center: { x: 0, y: Math.min(1.5, room.h / 2), z: 0 },
        size: { w: room.w, h: room.h, d: room.d },
      }
      anchorSource = 'fallback:room-center'
      shotWarnings.push(`固定地标 ${JSON.stringify(shot.landmarksRaw)} 没有匹配到锚点（检查别名表）→ 退回房间中心`)
    }

    // 景别是给「主体」的，锚点往往是「地标」：镜头表有人物位置时，把人放到地标前
    const CLOSE = new Set(['MCU', 'CU', 'ECU', 'MS'])
    let frameCenter = { x: anchor.center.x, z: anchor.center.z }
    let subjectAssumed = false
    if (shot.hasSubject && CLOSE.has(size)) {
      const toRoom = normalize2(0 - anchor.center.x, 0 - anchor.center.z) || { x: 0, z: 1 }
      const off = Number.isFinite(opts.subjectOffset) ? Number(opts.subjectOffset) : 0.8
      frameCenter = { x: anchor.center.x + toRoom.x * off, z: anchor.center.z + toRoom.z * off }
      subjectAssumed = true
      shotWarnings.push(`按「地标前 ${off}m 有人」取景（计划里给了人物位置，但 3D 里没有演员坐标）`)
      if (opts.standins !== false) {
        standins.push({
          id: `subj-${shot.id}`,
          shotId: shot.id,
          center: { x: r3(frameCenter.x), y: 0.85, z: r3(frameCenter.z) },
          size: { w: 0.44, h: 1.7, d: 0.44 },
        })
      }
    }

    const vfov = cam.lens ? lensToVfovDeg(cam.lens) : DEFAULT_VFOV[size]
    const hfov = deg(2 * Math.atan(Math.tan(rad(vfov / 2)) * (opts.aspect || 16 / 9)))
    const { subjectH, fill } = SIZE[size]

    // 方位：显式 from/az > 从房间中心看向锚点 > 默认朝北
    let vd = viewDirFromToken(cam.from)
    let azimuthSource = cam.from ? `token:from=${cam.from}` : ''
    if (!vd && Number.isFinite(cam.az)) {
      vd = { x: Math.sin(rad(cam.az)), z: -Math.cos(rad(cam.az)) }
      azimuthSource = `token:az=${cam.az}`
    }
    if (!vd) {
      const toRoom = normalize2(0 - anchor.center.x, 0 - anchor.center.z)
      if (toRoom) { vd = { x: -toRoom.x, z: -toRoom.z }; azimuthSource = 'derived:look-at-anchor' }
      else { vd = { x: 0, z: -1 }; azimuthSource = 'default:north'; shotWarnings.push('锚点在房间中心，方位退回「朝北」') }
    }

    // 距离：广角全景按「装下房间」算；其余按「主体高度 × 画面占比」反解
    let distance
    if (WIDE.has(size) && (anchor.kind === 'wall' || anchor.kind === 'opening' || anchor.kind === 'room')) {
      distance = (0.9 * (Math.max(room.w, room.d) / 2)) / Math.tan(rad(hfov / 2))
    } else {
      distance = subjectH / (2 * Math.tan(rad(vfov / 2)) * fill)
    }
    const diag = Math.hypot(room.w, room.d)
    const rawDistance = distance
    distance = Math.min(Math.max(distance, 0.5), diag)
    if (Math.abs(distance - rawDistance) > 0.01) shotWarnings.push(`距离被房间夹取：${r3(rawDistance)}m → ${r3(distance)}m（景别可能达不到）`)

    const heightY = HEIGHT[cam.height] ?? HEIGHT.eye
    // vd 是「视线方向」（相机 → 目标）；相机站在锚点的反方向
    let px = frameCenter.x - vd.x * distance
    let pz = frameCenter.z - vd.z * distance
    const py = Math.min(Math.max(heightY, 0.4), Math.max(0.5, room.h - 0.12))
    // 拉回房间内
    const clampedX = Math.min(Math.max(px, -half.w), half.w)
    const clampedZ = Math.min(Math.max(pz, -half.d), half.d)
    if (clampedX !== px || clampedZ !== pz) shotWarnings.push('机位出房间，已拉回墙内 0.25m')
    px = clampedX; pz = clampedZ

    // 与家具/实心件相交：朝锚点方向前推（最多 6 次）
    let pushed = 0
    for (let i = 0; i < 6; i++) {
      const hit = insideSolid(px, py, pz, 0.15, anchor.id)
      if (!hit) break
      pushed++
      // 向后退（远离锚点），不要穿过家具
      px = Math.min(Math.max(px - vd.x * 0.35, -half.w), half.w)
      pz = Math.min(Math.max(pz - vd.z * 0.35, -half.d), half.d)
    }
    if (pushed) shotWarnings.push(`机位与实心件相交，已后退 ${pushed} 次`)

    // 目标点：墙/开口取 1.3；prop 取中心；room 取 1.2
    const effDistance = Math.hypot(frameCenter.x - px, frameCenter.z - pz)
    if (Math.abs(effDistance - distance) > 0.05) shotWarnings.push(`实际机位距离 ${r3(effDistance)}m（计划 ${r3(distance)}m，受房间/家具影响）`)
    const ty = subjectAssumed ? Math.min(1.5, Math.max(1.2, room.h - 1.5)) : anchor.kind === 'wall' || anchor.kind === 'opening' ? Math.min(1.3, room.h / 2) : anchor.kind === 'room' ? 1.2 : anchor.center.y
    const target = { x: r3(frameCenter.x), y: r3(ty), z: r3(frameCenter.z) }
    const camera = {
      shotId: shot.id,
      id: shot.id,
      nodeId: `cam-${shot.id}`,
      name: `${shot.id} · ${size}${cam.lens ? ` · ${cam.lens}mm` : ''}${cam.height ? ` · ${cam.height}` : ''}${cam.move ? ` · ${cam.move}` : ''}`,
      size,
      lens: cam.lens || null,
      height: cam.height || 'eye',
      vfov: r3(vfov),
      hfov: r3(hfov),
      move: cam.move || 'Static',
      amp: cam.amp || '',
      speed: cam.speed || '',
      settle: cam.settle || '',
      duration: shot.duration,
      anchor: anchor.id,
      anchorSource,
      subjectAssumed,
      azimuthSource,
      distance: r3(effDistance),
      position: { x: r3(px), y: r3(py), z: r3(pz) },
      target,
      warnings: shotWarnings,
    }
    cameras.push(camera)

    // 30° / 同景别同锚点检查
    if (prev && prev.anchor === camera.anchor && prev.size === camera.size && prev.azimuthSource === camera.azimuthSource) {
      const angles = new Set([prev.azimuthSource, camera.azimuthSource])
      if (angles.size === 1) warnings.push(`${prev.shotId} → ${shot.id}：同锚点、同景别、同方位，可能被判跳切（30° 规则）`)
    }
    prev = camera

    // 可选：运动 end 机位
    if (opts.withMotion && cam.move && cam.move !== 'Static') {
      const end = motionEndCamera(camera, anchor, cam, room, half)
      if (end) cameras.push(end)
      else shotWarnings.push(`运动 ${cam.move} 没有 end 机位规则（暂不支持）`)
    }

    report.push(camera)
  }

  // 检查点镜必须是全景
  for (const cp of plan.checkpoints || []) {
    const shot = report.find((r) => r.shotId === cp.id)
    if (!shot) { warnings.push(`space-checkpoints 里的 ${cp.id} 不在镜头表里`); continue }
    if (!WIDE.has(shot.size)) warnings.push(`检查点镜 ${cp.id} 是 ${shot.size}，应为 WS/MWS（要能看见完整空间 + 点名地标）`)
  }
  if (plan.space?.axis) warnings.push('space 的「轴」只作语义记录：DSL 相机用 from/az 或「看向锚点」定方位，不读轴')

  return { ok: errors.length === 0, errors, warnings, cameras, standins, report, plan, room }
}

function deriveRoom(anchors) {
  const N = (anchors || []).find((a) => a.id === 'wall:N')
  const E = (anchors || []).find((a) => a.id === 'wall:E')
  if (!N || !E) return null
  return { w: N.size.w, d: E.size.d, h: N.size.h }
}

function motionEndCamera(camera, anchor, cam, room, half) {
  const amp = AMP_FACTOR[cam.amp] ?? AMP_FACTOR.mid
  const d = camera.distance
  const dx = camera.target.x - camera.position.x
  const dz = camera.target.z - camera.position.z
  const len = Math.hypot(dx, dz) || 1
  const fwd = { x: dx / len, z: dz / len }
  const right = { x: -fwd.z, z: fwd.x }
  let pos = { ...camera.position }
  let target = { ...camera.target }
  const move = String(cam.move || '')
  if (move === 'PushIn') {
    const dd = d * (1 - amp)
    pos = { x: camera.target.x - fwd.x * dd, y: camera.position.y, z: camera.target.z - fwd.z * dd }
  } else if (move === 'PullOut') {
    const dd = d * (1 + amp)
    pos = { x: camera.target.x - fwd.x * dd, y: camera.position.y, z: camera.target.z - fwd.z * dd }
  } else if (move === 'ZoomIn' || move === 'ZoomOut') {
    // 变焦不改机位，只改 fov（end 机位同位置、fov 缩放）
    const fov = move === 'ZoomIn' ? camera.vfov / (1 + amp) : camera.vfov * (1 + amp)
    return { ...camera, id: `${camera.id}-end`, nodeId: `${camera.nodeId}-end`, name: `${camera.name} · end`, vfov: r3(fov), anchorSource: `${camera.anchorSource} + zoom-end` }
  } else if (move === 'TruckL' || move === 'TruckR') {
    const s = move === 'TruckL' ? -1 : 1
    const off = amp * Math.max(0.5, d)
    pos = { x: camera.position.x + right.x * s * off, y: camera.position.y, z: camera.position.z + right.z * s * off }
    target = { x: camera.target.x + right.x * s * off, y: camera.target.y, z: camera.target.z + right.z * s * off }
  } else if (move === 'PanL' || move === 'PanR') {
    const ang = rad((move === 'PanL' ? -1 : 1) * (amp * 60))
    const ox = camera.position.x - camera.target.x
    const oz = camera.position.z - camera.target.z
    const rx = ox * Math.cos(ang) - oz * Math.sin(ang)
    const rz = ox * Math.sin(ang) + oz * Math.cos(ang)
    pos = { x: camera.target.x + rx, y: camera.position.y, z: camera.target.z + rz }
  } else if (move === 'PedestalUp' || move === 'PedestalDown') {
    const dy = (move === 'PedestalUp' ? 1 : -1) * amp * 1.2
    pos = { x: camera.position.x, y: Math.min(Math.max(camera.position.y + dy, 0.4), Math.max(0.5, room.h - 0.12)), z: camera.position.z }
  } else {
    return null
  }
  pos.x = Math.min(Math.max(pos.x, -half.w), half.w)
  pos.z = Math.min(Math.max(pos.z, -half.d), half.d)
  return {
    ...camera,
    id: `${camera.id}-end`,
    nodeId: `${camera.nodeId}-end`,
    name: `${camera.name} · end`,
    position: { x: r3(pos.x), y: r3(pos.y), z: r3(pos.z) },
    target,
    anchorSource: `${camera.anchorSource} + motion-end`,
  }
}

// ---------------------------------------------------------------- 合并回 DSL

export function mergeCamerasIntoDsl(dsl, compiled) {
  const existing = new Set((dsl.props || []).map((p) => p.id))
  const extraProps = (compiled.standins || [])
    .filter((s) => !existing.has(s.id))
    .map((s) => ({ id: s.id, kind: 'cylinder', at: [s.center.x, s.center.z], r: 0.22, h: 1.7, name: `站位替身 ${s.shotId}` }))
  const cameras = (compiled.cameras || []).map((c) => ({
    id: c.id,
    name: c.name,
    from: [c.position.x, c.position.y, c.position.z],
    lookAt: [c.target.x, c.target.y, c.target.z],
    fov: c.vfov,
  }))
  return { ...dsl, props: [...(dsl.props || []), ...extraProps], cameras }
}
