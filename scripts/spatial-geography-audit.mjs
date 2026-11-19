#!/usr/bin/env node
/**
 * scripts/spatial-geography-audit.mjs — P0 地理卡审计（辅助证据，不替代人工）
 *
 * 读画布 project.json（或两个 markdown 文件），检查：
 *  1. 每镜是否声明 可见墙/画外墙/屏幕左/屏幕右/绑定；
 *  2. `固定地标` 是否在空间地理卡的地标清单里；
 *  3. 该地标是否在“本镜绑定的场景卡”的可见清单里；
 *  4. 同场是否只用了 1 张卡（多卡同场 → 警示）；
 *  5. 相邻镜墙位互换是否声明 `HARD CUT — 视角重置`。
 *
 * 用法：
 *   node scripts/spatial-geography-audit.mjs --project canvas/<sid>/project.json [--json]
 *   node scripts/spatial-geography-audit.mjs --table shot-table.md --card geography.md
 *   node scripts/spatial-geography-audit.mjs --selftest
 *
 * 退出码：0=无问题；1=有问题；2=解析失败。
 */
import { readFileSync } from 'node:fs'

const P0_FIELDS = ['可见墙', '画外墙', '屏幕左', '屏幕右', '绑定']

function splitRows(line) {
  let s = String(line || '').trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) s = s.slice(0, -1)
  return s.split('|').map((c) => c.trim())
}

