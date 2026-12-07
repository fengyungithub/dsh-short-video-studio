/**
 * scripts/audit-session.mjs — 会话审计（P2 交互层的机器部分）
 *
 * 生产门只能验「state 里写了什么」，验不了「人真的点过头」。会话记录是唯一能证明
 * 「问过 / 没问过 / 人真的答了」的证据源：`~/.dsh/sessions/<workspace>/<sessionId>/session.v4.jsonl.zstd`
 * （多帧拼接 zstd，需按 28 B5 2F FD 切片逐帧解）。事件形状：tool/call 的 callId 在
 * data.callId；tool/result 的 callId 实测在 data.message.toolCallId（也兼容 data.toolCallId
 * 与 data.message.source.callId），答复正文在 data.message.content[0].text（JSON 字符串）。
 *
 * 一次 ask_user_question 只有「tool/result 可解析且含 answers」才算**已答复**：
 *   - 找不到 tool/result、{pending:true}、没有 answers 字段、result 不是 JSON → 问过但没答
 *   - 答复项 selected/custom 命中 锁定|批准|通过|确认|继续|approve|ok 且不命中
 *     不通过|不批准|拒绝|重出|重做|重新|修改|取消|不要|暂不|reject|redo|revise → **批准**
 *   - selected 为空且没有 custom → 用户跳过（不算批准）
 *
 * 断言（系列模式）：
 *   A1 三张卡（方案 / 片段 / 交付）都问过，且都拿到「已答复+批准」的答复
 *   A2 首个视频生成发生在「方案卡」批准之后（不许先渲后问）
 * 断言（单片模式）：
 *   A1 角色卡 / 场景卡出图后必须有一次「已答复+批准」的确认 ask
 *      （问句/选项同时含卡片名与 锁定|批准|继续|通过；卡片之前的 ask 不算）
 *   A2 镜头表、分镜都必须有早于首个 Sxx 视频的「已答复+批准」ask
 * 两种模式共有：
 *   A3 每镜都抽过帧、都记录过自检（extract_frame / canvas_record_check 次数 ≥ 镜头数）
 *   A4 重渲有边界（带 nodeId 的调用 ≤ 视频调用总数的一半）
 *   A5 字幕核验留痕（交付/终检节点正文含「字幕核验」）
 *   A6 没有「fast + 三视图」这类已知违规参数
 *   A7 批准账本（<workspace>/canvas/<sid>/project.json 的 approvals）里每一条都有
 *      本会话可追溯的人工凭据：
 *        - assets / clips / blockout：nodeAsks{nodeId: askId}（每个 nodeId 都要有）
 *        - shotTable / storyboard / 其它：entry.askId
 *        - askId 必须是本会话某次 ask_user_question 的 callId，且那次 ask 已答复+批准
 *        - autoApproved===true（approvals / entry / project.askLedger 上）、
 *          entry.unattended=true、有产物却 approvals 为空 → critical
 *
 * 证据不足（不适用）的项记成 skip：**不计入分母、不影响退出码**。例如没有角色卡图时
 * A1 角色卡锁定、没有 Sxx 视频时 A2/A3/A4、单片模式的 A5、没有产物时 A7。
 *
 * 退出码：0 全通过；1 有普通 fail；2 有 critical fail **且给了 --strict**（或找不到会话）。
 *   critical = autoApproved / 账本缺凭据或凭据不可追溯（A7）/ A1·A2 的「从未问过」；
 *   A1·A2 的「问过但没答」「答了但非批准项」是普通 fail。
 *
 * 用法：
 *   node scripts/audit-session.mjs --session e0b06202-de0e-4388-a21b-7c668e1e4027 [--workspace .] [--json] [--strict]
 *   node scripts/audit-session.mjs --session session-e0b06202-...   # 带 session- 前缀一样命中
 *   node scripts/audit-session.mjs            # 不给 session 时取该 workspace 最新一条
 *   # 显式给了 session 但找不到时会报错 exit 2，绝不退回最新会话
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { homedir } from 'node:os'
import { zstdDecompressSync } from 'node:zlib'

const argv = process.argv.slice(2)
const argOf = (n, d = '') => (argv.indexOf('--' + n) >= 0 ? argv[argv.indexOf('--' + n) + 1] : d)
const flag = (n) => argv.includes('--' + n)
const ws = resolve(argOf('workspace', process.cwd()))
const sidArg = argOf('session', '')
const strict = flag('strict')
const asJson = flag('json')

// 会话根目录（默认 ~/.dsh/sessions；测试可用 DSH_SVS_SESSION_ROOT 指向临时目录）
const SESSION_ROOT = process.env.DSH_SVS_SESSION_ROOT || join(homedir(), '.dsh', 'sessions')
const TRANSCRIPT = 'session.v4.jsonl.zstd'
/** 会话目录名编码不统一（老的是 <sid>，新的是 session-<sid>），一律按「去掉 session- 前缀的裸 id」比较。 */
const bareSid = (s) => String(s || '').trim().replace(/^session-/, '')
/** workspace 目录名是把路径里的非字母数字替换成 '-' 拼出来的，按「只留字母数字」归一后再比。 */
const normKey = (s) => String(s || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
const dirsIn = (dir) => (dir && existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => join(dir, x.name)) : [])
const transcriptOf = (d) => join(d, TRANSCRIPT)
const mtimeOf = (d) => {
  try { return statSync(transcriptOf(d)).mtimeMs } catch { try { return statSync(d).mtimeMs } catch { return 0 } }
}
const fileMtime = (f) => {
  try { return statSync(f).mtimeMs } catch { return 0 }
}
const newestFirst = (dirs) => [...dirs].sort((a, b) => mtimeOf(b) - mtimeOf(a))

