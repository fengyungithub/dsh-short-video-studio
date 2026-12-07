/**
 * lib/refs.js —— 媒体引用方言（REF_DIALECT = 1）
 *
 * 一个 ref 可以是四种东西，解析顺序固定：
 *   1. 资产 id        character:luna / scene:bridge / clip:shot01 / voice:宝钗
 *   2. 画布节点 id    9f3a…（图片/视频/音频节点的 media）
 *   3. 节点 + 字段    <id>#views[0]（mediaList）/ <id>#data.cuts.0.picture
 *                     <entityId>#字段[i]（storyboard:segment:E01-01#data.cuts.0.picture）也算这一档
 *                     · 分镜帧是独立 image 节点（id `kf-<段号>-<切序>`），直接按节点 id 引用
 *   4. 工作区文件      canvas/<sid>/x.png / frames/f1.png / ./f.png / /abs/x.png / file:<path>
 *      —— 裸文件名（f1.png）**不接受**：分镜目录里每段都有 f1.png，按 basename 猜会静默指错图。
 *
 * 本模块只做解析（纯函数 + 少量 fs 探测），**不上传 ComfyUI、不写画布**：
 * 上传由 lib/index.js 的 resolveRefImage / resolveRefAudio / resolveRefVideo 负责。
 *
 * 设计约束（见 docs/plans/storyboard-video-ref-node-plan.md §4）：
 *   · 需要读节点元数据/批准状态的参数（continuity_from / video_concat / video_refine）只接受节点 id，
 *     不走这里——文件没有 clipIndex、没有 selfCheck。
 *   · 解析失败必须给出**可执行的原因 + 候选**，不许静默返回 null。
 */

import { existsSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, relative, resolve as resolvePath, sep } from 'node:path'
import { canonicalAssetId, isAssetRef } from './assets.js'

/** 方言版本：写进节点 params.ref_dialect / recipe.dialectVersion，方便以后迁移。 */
export const REF_DIALECT = 1

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff', '.tif'])
const AUDIO_EXT = new Set(['.wav', '.mp3', '.flac', '.m4a', '.aac', '.ogg', '.opus'])
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.mkv', '.m4v'])

/** 扩展名 → 媒体类别（'' = 不认识）。 */
export function mediaExtKind(p) {
  const ext = extname(String(p || '')).toLowerCase()
  if (IMAGE_EXT.has(ext)) return 'image'
  if (AUDIO_EXT.has(ext)) return 'audio'
  if (VIDEO_EXT.has(ext)) return 'video'
  return ''
}

/** 这个字符串像不像路径（用于区分「裸文件名」和「相对路径」）。 */
export function isPathLike(raw) {
  const s = String(raw || '')
  if (/^file:/i.test(s)) return true
  if (s.startsWith('/') || s.startsWith('~')) return true
  if (/^[a-zA-Z]:[\\/]/.test(s)) return true
  if (s.includes('/') || s.includes('\\')) return true
  return false
}

/** 正斜杠化（plan / 画布里的媒体路径统一用正斜杠）。 */
function toPosix(p) {
  return String(p || '').split(sep).join('/').replace(/\\/g, '/')
}

function isInside(root, target) {
  const r = relative(root, target)
  return r === '' || (!r.startsWith('..' + sep) && r !== '..' && !isAbsolute(r))
}

/** "a.b[0].c" → ['a','b',0,'c']；非法下标返回 null。 */
export function parseDataPath(path) {
  const raw = String(path || '').trim()
  if (!raw) return null
  const parts = []
  let buf = ''
  const push = () => {
    if (buf !== '') { parts.push(buf); buf = '' }
  }
  for (const ch of raw) {
    if (ch === '.') { push(); continue }
    if (ch === '[') { push(); continue }
    if (ch === ']') { push(); continue }
    buf += ch
  }
  push()
  const out = []
  for (const seg of parts) {
    if (/^\d+$/.test(seg)) out.push(Number(seg))
    else if (seg.startsWith('"') && seg.endsWith('"')) out.push(seg.slice(1, -1))
    else if (seg.startsWith("'") && seg.endsWith("'")) out.push(seg.slice(1, -1))
    else if (/^[A-Za-z0-9_$-]+$/.test(seg)) out.push(seg)
    else return null
  }
  return out.length ? out : null
}

