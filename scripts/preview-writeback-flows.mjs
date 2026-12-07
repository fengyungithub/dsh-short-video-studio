/**
 * scripts/preview-writeback-flows.mjs — 真浏览器走查：字段冲突只强制选中字段 + 生成按钮写回
 *
 * 覆盖两条本轮改动：
 *   ① T2：批量编辑保存遇到 409 → 选「用画布值覆盖」只强制**这一个字段**，其余字段照常非强制保存；
 *   ② T10b：卡片「抽卡」按钮 POST /generate → 成功后在卡片上看到图（列表刷新）。
 *
 * 用 stub 服务模拟后端（不碰真 ComfyUI）。缺 puppeteer-core / Chrome 时显式 SKIP。
 *
 * 用法：node scripts/preview-writeback-flows.mjs
 */
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, normalize } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const STUDIO = join(ROOT, 'studio')
const ROUTE_ROOT = '/dsh-short-video-studio'
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHElEQVR42mP8z8BQz0AEYBxVSF+FjIOsAAMDAwMAHhkC/e3pOFEAAAAASUVORK5CYII=', 'base64')

let pass = 0
let fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}

let generated = false
const calls = []
const card = () => ({
  id: 'n-form', kind: 'entity', title: 'S01 场景卡', group: '③ 场景卡', status: 'ready', order: 1,
  params: {
    key: 'art:scenes[0]',
    fields: [
      { key: 'h3Prompt', label: '设计意图', type: 'text', editable: true },
      { key: 'blocking', label: '空景提示词', type: 'text', editable: true },
      { key: 'image', label: '场景图', type: 'media', editable: false },
    ],
    values: { h3Prompt: '原始 A', blocking: '原始 B', image: generated ? 'media.png' : '' },
    base: { h3Prompt: { hash: 'sha256:b1', rev: 0 }, blocking: { hash: 'sha256:b2', rev: 0 } },
    generate: { label: '生成场景图', promptField: 'h3Prompt', targetField: 'image', tier: 'fast' },
    card: { type: 'mediaCover', field: 'image' },
    meta: { assetKind: 'scene' },
  },
})
const PROJECT = () => ({ settings: {}, nodes: [card()] })
const jsonRes = (res, status, obj) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj))

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const p = url.pathname
  if (p.startsWith(`${ROUTE_ROOT}/media`)) { res.writeHead(200, { 'content-type': 'image/png' }).end(PNG); return }
  if (!p.startsWith(ROUTE_ROOT)) { res.writeHead(404).end('not found'); return }
  const rel = p.slice(ROUTE_ROOT.length).replace(/^\/+/, '')
  if (rel === 'api/canvas') { jsonRes(res, 200, PROJECT()); return }
  if (rel === 'api/canvas/state') { jsonRes(res, 200, { ok: true, settings: {}, gates: null }); return }
  if (rel === 'api/assets') { jsonRes(res, 200, { ok: true, assets: [] }); return }
  if (req.method === 'POST' && /^api\/canvas\/node\/[^/]+\/fields$/.test(rel)) {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(raw || '{}') } catch { body = {} }
      calls.push(body)
      const changes = body.changes || {}
      // 第一次非强制保存 → 制造 h3Prompt 冲突
      if (!body.force && Object.prototype.hasOwnProperty.call(changes, 'h3Prompt') && !calls.some((c) => c.force)) {
        jsonRes(res, 409, { ok: false, code: 'conflict', conflict: { field: 'h3Prompt', base: 'sha256:b1', canvas: changes.h3Prompt, json: 'JSON 侧也被改过' } })
        return
      }
      const node = card()
      node.params.values = { ...node.params.values, ...changes }
      jsonRes(res, 200, { ok: true, changed: true, node })
    })
    return
  }
  if (req.method === 'POST' && /^api\/canvas\/node\/[^/]+\/generate$/.test(rel)) {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      calls.push({ generate: true, body: raw })
      generated = true
      jsonRes(res, 200, { ok: true, node: card(), result: { ok: true, tier: 'fast' } })
    })
    return
  }
  const file = rel === '' ? 'index.html' : normalize(rel)
  const full = join(STUDIO, file)
  if (!full.startsWith(STUDIO) || !existsSync(full)) { res.writeHead(404).end('not found'); return }
  let body = readFileSync(full)
  if (file === 'index.html') body = Buffer.from(body.toString('utf8').replace('__DSH_SVS_TOKEN_VALUE__', 'preview-token'), 'utf8')
  res.writeHead(200, { 'content-type': MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' }).end(body)
})