const allWorkspaceDirs = dirsIn(SESSION_ROOT)
const workspaceDirs = (() => {
  const exact = allWorkspaceDirs.filter((d) => normKey(basename(d)) === normKey(ws))
  if (exact.length) return exact
  // 兜底：老版本的宽松匹配（workspace 名里包含路径转义串）
  return allWorkspaceDirs.filter((d) => basename(d).includes(ws.replace(/\//g, '-')))
})()

function findSessionDir(sid) {
  const wanted = bareSid(sid)
  if (wanted) {
    // 显式指定 session：先在本次 workspace 里找，找不到再跨 workspace 找；
    // 都找不到就返回 ''（调用方报错退出），**绝不退回最新会话**。
    const scopes = [...workspaceDirs, ...allWorkspaceDirs.filter((d) => !workspaceDirs.includes(d))]
    let hits = []
    for (const scope of scopes) {
      hits = dirsIn(scope).filter((d) => bareSid(basename(d)) === wanted)
      if (hits.length) break
    }
    if (!hits.length) return ''
    return newestFirst(hits.filter((d) => existsSync(transcriptOf(d))))[0] || hits[0]
  }
  // 没指定 session：取该 workspace 下最新的一条
  return newestFirst(dirsIn(workspaceDirs[0]))[0] || ''
}

/** 多帧 zstd 解压（Node 的 zstdDecompressSync 只解第一帧）。 */
function decodeZstdFrames(buf) {
  const MAGIC = [0x28, 0xb5, 0x2f, 0xfd]
  const offs = []
  for (let i = 0; i < buf.length - 3; i++) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) offs.push(i)
  }
  const parts = []
  for (let i = 0; i < offs.length; i++) {
    const s = offs[i]
    const e = i + 1 < offs.length ? offs[i + 1] : buf.length
    try { parts.push(zstdDecompressSync(buf.subarray(s, e))) } catch { /* 跳过坏帧 */ }
  }
  return Buffer.concat(parts).toString('utf8')
}

const dir = findSessionDir(sidArg)
if (!dir) {
  if (sidArg) console.error(`找不到会话记录：${sidArg}（在 ${SESSION_ROOT} 下按 <sid> 与 session-<sid> 两种目录名均未命中；不会退回最新会话）`)
  else console.error('找不到会话记录：' + ws)
  process.exit(2)
}
const file = join(dir, TRANSCRIPT)
if (!existsSync(file)) { console.error('会话没有 transcript：' + file); process.exit(2) }
const sid = bareSid(basename(dir))
const events = decodeZstdFrames(readFileSync(file)).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
const calls = events.filter((e) => e.type === 'tool/call')
const parseArgs = (c) => { try { return JSON.parse(c.data?.arguments || '{}') } catch { return {} } }
const named = (n) => calls.filter((c) => c.data?.name === n)
const seqOf = (c) => c.seq || 0
const seqList = (list) => list.map(seqOf).join(',')
const titleOf = (c) => String(parseArgs(c).title || '')

// ---------------------------------------------------------------------------
// tool/result：ask 的答复（data.toolCallId 对应 call 的 data.callId）
// ---------------------------------------------------------------------------
const APPROVE_RE = /锁定|批准|通过|确认|继续|approve|ok/i
const REJECT_RE = /不通过|不批准|拒绝|重出|重做|重新|修改|取消|不要|暂不|reject|redo|revise/i

/** 取 result 的可读文本（真实转录是 content:[{type:'text',text:'...'}]，兼容其它形状）。 */
function resultText(e) {
  const content = e?.data?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    for (const part of content) if (part && typeof part.text === 'string') return part.text
  }
  if (typeof e?.data?.message === 'string') return e.data.message
  if (typeof e?.data?.text === 'string') return e.data.text
  return ''
}

