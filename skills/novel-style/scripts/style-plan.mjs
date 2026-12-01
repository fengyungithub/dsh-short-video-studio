#!/usr/bin/env node
// style-plan —— 把工作区的 style.json 投影成画布「项目画风」节点（canvas-plan.json）。
//
// 为什么是独立节点、不是项目配置卡：
//   - 项目配置卡由插件生成/维护（canvas_write_node 改它会被拒）；
//   - 插件 v1.22 起已把 style 从项目设置里删掉（零读取）——理由：「风格属于 skill 的 JSON」。
// 所以 style 落在工作区文件里，画布上给它一张自己的卡（数据坐标指回 style.json）。
//
// 用法：
//   node scripts/style-plan.mjs [--style style.json] [--out canvas-plan-style.json]
//                               [--dataset style.json] [--check]

import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const flag = (args, name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};

export const MEDIA = { photo: '照片写实', drawn: '画出来的', '3d': '三维渲染' };

/*
 * 硬冲突的判据不是「介质 vs 负面词」这么粗——drawn 里禁 anime 是正确的（工笔不该出动画脸）。
 * 真正的矛盾是：**你在 render 里要的东西，被 neg.medium 禁掉了**。
 * 所以逐条比对：render 里出现的风格词，不能在负面词里出现。
 */
export const STYLE_TERMS = [
  'photograph', 'photographic', 'photorealistic', 'realistic', 'real photo',
  'illustration', 'anime', 'cel-shading', 'cel shaded', '3d render', 'cgi',
  'oil painting', 'watercolor', 'watercolour', 'ink wash', 'gongbi', 'digital painting', 'cartoon',
];
const hasTerm = (text, term) => new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(String(text ?? ''));
export const CONFLICTS = [];   // 保留导出名，判据改用 styleConflictTerms()

/** render 要的东西被负面词禁掉 → 返回冲突词列表。 */
export function styleConflictTerms(profile) {
  const render = String(profile?.render ?? '');
  const neg = String(profile?.neg?.medium ?? '');
  return STYLE_TERMS.filter((t) => hasTerm(render, t) && hasTerm(neg, t));
}

/** 软冲突：措辞与介质不一致，出图会飘，但不至于自相矛盾。 */
export const WARNINGS = [
  { medium: 'photo', re: /\billustration\b|\bink[- ]wash\b|\bwatercolou?r\b|\banime\b/i, why: 'medium=photo，但 render/world 在描述插画/水墨/水彩' },
  { medium: 'drawn', re: /\bphotographic\b|\bphotograph\b|\breal photo\b/i, why: 'medium=drawn，但 render/world 在描述照片质感' },
];

/** 结构 + 冲突检查。返回 { errors, warnings }。 */
export function checkStyle(doc) {
  const p = doc?.profile;
  const errors = [];
  const warnings = [];
  if (!p || typeof p !== 'object') return { errors: ['缺少 profile'], warnings };
  if (!MEDIA[p.medium]) errors.push(`profile.medium 必须是 ${Object.keys(MEDIA).join(' / ')}，实际是 ${JSON.stringify(p.medium)}`);
  for (const k of ['render', 'world', 'palette', 'light']) {
    if (!String(p[k] ?? '').trim()) errors.push(`profile.${k} 不能为空`);
  }
  if (!String(p?.neg?.defect ?? '').trim()) errors.push('profile.neg.defect 不能为空（与画风无关的画面缺陷词）');
  if (p?.rules?.sceneUsesMediumNeg && !String(p?.neg?.medium ?? '').trim()) {
    errors.push('profile.neg.medium 为空但 rules.sceneUsesMediumNeg=true');
  }
  if (!String(p?.label?.zh ?? '').trim()) warnings.push('profile.label.zh 为空，画布上会显示 id');
  for (const t of styleConflictTerms(p)) errors.push(`冲突：render 要「${t}」，但负面词把它禁了`);
  const prose = `${p.render ?? ''} ${p.world ?? ''}`;
  for (const w of WARNINGS) {
    if (p.medium === w.medium && w.re.test(prose)) warnings.push(`注意：${w.why}`);
  }
  // render 里混进“墙/地面/建筑”这类世界描述，人像会被糊上环境
  if (/\b(wall|walls|floor|ceiling|roof|pavilion|terrace|path|street|room)\b/i.test(String(p.render ?? ''))) {
    warnings.push('注意：render 里出现了建筑/地面词——角色头像会被糊上环境；这类内容应写到 world');
  }
  return { errors, warnings };
}

