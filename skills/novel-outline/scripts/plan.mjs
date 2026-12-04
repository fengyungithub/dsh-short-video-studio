#!/usr/bin/env node
// plan.mjs — outline.json → canvas-plan.json（schemaVersion 1）
//
// 为什么有这个文件（见 docs/canvas-first-projection-design.md §5.1）：
//   画布投影的模板/派生逻辑是**片型知识**，必须留在 skill 里；插件只消费
//   已经具体化好的 plan（校验 / 注册数据集 / 幂等 upsert）。所以节点由这个
//   确定性脚本产出，**AI 只负责调一次 canvas_apply + 核对节点数**，不手写节点。
//
// 契约：
//   - 每集一个 record 节点（一个审阅单元 = 一集梗概），key 用数组下标；
//   - 字段只声明该集数据里**真实存在**的路径（hook / synopsis / suspense 按集过滤）；
//   - 场景数 / 出场角色数是**派生只读**字段，从 sceneIds / characterIds 长度算，不手填；
//   - 报告一个 page 节点（找不到 HTML 时保留 globs + optional，由 canvas_apply 自己解析）。
//
// 零依赖（Node 18+，只用标准库）。

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport } from './novel-outline.mjs';

/* ------------------------------------------------------------------ */
/* 常量（与 skills/novel-outline/canvas.json 的声明一一对应）           */
/* ------------------------------------------------------------------ */

export const PLAN_SCHEMA_VERSION = 1;
export const SKILL_NAME = 'novel-outline';

export const GROUP_OUTLINE = '① 大纲';
export const GROUP_ORDER = [GROUP_OUTLINE];

/** 报告节点的查找 globs（相对输出目录 / 其 reports/ 子目录）。 */
export const PAGE_GLOBS = ['*outline*-report.html', 'reports/outline.html'];
export const PAGE_HEIGHT = 1000;
export const PAGE_TITLE = '① 改编大纲报告';
export const PAGE_KEY = 'outline:page';

/** record 字段允许的类型（与插件 canvas-api 的 FIELD_TYPES 对齐，只列本 skill 用到的）。 */
export const FIELD_TYPES = ['text', 'markdown', 'number', 'select', 'toggle', 'lines', 'list', 'media', 'mediaList', 'refMedia', 'derived', 'json'];

const has = (obj, key) => !!obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);

/**
 * 一集的可编辑字段。顺序即渲染顺序：开场钩子 → 本集梗概 → 结尾悬念。
 * `path` 是相对于 source.path（`episodes[i]`）的 JSON 路径。
 */
export function episodeEditableFields() {
  return [
    { key: 'hook', label: '开场钩子', type: 'markdown', path: 'hook', editable: true, rows: 3 },
    { key: 'synopsis', label: '本集梗概', type: 'markdown', path: 'synopsis', editable: true, rows: 8 },
    { key: 'suspense', label: '结尾悬念', type: 'markdown', path: 'suspense', editable: true, rows: 3 },
  ];
}

/** 该集实际可声明的字段：可编辑字段按数据过滤 + 数据支持时追加派生计数。 */
export function episodeFields(ep) {
  const src = ep && typeof ep === 'object' ? ep : {};
  const fields = episodeEditableFields().filter((f) => has(src, f.path));
  if (Array.isArray(src.sceneIds)) {
    fields.push({ key: 'sceneCount', label: '场景数', type: 'derived', editable: false, derive: 'sceneIds.length' });
  }
  if (Array.isArray(src.characterIds)) {
    fields.push({ key: 'characterCount', label: '出场角色数', type: 'derived', editable: false, derive: 'characterIds.length' });
  }
  return fields;
}

/* ------------------------------------------------------------------ */
/* 详情页版式（view.kind + template.sections）                          */
/* ------------------------------------------------------------------ */

/**
 * 详情页：集卡点开后按 `template.sections` 排版（渲染在 studio/app.js 的
 * renderDvSections）。版式是**片型知识**，所以留在这层；插件只认原语、不改语义。
 * 只声明该集**真实有**的字段（episodeFields 已过滤），缺字段的 section 直接不出现。
 */
export const VIEW_KIND_EPISODE = 'episode';

/** 插件认识的 section 原语（与 studio/app.js renderDvSections 一一对应）。 */
export const SECTION_TYPES = ['fields', 'media', 'split', 'table', 'chips', 'kv', 'banner', 'gallery', 'text'];