await new Promise((r) => server.listen(0, '127.0.0.1', r))
const PORT = server.address().port
const PAGE = `http://127.0.0.1:${PORT}${ROUTE_ROOT}/?sessionId=s-preview&workspaceId=w-preview`

let puppeteer = null
try { puppeteer = (await import('puppeteer-core')).default } catch { puppeteer = null }
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
]
const exe = CHROME_CANDIDATES.find((p) => existsSync(p))
if (!puppeteer || !exe) {
  console.error(!puppeteer ? 'SKIP：未解析到 puppeteer-core' : 'SKIP：未找到 Chrome')
  server.close()
  process.exit(0)
}

const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const page = await browser.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))

async function openDetail(id) {
  await page.evaluate(() => { const x = document.querySelector('.detail-dialog .dialog-x'); if (x) x.click() })
  await page.waitForSelector(`.node-thumb[data-node-id="${id}"]`, { timeout: 8000 })
  await page.click(`.node-thumb[data-node-id="${id}"]`)
  await page.waitForSelector('.detail-dialog .node', { timeout: 8000 })
}
const clickText = (sel, text) => page.evaluate((s, t) => {
  const b = [...document.querySelectorAll(s)].find((x) => (x.textContent || '').trim() === t)
  if (!b) throw new Error('button not found: ' + t)
  b.click()
}, sel, text)
const typeIn = (key, value) => page.evaluate((k, v) => {
  const row = document.querySelector(`[data-field-key="${k}"]`)
  const el = row && row.querySelector('textarea, input')
  if (!el) throw new Error('field editor not found: ' + k)
  el.value = v
  el.dispatchEvent(new Event('input', { bubbles: true }))
}, key, value)

try {
  console.log('# 1 批量编辑：冲突只强制选中字段')
  await page.goto(PAGE, { waitUntil: 'networkidle2' })
  await openDetail('n-form')
  await clickText('.form-mode-actions button', '编辑')
  await page.waitForSelector('[data-field-key="h3Prompt"] textarea, [data-field-key="h3Prompt"] input', { timeout: 8000 })
  await typeIn('h3Prompt', '画布改 A')
  await typeIn('blocking', '画布改 B')
  await clickText('.form-mode-actions button', '保存')
  await page.waitForSelector('.conflict-intro', { timeout: 8000 })
  ok('出现字段冲突对话框', true)
  await clickText('.dialog-host button, .svs-modal button', '用画布值覆盖')
  await page.waitForFunction(() => true)
  await new Promise((r) => setTimeout(r, 500))

  const forceCalls = calls.filter((c) => c.force)
  ok('强制保存只发生一次', forceCalls.length === 1, JSON.stringify(forceCalls))
  ok('强制的只有冲突字段 h3Prompt', forceCalls[0] && Object.keys(forceCalls[0].changes || {}).join(',') === 'h3Prompt', JSON.stringify(forceCalls[0]))
  const rest = calls.filter((c) => !c.force && c.changes)
  ok('其余字段后续按非强制保存', rest.some((c) => Object.keys(c.changes).join(',') === 'blocking'), JSON.stringify(rest))
  ok('选取「用画布值覆盖」后页面无 JS 报错', errors.length === 0, errors.join('; '))

  console.log('# 2 卡片「抽卡」→ 生成后卡片显示图')
  await page.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 200))
  await openDetail('n-form')
  await clickText('.node-actions button', '抽卡')
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('.node-thumb img')]
    return imgs.some((i) => /media\.png/.test(i.getAttribute('src') || ''))
  }, { timeout: 15000 }).catch(() => {})
  const src = await page.evaluate(() => document.querySelector('.node-thumb img')?.getAttribute('src') || '')
  ok('generate 请求已发出', calls.some((c) => c.generate), JSON.stringify(calls.filter((c) => c.generate)))
  ok('卡片缩略图显示生成结果', /media\.png/.test(src), src)
  ok('生成流程无 JS 报错', errors.length === 0, errors.join('; '))
} catch (e) {
  fail++
  console.log('  ✗ 走查异常：' + (e?.message || String(e)))
} finally {
  await browser.close()
  server.close()
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
if (fail) process.exit(1)
