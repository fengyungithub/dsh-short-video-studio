/**
 * 冒烟：失效判定用 builtAt（产物生成时刻）而不是 createdAt
 *
 * 复现的问题：同 nodeId 重渲会保留 createdAt，graph 里「上游 updatedAt > 下游 createdAt」
 * 会让下游**永远 stale**——重渲一次也没用。
 *
 * 断言：
 *   ① 上游更新晚于 builtAt → stale；
 *   ② 下游重渲（builtAt 变新）→ ready；
 *   ③ 老节点没有 builtAt → 退回 createdAt（行为兼容）；
 *   ④ commitRenderProject 会给媒体节点写 builtAt。
 *
 * 用法：node scripts/smoke-canvas-stale-builtat.mjs
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeProject } from '../lib/graph.js'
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

const mkProject = (downParams, upUpdatedAt = 2) => ({
  settings: {},
  nodes: [
    { id: 'up', kind: 'image', title: '上游', createdAt: 1, updatedAt: upUpdatedAt, params: {} },
    { id: 'down', kind: 'video', title: '下游', createdAt: 1, updatedAt: 3, params: { dependsOn: ['up'], ...downParams } },
  ],
})

console.log('# 1 builtAt 晚于上游更新 → ready')
{
  const r = analyzeProject(mkProject({ builtAt: 3 }, 2)).nodes.get('down')
  ok(r.status === 'ready', 'ready', JSON.stringify(r.reasons))
}

console.log('# 2 上游更新晚于 builtAt → stale')
{
  const r = analyzeProject(mkProject({ builtAt: 3 }, 4)).nodes.get('down')
  ok(r.status === 'stale', 'stale', JSON.stringify(r.reasons))
  ok((r.reasons || []).some((x) => x.code === 'upstream-replaced'), '原因是 upstream-replaced')
}

console.log('# 3 重渲（builtAt 变新）→ 恢复 ready')
{
  const r = analyzeProject(mkProject({ builtAt: 5 }, 4)).nodes.get('down')
  ok(r.status === 'ready', '重渲后 ready（旧实现会一直 stale）', JSON.stringify(r.reasons))
}

console.log('# 4 老节点没有 builtAt → 退回 createdAt')
{
  const r = analyzeProject(mkProject({}, 2)).nodes.get('down')
  ok(r.status === 'stale', '按 createdAt（1）判断仍 stale', JSON.stringify(r.reasons))
}

console.log('# 5 commitRenderProject 写入 builtAt')
{
  const ws = mkdtempSync(join(tmpdir(), 'smoke-stale-'))
  const SID = 's1'
  mkdirSync(join(ws, 'canvas', SID), { recursive: true })
  const wsFile = join(ws, 'canvas', SID, 'project.json')
  writeFileSync(wsFile, JSON.stringify({
    settings: {}, approvals: {}, askLedger: [], datasets: {},
    nodes: [{ id: 'n1', kind: 'image', title: '产物', group: 'G', media: '', order: 1, createdAt: 1, updatedAt: 1, params: {} }],
  }, null, 2))
  const snapshot = JSON.parse(readFileSync(wsFile, 'utf8'))
  await _internals.commitRenderProject(ws, SID, snapshot, stableStringify(snapshot), ['n1'])
  const after = JSON.parse(readFileSync(wsFile, 'utf8')).nodes.find((n) => n.id === 'n1')
  ok(Number(after.params?.builtAt) > 0, 'builtAt 已写入', JSON.stringify(after.params))
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
