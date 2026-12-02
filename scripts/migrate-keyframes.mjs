#!/usr/bin/env node
/**
 * scripts/migrate-keyframes.mjs —— 存量分镜图 → 帧节点（C 方案迁移）
 *
 * 背景：C 方案（2026-12-02 拍板）把「分镜帧」从段卡里的一个路径字符串
 * （`cuts[i].picture`）升级成独立的 `image` 节点（id `kf-<段号>-<切序>`，带版本/配方）。
 * 存量项目里已经有 picture、但没有帧节点/`keyframeId`，本脚本把它们补上。
 *
 * 用法：
 *   node scripts/migrate-keyframes.mjs --session <sid> [--workspace <root>] [--apply]
 *   node scripts/migrate-keyframes.mjs --session <sid> --sync-pointers   # 帧节点是真相源 → 修指针
 *
 * 默认 dryRun：只打印会补什么。`--apply` 才写 project.json 与各 dataset JSON。
 * 幂等：已有帧节点（且 media 一致）的 cut 跳过；media 不一致的记冲突、不覆盖。
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { keyframeNodeId, ensureImageNode, ensureGroupOrder, keyframeRefSpecOf } from '../lib/canvas-media.js'

export const KEYFRAME_GROUP = '⑥ 分镜图'
const KEYFRAME_GROUP_AFTER = '⑥ 分镜'

const str = (v) => (v == null ? '' : String(v)).trim()

/** 段号：优先 data.id，其次节点 meta.segment，最后退回节点标题。 */
export function segmentIdOf(node) {
  const d = node?.params?.data || {}
  return str(d.id) || str(node?.params?.meta?.segment) || str(node?.title) || str(node?.id)
}


/**
 * 指针同步（`--sync-pointers`）：以**帧节点**为准修段卡 `cuts[i].picture`。
 *
 * 与迁移方向相反：迁移是「用已有 picture 建节点」，这个模式是「帧节点已经重抽过、
 * 段卡指针还停在旧图」时把指针拨到节点当前媒体（本项目真发生过：GUI 里点帧卡抽卡，
 * 节点进了新版本，但 cut.picture 没动 → 一致性门报漂移）。
 */
export function syncPointers(project) {
  const fixed = []
  for (const node of (project?.nodes || [])) {
    const meta = node?.params?.meta || {}
    if (meta.role !== 'keyframe') continue
    const media = String(node.media || '')
    if (!media) continue
    const cutIndex = Number(meta.cutIndex)
    if (!Number.isFinite(cutIndex)) continue
    const seg = (project.nodes || []).find((n) => meta.segmentEntityId && n.params?.entityId === meta.segmentEntityId)
      || (project.nodes || []).find((n) => meta.segmentKey && n.params?.key === meta.segmentKey)
    const cut = seg?.params?.data?.cuts?.[cutIndex]
    if (!seg || !cut) continue
    if (String(cut.picture || '') === media && String(cut.keyframeId || '') === node.id) continue
    fixed.push({ segmentId: String(seg?.params?.data?.id || meta.segmentId || ''), cutIndex, keyframeId: node.id, from: String(cut.picture || ''), to: media })
    cut.picture = media
    cut.keyframeId = node.id
    const vc = seg?.params?.values?.cuts
    if (Array.isArray(vc) && vc[cutIndex]) { vc[cutIndex].picture = media; vc[cutIndex].keyframeId = node.id }
  }
  return fixed
}

