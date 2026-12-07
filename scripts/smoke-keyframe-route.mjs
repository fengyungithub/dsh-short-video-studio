/**
 * scripts/smoke-keyframe-route.mjs —— cut-image 端点（C 方案）的整链路自检
 *
 * 用真插件路由 + 桩生成工具（不碰 ComfyUI），验证：
 *   ① 抽卡创建/复用 canonical 帧节点 `kf-<段号>-<切序>`（kind=image、分组 ⑥ 分镜图、meta.role=keyframe）
 *   ② 第二次抽卡是**同节点追加版本**（versions 2 项、currentVersion=2、节点数不变）
 *   ③ 段卡 `cuts[i].picture` / `cuts[i].keyframeId` 双写（画布 data/values 快照 + storyboard.json）
 *   ④ JSON 回写剔掉前端派生的 index/start；分组顺序插好
 *   ⑤ 参考规则：角色（特写优先 face-front，其余 front-full）→ 场景空景图 → 道具图；
 *      缺图必须 warning；`meta.refSpec`（语义来源）与 `meta.references`（本次解析）落在帧节点上
 *   ⑥ 重抽（/generate）时按 refSpec **重新解析**——场景图后来补上也能吃到
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply, _internals } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-kf-route-'))
const SID = 'kf'
const canvasDir = join(ws, 'canvas', SID)
mkdirSync(canvasDir, { recursive: true })
mkdirSync(join(ws, 'out'), { recursive: true })
const projectFile = join(canvasDir, 'project.json')
const boardRel = 'out/storyboard.json'
const boardAbs = join(ws, boardRel)
const media = (name) => { writeFileSync(join(canvasDir, name), 'png'); return `canvas/${SID}/${name}` }

const F = {
  front: media('char-front.png'),
  face: media('char-face.png'),
  scene: media('scene-S01.png'),
  prop: media('prop-P01.png'),
}

const board = {
  aspectRatio: '16:9',
  episodes: [{
    ep: 1,
    segments: [{
      id: 'E01-01', sceneIndex: 1, h3Prompt: 'x', blocking: '', soundscape: '', music: '',
      cuts: [
        { seconds: 2.5, size: 'wide', camera: 'Tracking Shot', characters: ['C01'], props: ['P01'], frame: '全景——她沿路向北走' },
        { seconds: 2.5, size: 'close', camera: 'Static Shot', characters: ['C01'], props: [], frame: '特写——侧脸' },
      ],
    }],
  }],
}
writeFileSync(boardAbs, JSON.stringify(board, null, 2))
writeFileSync(join(ws, 'out', 'outline.json'), JSON.stringify({ characters: [{ id: 'C01', name: '薛宝钗' }] }, null, 2))

const segmentNode = {
  id: 'seg-1', kind: 'entity', title: 'E01-01 分镜段', group: '⑥ 分镜',
  params: {
    key: 'storyboard:episodes[0].segments[0]',
    entityId: 'storyboard:segment:E01-01',
    source: { dataset: 'storyboard', path: 'episodes[0].segments[0]' },
    view: { theme: 'novel-storyboard/segment', writeback: ['h3Prompt', 'blocking', 'soundscape', 'music', 'cuts'] },
    fields: [], values: { cuts: [] },
    data: {
      id: 'E01-01', sceneIndex: 1, duration: 5,
      cuts: board.episodes[0].segments[0].cuts.map((c, i) => ({ ...c, index: i, start: i * 2.5 })),
    },
  },
}
const project = {
  schemaVersion: 2, sessionId: SID,
  settings: { groupOrder: ['项目配置', '⑥ 分镜', '⑥ 分镜报告'] },
  approvals: {}, askLedger: {},
  datasets: { storyboard: { jsonPath: boardRel, rev: 0 }, outline: { jsonPath: 'out/outline.json', rev: 0 } },
  nodes: [
    segmentNode,
    {
      id: 'ref-1', kind: 'entity', title: '薛宝钗 参考图集', group: '② 角色参考图集',
      params: {
        meta: { assetType: 'character-refs', character: '薛宝钗' },
        fields: [{ key: 'views', type: 'mediaList' }],
        values: { views: [{ view: 'front-full', file: F.front }, { view: 'face-front', file: F.face }] },
      },
    },
    {
      id: 'scene-1', kind: 'entity', title: 'S01 大观园花径柳堤', group: '③ 场景卡',
      params: {
        meta: { assetKind: 'scene', assetId: 'S01', index: 0 },
        fields: [{ key: 'image', type: 'media' }],
        values: {
          image: F.scene,
          // 场景卡的空间真相源（P2：要拼进关键帧提示词）
          space: {
            camera: { yaw: 0, pos: [0.5, 0.95], heightM: 1.6 },
            items: [
              { name: '冰裂纹卵石路', alt: 'cracked-ice pebble path', plan: [0.34, 0.3, 0.62, 0.96], on: true },
              { name: '三叠湖石', alt: 'three stacked rocks', plan: [0.66, 0.28, 0.92, 0.6], on: true },
            ],
          },
        },
      },
    },
    { id: 'prop-1', kind: 'entity', title: 'P01 洒金折扇', group: '③ 道具卡', params: { meta: { assetKind: 'prop', assetId: 'P01', index: 0 }, fields: [{ key: 'image', type: 'media' }], values: { image: F.prop } } },
  ],
}
const writeProject = (p) => writeFileSync(projectFile, JSON.stringify(p, null, 2))
writeProject(project)

const tools = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { tools.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(tools.map((t) => [t.name, t]))

// 桩生成工具：模拟「同 nodeId 追加版本」，并记下最后一次调用的 ref_nodes
let lastGen = null
T.comfy_generate_image = {
  async execute(args) {
    lastGen = { ...args }
    const p = JSON.parse(readFileSync(projectFile, 'utf8'))
    const n = p.nodes.find((x) => x.id === args.nodeId)
    if (!n) return { ok: false, error: `桩：节点不存在 ${args.nodeId}` }
    const v = (Array.isArray(n.params?.versions) ? n.params.versions.length : 0) + 1
    const m = media(`gen-${args.nodeId}-v${v}.png`)
    n.media = m
    n.params = { ...(n.params || {}) }
    n.params.versions = [...(Array.isArray(n.params.versions) ? n.params.versions : []), { v, media: m, recipe: { ref_nodes: args.ref_nodes || [] } }]
    n.params.currentVersion = v
    writeProject(p)
    return { ok: true, nodeId: args.nodeId, media: m, warnings: [] }
  },
}
const api = _internals.makeRoutes({ token: 'tk', tools: T })
async function postJson(path, body) {
  const text = JSON.stringify(body)
  const req = {
    method: 'POST',
    headers: { 'x-dsh-svs-token': 'tk' },
    url: `http://localhost${_internals.ROUTE_ROOT}/api${path}?sessionId=${SID}&workspaceId=w`,
    async *[Symbol.asyncIterator]() { yield Buffer.from(text) },
  }
  const out = { status: 0, body: null }
  const res = {
    headersSent: false,
    writeHead(status) { out.status = status; this.headersSent = true },
    end(payload) { out.body = payload ? JSON.parse(payload) : null },
    destroy() {}, on() {},
  }
  try {
    await api.handleApi({ workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] } }, req, res, new URL(req.url, 'http://localhost'))
  } catch (e) {
    out.status = Number(e?.status) || 500
    out.body = { ok: false, error: e?.message || String(e) }
  }
  return out
}
const readProject = () => JSON.parse(readFileSync(projectFile, 'utf8'))
const readBoard = () => JSON.parse(readFileSync(boardAbs, 'utf8'))
const nodeOf = (id) => readProject().nodes.find((n) => n.id === id)

/** 宿主对工具返回值做 lossless JSON 校验：undefined / NaN / Infinity / -0 / 函数 / 空洞都会被判 invalid output。 */
const isLossless = (v) => {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return true
  if (typeof v === 'number') return Number.isFinite(v) && !Object.is(v, -0)
  if (typeof v !== 'object') return false
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) if (!Object.hasOwn(v, i) || !isLossless(v[i])) return false
    return true
  }
  return Object.entries(v).every(([, x]) => isLossless(x))
}

