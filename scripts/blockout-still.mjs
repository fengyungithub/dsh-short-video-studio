/**
 * scripts/blockout-still.mjs — 渲「代表帧」（staging 定场单帧）
 *
 * 代表帧的用途：① 给片型 skill 做场景卡的 i2i 源；② 给人看"这间房长什么样"。
 * 它必须是**无人物、无文字**的 clean plate；机位是 `cam-staging`（本场主景别），
 * 不是某一镜的故事机位，也不是鸟瞰。
 *
 * 用法：
 *   node scripts/blockout-still.mjs --project .tmp-topview/lr \
 *     --camera cam-staging --width 1344 --height 768 --out /tmp/plate.png
 *
 *   # 自测（不调 CLI）
 *   node scripts/blockout-still.mjs --selftest
 */

import { existsSync, copyFileSync, writeFileSync } from 'node:fs'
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
  let out = frame.path
  if (args.out) {
    out = resolve(String(args.out))
    copyFileSync(frame.path, out)
  }
  const full = spawnSync(cli, ['document', 'get', args.project], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  let doc = null
  try { doc = JSON.parse((full.stdout || '').trim()) } catch { doc = null }
  console.log(JSON.stringify({ ok: true, cameraNodeId, frames: [frame.frame], path: out, source: frame.path, sceneSequence: j.sceneSequence ?? null, documentSha256: doc ? documentFingerprint(doc) : '' }, null, 2))
}

if (import.meta.url === `file://${process.argv[1]}`) main()
