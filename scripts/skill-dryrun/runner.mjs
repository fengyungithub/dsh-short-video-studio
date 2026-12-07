/**
 * scripts/skill-dryrun/runner.mjs — 试运行引擎：沙箱 + 假 ComfyUI + 真工具 + 真门禁
 *
 * 关键设计（为什么可信）：
 *  - **真工具**：直接调用插件注册的工具定义（`apply(mockCtx)` 拿到的同一份），
 *    参数校验、画布落盘、日志口径全走生产代码；
 *  - **真门禁**：`apply()` 注册的 tools/pre-execute 监听器被原样收集并按真实顺序执行，
 *    所以「配置门 / 批准门 / 逐镜自检门 / 镜头表一致性门 / H3 结构化门」一律生效；
 *  - **假采样**：只有 ComfyUI 是假的（进程内 HTTP server），返回按 graph 推导尺寸的假媒体；
 *  - **沙箱**：工作区是临时目录，画布 / 资产库 / series 都在里面，跑完可整目录丢弃；
 *  - **零副作用**：`DSH_SVS_DRYRUN=1` 关闭本地 ffmpeg 探测（假 MP4 没有码流），
 *    `DSH_SVS_COMFY_URL` 指向假 server，真实 ComfyUI 从头到尾不会被访问。
 */

import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockComfy } from '../lib/mock-comfy-core.mjs'
import { ScenarioError, interpolate, saveVars } from './scenario.mjs'
import { stepIdOfSource } from './skilldoc.mjs'

/** 沙箱目录：<out>/workspace、<out>/mock、<out>/report.* */
const SANDBOX_MARK = '.skill-dryrun-sandbox'

export function makeSandbox(outDir, sessionId, { forceClean = false } = {}) {
  const root = resolve(outDir)
  // 安全底线：只清理「本工具自己创建的目录」。已存在、非空、又没有归属标记的目录一律拒绝，
  // 免得 --out 指错（例如仓库根）时把别人的 workspace/ 或 mock/ 删掉。
  const entries = existsSync(root) ? readdirSync(root) : []
  const owned = existsSync(join(root, SANDBOX_MARK))
  if (entries.length > 0 && !owned && !forceClean) {
    const err = new Error(`--out 目录已存在且不是试运行沙箱（缺 ${SANDBOX_MARK}）：${root}。换一个目录，或先手动清空。`)
    err.code = 'out-dir-not-owned'
    throw err
  }
  // 同一 --out 重复跑必须从干净状态开始（否则上一次的配置卡/批准/节点会污染本次结论）。
  for (const p of ['workspace', 'mock']) rmSync(join(root, p), { recursive: true, force: true })
  for (const f of ['report.json', 'report.md']) rmSync(join(root, f), { force: true })
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, SANDBOX_MARK), 'dsh-short-video-studio skill dry-run sandbox\n')
  const workspace = join(root, 'workspace')
  const mockDir = join(root, 'mock')
  const sid = sessionId || 'dryrun-session'
  mkdirSync(join(workspace, 'canvas', sid), { recursive: true })
  mkdirSync(mockDir, { recursive: true })
  return { root, workspace, mockDir, sessionId: sid }
}

const ENV_KEYS = ['DSH_SVS_DRYRUN', 'DSH_SVS_COMFY_URL', 'DSH_SVS_FFMPEG', 'DSH_SVS_SKILL_REFRESH', 'DSH_SVS_SKILL_INSTALL', 'DSH_SVS_POLL_MS', 'DSH_SVS_TIMEOUT_MS', 'DSH_SVS_CONFIG_GATE', 'DSH_SVS_APPROVAL_GATE', 'DSH_SVS_PLAN_GATE', 'DSH_SVS_SHOT_GATE', 'DSH_SVS_CONFIG']

/**
 * 起运行环境。
 * @returns {Promise<{run, close}>} run 含 {tools, listeners, workspace, sessionId, mock, skill, scenario}
 */
