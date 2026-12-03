process.env.DSH_SVS_SKILL_INSTALL = 'off' // 测试隔离：不碰真实 ~/.dsh/skills（apply 时读取）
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
  videoApprovalIssues, makeApprovalGateListener, configIssuesFor,
} = _internals

let passed = 0
function ok(cond, name, detail = '') {
  assert.ok(cond, name + (detail ? `：${detail}` : ''))
  passed++
  console.log('  ok -', name)
}

// ---------- 1. 设置 ----------
console.log('# 设置')
// v1.23：分镜模式在门域（gates.storyboard），不再写 settings 顶层。
ok(normalizeSettings({}).gates.storyboard.mode === 'text', '缺省 text（门域）')
ok(normalizeSettings({ storyboardMode: 'blockout3d' }).gates.storyboard.mode === 'blockout3d', 'blockout3d 保留')
ok(normalizeSettings({ storyboardMode: 'blockout3d' }).gates.storyboard.manual === true, '旧顶层字段迁移为用户覆盖')
ok(normalizeSettings({ storyboardMode: 'nonsense' }).gates.storyboard.mode === 'text', '非法值回落 text')
ok(normalizeSettings({ storyboardMode: 'blockout3d' }).storyboardMode === undefined, '顶层 storyboardMode 已删除')

// ---------- 1b. blockout3d 顺序门 ----------
console.log('# blockout3d 顺序门')
const gateBase = (nodes, storyboardMode = 'blockout3d') => ({
  settings: { configured: true, aspectRatio: '16:9', storyboardMode },
  nodes,
})
const geoCard = (content) => ({ id: 'geo', kind: 'text', title: '空间地理卡 · 兰若寺', content })
const blueprint = '## 蓝图\n\n```json\n{"boxes":[{"id":"floor","x":[-5,5],"y":[-0.1,0],"z":[-5,5]}]}\n```'
ok(configIssuesFor(gateBase([]), 'image', { title: '场景卡 · 兰若寺前庭' }).some((x) => /STEP 3.8/.test(x)), 'blockout3d + 无蓝图 + 场景卡 → 拒绝')
ok(configIssuesFor(gateBase([]), 'image', { group: 'scene cards' }).some((x) => /STEP 3.8/.test(x)), 'group=scene cards 也算场景卡')
ok(configIssuesFor(gateBase([]), 'image', { title: '宁采臣 角色卡·三视图' }).length === 0, '角色卡不受顺序门影响')
ok(configIssuesFor(gateBase([geoCard(blueprint)]), 'image', { title: '场景卡 · 兰若寺前庭' }).length === 0, '已有蓝图 → 放行')
ok(configIssuesFor(gateBase([geoCard('没有 json 的地理卡')]), 'image', { title: '场景卡 · 兰若寺前庭' }).some((x) => /STEP 3.8/.test(x)), '地理卡无 json 蓝图 → 仍拒绝')
ok(configIssuesFor(gateBase([geoCard(blueprint)], 'text'), 'image', { title: '场景卡 · 兰若寺前庭' }).length === 0, 'text 模式不受影响')
ok(configIssuesFor(gateBase([geoCard(blueprint)], 'pencil'), 'image', { title: '场景卡 · 兰若寺前庭' }).length === 0, 'pencil 模式不受影响')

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