/** 往 sections 里塞一个 fields 段：只保留节点上真实声明的 key，空了就不出这一段。 */
function pushFieldSection(sections, keys, declared, extra = {}) {
  const list = keys.filter((k) => declared.has(k));
  if (list.length) sections.push({ type: 'fields', fields: list, ...extra });
}

/**
 * 集卡版式：钩子 / 梗概 / 悬念三块正文 → 本集场次 / 角色两排 chips
 * → 本集节拍表（ID / 类型 / 权重）。
 *
 * chips / table 读的是**展示用 data**（见 episodeDisplayData），不是 values——
 * sceneIds / characterIds / beats 只在 outline.json 里，不参与写回。
 */
export function episodeSections(declaredKeys) {
  const declared = new Set(declaredKeys);
  const sections = [];
  // 顶部标签（场次 / 角色 / 时长目标）——与原型一致，替代原来的「本集规模」kv。
  sections.push({ type: 'chips', source: 'data.countTags' });
  pushFieldSection(sections, ['hook', 'synopsis', 'suspense'], declared);
  // 本集资产合并成一组：场景 chip 高亮，角色/道具普通 chip；剧本场次卡由画布异步替换。
  sections.push({ type: 'chips', title: '本集资产', source: 'data.assetLabels', highlightScenes: true });
  sections.push({
    type: 'table',
    title: '本集节拍',
    source: 'data.beats',
    columns: [
      { key: 'id', label: 'ID' },
      { key: 'typeWeight', label: '类型 · 权重' },
      { key: 'setup', label: '铺垫' },
      { key: 'payoff', label: '兑现' },
    ],
  });
  sections.push({ type: 'text', title: '上游原文', source: 'data.sourceExcerpt' });
  return sections;
}

/**
 * 集卡上的**展示用 data**：本集场次 / 角色 / 道具 + 本集节拍。
 *
 * 「本集节拍」在 outline.json 里是**顶层** `beats[]`，靠 `beat.episode` 归属到集；
 * 若某份数据把 beats 挂在 episode 上，也认。这里只取表格要显示的三列（id / type / weight），
 * 不搬运 setup / payoff 正文——data 是给 UI 看的副本，不该变成第二份真相源，也不参与写回。
 */
export function episodeDisplayData(outline, ep, epNumber, sourceText = '') {
  const arr = (v) => (Array.isArray(v) ? v : []);
  const ids = (v) => arr(v).map((x) => str(x));
  const sceneIds = ids(ep?.sceneIds);
  const characterIds = ids(ep?.characterIds);
  const propIds = ids(ep?.propIds);
  const own = arr(ep?.beats);
  const beats = own.length
    ? own
    : arr(outline?.beats).filter((b) => Number(b?.episode) === Number(epNumber));
  const labelOf = (list, id) => {
    const hit = arr(list).find((x) => str(x?.id) === id);
    return hit?.name ? `${id} ${str(hit.name)}` : id;
  };
  const sceneLabels = sceneIds.map((id) => labelOf(outline?.scenes, id));
  const characterLabels = characterIds.map((id) => labelOf(outline?.characters, id));
  const propLabels = propIds.map((id) => labelOf(outline?.props, id));
  const minutes = Number(outline?.params?.minutesPerEpisode);
  const target = minutes > 0 ? `~${minutes} 分钟` : '~2 分钟';
  return {
    sceneIds,
    characterIds,
    propIds,
    sceneLabels,
    characterLabels,
    propLabels,
    countTags: [`场次 ${sceneIds.length}`, `角色 ${characterIds.length}`, `时长目标 ${target}`],
    assetLabels: [...sceneLabels, ...characterLabels, ...propLabels],
    beats: beats.map((b) => ({
      id: str(b?.id), type: str(b?.type), weight: str(b?.weight),
      typeWeight: `${str(b?.type)} · ${str(b?.weight)}`,
      setup: str(b?.setup), payoff: str(b?.payoff),
    })),
    sourceExcerpt: String(sourceText || '').trim().slice(0, 320),
  };
}

/**
 * 给节点补详情页版式：`view.kind` 决定用哪套视图，`template.sections` 决定排版。
 * **合并而不是覆盖**：节点上已有的 view / template 键（例如 theme / version）保留，
 * 只改 kind 与 sections。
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
 * 凡是引用字段的地方（fields / media / gallery / values.* 的 source）都必须真在节点 fields 里。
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

/** `values.hook` → `hook`（只看第一段；data.* / derived.* 不是字段，跳过）。 */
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

