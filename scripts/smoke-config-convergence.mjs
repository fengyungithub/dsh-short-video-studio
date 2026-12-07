process.env.DSH_SVS_SKILL_INSTALL = 'off'
/**
 * scripts/smoke-config-convergence.mjs — 项目级硬配置（v1.23）契约冒烟。
 *
 * 覆盖：
 *  1) settings v3 形状 / 旧平铺键迁移 / 分镜模式进门域；
 *  2) 写入口：嵌套合并、旧别名 warning、非破坏（tier）与破坏（aspectRatio / delivery / subtitles）语义；
 *  3) 能力面：工具 schema 不再暴露 tier / mode / ref_variant / prompt_contract / characterCardVariant / maxSegmentSeconds；
 *  4) 单一读入口：generationProfileOf / promptContractOf / storyboardModeOf；
 *  5) gates.json 的 storyboard 声明（可选）能通过校验并生效。
 *
 * 用法：node scripts/smoke-config-convergence.mjs
 */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'svs-config-conv-home-'))
process.env.HOME = HOME
process.env.DSH_SVS_CONFIG = join(HOME, 'config.json')
process.env.DSH_SVS_SKILL_REFRESH = 'off'
process.env.DSH_SVS_CONFIG_GATE = 'off'

const { _internals } = await import('../lib/index.js')
const {
  applyProjectConfig, normalizeSettings, generationProfileOf, promptContractOf,
  storyboardModeOf, makeTools, resolveGatePlan, validateGatesDeclaration,
  SETTINGS_SCHEMA_VERSION, STORYBOARD_MODES,
} = _internals

let pass = 0
let fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}
const eq = (name, got, want) => ok(name, String(got) === String(want), `期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`)

const root = mkdtempSync(join(tmpdir(), 'svs-config-conv-root-'))
const sid = 's-convergence'
mkdirSync(join(root, 'canvas', sid), { recursive: true })

// ---------------------------------------------------------------- 1. 形状与迁移
console.log('[1] settings v3 形状 / 迁移')
{
  const s = normalizeSettings({})
  eq('schemaVersion', s.schemaVersion, SETTINGS_SCHEMA_VERSION)
  eq('image.tier 默认 balanced', s.image.tier, 'balanced')
  eq('image.canvas 默认 follow-tier', s.image.canvas, 'follow-tier')
  eq('video.tier 默认 balanced', s.video.tier, 'balanced')
  eq('video.delivery 默认 native', s.video.delivery, 'native')
  eq('video.subtitles 默认 none', s.video.subtitles, 'none')
  eq('video.promptContract 默认空（按形状兜底）', s.video.promptContract, '')
  eq('旧键 imageTier 不存在', s.imageTier, undefined)
  eq('旧键 mode 不存在', s.mode, undefined)
  eq('旧键 storyboardMode 不存在', s.storyboardMode, undefined)
  eq('characterCardVariant 已删除', s.characterCardVariant, undefined)
  eq('maxSegmentSeconds 已删除', s.maxSegmentSeconds, undefined)

  const old = normalizeSettings({
    mode: 'fast',
    imageTier: 'quality',
    imageCanvas: 'area:9000000',
    delivery: 'upscale2k',
    subtitles: 'burned-in',
    promptContract: 'minimax-h3-i2va',
    characterCardVariant: 'three',
    maxSegmentSeconds: 30,
    storyboardMode: 'pencil',
  })
  eq('mode → video.tier', old.video.tier, 'fast')
  eq('imageTier → image.tier', old.image.tier, 'quality')
  eq('imageCanvas → image.canvas', old.image.canvas, 'area:9000000')
  eq('delivery → video.delivery', old.video.delivery, 'upscale2k')
  eq('subtitles → video.subtitles', old.video.subtitles, 'burned-in')
  eq('promptContract → video.promptContract', old.video.promptContract, 'minimax-h3-i2va')
  eq('storyboardMode → gates.storyboard（manual）', `${old.gates.storyboard.mode}/${old.gates.storyboard.manual}`, 'pencil/true')
  eq('用户手动分镜模式优先级最高', storyboardModeOf({ settings: old }), 'pencil')

  // 嵌套优先于旧键（迁移期两套都在时，以新结构为准）
  const both = normalizeSettings({ mode: 'fast', video: { tier: 'quality' } })
  eq('video.tier 优先于旧 mode', both.video.tier, 'quality')

  // 非法值回落
  const bad = normalizeSettings({ image: { tier: 'ultra' }, video: { delivery: 'wat', subtitles: 'yes' }, imageCanvas: 'bad' })
  eq('非法 image.tier 回落 balanced', bad.image.tier, 'balanced')
  eq('非法 delivery 回落 native', bad.video.delivery, 'native')
  eq('非法 subtitles 回落 none', bad.video.subtitles, 'none')
  eq('非法 image.canvas 回落 follow-tier', bad.image.canvas, 'follow-tier')
}

