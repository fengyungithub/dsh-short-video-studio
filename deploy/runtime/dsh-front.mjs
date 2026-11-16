#!/usr/bin/env node
// dsh-front.mjs — 6006 透明入口：浏览器不需要 token / cookie。
// front 服务端持有两个 DSH cookie（v1=首页静态、v2=/api 与 WS），按路径注入；Set-Cookie 一律不发给浏览器。
//   GET /                 → 注入 v1；401 时重换 v1 重试
//   GET /connect          → 直接 302 /api/remote.mux（v2 已在启动时备好）
//   /api/*、WS upgrade    → 注入 v2；401 时重换 v2（HTTP 重试一次、WS 重建一次）
// 用法：node dsh-front.mjs --port 6006 --upstream 127.0.0.1:8080 --token-file /path/dsh.token
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { readFileSync } from 'node:fs'

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d }
const PORT = Number(arg('port', 6006))
const UP = arg('upstream', '127.0.0.1:8080')
const TOKEN_FILE = arg('token-file', '/root/autodl-tmp/dsh-svs/dsh.token')
const [UH, UPORT] = UP.split(':')
const tok = () => { try { return readFileSync(TOKEN_FILE, 'utf8').trim() } catch { return '' } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let v1 = '', v2 = ''
const setCookieOf = (res) => {
  const sc = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean)
  return sc.map((c) => c.split(';')[0]).join('; ')
}
async function exchangeV1() {
  const r = await fetch(`http://${UP}/?token=${encodeURIComponent(tok())}`, { redirect: 'manual' })
  const c = setCookieOf(r); if (!c) throw new Error('v1 exchange ' + r.status); v1 = c
}
async function exchangeV2() {
  const r = await fetch(`http://${UP}/connect?token=${encodeURIComponent(tok())}`, { redirect: 'manual' })
  const c = setCookieOf(r); if (!c) throw new Error('v2 exchange ' + r.status); v2 = c
}
async function freshV2() {
  const r = await fetch(`http://${UP}/connect?token=${encodeURIComponent(tok())}`, { redirect: 'manual' })
  const c = setCookieOf(r); if (!c) throw new Error('freshV2 ' + r.status); return c
}
async function ensure(which, tries = 120) {
  for (let i = 0; i < tries; i++) { try { await (which === 'v2' ? exchangeV2() : exchangeV1()); return } catch { await sleep(1000) } }
}
await ensure('v1'); await ensure('v2')
console.log('[dsh-front] v1/v2 cookies ready')

const cookieFor = (path) => (path.startsWith('/api/') || path === '/api' ? v2 : v1)
const isApi = (path) => path.startsWith('/api/') || path === '/api'

function proxy(req, res, path, retried = false) {
  const headers = { ...req.headers, host: `${UH}:${UPORT}`, cookie: cookieFor(path) }
  // DSH 的 isTrustedApiRequest 要求 Origin 必须等于 Host；外域 Origin 会 403 ⇒ 一律剥掉
  delete headers.origin; delete headers.referer
  headers['sec-fetch-site'] = 'same-origin'
  const up = request({ host: UH, port: Number(UPORT), path, method: req.method, headers }, (ur) => {
    if (ur.statusCode === 401 && !retried) {
      const which = isApi(path) ? 'v2' : 'v1'
      ensure(which, 5).then(() => proxy(req, res, path, true)).catch(() => { res.writeHead(502); res.end('dsh auth refresh failed') })
      ur.resume(); return
    }
    const h = { ...ur.headers }; delete h['set-cookie']
    res.writeHead(ur.statusCode || 502, h); ur.pipe(res)
  })
  up.on('error', () => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('dsh upstream unreachable') } })
  req.pipe(up)
}

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://x')
  if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, upstream: UP, v1: !!v1, v2: !!v2 })) }
  if (url.pathname === '/connect') { res.writeHead(302, { location: '/api/remote.mux', 'cache-control': 'no-store' }); return res.end() }
  proxy(req, res, req.url || '/')
})

async function wsProxy(req, socket, head, retried = false) {
  const url = new URL(req.url || '/', 'http://x')
  let cookie
  try { cookie = await freshV2() } catch { cookie = v2 }
  const conn = connect(Number(UPORT), UH, () => {
    const h = { ...req.headers, host: `${UH}:${UPORT}`, cookie }
    delete h.origin; delete h.referer; h['sec-fetch-site'] = 'same-origin'
    const lines = [`GET ${req.url} HTTP/1.1`, ...Object.entries(h).map(([k, v]) => `${k}: ${v}`)]
    conn.write(lines.join('\r\n') + '\r\n\r\n')
    if (head?.length) conn.write(head)
    conn.once('data', (chunk) => {
      if (!retried && /^HTTP\/1\.[01] (401|409)/.test(chunk.toString('latin1'))) {
        conn.destroy()
        wsProxy(req, socket, head, true).catch(() => socket.destroy())
        return
      }
      socket.write(chunk)
      conn.pipe(socket); socket.pipe(conn)
    })
  })
  conn.on('error', () => socket.destroy()); socket.on('error', () => conn.destroy())
}
server.on('upgrade', (req, socket, head) => wsProxy(req, socket, head))
server.listen(PORT, '0.0.0.0', () => console.log(`[dsh-front] 0.0.0.0:${PORT} -> dsh ${UP} (browser cookie-free)`))
