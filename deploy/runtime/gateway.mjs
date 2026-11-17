#!/usr/bin/env node
// gateway.mjs — 镜像对外的唯一网关（Node，零依赖）。DSH 与 ComfyUI 都保持官方原样，适配全在这里：
//   6006 (0.0.0.0) → 127.0.0.1:8080  DSH：
//       · 服务端持有 v1/v2 cookie（浏览器零 token/零 cookie），按路径注入
//       · 剥 Origin/Referer（DSH isTrustedApiRequest 要求 Origin.host == Host，否则 403）
//       · /connect → 302 /api/remote.mux；每次 WS 现换新凭证（DSH 每个凭证只允许一条 WS）
//       · 401/409 自动重换 cookie 并重试一次
//   6008 (0.0.0.0) → 127.0.0.1:8188  ComfyUI：纯透传（HTTP + WS），无鉴权
// 用法：node gateway.mjs --dsh-port 6006 --dsh-upstream 127.0.0.1:8080 \
//                        --comfy-port 6008 --comfy-upstream 127.0.0.1:8188 \
//                        --token-file /root/autodl-tmp/dsh-svs/dsh.token
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d }
const DSH_PORT = Number(arg('dsh-port', 6006))
const DSH_BIN = arg('dsh-bin', '/opt/dsh/dsh3/node_modules/@deepseek-ai/dsh/lib/bin.js')
const DSH = arg('dsh-upstream', '127.0.0.1:8080')
const COMFY_PORT = Number(arg('comfy-port', 6008))
const COMFY = arg('comfy-upstream', '127.0.0.1:8188')
const TOKEN_FILE = arg('token-file', '/root/autodl-tmp/dsh-svs/dsh.token')
const TOKEN_LOG = arg('token-log', '')   // dsh.log：文件 token 过期时从日志兜底
const [DH, DP] = DSH.split(':')
const [CH, CP] = COMFY.split(':')
function tokenCandidates() {
  const out = []
  try { const t = readFileSync(TOKEN_FILE, 'utf8').trim(); if (t) out.push(t) } catch {}
  if (TOKEN_LOG) {
    try {
      const lines = readFileSync(TOKEN_LOG, 'utf8').split('\n').filter((l) => l.includes('dsh web:'))
      for (const l of lines.slice(-5).reverse()) { const t = l.split('token=').pop().trim(); if (t && !out.includes(t)) out.push(t) }
    } catch {}
  }
  return out
}
const tok = () => tokenCandidates()[0] || ''
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const timeout = () => (AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined)

// ---------- 通用 ----------
const cleanHeaders = (req, host) => {
  const h = { ...req.headers, host }
  delete h.origin; delete h.referer            // DSH 的 Origin 校验；ComfyUI 也不需要
  h['sec-fetch-site'] = 'same-origin'
  delete h['accept-encoding']                  // 避免上游压缩流与透传交错
  return h
}
const isApi = (p) => p === '/api' || p.startsWith('/api/')

// ---------- /plugins shim（dsh-client-modules 宿主路由缺失时由网关代发） ----------
const DSH_NM = arg('dsh-node-modules', '/opt/dsh/dsh3/node_modules/.pnpm/node_modules')
const PROFILE_NM = arg('profile-node-modules', '/root/.dsh/profiles/web/node_modules')
const dshRequire = createRequire(DSH_BIN)
const clientPath = (pkg) => {
  for (const spec of [`${pkg}/client`, `${pkg}/client.js`]) {
    try { return dshRequire.resolve(spec) } catch {}
  }
  for (const base of [DSH_NM, PROFILE_NM]) {
    const root = join(base, pkg)
    for (const rel of ['lib/client.browser.js', 'lib/client.js', 'dist/client.js', 'client.js', 'lib/client.mjs']) {
      const f = join(root, rel); if (existsSync(f)) return f
    }
  }
  return null
}
function servePluginCombo(req, res) {
  const raw = req.url || ''
  const m = raw.match(/^\/plugins\/\?+([^&]+)/)
  if (!m) return false
  const names = m[1].split(',').map((s) => decodeURIComponent(s.trim())).filter(Boolean)
  const parts = []
  for (const n of names) {
    const pkg = n.replace(/\/client\.js$/, '')
    const file = clientPath(pkg)
    if (!file) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('plugin client missing: ' + pkg); return true }
    parts.push(readFileSync(file, 'utf8'))
  }
  res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' })
  res.end(parts.join('\n;\n'))
  return true
}
function servePluginFile(req, res) {
  const raw = (req.url || '').split('?')[0]
  const m = raw.match(/^\/plugins\/((?:@[^/]+\/)?[^/]+)\/(.+)$/)
  if (!m) return false
  const pkg = m[1], rest = m[2]
  const base = clientPath(pkg)
  if (!base) return false
  const candidates = [join(dirname(base), rest), join(dirname(base), '..', rest), join(dirname(base), '..', 'dist', rest)]
  const file = candidates.find((f) => existsSync(f))
  if (!file) { res.writeHead(404); res.end(); return true }
  const js = file.endsWith('.js')
  res.writeHead(200, { 'content-type': js ? 'application/javascript; charset=utf-8' : 'application/octet-stream', 'cache-control': 'public, max-age=3600' })
  res.end(readFileSync(file))
  return true
}

