/**
 * 冒烟：稳定业务 ID（entityId）与 source.expectedId 断言
 *
 * 复现的问题：plan 的 key / source.path 多按数组下标写，数据插入或重排后，
 * 旧卡、旧图会被错绑到另一个对象（内容互换、媒体错人）。
 *
 * 断言：
 *   ① 投影写入 params.entityId；
 *   ② 数组重排后重投 → 每个 entityId 仍对应原节点 id，内容跟随业务对象；
 *   ③ source.expectedId 与数据里的 id 不符 → 冲突，整批不写。
 *
 * 用法：node scripts/smoke-canvas-entity-id.mjs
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

const ws = mkdtempSync(join(tmpdir(), 'smoke-entity-id-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'out'), { recursive: true })
const dataRel = 'out/scenes.json'
const dataAbs = join(ws, dataRel)
const projectFile = join(ws, 'canvas', SID, 'project.json')

const writeData = (scenes) => writeFileSync(dataAbs, JSON.stringify({ scenes }, null, 2))
writeData([{ id: 'S01', a: 'A 内容' }, { id: 'S02', a: 'B 内容' }])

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
const readProject = () => JSON.parse(readFileSync(projectFile, 'utf8'))

const planNode = (i, id, title) => ({
  key: `scenes[${i}]`,
  entityId: `scene:${id}`,
  kind: 'entity',
  title,
  group: 'G',
  source: { path: `scenes[${i}]`, expectedId: id },
  fields: [{ key: 'a', label: 'a', type: 'text', path: 'a', editable: true }],
  values: {},
})
const mkPlan = (nodes) => ({ schemaVersion: 1, skill: 'smoke', dataset: { name: 'scenes', path: dataRel }, nodes })

console.log('# 1 首次投影：写入 entityId')
{
  const r = await call('canvas_apply', { plan: mkPlan([planNode(0, 'S01', 'S01 卡'), planNode(1, 'S02', 'S02 卡')]) })
  ok(r.ok === true && r.created === 2, `创建 2 个节点（实际 ${r.created}）`, r.error)
  const p = readProject()
  const s01 = p.nodes.find((n) => n.params?.entityId === 'scene:S01')
  const s02 = p.nodes.find((n) => n.params?.entityId === 'scene:S02')
  ok(Boolean(s01 && s02), '两个节点都带 entityId')
  ok(s01.params.values.a === 'A 内容' && s02.params.values.a === 'B 内容', '内容对应正确')
}

console.log('# 2 数组重排后重投：按 entityId 认领，不错绑')
{
  const before = readProject()
  const idS01 = before.nodes.find((n) => n.params?.entityId === 'scene:S01').id
  const idS02 = before.nodes.find((n) => n.params?.entityId === 'scene:S02').id

  // 数据重排：S02 在前
  writeData([{ id: 'S02', a: 'B 内容' }, { id: 'S01', a: 'A 内容' }])
  // plan 跟着重排（下标变了，但 entityId 不变）
  const r = await call('canvas_apply', { plan: mkPlan([planNode(0, 'S02', 'S02 卡'), planNode(1, 'S01', 'S01 卡')]) })
  ok(r.ok === true, '重投成功', r.error)

  const after = readProject()
  ok(after.nodes.length === 2, `仍是 2 个节点（实际 ${after.nodes.length}）`)
  const nS01 = after.nodes.find((n) => n.params?.entityId === 'scene:S01')
  const nS02 = after.nodes.find((n) => n.params?.entityId === 'scene:S02')
  ok(nS01.id === idS01 && nS02.id === idS02, '节点 id 没变（没有新建/互换节点）', JSON.stringify({ idS01, now: nS01.id, idS02, now2: nS02.id }))
  ok(nS01.params.values.a === 'A 内容' && nS02.params.values.a === 'B 内容', '内容仍跟着业务对象')
  ok(nS01.params.source.path === 'scenes[1]' && nS02.params.source.path === 'scenes[0]', '数据坐标已随重排更新')
}

console.log('# 3 expectedId 与数据不符 → 冲突，整批不写')
{
  // 数据里的 id 被改掉（模拟换了作品 / 上游重写），plan 仍期望 S01
  writeData([{ id: 'S99', a: '别的对象' }, { id: 'S01', a: 'A 内容' }])
  const beforeText = readFileSync(projectFile, 'utf8')
  // 旧的 plan（按下标 scenes[0] 写）拿到新数据：下标 0 现在不是 S01
  const r = await call('canvas_apply', { plan: mkPlan([planNode(0, 'S01', 'S01 卡')]) })
  ok(r.ok === false, '返回 ok=false', JSON.stringify({ ok: r.ok }))
  ok((r.conflicts || []).some((c) => String(c.reason || '').includes('数据身份不匹配')), '冲突原因指向身份不匹配', JSON.stringify(r.conflicts))
  ok(readFileSync(projectFile, 'utf8') === beforeText, 'project 未改动（整批不写）')
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
