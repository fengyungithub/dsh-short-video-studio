#!/usr/bin/env node
// plan.mjs — cast.json → canvas-plan.json（schemaVersion 1）
//
// 为什么有这个文件（见 docs/canvas-first-projection-design.md §5.1）：
//   画布投影的模板/派生逻辑是**片型知识**，必须留在 skill 里；插件只消费
//   已经具体化好的 plan（校验 / 注册数据集 / 幂等 upsert）。所以节点由这个
//   确定性脚本产出，**AI 只负责调一次 canvas_apply + 核对节点数**，不手写节点。
//
// 契约（与 skills/novel-characters/canvas.json 的声明一一对应）：
//   - 每个角色一个 record 节点，key 用数组下标 `cast:characters[i]`；
//   - 字段只声明**该角色数据里真实存在**的路径（取不到路径 canvas_apply 会直接失败）；
//   - 角色图不是这里产的（那是 character-refs / 生成工具的活），所以本 plan **不产媒体节点**；
//   - 报告一个 page 节点（找不到 HTML 时保留 globs，由 canvas_apply 自己解析）；
//     P2 起 page 同时带 report 数据（blocks），HTML 只是导出物。
//
// 零依赖（Node 18+，只用标准库）。文件名 slug 复用同目录 novel-characters.mjs。

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport, slug } from './novel-characters.mjs';

/* ------------------------------------------------------------------ */
/* 常量（与 skills/novel-characters/canvas.json 的声明一一对应）        */
/* ------------------------------------------------------------------ */

export const PLAN_SCHEMA_VERSION = 1;
export const SKILL_NAME = 'novel-characters';

export const GROUP_CARD = '② 角色设定';
export const GROUP_PAGE = '② 角色设定报告';
// R3：同一审阅批次的设定卡、图集、报告同组；报告不再单独开分组，标题仍叫「角色设定报告」。
export const GROUP_ORDER = [GROUP_CARD];

/** 报告节点的查找 globs（相对输出目录 / 其 reports/ 子目录）。 */
export const PAGE_GLOBS = ['*cast*-report.html', 'reports/cast.html'];
export const PAGE_HEIGHT = 1100;

/** 字段类型白名单：与插件（lib/canvas-api.js 的 FIELD_TYPES）保持一致。 */
export const FIELD_TYPES = ['text', 'markdown', 'number', 'select', 'toggle', 'lines', 'list', 'media', 'mediaList', 'refMedia', 'derived', 'json'];

/**
 * 角色设定字段 schema。顺序即渲染顺序：
 *   五个可编辑字段（人审时改的就是这些：一句话 / 画像 / 气质 / 音色提示词 / 形象提示词）
 *   → 只读的性格关键词 → 只读的分档。
 *
 * `path` 是相对于 source.path（= `characters[i]`）的 JSON 路径；`derived` 字段没有 path，
 * 它的值来自 plan 的 `derived` 对象（键与字段 key 相同，插件按这个键取值）。
 *
 * **每个字段都只在数据里真取得到时才声明**：canvas_apply 对取不到路径的字段直接失败
 * （`字段路径取不到：缺键 persona.temperament`），所以 `fieldsFor()` 会按角色过滤，
 * 而不是无脑发全 7 个字段。cast.json 由 assemble 产，正常都有；手改/半成品会缺。
 *
 * 人物画像（`persona.appearance`）与形象提示词（`image.prompt`）是**两样东西**：
 * 前者是给人读的设计意图（跟随 `--lang`），后者是给图像模型吃的英文版面指令。
 * 两张都搬进画布，人审时一眼能看出「意图」和「下发的提示词」对不对得上。
 */
export function characterFields() {
  return [
    { key: 'oneLiner', label: '一句话', type: 'text', path: 'oneLiner', editable: true, rows: 2 },
    { key: 'persona.appearance', label: '人物画像（外形）', type: 'markdown', path: 'persona.appearance', editable: true, rows: 6 },
    { key: 'persona.temperament', label: '性情气质', type: 'markdown', path: 'persona.temperament', editable: true, rows: 4 },
    { key: 'voice.prompt', label: '音色提示词（英文）', type: 'markdown', path: 'voice.prompt', editable: true, rows: 4 },
    { key: 'image.prompt', label: '单张形象提示词（英文）', type: 'markdown', path: 'image.prompt', editable: true, rows: 8 },
    { key: 'image.sheet', label: '设定图提示词（英文，16:9）', type: 'markdown', path: 'image.sheet', editable: true, rows: 8 },
    { key: 'sheet', label: '设定图', type: 'refMedia', editable: false, path: null },
    {
      key: 'persona.personality',
      label: '性格关键词（只读）',
      type: 'list',
      path: 'persona.personality',
      editable: false,
      item: { title: '{{index}}', body: '{{value}}' },
    },
    { key: 'importance', label: '分档（只读）', type: 'derived', editable: false, derive: 'importance' },
  ];
}

