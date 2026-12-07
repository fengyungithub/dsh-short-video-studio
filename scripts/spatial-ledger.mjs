#!/usr/bin/env node
/**
 * scripts/spatial-ledger.mjs — 镜头表「空间状态链」审计器（P2 研究项，**辅助证据**）。
 *
 * 它只回答一个问题：镜头表里声明的「本镜 IN ← 上一镜 OUT」，在没有 reset 声明时，
 * 到底连不连得上？只读**文字计划**，不碰渲染帧、不写画布，**不构成 pass/fail 判定**
 * （门 3 的结论仍由人工 + canvas_record_check 决定）。
 *
 * 为什么需要它：`parseShotTableContent` 完全不读「参考锚点」「续接」列
 * （lib/index.js:5383-5421），所以 IN/OUT 对账在渲前是**纯人工**的；这个脚本把
 * docs/position-drift-selfcheck-design.md §3.3 的同一套对账规则跑一遍，给「改表 /
 * 重批 shotTable」之前一个可复现的读数。
 *
 * 读写口径（与设计文档一致）：
 *  - 表头行：含 `镜头编号` + `音频与对白轨`，且两列**不是同一个单元格**（排除
 *    §2.4 那种「引用了列名」的说明表格行）。
 *  - 每镜状态写在「参考锚点」列的 `人物位置（机位视角）：` 子字段里：
 *      Mia IN（…）→ OUT（…）        显式两态
 *      Mia IN/OUT（…）               同态压缩
 *    容忍：`｜`/`;` 分隔多个角色、全角/半角括号、`→`/`->`、markdown 粗体。
 *  - 每态按 `，`/`,` 切成四类字段（顺序不固定，按语义归位）：
 *      [层级/支撑面, 地标相对区域/画面区域, 朝向, 手持道具]
 *    另单独记 `支撑面=…`（zone 级判据）。
 *  - reset 判据（只认**声明**）：本镜 `续接` 为 `起链` / `锚定 S0x↔S0y`，
 *    或 `硬切` 且 `连续性衔接` 含 `HARD CUT — 原因`。
 *  - 判定：`match` / `zone-change`（层级或支撑面变）/ `field-change`（其余字段变）
 *    / `missing`（缺状态或缺角色，属证据缺失）/ `reset`（已声明，不算跳变）。
 *
 * 退出码：0 = 没有未解释的 zone/field 变化；1 = 有（reset 属已解释）；2 = 解析失败。
 * 注意：`missing` 只是「没有证据」，不抬高退出码——老表没有 IN/OUT 不该被回溯判 fail。
 *
 * 用法：
 *   node scripts/spatial-ledger.mjs <镜头表.md|-> [--json]
 *   node scripts/spatial-ledger.mjs --selftest
 *   node scripts/spatial-ledger.mjs --help
 */

import { readFileSync } from 'node:fs'

// ─────────────────────────────── 文本归一化 ───────────────────────────────

const FIELD_NAMES = ['层级/支撑面', '地标相对区域/画面区域', '朝向', '手持道具']
const BANNER = '辅助证据，不构成 pass/fail 判定'

const CN_DIGIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

/** 中文数字（一…九十九）→ 整数；认不出返回 null。只为 `第 3 级` ≈ `第三级`。 */
function cnToInt(s) {
  if (!s) return null
  if (s === '十') return 10
  if (/^十[一二三四五六七八九]$/.test(s)) return 10 + CN_DIGIT[s[1]]
  if (/^[一二三四五六七八九]十[一二三四五六七八九]?$/.test(s)) return CN_DIGIT[s[0]] * 10 + (s[2] ? CN_DIGIT[s[2]] : 0)
  if (s.length === 1) return CN_DIGIT[s] ?? null
  return null
}

/** 全角 ASCII / 全角空格 → 半角（`（`→`(`，全角数字→半角）。 */
function toHalfWidth(s) {
  return String(s)
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
}

