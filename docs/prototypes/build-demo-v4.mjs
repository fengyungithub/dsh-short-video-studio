// 生成 canvas-v4-loop 的演示数据：从 tmp/red-chamber 的 7 份 skill 产物 +
// 真实会话媒体，投影成架构 v2 的节点/输入指纹模型。
// 运行：node docs/prototypes/build-demo-v4.mjs
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname)
const RC = path.join(ROOT, 'tmp/red-chamber')
const PROTO = path.join(ROOT, 'docs/prototypes')
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'))

// ---------- 原始数据集（唯一真相） ----------
const datasets = {
  style: readJson(path.join(RC, 'style.json')),
  outline: readJson(path.join(RC, '宝钗扑蝶-outline.json')),
  cast: readJson(path.join(RC, '宝钗扑蝶-cast.json')),
  art: readJson(path.join(RC, '宝钗扑蝶-art.styled.json')),
  script: readJson(path.join(RC, '.work-script/script-1-3.json')),
  staging: readJson(path.join(RC, 'staging.json')),
  storyboard: readJson(path.join(RC, '宝钗扑蝶-storyboard.json')),
  'character-refs:薛宝钗': readJson(path.join(RC, '薛宝钗/asset.json')),
  'character-refs:坠儿': readJson(path.join(RC, '坠儿/asset.json')),
}

// ---------- v3 原型已经整理过的节点/媒体映射，复用它的 id 与缩略图 ----------
const v3src = fs.readFileSync(path.join(PROTO, 'real-data-v3.js'), 'utf8')
const win = {}
new Function('window', v3src)(win)
const V3 = win.DEMO
const v3nodes = V3.nodes
const byTitle = (t) => v3nodes.find((n) => n.title === t)

// ---------- 工具 ----------
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
const pngThumb = (m) => 'assets/' + String(m).split('/').pop().replace(/\.png$/i, '.jpg')

function pageNode(v3n, key) {
  return {
    id: v3n.id, type: 'report', title: v3n.title, group: v3n.group, order: v3n.order,
    kind: 'view', reportKey: key, fields: [], meta: {},
  }
}

// ---------- 值节点：source 指向 dataset，字段读写均落在 dataset ----------
const nodes = []

function valueNode(v3n, source, fields) {
  nodes.push({
    id: v3n.id, type: v3n.type, title: v3n.title, group: v3n.group, order: v3n.order,
    kind: 'value', source, fields, meta: v3n.meta || {}, media: null, thumb: null,
  })
}

// 画风
{
  const n = byTitle('项目画风')
  valueNode(n, { dataset: 'style', path: 'profile' }, [
    { key: 'render', label: '渲染口径 render', path: 'render', type: 'textarea', rows: 5, mono: true, note: '进入所有图片提示词的最前面' },
    { key: 'personSkin', label: '人物皮肤 person.skin', path: 'person.skin', type: 'textarea', rows: 4, mono: true },
    { key: 'placeWorld', label: '世界 place.world', path: 'place.world', type: 'textarea', rows: 4, mono: true },
    { key: 'palette', label: '色板 palette', path: 'palette', type: 'textarea', rows: 2 },
    { key: 'negDefect', label: '负面·缺陷', path: 'neg.defect', type: 'textarea', rows: 2, mono: true },
    { key: 'negMedium', label: '负面·介质', path: 'neg.medium', type: 'textarea', rows: 2, mono: true },
    { key: 'negScene', label: '负面·场景', path: 'neg.scene', type: 'textarea', rows: 2, mono: true },
  ])
}

// 大纲集卡
for (const [i, ep] of datasets.outline.episodes.entries()) {
  const n = byTitle(`EP0${ep.ep} 梗概`)
  if (!n) continue
  valueNode(n, { dataset: 'outline', path: `episodes[${i}]` }, [
    { key: 'hook', label: '钩子 hook', path: 'hook', type: 'textarea', rows: 2 },
    { key: 'synopsis', label: '梗概 synopsis', path: 'synopsis', type: 'textarea', rows: 6 },
    { key: 'suspense', label: '集尾悬念 suspense', path: 'suspense', type: 'textarea', rows: 2 },
  ])
}

// 角色设定
for (const [i, c] of datasets.cast.characters.entries()) {
  const n = byTitle(`${c.name} 角色设定`)
  if (!n) continue
  valueNode(n, { dataset: 'cast', path: `characters[${i}]` }, [
    { key: 'oneLiner', label: '一句话 oneLiner', path: 'oneLiner', type: 'textarea', rows: 2 },
    { key: 'appearance', label: '外貌 persona.appearance', path: 'persona.appearance', type: 'textarea', rows: 6, note: '进入角色图提示词' },
    { key: 'temperament', label: '气质 persona.temperament', path: 'persona.temperament', type: 'textarea', rows: 3 },
    { key: 'personality', label: '性格 personality', path: 'persona.personality', type: 'list', note: '顿号分隔' },
    { key: 'imagePrompt', label: '形象提示词 image.prompt', path: 'image.prompt', type: 'textarea', rows: 6, mono: true, note: '进入角色设定图' },
    { key: 'voicePrompt', label: '音色 voice.prompt', path: 'voice.prompt', type: 'textarea', rows: 3, mono: true },
  ])
}

