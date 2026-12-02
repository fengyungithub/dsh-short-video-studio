/**
 * scripts/smoke-skill-sync.mjs —— 自带 skill 同步开关（skillSync）
 *
 * 为什么要有这个开关：插件从**仓库工作树**加载时（开发态），每次重启都会把仓库里的
 * skills 推到 ~/.dsh/skills；之后继续改仓库 skill，下次启动就撞上「你改过，本次未覆盖」，
 * 既刷屏又让开发中的 skill 永远不同步。
 *
 * 判定优先级：DSH_SVS_SKILL_INSTALL=off > DSH_SVS_SKILL_SYNC > cfg.skillSync > 默认 on
 *   默认 = 同步；auto = 显式选择「仓库工作树（有 .git）不同步、安装态同步」。
 */

const { _internals } = await import('../lib/index.js')
const decide = _internals.skillSyncDecision
const { join } = await import('node:path')
const { existsSync, readdirSync, readFileSync } = await import('node:fs')
const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
const { tmpdir } = await import('node:os')
const { dirname } = await import('node:path')
const { fileURLToPath } = await import('node:url')
const root = join(dirname(fileURLToPath(import.meta.url)), '..')

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; return true }
  fail++
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`)
  return false
}

const SAVE = {
  install: process.env.DSH_SVS_SKILL_INSTALL,
  sync: process.env.DSH_SVS_SKILL_SYNC,
}
const restore = () => {
  for (const [k, v] of [['DSH_SVS_SKILL_INSTALL', SAVE.install], ['DSH_SVS_SKILL_SYNC', SAVE.sync]]) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}

console.log('[1] 默认策略：同步')
{
  ok('_internals 暴露了判定函数', typeof decide === 'function')
  const isRepo = existsSync(join(process.cwd(), '.git'))
  const d = decide()
  ok('未设置时默认同步（开发态也一样）', d.sync === true, d.reason)
  ok('原因写明是默认', /默认同步/.test(d.reason), d.reason)
  // auto 仍然保留，作为「按加载方式」的显式选择
  process.env.DSH_SVS_SKILL_SYNC = 'auto'
  const a = decide()
  ok('显式 auto：开发态不同步 / 安装态同步', a.sync === !isRepo, a.reason)
  delete process.env.DSH_SVS_SKILL_SYNC
}

console.log('[2] 显式开关')
{
  process.env.DSH_SVS_SKILL_SYNC = 'on'
  ok('=on 强制同步', decide().sync === true)
  process.env.DSH_SVS_SKILL_SYNC = 'always'
  ok('=always 同义', decide().sync === true)
  process.env.DSH_SVS_SKILL_SYNC = 'off'
  ok('=off 强制不同步', decide().sync === false)
  process.env.DSH_SVS_SKILL_SYNC = '0'
  ok('=0 同义', decide().sync === false)
  process.env.DSH_SVS_SKILL_SYNC = '很奇怪的值'
  ok('非法值回落到默认同步（不静默当成 off）', decide().sync === true, decide().reason)
}

console.log('[3] 老开关仍然最优先')
{
  process.env.DSH_SVS_SKILL_SYNC = 'on'
  process.env.DSH_SVS_SKILL_INSTALL = 'off'
  ok('DSH_SVS_SKILL_INSTALL=off 压过 skillSync=on', decide().sync === false)
  delete process.env.DSH_SVS_SKILL_INSTALL
}

console.log('[4] 配置文件 cfg.skillSync 生效')
{
  delete process.env.DSH_SVS_SKILL_SYNC
  // 用独立配置 + 重新加载模块来验证（模块级 _cfg 在 import 时读取）
  const dir = mkdtempSync(join(tmpdir(), 'svs-skillsync-'))
  const cfgFile = join(dir, 'cfg.json')
  writeFileSync(cfgFile, JSON.stringify({ skillSync: 'on' }))
  process.env.DSH_SVS_CONFIG = cfgFile
  const mod = await import(`../lib/index.js?v=${Date.now()}`)
  ok('cfg.skillSync=on → 同步', mod._internals.skillSyncDecision().sync === true,
    mod._internals.skillSyncDecision().reason)
  writeFileSync(cfgFile, JSON.stringify({ skillSync: 'off' }))
  const mod2 = await import(`../lib/index.js?v=${Date.now() + 1}`)
  ok('cfg.skillSync=off → 不同步', mod2._internals.skillSyncDecision().sync === false)
  delete process.env.DSH_SVS_CONFIG
}


console.log('[5] 端到端：apply() 按策略写 / 不写 ~/.dsh/skills（HOME 指到临时目录）')
{
  // 把 HOME 指到临时目录，apply() 时若同步就会在那里建 .dsh/skills
  const dir = mkdtempSync(join(tmpdir(), 'svs-home-'))
  const SAVE_HOME = process.env.HOME
  const runApply = async (envValue) => {
    process.env.HOME = dir
    if (envValue === null) delete process.env.DSH_SVS_SKILL_SYNC
    else process.env.DSH_SVS_SKILL_SYNC = envValue
    delete process.env.DSH_SVS_SKILL_INSTALL
    process.env.DSH_SVS_SKILL_QUIET = 'on'   // 别让「跳过同步」的提示刷测试输出
    const mod = await import(`../lib/index.js?v=${Math.random()}`)
    const reg = []
    mod.apply({
      webServer: { register: () => () => {} },
      tools: { register: (t) => { reg.push(t); return () => {} } },
      systemPrompt: { section: () => () => {} },
      workspaceRegistry: { get: () => undefined, list: () => [] },
      on: () => () => {},
      effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
    })
    return { skillsDir: join(dir, '.dsh', 'skills'), tools: reg.length }
  }

  const off = await runApply('off')
  ok('DSH_SVS_SKILL_SYNC=off：apply() 不建 ~/.dsh/skills', !existsSync(off.skillsDir))
  ok('  但工具照常注册（跳过同步不影响插件本体）', off.tools > 20, String(off.tools))

  const def = await runApply(null)
  ok('未设置：apply() 默认同步（会装 skills）', existsSync(def.skillsDir))
  ok('  默认同步后副本数 = <包>/skills 的目录数',
    existsSync(def.skillsDir) && readdirSync(def.skillsDir).length === readdirSync(join(root, 'skills'), { withFileTypes: true }).filter((d) => d.isDirectory()).length)

  const on = await runApply('on')
  ok('DSH_SVS_SKILL_SYNC=on：apply() 会装 skills', existsSync(on.skillsDir))
  const installed = existsSync(on.skillsDir) ? (await import('node:fs')).readdirSync(on.skillsDir) : []
  // v1.21：自带 skill 换成 shuohao 管线 + skill-dryrun-debugger（见 skills/FORK.md）。
  // 断言改为「装出来的就是 <包>/skills/ 里的目录集合」，与具体名字解耦——换 skill 不该改这条测试。
  {
    const src = readdirSync(join(root, 'skills'), { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name).sort()
    const got = [...installed].sort()
    ok('  装出来的 = <包>/skills/ 的目录集合', JSON.stringify(got) === JSON.stringify(src), `期望 ${src.join(',')} / 实得 ${got.join(',')}`)
    const sb = join(on.skillsDir, 'novel-storyboard')
    ok('  副本里有 canvas.json（画布投影契约）', existsSync(join(sb, 'canvas.json')))
    ok('  副本里有 plan.mjs（确定性 plan 生成器）', existsSync(join(sb, 'scripts', 'plan.mjs')))
    ok('  副本 SKILL.md 含画布步骤（不是旧版附录）', readFileSync(join(sb, 'SKILL.md'), 'utf8').includes('canvas_apply'))
  }

  process.env.HOME = SAVE_HOME
  delete process.env.DSH_SVS_SKILL_QUIET
}

restore()
console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
