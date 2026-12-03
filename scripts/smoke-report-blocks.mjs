/**
 * 冒烟：report 数据 + 共享渲染器（P2 第一块）
 *
 * 验证 plan §7 的核心：
 *   ① skill 只产 blocks 数据（buildReport），不拼 HTML；
 *   ② 数据能被校验、能被导出渲染器渲染（同一份数据将来也能画布渲染）；
 *   ③ block 数字与源数据对得上（集数 / 爽点 / 角色 / 门）；
 *   ④ 未知 block 类型降级为 doc，不中断渲染。
 *
 * 用法：node scripts/smoke-report-blocks.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildReport, gateReport } from '../skills/novel-outline/scripts/novel-outline.mjs'
import { validateReport, renderReportHtml, normalizeReport } from '../lib/report-render.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

const outline = JSON.parse(readFileSync(resolve(ROOT, 'skills/novel-outline/examples/渡口-outline.json'), 'utf8'))
const report = buildReport(outline)

console.log('# 1 report 结构可校验')
{
  const { errors, warnings } = validateReport(report)
  eq(errors, [], '无校验错误')
  ok(Array.isArray(report.blocks) && report.blocks.length >= 5, 'blocks 非空', String(report.blocks.length))
  ok(report.version === 1, 'version=1')
  ok(report.title.includes(outline.source), '标题带书名', report.title)
  ok(warnings.length === 0, '无告警', JSON.stringify(warnings))
}

console.log('# 2 block 数字与源数据对得上')
{
  const metrics = report.blocks.find((b) => b.type === 'metrics')
  const total = Number(outline.params.episodes) || outline.episodes.length
  eq(metrics.items[0].value, total, 'KPI 集数 = params.episodes')
  eq(metrics.items[1].value, outline.beats.length, 'KPI 爽点 = beats 数')
  eq(metrics.items[2].value, outline.characters.length, 'KPI 角色 = characters 数')

  const epTable = report.blocks.find((b) => b.type === 'table' && b.title === '分集梗概')
  eq(epTable.rows.length, outline.episodes.length, '分集表行数 = 集数')
  eq(epTable.rows[0].ep, 'EP01', '集号格式')
  eq(epTable.rows[0].hook, outline.episodes[0].hook, '钩子逐字来自数据')

  const timeline = report.blocks.find((b) => b.type === 'timeline')
  eq(timeline.marks.length, outline.beats.length, '时间轴 mark 数 = 爽点数')
  eq(timeline.marks[0].at, outline.beats[0].episode, 'mark 落在对应集')
  eq(timeline.axis.max, total, '轴上限 = 集数')

  const gates = report.blocks.find((b) => b.type === 'gates')
  const srcGates = gateReport(outline)
  eq(gates.items.length, srcGates.length, '门数 = gateReport 数')
  eq(gates.items[0].id, srcGates[0].id, '门的 id 与源一致')
}

console.log('# 3 导出渲染器消费同一份数据')
{
  const html = renderReportHtml(report, { subtitle: 'smoke' })
  ok(html.includes('<!doctype html>'), '产出完整 HTML')
  ok(html.includes(report.title.replace(/&/g, '&amp;')), 'HTML 标题来自数据')
  const hook = outline.episodes[0].hook
  ok(html.includes(hook.slice(0, 8).replace(/&/g, '&amp;')), '正文包含数据里的钩子（不是另编的）')
  ok((html.match(/<table/g) || []).length >= 2, '至少两张表（分集/角色）')
  ok(html.includes('质量门'), '含质量门区块')
  // 同一份数据两次渲染逐字一致（确定性）
  eq(renderReportHtml(report), renderReportHtml(report), '同输入同输出')
}

console.log('# 4 未知 block 降级为 doc')
{
  const r = normalizeReport({ version: 1, title: 'x', blocks: [{ type: 'unknown_thing', title: '怪块', data: { a: 1 } }] })
  eq(r.blocks[0].type, 'doc', '降级为 doc')
  ok(r.blocks[0].paragraphs[0].includes('"a": 1'), '原数据变成可读文本')
  const html = renderReportHtml({ version: 1, title: 'x', blocks: [{ type: 'unknown_thing', title: '怪块', data: { a: 1 } }] })
  ok(html.includes('怪块'), '降级后仍能渲染')
}

console.log('# 5 校验能挡住错误形态')
{
  eq(validateReport({ version: 1, title: '', blocks: [] }).errors.length >= 2, true, '空 title / 空 blocks 报错')
  const e = validateReport({ version: 1, title: 't', blocks: [{ type: 'table', title: 't' }] })
  ok(e.errors.some((x) => x.includes('columns')), 'table 缺 columns 报错')
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
