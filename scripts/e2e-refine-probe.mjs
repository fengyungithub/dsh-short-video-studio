/**
 * scripts/e2e-refine-probe.mjs — `video.refine` 的**真机几何探针**（不落画布、不改会话）。
 *
 * 验证两件 P0 事实（离线测试证明不了）：
 *  A. **ImageCrop 注入**：preserve 图里新增的 8 号 ImageCrop 是否真的按 `crop_*` 裁（cover 交付的前提）；
 *  B. **Finish.crop="none" + 我们注入的 ImageCrop**：grid 实现能否把 1088→1080 的裁切从「图内硬编码」
 *     改成「runner 注入」——这是「新增 1440p/4k 网格不加新图」的前提。
 *
 * 用 160×90 / 24 帧的合成小片跑，代价最小（A 约 10s，B 约 1 分钟）。
 * ComfyUI 不可达时直接 SKIP（exit 2），不当失败。
 *
 * 用法：node scripts/e2e-refine-probe.mjs
 */
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { _internals as I } from '../lib/index.js'
import { buildGraphFromManifest } from '../lib/manifest.js'
import { probeMp4 } from '../lib/upscale.js'

const COMFY = (process.env.DSH_SVS_COMFY_URL || 'http://localhost:8188').replace(/\/+$/, '')
let pass = 0, fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}

async function reachable() {
  try {
    const r = await fetch(`${COMFY}/system_stats`, { signal: AbortSignal.timeout(4000) })
    return r.ok
  } catch { return false }
}

async function runGraph(graph, label) {
  const id = await I.comfySubmit(graph)
  const entry = await I.comfyWait(id)
  const outs = I.comfyOutputs(entry)
  if (!outs.length) throw new Error(`${label}: ComfyUI 无输出`)
  const buf = await I.comfyDownload(outs[0])
  const dir = mkdtempSync(join(tmpdir(), 'svs-refine-'))
  const file = join(dir, `${label}.mp4`)
  writeFileSync(file, buf)
  return { file, probe: probeMp4(file), bytes: buf.length }
}

async function main() {
  if (!(await reachable())) {
    console.log(`SKIP: ComfyUI 不可达（${COMFY}）——真机探针需要它在线`)
    process.exit(2)
  }
  // 合成源片：160×90 / 24fps / 24 帧（testsrc2 有运动 + 网格，便于肉眼看裁切是否正确）
  const dir = mkdtempSync(join(tmpdir(), 'svs-refine-src-'))
  const src = join(dir, 'src.mp4')
  // 带一条静音立体声轨：验证「音轨从不经过模型、原样带回」这条承诺
  execFileSync('ffmpeg', ['-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24',
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
    '-frames:v', '24', '-shortest',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', src], { stdio: 'ignore' })
  const uploaded = await I.comfyUploadImage(readFileSync(src), 'refine-probe-src.mp4')
  const srcName = uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name

  const reg = I.getRegistry()

  // ---- A. preserve：ImageCrop 注入 ----
  console.log('\n[A] preserve 图：ImageCrop 按 crop_* 裁切')
  {
    const m = reg.byId['video-upscale-x2']
    const graph = buildGraphFromManifest(m, {
      mode: null, assetOverrides: {},
      source_video: srcName,
      out_width: 320, out_height: 180,          // ×2 的自然尺寸
      crop_x: 64, crop_y: 36, crop_w: 192, crop_h: 108,
      prefix: 'refine-probe/crop-a',
    })
    const { probe, bytes } = await runGraph(graph, 'crop-a')
    ok('产物宽 = crop_w（192）', probe.w === 192, `${probe.w}×${probe.h}`)
    ok('产物高 = crop_h（108）', probe.h === 108, `${probe.w}×${probe.h}`)
    ok('帧数守恒（24）', probe.frames === 24, String(probe.frames))
    ok('产物非空', bytes > 1000, String(bytes))
  }

  // ---- B. grid：Finish.crop="none" + 注入 ImageCrop（新网格的通用路径）----
  console.log('\n[B] grid 图：Finish.crop="none" + 注入的 ImageCrop 完成 1088→1080')
  {
    const base = JSON.parse(JSON.stringify(reg.byId['open-h3-regenerate-2k']))
    const g = base.graph
    // 把图内硬编码裁切换成「无裁切」，裁切交给 runner 注入的 ImageCrop
    g['19'].inputs.crop = 'none'
    g['24'] = { class_type: 'ImageCrop', inputs: { image: ['18', 0], width: 1920, height: 1080, x: 0, y: 4 } }
    g['19'].inputs.images = ['24', 0]
    // 探针用临时注入点（不写回清单）
    base.params = {
      ...base.params,
      max_frames: { inject: 'scalar', to: { node: '3', field: 'max_frames' } },
      crop_x: { inject: 'scalar', to: { node: '24', field: 'x' } },
      crop_y: { inject: 'scalar', to: { node: '24', field: 'y' } },
      crop_w: { inject: 'scalar', to: { node: '24', field: 'width' } },
      crop_h: { inject: 'scalar', to: { node: '24', field: 'height' } },
    }
    const graph = buildGraphFromManifest(base, {
      mode: null, assetOverrides: {},
      source_video: srcName,
      out_width: 1920, out_height: 1088,        // 图内网格
      max_frames: 5,                            // 5 帧（H3 token 网格：5+17m）
      crop_x: 0, crop_y: 4, crop_w: 1920, crop_h: 1080,
      prompt: 'a red fox runs through snow, cinematic',
      seed: 42,
      audio_mode: 'silence (reference)',
      steps: 3, start_sigma: 0.8,
      prefix: 'refine-probe/grid-b',
    })
    const { probe, bytes } = await runGraph(graph, 'grid-b')
    ok('产物宽 = 1920', probe.w === 1920, `${probe.w}×${probe.h}`)
    ok('产物高 = 1080（由注入的 ImageCrop 裁出来）', probe.h === 1080, `${probe.w}×${probe.h}`)
    ok('帧数 = 5（PrepareDraft.max_frames）', probe.frames === 5, String(probe.frames))
    ok('音轨存在（Finish remux 静音轨）', probe.hasAudio === true, String(probe.hasAudio))
    ok('产物非空', bytes > 1000, String(bytes))
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  if (fail) process.exit(1)
}

main().catch((e) => { console.error('PROBE ERROR:', e?.message || e); process.exit(1) })