console.log('# 1 抽卡 cut0（全景）：角色 + 场景 + 道具 三张参考')
{
  const r = await postJson('/canvas/node/seg-1/cut-image', { targetPath: 'cuts.0.picture', prompt: '全景——她沿路向北走' })
  ok(r.status === 200 && r.body?.ok, '端点 200', JSON.stringify(r.body).slice(0, 200))
  ok(r.body?.keyframeId === 'kf-E01-01-0', 'canonical 帧 id', r.body?.keyframeId)
  ok(r.body?.capability === 'image.image2image', '走图生图')
  ok(lastGen?.ref_nodes?.length === 3, 'ref_nodes = 3（角色/场景/道具）', String(lastGen?.ref_nodes?.length))
  ok(lastGen?.ref_nodes?.[0] === F.front, '全景优先 front-full', String(lastGen?.ref_nodes?.[0]))
  ok(lastGen?.ref_nodes?.includes(F.scene), '场景空景图进了参考')
  ok(lastGen?.ref_nodes?.includes(F.prop), '道具图进了参考')
  ok(!r.body?.warnings?.some((w) => /场景图未出/.test(w)), '场景图已出，不该有缺图 warning')
  // P2：场景卡的 space 拼进生成用提示词（frame + 空间提示），并记在 meta 上
  ok(String(lastGen?.prompt).includes('Seen from the south end at eye height, looking north.'), 'space 视角句进了提示词')
  ok(String(lastGen?.prompt).includes('cracked-ice pebble path'), 'space 布局（item alt + 侧别/景深）进了提示词')
  ok(/Layout:/.test(String(nodeOf('kf-E01-01-0')?.params?.meta?.spaceHint || '')), 'meta.spaceHint 记了布局')

  const kf = nodeOf('kf-E01-01-0')
  ok(kf?.kind === 'image' && kf?.group === '⑥ 分镜图', '节点 kind/分组')
  ok(kf?.params?.meta?.role === 'keyframe', 'meta.role')
  const spec = kf?.params?.meta?.refSpec || {}
  ok(spec.characters?.[0] === 'C01' && spec.props?.[0] === 'P01' && spec.sceneIndex === 1, 'meta.refSpec（语义来源）', JSON.stringify(spec))
  const refsMeta = kf?.params?.meta?.references || {}
  ok(refsMeta.characters?.[0]?.name === '薛宝钗' && refsMeta.characters?.[0]?.view === 'front-full', 'references.characters')
  ok(refsMeta.scene?.id === 'S01' && refsMeta.scene?.file === F.scene, 'references.scene')
  ok(refsMeta.props?.[0]?.id === 'P01' && refsMeta.props?.[0]?.file === F.prop, 'references.props')

  const seg = nodeOf('seg-1')
  ok(seg.params.data.cuts[0].picture === kf.media && seg.params.data.cuts[0].keyframeId === 'kf-E01-01-0', '指针双写（data）')
  ok(seg.params.values.cuts[0]?.picture === kf.media, 'values 快照同步')
  const b = readBoard()
  ok(b.episodes[0].segments[0].cuts[0].keyframeId === 'kf-E01-01-0' && b.episodes[0].segments[0].cuts[0].picture === kf.media, 'JSON 双写')
  ok(!('index' in b.episodes[0].segments[0].cuts[0]) && !('start' in b.episodes[0].segments[0].cuts[0]), 'JSON 不落 index/start')
  ok(readProject().settings.groupOrder.indexOf('⑥ 分镜图') === readProject().settings.groupOrder.indexOf('⑥ 分镜') + 1, '分组顺序')
}

