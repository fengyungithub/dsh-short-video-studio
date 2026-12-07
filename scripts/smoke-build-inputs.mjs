/**
 * 冒烟：build.inputs（P1）
 *
 * 覆盖 docs/plans/canvas-v2-architecture-plan.md §5：
 *   ① 引用语法与规范化（node / #field / #view / dataset / file / 裸 id）
 *   ② 内容指纹（字段 v2 哈希、媒体文件字节 sha、缓存）
 *   ③ recipe → inputs（含解析不到的输入保留 sha:null，不制造假阳性）
 *   ④ 失效 v2：输入变 → stale；改回原值 → ready；无 sha 的输入跳过
 *   ⑤ 图：有 build.inputs 时边来自它（kind=build），不再走 9 个 recipe 键反推
 *
 * 用法：node scripts/smoke-build-inputs.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalRef, parseRef, inputSha, inputsFromRecipe, recipeHashOf, buildRecordFor,
} from '../lib/build.js'
import { hashValueV2 } from '../lib/dataset.js'
import { analyzeProject, deriveEdges } from '../lib/graph.js'

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

const ws = mkdtempSync(join(tmpdir(), 'smoke-build-'))
mkdirSync(join(ws, 'media'), { recursive: true })
writeFileSync(join(ws, 'media', 'a.png'), Buffer.from('89504e470d0a1a0aAAAA', 'hex'))
writeFileSync(join(ws, 'media', 'c.mp4'), Buffer.from('00000018667479706d703432', 'hex'))
writeFileSync(join(ws, 'ds.json'), JSON.stringify({ episodes: [{ hook: '钩子', prompt: '场景提示词' }] }, null, 2))

const project = {
  nodes: [
    { id: 'g', kind: 'entity', title: '图集', params: { values: { views: [{ view: 'front-full', file: 'media/a.png', current: 1 }] } } },
    { id: 's', kind: 'entity', title: '设定', params: { values: { face: '旧脸' } } },
    { id: 'c', kind: 'video', title: '片段', media: 'media/c.mp4', params: { ...{} } },
  ],
  datasets: { outline: { jsonPath: 'ds.json', rev: 1 } },
  settings: { rev: 3 },
}
const ctx = { project, root: ws }

console.log('# 1 引用语法与规范化')
{
  eq(parseRef('node:g').type, 'node', 'node:<id> 解析为节点')
  eq(parseRef('node:g#view:front-full').view, 'front-full', '#view 解析')
  eq(parseRef('node:s#field:face').field, 'face', '#field 解析')
  eq(parseRef('dataset:outline#episodes[0].hook').name, 'outline', 'dataset 引用')
  eq(parseRef('character:luna').type, 'asset', '资产 id 识别')
  eq(parseRef('media/a.png').type, 'file', '文件路径识别')
  eq(parseRef('kf-E01-01-0').type, 'node', '裸 id 当节点（老 recipe 兼容）')
  eq(canonicalRef('node:g#view:front-full'), 'node:g#view:front-full', '规范引用不变')
  eq(canonicalRef('character:luna'), 'asset:character:luna', '资产引用规范化')
}

console.log('# 2 内容指纹')
{
  const view = inputSha('node:g#view:front-full', ctx)
  ok(view.ok && /^sha256:/.test(view.sha), '视图 → 媒体文件 sha', JSON.stringify(view))
  const field = inputSha('node:s#field:face', ctx)
  ok(field.ok && field.sha === hashValueV2('旧脸'), '字段 → hashValueV2')
  const ds = inputSha('dataset:outline#episodes[0].hook', ctx)
  ok(ds.ok && ds.sha === hashValueV2('钩子'), 'dataset 字段 → 哈希')
  const file = inputSha('media/a.png', ctx)
  ok(file.ok && file.sha === view.sha, '文件路径与视图指向同一内容 → 同一指纹')
  const missing = inputSha('node:nope', ctx)
  ok(!missing.ok && /不存在/.test(missing.reason || ''), '不存在的节点 → ok:false')

  // 换内容 → 指纹变
  writeFileSync(join(ws, 'media', 'a.png'), Buffer.from('89504e470d0a1a0aBBBB', 'hex'))
  const view2 = inputSha('node:g#view:front-full', ctx)
  ok(view2.ok && view2.sha !== view.sha, '文件内容变 → 指纹变（不靠 mtime 猜）')
  writeFileSync(join(ws, 'media', 'a.png'), Buffer.from('89504e470d0a1a0aAAAA', 'hex'))
}

console.log('# 2b 引用简写：#views[0] / #data.<path> / entityId')
{
  eq(parseRef('node:g#views[0]').field, 'views[0]', '#views[0] 不再被吃成 view:s[0]')
  ok(!parseRef('node:g#views[0]').view, '没有伪造 view')
  eq(parseRef('g#views[0]').id, 'g', '裸 id + 字段简写')
  eq(parseRef('g#views[0]').field, 'views[0]', '裸 id 简写解析')
  eq(parseRef('node:g#data.cuts.0.picture').data, 'cuts.0.picture', '#data.<path>')
  eq(parseRef('g#data.cuts.0.picture').data, 'cuts.0.picture', '裸 id + #data')
  eq(canonicalRef('g#views[0]'), 'node:g#field:views[0]', '简写规范化为 #field:')
  eq(canonicalRef('node:g#data.cuts.0.picture'), 'node:g#data:cuts.0.picture', 'data 引用规范化后不丢路径')
  eq(parseRef('frames/a.png').type, 'file', '文件路径仍是文件（不被 # 规则误吞）')

  const view = inputSha('node:g#view:front-full', ctx)
  const shorthand = inputSha('g#views[0]', ctx)
  ok(shorthand.ok && shorthand.sha === view.sha, '#views[0] 与 #view:front-full 同指纹（按文件字节）',
    JSON.stringify({ shorthand, view }))

  const inputs = inputsFromRecipe({ ref_nodes: ['g#views[0]'] }, ctx)
  eq(inputs.length, 1, 'recipe 接受简写')
  ok(inputs[0].sha && !inputs[0].unresolved, 'recipe 里不再记录 unresolved', JSON.stringify(inputs[0]))
  eq(inputs[0].ref, 'node:g#field:views[0]', '写进 build.inputs 的是规范形式')

  // entityId 头 + #data.<path>：引用方言允许，指纹与边都要认
  const g = project.nodes.find((n) => n.id === 'g')
  g.params.entityId = 'storyboard:segment:E01-01'
  g.params.data = { id: 'E01-01', cuts: [{ picture: 'media/a.png' }] }
  const viaEntity = inputSha('storyboard:segment:E01-01#data.cuts.0.picture', ctx)
  ok(viaEntity.ok && viaEntity.sha === view.sha, 'entityId 头 + #data 能解析到同一媒体', JSON.stringify(viaEntity))
  eq(viaEntity.nodeId, 'g', 'nodeId 折回真实节点 id')

  const edges = deriveEdges([
    g,
    {
      id: 'x', kind: 'image', title: 'x', media: 'media/a.png',
      params: { build: { v: 1, inputs: [{ role: 'ref', ref: 'node:storyboard:segment:E01-01#data:cuts.0.picture', sha: 'sha256:x' }] } },
    },
  ])
  ok(edges.some((e) => e.from === 'g' && e.to === 'x' && e.kind === 'build'), 'entityId 引用也派生出边', JSON.stringify(edges))
}

console.log('# 3 recipe → inputs')
{
  const recipe = { capability: 'image.image2image', ref_nodes: ['node:g', 'node:s'], first_frame_node: 'node:c' }
  const inputs = inputsFromRecipe(recipe, ctx)
  eq(inputs.length, 3, '两个 ref + 一个首帧')
  ok(inputs.every((i) => i.sha && i.ref.startsWith('node:')), '全部带规范 ref 与 sha', JSON.stringify(inputs))
  eq(inputs.map((i) => i.role), ['ref', 'ref', 'first_frame'], 'role 按槽位')
  const unresolved = inputsFromRecipe({ ref_nodes: ['asset:character:nope'] }, ctx)
  eq(unresolved.length, 1, '解析不到的输入仍保留（边成立）')
  eq(unresolved[0].sha, null, '但 sha=null（不参与失效，不假阳性）')
}

console.log('# 4 配方指纹')
{
  const n = { params: { prompt: 'A', width: 1024, seed: 1 } }
  const h1 = recipeHashOf({ capability: 'image.text2image' }, n)
  const h2 = recipeHashOf({ capability: 'image.text2image' }, n)
  const h3 = recipeHashOf({ capability: 'image.text2image' }, { params: { prompt: 'B', width: 1024, seed: 1 } })
  ok(h1 === h2, '同配方同哈希')
  ok(h1 !== h3, '提示词变 → 配方哈希变')
}

console.log('# 5 失效 v2：输入变 → stale，改回 → ready')
{
  const inputs = inputsFromRecipe({ ref_nodes: ['node:g#view:front-full', 'node:s#field:face'] }, ctx)
  project.nodes.find((n) => n.id === 'c').params.build = {
    v: 1, at: Date.now(), recipeHash: 'r', configRev: 3, inputs,
    output: { sha: inputSha('media/c.mp4', ctx).sha, media: 'media/c.mp4' },
  }
  const shaOf = (ref) => inputSha(ref, ctx)
  let g = analyzeProject(project, { shaOf })
  ok(g.nodes.get('c').status === 'ready', '初始 ready', JSON.stringify(g.nodes.get('c').reasons))

  project.nodes.find((n) => n.id === 's').params.values.face = '新脸'
  g = analyzeProject(project, { shaOf })
  const reasons = g.nodes.get('c').reasons
  ok(g.nodes.get('c').status === 'stale', '上游字段变 → stale')
  ok(reasons.some((r) => r.code === 'input-changed' && r.upstream === 's'), '原因是 input-changed，且指向上游 s', JSON.stringify(reasons))

  project.nodes.find((n) => n.id === 's').params.values.face = '旧脸'
  g = analyzeProject(project, { shaOf })
  ok(g.nodes.get('c').status === 'ready', '改回原值 → 自动恢复 ready（哈希可逆）')

  // 无 shaOf 时不做 v2 判定（纯函数场景不误报）
  g = analyzeProject(project)
  ok(g.nodes.get('c').status === 'ready', '无 resolver → 不误报')
}

console.log('# 6 图：边来自 build.inputs')
{
  const c = project.nodes.find((n) => n.id === 'c')
  c.params.build.inputs = inputsFromRecipe({ ref_nodes: ['node:g', 'node:s'] }, ctx)
  const edges = deriveEdges(project.nodes)
  const toC = edges.filter((e) => e.to === 'c')
  eq(toC.length, 2, '两条边指向片段')
  ok(toC.every((e) => e.kind === 'build'), 'kind=build（不再从 recipe 键反推）', JSON.stringify(toC))
  eq(toC.map((e) => e.from).sort(), ['g', 's'], '上游是 g 与 s')
}

console.log('# 6b 有 build 时仍保留 dependsOn/sources 边；空 build 回退 legacy 失效')
{
  const n = [
    { id: 'seg', kind: 'entity', title: 'seg', params: {} },
    { id: 'src', kind: 'image', title: 'src', media: 'media/a.png', updatedAt: 500, params: {} },
    { id: 'clip', kind: 'video', title: 'clip', media: 'media/c.mp4', params: {
      dependsOn: ['seg'], sources: ['src'],
      build: { v: 1, inputs: [{ role: 'ref', ref: 'node:g', sha: 'sha256:x' }], configRev: 0 },
    } },
    { id: 'g', kind: 'image', title: 'g', media: 'media/a.png', updatedAt: 1, params: {} },
  ]
  const edges = deriveEdges(n)
  ok(edges.some((e) => e.from === 'seg' && e.to === 'clip' && e.kind === 'declared'), 'build 存在时 dependsOn 边仍在', JSON.stringify(edges))
  ok(edges.some((e) => e.from === 'src' && e.to === 'clip' && e.kind === 'concat'), 'build 存在时 sources 边仍在')

  // 空 build 不应关掉 upstream-replaced（拼接节点 build.inputs 为空）
  const p2 = { nodes: [
    { id: 'a', kind: 'image', title: 'a', media: 'media/a.png', updatedAt: 500, params: {} },
    { id: 'b', kind: 'video', title: 'b', media: 'media/c.mp4', params: { sources: ['a'], builtAt: 100, build: { v: 1, inputs: [], configRev: 0 } } },
  ] }
  const g2 = analyzeProject(p2, { shaOf: (ref) => inputSha(ref, { project: p2, root: ws }) })
  ok(g2.nodes.get('b').status === 'stale', '空 build 回退 legacy：上游换了仍判 stale', JSON.stringify(g2.nodes.get('b')))
}

console.log('# 7 buildRecordFor 记录输出与配置版本')
{
  const c = project.nodes.find((n) => n.id === 'c')
  c.params.prompt = '一段提示词'
  c.params.seed = 7
  const rec = buildRecordFor(c, { capability: 'video.reference2video', ref_nodes: ['node:g'] }, ctx, 12345)
  ok(rec.v === 1 && rec.at === 12345, 'v=1 / at 用传入时间')
  ok(rec.output?.sha && rec.output?.media === 'media/c.mp4', 'output 记录媒体指纹与路径')
  eq(rec.configRev, 3, 'configRev 取项目 settings.rev')
  ok(rec.inputs.length === 1 && rec.inputs[0].ref === 'node:g', 'inputs 来自 recipe')
}

console.log('# 8 strictBuild：没有构建记录的媒体 → unknown')
{
  const p2 = { nodes: [{ id: 'x', kind: 'image', title: 'x', media: 'media/a.png', params: {} }], settings: {} }
  const g = analyzeProject(p2, { strictBuild: true })
  ok(g.nodes.get('x').status === 'unknown', '无 build / builtAt → unknown（不再假健康）', JSON.stringify(g.nodes.get('x')))
  ok(g.counts.unknown === 1, 'counts.unknown 计数')
  p2.nodes[0].params.builtAt = Date.now()
  ok(analyzeProject(p2, { strictBuild: true }).nodes.get('x').status === 'ready', '有 legacy builtAt → ready')
  ok(analyzeProject(p2).nodes.get('x').status === 'ready', 'strictBuild 关闭 → 旧行为')
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
