/**
 * 冒烟：values 读时投影（P3 安全版）
 *
 * ① 非 dirty 字段按 source.dataset/path 从 JSON 重算；
 * ② dirty 字段保留画布值（不吞未回写编辑）；
 * ③ GET /canvas 默认不变，?values=project 返回投影 + 统计。
 *
 * 用法：node scripts/smoke-values-projection.mjs
 */
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectValues } from '../lib/projection.js'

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

const ws = mkdtempSync(join(tmpdir(), 'smoke-values-'))
const SID = 'v1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
writeFileSync(join(ws, 'ds.json'), JSON.stringify({ episodes: [{ hook: '新钩子', beat: '新节拍' }] }, null, 2))
const project = {
  schemaVersion: 1, sessionId: SID, settings: {}, approvals: {},
  datasets: { outline: { jsonPath: 'ds.json', rev: 1 } },
  nodes: [
    {
      id: 'd', kind: 'entity', title: '分集', order: 1, createdAt: 1, updatedAt: 1,
      params: {
        source: { dataset: 'outline', path: 'episodes[0]' },
        fields: [
          { key: 'hook', label: '钩子', type: 'text', path: 'hook', editable: true },
          { key: 'beat', label: '节拍', type: 'text', path: 'beat', editable: true },
        ],
        values: { hook: '旧钩子', beat: '旧节拍' },
        dirty: ['beat'],
      },
    },
    { id: 'plain', kind: 'text', title: '普通文本', content: 'x', order: 2, createdAt: 1, updatedAt: 1, params: { values: { hook: '不动' } } },
  ],
}
writeFileSync(join(ws, 'canvas', SID, 'project.json'), JSON.stringify(project, null, 2))

console.log('# 1 纯投影：非 dirty 重算、dirty 保留')
{
  const { project: p, stats } = projectValues(project, ws)
  const d = p.nodes.find((n) => n.id === 'd')
  eq(d.params.values.hook, '新钩子', '非 dirty 字段 → JSON 值')
  eq(d.params.values.beat, '旧节拍', 'dirty 字段保留画布值')
  eq(stats.dirtyKept, 1, 'dirtyKept 计数')
  eq(stats.fields, 1, 'fields 计数')
  eq(p.nodes.find((n) => n.id === 'plain').params.values.hook, '不动', '无 source 的节点不动')
  eq(project.nodes.find((n) => n.id === 'd').params.values.hook, '旧钩子', '不改原对象（纯投影）')
}

console.log('# 2 路由：默认不变，?values=project 返回投影')
{
  const routes = []
  const tools = []
  apply({
    webServer: { register: (spec) => { routes.push(spec); return () => {} } },
    tools: { register: (t) => { tools.push(t); return () => {} } },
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
  const headers = { 'x-dsh-svs-token': token }
  const raw = await (await fetch(`${base}/api/canvas?sessionId=${SID}&workspaceId=w`, { headers })).json()
  eq(raw.nodes.find((n) => n.id === 'd').params.values.hook, '新钩子', '默认读已走投影（JSON 值）')
  eq(raw.nodes.find((n) => n.id === 'd').params.values.beat, '旧节拍', '默认读保留 dirty')
  eq(raw.projection?.dirtyKept, 1, '响应带投影统计')
  const projected = await (await fetch(`${base}/api/canvas?values=project&sessionId=${SID}&workspaceId=w`, { headers })).json()
  eq(projected.nodes.find((n) => n.id === 'd').params.values.hook, '新钩子', '显式 ?values=project 同样投影')
  eq(JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8')).nodes.find((n) => n.id === 'd').params.values.hook, '旧钩子', '投影不落盘')

  // 回退口：?values=stored 或项目开关 false
  const file = join(ws, 'canvas', SID, 'project.json')
  const stored = await (await fetch(`${base}/api/canvas?values=stored&sessionId=${SID}&workspaceId=w`, { headers })).json()
  eq(stored.nodes.find((n) => n.id === 'd').params.values.hook, '旧钩子', '?values=stored 强制读存量')
  const p0 = JSON.parse(readFileSync(file, 'utf8'))
  p0.settings = { ...(p0.settings || {}), features: { ...(p0.settings?.features || {}), valuesProjection: false } }
  writeFileSync(file, JSON.stringify(p0, null, 2))
  const optedOut = await (await fetch(`${base}/api/canvas?sessionId=${SID}&workspaceId=w`, { headers })).json()
  eq(optedOut.nodes.find((n) => n.id === 'd').params.values.hook, '旧钩子', '项目开关 false → 读存量')

  // 投影模式下没有 dirty：canvas_pull(apply) 必须是 no-op
  const p1 = JSON.parse(readFileSync(file, 'utf8'))
  p1.settings = { ...(p1.settings || {}), features: { ...(p1.settings?.features || {}), valuesProjection: true } }
  p1.nodes.find((n) => n.id === 'd').params.dirty = []
  writeFileSync(file, JSON.stringify(p1, null, 2))
  const T = Object.fromEntries(tools.map((t) => [t.name, t]))
  const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }
  const pulled = await T.canvas_pull.execute({ sessionId: SID, workspaceId: 'w', apply: true }, exec)
  ok(pulled.ok === true && pulled.changed === false && pulled.projection === true, '投影模式无 dirty → pull no-op', JSON.stringify(pulled))
  eq(JSON.parse(readFileSync(file, 'utf8')).rev, p1.rev, 'pull no-op 不改 rev')
  ok(Array.isArray(pulled.nodes) && pulled.nodes.length > 0, 'no-op 仍返回节点清单（契约不变）', JSON.stringify(pulled.nodes))

  // pull 读 / canvas_get_node 与 GET /canvas 同一套投影值（不再两份真相）
  const readPull = await T.canvas_pull.execute({ sessionId: SID, workspaceId: 'w' }, exec)
  eq(readPull.nodes.find((n) => n.nodeId === 'd')?.values?.hook, '新钩子', 'pull 读 = 投影值')
  const got = await T.canvas_get_node.execute({ sessionId: SID, workspaceId: 'w', nodeId: 'd' }, exec)
  eq(got.node.params.values.hook, '新钩子', 'canvas_get_node = 投影值')

  // 投影失败要出声：路径取不到 → stats.errors / failed
  const p2 = JSON.parse(readFileSync(file, 'utf8'))
  p2.nodes.push({ id: 'bad', kind: 'entity', title: '坏投影', order: 9, createdAt: 1, updatedAt: 1, params: {
    source: { dataset: 'outline', path: 'episodes[9]' },
    fields: [{ key: 'hook', label: '钩子', type: 'text', path: 'hook', editable: true }],
    values: { hook: '幽灵值' },
  } })
  writeFileSync(file, JSON.stringify(p2, null, 2))
  const failedRead = await (await fetch(`${base}/api/canvas?sessionId=${SID}&workspaceId=w`, { headers })).json()
  ok(failedRead.projection?.errors >= 1, '投影失败计入 errors', JSON.stringify(failedRead.projection).slice(0, 200))
  ok((failedRead.projection?.failed || []).some((f) => f.nodeId === 'bad'), 'failed 指名节点', JSON.stringify(failedRead.projection?.failed))
  await new Promise((r) => server.close(r))
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