/** 按路径取值：{ok, value}（不抛异常）。 */
export function getByPath(obj, path) {
  const parts = Array.isArray(path) ? path : parseDataPath(path)
  if (!parts) return { ok: false }
  let cur = obj
  for (const key of parts) {
    if (cur === null || cur === undefined) return { ok: false }
    if (typeof cur !== 'object') return { ok: false }
    if (!(key in cur)) return { ok: false }
    cur = cur[key]
  }
  return { ok: true, value: cur }
}

/** 卡片字段值 → 工作区媒体路径（media 字符串 / mediaList 条目）。 */
export function mediaPathOfFieldValue(field, value) {
  if (field?.type === 'media') return typeof value === 'string' ? value : ''
  if (field?.type === 'mediaList') {
    const list = Array.isArray(value) ? value : []
    // 参考图优先用锚点/正脸；没有就用第一条带文件的
    const pick = list.find((x) => x && (x.view === 'front-full' || x.view === 'face-front'))
      || list.find((x) => x && (x.file || x.media || x.path))
    return pick ? String(pick.file || pick.media || pick.path || '') : ''
  }
  return ''
}

/** mediaList 里某一项 → 路径（按 key / view / id / 下标匹配）。 */
function mediaListItemPath(item) {
  if (typeof item === 'string') return item
  if (!item || typeof item !== 'object') return ''
  return String(item.file || item.media || item.path || '')
}

/** 节点是否带媒体（顶层 media 或媒体字段）。 */
export function nodeHasMedia(node) {
  if (!node) return false
  if (node.media) return true
  const fields = Array.isArray(node.params?.fields) ? node.params.fields : []
  const values = node.params?.values || {}
  return fields.some((f) => (f?.type === 'media' || f?.type === 'mediaList')
    && Boolean(mediaPathOfFieldValue(f, values[f.key])))
}

// ---------------------------------------------------------------------------
// 反向索引：媒体路径 → owner 节点（给依赖边 / 失效判定用）
// ---------------------------------------------------------------------------

const MEDIA_SUFFIX = [...IMAGE_EXT, ...AUDIO_EXT, ...VIDEO_EXT]

function looksLikeMediaPath(v) {
  const s = String(v || '')
  if (!s) return false
  return MEDIA_SUFFIX.some((ext) => s.toLowerCase().endsWith(ext))
}

/** 在 data 里递归找等于 target 的媒体字符串，返回点号路径（找不到返回 ''）。 */
function findPathInData(data, target, prefix = '', depth = 0) {
  if (depth > 6 || data === null || data === undefined) return ''
  if (typeof data === 'string') return data === target ? prefix : ''
  if (typeof data !== 'object') return ''
  const entries = Array.isArray(data) ? data.map((v, i) => [String(i), v]) : Object.entries(data)
  for (const [k, v] of entries) {
    const p = prefix ? `${prefix}.${k}` : k
    const hit = findPathInData(v, target, p, depth + 1)
    if (hit) return hit
  }
  return ''
}

/**
 * 反查：一个媒体路径属于哪个节点。
 * 只认「声明过的媒体槽」（node.media / media / mediaList 字段）+ data 里的媒体字符串
 * （如 cuts[i].picture），不猜 prompt 里的任意 URL。
 * @returns {{nodeId:string, fieldPath:string}|null}
 */
export function findOwnerByMedia(project, media) {
  const target = String(media || '')
  if (!target) return null
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []
  for (const n of nodes) {
    if (!n?.id) continue
    if (String(n.media || '') === target) return { nodeId: n.id, fieldPath: 'media' }
    const fields = Array.isArray(n.params?.fields) ? n.params.fields : []
    const values = n.params?.values || {}
    for (const f of fields) {
      if (f?.type !== 'media' && f?.type !== 'mediaList') continue
      const v = values[f.key]
      if (f.type === 'media' && String(v || '') === target) return { nodeId: n.id, fieldPath: `values.${f.key}` }
      if (f.type === 'mediaList' && Array.isArray(v)) {
        const i = v.findIndex((item) => mediaListItemPath(item) === target)
        if (i >= 0) return { nodeId: n.id, fieldPath: `values.${f.key}[${i}]` }
      }
    }
    const inData = findPathInData(n.params?.data, target)
    if (inData) return { nodeId: n.id, fieldPath: `data.${inData}` }
  }
  return null
}

