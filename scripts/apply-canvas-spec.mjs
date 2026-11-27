/**
 * scripts/apply-canvas-spec.mjs —— 按 skill 的 canvas.json **执行**画布投影（通用，不硬编码任何项目）
 *
 * 这不是"一次性投影机制"，而是**执行器的参考实现**：真实运行时由 skill 流程里的 AI
 * 在每一步调 canvas_put；这个脚本把"读 canvas.json → 按 units 生成节点 → 分批写入"
 * 做成可复用的工具，用来验证规格、或批量补写。
 *
 * 用法：node scripts/apply-canvas-spec.mjs --skill novel-outline --json <outline.json> [--session <sid>]
 *       node scripts/apply-canvas-spec.mjs --all --dir <含所有产物的目录> [--session <sid>]
 *
 * 支持的 spec 语法：
 *   units[].each        迭代路径（episodes / episodes[].scenes / characters）
 *   units[].title       {{field}} 插值，支持 {{i}}/{{epi}}/{{si}}/{{sceneSeq}} 与 {{ep|pad2}}
 *   units[].render      content 模板（同上插值）
 *   units[].source      {path, fields} —— 数据坐标，path 也支持插值
 *   units[].data        复合节点的载荷（stage / character）
 *   units[].globs       报告节点的 HTML 查找（按顺序试）
 */
import fs from 'node:fs'
import { join, basename } from 'node:path'
import crypto from 'node:crypto'

const argv = process.argv.slice(2)
const getArg = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null)
const SKILL = getArg('--skill')
const ALL = argv.includes('--all')
const JSON_PATH = getArg('--json')
const DIR = getArg('--dir')
const SESSION = getArg('--session')
const DRY = argv.includes('--dry')
const ROOT = process.cwd()

const need = (v, msg) => { if (!v) { console.error(msg); process.exit(1) } }
need(SESSION, '需要 --session <sid>')

// ---------- 模板 ----------
const pad2 = (v) => String(v).padStart(2, '0')
const FILTERS = { pad2 }
function renderTpl(tpl, ctx) {
  return String(tpl).replace(/\{\{(.+?)\}\}/g, (m, expr) => {
    const [head, filter] = expr.split('|').map((x) => x.trim())
    const segs = head.split('.')
    let v = ctx
    for (const s of segs) {
      if (v === null || v === undefined) break
      // 支持 {{_anchors}} 这类「由父级现算的派生字段」
      v = v[s]
    }
    if (v === null || v === undefined) return ''
    if (typeof v === 'object') return v
    return filter && FILTERS[filter] ? FILTERS[filter](v) : String(v)
  })
}
/** 插值：纯字符串结果 + 对象原样（用于 data 里的数组/对象字段）。 */
function renderVal(tpl, ctx) {
  if (typeof tpl !== 'string') return tpl
  const m = tpl.match(/^\{\{(.+?)\}\}$/)
  if (m) {
    const [head] = m[1].split('|').map((x) => x.trim())
    const segs = head.split('.')
    let v = ctx
    for (const s of segs) { if (v === null || v === undefined) break; v = v[s] }
    if (v !== null && v !== undefined && typeof v === 'object') return v
  }
  return renderTpl(tpl, ctx)
}

// ---------- 迭代路径 ----------
function collect(root, each) {
  const parts = String(each).split('[]').map((x) => x.replace(/^\./, '')).filter(Boolean)
  let cur = [{ val: root, ctx: {} }]
  for (const p of parts) {
    const next = []
    for (const { val, ctx } of cur) {
      const arr = val?.[p]
      if (!Array.isArray(arr)) continue
      arr.forEach((item, i) => next.push({ val: item, ctx: { ...ctx, i, [`${p}i`]: i, array: p } }))
    }
    cur = next
  }
  return cur
}

