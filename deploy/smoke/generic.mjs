import { loadBuiltinManifests, buildGraphFromManifest } from '/root/.dsh/profiles/web/node_modules/dsh-short-video-studio/lib/manifest.js'
const WF = '/root/.dsh/profiles/web/node_modules/dsh-short-video-studio/workflows'
const COMFY = process.env.COMFY || 'http://127.0.0.1:8188'
const MID = process.env.MID
const { manifests } = loadBuiltinManifests(WF)
const m = manifests.find((x) => x.id === MID)
if (!m) { console.error('manifest not found', MID); process.exit(2) }
const mode = process.env.MODE || (m.modes ? Object.keys(m.modes)[0] : null)
const graph = buildGraphFromManifest(m, { mode })
const res = m.resolution?.default
const defPair = Array.isArray(res) ? res : (res && mode && Array.isArray(res[mode]) ? res[mode] : null)
const W = Number(process.env.W || 0) || (defPair ? defPair[0] : 1024)
const H = Number(process.env.H || 0) || (defPair ? defPair[1] : 1024)
const LEN = Number(process.env.LENGTH || 56)
const STEPS = Number(process.env.STEPS || 0) || (m.modes?.[mode]?.steps) || undefined
const V = { prompt: process.env.PROMPT || 'a red fox running through snow, cinematic', width: W, height: H, length: LEN, seed: Number(process.env.SEED || 1234), steps: STEPS, fps: 24, prefix: process.env.PREFIX || ('svs-' + MID) }
for (const [k, spec] of Object.entries(m.params || {})) {
  if (spec.inject !== 'scalar') continue
  const n = spec.to?.node, f = spec.to?.field
  if (!n || !f || !graph[n]) continue
  let v = V[k]
  if (v === undefined) v = spec.default
  if (v === undefined) continue
  graph[n].inputs[f] = v
}
console.log(`[${MID}] mode=${mode} ${W}x${H} steps=${STEPS} nodes=${Object.keys(graph).length}`)
const r = await fetch(`${COMFY}/prompt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: 'svs-smoke' }) })
const j = await r.json()
if (!r.ok) { console.error('submit failed', r.status, JSON.stringify(j).slice(0, 500)); process.exit(1) }
console.log('prompt_id', j.prompt_id)
const t0 = Date.now()
for (;;) {
  await new Promise((s) => setTimeout(s, 3000))
  const h = await (await fetch(`${COMFY}/history/${j.prompt_id}`)).json()
  if (h[j.prompt_id]) {
    const st = h[j.prompt_id].status || {}
    console.log('done', ((Date.now() - t0) / 1000).toFixed(1) + 's', 'status', st.status_str)
    if (st.status_str !== 'success') console.log('messages', JSON.stringify(st.messages).slice(0, 600))
    console.log('outputs', JSON.stringify(h[j.prompt_id].outputs))
    process.exit(st.status_str === 'success' ? 0 : 1)
  }
  if (Date.now() - t0 > 900000) { console.error('timeout'); process.exit(3) }
}