// ---------------------------------------------------------------- 2. 写入口
console.log('[2] applyProjectConfig：嵌套合并 / 别名 / 破坏性语义')
{
  const r1 = await applyProjectConfig(root, sid, {
    image: { tier: 'fast' },
    video: { tier: 'fast', delivery: 'native', subtitles: 'none' },
  }, { source: 'agent' })
  ok('首次写入 ok', r1.ok === true, r1.error)
  const p1 = r1 // returned fields only; read again through get_state tool below
  const st1 = await makeTools().find((t) => t.name === 'canvas_get_state').execute({ sessionId: sid }, { agent: { id: sid, session: { id: sid, meta: { cwd: root } } } })
  eq('image.tier 写入', st1.settings.image.tier, 'fast')
  eq('video.tier 写入', st1.settings.video.tier, 'fast')
  eq('breakingRev 未因 tier 提升', st1.settings.breakingRev, 0)
  const revAfterTier = st1.settings.rev

  // 嵌套合并：只改 video.tier，不丢 video.delivery/subtitles
  await applyProjectConfig(root, sid, { video: { tier: 'quality' } }, { source: 'agent' })
  const st2 = await makeTools().find((t) => t.name === 'canvas_get_state').execute({ sessionId: sid }, { agent: { id: sid, session: { id: sid, meta: { cwd: root } } } })
  eq('嵌套合并保留 delivery', st2.settings.video.delivery, 'native')
  eq('嵌套合并保留 subtitles', st2.settings.video.subtitles, 'none')
  ok('tier 变更只增 rev', st2.settings.rev > revAfterTier, `${st2.settings.rev} vs ${revAfterTier}`)
  eq('tier 变更不提升 breakingRev', st2.settings.breakingRev, 0)

  // 破坏性字段
  await applyProjectConfig(root, sid, { video: { delivery: 'upscale2k' } }, { source: 'user' })
  let stx = await makeTools().find((t) => t.name === 'canvas_get_state').execute({ sessionId: sid }, { agent: { id: sid, session: { id: sid, meta: { cwd: root } } } })
  ok('delivery 变更提升 breakingRev', stx.settings.breakingRev === stx.settings.rev, `${stx.settings.breakingRev} vs ${stx.settings.rev}`)
  await applyProjectConfig(root, sid, { aspectRatio: '9:16' }, { source: 'user' })
  stx = await makeTools().find((t) => t.name === 'canvas_get_state').execute({ sessionId: sid }, { agent: { id: sid, session: { id: sid, meta: { cwd: root } } } })
  ok('aspectRatio 变更提升 breakingRev', stx.settings.breakingRev === stx.settings.rev)

  // 旧别名：mode 仍可写（HTTP / 旧调用方），但给改名 warning 且落到 video.tier
  const r5 = await applyProjectConfig(root, sid, { mode: 'balanced' }, { source: 'user' })
  ok('旧 mode 写入口未关闭（兼容）', r5.ok === true, r5.error)
  ok('旧 mode 给出改名 warning', (r5.warnings || []).some((w) => w.includes('已改名')), JSON.stringify(r5.warnings))
  const st5 = await makeTools().find((t) => t.name === 'canvas_get_state').execute({ sessionId: sid }, { agent: { id: sid, session: { id: sid, meta: { cwd: root } } } })
  eq('旧 mode 落到 video.tier', st5.settings.video.tier, 'balanced')

  // 分镜模式：写门域 + 用户覆盖
  await applyProjectConfig(root, sid, { storyboardMode: 'blockout3d' }, { source: 'user' })
  const st6 = await makeTools().find((t) => t.name === 'canvas_get_state').execute({ sessionId: sid }, { agent: { id: sid, session: { id: sid, meta: { cwd: root } } } })
  eq('storyboardMode → gates.storyboard.mode', st6.settings.gates.storyboard.mode, 'blockout3d')
  eq('storyboardMode 标 manual', st6.settings.gates.storyboard.manual, true)
  eq('gates 解析结果同源', st6.gates.storyboard.mode, 'blockout3d')
  await applyProjectConfig(root, sid, { storyboardMode: 'text' }, { source: 'user' })
  eq('可改回 text', storyboardModeOf({ settings: (await makeTools().find((t) => t.name === 'canvas_get_state').execute({ sessionId: sid }, { agent: { id: sid, session: { id: sid, meta: { cwd: root } } } })).settings }), 'text')
}