export async function createRuntime({ sandbox, skill, scenario, quiet = false }) {
  const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  const setEnv = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v }

  // 场景可预置一份画布状态（`preset.project`）：用来构造"一开始就处于某个状态"的前置条件
  // （例如「没有配置卡但已声明 config 门」）。不能用 canvas_set_state 构造——它会把项目
  // 置成 configured=true，那样就构造不出"未建卡"这个前提了。
  // 必须在 import lib 之前写盘：插件加载时就会读到它。
  if (scenario?.preset?.project && typeof scenario.preset.project === 'object') {
    const preset = { schemaVersion: 1, sessionId: sandbox.sessionId, approvals: {}, askLedger: [], nodes: [], ...scenario.preset.project }
    writeFileSync(join(sandbox.workspace, 'canvas', sandbox.sessionId, 'project.json'), JSON.stringify(preset, null, 2), 'utf8')
  }

  // 假 ComfyUI 先起（进程内、端口 0，不会撞端口）
  const mock = await startMockComfy({ out: sandbox.mockDir, port: 0, quiet })

  // 环境必须在 import lib 之前就位：SKILL_REFRESH 等常量在模块加载时读取
  setEnv('DSH_SVS_DRYRUN', '1')
  setEnv('DSH_SVS_COMFY_URL', mock.url)
  setEnv('DSH_SVS_FFMPEG', '')
  setEnv('DSH_SVS_SKILL_REFRESH', 'off')
  setEnv('DSH_SVS_SKILL_INSTALL', 'off')
  setEnv('DSH_SVS_POLL_MS', '20')
  setEnv('DSH_SVS_TIMEOUT_MS', '120000')
  // 配置也必须自洽：**不读运行者本机的 ~/.dsh/dsh-short-video-studio.json**。
  // 那份文件里的档位钉选 / 策略决定「某个档位解析到哪个实现」，于是同一个场景会出现
  // 「开发机通过、干净机器挂」——实测：干净安装下三档默认全是**非链式**实现（这是
  // docs/shot-chain-continuity.md §67 的刻意设计：链式实现永不作为隐式默认），
  // 于是 fixture 里「接 S01 的续接镜」直接报「上一镜没有链式序号（params.clipIndex）」，
  // 后面 3 个步骤连带失败。场景确实需要特定实现时，自己在 preset.config 里钉。
  const cfgPath = join(sandbox.root, 'svs-config.json')
  const presetConfig = scenario && scenario.preset && scenario.preset.config && typeof scenario.preset.config === 'object'
    ? scenario.preset.config
    : {}
  writeFileSync(cfgPath, JSON.stringify(presetConfig, null, 2), 'utf8')
  setEnv('DSH_SVS_CONFIG', cfgPath)

  const repoRoot = resolve(new URL('../..', import.meta.url).pathname)
  const { apply, _internals } = await import(join(repoRoot, 'lib/index.js'))

  const registered = []
  const listeners = []
  const mockCtx = {
    webServer: { register: () => () => {} },
    tools: {
      register: (t) => { registered.push(t); return () => {} },
      get: (n) => registered.find((t) => t.name === n),
    },
    systemPrompt: { section: () => () => {} },
    workspaceRegistry: {
      get: (id) => (id === 'ws-dryrun' ? { id: 'ws-dryrun', path: sandbox.workspace, sessionIds: [sandbox.sessionId] } : undefined),
      list: () => [{ id: 'ws-dryrun', path: sandbox.workspace, sessionIds: [sandbox.sessionId] }],
    },
    // tools/pre-execute = 全部流程门；其余事件（归档监听等）在试运行里无意义，忽略
    on: (event, listener, opts) => {
      if (event === 'tools/pre-execute') listeners.push({ listener, opts: opts || {} })
      return () => {}
    },
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  }
  apply(mockCtx)

  // 真实 waterfall 顺序：prepend 监听器先跑（多个 prepend 后注册的先跑），其余按注册顺序
  const gateOrder = [
    ...listeners.filter((l) => l.opts.prepend).reverse(),
    ...listeners.filter((l) => !l.opts.prepend),
  ]
  const tools = new Map(registered.map((t) => [t.name, t]))
  // 真实性：真实宿主里同一会话的 exec.agent.id 就是 sessionId。工具/门禁都用它推导画布根，
  // 绝不能加随机后缀（否则产物会落到 canvas/<sid>-xxxx/，对账对不上）。
  const agentId = sandbox.sessionId
  // 人工问询账本：场景里的 user 步骤可带 ask（问题 + 用户选择），由插件自己的 post-execute
  // 监听器落账 —— 这样 canvas_approve 的「人答过」校验在试运行里走**同一套代码**。
  const askLedgerListener = _internals.makeAskLedgerListener(mockCtx)
  // 环境自证：DSH_SVS_DRYRUN=1 下 detectFfmpeg 必须返回 null（否则假 MP4 会被 ffmpeg 解码）
  const { detectFfmpeg } = await import(join(repoRoot, 'lib/concat.js'))
  const ffmpegDisabled = (await detectFfmpeg({ force: true })) === null

  const run = {
    repoRoot, mock, tools, listeners: gateOrder, workspace: sandbox.workspace,
    sessionId: sandbox.sessionId, skill, scenario, agentId,
    askLedgerListener,
    ffmpegDisabled, traceStart: 0,
  }

  return {
    run,
    close: async () => {
      await mock.close()
      for (const k of ENV_KEYS) setEnv(k, savedEnv[k])
    },
  }
}

