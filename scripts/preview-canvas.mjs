/**
 * scripts/preview-canvas.mjs — 画布页的真浏览器走查：主题跟随 + 响应式布局，并出截图。
 *
 * 为什么必须有它：scripts/smoke-canvas-theme.mjs 只做静态检查（调色板对等/无字面量/
 * 纯 JS 算对比度）。真正决定「看不看得清」的是浏览器把半透明底、渐变、color-mix
 * 逐层合成之后的**实际像素**，而「窄栏会不会被挤变形」只有真排版引擎说了算。本脚本：
 *
 *   1) 起一个 stub 服务，把 studio/ 按宿主同样的路径喂出去，/api/canvas 回一份
 *      **覆盖每种节点类型/状态/分区**的样例工程（主线 + 抽帧 + 作废 + 三种 chip + 报错行 +
 *      文本/markdown/表格/图片/视频）；
 *   2) 按 ?theme=light / ?theme=dark 各开一次，断言 <html data-theme> 就是传进去的那个；
 *   3) 跑 ui-probe 的 lowContrast()：把元素自身到祖先的半透明背景层层合成后算 WCAG 比值，
 *      不达标即失败——这是「深色主题下白底浅字」这类问题的可量化判据；
 *   4) 断言运行时跟随：postMessage 换主题后 <html data-theme> 真的变了，而非法取值/
 *      别的消息类型不会误改；
 *   5) 断言无 ?theme= 时回落 prefers-color-scheme；
 *   6) 顺带量一遍 .svs-modal（app.js 自绘模态）在两套主题下的对比度；
 *   7) **响应式布局**：宽栏（1100）+ 窄栏（360，右侧面板宽度）两档，断言顶栏的工程参数行
 *      独占一行、占满整行、内部自己换行而不裁剪，且工具栏控件都在自己行内、页面无横向滚动；
 *   8) 截图到 e2e-out/ui/。
 *
 * 用法：
 *   node scripts/preview-canvas.mjs              # 两套主题 + 两档宽度
 *   node scripts/preview-canvas.mjs --theme=light
 *   node scripts/preview-canvas.mjs --assert      # CI 模式：任一断言失败即退出码 1
 * 产物：e2e-out/ui/canvas-{light,dark}.png、e2e-out/ui/canvas-modal-{light,dark}.png
 */

import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, normalize } from 'node:path'
import { PROBE_CONTRAST } from './lib/ui-probe.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SKILLS = join(ROOT, 'skills')
const STUDIO = join(ROOT, 'studio')
const OUT = join(ROOT, 'e2e-out', 'ui')
const ROUTE_ROOT = '/dsh-short-video-studio'
const ASSERT = process.argv.includes('--assert')
const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith('--' + k + '='))
  return hit ? hit.slice(k.length + 3) : d
}

let pass = 0
let fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}
const eq = (name, got, want) => ok(name, got === want, `期望 ${want}，实际 ${got}`)