/** 去掉 markdown 粗体/代码标记（`**L1 第 3 级**` → `L1 第 3 级`）。 */
function stripMd(s) {
  return String(s).replace(/\*\*/g, '').replace(/__/g, '').replace(/`/g, '')
}

/** 比较键：全角→半角、去 markdown、中文数字→阿拉伯、去空白、小写。 */
function normText(v) {
  let s = toHalfWidth(stripMd(v == null ? '' : v))
  s = s.replace(/第([零一二三四五六七八九十两]{1,3})(?=[级层阶])/g, (m, g) => {
    const n = cnToInt(g)
    return n == null ? m : '第' + n
  })
  s = s.replace(/[\s\u00A0]+/g, '').toLowerCase()
  return s
}

/** 「同一支撑面 / 同上 / 承上 / 不变」这类继承写法：不参与字面比较，避免误报。 */
const INHERIT_RE = /^(?:同一?支撑面|支撑面(?:为|是|=)?(?:同上|不变|同一?)|同上|承上|不变|沿用|保持)/
function isInherit(v) {
  const k = normText(v)
  return !!k && INHERIT_RE.test(k)
}

// ─────────────────────────────── 表格解析 ───────────────────────────────

/** 拆 markdown 表格行（与 lib/index.js:5353 同口径：容忍首尾竖线）。 */
function splitRow(line) {
  let s = String(line == null ? '' : line).trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) s = s.slice(0, -1)
  return s.split('|').map((c) => c.trim())
}

/**
 * 找七列镜头表表头。比 lib 更严一格：`镜头编号` 与 `音频与对白轨` 必须落在**不同单元格**，
 * 否则 §2.4 那种「说明表格里引用了列名」的行会被误当表头。
 */
function findHeader(lines) {
  const hits = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.includes('|')) continue
    if (!/镜头编号/.test(line) || !/音频与对白轨/.test(line)) continue
    const cells = splitRow(line)
    const iShot = cells.findIndex((h) => h.includes('镜头编号'))
    const iAudio = cells.findIndex((h) => h.includes('音频与对白轨'))
    if (iShot < 0 || iAudio < 0 || iShot === iAudio) continue
    if (cells.filter(Boolean).length < 4) continue
    hits.push({ index: i, cells })
  }
  return hits
}

/** 从 `镜头编号` 单元格取 `S0x`（与 lib/index.js:5347 同口径）。 */
function shotIdFromText(text) {
  const m = String(text == null ? '' : text).match(/(?:^|[^A-Za-z0-9])S(\d{1,3})([A-Za-z])?(?![0-9])/i)
  return m ? 'S' + m[1].padStart(2, '0') + (m[2] ? m[2].toUpperCase() : '') : ''
}

function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every((c) => !c || /^:?-{2,}:?$/.test(c))
}

/** `space:` 词典行（表头之前，§3.2）→ { scenes:[], raw, lines:[] }。 */
function parseSpacePreamble(lines, headerIdx) {
  const out = { scenes: [], raw: '', lines: [] }
  for (let i = 0; i < headerIdx; i++) {
    const line = stripMd(lines[i]).trim()
    if (!/^space\s*[:：]/i.test(line)) continue
    out.lines.push(line)
    out.raw = out.raw ? out.raw + '\n' + line : line
    const m = line.match(/场景\s*[:：=]\s*([^\s|｜,，;；)）]+)/)
    if (m && !out.scenes.includes(m[1])) out.scenes.push(m[1])
  }
  return out
}

// ─────────────────────────────── 状态解析 ───────────────────────────────

const NEXT_LABELS = ['退场人物状态', '固定地标', '光位基线', '绑定', '背景人物', '机位高度', 'CAM']

/** 从全景单元格里切出 `人物位置（机位视角）：` 那一段（到下一个子字段 / 末尾为止）。 */
function personPositionRegion(cell) {
  const text = stripMd(String(cell == null ? '' : cell))
  const m = text.match(/人物位置(?:\s*[（(][^）)]*[）)])?\s*[:：]\s*/)
  if (!m) return { found: false, region: text }
  let rest = text.slice(m.index + m[0].length)
  let end = rest.length
  for (const lb of NEXT_LABELS) {
    const i = rest.indexOf(lb)
    if (i >= 0 && i < end) end = i
  }
  rest = rest.slice(0, end)
  return { found: true, region: rest }
}

/** 从 `（` 读一对括号（容忍全角/半角混用与简单嵌套）。 */
function readParenBody(text, openIdx) {
  let depth = 0
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i]
    if (ch === '（' || ch === '(') depth++
    else if (ch === '）' || ch === ')') {
      depth--
      if (depth === 0) return { body: text.slice(openIdx + 1, i), end: i + 1 }
    }
  }
  return { body: text.slice(openIdx + 1), end: text.length }
}

/** 字段归位用的粗分类（顺序即优先级：朝向 → 道具 → 支撑面 → 区域）。 */
function roleOf(segment) {
  const s = stripMd(segment).trim()
  if (!s) return ''
  if (/^(?:面朝|面向|背向|背对|朝向|朝镜头|侧对|面向上|面向下)/.test(s)) return 'facing'
  if (/(手持|双手|单手|空手|右手|左手|拿着|握着|托着|抱着|已放下|放下|背包|手里|怀中|^空$)/.test(s)) return 'prop'
  if (/(第\s*[0-9零一二三四五六七八九十两]+\s*[级层阶]|支撑面|台阶|踏步|平台|地面|楼面|台面|地板|画外|^L\d+)/.test(s)) return 'support'
  if (/(画面|地标|左|右|中|前|后|景|1\/3|三分之一|井道|门框|栏杆|中央|边缘|底部|顶部)/.test(s)) return 'zone'
  return ''
}

/**
 * 把一态 body 切成四类字段。字段**顺序不固定**：按语义归位，比按位置切更耐写。
 * 另收集显式 `支撑面=…`（zone 级判据，只在两侧都写了时比较）。
 */
function splitStateFields(body) {
  const segs = stripMd(String(body || ''))
    .split(/[，,]/)
    .map((s) => s.trim())
    .filter((s) => s && !/^…+$/.test(s) && !/^\.{2,}$/.test(s))
  const fields = ['', '', '', '']
  const support = []
  for (const seg of segs) {
    const ex = seg.match(/^支撑面\s*[:：=]?\s*(.*)$/)
    if (ex && ex[1].trim()) support.push(ex[1].trim())
    const role = roleOf(seg)
    if (role === 'support') {
      const val = seg.replace(/^支撑面\s*[:：=]?\s*/, '').trim() || seg
      if (!fields[0]) fields[0] = val
    } else if (role === 'zone') {
      fields[1] = fields[1] ? fields[1] + '；' + seg : seg
    } else if (role === 'facing') {
      fields[2] = fields[2] ? fields[2] + '；' + seg : seg
    } else if (role === 'prop') {
      fields[3] = fields[3] ? fields[3] + '；' + seg : seg
    } else {
      const i = [1, 2, 3].find((k) => !fields[k])
      if (i != null) fields[i] = seg
      else fields[1] = fields[1] + '；' + seg
    }
  }
  return { fields, support }
}

function buildState(body) {
  const raw = stripMd(String(body == null ? '' : body)).trim()
  const { fields, support } = splitStateFields(raw)
  return { raw, fields, keys: fields.map(normText), support, supportKeys: support.map(normText).filter(Boolean) }
}

const NAME_SEP = /[｜|;；,，、\n]/
const STATE_MARKER = /(?<![A-Za-z0-9])(IN\s*\/\s*OUT|OUT\s*\/\s*IN|IN|OUT)(?![A-Za-z0-9])\s*[（(]/g

/** 标记前的那个短串就是角色名（`Mia ` / `李雷 `），过长或含结构字符则视为未具名。 */
function nameBefore(region, idx) {
  const slice = region.slice(0, idx)
  const parts = slice.split(NAME_SEP)
  let cand = (parts[parts.length - 1] || '').trim()
  cand = cand.replace(/^[\s:：·—\-–>→]+/, '').replace(/[\s:：·—\-–>→]+$/, '')
  if (!cand || cand.length > 24) return ''
  if (/[：:（）()]/.test(cand)) return ''
  if (!/^[\p{L}\p{N}·・_.\- ]+$/u.test(cand)) return ''
  return cand.trim()
}

/** 解析一段 `人物位置` 文本里的全部角色状态（IN→OUT / IN/OUT，可多角色）。 */
function parseStates(region) {
  const entries = []
  let last = null
  STATE_MARKER.lastIndex = 0
  let m
  while ((m = STATE_MARKER.exec(region))) {
    const kind = m[1].replace(/\s+/g, '').toUpperCase()
    const openIdx = m.index + m[0].length - 1
    const { body, end } = readParenBody(region, openIdx)
    const between = last ? region.slice(last.end, m.index) : ''
    const arrowOnly = /^[\s→\-–—>·:：]*$/.test(between)
    if (last && !last.hasOut && kind === 'OUT' && arrowOnly) {
      last.outBody = body
      last.hasOut = true
      last.end = end
      STATE_MARKER.lastIndex = end
      continue
    }
    const name = nameBefore(region, m.index)
    const entry = { name, compressed: kind.includes('/'), inBody: null, outBody: null, hasOut: false, end }
    if (kind.includes('/')) {
      entry.inBody = body
      entry.outBody = body
      entry.hasOut = true
    } else if (kind === 'IN') {
      entry.inBody = body
    } else {
      entry.outBody = body
      entry.hasOut = true
    }
    entries.push(entry)
    last = entry
    STATE_MARKER.lastIndex = end
  }
  // 同名（或多段）合并：前面的 IN 与后面的 OUT 拼回同一个角色
  const merged = []
  const byName = new Map()
  for (const e of entries) {
    const key = e.name ? normText(e.name) : ''
    if (!key) { merged.push(e); continue }
    const hit = byName.get(key)
    if (!hit) { byName.set(key, e); merged.push(e); continue }
    if (e.inBody != null && hit.inBody == null) hit.inBody = e.inBody
    if (e.outBody != null && hit.outBody == null) { hit.outBody = e.outBody; hit.hasOut = true }
    if (e.compressed) hit.compressed = true
  }
  return merged.map((e) => ({
    name: e.name,
    compressed: e.compressed,
    hasOut: e.hasOut,
    in: e.inBody == null ? null : buildState(e.inBody),
    out: e.outBody == null ? null : buildState(e.outBody),
  }))
}

/** 解析一镜的 `参考锚点` 单元格 → { found, fallback, region, states, warnings }。 */
function parseAnchorCell(cell) {
  const warnings = []
  const { found, region } = personPositionRegion(cell)
  if (!found) warnings.push({ kind: 'no-label', message: '单元格里没有 `人物位置（机位视角）：` 子字段，退回全单元格扫描' })
  const states = parseStates(region)
  for (const st of states) if (!st.name) warnings.push({ kind: 'unnamed', message: '有状态未能解析出角色名（按出现顺序与对侧配对）' })
  return { found, fallback: !found, region: region.trim(), states, warnings }
}

// ─────────────────────────────── reset 判定 ───────────────────────────────

const HARD_CUT_RE = /HARD\s*CUT\s*[—–\-:：]/i

/** 本镜是否声明了 reset（起链 / 锚定 / 硬切+HARD CUT — 原因）。 */
function resetIntent(row) {
  const link = stripMd(row.link || '').trim()
  const cont = stripMd(row.continuity || '')
  if (/^起链/.test(link)) return { reset: true, reason: '起链', hardCutUndeclared: false }
  if (/^锚定/.test(link)) return { reset: true, reason: '锚定（转场镜）', hardCutUndeclared: false }
  if (/^硬切/.test(link)) {
    if (HARD_CUT_RE.test(cont)) {
      const why = (cont.match(/HARD\s*CUT\s*[—–\-:：]\s*([^\]*]*)/i) || [])[1] || ''
      return { reset: true, reason: `硬切 · HARD CUT — ${why.trim().slice(0, 40)}`.replace(/—\s*$/, '—').trim(), hardCutUndeclared: false }
    }
    return { reset: false, reason: '硬切但未写 `HARD CUT — 原因`', hardCutUndeclared: true }
  }
  // 没有「续接」列的老表：只认散文里的 HARD CUT 声明
  if (!row.hasLinkCol && HARD_CUT_RE.test(cont)) return { reset: true, reason: 'HARD CUT（无续接列）', hardCutUndeclared: false }
  return { reset: false, reason: '', hardCutUndeclared: false }
}

// ─────────────────────────────── 对账 ───────────────────────────────

/** 取本镜「出账」态：显式 OUT 优先，其次压缩态/IN；取「入账」态：显式 IN 优先。 */
function pickOut(entry) {
  if (entry.out) return { state: entry.out, fallback: !entry.hasOut }
  if (entry.in) return { state: entry.in, fallback: true }
  return { state: null, fallback: false }
}
function pickIn(entry) {
  if (entry.in) return { state: entry.in, fallback: false }
  if (entry.out) return { state: entry.out, fallback: true }
  return { state: null, fallback: false }
}

function diffStates(a, b) {
  const diffs = []
  if (!(isInherit(a.fields[0]) || isInherit(b.fields[0])) && a.keys[0] !== b.keys[0]) {
    diffs.push({ field: FIELD_NAMES[0], zone: true, from: a.fields[0], to: b.fields[0] })
  }
  if (a.supportKeys.length && b.supportKeys.length) {
    const as = a.supportKeys.join('；')
    const bs = b.supportKeys.join('；')
    if (as !== bs && !isInherit(as) && !isInherit(bs)) {
      diffs.push({ field: '支撑面', zone: true, from: a.support.join('；'), to: b.support.join('；') })
    }
  }
  for (let i = 1; i < 4; i++) {
    if (isInherit(a.fields[i]) || isInherit(b.fields[i])) continue
    if (a.keys[i] !== b.keys[i]) {
      diffs.push({ field: FIELD_NAMES[i], zone: false, from: a.fields[i], to: b.fields[i] })
    }
  }
  return diffs
}

function compareOne(name, prevEntry, nextEntry) {
  const a = prevEntry ? pickOut(prevEntry) : { state: null }
  const b = nextEntry ? pickIn(nextEntry) : { state: null }
  if (!a.state || !b.state) {
    const reason = !prevEntry ? '上一镜没有该角色状态' : !nextEntry ? '本镜没有该角色状态' : '状态为空'
    return { name, status: 'missing', reason, changes: [], prev: a.state ? a.state.raw : '', next: b.state ? b.state.raw : '' }
  }
  const changes = diffStates(a.state, b.state)
  const zone = changes.filter((c) => c.zone)
  const other = changes.filter((c) => !c.zone)
  const status = zone.length ? 'zone-change' : other.length ? 'field-change' : 'match'
  return {
    name,
    status,
    changes,
    prev: a.state.raw,
    next: b.state.raw,
    prevFields: a.state.fields,
    nextFields: b.state.fields,
    prevFallback: a.fallback,
    nextFallback: b.fallback,
  }
}

function stateBuckets(states) {
  const named = new Map()
  const unnamed = []
  for (const st of states) {
    if (!st.name) unnamed.push(st)
    else named.set(normText(st.name), st)
  }
  return { named, unnamed }
}

function analyzePair(prev, next, reset, sceneNames) {
  const A = stateBuckets(prev.states)
  const B = stateBuckets(next.states)
  const characters = []
  for (const [key, a] of A.named) characters.push(compareOne(a.name, a, B.named.get(key)))
  for (const [key, b] of B.named) if (!A.named.has(key)) characters.push(compareOne(b.name, null, b))
  const nUnnamed = Math.max(A.unnamed.length, B.unnamed.length)
  for (let i = 0; i < nUnnamed; i++) {
    characters.push(compareOne(`(未具名#${i + 1})`, A.unnamed[i] || null, B.unnamed[i] || null))
  }

  let classification
  if (reset.reset) classification = 'reset'
  else if (characters.some((c) => c.status === 'zone-change')) classification = 'zone-change'
  else if (characters.some((c) => c.status === 'field-change')) classification = 'field-change'
  else if (characters.some((c) => c.status === 'missing') || !characters.length) classification = 'missing'
  else classification = 'match'

  const unexplained = !reset.reset && (classification === 'zone-change' || classification === 'field-change')
  const notes = []
  if (!characters.length) notes.push('两镜都没有可解析的 IN/OUT 状态')
  if (reset.hardCutUndeclared) notes.push('续接=硬切 但未写 `HARD CUT — 原因`（计划矛盾）')
  const scene = sceneNames.length === 1 ? sceneNames[0] : sceneNames.length > 1 ? sceneNames.join('/') : ''
  return {
    from: prev.shot,
    to: next.shot,
    scene,
    classification,
    explained: !unexplained,
    unexplained,
    reset: reset.reset ? { reason: reset.reason } : null,
    notes,
    hardCutUndeclared: reset.hardCutUndeclared,
    characters,
  }
}

// ─────────────────────────────── 主分析 ───────────────────────────────

/**
 * 解析一份镜头表文本并产出审计结果。
 * @param {string} text markdown / 文本节点内容
 * @param {{file?:string}} meta 报告用元信息
 */
function analyze(text, meta = {}) {
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n')
  const headers = findHeader(lines)
  if (!headers.length) {
    throw new ParseError('找不到七列镜头表表头（需含 `镜头编号` 与 `音频与对白轨` 两列，且不在同一单元格）')
  }
  const header = headers[0]
  const cells = header.cells
  const col = (kw) => cells.findIndex((h) => h.includes(kw))
  const idx = {
    shot: col('镜头编号'),
    continuity: col('连续性衔接'),
    link: col('续接'),
    anchor: col('参考锚点'),
    desc: col('镜头描述'),
  }
  if (idx.shot < 0 || idx.anchor < 0) {
    throw new ParseError('表头缺 `镜头编号` 或 `参考锚点` 列，无法做空间对账')
  }
  const hasLinkCol = idx.link >= 0
  const preamble = parseSpacePreamble(lines, header.index)
  const warnings = []
  if (preamble.scenes.length > 1) {
    warnings.push({
      shot: '(表头)',
      kind: 'scene',
      message: `表头前声明了多个场景（${preamble.scenes.join(' / ')}）；本脚本按整表相邻对账，场景边界靠 续接=起链/锚定 识别`,
    })
  }

  const shots = []
  for (let i = header.index + 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line || !line.includes('|')) continue
    const row = splitRow(line)
    if (isSeparatorRow(row)) continue
    const shot = shotIdFromText(row[idx.shot])
    if (!shot) continue
    const anchor = idx.anchor >= 0 ? row[idx.anchor] || '' : ''
    shots.push({
      shot,
      continuity: idx.continuity >= 0 ? row[idx.continuity] || '' : '',
      link: hasLinkCol ? row[idx.link] || '' : '',
      hasLinkCol,
      anchor,
      desc: idx.desc >= 0 ? row[idx.desc] || '' : '',
      ...parseAnchorCell(anchor),
    })
  }
  if (!shots.length) throw new ParseError('表头之后没有可识别的镜头行（`S01` 这类编号）')

  // 单镜自查：IN 允许变（位移），但 OUT 必须写出来；字段不足 4 也提示
  for (const s of shots) {
    if (!s.states.length) {
      warnings.push({ shot: s.shot, kind: 'no-state', message: '未解析出 IN/OUT 状态（老表或未按 §3.3 写）' })
    }
    for (const w of s.warnings) warnings.push({ shot: s.shot, kind: w.kind, message: w.message })
    for (const st of s.states) {
      const label = st.name || '(未具名)'
      if (!st.compressed && st.in && !st.out) {
        warnings.push({ shot: s.shot, kind: 'no-out', message: `${label} 只写了 IN、缺少 OUT（§3.3 要求 OUT 必须存在）` })
      }
      const named = st.out || st.in
      const filled = named ? named.fields.filter(Boolean).length : 0
      if (named && filled < 4) {
        warnings.push({ shot: s.shot, kind: 'fields', message: `${label} 只解析出 ${filled}/4 个必填项（层级/区域/朝向/道具）` })
      }
    }
  }

  const pairs = []
  for (let i = 1; i < shots.length; i++) {
    const prev = shots[i - 1]
    const next = shots[i]
    const intent = resetIntent(next)
    const pair = analyzePair(prev, next, intent, preamble.scenes)
    if (intent.hardCutUndeclared && pair.classification !== 'match') pair.notes.push('未声明 reset，按计划外变化计入')
    pairs.push(pair)
  }

  const count = (k) => pairs.filter((p) => p.classification === k).length
  const summary = {
    pairs: pairs.length,
    shots: shots.length,
    match: count('match'),
    zoneChange: count('zone-change'),
    fieldChange: count('field-change'),
    reset: count('reset'),
    missing: count('missing'),
    unexplained: pairs.filter((p) => p.unexplained).length,
    warnings: warnings.length,
    hardCutUndeclared: pairs.filter((p) => p.hardCutUndeclared).length,
  }

  return {
    file: meta.file || '',
    banner: BANNER,
    headerLine: header.index + 1,
    tableCount: headers.length,
    scene: preamble.scenes.length ? preamble.scenes.join(' / ') : '',
    spaceLine: preamble.lines[preamble.lines.length - 1] || '',
    spaceLines: preamble.lines,
    shots: shots.map((s) => ({
      shot: s.shot,
      link: s.link,
      continuity: s.continuity,
      anchorHasLabel: s.found,
      states: s.states.map((st) => ({
        name: st.name,
        compressed: st.compressed,
        in: st.in ? { raw: st.in.raw, fields: st.in.fields } : null,
        out: st.out ? { raw: st.out.raw, fields: st.out.fields } : null,
      })),
    })),
    pairs,
    warnings,
    summary,
  }
}