/** 生成 plan（一个节点：⓪ 项目画风）。 */
export function buildPlan(doc, datasetPath = 'style.json', groupOrder = null) {
  const p = doc.profile;
  const fields = [
    { key: 'label', label: '画风名', type: 'text', path: 'label.zh', editable: false },
    { key: 'medium', label: '介质', type: 'derived', editable: false },
    { key: 'render', label: '渲染质感（角色 + 场景）', type: 'markdown', path: 'render', editable: true, rows: 4 },
    { key: 'world', label: '世界与年代（场景用）', type: 'markdown', path: 'world', editable: true, rows: 4 },
    { key: 'palette', label: '色板', type: 'markdown', path: 'palette', editable: true, rows: 3 },
    { key: 'light', label: '光照', type: 'markdown', path: 'light', editable: true, rows: 3 },
    { key: 'negDefect', label: '负面词 · 画面缺陷（角色 + 场景都用）', type: 'markdown', path: 'neg.defect', editable: true, rows: 3 },
    { key: 'negMedium', label: '负面词 · 介质（锁介质时给场景用）', type: 'markdown', path: 'neg.medium', editable: true, rows: 4 },
    { key: 'sceneUsesMediumNeg', label: '场景是否沿用介质负面词', type: 'toggle', path: 'rules.sceneUsesMediumNeg', editable: true },
    { key: 'version', label: '版本', type: 'number', path: 'version', editable: false },
    { key: 'notes', label: '使用说明', type: 'markdown', path: 'notes', editable: false, rows: 3 },
  ];
  const values = {
    label: p?.label?.zh ?? p.id,
    medium: MEDIA[p.medium] ?? p.medium,
    render: p.render,
    world: p.world,
    palette: p.palette,
    light: p.light,
    negDefect: p?.neg?.defect ?? '',
    negMedium: p?.neg?.medium ?? '',
    sceneUsesMediumNeg: p?.rules?.sceneUsesMediumNeg !== false,
    version: p.version ?? 1,
    notes: p.notes ?? '',
  };
  return {
    schemaVersion: 1,
    skill: 'novel-style',
    dataset: { name: 'style', path: datasetPath },
    groupOrder: groupOrder ?? ['⓪ 项目画风'],
    nodes: [{
      key: 'style:project',
      kind: 'entity',
      title: '项目画风',
      group: '⓪ 项目画风',
      source: { path: 'profile' },
      fields,
      values,
      derived: { medium: MEDIA[p.medium] ?? p.medium },
      meta: { profileId: p.id, styleJson: datasetPath, medium: p.medium },
    }],
  };
}

/** 画风给角色端的投影：只用 render + palette + light，绝不拼 world。 */
export function lookFromStyle(doc) {
  const p = doc?.profile ?? doc;
  const neg = [p?.neg?.defect, p?.neg?.medium].filter((x) => String(x ?? '').trim()).join(', ');
  return {
    id: `style:${p.id}`,
    label: { zh: `项目画风 · ${p?.label?.zh ?? p.id}`, en: `Project style · ${p?.label?.en ?? p.id}` },
    medium: p.medium,
    style: [p.render, p.palette].map((x) => { const t = String(x ?? '').trim(); return t ? t[0].toUpperCase() + t.slice(1) : ''; }).filter(Boolean).join('. '),
    clean: 'Plain pure white background (#FFFFFF) throughout, lit to pure white with even margins. ' +
      `${String(p.light ?? '').trim()} ` +
      (p.medium === 'drawn'
        ? 'Exactly one character, empty hands, no props, no text, no watermark.'
        : 'Exactly one person, empty hands, no props, no text, no watermark.'),
    neg,
  };
}

/** 画风给场景端的投影：world + render + palette；负面词按 rules 决定是否带介质词。 */
export function scenePrefixOf(doc) {
  const p = doc?.profile ?? doc;
  const parts = [p.world, p.render, p.palette].map((x) => String(x ?? '').trim()).filter(Boolean);
  return { prefix: parts.join(' '), negDefect: String(p?.neg?.defect ?? '').trim(), negMedium: p?.rules?.sceneUsesMediumNeg === false ? '' : String(p?.neg?.medium ?? '').trim() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const stylePath = flag(args, '--style', 'style.json');
  const outPath = flag(args, '--out', 'canvas-plan-style.json');
  const datasetPath = (() => {
    const d = flag(args, '--dataset', null);
    if (d) return d;
    const rel = relative(process.cwd(), resolve(stylePath)).split('\\').join('/');
    return rel.startsWith('..') ? stylePath : rel;
  })();
  const doc = JSON.parse(readFileSync(resolve(stylePath), 'utf8'));
  const { errors, warnings } = checkStyle(doc);
  for (const w of warnings) console.log(`⚠ ${w}`);
  if (errors.length) {
    for (const e of errors) console.log(`✗ ${e}`);
    process.exit(1);
  }
  if (args.includes('--check')) {
    console.log(`✓ style.json 通过检查（${doc.profile.id} · medium=${doc.profile.medium} · v${doc.profile.version}）`);
    process.exit(0);
  }
  const plan = buildPlan(doc, datasetPath);
  writeFileSync(resolve(outPath), JSON.stringify(plan, null, 2) + '\n', 'utf8');
  console.log(`✓ 1 个节点「项目画风」（${doc.profile.id} · medium=${doc.profile.medium}）→ ${outPath}`);
  console.log(`  dataset：style → ${datasetPath}`);
}
