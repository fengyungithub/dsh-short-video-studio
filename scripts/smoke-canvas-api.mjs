/**
 * 冒烟：画布三件套 canvas_put / canvas_pull / canvas_get（重构期 5）
 *
 * 验证的是用户定的架构原则：
 *   **skill 决定何时写、写什么、顺序、依赖谁；插件只记类型 / 参数 / 元数据 / 依赖。**
 *
 * 用法：node scripts/smoke-canvas-api.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { apply } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-canvas-'))
const SID = 'c1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'src'), { recursive: true })
writeFileSync(join(ws, 'src', 'a.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'))
writeFileSync(join(ws, 'src', 'a.mp4'), Buffer.from('00000018667479706d703432', 'hex'))
writeFileSync(join(ws, 'src', 'report.html'), '<!doctype html><title>r</title><p>hi</p>')
process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'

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

console.log('# 1 三件套都注册了')
ok(typeof T.canvas_put === 'object', 'canvas_put 存在')
ok(typeof T.canvas_pull === 'object', 'canvas_pull 存在')
ok(typeof T.canvas_get === 'object', 'canvas_get 存在')
ok(typeof T.canvas_apply === 'object', 'canvas_apply 存在（plan 投影入口）')

console.log('# 2 画布写入：无兼容价值的已下线，1.x 名字留兼容别名')
// 这几个没有等价能力可转发（媒体挂载 / 报告嵌入 / 数据集导入导出 / 提示词配对），
// 直接下线。
for (const n of ['canvas_add_media', 'canvas_embed_report', 'canvas_pair_prompt',
  'canvas_import_dataset', 'canvas_export_dataset']) {
  ok(T[n] === undefined, `${n} 已下线`)
}
// 但这三个**有等价入口**（canvas_put / canvas_set_state），而**外部 skill 不在本包里**、
// 是按 1.x 名字写的：直接删会把它们从「能跑」变成「unknown tool」，失败点还出现在流程
// 中段。所以留同名别名转发 + 弃用标记（行为断言见 smoke-legacy-aliases）。
for (const n of ['canvas_write_node', 'canvas_group_nodes', 'canvas_reorder']) {
  ok(typeof T[n] === 'object', `${n} 保留 1.x 兼容别名`)
  ok(/1\.x 别名/.test(String(T[n]?.description || '')), `${n} 的描述标明是 1.x 别名`)
}
// 这条**不转发**：分档提示词库的语义在 2.0 反转了（提示词属于产物节点 params.prompt），
// 静默转发会丢分段。保留同名只为让老调用拿到一句能照着做的报错。
ok(typeof T.canvas_write_prompt_bank === 'object', 'canvas_write_prompt_bank 保留同名（只为给出可执行的报错）')
ok(/已废弃/.test(String(T.canvas_write_prompt_bank?.description || '')), 'canvas_write_prompt_bank 的描述标明已废弃')

console.log('# 3 写入六种类型 + 依赖声明')
{
  const r = await call('canvas_put', {
    order: ['角色', '分镜'],
    nodes: [
      { kind: 'text', title: '角色卡', group: '角色', content: '沈知微', editable: ['oneLiner'], values: { oneLiner: '十九岁女学生' } },
      { kind: 'image', title: 'f1', group: '分镜', path: 'src/a.png', depends_on: [], editable: ['frame'], values: { frame: '中景，浓雾' } },
      { kind: 'video', title: 'E01-01', group: '分镜', path: 'src/a.mp4', depends_on: [], editable: ['blocking'], readonly: ['h3Prompt'] },
      { kind: 'page', title: '大纲报告', group: '角色', html: 'src/report.html', height: 800 },
      { kind: 'table', title: '爽点表', group: '角色', content: '| a | b |' },
    ],
  })
  ok(r.ok === true, '批量写入成功', r.error)
  ok((r.nodes || []).length === 5, `写入 5 个节点（实际 ${(r.nodes || []).length}）`)
  ok((r.nodes || []).every((n) => n.action === 'created'), '全部是 created')
}

console.log('# 4 幂等：重跑不产生重复')
{
  const before = (await call('canvas_get', {})).nodes.length
  const r = await call('canvas_put', {
    nodes: [{ kind: 'text', title: '角色卡', group: '角色', content: '沈知微（改）', editable: ['oneLiner'] }],
  })
  const after = (await call('canvas_get', {})).nodes.length
  ok(r.ok === true && r.nodes[0].action === 'updated', '同 (title,group) 是 updated')
  ok(after === before, `节点数不变（${before} → ${after}）`)
}

console.log('# 5 依赖边来自 skill 显式声明')
{
  const all = (await call('canvas_get', {})).nodes
  const card = all.find((n) => n.title === '角色卡')
  const shot = all.find((n) => n.title === 'f1')
  await call('canvas_put', {
    nodes: [{ kind: 'video', title: 'E01-01', group: '分镜', path: 'src/a.mp4', depends_on: [card.id, shot.id], editable: ['blocking'] }],
  })
  const r = await call('canvas_get', { nodeId: all.find((n) => n.title === 'E01-01').id })
  ok((r.node.upstream || []).length === 2, `视频节点有 2 个上游（实际 ${(r.node.upstream || []).length}）`)
  ok((r.node.upstream || []).every((u) => u.kind === 'declared'), '边的 kind 是 declared（skill 声明，不是反推）')
}

console.log('# 6 canvas_pull 只返回 editable 白名单')
{
  const r = await call('canvas_pull', {})
  ok(r.ok === true, '拉回成功', r.error)
  const clip = (r.nodes || []).find((n) => n.title === 'E01-01')
  ok(Boolean(clip), '视频节点在拉回列表里')
  ok(JSON.stringify(clip.editable) === '["blocking"]', `editable 只有 blocking（实际 ${JSON.stringify(clip.editable)}）`)
  ok(JSON.stringify(clip.readonly) === '["h3Prompt"]', 'readonly 有 h3Prompt')
  ok(!('h3Prompt' in (clip.values || {})), 'readonly 字段不会出现在 values 里')
}

console.log('# 7 拒绝非法输入')
{
  const r1 = await call('canvas_put', { nodes: [{ kind: 'bogus', title: 'x' }] })
  ok(r1.ok === false && /不支持的 kind/.test(r1.nodes[0].error), '拒绝未知 kind')
  const r2 = await call('canvas_put', { nodes: [{ kind: 'text', title: 'x' }] })
  ok(r2.ok === false && /需要 content/.test(r2.nodes[0].error), 'text 缺 content 被拒')
  const r3 = await call('canvas_put', { nodes: [{ kind: 'image', title: 'y', path: 'src/nope.png' }] })
  ok(r3.ok === false && /不存在/.test(r3.nodes[0].error), '媒体文件不存在被拒')
}

console.log('# 8 page 节点被拷进 canvas 目录（report 旧名兼容）')
{
  const all = (await call('canvas_get', {})).nodes
  const rep = all.find((n) => n.title === '大纲报告')
  const full = (await call('canvas_get_node', { nodeId: rep.id })).node
  ok(full.kind === 'page', `旧 report 写入归一为 page（实际 ${full.kind}）`)
  ok(/^canvas\//.test(full.params?.page?.file || ''), `page.file 在 canvas/ 下（${full.params?.page?.file}）`)
}

console.log('# 9 dryRun 不写')
{
  const before = (await call('canvas_get', {})).nodes.length
  await call('canvas_put', { dryRun: true, nodes: [{ kind: 'text', title: '不该存在', content: 'x' }] })
  const after = (await call('canvas_get', {})).nodes.length
  ok(after === before, `dryRun 没写（${before} → ${after}）`)
}

console.log('# 10 人改后 canvas_pull 能拿到新值（skill 据此覆盖自己的数据）')
{
  const all = (await call('canvas_get', {})).nodes
  const shot = all.find((n) => n.title === 'f1')
  // 模拟人在画布上改了 editable 字段 frame
  await call('canvas_put', { nodes: [{ kind: 'image', title: 'f1', group: '分镜', path: 'src/a.png', editable: ['frame'], values: { frame: '人改后的新描述' } }] })
  const r = await call('canvas_pull', { nodeIds: [shot.id] })
  ok(r.ok === true, '拉回成功', r.error)
  const got = (r.nodes || [])[0]
  ok(got?.values?.frame === '人改后的新描述', `拿到人改的值（实际 ${JSON.stringify(got?.values)}）`)
}

console.log('# 11 重投影不覆盖人改的 values')
{
  const r = await call('canvas_put', { nodes: [{ kind: 'image', title: 'f1', group: '分镜', path: 'src/a.png', editable: ['frame'] }] })
  ok(r.ok === true, '重写成功', r.error)
  const pull = await call('canvas_pull', {})
  const got = (pull.nodes || []).find((n) => n.title === 'f1')
  ok(got?.values?.frame === '人改后的新描述', `没传 values 时保留原值（实际 ${JSON.stringify(got?.values)}）`)
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
process.exit(failed === 0 ? 0 : 1)