export const EDITABLE_FIELDS = ['oneLiner', 'persona.appearance', 'persona.temperament', 'voice.prompt', 'image.prompt', 'image.sheet'];
/** 每张卡都必须有的只读字段（分档）；列表按数据有无出现。 */
export const REQUIRED_FIELD_KEYS = ['importance'];

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

/** 路径统一成正斜杠（plan 里所有路径都必须是正斜杠，跨平台可移植）。 */
export function toPosix(p) {
  return String(p ?? '').split(sep).join('/').replace(/\\/g, '/');
}

/** 相对 cwd 的路径（正斜杠）：plan 里的 dataset.path / page.file 都按它写。 */
export function relToCwd(p, cwd = process.cwd()) {
  const raw = String(p ?? '').trim();
  if (!raw) return '';
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw);
  const rel = relative(cwd, abs);
  // 落在 cwd 外就原样保留（绝对路径交给 canvas_apply 的越界校验去报错）
  if (!rel || rel.startsWith('..')) return toPosix(raw);
  return toPosix(rel) || '.';
}

const str = (v) => (v == null ? '' : String(v));

/** 该 JSON 对象里有没有这条点号路径（`persona.appearance`）。 */
export function hasPath(obj, path) {
  let cur = obj;
  for (const seg of str(path).split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return false;
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return false;
    cur = cur[seg];
  }
  return true;
}

/** 按点号路径取值；取不到返回 undefined。 */
export function readPath(obj, path) {
  let cur = obj;
  for (const seg of str(path).split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[seg];
  }
  return cur;
}

/** 该角色实际有的字段：path 取得到才声明，否则 canvas_apply 会失败。 */
function fieldsFor(character) {
  const c = character && typeof character === 'object' ? character : {};
  return characterFields().filter((f) => {
    if (f.type === 'derived') return hasPath(c, 'importance');
    if (f.type === 'media' || f.type === 'mediaList' || f.type === 'refMedia') return true;
    if (!hasPath(c, f.path)) return false;
    if (f.type === 'list') return Array.isArray(readPath(c, f.path));
    return true;
  });
}

/**
 * 详情页布局（声明式 `template.sections`，由插件按原语渲染；见 studio/app.js 的
 * `renderDvSections`）。顺序即阅读顺序：
 *
 *   split ─ 左：设定图（refMedia 跟随产物节点）｜右：给人读的四个字段
 *   chips ─ 气质标签（只读性格关键词，数组）
 *   fields ─ 机器指令（英文提示词，折叠 + 等宽：这是下发给图像模型的，不是给人读的）
 *   fields ─ 分档（只读派生）
 *
 * **只引用该角色实际声明了的字段**：`fieldsFor()` 已按数据裁剪（半成品 cast.json 缺
 * 哪一栏就不声明哪一栏），模板再引用不存在的 key 虽然插件会静默跳过，但「模板里挂了
 * 一个永远不出现的字段」是坏味道——所以这里按 fields 过滤，保证 sections 里出现的每个
 * key 都在 fields 里（`validatePlan` 会逐项核对）。
 *
 * `chips` 的 `source` 写成 `values.<字段 key>`：插件按 key 从节点 values 取值，而
 * `persona.personality` 是**点号扁平 key**（values 里就是这个整串 key，不是嵌套对象），
 * 所以渲染器的 source 解析要先精确命中整串 key 再按点号下钻，否则会取空。
 */
