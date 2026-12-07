/**
 * lib/context.js —— 上下文装配（P2.5）
 *
 * 设计：docs/context-assembly-design.md §3–§6。
 * 只做「算出来」：按 needs 解析上游、裁剪预算、去重、给来源标记；
 * 不写画布、不调模型。调用方（工具/路由）负责记账（ctxId / authoredWith）。
 *
 * 三条硬规则：
 *   1. 解析不到就进 `missing` 并出声，**不许静默当空**；
 *   2. 超预算按 priority 从低到高丢，丢掉的进 `dropped`；
 *   3. `mode:'attach'` 的槽不进文本（媒体不能当文字读），只进 attach 列表。
 */

import { getPath, hashValueV2, readDataset, datasetOf } from './dataset.js'
import { inputSha, parseRef } from './build.js'

export const DEFAULT_BUDGET = 4000
export const DEFAULT_MAX_CHARS = 400
export const DEFAULT_PRIORITY = 3

const toText = (v) => {
  if (v === undefined || v === null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return JSON.stringify(v, null, 2)
}

/** 把 needs 归一成 { version, slots, template, negativeTemplate }。 */
export function normalizeNeeds(needs) {
  if (!needs) return { version: 1, slots: [] }
  if (Array.isArray(needs)) return { version: 1, slots: needs.map((s) => (typeof s === 'string' ? { role: '', ref: s } : s)) }
  return {
    version: 1,
    slots: Array.isArray(needs.slots) ? needs.slots : [],
    ...(typeof needs.template === 'string' ? { template: needs.template } : {}),
    ...(typeof needs.negativeTemplate === 'string' ? { negativeTemplate: needs.negativeTemplate } : {}),
  }
}

/** 读一个文本槽的当前内容；媒体/资产 → attach。 */
function readSlot(slot, ctx) {
  const ref = String(slot?.ref || '').trim()
  if (!ref) return { ok: false, reason: '槽缺 ref' }
  const r = parseRef(ref)
  const project = ctx.project || { nodes: [] }

  if (r.type === 'asset') return { ok: true, attach: true, content: '', ref }

  if (r.type === 'node') {
    // 与 lib/refs.js 的 findNodeByRefHead 同一口径：引用头也认 entityId / plan key。
    const node = (project.nodes || []).find((n) => n.id === r.id)
      || (project.nodes || []).find((n) => String(n?.params?.entityId || '') === String(r.id))
      || (project.nodes || []).find((n) => String(n?.params?.key || '') === String(r.id))
    if (!node) return { ok: false, reason: `节点不存在：${r.id}` }
    if (r.field) {
      const got = getPath(node.params?.values || {}, r.field)
      if (!got.ok) return { ok: false, reason: `字段不存在：${r.id}#${r.field}` }
      return { ok: true, content: toText(got.value), ref, label: `${node.title || node.id} · ${r.field}` }
    }
    if (r.data) {
      const got = getPath(node.params?.data || {}, r.data)
      if (!got.ok) return { ok: false, reason: `data 不存在：${r.id}#data.${r.data}` }
      return { ok: true, content: toText(got.value), ref, label: `${node.title || node.id} · data.${r.data}` }
    }
    const content = node.content || toText(node.params?.values || {})
    return { ok: true, content, ref, label: node.title || node.id }
  }

  if (r.type === 'dataset') {
    const ds = datasetOf(project, r.name)
    if (!ds) return { ok: false, reason: `数据集未注册：${r.name}` }
    const read = readDataset(ctx.root, ds)
    if (!read.ok) return { ok: false, reason: read.error }
    if (!r.path) return { ok: true, content: toText(read.json), ref, label: r.name }
    const got = getPath(read.json, r.path)
    if (!got.ok) return { ok: false, reason: `路径不存在：${r.name}#${r.path}` }
    return { ok: true, content: toText(got.value), ref, label: `${r.name} · ${r.path}` }
  }

  if (r.type === 'file') {
    if (String(slot?.mode || '') === 'attach') return { ok: true, attach: true, content: '', ref }
    return { ok: false, reason: `文件引用不能读成文本：${ref}（请用 mode:'attach'）` }
  }
  return { ok: false, reason: `不支持的引用：${ref}` }
}

function clip(text, maxChars, truncate) {
  const s = String(text ?? '')
  const max = Number(maxChars) === Infinity
    ? Infinity
    : (Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Number(maxChars) : DEFAULT_MAX_CHARS)
  if (!Number.isFinite(max)) return { text: s, truncated: false, chars: s.length }
  if (s.length <= max) return { text: s, truncated: false, chars: s.length }
  return {
    text: String(truncate) === 'tail' ? s.slice(-max) : s.slice(0, max),
    truncated: true,
    chars: max,
    originalChars: s.length,
  }
}

/**
 * 解析 needs。
 * @param {object|array} needs
 * @param {{project:object, root:string, purpose?:string, budget?:number}} ctx
 */
export function resolveNeeds(needs, ctx = {}) {
  const spec = normalizeNeeds(needs)
  const budget = Number.isFinite(Number(ctx.budget)) && Number(ctx.budget) > 0 ? Number(ctx.budget) : DEFAULT_BUDGET
  const packet = {}
  const attach = []
  const missing = []
  const dropped = []
  const inputs = []
  const order = []
  const seen = new Set()

  for (const [i, slot] of spec.slots.entries()) {
    const role = String(slot?.role || `slot${i + 1}`)
    const ref = String(slot?.ref || '')
    const got = readSlot(slot, ctx)
    if (!got.ok) { missing.push({ role, ref, reason: got.reason, ...(slot?.verbatim === true ? { verbatim: true } : {}) }); continue }

    if (got.attach || String(slot?.mode || '') === 'attach') {
      // 媒体槽不占字符预算，只进 attach（同 ref 去重）
      const key = 'attach|' + ref
      if (!seen.has(key)) {
        seen.add(key)
        attach.push({ role, ref, assetId: /^asset:/.test(ref) ? ref.slice(6) : ref, label: got.label || ref })
        inputs.push({ role, ref, sha: null, ...(slot?.verbatim === true ? { verbatim: true } : {}) })
      }
      continue
    }

    const sha = inputSha(ref, ctx)
    const key = ref + '|' + (sha.ok ? sha.sha : '')
    if (seen.has(key)) continue
    seen.add(key)

    const clipped = clip(got.content, slot?.maxChars, slot?.truncate)
    packet[role] = { sha: sha.ok ? sha.sha : null, chars: clipped.chars, content: clipped.text, ref, ...(clipped.truncated ? { truncated: true, originalChars: clipped.originalChars } : {}) }
    inputs.push({ role, ref, sha: sha.ok ? sha.sha : null, ...(slot?.verbatim === true ? { verbatim: true } : {}) })
    order.push({ role, priority: Number.isFinite(Number(slot?.priority)) ? Number(slot.priority) : DEFAULT_PRIORITY })
  }

  // 超预算：按 priority 从低到高丢（数字越大越先丢），丢掉的必须出声
  let total = () => Object.values(packet).reduce((n, x) => n + (Number(x.chars) || 0), 0)
  while (total() > budget && order.length) {
    const sorted = [...order].sort((a, b) => (b.priority - a.priority) || (order.indexOf(b) - order.indexOf(a)))
    const victim = sorted[0]
    const x = packet[victim.role]
    if (!x) { order.splice(order.indexOf(victim), 1); continue }
    dropped.push({ role: victim.role, chars: x.chars, why: `超总预算 ${budget}，按 priority=${victim.priority} 丢弃` })
    delete packet[victim.role]
    order.splice(order.indexOf(victim), 1)
  }

  // 渲染：有 template 用 template，否则逐段带 [role @sha] 标记
  const mark = (role) => {
    const x = packet[role]
    const s = x?.sha ? String(x.sha).replace(/^sha256:/, '').slice(0, 6) : 'na'
    return `[${role} @${s}]`
  }
  const fill = (tpl) => String(tpl).replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, k) => packet[k]?.content ?? '')
  const render = typeof spec.template === 'string'
    ? fill(spec.template)
    : Object.entries(packet).map(([role, x]) => `${mark(role)} ${x.content}`).join('\n\n')
  const renderNegative = typeof spec.negativeTemplate === 'string' ? fill(spec.negativeTemplate) : ''

  const ctxId = 'ctx_' + hashValueV2({ slots: inputs.map((x) => [x.role, x.ref, x.sha]) }).replace(/^(?:[a-z0-9]+:)+/i, '').slice(0, 12)
  return { ctxId, packet, attach, missing, dropped, render, renderNegative, inputs, chars: total(), budget, purpose: String(ctx.purpose || 'author') }
}

