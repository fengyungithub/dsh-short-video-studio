#!/usr/bin/env node
/**
 * scripts/sync-bundled-skills.mjs —— 手动把自带 skill 同步到 ~/.dsh/skills
 *
 * 为什么需要：开发态（packageRoot 有 .git）默认不自动同步；而画布投影契约依赖
 * skill 目录里的 canvas.json / plan.mjs。改完 skill 后跑一次本脚本即可让 Agent 看到新版。
 * 旧版安装戳（无 contentHash）会先备份到 ~/.dsh/skills/.backup/ 再升级。
 *
 * 用法：node scripts/sync-bundled-skills.mjs [--force]
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

process.env.DSH_SVS_SKILL_INSTALL = 'off' // 阻止 apply() 自动再同步一次
const { _internals } = await import('../lib/index.js')
const force = process.argv.includes('--force')
const bundle = join(import.meta.dirname, '..', 'skills')
if (!existsSync(bundle)) {
  console.error('找不到 skills 目录：' + bundle)
  process.exit(1)
}
const report = _internals.syncBundledSkills({
  srcRoot: bundle,
  dstRoot: join(homedir(), '.dsh', 'skills'),
  pluginVersion: _internals.readPluginVersion(),
  refresh: force ? 'force' : '',
})
const pick = (k) => (report[k] || []).length
console.log(`安装 ${pick('installed')} · 收编 ${pick('adopted')} · 刷新 ${pick('refreshed')} · 旧版升级 ${pick('legacyUpgraded')} · 补戳 ${pick('stamped')} · 未变 ${pick('upToDate')}`)
for (const x of report.adopted) console.log('  收编（补写版本戳）：' + x)
for (const x of report.legacyUpgraded) console.log('  旧版升级：' + x)
for (const x of report.keptUserEdited) console.log('  跳过（你改过）：' + x)
for (const x of report.conflicts) console.log('  冲突（同名非插件安装）：' + x)
for (const x of report.errors) console.log('  错误：' + x)
console.log('目标：' + join(homedir(), '.dsh', 'skills'))
