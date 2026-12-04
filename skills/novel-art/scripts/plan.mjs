#!/usr/bin/env node
// plan.mjs — art.json → canvas-plan.json（schemaVersion 1）
//
// 为什么有这个文件（见 docs/canvas-first-projection-design.md §5.1）：
//   画布投影的模板/派生逻辑是**片型知识**，必须留在 skill 里；插件只消费
//   已经具体化好的 plan（校验 / 注册数据集 / 幂等 upsert）。所以节点由这个
//   确定性脚本产出，**AI 只负责调一次 canvas_apply + 核对节点数**，不手写节点。
//
// 契约：
//   - 每个场景一个 record 节点（设计意图 + 一致性锚点 + 光照变体 + 空景提示词）；
//   - 每个道具一个 record 节点（戏剧功能 + 尺度 + 锚点 + 状态变体 + 白底提示词）；
//   - 锚点 / 光照 / 状态是卡里的**只读列表字段**，不拆节点；
//   - 字段只声明该条数据里**真实存在**的路径（`image.prompt` 这类点号路径按原样写）；
//   - 报告一个 page 节点（找不到 HTML 时保留 globs + optional，由 canvas_apply 自己解析）。
//
// 零依赖（Node 18+，只用标准库）。

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport } from './novel-art.mjs';

/* ------------------------------------------------------------------ */
/* 常量（与 skills/novel-art/canvas.json 的声明一一对应）               */
/* ------------------------------------------------------------------ */

export const PLAN_SCHEMA_VERSION = 1;
export const SKILL_NAME = 'novel-art';

// R3：同一审阅批次的场景/道具/报告同组；报告不再单独开分组。
export const GROUP_SCENES = '③ 美术';
export const GROUP_PROPS = '③ 美术';
export const GROUP_PAGE = '③ 美术';
export const GROUP_ORDER = [GROUP_SCENES];

/** 报告节点的查找 globs（相对输出目录 / 其 reports/ 子目录）。 */
export const PAGE_GLOBS = ['*art*-report.html', 'reports/art.html'];
export const PAGE_HEIGHT = 1000;
export const PAGE_TITLE = '③ 美术报告';
export const PAGE_KEY = 'art:page';

/** record 字段允许的类型（与插件 canvas-api 的 FIELD_TYPES 对齐，只列本 skill 用到的）。 */
export const FIELD_TYPES = ['text', 'markdown', 'number', 'select', 'toggle', 'lines', 'list', 'media', 'mediaList', 'refMedia', 'derived', 'json'];

const has = (obj, key) => !!obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
const str = (v) => (v == null ? '' : String(v));

/** 读 JSON 里的点号路径（`image.prompt` 这类）；取不到返回 {ok:false}。 */
export function getPath(root, path) {
  const segs = String(path ?? '').split('.').filter((s) => s !== '');
  let cur = root;
  for (const seg of segs) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return { ok: false, reason: `在「${seg}」处断开` };
    }
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return { ok: false, reason: `缺键：${seg}` };
    cur = cur[seg];
  }
  return { ok: true, value: cur };
}

/* ------------------------------------------------------------------ */
/* 字段 schema                                                         */
/* ------------------------------------------------------------------ */

/**
 * 场景卡字段。顺序即渲染顺序：可编辑的三项 → 只读的两组清单。
 * `prompt` / `negativePrompt` 的 path 落在 `image.*` 上——字段 key 保持短名，
 * 回写坐标由 path 决定（画布按 path 写回 art.json）。
 */