// ---------------------------------------------------------------------------
// 主解析
// ---------------------------------------------------------------------------

/** 找节点：支持 node id、plan 的 entityId、稳定 key。 */
export function findNodeByRefHead(project, head) {
  const h = String(head || '').trim()
  if (!h) return null
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []
  return nodes.find((n) => n?.id === h)
    || nodes.find((n) => String(n?.params?.entityId || '') === h)
    || nodes.find((n) => String(n?.params?.key || '') === h)
    || null
}

/**
 * 解析 ref 里 `#` 后面的字段部分。
 * 支持：字段名 / 字段名[i] / data.<path> / data[<path>]，
 * 以及 build.canonicalRef 写的规范形式 `field:<path>` / `view:<name>` / `data:<path>`。
 * @returns {{ok:true, media:string, fieldPath:string, fieldKey:string, itemIndex:number}|{ok:false, reason:string}}
 */
export function resolveNodeField(node, fieldPart) {
  let part = String(fieldPart || '').trim()
  if (!part) {
    if (node?.media) return { ok: true, media: String(node.media), fieldPath: 'media', fieldKey: '', itemIndex: -1 }
    const fields = Array.isArray(node?.params?.fields) ? node.params.fields : []
    const values = node?.params?.values || {}
    let lastReason = '节点没有可用媒体（图片节点没有 media，且不是带媒体字段的卡片）'
    for (const f of fields) {
      if (f?.type !== 'media' && f?.type !== 'mediaList') continue
      const m = mediaPathOfFieldValue(f, values[f.key])
      if (m) return { ok: true, media: m, fieldPath: `values.${f.key}`, fieldKey: String(f.key), itemIndex: -1 }
      lastReason = `字段 ${f.key} 还没有媒体`
    }
    return { ok: false, reason: lastReason }
  }
  // 规范形式（build.canonicalRef 写出去的形态）：`field:` / `view:` / `data:`
  const canonical = /^(field|view|data):(.+)$/.exec(part)
  if (canonical) {
    if (canonical[1] === 'view') {
      const views = Array.isArray(node?.params?.values?.views) ? node.params.values.views : []
      const idx = views.findIndex((x) => String(x?.view || '') === String(canonical[2]))
      const hit = idx >= 0 ? views[idx] : null
      if (!hit?.file) return { ok: false, reason: `节点没有视图 ${canonical[2]}` }
      return { ok: true, media: String(hit.file), fieldPath: `values.views[${idx}]`, fieldKey: 'views', itemIndex: idx }
    }
    if (canonical[1] === 'data') {
      const path = canonical[2]
      const got = getByPath(node?.params?.data, path)
      if (!got.ok) return { ok: false, reason: `data 里没有 ${path}` }
      if (typeof got.value !== 'string' || !looksLikeMediaPath(got.value)) {
        return { ok: false, reason: `data.${path} 不是媒体路径` }
      }
      return { ok: true, media: got.value, fieldPath: `data.${path}`, fieldKey: '', itemIndex: -1 }
    }
    part = canonical[2]
  }
  // data 路径
  const dataMatch = part.match(/^data(?:\.|\[)(.+?)\]?$/)
  if (dataMatch) {
    const path = part.replace(/^data[.[]/, '').replace(/\]$/, '')
    const got = getByPath(node?.params?.data, path)
    if (!got.ok) return { ok: false, reason: `data 里没有 ${path}` }
    if (typeof got.value !== 'string' || !looksLikeMediaPath(got.value)) {
      return { ok: false, reason: `data.${path} 不是媒体路径` }
    }
    return { ok: true, media: got.value, fieldPath: `data.${path}`, fieldKey: '', itemIndex: -1 }
  }
  // 字段名 / 字段名[index]
  const itemMatch = part.match(/^(.+?)\[(\d+)\]$/)
  const fieldKey = (itemMatch ? itemMatch[1] : part).trim()
  const fields = Array.isArray(node?.params?.fields) ? node.params.fields : []
  const f = fields.find((x) => String(x?.key || '') === fieldKey)
  if (!f) {
    const known = fields.filter((x) => x?.type === 'media' || x?.type === 'mediaList').map((x) => x.key)
    return { ok: false, reason: `没有字段 ${fieldKey}${known.length ? `（可用：${known.join(' / ')}）` : ''}` }
  }
  const values = node?.params?.values || {}
  if (itemMatch) {
    if (f.type !== 'mediaList') return { ok: false, reason: `字段 ${fieldKey} 不是 mediaList，不能用 [${itemMatch[2]}]` }
    const list = Array.isArray(values[f.key]) ? values[f.key] : []
    const idx = Number(itemMatch[2])
    const item = list[idx]
    const m = mediaListItemPath(item)
    if (!m) return { ok: false, reason: `字段 ${fieldKey}[${idx}] 没有媒体` }
    return { ok: true, media: m, fieldPath: `values.${f.key}[${idx}]`, fieldKey: String(f.key), itemIndex: idx }
  }
  const m = mediaPathOfFieldValue(f, values[f.key])
  if (!m) return { ok: false, reason: `字段 ${f.key} 还没有媒体` }
  return { ok: true, media: m, fieldPath: `values.${f.key}`, fieldKey: String(f.key), itemIndex: -1 }
}