// 场景卡 / 道具卡
for (const [i, s] of datasets.art.scenes.entries()) {
  const n = byTitle(`${s.id} ${s.name}`)
  if (!n) continue
  valueNode(n, { dataset: 'art', path: `scenes[${i}]` }, [
    { key: 'summary', label: '设计意图 summary', path: 'summary', type: 'textarea', rows: 6 },
    { key: 'prompt', label: '场景提示词 image.prompt', path: 'image.prompt', type: 'textarea', rows: 6, mono: true },
    { key: 'negative', label: '负面词 image.negative', path: 'image.negative', type: 'textarea', rows: 2, mono: true },
  ])
}
for (const [i, p] of datasets.art.props.entries()) {
  const n = byTitle(`${p.id} ${p.name}`)
  if (!n) continue
  valueNode(n, { dataset: 'art', path: `props[${i}]` }, [
    { key: 'summary', label: '戏剧功能 summary', path: 'summary', type: 'textarea', rows: 5 },
    { key: 'scale', label: '尺度 scale', path: 'scale', type: 'text' },
    { key: 'prompt', label: '道具提示词 image.prompt', path: 'image.prompt', type: 'textarea', rows: 6, mono: true },
  ])
}

// 剧本场次
for (const n of v3nodes.filter((x) => x.type === 'script')) {
  const { episode, scene } = n.meta || {}
  const ds = datasets.script.episodes[episode - 1]?.scenes?.[scene - 1]
  if (!ds) continue
  valueNode(n, { dataset: 'script', path: `episodes[${episode - 1}].scenes[${scene - 1}]` }, [
    { key: 'flow', label: '场次节拍 flow', path: 'flow', type: 'flow' },
    { key: 'lighting', label: '光照 lighting', path: 'lighting', type: 'text' },
  ])
}

// 站位
for (const n of v3nodes.filter((x) => x.type === 'staging')) {
  const { episode, scene } = n.meta || {}
  const idx = datasets.staging.scenes.findIndex((s) => s.ep === episode && s.scene === scene)
  if (idx < 0) continue
  valueNode(n, { dataset: 'staging', path: `scenes[${idx}]` }, [
    { key: 'why', label: '走位理由 why', path: 'why', type: 'textarea', rows: 3 },
    { key: 'places', label: '站位 places', path: 'places', type: 'stage' },
  ])
}

// 分镜段
for (const n of v3nodes.filter((x) => x.type === 'segment')) {
  const { episode, segment } = n.meta || {}
  const idx = datasets.storyboard.episodes[episode - 1]?.segments?.findIndex((s) => s.id === segment)
  if (idx == null || idx < 0) continue
  valueNode(n, { dataset: 'storyboard', path: `episodes[${episode - 1}].segments[${idx}]` }, [
    { key: 'h3Prompt', label: 'H3 提示词（逐字契约）', path: 'h3Prompt', type: 'textarea', rows: 12, mono: true },
    { key: 'blocking', label: '开场走位 blocking', path: 'blocking', type: 'textarea', rows: 2 },
    { key: 'soundscape', label: '环境声 soundscape', path: 'soundscape', type: 'textarea', rows: 3 },
    { key: 'music', label: '配乐 music', path: 'music', type: 'textarea', rows: 2 },
  ])
}

// ---------- 产物节点：场景图 / 道具图 ----------
const generic = v3nodes.filter((n) => n.type === 'generic')

function harvest(prefix) {
  const seen = new Map()
  for (const g of generic) {
    if (!String(g.title).startsWith(prefix)) continue
    const media = g.media
    if (!media || seen.has(media)) continue
    seen.set(media, { media, thumb: g.thumb || pngThumb(media), at: g.meta?.at || Date.now() })
  }
  return [...seen.values()]
}

const imageNodes = []
for (const [i, s] of datasets.art.scenes.entries()) {
  const card = byTitle(`${s.id} ${s.name}`)
  const versions = harvest(`${s.id} `).map((v, k) => ({ v: k + 1, ...v, seed: null, tier: 'quality' }))
  const node = {
    id: `img-${s.id}`, type: 'sceneImage', title: `${s.id} ${s.name} · 场景图`, group: '③ 场景卡',
    order: 320 + i, kind: 'artifact', meta: { sceneId: s.id, sceneIndex: i + 1 },
    versions, currentVersion: versions.length,
    media: versions.at(-1)?.media || null, thumb: versions.at(-1)?.thumb || null,
    fields: [],
    build: {
      at: 1796183000000 + i * 1000,
      recipe: { capability: 'image.text2image', model: 'flux2_dev', tier: 'quality', seed: null, promptContract: 'flux-image' },
      inputs: [
        { role: 'prompt', label: '场景提示词', ref: `dataset:art#scenes[${i}].image.prompt` },
        { role: 'style', label: '项目画风', ref: 'dataset:style#profile' },
      ],
      output: versions.length ? { sha: null, media: versions.at(-1).media } : null,
    },
    approval: versions.length ? { by: 'human', at: 1796183100000 + i * 1000, note: '首版确认' } : null,
    sourceCard: card?.id || null,
  }
  imageNodes.push(node)
  nodes.push(node)
}
for (const [i, p] of datasets.art.props.entries()) {
  const card = byTitle(`${p.id} ${p.name}`)
  const versions = harvest(`${p.id} `).map((v, k) => ({ v: k + 1, ...v, seed: null, tier: 'quality' }))
  const node = {
    id: `img-${p.id}`, type: 'propImage', title: `${p.id} ${p.name} · 道具图`, group: '③ 道具卡',
    order: 330 + i, kind: 'artifact', meta: { propId: p.id },
    versions, currentVersion: versions.length,
    media: versions.at(-1)?.media || null, thumb: versions.at(-1)?.thumb || null,
    fields: [],
    build: {
      at: 1796183200000 + i * 1000,
      recipe: { capability: 'image.text2image', model: 'flux2_dev', tier: 'quality', seed: null, promptContract: 'flux-image' },
      inputs: [
        { role: 'prompt', label: '道具提示词', ref: `dataset:art#props[${i}].image.prompt` },
        { role: 'style', label: '项目画风', ref: 'dataset:style#profile' },
      ],
      output: versions.length ? { sha: null, media: versions.at(-1).media } : null,
    },
    approval: versions.length ? { by: 'human', at: 1796183300000 + i * 1000, note: '白底可抠确认' } : null,
    sourceCard: card?.id || null,
  }
  imageNodes.push(node)
  nodes.push(node)
}