const str = (v) => (v == null ? '' : String(v));

const pad2 = (n) => String(n).padStart(2, '0');

/** 集号：优先 `ep` / `episode`，否则用数组下标 + 1。 */
function epNumberOf(ep, index) {
  const raw = ep?.ep ?? ep?.episode;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : index + 1;
}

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
/* plan 构造                                                           */
/* ------------------------------------------------------------------ */

/**
 * 把 outline.json 展开成 canvas-plan（纯函数，无 IO）。
 *
 * @param {object} outline outline.json 解析后的对象
 * @param {{ datasetPath: string, htmlPath?: string, datasetName?: string }} opts
 *   datasetPath 必填（相对 cwd 或绝对，输出时统一成相对 cwd 的正斜杠路径）
 *   htmlPath 可选：给了就写 page.file，否则保留 page.globs
 * @returns {object} canvas-plan.json 的内容（schemaVersion 1）
 */
export function buildPlan(outline, opts = {}) {
  const { datasetPath, htmlPath, datasetName = 'outline', sourceText = '' } = opts;
  if (!outline || typeof outline !== 'object' || Array.isArray(outline)) {
    throw new Error('outline 必须是 JSON 对象');
  }
  if (!Array.isArray(outline.episodes)) throw new Error('outline 缺 episodes 数组');
  const dsPath = relToCwd(datasetPath);
  if (!dsPath) throw new Error('缺 dataset.path（outline.json 的路径）');

  const nodes = [];
  for (const [i, ep] of outline.episodes.entries()) {
    const epNumber = epNumberOf(ep, i);
    const fields = episodeFields(ep);
    const values = {};
    for (const f of fields) if (f.editable) values[f.key] = str(getPath(ep, f.path).value);
    const derived = {};
    if (Array.isArray(ep?.sceneIds)) derived.sceneCount = ep.sceneIds.length;
    if (Array.isArray(ep?.characterIds)) derived.characterCount = ep.characterIds.length;
    const epId = str(ep?.ep).trim();
    // 详情页按片型排版：集卡 = 钩子/梗概/悬念 + 本集场次、角色 + 本集节拍表。
    // data 只是给 UI 的展示副本（场次/角色/道具/节拍），不参与写回。
    nodes.push(withCardView({
      key: `outline:episodes[${i}]`,
      // 稳定业务 ID：集插入/重排时按集号认领，不把分集卡挪给别的集。
      entityId: `outline:episode:${pad2(epNumber)}`,
      kind: 'entity',
      title: `EP${pad2(epNumber)} 梗概`,
      group: GROUP_OUTLINE,
      source: { path: `episodes[${i}]`, ...(epId ? { expectedId: epId, expectedIdField: 'ep' } : {}) },
      fields,
      values,
      derived,
      data: episodeDisplayData(outline, ep, epNumber, sourceText),
      meta: { episode: epNumber, episodeIndex: i },
    }, VIEW_KIND_EPISODE, episodeSections(fields.map((f) => f.key))));
  }

  // 报告节点永远在：Step 5 还没有 HTML，所以先给 globs + optional（apply 记一条 warning 跳过，
  // 分集卡照常投影）；Step 7 render 完用 --html 重跑，写 page.file 且**不设 optional**——
  // 报告已生成却投影不出来，就该是硬错误而不是一条被忽略的警告。
  // P2：报告节点同时带**数据**（report.blocks）与可选的导出 HTML。
  // 画布优先渲染 blocks；HTML 只是导出物（旧调用方仍可传 --html）。
  const report = buildReport(outline);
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
    group: GROUP_OUTLINE,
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
        if (!FIELD_TYPES.includes(String(f.type))) errors.push(`${fat}（${fk}）字段类型不支持：${f.type}`);
        if (f.type !== 'derived' && !str(f.path).trim()) errors.push(`${fat}（${fk}）缺 path`);
        if (f.type === 'derived') {
          if (!str(f.derive).trim()) errors.push(`${fat}（${fk}）缺 derive`);
          if (f.editable === true) errors.push(`${fat}（${fk}）派生字段不能可编辑`);
          else derivedKeys.add(fk);
        }
        if (f.editable === true) {
          if (f.type === 'derived') errors.push(`${fat}（${fk}）派生字段不能可编辑`);
          else editableKeys.add(fk);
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
      if (!n.derived || typeof n.derived !== 'object' || Array.isArray(n.derived)) {
        errors.push(`${at}（${key}）缺 derived 对象`);
      } else {
        for (const dk of derivedKeys) {
          const v = n.derived[dk];
          if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) errors.push(`${at}（${key}）derived.${dk} 必须是非负数字`);
        }
      }
      if (!Number.isInteger(n.meta?.episode) || n.meta.episode <= 0) errors.push(`${at}（${key}）meta.episode 缺失`);
      // 详情页版式（view.kind / template.sections）也要自洽：引用没声明的字段只会静默少一栏。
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
  if (!forms) errors.push('没有任何 record 节点（分集卡）');
  if (pages !== 1) errors.push(`page 节点必须恰好 1 个（当前 ${pages}）`);
  return errors;
}