/** 纯计算：给定 project，产出「要补的帧节点」与「要写回的 dataset 字段」。 */
export function planMigration(project) {
  const actions = []
  const conflicts = []
  const datasetUpdates = new Map() // jsonPath -> { nodeId, path, sets: [{ i, keyframeId }] }
  for (const node of (project?.nodes || [])) {
    const cuts = node?.params?.data?.cuts
    if (!Array.isArray(cuts) || !cuts.length) continue
    if (!node?.params?.source?.dataset) continue
    const segmentId = segmentIdOf(node)
    cuts.forEach((cut, i) => {
      const picture = str(cut?.picture)
      if (!picture) return
      const kfId = keyframeNodeId(segmentId, i)
      const existing = (project.nodes || []).find((n) => n.id === kfId) || null
      if (existing && str(existing.media) && str(existing.media) !== picture) {
        conflicts.push({
          segmentId, cutIndex: i, keyframeId: kfId,
          reason: `已有帧节点 media=${existing.media}，与 cut.picture=${picture} 不一致（不覆盖）`,
        })
        return
      }
      actions.push({
        segmentId, cutIndex: i, keyframeId: kfId, picture,
        title: `${segmentId} f${i}`,
        created: !existing,
        prompt: str(cut?.frame),
        meta: {
          role: 'keyframe', segmentId,
          segmentEntityId: str(node?.params?.entityId) || `storyboard:segment:${segmentId}`,
          segmentKey: str(node?.params?.key),
          cutIndex: i,
          at: Number(cuts.slice(0, i).reduce((t, c) => t + (Number(c?.seconds) || 0), 0).toFixed(3)),
          size: str(cut?.size),
          // 语义来源：老帧节点也要能被重抽重新解析（角色/场景/道具），与插件同一套规则
          refSpec: keyframeRefSpecOf(cut, node?.params?.data),
        },
        _ownerNodeId: node.id,
        _dataset: node.params.source.dataset,
        _sourcePath: node.params.source.path,
      })
      const ds = project?.datasets?.[node.params.source.dataset]
      if (ds?.jsonPath) {
        const key = ds.jsonPath
        if (!datasetUpdates.has(key)) datasetUpdates.set(key, { jsonPath: key, sets: new Map() })
        const bucket = datasetUpdates.get(key)
        if (!bucket.sets.has(node.params.source.path)) bucket.sets.set(node.params.source.path, new Map())
        bucket.sets.get(node.params.source.path).set(i, kfId)
      }
    })
  }
  return { actions, conflicts, datasetUpdates }
}

/** 应用迁移（就地改 project；返回改写计数）。 */
export function applyMigration(project, plan) {
  let created = 0
  let touched = 0
  for (const a of plan.actions) {
    ensureImageNode(project, {
      id: a.keyframeId, title: a.title, group: KEYFRAME_GROUP, meta: a.meta, prompt: a.prompt, media: a.picture,
    })
    if (a.created) created++
    const owner = (project.nodes || []).find((n) => n.id === a._ownerNodeId)
    const cuts = owner?.params?.data?.cuts
    if (Array.isArray(cuts) && cuts[a.cutIndex]) {
      cuts[a.cutIndex].keyframeId = a.keyframeId
      touched++
    }
  }
  ensureGroupOrder(project, KEYFRAME_GROUP, KEYFRAME_GROUP_AFTER)
  return { created, touched }
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  renameSync(tmp, file)
}