// ---------- 参考图集（产物：多视图） ----------
for (const n of v3nodes.filter((x) => x.type === 'gallery')) {
  const name = n.title.replace(/\s*参考图集$/, '')
  const dsId = `character-refs:${name}`
  const g = {
    id: n.id, type: 'gallery', title: n.title, group: n.group, order: n.order,
    kind: 'artifact', meta: { character: name, dataset: dsId }, fields: [], currentView: 0,
    views: n.values?.views || [], catalog: n.values?.catalog || [],
    media: n.values?.views?.find((v) => v.current)?.file || n.media || null,
    thumb: n.values?.views?.find((v) => v.current)?.thumb || n.thumb || null,
    build: {
      at: 1796184000000,
      recipe: { capability: 'image.image2image', model: 'flux2_dev', tier: 'quality', promptContract: 'character-sheet' },
      inputs: [
        { role: 'appearance', label: `角色设定 ${name}`, ref: `dataset:cast#characters[${datasets.cast.characters.findIndex((c) => c.name === name)}].persona.appearance` },
        { role: 'prompt', label: '形象提示词', ref: `dataset:cast#characters[${datasets.cast.characters.findIndex((c) => c.name === name)}].image.prompt` },
        { role: 'style', label: '项目画风', ref: 'dataset:style#profile' },
      ],
      output: { sha: null, media: n.values?.views?.find((v) => v.current)?.file || n.media, label: '锚点视图' },
    },
    approval: { by: 'human', at: 1796184100000, note: '锚点已确认' },
  }
  nodes.push(g)
}

// ---------- 关键帧 ----------
const segmentNode = (segId) => nodes.find((n) => n.type === 'segment' && n.meta.segment === segId)
const galleryNode = (name) => nodes.find((n) => n.type === 'gallery' && n.meta.character === name)

for (const kf of v3nodes.filter((x) => x.type === 'keyframe')) {
  const segId = kf.meta?.segmentId
  const seg = segmentNode(segId)
  const refs = kf.meta?.references || {}
  const charNames = (refs.characters || []).map((c) => c.name)
  const sceneId = refs.scene?.id
  const propIds = (refs.props || []).map((p) => p.id)
  const inputs = [
    { role: 'prompt', label: `分镜段 ${segId}`, ref: `node:${seg?.id}#field:h3Prompt` },
    { role: 'prompt', label: `分镜段 ${segId} 走位`, ref: `node:${seg?.id}#field:blocking` },
  ]
  for (const name of charNames) {
    const g = galleryNode(name)
    if (g) inputs.push({ role: 'cast', label: `角色锚点 ${name}`, ref: `node:${g.id}#output` })
  }
  if (sceneId) inputs.push({ role: 'scene', label: `场景图 ${sceneId}`, ref: `node:img-${sceneId}#output` })
  for (const pid of propIds) inputs.push({ role: 'prop', label: `道具图 ${pid}`, ref: `node:img-${pid}#output` })
  inputs.push({ role: 'style', label: '项目画风', ref: 'dataset:style#profile' })
  const node = {
    id: kf.id, type: 'keyframe', title: kf.title, group: kf.group, order: kf.order,
    kind: 'artifact', meta: kf.meta || {}, fields: [],
    versions: (kf.versions || []).map((v) => ({ ...v })),
    currentVersion: kf.currentVersion,
    media: kf.media, thumb: kf.thumb,
    build: {
      at: kf.currentVersion === 3 ? 1796198343871 : 1796198140000, // f1 的 13:59 重做
      recipe: { capability: 'image.image2image', model: 'flux2_dev', tier: 'quality', seed: kf.versions?.at(-1)?.seed, promptContract: 'flux-image' },
      inputs,
      output: { sha: null, media: kf.media },
    },
    approval: null,
  }
  nodes.push(node)
}

