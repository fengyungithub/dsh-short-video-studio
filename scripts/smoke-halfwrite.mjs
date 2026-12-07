/**
 * 冒烟：字段回写的「半写回滚」
 *
 * 让 project.json 落盘失败（canvas 目录只读），断言：
 *   ① 返回 500；
 *   ② 数据集文件被回滚到写入前的字节（不留下 dataset 新、base 旧的坏状态）。
 *
 * 用法：node scripts/smoke-halfwrite.mjs
 */
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')

let passed = 0
let failed = 0
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-halfwrite-'))
const SID = 'h1'
const canvasDir = join(ws, 'canvas', SID)
mkdirSync(canvasDir, { recursive: true })
const dsPath = join(ws, 'd.json')
const dsText = JSON.stringify({ episodes: [{ hook: '旧钩子', body: '旧正文' }] }, null, 2) + '\n'
writeFileSync(dsPath, dsText)
const project = {
  schemaVersion: 1, sessionId: SID, settings: {}, approvals: {},
  datasets: { outline: { jsonPath: 'd.json', rev: 1 } },
  nodes: [{
    id: 'd', kind: 'entity', title: '卡', group: 'g', status: 'ready', order: 1, createdAt: 1, updatedAt: 1,
    params: {
      source: { dataset: 'outline', path: 'episodes[0]' },
      fields: [{ key: 'hook', label: '钩子', type: 'text', path: 'hook', editable: true }],
      values: { hook: '旧钩子' },
    },
  }, {
    id: 't', kind: 'text', title: '正文', group: 'g', status: 'ready', content: '旧正文', order: 2, createdAt: 1, updatedAt: 1,
    params: { source: { dataset: 'outline', path: 'episodes[0]', fields: ['body'] }, values: { body: '旧正文' } },
  }],
}
writeFileSync(join(canvasDir, 'project.json'), JSON.stringify(project, null, 2))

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
    try { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: String(e?.message || e) })) } catch { /* closed */ }
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/dsh-short-video-studio`
const html = await (await fetch(base + '/')).text()
const token = (html.match(/__DSH_SVS_TOKEN__ = "([^"]+)"/) || [])[1]
const post = (path, body) => fetch(`${base}/api${path}?sessionId=${SID}&workspaceId=w`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-svs-token': token }, body: JSON.stringify(body),
})

try {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    console.log('  ok - 跳过（root 无法用 chmod 制造写失败）')
    passed++
  } else {
    chmodSync(canvasDir, 0o555)
    const r = await post('/canvas/node/d/fields', { changes: { hook: '新钩子' } })
    ok(r.status === 500, 'project 落盘失败 → 500', String(r.status))
    ok(readFileSync(dsPath, 'utf8') === dsText, '数据集已回滚到写入前字节', readFileSync(dsPath, 'utf8').slice(0, 80))

    // 复杂写入（/canvas/node 单字段 text）同样要回滚，不能留 dataset 新、project 旧
    const r2 = await post('/canvas/node', { id: 't', content: '新正文' })
    ok(r2.status === 500, '复杂写入落盘失败 → 500', String(r2.status))
    eq(JSON.parse(readFileSync(dsPath, 'utf8')).episodes[0].body, '旧正文', '复杂写入的数据集也回滚了')
    const p = JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8'))
    ok(p.nodes.find((n) => n.id === 'd').params?.base?.hook === undefined, 'project 未被部分写（无新 base）')
  }
} finally {
  try { chmodSync(canvasDir, 0o755) } catch { /* ignore */ }
  await new Promise((r) => server.close(r))
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
