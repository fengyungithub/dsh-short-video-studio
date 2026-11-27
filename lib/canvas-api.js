/**
 * canvas_put / canvas_pull / canvas_get —— 画布写入与读取的三件套（重构期 5）
 *
 * 设计来源：用户定的架构原则——
 *   **skill 决定何时写、写什么、先写什么后写什么、依赖谁；
 *     插件只规定节点类型、写入参数、记录元数据与依赖关系。**
 *
 * 因此这里**不解析任何片型 JSON、不做投影、不判断粒度**：
 * 调用方给什么就记什么，插件只做四件事——
 *   ① 校验 kind 合法
 *   ② 按 (title, group) 幂等 upsert（重跑不产生重复）
 *   ③ 记下 depends_on 依赖边（供 canvas_graph 与聚合显示用）
 *   ④ 保存 editable / readonly / meta（哪些字段人能改、哪些是脚本维护的）
 *
 * 与旧工具的关系：替代 canvas_apply / canvas_write_node / canvas_add_media /
 * canvas_embed_report / canvas_write_prompt_bank / canvas_pair_prompt /
 * canvas_group_nodes / canvas_reorder / canvas_import_dataset / canvas_export_dataset。
 * 那 10 个的共同问题是「插件替 skill 决定粒度」或者「插件读 skill 的 JSON」——方向反了。
 */

import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'

// v1.23：新增两种**复合节点**——它们不是"一种媒体"，而是"一屏结构化内容"：
//   stage     站位卡：按 staging.json 的数据渲染平面图（可拖）+ 站位文本（可改），双向同步
//   character 角色卡：图组 + 分层字段（脸/发/身形/皮肤）+ 音色 + 出图提示词
// 两者都由前端按 `params` 里的结构数据渲染，插件只负责存取与校验。
export const PUT_KINDS = ['text', 'table', 'image', 'video', 'audio', 'report', 'stage', 'character']

/** 复合节点需要的数据载荷（放在 params.data 里，由前端渲染）。 */
export const COMPOSITE_KINDS = new Set(['stage', 'character'])

/** 内容指纹（用于幂等判定：同 payload 不重复写）。 */
export function payloadHash(v) {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '')
  return 'sha256:' + createHash('sha256').update(s).digest('hex').slice(0, 16)
}

/** 扩展名 → 媒体种类（与 canvas_put 的 kind 必须一致）。 */
export const MEDIA_EXT = {
  image: ['.png', '.jpg', '.jpeg', '.webp', '.gif'],
  video: ['.mp4', '.webm', '.mov', '.m4v'],
  audio: ['.mp3', '.wav', '.m4a', '.flac', '.ogg', '.aac'],
}

/** 按扩展名推断媒体种类；不是媒体返回空串。 */
export function kindFromExt(path) {
  const p = String(path || '').toLowerCase()
  const dot = p.lastIndexOf('.')
  if (dot < 0) return ''
  const ext = p.slice(dot)
  for (const [k, exts] of Object.entries(MEDIA_EXT)) if (exts.includes(ext)) return k
  return ''
}

/** 校验一个节点规格，返回错误串（空 = 合法）。 */
export function validatePutNode(n) {
  if (!n || typeof n !== 'object') return '节点必须是对象'
  if (!PUT_KINDS.includes(n.kind)) return `不支持的 kind：${n.kind}（可用：${PUT_KINDS.join(' / ')}）`
  if (!String(n.title || '').trim()) return '节点必须有 title（幂等 upsert 的键）'
  if (COMPOSITE_KINDS.has(n.kind)) {
    if (!n.data || typeof n.data !== 'object') return `${n.kind} 节点需要 data（结构化载荷，由前端渲染）`
  } else if (n.kind === 'report') {
    if (!n.html) return 'report 节点需要 html（工作区内 HTML 相对路径）'
  } else if (['image', 'video', 'audio'].includes(n.kind)) {
    const src = n.path || n.media
    if (!src) return `${n.kind} 节点需要 path（媒体文件）`
    const ext = kindFromExt(src)
    if (!ext) return `不支持的媒体扩展名：${src}`
    if (ext !== n.kind) return `kind 与扩展名不一致：声明 ${n.kind}，但 ${src} 是 ${ext}`
  } else if (typeof n.content !== 'string') {
    return `${n.kind} 节点需要 content（字符串）`
  }
  if (n.depends_on && !Array.isArray(n.depends_on)) return 'depends_on 必须是数组'
  if (n.editable && !Array.isArray(n.editable)) return 'editable 必须是数组'
  if (n.readonly && !Array.isArray(n.readonly)) return 'readonly 必须是数组'
  return ''
}

