process.env.DSH_SVS_SKILL_INSTALL = 'off' // 测试隔离：不碰真实 ~/.dsh/skills（apply 时读取）
/**
 * scripts/e2e-ref-video.mjs — 参考视频端到端验证（真调 ComfyUI）
 *
 * 走真实工具链：画布视频节点 → comfy_generate_video(ref_video_nodes=[…]) →
 * 上传 ComfyUI → LoadVideo→GetVideoComponents→ref_videos → H3 出片。
 *
 * 只在本地 ComfyUI 可用时跑；没有白模视频就跳过（不失败）。
 * 用法：node scripts/e2e-ref-video.mjs [--video /path/to/blockout.mp4]
 */

process.env.DSH_SVS_CONFIG = process.env.DSH_SVS_CONFIG || '/nonexistent/svs-e2e-config.json'

import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, existsSync, statSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, _internals } from '../lib/index.js'

const { makeTools } = _internals

const argv = process.argv.slice(2)
const videoArgIdx = argv.indexOf('--video')
const SRC_VIDEO = videoArgIdx >= 0 ? argv[videoArgIdx + 1] : '/tmp/abtest/white2-124.mp4'

function fail(msg) { console.error('FAIL: ' + msg); process.exit(1) }

// ---------- 前置：ComfyUI 与素材 ----------
async function comfyUp() {
  try {
    const r = await fetch('http://localhost:8188/system_stats', { signal: AbortSignal.timeout(5000) })
    return r.ok
  } catch { return false }
}

if (!(await comfyUp())) {
  console.log('SKIP: 本地 ComfyUI (localhost:8188) 不可用，端到端验证跳过')
  process.exit(0)
}
if (!existsSync(SRC_VIDEO)) {
  console.log(`SKIP: 找不到白模视频 ${SRC_VIDEO}，端到端验证跳过`)
  process.exit(0)
}
console.log('前置 OK：ComfyUI 在线，素材', SRC_VIDEO)

// ---------- 建一个临时会话画布 ----------
const root = mkdtempSync(join(tmpdir(), 'svs-e2e-refvideo-'))
const sid = 'sid-e2e-refvideo'
const canvasDir = join(root, 'canvas', sid)
mkdirSync(canvasDir, { recursive: true })

const mediaRel = `canvas/${sid}/blockout-test.mp4`
copyFileSync(SRC_VIDEO, join(root, ...mediaRel.split('/')))

// 角色卡：ref_images 走同一上传路径，需要一张**真实尺寸**的图。
// （1×1 占位图会让 H3 的 ref_images 预处理在解码阶段失败，别用。）
const cardRel = `canvas/${sid}/card.png`
const CARD_SRC = process.env.E2E_CARD || '/tmp/abtest/auto-s02/f000.png'
if (existsSync(CARD_SRC)) {
  copyFileSync(CARD_SRC, join(root, ...cardRel.split('/')))
} else {
  // 兜底：用 ffmpeg 现造一张 832×480 灰卡（不依赖外部素材）
  const { execFileSync } = await import('node:child_process')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=832x480:d=1', '-frames:v', '1', '-y', join(root, ...cardRel.split('/'))])
}

const project = {
  schemaVersion: 1,
  sessionId: sid,
  settings: { flow: 'story', configured: true, aspectRatio: '16:9', mode: 'balanced' },
  approvals: {},
  nodes: [
    { id: 'blk-video', kind: 'video', title: '白模 S02', media: mediaRel, group: 'test', order: 1, params: { blockout: true, shotId: 'S02', frames: 124, fps: 24 } },
    { id: 'card-1', kind: 'image', title: '角色卡', media: cardRel, group: 'test', order: 2, params: {} },
  ],
}
writeFileSync(join(canvasDir, 'project.json'), JSON.stringify(project, null, 2))

const mockCtx = new Proxy({
  webServer: { register: () => () => {} },
  tools: { register: () => () => {}, get: () => undefined, execute: async () => ({}) },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: {
    get: (id) => (id === 'ws-e2e' ? { id: 'ws-e2e', path: root, sessionIds: [sid] } : undefined),
    list: () => [{ id: 'ws-e2e', path: root, sessionIds: [sid] }],
  },
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
}, { get(t, p) { return p in t ? t[p] : () => () => {} } })
apply(mockCtx)

