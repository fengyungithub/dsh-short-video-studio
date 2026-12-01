#!/usr/bin/env node
// novel-style 自测：不调模型、不花额度。改完脚本先跑这个。
import { PRESETS, styleFromExisting, styleFromPreset } from './style-new.mjs';
import { buildPlan, checkStyle, lookFromStyle, scenePrefixOf } from './style-plan.mjs';

let pass = 0; const fails = [];
const ok = (cond, label) => { if (cond) pass++; else fails.push(label); };

const clone = (x) => JSON.parse(JSON.stringify(x));
const base = () => styleFromPreset('qing-garden-photo');

// --- 1. 预置 ---
ok(Object.keys(PRESETS).length >= 3, '预置 ≥3 个');
for (const [id, p] of Object.entries(PRESETS)) {
  ok(!!p.render && !!p.world && !!p.palette && !!p.light, `${id}: render/world/palette/light 齐全`);
  ok(!!p?.neg?.defect && !!p?.neg?.medium, `${id}: 两段负面词齐全`);
  ok(p.medium === 'photo' || p.medium === 'drawn' || p.medium === '3d', `${id}: medium 合法`);
  const doc = styleFromPreset(id);
  const { errors } = checkStyle(doc);
  ok(errors.length === 0, `${id}: 预置自身通过 checkStyle（${errors.join('；')}）`);
  ok(doc.profile.version === 1 && doc.profile.id === id, `${id}: 新建默认 v1`);
}

// --- 2. checkStyle 结构门 ---
{ const d = base(); delete d.profile.render; ok(checkStyle(d).errors.some((e) => e.includes('render')), '缺 render → 报错'); }
{ const d = base(); d.profile.medium = 'oil'; ok(checkStyle(d).errors.some((e) => e.includes('medium')), 'medium 非法 → 报错'); }
{ const d = base(); d.profile.neg.defect = ''; ok(checkStyle(d).errors.some((e) => e.includes('neg.defect')), '缺 neg.defect → 报错'); }
{ const d = base(); d.profile.neg.medium = ''; ok(checkStyle(d).errors.some((e) => e.includes('sceneUsesMediumNeg')), 'sceneUsesMediumNeg=true 但 medium 负面词空 → 报错'); }
{ const d = base(); d.profile.rules.sceneUsesMediumNeg = false; d.profile.neg.medium = ''; ok(checkStyle(d).errors.length === 0, '关掉场景介质负面词后可以留空'); }

// --- 3. 「render 要的」被负面词禁掉 = 冲突（不是介质一刀切）---
{ const d = base(); d.profile.render = 'anime illustration with clean line art'; d.profile.neg.medium = 'anime, illustration'; ok(checkStyle(d).errors.some((e) => e.includes('冲突')), 'render 要 anime 却禁 anime → 冲突'); }
{ const d = base(); d.profile.render = 'a photograph, not a render'; d.profile.neg.medium = 'photograph'; ok(checkStyle(d).errors.some((e) => e.includes('冲突')), 'render 要照片却禁照片 → 冲突'); }
{ const d = base(); d.profile.medium = '3d'; d.profile.render = 'a 3d render with soft global illumination'; d.profile.neg.medium = '3d render, CGI'; ok(checkStyle(d).errors.some((e) => e.includes('冲突')), 'render 要 3D 却禁 3D → 冲突'); }
// 反面：工笔禁 anime 是合法的（工笔不是动画），不该误报
{ const d = styleFromPreset('classical-gongbi'); ok(checkStyle(d).errors.length === 0, '工笔禁 anime 不误报（判据是 render 要的东西）'); }

// --- 4. 软警告 ---
{ const d = base(); d.profile.render = 'ink wash painting on paper'; ok(checkStyle(d).warnings.some((w) => w.includes('水墨') || w.includes('插画')), 'photo + 水墨措辞 → 警告'); }
{ const d = base(); d.profile.render = 'a grey brick wall and a stone path'; ok(checkStyle(d).warnings.some((w) => w.includes('建筑')), 'render 混进建筑词 → 警告（该写 world）'); }

