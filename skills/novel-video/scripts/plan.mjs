#!/usr/bin/env node
/** novel-video plan：storyboard.json → video-plan.json（按 cut 边界拆 H3 chunk）。 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

const SCHEMA = 1
const FPS = 24
const MAX_FRAMES = { fast: 294, balanced: 277, quality: 277 }

const str = (v) => (v == null ? '' : String(v))
const rel = (p) => relative(process.cwd(), resolve(p)).split('\\').join('/')

function segmentIdOf(seg, ep, index) {
  return str(seg?.id).trim() || `E${String(ep).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`
}

/**
 * 分镜帧节点的画布 id：`kf-<段号>-<切序>`。
 *
 * 与插件侧 `lib/canvas-media.js` 的 `keyframeNodeId()` **同一规则**（有的节点 id 就由这里算出来）。
 * 用它是为了让 skill 不需要先查画布拿 uuid：帧的引用可以是「可计算的业务坐标」。
 */
export function keyframeRef(segmentId, cutIndex) {
  const safe = String(segmentId ?? '').trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'seg'
  return `kf-${safe}-${Number(cutIndex) || 0}`
}

function normalizeCuts(seg) {
  const cuts = Array.isArray(seg?.cuts) ? seg.cuts : []
  let start = 0
  return cuts.map((c, i) => {
    const seconds = Number(c.seconds) || 0
    const out = { ...c, index: i, start, seconds }
    start += seconds
    return out
  })
}

function framesFor(seconds) {
  // H3 的 length 是 5 + 17k 网格；向上取整，避免把最后一个 cut 的尾部截掉。
  const raw = Math.ceil(Number(seconds) * FPS)
  if (raw <= 5) return 5
  return 5 + 17 * Math.ceil((raw - 5) / 17)
}