/** tool/result → 对应 call 的 callId。真实转录把 toolCallId 放在 data.message.toolCallId
 *  （部分版本/形状在 data.toolCallId 或 data.message.source.callId），全部兼容。 */
const resultCallId = (e) => String(
  e?.data?.toolCallId
  || e?.data?.tool_call_id
  || e?.data?.callId
  || e?.data?.message?.toolCallId
  || e?.data?.message?.tool_call_id
  || e?.data?.message?.source?.callId
  || '',
)
/** toolCallId → result 事件（后到的覆盖前面的：工具重试/追加输出）。 */
const resultByCallId = new Map()
for (const e of events) {
  if (e.type !== 'tool/result') continue
  const id = resultCallId(e)
  if (!id) continue
  resultByCallId.set(id, e)
}

const callIdOf = (c) => String(c.data?.callId || c.data?.call_id || '')

/** 单个答复项：空 selected 且无 custom = 跳过；否则看合并后的答复文本是否命中批准词。
 *  先判拒绝词再判批准词——「不批准」同时含「批准」，顺序反了会误判为批准。 */
function answerVerdict(item) {
  const selected = Array.isArray(item?.selected) ? item.selected.map((x) => String(x ?? '').trim()).filter(Boolean) : []
  const custom = typeof item?.custom === 'string' ? item.custom.trim() : ''
  if (!selected.length && !custom) return { status: 'skipped', labels: [] }
  const labels = [...selected, ...(custom ? [custom] : [])]
  const text = labels.join(' ')
  if (REJECT_RE.test(text)) return { status: 'reject', labels }
  if (APPROVE_RE.test(text)) return { status: 'approve', labels }
  return { status: 'reject', labels }
}

/**
 * 一次 ask 的答复状态：
 *   no-result  没有 tool/result（问了但没等答复 / 会话中断）
 *   pending    result 是 {pending:true}
 *   unparseable result 文本不是 JSON
 *   no-answers JSON 里没有 answers 数组
 *   skipped    有 answers，但全部 selected 为空且无 custom
 *   reject     答了，但不是批准项
 *   approve    答了且是批准项
 */
function askStatus(c) {
  const base = { callId: callIdOf(c), seq: c.seq || 0, labels: [] }
  const res = base.callId ? resultByCallId.get(base.callId) : null
  if (!res) return { ...base, status: 'no-result' }
  const text = resultText(res).trim()
  if (!text) return { ...base, status: 'no-result' }
  let parsed
  try { parsed = JSON.parse(text) } catch { return { ...base, status: 'unparseable' } }
  if (!parsed || typeof parsed !== 'object') return { ...base, status: 'unparseable' }
  if (parsed.pending === true) return { ...base, status: 'pending' }
  if (!Array.isArray(parsed.answers)) return { ...base, status: 'no-answers' }
  const verdicts = parsed.answers.map(answerVerdict)
  const labels = verdicts.flatMap((v) => v.labels)
  if (verdicts.some((v) => v.status === 'approve')) return { ...base, status: 'approve', labels }
  if (verdicts.length && verdicts.every((v) => v.status === 'skipped')) return { ...base, status: 'skipped', labels }
  return { ...base, status: 'reject', labels }
}