// ---------------------------------------------------------------------------
// 参数校验：复刻宿主（dsh-tools）强制执行的那一层
//
// 为什么必须自己做：场景直接调 `tool.execute()` 会绕过宿主的 JSON Schema 校验，
// 而真实 agent 的调用一定过那一层。不校验 = 把「skill 写错参数名」放过去。
// 宿主的 additionalProperties 默认开放 → 未知参数不报错但也不生效，单独记为 unknown-arg。
// ---------------------------------------------------------------------------

const PLUMBING_ARGS = new Set(['sessionId', 'workspaceId'])

export function validateArgs(tool, args) {
  const schema = tool?.parameters || {}
  const props = schema.properties || {}
  const errors = []
  const unknown = Object.keys(args || {}).filter((k) => !(k in props) && !PLUMBING_ARGS.has(k))
  for (const key of schema.required || []) {
    if (args?.[key] === undefined || args?.[key] === null) errors.push(`缺少必填参数 ${key}`)
  }
  for (const [key, value] of Object.entries(args || {})) {
    if (!(key in props)) continue
    const problem = checkValue(props[key], value)
    if (problem) errors.push(`${key}: ${problem}`)
  }
  return { errors, unknown }
}

function checkValue(schema, value) {
  if (!schema || typeof schema !== 'object') return ''
  if (schema.oneOf) {
    const reasons = []
    for (const branch of schema.oneOf) {
      const p = checkValue(branch, value)
      if (!p) return ''
      reasons.push(p)
    }
    return `不匹配任何 oneOf 分支（${reasons.join('；')}）`
  }
  const t = schema.type
  if (t) {
    const ok = t === 'integer' ? Number.isInteger(value)
      : t === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : t === 'array' ? Array.isArray(value)
          : t === 'object' ? (!!value && typeof value === 'object' && !Array.isArray(value))
            : t === 'null' ? value === null
              : typeof value === t
    if (!ok) return `类型应为 ${t}（实际 ${Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value}）`
  }
  if (schema.enum && !schema.enum.includes(value)) return `取值 ${JSON.stringify(value)} 不在枚举 [${schema.enum.join(', ')}] 里`
  if (schema.const !== undefined && schema.const !== value) return `取值必须为 ${JSON.stringify(schema.const)}`
  if (t === 'array' && schema.items && Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const p = checkValue(schema.items, item)
      if (p) return `第 ${i} 项：${p}`
    }
  }
  return ''
}

// ---------------------------------------------------------------------------
// 门禁链
// ---------------------------------------------------------------------------

/**
 * 跑完整的 tools/pre-execute 瀑布。
 * 返回 {allowed, reason, deniedBy}；监听器抛错按「放行」处理（与生产门一致，门自身异常不拦）。
 */
