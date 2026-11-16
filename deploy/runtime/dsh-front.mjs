#!/usr/bin/env node
// dsh-front.mjs — 6006 透明入口：浏览器无需 token，本进程负责
//   1) GET / 缺 token/cookie 时 302 到 /?token=<launch token>
//   2) GET /connect 自动补 token（DSH 用它换 v2 cookie 给 /api）
//   3) Set-Cookie / Cookie 原样透传（cookie 由浏览器持有，audience 由 Host 头决定）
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
const hasCookie = (req) => /(?:^|;\s*)[^=]*dsh[^=]*=/.test(req.headers.cookie || '')

function upstream(req, res, { rewrite = null, retried = false } = {}) {
  const headers = { ...req.headers, host: `${UH}:${UPORT}` }
  const path = rewrite ?? req.url
  const up = request({ host: UH, port: Number(UPORT), path, method: req.method, headers }, (ur) => {
    if (ur.statusCode === 401 && !retried && new URL(req.url, 'http://x').pathname === '/') {
      res.writeHead(302, { location: `/?token=${encodeURIComponent(tok())}`, 'cache-control': 'no-store' })
      res.end(); ur.resume(); return
    }
    res.writeHead(ur.statusCode || 502, ur.headers) // set-cookie 原样透传
    ur.pipe(res)
  })
  up.on('error', () => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('dsh upstream unreachable') } })
  req.pipe(up)
}

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://x')
  if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, upstream: UP, token: !!tok() })) }
  if (url.pathname === '/connect') {
    if (!url.searchParams.has('token')) { url.searchParams.set('token', tok()); return upstream(req, res, { rewrite: `/connect?${url.searchParams}` }) }
    return upstream(req, res)
  }
  // 首页：没有 token 也没有 DSH cookie → 先换 token
  if (url.pathname === '/' && !url.searchParams.has('token') && !hasCookie(req)) {
    const t = tok()
    if (t) { res.writeHead(302, { location: `/?token=${encodeURIComponent(t)}`, 'cache-control': 'no-store' }); return res.end() }
  }
  upstream(req, res)
})

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://x')
  if (url.pathname === '/connect' && !url.searchParams.has('token')) { url.searchParams.set('token', tok()); req.url = `/connect?${url.searchParams}` }
  const conn = connect(Number(UPORT), UH, () => {
    const lines = [`GET ${req.url} HTTP/1.1`, ...Object.entries({ ...req.headers, host: `${UH}:${UPORT}` }).map(([k, v]) => `${k}: ${v}`)]
    conn.write(lines.join('\r\n') + '\r\n\r\n')
    if (head?.length) conn.write(head)
    socket.pipe(conn); conn.pipe(socket)
  })
  conn.on('error', () => socket.destroy()); socket.on('error', () => conn.destroy())
})
server.listen(PORT, '0.0.0.0', () => console.log(`[dsh-front] 0.0.0.0:${PORT} -> dsh ${UP} (browser needs no token)`))
