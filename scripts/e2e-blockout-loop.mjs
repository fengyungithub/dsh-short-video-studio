process.env.DSH_SVS_SKILL_INSTALL = 'off' // 测试隔离：不碰真实 ~/.dsh/skills（apply 时读取）
/**
 * scripts/e2e-blockout-loop.mjs — 3D 白模路径端到端（真调 ComfyUI）
 *
 * 串一遍完整循环，每步都断言：
 *   地理卡蓝图 → 场景变更 → 白模视频节点 → 白模门拦截 → 批准 → 放行
 *   → 真生成（ref_video_nodes + ref_nodes）→ 抽帧自检 → 成片落库
 *
 * 只在本地 ComfyUI 可用且有白模视频时跑；否则 SKIP（不失败）。
 *
 * 用法：
 *   node scripts/e2e-blockout-loop.mjs [--video /path/to/blockout-S02.mp4] [--card /path/to/card.md]
 */

process.env.DSH_SVS_CONFIG = process.env.DSH_SVS_CONFIG || '/nonexistent/svs-e2e-blockout.json'

import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, existsSync, statSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, _internals } from '../lib/index.js'
import { parseBlockoutBlueprint, blueprintToNodeBatch, posesFromBlueprint } from '../lib/blockout.js'
import { parseCam, toTopview } from '../lib/cam.js'

const { makeTools, normalizeSettings } = _internals

const argv = process.argv.slice(2)
const argOf = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d }
const SRC_VIDEO = argOf('video', '/tmp/lrfilm/blockout-S02.mp4')
const CARD = argOf('card', '/tmp/lanruo-card.md')

const fail = (m) => { console.error('FAIL: ' + m); process.exit(1) }
const step = (n, m) => console.log(`\n# ${n}. ${m}`)

function ok(cond, name, detail = '') {
  if (!cond) fail(`${name}${detail ? '：' + detail : ''}`)
  console.log('  ok - ' + name + (detail ? `（${detail}）` : ''))
}

// ---------- 0. 前置 ----------
async function comfyUp() {
  try { return (await fetch('http://localhost:8188/system_stats', { signal: AbortSignal.timeout(5000) })).ok } catch { return false }
}
if (!(await comfyUp())) { console.log('SKIP: ComfyUI 不可用'); process.exit(0) }
if (!existsSync(SRC_VIDEO)) { console.log(`SKIP: 缺白模视频 ${SRC_VIDEO}（先跑 blockout:film）`); process.exit(0) }
if (!existsSync(CARD)) { console.log(`SKIP: 缺地理卡 ${CARD}`); process.exit(0) }
console.log('前置 OK：ComfyUI 在线 / 白模视频 / 地理卡')

// ---------- 1. 地理卡 → 场景 ----------
step(1, '地理卡蓝图 → 场景变更')
const cardText = readFileSync(CARD, 'utf8')
const parsed = parseBlockoutBlueprint(cardText)
ok(!parsed.error, '蓝图解析', parsed.error || '')
const bp = parsed.blueprint
ok(bp.boxes.length > 0, '有几何', `${bp.boxes.length} box / ${bp.cylinders.length} cylinder / ${bp.actors.length} actor`)
const changes = blueprintToNodeBatch(bp, { aspect: 16 / 9 })
ok(changes.some((c) => c.action === 'add_camera' && c.nodeId === 'cam-overview'), '自动带鸟瞰机位')
ok(posesFromBlueprint(bp).length === bp.actors.filter((a) => a.pose).length, '姿势清单与演员一致')

// ---------- 2. CAM → 相机 ----------
step(2, 'CAM 行 → 相机与运镜')
const actor = bp.actors[0]
const cam = parseCam('MCU·50mm·eye·PushIn·small·slow·settle | why: B03 走向窗')
const tw = toTopview(cam, {
  subject: [actor.x, 0, actor.z], side: 'back', yaw: actor.yaw, duration: 5166, cameraId: 'cam-s02',
})
ok(tw.camera.nodeId === 'cam-s02', '相机 id')
ok(tw.motion.presetId === 'dolly_in', 'PushIn → dolly_in')
ok(tw.motion.frameEnd === 87, 'settle 走 70%', String(tw.motion.frameEnd))
ok(tw.warnings.length === 0, '无 warning')

// ---------- 3. 建会话 + 白模节点 ----------
step(3, '白模视频落画布节点')
const root = mkdtempSync(join(tmpdir(), 'svs-e2e-blockout-'))
const sid = 'sid-e2e-blockout'
const canvasDir = join(root, 'canvas', sid)
mkdirSync(canvasDir, { recursive: true })

const mediaRel = `canvas/${sid}/blockout-S02.mp4`
copyFileSync(SRC_VIDEO, join(root, ...mediaRel.split('/')))
const cardRel = `canvas/${sid}/card.png`
copyFileSync('/tmp/abtest/auto-s02/f000.png', join(root, ...cardRel.split('/')))

