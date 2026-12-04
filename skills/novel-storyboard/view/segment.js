/**
 * 分镜段详情：切点时间轴 + 每切镜头信息 + 对齐校验 + 契约分段提示词。
 *
 * 数据：node.params.data（cuts/h3Prompt/spaceLine…）与 node.params.values。
 * 保存：ctx.saveFields 走字段级入口（commit/锁/冲突检测），不直接改 project.json。
 */
export default function mount(host, ctx) {
  const node = ctx.node || {}
  const data = ctx.data || node.params?.data || {}
  const values = node.params?.values || {}
  const cuts = (Array.isArray(data.cuts) ? data.cuts : []).map((c, i) => ({
    ...c,
    index: Number.isFinite(c.index) ? c.index : i,
    start: Number.isFinite(c.start) ? c.start : 0,
  }))
  const duration = Number(data.duration) || cuts.reduce((n, c) => n + (Number(c.seconds) || 0), 0)
  const project = ctx.project || { nodes: [] }
  const names = { characters: {}, props: {}, scenes: {} }
  for (const n of project.nodes || []) {
    if (n.params?.meta?.assetKind === 'character' || n.params?.view?.kind === 'character') names.characters[n.params?.ids?.characterId || n.params?.meta?.id] = n.title.replace(/\s*角色设定$/, '')
  }

  let h3 = String(values.h3Prompt ?? data.h3Prompt ?? '')
  let blocking = String(values.blocking ?? data.blocking ?? '')
  let soundscape = String(values.soundscape ?? data.soundscape ?? '')
  let music = String(values.music ?? data.music ?? '')
  let dirty = false

  const head = document.createElement('div')
  head.className = 'sb-head'
  const title = document.createElement('span'); title.className = 'sb-title'; title.textContent = data.id || node.title || ''
  const meta = document.createElement('span'); meta.className = 'sb-meta'
  const metaText = () => `${cuts.length} 切 · ${duration.toFixed(1)}s · ${Math.round(duration * 24)} 帧 @24fps`
  meta.textContent = metaText()
  const status = document.createElement('span'); status.className = 'sb-meta'
  const modeBar = document.createElement('div')
  modeBar.className = 'form-mode-actions sb-mode'
  head.appendChild(modeBar)
  head.append(title, meta, status)
  host.appendChild(head)

  let editing = false
  const origin = { h3, blocking, soundscape, music }
  const markDirty = (t) => { dirty = true; status.textContent = t || '未保存' }

  function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])) }
  function chip(t) { const s = document.createElement('span'); s.className = 'sb-chip'; s.textContent = String(t); return s }

  const SECTION_LABEL = {
    integrated_multimodal_description: '画面描述（逐镜、[Shot k] 切点）',
    overall_soundscape: '环境声',
    non_diegetic_music: '配乐',
    preamble: '前言 / 对齐指令',
  }
  // 解析 h3Prompt 的契约分段（preamble + `name:` 行）
  const FIELD_ALIAS = {
    '整体视听描述': 'integrated_multimodal_description',
    '整体音景': 'overall_soundscape',
    '非叙事配乐': 'non_diegetic_music',
  }
  const parseSections = (text) => {
    const out = []
    const re = /^([a-z][a-z0-9_]*|整体视听描述|整体音景|非叙事配乐)(:?：)[ \t]*/gm
    const hits = [...String(text || '').matchAll(re)]
    if (!hits.length) return [{ name: 'prompt', label: '提示词', text: String(text || '') }]
    if (hits[0].index > 0) out.push({ name: 'preamble', label: '前言 / 对齐指令', text: text.slice(0, hits[0].index).trim() })
    hits.forEach((m, i) => {
      const start = m.index + m[0].length
      const end = i + 1 < hits.length ? hits[i + 1].index : text.length
      const raw = m[1]
      const name = FIELD_ALIAS[raw] || raw
      out.push({ name, rawName: raw, delim: m[2] || ':', label: SECTION_LABEL[name] || name, text: text.slice(start, end).trim() })
    })
    return out
  }
  const buildH3 = (secs) => secs.map((s) => (s.name === 'preamble' ? s.text : `${s.rawName || s.name}${s.delim || ':'}\n${s.text}`)).join('\n\n').trim()
  let sections = parseSections(h3)

  function paintMode() {
    modeBar.innerHTML = ''
    if (!editing) {
      const edit = document.createElement('button')
      edit.className = 'btn btn-accent'; edit.type = 'button'; edit.textContent = '编辑'
      edit.onclick = () => { editing = true; paintMode(); paintEditing() }
      modeBar.appendChild(edit)
    } else {
      const save = document.createElement('button')
      save.className = 'btn btn-accent'; save.type = 'button'; save.textContent = '保存'
      save.onclick = saveAll
      const cancel = document.createElement('button')
      cancel.className = 'btn'; cancel.type = 'button'; cancel.textContent = '取消'
      cancel.onclick = cancelEdit
      modeBar.append(save, cancel)
    }
  }

  async function saveAll() {
    const saveBtn = modeBar.querySelector('.btn-accent')
    if (saveBtn) saveBtn.disabled = true
    status.textContent = '保存中…'
    try {
      h3 = buildH3(sections)
      await ctx.saveFields({ h3Prompt: h3, blocking, soundscape, music })
      dirty = false; editing = false; status.textContent = '已保存'
      paintMode(); paintEditing()
      if (ctx.reload) await ctx.reload()
    } catch (e) {
      if (saveBtn) saveBtn.disabled = false
      status.textContent = '保存失败：' + (e.message || e)
    }
  }

  function cancelEdit() {
    h3 = origin.h3; blocking = origin.blocking; soundscape = origin.soundscape; music = origin.music
    sections = parseSections(h3)
    for (const ta of host.querySelectorAll('.sb-edit-only[data-orig]')) {
      ta.value = ta.dataset.orig
      const pre = ta.previousElementSibling
      if (pre && pre.classList.contains('sb-preview-only')) pre.textContent = ta.dataset.orig
    }
    editing = false; dirty = false; status.textContent = '已保存'
    paintMode(); paintEditing()
  }

  function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])) }
  function chip(t) { const s = document.createElement('span'); s.className = 'sb-chip'; s.textContent = String(t); return s }


  const timeline = document.createElement('div')
  timeline.className = 'sb-timeline'
  let acc = 0
  cuts.forEach((c) => {
    c.start = acc
    const seg = document.createElement('button')
    seg.className = 'sb-seg'
    seg.type = 'button'
    seg.style.left = `${(c.start / (duration || 1)) * 100}%`
    seg.style.width = `${((Number(c.seconds) || 0) / (duration || 1)) * 100}%`
    seg.title = `第 ${c.index + 1} 切 · ${c.size || ''} · ${c.seconds || 0}s`
    if (c.picture) {
      const im = document.createElement('img')
      im.src = ctx.mediaUrl ? ctx.mediaUrl(c.picture) : c.picture
      im.loading = 'lazy'
      seg.appendChild(im)
    }
    const lab = document.createElement('span')
    lab.className = 'sb-seg-label'
    lab.textContent = `${c.index + 1} · ${c.seconds || 0}s`
    seg.appendChild(lab)
    seg.onclick = () => seg.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    timeline.appendChild(seg)
    acc += Number(c.seconds) || 0
  })
  host.appendChild(timeline)

  const align = document.createElement('div')
  align.className = 'sb-align'
  const expected = cuts.filter((c) => c.start > 0).map((c) => c.start)
  const okAlign = expected.every((t) => String(h3).includes(`${t.toFixed(2)}-second`) || String(h3).includes(`${t.toFixed(2)} 秒处`))
  align.textContent = `${okAlign ? '✓' : '✗'} 对齐：${cuts.length - 1} 个切点 / ${duration.toFixed(1)}s${okAlign ? '（切点与 Picture 秒数一致）' : '（切点与提示词不一致，改切时长后要重生成）'}`
  align.classList.toggle('bad', !okAlign)
  host.appendChild(align)

  const acts = document.createElement('div')
  acts.className = 'sb-actions sb-top-actions'
  const check = document.createElement('button')
  check.className = 'btn small'; check.type = 'button'; check.textContent = '校验契约'
  check.onclick = () => {
    const missing = ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music'].filter((x) => !sections.some((s) => s.name === x))
    status.textContent = `校验：${okAlign ? '切点一致' : '切点不一致'}${missing.length ? ` · 缺 ${missing.join('/')}` : ' · 契约段齐全'}`
  }
  acts.appendChild(check)
  if (ctx.askAi) {
    const ctxBtn = document.createElement('button')
    ctxBtn.className = 'btn small'; ctxBtn.type = 'button'; ctxBtn.textContent = '取上下文包'
    ctxBtn.onclick = () => ctx.askAi(`请用 canvas_context 取分镜段 ${node.id}（${data.id || node.title}）的上下文包，说明会带上哪些上游，不要直接生成。`)
    acts.appendChild(ctxBtn)
    const gen = document.createElement('button')
    gen.className = 'btn small btn-accent'; gen.type = 'button'; gen.textContent = '生成片段'
    gen.onclick = () => ctx.askAi(`请按画布分镜段 ${node.id}（${data.id || node.title}）生成视频片段：先用 canvas_context 取上下文，再按项目视频档位生成；先说明会改哪些节点。`)
    acts.appendChild(gen)
  }
  host.appendChild(acts)

  const owner = document.createElement('div')
  owner.className = 'sb-meta'
  const ownerNodes = (project.nodes || []).filter((n) => n.params?.meta?.segmentId === (data.id || '') || n.params?.meta?.segmentKey === (data.id || ''))
  owner.textContent = `本段产物：${ownerNodes.filter((n) => n.kind === 'image').length} 张关键帧 · ${ownerNodes.filter((n) => n.kind === 'video').length} 段片段（owner = 本段）`
  host.appendChild(owner)

  const grid = document.createElement('div')
  grid.className = 'sb-cuts'
  host.appendChild(grid)
  const nameOf = (id) => names.characters[id] || id
  cuts.forEach((c) => {
    const card = document.createElement('div')
    card.className = 'sb-cut'
    const pic = document.createElement('div')
    pic.className = 'sb-pic'
    if (c.picture) {
      const im = document.createElement('img')
      im.src = ctx.mediaUrl ? ctx.mediaUrl(c.picture) : c.picture
      im.alt = `cut ${c.index + 1}`
      im.loading = 'lazy'
      pic.appendChild(im)
    } else {
      pic.textContent = '未出帧'
    }
    const tag = document.createElement('span')
    tag.className = 'sb-frame-tag'
    tag.textContent = `${c.index + 1} · ${c.size || ''} · ${c.seconds || 0}s`
    pic.appendChild(tag)
    card.appendChild(pic)

    const body = document.createElement('div')
    body.className = 'sb-body'
    const k = document.createElement('div')
    k.className = 'sb-k'
    k.textContent = `${c.camera || ''}`
    body.appendChild(k)
    const info = document.createElement('div')
    info.className = 'sb-grid'
    for (const [label, val] of [['镜头', c.shot], ['机位', c.cameraPosition], ['构图', c.composition], ['视线', c.eyeline], ['焦点', c.focus], ['稳定', c.stability], ['镜片', c.lens]]) {
      const d = document.createElement('div')
      d.innerHTML = `<u>${label}</u>${esc(val || '—')}`
      info.appendChild(d)
    }
    body.appendChild(info)
    if ((c.characters || []).length || (c.props || []).length || (c.beats || []).length) {
      const chips = document.createElement('div')
      chips.className = 'sb-chips'
      for (const id of c.characters || []) chips.appendChild(chip(nameOf(id)))
      for (const id of c.props || []) chips.appendChild(chip(id))
      if ((c.beats || []).length) chips.appendChild(chip(`节拍 ${c.beats.join(' / ')}`))
      body.appendChild(chips)
    }
    if (c.frame) {
      const f = document.createElement('div')
      f.className = 'sb-frame'
      f.textContent = c.frame
      body.appendChild(f)
    }
    const acts = document.createElement('div')
    acts.className = 'sb-actions'
    if (ctx.generateCut) {
      const regen = document.createElement('button')
      regen.className = 'btn small'; regen.type = 'button'; regen.textContent = '重抽这一帧'
      regen.onclick = async () => {
        regen.disabled = true; regen.textContent = '抽卡中…'
        try { await ctx.generateCut(c.frame || c.shot || '', `cuts.${c.index}.picture`, c.refs || []); if (ctx.reload) await ctx.reload() }
        catch (e) { regen.disabled = false; regen.textContent = '重抽这一帧'; status.textContent = '抽卡失败：' + (e.message || e) }
      }
      acts.appendChild(regen)
    }
    if (c.keyframeId && ctx.openNode) {
      const open = document.createElement('button')
      open.className = 'btn small'; open.type = 'button'; open.textContent = '打开关键帧'
      open.onclick = () => ctx.openNode(c.keyframeId)
      acts.appendChild(open)
    }
    body.appendChild(acts)
    card.appendChild(body)
    grid.appendChild(card)
  })

  const spaceLine = String(values.spaceLine ?? data.spaceLine ?? '')
  if (spaceLine) {
    const sec = document.createElement('section')
    sec.className = 'sb-section'
    sec.innerHTML = '<div class="sb-section-h">空间锁（只读，逐字进提示词）</div>'
    const pre = document.createElement('div'); pre.className = 'sb-mono'; pre.textContent = spaceLine
    sec.appendChild(pre); host.appendChild(sec)
  }

  const promptSec = document.createElement('section')
  promptSec.className = 'sb-section'
  promptSec.innerHTML = '<div class="sb-section-h">提示词（按契约分段）</div>'
  for (const s of sections) {
    const lab = document.createElement('label')
    lab.className = 'sb-field'
    const h = document.createElement('span')
    h.className = 'sb-field-h'
    h.innerHTML = `<b>${esc(s.label)}</b><em class="sb-meta">${esc(s.name)} · ${s.text.length} 字</em>`
    const pre = document.createElement('div')
    pre.className = 'sb-mono sb-preview-only'
    pre.textContent = s.text
    const ta = document.createElement('textarea')
    ta.className = 'sb-textarea sb-edit-only'
    ta.rows = Math.max(3, Math.min(14, Math.ceil(s.text.length / 70)))
    ta.value = s.text
    ta.dataset.orig = s.text
    ta.oninput = () => { s.text = ta.value; markDirty(); pre.textContent = ta.value }
    lab.append(h, pre, ta); promptSec.appendChild(lab)
  }
  host.appendChild(promptSec)

  const aux = document.createElement('section')
  aux.className = 'sb-section'
  aux.innerHTML = '<div class="sb-section-h">辅助字段</div>'
  for (const [key, label, val, set] of [
    ['blocking', '开场走位（照抄站位）', blocking, (v) => { blocking = v }],
    ['soundscape', '环境声（给配音）', soundscape, (v) => { soundscape = v }],
    ['music', '音乐', music, (v) => { music = v }],
  ]) {
    const lab = document.createElement('label')
    lab.className = 'sb-field'
    const h = document.createElement('span'); h.className = 'sb-field-h'; h.innerHTML = `<b>${label}</b>`
    const pre = document.createElement('div')
    pre.className = 'sb-mono sb-preview-only'; pre.textContent = val || '—'
    const ta = document.createElement('textarea')
    ta.className = 'sb-textarea sb-edit-only'; ta.rows = 2; ta.value = val || ''
    ta.dataset.orig = val || ''
    ta.oninput = () => { set(ta.value); markDirty(); pre.textContent = ta.value || '—' }
    lab.append(h, pre, ta); aux.appendChild(lab)
  }
  host.appendChild(aux)

  function paintEditing() {
    for (const el of host.querySelectorAll('.sb-preview-only')) el.style.display = editing ? 'none' : ''
    for (const el of host.querySelectorAll('.sb-edit-only')) el.style.display = editing ? '' : 'none'
  }

  paintMode()
  paintEditing()
  status.textContent = '已保存'
  if (typeof ctx.syncActions === 'function') ctx.syncActions()
}