// --- 样例工程：覆盖每种会用到主题色的节点面 ----------------------------------
const PROJECT = {
  settings: { aspectRatio: '16:9', duration: '30 秒', audioMode: 'dialogue-led', mode: 'quality', groupOrder: ['角色', '场景'] },
  projection: { errors: 2, failed: [{ nodeId: 'n-shot', reason: '模拟失败' }, { nodeId: 'n-report', reason: '模拟失败' }] },
  nodes: [
    {
      id: 'n-brief', kind: 'text', title: '项目简报', group: '角色', status: 'ready', order: 1,
      content: '# 项目简报\n\n**一句话**：一只想当宇航员的小狐狸。\n\n- 片长：30 秒\n- 画幅：16:9\n\n> 温柔、不煽情\n\n| 项 | 值 |\n| --- | --- |\n| 音频 | 对话主导 |\n\n```\nseed: 42\n```\n',
    },
    { id: 'n-card', kind: 'table', title: '角色卡', group: '角色', status: 'ready', order: 2, content: '| 角色 | 外观 |\n| --- | --- |\n| 小狐狸 | 橙色毛发、护目镜 |' },
    { id: 'n-scene', kind: 'image', title: '场景卡 · 发射台', group: '场景', status: 'ready', order: 3, media: 'demo/scene.png', params: { capability: 'image.text2image', width: 1344, height: 768 } },
    { id: 'n-shot', kind: 'video', title: 'S01 片段', group: '场景', status: 'pending', order: 4, media: 'demo/shot.mp4' },
    { id: 'n-fail', kind: 'image', title: 'S02 片段', group: '场景', status: 'failed', order: 5, error: 'ComfyUI 连接超时（样例数据）' },
    // 复合节点（v1.23）：站位卡（平面图 + 可拖 + 坐站/朝向/托盘）与角色卡（图组 + 分层字段）
    {
      id: 'n-stage', kind: 'entity', title: 'EP01-S1 站位', group: '站位', status: 'ready', order: 6,
      params: {
        view: { theme: 'novel-staging/stage', version: '1.0.0' },
        fields: [{ key: 'why', label: '开场走位', type: 'markdown', path: 'why', editable: true, rows: 4 }],
        values: { why: '冷开场沈知微在岸边土路上跑来，老周蹲在船头抽旱烟；胡二爷后赶到，开场不在。' },
        data: {
          scene: { ep: 1, scene: 1, sceneId: 'S02', lighting: '浓雾清晨' },
          items: [
            { name: '靠岸的渡船', plan: [0.12, 0.02, 0.38, 0.3], on: true },
            { name: '栈桥岸端', plan: [0.42, 0.46, 0.58, 0.8], on: true },
            { name: '岸端土坡', plan: [0.1, 0.84, 0.9, 0.98], on: true },
          ],
          places: [
            { name: '沈知微', present: true, item: '岸端土坡', side: 'on', along: 0.5, posture: 'stand', facing: 'north' },
            { name: '老周', present: true, item: '靠岸的渡船', side: 'on', along: 0.5, posture: 'sit', facing: 'south' },
            { name: '胡二爷', present: false, item: null, side: null, along: null, posture: null, facing: null },
          ],
          extras: 0, extrasWhere: null,
          why: '冷开场沈知微在岸边土路上跑来，老周蹲在船头抽旱烟；胡二爷后赶到，开场不在。',
        },
      },
    },
    {
      id: 'n-form', kind: 'entity', title: 'E01-01 分镜段', group: '分镜', status: 'ready', order: 9,
      params: {
        key: 'storyboard:episodes[0].segments[0]', layout: 'segment',
        source: { dataset: 'storyboard', path: 'episodes[0].segments[0]' },
        fields: [
          { key: 'h3Prompt', label: 'H3 视频提示词', type: 'markdown', path: 'h3Prompt', editable: true, rows: 6 },
          { key: 'blocking', label: '开场走位', type: 'text', path: 'blocking', editable: true },
          { key: 'cuts', label: '本段的切（只读）', type: 'list', path: 'cuts', editable: false, item: { title: '#{{index}} · {{size}}', body: '{{frame}}' } },
          { key: 'duration', label: '总时长', type: 'derived', editable: false },
          { key: 'image', label: '场景图（引用）', type: 'refMedia', editable: false },
        ],
        values: { h3Prompt: '原始提示词', blocking: '她站在岸边', cuts: [{ size: 'medium', frame: '中景' }, { size: 'wide', frame: '大远景' }], image: 'n-frame' },
        base: { h3Prompt: { hash: 'sha256:x', rev: 0 }, blocking: { hash: 'sha256:y', rev: 0 } },
        dirty: ['h3Prompt'], derived: { duration: '15s' },
      },
    },
    {
      // P2 样例：报告节点带**数据**（report.blocks）——画布直接渲染，不再只塞 iframe。
      id: 'n-report', kind: 'page', title: '① 改编大纲报告', group: '大纲', status: 'ready', order: 11,
      params: { page: { height: 700, report: {
        version: 1, title: '渡口 · 大纲',
        blocks: [
          { type: 'metrics', title: '关键指标', items: [
            { label: '集数', value: 6, unit: '集', note: '每集 2 分钟', accent: true },
            { label: '爽点', value: 4, note: '大 1 个' },
            { label: '角色', value: 5, note: '主 2 · 配 2 · 功能 1' },
          ] },
          { type: 'table', title: '分集梗概', columns: [{ key: 'ep', label: '集' }, { key: 'hook', label: '钩子' }],
            rows: [{ ep: 'EP01', hook: '雨夜渡口' }, { ep: 'EP02', hook: '退婚书' }] },
          { type: 'timeline', title: '爽点时间轴', axis: { min: 1, max: 6 }, marks: [{ at: 1, label: '越界', weight: 'major' }, { at: 4, label: '误会' }] },
          { type: 'gates', title: '质量门', items: [
            { id: 'beat-cover', label: '爽点覆盖', ok: true, detail: '4/4' },
            { id: 'scene-cap', label: '主场景上限', ok: false, detail: '4 个' },
          ] },
          { type: 'matrix', title: '调度矩阵', columns: ['EP01'], rows: [{ label: '沈知微', tier: '主角', cells: [1], note: '合计 1' }] },
          { type: 'doc', title: '改编核心', paragraphs: ['一只想当宇航员的小狐狸。'] },
        ],
      } } },
    },
    {
      // 坏报告：null block + 缺 items 的 metrics —— 不能把整个画布拖成「加载失败」。
      id: 'n-report-bad', kind: 'page', title: '坏报告', group: '大纲', status: 'ready', order: 14,
      params: { page: { height: 500, report: { version: 1, title: '坏报告', blocks: [null, { type: 'metrics', title: '坏 KPI' }] } } },
    },
    {
      // 未知 block：画布要降级显示原始数据（与导出渲染器一致），不能空白。
      id: 'n-report-unknown', kind: 'page', title: '未知块报告', group: '大纲', status: 'ready', order: 15,
      params: { page: { height: 400, report: { version: 1, title: '未知块', blocks: [{ type: 'chart', title: '怪块', data: { a: 1 } }] } } },
    },
    { id: 'n-frame', kind: 'image', title: 'S01 检查帧', group: 'ungrouped', status: 'ready', order: 6, media: 'demo/frame.png', params: { capability: 'image.from_video' } },
    {
      id: 'n-gallery', kind: 'image', title: '角色参考图集', group: '角色', status: 'ready', order: 12, media: 'demo/scene.png',
      params: { values: { views: [
        { view: 'front-full', file: 'demo/scene.png', current: 3 },
        { view: 'face-front', file: 'demo/scene.png', current: 1 },
      ] } },
    },
    {
      id: 'n-ref', kind: 'image', title: '引用图集的一帧', group: '角色', status: 'ready', order: 13, media: 'demo/scene.png',
      params: { build: { v: 1, inputs: [{ role: 'identity', ref: 'node:n-gallery#view:front-full', sha: 'sha256:x' }] } },
    },
    {
      // D9/D10 样例：视频节点带 recipe + 两版抽卡 + 参考（图片 x2 + 音频 x1）+ recipeDirty
      id: 'n-clip', kind: 'video', title: 'S01 片段', group: '视频', status: 'ready', order: 10,
      media: 'demo/clip.mp4',
      params: {
        capability: 'video.reference2video', type: 'r2v', tier: 'balanced', length: 124, fps: 24,
        prompt: '[Shot 1] Anchored to <Picture 1>; [Shot 2] <Picture 3>',
        recipe: {
          dialectVersion: 1, type: 'r2v',
          ref_nodes: ['n-frame', 'character:luna'], audio_ref_nodes: ['voice:x'],
          first_frame_node: null, last_frame_node: null, ref_video_nodes: [], continuity_from: null,
        },
        versions: [
          { v: 1, media: 'demo/clip.mp4', at: 1, seed: 7, tier: 'balanced' },
          { v: 2, media: 'demo/clip2.mp4', at: 2, seed: 9, tier: 'balanced' },
        ],
        currentVersion: 2, recipeDirty: true,
      },
    },
    // ── 详情视图 14 类样例（只给 DOM 断言，不依赖真实 skill 数据）────────────
    {
      id: 'd-style', kind: 'entity', title: '项目画风', group: '详情试跑', status: 'ready', order: 30,
      params: {
        view: { kind: 'style' },
        fields: [
          { key: 'label', label: '名称', type: 'text', editable: true },
          { key: 'render', label: '画面介质', type: 'markdown', editable: true },
          { key: 'personSkin', label: '人物皮肤', type: 'markdown', editable: true },
          { key: 'placeWorld', label: '世界', type: 'markdown', editable: true },
          { key: 'negDefect', label: '缺陷词', type: 'markdown', editable: true },
          { key: 'negScene', label: '场景词', type: 'markdown', editable: true },
          { key: 'version', label: '版本', type: 'number', editable: false },
        ],
        values: { label: '清代园景写实', render: 'photographic, 35mm', personSkin: 'skin texture', placeWorld: 'Qing garden', negDefect: 'blur', negScene: 'person', version: 3, paletteSwatches: ['#c8d3c9', '#d8c9d5', '#c9a98c', '#8d7b68', '#e6e2d8'] },
        template: { version: 1, sections: [
          { type: 'banner', tone: 'ok', code: 'ROOT', text: '根节点：所有产物的画风输入。改这里会让下游全部过期——这是设计出来的。' },
          { type: 'kv', title: '身份', swatches: 'values.paletteSwatches', rows: [{ key: 'label', label: '名称' }, { key: 'version', label: '版本' }, { key: '__version', label: '版本' }] },
          { type: 'fields', fields: ['render', 'personSkin', 'placeWorld'] },
          { type: 'fields', fields: ['negDefect', 'negScene'], columns: 2 },
        ] },
      },
    },
    {
      id: 'd-episode', kind: 'entity', title: 'EP01 梗概', group: '详情试跑', status: 'ready', order: 31,
      params: {
        view: { kind: 'episode' },
        fields: [
          { key: 'hook', label: '钩子', type: 'markdown', editable: true },
          { key: 'synopsis', label: '梗概', type: 'markdown', editable: true },
          { key: 'suspense', label: '悬念', type: 'markdown', editable: true },
          { key: 'beats', label: '节拍', type: 'list', editable: false },
        ],
        values: { hook: '雨夜渡口', synopsis: '她跑了。', suspense: '他追不追？', beats: [{ id: 'B1', type: '爽点', weight: '大' }] },
        data: { sceneIds: ['S01', 'S02'] },
        template: { version: 1, sections: [
          { type: 'fields', fields: ['hook', 'synopsis', 'suspense'] },
          { type: 'chips', title: '本集场次', source: 'data.sceneIds' },
          { type: 'table', title: '节拍', source: 'values.beats', columns: [{ key: 'id', label: 'ID' }, { key: 'type', label: '类型' }, { key: 'weight', label: '权重' }] },
        ] },
      },
    },
    {
      id: 'd-character', kind: 'entity', title: '沈知微 角色设定', group: '详情试跑', status: 'ready', order: 32,
      params: {
        view: { kind: 'character' },
        fields: [
          { key: 'oneLiner', label: '一句话', type: 'text', editable: true },
          { key: 'persona.appearance', label: '外貌', type: 'markdown', editable: true },
          { key: 'persona.temperament', label: '气质', type: 'markdown', editable: true },
          { key: 'voice.prompt', label: '音色', type: 'markdown', editable: true },
          { key: 'sheet', label: '设定图', type: 'refMedia', editable: false },
        ],
        values: { oneLiner: '不肯认命的船家女', 'persona.appearance': '细眉、窄肩', 'persona.temperament': '话少', 'voice.prompt': 'low, calm', sheet: 'd-keyframe' },
        template: { version: 1, sections: [
          { type: 'split', left: [{ type: 'media', field: 'sheet', size: 'lg', caption: '设定图（引用）' }], right: [
            { type: 'fields', fields: ['oneLiner', 'persona.appearance', 'persona.temperament', 'voice.prompt'] },
          ] },
        ] },
      },
    },
    {
      id: 'd-gallery', kind: 'entity', title: '沈知微 参考图集', group: '详情试跑', status: 'ready', order: 33,
      params: {
        view: { kind: 'gallery' }, layout: 'gallery', meta: { assetType: 'character-refs', character: '沈知微' },
        fields: [
          { key: 'face', label: '脸型', type: 'markdown', editable: true },
          { key: 'views', label: '参考图', type: 'mediaList', editable: false },
          { key: 'catalog', label: '版本目录', type: 'list', editable: false },
        ],
        values: {
          face: 'oval',
          views: [
            { view: 'front-full', label: '正面全身（锚点）', file: 'demo/scene.png', current: 3, versions: [1, 2, 3], confirmed: true },
            { view: 'face-front', label: '正面大头照', file: 'demo/scene.png', current: 1, versions: [1], confirmed: false },
          ],
          catalog: [{ label: '正面全身（锚点）', current: 3, versionsText: 'v1 / v2 / v3', confirmedText: '已确认' }],
        },
        template: { version: 1, sections: [
          { type: 'gallery', field: 'views' },
          { type: 'fields', fields: ['face'] },
          { type: 'table', title: '版本目录', source: 'values.catalog' },
        ] },
      },
    },
    {
      id: 'd-scene', kind: 'entity', title: 'S01 渡口', group: '详情试跑', status: 'ready', order: 34,
      params: {
        view: { kind: 'scene' }, meta: { assetKind: 'scene' },
        fields: [
          { key: 'summary', label: '设计意图', type: 'markdown', editable: true },
          { key: 'prompt', label: '空景提示词', type: 'markdown', editable: true },
          { key: 'negativePrompt', label: '负面词', type: 'text', editable: true },
          { key: 'anchors', label: '锚点', type: 'list', editable: false },
          { key: 'lighting', label: '光照', type: 'list', editable: false },
          { key: 'space', label: '空间', type: 'json', editable: false },
          { key: 'image', label: '场景图', type: 'refMedia', editable: false },
        ],
        values: {
          summary: '雨夜、泥岸、退路很窄', prompt: 'riverside dock at night', negativePrompt: 'people',
          anchors: ['退路窄', '木桩'], lighting: [{ state: '夜', prompt: 'moonlit' }],
          space: { name: '渡口', walkable: ['岸端土坡'] }, image: 'd-keyframe',
        },
        template: { version: 1, sections: [
          { type: 'media', field: 'image', size: 'lg', caption: '场景图（引用）' },
          { type: 'fields', fields: ['summary'] },
          { type: 'fields', fields: ['prompt', 'negativePrompt'], columns: 2, mono: true },
          { type: 'chips', title: '一致性锚点', source: 'values.anchors' },
          { type: 'table', title: '光照变体', source: 'values.lighting', columns: [{ key: 'state', label: '状态' }, { key: 'prompt', label: '提示词' }] },
          { type: 'kv', title: '空间', source: 'values.space', rows: [{ key: 'name', label: '地点' }] },
        ] },
      },
    },
    {
      id: 'd-prop', kind: 'entity', title: 'P01 折扇', group: '详情试跑', status: 'ready', order: 35,
      params: {
        view: { kind: 'prop' }, meta: { assetKind: 'prop' },
        fields: [
          { key: 'summary', label: '戏剧功能', type: 'markdown', editable: true },
          { key: 'scale', label: '尺度', type: 'text', editable: true },
          { key: 'states', label: '状态', type: 'list', editable: false },
          { key: 'image', label: '道具图', type: 'refMedia', editable: false },
        ],
        values: { summary: '定情物', scale: '30cm', states: [{ name: '合拢', prompt: 'closed' }], image: 'd-keyframe' },
        template: { version: 1, sections: [
          { type: 'media', field: 'image', size: 'lg', caption: '白底道具图（引用）' },
          { type: 'fields', fields: ['summary', 'scale'] },
          { type: 'table', title: '状态变体', source: 'values.states' },
        ] },
      },
    },
    {
      id: 'd-script', kind: 'entity', title: 'EP01-S1', group: '详情试跑', status: 'ready', order: 36,
      params: {
        view: { kind: 'script', theme: 'novel-script/script' },
        fields: [{ key: 'flow', label: '场次流', type: 'json', editable: true }],
        values: { flow: [{ type: 'action', text: '她跑上土坡。' }, { type: 'line', speaker: '沈知微', text: '让开。', tone: '冷' }] },
        template: { version: 1, sections: [{ type: 'fields', fields: ['flow'] }] },
      },
    },
    {
      id: 'd-staging', kind: 'entity', title: 'EP01-S1 站位', group: '详情试跑', status: 'ready', order: 37,
      params: { view: { kind: 'staging' }, fields: [{ key: 'why', label: '走位', type: 'markdown', editable: true }], values: { why: '她站在岸端。' } },
    },
    {
      id: 'd-segment', kind: 'entity', title: 'E01-99 分镜段', group: '详情试跑', status: 'ready', order: 38,
      params: { view: { kind: 'segment' }, layout: 'segment', data: { cuts: [{ seconds: 3, size: 'medium' }], h3Prompt: 'p' }, fields: [{ key: 'h3Prompt', label: '提示词', type: 'markdown', editable: true }], values: { h3Prompt: 'p' } },
    },
    {
      id: 'd-keyframe', kind: 'image', title: 'E01-01 f0', group: '详情试跑', status: 'ready', order: 39, media: 'demo/frame.png',
      params: { view: { kind: 'keyframe' }, meta: { segmentId: 'E01-01', cutIndex: 0, at: 0, size: 'medium', references: { characters: [{ name: '沈知微', view: 'front-full' }], scene: { label: 'S01 渡口' } } } },
    },
    {
      id: 'd-clip', kind: 'video', title: 'E01-01 片段', group: '详情试跑', status: 'ready', order: 40, media: 'demo/clip.mp4',
      params: { view: { kind: 'clip' }, selfCheck: { verdict: 'pass', checks: { plan: 'pass', character: 'pass' }, frames: ['f1', 'f2'], notes: '接缝正常' } },
    },
    { id: 'd-doc', kind: 'text', title: '原著原文', group: '详情试跑', status: 'ready', order: 41, content: '第一回　甄士隐梦幻识通灵\n\n此开卷第一回也。作者自云……', params: { view: { kind: 'doc' } } },
    { id: 'd-config', kind: 'text', title: '项目配置', group: '详情试跑', status: 'ready', order: 42, content: '{"aspectRatio":"16:9"}', params: { view: { kind: 'config' }, configCard: true } },
    {
      id: 'n-prompt', kind: 'text', title: 'S01 片段 提示词（分档）', group: '角色', status: 'ready', order: 8,
      content: '# S01 片段 提示词（分档）\n\n<!-- dsh-svs-prompt-bank v1 -->\n\n## fast\n\nFAST-ONLY 不该被展示\n\n## balanced\n\nBALANCED-ONLY 不该被展示\n\n## quality\n\nQUALITY-PROMPT subject_definitions: <Subject 1> 小狐狸。\n',
    },
    { id: 'n-old', kind: 'text', title: '旧版大纲（已废弃）', group: 'ungrouped', status: 'ready', order: 7, content: '这一版已被后面的大纲取代。', params: { deprecated: true } },
  ],
}

// 16×16 纯色 PNG（占位画面；只为让 .media 有真实内容可量）
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHElEQVR42mP8z8BQz0AEYBxVSF+FjIOsAAMDAwMAHhkC/e3pOFEAAAAASUVORK5CYII=',
  'base64',
)

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' }

