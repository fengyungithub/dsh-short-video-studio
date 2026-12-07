/**
 * lib/canvas-media.js —— 把生成产物写回「owner 节点」的媒体字段。
 *
 * 依据 `docs/canvas-node-rules.md` §4.2「一产物一 owner」：
 *   每个产物有且只有一个 owner 节点；生成产物时写回 owner 的字段，
 *   **不新建同类兄弟节点**（`targetNodeId + fieldKey` → `values[fieldKey]`）。
 *
 * 场景（character-refs 参考图集）：`entity` + `layout=gallery`，
 *   `fields: [{ key: 'views', type: 'mediaList' }, …]`，
 *   `values.views = [{ view: 'front-full', file: 'canvas/<sid>/…png', current: 8, versions: [...], confirmed: false }, …]`
 *
 * 本模块是纯函数（只改传入的 node 对象，不写盘、不做路径落地）；
 * 落地（把工作区文件拷进 `canvas/<sid>/`）仍由调用方的 `stageMedia` 负责。
 */

/** 判断某个字段能不能接住一份媒体。 */
function mediaKindOf(field) {
  const t = String(field?.type || '')
  if (t === 'mediaList') return 'mediaList'
  if (t === 'media') return 'media'
  // refMedia：单条媒体引用，值是产物节点 id（不是路径）
  if (t === 'refMedia') return 'media'
  return ''
}

/**
 * 选目标字段：显式 key 优先；否则取该节点第一个 mediaList，再退到第一个 media。
 * @returns {{ ok: true, field: object, kind: 'mediaList'|'media' } | { ok: false, error: string }}
 */
export function pickMediaField(node, fieldKey = '') {
  const fields = Array.isArray(node?.params?.fields) ? node.params.fields : []
  const want = String(fieldKey || '').trim()
  if (want) {
    const hit = fields.find((f) => String(f?.key) === want)
    if (!hit) return { ok: false, error: `目标节点没有字段 ${want}（现有：${fields.map((f) => f.key).join(' / ') || '无'}）` }
    const kind = mediaKindOf(hit)
    if (!kind) return { ok: false, error: `目标字段 ${want} 的类型是 ${hit.type}，不是 media / mediaList` }
    return { ok: true, field: hit, kind }
  }
  const list = fields.find((f) => mediaKindOf(f) === 'mediaList')
  if (list) return { ok: true, field: list, kind: 'mediaList' }
  const one = fields.find((f) => mediaKindOf(f) === 'media')
  if (one) return { ok: true, field: one, kind: 'media' }
  return { ok: false, error: '目标节点没有 media / mediaList 字段（它不是媒体 owner）' }
}

/** mediaList 项的身份键：view / key / id / slot 里第一个有值的。 */
function identityOf(item) {
  if (!item || typeof item !== 'object') return null
  for (const k of ['view', 'key', 'id', 'slot']) {
    const v = item[k]
    if (v !== undefined && v !== null && String(v) !== '') return { key: k, value: String(v) }
  }
  return null
}

/** 派生的计数（`derive: 'views.length'`）就地重算，避免画布上「视图数」滞后。 */
function refreshDerived(node, listKey, length) {
  const p = node?.params
  if (!p || !Array.isArray(p.fields)) return
  for (const f of p.fields) {
    if (String(f?.type) !== 'derived' || String(f.derive) !== `${listKey}.length`) continue
    if (!p.derived || typeof p.derived !== 'object') p.derived = {}
    p.derived[String(f.key)] = length
  }
}

/**
 * 把一份媒体写进 owner 节点的媒体字段。
 *
 * mediaList：按 `item` 的 view/key/id/slot 找同一条并合并（有则更新、无则追加）；
 *            写入的 `file` 一定是调用方给的可伺服路径（`canvas/<sid>/…`）。
 * media：直接覆盖成该路径。
 *
 * @param {object} node 画布节点（就地修改 params.values）
 * @param {{ field?: string, item?: object, mediaPath: string }} opts
 * @returns {{ ok: true, field: string, kind: string, created: boolean, item: object|null, count: number }
 *          | { ok: false, error: string }}
 */
export function writeMediaIntoNode(node, { field = '', item = null, mediaPath = '', nodeRef = '' } = {}) {
  if (!node || typeof node !== 'object') return { ok: false, error: '目标节点不存在' }
  const picked = pickMediaField(node, field)
  if (!picked.ok) return picked
  const { field: spec, kind } = picked
  const key = String(spec.key)
  const p = node.params
  if (!p.values || typeof p.values !== 'object') p.values = {}
  // refMedia：字段保存的是产物节点 id；媒体仍在产物节点上（卡片不带字节）。
  if (String(spec.type) === 'refMedia') {
    const ref = String(nodeRef || '').trim()
    if (!ref) return { ok: false, error: 'refMedia 字段需要 nodeRef（产物节点 id）' }
    p.values[key] = ref
    return { ok: true, field: key, kind: 'refMedia', created: true, item: null, count: 1 }
  }
  const media = String(mediaPath || '').trim()
  if (!media) return { ok: false, error: '缺 mediaPath' }

  if (kind === 'media') {
    p.values[key] = media
    return { ok: true, field: key, kind, created: true, item: null, count: 1 }
  }

  const arr = Array.isArray(p.values[key]) ? p.values[key].slice() : []
  const next = item && typeof item === 'object' ? { ...item } : {}
  const id = identityOf(next)
  let idx = -1
  if (id) {
    idx = arr.findIndex((x) => x && typeof x === 'object' && String(x[id.key] ?? '') === id.value)
  }
  const entry = idx >= 0 ? { ...arr[idx], ...next, file: media } : { ...next, file: media }
  if (idx >= 0) arr[idx] = entry
  else arr.push(entry)
  p.values[key] = arr
  refreshDerived(node, key, arr.length)
  return { ok: true, field: key, kind, created: idx < 0, item: entry, count: arr.length }
}

