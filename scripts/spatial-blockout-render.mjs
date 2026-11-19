#!/usr/bin/env node
/**
 * scripts/spatial-blockout-render.mjs — P1 原型：灰盒 → 每镜相机静帧
 *
 * 用途：验证「同一套 3D 几何 + 每镜世界坐标相机 → RenderMesh 出图」这条链，
 * 而不是“再生成一张 2D 卡”。输出是**结构参考**，不是最终画面。
 *
 * 链路（ComfyUI）：
 *   upload OBJ → Load3DAdvanced → Get3DComponents → CreateCameraInfo(look_at)
 *   → RenderMesh(mode=auto) → SaveImage
 *
 * 用法：
 *   node scripts/spatial-blockout-render.mjs [--obj scripts/fixtures/spatial/greybox.obj]
 *     [--out /tmp/blockout] [--base-url http://localhost:8188]
 *     [--width 832] [--height 480] [--mode auto] [--cameras cameras.json]
 *
 * 注意：
 *  - 这是**原型**：直接调 ComfyUI API，不经过 comfy_render 能力注册表；
 *  - 需要 ComfyUI 已启动，且 3D 节点（Load3DAdvanced/Get3DComponents/RenderMesh）可用；
 *  - 输出不含控制条件（H3 Fun-ControlNet / Wan Fun / VACE / Uni3C 仍需权重/patch）。
 *  - 相机 JSON：[{ "name": "...", "pos": [x,y,z], "target": [x,y,z], "fov": 35 }, ...]
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => {
    if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true'])
    return acc
  }, []),
)
const baseUrl = String(args['base-url'] || 'http://localhost:8188').replace(/\/+$/, '')
const objPath = resolve(args.obj || 'scripts/fixtures/spatial/greybox.obj')
const outDir = resolve(args.out || '/tmp/blockout-render')
const width = Number(args.width || 832)
const height = Number(args.height || 480)
const mode = String(args.mode || 'auto')
const prefix = String(args.prefix || 'blockout')

const defaultCameras = [
  { name: 'plan', pos: [0, 10, 7], target: [0, 0, -2], fov: 45 },
  { name: 'wide', pos: [8, 4, 9], target: [0, 1.2, -2], fov: 40 },
  { name: 'inside', pos: [0, 1.6, 0.5], target: [0, 1.6, -5], fov: 35 },
  { name: 'outside', pos: [0, 1.6, -7], target: [0, 1.6, -3], fov: 35 },
]
let cameras = defaultCameras
if (args.cameras) {
  const raw = JSON.parse(await readFile(resolve(String(args.cameras)), 'utf8'))
  if (!Array.isArray(raw) || !raw.length) throw new Error('--cameras 必须是非空数组')
  cameras = raw.map((c, i) => {
    if (!Array.isArray(c.pos) || c.pos.length !== 3 || !Array.isArray(c.target) || c.target.length !== 3) {
      throw new Error(`camera[${i}] 需要 pos/target 三元数组`)
    }
    return { name: String(c.name || `cam${i}`), pos: c.pos.map(Number), target: c.target.map(Number), fov: Number(c.fov || 35) }
  })
}

await mkdir(outDir, { recursive: true })
const objBuf = await readFile(objPath)
const remoteName = `spatial-${Date.now()}-${basename(objPath, extname(objPath))}${extname(objPath) || '.obj'}`

// 1) 上传 OBJ 到 ComfyUI input/3d
const fd = new FormData()
fd.append('image', new Blob([objBuf], { type: 'application/octet-stream' }), remoteName)
fd.append('type', 'input')
fd.append('subfolder', '3d')
fd.append('overwrite', 'true')
const upRes = await fetch(baseUrl + '/upload/image', { method: 'POST', body: fd })
if (!upRes.ok) throw new Error(`上传失败 HTTP ${upRes.status}: ${await upRes.text()}`)
const up = await upRes.json()
const modelFile = (up.subfolder ? up.subfolder + '/' : '') + up.name
console.log(`uploaded ${objPath} -> ${modelFile}`)

// 2) 组装工作流：一个 mesh，多相机，各 SaveImage
const prompt = {
  1: { class_type: 'Load3DAdvanced', inputs: { model_file: modelFile, viewport_state: {}, width: 512, height: 512 } },
  2: { class_type: 'Get3DComponents', inputs: { model_3d: ['1', 0] } },
}
let id = 3
const wants = []
for (const c of cameras) {
  const camId = String(id++)
  const renderId = String(id++)
  const saveId = String(id++)
  prompt[camId] = {
    class_type: 'CreateCameraInfo',
    inputs: {
      mode: 'look_at',
      'mode.position_x': c.pos[0], 'mode.position_y': c.pos[1], 'mode.position_z': c.pos[2],
      target_x: c.target[0], target_y: c.target[1], target_z: c.target[2],
      roll: 0, fov: c.fov, zoom: 1, camera_type: 'perspective',
    },
  }
  prompt[renderId] = {
    class_type: 'RenderMesh',
    inputs: { mesh: ['2', 0], mode, width, height, background: '#202020', camera_info: [camId, 0] },
  }
  prompt[saveId] = { class_type: 'SaveImage', inputs: { images: [renderId, 0], filename_prefix: `${prefix}/${c.name}` } }
  wants.push({ name: c.name, nodeId: saveId })
}
const submit = await fetch(baseUrl + '/prompt', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ prompt, client_id: 'spatial-blockout-' + randomUUID() }),
})
if (!submit.ok) throw new Error(`提交失败 HTTP ${submit.status}: ${await submit.text()}`)
const { prompt_id: promptId } = await submit.json()
console.log(`prompt_id=${promptId}; rendering ${cameras.length} cameras...`)

// 3) 轮询 history
const deadline = Date.now() + Number(args.timeout || 120000)
let entry
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1200))
  const h = await (await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`)).json()
  entry = h[promptId]
  if (entry?.status?.status_str === 'success' || entry?.status?.status_str === 'error') break
}
if (!entry) throw new Error('超时：ComfyUI 没有返回 history')
if (entry.status?.status_str !== 'success') {
  throw new Error(`渲染失败：${JSON.stringify(entry.status || {}).slice(0, 1200)}`)
}

// 4) 下载输出
const outputs = entry.outputs || {}
const results = []
for (const w of wants) {
  const images = outputs[w.nodeId]?.images || []
  for (const img of images) {
    const url = `${baseUrl}/view?filename=${encodeURIComponent(img.filename)}&subfolder=${encodeURIComponent(img.subfolder || '')}&type=${encodeURIComponent(img.type || 'output')}`
    const buf = Buffer.from(await (await fetch(url)).arrayBuffer())
    const file = join(outDir, `${w.name}.png`)
    await writeFile(file, buf)
    results.push({ name: w.name, file, filename: img.filename, subfolder: img.subfolder })
  }
}
const summary = {
  ok: true, obj: objPath, modelFile, promptId,
  cameraSheet: cameras.map((c) => ({ name: c.name, pos: c.pos, target: c.target, fov: c.fov })),
  outputs: results,
  note: '仅渲染静帧参考；未接控制条件（H3 Fun-ControlNet / Wan Fun / VACE / Uni3C 仍需权重/patch）。',
}
await writeFile(join(outDir, 'render-summary.json'), JSON.stringify(summary, null, 2))
console.log(JSON.stringify(summary, null, 2))
