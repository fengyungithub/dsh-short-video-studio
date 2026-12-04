export default function mount(host, ctx) {
  const body = host
  const node = ctx.node
  const data = ctx.data || node?.params?.data || {}
  const editing = Boolean(ctx.editing)
  const items = Array.isArray(data.items) ? data.items : []
  let places = Array.isArray(data.places) ? data.places : []
  const initialPlaces = JSON.parse(JSON.stringify(places))
  let selected = null       // 当前选中的人名

  const head = document.createElement('div')
  head.className = 'stage-head'
  head.textContent = [
    data.scene?.ep != null ? `EP${String(data.scene.ep).padStart(2, '0')}` : '',
    data.scene?.scene != null ? `-S${data.scene.scene}` : '',
    data.scene?.lighting || '',
  ].filter(Boolean).join(' ')
  if (head.textContent) body.appendChild(head)

  // ── 平面图 ──────────────────────────────────────────────
  const planeWrap = document.createElement('div')
  planeWrap.className = 'stage-plane-wrap'
  const plane = document.createElement('div')
  plane.className = 'stage-plane'
  planeWrap.appendChild(plane)
  body.appendChild(planeWrap)

  // 图例 + 地点物品（来自场景卡，只读）
  const legend = document.createElement('div')
  legend.className = 'stage-legend'
  legend.innerHTML = '<span><i class="main"></i>主角</span><span><i class="side"></i>配角</span><span><i class="item"></i>可站物</span><span>拖动人：改站位</span>'
  body.appendChild(legend)
  if (items.length) {
    const itemBar = document.createElement('div')
    itemBar.className = 'stage-items'
    const lab = document.createElement('span')
    lab.className = 'stage-items-label'
    lab.textContent = '地点物品（来自场景卡）'
    itemBar.appendChild(lab)
    for (const it of items) {
      const chip = document.createElement('span')
      chip.className = 'stage-item-chip' + (it.on === false ? ' off' : '')
      chip.textContent = it.name
      chip.title = it.alt || ''
      itemBar.appendChild(chip)
    }
    body.appendChild(itemBar)
  }

  const paint = () => {
    plane.innerHTML = ''
    for (const it of items) {
      const r = document.createElement('div')
      r.className = 'stage-item' + (it.on === false ? ' off' : '')
      const [x1, y1, x2, y2] = it.plan || [0, 0, 0, 0]
      r.style.left = `${x1 * 100}%`
      r.style.top = `${y1 * 100}%`
      r.style.width = `${Math.max(0.02, x2 - x1) * 100}%`
      r.style.height = `${Math.max(0.02, y2 - y1) * 100}%`
      const lb = document.createElement('span')
      lb.className = 'stage-item-name'
      lb.textContent = it.name
      r.appendChild(lb)
      plane.appendChild(r)
    }
    for (const p of places) {
      if (p.present === false) continue
      const tok = document.createElement('div')
      tok.className = 'stage-token'
        + (p.posture === 'sit' ? ' sit' : '')
        + (selected === p.name ? ' sel' : '')
      const at = placePoint(p, items)
      tok.style.left = `${at.left}%`
      tok.style.top = `${at.top}%`
      tok.dataset.name = p.name
      tok.title = `${p.name} · ${p.posture === 'sit' ? '坐' : '站'} · ${FACING_ZH[p.facing] || '?'}`
      tok.textContent = `${p.name} ${facingArrow(p.facing)}`
      plane.appendChild(tok)
    }
  }
  paint()

  // ── 选中后的控制条（坐站 / 朝向 / 移出）────────────────
  const ctl = document.createElement('div')
  ctl.className = 'stage-ctl'
  if (editing) body.appendChild(ctl)

  let saveStatus = null
  let paintTable = () => {}
  const commitPlaces = async (nextPlaces, note) => {
    places = nextPlaces
    paint()
    paintCtl()
    paintTray()
    if (ta) ta.value = places.map(stageLine).join('\n')
    if (typeof paintTable === 'function') paintTable()
    if (saveStatus) saveStatus.textContent = note || '已保存'
    await ctx.patchData({ ...data, places: nextPlaces })
  }
  const patch = async (updater) => {
    const nextPlaces = places.map((p) => (updater(p) || p))
    try { await commitPlaces(nextPlaces) }
    catch (err) { console.error('[canvas] 保存站位失败', err); if (saveStatus) saveStatus.textContent = '保存失败' }
  }

  const paintCtl = () => {
    ctl.innerHTML = ''
    const cur = places.find((p) => p.name === selected)
    if (!cur) {
      const hint = document.createElement('span')
      hint.className = 'stage-hint'
      hint.textContent = '点一下平面上的人，调整坐站和朝向；拖动调整位置'
      ctl.appendChild(hint)
      return
    }
    const nameEl = document.createElement('b')
    nameEl.className = 'stage-ctl-name'
    nameEl.textContent = cur.name
    ctl.appendChild(nameEl)

    // 坐 / 站
    const seg = document.createElement('span')
    seg.className = 'stage-seg'
    for (const [v, label] of [['sit', '坐着'], ['stand', '站着']]) {
      const b = document.createElement('button')
      b.textContent = label
      b.className = cur.posture === v ? 'on' : ''
      b.addEventListener('click', () => patch((p) => (p.name === selected ? { ...p, posture: v } : p)))
      seg.appendChild(b)
    }
    ctl.appendChild(seg)

    // 朝向 8 向
    const fx = document.createElement('span')
    fx.className = 'stage-facings'
    for (const [v, label] of Object.entries(FACING_ZH)) {
      const b = document.createElement('button')
      b.textContent = label
      b.title = label
      b.className = cur.facing === v ? 'on' : ''
      b.addEventListener('click', () => patch((p) => (p.name === selected ? { ...p, facing: v } : p)))
      fx.appendChild(b)
    }
    ctl.appendChild(fx)

    // 移出 / 移入
    const out = document.createElement('button')
    out.className = 'stage-out'
    out.textContent = cur.present === false ? '移入：开场在场' : '移出：开场不在'
    out.addEventListener('click', () => {
      patch((p) => (p.name === selected ? { ...p, present: cur.present === false } : p))
      selected = null
    })
    ctl.appendChild(out)
  }
  paintCtl()

  // ── 场外托盘（不在场的人）：chip 拖进平面 = 移入；场内 token 拖到托盘 = 移出
  const tray = document.createElement('div')
  tray.className = 'stage-tray'
  if (editing) body.appendChild(tray)
  const paintTray = () => {
    tray.innerHTML = ''
    const lab = document.createElement('span')
    lab.className = 'stage-tray-label'
    lab.textContent = '开场不在场——拖进平面移入；把场内的人拖到这里移出'
    tray.appendChild(lab)
    const absent = places.filter((x) => x.present === false)
    for (const p of absent) {
      const chip = document.createElement('button')
      chip.className = 'stage-chip'
      chip.type = 'button'
      chip.textContent = p.name
      chip.dataset.name = p.name
      chip.title = '拖进平面，或点一下移回场里'
      chip.addEventListener('pointerdown', (ev) => startDrag(ev, chip, true))
      tray.appendChild(chip)
    }
    if (!absent.length) {
      const none = document.createElement('span')
      none.className = 'stage-tray-empty'
      none.textContent = '都在场'
      tray.appendChild(none)
    }
  }

  // ── 保存 / 还原 / 缩放（与报告的 update/drawScene 对应）───
  const tools = document.createElement('div')
  tools.className = 'stage-tools'
  saveStatus = document.createElement('span')
  saveStatus.className = 'stage-save-status'
  saveStatus.textContent = '改动自动保存'
  tools.appendChild(saveStatus)
  if (editing) {
    const reset = document.createElement('button')
    reset.className = 'btn small'
    reset.type = 'button'
    reset.textContent = '复位'
    reset.title = '恢复到本卡初始站位'
    reset.onclick = async () => {
      try { await commitPlaces(JSON.parse(JSON.stringify(initialPlaces)), '已复位') }
      catch (err) { console.error('[canvas] 复位失败', err) }
    }
    tools.appendChild(reset)
    body.appendChild(tools)
  }

  // ── 拖动 + 点选（参考 staging-report：token 拖位置，chip 拖入场，token 拖到托盘移出）
  let drag = null
  const inTray = (x, y) => {
    const r = tray.getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  }
  const inPlane = (x, y) => {
    const r = plane.getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  }
  const hitItem = (x, y) => {
    const r = plane.getBoundingClientRect()
    const px = Math.min(1, Math.max(0, (x - r.left) / r.width))
    const py = Math.min(1, Math.max(0, (y - r.top) / r.height))
    return items.filter((it) => it.on !== false && it.plan).find((it) => {
      const [x1, y1, x2, y2] = it.plan
      return px >= x1 && px <= x2 && py >= y1 && py <= y2
    }) || items.filter((it) => it.plan).sort((a, b) => {
      const area = (p2) => (p2.plan[2] - p2.plan[0]) * (p2.plan[3] - p2.plan[1])
      return area(a) - area(b)
    })[0] || null
  }
  const placeOnItem = (p, hit, x, y) => {
    if (!hit) return { ...p, present: true, item: null, side: null, along: null }
    const r = plane.getBoundingClientRect()
    const px = Math.min(1, Math.max(0, (x - r.left) / r.width))
    const py = Math.min(1, Math.max(0, (y - r.top) / r.height))
    const [x1, y1, x2, y2] = hit.plan
    const w = x2 - x1, h = y2 - y1
    const along = w >= h ? (px - x1) / w : (py - y1) / h
    return { ...p, present: true, item: hit.name, side: 'on', along: Math.min(1, Math.max(0, along)) }
  }
  const startDrag = (ev, el, fromTray) => {
    ev.preventDefault()
    const name = el.dataset.name
    selected = name
    let node = el
    if (fromTray) {
      node = document.createElement('div')
      node.className = 'stage-token stage-token-float'
      node.textContent = name
      node.dataset.name = name
      document.body.appendChild(node)
      node.style.position = 'fixed'
      node.style.left = ev.clientX + 'px'
      node.style.top = ev.clientY + 'px'
    } else {
      // paint() 会重建 token；必须拿重建后的节点，否则 dragEl 指向已脱离 DOM 的旧节点
      paint()
      paintCtl()
      node = plane.querySelector('.stage-token[data-name="' + (window.CSS && CSS.escape ? CSS.escape(name) : name) + '"]')
      if (!node) return
      node.dataset.moved = ''
      node.setPointerCapture?.(ev.pointerId)
    }
    drag = { el: node, name, fromTray, moved: false, startX: ev.clientX, startY: ev.clientY, lastX: ev.clientX, lastY: ev.clientY }
    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
  }
  const onMove = (ev) => {
    if (!drag) return
    drag.lastX = ev.clientX; drag.lastY = ev.clientY
    if (!drag.moved && Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) < 4) return
    drag.moved = true
    if (drag.fromTray) {
      drag.el.style.left = ev.clientX + 'px'
      drag.el.style.top = ev.clientY + 'px'
    } else {
      const r = plane.getBoundingClientRect()
      const x = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width))
      const y = Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height))
      drag.el.style.left = `${x * 100}%`
      drag.el.style.top = `${y * 100}%`
      drag.el.dataset.moved = '1'
    }
    tray.classList.toggle('over', inTray(ev.clientX, ev.clientY))
  }
  const onUp = async (ev) => {
    if (!drag) return
    document.removeEventListener('pointermove', onMove)
    document.removeEventListener('pointerup', onUp)
    tray.classList.remove('over')
    const d = drag
    drag = null
    if (d.fromTray) {
      d.el.remove()
      if (!d.moved) { await patch((p) => (p.name === d.name ? { ...p, present: true } : p)); return }
      if (inPlane(ev.clientX, ev.clientY)) {
        const hit = hitItem(ev.clientX, ev.clientY)
        await patch((p) => (p.name === d.name ? placeOnItem(p, hit, ev.clientX, ev.clientY) : p))
      } else { paint() }
      return
    }
    if (!d.moved) { paint(); paintCtl(); return }
    if (inTray(ev.clientX, ev.clientY)) {
      await patch((p) => (p.name === d.name ? { ...p, present: false, item: null, side: null, along: null } : p))
      selected = null
      return
    }
    if (inPlane(ev.clientX, ev.clientY)) {
      const hit = hitItem(ev.clientX, ev.clientY)
      await patch((p) => (p.name === d.name ? placeOnItem(p, hit, ev.clientX, ev.clientY) : p))
      return
    }
    paint(); paintCtl()
  }
  plane.addEventListener('pointerdown', (ev) => {
    const tok = ev.target.closest('.stage-token')
    if (tok) { startDrag(ev, tok, false); return }
    selected = null; paint(); paintCtl()
  })
  paintTray()

  // ── 站位文本（可改，与图形双向同步）────────────────────
  const ta = document.createElement('textarea')
  ta.className = 'stage-text'
  ta.rows = Math.max(2, places.length + 1)
  ta.value = places.map(stageLine).join('\n')
  ta.addEventListener('change', async () => {
    try {
      const next = parseStageLines(ta.value, places)
      places = next
      paint()
      paintCtl()
      paintTray()
      await ctx.patchData({ ...data, places: next })
    } catch (err) { console.error('[canvas] 保存站位失败', err) }
  })
  if (editing) body.appendChild(ta)
  else {
    const ro = document.createElement('div')
    ro.className = 'stage-readonly'
    ro.textContent = places.map(stageLine).join('\n')
    body.appendChild(ro)
  }
  // ── 群演（人数 / 位置）──────────────────────────────────
  if (editing) {
    const extras = document.createElement('div')
    extras.className = 'stage-extras'
    const lab = document.createElement('span'); lab.className = 'stage-tray-label'; lab.textContent = '群演'
    const num = document.createElement('input')
    num.type = 'number'; num.min = '0'; num.className = 'stage-extras-num'
    num.value = String(Number(data.extras) || 0)
    const where = document.createElement('input')
    where.type = 'text'; where.className = 'stage-extras-where'
    where.placeholder = '群演在哪（如：岸边远处）'
    where.value = data.extrasWhere || ''
    const save = async () => {
      try { await ctx.patchData({ ...data, extras: Number(num.value) || 0, extrasWhere: where.value.trim() || null }) }
      catch (err) { console.error('[canvas] 保存群演失败', err) }
    }
    num.onchange = save; where.onchange = save
    extras.append(lab, num, where)
    body.appendChild(extras)
  } else if (Number(data.extras) > 0) {
    const p = document.createElement('p')
    p.className = 'stage-why'
    p.textContent = `群演 ${Number(data.extras)} 人${data.extrasWhere ? `：${data.extrasWhere}` : ''}`
    body.appendChild(p)
  }

  // ── 明细表（原型里的「谁在哪」表）──────────────────────
  const tableWrap = document.createElement('div')
  tableWrap.className = 'stage-table-wrap'
  paintTable = () => {
    tableWrap.innerHTML = ''
    const table = document.createElement('table')
    table.className = 'stage-table'
    const thead = document.createElement('thead')
    const hr = document.createElement('tr')
    for (const t of ['人', '位置', '坐站', '朝向', '状态']) {
      const th = document.createElement('th'); th.textContent = t; hr.appendChild(th)
    }
    thead.appendChild(hr); table.appendChild(thead)
    const tbody = document.createElement('tbody')
    for (const p of places) {
      const tr = document.createElement('tr')
      const cells = [p.name, p.item || '—', p.posture === 'sit' ? '坐' : '站', FACING_ZH[p.facing] || '—', p.present === false ? '不在场' : '在场']
      for (const c of cells) { const td = document.createElement('td'); td.textContent = c; tr.appendChild(td) }
      tbody.appendChild(tr)
    }
    table.appendChild(tbody); tableWrap.appendChild(table)
  }
  paintTable()
  body.appendChild(tableWrap)

  if (data.why) {
    const why = document.createElement('p')
    why.className = 'stage-why'
    why.textContent = `为什么这么排：${data.why}`
    body.appendChild(why)
  }
}

