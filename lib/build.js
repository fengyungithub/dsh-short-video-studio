/**
 * lib/build.js —— 构建记录：引用解析、内容指纹、配方指纹（P1）
 *
 * 设计依据：docs/architecture-evolution-canvas-graph-2026-12.md §5.1（I3 依赖=输入指纹）
 * 与 §5.9（视图引用）。
 *
 * 三条约束：
 *   1. 引用只有一种规范写法：`node:<id>[#field:<key>|#view:<view>]` / `dataset:<name>#<path>` /
 *      `asset:<id>`；旧的文件路径读时兼容，写入只写规范形式。
 *   2. 指纹是**内容**的指纹：字段用 hashValueV2，媒体用文件字节 sha256（按 path+size+mtime 缓存）。
 *   3. 解析不到就给 `sha: null`（不可比），**不要**编一个假指纹——否则失效会误报。
 *
 * 本模块不写画布、不读 project.json；只吃传入的 project/root 做受控读取。
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { getPath, hashValueV2, readDataset, datasetOf, stableStringify } from './dataset.js'

// ---------------------------------------------------------------------------
// 引用语法
// ---------------------------------------------------------------------------

/**
 * 解析引用。
 *
 * 规范形式（写 build.inputs 用）：`node:<id>#field:<path>` / `#view:<name>` / `#data:<path>`。
 * 同时接受媒体引用方言（lib/refs.js）里的简写：
 *   · `node:<id>#views[0]` / `<id>#views[0]` → `{field:'views[0]'}`（mediaList 的第 i 项）
 *   · `node:<id>#data.cuts.0.picture`       → `{data:'cuts.0.picture'}`
 *
 * 简写**不能**按 `field|view|data` 前缀去猜：`views[0]` 的前 4 个字符正好是 `view`。
 * 以前那条 `(field|view|data):?(.+)` 会把 `#views[0]` 误吃成 `view='s[0]'`，
 * 于是 build.inputs 记成「节点没有视图 s[0]」、sha=null，依赖指纹静默丢失
 * （2026-12-05 取证：关键帧 4 张图的角色参考全中招）。
 *
 * @returns {{type:'node', id:string, field?:string, view?:string, data?:string}
 *          |{type:'dataset', name:string, path:string}
 *          |{type:'asset', id:string}
 *          |{type:'file', path:string}
 *          |{type:'unknown', raw:string}}
 */
