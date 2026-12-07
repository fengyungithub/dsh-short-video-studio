/**
 * scripts/lib/mock-comfy-core.mjs — 可复用的「假 ComfyUI」内核（零 GPU 干跑）
 *
 * 为什么单独抽一层：同一份 mock 有两个消费方——
 *   1. `scripts/experiment/mock-comfy.mjs`（一致性实验的 CLI，子进程 + 固定端口）；
 *   2. `scripts/skill-dryrun.mjs`（skill 试运行调试器，进程内起 server、端口 0）。
 * 之前只有 CLI 一份，试运行只能靠「子进程 + 等端口」，既慢又容易端口冲突。
 *
 * 契约（与真 ComfyUI 的差异只允许出现在「采样」这一层）：
 *   - `/prompt` 收完整 graph（真，插件照常编译/校验/注入），返回 prompt_id；
 *   - `/history/:id` 立即 completed，输出一个**按 graph 推导**的假产物名；
 *   - `/view` 返回按 graph 推导的假媒体（图片真尺寸 PNG / 可被 probeMp4 解析的 MP4 / 合法 WAV）；
 *   - `/upload/image` 落盘并回真实文件名（LoadVideo / LoadImage 的 file 必须能对上）；
 *   - `/object_info/*` 一律「已注册」（可用性预检是另一层实验）。
 *
 * 有效性边界（写进报告的「不能验证什么」）：
 *   - MP4 只有容器头（ftyp + moov[tkhd/stsz] + 小 mdat），**没有真视频流**：能过
 *     `probeMp4` 的尺寸/帧数/时长/音轨判断，但不可播放、不能喂真 ffmpeg 解码。
 *     ⇒ 试运行里必须关闭本地 ffmpeg（`DSH_SVS_DRYRUN=1`），强制走 ComfyUI 链路。
 *   - 图片是纯色 PNG，只保证**尺寸**正确；不验证观感、不验证模型行为。
 */

