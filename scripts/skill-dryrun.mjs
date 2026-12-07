#!/usr/bin/env node
/**
 * scripts/skill-dryrun.mjs — skill 试运行调试器（engine CLI）
 *
 * 不真正生成：真工具 + 真门禁 + 假 ComfyUI，沙箱里把 skill 的执行逻辑跑一遍，
 * 把「skill 说的」与「工具/门禁实际做的」逐条对账，产出 report.json / report.md。
 *
 * 用法：
 *   node scripts/skill-dryrun.mjs --skill <name|path> --scenario <file.json> [--out DIR] [--json] [--quiet]
 *   node scripts/skill-dryrun.mjs --skill <name|path> --list-steps
 *
 * 退出码：0 = pass（无 blocker/major）；1 = 有阻断项；2 = 用法/场景/环境错误。
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadSkill, stepIdOfSource } from './skill-dryrun/skilldoc.mjs'
import { ScenarioError, loadScenario } from './skill-dryrun/scenario.mjs'
import { createRuntime, describeGates, executeScenario, makeSandbox } from './skill-dryrun/runner.mjs'
import { runChecks } from './skill-dryrun/checks.mjs'
import { buildReport, renderConsole, renderMarkdown, packageVersion } from './skill-dryrun/report.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')

const argv = process.argv.slice(2)
const argOf = (name, dflt = '') => {
  const i = argv.indexOf('--' + name)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt
}
const flag = (name) => argv.includes('--' + name)

function usage(code = 2) {
  console.error(`用法：
  node scripts/skill-dryrun.mjs --skill <name|path> --scenario <file.json> [--out DIR] [--json] [--quiet]
  node scripts/skill-dryrun.mjs --skill <name|path> --list-steps

  --skill        skill 名（skills/<name> 或 ~/.dsh/skills/<name>）或目录路径
  --scenario     场景 JSON（见 skills/skill-dryrun-debugger/references/scenario-format.md）
  --out          产物目录（缺省 <当前工作区>/.tmp-skill-dryrun/runs/<时间戳>-<skill>-<scenario>）
  --session      沙箱 sessionId（缺省由场景/名称推导）
  --json         只把 report.json 打到 stdout
  --quiet        不打印 mock-comfy 启动行与进度
  --no-keep      结束后删除沙箱（仍打印摘要；报告文件也会被删，CI 请自己传 --out）
  --force-clean  允许清理「已存在但没有沙箱标记」的 --out 目录（危险：会删该目录下的 workspace/ 与 mock/）
  --list-steps   只打印 skill 的 STEP 标题，不执行
  --list-tools   只打印可用工具（名称 + 必填 + 枚举参数），不执行
  --scaffold     按 skill 的 STEP 生成场景骨架 JSON（打印到 stdout），不执行
`)
  process.exit(code)
}

if (flag('help') || argv.includes('-h')) usage(0)
if (!argOf('skill') && !flag('list-steps') && !flag('list-tools')) usage(2)
if (argv.includes('--workflow')) {
  console.error('skill-dryrun: 不接受 --workflow（实现由配置解析；这里只跑能力+档位）')
  usage(2)
}

// ---------------------------------------------------------------------------
// 0) 纯查询模式（不需要 --skill）
// ---------------------------------------------------------------------------
if (flag('list-tools')) {
  const { _internals } = await import('../lib/index.js')
  for (const tool of _internals.makeTools()) {
    const props = tool.parameters?.properties || {}
    const required = new Set(tool.parameters?.required || [])
    const bits = Object.entries(props).map(([name, schema]) => {
      const marks = []
      if (required.has(name)) marks.push('*')
      if (schema.enum) marks.push(`[${schema.enum.join('|')}]`)
      if (schema.type) marks.push(schema.type)
      return `${name}${marks.length ? ':' + marks.join('') : ''}`
    })
    console.log(`${tool.name}\t${bits.join(' ')}`)
  }
  process.exit(0)
}

// ---------------------------------------------------------------------------
// 1) skill
// ---------------------------------------------------------------------------
let skill
try {
  skill = loadSkill(argOf('skill'), repoRoot)
} catch (error) {
  console.error(`✗ ${error?.message || error}`)
  process.exit(2)
}

if (flag('scaffold')) {
  const steps = skill.steps.length
    ? skill.steps.map((s) => ({
      id: `S${s.id}`,
      kind: 'note',
      source: `STEP ${s.id}`,
      note: `TODO: 按 STEP ${s.id}（${s.title || '无标题'}）写具体工具调用或用户选择`,
    }))
    : [{ id: 'S1', kind: 'note', source: '', note: 'TODO: 这个 skill 没有 STEP 标题，按小节自己拆步骤' }]
  const skeleton = {
    schemaVersion: 1,
    skill: skill.name,
    name: `${skill.name}-dryrun`,
    description: 'TODO: 本次试运行验证哪条路径、已知不验证什么',
    steps,
    checks: [
      { id: 'C1', kind: 'no-real-comfy' },
      { id: 'C2', kind: 'coverage', require: skill.steps.map((s) => `STEP ${s.id}`) },
    ],
  }
  process.stdout.write(JSON.stringify(skeleton, null, 2) + '\n')
  process.exit(0)
}

if (flag('list-steps')) {
  console.log(`# ${skill.name}（${skill.skillMd}）`)
  if (!skill.steps.length) console.log('（没有解析到 `## STEP n` 标题；场景可只用 note/user 步骤）')
  for (const s of skill.steps) console.log(`STEP ${s.id}\tL${s.line}\t${s.title}`)
  process.exit(0)
}

// ---------------------------------------------------------------------------
// 2) scenario
// ---------------------------------------------------------------------------
const scenarioFile = argOf('scenario')
if (!scenarioFile) usage(2)
let scenario
let scenarioWarnings = []
try {
  const loaded = loadScenario(resolve(scenarioFile))
  scenario = loaded.scenario
  scenarioWarnings = loaded.warnings
} catch (error) {
  if (error instanceof ScenarioError) {
    console.error(`✗ ${error.message}`)
    for (const detail of error.details || []) console.error(`  - ${detail}`)
    process.exit(2)
  }
  throw error
}
if (scenario.skill && scenario.skill !== skill.name && !scenario.skill.includes('/')) {
  scenarioWarnings.push(`场景声明的 skill=${scenario.skill}，本次按 --skill=${skill.name} 执行`)
}

// ---------------------------------------------------------------------------
// 3) sandbox + run
// ---------------------------------------------------------------------------
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const safe = (s) => String(s || '').replace(/[^\w.-]+/g, '-')
// 缺省产物目录落在**当前工作区**（不是插件包根：装机后包目录可能只读，也不该被写脏）
const outDir = resolve(argOf('out') || join(process.cwd(), '.tmp-skill-dryrun', 'runs', `${stamp}-${safe(skill.name)}-${safe(scenario.name)}`))
const sessionId = argOf('session') || scenario.session?.id || `dryrun-${safe(skill.name)}-${safe(scenario.name)}`.slice(0, 64)
let sandbox
try {
  sandbox = makeSandbox(outDir, sessionId, { forceClean: flag('force-clean') })
} catch (error) {
  console.error(`✗ ${error?.message || error}`)
  process.exit(2)
}
const quiet = flag('quiet')
const startedAt = Date.now()

let runtimeHandle
try {
  // --json 必须输出纯 JSON：mock 的启动行也不能走 stdout
  runtimeHandle = await createRuntime({ sandbox, skill, scenario, quiet: quiet || flag('json') })
} catch (error) {
  console.error('✗ 起运行环境失败：', error?.stack || error)
  process.exit(2)
}
const { run, close } = runtimeHandle

let report
try {
  const executed = await executeScenario(run)
  const project = (await import('./skill-dryrun/checks.mjs')).loadProject(sandbox.workspace, sandbox.sessionId)
  const checked = await runChecks({
    project,
    trace: run.mock.trace,
    checks: scenario.checks,
    skill,
    scenarioSteps: scenario.steps,
    steps: executed.steps,
    runtime: run,
  })
  report = buildReport({
    repoRoot, skill, scenario, sandbox,
    steps: executed.steps,
    findings: [...executed.findings, ...checked.findings],
    checks: checked,
    coverage: checked.coverage,
    runtime: run,
    startedAt,
    durationMs: Date.now() - startedAt,
    gates: describeGates(run),
    scenarioWarnings,
  })
  writeFileSync(join(sandbox.root, 'report.json'), JSON.stringify(report, null, 2))
  writeFileSync(join(sandbox.root, 'report.md'), renderMarkdown(report) + '\n')
} catch (error) {
  if (error instanceof ScenarioError) {
    console.error(`✗ ${error.message}`)
    for (const detail of error.details || []) console.error(`  - ${detail}`)
    await close()
    process.exit(2)
  }
  console.error('✗ 试运行异常：', error?.stack || error)
  await close()
  process.exit(2)
} finally {
  await close()
}

if (flag('json')) {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
} else if (!quiet) {
  console.log(renderConsole(report))
}

if (flag('no-keep')) {
  try { rmSync(sandbox.root, { recursive: true, force: true }) } catch { /* 忽略清理失败 */ }
}

process.exitCode = report.verdict === 'pass' ? 0 : 1
