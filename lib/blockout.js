/**
 * lib/blockout.js — 空间地理卡的「3D 蓝图」→ Topview 场景（纯函数，无 I/O）
 *
 * 为什么蓝图用 JSON 而不是自由文本：
 *   自由文本（`z=-5.0, x∈[-5,5]`）人读舒服，但解析器要容忍十几种写法，一旦解析偏了，
 *   错的是几何、而且不容易发现。JSON 块无歧义、可校验、能直接映射到 Topview 的
 *   AddPrimitive/AddLibrary 原语，比"聪明解析"更可靠。
 *
 * 蓝图放在画布「空间地理卡」文本节点的 ```json 围栏块里，形状见 BLUEPRINT_SHAPE。
 *
 * 单位与坐标（与 Topview 一致）：米；+x 东，+y 上，+z 南；原点 = 场景中心地面。
 */

import { createHash } from 'node:crypto'

/**
 * 蓝图形状（写进 skill 的模板）：
 *
 * ```json
 * {
 *   "units": "m",
 *   "boxes":     [{"id":"floor", "x":[-5,5], "y":[-0.12,0], "z":[-5,5]}],
 *   "cylinders": [{"id":"bamboo-1", "x":3.6, "z":-4.2, "r":0.06, "y":[0,3.2]}],
 *   "actors":    [{"id":"scholar", "character":"Man", "x":0, "z":-3.9, "yaw":180,
 *                  "pose":"a3d_pose_loco-walk-fwd"}],
 *   "overview":  {"height":9, "fov":60},
 *   "staging":   {"lens":"50mm", "height":1.6, "from":[2.4,1.8], "lookAt":"window-hole"}
 * }
 * ```
 */
export const BLUEPRINT_SHAPE = `{
  "units": "m",
  "boxes": [{"id": "floor", "x": [-5, 5], "y": [-0.12, 0], "z": [-5, 5]}],
  "cylinders": [{"id": "bamboo-1", "x": 3.6, "z": -4.2, "r": 0.06, "y": [0, 3.2]}],
  "actors": [{"id": "scholar", "character": "Man", "x": 0, "z": -3.9, "yaw": 180, "pose": "a3d_pose_loco-walk-fwd"}],
  "overview": {"height": 9, "fov": 60}
}`

/** Topview 内置的 4 个人形（libraryId）。蓝图里用短名，这里映射。 */
export const CHARACTER_LIBRARY = {
  Man: 'a3d_char_7d220ac359844c80a8faaf0e25478477',
  Female: 'a3d_char_30ec53c93eae4173946b38639691ebe0',
  Youth: 'a3d_char_de37873a79244fbe8a0660ea08d1b4ab',
  Child: 'a3d_char_461b4f4b76ae4b198f439fa4f6f743b6',
}

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/

function isRange(v) {
  return Array.isArray(v) && v.length === 2
    && Number.isFinite(Number(v[0])) && Number.isFinite(Number(v[1]))
    && Number(v[1]) > Number(v[0])
}
const rangeLen = (v) => Number(v[1]) - Number(v[0])
const rangeMid = (v) => (Number(v[0]) + Number(v[1])) / 2

/**
 * 从地理卡正文里抽出 ```json 围栏块并解析。
 * 返回 { blueprint, error, warnings }；没有围栏块时 blueprint=null（= 不支持 blockout3d）。
 */
export function parseBlockoutBlueprint(text, max = 200000) {
  const src = String(text == null ? '' : text).slice(0, max)
  const fences = [...src.matchAll(/```json\s*([\s\S]*?)```/gi)].map((m) => m[1].trim())
  if (!fences.length) {
    return { blueprint: null, error: null, warnings: ['地理卡里没有 ```json 3D 蓝图块：不能走 blockout3d'] }
  }
  // 取含 boxes/cylinders/actors 的那一块（一张卡里可能还有别的 json）
  let raw = ''
  for (const f of fences) {
    if (/"boxes"|"cylinders"|"actors"/.test(f)) { raw = f; break }
  }
  if (!raw) return { blueprint: null, error: 'json 块里没有 boxes/cylinders/actors 字段', warnings: [] }

  let obj
  try { obj = JSON.parse(raw) } catch (e) {
    return { blueprint: null, error: `3D 蓝图 JSON 解析失败：${e.message}`, warnings: [] }
  }
  return validateBlueprint(obj)
}

