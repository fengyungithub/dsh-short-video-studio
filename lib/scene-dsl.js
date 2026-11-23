/**
 * lib/scene-dsl.js — 场景语义 DSL → Topview `node batch`（纯函数，无 I/O）
 *
 * 目的：把「31 条 node 规格」压成「15 行关系描述」，把几何计算下沉到编译器。
 *   - 模型/agent 只判关系（哪面墙、靠哪、叠谁上面、几件），不写绝对坐标；
 *   - 开口扫掠、靠墙对齐、叠放高度、悬挂、沿边排布由代码解；
 *   - 字段级报错（`walls.N.openings[0].sill`），agent 自己就能修。
 *
 * 借鉴：dramaclaw `SceneBlockoutDSL` 的立场——模型输出「程序/关系」，编译器确定性解算，
 * 从不执行模型输出。这里编译到 Topview 原语，不引入第二套几何引擎。
 *
 * 坐标系（与 Topview 一致）：米；+x 东，+y 上，+z 南；原点 = 房间中心地面。
 * 墙体：内表面贴房间边界，向外加厚（房间内部严格 w×d）。
 */

import { createHash } from 'node:crypto'

export const DSL_VERSION = 'scene_dsl_v1'

export const WALL_DIRS = ['N', 'S', 'E', 'W']
export const PROP_KINDS = new Set([
  'table', 'stool', 'counter', 'stove', 'wok', 'kettle', 'cabinet', 'shelf', 'beam', 'bulb', 'box', 'cylinder',
])

const MAX_PRIMITIVES = 64
const MAX_PROPS = 40
const EPS = 1e-6

export const DSL_EXAMPLE = `{
  "units": "m",
  "room": { "w": 6.4, "d": 6.0, "h": 3.0, "wallThickness": 0.14 },
  "walls": {
    "N": { "openings": [{ "kind": "window", "w": 2.4, "h": 1.2, "sill": 1.0, "at": 0.5, "bars": "4x4" }] },
    "S": {},
    "E": {},
    "W": { "openings": [{ "kind": "door", "w": 1.0, "h": 2.1, "at": 0.5, "panel": "half-open" }] }
  },
  "props": [
    { "id": "table", "kind": "table", "at": "center", "size": [1.8, 0.9], "h": 0.78 },
    { "id": "stool-w", "kind": "stool", "near": "table", "side": "W", "n": 2 },
    { "id": "stove", "kind": "stove", "against": "E", "size": [1.35, 1.05], "h": 0.85 },
    { "id": "wok", "kind": "wok", "on": "stove" },
    { "id": "kettle", "kind": "kettle", "hang": { "wall": "E", "at": 0.4, "y": 1.9 } }
  ],
  "cameras": [
    { "id": "A", "from": [0, 1.55, 2.7], "look": "N", "fov": 42, "primary": true },
    { "id": "B", "from": [-2.1, 1.7, 0.8], "lookAt": [2.3, 0.95, -1.9], "fov": 38 }
  ],
  "overview": { "height": 5.9, "fov": 60 }
}`

// ---------------------------------------------------------------- helpers

const r4 = (v) => Math.round(Number(v) * 1e4) / 1e4
const isNum = (v) => Number.isFinite(Number(v))
const num = (v, d) => (isNum(v) ? Number(v) : d)

function fail(errors, path, message) {
  errors.push({ path, message })
}

function boxChange(id, name, x0, x1, y0, y1, z0, z1, extra = {}) {
  return {
    action: 'add_primitive',
    nodeId: id,
    name,
    primitive: { kind: 'BoxGeometry', parameters: { width: r4(x1 - x0), height: r4(y1 - y0), depth: r4(z1 - z0) } },
    position: { x: r4((x0 + x1) / 2), y: r4((y0 + y1) / 2), z: r4((z0 + z1) / 2) },
    ...extra,
  }
}

function cylChange(id, name, x, y, z, radius, height, extra = {}, bottomRadius = radius) {
  return {
    action: 'add_primitive',
    nodeId: id,
    name,
    primitive: {
      kind: 'CylinderGeometry',
      parameters: { radiusTop: r4(bottomRadius), radiusBottom: r4(radius), height: r4(height), radialSegments: 24 },
    },
    position: { x: r4(x), y: r4(y), z: r4(z) },
    ...extra,
  }
}

// ---------------------------------------------------------------- room / walls

function wallInnerFace(dir, room) {
  const { w, d } = room
  if (dir === 'N') return { axis: 'x', sign: -1, face: -d / 2, length: w }
  if (dir === 'S') return { axis: 'x', sign: 1, face: d / 2, length: w }
  if (dir === 'W') return { axis: 'z', sign: -1, face: -w / 2, length: d }
  return { axis: 'z', sign: 1, face: w / 2, length: d }
}