// ---------- 片段 ----------
{
  const clip = v3nodes.find((x) => x.type === 'clip')
  const kf0 = nodes.find((n) => n.id === 'kf-E01-01-0')
  const kf1 = nodes.find((n) => n.id === 'kf-E01-01-1')
  const seg = segmentNode('E01-01')
  const oldKf1 = '../../canvas/session-ada3f5ad-3cd8-4d7b-8fb9-376383e0a0a8/kf-E01-01-1_00003_.png'
  const node = {
    id: clip.id, type: 'clip', title: clip.title, group: '⑦ 视频', order: clip.order,
    kind: 'artifact', meta: clip.meta || {}, fields: [],
    versions: (clip.versions || []).map((v) => ({ ...v })),
    currentVersion: clip.currentVersion,
    media: clip.media, thumb: clip.thumb,
    build: {
      at: 1796199497531, // 08:18
      recipe: {
        capability: 'video.reference2video', model: 'minimax-h3-ref2v-ctx-balanced-pika-solattn',
        tier: 'balanced', seed: 1445260806, length: 209, fps: 24, steps: 6, guidance: 3.5,
        promptContract: 'minimax-h3-i2va',
      },
      inputs: [
        { role: 'first_frame', label: '首帧 E01-01 f0', ref: `node:${kf0.id}#output` },
        { role: 'last_frame', label: '尾帧 E01-01 f1', ref: `node:${kf1.id}#output`, sha: '__OLD_KF1__' },
        { role: 'prompt', label: '分镜段 E01-01 提示词', ref: `node:${seg.id}#field:h3Prompt` },
        { role: 'style', label: '项目画风', ref: 'dataset:style#profile' },
      ],
      output: { sha: null, media: clip.media },
    },
    approval: null,
    selfCheck: {
      frames: generic.filter((g) => /E01-01/.test(g.title)).map((g) => ({ label: g.title.replace('E01-01 ', ''), media: g.media, thumb: g.thumb })),
      status: 'pending',
    },
  }
  // 记录生成时的 f1 指纹：旧版本 → 现在的 f1 已换 → 真实失效
  node.build.inputs = node.build.inputs.map((x) => x.sha === '__OLD_KF1__' ? { ...x, sha: 'old:' + oldKf1 } : x)
  node.meta.oldKf1 = oldKf1
  nodes.push(node)
}

// ---------- 文档 / 配置 / 报告 ----------
for (const n of v3nodes.filter((x) => x.type === 'config' || x.type === 'doc')) {
  nodes.push({
    id: n.id, type: n.type, title: n.title, group: n.group, order: n.order,
    kind: n.type === 'config' ? 'config' : 'doc', meta: n.meta || {},
    content: n.content || '', page: n.page || '', fields: [],
  })
}
const reportKeys = {
  outline: '① 改编大纲报告', cast: '② 角色设定报告', art: '③ 美术报告', script: '④ 剧本报告', storyboard: '⑥ 分镜报告',
}
for (const [key, title] of Object.entries(reportKeys)) {
  const n = byTitle(title)
  if (n) nodes.push(pageNode(n, key))
}

// ---------- 输入基线指纹（脚本侧计算） ----------
function getp(obj, p) {
  if (!p) return obj
  const parts = String(p).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
  let cur = obj
  for (const k of parts) { if (cur == null) return undefined; cur = cur[k] }
  return cur
}
function stable(x) {
  if (x == null || typeof x !== 'object') return JSON.stringify(x)
  if (Array.isArray(x)) return '[' + x.map(stable).join(',') + ']'
  return '{' + Object.keys(x).sort().map((k) => JSON.stringify(k) + ':' + stable(x[k])).join(',') + '}'
}
function hash(x) {
  const s = stable(x)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return 'sha256:' + (h >>> 0).toString(16).padStart(8, '0') + s.length.toString(16).slice(-4)
}
function sourceValue(node) {
  if (node.source) return getp(datasets[node.source.dataset], node.source.path)
  return undefined
}
function valueOfField(node, field) {
  if (node.source) return getp(sourceValue(node), field)
  return undefined
}
function artifactOutput(node) {
  if (node.type === 'gallery') return node.build?.output?.media || ''
  if (node.type === 'clip' || node.kind === 'artifact') return node.versions?.[node.currentVersion - 1]?.media || node.media || ''
  return ''
}
function resolveRef(ref) {
  if (ref.startsWith('dataset:')) {
    const body = ref.slice(8)
    const i = body.indexOf('#')
    const ds = body.slice(0, i)
    const p = body.slice(i + 1)
    const slice = p.match(/^(.*)\[(\d+):(\d+)\]$/)
    if (slice) {
      const arr = getp(datasets[ds], slice[1])
      return hash(Array.isArray(arr) ? arr.slice(Number(slice[2]), Number(slice[3])) : arr)
    }
    return hash(getp(datasets[ds], p))
  }
  if (ref.startsWith('node:')) {
    const [, rest] = ref.split('node:')
    const [id, frag] = rest.split('#')
    const node = nodes.find((n) => n.id === id)
    if (!node) return 'missing'
    if (!frag) return hash(node)
    if (frag === 'output') {
      if (node.kind === 'artifact' || node.type === 'gallery') return hash(artifactOutput(node))
      return hash(node.source ? sourceValue(node) : node)
    }
    if (frag.startsWith('field:')) return hash(valueOfField(node, frag.slice(6)))
  }
  return 'missing'
}

