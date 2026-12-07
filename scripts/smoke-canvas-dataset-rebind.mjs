/**
 * 冒烟：数据集重绑保护
 *
 * 复现的问题：同一会话里 `dataset.name` 固定（cast/art/…），换作品或换文件时
 * 旧实现直接 `project.datasets[name] = { jsonPath: 新路径 }`——旧节点的
 * `source.path` 全指到另一份数据上，读写都会串。
 *
 * 断言：
 *   ① 同名数据集换路径 → 默认冲突，整批不写；
 *   ② 冲突信息给出「已绑定 X / 本次 Y」与解法；
 *   ③ plan.dataset.rebind = true 才允许换绑；
 *   ④ 换绑后新数据集生效。
 *
 * 用法：node scripts/smoke-canvas-dataset-rebind.mjs
 */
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

const ws = mkdtempSync(join(tmpdir(), 'smoke-rebind-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'out'), { recursive: true })
const projectFile = join(ws, 'canvas', SID, 'project.json')
writeFileSync(join(ws, 'out', 'a.json'), JSON.stringify({ scenes: [{ id: 'S01', a: 'A' }] }, null, 2))
writeFileSync(join(ws, 'out', 'b.json'), JSON.stringify({ scenes: [{ id: 'S01', a: 'B' }] }, null, 2))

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

const mkPlan = (datasetPath, extra = {}) => ({
  schemaVersion: 1,
  skill: 'smoke',
  dataset: { name: 'art', path: datasetPath, ...extra },
  nodes: [{
    key: 'e0', kind: 'entity', title: 'E0', group: 'G',
    source: { path: 'scenes[0]', expectedId: 'S01' },
    fields: [{ key: 'a', label: 'a', type: 'text', path: 'a', editable: true }],
    values: {},
  }],
})

console.log('# 1 首次投影：绑定 out/a.json')
{
  const r = await call('canvas_apply', { plan: mkPlan('out/a.json') })
  ok(r.ok === true && r.created === 1, `创建 1 个节点（实际 ${r.created}）`, r.error)
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  ok(p.datasets.art.jsonPath === 'out/a.json', '数据集已登记', JSON.stringify(p.datasets))
}

console.log('# 2 换成 out/b.json（未声明 rebind）→ 冲突，整批不写')
{
  const before = readFileSync(projectFile, 'utf8')
  const r = await call('canvas_apply', { plan: mkPlan('out/b.json') })
  ok(r.ok === false, '返回 ok=false', JSON.stringify({ ok: r.ok }))
  ok((r.conflicts || []).some((c) => String(c.reason || '').includes('out/a.json') && String(c.reason || '').includes('out/b.json')), '冲突说明已绑定路径与本次路径', JSON.stringify(r.conflicts))
  ok(readFileSync(projectFile, 'utf8') === before, 'project 未改动')
}

console.log('# 3 显式 rebind → 允许换绑')
{
  const r = await call('canvas_apply', { plan: mkPlan('out/b.json', { rebind: true }) })
  ok(r.ok === true, '换绑成功', r.error)
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  ok(p.datasets.art.jsonPath === 'out/b.json', '数据集指向新文件')
  const node = p.nodes[0]
  ok(node.params.values.a === 'B', '节点读到的是新文件的内容', node.params.values.a)
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
