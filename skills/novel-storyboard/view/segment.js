export default function mount(host, ctx) {
  const editing = Boolean(ctx.editing)
  let data = ctx.data || {}
  let cuts = Array.isArray(data.cuts) ? data.cuts.map((c, i) => ({ ...c, index: i })) : []
  let start = 0
  for (const c of cuts) { c.start = Number.isFinite(c.start) ? c.start : start; start += Number(c.seconds) || 0 }
  const duration = Number(data.duration) || start
  const save = async (msg) => {
    data = { ...data, cuts }
    await ctx.patchData(data)
    if (msg && status) status.textContent = msg
  }
  const head = document.createElement('div'); head.className = 'sb-head'
  const title = document.createElement('span'); title.className = 'sb-title'; title.textContent = data.id || ''
  const meta = document.createElement('span'); meta.className = 'sb-meta'; meta.textContent = `${duration}s · ${cuts.length} cuts · 场景 ${data.sceneIndex ?? ''}`
  head.appendChild(title); head.appendChild(meta)
  const status = document.createElement('span'); status.className = 'sb-meta'; if (editing) head.appendChild(status)
  host.appendChild(head)
  const timeline = document.createElement('div'); timeline.className = 'sb-line'
  for (const c of cuts) { const s = document.createElement('span'); s.className = 'sb-seg'; s.style.left = `${(c.start / (duration || 1)) * 100}%`; s.style.width = `${((Number(c.seconds) || 0) / (duration || 1)) * 100}%`; s.textContent = `${c.index} · ${c.seconds || 0}s`; timeline.appendChild(s) }
  host.appendChild(timeline)
  const wrap = document.createElement('div'); wrap.className = 'sb-cuts'
  for (const c of cuts) {
    const card = document.createElement('div'); card.className = 'sb-cut'
    const pic = document.createElement('div'); pic.className = 'sb-pic'
    if (c.picture) { const img = document.createElement('img'); img.src = ctx.mediaUrl(c.picture); img.alt = `cut ${c.index}`; img.addEventListener('click', () => ctx.openImage && ctx.openImage(img.src, img.alt)); pic.appendChild(img) } else pic.textContent = '暂无分镜图'
    card.appendChild(pic)
    const body = document.createElement('div'); body.className = 'sb-body'
    const k = document.createElement('div'); k.className = 'sb-k'; k.textContent = `cut ${c.index} · ${c.size || ''} · ${c.camera || ''} · ${c.seconds || 0}s`; body.appendChild(k)
    if (editing) {
      for (const [key, ph] of [['frame','画面描述'],['shot','镜头描述'],['imagePrompt','分镜图提示词']]) {
        const ta = document.createElement('textarea'); ta.rows = key === 'frame' ? 3 : 2; ta.placeholder = ph; ta.value = String(c[key] || '')
        ta.addEventListener('change', () => { c[key] = ta.value; save() }); body.appendChild(ta)
      }
    } else { const p = document.createElement('div'); p.className = 'sb-k'; p.textContent = String(c.frame || ''); body.appendChild(p) }
    const actions = document.createElement('div'); actions.className = 'sb-actions'
    const gen = document.createElement('button'); gen.className = 'btn'; gen.type = 'button'; gen.textContent = '抽卡'
    gen.onclick = async () => {
      gen.disabled = true; gen.textContent = '抽卡中…'
      try {
        const prompt = String(c.imagePrompt || c.frame || c.shot || '').trim()
        if (!prompt) throw new Error('先填 imagePrompt / frame')
        const r = await ctx.generateCut(prompt, `cuts.${c.index}.picture`)
        c.picture = r.media; await save('已保存')
        const img = document.createElement('img'); img.src = ctx.mediaUrl(r.media); img.alt = `cut ${c.index}`; pic.innerHTML = ''; pic.appendChild(img)
      } catch (e) { if (status) status.textContent = '抽卡失败：' + (e.message || e) }
      finally { gen.disabled = false; gen.textContent = '抽卡' }
    }
    actions.appendChild(gen); body.appendChild(actions); card.appendChild(body); wrap.appendChild(card)
  }
  host.appendChild(wrap)
  if (editing) {
    const box = document.createElement('div'); box.className = 'sb-prompt'
    for (const [key, label] of [['h3Prompt','H3 视频提示词'],['blocking','开场走位'],['soundscape','环境声'],['music','音乐']]) {
      const l = document.createElement('div'); l.className = 'sb-k'; l.textContent = label
      const ta = document.createElement('textarea'); ta.rows = key === 'h3Prompt' ? 10 : 2; ta.value = String(data[key] || '')
      ta.addEventListener('change', () => { data = { ...data, [key]: ta.value }; save() })
      box.appendChild(l); box.appendChild(ta)
    }
    host.appendChild(box)
  }
}
