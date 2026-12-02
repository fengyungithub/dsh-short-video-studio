/**
 * 冒烟：画布「生成」按钮（POST /canvas/node/<id>/generate）走 attach_to 同一条写回
 *
 * 以前 handler 自己「生成临时节点 → 删掉 → 写 values」，与 agent 侧两套代码。
 * 现在 handler 把 attach_to 交给生成工具，由 attachMediaToOwner 统一写回。
 *
 * 断言：
 *   ① handler 传给工具的 attach_to = { nodeId, field }；
 *   ② 卡片媒体字段被写回（canvas/<sid>/...）；
 *   ③ 渲染节点保留但标辅助（不再被删除），节点数不变；
 *   ④ 卡片不是 media 字段 / 没有提示词 → 明确报错。
 *
 * 用法：node scripts/smoke-canvas-generate-route.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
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

const ws = mkdtempSync(join(tmpdir(), 'smoke-gen-route-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'src'), { recursive: true })
writeFileSync(join(ws, 'src', 'a.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'))
const projectFile = join(ws, 'canvas', SID, 'project.json')
writeFileSync(projectFile, JSON.stringify({
  settings: {}, approvals: {}, askLedger: [], datasets: {},
  nodes: [
    {
      id: 'card1', kind: 'entity', title: '场景卡', group: 'G', order: 1, createdAt: 1, updatedAt: 1,
      params: {
        fields: [{ key: 'prompt', type: 'markdown' }, { key: 'image', type: 'media' }],
        values: { prompt: 'a foggy pier', image: '' },
        generate: { label: '生成场景图', promptField: 'prompt', targetField: 'image', width: 1344, height: 768, tier: 'fast' },
      },
    },
    { id: 'tmp-render', kind: 'image', title: '临时图', group: 'G', order: 2, media: '', params: {} },
  ],
}, null, 2))

// 插件只用来注册工具（这里用假生成工具，避免真跑 ComfyUI），路由用 _internals.makeRoutes。
apply({
  webServer: { register: () => () => {} },
  tools: { register: () => () => {} },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})

let captured = null
const fakeImageTool = {
  async execute(args) {
    captured = args
    const a = await _internals.attachMediaToOwner(ws, SID, {
      targetNodeId: args.attach_to?.nodeId,
      field: args.attach_to?.field,
      mediaPath: 'src/a.png',
      renderNodeId: 'tmp-render',
    })
    if (!a.ok) return { ok: false, error: a.error }
    return { ok: true, nodeId: 'tmp-render', media: a.media, targetNodeId: a.targetNodeId, field: a.field, attached: true }
  },
}
const api = _internals.makeRoutes({ token: 't', tools: { comfy_generate_image: fakeImageTool } })
const ctx = { workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] } }

async function post(path, body) {
  const text = JSON.stringify(body)
  const req = {
    method: 'POST',
    headers: { 'x-dsh-svs-token': 't' },
    url: `http://localhost${_internals.ROUTE_ROOT}/api${path}?sessionId=${SID}&workspaceId=w`,
    async *[Symbol.asyncIterator]() { yield Buffer.from(text) },
  }
  const out = { status: 0, body: null }
  const res = {
    headersSent: false,
    writeHead(s) { out.status = s; this.headersSent = true },
    end(p) { out.body = p ? JSON.parse(p) : null },
    destroy() {}, on() {},
  }
  try {
    await api.handleApi(ctx, req, res, new URL(req.url, 'http://localhost'))
  } catch (e) {
    if (!out.headersSent) {
      out.status = e?.status || 500
      out.body = { ok: false, message: e?.message || String(e) }
    }
  }
  return out
}

console.log('# 1 生成按钮：attach_to 交给工具，写回卡片')
{
  const r = await post('/canvas/node/card1/generate', { tier: 'fast' })
  ok(r.status === 200, `200（实际 ${r.status}）`, JSON.stringify(r.body))
  ok(captured?.attach_to?.nodeId === 'card1' && captured?.attach_to?.field === 'image', 'handler 传了 attach_to', JSON.stringify(captured?.attach_to))
  ok(/foggy pier/.test(String(captured?.prompt)), '提示词取自 generate.promptField')
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const card = p.nodes.find((n) => n.id === 'card1')
  ok(String(card.params.values.image).startsWith(`canvas/${SID}/`), '卡片媒体字段已写回', card.params.values.image)
  ok(existsSync(join(ws, card.params.values.image)), '文件存在')
  ok(p.nodes.filter((n) => n.params?.auxKind !== 'owner-media').length === 2, '没有新增可见节点、渲染节点保留', String(p.nodes.length))
  ok(p.nodes.find((n) => n.id === 'tmp-render').params.auxiliary === true, '渲染节点标为辅助')
  ok(Boolean(p.nodes.find((n) => String(n.id).startsWith('media-card1-'))), '生成了隐藏产物记录')
}

console.log('# 2 卡片缺提示词 → 明确报错')
{
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  p.nodes.find((n) => n.id === 'card1').params.values.prompt = ''
  writeFileSync(projectFile, JSON.stringify(p, null, 2))
  const r = await post('/canvas/node/card1/generate', {})
  ok(r.status === 400 && /没有可用的生成提示词/.test(String(r.body?.message)), '报缺提示词', JSON.stringify(r.body))
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