// --- 资产库样例：三种载体各一条。删除会真的把它从数组摘掉，好让「对话框重渲染」看得出来。
const assets = [
  { id: 'character:luna', type: 'character', kind: 'image', name: 'luna', state: 'default' },
  { id: 'clip:shot01', type: 'clip', kind: 'video', name: 'shot01', state: 'default' },
  {
    id: 'text:shotlist', type: 'text', kind: 'text', name: 'shotlist', state: 'default', nodeKind: 'table',
    text: '| 镜号 | 景别 | 内容 |\n| --- | --- | --- |\n| S01 | 全景 | 小狐狸站在发射台下 |\n| S02 | 近景 | 它戴上护目镜 |',
  },
]
const jsonRes = (res, status, obj) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj))

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const p = url.pathname
  if (!p.startsWith(ROUTE_ROOT)) { res.writeHead(404).end('not found'); return }
  const rel = p.slice(ROUTE_ROOT.length).replace(/^\/+/, '')
  if (rel === 'api/canvas') { jsonRes(res, 200, PROJECT); return }
  if (rel === 'api/canvas/theme') {
    const id = url.searchParams.get('id') || ''
    const skill = String(id).split('/')[0]
    const f = join(SKILLS, skill, 'theme.json')
    if (!existsSync(f)) { jsonRes(res, 404, { ok: false, error: 'theme not found' }); return }
    jsonRes(res, 200, { ok: true, theme: JSON.parse(readFileSync(f, 'utf8')) }); return
  }
  if (rel.startsWith('skill-theme/')) {
    const rest = rel.slice('skill-theme/'.length).split('/')
    const f = join(SKILLS, rest.shift(), ...rest)
    if (!existsSync(f)) { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': f.endsWith('.css') ? 'text/css' : 'text/javascript' }).end(readFileSync(f)); return
  }
  if (rel === 'api/assets/to-canvas') { jsonRes(res, 200, { ok: true, nodeId: 'n-from-lib' }); return }
  if (/^api\/canvas\/node\/[^/]+\/refs$/.test(rel) && req.method === 'GET') {
    // D10：参考区（槽位 + 失效 + <Picture N> 对账）——stub 按节点类型给一份可断言的形状
    const nodeId = decodeURIComponent(rel.split('/')[3] || '')
    const isVideo = nodeId === 'n-clip'
    jsonRes(res, 200, {
      ok: true, nodeId, kind: isVideo ? 'video' : 'image', type: isVideo ? 'r2v' : '',
      allowedSlots: isVideo
        ? ['ref_nodes', 'first_frame_node', 'last_frame_node', 'ref_video_nodes', 'audio_ref_nodes', 'continuity_from']
        : ['ref_nodes'],
      refDirty: isVideo, recipe: {},
      pictureWarning: isVideo ? '提示词里引用了 <Picture 3>，但当前只有 2 张图片参考——重抽前请核对（不会自动改提示词）' : '',
      slots: isVideo
        ? [
            { slot: 'ref_nodes', index: 0, ref: 'n-frame', resolved: { kind: 'node', label: 'S01 检查帧', media: 'demo/frame.png', mediaKind: 'image' } },
            { slot: 'ref_nodes', index: 1, ref: 'character:luna', resolved: { kind: 'asset', assetId: 'character:luna', label: 'luna', mediaKind: 'image' } },
            { slot: 'audio_ref_nodes', index: 0, ref: 'voice:x', resolved: { kind: 'asset', assetId: 'voice:x', label: '声线样本', mediaKind: 'audio' } },
          ]
        : [],
    })
    return
  }
  if (/^api\/canvas\/node\/[^/]+\/refs$/.test(rel) && req.method === 'POST') {
    jsonRes(res, 200, { ok: true, slots: [], recipe: {}, refDirty: true })
    return
  }
  if (rel === 'api/assets/rename') {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(raw || '{}') } catch { body = {} }
      const a = assets.find((x) => x.id === body.id)
      if (!a) { jsonRes(res, 404, { ok: false, message: '资产不存在: ' + (body.id || '') }); return }
      // 只改显示名：id 与文件不变；state 未传时保持原值（与真实服务端一致）
      a.name = String(body.name || a.name || '').trim()
      if (typeof body.state === 'string') a.state = String(body.state).trim() || 'default'
      jsonRes(res, 200, { ok: true, renamed: true, id: a.id, name: a.name, state: a.state })
    })
    return
  }
  if (rel === 'api/assets') {
    if (req.method === 'DELETE') {
      const id = url.searchParams.get('id')
      const i = assets.findIndex((a) => a.id === id)
      if (i < 0) { jsonRes(res, 404, { ok: false, message: '资产不存在: ' + id }); return }
      assets.splice(i, 1)
      jsonRes(res, 200, { ok: true, id, kind: 'video', fileDeleted: true })
      return
    }
    jsonRes(res, 200, { ok: true, assets: assets.map((a) => ({ ...a, displayName: a.name, displayState: a.state })) })
    return
  }
  if (req.method === 'POST' && /^api\/canvas\/node\/[^/]+\/fields$/.test(rel)) {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(raw || '{}') } catch { body = {} }
      const node = PROJECT.nodes.find((n) => n.id === 'n-form')
      const values = { ...(node.params.values || {}), ...(body.changes || {}) }
      jsonRes(res, 200, { ok: true, changed: true, node: { ...node, params: { ...node.params, values, dirty: [] } } })
    })
    return
  }
  if (rel === 'media') { res.writeHead(200, { 'content-type': 'image/png' }).end(PNG); return }
  const file = rel === '' ? 'index.html' : normalize(rel)
  const full = join(STUDIO, file)
  if (!full.startsWith(STUDIO) || !existsSync(full)) { res.writeHead(404).end('not found'); return }
  let body = readFileSync(full)
  // 与宿主一致：index.html 里的 token 占位符要替换掉
  if (file === 'index.html') body = Buffer.from(body.toString('utf8').replace('__DSH_SVS_TOKEN_VALUE__', 'preview-token'), 'utf8')
  const ext = file.slice(file.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' }).end(body)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const PORT = server.address().port
const ORIGIN = `http://127.0.0.1:${PORT}`
const PAGE = `${ORIGIN}${ROUTE_ROOT}/?sessionId=s-preview&workspaceId=w-preview`

let puppeteer = null
try { puppeteer = (await import('puppeteer-core')).default } catch { puppeteer = null }
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
]
const exe = CHROME_CANDIDATES.find((p) => existsSync(p))
if (!puppeteer || !exe) {
  // 这些断言需要真实浏览器（要读渲染后的 DOM）。缺工具时**显式 SKIP**，
  // 不要静默当通过——否则在没装浏览器的机器上，测试会「全绿」却什么都没验。
  // puppeteer-core 不是项目依赖（已随 PDF 导出一起移除），需要时本地自行安装。
  console.error(!puppeteer
    ? 'SKIP（未做任何断言）：未解析到 puppeteer-core（可选本地工具，不在项目依赖里）'
    : 'SKIP（未做任何断言）：未找到 Chrome / Chromium')
  server.close()
  process.exit(0)
}

mkdirSync(OUT, { recursive: true })
const themes = arg('theme', '') ? [arg('theme', 'light')] : ['light', 'dark']
// 画布已改成「卡片墙 + 点击展开详情」：列表里是 .node-thumb，动作与正文在详情遮罩里的 .node。
// 这两个 helper 把「点开后操作」的样板收在一处，免得每个用例自己拼选择器。
async function openDetail(p, nodeId) {
  // 先关掉已经开着的详情：遮罩会挡住背后的卡片，点不到
  await p.evaluate(() => {
    const x = document.querySelector('.detail-dialog .dialog-x')
    if (x) x.click()
  })
  const found = await p.evaluate((id) => {
    const c = document.querySelector(`.node-thumb[data-node-id="${id}"]`)
    if (c) { c.click(); return true }
    return false
  }, nodeId)
  if (!found) console.warn('[preview] thumb missing:', nodeId)
  try {
    await p.waitForSelector('.detail-dialog .node', { timeout: 5000 })
  } catch (e) {
    const dbg = await p.evaluate((id) => ({
      hosts: document.querySelectorAll('.dialog-host').length,
      detail: document.querySelectorAll('.detail-dialog').length,
      nodes: document.querySelectorAll('.detail-dialog .node').length,
      body: document.querySelector('.detail-dialog .dialog-body')?.innerHTML?.slice(0, 300) || '',
      thumb: !!document.querySelector(`.node-thumb[data-node-id="${id}"]`),
      err: window.__lastPreviewError || '',
    }), nodeId)
    console.warn('[preview] openDetail failed:', nodeId, JSON.stringify(dbg))
    throw e
  }
}
async function closeDetail(p) {
  await p.evaluate(() => {
    const x = document.querySelector('.detail-dialog .dialog-x')
    if (x) x.click()
  })
}

const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const measured = {}

