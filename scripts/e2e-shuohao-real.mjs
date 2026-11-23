/**
 * scripts/e2e-shuohao-real.mjs —— 真实 e2e：用外部 skill（shuohao-skills）的产物驱动插件能力
 *
 * 这不是模拟。它做三件事：
 *   1. 用 shuohao-skills 的真实分镜段（《渡口》E01-10，2 切 8 秒 192 帧 = 网格上）
 *   2. 按它的 `frame` 提示词真出 2 张参考图（对应它提示词里的 <Picture 1> / <Picture 2>）
 *   3. 用它的三段式 h3Prompt 真出一段视频，验证「声明契约后过门」与「不声明被拒」
 *
 * 前置：ComfyUI 在 cfg.baseUrl（默认 http://localhost:8188）。不做时显式退出 2，不假装通过。
 *
 * 用法：
 *   node scripts/e2e-shuohao-real.mjs [--tier fast|balanced] [--skip-video]
 */

import { mkdir, rm, stat } from 'node:fs/promises'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const { apply, _internals } = await import('../lib/index.js')

const argv = process.argv.slice(2)
const argOf = (k, d) => {
  const i = argv.indexOf(k)
  return i >= 0 ? argv[i + 1] : d
}
const TIER = argOf('--tier', 'fast')
const SKIP_VIDEO = argv.includes('--skip-video')

// ---------------------------------------------------------------------------
// 0. 前置：ComfyUI 必须在
// ---------------------------------------------------------------------------
const cfg = (() => {
  try { return JSON.parse(readFileSync(join(process.env.HOME || '', '.dsh', 'dsh-short-video-studio.json'), 'utf8')) } catch { return {} }
})()
const baseUrl = process.env.DSH_SVS_BASE_URL || cfg.baseUrl || 'http://localhost:8188'

let up = false
try {
  const r = await fetch(`${baseUrl}/system_stats`, { signal: AbortSignal.timeout(5000) })
  up = r.ok
} catch { up = false }
if (!up) {
  console.error(`ComfyUI 不可达：${baseUrl}/system_stats`)
  console.error('这是真实 e2e，需要 ComfyUI 在跑。启动后重试，或先跑 --skip-video 只验契约。')
  process.exit(2)
}
console.log(`ComfyUI: ${baseUrl} ✓`)

// ---------------------------------------------------------------------------
// 1. 读 shuohao 的真实分镜
// ---------------------------------------------------------------------------
const SB = process.env.SHUOHAO_STORYBOARD
  || '/Users/seiue/Workspace/shuohao-skills/skills/novel-storyboard/examples/渡口-storyboard.json'
if (!existsSync(SB)) {
  console.error(`找不到 shuohao 分镜文件：${SB}\n用 SHUOHAO_STORYBOARD 指定路径。`)
  process.exit(2)
}
const sb = JSON.parse(readFileSync(SB, "utf8"))
const seg = sb.episodes[0].segments.find((s) => s.id === 'E01-10') || sb.episodes[0].segments.at(-1)
const segSeconds = seg.cuts.reduce((a, c) => a + c.seconds, 0)
const frames = Math.round(segSeconds * 24)
console.log(`分镜：${sb.source} ${seg.id} · ${seg.cuts.length} 切 · ${segSeconds}s = ${frames} 帧`)

// ---------------------------------------------------------------------------
// 2. 搭最小宿主 ctx（临时 workspace，不碰真实画布）
// ---------------------------------------------------------------------------
const tmpRoot = resolve(process.env.DSH_SVS_E2E_TMP || join(tmpdir(), 'dsh-svs-e2e-shuohao'))
await rm(tmpRoot, { recursive: true, force: true })
await mkdir(join(tmpRoot, 'canvas', 'e2e-shuohao'), { recursive: true })

const SID = 'e2e-shuohao'
const registered = []
const workspace = { id: 'ws-shuohao', path: tmpRoot, sessionIds: [SID] }
process.env.DSH_SVS_SKILL_INSTALL = 'off'   // 不改 ~/.dsh/skills