const OLD_KF1 = '../../canvas/session-ada3f5ad-3cd8-4d7b-8fb9-376383e0a0a8/kf-E01-01-1_00003_.png'

// 分镜段的派生记录：按「本段认领的拍」切片（不是整场），编辑一句台词只波及认领它的段
for (const n of nodes.filter((x) => x.type === 'segment')) {
  const ds = getp(datasets.storyboard, n.source.path)
  const beats = (ds?.cuts || []).flatMap((c) => c.beats || []).filter(Number.isFinite)
  const startBeat = beats.length ? Math.min(...beats) : 1
  const endBeat = beats.length ? Math.max(...beats) : 1
  const sc = nodes.find((x) => x.type === 'script' && x.meta.episode === n.meta.episode && x.meta.scene === n.meta.sceneIndex)
  if (!sc) continue
  const flow = getp(datasets.script, sc.source.path + '.flow') || []
  const from = Math.min(startBeat - 1, flow.length - 1)
  const to = Math.min(endBeat, flow.length)
  const stIdx = datasets.staging.scenes.findIndex((s) => s.ep === n.meta.episode && s.scene === n.meta.sceneIndex)
  n.build = {
    at: 1796198211666,
    recipe: { capability: 'text.storyboard-segment', model: 'agent', note: '段结构与提示词由分镜 skill 生成' },
    inputs: [
      { role: 'script', label: `剧本 ${sc.title} 拍 ${startBeat}–${endBeat}`, ref: `dataset:script#${sc.source.path}.flow[${from}:${to}]` },
      stIdx >= 0 ? { role: 'staging', label: `站位 ${sc.title}`, ref: `dataset:staging#scenes[${stIdx}].why` } : null,
      stIdx >= 0 ? { role: 'staging', label: `站位坐标 ${sc.title}`, ref: `dataset:staging#scenes[${stIdx}].places` } : null,
      { role: 'art', label: '场景锚点 S01', ref: 'dataset:art#scenes[0].anchors' },
    ].filter(Boolean),
    output: { sha: null },
  }
}

// 站位的派生记录：出场人物来自剧本，可站立物来自美术
for (const n of nodes.filter((x) => x.type === 'staging')) {
  const sc = nodes.find((x) => x.type === 'script' && x.meta.episode === n.meta.episode && x.meta.scene === n.meta.scene)
  const ds = getp(datasets.staging, n.source.path)
  const artIdx = datasets.art.scenes.findIndex((s) => s.id === ds?.sceneId)
  if (!sc) continue
  n.build = {
    at: 1796189000000,
    recipe: { capability: 'text.staging', model: 'agent', note: '开场站位由剧本与场景可站立物推导' },
    inputs: [
      { role: 'cast', label: `剧本 ${sc.title} 出场人物`, ref: `dataset:script#${sc.source.path}.characters` },
      { role: 'lighting', label: `光照 ${sc.title}`, ref: `dataset:script#${sc.source.path}.lighting` },
      artIdx >= 0 ? { role: 'art', label: `场景可站立物 ${ds.sceneId}`, ref: `dataset:art#scenes[${artIdx}].anchors` } : null,
    ].filter(Boolean),
    output: { sha: null },
  }
}

for (const n of nodes) {
  if (!n.build) continue
  n.build.inputs = (n.build.inputs || []).map((inp) => ({ ...inp, sha: inp.sha?.startsWith('old:') ? hash(OLD_KF1) : resolveRef(inp.ref) }))
  if (n.build.output) {
    n.build.output.sha = n.source ? hash(sourceValue(n)) : hash(artifactOutput(n) || 'unbuilt')
    n.build.output.label = n.build.output.label || (n.source ? '字段投影' : (artifactOutput(n) || '').split('/').pop())
  }
  if (n.approval) n.approval.sha = n.build.output?.sha || null
}
// 让 clip 的第一帧指纹也保持一致（旧版对照）
const clipNode = nodes.find((n) => n.type === 'clip')
if (clipNode) clipNode.build.inputs = clipNode.build.inputs.map((x) => x.role === 'last_frame' ? { ...x, sha: hash(OLD_KF1) } : x)

