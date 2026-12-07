process.env.DSH_SVS_SKILL_INSTALL = 'off' // 测试隔离：不碰真实 ~/.dsh/skills（apply 时读取）
/**
 * 冒烟：项目配置卡（settings v2 + applyProjectConfig）
 * 覆盖：建卡 / rev / configured / 片型 flow 已移除（v1.21 决策 D1）/ groupOrder / 卡内容同步 / 乐观并发 /
 * fast+three 收敛 / canvas_set_state + canvas_get_state / 配置卡写保护。
 * 用法：node scripts/smoke-config-card.mjs
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'svs-config-home-'))
process.env.HOME = HOME
process.env.DSH_SVS_CONFIG = join(HOME, 'config.json')
process.env.DSH_SVS_SKILL_REFRESH = 'off'
process.env.DSH_SVS_CONFIG_GATE = 'off'

const { apply, _internals } = await import('../lib/index.js')
const { applyProjectConfig, normalizeSettings, inferFlow, renderConfigMarkdown, configCardId, findConfigCard } = _internals

let passed = 0
function ok(cond, name) {
  assert.ok(cond, name)
  passed++
  console.log('  ok -', name)
}

const root = mkdtempSync(join(tmpdir(), 'svs-config-card-'))
const sid = 's-config'
const canvasDir = join(root, 'canvas', sid)
mkdirSync(canvasDir, { recursive: true })
const projectPath = join(canvasDir, 'project.json')
const readProject = () => JSON.parse(readFileSync(projectPath, 'utf8'))

// ---- 0. 纯函数：规范化 / 推断 ----
console.log('# normalizeSettings / inferFlow')
{
  const s = normalizeSettings({})
  ok(s.configured === false, '缺省未配置')
  ok(s.flow === undefined, 'v1.21：settings 里不再有 flow 字段')
  // v1.22：shotGate 不再在 settings 里（门走 resolveGatePlan，基线是关）
  ok(s.shotGate === undefined, 'shotGate 不再是项目配置字段（门归 gates.json）')
  ok(s.image.tier === 'balanced', 'image.tier 缺省 balanced')
  ok(s.video.tier === 'balanced', 'video.tier 缺省 balanced')
  ok(s.schemaVersion === 3, 'schemaVersion=3')
  const s2 = normalizeSettings({ mode: 'fast', characterCardVariant: 'three', maxSegmentSeconds: 30 })
  ok(s2.video.tier === 'fast', '旧 mode 投影成 video.tier')
  ok(s2.characterCardVariant === undefined, 'characterCardVariant 已删除（ref_variant 废弃的连带）')
  ok(s2.maxSegmentSeconds === undefined, 'maxSegmentSeconds 已删除（死配置项）')
  // v1.21：inferFlow 已删除——不再按结构猜片型（那是最脏的一处推断）
  ok(typeof _internals.inferFlow === 'undefined', 'inferFlow 已删除（结构嗅探取消）')
  const md = renderConfigMarkdown(normalizeSettings({ aspectRatio: '9:16', configured: true, rev: 2 }))
  ok(md.includes('画幅') && md.includes('9:16') && md.includes('rev 2'), '配置卡正文含关键字段')
}

// ---- 1. 写入口：建卡 + rev ----
console.log('# applyProjectConfig')
{
  const r = await applyProjectConfig(root, sid, { aspectRatio: '9:16', video: { tier: 'balanced', subtitles: 'none' } }, { source: 'agent' })
  ok(r.ok && r.rev === 1, '首次写入 rev=1')
  ok(r.cardNodeId === configCardId(sid), '返回稳定配置卡 id')
  const p = readProject()
  ok(p.settings.configured === true, 'settings.configured=true')
  ok(p.settings.flow === undefined, 'settings 里没有 flow（已删除）')
  ok(!String(r.card?.content || '').includes('片型 flow'), '配置卡不再有「片型 flow」行')
  ok(p.settings.aspectRatio === '9:16', 'aspectRatio 写入')
  ok(Array.isArray(p.settings.groupOrder) && p.settings.groupOrder[0] === '项目配置', 'groupOrder 首位是项目配置')
  const card = findConfigCard(p)
  ok(card && card.kind === 'text', '配置卡是文本节点')
  ok(card.id === configCardId(sid), '配置卡 id 稳定')
  ok(card.params.configCard === true && card.params.configRev === 1, '卡上记录 configCard/configRev')
  ok(String(card.content).includes('| 画幅 | 9:16 |'), '卡正文与 settings 同步')
  ok(card.group === '项目配置', '卡分组=项目配置')
}

// ---- 2. 乐观并发 + rev/breakingRev ----
console.log('# 乐观并发 / rev')
{
  const r = await applyProjectConfig(root, sid, { aspectRatio: '16:9' }, { source: 'user', expectedRev: 1 })
  ok(r.rev === 2, '第二次写入 rev=2')
  ok(r.changed.includes('aspectRatio'), 'changed 含 aspectRatio')
  const p = readProject()
  ok(p.settings.breakingRev === 2, '破坏性字段变更提升 breakingRev')
  let conflict = null
  try {
    await applyProjectConfig(root, sid, { videoTier: 'fast' }, { source: 'user', expectedRev: 1 })
  } catch (e) { conflict = e }
  ok(conflict && conflict.code === 'CONFIG_REV_CONFLICT', 'expectedRev 不一致 → CONFIG_REV_CONFLICT')
}

// ---- 3. 旧平铺键迁移 / 嵌套合并（v1.23）----
console.log('# 旧键迁移 + 嵌套合并')
{
  const r = await applyProjectConfig(root, sid, { mode: 'fast' }, { source: 'agent' })
  const p = readProject()
  ok(p.settings.video.tier === 'fast', '旧 mode=fast 写进 video.tier')
  ok(p.settings.video.subtitles === 'none', '嵌套合并保留之前的 subtitles')
  ok(p.settings.video.delivery === 'native', '嵌套合并保留默认 delivery')
  ok((r.warnings || []).some((w) => w.includes('已改名')), '旧键给出改名 warning')
  // 嵌套写法优先级更高
  await applyProjectConfig(root, sid, { video: { tier: 'quality' } }, { source: 'agent' })
  ok(readProject().settings.video.tier === 'quality', 'video.tier 可写')
  // 分镜模式写门域，不再写顶层
  const sb = await applyProjectConfig(root, sid, { storyboardMode: 'pencil' }, { source: 'agent' })
  ok(readProject().settings.gates.storyboard.mode === 'pencil', 'storyboardMode 写进 gates.storyboard')
  ok(readProject().settings.gates.storyboard.manual === true, '用户分镜模式标 manual')
  ok(readProject().settings.storyboardMode === undefined, '顶层 storyboardMode 已删除')
  ok((sb.warnings || []).length === 0, '合法分镜模式不产生 warning')
}

// ---- 4. 工具面：canvas_set_state / canvas_get_state / 写保护 ----
console.log('# 工具面')
{
  const workspaceRegistry = {
    get: (id) => (String(id) === 'w' ? { id: 'w', path: root, sessionIds: [sid] } : undefined),
    list: () => [{ id: 'w', path: root, sessionIds: [sid] }],
    resolveByPath: async () => undefined,
  }
  const registered = []
  const hostCtx = {
    webServer: { register: () => () => {} },
    tools: { register: (t) => { registered.push(t); return () => {} }, get: () => undefined },
    systemPrompt: { section: () => () => {} },
    workspaceRegistry,
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
    on: () => () => {},
  }
  apply(hostCtx)
  const byName = Object.fromEntries(registered.map((t) => [t.name, t]))
  const exec = { agent: { id: sid } }

  const st = await byName.canvas_set_state.execute({ sessionId: sid, image: { tier: 'quality' } }, exec)
  ok(st.ok && st.rev >= 4, 'canvas_set_state 返回 rev')
  ok(st.cardNodeId === configCardId(sid), 'canvas_set_state 返回卡 id')

  const got = await byName.canvas_get_state.execute({ sessionId: sid }, exec)
  ok(got.configured === true && got.settings.image.tier === 'quality', 'canvas_get_state 读回嵌套字段')
  ok(got.rev === st.rev && got.cardNodeId === configCardId(sid), 'canvas_get_state 返回 rev/卡 id')

  // v1.21：写入入口是 canvas_put。配置卡由系统维护，直接写必须被拒。
  const blocked = await byName.canvas_put.execute({ sessionId: sid, nodes: [{ kind: 'text', title: 'x', content: 'x', nodeId: configCardId(sid) }] }, exec)
  ok(Boolean(blocked.nodes?.[0]?.error) || Boolean(blocked.error), 'canvas_put 拒绝直接写配置卡')
}

// v1.1：配置卡的「交付画质」必须带人类可读标签（含 keep/cover 与 regen1080），且集制作包 schema 同步
{
  const md = renderConfigMarkdown(normalizeSettings({ aspectRatio: '9:16', video: { delivery: 'upscale1080' } }))
  ok(/upscale1080 — 1080 精修/.test(md), '配置卡交付画质带人类可读标签（keep 1088 / cover 1080）')
  const md2 = renderConfigMarkdown(normalizeSettings({ video: { delivery: 'regen1080' } }))
  ok(/regen1080 — 1080 重生成/.test(md2), '配置卡含 regen1080 路线（会重画）')
  const schema = JSON.parse(readFileSync(new URL('../schemas/episode-package.schema.json', import.meta.url), 'utf8'))
  const en = schema.properties.params.properties.deliveryQuality.enum || []
  ok(en.includes('regen1080') && en.includes('fps48'), '集制作包 schema 枚举含 regen1080 / fps48')
}

rmSync(root, { recursive: true, force: true })
rmSync(HOME, { recursive: true, force: true })
console.log(`\n全部通过（${passed} 项）`)