export function templateSections(fields, castExtra) {
  const have = new Set((Array.isArray(fields) ? fields : []).map((f) => String(f.key)));
  const pick = (keys) => keys.filter((k) => have.has(k));
  const left = [];
  if (have.has('sheet')) left.push({ type: 'media', field: 'sheet', size: 'lg', caption: '设定图（引用参考图集，不生成）' });
  if (have.has('persona.personality')) left.push({ type: 'chips', source: 'values.persona.personality' });
  const sections = [
    {
      type: 'split',
      left,
      right: [{ type: 'fields', fields: pick(['oneLiner', 'persona.appearance', 'persona.temperament', 'voice.prompt']) }],
    },
  ];
  const machine = pick(['image.prompt', 'image.sheet']);
  if (machine.length) {
    sections.push({ type: 'fields', fields: machine, collapsed: true, mono: true, title: '机器指令（不是给人读的）' });
  }
  const rank = pick(['importance']);
  if (rank.length) sections.push({ type: 'fields', fields: rank });
  const extraSections = [];
  if (castExtra && (castExtra.identity || castExtra.motivation || castExtra.arc)) {
    extraSections.push({
      type: 'kv', title: '身份', source: 'data.castExtra',
      rows: [{ key: 'identity', label: '身份' }, { key: 'gender', label: '性别' }, { key: 'ageRange', label: '年龄' }, { key: 'motivation', label: '动机' }, { key: 'arc', label: '弧光' }],
    });
  }
  if (Array.isArray(castExtra?.relationships) && castExtra.relationships.length) {
    extraSections.push({ type: 'table', title: '人物关系', source: 'data.castExtra.relationships', columns: [{ key: 'name', label: '角色' }, { key: 'relation', label: '关系' }] });
  }
  if (Array.isArray(castExtra?.evidence) && castExtra.evidence.length) {
    extraSections.push({ type: 'chips', title: '原文证据', source: 'data.castExtra.evidence' });
  }
  if (extraSections.length) {
    sections.push({ type: 'details', title: '人设原文（cast.json 里、画布卡没投影的字段）', sections: extraSections });
  }
  return sections;
}

/**
 * `template.sections` 引用到的字段 key：fields / media / gallery 直接点 key，
 * table / chips 的 `values.<key>` 源折算成 key（其余原语不引用字段）。
 * 供 validatePlan 核对「模板里没有不存在的字段」。
 */
export function sectionFieldKeys(sections, out = []) {
  for (const s of Array.isArray(sections) ? sections : []) {
    if (!s || typeof s !== 'object') continue;
    if (s.type === 'split') {
      sectionFieldKeys(s.left, out);
      sectionFieldKeys(s.right, out);
    } else if (s.type === 'details') {
      sectionFieldKeys(s.sections, out);
    } else if (s.type === 'fields') {
      for (const k of s.fields || []) out.push(String(k));
    } else if (s.type === 'media' || s.type === 'gallery') {
      if (s.field) out.push(String(s.field));
    } else if (s.type === 'table' || s.type === 'chips') {
      const src = String(s.source || '');
      if (src.startsWith('values.')) out.push(src.slice('values.'.length));
    }
  }
  return out;
}

/** 角色显示名：空名兜底 `角色 <序号>`，至少卡片标题不会变成「 角色设定」。 */
function displayNameOf(c, index) {
  const name = str(c?.name).trim();
  return name || `角色 ${index + 1}`;
}

/* ------------------------------------------------------------------ */
/* plan 构造                                                           */
/* ------------------------------------------------------------------ */

/**
 * 把 cast.json 展开成 canvas-plan（纯函数，无 IO）。
 *
 * @param {object} cast cast.json 解析后的对象
 * @param {{ datasetPath: string, htmlPath?: string, datasetName?: string }} opts
 *   datasetPath 必填（相对 cwd 或绝对，输出时统一成相对 cwd 的正斜杠路径）
 *   htmlPath 可选：给了就写 page.file，否则保留 page.globs
 * @returns {object} canvas-plan.json 的内容（schemaVersion 1）
 */