// ---------- DSH ----------
let v1 = '', v2 = ''
let interactions = 'answer'   // 由浏览器 /connect 的 query 驱动（answer | none）
const setCookieOf = (res) => {
  const sc = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean)
  return sc.map((c) => c.split(';')[0]).join('; ')
}
async function exchangeV1() {
  const r = await fetch(`http://${DSH}/?token=${encodeURIComponent(tok())}`, { redirect: 'manual' })
  const c = setCookieOf(r); if (!c) throw new Error('v1 ' + r.status); v1 = c
}
async function exchangeV2() {
  const r = await fetch(`http://${DSH}/connect?token=${encodeURIComponent(tok())}&interactions=${encodeURIComponent(interactions)}`, { redirect: 'manual', signal: timeout() })
  const c = setCookieOf(r); if (!c) throw new Error('v2 ' + r.status); v2 = c
}
async function freshV2() {
  const r = await fetch(`http://${DSH}/connect?token=${encodeURIComponent(tok())}&interactions=${encodeURIComponent(interactions)}`, { redirect: 'manual', signal: timeout() })
  const c = setCookieOf(r); if (!c) throw new Error('freshV2 ' + r.status); return c
}
async function ensure(which, tries = 120) {
  for (let i = 0; i < tries; i++) { try { await (which === 'v2' ? exchangeV2() : exchangeV1()); return } catch { await sleep(1000) } }
}
// 先监听、cookie 懒加载：DSH 重启换 token 时也不会阻塞启动
ensure('v1'); ensure('v2')
console.log('[gateway] listening (cookies warming up)')

const dshCookie = (path) => (isApi(path) ? v2 : v1)
async function dshProxy(req, res, path, retried = false) {
  if (!dshCookie(path)) { await ensure(isApi(path) ? 'v2' : 'v1', 3) }
  const headers = cleanHeaders(req, `${DH}:${DP}`); headers.cookie = dshCookie(path)
  const up = request({ host: DH, port: Number(DP), path, method: req.method, headers }, (ur) => {
    if (ur.statusCode === 401 && !retried) {
      ensure(isApi(path) ? 'v2' : 'v1', 5).then(() => dshProxy(req, res, path, true)).catch(() => { res.writeHead(502); res.end('dsh auth refresh failed') })
      ur.resume(); return
    }
    const h = { ...ur.headers }; delete h['set-cookie']
    res.writeHead(ur.statusCode || 502, h); ur.pipe(res)
  })
  up.on('error', () => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('dsh upstream unreachable') } })
  req.pipe(up)
}
async function dshWs(req, socket, head, retried = false) {
  let cookie
  try { cookie = await freshV2(); v2 = cookie } catch { cookie = v2 }   // 让 API 与 WS 用同一 peer（ask 答复/审批需要）
  const h = cleanHeaders(req, `${DH}:${DP}`); h.cookie = cookie
  const conn = connect(Number(DP), DH, () => {
    conn.write([`GET ${req.url} HTTP/1.1`, ...Object.entries(h).map(([k, v]) => `${k}: ${v}`)].join('\r\n') + '\r\n\r\n')
    if (head?.length) conn.write(head)
    conn.once('data', (chunk) => {
      if (!retried && /^HTTP\/1\.[01] (401|409)/.test(chunk.toString('latin1'))) {
        conn.destroy(); dshWs(req, socket, head, true).catch(() => socket.destroy()); return
      }
      socket.write(chunk)
      conn.pipe(socket); socket.pipe(conn)
    })
  })
  conn.on('error', () => socket.destroy()); socket.on('error', () => conn.destroy())
}

const dshServer = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://x')
  if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, service: 'dsh', upstream: DSH, v1: !!v1, v2: !!v2 })) }
  if (url.pathname === '/connect') {
    const want = url.searchParams.get('interactions')
    if (want === 'answer' || want === 'none') interactions = want
    res.writeHead(302, { location: '/api/remote.mux', 'cache-control': 'no-store' })
    return res.end()
  }
  if (url.pathname.startsWith('/plugins/')) { if (servePluginCombo(req, res) || servePluginFile(req, res)) return }
  dshProxy(req, res, req.url || '/')
})
dshServer.on('upgrade', (req, socket, head) => dshWs(req, socket, head))
dshServer.listen(DSH_PORT, '0.0.0.0', () => console.log(`[gateway] 0.0.0.0:${DSH_PORT} -> dsh ${DSH} (browser zero token/cookie)`))

// ---------- ComfyUI ----------
function comfyProxy(req, res) {
  const headers = cleanHeaders(req, `${CH}:${CP}`)
  const up = request({ host: CH, port: Number(CP), path: req.url, method: req.method, headers }, (ur) => {
    res.writeHead(ur.statusCode || 502, ur.headers); ur.pipe(res)
  })
  up.on('error', () => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('comfyui upstream unreachable') } })
  req.pipe(up)
}
const comfyServer = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://x')
  if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, service: 'comfyui', upstream: COMFY })) }
  comfyProxy(req, res)
})
comfyServer.on('upgrade', (req, socket, head) => {
  const h = cleanHeaders(req, `${CH}:${CP}`)
  const conn = connect(Number(CP), CH, () => {
    conn.write([`GET ${req.url} HTTP/1.1`, ...Object.entries(h).map(([k, v]) => `${k}: ${v}`)].join('\r\n') + '\r\n\r\n')
    if (head?.length) conn.write(head)
    socket.pipe(conn); conn.pipe(socket)
  })
  conn.on('error', () => socket.destroy()); socket.on('error', () => conn.destroy())
})
comfyServer.listen(COMFY_PORT, '0.0.0.0', () => console.log(`[gateway] 0.0.0.0:${COMFY_PORT} -> comfyui ${COMFY} (no auth)`))
