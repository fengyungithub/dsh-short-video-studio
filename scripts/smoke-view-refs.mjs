/**
 * 冒烟：视图引用（P1.5）
 *
 * 覆盖 plan §6 的核心契约：
 *   ① 语义参考 → build.inputs 钉到 **图集视图**（node:<gallery>#view:<view>），
 *      场景/道具钉到产物节点；找不到节点才退回文件引用；
 *   ② 失效粒度 = 视图：换同图集的其他视图不影响消费者；
 *   ③ 关键帧的 build.inputs 只引用一张视图（不是整个图集）。
 *
 * 用法：node scripts/smoke-view-refs.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inputsFromReferences, inputSha } from '../lib/build.js'
import { analyzeProject } from '../lib/graph.js'

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

const ws = mkdtempSync(join(tmpdir(), 'smoke-view-'))
mkdirSync(join(ws, 'media'), { recursive: true })
const write = (name, hex) => writeFileSync(join(ws, 'media', name), Buffer.from(hex, 'hex'))
write('front.png', '89504e470d0a1a0aAAAA')
write('face.png', '89504e470d0a1a0aBBBB')
write('scene.png', '89504e470d0a1a0aCCCC')
write('prop.png', '89504e470d0a1a0aDDDD')

const project = {
  nodes: [
    { id: 'g', kind: 'entity', title: '薛宝钗 参考图集', params: { meta: { assetType: 'character-refs', character: '薛宝钗' }, values: { views: [
      { view: 'front-full', file: 'media/front.png', current: 9 },
      { view: 'face-front', file: 'media/face.png', current: 1 },
    ] } } },
    { id: 'si', kind: 'image', title: 'S01 场景图', media: 'media/scene.png', params: {} },
    { id: 'pi', kind: 'image', title: 'P01 道具图', media: 'media/prop.png', params: {} },
    { id: 'sc', kind: 'entity', title: 'S01 场景卡', params: { meta: { assetKind: 'scene', assetId: 'S01' }, values: { image: 'media/scene.png' } } },
    { id: 'c', kind: 'image', title: '关键帧', media: 'media/front.png', params: {} },
  ],
  datasets: {},
  settings: {},
}
const root = ws

console.log('# 1 语义参考 → 视图引用')
{
  const references = {
    characters: [{ id: 'C01', name: '薛宝钗', view: 'front-full', file: 'media/front.png' }],
    scene: { index: 1, id: 'S01', label: 'S01 场景卡', file: 'media/scene.png' },
    props: [{ id: 'P01', label: 'P01 道具图', file: 'media/prop.png' }],
  }
  const inputs = inputsFromReferences(project, root, references)
  eq(inputs.length, 3, '三个输入')
  const byRole = Object.fromEntries(inputs.map((i) => [i.role, i]))
  eq(byRole.identity.ref, 'node:g#view:front-full', '角色钉到图集视图（不是整个图集）')
  ok(/^sha256:/.test(byRole.identity.sha || ''), '视图输入带内容指纹')
  eq(byRole.scene.ref, 'node:si', '场景钉到场景图产物节点')
  eq(byRole.prop.ref, 'node:pi', '道具钉到道具图产物节点')
  ok(inputs.every((i) => i.sha && i.ref.startsWith('node:')), '全部是节点引用 + 指纹', JSON.stringify(inputs))
}

console.log('# 2 找不到节点时退回文件引用（仍带字节指纹）')
{
  const inputs = inputsFromReferences({ nodes: [] }, root, {
    characters: [{ name: '无图集角色', view: 'front-full', file: 'media/front.png' }],
    scene: null, props: [],
  })
  eq(inputs.length, 1, '一个输入')
  eq(inputs[0].ref, 'media/front.png', '退回文件路径')
  ok(/^sha256:/.test(inputs[0].sha || ''), '仍然记录文件指纹')
}

console.log('# 3 失效粒度 = 视图')
{
  const c = project.nodes.find((n) => n.id === 'c')
  c.params.build = {
    v: 1, at: Date.now(), recipeHash: 'r', configRev: 0,
    inputs: inputsFromReferences(project, root, {
      characters: [{ name: '薛宝钗', view: 'front-full', file: 'media/front.png' }],
    }),
  }
  const shaOf = (ref) => inputSha(ref, { project, root })
  ok(analyzeProject(project, { shaOf }).nodes.get('c').status === 'ready', '初始 ready')

  // 换同图集的另一个视图（face-front）→ 关键帧不受影响
  write('face.png', '89504e470d0a1a0aEEEE00')
  ok(analyzeProject(project, { shaOf }).nodes.get('c').status === 'ready', '其他视图变化 → 仍 ready（不过度失效）')

  // 被引用的 front-full 变 → stale
  write('front.png', '89504e470d0a1a0aFFFF00')
  const g = analyzeProject(project, { shaOf })
  ok(g.nodes.get('c').status === 'stale', '被引用视图变化 → stale')
  const reason = (g.nodes.get('c').reasons || [])[0] || {}
  ok(reason.code === 'input-changed' && reason.role === 'identity', '原因是 identity 的 input-changed', JSON.stringify(reason))
  ok(String(reason.upstream || '') === 'g', '上游指向图集节点', String(reason.upstream))
}

console.log('# 4 真实项目快照：关键帧的 refSpec 只引一张视图')
{
  // 真实会话里 keyframe meta.references.characters[0].view = front-full；
  // 这里只校验「同一角色多个视图时 inputs 只取传入的那一张」。
  const inputs = inputsFromReferences(project, root, {
    characters: [
      { name: '薛宝钗', view: 'front-full', file: 'media/front.png' },
      { name: '薛宝钗', view: 'face-front', file: 'media/face.png' },
    ],
  })
  eq(inputs.length, 2, '两个视图各算一个输入（角色自己引两张时才这样）')
  ok(inputs.every((i) => i.ref.includes('#view:')), '都是视图引用')
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