export function sceneFields() {
  return [
    { key: 'summary', label: '设计意图', type: 'markdown', path: 'summary', editable: true, rows: 6 },
    { key: 'prompt', label: '空景提示词', type: 'markdown', path: 'image.prompt', editable: true, rows: 8 },
    { key: 'negativePrompt', label: '反向词', type: 'text', path: 'image.negativePrompt', editable: true, rows: 3 },
    {
      key: 'anchors',
      label: '一致性锚点（只读）',
      type: 'list',
      path: 'anchors',
      editable: false,
      item: { title: '{{name}}', body: '{{desc}}' },
    },
    {
      key: 'lighting',
      label: '光照时段变体（只读）',
      type: 'list',
      path: 'lighting',
      editable: false,
      item: { title: '{{state}}', body: '{{prompt}}' },
    },
    // 空间真相源（docs/plans/space-consistency-plan.md S1）：只读展示，人改了会被重投影覆盖
    { key: 'space', label: '空间规格（只读：主视角 yaw / 尺度 / 可站物）', type: 'json', path: 'space', editable: false, rows: 10 },
    { key: 'image', label: '场景图', type: 'refMedia', editable: false },
  ];
}

/** 道具卡字段：多了「尺度」，状态变体换成语义对应的 `states` 清单。 */
export function propFields() {
  return [
    { key: 'summary', label: '戏剧功能', type: 'markdown', path: 'summary', editable: true, rows: 6 },
    { key: 'scale', label: '尺度', type: 'text', path: 'scale', editable: true, rows: 1 },
    { key: 'prompt', label: '白底无手提示词', type: 'markdown', path: 'image.prompt', editable: true, rows: 8 },
    { key: 'negativePrompt', label: '反向词', type: 'text', path: 'image.negativePrompt', editable: true, rows: 3 },
    {
      key: 'anchors',
      label: '一致性锚点（只读）',
      type: 'list',
      path: 'anchors',
      editable: false,
      item: { title: '{{name}}', body: '{{desc}}' },
    },
    {
      key: 'states',
      label: '状态变体（只读）',
      type: 'list',
      path: 'states',
      editable: false,
      item: { title: '{{state}}', body: '{{prompt}}' },
    },
    { key: 'image', label: '道具图', type: 'refMedia', editable: false },
  ];
}

/**
 * 该条数据实际有的字段（path 在数据里取得到才声明，否则 canvas_apply 会失败）。
 * 可编辑字段按数据过滤（`scale` / `image.*` 缺失就不出这一栏），清单字段只在
 * 数据里是数组时才声明。
 */
function fieldsFor(schema, src) {
  return schema.filter((f) => {
    const got = getPath(src, f.path);
    if (!got.ok) return false;
    if (f.type === 'media' || f.type === 'mediaList') return true;
    if (f.type === 'list') return Array.isArray(got.value);
    return true;
  });
}

export const SCENE_EDITABLE_KEYS = ['summary', 'prompt', 'negativePrompt'];
export const PROP_EDITABLE_KEYS = ['summary', 'scale', 'prompt', 'negativePrompt'];

/* ------------------------------------------------------------------ */
/* 详情页版式（view.kind + template.sections）                          */
/* ------------------------------------------------------------------ */

/**
 * 详情页：卡片点开后按 `template.sections` 排版（渲染在 studio/app.js 的
 * renderDvSections）。版式是**片型知识**，所以留在这层；插件只认原语、不改语义。
 *
 * 只声明该条数据**真实有**的字段（fieldsFor 已经过滤过），缺字段的 section 直接不出现——
 * 不写「占位字段」，否则详情页会出现一排读取不到路径的空栏。
 */
export const VIEW_KIND_SCENE = 'scene';
export const VIEW_KIND_PROP = 'prop';

/** 插件认识的 section 原语（与 studio/app.js renderDvSections 一一对应）。 */
export const SECTION_TYPES = ['fields', 'media', 'split', 'table', 'chips', 'kv', 'banner', 'gallery'];

/**
 * 空间的 kv 行：art.json 的 `space` 是
 * `{ camera: { yaw, heightM }, scaleRef: { item, widthM }, items: [...] }`
 * （见 docs/plans/space-consistency-plan.md），所以按**真实路径**读，
 * 不套抽象字段名（套了只会渲染成一排 `—`）。
 */
export const SPACE_ROWS = [
  { label: '主视角 yaw', path: 'camera.yaw' },
  { label: '机位高度 (m)', path: 'camera.heightM' },
  { label: '尺度参照', path: 'scaleRef.item' },
  { label: '参照宽 (m)', path: 'scaleRef.widthM' },
];

