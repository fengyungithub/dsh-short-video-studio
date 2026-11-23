/**
 * scripts/make-canvas-prototype.mjs —— 生成「画布卡片视图」效果原型（单文件 HTML）
 *
 * 用途：给设计评审看**真实数据**下的观感对比，不是示意图。
 *   - 读真实画布 project.json，按真实分组/节点渲染
 *   - 顶部可切换「卡片视图 / 原视图」，用来直观对比滚动长度
 *   - 卡片可点击 → 详情遮罩（今天的样子）
 *   - 媒体走相对路径引用真实文件（不拷贝，避免上百 MB 副本）
 *
 * 产物落在 e2e-out/canvas-prototype/（gitignored），不进版本控制。
 *
 * 用法：
 *   node scripts/make-canvas-prototype.mjs --session <sessionId>
 *   node scripts/make-canvas-prototype.mjs            # 自动挑一个节点多、类型齐全的画布
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..')
const OUT_DIR = join(ROOT, 'e2e-out', 'canvas-prototype')

const argv = process.argv.slice(2)
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null }

// ---- 选画布：优先显式指定，否则挑「节点多 + 类型齐全」的那个 ----
function pickSession() {
  const explicit = argOf('--session')
  if (explicit) return explicit
  const dirs = readdirSync(join(ROOT, 'canvas'))
    .filter((d) => existsSync(join(ROOT, 'canvas', d, 'project.json')))
  let best = null
  for (const d of dirs) {
    let p
    try { p = JSON.parse(readFileSync(join(ROOT, 'canvas', d, 'project.json'), 'utf8')) } catch { continue }
    const nodes = p.nodes || []
    if (nodes.length < 20) continue
    const kinds = new Set(nodes.map((n) => n.kind))
    const score = kinds.size * 1000 + nodes.length
    if (!best || score > best.score) best = { d, score }
  }
  return best?.d || null
}

const sid = pickSession()
if (!sid) { console.error('找不到合适的画布。用 --session 指定。'); process.exit(2) }

const project = JSON.parse(readFileSync(join(ROOT, 'canvas', sid, 'project.json'), 'utf8'))
const nodes = [...(project.nodes || [])].sort((a, b) => (a.order || 0) - (b.order || 0))
const settings = project.settings || {}

mkdirSync(OUT_DIR, { recursive: true })
const fromOut = relative(OUT_DIR, join(ROOT, 'canvas', sid)).split('\\').join('/')

/** 媒体相对路径（原型 HTML → 真实文件）。 */
const mediaHref = (media) => (media ? `${fromOut}/${media.split('/').pop()}` : '')

/** 粗剥 markdown，只用于卡片上的纯文本预览（详情里渲染全文由前端做）。 */
function plainPreview(text, max = 160) {
  const t = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/[#>*_`~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > max ? t.slice(0, max) + '…' : (t || '（空）')
}

/** 表格：取前 3 行 × 前 3 列做小预览。 */
function tablePreview(text) {
  const rows = String(text || '').split(/\r?\n/)
    .filter((l) => l.trim().startsWith('|'))
    .filter((l) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(l))
    .slice(0, 3)
    .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()).slice(0, 3))
  return rows
}

const KIND_ICON = { image: '🖼', video: '🎬', audio: '🎧', text: '📄', table: '📊' }
const KIND_LABEL = { image: '图片', video: '片段', audio: '音频', text: '文本', table: '表格' }

/** 组顺序：settings.groupOrder 优先，其余按首次出现。 */
const declared = (settings.groupOrder || []).filter((g) => typeof g === 'string' && g.trim())
const groupMap = new Map()
for (const g of declared) groupMap.set(g, [])
for (const n of nodes) {
  const g = n.group || 'ungrouped'
  if (!groupMap.has(g)) groupMap.set(g, [])
  groupMap.get(g).push(n)
}
const groups = [...groupMap.entries()].filter(([, list]) => list.length)

/** 给前端用的数据（媒体路径预先算好）。 */
// ---- 提示词节点：不分档位，只取一份，并与产物合并成一张卡 ----
// 真实数据里提示词节点标题 = 产物标题 + " 提示词（分档）"，内容是分档提示词库：
//   <!-- dsh-svs-prompt-bank v1 --> ## fast … ## balanced … ## quality …
// 设计意图：**提示词是镜头的属性，不是独立节点**。所以合并成一张卡，不再单列。
const PROMPT_SUFFIX = /\s*提示词（分档）\s*$/
const isPromptBank = (n) => typeof n.content === 'string' && n.content.includes('dsh-svs-prompt-bank')
  || /提示词（分档）/.test(n.title || '')

