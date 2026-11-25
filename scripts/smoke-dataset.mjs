/**
 * 冒烟：数据集投影与回写（重构期 3 / 决策 D2 + Q-A…Q-E）
 *
 * 验证：
 *   ① canvas_import_dataset 登记 + 投影（Q-B：content 只存字段原文；Q-C：路径由调用方给）
 *   ② 重投影按 (dataset,path) 幂等（R-2）
 *   ③ 画布改 → canvas_export_dataset 回写 JSON（Q-A 字段级；Q-E 单边）
 *   ④ 回写后 dirty 清空，再回写无内容
 *   ⑤ 指纹兜底：不走编辑接口的写入也能被认出（Q-D 的 b）
 *   ⑥ dryRun 只算不写
 *
 * 用法：node scripts/smoke-dataset.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { apply } = await import('../lib/index.js')

const ws = mkdtempSync(join(tmpdir(), 'smoke-dataset-'))
const SID = 'd1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
process.env.DSH_SVS_SKILL_INSTALL = 'off'; process.env.DSH_SVS_SKILL_REFRESH = 'off'
const reg = []
apply({ webServer: { register: () => () => {} }, tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} }, workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {}, effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} } })
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const call = (n, a) => T[n].execute({ sessionId: SID, workspaceId: 'w', ...a }, { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } })

let bad = 0
const ok = (c, n, d = '') => { console.log((c ? '  ✓ ' : '  ✗ ') + n + (c ? '' : `  ← ${d}`)); if (!c) bad++ }

// 造一份 shuohao 形状的 storyboard.json
const sb = { source: '测试剧', episodes: [{ ep: 1, segments: [
  { id: 'E01-01', h3Prompt: 'v2 prompt one', blocking: 'b1', cuts: [{ frame: 'f1', shot: 's1', seconds: 2.5 }] },
  { id: 'E01-02', h3Prompt: 'v2 prompt two', blocking: 'b2', cuts: [{ frame: 'f2', shot: 's2', seconds: 3 }] },
] }] }
const jp = join(ws, 'sb.json')
writeFileSync(jp, JSON.stringify(sb, null, 2))

console.log('# 1 登记数据集 + 投影')
let r = await call('canvas_import_dataset', {
  dataset: 'storyboard', jsonPath: 'sb.json',
  projections: [
    { path: 'episodes[0].segments[0]', kind: 'text', title: 'E01-01 提示词', group: '提示词', fields: ['h3Prompt'] },
    { path: 'episodes[0].segments[1]', kind: 'text', title: 'E01-02 提示词', group: '提示词', fields: ['h3Prompt'] },
  ],
})
ok(r.ok === true, '导入成功', r.error)
ok(r.nodes.length === 2, `投影 2 个节点（实际 ${r.nodes.length}）`)
ok(r.nodes[0].action === 'created', '第一次是 created')

let nodes = (await call('canvas_list_nodes', {})).nodes
const n1 = nodes.find((n) => n.title === 'E01-01 提示词')
ok(n1 && n1.content === 'v2 prompt one', 'Q-B：content 只存 h3Prompt 原文', n1?.content)
ok(n1?.params?.source?.path === 'episodes[0].segments[0]', '带 source.path')
ok(!!n1?.params?.source?.baseHash, '带 baseHash')

console.log('# 2 重投影幂等（按 dataset+path 原地更新）')
r = await call('canvas_import_dataset', {
  dataset: 'storyboard', jsonPath: 'sb.json',
  projections: [{ path: 'episodes[0].segments[0]', kind: 'text', title: 'E01-01 提示词', group: '提示词', fields: ['h3Prompt'] }],
})
nodes = (await call('canvas_list_nodes', {})).nodes
ok(nodes.filter((n) => n.title === 'E01-01 提示词').length === 1, '节点数没变（幂等）')
ok(r.nodes[0].action === 'updated', '第二次是 updated')

console.log('# 3 画布改 → 回写 JSON')
await T.canvas_write_node.execute({ sessionId: SID, workspaceId: 'w', nodeId: n1.id, kind: 'text', title: 'E01-01 提示词', content: 'v3 prompt one', group: '提示词' }, { agent: { id: SID } })
r = await call('canvas_export_dataset', { dataset: 'storyboard' })
ok(r.ok === true, '回写成功', r.error)
ok(r.applied.length === 1, `回写 1 个节点（实际 ${r.applied.length}）`)
const after = JSON.parse(readFileSync(jp, 'utf8'))
ok(after.episodes[0].segments[0].h3Prompt === 'v3 prompt one', 'JSON 里的 h3Prompt 变成了 v3', after.episodes[0].segments[0].h3Prompt)
ok(after.episodes[0].segments[1].h3Prompt === 'v2 prompt two', '没改的段保持原样')
ok(r.rev === 1, `数据集 rev +1（实际 ${r.rev}）`)

console.log('# 4 回写后 dirty 清空、再回写无内容')
r = await call('canvas_export_dataset', { dataset: 'storyboard' })
ok(r.ok === true && r.applied.length === 0, '第二次回写没有内容（已同步）')

console.log('# 5 指纹兜底：不经过编辑接口的写入也能被认出')
// 直接改 project.json 里的 content（模拟外部写入），不动 dirty
const pf = join(ws, 'canvas', SID, 'project.json')
const pj = JSON.parse(readFileSync(pf, 'utf8'))
const target = pj.nodes.find((n) => n.id === n1.id)
target.content = 'v4 prompt one'
delete target.params.dirty
writeFileSync(pf, JSON.stringify(pj, null, 2))
r = await call('canvas_export_dataset', { dataset: 'storyboard' })
ok(r.ok === true && r.applied.length === 1, 'Q-D 指纹兜底认出改动', JSON.stringify(r.skipped))
ok(JSON.parse(readFileSync(jp, 'utf8')).episodes[0].segments[0].h3Prompt === 'v4 prompt one', 'v4 已回写')

console.log('# 6 dryRun 不写')
const before6 = readFileSync(jp, 'utf8')
const pj6 = JSON.parse(readFileSync(pf, 'utf8'))
pj6.nodes.find((n) => n.id === n1.id).content = 'v5'
writeFileSync(pf, JSON.stringify(pj6, null, 2))
r = await call('canvas_export_dataset', { dataset: 'storyboard', dryRun: true })
ok(r.applied.length === 1, 'dryRun 能算出要写什么')
ok(readFileSync(jp, 'utf8') === before6, 'dryRun 没动文件')

console.log('# 7 媒体节点也带 source（无正文 → 失效锚点）')
{
  // 1x1 PNG
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')
  writeFileSync(join(ws, 'f1.png'), png)
  await call('canvas_import_dataset', { dataset: 'storyboard', jsonPath: 'sb.json' })
  let mr = await call('canvas_apply', {
    nodes: [{
      kind: 'image', title: 'E01-01 f1', path: 'f1.png', group: '分镜图',
      source: { dataset: 'storyboard', path: 'episodes[0].segments[0].cuts[0]', fields: ['frame'] },
    }],
  })
  ok(mr.ok === true, '媒体节点带 source 写入成功', JSON.stringify(mr).slice(0, 100))
  let all = (await call('canvas_list_nodes', {})).nodes
  let img = all.find((x) => x.title === 'E01-01 f1')
  ok(img?.params?.source?.path === 'episodes[0].segments[0].cuts[0]', '媒体节点落了 source.path（失效锚点）')

  // 标题变了，仍按 (dataset,path) 原地更新
  mr = await call('canvas_apply', {
    nodes: [{
      kind: 'image', title: 'E01-01 f1（改了标题）', path: 'f1.png', group: '分镜图',
      source: { dataset: 'storyboard', path: 'episodes[0].segments[0].cuts[0]', fields: ['frame'] },
    }],
  })
  all = (await call('canvas_list_nodes', {})).nodes
  ok(all.filter((x) => x.kind === 'image').length === 1, '标题变了仍原地更新，没新建节点')
  ok(mr.nodes[0].action === 'updated', '动作是 updated')
}

console.log(`\n${17 - bad} 通过 / ${bad} 失败`)
process.exit(bad ? 1 : 0)
