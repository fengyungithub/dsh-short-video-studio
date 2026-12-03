/**
 * 冒烟：六个 skill 的 plan 都声明 entityId（且重排后节点不换身份）
 *
 * 断言：
 *   ① 每个 entity 节点都有 entityId，且同一份 plan 内唯一；
 *   ② 前缀按 skill 命名空间（outline/script/staging/storyboard/art/cast），不跨 skill 撞车；
 *   ③ staging 场景重排后重投：节点 id 集合不变（没有新建/交换）。
 *
 * 用法：node scripts/smoke-canvas-entity-id-rollout.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')

const { buildPlan: outlinePlan } = await import('../skills/novel-outline/scripts/plan.mjs')
const { buildPlan: castPlan } = await import('../skills/novel-characters/scripts/plan.mjs')
const { buildPlan: artPlan } = await import('../skills/novel-art/scripts/plan.mjs')
const { buildPlan: scriptPlan } = await import('../skills/novel-script/scripts/plan.mjs')
const { buildPlan: stagingPlan } = await import('../skills/novel-staging/scripts/plan.mjs')
const { buildPlan: storyboardPlan } = await import('../skills/novel-storyboard/scripts/plan.mjs')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const SRC = {
  outline: ['skills/novel-outline/examples/渡口-outline.json', outlinePlan, 'outline:'],
  cast: ['skills/novel-characters/examples/渡口-cast.json', castPlan, 'character:'],
  art: ['skills/novel-art/examples/渡口-art.json', artPlan, ['scene:', 'prop:']],
  script: ['skills/novel-script/examples/渡口-script.json', scriptPlan, 'script:'],
  staging: ['skills/novel-staging/examples/渡口-staging.json', stagingPlan, 'staging:'],
  storyboard: ['skills/novel-storyboard/examples/渡口-storyboard.json', storyboardPlan, 'storyboard:'],
}

console.log('# 1 每个 skill 的 entityId 都存在且唯一')
for (const [name, [src, builder, prefix]] of Object.entries(SRC)) {
  const json = JSON.parse(readFileSync(src, 'utf8'))
  const plan = builder(json, { datasetPath: 'out/x.json' })
  const ents = plan.nodes.filter((n) => n.kind === 'entity')
  const ids = ents.map((n) => n.entityId).filter(Boolean)
  ok(ids.length === ents.length, `${name}：${ents.length} 个节点都有 entityId`, JSON.stringify(ents.map((n) => n.entityId)))
  ok(new Set(ids).size === ids.length, `${name}：entityId 不重复`, JSON.stringify(ids))
  const prefixes = Array.isArray(prefix) ? prefix : [prefix]
  ok(ids.every((x) => prefixes.some((p) => String(x).startsWith(p))), `${name}：前缀 ${prefixes.join(' / ')}`, JSON.stringify(ids.slice(0, 3)))
}

console.log('# 2 staging 重排：节点 id 集合不变')
{
  const ws = mkdtempSync(join(tmpdir(), 'smoke-rollout-'))
  mkdirSync(join(ws, 'out'), { recursive: true })
  const tools = []
  apply({
    webServer: { register: () => () => {} },
    tools: { register: (t) => { tools.push(t); return () => {} } },
    systemPrompt: { section: () => () => {} },
    workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [] }), list: () => [{ id: 'w', path: ws, sessionIds: [] }] },
    on: () => () => {},
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  })
  const T = Object.fromEntries(tools.map((t) => [t.name, t]))
  const SID = 's-stg'
  const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }
  const call = (n, a) => T[n].execute({ sessionId: SID, workspaceId: 'w', ...a }, exec)

  const rel = 'out/staging.json'
  copyFileSync('skills/novel-staging/examples/渡口-staging.json', join(ws, rel))
  const board = JSON.parse(readFileSync(join(ws, rel), 'utf8'))
  const r1 = await call('canvas_apply', { plan: stagingPlan(board, { datasetPath: rel }) })
  ok(r1.ok === true && r1.created === 10, `首次投影 10 个（实际 ${r1.created}）`, r1.error)
  const p1 = JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8'))
  const before = Object.fromEntries(p1.nodes.map((n) => [n.params.entityId, n.id]))

  // 重排：把前两场对调
  board.scenes = [board.scenes[1], board.scenes[0], ...board.scenes.slice(2)]
  writeFileSync(join(ws, rel), JSON.stringify(board, null, 2))
  const r2 = await call('canvas_apply', { plan: stagingPlan(board, { datasetPath: rel }) })
  ok(r2.ok === true && r2.created === 0, `重投不新建（created=${r2.created}）`, r2.error)
  const p2 = JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8'))
  ok(p2.nodes.length === 10, `仍 10 个节点（实际 ${p2.nodes.length}）`)
  const after = Object.fromEntries(p2.nodes.map((n) => [n.params.entityId, n.id]))
  ok(JSON.stringify(Object.keys(before).sort()) === JSON.stringify(Object.keys(after).sort()), 'entityId 集合不变')
  ok(Object.keys(before).every((k) => before[k] === after[k]), '每个 entityId 仍对应同一个节点 id')
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
