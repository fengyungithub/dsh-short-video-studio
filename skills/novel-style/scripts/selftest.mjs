#!/usr/bin/env node
// novel-style 自测（schema v4）：不调模型、不花额度。改完脚本先跑这个。
import { PRESETS, SCHEMA_VERSION, styleFromExisting, styleFromPreset } from './style-new.mjs';
import { buildPlan, checkStyle, lookFromStyle, propPrefixOf, scenePrefixOf } from './style-plan.mjs';
import { migrateStyle } from './style-migrate.mjs';
import { samplePrompts } from './style-sample.mjs';

let pass = 0; const fails = [];
const ok = (cond, label) => { if (cond) pass++; else fails.push(label); };
const base = () => styleFromPreset('guofeng-cg3d');

// --- 1. 预置 ---
ok(Object.keys(PRESETS).length >= 4, '预置 ≥4 个');
for (const [id, p] of Object.entries(PRESETS)) {
  ok(!!p.render && !!p?.person?.skin && !!p?.place?.world && !!p.palette, `${id}: render/person.skin/place.world/palette 齐全`);
  ok(!!p?.neg?.defect && !!p?.neg?.scene, `${id}: neg.defect 与 neg.scene 齐全`);
  ok(['photo', 'drawn', '3d'].includes(p.medium), `${id}: medium 合法`);
  const doc = styleFromPreset(id);
  const { errors } = checkStyle(doc);
  ok(errors.length === 0, `${id}: 预置通过 checkStyle（${errors.join('；')}）`);
  ok(doc.schemaVersion === SCHEMA_VERSION && doc.profile.id === id, `${id}: 新建 schema v4 / v1`);
}

// --- 2. 结构门 ---
{ const d = base(); d.schemaVersion = 3; ok(checkStyle(d).errors.some((e) => e.includes('schemaVersion')), 'schemaVersion 非 4 → 报错'); }
{ const d = base(); delete d.profile.render; ok(checkStyle(d).errors.some((e) => e.includes('render')), '缺 render → 报错'); }
{ const d = base(); delete d.profile.person; ok(checkStyle(d).errors.some((e) => e.includes('person.skin')), '缺 person.skin → 报错'); }
{ const d = base(); delete d.profile.place; ok(checkStyle(d).errors.some((e) => e.includes('place.world')), '缺 place.world → 报错'); }
{ const d = base(); d.profile.medium = 'oil'; ok(checkStyle(d).errors.some((e) => e.includes('medium')), 'medium 非法 → 报错'); }
{ const d = base(); d.profile.neg.defect = ''; ok(checkStyle(d).errors.some((e) => e.includes('neg.defect')), '缺 neg.defect → 报错'); }
{ const d = base(); d.profile.neg.medium = ''; ok(checkStyle(d).errors.some((e) => e.includes('sceneUsesMediumNeg')), '开关开但 neg.medium 空 → 报错'); }
{ const d = base(); d.profile.rules.sceneUsesMediumNeg = false; d.profile.neg.medium = ''; ok(checkStyle(d).errors.length === 0, '关掉场景介质负面词后 medium 可留空'); }
{ const d = base(); d.profile.neg.scene = ''; ok(checkStyle(d).warnings.some((w) => w.includes('neg.scene')), 'neg.scene 为空 → 警告'); }

// --- 3. 冲突：render 要的不能被 neg.medium 禁掉 ---
{ const d = base(); d.profile.render = 'anime illustration with clean line art'; d.profile.neg.medium = 'anime, illustration'; ok(checkStyle(d).errors.some((e) => e.includes('冲突')), 'render 要 anime 却禁 anime → 冲突'); }
{ const d = base(); d.profile.render = 'a photograph, not a render'; d.profile.neg.medium = 'photograph'; ok(checkStyle(d).errors.some((e) => e.includes('冲突')), 'render 要照片却禁照片 → 冲突'); }
{ const d = styleFromPreset('classical-gongbi'); ok(checkStyle(d).errors.length === 0, '工笔禁 anime 不误报（判据是 render 要的东西）'); }

// --- 4. 分层 lint ---
{ const d = base(); d.profile.render += ' visible pores across the nose'; ok(checkStyle(d).warnings.some((w) => w.includes('人物词')), 'render 混进人物词 → 警告（该挪 person.skin）'); }
{ const d = base(); d.profile.render += ' a grey brick wall and a stone path'; ok(checkStyle(d).warnings.some((w) => w.includes('建筑')), 'render 混进建筑词 → 警告（该挪 place.world）'); }

// --- 5. 角色端投影 ---
{
  const doc = base();
  const look = lookFromStyle(doc);
  ok(look.id.startsWith('style:'), 'look id 带 style: 前缀');
  ok(look.style.includes(doc.profile.render.slice(0, 20)), 'look.style 含 render');
  ok(look.style.includes(doc.profile.person.skin.slice(0, 20)), 'look.style 含 person.skin');
  ok(!look.style.includes(doc.profile.place.world.slice(0, 20)), 'look.style 不含 place.world（否则人像长墙）');
  ok(look.style.toLowerCase().includes(doc.profile.palette.slice(0, 10).toLowerCase()), 'look.style 含 palette');
  ok(look.neg.includes('watermark') && look.neg.includes('photograph'), 'look.neg = defect + medium');
  ok(!look.neg.includes('silhouettes of people'), 'look.neg 不含 neg.scene（人物图里必须有人）');
  ok(look.clean.includes('#FFFFFF') && /studio/.test(look.clean), 'clean：白底 + 棚拍光');
  ok(look.clean.includes('one person') && !look.clean.includes('god-ray'), 'photo：one person，且不借场景光');
}
{ const doc = styleFromPreset('classical-gongbi'); ok(lookFromStyle(doc).clean.includes('one character'), 'drawn：one character'); }

