/**
 * scripts/smoke-canvas-apply.mjs —— canvas_apply（声明式写入）回归
 *
 * 验证画布作为统一基底的三个性质：
 *   1. 幂等：同样的输入重跑不产生重复节点
 *   2. 同构：走的是 canvas_write_node / canvas_add_media 同一套实现
 *      （配置卡保护、路径越界校验、批准失效语义都不该另开分支）
 *   3. 如实：部分成功逐项报告，不做假原子性
 */

import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { apply, _internals } = await import('../lib/index.js')

const tmpRoot = mkdtempSync(join(tmpdir(), 'svs-canvas-apply-'))
const SID = 'smoke-apply'
mkdirSync(join(tmpRoot, 'canvas', SID), { recursive: true })

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; return true }
  fail++
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`)
  return false
}
function eq(name, actual, expected) {
  return ok(name, JSON.stringify(actual) === JSON.stringify(expected),
    `实际 ${JSON.stringify(actual)} / 期望 ${JSON.stringify(expected)}`)
}

const registered = []
const workspace = { id: 'ws', path: tmpRoot, sessionIds: [SID] }
process.env.DSH_SVS_SKILL_INSTALL = 'off'
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { registered.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: (id) => (id === 'ws' ? workspace : undefined), list: () => [workspace] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const byName = Object.fromEntries(registered.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: tmpRoot } } } }
const call = (name, args) => byName[name].execute({ sessionId: SID, workspaceId: 'ws', ...args }, exec)
const project = () => JSON.parse(readFileSync(join(tmpRoot, 'canvas', SID, 'project.json'), 'utf8'))
/** 非配置卡节点（canvas_set_state 会自动建「项目配置」卡，不该算进本工具的产出）。 */
const userNodes = () => project().nodes.filter((n) => !n.params?.configCard)

// 媒体夹具：工作区内的小 png
const pngRel = `canvas/${SID}/card.png`
writeFileSync(join(tmpRoot, pngRel), Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))

console.log('[1] 工具注册与 schema')
{
  const t = byName['canvas_apply']
  ok('已注册', Boolean(t))
  eq('nodes 必填', t?.parameters?.required, ['nodes'])
  ok('暴露 groupOrder / dryRun', ['groupOrder', 'dryRun'].every((k) => t?.parameters?.properties?.[k]))
  ok('kind 枚举覆盖五类', JSON.stringify(t?.parameters?.properties?.nodes?.items?.properties?.kind?.enum)
    === JSON.stringify(['text', 'table', 'image', 'video', 'audio']))
  ok('有 output.render', typeof t?.output?.render === 'function')
}

console.log('[2] 批量写入 + 分组顺序，一次调用')
{
  const r = await call('canvas_apply', {
    groupOrder: ['story planning', 'character cards', 'shot clips'],
    nodes: [
      { key: 'brief', kind: 'text', title: '项目简报', content: '# 简报\n渡口改编', group: 'story planning' },
      { key: 'table', kind: 'table', title: '镜头表', content: '| 镜头编号 | 描述 |\n| --- | --- |\n| S01 | 河岸 |\n', group: 'shot table' },
      { key: 'card', kind: 'image', title: '主角卡', path: pngRel, group: 'character cards' },
    ],
  })
  ok('全部成功', r.ok === true, r.error)
  eq('三项都创建', r.nodes.map((n) => n.action), ['created', 'created', 'created'])
  ok('byKey 给了 nodeId', Boolean(r.byKey.brief && r.byKey.table && r.byKey.card))
  const p = project()
  eq('本工具写入了 3 个节点（不含系统配置卡）', userNodes().length, 3)
  ok('groupOrder 写入设置（系统会在最前补配置卡分组）',
    JSON.stringify(p.settings.groupOrder.slice(-3)) === JSON.stringify(['story planning', 'character cards', 'shot clips']),
    JSON.stringify(p.settings.groupOrder))
  ok('媒体真拷贝进画布目录', existsSync(join(tmpRoot, p.nodes.find((n) => n.title === '主角卡').media)))
}

console.log('[3] 幂等：同一份输入重跑不产生重复节点')
{
  const payload = {
    nodes: [
      { key: 'brief', kind: 'text', title: '项目简报', content: '# 简报\n渡口改编', group: 'story planning' },
      { key: 'card', kind: 'image', title: '主角卡', path: pngRel, group: 'character cards' },
    ],
  }
  const r = await call('canvas_apply', payload)
  ok('第二次调用成功', r.ok === true, r.error)
  eq('全部是 updated 不是 created', r.nodes.map((n) => n.action), ['updated', 'updated'])
  eq('节点数没有增加', userNodes().length, 3)
  // 第三次也一样
  await call('canvas_apply', payload)
  eq('第三次仍是 3 个节点', userNodes().length, 3)
}

console.log('[4] upsert=false 强制新建')
{
  const r = await call('canvas_apply', {
    nodes: [{ kind: 'text', title: '项目简报', content: '另一份', group: 'story planning', upsert: false }],
  })
  eq('新建而非更新', r.nodes[0].action, 'created')
  eq('节点数 +1', userNodes().length, 4)
}

console.log('[5] 同构：配置卡保护沿用 canvas_write_node')
{
  const cfgId = _internals.configCardId(SID)
  const r = await call('canvas_apply', {
    nodes: [{ kind: 'text', title: '配置', content: 'x', group: '项目配置', nodeId: cfgId }],
  })
  ok('写配置卡被拒（同样的拒绝理由）', r.ok === false && /配置卡由系统维护/.test(r.nodes[0].error),
    JSON.stringify(r.nodes[0]))
}

console.log('[6] 同构：路径越界校验沿用 canvas_add_media')
{
  const r = await call('canvas_apply', {
    nodes: [{ kind: 'image', title: '越界卡', path: '/etc/hosts', group: 'character cards' }],
  })
  ok('工作区外路径被拒', r.ok === false && /工作区内/.test(r.nodes[0].error), JSON.stringify(r.nodes[0]))
}

console.log('[7] 如实：部分成功逐项报告')
{
  const before = userNodes().length
  const r = await call('canvas_apply', {
    nodes: [
      { kind: 'text', title: '好的一步', content: 'ok', group: 'story planning' },
      { kind: 'image', title: '坏的一步', path: 'nope/missing.png', group: 'character cards' },
      { kind: 'text', title: '又一步', content: 'ok2', group: 'story planning' },
    ],
  })
  ok('整体 ok=false', r.ok === false)
  eq('逐项动作', r.nodes.map((n) => n.action), ['created', 'failed', 'created'])
  eq('好的两步真的落盘了', userNodes().length, before + 2)
  ok('失败项带原因', /不存在/.test(r.nodes[1].error), r.nodes[1].error)
}

console.log('[8] 非法输入')
{
  const r1 = await call('canvas_apply', { nodes: [{ kind: 'video', title: 'x', group: 'g' }] })
  ok('媒体缺 path 报错', r1.ok === false && /需要 path/.test(r1.nodes[0].error))
  const r2 = await call('canvas_apply', { nodes: [{ kind: 'weird', title: 'x' }] })
  ok('未知 kind 报错', r2.ok === false && /不支持的 kind/.test(r2.nodes[0].error))
  const r3 = await call('canvas_apply', { nodes: [] })
  ok('空 nodes 报错', r3.ok === false && /nodes 为空/.test(r3.error))
}

console.log('[9] dryRun：只解析不落盘')
{
  const before = userNodes().length
  const r = await call('canvas_apply', {
    dryRun: true,
    nodes: [
      { kind: 'text', title: '预演 A', content: 'x', group: 'story planning' },
      { kind: 'text', title: '项目简报', content: 'x', group: 'story planning' },
    ],
  })
  ok('dryRun 成功', r.ok === true, r.error)
  eq('动了什么', r.nodes.map((n) => n.action), ['created', 'updated'])
  eq('画布没变', userNodes().length, before)
}

console.log('[10] render 不抛')
{
  const t = byName['canvas_apply']
  for (const v of [{ ok: true, nodes: [] }, { ok: false, error: 'x' }, { ok: true, nodes: [{ kind: 'text', title: 'a', action: 'created' }] }]) {
    ok('render 返回字符串', typeof t.output.render({}, v) === 'string')
  }
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