function parseCard(text) {
  const landmarks = new Map()
  const cards = new Map()
  let axis = ''
  for (const line of String(text || '').split('\n')) {
    const lm = line.match(/^-\s*`([^`]+)`\s*(?:→|->)\s*([A-Za-z-]+)/)
    if (lm) landmarks.set(lm[1].trim(), lm[2].trim())
    const cm = line.match(/^-\s*`([0-9a-f]{6,})`\s*=\s*([^（(]+)[（(]可见[：:]\s*([^；;）)]*)/i)
    if (cm) {
      const visible = new Set(String(cm[3]).split(/[、,，]/).map((s) => s.trim()).filter(Boolean))
      const inv = line.match(/不可见[：:]\s*([^）)]*)/)
      const invisible = new Set(inv ? String(inv[1]).split(/[、,，]/).map((s) => s.trim()).filter(Boolean) : [])
      cards.set(cm[1], { label: cm[2].trim(), visible, invisible })
    }
    const am = line.match(/轴线[：:]\s*(.+)/)
    if (am) axis = am[1].trim()
  }
  return { landmarks, cards, axis }
}

function parseTable(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n')
  const headerIdx = lines.findIndex((l) => l.includes('|') && /镜头编号/.test(l) && /音频与对白轨/.test(l))
  if (headerIdx < 0) throw new Error('找不到七列镜头表头（需含 镜头编号 + 音频与对白轨）')
  const headers = splitRows(lines[headerIdx])
  const col = (kw) => headers.findIndex((h) => h.includes(kw))
  const idx = { shot: col('镜头编号'), ref: col('参考锚点'), desc: col('镜头描述'), cont: col('连续性衔接') }
  if (idx.shot < 0 || idx.ref < 0) throw new Error('镜头表缺少 镜头编号 / 参考锚点 列')
  const shots = []
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line.includes('|')) continue
    const cells = splitRows(line)
    if (!cells.some((c) => c && !/^:?-{2,}:?$/.test(c))) continue
    const sm = String(cells[idx.shot] || '').match(/(?:^|[^A-Za-z0-9])S(\d{1,3})([A-Za-z])?/i)
    if (!sm) continue
    const shotId = 'S' + sm[1].padStart(2, '0') + (sm[2] ? sm[2].toUpperCase() : '')
    const ref = cells[idx.ref] || ''
    const fields = {}
    for (const part of ref.split(/[；;]/).map((s) => s.trim()).filter(Boolean)) {
      const m = part.match(/^([^：:]+)[：:]\s*([\s\S]*)$/)
      if (m) fields[m[1].trim()] = m[2].trim()
    }
    const fixedRaw = fields['固定地标'] || ''
    // 只按**括号外**的 、/，/ 分隔；地标名后的（画面位置，含逗号）不能被切开。
    const parts = []
    let buf = '', depth = 0
    for (const ch of fixedRaw) {
      if (ch === '（' || ch === '(') depth++
      else if (ch === '）' || ch === ')') depth = Math.max(0, depth - 1)
      if (depth === 0 && /[、,，]/.test(ch)) { if (buf.trim()) parts.push(buf.trim()); buf = '' }
      else buf += ch
    }
    if (buf.trim()) parts.push(buf.trim())
    const fixed = parts.map((s) => s.replace(/[（(].*$/, '').replace(/^`|`$/g, '').trim()).filter(Boolean)
    const bindRaw = fields['绑定'] || ''
    const sceneIds = [...bindRaw.matchAll(/scene:([0-9a-f-]{6,})/gi)].map((m) => m[1])
    shots.push({
      shotId, fields, fixed, sceneIds,
      visible: new Set((fields['可见墙'] || '').match(/[NSEW](?=[（(、,，;；\s]|$)/g) || []),
      behind: new Set((fields['画外墙'] || '').match(/[NSEW](?=[（(、,，;；\s]|$)/g) || []),
      continuity: cells[idx.cont] || '',
    })
  }
  return { shots, headers }
}

function cardFor(card, sceneId) {
  const key = [...card.cards.keys()].find((k) => sceneId.startsWith(k))
  return key ? card.cards.get(key) : null
}

function audit(card, table) {
  const issues = []
  const warn = (m) => issues.push({ level: 'fail', message: m })
  const note = (m) => issues.push({ level: 'warn', message: m })
  if (!card.axis) note('地理卡缺少 `轴线` 声明')
  const usedCards = new Set()
  for (const s of table.shots) {
    for (const f of P0_FIELDS) if (!s.fields[f]) warn(`${s.shotId} 缺少 P0 字段 \`${f}\``)
    if (!s.sceneIds.length) warn(`${s.shotId} 的 \`绑定\` 没有 scene:<id>`)
    if (s.sceneIds.length > 1) warn(`${s.shotId} 绑定了多张场景卡：${s.sceneIds.join(', ')}`)
    for (const id of s.sceneIds) usedCards.add(id)
    for (const lm of s.fixed) {
      if (!card.landmarks.has(lm)) {
        warn(`${s.shotId} 固定地标 \`${lm}\` 不在空间地理卡地标清单里`)
        continue
      }
      const sceneId = s.sceneIds[0]
      if (!sceneId) continue
      const inv = cardFor(card, sceneId)
      if (!inv) {
        note(`${s.shotId} 绑定的场景卡 ${sceneId.slice(0, 8)} 未在地理卡 \`卡片清单\` 登记`)
        continue
      }
      if (inv.invisible.has(lm)) warn(`${s.shotId} 固定地标 \`${lm}\` 被场景卡 ${sceneId.slice(0, 8)} 标记为不可见`)
      else if (!inv.visible.has(lm)) warn(`${s.shotId} 固定地标 \`${lm}\` 不在场景卡 ${sceneId.slice(0, 8)} 的可见清单（画面可能没有它）`)
    }
  }
  if (usedCards.size > 1) note(`同场使用了 ${usedCards.size} 张场景卡（${[...usedCards].map((x) => x.slice(0, 8)).join(', ')}）；P0 要求 1 张 master 或显式登记多角度`)
  for (let i = 1; i < table.shots.length; i++) {
    const a = table.shots[i - 1], b = table.shots[i]
    const swap = [...a.visible].some((w) => b.behind.has(w)) || [...a.behind].some((w) => b.visible.has(w))
    if (swap && !/HARD CUT\s*[—-]\s*视角重置/i.test(a.continuity + ' ' + b.continuity)) {
      warn(`${a.shotId}→${b.shotId} 墙位互换（可见/画外对调），但未写 \`HARD CUT — 视角重置\``)
    }
  }
  return { issues, usedCards: [...usedCards], shots: table.shots.map((s) => s.shotId) }
}

