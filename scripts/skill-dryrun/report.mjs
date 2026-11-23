/**
 * scripts/skill-dryrun/report.mjs — 把一次试运行组织成 report.json / report.md
 *
 * 报告的目标读者有两个：调试 agent（读 JSON 做归因）和人（读 md 一眼看懂哪里不对）。
 * verdict 只看 blocker + major：minor/info 不阻断，但必须出现在表里，不能静默。
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const SEVERITIES = ['blocker', 'major', 'minor', 'info']

function hashFile(file) {
  try {
    return 'sha256:' + createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16)
  } catch {
    return 'sha256:unknown'
  }
}

export function packageVersion(repoRoot) {
  try {
    return JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export function buildReport({
  repoRoot, skill, scenario, sandbox, steps, findings, checks, coverage,
  runtime, startedAt, durationMs, gates, scenarioWarnings = [],
}) {
  const counts = { blocker: 0, major: 0, minor: 0, info: 0 }
  for (const f of findings) counts[f.severity] = (counts[f.severity] || 0) + 1
  const verdict = counts.blocker === 0 && counts.major === 0 ? 'pass' : 'fail'
  const trace = runtime.mock.trace
  return {
    schemaVersion: 1,
    tool: 'skill-dryrun',
    version: packageVersion(repoRoot),
    skill: { name: skill.name, path: skill.skillMd, hash: skill.hash },
    scenario: {
      name: scenario.name,
      path: scenario.file,
      hash: hashFile(scenario.file),
    },
    startedAt: new Date(startedAt).toISOString(),
    durationMs,
    sandbox: { root: sandbox.root, workspace: sandbox.workspace, sessionId: sandbox.sessionId },
    verdict,
    counts,
    gates,
    steps,
    checks: checks.results,
    coverage,
    findings: sortFindings(findings),
    stats: {
      mockPrompts: trace.filter((l) => l.kind === 'prompt').length,
      mockUploads: trace.filter((l) => l.kind === 'upload').length,
      toolCalls: steps.filter((s) => s.kind === 'tool').length,
      denies: steps.filter((s) => s.status === 'denied').length,
      byKind: runtime.mock.stats.byKind,
    },
    scenarioWarnings,
    limitations: LIMITATIONS_TEXT,
  }
}

const LIMITATIONS_TEXT = [
  '假 ComfyUI 只保证流程 / 参数 / 门禁正确：产物是占位媒体（PNG 尺寸真实、MP4 只有容器头、WAV 静音）。',
  '观感、角色一致性、口型、字幕烧录、模型质量无法验证——需要真机抽帧人工核对。',
  'ffmpeg 被强制关闭（DSH_SVS_DRYRUN=1）：拼接 / 抽音轨 / 重定时走 ComfyUI 纯节点链路，真机 ffmpeg 路径未覆盖。',
  '需要真实媒体探测的实现（精修 / 重生成 / 补帧的非整数倍）可能不可用，应标 optional:true 并在报告里说明。',
  '场景通过只证明被建模的这条路径成立，不等于 skill 在任意输入下都正确。',
]

export function sortFindings(findings) {
  return [...findings].sort((a, b) => {
    const d = SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)
    if (d) return d
    return String(a.step || '').localeCompare(String(b.step || ''))
  })
}

export function renderMarkdown(report) {
  const lines = []
  const icon = report.verdict === 'pass' ? '✅ PASS' : '❌ FAIL'
  lines.push(`# Skill 试运行报告：${report.skill.name} / ${report.scenario.name}`)
  lines.push('')
  lines.push(`**结论：${icon}** ｜ blocker ${report.counts.blocker} · major ${report.counts.major} · minor ${report.counts.minor} · info ${report.counts.info}`)
  lines.push('')
  lines.push(`- skill：\`${report.skill.path}\`（${report.skill.hash}）`)
  lines.push(`- 场景：\`${report.scenario.path}\`（${report.scenario.name}）`)
  lines.push(`- 沙箱：\`${report.sandbox.root}\`（session \`${report.sandbox.sessionId}\`）`)
  lines.push(`- 耗时：${(report.durationMs / 1000).toFixed(1)}s ｜ 步骤 ${report.steps.length} ｜ 工具调用 ${report.stats.toolCalls} ｜ 假采样 ${report.stats.mockPrompts} 次 ｜ 上传 ${report.stats.mockUploads} 次 ｜ 门禁拒绝 ${report.stats.denies} 次`)
  lines.push('')

  lines.push('## 发现')
  lines.push('')
  if (!report.findings.length) {
    lines.push('无。')
  } else {
    lines.push('| 严重度 | 代码 | 步骤 | 问题 | 期望 | 实际 | 建议 |')
    lines.push('|---|---|---|---|---|---|---|')
    for (const f of report.findings) {
      lines.push(`| ${f.severity} | \`${f.code}\` | ${f.step || '—'} | ${esc(f.title)} | ${esc(trunc(f.expected, 90))} | ${esc(trunc(f.actual, 110))} | ${esc(trunc(f.fix, 140))} |`)
    }
  }
  lines.push('')

  lines.push('## 步骤对账')
  lines.push('')
  lines.push('| 步骤 | 来源 | 动作 | 状态 | 期望 | 实际 | 备注 |')
  lines.push('|---|---|---|---|---|---|---|')
  for (const s of report.steps) {
    const action = s.tool ? `\`${s.tool}\`` : s.kind
    lines.push(`| ${s.id} | ${s.source || '<b>未映射</b>'} | ${action} | ${s.status}${s.severity ? ` (${s.severity})` : ''} | ${esc(trunc(s.expected, 60))} | ${esc(trunc(s.actual, 90))} | ${esc(trunc(s.message, 120))} |`)
  }
  lines.push('')

  lines.push('## 检查项')
  lines.push('')
  lines.push('| id | 类型 | 状态 | 详情 |')
  lines.push('|---|---|---|---|')
  for (const c of report.checks) {
    lines.push(`| ${c.id} | ${c.kind} | ${c.status} | ${esc(trunc(c.detail, 160))} |`)
  }
  lines.push('')

  lines.push('## Skill 步骤覆盖')
  lines.push('')
  lines.push(`覆盖 ${report.coverage.skillSteps.length - report.coverage.uncovered.length}/${report.coverage.skillSteps.length} 个 STEP；未映射的场景步骤：${report.coverage.unmapped.length ? report.coverage.unmapped.join('、') : '无'}`)
  lines.push('')
  if (report.coverage.skillSteps.length) {
    lines.push('| STEP | 标题 | 场景步骤 |')
    lines.push('|---|---|---|')
    for (const s of report.coverage.skillSteps) {
      lines.push(`| ${s.id} | ${esc(trunc(s.title, 70))} | ${s.coveredBy.length ? s.coveredBy.join('、') : '**未覆盖**'} |`)
    }
    lines.push('')
  }

  lines.push('## 门禁链（本次执行的顺序）')
  lines.push('')
  lines.push(report.gates.map((g) => `${g.order}. \`${g.name}\``).join('  \n'))
  lines.push('')

  lines.push('## 不能验证什么')
  lines.push('')
  for (const l of report.limitations) lines.push(`- ${l}`)
  lines.push('')

  lines.push('## 复现')
  lines.push('')
  lines.push('```bash')
  lines.push(`node scripts/skill-dryrun.mjs --skill ${report.skill.name} --scenario ${report.scenario.path}`)
  lines.push('```')
  lines.push('')
  return lines.join('\n')
}

function esc(text) {
  return String(text == null ? '' : text).replace(/\|/g, '\\|').replace(/\n+/g, ' ')
}
function trunc(text, n) {
  const s = String(text == null ? '' : text)
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

/** stdout 的人读摘要（--json 时走 JSON，不调这个）。 */
export function renderConsole(report) {
  const lines = []
  lines.push('')
  lines.push(`${report.verdict === 'pass' ? '✓ PASS' : '✗ FAIL'}  ${report.skill.name} / ${report.scenario.name}`)
  lines.push(`  blocker=${report.counts.blocker} major=${report.counts.major} minor=${report.counts.minor} info=${report.counts.info}`)
  lines.push(`  沙箱 ${report.sandbox.root}`)
  const shown = report.findings.filter((f) => f.severity === 'blocker' || f.severity === 'major')
  if (shown.length) {
    lines.push('')
    lines.push('  阻断项：')
    for (const f of shown.slice(0, 12)) {
      lines.push(`   - [${f.severity}] ${f.step || '—'} ${f.title}`)
      if (f.actual) lines.push(`      实际：${String(f.actual).split('\n')[0].slice(0, 180)}`)
      if (f.fix) lines.push(`      建议：${String(f.fix).split('\n')[0].slice(0, 180)}`)
    }
    if (shown.length > 12) lines.push(`   … 其余 ${shown.length - 12} 条见 report.md`)
  }
  if (report.coverage.uncovered.length) {
    lines.push('')
    lines.push(`  未覆盖的 STEP：${report.coverage.uncovered.join('、')}`)
  }
  lines.push('')
  lines.push(`  报告：${join(report.sandbox.root, 'report.md')}`)
  return lines.join('\n')
}

export { existsSync }
