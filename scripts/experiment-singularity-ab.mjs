// scripts/experiment-singularity-ab.mjs — Minimax-h3_Singularity（融合微调 checkpoint）vs 官方 base 的单镜 A/B。
//
// 目的：把「换 base」这一个变量单独拎出来量。工作流其余部分完全不变（同 seed / 同 prompt / 同参考图 /
//       同采样配方），只把 assets.unet 换掉：
//   A base-qual   官方 base + quality（20 步 / 1344×768 / 无 LoRA）
//   B sing-qual   Singularity + quality（同配方）
//   C base-fast   官方 base + fast（4 步 turbo / 832×480）
//   D sing-fast   Singularity + fast（同配方，验加速件兼容）
//
// 为什么要 4 臂：Singularity 的 model card 官方推荐加速件是 `minimax_h3_ref2v_turbo_4step_v0.1`（本项目 fast 档在用的
// 那一支），所以「换 base 但保留加速」应当成立；本脚本用 C/D 两臂证伪或证实它。
//
// 指标口径见 docs/research/singularity-h3-ab.md：Laplacian 方差（含噪/去噪两版）、FFT 高频占比、
// 高光/暗部截断比例、相邻帧运动量、音轨 RMS/峰值。**跨臂只在同分辨率内可比**（Laplacian 随像素密度变化）。
//
// 前置：ComfyUI 可达（默认 http://localhost:8188）；Singularity 权重放在 models/diffusion_models/。
//       参考图走 /upload/image 上传，文件名固定，不污染既有 input。
//
// 用法：
//   node scripts/experiment-singularity-ab.mjs --dry                     # 只编译四臂，不提交
//   node scripts/experiment-singularity-ab.mjs --arms=A,B,C,D            # 四臂全跑
//   node scripts/experiment-singularity-ab.mjs --arms=A,B --seed=777777  # 换 seed 做方差
// 参数：--arms --seed --length(124) --out-dir --comfy --dry --ref-character --ref-scene
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildGraphFromManifest, validateManifest } from '../lib/manifest.js'

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=')
  return [k, v === undefined ? true : v]
}))

const COMFY = String(args.comfy || 'http://localhost:8188')
const OUT = String(args['out-dir'] || join(REPO, 'experiment-out/singularity-ab'))
const SEED = Number(args.seed || 20261110)
const LENGTH = Number(args.length || 124)
const SINGULARITY = 'Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors'
mkdirSync(OUT, { recursive: true })

// 六段式 H3 prompt（与 h3-prompt-writing skill 同构）；刻意包含：中远景 → 走近 → 收成中景的运镜、
// 明确的光比与环境音，用来同时观察「远景脸/清晰度/运动/音频」四项。
const PROMPT = `id="x1"
subject_definitions:
<Subject 1> is the man in <Picture 1>: a young East Asian man with long black hair half-tied with a silver ornament, fair skin, wearing layered white silk hanfu robes with subtle embroidered patterns and a wide sash, white cloth boots, calm expression.
<Subject 2> is the environment in <Picture 2>: a misty limestone river canyon at sunrise, calm green water, low fog drifting over the surface, dark pine trees, a small wooden pavilion with upturned eaves on the right cliff, red ornamental grass in the near foreground.
summary:
A cinematic CG medium-long shot of <Subject 1> walking slowly along the rocky riverbank of <Subject 2> at sunrise, mist drifting around his legs, he pauses and looks toward the camera.
retention_analysis:
Preserve the face, hairstyle, white layered robe design and belt of <Subject 1>; preserve the river, fog, cliffs, pavilion and red grass layout of <Subject 2>. Keep lighting direction from the low sun on the left.
detailed_description:
Cinematic CG, film-quality rendering, photorealistic materials, natural volumetric lighting, warm low sun with cool mist contrast, shallow depth of field, subtle lens breathing, fine film grain. Camera: slow dolly-in following <Subject 1> from a medium-long distance; he walks three steps toward the camera, robe hem and hair moving naturally in the wind, he slows, turns his head slightly toward the lens, mist wisps cross the foreground. No cuts, no camera jumps, continuous take.
overall_soundscape:
Gentle river water lapping against stones, soft wind through reeds, distant birds, faint footsteps on wet gravel, cloth rustle.
non_diegetic_music:
Low sustained strings, sparse, slowly swelling, restrained and contemplative.`

const COMMON = { prompt: PROMPT, length: LENGTH, seed: SEED, fps: 24 }
const ARMS = {
  A: { name: 'base-qual', wf: 'minimax-h3-ref2v-quality.json', mode: 'quality', w: 1344, h: 768, steps: 20, unet: null },
  B: { name: 'sing-qual', wf: 'minimax-h3-ref2v-quality.json', mode: 'quality', w: 1344, h: 768, steps: 20, unet: SINGULARITY },
  C: { name: 'base-fast', wf: 'minimax-h3-ref2v-fast.json', mode: 'fast', w: 832, h: 480, steps: 4, unet: null },
  D: { name: 'sing-fast', wf: 'minimax-h3-ref2v-fast.json', mode: 'fast', w: 832, h: 480, steps: 4, unet: SINGULARITY },
}