function buildWall(dir, spec, room, changes, errors, warnings, anchors = []) {
  const t = room.wallThickness
  const H = room.h
  const info = wallInnerFace(dir, room)
  const L = info.length
  const path = `walls.${dir}`
  anchors.push({
    id: `wall:${dir}`, kind: 'wall', wall: dir,
    center: info.axis === 'x'
      ? { x: 0, y: r4(H / 2), z: r4(info.face) }
      : { x: r4(info.face), y: r4(H / 2), z: 0 },
    size: info.axis === 'x' ? { w: r4(L), h: r4(H), d: r4(t) } : { w: r4(t), h: r4(H), d: r4(L) },
  })

  // 墙体体积（沿法线方向从内表面向外）
  const n0 = info.sign < 0 ? info.face - t : info.face
  const n1 = info.sign < 0 ? info.face : info.face + t

  const openings = Array.isArray(spec?.openings) ? spec.openings : []
  const intervals = []
  openings.forEach((op, i) => {
    const opPath = `${path}.openings[${i}]`
    const kind = String(op?.kind || 'opening')
    if (!['window', 'door', 'opening'].includes(kind)) return fail(errors, `${opPath}.kind`, `未知开口类型 "${kind}"（window|door|opening）`)
    const w = num(op?.w, NaN), h = num(op?.h, NaN)
    if (!(w > 0)) return fail(errors, `${opPath}.w`, 'w 必须是正数')
    if (!(h > 0)) return fail(errors, `${opPath}.h`, 'h 必须是正数')
    const sill = kind === 'door' ? num(op?.sill, 0) : num(op?.sill, 1.0)
    if (!(sill >= 0)) return fail(errors, `${opPath}.sill`, 'sill 不能为负')
    if (sill + h > H + EPS) return fail(errors, `${opPath}`, `sill + h = ${r4(sill + h)} 超过房间高度 ${H}`)
    const at = num(op?.at, 0.5)
    if (at < 0 || at > 1) return fail(errors, `${opPath}.at`, 'at 是 0..1 的沿墙比例')
    if (w > L - 0.2) return fail(errors, `${opPath}.w`, `开口宽 ${w} 超过墙长 ${r4(L)} - 0.2`)
    const center = at * L - L / 2
    if (Math.abs(center) + w / 2 > L / 2 - 0.02) return fail(errors, `${opPath}.at`, '开口超出墙端（留 2cm 墙垛）')
    intervals.push({ i, kind, w, h, sill, at, center, bars: op?.bars, panel: op?.panel, path: opPath })
  })

  intervals.sort((a, b) => a.center - b.center)
  // 重叠检查
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i].center - intervals[i].w / 2 < intervals[i - 1].center + intervals[i - 1].w / 2 - EPS) {
      fail(errors, `${intervals[i].path}.at`, '开口与相邻开口重叠')
    }
  }

  intervals.forEach((op) => {
    const a = op.center
    anchors.push({
      id: `open:${dir}:${op.i}`, kind: 'opening', wall: dir, openingKind: op.kind,
      center: info.axis === 'x'
        ? { x: r4(a), y: r4(op.sill + op.h / 2), z: r4(info.face) }
        : { x: r4(info.face), y: r4(op.sill + op.h / 2), z: r4(a) },
      size: info.axis === 'x' ? { w: r4(op.w), h: r4(op.h), d: r4(t) } : { w: r4(t), h: r4(op.h), d: r4(op.w) },
    })
  })

  const emit = (id, name, a0, a1, y0, y1) => {
    if (a1 - a0 < 0.01 || y1 - y0 < 0.01) return
    changes.push(
      info.axis === 'x'
        ? boxChange(id, name, a0, a1, y0, y1, n0, n1)
        : boxChange(id, name, n0, n1, y0, y1, a0, a1),
    )
  }

  let cursor = -L / 2
  intervals.forEach((op, k) => {
    const a0 = op.center - op.w / 2
    const a1 = op.center + op.w / 2
    emit(`wall-${dir}-seg-${k}`, `${dir} 墙段 ${k}`, cursor, a0, 0, H)
    if (op.sill > EPS) emit(`wall-${dir}-open-${op.i}-below`, `${dir} 开口下墙`, a0, a1, 0, op.sill)
    if (op.sill + op.h < H - EPS) emit(`wall-${dir}-open-${op.i}-above`, `${dir} 开口过梁`, a0, a1, op.sill + op.h, H)
    cursor = a1
  })
  emit(`wall-${dir}-seg-end`, `${dir} 墙段末端`, cursor, L / 2, 0, H)

  // 窗棂
  intervals.forEach((op) => {
    if (op.kind !== 'window' || !op.bars) return
    const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(String(op.bars).trim())
    if (!m) return fail(errors, `${op.path}.bars`, `bars 写法应为 "列x行"（如 4x4），收到 "${op.bars}"`)
    const cols = Number(m[1]), rows = Number(m[2])
    if (cols < 1 || cols > 12 || rows < 1 || rows > 12) return fail(errors, `${op.path}.bars`, 'bars 行列数应为 1..12')
    const bar = 0.06
    const a0 = op.center - op.w / 2, a1 = op.center + op.w / 2
    const y0 = op.sill, y1 = op.sill + op.h
    const midN = (n0 + n1) / 2
    const halfT = Math.max(0.02, t * 0.3)
    for (let c = 1; c < cols; c++) {
      const a = a0 + (op.w * c) / cols
      const id = `win-${dir}-${op.i}-v${c}`
      if (info.axis === 'x') changes.push(boxChange(id, '窗棂竖', a - bar / 2, a + bar / 2, y0, y1, midN - halfT, midN + halfT))
      else changes.push(boxChange(id, '窗棂竖', midN - halfT, midN + halfT, y0, y1, a - bar / 2, a + bar / 2))
    }
    for (let r = 1; r < rows; r++) {
      const y = y0 + (op.h * r) / rows
      const id = `win-${dir}-${op.i}-h${r}`
      if (info.axis === 'x') changes.push(boxChange(id, '窗棂横', a0, a1, y - bar / 2, y + bar / 2, midN - halfT, midN + halfT))
      else changes.push(boxChange(id, '窗棂横', midN - halfT, midN + halfT, y - bar / 2, y + bar / 2, a0, a1))
    }
  })

  // 门扇（可选）：closed 填满开口；half-open 绕铰链转 35°
  intervals.forEach((op) => {
    if (op.kind !== 'door' || !op.panel || op.panel === false) return
    const state = String(op.panel)
    if (!['closed', 'half-open', 'open'].includes(state)) return fail(errors, `${op.path}.panel`, 'panel 只能是 closed|half-open|open')
    const angle = state === 'closed' ? 0 : state === 'half-open' ? 0.61 : 1.22 // rad
    const hingeA = op.center - op.w / 2
    const midN = (n0 + n1) / 2
    const thick = 0.05
    if (state === 'closed') {
      if (info.axis === 'x') changes.push(boxChange(`door-${dir}-${op.i}`, '门扇', hingeA, hingeA + op.w, 0, op.h, midN - thick / 2, midN + thick / 2))
      else changes.push(boxChange(`door-${dir}-${op.i}`, '门扇', midN - thick / 2, midN + thick / 2, 0, op.h, hingeA, hingeA + op.w))
      return
    }
    // 半开：门扇沿铰链向房间内摆。用一条薄 box 表示，中心按 1/2 长旋转后落位。
    const half = op.w / 2
    const cos = Math.cos(angle), sin = Math.sin(angle)
    if (info.axis === 'x') {
      // 门面沿 x 展开 → 转动后进入 z
      const cx = hingeA + half * cos
      const cz = info.face + (info.sign < 0 ? 1 : 1) * half * sin // 向房间内（+z 对 N 墙）
      changes.push({
        action: 'add_primitive',
        nodeId: `door-${dir}-${op.i}`,
        name: '门扇',
        primitive: { kind: 'BoxGeometry', parameters: { width: r4(op.w), height: r4(op.h), depth: thick } },
        position: { x: r4(cx), y: r4(op.h / 2), z: r4(cz) },
        rotation: { x: 0, y: r4(-info.sign * angle), z: 0 },
      })
    } else {
      const cz = hingeA + half * cos
      const cx = info.face + (info.sign < 0 ? 1 : -1) * half * sin
      changes.push({
        action: 'add_primitive',
        nodeId: `door-${dir}-${op.i}`,
        name: '门扇',
        primitive: { kind: 'BoxGeometry', parameters: { width: thick, height: r4(op.h), depth: r4(op.w) } },
        position: { x: r4(cx), y: r4(op.h / 2), z: r4(cz) },
        rotation: { x: 0, y: r4(info.sign * angle), z: 0 },
      })
    }
  })

  if (intervals.length > 2) warnings.push(`${path} 有 ${intervals.length} 个开口：确认扫掠出的墙段是你想要的`)
}

