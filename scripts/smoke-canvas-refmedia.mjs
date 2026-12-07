/**
 * 冒烟：refMedia 字段（P1.5 第一步）
 *
 * 卡片字段存「产物节点 id」，媒体留在可见产物节点上：
 *   ① writeMediaIntoNode 对 refMedia 只写 nodeRef，不写路径；
 *   ② attach_to 命中 refMedia 字段时，产物节点保持可见（非辅助）并记 owner/mediaRecords；
 *   ③ 用假 ComfyUI 走一遍真生成。
 *
 * 用法：node scripts/smoke-canvas-refmedia.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockComfy } from './lib/mock-comfy-core.mjs'
import { writeMediaIntoNode } from '../lib/canvas-media.js'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const out = mkdtempSync(join(tmpdir(), 'smoke-refmedia-comfy-'))
const mock = await startMockComfy({ out, quiet: true })
process.env.DSH_SVS_COMFY_URL = mock.url
const { apply, _internals } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

const ws = mkdtempSync(join(tmpdir(), 'smoke-refmedia-ws-'))
const SID = 'r1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
const project = {
  schemaVersion: 1, sessionId: SID,
  settings: { configured: true, aspectRatio: '16:9', imageTier: 'balanced', videoTier: 'balanced', delivery: 'native', subtitles: 'none' },
  approvals: {},
  nodes: [
    {
      id: 'card', kind: 'entity', title: '场景卡', group: 'g', status: 'ready', order: 1, createdAt: 1, updatedAt: 1,
      params: {
        fields: [{ key: 'image', label: '场景图', type: 'refMedia', editable: false }],
        values: {},
      },
    },
  ],
}
writeFileSync(join(ws, 'canvas', SID, 'project.json'), JSON.stringify(project, null, 2))

console.log('# 1 writeMediaIntoNode：refMedia 只接受 nodeRef')
{
  const card = { params: { fields: [{ key: 'image', type: 'refMedia' }], values: {} } }
  const missing = writeMediaIntoNode(card, { field: 'image', mediaPath: 'x.png' })
  ok(missing.ok === false && /nodeRef/.test(missing.error || ''), '缺 nodeRef → 报错', JSON.stringify(missing))
  const w = writeMediaIntoNode(card, { field: 'image', nodeRef: 'art-1' })
  ok(w.ok && w.kind === 'refMedia', 'refMedia 写入成功')
  eq(card.params.values.image, 'art-1', '字段值是产物节点 id')
}

const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }

try {
  console.log('# 1b cardMediaFile：节点 id / 旧路径都解析成文件')
{
  const nodes = [{ id: 'si', kind: 'image', media: 'canvas/s/scene.png' }]
  ok(_internals.cardMediaFile(nodes, 'si') === 'canvas/s/scene.png', '节点 id → 产物 media')
  ok(_internals.cardMediaFile(nodes, 'canvas/s/scene.png') === 'canvas/s/scene.png', '旧路径原样返回')
}

console.log('# 2 attach_to 命中 refMedia → 产物节点保持可见')
  const r = await T.comfy_generate_image.execute({
    sessionId: SID, workspaceId: 'w', prompt: '空景，无人', attach_to: { nodeId: 'card', field: 'image' },
  }, exec)
  ok(r.ok !== false && r.attached === true, '生成并绑定成功', JSON.stringify(r).slice(0, 300))
  const after = JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8'))
  const card = after.nodes.find((n) => n.id === 'card')
  const art = after.nodes.find((n) => n.id === r.nodeId)
  eq(card.params.values.image, r.nodeId, '卡片字段是产物节点 id')
  eq(card.params.mediaRecords?.image, r.nodeId, 'mediaRecords 指向同一产物')
  ok(Boolean(art?.media), '产物节点有自己的媒体')
  ok(art?.params?.auxiliary !== true, '产物节点保持可见（非辅助）')
  eq(art?.params?.owner?.nodeId, 'card', '产物节点记 owner')
  ok(!after.nodes.some((n) => n.params?.auxKind === 'owner-media'), '不再建隐藏 owner 记录')
} finally {
  await mock.close()
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