/** 校验并规范化蓝图。返回 { blueprint, error, warnings }。 */
export function validateBlueprint(obj) {
  const warnings = []
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { blueprint: null, error: '3D 蓝图必须是对象', warnings }
  }
  if (obj.units && obj.units !== 'm') warnings.push(`units=${obj.units}，本实现只按米解析`)

  const bp = { units: 'm', boxes: [], cylinders: [], actors: [], overview: null, staging: null }
  const seen = new Set()
  const takeId = (id, where) => {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error(`${where}: id 必须匹配 ${ID_RE}（实际 ${JSON.stringify(id)}）`)
    if (seen.has(id)) throw new Error(`${where}: id "${id}" 重复`)
    seen.add(id)
    return id
  }

  const boxes = Array.isArray(obj.boxes) ? obj.boxes : []
  const cyls = Array.isArray(obj.cylinders) ? obj.cylinders : []
  const actors = Array.isArray(obj.actors) ? obj.actors : []
  if (!boxes.length && !cyls.length) {
    return { blueprint: null, error: '3D 蓝图至少要有一个 boxes 或 cylinders（场景没有几何）', warnings }
  }
  if (boxes.length + cyls.length + actors.length > 64) {
    return { blueprint: null, error: `节点数 ${boxes.length + cyls.length + actors.length} 超过 Topview node batch 的 64 上限`, warnings }
  }

  try {
    for (const [i, b] of boxes.entries()) {
      const where = `boxes[${i}]`
      if (!b || typeof b !== 'object') throw new Error(`${where}: 必须是对象`)
      const id = takeId(b.id, where)
      for (const ax of ['x', 'y', 'z']) {
        if (!isRange(b[ax])) throw new Error(`${where}.${ax} 需要 [min,max] 且 max>min（实际 ${JSON.stringify(b[ax])}）`)
      }
      bp.boxes.push({ id, x: b.x.map(Number), y: b.y.map(Number), z: b.z.map(Number), label: String(b.label || id) })
    }
    for (const [i, c] of cyls.entries()) {
      const where = `cylinders[${i}]`
      if (!c || typeof c !== 'object') throw new Error(`${where}: 必须是对象`)
      const id = takeId(c.id, where)
      if (!Number.isFinite(Number(c.x)) || !Number.isFinite(Number(c.z))) throw new Error(`${where}: x/z 必须是数字`)
      if (!Number.isFinite(Number(c.r)) || Number(c.r) <= 0) throw new Error(`${where}.r 必须是正数`)
      if (!isRange(c.y)) throw new Error(`${where}.y 需要 [min,max] 且 max>min`)
      bp.cylinders.push({ id, x: Number(c.x), z: Number(c.z), r: Number(c.r), y: c.y.map(Number), label: String(c.label || id) })
    }
    for (const [i, a] of actors.entries()) {
      const where = `actors[${i}]`
      if (!a || typeof a !== 'object') throw new Error(`${where}: 必须是对象`)
      const id = takeId(a.id, where)
      const ch = String(a.character || 'Man')
      const libraryId = CHARACTER_LIBRARY[ch] || (/^a3d_char_/.test(ch) ? ch : null)
      if (!libraryId) throw new Error(`${where}.character 必须是 ${Object.keys(CHARACTER_LIBRARY).join('/')} 或 a3d_char_* 资产 id（实际 ${ch}）`)
      if (!Number.isFinite(Number(a.x)) || !Number.isFinite(Number(a.z))) throw new Error(`${where}: x/z 必须是数字`)
      bp.actors.push({
        id,
        libraryId,
        character: ch,
        x: Number(a.x),
        z: Number(a.z),
        yaw: Number.isFinite(Number(a.yaw)) ? Number(a.yaw) : 0,
        pose: a.pose ? String(a.pose) : '',
        label: String(a.label || id),
      })
    }
    if (obj.overview) {
      const h = Number(obj.overview.height)
      const fov = Number(obj.overview.fov)
      if (!Number.isFinite(h) || h <= 0) throw new Error('overview.height 必须是正数')
      if (!Number.isFinite(fov) || fov < 12 || fov > 120) throw new Error('overview.fov 必须在 12–120')
      bp.overview = { height: h, fov }
    }
    if (obj.staging !== undefined && obj.staging !== null) {
      const st = obj.staging
      if (!st || typeof st !== 'object' || Array.isArray(st)) throw new Error('staging 必须是对象')
      let lens = null
      let fov = null
      if (st.lens !== undefined) {
        if (typeof st.lens === 'number') lens = st.lens
        else {
          const m = /^(\d+(?:\.\d+)?)\s*mm$/i.exec(String(st.lens).trim())
          if (!m) throw new Error('staging.lens 应形如 "50mm" 或数字')
          lens = Number(m[1])
        }
        if (!Number.isFinite(lens) || lens <= 0) throw new Error('staging.lens 必须是正数（mm）')
      }
      if (st.fov !== undefined) {
        fov = Number(st.fov)
        if (!Number.isFinite(fov) || fov < 12 || fov > 120) throw new Error('staging.fov 必须在 12–120')
      }
      if (lens !== null && fov !== null) warnings.push('staging 同时给了 lens 与 fov：按 fov 解析')
      const height = st.height === undefined ? 1.6 : Number(st.height)
      if (!Number.isFinite(height) || height <= 0) throw new Error('staging.height 必须是正数')
      let from = null
      if (st.from !== undefined) {
        if (Array.isArray(st.from)) {
          if (st.from.length !== 2 || !st.from.every((v) => Number.isFinite(Number(v)))) throw new Error('staging.from 需要 [x, z] 两个数字')
          from = { kind: 'xz', x: Number(st.from[0]), z: Number(st.from[1]) }
        } else {
          const dir = String(st.from).trim().toLowerCase()
          if (!['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].includes(dir)) throw new Error('staging.from 只接受 [x,z] 或 n/s/e/w/ne/nw/se/sw')
          from = { kind: 'dir', dir }
        }
      }
      let lookAt = null
      if (st.lookAt !== undefined) {
        if (Array.isArray(st.lookAt)) {
          if (st.lookAt.length !== 3 || !st.lookAt.every((v) => Number.isFinite(Number(v)))) throw new Error('staging.lookAt 需要 [x, y, z] 三个数字')
          lookAt = { kind: 'pos', pos: st.lookAt.map(Number) }
        } else {
          const id = String(st.lookAt).trim()
          if (!id) throw new Error('staging.lookAt 不能为空')
          lookAt = { kind: 'id', id }
          const found = bp.boxes.some((x) => x.id === id) || bp.cylinders.some((x) => x.id === id) || bp.actors.some((x) => x.id === id)
          if (!found) warnings.push(`staging.lookAt 找不到地标 "${id}"：回退到场景中心`)
        }
      }
      bp.staging = { lens, fov, height, from, lookAt, note: st.note ? String(st.note) : '' }
    }
  } catch (e) {
    return { blueprint: null, error: e.message, warnings }
  }

  if (!bp.actors.length) warnings.push('蓝图里没有 actors：白模里不会有演员，只能验证空间与机位')
  return { blueprint: bp, error: null, warnings }
}

/** 场景在 XZ 平面的包围盒（不含相机）。 */
export function sceneFootprint(bp) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  const eat = (ax0, ax1, az0, az1) => {
    x0 = Math.min(x0, ax0); x1 = Math.max(x1, ax1)
    z0 = Math.min(z0, az0); z1 = Math.max(z1, az1)
  }
  for (const b of bp.boxes) eat(b.x[0], b.x[1], b.z[0], b.z[1])
  for (const c of bp.cylinders) eat(c.x - c.r, c.x + c.r, c.z - c.r, c.z + c.r)
  for (const a of bp.actors) eat(a.x - 0.3, a.x + 0.3, a.z - 0.3, a.z + 0.3)
  if (!Number.isFinite(x0)) return null
  return { x0, x1, z0, z1, width: x1 - x0, depth: z1 - z0, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2 }
}

