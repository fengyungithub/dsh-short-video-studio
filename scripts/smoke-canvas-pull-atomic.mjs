/**
 * 冒烟：canvas_pull({apply:true}) 的整批原子性
 *
 * 回归点（v1.26）：旧实现边比对边写，字段冲突对象没有 dataset，
 * 写盘条件却只检查 `c.dataset === dsName` —— 结果「一个字段冲突、
 * 另一个字段已落盘」，工具却返回 ok:false（「未写入」）。
 *
 * 断言：
 *   ① 任一字段冲突 → 整批不写（JSON 一个字段都不变），applied 为空；
 *   ② 冲突项带 dataset，便于 UI/skill 定位；
 *   ③ 冲突消失后重跑 → 两个字段都写回，dirty 清空。
 *
 * 用法：node scripts/smoke-canvas-pull-atomic.mjs
 */
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPlan } from '../skills/novel-storyboard/scripts/plan.mjs'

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

const ws = mkdtempSync(join(tmpdir(), 'smoke-pull-atomic-'))
const SID = 's1'
mkdirSync(join(ws, 'out'), { recursive: true })
const dataRel = 'out/渡口-storyboard.json'
const dataAbs = join(ws, dataRel)
copyFileSync(new URL('../skills/novel-storyboard/examples/渡口-storyboard.json', import.meta.url), dataAbs)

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
const projectFile = join(ws, 'canvas', SID, 'project.json')

const board = JSON.parse(readFileSync(dataAbs, 'utf8'))
const plan = buildPlan(board, { datasetPath: dataRel })

console.log('# 0 投影')
{
  const r = await call('canvas_apply', { plan })
  ok(r.ok === true && r.created === 10, `投影 10 个段卡（实际 ${r.created}）`, r.error)
}

const seg = board.episodes[0].segments[0]
const project = JSON.parse(readFileSync(projectFile, 'utf8'))
const node = project.nodes.find((n) => n.params?.key === 'storyboard:episodes[0].segments[0]')
const editable = (node?.params?.fields || []).filter((f) => f.editable === true && f.path)
const [fa, fb] = editable
const original = { [fa.key]: seg[fa.path], [fb.key]: seg[fb.path] }

console.log('# 1 一个字段冲突 → 整批不写')
{
  // 两边都改：A 在 JSON 侧被别人改过（→ 冲突），B 正常
  const j = JSON.parse(readFileSync(dataAbs, 'utf8'))
  j.episodes[0].segments[0][fa.path] = 'JSON 侧改过 A'
  writeFileSync(dataAbs, JSON.stringify(j, null, 2))

  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const n = p.nodes.find((x) => x.params?.key === 'storyboard:episodes[0].segments[0]')
  n.params.values[fa.key] = '画布改过 A'
  n.params.values[fb.key] = '画布改过 B'
  n.params.dirty = [fa.key, fb.key]
  writeFileSync(projectFile, JSON.stringify(p, null, 2))

  const r = await call('canvas_pull', { apply: true })
  ok(r.ok === false, '返回 ok=false', JSON.stringify(r))
  ok(r.applied.length === 0, `applied 为空（实际 ${r.applied.length}）`, JSON.stringify(r.applied))
  ok(r.conflicts.some((c) => c.field === fa.key && c.dataset === 'storyboard'), '冲突项带 field + dataset')
  const after = JSON.parse(readFileSync(dataAbs, 'utf8')).episodes[0].segments[0]
  ok(after[fb.path] === original[fb.key], 'B 未被写入（整批未提交）', `${fb.path}=${after[fb.path]}`)
  ok(after[fa.path] === 'JSON 侧改过 A', 'A 保持 JSON 侧的值')
}

console.log('# 2 冲突消失后重跑 → 两个字段都写回')
{
  const j = JSON.parse(readFileSync(dataAbs, 'utf8'))
  j.episodes[0].segments[0][fa.path] = original[fa.key]
  writeFileSync(dataAbs, JSON.stringify(j, null, 2))

  const r = await call('canvas_pull', { apply: true })
  ok(r.ok === true, '返回 ok=true', JSON.stringify(r.conflicts))
  ok(r.applied.length === 2, `写回 2 个字段（实际 ${r.applied.length}）`, JSON.stringify(r.applied))
  const after = JSON.parse(readFileSync(dataAbs, 'utf8')).episodes[0].segments[0]
  ok(after[fa.path] === '画布改过 A' && after[fb.path] === '画布改过 B', '两个字段都落到 JSON')
  const p2 = JSON.parse(readFileSync(projectFile, 'utf8'))
  const n2 = p2.nodes.find((x) => x.params?.key === 'storyboard:episodes[0].segments[0]')
  ok((n2.params.dirty || []).length === 0, 'dirty 已清空')
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
