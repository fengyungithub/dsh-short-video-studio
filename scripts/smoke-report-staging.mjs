/**
 * 冒烟：novel-staging 的 report 数据（P2 第四个 skill）
 *
 * 站位报告只用 metrics / table / gates / doc —— 继续验证 block 词表；
 * 数字全部来自 staging.json（场次 / distinct 物件 / 出场人物 / 群演 / 质量门），
 * 不读场景图、不拼 HTML。
 *
 * 用法：node scripts/smoke-report-staging.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildReport, gateReport } from '../skills/novel-staging/scripts/novel-staging.mjs'
import {
  PAGE_KEY,
  buildPlan,
  validatePlan as validatePlanFile,
  validatePlanAgainst,
} from '../skills/novel-staging/scripts/plan.mjs'
import { validateReport, renderReportHtml } from '../lib/report-render.js'
import { validatePlan as validatePlanLib } from '../lib/canvas-plan.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

const doc = JSON.parse(readFileSync(resolve(ROOT, 'skills/novel-staging/examples/渡口-staging.json'), 'utf8'))
const report = buildReport(doc)
const scenes = doc.scenes || []
const locations = doc.locations || []
const distinctItems = new Set(locations.flatMap((l) => (l.items || []).map((i) => i.name))).size
const castIds = new Set(scenes.flatMap((s) => (s.places || []).map((p) => p.id)).filter(Boolean))
const extrasScenes = scenes.filter((s) => Number.isInteger(s.extras) && s.extras > 0).length
const sourceGates = gateReport(doc)

console.log('# 1 report 结构可校验')
{
  const { errors, warnings } = validateReport(report)
  eq(errors, [], '无校验错误')
  eq(warnings, [], '无告警')
  ok(report.title.includes('开场站位') && report.title.includes(doc.source), '标题标明开场站位与项目名', report.title)
}

console.log('# 2 数字与源数据对账')
{
  const metrics = report.blocks.find((b) => b.type === 'metrics')
  eq(metrics.items[0].value, scenes.length, 'KPI 场次 = scenes 长度')
  eq(metrics.items[1].value, distinctItems, 'KPI 认图物件 = distinct items')
  eq(metrics.items[2].value, castIds.size, 'KPI 出场人物 = places 里 distinct id')
  eq(metrics.items[3].value, extrasScenes, 'KPI 群演场次 = extras > 0 的场数')
  eq(metrics.items[4].value, `${sourceGates.filter((g) => g.ok).length}/${sourceGates.length}`, 'KPI 质量门 = gateReport 通过数')

  const table = report.blocks.find((b) => b.type === 'table')
  eq(table.rows.length, scenes.length, '站位表行数 = 场次数')
  eq(table.rows[0].ep, 'EP01', '集号格式 EP01')
  eq(table.rows[0].items, String((locations.find((l) => l.sceneId === scenes[0].sceneId)?.items || []).length), '首行认图件数按 sceneId 匹配地点')
  eq(table.rows[0].present, '沈知微 / 老周', '在场人物只列 present=true 的人')

  const gates = report.blocks.find((b) => b.type === 'gates')
  eq(gates.items.length, sourceGates.length, '门数 = gateReport')
  eq(gates.items.map((g) => g.id), sourceGates.map((g) => g.id), '门的 id 与顺序和源一致')
  eq(report.source, {
    kind: 'staging', scenes: scenes.length, locations: locations.length,
    characters: castIds.size, items: distinctItems,
    extras: scenes.reduce((n, s) => n + (Number.isInteger(s.extras) ? s.extras : 0), 0),
    gates: sourceGates.filter((g) => g.ok).length,
  }, 'source 记账与源数据一致')
}

console.log('# 3 导出渲染器可用')
{
  const html = renderReportHtml(report)
  ok(html.includes('<!doctype html>'), '完整 HTML')
  ok(html.includes('每场站位') && html.includes('质量门'), '含站位表与质量门区块')
  eq(renderReportHtml(report), renderReportHtml(report), '确定性')
}

console.log('# 4 plan 把 report 写进 page 节点')
{
  const plan = buildPlan(doc, { datasetPath: 'staging.json' })
  const page = plan.nodes.find((n) => n.kind === 'page')
  eq(page?.key, PAGE_KEY, '报告页 key = staging:page')
  ok(Array.isArray(page?.page?.report?.blocks) && page.page.report.blocks.length >= 3, 'page.report 存在')
  eq(page.page.report, buildReport(doc), 'page.report 与 buildReport 同源')
  eq(validatePlanFile(plan), [], 'plan.mjs 的 validatePlan 通过')
  eq(validatePlanAgainst(doc, plan), [], 'plan 与 staging.json 对账通过')
  eq(validatePlanLib(plan).errors, [], '插件 validatePlan 接受带 report 的 page')
}

console.log('# 5 report-only page 不依赖 HTML')
{
  // 只有数据、没有 file/globs 的 page：插件校验必须放行（HTML 是可选导出物）
  const reportOnly = {
    schemaVersion: 1,
    skill: 'novel-staging',
    dataset: { name: 'staging', path: 'staging.json' },
    nodes: [{ key: PAGE_KEY, kind: 'page', title: '⑤ 站位报告', group: '⑤ 站位报告', page: { report } }],
  }
  eq(validatePlanLib(reportOnly).errors, [], 'validatePlan 接受 report-only page')
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
