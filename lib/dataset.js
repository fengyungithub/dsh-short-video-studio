/**
 * lib/dataset.js —— 数据集注册表与「画布节点 ↔ JSON 一格」的映射（重构期 3）
 *
 * 设计依据：docs/refactor-skill-first-architecture.md §5 + 决策 D2 / Q-A…Q-F。
 *
 * 一句话：**JSON 是真相，画布是投影，两者双向可回写。**
 * 本模块只做「定位与搬运」——它**不认识任何片型的结构**，只认 JSON Pointer 路径。
 *
 * 关键决策（已拍板）：
 *   Q-A 粒度    节点级 `path` + 字段级 `dirty`
 *   Q-B 内容    提示词节点的 content 只存 `h3Prompt` 原文，一字不多
 *   Q-C 来源    调用方显式给 `source:{dataset,path,fields}`；插件纯搬运，不解析 JSON 结构
 *   Q-D 脏判定  编辑接口置 `dirty` + `baseHash` 指纹兜底
 *   Q-E 冲突    只做单边；两边都改 → 拒绝回写并列出冲突
 *
 * 本模块是**纯函数 + 受控 I/O**（只碰 datasets 里登记的 jsonPath），不写画布。
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

// ---------------------------------------------------------------------------
// JSON Pointer（RFC 6901 的简化子集 + 数组下标）
//
// 接受两种写法，都是等价可读的：
//   "episodes[0].segments[1].h3Prompt"   ← 推荐（人读友好）
//   "/episodes/0/segments/1/h3Prompt"    ← 标准 JSON Pointer
// ---------------------------------------------------------------------------

/** 把 a[0].b.c 或 /a/0/b/c 归一成路径段数组。 */
export function parseJsonPath(path) {
  const raw = String(path == null ? '' : path).trim()
  if (!raw) return []
  if (raw.startsWith('/')) {
    return raw.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
  }
  const segs = []
  const re = /([^.[\]]+)|\[(\d+)\]/g
  let m
  while ((m = re.exec(raw))) segs.push(m[1] !== undefined ? m[1] : m[2])
  return segs
}

/** 按路径段读值；取不到返回 {ok:false}。 */
export function getPath(root, path) {
  const segs = parseJsonPath(path)
  let cur = root
  for (const seg of segs) {
    if (cur == null) return { ok: false, reason: `路径在「${seg}」处断开` }
    if (Array.isArray(cur)) {
      const i = Number(seg)
      if (!Number.isInteger(i) || i < 0 || i >= cur.length) return { ok: false, reason: `数组下标越界：${seg}` }
      cur = cur[i]
    } else if (typeof cur === 'object') {
      if (!(seg in cur)) return { ok: false, reason: `缺键：${seg}` }
      cur = cur[seg]
    } else {
      return { ok: false, reason: `在「${seg}」处遇到标量` }
    }
  }
  return { ok: true, value: cur }
}

/**
 * 按路径写值。
 * `createMissing=true`（缺省）时沿途缺的对象/数组会建出来——但**不会**凭空造数组元素。
 */
export function setPath(root, path, value, { createMissing = true } = {}) {
  const segs = parseJsonPath(path)
  if (!segs.length) return { ok: false, reason: '空路径' }
  let cur = root
  for (let i = 0; i < segs.length - 1; i += 1) {
    const seg = segs[i]
    const nextSeg = segs[i + 1]
    if (Array.isArray(cur)) {
      const idx = Number(seg)
      if (!Number.isInteger(idx) || idx < 0) return { ok: false, reason: `非法数组下标：${seg}` }
      if (idx >= cur.length) return { ok: false, reason: `数组下标越界：${seg}（不凭空造元素）` }
      cur = cur[idx]
      continue
    }
    if (cur == null || typeof cur !== 'object') return { ok: false, reason: `在「${seg}」处无法继续` }
    if (!(seg in cur) || cur[seg] == null) {
      if (!createMissing) return { ok: false, reason: `缺键：${seg}` }
      cur[seg] = /^\d+$/.test(nextSeg) ? [] : {}
    }
    cur = cur[seg]
  }
  const last = segs[segs.length - 1]
  if (Array.isArray(cur)) {
    const idx = Number(last)
    if (!Number.isInteger(idx) || idx < 0) return { ok: false, reason: `非法数组下标：${last}` }
    if (idx >= cur.length) return { ok: false, reason: `数组下标越界：${last}（不凭空造元素）` }
    cur[idx] = value
    return { ok: true }
  }
  if (cur == null || typeof cur !== 'object') return { ok: false, reason: `目标处不是对象` }
  cur[last] = value
  return { ok: true }
}

/** 内容的稳定指纹（与 JSON 序列化顺序无关：字符串直接 hash，其余走稳定化序列化）。 */
export function hashValue(value) {
  const text = typeof value === 'string' ? value : stableStringify(value)
  return 'sha256:' + createHash('sha256').update(text).digest('hex').slice(0, 16)
}

