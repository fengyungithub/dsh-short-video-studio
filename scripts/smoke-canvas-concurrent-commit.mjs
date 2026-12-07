/**
 * 冒烟：长任务（渲染）提交时合并并发编辑，不整份覆盖
 *
 * 复现的问题：runRender 开头读整份 project，采样几分钟后写回旧快照——
 * 期间用户在画布上改的字段会被覆盖（last-writer-wins）。
 *
 * 断言：
 *   ① 磁盘被并发改过 → 只覆盖本次拥有的节点（渲染节点 / 提示词节点），其它改动保留；
 *   ② 提交返回 merged=true，并带一条 warning（runRender 会转进 warnings）；
 *   ③ 磁盘没变 → 走快路径，merged=false。
 *
 * 用法：node scripts/smoke-canvas-concurrent-commit.mjs
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stableStringify } from '../lib/dataset.js'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply, _internals } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-concurrent-'))
const SID = 's1'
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
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }
const call = (n, a) => T[n].execute({ sessionId: SID, workspaceId: 'w', ...a }, exec)
const projectFile = join(ws, 'canvas', SID, 'project.json')
const readProject = () => JSON.parse(readFileSync(projectFile, 'utf8'))

console.log('# 0 准备：两张卡')
const created = await call('canvas_put', {
  nodes: [
    { kind: 'text', title: '卡 A', group: 'G', content: 'A 原值' },
    { kind: 'text', title: '卡 B', group: 'G', content: 'B 原值' },
  ],
})
ok(created.ok === true, '写入两张卡', created.error)
const ids = Object.fromEntries(created.nodes.map((n) => [n.title, n.nodeId]))
ok(Boolean(ids['卡 A'] && ids['卡 B']), '拿到节点 id', JSON.stringify(ids))

console.log('# 1 模拟渲染：快照 + 并发编辑 + 提交合并')
{
  // runRender 读入时的快照
  const snapshot = readProject()
  const snapshotText = stableStringify(snapshot)

  // 并发：用户在渲染期间改了卡 A（直接改盘，模拟另一个请求）
  const live = readProject()
  live.nodes.find((n) => n.id === ids['卡 A']).content = 'A 并发改'
  writeFileSync(projectFile, JSON.stringify(live, null, 2))

  // 渲染完成：改写卡 B，并新增提示词节点
  snapshot.nodes.find((n) => n.id === ids['卡 B']).content = 'B 渲染结果'
  snapshot.nodes.push({ id: 'pb1', kind: 'text', title: 'B 提示词', group: 'G', content: '渲染写入的提示词', params: { promptBank: true }, createdAt: Date.now(), updatedAt: Date.now(), order: 99, status: 'ready' })

  const r = await _internals.commitRenderProject(ws, SID, snapshot, snapshotText, [ids['卡 B'], 'pb1'])
  ok(r.merged === true, '走了合并路径（merged=true）', JSON.stringify(r))

  const after = readProject()
  ok(after.nodes.find((n) => n.id === ids['卡 A']).content === 'A 并发改', '并发编辑的卡 A 未被覆盖')
  ok(after.nodes.find((n) => n.id === ids['卡 B']).content === 'B 渲染结果', '渲染结果写入了卡 B')
  ok(Boolean(after.nodes.find((n) => n.id === 'pb1')), '提示词节点已添加')
}

console.log('# 2 磁盘没变 → 快路径')
{
  const snapshot = readProject()
  const snapshotText = stableStringify(snapshot)
  snapshot.nodes.find((n) => n.id === ids['卡 B']).content = 'B 二次渲染'
  const r = await _internals.commitRenderProject(ws, SID, snapshot, snapshotText, [ids['卡 B']])
  ok(r.merged === false, 'merged=false（快路径）', JSON.stringify(r))
  const after = readProject()
  ok(after.nodes.find((n) => n.id === ids['卡 B']).content === 'B 二次渲染', '快路径写入成功')
  ok(after.nodes.find((n) => n.id === ids['卡 A']).content === 'A 并发改', '其它节点保持不变')
}

console.log('# 3 并发新增的节点也不会被抹掉')
{
  const snapshot = readProject()
  const snapshotText = stableStringify(snapshot)
  const live = readProject()
  live.nodes.push({ id: 'new-by-user', kind: 'text', title: '用户新建', group: 'G', content: 'x', params: {}, createdAt: Date.now(), updatedAt: Date.now(), order: 100, status: 'ready' })
  writeFileSync(projectFile, JSON.stringify(live, null, 2))
  snapshot.nodes.find((n) => n.id === ids['卡 B']).content = 'B 三次渲染'
  const r = await _internals.commitRenderProject(ws, SID, snapshot, snapshotText, [ids['卡 B']])
  ok(r.merged === true, '合并路径')
  const after = readProject()
  ok(Boolean(after.nodes.find((n) => n.id === 'new-by-user')), '并发新建的节点保留')
  ok(after.nodes.find((n) => n.id === ids['卡 B']).content === 'B 三次渲染', '渲染结果仍写入')
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
