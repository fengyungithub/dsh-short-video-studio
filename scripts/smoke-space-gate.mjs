process.env.DSH_SVS_SKILL_INSTALL = 'off' // 测试隔离：不碰真实 ~/.dsh/skills（apply 时读取）
/**
 * 冒烟：跨镜空间对账门（spaceGate）+ 镜头表续接意图解析 + space 检查键
 *
 * 覆盖：
 *  - RECORD_CHECK_KEYS 接受 space；spaceGate 缺省关、字符串 'true' 归一化成 true
 *  - parseShotTableContent 读「续接」列 → continuityIntent
 *  - spaceGate 开启时，同场景 `接 S0x` / `硬切` 镜 pass 必须：
 *      checks.space 存在；na 必须在 notes 写 UNEVIDENCED；
 *      frames 里必须有出自上一镜的抽帧（params.sourceVideo === 上一镜 id）
 *  - 成功记录时写 params.selfCheck.spacePair
 *  - `起链` / `锚定` 镜不受跨镜帧对要求；spaceGate 关闭时零回归
 *  - canvas_set_state(spaceGate=true) 落盘 + 配置卡出现「空间对账门」
 *
 * 用法：node scripts/smoke-space-gate.mjs
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, _internals } from '../lib/index.js'

const {
  makeTools, normalizeSettings, parseShotTableContent, spaceGateOn, spaceGateIntent,
  previousShotNode, findShotPlanRow, annotateFrameProvenance,
} = _internals

let passed = 0
function ok(cond, name, detail = '') {
  assert.ok(cond, name + (detail ? `：${detail}` : ''))
  passed++
  console.log('  ok -', name)
}

// ---------- 0. 纯函数 ----------
console.log('# spaceGate 归一化 / 意图解析')
// v1.22：spaceGate 老字段迁进 gates.manual 后删除（门归 skill 声明，项目只留手动覆盖）
ok(normalizeSettings({ spaceGate: true }).gates?.manual?.space === true, "spaceGate=true → manual.space=true")
ok(normalizeSettings({ spaceGate: 'true' }).gates?.manual?.space === true, "spaceGate='true' → manual.space=true")
ok(normalizeSettings({ spaceGate: false }).gates?.manual?.space === false, "spaceGate=false → manual.space=false")
ok(normalizeSettings({}).gates === undefined || normalizeSettings({}).gates?.manual?.space === undefined, 'spaceGate 缺省不写 manual')
ok(normalizeSettings({ spaceGate: true }).spaceGate === undefined, 'settings 里不再有 spaceGate 字段')
ok(spaceGateOn({ spaceGate: true }) === true, 'spaceGateOn true')
ok(spaceGateOn({}) === false, 'spaceGateOn 缺省 false')

ok(spaceGateIntent('接 S03') === 'continue', '接 S03 → continue')
ok(spaceGateIntent('接S03') === 'continue', '接S03（无空格）→ continue')
ok(spaceGateIntent('硬切') === 'hard-cut', '硬切 → hard-cut')
ok(spaceGateIntent('起链') === 'chain-start', '起链 → chain-start')
ok(spaceGateIntent('锚定 S01↔S02') === 'anchor', '锚定 → anchor')
ok(spaceGateIntent('') === 'unknown', '空 → unknown')
ok(spaceGateIntent('自定义') === 'unknown', '未知 → unknown')

console.log('# 抽帧溯源')
{
  const frameNode = { id: 'f9', kind: 'image', params: {} }
  const src = { id: 's9', title: 'S09 片段' }
  const out = annotateFrameProvenance({ nodes: [frameNode] }, 'f9', src, -1)
  ok(out === frameNode, '返回帧节点')
  ok(frameNode.params.sourceVideo === 's9', 'sourceVideo 指向来源镜头')
  ok(frameNode.params.frameIndex === -1, 'frameIndex 保留 -1（末帧）')
  ok(frameNode.params.shotId === 'S09', 'shotId 从标题解析')
  ok(annotateFrameProvenance({ nodes: [] }, 'missing', src, 0) === null, '帧节点不存在 → null')
  ok(annotateFrameProvenance({ nodes: [frameNode] }, 'f9', null, 0) === null, '来源为空 → null')
}

// ---------- 1. 镜头表解析：continuityIntent ----------
console.log('# 镜头表解析 continuityIntent')
const HEADER = '| 镜头编号 & 时长 | 连续性衔接 | 续接 | 参考锚点（空间+身份） | Hook 类型 | 镜头描述（每秒指令） | 音频与对白轨 |'
const SEP = '|---|---|---|---|---|---|---|'
const AUDIO = '模式: silent；对白: 无；口型: mouth-closed；声线参考: none；音效: 风；BGM: N/A；字幕: none'
const row = (id, intent, cont, dur = '5s') => `| ${id} / ${dur} | ${cont} | ${intent} | 固定地标: door-frame（右 1/3）；人物位置: Mia IN/OUT（第 3 级台阶，画面中央 1/3，面朝 door-frame，右手空） | setup | 剧本依据: B01 — 0–5s | ${AUDIO} |`
const tableContent = [HEADER, SEP,
  row('S01', '起链', '起链'),
  row('S02', '接 S01', '承接 S01'),
  row('S03', '硬切', 'HARD CUT — 时间跳 2h'),
  row('S04', '锚定 S01↔S03', '锚定 S01↔S03'),
].join('\n')
const parsed = parseShotTableContent(tableContent)
ok(!!parsed, '七列表可解析')
ok(parsed.shots.length === 4, '解析出 4 行')
ok(parsed.shots[0].continuityIntent === '起链', 'S01 continuityIntent=起链', parsed.shots[0].continuityIntent)
ok(parsed.shots[1].continuityIntent === '接 S01', 'S02 continuityIntent=接 S01', parsed.shots[1].continuityIntent)
ok(parsed.shots[2].continuityIntent === '硬切', 'S03 continuityIntent=硬切', parsed.shots[2].continuityIntent)
ok(parsed.shots[3].continuityIntent === '锚定 S01↔S03', 'S04 读到锚定', parsed.shots[3].continuityIntent)
ok(!String(parsed.shots[1].dialogue).includes('人物位置'), '新增列没有污染对白字段')

// ---------- 2. 准备临时工作区 ----------
const root = mkdtempSync(join(tmpdir(), 'dsh-svs-spacegate-'))
const sid = 'sid-space'
const canvasDir = join(root, 'canvas', sid)
mkdirSync(canvasDir, { recursive: true })

// v1.21（决策 D1）：流程门默认关，门集不再由"片型"推断。
// 本测试验证某道门的行为，所以必须**显式声明**打开它。
function declareGates(ids, reason) {
  const gates = {}
  for (const id of ids) gates[id] = { on: true }
  return { sources: [{ id: 'skill:test', gates, reason: reason || '本测试显式声明这些门' }], manual: {}, confirmed: true }
}

const settings = () => ({
  configured: true, aspectRatio: '9:16', shotGate: 'verdict',
  spaceGate: true, reviewMode: 'batch', rev: 1, breakingRev: 0,
  // v1.21（决策 D1）：流程门默认关，space 门要**声明**才生效。
  // 历史上 space 门由 settings.spaceGate 单独管，与门计划是两套开关；
  // 这里两者都给，保持"spaceGate=true 就对账"的既有语义（spatial 合并见期 1-6）。
  gates: declareGates(['shot', 'plan', 'space'], '本测试验证空间对账门'),
})

function shot(id, order, extra = {}) {
  return {
    id, kind: 'video', title: `S0${String(id).match(/\d+/)?.[0] || order} 片段`, group: 'shot clips', status: 'ready', order,
    media: `canvas/${sid}/${id}.mp4`,
    params: {
      shot: true, selfCheck: { status: 'pending', at: Date.now(), frames: [], checks: {}, notes: '' },
      checkFrames: [], ...extra,
    },
  }
}
function frame(id, order, sourceVideo, frameIndex = 0) {
  return {
    id, kind: 'image', title: `${sourceVideo} 抽帧`, group: 'shot clips', status: 'ready', order,
    media: `canvas/${sid}/${id}.png`,
    params: { sourceVideo, frameIndex, shotId: sourceVideo.replace('s', 'S0') },
  }
}
const tableNode = { id: 't1', kind: 'table', title: '七列镜头表', group: 'shot table', status: 'ready', order: 1, content: tableContent }

function writeProject(nodes, over = {}) {
  writeFileSync(join(canvasDir, 'project.json'), JSON.stringify({
    schemaVersion: 1, sessionId: sid, settings: { ...settings(), ...over }, approvals: {}, nodes,
  }, null, 2), 'utf8')
}
function readProject() {
  return JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8'))
}

const mockCtx = new Proxy({
  webServer: { register: () => () => {} },
  tools: { register: () => () => {}, get: () => undefined, execute: async () => ({}) },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: {
    get: (id) => (id === 'ws-space' ? { id: 'ws-space', path: root, sessionIds: [sid] } : undefined),
    list: () => [{ id: 'ws-space', path: root, sessionIds: [sid] }],
  },
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
}, { get(target, prop) { return prop in target ? target[prop] : () => () => {} } })
apply(mockCtx)

const tools = Object.fromEntries(makeTools().map((t) => [t.name, t]))
const recordCheck = tools.canvas_record_check
ok(!!recordCheck, 'canvas_record_check 已注册')
ok(recordCheck.parameters.properties.checks.properties.space !== undefined, 'checks schema 含 space')

const agent = { id: sid, session: { id: sid, meta: { cwd: root } } }
const rec = (args) => recordCheck.execute({ sessionId: sid, ...args }, { agent })
const checks = (space, extra = {}) => ({ plan: 'pass', character: 'pass', lipsync: 'na', subtitle: 'na', contamination: 'pass', audio: 'na', style: 'pass', ...(space ? { space } : {}), ...extra })

// ---------- 3. 纯函数：上一镜 / 行 ----------
console.log('# previousShotNode / findShotPlanRow')
writeProject([
  tableNode,
  shot('s1', 10, { checkFrames: ['f1'] }),
  frame('f1', 11, 's1', -1),
  shot('s2', 20, { checkFrames: ['f2'], continuityFrom: 's1' }),
  frame('f2', 21, 's2', 0),
])
{
  const project = readProject()
  const s1 = project.nodes.find((n) => n.id === 's1')
  const s2 = project.nodes.find((n) => n.id === 's2')
  ok(previousShotNode(project, s2)?.id === 's1', 'continuityFrom 指向 s1')
  ok(previousShotNode(project, s1) === null, '第一镜没有上一镜')
  ok(findShotPlanRow(project, s2)?.shotId === 'S02', '按标题 S02 找到镜头表行')
  ok(findShotPlanRow(project, s1)?.continuityIntent === '起链', 'S01 行意图=起链')
}

// ---------- 4. spaceGate 开启：门规 ----------
console.log('# spaceGate 开启：同场景接/硬切镜必须对账')
writeProject([
  tableNode,
  shot('s1', 10, { checkFrames: ['f1'] }),
  frame('f1', 11, 's1', -1),
  shot('s2', 20, { checkFrames: ['f2'], continuityFrom: 's1' }),
  frame('f2', 21, 's2', 0),
])

let r = await rec({ nodeId: 's2', verdict: 'pass', frames: ['f2'], checks: checks(null), notes: '空间对账：S01末帧(f1) ↔ S02首帧(f2) · 支撑面 第3级→第3级 · 一致' })
ok(r.ok === false && /checks 里给 space/.test(r.error), '缺 checks.space → 拒绝', r.error)

r = await rec({ nodeId: 's2', verdict: 'pass', frames: ['f2', 'f1'], checks: checks('na'), notes: '脚被裁掉，看不见' })
ok(r.ok === false && /UNEVIDENCED/.test(r.error), 'space=na 但 notes 没写 UNEVIDENCED → 拒绝', r.error)

r = await rec({ nodeId: 's2', verdict: 'pass', frames: ['f2'], checks: checks('pass'), notes: '空间对账：一致' })
ok(r.ok === false && /没有出自上一镜/.test(r.error), 'frames 里没有上一镜的帧 → 拒绝', r.error)

r = await rec({ nodeId: 's2', verdict: 'pass', frames: ['f2', 'f1'], checks: checks('pass'), notes: '空间对账：支撑面 第3级→第3级 · 一致' })
ok(r.ok === true, 'checks.space=pass + 上一镜末帧 → 放行', r.error)
{
  const project = readProject()
  const s2 = project.nodes.find((n) => n.id === 's2')
  ok(s2.params.selfCheck.spacePair?.[0] === 's1' && s2.params.selfCheck.spacePair?.[1] === 'f1', 'spacePair 留痕 [s1, f1]')
  ok(s2.params.selfCheck.checks.space === 'pass', 'checks.space 已持久化')
}

// 硬切镜同样要求（S03 行）
console.log('# 硬切镜')
writeProject([
  tableNode,
  shot('s2', 10, { checkFrames: ['f2'] }),
  frame('f2', 11, 's2', -1),
  shot('s3', 20, { checkFrames: ['f3'], continuityFrom: 's2' }),
  frame('f3', 21, 's3', 0),
])
r = await rec({ nodeId: 's3', verdict: 'pass', frames: ['f3'], checks: checks(null), notes: '空间对账：时间跳已声明' })
ok(r.ok === false && /checks 里给 space/.test(r.error), '硬切镜缺 space → 拒绝', r.error)
r = await rec({ nodeId: 's3', verdict: 'pass', frames: ['f3', 'f2'], checks: checks('pass'), notes: '空间对账：HARD CUT 已声明 · 楼层已变化' })
ok(r.ok === true, '硬切镜 + 上一镜末帧 → 放行', r.error)

// 起链 / 锚定：不要求跨镜帧对
console.log('# 起链 / 锚定豁免')
writeProject([
  tableNode,
  shot('s1', 10, { checkFrames: ['f1'] }),
  frame('f1', 11, 's1', 0),
])
r = await rec({ nodeId: 's1', verdict: 'pass', frames: ['f1'], checks: checks(null), notes: '起链首帧对场景卡' })
ok(r.ok === true, '起链镜不要求 space（无上一镜）', r.error)

writeProject([
  tableNode,
  shot('s1', 10, { checkFrames: ['f1'] }),
  frame('f1', 11, 's1', -1),
  shot('s4', 20, { checkFrames: ['f4'], continuityFrom: 's1' }),
  frame('f4', 21, 's4', 0),
])
r = await rec({ nodeId: 's4', verdict: 'pass', frames: ['f4'], checks: checks(null), notes: '锚定转场镜' })
ok(r.ok === true, '锚定镜不要求跨镜帧对', r.error)

// ---------- 5. spaceGate 关闭：零回归 ----------
console.log('# spaceGate 关闭')
writeProject([
  tableNode,
  shot('s1', 10, { checkFrames: ['f1'] }),
  frame('f1', 11, 's1', -1),
  shot('s2', 20, { checkFrames: ['f2'], continuityFrom: 's1' }),
  frame('f2', 21, 's2', 0),
], { spaceGate: false, gates: { sources: [], manual: { space: false }, confirmed: true } })
r = await rec({ nodeId: 's2', verdict: 'pass', frames: ['f2'], checks: checks(null), notes: '不开启空间门' })
ok(r.ok === true, 'spaceGate 关闭时缺 space 也放行', r.error)
r = await rec({ nodeId: 's2', verdict: 'pass', frames: ['f2', 'f1'], checks: checks('pass'), notes: '空间对账' })
ok(r.ok === true && readProject().nodes.find((n) => n.id === 's2').params.selfCheck.spacePair === undefined, '关闭时不写 spacePair')

// ---------- 6. canvas_set_state 写入 spaceGate ----------
console.log('# canvas_set_state(spaceGate)')
writeProject([], { spaceGate: false })
const stateTool = tools.canvas_set_state
// v1.22：门开关统一走 gateOverrides（settings.spaceGate 老字段已并入 resolveGatePlan）
r = await stateTool.execute({ sessionId: sid, gateOverrides: { space: true } }, { agent })
ok(r.ok === true, 'canvas_set_state(gateOverrides.space=true) 成功', r.error)
const gatePlan = readProject().settings.gates || {}
ok(gatePlan.manual?.space === true, 'settings.gates.manual.space 落盘为 true')
const configNode = readProject().nodes.find((n) => n.params?.configCard)
ok(!!configNode && configNode.content.includes('空间对账'), '配置卡出现「空间对账」门行（门清单由 GATE_CATALOG 渲染）')

console.log(`\n${passed} checks passed`)
