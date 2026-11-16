#!/usr/bin/env node
// edge.mjs — 6006 边缘层：token 鉴权 + 反代 ComfyUI(8188) + 权重控制台(3090) + WebSocket 透传
// 用法：node edge.mjs --port 6006 --comfy 127.0.0.1:8188 --weights 127.0.0.1:3090 --token-file /path/token
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { readFileSync } from 'node:fs'

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`)
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d
}
const PORT = Number(arg('port', 6006))
const COMFY = arg('comfy', '127.0.0.1:8188')
const WEIGHTS = arg('weights', '127.0.0.1:3090')
const TOKEN_FILE = arg('token-file', '/root/autodl-tmp/dsh-svs/edge.token')
const TOKEN = (() => { try { return readFileSync(TOKEN_FILE, 'utf8').trim() } catch { return '' } })()
const COOKIE = 'svs_edge'

function parseCookies(req) {
  const raw = req.headers.cookie || ''
  const out = {}
  for (const part of raw.split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}
function authorized(req, url) {
  if (!TOKEN) return false
  const q = url.searchParams.get('t')
  if (q && q === TOKEN) return true
  const auth = req.headers.authorization || ''
  if (auth.startsWith('Bearer ') && auth.slice(7).trim() === TOKEN) return true
  return parseCookies(req)[COOKIE] === TOKEN
}
function targetFor(pathname) {
  if (pathname === '/weights' || pathname.startsWith('/weights/')) return { host: WEIGHTS, strip: '' }
  return { host: COMFY, strip: '' }
}
function unauthorized(res) {
  res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(`<!doctype html><meta charset="utf-8"><title>401</title>
<body style="font-family:system-ui;margin:3rem"><h1>401 需要 token</h1>
<p>请使用带 <code>?t=&lt;token&gt;</code> 的地址打开（token 在实例的 <code>/root/autodl-tmp/dsh-svs/edge.token</code>，或看 <code>bash /root/start.sh</code> 的输出）。</p></body>`)
}

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://edge.local')
  if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, comfy: COMFY, weights: WEIGHTS })) }
  if (!authorized(req, url)) return unauthorized(res)
  if (url.searchParams.has('t')) {
    // 首次带 token 访问：种 cookie 并跳到干净 URL
    const clean = url.pathname + (url.search ? '?' + [...url.searchParams].filter(([k]) => k !== 't').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&') : '')
    res.writeHead(302, { 'set-cookie': `${COOKIE}=${encodeURIComponent(TOKEN)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`, location: clean || '/' })
    return res.end()
  }
  const { host } = targetFor(url.pathname)
  const [h, p] = host.split(':')
  const path = url.pathname.startsWith('/weights') && host === WEIGHTS
    ? url.pathname.replace(/^\/weights/, '') || '/'
    : req.url
  const proxied = createProxyRequest(req, res, h, Number(p), path)
  req.pipe(proxied)
})

function createProxyRequest(req, res, host, port, path) {
  const headers = { ...req.headers, host: `${host}:${port}` }
  const proxy = request({ host, port, method: req.method, path, headers }, (up) => {
    res.writeHead(up.statusCode || 502, up.headers)
    up.pipe(res)
  })
  proxy.on('error', (e) => {
    if (res.headersSent) return res.end()
    const isWeights = path.startsWith('/weights') || host.endsWith(':3090')
    res.writeHead(isWeights ? 502 : 502, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'upstream-unreachable', target: `${host}:${port}`, detail: String(e?.code || e) }))
  })
  return proxy
}
import { request } from 'node:http'

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://edge.local')
  if (!authorized(req, url)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
    socket.destroy(); return
  }
  const { host } = targetFor(url.pathname)
  const [h, p] = host.split(':')
  const conn = connect(Number(p), h, () => {
    const lines = [`GET ${req.url} HTTP/1.1`, ...Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`)]
    conn.write(lines.join('\r\n') + '\r\n\r\n')
    if (head && head.length) conn.write(head)
    socket.pipe(conn); conn.pipe(socket)
  })
  conn.on('error', () => socket.destroy())
  socket.on('error', () => conn.destroy())
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[edge] :${PORT} -> comfy ${COMFY} / weights ${WEIGHTS} token=${TOKEN ? 'set' : 'MISSING'}`)
})
