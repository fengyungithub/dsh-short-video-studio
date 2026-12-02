#!/usr/bin/env node
/**
 * scripts/check-space-consistency.mjs —— 空间一致性端到端自检（项目无关）
 *
 * 一次跑完三轮对账（任一步缺输入就跳过并说明）：
 *   ① 美术：场景卡 `space` 结构 + 空景提示词是否含 yaw 派生的视角句 + 大纲空间物漏项
 *   ② 站位：`enterAt` 与剧本一致 + 站位物品是否都在场景卡 space/anchors 里
 *   ③ 分镜：`--staging` 软门（首拍同框 vs 开场在场、spaceRef 自洽）
 *
 * 用法：
 *   node scripts/check-space-consistency.mjs --workspace <root> \
 *     --art <art.json> [--outline <outline.json>] [--cast <cast.json>] \
 *     --staging <staging.json> [--script <script.json>] --storyboard <storyboard.json>
 *
 * 退出码：0 = 没有硬错误（软提示不算）；1 = 有硬错误；2 = 用法/文件问题。
 * 硬错误 = 会让数据流自相矛盾的问题（space 结构错、enterAt 非法、分镜引用了不存在的场等）；
 * 软提示 = 文字对齐建议（alt 不在提示词里、按提示词推算的编项、首拍人物差异）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => JSON.parse(readFileSync(resolve(p), 'utf8'))

function argOf(argv, name) {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] || '' : ''
}

async function main() {
  const argv = process.argv
  const workspace = argOf(argv, '--workspace') || ROOT
  process.chdir(workspace)

  const paths = {
    art: argOf(argv, '--art'), outline: argOf(argv, '--outline'), cast: argOf(argv, '--cast'),
    staging: argOf(argv, '--staging'), script: argOf(argv, '--script'), storyboard: argOf(argv, '--storyboard'),
  }
  if (!paths.art && !paths.staging && !paths.storyboard) {
    console.error('用法：node scripts/check-space-consistency.mjs --workspace <root> --art <art.json> --staging <staging.json> --storyboard <storyboard.json> [--outline] [--cast] [--script]')
    process.exit(2)
  }
  for (const [k, p] of Object.entries(paths)) if (p && !existsSync(resolve(p))) {
    console.error(`找不到 ${k}：${p}`); process.exit(2)
  }

  const { gateReport, validateArt } = await import('../skills/novel-art/scripts/novel-art.mjs')
  const { gateReport: stagingGates, validateStaging } = await import('../skills/novel-staging/scripts/novel-staging.mjs')
  const { gateReport: boardGates, validateStoryboard } = await import('../skills/novel-storyboard/scripts/novel-storyboard.mjs')

  const hard = []
  const soft = []

  if (paths.art) {
    const art = read(paths.art)
    const outline = paths.outline ? read(paths.outline) : null
    const cast = paths.cast ? read(paths.cast) : null
    const names = cast ? (art.scenes ?? []).length >= 0 && cast : null
    console.log('## ① 美术（场景卡 space）')
    for (const g of gateReport(art, cast ? (await import('../skills/novel-art/scripts/novel-art.mjs')).castNamesOf(cast) : null, { outline })) {
      if (g.id !== 'space' && g.id !== 'space-terms') continue
      console.log(`${g.ok ? (g.detail ? '⚠' : '✓') : '✗'} ${g.label}${g.detail ? ` — ${g.detail}` : ''}`)
      if (!g.ok) hard.push(`art/${g.id}: ${g.detail}`)
      else if (g.detail) soft.push(`art/${g.id}: ${g.detail}`)
    }
    for (const e of validateArt(art, null)) if (/space/i.test(e)) hard.push(`art/validate: ${e}`)
  }

  if (paths.staging) {
    const staging = read(paths.staging)
    const art = paths.art ? read(paths.art) : null
    const script = paths.script ? read(paths.script) : null
    console.log('\n## ② 站位（enterAt / 编项）')
    for (const g of stagingGates(staging, { art, script })) {
      if (g.id !== 'enter-at' && g.id !== 'space-items') continue
      console.log(`${g.ok ? (g.detail ? '⚠' : '✓') : '✗'} ${g.label}${g.detail ? ` — ${g.detail}` : ''}`)
      if (!g.ok) hard.push(`staging/${g.id}: ${g.detail}`)
      else if (g.detail) soft.push(`staging/${g.id}: ${g.detail}`)
    }
    for (const e of validateStaging(staging, { art, script })) hard.push(`staging/validate: ${e}`)
    // P0.6：场景图换了版，站位就该重新认图（art.image.rev vs staging.locations[].sceneImageRev）
    if (art) {
      const artScenes = new Map((art.scenes ?? []).map((x) => [x.id, x]))
      for (const loc of staging.locations ?? []) {
        const rev = artScenes.get(loc.sceneId)?.image?.rev
        if (rev && loc.sceneImageRev && rev !== loc.sceneImageRev) {
          soft.push(`staging/scene-image-rev: ${loc.sceneId} 的场景图版本 ${rev} 与站位认图时的 ${loc.sceneImageRev} 不一致（重新认图再排站位）`)
          console.log(`⚠ 场景图换版：${loc.sceneId}（站位是旧图认的）`)
        }
      }
    }
  }

  if (paths.storyboard) {
    const board = read(paths.storyboard)
    const staging = paths.staging ? read(paths.staging) : null
    const script = paths.script ? read(paths.script) : null
    const art = paths.art ? read(paths.art) : null
    const cast = paths.cast ? read(paths.cast) : null
    console.log('\n## ③ 分镜（站位 ↔ 首拍同框）')
    const gates = boardGates(board, { staging, script, art, cast })
    for (const g of gates.filter((x) => ['space-consistency', 'space-lock'].includes(x.id))) {
      console.log(`${g.ok ? (g.detail ? '⚠' : '✓') : '✗'} ${g.label}${g.detail ? ` — ${g.detail}` : ''}`)
      if (!g.ok) hard.push(`storyboard/${g.id}: ${g.detail}`)
      else if (g.detail) soft.push(`storyboard/${g.id}: ${g.detail}`)
    }
    // 只收「与空间有关」的结构错误（spaceRef / space）；剧本节拍、时长这些不属于本自检
    for (const e of validateStoryboard(board, { staging, script, art, cast })) {
      if (/space/i.test(e)) hard.push(`storyboard/validate: ${e}`)
    }
  }

  console.log(`\n## 结论：硬错误 ${hard.length} · 软提示 ${soft.length}`)
  if (soft.length) {
    console.log('软提示（不阻断，建议对齐）：')
    for (const s of soft) console.log(`  · ${s}`)
  }
  if (hard.length) {
    console.log('硬错误：')
    for (const h of hard) console.log(`  ✗ ${h}`)
    process.exit(1)
  }
  console.log('✓ 空间数据自洽（硬错误 0）')
}

await main()
