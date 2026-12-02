/**
 * 冒烟：引用方言 → 真生成链路（假 ComfyUI）
 *
 * 验证 D1（文件引用）/ D8（recipe）/ D9（versions + 重渲合并）/ D7（不建提示词节点）
 * 真的能在工具层跑通，而不只是纯函数：
 *   ① 文件引用上传到 ComfyUI（trace 里能看到 upload）；
 *   ② 节点参数记 ref_files / ref_owners / ref_dialect / recipe；
 *   ③ 同 nodeId 重渲：旧片进 versions[]，meta/shotId 不被冲掉，不新建提示词文本节点；
 *   ④ 重渲免 prompt 时读节点自己的 prompt（不是文本节点）。
 *
 * 用法：node scripts/smoke-ref-integration.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
process.env.DSH_SVS_CONFIG = '/nonexistent/svs-smoke-config.json'

const { startMockComfy } = await import('./lib/mock-comfy-core.mjs')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const out = mkdtempSync(join(tmpdir(), 'smoke-ref-int-out-'))
const ws = mkdtempSync(join(tmpdir(), 'smoke-ref-int-ws-'))
const mock = await startMockComfy({ out, quiet: true })
process.env.DSH_SVS_COMFY_URL = mock.url
// ffmpeg 探测会去解占位 mp4，这里关掉（与 skill dryrun 同一开关）
process.env.DSH_SVS_DRYRUN = '1'

const { apply, _internals } = await import('../lib/index.js')

mkdirSync(join(ws, 'canvas', 's1'), { recursive: true })
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')
writeFileSync(join(ws, 'canvas', 's1', 'f1.png'), PNG)
writeFileSync(join(ws, 'canvas', 's1', 'f2.png'), PNG)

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
const project = async () => (await call('canvas_get_state', {})).project || null

// 先放一个画布图片节点（作为「节点引用」的 owner），并让 f2.png 属于它
await call('canvas_put', {
  nodes: [{ kind: 'image', title: '参考图 A', group: 'refs', path: 'canvas/s1/f2.png' }],
})
const imgNode = (await call('canvas_list_nodes', {})).nodes.find((n) => n.title === '参考图 A')

const gen = (extra) => call('comfy_generate_video', {
  type: 'r2v', tier: 'fast', prompt: 'INTEGRATION_PROMPT', length: 124,
  title: 'R01 集成片段', group: '⑦ 视频', shot_id: 'R01',
  ref_nodes: ['canvas/s1/f1.png', imgNode.id],
  ...extra,
})

console.log('# 1 文件引用 + 节点引用 → 真上传')
const first = await gen({})
ok(first.ok, '生成成功', first.error)
ok(mock.trace.some((l) => l.kind === 'upload'), 'ComfyUI 收到 upload', JSON.stringify(mock.stats))
{
  const n = (await call('canvas_list_nodes', {})).nodes.find((x) => x.id === first.nodeId)
  ok(Array.isArray(n.params.ref_files) && n.params.ref_files[0] === 'canvas/s1/f1.png', 'ref_files 记录文件引用', JSON.stringify(n.params.ref_files))
  ok(Array.isArray(n.params.ref_owners) && n.params.ref_owners.includes(imgNode.id), 'ref_owners 记录 owner 节点', JSON.stringify(n.params.ref_owners))
  ok(n.params.ref_dialect === 1, 'ref_dialect = 1')
  ok(n.params.recipe && n.params.recipe.capability === 'video.reference2video', 'recipe.capability', JSON.stringify(n.params.recipe))
  ok(n.params.recipe && n.params.recipe.type === 'r2v', 'recipe.type = r2v')
  ok(n.params.recipe && Array.isArray(n.params.recipe.ref_nodes) && n.params.recipe.ref_nodes.length === 2, 'recipe 记原始 refs')
  ok(n.params.recipe && n.params.recipe.shot_id === 'R01', 'recipe.shot_id')
  ok(Array.isArray(n.params.versions) && n.params.versions.length === 1, 'versions 有一条当前 take', JSON.stringify(n.params.versions))
  ok(n.params.currentVersion === 1, 'currentVersion = 1')
  ok(!n.params.prompt_node, '没有 prompt_node（不建提示词节点）')
  ok(n.params.meta === undefined, '首个 take 没有 meta（还没人写）')
}

console.log('# 2 同 nodeId 重渲：版本 + 合并 + 读回节点自己的提示词')
const nodeId = first.nodeId
// 先手动补 meta / dependsOn（模拟 skill 写的归属信息）——重渲后必须还在
await call('canvas_put', {
  nodes: [{
    kind: 'video', title: 'R01 集成片段', group: '⑦ 视频', nodeId,
    meta: { role: 'video-clip', segmentKey: 'storyboard:episodes[0].segments[0]', planId: 'R01-1' },
    depends_on: [imgNode.id],
  }],
})
const second = await call('comfy_generate_video', {
  type: 'r2v', tier: 'fast', nodeId, title: 'R01 集成片段', group: '⑦ 视频', length: 124,
  // 不传 prompt / refs：应从节点自己的 params.prompt 读回，refs 沿用 recipe？—— 不传即不沿用，
  // 这里只验证 prompt 读回与版本/合并
})
ok(second.ok, '重渲成功', second.error)
{
  const n = (await call('canvas_list_nodes', {})).nodes.find((x) => x.id === nodeId)
  ok(n.params.prompt === 'INTEGRATION_PROMPT', '免 prompt 重渲读回节点自己的提示词', String(n.params.prompt))
  ok(n.params.versions.length === 2, 'versions 累积为 2', JSON.stringify(n.params.versions?.map((v) => v.v)))
  ok(n.params.currentVersion === 2, 'currentVersion = 2')
  ok(n.params.versions[0].media && n.params.versions[0].media !== n.params.versions[1].media, '旧片进 versions[0]')
  ok(n.params.versions[1].recipe && n.params.versions[1].recipe.type === 'r2v', 'versions 带 recipe 快照')
  ok(n.params.meta && n.params.meta.planId === 'R01-1', 'meta 在重渲后保留', JSON.stringify(n.params.meta))
  ok(JSON.stringify(n.params.dependsOn) === JSON.stringify([imgNode.id]), 'dependsOn 在重渲后保留', JSON.stringify(n.params.dependsOn))
  ok(n.params.shotId === 'R01', 'shotId 保留', String(n.params.shotId))
  ok(!n.params.prompt_node, '重渲也不建提示词节点')
}
{
  const list = (await call('canvas_list_nodes', {})).nodes
  ok(!list.some((x) => x.params?.promptBank), '画布上没有提示词文本节点', JSON.stringify(list.filter((x) => x.params?.promptBank).map((x) => x.title)))
}

console.log('# 3 段卡帧 #frames[0] 直接当参考（不用建 image 节点）')
{
  await call('canvas_put', {
    nodes: [{
      kind: 'entity', title: 'E01-01 分镜段', group: '⑥ 分镜',
      fields: [
        { key: 'frames', type: 'mediaList', editable: false },
        { key: 'cuts', type: 'list', editable: false },
      ],
      values: {
        frames: [
          { key: 'cut0', label: 'f1 分镜图', file: 'canvas/s1/f1.png' },
          { key: 'cut1', label: 'f2 分镜图', file: 'canvas/s1/f2.png' },
        ],
        cuts: [],
      },
      data: { id: 'E01-01', cuts: [{ index: 0, picture: 'canvas/s1/f1.png' }] },
    }],
  })
  const seg = (await call('canvas_list_nodes', {})).nodes.find((n) => n.title === 'E01-01 分镜段')
  ok(Boolean(seg), '段卡已建')
  const r = await call('comfy_generate_video', {
    type: 'r2v', tier: 'fast', prompt: 'SEG_PROMPT', length: 124, title: 'R03 段卡帧', shot_id: 'R03',
    ref_nodes: [`${seg.id}#frames[0]`],
  })
  ok(r.ok, '用段卡帧生成成功', r.error)
  const n = (await call('canvas_list_nodes', {})).nodes.find((x) => x.id === r.nodeId)
  ok(n.params.recipe.ref_nodes[0] === `${seg.id}#frames[0]`, 'recipe 原样记 #frames 写法', JSON.stringify(n.params.recipe.ref_nodes))
  ok(Array.isArray(n.params.ref_owners) && n.params.ref_owners.includes(seg.id), 'ref_owners 指回段卡', JSON.stringify(n.params.ref_owners))
}

await mock.close()
console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