/** 往 sections 里塞一个 fields 段：只保留节点上真实声明的 key，空了就不出这一段。 */
function pushFieldSection(sections, keys, declared, extra = {}) {
  const list = keys.filter((k) => declared.has(k));
  if (list.length) sections.push({ type: 'fields', fields: list, ...extra });
}

/**
 * 场景卡版式：图在上 → 设计意图 → 空景/反向词并排（等宽字体，方便逐行改）
 * → 一致性锚点 / 光照变体 / 空间规格三段只读。
 */
export function sceneSections(declaredKeys) {
  const declared = new Set(declaredKeys);
  const sections = [];
  if (declared.has('image')) {
    sections.push({ type: 'media', field: 'image', size: 'lg', caption: '场景图（引用产物）' });
  }
  pushFieldSection(sections, ['summary'], declared);
  pushFieldSection(sections, ['prompt', 'negativePrompt'], declared, { columns: 2, mono: true });
  if (declared.has('anchors')) {
    // 锚点是 [{ name, desc }]，chips 默认读 label/value——指到 name，否则会把整条 JSON 印出来。
    sections.push({ type: 'chips', title: '一致性锚点', source: 'values.anchors', labelKey: 'name' });
  }
  if (declared.has('lighting')) {
    sections.push({
      type: 'table',
      title: '光照时段变体',
      source: 'values.lighting',
      columns: [{ key: 'state', label: '状态' }, { key: 'prompt', label: '提示词' }],
    });
  }
  if (declared.has('space')) {
    sections.push({ type: 'kv', title: '空间', source: 'values.space', rows: SPACE_ROWS });
    sections.push({
      type: 'table', title: '可站物', source: 'values.space.items',
      columns: [
        { key: 'name', label: '物品' },
        { key: 'alt', label: '英文' },
        { key: 'on', label: '可站' },
        { key: 'readFrom', label: '来源' },
      ],
    });
  }
  return sections;
}

/**
 * 道具卡版式：白底图 → 戏剧功能 + 尺度 → 白底/反向词并排
 * → 状态变体表 → 一致性锚点。
 *
 * 提示词两栏比场景卡更不能省：它们可编辑（人在这里改完再点生成），
 * 不放进版式等于把字段藏起来——所以即使目标版式没列，也按场景卡同款并排展示。
 */
export function propSections(declaredKeys) {
  const declared = new Set(declaredKeys);
  const sections = [];
  if (declared.has('image')) {
    sections.push({ type: 'media', field: 'image', size: 'lg', caption: '白底道具图（引用产物）' });
  }
  pushFieldSection(sections, ['summary', 'scale'], declared);
  pushFieldSection(sections, ['prompt', 'negativePrompt'], declared, { columns: 2, mono: true });
  if (declared.has('states')) {
    sections.push({
      type: 'table',
      title: '状态变体',
      source: 'values.states',
      columns: [{ key: 'state', label: '状态' }, { key: 'prompt', label: '提示词' }],
    });
  }
  if (declared.has('anchors')) {
    sections.push({ type: 'chips', title: '一致性锚点', source: 'values.anchors', labelKey: 'name' });
  }
  return sections;
}

/**
 * 给节点补详情页版式：`view.kind` 决定用哪套视图，`template.sections` 决定排版。
 * **合并而不是覆盖**：节点上已有的 view / template 键（例如 theme / version）保留，
 * 只改 kind 与 sections——那些键是别处的声明，不该被这里抹掉。
 */
export function withCardView(node, kind, sections) {
  const prevView = node?.view && typeof node.view === 'object' && !Array.isArray(node.view) ? node.view : {};
  const prevTpl = node?.template && typeof node.template === 'object' && !Array.isArray(node.template) ? node.template : {};
  return {
    ...node,
    view: { ...prevView, kind },
    template: { ...prevTpl, version: Number(prevTpl.version) || 1, sections },
  };
}