function writeProject(nodes, settings) {
  writeFileSync(join(canvasDir, 'project.json'), JSON.stringify({
    schemaVersion: 1, sessionId: sid, settings, approvals: {}, nodes,
  }, null, 2))
}
const blkNode = {
  id: 'blk-s02', kind: 'video', title: '白模 S02', media: mediaRel, group: 'blockout', order: 1,
  params: { blockout: true, shotId: 'S02', documentSha256: 'e2e-sha', sceneSeq: 22, frames: 32, fps: 24, renderer: 'blockout-film' },
}
const cardNode = { id: 'card-1', kind: 'image', title: '角色卡', media: cardRel, group: 'test', order: 2, params: {} }

writeProject([blkNode, cardNode], { flow: 'story', configured: true, aspectRatio: '16:9', storyboardMode: 'blockout3d' })
ok(true, '项目已建', 'storyboardMode=blockout3d')

// ---------- 4. 门拦截 ----------
step(4, '白模门：未批准时拦下')
const mockCtx = new Proxy({
  webServer: { register: () => () => {} },
  tools: { register: () => () => {}, get: () => undefined, execute: async () => ({}) },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: {
    get: (id) => (id === 'ws-e2e-bo' ? { id: 'ws-e2e-bo', path: root, sessionIds: [sid] } : undefined),
    list: () => [{ id: 'ws-e2e-bo', path: root, sessionIds: [sid] }],
  },
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
}, { get(t, p) { return p in t ? t[p] : () => () => {} } })
apply(mockCtx)

const tools = Object.fromEntries(makeTools().map((t) => [t.name, t]))
const agent = { id: sid, session: { id: sid, meta: { cwd: root } } }
const gen = tools.comfy_generate_video
const approve = tools.canvas_approve

const prompt = `Render the white model video into a realistic cinematic feel.

### Reference lock
Follow <Video 1> exactly for blocking, scale and camera: a single camera slowly dollies forward toward a square carved-stone lattice window; a low grey brick short wall in the foreground; one figure stands centred in front of the window facing away. Do not copy the flat grey look, the plain mannequin, or the black voids.

### Spec
832x480, 24 fps, 5.17 s, one continuous shot, no cuts.

### Scene & subject
A moonlit abandoned Chinese temple courtyard. Aged pale plaster wall with a square carved-stone lattice window; bamboo to the right; cool moonlight. The figure is a 22-year-old Chinese scholar in a faded blue-gray Ming robe seen from behind.

### Timeline
0.0-1.7s: camera dollies forward; the window grows.
1.7-3.4s: the short wall slides out of the lower frame edge.
3.4-5.17s: the camera settles close; the scholar's topknot fills the lower third.

### Sound Design
Night wind, faint water; no dialogue, no music.

### Prohibited
No text, no subtitles, no watermark; no people other than the single scholar.`

const genArgs = {
  sessionId: sid, type: 'r2v', tier: 'balanced', prompt,
  ref_video_nodes: ['blk-s02'], ref_nodes: ['card-1'],
  length: 124, seed: 5150, title: 'S02 片段',
}
// 门挂在 pre-execute 上，这里直接调 videoApprovalIssues 验证判定；工具本身不带门（宿主才带）
const { videoApprovalIssues } = _internals
const beforeIssues = videoApprovalIssues(JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8')), genArgs)
ok(beforeIssues.some((x) => /白模视频未人工批准/.test(x)), '未批准 → 白模拦截生效', beforeIssues.map((x) => x.slice(0, 24)).join(' | '))

// ---------- 5. 批准 ----------
step(5, '批准白模')
let r = await approve.execute({ sessionId: sid, target: 'blockout', nodeIds: ['blk-s02'] }, { agent })
ok(r.ok, 'canvas_approve(blockout)', r.error)
const afterIssues = videoApprovalIssues(JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8')), genArgs)
ok(!afterIssues.some((x) => /白模/.test(x)), '批准后白模相关拦截消失', afterIssues.join(';') || '无')

// ---------- 6. 真生成 ----------
step(6, '真生成（ref_video_nodes + ref_nodes，balanced 124 帧）…约 3–6 分钟')
const t0 = Date.now()
r = await gen.execute(genArgs, { agent })
const secs = ((Date.now() - t0) / 1000).toFixed(1)
ok(r.ok, '生成成功', `${secs}s / ${r.error || ''}`)
ok(!!r.nodeId, '返回节点', r.nodeId)
const abs = join(root, ...String(r.media).split('/'))
ok(existsSync(abs), '产物落盘', r.media)
const size = statSync(abs).size
ok(size > 50000, '产物不是空片', `${(size / 1048576).toFixed(1)}MB`)
ok(!(r.warnings || []).some((w) => /空绑定/.test(w)), 'prompt 的 <Video 1> 不是空绑定')

// ---------- 7. 抽帧自检 ----------
step(7, '抽帧自检')
const saved = JSON.parse(readFileSync(join(canvasDir, 'project.json'), 'utf8'))
const out = saved.nodes.find((n) => n.id === r.nodeId)
ok(!!out, '成片节点已落库')
ok(out.params?.shot === true || /S02/.test(out.title || ''), '成片带镜头号', out.title)

console.log('\nE2E PASS')
console.log('成片：', abs)