export async function runGates(runtime, name, args) {
  const exec = {
    name,
    arguments: args,
    agent: {
      id: runtime.agentId,
      session: { id: runtime.sessionId, meta: { cwd: runtime.workspace } },
    },
  }
  let index = 0
  const results = []
  const next = async () => {
    if (index >= runtime.listeners.length) {
      results.push({ gate: '(end)', decision: { kind: 'allow' } })
      return { kind: 'allow' }
    }
    const entry = runtime.listeners[index++]
    let decision
    try {
      decision = await entry.listener(exec, next)
    } catch (error) {
      decision = { kind: 'allow', thrown: error?.message || String(error) }
    }
    if (decision == null) decision = { kind: 'allow' }
    results.push({ gate: entry.listener.name || `listener-${index}`, decision })
    return decision
  }
  const final = await next()
  const denied = final && final.kind === 'deny'
  return {
    allowed: !denied,
    reason: denied ? String(final.reason || '') : '',
    deniedBy: denied ? (results.filter((r) => r.decision?.kind === 'deny')[0]?.gate || '') : '',
    exec,
    decisions: results,
  }
}

// ---------------------------------------------------------------------------
// 场景执行
// ---------------------------------------------------------------------------

/**
 * 执行整个场景；返回步骤结果 + 运行统计（报告由 report.mjs 组织）。
 * 不抛「期望不满足」——那是报告内容；只抛场景/环境级错误（变量未定义、工具不存在）。
 */