// 白模批准需要「人答过」的凭据：预置一条已答复的 ask（真实链路由 post-execute 监听器落账）
const whiteAsk = {
  callId: 'ask-blockout', at: 0,
  questions: [{ id: 'q', header: '白模确认', question: '白模预演可以批准吗？', options: ['批准白模', '重渲白模'] }],
  answers: [{ id: 'q', selected: ['批准白模'] }],
}
function writeProject(nodes, settings = {}) {
  const project = {
    schemaVersion: 1, sessionId: sid,
    settings: { flow: 'story', configured: true, ...settings },
    approvals: {}, askLedger: [whiteAsk], nodes,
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

// canvas_set_state(storyboardMode=…) 写门域（用户覆盖），不再写顶层
const stWrite = await tools.canvas_set_state.execute({ sessionId: sid, storyboardMode: 'pencil' }, { agent })
ok(stWrite.ok === true, 'canvas_set_state(storyboardMode=pencil) 成功', stWrite.error)
ok(readProject().settings.gates.storyboard.mode === 'pencil', '落盘到 gates.storyboard.mode')
ok(readProject().settings.gates.storyboard.manual === true, '落盘带 manual=true')
ok(readProject().settings.storyboardMode === undefined, '不再写顶层 storyboardMode')

writeProject([])
let r = await approve.execute({ sessionId: sid, target: 'blockout', askId: 'ask-blockout' }, { agent })
ok(r.ok === false && /没有可批准的白模视频/.test(r.error), '画布上没有白模 → 拒绝', r.error)

writeProject([blk('b1', 'S01'), { id: 'v1', kind: 'video', title: 'S01 片段', params: { shot: true } }])
r = await approve.execute({ sessionId: sid, target: 'blockout', nodeIds: ['v1'] }, { agent })
ok(r.ok === false && /不是白模视频/.test(r.error), '混入普通片段 → 拒绝', r.error)

// 标题里也没有 Sxx 才叫"缺镜头号"（标题带 S01 的会被 shotIdFromText 捞到）
writeProject([{ id: 'noshot', kind: 'video', title: '白模', media: 'canvas/s/x.mp4', params: { blockout: true } }])
r = await approve.execute({ sessionId: sid, target: 'blockout', nodeIds: ['noshot'] }, { agent })
ok(r.ok === false && /没有镜头号/.test(r.error), '缺镜头号 → 拒绝', r.error)

writeProject([blk('b1', 'S01', { documentSha256: 'aaa', sceneSeq: 12 }), blk('b2', 'S02', { documentSha256: 'aaa', sceneSeq: 12 })])
r = await approve.execute({ sessionId: sid, target: 'blockout', askId: 'ask-blockout' }, { agent })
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
await approve.execute({ sessionId: sid, target: 'blockout', askId: 'ask-blockout' }, { agent })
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

// ---------- 7. blockout3d 顺序门：镜头表 ----------
console.log('# blockout3d 顺序门：镜头表')
const SHOT_TABLE = '| 镜头编号 & 时长 | 连续性衔接 | 续接 | 参考锚点（空间+身份） | Hook 类型 | 镜头描述（每秒指令） | 音频与对白轨 |\n' +
  '|---|---|---|---|---|---|---|\n' +
  '| S01 / 5s | 开场 | 起链 | x | setup | 0–5s 推门 | 模式: silent；音效: 门轴 |'
writeProject([], { storyboardMode: 'blockout3d' })
let wr = await tools.canvas_put.execute({ sessionId: sid, nodes: [{ kind: 'table', title: '七列镜头表 · 测试', group: 'shot table', content: SHOT_TABLE }] }, { agent })
ok(!!wr.nodes?.[0]?.error && /STEP 3.8/.test(wr.nodes[0].error), 'blockout3d + 无蓝图 + 写镜头表 → 拒绝', String(wr.nodes?.[0]?.error || '').slice(0, 80))
const geoNode = { id: 'geo', kind: 'text', title: '空间地理卡 · 测试', group: 'shot table', status: 'ready', order: 1, content: '```json\n{"boxes":[{"id":"floor","x":[-5,5],"y":[-0.1,0],"z":[-5,5]}]}\n```' }
writeProject([geoNode], { storyboardMode: 'blockout3d' })
wr = await tools.canvas_put.execute({ sessionId: sid, nodes: [{ kind: 'table', title: '七列镜头表 · 测试', group: 'shot table', content: SHOT_TABLE }] }, { agent })
ok(!!wr.nodes?.[0]?.nodeId && !wr.nodes[0].error, '已有蓝图 → 镜头表可写', String(wr.nodes?.[0]?.error || ''))

console.log(`\n${passed} checks passed`)
