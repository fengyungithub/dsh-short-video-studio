/**
 * lib/capability-contract.js —— 能力面契约（Capability Contract）
 *
 * 解决的问题（见 docs/architecture-capability-vs-skill.md §4.1 / §7.3）：
 *   能力面此前只暴露「分辨率 / 耗时」，把「帧数网格」「提示词段落要求」这类
 *   **下游 skill 必须知道才能产出合规产物**的约束留在实现里。skill 只能靠实测
 *   反推再硬编码，于是随实现漂移。
 *
 * 两个维度必须分开（V1 实证暴露的硬耦合）：
 *   视频形状（shape）      = 输入怎么给：r2v 参考绑定 / i2v 首末帧 / t2v 纯文本
 *   提示词契约（contract） = 提示词怎么写：ref2va 六段 / i2va 三段 / 自定义
 *   它们此前被绑成一个（`isI2V → required`），导致「语义上最该走的路径」
 *   恰好是「会拒绝它的路径」。
 *
 * 本模块只做**解析**：给定 capability + 清单 + 项目声明，产出交给下游（门 / 预检 /
 * 注册表摘要）的统一契约对象。不读文件、不写状态、不认识片型词汇。
 */

// ---------------------------------------------------------------------------
// 内置契约表：键 = 契约 id。清单可用 `promptContract` 字段声明自己属于哪个契约，
// 也可以整段内联 `promptContract: { id, requiredSections, ... }`。
// ---------------------------------------------------------------------------

export const BUILTIN_PROMPT_CONTRACTS = {
  'minimax-h3-ref2va': {
    id: 'minimax-h3-ref2va',
    label: 'H3 Ref2VA（参考绑定，六段式）',
    requiredSections: [
      'subject_definitions',
      'summary',
      'retention_analysis',
      'detailed_description',
      'overall_soundscape',
      'non_diegetic_music',
    ],
    requiresAlignmentLine: false,
  },
  'minimax-h3-i2va': {
    id: 'minimax-h3-i2va',
    label: 'H3 I2VA（首末帧，三段式）',
    requiredSections: ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music'],
    requiresAlignmentLine: true,
    alignmentPatterns: ['For the target video', 'How the reference pictures align'],
  },
  // 自由格式：任何结构都放行（对应历史上 [PROMPT_FALLBACK] 的用途，但由项目声明
  // 而不是靠塞一个魔术字符串到 prompt 首行）
  free: { id: 'free', label: '自由格式（不校验结构）', requiredSections: [] },
}

/**
 * 形状 → 默认契约（**仅在没有显式声明时**兜底）。
 *
 * v1.21（决策 D1 的推论 3'）：全部兜底为 `free`——**不猜**。
 *
 * 旧行为是按形状猜（r2v→ref2va 六段式、i2v→i2va 三段式）。猜错的代价已在 V1 实证里
 * 记录过：shuohao 的 10 段提示词写的是它自己的 I2VA 三段式，用 r2v 形状驱动时被
 * 六段式契约**全部拒绝**（docs/architecture-capability-vs-skill.md §2.3）。
 *
 * 现在：谁声明谁负责——skill 在自己的 gates.json 里写 `h3:{on:true, contract:'…'}`，
 * 或在项目里 `canvas_set_state(promptContract='…')`。没有任何声明时，插件只校验
 * 「有 prompt 且非空」，不再对结构做假设。
 */
// v1.23：没有任何声明时，按视频形状兜底（Q5 拍板）——参考绑定用六段式，首末帧用三段式。
const SHAPE_DEFAULT_CONTRACT = {
  'video.reference2video': 'minimax-h3-ref2va',
  'video.image2video': 'minimax-h3-i2va',
  'video.text2video': 'minimax-h3-ref2va',
}

