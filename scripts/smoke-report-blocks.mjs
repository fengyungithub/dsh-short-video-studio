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
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')
import { buildReport, gateReport } from '../skills/novel-outline/scripts/novel-outline.mjs'
import { validateReport, renderReportHtml, normalizeReport } from '../lib/report-render.js'
import { buildPlan } from '../skills/novel-outline/scripts/plan.mjs'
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

console.log('# 6 plan 把 report 数据带进画布节点')
{
  const plan = buildPlan(outline, { datasetPath: 'outline.json' })
  const page = plan.nodes.find((n) => n.kind === 'page')
  ok(Boolean(page), 'plan 有 page 节点')
  ok(Array.isArray(page.page.report?.blocks) && page.page.report.blocks.length >= 5, 'page 带 report.blocks', String(page.page.report?.blocks?.length))
  eq(page.page.report.blocks[0].type, 'metrics', '第一个区块是 KPI')
  eq(page.page.report.blocks[0].items[0].value, Number(outline.params.episodes) || outline.episodes.length, 'page.report 与 buildReport 同源')
  const v = validatePlan(plan)
  eq(v.errors, [], 'validatePlan 接受 report-only page')
}

console.log('# 7 canvas_apply 把 report-only page 写进画布')
{
  const ws = mkdtempSync(join(tmpdir(), 'smoke-report-'))
  writeFileSync(join(ws, 'outline.json'), JSON.stringify(outline, null, 2))
  const prev = process.cwd()
  process.chdir(ws)
  try {
    const plan = buildPlan(outline, { datasetPath: 'outline.json' })
    const reg = []
    apply({
      webServer: { register: () => () => {} },
      tools: { register: (t) => { reg.push(t); return () => {} } },
      systemPrompt: { section: () => () => {} },
      workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: ['s1'] }), list: () => [{ id: 'w', path: ws, sessionIds: ['s1'] }] },
      on: () => () => {},
      effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
    })
    const T = Object.fromEntries(reg.map((t) => [t.name, t]))
    const exec = { agent: { id: 's1', session: { id: 's1', meta: { cwd: ws } } } }
    const r = await T.canvas_apply.execute({ sessionId: 's1', workspaceId: 'w', plan }, exec)
    ok(r?.ok !== false, 'canvas_apply 成功', JSON.stringify(r).slice(0, 200))
    const proj = JSON.parse(readFileSync(join(ws, 'canvas', 's1', 'project.json'), 'utf8'))
    const page = proj.nodes.find((n) => n.kind === 'page')
    ok(Boolean(page), '画布上有 page 节点')
    ok(Array.isArray(page?.params?.page?.report?.blocks) && page.params.page.report.blocks.length >= 5, '节点 params.page.report 落盘', JSON.stringify(page?.params?.page && Object.keys(page.params.page)))
    eq(page.params.page.report.blocks[0].type, 'metrics', '落盘的是同一份 blocks')

    // 导出渲染器接线：canvas_export_report 生成自包含 HTML 并写 page.file
    const exp = await T.canvas_export_report.execute({ sessionId: 's1', workspaceId: 'w', nodeId: page.id }, exec)
    ok(exp.ok === true, '导出报告成功', JSON.stringify(exp).slice(0, 200))
    const html = readFileSync(join(ws, exp.file), 'utf8')
    ok(html.includes('<!doctype html>') && html.includes('渡口'), '导出 HTML 含标题', html.slice(0, 80))
    const after = JSON.parse(readFileSync(join(ws, 'canvas', 's1', 'project.json'), 'utf8'))
    const p2 = after.nodes.find((n) => n.kind === 'page')
    eq(p2.params.page.file, exp.file, 'page.file 已写回节点')
  } finally {
    process.chdir(prev)
  }
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