function parseArgs(argv) {
  const args = { session: '', workspace: '', apply: false, syncPointers: false }
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--session') { args.session = argv[++i] || ''; continue }
    if (a === '--workspace') { args.workspace = argv[++i] || ''; continue }
    if (a === '--apply') { args.apply = true; continue }
    if (a === '--sync-pointers') { args.syncPointers = true; args.apply = true; continue }
    if (a === '-h' || a === '--help') { args.help = true; continue }
    throw new Error(`未知参数：${a}`)
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv)
  if (args.help || !args.session) {
    console.log('用法：node scripts/migrate-keyframes.mjs --session <sid> [--workspace <root>] [--apply] [--sync-pointers]')
    process.exit(args.help ? 0 : 2)
  }
  const root = resolve(args.workspace || join(dirname(fileURLToPath(import.meta.url)), '..'))
  const projectPath = join(root, 'canvas', args.session, 'project.json')
  if (!existsSync(projectPath)) { console.error(`找不到 project.json：${projectPath}`); process.exit(2) }
  const project = JSON.parse(readFileSync(projectPath, 'utf8'))

  if (args.syncPointers) {
    const fixed = syncPointers(project)
    console.log(`# 指针同步（APPLY）`)
    console.log(`  以帧节点为准，修 ${fixed.length} 条段卡指针`)
    for (const f of fixed) console.log(`  ~ ${f.segmentId} cut${f.cutIndex} → ${f.keyframeId}（${f.to.split('/').pop()}）`)
    if (fixed.length) {
      // 同步 dataset JSON：只改 cuts[i].picture / keyframeId
      for (const node of (project.nodes || [])) {
        const cuts = node?.params?.data?.cuts
        if (!Array.isArray(cuts) || !node?.params?.source?.dataset) continue
        const ds = project.datasets?.[node.params.source.dataset]
        if (!ds?.jsonPath) continue
        const abs = resolve(root, ds.jsonPath)
        if (!existsSync(abs)) continue
        const json = JSON.parse(readFileSync(abs, 'utf8'))
        let obj = json
        for (const part of String(node.params.source.path).replace(/\[(\d+)\]/g, '.$1').split('.')) {
          if (part === '') continue
          obj = obj?.[part]
        }
        if (!Array.isArray(obj?.cuts)) continue
        let touched = 0
        cuts.forEach((c, i) => {
          if (!obj.cuts[i]) return
          if (String(obj.cuts[i].picture || '') === String(c.picture || '') && String(obj.cuts[i].keyframeId || '') === String(c.keyframeId || '')) return
          obj.cuts[i].picture = c.picture
          obj.cuts[i].keyframeId = c.keyframeId
          touched++
        })
        if (touched) writeJsonAtomic(abs, json)
      }
      writeJsonAtomic(projectPath, project)
    }
    return
  }

  const plan = planMigration(project)

  console.log(`# 迁移计划（${args.apply ? 'APPLY' : 'dryRun'}）`)
  console.log(`  帧节点：新建 ${plan.actions.filter((a) => a.created).length} · 已存在 ${plan.actions.filter((a) => !a.created).length}`)
  for (const a of plan.actions) console.log(`  ${a.created ? '+' : '='} ${a.keyframeId}  ← cut ${a.cutIndex}（${a.picture.split('/').pop()}）`)
  if (plan.conflicts.length) {
    console.log(`  ⚠ 冲突 ${plan.conflicts.length} 条（不覆盖）：`)
    for (const c of plan.conflicts) console.log(`    ${c.keyframeId}: ${c.reason}`)
  }
  if (!args.apply) { console.log('\n未写入。确认后加 --apply。'); return }

  const r = applyMigration(project, plan)
  writeJsonAtomic(projectPath, project)

  // dataset JSON：只补 cuts[i].keyframeId（picture 不动）
  let dsTouched = 0
  for (const bucket of plan.datasetUpdates.values()) {
    const abs = resolve(root, bucket.jsonPath)
    if (!existsSync(abs)) { console.log(`  · dataset 不存在，跳过：${bucket.jsonPath}`); continue }
    const json = JSON.parse(readFileSync(abs, 'utf8'))
    for (const [sourcePath, sets] of bucket.sets) {
      // sourcePath 形如 episodes[0].segments[0]：按点/方括号路径取
      const segNode = (project.nodes || []).find((n) => n.params?.source?.path === sourcePath && n.params?.source?.dataset
        && project.datasets?.[n.params.source.dataset]?.jsonPath === bucket.jsonPath)
      if (!segNode) continue
      let obj = json
      for (const part of sourcePath.replace(/\[(\d+)\]/g, '.$1').split('.')) {
        if (part === '') continue
        obj = obj?.[part]
      }
      const cuts = obj?.cuts
      if (!Array.isArray(cuts)) continue
      for (const [i, kfId] of sets) { if (cuts[i]) { cuts[i].keyframeId = kfId; dsTouched++ } }
    }
    writeJsonAtomic(abs, json)
  }
  console.log(`\n✓ 已写入：帧节点新建 ${r.created} · cut 指针更新 ${r.touched} · dataset 字段 ${dsTouched}`)
  console.log(`  分组顺序已含「${KEYFRAME_GROUP}」：${(project.settings?.groupOrder || []).includes(KEYFRAME_GROUP)}`)
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