class ParseError extends Error {}

// ─────────────────────────────── 输出 ───────────────────────────────

const EMOJI = { match: '✅', reset: '⚠️', missing: '⚠️', 'zone-change': '❌', 'field-change': '❌' }

function pairDetail(pair) {
  const parts = []
  if (pair.reset) parts.push(`续接声明 reset（${pair.reset.reason}）`)
  const chars = pair.characters.map((c) => {
    if (c.status === 'missing') return `${c.name}: ${c.reason}`
    if (c.status === 'match') return `${c.name}: 4 项一致`
    const body = c.changes
      .map((ch) => `${ch.field}「${ch.from || '—'}」→「${ch.to || '—'}」`)
      .join('；')
    return `${c.name}: ${body}`
  })
  if (chars.length) parts.push(chars.join(' · '))
  else parts.push('没有可对账的角色状态')
  if (pair.notes.length) parts.push(`注：${pair.notes.join('；')}`)
  return parts.join(' · ')
}

function renderReport(result) {
  const out = []
  out.push(`空间状态链审计（${BANNER}）`)
  const where = result.file || '(stdin)'
  out.push(`文件：${where}`)
  out.push(
    `表头行 ${result.headerLine} · 镜头 ${result.summary.shots} · ` +
      `场景 ${result.scene || '(未声明)'} · 状态对 ${result.summary.pairs}`,
  )
  if (result.tableCount > 1) out.push(`⚠️ 文件里有 ${result.tableCount} 处疑似镜头表表头，只审计第一处（行 ${result.headerLine}）`)
  if (result.spaceLine) {
    const extra = result.spaceLines.length > 1 ? `（表头前共 ${result.spaceLines.length} 行 space 词典，取最近一行）` : ''
    out.push(`space 词典：${result.spaceLine}${extra}`)
  }
  out.push('')

  out.push(`跨镜对账（${result.summary.pairs} 对）`)
  if (!result.pairs.length) out.push('  （只有一镜，没有相邻对）')
  for (const p of result.pairs) {
    const cls = p.classification
    out.push(`  ${p.from} → ${p.to}  ${EMOJI[cls] || '❌'} ${cls.padEnd(12)} ${pairDetail(p)}`.trimEnd())
  }
  out.push('')

  out.push(`单镜自查（${result.warnings.length} 条提示）`)
  if (!result.warnings.length) out.push('  （无）')
  for (const w of result.warnings) out.push(`  ⚠️ ${w.shot}  ${w.message}`)
  out.push('')

  const s = result.summary
  out.push(
    `汇总：对=${s.pairs} · match=${s.match} · zone-change=${s.zoneChange} · field-change=${s.fieldChange} · ` +
      `reset=${s.reset} · missing=${s.missing} · 未解释=${s.unexplained}`,
  )
  if (s.unexplained) out.push(`结论：❌ 有 ${s.unexplained} 处未解释的空间跳变（改表 / 补 HARD CUT 原因 / 重批 shotTable 后再渲）→ exit 1`)
  else out.push('结论：✅ 没有未解释的 zone/field 变化（reset 属已声明重置）→ exit 0')
  if (s.missing) out.push(`提示：${s.missing} 对缺状态（老表 / 角色缺席），按「证据缺失」处理，不计未解释、也不当 pass。`)
  return out.join('\n')
}

