/**
 * scripts/smoke-shot-id.mjs —— 镜号：命名由 skill 决定，门只按 id 对账
 *
 * 设计立场（来自使用者原则）：
 *   **怎么命名是 skill 的事，门不决定命名。**
 *
 * 所以门不再假设 `S\d+`：
 *   - 镜头表「镜头编号」单元格原文就是镜号（只去时长后缀 `S03 / 5s` → `S03`）
 *   - 生成时可用 `shot_id` 显式声明，**命名完全自由**
 *   - 没传时退回两种兼容识别：表内镜号出现在标题里 / 老习惯的 `Sxx`
 *
 * 本测试同时锁住「兼容不回归」：老项目只写 `S01 片段` 仍然能被门认出来。
 */

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { apply, _internals } = await import('../lib/index.js')
const { parseShotTableContent, resolveShotId, normalizeShotId, shotIdFromCell } = _internals

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; return true }
  fail++
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`)
  return false
}
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `期望 ${JSON.stringify(want)} / 实际 ${JSON.stringify(got)}`)

console.log('[1] 镜号规范化：不校验格式')
{
  eq('S3 → S03（既有习惯归一）', normalizeShotId('S3'), 'S03')
  eq('s03 → S03（大小写归一）', normalizeShotId('s03'), 'S03')
  eq('S12b → S12B', normalizeShotId('S12b'), 'S12B')
  eq('E01-10 原样保留', normalizeShotId('E01-10'), 'E01-10')
  eq('镜头-12 原样保留', normalizeShotId('镜头-12'), '镜头-12')
  eq('A1 原样保留', normalizeShotId('A1'), 'A1')
  eq('空 → 空', normalizeShotId(''), '')
  eq('去时长后缀', shotIdFromCell('S03 / 5s'), 'S03')
  eq('去时长后缀（自由命名）', shotIdFromCell('E01-02a / 3s'), 'E01-02a')
}

console.log('[2] 镜头表：任意命名的行都能解析')
{
  const t1 = parseShotTableContent('| 镜头编号 | 镜头描述 | 音频与对白轨 |\n| --- | --- | --- |\n| E01-01 | 河岸 | 环境声 |\n| E01-02 | 船舱 | 台词 |\n')
  eq('E01 行被解析', t1?.shots.map((s) => s.shotId), ['E01-01', 'E01-02'])
  const t2 = parseShotTableContent('| 镜头编号 | 镜头描述 | 音频与对白轨 |\n| --- | --- | --- |\n| 镜头-12 | 河岸 | 环境声 |\n')
  eq('中文命名被解析', t2?.shots.map((s) => s.shotId), ['镜头-12'])
  const t3 = parseShotTableContent('| 镜头编号 | 镜头描述 | 音频与对白轨 |\n| --- | --- | --- |\n| S03 / 5s | 河岸 | 环境声 |\n')
  eq('老格式仍归一', t3?.shots.map((s) => s.shotId), ['S03'])
  eq('缺音频列 → 不认作镜头表', parseShotTableContent('| 镜头编号 | 描述 |\n| --- | --- |\n| S01 | x |\n'), null)
}

console.log('[3] resolveShotId：三条来源与优先级')
{
  const plan = { shots: [{ shotId: 'E01-01' }, { shotId: 'E01-02' }] }
  eq('显式 shot_id 优先', resolveShotId({ title: '随便起名', explicit: 'E01-02', plan }), 'E01-02')
  eq('表内镜号出现在标题里（任意格式）', resolveShotId({ title: 'E01-01 河岸开场', plan }), 'E01-01')
  eq('长 id 优先，S1 不吃掉 S10', resolveShotId({ title: 'S10 镜头', plan: { shots: [{ shotId: 'S1' }, { shotId: 'S10' }] } }), 'S10')
  eq('兼容：老习惯 Sxx（表里没有也能认出）', resolveShotId({ title: 'S07 片段', plan: { shots: [] } }), 'S07')
  eq('无法判断 → 空（调用方按无镜号放行）', resolveShotId({ title: '河岸第一个镜头', plan }), '')
  ok('空的显式值不覆盖后面的来源', resolveShotId({ title: 'S05 x', explicit: '', plan: { shots: [] } }) === 'S05')
}

// ---- 端到端：真的跑一遍 pre-execute 门 ----
async function runGates(caseDef) {
  const root = mkdtempSync(join(tmpdir(), 'svs-shotid-'))
  const SID = 'shotid'
  mkdirSync(join(root, 'canvas', SID), { recursive: true })
  writeFileSync(join(root, 'canvas', SID, 'project.json'), JSON.stringify({
    schemaVersion: 1,
    sessionId: SID,
    settings: { aspectRatio: '9:16', flow: 'story', shotGate: 'off', mode: 'fast', configured: true },
    nodes: [
      { id: 'cfg', kind: 'text', title: '项目配置（STEP 0）', content: 'x', group: '项目配置', status: 'ready', order: 0, params: { configCard: true } },
      ...(caseDef.nodes || []),
    ],
  }, null, 2))

  const listeners = []
  const reg = []
  const ws = { id: 'w', path: root, sessionIds: [SID] }
  process.env.DSH_SVS_SKILL_INSTALL = 'off'
  process.env.DSH_SVS_SKILL_QUIET = 'on'
  apply({
    webServer: { register: () => () => {} },
    tools: { register: (t) => { reg.push(t); return () => {} } },
    systemPrompt: { section: () => () => {} },
    workspaceRegistry: { get: () => ws, list: () => [ws] },
    on: (ev, fn, opts) => { if (ev === 'tools/pre-execute') listeners.push({ fn, opts: opts || {} }); return () => {} },
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  })
  const order = [...listeners.filter((l) => l.opts.prepend).reverse(), ...listeners.filter((l) => !l.opts.prepend)]
  const args = {
    sessionId: SID, type: 'r2v', tier: 'fast', title: caseDef.title, length: 124, persist_prompt: false,
    prompt: 'subject_definitions: A.\nsummary: B.\nretention_analysis: C.\ndetailed_description: D.\noverall_soundscape: E.\nnon_diegetic_music: F.',
    ...(caseDef.shotId ? { shot_id: caseDef.shotId } : {}),
  }
  const exec = { name: 'comfy_generate_video', arguments: args, agent: { id: SID, session: { id: SID, meta: { cwd: root } } } }
  let i = 0
  const next = async () => {
    if (i >= order.length) return { kind: 'allow' }
    const { fn } = order[i++]
    try { return await fn(exec, next) } catch (e) { return { kind: 'allow', thrown: String(e?.message || e) } }
  }
  const d = await next()
  return { denied: d?.kind === 'deny', reason: String(d?.reason || '') }
}

const TABLE_E01 = {
  id: 't-e01', kind: 'table', title: '镜头表', group: 'shot table', status: 'ready', order: 1,
  content: '| 镜头编号 | 镜头描述 | 音频与对白轨 |\n| --- | --- | --- |\n| E01-01 | 河岸 | 环境声 |\n',
}

console.log('[4] 端到端：E01 命名的项目获得**同等**保护')
{
  const a = await runGates({ nodes: [TABLE_E01], title: 'E01-01 片段' })
  ok('E01 表 + E01 标题 → 命中镜头表门（不再静默跳过）', a.denied && /镜头表/.test(a.reason), a.reason.slice(0, 120))

  const b = await runGates({ nodes: [TABLE_E01], title: '河岸第一个镜头·片段', shotId: 'E01-01' })
  ok('完全自由的标题 + 显式 shot_id → 同样命中', b.denied && /镜头表/.test(b.reason), b.reason.slice(0, 120))

  const c = await runGates({ nodes: [TABLE_E01], title: '随便起名', shotId: 'E01-99' })
  ok('显式 shot_id 不在表里 → 明确拒绝', c.denied && /没有 E01-99/.test(c.reason), c.reason.slice(0, 120))

  const d = await runGates({ nodes: [TABLE_E01], title: '没有对应行也没有镜号的片段' })
  ok('既无镜号也无匹配 → 放行（试镜/单条生成不该被拦）', d.denied === false, d.reason.slice(0, 120))
}

console.log('[5] 兼容：老 Sxx 项目零回归')
{
  const TABLE_S = {
    id: 't-s', kind: 'table', title: '镜头表', group: 'shot table', status: 'ready', order: 1,
    content: '| 镜头编号 | 镜头描述 | 音频与对白轨 |\n| --- | --- | --- |\n| S01 | 河岸 | 环境声 |\n',
  }
  const a = await runGates({ nodes: [TABLE_S], title: 'S01 片段' })
  ok('S01 标题仍被镜头表门认出来', a.denied && /镜头表/.test(a.reason), a.reason.slice(0, 120))
  const b = await runGates({ nodes: [TABLE_S], title: 'S02 片段' })
  ok('S02（表里没有）仍被明确拒绝', b.denied && /没有 S02/.test(b.reason), b.reason.slice(0, 120))
}

console.log('[6] 工具契约暴露 shot_id')
{
  const tools = _internals.makeTools()
  for (const name of ['comfy_generate_video', 'comfy_render']) {
    const t = tools.find((x) => x.name === name)
    ok(`${name} 暴露 shot_id`, Boolean(t?.parameters?.properties?.shot_id))
    ok(`${name} 的 shot_id 不是必填（缺省走兼容识别）`, !(t?.parameters?.required || []).includes('shot_id'))
  }
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