/**
 * 解析某次调用实际生效的提示词契约。
 *
 * 优先级（高 → 低）：
 *   1. 调用参数显式声明 `prompt_contract`（仅内部通道 / 脚本；工具面已删除该入参）
 *   2. 项目设置 `settings.video.promptContract`（gates.json 的 h3.contract 写入）
 *   3. 清单自身声明 `manifest.promptContract`（实现级默认）
 *   4. 按形状兜底（r2v → 六段式 / i2v → 三段式 / 其它 → free）
 *
 * @returns {{ id, label, requiredSections, requiresAlignmentLine?, alignmentPatterns?, source }}
 */
export function resolvePromptContract({ capability, manifest, settings, override } = {}) {
  const candidates = [
    [override, 'call'],
    [settings?.video?.promptContract ?? settings?.promptContract, 'project'],
    [manifest?.promptContract, 'manifest'],
  ]
  for (const [value, source] of candidates) {
    if (!value) continue
    const resolved = normalizeContract(value)
    if (resolved) return { ...resolved, source }
  }
  const fallbackId = SHAPE_DEFAULT_CONTRACT[capability] || 'free'
  const builtin = BUILTIN_PROMPT_CONTRACTS[fallbackId]
  return { ...(builtin || BUILTIN_PROMPT_CONTRACTS.free), source: 'shape-default' }
}

/** 把 id 字符串 / 内联对象 / 数组 归一成契约对象；认不出返回 null。 */
export function normalizeContract(value) {
  if (!value) return null
  if (typeof value === 'string') {
    const key = value.trim()
    if (!key) return null
    const builtin = BUILTIN_PROMPT_CONTRACTS[key]
    if (builtin) return { ...builtin }
    // 未知 id 不静默当 free —— 那是拼写错误最常见的表现
    return { id: key, unknown: true, requiredSections: [] }
  }
  if (Array.isArray(value)) {
    return { id: 'inline', requiredSections: value.map(String) }
  }
  if (typeof value === 'object') {
    const requiredSections = Array.isArray(value.requiredSections) ? value.requiredSections.map(String) : []
    const base = (value.id && BUILTIN_PROMPT_CONTRACTS[value.id]) || {}
    return {
      ...base,
      ...value,
      id: value.id || base.id || 'inline',
      requiredSections: value.requiredSections ? requiredSections : (base.requiredSections || []),
    }
  }
  return null
}

/**
 * 从清单的 `lengthGrid: [step, offset]` 推导时序约束。
 * 与 lib/index.js 的 snapLengthToGrid 同语义（合法帧数 = offset + step*k）。
 */
export function timingFromManifest(manifest, { fps = 24 } = {}) {
  const grid = Array.isArray(manifest?.lengthGrid) ? manifest.lengthGrid : null
  if (!grid) return null
  const step = Math.round(Number(grid[0]))
  const offset = Math.round(Number(grid[1]))
  if (!Number.isFinite(step) || !Number.isFinite(offset) || step < 1 || offset < 1) return null
  const constraints = manifest?.constraints || {}
  const minFrames = Number.isFinite(constraints.minFrames) ? constraints.minFrames : offset
  // 清单里已有 maxDurationFrames 这个字段（历史命名），两种写法都认
  const maxFrames = Number.isFinite(constraints.maxFrames)
    ? constraints.maxFrames
    : (Number.isFinite(constraints.maxDurationFrames) ? constraints.maxDurationFrames : null)
  return { frameStep: step, minFrames, maxFrames, fps }
}

/** 认某段提示词是否满足某契约（与门同语义：行首 `<字段>:`）。 */
export function missingSections(prompt, contract) {
  const required = contract?.requiredSections || []
  if (!required.length) return []
  const text = String(prompt || '')
  const have = new Set([...text.matchAll(/^\s*([a-z_][a-z0-9_]*)\s*:/gim)].map((m) => m[1].toLowerCase()))
  return required.filter((s) => !have.has(String(s).toLowerCase()))
}

/** 认对齐指令是否在（仅对声明 requiresAlignmentLine 的契约生效）。 */
export function missingAlignment(prompt, contract) {
  if (!contract?.requiresAlignmentLine) return false
  const patterns = contract.alignmentPatterns || ['For the target video', 'How the reference pictures align']
  const text = String(prompt || '')
  return !patterns.some((p) => text.includes(p))
}
