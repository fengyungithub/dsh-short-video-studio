/**
 * 冒烟：novel-storyboard 的 report 数据（P2 第四个 skill）
 *
 * 分镜型报告的指标与门都和 computeStats / gateReport 同源：
 * 报告里出现一个数，就必须能在这两个函数里找到同一个数——否则报告会变成
 * 第二套口径，质量门过了而报告说没过（或反过来）。
 *
 * 用法：node scripts/smoke-report-storyboard.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SHOT_SIZES,
  buildReport,
  computeStats,
  gateReport,
  segSeconds,
} from '../skills/novel-storyboard/scripts/novel-storyboard.mjs'
import { buildPlan, validatePlan } from '../skills/novel-storyboard/scripts/plan.mjs'
import { validateReport, renderReportHtml } from '../lib/report-render.js'
import { validatePlan as validateCanvasPlan } from '../lib/canvas-plan.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => JSON.parse(readFileSync(resolve(ROOT, rel), 'utf8'))
let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)
const r1 = (n) => Math.round(n * 10) / 10

// 分镜样例 + 上游剧本/大纲/角色表：门与统计都要靠 script 才对得上
const board = read('skills/novel-storyboard/examples/渡口-storyboard.json')
const ctx = {
  script: read('skills/novel-storyboard/references/test-fixtures/upstream/渡口-script.json'),
  outline: read('skills/novel-storyboard/references/test-fixtures/upstream/渡口-outline.json'),
  cast: read('skills/novel-storyboard/references/test-fixtures/upstream/渡口-cast.json'),
}

const stats = computeStats(board, ctx.script)
const gates = gateReport(board, ctx)
const report = buildReport(board, ctx)
const metrics = report.blocks.find((b) => b.type === 'metrics')
const kpi = (label) => metrics.items.find((x) => x.label === label)
const segTable = report.blocks.find((b) => b.type === 'table' && b.title === '分镜段表')
const cutTable = report.blocks.find((b) => b.type === 'table' && b.title === '切点表')
const gateBlock = report.blocks.find((b) => b.type === 'gates')

const seg0 = board.episodes[0].segments[0]
const cut0 = seg0.cuts[0]
let frameCount = 0
for (const ep of board.episodes) for (const seg of ep.segments ?? []) for (const cut of seg.cuts ?? []) {
  if (String(cut?.frame ?? '').trim()) frameCount += 1
}

console.log('# 1 report 结构可校验')
{
  const { errors, warnings } = validateReport(report)
  eq(errors, [], '无校验错误')
  ok(warnings.length === 0, '无告警', JSON.stringify(warnings))
  ok(report.title.includes('分镜') && report.title.includes('渡口'), '标题标明剧名与分镜', report.title)
}

console.log('# 2 指标与 computeStats 对账')
{
  eq(kpi('段数').value, stats.totals.segments, 'KPI 段数 = totals.segments')
  eq(kpi('切数').value, stats.totals.cuts, 'KPI 切数 = totals.cuts')
  eq(kpi('总时长').value, stats.totals.seconds, 'KPI 总时长 = totals.seconds')
  eq(kpi('平均段长').value, r1(stats.totals.seconds / stats.totals.segments), 'KPI 平均段长 = 总时长 / 段数')
  eq(kpi('平均切长').value, stats.totals.avgCutSeconds, 'KPI 平均切长 = totals.avgCutSeconds')
  eq(kpi('生成批次').value, stats.batches.length, 'KPI 生成批次 = stats.batches.length')
  eq(kpi('分镜图').value, frameCount, 'KPI 分镜图 = 有 frame 提示词的切数')
  eq(kpi('有台词段').value, stats.totals.withLines, 'KPI 有台词段 = totals.withLines')
  eq(report.source.cuts, stats.totals.cuts, 'source.cuts = totals.cuts')
}

console.log('# 3 两张表与数据对账')
{
  eq(segTable.rows.length, stats.totals.segments, '段表行数 = 段数')
  eq(segTable.rows[0].id, seg0.id, '段表首行段号来自数据')
  eq(
    { seconds: segTable.rows[0].seconds, firstSize: segTable.rows[0].firstSize },
    { seconds: segSeconds(seg0), firstSize: SHOT_SIZES[cut0.size].zh },
    '段表首行时长/首切景别来自数据',
  )
  eq(cutTable.rows.length, Math.min(stats.totals.cuts, 40), '切点表行数 = min(切数, 40)')
  eq(cutTable.rows[0].id, `${seg0.id}#1`, '切点表首行 = 首段首切')
}

console.log('# 4 质量门与 gateReport 同源')
{
  eq(gateBlock.items.length, gates.length, '门数 = gateReport 条数')
  eq(gateBlock.items.map((g) => `${g.id}:${g.ok}`), gates.map((g) => `${g.id}:${g.ok}`), '门 id 与通过状态逐条一致')
}

console.log('# 5 导出渲染器可用')
{
  const html = renderReportHtml(report)
  ok(html.includes('<!doctype html>'), '完整 HTML')
  ok(html.includes('分镜段表') && html.includes('切点表'), '含两张表')
  eq(renderReportHtml(report), renderReportHtml(report), '确定性')
}

console.log('# 6 plan 把 report 写进 page 节点')
{
  const plan = buildPlan(board, { datasetPath: 'storyboard.json' })
  const page = plan.nodes.find((n) => n.kind === 'page')
  const own = buildReport(board)
  eq(
    { blocks: page?.page?.report?.blocks?.length, first: page?.page?.report?.blocks?.[0]?.items?.[0]?.value },
    { blocks: own.blocks.length, first: own.blocks[0].items[0].value },
    'page.report 与 buildReport 同源',
  )
  eq(validatePlan(plan), [], 'skill 的 validatePlan 接受带 report 的 page')
  // report-only page：没有 file / globs，只有 blocks——两个校验器都必须放行
  const bare = JSON.parse(JSON.stringify(plan))
  const barePage = bare.nodes.find((n) => n.kind === 'page')
  delete barePage.page.globs
  delete barePage.page.optional
  eq(
    { skill: validatePlan(bare), lib: validateCanvasPlan(bare).errors },
    { skill: [], lib: [] },
    'report-only page 被两个校验器接受',
  )
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
