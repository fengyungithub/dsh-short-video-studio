#!/usr/bin/env node
/**
 * scripts/check-keyframes.mjs —— 帧指针一致性门（C 方案）
 *
 * 不变量（docs/plans/storyboard-keyframe-shape-plan.md §3.3）：
 *   1. `cuts[i].keyframeId` 若存在，必须等于 `kf-<段号>-<i>`；
 *   2. `cuts[i].picture` 若存在，`kf-<段号>-<i>` 节点必须存在，且 `node.media === cut.picture`；
 *   3. 只有 `keyframeId` 没有 `picture` → 视为漂移（指针悬空）。
 *
 * 用法：node scripts/check-keyframes.mjs --session <sid> [--workspace <root>]
 * 退出码：0 = 无漂移；1 = 有漂移；2 = 参数/文件问题。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { keyframeNodeId } from '../lib/canvas-media.js'

const str = (v) => (v == null ? '' : String(v)).trim()

export function segmentIdOf(node) {
  const d = node?.params?.data || {}
  return str(d.id) || str(node?.params?.meta?.segment) || str(node?.title) || str(node?.id)
}

/** 纯函数：返回 { drift: string[], stats }。 */
export function checkKeyframes(project) {
  const drift = []
  let checked = 0
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []
  for (const node of nodes) {
    const cuts = node?.params?.data?.cuts
    if (!Array.isArray(cuts) || !cuts.length) continue
    const segmentId = segmentIdOf(node)
    cuts.forEach((cut, i) => {
      const picture = str(cut?.picture)
      const declared = str(cut?.keyframeId)
      if (!picture && !declared) return
      checked++
      const expected = keyframeNodeId(segmentId, i)
      if (declared && declared !== expected) drift.push(`${segmentId} cut${i}：keyframeId=${declared}，应为 ${expected}`)
      if (declared && !picture) drift.push(`${segmentId} cut${i}：有 keyframeId 但没有 picture（指针悬空）`)
      if (!picture) return
      const kf = nodes.find((n) => n.id === expected)
      if (!kf) { drift.push(`${segmentId} cut${i}：帧节点不存在（${expected}），但 cut.picture=${picture}`); return }
      const media = str(kf.media)
      if (!media) drift.push(`${segmentId} cut${i}：帧节点 ${expected} 没有 media`)
      else if (media !== picture) drift.push(`${segmentId} cut${i}：帧节点 media=${media} ≠ cut.picture=${picture}`)
    })
  }
  return { drift, stats: { checked, segments: nodes.filter((n) => Array.isArray(n?.params?.data?.cuts)).length } }
}

function main() {
  const argv = process.argv
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] || '' : '' }
  const session = arg('--session')
  const root = resolve(arg('--workspace') || join(dirname(fileURLToPath(import.meta.url)), '..'))
  if (!session) { console.error('用法：node scripts/check-keyframes.mjs --session <sid> [--workspace <root>]'); process.exit(2) }
  const file = join(root, 'canvas', session, 'project.json')
  if (!existsSync(file)) { console.error(`找不到 project.json：${file}`); process.exit(2) }
  const project = JSON.parse(readFileSync(file, 'utf8'))
  const { drift, stats } = checkKeyframes(project)
  if (!drift.length) {
    console.log(`✓ 帧指针一致（${stats.segments} 段 / ${stats.checked} 个已出帧的 cut）`)
    return
  }
  console.log(`✗ 帧指针漂移 ${drift.length} 条：`)
  for (const d of drift) console.log(`  - ${d}`)
  process.exit(1)
}

if (import.meta.url === `file://${process.argv[1]}`) main()
