/**
 * 冒烟：工具写路径的 session 锁（P3）
 *
 * canvas_put / canvas_apply / canvas_pull / canvas_export_report 与 commit 共用一把锁：
 * 并发的「读-改-写」不能互相覆盖。
 *
 * 用法：node scripts/smoke-tool-locks.mjs
 */
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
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

const ws = mkdtempSync(join(tmpdir(), 'smoke-locks-'))
const SID = 'l1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }
const call = (n, a) => T[n].execute({ sessionId: SID, workspaceId: 'w', ...a }, exec)
const read = () => JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8'))

try {
  console.log('# 1 两个并发 canvas_put 都落盘')
  {
    const [a, b] = await Promise.all([
      call('canvas_put', { nodes: [{ kind: 'text', title: '并发 A', content: 'A' }] }),
      call('canvas_put', { nodes: [{ kind: 'text', title: '并发 B', content: 'B' }] }),
    ])
    ok(a.ok !== false && b.ok !== false, '两次 put 都成功', JSON.stringify([a, b]).slice(0, 200))
    const titles = read().nodes.map((n) => n.title).sort()
    ok(titles.includes('并发 A') && titles.includes('并发 B'), '两个节点都在盘上', JSON.stringify(titles))
  }

  console.log('# 2 并发 canvas_put 与 canvas_pull 不互相丢写')
  {
    const base = await call('canvas_put', { nodes: [{ kind: 'text', title: '基线', content: 'x' }] })
    const baseId = base.nodes?.[0]?.nodeId || read().nodes.find((n) => n.title === '基线').id
    // 没有 canvas_commit 工具：这里验证 put 与 pull 并发也不丢（pull 也走同一把锁）
    const [p2, pull] = await Promise.all([
      call('canvas_put', { nodes: [{ kind: 'text', title: '并发 D', content: 'D' }] }),
      call('canvas_pull', {}),
    ])
    ok(p2.ok !== false && pull.ok !== false, 'put 与 pull 并发成功', JSON.stringify([p2, pull]).slice(0, 200))
    const titles = read().nodes.map((n) => n.title)
    ok(titles.includes('并发 D'), '并发 D 落盘')
    eq(read().nodes.find((n) => n.id === baseId)?.title, '基线', '基线节点未被覆盖')
  }
} finally {
  // nothing
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
