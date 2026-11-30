/**
 * 冒烟：character-refs → 参考图集 record（source-less + mediaList + 版本目录）
 *
 * 验证「角色卡（cast）与参考图集是两个节点」的关键链路：
 *   ① asset.json → 1 个 record（layout=gallery、无 source）；
 *   ② values.views 是当前版本、catalog 带版本；
 *   ③ 重投幂等；加一版重投原地更新（不新建节点）。
 *
 * 用法：node scripts/smoke-canvas-charrefs.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { buildPlan, validatePlan } from '../skills/character-refs/scripts/plan.mjs'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')
const ws = mkdtempSync(join(tmpdir(), 'smoke-charrefs-'))
const SID = 's1'
const dir = join(ws, 'chars', '阿禾', 'default')
mkdirSync(dir, { recursive: true })
for (const f of ['front-full.v1.png', 'front-full.v2.png', 'face-front.v1.png', 'front-full.v3.png']) writeFileSync(join(dir, f), PNG)

const assetPath = join(ws, 'chars', '阿禾', 'asset.json')
const writeAsset = (current = 2) => {
  const versions = [{ v: 1, file: 'default/front-full.v1.png', confirmed: false }]
  if (current >= 2) versions.push({ v: 2, file: 'default/front-full.v2.png', confirmed: true })
  if (current >= 3) versions.push({ v: 3, file: 'default/front-full.v3.png', confirmed: true })
  writeFileSync(assetPath, JSON.stringify({
    name: '阿禾', lang: 'zh',
    layers: {
      face: { en: 'Round face, dark eyes' },
      hair: { en: 'Black hair in a braid' },
      build: { en: 'Slight build' },
      skin: { en: 'Young skin' },
      backCue: { en: 'Braid down the back' },
    },
    outfits: { default: { label: { zh: '常态 · 采茶装' }, views: {
      'front-full': { current, versions },
      'face-front': { current: 1, versions: [{ v: 1, file: 'default/face-front.v1.png', confirmed: true }] },
    } } },
  }, null, 2))
}
writeAsset(2)

const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }
const call = (n, a) => T[n].execute({ sessionId: SID, workspaceId: 'w', ...a }, exec)
const projectFile = join(ws, 'canvas', SID, 'project.json')
const makePlan = () => buildPlan(JSON.parse(readFileSync(assetPath, 'utf8')), {
  datasetPath: 'chars/阿禾/asset.json', assetDir: join(ws, 'chars', '阿禾'), cwd: ws,
})

console.log('# 1 asset.json → 1 个参考图集 record')
{
  const plan = makePlan()
  ok(validatePlan(plan).length === 0, 'plan 自检通过', validatePlan(plan).join('；'))
  const r = await call('canvas_apply', { plan })
  ok(r.ok === true && r.created === 1, '投影 1 个节点', r.error)
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  const n = p.nodes[0]
  ok(p.nodes.length === 1, '只有参考图集节点，没有额外 media 节点')
  ok(n.kind === 'entity' && n.params.layout === 'gallery', 'entity + gallery')
  ok(n.params.meta.character === '阿禾', 'meta.character 关联 cast')
  ok(n.params.meta.assetType === 'character-refs', 'meta.assetType 标记参考图集')
  ok(n.params.template?.sections?.length === 3, 'template.sections 由 plan 声明')
  ok(n.params.card?.type === 'mediaCover' && n.params.card?.coverWhen?.view === 'front-full', '列表卡 cover 由 plan 的 card 声明')
  ok(n.params.source?.path === 'layers', 'source 指向 asset.json 的 layers（可编辑设定层）')
  ok(n.params.fields.some((f) => f.key === 'layers.face' && f.editable === true), '设定层字段可编辑')
  ok(n.params.fields.some((f) => f.key === 'views' && f.type === 'mediaList'), 'views 是 mediaList')
  ok(n.params.values.views.length === 2, '2 个当前视图')
  const viewsField = n.params.fields.find((f) => f.key === 'views')
  ok(Array.isArray(viewsField?.actions) && viewsField.actions.length >= 5, 'views 字段带 action 描述（抽卡/选版本/编辑此图/确认锚点）')
  ok(viewsField.actions.some((a) => a.run?.command === 'select') && viewsField.actions.some((a) => a.run?.command === 'edit'), '版本选择/编辑此图动作存在')
  ok(viewsField.actions.some((a) => a.id === 'reroll-anchor' && a.when?.view === 'front-full'), 'action 的 when 由 plan 声明')
  ok(n.params.values.views.find((v) => v.view === 'front-full').file.includes('front-full.v2.png'), '当前版本 = v2')
  ok(n.params.values.views.every((v) => v.file.startsWith(`canvas/${SID}/`) && existsSync(join(ws, v.file))), '附件已拷进 canvas/<sid>/（媒体路由可伺服）', JSON.stringify(n.params.values.views.map((v) => v.file)))
  ok(n.params.values.catalog[0].versionsText === 'v1 / v2', '版本目录', JSON.stringify(n.params.values.catalog[0]))
  const faceCatalog = n.params.values.catalog.find((v) => v.view === 'face-front')
  ok(n.params.values.catalog[0].confirmedText === '已确认' || n.params.values.catalog[0].confirmedText === '待确认', '锚点显示确认状态')
  ok(faceCatalog?.confirmedText === '已生成', '派生图不显示未确认（显示已生成）', JSON.stringify(faceCatalog))
}

console.log('# 2 重投幂等')
{
  const r = await call('canvas_apply', { plan: makePlan() })
  ok(r.ok === true && r.unchanged === 1 && r.updated === 0, `unchanged=1（实际 ${r.unchanged}）`, JSON.stringify({ c: r.created, u: r.updated }))
}

console.log('# 3 加一版 → 原地更新，不新建')
{
  writeAsset(3)
  const before = JSON.parse(readFileSync(projectFile, 'utf8')).nodes.length
  const r = await call('canvas_apply', { plan: makePlan() })
  const p = JSON.parse(readFileSync(projectFile, 'utf8'))
  ok(r.ok === true && r.updated === 1 && r.created === 0, 'updated=1 / created=0', JSON.stringify({ c: r.created, u: r.updated }))
  ok(p.nodes.length === before, '节点数不变')
  ok(p.nodes[0].params.values.views.find((v) => v.view === 'front-full').current === 3, '当前版本切到 v3')
}

rmSync(ws, { recursive: true, force: true })
console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
