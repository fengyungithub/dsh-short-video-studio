#!/usr/bin/env node
/**
 * migrate-canvas-v2 —— 画布 v2 存量迁移（P1.5）
 *
 * 做三件事（默认 dry-run，只读）：
 *   1. 把媒体节点的 `ref_nodes` / `ref_owners`（文件路径 / 裸 id / 资产 id）归一到
 *      `node:<id>` / `node:<id>#view:<view>` / `asset:<id>` / 文件路径（兜底），并写 `params.build`；
 *   2. 同一媒体文件被多个 image/video/audio 节点引用时，保留一个 owner，其余标 `deprecated`
 *      （**只标记，不删除**）；
 *   3. 输出可复核的统计：可归一 / 退化为文件 / 无法解析 / 重复产物组。
 *
 * 用法：
 *   node scripts/migrate-canvas-v2.mjs --project <ws>/canvas/<sid>/project.json            # dry-run
 *   node scripts/migrate-canvas-v2.mjs --project ... --apply                              # 写入
 *   node scripts/migrate-canvas-v2.mjs --project ... --root <ws> --json
 *
 * 不重写历史、不删节点、不删文件；`--apply` 只写 project.json（原子替换）。
 */
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { inputSha, mediaSha, canonicalRef, parseRef } from '../lib/build.js'
import { stableStringify } from '../lib/dataset.js'

const MEDIA_KINDS = new Set(['image', 'video', 'audio'])

/** 从 <root>/canvas/<sid>/project.json 推 root；推不出就用 cwd。 */
export function deriveRoot(projectPath) {
  const abs = resolve(String(projectPath || ''))
  const m = /^(.*)[/\\]canvas[/\\][^/\\]+[/\\]project\.json$/.exec(abs)
  return m ? m[1] : process.cwd()
}

/**
 * 算迁移方案（纯计算 + 受控读文件），不写盘。
 * @returns {{actions:Array, duplicates:Array, stats:object}}
 */