/** 失败时的候选建议：同 basename 的节点 / 媒体字段。 */
export function candidatesFor(project, raw) {
  const out = []
  const base = basename(String(raw || '').replace(/^file:/i, ''))
  if (!base) return out
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []
  for (const n of nodes) {
    if (!n?.id) continue
    const medias = []
    if (n.media) medias.push(String(n.media))
    const fields = Array.isArray(n.params?.fields) ? n.params.fields : []
    const values = n.params?.values || {}
    for (const f of fields) {
      if (f?.type === 'media') medias.push(String(values[f.key] || ''))
      if (f?.type === 'mediaList' && Array.isArray(values[f.key])) {
        for (const it of values[f.key]) medias.push(mediaListItemPath(it))
      }
    }
    if (medias.some((m) => basename(m) === base)) out.push(`节点「${n.title || n.id}」(${n.id})`)
    if (out.length >= 3) break
  }
  return out
}

/**
 * 主入口：把 ref 解析成 {kind, media, ownerNodeId, fieldPath, reason, candidates}。
 *
 * @param {object} project  画布 project（只用 nodes）
 * @param {string} raw      引用字符串
 * @param {{root?:string, kind?:'image'|'audio'|'video'|''}} opts
 *        root 给了才允许解析文件引用；kind 给了才校验扩展名类别。
 */
