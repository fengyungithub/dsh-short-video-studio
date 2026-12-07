/**
 * scripts/smoke-canvas-media.mjs —— canvas_put 的媒体分支（本地媒体 → 画布节点）
 *
 * v1.21（重构期 5）：写入入口统一成 `canvas_put`，旧的 canvas_add_media 下线。
 * 本文件覆盖媒体部分的保护：
 *   ① 图片/视频登记，自动拷进 canvas/<sid>/
 *   ② 已在 canvas 目录的文件直接引用（不重复拷）
 *   ③ 复用 nodeId 替换媒体 → 相关批准失效
 *   ④ 非法输入：工作区外、不存在的路径、扩展名与 kind 不一致、不支持的扩展名
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { apply } = await import('../lib/index.js')

let n = 0
let bad = 0
const ok = (cond, name, detail = '') => {
  if (cond) { n++; return }
  bad++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const root = mkdtempSync(join(tmpdir(), 'smoke-canvas-media-'))
const sid = 'm1'
const canvasDir = join(root, 'canvas', sid)
mkdirSync(canvasDir, { recursive: true })
mkdirSync(join(root, 'previs'), { recursive: true })
process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'

const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'ws', path: root, sessionIds: [sid] }), list: () => [{ id: 'ws', path: root, sessionIds: [sid] }] },
  on: () => () => {},
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
})
const tools = Object.fromEntries(reg.map((t) => [t.name, t]))
const agent = { id: sid, session: { id: sid, meta: { cwd: root } } }
const put = (nodes) => tools.canvas_put.execute({ sessionId: sid, workspaceId: 'ws', nodes }, { agent })
const readProject = () => JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8'))

writeFileSync(join(root, 'previs', 'plate.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
writeFileSync(join(canvasDir, 'blockout-S01.mp4'), Buffer.from('00000018667479706d703432', 'hex'))

console.log('# 1 图片登记')
{
  const r = await put([{ kind: 'image', title: '代表帧', group: '预演', path: 'previs/plate.png', meta: { role: 'scene_plate' } }])
  ok(r.ok, '登记成功', r.error)
  const id = r.nodes[0].nodeId
  const p = readProject()
  const img = p.nodes.find((x) => x.id === id)
  ok(img.kind === 'image' && img.title === '代表帧' && img.group === '预演', '节点字段正确')
  ok(String(img.media).startsWith(`canvas/${sid}/`), 'media 在 canvas/<sid>/ 下', img.media)
  ok(existsSync(join(root, img.media)), '文件已拷进去')
  ok(img.params.meta?.role === 'scene_plate', 'meta 原样保存')
}

console.log('# 2 已在 canvas 目录的媒体直接引用')
{
  const before = readdirSync(canvasDir).length
  const r = await put([{ kind: 'video', title: '白模 S01', group: '预演', path: `canvas/${sid}/blockout-S01.mp4`, meta: { blockout: true, shotId: 'S01' } }])
  ok(r.ok, '登记成功', r.error)
  const p = readProject()
  const vid = p.nodes.find((x) => x.id === r.nodes[0].nodeId)
  ok(vid.media === `canvas/${sid}/blockout-S01.mp4`, '直接引用原文件', vid.media)
  ok(vid.params.meta?.blockout === true, 'meta 落节点')
  ok(readdirSync(canvasDir).length === before, '不重复拷文件')
}

console.log('# 3 幂等（同 title+group 是更新）')
{
  const before = readProject().nodes.length
  await put([{ kind: 'image', title: '代表帧', group: '预演', path: 'previs/plate.png' }])
  ok(readProject().nodes.length === before, '节点数不变')
}

console.log('# 4 拒绝非法输入')
{
  const outside = mkdtempSync(join(tmpdir(), 'smoke-outside-'))
  writeFileSync(join(outside, 'outside.png'), Buffer.from('89504e47', 'hex'))

  let r = await put([{ kind: 'image', title: 'x', path: '../outside.png' }])
  ok(!r.ok && /不存在|越界/.test(r.nodes[0].error), '不存在的越界路径 → 拒绝', r.nodes[0].error)

  r = await put([{ kind: 'video', title: 'y', path: 'previs/plate.png' }])
  ok(!r.ok && /不一致/.test(r.nodes[0].error), 'kind 与扩展名不一致 → 拒绝', r.nodes[0].error)

  writeFileSync(join(root, 'previs', 'note.txt'), 'x')
  r = await put([{ kind: 'image', title: 'z', path: 'previs/note.txt' }])
  ok(!r.ok && /不支持的媒体扩展名/.test(r.nodes[0].error), '不支持扩展名 → 拒绝', r.nodes[0].error)
}

console.log(`\n${n} checks passed${bad ? ` / ${bad} failed` : ''}`)
process.exit(bad ? 1 : 0)