// ---------- 派生字段（由父级现算） ----------
function deriveCtx(item, ctx, datasetName, root) {
  const c = { ...ctx, ...item }
  if (Array.isArray(item?.anchors)) {
    c._anchors = item.anchors.map((a, k) => `${k + 1}. ${a.name}：${a.desc}`).join('\n')
  }
  if (Array.isArray(item?.lighting)) {
    c._lighting = item.lighting.map((l) => `- ${l.state}：${l.prompt}`).join('\n')
  }
  if (Array.isArray(item?.states)) {
    c._states = item.states.map((s) => `- ${s.state}：${s.prompt}`).join('\n')
  }
  if (Array.isArray(item?.flow)) {
    c._flowLines = item.flow.map((b) => (b.line
      ? `【${b.speaker || '?'}】「${b.line}」${b.delivery ? `（${b.delivery}）` : ''}`
      : `（动作）${b.action || ''}`)).join('\n')
  }
  if (Array.isArray(item?.cast)) c._castNames = item.cast.map((x) => x.name || x).join('、')
  if (Array.isArray(item?.props)) c._propNames = item.props.join('、')
  if (Array.isArray(item?.cuts)) {
    c._cutLines = item.cuts.map((cu, k) => `${k + 1}. f${k + 1}｜${cu.size || ''} / ${cu.camera || ''} / ${cu.seconds || '?'}s｜${cu.frame || ''}`).join('\n')
  }
  // staging：从 locations 按 sceneId 取 items
  if (datasetName === 'staging' && item?.sceneId) {
    const loc = (root.locations || []).find((l) => l.sceneId === item.sceneId)
    c._locationItems = (loc?.items || []).map((it) => ({ name: it.name, plan: it.plan, on: it.on }))
    c.sceneSeq = ctx.sceneSeq
  }
  return c
}

// ---------- 找报告 HTML ----------
function findReport(dir, globs) {
  for (const g of globs || []) {
    const abs = g.includes('/') ? join(dir, g) : join(dir, g)
    if (fs.existsSync(abs)) return abs
    // 简单通配：*xxx*
    if (g.includes('*')) {
      const re = new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
      const hit = fs.readdirSync(dir).find((f) => re.test(f))
      if (hit) return join(dir, hit)
    }
  }
  return null
}

// ---------- 主流程 ----------
function buildFor(skillName, jsonPath) {
  const specPath = join(ROOT, 'skills', skillName, 'canvas.json')
  if (!fs.existsSync(specPath)) return { nodes: [], groups: [] }
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'))
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
  const dir = join(jsonPath, '..')
  const nodes = []
  let sceneSeq = 0

  for (const u of spec.units || []) {
    if (u.kind === 'report') {
      const html = findReport(dir, u.globs)
      if (!html) continue
      nodes.push({
        kind: 'report', title: u.title, group: u.group,
        html: html.replace(ROOT + '/', ''),
        height: u.height || 900,
        meta: { skill: skillName, dataset: spec.dataset },
      })
      continue
    }
    const items = u.each ? collect(data, u.each) : [{ val: data, ctx: {} }]
    for (const { val, ctx } of items) {
      if (Array.isArray(val)) continue
      if (u.each && /scenes$/.test(u.each)) sceneSeq += 1
      const c = deriveCtx(val, { ...ctx, sceneSeq: u.each && /scenes$/.test(u.each) ? sceneSeq : undefined }, spec.dataset, data)
      // 标题/内容里用到的 {{epi}}/{{si}} 由 collect 的 ctx 提供
      c.epi = ctx.episodesi ?? ctx.i
      c.si = ctx.scenesi ?? ctx.i
      const node = {
        kind: u.kind,
        title: renderTpl(u.title, c),
        group: u.group,
        meta: { skill: skillName, dataset: spec.dataset },
      }
      if (u.render) node.content = renderTpl(u.render, c)
      if (u.source) {
        const fields = (u.source.fields || []).map((f) => f)
        node.source = {
          dataset: spec.dataset,
          path: renderTpl(u.source.path, c),
          fields,
        }
        if (u.source.fields?.length && u.source.fields.every((f) => !f.includes('.'))) {
          node.values = Object.fromEntries(u.source.fields.map((f) => [f, val?.[f]]))
        }
        node.editable = fields
      }
      if (u.data) {
        const d = {}
        for (const [k, v] of Object.entries(u.data)) {
          const rv = renderVal(v, c)
          if (rv !== '' && rv !== undefined && rv !== null) d[k] = rv
        }
        node.data = d
      }
      nodes.push(node)
    }
  }
  const groups = [...new Set(nodes.map((n) => n.group))]
  return { nodes, groups }
}