/**
 * 版式自检：view.kind 必须写；section 只许用插件认识的原语；
 * 凡是引用字段的地方（fields / media / gallery / values.* 的 source）都必须真在节点 `fields` 里——
 * 引用了不存在的 key，详情页只会静默少一栏，这种「看起来配了、其实没渲染」最难查。
 */
export function cardViewErrors(n, fieldKeys, at) {
  const errors = [];
  const fkeys = fieldKeys instanceof Set ? fieldKeys : new Set(fieldKeys);
  if (!str(n?.view?.kind).trim()) errors.push(`${at}（${n?.key}）缺 view.kind（详情页按它选视图）`);
  const sections = Array.isArray(n?.template?.sections) ? n.template.sections : [];
  if (!sections.length) errors.push(`${at}（${n?.key}）缺 template.sections（详情页版式）`);
  errors.push(...sectionErrors(sections, fkeys, `${at}（${n?.key}）template`));
  return errors;
}

/** 递归检查 sections（split 最多两层，这里按任意深度查）。 */
function sectionErrors(sections, fkeys, at) {
  const errors = [];
  for (const [i, s] of sections.entries()) {
    const sat = `${at}.sections[${i}]`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) { errors.push(`${sat} 必须是对象`); continue; }
    const type = str(s.type);
    if (!SECTION_TYPES.includes(type)) { errors.push(`${sat} 未知 section 类型：${type}`); continue; }
    if (type === 'fields') {
      const list = Array.isArray(s.fields) ? s.fields : [];
      if (!list.length) errors.push(`${sat} fields 为空`);
      for (const k of list) if (!fkeys.has(str(k))) errors.push(`${sat} 字段 ${k} 未在节点 fields 里声明`);
    } else if (type === 'media' || type === 'gallery') {
      if (!fkeys.has(str(s.field))) errors.push(`${sat} 字段 ${s.field} 未在节点 fields 里声明`);
    } else if (type === 'table' || type === 'chips' || type === 'kv') {
      const key = valuesFieldOf(s.source);
      if (key && !fkeys.has(key)) errors.push(`${sat} source ${s.source} 引用了未声明的字段 ${key}`);
      if (type === 'kv' && (!Array.isArray(s.rows) || !s.rows.length)) errors.push(`${sat} kv 需要 rows`);
    } else if (type === 'split') {
      for (const side of ['left', 'right']) {
        errors.push(...sectionErrors(Array.isArray(s[side]) ? s[side] : [], fkeys, `${sat}.${side}`));
      }
    } else if (type === 'banner') {
      if (!str(s.text).trim()) errors.push(`${sat} banner 需要 text`);
    }
  }
  return errors;
}

/** `values.anchors[0].name` → `anchors`（只看第一段；data.* / derived.* 不是字段，跳过）。 */
function valuesFieldOf(source) {
  const s = str(source);
  if (!s.startsWith('values.')) return '';
  return s.slice(7).split('.')[0].split('[')[0];
}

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

/** 卡标题：`<id> <name>`；缺 id/name 时退化成序号（validatePlanAgainst 会拦出来）。 */
function cardTitle(item, prefix, index) {
  const id = str(item?.id).trim();
  const name = str(item?.name).trim();
  return `${id || `${prefix}${index + 1}`} ${name}`.trim();
}

/* ------------------------------------------------------------------ */
/* plan 构造                                                           */
/* ------------------------------------------------------------------ */

/**
 * 把 art.json 展开成 canvas-plan（纯函数，无 IO）。
 *
 * @param {object} art art.json 解析后的对象
 * @param {{ datasetPath: string, htmlPath?: string, datasetName?: string }} opts
 *   datasetPath 必填（相对 cwd 或绝对，输出时统一成相对 cwd 的正斜杠路径）
 *   htmlPath 可选：给了就写 page.file，否则保留 page.globs
 * @returns {object} canvas-plan.json 的内容（schemaVersion 1）
 */
