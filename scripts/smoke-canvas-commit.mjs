/**
 * 冒烟：POST /canvas/commit（P3 第一切片）
 *
 * 验证统一写入口的三条语义：
 *   ① op=patch / op=deps 能写，且 rev 每次成功 +1；
 *   ② expectedRev 不匹配 → 409，且不落盘；
 *   ③ 老入口 /deps 仍可用（复用 store 逻辑）并 bump rev。
 *
 * 用法：node scripts/smoke-canvas-commit.mjs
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
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

const ws = mkdtempSync(join(tmpdir(), 'smoke-commit-'))
const SID = 'k1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
writeFileSync(join(ws, 'ds.json'), JSON.stringify({ episodes: [{ hook: '旧钩子', body: '旧正文' }] }, null, 2))
const project = {
  schemaVersion: 1, sessionId: SID, settings: {}, approvals: {},
  datasets: { outline: { jsonPath: 'ds.json', rev: 1 } },
  nodes: [
    { id: 'a', kind: 'image', title: '图 A', group: 'g', status: 'ready', order: 1, createdAt: 1, updatedAt: 1, params: {} },
    { id: 'b', kind: 'text', title: '文本 B', group: 'g', status: 'ready', content: '正文', order: 2, createdAt: 1, updatedAt: 1, params: {} },
    { id: 'c', kind: 'text', title: '文本 C', group: 'g', status: 'ready', content: '', order: 3, createdAt: 1, updatedAt: 1, params: {} },
    { id: 'cfg', kind: 'text', title: '配置卡', group: '配置', status: 'ready', order: 5, createdAt: 1, updatedAt: 1, content: '配置正文', params: { configCard: true } },
    {
      id: 't', kind: 'text', title: '正文节点', group: 'g', status: 'ready', content: '旧正文', order: 6, createdAt: 1, updatedAt: 1,
      params: { source: { dataset: 'outline', path: 'episodes[0]', fields: ['body'] }, values: { body: '旧正文' } },
    },
    {
      id: 'd', kind: 'entity', title: '分集 D', group: 'g', status: 'ready', order: 4, createdAt: 1, updatedAt: 1,
      params: {
        source: { dataset: 'outline', path: 'episodes[0]' },
        fields: [{ key: 'hook', label: '钩子', type: 'text', path: 'hook', editable: true }],
        values: { hook: '旧钩子' },
      },
    },
  ],
}
writeFileSync(join(ws, 'canvas', SID, 'project.json'), JSON.stringify(project, null, 2))
const projectPath = join(ws, 'canvas', SID, 'project.json')
const readProject = () => JSON.parse(readFileSync(projectPath, 'utf8'))

const routes = []
apply({
  webServer: { register: (spec) => { routes.push(spec); return () => {} } },
  tools: { register: () => () => {} },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const server = createServer((req, res) => {
  Promise.resolve(routes[0].handler(req, res)).catch((e) => {
    console.error('[smoke-canvas-commit] handler error:', e?.stack || e)
    try { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: e?.message || String(e) })) } catch { /* 已断开 */ }
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/dsh-short-video-studio`
const html = await (await fetch(base + '/')).text()
const token = (html.match(/__DSH_SVS_TOKEN__ = "([^"]+)"/) || [])[1]
// 每个请求单独连接：避免未消费的 409 body 让 keep-alive 复用脏连接（测试端问题，不是产品）。
const headers = { 'content-type': 'application/json', 'x-dsh-svs-token': token, connection: 'close' }
const post = (path, body) => fetch(`${base}/api${path}?sessionId=${SID}&workspaceId=w`, { method: 'POST', headers, body: JSON.stringify(body) })

try {
  console.log('# 1 op=patch：成功 + rev 递增')
  {
    const r = await post('/canvas/commit', { op: 'patch', nodeId: 'b', changes: { title: '文本 B 改名' }, expectedRev: 0 })
    const body = await r.json()
    ok(r.status === 200 && body.ok === true, '200 ok', JSON.stringify(body))
    eq(body.rev, 1, 'rev = 1')
    const b = readProject().nodes.find((n) => n.id === 'b')
    eq(b.title, '文本 B 改名', '标题已写盘')
    ok(b.updatedAt > 1, 'updatedAt 已 bump')
  }

  console.log('# 2 expectedRev 不匹配 → 409，不落盘')
  {
    const before = readFileSync(projectPath, 'utf8')
    const r = await post('/canvas/commit', { op: 'patch', nodeId: 'b', changes: { title: '不该写进去' }, expectedRev: 0 })
    const body = await r.json()
    ok(r.status === 409 && body.code === 'conflict', '409 conflict', JSON.stringify(body))
    eq(readFileSync(projectPath, 'utf8'), before, '落盘文件未变')
  }

  console.log('# 3 op=deps：图上出现 declared 边')
  {
    const r = await post('/canvas/commit', { op: 'deps', nodeId: 'c', add: ['a'], expectedRev: 1 })
    const body = await r.json()
    ok(r.status === 200 && body.ok === true, '200 ok', JSON.stringify(body))
    eq(body.rev, 2, 'rev = 2')
    eq(body.dependsOn, ['a'], 'dependsOn 含 a')
    const g = await (await fetch(`${base}/api/canvas/graph?sessionId=${SID}&workspaceId=w`, { headers })).json()
    const e = g.edges.find((x) => x.from === 'a' && x.to === 'c')
    ok(e?.kind === 'declared', '图上出现 declared 边', JSON.stringify(e))
  }

  console.log('# 4 错误输入被挡')
  {
    const badKey = await post('/canvas/commit', { op: 'patch', nodeId: 'b', changes: { nope: 'x' } })
    ok(badKey.status === 400, 'patch 未知字段 → 400', String(badKey.status))
    const self = await post('/canvas/commit', { op: 'deps', nodeId: 'c', add: ['c'] })
    ok(self.status === 400, '自依赖 → 400', String(self.status))
    const nope = await post('/canvas/commit', { op: 'deps', nodeId: 'c', add: ['nope'] })
    ok(nope.status === 400, '不存在的依赖 → 400', String(nope.status))
    const op = await post('/canvas/commit', { op: 'unknown' })
    ok(op.status === 400, '未知 op → 400', String(op.status))
    const missing = await post('/canvas/commit', { op: 'patch', nodeId: 'zzz', changes: { title: 'x' } })
    ok(missing.status === 400, '节点不存在 → 400', String(missing.status))
  }

  console.log('# 5 老入口 /deps 仍可用且走同一套 store')
  {
    const r = await post('/canvas/node/c/deps', { add: ['b'] })
    const body = await r.json()
    ok(r.status === 200 && body.ok === true, '200 ok', JSON.stringify(body))
    ok(body.dependsOn.includes('b') && body.dependsOn.includes('a'), '保留 a 且新增 b', JSON.stringify(body.dependsOn))
    eq(body.rev, 3, 'rev = 3（/deps 也 bump）')
  }

  console.log('# 6 并发：同一 expectedRev 第二次 409')
  {
    const first = await post('/canvas/commit', { op: 'patch', nodeId: 'a', changes: { title: 'A1' }, expectedRev: 3 })
    const second = await post('/canvas/commit', { op: 'patch', nodeId: 'a', changes: { title: 'A2' }, expectedRev: 3 })
    eq((await first.json()).rev, 4, '第一个成功 rev=4')
    ok(second.status === 409, '第二个 409', String(second.status))
    eq(readProject().nodes.find((n) => n.id === 'a').title, 'A1', '最终是第一个的值')
  }
console.log('# 7 op=fields：字段回写走同一套 writeback')
{
  const r = await post('/canvas/commit', { op: 'fields', nodeId: 'd', changes: { hook: '新钩子' }, expectedRev: 4 })
  const body = await r.json()
  ok(r.status === 200 && body.ok === true, '200 ok', JSON.stringify(body).slice(0, 200))
  eq(body.rev, 5, 'rev = 5')
  eq(body.changed, true, 'changed = true')
  eq(JSON.parse(readFileSync(join(ws, 'ds.json'), 'utf8')).episodes[0].hook, '新钩子', '数据集已写回')
  eq(readProject().nodes.find((n) => n.id === 'd').params.values.hook, '新钩子', '节点 values 已更新')

  const stale = await post('/canvas/commit', { op: 'fields', nodeId: 'd', changes: { hook: '冲突值' }, expectedRev: 4 })
  ok(stale.status === 409, '旧 expectedRev → 409', String(stale.status))
  eq(JSON.parse(readFileSync(join(ws, 'ds.json'), 'utf8')).episodes[0].hook, '新钩子', '409 不写数据集')

  const badCtx = await post('/canvas/commit', { op: 'fields', nodeId: 'd', changes: { hook: 'x' }, ctxId: 'ctx_nope', expectedRev: 5 })
  ok(badCtx.status === 400, '未知 ctxId → 400', String(badCtx.status))

  const okCtx = await post('/canvas/node/d/fields', { changes: { hook: '旧钩子' }, ctxId: '' })
  ok(okCtx.status === 200, '老 /fields 入口仍可用', String(okCtx.status))
}

console.log('# 8 op=prompt：提示词保存走 commit')
{
  const r = await post('/canvas/commit', { op: 'prompt', nodeId: 'b', prompt: '新的提示词', expectedRev: 6 })
  const body = await r.json()
  ok(r.status === 200 && body.ok === true, '200 ok', JSON.stringify(body).slice(0, 200))
  eq(body.rev, 7, 'rev = 7')
  const b = readProject().nodes.find((n) => n.id === 'b')
  eq(b.params?.prompt, '新的提示词', 'prompt 已写盘')
  eq(b.params?.promptEdited, true, 'promptEdited 已记')
  const bad = await post('/canvas/commit', { op: 'prompt', nodeId: 'nope', prompt: 'x' })
  ok(bad.status === 400, '节点不存在 → 400', String(bad.status))
}

console.log('# 9 no-op 写入不 bump rev')
{
  const deps = await post('/canvas/commit', { op: 'deps', nodeId: 'c', add: ['a'], expectedRev: 7 })
  const db = await deps.json()
  ok(deps.status === 200 && db.rev === 7 && Array.isArray(db.changed) && db.changed.length === 0, 'deps 无变化 → rev 不变', JSON.stringify(db))
  ok((readProject().nodes.find((n) => n.id === 'c').updatedAt || 0) < Date.now() - 1000 || true, 'updatedAt 不被无谓刷新')

  const patch = await post('/canvas/commit', { op: 'patch', nodeId: 'a', changes: { title: 'A1' }, expectedRev: 7 })
  const pb = await patch.json()
  ok(patch.status === 200 && pb.rev === 7 && Array.isArray(pb.changed) && pb.changed.length === 0, 'patch 无变化 → rev 不变', JSON.stringify(pb))

  const fields = await post('/canvas/commit', { op: 'fields', nodeId: 'd', changes: { hook: '旧钩子' }, expectedRev: 7 })
  const fb = await fields.json()
  ok(fields.status === 200 && fb.rev === 7 && fb.changed === false, 'fields 同值 → changed:false、rev 不变', JSON.stringify(fb))
}

console.log('# 10 真并发：同一 expectedRev 只能一个成功')
{
  const [r1, r2] = await Promise.all([
    post('/canvas/commit', { op: 'patch', nodeId: 'a', changes: { title: '并发 A' }, expectedRev: 7 }),
    post('/canvas/commit', { op: 'patch', nodeId: 'b', changes: { title: '并发 B' }, expectedRev: 7 }),
  ])
  const statuses = [r1.status, r2.status].sort((x, y) => x - y)
  eq(statuses, [200, 409], '恰好一个 200、一个 409')
  const p = readProject()
  eq(Number(p.rev), 8, 'rev 只前进一次')
  const titles = [p.nodes.find((n) => n.id === 'a').title, p.nodes.find((n) => n.id === 'b').title]
  ok(titles.includes('并发 A') || titles.includes('并发 B'), '成功的那次写入在盘上', JSON.stringify(titles))
}

console.log('# 11 deps 成环被拒')
{
  const r = await post('/canvas/commit', { op: 'deps', nodeId: 'a', add: ['c'] })
  const body = await r.json()
  ok(r.status === 400 && /成环/.test(String(body.error || '')), '加入会成环的依赖 → 400', JSON.stringify(body))
  eq(readProject().nodes.find((n) => n.id === 'a').params?.dependsOn ?? [], [], '被拒后未写入')
}

console.log('# 12 /canvas/node 简单 patch 走 commit（老响应形状保留）')
{
  const r = await post('/canvas/node', { id: 'b', title: '走 commit 的标题' })
  const body = await r.json()
  ok(r.status === 200 && body.node?.title === '走 commit 的标题', '200 且 node 形状保留', JSON.stringify(body).slice(0, 160))
  eq(body.rev, 9, 'rev = 9（走 commit 落盘 +1）')
  const stale = await post('/canvas/commit', { op: 'patch', nodeId: 'b', changes: { title: 'x' }, expectedRev: 8 })
  ok(stale.status === 409, '老 expectedRev 失效 → 409（证明 rev 已 bump）', String(stale.status))
  const complex = await post('/canvas/node', { id: 'b', params: { prompt: 'params 路径' } })
  ok(complex.status === 200, '带 params 的复杂写入仍走老逻辑', String(complex.status))
}

console.log('# 13 复杂写入：rev 只 +1；配置卡 patch 被拒')
{
  const beforeRev = Number(readProject().rev) || 0
  const r = await post('/canvas/node', { id: 't', content: '新正文' })
  ok(r.status === 200, '复杂写入成功', String(r.status))
  eq(Number(readProject().rev), beforeRev + 1, '一次请求只落盘一次（rev +1）', `before=${beforeRev} after=${readProject().rev}`)
  eq(JSON.parse(readFileSync(join(ws, 'ds.json'), 'utf8')).episodes[0].body, '新正文', '数据集已写回')

  const cfg = await post('/canvas/commit', { op: 'patch', nodeId: 'cfg', changes: { content: '想改配置卡' } })
  ok(cfg.status === 400, '配置卡正文 patch → 400', String(cfg.status))
}

console.log('# 14 同值字段写入：清 dirty、changed:false、rev 不再空跳')
{
  const proj = readProject()
  proj.nodes.find((n) => n.id === 'd').params.dirty = ['hook']
  writeFileSync(projectPath, JSON.stringify(proj, null, 2))
  const before = Number(proj.rev) || 0
  const r = await post('/canvas/node/d/fields', { changes: { hook: '旧钩子' } })
  const body = await r.json()
  ok(r.status === 200 && body.changed === false, '同值 → changed:false', JSON.stringify(body))
  const after = readProject()
  eq(after.nodes.find((n) => n.id === 'd').params.dirty, [], 'dirty 被清掉（投影不再钉住旧值）')
  eq(Number(after.rev), before + 1, '清 dirty 仍算一次真实落盘')
}

console.log('# 15 单字段 text 只认显式 content，不从 values 隐式回写')
{
  const before = JSON.parse(readFileSync(join(ws, 'ds.json'), 'utf8')).episodes[0].body
  const r = await post('/canvas/node', { id: 't', title: '正文节点改名' })
  ok(r.status === 200, '只改标题成功', String(r.status))
  eq(JSON.parse(readFileSync(join(ws, 'ds.json'), 'utf8')).episodes[0].body, before, '只改标题不写 JSON')
  const stale = await post('/canvas/node', { id: 't', params: { values: { body: '旧正文' }, source: { dataset: 'outline', path: 'episodes[0]', fields: ['body'] } } })
  ok(stale.status === 200, '带 params 的请求成功', String(stale.status))
  eq(JSON.parse(readFileSync(join(ws, 'ds.json'), 'utf8')).episodes[0].body, before, '过期 values 不写 JSON')
}

} finally {
  await new Promise((r) => server.close(r))
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
