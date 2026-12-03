#!/usr/bin/env node
/**
 * 冒烟：skill 试运行引擎（`scripts/skill-dryrun.mjs` + `scripts/skill-dryrun/*`）
 *
 * 为什么每个用例都起子进程：门禁的「连续 deny 计数器」（configGateDenies / h3GateDenies /
 * shotGateDenies）、skill 同步的模块级常量、假 ComfyUI 的进程内 server 全在进程内存里。
 * 只有换进程才能保证上一次运行不会污染这一次的结论。
 *
 * 沙箱纪律：所有 `--out` 都在 `.tmp-skill-dryrun-smoke/<pid>-<时间戳>/` 下（每次运行一个子目录，
 * 同机并行跑两份本脚本也互不干扰）；真实画布（仓库根 `canvas/`）、
 * 真实 ComfyUI（8188）、真实 `~/.dsh/skills` 都不许被碰——用例 10 专门验这三件事。
 *
 * 用法：node scripts/smoke-skill-dryrun.mjs [--verbose] [--keep] [--jobs N]
 *   --verbose  失败时打印相关子进程的 stdout/stderr 尾部
 *   --keep     保留本次运行的临时目录（默认跑完删除）
 *   --jobs N   并发跑几个用例子进程（缺省 4；每个子进程各占一个端口 0，互不冲突）
 */

import { spawn } from 'node:child_process'
import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 直接 import 被验的两块纯逻辑（import 无副作用）：假 ComfyUI 内核 + MP4 容器探测
import { makeMp4, makePng, makeWav } from './lib/mock-comfy-core.mjs'
import { probeMp4 } from '../lib/upscale.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// 每次运行一个自己的子目录：同一台机器上并行跑两份本脚本时，不会互删 --out / 互写 trace。
const TMP_ROOT = join(ROOT, '.tmp-skill-dryrun-smoke')
const TMP = join(TMP_ROOT, `${process.pid}-${Date.now().toString(36)}`)
const SCEN_DIR = join(TMP, 'scenarios')
const OUT_DIR = join(TMP, 'out')
const CLI = join(ROOT, 'scripts', 'skill-dryrun.mjs')
// v1.21：自带 skill 换成 shuohao 管线（video-generate / story-short-generator 已下线，见 skills/FORK.md）。
// 试运行引擎对 skill 的主体要求只有两条：① 能被 loadSkill 读到 front-matter ② 场景步骤至少有一步
// 能挂到它的 STEP 上。选 novel-storyboard 是因为它是管线的**消费端**——离插件工具最近
// （出分镜图、出视频、拼接都发生在它之后），试运行才有意义。
const SKILL = 'novel-storyboard'
const VERBOSE = process.argv.includes('--verbose')
const KEEP = process.argv.includes('--keep')
const jobsFlag = process.argv.indexOf('--jobs')
const JOBS = jobsFlag > 0 && Number(process.argv[jobsFlag + 1]) > 0 ? Math.floor(Number(process.argv[jobsFlag + 1])) : 4

// ---------------------------------------------------------------------------
// 断言 / 输出（仓库风格：显式 if + console，不用 node:assert）
// ---------------------------------------------------------------------------

let pass = 0
let fail = 0
let lastRuns = []

function ok(cond, label) {
  if (cond) {
    pass += 1
    console.log('  ✓ ' + label)
    return true
  }
  fail += 1
  console.log('  ✗ ' + label)
  if (VERBOSE) for (const r of lastRuns) dumpRun(r)
  return false
}

function note(text) {
  console.log('  · ' + text)
}

function section(title, runs = []) {
  lastRuns = runs.filter(Boolean)
  console.log('\n# ' + title)
}

const tail = (text, n = 1800) => {
  const s = String(text || '').trim()
  return s.length > n ? '…' + s.slice(-n) : s
}

function dumpRun(r) {
  if (!r) return
  console.log(`    --- child: node scripts/skill-dryrun.mjs ${r.args.join(' ')}`)
  console.log(`    --- exit=${r.code}${r.timedOut ? ' (TIMEOUT)' : ''}`)
  const out = tail(r.stdout)
  const err = tail(r.stderr)
  console.log('    --- stdout (tail) ---')
  console.log(out ? out.split('\n').map((l) => '    ' + l).join('\n') : '    (empty)')
  console.log('    --- stderr (tail) ---')
  console.log(err ? err.split('\n').map((l) => '    ' + l).join('\n') : '    (empty)')
}

// ---------------------------------------------------------------------------
// 子进程跑 CLI
// ---------------------------------------------------------------------------

const SPAWN_TIMEOUT_MS = 180_000

function runCli(args, { timeoutMs = SPAWN_TIMEOUT_MS } = {}) {
  return new Promise((done) => {
    // 清掉宿主里任何 DSH_SVS_* 覆盖：本次运行只允许引擎自己注入假 ComfyUI URL
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (key.startsWith('DSH_SVS_')) delete env[key]
    const child = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    const settle = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      let json = null
      try { json = JSON.parse(stdout) } catch { json = null }
      done({ args, code, stdout, stderr, timedOut, json })
    }
    child.on('close', (code) => settle(code))
    child.on('error', (error) => { stderr += String(error); settle(-1) })
  })
}

/** 跑一个场景文件，返回 {res, rep}。rep = stdout 里的 report（--json 时）。 */
function runScenario(key, scenarioPath, { out, session = '', skill = SKILL } = {}) {
  if (!out) throw new Error('runScenario 需要 out')
  const args = ['--skill', skill, '--scenario', scenarioPath, '--out', join(OUT_DIR, out), '--json']
  if (session) args.push('--session', session)
  const p = runCli(args).then((res) => ({ key, out, res, rep: res.json }))
  return p
}

let scenSeq = 0
function writeScenario(name, scenario) {
  scenSeq += 1
  const file = join(SCEN_DIR, `${String(scenSeq).padStart(2, '0')}-${name}.json`)
  writeFileSync(file, JSON.stringify(scenario, null, 2) + '\n')
  return file
}