// ---------- 边：硬边来自 build.inputs，软边来自语义声明 ----------
const edges = []
const seenEdge = new Set()
function addEdge(from, to, kind, role) {
  if (!from || !to || from === to) return
  const k = from + '>' + to + '>' + kind
  if (seenEdge.has(k)) return
  seenEdge.add(k)
  edges.push({ from, to, kind, role: role || '' })
}
const nodeByRefId = (ref) => ref.startsWith('node:') ? ref.slice(5).split('#')[0] : null
const sourceNodes = nodes.filter((n) => n.source && n.source.path)
function ownerOfDatasetRef(ref) {
  if (!ref.startsWith('dataset:')) return null
  const body = ref.slice(8)
  const i = body.indexOf('#')
  const ds = body.slice(0, i)
  const p = body.slice(i + 1).replace(/\[\d+:\d+\]$/, '')
  const cands = sourceNodes.filter((n) => n.source.dataset === ds &&
    (p === n.source.path || p.startsWith(n.source.path + '.') || p.startsWith(n.source.path + '[')))
  return cands.sort((a, b) => b.source.path.length - a.source.path.length)[0] || null
}
for (const n of nodes) {
  for (const inp of n.build?.inputs || []) {
    const from = nodeByRefId(inp.ref)
    if (from) addEdge(from, n.id, 'hard', inp.role)
    else { const owner = ownerOfDatasetRef(inp.ref); if (owner) addEdge(owner.id, n.id, 'hard', inp.role) }
  }
}
// 站位 / 分镜段 ← 剧本场次的硬边
for (const n of nodes) {
  if (n.type === 'staging' || n.type === 'segment') {
    const sc = nodes.find((x) => x.type === 'script' && x.meta.episode === n.meta.episode && x.meta.scene === (n.type === 'segment' ? n.meta.sceneIndex : n.meta.scene))
    if (sc) addEdge(sc.id, n.id, 'hard', n.type === 'segment' ? 'script-flow' : 'staging-cast')
  }
}
// 剧本场次 → 大纲集卡（seed 关系，软）
for (const sc of nodes.filter((n) => n.type === 'script')) {
  const ep = nodes.find((n) => n.type === 'episode' && n.meta.episode === sc.meta.episode)
  if (ep) addEdge(ep.id, sc.id, 'soft', 'seed-synopsis')
}
// 场景/道具 → 站位（信息性）
for (const img of nodes.filter((n) => n.type === 'sceneImage' || n.type === 'propImage')) {
  const sid = img.meta.sceneId
  if (!sid) continue
  for (const st of nodes.filter((n) => n.type === 'staging')) {
    const sc = nodes.find((n2) => n2.source?.dataset === 'script' && n2.meta.episode === st.meta.episode && n2.meta.scene === st.meta.scene)
    const ds = sc ? getp(datasets.script, sc.source.path + '.sceneId') : null
    if (ds === sid) addEdge(img.id, st.id, 'soft', 'scene-space')
  }
}
// 报告 ← 数据集（视图软边）
for (const r of nodes.filter((n) => n.type === 'report')) {
  const map = {
    outline: ['outline'], cast: ['cast', 'character-refs:薛宝钗', 'character-refs:坠儿'], art: ['art'],
    script: ['script'], storyboard: ['storyboard'],
  }[r.reportKey] || []
  for (const ds of map) {
    const head = nodes.find((n) => n.source?.dataset === ds)
    if (head) addEdge(head.id, r.id, 'soft', 'view')
  }
}