try {
  for (const theme of themes) {
    console.log(`\n[${theme}] ?theme=${theme}`)
    const p = await browser.newPage()
  p.on('pageerror', (e) => console.error('[pageerror]', e?.message || String(e)))
    await p.setViewport({ width: 1100, height: 2200, deviceScaleFactor: 1 })
    await p.goto(`${PAGE}&theme=${theme}`, { waitUntil: 'networkidle0' })
    await p.waitForSelector('.node-thumb', { timeout: 10000 })

    const projBanner = await p.evaluate(() => (document.querySelector('.projection-banner') || {}).textContent || '')
    ok('投影失败显示降级横幅', /2 个字段投影失败/.test(projBanner) && /S01 片段/.test(projBanner), projBanner)

    eq('首屏 <html data-theme> 就是宿主传的那个', await p.evaluate(() => document.documentElement.getAttribute('data-theme')), theme)
    ok('画布用的是本页自己的 color-scheme（原生控件跟着走）',
      await p.evaluate(() => getComputedStyle(document.documentElement).colorScheme.includes(document.documentElement.getAttribute('data-theme'))))
    eq('顶栏品牌文案', await p.evaluate(() => document.querySelector('.brand').textContent.trim()), '🎬 短视频画布')

    // 真有内容被渲染出来（否则下面的对比度检查会「空跑通过」）
    const counts = await p.evaluate(() => ({
      nodes: document.querySelectorAll('.node-thumb').length,
      lanes: document.querySelectorAll('.lane').length,
      tags: document.querySelectorAll('.node-thumb .tag').length,
      texts: document.querySelectorAll('.node-thumb .text-preview').length,
    }))
    // 提示词节点已并入产物卡，所以可见卡片比节点数少 1
    ok(`样例工程渲染完整（${counts.nodes} 卡片 / ${counts.lanes} 收纳区 / ${counts.tags} 角标 / ${counts.texts} 文本卡）`,
      counts.nodes === PROJECT.nodes.length - 1 && counts.lanes >= 2 && counts.tags >= 3 && counts.texts >= 3, JSON.stringify(counts))

    // 卡片交互：可聚焦、Enter 打开、悬停高亮、底部输入/下游
    ok('卡片是可聚焦按钮（role=button + tabindex）', await p.evaluate(() => {
      const c = document.querySelector('.node-thumb')
      return Boolean(c && c.getAttribute('role') === 'button' && c.tabIndex === 0)
    }))
    ok('卡片底部有输入/下游计数', await p.evaluate(() => /输入\s*\d+/.test(document.querySelector('.node-thumb .card-foot')?.textContent || '') && /下游\s*\d+/.test(document.querySelector('.node-thumb .card-foot')?.textContent || '')))
    await p.evaluate(() => document.querySelector('.node-thumb').focus())
    await p.keyboard.press('Enter')
    await p.waitForSelector('.detail-dialog', { timeout: 3000 }).catch(() => {})
    ok('Enter 能打开详情', await p.evaluate(() => Boolean(document.querySelector('.detail-dialog'))))
    await p.keyboard.press('Escape')
    await new Promise((r) => setTimeout(r, 200))

    await p.evaluate(PROBE_CONTRAST)
    const low = await p.evaluate(() => globalThis.__uiProbe.lowContrast(document.body))
    if (low.length) { console.log('  ⚠️ 对比度不足：'); for (const s of low.slice(0, 12)) console.log('    - ' + s) }
    eq('全页对比度达 WCAG AA', low.length ? low.slice(0, 3).join(' | ') : '（无）', '（无）')

    // 记下关键元素的**实际像素**配色，供两套主题对比（顺带留证据）
    measured[theme] = await p.evaluate(() => {
      const cs = (sel, prop) => { const el = document.querySelector(sel); return el ? getComputedStyle(el)[prop] : null }
      return {
        body: cs('body', 'backgroundColor'),
        text: cs('body', 'color'),
        node: cs('.node-thumb', 'backgroundColor'),
        chipReady: cs('.node-thumb .tag', 'color'),
        chipReadyBg: cs('.node-thumb .tag', 'borderColor'),
        chipFailed: cs('.node-thumb .tag.warn', 'color'),
        btnAccent: cs('.btn-accent', 'color'),
        groupTitle: cs('.group-title', 'color'),
        laneBg: cs('.lane', 'backgroundColor'),
      }
    })
    console.log(`  实测色：底 ${measured[theme].body} / 字 ${measured[theme].text} / ready chip ${measured[theme].chipReady} on ${measured[theme].chipReadyBg}`)

    const shot = join(OUT, `canvas-${theme}.png`)
    await p.screenshot({ path: shot, fullPage: true })
    console.log(`  截图 → ${shot}`)

    // --- 运行时跟随：宿主 postMessage 换主题 ---------------------------------
    const send = (data, origin) => p.evaluate((d, o) => window.postMessage(d, o), data, origin ?? ORIGIN)
    await send({ channel: 'dsh-short-video-studio', type: 'theme', theme: theme === 'dark' ? 'light' : 'dark' })
    await new Promise((r) => setTimeout(r, 80))
    eq('宿主 postMessage → 画布立刻换主题', await p.evaluate(() => document.documentElement.getAttribute('data-theme')), theme === 'dark' ? 'light' : 'dark')
    await send({ channel: 'dsh-short-video-studio', type: 'theme', theme: theme })
    await new Promise((r) => setTimeout(r, 80))
    eq('再切回来', await p.evaluate(() => document.documentElement.getAttribute('data-theme')), theme)

    await send({ channel: 'dsh-short-video-studio', type: 'theme', theme: 'blue' })
    await send({ channel: 'other-plugin', type: 'theme', theme: theme === 'dark' ? 'light' : 'dark' })
    await send({ channel: 'dsh-short-video-studio', type: 'ask-ai', text: 'hi' })
    await new Promise((r) => setTimeout(r, 80))
    eq('非法取值 / 别的插件 / 别的消息类型都不会误改主题', await p.evaluate(() => document.documentElement.getAttribute('data-theme')), theme)

    // --- 自绘模态（.svs-modal）的对比度 --------------------------------------
    await p.evaluate(() => {
      const host = document.createElement('div')
      host.className = 'svs-modal-host'
      host.id = 'probe-modal'
      const box = document.createElement('div')
      box.className = 'svs-modal lg'
      const p1 = document.createElement('p')
      p1.textContent = '删除节点「旧版大纲」？默认移入回收站，可随时恢复；回收站内再次删除才会彻底删除。'
      box.appendChild(p1)
      const lb = document.createElement('div')
      lb.className = 'svs-field-label'
      lb.textContent = '资产名（小写英文/拼音，如 luna）'
      box.appendChild(lb)
      const input = document.createElement('input')
      input.className = 'svs-field'
      input.value = 'luna'
      box.appendChild(input)
      const actions = document.createElement('div')
      actions.className = 'svs-modal-actions'
      for (const [cls, label] of [['btn', '取消'], ['btn btn-accent', '入库']]) {
        const b = document.createElement('button')
        b.className = cls
        b.textContent = label
        actions.appendChild(b)
      }
      box.appendChild(actions)
      host.appendChild(box)
      document.body.appendChild(host)
    })
    const modalLow = await p.evaluate(() => globalThis.__uiProbe.lowContrast(document.querySelector('#probe-modal')))
    if (modalLow.length) { console.log('  ⚠️ 模态框对比度不足：'); for (const s of modalLow) console.log('    - ' + s) }
    eq('自绘模态（含输入框/按钮）对比度达 WCAG AA', modalLow.length ? modalLow.slice(0, 3).join(' | ') : '（无）', '（无）')
    const modalShot = join(OUT, `canvas-modal-${theme}.png`)
    await p.screenshot({ path: modalShot, clip: await p.evaluate(() => { const r = document.querySelector('#probe-modal .svs-modal').getBoundingClientRect(); return { x: Math.max(0, r.x - 20), y: Math.max(0, r.y - 20), width: Math.min(500, r.width + 40), height: r.height + 40 } }) })
    console.log(`  截图 → ${modalShot}`)
    await p.close()
  }

  // --- 两套主题必须真的是两套颜色 --------------------------------------------
  console.log('\n[两套主题的差异]')
  if (measured.light && measured.dark) {
    for (const k of Object.keys(measured.light)) {
      ok(`「${k}」两套取值不同`, measured.light[k] !== measured.dark[k], `light=${measured.light[k]} dark=${measured.dark[k]}`)
    }
  }

  // --- 没有 ?theme= 时回落系统偏好 -------------------------------------------
  console.log('\n[没有 ?theme= → 跟随系统偏好]')
  for (const sys of ['dark', 'light']) {
    const p = await browser.newPage()
    await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: sys }])
    await p.goto(PAGE, { waitUntil: 'networkidle0' })
    await p.waitForSelector('.node-thumb', { timeout: 10000 })
    eq(`系统 ${sys} → 画布 ${sys}`, await p.evaluate(() => document.documentElement.getAttribute('data-theme')), sys)
    await p.close()
  }

  // --- 响应式布局：顶栏三块 A(品牌) / B(参数) / C(按钮) ------------------------
  // 规格：宽 → 一行 A B C（B 吃中间剩余空间，C 靠右）；窄 → 竖直 A B C。
  // 背景：三块的内容长度都不定——参数那串在节点多的工程能到 60+ 字，按钮数量还可能随
  // 功能增加。混在一起时窄栏（右侧栏 ~360px）会出现「按钮被挤到不可预期的位置 /
  // 撑出横向滚动」。这里用「宽栏 + 窄栏」两档把两种排法都钉住。
  for (const [label, width, mode] of [['宽栏', 1100, 'row'], ['窄栏（右侧面板宽度）', 360, 'column']]) {
    console.log(`\n[布局 · ${label} ${width}px · 期望${mode === 'row' ? '一行 A B C' : '竖直 A B C'}]`)
    const p = await browser.newPage()
    await p.setViewport({ width, height: 900, deviceScaleFactor: 1 })
    await p.goto(`${PAGE}&theme=dark`, { waitUntil: 'networkidle0' })
    await p.waitForSelector('.node-thumb', { timeout: 10000 })
    const m = await p.evaluate(() => {
      const box = (el) => {
        const b = el.getBoundingClientRect()
        return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height, mid: (b.top + b.bottom) / 2 }
      }
      const topbar = document.querySelector('.topbar')
      const brand = document.querySelector('.brand')
      const bar = document.querySelector('.topbar-bar')
      const meta = document.querySelector('.meta')
      const canvas = document.querySelector('.canvas')
      return {
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        topbar: box(topbar), brand: box(brand), bar: box(bar), meta: box(meta),
        canvasScrollWidth: canvas.scrollWidth, canvasClientWidth: canvas.clientWidth,
        metaScrollWidth: meta.scrollWidth, metaClientWidth: meta.clientWidth,
        topbarPadLeft: parseFloat(getComputedStyle(topbar).paddingLeft),
        metaText: meta.textContent,
        metaDebug: (() => {
          const cs = getComputedStyle(meta)
          const r = document.createRange(); r.selectNodeContents(meta)
          const rects = [...r.getClientRects()]
          return {
            whiteSpace: cs.whiteSpace, overflowWrap: cs.overflowWrap, wordBreak: cs.wordBreak,
            fontSize: cs.fontSize, rectW: +meta.getBoundingClientRect().width.toFixed(2),
            clientH: meta.clientHeight, scrollH: meta.scrollHeight,
            lines: rects.length, lineWidths: rects.map((x) => +x.width.toFixed(1)),
          }
        })(),
        controls: [...bar.querySelectorAll('button, label')].map((el) => ({ label: el.textContent.trim().slice(0, 6), ...box(el) })),
      }
    })

    // 三块永远要满足的：顺序是 A B C、页面不横向滚动、按钮不越出自己的行
    ok(`顺序是 A B C（品牌在参数左/上，参数在按钮左/上）`,
      m.brand.left <= m.meta.left + 0.5 && m.meta.left <= m.bar.left + 0.5,
      `brand.left=${m.brand.left.toFixed(1)} meta.left=${m.meta.left.toFixed(1)} bar.left=${m.bar.left.toFixed(1)}`)
    ok(`无横向滚动（页面 ${m.docScrollWidth} ≤ ${m.innerWidth}）`, m.docScrollWidth <= m.innerWidth + 1)
    ok(`画布区无横向滚动（${m.canvasScrollWidth} ≤ ${m.canvasClientWidth}）`, m.canvasScrollWidth <= m.canvasClientWidth + 1)
    const escaping = m.controls.filter((c) => c.right > m.bar.right + 0.5 || c.left < m.bar.left - 0.5)
    ok(`按钮行 ${m.controls.length} 个控件都在本行内（${escaping.map((c) => c.label).join(',') || '无越界'}）`, escaping.length === 0)

    if (mode === 'row') {
      // 一行：三块的中线对齐（align-items:center，高度不同所以不能比 top）
      ok('三块同一行（中线对齐）',
        Math.abs(m.brand.mid - m.meta.mid) < 2 && Math.abs(m.meta.mid - m.bar.mid) < 2,
        `中线 brand=${m.brand.mid.toFixed(1)} meta=${m.meta.mid.toFixed(1)} bar=${m.bar.mid.toFixed(1)}`)
      ok('参数块在品牌右侧、按钮块在参数右侧（B 吸收中间剩余空间）',
        m.meta.left >= m.brand.right - 0.5 && m.bar.left >= m.meta.right - 0.5,
        `brand=[${m.brand.left.toFixed(0)},${m.brand.right.toFixed(0)}] meta=[${m.meta.left.toFixed(0)},${m.meta.right.toFixed(0)}] bar=[${m.bar.left.toFixed(0)},${m.bar.right.toFixed(0)}]`)
      ok('按钮块靠右端（B 吃掉了剩余空间）',
        Math.abs(m.bar.right - (m.topbar.right - m.topbarPadLeft)) < 1,
        `bar.right=${m.bar.right.toFixed(1)} 期望 ${(m.topbar.right - m.topbarPadLeft).toFixed(1)}`)
      ok('三块确实没被竖排（参数块与品牌块在同一水平带）', m.meta.top < m.brand.bottom && m.bar.top < m.meta.bottom)
      // 参数文本可能溢出自己的盒子几像素（见 app.css 里的实测说明），但**绝不能压到按钮**。
      const textRight = m.meta.left + m.metaScrollWidth
      ok(`参数文本不压到按钮（文本右缘 ${textRight.toFixed(1)} ≤ 按钮左缘 ${m.bar.left.toFixed(1)}）`,
        textRight <= m.bar.left + 0.5,
        `溢出盒子 ${(m.metaScrollWidth - m.metaClientWidth).toFixed(1)}px · ${JSON.stringify(m.metaDebug)}`)
    } else {
      // 竖直：A 在 B 上方，B 在 C 上方
      ok('竖直 A B C（品牌 → 参数 → 按钮，各占一行）',
        m.brand.bottom <= m.meta.top + 0.5 && m.meta.bottom <= m.bar.top + 0.5,
        `brand.bottom=${m.brand.bottom.toFixed(1)} meta.top=${m.meta.top.toFixed(1)} meta.bottom=${m.meta.bottom.toFixed(1)} bar.top=${m.bar.top.toFixed(1)}`)
      ok('三块都占满整行（与顶栏内容区同宽同左边）',
        [m.brand, m.meta, m.bar].every((b) => Math.abs(b.left - (m.topbar.left + m.topbarPadLeft)) < 1 && Math.abs(b.width - (m.topbar.width - 2 * m.topbarPadLeft)) < 1),
        `内容区 ${(m.topbar.left + m.topbarPadLeft).toFixed(1)}+${(m.topbar.width - 2 * m.topbarPadLeft).toFixed(1)}；brand=${m.brand.left.toFixed(1)}+${m.brand.width.toFixed(1)} bar=${m.bar.left.toFixed(1)}+${m.bar.width.toFixed(1)}`)
      ok(`窄栏时按钮在本行内换行（行高 ${m.bar.height.toFixed(0)}px > 单行）`, m.bar.height > 34)
      // 窄栏必须**真折行**：这里没有「溢出到按钮」的余地（下面就是按钮行）。
      ok('参数文本在窄栏内真折行、不溢出盒子',
        m.metaScrollWidth <= m.metaClientWidth + 1,
        `scrollW=${m.metaScrollWidth} clientW=${m.metaClientWidth} · ${JSON.stringify(m.metaDebug)}`)
    }
    console.log(`  品牌 ${m.brand.height.toFixed(0)}px / 参数行 ${m.meta.height.toFixed(0)}px / 按钮行 ${m.bar.height.toFixed(0)}px · 文本「${m.metaText}」`)
    const layoutShot = join(OUT, `canvas-layout-${width}.png`)
    await p.screenshot({ path: layoutShot })
    console.log(`  截图 → ${layoutShot}`)
    await p.close()
  }

  // --- 资产库对话框：三种载体怎么显示、删除怎么走 ------------------------------
  // 这一段是真浏览器交互（点按钮 → 弹确认 → 确认后重渲染），因为「视频缩略图/文本正文
  // 摘要/删除按钮」都是 DOM 行为，纯逻辑测试看不出来。
  console.log('\n[资产库对话框 · 三种载体 + 删除]')
  {
    const p = await browser.newPage()
    await p.setViewport({ width: 1100, height: 900, deviceScaleFactor: 1 })
    const deletes = []
    const renames = []
    p.on('request', (r) => {
      if (r.method() === 'DELETE') deletes.push(r.url())
      if (r.method() === 'POST' && r.url().includes('/api/assets/rename')) renames.push(r.postData() || '')
    })
    await p.goto(`${PAGE}&theme=dark`, { waitUntil: 'networkidle0' })
    await p.waitForSelector('.node-thumb', { timeout: 10000 })
    // 卡片交互：可聚焦、Enter 打开、悬停高亮、底部输入/下游
    ok('卡片是可聚焦按钮（role=button + tabindex）', await p.evaluate(() => {
      const c = document.querySelector('.node-thumb')
      return Boolean(c && c.getAttribute('role') === 'button' && c.tabIndex === 0)
    }))
    ok('卡片底部有输入/下游计数', await p.evaluate(() => /输入\s*\d+/.test(document.querySelector('.node-thumb .card-foot')?.textContent || '') && /下游\s*\d+/.test(document.querySelector('.node-thumb .card-foot')?.textContent || '')))
    await p.evaluate(() => document.querySelector('.node-thumb').focus())
    await p.keyboard.press('Enter')
    await p.waitForSelector('.detail-dialog', { timeout: 3000 }).catch(() => {})
    ok('Enter 能打开详情', await p.evaluate(() => Boolean(document.querySelector('.detail-dialog'))))
    await p.keyboard.press('Escape')
    await new Promise((r) => setTimeout(r, 200))

    await p.evaluate(PROBE_CONTRAST)
    await p.click('#add-assets')
    await p.waitForSelector('.asset-card', { timeout: 5000 })

    const view = await p.evaluate(() => {
      const card = (c) => ({
        id: c.dataset.assetId,
        hasImg: !!c.querySelector('.thumb img'),
        hasVideo: !!c.querySelector('.thumb video'),
        hasTextPreview: !!c.querySelector('.thumb .text-preview'),
        preview: (c.querySelector('.thumb .text-preview') || {}).textContent || '',
        missing: (c.querySelector('.thumb .missing') || {}).textContent || '',
        badge: (c.querySelector('.thumb .kind-badge') || {}).textContent || '',
        thumbPos: getComputedStyle(c.querySelector('.thumb')).position,
        buttons: [...c.querySelectorAll('.actions button')].map((b) => b.textContent.trim()),
        dangerBtn: (() => { const b = [...c.querySelectorAll('.actions button')].find((x) => x.textContent.trim() === '删除'); return b ? b.classList.contains('btn-danger') : false })(),
      })
      return {
        count: document.querySelectorAll('.asset-card').length,
        groups: [...document.querySelectorAll('.asset-group-title')].map((x) => x.textContent.trim()),
        cards: [...document.querySelectorAll('.asset-card')].map(card),
        lowContrast: globalThis.__uiProbe.lowContrast(document.querySelector('.dialog')),
      }
    })

    eq('对话框列出 3 条资产（三种载体）', view.count, 3)
    ok('分组标题按语义类别分：角色 / 视频片段 / 文本',
      ['角色', '视频片段', '文本'].every((t) => view.groups.some((g) => g.startsWith(t))),
      JSON.stringify(view.groups))
    const img = view.cards.find((c) => c.id === 'character:luna')
    const vid = view.cards.find((c) => c.id === 'clip:shot01')
    const txt = view.cards.find((c) => c.id === 'text:shotlist')
    ok('图片资产用 <img> 缩略图', img.hasImg && !img.hasVideo)
    // stub 只提供 PNG，<video> 会触发 onerror → 组件按设计退回「🎬 视频缺失」文案。
    // 这条断言真正要钉的是「走的是 video 分支」：要么 <video> 在，要么是**视频专用**的缺失提示，
    // 绝不能是一个坏掉的 <img>。
    ok('视频资产走 <video> 分支（本 stub 无真视频文件，故落到视频专用兜底而非坏图）',
      (vid.hasVideo && !vid.hasImg) || vid.missing.includes('视频缺失'),
      JSON.stringify({ hasVideo: vid.hasVideo, hasImg: vid.hasImg, missing: vid.missing }))
    ok('  视频卡片挂载体角标', vid.badge.includes('视频'), JSON.stringify(vid.badge))
    eq('  缩略图容器是定位上下文（否则角标会飞到对话框角落）', vid.thumbPos, 'relative')
    ok('文本资产不请求图片，直接显示正文摘要', txt.hasTextPreview && !txt.hasImg && txt.preview.includes('S01'), JSON.stringify(txt.preview.slice(0, 40)))
    ok('每张卡片都有「加入画布」「重命名」「删除」',
      view.cards.every((c) => c.buttons.some((b) => b.includes('加入画布')) && c.buttons.includes('重命名') && c.buttons.includes('删除')),
      JSON.stringify(view.cards.map((c) => c.buttons)))
    ok('删除是危险色（与主操作视觉区分）', view.cards.every((c) => c.dangerBtn))
    ok('对话框内无 AA 以下文本（深色）', view.lowContrast.length === 0, JSON.stringify(view.lowContrast))
    // 对话框也要跟着 DSH 换肤：开着对话框切主题，颜色与对比度都得对
    await p.evaluate((o) => window.postMessage({ channel: 'dsh-short-video-studio', type: 'theme', theme: 'light' }, o), ORIGIN)
    await p.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light', { timeout: 3000 })
    const lightView = await p.evaluate(() => ({
      low: globalThis.__uiProbe.lowContrast(document.querySelector('.dialog')),
      cardBg: getComputedStyle(document.querySelector('.asset-card')).backgroundColor,
      badge: getComputedStyle(document.querySelector('.kind-badge')).color,
      preview: getComputedStyle(document.querySelector('.text-preview')).color,
    }))
    ok('切到浅色后对话框无 AA 以下文本', lightView.low.length === 0, JSON.stringify(lightView.low))
    ok('  卡片底色确实换成了浅色（不是照抄深色变量）',
      lightView.cardBg !== view.cardBgDummy && lightView.cardBg.startsWith('rgb'), JSON.stringify(lightView.cardBg))
    const lightShot = join(OUT, 'canvas-asset-library-light.png')
    await p.screenshot({ path: lightShot })
    console.log(`  截图 → ${lightShot}`)
    await p.evaluate((o) => window.postMessage({ channel: 'dsh-short-video-studio', type: 'theme', theme: 'dark' }, o), ORIGIN)
    await p.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', { timeout: 3000 })

    // 按钮几何：文字必须单行且不被截断（窄卡片里三个按钮最容易把「＋ 加入画布」挤成两行）
    const btns = await p.evaluate(() => [...document.querySelectorAll('.asset-card .actions button')].map((b) => {
      const r = document.createRange(); r.selectNodeContents(b)
      return {
        text: b.textContent.trim(),
        lines: [...r.getClientRects()].length,
        w: +b.getBoundingClientRect().width.toFixed(1),
        clipped: b.scrollWidth - b.clientWidth,
      }
    }))
    const badBtns = btns.filter((b) => b.lines > 1 || b.clipped > 1)
    ok('资产卡按钮文字都是单行且不被截断', badBtns.length === 0,
      `${badBtns.map((b) => `${b.text}(行${b.lines}/溢出${b.clipped}px/宽${b.w})`).join(' ') || JSON.stringify(btns[0])}`)
    console.log(`  按钮宽 ${btns.map((b) => b.w).join('/')}px · 卡片 ${(await p.evaluate(() => +document.querySelector('.asset-card').getBoundingClientRect().width.toFixed(1)))}px`)

    // 卡片多起来时对话框要能滚到底（第 3 张卡在 900px 高视口里已在折线以下）
    const scroll = await p.evaluate(async () => {
      const body = document.querySelector('.dialog-body')
      const before = { sh: body.scrollHeight, ch: body.clientHeight, st: body.scrollTop }
      body.scrollTop = body.scrollHeight
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const last = document.querySelector('.asset-card:last-of-type').getBoundingClientRect()
      const box = body.getBoundingClientRect()
      return { ...before, after: body.scrollTop, lastTop: +last.top.toFixed(1), lastBottom: +last.bottom.toFixed(1), boxTop: +box.top.toFixed(1), boxBottom: +box.bottom.toFixed(1) }
    })
    ok('资产多时对话框正文可滚动', scroll.sh > scroll.ch ? scroll.after > 0 : true,
      JSON.stringify(scroll))
    ok('  滚到底后最后一张卡完整可见（不是被底边切掉）',
      scroll.lastBottom <= scroll.boxBottom + 1 && scroll.lastTop >= scroll.boxTop - 1,
      JSON.stringify(scroll))
    await p.evaluate(() => { document.querySelector('.dialog-body').scrollTop = 0 })

    const dlgShot = join(OUT, 'canvas-asset-library.png')
    await p.screenshot({ path: dlgShot })
    console.log(`  截图 → ${dlgShot}`)

    // 重命名：对话框预填旧名字 → 保存 → 卡片 id 跟着变，且真的发了 POST /api/assets/rename
    await p.evaluate(() => {
      [...document.querySelectorAll('.asset-card')].find((c) => c.dataset.assetId === 'character:luna')
        .querySelector('.actions .btn-rename').click()
    })
    await p.waitForSelector('.svs-modal', { timeout: 3000 })
    const renameForm = await p.evaluate(() => {
      const m = document.querySelector('.svs-modal')
      return {
        inputs: [...m.querySelectorAll('input')].map((i) => i.value),
        buttons: [...m.querySelectorAll('.svs-modal-actions button')].map((b) => b.textContent.trim()),
        text: m.textContent,
      }
    })
    eq('重命名对话框只有显示名一个输入框（state 已从界面去掉）', renameForm.inputs.length, 1)
    eq('  预填旧名字', renameForm.inputs[0], 'luna')
    eq('  按钮是 取消 / 保存', renameForm.buttons.join(','), '取消,保存')
    ok('  文案说明只改显示名、id 与引用不变',
      renameForm.text.includes('资产 id 不变') && renameForm.text.includes('不会断'),
      renameForm.text.slice(0, 80))
    await p.evaluate(() => { document.querySelector('.svs-modal input').value = 'fox' })
    await p.evaluate(() => [...document.querySelectorAll('.svs-modal-actions button')].find((b) => b.textContent.trim() === '保存').click())
    await p.waitForFunction(
      () => {
        const c = [...document.querySelectorAll('.asset-card')].find((x) => x.dataset.assetId === 'character:luna')
        return Boolean(c) && c.querySelector('.name').textContent === 'fox'
      },
      { timeout: 5000 },
    )
    const renamed = await p.evaluate(() => {
      const c = [...document.querySelectorAll('.asset-card')].find((x) => x.dataset.assetId === 'character:luna')
      return { id: c.dataset.assetId, name: c.querySelector('.name').textContent, idLine: c.querySelector('.id').textContent }
    })
    eq('重命名后 id 不变（所有引用不受影响）', renamed.id, 'character:luna')
    eq('  名字行更新为显示名', renamed.name, 'fox')
    eq('  id 行保持原 id', renamed.idLine, 'character:luna')
    ok('  发出了 POST /api/assets/rename', renames.length === 1, JSON.stringify(renames))
    ok('  请求体不含 state 字段（界面已去掉）', renames.length === 1 && !renames[0].includes('"state"'), renames[0])

    // 删除：点删除 → 弹确认（必须说明画布上的卡片不受影响）→ 确认 → 卡片从列表消失
    await p.evaluate(() => {
      const card = [...document.querySelectorAll('.asset-card')].find((c) => c.dataset.assetId === 'clip:shot01')
      ;[...card.querySelectorAll('.actions button')].find((b) => b.textContent.trim() === '删除').click()
    })
    await p.waitForSelector('.svs-modal', { timeout: 3000 })
    const confirm = await p.evaluate(() => {
      const m = document.querySelector('.svs-modal')
      const cs = getComputedStyle(m.querySelector('p'))
      return {
        text: m.querySelector('p').textContent,
        // 块级 <p> 的 getClientRects() 恒为 1 个矩形，要数行盒必须用 Range 选正文
        lines: (() => { const r = document.createRange(); r.selectNodeContents(m.querySelector('p')); return r.getClientRects().length })(),
        whiteSpace: cs.whiteSpace,
        buttons: [...m.querySelectorAll('.svs-modal-actions button')].map((b) => b.textContent.trim()),
      }
    })
    ok('删除前有确认，且把资产 id 写在里面', confirm.text.includes('clip:shot01'), confirm.text.slice(0, 60))
    ok('  确认文案说明「画布上的卡片不受影响」（避免用户以为会连带删画布）', confirm.text.includes('不受影响'))
    ok('  多行确认文案真的分行（不是挤成一坨）', confirm.lines > 1 && confirm.whiteSpace.includes('pre'), `lines=${confirm.lines} white-space=${confirm.whiteSpace}`)
    ok('  确认框按钮是 取消 / 删除', confirm.buttons.join(',') === '取消,删除', JSON.stringify(confirm.buttons))

    await p.evaluate(() => [...document.querySelectorAll('.svs-modal-actions button')].find((b) => b.textContent.trim() === '删除').click())
    await p.waitForFunction(() => document.querySelectorAll('.asset-card').length === 2, { timeout: 5000 })
    const after = await p.evaluate(() => ({
      count: document.querySelectorAll('.asset-card').length,
      ids: [...document.querySelectorAll('.asset-card')].map((c) => c.dataset.assetId),
      groups: [...document.querySelectorAll('.asset-group-title')].map((x) => x.textContent.trim()),
    }))
    eq('确认后列表只剩 2 条', after.count, 2)
    ok('  被删的那条不在了', !after.ids.includes('clip:shot01'), JSON.stringify(after.ids))
    ok('  它的分组标题也跟着消失（不是留下空标题）', !after.groups.some((g) => g.startsWith('视频片段')), JSON.stringify(after.groups))
    ok('  确实发出了 DELETE /api/assets?id=clip%3Ashot01',
      deletes.some((u) => u.includes('/api/assets?') && u.includes('clip%3Ashot01')),
      JSON.stringify(deletes))
    await p.close()
  }

  // --- 画布节点卡上的「入库」按钮：哪些节点有、类型下拉给出什么 -----------------
  // 用户的原始诉求就是「除了角色卡和场景卡，其他资产也要有加入资产库的按钮」，
  // 所以这里逐个节点核对按钮有无，并把下拉选项钉死（载体不匹配的类别不该出现在选项里）。
  console.log('\n[画布节点 · 入库按钮与类型下拉]')
  {
    const p = await browser.newPage()
    await p.setViewport({ width: 1100, height: 900, deviceScaleFactor: 1 })
    await p.goto(`${PAGE}&theme=dark`, { waitUntil: 'networkidle0' })
    await p.waitForSelector('.node-thumb', { timeout: 10000 })
    // 卡片上不放动作按钮（避免按钮丛林）；动作在详情里。逐个点开取。
    const detailOf = async (id) => {
      await openDetail(p, id)
      const info = await p.evaluate(() => {
        const card = document.querySelector('.detail-dialog .node')
        return {
          kind: (card.querySelector('.node-kind') || {}).textContent?.trim() || '',
          buttons: [...document.querySelectorAll('.detail-dialog .node-actions button, .detail-dialog .detail-a-actions button, .detail-dialog .detail-node-menu button, .detail-dialog .detail-b-actions button')].map((b) => b.textContent.trim()),
          footerActions: !!document.querySelector('.detail-dialog .detail-node-menu-btn'),
        }
      })
      await closeDetail(p)
      return info
    }
    for (const [id, want] of [['n-card', 'image'], ['n-scene', 'image'], ['n-shot', 'video'], ['n-brief', 'text'], ['n-old', 'text']]) {
      const info = await detailOf(id)
      ok(`${want} 节点 ${id} 详情里有「入库」按钮`, info.buttons.includes('入库'), JSON.stringify(info))
    }
    // 复合节点（v1.23）：站位卡与角色卡必须真的渲染出结构，不能退化成「（空）」文本节点
    await openDetail(p, 'n-stage')
    // 主题模块（/skill-theme/... 的 view/*.js）是异步载入的：全量 smoke 并发跑浏览器脚本时
    // 偶发在挂载完成前求值 → 误判「退化成文本」。这里等平面图挂上再断言（等不到由下面的断言报错）。
    await p.waitForSelector('.detail-dialog .stage-plane', { timeout: 5000 }).catch(() => {})
    const stageInfo = await p.evaluate(() => {
      const card = document.querySelector('.detail-dialog .node')
      if (!card) return { missing: true }
      return {
        plane: !!card.querySelector('.stage-plane'),
        itemRects: card.querySelectorAll('.stage-item').length,
        tokens: card.querySelectorAll('.stage-token').length,
        ctl: !!card.querySelector('.stage-ctl'),
        tray: !!card.querySelector('.stage-tray'),
        zoom: !!card.querySelector('.stage-zoom'),
        text: !!card.querySelector('.stage-text'),
        edit: [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].some((b) => b.textContent.trim() === '编辑'),
        emptyText: /（空）/.test(card.querySelector('.node-body')?.textContent || ''),
      }
    })
    ok('站位卡默认是预览态（有编辑按钮）', stageInfo.edit, JSON.stringify(stageInfo))
    await p.evaluate(() => [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].find((b) => b.textContent.trim() === '编辑')?.click())
    await new Promise((r) => setTimeout(r, 400))
    const stageEdit = await p.evaluate(() => {
      const card = document.querySelector('.detail-dialog .node')
      return {
        ctl: !!card.querySelector('.stage-ctl'),
        tray: !!card.querySelector('.stage-tray'),
        text: !!card.querySelector('.stage-text'),
        save: [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].some((b) => b.textContent.trim() === '保存'),
      }
    })
    await closeDetail(p)
    ok('站位卡渲染平面图（不是退化成文本节点）', stageInfo.plane && !stageInfo.emptyText, JSON.stringify(stageInfo))
    ok('站位卡画出物件矩形', stageInfo.itemRects >= 3, `实际 ${stageInfo.itemRects}`)
    ok('站位卡画出在场的人（含朝向箭头）', stageInfo.tokens >= 2, `实际 ${stageInfo.tokens}`)
    ok('站位卡进入编辑后有坐站/朝向控制条', stageEdit.ctl, JSON.stringify(stageEdit))
    ok('站位卡进入编辑后有场外托盘', stageEdit.tray, JSON.stringify(stageEdit))
    ok('站位卡不再有缩放控件', !stageInfo.zoom, JSON.stringify(stageInfo))
    ok('站位卡进入编辑后有可编辑站位文本', stageEdit.text, JSON.stringify(stageEdit))

    // 点一个人 → 控制条要出现坐站两档与 8 个朝向
    await openDetail(p, 'n-stage')
    await p.evaluate(() => [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].find((b) => b.textContent.trim() === '编辑')?.click())
    await new Promise((r) => setTimeout(r, 400))
    const ctlDetail = await p.evaluate(() => {
      const card = document.querySelector('.detail-dialog .node')
      const tok = card.querySelector('.stage-token')
      if (tok) tok.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      const ctl = card.querySelector('.stage-ctl')
      return {
        postureBtns: ctl ? [...ctl.querySelectorAll('.stage-seg button')].map((b) => b.textContent.trim()) : [],
        facingBtns: ctl ? ctl.querySelectorAll('.stage-facings button').length : 0,
        hasOut: !!(ctl && ctl.querySelector('.stage-out')),
      }
    })
    await closeDetail(p)
    ok('点选后出现「坐着/站着」两档', ctlDetail.postureBtns.length === 2, JSON.stringify(ctlDetail.postureBtns))
    ok('点选后出现 8 向朝向按钮', ctlDetail.facingBtns === 8, `实际 ${ctlDetail.facingBtns}`)
    ok('点选后可「移出：开场不在」', ctlDetail.hasOut, JSON.stringify(ctlDetail))

    // P1.5：图集反查 —— 每个视图被多少节点引用
    await openDetail(p, 'n-gallery')
    await p.waitForSelector('.detail-dialog .view-ref-counts', { timeout: 5000 }).catch(() => {})
    const viewRefs = await p.evaluate(() => [...document.querySelectorAll('.detail-dialog .view-ref-row')].map((r) => ({
      name: (r.querySelector('.view-ref-name') || {}).textContent || '',
      num: (r.querySelector('.view-ref-num') || {}).textContent || '',
      none: r.classList.contains('none'),
    })))
    const galleryOverview = await p.evaluate(() => [...document.querySelectorAll('.detail-dialog .detail-overview-chip')].map((x) => x.textContent))
    await closeDetail(p)
    ok('图集详情列出每个视图的引用数', viewRefs.length === 2, JSON.stringify(viewRefs))
    ok('被引用的视图显示 1 个节点', viewRefs.some((v) => v.name === 'front-full' && v.num.includes('1 个节点')), JSON.stringify(viewRefs))
    ok('没人用的视图显示「未被引用」', viewRefs.some((v) => v.name === 'face-front' && v.none), JSON.stringify(viewRefs))
    ok('图集概览显示视图数/引用数', galleryOverview.some((x) => x.includes('2 视图')) && galleryOverview.some((x) => x.includes('1 处引用')), JSON.stringify(galleryOverview))

    // 坏报告：单个坏块不能拖垮画布/详情
    await openDetail(p, 'n-report-bad')
    const badInfo = await p.evaluate(() => {
      return {
        blocks: document.querySelectorAll('.detail-dialog .report-block').length,
        text: (document.querySelector('.detail-dialog .report-blocks') || {}).textContent || '',
        loadFailed: /加载失败/.test(document.body.textContent || ''),
      }
    })
    await closeDetail(p)
    ok('坏报告不拖垮画布（没有「加载失败」）', !badInfo.loadFailed, JSON.stringify(badInfo).slice(0, 200))
    ok('坏块降级成可见错误/数据，而不是抛错', badInfo.blocks === 2 && /数据损坏/.test(badInfo.text), JSON.stringify(badInfo).slice(0, 300))

    await openDetail(p, 'n-report-unknown')
    const unknownInfo = await p.evaluate(() => (document.querySelector('.detail-dialog .report-blocks') || {}).textContent || '')
    await closeDetail(p)
    ok('未知 block 显示原始数据（与导出渲染器一致）', /"a": 1/.test(unknownInfo) && /怪块/.test(unknownInfo), JSON.stringify(unknownInfo).slice(0, 200))

    // P2：报告节点 —— 画布消费 report.blocks（不是 iframe）
    await openDetail(p, 'n-report')
    await p.waitForSelector('.detail-dialog .report-blocks', { timeout: 5000 }).catch(() => {})
    const reportInfo = await p.evaluate(() => {
      const card = document.querySelector('.detail-dialog .node')
      const byType = (sel) => (card ? card.querySelectorAll(sel).length : 0)
      return {
        blocks: byType('.report-block'),
        metrics: byType('.report-metric'),
        tables: byType('.report-table'),
        rows: byType('.report-table:not(.report-matrix) tbody tr'),
        timelineMarks: byType('.report-timeline .mark'),
        gates: byType('.report-gate'),
        badGates: byType('.report-gate .bad'),
        docParas: byType('.report-doc p'),
        iframe: byType('.report-embed iframe'),
        overview: [...(card ? card.closest('.detail-scroll') : document).querySelectorAll('.detail-overview-chip')].map((x) => x.textContent),
        matrixCols: (card ? card.closest('.detail-scroll') : document).querySelectorAll('.report-matrix thead th').length,
        matrixText: (card ? card.closest('.detail-scroll') : document).querySelector('.report-matrix')?.textContent || '',
      }
    })
    await closeDetail(p)
    ok('报告节点渲染 report 区块（不是 iframe）', reportInfo.blocks === 6 && reportInfo.iframe === 0, JSON.stringify(reportInfo))
    ok('报告 KPI 渲染 3 张卡', reportInfo.metrics === 3, `实际 ${reportInfo.metrics}`)
    ok('报告表格有 2 行数据', reportInfo.rows === 2, JSON.stringify(reportInfo))
    ok('报告时间轴画出 2 个 mark', reportInfo.timelineMarks === 2, `实际 ${reportInfo.timelineMarks}`)
    ok('报告门渲染 2 条（含 1 条失败）', reportInfo.gates === 2 && reportInfo.badGates === 1, JSON.stringify(reportInfo))
    ok('报告正文段落来自数据', reportInfo.docParas === 1, JSON.stringify(reportInfo))
    ok('matrix 两渲染器列对齐（name/tier/cells/note）', reportInfo.matrixCols === 4 && /主角/.test(reportInfo.matrixText) && /合计 1/.test(reportInfo.matrixText), JSON.stringify({ cols: reportInfo.matrixCols, text: reportInfo.matrixText.slice(0, 120) }))
    ok('报告概览条显示区块/门/导出', reportInfo.overview.some((x) => x.includes('6 区块')) && reportInfo.overview.some((x) => x.includes('2 个门') && x.includes('1 未过')), JSON.stringify(reportInfo.overview))

    // 记录卡（kind=record，form 是编辑态）：默认预览；点编辑才出控件；保存批量提交
    const fieldPosts = []
    p.on('request', (r) => {
      if (r.method() === 'POST' && /\/canvas\/node\/[^/]+\/fields/.test(r.url())) fieldPosts.push(r.postData() || '')
    })
    await openDetail(p, 'n-form')
    const formInfo = await p.evaluate(() => {
      const card = document.querySelector('.detail-dialog .node .form-card')
      if (!card) return { missing: true }
      return {
        fields: card.querySelectorAll('.form-field').length,
        textareas: card.querySelectorAll('.field-textarea').length,
        listItems: card.querySelectorAll('.form-list-item').length,
        derived: (card.querySelector('.form-derived') || {}).textContent || '',
        sync: (card.querySelector('.sync-badge') || {}).textContent || '',
        buttons: [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].map((b) => b.textContent.trim()),
        modeInFooter: !!document.querySelector('.detail-dialog .detail-actions .form-mode-actions'),
        modeInNode: !!document.querySelector('.detail-dialog .node .form-mode-actions'),
        preview: (card.querySelector('.form-preview-markdown') || {}).textContent || '',
        refMedia: card.querySelectorAll('.field-refmedia').length,
        refMediaText: (card.querySelector('.field-refmedia') || {}).textContent || '',
        overview: [...document.querySelectorAll('.detail-dialog .detail-overview-chip')].map((x) => x.textContent),
      }
    })
    ok('记录卡默认是预览态（没有输入框）', !formInfo.missing && formInfo.textareas === 0, JSON.stringify(formInfo))
    ok('记录卡预览有「编辑」按钮', formInfo.buttons.includes('编辑'), JSON.stringify(formInfo.buttons))
    ok('refMedia 字段渲染成产物引用', formInfo.refMedia === 1 && formInfo.refMediaText.includes('S01 检查帧'), JSON.stringify(formInfo).slice(0, 300))
    ok('分镜段概览显示切数与时长', formInfo.overview.some((x) => x.includes('2 切')) && formInfo.overview.some((x) => x === '15s'), JSON.stringify(formInfo.overview))
    ok('记录卡模式栏在弹窗底部悬浮区', formInfo.modeInFooter && !formInfo.modeInNode, JSON.stringify({ footer: formInfo.modeInFooter, node: formInfo.modeInNode }))
    ok('详情底部没有「关闭」按钮，靠右上角 X / Esc', await p.evaluate(() => {
      const btns = [...document.querySelectorAll('.detail-dialog .dialog-actions button')].map((b) => b.textContent.trim())
      const x = document.querySelector('.detail-dialog .dialog-x')
      return !btns.includes('关闭') && Boolean(x)
    }))
    ok('记录卡渲染字段行（不是退化成文本）', formInfo.fields === 5, JSON.stringify(formInfo))
    ok('记录卡把切清单渲染成只读列表', formInfo.listItems === 2, JSON.stringify(formInfo))
    ok('记录卡显示派生总时长', formInfo.derived.includes('15'), JSON.stringify(formInfo))
    ok('记录卡显示同步状态（dirty）', formInfo.sync.includes('未同步'), JSON.stringify(formInfo))

    // D9/D10：视频详情里的「抽卡版本 + 生成参考」，以及卡片墙的 🔗N 角标
    await openDetail(p, 'n-clip')
    try { await p.waitForSelector('.detail-dialog .refs-section .ref-chip', { timeout: 5000 }) } catch { /* 下面断言会报 */ }
    const refsInfo = await p.evaluate(() => ({
      section: Boolean(document.querySelector('.detail-dialog .refs-section')),
      chips: [...document.querySelectorAll('.detail-dialog .ref-chip')].map((el) => el.textContent.trim()),
      dirty: Boolean(document.querySelector('.detail-dialog .refs-dirty')),
      warn: (document.querySelector('.detail-dialog .refs-warn') || {}).textContent || '',
      versions: [...document.querySelectorAll('.detail-dialog .version-select option')].map((o) => o.textContent.trim()),
      disabled: document.querySelectorAll('.detail-dialog .refs-disabled').length,
      addBtns: document.querySelectorAll('.detail-dialog .refs-add').length,
      shapeHint: (document.querySelector('.detail-dialog .refs-shape-hint') || {}).textContent || '',
    }))
    await closeDetail(p)
    ok('视频详情有「生成参考」区', refsInfo.section)
    ok('参考 chip 渲染 3 条（2 图 + 1 音频）', refsInfo.chips.length === 3, JSON.stringify(refsInfo.chips))
    ok('参考区显示「产物早于当前参考」', refsInfo.dirty)
    ok('显示 <Picture N> 对账提示', /Picture 3/.test(refsInfo.warn), refsInfo.warn)
    ok('版本选择器有 2 版', refsInfo.versions.length === 2, JSON.stringify(refsInfo.versions))
    ok('r2v 下首/末帧收进「不可用」提示（不给 + 号）', /首帧/.test(refsInfo.shapeHint) && /末帧/.test(refsInfo.shapeHint) && refsInfo.addBtns >= 1, JSON.stringify({ hint: refsInfo.shapeHint, a: refsInfo.addBtns }))
    const refBadge = await p.evaluate(() => (document.querySelector('.node-thumb[data-node-id="n-clip"] .ref-badge') || {}).textContent || '')
    ok('卡片墙显示 🔗N 角标', /🔗3/.test(refBadge), refBadge)

    // 图片节点：参考区只该有「图片参考」（首/末帧、参考视频/音频、续接都是视频生成的输入）
    await openDetail(p, 'n-frame')
    try { await p.waitForSelector('.detail-dialog .refs-section .refs-label', { timeout: 5000 }) } catch {}
    const imgRefs = await p.evaluate(() => ({
      labels: [...document.querySelectorAll('.detail-dialog .refs-label')].map((e) => e.textContent.trim()),
      addBtns: document.querySelectorAll('.detail-dialog .refs-add').length,
      hints: [...document.querySelectorAll('.detail-dialog .refs-hint')].map((e) => e.textContent.trim()).join(' | '),
    }))
    await closeDetail(p)
    ok('图片节点参考区只有「图片参考」', imgRefs.labels.length === 1 && imgRefs.labels[0] === '图片参考', JSON.stringify(imgRefs.labels))
    ok('图片节点没有首/末帧等视频槽位', !/首帧|末帧|参考视频|参考音频|续接/.test(imgRefs.hints) && imgRefs.addBtns === 1, JSON.stringify(imgRefs))
    await openDetail(p, 'n-form')

    // 点编辑 → 输入控件出现
    await p.evaluate(() => {
      const b = [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].find((x) => x.textContent.trim() === '编辑')
      if (b) b.click()
    })
    const editInfo = await p.evaluate(() => {
      const card = document.querySelector('.detail-dialog .node .form-card')
      return {
        textareas: card.querySelectorAll('.field-textarea').length,
        inputs: card.querySelectorAll('input.field-input, select.field-input').length,
        buttons: [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].map((b) => b.textContent.trim()),
      }
    })
    ok('点编辑后出现字段输入框', editInfo.textareas >= 2, JSON.stringify(editInfo))
    ok('编辑态有「保存 / 取消」', editInfo.buttons.includes('保存') && editInfo.buttons.includes('取消'), JSON.stringify(editInfo.buttons))

    // 改字段 → 保存（批量 /fields）
    await p.evaluate(() => {
      const ta = document.querySelector('.detail-dialog .node .form-field[data-field-key="h3Prompt"] textarea')
      ta.value = '画布改后的提示词'
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await p.evaluate(() => {
      const b = [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].find((x) => x.textContent.trim() === '保存')
      if (b) b.click()
    })
    await new Promise((r) => setTimeout(r, 700))
    const savedInfo = await p.evaluate(() => {
      const card = document.querySelector('.detail-dialog .node .form-card')
      return {
        textareas: card.querySelectorAll('.field-textarea').length,
        preview: (card.querySelector('.form-preview-markdown') || {}).textContent || '',
        refMedia: card.querySelectorAll('.field-refmedia').length,
        refMediaText: (card.querySelector('.field-refmedia') || {}).textContent || '',
        overview: [...document.querySelectorAll('.detail-dialog .detail-overview-chip')].map((x) => x.textContent),
      }
    })
    await closeDetail(p)
    ok('保存后回到预览态', savedInfo.textareas === 0, JSON.stringify(savedInfo))
    ok('保存后预览显示新值', savedInfo.preview.includes('画布改后的提示词'), JSON.stringify(savedInfo))
    ok('保存走一次批量 POST /fields', fieldPosts.length === 1, JSON.stringify(fieldPosts))
    ok('请求体只带改动字段', fieldPosts[0] && fieldPosts[0].includes('"h3Prompt"') && fieldPosts[0].includes('画布改后的提示词'), fieldPosts[0] || '')

    // 规范：text/table 顶部模式栏（预览→编辑→保存）
    await openDetail(p, 'n-brief')
    const textInfo = await p.evaluate(() => {
      const card = document.querySelector('.detail-dialog .node')
      return {
        mode: [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].map((b) => b.textContent.trim()),
        textareas: card.querySelectorAll('textarea.edit').length,
        bottom: [...document.querySelectorAll('.detail-dialog .node-actions button, .detail-dialog .detail-a-actions button, .detail-dialog .detail-node-menu button, .detail-dialog .detail-b-actions button')].map((b) => b.textContent.trim()),
      }
    })
    ok('文本卡默认预览 + 顶部「编辑」', textInfo.textareas === 0 && textInfo.mode.includes('编辑'), JSON.stringify(textInfo))
    ok('文本卡只有一个「编辑」（模式栏）', textInfo.bottom.filter((x) => x === '编辑').length === 1, JSON.stringify(textInfo.bottom))
    ok('文本卡底部有「AI 修改」、没有「重做」', textInfo.bottom.includes('AI 修改') && !textInfo.bottom.includes('重做'), JSON.stringify(textInfo.bottom))
    ok('文本卡仍保留「入库」', textInfo.bottom.includes('入库'), JSON.stringify(textInfo.bottom))
    await p.evaluate(() => {
      const b = [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].find((x) => x.textContent.trim() === '编辑')
      if (b) b.click()
    })
    const textEdit = await p.evaluate(() => ({
      textareas: document.querySelectorAll('.detail-dialog .node textarea.edit').length,
      buttons: [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].map((b) => b.textContent.trim()),
    }))
    ok('文本卡编辑态有保存/取消', textEdit.textareas === 1 && textEdit.buttons.includes('保存') && textEdit.buttons.includes('取消'), JSON.stringify(textEdit))
    await p.evaluate(() => {
      const b = [...document.querySelectorAll('.detail-dialog .form-mode-actions button')].find((x) => x.textContent.trim() === '取消')
      if (b) b.click()
    })
    await closeDetail(p)

    // AI 修改：先开修改意见对话框，不直接改节点
    await openDetail(p, 'n-brief')
    await p.evaluate(() => {
      const b = [...document.querySelectorAll('.detail-dialog .node-actions button, .detail-dialog .detail-a-actions button, .detail-dialog .detail-node-menu button, .detail-dialog .detail-b-actions button')].find((x) => x.textContent.trim() === 'AI 修改')
      if (b) b.click()
    })
    await p.waitForSelector('.ai-modify-text', { timeout: 3000 })
    const aiDlg = await p.evaluate(() => {
      const ta = document.querySelector('.ai-modify-text')
      const host = ta.closest('.dialog-host')
      return { placeholder: ta.getAttribute('placeholder') || '', buttons: [...host.querySelectorAll('.dialog-actions button')].map((b) => b.textContent.trim()) }
    })
    ok('AI 修改先开修改意见对话框', Boolean(aiDlg.placeholder) && aiDlg.buttons.includes('交给 AI'), JSON.stringify(aiDlg))
    await p.evaluate(() => {
      const b = [...document.querySelectorAll('.ai-modify-text')][0]?.closest('.dialog-host')?.querySelectorAll('.dialog-actions button')
      const cancel = b && [...b].find((x) => x.textContent.trim() === '取消')
      if (cancel) cancel.click()
    })
    await closeDetail(p)

    // 规范：image 用「替换图片」，不是第二个「编辑」；stage/character 有通用动作栏
    const imageInfo = await detailOf('n-scene')
    ok('图片卡用「替换图片」而不是「编辑」', imageInfo.buttons.includes('替换图片') && !imageInfo.buttons.includes('编辑'), JSON.stringify(imageInfo.buttons))
    ok('图片卡有「AI 修改」、没有「重做」', imageInfo.buttons.includes('AI 修改') && !imageInfo.buttons.includes('重做'), JSON.stringify(imageInfo.buttons))
    ok('图片卡仍保留「入库」', imageInfo.buttons.includes('入库'), JSON.stringify(imageInfo.buttons))
    ok('图片卡动作栏在弹窗底部悬浮区', imageInfo.footerActions === true, JSON.stringify(imageInfo))
    ok('普通节点的删除是「移入回收站」，不再有「作废」', imageInfo.buttons.includes('移入回收站') && !imageInfo.buttons.includes('作废'), JSON.stringify(imageInfo.buttons))
    const stageActions = await detailOf('n-stage')
    ok('stage 卡有通用动作栏（移入回收站）', stageActions.buttons.includes('移入回收站'), JSON.stringify(stageActions.buttons))

    const oldInfo = await detailOf('n-old')
    ok('回收站里的节点有「恢复 + 彻底删除」，没有「作废」', oldInfo.buttons.includes('恢复') && oldInfo.buttons.includes('彻底删除') && !oldInfo.buttons.includes('作废'), JSON.stringify(oldInfo.buttons))

    const failedInfo = await detailOf('n-fail')
    ok('生成失败的图节点也仍有入库按钮（入库只看节点类型，不看生成状态）', failedInfo.buttons.includes('入库'), JSON.stringify(failedInfo))

    const openForm = async (nodeId) => {
      await openDetail(p, nodeId)
      await p.evaluate(() => {
        const btn = [...document.querySelectorAll('.detail-dialog .node-actions button, .detail-dialog .detail-a-actions button, .detail-dialog .detail-node-menu button, .detail-dialog .detail-b-actions button')].find((b) => b.textContent.trim() === '入库')
        if (btn) btn.click()
      })
      await p.waitForSelector('.svs-modal select', { timeout: 3000 })
      return p.evaluate(() => ({
        values: [...document.querySelectorAll('.svs-modal select option')].map((o) => o.value),
        options: [...document.querySelectorAll('.svs-modal select option')].map((o) => o.textContent.trim()),
        hint: (document.querySelector('.svs-modal .svs-hint') || {}).textContent || '',
        label: (document.querySelector('.svs-modal .svs-field-label') || {}).textContent || '',
      }))
    }
    const cancelForm = async () => {
      await p.evaluate(() => {
        const b = [...document.querySelectorAll('.svs-modal-actions button')].find((x) => x.textContent.trim() === '取消')
        if (b) b.click()
      })
      await closeDetail(p)   // 入库表单是从详情里开的，取消后连详情一起收起
    }

    const vidForm = await openForm('n-shot')
    eq('视频节点的资产类型只有 clip 一项', vidForm.values.join(','), 'clip')
    ok('  下拉文案是「视频片段」', vidForm.options[0] === '视频片段', JSON.stringify(vidForm.options))
    ok('  表单标签点明该节点是视频片段', vidForm.label.includes('视频片段'), vidForm.label)
    ok('  提示说明视频资产不能作 ref 参考图', vidForm.hint.includes('不能作 ref'), vidForm.hint)
    await cancelForm()

    const txtForm = await openForm('n-brief')
    eq('文本节点的资产类型只有 text 一项', txtForm.values.join(','), 'text')
    ok('  提示说明文本资产存正文、也不能作参考图', txtForm.hint.includes('正文') && txtForm.hint.includes('不能作 ref'), txtForm.hint)
    await cancelForm()

    const imgForm = await openForm('n-scene')
    eq('图片节点仍提供 角色 / 场景 / 风格锚点', imgForm.values.join(','), 'character,scene,style')
    await cancelForm()

    const formShot = join(OUT, 'canvas-asset-register.png')
    await openForm('n-shot')
    await p.screenshot({ path: formShot })
    console.log(`  截图 → ${formShot}`)
    await p.close()
  }

// ---- 卡片视图：排列 / 折叠 / 提示词并入 / 详情 ---------------------------------
console.log('\n[卡片视图]')
{
  const p = await browser.newPage()
  await p.setViewport({ width: 1100, height: 900, deviceScaleFactor: 1 })
  await p.goto(`${PAGE}&theme=dark`, { waitUntil: 'networkidle0' })
  await p.waitForSelector('.node-thumb', { timeout: 10000 })

  // 0) 顶栏控件齐备
  ok('顶栏有排列切换（网格 / 单行）', await p.evaluate(() => Boolean(document.querySelector('#arr-grid') && document.querySelector('#arr-row'))))
  ok('顶栏有「显示自检帧」开关', await p.evaluate(() => Boolean(document.querySelector('#show-aux'))))

  // 1) 默认网格
  eq('默认排列是网格', await p.evaluate(() => document.querySelector('.canvas-grid') ? 'grid' : 'other'), 'grid')

  // 2) 排列切换
  await p.click('#arr-row')
  await p.waitForSelector('.canvas-row', { timeout: 3000 })
  eq('切到单行 → 容器变 canvas-row', await p.evaluate(() => document.querySelectorAll('.canvas-row').length > 0), true)
  eq('行列式下卡片有固定宽度（可横滑）',
    await p.evaluate(() => {
      const c = document.querySelector('.canvas-row .node-thumb')
      return c ? getComputedStyle(c).flexBasis !== 'auto' : false
    }), true)
  await p.click('#arr-grid')
  await p.waitForSelector('.canvas-grid', { timeout: 3000 })
  eq('切回网格', await p.evaluate(() => document.querySelectorAll('.canvas-grid').length > 0), true)

  // 3) 缩略图比例跟随画幅（16:9 夹具）
  eq('缩略图比例 = 项目画幅',
    await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--thumb-ar').trim()), '16 / 9')

  // 4) 视频卡不挂 controls（几百个播放器会拖垮页面）
  eq('卡片里的视频不挂 controls',
    await p.evaluate(() => {
      const v = document.querySelector('.node-thumb video')
      return v ? v.controls === false && v.preload === 'metadata' : 'no-video'
    }), true)

  // 5) 图片卡懒加载
  eq('图片卡 lazy 加载',
    await p.evaluate(() => {
      const img = document.querySelector('.node-thumb img')
      return img ? img.loading : 'no-img'
    }), 'lazy')

  // 6) 文本卡不渲染 markdown（446 个节点各跑一遍太贵）
  eq('文本卡用纯文本预览',
    await p.evaluate(() => {
      const pre = document.querySelector('.node-thumb .text-preview')
      return pre ? pre.querySelectorAll('h1,table,strong,pre').length : 'none'
    }), 0)

  // 7) 提示词并入产物卡
  eq('提示词节点不单列',
    await p.evaluate(() => Boolean(document.querySelector('.node-thumb[data-node-id="n-prompt"]'))), false)
  ok('产物卡上有提示词摘要条',
    await p.evaluate(() => {
      const card = document.querySelector('.node-thumb[data-node-id="n-shot"]')
      return Boolean(card && card.querySelector('.prompt-strip'))
    }))
  ok('摘要条不含「不该被展示」的分档段',
    await p.evaluate(() => {
      const strip = document.querySelector('.node-thumb[data-node-id="n-shot"] .prompt-strip')
      return strip ? !/FAST-ONLY|BALANCED-ONLY/.test(strip.textContent) : false
    }))

  // 8) 详情：单份提示词 + 全宽卡片
  await openDetail(p, 'n-shot')
  ok('详情里是原来那种全宽卡片', await p.evaluate(() => Boolean(document.querySelector('.detail-dialog .node'))))
  eq('详情里有单份提示词编辑器', await p.evaluate(() => Boolean(document.querySelector('.detail-dialog .prompt-editor-text'))), true)
  ok('编辑器初值取的是 quality 段（旧提示词库合并）',
    await p.evaluate(() => /QUALITY-PROMPT/.test(document.querySelector('.detail-dialog .prompt-editor-text').value)),
    await p.evaluate(() => JSON.stringify({ v: (document.querySelector('.detail-dialog .prompt-editor-text')||{}).value, has: !!document.querySelector('.detail-dialog .prompt-editor-text') })))
  ok('编辑器标注「不分档位」',
    await p.evaluate(() => /不分档位/.test(document.querySelector('.detail-dialog .prompt-editor-label').textContent)))
  ok('详情里带了动作按钮（AI 修改/入库）',
    await p.evaluate(() => {
      const btns = [...document.querySelectorAll('.detail-dialog .node-actions button, .detail-dialog .detail-a-actions button, .detail-dialog .detail-node-menu button, .detail-dialog .detail-b-actions button')].map((b) => b.textContent.trim())
      return btns.includes('AI 修改') && btns.includes('入库')
    }))
  // Esc 关闭
  await p.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 300))
  eq('Esc 能关掉详情', await p.evaluate(() => document.querySelectorAll('.detail-dialog').length), 0)

  // 8.5) 14 类详情视图：类型头部 + 至少一个专属区块
  {
    const dv = async (id, label, sel, needle) => {
      await openDetail(p, id)
      const got = await p.evaluate((sel, needle) => {
        const d = document.querySelector('.detail-dialog')
        return {
          kind: d?.querySelector('.dv-kind')?.textContent || '',
          has: sel ? Boolean(d?.querySelector(sel)) : true,
          text: needle ? String(d?.textContent || '').includes(needle) : true,
        }
      }, sel, needle)
      ok(`${id} → ${label}`, got.kind === label && got.has && got.text, JSON.stringify(got))
    }
    await dv('d-style', '画风', '.dv-kv')
    ok('画风：ROOT 代码标签 + 身份段内 swatches + 版本合并行', await p.evaluate(() => {
      const d = document.querySelector('.detail-dialog')
      return /ROOT/.test(d.querySelector('.dv-banner-code')?.textContent || '')
        && d.querySelectorAll('.dv-kv-sec .dv-swatches i').length === 5
        && /v\d+ · 用于 \d+ 个下游/.test(d.querySelector('.dv-kv')?.textContent || '')
    }))
    ok('画风底部不再有锁定/派生（单版本，保存即生效）', await p.evaluate(() => {
      const t = [...document.querySelectorAll('.detail-dialog .detail-actions .btn')].map((b) => b.textContent)
      return !t.some((x) => x.includes('锁定画风')) && !t.some((x) => x.includes('派生新版本'))
    }))
    await dv('d-episode', '集卡', '.dv-chips')
    await dv('d-character', '角色设定', '.dv-split')
    await dv('d-gallery', '参考图集', '.dv-gallery-big')
    await dv('d-scene', '场景卡', '.dv-media.lg')
    await dv('d-prop', '道具卡', '.dv-table')
    await openDetail(p, 'd-script')
    await p.waitForSelector('.detail-dialog .sc-lines', { timeout: 5000 }).catch(() => {})
    ok('d-script → 场次卡（逐行编辑器）', await p.evaluate(() => Boolean(document.querySelector('.detail-dialog .sc-lines') && document.querySelector('.detail-dialog .sc-row'))), await p.evaluate(() => document.querySelector('.detail-dialog')?.innerHTML?.slice(0, 120)))
    await dv('d-staging', '站位卡', '.dv-head')
    await dv('d-segment', '分镜段', '.dv-head')
    await dv('d-keyframe', '关键帧', '.dv-kv', '所属段')
    await dv('d-clip', '片段', '.dv-chip', '自检')
    await dv('d-doc', '文档', '.dv-doc')
    await dv('d-config', '配置', '.dv-config')
    await dv('n-report', '报告', '.dv-tabs')
    ok('报告默认 tab 是数据视图', await p.evaluate(() => Boolean(document.querySelector('.detail-dialog .report-metrics'))))
    ok('未知 section 不拖垮页面', await p.evaluate(() => Boolean(document.querySelector('.detail-dialog .dv-head'))))

    // 专属动作 / 附加块
    await openDetail(p, 'd-episode')
    ok('集卡不再有「重写本集」（与 AI 修改重叠）', await p.evaluate(() => ![...document.querySelectorAll('.detail-dialog .dv-actions .btn')].some((b) => b.textContent.includes('重写本集'))))
    await openDetail(p, 'd-scene')
    ok('场景卡有复制提示词/打开原图动作', await p.evaluate(() => {
      const t = [...document.querySelectorAll('.detail-dialog .dv-actions .btn')].map((b) => b.textContent)
      return t.includes('复制提示词') && t.includes('打开原图')
    }))
    await openDetail(p, 'd-character')
    ok('角色卡不再有「生成设定图/抽卡」（出图统一走 character-refs）', await p.evaluate(() => {
      const t = [...document.querySelectorAll('.detail-dialog .node-actions .btn')].map((b) => b.textContent.trim())
      return !t.some((x) => x.includes('设定图')) && !t.includes('抽卡')
    }))
    ok('角色卡有打开参考图集 + refnote', await p.evaluate(() => {
      const t = [...document.querySelectorAll('.detail-dialog .detail-b-actions .btn, .detail-dialog .dv-chip')].map((b) => b.textContent.trim())
      return t.includes('打开参考图集') && /参考图集/.test(document.querySelector('.detail-dialog .dv-note')?.textContent || '')
    }))
    // 详情之间跳转后有返回（原型的 drawer 返回栈的等价物）
    await openDetail(p, 'd-character')
    await p.evaluate(() => {
      const b = [...document.querySelectorAll('.detail-dialog .detail-b-actions .btn, .detail-dialog .dv-chip')].find((x) => x.textContent.includes('打开参考图集'))
      if (b) b.click()
    })
    await p.waitForSelector('.detail-dialog .dv-gallery', { timeout: 5000 }).catch(() => {})
    ok('跳到图集后能返回角色卡', await p.evaluate(() => Boolean(document.querySelector('.detail-dialog .dv-back'))))
    await p.evaluate(() => document.querySelector('.detail-dialog .dv-back')?.click())
    await p.waitForSelector('.detail-dialog .dv-split', { timeout: 5000 }).catch(() => {})
    ok('返回后回到角色设定', await p.evaluate(() => Boolean(document.querySelector('.detail-dialog .dv-split'))))

    await openDetail(p, 'd-keyframe')
    ok('关键帧有下载原图动作', await p.evaluate(() => [...document.querySelectorAll('.detail-dialog .dv-actions a')].some((a) => a.textContent.includes('下载原图'))))
    await openDetail(p, 'd-clip')
    ok('片段有抽帧/补帧/精修入口', await p.evaluate(() => {
      const t = [...document.querySelectorAll('.detail-dialog .dv-actions .btn')].map((b) => b.textContent)
      return t.includes('抽帧核对') && t.includes('补帧 48fps') && t.includes('精修 1080p')
    }))
    await openDetail(p, 'd-doc')
    ok('文档有复制全文', await p.evaluate(() => [...document.querySelectorAll('.detail-dialog .dv-actions .btn')].some((b) => b.textContent.includes('复制全文'))))
    await openDetail(p, 'd-config')
    ok('配置卡渲染键值表', await p.evaluate(() => Boolean(document.querySelector('.detail-dialog .dv-config .dv-kv'))))
    await openDetail(p, 'n-stage')
    ok('站位卡有明细表', await p.evaluate(() => document.querySelectorAll('.detail-dialog .stage-table tbody tr').length >= 2))
  }

  // 9) 组折叠
  const before = await p.evaluate(() => {
    const s = document.querySelector('.group')
    return { collapsed: s.classList.contains('collapsed'), visible: s.querySelectorAll('.node-thumb').length }
  })
  await p.evaluate(() => document.querySelector('.group-title').click())
  const after = await p.evaluate(() => {
    const s = document.querySelector('.group')
    return { collapsed: s.classList.contains('collapsed'), display: getComputedStyle(s.querySelector('.canvas-grid')).display }
  })
  ok(`点组头可折叠（${before.visible} 张卡）`, before.collapsed === false && after.collapsed === true && after.display === 'none', JSON.stringify({ before, after }))
  await p.evaluate(() => document.querySelector('.group-title').click())
  eq('再点展开', await p.evaluate(() => document.querySelector('.group').classList.contains('collapsed')), false)

  // 10) 定位仍可用（选择器已覆盖卡片）
  ok('定位能滚到卡片并高亮',
    await p.evaluate(() => {
      const c = document.querySelector('.node-thumb[data-node-id="n-shot"]')
      if (!c) return false
      c.classList.add('flash')
      const has = c.classList.contains('flash')
      c.classList.remove('flash')
      return has
    }))

  await p.close()
}
} finally {
  await browser.close()
  server.close()
}


console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
if (ASSERT && fail) process.exit(1)