import { createServer } from 'node:http'
import { appendFileSync, existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { deflateSync } from 'node:zlib'

// ---------------------------------------------------------------------------
// 假媒体：尺寸/时长/帧数都从 graph 推导，让 probeMp4 / probeImageSize / 时长校验可跑
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** 合法 PNG（纯色，指定真尺寸）。裁切/探尺寸都要真尺寸，1×1 会让 image_crop 退化成非法矩形。 */
export function makePng(w = 1344, h = 768, rgb = [236, 236, 240]) {
  const W = Math.max(1, Math.min(Math.round(w) || 1344, 4096))
  const H = Math.max(1, Math.min(Math.round(h) || 768, 4096))
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(W, 0)
  ihdr.writeUInt32BE(H, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // truecolor
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: W }, () => rgb).flat())])
  const raw = Buffer.concat(Array.from({ length: H }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** 合法 WAV（44 字节头 + 静音），时长可控——音频时长校验会读 WAV 头。 */
export function makeWav(seconds = 3, rate = 22050) {
  const n = Math.max(1, Math.round(Number(seconds) * rate))
  const buf = Buffer.alloc(44 + n * 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + n * 2, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // mono
  buf.writeUInt32LE(rate, 24)
  buf.writeUInt32LE(rate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(n * 2, 40)
  return buf
}

function box(type, payload) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + payload.length)
  head.write(type, 4, 4, 'latin1')
  return Buffer.concat([head, payload])
}

/**
 * 最小可解析 MP4：ftyp + moov[mvhd, trak(vide: tkhd/hdlr/mdia/minf/stbl/stsz), trak(soun…) ] + mdat。
 * 布局严格对齐 lib/upscale.js `probeMp4` 的读取偏移（tkhd 宽高 / mvhd 时长 / stsz 帧数 / hdlr 音轨）。
 * 没有真正的 mdat 码流 ⇒ 只能被 probe 解析，不能被 ffmpeg 解码。
 */
export function makeMp4({ w = 832, h = 480, fps = 24, frames = 124, hasAudio = true } = {}) {
  const W = Math.max(16, Math.min(Math.round(w) || 832, 8192))
  const H = Math.max(16, Math.min(Math.round(h) || 480, 8192))
  const FPS = Math.max(1, Math.round(fps) || 24)
  const FRAMES = Math.max(1, Math.round(frames) || 124)
  const durationMs = Math.round((FRAMES / FPS) * 1000)

  const ftyp = box('ftyp', Buffer.from('isom\0\0\x02\0isommp42', 'latin1'))

  const mvhd = Buffer.alloc(100)
  mvhd.writeUInt32BE(0, 0) // version 0 + flags
  mvhd.writeUInt32BE(0, 4) // creation
  mvhd.writeUInt32BE(0, 8) // modification
  mvhd.writeUInt32BE(1000, 12) // timescale
  mvhd.writeUInt32BE(durationMs, 16) // duration
  // 余下（rate/volume/matrix/next_track_id）保持 0，解析器不读

  const makeTkhd = (trackId, width, height) => {
    const p = Buffer.alloc(84)
    p.writeUInt32BE(0, 0) // version 0 + flags
    p.writeUInt32BE(0, 4) // creation
    p.writeUInt32BE(0, 8) // modification
    p.writeUInt32BE(trackId, 12)
    p.writeUInt32BE(0, 16) // reserved
    p.writeUInt32BE(durationMs, 20)
    // 24..68: reserved/layer/alt/volume/reserved/matrix（全 0）
    // probeMp4 的读取偏移：payload 起点 + 76 / +80（tkhd 固定字段之后）
    p.writeUInt32BE(Math.round(width * 65536), 76) // 16.16 fixed
    p.writeUInt32BE(Math.round(height * 65536), 80)
    return box('tkhd', p)
  }
  const makeHdlr = (handler) => {
    const p = Buffer.alloc(24)
    p.writeUInt32BE(0, 0)
    p.write(handler, 8, 4, 'latin1')
    return box('hdlr', p)
  }
  const makeStsz = (count) => {
    const p = Buffer.alloc(12)
    p.writeUInt32BE(0, 0) // version+flags
    p.writeUInt32BE(0, 4) // sample_size
    p.writeUInt32BE(count, 8) // sample_count
    return box('stsz', p)
  }
  const trak = (trackId, kind, width, height, count) =>
    box('trak', Buffer.concat([
      makeTkhd(trackId, width, height),
      makeHdlr(kind),
      box('mdia', box('minf', box('stbl', makeStsz(count)))),
    ]))

  const traks = [trak(1, 'vide', W, H, FRAMES)]
  if (hasAudio) traks.push(trak(2, 'soun', 0, 0, 1))
  const moov = box('moov', Buffer.concat([box('mvhd', mvhd), ...traks]))
  // 假 mdat：只为「容器里有一段媒体」的形态完整，不含码流
  const mdat = box('mdat', Buffer.from('mock-comfy: dry-run placeholder, not decodable', 'latin1'))
  return Buffer.concat([ftyp, moov, mdat])
}

// ---------------------------------------------------------------------------
// graph → 媒体规格
// ---------------------------------------------------------------------------

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** 从 graph 里收集所有「像画布尺寸」的标量输入，取面积最大的一组作为交付尺寸。 */
function dimsFromGraph(graph) {
  let best = null
  let length = null
  let fps = null
  let seconds = null
  let contextLength = null
  let hasTrim = false
  let chainClipIndex = null
  for (const node of Object.values(graph || {})) {
    const ins = node?.inputs || {}
    const cls = String(node?.class_type || '')
    if (/Trim/i.test(cls)) hasTrim = true
    // 只有「从上一镜的 motion context 续接」才会多采 context 帧并被 Trim 裁掉。
    // 起链镜也会带 MotionContext 节点，但 load clip_index = 0（没有可继承的片段）→ 不裁。
    if (/MotionContextLoadLatent/i.test(cls)) {
      const idx = num(ins.clip_index)
      if (idx !== null) chainClipIndex = Math.max(chainClipIndex ?? 0, idx)
    }
    const ctxLen = num(ins.context_length) ?? (typeof ins.context_length === 'string' ? num(Number(ins.context_length)) : null)
    if (ctxLen && ctxLen > 0) contextLength = ctxLen
    const w = num(ins.width)
    const h = num(ins.height)
    if (w && h && w >= 16 && h >= 16) {
      const area = w * h
      // 参考图/视频缩放节点的尺寸也可能是 width/height；取面积最大 = 模型原生/交付尺寸
      if (!best || area > best.area) best = { w, h, area }
    }
    for (const key of ['length', 'frame_count', 'num_frames']) {
      const v = num(ins[key])
      if (v && v > 0) length = v
    }
    const f = num(ins.fps)
    if (f && f > 0 && f <= 120) fps = f
    for (const key of ['seconds', 'duration', 'audio_length']) {
      const v = num(ins[key])
      if (v && v > 0) seconds = v
    }
  }
  const trims = hasTrim && contextLength && (chainClipIndex ?? 0) > 0
  return { dims: best ? { w: Math.round(best.w), h: Math.round(best.h) } : null, length, fps, seconds, contextLength: trims ? contextLength : null }
}

function kindOf(graph) {
  const classes = Object.values(graph || {}).map((n) => String(n?.class_type || '')).join(' ')
  if (/SaveVideo|SaveAnimatedWEBP|VHS_VideoCombine/i.test(classes)) return 'videos'
  if (/SaveAudio|PreviewAudio/i.test(classes)) return 'audio'
  return 'images'
}

/** 从 graph 的 LoadVideo/LoadImage 输入名反查已上传文件（用于抽帧/拼接的尺寸继承）。 */
function loadInputsOf(graph) {
  const out = []
  for (const node of Object.values(graph || {})) {
    const cls = String(node?.class_type || '')
    const ins = node?.inputs || {}
    const file = typeof ins.file === 'string' ? ins.file : null
    const image = typeof ins.image === 'string' ? ins.image : null
    if (file && /LoadVideo|LoadImage/i.test(cls)) out.push(file)
    if (image && /LoadImage/i.test(cls)) out.push(image)
  }
  return out
}

/** 极简 MP4 尺寸/帧数解析——只覆盖本模块自己产出的容器；外部视频走真实 probe。 */
function probeOwnMp4(buf) {
  const out = { w: null, h: null, frames: null, duration: null, hasAudio: false }
  const walk = (off, end, enter, leave) => {
    while (off + 8 <= end) {
      const size = buf.readUInt32BE(off)
      const type = buf.toString('latin1', off + 4, off + 8)
      if (size < 8) break
      const s = off + 8
      const e = Math.min(off + size, end)
      if (e <= off) break
      enter(type, s)
      if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) walk(s, e, enter, leave)
      leave(type, s)
      off = e
    }
  }
  let cur = null
  walk(0, buf.length, (type, s) => {
    if (type === 'mvhd') {
      const timescale = buf.readUInt32BE(s + 12)
      const dur = buf.readUInt32BE(s + 16)
      if (timescale) out.duration = dur / timescale
    }
    if (type === 'trak') cur = { video: false, audio: false, w: null, h: null, frames: null }
    if (!cur) return
    if (type === 'hdlr') {
      const h = buf.toString('latin1', s + 8, s + 12)
      if (h === 'vide') cur.video = true
      if (h === 'soun') cur.audio = true
    }
    if (type === 'tkhd') {
      // 与 lib/upscale.js probeMp4 保持一致：v0 的宽高在 payload 起点 +76 / +80
      cur.w = buf.readUInt32BE(s + 76) / 65536
      cur.h = buf.readUInt32BE(s + 80) / 65536
    }
    if (type === 'stsz') cur.frames = buf.readUInt32BE(s + 8)
  }, (type) => {
    if (type !== 'trak' || !cur) return
    if (cur.video) {
      if (cur.w > 0) { out.w = Math.round(cur.w); out.h = Math.round(cur.h) }
      if (cur.frames) out.frames = cur.frames
    }
    if (cur.audio) out.hasAudio = true
    cur = null
  })
  return out
}

// ---------------------------------------------------------------------------
// server
// ---------------------------------------------------------------------------

function readBody(req) {
  return new Promise((ok) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => ok(Buffer.concat(chunks)))
  })
}