// ---------------------------------------------------------------- props

function footprint(kind, p) {
  const s = Array.isArray(p.size) ? p.size : null
  switch (kind) {
    case 'table': return { w: num(s?.[0], 1.6), d: num(s?.[1], 0.9) }
    case 'counter': return { w: num(s?.[0], 2.4), d: num(s?.[1], 0.6) }
    case 'stove': return { w: num(s?.[0], 1.2), d: num(s?.[1], 1.0) }
    case 'cabinet': return { w: num(s?.[0], 1.2), d: num(s?.[1], 0.5) }
    case 'shelf': return { w: num(s?.[0], 1.2), d: num(s?.[1], 0.35) }
    case 'box': return { w: num(s?.[0], 1.0), d: num(s?.[1], 1.0) }
    case 'beam': return { w: num(s?.[0], 0.15), d: num(s?.[1], 0.15) }
    case 'stool': return { w: num(p.r, 0.18) * 2, d: num(p.r, 0.18) * 2 }
    case 'wok': return { w: num(p.r, 0.42) * 2, d: num(p.r, 0.42) * 2 }
    case 'kettle': return { w: num(p.r, 0.16) * 2, d: num(p.r, 0.16) * 2 }
    case 'bulb': return { w: num(p.r, 0.05) * 2, d: num(p.r, 0.05) * 2 }
    case 'cylinder': return { w: num(p.r, 0.2) * 2, d: num(p.r, 0.2) * 2 }
    default: return { w: 0.4, d: 0.4 }
  }
}

