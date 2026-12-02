/**
 * 冒烟：参考区路由 + 抽卡重放（D8/D9/D10）
 *
 * 用假 ComfyUI 跑真路由，验证：
 *   ① GET  /canvas/node/<id>/refs —— 槽位解析、label、<Picture N> 对账；
 *   ② POST /canvas/node/<id>/refs —— 加/删只写 recipe，权限/形状/上限校验；
 *   ③ POST /canvas/node/<id>/version —— 切版本只换 media，recipe 跟着切回；
 *   ④ POST /canvas/node/<id>/generate —— **按 recipe 重放**：改提示词抽卡不再丢参考图。
 *
 * 用法：node scripts/smoke-ref-route.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
process.env.DSH_SVS_CONFIG = '/nonexistent/svs-smoke-config.json'
process.env.DSH_SVS_DRYRUN = '1'

const { startMockComfy } = await import('./lib/mock-comfy-core.mjs')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const out = mkdtempSync(join(tmpdir(), 'smoke-ref-route-out-'))
const mock = await startMockComfy({ out, quiet: true })
process.env.DSH_SVS_COMFY_URL = mock.url

const ws = mkdtempSync(join(tmpdir(), 'smoke-ref-route-ws-'))
const SID = 's1'
const canvasDir = join(ws, 'canvas', SID)
mkdirSync(canvasDir, { recursive: true })
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')
writeFileSync(join(canvasDir, 'f1.png'), PNG)
writeFileSync(join(canvasDir, 'f2.png'), PNG)
writeFileSync(join(canvasDir, 'clip_00001_.mp4'), Buffer.from('00000018667479706d703432', 'hex'))
writeFileSync(join(canvasDir, 'clip_00002_.mp4'), Buffer.from('00000018667479706d703432', 'hex'))
writeFileSync(join(canvasDir, 'voice.wav'), Buffer.from('RIFF....WAVEfmt ', 'ascii'))

const { apply, _internals } = await import('../lib/index.js')

const recipe = {
  dialectVersion: 1, capability: 'video.reference2video', type: 'r2v',
  ref_nodes: [`canvas/${SID}/f1.png`, 'img1'],
  first_frame_node: null, last_frame_node: null,
  audio_ref_nodes: [], ref_video_nodes: [], continuity_from: null,
  width: null, height: null, length: 124, tier: 'fast', shot_id: 'R01',
  ref_variant: null, prompt_contract: null, asset_kind: null, character: null, card_variant: null,
}
const project = {
  settings: { configured: false },
  approvals: {}, askLedger: [], datasets: {},
  nodes: [
    { id: 'img1', kind: 'image', title: '参考图 A', group: 'refs', media: `canvas/${SID}/f2.png`, params: {} },
    {
      id: 'clip1', kind: 'video', title: 'R01 片段', group: '⑦ 视频', media: `canvas/${SID}/clip_00001_.mp4`,
      params: {
        capability: 'video.reference2video', type: 'r2v', tier: 'fast', length: 124,
        prompt: 'ORIGINAL_PROMPT', ref_nodes: recipe.ref_nodes, recipe,
        meta: { planId: 'R01-1' }, shotId: 'R01',
        versions: [{ v: 1, media: `canvas/${SID}/clip_00001_.mp4`, at: 1, seed: 7, tier: 'fast', recipe }],
        currentVersion: 1,
      },
      createdAt: 1, updatedAt: 1, order: 10, status: 'ready',
    },
    {
      id: 'audio1', kind: 'audio', title: '声线样本', group: '⑦ 视频', media: `canvas/${SID}/voice.wav`,
      params: {}, createdAt: 1, updatedAt: 1, order: 12, status: 'ready',
    },
    {
      id: 'i2v1', kind: 'video', title: 'R02 转场', group: '⑦ 视频', media: `canvas/${SID}/clip_00002_.mp4`,
      params: {
        type: 'i2v', prompt: 'p', ref_nodes: [], recipe: { ...recipe, type: 'i2v', ref_nodes: [], first_frame_node: `canvas/${SID}/f1.png` },
        versions: [{ v: 1, media: `canvas/${SID}/clip_00002_.mp4`, at: 1 }], currentVersion: 1,
      },
      createdAt: 1, updatedAt: 1, order: 11, status: 'ready',
    },
  ],
}
writeFileSync(join(canvasDir, 'project.json'), JSON.stringify(project, null, 2))

const tools = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { tools.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(tools.map((t) => [t.name, t]))
const api = _internals.makeRoutes({ token: 'test-token', tools: T })
const wreg = { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] }

async function req(method, path, body) {
  const text = body === undefined ? '' : JSON.stringify(body)
  const q = `?sessionId=${SID}&workspaceId=w&token=test-token`
  const fakeReq = {
    method,
    headers: { 'x-dsh-svs-token': 'test-token' },
    url: `http://localhost${_internals.ROUTE_ROOT}/api${path}${q}`,
    async *[Symbol.asyncIterator]() { if (text) yield Buffer.from(text) },
  }
  const resp = { status: 0, body: null, headersSent: false }
  const fakeRes = {
    writeHead(status) { resp.status = status; this.headersSent = true },
    end(payload) { resp.body = payload ? JSON.parse(String(payload)) : null },
    destroy() {}, on() {}, write() {},
  }
  const url = new URL(fakeReq.url, 'http://localhost')
  try {
    await api.handleApi({ workspaceRegistry: wreg }, fakeReq, fakeRes, url)
  } catch (e) {
    resp.status = e?.status || 500
    resp.body = { error: e?.message || String(e) }
  }
  return resp
}
const load = () => JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8'))
const nodeOf = (id) => load().nodes.find((n) => n.id === id)

console.log('# 1 GET refs：槽位 + label + <Picture N> 对账')
{
  const r = await req('GET', '/canvas/node/clip1/refs')
  ok(r.status === 200 && r.body.ok, '返回 200', JSON.stringify(r.body).slice(0, 120))
  const slots = r.body.slots || []
  ok(slots.length === 2, '两条参考', String(slots.length))
  ok(slots[0].slot === 'ref_nodes' && slots[0].resolved?.media === `canvas/${SID}/f1.png`, '文件引用解析出 media')
  ok(slots[1].resolved?.label === '参考图 A', '节点引用 label 用节点标题', slots[1].resolved?.label)
  ok(r.body.pictureWarning === '', 'refs 数够时不报 <Picture N> 不匹配')
}

console.log('# 2 POST refs：加 / 删只写 recipe')
{
  const add = await req('POST', '/canvas/node/clip1/refs', { action: 'add', slot: 'ref_nodes', ref: `canvas/${SID}/f2.png` })
  ok(add.status === 200 && add.body.ok, '添加成功', JSON.stringify(add.body).slice(0, 120))
  let n = nodeOf('clip1')
  ok(n.params.recipe.ref_nodes.length === 3, 'recipe 记 3 条', JSON.stringify(n.params.recipe.ref_nodes))
  ok(n.params.ref_nodes.length === 3, '顶层 ref_nodes 同步', JSON.stringify(n.params.ref_nodes))
  ok(n.params.recipeDirty === true, 'recipeDirty 置位')
  ok(JSON.stringify(n.params.meta) === JSON.stringify({ planId: 'R01-1' }), 'meta 不受影响')

  const bad = await req('POST', '/canvas/node/clip1/refs', { action: 'add', slot: 'ref_nodes', ref: 'nope.png' })
  ok(bad.status === 400 && /裸文件名不接受/.test(JSON.stringify(bad.body)), '非法引用 400', JSON.stringify(bad.body).slice(0, 160))

  const wrongShape = await req('POST', '/canvas/node/clip1/refs', { action: 'add', slot: 'first_frame_node', ref: `canvas/${SID}/f1.png` })
  ok(wrongShape.status === 400 && /i2v/.test(JSON.stringify(wrongShape.body)), 'r2v 不能加首帧', JSON.stringify(wrongShape.body).slice(0, 160))

  const rm = await req('POST', '/canvas/node/clip1/refs', { action: 'remove', slot: 'ref_nodes', index: 0 })
  ok(rm.status === 200 && rm.body.ok, '删除成功', JSON.stringify(rm.body).slice(0, 120))
  n = nodeOf('clip1')
  ok(n.params.recipe.ref_nodes.length === 2, '删除后 2 条', JSON.stringify(n.params.recipe.ref_nodes))

  const i2vAdd = await req('POST', '/canvas/node/i2v1/refs', { action: 'add', slot: 'ref_nodes', ref: `canvas/${SID}/f1.png` })
  ok(i2vAdd.status === 400 && /i2v/.test(JSON.stringify(i2vAdd.body)), 'i2v 不能加图片参考', JSON.stringify(i2vAdd.body).slice(0, 160))
}

console.log('# 3 POST version：只换 media，recipe 跟着切')
{
  // 先造一个 v2：直接改 project.json 里的 versions（模拟抽卡两次）
  const p = load()
  const n = p.nodes.find((x) => x.id === 'clip1')
  n.params.versions = [
    { v: 1, media: `canvas/${SID}/clip_00001_.mp4`, at: 1, seed: 7, tier: 'fast', recipe: { ...recipe, shot_id: 'R01' } },
    { v: 2, media: `canvas/${SID}/clip_00002_.mp4`, at: 2, seed: 9, tier: 'fast', recipe: { ...recipe, shot_id: 'R01', ref_nodes: [`canvas/${SID}/f2.png`] } },
  ]
  n.params.currentVersion = 2
  writeFileSync(join(canvasDir, 'project.json'), JSON.stringify(p, null, 2))
  const r = await req('POST', '/canvas/node/clip1/version', { v: 1 })
  ok(r.status === 200 && r.body.ok, '切到 v1 成功', JSON.stringify(r.body).slice(0, 120))
  const after = nodeOf('clip1')
  ok(after.media === `canvas/${SID}/clip_00001_.mp4`, 'media 换成 v1', after.media)
  ok(after.params.currentVersion === 1, 'currentVersion = 1')
  const missing = await req('POST', '/canvas/node/clip1/version', { v: 9 })
  ok(missing.status === 404, '不存在的版本 404', String(missing.status))
}

console.log('# 4 POST generate：按 recipe 重放（参考图不再丢）')
{
  const before = mock.stats.uploads
  const r = await req('POST', '/canvas/node/clip1/generate', { prompt: 'EDITED_PROMPT' })
  ok(r.status === 200 && r.body.ok, '抽卡成功', JSON.stringify(r.body).slice(0, 200) + (r.body?.error || ''))
  const n = nodeOf('clip1')
  ok(n.params.prompt === 'EDITED_PROMPT', '提示词已更新', String(n.params.prompt))
  ok(Array.isArray(n.params.ref_nodes) && n.params.ref_nodes.length === 2, '参考图仍在（recipe 重放）', JSON.stringify(n.params.ref_nodes))
  ok(mock.stats.uploads - before >= 2, '两张参考图都真的上传了', String(mock.stats.uploads - before))
  ok(n.params.versions.length === 3, '抽卡新增一版', JSON.stringify(n.params.versions.map((v) => v.v)))
  ok(n.params.meta && n.params.meta.planId === 'R01-1', 'meta 保留')
  ok(n.params.shotId === 'R01', 'shotId 保留')
  const last = n.params.versions[n.params.versions.length - 1]
  ok(last.recipe && last.recipe.ref_nodes.length === 2, '新版本的 recipe 快照带参考')
}

console.log('# 5 GET refs：<Picture N> 对账（少参考时提示，不改提示词）')
{
  const p = load()
  const n = p.nodes.find((x) => x.id === 'clip1')
  n.params.prompt = '[Shot 1] Anchored to <Picture 1>; [Shot 2] <Picture 3>'
  n.params.recipe = { ...n.params.recipe, ref_nodes: [`canvas/${SID}/f1.png`] }
  writeFileSync(join(canvasDir, 'project.json'), JSON.stringify(p, null, 2))
  const r = await req('GET', '/canvas/node/clip1/refs')
  ok(/<Picture 3>/.test(r.body.pictureWarning), '提示 <Picture 3> 与参考数不匹配', r.body.pictureWarning)
  ok(nodeOf('clip1').params.prompt.includes('<Picture 3>'), '提示词没有被自动改')
}

console.log('# 6 节点类型决定槽位：图片只有图片参考，音频没有参考槽位')
{
  const r = await req('GET', '/canvas/node/img1/refs')
  ok(r.status === 200 && JSON.stringify(r.body.allowedSlots) === JSON.stringify(['ref_nodes']), '图片节点 allowedSlots 只有 ref_nodes', JSON.stringify(r.body.allowedSlots))
  ok((r.body.slots || []).every((s) => s.slot === 'ref_nodes'), '返回里没有视频专属槽位', JSON.stringify((r.body.slots || []).map((s) => s.slot)))
  const bad = await req('POST', '/canvas/node/img1/refs', { action: 'add', slot: 'first_frame_node', ref: `canvas/${SID}/f1.png` })
  ok(bad.status === 400 && /不能用|不支持/.test(JSON.stringify(bad.body)), '图片节点加首帧 → 400', JSON.stringify(bad.body).slice(0, 160))
  const good = await req('POST', '/canvas/node/img1/refs', { action: 'add', slot: 'ref_nodes', ref: `canvas/${SID}/f1.png` })
  ok(good.status === 200 && good.body.ok, '图片节点加图片参考 → 200', JSON.stringify(good.body).slice(0, 120))

  // 历史脏数据（旧版本或别的入口塞进来的 first_frame_node）：GET 标 notApplicable，且能删掉
  const p = load()
  const n = p.nodes.find((x) => x.id === 'img1')
  n.params.recipe = { ...(n.params.recipe || {}), first_frame_node: `canvas/${SID}/f1.png` }
  writeFileSync(join(canvasDir, 'project.json'), JSON.stringify(p, null, 2))
  const r2 = await req('GET', '/canvas/node/img1/refs')
  const legacy = (r2.body.slots || []).find((s) => s.slot === 'first_frame_node')
  ok(legacy && legacy.notApplicable === true, '历史脏数据标 notApplicable', JSON.stringify(legacy))
  const rm = await req('POST', '/canvas/node/img1/refs', { action: 'remove', slot: 'first_frame_node' })
  ok(rm.status === 200 && rm.body.ok, '历史脏数据可以删除')

  const a = await req('GET', '/canvas/node/audio1/refs')
  ok(a.status === 200 && Array.isArray(a.body.allowedSlots) && a.body.allowedSlots.length === 0, '音频节点没有参考槽位', JSON.stringify(a.body.allowedSlots))
  const addAudio = await req('POST', '/canvas/node/audio1/refs', { action: 'add', slot: 'ref_nodes', ref: `canvas/${SID}/f1.png` })
  ok(addAudio.status === 400, '音频节点加参考 → 400', JSON.stringify(addAudio.body).slice(0, 120))
}

await mock.close()
console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