// --- 6. 场景 / 道具端投影 ---
{
  const doc = base();
  const s = scenePrefixOf(doc);
  ok(s.prefix.includes(doc.profile.place.world.slice(0, 20)), '场景前缀含 place.world');
  ok(!s.prefix.includes(doc.profile.person.skin.slice(0, 20)), '场景前缀不含 person.skin（否则场景长出人）');
  ok(s.prefix.includes(doc.profile.render.slice(0, 20)), '场景前缀含 render');
  ok(!!s.negScene && s.negScene.includes('people'), '场景负面词含 neg.scene（禁人）');
  ok(s.guard.startsWith('Empty scene'), '场景带空景守卫');
  ok(s.negMedium.length > 0, 'sceneUsesMediumNeg=true 时带介质负面词');
  doc.profile.rules.sceneUsesMediumNeg = false;
  ok(scenePrefixOf(doc).negMedium === '', 'sceneUsesMediumNeg=false 时不带介质负面词');
}
{
  const doc = base();
  const p = propPrefixOf(doc);
  ok(p.includes(doc.profile.render.slice(0, 20)) && !p.includes(doc.profile.place.world.slice(0, 20)), '道具前缀 = render + palette，不含 place.world');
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
  for (const k of ['render', 'personSkin', 'placeWorld', 'palette', 'negDefect', 'negMedium', 'negScene', 'sceneUsesMediumNeg']) ok(keys.includes(k), `字段含 ${k}`);
  ok(n.fields.find((f) => f.key === 'personSkin').path === 'person.skin', 'personSkin 的 path = person.skin');
  ok(n.derived.medium === '三维渲染', 'derived.medium 显示中文介质名');
  ok(n.fields.filter((f) => f.editable).every((f) => String(f.path || '').trim()), '可编辑字段都有 path');
}

// --- 8. 复用与迁移 ---
{
  const doc = base(); doc.profile.version = 3;
  const copy = styleFromExisting(doc);
  ok(copy.profile.version === 4 && copy.profile.id.endsWith('-copy4'), '复用后 version+1 / id 带后缀');
  ok(copy.profile.person.skin === doc.profile.person.skin, '复用保留 person.skin');
  ok(checkStyle(copy).errors.length === 0, '复用产物通过 checkStyle');
}
{
  const v3 = { schemaVersion: 3, profile: { id: 'old', label: { zh: '旧' }, medium: 'photo', render: 'r', renderChar: 'old skin', world: 'old world', palette: 'p', light: 'old light', neg: { defect: 'text', medium: 'anime' }, rules: { sceneUsesMediumNeg: true }, version: 2 } };
  const { doc, notes } = migrateStyle(v3);
  ok(doc.schemaVersion === 4, 'v3 → v4');
  ok(doc.profile.person.skin === 'old skin', 'renderChar → person.skin');
  ok(doc.profile.place.world === 'old world', 'world → place.world');
  ok(!('light' in doc.profile), 'light 被删除');
  ok(doc.profile.neg.scene.includes('people'), 'neg.scene 补默认（禁人）');
  ok(notes.some((n) => n.includes('light')), '迁移说明里提到 light 删除');
  ok(checkStyle(doc).errors.length === 0, '迁移产物通过 checkStyle');
}
{
  const v2 = { profile: { id: 'old2', medium: 'photo', art: 'old art', palette: 'p', light: 'l', neg: { defect: 'text', medium: '' }, rules: { sceneUsesMediumNeg: false }, version: 1 } };
  const { doc } = migrateStyle(v2);
  ok(doc.profile.render === 'old art', 'v2 的 art 迁到 render');
  ok(checkStyle(doc).errors.some((e) => e.includes('person.skin')), 'v2 缺人物皮肤 → 迁移后仍拦（提示补一句）');
}

// --- 9. 样片 ---
{
  const doc = base();
  const s = samplePrompts(doc);
  ok(!!s.scene && !!s.character, '样片有两段提示词');
  ok(s.scene.includes('Empty scene'), '场景样片带空景守卫');
  ok(!s.scene.includes(doc.profile.person.skin.slice(0, 20)), '场景样片不含 person.skin');
  ok(s.character.includes(doc.profile.person.skin.slice(0, 20)), '角色样片含 person.skin');
  ok(s.character.includes('#FFFFFF'), '角色样片是白底');
}

console.log(`\n${fails.length ? '✗' : '✓'} novel-style selftest：${pass} 项通过${fails.length ? `，${fails.length} 项失败` : ''}`);
for (const f of fails) console.log(`  ✗ ${f}`);
process.exit(fails.length ? 1 : 0);