export function buildPlan(art, opts = {}) {
  const { datasetPath, htmlPath, datasetName = 'art' } = opts;
  if (!art || typeof art !== 'object' || Array.isArray(art)) {
    throw new Error('art 必须是 JSON 对象');
  }
  if (!Array.isArray(art.scenes)) throw new Error('art 缺 scenes 数组');
  // props 在 schema 里是可选的（「大纲没有 props 时道具表留空」）——缺失/非数组按空处理，
  // 不能因为「还没有道具」就让整次投影失败。
  const props = Array.isArray(art.props) ? art.props : [];
  const dsPath = relToCwd(datasetPath);
  if (!dsPath) throw new Error('缺 dataset.path（art.json 的路径）');

  const nodes = [];
  for (const [i, scene] of art.scenes.entries()) {
    const fields = fieldsFor(sceneFields(), scene);
    const values = {};
    for (const f of fields) if (f.editable) values[f.key] = str(getPath(scene, f.path).value);
    const sceneId = str(scene?.id).trim();
    // 详情页按片型排版：场景卡 = 图 + 设计意图 + 双向提示词 + 锚点/光照/空间（只读）。
    nodes.push(withCardView({
      key: `art:scenes[${i}]`,
      // 稳定业务 ID：数组重排后仍按场景认领，不把旧卡/旧图挪给别的场景。
      entityId: `scene:${sceneId || `S${i + 1}`}`,
      kind: 'entity',
      title: cardTitle(scene, 'S', i),
      group: GROUP_SCENES,
      inputs: [
        { role: 'look', ref: 'node:style:project#field:render' },
        { role: 'palette', ref: 'node:style:project#field:palette' },
      ],
      source: { path: `scenes[${i}]`, ...(sceneId ? { expectedId: sceneId, expectedIdField: 'id' } : {}) },
      fields,
      values,
      card: { type: 'mediaCover', field: 'image' },
      generate: { label: '生成场景图', promptField: 'prompt', negativeField: 'negativePrompt', targetField: 'image', width: 1344, height: 768, tier: 'quality' },
      meta: { assetKind: 'scene', assetId: str(scene?.id), index: i },
    }, VIEW_KIND_SCENE, sceneSections(fields.map((f) => f.key))));
  }
  for (const [i, prop] of props.entries()) {
    const fields = fieldsFor(propFields(), prop);
    const values = {};
    for (const f of fields) if (f.editable) values[f.key] = str(getPath(prop, f.path).value);
    const propId = str(prop?.id).trim();
    // 道具卡 = 白底图 + 戏剧功能/尺度 + 双向提示词 + 状态变体 + 锚点。
    nodes.push(withCardView({
      key: `art:props[${i}]`,
      entityId: `prop:${propId || `P${i + 1}`}`,
      kind: 'entity',
      title: cardTitle(prop, 'P', i),
      group: GROUP_PROPS,
      inputs: [
        { role: 'look', ref: 'node:style:project#field:render' },
        { role: 'palette', ref: 'node:style:project#field:palette' },
      ],
      source: { path: `props[${i}]`, ...(propId ? { expectedId: propId, expectedIdField: 'id' } : {}) },
      fields,
      values,
      card: { type: 'mediaCover', field: 'image' },
      generate: { label: '生成道具图', promptField: 'prompt', negativeField: 'negativePrompt', targetField: 'image', width: 1024, height: 1024, tier: 'quality' },
      meta: { assetKind: 'prop', assetId: str(prop?.id), index: i },
    }, VIEW_KIND_PROP, propSections(fields.map((f) => f.key))));
  }

  // 报告节点永远在：Step 2 还没有 HTML，所以先给 globs + optional（apply 记一条 warning 跳过，
  // 卡片照常投影）；Step 4 render 完用 --html 重跑，写 page.file 且**不设 optional**——
  // 报告已生成却投影不出来，就该是硬错误而不是一条被忽略的警告。
  // P2：报告节点带数据（report.blocks）；HTML 只是导出物。
  const report = buildReport(art);
  const page = {
    ...(htmlPath
      ? { file: relToCwd(htmlPath) }
      : { globs: [...PAGE_GLOBS], optional: true }),
    report,
    height: PAGE_HEIGHT,
  };
  nodes.push({
    key: PAGE_KEY,
    kind: 'page',
    title: PAGE_TITLE,
    group: GROUP_PAGE,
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
      if (!Array.isArray(n.fields) || !n.fields.length) { errors.push(`${at}（${key}）缺 fields`); continue; }
      const fkeys = new Set();
      const editableKeys = new Set();
      for (const [j, f] of n.fields.entries()) {
        const fat = `${at}.fields[${j}]`;
        if (!f || typeof f !== 'object') { errors.push(`${fat} 必须是对象`); continue; }
        const fk = str(f.key).trim();
        if (!fk) errors.push(`${fat} 缺 key`);
        else if (fkeys.has(fk)) errors.push(`${fat} key 重复：${fk}`);
        else fkeys.add(fk);
        if (!FIELD_TYPES.includes(String(f.type))) errors.push(`${fat}（${fk}）字段类型不支持：${f.type}`);
        if (!['derived', 'media', 'mediaList', 'refMedia'].includes(String(f.type)) && !str(f.path).trim()) errors.push(`${fat}（${fk}）缺 path`);
        if (f.type === 'list') {
          const item = f.item && typeof f.item === 'object' ? f.item : null;
          if (!item || !str(item.title).trim()) errors.push(`${fat}（${fk}）list 字段需要 item.title（可带 {{字段}}）`);
        }
        if (f.editable === true) {
          if (f.type === 'derived') errors.push(`${fat}（${fk}）派生字段不能可编辑`);
          else editorKeysOk(f.type, fk, at, fat, errors);
          if (f.type !== 'derived') editableKeys.add(String(f.key));
        }
      }
      if (!n.values || typeof n.values !== 'object' || Array.isArray(n.values)) {
        errors.push(`${at}（${key}）缺 values 对象`);
      } else {
        for (const vk of Object.keys(n.values)) {
          if (!editableKeys.has(vk)) errors.push(`${at}（${key}）values.${vk} 不是可编辑字段`);
          else if (typeof n.values[vk] !== 'string') errors.push(`${at}（${key}）values.${vk} 必须是字符串`);
        }
        for (const ek of editableKeys) {
          if (!Object.prototype.hasOwnProperty.call(n.values, ek)) errors.push(`${at}（${key}）values 缺可编辑字段 ${ek}`);
        }
      }
      if (!str(n.meta?.assetKind).trim()) errors.push(`${at}（${key}）meta.assetKind 缺失（scene / prop）`);
      // 详情页版式（view.kind / template.sections）也必须是自洽的：引用了没声明的字段
      // 只会让详情页静默少一栏，比直接报错难查得多。
      errors.push(...cardViewErrors(n, fkeys, at));
    } else if (n.kind === 'page') {
      pages += 1;
      const hasFile = !!str(n.page?.file).trim();
      const hasGlobs = Array.isArray(n.page?.globs) && n.page.globs.some((g) => str(g).trim());
      const hasReport = Array.isArray(n.page?.report?.blocks) && n.page.report.blocks.length > 0;
      if (!hasFile && !hasGlobs && !hasReport) errors.push(`${at}（${key}）page 需要 page.file / page.globs / page.report`);
      if (hasFile && n.page?.optional === true) errors.push(`${at}（${key}）给了 page.file 就不该再标 optional`);
    } else {
      errors.push(`${at}（${key}）kind 不支持：${n.kind}（本 plan 只产 entity / page）`);
    }
  }
  if (!forms) errors.push('没有任何 record 节点（场景卡 / 道具卡）');
  if (pages !== 1) errors.push(`page 节点必须恰好 1 个（当前 ${pages}）`);
  return errors;
}

