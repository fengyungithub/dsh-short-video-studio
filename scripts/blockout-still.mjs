/**
 * scripts/blockout-still.mjs — 渲「代表帧」（staging 定场单帧）
 *
 * 代表帧的用途：① 给片型 skill 做场景卡的 i2i 源；② 给人看"这间房长什么样"。
 * 它必须是**无人物、无文字**的 clean plate；机位是 `cam-staging`（本场主景别），
 * 不是某一镜的故事机位，也不是鸟瞰。
 *
 * 交付尺寸：外部 Topview CLI 会**静默夹取**超出它支持的尺寸（实测请求 2048×1152
 * 只给 1024×576）。本脚本渲完读回 PNG 的 IHDR 尺寸做对账，不一致时 stderr 打
 * `⚠ 尺寸被夹取：请求 W×H，实际 w×h（交付尺寸由 CLI 决定）`，stdout JSON 里
 * 同时给 requested / actual / warnings——交付尺寸以 actual 为准，别拿请求值当承诺。
 *
 * 用法：
 *   node scripts/blockout-still.mjs --project .tmp-topview/lr \
 *     --camera cam-staging --width 1344 --height 768 --out /tmp/plate.png
 *
 *   # 自测（不调 CLI）
 *   node scripts/blockout-still.mjs --selftest
 */

import { existsSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { documentFingerprint } from '../lib/blockout.js'
import { requireTopviewCli } from '../lib/topview.js'

/** 兼容 {frames:[{path}]} 与 {result:{frames:[{path}]}} 两种外壳。 */
export function frameFromRender(obj) {
  const list = obj?.result?.frames || obj?.frames || []
  const f = list.map((x) => ({ frame: Number(x.frame), path: String(x.path || '') })).filter((x) => x.path).sort((a, b) => a.frame - b.frame)[0]
  return f || null
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/**
 * 读 PNG 的像素尺寸：只解析文件头，不解码整张图。
 * PNG 规范要求 IHDR 是第一个 chunk：偏移 8=长度、12=类型("IHDR")、16=width、20=height（大端）。
 * 非 PNG / 截断 / 字段为 0 → null（调用方据此报「尺寸未核对」而不是瞎猜）。
 */
export function pngSize(buf) {
  try {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || [])
    if (b.length < 24) return null
    for (let i = 0; i < PNG_SIGNATURE.length; i++) if (b[i] !== PNG_SIGNATURE[i]) return null
    if (b.toString('latin1', 12, 16) !== 'IHDR') return null
    const width = b.readUInt32BE(16)
    const height = b.readUInt32BE(20)
    if (!width || !height) return null
    return { width, height }
  } catch {
    return null
  }
}

/**
 * 请求尺寸 vs 实际尺寸 → warnings[]。
 * 一致 → []；不一致 → 一条「尺寸被夹取」说明（含两边数字，交付尺寸以实际为准）；
 * 读不到实际尺寸 → 一条「无法核对」说明（不假装通过）。
 */
export function sizeWarnings(requested, actual) {
  const reqW = Number(requested?.width)
  const reqH = Number(requested?.height)
  if (!actual || !Number.isFinite(actual.width) || !Number.isFinite(actual.height)) {
    return [`无法读取实际帧尺寸（请求 ${reqW}×${reqH}），交付尺寸未核对`]
  }
  if (reqW !== actual.width || reqH !== actual.height) {
    return [`尺寸被夹取：请求 ${reqW}×${reqH}，实际 ${actual.width}×${actual.height}（交付尺寸由 CLI 决定）`]
  }
  return []
}

function runSelftest() {
  let passed = 0
  let failed = 0
  const ok = (cond, name, detail = '') => {
    if (cond) { passed++; console.log('  ok - ' + name) }
    else { failed++; console.error(`  ✗ ${name}${detail ? ': ' + detail : ''}`) }
  }
  console.log('# render 输出解析')
  ok(frameFromRender({ frames: [{ frame: 0, path: '/a/0.png' }] })?.path === '/a/0.png', 'frames 外壳')
  ok(frameFromRender({ result: { frames: [{ frame: 0, path: '/b/0.png' }] } })?.path === '/b/0.png', 'result.frames 外壳')
  ok(frameFromRender({ frames: [{ frame: 2, path: '/a/2.png' }, { frame: 0, path: '/a/0.png' }] })?.frame === 0, '取最小帧号')
  ok(frameFromRender({}) === null, '空输出 → null')

  console.log('# pngSize（手工构造最小 PNG 头，不读真文件）')
  /** 只造到 IHDR 为止（签名 8 + 长度 4 + 类型 4 + w/h 8 + bitDepth/colorType…），够解析尺寸。 */
  const pngHeader = (w, h) => {
    const b = Buffer.alloc(33)
    Buffer.from(PNG_SIGNATURE).copy(b, 0)
    b.writeUInt32BE(13, 8)          // IHDR data length
    b.write('IHDR', 12, 'latin1')   // chunk type
    b.writeUInt32BE(w, 16)
    b.writeUInt32BE(h, 20)
    b[24] = 8                        // bit depth
    b[25] = 6                        // color type (RGBA)
    return b
  }
  const p2048 = pngSize(pngHeader(2048, 1152))
  ok(p2048?.width === 2048 && p2048?.height === 1152, '2048×1152', JSON.stringify(p2048))
  const p1024 = pngSize(pngHeader(1024, 576))
  ok(p1024?.width === 1024 && p1024?.height === 576, '1024×576', JSON.stringify(p1024))
  ok(pngSize(pngHeader(1344, 768))?.width === 1344, '1344 宽')
  ok(pngSize(pngHeader(2048, 1152).subarray(0, 20)) === null, '截断到 20 字节 → null')
  const notPng = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  ok(pngSize(notPng) === null, 'JPEG 头 → null')
  ok(pngSize(Buffer.alloc(0)) === null, '空 Buffer → null')
  ok(pngSize(null) === null && pngSize(undefined) === null, 'null/undefined → null')
  ok(pngSize(pngHeader(0, 100)) === null, '宽 0 → null')

  console.log('# 尺寸对账（requested vs actual）')
  ok(sizeWarnings({ width: 2048, height: 1152 }, { width: 2048, height: 1152 }).length === 0, '一致 → 无 warning')
  const clampWarn = sizeWarnings({ width: 2048, height: 1152 }, { width: 1024, height: 576 })
  ok(clampWarn.length === 1, '夹取 → 1 条 warning', JSON.stringify(clampWarn))
  ok(clampWarn[0] === '尺寸被夹取：请求 2048×1152，实际 1024×576（交付尺寸由 CLI 决定）', '夹取文案逐字一致', clampWarn[0])
  ok(sizeWarnings({ width: 1344, height: 768 }, { width: 1344, height: 720 }).length === 1, '只差一边也算夹取')
  const noSize = sizeWarnings({ width: 2048, height: 1152 }, null)
  ok(noSize.length === 1 && /无法读取/.test(noSize[0]) && /2048×1152/.test(noSize[0]), '读不到尺寸 → 报未核对', noSize[0])

  console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}`)
  if (failed) process.exit(1)
}

function parseArgv(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) out[key] = true
    else { out[key] = next; i++ }
  }
  return out
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--selftest')) return runSelftest()
  const args = parseArgv(argv)
  if (!args.project) {
    console.error('用法：node scripts/blockout-still.mjs --project <topview 工程> [--camera cam-staging] [--width 1344] [--height 768] [--out <file.png>]')
    process.exit(2)
  }
  if (!existsSync(args.project)) {
    console.error(`找不到工程：${args.project}`)
    process.exit(2)
  }
  let cli
  try { cli = requireTopviewCli().path } catch (e) { console.error(e.message); process.exit(2) }
  const width = Number(args.width || 1344)
  const height = Number(args.height || 768)
  const cameraNodeId = String(args.camera || 'cam-staging')
  const tmp = join(tmpdir(), `blockout-still-${Date.now()}.json`)
  writeFileSync(tmp, JSON.stringify({ frames: [0], width, height, cameraNodeId }))
  const r = spawnSync(cli, ['render', args.project, tmp], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (r.error) {
    console.error(`render 无法执行：${r.error.message}（topview-3d-cli 是否已安装？）`)
    process.exit(1)
  }
  let j
  try { j = JSON.parse((r.stdout || '').trim()) } catch {
    console.error(`render 输出不是 JSON：${(r.stdout || '').slice(0, 300)}${(r.stderr || '').slice(0, 300)}`)
    process.exit(1)
  }
  if (!j.ok) {
    console.error(`render 失败：${j.code} ${j.error || ''}`)
    process.exit(1)
  }
  const frame = frameFromRender(j)
  if (!frame) {
    console.error('render 没有返回帧路径')
    process.exit(1)
  }
  // 交付尺寸对账：CLI 会静默夹取，必须读回实际像素尺寸再决定说什么。
  // 以 CLI 落盘的源帧为准（--out 只是拷贝，尺寸不会变）。
  const requested = { width, height }
  let actual = null
  try { actual = pngSize(readFileSync(frame.path)) } catch { actual = null }
  const warnings = sizeWarnings(requested, actual)
  for (const w of warnings) console.error(`⚠ ${w}`)
  let out = frame.path
  if (args.out) {
    out = resolve(String(args.out))
    copyFileSync(frame.path, out)
  }
  const full = spawnSync(cli, ['document', 'get', args.project], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  let doc = null
  try { doc = JSON.parse((full.stdout || '').trim()) } catch { doc = null }
  console.log(JSON.stringify({ ok: true, cameraNodeId, frames: [frame.frame], path: out, source: frame.path, requested, actual, warnings, sceneSequence: j.sceneSequence ?? null, documentSha256: doc ? documentFingerprint(doc) : '' }, null, 2))
}

if (import.meta.url === `file://${process.argv[1]}`) main()