/**
 * 鸟瞰检视机位（Topview camera.md 要求每个场景都有一个 layout_overview）。
 * 高度按「1.15 × max(D/2, W/(2a)) / tan(v/2)」反解，保证整个 footprint 入画并留边。
 */
export function overviewCamera(bp, { aspect = 16 / 9, fov = 60, cameraId = 'cam-overview' } = {}) {
  const fp = sceneFootprint(bp)
  if (!fp) return null
  const v = (Math.min(Math.max(fov, 12), 120) * Math.PI) / 180
  const halfSpan = Math.max(fp.depth / 2, fp.width / (2 * aspect))
  const height = Math.max(2, (1.15 * halfSpan) / Math.tan(v / 2))
  return {
    nodeId: cameraId,
    name: "Layout check · bird's eye",
    presetId: 'bird-eye',
    role: 'layout_overview',
    view: {
      mode: 'world',
      position: { x: Number(fp.cx.toFixed(3)), y: Number(height.toFixed(3)), z: Number((fp.cz + 0.01).toFixed(3)) },
      target: { x: Number(fp.cx.toFixed(3)), y: 0, z: Number(fp.cz.toFixed(3)) },
    },
    fov: Math.min(Math.max(fov, 12), 120),
    derived: { footprint: fp, height: Number(height.toFixed(3)) },
  }
}

