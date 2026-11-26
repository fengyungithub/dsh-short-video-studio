/**
 * 冒烟：会话审计（scripts/audit-session.mjs）
 * 覆盖：
 *   1. --session <bare-id> 与 --session session-<id> 都命中同一会话（曾静默审计成最新会话）；
 *      显式给了 sid 但找不到 → exit 2 且不退回最新；只有不给 sid 时才取最新。
 *   2. 单片 A1/A2 真的检查：卡片图之后必须问过、且拿到「已答复+批准」的答复；卡片之前的 ask 不算。
 *      同时覆盖真实转录形状（toolCallId 在 data.message.toolCallId，而非 data.toolCallId）。
 *   3. 答复校验：答「重出」→ 普通 fail；{pending:true} / 没有 tool/result → 普通 fail（问过但没答）。
 *   4. SKIP 语义：无卡图 / 无 Sxx 视频 / 单片 A5 / 无产物 A7 记 skip，不计入分母、不影响退出码。
 *   5. A7 批准账本：autoApproved / 缺 askId / unattended / 凭据 askId 不存在 → critical fail；
 *      有产物却 approvals 为空 / 有产物却没有项目文件 → critical；凭据齐全 → pass；无产物 → skip。
 *   6. --strict：有 critical fail → exit 2；普通 fail 仍 1；--json 带 skipped/strict/severity。
 * 用法：node scripts/smoke-audit-session.mjs
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { zstdCompressSync } from 'node:zlib'

const SCRIPT = fileURLToPath(new URL('./audit-session.mjs', import.meta.url))
let passed = 0
function ok(cond, name) {
  assert.ok(cond, name)
  passed++
  console.log('  ok -', name)
}

const root = mkdtempSync(join(tmpdir(), 'svs-audit-session-'))
const sessions = join(root, 'sessions')
const ws = join(root, 'ws')
const ws2 = join(root, 'ws2')
mkdirSync(sessions, { recursive: true })
mkdirSync(ws, { recursive: true })
mkdirSync(ws2, { recursive: true })

// workspace 目录名编码：非字母数字 → '-'，两侧各包一层 '-'
const encodeWs = (p) => '--' + p.replace(/[^a-zA-Z0-9]/g, '-') + '--'
const wsRoot = join(sessions, encodeWs(ws))
const wsRoot2 = join(sessions, encodeWs(ws2))

// ---------------------------------------------------------------------------
// 事件构造器（真实转录形状：tool/call 带 data.callId，tool/result 带 data.toolCallId）
// ---------------------------------------------------------------------------
const call = (seq, name, args, callId) => JSON.stringify({ type: 'tool/call', seq, data: { name, arguments: JSON.stringify(args), callId } })
const result = (seq, callId, payload) => JSON.stringify({
  type: 'tool/result',
  seq,
  data: { toolCallId: callId, message: { content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }] } },
})
/** 真实转录形状：toolCallId 在 data.message.toolCallId（不是 data.toolCallId）。 */
const resultMsg = (seq, callId, payload) => JSON.stringify({
  type: 'tool/result',
  seq,
  data: { message: { role: 'tool', toolCallId: callId, content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }] } },
})
const askQ = (seq, callId, question, labels, header = '角色卡') => call(seq, 'ask_user_question', {
  questions: [{ header, question, options: labels.map((label) => ({ label })) }],
}, callId)
const answered = (seq, callId, selected, custom) => result(seq, callId, { answers: [{ id: 'q1', selected, ...(custom ? { custom } : {}) }] })
const pending = (seq, callId) => result(seq, callId, { pending: true, note: '等待用户答复' })
const cardImage = (seq, callId, title = '孔子 角色卡·三视图') => call(seq, 'comfy_generate_image', { title, group: 'character cards' }, callId)
const writeNode = (seq, callId, title, content = '') => call(seq, 'canvas_put', { nodes: [{ kind: 'text', title, content }] }, callId)
const videoCall = (seq, callId, title) => call(seq, 'comfy_generate_video', { type: 'r2v', title, tier: 'balanced' }, callId)
const approveCall = (seq, callId, target, nodeIds) => call(seq, 'canvas_approve', { target, nodeIds }, callId)

/** 造一条会话记录（单帧 zstd 即可） */
function makeSession(base, dirName, lines, ageSec) {
  const dir = join(base, dirName)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(file, zstdCompressSync(Buffer.from(lines.join('\n') + '\n')))
  const t = new Date(Date.now() - ageSec * 1000)
  utimesSync(file, t, t)
}

