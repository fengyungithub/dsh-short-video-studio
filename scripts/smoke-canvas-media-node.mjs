/**
 * 冒烟：plan 里的媒体节点（image / video / audio）
 *
 * 复现的问题：`validatePlan` 接受 image/video/audio，但 `buildNodeSpec` 不产出
 * `media`，`canvas_apply` 也不传媒体 → 投影出「没有 media 的空节点」。
 *
 * 断言：
 *   ① image/video 节点落盘后 `media` 指向 canvas/<sid>/...，文件存在；
 *   ② 重投幂等（unchanged=2）；
 *   ③ dryRun 不落地、不建节点；
 *   ④ 缺 path → 明确失败。
 *
 * 用法：node scripts/smoke-canvas-media-node.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-media-node-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'src'), { recursive: true })
writeFileSync(join(ws, 'src', 'a.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'))
writeFileSync(join(ws, 'src', 'a.mp4'), Buffer.from('00000018667479706d703432', 'hex'))

const tools = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { tools.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(tools.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }
const call = (n, a) => T[n].execute({ sessionId: SID, workspaceId: 'w', ...a }, exec)
const projectFile = join(ws, 'canvas', SID, 'project.json')

const mkPlan = (nodes) => ({ schemaVersion: 1, skill: 'smoke', dataset: { name: 'smoke', path: 'src/dummy.json' }, nodes })
writeFileSync(join(ws, 'src', 'dummy.json'), JSON.stringify({ ok: true }))

console.log('# 1 dryRun：不落地、不建节点')
{
  const plan = mkPlan([
    { key: 'i1', kind: 'image', title: 'I1', group: 'G', path: 'src/a.png' },
    { key: 'v1', kind: 'video', title: 'V1', group: 'G', path: 'src/a.mp4' },
  ])
  const r = await call('canvas_apply', { plan, dryRun: true })
  ok(r.ok === true && r.created === 2, `dryRun 报 2 个新建（实际 ${r.created}）`, r.error)
  ok(!existsSync(projectFile), 'dryRun 没写 project')
}

console.log('# 2 真投影：媒体已落进 canvas/<sid>/')
{
  const plan = mkPlan([
    { key: 'i1', kind: 'image', title: 'I1', group: 'G', path: 'src/a.png' },
    { key: 'v1', kind: 'video', title: 'V1', group: 'G', path: 'src/a.mp4' },
  ])
  const r = await call('canvas_apply', { plan })
  ok(r.ok === true && r.created === 2, `创建 2 个节点（实际 ${r.created}）`, r.error)
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const img = p.nodes.find((n) => n.kind === 'image')
  const vid = p.nodes.find((n) => n.kind === 'video')
  ok(Boolean(img?.media?.startsWith(`canvas/${SID}/`)), 'image.media 指向 canvas/', img?.media)
  ok(Boolean(vid?.media?.startsWith(`canvas/${SID}/`)), 'video.media 指向 canvas/', vid?.media)
  ok(existsSync(join(ws, img.media)) && existsSync(join(ws, vid.media)), '媒体文件真实存在')
}

console.log('# 3 重投幂等')
{
  const plan = mkPlan([
    { key: 'i1', kind: 'image', title: 'I1', group: 'G', path: 'src/a.png' },
    { key: 'v1', kind: 'video', title: 'V1', group: 'G', path: 'src/a.mp4' },
  ])
  const r = await call('canvas_apply', { plan })
  ok(r.ok === true && r.unchanged === 2 && r.created === 0, `unchanged=2（实际 ${r.unchanged}）`, JSON.stringify({ c: r.created, u: r.updated }))
}

console.log('# 4 缺 path → 明确失败')
{
  const r = await call('canvas_apply', { plan: mkPlan([{ key: 'x', kind: 'image', title: 'X', group: 'G' }]) })
  ok(r.ok === false && /缺 path\/media/.test(String(r.error)), '报缺 path/media', String(r.error))
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
