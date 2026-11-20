/**
 * scripts/smoke-canvas-media.mjs — canvas_add_media（本地媒体 → 画布节点）
 *
 * 覆盖：
 *  - 图片 / 视频导入：拷贝进 canvas/<sid>/、建同 kind 节点、params 合并
 *  - copy=false：文件已在 canvas/<sid>/ 下时直接引用
 *  - 复用 nodeId：替换媒体并按类型失效对应批准（blockout / clips / assets）
 *  - 拒绝：工作区外路径、kind 与扩展名不一致、不支持的扩展名
 *
 * 用法：node scripts/smoke-canvas-media.mjs
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, _internals } from '../lib/index.js'

const { makeTools } = _internals
const passed = { n: 0 }
function ok(cond, name, detail = '') {
  assert.ok(cond, name + (detail ? `：${detail}` : ''))
  passed.n++
  console.log('  ok -', name)
}

const root = mkdtempSync(join(tmpdir(), 'svs-canvas-media-'))
const sid = 'sid-media'
const canvasDir = join(root, 'canvas', sid)
mkdirSync(canvasDir, { recursive: true })
mkdirSync(join(root, 'previs'), { recursive: true })

function writeProject(nodes = [], approvals = {}) {
  const project = { schemaVersion: 1, sessionId: sid, settings: { flow: 'story', configured: true }, approvals, nodes }
  writeFileSync(join(canvasDir, 'project.json'), JSON.stringify(project, null, 2))
}
const readProject = () => JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8'))

const mockCtx = new Proxy({
  webServer: { register: () => () => {} },
  tools: { register: () => () => {}, get: () => undefined, execute: async () => ({}) },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: {
    get: (id) => (id === 'ws-media' ? { id: 'ws-media', path: root, sessionIds: [sid] } : undefined),
    list: () => [{ id: 'ws-media', path: root, sessionIds: [sid] }],
  },
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
}, { get(t, p) { return p in t ? t[p] : () => () => {} } })
apply(mockCtx)

const tool = makeTools().find((t) => t.name === 'canvas_add_media')
ok(!!tool, '工具已注册')
const agent = { id: sid, session: { id: sid, meta: { cwd: root } } }
const run = (args) => tool.execute({ sessionId: sid, ...args }, { agent })

// 造两个本地文件（内容不校验，只看扩展名 / 大小 / 路径）
writeFileSync(join(root, 'previs', 'plate.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
writeFileSync(join(canvasDir, 'blockout-S01.mp4'), Buffer.from('00000018667479706d703432', 'hex'))

writeProject([], {})

console.log('# 图片导入')
let r = await run({ path: 'previs/plate.png', title: '代表帧', group: '预演', params: { role: 'scene_plate', cameraNodeId: 'cam-staging' } })
ok(r.ok, '导入成功', r.error)
ok(r.kind === 'image', 'kind=image')
ok(r.media.startsWith(`canvas/${sid}/`), 'media 在 canvas/<sid>/ 下', r.media)
ok(existsSync(join(root, r.media)), '文件已拷贝')
let p = readProject()
const img = p.nodes.find((n) => n.id === r.nodeId)
ok(!!img && img.kind === 'image' && img.title === '代表帧' && img.group === '预演', '节点字段正确')
ok(img.params.role === 'scene_plate' && img.params.cameraNodeId === 'cam-staging' && img.params.source === 'local-file', 'params 合并正确')

console.log('# copy=false（文件已在 canvas 目录）')
r = await run({ path: `canvas/${sid}/blockout-S01.mp4`, copy: false, title: '白模 S01', params: { blockout: true, shotId: 'S01', documentSha256: 'abc', sceneSeq: 3 } })
ok(r.ok, '登记成功', r.error)
ok(r.kind === 'video' && r.media === `canvas/${sid}/blockout-S01.mp4`, '直接引用原文件', r.media)
const before = readdirSync(canvasDir).length
p = readProject()
const vid = p.nodes.find((n) => n.id === r.nodeId)
ok(vid.params.blockout === true && vid.params.shotId === 'S01' && vid.params.documentSha256 === 'abc', '白模 params 落节点')
ok(readdirSync(canvasDir).length === before, 'copy=false 不新增文件')

console.log('# 复用 nodeId 替换媒体 → 批准失效')
p.approvals = { blockout: { nodeIds: [vid.id], at: 1 }, clips: { nodeIds: [] }, assets: { nodeIds: [] } }
writeFileSync(join(canvasDir, 'project.json'), JSON.stringify(p, null, 2))
r = await run({ nodeId: vid.id, path: `canvas/${sid}/blockout-S01.mp4`, copy: false, params: { blockout: true, shotId: 'S01', documentSha256: 'def' } })
ok(r.ok, '替换成功', r.error)
p = readProject()
ok(p.approvals.blockout === undefined, 'blockout 批准被失效')
ok(p.nodes.filter((n) => n.kind === 'video' && n.params?.blockout).length === 1, '仍是同一个节点（未新增）')

console.log('# 拒绝非法输入')
const outsideDir = mkdtempSync(join(tmpdir(), 'svs-canvas-media-outside-'))
writeFileSync(join(outsideDir, 'outside.png'), Buffer.from('89504e47', 'hex'))
r = await run({ path: join(outsideDir, 'outside.png') })
ok(!r.ok && /工作区/.test(r.error), '工作区外路径 → 拒绝', r.error)
r = await run({ path: '../outside.png' })
ok(!r.ok, '不存在的相对越界路径 → 拒绝', r.error)
r = await run({ path: 'previs/plate.png', kind: 'video' })
ok(!r.ok && /不一致/.test(r.error), 'kind 与扩展名不一致 → 拒绝', r.error)
writeFileSync(join(root, 'previs', 'note.txt'), 'x')
r = await run({ path: 'previs/note.txt' })
ok(!r.ok && /不支持的媒体扩展名/.test(r.error), '不支持扩展名 → 拒绝', r.error)
r = await run({ nodeId: vid.id, path: 'previs/plate.png' })
ok(!r.ok && /不能改 kind/.test(r.error), '复用 nodeId 改 kind → 拒绝', r.error)

console.log(`\n${passed.n} checks passed`)