/**
 * 蓝图 → Topview `node batch` 变更（boxes / cylinders / actors / 鸟瞰机位）。
 * 姿势不在变更里：姿势要用 `pose batch` 单独下（见 posesFromBlueprint）。
 */
export function blueprintToNodeBatch(bp, { includeOverview = true, includeStaging = true, aspect = 16 / 9, overviewFov = 60, stagingBp = null } = {}) {
  const changes = []
  for (const b of bp.boxes) {
    changes.push({
      action: 'add_primitive',
      nodeId: b.id,
      name: b.label,
      primitive: {
        kind: 'BoxGeometry',
        parameters: {
          width: Number(rangeLen(b.x).toFixed(4)),
          height: Number(rangeLen(b.y).toFixed(4)),
          depth: Number(rangeLen(b.z).toFixed(4)),
        },
      },
      position: {
        x: Number(rangeMid(b.x).toFixed(4)),
        y: Number(rangeMid(b.y).toFixed(4)),
        z: Number(rangeMid(b.z).toFixed(4)),
      },
    })
  }
  for (const c of bp.cylinders) {
    changes.push({
      action: 'add_primitive',
      nodeId: c.id,
      name: c.label,
      primitive: {
        kind: 'CylinderGeometry',
        parameters: {
          radiusTop: c.r,
          radiusBottom: c.r,
          height: Number(rangeLen(c.y).toFixed(4)),
          radialSegments: 12,
        },
      },
      position: { x: c.x, y: Number(rangeMid(c.y).toFixed(4)), z: c.z },
    })
  }
  for (const a of bp.actors) {
    changes.push({
      action: 'add_library',
      nodeId: a.id,
      name: a.label,
      kind: 'characters',
      libraryId: a.libraryId,
      position: { x: a.x, y: 0, z: a.z },
      rotation: { y: a.yaw },
    })
  }
  if (includeStaging) {
    const sg = stagingCamera(stagingBp || bp, { aspect })
    if (sg) {
      changes.push({ action: 'add_camera', nodeId: sg.nodeId, name: sg.name, presetId: sg.presetId, view: sg.view, fov: sg.fov })
    }
  }
  if (includeOverview) {
    const ov = overviewCamera(bp, { aspect, fov: overviewFov })
    if (ov) {
      changes.push({
        action: 'add_camera',
        nodeId: ov.nodeId,
        name: ov.name,
        presetId: ov.presetId,
        view: ov.view,
        fov: ov.fov,
      })
    }
  }
  return changes
}

/**
 * 按构建阶段挑选蓝图部件：set（墙 / 开口 / 道具）与 cast（人物）分开下。
 * 代表帧必须在无人物时渲，所以先 `--no-actors` 建 set，渲完再 `--only-actors` 加 cast。
 */
export function selectBlueprintParts(bp, { set = true, actors = true } = {}) {
  return {
    ...bp,
    boxes: set ? bp.boxes : [],
    cylinders: set ? bp.cylinders : [],
    actors: actors ? bp.actors : [],
  }
}

/** 焦段（mm，全画幅 24mm 高）→ 垂直 fov（度）。与 lib/cam.js 同一口径。 */
export function lensToFov(lens) {
  const f = Number(lens)
  if (!Number.isFinite(f) || f <= 0) return 40
  const fov = (2 * Math.atan(12 / f) * 180) / Math.PI
  return Math.min(120, Math.max(12, Math.round(fov * 100) / 100))
}

/** 蓝图里的地标 / 演员 / 道具 → lookAt 点。 */
function stageTarget(bp, spec) {
  if (spec?.kind === 'pos') return { x: spec.pos[0], y: spec.pos[1], z: spec.pos[2] }
  if (spec?.kind === 'id') {
    const b = bp.boxes.find((x) => x.id === spec.id)
    if (b) return { x: rangeMid(b.x), y: rangeMid(b.y), z: rangeMid(b.z) }
    const c = bp.cylinders.find((x) => x.id === spec.id)
    if (c) return { x: c.x, y: rangeMid(c.y), z: c.z }
    const a = bp.actors.find((x) => x.id === spec.id)
    if (a) return { x: a.x, y: 1.0, z: a.z }
  }
  const fp = sceneFootprint(bp)
  return fp ? { x: fp.cx, y: 1.4, z: fp.cz } : { x: 0, y: 1.4, z: 0 }
}

