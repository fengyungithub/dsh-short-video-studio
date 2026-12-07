/**
 * 冒烟：1.x 工具名兼容别名（2.0 发布契约的一部分）
 *
 * 2.0 把画布写入收敛到 `canvas_put` / `canvas_set_state`，下线了 4 个 1.x 工具。
 * 外部 skill 不在本包里，按旧名字写，直接删会把它们从「能跑」变成「调用不存在的
 * 工具」。本脚本守住这条兼容承诺：
 *
 *   ① 4 个旧名字**都已注册**（否则调用方只会看到 unknown tool）；
 *   ② `canvas_write_node` → 真写进画布（新增 / 按 nodeId 更新都不重复建节点）；
 *   ③ `canvas_group_nodes` / `canvas_reorder` → 真的改到 project.json；
 *   ④ `canvas_write_prompt_bank` **不假装执行**：返回定向报错，指向 params.prompt
 *      与 migrate-prompt-bank（语义已反转，静默转发会丢分段）。
 *
 * 用法：node scripts/smoke-legacy-aliases.mjs
 */
process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
process.env.DSH_SVS_TEXT_EXPORT = 'off' // 别名不测导出，省掉 PDF/HTML 渲染

import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { apply } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (name, cond, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-legacy-'))
mkdirSync(join(ws, 'out'), { recursive: true })
const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [] }), list: () => [{ id: 'w', path: ws, sessionIds: [] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const sid = 's-legacy'
const call = (name, args) => T[name].execute({ sessionId: sid, workspaceId: 'w', ...args }, { agent: { id: sid, session: { id: sid, meta: { cwd: ws } } } })
const readProject = () => JSON.parse(readFileSync(join(ws, 'canvas', sid, 'project.json'), 'utf8'))

console.log('# [1] 旧名字仍有注册（不能是 unknown tool）')
for (const name of ['canvas_write_node', 'canvas_group_nodes', 'canvas_reorder', 'canvas_write_prompt_bank']) {
  ok(`${name} 已注册`, !!T[name])
}

console.log('# [2] canvas_write_node → 真写进画布')
const w1 = await call('canvas_write_node', { kind: 'text', title: '项目简报', group: '⓪ 简报', content: '# 简报\n正文' })
ok('返回 ok', w1.ok === true, JSON.stringify(w1))
ok('返回 nodeId', typeof w1.nodeId === 'string' && w1.nodeId.length > 0)
ok('返回兼容 warning（指向 canvas_put）', String(w1.warning || '').includes('canvas_put'), w1.warning)
let project = readProject()
const brief = project.nodes.find((n) => n.title === '项目简报')
ok('画布上真的有这个节点', !!brief)
ok('kind = text', brief?.kind === 'text', brief?.kind)
ok('content 落盘', String(brief?.content || '').includes('正文'))
ok('group 落盘', brief?.group === '⓪ 简报', brief?.group)

const w2 = await call('canvas_write_node', { kind: 'text', nodeId: brief.id, title: '项目简报', group: '⓪ 简报', content: '# 简报\n改过的正文' })
ok('按 nodeId 更新返回同一个 id', w2.nodeId === brief.id, `${w2.nodeId} vs ${brief.id}`)
project = readProject()
const briefs = project.nodes.filter((n) => n.title === '项目简报')
ok('更新不新增兄弟节点', briefs.length === 1, `实际 ${briefs.length} 个`)
ok('内容确实被改', String(briefs[0]?.content || '').includes('改过的正文'))

const w3 = await call('canvas_write_node', { kind: 'table', title: '镜头表', group: '④ 镜头表', content: '| 镜头 | 时长 |\n| --- | --- |\n| S01 | 5s |' })
ok('table kind 也走通', w3.ok === true && !!w3.nodeId, JSON.stringify(w3))
project = readProject()
ok('table 节点 kind = table', project.nodes.find((n) => n.title === '镜头表')?.kind === 'table')

const w4 = await call('canvas_write_node', { kind: 'text', title: '', content: '' })
ok('缺 title → ok:false（不静默成功）', w4.ok === false, JSON.stringify(w4))

console.log('# [3] canvas_group_nodes → 改真分组')
const tableNode = readProject().nodes.find((n) => n.title === '镜头表')
const g = await call('canvas_group_nodes', { nodeIds: [brief.id, tableNode.id], group: '迁移分组' })
ok('返回 ok', g.ok === true, JSON.stringify(g))
ok('moved = 2', g.moved === 2, String(g.moved))
project = readProject()
ok('两个节点都进了新分组', project.nodes.filter((n) => n.group === '迁移分组').length === 2)
ok('返回兼容 warning', String(g.warning || '').includes('canvas_put') || String(g.warning || '').includes('canvas_set_state'))

console.log('# [4] canvas_reorder → 改真顺序')
const before = readProject().nodes.map((n) => n.id)
const reversed = [...before].reverse()
const r = await call('canvas_reorder', { nodeIds: reversed })
ok('返回 ok', r.ok === true, JSON.stringify(r))
project = readProject()
ok('节点数组顺序按给定重排', JSON.stringify(project.nodes.map((n) => n.id)) === JSON.stringify(reversed), JSON.stringify(project.nodes.map((n) => n.id)))
ok('order 字段与数组下标一致', project.nodes.every((n, i) => n.order === i))
ok('返回兼容 warning', String(r.warning || '').includes('canvas_put') || String(r.warning || '').includes('order'))

console.log('# [5] canvas_write_prompt_bank → 定向报错，不假装执行')
const p = await call('canvas_write_prompt_bank', { title: '提示词', prompts: { fast: 'a', balanced: 'b', quality: 'c' } })
ok('返回 ok:false', p.ok === false, JSON.stringify(p))
ok('报错说明废弃原因（分档提示词库）', /废弃|不再分档/.test(String(p.error || '')), p.error)
ok('报错给出可用替代（params.prompt）', String(p.error || '').includes('params.prompt'), p.error)
ok('报错给出迁移脚本', String(p.error || '').includes('migrate-prompt-bank'), p.error)
const afterPromptBank = readProject().nodes.length
ok('没有偷偷建节点', afterPromptBank === project.nodes.length, `${afterPromptBank} vs ${project.nodes.length}`)

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
process.exit(failed === 0 ? 0 : 1)