/** sessionId：插件把产物写成 canvas/<sessionId>/…，graph 的 filename_prefix 里带着它。 */
function sessionOf(text) {
  const m = String(text || '').match(/canvas[\/\\]([A-Za-z0-9_-]{4,})[\/\\]/)
  return m ? m[1] : ''
}

/**
 * 起一个假 ComfyUI。
 * @param {object} opts
 * @param {string} opts.out      产物根目录（trace / media / uploads 都落这里）
 * @param {number} [opts.port]  0 = 系统分配（推荐进程内用）；CLI 默认 8299
 * @param {string} [opts.host]
 * @param {boolean} [opts.quiet]
 * @returns {Promise<{url,port,tracePath,mediaDir,uploadDir,stats,close,trace}>}
 */
export async function startMockComfy({ out, port = 0, host = '127.0.0.1', quiet = false } = {}) {
  const root = resolve(out)
  const mediaDir = join(root, 'media')
  const uploadDir = join(root, 'uploads')
  mkdirSync(mediaDir, { recursive: true })
  mkdirSync(uploadDir, { recursive: true })
  const tracePath = join(root, 'comfy-trace.jsonl')
  writeFileSync(tracePath, '')

  const trace = []
  const stats = { prompts: 0, uploads: 0, views: 0, histories: 0, byKind: { images: 0, videos: 0, audio: 0 } }
  const traceLine = (obj) => {
    const line = { t: new Date().toISOString(), ...obj }
    trace.push(line)
    appendFileSync(tracePath, JSON.stringify(line) + '\n')
  }

  const jobs = new Map() // promptId -> { kind, file, meta }
  const produced = new Map() // filename -> { buf, meta }
  const uploads = new Map() // filename -> { buf, meta, path }

  /** 上传索引 → 供 graph 推导尺寸（抽帧 / 拼接）。 */
  const uploadedMeta = (name) => {
    const u = uploads.get(name) || uploads.get(String(name).split('/').pop())
    return u?.meta || null
  }

  function mediaFor(graph) {
    const kind = kindOf(graph)
    const { dims, length, fps, seconds, contextLength } = dimsFromGraph(graph)
    const loads = loadInputsOf(graph)
    const srcMetas = loads.map(uploadedMeta).filter(Boolean)
    const src = srcMetas[0] || null
    if (kind === 'videos') {
      const w = dims?.w || src?.w || 832
      const h = dims?.h || src?.h || 480
      const classes = Object.values(graph || {}).map((n) => String(n?.class_type || '')).join(' ')
      // 链式续接：工作流多采 context 帧、由 *Trim 节点裁掉继承帧 → 交付帧数要减掉 context_length，
      // 否则 probeMp4 / 拼接帧数会虚高（真 ComfyUI 在图中裁，这里按同一规则模拟）。
      let f = length || src?.frames || 124
      if (contextLength && contextLength > 0 && f > contextLength) f -= contextLength
      const isConcat = /ImageBatch/.test(classes) || srcMetas.length >= 2
      let totalFrames = f
      let totalSeconds = null
      if (isConcat) {
        // 拼接图：输出 = 各输入段之和（尺寸取首段）
        totalFrames = srcMetas.reduce((sum, m) => sum + (m.frames || 0), 0) || f
        const sumSec = srcMetas.reduce((sum, m) => sum + (m.frames && m.fps ? m.frames / m.fps : 0), 0)
        totalSeconds = sumSec > 0 ? sumSec : null
      }
      const rate = fps || src?.fps || 24
      const meta = { kind, w, h, frames: totalFrames, fps: rate, hasAudio: true, ...(totalSeconds ? { seconds: totalSeconds } : {}) }
      return { ...meta, buf: makeMp4({ w, h, fps: rate, frames: totalFrames, hasAudio: true }), ext: 'mp4' }
    }
    if (kind === 'audio') {
      const sec = seconds || 4
      return { kind, seconds: sec, buf: makeWav(sec), ext: 'wav' }
    }
    const w = dims?.w || src?.w || 1344
    const h = dims?.h || src?.h || 768
    return { kind, w, h, buf: makePng(w, h), ext: 'png' }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://x')
    const path = url.pathname
    const json = (code, body) => {
      const buf = Buffer.from(JSON.stringify(body))
      res.writeHead(code, { 'content-type': 'application/json', 'content-length': buf.length })
      res.end(buf)
    }

    // 提交工作流：真 graph 原样入 trace，返回 prompt_id
    if (req.method === 'POST' && path === '/prompt') {
      const raw = await readBody(req)
      let graph = {}
      try { graph = JSON.parse(raw.toString('utf8')).prompt || {} } catch { /* 空 graph 也照常回 id */ }
      const id = randomUUID()
      const media = mediaFor(graph)
      const file = `mock-${id.slice(0, 8)}.${media.ext}`
      produced.set(file, { buf: media.buf, meta: media })
      jobs.set(id, { kind: media.kind, file, meta: media })
      stats.prompts++
      stats.byKind[media.kind] = (stats.byKind[media.kind] || 0) + 1
      writeFileSync(join(mediaDir, file), media.buf)
      traceLine({
        kind: 'prompt', id, session: sessionOf(JSON.stringify(graph)),
        mediaKind: media.kind, nodes: Object.keys(graph).length, media: file,
        mediaMeta: { w: media.w || null, h: media.h || null, frames: media.frames || null, fps: media.fps || null, seconds: media.seconds || null },
        graph,
      })
      return json(200, { prompt_id: id, number: stats.prompts, node_errors: {} })
    }

    // 轮询历史：立即完成
    if (req.method === 'GET' && path.startsWith('/history/')) {
      const id = decodeURIComponent(path.slice('/history/'.length))
      const job = jobs.get(id)
      stats.histories++
      if (!job) return json(200, {})
      return json(200, {
        [id]: {
          prompt: [],
          outputs: { 9: { [job.kind]: [{ filename: job.file, subfolder: '', type: 'output' }] } },
          status: { status_str: 'success', completed: true, messages: [] },
        },
      })
    }

    // 取产物
    if (req.method === 'GET' && path === '/view') {
      const file = url.searchParams.get('filename') || ''
      const hit = produced.get(file) || null
      stats.views++
      if (!hit) {
        // 兼容「下载自己上传的文件」的路径（拼接/抽帧实现里偶尔会这么干）
        const up = uploads.get(file)
        if (up) {
          traceLine({ kind: 'view', file, bytes: up.buf.length, from: 'upload' })
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': up.buf.length })
          return res.end(up.buf)
        }
        traceLine({ kind: 'view', file, bytes: 0, missing: true })
        return json(404, { error: 'mock-comfy: no such output ' + file })
      }
      traceLine({ kind: 'view', file, bytes: hit.buf.length, mediaKind: hit.meta.kind })
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': hit.buf.length })
      return res.end(hit.buf)
    }

    // 上传参考图 / 音频 / 视频：落盘 + 回真实文件名（LoadVideo.file 要对得上）
    if (req.method === 'POST' && path === '/upload/image') {
      const raw = await readBody(req)
      const latin = raw.toString('latin1')
      const m = latin.match(/filename="([^"\\]+)"/)
      const base = m ? m[1].split(/[/\\]/).pop() : 'upload.bin'
      const safe = base.replace(/[^\w.\-]+/g, '_') || 'upload.bin'
      const name = `mock-upload-${uploads.size + 1}-${safe}`
      const abs = join(uploadDir, name)
      writeFileSync(abs, raw)
      // 上传体是 multipart：真正文件字节在 header 之后；能嗅探出 mp4/png 就按真字节记 meta
      const buf = raw
      const meta = sniffMeta(buf)
      uploads.set(name, { buf, meta, path: abs, bytes: raw.length })
      stats.uploads++
      traceLine({ kind: 'upload', name, filename: base, session: sessionOf(latin), bytes: raw.length, n: uploads.size, sniff: meta })
      return json(200, { name, subfolder: '', type: 'input' })
    }

    // 可用性预检：一律「已注册」（插件据此判实现可用）
    if (req.method === 'GET' && path.startsWith('/object_info')) {
      const cls = decodeURIComponent(path.slice('/object_info/'.length))
      return json(200, cls ? { [cls]: { name: cls } } : {})
    }
    if (req.method === 'GET' && path === '/queue') return json(200, { queue_running: [], queue_pending: [] })
    if (req.method === 'GET' && path === '/') return json(200, { mock: true })

    return json(404, { error: 'mock-comfy: 未实现 ' + req.method + ' ' + path })
  })

  await new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(port, host, ok)
  })
  const actualPort = server.address().port
  const api = {
    url: `http://${host}:${actualPort}`,
    port: actualPort,
    out: root,
    tracePath,
    mediaDir,
    uploadDir,
    stats,
    trace,
    close: () => new Promise((ok) => server.close(() => ok())),
    /** 供断言读：本次运行所有 /prompt 的 graph。 */
    prompts: () => trace.filter((l) => l.kind === 'prompt'),
  }
  if (!quiet) console.log(`[mock-comfy] ${api.url}  trace → ${tracePath}`)
  return api
}

/** 上传体嗅探（multipart 原文里找魔数即可）。 */
function sniffMeta(buf) {
  const i = buf.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  if (i >= 0) {
    try {
      const w = buf.readUInt32BE(i + 16)
      const h = buf.readUInt32BE(i + 20)
      return { kind: 'images', w, h }
    } catch { return { kind: 'images' } }
  }
  const j = buf.indexOf(Buffer.from('ftyp'))
  if (j >= 0) {
    const own = probeOwnMp4(buf.subarray(Math.max(0, j - 4)))
    return { kind: 'videos', ...own }
  }
  if (buf.indexOf(Buffer.from('RIFF')) >= 0 && buf.indexOf(Buffer.from('WAVE')) >= 0) {
    return { kind: 'audio' }
  }
  return null
}

export { probeOwnMp4 }
