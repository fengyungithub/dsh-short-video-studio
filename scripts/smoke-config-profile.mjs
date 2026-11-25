/**
 * 冒烟：门集的来源与片型 flow 的移除（v1.21 决策 D1）
 *
 * 取代原 `smoke-config-profile.mjs`。原来那份验证的是「flow 字段持久化 / 结构推断 /
 * 未知 flow 警告」，flow 整体删除后这些断言全部失去对象。现在验证的是**同一件事的
 * 新形态**：门集从哪来、删掉 flow 之后老项目还行不行。
 *
 * 覆盖：
 *   1. 基线：无声明 = 契约门开、流程门关
 *   2. 声明能表达旧画像的每一行（story / series / brand / free）
 *   3. 老项目迁移：settings.flow 冻结成 inline 声明，门集逐位不变
 *   4. flow 从 settings 里消失、配置卡不再有该行、写 flow 给告警
 *   5. 迁移幂等
 *
 * 用法：node scripts/smoke-config-profile.mjs
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _internals } from '../lib/index.js'

const {
  resolveGatePlan, normalizeSettings, applyProjectConfig, GATE_IDS,
  LEGACY_FLOW_GATES, CONTRACT_GATES, FLOW_GATES, inferFlow,
} = _internals

let passed = 0
function ok(cond, name, detail = '') {
  assert.ok(cond, name + (cond ? '' : `  ← ${detail}`))
  passed++
  console.log('  ok -', name)
}

const decl = (gates, id = 'skill:test') => ({
  sources: [{ id, gates: Object.fromEntries(gates.map((g) => [g, { on: true }])), reason: 'test' }],
  manual: {}, confirmed: true,
})
// shotTable 是 plan 的别名（v1.21），比较门集时统一折成 plan，避免同一道门算两次
const CANON = (ids) => ids.map((id) => (id === 'shotTable' ? 'plan' : id))
const onSet = (settings) => CANON(GATE_IDS.filter((id) => resolveGatePlan({ settings }).resolved[id] === true && id !== 'shotTable'))

// ---- 1. 基线 ----
console.log('# 1 缺省基线：契约门开 / 流程门关')
{
  const on = onSet({})
  ok(JSON.stringify(on) === JSON.stringify(Object.keys(CONTRACT_GATES)), '无声明 → 只有契约门', on.join(','))
  ok(GATE_IDS.filter((id) => FLOW_GATES.includes(id)).every((id) => !on.includes(id)), '所有流程门都关')
  ok(resolveGatePlan({ settings: {} }).source === 'baseline', '来源标为 baseline（不再是 flow）')
}

// ---- 2. 声明能表达旧画像 ----
console.log('# 2 gates.json 能表达旧 flow 画像的每一行')
{
  for (const [flow, gates] of Object.entries(LEGACY_FLOW_GATES)) {
    const on = onSet({ gates: decl(gates) })
    const want = Object.keys(CONTRACT_GATES).filter((id) => !gates.includes(id) || true)
    // 声明的门 ∪ 契约门 baseline（声明只覆盖提到的门）
    const expect = [...new Set([...Object.keys(CONTRACT_GATES), ...gates])].filter((id) => gates.includes(id) || CONTRACT_GATES[id])
    ok(JSON.stringify([...on].sort()) === JSON.stringify([...expect].sort()),
      `声明 ${flow} 那套门 → 得到同一组（${on.join(',')}）`, `期望 ${expect.join(',')}`)
  }
}

// ---- 3. 老项目迁移 ----
console.log('# 3 老项目迁移：flow 冻结成 inline 声明，门集逐位不变')
{
  // 删除前 resolveGatePlan 对这些 flow 实际解析出的门集（照 GATE_PROFILES + config 恒开）
  const before = {
    story: ['h3', 'plan', 'shot', 'config', 'approval'],
    series: ['h3', 'plan', 'shot', 'config', 'approval', 'production'],
    brand: ['h3', 'shot', 'config'],
    ecommerce: ['h3', 'shot', 'config'],
    free: ['h3', 'config'],
  }
  for (const [flow, want] of Object.entries(before)) {
    const norm = normalizeSettings({ flow }, { project: null, root: '' })
    const on = CANON(GATE_IDS.filter((id) => resolveGatePlan({ settings: norm }).resolved[id] === true && id !== 'capacity' && id !== 'shotTable'))
    const sorted = (a) => [...a].sort()
    ok(JSON.stringify(sorted(on)) === JSON.stringify(sorted(want)),
      `迁移 ${flow}：门集与删除前一致（${on.join(',')}）`, `期望 ${want.join(',')}`)
    ok(norm.gates.sources[0].id === `migrated:${flow}`, `${flow} 的声明来源标为 migrated:${flow}`)
  }
  // 未知 flow 值 → 按 free 处理，不炸
  const odd = normalizeSettings({ flow: '不存在的片型' }, { project: null, root: '' })
  ok(odd.gates.sources[0].id === 'migrated:free', '未知 flow 值 → 按 free 迁移（不静默丢门）')
}

// ---- 4. flow 字段消失 ----
console.log('# 4 flow 字段已删除')
{
  const norm = normalizeSettings({ flow: 'story' }, { project: null, root: '' })
  ok(norm.flow === undefined, 'settings 里不再有 flow')
  ok(typeof inferFlow === 'undefined', 'inferFlow 已删除（不再按结构猜片型）')
  // 已迁移过的项目再归一一次：不重复加声明（幂等）
  const again = normalizeSettings(norm, { project: null, root: '' })
  ok(again.gates.sources.length === 1, '迁移幂等：再归一一次仍只有一条声明')
}

// ---- 5. 写入口：flow 被忽略并告警 ----
console.log('# 5 applyProjectConfig 对 flow 的处理')
{
  const root2 = mkdtempSync(join(tmpdir(), 'svs-profile-w-'))
  mkdirSync(join(root2, 'canvas', 's1'), { recursive: true })
  try {
    const r = await applyProjectConfig(root2, 's1', { flow: 'story', aspectRatio: '9:16', mode: 'balanced' }, { source: 'agent' })
    ok(r.ok !== false, '写配置成功（不因 flow 失败）', JSON.stringify(r.error || ''))
    ok((r.settings?.flow) === undefined, '落盘的 settings 没有 flow')
    ok((r.warnings || []).some((w) => /flow 已.*移除/.test(w)), '对传入的 flow 给出移除告警', JSON.stringify(r.warnings || []))
    const md = r.card?.content || ''
    ok(!md.includes('片型 flow'), '配置卡不再有「片型 flow」行')
  } finally { rmSync(root2, { recursive: true, force: true }) }
}

console.log(`\n${passed} checks passed`)