const tools = Object.fromEntries(makeTools().map((t) => [t.name, t]))
const gen = tools.comfy_generate_video
const agent = { id: sid, session: { id: sid, meta: { cwd: root } } }

// ---------- 参数校验（不花 GPU） ----------
console.log('# 参数校验')
let r = await gen.execute({
  sessionId: sid, type: 'i2v',
  first_frame_node: 'card-1',
  ref_video_nodes: ['blk-video'],
  prompt: 'test',
}, { agent })
if (r.ok) fail('i2v + ref_video_nodes 应该被拒绝')
if (!/ref-video-shape|video\.image2video|参考视频只支持/.test(r.error)) fail('拒绝原因不清楚: ' + r.error)
console.log('  ok - i2v 传 ref_video_nodes 被拒：', r.error.slice(0, 70))

r = await gen.execute({
  sessionId: sid, type: 'r2v',
  ref_video_nodes: ['does-not-exist'],
  prompt: 'test',
}, { agent })
if (r.ok) fail('不存在的节点应该被拒绝')
if (!/ref-video-invalid/.test(r.error)) fail('拒绝原因不清楚: ' + r.error)
console.log('  ok - 不存在的视频节点被拒：', r.error.slice(0, 60))

// ---------- 真跑 ----------
console.log('# 真实生成（balanced，124 帧）…这步会调 GPU，约 2–4 分钟')
const prompt = `Render the white model video into a realistic cinematic feel.

### Reference lock
Follow <Video 1> exactly for blocking, scale and camera: a single camera slowly dollies forward toward a square carved-stone lattice window; a low grey brick short wall in the foreground; one figure stands centred in front of the window facing away. Do not copy the flat grey look or the plain mannequin.

### Spec
832x480, 24 fps, 5.17 s, one continuous shot, no cuts.

### Scene & subject
A moonlit abandoned Chinese temple courtyard. Aged pale plaster wall with a square carved-stone lattice window; bamboo to the right; cool moonlight, deep blue night. The figure is a 22-year-old Chinese scholar in a faded blue-gray Ming robe seen from behind.

### Timeline
0.0-1.7s: camera dollies forward; the window grows.
1.7-3.4s: the short wall slides out of the lower frame edge.
3.4-5.17s: the camera settles close; the scholar's topknot fills the lower third.

### Sound Design
Night wind, faint water; no dialogue, no music.

### Prohibited
No text, no subtitles, no watermark; no people other than the single scholar.`

// 抓提交给 ComfyUI 的真实图（排障用）
const origFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  try {
    if (String(url).includes('/prompt') && init?.body) {
      const body = JSON.parse(init.body)
      writeFileSync('/tmp/e2e-refvideo-graph.json', JSON.stringify(body.prompt, null, 1))
      const videoish = Object.entries(body.prompt).filter(([, n]) => /LoadVideo|GetVideoComponents|LoadImage|ReferenceToVideo/.test(n.class_type))
      console.log('    [graph]', videoish.map(([id, n]) => `${id}:${n.class_type}`).join(' '))
    }
  } catch {}
  return origFetch(url, init)
}

const t0 = Date.now()
r = await gen.execute({
  sessionId: sid,
  type: 'r2v',
  tier: 'balanced',
  prompt,
  ref_video_nodes: ['blk-video'],
  ref_nodes: ['card-1'],
  length: 124,
  seed: 4242,
  title: 'E2E 参考视频 S02',
}, { agent })
const secs = ((Date.now() - t0) / 1000).toFixed(1)

if (!r.ok) fail('生成失败：' + r.error)
console.log(`  ok - 生成成功（${secs}s）节点 ${r.nodeId}`)
console.log('    media:', r.media, 'bytes:', r.bytes)
if (r.warnings?.length) console.log('    warnings:', r.warnings.join(' | '))

const abs = join(root, ...String(r.media).split('/'))
if (!existsSync(abs)) fail('产物文件不存在: ' + abs)
const size = statSync(abs).size
if (size < 10000) fail(`产物太小（${size}B），可能是空片`)
console.log('  ok - 产物落盘', size, 'B')

const saved = JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8'))
const node = saved.nodes.find((n) => n.id === r.nodeId)
if (!node) fail('画布节点未落库')
console.log('  ok - 画布节点已落库', node.id, node.title)

console.log('\nE2E PASS')
console.log('产物：', abs)
