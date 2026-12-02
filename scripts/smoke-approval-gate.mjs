process.env.DSH_SVS_SKILL_INSTALL = 'off' // 测试隔离：不碰真实 ~/.dsh/skills（apply 时读取）
/**
 * 冒烟：创作批准门（approval gate，tools/pre-execute）+ canvas_approve
 * 覆盖：
 *  - 卡 → 表 → 分镜 → 视频 → 拼接 四道批准
 *  - 同角色/同标题重出放行，跨角色/跨卡未批准拒绝
 *  - 镜头表批准要求 shot-table self-check: passed 戳
 *  - clips 批准要求片段已 canvas_record_check pass，且与已有批准合并
 *  - 无连续 deny 降级；DSH_SVS_APPROVAL_GATE=off 放行
 *  - 批准按 breakingRev 失效
 * 用法：node scripts/smoke-approval-gate.mjs
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, _internals } from '../lib/index.js'

const {
  makeApprovalGateListener, approvalSummary, approvalIsCurrent, gateOn, assetKindOf, declaredAssetKindOf,
} = _internals

let passed = 0
function ok(cond, name, detail = '') {
  assert.ok(cond, name + (detail ? `：${detail}` : ''))
  passed++
  console.log('  ok -', name)
}

const root = mkdtempSync(join(tmpdir(), 'svs-approval-gate-'))
const sid = 'sid-approval'
const canvasDir = join(root, 'canvas', sid)
mkdirSync(canvasDir, { recursive: true })

const SHOT_ROW = '| S01 / 5s | 开场 | 起链 | 室内 | setup | 剧本依据: B01 — 0–5s | 模式: silent；对白: 无；口型: mouth-closed；声线参考: none；音效: 风；BGM: N/A；字幕: none |'
const TABLE_HEAD = [
  '| 镜头编号 & 时长 | 连续性衔接 | 续接 | 参考锚点（空间+身份） | Hook 类型 | 镜头描述（每秒指令） | 音频与对白轨 |',
  '|---|---|---|---|---|---|---|',
]
const STAMP = 'shot-table self-check: passed at 2026-11-09T08:00:00.000Z'

function tableNode(extra = STAMP) {
  return {
    id: 't1', kind: 'table', title: '七列镜头表', group: 'shot table', status: 'ready', order: 4,
    content: [extra, '', ...TABLE_HEAD, SHOT_ROW].join('\n'),
  }
}
const charA = { id: 'ch1', kind: 'image', title: 'Mia 角色卡·三视图', group: 'character cards', status: 'ready', order: 1, params: { character: 'Mia', cardVariant: 'three' } }
const charB = { id: 'ch2', kind: 'image', title: 'Leo 角色卡·三视图', group: 'character cards', status: 'ready', order: 2, params: { character: 'Leo', cardVariant: 'three' } }
const scene1 = { id: 'sc1', kind: 'image', title: '场景卡·门厅', group: 'scene cards', status: 'ready', order: 3 }
const scene2 = { id: 'sc2', kind: 'image', title: '场景卡·街道', group: 'scene cards', status: 'ready', order: 4 }
const storyboard = { id: 'sb1', kind: 'text', title: '单文本分镜 · 测试', group: 'text storyboards', content: '分镜正文', status: 'ready', order: 6 }
const video1 = { id: 'v1', kind: 'video', title: 'S01 片段', group: 'shot clips', status: 'ready', order: 10, params: { shot: true, selfCheck: { status: 'pass' } } }

const baseSettings = {
  configured: true, aspectRatio: '9:16', mode: 'balanced',
  // v1.21（决策 D1）：approval 门不再由 flow 自动打开，改为显式声明。
  gates: { sources: [{ id: 'skill:test', gates: { approval: { on: true } }, reason: '本测试验证批准门' }], manual: {}, confirmed: true },
  reviewMode: 'per-shot', shotGate: 'verdict', rev: 1, breakingRev: 0,
}
// 手工账本 fixture：带「人答过」凭据（askId / nodeAsks）。真实凭据由 ask 账本自动绑定，
// 这里只验证门对账本形状的判定（askId 是否真在会话里由 scripts/audit-session.mjs 核）。
const proofOf = (ids) => ({
  at: Date.now(), configRev: 0, askId: 'ask-proof', nodeIds: [...(ids || [])],
  nodeAsks: Object.fromEntries((ids || []).map((id) => [id, 'ask-proof'])),
})

function writeProject(nodes, settings = baseSettings, approvals = {}, extra = {}) {
  writeFileSync(join(canvasDir, 'project.json'), JSON.stringify({
    schemaVersion: 1, sessionId: sid, settings, approvals, ...extra, nodes,
  }, null, 2), 'utf8')
}
function readProject() {
  return JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8'))
}
function reset(nodes = [charA]) {
  writeProject(nodes)
}

const ctx = {
  workspaceRegistry: {
    get: (id) => (id === 'w' ? { id: 'w', path: root, sessionIds: [sid] } : undefined),
    list: () => [{ id: 'w', path: root, sessionIds: [sid] }],
  },
}
const gate = makeApprovalGateListener(ctx)
const next = async () => ({ kind: 'allow' })
function exec(name, args, agentId = 'agent-' + Math.random().toString(36).slice(2)) {
  return {
    name,
    arguments: { sessionId: sid, ...args },
    agent: { id: agentId, session: { id: sid, meta: { cwd: root } } },
  }
}
const img = (extra = {}) => exec('comfy_generate_image', { prompt: 'x', title: 'Leo 角色卡·三视图', character: 'Leo', card_variant: 'three', ...extra })
const vid = (extra = {}) => exec('comfy_generate_video', { type: 'r2v', title: 'S01 片段', tier: 'balanced', length: 120, ref_variant: 'single', ref_nodes: ['ch1'], ...extra })
const writeTable = (content) => exec('canvas_put', { nodes: [{ kind: 'table', title: '七列镜头表', content }] })

// ---------- 0. 门组 ----------
console.log('# 门组')
ok(gateOn({ gates: { sources: [{ id: 'skill:test', gates: { approval: { on: true } }, reason: 'x' }], manual: {}, confirmed: true } }, 'approval') === true, '声明开 approval → 门开')
ok(gateOn({}, 'approval') === false, '缺省基线不开 approval 门（v1.21）')
ok(gateOn({ flow: 'story' }, 'deliver') === false, '未实现的 deliver 已从门组移除')

// ---------- 1. 卡片 ----------
console.log('# 卡片批准')
reset([charA])
let r = await gate(img(), next)
ok(r.kind === 'deny' && /角色卡还没人工锁定/.test(r.reason), 'A 未锁 → 新角色 B 被拒', r.reason)
r = await gate(img({ title: 'Mia 角色卡·三视图', character: 'Mia' }), next)
ok(r.kind === 'allow', '同角色重出 → 放行')
writeProject([charA, charB])
r = await gate(img({ title: '场景卡·街道', character: undefined }), next)
ok(r.kind === 'deny' && /角色卡还没人工锁定/.test(r.reason), '角色卡未锁 → 场景卡被拒', r.reason)
writeProject([charA, scene1], baseSettings, { assets: proofOf(['ch1']) })
r = await gate(img({ title: '场景卡·街道', character: undefined }), next)
ok(r.kind === 'deny' && /上一张场景卡还没人工锁定/.test(r.reason), '上一张场景卡未锁 → 下一张被拒', r.reason)
r = await gate(img({ title: '场景卡·门厅', character: undefined }), next)
ok(r.kind === 'allow', '同标题场景卡重出 → 放行')

// ---------- 1b. asset_kind：显式声明的资产类别（非契约产物躲开门，靠声明不靠措辞） ----------
console.log('# asset_kind（非契约产物）')
// 场景：有未批准的卡（scene1 未锁），普通「出场景卡」会被逐张拦
writeProject([charA, scene1], baseSettings, { assets: proofOf(['ch1']) })
r = await gate(img({ title: '场景卡·街道', character: undefined }), next)
ok(r.kind === 'deny', '缺省：标题正则识别为场景卡 → 未锁场景卡在场时新场景卡被拒（基线）')
r = await gate(img({ title: '街道 · 美术方向 A', character: undefined, asset_kind: 'none' }), next)
ok(r.kind === 'allow', 'asset_kind=none → 非契约产物（美术方向卡）不受资产批准门约束')
// 措辞陷阱：标题含「场景卡」也声明 none → 措辞不再决定门（躲门靠声明）
r = await gate(img({ title: '场景卡·方向草稿', character: undefined, asset_kind: 'none' }), next)
ok(r.kind === 'allow', 'asset_kind=none 优先于标题正则（措辞不是契约）')
// 反向：标题不含卡类词，但显式声明 scene → 仍按契约产物拦
writeProject([charA, scene1], baseSettings, { assets: proofOf(['ch1']) })
r = await gate(img({ title: '门厅黄昏氛围', character: undefined, asset_kind: 'scene', group: 'scene art' }), next)
ok(r.kind === 'deny' && /上一张场景卡还没人工锁定/.test(r.reason), 'asset_kind=scene 显式声明 → 即使标题不像卡也按契约产物拦')
writeProject([charA, charB])
r = await gate(img({ title: '路人黄昏氛围', character: undefined, asset_kind: 'character', group: 'misc' }), next)
ok(r.kind === 'deny' && /角色卡还没人工锁定/.test(r.reason), 'asset_kind=character 显式声明 → 按契约产物拦')
// assetKindOf：params.assetKind=none 不回退标题正则（显式声明不被措辞推翻）
ok(assetKindOf({ kind: 'image', title: '场景卡·A', params: { assetKind: 'none' } }) === '',
  'assetKindOf：assetKind=none → 非资产卡（不回退正则）')
ok(assetKindOf({ kind: 'image', title: '门厅黄昏', params: { assetKind: 'scene' } }) === 'scene',
  'assetKindOf：assetKind=scene → 契约产物')
ok(assetKindOf({ kind: 'image', title: '场景卡·A', params: {} }) === 'scene',
  'assetKindOf：无声明 → 标题正则回退（旧行为不变）')
// 节点继承：重出同一 nodeId、漏传 asset_kind → 仍沿用上次的声明
const dirNode = { id: 'dir1', kind: 'image', title: '街道黄昏氛围板', group: 'scene art direction', status: 'ready', order: 8, params: { assetKind: 'none' } }
writeProject([charA, charB, scene1, dirNode], baseSettings, { assets: proofOf(['ch1', 'ch2']) })
ok(declaredAssetKindOf(readProject(), { nodeId: 'dir1' }) === 'none', 'declaredAssetKindOf：缺省继承节点上次声明')
ok(declaredAssetKindOf(readProject(), { nodeId: 'dir1', asset_kind: 'scene' }) === 'scene', 'declaredAssetKindOf：显式参数优先于继承')
ok(declaredAssetKindOf(readProject(), { title: 'x' }) === '', 'declaredAssetKindOf：无 nodeId 无参数 → 未声明（回落正则）')
// 标题被改名成「像卡」的方向卡：继承 none 仍然放行（身份跟节点走，不跟措辞走）
r = await gate(img({ title: '场景卡·街道黄昏', character: undefined, nodeId: 'dir1' }), next)
ok(r.kind === 'allow', '重出方向卡（漏传 asset_kind、标题含「场景卡」）→ 继承 none 仍放行')
// 反向：已批准的正式场景卡被改名也不影响（同 nodeId → sameIdentity 路径），这里只验继承不翻转
// 旧版账本（只有 nodeIds、没有「人答过」凭据）→ 文案必须说「账本不完整」，不能伪装成没问过人
writeProject([charA, scene1], baseSettings, { assets: { at: Date.now(), configRev: 0, nodeIds: ['ch1'] } })
r = await gate(img({ title: '场景卡·街道', character: undefined }), next)
ok(r.kind === 'deny' && /账本不完整/.test(r.reason), '旧账本缺人证 → deny 指出「账本不完整」', r.reason)

// ---------- 2. 人工问询账本 + canvas_approve ----------
console.log('# canvas_approve（人工凭据）')
const tools = {}
const listeners = {}
const mockCtx = new Proxy({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { tools[t.name] = t; return () => {} }, get: () => undefined, execute: async () => ({}) },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: ctx.workspaceRegistry,
  on: (event, fn) => { (listeners[event] ||= []).push(fn); return () => {} },
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
}, { get(target, prop) { return prop in target ? target[prop] : () => () => {} } })
apply(mockCtx)
const call = (name, args) => tools[name].execute({ sessionId: sid, ...args }, { agent: { id: sid, session: { id: sid, meta: { cwd: root } } } })
const postExec = listeners['tools/post-execute']?.[0]
ok(typeof postExec === 'function', '已注册 ask 账本 post-execute 监听器')
const askExec = (callId, questions) => ({ name: 'ask_user_question', callId, arguments: { questions }, agent: { id: sid, session: { id: sid, meta: { cwd: root } } } })
const postNext = async () => ({ kind: 'accept' })
async function answeredAsk(callId, question, options, selected) {
  const answers = [{ id: 'q', selected }]
  await postExec(askExec(callId, [{ id: 'q', header: '确认', question, options: options.map((label) => ({ label })) }]), { isError: false, value: { answers } }, postNext)
}
async function pendingAsk(callId) {
  await postExec(askExec(callId, [{ id: 'q', question: 'Mia 角色卡锁定？' }]), { isError: false, value: { pending: true, callId, message: 'x' } }, postNext)
}

writeProject([charA])
let out = await call('canvas_approve', { target: 'assets' })
ok(!out.ok && /还没问过人/.test(out.error), '没有任何人工确认 → canvas_approve 拒绝（不再接受 AI 自批）', out.error)
await pendingAsk('call-pending')
ok((readProject().askLedger || []).some((a) => a.callId === 'call-pending' && a.pending === true), 'pending（超时未答）记为「问了没答」，不能当凭据')
out = await call('canvas_approve', { target: 'assets' })
ok(!out.ok && /还没有答案/.test(out.error), 'pending 的 ask 不能给批准背书（文案说「问了没答」）', out.error)
await answeredAsk('call-reject', 'Mia 的角色设计可以锁定吗？', ['重出角色卡', '锁定并继续'], ['重出角色卡'])
out = await call('canvas_approve', { target: 'assets' })
ok(!out.ok && /不是批准/.test(out.error), '用户选「重出」→ 不得落账', out.error)
await answeredAsk('call-lock', 'Mia 的角色设计可以锁定吗？', ['锁定并继续', '重出角色卡'], ['锁定并继续'])
out = await call('canvas_approve', { target: 'assets' })
ok(out.ok && out.nodeIds.includes('ch1'), '有「锁定」答复 → assets 批准成功')
ok(out.askId === 'call-lock', '账本记下绑定的 askId')
ok(readProject().approvals.assets.nodeAsks.ch1 === 'call-lock', '逐卡记 nodeAsks（可追溯）')
out = await call('canvas_approve', { target: 'assets', askId: 'nope' })
ok(!out.ok && /不在问询账本/.test(out.error), '编造 askId → 拒绝', out.error)

// assets 合并写：第二张卡落账不能把第一张挤出去（回归：曾覆盖写造成 deny 刚批过的卡）
writeProject([charA, charB])
await answeredAsk('call-a', 'Mia 的角色设计可以锁定吗？', ['锁定并继续'], ['锁定并继续'])
out = await call('canvas_approve', { target: 'assets', nodeIds: ['ch1'] })
ok(out.ok, '先批 Mia')
await answeredAsk('call-b', 'Leo 的角色设计可以锁定吗？', ['锁定并继续'], ['锁定并继续'])
out = await call('canvas_approve', { target: 'assets', nodeIds: ['ch2'] })
ok(out.nodeIds.includes('ch1') && out.nodeIds.includes('ch2'), 'assets 合并写（不挤掉已批的卡）')
ok(_internals.approvalIsCurrent(readProject(), 'assets') === true, '两张卡都有人证 → 批准有效')

// 旧确认不能给新卡背书：确认时间早于卡片创建 → 拒绝
writeProject([{ ...charA, createdAt: Date.now() }], baseSettings, {}, {
  askLedger: [{ callId: 'old-ask', at: Date.now() - 60000, questions: [{ id: 'q', question: 'Mia 角色卡锁定？', options: ['锁定并继续'] }], answers: [{ id: 'q', selected: ['锁定并继续'] }] }],
})
out = await call('canvas_approve', { target: 'assets' })
ok(!out.ok && /早于这一版/.test(out.error), '确认早于卡片创建 → 拒绝（旧确认不给新卡背书）', out.error)

// 重出卡保留 createdAt、只更新 updatedAt：旧确认仍不能给重出后的新画面背书
writeProject([{ ...charA, createdAt: Date.now() - 60000, updatedAt: Date.now() }], baseSettings, {}, {
  askLedger: [{ callId: 'mid-ask', at: Date.now() - 30000, questions: [{ id: 'q', question: 'Mia 角色卡锁定？', options: ['锁定并继续'] }], answers: [{ id: 'q', selected: ['锁定并继续'] }] }],
})
out = await call('canvas_approve', { target: 'assets' })
ok(!out.ok && /早于这一版/.test(out.error), '重出卡（updatedAt 晚于确认）→ 旧确认不能背书', out.error)

// 破坏性配置变更（breakingRev）后，旧配置下的确认不能直接补回批准
writeProject([charA], { ...baseSettings, breakingRev: 1 }, {}, {
  askLedger: [{ callId: 'old-config-ask', at: Date.now(), configRev: 0, questions: [{ id: 'q', question: 'Mia 角色卡锁定？', options: ['锁定并继续'] }], answers: [{ id: 'q', selected: ['锁定并继续'] }] }],
})
out = await call('canvas_approve', { target: 'assets' })
ok(!out.ok && /旧配置/.test(out.error), 'breakingRev 变了 → 旧配置下的确认作废、需重新问', out.error)

writeProject([charA, scene1, storyboard, tableNode('')], baseSettings, {})
out = await call('canvas_approve', { target: 'shotTable' })
ok(!out.ok && /自检戳/.test(out.error), '无自检戳 → shotTable 批准被拒', out.error)
writeProject([charA, scene1, storyboard, tableNode()], baseSettings, {})
await answeredAsk('call-table', '七列镜头表自检通过，可以批准并进入分镜吗？', ['批准自检并进入分镜'], ['批准自检并进入分镜'])
out = await call('canvas_approve', { target: 'shotTable' })
ok(out.ok && out.nodeId === 't1' && out.askId === 'call-table', '有「批准」答复 → shotTable 批准成功')
await answeredAsk('call-board', '分镜可以批准并渲染镜头吗？', ['批准分镜并渲染'], ['批准分镜并渲染'])
out = await call('canvas_approve', { target: 'storyboard' })
ok(out.ok && out.nodeId === 'sb1', '有「分镜批准」答复 → storyboard 批准成功')

writeProject([charA, scene1, tableNode(), video1])
await answeredAsk('call-clip', '本镜片段通过吗？', ['批准本镜并生成下一镜'], ['批准本镜并生成下一镜'])
out = await call('canvas_approve', { target: 'clips', nodeIds: ['v1'] })
ok(out.ok && out.nodeIds.includes('v1'), '片段已自检 pass + 人工批准 → clips 批准成功')
writeProject([charA, scene1, tableNode(), { ...video1, params: { shot: true, selfCheck: { status: 'pending' } } }])
out = await call('canvas_approve', { target: 'clips', nodeIds: ['v1'] })
ok(!out.ok && /还没通过 AI 自检/.test(out.error), '未自检 pass → clips 批准被拒', out.error)

// unattended：唯一自批通道，必须显式，账本记 autoApproved（审计判红）
writeProject([charA, scene1, tableNode(), video1])
out = await call('canvas_approve', { target: 'clips', nodeIds: ['v1'], unattended: true })
ok(out.ok && out.autoApproved === true && readProject().approvals.clips.autoApproved === true,
  'unattended:true → 显式自批落账并标记 autoApproved（审计判红）')

// ---------- 3. 镜头表写入 ----------
console.log('# 镜头表写入')
reset([charA])
r = await gate(writeTable(tableNode().content), next)
ok(r.kind === 'deny' && /资产卡还没人工锁定/.test(r.reason), '卡片未锁 → 写七列镜头表被拒', r.reason)
writeProject([charA], baseSettings, { assets: proofOf(['ch1']) })
r = await gate(writeTable(tableNode().content), next)
ok(r.kind === 'allow', '卡片已锁 → 写镜头表放行')

// ---------- 4. 视频 ----------
console.log('# 视频')
const allApproved = {
  assets: proofOf(['ch1', 'sc1']),
  shotTable: { at: Date.now(), configRev: 0, nodeId: 't1', hash: _internals.textHash(tableNode().content), askId: 'ask-proof' },
  storyboard: { at: Date.now(), configRev: 0, nodeId: 'sb1', hash: _internals.textHash('分镜正文'), askId: 'ask-proof' },
}
writeProject([charA, scene1, storyboard, tableNode(), video1], baseSettings, {})
r = await gate(vid(), next)
ok(r.kind === 'deny' && /资产卡未全部人工锁定/.test(r.reason), '资产未批 → 视频被拒', r.reason)
writeProject([charA, scene1, storyboard, tableNode(), video1], baseSettings, { ...allApproved, shotTable: undefined })
r = await gate(vid(), next)
ok(r.kind === 'deny' && /镜头表未人工批准/.test(r.reason), '表未批 → 视频被拒', r.reason)
writeProject([charA, scene1, storyboard, tableNode(), video1], baseSettings, { ...allApproved, storyboard: undefined })
r = await gate(vid(), next)
ok(r.kind === 'deny' && /分镜未人工批准/.test(r.reason), '分镜未批 → 视频被拒', r.reason)
writeProject([charA, scene1, storyboard, tableNode(), video1], baseSettings, allApproved)
r = await gate(vid(), next)
ok(r.kind === 'allow', '全部批准 → 视频放行')
r = await gate(exec('comfy_generate_video', { type: 'r2v', title: 'Mia 试镜', tier: 'balanced' }), next)
ok(r.kind === 'allow', '试镜片段（无 Sxx）不参与批准门')

// 表内容改了 → 旧批准失效（批准绑定内容哈希）
writeProject([charA, scene1, storyboard, tableNode('<!-- changed -->'), video1], baseSettings, allApproved)
r = await gate(vid(), next)
ok(r.kind === 'deny' && /镜头表未人工批准/.test(r.reason), '表内容改了 → 旧批准失效、视频被拒', r.reason)

// ---------- 5. 拼接 ----------
console.log('# 拼接')
writeProject([charA, scene1, storyboard, tableNode(), video1], baseSettings, allApproved)
r = await gate(exec('video_concat', { nodes: ['v1'] }), next)
ok(r.kind === 'deny' && /还没有人工片段批准/.test(r.reason), '片段未批 → 拼接被拒', r.reason)
writeProject([charA, scene1, storyboard, tableNode(), video1], baseSettings, {
  ...allApproved, clips: { at: Date.now(), configRev: 0, nodeIds: ['v1'], askId: 'ask-proof', nodeAsks: { v1: 'ask-proof' } },
})
r = await gate(exec('video_concat', { nodes: ['v1'] }), next)
ok(r.kind === 'allow', '片段已批 → 拼接放行')

// ---------- 6. 防绕过 ----------
console.log('# 防绕过')
reset([charA])
let rs = []
for (let i = 0; i < 3; i++) rs.push((await gate(exec('comfy_generate_image', { prompt: 'x', title: 'Leo 角色卡·三视图', character: 'Leo' }, 'same-agent'), next)).kind)
ok(rs.every((x) => x === 'deny'), '同一 agent 连续 3 次仍 deny（无降级放行）', JSON.stringify(rs))
process.env.DSH_SVS_APPROVAL_GATE = 'off'
r = await gate(img(), next)
ok(r.kind === 'allow', 'DSH_SVS_APPROVAL_GATE=off → 放行')
delete process.env.DSH_SVS_APPROVAL_GATE

// ---------- 7. breakingRev 失效 ----------
console.log('# 配置版本失效')
writeProject([charA, scene1, storyboard, tableNode(), video1], { ...baseSettings, breakingRev: 1 }, allApproved)
r = await gate(vid(), next)
ok(r.kind === 'deny' && /资产卡未全部人工锁定/.test(r.reason), 'breakingRev 变化 → 旧批准失效', r.reason)
ok(approvalIsCurrent(readProject(), 'assets') === false, 'approvalIsCurrent 识别失效')
ok(approvalSummary(readProject()).assets.approved === false, 'approvalSummary 识别失效')

console.log(`\n结果：${passed} 项通过`)