export function planMigration(project, root) {
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const actions = []
  const ctx = { project, root }

  const SLOTS = [
    ['ref_nodes', 'ref', true],
    ['first_frame_node', 'frame', false],
    ['last_frame_node', 'frame', false],
    ['audio_ref_nodes', 'audio_ref', true],
    ['ref_video_nodes', 'video_ref', true],
    ['continuity_from', 'continuity', false],
    ['prompt_node', 'prompt', false],
  ]
  const refsOf = (node) => {
    const p = node.params || {}
    const out = []
    for (const [slot, role, many] of SLOTS) {
      const raw = p[slot]
      if (raw === undefined || raw === null || raw === '') continue
      for (const r of (many ? (Array.isArray(raw) ? raw : [raw]) : [raw])) {
        if (r !== undefined && r !== null && String(r) !== '') out.push({ raw: String(r), role })
      }
    }
    // ref_owners 只在没有 ref_nodes 时兜底（它与 ref_nodes 是同一批引用的两种表示）
    if (!out.length && Array.isArray(p.ref_owners)) {
      for (const raw of p.ref_owners) if (byId.has(String(raw))) out.push({ raw: String(raw), role: 'ref' })
    }
    return out
  }

  /** 文件路径 → 最精确的节点/视图引用；解析不到保留文件路径。 */
  const normalizeFile = (p) => {
    for (const n of nodes) {
      const views = Array.isArray(n.params?.values?.views) ? n.params.values.views : []
      const v = views.find((x) => String(x?.file || '') === String(p))
      if (v?.view) return `node:${n.id}#view:${v.view}`
    }
    const mediaNode = nodes.find((n) => MEDIA_KINDS.has(n.kind) && String(n.media || '') === String(p))
    if (mediaNode) return `node:${mediaNode.id}`
    return String(p)
  }

  const normalizeRef = (raw) => {
    const s = String(raw || '').trim()
    if (!s) return ''
    if (/^(node|dataset|asset):/.test(s)) return s
    if (byId.has(s)) return `node:${s}`
    const r = parseRef(s)
    if (r.type === 'asset') return canonicalRef(s)
    if (r.type === 'file') return normalizeFile(s)
    return s
  }

  for (const node of nodes) {
    if (!MEDIA_KINDS.has(node.kind)) continue
    const p = node.params || {}
    const existing = Array.isArray(p.build?.inputs) ? p.build.inputs : null
    // 空输入的 build 也是「已迁移」（文生图产物没有上游输入），不再重写。
    if (existing) { actions.push({ nodeId: node.id, title: node.title, action: 'skip', reason: '已有 build.inputs' }); continue }
    const refs = refsOf(node)
    const inputs = []
    const seen = new Set()
    let unresolved = 0
    for (const item of refs) {
      const raw = item.raw
      const ref = normalizeRef(raw)
      if (!ref || seen.has(ref)) continue
      seen.add(ref)
      const got = inputSha(ref, ctx)
      if (!got.ok) unresolved++
      inputs.push({
        role: item.role,
        ref,
        sha: got.ok ? got.sha : null,
        kind: got.kind,
        ...(got.ok ? {} : { unresolved: got.reason }),
      })
    }
    const out = node.media ? mediaSha(root, node.media) : null
    const at = Number(p.builtAt) || Number(node.updatedAt) || Number(node.createdAt) || Date.now()
    const next = {
      ...p,
      build: {
        v: 1,
        at,
        recipeHash: 'sha256:migrated:' + stableStringify(inputs.map((i) => i.ref)).slice(0, 8),
        inputs,
        ...(out?.ok ? { output: { sha: out.sha, media: String(node.media) } } : {}),
        configRev: Number(project?.settings?.rev) || 0,
        migratedFrom: refs.length ? 'refs' : 'none',
        ...(unresolved ? { unresolved } : {}),
      },
    }
    node.params = next
    actions.push({ nodeId: node.id, title: node.title, action: 'migrate', refs: refs.length, inputs: inputs.length, unresolved })
  }

  // refMedia：卡片字段存的是产物节点 id；迁移期还存着旧路径的，按 media 反查产物节点换掉。
  const refMedia = { converted: 0, unresolved: [] }
  for (const node of nodes) {
    const fields = Array.isArray(node.params?.fields) ? node.params.fields : []
    for (const f of fields) {
      if (String(f?.type) !== 'refMedia' || !String(f?.key || '').trim()) continue
      const key = String(f.key)
      const v = node.params?.values?.[key]
      if (typeof v !== 'string' || !v.trim() || byId.has(v)) continue
      const candidates = nodes.filter((n) => MEDIA_KINDS.has(n.kind) && String(n.media || '') === v)
      const art = candidates.find((n) => n.params?.auxiliary !== true) || candidates[0]
      if (art) { node.params.values[key] = art.id; refMedia.converted += 1 }
      else refMedia.unresolved.push({ nodeId: node.id, field: key, value: v })
    }
  }

  // 被别的节点按 id 引用的产物不能被归档（否则引用它的产物会指向一个已废弃节点）。
  const referenced = new Set()
  for (const n of nodes) {
    const p = n.params || {}
    for (const key of ['ref_nodes', 'ref_owners', 'dependsOn', 'sources', 'audio_ref_nodes', 'ref_video_nodes']) {
      for (const raw of (Array.isArray(p[key]) ? p[key] : [])) if (byId.has(String(raw))) referenced.add(String(raw))
    }
    for (const key of ['first_frame_node', 'last_frame_node', 'continuity_from', 'prompt_node']) {
      if (p[key] && byId.has(String(p[key]))) referenced.add(String(p[key]))
    }
    for (const input of (Array.isArray(p.build?.inputs) ? p.build.inputs : [])) {
      const m = /^node:([^#\s]+)/.exec(String(input?.ref || ''))
      if (m && byId.has(m[1])) referenced.add(m[1])
    }
  }
  // 批准账本 / mediaRecords / refMedia 指向的节点也不能归档（否则账本与卡片引用悬空）。
  for (const id of (Array.isArray(project?.approvals?.assets?.nodeIds) ? project.approvals.assets.nodeIds : [])) {
    if (byId.has(String(id))) referenced.add(String(id))
  }
  for (const n of nodes) {
    const mr = n.params?.mediaRecords
    if (mr && typeof mr === 'object') for (const id of Object.values(mr)) if (byId.has(String(id))) referenced.add(String(id))
    const fields = Array.isArray(n.params?.fields) ? n.params.fields : []
    for (const f of fields) {
      if (String(f?.type) !== 'refMedia') continue
      const v = n.params?.values?.[f.key]
      if (byId.has(String(v))) referenced.add(String(v))
    }
  }

  // 重复产物：同 media 的媒体节点只留一个 owner，其余标 deprecated。
  const groups = new Map()
  for (const n of nodes) {
    if (!MEDIA_KINDS.has(n.kind) || !n.media) continue
    const key = String(n.media)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(n)
  }
  const duplicates = []
  for (const [media, list] of groups) {
    if (list.length < 2) continue
    // 保留：auxiliary owner 记录（批准账本认它）优先；否则最早创建的那个。
    const keep = list.find((n) => n.params?.auxKind === 'owner-media' && referenced.has(n.id))
      || list.find((n) => n.params?.auxKind === 'owner-media')
      || list.find((n) => referenced.has(n.id))
      || list.find((n) => n.params?.auxiliary === true)
      || [...list].sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))[0]
    const drop = list.filter((n) => n !== keep && !referenced.has(n.id) && n.params?.deprecated !== true)
    if (!drop.length) continue
    for (const n of drop) n.params = { ...(n.params || {}), deprecated: true, archivedBy: 'migrate-canvas-v2' }
    duplicates.push({ media, keep: keep.id, keepTitle: keep.title, archived: drop.map((n) => ({ id: n.id, title: n.title })) })
  }

  const stats = {
    nodes: nodes.length,
    mediaNodes: nodes.filter((n) => MEDIA_KINDS.has(n.kind)).length,
    migrated: actions.filter((a) => a.action === 'migrate').length,
    skipped: actions.filter((a) => a.action === 'skip').length,
    inputs: actions.reduce((a, x) => a + (x.inputs || 0), 0),
    unresolved: actions.reduce((a, x) => a + (x.unresolved || 0), 0),
    duplicateGroups: duplicates.length,
    archivedNodes: duplicates.reduce((a, d) => a + d.archived.length, 0),
    refMediaConverted: refMedia.converted,
    refMediaUnresolved: refMedia.unresolved.length,
  }
  return { actions, duplicates, stats }
}