function topOf(kind, p, baseY) {
  const h = num(p.h, NaN)
  switch (kind) {
    case 'table': return baseY + (isNum(h) ? h : 0.78)
    case 'counter': return baseY + (isNum(h) ? h : 0.9) + 0.04
    case 'stove': return baseY + (isNum(h) ? h : 0.85)
    case 'cabinet': return baseY + (isNum(h) ? h : 0.9)
    case 'shelf': return baseY + (isNum(h) ? h : 1.6)
    case 'stool': return baseY + (isNum(h) ? h : 0.45)
    case 'wok': return baseY + num(p.panThickness, 0.07)
    case 'kettle': return baseY + (isNum(h) ? h : 0.27)
    case 'box': return baseY + (isNum(h) ? h : 1)
    case 'cylinder': return baseY + (isNum(h) ? h : 0.5)
    case 'beam': return baseY + (isNum(h) ? h : 0.15)
    case 'bulb': return baseY + (isNum(h) ? h : 0.18)
    default: return baseY
  }
}

function buildProp(p, ctx, changes, errors) {
  const kind = String(p.kind || '')
  const id = String(p.id || '')
  const baseY = ctx.baseY
  const h = num(p.h, NaN)
  const fp = footprint(kind, p)
  const cx = ctx.x, cz = ctx.z

  const emitBox = (suffix, x0, x1, y0, y1, z0, z1, name) => {
    const nid = suffix ? `${id}-${suffix}` : id
    changes.push(boxChange(nid, name || suffix || id, cx + x0, cx + x1, y0, y1, cz + z0, cz + z1))
  }

  switch (kind) {
    case 'table': {
      const w = fp.w, d = fp.d, H = isNum(h) ? h : 0.78
      const th = num(p.topThickness, 0.06)
      const leg = num(p.legSize, 0.07)
      const inset = num(p.legInset, 0.09)
      emitBox('top', -w / 2, w / 2, baseY + H - th, baseY + H, -d / 2, d / 2, '桌面')
      const lx = w / 2 - inset - leg / 2, lz = d / 2 - inset - leg / 2
      const legs = Math.max(0, Math.min(4, Math.round(num(p.legs, 4))))
      const corners = [[-lx, -lz], [lx, -lz], [-lx, lz], [lx, lz]]
      for (let i = 0; i < legs; i++) {
        const [ux, uz] = corners[i]
        emitBox(`leg-${i + 1}`, ux - leg / 2, ux + leg / 2, baseY, baseY + H - th, uz - leg / 2, uz + leg / 2, '桌腿')
      }
      return
    }
    case 'stool': {
      const r = num(p.r, 0.18), H = isNum(h) ? h : 0.45
      changes.push(cylChange(id, p.name || '凳', cx, baseY + H / 2, cz, r, H))
      return
    }
    case 'counter': {
      const w = fp.w, d = fp.d, H = isNum(h) ? h : 0.9
      emitBox('body', -w / 2, w / 2, baseY, baseY + H, -d / 2, d / 2, '柜台')
      emitBox('top', -w / 2 - 0.02, w / 2 + 0.02, baseY + H, baseY + H + 0.04, -d / 2 - 0.02, d / 2 + 0.02, '台面')
      return
    }
    case 'stove': {
      const w = fp.w, d = fp.d, H = isNum(h) ? h : 0.85
      emitBox('', -w / 2, w / 2, baseY, baseY + H, -d / 2, d / 2, '灶台')
      return
    }
    case 'cabinet':
    case 'shelf':
    case 'box': {
      const w = fp.w, d = fp.d, H = isNum(h) ? h : (kind === 'shelf' ? 1.6 : 0.9)
      emitBox('', -w / 2, w / 2, baseY, baseY + H, -d / 2, d / 2, p.name || kind)
      return
    }
    case 'beam': {
      const t = num(p.h, 0.15)
      const along = String(p.along || 'X').toUpperCase()
      const a = num(p.at, 0)
      if (along === 'X') emitBox('', -fp.w / 2, fp.w / 2, baseY, baseY + t, a - fp.d / 2, a + fp.d / 2, '梁')
      else emitBox('', a - fp.w / 2, a + fp.w / 2, baseY, baseY + t, -fp.d / 2, fp.d / 2, '梁')
      return
    }
    case 'wok': {
      const r = num(p.r, 0.42), th = num(p.panThickness, 0.07)
      changes.push(cylChange(id, p.name || '锅', cx, baseY + th / 2, cz, r, th))
      return
    }
    case 'kettle': {
      const r = num(p.r, 0.16), H = isNum(h) ? h : 0.27
      changes.push(cylChange(id, p.name || '壶', cx, baseY + H / 2, cz, r, H))
      if (p.hook !== false) {
        const rodTop = baseY + H + num(p.hookLength, 0.35)
        emitBox('hook', -0.015, 0.015, baseY + H, rodTop, -0.015, 0.015, '挂钩')
      }
      return
    }
    case 'bulb': {
      const r = num(p.r, 0.05), H = isNum(p.h, 0.18)
      changes.push(cylChange(id, p.name || '灯泡', cx, baseY + H / 2, cz, r, H))
      return
    }
    case 'cylinder': {
      const r = num(p.r, 0.2), H = isNum(h) ? h : 0.5
      changes.push(cylChange(id, p.name || '圆柱', cx, baseY + H / 2, cz, r, H))
      return
    }
    default:
      fail(errors, `props[${ctx.index}].kind`, `未知 kind "${kind}"（${[...PROP_KINDS].join('|')}）`)
  }
}

