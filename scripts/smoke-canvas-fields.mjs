/**
 * 冒烟：POST /canvas/node/<id>/fields（字段级保存 + 冲突 409）
 *
 * 这条路由是画布「人改字段 → 回写 JSON」的唯一入口；不测工具层，直接起一个
 * 最小 HTTP 宿主，用真实请求验证契约（前端 studio/app.js 按同一契约调用）。
 *
 * 用法：node scripts/smoke-canvas-fields.mjs
 */
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPlan } from '../skills/novel-storyboard/scripts/plan.mjs'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-canvas-fields-'))
const SID = 's1'
mkdirSync(join(ws, 'out'), { recursive: true })
const board = { episodes: [{ segments: [{ id: 'E01-01', h3Prompt: '初始提示词', blocking: '走位', soundscape: '声', music: '乐', cuts: [{ seconds: 3, size: 'medium', camera: 'Static Shot', frame: 'f1' }] }] }] }
writeFileSync(join(ws, 'out', 'sb.json'), JSON.stringify(board, null, 2))
writeFileSync(join(ws, 'out', 'sb-report.html'), '<!doctype html><title>r</title>')

const routes = []
const reg = []
apply({
  webServer: { register: (spec) => { routes.push(spec); return () => {} } },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }
const call = (n, a) => T[n].execute({ sessionId: SID, workspaceId: 'w', ...a }, exec)
const plan = buildPlan(board, { datasetPath: 'out/sb.json', htmlPath: 'out/sb-report.html' })
await call('canvas_apply', { plan })
const projectFile = join(ws, 'canvas', SID, 'project.json')
const nodeId = JSON.parse(readFileSync(projectFile, 'utf8')).nodes.find((n) => n.kind === 'entity').id

const server = createServer((req, res) => routes[0].handler(req, res))
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/dsh-short-video-studio`
const html = await (await fetch(base + '/')).text()
const token = (html.match(/__DSH_SVS_TOKEN__ = "([^"]+)"/) || [])[1]
ok(Boolean(token), '能从 studio 页面拿到 token')
const post = (path, body) => fetch(`${base}/api${path}?sessionId=${SID}&workspaceId=w`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-svs-token': token }, body: JSON.stringify(body),
})
const jsonPath = join(ws, 'out', 'sb.json')
const readJson = () => JSON.parse(readFileSync(jsonPath, 'utf8'))

console.log('# 1 正常保存：字段写回 JSON，dirty 清空')
{
  const r = await post(`/canvas/node/${nodeId}/fields`, { changes: { h3Prompt: '人改的提示词' } })
  const body = await r.json()
  ok(r.status === 200 && body.ok === true, '200 ok', JSON.stringify(body))
  ok(readJson().episodes[0].segments[0].h3Prompt === '人改的提示词', 'JSON 已更新')
  const node = JSON.parse(readFileSync(projectFile, 'utf8')).nodes.find((n) => n.id === nodeId)
  ok(node.params.values.h3Prompt === '人改的提示词', '节点 values 更新')
  ok(node.params.base.h3Prompt.hash !== undefined, 'base 指纹已更新')
}

console.log('# 2 冲突：JSON 侧已变 → 409，不覆盖')
{
  const j = readJson()
  j.episodes[0].segments[0].h3Prompt = 'JSON 侧新值'
  writeFileSync(jsonPath, JSON.stringify(j, null, 2))
  const r = await post(`/canvas/node/${nodeId}/fields`, { changes: { h3Prompt: '画布侧再改' } })
  const body = await r.json()
  ok(r.status === 409 && body.code === 'conflict', '409 conflict', JSON.stringify(body))
  ok(readJson().episodes[0].segments[0].h3Prompt === 'JSON 侧新值', 'JSON 未被覆盖')
}

console.log('# 3 force：显式覆盖')
{
  const r = await post(`/canvas/node/${nodeId}/fields`, { changes: { h3Prompt: '强制覆盖' }, force: true })
  ok(r.status === 200, '200 ok')
  ok(readJson().episodes[0].segments[0].h3Prompt === '强制覆盖', 'JSON 已按画布值覆盖')
}

console.log('# 4 非法字段 / 不可编辑字段被拒')
{
  const r1 = await post(`/canvas/node/${nodeId}/fields`, { changes: { nope: 'x' } })
  ok(r1.status === 400, '未知字段 400')
  const r2 = await post(`/canvas/node/${nodeId}/fields`, { changes: { cuts: [] } })
  ok(r2.status === 400, '只读字段 400')
}

console.log('# 5 生成按钮：无提示词 / 非媒体节点被拒')
{
  writeFileSync(join(ws, 'out', 'x.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'))
  const r = await call('canvas_put', { nodes: [{ kind: 'image', title: '空图', group: 'g', path: 'out/x.png' }] })
  const imgId = r.nodes?.[0]?.nodeId
  const empty = await post(`/canvas/node/${imgId}/generate`, {})
  ok(empty.status === 400, '没有提示词 → 400', await empty.text())
  const formGen = await post(`/canvas/node/${nodeId}/generate`, { prompt: 'x' })
  ok(formGen.status === 400, 'record 节点不支持直接生成 → 400', await formGen.text())
}

console.log('# 6 stage 节点：拖动改 data.places → 写回 staging.json')
{
  const staging = { scenes: [{ ep: 1, scene: 1, sceneId: 'S01', lighting: '晨雾', places: [{ name: 'A', present: true, item: '桌', side: 'on', along: 0.5, posture: 'sit', facing: 'north' }], extras: 0, why: 'w' }] }
  writeFileSync(join(ws, 'out', 'stage.json'), JSON.stringify(staging, null, 2))
  const stagePlan = { schemaVersion: 1, skill: 'novel-staging', dataset: { name: 'staging', path: 'out/stage.json' }, nodes: [{
    key: 'staging:scenes[0]', kind: 'entity', title: 'EP01-S1 站位', group: '⑤ 站位', source: { path: 'scenes[0]' },
    view: { theme: 'novel-staging/stage', writeback: ['places', 'extras', 'why'] },
    fields: [{ key: 'why', label: 'why', type: 'text', path: 'why', editable: true }],
    values: { why: 'w' },
    data: { scene: { ep: 1, scene: 1, sceneId: 'S01', lighting: '晨雾' }, items: [{ name: '桌', plan: [0, 0, 1, 1], on: true }], places: staging.scenes[0].places, extras: 0, why: 'w' },
  }] }
  const r = await call('canvas_apply', { plan: stagePlan })
  ok(r.ok === true, 'stage plan 投影成功', r.error)
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const stageNode = p.nodes.find((n) => n.title.includes('站位'))
  const changed = JSON.parse(JSON.stringify(stageNode.params.data))
  changed.places[0].posture = 'stand'
  changed.places[0].facing = 'south'
  const nodeRes = await fetch(`${base}/api/canvas/node?sessionId=${SID}&workspaceId=w`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-svs-token': token },
    body: JSON.stringify({ id: stageNode.id, params: { ...stageNode.params, data: changed } }),
  })
  ok(nodeRes.status === 200, 'POST /canvas/node 成功', await nodeRes.text())
  const json = JSON.parse(readFileSync(join(ws, 'out', 'stage.json'), 'utf8'))
  ok(json.scenes[0].places[0].posture === 'stand' && json.scenes[0].places[0].facing === 'south', 'staging.json 已回写站位', JSON.stringify(json.scenes[0].places[0]))
}

console.log('# 7 json 字段：数组/对象整体回写')
{
  writeFileSync(join(ws, 'out', 'json.json'), JSON.stringify({ scene: { flow: [{ action: 'a' }] } }, null, 2))
  const jsonPlan = { schemaVersion: 1, skill: 'novel-script', dataset: { name: 'json', path: 'out/json.json' }, nodes: [{
    key: 'json:0', kind: 'entity', title: 'JSON 卡', group: 'g', source: { path: 'scene' },
    fields: [{ key: 'flow', label: 'flow', type: 'json', path: 'flow', editable: true, rows: 8 }],
    values: { flow: [{ action: 'a' }] },
  }] }
  const applied = await call('canvas_apply', { plan: jsonPlan })
  ok(applied.ok === true, 'json 字段 plan 投影成功', applied.error)
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const node = p.nodes.find((n) => n.params?.key === 'json:0')
  const r = await post(`/canvas/node/${node.id}/fields`, { changes: { flow: [{ action: 'b' }] } })
  ok(r.status === 200, 'json 字段 200', await r.text())
  const json = JSON.parse(readFileSync(join(ws, 'out', 'json.json'), 'utf8'))
  ok(json.scene.flow?.[0]?.action === 'b', 'JSON 数组整体回写', JSON.stringify(json))
}

server.close()
console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