/** 有界并发：每个 job 是 () => Promise；结果按输入顺序返回。 */
async function pool(thunks, limit) {
  const results = new Array(thunks.length)
  let next = 0
  const worker = async () => {
    while (next < thunks.length) {
      const index = next
      next += 1
      results[index] = await thunks[index]()
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, thunks.length) }, worker))
  return results
}

// ---------------------------------------------------------------------------
// 场景素材
// ---------------------------------------------------------------------------

/** H3 Ref2VA 六段式：H3 结构化 prompt 质检门要求这些段名（缺了会被 H3 门拦，与本套用例无关）。 */
const H3_R2V_PROMPT = [
  'subject_definitions: no subject reference, text-only generation.',
  'summary: an orange cat stretches on a sunset rooftop.',
  'retention_analysis: nothing to retain; no reference inputs.',
  'detailed_description: slow push-in; warm backlight; fur rim light.',
  'overall_soundscape: distant traffic, soft wind.',
  'non_diegetic_music: none.',
].join('\n')

const videoArgs = (extra = {}) => ({
  type: 'r2v',
  title: '单镜头',
  length: 124,
  prompt: H3_R2V_PROMPT,
  ...extra,
})

const findingsOf = (rep, code) => (rep?.findings || []).filter((f) => f.code === code)
const stepOf = (rep, id) => (rep?.steps || []).find((s) => s.id === id)
const checkOf = (rep, kind) => (rep?.checks || []).find((c) => c.kind === kind)
const blocking = (rep) => (rep?.findings || []).filter((f) => f.severity === 'blocker' || f.severity === 'major')
const failedChecks = (rep) => (rep?.checks || []).filter((c) => c.status !== 'pass')

// v1.21（决策 D1）：config 门缺省关，「未建卡先出图」不再被自动拦。
// 要构造这条负例，必须**显式声明** config 门——这正是 D1 的意图：门由 skill 声明，不由片型推断。
const CONFIG_GATE_PLAN = {
  schemaVersion: 1,
  reason: '本场景显式声明 config 门，用来构造「未建卡被拒」的负例',
  gates: { config: { on: true } },
}
const withConfigGate = (args = {}) => ({ ...args, gatePlan: CONFIG_GATE_PLAN, gatesConfirmed: true })

function scenarioHappy({ withDeny = true } = {}) {
  const steps = []
  if (withDeny) {
    steps.push({
      id: 'N1', kind: 'tool', source: 'SKILL.md#流程', tool: 'comfy_generate_image',
      args: { prompt: 'a plain warm background, no text', title: '背景图' },
      note: '还没建配置卡就出图 → 应被配置门拒一次',
      expect: { deny: '配置门' },
    })
  }
  steps.push(
    {
      id: 'S1', kind: 'tool', source: 'SKILL.md#流程', tool: 'canvas_set_state',
      args: withConfigGate({ aspectRatio: '16:9', image: { tier: 'fast' }, video: { tier: 'fast' } }),
      expect: { ok: true },
    },
    {
      id: 'S2', kind: 'tool', source: 'SKILL.md#流程', tool: 'comfy_generate_image',
      args: { prompt: 'single full-body character, plain background, zero text', title: '角色卡' },
      save: { card: 'nodeId' },
      expect: { ok: true, mediaKind: 'images' },
    },
    {
      id: 'S3', kind: 'tool', source: 'SKILL.md#流程', tool: 'comfy_generate_video',
      args: videoArgs(),
      save: { clip: 'nodeId' },
      expect: { ok: true, mediaKind: 'videos' },
    },
  )
  return {
    schemaVersion: 1,
    skill: SKILL,
    name: 'happy',
    description: '最简链路：显式声明 config 门 → 未建卡出图被拒一次 → 建配置卡 → 出角色卡 → 出片',
    steps,
    checks: [
      { id: 'C1', kind: 'node-exists', title: '角色卡', nodeKind: 'image' },
      { id: 'C2', kind: 'node-exists', title: '单镜头', nodeKind: 'video' },
      { id: 'C3', kind: 'trace', mediaKind: 'videos', min: 1 },
      { id: 'C4', kind: 'no-real-comfy' },
      ...(withDeny ? [{ id: 'C5', kind: 'expect-denied', stepId: 'N1' }] : []),
    ],
  }
}

// ---------------------------------------------------------------------------
// 隔离快照小工具（用例 10）
// ---------------------------------------------------------------------------

/** 递归收集 path → mtimeMs；目录不存在返回 null。 */
function snapshotTree(root) {
  if (!existsSync(root)) return null
  const out = new Map()
  const walk = (dir, rel) => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.DS_Store') continue
      const abs = join(dir, entry.name)
      const key = rel ? `${rel}/${entry.name}` : entry.name
      let st
      try { st = statSync(abs) } catch { continue }
      out.set(key, st.mtimeMs)
      if (entry.isDirectory()) walk(abs, key)
    }
  }
  walk(root, '')
  return out
}

function diffSnapshot(before, after) {
  const changed = []
  const added = []
  for (const [key, value] of after) {
    if (!before.has(key)) added.push(key)
    else if (before.get(key) !== value) changed.push(key)
  }
  return { added, changed }
}

const listDirNames = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : null)

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

const startedAll = Date.now()
let totalMs = 0