export function buildPlan(cast, opts = {}) {
  const { datasetPath, htmlPath, datasetName = 'cast' } = opts;
  if (!cast || typeof cast !== 'object' || Array.isArray(cast)) {
    throw new Error('cast 必须是 JSON 对象');
  }
  if (!Array.isArray(cast.characters)) throw new Error('cast 缺 characters 数组');
  const dsPath = relToCwd(datasetPath);
  if (!dsPath) throw new Error('缺 dataset.path（cast.json 的路径）');

  const nodes = [];
  /** characters[i] 的设定图（相对 cwd）——报告里的「有设定图」要和卡上的图对得上。 */
  const sheetImages = new Map();
  for (const [i, c] of cast.characters.entries()) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) {
      throw new Error(`characters[${i}] 不是对象（角色设定缺失，先修 cast.json 再投影）`);
    }
    const name = displayNameOf(c, i);
    let fields = fieldsFor(c);
    const values = {};
    for (const f of fields) if (f.editable) values[f.key] = str(readPath(c, f.path));
    // 设定图内嵌：同目录 images/<slug>-sheet.png 存在就把路径写进 media 字段（提示词与图同卡）
    const sheetAbs = resolve(dirname(resolve(dsPath)), 'images', slug(name) + '-sheet.png');
    if (existsSync(sheetAbs)) {
      const sheetKey = `cast:sheet:${i}`;
      // 设定图是独立产物：卡片只存引用（`key:` 由 canvas_apply 在节点创建后解析成真实 id）。
      nodes.push({
        key: sheetKey,
        kind: 'image',
        title: `${name} 设定图`,
        group: GROUP_CARD,
        path: relToCwd(sheetAbs),
        meta: { character: name, role: 'character-sheet' },
      });
      values.sheet = `key:${sheetKey}`;
      sheetImages.set(i, relToCwd(sheetAbs));
    }
    const derived = {};
    if (fields.some((f) => f.key === 'importance')) derived.importance = str(c.importance);
    const persona = c.persona && typeof c.persona === 'object' ? c.persona : {};
    const castExtra = {
      identity: str(persona.identity), gender: str(persona.gender), ageRange: str(persona.ageRange),
      motivation: str(persona.motivation), arc: str(persona.arc),
      relationships: Array.isArray(persona.relationships) ? persona.relationships.map((r) => ({ name: str(r.name || r.character), relation: str(r.relation) })) : [],
      evidence: Array.isArray(persona.evidence) ? persona.evidence.map(str) : [],
    };
    const charId = str(c?.id).trim();
    nodes.push({
      key: `cast:characters[${i}]`,
      // 稳定业务 ID：角色重排/插入时按角色认领，不把设定卡与图挪给别人。
      entityId: `character:${charId || slug(name)}`,
      kind: 'entity',
      layout: 'default',
      // 详情页视图类型：角色设定卡（插件详情页按它选布局与标签，不再靠 source.dataset 猜）。
      view: { kind: 'character' },
      template: { version: 1, sections: templateSections(fields, castExtra) },
      // A 方案：角色卡不出图；设定图/参考图统一由 character-refs 产参考图集后引用。
      card: { type: 'mediaCover', field: 'sheet' },
      title: `${name} 角色设定`,
      group: GROUP_CARD,
      source: { path: `characters[${i}]`, ...(charId ? { expectedId: charId, expectedIdField: 'id' } : {}) },
      fields,
      values,
      derived,
      ...(castExtra.identity || castExtra.motivation || castExtra.arc || castExtra.relationships.length || castExtra.evidence.length ? { data: { castExtra } } : {}),
      meta: {
        character: name,
        ...(charId ? { castId: charId } : {}),
        slug: slug(name),
        aliases: Array.isArray(c.aliases) ? c.aliases.map(str) : [],
        importance: str(c.importance),
      },
    });
  }

  // 报告节点永远在：找不到 HTML 也不能静默省略（省略 = 用户看不到报告）。
  //
  // `optional` 的语义是「**这一版 plan 允许报告还没生成**」，不是「可以没有报告节点」：
  //   · Step 6（还没 render）：只给 globs + optional —— 报告不存在时 canvas_apply 记一条
  //     warning 并跳过该节点，**角色设定照常投影**（否则整次 apply 会被一份还没生成的报告搞失败）；
  //   · Step 8（render 完）：给 --html 写 page.file，**不设 optional** —— 文件缺失就是硬错误。
  // P2：报告节点带数据（report.blocks）；HTML 只是导出物。
  const report = buildReport(
    cast.characters.map((c, i) => (sheetImages.has(i) ? { ...c, sheetImage: sheetImages.get(i) } : c)),
    cast.source,
    cast.summary,
    cast.lang,
    cast.ui,
  );
  const page = {
    ...(htmlPath
      ? { file: relToCwd(htmlPath) }
      : { globs: [...PAGE_GLOBS], optional: true }),
    report,
    height: PAGE_HEIGHT,
  };
  nodes.push({
    key: 'cast:page',
    kind: 'page',
    title: GROUP_PAGE,
    group: GROUP_CARD,
    page,
    inputs: [{ role: 'source', ref: `dataset:${datasetName}` }],
    meta: { readonly: true },
  });

  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    skill: SKILL_NAME,
    dataset: { name: datasetName, path: dsPath },
    groupOrder: [...GROUP_ORDER],
    nodes,
  };
}