export function parseRef(raw) {
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return { type: 'unknown', raw: s }
  // 规范形式：`#field:` / `#view:` / `#data:`——冒号是硬要求，否则 `#views[0]` 会被前缀吃掉。
  const node = /^node:([^#\s]+)#(field|view|data):(.+)$/.exec(s)
  if (node) {
    const out = { type: 'node', id: node[1] }
    if (node[2] === 'field') out.field = node[3]
    else if (node[2] === 'view') out.view = node[3]
    else out.data = node[3].replace(/^\./, '')
    return out
  }
  // 整节点：`node:<id>`
  const nodePlain = /^node:([^#\s]+)$/.exec(s)
  if (nodePlain) return { type: 'node', id: nodePlain[1] }
  // 简写：`node:<id>#<字段路径>`（媒体引用方言）
  const nodeShort = /^node:([^#\s]+)#(.+)$/.exec(s)
  if (nodeShort) return nodeRefWithSuffix(nodeShort[1], nodeShort[2])
  // dataset:<name> = 整个数据集（P1：plan 节点声明「我依赖这份数据」）
  const dsWhole = /^dataset:([^#\s]+)$/.exec(s)
  if (dsWhole) return { type: 'dataset', name: dsWhole[1], path: '' }
  const ds = /^dataset:([^#\s]+)#(.+)$/.exec(s)
  if (ds) return { type: 'dataset', name: ds[1], path: ds[2] }
  const asset = /^asset:(.+)$/.exec(s)
  if (asset) return { type: 'asset', id: asset[1] }
  // 兼容：`character:<id>` / `scene:<id>` / `voice:<id>` / `clip:<id>` 这类资产 id
  if (/^(character|scene|voice|clip|style|text):/.test(s)) return { type: 'asset', id: s }
  // 兼容：工作区文件路径（含 ./ ../ / 或 canvas/ 前缀、带扩展名）
  if (/[/\\]/.test(s) || /\.(png|jpe?g|webp|gif|mp4|webm|mov|m4v|mp3|wav|m4a|flac|ogg|aac|html)$/i.test(s)) {
    return { type: 'file', path: s }
  }
  // 兼容：未加 `node:` 前缀的裸节点 id（老 recipe 就这么存）；`<id>#views[0]` 这类简写也认。
  // 前缀不允许出现 `/` `\`，且不能像文件名（带扩展名）——避免把 `frames/a.png#x` 当节点。
  const bare = /^([^#\s/\\]+)#(.+)$/.exec(s)
  if (bare && !/\.[A-Za-z0-9]{1,6}$/.test(bare[1])) return nodeRefWithSuffix(bare[1], bare[2])
  return { type: 'node', id: s }
}

/** `#` 后面的简写段 → field / data（与 lib/refs.js 的 resolveNodeField 同一口径）。 */
function nodeRefWithSuffix(id, suffix) {
  const out = { type: 'node', id: String(id) }
  const s = String(suffix || '').trim()
  if (!s) return out
  if (/^data(?:\.|\[)/.test(s)) {
    out.data = s.replace(/^data[.[]/, '').replace(/\]$/, '')
    return out
  }
  out.field = s
  return out
}

/** 规范引用字符串（写 build.inputs 用）。 */
export function canonicalRef(raw) {
  const r = parseRef(raw)
  if (r.type === 'node') {
    if (r.field) return `node:${r.id}#field:${r.field}`
    if (r.view) return `node:${r.id}#view:${r.view}`
    if (r.data) return `node:${r.id}#data:${r.data}`
    return `node:${r.id}`
  }
  if (r.type === 'dataset') return r.path ? `dataset:${r.name}#${r.path}` : `dataset:${r.name}`
  if (r.type === 'asset') return `asset:${r.id}`
  return String(raw || '')
}

/** 从引用里取上游节点 id（用于派生边）。 */
export function nodeIdOfRef(raw) {
  const r = parseRef(raw)
  return r.type === 'node' ? String(r.id) : ''
}

// ---------------------------------------------------------------------------
// 内容指纹
// ---------------------------------------------------------------------------

const mediaCache = new Map()

/** 工作区内路径 → 绝对路径（越界返回 null）。 */
function absInside(root, p) {
  const base = resolve(root)
  const abs = isAbsolute(String(p)) ? resolve(String(p)) : resolve(base, String(p))
  const rel = abs.startsWith(base + (process.platform === 'win32' ? '\\' : '/')) || abs === base
  return rel ? abs : null
}

/**
 * 媒体文件内容指纹（sha256 前 16 位，带前缀便于区分字段指纹）。
 * 缓存键 = 绝对路径 + size + mtimeMs；文件不在时返回 `{ok:false}`。
 */
export function mediaSha(root, mediaPath, cache = mediaCache) {
  const abs = absInside(root, mediaPath)
  if (!abs || !existsSync(abs)) return { ok: false, reason: `文件不存在：${mediaPath}` }
  try {
    const st = statSync(abs)
    const key = `${abs}|${st.size}|${st.mtimeMs}`
    const hit = cache.get(key)
    if (hit) return { ok: true, sha: hit }
    const sha = 'sha256:' + createHash('sha256').update(readFileSync(abs)).digest('hex').slice(0, 16)
    cache.set(key, sha)
    // 防止长会话无限增长（只保留最近 500 条）
    if (cache.size > 500) cache.delete(cache.keys().next().value)
    return { ok: true, sha }
  } catch (e) {
    return { ok: false, reason: `读文件失败：${e?.message || e}` }
  }
}

/** 看起来像媒体文件路径的字符串（用于 data 槽按文件字节取指纹）。 */
function looksMediaPath(v) {
  return typeof v === 'string' && /\.(png|jpe?g|webp|gif|bmp|tiff?|mp4|webm|mov|mkv|m4v|mp3|wav|m4a|flac|ogg|aac|opus)$/i.test(v)
}

/**
 * 解析一个引用在**当前**的内容指纹。
 *
 * @param {string} raw
 * @param {{project:object, root:string, assetSha?:(id:string)=>{ok:boolean,sha?:string,reason?:string}}} ctx
 * @returns {{ok:true, sha:string, ref:string, kind:string, nodeId?:string}
 *          |{ok:false, reason:string, ref:string, kind:string}}
 */
export function inputSha(raw, ctx) {
  const ref = String(raw == null ? '' : raw)
  const r = parseRef(ref)
  const project = ctx?.project || { nodes: [] }
  const root = ctx?.root || process.cwd()
  const nodes = Array.isArray(project.nodes) ? project.nodes : []

  if (r.type === 'node') {
    // 引用头可以是节点 id，也可以是 entityId / plan key（与 lib/refs.js 的 findNodeByRefHead 同一口径）。
    const node = nodes.find((n) => n.id === r.id)
      || nodes.find((n) => String(n?.params?.entityId || '') === String(r.id))
      || nodes.find((n) => String(n?.params?.key || '') === String(r.id))
    if (!node) return { ok: false, reason: `引用节点不存在：${r.id}`, ref, kind: 'node' }
    if (r.field) {
      const values = node.params?.values || {}
      const got = getPath(values, r.field)
      // 与 context.readSlot 同一套取值：先按点号路径，再回落到平坦键（兼容字面量里带点的键）。
      const v = got.ok ? got.value : values[r.field]
      if (v === undefined) return { ok: false, reason: `节点 ${node.id} 没有字段 ${r.field}`, ref, kind: 'field' }
      // mediaList 的一项（如 `#views[0]`）：按**文件字节**取指纹，与 `#view:<name>` 同一粒度；
      // 文件暂时不在时退回整项字段哈希（路径变了仍能被发现，不制造「不可解析」假阳性）。
      const file = v && typeof v === 'object' && !Array.isArray(v) ? String(v.file || v.media || v.path || '') : ''
      if (file) {
        const m = mediaSha(root, file)
        if (m.ok) return { ok: true, sha: m.sha, ref, kind: 'field', nodeId: node.id }
      }
      return { ok: true, sha: hashValueV2(v), ref, kind: 'field', nodeId: node.id }
    }
    if (r.view) {
      const views = Array.isArray(node.params?.values?.views) ? node.params.values.views : []
      const v = views.find((x) => String(x?.view || '') === String(r.view))
      if (!v?.file) return { ok: false, reason: `节点 ${node.id} 没有视图 ${r.view}`, ref, kind: 'view' }
      const m = mediaSha(root, v.file)
      return m.ok
        ? { ok: true, sha: m.sha, ref, kind: 'view', nodeId: node.id }
        : { ok: false, reason: m.reason, ref, kind: 'view' }
    }
    if (r.data) {
      const v = getPath(node.params?.data || {}, r.data)
      if (!v.ok) return { ok: false, reason: `节点 ${node.id} 没有 data.${r.data}`, ref, kind: 'data' }
      // `data.cuts.0.picture` 这类指向媒体路径的槽：按文件字节取指纹（与 #view 同粒度），
      // 否则只比一个路径字符串，换图但路径不变时会漏判。
      if (looksMediaPath(v.value)) {
        const m = mediaSha(root, String(v.value))
        if (m.ok) return { ok: true, sha: m.sha, ref, kind: 'data', nodeId: node.id }
      }
      return { ok: true, sha: hashValueV2(v.value), ref, kind: 'data', nodeId: node.id }
    }
    // 整节点：媒体优先；否则节点正文/值
    if (node.media) {
      const m = mediaSha(root, node.media)
      return m.ok ? { ok: true, sha: m.sha, ref, kind: 'node-media', nodeId: node.id } : { ok: false, reason: m.reason, ref, kind: 'node-media' }
    }
    const v = node.content !== undefined && node.content !== '' ? String(node.content) : node.params?.values
    if (v === undefined || v === null) return { ok: false, reason: `节点 ${node.id} 既没有媒体也没有内容`, ref, kind: 'node' }
    return { ok: true, sha: hashValueV2(v), ref, kind: 'node-value', nodeId: node.id }
  }

  if (r.type === 'dataset') {
    const ds = datasetOf(project, r.name)
    if (!ds) return { ok: false, reason: `数据集未注册：${r.name}`, ref, kind: 'dataset' }
    const read = readDataset(root, ds)
    if (!read.ok) return { ok: false, reason: read.error, ref, kind: 'dataset' }
    if (!r.path) return { ok: true, sha: hashValueV2(read.json), ref, kind: 'dataset' }
    const got = getPath(read.json, r.path)
    if (!got.ok) return { ok: false, reason: `路径取不到：${r.path}`, ref, kind: 'dataset' }
    return { ok: true, sha: hashValueV2(got.value), ref, kind: 'dataset' }
  }

  if (r.type === 'asset') {
    if (typeof ctx?.assetSha === 'function') {
      const a = ctx.assetSha(r.id)
      if (a?.ok) return { ok: true, sha: a.sha, ref, kind: 'asset' }
      return { ok: false, reason: a?.reason || `资产解析失败：${r.id}`, ref, kind: 'asset' }
    }
    return { ok: false, reason: `asset 引用暂不可解析：${r.id}`, ref, kind: 'asset' }
  }

  if (r.type === 'file') {
    const m = mediaSha(root, r.path)
    return m.ok ? { ok: true, sha: m.sha, ref, kind: 'file' } : { ok: false, reason: m.reason, ref, kind: 'file' }
  }

  return { ok: false, reason: `无法解析的引用：${ref}`, ref, kind: 'unknown' }
}

// ---------------------------------------------------------------------------
// 配方 → 输入清单
// ---------------------------------------------------------------------------

/** recipe 槽位 → build.inputs 的 role。 */
export const RECIPE_SLOTS = [
  ['prompt_node', 'prompt', false],
  ['ref_nodes', 'ref', true],
  ['first_frame_node', 'first_frame', false],
  ['last_frame_node', 'last_frame', false],
  ['audio_ref_nodes', 'audio_ref', true],
  ['ref_video_nodes', 'ref_video', true],
  ['continuity_from', 'continuity', false],
]

/**
 * 从 recipe（recipeFromNode 的输出）生成 build.inputs。
 * 解析不到 sha 的输入保留 `sha: null`（不可比，不参与失效判定），但边仍然成立。
 *
 * @returns {Array<{role:string, ref:string, sha:string|null, kind:string}>}
 */
export function inputsFromRecipe(recipe, ctx) {
  const out = []
  const seen = new Set()
  for (const [slot, role, many] of RECIPE_SLOTS) {
    const raw = recipe?.[slot]
    const list = many ? (Array.isArray(raw) ? raw : (raw ? [raw] : [])) : (raw ? [raw] : [])
    for (const refRaw of list) {
      const ref = canonicalRef(refRaw)
      if (!ref) continue
      const key = role + '|' + ref
      if (seen.has(key)) continue
      seen.add(key)
      const got = inputSha(ref, ctx)
      out.push({ role, ref, sha: got.ok ? got.sha : null, kind: got.kind, ...(got.ok ? {} : { unresolved: got.reason }) })
    }
  }
  return out
}

/**
 * 把「语义参考解析结果」（resolveKeyframeRefs 的 references）转成 build.inputs。
 * 角色尽量钉到 **图集视图**（`node:<gallery>#view:<view>`），场景/道具钉到产物节点；
 * 找不到节点时退回文件引用（仍然记录字节指纹）。
 */
export function inputsFromReferences(project, root, references) {
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []
  const out = []
  const seen = new Set()
  const add = (role, ref, file) => {
    if (!ref || seen.has(ref)) return
    seen.add(ref)
    const m = file ? mediaSha(root, file) : { ok: false }
    out.push({ role, ref, sha: m.ok ? m.sha : null, kind: /#view:/.test(ref) ? 'view' : (/^node:/.test(ref) ? 'node-media' : 'file') })
  }
  for (const c of references?.characters || []) {
    if (!c?.file) continue
    const g = nodes.find((n) => n.params?.meta?.assetType === 'character-refs'
      && String(n.params.meta.character || '') === String(c.name || ''))
    add('identity', g && c.view ? `node:${g.id}#view:${c.view}` : c.file, c.file)
  }
  const scene = references?.scene
  if (scene?.file) {
    const art = nodes.find((n) => n.kind === 'image' && String(n.media || '') === String(scene.file))
    add('scene', art ? `node:${art.id}` : scene.file, scene.file)
  }
  for (const p of references?.props || []) {
    if (!p?.file) continue
    const art = nodes.find((n) => n.kind === 'image' && String(n.media || '') === String(p.file))
    const card = nodes.find((n) => n.params?.meta?.assetKind === 'prop' && String(n.params.meta.assetId || '') === String(p.id || ''))
    const ref = art ? `node:${art.id}` : (card ? `node:${card.id}` : p.file)
    add('prop', ref, p.file)
  }
  return out
}

/** 配方指纹：能力/形状/提示词/尺寸/帧数/采样参数（不含输入指纹，输入单独记）。 */
export function recipeHashOf(recipe, node) {
  const p = node?.params || {}
  const payload = {
    capability: recipe?.capability || p.capability || '',
    type: recipe?.type || p.type || '',
    prompt: String(recipe?.prompt || p.prompt || ''),
    width: recipe?.width ?? p.width ?? null,
    height: recipe?.height ?? p.height ?? null,
    length: recipe?.length ?? p.length ?? null,
    seed: p.seed ?? null,
    steps: p.steps ?? null,
    guidance: p.guidance ?? null,
    tier: p.tier ?? null,
    character: recipe?.character || p.character || null,
    card_variant: recipe?.card_variant || p.cardVariant || null,
  }
  return 'sha256:' + createHash('sha256').update('recipe:' + stableStringify(payload)).digest('hex').slice(0, 16)
}

/**
 * 组装一个产物节点的 build 记录。
 * @returns {object} 可直接写进 node.params.build
 */
export function buildRecordFor(node, recipe, ctx, at = Date.now()) {
  const inputs = inputsFromRecipe(recipe, ctx)
  const out = node?.media ? inputSha(`node:${node.id}`, ctx) : null
  return {
    v: 1,
    at,
    recipeHash: recipeHashOf(recipe, node),
    inputs,
    output: {
      ...(out?.ok ? { sha: out.sha } : {}),
      ...(node?.media ? { media: String(node.media) } : {}),
    },
    configRev: Number(ctx?.project?.settings?.rev) || 0,
  }
}

/** 失效判定用：把 build.inputs 的当前指纹一次算出来。 */
export function currentShas(inputs, ctx) {
  const map = new Map()
  for (const input of Array.isArray(inputs) ? inputs : []) {
    const key = String(input?.ref || '')
    if (!key || map.has(key)) continue
    map.set(key, inputSha(key, ctx))
  }
  return map
}
