/**
 * lib/topview.js — Topview 依赖解析（CLI + director-cli）
 *
 * 背景：`topview-3d-cli` 是 Python 包，官方推荐装到共享环境
 * `~/.local/share/topview-3d-cli/venv/`（macOS/Linux）；它**不在 PATH 上**时
 * 插件脚本必须能自己找到。相机运镜还需要 checkout 里的 Node `bake`
 * （`editor/packages/director-cli/cli.mjs`），pip 包不含它。
 *
 * 解析顺序（CLI）：
 *   1. `TOPVIEW_CLI`（显式；指向不存在的文件会报错，不静默回退）
 *   2. `PATH` 上的 `topview-3d-cli`
 *   3. 共享安装：`$XDG_DATA_HOME|~/.local/share/topview-3d-cli/venv/bin/`
 *   4. 本仓库开发回退：`<repo>/.tmp-topview/venv/bin/`
 *
 * 解析顺序（director-cli / bake）：
 *   1. `TOPVIEW_DIRECTOR_CLI`
 *   2. 本仓库开发回退：`<repo>/.tmp-topview/topview-3d-builder-main/editor/packages/director-cli/cli.mjs`
 *
 * 纯解析函数不执行命令；`topview-doctor.mjs` 负责打印与 doctor 检查。
 */

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

export const TOPVIEW_INSTALL_HINT = [
  '安装 Topview（完整 checkout，含 Node bake/Studio）：',
  '  git clone https://github.com/topviewai/topview-3d-builder ~/tools/topview-3d-builder',
  '  cd ~/tools/topview-3d-builder && ./scripts/install.sh',
  '  # 共享 CLI 默认在 ~/.local/share/topview-3d-cli/venv/bin/topview-3d-cli（不在 PATH）',
  '  export TOPVIEW_CLI="$HOME/.local/share/topview-3d-cli/venv/bin/topview-3d-cli"',
  '  export TOPVIEW_DIRECTOR_CLI="$HOME/tools/topview-3d-builder/editor/packages/director-cli/cli.mjs"',
  '  # 或把 CLI 软链到已在 PATH 的目录：ln -s "$TOPVIEW_CLI" ~/.local/bin/topview-3d-cli',
  '检查：npm run topview:doctor',
].join('\n')

function pathSeparator(platform) {
  return platform === 'win32' ? ';' : ':'
}

function cliExe(platform) {
  return platform === 'win32' ? 'topview-3d-cli.exe' : 'topview-3d-cli'
}

/** 按优先级列出 CLI 候选（只列，不检查存在性）。 */
export function topviewCandidates(opts = {}) {
  const env = opts.env || process.env
  const home = opts.home || homedir()
  const platform = opts.platform || process.platform
  const repoRoot = opts.repoRoot || resolve(import.meta.dirname || '.', '..')
  const exe = cliExe(platform)
  const out = []
  if (env.TOPVIEW_CLI) out.push({ source: 'env:TOPVIEW_CLI', path: env.TOPVIEW_CLI })
  for (const dir of String(env.PATH || '').split(pathSeparator(platform))) {
    if (dir) out.push({ source: 'PATH', path: join(dir, exe) })
  }
  if (platform === 'win32') {
    if (env.LOCALAPPDATA) out.push({ source: 'shared', path: join(env.LOCALAPPDATA, 'topview-3d-cli', 'venv', 'Scripts', 'topview-3d-cli.exe') })
  } else {
    const dataHome = env.XDG_DATA_HOME || join(home, '.local', 'share')
    out.push({ source: 'shared', path: join(dataHome, 'topview-3d-cli', 'venv', 'bin', exe) })
  }
  out.push({ source: 'repo:.tmp-topview', path: join(repoRoot, '.tmp-topview', 'venv', 'bin', exe) })
  return out
}

/** 解析 CLI；返回 { path, source } 或 null。显式 env 指向不存在文件时抛错。 */
export function resolveTopviewCli(opts = {}) {
  const candidates = topviewCandidates(opts)
  const envHit = candidates.find((c) => c.source === 'env:TOPVIEW_CLI')
  if (envHit && !existsSync(envHit.path)) {
    throw new Error(`TOPVIEW_CLI 指向的文件不存在：${envHit.path}`)
  }
  const hit = candidates.find((c) => existsSync(c.path))
  return hit ? { path: hit.path, source: hit.source } : null
}

/** 解析 director-cli（相机 bake）；返回 { path, source } 或 null。 */
export function resolveDirectorCli(opts = {}) {
  const env = opts.env || process.env
  const repoRoot = opts.repoRoot || resolve(import.meta.dirname || '.', '..')
  if (env.TOPVIEW_DIRECTOR_CLI) {
    if (!existsSync(env.TOPVIEW_DIRECTOR_CLI)) throw new Error(`TOPVIEW_DIRECTOR_CLI 指向的文件不存在：${env.TOPVIEW_DIRECTOR_CLI}`)
    return { path: env.TOPVIEW_DIRECTOR_CLI, source: 'env:TOPVIEW_DIRECTOR_CLI' }
  }
  const repo = join(repoRoot, '.tmp-topview', 'topview-3d-builder-main', 'editor', 'packages', 'director-cli', 'cli.mjs')
  if (existsSync(repo)) return { path: repo, source: 'repo:.tmp-topview' }
  return null
}

/** 需要 CLI 的脚本用这个：找不到就抛带安装说明的错误。 */
export function requireTopviewCli(opts = {}) {
  const hit = resolveTopviewCli(opts)
  if (!hit) throw new Error(`找不到 topview-3d-cli。\n${TOPVIEW_INSTALL_HINT}`)
  return hit
}

/** 需要 bake 的脚本用这个。 */
export function requireDirectorCli(opts = {}) {
  const hit = resolveDirectorCli(opts)
  if (!hit) throw new Error(`找不到 director-cli（相机 bake）。\n${TOPVIEW_INSTALL_HINT}`)
  return hit
}
