import { markdownToHtml } from './markdown.js'

(function () {
  'use strict'

  const ROUTE_ROOT = '/dsh-short-video-studio'
  const TOKEN = window.__DSH_SVS_TOKEN__ || ''
  const params = new URLSearchParams(window.location.search)
  const sessionId = params.get('sessionId') || ''
  const workspaceId = params.get('workspaceId') || ''

  // ---- 主题：跟随 DSH 的浅色/深色 ----
  // 首屏由 index.html 的 inline 脚本定（?theme= 优先，其次系统偏好），这里只管**运行中**的跟随：
  // 宿主 lib/client.js 在 DSH 主题变化时 postMessage 过来。监听器在 load() 之前注册，
  // 所以即使画布数据加载失败，主题跟随仍然有效。
  const THEME_CHANNEL = 'dsh-short-video-studio'
  function applyTheme(t) {
    if (t !== 'light' && t !== 'dark') return
    if (document.documentElement.getAttribute('data-theme') === t) return
    document.documentElement.setAttribute('data-theme', t)
  }
  window.addEventListener('message', async (e) => {
    // 只认同源消息；再用 channel + type 把主题消息和其他消息区分开
    if (e.origin !== window.location.origin) return
    const d = e.data
    if (d && d.channel === THEME_CHANNEL && d.type === 'theme') { applyTheme(d.theme); return }
    // 嵌入报告的回写（staging 拖动后「导出」→ postMessage 到这里）。
    // 只走**补丁**接口：报告只声明"我改了哪几场"，其余场次以文件为准——
    // 这样画布上另一些手改过的地方不会被整份覆盖。
    if (d && d.type === 'novel-staging:patch' && d.patch) {
      try {
        const r = await api('/canvas/export-dataset', {
          method: 'POST',
          body: JSON.stringify({ dataset: 'staging', patch: d.patch }),
        })
        load()
        if (r && r.applied === 0) console.info('[canvas] staging 补丁：没有改动')
        else console.info(`[canvas] staging 补丁已回写 ${r && r.applied} 场（rev ${r && r.rev}）`)
      } catch (err) {
        console.error('[canvas] staging 补丁回写失败', err)
      }
    }
  })
  // 宿主没给 ?theme=（宿主没装主题服务，或本页被单独打开）时跟随系统，并在系统切换时跟着变
  if (!params.get('theme') && typeof matchMedia === 'function') {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const syncTheme = () => applyTheme(mq.matches ? 'dark' : 'light')
    syncTheme()
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', syncTheme)
  }

  const DEFAULT_GROUP = 'ungrouped'

  // 当前项目里出现过的分组（settings.groupOrder + 节点实际分组），供分组输入框的候选列表用
  let knownGroups = []

  const el = {
    canvas: document.getElementById('canvas'),
    meta: document.getElementById('meta'),
    config: document.getElementById('config'),
    refresh: document.getElementById('refresh'),
    locate: document.getElementById('locate'),
    jump: document.getElementById('jump'),
    autofollow: document.getElementById('autofollow'),
    followToggle: document.getElementById('follow-toggle'),
    showAux: document.getElementById('show-aux'),
    showAuxToggle: document.getElementById('show-aux-toggle'),
    staleOnly: document.getElementById('stale-only'),
    staleOnlyLabel: document.getElementById('stale-only-label'),
    arrGrid: document.getElementById('arr-grid'),
    arrRow: document.getElementById('arr-row'),
    addUpload: document.getElementById('add-upload'),
    addAssets: document.getElementById('add-assets'),
  }

  // 当前项目快照（配置面板 / 影响预览用）
  let currentProject = null
  // P0：依赖图快照（GET /canvas/graph）。宿主没有这条路由时保持空 Map，不影响旧行为。
  let graphByNode = new Map()

  // 最新主线节点 id（渲染时记录，供空白点击 / 顶部按钮 / 跟随模式定位）
  let latestMainNodeId = null
  // 跟随最新模式（checkbox）：勾选后进入画布自动定位 + 停留在画布时轮询新主线节点自动跟随
  // 排列方式：网格（默认）/ 单行横滑。都是卡片视图，只换排法。
  const ARR_KEY = 'dsh-svs-arrangement:' + sessionId
  let arrangement = 'grid'
  try { arrangement = localStorage.getItem(ARR_KEY) === 'row' ? 'row' : 'grid' } catch (e) {}

  // 组折叠状态（按会话 + 分组名记忆）
  const COLLAPSE_KEY = 'dsh-svs-collapsed-groups:' + sessionId
  function collapsedGroups() {
    try {
      const raw = localStorage.getItem(COLLAPSE_KEY)
      const arr = raw ? JSON.parse(raw) : []
      return new Set(Array.isArray(arr) ? arr : [])
    } catch (e) { return new Set() }
  }
  function saveCollapsedGroups(set) {
    try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...set])) } catch (e) {}
  }

  /** 缩略图比例跟随项目画幅：竖屏不会有左右黑边，列宽也随画幅调。 */
  function applyAspectVars(project) {
    const m = String((project && project.settings && project.settings.aspectRatio) || '16:9').split(/[:x/]/)
    const rw = Number(m[0]) || 16
    const rh = Number(m[1]) || 9
    const portrait = rh > rw
    const root = document.documentElement
    root.style.setProperty('--thumb-ar', rw + ' / ' + rh)
    root.style.setProperty('--card-min', portrait ? '150px' : '220px')
    root.style.setProperty('--card-w', portrait ? '176px' : '260px')
  }

  // 是否在画布上显示「自检帧」辅助产物（默认不显示：它们只是门的证据，不是交付内容）
  const AUX_KEY = 'dsh-svs-show-aux:' + sessionId
  let showAux = false
  try { showAux = localStorage.getItem(AUX_KEY) === '1' } catch (e) {}

  const FOLLOW_KEY = 'dsh-svs-autofollow:' + sessionId
  let followEnabled = false
  let followInited = false
  let followTimer = null
  let lastMainIds = new Set()

  function apiUrl(action) {
    // action 可能自带 query（如 '/canvas/node?id=…'），此时用 & 拼接，避免第二个 ? 把 sessionId 吞进参数值
    const u = new URLSearchParams({ sessionId, workspaceId })
    return ROUTE_ROOT + '/api' + action + (action.includes('?') ? '&' : '?') + u.toString()
  }

  async function api(action, init) {
    const res = await fetch(apiUrl(action), {
      ...init,
      headers: { 'content-type': 'application/json', 'x-dsh-svs-token': TOKEN, ...(init?.headers || {}) },
    })
    if (!res.ok) {
      // 非 2xx 也把 body 读出来：字段保存的 409 冲突（code:'conflict' + conflict 三方值）
      // 需要原样交给调用方处理，不能只剩一句「409」。
      let payload = null
      try { payload = await res.json() } catch (e) { payload = null }
      const msg = (payload && payload.message) || res.status
      const err = new Error(msg)
      err.status = res.status
      err.code = payload && payload.code
      err.payload = payload
      throw err
    }
    return res.json()
  }

  /**
   * 资产卡的提示词区：媒体产物 + 可编辑提示词在同一张卡里。
   * 改动只落 `node.params.prompt`；回写由「回写」按钮显式触发（不自动写，避免误改 JSON）。
   */
  /**
   * 站位卡（v1.23+）：与 novel-staging 的 report.html **功能对齐**。
   *
   * 报告有的能力：拖动 / 点选 / 坐站切换 / 8 向朝向 / 移出到场外托盘 / 还原。
   * 画布自己渲染所以不走 iframe，交互直接改 params.data.places，右侧文本同步刷新。
   *
   * data: { scene:{ep,scene,sceneId,lighting}, items:[{name,plan,on}],
   *         places:[{name,present,item,side,along,posture,facing}],
   *         absent:[{name,posture,facing}], extras, extrasWhere, why }
   */
  /**
   * 角色卡（v1.23）：图组 + 分层字段 + 音色 + 出图提示词。
   * data: { name, oneLiner, layers:{face,hair,build,skin}, outfit, voice, views:[{id,media,v}], prompt, appearanceText }
   */
  

  // ---- 记录卡（kind=record）：form 只是编辑态；按 params.fields 渲染字段 ---------------------
  // 同步元数据由后端维护：values（画布当前值）/ base（上次同步基线）/ dirty（人改未回写）
  // / derived（只读计算值）。保存只提交改动的那个字段；两边都改过 → 409 三方冲突。
  // 默认 view 注册表：节点没有显式 template/card 时按 kind 兜底。
  // P2 先保持默认值为 null（继续走现有 fallback），后续 theme 会覆盖这里。
  const DEFAULT_TEMPLATES = {
    entity: { template: null, card: null },
    text: { template: null, card: null },
    table: { template: null, card: null },
    image: { template: null, card: null },
    video: { template: null, card: null },
    audio: { template: null, card: null },
    page: { template: null, card: null },
  }

  /** 节点实际使用的 template：显式 > kind 默认 > null（走通用 fallback）。 */
  function nodeTemplateOf(node) {
    if (node?.params?.template) return node.params.template
    return DEFAULT_TEMPLATES[node?.kind]?.template || null
  }

  /** 节点实际使用的列表卡：显式 > kind 默认 > null（走通用 fallback）。 */
  function nodeCardOf(node) {
    if (node?.params?.card) return node.params.card
    return DEFAULT_TEMPLATES[node?.kind]?.card || null
  }

  const FORM_EDITABLE_TYPES = new Set(['text', 'markdown', 'number', 'select', 'toggle', 'lines', 'json'])
  const FORM_KNOWN_TYPES = new Set([...FORM_EDITABLE_TYPES, 'list', 'derived', 'media', 'mediaList'])

  function fieldRawValue(node, key) {
    const values = node.params && node.params.values
    if (!values || typeof values !== 'object') return undefined
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : undefined
  }

  /** 字段值的可读文本（对象/数组给 JSON，别渲染成 [object Object]）。 */
  function fieldText(v) {
    if (v === undefined || v === null) return ''
    if (typeof v === 'string') return v
    if (typeof v === 'number' || typeof v === 'boolean') return String(v)
    try { return JSON.stringify(v, null, 2) } catch (e) { return String(v) }
  }

  /** list 字段 item 模板：{{index}}（1 起）+ {{任意字段}}（支持 a.b 点号）。 */
  function fillFieldTemplate(tpl, scope) {
    return String(tpl == null ? '' : tpl).replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (m, name) => {
      if (name === 'index') return String(scope.index)
      let cur = scope.item
      for (const seg of name.split('.')) {
        if (cur === null || cur === undefined || typeof cur !== 'object') { cur = undefined; break }
        cur = cur[seg]
      }
      if (cur === undefined || cur === null) return ''
      return typeof cur === 'object' ? fieldText(cur) : String(cur)
    })
  }

  /** select 的 options 两种写法都吃：['值'] 与 [['值','标签']]（对象 {value,label} 也认）。 */
  function formFieldOptions(field) {
    const out = []
    const raw = Array.isArray(field.options) ? field.options : []
    for (const opt of raw) {
      if (Array.isArray(opt)) out.push({ value: String(opt[0] === undefined ? '' : opt[0]), label: String(opt[1] === undefined ? opt[0] : opt[1]) })
      else if (opt && typeof opt === 'object') out.push({ value: String(opt.value ?? opt.key ?? ''), label: String(opt.label ?? opt.value ?? '') })
      else out.push({ value: String(opt), label: String(opt) })
    }
    return out
  }

  /** media / mediaList 字段：值可能是路径字符串、对象（media/file/path/src）或它们的数组。 */
  function formFieldMediaPaths(value) {
    const out = []
    const push = (v) => {
      if (v === undefined || v === null || v === '') return
      if (typeof v === 'string') { out.push(v); return }
      if (Array.isArray(v)) { for (const x of v) push(x); return }
      if (typeof v === 'object') {
        const p = v.media || v.file || v.path || v.src
        if (typeof p === 'string' && p) out.push(p)
      }
    }
    push(value)
    return out
  }

  function formListElement(field, value) {
    const box = document.createElement('div')
    box.className = 'form-list'
    const arr = Array.isArray(value) ? value : (value === undefined || value === null ? [] : [value])
    if (!arr.length) {
      const empty = document.createElement('div')
      empty.className = 'field-readonly'
      empty.textContent = '（空）'
      box.appendChild(empty)
      return box
    }
    const tpl = field.item && typeof field.item === 'object' ? field.item : null
    arr.forEach((entry, i) => {
      const item = document.createElement('div')
      item.className = 'form-list-item'
      const scope = { index: i + 1, item: entry && typeof entry === 'object' ? entry : { value: entry } }
      const t = document.createElement('div')
      t.className = 'form-list-title'
      t.textContent = tpl && tpl.title ? fillFieldTemplate(tpl.title, scope) : '#' + (i + 1)
      const b = document.createElement('div')
      b.className = 'form-list-body'
      b.textContent = tpl && tpl.body
        ? fillFieldTemplate(tpl.body, scope)
        : (typeof entry === 'string' ? entry : fieldText(entry))
      item.appendChild(t)
      item.appendChild(b)
      box.appendChild(item)
    })
    return box
  }

  function formMediaElement(value) {
    const wrap = document.createElement('div')
    wrap.className = 'form-media'
    const paths = formFieldMediaPaths(value)
    if (!paths.length) {
      const empty = document.createElement('div')
      empty.className = 'field-readonly'
      empty.textContent = '（无媒体）'
      wrap.appendChild(empty)
      return wrap
    }
    for (const p of paths) {
      const isVideo = /\.(mp4|webm|mov|m4v)$/i.test(p)
      if (isVideo) {
        const holder = document.createElement('div')
        holder.className = 'media-video'
        const v = document.createElement('video')
        v.controls = true
        v.preload = 'metadata'
        v.src = mediaUrl(p)
        holder.appendChild(v)
        const zoom = document.createElement('button')
        zoom.className = 'media-zoom'
        zoom.type = 'button'
        zoom.textContent = '⤢'
        zoom.title = '放大'
        zoom.setAttribute('aria-label', '放大视频')
        zoom.onclick = () => openImageLightbox(v.src, '')
        holder.appendChild(zoom)
        wrap.appendChild(holder)
      } else {
        const img = document.createElement('img')
        img.loading = 'lazy'
        img.alt = ''
        img.src = mediaUrl(p)
        img.title = '点击放大'
        img.tabIndex = 0
        img.style.cursor = 'zoom-in'
        const openBig = () => openImageLightbox(img.src, img.alt)
        img.addEventListener('click', openBig)
        img.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBig() } })
        wrap.appendChild(img)
      }
    }
    return wrap
  }

  /**
   * refMedia 解析：支持 `node:<id>#view:<view>`，也兼容旧节点 id / 旧文件路径。
   * 角色卡的 sheet 未绑定时，按 meta.character 回退到同名参考图集的 front-full 锚点。
   */
  function resolveRefMedia(raw, node) {
    let ref = String(raw || '').trim()
    let view = ''
    const m = ref.match(/^node:([^#]+)(?:#view:(.+))?$/)
    if (m) { ref = m[1]; view = m[2] || '' }
    let target = (currentProject?.nodes || []).find((n) => n.id === ref)
    // 角色卡未绑定：按角色名找参考图集，自动回退 front-full。
    if (!target && node?.params?.meta?.character) {
      const name = String(node.params.meta.character)
      target = (currentProject?.nodes || []).find((n) => n.params?.meta?.assetType === 'character-refs'
        && (n.params?.meta?.character === name || String(n.title || '').startsWith(name)))
      if (target) view = view || 'front-full'
    }
    if (!target) {
      target = (currentProject?.nodes || []).find((n) => n.media && n.media === ref)
    }
    const views = Array.isArray(target?.params?.values?.views) ? target.params.values.views : []
    const hit = view ? views.find((v) => v.view === view) : views[0]
    return {
      target: target || null,
      view: view || hit?.view || '',
      file: hit?.file || target?.media || '',
    }
  }

  /** refMedia：字段值是产物节点 id —— 显示产物标题/缩略图，点击跳到产物（P1.5）。 */
  function formRefMediaElement(field, node) {
    const box = document.createElement('div')
    box.className = 'field-refmedia'
    const id = String(fieldRawValue(node, field.key) || '').trim()
    const resolved = resolveRefMedia(id, node)
    if (!resolved.target) {
      box.textContent = id ? `引用的产物节点不存在：${id}` : '（未绑定产物）'
      return box
    }
    const target = resolved.target
    if (resolved.file) {
      const img = document.createElement('img')
      img.src = mediaUrl(resolved.file)
      img.alt = target.title || id
      img.loading = 'lazy'
      box.appendChild(img)
    }
    const btn = document.createElement('button')
    btn.className = 'btn small'
    btn.type = 'button'
    btn.textContent = '→ ' + (target.title || id) + (resolved.view ? ' · ' + resolved.view : '')
    btn.title = '跳到产物节点（媒体与版本都在它身上）'
    btn.onclick = (e) => {
      e.stopPropagation()
      locateNode(target.id)
      openNodeDetail(target)
    }
    box.appendChild(btn)
    return box
  }

  function formReadonlyElement(field, node) {
    const type = String(field.type || '')
    if (type === 'list') return formListElement(field, fieldRawValue(node, field.key))
    if (type === 'derived') {
      const derived = node.params && node.params.derived && typeof node.params.derived === 'object'
        ? node.params.derived[field.key]
        : undefined
      const d = document.createElement('div')
      d.className = 'field-readonly form-derived'
      d.textContent = derived === undefined || derived === null || derived === '' ? '—' : fieldText(derived)
      return d
    }
    if (type === 'refMedia') return formRefMediaElement(field, node)
    if (type === 'media' || type === 'mediaList') return formMediaElement(fieldRawValue(node, field.key))
    // 未知类型：只读 JSON，不猜编辑语义
    const pre = document.createElement('pre')
    pre.className = 'field-json'
    pre.textContent = fieldText(fieldRawValue(node, field.key)) || '（空）'
    return pre
  }

  /** 批量保存记录卡的字段；changes = {字段key: 新值}。 */
  function saveFormChanges(node, changes, force) {
    return api('/canvas/node/' + encodeURIComponent(node.id) + '/fields', {
      method: 'POST',
      body: JSON.stringify(force ? { changes, force: true } : { changes }),
    })
  }

  /** 保存单个字段（changes 里只有这一个键）；force=true 用于「用画布值覆盖」。 */
  function saveFormField(node, field, value, force) {
    const changes = {}
    changes[field.key] = value
    return api('/canvas/node/' + encodeURIComponent(node.id) + '/fields', {
      method: 'POST',
      body: JSON.stringify(force ? { changes, force: true } : { changes }),
    })
  }

  /** 用保存响应里的节点覆盖本地快照（values/base/dirty 都以服务端为准）。 */
  function applySavedNode(node, r) {
    if (!r || !r.node) return
    if (r.node.params) node.params = r.node.params
    if (r.node.status) node.status = r.node.status
  }

  /** 409 冲突：base / canvas / json 三方值摆出来，让人选边（复用页面已有的 openDialog）。 */
  function openFieldConflict(field, conflict) {
    return new Promise((resolve) => {
      const dlg = openDialog('字段冲突：' + (field.label || field.key || ''))
      const intro = document.createElement('p')
      intro.className = 'conflict-intro'
      intro.textContent = '这个字段在画布和 JSON 两边都被改过，无法自动合并。选一个值继续：'
      dlg.body.appendChild(intro)
      const rows = [
        ['base（上次同步的指纹）', conflict.base],
        ['canvas（画布当前）', conflict.canvas],
        ['json（JSON 当前）', conflict.json],
      ]
      for (const [name, v] of rows) {
        const box = document.createElement('div')
        box.className = 'conflict-block'
        const h = document.createElement('div')
        h.className = 'conflict-label'
        h.textContent = name
        const pre = document.createElement('pre')
        pre.className = 'conflict-value'
        const text = fieldText(v)
        pre.textContent = (text.length > 2000 ? text.slice(0, 2000) + '…' : text) || '（空）'
        box.appendChild(h)
        box.appendChild(pre)
        dlg.body.appendChild(box)
      }
      // ✕ 关掉对话框 = 什么都不做（输入框保持原样）。用观察 host 移除来兜住，避免 promise 永远挂着。
      const host = dlg.box.parentElement
      let done = false
      let observer = null
      const finish = (val) => {
        if (done) return
        done = true
        if (observer) observer.disconnect()
        dlg.close()
        resolve(val)
      }
      if (host && typeof MutationObserver === 'function') {
        observer = new MutationObserver(() => { if (!document.body.contains(host)) finish('cancel') })
        observer.observe(document.body, { childList: true })
      }
      dlg.foot.appendChild(dialogBtn('取消', () => finish('cancel')))
      dlg.foot.appendChild(dialogBtn('采用 JSON 值', () => finish('json')))
      dlg.foot.appendChild(dialogBtn('用画布值覆盖', () => finish('canvas'), 'btn-accent'))
    })
  }

  /**
   * 提交一个字段的改动。
   * 成功 → 该字段给「已保存」轻提示；失败 → 字段下方红字（不整页 alert）；
   * 409 → 三方冲突对话框：覆盖（force 重发）或采用 JSON 值（重置输入框）。
   */
  async function commitFormField(node, field, value, ui) {
    const sig = JSON.stringify(value === undefined ? null : value)
    if (ui.lastSubmitted === sig) return
    if (ui.busy) { ui.pending = { value, sig }; return }
    ui.busy = true
    ui.lastSubmitted = sig
    if (ui.err) ui.err.textContent = ''
    if (ui.hint) { ui.hint.textContent = '保存中…'; ui.hint.className = 'field-saved' }
    try {
      const r = await saveFormField(node, field, value, false)
      applySavedNode(node, r)
      if (ui.repaint) ui.repaint()
      if (ui.hint) {
        ui.hint.textContent = '已保存'
        ui.hint.className = 'field-saved saved'
        clearTimeout(ui.savedTimer)
        ui.savedTimer = setTimeout(() => {
          if (!ui.hint) return
          ui.hint.textContent = ''
          ui.hint.className = 'field-saved'
        }, 2000)
      }
    } catch (e) {
      ui.lastSubmitted = null
      if (e && e.code === 'conflict' && e.payload && e.payload.conflict) {
        const conflict = e.payload.conflict
        const choice = await openFieldConflict(field, conflict)
        if (choice === 'canvas') {
          try {
            const r2 = await saveFormField(node, field, value, true)
            applySavedNode(node, r2)
            if (ui.repaint) ui.repaint()
            if (ui.hint) {
              ui.hint.textContent = '已保存（用画布值覆盖）'
              ui.hint.className = 'field-saved saved'
            }
          } catch (e2) {
            if (ui.err) ui.err.textContent = '覆盖失败：' + (e2.message || String(e2))
          }
        } else if (choice === 'json') {
          if (ui.reset) ui.reset(conflict.json)
          if (ui.hint) {
            ui.hint.textContent = '已恢复为 JSON 值'
            ui.hint.className = 'field-saved'
          }
        } else if (ui.hint) {
          ui.hint.textContent = ''
          ui.hint.className = 'field-saved'
        }
      } else if (ui.err) {
        if (ui.hint) { ui.hint.textContent = ''; ui.hint.className = 'field-saved' }
        ui.err.textContent = '保存失败：' + (e.message || String(e))
      }
    } finally {
      ui.busy = false
      const pending = ui.pending
      ui.pending = null
      if (pending && pending.sig !== ui.lastSubmitted) commitFormField(node, field, pending.value, ui)
    }
  }

  /** 文本类控件：input 防抖 400ms 保存，change（失焦/回车）立即保存。 */
  function bindFieldTextControl(control, node, field, ui, read, write) {
    let timer = null
    const flush = () => {
      if (timer) { clearTimeout(timer); timer = null }
      commitFormField(node, field, read(), ui)
    }
    control.addEventListener('input', () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, 400)
    })
    control.addEventListener('change', flush)
    ui.reset = (jsonValue) => {
      write(jsonValue)
      ui.lastSubmitted = null
    }
  }

  function cloneValue(v) {
    try { return structuredClone(v) } catch (e) { try { return JSON.parse(JSON.stringify(v)) } catch (e2) { return v } }
  }
  function sameValue(a, b) {
    if (a === b) return true
    try { return JSON.stringify(a) === JSON.stringify(b) } catch (e) { return false }
  }

  /** 参考图灯箱：点图放大；点背景 / ✕ / Esc 关闭。 */
  function openImageLightbox(src, alt) {
    const host = document.createElement('div')
    host.className = 'image-lightbox-host'
    const box = document.createElement('div')
    box.className = 'image-lightbox'
    const isVideo = /\.(mp4|webm|mov|m4v)$/i.test(String(src || ''))
    const img = document.createElement(isVideo ? 'video' : 'img')
    img.src = src
    if (isVideo) { img.controls = true; img.preload = 'metadata' }
    else img.alt = alt || ''
    const close = document.createElement('button')
    close.className = 'image-lightbox-close'
    close.type = 'button'
    close.textContent = '✕'
    close.title = '关闭'
    close.setAttribute('aria-label', '关闭大图')
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done() } }
    const done = () => { document.removeEventListener('keydown', onKey, true); host.remove() }
    close.onclick = done
    host.onclick = (e) => { if (e.target === host) done() }
    box.onclick = (e) => e.stopPropagation()
    box.appendChild(img)
    box.appendChild(close)
    host.appendChild(box)
    document.body.appendChild(host)
    document.addEventListener('keydown', onKey, true)
    close.focus()
  }

  function galleryWhenMatches(when, item) {
    if (!when || typeof when !== 'object') return true
    for (const [key, expected] of Object.entries(when)) {
      const actual = item[key]
      if (expected && typeof expected === 'object') {
        if ('not' in expected && actual === expected.not) return false
        if ('equals' in expected && actual !== expected.equals) return false
        if ('truthy' in expected && Boolean(actual) !== Boolean(expected.truthy)) return false
      } else if (actual !== expected) return false
    }
    return true
  }

  function interpolateTemplate(template, vars) {
    return String(template ?? '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => (
      vars[key] === undefined || vars[key] === null ? '' : String(vars[key])
    ))
  }

  function galleryVars(item, inputs) {
    const vars = { ...item }
    for (const [key, value] of Object.entries(inputs || {})) vars[key] = value
    vars.seedText = vars.seed ? String(vars.seed) : '随机'
    vars.seedArg = vars.seed ? ' --seed ' + Number(vars.seed) : ''
    return vars
  }

  async function runSkillGalleryAction(node, item, action) {
    const inputs = Array.isArray(action.inputs) ? action.inputs : []
    const execute = async (values) => {
      const cleanup = beginNodeLoading(node, null)
      try {
        await api('/canvas/node/' + encodeURIComponent(node.id) + '/action', {
          method: 'POST',
          body: JSON.stringify({ actionId: action.id, skill: action.run.skill, command: action.run.command || 'reroll', view: item.view, ...(values || {}) }),
        })
        cleanup()
        closeNodeDetail()
        await load()
      } catch (e) {
        cleanup()
        alertBox('抽卡失败：' + (e.message || String(e)))
      }
    }
    if (!inputs.length) { await execute({}); return }
    const dlg = openDialog(action.dialogTitle || action.label || '抽卡')
    const getters = {}
    for (const input of inputs) {
      const lab = document.createElement('label')
      lab.className = 'field-label'
      lab.textContent = input.label || input.key
      const el = document.createElement(input.type === 'textarea' ? 'textarea' : 'input')
      if (input.type === 'textarea') {
        el.className = 'field-textarea'
        el.rows = Number(input.rows) > 0 ? Number(input.rows) : 4
      } else {
        el.type = input.type === 'number' ? 'number' : 'text'
        el.className = 'field-input'
      }
      el.placeholder = input.placeholder || ''
      dlg.body.appendChild(lab); dlg.body.appendChild(el)
      getters[input.key] = () => el.value.trim()
    }
    const submit = () => {
      const values = {}
      for (const [key, get] of Object.entries(getters)) values[key] = get()
      dlg.close()
      execute(values)
    }
    dlg.foot.appendChild(dialogBtn('取消', () => dlg.close()))
    dlg.foot.appendChild(dialogBtn('抽卡', submit, 'btn-accent'))
    const first = dlg.body.querySelector('input'); if (first) first.focus()
  }

  function runGalleryAction(node, item, action) {
    if (action && action.run && action.run.type === 'skill') {
      runSkillGalleryAction(node, item, action)
      return
    }
    if (!action || !action.run || action.run.type !== 'agent' || !action.run.prompt) {
      console.warn('[canvas] 未知的 gallery action：', action)
      return
    }
    const inputs = Array.isArray(action.inputs) ? action.inputs : []
    if (!inputs.length) {
      askAi(interpolateTemplate(action.run.prompt, galleryVars(item, {})))
      return
    }
    const dlg = openDialog(action.dialogTitle || action.label || '操作')
    const tip = document.createElement('p')
    tip.className = 'field-readonly'
    tip.textContent = action.help || ''
    if (action.help) dlg.body.appendChild(tip)
    const getters = {}
    for (const input of inputs) {
      const lab = document.createElement('label')
      lab.className = 'field-label'
      lab.textContent = input.label || input.key
      const el = document.createElement('input')
      el.type = input.type === 'number' ? 'number' : 'text'
      el.className = 'field-input'
      el.placeholder = input.placeholder || ''
      dlg.body.appendChild(lab)
      dlg.body.appendChild(el)
      getters[input.key] = () => el.value.trim()
    }
    const submit = () => {
      const values = {}
      for (const [key, get] of Object.entries(getters)) values[key] = get()
      dlg.close()
      askAi(interpolateTemplate(action.run.prompt, galleryVars(item, values)))
    }
    dlg.foot.appendChild(dialogBtn('取消', () => dlg.close()))
    dlg.foot.appendChild(dialogBtn('交给 AI', submit, 'btn-accent'))
    const first = dlg.body.querySelector('input')
    if (first) first.focus()
  }

  /** 通用画廊：字段值是多条媒体，每条按 field.actions 渲染动作（插件不认具体 skill）。 */
  function appendMediaGallery(node, field, opts) {
    const wrap = document.createElement('div')
    wrap.className = 'media-gallery'
    const cols = Math.max(1, Math.min(6, Number(opts && opts.columns) || 0))
    if (cols) { wrap.classList.add('grid'); wrap.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))' }
    const items = fieldRawValue(node, field.key)
    const actions = Array.isArray(field.actions) ? field.actions : []
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || !item.file) continue
      const box = document.createElement('div')
      box.className = 'media-gallery-item'
      const img = document.createElement('img')
      img.src = mediaUrl(item.file)
      img.alt = (node.title || '') + ' · ' + (item.label || item.view || '')
      img.loading = 'lazy'
      img.title = '点击放大'
      img.tabIndex = 0
      img.style.cursor = 'zoom-in'
      const openBig = () => openImageLightbox(img.src, img.alt)
      img.addEventListener('click', openBig)
      img.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBig() } })
      box.appendChild(img)
      const usable = actions.filter((action) => galleryWhenMatches(action.when, item)
        && ((action.run?.type === 'agent' && action.run.prompt) || (action.run?.type === 'skill' && action.run.skill)))
      if (usable.length) {
        const bar = document.createElement('div')
        bar.className = 'media-gallery-actions'
        for (const action of usable) {
          const btn = document.createElement('button')
          btn.className = 'btn small' + (action.primary ? ' btn-accent' : '')
          btn.type = 'button'
          btn.textContent = action.label || action.id || '操作'
          btn.title = action.title || action.label || ''
          btn.onclick = (e) => { e.stopPropagation(); runGalleryAction(node, item, action) }
          bar.appendChild(btn)
        }
        box.appendChild(bar)
      }
      const cap = document.createElement('div')
      cap.className = 'media-gallery-caption'
      cap.textContent = (item.label || item.view || '') + ' · v' + (item.current ?? '')
      box.appendChild(cap)
      wrap.appendChild(box)
    }
    return wrap
  }

  /** 预览态：字段值只读展示（不创建输入框）。 */
  function appendFormPreviewField(container, field, node) {
    const row = document.createElement('div')
    row.className = 'form-field preview'
    row.dataset.fieldKey = String(field.key || '')
    if (!field.hideLabel) {
      const label = document.createElement('div')
      label.className = 'field-label'
      label.textContent = field.label || field.key || '（未命名字段）'
      row.appendChild(label)
    }
    const type = String(field.type || '')
    const value = fieldRawValue(node, field.key)
    let el
    if (field.type === 'mediaList' && Array.isArray(field.actions) && field.actions.length) {
      el = appendMediaGallery(node, field)
    } else if (['list', 'derived', 'media', 'mediaList', 'refMedia'].includes(type)) {
      el = formReadonlyElement(field, node)
    } else if (type === 'markdown') {
      el = document.createElement('div')
      el.className = 'form-preview-markdown'
      if (value !== undefined && value !== null && String(value).trim()) el.innerHTML = renderTextContent(String(value))
      else el.textContent = '（空）'
    } else if (type === 'json') {
      el = document.createElement('pre')
      el.className = 'form-preview-json'
      el.textContent = value === undefined ? 'null' : JSON.stringify(value, null, 2)
    } else if (type === 'lines') {
      el = document.createElement('div')
      el.className = 'form-preview-text'
      el.textContent = Array.isArray(value) ? value.join('\n') : fieldText(value)
    } else {
      el = document.createElement('div')
      el.className = 'form-preview-text'
      el.textContent = fieldText(value) || '（空）'
    }
    row.appendChild(el)
    container.appendChild(row)
  }

  /** 编辑态：输入控件只改本地 draft；点「保存」才提交。 */
  function appendFormEditField(container, field, node, ctx) {
    const row = document.createElement('div')
    row.className = 'form-field editing'
    row.dataset.fieldKey = String(field.key || '')
    const label = document.createElement('div')
    label.className = 'field-label'
    label.textContent = field.label || field.key || '（未命名字段）'
    if (!field.hideLabel) row.appendChild(label)
    const type = String(field.type || '')
    const editable = field.editable === true && FORM_EDITABLE_TYPES.has(type)
    if (!editable) {
      row.appendChild(field.type === 'mediaList' && Array.isArray(field.actions) && field.actions.length
        ? appendMediaGallery(node, field)
        : formReadonlyElement(field, node))
      const tag = document.createElement('span')
      tag.className = 'field-tag'
      tag.textContent = type === 'derived' ? '只读 · 派生' : '只读'
      label.appendChild(tag)
      container.appendChild(row)
      return
    }
    const initial = Object.prototype.hasOwnProperty.call(ctx.draft, field.key) ? ctx.draft[field.key] : fieldRawValue(node, field.key)
    const set = (v) => { ctx.draft[field.key] = v; ctx.dirty = true }
    const err = document.createElement('div')
    err.className = 'field-error'
    if (ctx.errors[field.key]) err.textContent = ctx.errors[field.key]

    if (type === 'number') {
      const input = document.createElement('input')
      input.type = 'number'
      input.className = 'field-input'
      input.value = initial === undefined || initial === null || initial === '' ? '' : String(initial)
      input.addEventListener('input', () => set(input.value === '' ? null : Number(input.value)))
      row.appendChild(input)
      ctx.readers[field.key] = () => (input.value === '' ? null : Number(input.value))
    } else if (type === 'select') {
      const sel = document.createElement('select')
      sel.className = 'field-input'
      const options = formFieldOptions(field)
      const cur = initial === undefined || initial === null ? '' : String(initial)
      if (!options.some((o) => o.value === cur)) options.unshift({ value: cur, label: cur === '' ? '（未选）' : cur })
      for (const o of options) {
        const opt = document.createElement('option')
        opt.value = o.value
        opt.textContent = o.label
        sel.appendChild(opt)
      }
      sel.value = cur
      sel.addEventListener('change', () => set(sel.value))
      row.appendChild(sel)
      ctx.readers[field.key] = () => sel.value
    } else if (type === 'toggle') {
      const box = document.createElement('label')
      box.className = 'field-toggle'
      const cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.checked = Boolean(initial)
      const txt = document.createElement('span')
      txt.textContent = cb.checked ? '开' : '关'
      cb.addEventListener('change', () => { txt.textContent = cb.checked ? '开' : '关'; set(cb.checked) })
      box.appendChild(cb); box.appendChild(txt); row.appendChild(box)
      ctx.readers[field.key] = () => cb.checked
    } else if (type === 'json') {
      const ta = document.createElement('textarea')
      ta.className = 'field-textarea json'
      ta.rows = Number(field.rows) > 0 ? Number(field.rows) : 10
      ta.value = typeof initial === 'string' ? initial : JSON.stringify(initial === undefined ? null : initial, null, 2)
      ta.addEventListener('input', () => set(ta.value))
      row.appendChild(ta)
      ctx.readers[field.key] = () => {
        try { return JSON.parse(ta.value) } catch (e) { throw new Error('JSON 格式错误：' + (e.message || String(e))) }
      }
    } else {
      const ta = document.createElement('textarea')
      ta.className = 'field-textarea' + (type === 'markdown' ? ' markdown' : '')
      ta.rows = Number(field.rows) > 0 ? Number(field.rows) : 3
      const isLines = type === 'lines'
      ta.value = isLines
        ? (Array.isArray(initial) ? initial : String(initial === undefined || initial === null ? '' : initial).split(/\r?\n/)).join('\n')
        : (initial === undefined || initial === null ? '' : String(initial))
      ta.addEventListener('input', () => set(isLines ? String(ta.value).split(/\r?\n/) : ta.value))
      row.appendChild(ta)
      ctx.readers[field.key] = () => (isLines ? String(ta.value).split(/\r?\n/) : ta.value)
    }
    row.appendChild(err)
    container.appendChild(row)
  }

  function appendFormFields(host, fields, layout, node, renderField) {
    if (layout === 'segment') {
      const grid = document.createElement('div')
      grid.className = 'form-segment'
      const main = document.createElement('div')
      main.className = 'form-main'
      const aside = document.createElement('div')
      aside.className = 'form-aside'
      for (const field of fields) {
        const toAside = ['list', 'derived'].includes(String(field.type || ''))
        renderField(toAside ? aside : main, field, node)
      }
      if (aside.childNodes.length) grid.appendChild(aside)
      if (main.childNodes.length) grid.insertBefore(main, grid.firstChild)
      host.appendChild(grid)
    } else {
      const box = document.createElement('div')
      box.className = 'form-fields'
      for (const field of fields) renderField(box, field, node)
      host.appendChild(box)
    }
  }

  /** 按点号/下标读值：`values.lighting[0].prompt`。 */
  function pathValue(obj, path) {
    if (!path) return obj
    // 先整串命中：skill 的字段 key 常是点号扁平 key（values["persona.personality"]），
    // 不是嵌套对象；不先试整串会把这类 section 静默跳过。
    if (obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, path)) return obj[path]
    let cur = obj
    for (const raw of String(path).split('.').filter(Boolean)) {
      if (cur == null) return undefined
      const m = /^(.*)\[(\d+)\]$/.exec(raw)
      if (m) {
        cur = cur[m[1]]
        if (cur == null) return undefined
        cur = cur[Number(m[2])]
      } else cur = cur[raw]
    }
    return cur
  }

  /** section.source 支持 values.xxx / data.xxx / 裸 values 路径。 */
  function dvSource(node, source) {
    const s = String(source || '')
    if (s.startsWith('values.')) return pathValue(node.params?.values, s.slice(7))
    if (s.startsWith('data.')) return pathValue(node.params?.data, s.slice(5))
    if (s.startsWith('derived.')) return pathValue(node.params?.derived, s.slice(8))
    return pathValue(node.params?.values, s)
  }

  /** 媒体字段 → 可显示的 URL（refMedia 跟随产物节点，旧路径直接当文件）。 */
  function dvMediaSrc(node, field) {
    const raw = fieldRawValue(node, field.key)
    if (raw === undefined || raw === null || raw === '') return ''
    if (String(field.type) === 'refMedia') {
      const resolved = resolveRefMedia(raw, node)
      if (resolved.file) return mediaUrl(resolved.file)
      return /\.(png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|m4a)$/i.test(String(raw)) ? mediaUrl(raw) : ''
    }
    return mediaUrl(String(raw))
  }

  function appendDvBanner(host, section) {
    const box = document.createElement('div')
    box.className = 'dv-banner ' + (section.tone === 'stale' ? 'stale' : (section.tone === 'ok' ? 'ok' : 'warn'))
    if (section.code) {
      const code = document.createElement('div')
      code.className = 'dv-banner-code'
      code.textContent = String(section.code)
      box.appendChild(code)
    }
    const text = document.createElement('div')
    text.textContent = String(section.text || '')
    box.appendChild(text)
    host.appendChild(box)
  }

  function appendDvMedia(host, node, section, byKey) {
    const field = byKey.get(String(section.field || '')) || { key: section.field, type: 'refMedia', label: section.caption || '' }
    const src = dvMediaSrc(node, field)
    const fig = document.createElement('figure')
    fig.className = 'dv-media' + (section.size === 'lg' ? ' lg' : '')
    if (src) {
      const img = document.createElement('img')
      img.src = src
      img.alt = field.label || node.title || ''
      img.loading = 'lazy'
      img.onclick = () => openImageLightbox(src, img.alt)
      fig.appendChild(img)
    } else {
      const ph = document.createElement('div')
      ph.className = 'dv-media-ph'
      ph.textContent = '（还没有产物图）'
      fig.appendChild(ph)
    }
    const cap = document.createElement('figcaption')
    cap.textContent = section.caption || field.label || ''
    fig.appendChild(cap)
    host.appendChild(fig)
  }

  function dvTableRows(node, section) {
    let val = dvSource(node, section.source)
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      val = Object.entries(val).map(([k, v]) => ({ key: k, value: v }))
    }
    const rows = Array.isArray(val) ? val : []
    const max = Number(section.maxRows) > 0 ? Number(section.maxRows) : 50
    return { rows: rows.slice(0, max), total: rows.length }
  }

  function appendDvTable(host, node, section) {
    const { rows, total } = dvTableRows(node, section)
    const box = document.createElement('section')
    box.className = 'dv-sec dv-table-sec'
    if (section.title) {
      const h = document.createElement('div')
      h.className = 'dv-sec-title'
      h.textContent = section.title
      box.appendChild(h)
    }
    if (!rows.length) {
      const empty = document.createElement('div')
      empty.className = 'dv-empty'
      empty.textContent = '（空）'
      box.appendChild(empty)
    } else {
      const cols = Array.isArray(section.columns) && section.columns.length
        ? section.columns.map((c) => (typeof c === 'string' ? { key: c, label: c } : { key: c.key, label: c.label || c.key, path: c.path }))
        : (rows[0] && typeof rows[0] === 'object' && !Array.isArray(rows[0])
          ? Object.keys(rows[0]).slice(0, 6).map((k) => ({ key: k, label: k }))
          : [{ key: '#value', label: section.label || '值' }])
      const table = document.createElement('table')
      table.className = 'dv-table'
      const thead = document.createElement('thead')
      const tr = document.createElement('tr')
      for (const c of cols) { const th = document.createElement('th'); th.textContent = c.label; tr.appendChild(th) }
      thead.appendChild(tr); table.appendChild(thead)
      const tbody = document.createElement('tbody')
      for (const row of rows) {
        const r = document.createElement('tr')
        for (const c of cols) {
          const td = document.createElement('td')
          let v
          if (row && typeof row === 'object' && !Array.isArray(row)) v = c.path ? pathValue(row, c.path) : (c.key === '#value' ? row.value : row[c.key])
          else v = row
          td.textContent = v === undefined || v === null ? '—' : (typeof v === 'object' ? JSON.stringify(v) : String(v))
          r.appendChild(td)
        }
        tbody.appendChild(r)
      }
      table.appendChild(tbody)
      box.appendChild(table)
      if (total > rows.length) {
        const more = document.createElement('div')
        more.className = 'dv-empty'
        more.textContent = `还有 ${total - rows.length} 行未显示`
        box.appendChild(more)
      }
    }
    host.appendChild(box)
  }

  function appendDvChips(host, node, section) {
    const val = dvSource(node, section.source)
    const items = Array.isArray(val)
      ? val
      : (typeof val === 'string' && val.trim() ? val.split(/[,/;、]/).map((x) => x.trim()).filter(Boolean) : [])
    if (!items.length) return
    const box = document.createElement('section')
    box.className = 'dv-sec'
    if (section.title) {
      const h = document.createElement('div')
      h.className = 'dv-sec-title'
      h.textContent = section.title
      box.appendChild(h)
    }
    const wrap = document.createElement('div')
    wrap.className = 'dv-chips'
    for (const it of items) {
      const t = document.createElement('span')
      t.className = 'dv-chip'
      const labelText = it && typeof it === 'object' ? String(it[section.labelKey || 'label'] ?? it[section.valueKey || 'value'] ?? '') : String(it)
      if (section.highlightScenes && /^S\d+/.test(labelText)) t.classList.add('on')
      if (it && typeof it === 'object') {
        const label = it[section.labelKey || 'label'] ?? it[section.valueKey || 'value'] ?? JSON.stringify(it)
        t.textContent = String(label)
      } else t.textContent = String(it)
      wrap.appendChild(t)
    }
    box.appendChild(wrap)
    host.appendChild(box)
  }

  function appendDvText(host, node, section) {
    const val = dvSource(node, section.source)
    if (val === undefined || val === null || String(val).trim() === '') return
    const box = document.createElement('section')
    box.className = 'dv-sec'
    if (section.title) {
      const h = document.createElement('div')
      h.className = 'dv-sec-title'
      h.textContent = section.title
      box.appendChild(h)
    }
    const pre = document.createElement('div')
    pre.className = 'dv-doc-text'
    pre.textContent = String(val)
    box.appendChild(pre)
    host.appendChild(box)
  }

  function appendDvSwatches(host, node, section) {
    const val = dvSource(node, section.source)
    const items = Array.isArray(val) ? val : []
    if (!items.length) return
    const box = document.createElement('section')
    box.className = 'dv-sec'
    if (section.title) {
      const h = document.createElement('div')
      h.className = 'dv-sec-title'
      h.textContent = section.title
      box.appendChild(h)
    }
    const wrap = document.createElement('div')
    wrap.className = 'dv-swatches'
    for (const it of items) {
      const color = typeof it === 'string' ? it : (it?.hex || it?.color || '')
      if (!color) continue
      const sw = document.createElement('i')
      sw.style.background = color
      sw.title = color
      wrap.appendChild(sw)
    }
    box.appendChild(wrap)
    host.appendChild(box)
  }

  function appendDvKv(host, node, section) {
    const rows = Array.isArray(section.rows) ? section.rows : []
    const base = section.source ? dvSource(node, section.source) : (node.params?.values || {})
    const data = rows.map((r) => {
      if (r.key === '__downstream') {
        const g = graphByNode.get(node.id) || {}
        return { label: r.label, value: `${(g.downstream || []).length} 个节点` }
      }
      if (r.key === '__version') {
        const g = graphByNode.get(node.id) || {}
        const v = node.params?.values?.version ?? 1
        return { label: r.label, value: `v${v} · 用于 ${(g.downstream || []).length} 个下游`, mono: true }
      }
      return { label: r.label || r.key, value: r.path ? pathValue(base, r.path) : (base && typeof base === 'object' ? base[r.key] : undefined) }
    })
    if (!data.length) return
    const box = document.createElement('section')
    box.className = 'dv-sec dv-kv-sec'
    if (section.title) {
      const h = document.createElement('div')
      h.className = 'dv-sec-title'
      h.textContent = section.title
      box.appendChild(h)
    }
    if (section.swatches) {
      const sw = dvSource(node, section.swatches)
      const items = Array.isArray(sw) ? sw : []
      if (items.length) {
        const wrap = document.createElement('div')
        wrap.className = 'dv-swatches'
        for (const it of items) {
          const color = typeof it === 'string' ? it : (it?.hex || it?.color || '')
          if (!color) continue
          const el = document.createElement('i')
          el.style.background = color
          el.title = color
          wrap.appendChild(el)
        }
        box.appendChild(wrap)
      }
    }
    const dl = document.createElement('dl')
    dl.className = 'dv-kv'
    for (const r of data) {
      const dt = document.createElement('dt'); dt.textContent = r.label
      const dd = document.createElement('dd')
      if (r.mono) dd.className = 'dv-kv-mono'
      dd.textContent = r.value === undefined || r.value === null || r.value === '' ? '—' : (typeof r.value === 'object' ? JSON.stringify(r.value) : String(r.value))
      dl.append(dt, dd)
    }
    box.appendChild(dl)
    host.appendChild(box)
  }

  /** 动作白名单：模板只写 id/参数，执行统一在这里（不直接 fetch）。 */
  async function runViewAction(node, action) {
    const id = String(action?.id || action || '')
    const spec = typeof action === 'object' ? action : { id }
    try {
      if (id === 'generate') {
        const cleanup = beginNodeLoading(node, null)
        await api('/canvas/node/' + encodeURIComponent(node.id) + '/generate', { method: 'POST', body: JSON.stringify({}) })
        cleanup(); closeNodeDetail(); await load()
      } else if (id === 'exportReport') {
        await api('/canvas/node/' + encodeURIComponent(node.id) + '/export-report', { method: 'POST' })
        closeNodeDetail(); await load()
      } else if (id === 'openNode' && spec.target) {
        const target = (currentProject?.nodes || []).find((n) => n.id === String(spec.target)) || (currentProject?.nodes || []).find((n) => n.title === String(spec.target))
        if (!target) { alertBox('找不到节点：' + spec.target); return }
        locateNode(target.id); openNodeDetail(target)
      } else if (id === 'characterRefsAction') {
        await api('/canvas/node/' + encodeURIComponent(node.id) + '/action', {
          method: 'POST',
          body: JSON.stringify({ actionId: spec.actionId || id, skill: spec.skill || 'character-refs', command: spec.command || 'reroll', view: spec.view || 'front-full' }),
        })
        closeNodeDetail(); await load()
      } else {
        alertBox('这个动作还没有实现：' + id)
      }
    } catch (e) {
      alertBox('操作失败：' + (e.message || String(e)))
    }
  }

  function appendDvActions(host, node, section) {
    const actions = Array.isArray(section.actions) ? section.actions : []
    if (!actions.length) return
    const box = document.createElement('div')
    box.className = 'dv-actions'
    for (const a of actions) {
      const spec = typeof a === 'object' ? a : { id: a }
      const btn = document.createElement('button')
      btn.className = 'btn' + (spec.primary ? ' btn-accent' : '')
      btn.type = 'button'
      btn.textContent = spec.label || spec.id || '操作'
      btn.onclick = () => runViewAction(node, spec)
      box.appendChild(btn)
    }
    host.appendChild(box)
  }

  function downloadGalleryAll(node) {
    const field = (node.params?.fields || []).find((f) => f.key === 'views')
    const views = Array.isArray(fieldRawValue(node, field?.key || 'views')) ? fieldRawValue(node, 'views') : []
    for (const v of views) {
      if (!v?.file) continue
      const a = document.createElement('a')
      a.href = mediaUrl(v.file)
      a.download = ''
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      a.remove()
    }
  }

  async function selectGalleryVersion(node, view, version) {
    try {
      await api('/canvas/node/' + encodeURIComponent(node.id) + '/action', {
        method: 'POST',
        body: JSON.stringify({ actionId: 'select-version', skill: 'character-refs', command: 'select', view, version }),
      })
      await load()
      if (!refreshOpenGallery(node.id)) {
        closeNodeDetail(); await load()
      }
    } catch (e) { alertBox('切换版本失败：' + (e.message || String(e))) }
  }

  /** 切版本后不关抽屉：只替换当前详情里的图集视图，并保持滚动位置。 */
  function refreshOpenGallery(nodeId) {
    const dlg = document.querySelector('.detail-dialog')
    if (!dlg) return false
    const old = dlg.querySelector('.dv-gallery')
    const fresh = (currentProject?.nodes || []).find((n) => n.id === nodeId)
    if (!old || !fresh) return false
    const field = (fresh.params?.fields || []).find((f) => f.key === 'views')
    if (!field) return false
    const holder = document.createElement('div')
    appendGalleryView(holder, fresh, field, { field: 'views' })
    const next = holder.firstElementChild
    if (!next) return false
    const scroll = dlg.querySelector('.detail-scroll')
    const top = scroll ? scroll.scrollTop : 0
    old.replaceWith(next)
    if (scroll) scroll.scrollTop = top
    return true
  }

  /** 参考图集：大图 + 视图条 + 版本条 + 当前视图的动作。 */
  function appendGalleryView(host, node, field, section) {
    const items = Array.isArray(fieldRawValue(node, field.key)) ? fieldRawValue(node, field.key) : []
    if (!items.length) { host.appendChild(appendMediaGallery(node, field, section)); return }
    let cur = 0
    const box = document.createElement('div')
    box.className = 'dv-gallery'
    const repaint = () => {
      box.innerHTML = ''
      const v0 = items[cur] || items[0]
      if (v0 && v0.confirmed === false) {
        const banner = document.createElement('div')
        banner.className = 'dv-banner stale'
        const code = document.createElement('div')
        code.className = 'dv-banner-code'
        code.textContent = 'ANCHOR-UNCONFIRMED'
        banner.append(code, document.createTextNode('锚点尚未确认：下游用这张图做参考前，应当先确认版本。'))
        box.appendChild(banner)
      }
      const big = document.createElement('figure')
      big.className = 'dv-gallery-big'
      if (v0?.file) {
        const img = document.createElement('img')
        img.src = mediaUrl(v0.file)
        img.alt = v0.label || v0.view || node.title || ''
        img.loading = 'lazy'
        img.onclick = () => openImageLightbox(img.src, img.alt)
        big.appendChild(img)
      }
      box.appendChild(big)

      const chips = document.createElement('div')
      chips.className = 'dv-chips'
      for (const t of [v0?.label, v0?.view, `v${v0?.current ?? 1}`, v0?.confirmed ? '已确认' : '待确认']) {
        if (!t) continue
        const sp = document.createElement('span'); sp.className = 'dv-chip'; sp.textContent = t; chips.appendChild(sp)
      }
      box.appendChild(chips)

      const strip = document.createElement('div')
      strip.className = 'dv-gallery-strip'
      items.forEach((v, i) => {
        const b = document.createElement('button')
        b.className = 'dv-gallery-thumb' + (i === cur ? ' on' : '')
        b.type = 'button'
        b.title = v.label || v.view || ''
        if (v.file) { const im = document.createElement('img'); im.src = mediaUrl(v.file); im.loading = 'lazy'; b.appendChild(im) }
        const sp = document.createElement('span'); sp.textContent = v.label || v.view || ''; b.appendChild(sp)
        b.onclick = () => { cur = i; repaint() }
        strip.appendChild(b)
      })
      box.appendChild(strip)

      const actions = (Array.isArray(field.actions) ? field.actions : []).filter((a) => galleryWhenMatches(a.when, v0)
        && ((a.run?.type === 'agent' && a.run.prompt) || (a.run?.type === 'skill' && a.run.skill)))
      const isConfirm = (a) => String(a.id || '') === 'confirm-anchor'
      const isReroll = (a) => /^reroll/.test(String(a.id || ''))
      const confirmAction = actions.find(isConfirm)
      const rerollAction = actions.find(isReroll)
      const editAction = actions.find((a) => String(a.id || '') === 'edit-image')

      const verbar = document.createElement('div')
      verbar.className = 'dv-gallery-vers'
      const versions = Array.isArray(v0?.versions) ? v0.versions : []
      for (const ver of versions.slice(-12)) {
        const pill = document.createElement('button')
        pill.className = 'dv-gallery-ver' + (Number(ver) === Number(v0?.current) ? ' on' : '')
        pill.type = 'button'; pill.textContent = 'v' + ver
        pill.title = `切换到版本 v${ver}`
        pill.onclick = () => selectGalleryVersion(node, v0?.view || '', Number(ver))
        verbar.appendChild(pill)
      }
      box.appendChild(verbar)

      // 正文主操作：确定 / 重出 / 编辑 并列；footer 不再放按钮。
      const mainActions = document.createElement('div')
      mainActions.className = 'dv-actions dv-gallery-main-actions'
      if (confirmAction) {
        const b = document.createElement('button')
        b.className = 'btn btn-accent'; b.type = 'button'; b.textContent = '确定锚点'
        b.onclick = () => runGalleryAction(node, v0, confirmAction)
        mainActions.appendChild(b)
      } else if (v0?.confirmed && String(v0?.view || '') === 'front-full') {
        const b = document.createElement('button')
        b.className = 'btn'; b.type = 'button'; b.textContent = '已确定锚点'; b.disabled = true
        mainActions.appendChild(b)
      }
      if (rerollAction) {
        const b = document.createElement('button')
        b.className = 'btn'; b.type = 'button'; b.textContent = '抽卡'
        b.onclick = () => runGalleryAction(node, v0, rerollAction)
        mainActions.appendChild(b)
      }
      if (editAction) {
        const b = document.createElement('button')
        b.className = 'btn'; b.type = 'button'; b.textContent = '修改'
        b.title = '对这一视图提修改意见，交给 AI 改写提示词后出图'
        b.onclick = () => runGalleryAction(node, v0, editAction)
        mainActions.appendChild(b)
      }
      if (mainActions.childNodes.length) box.appendChild(mainActions)
    }
    repaint()
    host.appendChild(box)
  }

  /** 递归渲染 template sections；返回成功渲染的 section 数。 */
  function renderDvSections(host, sections, node, byKey, renderField) {
    let rendered = 0
    for (const section of sections) {
      if (!section || typeof section !== 'object') continue
      if (section.type === 'fields') {
        if (section.title && !section.collapsed) {
          const h = document.createElement('div')
          h.className = 'dv-sec-title'
          h.textContent = section.title
          if (section.hint) {
            const em = document.createElement('em')
            em.className = 'dv-sec-hint'
            em.textContent = section.hint
            h.appendChild(em)
          }
          host.appendChild(h)
        }
        const box = document.createElement('div')
        box.className = 'form-fields' + (section.columns === 2 ? ' dv-fields-2' : '') + (section.mono ? ' dv-mono' : '')
        const keys = Array.isArray(section.fields) ? section.fields : []
        for (const key of keys) {
          const field = byKey.get(String(key))
          if (!field) continue
          const override = section.labels && section.labels[String(key)]
          // section 有标题时隐藏字段自带标签（避免「画面介质 render」+「渲染与材质」双重标题）；
          // 但显式声明的 labels（负面词的「缺陷词/场景词」）必须保留，否则会丢原型信息。
          const hideLabel = Boolean(section.title) && !override
          renderField(box, { ...field, ...(override ? { label: override } : {}), hideLabel })
          rendered += 1
        }
        if (box.childNodes.length) {
          if (section.collapsed) {
            const det = document.createElement('details')
            det.className = 'dv-collapse'
            const sm = document.createElement('summary'); sm.textContent = section.title || '更多字段'
            det.appendChild(sm); det.appendChild(box)
            host.appendChild(det)
          } else host.appendChild(box)
        }
      } else if (section.type === 'media') {
        appendDvMedia(host, node, section, byKey); rendered += 1
      } else if (section.type === 'split') {
        const wrap = document.createElement('div')
        wrap.className = 'dv-split'
        const left = document.createElement('div'); left.className = 'dv-split-col'
        const right = document.createElement('div'); right.className = 'dv-split-col'
        const n1 = renderDvSections(left, Array.isArray(section.left) ? section.left : [], node, byKey, renderField)
        const n2 = renderDvSections(right, Array.isArray(section.right) ? section.right : [], node, byKey, renderField)
        if (n1) wrap.appendChild(left)
        if (n2) wrap.appendChild(right)
        if (n1 || n2) { host.appendChild(wrap); rendered += n1 + n2 }
      } else if (section.type === 'details') {
        const d = document.createElement('details')
        d.className = 'dv-details'
        const summary = document.createElement('summary')
        summary.textContent = section.title || '详情'
        d.appendChild(summary)
        const inner = document.createElement('div')
        inner.className = 'dv-details-body'
        const n = renderDvSections(inner, Array.isArray(section.sections) ? section.sections : [], node, byKey, renderField)
        if (n) { d.appendChild(inner); host.appendChild(d); rendered += n }
      } else if (section.type === 'table') {
        appendDvTable(host, node, section); rendered += 1
      } else if (section.type === 'chips') {
        appendDvChips(host, node, section); rendered += 1
      } else if (section.type === 'kv') {
        appendDvKv(host, node, section); rendered += 1
      } else if (section.type === 'swatches') {
        appendDvSwatches(host, node, section); rendered += 1
      } else if (section.type === 'text') {
        appendDvText(host, node, section); rendered += 1
      } else if (section.type === 'banner') {
        appendDvBanner(host, section); rendered += 1
      } else if (section.type === 'actions') {
        appendDvActions(host, node, section); rendered += 1
      } else if (section.type === 'gallery') {
        const field = byKey.get(String(section.field || ''))
        if (!field) continue
        if (section.big === false || !Array.isArray(fieldRawValue(node, field.key))) {
          host.appendChild(appendMediaGallery(node, field, { columns: section.columns }))
        } else {
          appendGalleryView(host, node, field, section)
        }
        rendered += 1
      } else {
        console.warn('[canvas] 未知 template section：', section.type)
      }
    }
    return rendered
  }

  /** 按 skill 的 template.sections 渲染；插件只认 fields / gallery 两种原语。 */
  function appendFormTemplate(host, fields, template, layout, node, renderField) {
    const sections = template && Array.isArray(template.sections) ? template.sections : []
    if (!sections.length) {
      // 没有 skill 模板时：media/mediaList 默认置顶，其余保持字段顺序
      const ordered = [
        ...fields.filter((f) => ['media', 'mediaList'].includes(String(f.type))),
        ...fields.filter((f) => !['media', 'mediaList'].includes(String(f.type))),
      ]
      appendFormFields(host, ordered, layout, node, renderField)
      return
    }
    const byKey = new Map(fields.map((f) => [String(f.key), f]))
    const rendered = renderDvSections(host, sections, node, byKey, renderField)
    if (!rendered) appendFormFields(host, fields, layout, node, renderField)
  }


  /**
   * 记录卡：默认预览态；点「编辑」才进入表单，点「保存」批量提交并回预览。
   * form 只是编辑态（params.editor），不是节点类型。
   */
  const themeManifestCache = new Map()
  async function loadThemeManifest(themeId) {
    if (themeManifestCache.has(themeId)) return themeManifestCache.get(themeId)
    const r = await api('/canvas/theme?id=' + encodeURIComponent(themeId))
    const t = r && r.theme ? r.theme : null
    if (!t) throw new Error('theme manifest empty: ' + themeId)
    themeManifestCache.set(themeId, t)
    return t
  }

  function themeAssetUrl(themeId, file, version) {
    const skill = String(themeId || '').split('/')[0]
    const base = ROUTE_ROOT + '/skill-theme/' + encodeURIComponent(skill) + '/' + String(file || '').split('/').map(encodeURIComponent).join('/')
    return version ? base + '?v=' + encodeURIComponent(String(version)) : base
  }

  function ensureThemeCss(themeId, theme) {
    if (!theme?.css) return
    const id = 'dsh-theme-' + themeId.replace(/[^a-z0-9-]/gi, '-')
    if (document.getElementById(id)) return
    const link = document.createElement('link')
    link.id = id
    link.rel = 'stylesheet'
    link.href = themeAssetUrl(themeId, theme.css, theme.version)
    document.head.appendChild(link)
  }

  async function mountThemeView(host, node, editing) {
    const themeId = String(node.params?.view?.theme || '')
    if (!themeId) return false
    host.innerHTML = ''
    const theme = await loadThemeManifest(themeId)
    ensureThemeCss(themeId, theme)
    const mod = await import(themeAssetUrl(themeId, theme.client || theme.entry, theme.version))
    const mount = mod.default || mod.mount
    if (typeof mount !== 'function') throw new Error('theme module 没有 mount: ' + themeId)
    const ctx = {
      node,
      editing: Boolean(editing),
      role: node.role || node.params?.role || '',
      data: node.params?.data || {},
      fields: node.params?.fields || [],
      mediaUrl,
      openImage: openImageLightbox,
      generateCut: async (prompt, targetPath, refs) => api('/canvas/node/' + encodeURIComponent(node.id) + '/cut-image', { method: 'POST', body: JSON.stringify({ prompt, targetPath, refs: refs || [] }) }),
      project: currentProject,
      askAi,
      openNode: (id) => {
        const target = (currentProject?.nodes || []).find((n) => n.id === id || n.title === id)
        if (!target) return
        closeNodeDetail(); locateNode(target.id)
        setTimeout(() => openNodeDetail(target), 0)
      },
      patchData: async (data) => {
        await api('/canvas/node', { method: 'POST', body: JSON.stringify({ id: node.id, params: { ...node.params, data } }) })
      },
      // 主题只通过字段级入口写回（走 commit/锁/冲突检测），不直接碰 project.json。
      saveFields: async (changes) => api('/canvas/node/' + encodeURIComponent(node.id) + '/fields', {
        method: 'POST', body: JSON.stringify({ changes }),
      }),
      reload: load,
      // 主题自管编辑器（script/staging）把自建的模式栏交给详情 footer，保持与其他节点一致。
      syncActions: () => {
        const card = host.closest?.('.node')
        if (card) syncDetailActions(card)
      },
    }
    await mount(host, ctx)
    return true
  }

  async function appendThemeCard(body, node) {
    // editor:'self' 的主题自己管理编辑/保存（如剧本逐行编辑器），外层不再加模式栏。
    const themeId = String(node.params?.view?.theme || '')
    let theme = null
    try { theme = themeId ? await loadThemeManifest(themeId) : null } catch { theme = null }
    if (theme?.editor === 'self') {
      const themeHost = document.createElement('div')
      themeHost.className = 'theme-view'
      body.appendChild(themeHost)
      try { await mountThemeView(themeHost, node, true) }
      catch (err) {
        console.warn('[canvas] theme 加载失败，回退默认 entity 模板：', err)
        themeHost.remove(); appendFormCard(body, node)
      }
      return
    }
    let editing = false
    const modeBar = document.createElement('div')
    modeBar.className = 'form-mode-actions'
    const host = document.createElement('div')
    host.className = 'theme-view'
    body.appendChild(modeBar)
    body.appendChild(host)
    const paintMode = () => {
      modeBar.innerHTML = ''
      if (!editing) {
        const edit = document.createElement('button')
        edit.className = 'btn btn-accent'
        edit.type = 'button'
        edit.textContent = '编辑'
        edit.onclick = async () => { editing = true; paintMode(); await remount() }
        modeBar.appendChild(edit)
      } else {
        const save = document.createElement('button')
        save.className = 'btn btn-accent'
        save.type = 'button'
        save.textContent = '保存'
        save.onclick = async () => { editing = false; paintMode(); await remount() }
        const cancel = document.createElement('button')
        cancel.className = 'btn'
        cancel.type = 'button'
        cancel.textContent = '取消'
        cancel.onclick = async () => { editing = false; paintMode(); await remount() }
        modeBar.appendChild(save); modeBar.appendChild(cancel)
      }
      const card = body.closest('.node')
      if (card) syncDetailActions(card)
    }
    const remount = async () => {
      try { await mountThemeView(host, node, editing) }
      catch (err) {
        console.warn('[canvas] theme 加载失败，回退默认 entity 模板：', err)
        host.remove(); modeBar.remove(); appendFormCard(body, node)
      }
    }
    paintMode()
    remount()
  }

  function appendFormCard(body, node) {
    const card = document.createElement('div')
    const layout = String(node.params && node.params.layout ? node.params.layout : 'default')
    card.className = 'form-card layout-' + layout
    const head = document.createElement('div')
    head.className = 'form-card-head'
    const badge = document.createElement('span')
    badge.className = 'sync-badge'
    const repaint = () => {
      const dirty = Array.isArray(node.params && node.params.dirty) ? node.params.dirty : []
      const source = node.params && node.params.source && typeof node.params.source === 'object' ? node.params.source : null
      if (dirty.length) {
        badge.textContent = '未同步 ' + dirty.length
        badge.title = '这些字段改在画布上、还没回写 JSON：' + dirty.join('、')
        badge.classList.add('dirty'); badge.hidden = false
      } else if (source && source.dataset) {
        badge.textContent = '已同步'
        badge.title = '已同步 ' + source.dataset
        badge.title = source.path ? source.dataset + ' › ' + source.path : String(source.dataset)
        badge.classList.remove('dirty'); badge.hidden = false
      } else {
        badge.textContent = ''; badge.title = ''; badge.classList.remove('dirty'); badge.hidden = true
      }
      head.hidden = badge.hidden
    }
    repaint()
    head.appendChild(badge)
    card.appendChild(head)

    const fields = Array.isArray(node.params && node.params.fields) ? node.params.fields : []
    if (!fields.length) {
      const empty = document.createElement('div')
      empty.className = 'field-readonly'
      empty.textContent = '（这张记录卡还没有声明字段）'
      card.appendChild(empty); body.appendChild(card); return
    }
    // 参考图集这类只读 record：全是 mediaList/list/derived，没有可编辑字段，不挂编辑模式栏
    const hasEditable = fields.some((f) => f.editable === true && FORM_EDITABLE_TYPES.has(String(f.type || '')))

    const modeBar = document.createElement('div')
    modeBar.className = 'form-mode-actions'
    const host = document.createElement('div')
    if (hasEditable) card.appendChild(modeBar)
    card.appendChild(host)
    const state = { editing: false, draft: {}, readers: {}, errors: {}, dirty: false }
    const ctx = {
      get draft() { return state.draft }, set draft(v) { state.draft = v },
      get readers() { return state.readers }, get errors() { return state.errors }, set errors(v) { state.errors = v },
      get dirty() { return state.dirty }, set dirty(v) { state.dirty = v },
    }

    const render = () => {
      modeBar.innerHTML = ''
      host.innerHTML = ''
      if (!hasEditable) {
        appendFormTemplate(host, fields, nodeTemplateOf(node), layout, node, (box, f) => appendFormPreviewField(box, f, node))
        repaint()
        syncDetailActions(card)
        return
      }
      if (state.editing) {
        const save = document.createElement('button')
        save.className = 'btn btn-accent'; save.type = 'button'; save.textContent = '保存'
        save.onclick = () => saveEdits(false)
        const cancel = document.createElement('button')
        cancel.className = 'btn'; cancel.type = 'button'; cancel.textContent = '取消'
        cancel.onclick = () => { state.editing = false; render() }
        if (state.errors.__save) {
          const msg = document.createElement('span')
          msg.className = 'form-save-error'
          msg.textContent = state.errors.__save
          modeBar.appendChild(msg)
        }
        modeBar.appendChild(save); modeBar.appendChild(cancel)
        appendFormTemplate(host, fields, nodeTemplateOf(node), layout, node, (box, f) => appendFormEditField(box, f, node, ctx))
      } else {
        const edit = document.createElement('button')
        edit.className = 'btn btn-accent'; edit.type = 'button'; edit.textContent = '编辑'
        edit.onclick = () => {
          state.editing = true
          state.draft = cloneValue(node.params?.values || {})
          state.readers = {}; state.errors = {}; state.dirty = false
          render()
        }
        modeBar.appendChild(edit)
        appendFormTemplate(host, fields, nodeTemplateOf(node), layout, node, (box, f) => appendFormPreviewField(box, f, node))
      }
      repaint()
      syncDetailActions(card)
    }

    async function saveEdits(force) {
      const changes = {}
      const errors = {}
      for (const f of fields) {
        if (f.editable !== true) continue
        const reader = state.readers[f.key]
        if (!reader) continue
        let value
        try { value = reader() } catch (e) { errors[f.key] = e.message || String(e); continue }
        if (!sameValue(value, node.params?.values?.[f.key])) changes[f.key] = value
      }
      if (Object.keys(errors).length) {
        state.errors = errors
        render()
        return
      }
      if (!Object.keys(changes).length) { state.editing = false; render(); return }
      try {
        const r = await saveFormChanges(node, changes, force)
        applySavedNode(node, r)
        state.editing = false
        state.draft = cloneValue(node.params?.values || {})
        render()
      } catch (e) {
        if (e && e.code === 'conflict' && e.payload && e.payload.conflict) {
          const c = e.payload.conflict
          const f = fields.find((x) => x.key === c.field) || { key: c.field, label: c.field }
          const choice = await openFieldConflict(f, c)
          // 只对**用户明确选择的那一个字段**强制写：旧实现 `saveEdits(true)` 会把整批
          // changes 一起 force，等于替用户确认了其它还没看到的冲突字段。
          if (choice === 'canvas') {
            try {
              applySavedNode(node, await saveFormField(node, f, changes[c.field], true))
            } catch (err) {
              state.errors = { __save: err?.message || String(err) }
              render()
              return
            }
            await saveEdits(false)
            return
          }
          if (choice === 'json') {
            // 采用 JSON 侧：把 JSON 的现值 force 写回一次（内容不变），
            // 服务端据此刷新 baseHash / 清 dirty；否则下次提交仍会按旧 base 判冲突。
            try {
              applySavedNode(node, await saveFormField(node, f, c.json, true))
            } catch (err) {
              state.errors = { __save: err?.message || String(err) }
              render()
              return
            }
            state.draft[c.field] = c.json
            state.errors = {}
            await saveEdits(false)
            return
          }
          return
        }
        state.errors = { __save: e.message || String(e) }
        render()
      }
    }

    render()
    body.appendChild(card)
  }

  /** 文本/表格节点：预览 → 编辑 → 保存（与 record 的模式栏一致）。 */
  /**
   * 报告块渲染器（P2）：画布侧消费 report.blocks，与 lib/report-render.js 的导出渲染器
   * 吃同一份数据。未知类型降级成段落，不中断整张报告。
   */
  const REPORT_BLOCK_TYPES = new Set(['metrics', 'table', 'timeline', 'matrix', 'gallery', 'gates', 'doc'])

  /** 报告数据的客户端归一：坏块降级成 doc，未知类型把原始数据打出来（与 lib/report-render 对齐）。 */
  function normalizeClientReport(report) {
    const blocks = Array.isArray(report?.blocks) ? report.blocks : []
    return {
      title: String(report?.title || '报告'),
      blocks: blocks.map((b, i) => {
        if (!b || typeof b !== 'object' || Array.isArray(b)) {
          return { type: 'doc', title: `区块 ${i + 1}（数据损坏）`, paragraphs: [JSON.stringify(b)] }
        }
        const t = String(b.type || '')
        if (!REPORT_BLOCK_TYPES.has(t)) {
          return { type: 'doc', title: b.title || `区块 ${i + 1}（未知类型 ${t || '?'}）`, paragraphs: [JSON.stringify(b.data ?? b, null, 2)], downgradedFrom: t }
        }
        return b
      }),
    }
  }

  /** 节点上的报告数据：兼容 page.report / report.report / report.blocks 三种存量形状。 */
  function reportOfNode(node) {
    const a = node.params?.page?.report
    const b = node.params?.report?.report
    if (Array.isArray(a?.blocks)) return a
    if (Array.isArray(b?.blocks)) return b
    if (Array.isArray(node.params?.report?.blocks)) return node.params.report
    return null
  }

  function renderReportBlock(block) {
    const wrap = document.createElement('section')
    wrap.className = 'report-block'
    const type = String(block?.type || 'doc')
    if (block?.title) {
      const h = document.createElement('h3')
      h.className = 'report-block-title'
      h.textContent = block.title
      wrap.appendChild(h)
    }
    if (type === 'metrics') {
      const grid = document.createElement('div')
      grid.className = 'report-metrics'
      for (const it of (Array.isArray(block.items) ? block.items : [])) {
        const c = document.createElement('div')
        c.className = 'report-metric' + (it.accent ? ' accent' : '')
        const l = document.createElement('div'); l.className = 'l'; l.textContent = it.label || ''
        const v = document.createElement('div'); v.className = 'v'; v.textContent = String(it.value ?? '') + (it.unit ? ` ${it.unit}` : '')
        const d = document.createElement('div'); d.className = 'd'; d.textContent = it.note || ''
        c.append(l, v, d)
        grid.appendChild(c)
      }
      wrap.appendChild(grid)
    } else if (type === 'table') {
      const table = document.createElement('table')
      table.className = 'report-table'
      const thead = document.createElement('thead')
      const tr = document.createElement('tr')
      for (const col of block.columns || []) {
        const th = document.createElement('th')
        th.textContent = col.label ?? col.key ?? ''
        tr.appendChild(th)
      }
      thead.appendChild(tr)
      table.appendChild(thead)
      const tbody = document.createElement('tbody')
      for (const row of block.rows || []) {
        const r = document.createElement('tr')
        for (const col of block.columns || []) {
          const td = document.createElement('td')
          td.textContent = String(row?.[col.key] ?? '')
          r.appendChild(td)
        }
        tbody.appendChild(r)
      }
      table.appendChild(tbody)
      wrap.appendChild(table)
    } else if (type === 'timeline') {
      const axis = block.axis || {}
      const min = Number.isFinite(Number(axis.min)) ? Number(axis.min) : 0
      const max = Number.isFinite(Number(axis.max)) ? Number(axis.max) : 1
      const span = Math.max(1e-6, max - min)
      const tl = document.createElement('div')
      tl.className = 'report-timeline'
      const track = document.createElement('span'); track.className = 'track'; tl.appendChild(track)
      for (const m of block.marks || []) {
        const p = Math.max(0, Math.min(100, ((Number(m.at) - min) / span) * 100))
        const el = document.createElement('span')
        el.className = 'mark' + (m.weight === 'major' ? ' major' : '')
        el.style.left = p + '%'
        const i = document.createElement('i')
        el.appendChild(i)
        el.appendChild(document.createTextNode(m.label || ''))
        tl.appendChild(el)
      }
      wrap.appendChild(tl)
    } else if (type === 'gates') {
      const list = document.createElement('div')
      list.className = 'report-gates'
      for (const g of block.items || []) {
        const row = document.createElement('div')
        row.className = 'report-gate'
        const id = document.createElement('span'); id.className = 'id'; id.textContent = g.id || ''
        const st = document.createElement('span'); st.className = g.ok ? 'ok' : 'bad'; st.textContent = g.ok ? '✓' : '✗'
        const lb = document.createElement('b'); lb.textContent = g.label || ''
        const de = document.createElement('span'); de.textContent = g.detail || ''
        row.append(id, st, lb, de)
        list.appendChild(row)
      }
      wrap.appendChild(list)
    } else if (type === 'matrix') {
      const table = document.createElement('table')
      table.className = 'report-table report-matrix'
      const thead = document.createElement('thead')
      const tr = document.createElement('tr')
      tr.appendChild(document.createElement('th'))
      tr.appendChild(document.createElement('th'))
      for (const c of block.columns || []) {
        const th = document.createElement('th')
        th.textContent = typeof c === 'object' ? (c.label ?? '') : String(c)
        tr.appendChild(th)
      }
      const noteTh = document.createElement('th')
      tr.appendChild(noteTh)
      thead.appendChild(tr); table.appendChild(thead)
      const tbody = document.createElement('tbody')
      for (const row of block.rows || []) {
        const r = document.createElement('tr')
        const n = document.createElement('td'); n.className = 'name'; n.textContent = row.label || ''
        const t = document.createElement('td'); t.className = 'tier'; t.textContent = row.tier || ''
        r.append(n, t)
        for (const v of row.cells || []) {
          const td = document.createElement('td'); td.className = v ? 'on' : ''
          r.appendChild(td)
        }
        const note = document.createElement('td'); note.textContent = row.note || ''
        r.appendChild(note)
        tbody.appendChild(r)
      }
      table.appendChild(tbody); wrap.appendChild(table)
    } else if (type === 'gallery') {
      const grid = document.createElement('div')
      grid.className = 'report-gallery'
      for (const it of (Array.isArray(block.items) ? block.items : [])) {
        const fig = document.createElement('figure')
        const img = document.createElement('img'); img.src = mediaUrl(it.src); img.alt = it.label || ''; img.loading = 'lazy'
        const cap = document.createElement('figcaption'); cap.textContent = (it.label || '') + (it.note ? ' · ' + it.note : '')
        fig.append(img, cap); grid.appendChild(fig)
      }
      wrap.appendChild(grid)
    } else {
      const doc = document.createElement('div')
      doc.className = 'report-doc'
      const paras = Array.isArray(block.paragraphs) ? block.paragraphs : [block.text || '']
      for (const p of paras) {
        const el = document.createElement('p')
        el.textContent = p
        doc.appendChild(el)
      }
      wrap.appendChild(doc)
    }
    return wrap
  }

  function appendReportBlocks(host, report) {
    const wrap = document.createElement('div')
    wrap.className = 'report-blocks'
    for (const b of normalizeClientReport(report).blocks) {
      try {
        wrap.appendChild(renderReportBlock(b))
      } catch (e) {
        // 单个坏块不能拖垮整张报告，更不能拖垮整个画布。
        const err = document.createElement('div')
        err.className = 'report-block report-block-error'
        err.textContent = `区块渲染失败：${e?.message || String(e)}`
        wrap.appendChild(err)
      }
    }
    host.appendChild(wrap)
  }

  function appendTextCard(body, node) {
    const card = document.createElement('div')
    card.className = 'text-card'
    const modeBar = document.createElement('div')
    modeBar.className = 'form-mode-actions'
    const host = document.createElement('div')
    card.appendChild(modeBar)
    card.appendChild(host)
    let editing = false
    let error = ''

    const render = () => {
      modeBar.innerHTML = ''
      host.innerHTML = ''
      if (error) {
        const e = document.createElement('span')
        e.className = 'form-save-error'
        e.textContent = error
        modeBar.appendChild(e)
      }
      if (editing) {
        const save = document.createElement('button')
        save.className = 'btn btn-accent'; save.type = 'button'; save.textContent = '保存'
        const cancel = document.createElement('button')
        cancel.className = 'btn'; cancel.type = 'button'; cancel.textContent = '取消'
        modeBar.appendChild(save); modeBar.appendChild(cancel)
        const ta = document.createElement('textarea')
        ta.className = 'edit'
        ta.value = node.content || ''
        host.appendChild(ta)
        ta.focus()
        cancel.onclick = () => { editing = false; error = ''; render() }
        save.onclick = async () => {
          save.disabled = true; save.textContent = '保存中…'
          try {
            await api('/canvas/node', { method: 'POST', body: JSON.stringify({ id: node.id, content: ta.value }) })
            node.content = ta.value
            editing = false; error = ''
            render()
          } catch (e) {
            error = '保存失败：' + (e.message || String(e))
            save.disabled = false; save.textContent = '保存'
            render()
          }
        }
      } else {
        const edit = document.createElement('button')
        edit.className = 'btn btn-accent'; edit.type = 'button'; edit.textContent = '编辑'
        edit.onclick = () => { editing = true; error = ''; render() }
        modeBar.appendChild(edit)
        const content = document.createElement('div')
        content.className = 'text-content'
        if (node.content) content.innerHTML = renderTextContent(node.content)
        else content.textContent = '（空）'
        host.appendChild(content)
      }
      syncDetailActions(card)
    }
    render()
    body.appendChild(card)
  }

  function appendPromptEditor(body, node, opts) {
    const o = opts || {}
    const p = node.params && typeof node.params === 'object' ? node.params : {}
    // 单一真相源：params.prompt 优先；老项目没有时用调用方给的合并值（旧提示词库）作为初值。
    const prompt = p.prompt !== undefined && p.prompt !== null && String(p.prompt) !== ''
      ? String(p.prompt)
      : String(o.initialPrompt ?? '')
    const wrap = document.createElement('div')
    wrap.className = 'prompt-editor'
    const editorLabel = document.createElement('div')
    editorLabel.className = 'prompt-editor-label'
    editorLabel.textContent = '📝 提示词（单份，不分档位）'
    wrap.appendChild(editorLabel)
    const ta = document.createElement('textarea')
    ta.className = 'prompt-editor-text'
    ta.value = prompt
    ta.rows = Math.min(12, Math.max(3, Math.round(prompt.length / 60)))
    ta.addEventListener('change', async () => {
      try {
        await api('/canvas/commit', {
          method: 'POST',
          body: JSON.stringify({ op: 'prompt', nodeId: node.id, prompt: ta.value }),
        })
        node.params = { ...(node.params || {}), prompt: ta.value, promptEdited: true }
        ta.classList.add('dirty')
      } catch (err) { console.error('[canvas] 保存提示词失败', err) }
    })
    if (o.collapsed) {
      // 媒体产物已有画面：提示词折叠在下方，默认不占版面
      const det = document.createElement('details')
      det.className = 'media-prompt'
      const sm = document.createElement('summary')
      sm.textContent = (p.promptLabel || '提示词') + '（' + prompt.length + ' 字）'
      det.appendChild(sm)
      det.appendChild(ta)
      wrap.appendChild(det)
    } else {
      const label = document.createElement('div')
      label.className = 'prompt-editor-label'
      label.textContent = p.promptLabel || '提示词'
      wrap.appendChild(label)
      wrap.appendChild(ta)
    }
    const actions = document.createElement('div')
    actions.className = 'form-actions'
    if (o.generateLabel) actions.appendChild(nodeGenerateButton(node, ta, o.generateLabel))
    if (p.source?.dataset) {
      const btn = document.createElement('button')
      btn.className = 'prompt-editor-writeback'
      btn.textContent = '回写到 ' + p.source.dataset + '.json'
      btn.addEventListener('click', async () => {
        btn.disabled = true
        try {
          const r = await api('/canvas/writeback-node?id=' + encodeURIComponent(node.id), { method: 'POST' })
          btn.textContent = r && r.ok ? `已回写（rev ${r.rev}）` : '回写失败'
        } catch (err) {
          btn.textContent = '回写失败：' + err.message
        } finally {
          btn.disabled = false
        }
      })
      actions.appendChild(btn)
    }
    if (actions.childNodes.length) wrap.appendChild(actions)
    body.appendChild(wrap)
  }

  // ---- 生成参考（Recipe）区：D10 -------------------------------------------
  // 参考是**生成输入**：只在详情里显示，可删可加，改动只写 recipe（只影响下一次抽卡）。
  const REF_SLOT_LABEL = {
    ref_nodes: '图片参考',
    first_frame_node: '首帧',
    last_frame_node: '末帧',
    ref_video_nodes: '参考视频',
    audio_ref_nodes: '参考音频',
    continuity_from: '续接',
  }
  const REF_SLOT_ORDER = ['ref_nodes', 'first_frame_node', 'last_frame_node', 'ref_video_nodes', 'audio_ref_nodes', 'continuity_from']
  const REF_SLOT_KINDS = {
    ref_nodes: ['image', 'entity'],
    first_frame_node: ['image', 'entity'],
    last_frame_node: ['image', 'entity'],
    ref_video_nodes: ['video'],
    audio_ref_nodes: ['audio', 'video'],
    continuity_from: ['video'],
  }
  const REF_SLOT_HINT = {
    ref_nodes: 'r2v 节点：角色卡 / 场景卡 / 分镜帧，绑身份与环境',
    first_frame_node: 'i2v 节点：首帧串联（同场景续接）',
    last_frame_node: 'i2v 节点：末帧串联',
    ref_video_nodes: '白模 / 预演视频（≤3 段，2–15s）',
    audio_ref_nodes: '声线参考（≤3 段，总 ≤15s，≤15MB）',
    continuity_from: '链式续接：接上一镜的 latent',
  }

  function refMediaUrl(ref) {
    const u = new URLSearchParams({ token: TOKEN, sessionId, workspaceId, ref: String(ref) })
    return ROUTE_ROOT + '/media?' + u.toString()
  }

  /** 卡片墙角标用的引用数（recipe 优先，老节点回退到散落参数）。 */
  function refsCountOf(node) {
    const p = node?.params || {}
    const r = p.recipe && typeof p.recipe === 'object' ? p.recipe : p
    let n = 0
    for (const k of ['ref_nodes', 'audio_ref_nodes', 'ref_video_nodes']) {
      if (Array.isArray(r[k])) n += r[k].filter(Boolean).length
    }
    if (r.first_frame_node) n++
    if (r.last_frame_node) n++
    if (r.continuity_from) n++
    return n
  }

  /** 形状约束：返回空串 = 可用；否则返回禁用原因。 */
  function refSlotDisabledReason(shape, slot) {
    if (shape === 'i2v' && !['first_frame_node', 'last_frame_node'].includes(slot)) {
      return 'i2v（首末帧串联）节点不能用这个槽位'
    }
    if (shape === 'r2v' && ['first_frame_node', 'last_frame_node'].includes(slot)) {
      return 'r2v（参考绑定）节点不能用这个槽位'
    }
    return ''
  }

  function appendVersionBar(body, node) {
    const versions = Array.isArray(node.params?.versions) ? node.params.versions.filter((v) => v && v.media) : []
    if (versions.length < 2) return
    const bar = document.createElement('div')
    bar.className = 'version-bar'
    const label = document.createElement('span')
    label.className = 'version-label'
    label.textContent = '抽卡版本'
    const sel = document.createElement('select')
    sel.className = 'version-select'
    for (const v of versions) {
      const o = document.createElement('option')
      o.value = String(v.v)
      o.textContent = `v${v.v}` + (Number(v.v) === Number(node.params?.currentVersion) ? '（当前）' : '')
        + (v.tier ? ` · ${v.tier}` : '') + (v.seed !== null && v.seed !== undefined ? ` · seed ${v.seed}` : '')
      if (Number(v.v) === Number(node.params?.currentVersion)) o.selected = true
      sel.appendChild(o)
    }
    sel.addEventListener('change', async () => {
      sel.disabled = true
      try {
        await api('/canvas/node/' + encodeURIComponent(node.id) + '/version', {
          method: 'POST', body: JSON.stringify({ v: Number(sel.value) }),
        })
        await load()
        closeNodeDetail()
      } catch (e) {
        sel.disabled = false
        alertBox('切换版本失败：' + (e.message || String(e)))
      }
    })
    bar.appendChild(label)
    bar.appendChild(sel)
    const tip = document.createElement('span')
    tip.className = 'version-tip'
    tip.textContent = '切版本只换画面，不重新生成、不烧算力'
    bar.appendChild(tip)
    body.appendChild(bar)
  }

  function appendRefsSection(body, node) {
    const wrap = document.createElement('div')
    wrap.className = 'refs-section'
    body.appendChild(wrap)
    let busy = false

    const refresh = () => { paint().catch(() => {}) }

    async function paint() {
      if (busy) return
      busy = true
      try {
        wrap.innerHTML = ''
        const head = document.createElement('div')
        head.className = 'refs-head'
        const title = document.createElement('span')
        title.className = 'refs-title'
        title.textContent = '生成参考（Recipe）'
        head.appendChild(title)

        let data = null
        let loadError = ''
        try {
          data = await api('/canvas/node/' + encodeURIComponent(node.id) + '/refs')
        } catch (e) {
          loadError = e?.message || String(e)
        }
        if (data?.refDirty || node.params?.recipeDirty) {
          const dirty = document.createElement('span')
          dirty.className = 'refs-dirty'
          dirty.textContent = '产物早于当前参考 · 抽卡生效'
          dirty.title = '参考已改，但当前画面还是按旧参考生成的；点「抽卡」后用新参考重生成（旧版本保留）'
          head.appendChild(dirty)
        }
        wrap.appendChild(head)

        // 分镜帧：这张图「该吃哪些参考」——角色 / 场景 / 道具（缺图的显式标 ⚠）
        const kf = data?.keyframe
        if (kf && kf.references) {
          const parts = []
          for (const c of kf.references.characters || []) {
            parts.push(`角色 ${c.name || c.id}${c.file ? `（${c.view || '参考图'}）` : ' ⚠ 无图'}`)
          }
          const sc = kf.references.scene
          if (sc) parts.push(`场景 ${sc.id}${sc.file ? '' : ' ⚠ 无图'}`)
          for (const pr of kf.references.props || []) parts.push(`道具 ${pr.id}${pr.file ? '' : ' ⚠ 无图'}`)
          const line = document.createElement('div')
          line.className = 'refs-hint refs-sources'
          line.textContent = '参考来源：' + (parts.length ? parts.join(' · ') : '（本切没有声明角色/场景/道具）')
          line.title = '分镜帧的参考由分镜数据推导：cut.characters → 角色参考图集、段 sceneIndex → 场景空景图、cut.props → 道具图；缺图会标 ⚠'
          wrap.appendChild(line)
        }

        if (loadError) {
          const err = document.createElement('div')
          err.className = 'refs-hint refs-error'
          err.textContent = '读取参考失败：' + loadError
          wrap.appendChild(err)
          return
        }
        const hint = document.createElement('div')
        hint.className = 'refs-hint'
        hint.textContent = '参考只影响下一次抽卡，不会改动已有画面；改完点「抽卡」重生成。'
        wrap.appendChild(hint)

        if (data?.pictureWarning) {
          const warn = document.createElement('div')
          warn.className = 'refs-hint refs-warn'
          warn.textContent = '⚠ ' + data.pictureWarning
          wrap.appendChild(warn)
        }

        const bySlot = new Map()
        for (const it of data?.slots || []) {
          if (!bySlot.has(it.slot)) bySlot.set(it.slot, [])
          bySlot.get(it.slot).push(it)
        }
        const shape = data?.type || node.params?.type || ''
        const allowedSlots = Array.isArray(data?.allowedSlots) ? data.allowedSlots : REF_SLOT_ORDER
        const hiddenSlots = []
        for (const slot of REF_SLOT_ORDER) {
          const items = bySlot.get(slot) || []
          const applicable = allowedSlots.includes(slot)
          // 节点类型不支持这个槽位：有历史脏数据才显示（允许删掉），否则整行隐藏。
          // 图片节点只该有「图片参考」——首/末帧、参考视频、参考音频、续接都是视频生成的输入。
          if (!applicable && !items.length) continue
          const disabled = applicable ? refSlotDisabledReason(shape, slot) : `${node.kind || '该'} 节点不支持此槽位（历史遗留，可直接删除）`
          // 图片参考永远显示（空槽也要有 + 号）；视频里按形状禁用的槽位只在**已有脏数据**时显示，
          // 否则收成底部一行提示，避免 r2v/i2v 各占 4 行灰字。
          if (!items.length && applicable && slot !== 'ref_nodes' && disabled) { hiddenSlots.push(slot); continue }
          const row = document.createElement('div')
          row.className = 'refs-row'
          const lab = document.createElement('div')
          lab.className = 'refs-label'
          lab.textContent = REF_SLOT_LABEL[slot]
          lab.title = REF_SLOT_HINT[slot] || ''
          row.appendChild(lab)
          const list = document.createElement('div')
          list.className = 'refs-list'
          for (const it of items) list.appendChild(refChip(it))
          if (disabled) {
            const dis = document.createElement('span')
            dis.className = 'refs-disabled'
            dis.textContent = disabled
            list.appendChild(dis)
          } else {
            const add = document.createElement('button')
            add.className = 'btn refs-add'
            add.type = 'button'
            add.textContent = '+'
            add.title = '添加' + REF_SLOT_LABEL[slot]
            add.addEventListener('click', () => openRefPicker(node, slot, refresh))
            list.appendChild(add)
          }
          row.appendChild(list)
          wrap.appendChild(row)
        }
        if (hiddenSlots.length) {
          const note = document.createElement('div')
          note.className = 'refs-hint refs-shape-hint'
          note.textContent = `按当前形状（${shape || '未定'}）不可用：${hiddenSlots.map((s) => REF_SLOT_LABEL[s]).join(' / ')}`
          wrap.appendChild(note)
        }
      } finally {
        busy = false
      }
    }

    function refChip(item) {
      const chip = document.createElement('div')
      chip.className = 'ref-chip' + (item.error ? ' ref-chip-error' : '')
      const r = item.resolved
      if (item.error) {
        chip.textContent = '⚠ ' + (item.ref.length > 18 ? item.ref.slice(0, 16) + '…' : item.ref)
        chip.title = '引用失效：' + item.error + ((item.candidates || []).length ? `\n候选：${item.candidates.join('；')}` : '')
      } else {
        const mk = r?.mediaKind || ''
        let media = null
        if (mk === 'image') {
          media = document.createElement('img')
          media.loading = 'lazy'
          media.src = refMediaUrl(item.ref)
          media.alt = r?.label || item.ref
        } else if (mk === 'video') {
          media = document.createElement('video')
          media.preload = 'metadata'
          media.muted = true
          media.playsInline = true
          media.src = refMediaUrl(item.ref)
        } else if (mk === 'audio') {
          media = document.createElement('button')
          media.type = 'button'
          media.className = 'refs-audio-play'
          media.textContent = '▶'
          media.title = '试听'
          media.addEventListener('click', (ev) => {
            ev.stopPropagation()
            try { new Audio(refMediaUrl(item.ref)).play() } catch { /* 浏览器可能拦自动播放 */ }
          })
        }
        if (media) chip.appendChild(media)
        const lab = document.createElement('span')
        lab.className = 'ref-chip-label'
        lab.textContent = r?.label || item.ref
        lab.title = `${r?.label || item.ref}\n${item.ref}`
        chip.appendChild(lab)
      }
      const rm = document.createElement('button')
      rm.className = 'ref-chip-remove'
      rm.type = 'button'
      rm.textContent = '×'
      rm.title = '删除这条参考（只改配方，不重生成）'
      rm.addEventListener('click', async (ev) => {
        ev.stopPropagation()
        rm.disabled = true
        try {
          await api('/canvas/node/' + encodeURIComponent(node.id) + '/refs', {
            method: 'POST',
            body: JSON.stringify({ action: 'remove', slot: item.slot, index: item.index }),
          })
          node.params = { ...(node.params || {}), recipeDirty: true }
          refresh()
        } catch (e) {
          rm.disabled = false
          alertBox('删除参考失败：' + (e.message || String(e)))
        }
      })
      chip.appendChild(rm)
      return chip
    }

    function openRefPicker(targetNode, slot, done) {
      const dlg = openDialog('添加' + (REF_SLOT_LABEL[slot] || '参考'))
      const tabs = document.createElement('div')
      tabs.className = 'refs-tabs'
      const pane = document.createElement('div')
      pane.className = 'refs-pane'
      dlg.body.appendChild(tabs)
      dlg.body.appendChild(pane)
      const add = async (ref) => {
        try {
          await api('/canvas/node/' + encodeURIComponent(targetNode.id) + '/refs', {
            method: 'POST',
            body: JSON.stringify({ action: 'add', slot, ref }),
          })
          targetNode.params = { ...(targetNode.params || {}), recipeDirty: true }
          dlg.close()
          done()
        } catch (e) {
          alertBox('添加失败：' + (e.message || String(e)))
        }
      }
      const mkTab = (label, render) => {
        const b = document.createElement('button')
        b.className = 'btn refs-tab'
        b.type = 'button'
        b.textContent = label
        b.addEventListener('click', () => {
          for (const el of tabs.querySelectorAll('.refs-tab')) el.classList.remove('active')
          b.classList.add('active')
          render()
        })
        tabs.appendChild(b)
        return b
      }
      mkTab('画布节点', () => {
        pane.innerHTML = ''
        const kinds = REF_SLOT_KINDS[slot] || ['image']
        const nodes = (currentProject?.nodes || [])
          .filter((n) => n && n.id !== targetNode.id && kinds.includes(n.kind)
            && (n.media || (Array.isArray(n.params?.fields) && n.params.fields.some((f) => f.type === 'media' || f.type === 'mediaList'))))
          .filter((n) => !n.params?.deprecated)
          .slice(0, 120)
        if (!nodes.length) { pane.textContent = '画布上没有可用的' + kinds.join(' / ') + '节点'; return }
        for (const n of nodes) {
          pane.appendChild(pickRow(n.title || n.id, n.kind, () => add(n.id)))
        }
      })
      mkTab('资产库', () => {
        pane.innerHTML = ''
        ;(async () => {
          const kinds = REF_SLOT_KINDS[slot] || ['image']
          const want = kinds.map((k) => (k === 'entity' ? 'image' : k))
          try {
            const r = await api('/assets')
            const assets = (r?.assets || []).filter((a) => want.includes(a.kind))
            if (!assets.length) { pane.textContent = '资产库里没有可用的' + want.join(' / ') + '资产'; return }
            for (const a of assets) pane.appendChild(pickRow(a.displayName || a.id, a.kind, () => add(a.id)))
          } catch (e) {
            pane.textContent = '读取资产库失败：' + (e.message || String(e))
          }
        })()
      })
      const uploadKinds = (REF_SLOT_KINDS[slot] || []).filter((k) => k === 'image' || k === 'audio')
      if (uploadKinds.length) mkTab('上传文件', () => {
        pane.innerHTML = ''
        const tip = document.createElement('div')
        tip.className = 'refs-hint'
        tip.textContent = '上传的图会先落到画布会话目录，再作为参考加入（不新建节点）。'
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = uploadKinds.includes('audio') ? 'image/*,audio/*' : 'image/*'
        input.addEventListener('change', () => {
          const file = input.files && input.files[0]
          if (!file) return
          const reader = new FileReader()
          reader.onload = async () => {
            try {
              const r = await api('/canvas/node/' + encodeURIComponent(targetNode.id) + '/refs-upload', {
                method: 'POST',
                body: JSON.stringify({ filename: file.name, dataUrl: String(reader.result || '') }),
              })
              if (!r?.media) throw new Error('上传没有返回媒体路径')
              await add(r.media)
            } catch (e) {
              alertBox('上传失败：' + (e.message || String(e)))
            }
          }
          reader.readAsDataURL(file)
        })
        pane.appendChild(tip)
        pane.appendChild(input)
      })
      tabs.querySelector('.refs-tab')?.click()
      dlg.foot.appendChild(dialogBtn('关闭', dlg.close))
    }

    function pickRow(label, kind, onClick) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'refs-pick'
      const tag = document.createElement('span')
      tag.className = 'refs-pick-kind'
      tag.textContent = (KIND_ICON[kind] || '📄') + ' ' + (kind || '')
      const name = document.createElement('span')
      name.className = 'refs-pick-name'
      name.textContent = label
      row.appendChild(tag)
      row.appendChild(name)
      row.addEventListener('click', onClick)
      return row
    }

    refresh()
  }

  function closeNodeDetail() {
    const x = document.querySelector('.detail-dialog .dialog-x')
    if (x) x.click()
  }

  /** 抽卡中的统一 loading：禁用详情按钮 + 目标媒体区遮罩，返回清理函数。 */
  function beginNodeLoading(node, targetField) {
    const card = document.querySelector('.node[data-node-id="' + (window.CSS && CSS.escape ? CSS.escape(node.id) : node.id) + '"]')
    const scope = card?.closest('.detail-dialog') || document
    const buttons = [...new Set([...scope.querySelectorAll('.node-actions button, .form-mode-actions button, .form-actions button, .detail-actions button')])]
    const states = buttons.map((b) => b.disabled)
    for (const b of buttons) b.disabled = true
    const target = (targetField ? card?.querySelector('[data-field-key="' + (window.CSS && CSS.escape ? CSS.escape(targetField) : targetField) + '"]') : null) || card?.querySelector('.node-body')
    let mask = null
    if (target) {
      target.classList.add('is-loading')
      mask = document.createElement('div')
      mask.className = 'loading-mask'
      const spin = document.createElement('span')
      spin.className = 'loading-spinner'
      const text = document.createElement('span')
      text.textContent = '抽卡中…'
      mask.appendChild(spin); mask.appendChild(text)
      target.appendChild(mask)
    }
    return () => {
      buttons.forEach((b, i) => { b.disabled = states[i] })
      if (target) target.classList.remove('is-loading')
      if (mask) mask.remove()
    }
  }

  /** 生成 / 重生成按钮：POST /canvas/node/<id>/generate，成功后整页刷新（拿到新节点）。 */
  function nodeGenerateButton(node, ta, label) {
    const btn = document.createElement('button')
    btn.className = 'btn btn-accent'
    btn.dataset.act = 'generate'
    btn.textContent = label || '生成'
    // 空提示词按钮保持不可点：避免点了才在后端报 400
    const currentPrompt = () => (ta ? String(ta.value || '') : String(node.params?.prompt || ''))
    const syncEnabled = () => {
      const has = Boolean(currentPrompt().trim())
      btn.disabled = !has
      btn.title = has ? '' : '先写提示词再生成'
    }
    if (ta) ta.addEventListener('input', syncEnabled)
    syncEnabled()
    btn.addEventListener('click', async () => {
      const body = { prompt: currentPrompt() }
      const tier = node.params?.tier
      if (tier === 'fast' || tier === 'balanced' || tier === 'quality') body.tier = tier
      const oldText = btn.textContent
      const cleanup = beginNodeLoading(node, null)
      btn.textContent = '抽卡中…'
      try {
        await api('/canvas/node/' + encodeURIComponent(node.id) + '/generate', {
          method: 'POST',
          body: JSON.stringify(body),
        })
        cleanup()
        closeNodeDetail()
        await load()
      } catch (e) {
        cleanup()
        btn.textContent = oldText
        alertBox('生成失败：' + (e.message || String(e)))
      }
    })
    return btn
  }

  function mediaUrl(media) {
    const u = new URLSearchParams({ token: TOKEN, sessionId, workspaceId, path: media })
    return ROUTE_ROOT + '/media?' + u.toString()
  }

  /**
   * 报告 HTML 的画布内嵌 URL：`inline=1` 让服务端把相对图片路径重写成媒体 URL，
   * `base` 是 HTML 拷贝前的原位置（相对图片先相对它解析）。下载 / 打印仍用 mediaUrl。
   */
  function reportPageUrl(file, source) {
    const u = new URLSearchParams({ token: TOKEN, sessionId, workspaceId, path: file, inline: '1' })
    if (source) u.set('base', source)
    return ROUTE_ROOT + '/media?' + u.toString()
  }

  /** 资产库缩略图地址（asset=<id> 由服务端从 .dsh-assets 解析伺服）。 */
  function assetMediaUrl(assetId) {
    const u = new URLSearchParams({ token: TOKEN, sessionId, workspaceId, asset: assetId })
    return ROUTE_ROOT + '/media?' + u.toString()
  }

  const ASSET_TYPE_LABEL = { character: '角色', scene: '场景', style: '风格锚点', clip: '视频片段', voice: '音频', text: '文本' }
  const ASSET_TYPE_ORDER = ['character', 'scene', 'style', 'clip', 'voice', 'text']
  // 载体（kind）与语义类别（type）是两个正交概念：kind 决定怎么存/怎么物化，type 决定分组。
  // 每个 kind 只允许一组 type，服务端也会校验（lib/assets.js TYPE_KINDS），这里保持一致，
  // 目的只是让下拉框一开始就不给出非法组合。
  const NODE_ASSET_KIND = { image: 'image', video: 'video', audio: 'audio', text: 'text', table: 'text' }
  const ASSET_TYPES_FOR_KIND = { image: ['character', 'scene', 'style'], video: ['clip'], audio: ['voice'], text: ['text'] }
  const ASSET_KIND_HINT = {
    image: '角色卡 / 场景卡 / 风格锚点',
    video: '视频片段',
    audio: '音频 / 声线参考',
    text: '文本（镜头表 / 分镜 / 提示词）',
  }
  // 手动上传：图片 + 音频。音频默认归到「voice refs」组（可作声线参考），用户仍可在对话框里改。
  const UPLOAD_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif'
  const UPLOAD_ACCEPT = UPLOAD_IMAGE_ACCEPT + ',audio/*'
  const AUDIO_UPLOAD_GROUP = 'voice refs'
  const AUDIO_EXT_RE = /\.(wav|mp3|m4a|aac|flac|ogg|opus)$/i
  const UPLOAD_MAX_BYTES = 24 * 1024 * 1024

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  }

  function slugify(s) {
    return String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  }

  function renderTextContent(content) {
    // 完整 markdown 渲染（与 lib/index.js 共享 studio/markdown.js）：标题/表格/列表/引用/代码块/粗体等
    return '<div class="text-content">' + markdownToHtml(content) + '</div>'
  }

  // 分组名由流程 skill 自由定义，画布不做任何领域词汇映射，原样展示
  function groupTitle(group) {
    return group === DEFAULT_GROUP ? '未分组' : group
  }

  /** 分组输入框的候选列表（本项目已出现的分组），全页共享一个 datalist。 */
  function renderGroupDatalist() {
    let dl = document.getElementById('dsh-svs-groups')
    if (!dl) {
      dl = document.createElement('datalist')
      dl.id = 'dsh-svs-groups'
      document.body.appendChild(dl)
    }
    dl.innerHTML = ''
    for (const g of knownGroups) {
      const opt = document.createElement('option')
      opt.value = g
      dl.appendChild(opt)
    }
  }

  // ---- 节点分区（主线优先预览）----
  // 主线：确认通过 / 等待确认的现行资产（默认，即不在回收站、非抽帧）。
  // 抽帧：extract_frame 抽出的末帧/首帧/检查帧（params.capability=image.from_video 或标题含 检查帧/抽帧/帧检查）。
  // 回收站：用户点「删除」软删除的节点（params.deprecated），或流程里被替换/否定的旧版（标题含 废弃/作废/已弃用 等）。
  const FRAME_TITLE_RE = /(检查帧|抽帧|帧检查)/
  const DEPRECATED_TITLE_RE = /(废弃|作废|已弃用|superseded|obsolete)/i
  const TRUTHY = new Set([true, 1, 'true', '1', 'yes'])

  // ---- 提示词：不分档位，作为「镜头的属性」并入产物卡 ----
  // 真实数据里提示词库节点标题 = 产物标题 +「 提示词（分档）」，内容带 <!-- dsh-svs-prompt-bank --> 标记。
  // 展示时取一份（优先 quality 段）；已有产物的提示词节点不再单列。
  const PROMPT_TITLE_SUFFIX = /\s*提示词（分档）\s*$/
  function isPromptBank(node) {
    if (!node) return false
    if (typeof node.content === 'string' && node.content.includes('dsh-svs-prompt-bank')) return true
    return PROMPT_TITLE_SUFFIX.test(node.title || '')
  }
  /** 从分档提示词库里取一份（优先 quality；只有一档就用它；无分档标记则去掉标题/注释）。 */
  function singlePrompt(content) {
    const text = String(content || '')
    const re = /^##\s+(fast|balanced|quality)\s*$/m
    if (re.test(text)) {
      const sections = {}
      const parts = text.split(re)
      for (let i = 1; i < parts.length; i += 2) sections[parts[i].trim()] = (parts[i + 1] || '').trim()
      return sections.quality || sections.balanced || sections.fast || ''
    }
    return text.split(/\r?\n/)
      .filter((l) => !/^#\s/.test(l) && !l.includes('dsh-svs-prompt-bank'))
      .join('\n').trim()
  }
  /** 产物标题 → 该镜提示词；已并吞的提示词节点 id 集合。 */
  function buildPromptIndex(nodes) {
    const byTitle = new Map()
    const mergedIds = new Set()
    for (const n of nodes) {
      if (!isPromptBank(n)) continue
      byTitle.set(String(n.title || '').replace(PROMPT_TITLE_SUFFIX, ''), singlePrompt(n.content))
    }
    for (const n of nodes) {
      if (!isPromptBank(n)) continue
      const t = String(n.title || '').replace(PROMPT_TITLE_SUFFIX, '')
      if (nodes.some((o) => !isPromptBank(o) && (o.title || '') === t)) mergedIds.add(n.id)
    }
    return { byTitle, mergedIds }
  }
  function promptForNode(node, promptIndex) {
    if (!node) return ''
    if (isPromptBank(node)) return singlePrompt(node.content)
    return promptIndex?.byTitle?.get(String(node.title || '')) || ''
  }

  /** 辅助产物（自检抽帧）：是门的证据，不是画布内容——默认不进任何列表。 */
  function isAuxNode(node) {
    if (!node || !node.params) return false
    if (node.params.auxiliary) return true
    // 媒体节点复用/生成时可能丢掉 auxiliary；有 owner 写回关系的图仍是辅助产物。
    if (node.kind === 'image' && node.params.owner?.nodeId && node.params.owner?.field) return true
    // 最终兜底：被任意场景/道具卡的 image 字段引用的 image 节点，都不上画布。
    return node.kind === 'image' && (currentProject?.nodes || []).some((card) =>
      card.kind !== 'image' && card.params?.generate && ['scene', 'prop'].includes(card.params?.meta?.assetKind)
      && String(card.params?.values?.image || '') === node.id
      && (node.params?.owner?.nodeId === card.id || String(node.title || '').startsWith(String(card.title || '') + ' · ')))
  }

  function nodeLane(node) {
    const p = node.params || {}
    const title = node.title || ''
    if (p.capability === 'image.from_video' || FRAME_TITLE_RE.test(title)) return 'frames'
    if (TRUTHY.has(p.deprecated) || node.status === 'deprecated' || node.status === 'rejected' || DEPRECATED_TITLE_RE.test(title)) return 'discard'
    return 'main'
  }

  function isFrameNode(node) {
    return nodeLane(node) === 'frames'
  }

  function askAi(text) {
    window.parent.postMessage({ channel: 'dsh-short-video-studio', type: 'ask-ai', text }, window.location.origin)
  }

  /** 「AI 修改」：先收修改意见，再把它和节点上下文交给 AI；不直接改节点。 */
  function openAiModifyDialog(node) {
    const isMedia = node.kind === 'image' || node.kind === 'video'
    const title = node.title || node.kind || node.id
    const dlg = openDialog(isMedia ? '让 AI 修改提示词「' + title + '」' : '让 AI 修改「' + title + '」')
    const ta = document.createElement('textarea')
    ta.className = 'edit ai-modify-text'
    ta.rows = 5
    ta.placeholder = isMedia
      ? '例如：人物再成熟一点；背景改成清晨渡口；不要改服装。'
      : '例如：梗概再压 20 字；只改结尾悬念，别动开场钩子。'
    dlg.body.appendChild(ta)
    const submit = () => {
      const text = ta.value.trim()
      if (!text) { ta.focus(); return }
      const target = isMedia ? '提示词（params.prompt）' : '内容/字段'
      const prompt = '请修改画布节点 ' + node.id + '（' + title + '，kind=' + node.kind + '）的' + target + '。\n'
        + '修改意见：' + text + '\n'
        + '约束：只改这个节点；未提及的内容保持不变；' + (isMedia ? '只改提示词，不要调用生成工具重生成。' : '改完回读这个节点确认。')
      dlg.close()
      askAi(prompt)
    }
    ta.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submit() }
    })
    dlg.foot.appendChild(dialogBtn('取消', () => dlg.close()))
    dlg.foot.appendChild(dialogBtn('交给 AI', submit, 'btn-accent'))
    ta.focus()
  }

  // ---- 页面内对话框（iframe 内原生 alert/confirm/prompt 可能被禁用，改用 DOM 自绘）----
  let _modalHost
  function ensureModalHost() {
    if (_modalHost && document.body.contains(_modalHost)) return _modalHost
    _modalHost = document.createElement('div')
    _modalHost.id = 'dsh-svs-modal'
    document.body.appendChild(_modalHost)
    return _modalHost
  }

  /** 自绘模态。opts = { okText, cancel }。resolve(true) 确认 / resolve(false) 取消。 */
  function modal(message, opts) {
    const o = opts || {}
    return new Promise((resolve) => {
      const host = ensureModalHost()
      host.innerHTML = ''
      host.className = 'svs-modal-host'
      const box = document.createElement('div')
      box.className = 'svs-modal'
      const p = document.createElement('p')
      p.textContent = message
      box.appendChild(p)
      const actions = document.createElement('div')
      actions.className = 'svs-modal-actions'
      const close = (val) => { host.remove(); resolve(val) }
      if (o.cancel) {
        const no = document.createElement('button')
        no.className = 'btn'
        no.textContent = '取消'
        no.onclick = () => close(false)
        actions.appendChild(no)
      }
      const yes = document.createElement('button')
      yes.className = 'btn btn-accent'
      yes.textContent = o.okText || '确定'
      yes.onclick = () => close(true)
      actions.appendChild(yes)
      box.appendChild(actions)
      host.appendChild(box)
    })
  }

  const confirmBox = (message) => modal(message, { okText: '删除', cancel: true })
  const alertBox = (message) => modal(message, { okText: '知道了' })

  // ---- 自绘大对话框（上传分组 / 资产库取用），返回 body / 底部按钮栏 / close ----
  function openDialog(titleText) {
    const host = document.createElement('div')
    host.className = 'dialog-host'
    const box = document.createElement('div')
    box.className = 'dialog'
    const head = document.createElement('div')
    head.className = 'dialog-title'
    const t = document.createElement('span')
    t.textContent = titleText
    const x = document.createElement('button')
    x.className = 'btn dialog-x'
    x.textContent = '✕'
    x.title = '关闭'
    const body = document.createElement('div')
    body.className = 'dialog-body'
    const foot = document.createElement('div')
    foot.className = 'dialog-actions'
    head.appendChild(t)
    head.appendChild(x)
    box.appendChild(head)
    box.appendChild(body)
    box.appendChild(foot)
    host.appendChild(box)
    document.body.appendChild(host)
    const close = () => host.remove()
    x.addEventListener('click', close)
    return { body, foot, close, box }
  }

  function dialogBtn(text, onClick, cls) {
    const b = document.createElement('button')
    b.className = 'btn' + (cls ? ' ' + cls : '')
    b.type = 'button'
    b.textContent = text
    b.addEventListener('click', onClick)
    return b
  }

  // ---- 项目配置（STEP 0）：画布「⚙ 配置」面板 ---------------------------------
  // 真相源是项目 settings（服务端 applyProjectConfig）；面板只是它的编辑投影。
  const CONFIG_STYLE_OPTIONS = [
    ['', '（未设）'],
    ['cinematic-live-action', '电影真人写实'],
    ['pixar-3d', '皮克斯感 3D'],
    ['ghibli-2d', '吉卜力 2D'],
    ['anime-cel', '日式二次元赛璐璐'],
    ['ink-wash-oriental', '水墨东方古风'],
    ['comic-halftone', '欧美漫画半调'],
    ['guofeng-xianxia', '国风仙侠 3D'],
  ]
  // v1.22：与后端 SETTINGS_DEFAULTS 一一对应——项目配置只回答「怎么交付」。
  // 已删除（后端也不再接受）：duration / audioMode / voicePlan / language /
  // style / bgmMode / reviewMode（→ 改成 imageReview / videoReview 两个门）。
  // 门开关不在这里：它们由服务端 GATE_CATALOG 下发，渲染在下方独立的「门开关」区块。
  // v1.23：配置按域嵌套（image.tier / video.tier / …）。这里用点号路径读写，
  // 保存时再还原成嵌套 patch。分镜模式在门域，单独渲染在门区块。
  const getSettingByPath = (obj, key) => String(key).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
  const setPatchByPath = (obj, key, value) => {
    const parts = String(key).split('.')
    let cur = obj
    for (let i = 0; i < parts.length - 1; i++) {
      cur[parts[i]] = cur[parts[i]] && typeof cur[parts[i]] === 'object' ? cur[parts[i]] : {}
      cur = cur[parts[i]]
    }
    cur[parts[parts.length - 1]] = value
  }
  const CONFIG_FIELD_DEFS = [
    { key: 'aspectRatio', label: '画幅', type: 'text', list: ['16:9', '9:16', '1:1', '4:3'] },
    { key: 'video.tier', label: '视频档位', type: 'select', options: [['fast', 'fast'], ['balanced', 'balanced'], ['quality', 'quality']], note: '所有视频生成/后处理读它（能力面不再接受 tier）' },
    { key: 'video.delivery', label: '交付画质', type: 'select', options: [['native', '原生'], ['upscale1080', '1080 精修（keep 1088 / cover 1080）'], ['upscale2k', '1440p 精修'], ['upscale4k', '4K 精修'], ['regen1080', '1080 重生成（会重画）'], ['regen2k', '2K 重生成（会重画）'], ['fps48', '48fps 补帧']] },
    { key: 'video.subtitles', label: '画面内字幕', type: 'select', options: [['none', '无'], ['burned-in', '画面内烧字']] },
    { key: 'image.tier', label: '图片档位', type: 'select', options: [['fast', 'fast'], ['balanced', 'balanced'], ['quality', 'quality']], note: '所有图片能力读它' },
    { key: 'image.canvas', label: '图片画布', type: 'select', options: [['follow-tier', '跟随档位（默认）'], ['area:16810000', '固定 16.81MP（4K·16:9）'], ['area:8430000', '固定 8.43MP'], ['longSide:2048', '固定长边 2048']], note: '只影响图片尺寸推导；单次显式 width/height 优先级更高' },
  ]
  const CONFIG_LABELS = Object.fromEntries(CONFIG_FIELD_DEFS.map((d) => [d.key, d.label]))
  // 破坏性变更（与后端 BREAKING_FIELDS 对齐）：tier 变更非破坏。
  const CONFIG_BREAKING = new Set(['aspectRatio', 'video.delivery', 'video.subtitles'])

  function openConfigPanel() {
    ;(async () => {
      const project = currentProject || await api('/canvas')
      const settings = project.settings || {}
      // 门计划由服务端解析（多 skill 严格合并 + 手动开关），前端不重复实现这套规则
      let gatePlan = null
      try {
        const st = await api('/canvas/state')
        gatePlan = st?.gates || null
      } catch { gatePlan = null }
      const dlg = openDialog('项目配置（STEP 0）')
      const note = document.createElement('p')
      note.className = 'form-note'
      note.textContent = settings.configured
        ? `配置版本 rev ${settings.rev || 0} · 更新者 ${(settings.meta || {}).updatedBy || 'default'}。改动会立即成为后续生成与门的真相源。`
        : '尚未建配置卡。保存后即建卡；未建卡前首次生成会被配置门拒绝一次。'
      dlg.body.appendChild(note)

      const grid = document.createElement('div')
      grid.className = 'config-grid'
      dlg.body.appendChild(grid)
      const inputs = {}
      for (const def of CONFIG_FIELD_DEFS) {
        const row = document.createElement('label')
        row.className = 'config-row'
        const lab = document.createElement('span')
        lab.className = 'config-label'
        lab.textContent = def.label
        row.appendChild(lab)
        let ctrl
        if (def.type === 'select') {
          ctrl = document.createElement('select')
          for (const [v, t] of def.options) {
            const o = document.createElement('option')
            o.value = v
            o.textContent = t
            ctrl.appendChild(o)
          }
          const curRaw = getSettingByPath(settings, def.key)
          const cur = curRaw == null ? '' : String(curRaw)
          // 自定义值（如用户自建风格 id）不在选项里时补一个，避免保存时被静默改回默认
          if (!def.options.some(([v]) => v === cur)) {
            const o = document.createElement('option')
            o.value = cur
            o.textContent = (cur || '（空）') + '（当前值）'
            ctrl.insertBefore(o, ctrl.firstChild)
          }
          ctrl.value = cur
          if (ctrl.value === '' && def.options.length) ctrl.value = def.options[0][0]
        } else {
          ctrl = document.createElement('input')
          ctrl.type = 'text'
          const curRaw = getSettingByPath(settings, def.key)
          ctrl.value = curRaw == null ? '' : String(curRaw)
          if (def.list) {
            const listId = 'svs-config-list-' + def.key
            ctrl.setAttribute('list', listId)
            const dl = document.createElement('datalist')
            dl.id = listId
            for (const v of def.list) {
              const o = document.createElement('option')
              o.value = v
              dl.appendChild(o)
            }
            row.appendChild(dl)
          }
        }
        ctrl.dataset.key = def.key
        row.appendChild(ctrl)
        if (def.note) {
          const n = document.createElement('span')
          n.className = 'config-note'
          n.textContent = def.note
          row.appendChild(n)
        }
        inputs[def.key] = ctrl
        grid.appendChild(row)
      }
      const locked = new Set(Array.isArray(settings.meta?.locked) ? settings.meta.locked : [])
      for (const k of locked) {
        const hit = inputs[k] || Object.entries(inputs).find(([key]) => key.endsWith('.' + k))
        if (hit) {
          const elx = Array.isArray(hit) ? hit[1] : hit
          elx.disabled = true
          elx.title = '系列圣经锁定字段：请在系列层修改'
        }
      }
      // ---- 门开关 -------------------------------------------------------------
      // 每道门一个勾选框。勾选/取消写进 settings.gates.manual（优先级最高，
      // 压过所有 skill 声明）——skill 只能建议，用户永远能一票否决。
      // v1.21：门的清单**只从后端读**（GET /canvas/state 的 gateCatalog）。
      // 这里曾经硬编码过一份 8 道旧门的副本，后端后来加到 10 道（含 capacity / shotTable）
      // 就悄悄漂了——前端显示的门和后端真在跑的门不是一回事。现在前端只渲染，不维护。
      const GATE_LABELS = (Array.isArray(gatePlan?.catalog) ? gatePlan.catalog : [])
        .map((g) => [g.id, g.zh || g.id, g.note || '', g.kind || 'flow', g.default === true])
      const gateManual = { ...((gatePlan && gatePlan.manual) || {}) }
      const gateDirty = {}
      let storyboardSel = null
      let storyboardDirty = false
      if (gatePlan) {
        const sec = document.createElement('div')
        sec.className = 'config-gates'
        const h = document.createElement('h4')
        h.textContent = '门开关'
        sec.appendChild(h)
        const hint = document.createElement('p')
        hint.className = 'form-note'
        const srcLabel = gatePlan.source === 'baseline'
          ? '当前按缺省基线（契约门开 / 流程门关；未采纳任何 skill 声明）'
          : `当前合并自 ${(gatePlan.sources || []).map((x) => x.id).join(' + ') || gatePlan.source}（多份声明冲突时取严格）`
        hint.textContent = `${srcLabel}。这里勾选会写进项目配置，优先级高于所有 skill 声明。`
        sec.appendChild(hint)
        // 分镜模式（v1.23 从配置卡移进门域）：写入 gates.storyboard（manual=true）。
        {
          const row = document.createElement('label')
          row.className = 'config-storyboard-row'
          const lab = document.createElement('span')
          lab.textContent = '分镜模式'
          row.appendChild(lab)
          storyboardSel = document.createElement('select')
          for (const [v, t] of [['text', '文本（默认）'], ['pencil', '文本 + 铅笔图'], ['blockout3d', '文本 + 3D 白模视频']]) {
            const o = document.createElement('option')
            o.value = v
            o.textContent = t
            storyboardSel.appendChild(o)
          }
          storyboardSel.value = gatePlan.storyboard?.mode || 'text'
          storyboardSel.addEventListener('change', () => { storyboardDirty = true })
          row.appendChild(storyboardSel)
          const sub = document.createElement('em')
          sub.textContent = `[门域] 来源：${gatePlan.storyboard?.source || 'default'}${gatePlan.storyboard?.manual ? ' · 用户手动' : ''}；blockout3d 会要求本镜白模视频 + 白模批准`
          row.appendChild(sub)
          sec.appendChild(row)
        }
        if (!GATE_LABELS.length) {
          const none = document.createElement('p')
          none.className = 'form-note'
          none.textContent = '（后端没有下发门清单——请确认插件版本与界面版本一致）'
          sec.appendChild(none)
        }
        for (const [id, label, desc, kind, isDefault] of GATE_LABELS) {
          const row = document.createElement('label')
          row.className = 'config-gate-row'
          const cb = document.createElement('input')
          cb.type = 'checkbox'
          cb.checked = gatePlan.resolved?.[id] === true
          cb.addEventListener('change', () => {
            gateManual[id] = cb.checked
            gateDirty[id] = cb.checked
            // 与声明/画像一致时不写手动值（保持「清除手动」的语义）
            if (gatePlan.resolved?.[id] === cb.checked && (gatePlan.manual || {})[id] === undefined) {
              delete gateManual[id]
              delete gateDirty[id]
            }
          })
          row.appendChild(cb)
          const txt = document.createElement('span')
          txt.textContent = label
          row.appendChild(txt)
          const sub = document.createElement('em')
          // kind 让用户一眼看出"这是能力契约还是某家流程的门"；
          // 缺省开着的门（契约门）额外标出来，避免以为它是可随便关的流程门
          sub.textContent = `${kind === 'contract' ? '[契约门]' : '[流程门]'} ${desc}${isDefault ? '（缺省开）' : ''}`
          row.appendChild(sub)
          sec.appendChild(row)
        }
        dlg.body.appendChild(sec)
      }

      dlg.foot.appendChild(dialogBtn('取消', dlg.close))
      const save = dialogBtn('保存配置', async () => {
        const patch = {}
        for (const def of CONFIG_FIELD_DEFS) {
          const v = String(inputs[def.key].value || '').trim()
          const curRaw = getSettingByPath(settings, def.key)
          const cur = curRaw == null ? '' : String(curRaw)
          if (v !== cur) setPatchByPath(patch, def.key, v)
        }
        if (storyboardDirty && storyboardSel) patch.storyboardMode = storyboardSel.value
        if (Object.keys(gateDirty).length) patch.gateOverrides = gateDirty
        if (!Object.keys(patch).length) {
          dlg.close()
          alertBox('没有改动')
          return
        }
        const flatKeys = Object.keys(patch).flatMap((k) => (k === 'image' || k === 'video')
          ? Object.keys(patch[k]).map((f) => `${k}.${f}`)
          : [k])
        const breaking = flatKeys.filter((k) => CONFIG_BREAKING.has(k))
        const hasArtifacts = (project.nodes || []).some((n) => !n.params?.configCard)
        if (breaking.length && hasArtifacts) {
          const ok = await modal(
            '将改动：' + flatKeys.map((k) => CONFIG_LABELS[k] || k).join(' / ') +
            '\n这会改变后续生成与已有产物的有效性；已出片段不会自动删除。仍然保存？',
            { okText: '仍然保存', cancel: true },
          )
          if (!ok) return
        }
        save.disabled = true
        try {
          await api('/canvas/state', {
            method: 'POST',
            body: JSON.stringify({ patch, expectedRev: settings.configured ? (settings.rev || 0) : undefined }),
          })
          dlg.close()
          await load()
        } catch (e) {
          save.disabled = false
          alertBox('保存失败：' + (e.message || String(e)) + '\n（如果提示配置已被更新，请关闭后刷新再改）')
        }
      }, 'btn-accent')
      dlg.foot.appendChild(save)
    })().catch((e) => alertBox('打开配置失败：' + (e.message || String(e))))
  }


  /** 读取本地文件为 base64 dataURL。 */
  function readFileDataUrl(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader()
      fr.onload = () => resolve(fr.result)
      fr.onerror = () => reject(new Error('读取失败：' + file.name))
      fr.readAsDataURL(file)
    })
  }

  /** 本地文件是不是音频（mime 优先，浏览器对个别扩展名给空 type 时再看扩展名）。 */
  function isAudioFile(file) {
    return /^audio\//i.test(String((file && file.type) || '')) || AUDIO_EXT_RE.test(String((file && file.name) || ''))
  }

  /**
   * 手动添加资产 ①：从本机选图/音频上传 → 画布资产卡。
   * 先选文件，再弹「分组」框（可留空 = 未分组，之后每张卡仍可单独改分组）；
   * 入库保持可选——需要跨会话复用再点卡片上的「入库」。
   */
  async function chooseFilesAndUpload() {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = UPLOAD_ACCEPT
    input.multiple = true
    input.addEventListener('change', async () => {
      const files = Array.from(input.files || [])
      if (!files.length) return
      const okFiles = files.filter((f) => f.size <= UPLOAD_MAX_BYTES)
      const skipped = files.filter((f) => f.size > UPLOAD_MAX_BYTES).map((f) => f.name)
      if (!okFiles.length) {
        alertBox('所选素材均超过 24MB，无法上传。')
        return
      }
      const picked = await pickGroupForUpload(okFiles)
      if (!picked) return // 用户取消

      let reading = []
      for (const f of okFiles) {
        try {
          reading.push({ filename: f.name, dataUrl: await readFileDataUrl(f) })
        } catch (e) {
          skipped.push(f.name + '（' + e.message + '）')
        }
      }
      if (!reading.length) {
        alertBox('没有可上传的素材。')
        return
      }
      try {
        const d = await api('/canvas/upload', {
          method: 'POST',
          body: JSON.stringify({ files: reading, group: picked.group }),
        })
        const added = Array.isArray(d.added) ? d.added : []
        let msg = '已添加 ' + added.length + ' 个素材卡'
        if (added.length) msg += '：' + added.map((x) => x.title).join('、')
        const problems = (d.errors || []).map((e) => (e.filename || '?') + '（' + e.message + '）').concat(skipped)
        if (problems.length) msg += '\n失败 ' + problems.length + ' 项：' + problems.join('；')
        alertBox(msg)
      } catch (e) {
        alertBox('上传失败：' + (e.message || String(e)))
      }
      await load()
    })
    input.click()
  }

  /** 上传前选分组的小对话框：resolve(null)=取消，否则 { group }（''=未分组）。 */
  function pickGroupForUpload(files) {
    const fileNames = files.map((f) => f.name)
    // 纯音频上传默认落到 voice refs（声线参考）；混传时留空，让用户自己决定。
    const audioOnly = files.length > 0 && files.every(isAudioFile)
    return new Promise((resolve) => {
      const dlg = openDialog('上传 ' + fileNames.length + ' 个素材到画布')
      const list = document.createElement('ul')
      list.className = 'file-list'
      for (const n of fileNames.slice(0, 20)) {
        const li = document.createElement('li')
        li.textContent = n
        list.appendChild(li)
      }
      if (fileNames.length > 20) {
        const li = document.createElement('li')
        li.textContent = '…等共 ' + fileNames.length + ' 个'
        list.appendChild(li)
      }
      dlg.body.appendChild(list)

      const lbl = document.createElement('label')
      lbl.className = 'field-label'
      lbl.textContent = '分组（可留空 = 未分组；音频默认归到「' + AUDIO_UPLOAD_GROUP + '」，之后每张卡仍可单独改分组）'
      const groupInput = document.createElement('input')
      groupInput.type = 'text'
      groupInput.setAttribute('list', 'dsh-svs-groups')
      groupInput.placeholder = audioOnly ? AUDIO_UPLOAD_GROUP : '未分组'
      groupInput.value = audioOnly ? AUDIO_UPLOAD_GROUP : ''
      dlg.body.appendChild(lbl)
      dlg.body.appendChild(groupInput)
      const note = document.createElement('p')
      note.className = 'form-note'
      note.textContent = '上传即成为画布上的素材卡：图片可作 ref 参考图，音频可作声线参考；需要跨会话复用时可再点卡上的「入库」。'
      dlg.body.appendChild(note)

      const cancel = dialogBtn('取消', () => { dlg.close(); resolve(null) })
      dlg.foot.appendChild(cancel)
      const go = dialogBtn('上传', () => { dlg.close(); resolve({ group: groupInput.value.trim() }) }, 'btn-accent')
      dlg.foot.appendChild(go)
      groupInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); go.click() }
        if (e.key === 'Escape') cancel.click()
      })
      groupInput.focus()
    })
  }

  /** 编辑 image 资产卡：选一张本地图片替换该节点图片（保留节点 id / 标题 / 分组）。 */
  function replaceImageByUpload(node) {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = UPLOAD_IMAGE_ACCEPT
    input.addEventListener('change', async () => {
      const f = (input.files || [])[0]
      if (!f) return
      if (f.size > UPLOAD_MAX_BYTES) {
        alertBox('图片超过 24MB 上限，请压缩后再试。')
        return
      }
      let dataUrl
      try {
        dataUrl = await readFileDataUrl(f)
      } catch (e) {
        alertBox('读取失败：' + (e.message || String(e)))
        return
      }
      try {
        const d = await api('/canvas/node/replace-image', {
          method: 'POST',
          body: JSON.stringify({ nodeId: node.id, filename: f.name, dataUrl }),
        })
        let msg = '已用本地上传替换「' + (node.title || node.id) + '」的图片'
        if (d.assetIdCleared) {
          msg += '\n该卡此前已入库（' + d.prevAssetId + '），替换后已解除绑定；需要继续跨会话复用请重新点「入库」登记为新版本。'
        }
        alertBox(msg)
      } catch (e) {
        alertBox('替换失败：' + (e.message || String(e)))
      }
      await load()
    })
    input.click()
  }

  /** 手动添加资产 ②：从跨会话资产库带缩略图取用 / 删除。 */
  async function openAssetLibrary() {
    const dlg = openDialog('跨会话资产库 · 点卡片加入画布')
    const body = dlg.body
    const foot = dlg.foot

    async function render() {
      body.innerHTML = ''
      foot.innerHTML = ''
      let assets = []
      try {
        const d = await api('/assets')
        assets = (d && d.assets) || []
      } catch (e) {
        const p = document.createElement('p')
        p.className = 'lib-empty-hint'
        p.textContent = '读取资产库失败：' + (e.message || String(e))
        body.appendChild(p)
        foot.appendChild(dialogBtn('关闭', () => dlg.close()))
        return
      }

      if (!assets.length) {
        const p = document.createElement('p')
        p.className = 'lib-empty-hint'
        p.innerHTML = '资产库还是空的。<br>画布上的图片、视频、音频、文本卡片都能点「入库」登记（选类型 + 填名字：中文 / 英文 / 拼音都可以），<br>之后任意会话都能从这里直接取用到画布；图片类还能直接当 ref 参考图，音频可作声线参考。'
        body.appendChild(p)
        foot.appendChild(dialogBtn('完成', () => dlg.close()))
        return
      }

      const grid = document.createElement('div')
      grid.className = 'asset-grid'
      const sorted = [...assets].sort((a, b) => {
        const ta = ASSET_TYPE_ORDER.indexOf(a.type)
        const tb = ASSET_TYPE_ORDER.indexOf(b.type)
        return (ta < 0 ? 99 : ta) - (tb < 0 ? 99 : tb) || String(a.name || '').localeCompare(String(b.name || ''), 'zh')
      })
      let lastType = ''
      for (const a of sorted) {
        if (a.type !== lastType) {
          lastType = a.type
          const h = document.createElement('div')
          h.className = 'asset-group-title'
          const stateLabel = a.displayState || a.state
          h.textContent = (ASSET_TYPE_LABEL[a.type] || a.type) + ' · ' + (stateLabel && stateLabel !== 'default' ? stateLabel + ' ' : '') + sorted.filter((x) => x.type === a.type).length
          grid.appendChild(h)
        }
        const card = document.createElement('div')
        card.className = 'asset-card'
        card.dataset.assetId = a.id

        const kind = a.kind || (a.type === 'voice' ? 'audio' : 'image')
        const thumb = document.createElement('div')
        thumb.className = 'thumb'
        if (kind === 'text') {
          // 文本资产没有文件：显示正文摘要（取首几行，超出用省略号）
          const pre = document.createElement('div')
          pre.className = 'text-preview'
          const t = String(a.text || '').replace(/\s+/g, ' ').trim()
          pre.textContent = t.length > 180 ? t.slice(0, 180) + '…' : (t || '（空文本）')
          thumb.appendChild(pre)
        } else if (kind === 'audio') {
          // 音频资产（type=voice）：给一个可直接试听的播放器 + 载体角标
          const media = document.createElement('audio')
          media.controls = true
          media.preload = 'metadata'
          media.src = assetMediaUrl(a.id)
          media.onerror = () => {
            media.remove()
            const m = document.createElement('span')
            m.className = 'missing'
            m.textContent = '🎧 音频缺失'
            thumb.appendChild(m)
          }
          thumb.appendChild(media)
          const badge = document.createElement('span')
          badge.className = 'kind-badge'
          badge.textContent = '🎧 音频'
          thumb.appendChild(badge)
        } else {
          const media = kind === 'video' ? document.createElement('video') : document.createElement('img')
          if (kind === 'video') {
            media.muted = true
            media.playsInline = true
            media.preload = 'metadata'
            media.controls = false
          } else {
            media.loading = 'lazy'
          }
          media.alt = a.id || ''
          media.src = assetMediaUrl(a.id)
          media.onerror = () => {
            media.remove()
            const m = document.createElement('span')
            m.className = 'missing'
            m.textContent = kind === 'video' ? '🎬 视频缺失' : '🖼 图缺失'
            thumb.appendChild(m)
          }
          thumb.appendChild(media)
          if (kind === 'video') {
            const badge = document.createElement('span')
            badge.className = 'kind-badge'
            badge.textContent = '🎬 视频'
            thumb.appendChild(badge)
          }
        }
        card.appendChild(thumb)

        const info = document.createElement('div')
        info.className = 'info'
        const tag = document.createElement('span')
        tag.className = 'asset-tag ' + (a.type || '')
        tag.textContent = ASSET_TYPE_LABEL[a.type] || a.type || 'asset'
        info.appendChild(tag)
        const name = document.createElement('div')
        name.className = 'name'
        name.textContent = a.displayName || a.name || a.id
        info.appendChild(name)
        const idLine = document.createElement('div')
        idLine.className = 'id'
        idLine.textContent = a.id
        info.appendChild(idLine)
        card.appendChild(info)

        const acts = document.createElement('div')
        acts.className = 'actions'
        const addBtn = dialogBtn('＋ 加入画布', async () => {
          addBtn.disabled = true
          addBtn.textContent = '添加中…'
          try {
            await api('/assets/to-canvas', { method: 'POST', body: JSON.stringify({ id: a.id }) })
            addBtn.textContent = '已添加 ✓'
          } catch (e) {
            addBtn.textContent = '重试'
            addBtn.disabled = false
            alertBox('添加失败：' + (e.message || String(e)))
          }
        }, 'btn-accent btn-add')
        acts.appendChild(addBtn)

        const renameBtn = dialogBtn('重命名', async () => {
          const form = await assetRenameBox(a)
          if (!form) return
          renameBtn.disabled = true
          renameBtn.textContent = '保存中…'
          try {
            await api('/assets/rename', {
              method: 'POST',
              body: JSON.stringify({ id: a.id, name: form.name }),
            })
            // 只改显示名：id 不变，重渲染库列表就能看到新名字（画布引用不受影响）
            await render()
          } catch (e) {
            renameBtn.textContent = '重命名'
            renameBtn.disabled = false
            alertBox('重命名失败：' + (e.message || String(e)))
          }
        }, 'btn-rename')
        acts.appendChild(renameBtn)

        const delBtn = dialogBtn('删除', async () => {
          const okToDelete = await confirmBox(
            '从资产库删除 ' + a.id + ' ？\n\n' +
            '· 库里的索引会被移除' + (kind === 'text' ? '（文本内容一并删除）' : '，文件同时清理') + '\n' +
            '· 已经取到画布上的卡片**不受影响**（它们各自持有副本）\n' +
            '· Agent 之后不能再引用这个资产 id'
          )
          if (!okToDelete) return
          delBtn.disabled = true
          delBtn.textContent = '删除中…'
          try {
            await api('/assets?id=' + encodeURIComponent(a.id), { method: 'DELETE' })
            await render()
          } catch (e) {
            delBtn.textContent = '重试'
            delBtn.disabled = false
            alertBox('删除失败：' + (e.message || String(e)))
          }
        }, 'btn-danger')
        acts.appendChild(delBtn)
        card.appendChild(acts)
        grid.appendChild(card)
      }
      body.appendChild(grid)
      foot.appendChild(dialogBtn('完成（刷新画布）', () => {
        dlg.close()
        load()
      }, 'btn-accent'))
    }

    await render()
  }

  /**
   * 入库表单：资产类型（下拉，按节点载体收窄）+ 显示名（文本；资产 id 自动生成）。取消返回 null。
   * node 决定可选类型：图片→角色/场景/风格锚点；视频→视频片段；文本/表格→文本。
   */
  function assetRegisterBox(node, defaultName) {
    const kind = NODE_ASSET_KIND[node && node.kind] || 'image'
    return new Promise((resolve) => {
      const host = ensureModalHost()
      host.innerHTML = ''
      host.className = 'svs-modal-host'
      const box = document.createElement('div')
      box.className = 'svs-modal lg'
      const label = (t) => { const l = document.createElement('div'); l.className = 'svs-field-label'; l.textContent = t; return l }

      box.appendChild(label('资产类型（该节点是' + (ASSET_KIND_HINT[kind] || kind) + '）'))
      const typeSel = document.createElement('select')
      typeSel.className = 'svs-field'
      for (const v of (ASSET_TYPES_FOR_KIND[kind] || ['character'])) {
        const o = document.createElement('option')
        o.value = v
        o.textContent = ASSET_TYPE_LABEL[v] || v
        typeSel.appendChild(o)
      }
      box.appendChild(typeSel)

      box.appendChild(label('显示名（支持中文 / 英文 / 拼音，如 小狐狸 / luna；资产 id 自动生成）'))
      const nameInput = document.createElement('input')
      nameInput.type = 'text'
      nameInput.value = String(defaultName || '')
      nameInput.className = 'svs-field'
      box.appendChild(nameInput)

      const hint = document.createElement('p')
      hint.className = 'svs-hint'
      hint.textContent = kind === 'text'
        ? '文本资产存正文（不存文件）；复用时可取回画布当参考，不能作 ref 参考图。'
        : kind === 'video'
          ? '视频资产拷入库；复用时可取回画布当素材，不能作 ref 参考图。'
          : kind === 'audio'
            ? '音频资产存声线参考样本；复用时可取回画布当 audio_ref（声线参考），不能作 ref 参考图。'
            : '图片资产可作 ref 参考图直接驱动生成。'
      box.appendChild(hint)

      const actions = document.createElement('div')
      actions.className = 'svs-modal-actions'
      const close = (val) => { host.remove(); resolve(val) }
      const no = document.createElement('button')
      no.className = 'btn'
      no.textContent = '取消'
      no.onclick = () => close(null)
      actions.appendChild(no)
      const yes = document.createElement('button')
      yes.className = 'btn btn-accent'
      yes.textContent = '入库'
      yes.onclick = () => {
        const name = nameInput.value.trim()
        if (!name) { nameInput.focus(); return }
        close({ type: typeSel.value, name })
      }
      actions.appendChild(yes)
      box.appendChild(actions)
      host.appendChild(box)
      nameInput.focus()
      nameInput.select()
    })
  }

  /**
   * 重命名资产：只改显示名（资产 id 与库文件不变，所有引用都不受影响）。
   * 取消返回 null；确认返回 { name }。
   */
  function assetRenameBox(asset) {
    return new Promise((resolve) => {
      const host = ensureModalHost()
      host.innerHTML = ''
      host.className = 'svs-modal-host'
      const box = document.createElement('div')
      box.className = 'svs-modal lg'
      const label = (t) => { const l = document.createElement('div'); l.className = 'svs-field-label'; l.textContent = t; return l }
      const hint = (t) => { const p = document.createElement('p'); p.className = 'svs-hint'; p.textContent = t; return p }

      const tail = String(asset.id || '').replace(/^char:/, 'character:').split(':').slice(1).join(':').split('/')
      const rawName = String(asset.displayName || asset.name || '').trim()
      const oldName = (rawName && !rawName.includes(':')) ? rawName : (tail[0] || '')

      box.appendChild(label('资产 id（永久不变，所有引用靠它）'))
      box.appendChild(hint(asset.id || ''))
      box.appendChild(label('显示名（支持中文 / 英文 / 拼音，如 小狐狸 / luna）'))
      const nameInput = document.createElement('input')
      nameInput.type = 'text'
      nameInput.value = oldName
      nameInput.className = 'svs-field'
      box.appendChild(nameInput)
      box.appendChild(hint('改名只改显示名，资产 id 不变：所有画布、文本节点与历史对话里的引用继续有效，不会断。同类型内显示名不能重复。'))

      const actions = document.createElement('div')
      actions.className = 'svs-modal-actions'
      const close = (val) => { host.remove(); resolve(val) }
      const no = document.createElement('button')
      no.className = 'btn'
      no.textContent = '取消'
      no.onclick = () => close(null)
      actions.appendChild(no)
      const yes = document.createElement('button')
      yes.className = 'btn btn-accent'
      yes.textContent = '保存'
      const submit = () => {
        const name = nameInput.value.trim()
        if (!name) { nameInput.focus(); return }
        close({ name })
      }
      yes.onclick = submit
      actions.appendChild(yes)
      box.appendChild(actions)
      host.appendChild(box)
      nameInput.focus()
      nameInput.select()
      nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit() })
    })
  }

  function paramsSummary(node) {
    if (!node.params || typeof node.params !== 'object') return ''
    const keys = ['model', 'tier', 'character', 'cardVariant', 'seed', 'width', 'height', 'length', 'steps', 'guidance']
    const parts = keys.filter((k) => node.params[k] !== undefined && node.params[k] !== null)
      .map((k) => k + '=' + node.params[k])
    // 逐镜自检门：镜头卡上直接显示自检状态（⏳ 待自检 / ✅ 通过 / ❌ 未过），
    // 与插件 pre-execute 门读同一份 params.selfCheck。
    const check = node.params.selfCheck
    if (check && typeof check === 'object') {
      const label = check.status === 'pass' ? '✅ 自检通过' : check.status === 'fail' ? '❌ 自检未过' : '⏳ 待自检'
      // 结构化 checks 里失败 / 待人工核的项直接显示在卡片上（与插件门读同一份 params.selfCheck）。
      const failed = check.checks && typeof check.checks === 'object'
        ? Object.entries(check.checks).filter(([, v]) => v === 'fail').map(([k]) => k)
        : []
      const suffix = failed.length ? `（${failed.join('/')}）` : ''
      parts.unshift(label + suffix)
    }
    return parts.join(' · ')
  }

  /** 是否是结构化记录节点（record）。form 只是编辑态，不是类型。 */
  function isEntityNode(node) {
    return node?.kind === 'entity'
  }

  /** 卡片缩略图内容：按 kind 分派。视频**不挂 controls**（419 个播放器会拖垮页面），靠 preload=metadata 取首帧当海报。 */
  function thumbContent(node, prompt) {
    if (node.kind === 'video' && node.media) {
      const v = document.createElement('video')
      v.preload = 'metadata'
      v.muted = true
      v.playsInline = true
      v.src = mediaUrl(node.media)
      return v
    }
    if (node.kind === 'image' && node.media) {
      const img = document.createElement('img')
      img.loading = 'lazy'
      img.decoding = 'async'
      img.src = mediaUrl(node.media)
      img.alt = node.title || ''
      return img
    }
    if (node.kind === 'audio') {
      const d = document.createElement('div')
      d.className = 'audio-ph'
      d.textContent = '🎧'
      return d
    }
    if (node.kind === 'table' && node.content) {
      // 表格给 3×3 预览，比纯文本更容易认出「这是镜头表」
      const wrap = document.createElement('div')
      wrap.className = 'mini-table'
      const table = document.createElement('table')
      const rows = String(node.content).split(/\r?\n/)
        .filter((l) => l.trim().startsWith('|'))
        .filter((l) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(l))
        .slice(0, 3)
      for (const r of rows) {
        const tr = document.createElement('tr')
        for (const c of r.split('|').slice(1, -1).slice(0, 3)) {
          const td = document.createElement('td')
          td.textContent = c.trim()
          tr.appendChild(td)
        }
        table.appendChild(tr)
      }
      wrap.appendChild(table)
      return wrap
    }
    if (node.kind === 'page' || (node.params && (node.params.page || node.params.report))) {
      const rep = reportOfNode(node)
      if (rep && normalizeClientReport(rep).blocks.length) {
        // P2：报告节点显示数据摘要（KPI 前 3 项），不再只显示文件名。
        const pre = document.createElement('div')
        pre.className = 'text-preview report-preview'
        const blocks = normalizeClientReport(rep).blocks
        const metrics = blocks.find((b) => b.type === 'metrics')
        const items = Array.isArray(metrics?.items) ? metrics.items : []
        pre.textContent = items.length
          ? items.slice(0, 3).map((i) => `${i.label} ${i.value}`).join(' · ')
          : String(rep.title || '报告（视图）')
        return pre
      }
      // 嵌入页：缩略图不塞 iframe（小格里没法看），给文件名
      const pre = document.createElement('div')
      pre.className = 'text-preview'
      const file = String(node.params?.page?.file || node.params?.report?.file || '')
      pre.textContent = (file.split('/').pop() || '（页面）')
      return pre
    }
    const thumbKind = viewKindOf(node)
    if (thumbKind === 'segment') {
      const cuts = Array.isArray(node.params?.data?.cuts) ? node.params.data.cuts
        : (Array.isArray(node.params?.values?.cuts) ? node.params.values.cuts : [])
      if (cuts.length) {
        const total = cuts.reduce((n, c) => n + (Number(c.seconds) || 0), 0) || 1
        const strip = document.createElement('div')
        strip.className = 'mini-seg-strip'
        for (const c of cuts.slice(0, 8)) {
          const part = document.createElement('div')
          part.style.flex = String((Number(c.seconds) || 1) / total)
          if (c.picture) { const im = document.createElement('img'); im.loading = 'lazy'; im.src = mediaUrl(c.picture); im.alt = ''; part.appendChild(im) }
          const lab = document.createElement('span'); lab.textContent = `${c.size || ''} ${c.seconds || 0}s`; part.appendChild(lab)
          strip.appendChild(part)
        }
        return strip
      }
    }
    if (thumbKind === 'staging') {
      const places = Array.isArray(node.params?.data?.places) ? node.params.data.places : []
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('class', 'mini-stage')
      svg.setAttribute('viewBox', '0 0 180 76')
      const bg = document.createElementNS(svg.namespaceURI, 'rect')
      bg.setAttribute('x', '6'); bg.setAttribute('y', '6'); bg.setAttribute('width', '168'); bg.setAttribute('height', '64'); bg.setAttribute('rx', '4')
      bg.setAttribute('fill', 'var(--panel-2)'); bg.setAttribute('stroke', 'var(--border)'); svg.appendChild(bg)
      places.filter((p) => p.present !== false).slice(0, 6).forEach((p, i) => {
        const c = document.createElementNS(svg.namespaceURI, 'circle')
        c.setAttribute('cx', String(28 + i * 24)); c.setAttribute('cy', String(38 - (i % 2) * 10)); c.setAttribute('r', '6')
        c.setAttribute('fill', i === 0 ? 'var(--accent-ink)' : 'var(--accent)')
        svg.appendChild(c)
      })
      return svg
    }
    if (thumbKind === 'script') {
      const flow = Array.isArray(node.params?.values?.flow) ? node.params.values.flow : []
      const pre = document.createElement('div')
      pre.className = 'text-preview'
      pre.textContent = flow.slice(0, 4).map((x) => x.line ? `【${x.speaker || ''}】${String(x.line).slice(0, 16)}` : `（${String(x.action || '').slice(0, 16)}）`).join('\n') || '（空场次）'
      return pre
    }
    if (thumbKind === 'character') {
      const pre = document.createElement('div')
      pre.className = 'text-preview'
      pre.textContent = String(node.params?.values?.oneLiner || node.params?.values?.['persona.appearance'] || '（空角色）').slice(0, 90)
      return pre
    }
    if (isEntityNode(node)) {
      // 字段卡：缩略图拿前几个字段的可读值，比一行「（空）」好认
      const pre = document.createElement('div')
      pre.className = 'text-preview'
      const fields = Array.isArray(node.params?.fields) ? node.params.fields : []
      const lines = []
      for (const f of fields) {
        if (lines.length >= 4) break
        const type = String(f.type || '')
        if (type === 'list' || type === 'derived' || type === 'media' || type === 'mediaList' || type === 'refMedia') continue
        const v = fieldRawValue(node, f.key)
        const t = Array.isArray(v)
          ? v.length + ' 项'
          : fieldText(v).replace(/\s+/g, ' ').trim()
        if (t) lines.push((f.label || f.key || '') + '：' + t.slice(0, 60))
      }
      pre.textContent = lines.join('\n') || node.content || '（空字段卡）'
      return pre
    }
    const pre = document.createElement('div')
    pre.className = 'text-preview'
    const text = prompt || node.content || ''
    pre.textContent = String(text).replace(/\s+/g, ' ').trim().slice(0, 220) || '（空）'
    return pre
  }

  const KIND_ICON = { image: '🖼', video: '🎬', audio: '🎧', text: '📄', table: '📊', entity: '🧾', page: '🖥' }

  /** 卡片墙 / 单行横滑用的小卡：缩略图 + 标题 + 角标 + 提示词摘要。点开进详情。 */
  function nodeThumb(node, promptIndex) {
    const prompt = promptForNode(node, promptIndex)
    const card = document.createElement('div')
    card.className = 'node-thumb'
    card.dataset.nodeId = node.id
    const lane = nodeLane(node)
    // P0：依赖图状态（stale/blocked）落到卡片 class，供角标与「只看失效」筛选用。
    const gs = graphByNode.get(node.id)
    card.classList.add('gs-' + (gs?.status || 'ready'))
    if (lane === 'discard') card.classList.add('deprecated')
    if (node.params && node.params.configCard) card.classList.add('config')

    const thumb = document.createElement('div')
    thumb.className = 'thumb'
    let cardSubtitle = ''
    const cardCfg = nodeCardOf(node)
    let rawCover = cardCfg && cardCfg.type === 'mediaCover' ? fieldRawValue(node, cardCfg.field) : undefined
    // refMedia：封面字段存的是产物节点 id —— 缩略图要跟随到产物节点自己的媒体。
    if (cardCfg?.type === 'mediaCover' && typeof rawCover === 'string' && rawCover.trim()) {
      const coverField = (node.params?.fields || []).find((f) => f.key === cardCfg.field)
      if (coverField && String(coverField.type) === 'refMedia') {
        const resolved = resolveRefMedia(rawCover.trim(), node)
        rawCover = resolved.file ? { file: resolved.file } : undefined
      }
    }
    const coverItems = Array.isArray(rawCover)
      ? rawCover
      : (rawCover === undefined || rawCover === null || rawCover === ''
          ? []
          : [typeof rawCover === 'string' ? { file: rawCover } : rawCover])
    const cover = coverItems.length
      ? (coverItems.find((item) => galleryWhenMatches(cardCfg.coverWhen, item)) || coverItems[0])
      : null
    if (cardCfg && cardCfg.type === 'mediaCover' && cover && cover.file) {
      if (viewKindOf(node) === 'gallery' && coverItems.length > 1) {
        const mini = document.createElement('div')
        mini.className = 'mini4'
        for (const it of coverItems.slice(0, 4)) {
          if (!it?.file) continue
          const im = document.createElement('img')
          im.loading = 'lazy'; im.src = mediaUrl(it.file); im.alt = it.label || ''
          mini.appendChild(im)
        }
        thumb.appendChild(mini)
      } else {
        const img = document.createElement('img')
        img.className = 'thumb-cover'
        img.src = mediaUrl(cover.file)
        img.alt = node.title || ''
        img.loading = 'lazy'
        thumb.appendChild(img)
      }
      const vars = {
        ...cover,
        count: Array.isArray(coverItems) ? coverItems.length : 0,
        coverLabel: cover.label || cover.view || '',
        coverView: cover.view || '',
        coverCurrent: cover.current ?? '',
        coverConfirmed: Boolean(cover.confirmed),
      }
      for (const badge of Array.isArray(cardCfg.badges) ? cardCfg.badges : []) {
        if (!galleryWhenMatches(badge.when, vars)) continue
        const b = document.createElement('span')
        b.className = 'thumb-badge' + (badge.tone ? ' ' + badge.tone : '')
        b.textContent = badge.text || ''
        thumb.appendChild(b)
      }
      if (cardCfg.subtitle) cardSubtitle = interpolateTemplate(cardCfg.subtitle, vars)
    } else {
      thumb.appendChild(thumbContent(node, prompt))
    }

    const vk = viewKindOf(node)
    const typeBadge = document.createElement('span')
    typeBadge.className = 'thumb-type'
    typeBadge.textContent = VIEW_LABELS[vk] || node.kind || 'text'
    thumb.appendChild(typeBadge)
    const st = (graphByNode.get(node.id) || {}).status || (node.status === 'ready' ? 'ready' : 'stale')
    const statusBadge = document.createElement('span')
    statusBadge.className = 'thumb-status ' + (st === 'ready' ? 'ok' : 'warn')
    statusBadge.textContent = st === 'ready' ? '就绪' : (st === 'blocked' ? '上游待重建' : '需处理')
    thumb.appendChild(statusBadge)
    const kind = document.createElement('span')
    kind.className = 'kind-badge'
    kind.textContent = (KIND_ICON[node.kind] || '📄') + ' ' + (node.kind || 'text')
    thumb.appendChild(kind)

    const secs = node.params && node.params.fps && node.params.length
      ? +(node.params.length / node.params.fps).toFixed(1)
      : (node.params && node.params.duration) || null
    if (secs && (node.kind === 'video' || node.kind === 'audio')) {
      const dur = document.createElement('span')
      dur.className = 'dur-badge'
      dur.textContent = secs + 's'
      thumb.appendChild(dur)
    }
    // D10：参考数量角标（不铺缩略图，只给计数，点开详情看）
    const refCount = refsCountOf(node)
    if (refCount > 0 && (node.kind === 'image' || node.kind === 'video')) {
      const rb = document.createElement('span')
      rb.className = 'ref-badge' + (node.params?.recipeDirty ? ' dirty' : '')
      rb.textContent = '🔗' + refCount
      rb.title = `本产物用了 ${refCount} 条参考` + (node.params?.recipeDirty ? '\n参考已改，产物还是按旧参考生成的（点抽卡重生成）' : '')
      thumb.appendChild(rb)
    }
    card.appendChild(thumb)

    const info = document.createElement('div')
    info.className = 'info'
    const name = document.createElement('div')
    name.className = 'name'
    name.textContent = node.title || '(无标题)'
    info.appendChild(name)
    if (cardSubtitle) {
      const sub = document.createElement('div')
      sub.className = 'card-subtitle'
      sub.textContent = cardSubtitle
      info.appendChild(sub)
    }

    const tags = []
    if (node.params && node.params.configCard) tags.push(['⚙ 配置卡', 'ok'])
    if (lane === 'discard') tags.push(['回收站', 'warn'])
    if (node.params && node.params.assetId) tags.push(['已入库', 'ok'])
    if (node.status && node.status !== 'ready') tags.push([node.status, 'warn'])
    if (gs && gs.status && gs.status !== 'ready') {
      const label = gs.status === 'blocked' ? '↑ 上游待重建' : gs.status === 'unknown' ? '? 未知（无构建记录）' : '✗ 已失效'
      tags.push([label, 'warn'])
    }
    if (gs?.promptReview) tags.push(['⚠ 上游已变', 'warn'])
    if (node.params && node.params.width && node.params.height) {
      tags.push([node.params.width + '×' + node.params.height, ''])
    }
    if (node.params && node.params.length) tags.push([node.params.length + ' 帧', ''])
    if (tags.length) {
      const row = document.createElement('div')
      row.className = 'tags'
      for (const [text, cls] of tags) {
        const t = document.createElement('span')
        t.className = 'tag' + (cls ? ' ' + cls : '')
        t.textContent = text
        row.appendChild(t)
      }
      info.appendChild(row)
    }
    card.appendChild(info)

    const g = graphByNode.get(node.id) || {}
    const foot = document.createElement('div')
    foot.className = 'card-foot'
    const up = Array.isArray(g.upstream) ? g.upstream.length : 0
    const down = Array.isArray(g.downstream) ? g.downstream.length : 0
    foot.innerHTML = `<span>输入 ${up}</span><span>下游 ${down}</span><span class="r">${escapeHtml(node.kind || 'text')}</span>`
    card.appendChild(foot)

    if (prompt) {
      const strip = document.createElement('div')
      strip.className = 'prompt-strip'
      const b = document.createElement('b')
      b.textContent = '📝 提示词 '
      strip.appendChild(b)
      strip.appendChild(document.createTextNode(String(prompt).replace(/\s+/g, ' ').slice(0, 120) + '…'))
      card.appendChild(strip)
    }

    card.onclick = () => openNodeDetail(node, promptIndex)
    // 原型卡片的键盘/悬停交互：整卡可聚焦，Enter/Space 打开；悬停高亮上下游。
    card.tabIndex = 0
    card.setAttribute('role', 'button')
    card.setAttribute('aria-label', `${node.title || ''}，${VIEW_LABELS[vk] || node.kind || ''}`)
    card.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openNodeDetail(node, promptIndex) }
    }
    card.onmouseenter = () => cardFocusOn(node.id)
    card.onmouseleave = () => cardFocusOff()
    return card
  }

  function cardFocusOff() {
    for (const el of document.querySelectorAll('.node-thumb.focused, .node-thumb.rel-up, .node-thumb.rel-down')) {
      el.classList.remove('focused', 'rel-up', 'rel-down')
    }
  }

  function cardFocusOn(id) {
    cardFocusOff()
    const g = graphByNode.get(id) || {}
    const up = new Set((Array.isArray(g.upstream) ? g.upstream : []).map((e) => e.from))
    const down = new Set(Array.isArray(g.downstream) ? g.downstream : [])
    for (const el of document.querySelectorAll('.node-thumb')) {
      const nid = el.dataset.nodeId
      if (nid === id) el.classList.add('focused')
      else if (up.has(nid)) el.classList.add('rel-up')
      else if (down.has(nid)) el.classList.add('rel-down')
    }
  }

  /**
   * 详情遮罩：**内容就是原来那张全宽卡片**（nodeCard），所以编辑 / 入库 / 重做 / 下载
   * 全部原样可用，不存在两套渲染路径。提示词作为附加块挂在下面。
   */
  /** 详情弹窗：把卡片内的模式栏/动作栏移到弹窗底部悬浮区；关闭靠右上角 X / Esc。 */
  function syncDetailActions(card) {
    const dlg = card?.closest?.('.detail-dialog')
    if (!dlg) return
    const host = dlg.querySelector('.detail-actions')
    if (!host) return
    const detailNode = (currentProject?.nodes || []).find((n) => n.id === card.dataset.nodeId)
    const isGallery = Boolean(detailNode && viewKindOf(detailNode) === 'gallery')
    if (isGallery) {
      // 图集正文有 确定/重出/编辑/下载全部；footer 保留 编辑/AI 修改 + ⋯。
      const foot = dlg.querySelector('.dialog-actions')
      if (foot) foot.style.display = ''
    }
    // 模式栏第一次 sync 后会被搬到 footer，后续 render/sync 要在 host 里找回来。
    const mode = card.querySelector('.form-mode-actions') || host.querySelector('.form-mode-actions')
    const actions = card.querySelector('.node-actions')
    // 第一次 sync 后按钮会被搬进 footer/菜单；cache 住引用，后续 mount（主题异步重挂）不能丢。
    const liveButtons = actions ? [...actions.querySelectorAll('button')] : []
    const actionButtons = liveButtons.length ? liveButtons : (card.__dshNodeActionButtons || [])
    if (liveButtons.length) card.__dshNodeActionButtons = liveButtons
    // 主题自建动作（如分镜段的 校验契约/上下文/生成片段）也交给 footer；
    // 按钮搬走后容器同样隐藏，后续 sync 用缓存找回按钮。
    const themeActions = card.querySelector('.theme-actions')
    const liveThemeButtons = themeActions ? [...themeActions.querySelectorAll('button')] : []
    const themeButtons = liveThemeButtons.length ? liveThemeButtons : (card.__dshThemeActionButtons || [])
    if (liveThemeButtons.length) card.__dshThemeActionButtons = liveThemeButtons
    // 按钮搬走后空容器还带着 border-top/padding，会在 footer 上方留一条空白；隐藏它。
    if (actions) actions.style.display = 'none'
    if (themeActions) themeActions.style.display = 'none'
    host.replaceChildren()

    // footer 左：编辑 / 保存 / 取消 + AI 修改（固定位置）
    const left = document.createElement('div')
    left.className = 'detail-a-actions'
    if (mode) left.appendChild(mode)
    const ai = actionButtons.find((b) => b.textContent.trim() === 'AI 修改')
    if (ai) left.appendChild(ai)
    host.appendChild(left)

    // footer 右：一个主操作 + ⋯ 菜单（其余全部收进去）
    const right = document.createElement('div')
    right.className = 'detail-b-actions'
    const all = isGallery ? actionButtons.filter((b) => b.dataset.act !== 'b1') : [...actionButtons, ...themeButtons]
    const primary = isGallery ? all.filter((b) => b.dataset.act === 'b2') : all.filter((b) => b.dataset.act === 'generate' || b.dataset.act === 'b1' || b.dataset.act === 'b2')
    const low = all.filter((b) => !['generate', 'b1', 'b2'].includes(b.dataset.act) && b.textContent.trim() !== 'AI 修改')
    const MAX_PRIMARY = 3
    const visiblePrimary = primary.slice(0, MAX_PRIMARY)
    const overflowPrimary = primary.slice(MAX_PRIMARY)
    const seen = new Set()
    const lowUnique = low.filter((b) => {
      const t = b.textContent.trim()
      if (seen.has(t)) return false
      seen.add(t)
      return true
    })
    for (const b of visiblePrimary) right.appendChild(b)
    const menuItems = [...overflowPrimary, ...lowUnique]
    if (menuItems.length) {
      const wrap = document.createElement('div')
      wrap.className = 'detail-node-menu-wrap'
      const trigger = document.createElement('button')
      trigger.className = 'btn detail-node-menu-btn'
      trigger.type = 'button'
      trigger.textContent = '⋯'
      trigger.title = '更多操作'
      const menu = document.createElement('div')
      menu.className = 'detail-node-menu'
      menu.setAttribute('role', 'menu')
      for (const b of menuItems) {
        const destructive = /回收站|删除/.test(b.textContent)
        if (destructive && menu.childNodes.length) {
          const sep = document.createElement('div')
          sep.className = 'detail-node-menu-sep'
          menu.appendChild(sep)
        }
        menu.appendChild(b)
      }
      trigger.onclick = (e) => {
        e.stopPropagation()
        menu.classList.toggle('open')
      }
      wrap.append(trigger, menu)
      right.appendChild(wrap)
      if (!window.__dshDetailMenuBound) {
        window.__dshDetailMenuBound = true
        document.addEventListener('click', () => document.querySelectorAll('.detail-node-menu.open').forEach((m) => m.classList.remove('open')))
      }
    }
    const spacer = document.createElement('span')
    spacer.className = 'spacer'
    host.append(spacer, right)
  }

  /** 详情页的类型分发（P2）：report / segment / gallery / media / text / entity。 */
  let detailBackTarget = null
  let currentDetailNodeId = null

  const VIEW_LABELS = {
    style: '画风', episode: '集卡', character: '角色设定', gallery: '参考图集',
    scene: '场景卡', prop: '道具卡', script: '场次卡', staging: '站位卡',
    segment: '分镜段', keyframe: '关键帧', clip: '片段', report: '报告',
    doc: '文档', config: '配置', text: '文本', generic: '记录',
  }

  /**
   * 详情「视图类型」（14+generic）。它不是存储 kind，而是 UI 分类：
   * 显式 `params.view.kind` 优先；旧数据按 theme / assetType / assetKind / source.dataset 派生。
   */
  function viewKindOf(node) {
    const explicit = String(node?.params?.view?.kind || '').trim()
    if (explicit) return explicit
    if (reportOfNode(node)) return 'report'
    const theme = String(node?.params?.view?.theme || '')
    if (/stage$/.test(theme)) return 'staging'
    if (/segment$/.test(theme)) return 'segment'
    if (node?.params?.layout === 'segment' || Array.isArray(node?.params?.data?.cuts) || Array.isArray(node?.params?.values?.cuts)) return 'segment'
    const meta = node?.params?.meta || {}
    if (meta.assetType === 'character-refs' || String(node?.params?.layout || '') === 'gallery'
      || (Array.isArray(node?.params?.values?.views) && node.params.values.views.length)) return 'gallery'
    if (meta.assetKind === 'scene') return 'scene'
    if (meta.assetKind === 'prop') return 'prop'
    const ds = String(node?.params?.source?.dataset || '')
    if (ds === 'style') return 'style'
    if (ds === 'outline') return 'episode'
    if (ds === 'cast') return 'character'
    if (ds === 'script') return 'script'
    if (node?.params?.configCard) return 'config'
    if (node?.kind === 'image') return 'keyframe'
    if (node?.kind === 'video') return 'clip'
    if (node?.kind === 'audio') return 'media'
    if (node?.kind === 'text' || node?.kind === 'table') return 'text'
    return 'generic'
  }

  /** 详情头部条：类型、状态、数据来源、输入/下游数——先回答「这是什么」。 */
  function appendDetailHeader(host, node) {
    const kind = viewKindOf(node)
    const meta = node.params?.meta || {}
    const src = node.params?.source || {}
    const g = graphByNode.get(node.id) || {}
    const up = Array.isArray(g.upstream) ? g.upstream.length : 0
    const down = Array.isArray(g.downstream) ? g.downstream.length : 0
    const box = document.createElement('div')
    box.className = 'dv-head'
    const left = document.createElement('div')
    left.className = 'dv-head-left'
    const t = document.createElement('span')
    t.className = 'dv-kind'
    t.textContent = VIEW_LABELS[kind] || kind
    const st = document.createElement('span')
    st.className = 'status ' + (node.params?.deprecated ? 'deprecated' : (node.status || 'ready'))
    st.textContent = node.params?.deprecated ? '回收站' : (node.status || 'ready')
    left.append(t, st)
    if (detailBackTarget) {
      const back = document.createElement('button')
      back.className = 'btn small dv-back'; back.type = 'button'; back.textContent = '← 返回'
      back.onclick = () => {
        const id = detailBackTarget
        detailBackTarget = null
        closeNodeDetail()
        const prev = (currentProject?.nodes || []).find((n) => n.id === id)
        if (prev) setTimeout(() => openNodeDetail(prev), 0)
      }
      left.appendChild(back)
    }
    const right = document.createElement('div')
    right.className = 'dv-head-right'
    const info = []
    // 去重：assetType 与 dataset 同名时只显示一次（如 character-refs）。
    const assetLabel = meta.assetType || meta.assetKind || ''
    if (assetLabel && !String(src.dataset || '').startsWith(assetLabel)) info.push(assetLabel)
    if (src.dataset) info.push(src.path ? `${src.dataset} › ${src.path}` : String(src.dataset))
    info.push(`输入 ${up} · 下游 ${down}`)
    for (const line of info) {
      const s = document.createElement('span')
      s.className = 'dv-head-item'
      s.textContent = line
      right.appendChild(s)
    }
    box.append(left, right)
    const h = document.createElement('div')
    h.className = 'dv-head-title'
    h.textContent = node.title || '(无标题)'
    box.appendChild(h)
    host.appendChild(box)
  }

  /** 从当前详情跳到另一个节点的详情（先关旧弹窗，避免叠层）。 */
  function openOtherNode(target) {
    if (!target) return
    detailBackTarget = currentDetailNodeId
    closeNodeDetail()
    locateNode(target.id)
    setTimeout(() => openNodeDetail(target, undefined, { keepBack: true }), 0)
  }

  /** 关键帧专属动作：下载、打开所属段、按 cut 重抽。 */
  function appendKeyframeActions(body, node) {
    const meta = node.params?.meta || {}
    const bar = document.createElement('div')
    bar.className = 'dv-actions'
    if (node.media) {
      const a = document.createElement('a')
      a.className = 'btn'
      a.href = mediaUrl(node.media)
      a.download = ''
      a.textContent = '下载原图'
      bar.appendChild(a)
    }
    const seg = (currentProject?.nodes || []).find((n) => n.id === meta.segmentId)
      || (currentProject?.nodes || []).find((n) => String(n.title || '').startsWith(String(meta.segmentId || '')))
    if (seg) {
      const open = document.createElement('button')
      open.className = 'btn'; open.type = 'button'; open.textContent = '打开所属段'
      open.onclick = () => openOtherNode(seg)
      bar.appendChild(open)
      if (String(meta.segmentId || '')) {
      const last = document.createElement('button')
      last.className = 'btn'; last.type = 'button'; last.textContent = '设为片段尾帧'
      last.onclick = () => askAi(`请把画布关键帧 ${node.id}（${node.title || ''}）设为分镜段 ${meta.segmentId} 的尾帧：用 extract_frame 抽这一帧，再按插件契约传 last_frame_node 重渲对应片段；先说明会改哪个节点。`)
      bar.appendChild(last)
    }
    if (Number.isFinite(Number(meta.cutIndex))) {
        const regen = document.createElement('button')
        regen.className = 'btn'; regen.type = 'button'; regen.textContent = '重抽这一帧'
        regen.onclick = async () => {
          regen.disabled = true; regen.textContent = '抽卡中…'
          try {
            await api('/canvas/node/' + encodeURIComponent(seg.id) + '/cut-image', {
              method: 'POST',
              body: JSON.stringify({ prompt: node.params?.prompt || node.params?.values?.prompt || '', targetPath: `cuts.${Number(meta.cutIndex)}.picture`, refs: [] }),
            })
            closeNodeDetail(); await load()
          } catch (e) { regen.disabled = false; regen.textContent = '重抽这一帧'; alertBox('重抽失败：' + (e.message || e)) }
        }
        bar.appendChild(regen)
      }
    }
    if (bar.childNodes.length) body.appendChild(bar)
  }

  /** 画风样片：找同项目的两张样片节点嵌进详情，并提供出样片入口。 */
  function appendStyleSamples(body, node) {
    const samples = (currentProject?.nodes || []).filter((n) => n.kind === 'image'
      && (n.params?.meta?.styleSample || /^画风样片 · (场景|角色)$/.test(String(n.title || ''))))
    const box = document.createElement('section')
    box.className = 'dv-sec'
    const h = document.createElement('div')
    h.className = 'dv-sec-title'
    h.textContent = '样片'
    box.appendChild(h)
    if (samples.length) {
      const grid = document.createElement('div')
      grid.className = 'dv-samples'
      for (const sample of samples.slice(0, 2)) {
        const fig = document.createElement('figure')
        fig.className = 'dv-sample'
        if (sample.media) {
          const img = document.createElement('img')
          img.src = mediaUrl(sample.media)
          img.alt = sample.title || ''
          img.loading = 'lazy'
          img.onclick = () => openImageLightbox(img.src, img.alt)
          fig.appendChild(img)
        }
        const cap = document.createElement('figcaption')
        const kind = sample.params?.meta?.styleSample === 'character' ? '人物样片' : '场景样片'
        const w = Number(sample.params?.width) || 0
        const h = Number(sample.params?.height) || 0
        const ratio = w && h ? `${Math.round(w / h * 100) / 100 >= 1.7 ? '16:9' : (w > h ? '3:2' : '9:16')}` : ''
        const left = document.createElement('span')
        left.textContent = kind
        const right = document.createElement('span')
        right.textContent = ratio
        cap.append(left, right)
        fig.appendChild(cap)
        grid.appendChild(fig)
      }
      box.appendChild(grid)
    } else {
      const hint = document.createElement('div')
      hint.className = 'dv-empty'
      hint.textContent = '还没有样片。出两张，确认画风后再锁定。'
      box.appendChild(hint)
    }
    const bar = document.createElement('div')
    bar.className = 'dv-actions'
    const btn = document.createElement('button')
    btn.className = 'btn'; btn.type = 'button'; btn.textContent = '用这版画风出两张样片'
    btn.onclick = () => askAi(`请用画布「${node.title || '项目画风'}」当前提示词出两张样片（一张场景、一张角色），先说明会落到哪个节点。`)
    bar.appendChild(btn)
    box.appendChild(bar)
    body.appendChild(box)
  }



  /** 卡片类型的专属附加：角色→打开图集；场景→重复图告警/复制提示词/用于站位；道具→打开原图。 */
  function appendEntityExtras(body, node, kind) {
    const values = node.params?.values || {}
    if (kind === 'style') {
      appendStyleSamples(body, node)
      return
    }
    if (kind === 'episode') {
      // 不提供「重写本集」：它与通用「AI 修改」重叠，统一走 AI 修改。
      const ep = (String(node.title || '').match(/EP0?(\d+)/) || [])[1]
      const scripts = (currentProject?.nodes || []).filter((n) => n.params?.view?.theme === 'novel-script/script'
        && (String(n.params?.meta?.episode || '') === String(ep || '')
          || (ep && String(n.title || '').startsWith('EP0' + ep))))
      if (scripts.length) {
        // 有剧本场次卡：替换掉大纲回退的场次展示（本集资产仍保留）。
        const sec = document.createElement('section')
        sec.className = 'dv-sec'
        const h = document.createElement('div')
        h.className = 'dv-sec-title'
        h.textContent = '本集场次'
        const em = document.createElement('em')
        em.className = 'dv-sec-hint'
        em.textContent = '来自剧本场次卡，点击跳转'
        h.appendChild(em)
        sec.appendChild(h)
        const wrap = document.createElement('div')
        wrap.className = 'dv-chips'
        for (const sc of scripts) {
          const b = document.createElement('button')
          b.className = 'dv-chip on'
          b.type = 'button'
          b.textContent = sc.title || '场次'
          b.onclick = () => openOtherNode(sc)
          wrap.appendChild(b)
        }
        sec.appendChild(wrap)
        body.appendChild(sec)
      }
      return
    }
    if (kind === 'character') {
      const name = node.params?.meta?.character || String(node.title || '').replace(/\s*角色设定$/, '')
      const gallery = (currentProject?.nodes || []).find((n) => n.params?.meta?.assetType === 'character-refs'
        && (n.params?.meta?.character === name || String(n.title || '').startsWith(name)))
      if (gallery) {
        const sec = document.createElement('section')
        sec.className = 'dv-sec'
        const h = document.createElement('div')
        h.className = 'dv-sec-title'
        h.textContent = '参考图集'
        sec.appendChild(h)
        const views = Array.isArray(gallery.params?.values?.views) ? gallery.params.values.views : []
        const anchor = views.find((v) => v.view === 'front-full')
        const wrap = document.createElement('div')
        wrap.className = 'dv-chips'
        const count = document.createElement('span')
        count.className = 'dv-chip'; count.textContent = `${views.length} 视图`
        const status = document.createElement('span')
        status.className = 'dv-chip' + (anchor?.confirmed ? ' on' : '')
        status.textContent = anchor?.confirmed ? '锚点已确认' : '锚点待确认'
        const open = document.createElement('button')
        open.className = 'dv-chip'
        open.type = 'button'; open.textContent = '打开参考图集'
        open.onclick = () => openOtherNode(gallery)
        wrap.append(count, status, open)
        sec.appendChild(wrap)
        body.appendChild(sec)
      }
      const sheet = (node.params?.fields || []).find((f) => f.key === 'sheet')
      const note = document.createElement('div')
      note.className = 'dv-note'
      note.textContent = sheet?.type === 'refMedia'
        ? (node.params?.values?.sheet
          ? '设定图 = 引用参考图集产物：角色图统一由 character-refs 生成，本卡不再单独出图。'
          : '设定图由 character-refs 生成参考图集后引用到本卡；角色卡本身不出图。')
        : '设定图是本卡的媒体字段。'
      body.appendChild(note)
      return
    }
    if (kind !== 'scene' && kind !== 'prop') return
    const field = (node.params?.fields || []).find((f) => f.type === 'refMedia' && f.key === 'image')
    const raw = field ? String(fieldRawValue(node, field.key) || '') : ''
    const target = (currentProject?.nodes || []).find((n) => n.id === raw)
      || (currentProject?.nodes || []).find((n) => n.media && String(n.media).split('/').pop() === String(raw).split('/').pop())
    const bar = document.createElement('div')
    bar.className = 'dv-actions'
    if (target?.media) {
      const base = String(target.media).split('/').pop()
      const dups = (currentProject?.nodes || []).filter((n) => n.kind === 'image' && n.media && String(n.media).split('/').pop() === base && n.id !== target.id)
      if (dups.length) {
        const warn = document.createElement('div')
        warn.className = 'dv-banner warn'
        warn.textContent = `同一张图另有 ${dups.length} 个 image 节点副本；改图/批准前先确认用哪份。`
        body.insertBefore(warn, body.firstChild)
      }
      const open = document.createElement('button')
      open.className = 'btn'; open.type = 'button'; open.textContent = '打开原图'
      open.onclick = () => openOtherNode(target)
      bar.appendChild(open)
      const a = document.createElement('a')
      a.className = 'btn'; a.href = mediaUrl(target.media); a.download = ''; a.textContent = '下载原图'
      bar.appendChild(a)
    }
    if (target && Array.isArray(target.params?.versions) && target.params.versions.length) {
      const bar = document.createElement('div')
      bar.className = 'version-bar'
      const label = document.createElement('span')
      label.className = 'version-label'; label.textContent = '版本'
      const sel = document.createElement('select')
      sel.className = 'version-select'
      for (const v of target.params.versions) {
        const o = document.createElement('option')
        o.value = String(v.v)
        o.textContent = 'v' + v.v + (Number(v.v) === Number(target.params?.currentVersion) ? '（当前）' : '')
        if (Number(v.v) === Number(target.params?.currentVersion)) o.selected = true
        sel.appendChild(o)
      }
      if (target.params.versions.length < 2) sel.disabled = true
      sel.onchange = async () => {
        sel.disabled = true
        try {
          const r = await api('/canvas/node/' + encodeURIComponent(target.id) + '/version', { method: 'POST', body: JSON.stringify({ v: Number(sel.value) }) })
          const img = body.querySelector('.dv-media img')
          if (img && r?.node?.media) img.src = mediaUrl(r.node.media)
        } catch (e) { alertBox('切换版本失败：' + (e.message || String(e))) } finally { sel.disabled = false }
      }
      bar.append(label, sel)
      const tip = document.createElement('span'); tip.className = 'version-tip'; tip.textContent = '切版本只换画面，不重新生成'
      bar.appendChild(tip)
      const fig = body.querySelector('.dv-media')
      if (fig) fig.after(bar); else body.prepend(bar)
    }
    if (values.prompt) {
      const copy = document.createElement('button')
      copy.className = 'btn'; copy.type = 'button'; copy.textContent = '复制提示词'
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(String(values.prompt)); copy.textContent = '已复制' } catch { alertBox('复制失败：浏览器拒绝了剪贴板权限') }
      }
      bar.appendChild(copy)
    }
    if (kind === 'scene') {
      const staging = (currentProject?.nodes || []).find((n) => n.params?.view?.theme === 'novel-staging/stage'
        && String(n.params?.data?.scene?.sceneId || '') === String(values.space?.sceneId || ''))
      if (staging) {
        const b = document.createElement('button')
        b.className = 'btn'; b.type = 'button'; b.textContent = '用于站位'
        b.onclick = () => openOtherNode(staging)
        bar.appendChild(b)
      }
    }
    if (bar.childNodes.length) body.appendChild(bar)
  }

  function appendDocReader(body, node) {
    const text = String(node.content || node.params?.data?.text || '')
    const box = document.createElement('div')
    box.className = 'dv-doc'
    box.textContent = text || '（空文档）'
    body.appendChild(box)
    const bar = document.createElement('div')
    bar.className = 'dv-actions'
    const copy = document.createElement('button')
    copy.className = 'btn'; copy.type = 'button'; copy.textContent = '复制全文'
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(text); copy.textContent = '已复制' } catch { alertBox('复制失败：浏览器拒绝了剪贴板权限') }
    }
    bar.appendChild(copy); body.appendChild(bar)
  }

  function appendConfigView(body, node) {
    const box = document.createElement('div')
    box.className = 'dv-config'
    const raw = String(node.content || '')
    let json = null
    try { json = JSON.parse(raw) } catch { json = null }
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      const dl = document.createElement('dl')
      dl.className = 'dv-kv'
      for (const [k, v] of Object.entries(json)) {
        const dt = document.createElement('dt'); dt.textContent = k
        const dd = document.createElement('dd')
        dd.textContent = v === null || v === undefined ? '—' : (typeof v === 'object' ? JSON.stringify(v) : String(v))
        dl.append(dt, dd)
      }
      box.appendChild(dl)
    } else {
      const pre = document.createElement('pre')
      pre.textContent = raw || '（配置卡内容由系统维护）'
      box.appendChild(pre)
    }
    const btn = document.createElement('button')
    btn.className = 'btn'
    btn.type = 'button'
    btn.textContent = '打开配置面板'
    btn.onclick = () => openConfigPanel()
    box.appendChild(btn)
    body.appendChild(box)
  }

  function appendKeyframeMeta(body, node) {
    const meta = node.params?.meta || {}
    const refs = meta.references || {}
    const box = document.createElement('section')
    box.className = 'dv-sec'
    const title = document.createElement('div')
    title.className = 'dv-sec-title'
    title.textContent = '这一帧是什么'
    box.appendChild(title)
    const dl = document.createElement('dl')
    dl.className = 'dv-kv'
    const rows = [
      ['所属段', meta.segmentId || '—'],
      ['切点', meta.cutIndex !== undefined ? `第 ${Number(meta.cutIndex) + 1} 切 · @${meta.at ?? '—'}s` : '—'],
      ['景别', meta.size || '—'],
    ]
    for (const [k, v] of rows) {
      const dt = document.createElement('dt'); dt.textContent = k
      const dd = document.createElement('dd'); dd.textContent = String(v)
      dl.append(dt, dd)
    }
    box.appendChild(dl)
    const chips = []
    for (const c of (refs.characters || [])) chips.push(`${c.name || c.character}${c.view ? ' · ' + c.view : ''}`)
    if (refs.scene) chips.push(`场景 · ${refs.scene.label || refs.scene.name || ''}`)
    for (const p of (refs.props || [])) chips.push(`道具 · ${p.name || p.label || ''}`)
    if (chips.length) {
      const wrap = document.createElement('div')
      wrap.className = 'dv-chips'
      for (const t of chips) { const s = document.createElement('span'); s.className = 'dv-chip'; s.textContent = t; wrap.appendChild(s) }
      box.appendChild(wrap)
    }
    body.appendChild(box)
  }

  function appendClipCheck(body, node) {
    const sc = node.params?.selfCheck
    const box = document.createElement('section')
    box.className = 'dv-sec'
    const title = document.createElement('div')
    title.className = 'dv-sec-title'
    title.textContent = '自检'
    box.appendChild(title)
    if (!sc) {
      const p = document.createElement('div'); p.className = 'dv-empty'; p.textContent = '尚未自检（渲完抽帧核对后记录）'
      box.appendChild(p); body.appendChild(box); return
    }
    const chips = document.createElement('div')
    chips.className = 'dv-chips'
    const add = (t, tone) => { const s = document.createElement('span'); s.className = 'dv-chip' + (tone ? ' ' + tone : ''); s.textContent = t; chips.appendChild(s) }
    add(sc.verdict === 'pass' ? '自检通过' : (sc.verdict === 'fail' ? '自检未过' : '待自检'))
    for (const [k, v] of Object.entries(sc.checks || {})) add(`${k}: ${v}`)
    if (Array.isArray(sc.frames) && sc.frames.length) add(`${sc.frames.length} 张抽帧`)
    box.appendChild(chips)
    if (sc.notes) {
      const p = document.createElement('div'); p.className = 'dv-empty'; p.textContent = String(sc.notes)
      box.appendChild(p)
    }
    const bar = document.createElement('div')
    bar.className = 'dv-actions'
    const ask = (label, prompt) => {
      const b = document.createElement('button')
      b.className = 'btn'; b.type = 'button'; b.textContent = label
      b.onclick = () => askAi(prompt)
      bar.appendChild(b)
    }
    ask('抽帧核对', `请对画布视频节点 ${node.id}（${node.title || ''}）抽首/中/末帧核对画面，按门 3 记录自检结论；如有问题指出要重渲的原因。`)
    ask('补帧 48fps', `请对画布视频节点 ${node.id}（${node.title || ''}）用 video_interpolate 补到 48fps（逐镜补，不要对成片补），完成后告诉我输出节点。`)
    ask('精修 1080p', `请对画布视频节点 ${node.id}（${node.title || ''}）用 video_refine(strategy="preserve", target="1080p") 放大并保留音轨，完成后抽帧核对。`)
    ask('请求批准', `请先对画布视频节点 ${node.id}（${node.title || ''}）做自检，然后用 canvas_approve(target="clips") 提交片段批准；提交前先问我是否批准。`)
    box.appendChild(bar)
    body.appendChild(box)
  }

  // 兼容旧调用名：概览/详情仍按「大类」分支。
  function detailKindOf(node) {
    const kind = viewKindOf(node)
    if (kind === 'keyframe' || kind === 'clip' || kind === 'media') return 'media'
    if (kind === 'report' || kind === 'segment' || kind === 'gallery') return kind
    if (kind === 'text' || kind === 'doc' || kind === 'generic' || kind === 'config') return 'text'
    return 'entity'
  }

  /** 类型概览条：打开详情先看到「这是什么、多少、有没有问题」，再决定看不看正文。 */
  function appendDetailOverview(host, node) {
    const kind = detailKindOf(node)
    const chips = []
    if (kind === 'report') {
      const embed = node.params?.page || node.params?.report || {}
      const blocks = normalizeClientReport(reportOfNode(node) || {}).blocks
      const gates = blocks.find((b) => b.type === 'gates' && Array.isArray(b.items))
      chips.push(`${blocks.length} 区块`)
      if (gates) {
        const failed = gates.items.filter((g) => !g.ok).length
        chips.push(`${gates.items.length} 个门${failed ? ` · ${failed} 未过` : ''}`)
      }
      chips.push(embed.file ? '有导出 HTML' : '无导出 HTML')
    } else if (kind === 'segment') {
      const cuts = Array.isArray(node.params?.data?.cuts) ? node.params.data.cuts : (Array.isArray(node.params?.values?.cuts) ? node.params.values.cuts : [])
      const dur = node.params?.derived?.duration ?? cuts.reduce((n, c) => n + (Number(c?.seconds) || 0), 0)
      const durText = typeof dur === 'string' ? dur : `${dur}s`
      chips.push(`${cuts.length} 切`, durText)
      if (node.params?.data?.id) chips.push(String(node.params.data.id))
    } else if (kind === 'gallery') {
      const views = node.params.values.views
      const confirmed = views.filter((v) => v?.confirmed).length
      const idx = viewRefIndex()
      let refs = 0
      for (const v of views) refs += (idx.get(node.id + '\u0000' + String(v?.view || ''))?.size || 0)
      chips.push(`${views.length} 视图`, `${confirmed} 已确认`, `${refs} 处引用`)
    } else if (kind === 'media') {
      const versions = Array.isArray(node.params?.versions) ? node.params.versions : []
      if (versions.length) chips.push(`${versions.length} 版本`)
      const inputs = Array.isArray(node.params?.build?.inputs) ? node.params.build.inputs : []
      if (inputs.length) chips.push(`${inputs.length} 个输入`)
      if (node.params?.promptSource === 'needs') chips.push('提示词由 needs 解析')
      if (node.params?.recipeDirty) chips.push('配方已改')
    } else if (kind === 'text') {
      chips.push(`${String(node.content || '').length} 字`)
    } else {
      const fields = Array.isArray(node.params?.fields) ? node.params.fields : []
      if (fields.length) chips.push(`${fields.length} 字段`)
    }
    if (!chips.length) return
    const box = document.createElement('div')
    box.className = 'detail-overview'
    for (const text of chips) {
      const s = document.createElement('span')
      s.className = 'detail-overview-chip'
      s.textContent = text
      box.appendChild(s)
    }
    host.appendChild(box)
  }

  function openNodeDetail(node, promptIndex, opts = {}) {
    currentDetailNodeId = node?.id || null
    if (!opts.keepBack) detailBackTarget = null
    const prompt = promptForNode(node, promptIndex)
    const dlg = openDialog(node.title || '(无标题)')
    dlg.box.classList.add('detail-dialog')
    const vk = viewKindOf(node)
    dlg.box.classList.toggle('wide', ['segment', 'script', 'gallery', 'staging'].includes(vk))
    // Esc 关闭（遮罩层很多人在列表里用键盘翻，不该只能点 ✕）
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      document.removeEventListener('keydown', onKey, true)
      dlg.close()
    }
    document.addEventListener('keydown', onKey, true)

    const scroll = document.createElement('div')
    scroll.className = 'detail-scroll'
    appendDetailHeader(scroll, node)
    appendDetailOverview(scroll, node)
    appendGraphRelations(scroll, node)
    const card = nodeCard(node, prompt)
    scroll.appendChild(card)
    const editorWillShow = (node.kind === 'image' || node.kind === 'video') && Boolean(node.params?.prompt || prompt)
    if (prompt && !editorWillShow) {
      const box = document.createElement('div')
      box.className = 'detail-prompt'
      const label = document.createElement('div')
      label.className = 'detail-prompt-label'
      label.innerHTML = '📝 提示词 <span>（单份，不分档位）</span>'
      box.appendChild(label)
      box.appendChild(document.createTextNode(prompt))
      scroll.appendChild(box)
    }
    dlg.body.appendChild(scroll)
    const actionsHost = document.createElement('div')
    actionsHost.className = 'detail-actions'
    dlg.foot.appendChild(actionsHost)
    syncDetailActions(card)
  }

  /** 扫描全画布的视图引用：`node:<gallery>#view:<view>` 被哪些节点用（P1.5 反查）。 */
  function viewRefIndex() {
    const map = new Map()
    for (const n of currentProject?.nodes || []) {
      const refs = []
      for (const i of (Array.isArray(n.params?.build?.inputs) ? n.params.build.inputs : [])) if (i?.ref) refs.push(String(i.ref))
      for (const r of (Array.isArray(n.params?.ref_nodes) ? n.params.ref_nodes : [])) if (typeof r === 'string') refs.push(r)
      for (const f of (Array.isArray(n.params?.fields) ? n.params.fields : [])) {
        if (String(f?.type) !== 'refMedia') continue
        const v = n.params?.values?.[f.key]
        if (typeof v === 'string' && v.trim()) refs.push(v.trim())
      }
      for (const r of refs) {
        const m = /^node:(.+?)#view:(.+)$/.exec(r)
        if (!m) continue
        const key = m[1] + '\u0000' + m[2]
        if (!map.has(key)) map.set(key, new Set())
        map.get(key).add(n.id)
      }
    }
    return map
  }

  /** 图集节点详情：每个视图被多少个节点引用（0 就是「没人用」，换版本前能看见影响面）。 */
  function appendViewRefCounts(host, node) {
    const views = Array.isArray(node.params?.values?.views) ? node.params.values.views : []
    if (!views.length) return
    const idx = viewRefIndex()
    const box = document.createElement('div')
    box.className = 'view-ref-counts'
    const head = document.createElement('div')
    head.className = 'view-ref-title'
    head.textContent = '视图引用（谁在用这张图）'
    box.appendChild(head)
    for (const v of views) {
      const id = String(v?.view || v?.key || '').trim()
      if (!id) continue
      const set = idx.get(node.id + '\u0000' + id)
      const count = set ? set.size : 0
      const row = document.createElement('div')
      row.className = 'view-ref-row' + (count ? '' : ' none')
      const name = document.createElement('span')
      name.className = 'view-ref-name'
      name.textContent = id
      const num = document.createElement('span')
      num.className = 'view-ref-num'
      num.textContent = count ? `${count} 个节点引用` : '未被引用'
      row.append(name, num)
      box.appendChild(row)
    }
    host.appendChild(box)
  }

  /**
   * P0：详情里的只读关系条（上游 / 下游 / 失效原因）。
   * 数据来自 GET /canvas/graph；点条目在画布中定位（编辑留到 P1：硬边改配方、软边可增删）。
   */
  function appendGraphRelations(host, node) {
    const g = graphByNode.get(node.id) || { upstream: [], downstream: [], reasons: [] }
    const up = Array.isArray(g.upstream) ? g.upstream : []
    const down = Array.isArray(g.downstream) ? g.downstream : []
    const reasons = Array.isArray(g.reasons) ? g.reasons : []
    const titleOf = (id) => (currentProject?.nodes || []).find((n) => n.id === id)?.title || id

    const box = document.createElement('div')
    box.className = 'detail-graph'
    const head = document.createElement('div')
    head.className = 'detail-graph-title'
    head.textContent = (!up.length && !down.length) ? '关系（孤立节点）' : `关系（${up.length} 输入 · ${down.length} 下游）`
    box.appendChild(head)
    if (!up.length && !down.length) {
      const note = document.createElement('div')
      note.className = 'detail-graph-note'
      note.textContent = '没有上游也没有下游。硬边由生成时实际消耗决定；软边可在这里手动添加。'
      box.appendChild(note)
    }
    if (up.length || down.length) {
      const det = document.createElement('details')
      det.className = 'rel-graph-wrap'
      const sm = document.createElement('summary'); sm.textContent = '展开关系图'
      det.appendChild(sm)
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('class', 'rel-graph')
      const rows = Math.max(up.length, down.length, 1)
      const H = Math.max(90, rows * 30 + 16)
      const W = 560
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
      svg.setAttribute('width', '100%')
      svg.setAttribute('height', String(H))
      const boxAt = (x, y, w, text, id, tone) => {
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g')
        g.style.cursor = 'pointer'
        const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
        r.setAttribute('x', x); r.setAttribute('y', y); r.setAttribute('width', w); r.setAttribute('height', 22)
        r.setAttribute('rx', '4'); r.setAttribute('fill', 'var(--panel-2)'); r.setAttribute('stroke', tone || 'var(--border)')
        const t = document.createElementNS('http://www.w3.org/2000/svg', 'text')
        t.setAttribute('x', x + 6); t.setAttribute('y', y + 15); t.setAttribute('font-size', '11'); t.setAttribute('fill', 'var(--muted)')
        t.textContent = String(text || id).slice(0, 18)
        g.append(r, t)
        g.onclick = () => { const target = (currentProject?.nodes || []).find((n) => n.id === id); if (target) openOtherNode(target) }
        svg.appendChild(g)
      }
      const cw = 150
      const cx = (W - cw) / 2
      const cy = H / 2 - 11
      boxAt(cx, cy, cw, node.title || node.id, node.id, 'var(--accent)')
      up.slice(0, 8).forEach((e, i) => {
        const y = 8 + i * 30
        boxAt(8, y, 170, e.title || e.id, e.from, 'var(--border)')
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line')
        line.setAttribute('x1', 178); line.setAttribute('y1', y + 11); line.setAttribute('x2', cx); line.setAttribute('y2', cy + 11)
        line.setAttribute('stroke', 'var(--border)'); svg.insertBefore(line, svg.firstChild)
      })
      down.slice(0, 8).forEach((id, i) => {
        const y = 8 + i * 30
        boxAt(W - 178, y, 170, titleOf(id), id, 'var(--border)')
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line')
        line.setAttribute('x1', cx + cw); line.setAttribute('y1', cy + 11); line.setAttribute('x2', W - 178); line.setAttribute('y2', y + 11)
        line.setAttribute('stroke', 'var(--border)'); svg.insertBefore(line, svg.firstChild)
      })
      det.appendChild(svg)
      box.appendChild(det)
    }

    // 硬边 = 生成时实际消耗的输入（build/ref/frame/…）；软边 = dependsOn / sources。
    const HARD_KINDS = new Set(['build', 'ref', 'frame', 'audio-ref', 'video-ref', 'continuity', 'prompt'])
    const kindLabel = (k) => (HARD_KINDS.has(String(k)) ? '硬' : (String(k) === 'declared' ? '软' : ''))
    const row = (label, items) => {
      if (!items.length) return
      const el = document.createElement('div')
      el.className = 'detail-graph-row'
      const l = document.createElement('span')
      l.className = 'detail-graph-label'
      l.textContent = label
      el.appendChild(l)
      for (const it of items) {
        const b = document.createElement('button')
        const k = kindLabel(it.kind)
        b.className = 'btn detail-graph-chip' + (k === '硬' ? ' hard' : '')
        b.textContent = (k ? k + ' · ' : '') + (it.title || it.id)
        b.title = `${it.title || it.id}${it.kind ? ' · ' + it.kind : ''}${it.key ? ' · ' + it.key : ''}（点击在画布中定位）`
        b.onclick = () => locateNode(it.id)
        el.appendChild(b)
      }
      box.appendChild(el)
    }
    row('上游', up.map((e) => ({ id: e.from, title: e.title || titleOf(e.from), kind: e.kind, key: e.key })))
    row('下游', down.map((id) => ({ id, title: titleOf(id) })))

    // 软边（dependsOn）可增删；硬边只读（由 build.inputs 决定）。
    const softUps = up.filter((e) => !['build', 'ref', 'frame', 'audio-ref', 'video-ref', 'continuity', 'prompt'].includes(String(e.kind)))
    if (softUps.length) {
      const soft = document.createElement('div')
      soft.className = 'detail-graph-row'
      const lab = document.createElement('span')
      lab.className = 'detail-graph-label'
      lab.textContent = '软边'
      soft.appendChild(lab)
      for (const e of softUps) {
        const b = document.createElement('button')
        b.className = 'btn detail-graph-chip'
        b.textContent = (e.title || titleOf(e.from)) + ' ×'
        b.title = '删除软边'
        b.onclick = () => mutateSoftEdge(node, { remove: [e.from] }, '删除软边失败：')
        soft.appendChild(b)
      }
      box.appendChild(soft)
    }
    const linked = new Set([...up.map((e) => e.from), ...down])
    const candidates = (currentProject?.nodes || []).filter((n) => n.id !== node.id
      && viewKindOf(n) !== 'config' && !linked.has(n.id))
    if (candidates.length) {
      const editor = document.createElement('div')
      editor.className = 'detail-graph-editor'
      const sel = document.createElement('select')
      sel.className = 'btn'
      for (const n of candidates.slice(0, 160)) {
        const o = document.createElement('option')
        o.value = n.id; o.textContent = n.title || n.id
        sel.appendChild(o)
      }
      const add = document.createElement('button')
      add.className = 'btn sm'
      add.type = 'button'; add.textContent = '＋ 软边'
      add.onclick = () => mutateSoftEdge(node, { add: [sel.value] }, '添加软边失败：')
      const hint = document.createElement('span')
      hint.className = 'muted'
      hint.textContent = '软边可自由增删；硬边由生成消耗决定'
      editor.append(sel, add, hint)
      box.appendChild(editor)
    }

    // P1：把产物自己的构建记录摆出来（输入 role/ref/sha + 配方指纹）。没有 build 的老节点不显示。
    const build = node.params?.build
    if (build && Array.isArray(build.inputs) && build.inputs.length) {
      const det = document.createElement('details')
      det.className = 'detail-graph-build'
      const sum = document.createElement('summary')
      const hard = build.inputs.filter((i) => i.role && !['prompt'].includes(String(i.role))).length
      sum.textContent = `构建说明 · 硬边 ${hard} / 输入 ${build.inputs.length} · 配方 ${String(build.recipeHash || '').slice(0, 12)}${node.params?.recipeDirty ? ' · 配方已改（待重建）' : ''}`
      det.appendChild(sum)
      for (const input of build.inputs) {
        const line = document.createElement('div')
        line.className = 'detail-graph-build-line'
        line.textContent = `${input.role} · ${input.ref} · ${input.sha ? String(input.sha).slice(0, 16) : '未记录指纹'}`
        det.appendChild(line)
      }
      box.appendChild(det)
    }

    if (reasons.length) {
      const r = document.createElement('div')
      r.className = 'detail-graph-reasons'
      for (const why of reasons) {
        const d = document.createElement('div')
        d.textContent = `${why.code}：${why.detail || ''}`
        r.appendChild(d)
      }
      box.appendChild(r)
    }
    if (g.promptReview && Array.isArray(g.reviews) && g.reviews.length) {
      const r = document.createElement('div')
      r.className = 'detail-graph-reviews'
      r.textContent = `提示词参考已变：${g.reviews.map((x) => x.role || x.ref).join('、')}（不阻塞生成，建议按新上游重写）`
      box.appendChild(r)
    }
    host.appendChild(box)
  }

  async function mutateSoftEdge(node, patch, errPrefix) {
    try {
      await api('/canvas/node/' + encodeURIComponent(node.id) + '/deps', { method: 'POST', body: JSON.stringify(patch) })
      await load()
      const fresh = (currentProject?.nodes || []).find((n) => n.id === node.id)
      if (fresh) openNodeDetail(fresh)
    } catch (e) {
      alertBox(errPrefix + (e.message || String(e)))
    }
  }

  function nodeCard(node, prompt) {
    const viewKind = viewKindOf(node)
    const card = document.createElement('div')
    card.className = 'node'
    card.dataset.nodeId = node.id
    const lane = nodeLane(node)
    if (lane === 'discard') card.classList.add('deprecated')
    else if (lane === 'frames') card.classList.add('frame-node')

    const head = document.createElement('div')
    head.className = 'node-head'
    const kind = document.createElement('span')
    kind.className = 'node-kind'
    kind.textContent = node.kind || 'text'
    const title = document.createElement('div')
    title.className = 'node-title'
    title.textContent = node.title || '(无标题)'
    const status = document.createElement('span')
    status.className = 'status ' + (lane === 'discard' ? 'deprecated' : (node.status || 'ready'))
    status.textContent = lane === 'discard' ? '回收站' : (node.status || 'ready')
    const id = document.createElement('span')
    id.className = 'node-id'
    id.textContent = (node.id || '').slice(0, 8)
    head.appendChild(kind)
    head.appendChild(title)
    head.appendChild(status)
    head.appendChild(id)
    card.appendChild(head)

    const body = document.createElement('div')
    body.className = 'node-body'


    // 结构化实体：有 view.theme 时交给 skill 主题；否则走默认 entity 模板。
    const isForm = isEntityNode(node)
    if (isForm && node.params?.view?.theme) {
      appendThemeCard(body, node)
      card.appendChild(body)
      appendNodeActions(card, node)
      return card
    }
    if (isForm) appendFormCard(body, node)
    if (isForm) appendEntityExtras(body, node, viewKind)

    // text / table：预览 → 编辑 → 保存，和 record 的模式栏一致（配置卡除外）。
    const isConfig = Boolean(node.params?.configCard)
    const isDoc = viewKind === 'doc'
    const isText = !isForm && !isConfig && !isDoc && (node.kind === 'text' || node.kind === 'table')
    if (isText) appendTextCard(body, node)
    if (isDoc) appendDocReader(body, node)
    if (isConfig) appendConfigView(body, node)

    // 嵌入页面（kind=page，新；kind=report 为旧名）：HTML 直接 iframe 进画布。
    // 报告里的交互（staging 的拖拽）照常可用；导出通过 postMessage 回父窗，由画布侧接收并回写。
    const embed = node.params?.page || node.params?.report
    const reportData = reportOfNode(node)
    const hasReport = Boolean(reportData)
    const isPage = !isForm && !isText && Boolean(embed?.file || hasReport)
    if (isPage) {
      if (hasReport) {
        // P2：报告是数据 → 画布直接渲染；HTML 是可选 tab（有导出物时才出现）。
        const tabs = document.createElement('div')
        tabs.className = 'dv-tabs'
        const pane = document.createElement('div')
        let htmlPane = null
        const show = (which) => {
          tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === which))
          pane.innerHTML = ''
          if (which === 'html') {
            if (!htmlPane) {
              htmlPane = document.createElement('iframe')
              htmlPane.src = reportPageUrl(embed.file, embed.source)
              htmlPane.style.width = '100%'
              htmlPane.style.height = `${Number(embed.height) || 900}px`
              htmlPane.style.border = '0'
              htmlPane.setAttribute('loading', 'lazy')
            }
            pane.appendChild(htmlPane)
          } else appendReportBlocks(pane, reportData)
        }
        const dataBtn = document.createElement('button'); dataBtn.dataset.tab = 'data'; dataBtn.textContent = '报告数据'
        dataBtn.onclick = () => show('data')
        tabs.appendChild(dataBtn)
        if (embed?.file) {
          const htmlBtn = document.createElement('button'); htmlBtn.dataset.tab = 'html'; htmlBtn.textContent = '原 HTML'
          htmlBtn.onclick = () => show('html')
          tabs.appendChild(htmlBtn)
        }
        body.appendChild(tabs)
        body.appendChild(pane)
        show('data')
        if (embed?.file) {
          const a = document.createElement('a')
          a.className = 'btn report-export'
          a.href = mediaUrl(embed.file)
          a.target = '_blank'
          a.rel = 'noreferrer'
          a.textContent = '打开导出的 HTML'
          body.appendChild(a)
        }
        const expBtn = document.createElement('button')
        expBtn.className = 'btn report-export'
        expBtn.type = 'button'
        expBtn.textContent = embed?.file ? '重新导出 HTML' : '导出 HTML'
        expBtn.onclick = async () => {
          expBtn.disabled = true
          try {
            await api('/canvas/node/' + encodeURIComponent(node.id) + '/export-report', { method: 'POST' })
            await load()
            closeNodeDetail()
          } catch (e) {
            expBtn.disabled = false
            alertBox('导出失败：' + (e.message || String(e)))
          }
        }
        body.appendChild(expBtn)
        if (embed?.file) {
          const pdf = document.createElement('button')
          pdf.className = 'btn report-export'
          pdf.type = 'button'
          pdf.textContent = '打印 / 导出 PDF'
          pdf.onclick = () => {
            const w = window.open(reportPageUrl(embed.file, embed.source), '_blank')
            if (w) w.addEventListener('load', () => { try { w.print() } catch { /* 用户可手动打印 */ } })
          }
          body.appendChild(pdf)
        }
      } else {
        const wrap = document.createElement('div')
        wrap.className = 'report-embed'
        const f = document.createElement('iframe')
        f.src = reportPageUrl(embed.file, embed.source)
        f.style.width = '100%'
        f.style.height = `${Number(embed.height) || 900}px`
        f.style.border = '0'
        f.style.borderRadius = '8px'
        f.setAttribute('loading', 'lazy')
        wrap.appendChild(f)
        body.appendChild(wrap)
      }
    }

    const bodyCustom = isForm || isText || isDoc || isConfig || isPage
    const isMediaKind = node.kind === 'image' || node.kind === 'video' || node.kind === 'audio'
    if (!bodyCustom && node.media) {
      if (node.kind === 'video') {
        const v = document.createElement('video')
        v.className = 'media'
        v.controls = true
        v.src = mediaUrl(node.media)
        body.appendChild(v)
      } else if (node.kind === 'image') {
        const a = document.createElement('a')
        a.href = mediaUrl(node.media)
        a.target = '_blank'
        const img = document.createElement('img')
        img.className = 'media'
        img.src = mediaUrl(node.media)
        img.alt = node.title || ''
        a.appendChild(img)
        body.appendChild(a)
      } else if (node.kind === 'audio') {
        // 音频节点：原生播放器（与 <video> 共用 mediaUrl）；文件名/标题在卡片头部
        const a = document.createElement('audio')
        a.className = 'media'
        a.controls = true
        a.preload = 'metadata'
        a.src = mediaUrl(node.media)
        body.appendChild(a)
      } else {
        // 其它媒体 fallback：给下载链接
        const a = document.createElement('a')
        a.href = mediaUrl(node.media)
        a.target = '_blank'
        a.textContent = '下载媒体'
        body.appendChild(a)
      }
    }

    // 媒体卡的提示词区：已有产物 → 折叠在媒体下方 + 「重生成」；还没产物 → 直接给编辑器 + 「生成」；
    // 两者都没有 → 一行提示（没有提示词就无从生成，不给按钮）。音频不提供生成按钮。
    if (!bodyCustom && isMediaKind) {
      if (viewKind === 'keyframe') { appendKeyframeMeta(body, node); appendKeyframeActions(body, node) }
      if (viewKind === 'clip') appendClipCheck(body, node)
      const canEditPrompt = node.kind === 'image' || node.kind === 'video'
      if (node.params?.prompt || prompt || (canEditPrompt && !node.media)) {
        // 没媒体时也要给一个空提示词框：先写提示词，再点「生成」；有媒体时折叠起来 + 「重生成」
        appendPromptEditor(body, node, { collapsed: Boolean(node.media), initialPrompt: prompt })
      } else if (!node.media) {
        const hint = document.createElement('div')
        hint.className = 'media-prompt-empty'
        hint.textContent = '尚无提示词（生成前需要先有提示词）'
        body.appendChild(hint)
      }
      // 抽卡版本切换（D9）+ 生成参考区（D10）：仅图片 / 视频
      if (canEditPrompt) {
        appendVersionBar(body, node)
        appendRefsSection(body, node)
      }
    }

    if (!bodyCustom && node.content) {
      const contentWrap = document.createElement('div')
      contentWrap.innerHTML = renderTextContent(node.content)
      body.appendChild(contentWrap)
    }

    if (node.error) {
      const err = document.createElement('div')
      err.className = 'error-line'
      err.textContent = '错误: ' + node.error
      body.appendChild(err)
    }

    const ps = paramsSummary(node)
    if (ps) {
      const p = document.createElement('div')
      p.className = 'params'
      p.textContent = ps
      body.appendChild(p)
    }

    card.appendChild(body)

    appendNodeActions(card, node)
    return card
  }

  /** record 的通用图片生成：按 generate 描述把产物写回 media 字段。 */
  function recordGenerateButton(node) {
    const g = node.params?.generate
    if (!g || !g.targetField) return null
    const target = String(g.targetField)
    const field = (node.params?.fields || []).find((f) => f.key === target)
    const base = String(g.label || '生成')
    const hasValue = node.params?.values?.[target] !== undefined && node.params?.values?.[target] !== ''
    const label = hasValue ? base.replace(/^生成/, '重新生成') : base
    const refMedia = String(field?.type) === 'refMedia'
    const btn = document.createElement('button')
    btn.className = 'btn'
    btn.type = 'button'
    btn.dataset.act = 'generate'
    btn.textContent = label
    btn.title = refMedia
      ? `${label}：生成一张图，新建一个 image 产物节点，并把本卡「${target}」指向它（不是把文件塞进卡片）`
      : `${label}：用当前提示词生成，写回本节点「${target}」`
    btn.onclick = async () => {
      const cleanup = beginNodeLoading(node, target)
      btn.textContent = '生成中…'
      try {
        // 兼容旧后端：refMedia 已有 owner 产物时，直接对产物节点重生成，
        // 由媒体节点路径追加 versions，避免每次新建 image 节点。
        const refId = refMedia ? String(node.params?.values?.[target] || '') : ''
        const artifact = refId ? (currentProject?.nodes || []).find((n) => n.id === refId && n.kind === 'image') : null
        if (artifact) {
          await api('/canvas/node/' + encodeURIComponent(artifact.id) + '/generate', {
            method: 'POST',
            body: JSON.stringify({ prompt: String(node.params?.values?.[g.promptField] || '') }),
          })
        } else {
          await api('/canvas/node/' + encodeURIComponent(node.id) + '/generate', { method: 'POST', body: JSON.stringify({}) })
        }
        cleanup()
        closeNodeDetail()
        await load()
      } catch (e) {
        cleanup()
        btn.textContent = label
        alertBox('生成失败：' + (e.message || String(e)))
      }
    }
    return btn
  }

  /** 固定顺序：生成/重生成 → 替换图片 → AI 修改 → 入库 → 分组 → ↑↓ → spacer → 删除（默认软删除到回收站）。 */
  function appendNodeActions(card, node) {
    const actions = document.createElement('div')
    actions.className = 'node-actions'

    if (node.params && node.params.configCard) {
      const cfgBtn = document.createElement('button')
      cfgBtn.className = 'btn btn-accent'
      cfgBtn.textContent = '⚙ 编辑配置'
      cfgBtn.title = '配置卡由系统维护：用配置面板修改（直接改文本会被拒绝）'
      cfgBtn.onclick = () => openConfigPanel()
      actions.appendChild(cfgBtn)
      card.appendChild(actions)
      return
    }

    const isPage = Boolean((node.params?.page || node.params?.report)?.file || ((node.params?.page || node.params?.report)?.report?.blocks || []).length)
    const isMedia = node.kind === 'image' || node.kind === 'video' || node.kind === 'audio'

    // ① record 的生成 / 重生成（写回 media 字段）
    if (node.kind === 'entity' && node.params?.generate) {
      const gen = recordGenerateButton(node)
      if (gen) actions.appendChild(gen)
    }

    // ① 生成 / 重生成 / 替换图片
    if (node.kind === 'image' || node.kind === 'video') {
      actions.appendChild(nodeGenerateButton(node, null, '抽卡'))
    }
    if (node.kind === 'image') {
      const replace = document.createElement('button')
      replace.className = 'btn'
      replace.type = 'button'
      replace.textContent = '替换图片'
      replace.title = '上传本地图片替换本卡图片（若已入库会解除绑定，替换后可重新「入库」）'
      replace.onclick = () => replaceImageByUpload(node)
      actions.appendChild(replace)
    }
    if (isPage) {
      const embed = node.params?.page || node.params?.report
      const dl = document.createElement('a')
      dl.className = 'btn'
      dl.href = mediaUrl(embed.file)
      dl.setAttribute('download', (node.title || 'page') + '.html')
      dl.textContent = '下载'
      actions.appendChild(dl)
    }

    // ①.5 角色卡：主操作 = 打开参考图集（设定图是引用产物，本卡不出图）
    if (viewKindOf(node) === 'character') {
      const name = node.params?.meta?.character || String(node.title || '').replace(/\s*角色设定$/, '')
      const gallery = (currentProject?.nodes || []).find((n) => n.params?.meta?.assetType === 'character-refs'
        && (n.params?.meta?.character === name || String(n.title || '').startsWith(name)))
      if (gallery) {
        const open = document.createElement('button')
        open.className = 'btn btn-accent'
        open.type = 'button'
        open.dataset.act = 'b1'
        open.textContent = '打开参考图集'
        open.onclick = () => openOtherNode(gallery)
        actions.appendChild(open)
      }
    }

    // ①.6 参考图集：footer 主操作 = 重出锚点 + 下载全部
    if (viewKindOf(node) === 'gallery') {
      const viewsField = (node.params?.fields || []).find((f) => f.key === 'views')
      const views = Array.isArray(fieldRawValue(node, viewsField?.key || 'views')) ? fieldRawValue(node, 'views') : []
      const front = views.find((v) => v.view === 'front-full') || views[0]
      const fieldActions = Array.isArray(viewsField?.actions) ? viewsField.actions : []
      const reroll = fieldActions.find((a) => /^reroll/.test(String(a.id || '')) && galleryWhenMatches(a.when, front || {}))
      if (reroll && front) {
        const b = document.createElement('button')
        b.className = 'btn btn-accent'
        b.type = 'button'
        b.dataset.act = 'b1'
        b.textContent = '重出锚点'
        b.onclick = () => runGalleryAction(node, front, reroll)
        actions.appendChild(b)
      }
      if (views.length) {
        const b = document.createElement('button')
        b.className = 'btn'
        b.type = 'button'
        b.dataset.act = 'b2'
        b.textContent = '下载全部'
        b.onclick = () => downloadGalleryAll(node)
        actions.appendChild(b)
      }
    }

    // ② AI 修改：先收修改意见；page / audio / 只读 record 不提供
    const readOnlyRecord = isEntityNode(node) && !(Array.isArray(node.params?.fields) ? node.params.fields : [])
      .some((f) => f.editable === true && FORM_EDITABLE_TYPES.has(String(f.type || '')))
    if (!isPage && node.kind !== 'audio' && !readOnlyRecord) {
      const aiBtn = document.createElement('button')
      aiBtn.className = 'btn'
      aiBtn.type = 'button'
      aiBtn.textContent = 'AI 修改'
      aiBtn.title = (node.kind === 'image' || node.kind === 'video')
        ? '让 AI 按修改意见改提示词（不会自动重生成）'
        : '让 AI 按修改意见编辑本节点'
      aiBtn.onclick = () => openAiModifyDialog(node)
      actions.appendChild(aiBtn)
    }

    // ③ 入库（只对可登记为资产的 kind）
    const nodeAssetKind = NODE_ASSET_KIND[node.kind]
    if (nodeAssetKind) {
      const regBtn = document.createElement('button')
      regBtn.className = 'btn'
      if (node.params && node.params.assetId) {
        regBtn.textContent = '已入库'
        regBtn.title = node.params.assetId
        regBtn.disabled = true
      } else {
        regBtn.textContent = '入库'
        regBtn.title = '登记为跨会话资产（' + ASSET_KIND_HINT[nodeAssetKind] + '）'
        regBtn.onclick = () => registerAssetToLibrary(node)
      }
      actions.appendChild(regBtn)
    }

    if (node.kind === 'audio' && node.media) {
      const ext = (String(node.media).match(/\.[a-z0-9]{1,6}$/i) || [''])[0]
      const dl = document.createElement('a')
      dl.className = 'btn'
      dl.href = mediaUrl(node.media)
      dl.setAttribute('download', (node.title || 'audio') + ext)
      dl.title = '下载音频文件'
      dl.textContent = '下载'
      actions.appendChild(dl)
    }

    const divider = document.createElement('span')
    divider.className = 'action-divider'
    actions.appendChild(divider)

    // ④ 回收站 / 恢复（普通节点的删除在 删除 按钮里做软删除）
    const isDep = Boolean(node.params?.deprecated)
    if (isDep) {
      const restore = document.createElement('button')
      restore.className = 'btn'
      restore.type = 'button'
      restore.textContent = '恢复'
      restore.title = '移回主线（清除软删除标记）'
      restore.onclick = async () => {
        restore.disabled = true
        try { await toggleDeprecated(node.id, false); await load() } catch (e) { alertBox('恢复失败：' + (e.message || String(e))) }
      }
      actions.appendChild(restore)
    }
    // ⑦ 删除（danger，永远最右）
    const spacer = document.createElement('span')
    spacer.className = 'spacer'
    actions.appendChild(spacer)
    // 回收站里的节点给一个恢复入口；它不叫删除
    if (isDep) {
      const restore = document.createElement('button')
      restore.className = 'btn'
      restore.type = 'button'
      restore.textContent = '恢复'
      restore.title = '移回主线（清除软删除标记）'
      restore.onclick = async () => {
        restore.disabled = true
        try { await toggleDeprecated(node.id, false); await load() } catch (e) { alertBox('恢复失败：' + (e.message || String(e))) }
      }
      actions.appendChild(restore)
    }

    const del = document.createElement('button')
    del.className = 'btn btn-danger'
    del.type = 'button'
    del.textContent = isDep ? '彻底删除' : '移入回收站'
    del.title = isDep ? '彻底删除（不可恢复）' : '移入回收站（可恢复）'
    del.onclick = async () => {
      if (!isDep) {
        // 默认软删除：不弹确认，节点移到回收站，随时可恢复
        del.disabled = true
        try {
          await toggleDeprecated(node.id, true)
          await load()
        } catch (e) {
          del.disabled = false
          alertBox('删除失败：' + (e.message || String(e)))
        }
        return
      }
      if (!(await confirmBox('彻底删除节点 ' + (node.title || node.id) + '？此操作不可恢复。'))) return
      del.disabled = true
      try {
        await api('/canvas/node?id=' + encodeURIComponent(node.id), { method: 'DELETE' })
      } catch (e) {
        alertBox('删除失败：' + (e.message || String(e)))
      } finally {
        del.disabled = false
      }
      await load()
    }
    actions.appendChild(del)
    card.appendChild(actions)
  }

  function startEdit(node, card, body) {
    const ta = document.createElement('textarea')
    ta.className = 'edit'
    ta.value = node.content || ''
    body.innerHTML = ''
    body.appendChild(ta)
    ta.focus()

    const save = async () => {
      const content = ta.value
      await updateNode(node.id, { content })
      await load()
    }
    ta.addEventListener('blur', save)
    ta.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); save() }
      if (e.key === 'Escape') { load() }
    })
  }

  async function updateNode(id, patch) {
    const body = { id, ...patch }
    await api('/canvas/node', { method: 'POST', body: JSON.stringify(body) })
  }

  async function registerAssetToLibrary(node) {
    const form = await assetRegisterBox(node, slugify(node.title || ''))
    if (!form) return
    try {
      const d = await api('/assets', { method: 'POST', body: JSON.stringify({ nodeId: node.id, type: form.type, name: form.name }) })
      if (d && d.ok) {
        await updateNode(node.id, { params: { ...(node.params || {}), assetId: d.id } })
        alertBox('已入库: ' + d.id)
        await load()
      } else {
        alertBox('入库失败: ' + ((d && d.error) || ''))
      }
    } catch (e) {
      alertBox('入库失败: ' + (e.message || String(e)))
    }
  }

  async function moveNode(id, delta) {
    const project = await api('/canvas')
    const nodes = [...project.nodes].sort((a, b) => (a.order || 0) - (b.order || 0))
    const idx = nodes.findIndex((n) => n.id === id)
    if (idx < 0) return
    const target = idx + delta
    if (target < 0 || target >= nodes.length) return
    ;[nodes[idx], nodes[target]] = [nodes[target], nodes[idx]]
    await api('/canvas/reorder', { method: 'POST', body: JSON.stringify({ nodeIds: nodes.map((n) => n.id) }) })
    await load()
  }

  function render(project) {
    el.canvas.innerHTML = ''
    // 投影失败不能静默：顶部一条降级横幅（保留原值而不是显示错值）。
    const projErrors = Number(project.projection?.errors) || 0
    if (projErrors > 0) {
      const failed = Array.isArray(project.projection?.failed) ? project.projection.failed : []
      const titles = [...new Set(failed.slice(0, 5).map((f) => (project.nodes || []).find((n) => n.id === f.nodeId)?.title || f.nodeId))]
      const bar = document.createElement('div')
      bar.className = 'projection-banner'
      bar.textContent = `⚠ ${projErrors} 个字段投影失败（已保留原值）：${titles.join('、') || '见日志'}`
      el.canvas.appendChild(bar)
    }
    const allNodes = [...(project.nodes || [])].sort((a, b) => (a.order || 0) - (b.order || 0))
    // 自检抽帧是辅助产物：默认不出现在画布上（勾选「显示自检帧」才展开到页尾折叠区）
    const auxNodes = allNodes.filter((n) => isAuxNode(n))
    const nodes = showAux ? allNodes : allNodes.filter((n) => !isAuxNode(n))
    const auxCount = auxNodes.length

    // 分区：主线（确认/待确认的现行资产）优先；抽帧与回收站各自收纳到页尾折叠区
    const main = []
    const frames = []
    const discards = []
    for (const n of nodes) {
      const lane = nodeLane(n)
      if (lane === 'frames') frames.push(n)
      else if (lane === 'discard') discards.push(n)
      else main.push(n)
    }

    applyAspectVars(project)

    // v1.22：只显示**确实有效**的配置。已删除 duration / audioMode / reviewMode 等
    // （它们的值本来就不生效，挂在顶栏会让人以为设置过了）。门的开合由服务端解析，
    // 这里用 settings.gates.manual 的显式开关做概览，具体见「⚙ 配置」里的门开关区块。
    const manualGates = project.settings?.gates?.manual || {}
    const gateOn = (id) => manualGates[id] === true
    el.meta.textContent = '画幅 ' + (project.settings?.aspectRatio || '16:9')
      + ' · 图 ' + ((project.settings?.image && project.settings.image.tier) || 'balanced')
      + ' · 视频 ' + ((project.settings?.video && project.settings.video.tier) || 'balanced')
      + (project.settings?.configured ? ' · rev ' + (project.settings?.rev || 0) : ' · 未配置')
      + (gateOn('imageReview') ? ' · 图审 开' : '')
      + (gateOn('videoReview') ? ' · 视频审 开' : '')
      + (project.settings?.gates?.storyboard?.mode === 'blockout3d' ? ' · 3D 白模' : '')
      + ' · 节点 ' + nodes.length
      + (nodes.length ? '（主线 ' + main.length + (frames.length ? ' · 抽帧 ' + frames.length : '') + (discards.length ? ' · 回收站 ' + discards.length : '') + '）' : '')
      + (auxCount ? ' · 自检帧 ' + auxCount + '（' + (showAux ? '已显示' : '不上画布') + '）' : '')

    if (nodes.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.innerHTML =
        '<h2>画布为空</h2>' +
        '<p>在对话里让 Agent 走生产流程（由流程 skill 定义），各步骤产物会落到这里；也可以先把自己的素材放上画布：</p>' +
        '<p class="empty-actions">' +
        '<button class="btn btn-accent" id="empty-upload" type="button">＋ 上传素材</button>' +
        '<button class="btn" id="empty-library" type="button">📚 从资产库添加</button>' +
        '</p>' +
        '<p>快速开始：<code>把「一只想当宇航员的小狐狸」做成 30 秒静音 3D 动画短片</code></p>'
      const eu = empty.querySelector('#empty-upload')
      if (eu) eu.onclick = () => chooseFilesAndUpload()
      const elb = empty.querySelector('#empty-library')
      if (elb) elb.onclick = () => openAssetLibrary()
      el.canvas.appendChild(empty)
      latestMainNodeId = null
      lastMainIds = new Set()
      syncLocateButton()
      syncJump()
      return
    }

    // 主线分组展示顺序：settings.groupOrder 声明的在前，未声明的按首次出现顺序排在其后
    const declared = (project.settings?.groupOrder || []).filter((g) => typeof g === 'string' && g.trim())
    const groups = new Map()
    for (const g of declared) groups.set(g, [])
    for (const n of main) {
      const g = n.group || DEFAULT_GROUP
      if (!groups.has(g)) groups.set(g, [])
      groups.get(g).push(n)
    }
    knownGroups = [...groups.keys()]
    renderGroupDatalist()

    // 提示词节点并入产物卡：已有产物的提示词不再单列；产物还没出的提示词保留成卡
    const promptIndex = buildPromptIndex(nodes)
    const collapsed = collapsedGroups()
    for (const [group, groupNodes] of groups) {
      if (groupNodes.length === 0) continue
      const visible = groupNodes.filter((n) => !promptIndex.mergedIds.has(n.id))
      if (visible.length === 0) continue
      const section = document.createElement('section')
      section.className = 'group' + (collapsed.has(group) ? ' collapsed' : '')
      section.dataset.group = group
      const h = document.createElement('h2')
      h.className = 'group-title'
      h.title = '点击折叠 / 展开该组'
      const caret = document.createElement('span')
      caret.className = 'caret'
      caret.textContent = '▾'
      h.appendChild(caret)
      h.appendChild(document.createTextNode(groupTitle(group) + ' · ' + visible.length))
      if (arrangement === 'row') {
        const hint = document.createElement('span')
        hint.className = 'row-hint'
        hint.textContent = '← 左右滑动 →'
        h.appendChild(hint)
      }
      h.onclick = () => {
        const now = new Set(collapsedGroups())
        if (now.has(group)) now.delete(group)
        else now.add(group)
        saveCollapsedGroups(now)
        section.classList.toggle('collapsed')
      }
      section.appendChild(h)
      const wall = document.createElement('div')
      wall.className = arrangement === 'row' ? 'canvas-row' : 'canvas-grid'
      for (const n of visible) wall.appendChild(nodeThumb(n, promptIndex))
      section.appendChild(wall)
      el.canvas.appendChild(section)
    }

    // 页尾收纳区：回收站（可恢复）与抽帧/检查帧（中间产物），默认折叠，不打断主线预览
    if (discards.length) el.canvas.appendChild(laneSection('discard', discards))
    if (frames.length) el.canvas.appendChild(laneSection('frames', frames))

    // 最新主线节点 = 主线里 createdAt / order 最大者（点画布空白或「最新主线」定位到它）
    let latestMain = null
    for (const n of main) {
      if (!latestMain || ((n.createdAt || n.order || 0) >= (latestMain.createdAt || latestMain.order || 0))) latestMain = n
    }
    latestMainNodeId = latestMain ? latestMain.id : null
    lastMainIds = new Set(main.map((n) => n.id)) // 跟随模式轮询用：比对主线节点集合，发现新增才刷新
    syncLocateButton()
    syncJump()
  }

  /** 页尾折叠收纳区（回收站 / 抽帧各一个）。 */
  function laneSection(lane, list) {
    const det = document.createElement('details')
    det.className = 'lane lane-' + lane
    const sum = document.createElement('summary')
    const isDiscard = lane === 'discard'
    const icon = isDiscard ? '♻️' : '🎞'
    const label = isDiscard ? '回收站（可恢复）' : '抽帧 / 检查帧（中间产物）'
    sum.title = isDiscard
      ? '被删除/替换/否定的节点，折叠保存历史；点卡片「恢复」可回到主线'
      : '末帧串联、转场首末帧、AI 自检检查帧等抽帧产物，默认折叠不影响主线预览，确认无用后可删除'
    sum.innerHTML = '<span class="lane-icon">' + icon + '</span><span class="lane-label">' + label + '</span><span class="lane-count">' + list.length + '</span>'
    det.appendChild(sum)
    const body = document.createElement('div')
    body.className = 'lane-body'
    const promptIndex = buildPromptIndex(list)
    body.className = 'lane-body ' + (arrangement === 'row' ? 'canvas-row' : 'canvas-grid')
    for (const n of list) body.appendChild(nodeThumb(n, promptIndex))
    det.appendChild(body)
    return det
  }

  async function toggleDeprecated(id, deprecated) {
    const project = await api('/canvas')
    const n = project.nodes.find((x) => x.id === id)
    if (!n) return
    const params = { ...(n.params || {}) }
    if (deprecated) params.deprecated = true
    else delete params.deprecated
    await updateNode(id, { params })
  }

  /** 悬浮 top/bottom 按钮：在顶端显示 BOTTOM（到达底部），离开顶端显示 TOP（返回顶端）。 */
  function syncJump() {
    const c = el.canvas
    const canScroll = c.scrollHeight > c.clientHeight + 4
    if (!canScroll) {
      el.jump.classList.remove('show')
      return
    }
    el.jump.classList.add('show')
    const atTop = c.scrollTop <= 24
    if (atTop) {
      el.jump.textContent = '↓ BOTTOM'
      el.jump.title = '到达底部'
    } else {
      el.jump.textContent = '↑ TOP'
      el.jump.title = '返回顶端'
    }
  }

  function syncLocateButton() {
    if (el.locate) el.locate.disabled = !latestMainNodeId
  }

  /** 平滑滚动到指定节点并在卡片上闪一下。 */
  function locateNode(nodeId) {
    // 卡片墙里是 .node-thumb；收纳区/详情里仍是 .node。两处都能定位。
    const card = el.canvas.querySelector('.node-thumb[data-node-id="' + nodeId + '"]')
      || el.canvas.querySelector('.node[data-node-id="' + nodeId + '"]')
    if (!card) return
    const c = el.canvas
    const rect = card.getBoundingClientRect()
    const top = rect.top - c.getBoundingClientRect().top + c.scrollTop
    const target = Math.max(0, top - (c.clientHeight - rect.height) / 2)
    c.scrollTo({ top: target, behavior: 'smooth' })
    card.classList.remove('flash')
    void card.offsetWidth // 重启动画
    card.classList.add('flash')
  }

  /** 定位到最新主线节点（手动：空白点击 / 📍 按钮 / 跟随模式共用）。 */
  function locateLatest() {
    if (latestMainNodeId) locateNode(latestMainNodeId)
  }

  // ---- 跟随最新模式（checkbox）----
  // 勾选后：立即定位到最新主线；之后每次「切回画布 tab」都定位到当前最新主线；
  // 停留在画布期间每 2.5s 轮询一次，发现新增主线节点就自动滚动跟随。
  // 未勾选 = 纯手动（点空白 / 📍 才定位）。状态按 sessionId 记在 localStorage，会话内跨 tab 切换 / 刷新保持。
  function initAutoFollow() {
    if (followInited) return
    followInited = true

    if (sessionId) {
      try { followEnabled = localStorage.getItem(FOLLOW_KEY) === '1' } catch { followEnabled = false }
    }
    // 排列方式：网格 / 单行横滑（按会话记住）
    const syncArr = () => {
      if (el.arrGrid) el.arrGrid.classList.toggle('on', arrangement === 'grid')
      if (el.arrRow) el.arrRow.classList.toggle('on', arrangement === 'row')
    }
    syncArr()
    if (el.arrGrid) el.arrGrid.onclick = () => {
      arrangement = 'grid'
      try { localStorage.setItem(ARR_KEY, 'grid') } catch (e) {}
      syncArr()
      if (currentProject) render(currentProject)
    }
    if (el.arrRow) el.arrRow.onclick = () => {
      arrangement = 'row'
      try { localStorage.setItem(ARR_KEY, 'row') } catch (e) {}
      syncArr()
      if (currentProject) render(currentProject)
    }

    if (el.showAux) {
      el.showAux.checked = showAux
      el.showAux.addEventListener('change', () => {
        showAux = el.showAux.checked
        try { localStorage.setItem(AUX_KEY, showAux ? '1' : '0') } catch (e) {}
        load()
      })
    }

    // P0：只看失效 —— 依赖图状态为 ready 的卡片隐藏；状态来自 GET /canvas/graph。
    if (el.staleOnly) {
      el.staleOnly.addEventListener('change', () => {
        el.canvas.classList.toggle('stale-only', el.staleOnly.checked)
      })
    }

    if (el.autofollow) {
      el.autofollow.checked = followEnabled
      el.autofollow.addEventListener('change', () => {
        followEnabled = el.autofollow.checked
        try { localStorage.setItem(FOLLOW_KEY, followEnabled ? '1' : '0') } catch {}
        syncFollowUi()
        if (followEnabled) {
          scheduleLocate() // 勾选当下立即定位
          startFollowTimer()
        } else {
          stopFollowTimer()
        }
      })
    }
    syncFollowUi()

    // 切回画布 tab（iframe 由隐藏变可见 / 重挂载可见）→ 跟随模式下定位到最新主线
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (followEnabled) {
          scheduleLocate()
          startFollowTimer()
        }
      } else {
        stopFollowTimer()
      }
    })
    if (document.visibilityState === 'visible' && followEnabled) {
      scheduleLocate()
      startFollowTimer()
    }
  }

  function syncFollowUi() {
    if (el.followToggle) el.followToggle.classList.toggle('on', followEnabled)
  }

  function scheduleLocate() {
    setTimeout(() => locateLatest(), 150)
  }

  function startFollowTimer() {
    if (followTimer) return
    followTimer = setInterval(pollFollow, 2500)
  }

  function stopFollowTimer() {
    if (followTimer) {
      clearInterval(followTimer)
      followTimer = null
    }
  }

  /** 用户正在编辑/弹窗时跳过轮询，避免打断输入。 */
  function isBusyEditing() {
    const ae = document.activeElement
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return true
    const modalHost = document.getElementById('dsh-svs-modal')
    if (modalHost && modalHost.childElementCount) return true
    return !!document.querySelector('textarea.edit')
  }

  /** 轮询：Agent 对话期间新增了主线节点 → 重渲染（保留已展开的收纳区）并滚动到新节点。 */
  async function pollFollow() {
    if (!followEnabled || document.visibilityState !== 'visible' || isBusyEditing()) return
    try {
      const project = await api('/canvas')
      const mains = (project.nodes || []).filter((n) => nodeLane(n) === 'main')
      const fresh = mains.filter((n) => !lastMainIds.has(n.id))
      if (fresh.length === 0) return
      const target = [...fresh].sort((a, b) => (Number(b.order) || b.createdAt || 0) - (Number(a.order) || a.createdAt || 0))[0]
      const openLanes = [...el.canvas.querySelectorAll('details.lane[open]')]
        .map((d) => [...d.classList].find((c) => c.startsWith('lane-')))
        .filter(Boolean)
      render(project)
      for (const name of openLanes) {
        const d = el.canvas.querySelector('details.' + name)
        if (d) d.open = true
      }
      locateNode(target.id)
    } catch { /* 单轮轮询失败静默，下轮重试 */ }
  }

  // P0：拉一次依赖图（节点状态 / 失效原因 / 边）。失败不影响画布加载（老宿主没有该路由）。
  async function loadGraph() {
    try {
      const g = await api('/canvas/graph')
      graphByNode = new Map((Array.isArray(g?.nodes) ? g.nodes : []).map((n) => [n.id, n]))
      const c = g?.counts || {}
      const bad = (Number(c.stale) || 0) + (Number(c.blocked) || 0) + (Number(c.unknown) || 0)
      if (el.staleOnlyLabel) el.staleOnlyLabel.textContent = bad ? `只看失效 (${bad})` : '只看失效'
    } catch {
      graphByNode = new Map()
    }
  }

  async function load() {
    el.refresh.disabled = true
    let lastErr = null
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const project = await api('/canvas')
          currentProject = project
          await loadGraph()
          render(project)
          initAutoFollow()
          return true
        } catch (err) {
          lastErr = err
          if (attempt < 2) await new Promise((r) => setTimeout(r, 350))
        }
      }
      el.canvas.innerHTML = '<div class="empty"><h2>加载失败</h2><p class="error-line">' + escapeHtml(lastErr?.message || String(lastErr)) + '</p></div>'
      return false
    } finally {
      el.refresh.disabled = false
    }
  }

  el.refresh.addEventListener('click', load)
  if (el.config) el.config.addEventListener('click', openConfigPanel)

  // 手动添加资产：顶栏按钮（空画布空态的 CTA 在 render 里单独绑定）。
  // 按钮文案在 index.html 里是「上传图片」；这里以 JS 统一改成「上传素材」，避免文案和 accept（图片 + 音频）不一致。
  if (el.addUpload) {
    el.addUpload.textContent = '＋ 上传素材'
    el.addUpload.title = '从本机选择图片（png/jpg/webp/gif）或音频（wav/mp3/m4a/aac/flac/ogg，可多选），直接成为画布上的素材卡'
    el.addUpload.addEventListener('click', () => chooseFilesAndUpload())
  }
  if (el.addAssets) el.addAssets.addEventListener('click', () => openAssetLibrary())

  // 点击画布空白处 → 定位到最新主线节点（点卡片/按钮等交互元素不触发）
  el.canvas.addEventListener('click', (e) => {
    if (e.target === el.canvas && latestMainNodeId) locateLatest()
  })
  if (el.locate) el.locate.addEventListener('click', () => locateLatest())
  if (el.jump) {
    el.jump.addEventListener('click', () => {
      const c = el.canvas
      const atTop = c.scrollTop <= 24
      c.scrollTo({ top: atTop ? c.scrollHeight : 0, behavior: 'smooth' })
    })
  }
  el.canvas.addEventListener('scroll', syncJump, { passive: true })
  window.addEventListener('resize', syncJump)

  if (!sessionId) {
    el.canvas.innerHTML = '<div class="empty"><h2>缺少会话</h2><p>请从工作区打开本会话后重试。</p></div>'
    syncLocateButton()
    syncJump()
  } else {
    load()
  }
})()
