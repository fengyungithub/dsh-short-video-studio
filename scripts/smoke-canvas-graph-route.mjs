/**
 * 冒烟：GET /canvas/graph（P0）+ POST /canvas/node 保留 updatedAt
 *
 * 这是画布 v2 P0 的两条硬契约：
 *   ① 图接口只做 analyzeProject 的薄壳，前端能拿到节点状态/原因/边；
 *   ② /canvas/node 更新节点时必须保留 updatedAt（旧实现把它丢了，图判定随之失真）。
 *
 * 用法：node scripts/smoke-canvas-graph-route.mjs
 */
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

const ws = mkdtempSync(join(tmpdir(), 'smoke-canvas-graph-'))
const SID = 'g1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'src'), { recursive: true })
writeFileSync(join(ws, 'src', 'a.png'), Buffer.from('89504e470d0a1a0a', 'hex'))

// 夹具：a（上游，updatedAt 较新）→ b（产物，builtAt 更早）⇒ b 应判 stale。
// 同时放一个游离节点 c 验证 ready。
const project = {
  schemaVersion: 1,
  sessionId: SID,
  settings: {},
  approvals: {},
  nodes: [
    { id: 'a', kind: 'image', title: '图 A', group: 'g', status: 'ready', media: 'canvas/g1/a.png', createdAt: 1, updatedAt: 100, order: 1, params: {} },
    { id: 'b', kind: 'video', title: '片段 B', group: 'g', status: 'ready', media: 'canvas/g1/b.mp4', createdAt: 1, updatedAt: 50, order: 2, params: { ref_nodes: ['a'], builtAt: 40 } },
    { id: 'c', kind: 'text', title: '文本 C', group: 'g', status: 'ready', createdAt: 1, updatedAt: 10, order: 3, params: {} },
  ],
}
writeFileSync(join(ws, 'canvas', SID, 'project.json'), JSON.stringify(project, null, 2))

const routes = []
apply({
  webServer: { register: (spec) => { routes.push(spec); return () => {} } },
  tools: { register: () => () => {} },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})

const server = createServer((req, res) => routes[0].handler(req, res))
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/dsh-short-video-studio`
const html = await (await fetch(base + '/')).text()
const token = (html.match(/__DSH_SVS_TOKEN__ = "([^"]+)"/) || [])[1]
ok(Boolean(token), '能从 studio 页面拿到 token')
const headers = { 'content-type': 'application/json', 'x-dsh-svs-token': token }
const get = (path) => fetch(`${base}/api${path}?sessionId=${SID}&workspaceId=w`, { headers })
const post = (path, body) => fetch(`${base}/api${path}?sessionId=${SID}&workspaceId=w`, { method: 'POST', headers, body: JSON.stringify(body) })

console.log('# 1 GET /canvas/graph')
{
  const r = await get('/canvas/graph')
  const body = await r.json()
  ok(r.status === 200 && body.ok === true, '200 ok', JSON.stringify(body).slice(0, 200))
  ok(body.edges.length === 1, '一条边（a → b）', JSON.stringify(body.edges))
  ok(body.edges[0].from === 'a' && body.edges[0].to === 'b' && body.edges[0].fromTitle === '图 A', '边带 id 与标题')
  ok(body.counts.stale === 1 && body.counts.ready === 2, '计数：1 stale / 2 ready', JSON.stringify(body.counts))
  const b = body.nodes.find((n) => n.id === 'b')
  ok(b?.status === 'stale', 'b 判 stale')
  ok(b?.reasons?.[0]?.code === 'upstream-replaced', '原因是 upstream-replaced', JSON.stringify(b?.reasons))
  const a = body.nodes.find((n) => n.id === 'a')
  ok(a?.downstream?.includes('b'), 'a 记下游 b')
  ok(Array.isArray(body.nodes.find((n) => n.id === 'c')?.reasons), '每个节点都带 reasons 数组')
}

console.log('# 2 未授权访问被拒')
{
  const r = await fetch(`${base}/api/canvas/graph?sessionId=${SID}&workspaceId=w`)
  ok(r.status === 401 || r.status === 403, `无 token → ${r.status}`)
}

console.log('# 3 POST /canvas/node 保留 updatedAt')
{
  const before = JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8')).nodes.find((n) => n.id === 'c')
  const r = await post('/canvas/node', { id: 'c', title: '文本 C 改名' })
  const body = await r.json()
  ok(r.status === 200 && body.ok !== false, '更新成功', JSON.stringify(body).slice(0, 200))
  const after = JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8')).nodes.find((n) => n.id === 'c')
  ok(after.title === '文本 C 改名', '标题已改')
  ok(Number.isFinite(after.updatedAt) && after.updatedAt > 0, 'updatedAt 仍在（P0 修复）', String(after.updatedAt))
  ok(after.createdAt === before.createdAt, 'createdAt 不被改写')
}

console.log('# 4 POST /canvas/node/<id>/deps 只改软边')
{
  const r = await post('/canvas/node/c/deps', { add: ['a'] })
  const body = await r.json()
  ok(r.status === 200 && body.ok === true, '加软边成功', JSON.stringify(body))
  ok(Array.isArray(body.dependsOn) && body.dependsOn.includes('a'), 'dependsOn 含 a')
  const g = await (await get('/canvas/graph')).json()
  const e = g.edges.find((x) => x.from === 'a' && x.to === 'c')
  ok(Boolean(e) && e.kind === 'declared', '图上出现 declared 边', JSON.stringify(e))
  const self = await post('/canvas/node/c/deps', { add: ['c'] })
  ok(self.status === 400, '自依赖 → 400')
  const bad = await post('/canvas/node/c/deps', { add: ['nope'] })
  ok(bad.status === 400, '不存在的节点 → 400')
  const rm = await post('/canvas/node/c/deps', { remove: ['a'] })
  const rb = await rm.json()
  ok(rm.status === 200 && !rb.dependsOn.includes('a'), '删除软边')
}

await new Promise((r) => server.close(r))
console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