/**
 * 代表帧机位（staging）：本场主景别的定场视图，无运镜、无人物。
 * 只在蓝图给了 staging 时返回；用来渲场景卡的 i2i 源，**不是**某一镜的故事机位，
 * 也**不是**鸟瞰（鸟瞰只做 layout_overview）。
 */
export function stagingCamera(bp, { aspect = 16 / 9, cameraId = 'cam-staging' } = {}) {
  const st = bp.staging
  if (!st) return null
  const fov = st.fov !== null && st.fov !== undefined ? st.fov : lensToFov(st.lens ?? 50)
  const target = stageTarget(bp, st.lookAt)
  const fp = sceneFootprint(bp)
  const v = (Math.min(Math.max(fov, 12), 120) * Math.PI) / 180
  const halfTanH = Math.tan(v / 2) * Math.max(0.2, aspect)
  const width = fp ? fp.width : 6
  const depth = fp ? fp.depth : 6
  const dW = (width / 2) / Math.max(0.01, halfTanH)
  const dD = (depth / 2) / Math.max(0.01, Math.tan(v / 2))
  const fitDistance = Math.max(1.2, 1.15 * Math.max(dW, dD))
  let pos
  if (st.from?.kind === 'xz') {
    pos = { x: st.from.x, y: st.height, z: st.from.z }
  } else {
    const dirMap = {
      n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0],
      ne: [Math.SQRT1_2, -Math.SQRT1_2], nw: [-Math.SQRT1_2, -Math.SQRT1_2],
      se: [Math.SQRT1_2, Math.SQRT1_2], sw: [-Math.SQRT1_2, Math.SQRT1_2],
    }
    const d = dirMap[st.from?.dir || 's']
    const cx = fp ? fp.cx : target.x
    const cz = fp ? fp.cz : target.z
    pos = { x: Number((cx + d[0] * fitDistance).toFixed(3)), y: st.height, z: Number((cz + d[1] * fitDistance).toFixed(3)) }
  }
  return {
    nodeId: cameraId,
    name: 'staging · 本场主景别',
    presetId: 'forty-five',
    role: 'staging',
    view: { mode: 'world', position: { x: Number(pos.x.toFixed(3)), y: Number(pos.y.toFixed(3)), z: Number(pos.z.toFixed(3)) }, target: { x: Number(target.x.toFixed(3)), y: Number(target.y.toFixed(3)), z: Number(target.z.toFixed(3)) } },
    fov: Math.min(Math.max(fov, 12), 120),
    derived: { distance: Number(Math.hypot(pos.x - target.x, pos.z - target.z).toFixed(3)), note: st.note, lens: st.lens },
  }
}

/** 场景指纹：document get 的 {sceneSequence, document, fcurves} → sha256（用于批准 / 重渲判定）。 */
export function documentFingerprint(docJson) {
  const body = JSON.stringify({
    sceneSequence: docJson?.sceneSequence ?? null,
    document: docJson?.document ?? null,
    fcurves: docJson?.fcurves ?? null,
  })
  return createHash('sha256').update(body).digest('hex')
}

/** 蓝图里的演员姿势 → `pose batch` 的 items（没写 pose 的跳过）。 */
export function posesFromBlueprint(bp) {
  return bp.actors.filter((a) => a.pose).map((a) => ({ nodeId: a.id, poseId: a.pose }))
}

/**
 * 把一堆相机变更 + 运镜烘焙配置整理成「每镜一份」的执行计划。
 * cameras: [{shotId, camera, motion, derived, warnings}]（由 lib/cam.js toTopview 产出）
 */
export function planCameras(cameraList) {
  return cameraList.map((c) => ({
    shotId: c.shotId,
    addCamera: {
      action: 'add_camera',
      nodeId: c.camera.nodeId,
      name: c.camera.name,
      presetId: c.camera.presetId,
      view: c.camera.view,
      fov: c.camera.fov,
    },
    bake: c.motion,
    warnings: c.warnings || [],
  }))
}