/** 预算/裁剪的简短说明（给工具输出与 UI 用）。 */
export function describePacket(result) {
  const parts = [`${Object.keys(result.packet || {}).length} 个文本槽`]
  if ((result.attach || []).length) parts.push(`${result.attach.length} 个媒体槽`)
  if ((result.missing || []).length) parts.push(`${result.missing.length} 个缺失`)
  if ((result.dropped || []).length) parts.push(`${result.dropped.length} 个被丢弃`)
  return parts.join(' · ')
}

/**
 * 生成路径（档 3）：节点只给 nodeId 时，由 needs 算最终 prompt 与 attach 参考。
 * 返回 null 表示该节点没有 needs（调用方按原逻辑走）。
 */
export function generationInput(node, ctx = {}) {
  const needs = node?.params?.needs
  if (!needs) return null
  // 生成路径不进 agent：单槽不按 author 的 400 字默认截断（长画风锁/走位句不能被悄悄砍），
  // 总预算也放到足够大（生成不裁内容）。
  const spec = normalizeNeeds(needs)
  const slots = spec.slots.map((x) => (x && typeof x === 'object' && x.maxChars === undefined ? { ...x, maxChars: Infinity } : x))
  const res = resolveNeeds({ ...spec, slots }, { ...ctx, purpose: 'generate', budget: Number(ctx.budget) || 1_000_000 })
  return {
    prompt: res.render,
    negative: res.renderNegative || '',
    refs: res.attach.map((a) => a.ref),
    inputs: res.inputs,
    ctxId: res.ctxId,
    missing: res.missing,
    verbatimRefs: res.inputs.filter((x) => x.verbatim === true).map((x) => x.ref),
    missingVerbatim: res.missing.filter((x) => x.verbatim === true),
  }
}

/** 合并 build.inputs：同 ref 以新的为准，其余保留（生成路径要同时记 recipe 与 needs）。 */
export function mergeInputs(existing, incoming) {
  const out = []
  const seen = new Set()
  for (const x of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    const ref = String(x?.ref || '')
    if (!ref) continue
    const i = out.findIndex((y) => y.ref === ref)
    if (i >= 0) {
      // 不拿 `sha:null` 覆盖已算好的精确指纹；kind 也保留（attach 槽的 kind 可能为空）。
      const cur = out[i]
      out[i] = { ...cur, ...x, sha: x?.sha ?? cur?.sha ?? null, kind: x?.kind || cur?.kind || '' }
      continue
    }
    if (seen.has(ref)) continue
    seen.add(ref)
    out.push(x)
  }
  return out
}
