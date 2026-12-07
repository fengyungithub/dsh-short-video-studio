/**
 * scripts/smoke-ref-video.mjs — 参考视频（H3 Ref2VA 的 ref_videos）接入冒烟。
 *
 * 覆盖：
 *  1) 清单侧：所有 ref2v 清单都声明了 params.ref_videos，且形态正确（via=node + LoadVideo + GetVideoComponents 前处理）；
 *  2) 图编译：给了 ref_videos 就长出 LoadVideo → GetVideoComponents → ref_videos.ref_video_N；
 *  3) 不给 ref_videos 时图**逐节点等价**于不带该参数的编译（零回归）；
 *  4) 多段参考视频的节点 id 不冲突、下标递增；
 *  5) 校验：video inject 允许 via=node，非法 via 仍拒绝。
 *
 * 纯图编译，不触网、不调 ComfyUI。
 * 用法：node scripts/smoke-ref-video.mjs
 */

process.env.DSH_SVS_CONFIG = process.env.DSH_SVS_CONFIG || '/nonexistent/svs-smoke-config.json'

import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { loadBuiltinManifests, buildGraphFromManifest, validateManifest } from '../lib/manifest.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const workflowsDir = join(__dirname, '..', 'workflows')

let failures = 0
let passed = 0
function ok(cond, msg) {
  if (cond) { passed++; console.log('  ok - ' + msg) }
  else { failures++; console.error('  ✗ ' + msg) }
}

const { manifests } = loadBuiltinManifests(workflowsDir)
const ref2v = manifests.filter((m) => m.capability === 'video.reference2video')
ok(ref2v.length > 0, `找到 ${ref2v.length} 份 ref2v 清单`)

// ---------- 1. 清单声明 ----------
console.log('# 清单声明')
const missing = ref2v.filter((m) => m.params?.ref_videos === undefined)
ok(missing.length === 0, '所有 ref2v 清单都声明 ref_videos', missing.map((m) => m.id).slice(0, 3).join(', '))

const bad = []
for (const m of ref2v) {
  const p = m.params?.ref_videos
  if (!p) continue
  if (p.inject !== 'video') bad.push(`${m.id}: inject=${p.inject}`)
  if (p.via !== 'node') bad.push(`${m.id}: via=${p.via}`)
  if (p.node !== 'LoadVideo') bad.push(`${m.id}: node=${p.node}`)
  if (!Array.isArray(p.preprocess) || p.preprocess[0]?.class_type !== 'GetVideoComponents') bad.push(`${m.id}: preprocess`)
  if (p.max !== 3) bad.push(`${m.id}: max=${p.max}`)
}
ok(bad.length === 0, 'ref_videos 形态一致（video / via=node / LoadVideo / GetVideoComponents / max=3）', bad.slice(0, 3).join('; '))

// ---------- 2. 图编译：带 ref_videos ----------
console.log('# 图编译')
const m = ref2v.find((x) => x.modes && Object.keys(x.modes).length) || ref2v[0]
const modeName = Object.keys(m.modes || {})[0]

function build(job) {
  return buildGraphFromManifest(m, { mode: modeName, prompt: 'p', width: 832, height: 480, length: 124, ...job })
}

const withVideos = build({ ref_videos: ['white-model.mp4'] })
const classes = Object.values(withVideos).map((n) => n.class_type)
ok(classes.includes('LoadVideo'), '长出 LoadVideo 节点')
ok(classes.includes('GetVideoComponents'), '长出 GetVideoComponents 节点')

const ref5 = Object.entries(withVideos).find(([, n]) => n.class_type === 'MiniMaxH3ReferenceToVideo')
ok(Boolean(ref5), '找到 MiniMaxH3ReferenceToVideo')
const videoWiring = ref5 ? Object.entries(ref5[1].inputs).filter(([k]) => k.startsWith('ref_videos.')) : []
ok(videoWiring.length === 1, 'ref_videos 槽位接 1 段', String(videoWiring.length))

// 接线完整：ref_videos.ref_video_0 → GetVideoComponents(0)，其 video 输入 → LoadVideo(0)
if (videoWiring.length === 1) {
  const [field, link] = videoWiring[0]
  ok(field === 'ref_videos.ref_video_0', '字段名 ref_videos.ref_video_0', field)
  const compNode = withVideos[link[0]]
  ok(compNode?.class_type === 'GetVideoComponents', '指向 GetVideoComponents', compNode?.class_type)
  const loadLink = compNode?.inputs?.video
  ok(Array.isArray(loadLink) && withVideos[loadLink[0]]?.class_type === 'LoadVideo', 'GetVideoComponents 上游是 LoadVideo')
  ok(withVideos[loadLink[0]].inputs.file === 'white-model.mp4', 'LoadVideo.file 落盘文件名', withVideos[loadLink[0]]?.inputs?.file)
}

// ---------- 3. 不带 ref_videos：零回归 ----------
console.log('# 零回归')
const without = build({})
const withEmpty = build({ ref_videos: [] })
const a = JSON.stringify(without)
const b = JSON.stringify(withEmpty)
ok(a === b, '传空数组与不传，编译结果完全一致')
ok(!Object.values(without).some((n) => n.class_type === 'LoadVideo'), '不传时不长出 LoadVideo')

// ---------- 4. 多段 ----------
console.log('# 多段')
const multi = build({ ref_videos: ['a.mp4', 'b.mp4', 'c.mp4'] })
const multiWiring = Object.entries(
  Object.entries(multi).find(([, n]) => n.class_type === 'MiniMaxH3ReferenceToVideo')[1].inputs,
).filter(([k]) => k.startsWith('ref_videos.'))
ok(multiWiring.length === 3, '3 段参考视频 → 3 个槽位', String(multiWiring.length))
const fields = multiWiring.map(([k]) => k).sort()
ok(JSON.stringify(fields) === JSON.stringify(['ref_videos.ref_video_0', 'ref_videos.ref_video_1', 'ref_videos.ref_video_2']), '下标连续递增', fields.join(','))
const loadNodes = Object.values(multi).filter((n) => n.class_type === 'LoadVideo').map((n) => n.inputs.file).sort()
ok(JSON.stringify(loadNodes) === JSON.stringify(['a.mp4', 'b.mp4', 'c.mp4']), '三个视频各自一个 LoadVideo', loadNodes.join(','))
const ids = Object.keys(multi)
ok(new Set(ids).size === ids.length, '节点 id 无重复')

// ---------- 5. 校验 ----------
console.log('# 清单校验')
function tryValidate(patch) {
  const clone = JSON.parse(JSON.stringify(m))
  clone.id = 'smoke-ref-video-probe'
  clone.params = clone.params || {}
  clone.params.ref_videos = { ...clone.params.ref_videos, ...patch }
  try {
    const r = validateManifest(clone, 'smoke')
    if (Array.isArray(r)) return r.length ? r.join('; ') : null
    if (r && r.ok === false) return (r.errors || []).join('; ') || 'invalid'
    return null
  } catch (e) { return String(e && e.message ? e.message : e) }
}
ok(tryValidate({ via: 'node' }) === null, 'video via=node 合法')
const errBadVia = tryValidate({ via: 'telepathy' })
ok(errBadVia !== null && /via/.test(errBadVia), 'ilk via 被拒', String(errBadVia).slice(0, 60))
const errBadPre = tryValidate({ preprocess: 'nope' })
ok(errBadPre !== null && /preprocess/.test(errBadPre), 'preprocess 非数组被拒', String(errBadPre).slice(0, 60))

console.log(`\n${passed} checks passed, ${failures} failed`)
if (failures) process.exit(1)