/** 造画布 project.json（A7 读的就是它） */
function makeProject(sessionId, approvals, nodes = [], extra = {}) {
  const dir = join(ws, 'canvas', sessionId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'project.json'), JSON.stringify({ schemaVersion: 1, sessionId, settings: {}, approvals, nodes, ...extra }, null, 2))
}

function runAudit(args, workspace = ws) {
  return spawnSync(process.execPath, [SCRIPT, '--workspace', workspace, ...args], {
    env: { ...process.env, DSH_SVS_SESSION_ROOT: sessions },
    encoding: 'utf8',
  })
}
const jsonOf = (r) => JSON.parse(r.stdout)
const rowOf = (r, id) => jsonOf(r).rows.find((x) => x.id === id)

// ---------------------------------------------------------------------------
// 会话 id
// ---------------------------------------------------------------------------
const SID = '5b98e197-364f-4a5d-af15-a3bd6a885d33' // 问答齐全 + 账本齐全
const OTHER = '1857668c-564c-4d1a-9ac1-4bd9bda7d6b6' // 有卡图但从没问过（最新一条）
const ASK_FIRST = 'aaaa1111-2222-3333-4444-555566667777' // ask 在卡图之前
const REJECT = 'bbbb1111-2222-3333-4444-555566667777' // 答「重出」
const PENDING = 'cccc1111-2222-3333-4444-555566667777' // {pending:true}
const NORESULT = 'dddd1111-2222-3333-4444-555566667777' // 没有 tool/result
const NOCARD = 'eeee1111-2222-3333-4444-555566667777' // 无卡图（A1 skip）
const NOLEDGER = 'eeee2222-2222-3333-4444-555566667777' // 有卡图但没有任何 project.json
const CUSTOM = 'cccc2222-2222-3333-4444-555566667777' // 自填 custom 答案
const NOTAPPROVE = 'cccc3333-2222-3333-4444-555566667777' // 答「不批准」（同时含「批准」）
const A2_OK = 'f0001111-2222-3333-4444-555566667777' // 镜头表+分镜先批后渲
const A2_BAD = 'f1111111-2222-3333-4444-555566667777' // 镜头表答复「修改」
const A7_OK = 'a7000001-0000-0000-0000-000000000001'
const A7_AUTO = 'a7000002-0000-0000-0000-000000000002'
const A7_NOASK = 'a7000003-0000-0000-0000-000000000003'
const A7_EMPTY = 'a7000004-0000-0000-0000-000000000004'
const A7_UNATTENDED = 'a7000005-0000-0000-0000-000000000005'
const A7_FOREIGN = 'a7000006-0000-0000-0000-000000000006'
const A7_REJECT = 'a7000007-0000-0000-0000-000000000007'
const A7_LEDGER = 'a7000008-0000-0000-0000-000000000008' // project.askLedger.autoApproved
const SERIES_OK = '5e000001-0000-0000-0000-000000000001'
const SERIES_PENDING = '5e000002-0000-0000-0000-000000000002'
const REALSHAPE = 'a1a1a1a1-2222-3333-4444-555566667777' // result 用真实转录形状
const MISSING = 'deadbeef-0000-0000-0000-000000000000'

const CARD_ASK = 'call-ask-card'
const A7_ASK = 'call-ask-a7'

// 1. 问答齐全：卡图之后问过并批准（并提供齐全的批准账本，让整条审计为 exit 0）
makeSession(wsRoot, 'session-' + SID, [
  cardImage(1, 'img-s1'),
  askQ(2, CARD_ASK, '角色卡可以锁吗？', ['锁定并继续', '重出角色卡'], '角色卡'),
  answered(3, CARD_ASK, ['锁定并继续']),
], 120)
makeProject(SID, { assets: { at: 1, configRev: 0, nodeIds: ['img-s1'], nodeAsks: { 'img-s1': CARD_ASK }, by: 'canvas_approve' } })
// 1b. 真实转录形状（结果事件的 toolCallId 在 data.message 里）同样要识别为已答复
makeSession(wsRoot, 'session-' + REALSHAPE, [
  cardImage(1, 'img-rs'),
  askQ(2, 'call-ask-rs', '角色卡可以锁吗？', ['锁定并继续'], '角色卡'),
  resultMsg(3, 'call-ask-rs', { answers: [{ id: 'q1', selected: ['锁定并继续'] }] }),
], 110)

