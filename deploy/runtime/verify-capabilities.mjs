#!/usr/bin/env node
// verify-capabilities.mjs — 按「图里真实的 class_type」核对能力 × 节点
// 用法：node verify-capabilities.mjs --repo /root/dsh-short-video-studio [--comfy http://127.0.0.1:8188|--static]
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) : d }
const REPO = arg('repo', '/root/dsh-short-video-studio')
const COMFY = arg('comfy', '')
const STATIC = !!arg('static', false)
const COMFY_NODES = '/root/ComfyUI/custom_nodes'
const WHITELIST = new Set(['OpenH3SaveRefinedLatent'])   // 旁路可选，runner 会摘除
const PKG = [
  [/^MiniMaxH3MotionContext/, 'ComfyUI-H3-Motion-Context'],
  [/^(MinimaxH3LatentUpscaler3DRefineHandoff|LatentUpscaleModelLoader)$/, 'Comfyui_Minimax_h3_latent_Upscaler'],
  [/^OpenH3/, 'ComfyUI-Open-H3-Regenerate'],
  [/^MiniMaxH3PDDAcc/, 'ComfyUI-MiniMax-H3-PDD-Acc'],
  [/^SolAttn/, 'ComfyUI-SolAttn-Ampere'],
]
const pkgOf = (cls) => (PKG.find(([re]) => re.test(cls)) || [null, null])[1]

const caps = new Map()
const dir = join(REPO, 'workflows')
if (!existsSync(dir)) { console.error(`no workflows dir: ${dir}`); process.exit(2) }
for (const f of readdirSync(dir)) {
  if (!f.endsWith('.json')) continue
  let m; try { m = JSON.parse(readFileSync(join(dir, f), 'utf8')) } catch { continue }
  const cap = m.capability || '?'
  if (!caps.has(cap)) caps.set(cap, { tiers: new Set(), classes: new Set() })
  const c = caps.get(cap)
  if (m.tier) c.tiers.add(m.tier)
  for (const node of Object.values(m.graph || {})) if (node && node.class_type) c.classes.add(node.class_type)
}

const missingPkg = (pkg) => pkg && !existsSync(join(COMFY_NODES, pkg))
async function probe(cls) {
  const r = await fetch(`${COMFY.replace(/\/$/, '')}/object_info/${encodeURIComponent(cls)}`, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) return false
  const j = await r.json().catch(() => null)
  return !!j && typeof j === 'object' && Object.keys(j).length > 0
}
let fail = 0
for (const cap of [...caps.keys()].sort()) {
  const { tiers, classes } = caps.get(cap)
  const checks = []
  for (const cls of [...classes].sort()) {
    if (WHITELIST.has(cls)) continue
    const pkg = pkgOf(cls)
    let ok = true, why = ''
    if (STATIC) {
      if (pkg) { ok = !missingPkg(pkg); why = ok ? '' : `缺包 ${pkg}` }
    } else if (COMFY) {
      ok = await probe(cls); why = ok ? '' : '节点未注册'
    }
    if (!ok) checks.push(`${cls}${why ? ` (${why})` : ''}`)
  }
  if (checks.length) fail++
  const tierStr = [...tiers].sort().join('/') || '-'
  console.log(`${checks.length ? 'FAIL' : ' OK '}  ${cap.padEnd(24)} tiers=${tierStr.padEnd(22)} classes=${String(classes.size).padStart(2)}  ${checks.join('; ')}`)
}
const DECLARED = ['image.text2image','image.image2image','image.crop','video.text2video','video.image2video','video.reference2video','video.upscale','video.interpolate','video.regenerate','image.from_video','audio.tts','audio.music']
const noBuiltin = DECLARED.filter((c) => !caps.has(c))
if (noBuiltin.length) console.log(`INFO  无内置清单（不承诺）：${noBuiltin.join(', ')}`)
if (!STATIC && !COMFY) { console.log('INFO  静态模式（--static）或指定 --comfy 才能探测节点注册'); }
process.exit(fail ? 1 : 0)
