/**
 * 冒烟：canvas_apply（plan 投影）+ canvas_pull(apply)（字段回写）
 *
 * 验证画布优先机制的核心不变量：
 *   ① plan → 节点，按稳定 key 幂等；② page 节点（旧 report 别名）可渲染；
 *   ③ 人改字段 → canvas_pull 写回 JSON；④ 两边都改 → 冲突，不静默覆盖；
 *   ⑤ 报告 HTML 缺失 → 显式失败，不静默丢节点。
 *
 * 用法：node scripts/smoke-canvas-apply.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPlan } from '../skills/novel-storyboard/scripts/plan.mjs'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-canvas-apply-'))
const SID = 's1'
mkdirSync(join(ws, 'out'), { recursive: true })
copyFileSync(new URL('../skills/novel-storyboard/examples/渡口-storyboard.json', import.meta.url), join(ws, 'out', '渡口-storyboard.json'))
writeFileSync(join(ws, 'out', '渡口-storyboard-report.html'), '<!doctype html><title>分镜报告</title><p>ok</p>')

const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }
const call = (n, a) => T[n].execute({ sessionId: SID, workspaceId: 'w', ...a }, exec)
const projectFile = join(ws, 'canvas', SID, 'project.json')

const board = JSON.parse(readFileSync(join(ws, 'out', '渡口-storyboard.json'), 'utf8'))
const genPlan = (opts = {}) => buildPlan(board, { datasetPath: 'out/渡口-storyboard.json', htmlPath: 'out/渡口-storyboard-report.html', ...opts })
const plan = genPlan()

console.log('# 1 投影：10 段 form + 1 个 page')
{
  const r = await call('canvas_apply', { plan, dryRun: true })
  ok(r.ok === true, 'dryRun 通过', r.error)
  ok(r.created === 11, `dryRun 报 11 个新建（实际 ${r.created}）`)
  const r2 = await call('canvas_apply', { plan })
  ok(r2.ok === true && r2.created === 11, '实际创建 11 个节点', r2.error)
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  ok(p.nodes.filter((n) => n.kind === 'record').length === 10, '10 个 record 段卡')
  ok(p.nodes.filter((n) => n.kind === 'page').length === 1, '1 个 page 节点')
  ok(p.datasets?.storyboard?.jsonPath === 'out/渡口-storyboard.json', '数据集已注册')
  const node = p.nodes.find((n) => n.params.key === 'storyboard:episodes[0].segments[0]')
  ok(node?.params?.fields?.length >= 4, '段卡带字段 schema')
  ok(node?.params?.base?.h3Prompt?.hash?.startsWith('sha256:'), '可编辑字段有 baseHash')
  ok(node?.params?.values?.duration > 0, '派生总时长已计算')
  ok(p.nodes.find((n) => n.kind === 'page').params.page.file.startsWith(`canvas/${SID}/`), '报告 HTML 已拷进 canvas/')
}

console.log('# 2 幂等：同一份 plan 再跑一次')
{
  const r = await call('canvas_apply', { plan })
  ok(r.ok === true && r.created === 0 && r.updated === 0 && r.unchanged === 11, `全部 unchanged（${r.unchanged}）`, r.error)
}

console.log('# 3 人改字段 → canvas_pull(apply) 写回 JSON')
{
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const node = p.nodes.find((n) => n.params.key === 'storyboard:episodes[0].segments[0]')
  node.params.values.h3Prompt = '画布改过的提示词'
  node.params.dirty = ['h3Prompt']
  writeFileSync(projectFile, JSON.stringify(p, null, 2))
  const r = await call('canvas_pull', { apply: true })
  ok(r.ok === true && r.applied.length === 1, '拉回并写回 1 个字段', r.error)
  const json = JSON.parse(readFileSync(join(ws, 'out', '渡口-storyboard.json'), 'utf8'))
  ok(json.episodes[0].segments[0].h3Prompt === '画布改过的提示词', 'JSON 已更新')
  const p2 = JSON.parse(readFileSync(projectFile, 'utf8'))
  const n2 = p2.nodes.find((n) => n.params.key === 'storyboard:episodes[0].segments[0]')
  ok((n2.params.dirty || []).length === 0, 'dirty 已清空')
}

console.log('# 4 两边都改 → 冲突，不覆盖')
{
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const node = p.nodes.find((n) => n.params.key === 'storyboard:episodes[0].segments[0]')
  node.params.values.h3Prompt = '画布又改'
  node.params.dirty = ['h3Prompt']
  writeFileSync(projectFile, JSON.stringify(p, null, 2))
  const json = JSON.parse(readFileSync(join(ws, 'out', '渡口-storyboard.json'), 'utf8'))
  json.episodes[0].segments[0].h3Prompt = 'JSON 也改'
  writeFileSync(join(ws, 'out', '渡口-storyboard.json'), JSON.stringify(json, null, 2))
  const r = await call('canvas_apply', { plan })
  ok(r.ok === false && r.conflicts.length === 1, 'apply 报冲突', JSON.stringify(r.conflicts))
  const after = JSON.parse(readFileSync(join(ws, 'out', '渡口-storyboard.json'), 'utf8'))
  ok(after.episodes[0].segments[0].h3Prompt === 'JSON 也改', 'JSON 未被覆盖')
}

console.log('# 5 报告 HTML 缺失 → 显式失败')
{
  const plan2 = genPlan({ htmlPath: undefined })
  plan2.nodes = plan2.nodes.filter((n) => n.kind === 'page').map((n) => ({ ...n, page: { ...n.page, globs: ['nope-*.html'], optional: false } }))
  const r = await call('canvas_apply', { plan: plan2 })
  ok(r.ok === false && /找不到 HTML/.test(r.error), '缺报告时显式失败', r.error)
}

console.log('# 6 page 旧别名：canvas_put(report) 归一为 page')
{
  const r = await call('canvas_put', { nodes: [{ kind: 'report', title: '旧报告', group: '旧', html: 'out/渡口-storyboard-report.html' }] })
  ok(r.ok === true, '旧 report 可写', r.error)
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  ok(p.nodes.find((n) => n.title === '旧报告')?.kind === 'page', 'kind 归一为 page')
}

console.log('# 7 旧投影（无 key、text 节点）按 source.path 认领，不产生第二套节点')
{
  const SID2 = 's2'
  const call2 = (n, a) => T[n].execute({ sessionId: SID2, workspaceId: 'w', ...a }, { agent: { id: SID2, session: { id: SID2, meta: { cwd: ws } } } })
  await call2('canvas_put', { nodes: [{ kind: 'text', title: 'E01-01 片段', group: '⑥ 分镜', content: '旧正文', source: { dataset: 'storyboard', path: 'episodes[0].segments[0]', fields: ['h3Prompt'] } }] })
  const plan2 = buildPlan(board, { datasetPath: 'out/渡口-storyboard.json' })
  const r = await call2('canvas_apply', { plan: plan2 })
  ok(r.ok === true, 'apply 通过', r.error)
  const p = JSON.parse(readFileSync(join(ws, 'canvas', SID2, 'project.json'), 'utf8'))
  const seg = p.nodes.filter((n) => n.params?.source?.path === 'episodes[0].segments[0]')
  ok(seg.length === 1, `同一 source.path 只有 1 个节点（实际 ${seg.length}）`)
  ok(seg[0]?.kind === 'record' && seg[0]?.title === 'E01-01 分镜段', '旧 text 节点原地升级为 record', JSON.stringify(seg.map((n) => [n.kind, n.title])))
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