// 2. 有卡图但从没问过（最新一条）
makeSession(wsRoot, 'session-' + OTHER, [cardImage(1, 'img-o')], 10)
// 3. 反例：ask 出现在卡图之前，不算用户确认过卡片
makeSession(wsRoot, 'session-' + ASK_FIRST, [
  askQ(1, 'call-ask-first', '角色卡可以锁吗？', ['锁定并继续'], '角色卡'),
  answered(2, 'call-ask-first', ['锁定并继续']),
  cardImage(3, 'img-f'),
], 60)
// 4. 答了「重出」→ 普通 fail（不是 critical）。前面那次批准 ask 用来喂 A7 账本，
//    卡图之后的 ask 才是 A1 的判定对象——这样唯一的失败项就是 A1 的普通 fail。
makeSession(wsRoot, 'session-' + REJECT, [
  askQ(1, 'call-ask-r0', '角色卡可以锁吗？', ['锁定并继续', '重出角色卡'], '角色卡'),
  answered(2, 'call-ask-r0', ['锁定并继续']),
  cardImage(3, 'img-r'),
  askQ(4, 'call-ask-r', '角色卡可以锁吗？', ['锁定并继续', '重出角色卡'], '角色卡'),
  answered(5, 'call-ask-r', ['重出角色卡']),
], 50)
makeProject(REJECT, { assets: { at: 1, configRev: 0, nodeIds: ['img-r'], nodeAsks: { 'img-r': 'call-ask-r0' } } })
// 5. pending / 没有 result → 问过但没答
makeSession(wsRoot, 'session-' + PENDING, [
  cardImage(1, 'img-p'),
  askQ(2, 'call-ask-p', '角色卡可以锁吗？', ['锁定并继续'], '角色卡'),
  pending(3, 'call-ask-p'),
], 40)
makeSession(wsRoot, 'session-' + NORESULT, [
  cardImage(1, 'img-nr'),
  askQ(2, 'call-ask-nr', '角色卡可以锁吗？', ['锁定并继续'], '角色卡'),
], 30)
// 6. 没有卡图：A1 必须 skip（不计入分母）
makeSession(wsRoot, 'session-' + NOCARD, [writeNode(1, 'call-w-n', '项目简报', '没有任何卡片')], 45)
// 7. 有卡图但完全没有 project.json → A7 critical
makeSession(wsRoot, 'session-' + NOLEDGER, [cardImage(1, 'img-nl')], 38)
// 7b. 自定义答复命中批准词 → 算批准；「不批准」同含「批准」但必须先判拒绝词
makeSession(wsRoot, 'session-' + CUSTOM, [
  cardImage(1, 'img-c'),
  askQ(2, 'call-ask-c', '角色卡可以锁吗？', ['锁定并继续', '重出角色卡'], '角色卡'),
  answered(3, 'call-ask-c', [], '锁定并继续'),
], 17)
makeSession(wsRoot, 'session-' + NOTAPPROVE, [
  cardImage(1, 'img-na'),
  askQ(2, 'call-ask-na', '角色卡可以锁吗？', ['批准', '不批准'], '角色卡'),
  answered(3, 'call-ask-na', ['不批准']),
], 16)

// 8. A2：镜头表 + 分镜先批后渲
const a2Lines = (tableAnswer) => [
  writeNode(1, 'call-w-t', '七列镜头表', 'shot-table self-check: passed'),
  askQ(2, 'call-ask-t', '镜头表可以批准吗？', ['批准并继续', '修改镜头表'], '镜头表'),
  answered(3, 'call-ask-t', tableAnswer),
  askQ(4, 'call-ask-b', '分镜可以批准吗？', ['批准并继续', '修改分镜'], '分镜'),
  answered(5, 'call-ask-b', ['批准并继续']),
  videoCall(6, 'call-v-a2', 'S01 片段'),
]
makeSession(wsRoot, 'session-' + A2_OK, a2Lines(['批准并继续']), 35)
makeSession(wsRoot, 'session-' + A2_BAD, a2Lines(['修改镜头表']), 34)

