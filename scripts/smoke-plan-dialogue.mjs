/**
 * scripts/smoke-plan-dialogue.mjs —— 镜头表门的台词/字幕/声线判定（用真实会话里的表格行）
 *
 * 背景：session-388ff2a7 里镜头表门连拒 4 次，其中 3 次是误判，代价是 agent 把
 * 「无语（…）」「成片统一叠加」这类**备注**整段塞进了提示词（并把 promptContract 设成
 * free 放弃 H3 结构）——门逼着产出降级。本测试用法庭证据里的原始表格行锁住修正：
 *
 *   1. `声线参考: none（text-only，不锁声线）` → 括号注释不该让它变成"有真声线参考"
 *   2. `对白: 无语（…台词与字幕成片统一叠加）` → 备注型内容不该被要求逐字进 prompt
 *   3. `字幕: 成片统一叠加` → 同上
 *   4. 带说话人名的多句台词 → 剥人名 + **逐句**对账（整段匹配永远不成立，因为
 *      每句各自在一个 <d> 块里）
 *   5. 真缺一句时**仍要拒**（不能把门改松成橡皮章）
 */

import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { apply, _internals } = await import('../lib/index.js')
const { parseShotTableContent, isNoneRef, planDialogueForCheck, missingDialogueSegments, normForMatch } = _internals

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; return true }
  fail++
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`)
  return false
}
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `期望 ${JSON.stringify(want)} / 实际 ${JSON.stringify(got)}`)

// ---- 真实会话里的表格（原样抄自 session-388ff2a7 的「七列镜头表」节点）----
const TABLE = [
  '| 镜头编号 | 时长 | 景别/机位 | 镜头描述 | 音频与对白轨 | 续接 | 参考锚点 |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| S01 | 5s | 大远景→缓推，低机位仰拍殿廊 | 月夜荒寺，宁采臣负笈穿过荒草石径走向殿中 | '
    + '模式: dialogue<br>对白: 宁采臣：（无台词，只有旁白）<br>口型: 无（旁白画外）<br>声线参考: none（text-only，不锁声线）<br>音效: 夜风、竹叶<br>BGM: 低音弦乐渐入<br>字幕: 宁采臣，浙人，性慷爽，隅自重。 | 独立 | 角色卡：宁采臣 |',
  '| S02 | 8s | 中景，门内外正反打 | 烛光小舍里宁采臣独坐读书 | '
    + '模式: dialogue<br>对白: 无语（本镜只保留表演与呼吸声，台词与字幕成片统一叠加）<br>口型: 无<br>声线参考: none<br>音效: 木门吱呀<br>BGM: 无<br>字幕: 成片统一叠加 | 独立 | 角色卡：聂小倩 |',
  '| S03 | 6s | 中景，对坐 | 两人对坐 | '
    + '模式: dialogue<br>对白: 宁采臣：卿防物议，我畏人言。 / 聂小倩：月夜不寐，愿修燕好。<br>声线参考: voice:nq<br>字幕: （无） | 独立 | 角色卡：宁采臣、聂小倩 |',
].join('\n')

console.log('[1] 解析：真实表格行')
const plan = parseShotTableContent(TABLE)
ok('表格可解析', Boolean(plan), 'null')
const byId = Object.fromEntries((plan?.shots || []).map((s) => [s.shotId, s]))

console.log('[2] 声线：括号注释不该被当成真声线参考')
{
  const s01 = byId.S01
  ok('单元格确实带注释', /不锁声线/.test(s01.voiceRef), s01.voiceRef)
  ok('isNoneRef 容忍括号注释', isNoneRef('none（text-only，不锁声线）') === true)
  ok('裸 none 仍认', isNoneRef('none') === true)
  ok('真空线不认', isNoneRef('voice:nq') === false)
  ok('空串认', isNoneRef('') === true)
}

console.log('[3] 台词：备注型内容不该要求逐字进 prompt')
{
  eq('S01「（无台词，只有旁白）」→ 不可对账', byId.S01.dialogueCheckable, false)
  eq('S02「无语（…统一叠加）」→ 不可对账', byId.S02.dialogueCheckable, false)
  eq('S02 字幕「成片统一叠加」→ 不可对账', byId.S02.subtitleCheckable, false)
  eq('S03 真台词 → 可对账', byId.S03.dialogueCheckable, true)
  eq('S03 字幕「（无）」→ 不可对账', byId.S03.subtitleCheckable, false)
  // 剥掉说话人名
  ok('S03 台词里没有人名', !/宁采臣|聂小倩/.test(byId.S03.dialogue), byId.S03.dialogue)
  ok('S03 台词只剩要说的话', /卿防物议/.test(byId.S03.dialogue) && /月夜不寐/.test(byId.S03.dialogue))
}

console.log('[4] 逐句对账（整段匹配永远不会成立，因为每句各在一个 <d> 块里）')
{
  const pn = normForMatch('他说 (S1)：<d>[Chinese] 卿防物议，我畏人言。</d> 她说 (S2)：<d>[Chinese] 月夜不寐，愿修燕好。</d>')
  eq('两句都在 → 无缺失', missingDialogueSegments(pn, byId.S03.dialogue), [])
  const pn2 = normForMatch('<d>[Chinese] 卿防物议，我畏人言。</d>')
  ok('少一句 → 点出缺的那句', missingDialogueSegments(pn2, byId.S03.dialogue).join('|').includes('月夜不寐'))
}

// ---- 端到端：真跑 pre-execute 门 ----
function makeProject(tableRows) {
  const root = mkdtempSync(join(tmpdir(), 'svs-dlg-'))
  const SID = 'dlg'
  mkdirSync(join(root, 'canvas', SID), { recursive: true })
  writeFileSync(join(root, 'canvas', SID, 'project.json'), JSON.stringify({
    schemaVersion: 1,
    sessionId: SID,
    settings: {
      aspectRatio: '9:16', configured: true, shotGate: 'off', mode: 'fast',
      promptContract: 'free', subtitles: 'none',
      // 本测试只验镜头表门的台词/字幕/声线判定：
      // v1.21（决策 D1）下 plan 门默认关，必须显式打开；approval/config 显式关掉。
      gates: {
        sources: [{ id: 'skill:test', reason: 'test', gates: { plan: { on: true }, approval: { on: false }, config: { on: false } } }],
        manual: {}, confirmed: true,
      },
    },
    nodes: [
      { id: 'cfg', kind: 'text', title: '项目配置（STEP 0）', content: 'x', group: '项目配置', status: 'ready', order: 0, params: { configCard: true } },
      { id: 'tbl', kind: 'table', title: '七列镜头表', content: tableRows, group: '镜头表', status: 'ready', order: 1 },
    ],
    approvals: {
      shotTable: { at: Date.now(), by: 'user', nodeIds: ['tbl'], nodeAsks: { tbl: { at: Date.now(), answered: true } } },
    },
  }, null, 2))
  return { root, SID }
}

async function runGate(caseDef) {
  const { root, SID } = makeProject(caseDef.table || TABLE)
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
    sessionId: SID, workspaceId: 'w', type: 'r2v', tier: 'fast', length: 120,
    shot_id: caseDef.shotId, title: `${caseDef.shotId} 片段`, prompt: caseDef.prompt,
    persist_prompt: false, ...(caseDef.extra || {}),
  }
  const exec = { name: 'comfy_generate_video', arguments: args, agent: { id: SID, session: { id: SID, meta: { cwd: root } } } }
  let i = 0
  const next = async () => {
    if (i >= order.length) return { kind: 'allow' }
    const { fn } = order[i++]
    try { return await fn(exec, next) } catch { return { kind: 'allow' } }
  }
  const d = await next()
  return { denied: d?.kind === 'deny', reason: String(d?.reason || '') }
}

const P = '写实电影感，夜景，低饱和。'

console.log('[5] 端到端：这些曾经被误拒的调用，现在应当放行')
{
  const a = await runGate({ shotId: 'S01', prompt: `${P} 画外音旁白。` })
  ok('S01 声线参考带注释 → 放行（此前被误拒）', a.denied === false, a.reason.slice(0, 120))

  const b = await runGate({ shotId: 'S02', prompt: `${P} 烛光；只留呼吸与门声。` })
  ok('S02「无语」备注 → 放行（此前被误拒）', b.denied === false, b.reason.slice(0, 120))

  const c = await runGate({
    shotId: 'S03', extra: { audio_ref_nodes: ['dummy-node'] },
    prompt: `${P} 他说 (S1) 语气克制：<d>[Chinese] 卿防物议，我畏人言。</d> 她说 (S2)：<d>[Chinese] 月夜不寐，愿修燕好。</d>`,
  })
  ok('S03 多句台词逐句进 <d> → 放行（此前因整段匹配被误拒）', c.denied === false, c.reason.slice(0, 140))
}

console.log('[6] 门没有变松：真缺台词时仍然拒')
{
  const a = await runGate({ shotId: 'S03', extra: { audio_ref_nodes: ['dummy-node'] }, prompt: `${P} 两人对坐，沉默。<d>[Chinese] 卿防物议，我畏人言。</d>` })
  ok('少一句台词 → 拒', a.denied === true, '放行了，门被改松了')
  ok('  拒绝理由点出缺的那句', /月夜不寐/.test(a.reason), a.reason.slice(0, 140))

  const b = await runGate({ shotId: 'S03', extra: { audio_ref_nodes: ['dummy-node'] }, prompt: `${P} 两人对坐，沉默。` })
  ok('一句都没有 → 拒', b.denied === true)
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
