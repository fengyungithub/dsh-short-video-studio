/**
 * 冒烟：novel-characters 的 report 数据（P2 最后一个 skill）
 *
 * 角色型报告（分档人数 / 角色表 / 关系数 / 故事摘要）同样只用
 * metrics/table/doc —— 继续验证 block 词表，且数字与 buildGraph / strings 同源。
 *
 * 用法：node scripts/smoke-report-characters.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildReport, buildGraph, strings } from '../skills/novel-characters/scripts/novel-characters.mjs'
import { buildPlan } from '../skills/novel-characters/scripts/plan.mjs'
import { validateReport, renderReportHtml } from '../lib/report-render.js'
import { validatePlan } from '../lib/canvas-plan.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

const cast = JSON.parse(readFileSync(resolve(ROOT, 'skills/novel-characters/examples/渡口-cast.json'), 'utf8'))
const characters = cast.characters
const t = strings(cast.lang)
const graph = buildGraph(characters)
const report = buildReport(characters, cast.source, cast.summary, cast.lang, cast.ui)

console.log('# 1 report 结构可校验')
{
  const { errors, warnings } = validateReport(report)
  eq(errors, [], '无校验错误')
  ok(warnings.length === 0, '无告警', JSON.stringify(warnings))
  ok(report.blocks.length >= 3, '至少 3 个区块（metrics/table/doc）', String(report.blocks.length))
  ok(report.title.includes(t.titleTail.trim()), '标题带该语言的角色尾巴', report.title)
}

console.log('# 2 数字与源数据对账')
{
  const metrics = report.blocks.find((b) => b.type === 'metrics')
  eq(metrics.items[0].value, characters.length, 'KPI 角色数 = characters')
  for (const [i, tier] of ['protagonist', 'major', 'supporting', 'minor'].entries()) {
    eq(metrics.items[1 + i].value, characters.filter((c) => c.importance === tier).length, `KPI ${t.importance[tier]}人数`)
  }
  eq(metrics.items[5].value, characters.filter((c) => c.sheetImage).length, 'KPI 设定图数 = sheetImage 数')
  eq(metrics.items[6].value, graph.edges.length, 'KPI 关系数 = buildGraph.edges')

  const table = report.blocks.find((b) => b.type === 'table')
  eq(table.rows.length, characters.length, '角色表行数 = 角色数')
  eq(table.rows[0].name, characters[0].name, '首行名字来自数据')
  eq(table.rows[0].tier, t.importance[characters[0].importance], '首行层级用 strings 的分档名')
  eq(table.rows[0].oneLiner, characters[0].oneLiner, '首行一句话逐字来自数据')

  const doc = report.blocks.find((b) => b.type === 'doc')
  eq(doc?.paragraphs?.[0], cast.summary.trim(), '故事摘要进 doc 块')
}

console.log('# 3 导出渲染器可用')
{
  const html = renderReportHtml(report)
  ok(html.includes('<!doctype html>'), '完整 HTML')
  ok(html.includes(report.blocks.find((b) => b.type === 'table').title), '含角色表区块')
  ok(html.includes(t.synopsis), '含故事摘要区块')
  ok((html.match(/<table/g) || []).length >= 1, '至少一张表')
  eq(renderReportHtml(report), renderReportHtml(report), '确定性')
}

console.log('# 4 plan 把 report 写进 page 节点')
{
  const plan = buildPlan(cast, { datasetPath: resolve(ROOT, 'skills/novel-characters/examples/渡口-cast.json') })
  const page = plan.nodes.find((n) => n.kind === 'page')
  ok(Array.isArray(page?.page?.report?.blocks) && page.page.report.blocks.length >= 3, 'page.report 存在')
  eq(page.page.report.blocks[0].items[0].value, characters.length, 'page.report 与 buildReport 同源')
  eq(page.page.report.title, report.title, 'page.report 标题与 buildReport 一致')
  eq(validatePlan(plan).errors, [], 'validatePlan 接受 report-only page')
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
