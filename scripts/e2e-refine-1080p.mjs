/**
 * scripts/e2e-refine-1080p.mjs — `video.refine` 的 1080p 四臂真机验证（**真跑 GPU**）。
 *
 * 走插件这一层（读画布节点 → 上传 → 编译图 → 注入 → 落画布），不是裸 ComfyUI 图。
 *
 *   臂 A  preserve + 1080p + keep     ⇒ 交付 1920×1088（零裁切）
 *   臂 B  preserve + 1080p + cover    ⇒ 交付 1920×1080（裁 8 行；且 A 的中心裁切 ≈ B，只差编码噪声）
 *   臂 C  同 A 的调用，实现钉到 SeedVR2 ⇒ 同一调用换实现，交付仍 1920×1088
 *   臂 D  regenerate + 1080p          ⇒ 交付 1920×1080、帧数守恒、音轨接回（**会重画，必须抽帧核对**）
 *
 * 源片用 ffmpeg 合成（A/B/C 24 帧、D 124 帧带静音音轨）：省掉 H3 生成时间，只验证「精修链路」。
 * 产物落 e2e-out/refine/<tag>/，画布写在临时工作区，不动用户会话。
 *
 * 用法：node scripts/e2e-refine-1080p.mjs [--skip-d]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, basename } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { _internals as I } from '../lib/index.js'
import { probeMp4 } from '../lib/upscale.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const OUT = join(ROOT, 'e2e-out', 'refine')
const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith('--' + k + '='))
  return hit ? hit.slice(k.length + 3) : d
}
const TAG = arg('tag', '1080p')
const SKIP_D = process.argv.includes('--skip-d')
const ONLY = (() => {
  const hit = process.argv.find((a) => a.startsWith('--only='))
  return hit ? new Set(hit.slice(7).split(',').map((s) => s.trim().toUpperCase())) : null
})()
const wants = (arm) => !ONLY || ONLY.has(arm)
const COMFY = (process.env.DSH_SVS_COMFY_URL || 'http://localhost:8188').replace(/\/+$/, '')

let pass = 0, fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}
const eq = (name, got, want) => ok(name, got === want, `期望 ${want}，实际 ${got}`)

mkdirSync(OUT, { recursive: true })

function synth(name, frames, w, h) {
  const file = join(OUT, name)
  if (!existsSync(file)) {
    execFileSync('ffmpeg', ['-y',
      '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=24`,
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
      '-frames:v', String(frames), '-shortest',
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '18', '-c:a', 'aac', file], { stdio: 'ignore' })
  }
  return file
}

/** 建一个临时画布并向里放一个视频节点。 */
function makeCanvas(tag, srcAbs, frames, w, h) {
  const workspace = join(OUT, `ws-${tag}`)
  const sessionId = `refine-${tag}`
  const projectPath = join(workspace, 'canvas', sessionId, 'project.json')
  mkdirSync(dirname(projectPath), { recursive: true })
  const mediaRel = `canvas-files/${sessionId}/${basename(srcAbs)}`
  const mediaAbs = join(workspace, mediaRel)
  mkdirSync(dirname(mediaAbs), { recursive: true })
  copyFileSync(srcAbs, mediaAbs)
  const node = {
    id: 'src-shot',
    kind: 'video',
    title: '源镜',
    media: mediaRel,
    group: '片段',
    params: { width: w, height: h, length: frames, fps: 24, prompt: 'a red fox runs through snow, cinematic' },
    status: 'ready',
    createdAt: Date.now(),
    order: 1,
  }
  writeFileSync(projectPath, JSON.stringify({
    schemaVersion: 1, sessionId,
    settings: { aspectRatio: '16:9', duration: '', audioMode: 'dialogue-led', mode: 'quality' },
    nodes: [node],
  }, null, 2), 'utf8')
  const ctx = {
    workspaceRegistry: {
      get: (id) => (id === 'smoke' ? { id, path: workspace } : undefined),
      list: () => [{ id: 'smoke', path: workspace, sessionIds: [sessionId] }],
    },
  }
  return { ctx, workspace, sessionId, projectPath, mediaAbs }
}

const absOf = (canvas, node) => join(canvas.workspace, ...String(node.media).split('/'))

function psnrDb(a, b, crop) {
  // 用 ffmpeg 算 PSNR（a 先按 crop 裁一刀再比），取 average。PSNR 打在 stderr。
  const filt = crop ? `crop=${crop},` : ''
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', a, '-i', b,
    '-lavfi', `${filt}psnr`, '-f', 'null', '-'], { encoding: 'utf8' })
  const text = `${r.stderr || ''}\n${r.stdout || ''}`
  const m = /average:([\d.]+|inf)/.exec(text)
  return m ? (m[1] === 'inf' ? Infinity : Number(m[1])) : NaN
}