async function main() {
  mkdirSync(SCEN_DIR, { recursive: true })
  mkdirSync(OUT_DIR, { recursive: true })
  mkdirSync(join(TMP, 'unit'), { recursive: true })

  // ---- 场景文件 -----------------------------------------------------------
  const fixture = join(ROOT, 'scripts', 'fixtures', 'skill-dryrun', 'story-minimal.json')
  const useFixture = existsSync(fixture)
  const happyScenarioPath = useFixture ? fixture : writeScenario('happy', scenarioHappy())
  const happySkill = useFixture
    ? (() => { try { return JSON.parse(readFileSync(fixture, 'utf8')).skill || SKILL } catch { return SKILL } })()
    : SKILL

  const unknownToolPath = writeScenario('unknown-tool', {
    schemaVersion: 1,
    skill: SKILL,
    name: 'unknown-tool',
    steps: [
      {
        id: 'X1', kind: 'tool', source: 'SKILL.md#流程', tool: 'comfy_generate_imag',
        args: { prompt: 'typo on purpose' }, expect: { ok: true },
      },
    ],
    checks: [],
  })

  const unknownArgPath = writeScenario('unknown-arg', {
    schemaVersion: 1,
    skill: SKILL,
    name: 'unknown-arg',
    description: '先建配置卡（排除配置门干扰），再传错参数名',
    steps: [
      {
        id: 'S1', kind: 'tool', source: 'SKILL.md#流程', tool: 'canvas_set_state',
        args: withConfigGate({ aspectRatio: '16:9', videoTier: 'fast' }), expect: { ok: true },
      },
      {
        id: 'S2', kind: 'tool', source: 'SKILL.md#流程', tool: 'comfy_generate_video',
        // 故意写错：mode 不是 comfy_generate_video 的参数（应该是 tier）
        args: videoArgs({ mode: 'fast' }),
        expect: { ok: true, mediaKind: 'videos' },
      },
    ],
    checks: [{ id: 'C1', kind: 'no-real-comfy' }],
  })

  const invalidPath = writeScenario('invalid-args', {
    schemaVersion: 1,
    skill: SKILL,
    name: 'invalid-args',
    steps: [
      {
        id: 'A1', kind: 'tool', source: 'SKILL.md#流程', tool: 'canvas_set_state',
        args: { aspectRatio: '16:9' }, expect: { ok: true },
      },
      {
        id: 'A2', kind: 'tool', source: 'SKILL.md#流程', tool: 'comfy_generate_video',
        args: videoArgs({ type: 'r9v' }), // 形状枚举外（tier 已从能力面删除）
        expect: { ok: true },
      },
      {
        // P2.5 后 comfy_generate_image 的 prompt 可在 nodeId+needs 时省略，
        // 所以「缺必填」换一个确定必填的参数来测（canvas_get_node 缺 nodeId）。
        id: 'A3', kind: 'tool', source: 'SKILL.md#流程', tool: 'canvas_get_node',
        args: {}, // 缺必填 nodeId
        expect: { ok: true },
      },
    ],
    checks: [],
  })

  const notEnforcedPath = writeScenario('not-enforced', {
    schemaVersion: 1,
    skill: SKILL,
    name: 'not-enforced',
    steps: [
      {
        id: 'S1', kind: 'tool', source: 'SKILL.md#流程', tool: 'canvas_put',
        args: { nodes: [{ kind: 'text', title: '备注', content: 'plain text' }] },
        note: 'canvas_put 写普通文本不受配置门约束 → 期望 deny 必须落空',
        expect: { deny: '配置门' },
      },
    ],
    checks: [],
  })

  const expectedDenyPath = writeScenario('expected-deny', {
    schemaVersion: 1,
    skill: SKILL,
    name: 'expected-deny',
    // v1.21：config 门缺省关。要构造"未建卡被拒"，画布必须**一开始**就是
    // 「没有配置卡 + 显式声明 config 门」。不能用 canvas_set_state 构造——它写任何配置
    // 都会把项目置 configured=true，"未建卡"这个前提就没了。
    preset: {
      project: {
        settings: {
          aspectRatio: '16:9',
          gates: { sources: [{ id: 'skill:test', reason: '本场景显式声明 config 门', gates: { config: { on: true } } }], manual: {}, confirmed: true },
        },
      },
    },
    steps: [
      {
        id: 'N1', kind: 'tool', source: 'SKILL.md#流程', tool: 'comfy_generate_video',
        args: videoArgs(), expect: { deny: '配置门' },
      },
    ],
    checks: [
      { id: 'C1', kind: 'expect-denied', stepId: 'N1' },
      { id: 'C2', kind: 'no-real-comfy' },
    ],
  })

  const coveragePath = writeScenario('coverage', {
    schemaVersion: 1,
    skill: SKILL,
    name: 'coverage-fail',
    steps: [
      {
        id: 'S1', kind: 'tool', source: 'SKILL.md#流程', tool: 'canvas_set_state',
        args: { aspectRatio: '16:9' }, expect: { ok: true },
      },
    ],
    checks: [{ id: 'C1', kind: 'coverage', require: ['STEP 99'] }],
  })

  const badVarPath = writeScenario('bad-var', {
    schemaVersion: 1,
    skill: SKILL,
    name: 'bad-var',
    steps: [
      {
        id: 'S1', kind: 'tool', source: 'SKILL.md#流程', tool: 'canvas_set_state',
        args: { flow: '${nope}' }, expect: { ok: true },
      },
    ],
    checks: [],
  })

  const badJsonPath = join(SCEN_DIR, '99-bad-json.json')
  writeFileSync(badJsonPath, '{ "schemaVersion": 1, "skill": "video-generate", "name": "broken", ')

  const optionalPath = writeScenario('optional', {
    schemaVersion: 1,
    skill: SKILL,
    name: 'optional',
    steps: [
      {
        id: 'S1', kind: 'tool', source: 'SKILL.md#流程', tool: 'canvas_set_state',
        args: { aspectRatio: '9:16' }, expect: { ok: true },
      },
      {
        id: 'S2', kind: 'tool', source: 'SKILL.md#流程', tool: 'canvas_put',
        args: { nodes: [{ kind: 'text', title: '备注', content: 'plain text' }] },
        optional: true,
        note: 'mock / 门覆盖不到的动作：期望被拒但实际没门 → 只算 info',
        expect: { deny: '配置门' },
      },
    ],
    checks: [
      { id: 'C1', kind: 'settings', path: 'aspectRatio', equals: '9:16' },
      { id: 'C2', kind: 'no-real-comfy' },
    ],
  })

  // 并发用例专用：只要一次图片采样就够证明两个 server 各自独立（比整条 happy 便宜）
  const cheapPath = writeScenario('cheap', {
    schemaVersion: 1,
    skill: SKILL,
    name: 'cheap',
    steps: [
      {
        id: 'S1', kind: 'tool', source: 'SKILL.md#流程', tool: 'canvas_set_state',
        args: { aspectRatio: '1:1', videoTier: 'fast', gatePlan: CONFIG_GATE_PLAN, gatesConfirmed: true }, expect: { ok: true },
      },
      {
        id: 'S2', kind: 'tool', source: 'SKILL.md#流程', tool: 'comfy_generate_image',
        args: { prompt: 'a plain square swatch, no text', title: '并发样张' },
        expect: { ok: true, mediaKind: 'images' },
      },
    ],
    checks: [
      { id: 'C1', kind: 'no-real-comfy' },
      { id: 'C2', kind: 'trace', mediaKind: 'images', min: 1 },
    ],
  })

  // ---- 隔离基线快照（用例 10 用；覆盖整批用例，口径更严） ----------------
  // 用例 1 的那次 happy 运行同时充当隔离样本（省一次冷启动）；重跑时换 out 目录，
  // 免得覆盖 case 1 已用于 --json purity 逐字节比对的那份 report.json。
  // 不复写 --session：fixture 自己声明的 session 有语义，隔离断言直接用 report 里那个值。
  let isoOut = 'happy'
  const realCanvas = join(ROOT, 'canvas')
  const skillsHome = join(homedir(), '.dsh', 'skills')
  const canvasBefore = listDirNames(realCanvas)
  let skillsBefore = snapshotTree(skillsHome)

  // ---- 人工问询账本：user 步骤带 ask → canvas_approve 绑定（同一套 post-execute 记账） ----
  const askLedgerPath = writeScenario('ask-ledger', {
    schemaVersion: 1,
    skill: SKILL,
    name: 'ask-ledger',
    description: 'user 步骤带 ask（模拟用户答选项卡）→ canvas_approve 能绑上人工凭据',
    steps: [
      { id: 'S1', kind: 'tool', source: 'SKILL.md#ask', tool: 'canvas_set_state', args: { aspectRatio: '9:16', videoTier: 'fast', gatePlan: { schemaVersion: 1, reason: '本场景显式声明 approval 门', gates: { approval: { on: true }, config: { on: true } } }, gatesConfirmed: true }, expect: { ok: true } },
      { id: 'S2', kind: 'tool', source: 'SKILL.md#ask', tool: 'comfy_generate_image', args: { prompt: 'a girl portrait', title: 'Mia 角色卡·三视图', character: 'Mia', card_variant: 'three' }, expect: { ok: true, mediaKind: 'images' } },
      { id: 'U1', kind: 'user', source: 'SKILL.md#ask', note: '用户选「锁定角色设计」', ask: { questions: [{ id: 'lock', question: 'Mia 的角色设计可以锁定吗？', options: [{ label: '锁定并继续' }, { label: '重出角色卡' }] }], answers: [{ id: 'lock', selected: ['锁定并继续'] }] } },
      { id: 'S3', kind: 'tool', source: 'SKILL.md#ask', tool: 'canvas_approve', args: { target: 'assets' }, expect: { ok: true } },
    ],
    checks: [{ id: 'C1', kind: 'approval', target: 'assets' }],
  })

  // ---- 起跑：每个用例一个独立子进程 / 独立 --out，有界并发 ---------------
  const plan = [
    ['happy', () => runScenario('happy', happyScenarioPath, { out: 'happy', skill: happySkill })],
    ['unknownTool', () => runScenario('unknownTool', unknownToolPath, { out: 'unknown-tool' })],
    ['unknownArg', () => runScenario('unknownArg', unknownArgPath, { out: 'unknown-arg' })],
    ['invalid', () => runScenario('invalid', invalidPath, { out: 'invalid-args' })],
    ['notEnforced', () => runScenario('notEnforced', notEnforcedPath, { out: 'not-enforced' })],
    ['expectedDeny', () => runScenario('expectedDeny', expectedDenyPath, { out: 'expected-deny' })],
    ['coverage', () => runScenario('coverage', coveragePath, { out: 'coverage' })],
    ['badVar', () => runScenario('badVar', badVarPath, { out: 'bad-var' })],
    ['badJson', () => runScenario('badJson', badJsonPath, { out: 'bad-json' })],
    ['optional', () => runScenario('optional', optionalPath, { out: 'optional' })],
    ['askLedger', () => runScenario('askLedger', askLedgerPath, { out: 'ask-ledger', skill: SKILL })],
  ]
  const ran = await pool(plan.map(([, thunk]) => thunk), Math.min(JOBS, plan.length))
  const got = Object.fromEntries(ran.map((r) => [r.key, r]))
  const { unknownTool, unknownArg, invalid, notEnforced, expectedDeny, coverage, badVar, badJson, optional, askLedger } = got
  let happy = got.happy
  let happyOut = 'happy'
  let happyUsedFixture = useFixture

  // fixture 只是「拿真实 skill 跑通一条长链路」的便利样本；它若正在被改写（半份 JSON → exit 2）
  // 不该让引擎冒烟变红：回退到内联最小场景，并把这件事写在输出里。
  if (useFixture && !happy.rep) {
    happyUsedFixture = false
    happyOut = 'happy-inline'
    note(`fixture 运行没产出可解析 report（exit ${happy.res.code}）→ 回退到内联最小场景`)
    const inlinePath = writeScenario('happy-inline', scenarioHappy())
    happy = await runScenario('happy', inlinePath, { out: happyOut, skill: SKILL })
  }
  isoOut = happyOut

  // 隔离对账：跑完再取一次快照
  let canvasAfter = listDirNames(realCanvas)
  let skillsAfter = snapshotTree(skillsHome)
  let skillsDiff = skillsBefore && skillsAfter ? diffSnapshot(skillsBefore, skillsAfter) : null
  let isoRuns = [happy.res]
  let isoRep = happy.rep
  if (skillsDiff && (skillsDiff.added.length || skillsDiff.changed.length)) {
    // 本机可能同时有别的进程在同步 ~/.dsh/skills：单独重跑一次、只把这次运行夹在中间再判。
    note(`~/.dsh/skills 在本批运行窗口内有变动（${skillsDiff.added.length} 新增 / ${skillsDiff.changed.length} 改 mtime）→ 单独重跑一次收紧窗口`)
    skillsBefore = snapshotTree(skillsHome)
    isoOut = 'isolation-retry'
    const tight = await runScenario('happy', happyScenarioPath, { out: isoOut, skill: happyUsedFixture ? happySkill : SKILL })
    skillsAfter = snapshotTree(skillsHome)
    skillsDiff = skillsBefore && skillsAfter ? diffSnapshot(skillsBefore, skillsAfter) : null
    isoRep = tight.rep
    isoRuns = [tight.res]
    canvasAfter = listDirNames(realCanvas)
  }

  // =========================================================================
  // 1. HAPPY
  // =========================================================================
  section('1. HAPPY — 配置门 → 建卡 → 卡 → 片（exit 0 / verdict pass / report 可解析）', [happy.res])
  const happyRep = happy.rep
  if (happyUsedFixture) note('使用随仓库的场景 fixture：scripts/fixtures/skill-dryrun/story-minimal.json（真实 skill 长链路）')
  else note('内联最小场景（配置门 deny → set_state → 卡 → 片），skill = ' + SKILL)
  ok(happy.res.code === 0, '退出码 0（无 blocker / major）')
  ok(!!happyRep, '--json stdout 可解析为 report')
  ok(happyRep?.verdict === 'pass', 'verdict = pass')
  ok(happyRep?.counts?.blocker === 0 && happyRep?.counts?.major === 0,
    `counts.blocker=0 且 major=0（实际 ${JSON.stringify(happyRep?.counts)}）`)
  ok(Array.isArray(happyRep?.steps) && happyRep.steps.length >= 2, `report.steps 是数组且 ≥2 步（实际 ${happyRep?.steps?.length}）`)
  ok(Array.isArray(happyRep?.checks) && happyRep.checks.length > 0, `report.checks 非空（实际 ${happyRep?.checks?.length}）`)
  ok(failedChecks(happyRep).length === 0,
    '每个 check 都是 pass' + (failedChecks(happyRep).length ? `（异常：${failedChecks(happyRep).map((c) => c.id + '=' + c.status).join(',')}）` : ''))
  ok(!!happyRep?.coverage && Array.isArray(happyRep.coverage.skillSteps), 'report.coverage.skillSteps 存在')
  ok(Array.isArray(happyRep?.gates) && happyRep.gates.length > 0, `report.gates 非空（${happyRep?.gates?.length} 道门）`)
  ok((happyRep?.stats?.mockPrompts || 0) > 0, `stats.mockPrompts > 0（实际 ${happyRep?.stats?.mockPrompts}）`)
  let diskRep = null
  try { diskRep = JSON.parse(readFileSync(join(OUT_DIR, happyOut, 'report.json'), 'utf8')) } catch { diskRep = null }
  ok(!!diskRep && diskRep.verdict === 'pass', 'report.json 落盘、可解析、verdict=pass')
  ok(existsSync(join(OUT_DIR, happyOut, 'report.md')), 'report.md 落盘')
  if (!happyUsedFixture) {
    ok(stepOf(happyRep, 'N1')?.status === 'denied', '未建配置卡时首次生成被门禁拦下（N1=denied）')
    ok(stepOf(happyRep, 'S2')?.status === 'ok' && stepOf(happyRep, 'S2')?.mediaKind === 'images', '建卡后出图成功且产物类别=images')
    ok(stepOf(happyRep, 'S3')?.status === 'ok' && stepOf(happyRep, 'S3')?.mediaKind === 'videos', '出片成功且产物类别=videos')
  }

  // =========================================================================
  // 2. UNKNOWN TOOL
  // =========================================================================
  // =========================================================================
  // 1b. ASK LEDGER
  // =========================================================================
  section('1b. ASK LEDGER — user 步骤带 ask → canvas_approve 绑定人工凭据', [askLedger.res])
  const askRep = askLedger.rep
  ok(askLedger.res.code === 0, '退出码 0（无 blocker / major）')
  ok(askRep?.verdict === 'pass', 'verdict = pass')
  ok(/问询账本/.test(String(askRep?.steps?.find((x) => x.id === 'U1')?.actual || '')), 'user 步骤的模拟答复已记入问询账本')
  ok(askRep?.steps?.find((x) => x.id === 'S3')?.status === 'ok', 'canvas_approve 绑定人工凭据成功（未被「没问过人」拒绝）')

  section('2. UNKNOWN TOOL — 场景写了不存在的工具名 → unknown-tool blocker（exit 1）', [unknownTool.res])
  const utRep = unknownTool.rep
  ok(unknownTool.res.code === 1, '退出码 1')
  ok(findingsOf(utRep, 'unknown-tool').length === 1, '恰好一条 unknown-tool finding')
  ok(findingsOf(utRep, 'unknown-tool')[0]?.severity === 'blocker', 'unknown-tool 严重度 = blocker')
  ok(stepOf(utRep, 'X1')?.status === 'error', '该步骤状态 = error')
  ok((utRep?.stats?.mockPrompts || 0) === 0, '没有发任何假采样（工具根本没执行）')
  ok(utRep?.verdict === 'fail', 'verdict = fail')

  // =========================================================================
  // 3. UNKNOWN ARG
  // =========================================================================
  section('3. UNKNOWN ARG — comfy_generate_video 传 mode 而不是 tier → unknown-arg major（exit 1）', [unknownArg.res])
  const uaRep = unknownArg.rep
  ok(unknownArg.res.code === 1, '退出码 1')
  ok(findingsOf(uaRep, 'unknown-arg').length === 1, '恰好一条 unknown-arg finding')
  ok(findingsOf(uaRep, 'unknown-arg')[0]?.severity === 'major', 'unknown-arg 严重度 = major')
  ok(String(findingsOf(uaRep, 'unknown-arg')[0]?.title || '').includes('mode'), 'finding 指名了未知参数 mode')
  ok(stepOf(uaRep, 'S2')?.status === 'ok', '工具本身仍执行成功（未知参数被静默忽略）')
  ok(findingsOf(uaRep, 'unexpected-deny').length === 0 && findingsOf(uaRep, 'invalid-args').length === 0,
    '没有被配置门 / 参数校验抢答（证明 unknown-arg 是独立暴露的）')
  ok(uaRep?.counts?.major === 1, `counts.major = 1（实际 ${uaRep?.counts?.major}）`)

  // =========================================================================
  // 4. INVALID ENUM + MISSING REQUIRED
  // =========================================================================
  section('4. INVALID ENUM + MISSING REQUIRED — 两条 invalid-args blocker（exit 1）', [invalid.res])
  const iaRep = invalid.rep
  const invalidFindings = findingsOf(iaRep, 'invalid-args')
  ok(invalid.res.code === 1, '退出码 1')
  ok(invalidFindings.length === 2, `恰好两条 invalid-args finding（实际 ${invalidFindings.length}）`)
  ok(invalidFindings.every((f) => f.severity === 'blocker'), '两条都是 blocker')
  ok(invalidFindings.some((f) => /r9v|bogus/.test(f.title + f.actual)), '一条报枚举越界（type=r9v / asset_kind=bogus）')
  ok(invalidFindings.some((f) => /nodeId|node_id/i.test(f.title + f.actual)), '一条报缺少必填 nodeId')
  ok(iaRep?.counts?.blocker === 2, `counts.blocker = 2（实际 ${iaRep?.counts?.blocker}）`)
  ok(stepOf(iaRep, 'A2')?.status === 'error' && stepOf(iaRep, 'A3')?.status === 'error', '两条调用都没进入执行（status=error）')

  // =========================================================================
  // 5. GATE NOT ENFORCED
  // =========================================================================
  section('5. GATE NOT ENFORCED — 声称「会被配置门拒」但工具根本没门 → gate-not-enforced（exit 1）', [notEnforced.res])
  const neRep = notEnforced.rep
  ok(notEnforced.res.code === 1, '退出码 1')
  ok(findingsOf(neRep, 'gate-not-enforced').length === 1, '恰好一条 gate-not-enforced finding')
  ok(findingsOf(neRep, 'gate-not-enforced')[0]?.severity === 'blocker', 'gate-not-enforced 严重度 = blocker')
  ok(stepOf(neRep, 'S1')?.status === 'ok', '动作实际执行了（status=ok ⇒ 确实是「没门」而不是「门拒」）')
  ok(neRep?.counts?.blocker === 1, `counts.blocker = 1（实际 ${neRep?.counts?.blocker}）`)

  // =========================================================================
  // 6. EXPECTED DENY WORKS
  // =========================================================================
  section('6. EXPECTED DENY — 未建配置卡就生成：步骤 denied、无 blocker/major、exit 0', [expectedDeny.res])
  const edRep = expectedDeny.rep
  ok(expectedDeny.res.code === 0, '退出码 0（期望的拒绝不算失败）')
  ok(stepOf(edRep, 'N1')?.status === 'denied', 'step status = denied')
  ok(blocking(edRep).length === 0, `没有 blocker / major finding（实际 ${blocking(edRep).length}）`)
  ok(/config/i.test(String(stepOf(edRep, 'N1')?.deniedBy || '')), `deniedBy 指向配置门（${stepOf(edRep, 'N1')?.deniedBy || '空'}）`)
  ok(String(stepOf(edRep, 'N1')?.actual || '').includes('配置门'), '拒绝理由里含「配置门」')
  ok(edRep?.stats?.denies === 1, `stats.denies = 1（实际 ${edRep?.stats?.denies}）`)
  ok(checkOf(edRep, 'expect-denied')?.status === 'pass', 'expect-denied check = pass')
  ok(edRep?.verdict === 'pass', 'verdict = pass')

  // =========================================================================
  // 7. COVERAGE REQUIRE FAIL
  // =========================================================================
  section('7. COVERAGE — coverage 要求 STEP 99（没人覆盖）→ missing-artifact blocker（exit 1）', [coverage.res])
  const covRep = coverage.rep
  ok(coverage.res.code === 1, '退出码 1')
  ok(findingsOf(covRep, 'missing-artifact').length === 1, '恰好一条 missing-artifact finding')
  ok(findingsOf(covRep, 'missing-artifact')[0]?.severity === 'blocker', 'missing-artifact 严重度 = blocker')
  ok(/99/.test(String(findingsOf(covRep, 'missing-artifact')[0]?.actual || '')), 'finding 里指出了未覆盖的 STEP 99')
  ok(checkOf(covRep, 'coverage')?.status === 'fail', 'coverage check = fail')
  ok(covRep?.counts?.blocker === 1, `counts.blocker = 1（实际 ${covRep?.counts?.blocker}）`)

  // =========================================================================
  // 8. EXIT 2
  // =========================================================================
  section('8. EXIT 2 — (a) 未定义变量 ${nope}；(b) 非法 JSON', [badVar.res, badJson.res])
  ok(badVar.res.code === 2, '未定义变量：退出码 2')
  ok(/变量/.test(badVar.res.stderr), 'stderr 提到「变量」')
  ok(String(badVar.res.stderr).includes('nope'), 'stderr 指名了缺失的变量 nope')
  ok(badVar.res.stdout.trim() === '', '标准输出为空（没打印半份 report）')
  ok(!existsSync(join(OUT_DIR, 'bad-var', 'report.json')), '没有写出 report.json')
  ok(badJson.res.code === 2, '非法 JSON：退出码 2')
  ok(/JSON/.test(badJson.res.stderr), 'stderr 提到 JSON')
  ok(badJson.res.stdout.trim() === '', '标准输出为空')

  // =========================================================================
  // 9. --json PURITY（复用用例 1 的那次 --json 运行）
  // =========================================================================
  section('9. --json PURITY — stdout 必须是纯 JSON，前后没有任何多余行（含 mock 启动行）', [happy.res])
  const pureOut = happy.res.stdout
  ok(pureOut.trim().startsWith('{'), 'stdout 第一个非空白字符是 {')
  ok(pureOut.trim().endsWith('}'), 'stdout 最后一个非空白字符是 }')
  ok(!pureOut.includes('[mock-comfy]'), 'stdout 里没有 mock 启动行 [mock-comfy]')
  let pureParsed = null
  try { pureParsed = JSON.parse(pureOut) } catch { pureParsed = null }
  ok(!!pureParsed && pureParsed.tool === 'skill-dryrun', 'stdout 整体可解析且 tool=skill-dryrun')
  let diskRaw = ''
  try { diskRaw = readFileSync(join(OUT_DIR, happyOut, 'report.json'), 'utf8') } catch { diskRaw = '' }
  ok(!!diskRaw && pureOut.trim() === diskRaw.trim(), 'stdout 与 report.json 逐字节相同（除尾部换行）')

  // =========================================================================
  // 10. ISOLATION
  // =========================================================================
  section('10. ISOLATION — 不碰真实画布、不连 8188、沙箱在临时目录、不改 ~/.dsh/skills', isoRuns)
  ok(isoRuns[0]?.code === 0 && isoRep?.verdict === 'pass', '隔离用的那次运行本身是 pass')
  const isoSession = String(isoRep?.sandbox?.sessionId || '')
  ok(isoSession.length >= 4, `report 里带沙箱 sessionId（${isoSession || '空'}）`)
  // (a) 真实画布没有被写入
  ok(!existsSync(join(realCanvas, isoSession)), `真实画布没有 canvas/${isoSession}/ 目录`)
  if (canvasBefore && canvasAfter) {
    const added = canvasAfter.filter((n) => !canvasBefore.includes(n))
    if (added.length) note(`真实 canvas/ 里出现了其它会话目录（${added.join(', ')}）——不是本次运行写的（本会话目录未出现）`)
    else note('真实 canvas/ 的会话目录集合没有变化')
  } else {
    ok(canvasAfter === null, '仓库根 canvas/ 运行后仍然不存在（没有被动创建）')
  }
  // (b) 没碰真 ComfyUI
  const noReal = checkOf(isoRep, 'no-real-comfy')
  ok(noReal?.status === 'pass', `no-real-comfy check = pass（${noReal?.detail || '—'}）`)
  ok(/127\.0\.0\.1:\d+/.test(String(noReal?.detail || '')), 'mock URL 是本机临时端口')
  ok(!String(noReal?.detail || '').includes(':8188'), 'mock URL 不是真实 ComfyUI 的 8188')
  ok(!JSON.stringify(isoRep).includes(':8188'), '整份 report 里没有出现 :8188')
  ok((isoRep?.stats?.mockPrompts || 0) > 0, `假采样确实发生过（mockPrompts=${isoRep?.stats?.mockPrompts}）`)
  // (c) 沙箱根在临时目录下
  const isoRoot = resolve(OUT_DIR, isoOut)
  ok(String(isoRep?.sandbox?.root || '') === isoRoot, `sandbox.root 指向临时目录（${isoRep?.sandbox?.root}）`)
  ok(existsSync(join(isoRoot, 'workspace', 'canvas', isoSession, 'project.json')),
    '沙箱内画布真的落在 <out>/workspace/canvas/<session>/project.json')
  ok(!isoRoot.startsWith(realCanvas), '沙箱根不在真实 canvas/ 下面')
  // (d) ~/.dsh/skills 没被这次运行改过
  if (skillsBefore === null) {
    note(`~/.dsh/skills 不存在（${skillsHome}）→ 跳过 mtime 快照子断言`)
  } else {
    ok(!!skillsDiff && skillsDiff.added.length === 0 && skillsDiff.changed.length === 0,
      `~/.dsh/skills 未被修改（新增 ${skillsDiff?.added.length ?? '?'} / 改 mtime ${skillsDiff?.changed.length ?? '?'}${skillsDiff?.changed.length ? '：' + skillsDiff.changed.slice(0, 5).join(', ') : ''}）`)
  }

  // =========================================================================
  // 11. MOCK CORE UNIT
  // =========================================================================
  section('11. MOCK CORE UNIT — makePng 尺寸 / makeMp4 可被 probeMp4 解析 / makeWav 时长')
  {
    const png = makePng(320, 200)
    ok(png[0] === 0x89 && png.toString('latin1', 1, 4) === 'PNG', 'makePng 输出合法 PNG 签名（\\x89PNG）')
    ok(png.toString('latin1', 12, 16) === 'IHDR', 'IHDR chunk 在偏移 12')
    ok(png.readUInt32BE(16) === 320, `IHDR 宽 = 320（实际 ${png.readUInt32BE(16)}）`)
    ok(png.readUInt32BE(20) === 200, `IHDR 高 = 200（实际 ${png.readUInt32BE(20)}）`)

    const mp4Path = join(TMP, 'unit', 'mock-480x832-158f.mp4')
    writeFileSync(mp4Path, makeMp4({ w: 480, h: 832, fps: 24, frames: 158 }))
    const probe = probeMp4(mp4Path)
    ok(probe.w === 480, `probeMp4 宽 = 480（实际 ${probe.w}）`)
    ok(probe.h === 832, `probeMp4 高 = 832（实际 ${probe.h}）`)
    ok(probe.frames === 158, `probeMp4 帧数 = 158（实际 ${probe.frames}）`)
    ok(probe.hasAudio === true, 'probeMp4 认为有音轨')
    ok(probe.duration !== null && Math.abs(probe.duration - 6.58) < 0.05,
      `probeMp4 时长 ≈ 6.58s（158/24，实际 ${probe.duration}）`)

    const wav = makeWav(3)
    ok(wav.toString('latin1', 0, 4) === 'RIFF' && wav.toString('latin1', 8, 12) === 'WAVE', 'makeWav 有 RIFF/WAVE 头')
    ok(wav.toString('latin1', 36, 40) === 'data', '有 data chunk')
    const dataLen = wav.readUInt32LE(40)
    const byteRate = wav.readUInt32LE(28)
    ok(wav.length === 44 + dataLen, `容器长度 = 44 + data 长度（${wav.length} = 44 + ${dataLen}）`)
    ok(byteRate > 0 && Math.abs(dataLen / byteRate - 3) < 0.02,
      `data 长度 ≈ 3 秒（dataLen=${dataLen} / byteRate=${byteRate} = ${(dataLen / byteRate).toFixed(3)}s）`)
  }

  // =========================================================================
  // 12. OPTIONAL STEPS
  // =========================================================================
  section('12. OPTIONAL — optional:true 的失败步骤降级为 skipped + info finding（exit 0）', [optional.res])
  const optRep = optional.rep
  const optFindings = findingsOf(optRep, 'gate-not-enforced')
  ok(optional.res.code === 0, '退出码 0（optional 失败不判死）')
  ok(optRep?.verdict === 'pass', 'verdict = pass')
  ok(stepOf(optRep, 'S2')?.status === 'skipped', `optional 步骤状态 = skipped（实际 ${stepOf(optRep, 'S2')?.status}）`)
  ok(optFindings.length === 1 && optFindings[0].severity === 'info', '失败被降级成一条 info finding')
  ok(String(optFindings[0]?.title || '').includes('[optional]'), 'info finding 标题带 [optional] 标记')
  ok(optRep?.counts?.blocker === 0 && optRep?.counts?.major === 0, 'counts 里没有 blocker / major')
  ok(optRep?.counts?.info >= 1, `counts.info ≥ 1（实际 ${optRep?.counts?.info}）`)
  ok(failedChecks(optRep).length === 0,
    '其他 check 全 pass' + (failedChecks(optRep).length ? `（异常：${failedChecks(optRep).map((c) => c.id + '=' + c.status).join(',')}）` : ''))
  ok(stepOf(optRep, 'S1')?.status === 'ok', '同一场景里的正常步骤不受影响（S1=ok）')

  // =========================================================================
  // 13. CONCURRENT SAFETY
  // =========================================================================
  section('13. CONCURRENT — 两个 --out 并行跑，端口 0 各自分配，互不冲突')
  const concurrentStarted = Date.now()
  const [conA, conB] = await Promise.all([
    runScenario('concurrentA', cheapPath, { out: 'concurrent-a', session: 'smoke-concurrent-a' }),
    runScenario('concurrentB', cheapPath, { out: 'concurrent-b', session: 'smoke-concurrent-b' }),
  ])
  lastRuns = [conA.res, conB.res]
  const conMs = Date.now() - concurrentStarted
  const portOf = (rep) => {
    const detail = String(checkOf(rep, 'no-real-comfy')?.detail || '')
    const m = detail.match(/127\.0\.0\.1:(\d+)/)
    return m ? Number(m[1]) : null
  }
  const portA = portOf(conA.rep)
  const portB = portOf(conB.rep)
  ok(conA.res.code === 0, `并行运行 A 退出码 0（两个并行共 ${conMs}ms）`)
  ok(conB.res.code === 0, '并行运行 B 退出码 0')
  ok(conA.rep?.verdict === 'pass' && conB.rep?.verdict === 'pass', '两份 report 都是 verdict=pass')
  ok((conA.rep?.stats?.mockPrompts || 0) > 0 && (conB.rep?.stats?.mockPrompts || 0) > 0, '两次运行都真的发了假采样')
  ok(!!portA && !!portB && portA !== portB, `两次运行的假 ComfyUI 端口不同（${portA} ≠ ${portB}，端口 0 = 系统分配）`)
  ok(String(conA.rep?.sandbox?.root) === resolve(OUT_DIR, 'concurrent-a')
    && String(conB.rep?.sandbox?.root) === resolve(OUT_DIR, 'concurrent-b'), '两次运行的沙箱根各自独立且正确')
  ok(existsSync(join(OUT_DIR, 'concurrent-a', 'report.json')) && existsSync(join(OUT_DIR, 'concurrent-b', 'report.json')),
    '两份 report.json 都落盘了（没有互相覆盖）')

  totalMs = Date.now() - startedAll
}

// ---------------------------------------------------------------------------
// 收尾
// ---------------------------------------------------------------------------

await main()

const total = pass + fail
console.log('')
if (totalMs) console.log(`耗时 ${(totalMs / 1000).toFixed(1)}s（${total} 条断言，并发度 ${JOBS}）`)
console.log(fail === 0 ? `✓ ${pass}/${total}` : `✗ ${pass}/${total}（${fail} 条失败）`)

if (KEEP) {
  console.log(`（--keep：产物保留在 ${TMP}）`)
} else {
  try { rmSync(TMP, { recursive: true, force: true }) } catch { /* 清理失败不影响结论 */ }
  // 顺手收掉空的父目录（还有别的实例在跑时 rmdir 会失败，忽略）
  try { rmdirSync(TMP_ROOT) } catch { /* 非空 / 不存在都无所谓 */ }
}

if (fail > 0) process.exitCode = 1
