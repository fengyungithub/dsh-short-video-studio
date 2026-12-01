#!/usr/bin/env node
// style-plan —— 校验 style.json 并投影成画布「项目画风」节点（canvas-plan-style.json）。
//
// v4 字段按「主体」而不是按「消费者」分组：
//   render            介质与材质（三端共用）
//   person.skin       人物专用：皮肤 / 脸 / 头发质感
//   place.world       场景专用：地点与建筑
//   palette           色板（三端共用）
//   neg.defect        画面缺陷（三端）
//   neg.medium        介质禁项（角色恒用；场景按 rules.sceneUsesMediumNeg）
//   neg.scene         场景/道具专用禁令（people / figure / hands）
//
// 光不放在 style 里：场景的光由 novel-art 的 lighting 状态决定（换时段=换提示词），
// 角色的光是固定的白底棚拍光（character-refs 自带）。v3 的全局 light 只有角色在借，
// 借来的却是「god rays through lattice」这种空间光，已删除。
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

export const SCHEMA_VERSION = 4;
export const MEDIA = { photo: '照片写实', drawn: '画出来的', '3d': '三维渲染' };
export const SCENE_GUARD = 'Empty scene, no people, no figures, no animals.';

/** 风格词：用来查「render 里要的东西被负面词禁掉」。 */
export const STYLE_TERMS = [
  'photograph', 'photographic', 'photorealistic', 'realistic', 'real photo',
  'illustration', 'anime', 'cel-shading', 'cel shaded', '3d render', 'cgi',
  'oil painting', 'watercolor', 'watercolour', 'ink wash', 'gongbi', 'digital painting', 'cartoon',
];
const hasTerm = (text, term) => new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(String(text ?? ''));
export const styleConflictTerms = (profile) => {
  const render = String(profile?.render ?? '');
  const neg = String(profile?.neg?.medium ?? '');
  return STYLE_TERMS.filter((t) => hasTerm(render, t) && hasTerm(neg, t));
};

/** 人物词：出现在 render 里说明放错层了（那次场景图混进人就是这个原因）。 */
const PERSON_WORDS = /\b(skin|pores?|complexion|eyebrow|eyelid|face|faces|facial|lips?|hair strands?)\b/i;

