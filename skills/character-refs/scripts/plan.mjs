#!/usr/bin/env node
// plan.mjs — character-refs asset.json → canvas-plan.json（每角色一个「参考图集」record）
//
// 与 cast 角色卡的关系（见 docs/canvas-node-rules.md）：
//   - cast.json（novel-characters）= 文字设定，agent 里的「角色卡」；
//   - asset.json（character-refs）= 参考图集，本 plan 产出；
//   - 两个节点按 meta.character 关联，**不合并**；生成图只写回本节点，不写 cast 卡。
//
// 节点形态：kind=record、layout=gallery、source=asset.json›cardProjection（8 槽投影，可编辑），
//           views = mediaList（当前生效版本的文件），catalog = 只读版本清单。
//           只有锚点（front-full）有确认门；派生图没有确认状态。

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { staleReasons } from './core.mjs'
import { buildProjection } from './projection.mjs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PLAN_SCHEMA_VERSION = 1
export const SKILL_NAME = 'character-refs'
export const GROUP = '② 角色设定'
export const GROUP_ORDER = [GROUP]
export const VIEW_LABELS = {
  'front-full': '正面全身（锚点）',
  'face-front': '正脸大头照',
  'side-full': '侧面 90°',
  'back-full': '背面',
  'face-45': '45° 大头照',
}

const str = (v) => (v == null ? '' : String(v))
const posix = (p) => String(p ?? '').split(sep).join('/').replace(/\\/g, '/')
export function relToCwd(p, cwd = process.cwd()) {
  const raw = str(p).trim()
  if (!raw) return ''
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw)
  const rel = relative(cwd, abs)
  if (!rel || rel.startsWith('..')) return posix(raw)
  return posix(rel)
}
export function slug(name) {
  return str(name).normalize('NFKC').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'character'
}
const zhLabel = (label) => (typeof label === 'string' ? label : (label?.zh || label?.en || ''))

/**
 * `template.sections` 引用到的字段 key：fields / media / gallery 直接点 key，
 * table / chips 的 `values.<key>` 源折算成 key。
 * 供 validatePlan 核对「模板里没有不存在的字段」。
 */
export function sectionFieldKeys(sections, out = []) {
  for (const s of Array.isArray(sections) ? sections : []) {
    if (!s || typeof s !== 'object') continue
    if (s.type === 'split') {
      sectionFieldKeys(s.left, out)
      sectionFieldKeys(s.right, out)
    } else if (s.type === 'fields') {
      for (const k of s.fields || []) out.push(String(k))
    } else if (s.type === 'media' || s.type === 'gallery') {
      if (s.field) out.push(String(s.field))
    } else if (s.type === 'table' || s.type === 'chips') {
      const src = String(s.source || '')
      if (src.startsWith('values.')) out.push(src.slice('values.'.length))
    }
  }
  return out
}

/** asset.json 的 views → 画布可用的视图条目（只含当前版本）。 */
export function collectViews(asset, assetDir, cwd = process.cwd()) {
  const out = []
  for (const [outfitId, outfit] of Object.entries(asset?.outfits || {})) {
    const outfitLabel = zhLabel(outfit?.label) || outfitId
    for (const [viewId, view] of Object.entries(outfit?.views || {})) {
      const versions = Array.isArray(view?.versions) ? view.versions : []
      if (!versions.length) continue
      const current = versions.find((v) => Number(v.v) === Number(view.current)) || versions[versions.length - 1]
      if (!current?.file) continue
      const abs = resolve(assetDir, current.file)
      if (!existsSync(abs)) continue
      out.push({
        label: VIEW_LABELS[viewId] || viewId,
        outfit: outfitId,
        outfitLabel,
        view: viewId,
        file: relToCwd(abs, cwd),
        current: Number(current.v) || versions.length,
        versions: versions.map((v) => Number(v.v)).filter(Number.isFinite),
        confirmed: current.confirmed === true,
      })
    }
  }
  return out
}