/** 写回 project.json（tmp + rename）。 */
export function writeProject(projectPath, project) {
  const abs = resolve(projectPath)
  const tmp = abs + '.tmp-' + process.pid
  writeFileSync(tmp, JSON.stringify(project, null, 2) + '\n')
  renameSync(tmp, abs)
  return abs
}

function main(argv) {
  const arg = (name, fallback = null) => {
    const i = argv.indexOf(name)
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback
  }
  const projectPath = arg('--project')
  if (!projectPath) {
    console.error('用法：node scripts/migrate-canvas-v2.mjs --project <ws>/canvas/<sid>/project.json [--root <ws>] [--apply] [--json]')
    process.exit(2)
  }
  const apply = argv.includes('--apply')
  const json = argv.includes('--json')
  const abs = resolve(projectPath)
  const root = resolve(arg('--root') || deriveRoot(abs))
  const project = JSON.parse(readFileSync(abs, 'utf8'))
  const { actions, duplicates, stats } = planMigration(project, root)
  if (apply) writeProject(abs, project)
  if (json) {
    console.log(JSON.stringify({ project: abs, root, applied: apply, stats, actions, duplicates }, null, 2))
    return
  }
  console.log(`${apply ? '已写入' : 'dry-run'}：${abs}`)
  console.log(`  媒体节点 ${stats.mediaNodes} 个：迁移 ${stats.migrated}、跳过 ${stats.skipped}、输入 ${stats.inputs} 条、不可解析 ${stats.unresolved}`)
  console.log(`  重复产物 ${stats.duplicateGroups} 组，将归档 ${stats.archivedNodes} 个节点`)
  console.log(`  refMedia 转换：${stats.refMediaConverted} 个字段；不可解析 ${stats.refMediaUnresolved}`)
  for (const a of actions.filter((x) => x.action === 'migrate' && x.refs)) {
    console.log(`  · ${a.title || a.nodeId}：${a.refs} 个引用 → ${a.inputs} 条输入${a.unresolved ? `（${a.unresolved} 条不可解析）` : ''}`)
  }
  for (const d of duplicates) {
    console.log(`  · 重复 ${d.media.split('/').pop()}：保留 ${d.keepTitle || d.keep}，归档 ${d.archived.map((x) => x.title || x.id).join(' / ')}`)
  }
  if (!apply) console.log('  （dry-run，未写入；确认后加 --apply）')
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2))
