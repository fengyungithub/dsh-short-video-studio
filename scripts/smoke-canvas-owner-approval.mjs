/**
 * 冒烟：D1「认产物」——attach_to 生成隐藏产物记录，批准账本认记录
 *
 * 断言：
 *   ① attach 后建隐藏产物记录（image + auxiliary + assetKind + owner），卡片记 mediaRecords；
 *   ② 重复 attach 同一字段 → 同一条记录原地更新，旧批准被作废；
 *   ③ canvas_approve(target='assets', nodeIds=[卡片]) 展开为产物记录并写入账本；
 *   ④ 未批准的产物会计入 unapprovedCards；
 *   ⑤ 画布「生成」按钮写 audit 记录（D2）。
 *
 * 用法：node scripts/smoke-canvas-owner-approval.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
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

const ws = mkdtempSync(join(tmpdir(), 'smoke-owner-appr-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'src'), { recursive: true })
writeFileSync(join(ws, 'src', 'a.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'))
writeFileSync(join(ws, 'src', 'b.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'))
const projectFile = join(ws, 'canvas', SID, 'project.json')
writeFileSync(projectFile, JSON.stringify({
  settings: {}, approvals: {}, askLedger: [], datasets: {}, audit: [],
  nodes: [{
    id: 'card1', kind: 'entity', title: 'S01 渡船船舱', group: '③ 场景卡', order: 1, createdAt: 1, updatedAt: 1,
    params: {
      fields: [{ key: 'image', type: 'media' }], values: {},
      meta: { assetKind: 'scene', assetId: 'S01' },
    },
  }],
}, null, 2))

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
const read = () => JSON.parse(readFileSync(projectFile, 'utf8'))
const recordId = _internals.ownerRecordId('card1', 'image')

console.log('# 1 attach → 隐藏产物记录')
{
  const r = await _internals.attachMediaToOwner(ws, SID, { targetNodeId: 'card1', field: 'image', mediaPath: 'src/a.png' })
  ok(r.ok === true && r.recordId === recordId, `返回稳定 recordId（${r.recordId}）`, JSON.stringify(r))
  const p = read()
  const rec = p.nodes.find((n) => n.id === recordId)
  ok(Boolean(rec) && rec.kind === 'image', '产物记录是 image 节点')
  ok(rec.params.auxiliary === true && rec.params.auxKind === 'owner-media', '记录隐藏（auxiliary）')
  ok(rec.params.assetKind === 'scene', '记录带 assetKind=scene', rec.params.assetKind)
  ok(rec.params.owner?.nodeId === 'card1' && rec.params.owner?.field === 'image', '记录带 owner 指针')
  ok(p.nodes.find((n) => n.id === 'card1').params.mediaRecords.image === recordId, '卡片记了 mediaRecords')
  ok(p.nodes.filter((n) => n.kind === 'image').length === 1, '只多一条记录节点')
}

console.log('# 2 重复 attach → 原地更新并作废旧批准')
{
  // 伪造一条已批准
  const p = read()
  p.approvals.assets = { nodeIds: [recordId], nodeAsks: { [recordId]: 'ask1' }, configRev: 0, at: Date.now() }
  writeFileSync(projectFile, JSON.stringify(p, null, 2))
  const r = await _internals.attachMediaToOwner(ws, SID, { targetNodeId: 'card1', field: 'image', mediaPath: 'src/b.png' })
  ok(r.ok === true && r.recordId === recordId, '同一条记录（不新建）')
  const p2 = read()
  ok(p2.nodes.filter((n) => n.kind === 'image').length === 1, '记录数仍是 1')
  ok((p2.approvals.assets?.nodeIds || []).length === 0, '旧批准已作废', JSON.stringify(p2.approvals.assets))
  ok(p2.nodes.find((n) => n.id === recordId).media.includes('b.png'), '记录指向新图')
}

console.log('# 3 canvas_approve(assets, 卡片) → 展开为产物记录')
{
  const r = await call('canvas_approve', { target: 'assets', nodeIds: ['card1'], unattended: true, note: 'smoke' })
  ok(r.ok === true, '批准成功', r.error)
  const p = read()
  ok((p.approvals.assets?.nodeIds || []).includes(recordId), '账本记的是产物记录', JSON.stringify(p.approvals.assets))
}

console.log('# 4 未批准产物计入 unapprovedCards')
{
  const p = read()
  const un = _internals.unapprovedCards(p)
  ok(!un.some((n) => n.id === 'card1'), '已批准的卡片不再计入', JSON.stringify(un.map((n) => n.id)))
  // 作废后重新计入
  delete p.approvals.assets
  ok(_internals.unapprovedCards(p).some((n) => n.id === 'card1'), '未批准时计入', JSON.stringify(_internals.unapprovedCards(p).map((n) => n.id)))
}

console.log('# 5 生成按钮写 audit（D2）')
{
  // 直接调路由：用假生成工具模拟 attach
  let captured = null
  const fake = {
    async execute(args) {
      captured = args
      const a = await _internals.attachMediaToOwner(ws, SID, { targetNodeId: args.attach_to.nodeId, field: args.attach_to.field, mediaPath: 'src/a.png' })
      return a.ok ? { ok: true, nodeId: '', media: a.media, tier: 'fast' } : { ok: false, error: a.error }
    },
  }
  const p0 = read()
  p0.nodes.find((n) => n.id === 'card1').params.values.prompt = 'x'
  p0.nodes.find((n) => n.id === 'card1').params.generate = { promptField: 'prompt', targetField: 'image', tier: 'fast' }
  writeFileSync(projectFile, JSON.stringify(p0, null, 2))

  const api = _internals.makeRoutes({ token: 't', tools: { comfy_generate_image: fake } })
  const req = {
    method: 'POST', headers: { 'x-dsh-svs-token': 't' },
    url: `http://localhost${_internals.ROUTE_ROOT}/api/canvas/node/card1/generate?sessionId=${SID}&workspaceId=w`,
    async *[Symbol.asyncIterator]() { yield Buffer.from('{}') },
  }
  const res = { headersSent: false, writeHead() { this.headersSent = true }, end() {}, destroy() {}, on() {} }
  await api.handleApi({ workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] } }, req, res, new URL(req.url, 'http://localhost'))
  ok(captured?.attach_to?.nodeId === 'card1', 'handler 传了 attach_to')
  const p = read()
  const entry = (p.audit || []).find((a) => a.kind === 'ui-generate')
  ok(Boolean(entry), '写了 ui-generate 审计', JSON.stringify(p.audit))
  ok(entry?.op === 'entity-attach', '审计记录 op', entry?.op)
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
