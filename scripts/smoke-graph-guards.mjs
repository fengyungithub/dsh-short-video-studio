/**
 * 冒烟：失效守卫在真实插件装配下的行为（重构期 2）
 *
 * 与 `smoke-graph.mjs` 的分工：
 *   smoke-graph  —— 纯函数（deriveEdges / staleness / analyzeProject），无 I/O
 *   本文件       —— 真正 apply() 装配插件，验证三处守卫：
 *                   ① canvas_get 工具（全图 / 单节点）
 *                   ② canvas_approve(clips) 拒绝失效片段
 *                   ③ video_concat 拒绝含失效片段（且守卫在素材解析之前）
 *                  ④ 上游修好后自动恢复（不需要手动"取消失效"）
 *
 * 用法：node scripts/smoke-graph-guards.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { apply } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-graph-guards-'))
const SID = 'g1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'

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
const writeProject = (p) => writeFileSync(join(ws, 'canvas', SID, 'project.json'), JSON.stringify(p, null, 2))

ok(typeof T.canvas_get === 'object', 'canvas_get 已注册（v1.21 合并了 canvas_graph）')

// 夹具：card 在 style 变更（rev 3）之前生成 → 失效；f1 / v1 依赖它 → blocked；v2 干净
const T0 = Date.now() - 100_000
const proj = {
  schemaVersion: 1,
  sessionId: SID,
  settings: {
    aspectRatio: '16:9', rev: 5, breakingRev: 3,
    meta: { configHistory: [{ rev: 3, at: new Date(T0).toISOString(), fields: ['style'] }] },
  },
  approvals: {}, askLedger: [],
  nodes: [
    { id: 'card', kind: 'image', title: '角色卡', group: '角色卡', status: 'ready', order: 1, media: 'x.png', createdAt: T0, updatedAt: T0, params: { configRev: 1 } },
    { id: 'f1', kind: 'image', title: 'E01-01 f1', group: '分镜图', status: 'ready', order: 2, media: 'x.png', createdAt: T0, updatedAt: T0, params: { ref_nodes: ['card'], configRev: 4 } },
    { id: 'v1', kind: 'video', title: 'E01-01 片段', group: '片段', status: 'ready', order: 3, media: 'x.mp4', createdAt: T0, updatedAt: T0, params: { shot: true, ref_nodes: ['card', 'f1'], configRev: 4 } },
    { id: 'v2', kind: 'video', title: 'E01-02 片段', group: '片段', status: 'ready', order: 4, media: 'x.mp4', createdAt: T0, updatedAt: T0, params: { shot: true, configRev: 5 } },
  ],
}
writeProject(proj)

console.log('# 1 canvas_get 全图')
{
  const r = await call('canvas_get', {})
  ok(r.ok === true, '调用成功', r.error)
  ok(r.edges === 3, `边数 = 3（实际 ${r.edges}）`)
  ok(r.counts.stale >= 1, `stale ≥ 1（实际 ${JSON.stringify(r.counts)}）`)
}

console.log('# 2 canvas_get 单节点')
{
  const r = await call('canvas_get', { nodeId: 'v1' })
  ok(r.ok === true, '单节点查询成功', r.error)
  ok(r.node.upstream.length === 2, `v1 上游 2 个（实际 ${r.node.upstream?.length}）`)
  ok(['stale', 'blocked'].includes(r.node.status), `v1 已失效（实际 ${r.node.status}）`)
  const missing = await call('canvas_get', { nodeId: 'nope' })
  ok(missing.ok === false && /无此节点/.test(String(missing.error)), '不存在的节点明确报错')
}

console.log('# 3 canvas_approve(clips) 拒绝失效片段')
{
  const r = await call('canvas_approve', { target: 'clips' })
  ok(r.ok === false, '批准被拒')
  ok(/失效/.test(String(r.error)), '拒绝理由点名失效', String(r.error).slice(0, 100))
  ok(/canvas_graph/.test(String(r.error)), '拒绝理由指向 canvas_graph 查清单')
}

console.log('# 4 video_concat 拒绝含失效片段（守卫在素材解析之前）')
{
  const r = await call('video_concat', { nodes: ['v1', 'v2'] })
  ok(r.ok === false, '拼接被拒')
  ok(/concat-stale/.test(String(r.error)), '错误码是 concat-stale（不是"媒体文件不存在"）', String(r.error).slice(0, 100))
}

console.log('# 5 allowStale=true 放行（确认接受混版）')
{
  // 用真实存在的媒体文件：换成一个极小 mp4 结构不可行，所以这里只验"守卫放行"这一点——
  // 放行后会走到媒体检查并以 concat-invalid 失败，关键是**不再是 concat-stale**。
  const r = await call('video_concat', { nodes: ['v1', 'v2'], allowStale: true })
  ok(!/concat-stale/.test(String(r.error)), 'allowStale=true 时失效守卫放行', String(r.error).slice(0, 100))
}

console.log('# 6 上游修好后自动恢复（不需要手动"取消失效"）')
{
  for (const n of proj.nodes) n.params.configRev = 5
  writeProject(proj)
  const r = await call('canvas_get', {})
  ok(r.counts.stale === 0 && r.counts.blocked === 0, `全部恢复 ready（实际 ${JSON.stringify(r.counts)}）`)
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
process.exit(failed === 0 ? 0 : 1)
