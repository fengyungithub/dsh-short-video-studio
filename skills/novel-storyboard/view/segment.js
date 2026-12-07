/**
 * 分镜段详情：严格按 v3 vSegment 布局 + 预览/编辑两态。
 *
 * 布局：这一段的切（时间轴 + 选中切卡 + 产物计数）→ 对齐指令只读 →
 *       提示词（按契约分段）→ 辅助字段 → 空间锁。
 * 两态：预览只读；编辑态才出现 textarea，保存/取消在统一 form-mode-actions。
 */
export default function mount(host, ctx) {
  const node = ctx.node || {}
  const data = ctx.data || node.params?.data || {}
  const values = node.params?.values || {}
  const project = ctx.project || { nodes: [] }
  const cuts = (Array.isArray(data.cuts) ? data.cuts : []).map((c, i) => ({
    ...c,
    index: Number.isFinite(c.index) ? c.index : i,
    start: Number.isFinite(c.start) ? c.start : 0,
  }))
  const duration = Number(data.duration) || cuts.reduce((n, c) => n + (Number(c.seconds) || 0), 0)

  let h3 = String(values.h3Prompt ?? data.h3Prompt ?? '')
  let blocking = String(values.blocking ?? data.blocking ?? '')
  let soundscape = String(values.soundscape ?? data.soundscape ?? '')
  let music = String(values.music ?? data.music ?? '')
  let dirty = false
  let editing = false
  let selected = 0

  const SECTION_LABEL = {
    integrated_multimodal_description: '画面描述（逐镜、[Shot k] 切点）',
    overall_soundscape: '环境声',
    non_diegetic_music: '配乐',
    preamble: '前言 / 对齐指令',
  }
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
  const origin = { h3, blocking, soundscape, music, sections: JSON.parse(JSON.stringify(sections)) }

  const head = document.createElement('div')
  head.className = 'sb-head'
  const title = document.createElement('span'); title.className = 'sb-title'; title.textContent = data.id || node.title || ''
  const meta = document.createElement('span'); meta.className = 'sb-meta'
  const status = document.createElement('span'); status.className = 'sb-meta'
  const modeBar = document.createElement('div'); modeBar.className = 'form-mode-actions sb-mode'
  head.append(title, meta, status, modeBar)
  host.appendChild(head)

  const markDirty = () => { dirty = true; status.textContent = '未保存' }
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  const chip = (t) => { const s = document.createElement('span'); s.className = 'sb-chip'; s.textContent = String(t); return s }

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
    sections = JSON.parse(JSON.stringify(origin.sections))
    for (const ta of host.querySelectorAll('.sb-edit-only[data-orig]')) {
      ta.value = ta.dataset.orig
      const pre = ta.previousElementSibling
      if (pre && pre.classList.contains('sb-preview-only')) pre.textContent = ta.dataset.orig
    }
    editing = false; dirty = false; status.textContent = '已保存'
    paintMode(); paintEditing(); renderSelected()
  }

  function section(titleText, extra) {
    const sec = document.createElement('section')
    sec.className = 'sb-section'
    if (titleText) {
      const h = document.createElement('div')
      h.className = 'sb-section-h'
      h.textContent = titleText
      if (extra) {
        const em = document.createElement('em'); em.className = 'sb-meta'; em.textContent = extra
        h.appendChild(em)
      }
      sec.appendChild(h)
    }
    host.appendChild(sec)
    return sec
  }

  // ── 这一段的切：时间轴 + 选中切卡 ───────────────────────
  const cutSec = section('这一段的切')
  const timeline = document.createElement('div')
  timeline.className = 'sb-timeline'
  const track = document.createElement('div')
  track.className = 'tl-track'
  timeline.appendChild(track)
  const tlMeta = document.createElement('div')
  tlMeta.className = 'tl-meta sb-meta'
  timeline.appendChild(tlMeta)
  cutSec.appendChild(timeline)

  const cutCard = document.createElement('div')
  cutCard.className = 'sb-cut-card'
  cutSec.appendChild(cutCard)

  const nameOf = (id) => {
    for (const n of project.nodes || []) {
      if (n.params?.view?.kind === 'character' && String(n.params?.meta?.castId || '') === String(id)) {
        return String(n.params?.meta?.character || n.title || '').replace(/\s*角色设定$/, '')
      }
    }
    return id
  }
  const contract = String(project.settings?.video?.promptContract || values.promptContract || '')
  const okAlign = () => cuts.filter((c) => c.start > 0).map((c) => c.start).every((t) => String(h3).includes(`${t.toFixed(2)}-second`) || String(h3).includes(`${t.toFixed(2)} 秒处`))
  const ownerNodes = (project.nodes || []).filter((n) => n.params?.meta?.segmentId === (data.id || '') || n.params?.meta?.segmentKey === (data.id || ''))
  const kfN = ownerNodes.filter((n) => n.kind === 'image').length
  const clipN = ownerNodes.filter((n) => n.kind === 'video').length

  function paintTimeline() {
    track.innerHTML = ''
    cuts.forEach((c, i) => {
      const el = document.createElement('button')
      el.className = 'tl-cut' + (i === selected ? ' on' : '')
      el.type = 'button'
      el.style.flex = String((Number(c.seconds) || 1) / (duration || 1) * 100)
      if (c.picture) {
        const im = document.createElement('img'); im.loading = 'lazy'
        im.src = ctx.mediaUrl ? ctx.mediaUrl(c.picture) : c.picture
        el.appendChild(im)
      } else {
        const empty = document.createElement('span'); empty.className = 'empty'; empty.textContent = '未出帧'
        el.appendChild(empty)
      }
      const lab = document.createElement('span'); lab.className = 'lab'
      lab.innerHTML = `<b>${i + 1}</b><span>${esc(c.size || '')} ${c.seconds || 0}s</span>`
      el.appendChild(lab)
      el.onclick = () => { selected = i; paintTimeline(); renderSelected() }
      track.appendChild(el)
    })
    tlMeta.innerHTML = `共 ${cuts.length} 切 · ${duration.toFixed(1)}s · ${Math.round(duration * 24)} 帧 @24fps`
      + `　契约 ${esc(contract)} ${okAlign() ? '✓' : '✗'}`
      + `　本段产物 ${kfN} 张关键帧${clipN ? ` + ${clipN} 段片段` : ''}（owner = 本段）`
    meta.textContent = `${cuts.length} 切 · ${duration.toFixed(1)}s · ${Math.round(duration * 24)} 帧 @24fps`
  }

  function renderSelected() {
    cutCard.innerHTML = ''
    const c = cuts[selected]
    if (!c) return
    const pic = document.createElement('div')
    pic.className = 'sb-pic'
    if (c.picture) {
      const im = document.createElement('img'); im.loading = 'lazy'
      im.src = ctx.mediaUrl ? ctx.mediaUrl(c.picture) : c.picture
      pic.appendChild(im)
    } else {
      pic.textContent = '未出帧'
    }
    cutCard.appendChild(pic)

    const body = document.createElement('div')
    body.className = 'sb-body'
    const h = document.createElement('b')
    h.className = 'sb-cut-title'
    h.textContent = `第 ${selected + 1} 切 · ${c.size || ''} · ${c.seconds || 0}s · ${c.camera || ''}`
    body.appendChild(h)
    const grid = document.createElement('div')
    grid.className = 'sb-grid'
    for (const [label, val] of [['镜头', c.lens], ['机位', c.cameraPosition], ['构图', c.composition], ['视线', c.eyeline], ['焦点', c.focus], ['稳定', c.stability]]) {
      const d = document.createElement('span')
      d.innerHTML = `<u>${label}</u>${esc(val || '—')}`
      grid.appendChild(d)
    }
    body.appendChild(grid)
    const chips = document.createElement('div')
    chips.className = 'sb-chips'
    for (const id of c.characters || []) chips.appendChild(chip(nameOf(id)))
    for (const id of c.props || []) chips.appendChild(chip(id))
    if ((c.beats || []).length) chips.appendChild(chip(`节拍 ${c.beats.join(' / ')}`))
    body.appendChild(chips)
    if (c.frame) {
      const f = document.createElement('div'); f.className = 'sb-frame'; f.textContent = c.frame
      body.appendChild(f)
    }
    const acts = document.createElement('div'); acts.className = 'sb-actions'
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
    cutCard.appendChild(body)
  }

  // ── 对齐指令（只读） ───────────────────────────────────
  const alignSec = section('对齐指令（自动生成，只读）')
  const pre = sections.find((s) => s.name === 'preamble')
  const alignBox = document.createElement('div')
  alignBox.className = 'alignbox'
  alignBox.textContent = pre?.text || h3.split('\n')[0] || ''
  const alignNote = document.createElement('div')
  alignNote.className = 'sb-meta'
  alignNote.textContent = okAlign() ? '✓ 每个切点与 Picture 秒数逐字一致' : '✗ 切点与对齐指令不一致，改切时长后要重生成'
  alignSec.append(alignBox, alignNote)

  // ── 提示词（按契约分段） ──────────────────────────────
  const promptSec = section('提示词（按契约分段）', `契约 ${contract}`)
  for (const s of sections) {
    const lab = document.createElement('label')
    lab.className = 'sb-field'
    const h = document.createElement('span'); h.className = 'sb-field-h'
    h.innerHTML = `<b>${esc(s.label)}</b><em class="sb-meta">${esc(s.name)} · ${s.text.length} 字</em>`
    const ro = document.createElement('div')
    ro.className = 'sb-mono sb-preview-only'; ro.textContent = s.text
    const ta = document.createElement('textarea')
    ta.className = 'sb-textarea sb-edit-only'
    ta.rows = Math.max(3, Math.min(14, Math.ceil(s.text.length / 70)))
    ta.value = s.text; ta.dataset.orig = s.text
    ta.oninput = () => { s.text = ta.value; markDirty(); ro.textContent = ta.value }
    lab.append(h, ro, ta)
    promptSec.appendChild(lab)
  }

  // ── 辅助字段 ──────────────────────────────────────────
  const aux = section('辅助字段')
  const auxGrid = document.createElement('div'); auxGrid.className = 'sb-aux-grid'
  for (const [label, val, set] of [['开场走位（照抄站位）', blocking, (v) => { blocking = v }], ['环境声（给配音）', soundscape, (v) => { soundscape = v }]]) {
    const lab = document.createElement('label'); lab.className = 'sb-field'
    const h = document.createElement('span'); h.className = 'sb-field-h'; h.innerHTML = `<b>${label}</b>`
    const ro = document.createElement('div'); ro.className = 'sb-mono sb-preview-only'; ro.textContent = val || '—'
    const ta = document.createElement('textarea'); ta.className = 'sb-textarea sb-edit-only'; ta.rows = 2
    ta.value = val || ''; ta.dataset.orig = val || ''
    ta.oninput = () => { set(ta.value); markDirty(); ro.textContent = ta.value || '—' }
    lab.append(h, ro, ta); auxGrid.appendChild(lab)
  }
  aux.appendChild(auxGrid)
  const musicLab = document.createElement('label'); musicLab.className = 'sb-field'
  const musicH = document.createElement('span'); musicH.className = 'sb-field-h'; musicH.innerHTML = '<b>音乐</b>'
  const musicRo = document.createElement('div'); musicRo.className = 'sb-mono sb-preview-only'; musicRo.textContent = music || '—'
  const musicTa = document.createElement('textarea'); musicTa.className = 'sb-textarea sb-edit-only'; musicTa.rows = 1
  musicTa.value = music || ''; musicTa.dataset.orig = music || ''
  musicTa.oninput = () => { music = musicTa.value; markDirty(); musicRo.textContent = music || '—' }
  musicLab.append(musicH, musicRo, musicTa); aux.appendChild(musicLab)

  // ── 空间锁（只读） ────────────────────────────────────
  const spaceLine = String(values.spaceLine ?? data.spaceLine ?? '')
  if (spaceLine) {
    const sec = section('空间锁（只读，逐字进提示词）')
    const mono = document.createElement('div'); mono.className = 'mono-ro'; mono.textContent = spaceLine
    sec.appendChild(mono)
  }

  // footer 动作：校验契约 / 取上下文包 / 生成片段（由 syncDetailActions 搬到 footer 右侧）
  const themeActions = document.createElement('div')
  themeActions.className = 'theme-actions'
  const check = document.createElement('button')
  check.className = 'btn'; check.type = 'button'; check.dataset.act = 'b1'; check.textContent = '校验契约'
  check.onclick = () => {
    const missing = ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music'].filter((x) => !sections.some((s) => s.name === x))
    status.textContent = `校验：${okAlign() ? '切点一致' : '切点不一致'}${missing.length ? ` · 缺 ${missing.join('/')}` : ' · 契约段齐全'}`
  }
  themeActions.appendChild(check)
  if (ctx.askAi) {
    const ctxBtn = document.createElement('button')
    ctxBtn.className = 'btn'; ctxBtn.type = 'button'; ctxBtn.dataset.act = 'b2'; ctxBtn.textContent = '取上下文包'
    ctxBtn.onclick = () => ctx.askAi(`请用 canvas_context 取分镜段 ${node.id}（${data.id || node.title}）的上下文包，说明会带上哪些上游，不要直接生成。`)
    themeActions.appendChild(ctxBtn)
    const gen = document.createElement('button')
    gen.className = 'btn btn-accent'; gen.type = 'button'; gen.dataset.act = 'generate'; gen.textContent = '生成片段'
    gen.onclick = () => ctx.askAi(`请按画布分镜段 ${node.id}（${data.id || node.title}）生成视频片段：先用 canvas_context 取上下文，再按项目视频档位生成；先说明会改哪些节点。`)
    themeActions.appendChild(gen)
  }
  host.appendChild(themeActions)

  function paintEditing() {
    for (const el of host.querySelectorAll('.sb-preview-only')) el.style.display = editing ? 'none' : ''
    for (const el of host.querySelectorAll('.sb-edit-only')) el.style.display = editing ? '' : 'none'
  }

  paintTimeline()
  renderSelected()
  paintMode()
  paintEditing()
  status.textContent = '已保存'
  if (typeof ctx.syncActions === 'function') ctx.syncActions()
}
