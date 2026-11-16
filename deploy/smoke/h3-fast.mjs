import { loadBuiltinManifests, buildGraphFromManifest } from '/root/.dsh/profiles/web/node_modules/dsh-short-video-studio/lib/manifest.js'
const WF = '/root/.dsh/profiles/web/node_modules/dsh-short-video-studio/workflows'
const COMFY = process.env.COMFY || 'http://127.0.0.1:8188'
const MID = process.env.MID || 'minimax-h3-ref2v-fast'
const LENGTH = Number(process.env.LENGTH || 56)
const { manifests, errors } = loadBuiltinManifests(WF)
if (errors?.length) console.log('manifest errors:', errors.length)
const m = manifests.find((x) => x.id === MID)
if (!m) { console.error('manifest not found', MID); process.exit(2) }
const graph = buildGraphFromManifest(m, { mode: 'fast' })
const set = (n, f, v) => { if (!graph[n]) throw new Error('no node ' + n); graph[n].inputs[f] = v }
set('5', 'prompt', process.env.PROMPT || 'a red fox running through snow, cinematic, soft light')
set('5', 'width', 832); set('5', 'height', 480); set('5', 'length', LENGTH)
set('6', 'noise_seed', Number(process.env.SEED || 1234))
set('9', 'steps', 4)
set('12', 'fps', 24)
set('13', 'filename_prefix', 'svs-smoke')
console.log('nodes:', Object.keys(graph).length, '| lora nodes:', Object.values(graph).filter(n => /Lora/i.test(n.class_type)).length)
const r = await fetch(`${COMFY}/prompt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: 'svs-smoke' }) })
const j = await r.json()
if (!r.ok) { console.error('submit failed', r.status, JSON.stringify(j)); process.exit(1) }
console.log('prompt_id', j.prompt_id, 'queued', j.number)
const t0 = Date.now()
for (;;) {
  await new Promise((s) => setTimeout(s, 3000))
  const h = await (await fetch(`${COMFY}/history/${j.prompt_id}`)).json()
  if (h[j.prompt_id]) {
    const st = h[j.prompt_id].status || {}
    console.log('done in', ((Date.now() - t0) / 1000).toFixed(1) + 's', 'status', JSON.stringify(st).slice(0, 200))
    console.log('outputs', JSON.stringify(h[j.prompt_id].outputs))
    process.exit(0)
  }
  if (Date.now() - t0 > 600000) { console.error('timeout'); process.exit(3) }
}
