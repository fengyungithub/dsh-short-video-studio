/**
 * 冒烟：整块 data 回写（分镜 cuts / 站位 places）的基线与冲突
 *
 * 覆盖本轮新增：
 *   ① canvas_apply 投影时写 `node.params.viewBase`（JSON 各键指纹）；
 *   ② POST /canvas/node 回写前比对基线，冲突返回 409 且**不保存**；
 *   ③ 无冲突时写 JSON + 刷新 viewBase；
 *   ④ 老节点没有 viewBase 时不拦（迁移期），但成功回写后获得基线。
 *
 * 用法：node scripts/smoke-canvas-viewbase.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashValueV2 } from '../lib/dataset.js'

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

const ws = mkdtempSync(join(tmpdir(), 'smoke-viewbase-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'out'), { recursive: true })
const dataRel = 'out/staging.json'
const dataAbs = join(ws, dataRel)
const projectFile = join(ws, 'canvas', SID, 'project.json')
const viewWriteback = ['places', 'extras', 'extrasWhere', 'why']

const scene = (over = {}) => ({
  places: [{ name: 'A', item: '桌', side: 'north' }],
  extras: 0,
  extrasWhere: '',
  why: '原值',
  ...over,
})
writeFileSync(dataAbs, JSON.stringify({ scenes: [scene()] }, null, 2))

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

// 直接调路由 handler：runtime.token 已知，避免依赖随机 token 的 HTTP 服务器。
const api = _internals.makeRoutes({ token: 'test-token', tools: T })
ok(typeof api.handleApi === 'function', 'makeRoutes 暴露 handleApi')

/** 直接调用路由 handler，伪造 req/res。 */
async function postJson(path, body) {
  const text = JSON.stringify(body)
  const req = {
    method: 'POST',
    headers: { 'x-dsh-svs-token': 'test-token' },
    url: `http://localhost${_internals.ROUTE_ROOT}/api${path}?sessionId=${SID}&workspaceId=w`,
    async *[Symbol.asyncIterator]() { yield Buffer.from(text) },
  }
  const out = { status: 0, body: null }
  const res = {
    headersSent: false,
    writeHead(status) { out.status = status; this.headersSent = true },
    end(payload) { out.body = payload ? JSON.parse(payload) : null },
    destroy() {},
    on() {},
  }
  const url = new URL(req.url, 'http://localhost')
  await api.handleApi({ workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] } }, req, res, url)
  return out
}

const nodeId = 'n-stage'
const nodeSpec = (data, extra = {}) => ({
  id: nodeId, kind: 'entity', title: 'EP01-S1 站位', group: '⑤ 站位',
  params: {
    key: 'staging:scenes[0]',
    source: { dataset: 'staging', path: 'scenes[0]' },
    view: { writeback: viewWriteback },
    fields: [], values: {}, data,
    ...extra,
  },
})

console.log('# 0 投影：viewBase 由 canvas_apply 写入')
{
  writeFileSync(projectFile, JSON.stringify({
    settings: {}, approvals: {}, askLedger: [], datasets: {}, nodes: [nodeSpec(scene())],
  }, null, 2))
  const plan = {
    schemaVersion: 1, skill: 'novel-staging',
    dataset: { name: 'staging', path: dataRel },
    nodes: [{
      key: 'staging:scenes[0]', kind: 'entity', title: 'EP01-S1 站位', group: '⑤ 站位',
      source: { path: 'scenes[0]' }, view: { writeback: viewWriteback },
      fields: [], values: {}, data: scene(),
    }],
  }
  const r = await call('canvas_apply', { plan })
  ok(r.ok === true, 'canvas_apply 成功', r.error)
  const n = JSON.parse(readFileSync(projectFile, 'utf8')).nodes.find((x) => x.id === nodeId)
  ok(n?.params?.viewBase?.why === hashValueV2('原值'), 'viewBase 记录了 why 的指纹', JSON.stringify(n?.params?.viewBase))
}

console.log('# 1 无冲突回写：写 JSON + 刷新基线')
{
  const base = { why: hashValueV2('原值'), places: hashValueV2(scene().places), extras: hashValueV2(0), extrasWhere: hashValueV2('') }
  const r = await postJson('/canvas/node', nodeSpec(scene({ places: [{ name: 'A', item: '桌', side: 'south' }], why: '画布改' }), { viewBase: base }))
  ok(r.status === 200, `200（实际 ${r.status}）`, JSON.stringify(r.body))
  const j = JSON.parse(readFileSync(dataAbs, 'utf8'))
  ok(j.scenes[0].why === '画布改', 'why 已写回', j.scenes[0].why)
  ok(j.scenes[0].places[0].side === 'south', 'places 已写回')
  const n = JSON.parse(readFileSync(projectFile, 'utf8')).nodes.find((x) => x.id === nodeId)
  ok(n?.params?.viewBase?.why === hashValueV2('画布改'), 'viewBase 已刷新')
}

console.log('# 2 JSON 侧被改过 → 409 且不保存')
{
  const j = JSON.parse(readFileSync(dataAbs, 'utf8'))
  j.scenes[0].why = '外部改'
  writeFileSync(dataAbs, JSON.stringify(j, null, 2))
  const before = readFileSync(projectFile, 'utf8')
  const base = { why: hashValueV2('画布改'), places: hashValueV2([{ name: 'A', item: '桌', side: 'south' }]), extras: hashValueV2(0), extrasWhere: hashValueV2('') }
  const r = await postJson('/canvas/node', nodeSpec(scene({ places: [{ name: 'A', item: '桌', side: 'east' }], why: '画布再改' }), { viewBase: base }))
  ok(r.status === 409 && r.body?.code === 'conflict', `409 conflict（实际 ${r.status}）`, JSON.stringify(r.body))
  ok(r.body?.conflicts?.[0]?.field === 'why', '冲突字段是 why')
  const j2 = JSON.parse(readFileSync(dataAbs, 'utf8'))
  ok(j2.scenes[0].why === '外部改', 'JSON 未被覆盖')
  ok(readFileSync(projectFile, 'utf8') === before, 'project 未保存')
}

console.log('# 3 无 viewBase 的老节点不拦（迁移期），成功回写后获得基线')
{
  const j = JSON.parse(readFileSync(dataAbs, 'utf8'))
  j.scenes[0].why = '老值'
  writeFileSync(dataAbs, JSON.stringify(j, null, 2))
  const r = await postJson('/canvas/node', nodeSpec({ why: '新值' }))
  ok(r.status === 200, `200（实际 ${r.status}）`, JSON.stringify(r.body))
  const j2 = JSON.parse(readFileSync(dataAbs, 'utf8'))
  ok(j2.scenes[0].why === '新值', '写回成功')
  const n = JSON.parse(readFileSync(projectFile, 'utf8')).nodes.find((x) => x.id === nodeId)
  ok(n?.params?.viewBase?.why === hashValueV2('新值'), '获得基线')
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