// tools/pre-execute = 全部流程门。这里原样收集并按真实 waterfall 顺序执行，
// 否则「契约门是否放行」这件事根本没被验证（少了这一步，e2e 通过也不说明门在工作）。
const listeners = []
const mockCtx = {
  webServer: { register: () => () => {} },
  tools: { register: (t) => { registered.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: (id) => (id === 'ws-shuohao' ? workspace : undefined), list: () => [workspace] },
  on: (event, listener, opts) => {
    if (event === 'tools/pre-execute') listeners.push({ listener, opts: opts || {} })
    return () => {}
  },
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
}
apply(mockCtx)

// 真实顺序：prepend 先跑（多个 prepend 后注册的先跑），其余按注册顺序
const gateOrder = [
  ...listeners.filter((l) => l.opts.prepend).reverse(),
  ...listeners.filter((l) => !l.opts.prepend),
]
const byName = Object.fromEntries(registered.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: tmpRoot } } } }

/** 跑完整 pre-execute 瀑布；返回 {allowed, reason}。 */
async function runGates(name, args) {
  const gateExec = { name, arguments: args, agent: exec.agent }
  let i = 0
  const next = async () => {
    if (i >= gateOrder.length) return { kind: 'allow' }
    const entry = gateOrder[i++]
    let decision
    try {
      decision = await entry.listener(gateExec, next)
    } catch (e) {
      decision = { kind: 'allow', thrown: e?.message || String(e) }
    }
    return decision
  }
  const d = await next()
  return { allowed: d?.kind !== 'deny', reason: d?.reason || '' }
}

/** 走门 → 放行才执行工具。与真实宿主一致。 */
async function call(name, args) {
  const full = { sessionId: SID, workspaceId: 'ws-shuohao', ...args }
  const g = await runGates(name, full)
  if (!g.allowed) return { ok: false, error: g.reason, __denied: true }
  return byName[name].execute(full, exec)
}

