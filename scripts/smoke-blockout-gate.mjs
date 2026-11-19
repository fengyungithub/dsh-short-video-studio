/**
 * scripts/smoke-blockout-gate.mjs — 3D 白模路径的批准门与配置
 *
 * 覆盖：
 *  - 设置：storyboardMode 默认 text；非法值回落；canvas_set_state 落盘
 *  - 节点识别：isBlockoutNode / blockoutNodeFor（params.blockout + params.shotId / 标题 Sxx）
 *  - canvas_approve(target='blockout')：空集合拒绝、混入非白模节点拒绝、缺镜头号拒绝、正常批准
 *  - 批准有效期：改了场景指纹（documentSha256 / sceneSeq）→ 旧批准失效
 *  - 生成门：storyboardMode=blockout3d 时，Sxx 生成前要求白模节点 + 白模批准；
 *            text 模式下完全不受影响
 *
 * 用法：node scripts/smoke-blockout-gate.mjs
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, _internals } from '../lib/index.js'

const {
  makeTools, normalizeSettings,
  isBlockoutNode, blockoutNodeFor, approvalIsCurrent,
  videoApprovalIssues, makeApprovalGateListener,
} = _internals

let passed = 0
function ok(cond, name, detail = '') {
  assert.ok(cond, name + (detail ? `：${detail}` : ''))
  passed++
  console.log('  ok -', name)
}

// ---------- 1. 设置 ----------
console.log('# 设置')
ok(normalizeSettings({}).storyboardMode === 'text', '缺省 text')
ok(normalizeSettings({ storyboardMode: 'blockout3d' }).storyboardMode === 'blockout3d', 'blockout3d 保留')
ok(normalizeSettings({ storyboardMode: 'nonsense' }).storyboardMode === 'text', '非法值回落 text')

// ---------- 2. 节点识别 ----------
console.log('# 节点识别')
const blk = (id, shotId, extra = {}) => ({
  id, kind: 'video', title: `${shotId} 白模`, media: `canvas/s/${id}.mp4`,
  params: { blockout: true, shotId, ...extra },
})
ok(isBlockoutNode(blk('a', 'S01')), 'params.blockout=true 的视频是白模节点')
ok(!isBlockoutNode({ id: 'b', kind: 'video', params: {} }), '普通视频不是白模节点')
ok(!isBlockoutNode({ id: 'c', kind: 'image', params: { blockout: true } }), '图片即使标了 blockout 也不是')
ok(isBlockoutNode({ id: 'd', kind: 'video', title: 'S03 白模', params: { blockout: true } }), '只有标题里的 Sxx 也算')

const projA = { nodes: [blk('b1', 'S01'), blk('b2', 'S02')] }
ok(blockoutNodeFor(projA, 'S02')?.id === 'b2', '按 shotId 取到本镜白模')
ok(blockoutNodeFor(projA, 'S09') === null, '没有该镜白模 → null')
ok(blockoutNodeFor(projA, '') === null, '空 shotId → null')
const projDup = { nodes: [blk('old', 'S01'), blk('new', 'S01')].map((n, i) => ({ ...n, order: i })) }
ok(blockoutNodeFor(projDup, 'S01')?.id === 'new', '同镜多份取 order 最大的')

// ---------- 3. canvas_approve ----------
console.log('# canvas_approve(blockout)')
const root = mkdtempSync(join(tmpdir(), 'svs-blockout-gate-'))
const sid = 'sid-blockout'
const canvasDir = join(root, 'canvas', sid)
mkdirSync(canvasDir, { recursive: true })

function writeProject(nodes, settings = {}) {
  const project = {
    schemaVersion: 1, sessionId: sid,
    settings: { flow: 'story', configured: true, ...settings },
    approvals: {}, nodes,
  }
  writeFileSync(join(canvasDir, 'project.json'), JSON.stringify(project, null, 2))
  return project
}
function readProject() {
  return JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8'))
}

const mockCtx = new Proxy({
  webServer: { register: () => () => {} },
  tools: { register: () => () => {}, get: () => undefined, execute: async () => ({}) },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: {
    get: (id) => (id === 'ws-bo' ? { id: 'ws-bo', path: root, sessionIds: [sid] } : undefined),
    list: () => [{ id: 'ws-bo', path: root, sessionIds: [sid] }],
  },
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
}, { get(t, p) { return p in t ? t[p] : () => () => {} } })
apply(mockCtx)

const tools = Object.fromEntries(makeTools().map((t) => [t.name, t]))
const approve = tools.canvas_approve
const agent = { id: sid, session: { id: sid, meta: { cwd: root } } }

writeProject([])
let r = await approve.execute({ sessionId: sid, target: 'blockout' }, { agent })
ok(r.ok === false && /没有可批准的白模视频/.test(r.error), '画布上没有白模 → 拒绝', r.error)

writeProject([blk('b1', 'S01'), { id: 'v1', kind: 'video', title: 'S01 片段', params: { shot: true } }])
r = await approve.execute({ sessionId: sid, target: 'blockout', nodeIds: ['v1'] }, { agent })
ok(r.ok === false && /不是白模视频/.test(r.error), '混入普通片段 → 拒绝', r.error)

// 标题里也没有 Sxx 才叫"缺镜头号"（标题带 S01 的会被 shotIdFromText 捞到）
writeProject([{ id: 'noshot', kind: 'video', title: '白模', media: 'canvas/s/x.mp4', params: { blockout: true } }])
r = await approve.execute({ sessionId: sid, target: 'blockout', nodeIds: ['noshot'] }, { agent })
ok(r.ok === false && /没有镜头号/.test(r.error), '缺镜头号 → 拒绝', r.error)

writeProject([blk('b1', 'S01', { documentSha256: 'aaa', sceneSeq: 12 }), blk('b2', 'S02', { documentSha256: 'aaa', sceneSeq: 12 })])
r = await approve.execute({ sessionId: sid, target: 'blockout' }, { agent })
ok(r.ok === true, '显式批准两条白模', r.error)
ok(Array.isArray(r.nodeIds) && r.nodeIds.length === 2, '返回 2 个节点')
ok(readProject().approvals.blockout?.nodeIds?.length === 2, '批准落盘')
ok(r.approvals?.blockout?.approved === true, 'approvalSummary 显示已批准')
ok(r.approvals?.blockout?.count === 2, 'approvalSummary 带 count')

// ---------- 4. 批准有效期 ----------
console.log('# 批准有效期')
let proj = readProject()
ok(approvalIsCurrent(proj, 'blockout') === true, '刚批准 → 有效')
proj.nodes[0].params.documentSha256 = 'bbb'
ok(approvalIsCurrent(proj, 'blockout') === false, '场景指纹变了 → 失效')
proj = readProject()
proj.nodes[0].params.sceneSeq = 99
ok(approvalIsCurrent(proj, 'blockout') === false, 'sceneSeq 变了 → 失效')
proj = readProject()
proj.nodes[0].params.blockout = false
ok(approvalIsCurrent(proj, 'blockout') === false, '节点不再标 blockout → 失效')

// ---------- 5. 生成门 ----------
console.log('# 生成门')
const gate = makeApprovalGateListener({ workspaceRegistry: mockCtx.workspaceRegistry })
const next = async () => ({ kind: 'allow' })
const genExec = (title) => ({
  name: 'comfy_generate_video',
  arguments: { type: 'r2v', title, sessionId: sid },
  agent: { id: sid, session: { id: sid, meta: { cwd: root } } },
})

// text 模式：没有白模也能过（不受影响）
writeProject([], { storyboardMode: 'text' })
r = await gate(genExec('S01 片段'), next)
ok(r.kind === 'allow', 'text 模式不受白模门影响')

// blockout3d 但没有白模节点
writeProject([], { storyboardMode: 'blockout3d' })
r = await gate(genExec('S01 片段'), next)
ok(r.kind === 'deny' && /没有它的白模视频/.test(r.reason), 'blockout3d + 无白模 → 拒绝', String(r.reason).slice(0, 90))

// 有白模但没批准
writeProject([blk('b1', 'S01', { documentSha256: 'aaa', sceneSeq: 3 })], { storyboardMode: 'blockout3d' })
r = await gate(genExec('S01 片段'), next)
ok(r.kind === 'deny' && /白模视频未人工批准/.test(r.reason), 'blockout3d + 白模未批准 → 拒绝', String(r.reason).slice(0, 90))

// 批准后放行
writeProject([blk('b1', 'S01', { documentSha256: 'aaa', sceneSeq: 3 })], { storyboardMode: 'blockout3d' })
await approve.execute({ sessionId: sid, target: 'blockout' }, { agent })
r = await gate(genExec('S01 片段'), next)
ok(r.kind === 'allow', 'blockout3d + 白模已批准 → 放行')

// 改了场景没重渲（换个 sha）→ 旧批准失效 → 拒绝
proj = readProject()
proj.nodes[0].params.documentSha256 = 'ccc'
writeFileSync(join(canvasDir, 'project.json'), JSON.stringify(proj, null, 2))
r = await gate(genExec('S01 片段'), next)
ok(r.kind === 'deny' && /白模视频未人工批准/.test(r.reason), '场景指纹变了 → 旧批准失效 → 拒绝')

// ---------- 6. videoApprovalIssues 直调 ----------
console.log('# videoApprovalIssues')
const p2 = { settings: { storyboardMode: 'blockout3d' }, nodes: [blk('b1', 'S01')], approvals: {} }
const iss = videoApprovalIssues(p2, { title: 'S01 片段' })
ok(iss.some((x) => /白模视频未人工批准/.test(x)), '白模未批准进 issues')
ok(videoApprovalIssues({ settings: { storyboardMode: 'text' }, nodes: [], approvals: {} }, { title: 'S01 片段' }).length === 0, 'text 模式无 issues')

console.log(`\n${passed} checks passed`)