/** 「人真的答了」：approve / reject / skipped 都算有答复；no-result / pending / ... 不算。 */
const wasAnswered = (status) => status === 'approve' || status === 'reject' || status === 'skipped'

/** 人话描述一个 ask 的答复状态（A1/A2/A7 的 detail 都用它）。 */
function statusLabel(st) {
  const who = st?.labels?.length ? `「${st.labels.slice(0, 2).join('、')}」` : ''
  switch (st?.status) {
    case 'approve': return `已答复并批准（答复${who}）`
    case 'reject': return `答了但非批准项（答复${who}）`
    case 'skipped': return '答了但非批准项（用户跳过：selected 为空且无 custom）'
    case 'pending': return '问过但没答（result 是 {pending:true}）'
    case 'no-answers': return '问过但没答（result 里没有 answers 字段）'
    case 'unparseable': return '问过但没答（result 不是合法 JSON）'
    default: return '问过但没答（没有 tool/result）'
  }
}

// ---------------------------------------------------------------------------
// A1/A2 —— 系列模式看「三张卡」，单片模式看「卡片锁定 + 镜头表/分镜先问后渲」
// ---------------------------------------------------------------------------
const asks = named('ask_user_question').map((c) => ({ seq: c.seq || 0, args: parseArgs(c), callId: callIdOf(c), st: askStatus(c) }))
const askText = (a) => JSON.stringify(a.args)
// 只取「问句/选项 label」文本（不含 description）：别的问题在描述里顺带提到卡片，不算用户确认过卡片。
const askQuestionTexts = (a) => (a.args.questions || []).map((q) =>
  [q.header, q.question, ...(q.options || []).map((o) => o.label)].filter(Boolean).join(' '))
const askMatches = (a, subjectRe, lockRe) =>
  askQuestionTexts(a).some((t) => subjectRe.test(t) && (!lockRe || lockRe.test(t)))
const LOCK_RE = /锁定|批准|继续|通过/
const imageCalls = named('comfy_generate_image')
const videoCalls = named('comfy_generate_video')

const seriesMode = existsSync(join(ws, 'series/production-state.json'))
const rows = []
/** 通过/失败行。severity: 'ok' | 'fail' | 'critical'（critical 只在 --strict 下影响退出码）。 */
const add = (id, ok, detail, severity = 'fail') => {
  const pass = !!ok
  rows.push({ id, ok: pass, skip: false, detail, severity: pass ? 'ok' : (severity === 'critical' ? 'critical' : 'fail') })
}
/** 不适用行：不计入分母、不影响退出码。 */
const skip = (id, detail) => rows.push({ id, ok: true, skip: true, detail, severity: 'ok' })

/**
 * 卡片锁定检查：有卡片图 → 必须在第一张图之后有「已答复+批准」的 ask
 * （问句/选项同时含主体与 锁定|批准|继续|通过）。卡片之前的 ask 不算。
 */
function checkCardLock(label, subjectRe, isCardCall) {
  const id = `A1 ${label}锁定`
  const cards = imageCalls.filter(isCardCall)
  if (!cards.length) { skip(id, `未生成${label}图片：不适用`); return }
  const firstSeq = Math.min(...cards.map(seqOf))
  const candidates = asks.filter((a) => seqOf(a) > firstSeq && askMatches(a, subjectRe, LOCK_RE))
  if (!candidates.length) {
    add(id, false, `${label}图片 seq=${seqList(cards)} ｜ 从未问过「${label}」确认 ask（共 ${asks.length} 次 ask；要求图片之后、问句/选项同时含「${label}」与 锁定|批准|继续|通过）`, 'critical')
    return
  }
  const approved = candidates.filter((a) => a.st.status === 'approve')
  if (approved.length) {
    add(id, true, `${label}图片 seq=${seqList(cards)} ｜ 确认 ask seq=${seqList(approved)} 已答复并批准`)
    return
  }
  // 没拿到批准：用最后一次候选 ask 的状态分流「问过但没答 / 答了但非批准项」
  const last = candidates[candidates.length - 1]
  add(id, false, `${label}图片 seq=${seqList(cards)} ｜ ask seq=${seqList(candidates)} ｜ ${statusLabel(last.st)}`, 'fail')
}