console.log('# 2 再抽一次：同节点追加版本，不新增节点')
{
  const before = readProject().nodes.length
  const r = await postJson('/canvas/node/seg-1/cut-image', { targetPath: 'cuts.0.picture', prompt: '重抽' })
  const p = readProject()
  ok(p.nodes.length === before, '节点数不变')
  const kf = p.nodes.find((n) => n.id === 'kf-E01-01-0')
  ok(kf.params.currentVersion === 2 && kf.params.versions.length === 2, '版本 2')
  ok(p.nodes.find((n) => n.id === 'seg-1').params.data.cuts[0].picture === kf.media, '指针跟最新版')
  ok(r.body?.keyframeId === 'kf-E01-01-0', '同一帧 id')
}

console.log('# 3 特写 cut1：角色取 face-front')
{
  const r = await postJson('/canvas/node/seg-1/cut-image', { targetPath: 'cuts.1.picture', prompt: '特写' })
  ok(r.body?.keyframeId === 'kf-E01-01-1', '第二切独立帧节点')
  ok(lastGen?.ref_nodes?.[0] === F.face, '特写优先 face-front', String(lastGen?.ref_nodes?.[0]))
  const kf = nodeOf('kf-E01-01-1')
  ok(kf.params.meta.references?.characters?.[0]?.view === 'face-front', 'references 记录 face-front')
  ok(kf.params.meta.refSpec?.closeup === true, 'refSpec.closeup=true')
}