async function main() {
  try {
    const r = await fetch(`${COMFY}/system_stats`, { signal: AbortSignal.timeout(4000) })
    if (!r.ok) throw new Error('not ok')
  } catch {
    console.log(`SKIP: ComfyUI 不可达（${COMFY}）`)
    process.exit(2)
  }

  const short = synth('src-24f-1344x768.mp4', 24, 1344, 768)
  const long = synth('src-124f-1344x768.mp4', 124, 1344, 768)
  const canvas = makeCanvas('abc', short, 24, 1344, 768)

  let a = null, b = null, canvas2 = null
  // ── A：preserve + 1080p + keep ───────────────────────────────────────
  if (wants('A') || wants('B')) {
  console.log('\n[A] preserve · 1080p · keep')
  a = await I.runUpscale(canvas.ctx, { workspaceId: 'smoke', sessionId: canvas.sessionId, video_node: 'src-shot', target: '1080p', fit: 'keep' })
  const aProbe = probeMp4(absOf(canvas, a.node))
  eq('A 交付宽 1920', aProbe.w, 1920)
  eq('A 交付高 1088（零裁切）', aProbe.h, 1088)
  eq('A 帧数守恒', aProbe.frames, 24)
  eq('A 不是精确框（exact=false）', a.node.params.refineExact, false)
  eq('A 记账 capability=video.refine', a.node.params.capability, 'video.refine')

  if (wants('B')) {
  // ── B：preserve + 1080p + cover ──────────────────────────────────────
  console.log('\n[B] preserve · 1080p · cover')
  b = await I.runUpscale(canvas.ctx, { workspaceId: 'smoke', sessionId: canvas.sessionId, video_node: 'src-shot', target: '1080p', fit: 'cover' })
  const bProbe = probeMp4(absOf(canvas, b.node))
  eq('B 交付宽 1920', bProbe.w, 1920)
  eq('B 交付高 1080（精确框）', bProbe.h, 1080)
  eq('B exact=true', b.node.params.refineExact, true)
  eq('B 裁切 y=4 / 高 1080', JSON.stringify(b.node.params.crop), JSON.stringify({ x: 0, y: 4, w: 1920, h: 1080 }))
  // 像素一致性：A 的中心裁切 vs B（只差编码噪声）
  try {
    const fa = join(OUT, `A-frame10.png`), fb = join(OUT, `B-frame10.png`)
    execFileSync('ffmpeg', ['-y', '-i', absOf(canvas, a.node), '-vf', 'select=eq(n\\,10)', '-frames:v', '1', fa], { stdio: 'ignore' })
    execFileSync('ffmpeg', ['-y', '-i', absOf(canvas, b.node), '-vf', 'select=eq(n\\,10)', '-frames:v', '1', fb], { stdio: 'ignore' })
    const db = psnrDb(fa, fb, '1920:1080:0:4')
    ok(`B ≈ A 的中心裁切（PSNR ${Number.isFinite(db) ? db.toFixed(1) : 'inf'} dB）`, Number.isFinite(db) && db >= 40, String(db))
  } catch (e) {
    ok('B ≈ A 的中心裁切（PSNR）', false, e.message)
  }

  } }
  // ── C：同一调用，实现钉到 SeedVR2 ───────────────────────────────────
  if (wants('C')) {
  console.log('\n[C] preserve · 1080p · keep（实现钉到 SeedVR2）')
  const c = await I.runUpscale(canvas.ctx, { workspaceId: 'smoke', sessionId: canvas.sessionId, video_node: 'src-shot', target: '1080p', fit: 'keep', implementation: 'video-upscale-seedvr2-3b' })
  const cProbe = probeMp4(absOf(canvas, c.node))
  eq('C 交付 1920×1088（同一调用，换实现不改目标语义）', `${cProbe.w}x${cProbe.h}`, '1920x1088')
  eq('C 实际实现是 SeedVR2', c.node.params.workflow, 'video-upscale-seedvr2-3b')

  }
  // ── D：regenerate + 1080p（会重画）──────────────────────────────────
  if (!SKIP_D && wants('D')) {
    console.log('\n[D] regenerate · 1080p（124 帧真片）')
    const canvasD = makeCanvas('d', long, 124, 1344, 768)
    const d = await I.runRegenerate(canvasD.ctx, { workspaceId: 'smoke', sessionId: canvasD.sessionId, video_node: 'src-shot', target: '1080p', prompt: 'a red fox runs through snow, cinematic' })
    const dProbe = probeMp4(absOf(canvasD, d.node))
    eq('D 交付 1920×1080', `${dProbe.w}x${dProbe.h}`, '1920x1080')
    eq('D 帧数守恒（124）', dProbe.frames, 124)
    eq('D 音轨接回', dProbe.hasAudio, true)
    eq('D 会重画（needsReview=true）', d.node.params.needsReview, true)
    ok('D handoff 有说明（video，源片无 latent）', Boolean(d.handoff), JSON.stringify(d.handoff))
    eq('D 记账 capability=video.refine', d.node.params.capability, 'video.refine')
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  console.log(`产物：${OUT}（画布工作区：ws-abc / ws-d）`)
  if (fail) process.exit(1)
}

main().catch((e) => { console.error('E2E ERROR:', e?.message || e); process.exit(1) })