export async function executeScenario(runtime) {
  const { scenario } = runtime
  const vars = { ...(scenario.vars || {}) }
  const steps = []
  const findings = []
  const mock = runtime.mock

  const recordFinding = (f) => {
    findings.push(f)
    return f
  }

  for (const step of scenario.steps) {
    const base = {
      id: step.id, kind: step.kind, source: step.source, tool: step.tool || '',
      note: step.note || '', expected: describeExpect(step.expect), optional: !!step.optional,
    }
    if (step.kind !== 'tool') {
      // user / host / note：不执行动作，只留痕（模型层动作，宿主工具不参与试运行）。
      // user 步骤可带 `ask`：{ questions:[{id,header,question,options:[label]}], answers:[{id,selected,custom?}], callId? }
      // —— 模拟「用户答了这道选项卡」，用插件自己的 post-execute 监听器记账，供后续 canvas_approve 绑定。
      let note = step.note || step.kind
      if (step.kind === 'user' && step.ask && runtime.askLedgerListener) {
        const ask = step.ask
        const callId = String(ask.callId || `dryrun-${step.id}`)
        const questions = Array.isArray(ask.questions) ? ask.questions : []
        const answers = Array.isArray(ask.answers) ? ask.answers : []
        const exec = {
          name: 'ask_user_question',
          callId,
          arguments: { questions },
          agent: { id: runtime.agentId, session: { id: runtime.sessionId, meta: { cwd: runtime.workspace } } },
        }
        try {
          await runtime.askLedgerListener(exec, { isError: false, value: { answers } }, async () => ({ kind: 'accept' }))
          note = `${note}（模拟用户答复已记入问询账本 askId=${callId}）`
        } catch (error) {
          recordFinding({
            severity: 'major', code: 'ask-ledger-failed', step: step.id, skillRef: step.source,
            title: `模拟 ask 记账失败：${error?.message || error}`,
            expected: 'ask 落的账能被 canvas_approve 绑定', actual: String(error?.message || error),
            fix: '检查 user 步骤的 ask.questions/answers 是否为合法结构',
          })
          steps.push({ ...base, status: 'error', actual: `ask 记账失败：${error?.message || error}`, severity: 'major', message: 'ask-ledger-failed' })
          continue
        }
      }
      steps.push({ ...base, status: 'ok', actual: note, severity: '', message: '' })
      continue
    }

    const tool = runtime.tools.get(step.tool)
    if (!tool) {
      const f = recordFinding({
        severity: 'blocker', code: 'unknown-tool', step: step.id, skillRef: step.source,
        title: `调用了不存在的工具 ${step.tool}`,
        expected: '已注册的工具名', actual: step.tool,
        fix: '把 skill 里的工具名改成真实注册名（comfy_list_workflows 可查能力，工具名见插件 systemPrompt「工具契约」）',
      })
      steps.push({ ...base, status: 'error', actual: `unknown tool: ${step.tool}`, severity: 'blocker', message: f.title })
      continue
    }

    // 1) 插值
    let args
    let expect
    try {
      args = interpolate(step.args, vars, `${step.id}.args`)
      expect = interpolate(step.expect, vars, `${step.id}.expect`)
    } catch (error) {
      if (error instanceof ScenarioError) throw error
      throw new ScenarioError(`步骤 ${step.id} 插值失败：${error?.message || error}`)
    }

    // 2) 宿主层参数校验（真实调用必经）
    const validation = validateArgs(tool, args)
    const traceBefore = mock.trace.length

    let outcome // { status, actual, result?, reason?, mediaKind? }
    if (validation.errors.length) {
      outcome = { status: 'error', actual: `参数不合法：${validation.errors.join('；')}`, error: validation.errors.join('；'), invalidArgs: true }
    } else {
      const gate = await runGates(runtime, step.tool, args)
      if (!gate.allowed) {
        outcome = { status: 'denied', actual: `门禁拒绝：${gate.reason}`, reason: gate.reason, deniedBy: gate.deniedBy }
      } else {
        let result
        try {
          result = await tool.execute(args, gate.exec)
        } catch (error) {
          result = { ok: false, error: error?.message || String(error) }
        }
        if (!result || typeof result !== 'object') result = { ok: true, value: result }
        const failed = result.ok === false
        outcome = {
          status: failed ? 'error' : 'ok',
          actual: failed ? `返回错误：${result.error || '(无 error 字段)'}` : summarizeResult(result),
          result,
          error: failed ? String(result.error || '') : '',
        }
      }
    }

    // 3) 采样归因：本步是否真的走到 /prompt、产物类别是什么
    const newPrompts = mock.trace.slice(traceBefore).filter((l) => l.kind === 'prompt')
    outcome.mediaKind = newPrompts.length ? newPrompts[newPrompts.length - 1].mediaKind : (outcome.result?.mediaType || '')
    if (outcome.result) {
      try { saveVars(vars, step.save, outcome.result, step.id) } catch (error) {
        if (error instanceof ScenarioError) throw error
        throw new ScenarioError(`步骤 ${step.id} 记账失败：${error?.message || error}`)
      }
    }

    // 4) 期望对账
    const verdict = matchExpectations({ step, expect, outcome, validation })
    // optional 步骤：mock 覆盖不到的实现（精修/重生成/补帧）不判死，降级成 info 并标 skipped
    const optedOut = step.optional && verdict.findings.length > 0
    if (optedOut) {
      for (const f of verdict.findings) {
        recordFinding({
          ...f, severity: 'info',
          title: `[optional] ${f.title}`,
          fix: `${f.fix}（该步骤已标 optional：试运行不判它死，但必须在报告里说明「未验证」）`,
        })
      }
    } else {
      for (const f of verdict.findings) recordFinding(f)
    }
    steps.push({
      ...base,
      status: optedOut ? 'skipped' : outcome.status,
      actual: outcome.actual,
      severity: optedOut ? 'info' : (verdict.findings.length ? worstSeverity(verdict.findings) : ''),
      message: (optedOut ? ['optional：' + outcome.status] : []).concat(verdict.findings.map((f) => f.title)).join('；'),
      mediaKind: outcome.mediaKind || '',
      deniedBy: outcome.deniedBy || '',
      result: compactResult(outcome.result),
    })
  }

  return { steps, findings, vars }
}

