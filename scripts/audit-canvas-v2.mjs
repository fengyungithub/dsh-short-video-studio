#!/usr/bin/env node
/**
 * audit-canvas-v2 —— 画布 v2 对照审计（只读）
 *
 * 对一个真实 project.json 跑：
 *   ① 迁移干跑（planMigration，内存里，不写盘）；
 *   ② 迁移前后各算一次图：边数/边类型/状态分布/build 覆盖率/unknown/prompt-review；
 *   ③ 输出与 plan §15 验收指标可直接对照的数字。
 *
 * 用法：node scripts/audit-canvas-v2.mjs --project <ws>/canvas/<sid>/project.json [--json]
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { planMigration, deriveRoot } from './migrate-canvas-v2.mjs'
import { analyzeProject } from '../lib/graph.js'
import { inputSha } from '../lib/build.js'

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback
}

export function audit(project, root) {
  const mediaKinds = new Set(['image', 'video', 'audio'])
  const media = (project.nodes || []).filter((n) => mediaKinds.has(n.kind))
  const withBuild = media.filter((n) => Array.isArray(n.params?.build?.inputs) && n.params.build.inputs.length > 0)
  const shaOf = (ref) => inputSha(ref, { project, root })
  const graph = analyzeProject(project, { shaOf, strictBuild: true })
  const edgesByKind = {}
  for (const e of graph.edges) edgesByKind[e.kind] = (edgesByKind[e.kind] || 0) + 1
  const status = { ready: 0, stale: 0, blocked: 0, unknown: 0 }
  let promptReview = 0
  for (const info of graph.nodes.values()) {
    status[info.status] = (status[info.status] || 0) + 1
    if (info.promptReview) promptReview++
  }
  return {
    nodes: (project.nodes || []).length,
    mediaNodes: media.length,
    mediaWithBuild: withBuild.length,
    mediaWithoutBuild: media.length - withBuild.length,
    edges: graph.edges.length,
    edgesByKind,
    status,
    unknown: status.unknown,
    promptReview,
    counts: graph.counts,
  }
}

function main() {
  const projectPath = arg('--project')
  if (!projectPath) {
    console.error('用法：node scripts/audit-canvas-v2.mjs --project <ws>/canvas/<sid>/project.json [--json]')
    process.exit(2)
  }
  const abs = resolve(projectPath)
  const root = deriveRoot(abs)
  const project = JSON.parse(readFileSync(abs, 'utf8'))
  const before = audit(project, root)
  const migration = planMigration(project, root)
  const after = audit(project, root)
  const report = { project: abs, root, before, after, migration: migration.stats, duplicates: migration.duplicates }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2))
    return
  }
  const line = (label, b, a) => console.log(`  ${label.padEnd(22)} ${String(b).padStart(6)} → ${String(a).padStart(6)}`)
  console.log(`审计：${abs}`)
  console.log('指标                        迁移前 → 迁移后')
  line('节点数', before.nodes, after.nodes)
  line('媒体节点', before.mediaNodes, after.mediaNodes)
  line('有 build.inputs 的媒体', before.mediaWithBuild, after.mediaWithBuild)
  line('依赖边', before.edges, after.edges)
  line('未知（strictBuild）', before.unknown, after.unknown)
  console.log(`  边类型（迁移后）：${JSON.stringify(after.edgesByKind)}`)
  console.log(`  状态（迁移后）：${JSON.stringify(after.status)}`)
  console.log(`  软失效 prompt-review：${after.promptReview}`)
  console.log(`  迁移：${migration.stats.migrated} 个节点、${migration.stats.inputs} 条输入、不可解析 ${migration.stats.unresolved}`)
  console.log(`  重复产物：${migration.stats.duplicateGroups} 组（归档 ${migration.stats.archivedNodes} 个）`)
  for (const d of migration.duplicates) {
    console.log(`    · ${String(d.media).split('/').pop()}：保留 ${d.keepTitle || d.keep}，归档 ${d.archived.map((x) => x.title || x.id).join(' / ')}`)
  }
}

main()