/** 从分档提示词库里取一份（优先 quality；只有一档时就是它）。 */
function singlePrompt(content) {
  const text = String(content || '')
  const parts = text.split(/^##\s+(fast|balanced|quality)\s*$/m)
  if (parts.length >= 3) {
    const sections = {}
    for (let i = 1; i < parts.length; i += 2) sections[parts[i]] = parts[i + 1].trim()
    return sections.quality || sections.balanced || sections.fast || ''
  }
  // 没有分档标记：去掉标题行与注释标记，剩什么就是什么
  return text.split(/\r?\n/).filter((l) => !/^#\s/.test(l) && !/dsh-svs-prompt-bank/.test(l)).join('\n').trim()
}

const promptByOutputTitle = new Map()
const promptNodes = nodes.filter(isPromptBank)
for (const n of promptNodes) {
  const outTitle = String(n.title || '').replace(PROMPT_SUFFIX, '')
  promptByOutputTitle.set(outTitle, singlePrompt(n.content))
}

const oneLine = (t, n = 120) => {
  const flat = String(t || '').split(/\s+/).filter(Boolean).join(' ')
  return flat.length > n ? flat.slice(0, n) : flat
}

function nodeView(n) {
  const isPrompt = isPromptBank(n)
  return {
    id: n.id,
    kind: n.kind || 'text',
    title: n.title || '(无标题)',
    status: n.status || 'ready',
    media: mediaHref(n.media),
    file: mediaHref(n.file),
    content: n.content || '',
    textPreview: n.kind === 'table' ? '' : plainPreview(n.content),
    table: n.kind === 'table' ? tablePreview(n.content) : null,
    isConfig: Boolean(n.params && n.params.configCard),
    isPromptOnly: isPrompt,
    prompt: isPrompt ? singlePrompt(n.content) : (promptByOutputTitle.get(String(n.title || '').replace(PROMPT_SUFFIX, '')) || ''),
    promptOneLine: oneLine(isPrompt ? singlePrompt(n.content) : (promptByOutputTitle.get(String(n.title || '').replace(PROMPT_SUFFIX, '')) || ''), 140),
    deprecated: Boolean(n.params && n.params.deprecated) || n.status === 'deprecated',
    assetId: (n.params && n.params.assetId) || '',
    duration: (n.params && (n.params.duration || (n.params.fps && n.params.length ? +(n.params.length / n.params.fps).toFixed(1) : null))) || null,
    w: (n.params && n.params.width) || null,
    h: (n.params && n.params.height) || null,
    frames: (n.params && n.params.length) || null,
  }
}

// 提示词节点若已有对应产物 → 不再单列；仍孤立的（产物还没出）保留为一张「仅提示词」卡
const mergedAway = new Set(nodes.filter((n) => isPromptBank(n)
  && nodes.some((o) => !isPromptBank(o) && o.title === String(n.title || '').replace(PROMPT_SUFFIX, ''))).map((n) => n.id))

const payload = {
  sessionId: sid,
  aspectRatio: settings.aspectRatio || '16:9',
  nodeCount: nodes.length,
  mergedPromptCount: promptNodes.length - nodes.filter((n) => !mergedAway.has(n.id) && isPromptBank(n)).length,
  groups: groups.map(([name, list]) => ({
    name,
    nodes: list.filter((n) => !mergedAway.has(n.id)).map(nodeView),
  })).filter((g) => g.nodes.length),
}

const html = `<!doctype html>
<html lang="zh" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>画布卡片视图 · 效果原型 · ${sid.slice(0, 18)}</title>
<style>
/* ===== 调色板（照抄 studio/app.css，保证观感一致） ===== */
:root {
  color-scheme: light;
  --bg:#f6f7f9; --panel:#ffffff; --panel-2:#eef1f5; --border:#d7dbe2;
  --text:#1f2329; --muted:#5c6470; --accent:#2f5fd0; --accent-2:#5b3fd0; --accent-ink:#1e46ad;
  --ok:#0d6b47; --danger:#c02020; --warn:#8a4a00;
  --media-bg:#000000; --media-fg:#aab2bf;
  --overlay: color-mix(in srgb, #0b0d12 45%, transparent);
  --shadow-dialog: 0 16px 60px color-mix(in srgb, #0b0d12 25%, transparent);
  --lane-bg: color-mix(in srgb, var(--panel-2) 55%, transparent);
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg:#12141a; --panel:#1b1e27; --panel-2:#232734; --border:#363c4d;
  --text:#e8eaf0; --muted:#9aa1b1; --accent:#5b8cff; --accent-2:#7c5cff; --accent-ink:#cfe0ff;
  --ok:#3ddc97; --danger:#ff6b6b; --warn:#ffb454;
  --media-bg:#000000; --media-fg:#aab2bf;
}
* { box-sizing: border-box; }
body {
  margin:0; background:var(--bg); color:var(--text);
  font: 14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
}
code { font-family: ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; }
.btn {
  border:1px solid var(--border); background:var(--panel); color:var(--text);
  border-radius:8px; padding:6px 12px; font-size:13px; cursor:pointer; white-space:nowrap;
}
.btn:hover { border-color:var(--accent); color:var(--accent-ink); }
.btn-accent { background:var(--accent); border-color:var(--accent); color:#fff; }
.btn-accent:hover { color:#fff; opacity:.92; }

/* ===== 顶栏 ===== */
.topbar {
  position:sticky; top:0; z-index:20; display:flex; flex-wrap:wrap; gap:10px; align-items:center;
  padding:10px 16px; background:var(--panel); border-bottom:1px solid var(--border);
}
.brand { font-weight:700; }
.meta { color:var(--muted); font-size:12px; flex:1 1 320px; min-width:0; }
.switch { display:flex; border:1px solid var(--border); border-radius:8px; overflow:hidden; }
.switch button {
  border:0; background:transparent; color:var(--muted); padding:6px 14px; font-size:13px; cursor:pointer;
}
.switch button.on { background:var(--accent); color:#fff; }
.hint {
  padding:8px 16px; font-size:12px; color:var(--muted); background:var(--lane-bg);
  border-bottom:1px solid var(--border);
}
.hint b { color:var(--text); }

/* ===== 卡片墙（新增） ===== */
.canvas-cards { padding:16px; }
.group { margin-bottom:22px; }
.group-title {
  display:flex; align-items:center; gap:8px; margin:0 0 10px; padding:6px 2px;
  font-size:13px; font-weight:600; color:var(--muted); cursor:pointer; user-select:none;
  position:sticky; top:52px; background:var(--bg); z-index:5;
}
.group-title .caret { transition:transform .15s; display:inline-block; }
.group.collapsed .caret { transform:rotate(-90deg); }
.group.collapsed .canvas-grid { display:none; }
.group-title .count {
  font-weight:400; font-size:11px; padding:1px 7px; border:1px solid var(--border);
  border-radius:99px; background:var(--panel-2);
}
.canvas-grid {
  /* 列宽随画幅自适应：竖屏项目用窄列（缩略图比例 = 画幅，才不会两侧大片黑边） */
  display:grid; grid-template-columns:repeat(auto-fill, minmax(var(--card-min, 220px), 1fr)); gap:12px;
}
.node-card {
  background:var(--panel); border:1px solid var(--border); border-radius:10px;
  overflow:hidden; cursor:pointer; transition:border-color .15s, transform .15s;
  display:flex; flex-direction:column;
}
.node-card:hover { border-color:var(--accent); transform:translateY(-1px); }
.node-card.deprecated { opacity:.55; }
.node-card.config { border-color:var(--accent); border-width:2px; }
.node-card .thumb {
  /* 缩略图区比例 = 项目画幅（--thumb-ar），媒体按 contain 铺满 → 无黑边 */
  aspect-ratio: var(--thumb-ar, 16 / 9);
  background:var(--media-bg); display:flex; align-items:center; justify-content:center;
  position:relative; overflow:hidden;
}
.node-card .thumb img,
.node-card .thumb video { max-width:100%; max-height:100%; object-fit:contain; display:block; }
.node-card .thumb .text-preview {
  color:var(--media-fg); font-size:11.5px; line-height:1.5; padding:10px 12px;
  width:100%; height:100%; overflow:hidden; white-space:pre-wrap; word-break:break-word;
  background:var(--panel-2);
}
.node-card .thumb .mini-table { width:100%; padding:8px; background:var(--panel-2); height:100%; overflow:hidden; }
.node-card .thumb .mini-table table { width:100%; border-collapse:collapse; font-size:10.5px; color:var(--muted); }
.node-card .thumb .mini-table td { border:1px solid var(--border); padding:2px 4px; white-space:nowrap; overflow:hidden; max-width:90px; }
.node-card .thumb .audio-ph { color:var(--media-fg); font-size:28px; }
.node-card .thumb .kind-badge {
  position:absolute; left:8px; bottom:8px; font-size:11px; padding:2px 7px; border-radius:99px;
  background:color-mix(in srgb, #0b0d12 62%, transparent); color:#fff;
}
.node-card .thumb .dur-badge {
  position:absolute; right:8px; bottom:8px; font-size:11px; padding:2px 7px; border-radius:99px;
  background:color-mix(in srgb, #0b0d12 62%, transparent); color:#fff;
}
.node-card .info { padding:8px 10px 10px; }
.node-card .name {
  font-weight:600; font-size:13px; line-height:1.4;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
}
.node-card .sub { margin-top:4px; font-size:11px; color:var(--muted); font-family:ui-monospace,monospace; }
.node-card .tags { margin-top:6px; display:flex; gap:5px; flex-wrap:wrap; }
.node-card .tag {
  font-size:10.5px; padding:1px 6px; border-radius:99px; border:1px solid var(--border); color:var(--muted);
}
.node-card .tag.warn { color:var(--warn); border-color:var(--warn); }
.node-card .tag.ok { color:var(--ok); border-color:var(--ok); }

/* 提示词条：镜头的提示词是**属性**不是独立节点，所以放在产物卡里 */
.node-card .prompt-strip {
  margin: 0 10px 10px; padding: 6px 8px; border-radius: 6px;
  background: var(--panel-2); border: 1px dashed var(--border);
  font-size: 11px; color: var(--muted); line-height: 1.45;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.node-card .prompt-strip b { color: var(--text); font-weight: 600; }

/* 视图二：组内排成一行，左右横滑 */
.canvas-row {
  display: flex; gap: 12px; overflow-x: auto; padding-bottom: 10px;
  scroll-snap-type: x proximity; scrollbar-width: thin;
}
.canvas-row { align-items: stretch; }
.canvas-row .node-card { flex: 0 0 var(--card-w, 220px); scroll-snap-align: start; }
.canvas-row::-webkit-scrollbar { height: 8px; }
.canvas-row::-webkit-scrollbar-thumb { background: var(--border); border-radius: 99px; }
.row-hint { font-size: 11px; color: var(--muted); margin-left: auto; font-weight: 400; }

/* ===== 原视图（对照用，复刻今天的渲染） ===== */
.canvas-legacy { padding:16px; }
.canvas-legacy .group-title { position:static; }
.canvas-legacy .node {
  background:var(--panel); border:1px solid var(--border); border-radius:12px;
  margin-bottom:12px; overflow:hidden;
}
.canvas-legacy .node-head {
  display:flex; align-items:center; gap:10px; padding:10px 14px; border-bottom:1px solid var(--border);
}
.canvas-legacy .node-kind {
  font-size:11px; padding:1px 7px; border-radius:99px; border:1px solid var(--border); color:var(--muted);
}
.canvas-legacy .node-title { font-weight:600; flex:1 1 auto; min-width:0; }
.canvas-legacy .node-body { padding:12px 14px; }
.canvas-legacy .media { display:block; max-width:100%; border-radius:8px; background:var(--media-bg); }
.canvas-legacy video.media { max-height:420px; }
.canvas-legacy .md h1,.canvas-legacy .md h2,.canvas-legacy .md h3 { margin:10px 0 6px; }
.canvas-legacy .md p { margin:6px 0; }
.canvas-legacy .md table { border-collapse:collapse; margin:8px 0; font-size:13px; }
.canvas-legacy .md td,.canvas-legacy .md th { border:1px solid var(--border); padding:4px 8px; }
.node-actions { display:flex; gap:8px; flex-wrap:wrap; padding:0 14px 12px; }

/* ===== 详情遮罩（新增） ===== */
.overlay {
  position:fixed; inset:0; background:var(--overlay); z-index:100;
  display:none; align-items:center; justify-content:center; padding:24px;
}
.overlay.on { display:flex; }
.detail {
  background:var(--panel); border:1px solid var(--border); border-radius:14px;
  box-shadow:var(--shadow-dialog); width:min(1080px, 96vw); max-height:92vh;
  display:flex; flex-direction:column; overflow:hidden;
}
.detail-head {
  display:flex; align-items:center; gap:10px; padding:12px 16px; border-bottom:1px solid var(--border);
}
.detail-head .t { font-weight:700; flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.detail-body { padding:16px; overflow:auto; flex:1 1 auto; }
.detail-body .media-wrap {
  /* 用比例盒定尺寸：视频元数据没加载完时也有确定大小（否则会塌成小方块） */
  aspect-ratio: var(--thumb-ar, 16 / 9);
  max-height: 68vh; max-width: 100%;
  margin: 0 auto; border-radius: 8px; overflow: hidden;
  background: var(--media-bg); display: flex; align-items: center; justify-content: center;
}
.detail-body .media-wrap img,
.detail-body .media-wrap video { width: 100%; height: 100%; object-fit: contain; display: block; }
.detail-body .media-plain { display:block; margin:0 auto; max-width:100%; border-radius:8px; background:var(--media-bg); }
/* 竖屏内容：媒体与文字左右分栏，避免大片空白 */
.detail-body.split { display:grid; grid-template-columns: minmax(240px, 40%) 1fr; gap:18px; align-items:start; }
.detail-body.split .col-text { min-width:0; }
.detail-body.split .col-text > .md:first-child { margin-top:0 !important; }
.detail-foot { padding:12px 16px; border-top:1px solid var(--border); display:flex; gap:8px; flex-wrap:wrap; }
.detail-nav { color:var(--muted); font-size:12px; }
</style>
</head>
<body>

<header class="topbar">
  <div class="brand">🎬 短视频画布</div>
  <div class="meta" id="meta"></div>
  <div class="switch" id="arr-switch">
    <button id="arr-grid" class="on" type="button">▦ 网格</button>
    <button id="arr-row" type="button">▬ 单行横滑</button>
  </div>
  <div class="switch">
    <button id="mode-cards" class="on" type="button">卡片视图（新）</button>
    <button id="mode-legacy" type="button">原视图（对照）</button>
  </div>
  <button class="btn" id="theme" type="button">🌗 主题</button>
</header>
<div class="hint" id="hint"></div>

<main id="root"></main>

<div class="overlay" id="overlay">
  <div class="detail">
    <div class="detail-head">
      <span class="node-kind" id="d-kind"></span>
      <span class="t" id="d-title"></span>
      <span class="detail-nav" id="d-nav"></span>
      <button class="btn" id="d-close" type="button">✕</button>
    </div>
    <div class="detail-body" id="d-body"></div>
    <div class="detail-foot" id="d-foot"></div>
  </div>
</div>

<script>
const DATA = ${JSON.stringify(payload)};
const ICON = ${JSON.stringify(KIND_ICON)};
const LABEL = ${JSON.stringify(KIND_LABEL)};

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
/** 极简 markdown（只处理标题/段落/表格/粗体），够看观感。 */
function md(src) {
  const lines = String(src || '').split(/\\r?\\n/);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\\s*\\|/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\\s*\\|/.test(lines[i])) { rows.push(lines[i]); i++; }
      const cells = rows.filter(r => !/^\\s*\\|?[\\s:|-]+\\|?\\s*$/.test(r))
        .map(r => r.split('|').slice(1, -1).map(c => c.trim()));
      if (cells.length) {
        out.push('<table>' + cells.map((r, ri) =>
          '<tr>' + r.map(c => ri === 0 ? '<th>' + esc(c) + '</th>' : '<td>' + esc(c) + '</td>').join('') + '</tr>'
        ).join('') + '</table>');
      }
      continue;
    }
    const h = /^(#{1,3})\\s+(.*)$/.exec(line);
    if (h) { out.push('<h' + h[1].length + '>' + esc(h[2]) + '</h' + h[1].length + '>'); i++; continue; }
    if (!line.trim()) { i++; continue; }
    out.push('<p>' + esc(line).replace(/\\*\\*(.+?)\\*\\*/g, '<strong>$1</strong>') + '</p>');
    i++;
  }
  return out.join('\\n');
}

function cardHtml(n, idx) {
  let thumb = '';
  if (n.kind === 'image' && n.media) {
    thumb = '<img loading="lazy" decoding="async" src="' + esc(n.media) + '" alt="">';
  } else if (n.kind === 'video' && n.media) {
    // 卡片里不挂 controls —— 取首帧当海报
    thumb = '<video preload="metadata" muted playsinline src="' + esc(n.media) + '"></video>';
  } else if (n.kind === 'audio') {
    thumb = '<div class="audio-ph">🎧</div>';
  } else if (n.kind === 'table' && n.table && n.table.length) {
    thumb = '<div class="mini-table"><table>' + n.table.map(r => '<tr>' + r.map(c => '<td>' + esc(c) + '</td>').join('') + '</tr>').join('') + '</table></div>';
  } else if (n.prompt) {
    thumb = '<div class="text-preview">' + esc((n.promptOneLine || '') + '…') + '</div>';
  } else if (n.kind === 'text' || n.kind === 'table') {
    thumb = '<div class="text-preview">' + esc(n.textPreview) + '</div>';
  } else {
    thumb = '<div class="text-preview">（无媒体）</div>';
  }
  const dur = n.duration ? '<span class="dur-badge">' + n.duration + 's</span>' : '';
  const tags = [];
  if (n.isConfig) tags.push('<span class="tag ok">⚙ 配置卡</span>');
  if (n.deprecated) tags.push('<span class="tag warn">作废</span>');
  if (n.assetId) tags.push('<span class="tag ok">已入库</span>');
  if (n.status && n.status !== 'ready') tags.push('<span class="tag warn">' + esc(n.status) + '</span>');
  if (n.w && n.h) tags.push('<span class="tag">' + n.w + '×' + n.h + '</span>');
  if (n.frames) tags.push('<span class="tag">' + n.frames + ' 帧</span>');
  const promptStrip = n.prompt
    ? '<div class="prompt-strip"><b>📝 提示词</b> ' + esc(n.promptOneLine) + '</div>'
    : '';
  return '<div class="node-card' + (n.isConfig ? ' config' : '') + (n.deprecated ? ' deprecated' : '') + '" data-idx="' + idx + '">'
    + '<div class="thumb">' + thumb
    + '<span class="kind-badge">' + (ICON[n.kind] || '📄') + ' ' + (LABEL[n.kind] || n.kind) + '</span>'
    + dur + '</div>'
    + '<div class="info"><div class="name">' + esc(n.title) + '</div>'
    + (tags.length ? '<div class="tags">' + tags.join('') + '</div>' : '')
    + '</div>' + promptStrip + '</div>';
}

function legacyHtml(n) {
  let body = '';
  if (n.media) {
    if (n.kind === 'video') body += '<video class="media" controls src="' + esc(n.media) + '"></video>';
    else if (n.kind === 'image') body += '<img class="media" src="' + esc(n.media) + '" alt="">';
    else if (n.kind === 'audio') body += '<audio class="media" controls preload="metadata" src="' + esc(n.media) + '"></audio>';
  }
  if (n.content) body += '<div class="md">' + md(n.content) + '</div>';
  return '<div class="node">'
    + '<div class="node-head"><span class="node-kind">' + esc(n.kind) + '</span>'
    + '<span class="node-title">' + esc(n.title) + '</span>'
    + '<span class="node-kind">' + esc(n.status) + '</span></div>'
    + '<div class="node-body">' + body + '</div>'
    + '<div class="node-actions"><button class="btn">编辑</button><button class="btn">重做</button><button class="btn">入库</button></div>'
    + '</div>';
}

let flat = []; // 详情翻页用的扁平顺序
let mode = 'cards';

function renderCards() {
  flat = [];
  const parts = [];
  const rowMode = arrangement === 'row';
  for (const g of DATA.groups) {
    for (const n of g.nodes) flat.push(n);
    const base = flat.length - g.nodes.length;
    const inner = g.nodes.map((n, i) => cardHtml(n, base + i));
    const wrapCls = rowMode ? 'canvas-row' : 'canvas-grid';
    const hint = rowMode ? '<span class="row-hint">← 左右滑动 →</span>' : '';
    parts.push('<section class="group" data-group="' + esc(g.name) + '">'
      + '<h2 class="group-title"><span class="caret">▾</span>' + esc(g.name)
      + ' <span class="count">' + g.nodes.length + '</span>' + hint + '</h2>'
      + '<div class="' + wrapCls + '">' + inner.join('') + '</div></section>');
  }
  document.getElementById('root').innerHTML = '<div class="canvas-cards">' + parts.join('') + '</div>';
  document.querySelectorAll('.group-title').forEach((h) => {
    h.onclick = () => h.parentElement.classList.toggle('collapsed');
  });
  document.querySelectorAll('.node-card').forEach((c) => {
    c.onclick = () => openDetail(Number(c.dataset.idx));
  });
}

function renderLegacy() {
  flat = [];
  const parts = [];
  for (const g of DATA.groups) {
    const inner = g.nodes.map((n) => { flat.push(n); return legacyHtml(n); }).join('');
    parts.push('<section class="group"><h2 class="group-title">' + esc(g.name)
      + ' <span class="count">' + g.nodes.length + '</span></h2>' + inner + '</section>');
  }
  document.getElementById('root').innerHTML = '<div class="canvas-legacy">' + parts.join('') + '</div>';
}

let cur = 0;
function openDetail(idx) {
  if (!flat.length) return;
  cur = Math.max(0, Math.min(flat.length - 1, idx));
  const n = flat[cur];
  document.getElementById('d-kind').textContent = (ICON[n.kind] || '📄') + ' ' + n.kind;
  document.getElementById('d-title').textContent = n.title;
  document.getElementById('d-nav').textContent = (cur + 1) + ' / ' + flat.length;
  let mediaHtml = '';
  if (n.media) {
    if (n.kind === 'video') mediaHtml = '<div class="media-wrap"><video controls muted playsinline src="' + esc(n.media) + '"></video></div>';
    else if (n.kind === 'image') mediaHtml = '<div class="media-wrap"><img src="' + esc(n.media) + '" alt=""></div>';
    else if (n.kind === 'audio') mediaHtml = '<audio class="media-plain" controls src="' + esc(n.media) + '"></audio>';
  }
  let textHtml = '';
  if (n.content) textHtml += '<div class="md">' + md(n.content) + '</div>';
  if (n.prompt) {
    textHtml += '<div style="margin-top:' + (textHtml ? '16px' : '0') + '"><div style="font-weight:600;font-size:13px;margin-bottom:6px">📝 提示词'
      + '<span style="font-weight:400;color:var(--muted);font-size:11px">（单份，不分档位）</span></div>'
      + '<pre style="white-space:pre-wrap;background:var(--panel-2);border:1px solid var(--border);'
      + 'border-radius:8px;padding:10px;font-size:12px;line-height:1.55;margin:0">' + esc(n.prompt) + '</pre></div>';
  }
  if (!mediaHtml && !textHtml) textHtml = '<p style="color:var(--muted)">（该节点没有媒体或正文）</p>';
  // 竖屏项目：媒体与文字左右分栏（否则竖屏媒体两侧大片空白）
  const isPortrait = (function(){ var q = String(DATA.aspectRatio||'16:9').split(':'); return Number(q[1]) > Number(q[0]) })();
  const bodyEl = document.getElementById('d-body');
  if (mediaHtml && textHtml && isPortrait) {
    bodyEl.className = 'detail-body split';
    bodyEl.innerHTML = '<div>' + mediaHtml + '</div><div class="col-text">' + textHtml + '</div>';
  } else {
    bodyEl.className = 'detail-body';
    bodyEl.innerHTML = mediaHtml + (textHtml ? '<div style="margin-top:14px">' + textHtml + '</div>' : '');
  }
  document.getElementById('d-foot').innerHTML =
    '<button class="btn">编辑</button><button class="btn">重做</button><button class="btn">入库</button><button class="btn">下载</button>'
    + '<span style="flex:1"></span><span class="detail-nav">← → 翻页 · Esc 关闭</span>';
  document.getElementById('overlay').classList.add('on');
}
function closeDetail() {
  document.getElementById('overlay').classList.remove('on');
  const v = document.querySelector('#d-body video');
  if (v) { v.pause(); v.removeAttribute('src'); }
}

let arrangement = 'grid';

function setArrangement(a) {
  arrangement = a;
  document.getElementById('arr-grid').classList.toggle('on', a === 'grid');
  document.getElementById('arr-row').classList.toggle('on', a === 'row');
  if (mode === 'cards') renderCards();
  updateHint();
}

function setMode(m) {
  mode = m;
  document.getElementById('mode-cards').classList.toggle('on', m === 'cards');
  document.getElementById('mode-legacy').classList.toggle('on', m === 'legacy');
  document.getElementById('arr-switch').style.display = m === 'cards' ? 'flex' : 'none';
  if (m === 'cards') renderCards(); else renderLegacy();
  updateHint();
}
function updateHint() {
  const n = DATA.nodeCount;
  const el = document.getElementById('hint');
  if (mode === 'cards') {
    el.innerHTML = '<b>卡片视图 · ' + (arrangement === 'grid' ? '网格' : '单行横滑') + '</b>：'
      + DATA.groups.length + ' 组 / ' + n + ' 个节点'
      + (DATA.mergedPromptCount ? '（其中 ' + DATA.mergedPromptCount + ' 个提示词节点已并入对应产物卡，不再单列）' : '')
      + '。点卡片看详情，点组头可折叠。'
      + (arrangement === 'grid' ? '' : '<b>每组排成一行，左右滑动查看。</b>');
  } else {
    el.innerHTML = '<b>原视图（对照）</b>：' + n + ' 个节点全宽竖排，图片按原尺寸、视频自带播放器、文本整篇渲染。'
      + '<b>往下滚一滚，感受一下长度</b>。';
  }
}

document.getElementById('arr-grid').onclick = () => setArrangement('grid');
document.getElementById('arr-row').onclick = () => setArrangement('row');
document.getElementById('mode-cards').onclick = () => setMode('cards');
document.getElementById('mode-legacy').onclick = () => setMode('legacy');
document.getElementById('d-close').onclick = closeDetail;
document.getElementById('overlay').onclick = (e) => { if (e.target.id === 'overlay') closeDetail(); };
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDetail();
  if (document.getElementById('overlay').classList.contains('on')) {
    if (e.key === 'ArrowRight') openDetail(cur + 1);
    if (e.key === 'ArrowLeft') openDetail(cur - 1);
  }
});
document.getElementById('theme').onclick = () => {
  const h = document.documentElement;
  h.dataset.theme = h.dataset.theme === 'dark' ? 'light' : 'dark';
};

// 画幅 → 缩略图比例 / 列宽（竖屏用窄列 + 竖比例，避免黑边）
(function applyAspect() {
  // 不用正则：本文件是模板字符串，反斜杠转义会在双层字符串里被吃掉（踩过一次）
  const parts = String(DATA.aspectRatio || '16:9').toLowerCase().replace('x', ':').split(':');
  const rw = Number(parts[0]) || 16;
  const rh = Number(parts[1]) || 9;
  const root = document.documentElement;
  root.style.setProperty('--thumb-ar', rw + ' / ' + rh);
  // 列宽目标：让卡片在常见宽度下每行 5–7 张，同时竖屏卡片不至于过宽
  const portrait = rh > rw;
  root.style.setProperty('--card-min', portrait ? '150px' : '220px');
  // 横滑模式下卡片的固定宽度（比网格略宽，一屏能露出下一张的边缘提示可滑）
  root.style.setProperty('--card-w', portrait ? '176px' : '260px');
})();

document.getElementById('meta').textContent =
  '画幅 ' + DATA.aspectRatio + ' · 节点 ' + DATA.nodeCount + ' · 会话 ' + DATA.sessionId.slice(0, 16) + '…';
setMode('cards');
</script>
</body>
</html>`

const outFile = join(OUT_DIR, 'canvas-cards.html')
writeFileSync(outFile, html, 'utf8')
console.log(`已生成：${outFile}`)
console.log(`会话 ${sid} · ${nodes.length} 节点 · ${groups.length} 组`)
console.log(`媒体相对路径前缀：${fromOut}`)