const fmt2 = (t) => Number(t).toFixed(2)
function timecode(t) {
  const sec = Math.max(0, Number(t) || 0)
  const m = Math.floor(sec / 60)
  const s = sec - m * 60
  return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`
}

function rewritePrompt(seg, cuts, chunk) {
  const original = str(seg?.h3Prompt)
  const picked = chunk.cutIndexes.map((i) => cuts[i])
  const base = picked[0]?.start || 0

  // 整段就是一个 chunk：原样返回。storyboard.validate 已经逐字对账过对齐指令与切点，
  // 在这里重排只会引入格式漂移（实测把 5.00 改成 5.000）。
  if (picked.length === cuts.length) return { prompt: original, rewritten: false, warning: '' }

  const header = picked.length === 1
    ? 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.'
    : `How the reference pictures align with the target video — ${picked.map((c, i) =>
      `Picture ${i + 1} (from Shot ${i + 1}) aligns with the ${fmt2(c.start - base)}-second mark of the target video`).join('; ')}.`

  const shots = []
  for (const [localIndex, c] of picked.entries()) {
    const re = new RegExp(`\\[Shot ${c.index + 1}\\]([\\s\\S]*?)(?=\\n\\[Shot |\\n\\noverall_soundscape:|$)`)
    const m = original.match(re)
    if (!m) throw new Error(`chunk ${chunk.planId} 找不到原提示词里的 [Shot ${c.index + 1}]（storyboard h3Prompt 与 cuts 不一致）`)
    let body = m[1]
    // <Picture n> 是「段内第 n 切」的编号；先重映射到本 chunk 的局部编号
    body = body.replace(/<Picture (\d+)>/g, (all, n) => {
      const oldIndex = Number(n) - 1
      const local = picked.findIndex((x) => x.index === oldIndex)
      if (local < 0) throw new Error(`chunk ${chunk.planId} 的 [Shot ${c.index + 1}] 引用了不在本 chunk 的 <Picture ${n}>`)
      return `<Picture ${local + 1}>`
    })
    if (localIndex === 0) {
      // 本 chunk 的第一镜：绝对切点改成 0.00（chunk 起点），保留原句式的 Picture 引用
      const first = body.replace(/At \d{2}:\d{2}\.\d{3}/, 'At 00:00.000').trim()
      shots.push(`[Shot 1] ${first}`)
    } else {
      // 后续镜：去掉原绝对时间与「cuts to <Picture>」前缀，按本 chunk 相对时间重写
      const rest = body
        .replace(/^\s*At \d{2}:\d{2}\.\d{3},\s*/, '')
        .replace(/^(?:the camera|the shot)\s+cuts?\s+to\s+/i, '')
        .trim()
      shots.push(`[Shot ${localIndex + 1}] At ${timecode(c.start - base)}, the camera cuts to <Picture ${localIndex + 1}>: ${rest}`)
    }
  }
  if (shots.length !== picked.length) throw new Error(`chunk ${chunk.planId} 只解析到 ${shots.length}/${picked.length} 个镜头`)

  const sound = (original.match(/overall_soundscape:([\s\S]*?)(?=\n\nnon_diegetic_music:|$)/) || [])[1] || ''
  const music = (original.match(/non_diegetic_music:([\s\S]*)$/) || [])[1] || ''
  return {
    prompt: `${header}\n\nintegrated_multimodal_description:\n${shots.join('\n')}\n\noverall_soundscape:${sound}\n\nnon_diegetic_music:${music}`.trim(),
    rewritten: true,
    warning: '',
  }
}

export function buildVideoPlan(board, opts = {}) {
  const tiers = ['fast', 'balanced', 'quality']
  const tier = tiers.includes(opts.tier) ? opts.tier : 'balanced'
  const maxFrames = Number(opts.maxFrames) || MAX_FRAMES[tier]
  const maxSeconds = maxFrames / FPS
  const segments = []
  for (const [e, ep] of (board?.episodes || []).entries()) {
    for (const [s, seg] of (ep?.segments || []).entries()) {
      const cuts = normalizeCuts(seg)
      const segmentId = segmentIdOf(seg, ep?.ep ?? e + 1, s)
      const segmentKey = `storyboard:episodes[${e}].segments[${s}]`
      const chunks = []
      let current = []
      let currentSeconds = 0
      const flush = () => {
        if (!current.length) return
        const start = current[0].start
        const seconds = currentSeconds
        const length = Math.min(maxFrames, framesFor(seconds))
        const c0 = chunks.length
        chunks.push({
          planId: `${segmentId}-${c0 + 1}`,
          chunkIndex: c0,
          start,
          seconds: Number((length / FPS).toFixed(3)),
          length,
          cutIndexes: current.map((c) => c.index),
          // 帧引用用节点 id（稳定、可计算）；pictureRefs 保留给导出/兼容消费方，不作编排真相
          refs: current.map((c) => keyframeRef(segmentId, c.index)),
          pictureRefs: current.map((c) => str(c.picture)).filter(Boolean),
          prompt: '',
          promptRewritten: false,
        })
        current = []
        currentSeconds = 0
      }
      for (const c of cuts) {
        if (current.length && currentSeconds + c.seconds > maxSeconds) flush()
        if (c.seconds > maxSeconds) throw new Error(`${segmentId} cut ${c.index} 单 cut ${c.seconds}s 超过单段上限 ${maxSeconds.toFixed(2)}s；需要先拆 cut`)
        current.push(c)
        currentSeconds += c.seconds
      }
      flush()
      for (const ch of chunks) {
        const r = rewritePrompt(seg, cuts, ch)
        ch.prompt = r.prompt
        ch.promptRewritten = r.rewritten
        if (r.warning) ch.warning = r.warning
      }
      segments.push({
        segmentKey,
        segmentId,
        segmentEntityId: `storyboard:segment:${segmentId}`,
        ep: ep?.ep ?? e + 1,
        sceneIndex: seg?.sceneIndex,
        duration: cuts.reduce((n, c) => n + c.seconds, 0),
        chunks,
      })
    }
  }
  return {
    schemaVersion: SCHEMA,
    skill: 'novel-video',
    tier,
    maxFrames,
    dataset: { name: 'storyboard', path: rel(opts.datasetPath || opts.storyboardPath || 'storyboard.json') },
    segments,
  }
}

function parseArgs(argv) {
  const out = { file: '', out: '', tier: '', maxFrames: 0 }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out' || a === '--tier' || a === '--max-frames') { out[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i]; continue }
    if (a.startsWith('--')) throw new Error(`未知参数：${a}`)
    if (out.file) throw new Error(`多余参数：${a}`)
    out.file = a
  }
  return out
}

function main(argv) {
  const args = parseArgs(argv)
  if (!args.file || !args.out) throw new Error('用法：plan.mjs <storyboard.json> --out <video-plan.json> [--tier fast|balanced|quality]')
  const abs = resolve(args.file)
  const board = JSON.parse(readFileSync(abs, 'utf8'))
  const plan = buildVideoPlan(board, { tier: args.tier, maxFrames: args.maxFrames, storyboardPath: args.file })
  const outAbs = resolve(args.out)
  mkdirSync(dirname(outAbs), { recursive: true })
  writeFileSync(outAbs, JSON.stringify(plan, null, 2) + '\n')
  const chunks = plan.segments.reduce((n, s) => n + s.chunks.length, 0)
  console.log(`✓ ${plan.segments.length} 段 · ${chunks} chunks · tier=${plan.tier} · maxFrames=${plan.maxFrames}`)
  for (const s of plan.segments) {
    console.log(`  ${s.segmentId}: ${s.chunks.map((c) => `${c.planId} ${c.seconds}s/${c.length}f`).join(' + ')}`)
  }
}
if (process.argv[1] && process.argv[1].endsWith('plan.mjs')) main(process.argv.slice(2))
