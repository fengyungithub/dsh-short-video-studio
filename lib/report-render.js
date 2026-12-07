/**
 * lib/report-render.js —— 报告的「一种数据，两种渲染」（P2）
 *
 * 设计依据：docs/architecture-evolution-canvas-graph-2026-12.md §5.4。
 *   · skill 只产 `report` 数据（blocks），不再拼 HTML；
 *   · 画布渲染器与导出渲染器消费同一份数据；
 *   · 未知 block 类型一律降级成 `doc`，保证向前兼容。
 *
 * 本模块零依赖、纯函数：不读文件、不碰画布。
 */

export const REPORT_VERSION = 1

/** 闭集：新增类型要同时改这里与两个渲染器。 */
export const BLOCK_TYPES = ['metrics', 'table', 'timeline', 'matrix', 'gallery', 'gates', 'doc']

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

/**
 * 校验 report。
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validateReport(report) {
  const errors = []
  const warnings = []
  if (!report || typeof report !== 'object' || Array.isArray(report)) return { errors: ['report 必须是对象'], warnings }
  if (Number(report.version) !== REPORT_VERSION) errors.push(`version 必须是 ${REPORT_VERSION}`)
  if (!String(report.title || '').trim()) errors.push('缺 title')
  if (!Array.isArray(report.blocks) || !report.blocks.length) {
    errors.push('blocks 必须是非空数组')
    return { errors, warnings }
  }
  const seen = new Set()
  for (const [i, b] of report.blocks.entries()) {
    const at = `blocks[${i}]`
    if (!b || typeof b !== 'object') { errors.push(`${at} 必须是对象`); continue }
    const type = String(b.type || '')
    if (!BLOCK_TYPES.includes(type)) { warnings.push(`${at} 未知类型 ${type}，渲染时降级为 doc`); continue }
    if (String(b.title || '').trim()) {
      if (seen.has(b.title)) warnings.push(`${at} 标题重复：${b.title}`)
      seen.add(b.title)
    }
    if (type === 'metrics' && !Array.isArray(b.items)) errors.push(`${at} metrics 需要 items[]`)
    if (type === 'table') {
      if (!Array.isArray(b.columns) || !b.columns.length) errors.push(`${at} table 需要 columns[]`)
      if (!Array.isArray(b.rows)) errors.push(`${at} table 需要 rows[]`)
    }
    if (type === 'timeline' && !Array.isArray(b.marks)) errors.push(`${at} timeline 需要 marks[]`)
    if (type === 'matrix') {
      if (!Array.isArray(b.columns)) errors.push(`${at} matrix 需要 columns[]`)
      if (!Array.isArray(b.rows)) errors.push(`${at} matrix 需要 rows[]`)
    }
    if (type === 'gallery' && !Array.isArray(b.items)) errors.push(`${at} gallery 需要 items[]`)
    if (type === 'gates' && !Array.isArray(b.items)) errors.push(`${at} gates 需要 items[]`)
    if (type === 'doc' && !Array.isArray(b.paragraphs) && typeof b.text !== 'string') {
      errors.push(`${at} doc 需要 paragraphs[] 或 text`)
    }
  }
  return { errors, warnings }
}

// ---------------------------------------------------------------------------
// 画布渲染器与导出渲染器共用的「归一化 block」
// ---------------------------------------------------------------------------

/** 未知类型降级为 doc（data 原样转成可读文本）。 */
export function normalizeBlock(block) {
  const type = String(block?.type || '')
  if (BLOCK_TYPES.includes(type)) return { ...block, type }
  return {
    type: 'doc',
    title: block?.title || '未命名区块',
    paragraphs: [JSON.stringify(block?.data ?? block, null, 2)],
    downgradedFrom: type || 'unknown',
  }
}

export function normalizeReport(report) {
  return {
    version: REPORT_VERSION,
    title: String(report?.title || '报告'),
    blocks: (Array.isArray(report?.blocks) ? report.blocks : []).map(normalizeBlock),
  }
}

// ---------------------------------------------------------------------------
// 导出渲染器（自包含 HTML）
// ---------------------------------------------------------------------------

const CSS = `
:root{--paper:#eceeed;--panel:#f7f8f7;--ink:#191d21;--ink2:#5b636a;--ink3:#8c9298;--rule:#d2d5d0;--seal:#8a3324}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.7 "PingFang SC","Microsoft YaHei",system-ui,sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:40px 28px 80px}
h1{font:400 30px/1.25 "Songti SC","Source Han Serif SC",Georgia,serif;margin:0 0 6px}
.sub{color:var(--ink3);font-size:12px;margin-bottom:26px}
.sec{margin:26px 0}
.sec h2{font:400 19px/1.3 "Songti SC",Georgia,serif;border-bottom:1px solid var(--rule);padding-bottom:7px;margin:0 0 12px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.kpi{background:var(--panel);border:1px solid var(--rule);border-radius:3px;padding:10px 12px}
.kpi.accent{border-top:2px solid var(--seal)}
.kpi .l{font-size:10px;letter-spacing:.14em;color:var(--ink3);text-transform:uppercase}
.kpi .v{font:400 24px/1.2 "Songti SC",Georgia,serif;margin-top:4px}
.kpi .d{font-size:11px;color:var(--ink2);margin-top:2px}
table{width:100%;border-collapse:collapse;font-size:12.5px;background:var(--panel)}
th,td{text-align:left;padding:7px 9px;border-bottom:1px solid var(--rule);vertical-align:top}
th{font-size:10.5px;letter-spacing:.08em;color:var(--ink3);font-weight:500}
.tl{position:relative;height:96px;background:var(--panel);border:1px solid var(--rule);border-radius:3px;margin:6px 0}
.tl .track{position:absolute;left:14px;right:14px;top:50%;height:2px;background:var(--rule)}
.tl .mark{position:absolute;top:50%;transform:translate(-50%,-50%);text-align:center;font-size:10px;color:var(--ink2)}
.tl .mark i{display:block;width:9px;height:9px;border-radius:50%;background:var(--seal);margin:0 auto 4px}
.tl .mark.major i{width:13px;height:13px}
.gates{display:grid;gap:4px}
.gate{display:flex;gap:8px;align-items:baseline;background:var(--panel);border:1px solid var(--rule);border-radius:3px;padding:6px 9px;font-size:12.5px}
.gate b{font-weight:600}.gate .ok{color:#0d6b47}.gate .bad{color:#c02020}
.gate .id{font:10px/1.6 ui-monospace,monospace;color:var(--ink3);width:52px;flex:none}
.doc p{margin:0 0 .8em}
.matrix td,.matrix th{padding:4px 6px;text-align:center}
.matrix td.name,.matrix td.tier{text-align:left;white-space:nowrap}
.matrix .on{background:var(--seal);opacity:.85}
.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px}
.gallery figure{margin:0;background:var(--panel);border:1px solid var(--rule)}
.gallery img{display:block;width:100%}
.gallery figcaption{font-size:11px;padding:5px 7px;color:var(--ink2)}
.foot{margin-top:32px;color:var(--ink3);font-size:11px}
`

