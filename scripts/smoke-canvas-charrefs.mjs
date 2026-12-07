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
import { buildProjection } from '../skills/character-refs/scripts/projection.mjs'
import { writeMediaIntoNode, pickMediaField } from '../lib/canvas-media.js'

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
  const asset = {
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
  }
  // 真实资产由 new / card-sync 落 cardProjection；canvas_apply 的 source.path 依赖它
  asset.cardProjection = buildProjection(asset, 'default')
  writeFileSync(assetPath, JSON.stringify(asset, null, 2))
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
  ok(n.params.template?.sections?.[0]?.type === 'gallery' && n.params.template.sections.filter((x) => x.type === 'fields').length >= 4, 'template.sections 由 plan 声明（gallery + 分层 fields）')
  ok(n.params.card?.type === 'mediaCover' && n.params.card?.coverWhen?.view === 'front-full', '列表卡 cover 由 plan 的 card 声明')
  ok(n.params.source?.path === 'cardProjection', 'source 指向 asset.json 的 cardProjection（8 槽投影）')
  ok(n.params.fields.some((f) => f.key === 'face' && f.editable === true), '设定层字段可编辑（卡内 8 槽）')
  ok(n.params.fields.some((f) => f.key === 'views' && f.type === 'mediaList'), 'views 是 mediaList')
  ok(n.params.values.views.length === 2, '2 个当前视图')
  const viewsField = n.params.fields.find((f) => f.key === 'views')
  ok(Array.isArray(viewsField?.actions) && viewsField.actions.length >= 4, 'views 字段带 action 描述（抽卡/编辑此图/确认锚点）')
  ok(viewsField.actions.some((a) => a.id === 'edit-image') && viewsField.actions.filter((a) => /^reroll/.test(a.id)).every((a) => !(a.inputs || []).length), '编辑此图存在，抽卡无 seed 输入')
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

console.log('# 4 空图集（--allow-empty）：owner 先存在，出图才有地方写回')
{
  const asset = JSON.parse(readFileSync(assetPath, 'utf8'))
  asset.outfits.default.views = {}
  let threw = false
  try {
    buildPlan(asset, { datasetPath: 'chars/阿禾/asset.json', assetDir: join(ws, 'chars', '阿禾'), cwd: ws })
  } catch { threw = true }
  ok(threw, '默认仍然拦「一个视图都没有」的投影（防漏 gen）')

  const plan = buildPlan(asset, { datasetPath: 'chars/阿禾/asset.json', assetDir: join(ws, 'chars', '阿禾'), cwd: ws, allowEmpty: true })
  ok(plan.nodes.length === 1 && plan.nodes[0].layout === 'gallery', 'allowEmpty 仍产出 1 个图集节点')
  ok(plan.nodes[0].values.views.length === 0 && plan.nodes[0].values.catalog.length === 0, '空图集的 views / catalog 是空数组')
  ok(validatePlan(plan, { allowEmpty: true }).length === 0, 'validatePlan(allowEmpty) 放行')
  ok(validatePlan(plan).length > 0, 'validatePlan 默认仍拦空视图')
}

console.log('# 5 一产物一 owner：写回 mediaList（不产生兄弟节点）')
{
  const node = {
    kind: 'entity', title: '阿禾 参考图集',
    params: {
      fields: [
        { key: 'views', type: 'mediaList', editable: false },
        { key: 'viewCount', type: 'derived', editable: false, derive: 'views.length' },
      ],
      values: {}, derived: {},
    },
  }
  const pick = pickMediaField(node)
  ok(pick.ok === true && pick.field.key === 'views', '缺省字段 = 第一个 mediaList')
  const a = writeMediaIntoNode(node, { item: { view: 'front-full', label: '正面全身（锚点）', current: 1, versions: [1], confirmed: false }, mediaPath: 'canvas/s1/a.png' })
  ok(a.ok === true && a.created === true && a.count === 1, '首次写入 = 新增一项（不是新节点）')
  const b = writeMediaIntoNode(node, { item: { view: 'front-full', label: '正面全身（锚点）', current: 2, versions: [1, 2], confirmed: false }, mediaPath: 'canvas/s1/b.png' })
  ok(b.ok === true && b.created === false && b.count === 1, '同一 view 再写 = 原地更新（不追加）')
  ok(node.params.values.views[0].file === 'canvas/s1/b.png' && node.params.values.views[0].current === 2, 'file / current 已更新')
  const c = writeMediaIntoNode(node, { item: { view: 'face-front' }, mediaPath: 'canvas/s1/c.png' })
  ok(c.ok === true && c.created === true && c.count === 2, '换 view = 新增第二项')
  ok(node.params.derived.viewCount === 2, '派生字段 views.length 同步重算')
  ok(writeMediaIntoNode(node, { field: 'nope', item: {}, mediaPath: 'x.png' }).ok === false, '字段不存在 → 明确报错')
  const req = T.comfy_generate_image_request
  ok(Boolean(req.parameters.properties.target_node_id && req.parameters.properties.field && req.parameters.properties.item), 'comfy_generate_image_request 暴露 target_node_id / field / item')
  ok(req.parameters.properties.standalone?.type === 'boolean', 'comfy_generate_image_request 暴露 standalone（只有它才建可见散图）')
  ok(String(req.description).includes('默认不在画布上留可见卡'), '工具描述写明「默认不留可见卡」')
}

rmSync(ws, { recursive: true, force: true })
console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
