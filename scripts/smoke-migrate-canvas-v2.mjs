/**
 * 冒烟：migrate-canvas-v2（P1.5 存量迁移）
 *
 * 覆盖：
 *   ① 文件路径 → 图集视图引用（node:<gallery>#view:<view>）
 *   ② 裸节点 id / 资产 id 归一
 *   ③ 已有 build.inputs 的节点跳过
 *   ④ 重复产物：保留 owner（auxiliary），其余标 deprecated（不删）
 *   ⑤ dry-run 不写盘；apply 原子写回
 *
 * 用法：node scripts/smoke-migrate-canvas-v2.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planMigration, writeProject, deriveRoot } from './migrate-canvas-v2.mjs'

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

const ws = mkdtempSync(join(tmpdir(), 'smoke-migrate-'))
mkdirSync(join(ws, 'canvas', 's1'), { recursive: true })
mkdirSync(join(ws, 'media'), { recursive: true })
const w = (name, hex) => writeFileSync(join(ws, 'media', name), Buffer.from(hex, 'hex'))
w('front.png', '89504e470d0a1a0aAAAA')
w('kf.png', '89504e470d0a1a0aBBBB')
w('dup.png', '89504e470d0a1a0aCCCC')
w('done.png', '89504e470d0a1a0aDDDD')
w('art.png', '89504e470d0a1a0aEEEE')
w('owner.png', '89504e470d0a1a0aFFFF')
w('b.png', '89504e470d0a1a0a1111')

const projectPath = join(ws, 'canvas', 's1', 'project.json')
let planStats = null
let planDuplicates = null
const project = {
  schemaVersion: 1,
  settings: { rev: 4 },
  approvals: { assets: { nodeIds: ['owner1'] } },
  nodes: [
    { id: 'g', kind: 'entity', title: '宝钗 参考图集', createdAt: 1, updatedAt: 1, params: { meta: { assetType: 'character-refs', character: '宝钗' }, values: { views: [{ view: 'front-full', file: 'media/front.png', current: 9 }] } } },
    { id: 'x', kind: 'image', title: '图 X', media: 'media/dup.png', createdAt: 2, updatedAt: 2, params: {} },
    { id: 'kf', kind: 'image', title: '关键帧', media: 'media/kf.png', createdAt: 3, updatedAt: 3, params: { builtAt: 10, ref_nodes: ['media/front.png', 'x', 'character:luna'], first_frame_node: 'b', continuity_from: 'a' } },
    { id: 'b', kind: 'image', title: '首帧图', media: 'media/b.png', createdAt: 2.5, updatedAt: 2.5, params: {} },
    { id: 'a', kind: 'image', title: '上一镜', media: 'media/dup.png', createdAt: 2.2, updatedAt: 2.2, params: {} },
    { id: 'dup1', kind: 'image', title: '重复 1', media: 'media/dup.png', createdAt: 4, updatedAt: 4, params: {} },
    { id: 'dup2', kind: 'image', title: '重复 2（owner）', media: 'media/dup.png', createdAt: 5, updatedAt: 5, params: { auxiliary: true } },
    { id: 'done', kind: 'image', title: '已迁移', media: 'media/done.png', createdAt: 6, updatedAt: 6, params: { build: { v: 1, inputs: [{ role: 'ref', ref: 'node:x', sha: 'sha256:abc' }] } } },
    { id: 'art1', kind: 'image', title: '场景图产物', media: 'media/art.png', createdAt: 7, updatedAt: 7, params: {} },
    { id: 'card', kind: 'entity', title: '场景卡', createdAt: 8, updatedAt: 8, params: { fields: [{ key: 'image', type: 'refMedia' }], values: { image: 'media/art.png' } } },
    { id: 'card2', kind: 'entity', title: '坏引用卡', createdAt: 9, updatedAt: 9, params: { fields: [{ key: 'image', type: 'refMedia' }], values: { image: 'media/nope.png' } } },
    { id: 'card3', kind: 'entity', title: '带 owner 的卡', createdAt: 10, updatedAt: 10, params: { mediaRecords: { image: 'owner1' }, values: {} } },
    { id: 'render2', kind: 'image', title: '渲染临时节点', media: 'media/owner.png', createdAt: 11, updatedAt: 11, params: { auxiliary: true, auxKind: 'asset-writeback' } },
    { id: 'owner1', kind: 'image', title: 'owner 记录', media: 'media/owner.png', createdAt: 12, updatedAt: 12, params: { auxiliary: true, auxKind: 'owner-media' } },
  ],
}
writeFileSync(projectPath, JSON.stringify(project, null, 2))

console.log('# 1 deriveRoot')
{
  eq(deriveRoot(projectPath), ws, '从 canvas/<sid>/project.json 推出 workspace root')
}

console.log('# 2 dry-run：归一引用，不写盘')
{
  const before = readFileSync(projectPath, 'utf8')
  const { actions, duplicates, stats } = planMigration(project, ws)
  planStats = stats
  planDuplicates = duplicates
  ok(readFileSync(projectPath, 'utf8') === before, 'planMigration 不写盘')
  const kf = actions.find((a) => a.nodeId === 'kf')
  ok(kf && kf.action === 'migrate', 'kf 被迁移')
  const inputs = project.nodes.find((n) => n.id === 'kf').params.build.inputs
  eq(inputs[0].ref, 'node:g#view:front-full', '文件路径 → 图集视图引用')
  ok(/^sha256:/.test(inputs[0].sha || ''), '视图输入带指纹')
  eq(inputs[1].ref, 'node:x', '裸节点 id → node:<id>')
  eq(inputs[2].ref, 'asset:character:luna', '资产 id 归一为 asset:')
  eq(inputs[2].sha, null, '资产指纹暂不可解析 → null（不假阳性）')
  ok(inputs.some((i) => i.ref === 'node:b' && i.role === 'frame'), '首帧槽写成 frame 输入', JSON.stringify(inputs.map((i) => [i.role, i.ref])))
  ok(inputs.some((i) => i.ref === 'node:a' && i.role === 'continuity'), '续接槽写成 continuity 输入', JSON.stringify(inputs.map((i) => [i.role, i.ref])))
  ok(stats.unresolved >= 1, '统计里记了不可解析数量', JSON.stringify(stats))
  const done = actions.find((a) => a.nodeId === 'done')
  eq(done.action, 'skip', '已有 build.inputs → 跳过')
}

console.log('# 3 重复产物：保留 owner，其余归档（不删）')
{
  const duplicates = planDuplicates
  const g = duplicates.find((d) => String(d.media).endsWith('dup.png'))
  ok(Boolean(g), 'dup.png 被发现为重复组', JSON.stringify(duplicates))
  eq(g.keep, 'x', '保留被引用的产物（x 被 kf 引用）')
  eq(g.archived.map((x) => x.id), ['dup1', 'dup2'], '其余归档')
  eq(planStats.archivedNodes, 3, '归档计数（dup1/dup2/render2）')
  const dup1 = project.nodes.find((n) => n.id === 'dup1')
  eq(dup1.params.deprecated, true, 'deprecated 标记写入内存对象')
  ok(project.nodes.some((n) => n.id === 'dup1'), '节点还在（不硬删）')
}

console.log('# 4 apply：原子写回')
{
  writeProject(projectPath, project)
  const after = JSON.parse(readFileSync(projectPath, 'utf8'))
  const kf = after.nodes.find((n) => n.id === 'kf')
  ok(kf.params.build && kf.params.build.inputs[0].ref === 'node:g#view:front-full', '写回后 build.inputs 在文件里')
  eq(kf.params.build.configRev, 4, 'configRev 取 settings.rev')
  eq(after.nodes.find((n) => n.id === 'dup1').params.deprecated, true, '重复节点已标记')
  eq(after.nodes.find((n) => n.id === 'card').params.values.image, 'art1', 'refMedia 旧路径 → 产物节点 id')
  eq(after.nodes.find((n) => n.id === 'card2').params.values.image, 'media/nope.png', '找不到产物时保留原值')
  eq(planStats.refMediaConverted, 1, 'refMedia 转换计数')
  eq(planStats.refMediaUnresolved, 1, 'refMedia 不可解析计数')
  const ownerGroup = planDuplicates.find((d) => String(d.media).endsWith('owner.png'))
  ok(Boolean(ownerGroup), 'owner.png 被视为重复组', JSON.stringify(planDuplicates))
  eq(ownerGroup.keep, 'owner1', '保留被 mediaRecords/批准账本引用的 owner 记录')
  eq(ownerGroup.archived.map((x) => x.id), ['render2'], '只归档未被引用的渲染节点')
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