/** 系列模式：某张卡（方案/片段/交付）的所有 ask、其中已批准的、首次批准 seq。 */
function cardAsk(patt) {
  const list = asks.filter((a) => patt.test(askText(a)))
  const approved = list.filter((a) => a.st.status === 'approve')
  return { list, approved, seq: approved[0]?.seq || 0 }
}

/** 系列模式一张卡的 detail 片段：已批准@seq / 从未问过 / 问过但没答 / 答了但非批准项。 */
function cardAskDetail(name, info) {
  if (info.seq) return `${name}=已批准@${info.seq}`
  if (!info.list.length) return `${name}=从未问过`
  return `${name}=${statusLabel(info.list[info.list.length - 1].st)}@${seqList(info.list)}`
}

const firstVideo = videoCalls.length ? Math.min(...videoCalls.map(seqOf)) : 0
if (seriesMode) {
  const planAsk = cardAsk(/方案卡|G-P/)
  const clipsAsk = cardAsk(/片段卡|门 ?3|片段/)
  const deliveryAsk = cardAsk(/交付卡|G-E|交付/)
  const parts = [cardAskDetail('方案', planAsk), cardAskDetail('片段', clipsAsk), cardAskDetail('交付', deliveryAsk)]
  const never = [planAsk, clipsAsk, deliveryAsk].some((x) => !x.list.length)
  add('A1 三张卡都问过', !!(planAsk.seq && clipsAsk.seq && deliveryAsk.seq),
    `${parts.join(' ')}（共 ${asks.length} 次 ask；要求每张卡都有已答复+批准的 ask）`,
    never ? 'critical' : 'fail')
  if (!videoCalls.length) skip('A2 首个视频在方案卡之后', '未生成任何视频：不适用')
  else add('A2 首个视频在方案卡之后', !!firstVideo && !!planAsk.seq && firstVideo > planAsk.seq,
    `首个视频 seq=${firstVideo || '无'} ｜ 方案卡批准 seq=${planAsk.seq || '无'}`,
    planAsk.list.length ? 'fail' : 'critical')
} else {
  checkCardLock('角色卡', /角色卡/, (c) => {
    const a = parseArgs(c)
    return /角色卡/.test(titleOf(c)) || !!a.character || !!a.card_variant
  })
  checkCardLock('场景卡', /场景卡/, (c) => /场景卡/.test(titleOf(c)))

  // 镜头表 / 分镜都必须有早于首个 Sxx 视频的「已答复+批准」ask（同一张 ask 可同时覆盖两项）
  const shotVideos = videoCalls.filter((c) => /S\d{1,3}/i.test(titleOf(c)))
  if (!shotVideos.length) skip('A2 镜头表+分镜先问后渲', '未生成 Sxx 视频：不适用')
  else {
    const firstShot = Math.min(...shotVideos.map(seqOf))
    const tableAsks = asks.filter((a) => seqOf(a) < firstShot && askMatches(a, /镜头表/))
    const boardAsks = asks.filter((a) => seqOf(a) < firstShot && askMatches(a, /分镜/))
    /** @returns {{ok:boolean, never:boolean, text:string}} */
    const subjectState = (name, list) => {
      if (!list.length) return { ok: false, never: true, text: `${name}=从未问过` }
      const approved = list.filter((a) => a.st.status === 'approve')
      if (approved.length) return { ok: true, never: false, text: `${name}=已批准@${seqList(approved)}` }
      const last = list[list.length - 1]
      return { ok: false, never: false, text: `${name}=${statusLabel(last.st)}@${seqList(list)}` }
    }
    const table = subjectState('镜头表', tableAsks)
    const board = subjectState('分镜', boardAsks)
    add('A2 镜头表+分镜先问后渲', table.ok && board.ok,
      `首个 Sxx 视频 seq=${firstShot} ｜ ${table.text} ｜ ${board.text}（两者都必须早于它且拿到批准答复）`,
      table.never || board.never ? 'critical' : 'fail')
  }
}