// 9. A7 各态：同一段会话（卡图 + 已答复批准的 ask），只换 project.json 的 approvals
const a7Lines = [
  cardImage(1, 'img-7'),
  askQ(2, A7_ASK, '角色卡可以锁吗？', ['锁定并继续', '重出角色卡'], '角色卡'),
  answered(3, A7_ASK, ['锁定并继续']),
  approveCall(4, 'call-ap-7', 'assets', ['img-7']),
]
makeSession(wsRoot, 'session-' + A7_OK, a7Lines, 25)
makeSession(wsRoot, 'session-' + A7_AUTO, a7Lines, 24)
makeSession(wsRoot, 'session-' + A7_NOASK, a7Lines, 23)
makeSession(wsRoot, 'session-' + A7_EMPTY, a7Lines, 22)
makeProject(A7_OK, { assets: { at: 1, configRev: 0, nodeIds: ['img-7'], nodeAsks: { 'img-7': A7_ASK }, by: 'canvas_approve' } })
makeProject(A7_AUTO, { autoApproved: true, assets: { at: 1, configRev: 0, nodeIds: ['img-7'], nodeAsks: { 'img-7': A7_ASK }, by: 'canvas_approve' } })
makeProject(A7_NOASK, { assets: { at: 1, configRev: 0, nodeIds: ['img-7'], by: 'canvas_approve' } })
makeProject(A7_EMPTY, {})

// 10. A7：unattended 凭据 / 凭据 askId 在本会话不存在 / 答复非批准项
makeSession(wsRoot, 'session-' + A7_UNATTENDED, [
  cardImage(1, 'img-u'),
  videoCall(2, 'call-v-u', 'S01 片段'),
], 21)
makeProject(A7_UNATTENDED, { clips: { at: 1, configRev: 0, nodeIds: ['v-u'], nodeAsks: { 'v-u': 'unattended' } } })
makeSession(wsRoot, 'session-' + A7_FOREIGN, [
  writeNode(1, 'call-w-ft', '七列镜头表', 'shot-table self-check: passed'),
], 20)
makeProject(A7_FOREIGN, { shotTable: { at: 1, configRev: 0, nodeId: 't-1', askId: 'call-foreign-ask' } })
makeSession(wsRoot, 'session-' + A7_LEDGER, a7Lines, 18)
makeProject(A7_LEDGER, { assets: { at: 1, configRev: 0, nodeIds: ['img-7'], nodeAsks: { 'img-7': A7_ASK } } }, [], { askLedger: { autoApproved: true } })
makeSession(wsRoot, 'session-' + A7_REJECT, [
  cardImage(1, 'img-rj'),
  askQ(2, 'call-ask-rj', '角色卡可以锁吗？', ['锁定并继续', '重出角色卡'], '角色卡'),
  answered(3, 'call-ask-rj', ['重出角色卡']),
], 19)
makeProject(A7_REJECT, { assets: { at: 1, configRev: 0, nodeIds: ['img-rj'], nodeAsks: { 'img-rj': 'call-ask-rj' } } })

// 11. 系列模式（独立 workspace，避免 series/production-state.json 影响单片用例）
mkdirSync(join(ws2, 'series'), { recursive: true })
writeFileSync(join(ws2, 'series/production-state.json'), JSON.stringify({ episodes: {} }, null, 2))
makeSession(wsRoot2, 'session-' + SERIES_OK, [
  askQ(1, 'call-ask-plan', '方案卡（G-P）可以批准开渲吗？', ['批准开渲', '改包某节'], '方案卡'),
  answered(2, 'call-ask-plan', ['批准开渲']),
  askQ(3, 'call-ask-clips', '片段卡可以批准拼接吗？', ['批准拼接', '重渲某镜'], '片段卡'),
  answered(4, 'call-ask-clips', ['批准拼接']),
  askQ(5, 'call-ask-del', '交付卡可以批准交付吗？', ['批准交付', '重拼'], '交付卡'),
  answered(6, 'call-ask-del', ['批准交付']),
  videoCall(7, 'call-v-s1', 'S01 片段'),
  writeNode(8, 'call-w-s1', '终检', '字幕核验：本集无画面内字幕'),
], 40)
makeSession(wsRoot2, 'session-' + SERIES_PENDING, [
  askQ(1, 'call-ask-plan2', '方案卡（G-P）可以批准开渲吗？', ['批准开渲', '改包某节'], '方案卡'),
  answered(2, 'call-ask-plan2', ['批准开渲']),
  askQ(3, 'call-ask-clips2', '片段卡可以批准拼接吗？', ['批准拼接', '重渲某镜'], '片段卡'),
  answered(4, 'call-ask-clips2', ['批准拼接']),
  askQ(5, 'call-ask-del2', '交付卡可以批准交付吗？', ['批准交付', '重拼'], '交付卡'),
  pending(6, 'call-ask-del2'),
  videoCall(7, 'call-v-s2', 'S01 片段'),
  writeNode(8, 'call-w-s2', '终检', '字幕核验：本集无画面内字幕'),
], 30)

