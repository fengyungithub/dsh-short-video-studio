/**
 * scripts/topview-doctor.mjs — 打印 Topview 依赖解析结果并跑官方 doctor
 *
 * 用法：
 *   npm run topview:doctor
 *   npm run topview:doctor -- --json
 *   node scripts/topview-doctor.mjs --selftest
 *
 * 解析顺序见 lib/topview.js：TOPVIEW_CLI → PATH → ~/.local/share/... → 仓库 .tmp-topview；
 * 相机 bake 另需 TOPVIEW_DIRECTOR_CLI（checkout 的 editor/packages/director-cli/cli.mjs）。
 */

import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  resolveTopviewCli, resolveDirectorCli, requireTopviewCli, TOPVIEW_INSTALL_HINT,
} from '../lib/topview.js'

function runSelftest() {
  let passed = 0
  let failed = 0
  const ok = (cond, name, detail = '') => {
    if (cond) { passed++; console.log('  ok - ' + name) }
    else { failed++; console.error(`  ✗ ${name}${detail ? ': ' + detail : ''}`) }
  }
  const root = mkdtempSync(join(tmpdir(), 'svs-topview-resolve-'))
  const bin = join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  const exe = join(bin, 'topview-3d-cli')
  writeFileSync(exe, '#!/bin/sh\n')
  chmodSync(exe, 0o755)
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })

  console.log('# CLI 解析')
  ok(resolveTopviewCli({ env: { PATH: bin }, home, repoRoot: root, platform: 'darwin' })?.source === 'PATH', 'PATH 命中')
  ok(resolveTopviewCli({ env: { PATH: '', TOPVIEW_CLI: exe }, home, repoRoot: root, platform: 'darwin' })?.source === 'env:TOPVIEW_CLI', 'TOPVIEW_CLI 优先')
  let threw = false
  try { resolveTopviewCli({ env: { PATH: '', TOPVIEW_CLI: join(root, 'nope') }, home, repoRoot: root, platform: 'darwin' }) } catch { threw = true }
  ok(threw, 'TOPVIEW_CLI 指向不存在 → 抛错')
  const shared = join(home, '.local', 'share', 'topview-3d-cli', 'venv', 'bin', 'topview-3d-cli')
  mkdirSync(join(shared, '..'), { recursive: true })
  writeFileSync(shared, '')
  ok(resolveTopviewCli({ env: { PATH: '' }, home, repoRoot: root, platform: 'darwin' })?.source === 'shared', '共享安装目录命中')
  const repoExe = join(root, '.tmp-topview', 'venv', 'bin', 'topview-3d-cli')
  mkdirSync(join(repoExe, '..'), { recursive: true })
  writeFileSync(repoExe, '')
  rmSync(join(shared, '..'), { recursive: true, force: true })
  ok(resolveTopviewCli({ env: { PATH: '' }, home, repoRoot: root, platform: 'darwin' })?.source === 'repo:.tmp-topview', '仓库 .tmp-topview 回退')
  ok(!resolveTopviewCli({ env: { PATH: '' }, home: join(root, 'none'), repoRoot: join(root, 'none'), platform: 'darwin' }), '都没有 → null')
  threw = false
  try { requireTopviewCli({ env: { PATH: '' }, home: join(root, 'none'), repoRoot: join(root, 'none'), platform: 'darwin' }) } catch (e) { threw = /找不到 topview-3d-cli/.test(e.message) }
  ok(threw, 'requireTopviewCli 缺失 → 安装说明')

  console.log('# director-cli 解析')
  const director = join(root, '.tmp-topview', 'topview-3d-builder-main', 'editor', 'packages', 'director-cli', 'cli.mjs')
  mkdirSync(join(director, '..'), { recursive: true })
  writeFileSync(director, '')
  ok(resolveDirectorCli({ env: {}, repoRoot: root })?.source === 'repo:.tmp-topview', '仓库 director-cli 命中')
  ok(resolveDirectorCli({ env: { TOPVIEW_DIRECTOR_CLI: director }, repoRoot: join(root, 'none') })?.source === 'env:TOPVIEW_DIRECTOR_CLI', 'env 优先')
  threw = false
  try { resolveDirectorCli({ env: { TOPVIEW_DIRECTOR_CLI: join(root, 'nope') }, repoRoot: root }) } catch { threw = true }
  ok(threw, 'env 指向不存在 → 抛错')
  ok(!resolveDirectorCli({ env: {}, repoRoot: join(root, 'none') }), '都没有 → null')

  rmSync(root, { recursive: true, force: true })
  console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}`)
  if (failed) process.exit(1)
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--selftest')) return runSelftest()
  const json = argv.includes('--json')
  let cli = null
  let director = null
  try { cli = resolveTopviewCli() } catch (e) { console.error(e.message); process.exit(2) }
  try { director = resolveDirectorCli() } catch (e) { console.error(e.message); process.exit(2) }

  const out = { cli: cli || null, directorCli: director || null, doctor: null, error: '' }
  if (!cli) {
    out.error = '找不到 topview-3d-cli'
    if (json) console.log(JSON.stringify(out, null, 2))
    else console.error(TOPVIEW_INSTALL_HINT)
    process.exit(1)
  }
  const version = spawnSync(cli.path, ['--version'], { encoding: 'utf8' })
  const doc = spawnSync(cli.path, ['doctor', '--json'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  let doctor = null
  try { doctor = JSON.parse((doc.stdout || '').trim()) } catch { doctor = { ok: false, error: (doc.stderr || doc.stdout || '').slice(0, 300) } }
  out.version = (version.stdout || '').trim()
  out.doctor = doctor
  if (json) {
    console.log(JSON.stringify(out, null, 2))
  } else {
    console.log(`CLI:      ${cli.path}（${cli.source}）`)
    console.log(`版本:     ${out.version || '?'}`)
    console.log(`doctor:   ${doctor?.ok ? 'ok' : 'FAIL'}${doctor?.checkout ? ` · ${doctor.checkout}` : ''}`)
    for (const [k, v] of Object.entries(doctor?.checks || {})) {
      console.log(`  ${v.ok ? '✓' : '✗'} ${k}${v.version ? ` ${v.version}` : ''}${v.hint ? ` — ${v.hint}` : ''}`)
    }
    console.log(`director: ${director ? `${director.path}（${director.source}）` : '未找到（相机运镜 bake 不可用）'}`)
    if (!director) console.log(TOPVIEW_INSTALL_HINT)
  }
  if (!doctor?.ok) process.exitCode = 1
}

if (import.meta.url === `file://${process.argv[1]}`) main()
