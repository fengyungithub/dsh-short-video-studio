/**
 * 方案 1「审阅为主 + 关键字段可编辑」的投影生成器。
 *
 * 粒度原则（**按人真正想改什么定，不按 JSON 结构定**）：
 *   - L1 通读视图：一个实体一个节点，**只读**（`params.viewOf`），让人连起来读
 *   - L2 可编辑单元：**一段创作文字一个节点**，content = 该字段原文（可回写、机械可靠）
 *   - 长提示词（image.prompt / image.sheet）**并入生成物节点**：与图片/视频节点配对，
 *     用 `params.promptFor` 互指（媒体节点没有 content，人改不了提示词）
 *
 * 输出 nodes.json，由 write-nodes.mjs 逐个写画布。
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
const castByUnnameId = Object.fromEntries((cast.characters || []).map((c, i) => [c.id || `C${i + 1}`, c]))

// ============ L1：通读视图（只读） ============
for (const c of outline.characters || []) {
  const i = outline.characters.indexOf(c)
  const cc = castByName[c.name] || {}
  const p = cc.persona || {}
  add({
    kind: 'text', readOnly: true, group: '① outline · 通读',
    title: `${c.id} ${c.name} · 角色卡`,
    source: { dataset: 'outline', path: `characters[${i}]`, fields: [] },
    content: [
      `# ${c.name}`,
      `${c.role || ''}${c.tier ? ` · ${c.tier}` : ''}`,
      '',
      `**弧光**：${c.arc || '（空）'}`,
      '',
      '---',
      '',
      `**一句话**：${cc.oneLiner || '（空）'}`,
      '',
      '| 项 | 内容 |',
      '| --- | --- |',
      `| 性别 | ${p.gender || ''} |`,
      `| 年龄 | ${p.ageRange || ''} |`,
      `| 身份 | ${p.identity || ''} |`,
      `| 外形 | ${p.appearance || ''} |`,
      `| 性格 | ${(p.personality || []).join('、')} |`,
      `| 气质 | ${p.temperament || ''} |`,
      `| 动机 | ${p.motivation || ''} |`,
      '',
      `**音色**：${[cc.voice?.timbre, cc.voice?.pitch, cc.voice?.pace, cc.voice?.emotion].filter(Boolean).join(' ／ ')}`,
      '',
      '> 本卡只读。要改请改同组的「一句话」「画像」「音色」节点，它们会回写 JSON。',
    ].join('\n'),
  })
}

for (const ep of outline.episodes || []) {
  const i = outline.episodes.indexOf(ep)
  add({
    kind: 'text', readOnly: true, group: '① outline · 通读',
    title: `EP${String(ep.ep).padStart(2, '0')} 通读`,
    source: { dataset: 'outline', path: `episodes[${i}]`, fields: [] },
    content: [
      `# 第 ${ep.ep} 集`,
      '',
      `**梗概**：${ep.synopsis || '（空）'}`,
      '',
      `**开场钩子**：${ep.hook || '（空）'}`,
      '',
      `**结尾悬念**：${ep.suspense || '（空）'}`,
      '',
      `场景：${(ep.sceneIds || []).join('、')} ／ 人物：${(ep.characterIds || []).join('、')} ／ 道具：${(ep.propIds || []).join('、')}`,
      ep.crowdPlan ? `\n**机位分区**：${ep.crowdPlan}` : '',
      '',
      '> 本卡只读。要改请改「EP0x 梗概」「EP0x 钩子与悬念」节点。',
    ].filter((x) => x !== '').join('\n'),
  })
}

// ============ L2：可编辑单元 ============
// 角色一句话
for (const c of cast.characters || []) {
  const i = cast.characters.indexOf(c)
  add({
    kind: 'text', group: '② cast · 一句话',
    title: `${c.name} · 一句话`,
    source: { dataset: 'cast', path: `characters[${i}]`, fields: ['oneLiner'] },
    content: c.oneLiner || '',
  })
}
// 角色画像
for (const c of cast.characters || []) {
  const i = cast.characters.indexOf(c)
  const p = c.persona || {}
  add({
    kind: 'text', group: '② cast · 画像',
    title: `${c.name} · 画像`,
    source: { dataset: 'cast', path: `characters[${i}]`, fields: ['persona.appearance'] },
    content: p.appearance || '',
  })
}
// 角色音色
for (const c of cast.characters || []) {
  const i = cast.characters.indexOf(c)
  const v = c.voice || {}
  add({
    kind: 'text', group: '② cast · 音色',
    title: `${c.name} · 音色`,
    source: { dataset: 'cast', path: `characters[${i}]`, fields: ['voice.prompt'] },
    content: v.prompt || '',
  })
}

// 分集梗概
for (const ep of outline.episodes || []) {
  const i = outline.episodes.indexOf(ep)
  add({
    kind: 'text', group: '① outline · 梗概',
    title: `EP${String(ep.ep).padStart(2, '0')} 梗概`,
    source: { dataset: 'outline', path: `episodes[${i}]`, fields: ['synopsis'] },
    content: ep.synopsis || '',
  })
}
// 分集钩子与悬念（两字段 → 但都是短句，合并会写坏；所以分两个节点）
for (const ep of outline.episodes || []) {
  const i = outline.episodes.indexOf(ep)
  add({
    kind: 'text', group: '① outline · 钩子',
    title: `EP${String(ep.ep).padStart(2, '0')} 开场钩子`,
    source: { dataset: 'outline', path: `episodes[${i}]`, fields: ['hook'] },
    content: ep.hook || '',
  })
  add({
    kind: 'text', group: '① outline · 钩子',
    title: `EP${String(ep.ep).padStart(2, '0')} 结尾悬念`,
    source: { dataset: 'outline', path: `episodes[${i}]`, fields: ['suspense'] },
    content: ep.suspense || '',
  })
}

// 场景：设计意图 + 锚点 + 空景提示词
for (const sc of art.scenes || []) {
  const i = art.scenes.indexOf(sc)
  add({
    kind: 'text', group: '③ art · 场景',
    title: `${sc.id} ${sc.name} · 设计意图`,
    source: { dataset: 'art', path: `scenes[${i}]`, fields: ['summary'] },
    content: sc.summary || '',
  })
  add({
    kind: 'text', group: '③ art · 场景',
    title: `${sc.id} ${sc.name} · 一致性锚点`,
    source: { dataset: 'art', path: `scenes[${i}]`, fields: ['anchors'] },
    content: (sc.anchors || []).map((a, k) => `${k + 1}. ${typeof a === 'string' ? a : (a.text || a.name || '')}`).join('\n'),
  })
  add({
    kind: 'text', group: '③ art · 场景',
    title: `${sc.id} ${sc.name} · 空景提示词`,
    source: { dataset: 'art', path: `scenes[${i}]`, fields: ['image.prompt'] },
    content: sc.image?.prompt || '',
  })
}

// 道具
for (const pr of art.props || []) {
  const i = art.props.indexOf(pr)
  add({
    kind: 'text', group: '③ art · 道具',
    title: `${pr.id} ${pr.name} · 戏剧功能`,
    source: { dataset: 'art', path: `props[${i}]`, fields: ['summary'] },
    content: pr.summary || '',
  })
  add({
    kind: 'text', group: '③ art · 道具',
    title: `${pr.id} ${pr.name} · 白底提示词`,
    source: { dataset: 'art', path: `props[${i}]`, fields: ['image.prompt'] },
    content: pr.image?.prompt || '',
  })
}

// 剧本：每场的 flow（整段节拍流 → 一个节点，content 是它的可读渲染）
let sceneSeq = 0
for (const ep of script.episodes || []) {
  for (const sc of ep.scenes || []) {
    const ei = script.episodes.indexOf(ep)
    const si = ep.scenes.indexOf(sc)
    sceneSeq += 1
    const lines = (sc.flow || []).map((b, k) => {
      if (b.line) return `【${b.speaker || '?'}】「${b.line}」${b.delivery ? `（${b.delivery}）` : ''}`
      return `（动作）${b.action || ''}`
    })
    add({
      kind: 'text', group: '④ script · 场次',
      title: `EP${String(ep.ep).padStart(2, '0')}-S${si + 1} 节拍流`,
      source: { dataset: 'script', path: `episodes[${ei}].scenes[${si}]`, fields: [], render: 'flow' },
      content: [
        `${sc.location || ''} · ${sc.lighting || ''}`,
        `人物：${(sc.cast || []).map((x) => x.name || x).join('、')}`,
        '',
        ...lines,
      ].join('\n'),
    })
  }
}

// 站位：每场
const DIRNAME = { north: '北', south: '南', east: '东', west: '西', northeast: '东北', northwest: '西北', southeast: '东南', southwest: '西南' }
for (const sc of staging.scenes || []) {
  const i = staging.scenes.indexOf(sc)
  const places = (sc.places || []).map((p) => {
    if (p.present === false) return `${p.name}：开场不在场`
    return `${p.name}：${p.posture === 'sit' ? '坐在' : '站在'}「${p.item || '?'}」${p.side && p.side !== 'on' ? `的${p.side}侧` : '上'}，面朝${DIRNAME[p.facing] || p.facing || '?'}`
  })
  add({
    kind: 'text', group: '⑤ staging · 站位',
    title: `EP${String(sc.ep).padStart(2, '0')}-S${sc.scene} ${sc.sceneId || ''} 站位`,
    source: { dataset: 'staging', path: `scenes[${i}]`, fields: ['places'] },
    content: [...places, sc.extras ? `群演 ${sc.extras} 人${sc.extrasWhere ? `，${sc.extrasWhere}` : ''}` : '无群演'].join('\n'),
  })
}

// ============ 提示词（并入生成物：待配对的文本节点） ============
// 视频提示词：每段一个（等对应视频节点生成后用 promptFor 配对）
for (const ep of storyboard.episodes || []) {
  for (const seg of ep.segments || []) {
    const ei = storyboard.episodes.indexOf(ep)
    const si = ep.segments.indexOf(seg)
    add({
      kind: 'text', group: '⑥ storyboard · 段提示词',
      title: `${seg.id} 提示词`,
      source: { dataset: 'storyboard', path: `episodes[${ei}].segments[${si}]`, fields: ['h3Prompt'] },
      content: seg.h3Prompt,
    })
  }
}
// 分镜图出图提示词：每切一个
for (const ep of storyboard.episodes || []) {
  for (const seg of ep.segments || []) {
    for (const cut of seg.cuts || []) {
      const ei = storyboard.episodes.indexOf(ep)
      const si = ep.segments.indexOf(seg)
      const ci = seg.cuts.indexOf(cut)
      add({
        kind: 'text', group: '⑥ storyboard · 分镜图提示词',
        title: `${seg.id}-f${ci + 1} 出图提示词`,
        source: { dataset: 'storyboard', path: `episodes[${ei}].segments[${si}].cuts[${ci}]`, fields: ['frame'] },
        content: cut.frame || '',
      })
    }
  }
}

// 爽点表（只读）
add({
  kind: 'table', readOnly: true, group: '① outline · 通读',
  title: '爽点表',
  source: { dataset: 'outline', path: 'beats', fields: [] },
  content: [
    '| 编号 | 爽点 | 落点 | 类型 |',
    '| --- | --- | --- | --- |',
    ...(outline.beats || []).map((b) => `| ${b.id || ''} | ${b.name || b.summary || ''} | ${b.ep || b.episode || ''} | ${b.kind || ''} |`),
  ].join('\n'),
})

fs.writeFileSync('/tmp/project-nodes.json', JSON.stringify(nodes, null, 2))
const byGroup = {}
for (const n of nodes) byGroup[n.group] = (byGroup[n.group] || 0) + 1
console.log('节点总数:', nodes.length, '（其中只读视图', nodes.filter((n) => n.readOnly).length, '个）')
for (const [g, c] of Object.entries(byGroup)) console.log(' ', g.padEnd(24), c)

// 用法：node scripts/gen-projection.mjs <含样例 JSON 的目录> [输出 json]
// 输出默认 /tmp/project-nodes.json