/* ------------------------------------------------------------------ */
/* 校验（确定性，不依赖插件）                                           */
/* ------------------------------------------------------------------ */

/**
 * 校验 plan 自身的一致性。返回错误数组（空 = 合法）。
 * 只查「plan 说自己是什么」与「节点内部是否自洽」，不读数据集内容。
 */
export function validatePlan(plan) {
  const errors = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return ['plan 必须是对象'];
  if (plan.schemaVersion !== PLAN_SCHEMA_VERSION) errors.push(`schemaVersion 必须是 ${PLAN_SCHEMA_VERSION}`);
  if (!str(plan.skill).trim()) errors.push('缺 skill');
  if (!plan.dataset || !str(plan.dataset.name).trim() || !str(plan.dataset.path).trim()) {
    errors.push('缺 dataset.name / dataset.path');
  }
  if (!Array.isArray(plan.nodes) || !plan.nodes.length) return errors.concat('nodes 必须是非空数组');

  const seen = new Set();
  let forms = 0;
  let pages = 0;
  for (const [i, n] of plan.nodes.entries()) {
    const at = `nodes[${i}]`;
    if (!n || typeof n !== 'object') { errors.push(`${at} 必须是对象`); continue; }
    const key = str(n.key).trim();
    if (!key) errors.push(`${at} 缺 key`);
    else if (seen.has(key)) errors.push(`${at} key 重复：${key}`);
    else seen.add(key);
    if (!str(n.title).trim()) errors.push(`${at} 缺 title`);
    if (!str(n.group).trim()) errors.push(`${at} 缺 group`);

    if (n.kind === 'entity') {
      forms += 1;
      if (!str(n.source?.path).trim()) errors.push(`${at}（${key}）缺 source.path`);
      if (!Array.isArray(n.fields)) { errors.push(`${at}（${key}）缺 fields`); continue; }
      const fkeys = new Set();
      const editableKeys = new Set();
      const derivedKeys = new Set();
      for (const [j, f] of n.fields.entries()) {
        const fat = `${at}.fields[${j}]`;
        if (!f || typeof f !== 'object') { errors.push(`${fat} 必须是对象`); continue; }
        const fk = str(f.key).trim();
        if (!fk) errors.push(`${fat} 缺 key`);
        else if (fkeys.has(fk)) errors.push(`${fat} key 重复：${fk}`);
        else fkeys.add(fk);
        if (!FIELD_TYPES.includes(str(f.type))) errors.push(`${fat}（${fk}）字段类型不支持：${f.type}`);
        if (!['derived', 'media', 'mediaList', 'refMedia'].includes(String(f.type)) && !str(f.path).trim()) errors.push(`${fat}（${fk}）缺 path`);
        if (f.type === 'derived') {
          if (!str(f.derive).trim()) errors.push(`${fat}（${fk}）缺 derive`);
          derivedKeys.add(fk);
        }
        if (f.editable === true) {
          if (!EDITABLE_FIELDS.includes(fk)) errors.push(`${fat}（${fk}）不是可编辑字段（可编辑只允许 ${EDITABLE_FIELDS.join(' / ')}）`);
          else editableKeys.add(fk);
        }
      }
      // 详情页视图类型必须是角色设定卡（template 是角色卡的排版，挂在别的视图上会错位）。
      if (n.view?.kind !== 'character') {
        errors.push(`${at}（${key}）view.kind 必须是 character（当前 ${n.view?.kind ?? '缺'}）`);
      }
      // 模板只能引用已声明的字段：插件找不到字段会静默跳过，卡上少一栏没人发现。
      for (const want of sectionFieldKeys(n.template?.sections)) {
        if (!fkeys.has(want)) errors.push(`${at}（${key}）template.sections 引用了未声明的字段：${want}`);
      }
      for (const want of REQUIRED_FIELD_KEYS) {
        if (!fkeys.has(want)) errors.push(`${at}（${key}）fields 缺 ${want}`);
      }
      for (const dk of derivedKeys) {
        if (!n.derived || typeof n.derived !== 'object' || !Object.prototype.hasOwnProperty.call(n.derived, dk)) {
          errors.push(`${at}（${key}）derived 缺 ${dk}（derived 字段按同名键取值，缺了会渲染成空）`);
        }
      }
      if (!n.values || typeof n.values !== 'object' || Array.isArray(n.values)) {
        errors.push(`${at}（${key}）缺 values 对象`);
      } else {
        const mediaKeys = new Set((n.fields || []).filter((f) => f.type === 'media' || f.type === 'mediaList' || f.type === 'refMedia').map((f) => f.key));
        const allowed = new Set([...editableKeys, ...mediaKeys]);
        const unexpected = Object.keys(n.values).filter((k) => !allowed.has(k));
        const missing = [...editableKeys].filter((k) => !(k in n.values));
        if (unexpected.length) errors.push(`${at}（${key}）values 有未声明字段：${unexpected.join('、')}`);
        if (missing.length) errors.push(`${at}（${key}）values 缺可编辑字段：${missing.join('、')}`);
        for (const [vk, vv] of Object.entries(n.values)) {
          const f = (n.fields || []).find((x) => x.key === vk);
          if (f && (f.type === 'mediaList' || f.type === 'list')) {
            if (!Array.isArray(vv)) errors.push(`${at}（${key}）values.${vk} 必须是数组`);
          } else if (typeof vv !== 'string') errors.push(`${at}（${key}）values.${vk} 必须是字符串`);
        }
      }
      if (!str(n.meta?.character).trim()) errors.push(`${at}（${key}）meta.character 缺失`);
    } else if (n.kind === 'image') {
      if (!str(n.path).trim()) errors.push(`${at}（${key}）image 节点缺 path`);
    } else if (n.kind === 'page') {
      pages += 1;
      const hasFile = !!str(n.page?.file).trim();
      const hasGlobs = Array.isArray(n.page?.globs) && n.page.globs.some((g) => str(g).trim());
      const hasReport = Array.isArray(n.page?.report?.blocks) && n.page.report.blocks.length > 0;
      if (!hasFile && !hasGlobs && !hasReport) {
        errors.push(`${at}（${key}）page 需要 page.file / page.globs / page.report`);
      }
    } else {
      errors.push(`${at}（${key}）kind 不支持：${n.kind}（本 plan 只产 entity / image / page）`);
    }
  }
  if (!forms) errors.push('没有任何 record 节点（角色设定）');
  if (pages !== 1) errors.push(`page 节点必须恰好 1 个（当前 ${pages}）`);
  return errors;
}