export function parseMediaRef(project, raw, opts = {}) {
  const root = String(opts.root || '')
  const wantKind = String(opts.kind || '')
  const ref = String(raw == null ? '' : raw).trim()
  const fail = (reason) => ({ ref, kind: 'invalid', media: '', ownerNodeId: '', fieldPath: '', reason, candidates: candidatesFor(project, ref) })
  if (!ref) return fail('空引用')
  if (isAssetRef(ref)) {
    return { ref, kind: 'asset', media: '', ownerNodeId: '', fieldPath: '', assetId: canonicalAssetId(ref), reason: '', candidates: [] }
  }

  const hashAt = ref.indexOf('#')
  if (hashAt > 0) {
    const head = ref.slice(0, hashAt)
    const fieldPart = ref.slice(hashAt + 1)
    const node = findNodeByRefHead(project, head)
    if (node) {
      const got = resolveNodeField(node, fieldPart)
      if (!got.ok) {
        return { ref, kind: 'invalid', media: '', ownerNodeId: node.id, fieldPath: '', reason: got.reason, candidates: candidatesFor(project, ref) }
      }
      const kindMismatch = checkExtKind(got.media, wantKind)
      if (kindMismatch) return { ref, kind: 'invalid', media: '', ownerNodeId: node.id, fieldPath: got.fieldPath, reason: kindMismatch, candidates: [] }
      return {
        ref, kind: 'field', media: got.media, ownerNodeId: node.id, fieldPath: got.fieldPath,
        fieldKey: got.fieldKey || '', itemIndex: got.itemIndex, reason: '', candidates: [],
        display: { label: node.title || node.id, kind: mediaExtKind(got.media) },
      }
    }
    return fail(`节点不存在：${head}`)
  }

  const node = findNodeByRefHead(project, ref)
  if (node) {
    const got = resolveNodeField(node, '')
    if (!got.ok) return fail(`节点「${node.title || node.id}」：${got.reason}`)
    const kindMismatch = checkExtKind(got.media, wantKind)
    if (kindMismatch) return { ref, kind: 'invalid', media: '', ownerNodeId: node.id, fieldPath: got.fieldPath, reason: kindMismatch, candidates: [] }
    return {
      ref, kind: 'node', media: got.media, ownerNodeId: node.id, fieldPath: got.fieldPath, reason: '', candidates: [],
      display: { label: node.title || node.id, kind: mediaExtKind(got.media) },
    }
  }

  // ---- 文件引用 ----
  if (!isPathLike(ref)) {
    // 不是路径、也不是已知节点：区分「像节点 id」和「像文件名」，给出对应的原因
    if (!/\.[A-Za-z0-9]{1,6}$/.test(ref)) return fail(`节点不存在：${ref}`)
    return fail('裸文件名不接受（分镜目录里每段都有同名文件，按名字猜会指错图）——请写成相对工作区根的路径，如 frames/E01-01/f1.png；或加 file: 前缀')
  }
  if (!root) return fail('文件引用需要工作区根上下文（当前调用没有 root）')
  const relRaw = ref.replace(/^file:/i, '').replace(/\\/g, '/').trim()
  if (!relRaw) return fail('空路径')
  if (relRaw.endsWith('/')) return fail('不支持目录引用（请逐个列出文件）')
  const abs = isAbsolute(relRaw) ? resolvePath(relRaw) : resolvePath(root, relRaw)
  if (!isInside(root, abs)) return fail(`路径越界：${relRaw}（必须在工作区内）`)
  if (!existsSync(abs)) return fail(`文件不存在：${relRaw}`)
  let st
  try { st = statSync(abs) } catch { return fail(`文件不可读：${relRaw}`) }
  if (!st.isFile()) return fail(`不是文件：${relRaw}`)
  const kindMismatch = checkExtKind(abs, wantKind)
  if (kindMismatch) return { ref, kind: 'invalid', media: '', ownerNodeId: '', fieldPath: '', reason: kindMismatch, candidates: [] }
  const media = toPosix(relative(root, abs))
  const owner = findOwnerByMedia(project, media)
  return {
    ref, kind: 'file', media, ownerNodeId: owner?.nodeId || '', fieldPath: owner?.fieldPath || '', reason: '', candidates: [],
    display: { label: basename(media), kind: mediaExtKind(media) },
  }
}

function checkExtKind(mediaPath, wantKind) {
  if (!wantKind) return ''
  const got = mediaExtKind(mediaPath)
  if (!got) return `扩展名不是可识别的${wantKind === 'image' ? '图片' : wantKind === 'audio' ? '音频' : '视频'}：${basename(String(mediaPath))}`
  if (got !== wantKind) {
    const label = { image: '图片', audio: '音频', video: '视频' }
    return `${basename(String(mediaPath))} 是${label[got]}，这个参数只接受${label[wantKind]}`
  }
  return ''
}

/** 解析失败时的统一文案（工具层直接拼进 ref-unresolved）。 */
export function describeRefError(p) {
  const cands = Array.isArray(p?.candidates) && p.candidates.length ? `；候选：${p.candidates.join('；')}` : ''
  return `${p?.ref || '(空)'}（${p?.reason || '无法解析'}${cands}）`
}
