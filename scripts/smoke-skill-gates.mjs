/**
 * scripts/smoke-skill-gates.mjs —— skill 声明式门控（阶段 2）
 *
 * 验证三件事：
 *   1. 声明文件的校验从严：未知门 id / 缺 reason / on 非布尔 / schemaVersion 不符 → 一律拒绝
 *   2. 采纳流程：gatesFromSkill → confirmed:false → 首个生成被拒一次 → gatesConfirmed 后放行
 *   3. 外部 skill 零误伤：关掉 config 门后，**没有配置卡、没有镜头表、flow 不设**也能生成
 *      同时验证「允许加严」：flow=free 下用声明打开 approval 门，它真的生效
 */

import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { apply, _internals } = await import('../lib/index.js')
const { validateGatesDeclaration, readSkillGates, resolveGatePlan } = _internals

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; return true }
  fail++
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`)
  return false
}
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `期望 ${JSON.stringify(want)} / 实际 ${JSON.stringify(got)}`)

// v1.21（决策 D1）：基线只有契约门（h3 / capacity）是开的，关流程门不再算"净损失"。
// 要触发「未确认先拒一次」的机制，声明必须关掉一道**契约门**——demo 关掉 capacity。
const VALID = {
  schemaVersion: 1,
  gates: { h3: { on: true, contract: 'minimax-h3-i2va' }, capacity: { on: false }, plan: { on: false }, config: { on: false } },
  reason: '自带质量门',
}

console.log('[1] 声明校验：故意从严')
{
  ok('合法声明通过', validateGatesDeclaration(VALID).ok)
  ok('未知门 id 被拒', (() => { const r = validateGatesDeclaration({ ...VALID, gates: { plna: { on: false } } }); return !r.ok && /未知门 id/.test(r.error) })())
  ok('缺 reason 被拒', (() => { const r = validateGatesDeclaration({ ...VALID, reason: '' }); return !r.ok && /reason/.test(r.error) })())
  ok('on 写成字符串被拒', (() => { const r = validateGatesDeclaration({ ...VALID, gates: { plan: { on: 'false' } } }); return !r.ok && /布尔/.test(r.error) })())
  ok('schemaVersion 不符被拒', (() => { const r = validateGatesDeclaration({ ...VALID, schemaVersion: 2 }); return !r.ok && /schemaVersion/.test(r.error) })())
  ok('空 gates 被拒', (() => { const r = validateGatesDeclaration({ ...VALID, gates: {} }); return !r.ok })())
  ok('非对象被拒', !validateGatesDeclaration('x').ok)
}

// ---- 端到端夹具 ----
const ROOT = mkdtempSync(join(tmpdir(), 'svs-skill-gates-'))
const SID = 'g'
mkdirSync(join(ROOT, 'canvas', SID), { recursive: true })
mkdirSync(join(ROOT, 'skills', 'demo-skill'), { recursive: true })
writeFileSync(join(ROOT, 'skills', 'demo-skill', 'gates.json'), JSON.stringify(VALID, null, 2))
writeFileSync(join(ROOT, 'canvas', SID, 'project.json'), JSON.stringify({
  schemaVersion: 1, sessionId: SID, settings: {}, nodes: [],
}, null, 2))

console.log('[2] 工作区里的 gates.json 可读')
{
  const r = readSkillGates('demo-skill', ROOT)
  ok('读到并校验通过', r.ok, r.error)
  eq('reason 带出来', r.reason, '自带质量门')
  ok('带内容哈希', /^sha256:[0-9a-f]{16}$/.test(r.hash || ''), r.hash)
  ok('找不到的 skill → 明确报错', (() => { const x = readSkillGates('no-such-skill', ROOT); return !x.ok && /找不到/.test(x.error) })())
  ok('路径穿越被挡（不读任意文件）', (() => { const x = readSkillGates('../../etc', ROOT); return !x.ok })())
}

const listeners = []
const registered = []
const ws = { id: 'w', path: ROOT, sessionIds: [SID] }
process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_QUIET = 'on'
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { registered.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ws, list: () => [ws] },
  on: (ev, fn, opts) => { if (ev === 'tools/pre-execute') listeners.push({ fn, opts: opts || {} }); return () => {} },
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(registered.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ROOT } } } }
const call = (n, a) => T[n].execute({ sessionId: SID, workspaceId: 'w', ...a }, exec)

async function runGates(tool, args) {
  const order = [...listeners.filter((l) => l.opts.prepend).reverse(), ...listeners.filter((l) => !l.opts.prepend)]
  const e = { name: tool, arguments: { sessionId: SID, workspaceId: 'w', ...args }, agent: exec.agent }
  let i = 0
  const next = async () => {
    if (i >= order.length) return { kind: 'allow' }
    const { fn } = order[i++]
    try { return await fn(e, next) } catch { return { kind: 'allow' } }
  }
  return next()
}

const VALID_PROMPT = 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\n'
  + 'integrated_multimodal_description:\n[Shot 1] a scene\noverall_soundscape: wind\nnon_diegetic_music: strings'
const genArgs = (extra = {}) => ({
  type: 'r2v', tier: 'fast', title: '完全自由的命名·片段', length: 124, prompt: VALID_PROMPT, ...extra,
})

console.log('[3] 采纳 → 未确认被拒 → 确认后放行')
{
  const adopt = await call('canvas_set_state', { gatesFromSkill: 'demo-skill' })
  ok('采纳成功', adopt.ok === true, adopt.error)
  const st = await call('canvas_get_state', {})
  eq('source 记成 skill:demo-skill', st.gates.source, 'skill:demo-skill')
  eq('默认未确认', st.gates.confirmed, false)
  eq('解析结果与声明一致', [st.gates.resolved.h3, st.gates.resolved.capacity, st.gates.resolved.plan, st.gates.resolved.config], [true, false, false, false])
  eq('h3.contract 合并进 video.promptContract', st.settings.video.promptContract, 'minimax-h3-i2va')

  const g1 = await runGates('comfy_generate_video', genArgs())
  ok('未确认时首个生成被拒', g1.kind === 'deny', g1.kind)
  ok('拒绝文案给出可执行步骤（ask → gatesConfirmed）',
    /ask_user_question/.test(g1.reason) && /gatesConfirmed/.test(g1.reason), g1.reason?.slice(0, 120))
  ok('拒绝文案列出开/关清单与理由',
    /开 \d+ 道/.test(g1.reason) && /随身质量门|自带质量门/.test(g1.reason), g1.reason?.slice(0, 160))

  await call('canvas_set_state', { gatesConfirmed: true })
  eq('确认后回读 confirmed=true', (await call('canvas_get_state', {})).gates.confirmed, true)
  const g2 = await runGates('comfy_generate_video', genArgs())
  ok('确认后放行：无配置卡 / 无镜头表 / flow 不设 也能生成', g2.kind !== 'deny', g2.reason?.slice(0, 120))
}

console.log('[4] 允许加严：用声明打开基线里关着的 approval 门')
{
  const r = await call('canvas_set_state', {
    gatePlan: { schemaVersion: 1, gates: { approval: { on: true }, config: { on: false } }, reason: '我要借用批准门' },
    gatesConfirmed: true,
  })
  ok('内联声明被接受', r.ok === true, r.error)
  // approval 门只在「有资产卡 / 镜头表 / 片段」时才有东西可查——空项目它会放行。
  // 所以先放一张角色卡进画布，才能证明门是真的开着的。
  const { readFileSync, writeFileSync: wf } = await import('node:fs')
  const pj = JSON.parse(readFileSync(join(ROOT, 'canvas', SID, 'project.json'), 'utf8'))
  pj.nodes = [...(pj.nodes || []), {
    id: 'card1', kind: 'image', title: '主角卡', group: 'character cards', status: 'ready', order: 1,
    media: 'canvas/g/x.png', params: { character: 'Mia', cardVariant: 'single' },
  }]
  wf(join(ROOT, 'canvas', SID, 'project.json'), JSON.stringify(pj, null, 2))
  // 批准门要「有镜号」才介入（无镜号的试镜片段它本就该放行），所以这里显式给 shot_id
  const g = await runGates('comfy_generate_video', genArgs({ shot_id: 'S01' }))
  ok('approval 门真的生效（被拒）', g.kind === 'deny' && /批准/.test(g.reason), g.reason?.slice(0, 120))

  const plan = resolveGatePlan({ settings: (await call('canvas_get_state', {})).settings })
  eq('解析结果显示主动打开的 approval', plan.resolved.approval, true)
  // 已采纳 demo-skill，再叠加 inline 声明 → 两个来源，source 汇总为 'skills'
  eq('多来源时 source 汇总为 skills', plan.source, 'skills')
  eq('两份声明个都在 sources 里', plan.sources.map((x) => x.id).sort(), ['inline', 'skill:demo-skill'])
}

console.log('[5] 多 skill 冲突：以严格的为准')
{
  // 现状：demo-skill 说 plan 关、inline 说 approval 开。再叠一份「plan 开」的声明。
  await call('canvas_set_state', {
    gatePlan: { schemaVersion: 1, gates: { plan: { on: true }, shot: { on: true } }, reason: '另一套 skill 需要镜头表与自检' },
    gatesConfirmed: true,
  })
  const st = await call('canvas_get_state', {})
  const plan = resolveGatePlan({ settings: st.settings })
  eq('plan：一方关一方开 → 取开（严格）', plan.resolved.plan, true)
  // 同 id 的声明是**覆盖**（gatePlan 用固定 id 'inline'）：第一次 inline 说的 approval 已被替换。
  // 而 demo-skill 没提 approval → 回落到常量基线；基线不开 approval。
  eq('没人声明、画像也不开的门 → 关（approval）', plan.resolved.approval, false)
  eq('config：两份声明都说关 → 关', plan.resolved.config, false)
  eq('shot：后一份说开 → 开', plan.resolved.shot, true)
  ok('sources 记下了全部来源', plan.sources.length >= 2, JSON.stringify(plan.sources.map((x) => x.id)))

  // 用户手动开关优先级最高：在项目配置卡里把 plan 关掉
  await call('canvas_set_state', { gateOverrides: { plan: false }, gatesConfirmed: true })
  const st2 = await call('canvas_get_state', {})
  eq('手动关掉后 plan = 关（压过声明）', resolveGatePlan({ settings: st2.settings }).resolved.plan, false)
  eq('手动开关被记下来', st2.gates.manual.plan, false)
  // 清除手动设置 → 回到声明合并结果
  await call('canvas_set_state', { gateOverrides: { plan: null }, gatesConfirmed: true })
  const st3 = await call('canvas_get_state', {})
  eq('清除手动后回到声明合并结果（开）', resolveGatePlan({ settings: st3.settings }).resolved.plan, true)
}

console.log('[6] 非法声明不落盘')
{
  const before = (await call('canvas_get_state', {})).gates.resolved
  const bad = await call('canvas_set_state', { gatePlan: { schemaVersion: 1, gates: { nope: { on: false } }, reason: 'x' } })
  ok('未知门 id 被拒', bad.ok === false && /未知门 id/.test(bad.error || ''), bad.error)
  const after = (await call('canvas_get_state', {})).gates.resolved
  eq('拒绝后配置没被改动', after, before)
}


console.log('[7] 真实外部 skill 数据：完全自由的命名也能过（Phase 4 门测试证）')
{
  const SB = '/Users/seiue/Workspace/shuohao-skills/skills/novel-storyboard/examples/渡口-storyboard.json'
  const { existsSync, readFileSync } = await import('node:fs')
  if (!existsSync(SB)) {
    console.log('  （跳过：没找到 shuohao 的分镜样例）')
  } else {
    const sb = JSON.parse(readFileSync(SB, 'utf8'))
    const seg = sb.episodes[0].segments.find((x) => x.id === 'E01-10') || sb.episodes[0].segments.at(-1)
    // 全新项目：无配置卡、无镜头表、flow 不设 —— 外部 skill 的典型起点
    const R2 = mkdtempSync(join(tmpdir(), 'svs-ext-'))
    const S2 = 'ext'
    mkdirSync(join(R2, 'canvas', S2), { recursive: true })
    mkdirSync(join(R2, 'skills', 'novel-storyboard'), { recursive: true })
    // 优先用**真实仓库里那份** gates.json（如果存在），否则退回合成声明。
    // 这样测的是「随 skill 分发的那份声明」，不是测试自己编的。
    const REAL = '/Users/seiue/Workspace/shuohao-skills/skills/novel-storyboard/gates.json'
    if (existsSync(REAL)) {
      writeFileSync(join(R2, 'skills', 'novel-storyboard', 'gates.json'), readFileSync(REAL))
      console.log('  （使用 shuohao 仓库里真实的 gates.json）')
    } else {
      writeFileSync(join(R2, 'skills', 'novel-storyboard', 'gates.json'), JSON.stringify({
        schemaVersion: 1,
        gates: {
          h3: { on: true, contract: 'minimax-h3-i2va' },
          plan: { on: false }, shot: { on: false }, config: { on: false },
          approval: { on: false }, production: { on: false },
        },
        reason: 'novel-storyboard 自带 18 道质量门',
      }, null, 2))
    }
    writeFileSync(join(R2, 'canvas', S2, 'project.json'), JSON.stringify({ schemaVersion: 1, sessionId: S2, settings: {}, nodes: [] }, null, 2))

    const L2 = [], REG2 = []
    const ws2 = { id: 'w2', path: R2, sessionIds: [S2] }
    apply({
      webServer: { register: () => () => {} },
      tools: { register: (t) => { REG2.push(t); return () => {} } },
      systemPrompt: { section: () => () => {} },
      workspaceRegistry: { get: () => ws2, list: () => [ws2] },
      on: (ev, fn, opts) => { if (ev === 'tools/pre-execute') L2.push({ fn, opts: opts || {} }); return () => {} },
      effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
    })
    const T2 = Object.fromEntries(REG2.map((t) => [t.name, t]))
    const e2 = { agent: { id: S2, session: { id: S2, meta: { cwd: R2 } } } }
    const c2 = (n, a) => T2[n].execute({ sessionId: S2, workspaceId: 'w2', ...a }, e2)
    const run2 = async (tool, args) => {
      const order = [...L2.filter((l) => l.opts.prepend).reverse(), ...L2.filter((l) => !l.opts.prepend)]
      const e = { name: tool, arguments: { sessionId: S2, workspaceId: 'w2', ...args }, agent: e2.agent }
      let i = 0
      const next = async () => {
        if (i >= order.length) return { kind: 'allow' }
        const { fn } = order[i++]
        try { return await fn(e, next) } catch { return { kind: 'allow' } }
      }
      return next()
    }

    const adopt = await c2('canvas_set_state', { gatesFromSkill: 'novel-storyboard' })
    ok('采纳外部 skill 的声明', adopt.ok === true, adopt.error)
    await c2('canvas_set_state', { gatesConfirmed: true })

    // 段时长 → 帧数（渡口 E01-10 = 8s = 192 帧，落在 5+17k 网格）
    const secs = seg.cuts.reduce((a, c) => a + c.seconds, 0)
    const frames = Math.round(secs * 24)
    const g = await run2('comfy_generate_video', {
      type: 'r2v', tier: 'fast', length: frames,
      title: `${seg.id} 片段`,          // 「E01-10 片段」——插件不认识的命名
      prompt: seg.h3Prompt,            // 三段式 + 对齐指令（i2va 契约）
    })
    ok(`真实《渡口》${seg.id}（${frames} 帧）+ 自由命名 → 全部流程门放行`,
      g.kind !== 'deny', String(g.reason || '').slice(0, 160))
    ok('  且 H3 契约门仍然在工作（不是被关掉才过的）',
      (await c2('canvas_get_state', {})).gates.resolved.h3 === true)

    // 反证：把契约声明成 ref2va，同一份三段式 prompt 就该被拒
    await c2('canvas_set_state', {
      gatePlan: { schemaVersion: 1, reason: '反证', gates: { h3: { on: true, contract: 'minimax-h3-ref2va' }, config: { on: false } } },
      gatesConfirmed: true,
    })
    const bad = await run2('comfy_generate_video', {
      type: 'r2v', tier: 'fast', length: frames, title: `${seg.id} 片段`, prompt: seg.h3Prompt,
    })
    ok('  反证：契约写错时同一份 prompt 被 H3 门拒（证明门真的在跑）',
      bad.kind === 'deny' && /契约/.test(bad.reason), String(bad.reason || '').slice(0, 120))
  }
}


console.log('[8] 自带 skill 的 gates.json 必须存在、合法、七份一致（v1.21：改挂 shuohao 管线）')
{
  // v1.21：自带 skill 换成 shuohao 管线（skills/FORK.md）。
  // 原断言是「N 家片型 skill 的声明与 flow 画像一致」——flow 画像已由决策 D1 整体删除，
  // 且 shuohao 的 gates.json 是**七份逐字相同**的共享声明（上游设计，note 字段自述"共用同一份"）。
  // 现在的意图换成：① 七份都在、都合法 ② 七份逐字一致（防某一份被单独改坏，会让门集随加载顺序漂）
  // ③ 所有自带 gates.json 的声明都能被 resolveGatePlan 吃下且不静默失败。
  const { readFileSync: rf, existsSync: ex } = await import('node:fs')
  const { join: jn } = await import('node:path')
  const here = new URL('..', import.meta.url).pathname
  const pipeline = ['novel-outline', 'novel-characters', 'novel-art', 'novel-script', 'novel-staging', 'novel-storyboard', 'character-refs']
  // 逐字一致只比对 `gates` 与 `note`：`reason` 是逐 skill 写的（每份解释自己为什么关这些门），
  // 本来就不该相同。真正必须一致的是「开哪些门 / 关哪些门」——那才是"门集随加载顺序漂"的源头。
  const texts = new Map()
  for (const skill of pipeline) {
    const file = jn(here, 'skills', skill, 'gates.json')
    if (!ex(file)) { ok(`${skill} 有 gates.json`, false, '缺失'); continue }
    const raw = rf(file, 'utf8')
    const parsed = JSON.parse(raw)
    texts.set(skill, `${JSON.stringify(parsed.gates)}\n${String(parsed.note || '')}`)
    const v = validateGatesDeclaration(JSON.parse(raw))
    ok(`${skill} 的 gates.json 合法`, v.ok, v.error)
    if (!v.ok) continue
    const plan = resolveGatePlan({ settings: { gates: { sources: [{ id: `skill:${skill}`, gates: v.gates, reason: v.reason }], manual: {}, confirmed: true } } })
    ok(`${skill} 的声明被 resolveGatePlan 正常解析`, plan.sources.length === 1 && plan.params !== null, JSON.stringify(plan.resolved))
  }
  if (texts.size) {
    const [first, ...rest] = [...texts.entries()]
    const drift = rest.filter(([, t]) => t !== first[1]).map(([n]) => n)
    ok(`七份 gates.json 的门集与 note 一致（reason 逐份不同是设计如此；防单份改坏让门集随加载顺序漂）`, drift.length === 0,
      drift.length ? `与 ${first[0]} 不一致：${drift.join(', ')}` : '')
  }
  // 没有声明门集的 skill 不该带 gates.json（带一份会覆盖宿主项目的门策略）
  for (const skill of ['skill-dryrun-debugger']) {
    ok(`${skill} 不带 gates.json`, !ex(jn(here, 'skills', skill, 'gates.json')))
  }
}


console.log('[9] 插件到底会不会「自动」读 skill 的门设定？（核实结论）')
{
  // 造一个独立工作区：skills/demo-x/gates.json 存在，但**不调用 gatesFromSkill**
  const R3 = mkdtempSync(join(tmpdir(), 'svs-auto-'))
  const S3 = 'auto'
  mkdirSync(join(R3, 'canvas', S3), { recursive: true })
  mkdirSync(join(R3, 'skills', 'demo-x'), { recursive: true })
  writeFileSync(join(R3, 'skills', 'demo-x', 'gates.json'), JSON.stringify({
    schemaVersion: 1,
    gates: { h3: { on: true, contract: 'minimax-h3-i2va' }, plan: { on: false }, config: { on: false } },
    reason: '这是一份**明确关掉 plan/config** 的声明，用来证明「不采纳就不生效」',
  }, null, 2))
  writeFileSync(join(R3, 'canvas', S3, 'project.json'), JSON.stringify({
    schemaVersion: 1, sessionId: S3, settings: { configured: false }, nodes: [],
  }, null, 2))

  const L3 = [], REG3 = []
  const ws3 = { id: 'w3', path: R3, sessionIds: [S3] }
  apply({
    webServer: { register: () => () => {} },
    tools: { register: (t) => { REG3.push(t); return () => {} } },
    systemPrompt: { section: () => () => {} },
    workspaceRegistry: { get: () => ws3, list: () => [ws3] },
    on: (ev, fn, opts) => { if (ev === 'tools/pre-execute') L3.push({ fn, opts: opts || {} }); return () => {} },
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  })
  const T3 = Object.fromEntries(REG3.map((t) => [t.name, t]))
  const e3 = { agent: { id: S3, session: { id: S3, meta: { cwd: R3 } } } }
  const c3 = (n, a) => T3[n].execute({ sessionId: S3, workspaceId: 'w3', ...a }, e3)
  const run3 = async (tool, args) => {
    const order = [...L3.filter((l) => l.opts.prepend).reverse(), ...L3.filter((l) => !l.opts.prepend)]
    const e = { name: tool, arguments: { sessionId: S3, workspaceId: 'w3', ...args }, agent: e3.agent }
    let i = 0
    const next = async () => {
      if (i >= order.length) return { kind: 'allow' }
      const { fn } = order[i++]
      try { return await fn(e, next) } catch { return { kind: 'allow' } }
    }
    return next()
  }

  // (a) 工作区里**有** gates.json，但没采纳 → 仍按常量基线（契约门开、流程门关）
  //     v1.21：flow 画像已删除，所以这里是 baseline 而不是 flow:story。
  const before = await c3('canvas_get_state', {})
  eq('未采纳时 source 是 baseline', before.gates.source, 'baseline')
  eq('未采纳时 config 关着（v1.21 基线；证明没有偷偷读文件）', before.gates.resolved.config, false)
  eq('未采纳时 h3 开着（契约门恒开）', before.gates.resolved.h3, true)
  ok('文件确实在那儿（否则上面两条不算证明）', (await import('node:fs')).existsSync(join(R3, 'skills', 'demo-x', 'gates.json')))
  const deniedNoAdopt = await run3('comfy_generate_video', {
    type: 'r2v', tier: 'fast', title: 'x', length: 124, persist_prompt: false,
    prompt: 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\nintegrated_multimodal_description:\nx\noverall_soundscape: y\nnon_diegetic_music: z',
  })
  // v1.21：config 门在基线里是关的 → 无配置卡也不拦（这正是决策 D1 想要的）
  ok('未采纳时不再被**配置门**拦（config 基线关；h3 形状兜底可能另行拦提示词）',
    deniedNoAdopt.kind !== 'deny' || !/配置卡|配置门/.test(String(deniedNoAdopt.reason || '')),
    String(deniedNoAdopt.reason || '').slice(0, 120))

  // (b) 显式采纳 → 声明生效
  const adopt = await c3('canvas_set_state', { gatesFromSkill: 'demo-x' })
  ok('显式采纳成功', adopt.ok === true, adopt.error)
  const after = await c3('canvas_get_state', {})
  eq('采纳后 source 记成 skill:demo-x', after.gates.source, 'skill:demo-x')
  eq('采纳后 config 被声明关掉', after.gates.resolved.config, false)
  eq('采纳后 plan 被声明关掉', after.gates.resolved.plan, false)
  eq('采纳后 h3 契约来自声明', after.settings.video.promptContract, 'minimax-h3-i2va')

  // (c) 确认后放行
  await c3('canvas_set_state', { gatesConfirmed: true })
  const allowed = await run3('comfy_generate_video', {
    type: 'r2v', tier: 'fast', title: 'x', length: 124, persist_prompt: false,
    prompt: 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\nintegrated_multimodal_description:\nx\noverall_soundscape: y\nnon_diegetic_music: z',
  })
  ok('采纳 + 确认后，同一请求放行（无配置卡也能生成）', allowed.kind !== 'deny', String(allowed.reason || '').slice(0, 120))
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
