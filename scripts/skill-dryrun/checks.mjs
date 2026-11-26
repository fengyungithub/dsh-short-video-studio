/**
 * scripts/skill-dryrun/checks.mjs — 运行后对账：产物、批准、设置、trace、覆盖度
 *
 * 步骤级「期望 vs 实际」在 runner 里做；这里做**跨步骤**的断言：
 * 场景声称跑完了某条流程，画布上到底有没有对应的产物、批准、配置、采样记录。
 */

import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { stepIdsOfSource } from './skilldoc.mjs'

export const LIMITATIONS = [
  '假 ComfyUI 只保证「流程 / 参数 / 门禁」正确：产物是占位媒体（PNG 尺寸真实、MP4 只有容器头、WAV 静音）。',
  '观感、角色一致性、口型、字幕烧录效果、模型质量一律无法验证——这些需要真机抽帧人工核对。',
  'ffmpeg 被强制关闭（DSH_SVS_DRYRUN=1），拼接/抽音轨/重定时走 ComfyUI 纯节点链路；真机 ffmpeg 路径未被覆盖。',
  '需要真实媒体探测的实现（精修 / 重生成 / 补帧的非整数倍）可能不可用：请把这些步骤标 optional:true 并在报告里说明。',
  '场景是「skill 文本」的人工翻译：场景通过 ≠ skill 在任意输入下都正确，只证明被建模的这条路径成立。',
]

/** 读沙箱里的画布项目（不存在就是空项目）。 */
export function loadProject(workspace, sessionId) {
  const p = join(workspace, 'canvas', sessionId, 'project.json')
  if (!existsSync(p)) return { schemaVersion: 1, sessionId, settings: {}, approvals: {}, nodes: [] }
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'))
    if (!parsed.approvals) parsed.approvals = {}
    if (!Array.isArray(parsed.nodes)) parsed.nodes = []
    return parsed
  } catch {
    return { schemaVersion: 1, sessionId, settings: {}, approvals: {}, nodes: [] }
  }
}

const norm = (v) => String(v == null ? '' : v).trim()

function nodeMatches(node, spec) {
  // 注意：check 自己的判别字段叫 kind（'node-exists'），目标节点的 id/kind 用 nodeId/nodeKind，
  // 否则会撞名（这是 v1 契约里明确的命名）。
  if (spec.nodeId && node.id !== spec.nodeId) return false
  if (spec.nodeKind && node.kind !== spec.nodeKind) return false
  if (spec.group && norm(node.group) !== norm(spec.group)) return false
  if (spec.title) {
    const want = norm(spec.title)
    const have = norm(node.title)
    if (have !== want && !have.includes(want)) return false
  }
  if (spec.params) {
    for (const [k, v] of Object.entries(spec.params)) {
      if (node.params?.[k] !== v) return false
    }
  }
  return true
}

function resolveSettingsPath(settings, path) {
  let cur = settings
  // 兼容两种写法："aspectRatio" 与 "settings.aspectRatio"（v1 文档曾用后者）
  const parts = String(path || '').split('.').filter(Boolean)
  if (parts[0] === 'settings') parts.shift()
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return { ok: false, value: undefined }
    cur = cur[part]
  }
  return { ok: true, value: cur }
}

function promptBankTiers(node) {
  const content = String(node?.content || '')
  const tiers = {}
  for (const tier of ['fast', 'balanced', 'quality']) {
    const re = new RegExp(`(^|\\n)#{2,3}\\s*${tier}\\s*\\n([\\s\\S]*?)(?=\\n#{2,3}\\s*(?:fast|balanced|quality)\\s*\\n|$)`)
    const m = content.match(re)
    tiers[tier] = m ? m[2].trim() : ''
  }
  return tiers
}

function deepEqual(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a && typeof a === 'object') {
    try { return JSON.stringify(a) === JSON.stringify(b) } catch { return false }
  }
  return false
}

/**
 * 跑全部 checks + 覆盖度。
 * @returns {{results, findings, coverage}}
 */
