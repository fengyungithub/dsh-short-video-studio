/**
 * lib/shot-plan-check.js —— 镜头计划的能力面契约预检（纯函数，无 I/O、不渲染、不花钱）
 *
 * 立场：
 *   - 这里只回答一个问题：**这份计划能不能喂给某个能力档位跑起来**。
 *     不判断好不好看、不判断流程对不对、不认识任何片型的词汇。
 *   - 所有约束从 `constraintProbe` 注入，而不是写死 —— 约束是能力面的属性，
 *     不是本模块的知识。换实现/换档位，只换 probe，本模块零改动。
 *   - 输入形状是**通用镜头计划**：集 → 段 → 切。不要求七列表、不要求 Sxx 编号。
 *
 * 设计上的关键点（见 docs/architecture-capability-vs-skill.md §4.1）：
 *   - 帧网格：播放时长必须是 `minFrames + k * frameStep`，否则渲染器会吸附，
 *     切点时刻随之全部错位 —— 这属于**能跑但跑错**，必须报 error 而不是 warning。
 *   - 提示词契约：缺段是**确定会被门拒**的，报 error。
 *   - 编号格式不校验：`E01-01` / `S03` / 任意字符串都合法，编号是 skill 的词汇。
 */

const r3 = (v) => Math.round(Number(v) * 1000) / 1000

/**
 * 把秒数对齐到帧网格。
 *
 * 取整方向必须与插件一致：`lib/index.js` 的 `snapLengthToGrid` 是**向上**取整
 * （`offset + ceil((n - offset) / step) * step`，不缩短交付）。这里沿用同一规则，
 * 否则会把漂移量算小 —— 这条一致性由 selftest 的 cross-check 断言守住。
 *
 * @returns {{ frames: number|null, snapped: number|null, exact: boolean, nearest: number[] }}
 */
export function snapDuration(seconds, timing) {
  const { fps = 24, frameStep = 1, minFrames = 1, maxFrames = Infinity } = timing || {}
  const raw = Number(seconds) * fps
  if (!Number.isFinite(raw) || raw <= 0) {
    return { frames: null, snapped: null, exact: false, nearest: [] }
  }
  const frames = Math.max(1, Math.round(raw))
  const step = Math.max(1, Math.round(frameStep))
  const min = Math.max(1, Math.round(minFrames))
  const exact = (frames - min) % step === 0 && frames <= maxFrames
  // 向上取整（与 snapLengthToGrid 一致）
  const up = frames <= min ? min : min + Math.ceil((frames - min) / step) * step
  // 向下取整：仅用于展示「也可选短一点」，插件本身不会这么取
  const down = Math.floor((frames - min) / step) * step + min
  const nearest = exact
    ? [frames]
    : [up, down].filter((f, i, a) => f >= min && f <= maxFrames && a.indexOf(f) === i).sort((a, b) => a - b)
  return { frames, snapped: exact ? frames : up, exact, nearest }
}

/**
 * 解析提示词里的段落标题（行首 `字段名:`）。
 * 与插件 H3 门的 h3HasSection 同语义，但字段清单由调用方传入。
 */
export function extractSections(prompt) {
  const text = String(prompt || '')
  return [...text.matchAll(/^\s*([a-z_][a-z0-9_]*)\s*:/gim)].map((m) => m[1].toLowerCase())
}

/**
 * 单段预检。
 * @param {object} segment { id, durationSec, prompt, refs? }
 * @param {object} probe   { capability, timing, promptContract, references }
 * @returns {{ issues: Array }}
 */
export function checkSegment(segment, probe) {
  const issues = []
  const id = segment?.id ?? '(无编号)'
  const push = (code, severity, field, message, hint) =>
    issues.push({ code, severity, shotId: id, field, message, ...(hint ? { hint } : {}) })

  // ---- 1. 时长 / 帧网格 ----
  if (segment?.durationSec == null) {
    push('duration-missing', 'error', 'durationSec', '缺少时长（秒）',
      '能力面按帧数生成，必须给出段时长')
  } else {
    const snap = snapDuration(segment.durationSec, probe.timing)
    if (snap.frames == null) {
      push('duration-invalid', 'error', 'durationSec', `时长非法：${segment.durationSec}`)
    } else if (snap.frames > (probe.timing?.maxFrames ?? Infinity)) {
      push('duration-over-max', 'error', 'durationSec',
        `${snap.frames} 帧超过单段上限 ${probe.timing.maxFrames} 帧（${r3(probe.timing.maxFrames / probe.timing.fps)} 秒）`,
        '拆成多段，或把该段压到上限以内')
    } else if (!snap.exact) {
      const label = snap.nearest.map((f) => `${f} 帧 (${r3(f / probe.timing.fps)} 秒)`).join(' / ')
      const drift = snap.nearest.length
        ? r3(Math.abs(snap.nearest[0] - snap.frames) / probe.timing.fps)
        : null
      push('duration-off-grid', 'error', 'durationSec',
        `${snap.frames} 帧不在帧网格上（步进 ${probe.timing.frameStep}，从 ${probe.timing.minFrames} 起）`
        + (drift != null ? `，最近可用 ${label}，将漂移 ${drift} 秒` : ''),
        '改段时长为帧网格上的值；切点时刻随之重算')
    }
  }

  // ---- 2. 提示词契约 ----
  const contract = probe.promptContract
  if (contract?.requiredSections?.length) {
    if (!String(segment?.prompt || '').trim()) {
      push('prompt-missing', 'error', 'prompt',
        `缺少提示词（能力要求 ${contract.id} 契约）`)
    } else {
      const have = new Set(extractSections(segment.prompt))
      const missing = contract.requiredSections.filter((s) => !have.has(String(s).toLowerCase()))
      if (missing.length) {
        push('prompt-sections-missing', 'error', 'prompt',
          `缺少 ${missing.length} 个必需段：${missing.join(' / ')}（契约 ${contract.id}）`,
          '按该契约补段；若你的 skill 有自己的规范，应在项目里声明 promptContract 覆盖')
      }
    }
  }

  // ---- 3. 参考素材预算 ----
  const refs = probe.references
  if (refs && segment?.refs) {
    for (const [kind, limit] of Object.entries(refs)) {
      const n = Array.isArray(segment.refs[kind]) ? segment.refs[kind].length : 0
      if (n > limit) {
        push('refs-over-limit', 'error', `refs.${kind}`,
          `${kind} 参考 ${n} 个，超过能力上限 ${limit}`,
          `删减到 ${limit} 个以内`)
      }
    }
  }

  return { issues }
}

/**
 * 整份计划预检。
 * @param {object} plan   { shots: [{ id, durationSec, prompt, refs? }] }
 * @param {object} probe  { capability, tier, timing, promptContract, references }
 */
export function checkPlan(plan, probe) {
  const shots = Array.isArray(plan?.shots) ? plan.shots : []
  const all = []
  for (const s of shots) all.push(...checkSegment(s, probe).issues)

  const errors = all.filter((i) => i.severity === 'error')
  const warnings = all.filter((i) => i.severity === 'warning')
  return {
    ok: errors.length === 0,
    capability: probe?.capability ?? null,
    tier: probe?.tier ?? null,
    stats: {
      shots: shots.length,
      errors: errors.length,
      warnings: warnings.length,
      // 能精确对齐帧网格的段数
      onGrid: shots.filter((s) => snapDuration(s.durationSec, probe.timing).exact).length,
    },
    issues: all,
  }
}
