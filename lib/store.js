/**
 * lib/store.js —— 画布写入的「事务语义」纯逻辑（P3 第一切片）
 *
 * 目标（docs/plans/canvas-v2-architecture-plan.md §9）：
 *   · 一个写入口（POST /canvas/commit）最终替代 7 条通道；
 *   · 写前带 expectedRev，冲突返回 409 而不是 last-writer-wins；
 *   · 通道之间的差异收敛成「op」（patch / deps / …），而不是各写各的。
 *
 * 本模块只做纯计算：读 project、改节点、bump rev、判断冲突。
 * 落盘仍由调用方的 saveProject（原子写 + 串行化）负责，避免把 IO 搬进这里造成循环依赖。
 */

/** 项目级修订号：每次 **落盘** +1（saveProject 维护）。老项目没有这个字段时视为 0。 */
export function projectRev(project) {
  const n = Number(project?.rev)
  return Number.isInteger(n) && n >= 0 ? n : 0
}

/** expectedRev 缺省（undefined）表示「不校验」；给了就必须严格相等。 */
export function revConflict(project, expectedRev) {
  if (expectedRev === undefined || expectedRev === null) return false
  return Number(expectedRev) !== projectRev(project)
}

const PATCH_KEYS = ['title', 'group', 'status', 'content', 'media']

/**
 * 改节点的基础属性（不是字段回写、不是数据投影）。
 * @returns {{ok:true, node:object, changed:string[]}|{ok:false, error:string}}
 */
export function applyNodePatch(project, nodeId, changes) {
  const node = (project?.nodes || []).find((n) => n.id === String(nodeId || ''))
  if (!node) return { ok: false, error: `节点不存在：${nodeId || '(空)'}` }
  // 配置卡正文由 applyProjectConfig/putNodeInProject 维护，patch 通道不能改（否则配置卡与 settings 短暂不一致）。
  if (node.params?.configCard && Object.prototype.hasOwnProperty.call(changes || {}, 'content')) {
    return { ok: false, status: 400, error: '配置卡由系统维护：请用画布「⚙ 配置」或 canvas_set_state 修改' }
  }
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return { ok: false, error: 'changes 必须是对象' }
  const unknown = Object.keys(changes).filter((k) => !PATCH_KEYS.includes(k))
  if (unknown.length) return { ok: false, error: `不支持的字段：${unknown.join(' / ')}（允许：${PATCH_KEYS.join(' / ')}）` }
  const changed = []
  for (const key of PATCH_KEYS) {
    if (!(key in changes)) continue
    const v = changes[key]
    if (typeof v !== 'string') return { ok: false, error: `${key} 必须是字符串` }
    if (node[key] !== v) { node[key] = v; changed.push(key) }
  }
  if (changed.length) node.updatedAt = Date.now()
  return { ok: true, node, changed }
}

/**
 * 软边 dependsOn 的增删（硬边 build.inputs 不在这里改）。
 * @returns {{ok:true, node:object, dependsOn:string[]}|{ok:false, error:string}}
 */
export function applyNodeDeps(project, nodeId, { add = [], remove = [] } = {}) {
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []
  const node = nodes.find((n) => n.id === String(nodeId || ''))
  if (!node) return { ok: false, error: `节点不存在：${nodeId || '(空)'}` }
  const ids = new Set(nodes.map((n) => n.id))
  const adds = (Array.isArray(add) ? add : []).map(String).filter(Boolean)
  const removes = (Array.isArray(remove) ? remove : []).map(String).filter(Boolean)
  const bad = [...adds, ...removes].filter((id) => !ids.has(id) || id === node.id)
  if (bad.length) return { ok: false, status: 400, error: `节点不存在或不能自依赖：${bad.join('、')}` }
  const before = new Set(Array.isArray(node.params?.dependsOn) ? node.params.dependsOn.map(String) : [])
  const cur = new Set(before)
  for (const id of adds) cur.add(id)
  for (const id of removes) cur.delete(id)
  // 成环检测：加了新边后从每个新上游出发，若回到本节点就是环（graph 对环当健康，失效会静默不传导）。
  const depsOf = (id) => {
    if (id === node.id) return [...cur]
    const n = nodes.find((x) => x.id === id)
    return Array.isArray(n?.params?.dependsOn) ? n.params.dependsOn.map(String) : []
  }
  for (const start of adds) {
    const seen = new Set()
    const walk = (id, path) => {
      if (id === node.id) return [...path, id]
      if (seen.has(id)) return null
      seen.add(id)
      for (const d of depsOf(id)) {
        const hit = walk(d, [...path, id])
        if (hit) return hit
      }
      return null
    }
    const cycle = walk(start, [node.id])
    if (cycle) return { ok: false, status: 400, error: `依赖成环：${cycle.join(' → ')}` }
  }
  const same = cur.size === before.size && [...cur].every((id) => before.has(id))
  if (same) return { ok: true, node, dependsOn: [...cur], changed: false }
  node.params = { ...(node.params || {}), dependsOn: [...cur] }
  node.updatedAt = Date.now()
  return { ok: true, node, dependsOn: [...cur], changed: true }
}

/**
 * 统一 commit 的入口逻辑（不落盘）。
 * @param {object} project
 * @param {{op:string, expectedRev?:number, nodeId?:string, changes?:object, add?:string[], remove?:string[]}} body
 * @returns {{ok:true, rev:number, node?:object, dependsOn?:string[]}|{ok:false, code?:string, error:string, rev?:number}}
 */
export function commitInMemory(project, body = {}) {
  if (revConflict(project, body.expectedRev)) {
    return { ok: false, code: 'conflict', error: `版本冲突：expectedRev=${body.expectedRev}，当前 rev=${projectRev(project)}`, rev: projectRev(project) }
  }
  const op = String(body.op || '')
  if (op === 'patch') {
    const r = applyNodePatch(project, body.nodeId, body.changes)
    if (!r.ok) return { ok: false, error: r.error, rev: projectRev(project) }
    if (!r.changed.length) return { ok: true, rev: projectRev(project), node: r.node, changed: [] }
    return { ok: true, rev: projectRev(project), node: r.node, changed: r.changed }
  }
  if (op === 'prompt') {
    const node = (project?.nodes || []).find((n) => n.id === String(body.nodeId || ''))
    if (!node) return { ok: false, status: 400, error: `节点不存在：${body.nodeId || '(空)'}`, rev: projectRev(project) }
    if (typeof body.prompt !== 'string') return { ok: false, status: 400, error: 'prompt 必须是字符串', rev: projectRev(project) }
    if (String(node.params?.prompt ?? '') === body.prompt) return { ok: true, rev: projectRev(project), node, changed: [] }
    node.params = { ...(node.params || {}), prompt: body.prompt, promptEdited: true }
    node.updatedAt = Date.now()
    return { ok: true, rev: projectRev(project), node, changed: ['prompt'] }
  }
  if (op === 'deps') {
    const r = applyNodeDeps(project, body.nodeId, { add: body.add, remove: body.remove })
    if (!r.ok) return { ok: false, error: r.error, rev: projectRev(project) }
    if (r.changed === false) return { ok: true, rev: projectRev(project), node: r.node, dependsOn: r.dependsOn, changed: [] }
    return { ok: true, rev: projectRev(project), node: r.node, dependsOn: r.dependsOn, changed: ['dependsOn'] }
  }
  return { ok: false, error: `不支持的 op：${op || '(空)'}（当前：patch / deps）`, rev: projectRev(project) }
}