// ---------------------------------------------------------------- compile

function resolvePlacement(p, ctx, room) {
  const { w, d } = room
  const fp = footprint(String(p.kind), p)
  let x = 0, z = 0
  if (p.at === 'center') { /* 0,0 */ }
  else if (Array.isArray(p.at)) { x = num(p.at[0], 0); z = num(p.at[1], 0) }
  else if (p.at && typeof p.at === 'object') { x = num(p.at.x, 0); z = num(p.at.z, 0) }

  if (p.against) {
    const dir = String(p.against).toUpperCase()
    if (!WALL_DIRS.includes(dir)) throw new Error(`props[${ctx.index}].against 必须是 N|S|E|W`)
    const t = room.wallThickness
    if (dir === 'N') { z = -d / 2 + fp.d / 2; if (p.along !== undefined) x = num(p.along, 0.5) * w - w / 2 }
    if (dir === 'S') { z = d / 2 - fp.d / 2; if (p.along !== undefined) x = num(p.along, 0.5) * w - w / 2 }
    if (dir === 'W') { x = -w / 2 + fp.w / 2; if (p.along !== undefined) z = num(p.along, 0.5) * d - d / 2 }
    if (dir === 'E') { x = w / 2 - fp.w / 2; if (p.along !== undefined) z = num(p.along, 0.5) * d - d / 2 }
    void t
  }
  if (p.hang) {
    const hg = typeof p.hang === 'object' ? p.hang : { wall: String(p.hang) }
    const dir = String(hg.wall || 'E').toUpperCase()
    if (!WALL_DIRS.includes(dir)) throw new Error(`props[${ctx.index}].hang.wall 必须是 N|S|E|W`)
    const at = num(hg.at, 0.5)
    if (dir === 'N') { x = at * w - w / 2; z = -d / 2 + Math.max(fp.d, 0.2) / 2 }
    if (dir === 'S') { x = at * w - w / 2; z = d / 2 - Math.max(fp.d, 0.2) / 2 }
    if (dir === 'W') { z = at * d - d / 2; x = -w / 2 + Math.max(fp.w, 0.2) / 2 }
    if (dir === 'E') { z = at * d - d / 2; x = w / 2 - Math.max(fp.w, 0.2) / 2 }
  }
  return { x, z, fp }
}