/**
 * 类型安全的字段指纹（v2）。
 *
 * 为什么需要：v1 对字符串直接散列、对其它值走 JSON 序列化，于是
 * `hashValue('1') === hashValue(1)`、`'true' === true` —— 字段从字符串变成数字
 * （或反过来）时指纹不变，冲突检测会漏报。
 *
 * v2 统一走 stableStringify（字符串会带引号），再打版本前缀。前缀同时充当
 * 迁移标记：比较时按记录值的前缀决定用哪套算法，老项目的旧基线不用批量迁移。
 */
export const HASH_V2_PREFIX = 'sha256:v2:'
export function hashValueV2(value) {
  return HASH_V2_PREFIX + createHash('sha256').update('v2:' + stableStringify(value)).digest('hex').slice(0, 16)
}

/**
 * 已记录的基线是否等于当前值。
 *   · v2 基线 → 严格按类型比较；
 *   · v1 旧基线 → 先按旧算法比，也接受 v2（便于老项目逐步升级）。
 */
export function baseMatches(recorded, value) {
  const h = String(recorded || '')
  if (!h) return false
  if (h.startsWith(HASH_V2_PREFIX)) return hashValueV2(value) === h
  return hashValue(value) === h || hashValueV2(value) === h
}

/** 键排序后的 JSON 序列化（用于指纹，不用于写盘）。 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
}

/** 把值转成节点 content（字符串原样；非字符串走稳定化 JSON）。 */
export function toContent(value) {
  return typeof value === 'string' ? value : stableStringify(value)
}

// ---------------------------------------------------------------------------
// 数据集注册表
// ---------------------------------------------------------------------------

/**
 * 读数据集声明；不存在时按 jsonPath 建一条（rev=0）。
 * `project.datasets = { <name>: { jsonPath, rev, sha256 } }`
 */
export function datasetOf(project, name) {
  const ds = project?.datasets || {}
  return ds[name] || null
}

/** 工作区内的相对路径 → 绝对路径（越界拒绝）。 */
export function resolveInside(root, relPath) {
  const rel = String(relPath || '').replace(/^[/\\]+/, '')
  const abs = resolve(root, rel)
  const base = resolve(root)
  const back = relative(base, abs)
  if (!back || back.startsWith('..') || isAbsolute(back) || back.split(sep).includes('..')) return null
  return abs
}

/** 读取数据集 JSON（不缓存；调用方自己决定读几次）。 */
export function readDataset(root, ds) {
  const abs = resolveInside(root, ds?.jsonPath)
  if (!abs) return { ok: false, error: `数据集路径越界：${ds?.jsonPath}` }
  if (!existsSync(abs)) return { ok: false, error: `数据集文件不存在：${ds.jsonPath}` }
  try {
    const text = readFileSync(abs, 'utf8')
    return { ok: true, text, abs, json: JSON.parse(text), sha256: hashFile(text) }
  } catch (e) {
    return { ok: false, error: `数据集 JSON 解析失败：${e?.message || e}` }
  }
}

export function hashFile(text) {
  return 'sha256:' + createHash('sha256').update(String(text || '')).digest('hex').slice(0, 16)
}

/** 原子写回数据集（tmp + rename），并更新注册表的 rev / sha256。 */
export function writeDataset(root, project, name, json) {
  const ds = datasetOf(project, name)
  if (!ds) return { ok: false, error: `未知数据集：${name}` }
  const abs = resolveInside(root, ds.jsonPath)
  if (!abs) return { ok: false, error: `数据集路径越界：${ds.jsonPath}` }
  try {
    mkdirSync(dirname(abs), { recursive: true })
    const text = JSON.stringify(json, null, 2) + '\n'
    const tmp = abs + '.tmp-' + process.pid
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, abs)
    const next = { ...ds, rev: (Number(ds.rev) || 0) + 1, sha256: hashFile(text) }
    project.datasets = { ...(project.datasets || {}), [name]: next }
    return { ok: true, rev: next.rev, sha256: next.sha256, abs }
  } catch (e) {
    return { ok: false, error: `写回失败：${e?.message || e}` }
  }
}

/** 注册一个数据集（幂等：已登记则只刷新 sha256）。 */
export function registerDataset(root, project, name, jsonPath) {
  const abs = resolveInside(root, jsonPath)
  if (!abs) return { ok: false, error: `路径越界：${jsonPath}` }
  if (!existsSync(abs)) return { ok: false, error: `文件不存在：${jsonPath}` }
  const prev = datasetOf(project, name)
  const text = readFileSync(abs, 'utf8')
  const next = { jsonPath: String(jsonPath).replace(/^[/\\]+/, ''), rev: prev?.rev || 0, sha256: hashFile(text) }
  project.datasets = { ...(project.datasets || {}), [name]: next }
  return { ok: true, dataset: next, prev }
}