/** 结构 + 冲突 + 分层检查。 */
export function checkStyle(doc) {
  const p = doc?.profile;
  const errors = [];
  const warnings = [];
  if (!p || typeof p !== 'object') return { errors: ['缺少 profile'], warnings };
  if (doc?.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion 必须是 ${SCHEMA_VERSION}（老文件跑 scripts/style-migrate.mjs）`);
  if (!MEDIA[p.medium]) errors.push(`profile.medium 必须是 ${Object.keys(MEDIA).join(' / ')}，实际是 ${JSON.stringify(p.medium)}`);
  for (const k of ['render', 'palette']) if (!String(p[k] ?? '').trim()) errors.push(`profile.${k} 不能为空`);
  if (!String(p?.person?.skin ?? '').trim()) errors.push('profile.person.skin 不能为空（人物端靠它拿皮肤质感）');
  if (!String(p?.place?.world ?? '').trim()) errors.push('profile.place.world 不能为空（场景端靠它拿地点与建筑）');
  if (!String(p?.neg?.defect ?? '').trim()) errors.push('profile.neg.defect 不能为空');
  if (p?.rules?.sceneUsesMediumNeg && !String(p?.neg?.medium ?? '').trim()) errors.push('profile.neg.medium 为空但 rules.sceneUsesMediumNeg=true');
  if (!String(p?.neg?.scene ?? '').trim()) warnings.push('profile.neg.scene 为空：场景/道具不会禁人，出图容易混进人（style-join 仍会追加一句空景守卫）');
  if (!String(p?.label?.zh ?? '').trim()) warnings.push('profile.label.zh 为空，画布上会显示 id');
  for (const t of styleConflictTerms(p)) errors.push(`冲突：render 要「${t}」，但负面词把它禁了`);
  // 分层 lint：人物词放进了共用 render
  if (PERSON_WORDS.test(String(p.render ?? ''))) {
    warnings.push('render 里出现了皮肤/脸/发这类人物词——它们该放 person.skin，否则场景图会长出人');
  }
  if (/\b(wall|walls|floor|ceiling|roof|pavilion|terrace|path|street|room)\b/i.test(String(p.render ?? ''))) {
    warnings.push('render 里出现了建筑/地面词——它们该放 place.world，否则角色头像会被糊上环境');
  }
  return { errors, warnings };
}

/** 人物端投影：render + person.skin + palette；光用固定的白底棚拍光，不借场景光。 */
export function lookFromStyle(doc) {
  const p = doc?.profile ?? doc;
  const cap = (x) => { const t = String(x ?? '').trim().replace(/[.。]+$/, ''); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
  const neg = [p?.neg?.defect, p?.neg?.medium].map((x) => String(x ?? '').trim()).filter(Boolean).join(', ');
  return {
    id: `style:${p.id}`,
    label: { zh: `项目画风 · ${p?.label?.zh ?? p.id}`, en: `Project style · ${p?.label?.en ?? p.id}` },
    medium: p.medium === 'drawn' ? 'drawn' : 'photo',
    style: [p.render, p?.person?.skin, p.palette].map(cap).filter(Boolean).join('. '),
    clean: 'Plain pure white background (#FFFFFF) throughout, lit to pure white with even margins. ' +
      'Soft even studio key from the front-left with a gentle fill, natural falloff, subtle ambient occlusion under the chin and where the collar meets the neck. ' +
      (p.medium === 'drawn'
        ? 'Exactly one character, empty hands, no props, no text, no watermark.'
        : 'Exactly one person, empty hands, no props, no text, no watermark.'),
    neg,
  };
}

/** 场景端投影：place.world + render + palette；负面词按规则，另带一句空景守卫。 */
const trimPunct = (x) => String(x ?? '').trim().replace(/[.。;；,，]+$/, '');
export function scenePrefixOf(doc) {
  const p = doc?.profile ?? doc;
  const parts = [p?.place?.world, p.render, p.palette].map(trimPunct).filter(Boolean);
  return {
    prefix: parts.join('. '),
    negDefect: String(p?.neg?.defect ?? '').trim(),
    negMedium: p?.rules?.sceneUsesMediumNeg === false ? '' : String(p?.neg?.medium ?? '').trim(),
    negScene: String(p?.neg?.scene ?? '').trim(),
    guard: SCENE_GUARD,
  };
}

/** 道具端投影：只拼 render + palette（白底特写不拼 world）。 */
export function propPrefixOf(doc) {
  const p = doc?.profile ?? doc;
  return [p.render, p.palette].map(trimPunct).filter(Boolean).join('. ');
}

/** 生成 plan（一个节点：⓪ 项目画风）。 */
export function buildPlan(doc, datasetPath = 'style.json', groupOrder = null) {
  const p = doc.profile;
  const fields = [
    { key: 'label', label: '画风名', type: 'text', path: 'label.zh', editable: false },
    { key: 'medium', label: '介质', type: 'derived', editable: false },
    { key: 'render', label: '渲染与材质（三端共用）', type: 'markdown', path: 'render', editable: true, rows: 4 },
    { key: 'personSkin', label: '人物质感（皮肤/脸/发，场景不用）', type: 'markdown', path: 'person.skin', editable: true, rows: 3 },
    { key: 'placeWorld', label: '世界与年代（场景用）', type: 'markdown', path: 'place.world', editable: true, rows: 4 },
    { key: 'palette', label: '色板（三端共用）', type: 'markdown', path: 'palette', editable: true, rows: 3 },
    { key: 'negDefect', label: '负面词 · 画面缺陷（三端都用）', type: 'markdown', path: 'neg.defect', editable: true, rows: 3 },
    { key: 'negMedium', label: '负面词 · 介质（角色恒用；场景看开关）', type: 'markdown', path: 'neg.medium', editable: true, rows: 3 },
    { key: 'negScene', label: '负面词 · 场景/道具专用（禁人/禁手）', type: 'markdown', path: 'neg.scene', editable: true, rows: 2 },
    { key: 'sceneUsesMediumNeg', label: '场景是否沿用介质负面词', type: 'toggle', path: 'rules.sceneUsesMediumNeg', editable: true },
    { key: 'version', label: '版本', type: 'number', path: 'version', editable: false },
    { key: 'notes', label: '使用说明', type: 'markdown', path: 'notes', editable: false, rows: 3 },
  ];
  const values = {
    label: p?.label?.zh ?? p.id,
    render: p.render,
    personSkin: p?.person?.skin ?? '',
    placeWorld: p?.place?.world ?? '',
    palette: p.palette,
    negDefect: p?.neg?.defect ?? '',
    negMedium: p?.neg?.medium ?? '',
    negScene: p?.neg?.scene ?? '',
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
      meta: { profileId: p.id, styleJson: datasetPath, medium: p.medium, schemaVersion: doc.schemaVersion ?? null },
    }],
  };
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
    console.log(`✓ style.json 通过检查（${doc.profile.id} · medium=${doc.profile.medium} · v${doc.profile.version} · schema v${doc.schemaVersion}）`);
    process.exit(0);
  }
  const plan = buildPlan(doc, datasetPath);
  writeFileSync(resolve(outPath), JSON.stringify(plan, null, 2) + '\n', 'utf8');
  console.log(`✓ 1 个节点「项目画风」（${doc.profile.id} · medium=${doc.profile.medium}）→ ${outPath}`);
  console.log(`  dataset：style → ${datasetPath}`);
}
