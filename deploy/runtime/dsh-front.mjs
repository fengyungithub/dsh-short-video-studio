#!/usr/bin/env node
// dsh-front.mjs — 6006 透明入口：浏览器无需 token，由本进程代做 DSH 的 token→cookie 交换。
// 用法：node dsh-front.mjs --port 6006 --upstream 127.0.0.1:8080 --token-file /path/dsh.token
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { readFileSync } from 'node:fs'

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d }
const PORT = Number(arg('port', 6006))
const UP = arg('upstream', '127.0.0.1:8080')
const TOKEN_FILE = arg('token-file', '/root/autodl-tmp/dsh-svs/dsh.token')
const [UH, UPORT] = UP.split(':')
let cookie = ''

const token = () => { try { return readFileSync(TOKEN_FILE, 'utf8').trim() } catch { return '' } }

async function exchange() {
  const t = token()
  if (!t) throw new Error('no token in ' + TOKEN_FILE)
  const r = await fetch(`http://${UP}/?token=${encodeURIComponent(t)}`, { redirect: 'manual' })
  const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie')].filter(Boolean)
  if (!sc.length) throw new Error('dsh token exchange returned no Set-Cookie (status ' + r.status + ')')
  cookie = sc.map((c) => c.split(';')[0]).join('; ')
  console.log(`[dsh-front] token exchanged ok (status ${r.status})`)
}

await exchange()

const proxy = (req, res, retried = false) => {
  const headers = { ...req.headers, host: `${UH}:${UPORT}`, cookie }
  const up = request({ host: UH, port: Number(UPORT), path: req.url, method: req.method, headers }, (ur) => {
    if (ur.statusCode === 401 && !retried) {
      // DSH 重启后 launch token 变了：重新交换一次再重试
      exchange().then(() => proxy(req, res, true)).catch((e) => { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('dsh auth failed: ' + e.message) })
      ur.resume(); return
    }
    const h = { ...ur.headers }; delete h['set-cookie']
    res.writeHead(ur.statusCode || 502, h); ur.pipe(res)
  })
  up.on('error', () => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('dsh upstream unreachable') } })
  req.pipe(up)
}

const server = createServer((req, res) => {
  if (req.url === '/healthz') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, upstream: UP, cookie: !!cookie })) }
  proxy(req, res)
})
server.on('upgrade', (req, socket, head) => {
  const conn = connect(Number(UPORT), UH, () => {
    const lines = [`GET ${req.url} HTTP/1.1`, ...Object.entries({ ...req.headers, host: `${UH}:${UPORT}`, cookie }).map(([k, v]) => `${k}: ${v}`)]
    conn.write(lines.join('\r\n') + '\r\n\r\n')
    if (head?.length) conn.write(head)
    socket.pipe(conn); conn.pipe(socket)
  })
  conn.on('error', () => socket.destroy()); socket.on('error', () => conn.destroy())
})
server.listen(PORT, '0.0.0.0', () => console.log(`[dsh-front] 0.0.0.0:${PORT} -> dsh ${UP} (no browser token)`))
