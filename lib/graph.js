/**
 * lib/graph.js —— 画布节点依赖图与失效判定（重构期 2）
 *
 * 设计依据：docs/refactor-skill-first-architecture.md §6。
 * 三条立场，全部照抄 character-refs 的既有做法（`scripts/core.mjs:363-398`）：
 *
 *   1. **边是派生索引，不是真相**：全部从节点的 `params` 推出来，能从 nodes 重建。
 *   2. **失效是纯函数，不落盘**：节点只记「我在什么上游条件下生成」，过期**读取时现算**。
 *      好处：上游变回原值 → 下游自动恢复有效，不需要人点「取消失效」。
 *   3. **只标记，不删除**：失效节点的媒体、params、批准记录全部保留（决策 D6）。
 *
 * 本模块不认识任何片型词汇：只认 capability 引用键（ref_nodes / prompt_node / …）。
 */

// ---------------------------------------------------------------------------
// 边的种类
// ---------------------------------------------------------------------------

/** params 里的引用键 → 边 kind。顺序即「同一节点多个上游时的展示顺序」。 */
export const REF_KEYS = {
  // v1.21（重构期 5）：**skill 用 canvas_put 显式声明的依赖**。
  // 这是首选的边来源——旧的反推（ref_nodes / prompt_node …）保留以兼容存量节点。
  dependsOn: 'declared', //     skill 声明（canvas_put 的 depends_on）
  ref_nodes: 'ref', //          参考绑定
  ref_owners: 'ref', //         文件/字段引用的 owner 节点（ref_nodes 解析后反查到的上游）
  ref_video_nodes: 'video-ref', // 白模 / 预演参考
  first_frame_node: 'frame', //  首帧
  last_frame_node: 'frame', //   末帧
  audio_ref_nodes: 'audio-ref', // 声线参考
  prompt_node: 'prompt', //      分镜提示词库
  continuity_from: 'continuity', // 链式续接
  sources: 'concat', //          拼接来源
}

/**
 * 从画布节点数组派生边表。
 *
 * 只产出「上游节点 id → 本节点 id」的有向边；指向不存在节点的引用会被丢掉
 * （画布允许节点被删，历史引用不该让整张图报错）。
 *
 * @param {Array} nodes  project.nodes
 * @returns {Array<{from:string,to:string,kind:string,key:string}>}
 */