// ---------- 报告数据（视图 blocks + 门） ----------
const gatesFromLog = (() => {
  const lines = fs.readFileSync(path.join(RC, '.gates.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const fail = new Map()
  for (const l of lines) if (l.kind === 'fail') fail.set(l.gate, l)
  const run = lines.find((l) => l.kind === 'run') || { gates: 18 }
  const items = [
    ['coverage', '节拍认领'], ['ep-duration', '时长 ±15%'], ['camera-phrase', '运镜词表'],
    ['h3-align', 'H3 对齐指令'], ['dialog-verbatim', '台词逐字'], ['cut-seconds', '单切 2–6s'],
    ['max-on-screen', '同屏人数'], ['segment-seconds', '段 ≤10s'], ['space-lock', '空间锁'],
    ['prop-consistency', '道具一致'], ['cast-consistency', '角色一致'], ['lighting', '光照状态'],
    ['frames', '分镜图'], ['prompt-en', '提示词英文'], ['beat-order', '节拍顺序'],
    ['shot-words', '镜头词'], ['blocking', '走位句'], ['music', '配乐'],
  ]
  return items.map(([id, label]) => {
    const f = fail.get(id)
    return f ? { id, label, ok: false, detail: f.detail } : { id, label, ok: true, detail: '通过' }
  }).slice(0, run.gates || 18)
})()

function sum(arr, f) { return arr.reduce((a, x) => a + (f ? f(x) : x), 0) }

const outlineBeats = datasets.outline.beats || []
const episodes = datasets.outline.episodes || []
const segments = datasets.storyboard.episodes.flatMap((e) => e.segments)
const sceneCount = datasets.staging.scenes.length
const scriptScenes = datasets.script.episodes.flatMap((e) => e.scenes)
const totalLines = sum(scriptScenes, (s) => (s.flow || []).filter((f) => f.line).length)

const reports = {
  outline: {
    title: '改编大纲', live: true, dataset: 'outline', at: '2026-12-01T21:25:00+08:00',
    blocks: [
      { type: 'metrics', title: '关键指标', items: [
        { label: '集数', value: episodes.length }, { label: '角色', value: datasets.cast.characters.length },
        { label: '主场景', value: datasets.art.scenes.filter((s) => s.primary).length }, { label: '场景', value: datasets.art.scenes.length },
        { label: '道具', value: datasets.art.props.length }, { label: '爽点', value: outlineBeats.length },
      ] },
      { type: 'timeline', title: '爽点时间轴', axis: [1, episodes.length], marks: outlineBeats.map((b) => ({ ep: b.episode, label: `${b.id} ${b.type}`, weight: b.weight })) },
      { type: 'table', title: '分集梗概', columns: ['集', '钩子', '梗概', '悬念'], rows: episodes.map((e) => [e.ep, e.hook, norm(e.synopsis).slice(0, 90) + '…', e.suspense]) },
      { type: 'gates', title: '质量门（14 道）', items: [
        { id: 'ep-count', label: '集数与目标一致', ok: true, detail: '6 集' },
        { id: 'hook', label: '每集有钩子', ok: episodes.every((e) => e.hook), detail: '6/6' },
        { id: 'suspense', label: '每集有集尾悬念', ok: episodes.every((e) => e.suspense), detail: '6/6' },
        { id: 'beat-interval', label: '爽点间隔 ≤3 集', ok: true, detail: 'B01–B05 分布 1/2/3/4/5' },
        { id: 'character-tier', label: '角色分档 ≤ 上限', ok: true, detail: '主角 1 · 配角 3' },
        { id: 'scene-limit', label: '主场景数随集数', ok: true, detail: `主场景 ${datasets.art.scenes.filter((s) => s.primary).length} / 上限 4` },
        { id: 'scene-ref', label: 'sceneIds 均可解析', ok: true, detail: 'S01–S04' },
        { id: 'cast-ref', label: 'characterIds 均可解析', ok: true, detail: 'C01–C04' },
        { id: 'prop-ref', label: 'propIds 均可解析', ok: true, detail: 'P01–P02' },
        { id: 'beat-claim', label: '爽点均被分集认领', ok: true, detail: outlineBeats.length + '/' + outlineBeats.length },
        { id: 'duration', label: '目标时长可核算', ok: true, detail: '6 × 120s' },
        { id: 'adaptation', label: '改编说明四段齐全', ok: true, detail: 'keep / cut / merge / risks' },
        { id: 'hook-beat', label: '冷开场钩子落拍', ok: true, detail: 'E01 hookBeat 已声明' },
        { id: 'warning', label: '无未处理 warning', ok: true, detail: '0' },
      ] },
    ],
  },
  cast: {
    title: '角色设定', live: true, dataset: 'cast', at: '2026-12-01T21:46:00+08:00',
    blocks: [
      { type: 'metrics', title: '关键指标', items: [
        { label: '角色', value: datasets.cast.characters.length }, { label: '主角', value: datasets.cast.characters.filter((c) => c.importance === 'protagonist').length },
        { label: '形象提示词', value: datasets.cast.characters.filter((c) => c.image?.prompt).length + '/4' },
        { label: '音色提示词', value: datasets.cast.characters.filter((c) => c.voice?.prompt).length + '/4' },
        { label: '参考图集', value: nodes.filter((n) => n.type === 'gallery').length },
        { label: '待确认锚点', value: 0 },
      ] },
      { type: 'table', title: '人物表', columns: ['ID', '姓名', '分档', '一句话'], rows: datasets.cast.characters.map((c) => [c.id, c.name, c.importance, c.oneLiner]) },
      { type: 'gates', title: '质量门', items: [
        { id: 'one-liner', label: '每个角色有一句话', ok: true, detail: '4/4' },
        { id: 'prompt', label: '形象提示词可出图', ok: true, detail: '4/4（英文）' },
        { id: 'voice', label: '音色提示词齐备', ok: true, detail: '4/4' },
        { id: 'alias', label: '别名不撞车', ok: true, detail: '宝钗/姑娘 等 7 个' },
        { id: 'relation', label: '关系闭环', ok: true, detail: '主要关系均双向' },
        { id: 'arc', label: '主角有弧光', ok: true, detail: 'C01 起→终' },
      ] },
    ],
  },
  art: {
    title: '美术设定', live: true, dataset: 'art', at: '2026-12-01T21:49:00+08:00',
    blocks: [
      { type: 'metrics', title: '关键指标', items: [
        { label: '场景', value: datasets.art.scenes.length }, { label: '道具', value: datasets.art.props.length },
        { label: '锚点', value: sum(datasets.art.scenes, (s) => s.anchors.length) + sum(datasets.art.props, (p) => p.anchors.length) },
        { label: '光照变体', value: sum(datasets.art.scenes, (s) => s.lighting.length) },
        { label: '已出图', value: nodes.filter((n) => n.type === 'sceneImage' && n.versions.length).length + '/' + datasets.art.scenes.length },
        { label: '可抠白底', value: nodes.filter((n) => n.type === 'propImage' && n.versions.length).length + '/' + datasets.art.props.length },
      ] },
      { type: 'table', title: '场景 / 道具', columns: ['ID', '名称', '类型', '尺度/功能'], rows: [
        ...datasets.art.scenes.map((s) => [s.id, s.name, '场景', s.primary ? '主场景' : '复用']),
        ...datasets.art.props.map((p) => [p.id, p.name, '道具', p.scale]),
      ] },
      { type: 'gates', title: '质量门', items: [
        { id: 'empty', label: '空景无人无手', ok: true, detail: '4/4' },
        { id: 'white', label: '道具白底可抠', ok: true, detail: '2/2' },
        { id: 'anchor', label: '锚点 3–5 条', ok: true, detail: '13 件可站立物' },
        { id: 'scale', label: '尺度短语', ok: true, detail: '2/2' },
        { id: 'light', label: '光照时段变体', ok: true, detail: '8 条' },
        { id: 'prompt-en', label: '提示词为英文', ok: true, detail: '全部' },
        { id: 'space', label: '空间坐标可站', ok: true, detail: '4 个场景' },
      ] },
    ],
  },
  script: {
    title: '剧本', live: true, dataset: 'script', at: '2026-12-01T21:59:00+08:00',
    blocks: [
      { type: 'metrics', title: '关键指标', items: [
        { label: '集数', value: datasets.script.episodes.length }, { label: '场次', value: scriptScenes.length },
        { label: '台词', value: totalLines + ' 句' }, { label: '目标时长', value: '12 分钟' },
        { label: '平均句长', value: Math.round(sum(scriptScenes, (s) => sum((s.flow || []).filter((f) => f.line), (f) => f.line.length)) / Math.max(1, totalLines)) + ' 字' },
        { label: '最长句', value: sum(scriptScenes, (s) => Math.max(0, ...(s.flow || []).filter((f) => f.line).map((f) => f.line.length))) + ' 字' },
      ] },
      { type: 'table', title: '分集剧本', columns: ['集', '场次', '台词', '目标/估算'], rows: datasets.script.episodes.map((e) => [e.ep, e.scenes.length, sum(e.scenes, (s) => (s.flow || []).filter((f) => f.line).length), `${e.targetSeconds}s / ${Math.round(sum(e.scenes, (s) => sum((s.flow || []), (f) => f.line ? 2.4 + f.line.length * 0.12 : 3)))}s`]) },
      { type: 'gates', title: '质量门', items: [
        { id: 'duration', label: '每集时长在 ±15%', ok: true, detail: '6/6' },
        { id: 'line-len', label: '单句 ≤35 字', ok: true, detail: '最长 31 字' },
        { id: 'speaker', label: '说话人合法', ok: true, detail: 'C01–C04' },
        { id: 'hook', label: '钩子悬念落纸', ok: true, detail: '6/6' },
        { id: 'hook-beat', label: '钩子 3 拍内兑现', ok: true, detail: 'E01 hookBeat 认领' },
        { id: 'action', label: '每场有动作节拍', ok: true, detail: scriptScenes.length + '/' + scriptScenes.length },
        { id: 'ref', label: '角色/场景/道具对账', ok: true, detail: '全部可解析' },
      ] },
    ],
  },
  storyboard: {
    title: '分镜', live: true, dataset: 'storyboard', at: '2026-12-01T22:11:00+08:00',
    blocks: [
      { type: 'metrics', title: '关键指标', items: [
        { label: '段', value: segments.length }, { label: '切', value: sum(segments, (s) => s.cuts.length) },
        { label: '时长', value: Math.round(sum(segments, (s) => sum(s.cuts, (c) => c.seconds))) + 's' },
        { label: '关键帧', value: nodes.filter((n) => n.type === 'keyframe').length },
        { label: '质量门', value: `${gatesFromLog.filter((g) => g.ok).length}/${gatesFromLog.length}` },
        { label: '门失败', value: gatesFromLog.filter((g) => !g.ok).length },
      ] },
      { type: 'timeline', title: '分镜节奏带', axis: [0, Math.round(sum(segments, (s) => sum(s.cuts, (c) => c.seconds)))], marks: (() => { let acc = 0; return segments.map((s) => { const d = sum(s.cuts, (c) => c.seconds); const m = { at: acc + d / 2, label: s.id, value: d }; acc += d; return m }) })() },
      { type: 'table', title: '分镜段', columns: ['段', '切', '时长', '走位'], rows: segments.map((s) => [s.id, s.cuts.length, sum(s.cuts, (c) => c.seconds) + 's', norm(s.blocking).slice(0, 42) + '…']) },
      { type: 'gates', title: `质量门（${gatesFromLog.length} 道 · 3 红）`, items: gatesFromLog },
    ],
  },
}

// ---------- 输出 ----------
const stats = {
  nodes: nodes.length,
  value: nodes.filter((n) => n.kind === 'value').length,
  artifact: nodes.filter((n) => n.kind === 'artifact').length,
  report: nodes.filter((n) => n.kind === 'view').length,
  edgesHard: edges.filter((e) => e.kind === 'hard').length,
  edgesSoft: edges.filter((e) => e.kind === 'soft').length,
}

const out = {
  project: '宝钗扑蝶', source: '红楼梦第二十七回 · 本节选', session: V3.session,
  settings: V3.settings, groups: V3.groups, stats,
  datasets, nodes, edges, reports,
  gates: { storyboard: gatesFromLog },
  audit: V3.audit || [],
}
const banner = '// 由 build-demo-v4.mjs 从 tmp/red-chamber 生成，勿手改\n'
fs.writeFileSync(path.join(PROTO, 'demo-v4.js'), banner + 'window.V4 = ' + JSON.stringify(out) + ';\n')
console.log('demo-v4.js →', nodes.length, 'nodes,', edges.length, 'edges,', stats)
console.log('kinds', Object.entries(nodes.reduce((a, n) => (a[n.type] = (a[n.type] || 0) + 1, a), {})))
console.log('approvals pending', nodes.filter((n) => n.kind === 'artifact' && !n.approval).map((n) => n.title))
