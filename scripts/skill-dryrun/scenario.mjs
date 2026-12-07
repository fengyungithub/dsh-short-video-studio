/**
 * scripts/skill-dryrun/scenario.mjs — 场景文件的装载 / 校验 / 变量插值
 *
 * 场景 = 「skill 让 agent 做的那串动作」的可执行化：每一步是具体的工具调用或用户选择。
 * 引擎不猜 skill 的意图——场景作者（调试 agent）负责把 skill 文本翻译成步骤，
 * 引擎只负责真执行、真门禁、假采样，并把「期望 vs 实际」逐条对账。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const STEP_KINDS = ['tool', 'user', 'host', 'note']
export const CHECK_KINDS = [
  'node-exists', 'node-count', 'approval', 'settings', 'trace', 'file-exists',
  'prompt-bank', 'coverage', 'no-real-comfy', 'expect-denied',
]

export class ScenarioError extends Error {
  constructor(message, details = []) {
    super(message)
    this.name = 'ScenarioError'
    this.code = 'scenario-invalid'
    this.details = details
  }
}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const isStr = (v) => typeof v === 'string' && v.trim() !== ''

/** 读并校验场景；返回 { scenario, warnings }，失败抛 ScenarioError（带全部问题）。 */
export function loadScenario(file) {
  let raw
  try {
    raw = JSON.parse(readFileSync(resolve(file), 'utf8'))
  } catch (error) {
    throw new ScenarioError(`场景文件读不了或不是合法 JSON：${file}（${error?.message || error}）`)
  }
  return normalizeScenario(raw, file)
}

export function normalizeScenario(raw, file = '<inline>') {
  const problems = []
  const warnings = []
  if (!isObject(raw)) throw new ScenarioError('场景根必须是 JSON 对象', ['根节点类型不是 object'])

  const schemaVersion = raw.schemaVersion ?? 1
  if (schemaVersion !== 1) problems.push(`schemaVersion 只支持 1（当前 ${JSON.stringify(raw.schemaVersion)}）`)
  const skill = isStr(raw.skill) ? raw.skill.trim() : ''
  if (!skill) problems.push('缺少 skill（skill 名或路径）')
  const name = isStr(raw.name) ? raw.name.trim() : (file.split('/').pop() || '').replace(/\.json$/, '')
  const steps = Array.isArray(raw.steps) ? raw.steps : null
  if (!steps || steps.length === 0) problems.push('steps 必须是非空数组')
  const checks = Array.isArray(raw.checks) ? raw.checks : []

  const ids = new Set()
  const normalizedSteps = []
  for (const [i, step] of (steps || []).entries()) {
    const where = `steps[${i}]`
    if (!isObject(step)) { problems.push(`${where} 必须是对象`); continue }
    const id = isStr(step.id) ? step.id.trim() : ''
    if (!id) problems.push(`${where} 缺少 id`)
    else if (ids.has(id)) problems.push(`步骤 id 重复：${id}`)
    else ids.add(id)
    const kind = step.kind || (isStr(step.tool) ? 'tool' : 'note')
    if (!STEP_KINDS.includes(kind)) problems.push(`${where}.kind 非法：${kind}（可选 ${STEP_KINDS.join('/')}）`)
    const source = isStr(step.source) ? step.source.trim() : ''
    if (kind === 'tool' || kind === 'user') {
      if (!source) warnings.push(`${where}（${id || '?'}）没有 source：将计入「未映射到 skill 步骤」`)
    }
    if (kind === 'tool') {
      if (!isStr(step.tool)) problems.push(`${where}.tool 必须是非空字符串`)
      if (!isObject(step.args)) problems.push(`${where}.args 必须是对象`)
    }
    if (step.expect !== undefined && !isObject(step.expect)) problems.push(`${where}.expect 必须是对象`)
    // user 步骤可带 ask：模拟「用户答了某道选项卡」，供 canvas_approve 绑定人工凭据
    if (step.ask !== undefined) {
      if (kind !== 'user') problems.push(`${where}.ask 只允许放在 kind='user' 步骤上`)
      else if (!isObject(step.ask)) problems.push(`${where}.ask 必须是对象`)
      else {
        if (step.ask.questions !== undefined && !Array.isArray(step.ask.questions)) problems.push(`${where}.ask.questions 必须是数组`)
        if (step.ask.answers !== undefined && !Array.isArray(step.ask.answers)) problems.push(`${where}.ask.answers 必须是数组`)
        if (!Array.isArray(step.ask.questions) || !step.ask.questions.length) problems.push(`${where}.ask.questions 必须是非空数组`)
        if (!Array.isArray(step.ask.answers) || !step.ask.answers.length) problems.push(`${where}.ask.answers 必须是非空数组`)
      }
    }
    if (step.save !== undefined && !isObject(step.save)) problems.push(`${where}.save 必须是对象`)
    normalizedSteps.push({
      id: id || `${where}`,
      kind,
      source,
      tool: isStr(step.tool) ? step.tool.trim() : '',
      args: isObject(step.args) ? step.args : {},
      save: isObject(step.save) ? step.save : {},
      expect: isObject(step.expect) ? step.expect : {},
      note: isStr(step.note) ? step.note.trim() : '',
      optional: step.optional === true,
      ...(kind === 'user' && isObject(step.ask) ? { ask: step.ask } : {}),
      where,
    })
  }

  const normalizedChecks = []
  for (const [i, check] of checks.entries()) {
    const where = `checks[${i}]`
    if (!isObject(check)) { problems.push(`${where} 必须是对象`); continue }
    const kind = isStr(check.kind) ? check.kind.trim() : ''
    if (!CHECK_KINDS.includes(kind)) problems.push(`${where}.kind 非法：${kind || '(空)'}（可选 ${CHECK_KINDS.join('/')}）`)
    normalizedChecks.push({
      id: isStr(check.id) ? check.id.trim() : `check-${i + 1}`,
      kind,
      ...check,
      where,
    })
  }

  if (problems.length) throw new ScenarioError(`场景不合法：${file}`, problems)

  return {
    scenario: {
      schemaVersion,
      skill,
      name,
      description: isStr(raw.description) ? raw.description.trim() : '',
      session: isObject(raw.session) ? raw.session : {},
      vars: isObject(raw.vars) ? raw.vars : {},
      // 预置状态（可选）：{ project: {...}, config: {...} }，见 runner.createRuntime。
      // config 是**沙箱配置**：试运行默认跑在空配置上，要用特定实现（如链式续接）就自己钉。
      preset: isObject(raw.preset) ? raw.preset : {},
      steps: normalizedSteps,
      checks: normalizedChecks,
      file: resolve(file),
    },
    warnings,
  }
}