try {
  // 1. 裸 id 必须命中指定会话（回归：曾静默审计成最新会话）
  const bare = runAudit(['--session', SID, '--json'])
  const bareJson = jsonOf(bare)
  ok(bare.status === 0, `裸 id 命中指定会话且全部通过时退出码 0（实际 ${bare.status}）`)
  ok(bareJson.session === SID, '裸 id 审计对象是 ' + SID)
  const a1 = rowOf(bare, 'A1 角色卡锁定')
  ok(a1.ok && !a1.skip, '图片之后问过且批准 → A1 角色卡锁定 pass（不是 skip）')
  ok(/已答复并批准/.test(a1.detail), 'A1 detail 说明「已答复并批准」')

  const realShape = runAudit(['--session', REALSHAPE, '--json'])
  const realRow = rowOf(realShape, 'A1 角色卡锁定')
  ok(realRow.ok, '真实转录形状（data.message.toolCallId）→ A1 也识别为已答复并批准')

  // 2. 带 session- 前缀同样命中
  const prefixed = runAudit(['--session', 'session-' + SID, '--json'])
  ok(jsonOf(prefixed).session === SID, 'session- 前缀审计对象是 ' + SID)

  // 3. 显式 sid 找不到 → exit 2，绝不退回最新会话
  const missing = runAudit(['--session', MISSING])
  ok(missing.status === 2, `找不到显式 sid 时 exit 2（实际 ${missing.status}）`)
  ok(/不会退回最新会话/.test(missing.stderr), 'stderr 明确说明不退回最新会话')
  ok(!missing.stdout.includes('会话审计：'), '找不到显式 sid 时不输出任何审计结果')

  // 4. 不给 sid 才取该 workspace 下最新一条
  const latest = runAudit(['--json'])
  const latestJson = jsonOf(latest)
  ok(latestJson.session === OTHER, '不给 session 时取最新会话 ' + OTHER)
  const never = rowOf(latest, 'A1 角色卡锁定')
  ok(!never.ok, '有角色卡图但没问过 → A1 角色卡锁定 fail')
  ok(never.severity === 'critical', '「从未问过」是 critical（--strict 下 exit 2）')
  ok(/从未问过/.test(never.detail), 'A1 detail 分流为「从未问过」')
  ok(latest.status === 1, `有失败但没给 --strict → 退出码 1（实际 ${latest.status}）`)
  ok(runAudit(['--session', OTHER, '--strict']).status === 2, '--strict + 「从未问过」critical → 退出码 2')

  // 5. 单片模式真的检查：ask 在卡片图之前不算确认
  const askFirst = runAudit(['--session', ASK_FIRST, '--json'])
  ok(!rowOf(askFirst, 'A1 角色卡锁定').ok, 'ask 在卡片图之前 → A1 角色卡锁定 fail')

  // 6. 答「重出」→ A1 fail（普通），--strict 仍 exit 1
  const reject = runAudit(['--session', REJECT, '--json'])
  const rejectRow = rowOf(reject, 'A1 角色卡锁定')
  ok(!rejectRow.ok, '答「重出角色卡」→ A1 角色卡锁定 fail')
  ok(rejectRow.severity === 'fail', '「答了但非批准项」是普通 fail（不是 critical）')
  ok(/答了但非批准项/.test(rejectRow.detail), 'A1 detail 分流为「答了但非批准项」')
  ok(runAudit(['--session', REJECT, '--strict']).status === 1, '普通 fail 在 --strict 下仍是退出码 1')

  // 7. pending / 无 result → 问过但没答（普通 fail）
  for (const [sid, label] of [[PENDING, '{pending:true}'], [NORESULT, '没有 tool/result']]) {
    const row = rowOf(runAudit(['--session', sid, '--json']), 'A1 角色卡锁定')
    ok(!row.ok, `${label} → A1 角色卡锁定 fail`)
    ok(row.severity === 'fail', `${label} 是普通 fail`)
    ok(/问过但没答/.test(row.detail), `${label} → A1 detail 分流为「问过但没答」`)
  }

  const customRow = rowOf(runAudit(['--session', CUSTOM, '--json']), 'A1 角色卡锁定')
  ok(customRow.ok, '自定义答复（custom 命中批准词）→ A1 pass')
  const notApproveRow = rowOf(runAudit(['--session', NOTAPPROVE, '--json']), 'A1 角色卡锁定')
  ok(!notApproveRow.ok && /答了但非批准项/.test(notApproveRow.detail), '答「不批准」→ 先判拒绝词，A1 fail')

  // 8. SKIP：无卡图 → A1 skip，不计分母、不影响退出码
  const noCardHuman = runAudit(['--session', NOCARD])
  const noCardJson = jsonOf(runAudit(['--session', NOCARD, '--json']))
  const noCardRow = noCardJson.rows.find((x) => x.id === 'A1 角色卡锁定')
  ok(noCardRow.skip === true && noCardRow.ok === true, '无卡图 → A1 角色卡锁定 记 skip（ok=true）')
  ok(/不适用/.test(noCardRow.detail), 'skip 行 detail 写明不适用')
  ok(noCardHuman.status === 0, `全 skip / 通过时退出码 0（实际 ${noCardHuman.status}）`)
  const applicable = noCardJson.rows.filter((x) => !x.skip).length
  const skipped = noCardJson.rows.filter((x) => x.skip).length
  ok(noCardJson.skipped === skipped && skipped >= 2, `--json skipped 计数正确（${skipped}）`)
  ok(new RegExp(`\\d+\\/${applicable} 通过（${skipped} 项不适用）`).test(noCardHuman.stdout),
    `摘要格式 X/Y 通过（Z 项不适用）：${applicable} 适用 / ${skipped} 不适用`)
  ok(noCardJson.strict === false && noCardJson.severity === 'ok', '--json 带 strict/severity')
  const noCardA3 = noCardJson.rows.find((x) => x.id === 'A3 抽帧覆盖')
  ok(noCardA3.skip === true, '无视频时 A3 记 skip')
  const noCardA5 = noCardJson.rows.find((x) => x.id === 'A5 字幕核验留痕')
  ok(noCardA5.skip === true, '单片模式 A5 记 skip')

  // 9. A2：镜头表/分镜必须早于首个 Sxx 视频且已答复+批准
  const a2 = runAudit(['--session', A2_OK, '--json'])
  ok(rowOf(a2, 'A2 镜头表+分镜先问后渲').ok, '镜头表+分镜先批后渲 → A2 pass')
  const a2badRow = rowOf(runAudit(['--session', A2_BAD, '--json']), 'A2 镜头表+分镜先问后渲')
  ok(!a2badRow.ok, '镜头表答复「修改镜头表」→ A2 fail')
  ok(/答了但非批准项/.test(a2badRow.detail), 'A2 detail 指出答复不是批准项')
  ok(noCardJson.rows.find((x) => x.id === 'A2 镜头表+分镜先问后渲').skip === true, '无 Sxx 视频时 A2 记 skip')

  // 10. A7：凭据齐全 → pass；有产物但没有项目文件 → critical
  const a7ok = runAudit(['--session', A7_OK, '--json'])
  const a7okRow = rowOf(a7ok, 'A7 批准账本有人工凭据')
  ok(a7okRow.ok && !a7okRow.skip, 'A7：nodeAsks 指向本会话「已答复+批准」的 ask → pass')
  ok(a7ok.status === 0, `A7 pass 且没有其它失败时退出码 0（实际 ${a7ok.status}）`)

  const noLedger = runAudit(['--session', NOLEDGER, '--json'])
  const noLedgerRow = rowOf(noLedger, 'A7 批准账本有人工凭据')
  ok(!noLedgerRow.ok && noLedgerRow.severity === 'critical', '有产物却没有画布项目文件 → A7 critical fail')
  ok(/找不到画布项目文件/.test(noLedgerRow.detail), 'A7 detail 指出项目文件缺失')
  ok(runAudit(['--session', NOLEDGER, '--strict']).status === 2, '--strict + A7 无账本 critical → 退出码 2')

  // 11. A7 各失败态
  const autoRow = rowOf(runAudit(['--session', A7_AUTO, '--json']), 'A7 批准账本有人工凭据')
  ok(!autoRow.ok && autoRow.severity === 'critical', 'A7：autoApproved=true → critical fail')
  ok(/autoApproved/.test(autoRow.detail), 'A7 detail 点名 autoApproved')
  ok(runAudit(['--session', A7_AUTO, '--strict']).status === 2, '--strict + autoApproved → 退出码 2')

  const noAskRow = rowOf(runAudit(['--session', A7_NOASK, '--json']), 'A7 批准账本有人工凭据')
  ok(!noAskRow.ok && noAskRow.severity === 'critical', 'A7：assets 缺 nodeAsks → critical fail')
  ok(/nodeAsks/.test(noAskRow.detail) && /无凭据/.test(noAskRow.detail), 'A7 detail 点名缺 nodeAsks/无凭据')
  ok(runAudit(['--session', A7_NOASK, '--strict']).status === 2, '--strict + 缺 askId → 退出码 2')

  const emptyRow = rowOf(runAudit(['--session', A7_EMPTY, '--json']), 'A7 批准账本有人工凭据')
  ok(!emptyRow.ok && emptyRow.severity === 'critical', 'A7：有产物却 approvals 为空 → critical fail')
  ok(/approvals 为空/.test(emptyRow.detail), 'A7 detail 指明 approvals 为空')

  const unRow = rowOf(runAudit(['--session', A7_UNATTENDED, '--json']), 'A7 批准账本有人工凭据')
  ok(!unRow.ok && unRow.severity === 'critical', "A7：nodeAsks='unattended' → critical fail")
  ok(/unattended/.test(unRow.detail), 'A7 detail 点名 unattended')

  const foreignRow = rowOf(runAudit(['--session', A7_FOREIGN, '--json']), 'A7 批准账本有人工凭据')
  ok(!foreignRow.ok && foreignRow.severity === 'critical', 'A7：askId 在本会话不存在 → critical fail')
  ok(/找不到同 callId/.test(foreignRow.detail), 'A7 detail 指出凭据不可追溯')

  const a7rejectRow = rowOf(runAudit(['--session', A7_REJECT, '--json']), 'A7 批准账本有人工凭据')
  ok(!a7rejectRow.ok && a7rejectRow.severity === 'fail', 'A7：凭据 ask 的答复不是批准项 → 普通 fail')
  ok(/非批准项|答了但/.test(a7rejectRow.detail), 'A7 detail 指出答复不是批准项')

  const ledgerAutoRow = rowOf(runAudit(['--session', A7_LEDGER, '--json']), 'A7 批准账本有人工凭据')
  ok(!ledgerAutoRow.ok && ledgerAutoRow.severity === 'critical', 'A7：project.askLedger.autoApproved=true → critical fail')
  ok(/askLedger\.autoApproved/.test(ledgerAutoRow.detail), 'A7 detail 点名 askLedger.autoApproved')
  ok(runAudit(['--session', A7_LEDGER, '--strict']).status === 2, '--strict + askLedger.autoApproved → 退出码 2')

  ok(noCardJson.rows.find((x) => x.id === 'A7 批准账本有人工凭据').skip === true, '无产物时 A7 记 skip（不计分母）')

  // 12. 系列模式：三张卡都要「已答复+批准」；pending 的交付卡 → A1 fail
  const series = runAudit(['--session', SERIES_OK, '--json'], ws2)
  ok(jsonOf(series).seriesMode === true, '有 series/production-state.json 时进系列模式')
  ok(rowOf(series, 'A1 三张卡都问过').ok, '系列：三张卡都有已答复+批准的 ask → A1 pass')
  ok(rowOf(series, 'A2 首个视频在方案卡之后').ok, '系列：首个视频在方案卡批准之后 → A2 pass')
  ok(rowOf(series, 'A5 字幕核验留痕').ok, '系列：节点含「字幕核验」→ A5 pass')
  const spRow = rowOf(runAudit(['--session', SERIES_PENDING, '--json'], ws2), 'A1 三张卡都问过')
  ok(!spRow.ok, '系列：交付卡 ask 只有 pending → A1 fail')
  ok(/问过但没答/.test(spRow.detail), '系列 A1 detail 分流为「问过但没答」')
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(`\n  ${passed} 项通过`)
