/**
 * 冒烟：canvas_apply 冲突时**整批不写**
 *
 * 旧行为：循环里遇到冲突节点就 continue，其余节点照写，最后返回 ok:false
 * 并说「未写入」——用户看到失败，画布其实已改了一半。
 *
 * 断言：
 *   ① 有一个节点冲突 → ok:false，created/updated 都是 0；
 *   ② 其它节点的改动没有落盘（标题仍是旧值）；
 *   ③ 数据集 JSON 没有被写；
 *   ④ 冲突消失后重跑 → 正常提交。
 *
 * 用法：node scripts/smoke-canvas-apply-atomic.mjs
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

const ws = mkdtempSync(join(tmpdir(), 'smoke-apply-atomic-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'out'), { recursive: true })
const dataRel = 'out/d.json'
const dataAbs = join(ws, dataRel)
const projectFile = join(ws, 'canvas', SID, 'project.json')
writeFileSync(dataAbs, JSON.stringify({ scenes: [{ a: 'A0' }, { b: 'B0' }] }, null, 2))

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

const plan = (title1 = 'E1') => ({
  schemaVersion: 1,
  skill: 'smoke',
  dataset: { name: 'd', path: dataRel },
  nodes: [
    { key: 'e0', kind: 'entity', title: 'E0', group: 'G', source: { path: 'scenes[0]' }, fields: [{ key: 'a', label: 'a', type: 'text', path: 'a', editable: true }], values: {} },
    { key: 'e1', kind: 'entity', title: title1, group: 'G', source: { path: 'scenes[1]' }, fields: [{ key: 'b', label: 'b', type: 'text', path: 'b', editable: true }], values: {} },
  ],
})

console.log('# 0 首次投影')
{
  const r = await call('canvas_apply', { plan: plan() })
  ok(r.ok === true && r.created === 2, `创建 2 个节点（实际 ${r.created}）`, r.error)
}

console.log('# 1 一个节点冲突 + 另一个节点要改名 → 整批不写')
{
  // e0：画布改了、JSON 也改了 → 冲突
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const n0 = p.nodes.find((n) => n.params?.key === 'e0')
  n0.params.values.a = '画布 A'
  n0.params.dirty = ['a']
  writeFileSync(projectFile, JSON.stringify(p, null, 2))
  const j = JSON.parse(readFileSync(dataAbs, 'utf8'))
  j.scenes[0].a = 'JSON A'
  writeFileSync(dataAbs, JSON.stringify(j, null, 2))
  const before = readFileSync(projectFile, 'utf8')

  const r = await call('canvas_apply', { plan: plan('E1 改名') })
  ok(r.ok === false, '返回 ok=false', JSON.stringify({ ok: r.ok }))
  ok(r.created === 0 && r.updated === 0, `created/updated 都是 0（实际 ${r.created}/${r.updated}）`)
  ok((r.conflicts || []).length === 1, `1 个冲突（实际 ${(r.conflicts || []).length}）`)
  const after = readFileSync(projectFile, 'utf8')
  ok(after === before, 'project 文件完全没变（连其它节点的改动也没写）')
  const n1 = JSON.parse(after).nodes.find((n) => n.params?.key === 'e1')
  ok(n1.title === 'E1', '另一个节点没有改名', n1.title)
  const j2 = JSON.parse(readFileSync(dataAbs, 'utf8'))
  ok(j2.scenes[1].b === 'B0', '数据集没被改写')
}

console.log('# 2 冲突消失后重跑 → 正常提交')
{
  const j = JSON.parse(readFileSync(dataAbs, 'utf8'))
  j.scenes[0].a = 'A0'
  writeFileSync(dataAbs, JSON.stringify(j, null, 2))
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const n0 = p.nodes.find((n) => n.params?.key === 'e0')
  n0.params.values.a = 'A0'
  n0.params.dirty = []
  writeFileSync(projectFile, JSON.stringify(p, null, 2))

  const r = await call('canvas_apply', { plan: plan('E1 改名') })
  ok(r.ok === true && r.updated === 1, `改名成功（updated=${r.updated}）`, r.error)
  const n1 = JSON.parse(readFileSync(projectFile, 'utf8')).nodes.find((n) => n.params?.key === 'e1')
  ok(n1.title === 'E1 改名', '标题已更新', n1.title)
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