/** 逐层插值：整串 `${a.b}` 保留原始类型，嵌入 `${a.b}` 转字符串。 */
export function interpolate(value, vars, where = '') {
  if (typeof value === 'string') return interpolateString(value, vars, where)
  if (Array.isArray(value)) return value.map((v, i) => interpolate(v, vars, `${where}[${i}]`))
  if (isObject(value)) {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = interpolate(v, vars, where ? `${where}.${k}` : k)
    return out
  }
  return value
}

function interpolateString(text, vars, where) {
  const whole = text.match(/^\$\{([^}]+)\}$/)
  if (whole) {
    const hit = resolvePath(vars, whole[1].trim())
    if (!hit.ok) throw new ScenarioError(`变量未定义：\${${whole[1]}}（在 ${where || '值'}）`, [hit.reason])
    return hit.value
  }
  return text.replace(/\$\{([^}]+)\}/g, (_, path) => {
    const hit = resolvePath(vars, String(path).trim())
    if (!hit.ok) throw new ScenarioError(`变量未定义：\${${path}}（在 ${where || '值'}）`, [hit.reason])
    return stringify(hit.value)
  })
}

export function resolvePath(vars, path) {
  const parts = String(path).split('.').filter(Boolean)
  let cur = vars
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object' || !(p in cur)) {
      return { ok: false, reason: `路径 ${path} 在 ${parts.slice(0, parts.indexOf(p)).join('.') || '根'} 处断开` }
    }
    cur = cur[p]
  }
  return { ok: true, value: cur }
}

function stringify(v) {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

/** 把工具结果里的字段存进变量表（供后续步骤 ${var} 引用）。 */
export function saveVars(vars, save, result, stepId) {
  for (const [alias, path] of Object.entries(save || {})) {
    if (path === '' || path === undefined || path === null) { vars[alias] = result; continue }
    const hit = resolvePath(result, String(path))
    if (!hit.ok) throw new ScenarioError(`步骤 ${stepId} 的 save.${alias} 路径取不到：${path}`, [hit.reason])
    vars[alias] = hit.value
  }
}

/** 场景里引用的变量名（用于报告「用了哪些变量」）。 */
export function varsUsedIn(value) {
  const names = []
  const walk = (v) => {
    if (typeof v === 'string') {
      const re = /\$\{([^}]+)\}/g
      let m
      while ((m = re.exec(v))) names.push(m[1].trim())
    } else if (Array.isArray(v)) v.forEach(walk)
    else if (isObject(v)) Object.values(v).forEach(walk)
  }
  walk(value)
  return names
}
