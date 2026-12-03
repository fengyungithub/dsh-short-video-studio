/**
 * 冒烟：依赖图与失效现算（重构期 2）
 *
 * 验证 docs/refactor-skill-first-architecture.md §6 的三条立场：
 *   ① 边全部从 params 派生，能从 nodes 重建
 *   ② 失效是纯函数，不落盘（上游修好 → 下游自动恢复）
 *   ③ 只标记，不删除
 *
 * 用法：node scripts/smoke-graph.mjs
 */
import { strict as assert } from 'node:assert'
import { analyzeProject, deriveEdges, staleness, upstreamOf, downstreamOf } from '../lib/graph.js'

let passed = 0
function ok(cond, name, detail = '') {
  assert.ok(cond, name + (cond ? '' : `  ← ${detail}`))
  passed++
  console.log('  ok -', name)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

// ---------------------------------------------------------------------------
// 0. 夹具构造
// ---------------------------------------------------------------------------
const T0 = 1_700_000_000_000
const shot = (id, order, extra = {}) => ({
  id, kind: 'video', title: `片段 ${id}`, group: 'shot clips', status: 'ready', order,
  media: `canvas/s/${id}.mp4`, createdAt: T0, updatedAt: T0, params: { shot: true, ...extra },
})
const img = (id, order, extra = {}) => ({
  id, kind: 'image', title: `图 ${id}`, group: '分镜图', status: 'ready', order,
  media: `canvas/s/${id}.png`, createdAt: T0, updatedAt: T0, params: { ...extra },
})
const project = (nodes, settings = {}) => ({
  schemaVersion: 1, sessionId: 's', settings: { aspectRatio: '16:9', ...settings }, approvals: {}, nodes,
})

// ---------------------------------------------------------------------------
// 1. 边的派生
// ---------------------------------------------------------------------------
console.log('# 1 边全部从 params 派生')
{
  const p = project([
    img('card', 1),
    img('f1', 2),
    img('f2', 3),
    shot('v1', 10, { ref_nodes: ['card', 'f1', 'f2'], prompt_node: 'bank' }),
    { id: 'bank', kind: 'text', title: '提示词', status: 'ready', order: 9, createdAt: T0, updatedAt: T0, params: {} },
    shot('v2', 20, { continuity_from: 'v1', audio_ref_nodes: ['voice'] }),
    { id: 'voice', kind: 'audio', title: '声线', status: 'ready', order: 8, createdAt: T0, updatedAt: T0, params: {} },
    shot('final', 30, { sources: ['v1', 'v2'] }),
  ])
  const edges = deriveEdges(p.nodes)
  const kinds = edges.reduce((a, e) => ((a[e.kind] = (a[e.kind] || 0) + 1), a), {})
  eq(edges.length, 8, '边数 = 3(ref) + 1(prompt) + 1(continuity) + 1(audio-ref) + 2(concat)')
  eq(kinds.ref, 3, 'ref_nodes 三条')
  eq(kinds.prompt, 1, 'prompt_node 一条')
  eq(kinds.continuity, 1, 'continuity_from 一条')
  eq(kinds['audio-ref'], 1, 'audio_ref_nodes 一条')
  eq(kinds.concat, 2, 'sources 两条')

  // 指向不存在节点的引用被丢掉（画布允许节点被删）
  const orphan = deriveEdges([{ id: 'a', kind: 'video', params: { ref_nodes: ['gone'] } }])
  eq(orphan.length, 0, '指向不存在节点的引用被丢弃')

  // 自引用被丢弃
  eq(deriveEdges([{ id: 'a', kind: 'video', params: { continuity_from: 'a' } }]).length, 0, '自引用被丢弃')

  // 反向索引
  const up = upstreamOf(edges)
  eq(up.get('v1').length, 4, 'v1 的上游 4 个（card/f1/f2/bank）'.replace('4', String(up.get('v1').length)) === '' ? 0 : up.get('v1').length, 'v1 上游数')
  const down = downstreamOf(edges)
  ok(down.get('v1').some((x) => x.to === 'final' && x.kind === 'concat'), 'v1 的下游含 final 的 concat 边')
}

// ---------------------------------------------------------------------------
// 2. 健康图：全 ready
// ---------------------------------------------------------------------------
console.log('# 2 健康的图不误标')
{
  const r = analyzeProject(project([img('card', 1), shot('v1', 10, { ref_nodes: ['card'] })]))
  eq(r.counts, { ready: 2, stale: 0, blocked: 0, unknown: 0 }, '全部 ready，一个都不误标')
}

// ---------------------------------------------------------------------------
// 3. upstream-restale：上游失效 → 下游连带（blocked）
// ---------------------------------------------------------------------------
console.log('# 3 上游失效 → 下游连带失效')
{
  const p = project([
    img('card', 1, { configRev: 1 }),
    img('f1', 2, { ref_nodes: ['card'], configRev: 3 }),
    shot('v1', 10, { ref_nodes: ['card', 'f1'], configRev: 3 }),
    shot('final', 20, { sources: ['v1'], configRev: 3 }),
  ], {
    rev: 4, breakingRev: 3,
    meta: { configHistory: [{ rev: 3, at: '2026-01-01T00:00:00Z', fields: ['style'] }] },
  })
  const r = analyzeProject(p)
  eq(r.nodes.get('card').status, 'stale', 'card 在 configRev 1 生成，之后 style 变过 → stale')
  eq(r.nodes.get('card').reasons[0].code, 'config-changed', 'card 的直接原因是 config-changed')
  eq(r.nodes.get('f1').status, 'blocked', 'f1 只因上游失效 → blocked（不是 stale）')
  eq(r.nodes.get('f1').reasons[0].code, 'upstream-restale', 'f1 的原因是 upstream-restale')
  eq(r.nodes.get('v1').status, 'blocked', 'v1 连带 blocked')
  eq(r.nodes.get('final').status, 'blocked', 'final 沿链连带 blocked')
  ok(r.nodes.get('v1').reasons.some((x) => x.upstream === 'card'), 'v1 的原因点名了 card')
}

// ---------------------------------------------------------------------------
// 4. upstream-replaced：上游内容被重做（updatedAt 变新）
// ---------------------------------------------------------------------------
console.log('# 4 上游被重做 → 下游 stale')
{
  const p = project([
    { ...img('f1', 2), createdAt: T0, updatedAt: T0 },
    { ...shot('v1', 10, { ref_nodes: ['f1'] }), createdAt: T0, updatedAt: T0 },
  ])
  let r = analyzeProject(p)
  eq(r.counts.stale + r.counts.blocked, 0, '上游没变时健康')

  // 重做 f1（updatedAt 变新，createdAt 不变）
  p.nodes[0].updatedAt = T0 + 60_000
  r = analyzeProject(p)
  const v1 = r.nodes.get('v1')
  ok(v1.reasons.some((x) => x.code === 'upstream-replaced' && x.upstream === 'f1'), 'v1 标 upstream-replaced，点名 f1', JSON.stringify(v1.reasons))
  eq(r.nodes.get('f1').status, 'ready', '上游自己没失效（只是内容变了）')
}

// ---------------------------------------------------------------------------
// 5. 纯函数：不落盘、算两次结果一样
// ---------------------------------------------------------------------------
console.log('# 5 失效是纯函数，不落盘')
{
  const p = project([
    img('card', 1, { configRev: 1 }),
    shot('v1', 10, { ref_nodes: ['card'], configRev: 9 }),
  ], { rev: 9, breakingRev: 3, meta: { configHistory: [{ rev: 3, at: 'x', fields: ['style'] }] } })
  const a = analyzeProject(p)
  const b = analyzeProject(p)
  eq(a.counts, b.counts, '同样输入同样输出')
  // 节点上原有的 status 字段是画布自己的状态（ready/pending…），不该被分析改写
  eq(p.nodes[0].status, 'ready', '原节点的 status 没被分析改写')
  ok(!('staleness' in p.nodes[0]), '节点上没有被写入失败标记字段')
  ok(!('reasons' in p.nodes[0]), '节点上没有 reasons 字段（结论只存在于返回值里）')
  // 上游修好后（把它按当前配置重出 → configRev 追上），下游自动恢复
  p.nodes[0].params.configRev = 9
  const c = analyzeProject(p)
  eq(c.counts, { ready: 2, stale: 0, blocked: 0, unknown: 0 }, '上游修好 → 下游自动恢复（不需要人点"取消失效"）')
}

// ---------------------------------------------------------------------------
// 6. 破坏性变更"之后"生成的节点不该被误标
// ---------------------------------------------------------------------------
console.log('# 6 破坏性变更之后生成的节点不误标')
{
  // 变更发生在 rev 3；节点在 rev 5 生成 → 不该失效
  const p = project([
    img('late', 1, { configRev: 5 }),
  ], { rev: 8, breakingRev: 3, meta: { configHistory: [{ rev: 3, at: 'x', fields: ['style'] }] } })
  eq(analyzeProject(p).nodes.get('late').status, 'ready', 'rev 5 的节点晚于 rev 3 的破坏性变更 → ready')

  // 节点在 rev 2 生成 → 该失效
  const q = project([img('early', 1, { configRev: 2 })],
    { rev: 8, breakingRev: 3, meta: { configHistory: [{ rev: 3, at: 'x', fields: ['style'] }] } })
  eq(analyzeProject(q).nodes.get('early').status, 'stale', 'rev 2 的节点早于 rev 3 的变更 → stale')
}

// ---------------------------------------------------------------------------
// 7. 环：不栈溢出
// ---------------------------------------------------------------------------
console.log('# 7 环不栈溢出')
{
  const p = project([
    shot('a', 1, { continuity_from: 'b' }),
    shot('b', 2, { continuity_from: 'a' }),
  ])
  const r = analyzeProject(p)
  eq(Object.keys(r.counts).length, 4, '成环也能算完（不抛）')
}

console.log(`\n${passed} checks passed`)
