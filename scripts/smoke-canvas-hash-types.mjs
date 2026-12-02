/**
 * 冒烟：字段基线的类型安全（hash v2）与老基线兼容
 *
 * 复现的问题：v1 指纹对字符串直接散列，`hashValue('1') === hashValue(1)`，
 * 字段从字符串变成数字时冲突检测漏报（两边"指纹相同"，其实值不同）。
 *
 * 断言：
 *   ① v2 区分 `'1'` / `1` / `true` / `'true'`；
 *   ② 老基线（v1）仍能匹配——不误报冲突；
 *   ③ 新投影写的是 v2 基线；
 *   ④ 类型变化在 v2 基线下会报冲突（端到端：canvas_pull）。
 *
 * 用法：node scripts/smoke-canvas-hash-types.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashValue, hashValueV2, baseMatches, HASH_V2_PREFIX } from '../lib/dataset.js'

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

console.log('# 1 指纹：v1 撞车、v2 区分')
{
  ok(hashValue('1') === hashValue(1), 'v1 确实撞（记录现状）')
  ok(hashValueV2('1') !== hashValueV2(1), 'v2 区分字符串与数字')
  ok(hashValueV2('true') !== hashValueV2(true), 'v2 区分字符串与布尔')
  ok(hashValueV2(null) !== hashValueV2('null'), 'v2 区分 null 与字符串')
  ok(hashValueV2('1').startsWith(HASH_V2_PREFIX), 'v2 带版本前缀')
}

console.log('# 2 基线比较：老基线兼容、v2 严格')
{
  const legacy = hashValue('1')
  ok(baseMatches(legacy, '1') === true, '老基线匹配同值字符串')
  ok(baseMatches(hashValueV2(1), 1) === true, 'v2 基线匹配同值数字')
  ok(baseMatches(hashValueV2(1), '1') === false, 'v2 基线不匹配字符串「1」')
  ok(baseMatches('', 'x') === false, '空基线不匹配')
}

// 端到端：project + dataset
const ws = mkdtempSync(join(tmpdir(), 'smoke-hash-'))
const SID = 's1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
mkdirSync(join(ws, 'out'), { recursive: true })
const dataRel = 'out/d.json'
const dataAbs = join(ws, dataRel)
const projectFile = join(ws, 'canvas', SID, 'project.json')
writeFileSync(dataAbs, JSON.stringify({ n: 1, s: '1' }, null, 2))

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

const plan = {
  schemaVersion: 1,
  skill: 'smoke',
  dataset: { name: 'd', path: dataRel },
  nodes: [{
    key: 'e0', kind: 'entity', title: 'E0', group: 'G', source: { path: '' },
    // 注意：source.path 为空会走「无 source 的 entity」分支，base 不生成；
    // 这里用一个真实路径、让字段相对它取值。
    source: undefined,
    fields: [{ key: 'n', label: 'n', type: 'number', path: 'n', editable: true }, { key: 's', label: 's', type: 'text', path: 's', editable: true }],
    values: {},
  }],
}
// 用根对象作为 source：数据本身就是 {n,s}
plan.nodes[0].source = { path: '' }
delete plan.nodes[0].source

// buildNodeSpec 要求 source.path；用一个包装对象
writeFileSync(dataAbs, JSON.stringify({ obj: { n: 1, s: '1' } }, null, 2))
plan.nodes[0].source = { path: 'obj' }

console.log('# 3 投影写 v2 基线')
{
  const r = await call('canvas_apply', { plan })
  ok(r.ok === true, '投影成功', r.error)
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const node = p.nodes[0]
  const nHash = node.params.base?.n?.hash
  const sHash = node.params.base?.s?.hash
  ok(String(nHash || '').startsWith(HASH_V2_PREFIX), '数字字段基线是 v2', String(nHash))
  ok(String(sHash || '').startsWith(HASH_V2_PREFIX), '字符串字段基线是 v2')
  ok(nHash !== sHash, '1 与 "1" 基线不同')
}

console.log('# 4 类型变化 → 冲突（v1 会漏报）')
{
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const node = p.nodes[0]
  node.params.values.n = 2
  node.params.dirty = ['n']
  writeFileSync(projectFile, JSON.stringify(p, null, 2))
  // JSON 侧把数字 1 改成字符串 "1" —— 值不同、v1 指纹相同
  const j = JSON.parse(readFileSync(dataAbs, 'utf8'))
  j.obj.n = '1'
  writeFileSync(dataAbs, JSON.stringify(j, null, 2))

  const r = await call('canvas_pull', { apply: true })
  ok(r.ok === false, '报冲突', JSON.stringify({ ok: r.ok, conflicts: r.conflicts }))
  ok((r.conflicts || []).some((c) => c.field === 'n'), '冲突字段是 n')
  ok(r.applied.length === 0, '没有字段被写入')
  const j2 = JSON.parse(readFileSync(dataAbs, 'utf8'))
  ok(j2.obj.n === '1', 'JSON 未被覆盖')
}

console.log('# 5 老基线（v1）仍兼容：不误报')
{
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const node = p.nodes[0]
  node.params.values.s = '2'
  node.params.dirty = ['s']
  node.params.base.s = { hash: hashValue('1'), rev: 0 } // 人为降级成 v1 基线
  writeFileSync(projectFile, JSON.stringify(p, null, 2))
  const r = await call('canvas_pull', { apply: true })
  ok(r.ok === true, '老基线不误报', JSON.stringify(r.conflicts))
  const j2 = JSON.parse(readFileSync(dataAbs, 'utf8'))
  ok(j2.obj.s === '2', '写回成功')
  const p2 = JSON.parse(readFileSync(projectFile, 'utf8'))
  ok(String(p2.nodes[0].params.base.s.hash).startsWith(HASH_V2_PREFIX), '写回后升级为 v2')
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