function renderReport(result) {
  const fails = result.issues.filter((i) => i.level === 'fail')
  const warns = result.issues.filter((i) => i.level === 'warn')
  const lines = [`P0 地理审计：${result.shots.length} 镜 · ${result.usedCards.length} 张场景卡`]
  if (!result.issues.length) lines.push('✅ 无问题')
  for (const i of fails) lines.push(`❌ ${i.message}`)
  for (const i of warns) lines.push(`⚠️ ${i.message}`)
  lines.push(`结论：${fails.length ? '不通过' : '通过'}（fail ${fails.length} / warn ${warns.length}）`)
  return lines.join('\n')
}

function loadFromProject(path) {
  const p = JSON.parse(readFileSync(path, 'utf8'))
  const nodes = p.nodes || []
  const table = nodes.find((n) => n.kind === 'table' && /镜头表/.test(String(n.title || '')) && String(n.content || '').includes('音频与对白轨'))
  const card = nodes.find((n) => n.kind === 'text' && /空间地理卡/.test(String(n.title || '')))
  if (!table) throw new Error('project 里找不到七列镜头表节点')
  if (!card) throw new Error('project 里找不到「空间地理卡」节点')
  return { tableText: table.content, cardText: card.content }
}

function selftest() {
  const card = `# 卡
- 轴线：N-S
- \`stair-edge\` → W
- \`stone-window\` → N
- \`00d962cd\` = master（可见：stair-edge、stone-window、bamboo；不可见：short-wall）`
  const good = `| 镜头编号 & 时长 | 连续性衔接 | 续接 | 参考锚点（空间+身份） | Hook 类型 | 镜头描述（每秒指令） | 音频与对白轨 |
|---|---|---|---|---|---|---|
| S01 / 5s | 起链 | 起链 | 固定地标：stair-edge、stone-window；可见墙：N、W；画外墙：S；屏幕左：W；屏幕右：E；绑定：scene:00d962cd | setup | 剧本依据: B01 | 模式: silent |`
  const bad = good.replace('S01 / 5s', 'S01 / 5s').replace('固定地标：stair-edge、stone-window', '固定地标：stair-edge、short-wall')
  const checks = []
  const push = (name, cond) => checks.push({ name, ok: !!cond })
  const r1 = audit(parseCard(card), parseTable(good))
  push('good 表通过', r1.issues.filter((i) => i.level === 'fail').length === 0)
  const r2 = audit(parseCard(card), parseTable(bad))
  push('bad 表抓到不可见 landmark', r2.issues.some((i) => /short-wall/.test(i.message)))
  const multi = good.replace('scene:00d962cd', 'scene:00d962cd').replace('S01 / 5s | 起链 | 起链', 'S01 / 5s | 起链 | 起链') // no-op
  const r3 = audit(parseCard(card), parseTable(multi + '\n| S02 / 5s | 接 S01 | 接 S01 | 固定地标：stone-window；可见墙：N；画外墙：S；屏幕左：W；屏幕右：E；绑定：scene:12a992e6 | setup | 剧本依据: B01 | 模式: silent |'))
  push('多卡同场被提示', r3.issues.some((i) => /同场使用了/.test(i.message)))
  const badText = checks.filter((c) => !c.ok)
  if (badText.length) { console.error('❌ selftest', badText); return 1 }
  console.log(`✅ selftest 通过（${checks.length} 项断言）`)
  return 0
}

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => {
  if (x.startsWith('--')) a.push([x.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true'])
  return a
}, []))
if (args.selftest) process.exit(selftest())
let tableText, cardText
try {
  if (args.project) ({ tableText, cardText } = loadFromProject(args.project))
  else if (args.table && args.card) { tableText = readFileSync(args.table, 'utf8'); cardText = readFileSync(args.card, 'utf8') }
  else throw new Error('需要 --project <project.json> 或 --table <md> --card <md>')
  const table = parseTable(tableText)
  const card = parseCard(cardText)
  const result = audit(card, table)
  if (args.json) console.log(JSON.stringify(result, null, 2))
  else console.log(renderReport(result))
  process.exit(result.issues.some((i) => i.level === 'fail') ? 1 : 0)
} catch (e) {
  console.error('❌ ' + (e?.message || String(e)))
  process.exit(2)
}