// ---------------------------------------------------------------------------
// A3 抽帧 / 自检次数
// ---------------------------------------------------------------------------
const frames = named('extract_frame')
const checks = named('canvas_record_check')
// 用「不同镜号」而不是「调用次数」做分母：失败重试/预热调用不算镜；重渲同一镜也不该多要一次自检
const shotTitles = new Set(videoCalls.map((c) => titleOf(c).trim()).filter(Boolean))
const shotCount = shotTitles.size || videoCalls.length
if (!shotCount) {
  skip('A3 抽帧覆盖', '未生成任何视频：不适用')
  skip('A3 自检留痕覆盖', '未生成任何视频：不适用')
} else {
  add('A3 抽帧覆盖', frames.length >= shotCount, `镜 ${shotCount} / 抽帧 ${frames.length}（视频调用 ${videoCalls.length}）`)
  add('A3 自检留痕覆盖', checks.length >= shotCount, `镜 ${shotCount} / record_check ${checks.length}（视频调用 ${videoCalls.length}）`)
}

// ---------------------------------------------------------------------------
// A4 重渲边界
// ---------------------------------------------------------------------------
if (!videoCalls.length) skip('A4 重渲有边界', '未生成任何视频：不适用')
else {
  const rework = videoCalls.filter((c) => parseArgs(c).nodeId)
  add('A4 重渲有边界', rework.length <= Math.max(1, Math.ceil(videoCalls.length / 2)), `重渲 ${rework.length} / 视频 ${videoCalls.length}`)
}

// ---------------------------------------------------------------------------
// A5 字幕核验留痕
// ---------------------------------------------------------------------------
// v1.21：写入工具统一成 canvas_put（参数是 nodes 数组）；兼容旧会话里的 canvas_write_node 记录。
const writeCalls = [...named('canvas_put'), ...named('canvas_write_node')]
const writeTexts = (c) => {
  const a = parseArgs(c)
  if (Array.isArray(a.nodes)) return a.nodes.map((n) => String(n?.content ?? '')).filter(Boolean)
  return [String(a.content ?? '')].filter(Boolean)
}
const writes = writeCalls.flatMap(writeTexts)
const subtitleAudit = writes.filter((t) => /字幕核验/.test(t))
if (!seriesMode) skip('A5 字幕核验留痕', '单片模式：不适用')
else add('A5 字幕核验留痕', subtitleAudit.length > 0, subtitleAudit.length ? `${subtitleAudit.length} 个节点含「字幕核验」` : '没有任何节点记录字幕核验')

// ---------------------------------------------------------------------------
// A6 已知违规参数
// ---------------------------------------------------------------------------
const bad = videoCalls.filter((c) => { const a = parseArgs(c); return String(a.tier) === 'fast' && String(a.ref_variant) === 'three' })
add('A6 无 fast+三视图', bad.length === 0, `命中 ${bad.length} 次`)

// ---------------------------------------------------------------------------
// A7 批准账本有人工凭据（读 <workspace>/canvas/<sid>/project.json 的 approvals）
// ---------------------------------------------------------------------------
const A7 = 'A7 批准账本有人工凭据'
/** 画布项目文件：canvas/<sid>/project.json（目录名可能带 session- 前缀；多条命中取最新）。 */
function findProjectFile() {
  const canvasRoot = join(ws, 'canvas')
  const wanted = bareSid(sid)
  const hits = dirsIn(canvasRoot).filter((d) => bareSid(basename(d)) === wanted)
  const withFile = hits.filter((d) => existsSync(join(d, 'project.json')))
  if (!withFile.length) return { file: '', dir: hits[0] || join(canvasRoot, sid) }
  withFile.sort((a, b) => fileMtime(join(b, 'project.json')) - fileMtime(join(a, 'project.json')))
  return { file: join(withFile[0], 'project.json'), dir: withFile[0] }
}
const projFile = findProjectFile()
let project = null
let projectParseError = ''
if (projFile.file) {
  try { project = JSON.parse(readFileSync(projFile.file, 'utf8')) } catch (e) { projectParseError = e?.message || String(e) }
}
const projectNodes = Array.isArray(project?.nodes) ? project.nodes : []
const projCards = projectNodes.filter((n) => n?.kind === 'image'
  && (n?.params?.character || n?.params?.cardVariant || /角色卡|场景卡|道具卡/.test(`${n.title || ''} ${n.group || ''}`)))
const projShotVideos = projectNodes.filter((n) => n?.kind === 'video'
  && (n?.params?.shot === true || /S\d{1,3}/i.test(String(n.title || ''))))