/** 纯函数：asset.json → canvas-plan。 */
export function buildPlan(asset, opts = {}) {
  const { datasetPath, assetDir, cwd = process.cwd() } = opts
  if (!asset || typeof asset !== 'object' || Array.isArray(asset)) throw new Error('asset.json 必须是对象')
  if (!str(asset.name).trim()) throw new Error('asset.json 缺 name')
  if (!asset.outfits || typeof asset.outfits !== 'object') throw new Error('asset.json 缺 outfits')
  const dsPath = relToCwd(datasetPath || opts.assetPath || '', cwd)
  if (!dsPath) throw new Error('缺 asset.json 路径')
  const views = collectViews(asset, assetDir || dirname(resolve(cwd, dsPath)), cwd)
  // 空图集：owner 节点要先存在，出图才能「写回 owner」（docs/canvas-node-rules.md §4.2）。
  // 默认仍拦——没出过图就投影多半是忘了 gen；显式 --allow-empty 才放行。
  if (!views.length && opts.allowEmpty !== true) {
    throw new Error('asset.json 里没有任何已出图的视图（先跑 character-refs gen；只建空图集节点用 --allow-empty）')
  }

  const catalog = views.map((v) => {
    const isAnchor = v.view === 'front-full'
    const anchorStatus = isAnchor ? (v.confirmed ? ' ｜ 锚点已确认' : ' ｜ 锚点待确认') : ''
    let stale = []
    try { stale = staleReasons(asset, v.outfit, v.view) } catch (e) { stale = [] }
    return {
      ...v,
      versionsText: v.versions.map((x) => `v${x}`).join(' / '),
      confirmedText: isAnchor ? (v.confirmed ? '已确认' : '待确认') : '已生成',
      anchorStatus,
      stale: stale.length > 0,
      staleText: stale.length ? ' ｜ 待重出' : '',
    }
  })
  const name = str(asset.name).trim()
  const oid0 = asset._oid ?? 'default'
  // 有投影就用投影（画布编辑落在那里）；没有就在内存里现算，保证 plan 只读不落盘。
  // 真实投影落盘由 new / card-sync 负责——没有它时 canvas_apply 会报「字段路径取不到」。
  const proj = asset.cardProjection ?? buildProjection(asset, oid0)
  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    skill: SKILL_NAME,
    dataset: { name: `character-refs:${slug(name)}`, path: dsPath },
    groupOrder: [...GROUP_ORDER],
    nodes: [{
      key: `charrefs:${slug(name)}`,
      kind: 'entity',
      layout: 'gallery',
      // 详情页视图类型：参考图集（插件按它走 gallery 视图，不再靠 meta.assetType 猜）。
      view: { kind: 'gallery' },
      // 详情页布局（声明式原语，插件渲染）：
      //   大图 + 缩略图条 → 固定特征（身份/脸/发/身形/皮肤/背面线索）→ 服装与细节 → 版本目录表。
      // `look`（画风）/ `viewCount`（视图数）仍声明为字段（派生值照常算），只是不单独占一栏——
      // 画风在卡的绘制期就定了、视图数在画廊里一眼可见。
      template: {
        version: 1,
        sections: [
          { type: 'gallery', field: 'views' },
          { type: 'fields', fields: ['identity'] },
          { type: 'fields', title: '外观（可编辑，写回 asset.json）', fields: ['face', 'hair', 'build', 'skin'], columns: 2 },
          { type: 'fields', title: '服装与背面', fields: ['backCue', 'top', 'bottom'], columns: 2 },
          { type: 'fields', title: '细节', fields: ['detailHair', 'detailNeck', 'detailSleeve', 'detailFeet'], columns: 2 },
          {
            type: 'table',
            title: '版本目录（只读）',
            source: 'values.catalog',
            columns: [
              { key: 'label', label: '视图' },
              { key: 'current', label: '当前' },
              { key: 'versionsText', label: '版本' },
              { key: 'confirmedText', label: '状态' },
            ],
          },
        ],
      },
      card: {
        type: 'mediaCover',
        field: 'views',
        coverWhen: { view: 'front-full' },
        subtitle: '{{count}} 视图 · {{coverLabel}} v{{coverCurrent}}',
        badges: [
          { text: '待确认', when: { coverConfirmed: false } },
        ],
      },
      title: `${name} 参考图集`,
      group: GROUP,
      // 硬边：图集生成实际消耗角色设定（外貌）与项目画风（render/palette）；
      // plan 里用标题/key 引用，canvas_apply 在节点建好后解析成真实 id 并算 sha。
      inputs: [
        { role: 'appearance', ref: `node:${name} 角色设定#field:persona.appearance` },
        { role: 'look', ref: 'node:style:project#field:render' },
        { role: 'palette', ref: 'node:style:project#field:palette' },
      ],
      source: { path: 'cardProjection' },
      fields: [
        { key: 'identity', label: '身份', type: 'markdown', path: 'identity', editable: false, rows: 3 },
        { key: 'face', label: '脸型五官', type: 'markdown', path: 'face', editable: true, rows: 4 },
        { key: 'hair', label: '发型', type: 'markdown', path: 'hair', editable: true, rows: 3 },
        { key: 'build', label: '身形体态', type: 'markdown', path: 'build', editable: true, rows: 3 },
        { key: 'skin', label: '皮肤', type: 'markdown', path: 'skin', editable: true, rows: 3 },
        { key: 'backCue', label: '背面线索', type: 'markdown', path: 'backCue', editable: true, rows: 3 },
        { key: 'top', label: '上装', type: 'markdown', path: 'top', editable: true, rows: 4 },
        { key: 'bottom', label: '下装与鞋', type: 'markdown', path: 'bottom', editable: true, rows: 3 },
        { key: 'detailHair', label: '细节 · 头发', type: 'markdown', path: 'detailHair', editable: true, rows: 2 },
        { key: 'detailNeck', label: '细节 · 领口', type: 'markdown', path: 'detailNeck', editable: true, rows: 2 },
        { key: 'detailSleeve', label: '细节 · 袖口', type: 'markdown', path: 'detailSleeve', editable: true, rows: 2 },
        { key: 'detailFeet', label: '细节 · 鞋', type: 'markdown', path: 'detailFeet', editable: true, rows: 2 },
        { key: 'look', label: '画风', type: 'derived', editable: false },
        {
          key: 'views', label: '参考图（当前版本）', type: 'mediaList', editable: false,
          actions: [
            {
              id: 'reroll-anchor', label: '抽卡', primary: true,
              when: { view: 'front-full' },
              inputs: [{ key: 'seed', label: 'seed（留空 = 随机）', type: 'number', placeholder: '例如 1001' }],
              run: {
                type: 'skill',
                skill: 'character-refs',
                command: 'reroll',
                prompt: '请重出角色参考图集 ' + dsPath + ' 的 正面全身（锚点）（view=front-full），角色 ' + name + '。\n'
                  + 'seed：{{seedText}}。\n'
                  + '请运行：node ~/.dsh/skills/character-refs/scripts/character-refs.mjs gen ' + dsPath + ' front-full --model plugin{{seedArg}}\n'
                  + '它会写出 _requests/*.json；用 comfy_generate_image_request 消费该请求（title=' + name + ' 参考图，group=' + GROUP + '）——它会自动写回本图集、不建散图，拿到 absPath。\n'
                  + '再运行：node ~/.dsh/skills/character-refs/scripts/character-refs.mjs record ' + dsPath + ' --view front-full --image <absPath> --model plugin\n'
                  + '要求：只出这一张；出完立即重跑 plan + canvas_apply，让画布显示新版本（待确认），但不要自动 confirm；我确认后再 confirm，并重出 face-front / side-full / back-full。旧版本保留。',
              },
            },
            {
              id: 'reroll-view', label: '抽卡',
              when: { view: { not: 'front-full' } },
              inputs: [{ key: 'seed', label: 'seed（留空 = 随机）', type: 'number', placeholder: '例如 1001' }],
              run: {
                type: 'skill',
                skill: 'character-refs',
                command: 'reroll',
                prompt: '请重出角色参考图集 ' + dsPath + ' 的 {{label}}（view={{view}}），角色 ' + name + '。\n'
                  + 'seed：{{seedText}}。\n'
                  + '请运行：node ~/.dsh/skills/character-refs/scripts/character-refs.mjs gen ' + dsPath + ' {{view}} --model plugin{{seedArg}}\n'
                  + '它会写出 _requests/*.json；用 comfy_generate_image_request 消费该请求（title=' + name + ' 参考图，group=' + GROUP + '）——它会自动写回本图集、不建散图，拿到 absPath。\n'
                  + '再运行：node ~/.dsh/skills/character-refs/scripts/character-refs.mjs record ' + dsPath + ' --view {{view}} --image <absPath> --model plugin\n'
                  + '要求：只出这一张；出完立即重跑 plan + canvas_apply，让画布显示新版本。派生视图不需要 confirm；不要改其他视图；旧版本保留。',
              },
            },
            {
              id: 'select-version', label: '选版本',
              inputs: [{ key: 'version', label: '版本号', type: 'number', placeholder: '例如 2' }],
              run: { type: 'skill', skill: 'character-refs', command: 'select' },
            },
            {
              id: 'edit-image', label: '编辑此图',
              inputs: [{ key: 'prompt', label: '这一视图的修改意见', type: 'textarea', rows: 4, placeholder: '例如：去掉袖口的污渍，保持同一张脸；把发髻压低一点' }],
              run: {
                type: 'agent',
                prompt: '请修改角色参考图集 ' + dsPath + ' 的视图 {{view}}（{{label}}）。\n'
                  + '我的修改意见：{{prompt}}\n\n'
                  + '先读当前提示词与参考图：node ~/.dsh/skills/character-refs/scripts/character-refs.mjs prompt ' + dsPath + ' {{view}}\n'
                  + '只改这一个视图：把修改意见改写成该视图的完整生成提示词，保持同一张脸、体型、服装锚点；不要改其他视图，也不要改全局字段。\n'
                  + '然后用当前图作参考图重新出图：构造 image.generate 请求（refs 指向当前图文件，width/height/ratio 照当前视图），'
                  + '用 comfy_generate_image_request 消费（title=' + name + ' 参考图 · {{view}}，group=' + GROUP + '）；'
                  + '成功后运行 character-refs.mjs record ' + dsPath + ' --view {{view}} --image <absPath> --model plugin。\n'
                  + '最后重跑 plan + canvas_apply 回画布；旧版本保留，不要自动 confirm。',
              },
            },
            {
              id: 'confirm-anchor', label: '确认锚点',
              when: { view: 'front-full', confirmed: false },
              run: {
                type: 'agent',
                prompt: '请确认角色参考图集 ' + dsPath + ' 的锚点（front-full）。\n'
                  + '先让我看当前锚点；确认后运行：node ~/.dsh/skills/character-refs/scripts/character-refs.mjs confirm ' + dsPath + '\n'
                  + '然后重出 face-front / side-full / back-full（同样 --model plugin + comfy_generate_image_request + record），最后 plan/apply 回画布。',
              },
            },
          ],
        },
        {
          key: 'catalog', label: '版本记录', type: 'list', editable: false,
          item: { title: '{{outfitLabel}} · {{view}}', body: '版本 {{versionsText}}{{anchorStatus}}{{staleText}}' },
        },
        { key: 'viewCount', label: '视图数', type: 'derived', editable: false, derive: 'views.length' },
      ],
      values: {
        identity: proj.identity, face: proj.face, hair: proj.hair, build: proj.build, skin: proj.skin, backCue: proj.backCue,
        top: proj.top, bottom: proj.bottom,
        detailHair: proj.detailHair, detailNeck: proj.detailNeck, detailSleeve: proj.detailSleeve, detailFeet: proj.detailFeet,

        views, catalog,
      },
      derived: {
        viewCount: views.length,
        outfitCount: new Set(views.map((v) => v.outfit)).size,
        look: (() => { const l = asset.outfits?.[oid0]?.look ?? {}; return `${l?.label?.zh ?? l?.id ?? '（未设画风）'} · ${l?.id ?? '—'} · medium=${l?.medium ?? '—'}` })(),
      },
      meta: {
        assetType: 'character-refs',
        character: name,
        assetJson: dsPath,
        assetDir: relToCwd(assetDir || dirname(resolve(cwd, dsPath)), cwd),
        outfits: [...new Set(views.map((v) => v.outfit))],
      },
    }],
  }
}

