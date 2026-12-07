#!/usr/bin/env node
/**
 * scripts/spatial-h3-control-test.mjs — P1 原型：灰盒 Canny → H3 Fun-ControlNet
 *
 * 链路：
 *   upload Canny → LoadImage → RepeatImageBatch(length)
 *   → ModelPatchLoader(H3 Fun-ControlNet patch)
 *   → MiniMaxH3FunControlNetApply(control_video)
 *   → H3 ref2v 图（text-to-video，无 ref_images）→ SaveVideo
 *
 * 用法：
 *   node scripts/spatial-h3-control-test.mjs --canny /tmp/blockout-render/canny_wide.png \
 *     [--out /tmp/h3-control] [--prompt "..."] [--steps 8] [--length 124] [--strength 1.0]
 *
 * 注意：这是原型，直接调 ComfyUI /prompt；插件 comfy_generate_video 还没有 control_video 入参。
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => {
  if (x.startsWith('--')) a.push([x.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true'])
  return a
}, []))
if (!args.canny) {
  console.error('用法：node scripts/spatial-h3-control-test.mjs --canny <canny.png> [--out /tmp/h3-control] [--prompt "..."]')
  process.exit(2)
}
const baseUrl = String(args['base-url'] || 'http://localhost:8188').replace(/\/+$/, '')
const outDir = resolve(args.out || '/tmp/h3-control')
const width = Number(args.width || 832)
const height = Number(args.height || 480)
const length = Number(args.length || 124)
const steps = Number(args.steps || 8)
const strength = Number(args.strength || 1.0)
const seed = Number(args.seed || 7701)
const prompt = String(args.prompt || 'A moonlit abandoned Chinese temple courtyard at night: a pale plaster wall with a square carved-stone lattice window; a low grey brick short wall in front; a small overgrown yard with bamboo and mossy stone; worn stone steps on the left; cool moonlight, deep blue sky, faint silver mist. No people, no text, no subtitles.')
const patch = String(args.patch || 'minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors')
const manifestPath = resolve(args.manifest || 'workflows/minimax-h3-ref2v-balanced.json')

await mkdir(outDir, { recursive: true })
const cannyBuf = await readFile(resolve(String(args.canny)))
const remote = `p1-control-${Date.now()}-${basename(String(args.canny))}`
const fd = new FormData()
fd.append('image', new Blob([cannyBuf], { type: 'image/png' }), remote)
fd.append('type', 'input')
fd.append('overwrite', 'true')
const up = await fetch(baseUrl + '/upload/image', { method: 'POST', body: fd })
if (!up.ok) throw new Error(`上传 Canny 失败 HTTP ${up.status}: ${await up.text()}`)
const upJson = await up.json()
const imageName = (upJson.subfolder ? upJson.subfolder + '/' : '') + upJson.name
console.log(`uploaded ${args.canny} -> ${imageName}`)

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const g = JSON.parse(JSON.stringify(manifest.graph))
const assets = {
  unet: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
  clip: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  vae: 'minimax_h3_video_vae_int8_convrot.safetensors',
  audio_vae: 'minimax_h3_audio_vae_fp32.safetensors',
}
for (const n of Object.values(g)) {
  for (const [k, v] of Object.entries(n.inputs || {})) {
    if (v === '$assets.unet') n.inputs[k] = assets.unet
    else if (v === '$assets.clip') n.inputs[k] = assets.clip
    else if (v === '$assets.vae') n.inputs[k] = assets.vae
    else if (v === '$assets.audio_vae') n.inputs[k] = assets.audio_vae
  }
}
g['2'].inputs.model = ['20', 0]
g['5'].inputs.prompt = prompt
g['5'].inputs.width = width
g['5'].inputs.height = height
g['5'].inputs.length = length
g['6'].inputs.noise_seed = seed
g['9'].inputs.steps = steps
g['12'].inputs.fps = 24
g['13'].inputs.filename_prefix = 'p1-control/canny-static'
g['20'] = { class_type: 'MiniMaxH3FunControlNetApply', inputs: { model: ['1', 0], model_patch: ['21', 0], vae: ['4', 0], strength, start_percent: 0, end_percent: 1, control_video: ['23', 0] } }
g['21'] = { class_type: 'ModelPatchLoader', inputs: { name: patch } }
g['22'] = { class_type: 'LoadImage', inputs: { image: imageName } }
g['23'] = { class_type: 'RepeatImageBatch', inputs: { image: ['22', 0], amount: length } }

const submit = await fetch(baseUrl + '/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: g, client_id: 'p1-control-' + randomUUID() }) })
if (!submit.ok) throw new Error(`提交失败 HTTP ${submit.status}: ${await submit.text()}`)
const { prompt_id: promptId } = await submit.json()
console.log(`prompt_id=${promptId}; waiting...`)
const deadline = Date.now() + Number(args.timeout || 600000)
let entry
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 3000))
  const h = await (await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`)).json()
  entry = h[promptId]
  if (entry?.status?.status_str === 'success' || entry?.status?.status_str === 'error') break
}
if (!entry) throw new Error('超时：没有 history')
if (entry.status?.status_str !== 'success') throw new Error('渲染失败：' + JSON.stringify(entry.status || {}).slice(0, 1500))
const outs = entry.outputs || {}
const video = Object.values(outs).flatMap((o) => o.images || o.videos || []).find((x) => /\.(mp4|webm|mov)$/i.test(x.filename || ''))
if (!video) throw new Error('没有视频输出：' + JSON.stringify(outs).slice(0, 1000))
const url = `${baseUrl}/view?filename=${encodeURIComponent(video.filename)}&subfolder=${encodeURIComponent(video.subfolder || '')}&type=${encodeURIComponent(video.type || 'output')}`
const buf = Buffer.from(await (await fetch(url)).arrayBuffer())
const file = join(outDir, 'h3-control.mp4')
await writeFile(file, buf)
console.log(JSON.stringify({ ok: true, promptId, file, video, prompt, length, steps, strength }, null, 2))