function mergePropAnchor(anchors, id, prims) {
  const boxes = prims.filter((c) => c.action === 'add_primitive')
  if (!boxes.length) return
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (const c of boxes) {
    const par = c.primitive.parameters
    const w = par.width ?? 0, h = par.height ?? 0, d = par.depth ?? 0
    const px = c.position.x, py = c.position.y, pz = c.position.z
    minX = Math.min(minX, px - w / 2); maxX = Math.max(maxX, px + w / 2)
    minY = Math.min(minY, py - h / 2); maxY = Math.max(maxY, py + h / 2)
    minZ = Math.min(minZ, pz - d / 2); maxZ = Math.max(maxZ, pz + d / 2)
  }
  const found = anchors.find((a) => a.id === id)
  if (!found) {
    anchors.push({ id, kind: 'prop', center: { x: r4((minX + maxX) / 2), y: r4((minY + maxY) / 2), z: r4((minZ + maxZ) / 2) }, size: { w: r4(maxX - minX), h: r4(maxY - minY), d: r4(maxZ - minZ) } })
    return
  }
  // 同一 prop 的多个实例（near n>1）：扩成并集
  const cx = found.center, cs = found.size
  const fMinX = cx.x - cs.w / 2, fMaxX = cx.x + cs.w / 2
  const fMinY = cx.y - cs.h / 2, fMaxY = cx.y + cs.h / 2
  const fMinZ = cx.z - cs.d / 2, fMaxZ = cx.z + cs.d / 2
  minX = Math.min(minX, fMinX); maxX = Math.max(maxX, fMaxX)
  minY = Math.min(minY, fMinY); maxY = Math.max(maxY, fMaxY)
  minZ = Math.min(minZ, fMinZ); maxZ = Math.max(maxZ, fMaxZ)
  found.center = { x: r4((minX + maxX) / 2), y: r4((minY + maxY) / 2), z: r4((minZ + maxZ) / 2) }
  found.size = { w: r4(maxX - minX), h: r4(maxY - minY), d: r4(maxZ - minZ) }
}