// ---------------------------------------------------------------- 3. 能力面
console.log('[3] 能力面不再暴露档位 / 形态 / 契约')
{
  const tools = makeTools()
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  const props = (n) => Object.keys(byName[n]?.parameters?.properties || {})
  const mustNot = ['comfy_generate_image', 'comfy_generate_image_request', 'comfy_generate_video', 'comfy_render',
    'video_upscale', 'video_regenerate', 'video_refine', 'video_interpolate', 'check_shot_plan']
  for (const n of mustNot) {
    const has = (k) => props(n).includes(k)
    ok(`${n} 无 tier`, !has('tier'))
    ok(`${n} 无 mode`, !has('mode'))
    ok(`${n} 无 ref_variant`, !has('ref_variant'))
    ok(`${n} 无 prompt_contract`, !has('prompt_contract'))
  }
  const st = props('canvas_set_state')
  ok('canvas_set_state 暴露 image / video 域', st.includes('image') && st.includes('video'))
  ok('canvas_set_state 不再有 characterCardVariant', !st.includes('characterCardVariant'))
  ok('canvas_set_state 不再有 maxSegmentSeconds', !st.includes('maxSegmentSeconds'))
  ok('canvas_set_state 不再有 mode', !st.includes('mode'))
  ok('canvas_set_state 保留 storyboardMode（写门域）', st.includes('storyboardMode'))
}

// ---------------------------------------------------------------- 4. 单一读入口
console.log('[4] generationProfileOf / promptContractOf / storyboardModeOf')
{
  const prof = generationProfileOf({ settings: { image: { tier: 'quality' }, video: { tier: 'fast', delivery: 'upscale2k' } } })
  eq('profile.image.tier', prof.image.tier, 'quality')
  eq('profile.video.tier', prof.video.tier, 'fast')
  eq('profile.video.delivery', prof.video.delivery, 'upscale2k')

  eq('契约：项目声明优先', promptContractOf({ settings: { video: { promptContract: 'free' } } }, 'r2v'), 'free')
  eq('契约：r2v 缺省六段式', promptContractOf({ settings: {} }, 'r2v'), 'minimax-h3-ref2va')
  eq('契约：i2v 缺省三段式', promptContractOf({ settings: {} }, 'i2v'), 'minimax-h3-i2va')
  eq('契约：旧顶层 promptContract 兼容', promptContractOf({ settings: { promptContract: 'free' } }, 'r2v'), 'free')

  const declared = { settings: { gates: { sources: [{ id: 'skill:x', gates: { h3: { on: true } }, storyboard: { mode: 'pencil' } }] } } }
  eq('skill 声明分镜模式生效', storyboardModeOf(declared), 'pencil')
  const manualWins = { settings: { gates: { sources: [{ id: 'skill:x', gates: { h3: { on: true } }, storyboard: { mode: 'pencil' } }], storyboard: { mode: 'text', manual: true, source: 'user' } } } }
  eq('用户覆盖压过 skill 声明', storyboardModeOf(manualWins), 'text')
}

// ---------------------------------------------------------------- 5. gates.json storyboard 声明
console.log('[5] gates.json 可选 storyboard 声明')
{
  const good = validateGatesDeclaration({ schemaVersion: 1, gates: { h3: { on: true } }, storyboard: { mode: 'blockout3d' }, reason: '测试' })
  ok('合法 storyboard 通过校验', good.ok === true, good.error)
  eq('返回 storyboard.mode', good.storyboard?.mode, 'blockout3d')
  const bad = validateGatesDeclaration({ schemaVersion: 1, gates: { h3: { on: true } }, storyboard: { mode: '3d' }, reason: '测试' })
  ok('非法 storyboard.mode 被拒', bad.ok === false)
  const sid2 = 's-convergence-decl'
  mkdirSync(join(root, 'canvas', sid2), { recursive: true })
  const r = await applyProjectConfig(root, sid2, {
    gatePlan: { schemaVersion: 1, gates: { h3: { on: true } }, storyboard: { mode: 'pencil' }, reason: '内联声明测试' },
  }, { source: 'agent' })
  ok('gatePlan 带 storyboard 可采纳', r.ok === true, r.error)
  const st = await makeTools().find((t) => t.name === 'canvas_get_state').execute({ sessionId: sid2 }, { agent: { id: sid2, session: { id: sid2, meta: { cwd: root } } } })
  eq('声明写进 sources', st.gates.sources.find((x) => x.id === 'inline')?.storyboard?.mode, 'pencil')
  eq('解析值来自声明', st.gates.storyboard.mode, 'pencil')
  ok('STORYBOARD_MODES 词汇表', STORYBOARD_MODES.join(',') === 'text,pencil,blockout3d')
}

rmSync(root, { recursive: true, force: true })
rmSync(HOME, { recursive: true, force: true })
console.log(`\n${fail ? '✗' : '✓'} ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