/**
 * 用 cast 数据反查 plan（结构对了不等于数据对得上）：
 *   · 每个字段的 path 必须能在该角色里取到（否则 canvas_apply 直接失败）；
 *   · 数据里真实存在的可编辑字段必须都声明（否则人改了没处回写）；
 *   · values / derived.importance / 标题 / meta 与数据逐值一致；
 *   · 角色设定数 === 角色数（一个角色一张卡，不多不少）。
 */
export function validatePlanAgainst(cast, plan) {
  const errors = [];
  const characters = Array.isArray(cast?.characters) ? cast.characters : [];
  const SRC_RE = /^characters\[(\d+)\]$/;
  for (const n of plan?.nodes || []) {
    if (n.kind !== 'entity') continue;
    const m = SRC_RE.exec(str(n.source?.path));
    if (!m) { errors.push(`${n.key} source.path 不是 characters[i] 形式：${n.source?.path}`); continue; }
    const c = characters[Number(m[1])];
    if (!c || typeof c !== 'object') { errors.push(`${n.key} 在 cast 里取不到该角色`); continue; }
    const fields = Array.isArray(n.fields) ? n.fields : [];
    for (const f of fields) {
      if (f.type === 'derived') continue;
      if (f.type === 'media' || f.type === 'mediaList' || f.type === 'refMedia') continue;
      if (!hasPath(c, f.path)) {
        errors.push(`${n.key} 字段 ${f.key} 的 path「${f.path}」在数据里取不到（canvas_apply 会失败）`);
      }
    }
    for (const k of EDITABLE_FIELDS) {
      if (!hasPath(c, k)) continue;
      if (!fields.some((f) => f.key === k)) errors.push(`${n.key} 漏声明字段 ${k}（数据里有，fields 里没有）`);
    }
    const wantTitle = `${displayNameOf(c, Number(m[1]))} 角色设定`;
    if (str(n.title) !== wantTitle) errors.push(`${n.key} 标题「${n.title}」与角色名对不上（应为「${wantTitle}」）`);
    if (str(n.meta?.character) !== displayNameOf(c, Number(m[1]))) errors.push(`${n.key} meta.character 与角色名不一致`);
    for (const f of fields) {
      if (f.editable !== true) continue;
      if (f.type === 'media' || f.type === 'mediaList' || f.type === 'refMedia') continue;
      if (n.values?.[f.key] !== str(readPath(c, f.path))) errors.push(`${n.key} values.${f.key} 与数据不一致`);
    }
    const impField = fields.find((f) => f.key === 'importance');
    if (impField && hasPath(c, 'importance') && str(n.derived?.importance) !== str(c.importance)) {
      errors.push(`${n.key} derived.importance=${n.derived?.importance} 与数据 ${str(c.importance)} 不一致`);
    }
  }
  const forms = (plan?.nodes || []).filter((n) => n.kind === 'entity').length;
  if (forms !== characters.length) errors.push(`角色设定数 ${forms} 与 cast 角色数 ${characters.length} 不一致`);
  return errors;
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

const USAGE = `用法：
  node plan.mjs <cast.json> --out <canvas-plan.json> [--dataset <相对路径>] [--html <报告HTML>]

  <cast.json>         本 skill 的 cast.json（Step 6 的 assemble 产物）
  --out               canvas-plan.json 的落盘路径（必需）
  --dataset           plan.dataset.path（缺省 = cast.json 相对 cwd 的路径）
  --html              报告 HTML 的相对路径；给了就写 page.file（文件缺失＝硬错误）。
                      不给则 page.globs + optional（*cast*-report.html /
                      reports/cast.html）——Step 6 报告还没生成，apply 会跳过该节点

  报告页同时带 report 数据（buildReport 产出的 blocks），HTML 只是导出物。
`;

function parseArgs(argv) {
  const args = { file: '', out: '', dataset: '', html: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { args.help = true; continue; }
    if (a === '--out' || a === '--dataset' || a === '--html') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} 缺值`);
      args[a.slice(2)] = v;
      i += 1;
      continue;
    }
    if (a.startsWith('--')) throw new Error(`未知参数：${a}`);
    if (args.file) throw new Error(`多余的参数：${a}`);
    args.file = a;
  }
  return args;
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) { process.stdout.write(USAGE); return; }
  if (!args.file) throw new Error(`缺 <cast.json>\n\n${USAGE}`);
  if (!args.out) throw new Error(`缺 --out\n\n${USAGE}`);

  const castPath = resolve(args.file);
  if (!existsSync(castPath)) throw new Error(`cast 不存在：${args.file}`);
  let cast;
  try {
    cast = JSON.parse(readFileSync(castPath, 'utf8'));
  } catch (error) {
    throw new Error(`cast 解析失败：${args.file} — ${error?.message || error}`);
  }

  const plan = buildPlan(cast, {
    datasetPath: args.dataset || args.file,
    htmlPath: args.html || undefined,
  });

  const errors = validatePlan(plan);
  const dataErrors = validatePlanAgainst(cast, plan);
  if (errors.length) throw new Error(`plan 不合法：\n  - ${errors.join('\n  - ')}`);
  if (dataErrors.length) throw new Error(`plan 与 cast 数据对不上：\n  - ${dataErrors.join('\n  - ')}`);

  const outAbs = resolve(args.out);
  mkdirSync(dirname(outAbs), { recursive: true });
  writeFileSync(outAbs, JSON.stringify(plan, null, 2) + '\n', 'utf8');

  const forms = plan.nodes.filter((n) => n.kind === 'entity');
  const page = plan.nodes.find((n) => n.kind === 'page');
  const lines = [
    `✓ ${plan.nodes.length} 个节点（${forms.length} 张角色设定 + 1 个角色设定报告页）→ ${args.out}`,
    `  dataset：${plan.dataset.name} → ${plan.dataset.path}`,
    `  角色设定标题：${forms[0]?.title || '—'}${forms.length > 1 ? ` … ${forms[forms.length - 1].title}` : ''}`,
    page.page.file
      ? `  报告页：${page.page.file}`
      : `  报告页：globs ${page.page.globs.join(' / ')}（optional——Step 8 render 后用 --html 重跑补上）`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
}

// 软链安装时 argv[1] 是链接路径，两边都取 realpath 才能比得上
function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.stdout.on('error', (e) => {
    if (e.code === 'EPIPE') process.exit(0);
    throw e;
  });
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