function renderBlock(block) {
  const b = normalizeBlock(block)
  const head = b.title ? `<div class="sec"><h2>${esc(b.title)}</h2>` : '<div class="sec">'
  const tail = '</div>'
  if (b.type === 'metrics') {
    return `${head}<div class="kpis">${(b.items || []).map((x) => `<div class="kpi${x.accent ? ' accent' : ''}">
      <div class="l">${esc(x.label)}</div><div class="v">${esc(x.value)}${x.unit ? `<small> ${esc(x.unit)}</small>` : ''}</div>${x.note ? `<div class="d">${esc(x.note)}</div>` : ''}</div>`).join('')}</div>${tail}`
  }
  if (b.type === 'table') {
    const cols = (b.columns || []).map((c) => `<th>${esc(c.label ?? c.key)}</th>`).join('')
    const rows = (b.rows || []).map((r) => `<tr>${(b.columns || []).map((c) => `<td>${esc(typeof r === 'object' ? r[c.key] : '')}</td>`).join('')}</tr>`).join('')
    return `${head}<table><thead><tr>${cols}</tr></thead><tbody>${rows}</tbody></table>${tail}`
  }
  if (b.type === 'timeline') {
    const axis = b.axis || {}
    const min = Number.isFinite(Number(axis.min)) ? Number(axis.min) : 0
    const max = Number.isFinite(Number(axis.max)) ? Number(axis.max) : 1
    const span = Math.max(1e-6, max - min)
    const marks = (b.marks || []).map((m) => {
      const p = Math.max(0, Math.min(100, ((Number(m.at) - min) / span) * 100))
      return `<span class="mark${m.weight === 'major' ? ' major' : ''}" style="left:${p}%"><i></i>${esc(m.label)}</span>`
    }).join('')
    return `${head}<div class="tl"><span class="track"></span>${marks}</div>${tail}`
  }
  if (b.type === 'gates') {
    return `${head}<div class="gates">${(b.items || []).map((g) => `<div class="gate"><span class="id">${esc(g.id)}</span>
      <span class="${g.ok ? 'ok' : 'bad'}">${g.ok ? '✓' : '✗'}</span><b>${esc(g.label)}</b>
      <span>${esc(g.detail || '')}</span></div>`).join('')}</div>${tail}`
  }
  if (b.type === 'matrix') {
    const cols = (b.columns || []).map((c) => `<th>${esc(typeof c === 'object' ? (c.label ?? c) : c)}</th>`).join('')
    const rows = (b.rows || []).map((r) => `<tr><td class="name">${esc(r.label)}</td><td class="tier">${esc(r.tier || '')}</td>
      ${(r.cells || []).map((v) => `<td class="${v ? 'on' : ''}">${v ? '' : ''}</td>`).join('')}<td>${esc(r.note || '')}</td></tr>`).join('')
    return `${head}<table class="matrix"><thead><tr><th></th><th></th>${cols}<th></th></tr></thead><tbody>${rows}</tbody></table>${tail}`
  }
  if (b.type === 'gallery') {
    return `${head}<div class="gallery">${(b.items || []).map((x) => `<figure><img src="${esc(x.src)}" alt="${esc(x.label || '')}" loading="lazy"><figcaption>${esc(x.label || '')}${x.note ? ' · ' + esc(x.note) : ''}</figcaption></figure>`).join('')}</div>${tail}`
  }
  // doc
  const paras = Array.isArray(b.paragraphs) ? b.paragraphs : [b.text || '']
  return `${head}<div class="doc">${paras.map((p) => `<p>${esc(p)}</p>`).join('')}</div>${tail}`
}

/**
 * 导出渲染器：report → 自包含 HTML。
 * @param {object} report
 * @param {{subtitle?:string, footer?:string}} opts
 */
export function renderReportHtml(report, opts = {}) {
  const r = normalizeReport(report)
  const body = r.blocks.map(renderBlock).join('\n')
  return `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(r.title)}</title><style>${CSS}</style></head>
<body><div class="wrap"><h1>${esc(r.title)}</h1>
${opts.subtitle ? `<div class="sub">${esc(opts.subtitle)}</div>` : ''}
${body}
<div class="foot">${esc(opts.footer || '由 report 数据渲染 · 同一份数据也可在画布内渲染')}</div>
</div></body></html>`
}