export function deriveEdges(nodes) {
  const list = Array.isArray(nodes) ? nodes : []
  const ids = new Set(list.map((n) => n?.id).filter(Boolean))
  // 引用头除了节点 id，也允许 entityId / plan key（媒体引用方言）；派生边先折回节点 id。
  const alias = new Map()
  for (const n of list) {
    if (!n?.id) continue
    if (n.params?.entityId) alias.set(String(n.params.entityId), n.id)
    if (n.params?.key) alias.set(String(n.params.key), n.id)
  }
  const resolveId = (raw) => {
    const s = String(raw || '').trim()
    if (!s) return ''
    const withPrefix = /^node:([^#\s]+)/.exec(s)
    const head = withPrefix ? withPrefix[1] : s.split('#')[0]
    if (ids.has(head)) return head
    return alias.get(head) || ''
  }
  const edges = []
  for (const node of list) {
    if (!node?.id) continue
    const params = node.params || {}
    // P1：有 build.inputs 就以它为准（它是「这次生成实际消耗了什么」的事实），
    // 不再从 9 个 recipe 键反推；老节点没有 build 才走兼容路径。
    const buildInputs = Array.isArray(params.build?.inputs) ? params.build.inputs : null
    const hasBuild = Boolean(buildInputs && buildInputs.length)
    if (hasBuild) {
      for (const input of buildInputs) {
        const from = resolveId(input?.ref)
        if (!from || from === node.id) continue
        edges.push({ from, to: node.id, kind: 'build', key: 'build', role: String(input.role || '') })
      }
    }
    // build.inputs 只覆盖 recipe 槽；`dependsOn`/`sources`/`ref_owners` 仍要照旧派生，
    // 否则渲过一次的节点会丢掉 skill 声明的依赖与拼接来源。
    const SKIP_WITH_BUILD = new Set(['ref_nodes', 'ref_video_nodes', 'first_frame_node', 'last_frame_node', 'audio_ref_nodes', 'prompt_node', 'continuity_from'])
    for (const [key, kind] of Object.entries(REF_KEYS)) {
      if (hasBuild && SKIP_WITH_BUILD.has(key)) continue
      const raw = params[key]
      const refs = Array.isArray(raw) ? raw : (typeof raw === 'string' && raw.trim() ? [raw] : [])
      for (const ref of refs) {
        const from = typeof ref === 'string' ? resolveId(ref) : ''
        if (!from || from === node.id) continue
        edges.push({ from, to: node.id, kind, key })
      }
    }
  }
  return edges
}

/** 从引用里取节点 id（node:<id>...）；非节点引用返回 undefined。 */
function parseRefNodeId(ref) {
  const m = /^node:([^#\s]+)/.exec(String(ref || ''))
  return m ? m[1] : undefined
}

/** 反向索引：nodeId → 它引用的上游（去重）。 */
export function upstreamOf(edges) {
  const map = new Map()
  for (const e of edges) {
    if (!map.has(e.to)) map.set(e.to, [])
    const arr = map.get(e.to)
    if (!arr.some((x) => x.from === e.from && x.kind === e.kind)) arr.push({ from: e.from, kind: e.kind, key: e.key })
  }
  return map
}

/** 正向索引：nodeId → 引用它的下游（去重）。 */
export function downstreamOf(edges) {
  const map = new Map()
  for (const e of edges) {
    if (!map.has(e.from)) map.set(e.from, [])
    const arr = map.get(e.from)
    if (!arr.some((x) => x.to === e.to && x.kind === e.kind)) arr.push({ to: e.to, kind: e.kind, key: e.key })
  }
  return map
}

// ---------------------------------------------------------------------------
// 失效判定
// ---------------------------------------------------------------------------

/**
 * 会改变产物的配置键（与 lib/index.js 的 BREAKING_FIELDS 同义，但这里更细：
 * 每一项都对应一种"下游应该重出"的理由）。
 */
// v1.23：配置按域命名。tier / image.canvas 变更非破坏（只换实现 / 尺寸推导），
// 不在此列；破坏性字段与 lib/index.js 的 BREAKING_FIELDS 对齐。
export const BREAKING_SETTING_KEYS = [
  'aspectRatio', 'video.delivery', 'video.subtitles',
]

/** 这些 kind 的节点是「会被别的节点引用、且被引用时它的内容必须没变」的。 */
const CONTENT_KINDS = new Set(['image', 'video'])

/** 媒体产物：必须能回答「我这一版消费了什么」。没有 build 也没有 legacy builtAt → unknown。 */
const MEDIA_KINDS = new Set(['image', 'video', 'audio'])

/**
 * 算某个节点的失效原因（纯函数）。
 *
 * @param {object} node      目标节点
 * @param {object} ctx
 * @param {object} ctx.project        整个 project（要 settings / nodes）
 * @param {Map}    ctx.upstream        upstreamOf(edges)
 * @param {Map}    ctx.stalenessMemo   已算过的节点 → 结果（避免重复递归）
 * @param {Set}    ctx.visiting        环检测
 * @returns {Array<{code:string, upstream?:string, detail:string}>}  空数组 = 健康
 */
export function staleness(node, ctx) {
  const { project, upstream, stalenessMemo, visiting } = ctx
  const out = []
  if (!node?.id) return out
  const params = node.params || {}
  const settings = project?.settings || {}
  const build = params.build && Number(params.build.v) === 1 ? params.build : null

  // P1（strictBuild）：媒体产物既没有 build 也没有 legacy builtAt → 未知，不再报「健康」。
  if (ctx?.strictBuild && MEDIA_KINDS.has(String(node.kind || '')) && !build && !Number.isFinite(Number(params.builtAt))) {
    out.push({ code: 'unbuilt', detail: '没有构建记录（老节点或手写节点），无法判断是否过期' })
  }

  // P1：有 build 的节点，失效 = 重算每个输入的指纹与产出时比对。
  // sha 不可解析（sha:null / 老数据）的输入跳过，不制造假阳性。
  if (build && Array.isArray(build.inputs)) {
    for (const input of build.inputs) {
      if (!input?.sha) continue
      const cur = typeof ctx.shaOf === 'function' ? ctx.shaOf(String(input.ref || '')) : null
      if (!cur) continue
      if (!cur.ok) {
        out.push({ code: 'input-missing', role: String(input.role || ''), upstream: parseRefNodeId(input.ref), detail: `输入不可解析：${input.ref}${cur.reason ? `（${cur.reason}）` : ''}` })
      } else if (cur.sha !== input.sha) {
        out.push({ code: 'input-changed', role: String(input.role || ''), upstream: parseRefNodeId(input.ref), detail: `${input.role || '输入'} 已变更：${input.ref}` })
      }
    }
  }

  // ① config-changed：本节点生成之后，发生过**破坏性**配置变更（画幅/风格/语言/交付路线…）
  //
  //    为什么不能直接比 `configRev < breakingRev`：节点记的是"我生成时配置的 rev"，
  //    而 breakingRev 是"最近一次破坏性变更的 rev"。一个在破坏**之后**才生成的节点，
  //    configRev 可能仍然 < breakingRev（因为 breakingRev 不复位）——两者混在一起会误判。
  //    正确判据：本节点生成时，那次破坏性变更是否**已经发生**。
  //    台账 `settings.meta.configHistory` 记着每次破坏性变更的 rev，拿它比即可。
  const mineRev = Number(params.configRev ?? build?.configRev)
  const history = Array.isArray(settings?.meta?.configHistory) ? settings.meta.configHistory : []
  if (Number.isFinite(mineRev) && history.length) {
    const later = history.filter((h) => Number(h?.rev) > mineRev)
    if (later.length) {
      const last = later[later.length - 1]
      out.push({
        code: 'config-changed',
        detail: `本节点在 configRev ${mineRev} 生成，之后有过破坏性配置变更：${last.fields.join('/')}（rev ${last.rev}）`,
      })
    }
  } else if (Number.isFinite(mineRev) && !history.length) {
    // 没有台账（期 2 之前的老项目）：退回旧判据，但只在**明确**跨过时判，
    // 避免把"破坏之后生成的节点"误标——那种情况 configRev 往往等于或高于 breakingRev。
    const breakingRev = Number(settings.breakingRev) || 0
    if (mineRev < breakingRev) {
      out.push({
        code: 'config-changed',
        detail: `本节点在 configRev ${mineRev} 生成，晚于破坏性变更（breakingRev=${breakingRev}；无台账，按旧判据）`,
      })
    }
  }

  // ② upstream-restale：任一上游自己就失效 → 下游也失效（连带）
  // ③ upstream-replaced：上游内容被重做（updatedAt 变了）→ 下游失效
  const ups = upstream.get(node.id) || []
  const seen = visiting || new Set()
  if (seen.has(node.id)) return out   // 环：不再往下追（画布允许成环，只是不展开）
  seen.add(node.id)
  for (const { from, kind } of ups) {
    const up = (project?.nodes || []).find((n) => n.id === from)
    if (!up) continue
    const memo = stalenessMemo.get(from)
    const upReasons = memo || staleness(up, { ...ctx, visiting: seen })
    stalenessMemo.set(from, upReasons)
    if (upReasons.length) {
      out.push({
        code: 'upstream-restale',
        upstream: from,
        detail: `上游「${up.title || from}」失效（${upReasons.map((r) => r.code).join(' / ')}）`,
      })
      continue
    }
    // 上游是媒体内容、且生成本节点时它还不存在或已换版本 → 内容变了。
    // 有 build.inputs 时这条不跑：input-changed 已经精确到字段/视图/版本。
    if ((!build || !Array.isArray(build.inputs) || !build.inputs.length) && CONTENT_KINDS.has(up.kind)) {
      // 用「本节点产物生成时刻」比较：同 nodeId 重渲会保留 createdAt，
      // 旧实现用 createdAt 会永远判 stale。builtAt 由 commitRenderProject 写入。
      const builtAt = Number(node.params?.builtAt)
      const bornAt = Number.isFinite(builtAt) && builtAt > 0 ? builtAt : (Number(node.createdAt) || 0)
      const upAt = Number(up.updatedAt) || 0
      if (upAt && bornAt && upAt > bornAt) {
        out.push({
          code: 'upstream-replaced',
          upstream: from,
          detail: `上游「${up.title || from}」在 ${new Date(upAt).toISOString()} 被重做，晚于本节点（${new Date(bornAt).toISOString()}）`,
        })
      }
    }
  }
  seen.delete(node.id)
  return out
}

/**
 * 给整张图算失效状态。纯函数，不写盘。
 *
 * @param {object} project
 * @returns {{ edges, nodes: Map<id, {status, reasons, downstream}>, counts }}
 */
export function analyzeProject(project, opts = {}) {
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []
  const edges = deriveEdges(nodes)
  const upstream = upstreamOf(edges)
  const downstream = downstreamOf(edges)
  const memo = new Map()
  const ctx = { project, upstream, stalenessMemo: memo, visiting: new Set(), shaOf: opts?.shaOf, strictBuild: opts?.strictBuild === true }

  const result = new Map()
  for (const node of nodes) {
    if (!node?.id) continue
    const reasons = memo.has(node.id) ? memo.get(node.id) : staleness(node, ctx)
    memo.set(node.id, reasons)
    const unbuilt = reasons.some((r) => r.code === 'unbuilt')
    // P2.5 软失效：authoredWith 记录的输入 sha 与当前值不符 → prompt-review。
    // 只提示、不进 status/reasons：提示词是判断的产物，上游变了不代表它一定错。
    const authored = Array.isArray(node.params?.authoredWith?.inputs) ? node.params.authoredWith.inputs : []
    const verbatimRefs = Array.isArray(node.params?.verbatimRefs) ? node.params.verbatimRefs.map(String) : []
    const reviews = []
    if (authored.length && typeof ctx.shaOf === 'function') {
      for (const input of authored) {
        if (!input?.sha) continue
        const ref = String(input.ref || '')
        const cur = ctx.shaOf(ref)
        if (!cur?.ok || cur.sha === input.sha) continue
        // verbatim（逐字引用）变了 → 升为硬失效；普通提示词输入只标 prompt-review。
        if (verbatimRefs.includes(ref)) {
          reasons.push({ code: 'verbatim-changed', role: String(input.role || ''), upstream: parseRefNodeId(ref), detail: `逐字槽已变：${ref}` })
        } else {
          reviews.push({ role: String(input.role || ''), ref, expected: input.sha, actual: cur.sha })
        }
      }
    }
    result.set(node.id, {
      id: node.id,
      kind: node.kind || '',
      title: node.title || '',
      group: node.group || '',
      status: unbuilt ? 'unknown' : (reasons.length ? 'stale' : 'ready'),
      reasons,
      promptReview: reviews.length > 0,
      reviews,
      downstream: (downstream.get(node.id) || []).map((x) => x.to),
    })
  }

  // blocked：自己没有直接原因，但下游有 / 或它引用了一个失效上游（第二种已由 upstream-restale 覆盖）。
  // 这里把「自己的失效完全是上游带脏」的节点标成 blocked，便于 UI 区分"要重出" vs "上游好了自然好"。
  for (const [id, info] of result) {
    if (info.status === 'unknown') continue
    const onlyInherited = info.reasons.length > 0 && info.reasons.every((r) => r.code === 'upstream-restale')
    if (onlyInherited) info.status = 'blocked'
  }

  const counts = { ready: 0, stale: 0, blocked: 0, unknown: 0 }
  for (const info of result.values()) counts[info.status] = (counts[info.status] || 0) + 1
  return { edges, nodes: result, counts }
}
