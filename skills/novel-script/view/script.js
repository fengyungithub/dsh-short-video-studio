/**
 * 场次卡详情：预览态 / 编辑态（与其他节点一致）。
 *
 * 预览：只读节拍流 + 本场 chips + 确定性校验摘要；
 * 编辑：逐行动作/台词输入、加拍/删拍；保存/取消在统一的 form-mode-actions（插件移到 footer）。
 * 数据：node.params.values.flow，保存走 ctx.saveFields({flow})。
 */
export default function mount(host, ctx) {
  const node = ctx.node || {}
  const fromRaw = (r) => (r && Object.prototype.hasOwnProperty.call(r, 'line')
    ? { type: 'line', speaker: r.speaker || '', text: r.line || '', tone: r.delivery || '', _raw: r }
    : { type: 'action', text: r?.action ?? r?.text ?? '', _raw: r })
  const toRaw = (r) => (r.type === 'line'
    ? { ...(r._raw || {}), speaker: r.speaker || '', line: r.text || '', delivery: r.tone || '' }
    : { ...(r._raw || {}), action: r.text || '' })
  const base = Array.isArray(node.params?.values?.flow) ? node.params.values.flow : []
  let rows = base.map(fromRaw)
  let dirty = false
  let editing = false

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

  const head = document.createElement('div')
  head.className = 'sc-head'
  const title = document.createElement('span')
  title.className = 'sc-title'
  title.textContent = node.title || '场次'
  const status = document.createElement('span')
  status.className = 'sc-status'
  const modeBar = document.createElement('div')
  modeBar.className = 'form-mode-actions sc-mode'
  head.append(title, status, modeBar)
  host.appendChild(head)

  const sceneChars = Array.isArray(node.params?.values?.characters) ? node.params.values.characters.map(String) : []
  const sceneProps = Array.isArray(node.params?.values?.props) ? node.params.values.props.map(String) : []
  const lighting = String(node.params?.values?.lighting || '')
  const castNames = new Map((ctx.project?.nodes || [])
    .filter((n) => n.params?.view?.kind === 'character' && n.params?.meta?.castId)
    .map((n) => [String(n.params.meta.castId), String(n.params?.meta?.character || n.title || '').replace(/\s*角色设定$/, '')]))
  const nameOf = (id) => castNames.get(String(id)) || ''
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

  const chips = document.createElement('div')
  chips.className = 'sc-chips'
  host.appendChild(chips)
  const list = document.createElement('div')
  list.className = 'sc-lines'
  host.appendChild(list)
  const check = document.createElement('div')
  check.className = 'sc-check'
  host.appendChild(check)

  const setStatus = (t) => { status.textContent = t || '' }
  const markDirty = () => { dirty = true; setStatus('未保存'); paint() }

  function paintMode() {
    modeBar.innerHTML = ''
    if (!editing) {
      const edit = document.createElement('button')
      edit.className = 'btn btn-accent'; edit.type = 'button'; edit.textContent = '编辑'
      edit.onclick = () => { editing = true; paintMode(); paint() }
      modeBar.appendChild(edit)
    } else {
      const save = document.createElement('button')
      save.className = 'btn btn-accent'; save.type = 'button'; save.textContent = '保存'
      save.onclick = saveFlow
      const cancel = document.createElement('button')
      cancel.className = 'btn'; cancel.type = 'button'; cancel.textContent = '取消'
      cancel.onclick = cancelEdit
      modeBar.append(save, cancel)
    }
  }

  async function saveFlow() {
    const saveBtn = modeBar.querySelector('.btn-accent')
    if (saveBtn) saveBtn.disabled = true
    setStatus('保存中…')
    try {
      await ctx.saveFields({ flow: rows.map(toRaw) })
      dirty = false
      editing = false
      setStatus('已保存')
      paintMode(); paint()
      if (ctx.reload) await ctx.reload()
    } catch (e) {
      if (saveBtn) saveBtn.disabled = false
      setStatus('保存失败：' + (e.message || String(e)))
    }
  }

  function cancelEdit() {
    rows = base.map(fromRaw)
    dirty = false
    editing = false
    setStatus('已保存')
    paintMode(); paint()
  }

  function paintPreview() {
    list.innerHTML = ''
    rows.forEach((r, i) => {
      const row = document.createElement('div')
      row.className = 'sc-prev-row ' + (r.type === 'line' ? 'line' : 'act')
      const sig = document.createElement('span')
      sig.className = 'sc-prev-sig'; sig.textContent = String(i + 1).padStart(2, '0')
      const bodyEl = document.createElement('div')
      bodyEl.className = 'sc-prev-body'
      if (r.type === 'line') {
        const who = document.createElement('span')
        who.className = 'sc-prev-who'
        who.textContent = `${r.speaker || '?'}${nameOf(r.speaker) ? ' ' + nameOf(r.speaker) : ''}`
        const txt = document.createElement('span')
        txt.className = 'sc-prev-text'; txt.textContent = r.text || ''
        const tone = document.createElement('span')
        tone.className = 'sc-prev-tone'; tone.textContent = r.tone || ''
        bodyEl.append(who, txt, tone)
      } else {
        const txt = document.createElement('span')
        txt.className = 'sc-prev-text act'; txt.textContent = r.text || ''
        bodyEl.appendChild(txt)
      }
      row.append(sig, bodyEl)
      list.appendChild(row)
    })
    if (!rows.length) {
      const empty = document.createElement('div'); empty.className = 'sc-empty'; empty.textContent = '还没有内容。'
      list.appendChild(empty)
    }
  }

  function paintEdit() {
    list.innerHTML = ''
    rows.forEach((r, i) => {
      const row = document.createElement('div')
      row.className = 'sc-row ' + (r.type === 'line' ? 'line' : 'act')
      if (r.type === 'line') {
        const sp = document.createElement('select')
        sp.className = 'sc-speaker'
        for (const id of [...new Set([...sceneChars, 'VO', r.speaker || ''].filter(Boolean))]) {
          const o = document.createElement('option'); o.value = id
          o.textContent = id === 'VO' ? 'VO 画外音' : `${id}${nameOf(id) ? ' ' + nameOf(id) : ''}`
          if (String(r.speaker || '') === id) o.selected = true
          sp.appendChild(o)
        }
        sp.onchange = () => { r.speaker = sp.value; markDirty() }
        const tx = document.createElement('textarea')
        tx.className = 'sc-text'; tx.value = r.text || ''; tx.rows = 2
        tx.oninput = () => { r.text = tx.value; markDirty() }
        const tone = document.createElement('input')
        tone.className = 'sc-tone'; tone.value = r.tone || ''; tone.placeholder = '语气'
        tone.oninput = () => { r.tone = tone.value; markDirty() }
        row.append(sp, tx, tone)
      } else {
        const tx = document.createElement('textarea')
        tx.className = 'sc-text act'; tx.value = r.text || ''; tx.rows = 2
        tx.oninput = () => { r.text = tx.value; markDirty() }
        row.appendChild(tx)
      }
      const del = document.createElement('button')
      del.className = 'btn small sc-del'; del.type = 'button'; del.textContent = '✕'; del.title = '删除这一拍'
      del.onclick = () => { rows.splice(i, 1); markDirty() }
      row.appendChild(del)
      list.appendChild(row)
    })
    if (!rows.length) {
      const empty = document.createElement('div'); empty.className = 'sc-empty'; empty.textContent = '还没有内容，下面加一拍。'
      list.appendChild(empty)
    }
    const bar = document.createElement('div')
    bar.className = 'sc-actions'
    const addAct = document.createElement('button')
    addAct.className = 'btn small'; addAct.type = 'button'; addAct.textContent = '+ 动作'
    addAct.onclick = () => { rows.push({ type: 'action', text: '' }); markDirty() }
    const addLine = document.createElement('button')
    addLine.className = 'btn small'; addLine.type = 'button'; addLine.textContent = '+ 台词'
    addLine.onclick = () => { rows.push({ type: 'line', speaker: sceneChars[0] || '', text: '', tone: '' }); markDirty() }
    bar.append(addAct, addLine)
    list.appendChild(bar)
  }

  function paintMeta() {
    const actionN = rows.filter((r) => r.type !== 'line').length
    const lineRows = rows.filter((r) => r.type === 'line')
    const charsN = lineRows.reduce((n, r) => n + String(r.text || '').replace(/\s/g, '').length, 0)
    const parts = []
    if (lighting) parts.push(`<span class="sc-chip on">${esc(lighting)}</span>`)
    for (const id of sceneChars) parts.push(`<span class="sc-chip">${esc(id)}${nameOf(id) ? ' ' + esc(nameOf(id)) : ''}</span>`)
    for (const id of sceneProps) parts.push(`<span class="sc-chip">${esc(id)}</span>`)
    parts.push(`<span class="sc-chip">${rows.length} 拍</span>`)
    parts.push(`<span class="sc-chip">台词 ${charsN} 字</span>`)
    chips.innerHTML = parts.join('')

    const illegal = lineRows.filter((r) => String(r.speaker || '') !== 'VO' && !sceneChars.includes(String(r.speaker || '')))
    const long = lineRows.filter((r) => String(r.text || '').replace(/\s/g, '').length > 35)
    const ok = !illegal.length && !long.length && actionN > 0
    check.className = 'sc-check ' + (ok ? 'ok' : 'warn')
    check.innerHTML = `<b>SCRIPT-CHECK</b> 说话人合法 ${illegal.length ? '✗' : '✓'} · 单句 ≤35 字 ${long.length ? `✗ ${long.length} 句` : '✓'} · 每场至少一个动作节拍 ${actionN ? '✓' : '✗'}`
  }

  function paint() {
    if (editing) paintEdit(); else paintPreview()
    paintMeta()
    if (dirty) setStatus('未保存'); else if (!status.textContent.includes('失败')) setStatus('已保存')
  }

  paintMode()
  paint()
  if (typeof ctx.syncActions === 'function') ctx.syncActions()
}