/** 自检：结构 + 节点数 + 版本信息。 */
export function validatePlan(plan, { allowEmpty = false } = {}) {
  const errors = []
  if (!plan || plan.schemaVersion !== PLAN_SCHEMA_VERSION) errors.push('schemaVersion 必须是 1')
  if (!str(plan?.skill).trim()) errors.push('缺 skill')
  if (!plan?.dataset?.name || !plan?.dataset?.path) errors.push('缺 dataset.name/path')
  const nodes = Array.isArray(plan?.nodes) ? plan.nodes : []
  if (nodes.length !== 1) errors.push(`每份 asset 应只产 1 个参考图集节点（实际 ${nodes.length}）`)
  const n = nodes[0]
  if (!n) return errors
  if (n.kind !== 'entity') errors.push(`kind 必须是 entity（实际 ${n.kind}）`)
  if (n.layout !== 'gallery') errors.push('layout 必须是 gallery')
  if (!str(n.meta?.character).trim()) errors.push('缺 meta.character（与 cast 卡的关联键）')
  // 详情页视图类型必须是参考图集（gallery 的 template 挂在别的视图上会错位）。
  if (n.view?.kind !== 'gallery') errors.push(`view.kind 必须是 gallery（当前 ${n.view?.kind ?? '缺'}）`)
  // 模板只能引用已声明的字段：插件找不到字段会静默跳过，卡上少一栏没人发现。
  const fkeys = new Set((Array.isArray(n.fields) ? n.fields : []).map((f) => String(f?.key)))
  for (const want of sectionFieldKeys(n.template?.sections)) {
    if (!fkeys.has(want)) errors.push(`template.sections 引用了未声明的字段：${want}`)
  }
  if (!Array.isArray(n.values?.views)) errors.push('values.views 必须是数组')
  else if (!n.values.views.length && !allowEmpty) errors.push('values.views 不能为空')
  if (!Array.isArray(n.values?.catalog)) errors.push('values.catalog 必须是数组')
  else if (!n.values.catalog.length && !allowEmpty) errors.push('values.catalog 不能为空')
  for (const v of n.values?.views || []) {
    if (!v.file) errors.push(`视图 ${v.view} 缺 file`)
    if (!Array.isArray(v.versions) || !v.versions.length) errors.push(`视图 ${v.view} 缺版本`)
  }
  return errors
}

