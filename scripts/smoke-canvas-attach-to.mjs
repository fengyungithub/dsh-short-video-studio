/**
 * 冒烟：生成到 owner（attachMediaToOwner）与毁卡防护（assertNodeIdReplaceable）
 *
 * 复现的问题：
 *   ① agent 侧图片工具只会新建 image 节点 → 用户拿到散图，不是卡片；
 *   ② `comfy_generate_image({nodeId: <entity 卡>})` 会把整张卡替换成 image 节点。
 *
 * 断言：
 *   ① media 字段：写进 values[field]，渲染节点标辅助（不上画布）；
 *   ② mediaList：按 item 合并，重复写同一 view 是原地更新；
 *   ③ 目标不存在 / 字段不是 media → 明确失败；
 *   ④ nodeId 指向 entity/text → 抛错（不毁卡），指向 image → 放行。
 *
 * 用法：node scripts/smoke-canvas-attach-to.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply, _internals } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-attach-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'src'), { recursive: true })
writeFileSync(join(ws, 'src', 'a.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'))
writeFileSync(join(ws, 'src', 'b.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'))
const projectFile = join(ws, 'canvas', SID, 'project.json')
const project = {
  settings: {}, approvals: {}, askLedger: [], datasets: {},
  nodes: [
    { id: 'card1', kind: 'entity', title: '场景卡', group: 'G', order: 1, createdAt: 1, updatedAt: 1, params: { fields: [{ key: 'summary', type: 'text' }, { key: 'image', type: 'media' }], values: {} } },
    { id: 'card2', kind: 'entity', title: '图集卡', group: 'G', order: 2, createdAt: 1, updatedAt: 1, params: { fields: [{ key: 'views', type: 'mediaList' }], values: { views: [] } } },
    { id: 'render1', kind: 'image', title: '渲染', group: 'G', order: 3, media: '', params: {} },
    { id: 'text1', kind: 'text', title: '文本', group: 'G', order: 4, content: 'x', params: {} },
  ],
}
writeFileSync(projectFile, JSON.stringify(project, null, 2))

apply({
  webServer: { register: () => () => {} },
  tools: { register: () => () => {} },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const read = () => JSON.parse(readFileSync(projectFile, 'utf8'))

console.log('# 1 media 字段：写进 values.image，渲染节点标辅助')
{
  const r = await _internals.attachMediaToOwner(ws, SID, { targetNodeId: 'card1', field: 'image', mediaPath: 'src/a.png', renderNodeId: 'render1' })
  ok(r.ok === true, '写回成功', r.error)
  const p = read()
  const card = p.nodes.find((n) => n.id === 'card1')
  ok(String(card.params.values.image).startsWith(`canvas/${SID}/`), 'values.image 指向 canvas/', card.params.values.image)
  ok(existsSync(join(ws, card.params.values.image)), '文件存在')
  ok(p.nodes.find((n) => n.id === 'render1').params.auxiliary === true, '渲染节点标为辅助产物（不显示为散图）')
  ok(p.nodes.filter((n) => n.params?.auxKind !== 'owner-media').length === 4, '没有新增可见节点（产物记录是隐藏的）')
}

console.log('# 2 mediaList：按 view 合并')
{
  const r1 = await _internals.attachMediaToOwner(ws, SID, { targetNodeId: 'card2', item: { view: 'front-full' }, mediaPath: 'src/a.png' })
  ok(r1.ok === true && r1.count === 1, '首次写入 1 项', JSON.stringify(r1))
  const r2 = await _internals.attachMediaToOwner(ws, SID, { targetNodeId: 'card2', item: { view: 'front-full' }, mediaPath: 'src/b.png' })
  ok(r2.ok === true && r2.count === 1 && r2.created === false, '同一 view 原地更新（不追加）', JSON.stringify(r2))
  const card = read().nodes.find((n) => n.id === 'card2')
  ok(card.params.values.views.length === 1, `views 仍 1 项（实际 ${card.params.values.views.length}）`)
  ok(card.params.values.views[0].file.includes('b.png'), 'file 指向新图')
}

console.log('# 3 失败路径明确')
{
  const a = await _internals.attachMediaToOwner(ws, SID, { targetNodeId: 'nope', field: 'image', mediaPath: 'src/a.png' })
  ok(a.ok === false && /目标节点不存在/.test(a.error), '目标不存在报错', a.error)
  const b = await _internals.attachMediaToOwner(ws, SID, { targetNodeId: 'card1', field: 'summary', mediaPath: 'src/a.png' })
  ok(b.ok === false && /不是 media/.test(b.error), '字段不是 media 报错', b.error)
  const c = await _internals.attachMediaToOwner(ws, SID, { targetNodeId: 'card1', mediaPath: 'src/none.png' })
  ok(c.ok === false && /不存在/.test(c.error), '文件不存在报错', c.error)
}

console.log('# 4 毁卡防护')
{
  let entityThrew = false
  try { _internals.assertNodeIdReplaceable(project, 'card1', 'image') } catch { entityThrew = true }
  ok(entityThrew, 'entity 卡被拒绝替换')
  let textThrew = false
  try { _internals.assertNodeIdReplaceable(project, 'text1', 'image') } catch { textThrew = true }
  ok(textThrew, 'text 节点被拒绝替换')
  let imageOk = true
  try { _internals.assertNodeIdReplaceable(project, 'render1', 'image') } catch { imageOk = false }
  ok(imageOk, 'image 节点允许重渲')
  let missingOk = true
  try { _internals.assertNodeIdReplaceable(project, 'missing', 'image') } catch { missingOk = false }
  ok(missingOk, '不存在的 nodeId 不抛（走新建）')
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
