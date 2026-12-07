/**
 * 冒烟：novel-art 的 report 数据（P2 第三个 skill）
 *
 * 资产型报告（场景/道具清单 + 一致性锚点 + 质量门）同样只用
 * metrics/table/gates —— 继续验证 block 词表。
 *
 * 用法：node scripts/smoke-report-art.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildReport, gateReport } from '../skills/novel-art/scripts/novel-art.mjs'
import { buildPlan } from '../skills/novel-art/scripts/plan.mjs'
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

const doc = JSON.parse(readFileSync(resolve(ROOT, 'skills/novel-art/examples/渡口-art.json'), 'utf8'))
const report = buildReport(doc)
const scenes = doc.scenes || []
const props = doc.props || []

console.log('# 1 report 结构可校验')
{
  const { errors, warnings } = validateReport(report)
  eq(errors, [], '无校验错误')
  ok(warnings.length === 0, '无告警', JSON.stringify(warnings))
  ok(report.title.includes('美术'), '标题标明美术', report.title)
}

console.log('# 2 数字与源数据对账')
{
  const metrics = report.blocks.find((b) => b.type === 'metrics')
  eq(metrics.items[0].value, scenes.length, 'KPI 场景数 = scenes')
  eq(metrics.items[1].value, props.length, 'KPI 道具数 = props')
  const anchors = [...scenes, ...props].reduce((n, s) => n + (s.anchors || []).length, 0)
  eq(metrics.items[2].value, anchors, 'KPI 锚点 = 场景+道具锚点之和')

  const sceneTable = report.blocks.find((b) => b.type === 'table' && b.title === '场景清单')
  eq(sceneTable.rows.length, scenes.length, '场景表行数 = 场景数')
  eq(sceneTable.rows[0].id, scenes[0].id, '首行 ID 来自数据')

  const propTable = report.blocks.find((b) => b.type === 'table' && b.title === '道具清单')
  eq(propTable?.rows?.length ?? 0, props.length, '道具表行数 = 道具数')

  const gates = report.blocks.find((b) => b.type === 'gates')
  eq(gates.items.length, gateReport(doc).length, '门数 = gateReport')
}

console.log('# 3 导出渲染器可用')
{
  const html = renderReportHtml(report)
  ok(html.includes('<!doctype html>'), '完整 HTML')
  ok(html.includes('场景清单'), '含场景清单')
  ok((html.match(/<table/g) || []).length >= 2, '至少两张表')
  eq(renderReportHtml(report), renderReportHtml(report), '确定性')
}

console.log('# 4 plan 把 report 写进 page 节点')
{
  const plan = buildPlan(doc, { datasetPath: 'art.json' })
  const page = plan.nodes.find((n) => n.kind === 'page')
  ok(Array.isArray(page?.page?.report?.blocks) && page.page.report.blocks.length >= 3, 'page.report 存在')
  eq(page.page.report.blocks[0].items[0].value, scenes.length, 'page.report 与 buildReport 同源')
  eq(validatePlan(plan).errors, [], 'validatePlan 接受 report-only page')
  const mediaFields = plan.nodes.flatMap((n) => n.fields || []).filter((f) => f.key === 'image')
  ok(mediaFields.length > 0, '场景/道具卡有 image 字段', String(mediaFields.length))
  ok(mediaFields.every((f) => f.type === 'refMedia'), 'image 字段已改为 refMedia（卡片不持有媒体）', JSON.stringify(mediaFields.map((f) => f.type)))
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
