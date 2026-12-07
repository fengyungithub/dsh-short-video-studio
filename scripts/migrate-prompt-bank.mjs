#!/usr/bin/env node
/**
 * scripts/migrate-prompt-bank.mjs —— 把老的「提示词文本节点」合并进产物节点（D7 迁移）
 *
 * 背景：D7 之前，每次生成视频都会额外建一个 `kind=text` 的提示词节点
 * （`params.promptBank=true`、`params.promptFor=<视频节点 id>`）。提示词于是有**两份**：
 * 视频节点 `params.prompt` 与文本节点正文，改一边不会同步另一边。
 *
 * 迁移规则（不静默丢内容）：
 *   · 正文与 `params.prompt` 一致        → 软删文本节点（`params.deprecated` + `mergedInto`）
 *   · 节点没有提示词、文本节点有          → 用文本节点正文回填 `params.prompt`，再软删
 *   · 两份不一致                        → 以 `params.prompt` 为准（那才是实际生成用的），
 *                                         文本节点正文转存 `params.promptHistory[]`，再软删
 *   · `promptFor` 缺失或指向已删节点      → 只报告（孤儿），不动它
 *
 * 顺带 `--backfill-recipe`：给 D8 之前的 image/video 节点补 `params.recipe`，
 * 让「抽卡」能按原参数重放（不补的话老节点重放会退化成纯文本生成）。
 *
 * 用法：
 *   node scripts/migrate-prompt-bank.mjs --workspace <root> --session <sid> [--apply] [--backfill-recipe]
 *
 * 默认 dry-run：只打印三张清单，不写文件。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

const USAGE = '用法：node scripts/migrate-prompt-bank.mjs --workspace <root> --session <sid> [--apply] [--backfill-recipe]'

function parseArgs(argv) {
  const out = { workspace: process.cwd(), session: '', apply: false, backfillRecipe: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--workspace' || a === '-w') { out.workspace = argv[++i]; continue }
    if (a === '--session' || a === '-s') { out.session = argv[++i]; continue }
    if (a === '--apply') { out.apply = true; continue }
    if (a === '--backfill-recipe') { out.backfillRecipe = true; continue }
    if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0) }
    throw new Error(`未知参数：${a}\n${USAGE}`)
  }
  return out
}

export function migrateProject(project, opts = {}) {
  const recipeFromNode = opts.recipeFromNode
  const now = opts.now || new Date().toISOString()
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const report = { merged: [], filled: [], history: [], orphans: [], recipes: [] }
  for (const bank of nodes) {
    if (!bank?.params?.promptBank) continue
    const ownerId = bank.params?.promptFor || bank.params?.promptForNode || ''
    const owner = ownerId ? byId.get(ownerId) : null
    if (!owner) {
      report.orphans.push({ nodeId: bank.id, title: bank.title, reason: '没有关联产物节点（promptFor 缺失或节点已删）' })
      continue
    }
    const content = String(bank.content || '').trim()
    const own = String(owner.params?.prompt || '').trim()
    if (!own && content) {
      owner.params = { ...(owner.params || {}), prompt: content }
      report.filled.push({ nodeId: owner.id, title: owner.title, bank: bank.id, chars: content.length })
    } else if (own === content) {
      report.merged.push({ nodeId: owner.id, title: owner.title, bank: bank.id })
    } else {
      const history = Array.isArray(owner.params?.promptHistory) ? owner.params.promptHistory : []
      owner.params = {
        ...(owner.params || {}),
        promptHistory: [...history, { at: now, prompt: content, source: 'prompt-bank', bankTitle: bank.title || bank.id }],
      }
      report.history.push({ nodeId: owner.id, title: owner.title, bank: bank.id, chars: content.length })
    }
    bank.params = { ...(bank.params || {}), deprecated: true, mergedInto: owner.id, mergedAt: now }
  }
  if (opts.backfillRecipe && typeof recipeFromNode === 'function') {
    for (const n of nodes) {
      if (!['image', 'video'].includes(n?.kind)) continue
      if (n.params?.deprecated) continue
      if (n.params?.recipe && typeof n.params.recipe === 'object') continue
      n.params = { ...(n.params || {}), recipe: recipeFromNode(n) }
      report.recipes.push({ nodeId: n.id, title: n.title, kind: n.kind })
    }
  }
  return report
}

function printReport(report, opts) {
  const fmt = (rows, label, detail) => {
    console.log(`\n${label}：${rows.length}`)
    for (const r of rows) console.log(`  - ${detail(r)}`)
  }
  fmt(report.merged, '① 正文一致 → 软删提示词节点', (r) => `${r.title || r.nodeId}（bank ${String(r.bank).slice(0, 8)}）`)
  fmt(report.filled, '② 产物没有提示词 → 用文本节点正文回填后软删', (r) => `${r.title || r.nodeId}（${r.chars} 字）`)
  fmt(report.history, '③ 两份不一致 → 以产物提示词为准，旧正文转存 promptHistory', (r) => `${r.title || r.nodeId}（旧正文 ${r.chars} 字）`)
  fmt(report.orphans, '④ 孤儿提示词节点（不动）', (r) => `${r.title || r.nodeId}：${r.reason}`)
  if (opts.backfillRecipe) fmt(report.recipes, '⑤ 补 recipe（老节点可重放）', (r) => `${r.title || r.nodeId}（${r.kind}）`)
  if (!opts.apply) console.log('\n（dry-run：没有写文件；确认后加 --apply）')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.session) {
    console.error(USAGE)
    process.exit(1)
  }
  const root = resolve(args.workspace)
  const file = join(root, 'canvas', args.session, 'project.json')
  if (!existsSync(file)) {
    console.error(`找不到项目文件：${file}`)
    process.exit(1)
  }
  const project = JSON.parse(readFileSync(file, 'utf8'))
  // 配方从插件里取同一份实现，避免脚本和工具两套逻辑漂移
  const { _internals } = await import('../lib/index.js')
  const report = migrateProject(project, { ...args, recipeFromNode: _internals.recipeFromNode })
  printReport(report, args)
  const total = report.merged.length + report.filled.length + report.history.length
  if (args.apply && (total || report.recipes.length)) {
    writeFileSync(file, JSON.stringify(project, null, 2) + '\n')
    console.log(`\n✓ 已写回 ${file}（合并 ${total} 个提示词节点，补 recipe ${report.recipes.length} 个）`)
  }
}

const isDirectRun = Boolean(process.argv[1]) && basename(process.argv[1]) === 'migrate-prompt-bank.mjs'
if (isDirectRun) {
  main().catch((e) => { console.error(e?.message || String(e)); process.exit(1) })
}
