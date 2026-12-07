/**
 * scripts/smoke-review-gate.mjs —— 媒体人工审查门（imageReview / videoReview）
 *
 * 与逐镜自检门（shot）的分工：
 *   shot        —— **AI** 抽帧自检（技术护栏），凭据是 canvas_record_check(pass)
 *   imageReview —— **人** 看图确认（创作判断），凭据是 askLedger 里针对该节点、答复为「通过」的 ask
 *   videoReview —— 同上，针对视频；执行顺序是「AI 自检 → 人确认 → 才能下一步」
 *
 * 用法：node scripts/smoke-review-gate.mjs
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { apply, _internals: I } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-review-'))
const SID = 'r1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'

console.log('# 1 reviewedByHuman 判定')
{
  const now = Date.now()
  const node = { id: 'n1', title: 'E01 角色卡', kind: 'image', createdAt: now }
  const mk = (q, sel, at, extra = {}) => ({ at, questions: [{ question: q }], answers: [{ selected: sel }], ...extra })

  ok(!I.reviewedByHuman({ askLedger: [] }, node), '没有 ask → 未确认')
  ok(I.reviewedByHuman({ askLedger: [mk('E01 角色卡 是否通过？', ['通过'], now + 100)] }, node), '答复「通过」→ 已确认')
  ok(!I.reviewedByHuman({ askLedger: [mk('E01 角色卡 是否通过？', ['不通过'], now + 100)] }, node), '答复「不通过」→ 未确认')
  ok(!I.reviewedByHuman({ askLedger: [mk('别的卡 是否通过？', ['通过'], now + 100)] }, node), '问的不是这个产物 → 未确认')
  ok(!I.reviewedByHuman({ askLedger: [mk('E01 角色卡 是否通过？', ['通过'], now - 100)] }, node), '确认早于产物创建 → 未确认')
  ok(I.reviewedByHuman({ askLedger: [mk('E01 角色卡 是否通过？', ['通过'], now + 100)] }, { ...node, id: 'x', title: 'E01 角色卡' }), '按标题匹配即可')
  ok(!I.reviewedByHuman({ askLedger: [mk('E01 角色卡 是否通过？', ['通过'], now + 100, { pending: true })] }, node), 'pending 的 ask 不算')
  ok(I.reviewedByHuman({ askLedger: [{ at: now + 100, questions: [{ question: 'E01 角色卡 OK吗' }], answers: [{ selected: [], custom: '可以，保留' }] }] }, node), '自定义答复「可以」也算通过')
}

console.log('# 2 两个门都在目录里，默认关')
{
  const cat = Object.fromEntries(I.GATE_CATALOG.map((g) => [g.id, g]))
  ok(Boolean(cat.imageReview), 'imageReview 在目录')
  ok(Boolean(cat.videoReview), 'videoReview 在目录')
  ok(cat.imageReview.default === false && cat.videoReview.default === false, '两个都默认关')
  const plan = I.resolveGatePlan({ settings: { gates: { sources: [], manual: {}, confirmed: true } } })
  ok(plan.resolved.imageReview === false && plan.resolved.videoReview === false, '基线里两个门是关的')
}

console.log('# 3 打开后进 resolved')
{
  const plan = I.resolveGatePlan({ settings: { gates: { sources: [], manual: { imageReview: true }, confirmed: true } } })
  ok(plan.resolved.imageReview === true, '手动开 imageReview → resolved 为真')
  const plan2 = I.resolveGatePlan({
    settings: { gates: { sources: [{ id: 'skill:x', gates: { videoReview: { on: true } }, reason: 't' }], manual: {}, confirmed: true } },
  })
  ok(plan2.resolved.videoReview === true, 'skill 声明 videoReview → resolved 为真')
}

console.log('# 4 监听器注册与形状')
{
  const reg = []
  const listeners = []
  apply({
    webServer: { register: () => () => {} },
    tools: { register: (t) => { reg.push(t); return () => {} } },
    systemPrompt: { section: () => () => {} },
    workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
    on: (evt, fn) => { listeners.push([evt, fn]); return () => {} },
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  })
  const preListeners = listeners.filter(([e]) => e === 'tools/pre-execute').map(([, f]) => f)
  ok(preListeners.length >= 2, `注册了多个 pre-execute 监听（${preListeners.length}）`)

  // 直接找一个能在"图片生成"上返回 deny 的监听器
  const next = async () => ({ kind: 'allow' })
  let denied = null
  for (const fn of preListeners) {
    const r = await fn({ name: 'comfy_generate_image', agent: { id: SID }, arguments: { sessionId: SID, prompt: 'x' } }, next)
    if (r && r.kind === 'deny' && /人工审查门/.test(String(r.reason || ''))) { denied = r; break }
  }
  ok(denied === null || typeof denied.reason === 'string', '（基线无关时无 deny；有则有可读理由）')

  // 开门 + 有一个未确认的图片产物 → 应 deny
  // 首次运行时 project.json 还不存在 → 先建一个最小项目
  const pjPath = join(ws, 'canvas', SID, 'project.json')
  let pj
  try { pj = JSON.parse(readFileSync(pjPath, 'utf8')) } catch { pj = { schemaVersion: 1, sessionId: SID, settings: {}, approvals: {}, askLedger: [], nodes: [] } }
  pj.nodes = [
    { id: 'img1', kind: 'image', title: 'E01-01-f1', group: 'g', status: 'ready', order: 1, createdAt: Date.now() - 1000, updatedAt: Date.now() - 1000, params: {} },
  ]
  pj.settings = { ...(pj.settings || {}), gates: { sources: [], manual: { imageReview: true }, confirmed: true } }
  writeFileSync(join(ws, 'canvas', SID, 'project.json'), JSON.stringify(pj, null, 2))
  let deny = null
  for (const fn of preListeners) {
    const r = await fn({ name: 'comfy_generate_image', agent: { id: SID }, arguments: { sessionId: SID, prompt: 'x' } }, next)
    if (r && r.kind === 'deny' && /人工审查门/.test(String(r.reason || ''))) { deny = r; break }
  }
  ok(deny !== null, 'imageReview 开 + 有未确认图片 → 拒绝下一步')
  ok(/E01-01-f1/.test(String(deny?.reason || '')), '拒绝理由点名是哪张图', String(deny?.reason || '').slice(0, 80))
  ok(/ask_user_question/.test(String(deny?.reason || '')), '拒绝理由给出可执行下一步')

  // 人去问过并答复「通过」→ 应放行
  pj.askLedger = [{ at: Date.now(), questions: [{ question: 'E01-01-f1 是否通过？' }], answers: [{ selected: ['通过'] }] }]
  writeFileSync(join(ws, 'canvas', SID, 'project.json'), JSON.stringify(pj, null, 2))
  let stillDeny = false
  for (const fn of preListeners) {
    const r = await fn({ name: 'comfy_generate_image', agent: { id: SID + '-2' }, arguments: { sessionId: SID, prompt: 'x' } }, next)
    if (r && r.kind === 'deny' && /人工审查门/.test(String(r.reason || ''))) { stillDeny = true; break }
  }
  ok(!stillDeny, '人确认通过后 → 放行')

  // 视频门独立：图片产物不该拦住视频生成（未开视频门时）
  pj.settings.gates = { sources: [], manual: {}, confirmed: true }
  writeFileSync(join(ws, 'canvas', SID, 'project.json'), JSON.stringify(pj, null, 2))
  let videoDeny = false
  for (const fn of preListeners) {
    const r = await fn({ name: 'comfy_generate_video', agent: { id: SID + '-3' }, arguments: { sessionId: SID, type: 'r2v' } }, next)
    if (r && r.kind === 'deny' && /人工审查门/.test(String(r.reason || ''))) { videoDeny = true; break }
  }
  ok(!videoDeny, '两个门都关时不拦')
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
process.exit(failed === 0 ? 0 : 1)
