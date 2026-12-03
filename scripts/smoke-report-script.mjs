/**
 * 冒烟：novel-script 的 report 数据（P2 第二个 skill）
 *
 * 验证 block 词表在「剧本」这种片型上够用（时长带 / 场次表 / 台词量 / 门），
 * 且数字与 computeStats / gateReport 同源。
 *
 * 用法：node scripts/smoke-report-script.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildReport, computeStats, gateReport } from '../skills/novel-script/scripts/novel-script.mjs'
import { buildPlan } from '../skills/novel-script/scripts/plan.mjs'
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

const doc = JSON.parse(readFileSync(resolve(ROOT, 'skills/novel-script/examples/渡口-script.json'), 'utf8'))
const stats = computeStats(doc)
const report = buildReport(doc)

console.log('# 1 report 结构可校验')
{
  const { errors, warnings } = validateReport(report)
  eq(errors, [], '无校验错误')
  ok(warnings.length === 0, '无告警', JSON.stringify(warnings))
  ok(report.blocks.length >= 4, '至少 4 个区块', String(report.blocks.length))
  ok(report.title.includes('剧本'), '标题标明剧本', report.title)
}

console.log('# 2 数字与 computeStats / gateReport 同源')
{
  const metrics = report.blocks.find((b) => b.type === 'metrics')
  eq(metrics.items[0].value, stats.totals.episodes, 'KPI 集数 = totals.episodes')
  eq(metrics.items[1].value, stats.totals.estSeconds, 'KPI 估算时长 = totals.estSeconds')
  eq(metrics.items[3].value, stats.totals.scenes, 'KPI 场次 = totals.scenes')
  eq(metrics.items[2].value, Math.round((stats.totals.dialogueSeconds / stats.totals.estSeconds) * 100), '台词占比按台词秒/总秒')

  const epTable = report.blocks.find((b) => b.type === 'table' && b.title === '分集时长')
  eq(epTable.rows.length, stats.episodes.length, '分集行数 = 集数')
  eq(epTable.rows[0].est, String(stats.episodes[0].est), '估算秒逐字来自 computeStats')

  const sceneTable = report.blocks.find((b) => b.type === 'table' && b.title === '场次总表')
  eq(sceneTable.rows.length, stats.sceneTable.length, '场次行数 = sceneTable')

  const castTable = report.blocks.find((b) => b.type === 'table' && b.title === '角色台词量')
  eq(castTable.rows.length, stats.castLines.length, '角色行数 = castLines')

  const gates = report.blocks.find((b) => b.type === 'gates')
  eq(gates.items.length, gateReport(doc).length, '门数 = gateReport')
}

console.log('# 3 导出渲染器可用')
{
  const html = renderReportHtml(report)
  ok(html.includes('<!doctype html>'), '完整 HTML')
  ok(html.includes('分集时长'), '含分集时长区块')
  ok((html.match(/<table/g) || []).length >= 3, '三张表')
  eq(renderReportHtml(report), renderReportHtml(report), '确定性')
}

console.log('# 4 plan 把 report 写进 page 节点')
{
  const plan = buildPlan(doc, { datasetPath: 'script.json' })
  const page = plan.nodes.find((n) => n.kind === 'page')
  ok(Array.isArray(page?.page?.report?.blocks) && page.page.report.blocks.length >= 4, 'page.report 存在')
  eq(page.page.report.blocks[0].items[0].value, stats.totals.episodes, 'page.report 与 buildReport 同源')
  eq(validatePlan(plan).errors, [], 'validatePlan 接受 report-only page')
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
