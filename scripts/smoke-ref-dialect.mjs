/**
 * 冒烟：媒体引用方言（REF_DIALECT = 1）
 *
 * 覆盖 docs/plans/storyboard-video-ref-node-plan.md §4 的契约：
 *   ① 节点 / 节点#字段 / 节点#字段[i] / 节点#data.路径 / entityId#字段 / 资产 id / 工作区文件；
 *   ② 裸文件名一律拒绝；越界、缺文件、目录、扩展名不符各有明确原因；
 *   ③ 文件引用能反查 owner（依赖边用）；失败给候选；
 *   ④ 生成入口的错误文案能落到具体 ref；
 *   ⑤ ref_owners 进依赖图（graph.deriveEdges）。
 *
 * 用法：node scripts/smoke-ref-dialect.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'

const {
  parseMediaRef, findOwnerByMedia, candidatesFor, describeRefError, mediaExtKind, parseDataPath, REF_DIALECT,
} = await import('../lib/refs.js')
const { deriveEdges } = await import('../lib/graph.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-ref-dialect-'))
mkdirSync(join(ws, 'canvas', 's1'), { recursive: true })
mkdirSync(join(ws, 'frames', 'E01-01'), { recursive: true })
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')
writeFileSync(join(ws, 'canvas', 's1', 'a.png'), PNG)
writeFileSync(join(ws, 'canvas', 's1', 'f1.png'), PNG)
writeFileSync(join(ws, 'canvas', 's1', 'f2.png'), PNG)
writeFileSync(join(ws, 'canvas', 's1', 'sheet.png'), PNG)
writeFileSync(join(ws, 'canvas', 's1', 'aud.wav'), Buffer.from('RIFF....WAVEfmt ', 'ascii'))
writeFileSync(join(ws, 'frames', 'E01-01', 'f1.png'), PNG)

const project = {
  nodes: [
    { id: 'img1', kind: 'image', title: '主图', media: 'canvas/s1/a.png', params: {} },
    {
      id: 'seg1', kind: 'entity', title: 'E01-01 分镜段',
      params: {
        entityId: 'storyboard:segment:E01-01',
        fields: [
          { key: 'frames', type: 'mediaList' },
          { key: 'image', type: 'media' },
        ],
        values: {
          frames: [{ key: 'cut0', file: 'canvas/s1/f1.png' }, { key: 'cut1', file: 'canvas/s1/f2.png' }],
          image: 'canvas/s1/sheet.png',
        },
        data: { cuts: [{ picture: 'canvas/s1/f1.png', seconds: 2.5 }] },
      },
    },
    {
      id: 'gal1', kind: 'entity', title: '角色参考图集',
      params: {
        meta: { assetType: 'character-refs', character: 'X' },
        fields: [{ key: 'views', type: 'mediaList' }],
        values: { views: [{ view: 'front-full', file: 'canvas/s1/a.png' }] },
      },
    },
    { id: 'txt1', kind: 'text', title: '备注', params: {} },
  ],
}

const P = (ref, opts = {}) => parseMediaRef(project, ref, { root: ws, ...opts })

console.log('# 0 模块常量')
{
  ok(REF_DIALECT === 1, '方言版本 = 1')
  ok(mediaExtKind('a.PNG') === 'image' && mediaExtKind('a.wav') === 'audio' && mediaExtKind('a.mp4') === 'video', '扩展名分类')
  ok(JSON.stringify(parseDataPath('data.cuts[0].picture')) === '["data","cuts",0,"picture"]', 'data 路径解析', JSON.stringify(parseDataPath('data.cuts[0].picture')))
}

console.log('# 1 节点与字段')
{
  ok(P('img1').media === 'canvas/s1/a.png', '节点 id → media')
  ok(P('img1').kind === 'node', 'kind = node')
  ok(P('seg1').media === 'canvas/s1/f1.png', 'entity 取第一个媒体字段', P('seg1').media)
  ok(P('seg1#frames[1]').media === 'canvas/s1/f2.png', '#字段[i] 取列表项')
  ok(P('seg1#frames[1]').fieldPath === 'values.frames[1]', 'fieldPath 精确到下标', P('seg1#frames[1]').fieldPath)
  ok(P('seg1#image').media === 'canvas/s1/sheet.png', '#字段 取 media')
  ok(P('storyboard:segment:E01-01#frames[1]').media === 'canvas/s1/f2.png', 'entityId#字段 也可引用')
  ok(P('seg1#data.cuts.0.picture').media === 'canvas/s1/f1.png', '#data.路径')
  ok(P('seg1#data.cuts[0].picture').media === 'canvas/s1/f1.png', '#data[路径] 方括号写法')
  // 规范形式（build.canonicalRef 写出 build.inputs 的那一种）也必须能解析回来
  ok(P('seg1#field:image').media === 'canvas/s1/sheet.png', '#field: 规范形式')
  ok(P('seg1#field:frames[1]').media === 'canvas/s1/f2.png', '#field:字段[i] 规范形式')
  ok(P('seg1#data:cuts.0.picture').media === 'canvas/s1/f1.png', '#data: 规范形式')
  ok(P('storyboard:segment:E01-01#data:cuts.0.picture').media === 'canvas/s1/f1.png', 'entityId + #data: 规范形式')
  ok(P('gal1#view:front-full').media === 'canvas/s1/a.png', '#view: 规范形式')
  ok(P('gal1#views[0]').media === 'canvas/s1/a.png', '图集 #views[0] 简写')
}

console.log('# 2 失败原因')
{
  const a = P('seg1#missing')
  ok(a.kind === 'invalid' && /没有字段/.test(a.reason), '字段不存在', a.reason)
  const b = P('seg1#frames[9]')
  ok(b.kind === 'invalid' && /没有媒体/.test(b.reason), '列表项为空', b.reason)
  const c = P('txt1')
  ok(c.kind === 'invalid' && /没有可用媒体/.test(c.reason), 'text 节点没有媒体', c.reason)
  const d = P('nope')
  ok(d.kind === 'invalid' && /节点不存在/.test(d.reason), 'id 不存在 → 节点不存在', d.reason)
  const e = P('f1.png')
  ok(e.kind === 'invalid' && /裸文件名不接受/.test(e.reason), '裸文件名一律拒绝', e.reason)
  const f = P('seg1#data.cuts.9.picture')
  ok(f.kind === 'invalid' && /data 里没有/.test(f.reason), 'data 路径不存在', f.reason)
}

console.log('# 3 资产 id')
{
  const a = P('character:luna')
  ok(a.kind === 'asset' && a.assetId === 'character:luna', '角色资产')
  ok(P('char:luna').assetId === 'character:luna', 'char: 归一为 character:')
}

console.log('# 4 文件引用')
{
  ok(P('canvas/s1/f1.png').kind === 'file', '工作区相对路径')
  ok(P('./canvas/s1/f1.png').media === 'canvas/s1/f1.png', './ 前缀归一', P('./canvas/s1/f1.png').media)
  ok(P(join(ws, 'canvas/s1/f1.png')).media === 'canvas/s1/f1.png', '绝对路径归一')
  ok(P('file:frames/E01-01/f1.png').media === 'frames/E01-01/f1.png', 'file: 前缀')
  ok(P('frames\\E01-01\\f1.png').media === 'frames/E01-01/f1.png', '反斜杠归一', P('frames\\E01-01\\f1.png').media)
  const out = P('../outside.png')
  ok(out.kind === 'invalid' && /越界/.test(out.reason), '越界拒绝', out.reason)
  const miss = P('canvas/s1/nope.png')
  ok(miss.kind === 'invalid' && /文件不存在/.test(miss.reason), '缺文件', miss.reason)
  const dir = P('frames/')
  ok(dir.kind === 'invalid' && /不支持目录引用/.test(dir.reason), '目录拒绝', dir.reason)
  const wrongKind = P('canvas/s1/aud.wav', { kind: 'image' })
  ok(wrongKind.kind === 'invalid' && /只接受图片|是音频/.test(wrongKind.reason), '扩展名类别不符', wrongKind.reason)
}

console.log('# 5 反查 owner 与候选')
{
  ok(findOwnerByMedia(project, 'canvas/s1/a.png')?.nodeId === 'img1', '顶层 media 反查')
  const f = findOwnerByMedia(project, 'canvas/s1/f1.png')
  ok(f?.nodeId === 'seg1', 'mediaList 字段反查', JSON.stringify(f))
  const d = findOwnerByMedia(project, 'canvas/s1/f1.png')
  ok(String(d?.fieldPath || '').startsWith('values.frames'), '反查 fieldPath 指到字段', d?.fieldPath)
  const p = P('canvas/s1/f1.png')
  ok(p.ownerNodeId === 'seg1' && p.fieldPath, '文件引用自动带上 owner', JSON.stringify({ o: p.ownerNodeId, f: p.fieldPath }))
  ok(candidatesFor(project, 'canvas/s1/f1.png').length > 0, '失败候选按 basename 命中')
  ok(/候选/.test(describeRefError({ ref: 'x', reason: 'r', candidates: ['节点「A」'] })), 'describeRefError 拼候选')
}

console.log('# 6 依赖图：ref_owners 建边')
{
  const nodes = [
    { id: 'seg1', kind: 'entity', params: {} },
    { id: 'clip1', kind: 'video', params: { ref_owners: ['seg1'], ref_nodes: [] } },
  ]
  const edges = deriveEdges(nodes)
  ok(edges.some((e) => e.from === 'seg1' && e.to === 'clip1'), 'ref_owners → 上游边', JSON.stringify(edges))
}

console.log('# 7 生成入口的错误文案')
{
  const { apply } = await import('../lib/index.js')
  const tools = []
  apply({
    webServer: { register: () => () => {} },
    tools: { register: (t) => { tools.push(t); return () => {} } },
    systemPrompt: { section: () => () => {} },
    workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: ['s1'] }), list: () => [{ id: 'w', path: ws, sessionIds: ['s1'] }] },
    on: () => () => {},
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  })
  const T = Object.fromEntries(tools.map((t) => [t.name, t]))
  const exec = { agent: { id: 's1', session: { id: 's1', meta: { cwd: ws } } } }
  const call = (n, a) => T[n].execute({ sessionId: 's1', workspaceId: 'w', ...a }, exec)
  const gen = (ref) => call('comfy_generate_video', {
    type: 'r2v', tier: 'fast', prompt: 'test', ref_nodes: [ref], length: 124, title: 'R01 测试',
  })
  const a = await gen('f1.png')
  ok(a.ok === false && /裸文件名不接受/.test(String(a.error)), '工具层：裸文件名拒绝', String(a.error).slice(0, 160))
  const b = await gen('canvas/s1/nope.png')
  ok(b.ok === false && /文件不存在/.test(String(b.error)), '工具层：缺文件', String(b.error).slice(0, 160))
  const c = await gen('../outside.png')
  ok(c.ok === false && /越界/.test(String(c.error)), '工具层：越界', String(c.error).slice(0, 160))
  ok(/可接受：/.test(String(b.error)), '错误里列出可接受的引用形态', String(b.error).slice(0, 120))
  const d = await call('comfy_generate_video', {
    type: 'r2v', tier: 'fast', prompt: 'test', continuity_from: 'canvas/s1/f1.png', length: 124, title: 'R02 续接',
  })
  ok(d.ok === false && /continuity_from/.test(String(d.error)) && /只接受画布视频节点|节点不存在/.test(String(d.error)), '续接不接受文件路径', String(d.error).slice(0, 160))
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