// --- 5. 角色端投影：绝不拼 world ---
{
  const doc = base();
  const look = lookFromStyle(doc);
  ok(look.id.startsWith('style:'), 'look id 带 style: 前缀');
  ok(look.style.toLowerCase().includes(doc.profile.render.slice(0, 20).toLowerCase()), 'look.style 含 render');
  ok(!look.style.toLowerCase().includes(doc.profile.world.slice(0, 20).toLowerCase()), 'look.style 不含 world（否则人像长墙）');
  ok(look.style.toLowerCase().includes(doc.profile.palette.slice(0, 10).toLowerCase()), 'look.style 含 palette');
  ok(look.neg.includes('watermark') && look.neg.includes('illustration'), 'look.neg = defect + medium');
  ok(look.clean.includes('#FFFFFF') && look.clean.includes('one person'), 'photo：白底 + one person');
  ok(look.medium === 'photo', 'look.medium 跟随 profile.medium');
}
{
  const doc = styleFromPreset('classical-gongbi');
  const look = lookFromStyle(doc);
  ok(look.medium === 'drawn' && look.clean.includes('one character'), 'drawn：one character（不写 person）');
}

// --- 6. 场景端投影 ---
{
  const doc = base();
  const s = scenePrefixOf(doc);
  ok(s.prefix.includes(doc.profile.world.slice(0, 20)) && s.prefix.includes(doc.profile.render.slice(0, 20)), '场景前缀 = world + render + palette');
  ok(s.negMedium.includes('illustration'), 'sceneUsesMediumNeg=true 时带介质负面词');
  doc.profile.rules.sceneUsesMediumNeg = false;
  ok(scenePrefixOf(doc).negMedium === '', 'sceneUsesMediumNeg=false 时不带介质负面词');
  ok(scenePrefixOf(doc).negDefect.includes('watermark'), '缺陷负面词始终带');
}

// --- 7. plan 结构 ---
{
  const doc = base();
  const plan = buildPlan(doc, 'red-chamber/style.json');
  ok(plan.nodes.length === 1, 'plan 只有一个节点');
  const n = plan.nodes[0];
  ok(n.key === 'style:project' && n.kind === 'entity', 'key/kind 正确');
  ok(n.group === '⓪ 项目画风', '分组是 ⓪ 项目画风');
  ok(n.source.path === 'profile', 'source.path = profile');
  ok(plan.dataset.name === 'style' && plan.dataset.path.endsWith('style.json'), 'dataset 指向 style.json');
  const keys = n.fields.map((f) => f.key);
  for (const k of ['render', 'world', 'palette', 'light', 'negDefect', 'negMedium', 'sceneUsesMediumNeg']) ok(keys.includes(k), `字段含 ${k}`);
  ok(n.values.render === doc.profile.render && n.values.world === doc.profile.world, 'values 与 profile 一致');
  ok(n.fields.filter((f) => f.editable).every((f) => String(f.path || '').trim()), '可编辑字段都有 path');
}

// --- 8. 复用 ---
{
  const doc = base();
  doc.profile.version = 3;
  const copy = styleFromExisting(doc);
  ok(copy.profile.version === 4, '复用后 version+1');
  ok(copy.profile.id.endsWith('-copy4'), '复用后 id 带后缀');
  ok(copy.profile.render === doc.profile.render, '复用保留 render');
  ok(checkStyle(copy).errors.length === 0, '复用产物通过 checkStyle');
  // 老 schema（v2 的 art 字段）也能迁：art → render
  const legacy = { profile: { id: 'old', label: { zh: '旧' }, medium: 'photo', art: 'old art text', palette: 'p', light: 'l', neg: { defect: 'text', medium: '' }, rules: { sceneUsesMediumNeg: false }, version: 2 } };
  const migrated = styleFromExisting(legacy);
  ok(migrated.profile.render === 'old art text', 'v2 的 art 迁到 render');
}

console.log(`\n${fails.length ? '✗' : '✓'} novel-style selftest：${pass} 项通过${fails.length ? `，${fails.length} 项失败` : ''}`);
for (const f of fails) console.log(`  ✗ ${f}`);
process.exit(fails.length ? 1 : 0);