export async function runChecks({ project, trace, checks, skill, scenarioSteps, steps, runtime }) {
  // 延迟 import：runner 已经按试运行环境加载过 lib/index.js，这里复用同一份（不重复初始化）
  const { _internals } = await import('../../lib/index.js')
  const results = []
  const findings = []
  const add = (check, ok, detail, finding) => {
    results.push({
      id: check.id, kind: check.kind,
      status: ok === null ? 'skip' : ok ? 'pass' : 'fail',
      detail,
    })
    if (ok === false && finding) findings.push(finding)
  }

  for (const check of checks) {
    const base = { step: '', skillRef: '', expected: '', actual: JSON.stringify(check), code: 'missing-artifact' }
    const fail = (title, actual, fix, severity = 'blocker') => ({
      ...base, severity, code: 'missing-artifact', title, actual, fix,
    })

    switch (check.kind) {
      case 'node-exists': {
        const hits = project.nodes.filter((n) => nodeMatches(n, check))
        add(check, hits.length > 0, hits.length ? `命中 ${hits.length} 个节点：${hits.map((n) => n.title || n.id).join('、')}` : '画布上没有匹配节点',
          hits.length ? null : fail('缺少预期产物节点', JSON.stringify({ title: check.title, nodeId: check.nodeId, nodeKind: check.nodeKind, group: check.group }), '检查 skill 的这一步是否产出该节点，以及 title/group/nodeKind 是否与场景一致'))
        break
      }
      case 'node-count': {
        const hits = project.nodes.filter((n) => (!check.nodeKind || n.kind === check.nodeKind) && (!check.group || norm(n.group) === norm(check.group)))
        const ok = hits.length >= (check.min ?? 0) && (check.max === undefined || hits.length <= check.max)
        add(check, ok, `匹配 ${hits.length} 个（期望 ${check.min ?? 0}..${check.max ?? '∞'}）`,
          ok ? null : fail('节点数量不符', `实际 ${hits.length}，期望 ${check.min ?? 0}..${check.max ?? '∞'}`, '检查是否有步骤被跳过，或同一产物被重复生成'))
        break
      }
      case 'approval': {
        const a = project.approvals?.[check.target] || null
        let ok = false
        try { ok = _internals.approvalIsCurrent(project, check.target) } catch { ok = false }
        add(check, ok, ok
          ? `${check.target} 已批准且仍有效（${new Date(a.at).toISOString()}）`
          : `${check.target} 未批准或已失效`,
          ok ? null : fail(`缺少有效的人工批准：${check.target}`, JSON.stringify(a || null), `skill 是否漏了 canvas_approve(target='${check.target}')，或批准后被改动过（改表/重渲会作废旧批准）？`))
        break
      }
      case 'settings': {
        const hit = resolveSettingsPath(project.settings, check.path)
        const ok = hit.ok && deepEqual(hit.value, check.equals)
        add(check, ok, `settings.${check.path} = ${JSON.stringify(hit.value)}`,
          ok ? null : fail(`项目设置不符：${check.path}`, `${JSON.stringify(hit.value)} ≠ ${JSON.stringify(check.equals)}`, '检查 STEP 0 是否把这些值写进 canvas_set_state'))
        break
      }
      case 'trace': {
        const hits = trace.filter((l) => l.kind === 'prompt' && (!check.mediaKind || l.mediaKind === check.mediaKind))
        const ok = hits.length >= (check.min ?? 1) && (check.max === undefined || hits.length <= check.max)
        add(check, ok, `采样 ${hits.length} 次（期望 ${check.min ?? 1}..${check.max ?? '∞'}${check.mediaKind ? `，类别 ${check.mediaKind}` : ''}）`,
          ok ? null : fail('采样次数不符', `实际 ${hits.length} 次`, '检查生成步骤是否真的执行（被门禁拦下 / 参数错误都会导致没有 /prompt）'))
        break
      }
      case 'file-exists': {
        const abs = isAbsolute(check.path) ? check.path : join(runtime.workspace, check.path)
        const ok = existsSync(abs)
        add(check, ok, `${check.path}${isAbsolute(check.path) ? '' : '（相对沙箱 workspace）'}`, ok ? null : fail(`缺少文件：${check.path}`, 'not found', '检查产物是否落在预期路径'))
        break
      }
      case 'prompt-bank': {
        // v1.21：提示词不分档——节点正文就是提示词。这里只校验「节点在、正文非空」。
        // 仍兼容旧的 check.tiers（存量场景文件）；给了 tiers 就还是按档看。
        const node = project.nodes.find((n) => n.kind === 'text' && (!check.title || norm(n.title).includes(norm(check.title))))
        const body = String(node?.content || '').trim()
        const want = Array.isArray(check.tiers) && check.tiers.length ? check.tiers : null
        if (want) {
          const tiers = node ? promptBankTiers(node) : {}
          const missing = want.filter((t) => !tiers[t])
          const ok = !!node && missing.length === 0
          add(check, ok, node ? `节点 ${node.id}，缺档位：${missing.join(',') || '无'}` : '没有提示词节点',
            ok ? null : fail('提示词节点缺失或缺档', node ? `缺 ${missing.join(',')}` : '无节点', '按 check.tiers 声明的档位检查'))
        } else {
          const ok = !!node && body.length > 0
          add(check, ok, node ? `节点 ${node.id}，正文 ${body.length} 字` : '没有提示词节点',
            ok ? null : fail('提示词节点缺失或正文为空', node ? '正文为空' : '无节点', 'skill 是否用 canvas_put 写了提示词节点'))
        }
        break
      }
      case 'coverage': {
        const coverage = computeCoverage(skill, scenarioSteps)
        // require 省略时默认要求覆盖 skill 的全部 STEP（比「空数组=必失败」有用）
        const reqRaw = Array.isArray(check.require) && check.require.length
          ? check.require
          : (skill?.steps || []).map((s) => `STEP ${s.id}`)
        const needIds = reqRaw.flatMap((id) => stepIdsOfSource(String(id)))
        const known = new Set((skill?.steps || []).flatMap((s) => s.ids))
        const unknown = needIds.filter((id) => !known.has(id))
        const missing = needIds.filter((id) => known.has(id) && !coverage.covered.has(id))
        const ok = needIds.length > 0 && missing.length === 0 && unknown.length === 0
        const empty = needIds.length === 0
        const detail = empty
          ? 'skill 里没有可对账的 STEP（没有 `## STEP n` 标题），coverage 无从判断'
          : unknown.length
            ? `skill 里没有这些 STEP：${unknown.join(', ')}（先 --list-steps 核对）`
            : missing.length ? `未覆盖：STEP ${missing.join(', ')}` : `已覆盖 ${coverage.covered.size} 个 STEP`
        add(check, ok, detail,
          ok ? null : fail('场景没有覆盖这些 skill 步骤', detail, '先 --list-steps 核对 STEP id；再补场景步骤并标 source；确实不验证的从 require 里去掉并在报告里写明'))
        break
      }
      case 'no-real-comfy': {
        // 环境自证：URL 指向本进程内的假 server + ffmpeg 被 DSH_SVS_DRYRUN 关掉
        const urlOk = norm(process.env.DSH_SVS_COMFY_URL) === norm(runtime.mock.url)
        const ffmpegOff = runtime.ffmpegDisabled !== false
        const ok = urlOk && ffmpegOff
        add(check, ok, `mock=${runtime.mock.url} · ffmpeg=${ffmpegOff ? 'disabled' : 'ENABLED'}`,
          ok ? null : fail('隔离不成立：可能访问了真实 ComfyUI 或启用了 ffmpeg', `COMFY_URL=${process.env.DSH_SVS_COMFY_URL} ffmpeg=${ffmpegOff}`, '这是引擎缺陷，别改场景；检查 runner 的环境注入'))
        break
      }
      case 'expect-denied': {
        const step = steps.find((s) => s.id === check.stepId)
        const ok = step?.status === 'denied'
        add(check, ok, step ? `${check.stepId} = ${step.status}` : `找不到步骤 ${check.stepId}`,
          ok ? null : fail(`步骤 ${check.stepId} 没被门禁拦下`, step?.status || 'missing', '确认负例步骤的触发条件（缺配置 / 缺批准 / 缺抽帧 / 台词不一致）确实成立'))
        break
      }
      default:
        add(check, null, `未知 check kind：${check.kind}`)
    }
  }

  // 采样次数与成功生成调用数对账（防止「工具说成功但根本没发 /prompt」）
  const generationTools = new Set([
    'comfy_generate_image', 'comfy_generate_video', 'comfy_generate_music', 'comfy_render',
    'extract_frame', 'extract_audio', 'video_upscale', 'video_regenerate', 'video_refine',
    'video_interpolate', 'video_concat',
  ])
  const expectedPrompts = steps.filter((s) => s.status === 'ok' && generationTools.has(s.tool)).length
  const actualPrompts = trace.filter((l) => l.kind === 'prompt').length
  results.push({
    id: 'invariant:trace-vs-generation',
    kind: 'trace',
    status: expectedPrompts === actualPrompts ? 'pass' : 'fail',
    detail: `成功生成调用 ${expectedPrompts} · 实际 /prompt ${actualPrompts}`,
  })
  if (expectedPrompts !== actualPrompts) {
    findings.push({
      severity: 'major', code: 'trace-mismatch', title: '生成调用数与假采样次数不一致', step: '', skillRef: '',
      expected: `${expectedPrompts} 次 /prompt`, actual: `${actualPrompts} 次`,
      fix: '有工具返回成功却没发采样请求（或被 reqs 缓存），说明该步骤的实现路径与预期不符——先查是不是场景选错工具',
    })
  }

  const coverage = computeCoverage(skill, scenarioSteps)
  // 覆盖度缺口只作 info 提示（是否阻断由场景作者用 coverage check 显式声明 require 决定）
  if (coverage.uncovered.length) {
    findings.push({
      severity: 'info', code: 'uncovered-step', title: `有 ${coverage.uncovered.length} 个 skill STEP 未被场景覆盖`,
      step: '', skillRef: '', expected: '场景覆盖 skill 的每一步（或显式声明不验证）',
      actual: `未覆盖 STEP ${coverage.uncovered.join('、')}`,
      fix: '补场景步骤并标 source；确实不验证的步骤在报告里写明原因',
    })
  }
  if (coverage.unmapped.length && (skill?.steps?.length || 0) > 0) {
    findings.push({
      severity: 'info', code: 'scenario-ungrounded', title: `有 ${coverage.unmapped.length} 个场景步骤没有映射到 skill 步骤`,
      step: '', skillRef: '', expected: '每个 tool/user 步骤都标 source',
      actual: `未映射：${coverage.unmapped.join('、')}`,
      fix: '给这些步骤补 source（如 "STEP 3"）；无法映射的步骤说明它们是「宿主侧动作」，不要硬塞',
    })
  }
  return { results, findings, coverage }
}

/** 覆盖度：skill 的 STEP 标题 ↔ 场景步骤的 source。 */
export function computeCoverage(skill, scenarioSteps) {
  const covered = new Map() // stepId -> [scenario step ids]
  const unmapped = []
  for (const step of scenarioSteps) {
    const ids = stepIdsOfSource(step.source)
    if (!ids.length) { unmapped.push(step.id); continue }
    for (const id of ids) {
      if (!covered.has(id)) covered.set(id, [])
      covered.get(id).push(step.id)
    }
  }
  const skillSteps = (skill?.steps || []).map((s) => ({
    id: s.id,
    title: s.title,
    line: s.line,
    // 去重：source 写 "STEP 1–2" 时同一条场景步骤会同时计入 1 和 2
    coveredBy: [...new Set(s.ids.flatMap((i) => covered.get(i) || []))],
  }))
  const uncovered = skillSteps.filter((s) => s.coveredBy.length === 0).map((s) => s.id)
  return { skillSteps, covered, uncovered, unmapped }
}