/**
 * 把 report 的 HTML 拷进 canvas/<sid>/（画布只伺服这个目录，放别处 iframe 会 403）。
 * 返回 { file } 或 { error }。
 */
export function stageReport(root, sid, canvasDir, htmlRel) {
  const rel = String(htmlRel).replace(/^[/\\]+/, '')
  const abs = resolve(root, rel)
  if (!abs.startsWith(resolve(root) + require_sep())) return { error: `报告路径越界：${htmlRel}` }
  if (!existsSync(abs)) return { error: `报告文件不存在：${htmlRel}` }
  const sdir = join(root, canvasDir, sid)
  mkdirSync(sdir, { recursive: true })
  const name = `${payloadHash(rel + Date.now()).slice(7, 15)}-${basename(abs)}`
  const dest = join(sdir, name)
  copyFileSync(abs, dest)
  return { file: `${canvasDir}/${sid}/${name}` }
}

function require_sep() {
  return process.platform === 'win32' ? '\\' : '/'
}

/**
 * 媒体文件的落地：保证它在 canvas/<sid>/ 内（不在就拷进去）。
 * 返回 { media } 或 { error }。
 */
export function stageMedia(root, sid, canvasDir, pathOrMedia) {
  const rel = String(pathOrMedia).replace(/^[/\\]+/, '')
  const abs = resolve(root, rel)
  if (!abs.startsWith(resolve(root) + require_sep())) return { error: `媒体路径越界：${pathOrMedia}` }
  if (!existsSync(abs)) return { error: `媒体文件不存在：${pathOrMedia}` }
  // 已在 canvas/<sid>/ 内就直接用（生成产物本来就是落在那里）
  const inside = `${canvasDir}/${sid}/`
  if (rel.startsWith(inside)) return { media: rel }
  const sdir = join(root, canvasDir, sid)
  mkdirSync(sdir, { recursive: true })
  const name = `${payloadHash(rel + abs).slice(7, 15)}-${basename(abs)}`
  copyFileSync(abs, join(sdir, name))
  return { media: inside + name }
}

/**
 * 依赖边：从节点的 depends_on 取（**这是与旧实现的根本区别**——
 * 旧的是从生成参数 ref_nodes / prompt_node 反推，新的由 skill 显式声明）。
 */
export function edgesOfDependsOn(nodes) {
  const out = []
  const ids = new Set((nodes || []).map((n) => n.id))
  for (const n of nodes || []) {
    for (const up of n.params?.dependsOn || []) {
      if (ids.has(up) && up !== n.id) out.push({ from: up, to: n.id, kind: 'declared' })
    }
  }
  return out
}

/**
 * 人可改字段（A 类）与脚本维护字段（B/C 类）的分区。
 * 画布据此渲染：editable → 可编辑框；readonly → 只读折叠区。
 */
export function splitFields(node) {
  const p = node?.params || {}
  return {
    editable: Array.isArray(p.editable) ? p.editable : [],
    readonly: Array.isArray(p.readonly) ? p.readonly : [],
  }
}

/** 读回人改过的字段值（canvas_pull 用）：返回 { <field>: value }。 */
export function readEditableValues(node) {
  const { editable } = splitFields(node)
  const vals = node?.params?.values || {}
  const out = {}
  for (const f of editable) if (f in vals) out[f] = vals[f]
  return out
}

/** 节点上存的可编辑字段值：`params.values = { frame: '…', synopsis: '…' }`。 */
export function putValues(node, values) {
  if (!values || typeof values !== 'object') return node
  return { ...node, params: { ...(node.params || {}), values: { ...(node.params?.values || {}), ...values } } }
}

export { readFileSync, extname }