// ─────────────────────────────── 自检 ───────────────────────────────

const HEADER = '| 镜头编号 & 时长 | 连续性衔接 | 续接 | 参考锚点（空间+身份） | Hook 类型 | 镜头描述（每秒指令） | 音频与对白轨 |'
const DIVIDER = '|---|---|---|---|---|---|---|'

function fixtureRows(rows) {
  return [
    'space: 场景=stairwell | 区=L0（楼面）/ L1（第 3 级台阶）/ L2（平台） | 地标=handrail-L / door-frame | 轴=从 L0 朝 L2',
    '',
    HEADER,
    DIVIDER,
    ...rows,
  ].join('\n')
}

function selftest() {
  const failures = []
  const checks = []

  const assert = (cond, label, detail) => {
    checks.push(label)
    if (!cond) failures.push({ label, detail })
  }

  // ① 好对 + zone 跳变 + 已声明 reset
  const main = fixtureRows([
    '| S01 / 3s | 开场 | 起链 | 固定地标：door-frame（右侧）… 人物位置：Mia IN/OUT（L0 地面，画面中景，面朝镜头，双手空） | setup | 剧本依据: B01 | 模式: silent |',
    '| S02 / 3s | 接 S01 继续上行 | 接 S01 | 固定地标：door-frame（右侧）… 人物位置：Mia IN（L0 地面，画面中景，面朝镜头，双手空）→ OUT（L1 第 3 级，支撑面=第 3 级，画面中央 1/3，面朝 door-frame，右手持筐） | setup | 剧本依据: B02 | 模式: silent |',
    '| S03 / 4s | 承接 S02 的动势 | 接 S02 | 固定地标：handrail-L（左缘）… 人物位置：Mia IN（L2 平台，支撑面=平台，画面中央 1/3，面朝 door-frame，右手持筐）→ OUT（L2 平台，支撑面=平台，画面左 1/3，面朝 door-frame，右手持筐） | tender | 剧本依据: B03 | 模式: silent |',
    '| S04 / 4s | **HARD CUT — 时间跳 2h，她已下到楼面** | 硬切 | 固定地标：door-frame（右侧 1/3）… 人物位置：Mia IN/OUT（L0 地面，支撑面=楼面，画面中景，面朝镜头，双手空） | reveal | 剧本依据: B04 | 模式: dialogue |',
  ])
  const r1 = analyze(main, { file: 'selftest:main' })
  const got1 = r1.pairs.map((p) => p.classification)
  assert(JSON.stringify(got1) === JSON.stringify(['match', 'zone-change', 'reset']), '① 主 fixture 分类 = [match, zone-change, reset]', { got: got1 })
  assert(r1.summary.unexplained === 1, '① 未解释恰为 1 处（reset 不计）', r1.summary)
  assert(r1.scene === 'stairwell', '① space 词典场景 = stairwell', r1.scene)
  assert(r1.pairs[1].characters[0]?.changes.some((c) => c.field === '层级/支撑面'), '① zone 跳变记在「层级/支撑面」字段上', r1.pairs[1].characters[0]?.changes)
  assert(r1.pairs[2].reset?.reason.includes('HARD CUT'), '① reset 原因带 HARD CUT', r1.pairs[2].reset)
  assert(r1.shots[0].states[0]?.name === 'Mia', '① 角色名解析出 Mia', r1.shots[0].states[0]?.name)

  // ② 容错：｜ 分隔多角色、全角/半角括号混用、-> 箭头、`第 3 级` ≈ `第3级`
  const tol = fixtureRows([
    '| S01 / 2s | 开场 | 起链 | 固定地标：island（中）… 人物位置：Mia IN/OUT（L0 地面，画面中景，面朝镜头，双手空）｜李雷 IN/OUT（L0 地面，画面右 1/3，面朝相机，空手） | setup | 剧本依据: B01 | 模式: silent |',
    '| S02 / 2s | 上行 | 接 S01 | 固定地标：island（中）… 人物位置：Mia IN(L1 第 3 级，支撑面=第3级，画面中央 1/3，面朝 door-frame，右手持筐)-> OUT(L1 第3级，画面中央 1/3，面朝 door-frame，右手持筐)｜李雷 IN/OUT(L0 地面，画面右 1/3，面朝相机，空手) | setup | 剧本依据: B02 | 模式: silent |',
    '| S03 / 2s | 继续 | 接 S02 | 固定地标：island（中）… 人物位置：Mia IN（L1 第3级，画面中央 1/3，面朝 door-frame，右手持筐）｜李雷 IN/OUT（L0 地面，画面右 1/3，面朝相机，空手） | setup | 剧本依据: B03 | 模式: silent |',
  ])
  const r2 = analyze(tol, { file: 'selftest:tolerance' })
  const got2 = r2.pairs.map((p) => p.classification)
  assert(JSON.stringify(got2) === JSON.stringify(['zone-change', 'match']), '② 容错 fixture 分类 = [zone-change, match]', { got: got2 })
  assert(r2.shots[1].states.length === 2, '② ｜ 分隔解析出两个角色', r2.shots[1].states.map((s) => s.name))
  assert(r2.pairs[0].characters.find((c) => c.name === '李雷')?.status === 'match', '② 未位移角色仍判 match', r2.pairs[0].characters)
  assert(r2.pairs[1].characters.every((c) => c.status === 'match'), '② `第 3 级` ≈ `第3级` 归一化后一致', r2.pairs[1].characters)

  // ③ 单镜自查：缺 OUT → 警告；不抬退出码
  const warn = fixtureRows([
    '| S01 / 2s | 开场 | 起链 | 固定地标：door（右）… 人物位置：Mia IN（L0 地面，画面中景，面朝镜头） | setup | 剧本依据: B01 | 模式: silent |',
  ])
  const r3 = analyze(warn, { file: 'selftest:warn' })
  assert(r3.summary.pairs === 0, '③ 单镜无对账 pair', r3.summary.pairs)
  assert(r3.warnings.some((w) => w.kind === 'no-out'), '③ 缺 OUT 产出 no-out 警告', r3.warnings)
  assert(r3.warnings.some((w) => w.kind === 'fields'), '③ 字段不足产出 fields 警告', r3.warnings)

  // ④ JSON 形状：{pairs, summary}
  const j = JSON.parse(JSON.stringify({ pairs: r1.pairs, summary: r1.summary }))
  assert(Array.isArray(j.pairs) && typeof j.summary === 'object' && 'unexplained' in j.summary, '④ JSON 形状 {pairs:[], summary:{}}', Object.keys(j.summary))

  // ⑤ 坏表 → ParseError（对应退出码 2）
  let threw = false
  try {
    analyze('# 没有镜头表\n\n| a | b |\n|---|---|\n| 1 | 2 |\n')
  } catch (e) {
    threw = e instanceof ParseError
  }
  assert(threw, '⑤ 无表头 → ParseError（exit 2）', threw)

  if (failures.length) {
    console.error(`❌ selftest 失败 ${failures.length}/${checks.length}`)
    for (const f of failures) console.error(`  - ${f.label}\n    ${JSON.stringify(f.detail)}`)
    return 1
  }
  console.log(`✅ selftest 通过（${checks.length} 项断言）`)
  console.log('① 3 对 = match / zone-change / reset；② ｜·半角括号·->·空格归一化；③ 缺 OUT 只警告；④ JSON 形状；⑤ 坏表 exit 2')
  return 0
}

