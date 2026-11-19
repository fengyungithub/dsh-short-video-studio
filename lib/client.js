// dsh-short-video-studio — 浏览器半。
// 通过 window.__ModuleLoader__.load 注册 client 模块，把「画布」挂到宿主 UI 上。
// 家由插件级配置项 canvasHome 决定（设置 → ComfyUI → 界面），启动时**只注册一个**：
//   'tab'（默认）→ conversation.view 会话视图 tab；'sidebar' → 右侧栏 tab 类型。
// 两种家都复用同一个 CanvasView（iframe 指向宿主伺服的自包含 studio 页）。
window.__ModuleLoader__.load({
  id: 'dsh-short-video-studio',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')

    const inject = ['slots']

    const ROUTE_ROOT = '/dsh-short-video-studio'

    // ---- 主题：画布跟随 DSH 的浅色/深色 ----
    // 宿主把当前配色方案经 ?theme= 写给 iframe（首屏用，避免先闪一下另一种底色），
    // 运行中主题变化再用 postMessage 下发（studio/app.js 收）。画布页自带两套调色板，
    // 由 <html data-theme> 选择 —— iframe 读不到宿主文档的 CSS 变量，只能这样传。
    let hostCtx = null
    const schemeListeners = new Set()
    let bootScheme

    /**
     * 读宿主当前配色方案。
     * @returns `'light'` / `'dark'`；宿主没装主题服务（或读失败）时返回 `null` ——
     *   此时**不传** `?theme=`，让画布页按 `prefers-color-scheme` 自行兜底，而不是硬猜一个。
     */
    function readScheme() {
      try {
        const theme = hostCtx && typeof hostCtx.get === 'function' ? hostCtx.get('theme') : undefined
        if (!theme || typeof theme.getTheme !== 'function') return null
        const snap = theme.getTheme()
        const scheme = snap && snap.active ? snap.active.colorScheme : null
        if (scheme === 'dark') return 'dark'
        if (scheme === 'light') return 'light'
        return null
      } catch (e) {
        return null // 主题服务异常不该让画布挂掉
      }
    }

    /**
     * 解析宿主目录选择器的 Remote 命名空间。DSH 把 `directoryPicker` 作为独立服务
     * `remote.directoryPicker` 安装（cordis 服务名带点），同时 `ctx.remote` 上也能取到同名属性；
     * 不同宿主版本/加载顺序下两种读法都可能先可用，所以都试一遍，取第一个带 pick 的。
     * @returns {{pick: Function}|null}
     */
    function resolveDirectoryPicker() {
      const candidates = []
      const push = (value) => { try { if (value) candidates.push(value) } catch (e) { /* 未注入/未挂载：跳过 */ } }
      try { if (hostCtx && typeof hostCtx.get === 'function') push(hostCtx.get('remote.directoryPicker')) } catch (e) {}
      try {
        const remote = hostCtx && typeof hostCtx.get === 'function' ? hostCtx.get('remote') : null
        if (remote) push(remote.directoryPicker)
      } catch (e) {}
      try { if (hostCtx && hostCtx.remote) push(hostCtx.remote.directoryPicker) } catch (e) {}
      for (const candidate of candidates) {
        if (candidate && typeof candidate.pick === 'function') return candidate
      }
      return null
    }

    /**
     * 调宿主的目录选择器（macOS Finder / Windows 资源管理器 / Linux zenity）。
     * 走 `ctx.get('remote').directoryPicker.pick()`——与「添加工作区」同一个 Remote 命名空间，
     * 后端由 @deepseek-ai/dsh-host-directory-picker-auto 在启动时决定：本机回环 + 有显示桌面时是原生对话框，
     * 远程 / SSH / 纯浏览器环境会退化成 browse（没有 pick），此时返回 unavailable 让调用方提示手输。
     * @returns {Promise<{path?: string|null, unavailable?: boolean, error?: {code?: string, message?: string}}>}
     */
    async function pickDirectoryViaHost() {
      const picker = resolveDirectoryPicker()
      if (!picker) return { unavailable: true }
      const result = await picker.pick()
      // 正常形态是 RemoteResult `{ ok, value }`；兼容直接返回路径 / null 的宿主版本。
      if (result === null || typeof result === 'string') return { path: result }
      if (!result || result.ok !== true) {
        const error = (result && result.error) || { code: 'unknown', message: '目录选择失败' }
        return { error }
      }
      return { path: result.value === undefined ? null : result.value }
    }

    /** 首屏主题只取一次并冻结：它进了 iframe 的 src，若跟着变会让 iframe 重载（丢滚动位置）。 */
    function bootSchemeOnce() {
      if (bootScheme === undefined) bootScheme = readScheme()
      return bootScheme
    }

    /** 把主题下发给画布 iframe。抽成函数是为了离线冒烟能断言（测试里拿不到真 contentWindow）。 */
    function postThemeToFrame(frame, theme) {
      if (theme !== 'light' && theme !== 'dark') return false
      try {
        const win = frame && frame.contentWindow
        if (!win || typeof win.postMessage !== 'function') return false
        win.postMessage({ channel: 'dsh-short-video-studio', type: 'theme', theme }, window.location.origin)
        return true
      } catch (e) {
        return false // 跨源/尚未挂载：下次 theme/change 或 onLoad 会再试
      }
    }

    /** 订阅宿主配色方案变化（画布组件用；返回退订函数）。 */
    function subscribeScheme(fn) {
      schemeListeners.add(fn)
      return () => { schemeListeners.delete(fn) }
    }

    /**
     * 订阅宿主主题变化（ui-theme 的 `theme/change` 在偏好切换与系统配色变化时都会发）。
     * 宿主没有事件能力时退化为「只在挂载/iframe load 时读一次」——主题仍然跟随，
     * 只是运行中切换要等下一次重挂载。宁可降级，也不能让 apply 抛错把整个浏览器半拖垮。
     */
    function watchTheme(ctx) {
      hostCtx = ctx
      if (!ctx || typeof ctx.on !== 'function') return
      ctx.on('theme/change', () => {
        const next = readScheme()
        for (const fn of schemeListeners) {
          try { fn(next) } catch (e) { /* 单个订阅者抛错不影响其他 */ }
        }
      })
    }

    // 两个家（会话区视图 tab / 右侧栏 pane body）共用这一层外壳：
    // 右栏 pane body 是「有确定高度的块级滚动容器」，这里靠 height:100% 撑满；
    // flex:1 则覆盖父级是 flex 列（会话区视图槽）的情况。两者同时给才在两种家里都铺满。
    const shellStyle = {
      display: 'flex',
      flexDirection: 'column',
      flex: '1 1 auto',
      width: '100%',
      height: '100%',
      minWidth: 0,
      minHeight: 0,
      boxSizing: 'border-box',
      // 跟随宿主主题的底：这里是「装 iframe 的外壳」，只在 iframe 首帧前可见，
      // 用宿主变量才不会有「深色应用里闪一下浅色」。
      background: 'var(--dsw-alias-bg-base, #f6f7f9)',
    }
    const frameStyle = {
      flex: 1,
      width: '100%',
      minHeight: 0,
      border: 0,
      background: 'var(--dsw-alias-bg-base, #f6f7f9)',
    }
    const emptyStyle = {
      display: 'grid',
      placeContent: 'center',
      gap: 8,
      height: '100%',
      padding: 32,
      color: '#70757f',
      textAlign: 'center',
    }

    function CanvasView(props) {
      const sessionId = props.sessionId
      const useWorkspaces = props.useWorkspaces
      const inputActions = props.inputActions
      const iframeRef = React.useRef(null)
      // 当前宿主配色方案（'light' / 'dark' / null=未知）。宿主切主题时经 schemeListeners 更新。
      const [scheme, setScheme] = React.useState(readScheme)
      // 首屏主题冻结一次（进了 src 就不再变，否则 iframe 会重载）
      const boot = bootSchemeOnce()

      const workspace = useWorkspaces
        ? useWorkspaces((state) => state.items.find((item) => item.sessionIds.includes(sessionId)))
        : null

      React.useEffect(() => {
        const receive = (event) => {
          if (event.origin !== window.location.origin) return
          if (event.source !== iframeRef.current?.contentWindow) return
          const data = event.data
          if (!data || data.channel !== 'dsh-short-video-studio') return
          if (data.type === 'ask-ai' && typeof data.text === 'string' && inputActions && typeof inputActions.setDraft === 'function') {
            inputActions.setDraft(data.text)
          }
        }
        window.addEventListener('message', receive)
        return () => window.removeEventListener('message', receive)
      }, [inputActions])

      // 订阅宿主主题变化 → setScheme 触发重渲染 → 下面的 effect 把新主题 postMessage 给 iframe
      React.useEffect(() => subscribeScheme(setScheme), [])

      // 主题变化时下发给画布（iframe 已挂载才有 contentWindow；未挂载时由 onLoad 兜底）
      React.useEffect(() => { postThemeToFrame(iframeRef.current, scheme) }, [scheme])

      if (!workspace) {
        return React.createElement(
          'div',
          { style: emptyStyle },
          React.createElement('strong', null, '画布需要工作区'),
          React.createElement('span', null, '请从已注册的 DeepSeek Harness 工作区打开本会话。'),
        )
      }

      const query = new URLSearchParams({
        sessionId: String(sessionId),
        workspaceId: String(workspace.workspaceId),
      })

      return React.createElement(
        'section',
        { style: shellStyle, 'aria-label': '短视频画布' },
        React.createElement('iframe', {
          ref: iframeRef,
          title: '短视频画布',
          src: ROUTE_ROOT + '/?' + query.toString() + (boot ? '&theme=' + boot : ''),
          style: frameStyle,
          // 每次加载都补一次当前主题（首屏可能因时序错过 postMessage）
          onLoad: () => postThemeToFrame(iframeRef.current, readScheme()),
          sandbox: 'allow-downloads allow-forms allow-modals allow-popups allow-same-origin allow-scripts',
        }),
      )
    }

    // ComfyUI 设置卡片（DSH 设置页 settings.section）
    const CONFIG_API = ROUTE_ROOT + '/api/config'
    const WORKFLOWS_API = ROUTE_ROOT + '/api/workflows'
    const ARCHIVE_STATUS_API = ROUTE_ROOT + '/api/archive/status'
    const ARCHIVE_SYNC_API = ROUTE_ROOT + '/api/archive/sync'
    const CAPABILITY_OPTIONS = [
      'image.text2image', 'image.image2image', 'video.text2video',
      'video.image2video', 'video.reference2video', 'audio.tts', 'audio.music',
    ]
    // 档位词汇表（受控枚举，与 lib/manifest.js 的 TIERS 一致）
    const TIER_OPTIONS = ['fast', 'balanced', 'quality']

    function ComfyUISettings() {
      const [cfg, setCfg] = React.useState(null)
      const [registry, setRegistry] = React.useState(null)
      const [selWorkflow, setSelWorkflow] = React.useState('')
      const [importText, setImportText] = React.useState('')
      const [importId, setImportId] = React.useState('')
      const [importCapability, setImportCapability] = React.useState('image.text2image')
      const [importName, setImportName] = React.useState('')
      const [importGroup, setImportGroup] = React.useState('')
      const [importTier, setImportTier] = React.useState('')
      const [msg, setMsg] = React.useState('加载中…')
      // 归档搬迁：状态（配置 / 探测 / 索引 / 最近操作）与操作提示
      const [archiveStatus, setArchiveStatus] = React.useState(null)
      const [archiveMsg, setArchiveMsg] = React.useState('')
      const [pickingDir, setPickingDir] = React.useState(false)
      // 新增策略表单：哪个能力展开着、策略名、逐档选择
      const [newStratCap, setNewStratCap] = React.useState('')
      const [newStratName, setNewStratName] = React.useState('')
      const [newStratTiers, setNewStratTiers] = React.useState({})
      const [editStratCap, setEditStratCap] = React.useState('')
      const [editStratId, setEditStratId] = React.useState('')
      // 内置默认策略的「编辑档位」：内置策略不是用户对象、没有 id，所以用独立开关，
      // 保存时写的是**逐档显式选择**（cfg.tiers），而不是新增一条自建策略。
      const [editBuiltinCap, setEditBuiltinCap] = React.useState('')
      const [renameCap, setRenameCap] = React.useState('')
      const [renameId, setRenameId] = React.useState('')
      const [renameText, setRenameText] = React.useState('')

      React.useEffect(() => {
        Promise.all([
          fetch(CONFIG_API).then((r) => r.json()),
          fetch(WORKFLOWS_API).then((r) => r.json()),
          fetch(ARCHIVE_STATUS_API).then((r) => r.json()).catch(() => null),
        ]).then(([c, w, a]) => {
          if (c && c.ok) setCfg(c.config)
          if (w && w.ok) setRegistry(w)
          if (a && a.ok) setArchiveStatus(a)
          setMsg('')
        }).catch((e) => setMsg('加载失败: ' + e))
      }, [])

      if (!cfg || !registry) return React.createElement('div', { style: { padding: 16 } }, msg)

      const setTop = (k, v) => setCfg({ ...cfg, [k]: v })
      // 字段行统一栅格：左标签定宽 + 右控件撑满剩余宽度（minmax(0,1fr) 保证能收缩、不顶破边框）
      const field = (label, value, onChange, type) =>
        React.createElement('label', { style: { display: 'grid', gridTemplateColumns: '190px minmax(0, 1fr)', gap: 10, alignItems: 'center', margin: '6px 0', minWidth: 0 } },
          React.createElement('span', { title: label, style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #cfd3d6)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, label),
          React.createElement('input', {
            value: value ?? '', type: type || 'text',
            style: ctrlStyle,
            onChange: (e) => onChange(e.target.value),
          }),
        )

      const post = (url, body, method) =>
        fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
          .then((r) => r.json())

      /** 重新拉归档状态（保存配置 / 手动同步 / 打开面板后都刷新一次）。 */
      const refreshArchiveStatus = () =>
        fetch(ARCHIVE_STATUS_API).then((r) => r.json())
          .then((d) => { if (d && d.ok) setArchiveStatus(d); return d })
          .catch(() => null)

      /** 手动对账：补搬「已归档但画布还在工作区」与会「已取消归档但画布还在归档区」的会话。 */
      const syncArchive = () => {
        setArchiveMsg('同步中…')
        post(ARCHIVE_SYNC_API, {}, 'POST')
          .then((d) => {
            if (!d || !d.ok) {
              setArchiveMsg('同步失败: ' + ((d && (d.error || d.skipped)) || '未知错误'))
              return
            }
            if (d.configured === false) {
              setArchiveMsg('未配置归档路径：' + (d.skipped || '') )
              return
            }
            setArchiveMsg('同步完成 ✓ 搬出 ' + (d.archivedMoved || 0) + ' 个，回迁 ' + (d.restored || 0) + ' 个' +
              (d.errors && d.errors.length ? '（' + d.errors.length + ' 个错误：' + d.errors.slice(0, 2).join('；') + '）' : ''))
            refreshArchiveStatus()
          })
          .catch((e) => setArchiveMsg('同步失败: ' + e))
      }

      /** 「浏览…」：打开系统目录选择器，选中后直接写进 cfg 并保存（用户不必再滚到底部）。 */
      const pickArchiveDir = () => {
        if (pickingDir) return
        setPickingDir(true)
        setArchiveMsg('等待系统目录选择…')
        Promise.resolve()
          .then(() => pickDirectoryViaHost())
          .then((picked) => {
            if (picked.unavailable) {
              setArchiveMsg('当前环境没有可用的系统目录选择器（远程 / SSH / 纯浏览器），请直接输入路径')
              return null
            }
            if (picked.error) {
              setArchiveMsg('选择失败：' + (picked.error.message || picked.error.code || '未知错误'))
              return null
            }
            if (!picked.path) {
              setArchiveMsg('已取消选择')
              return null
            }
            const next = { ...cfg, archiveRoot: picked.path }
            setCfg(next)
            setArchiveMsg('已选择：' + picked.path + '（自动保存中…）')
            return post(CONFIG_API, next, 'POST').then((d) => {
              setArchiveMsg(d && d.ok
                ? '已选择并保存 ✓ ' + picked.path
                : '已选择，但保存失败：' + ((d && (d.error || d.errors)) || ''))
              if (d && d.ok) refreshArchiveStatus()
            })
          })
          .catch((e) => setArchiveMsg('选择失败：' + e))
          .finally(() => setPickingDir(false))
      }

      const saveConfig = () => {
        setMsg('保存中…')
        post(CONFIG_API, cfg, 'POST')
          .then((d) => {
            setMsg(d && d.ok ? '已保存 ✓' : '保存失败: ' + ((d && d.error) || (d && d.errors) || ''))
            if (d && d.ok) refreshArchiveStatus()
          })
          .catch((e) => setMsg('保存失败: ' + e))
      }

      // 「界面」里的选择型项**改选即保存**（同本页策略单选的做法）。为什么不走底部「保存配置」：
      // 换家后用户的下一步就是刷新页面，若还要求先滚到底部保存，很容易改完直接刷新 → 改动丢失。
      const setCanvasHome = (v) => {
        const next = { ...cfg, canvasHome: v }
        setCfg(next)
        setMsg('保存中…')
        post(CONFIG_API, next, 'POST')
          .then((d) => setMsg(d && d.ok ? '已保存 ✓ · 刷新页面后生效' : '保存失败: ' + ((d && d.error) || '')))
          .catch((e) => setMsg('保存失败: ' + e))
      }

      const setDefault = (cap, wid) => {
        const next = { ...cfg, preferred: { ...(cfg.preferred || {}), [cap]: [wid] } }
        setCfg(next)
        post(CONFIG_API, next, 'POST')
          .then((d) => {
            setMsg(d && d.ok ? '默认已更新 ✓' : '更新失败: ' + ((d && d.error) || ''))
            if (d && d.ok) return refreshRegistry()
          })
          .catch((e) => setMsg('更新失败: ' + e))
      }

      const refreshRegistry = () =>
        fetch(WORKFLOWS_API).then((r) => r.json()).then((w) => { if (w && w.ok) setRegistry(w) })

      // ---- 档位选择（策略＝整组预设快照；逐档下拉＝自由组合）------------------
      const saveTiers = (next, okMsg) => {
        setCfg(next)
        post(CONFIG_API, next, 'POST')
          .then((d) => {
            setMsg(d && d.ok ? okMsg + ' ✓' : '保存失败: ' + ((d && d.error) || (d && d.errors) || ''))
            if (d && d.ok) return refreshRegistry()
          })
          .catch((e) => setMsg('保存失败: ' + e))
      }
      // 策略＝**用户自己命名的档位组合**（内置默认那条＝跟随注册表首选）。
      // 选中内置默认 → 清空该能力的显式选择（跟随注册表首选，不再被快照冻住）；
      // 选中用户策略 → 写入它的档位快照（点选即快照，不做活引用）。
      const applyStrategy = (cap, strategy) => {
        const tiers = { ...(cfg.tiers || {}) }
        if (strategy.builtin) delete tiers[cap]
        else tiers[cap] = { ...strategy.tiers }
        saveTiers({ ...cfg, tiers, strategyOf: { ...(cfg.strategyOf || {}), [cap]: strategy.id } }, `已应用策略「${strategy.label}」`)
      }
      // ---- 内置默认策略的编辑（点「编辑档位」才展开多档表单）---------------------
      // 语义：内置默认 = 跟随注册表首选。编辑它 = 把挑出来的档位写成**显式逐档选择**（cfg.tiers），
      // 与下面的逐档下拉等价，只是一次配齐；没挑的档位继续跟随注册表首选。
      const openBuiltinEditor = (cap, c) => {
        const eff = {}
        for (const t of c.tiers || []) {
          const id = ((cfg.tiers || {})[cap] || {})[t] || ((c.effective || {})[t]) || (c.selection || {})[t] || ''
          if (id) eff[t] = id
        }
        setEditBuiltinCap(cap)
        setEditStratCap(''); setEditStratId('')
        setNewStratCap(cap); setNewStratName(''); setNewStratTiers(eff)
      }
      const closeStrategyForm = () => {
        setNewStratCap(''); setNewStratName(''); setNewStratTiers({})
        setEditStratCap(''); setEditStratId(''); setEditBuiltinCap('')
      }
      const saveBuiltinTiers = (cap) => {
        const picked = {}
        for (const [t, v] of Object.entries(newStratTiers)) if (v) picked[t] = v
        if (!Object.keys(picked).length) { setMsg('至少挑一个档位（≥1 个即可，只挑一个也行）'); return }
        const next = {
          ...cfg,
          tiers: { ...(cfg.tiers || {}), [cap]: picked },
          strategyOf: { ...(cfg.strategyOf || {}), [cap]: '' },
        }
        closeStrategyForm()
        saveTiers(next, `已把内置默认改为逐档选择（${Object.keys(picked).join(' / ')}）`)
      }
      const resetToBuiltin = (cap) => {
        if (!window.confirm('恢复为「跟随注册表首选」？（清掉该能力的逐档显式选择）')) return
        const tiers = { ...(cfg.tiers || {}) }
        delete tiers[cap]
        saveTiers({ ...cfg, tiers, strategyOf: { ...(cfg.strategyOf || {}), [cap]: '' } }, `已恢复：${cap} 跟随注册表首选`)
      }

      // ---- 用户策略：新增 / 重命名 / 删除（写入 cfg.strategies，按能力分组）---------
      const strategiesOf = (cap) => {
        const raw = (cfg.strategies || {})[cap]
        return Array.isArray(raw) ? raw : []
      }
      const saveStrategies = (cap, list, okMsg, extra = {}) =>
        saveTiers({ ...cfg, strategies: { ...(cfg.strategies || {}), [cap]: list }, ...extra }, okMsg)
      // 新增与编辑共用一套表单：编辑＝就地替换该策略（id 不变）并重新选用
      const saveStrategyForm = (cap) => {
        if (editStratCap === cap && editStratId) return updateStrategy(cap, editStratId)
        return addStrategy(cap)
      }
      const updateStrategy = (cap, id) => {
        const name = newStratName.trim()
        if (!name) { setMsg('请先填策略名'); return }
        const tiers = {}
        for (const [t, v] of Object.entries(newStratTiers)) if (v) tiers[t] = v
        if (!Object.keys(tiers).length) { setMsg('至少挑一个档位（≥1 个即可，只挑一个也行）'); return }
        const clash = strategiesOf(cap).some((s) => s.id !== id && (s.name || '').trim() === name)
        if (clash) { setMsg('同名策略已存在：' + name); return }
        saveStrategies(cap, strategiesOf(cap).map((s) => (s.id === id ? { ...s, name, tiers } : s)), `已更新策略「${name}」`, {
          tiers: { ...(cfg.tiers || {}), [cap]: { ...tiers } },
          strategyOf: { ...(cfg.strategyOf || {}), [cap]: id },
        })
        setNewStratCap(''); setNewStratName(''); setNewStratTiers({}); setEditStratCap(''); setEditStratId('')
      }
      const addStrategy = (cap) => {
        const name = newStratName.trim()
        if (!name) { setMsg('请先填策略名'); return }
        const tiers = {}
        for (const [t, v] of Object.entries(newStratTiers)) if (v) tiers[t] = v
        if (!Object.keys(tiers).length) { setMsg('至少挑一个档位（≥1 个即可，只挑一个也行）'); return }
        if (strategiesOf(cap).some((s) => (s.name || '').trim() === name)) { setMsg('同名策略已存在：' + name); return }
        const id = 's-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
        // 新增即选用：写策略清单 + 该能力的档位快照 + 选中标记
        saveStrategies(cap, [...strategiesOf(cap), { id, name, tiers }], `已新增并选用策略「${name}」`, {
          tiers: { ...(cfg.tiers || {}), [cap]: { ...tiers } },
          strategyOf: { ...(cfg.strategyOf || {}), [cap]: id },
        })
        setNewStratCap(''); setNewStratName(''); setNewStratTiers({})
      }
      const renameStrategy = (cap, id) => {
        const name = renameText.trim()
        if (!name) { setMsg('策略名不能为空'); return }
        saveStrategies(cap, strategiesOf(cap).map((s) => (s.id === id ? { ...s, name } : s)), `已重命名为「${name}」`)
        setRenameCap(''); setRenameId(''); setRenameText('')
      }
      const deleteStrategy = (cap, id, name) => {
        if (!window.confirm('删除策略「' + name + '」？（只删这条策略，当前档位选择保持原样）')) return
        const extra = {}
        if ((cfg.strategyOf || {})[cap] === id) extra.strategyOf = { ...(cfg.strategyOf || {}), [cap]: '' }
        saveStrategies(cap, strategiesOf(cap).filter((s) => s.id !== id), '已删除策略「' + name + '」', extra)
      }

      const importWf = () => {
        let m
        try { m = JSON.parse(importText) } catch (e) { setMsg('JSON 解析失败: ' + e); return }
        const isRaw = m && typeof m === 'object' && !Array.isArray(m) && m.id === undefined && m.graph === undefined
        let payload = m
        if (isRaw) {
          if (!importCapability) { setMsg('原始导出需填写「能力 capability」'); return }
          if (!importId && !(importGroup && importTier)) { setMsg('原始导出需填写「工作流 id」，或填「组名 + 档位」由系统按 <组名>-<档位> 命名'); return }
          payload = {
            raw: m, id: importId || undefined, capability: importCapability, displayName: importName || importId || importGroup,
            group: importGroup || undefined, tier: importTier || undefined,
          }
        } else if (importTier || importGroup) {
          // 清单 JSON 导入：表单里的组名/档位覆盖清单字段（同名成组、一档一文件）
          payload = { ...m, group: importGroup || m.group, tier: importTier || m.tier }
        }
        setMsg('导入中…')
        post(WORKFLOWS_API, payload, 'POST').then((d) => {
          if (d && d.ok) {
            setImportText('')
            setMsg('已导入 ✓' + (d.todos && d.todos.length ? '（' + d.todos.length + ' 处语义绑定需手动补）' : ''))
            return refreshRegistry()
          }
          setMsg('导入失败: ' + ((d && d.errors && d.errors.join('; ')) || (d && d.error) || ''))
        }).catch((e) => setMsg('导入失败: ' + e))
      }

      const deleteWf = (id) => {
        if (!window.confirm('删除工作流清单 ' + id + '？')) return
        setMsg('删除中…')
        fetch(WORKFLOWS_API + '?id=' + encodeURIComponent(id), { method: 'DELETE' }).then((r) => r.json()).then((d) => {
          if (d && d.ok) { setMsg('已删除 ✓'); return refreshRegistry() }
          setMsg('删除失败: ' + ((d && d.message) || ''))
        }).catch((e) => setMsg('删除失败: ' + e))
      }

      const capabilities = registry.capabilities || []
      const allWorkflows = capabilities.flatMap((c) => (c.workflows || []).map((w) => ({ ...w, capability: c.capability })))
      const sel = allWorkflows.find((w) => w.id === selWorkflow) || allWorkflows[0] || null
      const overrides = cfg.assetOverrides || {}

      // ---- 统一控件与栅格样式（防溢出：所有可收缩容器都带 minWidth:0）-------
      // 统一高度：input/select/button 同高（浏览器默认渲染高度不一致，会显得"排不齐"）
      const ctrlStyle = {
        width: '100%', maxWidth: '100%', minWidth: 0, boxSizing: 'border-box', height: 30,
        padding: '0 8px', borderRadius: 6,
        border: '1px solid var(--dsw-alias-border-l2, #ffffff1f)',
        background: 'var(--dsw-alias-bg-layer-1, #232324)',
        color: 'var(--dsw-alias-label-primary, #f9fafb)',
        colorScheme: 'inherit',
      }
      const btnStyle = {
        height: 30, boxSizing: 'border-box', padding: '0 16px', borderRadius: 6, cursor: 'pointer', whiteSpace: 'nowrap',
        border: '1px solid var(--dsw-alias-border-l2, #ffffff1f)',
        background: 'var(--dsw-alias-interactive-bg-hover, #ffffff14)',
        color: 'var(--dsw-alias-label-primary, #f9fafb)',
      }
      // auto-fit：窄面板自动从 3 列折成 2/1 列，永远不会把控件挤出边框
      const grid2 = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginBottom: 8 }
      const grid3 = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 8 }
      const small = { color: 'var(--dsw-alias-label-secondary, #cfd3d6)', fontSize: 12, margin: '4px 0', lineHeight: 1.6, overflowWrap: 'anywhere', minWidth: 0 }
      // 11px 小字用 secondary 而非 caption：caption 在浅色主题下只有 3.7:1（低于 AA 4.5）
      const noteStyle = { ...small, fontSize: 11, color: 'var(--dsw-alias-label-secondary, #cfd3d6)', margin: '3px 0 0', lineHeight: 1.5 }
      const formField = (label, control) => React.createElement('label', { style: { display: 'block', minWidth: 0 } },
        React.createElement('span', { style: { display: 'block', fontSize: 12, color: 'var(--dsw-alias-label-secondary, #cfd3d6)', marginBottom: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, label),
        control,
      )

      // 档位下拉的选项文本：只放**短 id + 加速标记 + 实测耗时 + 可用性**。
      // 不要在这里放长显示名/长 id——option 文本会撑大 select 的 min-content 宽度，
      // 把控件顶出容器边框（这是配置页溢出的根因）。完整 id 放控件下方提示行。
      const optionLabel = (short, w) => {
        let t = short
        if (w.accel) t += ' ⚡' + w.accel
        t += w.estSeconds ? ' · 约 ' + Math.round(w.estSeconds) + 's' : ' · 耗时未知'
        if (w.available === false) t += ' ✗ 缺 ' + (w.missingNodes || []).join('、')
        else if (w.available === null) t += ' ? 可用性未知'
        return t
      }

      // 分档能力：策略条目（整组预设）+ 逐档实现（自由组合）+ 未分级清单
      const tieredBlock = (c) => {
        const cur = (cfg.tiers || {})[c.capability] || {}
        const groups = c.groups || []
        const shortIdOf = (id) => {
          const g = groups.find((x) => id.startsWith(x.id + '-'))
          return g ? id.slice(g.id.length + 1) : id
        }
        const accelOf = (id) => (((c.workflows || []).find((x) => x.id === id)) || {}).accel || ''
        // 策略：一条**内置默认** + 用户自建（可命名、可删除）。
        // 选中态由注册表算好（s.selected）；都不匹配 → 显示「自定义」并允许用户把它存成一条命名策略。
        const strategies = c.strategies || []
        // 只列**这条策略提供**的档位：没挑的档位不属于它（不是"跟随默认"），故不写出来
        // 策略摘要＝**只读**的「这条策略实际会用什么」。内置默认取后端算好的 effective
        // （含 preferred 家族序 / pins），否则 UI 会把「配置指向 qwen 家族」显示成 flux（撒谎）。
        const availOf = (id) => {
          const hit = (c.groups || []).flatMap((g) => Object.values(g.tiers || {}).flat()).find((w) => w.id === id)
          return hit ? hit.available : null
        }
        const tierSummary = (s) => {
          const src = s.builtin ? (c.effective || {}) : (s.tiers || {})
          const rows = (c.tiers || []).filter((t) => src[t]).map((t) => {
            const id = src[t]
            const av = availOf(id)
            const meta = (c.groups || []).flatMap((g) => Object.values(g.tiers || {}).flat()).find((w) => w.id === id)
            const cost = meta && meta.estSeconds ? `（约 ${Math.round(meta.estSeconds)}s）` : ''
            return t + ' → ' + id + (accelOf(id) ? ' ⚡' : '') + cost + (av === false ? ' ✗缺节点' : '')
          })
          return rows.join('　｜　') || '（未指定档位）'
        }
        const strategyRow = (s) =>
          React.createElement('div', { key: s.id, style: { display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto', gap: 6, alignItems: 'start', margin: '5px 0' } },
            React.createElement('input', {
              type: 'radio', name: 'strategy-' + c.capability, checked: Boolean(s.selected), style: { marginTop: 3 },
              onChange: () => applyStrategy(c.capability, s),
            }),
            React.createElement('span', { style: { minWidth: 0, cursor: 'pointer' }, onClick: () => applyStrategy(c.capability, s) },
              React.createElement('span', { style: { display: 'block' } }, s.label + (s.builtin ? '' : '') + (s.available === false ? ' ✗ 所选实现缺节点' : '')),
              React.createElement('span', { style: { display: 'block', ...noteStyle } }, tierSummary(s)),
            ),
            s.builtin
              ? React.createElement('span', { style: { display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' } },
                  React.createElement('span', { style: noteStyle }, '内置默认'),
                  React.createElement('button', {
                    onClick: () => (editBuiltinCap === c.capability ? closeStrategyForm() : openBuiltinEditor(c.capability, c)),
                    style: { ...btnStyle, padding: '2px 8px', fontSize: 12 },
                  }, editBuiltinCap === c.capability ? '收起' : '编辑档位'),
                  Object.keys(cur).length
                    ? React.createElement('button', { onClick: () => resetToBuiltin(c.capability), style: { ...btnStyle, padding: '2px 8px', fontSize: 12 } }, '恢复跟随首选')
                    : null,
                )
              : React.createElement('span', { style: { display: 'flex', gap: 4 } },
                  renameCap === c.capability && renameId === s.id
                    ? React.createElement(React.Fragment, null,
                        React.createElement('input', { value: renameText, onChange: (e) => setRenameText(e.target.value), style: { ...ctrlStyle, width: 120, padding: '2px 6px' } }),
                        React.createElement('button', { onClick: () => renameStrategy(c.capability, s.id), style: { ...btnStyle, padding: '2px 8px', fontSize: 12 } }, '存'),
                        React.createElement('button', { onClick: () => { setRenameCap(''); setRenameId('') }, style: { ...btnStyle, padding: '2px 8px', fontSize: 12 } }, '取消'),
                      )
                    : React.createElement(React.Fragment, null,
                        React.createElement('button', { onClick: () => { setRenameCap(c.capability); setRenameId(s.id); setRenameText(s.label) }, style: { ...btnStyle, padding: '2px 8px', fontSize: 12 } }, '重命名'),
                        React.createElement('button', {
                          onClick: () => {
                            if (editStratCap === c.capability && editStratId === s.id) { setEditStratCap(''); setEditStratId('') } else {
                              setEditStratCap(c.capability); setEditStratId(s.id)
                              setNewStratCap(c.capability); setNewStratName(s.label); setNewStratTiers({ ...(s.tiers || {}) })
                            }
                          },
                          style: { ...btnStyle, padding: '2px 8px', fontSize: 12 },
                        }, '编辑档位'),
                        React.createElement('button', { onClick: () => deleteStrategy(c.capability, s.id, s.label), style: { ...btnStyle, padding: '2px 8px', fontSize: 12 } }, '删除'),
                      ),
                ),
          )
        const anySelected = strategies.some((s) => s.selected)
        const strategyRows = strategies.map(strategyRow)
        // 同一档位有 preserve / regenerate 两类实现时（video.refine），把「按策略分两类」写在策略列表后面：
        // 否则用户只会看到「当前生效：x2」，看不出同档还有会重画的实现（也不会知道要显式 strategy）。
        {
          const impls = (c.groups || []).flatMap((g) => Object.values(g.tiers || {}).flat())
          const keep = impls.filter((w) => w.redraw === false)
          const redraw = impls.filter((w) => w.redraw === true)
          if (keep.length && redraw.length) {
            strategyRows.push(React.createElement('div', { key: '__refine-strategies', style: { ...noteStyle, margin: '2px 0 6px' } },
              '同档按策略分两类：',
              React.createElement('span', { style: { display: 'block' } }, '· preserve（只放大、不改内容）：' + keep.map((w) => shortIdOf(w.id)).join(' / ')),
              React.createElement('span', { style: { display: 'block' } }, '· regenerate（重画内容、需显式 strategy）：' + redraw.map((w) => shortIdOf(w.id)).join(' / ')),
            ))
          }
        }
        if (!anySelected && Object.keys(cur).length) {
          strategyRows.push(React.createElement('div', { key: '__custom', style: { display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: 6, margin: '5px 0' } },
            React.createElement('input', { type: 'radio', name: 'strategy-' + c.capability, checked: true, readOnly: true, style: { marginTop: 3 } }),
            React.createElement('span', { style: noteStyle }, '自定义（逐档自由组合，未保存为策略）'),
          ))
        }

        // 「新增策略」/「编辑用户策略」/「编辑内置默认」共用同一套表单：
        //   editingBuiltin → 保存为**逐档显式选择**（cfg.tiers），不需要策略名；
        //   editing        → 就地替换该自建策略（id 不变）并重新选用。
        const editing = editStratCap === c.capability && Boolean(editStratId)
        const editingBuiltin = editBuiltinCap === c.capability
        const formOpen = newStratCap === c.capability
        const newStrategyForm = formOpen
          ? React.createElement('div', { style: { margin: '6px 0 2px', padding: '8px 10px', border: '1px dashed var(--dsw-alias-border-l2, #ffffff26)', borderRadius: 8 } },
              editingBuiltin
                ? null
                : React.createElement('div', { style: { display: 'grid', gridTemplateColumns: '72px minmax(0, 1fr)', gap: 10, alignItems: 'center', margin: '2px 0' } },
                    React.createElement('span', { style: small }, '策略名'),
                    React.createElement('input', { value: newStratName, placeholder: '例如：快出片（PDD + Sol）', onChange: (e) => setNewStratName(e.target.value), style: ctrlStyle }),
                  ),
              React.createElement('div', { style: { ...noteStyle, margin: '2px 0 4px' } },
                editingBuiltin
                  ? '编辑**内置默认**：挑完保存后，这些档位就按你选定的实现走（写成逐档显式选择，与下面的逐档下拉等价，只是可以一次配齐）。没挑的档位继续跟随注册表首选。'
                  : '只挑你关心的档位就行（≥1 个即可，挑一个两个都可以）。没挑的档位不属于这条策略：请求那个档位会显式报错，不会回退到别的实现——想全都能出就三档都挑。'),
              (c.tiers || []).map((tier) => {
                const withTier = groups.filter((g) => ((g.tiers || {})[tier] || []).length > 0)
                return React.createElement('div', { key: 'ns-' + tier, style: { display: 'grid', gridTemplateColumns: '72px minmax(0, 1fr)', gap: 10, alignItems: 'center', margin: '5px 0' } },
                  React.createElement('span', { style: small }, tier),
                  React.createElement('div', { style: { minWidth: 0 } },
                    React.createElement('select', { value: newStratTiers[tier] || '', onChange: (e) => setNewStratTiers({ ...newStratTiers, [tier]: e.target.value }), style: ctrlStyle },
                      React.createElement('option', { value: '' }, editingBuiltin ? '（不选＝继续跟随注册表首选）' : '（不选＝这条策略不含这一档）'),
                      withTier.map((g) => React.createElement('optgroup', { key: g.id, label: g.displayName },
                        (g.tiers[tier] || []).map((w) => React.createElement('option', { key: w.id, value: w.id, disabled: w.available === false }, optionLabel(shortIdOf(w.id), w))))),
                    ),
                    React.createElement('div', { style: noteStyle },
                      '当前生效：' + ((c.effective || {})[tier] || '—') +
                      (withTier.flatMap((g) => g.tiers[tier] || []).some((w) => w.id === (c.effective || {})[tier] && w.available === false) ? '　✗ 缺节点' : '')),
                  ),
                )
              }),
              React.createElement('div', { style: { display: 'flex', gap: 6, marginTop: 6 } },
                React.createElement('button', {
                  onClick: () => (editingBuiltin ? saveBuiltinTiers(c.capability) : saveStrategyForm(c.capability)),
                  style: { ...btnStyle, padding: '3px 12px', fontSize: 12 },
                }, editingBuiltin ? '保存为逐档选择' : (editing ? '保存修改' : '保存并选用')),
                React.createElement('button', { onClick: closeStrategyForm, style: { ...btnStyle, padding: '3px 12px', fontSize: 12 } }, '取消'),
              ),
            )
          : null

        const unclassified = (c.unclassified || []).length
          ? React.createElement('div', { style: small }, '未分级清单（不参与档位解析；要启用请迁移成「一档一清单」或由管理员在配置里针实现）：' + c.unclassified.map((w) => w.id).join('、'))
          : null
        const userRows = (c.workflows || []).filter((w) => w.source === 'user').map((w) =>
          React.createElement('div', { key: w.id, style: { ...small, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8, alignItems: 'center', margin: '2px 0' } },
            React.createElement('span', { style: { minWidth: 0 } }, '用户清单：' + w.id + (w.tier ? '（' + w.tier + ' 档）' : '（未分级）')),
            React.createElement('button', { onClick: () => deleteWf(w.id), style: { ...btnStyle, padding: '2px 10px', fontSize: 12 } }, '删除'),
          ),
        )
        return React.createElement('div', { key: c.capability, style: { margin: '10px 0', padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l1, #ffffff0f)', borderRadius: 8, minWidth: 0 } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
            React.createElement('strong', null, c.capability),
            React.createElement('span', { style: { ...small, margin: 0 } }, '档位：' + (c.tiers || []).join(' / ')),
          ),
          React.createElement('div', { style: { ...small, margin: '2px 0 6px' } }, '策略＝一套档位组合（点选即写入配置快照）。默认只列策略与它实际会用的实现；要改动就点该条策略的「编辑档位」（内置默认＝跟随注册表首选，改它即写成逐档显式选择），或「新增策略」把一套组合存成自己的命名策略。'),
          strategyRows.length
            ? React.createElement('div', null,
                React.createElement('div', { style: { ...small, margin: '4px 0 2px' } }, '策略（单选）：内置默认＝跟随注册表首选（可「编辑档位」改成逐档显式选择）；自建策略只提供它挑过的档位（没有的档位下面不显示、请求会显式报错）'),
                strategyRows,
                React.createElement('div', { style: { margin: '4px 0 2px' } },
                  React.createElement('button', { onClick: () => { const open = formOpen && !editing && !editingBuiltin; if (open) closeStrategyForm(); else { closeStrategyForm(); setNewStratCap(c.capability) } }, style: { ...btnStyle, padding: '2px 10px', fontSize: 12 } },
                    formOpen && !editing && !editingBuiltin ? '取消新增' : '＋ 新增策略（命名 + 逐档组合）'),
                ),
              )
            : null,
          newStrategyForm,
          unclassified,
          userRows,
        )
      }

      // 未分档能力：保留「选默认实现」的旧交互
      const legacyBlock = (c) => {
        const defaultId = ((cfg.preferred && cfg.preferred[c.capability] && cfg.preferred[c.capability][0]))
          || (c.preferred && c.preferred[0])
          || (c.workflows[0] && c.workflows[0].id)
          || ''
        const rows = (c.workflows || []).filter((w) => !w.internal).map((w) =>
          React.createElement('label', { key: w.id, style: { display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto', gap: 6, alignItems: 'center', margin: '4px 0' } },
            React.createElement('input', { type: 'radio', name: 'dflt-' + c.capability, checked: w.id === defaultId, onChange: () => setDefault(c.capability, w.id) }),
            React.createElement('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, w.id + (w.modes && w.modes.length ? '　mode：' + w.modes.join('/') : '')),
            w.source === 'user'
              ? React.createElement('button', { onClick: () => deleteWf(w.id), style: { ...btnStyle, padding: '2px 10px', fontSize: 12 } }, '删除')
              : null,
          ),
        )
        return React.createElement('div', { key: c.capability, style: { margin: '10px 0', padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l1, #ffffff0f)', borderRadius: 8, minWidth: 0 } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
            React.createElement('strong', null, c.capability),
            React.createElement('span', { style: { ...small, margin: 0 } }, '未分档 · 按 mode 名解析'),
          ),
          rows,
        )
      }

      const capBlocks = capabilities.filter((c) => !(c.workflows || []).every((w) => w.internal)).map((c) => (c.tiered ? tieredBlock(c) : legacyBlock(c)))

      const assetRows = sel
        ? Object.entries(sel.assets || {}).map(([k, a]) => {
            const label = (a && (a.label || (a.env ? k + '（env: ' + a.env + '）' : k))) || k
            // 显示**实际生效值**（后端 effectiveAssets：显式覆盖 > 旧配置映射/别名 > 清单默认），
            // 避免界面显示 A、实际跑 B。
            const eff = (sel.effectiveAssets && sel.effectiveAssets[k] !== undefined) ? sel.effectiveAssets[k] : ((a && a.default) || '')
            const val = (overrides[sel.id] && overrides[sel.id][k] !== undefined) ? overrides[sel.id][k] : eff
            return field(label, val, (v) => {
              const wid = sel.id
              setCfg({ ...cfg, assetOverrides: { ...overrides, [wid]: { ...(overrides[wid] || {}), [k]: v } } })
            })
          })
        : []

      return React.createElement('div', { style: { padding: 16, maxWidth: 760, width: '100%', boxSizing: 'border-box', minWidth: 0 } },
        React.createElement('h3', null, 'ComfyUI'),
        React.createElement('p', null, '配置生成服务。换模型/换工作流均在此完成，保存后即时生效。'),
        React.createElement('h4', null, '界面'),
        // 画布的家：静态配置。插件启动时只注册选中的那一个家，因此两种取值下都只可能有一个
        // studio iframe 实例（结构上排除双实例）。代价：改完必须刷新页面才生效，故附一键刷新。
        React.createElement('label', { style: { display: 'grid', gridTemplateColumns: '190px minmax(0, 1fr)', gap: 10, alignItems: 'center', margin: '6px 0', minWidth: 0 } },
          React.createElement('span', { title: '画布位置 canvasHome', style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #cfd3d6)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, '画布位置 canvasHome'),
          React.createElement('select', {
            value: cfg.canvasHome === 'sidebar' ? 'sidebar' : 'tab',
            style: ctrlStyle,
            onChange: (e) => setCanvasHome(e.target.value),
          },
            React.createElement('option', { value: 'tab' }, '会话标签页（默认）'),
            React.createElement('option', { value: 'sidebar' }, '右侧栏'),
          ),
        ),
        React.createElement('p', { style: noteStyle },
          cfg.canvasHome === 'sidebar'
            ? '画布挂在右侧栏：右栏折叠时，从会话标题栏右上角的展开按钮进入，在引导页点「短视频画布」胶囊。'
            : '画布挂在会话区视图标签页（与「对话」并列），整屏工作态。',
          ' ',
          React.createElement('b', null, '改选即保存，刷新页面后生效'),
          '（插件启动时读取该项，只注册一个家）。',
          React.createElement('button', {
            style: { ...btnStyle, height: 24, padding: '0 10px', marginLeft: 8, fontSize: 12 },
            onClick: () => { if (typeof location !== 'undefined' && location.reload) location.reload() },
            title: '重新加载页面，让「画布位置」立即生效',
          }, '立即刷新'),
        ),
        React.createElement('h4', null, '归档'),
        React.createElement('p', { style: small },
          'DSH 的「归档会话」默认只把会话从侧栏藏起来、',
          React.createElement('b', null, '不动盘上文件'),
          '。配置归档路径后，插件会在会话归档时把 ',
          React.createElement('code', null, '<工作区>/canvas/<sessionId>'),
          '（project.json + 该会话生成的图片/视频/音频）整体搬到该路径；',
          React.createElement('b', null, '取消归档时再搬回工作区'),
          '。'),
        React.createElement('div', { style: { display: 'grid', gridTemplateColumns: '190px minmax(0, 1fr)', gap: 10, alignItems: 'center', margin: '6px 0', minWidth: 0 } },
          React.createElement('span', { title: '归档路径 archiveRoot', style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #cfd3d6)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, '归档路径 archiveRoot'),
          React.createElement('div', { style: { display: 'flex', gap: 8, minWidth: 0 } },
            React.createElement('input', {
              value: cfg.archiveRoot || '',
              placeholder: '如 /Volumes/nas/dsh-archive 或 ~/dsh-archive',
              style: { ...ctrlStyle, flex: 1, minWidth: 0 },
              onChange: (e) => setTop('archiveRoot', e.target.value),
            }),
            React.createElement('button', {
              onClick: pickArchiveDir,
              disabled: pickingDir,
              title: '打开系统目录选择器（macOS Finder / Windows 资源管理器 / Linux 文件对话框；界面语言由宿主决定）',
              style: { ...btnStyle, flex: 'none', padding: '0 12px', opacity: pickingDir ? 0.6 : 1, cursor: pickingDir ? 'default' : 'pointer' },
            }, pickingDir ? '选择中…' : '浏览…'),
          ),
        ),
        React.createElement('p', { style: noteStyle },
          '支持本地盘、外置盘、NAS 挂载点（如 /Volumes/nas/dsh-archive、~/dsh-archive）。',
          React.createElement('b', null, '留空 = 不迁移'),
          '（与旧行为一致）。跨盘搬迁自动退化为「先拷到 <目标>.partial-* 再改名就位、最后删源」，中途失败源目录保持原样；',
          '目标里已有同名不同内容的文件会改名 .dup-<时间> 保留，绝不覆盖。相对路径非法（不同工作区语义不清）。'),
        React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 } },
          React.createElement('button', { onClick: saveConfig, style: btnStyle }, '保存配置'),
          React.createElement('button', { onClick: syncArchive, style: { ...btnStyle, padding: '0 12px' } }, '立即同步归档'),
          archiveMsg
            ? React.createElement('span', { style: { ...small, margin: 0, minWidth: 0, overflowWrap: 'anywhere' } }, archiveMsg)
            : null,
        ),
        React.createElement('p', { style: noteStyle },
          archiveStatus
            ? '归档区：' + ((archiveStatus.config && archiveStatus.config.normalized) || '未配置') +
              '　·　DSH 已归档会话 ' + (archiveStatus.archivedCount || 0) + ' 个' +
              '　·　归档区已有 ' + (((archiveStatus.index || {}).count) || 0) + ' 份画布'
            : '归档状态加载中…',
        ),
        archiveStatus && archiveStatus.probe && archiveStatus.probe.configured
          ? React.createElement('p', { style: noteStyle },
              archiveStatus.probe.exists
                ? (archiveStatus.probe.writable ? '路径可用 ✓' : '路径存在但不可写：' + (archiveStatus.probe.error || '权限不足'))
                : '路径还不存在：首次归档时会自动创建（请确认父目录可写、NAS 已挂载）。')
          : null,
        archiveStatus && archiveStatus.config && archiveStatus.config.valid === false
          ? React.createElement('p', { style: { ...noteStyle, color: 'var(--dsw-alias-state-error-primary, #f25a5a)' } },
              '归档路径必须是绝对路径（或 ~ 开头）：跨工作区搬迁需要唯一目标。')
          : null,
        (archiveStatus && archiveStatus.recent && archiveStatus.recent.length)
          ? React.createElement('div', { style: noteStyle },
              '最近操作：' + archiveStatus.recent.slice(0, 5).map((op) =>
                `${String(op.at || '').slice(11, 19)} ${op.action === 'restore' ? '回迁' : op.action === 'archive' ? '归档' : op.action} ${op.status}${op.error ? '（' + op.error + '）' : ''}`).join('　·　'))
          : null,
        React.createElement('p', { style: noteStyle },
          '大工程在 NAS 上回迁需要几秒到几十秒：点「取消归档」后等这里出现对应 restore 记录（或刷新状态）再打开画布，避免看到空画布。'),
        React.createElement('h4', null, '连接'),
        field('ComfyUI 服务地址 baseUrl', cfg.baseUrl, (v) => setTop('baseUrl', v)),
        field('API Key（可选）', cfg.apiKey, (v) => setTop('apiKey', v), 'password'),
        field('轮询间隔 pollMs', cfg.pollMs, (v) => setTop('pollMs', v)),
        field('生成超时 timeoutMs', cfg.timeoutMs, (v) => setTop('timeoutMs', v)),
        React.createElement('h4', null, '工作流注册表（档位与实现）'),
        capBlocks,
        React.createElement('h4', null, '资产覆盖（换模型文件）'),
        React.createElement('select', { value: sel ? sel.id : '', onChange: (e) => setSelWorkflow(e.target.value), style: ctrlStyle },
          allWorkflows.map((w) => React.createElement('option', { key: w.id, value: w.id, title: w.id },
            (w.displayName && w.displayName !== w.id ? w.displayName + '（' + w.id + '）' : w.id) + (w.source === 'user' ? ' · 用户清单' : ''))),
        ),
        assetRows,
        React.createElement('h4', null, '导入工作流'),
        React.createElement('p', { style: small }, '一个文件＝一个档位实现。填「组名 + 档位」即自动归入同一组（组内同档多实现 = 可选加速件），id 留空时按 <组名>-<档位> 自动命名。'),
        React.createElement('div', { style: grid2 },
          formField('组名 group（同名成组）', React.createElement('input', { value: importGroup, placeholder: '如 test', style: ctrlStyle, onChange: (e) => setImportGroup(e.target.value) })),
          formField('档位 tier', React.createElement('select', { value: importTier, style: ctrlStyle, onChange: (e) => setImportTier(e.target.value) },
            React.createElement('option', { value: '' }, '（不分档，按 mode 名解析）'),
            TIER_OPTIONS.map((t) => React.createElement('option', { key: t, value: t }, t)),
          )),
        ),
        React.createElement('div', { style: grid3 },
          formField('工作流 id（留空自动命名）', React.createElement('input', { value: importId, placeholder: '如 test-quality', style: ctrlStyle, onChange: (e) => setImportId(e.target.value) })),
          formField('能力 capability', React.createElement('select', { value: importCapability, style: ctrlStyle, onChange: (e) => setImportCapability(e.target.value) },
            CAPABILITY_OPTIONS.map((c) => React.createElement('option', { key: c, value: c }, c)),
          )),
          formField('显示名（可选）', React.createElement('input', { value: importName, placeholder: '可选', style: ctrlStyle, onChange: (e) => setImportName(e.target.value) })),
        ),
        React.createElement('textarea', { value: importText, rows: 6, placeholder: '粘贴 Workflow Manifest JSON，或 ComfyUI「导出 API」的原始工作流 JSON（原始导出会自动转换）', style: { ...ctrlStyle, marginTop: 6, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 }, onChange: (e) => setImportText(e.target.value) }),
        React.createElement('div', { style: { marginTop: 10, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          React.createElement('button', { onClick: importWf, style: btnStyle }, '导入'),
          React.createElement('button', { onClick: saveConfig, style: btnStyle }, '保存配置'),
          React.createElement('span', { style: { ...small, margin: 0, minWidth: 0, overflowWrap: 'anywhere' } }, msg),
        ),
        (registry.errors && registry.errors.length)
          ? React.createElement('div', { style: { color: 'var(--dsw-alias-state-error-primary, #f25a5a)', marginTop: 8, overflowWrap: 'anywhere' } }, '清单校验错误：' + registry.errors.join('; '))
          : null,
      )
    }

    // =========================================================================
    // 生成模式面板（共用 dsh 输入框）：conversation.input.left 开关 + input.dock 参数条。
    // 无 skill、无 Agent 的手工生成入口：prompt 直接在 dsh 输入框输入，点「生成」
    // 即把当前草稿送 /generate/* 出片，产物落画布 tab（canvas 节点）并在参数条内预览。
    // =========================================================================
    const GEN_CSS_ID = '@dsh-short-video-studio/gen.css'
    const GEN_CSS = [
      '.svsg{box-sizing:border-box;width:100%;max-width:var(--dsh-composer-card-max-width,760px);margin:0 auto;padding:0 8px 2px;font-family:var(--dsw-font-family,inherit);color:var(--dsw-alias-label-primary,#1f2329)}',
      '.svsg-bar{display:flex;align-items:center;gap:6px;padding:6px;background:var(--dsw-alias-bg-elevated,rgba(28,31,40,.9));border:1px solid var(--dsw-alias-border-l1,#2e3342);border-radius:12px;flex-wrap:wrap}',
      '.svsg-brand{font-size:12px;color:var(--dsw-alias-label-caption,#8a8f99);margin:0 6px 0 2px;white-space:nowrap}',
      '.svsg-seg{display:inline-flex;gap:2px;background:var(--dsw-alias-bg-base,#232734);border:1px solid var(--dsw-alias-border-l1,#2e3342);border-radius:9px;padding:2px}',
      '.svsg-seg button{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);font-size:12.5px;line-height:26px;padding:0 12px;border-radius:7px;cursor:pointer;white-space:nowrap}',
      '.svsg-seg button:hover{color:var(--dsw-alias-label-primary,#e8eaf0)}',
      '.svsg-seg button.on{background:var(--dsw-alias-state-business-tertiary,rgba(51,112,255,.16));color:var(--dsw-alias-label-primary,#e8eaf0);font-weight:600;box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary,rgba(91,140,255,.5))}',
      '.svsg-spacer{flex:1}',
      '.svsg-hint{font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-secondary,#9aa1b1);margin:0;min-width:0;overflow-wrap:anywhere}',
      '.svsg-panel{margin-top:6px;padding:10px;background:var(--dsw-alias-bg-elevated,rgba(28,31,40,.92));border:1px solid var(--dsw-alias-border-l1,#2e3342);border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.14)}',
      '.svsg-panel h4{margin:0 0 8px;font-size:13px;font-weight:600;display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.svsg-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0}',
      '.svsg-lbl{font-size:12px;color:var(--dsw-alias-label-secondary,#9aa1b1);white-space:nowrap}',
      '.svsg-grp{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}',
      '.svsg-ta{width:100%;box-sizing:border-box;min-height:72px;resize:vertical;border:1px solid var(--dsw-alias-border-l2,#3a4050);background:var(--dsw-alias-bg-base,#1b1e27);color:var(--dsw-alias-label-primary,#e8eaf0);border-radius:10px;padding:9px 11px;font:inherit;font-size:13px;outline:none}',
      '.svsg-ta:focus{border-color:var(--dsw-alias-state-business-primary,#5b8cff)}',
      '.svsg-select{background:var(--dsw-alias-bg-base,#1b1e27);color:var(--dsw-alias-label-primary,#e8eaf0);border:1px solid var(--dsw-alias-border-l2,#3a4050);border-radius:8px;padding:5px 8px;font-size:12.5px}',
      '.svsg-drop{border:1px dashed var(--dsw-alias-border-l2,#3a4050);border-radius:10px;padding:10px;background:var(--dsw-alias-bg-base,#1b1e27);display:flex;flex-direction:column;gap:8px;min-width:200px;flex:1}',
      '.svsg-drop .t{font-size:12px;color:var(--dsw-alias-label-secondary,#9aa1b1)}',
      '.svsg-go{flex:none;border:0;border-radius:9px;padding:8px 18px;font-size:13px;font-weight:600;cursor:pointer;color:#fff;background:linear-gradient(135deg,#5b8cff,#7c5cff)}',
      '.svsg-go:hover{filter:brightness(1.08)}',
      '.svsg-go:disabled{opacity:.55;cursor:default;filter:none}',
      '.svsg-status{font-size:12px;color:var(--dsw-alias-state-warning-primary,#d97706);display:flex;gap:6px;align-items:center;margin:6px 2px 0}',
      '.svsg-error{font-size:12px;color:var(--dsw-alias-state-error-primary,#ff6b6b);margin:6px 2px 0;word-break:break-all;line-height:1.5}',
      '.svsg-results{margin-top:8px;display:flex;flex-direction:column;gap:8px}',
      '.svsg-result{border:1px solid var(--dsw-alias-border-l1,#2e3342);border-radius:12px;overflow:hidden;background:var(--dsw-alias-bg-base,#1b1e27)}',
      '.svsg-result .m{background:#000}',
      '.svsg-result img,.svsg-result video{display:block;max-width:100%;max-height:320px;margin:0 auto}',
      '.svsg-result .meta{display:flex;align-items:center;gap:10px;padding:6px 10px;font-size:11.5px;color:var(--dsw-alias-label-caption,#8a8f99);flex-wrap:wrap}',
      '.svsg-result .meta a{color:var(--dsw-alias-state-business-primary,#5b8cff);text-decoration:none}',
      '.svsg-foot{margin-top:6px;font-size:11px;color:var(--dsw-alias-label-caption,#8a8f99);line-height:1.5}',
    '.svsg-tools{display:inline-flex;align-items:center;gap:4px}',
    '.svsg-tool{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9aa1b1);font-size:12px;line-height:26px;padding:0 8px;border-radius:8px;cursor:pointer;white-space:nowrap}',
    '.svsg-tool:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.07));color:var(--dsw-alias-label-primary,#e8eaf0)}',
    '.svsg-tool.on{background:var(--dsw-alias-state-business-tertiary,rgba(51,112,255,.2));color:var(--dsw-alias-state-business-primary,#7aa2ff);font-weight:600}',
    '.svsg-tip{font-size:12px;color:var(--dsw-alias-state-success-primary,#3fba62);margin:4px 2px 0;line-height:1.5}',
    // 文本用 label-primary：强调色当文字时在深/浅两套主题下都只有 ~2.8-3.3:1（不达标）
    '.svsg-skill{display:inline-flex;align-items:center;gap:4px;background:var(--dsw-alias-state-business-tertiary,rgba(76,140,255,.16));color:var(--dsw-alias-label-primary,#e8eaf0);border:1px solid var(--dsw-alias-state-business-primary,rgba(76,140,255,.45));border-radius:999px;padding:2px 9px;font-size:12px;font-weight:600;white-space:nowrap}',
    '.svsg-inner{box-sizing:border-box;margin:0 12px;padding:8px 10px;background:var(--dsw-alias-interactive-bg-hover,rgba(128,134,145,.07));border:1px solid var(--dsw-alias-border-l1,#2e3342);border-radius:12px;min-width:0}',
    '.svsg-inner.svsg-dropon{border-color:var(--dsw-alias-state-business-primary,#5b8cff);border-style:dashed}',
    '.svsg-rail{display:flex;align-items:flex-start;gap:10px;flex-wrap:wrap;margin-bottom:6px;min-width:0}',
    '.svsg-slot{box-sizing:border-box;flex:0 0 64px;width:64px;height:64px;position:relative;border:1px solid var(--dsw-alias-border-l2-darkmode-thin);background:var(--dsw-alias-interactive-bg-hover);border-radius:16px;overflow:hidden;padding:0;display:flex;align-items:center;justify-content:center;font-family:inherit}',
    '.svsg-slot img{width:100%;height:100%;object-fit:cover;display:block}',
    '.svsg-slot .x{position:absolute;top:4px;right:4px;z-index:1;width:18px;height:18px;background:var(--dsw-alias-button-contrast-fill);color:var(--dsw-alias-label-primary-inverted);cursor:pointer;opacity:0;border:none;border-radius:50%;padding:0;display:grid;place-items:center;transition:opacity .2s ease-in-out;font-size:12px;line-height:1}',
    '.svsg-slot:hover .x,.svsg-slot .x:focus-visible{opacity:1}',
    '@media (pointer:coarse){.svsg-slot .x{opacity:1}}',
    '.svsg-slot.add{cursor:pointer;color:var(--dsw-alias-label-secondary,#9aa1b1)}',
    '.svsg-slot.add:hover{color:var(--dsw-alias-label-primary,#e8eaf0);border-color:var(--dsw-alias-state-business-primary,#5b8cff)}',
    '.svsg-slot.add:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#5b8cff);outline-offset:1px}',
    '.svsg-slot.add::after{content:"＋";font-size:24px;line-height:1;font-weight:400}',
    '.svsg-picker-mask{position:fixed;inset:0;z-index:9999;background:rgba(10,12,16,.55);display:flex;align-items:center;justify-content:center;padding:24px}',
    '.svsg-picker{box-sizing:border-box;width:min(720px,100%);max-height:min(82vh,680px);overflow:auto;background:var(--dsw-alias-bg-base,#17191f);border:1px solid var(--dsw-alias-border-l2,#3a3f4d);border-radius:16px;padding:16px;box-shadow:0 24px 60px rgba(0,0,0,.45)}',
    '.svsg-picker-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}',
    '.svsg-picker-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary,#e8eaf0)}',
    '.svsg-picker-x{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9aa1b1);font-size:16px;line-height:1;cursor:pointer;padding:4px}',
    '.svsg-picker-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:8px 0 12px}',
    '.svsg-picker-upload{border:1px solid var(--dsw-alias-border-l2,#3a3f4d);background:var(--dsw-alias-interactive-bg-hover,rgba(128,134,145,.08));color:var(--dsw-alias-label-primary,#e8eaf0);font-size:12px;border-radius:8px;padding:5px 10px;cursor:pointer}',
    '.svsg-picker-upload:hover{border-color:var(--dsw-alias-state-business-primary,#5b8cff)}',
    '.svsg-picker-note{font-size:11px;color:var(--dsw-alias-label-caption,#8a8f99)}',
    '.svsg-picker-sec{margin-top:12px}',
    '.svsg-picker-sec-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#9aa1b1);margin-bottom:8px}',
    '.svsg-picker-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:10px}',
    '.svsg-pick{box-sizing:border-box;text-align:left;background:transparent;border:1px solid var(--dsw-alias-border-l1,#2e3342);border-radius:12px;padding:6px;cursor:pointer;overflow:hidden;color:var(--dsw-alias-label-primary,#e8eaf0);min-width:0}',
    '.svsg-pick:hover{border-color:var(--dsw-alias-state-business-primary,#5b8cff);background:var(--dsw-alias-interactive-bg-hover,rgba(128,134,145,.08))}',
    '.svsg-pick img{width:100%;height:76px;object-fit:cover;border-radius:8px;display:block;background:var(--dsw-alias-interactive-bg-hover,rgba(128,134,145,.08))}',
    '.svsg-pick-ph{display:flex;align-items:center;justify-content:center;height:76px;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover,rgba(128,134,145,.08));color:var(--dsw-alias-label-caption,#8a8f99);font-size:12px}',
    '.svsg-pick-name{display:block;font-size:12px;margin-top:5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.svsg-pick-meta{display:block;font-size:10px;color:var(--dsw-alias-label-caption,#8a8f99);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.svsg-picker-empty{font-size:12px;color:var(--dsw-alias-label-caption,#8a8f99);padding:10px 2px}',
    ].join('')
    let genCssInjected = false
    function ensureGenCss() {
      if (genCssInjected) return
      genCssInjected = true
      if (typeof document === 'undefined') return
      if (document.querySelector('style[data-plugin-css=' + JSON.stringify(GEN_CSS_ID) + ']')) return
      const tag = document.createElement('style')
      tag.dataset.plugin = '@dsh-short-video-studio'
      tag.dataset.pluginCss = GEN_CSS_ID
      tag.textContent = GEN_CSS
      document.head.appendChild(tag)
    }
    ensureGenCss()

    const h = React.createElement

    // 标签 + 控件必须作为一个不可拆分的整体换行：否则窄宽度下会出现
    // 「标签留在上一行末尾、控件被挤到下一行」的错位（实测 720px 宽就会发生）。
    const grp = (label, control) => h('span', { className: 'svsg-grp' },
      label ? h('span', { className: 'svsg-lbl' }, label) : null,
      control,
    )

    // 访问令牌：插件静态页注入 __DSH_SVS_TOKEN__（同源可读，缓存在模块内）
    let svsTokenPromise = null
    function ensureSvsToken() {
      if (!svsTokenPromise) {
        svsTokenPromise = fetch(ROUTE_ROOT + '/?t=' + Date.now()).then((r) => r.text()).then((html) => {
          const m = html.match(/__DSH_SVS_TOKEN__\s*=\s*"([^"]+)"/)
          if (!m) throw new Error('插件令牌解析失败（studio 静态页未注入）')
          return m[1]
        }).catch((e) => { svsTokenPromise = null; throw e })
      }
      return svsTokenPromise
    }

    /** 通用插件 API（带 token；sessionId 用于工作区解析）。 */
    async function svsApi(sessionId, action, opts = {}) {
      const token = await ensureSvsToken()
      const method = opts.method || 'POST'
      // action 可能自带 query（如 /canvas/node?id=…）：此时用 & 拼接，避免第二个 ?
      // 把 sessionId 吞进参数值导致 400「sessionId required」
      let apiUrl = ROUTE_ROOT + '/api' + action
      if (sessionId) apiUrl += (action.indexOf('?') >= 0 ? '&' : '?') + 'sessionId=' + encodeURIComponent(sessionId)
      const res = await fetch(apiUrl, {
        method,
        headers: { 'content-type': 'application/json', 'x-dsh-svs-token': token },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      })
      if (!res.ok) {
        let msg = String(res.status)
        try { msg = (await res.json()).message || msg } catch { /* 保留状态码 */ }
        throw new Error(msg)
      }
      return res.json()
    }

    /** 画布媒体 URL（需要已解析的 token；token 未就绪返回空串）。 */
    function svsMediaUrl(sessionId, media, token) {
      if (!media || !token) return ''
      const u = new URLSearchParams({ token, sessionId, path: media })
      return ROUTE_ROOT + '/media?' + u.toString()
    }

    /** 资产库缩略图 URL（asset=<id>；只用于图片类资产）。 */
    function svsAssetMediaUrl(sessionId, assetId, token) {
      if (!assetId || !token) return ''
      const u = new URLSearchParams({ token, sessionId, asset: assetId })
      return ROUTE_ROOT + '/media?' + u.toString()
    }

    const GEN_RATIOS = { image: ['16:9', '9:16', '1:1', '4:3', '3:2'], video: ['16:9', '9:16', '1:1'] }
    const GEN_SECONDS = [
      { label: '≈3s', frames: 73 }, { label: '≈5s', frames: 124 }, { label: '≈8s', frames: 192 },
      { label: '≈10s', frames: 243 }, { label: '≈13s', frames: 310 },
    ]
    function svsDims(ratio, longSide) {
      const snap = (n) => Math.max(32, Math.round(n / 32) * 32)
      const [rw, rh] = String(ratio).split(/[:/x]/).map(Number)
      if (!rw || !rh) return { width: longSide, height: 768 }
      if (rw >= rh) return { width: longSide, height: snap(longSide * rh / rw) }
      return { width: snap(longSide * rw / rh), height: longSide }
    }

    /**
     * 图片分辨率预设（契约 v2）：别名按 **16:9 高度**定义，真实契约是**面积**（MP）。
     * 画幅一变尺寸就变，所以 UI 只显示面积 + 实时换算的 W×H，不把别名当身份。
     */
    const IMG_RES_PRESETS = [
      { key: '1080p', label: '1080p · 2.1MP', mp: 2.07 },
      { key: '1440p', label: '1440p · 3.7MP', mp: 3.69 },
      { key: '4k', label: '4K · 8.4MP', mp: 8.43 },
      { key: '5.5k', label: '5.5K · 16.8MP', mp: 16.81 },
    ]
    function imgResPreset(key) {
      return IMG_RES_PRESETS.find((x) => x.key === key) || IMG_RES_PRESETS[2]
    }
    /** 该档实现的原生面积区间（MP）与 policy；清单未声明时返回 null。 */
    function imageResRange(matrix, capability, tier) {
      const impl = imageTierImpl(matrix, capability, tier)
      const n = impl && impl.native
      return {
        impl,
        policy: (impl && impl.policy) || null,
        min: n && Number(n.minArea) > 0 ? Number(n.minArea) / 1e6 : null,
        max: n && Number(n.maxArea) > 0 ? Number(n.maxArea) / 1e6 : null,
      }
    }
    /**
     * 该档下**可用**的分辨率预设：按实现的原生面积区间过滤（不出现模型不支持的分辨率）。
     * 当前选择不在区间内时自动落到区间内最接近的一档；没有任何预设可用时返回 null（调用方用清单默认面积）。
     */
    function imageResPlan(matrix, capability, tier, key) {
      const range = imageResRange(matrix, capability, tier)
      const valid = IMG_RES_PRESETS.filter((p) =>
        (range.min == null || p.mp >= range.min - 0.01) && (range.max == null || p.mp <= range.max + 0.01))
      let preset = valid.find((p) => p.key === key)
      if (!preset && valid.length) {
        const desc = valid.slice().sort((a, b) => b.mp - a.mp)
        preset = desc[0]
      }
      const implArea = range.impl && Number(range.impl.area) > 0 ? Number(range.impl.area) / 1e6 : null
      return { range, valid, preset, implArea }
    }
    /** 面积（MP）× 画幅 → 32 对齐的 W×H（与引擎同公式：长边 = round32(sqrt(area × max(r,1/r)))）。 */
    function dimsFromArea(ratio, mp) {
      const snap = (n) => Math.max(32, Math.round(n / 32) * 32)
      const [rw, rh] = String(ratio).split(/[:/x]/).map(Number)
      if (!rw || !rh || !(mp > 0)) return { width: 0, height: 0 }
      const r = rw / rh
      const long = snap(Math.sqrt(mp * 1e6 * Math.max(r, 1 / r)))
      return r >= 1 ? { width: long, height: snap(long / r) } : { width: snap(long * r), height: long }
    }

    // 注册表档位矩阵：工具条显示的尺寸/实现/耗时与后端解析**同源**（不硬编码档位参数）。
    let tierMatrixCache = null
    let tierMatrixPromise = null
    function loadTierMatrix() {
      if (tierMatrixCache) return Promise.resolve(tierMatrixCache)
      if (!tierMatrixPromise) {
        tierMatrixPromise = fetch(WORKFLOWS_API).then((r) => r.json())
          .then((w) => { if (w && w.ok) tierMatrixCache = w; return tierMatrixCache })
          .catch(() => null)
      }
      return tierMatrixPromise
    }
    /** 该能力该档会实际用到的实现（配置选择 > 注册表首选），与后端排序规则一致。 */
    function tierPick(matrix, capability, tier) {
      const c = matrix && (matrix.capabilities || []).find((x) => x.capability === capability)
      if (!c || !c.tiered) return null
      const all = (c.groups || []).flatMap((g) => (g.tiers || [])[tier] || [])
      if (!all.length) return null
      // 后端已经算好**实际生效**的实现（含 preferred 家族序 / pins）——优先用它，避免 UI 与 runner 说法不一致
      const eff = (c.effective || {})[tier]
      const sel = (c.selection || {})[tier]
      return all.find((w) => w.id === eff) || all.find((w) => w.id === sel) || all.find((w) => w.available !== false) || all[0]
    }
    const VIDEO_CAPABILITY = { r2v: 'video.reference2video', i2v: 'video.image2video' }
    /** 该能力**现有**的档位（由注册表推导，UI 不预设档位数量/名称）。 */
    function tiersOf(matrix, capability) {
      const c = matrix && (matrix.capabilities || []).find((x) => x.capability === capability)
      if (!c) return []
      // 选了用户自建策略时，档位＝**该策略提供的那几档**（策略没有的档位就是不存在，不是回退）
      const owned = Array.isArray(c.availableTiers) ? c.availableTiers : null
      if (owned && owned.length) return (c.tiers || []).filter((t) => owned.includes(t))
      return c.tiers || []
    }
    /** 某档的注册表首选实现（供选项标签显示实测耗时等数据）。 */
    function tierMetaOf(matrix, capability, tier) {
      const c = matrix && (matrix.capabilities || []).find((x) => x.capability === capability)
      const all = (c && (c.groups || []).flatMap((g) => (g.tiers || {})[tier] || [])) || []
      return all[0] || null
    }
    /** 未分档清单的长边（图片尺寸提示的**后备**来源；读清单，不写死 1344）。 */
    function unclassifiedLongSide(matrix, capability) {
      const c = matrix && (matrix.capabilities || []).find((x) => x.capability === capability)
      const m = ((c && c.unclassified) || [])[0]
      if (!m) return null
      if (m.longSide) return m.longSide
      // 清单只声明了 resolution.default（如 [1344,768]）时取长边作为推导基准
      const def = m.resolution && m.resolution.default
      return Array.isArray(def) && def.length ? Math.max(...def) : null
    }
    /** 未分档能力的 mode 轴（旧清单的档位**后备**；同样从清单读，不写死）。 */
    function modesOf(matrix, capability) {
      const c = matrix && (matrix.capabilities || []).find((x) => x.capability === capability)
      const ms = (c && c.unclassified) || []
      return ms.length ? (ms[0].modes || []) : []
    }
    /**
     * 图片能力的档位列表：图片已并入 tier 体系（一档一清单），档位读**分档矩阵**；
     * 只有还在用未分档清单时才退回它的 modes 轴（与 tiersOf 同一「读清单、不预设」口径）。
     */
    function imageTiersOf(matrix, capability) {
      const ts = tiersOf(matrix, capability)
      return ts.length ? ts : modesOf(matrix, capability)
    }
    /**
     * 图片某档会实际用到的实现（与 runner 同源：配置生效值 > 注册表首选；tierMetaOf 兜底）。
     * tier 为空时按 runner 的隐式默认档 quality（不存在则档位列表首个）——不按档位名猜尺寸。
     */
    function imageTierImpl(matrix, capability, tier) {
      const ts = tiersOf(matrix, capability)
      const t = (tier && (!ts.length || ts.includes(tier))) ? tier : (ts.includes('quality') ? 'quality' : (ts[0] || ''))
      if (!t) return null
      return tierPick(matrix, capability, t) || tierMetaOf(matrix, capability, t)
    }
    /** 图片长边：该档实现的 longSide → 未分档清单声明 → null（调用方再兜底）。 */
    function imageLongSide(matrix, capability, tier) {
      const meta = imageTierImpl(matrix, capability, tier)
      return (meta && meta.longSide) || unclassifiedLongSide(matrix, capability) || null
    }

    /** 当前参数下该用的清单长边（视频=档位实现的长边；图片=该档实现的清单长边，未分档清单兜底）。 */
    function matrixLongSide(matrix, cur) {
      if (!cur) return null
      if (cur.mode === 'image') {
        return imageLongSide(matrix, cur.imgType === 'i2i' ? 'image.image2image' : 'image.text2image', cur.imageTier)
      }
      const cap = VIDEO_CAPABILITY[cur.pipeline] || VIDEO_CAPABILITY.r2v
      const meta = cur.videoTier ? tierMetaOf(matrix, cap, cur.videoTier) : null
      return (meta && meta.longSide) || null
    }

    const VIDEO_SKILL_HEAD = '/video-generate'
    const IMAGE_SKILL_HEAD = '/image-generate'

    /**
     * 生成 image-generate 斜杠命令行：t2i 文生图（画幅 + 面积 + 张数）；i2i 图生图（参考图）。
     * 契约 v2：分辨率是独立轴 → 用 `area=<MP>`，不再把 W×H 写死进命令（那会和 area 冲突）。
     * follow-input 家族（qwen/flux i2i）输出跟随参考图，只有 aspect-ratio 家族（opts.i2iCanvas）才带 area。
     */
    function svsImageHeader(cur, opts = {}) {
      const t = cur.imgType || 't2i'
      // 分辨率跟**实际生效档位**的原生区间走：不在区间内的预设不写进命令
      const cap = t === 'i2i' ? 'image.image2image' : 'image.text2image'
      const plan = tierMatrixCache ? imageResPlan(tierMatrixCache, cap, cur.imageTier || '', cur.imgRes) : null
      const mp = plan ? ((plan.preset && plan.preset.mp) || plan.implArea || imgResPreset(cur.imgRes).mp) : imgResPreset(cur.imgRes).mp
      if (t === 'i2i') {
        const ids = (cur.refs || []).map((r) => r.nodeId).filter(Boolean)
        // 档位（未分档清单的 mode 轴）未知时不拼 tier=，交给服务端按清单解析
        let args = 'type=i2i' + (cur.imageTier ? ' tier=' + cur.imageTier : '') + ' count=' + (cur.count || 1)
        if (opts.i2iCanvas) args += ' area=' + mp
        if (ids.length) args += ' refs=' + ids.join(',')
        return IMAGE_SKILL_HEAD + ' ' + args
      }
      let args = 'type=t2i ratio=' + cur.ratio
      args += ' area=' + mp
      args += ' count=' + (cur.count || 1)
      return IMAGE_SKILL_HEAD + ' ' + args
    }

    /** 生成 video-generate 斜杠命令行（含参数；prompt 作为正文跟在空行后）。 */
    function svsVideoHeader(cur, opts = {}) {
      const vt = cur.videoTier || ''
      // 长边来自清单（调用方从档位矩阵取），不再按档位名硬编码；未知时用 1344 兜底
      const dims = svsDims(cur.ratio, opts.longSide || 1344)
      let args = 'type=' + cur.pipeline + (vt ? ' tier=' + vt : '') + ' ratio=' + cur.ratio
      args += ' size=' + dims.width + 'x' + dims.height + ' length=' + cur.seconds
      if (cur.pipeline === 'r2v') {
        args += ' refs=' + (cur.refs || []).map((r) => r.nodeId).join(',')
      } else {
        args += ' first=' + (cur.first ? cur.first.nodeId : '')
        if (cur.last) args += ' last=' + cur.last.nodeId
      }
      return VIDEO_SKILL_HEAD + ' ' + args
    }

    /** 从草稿里提取用户 prompt：任一斜杠命令头之后第一个换行之后的正文；无命令头则整段视为 prompt。 */
    function svsPromptOf(draft) {
      const d = typeof draft === 'string' ? draft : ''
      if (d.startsWith(VIDEO_SKILL_HEAD) || d.startsWith(IMAGE_SKILL_HEAD)) {
        const i = d.indexOf('\n')
        return i >= 0 ? d.slice(i).replace(/^\n+/, '') : ''
      }
      return d
    }

    /** 用当前参数重写当前模式的斜杠命令头（video/image），保留用户已输入的 prompt（默认发送键提交的就是这条草稿）。 */
    function svsSetHeader(inputActions, cur, draft, opts = {}) {
      if (!inputActions || typeof inputActions.setDraft !== 'function' || !cur) return
      const p = svsPromptOf(draft)
      const head = cur.mode === 'image' ? svsImageHeader(cur, opts) : svsVideoHeader(cur, opts)
      inputActions.setDraft(head + (p ? '\n\n' + p : ''))
    }
    function readFileDataUrl(file) {
      return new Promise((resolve, reject) => {
        const fr = new FileReader()
        fr.onload = () => resolve(fr.result)
        fr.onerror = () => reject(new Error('读取失败：' + file.name))
        fr.readAsDataURL(file)
      })
    }
    function nowLabel() {
      const d = new Date()
      const p = (n) => String(n).padStart(2, '0')
      return d.getMonth() + 1 + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
    }

    /** 上传一张本地图到画布（返回画布节点），作为 r2v 参考 / i2v 首末帧。 */
    async function svsUploadRef(sessionId, file) {
      if (!file) throw new Error('未选择文件')
      if (file.size > 24 * 1024 * 1024) throw new Error('图片超过 24MB：' + file.name)
      const dataUrl = await readFileDataUrl(file)
      const d = await svsApi(sessionId, '/canvas/upload', { body: { files: [{ filename: file.name, dataUrl }], group: '手动生成·参考' } })
      const added = (d && d.added && d.added[0])
      if (!added) {
        const msg = (d && d.errors && d.errors[0] && d.errors[0].message) || '上传失败'
        throw new Error(msg)
      }
      return { name: file.name, dataUrl, nodeId: added.id, media: added.media }
    }

    function pickFile(accept, multiple, onPicked) {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = accept || 'image/*'
      input.multiple = !!multiple
      input.addEventListener('change', () => onPicked(Array.from(input.files || [])))
      input.click()
    }


    // ------------------------------------------------------------------
    // 生成模式 per-session store：input.left 工具行开关 与 composer 接管卡共享。
    // ------------------------------------------------------------------

    // ------------------------------------------------------------------
    // 生成模式 per-session store：input.left 开关 与 input.dock 参数条共享。
    // prompt 不在此存储——输入框就是 dsh 官方输入器，生成时读取其草稿。
    // ------------------------------------------------------------------
    // videoTier/imageTier 留空：档位可用性由注册表决定，UI 不预设（见 tiersOf/imageTiersOf）
    const GEN_DEFAULT = { mode: 'chat', pipeline: 'r2v', videoTier: '', imageTier: '', ratio: '16:9', imgRes: '4k', seconds: 124, refs: [], first: null, last: null, imgType: 't2i', count: 1, results: [] }
    const genStore = { map: new Map(), subs: new Map() }
    function genStateOf(sid) {
      if (sid == null || sid === '') return null
      if (!genStore.map.has(sid)) genStore.map.set(sid, { ...GEN_DEFAULT })
      return genStore.map.get(sid)
    }
    function genPatch(sid, patch) {
      const s = genStateOf(sid)
      if (!s) return
      Object.assign(s, patch)
      const subs = genStore.subs.get(sid)
      if (subs) for (const fn of Array.from(subs)) { try { fn(s) } catch (e) { console.warn('[dsh-short-video-studio] gen-store sub error:', e) } }
    }
    function useGenSession(sid) {
      const [state, setState] = React.useState(() => (genStateOf(sid) ? { ...genStateOf(sid) } : null))
      React.useEffect(() => {
        if (sid == null || sid === '') { setState(null); return }
        setState({ ...genStateOf(sid) })
        const fn = (s) => setState({ ...s })
        let arr = genStore.subs.get(sid)
        if (!arr) { arr = []; genStore.subs.set(sid, arr) }
        arr.push(fn)
        return () => {
          const list = genStore.subs.get(sid) || []
          const i = list.indexOf(fn)
          if (i >= 0) list.splice(i, 1)
          if (!list.length) genStore.subs.delete(sid)
        }
      }, [sid])
      return state
    }

    /** 画布节点删除（含媒体文件清理由后端完成）；失败不再静默。 */
    function removeRefCanvasNode(sessionId, nodeId) {
      if (!sessionId || !nodeId) return
      svsApi(sessionId, '/canvas/node?id=' + encodeURIComponent(nodeId), { method: 'DELETE' })
        .catch((e) => console.warn('[dsh-short-video-studio] 参考图画布节点删除失败:', nodeId, e?.message || e))
    }

    /** 清空当前会话用过的参考媒体：删掉对应画布节点（含文件）并重置 genStore 的 refs/first/last。 */
    function svsPurgeRefNodes(sessionId) {
      const cur = genStateOf(sessionId)
      if (!cur) return
      const ids = []
      for (const r of cur.refs || []) if (r && r.nodeId && r.owned !== false) ids.push(r.nodeId)
      if (cur.first && cur.first.nodeId && cur.first.owned !== false) ids.push(cur.first.nodeId)
      if (cur.last && cur.last.nodeId && cur.last.owned !== false) ids.push(cur.last.nodeId)
      genPatch(sessionId, { refs: [], first: null, last: null })
      for (const id of ids) removeRefCanvasNode(sessionId, id)
    }
    function seg(options, value, onChange) {
      return h('div', { className: 'svsg-seg', role: 'group' },
        options.map((o) => h('button', { key: o[0], type: 'button', className: value === o[0] ? 'on' : '', onClick: () => onChange(o[0]) }, o[1])))
    }

    /** input.left 工具行开关：共用 dsh 输入框；点「🎬 视频」把 video-generate 参数头写入草稿。 */
    function GenToggle(props) {
      const sessionId = props.sessionId
      const st = useGenSession(sessionId)
      const active = st ? st.mode : 'chat'
      if (!sessionId) return null
      const go = (mode) => {
        const prevMode = active
        const nextMode = active === mode ? 'chat' : mode
        // 退出任一生成模式（video/image）且切到其它模式：清空参考媒体（画布节点+文件一并删除）
        if (prevMode !== 'chat' && nextMode !== prevMode) svsPurgeRefNodes(sessionId)
        genPatch(sessionId, { mode: nextMode })
        const cur = genStateOf(sessionId)
        const draft = props.input && typeof props.input.draft === 'string' ? props.input.draft : ''
        const ia = props.inputActions
        if (nextMode === 'video' || nextMode === 'image') {
          svsSetHeader(ia, cur, draft, { longSide: matrixLongSide(tierMatrixCache, cur) })
        } else if (nextMode === 'chat') {
          if (ia && typeof ia.setDraft === 'function') ia.setDraft(svsPromptOf(draft))
        }
      }
      return h('div', { className: 'svsg-tools', role: 'group', title: '生成模式：点「🎨 图片」/「🎬 视频」把对应斜杠命令（含参数）写入输入框加载 skill；发送用 dsh 默认发送键' },
        h('button', { type: 'button', className: 'svsg-tool' + (active === 'image' ? ' on' : ''), title: '图片生成：加载 image-generate skill（文生图 / 图生图参考图）', onClick: () => go('image') }, '🎨 图片'),
        h('button', { type: 'button', className: 'svsg-tool' + (active === 'video' ? ' on' : ''), title: '视频生成：加载 video-generate skill（r2v 参考图 / i2v 首末帧）', onClick: () => go('video') }, '🎬 视频'),
      )
    }




    /**
     * 内嵌生成工具条（video-generate skill 的可视化入口，正式内嵌版）：
     * 接管 conversation.input.attachments 席位（priority:-1），渲染位置 = 原生
     * 输入卡内、textarea 上方。点「🎬 视频」（conversation.input.left 的 GenToggle）
     * 进入视频模式后参数条出现；prompt 照旧写在官方输入框，参数一变就重写
     * /video-generate 命令头并保留 prompt，发送用 dsh 默认发送键（不劫持 Enter）。
     * chat 模式/hero 下席位退化为原附件 rail 的最小等价实现（图 chip + 移除 +
     * 添加 + 拖放），避免接管后附件功能回退。
     */
    function InnerGenBar(props) {
      const sessionId = props.sessionId
      const st = useGenSession(sessionId)
      const mode = st ? st.mode : 'chat'
      const attachments = Array.isArray(props.attachments) ? props.attachments : []
      const inputActions = props.inputActions
      const useInput = typeof props.useInput === 'function' ? props.useInput : null
      const [error, setError] = React.useState('')
      const [tip, setTip] = React.useState('')
      const [token, setToken] = React.useState('')
      const [dragging, setDragging] = React.useState(false)
      // 参考图选择器：从画布 / 资产库 / 本地文件三处选图（null = 关闭）
      const [refPicker, setRefPicker] = React.useState(null)
      // 档位矩阵（懒加载一次，进程内缓存）：尺寸/实现/耗时展示与后端解析同源
      const [matrix, setMatrix] = React.useState(tierMatrixCache)
      React.useEffect(() => {
        if (matrix) return
        let alive = true
        loadTierMatrix().then((m) => { if (alive && m) setMatrix(m) })
        return () => { alive = false }
      }, [])
      React.useEffect(() => { ensureSvsToken().then(setToken).catch(() => setToken('')) }, [])
      // 实时草稿来自席位标准套件的 useInput（session-maybe）
      let draft = ''
      if (useInput) {
        try {
          const snap = useInput((s) => (s && typeof s.draft === 'string' ? s.draft : ''))
          draft = typeof snap === 'string' ? snap : ''
        } catch (e) { console.warn('[dsh-short-video-studio] useInput 读取失败:', e) }
      }
      // 无会话（hero 空态等）：不占任何视觉
      const prevDraft = React.useRef(draft)
      const purgeTimer = React.useRef(null)
      const hasRefMedia = !!(st && ((st.refs && st.refs.length > 0) || st.first || st.last))
      React.useEffect(() => {
        if (purgeTimer.current) { clearTimeout(purgeTimer.current); purgeTimer.current = null }
        // 视频/图片生成模式下草稿被整段清空（命令头也没了）：宽限 1.2s 仍为空则清掉参考媒体
        if (sessionId && st && (mode === 'video' || mode === 'image') && hasRefMedia && draft === '' && prevDraft.current !== '') {
          purgeTimer.current = setTimeout(() => {
            const c = genStateOf(sessionId)
            if (c && c.mode !== 'chat' && ((c.refs && c.refs.length) || c.first || c.last)) svsPurgeRefNodes(sessionId)
          }, 1200)
        }
        prevDraft.current = draft
        return () => { if (purgeTimer.current) { clearTimeout(purgeTimer.current); purgeTimer.current = null } }
      }, [sessionId, mode, draft, hasRefMedia, st])
      if (!sessionId || !st) return null
      const canDrop = !!props.canAcceptDrop && typeof props.onAddImages === 'function'
      const mediaUrl = (media) => svsMediaUrl(sessionId, media, token)

      // 参数变化：更新 store 并重写草稿命令头（保留 prompt）
      function mutate(patch) {
        const c = genStateOf(sessionId)
        if (!c) return
        const next = Object.assign({}, c, patch)
        genPatch(sessionId, patch)
        svsSetHeader(inputActions, next, draft, { longSide: matrixLongSide(matrix, next) })
      }
      function removeCanvasNode(nodeId) {
        removeRefCanvasNode(sessionId, nodeId)
      }
      function pickUploadRef(role) {
        pickFile('image/png,image/jpeg,image/webp,image/gif', role === 'r2v', async (files) => {
          setError(''); setTip('')
          for (const f of files) {
            try {
              const rec = await svsUploadRef(sessionId, f)
              const c = genStateOf(sessionId)
              if (!c) continue
              const recRec = { nodeId: rec.nodeId, name: rec.name, media: rec.media, owned: true }
              if (role === 'r2v') mutate({ refs: [...c.refs, recRec].slice(0, 8) })
              else if (role === 'first') { if (c.first && c.first.owned !== false) removeCanvasNode(c.first.nodeId); mutate({ first: recRec }) }
              else { if (c.last && c.last.owned !== false) removeCanvasNode(c.last.nodeId); mutate({ last: recRec }) }
            } catch (e) {
              setError('上传失败：' + (e && e.message ? e.message : String(e)))
            }
          }
        })
      }
      function dropRef(index) {
        const c = genStateOf(sessionId)
        if (!c) return
        const rec = c.refs[index]
        if (rec && rec.owned !== false) removeCanvasNode(rec.nodeId)
        mutate({ refs: c.refs.filter((_, i) => i !== index) })
      }
      // i2i 图生图参考图：单张，重传时替换（旧的画布节点一并删除）
      function pickIIRef() {
        pickFile('image/png,image/jpeg,image/webp,image/gif', false, async (files) => {
          setError(''); setTip('')
          const f = files[0]
          if (!f) return
          try {
            const rec = await svsUploadRef(sessionId, f)
            const c = genStateOf(sessionId)
            if (!c) return
            const recRec = { nodeId: rec.nodeId, name: rec.name, media: rec.media, owned: true }
            const old = c.refs && c.refs[0]
            if (old && old.owned !== false) removeCanvasNode(old.nodeId)
            mutate({ refs: [recRec] })
          } catch (e) {
            setError('上传失败：' + (e && e.message ? e.message : String(e)))
          }
        })
      }
      // ------------------------------------------------------------------
      // 参考图选择器：画布图片节点 / 资产库图片资产 / 本地文件
      //   - 画布节点：只引用，不复制；移除时**不删除**原画布节点（owned:false）
      //   - 资产：先物化到画布（owned:true），移除时清掉这份物化副本
      // ------------------------------------------------------------------
      function openRefPicker(role) {
        setError(''); setTip('')
        setRefPicker({ role, loading: true, error: '', canvas: [], assets: [] })
        Promise.all([
          svsApi(sessionId, '/canvas', { method: 'GET' }),
          svsApi(sessionId, '/assets', { method: 'GET' }),
        ]).then(([project, assetResp]) => {
          const c = genStateOf(sessionId)
          const selectedNodes = new Set()
          const selectedAssets = new Set()
          for (const r of (c && c.refs) || []) {
            if (r && r.nodeId) selectedNodes.add(r.nodeId)
            if (r && r.assetId) selectedAssets.add(r.assetId)
          }
          if (c && c.first && c.first.nodeId) selectedNodes.add(c.first.nodeId)
          if (c && c.last && c.last.nodeId) selectedNodes.add(c.last.nodeId)
          const canvas = ((project && project.nodes) || [])
            .filter((n) => n.kind === 'image' && n.media && !selectedNodes.has(n.id))
            .sort((a, b) => (a.order || 0) - (b.order || 0))
            .map((n) => ({ source: 'canvas', nodeId: n.id, media: n.media, title: n.title || n.id, group: n.group || '' }))
          const assetList = ((assetResp && assetResp.assets) || [])
            .filter((a) => a && (a.kind === 'image' || ['character', 'scene', 'style'].includes(a.type)) && !selectedAssets.has(a.id))
            .map((a) => ({ source: 'asset', assetId: a.id, title: a.title || a.name || a.id, group: a.type || 'asset' }))
            .sort((a, b) => String(a.title).localeCompare(String(b.title), 'zh-Hans-CN'))
          setRefPicker({ role, loading: false, error: '', canvas, assets: assetList })
        }).catch((e) => {
          setRefPicker({ role, loading: false, error: '读取画布 / 资产库失败：' + (e && e.message ? e.message : String(e)), canvas: [], assets: [] })
        })
      }

      async function chooseRef(item) {
        const role = refPicker && refPicker.role
        if (!role || !item) return
        try {
          let rec
          if (item.source === 'asset') {
            const d = await svsApi(sessionId, '/assets/to-canvas', { body: { id: item.assetId, group: '手动生成·参考' } })
            rec = { nodeId: d.nodeId, name: d.title || item.title, media: d.media, owned: true, assetId: item.assetId }
          } else {
            rec = { nodeId: item.nodeId, name: item.title, media: item.media, owned: false }
          }
          const c = genStateOf(sessionId)
          if (!c) return
          if (role === 'r2v') {
            const dup = c.refs.some((r) => r.nodeId === rec.nodeId || (rec.assetId && r.assetId === rec.assetId))
            if (!dup && c.refs.length < 8) mutate({ refs: [...c.refs, rec] })
          } else if (role === 'first' || role === 'last') {
            const old = c[role]
            if (old && old.nodeId && old.nodeId !== rec.nodeId && old.owned !== false) removeCanvasNode(old.nodeId)
            mutate({ [role]: rec })
          } else if (role === 'i2i') {
            const old = c.refs && c.refs[0]
            if (old && old.nodeId && old.nodeId !== rec.nodeId && old.owned !== false) removeCanvasNode(old.nodeId)
            mutate({ refs: [rec] })
          }
          setRefPicker(null)
        } catch (e) {
          setRefPicker((p) => (p ? { ...p, error: '取用失败：' + (e && e.message ? e.message : String(e)) } : p))
        }
      }

      function pickLocalFromPicker() {
        const role = refPicker && refPicker.role
        setRefPicker(null)
        if (!role) return
        if (role === 'i2i') pickIIRef()
        else pickUploadRef(role)
      }

      function renderRefPicker() {
        const p = refPicker
        if (!p) return null
        const assetTypeLabel = { character: '角色', scene: '场景', style: '风格锚点', asset: '图片' }
        const section = (key, title, items, empty) => h('div', { className: 'svsg-picker-sec', key },
          h('div', { className: 'svsg-picker-sec-title' }, title + '（' + items.length + '）'),
          items.length
            ? h('div', { className: 'svsg-picker-grid' }, items.map((it, i) => {
                const src = it.source === 'asset' ? svsAssetMediaUrl(sessionId, it.assetId, token) : mediaUrl(it.media)
                return h('button', {
                  type: 'button', className: 'svsg-pick', key: it.source + ':' + (it.nodeId || it.assetId || i),
                  title: it.title + (it.group ? ' · ' + it.group : ''),
                  onClick: () => chooseRef(it),
                },
                  src ? h('img', { src, alt: '' }) : h('span', { className: 'svsg-pick-ph' }, '图'),
                  h('span', { className: 'svsg-pick-name' }, it.title),
                  h('span', { className: 'svsg-pick-meta' }, it.source === 'asset' ? '资产库 · ' + (assetTypeLabel[it.group] || it.group) : '画布 · ' + (it.group || '未分组')),
                )
              }))
            : h('div', { className: 'svsg-picker-empty' }, empty),
        )
        return h('div', {
          className: 'svsg-picker-mask',
          onClick: (e) => { if (e.target === e.currentTarget) setRefPicker(null) },
        },
          h('div', { className: 'svsg-picker', role: 'dialog', 'aria-modal': 'true', 'aria-label': '选择参考图' },
            h('div', { className: 'svsg-picker-head' },
              h('span', { className: 'svsg-picker-title' }, '选择参考图'),
              h('button', { type: 'button', className: 'svsg-picker-x', title: '关闭', onClick: () => setRefPicker(null) }, '✕'),
            ),
            h('div', { className: 'svsg-picker-actions' },
              h('button', { type: 'button', className: 'svsg-picker-upload', onClick: pickLocalFromPicker }, '⤴ 上传本地图片'),
              h('span', { className: 'svsg-picker-note' }, '画布节点只引用不复制；资产会先物化到画布'),
            ),
            p.error ? h('div', { className: 'svsg-error' }, p.error) : null,
            p.loading ? h('div', { className: 'svsg-picker-empty' }, '读取画布 / 资产库…') : null,
            p.loading ? null : section('canvas', '从画布选取', p.canvas, '画布上没有未使用的图片节点'),
            p.loading ? null : section('assets', '从资产库选取', p.assets, '资产库里没有可用的图片资产'),
          ),
        )
      }

      // 图片类型切换：i2i → t2i 时清掉参考媒体（画布节点+文件），避免孤儿节点
      function setImgType(v) {
        const c = genStateOf(sessionId)
        if (!c) return
        if ((c.imgType || 't2i') === 'i2i' && v !== 'i2i' && c.refs && c.refs.length) svsPurgeRefNodes(sessionId)
        mutate({ imgType: v })
      }
      function dropFrame(which) {
        const c = genStateOf(sessionId)
        if (!c || !c[which]) return
        if (c[which].owned !== false) removeCanvasNode(c[which].nodeId)
        mutate({ [which]: null })
      }
      function sel(options, value, onChange) {
        return h('select', { className: 'svsg-select', value, onChange: (e) => onChange(e.target.value) },
          options.map((o) => h('option', { key: o[0], value: o[0] }, o[1])))
      }
      const dropZone = {
        onDragOver: (e) => { if (canDrop) { e.preventDefault(); e.stopPropagation(); setDragging(true) } },
        onDragLeave: () => setDragging(false),
        onDrop: (e) => {
          if (!canDrop) return
          e.preventDefault(); e.stopPropagation(); setDragging(false)
          const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []).filter((f) => /^image\//.test(f.type))
          if (files.length && props.onAddImages) props.onAddImages(files)
        },
      }
      const pickImages = () => pickFile('image/png,image/jpeg,image/webp,image/gif', true, (files) => { if (files.length && props.onAddImages) props.onAddImages(files) })
      // 媒体格：完全复刻 dsh 原生「上传图片」chip 的样式与尺寸（64px 圆角方块、
      // 细边框、缩略图铺满、hover 右上角 ✕）。空位/新增用同尺寸的 ➕ 格表示；
      // 上传成功的图直接铺满该方块，不显示文件名。
      function mediaSlot(media, onRemove, tip) {
        return h('div', { className: 'svsg-slot', title: tip },
          h('img', { src: media, alt: '' }),
          h('button', { type: 'button', className: 'x', title: tip || '移除', onClick: onRemove }, '✕'),
        )
      }
      function addSlot(onPick, tip) {
        return h('button', { type: 'button', className: 'svsg-slot add', title: tip, 'aria-label': tip, onClick: onPick })
      }
      // 附件 rail（chat / video 共用，样式与原版一致；有图才出现）
      const rail = attachments.length === 0 ? null : h('div', Object.assign({ className: 'svsg-rail' }, dropZone),
        attachments.map((a) => h('div', { key: a.id, className: 'svsg-slot' },
          a.previewUrl ? h('img', { src: a.previewUrl, alt: '' }) : null,
          h('button', { type: 'button', className: 'x', title: '移除图片', onClick: () => { if (props.onRemoveImage) props.onRemoveImage(a.id) } }, '✕'),
        )),
        addSlot(pickImages, '添加图片'),
      )
      if (mode === 'image') {
        const isII = (st.imgType || 't2i') === 'i2i'
        // 图片已并入 tier 体系（一档一清单）：档位与尺寸都读分档矩阵，不假设「未分档清单 + 硬编码 1344」。
        const iiTiers = imageTiersOf(matrix, 'image.image2image')
        const iiTier = (st.imageTier && iiTiers.includes(st.imageTier)) ? st.imageTier : (iiTiers[0] || '')
        const iiImpl = isII && iiTier ? imageTierImpl(matrix, 'image.image2image', iiTier) : null
        // i2i 输出画幅：清单声明了 longSide 的实现 = aspect-ratio（可按面积选）；没声明 = follow-input（跟随参考图）
        const imgLong = isII
          ? ((iiImpl && iiImpl.longSide) || null)
          : (imageLongSide(matrix, 'image.text2image', st.imageTier) || null)
        // 契约 v2：尺寸由「分辨率轴」（面积 MP）× 画幅推导；不再从档位 longSide 推图。
        // 选项按该档实现的原生区间过滤：不出模型不支持的分辨率
        const resPlan = imageResPlan(matrix, isII ? 'image.image2image' : 'image.text2image', isII ? (iiTier || '') : (st.imageTier || ''), st.imgRes)
        const imgResKey = resPlan.preset ? resPlan.preset.key : imgResPreset(st.imgRes).key
        const imgMp = resPlan.preset ? resPlan.preset.mp : (resPlan.implArea || imgResPreset(st.imgRes).mp)
        const imgDims = dimsFromArea(st.ratio, imgMp)
        const showResPicker = !isII || Boolean(imgLong)
        const resOptions = (resPlan.valid.length ? resPlan.valid : IMG_RES_PRESETS).map((p) => [p.key, p.label])
        const rangeHint = resPlan.range.min != null ? '· 原生 ' + resPlan.range.min.toFixed(2) + '–' + resPlan.range.max.toFixed(2) + 'MP' : ''
        const imgCounts = [1, 2, 3, 4].map((n) => [String(n), n + ' 张'])
        const imgRefRow = isII
          ? h('div', { className: 'svsg-row' },
              h('span', { className: 'svsg-lbl' }, '参考图'),
              (st.refs && st.refs[0] && st.refs[0].media
                ? mediaSlot(mediaUrl(st.refs[0].media), () => dropRef(0), '移除参考图（仅删除本次上传/物化的副本）')
                : addSlot(() => openRefPicker('i2i'), '选择参考图（画布 / 资产库 / 本地）')),
            )
          : null
        return h('div', Object.assign({ className: 'svsg-inner' + (dragging ? ' svsg-dropon' : '') }, dropZone),
          rail,
          h('div', { className: 'svsg-row' },
            h('span', { className: 'svsg-skill' }, isII ? '🎨 image-generate · 图生图' : '🎨 image-generate · 文生图'),
            grp('类型', seg([['t2i', '文生图'], ['i2i', '图生图']], st.imgType || 't2i', setImgType)),
            isII ? null : grp('比例', sel(GEN_RATIOS.image.map((r) => [r, r]), st.ratio, (v) => { mutate({ ratio: v }); setTip(''); setError('') })),
            isII ? grp('档位', iiTiers.length
              ? sel(iiTiers.map((m) => [m, m]), iiTier, (v) => mutate({ imageTier: v }))
              : h('span', { className: 'svsg-hint' }, '档位读取中…')) : null,
            (isII ? null : grp('分辨率', sel(resOptions, imgResKey, (v) => { mutate({ imgRes: v }); setTip(''); setError('') }))),
            (showResPicker && isII ? grp('分辨率', sel(resOptions, imgResKey, (v) => { mutate({ imgRes: v }); setTip(''); setError('') })) : null),
            grp('张数', sel(imgCounts, String(st.count || 1), (v) => mutate({ count: Number(v) || 1 }))),
            h('span', { className: 'svsg-hint' }, showResPicker
              ? st.ratio + ' → ' + imgDims.width + '×' + imgDims.height + '（' + imgMp + 'MP）' + (rangeHint ? ' ' + rangeHint : '')
              : '尺寸跟随参考图（follow-input）'),
          ),
          imgRefRow,
          refPicker ? renderRefPicker() : null,
          (tip || error) ? h('div', { className: tip ? 'svsg-tip' : 'svsg-error' }, tip || error) : null,
        )
      }
      // chat 模式：仅附件 rail（视觉上与原 ui-attachment 行为对等）
      if (mode !== 'video') return rail

      const vcap = VIDEO_CAPABILITY[st.pipeline] || VIDEO_CAPABILITY.r2v
      const vTiers = tiersOf(matrix, vcap)
      const vt = (st.videoTier && (!vTiers.length || vTiers.includes(st.videoTier))) ? st.videoTier : (vTiers[0] || '')
      const vimpl = tierPick(matrix, vcap, vt)
      // 长边来自清单（与后端 computeManifestSize 同源）；清单尚未加载时按档位内置口径兜底
      const vLong = (vimpl && vimpl.longSide) || (vt === 'fast' ? 832 : 1344)
      const dims = svsDims(st.ratio, vLong)
      const vhint = '尺寸 ' + dims.width + '×' + dims.height
        + (vimpl ? ' · ' + vimpl.id + (vimpl.accel ? '（' + vimpl.accel + ' 加速）' : '') : '')
        + (vimpl && vimpl.estSeconds ? ' · 约 ' + Math.round(vimpl.estSeconds) + 's' : (vimpl ? ' · 耗时未知' : ''))
        + (vimpl && vimpl.available === false ? '　✗ 缺节点 ' + (vimpl.missingNodes || []).join('、') : '')
      const uploadRow = st.pipeline === 'r2v'
        ? h('div', { className: 'svsg-row' },
            st.refs.map((r, i) => (r.media ? mediaSlot(mediaUrl(r.media), () => dropRef(i), '移除参考图（仅删除本次上传/物化的副本）') : null)),
            st.refs.length < 8 ? addSlot(() => openRefPicker('r2v'), '选择参考图（画布 / 资产库 / 本地）') : null,
          )
        : h('div', { className: 'svsg-row' },
            h('span', { className: 'svsg-lbl' }, '首帧'),
            (st.first
              ? mediaSlot(mediaUrl(st.first.media), () => dropFrame('first'), '移除首帧')
              : addSlot(() => openRefPicker('first'), '选择首帧（画布 / 资产库 / 本地）')),
            h('span', { className: 'svsg-lbl' }, '末帧'),
            (st.last
              ? mediaSlot(mediaUrl(st.last.media), () => dropFrame('last'), '移除末帧')
              : addSlot(() => openRefPicker('last'), '选择末帧（画布 / 资产库 / 本地，可选）')),
          )

      return h('div', Object.assign({ className: 'svsg-inner' + (dragging ? ' svsg-dropon' : '') }, dropZone),
        h('div', { className: 'svsg-row' },
          h('span', { className: 'svsg-skill' }, '🎬 video-generate 已加载'),
          grp('类型', sel([['r2v', 'r2v 参考图'], ['i2v', 'i2v 首/末帧']], st.pipeline, (v) => { mutate({ pipeline: v }); setTip(''); setError('') })),
          grp('档位', vTiers.length
            ? sel(vTiers.map((t) => {
                const meta = tierMetaOf(matrix, vcap, t)
                return [t, t + (meta && meta.estSeconds ? ' · 约 ' + Math.round(meta.estSeconds) + 's' : '')]
              }), vt, (v) => { mutate({ videoTier: v }); setTip(''); setError('') })
            : h('span', { className: 'svsg-hint' }, '档位读取中…')),
          grp('比例', sel(GEN_RATIOS.video.map((r) => [r, r]), st.ratio, (v) => mutate({ ratio: v }))),
          grp('时长', sel(GEN_SECONDS.map((s) => [s.frames, s.label]), st.seconds, (v) => mutate({ seconds: v }))),
          h('span', { className: 'svsg-hint' }, vhint),
        ),
        uploadRow,
        refPicker ? renderRefPicker() : null,
        rail,
        (tip || error) ? h('div', { className: tip ? 'svsg-tip' : 'svsg-error' }, tip || error) : null,
      )
    }

    // =========================================================================
    // 画布的家（插件级配置项 canvasHome，见「设置 → ComfyUI → 界面」）
    // 启动时按配置**只注册一个家**，所以两种取值下都只可能有一个 studio iframe 实例
    //（结构上排除双实例，见 docs/right-sidebar-canvas-research.md §13）。
    //   'tab'     → conversation.view 会话区视图 tab（默认，现状）
    //   'sidebar' → 右侧栏 tab 类型 + 引导页胶囊（照抄 ui-sidebar-files 的原生做法）
    // 改动该项后需刷新页面（插件启动时读一次；设置页写明并给了一键刷新）。
    // =========================================================================
    const CANVAS_KIND = 'short-video-canvas'
    const CANVAS_ID = 'dsh-short-video-studio'
    const CANVAS_VIEW_ID = 'short-video-canvas'
    const CANVAS_LABEL = '画布'
    // 引导页胶囊的 order：files=10、terminal=20。画布排在宿主内置之前（本插件主面）。
    const CANVAS_GUIDE_ORDER = 5

    /**
     * 右栏引导页胶囊图标：一个分镜格。`IconProps` 只有 { size?, className? }（同
     * ui-sidebar-terminal 的 TerminalGuideIcon）。不传 icon 也能跑（引导页会用自带立方体占位符）。
     */
    function CanvasGuideIcon(props) {
      const size = (props && props.size) || 26
      return React.createElement('svg', {
        width: size, height: size, className: props && props.className,
        viewBox: '0 0 28 28', fill: 'none', 'aria-hidden': 'true',
      },
        React.createElement('rect', { x: 3, y: 4.5, width: 22, height: 19, rx: 3, fill: '#17191d' }),
        React.createElement('rect', { x: 6, y: 7.5, width: 7.5, height: 5.5, rx: 1.2, fill: '#5b8cff' }),
        React.createElement('rect', { x: 14.5, y: 7.5, width: 7.5, height: 5.5, rx: 1.2, fill: '#8a8f99' }),
        React.createElement('rect', { x: 6, y: 15.5, width: 16, height: 5, rx: 1.2, fill: '#2e3342' }),
      )
    }

    /** 家 = 会话区视图 tab（现状行为）。@returns 注销函数。 */
    function registerTabHome(ctx) {
      return ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: CANVAS_VIEW_ID,
        order: 20,
        label: CANVAS_LABEL,
      }, CanvasView))
    }

    /**
     * 家 = 右侧栏 tab 类型，走官方两阶段注册（与 ui-sidebar-files 同构）：
     * ① 类型定义进 `ctx.sidebarRightTabs`（含引导页胶囊）② 正文进 keyed 的 `sidebar.right.pane.tab`。
     * 不注册 `sidebar.right.pane.tab.title` —— 该席位可省，省略时 chip 直接用类型定义里的 title。
     * 正文**复用同一个 CanvasView**：session 作用域的席位同样拿到 sessionId / useWorkspaces /
     * inputActions（standardProps 按作用域下发，与贡献方是哪个包无关）。
     * 依赖用 `ctx.inject` 软注入：宿主没装右侧栏插件时回调不执行，整个浏览器半不会挂。
     * @returns 右栏家是否已注册。宿主未提供右侧栏服务时返回 false，调用方据此**保留**会话区家
     *   （画布始终可达——配错/禁用了右侧栏不该让画布消失）。
     */
    function registerSidebarHome(ctx) {
      // 先做**同步**可用性探测，再看是否注册。不能只靠 `ctx.inject` 的回调是否立刻执行来判断：
      // 依赖「稍后才出现」时回调也会在彼时执行，那样就会与会话区家同时存在（两个家）。
      const available = typeof ctx.get === 'function' && ctx.get('sidebarRightTabs') !== undefined
      if (!available) return false
      ctx.inject(['slots', 'sidebarRightTabs'], (scope) => {
        scope.effect(() => scope.sidebarRightTabs.register({
          id: CANVAS_ID,
          kind: CANVAS_KIND,
          title: () => CANVAS_LABEL,
          guide: [{
            id: 'canvas',
            order: CANVAS_GUIDE_ORDER,
            title: () => '短视频画布',
            description: () => '在右栏边看边生成：资产 / 镜头 / 片段',
            icon: CanvasGuideIcon,
          }],
        }), 'dsh-short-video-studio: 画布右栏类型')
        scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
          name: 'sidebar.right.pane.tab',
          // key 必须是**实现 id**（不是 kind）：shell 用 `entryKey: definition.id ?? tab.kind` 派发
          key: CANVAS_ID,
        }, CanvasView)), 'dsh-short-video-studio: 画布右栏正文')
      })
      return true
    }

    /**
     * 按配置注册唯一的一个家。
     * 同步先注册默认家（'tab' = 现状），异步读到 'sidebar' 时才改注册右栏并注销它：
     * 零回归、配置请求失败即默认、不需要 localStorage 镜像。启动瞬间多出的那个 tab 在读到
     * 配置后立即注销（改配置后本就建议刷新页面，该窗口对用户不可见）。
     */
    function applyCanvasHome(ctx) {
      const disposeTabHome = registerTabHome(ctx)
      fetch(CONFIG_API).then((r) => r.json()).then((d) => {
        if (!(d && d.ok && d.config && d.config.canvasHome === 'sidebar')) return
        // 依赖不可用（宿主未装/禁用了右侧栏插件）→ 不注销会话区家：画布仍然可达
        if (!registerSidebarHome(ctx)) {
          console.warn('[dsh-short-video-studio] canvasHome=sidebar，但宿主的右侧栏服务不可用：画布保留在会话区标签页。')
          return
        }
        try {
          if (typeof disposeTabHome === 'function') disposeTabHome()
        } catch (e) {
          console.warn('[dsh-short-video-studio] 注销会话区画布 tab 失败（可能同时出现两个画布）:', e)
        }
      }).catch(() => { /* 读不到配置 → 保持默认家 'tab' */ })
    }

    function apply(ctx) {
      // 画布主题跟随宿主：记下 ctx 并订阅 ui-theme 的 theme/change（画布组件按需读取配色方案）。
      watchTheme(ctx)

      // 内嵌生成工具条：shadow conversation.input.attachments（priority:-1）——
      // 渲染在原生输入卡内、textarea 上方。chat 模式下退化为附件 rail。
      try {
        ctx.slots.inject('conversation.input.attachments', () => ctx.slots.register({
          name: 'conversation.input.attachments',
          priority: -1,
          inject: (sessionId) => ({ sessionId }),
        }, InnerGenBar))
      } catch (e) {
        console.warn('[dsh-short-video-studio] conversation.input.attachments 接管失败（附件 rail 由原生提供）:', e)
      }

      // 画布的家（canvasHome：'tab' = 会话视图 tab / 'sidebar' = 右侧栏 tab 类型）。
      // 只注册选中的那一个 —— 两种配置下都只有一个 studio iframe 实例。
      applyCanvasHome(ctx)

      // 输入框生成模式（共用 dsh 输入框 + 默认发送键）：工具行左端开关 + 卡内生成条。
      try {
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'svs-generator-toggle',
          order: 10,
          inject: (sessionId) => ({ sessionId }),
        }, GenToggle))
      } catch (e) {
        console.warn('[dsh-short-video-studio] conversation.input.left 注册失败（可忽略；生成入口不可用）:', e)
      }

      // DSH 设置页新增「ComfyUI」一级设置段
      try {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'comfyui',
          order: 120,
          label: () => 'ComfyUI',
        }, ComfyUISettings))
      } catch (e) {
        console.warn('[dsh-short-video-studio] settings.section 注册失败:', e)
      }
    }

    exports.apply = apply
    exports.inject = inject
    // 测试面（宿主忽略）：工具条命令行拼装与档位取值，供 scripts/smoke-client-settings.mjs 断言
    exports.__test = { svsVideoHeader, svsImageHeader, svsDims, tierPick, tiersOf, tierMetaOf, modesOf, unclassifiedLongSide, imageTiersOf, imageTierImpl, imageLongSide, matrixLongSide, GEN_DEFAULT, genStateOf, genPatch }
    // 画布的家（供 scripts/smoke-canvas-home.mjs 断言两种配置下的席位注册互斥）
    exports.__canvasHome = {
      CANVAS_KIND, CANVAS_ID, CANVAS_VIEW_ID, CANVAS_LABEL, CANVAS_GUIDE_ORDER,
      CanvasGuideIcon, registerTabHome, registerSidebarHome, applyCanvasHome, CanvasView,
    }
    // 画布主题（供 scripts/smoke-canvas-home.mjs 断言「跟随宿主浅/深」的纯逻辑部分）
    exports.__canvasTheme = {
      readScheme, bootSchemeOnce, postThemeToFrame, watchTheme, subscribeScheme,
      /** 清掉首屏主题缓存（测试面：多个用例共享同一个模块实例）。 */
      resetThemeCache: () => { bootScheme = undefined; hostCtx = null; schemeListeners.clear() },
    }
    return module.exports
  },
})
