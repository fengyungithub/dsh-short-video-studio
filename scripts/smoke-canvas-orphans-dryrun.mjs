/**
 * 冒烟：孤儿节点报告 + canvas_put dryRun 纯化
 *
 * ① canvas_apply 应报告「本数据集里已不在本次 plan 中」的节点，但不删除；
 * ② canvas_put 的 dryRun 只校验不落地（以前会把媒体/报告拷进 canvas/）。
 *
 * 用法：node scripts/smoke-canvas-orphans-dryrun.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs'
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

const ws = mkdtempSync(join(tmpdir(), 'smoke-orphan-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'src'), { recursive: true })
writeFileSync(join(ws, 'src', 'a.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'))
writeFileSync(join(ws, 'src', 'd.json'), JSON.stringify({ objs: [{ id: 'A', v: 'a' }, { id: 'B', v: 'b' }] }, null, 2))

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

const nodeOf = (i) => ({
  key: `objs[${i}]`, entityId: `obj:${i}`, kind: 'entity', title: `E${i}`, group: 'G',
  source: { path: `objs[${i}]`, expectedId: String.fromCharCode(65 + i) },
  fields: [{ key: 'v', label: 'v', type: 'text', path: 'v', editable: true }], values: {},
})
const mkPlan = (nodes) => ({ schemaVersion: 1, skill: 'smoke', dataset: { name: 'd', path: 'src/d.json' }, nodes })

console.log('# 1 首次投影：无孤儿')
{
  const r = await call('canvas_apply', { plan: mkPlan([nodeOf(0), nodeOf(1)]) })
  ok(r.ok === true && r.created === 2, '创建 2 个节点', r.error)
  ok(Array.isArray(r.orphans) && r.orphans.length === 0, '无孤儿', JSON.stringify(r.orphans))
}

console.log('# 2 plan 少了 B → 报告孤儿，但不删除')
{
  const r = await call('canvas_apply', { plan: mkPlan([nodeOf(0)]) })
  ok(r.ok === true, '投影成功', r.error)
  ok((r.orphans || []).length === 1, `孤儿 1 个（实际 ${(r.orphans || []).length}）`, JSON.stringify(r.orphans))
  ok(r.orphans[0].title === 'E1', '孤儿是 E1', JSON.stringify(r.orphans))
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  ok(p.nodes.length === 2, '节点没被删除（仍是 2 个）')
}

console.log('# 3 canvas_put dryRun 不落地')
{
  const canvasDir = join(ws, 'canvas', SID)
  const before = existsSync(canvasDir) ? readdirSync(canvasDir).filter((f) => f !== 'project.json') : []
  const r = await call('canvas_put', { nodes: [{ kind: 'image', title: '临时图', group: 'G', path: 'src/a.png' }], dryRun: true })
  ok(r.ok === true && r.nodes[0].action === 'created', 'dryRun 报 created', JSON.stringify(r.nodes))
  const after = readdirSync(canvasDir).filter((f) => f !== 'project.json')
  ok(after.length === before.length, 'dryRun 没有拷贝媒体文件', JSON.stringify(after))
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  ok(!p.nodes.some((n) => n.title === '临时图'), 'dryRun 没有建节点')
}

console.log('# 4 dryRun 缺文件 → 明确失败（但仍不落地）')
{
  const r = await call('canvas_put', { nodes: [{ kind: 'image', title: '坏图', group: 'G', path: 'src/nope.png' }], dryRun: true })
  ok(r.nodes[0].action === 'failed' && /媒体文件不存在/.test(String(r.nodes[0].error)), '报文件不存在', JSON.stringify(r.nodes))
}

console.log('# 5 真写：这次才拷贝')
{
  const r = await call('canvas_put', { nodes: [{ kind: 'image', title: '真图', group: 'G', path: 'src/a.png' }] })
  ok(r.ok === true && r.nodes[0].action === 'created', '真写成功', JSON.stringify(r.nodes))
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const node = p.nodes.find((n) => n.title === '真图')
  ok(String(node.media).startsWith(`canvas/${SID}/`) && existsSync(join(ws, node.media)), '媒体已落地到 canvas/')
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