console.log('# 4 场景图缺失：warning + references.file=null，但照样出图')
{
  const p = readProject()
  const scene = p.nodes.find((n) => n.id === 'scene-1')
  scene.params.values.image = ''
  writeProject(p)
  const r = await postJson('/canvas/node/seg-1/cut-image', { targetPath: 'cuts.0.picture', prompt: '场景图还没出' })
  ok(r.status === 200, '仍能生成（不阻断）')
  ok(r.body?.warnings?.some((w) => /场景 S01 场景图未出/.test(w)), '给出缺场景 warning', JSON.stringify(r.body?.warnings))
  ok(!lastGen?.ref_nodes?.includes(F.scene), '缺图时不含场景参考')
  ok(nodeOf('kf-E01-01-0').params.meta.references?.scene?.file === null, 'references.scene.file=null')
}

console.log('# 5 重抽走 refSpec 重新解析：补上场景图后 /generate 自动带上')
{
  const p = readProject()
  const scene = p.nodes.find((n) => n.id === 'scene-1')
  writeFileSync(join(ws, F.scene), 'png')
  scene.params.values.image = F.scene
  writeProject(p)
  lastGen = null
  const r = await postJson('/canvas/node/kf-E01-01-0/generate', {})
  ok(r.status === 200, '/generate 200', JSON.stringify(r.body).slice(0, 160))
  ok(lastGen?.ref_nodes?.includes(F.scene), '重抽按当前画布解析，场景参考回来了', JSON.stringify(lastGen?.ref_nodes))
  ok(nodeOf('kf-E01-01-0').params.meta.references?.scene?.file === F.scene, 'meta.references 同步更新')
  // 帧节点是产物真相源：它重抽之后，段卡指针必须跟着走（否则 cuts[i].picture 指向旧图）
  const kfNow = nodeOf('kf-E01-01-0')
  ok(nodeOf('seg-1').params.data.cuts[0].picture === kfNow.media, '重抽后段卡指针同步到新图')
  ok(readBoard().episodes[0].segments[0].cuts[0].picture === kfNow.media, '重抽后 JSON 指针同步')
}

console.log('# 6 非法 targetPath 直接拒绝')
{
  const r = await postJson('/canvas/node/seg-1/cut-image', { targetPath: 'cuts.0.frame', prompt: 'x' })
  ok(r.status === 400, '400', String(r.status))
}

console.log('# 7 agent 工具路径：只给 segment_id 也能出帧并回写')
{
  const fakeCtx = {
    workspaceRegistry: {
      get: () => ({ id: 'w', path: ws, sessionIds: [SID] }),
      list: () => [{ id: 'w', path: ws, sessionIds: [SID] }],
    },
  }
  const execCtx = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }
  const r = await _internals.runKeyframeGenerate(
    fakeCtx,
    { segment_id: 'E01-01', cut_index: 1, prompt: '特写——侧脸' },
    execCtx,
    T.comfy_generate_image,
  )
  ok(r?.ok === true, 'segment_id 能反查到段卡并生成', JSON.stringify(r).slice(0, 200))
  ok(r?.keyframeNodeId === 'kf-E01-01-1', 'canonical id 按段号算', r?.keyframeNodeId)
  ok(r?.node && r.node.id === 'seg-1', '返回段卡节点（segment_id 路径也要有）', String(r?.node))
  // 宿主按 lossless JSON 校验工具返回值：undefined 字段会让整次调用报 invalid output
  ok(String(JSON.stringify(r)).includes('"node":{"id":"seg-1"'), '返回值可 JSON 往返（node 不能是 undefined）', JSON.stringify(r).slice(0, 120))
  ok(isLossless(r), '返回值整体是 lossless JSON（宿主契约）', JSON.stringify(r).slice(0, 160))
  ok(nodeOf('seg-1').params.data.cuts[1].picture === nodeOf('kf-E01-01-1').media, 'cuts[1].picture 回写')
  ok(readBoard().episodes[0].segments[0].cuts[1].keyframeId === 'kf-E01-01-1', 'storyboard.json 指针回写')

  // 段号不存在 / 二选一都不给 → 明确报错，不静默
  const miss = await _internals.runKeyframeGenerate(fakeCtx, { segment_id: 'E09-99', cut_index: 0 }, execCtx, T.comfy_generate_image)
    .then(() => null, (e) => e)
  ok(Boolean(miss) && /分镜段节点不存在/.test(miss.message || ''), '未知段号报 404', miss?.message)
  const none = await _internals.runKeyframeGenerate(fakeCtx, { cut_index: 0 }, execCtx, T.comfy_generate_image)
    .then(() => null, (e) => e)
  ok(Boolean(none) && /segment_node_id \/ segment_id/.test(none.message || ''), '两个 id 都不给时报错', none?.message)
}

console.log(`\n${failed ? '✗' : '✓'} smoke-keyframe-route：${passed} 通过 / ${failed} 失败`)
process.exit(failed ? 1 : 0)