/**
 * 用 outline 数据反查 plan（结构对了不等于数据对得上）：
 *   · 每个字段的 path 必须能在该集里取到（否则 canvas_apply 直接失败）；
 *   · 数据里真实存在的可编辑字段必须都声明（否则人改了没处回写）；
 *   · 派生计数 / values / 标题与数据逐值一致；
 *   · 节点数 === 集数 + 1（一集一个节点，不多不少）。
 */
export function validatePlanAgainst(outline, plan) {
  const errors = [];
  const episodes = Array.isArray(outline?.episodes) ? outline.episodes : [];
  const SRC_RE = /^episodes\[(\d+)\]$/;
  const expectedKeys = new Set();
  const editableKeys = new Set(episodeEditableFields().map((f) => f.key));
  for (const n of plan?.nodes || []) {
    if (n.kind !== 'entity') continue;
    const m = SRC_RE.exec(str(n.source?.path));
    if (!m) { errors.push(`${n.key} source.path 不是 episodes[i] 形式：${n.source?.path}`); continue; }
    const idx = Number(m[1]);
    const ep = episodes[idx];
    if (!ep || typeof ep !== 'object') { errors.push(`${n.key} 在 outline 里取不到该集`); continue; }
    expectedKeys.add(`outline:episodes[${idx}]`);
    const fields = Array.isArray(n.fields) ? n.fields : [];
    for (const f of fields) {
      if (f.type === 'derived') continue;
      if (!getPath(ep, f.path).ok) {
        errors.push(`${n.key} 字段 ${f.key} 的 path「${f.path}」在数据里取不到（canvas_apply 会失败）`);
      }
    }
    for (const k of editableKeys) {
      if (!has(ep, k) && fields.some((f) => f.key === k)) {
        errors.push(`${n.key} 声明了字段 ${k}，但该集数据里没有这个键`);
      }
      if (has(ep, k) && !fields.some((f) => f.key === k)) {
        errors.push(`${n.key} 漏声明字段 ${k}（数据里有，fields 里没有）`);
      }
    }
    const wantEp = epNumberOf(ep, idx);
    if (n.title !== `EP${pad2(wantEp)} 梗概`) errors.push(`${n.key} 标题应为「EP${pad2(wantEp)} 梗概」，实际「${n.title}」`);
    if (n.meta?.episode !== wantEp) errors.push(`${n.key} meta.episode=${n.meta?.episode} 与集号 ${wantEp} 不一致`);
    if (Array.isArray(ep.sceneIds)) {
      if (n.derived?.sceneCount !== ep.sceneIds.length) errors.push(`${n.key} derived.sceneCount 与 sceneIds 长度不一致`);
    } else if (n.derived?.sceneCount !== undefined) {
      errors.push(`${n.key} 没有 sceneIds 却声明了 derived.sceneCount`);
    }
    if (Array.isArray(ep.characterIds)) {
      if (n.derived?.characterCount !== ep.characterIds.length) errors.push(`${n.key} derived.characterCount 与 characterIds 长度不一致`);
    } else if (n.derived?.characterCount !== undefined) {
      errors.push(`${n.key} 没有 characterIds 却声明了 derived.characterCount`);
    }
    // 展示用 data 是从 outline 现算的副本：对不上说明 plan 与数据脱节（UI 会显示错场次/角色/节拍）。
    const wantData = episodeDisplayData(outline, ep, wantEp, str(n.data?.sourceExcerpt));
    if (JSON.stringify(n.data) !== JSON.stringify(wantData)) {
      errors.push(`${n.key} data 与 outline 不一致（场次/角色/道具/节拍按 outline 重算）`);
    }
    for (const f of fields) {
      if (f.editable !== true) continue;
      const got = getPath(ep, f.path);
      if (got.ok && n.values?.[f.key] !== str(got.value)) errors.push(`${n.key} values.${f.key} 与数据不一致`);
    }
  }
  const forms = (plan?.nodes || []).filter((n) => n.kind === 'entity').length;
  if (forms !== episodes.length) errors.push(`分集卡数 ${forms} 与 outline 集数 ${episodes.length} 不一致`);
  for (const epKey of expectedKeys) {
    if (!(plan?.nodes || []).some((n) => n.key === epKey)) errors.push(`缺分集卡 ${epKey}`);
  }
  const pages = (plan?.nodes || []).filter((n) => n.kind === 'page');
  if (pages.length !== 1) errors.push(`page 节点必须恰好 1 个（当前 ${pages.length}）`);
  else if (pages[0].key !== PAGE_KEY) errors.push(`page 节点 key 应为 ${PAGE_KEY}，实际 ${pages[0].key}`);
  return errors;
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

const USAGE = `用法：
  node plan.mjs <outline.json> --out <canvas-plan.json> [--dataset <相对路径>] [--html <报告HTML>]

  <outline.json>   本 skill 的 outline.json（Step 5 产）
  --out             canvas-plan.json 的落盘路径（必需）
  --dataset         plan.dataset.path（缺省 = outline.json 相对 cwd 的路径）
  --html            报告 HTML 的相对路径；给了就写 page.file（文件缺失＝硬错误）。
                    不给则 page.globs + optional（*outline*-report.html /
                    reports/outline.html）——Step 5 报告还没生成，apply 会跳过该节点
  --source-text     原文 .txt 路径；给了就把前 320 字投影进集卡「上游原文」块（可选）
`;

function parseArgs(argv) {
  const args = { file: '', out: '', dataset: '', html: '', 'source-text': '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { args.help = true; continue; }
    if (a === '--out' || a === '--dataset' || a === '--html' || a === '--source-text') {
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
  if (!args.file) throw new Error(`缺 <outline.json>\n\n${USAGE}`);
  if (!args.out) throw new Error(`缺 --out\n\n${USAGE}`);

  const outlinePath = resolve(args.file);
  if (!existsSync(outlinePath)) throw new Error(`outline 不存在：${args.file}`);
  let outline;
  try {
    outline = JSON.parse(readFileSync(outlinePath, 'utf8'));
  } catch (error) {
    throw new Error(`outline 解析失败：${args.file} — ${error?.message || error}`);
  }

  let sourceText = '';
  if (args['source-text']) {
    const sp = resolve(args['source-text']);
    if (!existsSync(sp)) throw new Error(`原文不存在：${args['source-text']}`);
    sourceText = readFileSync(sp, 'utf8');
  }
  const plan = buildPlan(outline, {
    datasetPath: args.dataset || args.file,
    htmlPath: args.html || undefined,
    sourceText,
  });

  const errors = validatePlan(plan);
  const dataErrors = validatePlanAgainst(outline, plan);
  if (errors.length) throw new Error(`plan 不合法：\n  - ${errors.join('\n  - ')}`);
  if (dataErrors.length) throw new Error(`plan 与 outline 数据对不上：\n  - ${dataErrors.join('\n  - ')}`);

  const outAbs = resolve(args.out);
  mkdirSync(dirname(outAbs), { recursive: true });
  writeFileSync(outAbs, JSON.stringify(plan, null, 2) + '\n', 'utf8');

  const forms = plan.nodes.filter((n) => n.kind === 'entity');
  const page = plan.nodes.find((n) => n.kind === 'page');
  const lines = [
    `✓ ${plan.nodes.length} 个节点（${forms.length} 个分集卡 + 1 个报告页）→ ${args.out}`,
    `  dataset：${plan.dataset.name} → ${plan.dataset.path}`,
    `  分集卡标题：${forms[0]?.title || '—'}${forms.length > 1 ? ` … ${forms[forms.length - 1].title}` : ''}`,
    page.page.file
      ? `  报告页：${page.page.file}`
      : `  报告页：globs ${page.page.globs.join(' / ')}（optional——Step 7 render 后用 --html 重跑补上）`,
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