// ─────────────────────────────── CLI ───────────────────────────────

const USAGE = `用法：
  node scripts/spatial-ledger.mjs <镜头表.md|-> [--json]
  node scripts/spatial-ledger.mjs --selftest
  node scripts/spatial-ledger.mjs --help

说明：
  审计镜头表「参考锚点 → 人物位置」里声明的 IN → OUT 空间状态链（§3.3）。
  只读文字计划，${BANNER}。

退出码：
  0  没有未解释的 zone-change / field-change（reset 属已声明重置）
  1  有未解释的空间跳变
  2  解析失败（找不到镜头表 / 读不到文件）

选项：
  --json      输出 {pairs:[...], summary:{...}} 机器可读结果
  --selftest  跑内置 fixture 与断言
  --help      显示本帮助`

function main(argv) {
  const args = argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE)
    return 0
  }
  if (args.includes('--selftest')) return selftest()

  const json = args.includes('--json')
  const known = new Set(['--json'])
  const positional = args.filter((a) => a === '-' || (!a.startsWith('--') && !a.startsWith('-')))
  const unknown = args.filter((a) => a.startsWith('--') && !known.has(a))
  if (unknown.length) {
    console.error(`未知选项：${unknown.join(' ')}\n\n${USAGE}`)
    return 2
  }
  if (!positional.length) {
    console.error(`缺少镜头表路径（或用 - 读 stdin）\n\n${USAGE}`)
    return 2
  }
  const target = positional[0]
  let text
  try {
    text = target === '-' ? readFileSync(0, 'utf8') : readFileSync(target, 'utf8')
  } catch (e) {
    console.error(`❌ 读不到文件：${target}（${e.message}）`)
    return 2
  }

  let result
  try {
    result = analyze(text, { file: target === '-' ? '(stdin)' : target })
  } catch (e) {
    if (e instanceof ParseError) {
      console.error(`❌ 解析失败：${e.message}`)
      return 2
    }
    throw e
  }

  if (json) console.log(JSON.stringify({ pairs: result.pairs, summary: result.summary, file: result.file, scene: result.scene, spaceLine: result.spaceLine, spaceLines: result.spaceLines, shots: result.shots, warnings: result.warnings }, null, 2))
  else console.log(renderReport(result))
  return result.summary.unexplained > 0 ? 1 : 0
}

process.exitCode = main(process.argv)
