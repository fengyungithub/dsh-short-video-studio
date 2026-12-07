process.env.DSH_SVS_SKILL_INSTALL = 'off' // 测试隔离：不碰真实 ~/.dsh/skills（apply 时读取）
/**
 * 冒烟：地理门（geography gate，P0 的代码固化）+ 镜头表墙位解析
 *
 * 覆盖：
 *  - 空间地理卡解析（地标清单 / 场景卡可见清单 / 轴线）
 *  - 镜头表「参考锚点」里的墙位字段解析（可见墙 / 画外墙 / 屏幕左右 / 绑定）
 *  - auditGeography：缺字段、地标不在卡里、地标被标不可见 → fail；多卡 → warn
 *  - makeGeographyGateListener：开关、按镜 deny、转场镜豁免、连续 deny 降级放行
 *  - canvas_set_state(geographyGate=true) 落盘 + 配置卡出现「地理门」
 *
 * 用法：node scripts/smoke-geography-gate.mjs
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, _internals } from '../lib/index.js'

const {
  makeTools, normalizeSettings, parseGeographyCard, findGeographyCard, parseShotGeometry,
  auditGeography, makeGeographyGateListener, geographyGateOn, parseShotTableContent,
} = _internals

let passed = 0
function ok(cond, name, detail = '') {
  assert.ok(cond, name + (detail ? `：${detail}` : ''))
  passed++
  console.log('  ok -', name)
}

// ---------- 0. 纯函数 ----------
console.log('# 空间地理卡 / 墙位字段解析')
const CARD = `# 空间地理卡 · 测试
- 坐标：N=北（z=-5），W=西
- \`stair-edge\` → W
- \`stone-window\` → N
- \`short-wall\` → N
- \`giant-pond\` → SE
- 轴线：N–S（窗内/窗外）
- \`00d962cd\` = 主场景卡（可见：stair-edge、giant-pond、north-wall；不可见：stone-window）
- \`12a992e6\` = 北壁石窗卡（可见：stone-window、north-wall；不可见：short-wall）`
{
  const card = parseGeographyCard(CARD)
  ok(card.landmarks.get('stair-edge') === 'W', '地标映射 stair-edge → W')
  ok(card.landmarks.size === 4, '地标清单 4 个')
  ok(card.cards.get('00d962cd')?.visible.has('giant-pond'), '主卡可见清单')
  ok(card.cards.get('00d962cd')?.invisible.has('stone-window'), '主卡不可见清单')
  ok(/N–S/.test(card.axis), '轴线解析')
}

const REF = '固定地标：stair-edge（画面中下，横向）、stone-window（北墙中央）；人物位置：Mia IN（L0，stair-edge 内侧，面朝 N，空）；可见墙：N（窗）、W（阶）；画外墙：S；屏幕左：W；屏幕右：E；绑定：character:abc + scene:00d962cd'
{
  const geo = parseShotGeometry(REF)
  ok(geo.landmarks.join(',') === 'stair-edge,stone-window', '地标按括号外逗号切分', geo.landmarks.join(','))
  ok(geo.visible.includes('N') && geo.visible.includes('W'), '可见墙 N/W', geo.visible.join(','))
  ok(geo.behind.includes('S'), '画外墙 S')
  ok(geo.screenLeft.includes('W') && geo.screenRight.includes('E'), '屏幕左 W / 屏幕右 E')
  ok(geo.sceneIds[0] === '00d962cd', '绑定场景卡 id', geo.sceneIds[0])
  ok(geo.declared === true, 'declared=true')
  const empty = parseShotGeometry('固定地标：stair-edge；绑定：scene:00d962cd')
  ok(empty.declared === false, '缺墙位字段 → declared=false')
}

// ---------- 1. 镜头表解析带出 geo ----------
console.log('# 镜头表解析带出 geo')
const HEAD = '| 镜头编号 & 时长 | 连续性衔接 | 续接 | 参考锚点（空间+身份） | Hook 类型 | 镜头描述（每秒指令） | 音频与对白轨 |'
const SEP = '|---|---|---|---|---|---|---|'
const AUDIO = '模式: silent；对白: 无；口型: mouth-closed；声线参考: none；音效: 风；BGM: N/A；字幕: none'
const row = (id, ref, cont = '起链') => `| ${id} / 5s | ${cont} | ${cont} | ${ref} | setup | 剧本依据: B01 | ${AUDIO} |`
{
  const parsed = parseShotTableContent([HEAD, SEP, row('S01', REF)].join('\n'))
  ok(!!parsed, '七列表可解析')
  ok(parsed.shots[0].geo?.visible.length === 2, 'S01 geo.visible 2 个方向')
}

// v1.21（决策 D1）：流程门默认关，门集不再由"片型"推断；本测试显式声明它要验的门。
function declareGates(ids, reason) {
  const gates = {}
  for (const id of ids) gates[id] = { on: true }
  return { sources: [{ id: 'skill:test', gates, reason: reason || '本测试显式声明这些门' }], manual: {}, confirmed: true }
}

// ---------- 2. auditGeography ----------
console.log('# auditGeography')
const GOOD_REF = '固定地标：stair-edge、giant-pond；可见墙：N、W；画外墙：S；屏幕左：W；屏幕右：E；绑定：scene:00d962cd'
const BAD_INVISIBLE = '固定地标：stone-window；可见墙：N；画外墙：S；屏幕左：W；屏幕右：E；绑定：scene:00d962cd'
const NO_FIELDS = '固定地标：stair-edge；绑定：scene:00d962cd'
function projectWith(rows, geographyGate = false) {
  return {
    // v1.21（决策 D1）：地理门也要声明才生效；这里让 settings.geographyGate 同时驱动声明，
    // 保持「geographyGate=true 就拦」的既有语义（spatial 合并见期 1-6）。
    settings: { geographyGate, ...(geographyGate ? { gates: declareGates(['geography', 'plan'], '本测试验证地理门') } : {}) },
    nodes: [
      { id: 'geo', kind: 'text', title: '空间地理卡 · 测试', content: CARD },
      { id: 't', kind: 'table', title: '七列镜头表', content: [HEAD, SEP, ...rows].join('\n') },
    ],
  }
}
{
  const p = projectWith([row('S01', GOOD_REF)])
  const plan = parseShotTableContent(p.nodes[1].content)
  const r = auditGeography(p, plan)
  ok(r.issues.filter((i) => i.level === 'fail').length === 0, '合格表无 fail', JSON.stringify(r.issues))
  ok(r.hasCard === true, '找到地理卡')
}
{
  const p = projectWith([row('S01', BAD_INVISIBLE)])
  const plan = parseShotTableContent(p.nodes[1].content)
  const r = auditGeography(p, plan)
  ok(r.issues.some((i) => i.code === 'landmark-invisible'), '地标被标不可见 → fail', JSON.stringify(r.issues))
}
{
  const p = projectWith([row('S01', NO_FIELDS)])
  const plan = parseShotTableContent(p.nodes[1].content)
  const r = auditGeography(p, plan)
  ok(r.issues.some((i) => i.code === 'missing-wall-fields'), '缺墙位字段 → fail')
}
{
  const p = projectWith([row('S01', GOOD_REF), row('S02', '固定地标：stair-edge；可见墙：S；画外墙：N；屏幕左：E；屏幕右：W；绑定：scene:00d962cd', '接 S01')])
  const plan = parseShotTableContent(p.nodes[1].content)
  const r = auditGeography(p, plan)
  ok(r.issues.some((i) => i.code === 'wall-swap-without-reset'), '墙位互换未声明 → warn')
}

// ---------- 3. 门 ----------
console.log('# 地理门')
const root = mkdtempSync(join(tmpdir(), 'svs-geo-gate-'))
const sid = 'sid-geo'
const canvasDir = join(root, 'canvas', sid)
mkdirSync(canvasDir, { recursive: true })
function writeProject(rows, geographyGate) {
  writeFileSync(join(canvasDir, 'project.json'), JSON.stringify({
    schemaVersion: 1, sessionId: sid,
    settings: { configured: true, geographyGate, ...(geographyGate ? { gates: declareGates(['plan', 'geography'], '本测试验证地理门') } : {}) },
    approvals: {}, nodes: projectWith(rows, geographyGate).nodes,
  }, null, 2), 'utf8')
}
const mockCtx = new Proxy({
  webServer: { register: () => () => {} },
  tools: { register: () => () => {}, get: () => undefined, execute: async () => ({}) },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: {
    get: (id) => (id === 'ws-geo' ? { id: 'ws-geo', path: root, sessionIds: [sid] } : undefined),
    list: () => [{ id: 'ws-geo', path: root, sessionIds: [sid] }],
  },
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
}, { get(t, p) { return p in t ? t[p] : () => () => {} } })
apply(mockCtx)
const gate = makeGeographyGateListener({ workspaceRegistry: mockCtx.workspaceRegistry })
const next = async () => ({ kind: 'allow' })
const exec = (title, agentId) => ({
  name: 'comfy_generate_video',
  arguments: { type: 'r2v', title, sessionId: sid },
  agent: { id: agentId, session: { id: sid, meta: { cwd: root } } },
})
ok(geographyGateOn({ gates: { sources: [{ id: 't', gates: { geography: { on: true } }, reason: 'r' }], manual: {}, confirmed: true } }) === true, 'geographyGateOn true（走 resolveGatePlan）')
ok(geographyGateOn({}) === false, 'geographyGateOn 缺省 false')
// v1.22：geographyGate 老字段迁进 gates.manual 后删除
ok(normalizeSettings({ geographyGate: 'true' }).gates?.manual?.geography === true, "geographyGate='true' → manual.geography=true")
ok(normalizeSettings({ geographyGate: true }).geographyGate === undefined, 'settings 里不再有 geographyGate 字段')

writeProject([row('S01', BAD_INVISIBLE)], false)
ok((await gate(exec('S01 片段', 'a1'), next)).kind === 'allow', '开关关闭 → 放行')

writeProject([row('S01', BAD_INVISIBLE)], true)
let r = await gate(exec('S01 片段', 'a2'), next)
ok(r.kind === 'deny' && /地理门未通过/.test(r.reason), '开关开启 + 地标不可见 → 拒绝', r.reason)
ok(/geographyGate=false/.test(String(r.reason)), 'deny 给出关闭开关')

r = await gate(exec('S01→S02 转场', 'a3'), next)
ok(r.kind === 'allow', '转场镜豁免')

writeProject([row('S01', GOOD_REF)], true)
ok((await gate(exec('S01 片段', 'a4'), next)).kind === 'allow', '合格表 → 放行')

writeProject([row('S01', BAD_INVISIBLE)], true)
r = await gate(exec('S01 片段', 'a5'), next)
ok(r.kind === 'deny', '第 1 次 deny')
r = await gate(exec('S01 片段', 'a5'), next)
ok(r.kind === 'deny', '第 2 次 deny')
r = await gate(exec('S01 片段', 'a5'), next)
ok(r.kind === 'allow', '连续 3 次后降级放行')

// ---------- 4. canvas_set_state ----------
console.log('# canvas_set_state(geographyGate)')
writeProject([], false)
const stateTool = makeTools().find((t) => t.name === 'canvas_set_state')
r = await stateTool.execute({ sessionId: sid, gateOverrides: { geography: true } }, { agent: { id: sid } })
ok(r.ok === true, 'canvas_set_state(geographyGate=true) 成功', r.error)
const saved = JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8'))
// v1.22：门开关统一走 gateOverrides → settings.gates.manual
ok(saved.settings.gates?.manual?.geography === true, 'settings.gates.manual.geography 落盘为 true')
ok(saved.nodes.find((n) => n.params?.configCard)?.content.includes('空间地理'), '配置卡出现「空间地理」门行')

console.log(`\n${passed} checks passed`)