// ---------------- CLI ----------------
function flag(args, key, fallback) {
  const i = args.indexOf(key)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2)
  const assetPath = args.find((a) => !a.startsWith('--'))
  const out = flag(args, '--out', '')
  const allowEmpty = args.includes('--allow-empty')
  if (!assetPath || !out) {
    console.error('用法：node plan.mjs <asset.json> --out <canvas-plan.json> [--dataset <相对路径>] [--allow-empty]')
    process.exit(1)
  }
  try {
    const abs = resolve(assetPath)
    const asset = JSON.parse(readFileSync(abs, 'utf8'))
    const plan = buildPlan(asset, {
      datasetPath: flag(args, '--dataset', relToCwd(abs)),
      assetPath: abs,
      assetDir: dirname(abs),
      allowEmpty,
    })
    const errors = validatePlan(plan, { allowEmpty })
    if (errors.length) throw new Error(errors.join('；'))
    writeFileSync(resolve(out), JSON.stringify(plan, null, 2) + '\n')
    const n = plan.nodes[0]
    const emptyNote = allowEmpty && !n.values.views.length ? '，空图集：等出图写回' : ''
    console.log(`✓ 1 个参考图集节点（${n.values.views.length} 个视图${emptyNote}）→ ${out}`)
    const versions = n.values.catalog.map((v) => `${v.view}@v${v.current}`).join(', ')
    console.log(`  ${n.title}｜${n.meta.character}${versions ? `｜版本：${versions}` : ''}`)
  } catch (e) {
    console.error('✗ ' + (e?.message || String(e)))
    process.exit(1)
  }
}