/** 步骤的「实际/期望」对账；返回 findings（severity 可被 expect.severity 覆盖）。 */
function matchExpectations({ step, expect, outcome, validation }) {
  const findings = []
  const sev = (fallback) => expect.severity || fallback
  const base = { step: step.id, skillRef: step.source }
  const expectsDeny = expect.deny !== undefined && expect.deny !== false
  const expectsError = expect.error !== undefined || expect.ok === false
  const denyNeedle = typeof expect.deny === 'string' ? expect.deny : ''
  const errorNeedle = typeof expect.error === 'string' ? expect.error : ''

  // 未知参数：宿主允许（additionalProperties 开放）但不生效——skill 写错参数名时就是这个表现
  for (const key of validation.unknown) {
    findings.push({
      ...base, severity: sev('major'), code: 'unknown-arg',
      title: `参数 ${key} 不是该工具声明的参数（会被静默忽略）`,
      expected: `参数名在 ${step.tool} 的 schema 里`, actual: `${step.tool} 收到未知参数 ${key}`,
      fix: `核对 ${step.tool} 的参数名；未知参数不会报错但不会生效，属于最容易漏的 skill bug`,
    })
  }

  if (validation.errors.length) {
    findings.push({
      ...base, severity: sev('blocker'), code: 'invalid-args',
      title: `参数不合法：${validation.errors.join('；')}`,
      expected: '符合工具 JSON Schema 的调用', actual: validation.errors.join('；'),
      fix: '按工具 schema 修正 required / 类型 / 枚举；真实宿主会在执行前直接拒绝',
    })
    return { findings }
  }

  if (expectsDeny) {
    if (outcome.status !== 'denied') {
      findings.push({
        ...base, severity: sev('blocker'), code: 'gate-not-enforced',
        title: '预期被门禁拦下，实际放行',
        expected: `门禁 deny${denyNeedle ? `（理由含「${denyNeedle}」）` : ''}`,
        actual: outcome.status === 'error' ? `工具报错而非门禁拒绝：${outcome.error}` : '门禁放行并执行了动作',
        fix: '要么 skill 声称的这条硬门并不存在/没生效（plugin bug 或 skill 描述过强），要么场景缺了触发条件（scenario bug）',
      })
    } else if (denyNeedle && !outcome.reason.includes(denyNeedle)) {
      findings.push({
        ...base, severity: sev('major'), code: 'unexpected-deny',
        title: `门禁拒绝了，但理由不含期望关键字「${denyNeedle}」`,
        expected: denyNeedle, actual: outcome.reason,
        fix: '确认这是不是 skill 指的那道门；若是同一道门但措辞变了，把期望改成稳定关键字',
      })
    }
    return { findings }
  }

  if (outcome.status === 'denied') {
    findings.push({
      ...base, severity: sev('blocker'), code: 'unexpected-deny',
      title: '按 skill 的写法执行，却被门禁拒绝',
      expected: '放行（skill 没说这一步会被拦）', actual: outcome.reason,
      fix: '多半是 skill 漏了前置步骤（建配置卡 / 批准资产 / 抽帧自检 / 写镜头表）；对照门禁理由补步骤，而不是关掉门',
    })
    return { findings }
  }

  if (expectsError) {
    if (outcome.status !== 'error') {
      findings.push({
        ...base, severity: sev('major'), code: 'expected-error',
        title: '预期工具报错，实际成功',
        expected: errorNeedle || 'ok:false', actual: outcome.actual,
        fix: '确认 skill 里描述的失败条件是否真的成立（参数/前置状态）',
      })
    } else if (errorNeedle && !outcome.error.includes(errorNeedle)) {
      findings.push({
        ...base, severity: sev('minor'), code: 'assertion-mismatch',
        title: `错误信息不含期望关键字「${errorNeedle}」`,
        expected: errorNeedle, actual: outcome.error,
        fix: '把期望改成稳定关键字，或确认错误来源是否变了',
      })
    }
    return { findings }
  }

  // 默认：期望成功
  if (outcome.status === 'error') {
    findings.push({
      ...base, severity: sev('blocker'), code: 'tool-error',
      title: '按 skill 的写法执行，工具报错',
      expected: 'ok:true', actual: outcome.error || outcome.actual,
      fix: '先判断是 skill 参数/前置状态写错（改 skill），还是工具契约变了（plugin bug）',
    })
    return { findings }
  }

  if (expect.contains) {
    const hay = JSON.stringify(outcome.result || {})
    if (!hay.includes(expect.contains)) {
      findings.push({
        ...base, severity: sev('minor'), code: 'assertion-mismatch',
        title: `返回值不含期望内容「${expect.contains}」`,
        expected: expect.contains, actual: hay.slice(0, 400),
        fix: '确认 skill 承诺的产物/字段是否还在（工具返回变了，或 skill 的描述过时）',
      })
    }
  }
  if (expect.warnings) {
    const warnings = Array.isArray(outcome.result?.warnings) ? outcome.result.warnings : []
    if (!warnings.some((w) => String(w).includes(expect.warnings))) {
      findings.push({
        ...base, severity: sev('minor'), code: 'assertion-mismatch',
        title: `warnings 里没有期望的「${expect.warnings}」`,
        expected: expect.warnings, actual: warnings.join(' | ') || '(无 warning)',
        fix: 'skill 可能声称「这一步会给出某警告」——确认该警告是否还存在',
      })
    }
  }
  if (expect.mediaKind && !outcome.mediaKind && outcome.status === 'ok') {
    // 工具说成功、却没有任何 /prompt：多半是路由到不产媒体的实现，或该步骤压根没生成。
    // （denied/error 的情形已由上面的门禁/报错 finding 覆盖，不重复报。）
    findings.push({
      ...base, severity: sev('major'), code: 'media-mismatch',
      title: `期望产物 ${expect.mediaKind}，但这一步没有发生任何假采样`,
      expected: `一次 ${expect.mediaKind} 采样`, actual: '无 /prompt',
      fix: '检查工具/能力路由（是否解析到了不产媒体的实现），或用 trace check 兜这类问题',
    })
  } else if (expect.mediaKind && outcome.mediaKind && outcome.mediaKind !== expect.mediaKind) {
    findings.push({
      ...base, severity: sev('major'), code: 'media-mismatch',
      title: `产物类别与期望不符：期望 ${expect.mediaKind}，实际 ${outcome.mediaKind}`,
      expected: expect.mediaKind, actual: outcome.mediaKind,
      fix: '检查工具/能力路由是不是把请求分发到了另一类实现（plugin bug），或场景选错了工具',
    })
  }
  return { findings }
}