// ---------------------------------------------------------------------------
// 脏判定与回写（Q-D / Q-E）
// ---------------------------------------------------------------------------

/**
 * 判定节点是否"人改过"（Q-D：a+b）。
 *
 *   a（事件标记）：编辑接口把字段名写进 `params.dirty` —— 最可靠，先看它。
 *   b（指纹兜底）：`params.source.baseHash` 与当前 content 的指纹比对 —— 覆盖不走编辑接口的写入。
 *
 * 返回 `{ dirty: string[], byFingerprint: boolean }`。`dirty` 是**字段名**（Q-A 分层：字段级）。
 */
export function dirtyFieldsOf(node) {
  const params = node?.params || {}
  const src = params.source || {}
  const declared = Array.isArray(params.dirty) ? params.dirty.filter((x) => typeof x === 'string') : []
  if (declared.length) return { dirty: declared, byFingerprint: false }
  // 没有事件标记 → 指纹兜底
  if (!src.baseHash) return { dirty: [], byFingerprint: false }
  if (baseMatches(src.baseHash, String(node.content ?? ''))) return { dirty: [], byFingerprint: false }
  const fields = Array.isArray(src.fields) && src.fields.length
    ? src.fields
    : (Array.isArray(params.dirtyFields) ? params.dirtyFields : [])
  return { dirty: fields, byFingerprint: true }
}

/**
 * 收集某数据集上所有"画布改过"的节点（Q-E：单边检测用的输入）。
 * @returns {Array<{nodeId, path, fields, content, byFingerprint}>}
 */
export function collectCanvasEdits(project, datasetName) {
  const out = []
  for (const node of (project?.nodes || [])) {
    const src = node?.params?.source
    if (!src || src.dataset !== datasetName) continue
    const { dirty, byFingerprint } = dirtyFieldsOf(node)
    if (!dirty.length) continue
    out.push({
      nodeId: node.id,
      title: node.title || '',
      path: src.path,
      fields: dirty,
      content: String(node.content ?? ''),
      byFingerprint,
    })
  }
  return out
}

/**
 * 把"画布改过的字段"回写进 json（就地修改传入的 json 对象，不写盘）。
 *
 * Q-E：**只做单边**——调用方要先确认"JSON 侧自上次投影以来没变过"，才能调这里。
 *
 * @returns {{ applied: Array, skipped: Array }}
 */
export function applyEditsToJson(json, edits, ds) {
  const applied = []
  const skipped = []
  for (const edit of edits) {
    const node = { params: { source: ds } }  // 占位，真实校验在 collectCanvasEdits
    const target = getPath(json, edit.path)
    if (!target.ok) {
      skipped.push({ ...edit, reason: `画布路径在 JSON 里取不到：${target.reason}` })
      continue
    }
    const obj = target.value
    // 目标必须是对象（Q-A：path 指到一个 JSON 对象，fields 是其中的键）
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
      skipped.push({ ...edit, reason: 'path 指向的不是对象（Q-A 要求节点级 path 指向一个 JSON 对象）' })
      continue
    }
    const done = []
    for (const field of edit.fields) {
      if (!(field in obj)) {
        skipped.push({ ...edit, field, reason: `JSON 对象里没有字段「${field}」` })
        continue
      }
      // 单字段节点（content 就是一个字符串）：直接写
      const before = obj[field]
      const nextValue = edit.content
      if (toContent(before) === nextValue) continue   // 没变
      obj[field] = nextValue
      done.push(field)
    }
    if (done.length) applied.push({ ...edit, fields: done })
  }
  return { applied, skipped }
}

/**
 * 检测"两边都改过"（Q-E 的冲突面）。
 *
 * @returns {Array<{path, fields, why}>}  空数组 = 可以安全回写
 */
export function detectConflicts(json, ds, project) {
  const conflicts = []
  const nodesOnDataset = (project?.nodes || []).filter((n) => n?.params?.source?.dataset === ds?.name)
  for (const node of nodesOnDataset) {
    const src = node.params.source
    if (!src.baseHash) continue
    const current = getPath(json, src.path)
    if (!current.ok) continue
    const obj = current.value
    if (!obj || typeof obj !== 'object') continue
    const fields = Array.isArray(src.fields) ? src.fields : []
    const canvasChanged = dirtyFieldsOf(node).dirty.length > 0
    const jsonChanged = fields.some((f) => f in obj && src.baseValue?.[f] && !baseMatches(src.baseValue[f], obj[f]))
    if (canvasChanged && jsonChanged) {
      conflicts.push({
        nodeId: node.id,
        title: node.title || '',
        path: src.path,
        fields: fields.filter((f) => f in obj),
        why: '画布与 JSON 自上次投影后都改过（Q-E 只做单边，需人工处理）',
      })
    }
  }
  return conflicts
}