export function compileSceneDsl(dsl) {
  const errors = []
  const warnings = []
  const changes = []
  const anchors = []

  if (!dsl || typeof dsl !== 'object' || Array.isArray(dsl)) {
    return { ok: false, errors: [{ path: '', message: 'DSL 必须是 JSON 对象' }], warnings, changes: [], stats: null, fingerprint: '' }
  }
  if (dsl.units !== undefined && dsl.units !== 'm') fail(errors, 'units', '只支持 units = "m"')

  const roomIn = dsl.room
  if (!roomIn || typeof roomIn !== 'object') {
    return { ok: false, errors: [{ path: 'room', message: '缺少 room {w,d,h}' }], warnings, changes: [], stats: null, fingerprint: '' }
  }
  const w = num(roomIn.w, NaN), d = num(roomIn.d, NaN), h = num(roomIn.h, NaN)
  if (!(w > 0)) fail(errors, 'room.w', 'w 必须是正数')
  if (!(d > 0)) fail(errors, 'room.d', 'd 必须是正数')
  if (!(h > 0)) fail(errors, 'room.h', 'h 必须是正数')
  if (w > 60 || d > 60 || h > 20) fail(errors, 'room', '房间尺寸超出上限（w/d ≤ 60m，h ≤ 20m）')
  const wallThickness = num(roomIn.wallThickness, 0.14)
  if (!(wallThickness > 0) || wallThickness > 1) fail(errors, 'room.wallThickness', '墙厚应在 0.01..1m')
  const room = { w, d, h, wallThickness, center: { x: 0, z: 0 } }
  if (errors.length) return { ok: false, errors, warnings, changes: [], stats: null, fingerprint: '' }

  // 地板
  changes.push(boxChange('floor', '地面', -w / 2, w / 2, -0.12, 0, -d / 2, d / 2))
  // 天花板
  if (dsl.ceiling !== false) {
    changes.push(boxChange('ceiling', '顶', -w / 2 - wallThickness, w / 2 + wallThickness, h, h + 0.12, -d / 2 - wallThickness, d / 2 + wallThickness))
  }
  // 墙体
  const wallsIn = dsl.walls || {}
  if (typeof wallsIn !== 'object' || Array.isArray(wallsIn)) fail(errors, 'walls', 'walls 必须是 {N,S,E,W} 对象')
  else {
    for (const dir of Object.keys(wallsIn)) {
      if (!WALL_DIRS.includes(dir)) fail(errors, `walls.${dir}`, '墙名只能是 N|S|E|W')
    }
    for (const dir of WALL_DIRS) {
      const spec = wallsIn[dir]
      if (spec === false) continue
      if (spec !== undefined && (typeof spec !== 'object' || Array.isArray(spec))) { fail(errors, `walls.${dir}`, '墙必须是对象'); continue }
      buildWall(dir, spec || {}, room, changes, errors, warnings, anchors)
    }
  }

  // props 依赖排序
  const propsIn = Array.isArray(dsl.props) ? dsl.props : []
  if (propsIn.length > MAX_PROPS) fail(errors, 'props', `props 最多 ${MAX_PROPS} 件（当前 ${propsIn.length}）`)
  const props = propsIn.map((p, i) => ({ p, i, id: String(p?.id || '') }))
  const byId = new Map()
  const dup = new Set()
  for (const item of props) {
    if (!item.id) fail(errors, `props[${item.i}].id`, '缺少 id')
    else if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(item.id)) fail(errors, `props[${item.i}].id`, `id "${item.id}" 非法（字母开头，仅字母数字_-）`)
    else if (byId.has(item.id)) dup.add(item.id)
    else byId.set(item.id, item)
  }
  for (const id of dup) fail(errors, 'props', `id 重复："${id}"`)

  const deps = new Map()
  for (const item of props) {
    const refs = []
    const p = item.p || {}
    if (typeof p.on === 'string') refs.push(p.on)
    if (typeof p.near === 'string') refs.push(p.near)
    for (const ref of refs) {
      if (!byId.has(ref)) fail(errors, `props[${item.i}]`, `引用不存在的 prop "${ref}"`)
    }
    deps.set(item.id, refs)
  }
  // 拓扑排序
  const order = []
  const state = new Map()
  const visit = (id, stack) => {
    if (!byId.has(id)) return // 悬空引用已在上面报错，这里不把它排进顺序
    const s = state.get(id)
    if (s === 'done') return
    if (s === 'visiting') { fail(errors, 'props', `循环依赖：${[...stack, id].join(' → ')}`); return }
    state.set(id, 'visiting')
    for (const ref of deps.get(id) || []) visit(ref, [...stack, id])
    state.set(id, 'done')
    order.push(id)
  }
  for (const item of props) if (byId.has(item.id)) visit(item.id, [])

  const tops = new Map()
  const resolved = new Map()
  let primitives = changes.length
  for (const id of order) {
    const item = byId.get(id)
    const p = item.p || {}
    const ctx = { index: item.i, baseY: 0, x: 0, z: 0 }
    let placement
    try { placement = resolvePlacement(p, ctx, room) } catch (e) { fail(errors, `props[${item.i}]`, e.message); continue }
    ctx.x = placement.x; ctx.z = placement.z

    if (typeof p.on === 'string') {
      const support = byId.get(p.on)
      if (support) {
        const sBase = resolved.get(p.on)?.baseY ?? 0
        const sTop = tops.get(p.on)
        if (!isNum(sTop)) fail(errors, `props[${item.i}].on`, `被叠放的 "${p.on}" 没有已知顶面`)
        else ctx.baseY = sTop
        const sCenter = resolved.get(p.on)
        if (p.at === undefined && !Array.isArray(p.at) && sCenter) { ctx.x = sCenter.x; ctx.z = sCenter.z }
        void sBase
      }
    } else if (typeof p.hang === 'object' && p.hang) {
      ctx.baseY = num(p.hang.y, 1.8) - (isNum(p.h) ? num(p.h, 0.27) / 2 : 0.13)
    } else if (p.y !== undefined) {
      // 直接抬升底座（横梁 / 灯泡 / 壁架等不落地的件）
      ctx.baseY = num(p.y, ctx.baseY)
    }
    if (Array.isArray(p.shift)) { ctx.x += num(p.shift[0], 0); ctx.z += num(p.shift[1], 0) }
    if (typeof p.near === 'string') {
      const support = byId.get(p.near)
      const sCenter = resolved.get(p.near)
      if (!support || !sCenter) { fail(errors, `props[${item.i}].near`, `找不到 "${p.near}"`); continue }
      const sFp = footprint(String(support.p.kind), support.p)
      const n = Math.max(1, Math.min(8, Math.round(num(p.n, 1))))
      const side = String(p.side || 'S').toUpperCase()
      const gap = num(p.gap, 0.15)
      const self = footprint(String(p.kind), p)
      for (let k = 0; k < n; k++) {
        const off = n === 1 ? 0 : (k - (n - 1) / 2) * (self.w + gap + 0.35)
        let sx = sCenter.x, sz = sCenter.z
        if (side === 'W') sx = sCenter.x - sFp.w / 2 - self.w / 2 - gap, sz += off
        else if (side === 'E') sx = sCenter.x + sFp.w / 2 + self.w / 2 + gap, sz += off
        else if (side === 'N') sz = sCenter.z - sFp.d / 2 - self.d / 2 - gap, sx += off
        else sz = sCenter.z + sFp.d / 2 + self.d / 2 + gap, sx += off
        const sub = { ...p, id: n > 1 ? `${p.id}-${k + 1}` : p.id, at: [sx, sz], near: undefined, n: undefined }
        const before = changes.length
        buildProp(sub, { ...ctx, x: sx, z: sz }, changes, errors)
        primitives += changes.length - before
        mergePropAnchor(anchors, `prop:${id}`, changes.slice(before))
        if (k === 0) resolved.set(id, { x: sx, z: sz, baseY: ctx.baseY })
      }
      const first = resolved.get(id) || { x: ctx.x, z: ctx.z, baseY: 0 }
      tops.set(id, topOf(String(p.kind), p, first.baseY))
      continue
    }

    const before = changes.length
    buildProp(p, { ...ctx, x: ctx.x, z: ctx.z }, changes, errors)
    primitives += changes.length - before
    mergePropAnchor(anchors, `prop:${id}`, changes.slice(before))
    resolved.set(id, { x: ctx.x, z: ctx.z, baseY: ctx.baseY })
    tops.set(id, topOf(String(p.kind), p, ctx.baseY))
  }

  // cameras
  const camerasIn = Array.isArray(dsl.cameras) ? dsl.cameras : []
  const camIds = new Set()
  let camCount = 0
  for (let i = 0; i < camerasIn.length; i++) {
    const c = camerasIn[i] || {}
    const cpath = `cameras[${i}]`
    const cid = String(c.id || '')
    if (!cid) { fail(errors, `${cpath}.id`, '缺少 id'); continue }
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(cid)) { fail(errors, `${cpath}.id`, `id "${cid}" 非法`); continue }
    if (camIds.has(`cam-${cid}`)) { fail(errors, `${cpath}.id`, `相机 id 重复："${cid}"`); continue }
    const from = c.from
    if (!Array.isArray(from) || from.length !== 3 || !from.every(isNum)) { fail(errors, `${cpath}.from`, 'from 必须是 [x,y,z]'); continue }
    const fov = num(c.fov, 50)
    if (fov < 12 || fov > 120) { fail(errors, `${cpath}.fov`, 'fov（垂直）应在 12..120') }
    let target
    if (Array.isArray(c.lookAt)) {
      if (c.lookAt.length !== 3 || !c.lookAt.every(isNum)) { fail(errors, `${cpath}.lookAt`, 'lookAt 必须是 [x,y,z]'); continue }
      if (c.look) fail(errors, `${cpath}`, 'look 与 lookAt 只能给一个')
      target = { x: num(c.lookAt[0], 0), y: num(c.lookAt[1], 1.3), z: num(c.lookAt[2], 0) }
    } else if (c.look) {
      const dir = String(c.look).toUpperCase()
      if (!WALL_DIRS.includes(dir)) { fail(errors, `${cpath}.look`, 'look 只能是 N|S|E|W'); continue }
      const ty = num(c.lookY, 1.3)
      if (dir === 'N') target = { x: 0, y: ty, z: -d / 2 }
      else if (dir === 'S') target = { x: 0, y: ty, z: d / 2 }
      else if (dir === 'W') target = { x: -w / 2, y: ty, z: 0 }
      else target = { x: w / 2, y: ty, z: 0 }
    } else { fail(errors, `${cpath}`, '需要 look 或 lookAt'); continue }
    if (Math.abs(target.x - num(from[0], 0)) < 0.05 && Math.abs(target.z - num(from[2], 0)) < 0.05) {
      fail(errors, `${cpath}`, '相机位置与目标重合（会渲成空白）')
    }
    if (changes.length + 1 > MAX_PRIMITIVES + camerasIn.length) { /* 相机不占原语配额 */ }
    changes.push({
      action: 'add_camera',
      nodeId: `cam-${cid}`,
      name: c.name || `机位 ${cid}`,
      presetId: c.presetId || 'front-medium',
      view: {
        mode: 'world',
        position: { x: r4(num(from[0], 0)), y: r4(num(from[1], 1.5)), z: r4(num(from[2], 0)) },
        target: { x: r4(target.x), y: r4(target.y), z: r4(target.z) },
      },
      fov: r4(fov),
    })
    camIds.add(`cam-${cid}`)
    camCount++
  }
  if (camCount === 0) warnings.push('没有 cameras：只能渲鸟瞰，不能出镜头参考图')

  // overview
  if (dsl.overview) {
    const ov = dsl.overview
    const oy = num(ov.height, Math.max(h + 2, 5.5))
    if (oy <= h) warnings.push(`overview.height=${oy} 低于房高 ${h}：会被顶挡住（渲染前需要临时删顶）`)
    changes.push({
      action: 'add_camera',
      nodeId: 'cam-overview',
      name: "Layout check · bird's eye",
      presetId: 'front-wide',
      view: { mode: 'world', position: { x: 0, y: r4(oy), z: 0.01 }, target: { x: 0, y: 0, z: 0 } },
      fov: r4(num(ov.fov, 60)),
    })
  }

  // 原语配额
  const primCount = changes.filter((c) => c.action === 'add_primitive').length
  if (primCount > MAX_PRIMITIVES) fail(errors, 'scene', `原语 ${primCount} 个，超过 node batch 单批上限 ${MAX_PRIMITIVES}（把它拆成两场，或用 props 复用）`)

  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ v: DSL_VERSION, room, walls: wallsIn, props: propsIn, cameras: camerasIn, ceiling: dsl.ceiling !== false, overview: dsl.overview || null }))
    .digest('hex')
    .slice(0, 16)

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    changes,
    anchors,
    fingerprint,
    stats: {
      primitives: primCount,
      cameras: camCount + (dsl.overview ? 1 : 0),
      props: props.length,
      wallSegments: changes.filter((c) => c.action === 'add_primitive' && String(c.nodeId).startsWith('wall-')).length,
      dslBytes: JSON.stringify(dsl).length,
    },
  }
}