/** 可编辑字段只接受文本类编辑器（list / media 之类不能回写单值）。 */
function editorKeysOk(type, key, at, fat, errors) {
  if (!['text', 'markdown', 'number', 'select', 'toggle', 'lines'].includes(String(type))) {
    errors.push(`${fat}（${key}）可编辑字段类型必须是文本类（text/markdown/number/select/toggle/lines），不能是 ${type}`);
  }
}

/**
 * 用 art 数据反查 plan（结构对了不等于数据对得上）：
 *   · 每个字段的 path 必须能在该条数据里取到（否则 canvas_apply 直接失败）；
 *   · 数据里真实存在的可编辑字段必须都声明（否则人改了没处回写）；
 *   · values 与数据逐值一致；清单字段在数据里必须是数组；
 *   · 场景卡数 === 场景数、道具卡数 === 道具数，外加 1 个报告页。
 */
export function validatePlanAgainst(art, plan) {
  const errors = [];
  const scenes = Array.isArray(art?.scenes) ? art.scenes : [];
  const props = Array.isArray(art?.props) ? art.props : [];
  const SCENE_RE = /^scenes\[(\d+)\]$/;
  const PROP_RE = /^props\[(\d+)\]$/;
  let sceneForms = 0;
  let propForms = 0;
  for (const n of plan?.nodes || []) {
    if (n.kind !== 'entity') continue;
    const srcPath = str(n.source?.path);
    const isScene = SCENE_RE.test(srcPath);
    const isProp = PROP_RE.test(srcPath);
    if (!isScene && !isProp) { errors.push(`${n.key} source.path 不是 scenes[i] / props[i] 形式：${srcPath}`); continue; }
    const [list, item] = isScene
      ? [scenes, scenes[Number(SCENE_RE.exec(srcPath)[1])]]
      : [props, props[Number(PROP_RE.exec(srcPath)[1])]];
    if (isScene) sceneForms += 1;
    else propForms += 1;
    if (!item || typeof item !== 'object') { errors.push(`${n.key} 在 art 里取不到该条数据`); continue; }
    if (list.indexOf(item) < 0) errors.push(`${n.key} 的 source 坐标与 art 数据对不上`);
    const fields = Array.isArray(n.fields) ? n.fields : [];
    const schema = isScene ? sceneFields() : propFields();
    for (const f of fields) {
      if (f.type === 'derived' || f.type === 'media' || f.type === 'mediaList') continue;
      const got = getPath(item, f.path);
      if (!got.ok) {
        errors.push(`${n.key} 字段 ${f.key} 的 path「${f.path}」在数据里取不到（canvas_apply 会失败）`);
        continue;
      }
      if (f.type === 'list' && !Array.isArray(got.value)) {
        errors.push(`${n.key} 字段 ${f.key} 声明为 list，但数据里 ${f.path} 不是数组`);
      }
      if (Array.isArray(got.value) && f.type !== 'list' && f.type !== 'mediaList') {
        errors.push(`${n.key} 字段 ${f.key} 的数据 ${f.path} 是数组，类型应声明为 list（当前 ${f.type}）`);
      }
      const schemaType = schema.find((x) => x.key === f.key)?.type;
      if (schemaType && f.type !== schemaType) {
        errors.push(`${n.key} 字段 ${f.key} 的类型应为 ${schemaType}（当前 ${f.type}）`);
      }
    }
    const editableKeys = isScene ? SCENE_EDITABLE_KEYS : PROP_EDITABLE_KEYS;
    for (const k of editableKeys) {
      const f = schema.find((x) => x.key === k);
      const inData = f && getPath(item, f.path).ok;
      const declared = fields.some((x) => x.key === k);
      if (inData && !declared) errors.push(`${n.key} 漏声明字段 ${k}（数据里有，fields 里没有）`);
      if (!inData && declared) errors.push(`${n.key} 声明了字段 ${k}，但该条数据里取不到 ${f?.path}`);
    }
    if (!str(item.id).trim()) errors.push(`${n.key} 的条数据缺 id（卡片标题无法稳定）`);
    if (n.title !== cardTitle(item, isScene ? 'S' : 'P', Number((isScene ? SCENE_RE : PROP_RE).exec(srcPath)[1]))) {
      errors.push(`${n.key} 标题应为「${cardTitle(item, isScene ? 'S' : 'P', Number((isScene ? SCENE_RE : PROP_RE).exec(srcPath)[1]))}」`);
    }
    if (n.meta?.assetKind !== (isScene ? 'scene' : 'prop')) errors.push(`${n.key} meta.assetKind 与 source 不一致`);
    if (str(n.meta?.assetId) !== str(item.id)) errors.push(`${n.key} meta.assetId 与数据 id 不一致`);
    for (const f of fields) {
      if (f.editable !== true) continue;
      const got = getPath(item, f.path);
      if (got.ok && n.values?.[f.key] !== str(got.value)) errors.push(`${n.key} values.${f.key} 与数据不一致`);
    }
  }
  if (sceneForms !== scenes.length) errors.push(`场景卡数 ${sceneForms} 与 scenes 数 ${scenes.length} 不一致`);
  if (propForms !== props.length) errors.push(`道具卡数 ${propForms} 与 props 数 ${props.length} 不一致`);
  const pages = (plan?.nodes || []).filter((n) => n.kind === 'page');
  if (pages.length !== 1) errors.push(`page 节点必须恰好 1 个（当前 ${pages.length}）`);
  else if (pages[0].key !== PAGE_KEY) errors.push(`page 节点 key 应为 ${PAGE_KEY}，实际 ${pages[0].key}`);
  return errors;
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

const USAGE = `用法：
  node plan.mjs <art.json> --out <canvas-plan.json> [--dataset <相对路径>] [--html <报告HTML>]

  <art.json>        本 skill 的 art.json（Step 2 产）
  --out             canvas-plan.json 的落盘路径（必需）
  --dataset         plan.dataset.path（缺省 = art.json 相对 cwd 的路径）
  --html            报告 HTML 的相对路径；给了就写 page.file（文件缺失＝硬错误）。
                    不给则 page.globs + optional（*art*-report.html /
                    reports/art.html）——Step 2 报告还没生成，apply 会跳过该节点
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
  if (!args.file) throw new Error(`缺 <art.json>\n\n${USAGE}`);
  if (!args.out) throw new Error(`缺 --out\n\n${USAGE}`);

  const artPath = resolve(args.file);
  if (!existsSync(artPath)) throw new Error(`art 不存在：${args.file}`);
  let art;
  try {
    art = JSON.parse(readFileSync(artPath, 'utf8'));
  } catch (error) {
    throw new Error(`art 解析失败：${args.file} — ${error?.message || error}`);
  }

  const plan = buildPlan(art, {
    datasetPath: args.dataset || args.file,
    htmlPath: args.html || undefined,
  });

  const errors = validatePlan(plan);
  const dataErrors = validatePlanAgainst(art, plan);
  if (errors.length) throw new Error(`plan 不合法：\n  - ${errors.join('\n  - ')}`);
  if (dataErrors.length) throw new Error(`plan 与 art 数据对不上：\n  - ${dataErrors.join('\n  - ')}`);

  const outAbs = resolve(args.out);
  mkdirSync(dirname(outAbs), { recursive: true });
  writeFileSync(outAbs, JSON.stringify(plan, null, 2) + '\n', 'utf8');

  const scenes = plan.nodes.filter((n) => n.kind === 'entity' && n.meta?.assetKind === 'scene');
  const props = plan.nodes.filter((n) => n.kind === 'entity' && n.meta?.assetKind === 'prop');
  const page = plan.nodes.find((n) => n.kind === 'page');
  const titles = (arr) => (arr.length ? `${arr[0].title}${arr.length > 1 ? ` … ${arr[arr.length - 1].title}` : ''}` : '—');
  const lines = [
    `✓ ${plan.nodes.length} 个节点（${scenes.length} 个场景卡 + ${props.length} 个道具卡 + 1 个报告页）→ ${args.out}`,
    `  dataset：${plan.dataset.name} → ${plan.dataset.path}`,
    `  场景卡标题：${titles(scenes)}`,
    `  道具卡标题：${titles(props)}`,
    page.page.file
      ? `  报告页：${page.page.file}`
      : `  报告页：globs ${page.page.globs.join(' / ')}（optional——Step 4 render 后用 --html 重跑补上）`,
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