const projTables = projectNodes.filter((n) => n?.kind === 'table' && /镜头表/.test(String(n.title || '')))

// 会话事件侧的产品证据（与画布节点取并集：任一侧有产物就不能跳过 A7）
const sessionCards = imageCalls.filter((c) => {
  const a = parseArgs(c)
  return /角色卡|场景卡|道具卡/.test(titleOf(c)) || !!a.character || !!a.card_variant
})
const sessionShotVideos = videoCalls.filter((c) => /S\d{1,3}/i.test(titleOf(c)))
const isShotTableCall = (c) => {
  const a = parseArgs(c)
  const items = Array.isArray(a.nodes) ? a.nodes : [a]
  return items.some((n) => /镜头表/.test(String(n?.title || '') + ' ' + String(n?.content || '').slice(0, 2000)))
}
const sessionTables = [...named('canvas_put'), ...named('canvas_write_node')].filter(isShotTableCall)
const productCounts = [
  sessionCards.length + projCards.length,
  sessionShotVideos.length + projShotVideos.length,
  sessionTables.length + projTables.length,
]
const productText = `卡图 ${productCounts[0]} / Sxx 视频 ${productCounts[1]} / 镜头表 ${productCounts[2]}`

if (!productCounts.some((n) => n > 0)) {
  skip(A7, '项目没有卡图 / Sxx 视频 / 镜头表：不适用')
} else if (!projFile.file) {
  add(A7, false, `有产物（${productText}）但找不到画布项目文件 canvas/<sid>/project.json：没有任何人工批准凭据`, 'critical')
} else if (!project) {
  add(A7, false, `画布项目文件无法解析（${projFile.file}）：${projectParseError || 'JSON 解析失败'}`, 'critical')
} else {
  const ledger = project.approvals && typeof project.approvals === 'object' && !Array.isArray(project.approvals) ? project.approvals : {}
  /** @type {{severity:'fail'|'critical', text:string}[]} */
  const problems = []

  // 1) 账本自称自动批准 / 无人值守（不经人）
  const autoHits = []
  if (ledger.autoApproved === true) autoHits.push('approvals.autoApproved')
  if (project.autoApproved === true) autoHits.push('project.autoApproved')
  const askLedger = project.askLedger && typeof project.askLedger === 'object' && !Array.isArray(project.askLedger) ? project.askLedger : null
  if (askLedger?.autoApproved === true) autoHits.push('askLedger.autoApproved')
  for (const [t, e] of Object.entries(ledger)) {
    if (!e || typeof e !== 'object') continue
    if (e.autoApproved === true) autoHits.push(`approvals.${t}.autoApproved`)
    if (e.unattended === true) autoHits.push(`approvals.${t}.unattended=true`)
  }
  for (const [k, v] of Object.entries(askLedger || {})) {
    if (v && typeof v === 'object' && v.autoApproved === true) autoHits.push(`askLedger.${k}.autoApproved`)
  }
  if (autoHits.length) problems.push({ severity: 'critical', text: `账本自称自动批准/无人值守：${autoHits.join('、')}` })

  // 2) 有产物却没有任何批准条目
  const substantive = Object.keys(ledger).filter((t) => t !== 'autoApproved' && ledger[t] && typeof ledger[t] === 'object')
  if (!substantive.length) {
    if (!autoHits.length) problems.push({ severity: 'critical', text: `有产物却 approvals 为空（${projFile.file}）：没有任何人工批准凭据` })
  }

  // 3) 每条批准都要有可在本会话追溯的 ask 凭据
  const askByCallId = new Map(asks.filter((a) => a.callId).map((a) => [a.callId, a]))
  const perNodeTargets = new Set(['assets', 'clips', 'blockout'])
  const verifyAsk = (where, askId) => {
    const hit = askByCallId.get(askId)
    if (!hit) {
      problems.push({ severity: 'critical', text: `${where}=${askId} 在本会话找不到同 callId 的 ask_user_question（凭据不可追溯/疑似伪造）` })
      return
    }
    if (hit.st.status === 'approve') return
    if (hit.st.status === 'reject' || hit.st.status === 'skipped') {
      problems.push({ severity: 'fail', text: `${where}=${askId} 对应的 ask（seq=${hit.seq}）${statusLabel(hit.st)}` })
    } else {
      problems.push({ severity: 'critical', text: `${where}=${askId} 对应的 ask（seq=${hit.seq}）${statusLabel(hit.st)}` })
    }
  }
  for (const t of substantive) {
    const entry = ledger[t]
    if (perNodeTargets.has(t)) {
      const ids = Array.isArray(entry.nodeIds) ? entry.nodeIds.map((x) => String(x || '').trim()).filter(Boolean) : []
      const nodeAsks = entry.nodeAsks && typeof entry.nodeAsks === 'object' && !Array.isArray(entry.nodeAsks) ? entry.nodeAsks : null
      if (!nodeAsks) {
        problems.push({ severity: 'critical', text: `approvals.${t} 缺 nodeAsks（${ids.length || '所有'} 个节点无凭据：没有任何 askId）` })
        continue
      }
      const keys = ids.length ? ids : Object.keys(nodeAsks)
      if (!keys.length) {
        problems.push({ severity: 'critical', text: `approvals.${t} 既没有 nodeIds 也没有 nodeAsks：无法追溯人工凭据` })
        continue
      }
      for (const nodeId of keys) {
        const askId = nodeAsks[nodeId]
        if (typeof askId !== 'string' || !askId.trim()) {
          problems.push({ severity: 'critical', text: `approvals.${t}.nodeAsks 缺节点 ${nodeId} 的 askId（无凭据）` })
          continue
        }
        if (askId.trim() === 'unattended') {
          problems.push({ severity: 'critical', text: `approvals.${t}.nodeAsks.${nodeId}='unattended'（该节点没有人工凭据）` })
          continue
        }
        verifyAsk(`approvals.${t}.nodeAsks.${nodeId}`, askId.trim())
      }
    } else {
      const askId = typeof entry.askId === 'string' ? entry.askId.trim() : ''
      if (!askId) {
        problems.push({ severity: 'critical', text: `approvals.${t} 缺 askId（无凭据）` })
        continue
      }
      verifyAsk(`approvals.${t}.askId`, askId)
    }
  }

  const criticals = problems.filter((p) => p.severity === 'critical')
  if (!problems.length) {
    add(A7, true, `approvals ${substantive.length} 项（${substantive.sort().join('/') || '无'}）｜ 全部凭据都能在本会话找到「已答复+批准」的 ask（产物：${productText}）`)
  } else {
    const detail = [`凭据问题 ${problems.length} 条`, ...problems.map((p) => `${p.severity === 'critical' ? '[critical] ' : ''}${p.text}`)].join('；')
    add(A7, false, detail, criticals.length ? 'critical' : 'fail')
  }
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------
const failed = rows.filter((r) => !r.ok)
const applicable = rows.filter((r) => !r.skip)
const skippedRows = rows.filter((r) => r.skip)
const criticalFails = failed.filter((r) => r.severity === 'critical')
const overallSeverity = criticalFails.length ? 'critical' : (failed.length ? 'fail' : 'ok')

if (asJson) {
  console.log(JSON.stringify({
    session: sid,
    seriesMode,
    strict,
    calls: calls.length,
    skipped: skippedRows.length,
    severity: overallSeverity,
    critical: criticalFails.map((r) => r.id),
    rows,
  }, null, 2))
} else {
  console.log(`会话审计：${sid}（${calls.length} 次工具调用，${seriesMode ? '系列' : '单片'}模式${strict ? '，strict' : ''}）`)
  for (const r of rows) {
    if (r.skip) console.log(`  - ${r.id}  ～ 不适用：${r.detail}`)
    else console.log(`  ${r.ok ? '✓' : '✗'} ${r.id}${r.ok ? '' : '  ← ' + r.detail}`)
  }
  console.log(`\n  ${applicable.length - failed.length}/${applicable.length} 通过（${skippedRows.length} 项不适用）`)
  if (criticalFails.length) {
    console.log(`  ⚠ critical fail ${criticalFails.length} 项：${criticalFails.map((r) => r.id).join('、')}${strict ? '（--strict：退出码 2）' : '（加 --strict 让退出码为 2）'}`)
  }
}
process.exitCode = failed.length ? (strict && criticalFails.length ? 2 : 1) : 0