/** 给「已经写回 owner」的渲染节点打辅助标记（画布不再当它是内容，但仍可追溯）。 */
export function markWritebackSource(node, { targetNodeId, field, at = new Date().toISOString() }) {
  if (!node || typeof node !== 'object') return false
  if (!node.params || typeof node.params !== 'object') node.params = {}
  node.params.auxiliary = true
  node.params.auxKind = 'asset-writeback'
  node.params.wroteTo = { nodeId: String(targetNodeId || ''), field: String(field || ''), at }
  return true
}

// ---------------------------------------------------------------------------
// 分镜帧（keyframe）：一切一 `image` 节点的 id 规范与节点构造
//
// 依据 `docs/plans/storyboard-keyframe-shape-plan.md`（2026-12-02 拍板 C）：
//   · 帧是一等图片产物，用 `image` 节点承载（versions / recipe / 版本切换全部现成）；
//   · id 用 `kf-<段号>-<切序>`，**skill 侧可确定性计算**，不需要先查画布拿 uuid；
//   · 段卡只留指针：`cuts[i].picture` + `cuts[i].keyframeId`。
// ---------------------------------------------------------------------------

/** `kf-<段号>-<切序>`（例：`kf-E01-01-0`）。段号里的非安全字符折成 `-`。 */
export function keyframeNodeId(segmentId, cutIndex) {
  const safe = String(segmentId ?? '').trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'seg'
  return `kf-${safe}-${Number(cutIndex) || 0}`
}

/** 已有节点里最大的 order + 1（画布排序用；纯函数，不写盘）。 */
function nextOrderOf(nodes) {
  return (Array.isArray(nodes) ? nodes : []).reduce((m, n) => Math.max(m, Number(n?.order) || 0), 0) + 1
}

/**
 * 确保「帧节点」存在（按 canonical id upsert，**绝不新建第二个**）。
 *
 * 只负责节点骨架；`media` / `versions` / `recipe` 由 `comfy_generate_image(nodeId=…)` 追加版本时维护。
 *
 * @returns {object} node（就地修改传入的 project）
 */
export function ensureImageNode(project, { id, title, group = 'ungrouped', meta = null, prompt, media = '' } = {}) {
  const nodeId = String(id || '').trim()
  if (!nodeId) throw new Error('ensureImageNode 需要 id')
  const nodes = Array.isArray(project?.nodes) ? project.nodes : (project.nodes = [])
  let node = nodes.find((n) => n && n.id === nodeId) || null
  const now = Date.now()
  if (!node) {
    node = {
      id: nodeId, kind: 'image', title: String(title || nodeId), content: '', media: String(media || ''),
      group: String(group || 'ungrouped'), status: 'ready', createdAt: now, updatedAt: now,
      order: nextOrderOf(nodes), params: {},
    }
    nodes.push(node)
  } else {
    if (title) node.title = String(title)
    if (group) node.group = String(group)
    if (media) node.media = String(media)
    node.updatedAt = now
    node.status = 'ready'
  }
  node.params = { ...(node.params || {}) }
  if (prompt !== undefined) node.params.prompt = String(prompt)
  if (meta && typeof meta === 'object') node.params.meta = { ...(node.params.meta || {}), ...meta }
  return node
}

/** 在 groupOrder 里把 `group` 插到 `afterGroup` 之后（幂等；缺 afterGroup 就追加到末尾）。 */
export function ensureGroupOrder(project, group, afterGroup = '') {
  const g = String(group || '').trim()
  if (!g) return false
  if (!project.settings || typeof project.settings !== 'object') project.settings = {}
  const cur = Array.isArray(project.settings.groupOrder) ? project.settings.groupOrder.slice() : []
  if (cur.includes(g)) return false
  const at = afterGroup ? cur.indexOf(String(afterGroup)) : -1
  if (at >= 0) cur.splice(at + 1, 0, g)
  else cur.push(g)
  project.settings.groupOrder = cur
  return true
}

/**
 * 从 cut 推出「该挂哪些资产」的语义规格（不含具体文件）。
 *
 * 规则来自 novel-storyboard 的原始意图：分镜图提示词直呼角色名、配合设定图出图。
 *   · 角色 = `cut.characters`（C01…）；特写（close/特写/近景）优先 face-front，其余优先 front-full
 *   · 场景 = `cut.sceneIndex` / 段 `sceneIndex`
 *   · 道具 = `cut.props`（P01…）
 *
 * 放在这里是因为**插件与迁移脚本必须用同一套规则**（迁移出来的老帧节点也要能被重抽重新解析）。
 */
export function keyframeRefSpecOf(cut, data) {
  const sceneIndex = Number(cut?.sceneIndex ?? data?.sceneIndex)
  const size = String(cut?.size || '').toLowerCase()
  return {
    characters: Array.isArray(cut?.characters) ? cut.characters.map(String) : [],
    props: Array.isArray(cut?.props) ? cut.props.map(String) : [],
    sceneIndex: Number.isFinite(sceneIndex) ? sceneIndex : null,
    closeup: /close|特写|近景/.test(size),
  }
}