const targets = []
if (ALL) {
  need(DIR, '--all 需要 --dir <产物目录>')
  for (const name of fs.readdirSync(join(ROOT, 'skills'))) {
    const spec = join(ROOT, 'skills', name, 'canvas.json')
    if (!fs.existsSync(spec)) continue
    const ds = JSON.parse(fs.readFileSync(spec, 'utf8')).dataset
    // 排除 seed-*.json（skill 的骨架文件，场景/角色往往是空的）
    const f = fs.readdirSync(DIR)
      .filter((x) => x.endsWith('.json') && !x.startsWith('seed-')) 
      .find((x) => x.includes(ds))
    if (f) targets.push({ skill: name, json: join(DIR, f) })
    else console.log(`  · 跳过 ${name}（${DIR} 里没有 ${ds} 的 JSON）`)
  }
} else {
  need(SKILL && JSON_PATH, '需要 --skill 与 --json，或用 --all --dir')
  targets.push({ skill: SKILL, json: JSON_PATH })
}

let all = []
for (const t of targets) {
  const { nodes, groups } = buildFor(t.skill, t.json)
  console.log(`${t.skill}: ${nodes.length} 个节点（${groups.join(' / ')}）`)
  all = all.concat(nodes)
}
console.log(`合计 ${all.length} 个节点`)

if (DRY) {
  fs.writeFileSync('/tmp/spec-nodes.json', JSON.stringify(all, null, 2))
  console.log('dry-run：/tmp/spec-nodes.json')
  process.exit(0)
}

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')
const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ROOT, sessionIds: [SESSION] }), list: () => [{ id: 'w', path: ROOT, sessionIds: [SESSION] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const exec = { agent: { id: SESSION, session: { id: SESSION, meta: { cwd: ROOT } } } }

// 登记数据集（source.dataset 指向的 JSON）
const P = join(ROOT, 'canvas', SESSION, 'project.json')
fs.mkdirSync(join(ROOT, 'canvas', SESSION), { recursive: true })
if (!fs.existsSync(P)) fs.writeFileSync(P, JSON.stringify({ schemaVersion: 1, sessionId: SESSION, settings: {}, approvals: {}, askLedger: [], nodes: [], datasets: {} }, null, 2))
const proj = JSON.parse(fs.readFileSync(P, 'utf8'))
proj.datasets = proj.datasets || {}
for (const t of targets) {
  const spec = JSON.parse(fs.readFileSync(join(ROOT, 'skills', t.skill, 'canvas.json'), 'utf8'))
  const rel = t.json.replace(ROOT + '/', '')
  const txt = fs.readFileSync(t.json, 'utf8')
  proj.datasets[spec.dataset] = { jsonPath: rel, rev: 0, sha256: 'sha256:' + crypto.createHash('sha256').update(txt).digest('hex').slice(0, 16) }
}
fs.writeFileSync(P, JSON.stringify(proj, null, 2))

let ok = 0
const bad = []
for (let i = 0; i < all.length; i += 20) {
  const batch = all.slice(i, i + 20)
  const r = await T.canvas_put.execute({ sessionId: SESSION, workspaceId: 'w', exportFiles: false, nodes: batch }, exec)
  for (const x of r.nodes || []) { if (x.error) bad.push(`${x.title}: ${x.error}`); else ok += 1 }
}
const groups = [...new Set(all.map((n) => n.group))]
await T.canvas_set_state.execute({ sessionId: SESSION, workspaceId: 'w', groupOrder: groups }, exec)
console.log(`写入 ${ok} 个${bad.length ? `，失败 ${bad.length}` : ''}`)
for (const b of bad.slice(0, 8)) console.log('  ✗', b)
