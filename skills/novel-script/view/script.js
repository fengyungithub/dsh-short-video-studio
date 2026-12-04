/**
 * 场次卡详情：剧本逐行编辑器（动作行 / 台词行）。
 *
 * 数据：node.params.values.flow（数组，元素 {type:'action',text} 或
 * {type:'line',speaker,text,tone}）。保存走字段级入口 ctx.saveFields({flow})，
 * 由插件负责 commit/锁/冲突检测，主题不直接碰 project.json。
 */
export default function mount(host, ctx) {
  const node = ctx.node || {}
  // script.json 的 flow 元素有两种形状：动作 {action} / 台词 {speaker,line,delivery}。
  // 编辑器内部统一成 {type,text,...}，保存时再按原形状写回（不要改坏 schema）。
  const fromRaw = (r) => (r && Object.prototype.hasOwnProperty.call(r, 'line')
    ? { type: 'line', speaker: r.speaker || '', text: r.line || '', tone: r.delivery || '', _raw: r }
    : { type: 'action', text: r?.action ?? r?.text ?? '', _raw: r })
  const toRaw = (r) => (r.type === 'line'
    ? { ...(r._raw || {}), speaker: r.speaker || '', line: r.text || '', delivery: r.tone || '' }
    : { ...(r._raw || {}), action: r.text || '' })
  const base = Array.isArray(node.params?.values?.flow) ? node.params.values.flow : []
  let rows = base.map(fromRaw)
  let dirty = false

  const head = document.createElement('div')
  head.className = 'sc-head'
  const title = document.createElement('span')
  title.className = 'sc-title'
  title.textContent = node.title || '场次'
  const status = document.createElement('span')
  status.className = 'sc-status'
  head.append(title, status)
  host.appendChild(head)

  const list = document.createElement('div')
  list.className = 'sc-lines'
  host.appendChild(list)

  const setStatus = (t) => { status.textContent = t || '' }
  const project = ctx.project || { nodes: [] }
  const sceneId = String(node.params?.meta?.sceneId || '')
  const staging = (project.nodes || []).find((n) => n.params?.view?.theme === 'novel-staging/stage'
    && String(n.params?.data?.scene?.sceneId || '') === sceneId)
  if (staging && ctx.openNode) {
    const jump = document.createElement('button')
    jump.className = 'btn small sc-jump'; jump.type = 'button'; jump.textContent = '定位站位'
    jump.onclick = () => ctx.openNode(staging.id)
    head.appendChild(jump)
  }
  const markDirty = () => { dirty = true; setStatus('未保存') }

  const lineText = (r) => {
    if (r?.type === 'line') return `${r.speaker || '?'}：${r.text || ''}`
    return r?.text || ''
  }

  const paint = () => {
    list.innerHTML = ''
    rows.forEach((r, i) => {
      const row = document.createElement('div')
      row.className = 'sc-row ' + (r.type === 'line' ? 'line' : 'act')
      if (r.type === 'line') {
        const sp = document.createElement('input')
        sp.className = 'sc-speaker'
        sp.value = r.speaker || ''
        sp.placeholder = '说话人'
        sp.oninput = () => { r.speaker = sp.value; markDirty() }
        const tx = document.createElement('textarea')
        tx.className = 'sc-text'
        tx.value = r.text || ''
        tx.rows = 2
        tx.oninput = () => { r.text = tx.value; markDirty() }
        const tone = document.createElement('input')
        tone.className = 'sc-tone'
        tone.value = r.tone || ''
        tone.placeholder = '语气'
        tone.oninput = () => { r.tone = tone.value; markDirty() }
        row.append(sp, tx, tone)
      } else {
        const tx = document.createElement('textarea')
        tx.className = 'sc-text act'
        tx.value = r.text || ''
        tx.rows = 2
        tx.oninput = () => { r.text = tx.value; markDirty() }
        row.appendChild(tx)
      }
      const del = document.createElement('button')
      del.className = 'btn small sc-del'
      del.type = 'button'
      del.textContent = '✕'
      del.title = '删除这一拍'
      del.onclick = () => { rows.splice(i, 1); markDirty(); paint() }
      row.appendChild(del)
      list.appendChild(row)
    })
    if (!rows.length) {
      const empty = document.createElement('div')
      empty.className = 'sc-empty'
      empty.textContent = '还没有内容，下面加一拍。'
      list.appendChild(empty)
    }
    const bar = document.createElement('div')
    bar.className = 'sc-actions'
    const addAct = document.createElement('button')
    addAct.className = 'btn small'; addAct.type = 'button'; addAct.textContent = '+ 动作'
    addAct.onclick = () => { rows.push({ type: 'action', text: '' }); markDirty(); paint() }
    const addLine = document.createElement('button')
    addLine.className = 'btn small'; addLine.type = 'button'; addLine.textContent = '+ 台词'
    addLine.onclick = () => { rows.push({ type: 'line', speaker: '', text: '', tone: '' }); markDirty(); paint() }
    const save = document.createElement('button')
    save.className = 'btn btn-accent small'; save.type = 'button'; save.textContent = '保存'
    save.disabled = !dirty
    save.onclick = async () => {
      save.disabled = true
      setStatus('保存中…')
      try {
        await ctx.saveFields({ flow: rows.map(toRaw) })
        dirty = false
        setStatus('已保存')
        if (ctx.reload) await ctx.reload()
      } catch (e) {
        save.disabled = false
        setStatus('保存失败：' + (e.message || String(e)))
      }
    }
    bar.append(addAct, addLine, save)
    host.appendChild(bar)
  }

  paint()
  const actions = rows.filter((r) => r.type !== 'line').length
  const lines = rows.filter((r) => r.type === 'line' && (r.text || '').trim()).length
  const long = rows.filter((r) => r.type === 'line' && String(r.text || '').length > 35).length
  setStatus(`${rows.length} 拍 · 动作 ${actions} · 台词 ${lines}${long ? ` · ⚠ ${long} 句超 35 字` : ''}`)
}