let fails = 0
const ok = (label, cond, detail) => {
  if (cond) { console.log(`  ✓ ${label}`); return true }
  fails++
  console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`)
  return false
}

// ---------------------------------------------------------------------------
// 3. 基线：不声明契约 → 必须被门拒（这是修复前的失败形态）
// ---------------------------------------------------------------------------
console.log('\n[1] 基线：不声明契约，r2v 形状用默认 ref2va 契约')
await call('canvas_set_state', {
  flow: 'story', aspectRatio: '16:9', mode: TIER, imageTier: TIER,
  shotGate: 'off', reviewMode: 'batch',
})
{
  let denied = false
  let reason = ''
  try {
    const r = await call('comfy_generate_video', {
      type: 'r2v', tier: TIER, title: 'E01-10 基线', prompt: seg.h3Prompt,
      length: frames, persist_prompt: false,
    })
    denied = !r.ok
    reason = r.error || ''
  } catch (e) {
    denied = true
    reason = String(e?.message || e)
  }
  ok('shuohao 的三段式提示词被默认契约拒绝', denied && /契约|sections|subject_definitions/.test(reason),
    `实际：${reason.slice(0, 160)}`)
}

// ---------------------------------------------------------------------------
// 4. 声明契约 → 过门
// ---------------------------------------------------------------------------
console.log('\n[2] 声明 promptContract=minimax-h3-i2va（r2v 形状 + 三段式契约）')
{
  const r = await call('canvas_set_state', { promptContract: 'minimax-h3-i2va' })
  ok('配置写入成功', r.ok === true, r.error)
  const st = await call('canvas_get_state', {})
  ok('契约读得回', JSON.stringify(st).includes('minimax-h3-i2va'))
}

// ---------------------------------------------------------------------------
// 5. 真出参考图：用 shuohao 每切的 frame 提示词（对应它提示词里的 <Picture N>）
// ---------------------------------------------------------------------------
console.log(`\n[3] 真出 ${seg.cuts.length} 张参考图（tier=${TIER}）`)
if (SKIP_VIDEO) {
  console.log('  （--skip-video：跳过出图与出片）')
} else {
  const refNodes = []
  for (let i = 0; i < seg.cuts.length; i++) {
    const c = seg.cuts[i]
    const t0 = Date.now()
    const r = await call('comfy_generate_image', {
      prompt: c.frame,
      tier: TIER,
      title: `${seg.id} 分镜图 ${i + 1}`,
      group: 'shot clips',
      asset_kind: 'none',
    })
    const secs = ((Date.now() - t0) / 1000).toFixed(1)
    if (r.ok) {
      refNodes.push(r.nodeId)
      const s = await stat(r.absPath)
      console.log(`    Picture ${i + 1}: ${(s.size / 1024).toFixed(0)}KB · ${secs}s`)
    } else {
      console.log(`    Picture ${i + 1}: 失败 ${r.error}`)
    }
    ok(`参考图 ${i + 1} 生成成功`, r.ok === true, r.error)
  }

  // 预检：用 check_shot_plan 确认这段能跑（不花钱）
  console.log('\n[4] 预检（check_shot_plan，不渲染）')
  {
    const r = await call('check_shot_plan', {
      capability: 'video.reference2video', tier: TIER, promptContract: 'minimax-h3-i2va',
      shots: [{ id: seg.id, length: frames, prompt: seg.h3Prompt }],
    })
    ok('预检通过（帧网格 + 契约都好）', r.ok === true && r.valid === true,
      JSON.stringify(r.issues?.slice(0, 2)))
    console.log(`    帧网格：${r.timing?.minFrames} + ${r.timing?.frameStep}k ≤ ${r.timing?.maxFrames}`)
  }

  // ---------------------------------------------------------------------------
  // 6. 真出片
  // ---------------------------------------------------------------------------
  console.log(`\n[5] 真出视频（tier=${TIER}，${frames} 帧 = ${segSeconds}s）`)
  const t0 = Date.now()
  const r = await call('comfy_generate_video', {
    type: 'r2v',
    tier: TIER,
    title: `${seg.id} 片段（shuohao 真实测试）`,
    group: 'shot clips',
    prompt: seg.h3Prompt,
    ref_nodes: refNodes,
    length: frames,
    persist_prompt: false,
  })
  const secs = ((Date.now() - t0) / 1000).toFixed(1)
  ok('视频生成成功', r.ok === true, r.error || JSON.stringify(r).slice(0, 200))
  if (r.ok) {
    const s = await stat(r.absPath)
    console.log(`    产物 ${r.media} · ${(s.size / 1024 / 1024).toFixed(2)}MB · ${secs}s`)
    // 实测尺寸与音轨（用插件自己的 probeMp4，不依赖本机 ffprobe）
    const { probeMp4 } = await import('../lib/upscale.js')
    const info = probeMp4(r.absPath)
    console.log(`    实现 ${r.implementation || '-'} · 尺寸来源 ${r.resolution || '-'}`)
    console.log(`    实测 ${info.w}×${info.h} · ${info.frames} 帧 · ${info.duration}s · 音轨 ${info.hasAudio ? '有' : '无'}`)
    ok('帧数与请求一致（落在网格上）', info.frames === frames, `实际 ${info.frames} / 请求 ${frames}`)
    ok('时长与分镜一致', Math.abs(info.duration - segSeconds) < 0.2, `实际 ${info.duration}s / 分镜 ${segSeconds}s`)
    ok('AV 模型带音轨', info.hasAudio === true)
    globalThis.__clip = r.nodeId

    // 抽帧核对（真实产物必须看）
    console.log('\n[6] 抽帧核对')
    for (const [label, idx] of [['首帧', 0], ['末帧', -1]]) {
      const f = await call('extract_frame', { video_node: r.nodeId, frame_index: idx, title: `${seg.id} ${label}` })
      ok(`抽出${label}`, f.ok === true, f.error)
      if (f.ok) console.log(`    ${label}: ${f.absPath}`)
    }
  }
}

console.log(`\n${fails === 0 ? '✓ 全部通过' : `✗ ${fails} 项失败`}`)
console.log(`产物目录：${join(tmpRoot, 'canvas', SID)}`)
process.exit(fails === 0 ? 0 : 1)
