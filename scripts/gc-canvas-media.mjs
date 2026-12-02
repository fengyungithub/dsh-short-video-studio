#!/usr/bin/env node
/**
 * scripts/gc-canvas-media.mjs —— 画布媒体孤儿回收（显式执行，默认只读）
 *
 * 「孤儿」= 在 `canvas/<sid>/` 里、但没有任何节点 / 任何已注册 dataset JSON 引用的媒体文件。
 * 抽卡早期实现会「删节点留文件」，所以历史项目里会攒出这种文件（见
 * docs/plans/storyboard-keyframe-shape-plan.md §1.1：5 次抽卡的 2 张成了孤儿）。
 *
 * 用法：node scripts/gc-canvas-media.mjs --session <sid> [--workspace <root>] [--apply]
 *
 * 保守规则：
 *   · 只考虑媒体扩展名（png/jpg/jpeg/webp/gif/mp4/webm/mov/mp3/wav/m4a/flac），
 *     报告 HTML / 导出 HTML / JSON 一律不动；
 *   · `_theme_requests/`、`project.json` 跳过；
 *   · 默认 dryRun，只打印清单与合计大小；`--apply` 才删除。
 */
import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MEDIA_EXT = /\.(png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|m4a|flac)$/i

/** 纯函数：给定 project 与 session 目录，返回孤儿文件名列表。 */
export function findOrphanMedia(project, sessionDir) {
  if (!existsSync(sessionDir)) return { orphans: [], scanned: 0 }
  const referenced = new Set()
  const remember = (text) => {
    for (const name of String(text).match(/[A-Za-z0-9._-]+\.(?:png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|m4a|flac)/gi) || []) referenced.add(name)
  }
  remember(JSON.stringify(project))
  for (const ds of Object.values(project?.datasets || {})) {
    if (!ds?.jsonPath) continue
    // jsonPath 相对工作区根；sessionDir 是 <root>/canvas/<sid>
    const root = resolve(sessionDir, '..', '..')
    const abs = resolve(root, ds.jsonPath)
    if (existsSync(abs)) remember(readFileSync(abs, 'utf8'))
  }
  const orphans = []
  let scanned = 0
  for (const entry of readdirSync(sessionDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    if (entry.name === 'project.json') continue
    if (!MEDIA_EXT.test(entry.name)) continue
    scanned++
    if (!referenced.has(entry.name)) orphans.push(entry.name)
  }
  return { orphans, scanned }
}

function main() {
  const argv = process.argv
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] || '' : '' }
  const apply = argv.includes('--apply')
  const session = arg('--session')
  const root = resolve(arg('--workspace') || join(dirname(fileURLToPath(import.meta.url)), '..'))
  if (!session) { console.error('用法：node scripts/gc-canvas-media.mjs --session <sid> [--workspace <root>] [--apply]'); process.exit(2) }
  const sessionDir = join(root, 'canvas', session)
  const file = join(sessionDir, 'project.json')
  if (!existsSync(file)) { console.error(`找不到 project.json：${file}`); process.exit(2) }
  const project = JSON.parse(readFileSync(file, 'utf8'))
  const { orphans, scanned } = findOrphanMedia(project, sessionDir)
  let bytes = 0
  for (const name of orphans) { try { bytes += statSync(join(sessionDir, name)).size } catch { /* ignore */ } }
  console.log(`# 画布媒体回收（${apply ? 'APPLY' : 'dryRun'}）`)
  console.log(`  扫描媒体 ${scanned} 个 · 孤儿 ${orphans.length} 个 · 合计 ${(bytes / 1048576).toFixed(1)} MiB`)
  for (const name of orphans) console.log(`  - ${name}`)
  if (!orphans.length) return
  if (!apply) { console.log('\n未删除。确认后加 --apply。'); return }
  for (const name of orphans) { unlinkSync(join(sessionDir, name)) }
  console.log(`\n✓ 已删除 ${orphans.length} 个孤儿文件`)
}

if (import.meta.url === `file://${process.argv[1]}`) main()