async function uploadImage (localPath, name) {
  const fd = new FormData()
  fd.append('image', new Blob([readFileSync(localPath)], { type: 'image/png' }), name)
  fd.append('overwrite', 'true')
  const r = await fetch(`${COMFY}/upload/image`, { method: 'POST', body: fd })
  if (!r.ok) throw new Error(`upload ${name} ${r.status}: ${await r.text()}`)
  return (await r.json()).name
}

function compile (arm, refs) {
  const m = JSON.parse(readFileSync(join(REPO, 'workflows', arm.wf), 'utf8'))
  const v = validateManifest(m, m.id)
  if (!v.ok) throw new Error('manifest invalid: ' + v.errors.join('; '))
  return buildGraphFromManifest(m, {
    ...COMMON, mode: arm.mode, width: arm.w, height: arm.h, steps: arm.steps, refs,
    prefix: `sing-ab/${arm.name}-s${SEED}`,
    ...(arm.unet ? { assetOverrides: { unet: arm.unet } } : {}),
  })
}

async function submit (graph) {
  const r = await fetch(`${COMFY}/prompt`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: 'sing-ab' }),
  })
  const j = await r.json()
  if (!r.ok) throw new Error(`prompt rejected ${r.status}: ${JSON.stringify(j).slice(0, 800)}`)
  return j.prompt_id
}

async function poll (id, t0) {
  for (;;) {
    const h = await (await fetch(`${COMFY}/history/${id}`)).json()
    if (h[id]) return { entry: h[id], wall: (Date.now() - t0) / 1000 }
    await new Promise((r) => setTimeout(r, 5000))
  }
}

function outputsOf (entry) {
  const files = []
  for (const [nid, o] of Object.entries(entry.outputs || {})) {
    for (const [kind, arr] of Object.entries(o)) {
      if (!Array.isArray(arr)) continue
      for (const f of arr) if (f && f.filename) files.push({ nid, kind, ...f })
    }
  }
  return files
}

const which = args.arms ? String(args.arms).split(',') : Object.keys(ARMS)
const refs = ['sing-ref-character.png', 'sing-ref-scene.png']
if (!args.dry) {
  await uploadImage(join(REPO, '.dsh-assets/images/character-546e89f81d8c8d3c.png'), refs[0])
  await uploadImage(join(REPO, '.dsh-assets/images/scene-90d53096e6a30af1.png'), refs[1])
  console.log('refs uploaded:', refs.join(', '))
}

const report = []
for (const key of which) {
  const arm = ARMS[key]
  const graph = compile(arm, refs)
  const loras = Object.values(graph).filter((n) => n.class_type === 'LoraLoaderModelOnly').length
  const unet = Object.values(graph).find((n) => n.class_type === 'UNETLoader')?.inputs.unet_name
  console.log(`\n=== arm ${key} ${arm.name} | unet=${unet} | loras=${loras} | ${arm.w}x${arm.h} steps=${arm.steps} nodes=${Object.keys(graph).length}`)
  if (args.dry) { console.log(JSON.stringify(graph).slice(0, 300)); continue }

  const t0 = Date.now()
  const id = await submit(graph)
  console.log('  submitted', id)
  const { entry, wall } = await poll(id, t0)
  const ms = entry.status?.messages || []
  const st = ms.find((x) => x[0] === 'execution_start')?.[1]?.timestamp
  const en = ms.find((x) => x[0] === 'execution_success')?.[1]?.timestamp
  const exec = st && en ? (en - st) / 1000 : null
  const files = outputsOf(entry)
  console.log(`  done: exec=${exec ? exec.toFixed(1) : '?'}s wall=${wall.toFixed(1)}s | ${files.map((f) => f.filename).join(' ')}`)

  const mp4 = files.find((f) => /\.mp4$/i.test(f.filename))
  if (mp4) {
    const q = new URLSearchParams({ filename: mp4.filename, subfolder: mp4.subfolder || '', type: mp4.type || 'output' })
    const r = await fetch(`${COMFY}/view?${q}`)
    writeFileSync(join(OUT, `${key}-${arm.name}-s${SEED}.mp4`), Buffer.from(await r.arrayBuffer()))
    console.log('  saved', join(OUT, `${key}-${arm.name}-s${SEED}.mp4`))
  }
  report.push({ arm: key, name: arm.name, seed: SEED, unet, loras, execSeconds: exec, wallSeconds: Math.round(wall), files: files.map((f) => f.filename) })
  writeFileSync(join(OUT, `report-s${SEED}.json`), JSON.stringify(report, null, 2))
}
console.log('\nreport:', join(OUT, `report-s${SEED}.json`))