/** 八向方位的中文名（与 novel-staging 的 facingNames 一致）。 */
const FACING_ZH = {
  north: '正北', northeast: '东北', east: '正东', southeast: '东南',
  south: '正南', southwest: '西南', west: '正西', northwest: '西北',
}

/** 站位文本的一行：图形改完 → 文本同步（人也可以直接改文本，见 parseStageLines）。 */
function stageLine(p) {
  const face = FACING_ZH[p.facing] || p.facing || '正前方'
  if (p.present === false) return `${p.name}：开场不在场`
  const where = p.item ? `${p.posture === 'sit' ? '坐在' : '站在'}${p.item}` : (p.posture === 'sit' ? '坐着' : '站着')
  const side = p.side === 'left' ? '左侧' : p.side === 'right' ? '右侧' : '中间'
  return `${p.name}：${where}${side}，面朝${face}`
}

/** 把站位文本解析回 places（只改识别到的字段，顺序沿用原 places；宁可少改不乱改）。 */
function parseStageLines(text, places) {
  const byName = new Map(places.map((p) => [p.name, { ...p }]))
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const m = line.match(/^(.+?)[：:]/)
    if (!m) continue
    const name = m[1].trim()
    const cur = byName.get(name)
    if (!cur) continue
    if (/不在场|不在/.test(line)) { cur.present = false; continue }
    cur.present = true
    cur.posture = /坐/.test(line) ? 'sit' : 'stand'
    const hit = places.find((p) => p.item && line.includes(p.item))
    if (hit) cur.item = hit.item
    if (/左侧/.test(line)) cur.side = 'left'
    else if (/右侧/.test(line)) cur.side = 'right'
    else if (/中间|中心/.test(line)) cur.side = 'on'
    for (const [key, zh] of Object.entries(FACING_ZH)) {
      if (line.includes(zh)) { cur.facing = key; break }
    }
  }
  return places.map((p) => byName.get(p.name) || p)
}

/** 朝向 → 箭头（平面上直观看出人物面朝哪）。 */
function facingArrow(f) {
  return { north: '↑', northeast: '↗', east: '→', southeast: '↘', south: '↓', southwest: '↙', west: '←', northwest: '↖' }[f] || ''
}

/** 一位 → 平面坐标（他站在哪件东西上、沿长边第几成）。 */
function placePoint(p, items) {
  const it = items.find((x) => x.name === p.item)
  if (!it) return { left: 50, top: 88 }   // 找不到物件就放在底部（与报告的兜底一致）
  const [x1, y1, x2, y2] = it.plan || [0, 0, 0, 0]
  const along = Number.isFinite(p.along) ? p.along : 0.5
  const w = x2 - x1
  const h = y2 - y1
  if (w >= h) return { left: (x1 + w * along) * 100, top: ((y1 + y2) / 2) * 100 }
  return { left: ((x1 + x2) / 2) * 100, top: (y1 + h * along) * 100 }
}