const SEVERITY_ORDER = { info: 0, minor: 1, major: 2, blocker: 3 }
export function worstSeverity(findings) {
  return findings.reduce((acc, f) => (SEVERITY_ORDER[f.severity] > SEVERITY_ORDER[acc] ? f.severity : acc), 'info')
}

function describeExpect(expect) {
  if (!expect || Object.keys(expect).length === 0) return 'ok'
  if (expect.deny !== undefined && expect.deny !== false) return `deny${typeof expect.deny === 'string' ? `:${expect.deny}` : ''}`
  if (expect.error !== undefined) return `error${typeof expect.error === 'string' ? `:${expect.error}` : ''}`
  if (expect.ok === false) return 'error'
  const bits = []
  if (expect.contains) bits.push(`contains:${expect.contains}`)
  if (expect.warnings) bits.push(`warnings:${expect.warnings}`)
  if (expect.mediaKind) bits.push(`media:${expect.mediaKind}`)
  return bits.join(',') || 'ok'
}

function summarizeResult(result) {
  const bits = []
  if (result.nodeId) bits.push(`node=${result.nodeId}`)
  if (result.nodeIds?.length) bits.push(`nodes=${result.nodeIds.length}`)
  if (result.target) bits.push(`target=${result.target}`)
  if (result.status) bits.push(`status=${result.status}`)
  if (result.rev !== undefined) bits.push(`rev=${result.rev}`)
  if (result.media) bits.push(`media=${result.media}`)
  if (result.backend) bits.push(`backend=${result.backend}`)
  if (Array.isArray(result.warnings) && result.warnings.length) bits.push(`warnings=${result.warnings.length}`)
  if (result.error) bits.push(`error=${result.error}`)
  if (!bits.length) bits.push(Object.keys(result).slice(0, 6).join(',') || 'ok')
  return bits.join(' · ')
}

/** 报告里保留一份精简结果（避免 report.json 被巨大对象撑爆）。 */
function compactResult(result) {
  if (!result) return undefined
  const out = {}
  const keep = ['ok', 'nodeId', 'media', 'mediaType', 'bytes', 'backend', 'width', 'height', 'tier', 'implementation', 'warnings', 'error', 'status', 'count', 'frames']
  for (const k of keep) if (result[k] !== undefined) out[k] = result[k]
  return out
}

/** 把门禁顺序记进报告，便于解释「为什么这一步被拦」。 */
export function describeGates(runtime) {
  return runtime.listeners.map((l, i) => ({ order: i + 1, name: l.listener.name || `listener-${i + 1}` }))
}

export { stepIdOfSource }
