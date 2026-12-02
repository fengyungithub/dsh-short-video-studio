/**
 * 冒烟：参考图解析（卡片字段）+ 解析失败即报错
 *
 * 复现的问题：
 *   ① `ref_nodes` 只认「有顶层 media 的节点」，卡片（entity）媒体字段里的图解析不出来；
 *   ② 解析失败被静默跳过，r2v 变成零参考生成，没有任何提示。
 *
 * 断言：
 *   ① image 节点直接用 media；
 *   ② entity 的 media 字段 / mediaList 字段（优先 front-full / face-front）可解析；
 *   ③ `卡片id#字段` 显式指定；
 *   ④ 找不到 / 字段为空 / 节点不存在 → 返回空并给出原因；
 *   ⑤ 生成入口遇到无法解析的 ref → 明确报 ref-unresolved（不静默）。
 *
 * 用法：node scripts/smoke-canvas-ref-resolve.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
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

const ws = mkdtempSync(join(tmpdir(), 'smoke-ref-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'src'), { recursive: true })
writeFileSync(join(ws, 'src', 'a.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'))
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

const project = {
  nodes: [
    { id: 'img1', kind: 'image', media: 'src/a.png', params: {} },
    { id: 'card1', kind: 'entity', params: { fields: [{ key: 'image', type: 'media' }], values: { image: 'src/a.png' } } },
    { id: 'card2', kind: 'entity', params: { fields: [{ key: 'views', type: 'mediaList' }], values: { views: [{ view: 'back-full', file: 'src/b.png' }, { view: 'front-full', file: 'src/a.png' }] } } },
    { id: 'card3', kind: 'entity', params: { fields: [{ key: 'image', type: 'media' }], values: {} } },
    { id: 'txt1', kind: 'text', params: {} },
  ],
}
const pick = (ref) => _internals.pickRefMediaPath(project, ref)

console.log('# 1 解析各种引用')
{
  ok(pick('img1').media === 'src/a.png', 'image 节点 → 顶层 media')
  ok(pick('card1').media === 'src/a.png', '卡片 media 字段')
  ok(pick('card2').media === 'src/a.png', 'mediaList 优先 front-full')
  ok(pick('card2#views').media === 'src/a.png', 'id#字段 显式指定')
  ok(pick('card3').media === '' && /还没有媒体/.test(pick('card3').reason), '字段为空给出原因', pick('card3').reason)
  ok(pick('nope').media === '' && /节点不存在/.test(pick('nope').reason), '节点不存在给出原因')
  ok(pick('txt1').media === '' && /没有可用媒体/.test(pick('txt1').reason), 'text 节点给出原因')
  ok(pick('card1#missing').media === '' && /没有字段/.test(pick('card1#missing').reason), '字段不存在给出原因')
}

console.log('# 2 生成入口：无法解析的 ref → 明确报错（不静默）')
{
  const r = await call('comfy_generate_video', {
    type: 'r2v', tier: 'fast', prompt: 'test', ref_nodes: ['nope'], length: 124,
    title: 'R01 测试片段',
  })
  ok(r.ok === false, '返回失败', JSON.stringify({ ok: r.ok }))
  ok(/ref-unresolved/.test(String(r.error)) && /nope/.test(String(r.error)), '错误里点名 ref 与原因', String(r.error))
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
