/**
 * 画布投影生成器 v2 —— 按「阅读 / 确认 / 工具」三层重构粒度。
 *
 * 用户定的形态：
 *   1. 阅读类（outline / cast / art / script / storyboard 的 report.html）→ **每份 1 个嵌入节点**
 *   2. 需要确认的资产（角色卡 / 场景卡 / 分镜卡 / 视频片段）→ **产物 + 提示词合一张卡**
 *      可编辑、可回写、可重新生成
 *   3. staging-report.html → **嵌套 + 可拖拽**，改完写回同步
 *
 * 输出两类清单：
 *   /tmp/project-nodes.json   要写入的文本/表格/嵌入节点
 *   /tmp/asset-cards.json     资产卡规格（产物文件 + 提示词 + 回写坐标），由 write-assets.mjs 落盘
 */
import fs from 'node:fs'
import { join } from 'node:path'

const DIR = process.argv[2] || '.'
const load = (f) => JSON.parse(fs.readFileSync(join(DIR, f), 'utf8'))

const outline = load('渡口-outline.json')
const cast = load('渡口-cast.json')
const art = load('渡口-art.json')
const script = load('渡口-script.json')
const staging = load('渡口-staging.json')
const storyboard = load('渡口-storyboard.json')

const nodes = []
const add = (o) => nodes.push(o)
const castByName = Object.fromEntries((cast.characters || []).map((c) => [c.name, c]))

// ============================================================
// 层 1 · 阅读类报告（每份一个嵌入节点）
// ============================================================
const REPORTS = [
  ['outline', 'reports/outline.html', '① 阅读 · 改编大纲', '改编说明 / 人物表 / 爽点表 / 分集梗概 / 资产清单，14 道质量门'],
  ['cast', 'reports/cast.html', '② 阅读 · 角色表', '四角色的画像 / 形象提示词 / 音色提示词，含关系与原文引用'],
  ['art', 'reports/art.html', '③ 阅读 · 美术设定', '场景一致性锚点 + 光照变体 + 道具状态，10 道质量门'],
  ['script', 'reports/script.html', '④ 阅读 · 剧本', '6 集 / 9 场 / 123 句台词，时长仪表 + 按角色台词本'],
  ['storyboard', 'reports/storyboard.html', '⑥ 阅读 · 分镜', '10 段 / 34 切，分镜节奏带 + 生成批次单 + 配音对齐单'],
]
for (const [dataset, path, title, note] of REPORTS) {
  add({
    kind: 'text', embed: path, group: '阅读', title,
    content: `📄 ${note}\n\n（报告可直接在画布上滚动阅读；数据改动请改对应的资产卡）`,
    source: { dataset, path: 'report', fields: [] },
  })
}

// ============================================================
// 层 3 · 工具类：staging 报告（嵌套 + 可拖拽 + 回写）
// ============================================================
add({
  kind: 'text', embed: 'reports/staging.html', height: 1000, group: '工具',
  title: '⑤ 站位工具（可拖拽，改完自动回写）',
  content: '🖱 拖动平面上的人调整站位 → 点「导出 JSON」→ 自动回写 staging.json（只写改过的场次）',
  source: { dataset: 'staging', path: 'report', fields: [] },
})

// ============================================================
// 层 2 · 资产卡（产物 + 提示词合一张卡）
// 这些交给 write-assets.mjs：先出图/出视频，再把节点写成「媒体 + 提示词」
// ============================================================
const cards = []

// 2a 角色卡
for (const c of cast.characters || []) {
  const i = cast.characters.indexOf(c)
  const img = c.image || {}
  cards.push({
    kind: 'character', group: '资产 · 角色卡',
    title: `${c.name} 角色卡`,
    prompt: img.prompt || '',
    negative: img.negativePrompt || '',
    ratio: '2:3', width: 1056, height: 1584,
    source: { dataset: 'cast', path: `characters[${i}]`, fields: ['image.prompt'] },
    promptLabel: '形象提示词',
    cardVariant: 'single', character: c.name,
    extra: { oneLiner: c.oneLiner, temperament: c.persona?.temperament },
  })
}

// 2b 场景卡
for (const sc of art.scenes || []) {
  const i = art.scenes.indexOf(sc)
  cards.push({
    kind: 'scene', group: '资产 · 场景卡',
    title: `${sc.id} ${sc.name} 场景卡`,
    prompt: sc.image?.prompt || '',
    ratio: '16:9', width: 1344, height: 768,
    source: { dataset: 'art', path: `scenes[${i}]`, fields: ['image.prompt'] },
    promptLabel: '空景提示词',
    extra: { anchors: sc.anchors, summary: sc.summary },
  })
}

// 2c 分镜卡（E01 全 34 切，按段分组）
for (const ep of storyboard.episodes || []) {
  for (const seg of ep.segments || []) {
    const ei = storyboard.episodes.indexOf(ep)
    const si = ep.segments.indexOf(seg)
    for (const cut of seg.cuts || []) {
      const ci = seg.cuts.indexOf(cut)
      cards.push({
        kind: 'shot', group: `资产 · 分镜卡 ${seg.id}`,
        title: `${seg.id}-f${ci + 1}`,
        prompt: cut.frame || '',
        ratio: '16:9', width: 1344, height: 768,
        source: { dataset: 'storyboard', path: `episodes[${ei}].segments[${si}].cuts[${ci}]`, fields: ['frame'] },
        promptLabel: '出图提示词',
        extra: { size: cut.size, camera: cut.camera, seconds: cut.seconds, characters: cut.characters },
      })
    }
  }
}

// 2d 视频片段
for (const ep of storyboard.episodes || []) {
  for (const seg of ep.segments || []) {
    const ei = storyboard.episodes.indexOf(ep)
    const si = ep.segments.indexOf(seg)
    cards.push({
      kind: 'clip', group: `资产 · 片段 ${seg.id}`,
      title: `${seg.id} 片段`,
      prompt: seg.h3Prompt || '',
      length: Math.min(277, Math.round(seg.cuts.reduce((a, c) => a + Number(c.seconds || 0), 0) * 24)),
      source: { dataset: 'storyboard', path: `episodes[${ei}].segments[${si}]`, fields: ['h3Prompt'] },
      promptLabel: '视频提示词（h3Prompt）',
      refCuts: (seg.cuts || []).map((_, k) => `${seg.id}-f${k + 1}`),
      extra: { seconds: seg.cuts.reduce((a, c) => a + Number(c.seconds || 0), 0), cuts: (seg.cuts || []).length },
    })
  }
}

fs.writeFileSync('/tmp/project-nodes.json', JSON.stringify(nodes, null, 2))
fs.writeFileSync('/tmp/asset-cards.json', JSON.stringify(cards, null, 2))

const byGroup = {}
for (const n of nodes) byGroup[n.group] = (byGroup[n.group] || 0) + 1
const byKind = {}
for (const c of cards) byKind[c.kind] = (byKind[c.kind] || 0) + 1
console.log('阅读/工具节点:', nodes.length, JSON.stringify(byGroup))
console.log('资产卡:', cards.length, JSON.stringify(byKind))
