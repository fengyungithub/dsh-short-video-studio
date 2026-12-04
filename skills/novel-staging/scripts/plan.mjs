#!/usr/bin/env node
// plan.mjs — staging.json → canvas-plan.json（schemaVersion 1）
//
// 为什么有这个文件（见 docs/canvas-projection-spec.md ⑤、docs/canvas-first-projection-design.md §5.1）：
//   画布投影的模板/派生逻辑是**片型知识**，必须留在 skill 里；插件只消费已经具体化好的
//   plan（校验 / 注册数据集 / 幂等 upsert）。所以节点由这个确定性脚本产出，
//   **AI 只负责调一次 canvas_apply + 核对节点数**，不手写节点、不拼路径。
//
// 契约（与同目录 canvas.json 一一对应）：
//   - 每一场（scenes[i]）一个 `stage` 复合节点，key 用数组下标，一个不多一个不少；
//   - 外加一个报告 page 节点（key=staging:page）：P2 起报告是**数据**（page.report.blocks），
//     画布渲染器与导出渲染器消费同一份数据；HTML 只是导出物；
//   - `data.items` 从 `locations[]` 按 `sceneId` 匹配，只留 `{name, plan, on}`
//     （`alt` / `box` / `round` / `readFrom` 都是认图过程字段，画布不用）；
//   - `data.places` / `extras` / `extrasWhere` / `why` **原样**搬——插件
//     `POST /canvas/node` 的 stage 回写就是把这四个键同步回 staging.json，
//     所以拖动 / 坐站 / 朝向 / 文本改动才能不丢。
//
// 零依赖（Node 18+，只用标准库）。

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport } from './novel-staging.mjs';

/* ------------------------------------------------------------------ */
/* 常量（与 skills/novel-staging/canvas.json 的声明一一对应）           */
/* ------------------------------------------------------------------ */

export const PLAN_SCHEMA_VERSION = 1;
export const SKILL_NAME = 'novel-staging';

export const GROUP_SECTION = '⑤ 站位';
export const PAGE_TITLE = '⑤ 站位报告';
export const GROUP_PAGE = GROUP_SECTION;
export const GROUP_ORDER = [GROUP_SECTION];

/** 报告页节点：数据（page.report）是真相源，HTML 只是可选的导出物。 */
export const PAGE_KEY = 'staging:page';
/** 报告 HTML 的查找 globs（相对 staging.json 所在目录 / 其 reports/ 子目录）。 */
export const PAGE_GLOBS = ['*staging*-report.html', 'reports/staging.html'];
export const PAGE_HEIGHT = 1000;

/**
 * 站位卡里由人在画布上改、并由插件回写 staging.json 的键。
 * 与 lib/index.js 的 stage 回写清单一致——少一个键，那类改动就只在画布上、回不到 JSON。
 */
export const WRITEBACK_KEYS = ['places', 'extras', 'extrasWhere', 'why'];

/** items 上画布的键：只这三个（alt / box / round 不必要，也不再从 locations 抄别的）。 */
export const ITEM_KEYS = ['name', 'plan', 'on'];

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

/** 路径统一成正斜杠（plan 里所有路径都必须是正斜杠，跨平台可移植）。 */
export function toPosix(p) {
  return String(p ?? '').split(sep).join('/').replace(/\\/g, '/');
}

/** 相对 cwd 的路径（正斜杠）：plan 里的 dataset.path 按它写。 */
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

const hasOwn = (o, k) => Boolean(o) && Object.prototype.hasOwnProperty.call(o, k);

/** 结构化拷贝（JSON 数据，纯值）：plan 与 staging.json 之间不共享引用。 */
function cloneJson(value, fallback) {
  if (value === undefined) return fallback;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return fallback;
  }
}

/** 深相等（对象键序无关），用来把 plan 与 staging.json 逐格对账。 */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a !== 'object') return Number.isNaN(a) && Number.isNaN(b);
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}

/* ------------------------------------------------------------------ */
/* 场次编号 / 标题                                                      */
/* ------------------------------------------------------------------ */

/** 集号：优先 `ep` / `episode`，都没有就按单集处理（1）。 */
export function epNumberOf(scene) {
  const n = Number(scene?.ep ?? scene?.episode);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 1;
}

/** 场号：优先 `scene` 字段，没有就用「集内下标 + 1」。 */
export function sceneNumberOf(scene, inEpisodeIndex = 0) {
  const n = Number(scene?.scene);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : Math.trunc(inEpisodeIndex) + 1;
}

/**
 * 每一场的 {ep, scene}（与 scenes 顺序对齐）——场号兜底要看「集内下标」，
 * 所以必须按集分别计数，不能直接用全局下标。
 */
export function sceneNumbers(scenes) {
  const seen = new Map();
  const out = [];
  for (const scene of Array.isArray(scenes) ? scenes : []) {
    const ep = epNumberOf(scene);
    const inEp = seen.get(ep) || 0;
    seen.set(ep, inEp + 1);
    out.push({ ep, scene: sceneNumberOf(scene, inEp) });
  }
  return out;
}

/** 站位卡标题：`EP01-S1 S02 站位`（ep 补零；没有 sceneId 时省略那一段）。 */
export function stagingTitle(ep, scene, sceneId) {
  const head = `EP${pad2(ep)}-S${scene}`;
  const id = str(sceneId).trim();
  return id ? `${head} ${id} 站位` : `${head} 站位`;
}

/* ------------------------------------------------------------------ */
/* items：locations[] → 平面图底稿                                      */
/* ------------------------------------------------------------------ */

/** 按 sceneId 找这个地点的认图结果（没有就 undefined）。 */
export function locationFor(staging, sceneId) {
  const id = str(sceneId).trim();
  if (!id) return undefined;
  const locations = Array.isArray(staging?.locations) ? staging.locations : [];
  return locations.find((loc) => str(loc?.sceneId).trim() === id);
}

/**
 * 上画布的 items：只保留 `{name, plan, on}`。
 * `on` 归一成布尔（缺省 false）——平面图用它区分「能站能坐」和「贴着走的墙」。
 */
export function itemsFor(staging, sceneId) {
  const loc = locationFor(staging, sceneId);
  const items = Array.isArray(loc?.items) ? loc.items : [];
  return items.map((it) => ({
    name: str(it?.name),
    plan: Array.isArray(it?.plan) ? it.plan.map((v) => v) : [],
    on: it?.on === true,
  }));
}

/* ------------------------------------------------------------------ */
/* plan 构造                                                           */
/* ------------------------------------------------------------------ */

/**
 * 把 staging.json 展开成 canvas-plan（纯函数，无 IO）。
 *
 * 只抛结构性问题（不是对象 / 没有 scenes / 没有 datasetPath）；
 * 数据层面的不齐（某场的地点没认图、items 为空）留给 validatePlanAgainst 一次报全，
 * 因为那是「先认图再投影」的顺序问题，不是 plan 生成器的语法错误。
 *
 * @param {object} staging staging.json 解析后的对象
 * @param {{ datasetPath: string, datasetName?: string }} opts
 *   datasetPath 必填（相对 cwd 或绝对，输出时统一成相对 cwd 的正斜杠路径）
 * @returns {object} canvas-plan.json 的内容（schemaVersion 1）
 */
export function buildPlan(staging, opts = {}) {
  const { datasetPath, datasetName = 'staging' } = opts;
  if (!staging || typeof staging !== 'object' || Array.isArray(staging)) {
    throw new Error('staging 必须是 JSON 对象');
  }
  if (!Array.isArray(staging.scenes)) throw new Error('staging 缺 scenes 数组');
  if (!staging.scenes.length) throw new Error('staging.scenes 是空的：没有可投影的场次（先 seed）');
  const dsPath = relToCwd(datasetPath);
  if (!dsPath) throw new Error('缺 dataset.path（staging.json 的路径）');

  const numbers = sceneNumbers(staging.scenes);
  // 同一取景地会在多场出现（sceneId 是地点）→ 场号（sceneNo）才是「这一场」的稳定坐标。
  // 用 `staging:ep<集>:S<场号>`，上游 storyboard 才能不依赖标题、也不用知道 occurrence 就引用到它。
  const nodes = staging.scenes.map((scene, i) => {
    const { ep, scene: sceneNo } = numbers[i];
    const sceneId = str(scene?.sceneId).trim();
    const items = itemsFor(staging, sceneId);
    return {
      key: `staging:scenes[${i}]`,
      // 稳定业务 ID（带 skill 前缀，避免与 art 的 scene: 撞车）。
      entityId: `staging:ep${ep}:S${sceneNo}`,
      kind: 'entity',
      layout: 'default',
      title: stagingTitle(ep, sceneNo),
      group: GROUP_SECTION,
      source: { path: `scenes[${i}]`, ...(sceneId ? { expectedId: sceneId, expectedIdField: 'sceneId' } : {}) },
      // 依赖边：站位卡 → 它的场景卡。用 art 的稳定 entityId（`scene:<场景 id>`），
      // 不再用标题——标题改名后边会静默消失（插件以前还会把它悄悄丢掉）。
      dependsOn: [`EP${pad2(ep)}-S${sceneNo}`],
      ...(sceneId ? { inputs: [{ role: 'items', ref: `node:scene:${sceneId}#field:space` }] } : {}),
      view: {
        theme: 'novel-staging/stage',
        version: '1.0.0',
        writeback: ['places', 'extras', 'extrasWhere', 'why'],
      },
      template: {
        version: 1,
        sections: [
          { type: 'fields', fields: ['why'] },
        ],
      },
      fields: [
        { key: 'why', label: '开场走位', type: 'markdown', path: 'why', editable: true, rows: 4 },
      ],
      values: { why: str(scene?.why) },
      data: {
        scene: { ep, scene: sceneNo, sceneId, lighting: str(scene?.lighting) },
        items,
        // 原样搬：这四个键就是插件的 stage 回写清单
        places: cloneJson(scene?.places, []),
        extras: hasOwn(scene, 'extras') ? cloneJson(scene.extras, null) : 0,
        extrasWhere: hasOwn(scene, 'extrasWhere') ? cloneJson(scene.extrasWhere, null) : null,
        why: str(scene?.why),
      },
      meta: { episode: ep, scene: sceneNo, sceneId, itemCount: items.length },
    };
  });

  // 报告节点永远在：P2 起报告是数据（page.report.blocks），画布按数据渲染，HTML 只作导出物。
  // 找不到 HTML 时保留 globs + optional——canvas_apply 记一条 warning 跳过 HTML，
  // 但 page.report 仍会被写进节点（数据不依赖 HTML 文件存在）。
  nodes.push({
    key: PAGE_KEY,
    kind: 'page',
    title: PAGE_TITLE,
    group: GROUP_SECTION,
    page: {
      globs: [...PAGE_GLOBS],
      optional: true,
      report: buildReport(staging),
      height: PAGE_HEIGHT,
    },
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
 * 只查「plan 说自己是什么」与「节点内部是否自洽」。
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
  let pages = 0;
  for (const [i, n] of plan.nodes.entries()) {
    const at = `nodes[${i}]`;
    if (!n || typeof n !== 'object') { errors.push(`${at} 必须是对象`); continue; }
    const key = str(n.key).trim();
    if (!key) errors.push(`${at} 缺 key`);
    else if (seen.has(key)) errors.push(`${at} key 重复：${key}`);
    else seen.add(key);
    if (!str(n.title).trim()) errors.push(`${at} 缺 title`);
    if (!str(n.group).trim()) errors.push(`${at}（${key}）缺 group`);

    if (n.kind === 'page') {
      pages += 1;
      const hasFile = !!str(n.page?.file).trim();
      const hasGlobs = Array.isArray(n.page?.globs) && n.page.globs.some((g) => str(g).trim());
      const hasReport = Array.isArray(n.page?.report?.blocks) && n.page.report.blocks.length > 0;
      // P2：报告的数据才是产物；HTML 只是可选的导出物，所以 page.report 必须有。
      if (!hasReport) errors.push(`${at}（${key}）page 缺 page.report.blocks（报告节点必须带数据）`);
      if (!hasFile && !hasGlobs && !hasReport) errors.push(`${at}（${key}）page 需要 page.file / page.globs / page.report`);
      if (hasFile && n.page?.optional === true) errors.push(`${at}（${key}）给了 page.file 就不该再标 optional`);
      continue;
    }
    if (n.kind !== 'entity') {
      errors.push(`${at}（${key}）kind 不支持：${n.kind}（本 plan 只产 entity 站位卡 + 1 个报告 page）`);
      continue;
    }
    // stage 节点必须能对准数据（插件靠它算失效与回写锚点）
    if (!str(n.source?.path).trim()) errors.push(`${at}（${key}）缺 source.path`);

    const d = n.data;
    if (!d || typeof d !== 'object' || Array.isArray(d)) { errors.push(`${at}（${key}）缺 data 对象`); continue; }
    const sc = d.scene;
    if (!sc || typeof sc !== 'object' || Array.isArray(sc)) {
      errors.push(`${at}（${key}）缺 data.scene（ep / scene / sceneId / lighting）`);
    } else {
      if (!Number.isInteger(sc.ep) || sc.ep < 1) errors.push(`${at}（${key}）data.scene.ep 必须是正整数`);
      if (!Number.isInteger(sc.scene) || sc.scene < 1) errors.push(`${at}（${key}）data.scene.scene 必须是正整数`);
      if (typeof sc.sceneId !== 'string') errors.push(`${at}（${key}）data.scene.sceneId 必须是字符串`);
      if (typeof sc.lighting !== 'string') errors.push(`${at}（${key}）data.scene.lighting 必须是字符串`);
    }

    if (!Array.isArray(d.items)) {
      errors.push(`${at}（${key}）data.items 必须是数组`);
    } else {
      for (const [j, it] of d.items.entries()) {
        const iat = `${at}.data.items[${j}]`;
        if (!it || typeof it !== 'object' || Array.isArray(it)) { errors.push(`${iat} 必须是对象`); continue; }
        const name = str(it.name).trim();
        if (!name) errors.push(`${iat} 缺 name`);
        if (!Array.isArray(it.plan) || it.plan.length !== 4
          || !it.plan.every((v) => typeof v === 'number' && Number.isFinite(v))) {
          errors.push(`${iat}（${name || '?'}）plan 必须四个数字 [西, 北, 东, 南]`);
        }
        if (typeof it.on !== 'boolean') errors.push(`${iat}（${name || '?'}）on 必须是布尔`);
        const extra = Object.keys(it).filter((k) => !ITEM_KEYS.includes(k));
        if (extra.length) {
          errors.push(`${iat}（${name || '?'}）多了键 ${extra.join(' / ')}（items 只上 ${ITEM_KEYS.join(' / ')}）`);
        }
      }
    }

    if (!Array.isArray(d.places)) errors.push(`${at}（${key}）data.places 必须是数组`);
    if (!(typeof d.extras === 'number' || d.extras === null)) {
      errors.push(`${at}（${key}）data.extras 必须是数字或 null`);
    }
    if (!(typeof d.extrasWhere === 'string' || d.extrasWhere === null)) {
      errors.push(`${at}（${key}）data.extrasWhere 必须是字符串或 null`);
    }
    if (typeof d.why !== 'string') errors.push(`${at}（${key}）data.why 必须是字符串`);
  }
  if (pages !== 1) errors.push(`报告 page 节点必须恰好 1 个（当前 ${pages}）`);
  return errors;
}

/**
 * 用 staging.json 反查 plan（结构对了不等于数据对得上）：
 *   · 站位卡数 === 场数（一场一个节点，不多不少）；
 *   · key / title / source 由该场推导，必须一致；
 *   · `data.items` 必须正好是「按 sceneId 从 locations[] 取出的 name/plan/on」——
 *     地点没认图、items 为空都会在这里一次性报出来（别把空平面投影给用户拖）；
 *   · places / extras / extrasWhere / why 必须与数据逐格一致（插件回写就靠它们）。
 */
export function validatePlanAgainst(staging, plan) {
  const errors = [];
  const scenes = Array.isArray(staging?.scenes) ? staging.scenes : [];
  const numbers = sceneNumbers(scenes);
  const SRC_RE = /^scenes\[(\d+)\]$/;
  // 地点级问题按 sceneId 聚合，最后每处只报一条：同一个地点常被好几场共用，
  // 逐场重复报会把真正要改的那一处淹掉
  const locationProblems = new Map();   // sceneId → { problem, scenes, name }
  for (const n of plan?.nodes || []) {
    if (n.kind !== 'entity') continue;
    const m = SRC_RE.exec(str(n.source?.path));
    if (!m) { errors.push(`${n.key} source.path 不是 scenes[i] 形式：${n.source?.path}`); continue; }
    const idx = Number(m[1]);
    const scene = scenes[idx];
    if (!scene || typeof scene !== 'object') { errors.push(`${n.key} 在 staging.json 里取不到该场`); continue; }

    const { ep, scene: sceneNo } = numbers[idx];
    const sceneId = str(scene.sceneId).trim();
    const wantKey = `staging:scenes[${idx}]`;
    const wantTitle = stagingTitle(ep, sceneNo);
    if (str(n.key).trim() !== wantKey) errors.push(`${n.key} 的 key 应为 ${wantKey}`);
    if (str(n.title).trim() !== wantTitle) errors.push(`${n.key} 的标题应为「${wantTitle}」，实际「${n.title}」`);
    if (str(n.group).trim() !== GROUP_SECTION) errors.push(`${n.key} 的 group 应为「${GROUP_SECTION}」，实际「${n.group}」`);

    const wantScene = { ep, scene: sceneNo, sceneId, lighting: str(scene.lighting) };
    if (!deepEqual(n.data?.scene, wantScene)) {
      errors.push(`${n.key} data.scene 与数据不一致：应为 ${JSON.stringify(wantScene)}`);
    }

    if (!sceneId) {
      errors.push(`第 ${idx + 1} 场（${wantTitle}）没写 sceneId，items 无从匹配地点`);
    } else {
      const loc = locationFor(staging, sceneId);
      const problem = !loc ? 'miss' : (!Array.isArray(loc.items) || !loc.items.length ? 'empty' : '');
      if (problem) {
        const rec = locationProblems.get(sceneId) || { problem, scenes: [], name: str(loc?.name).trim() };
        rec.scenes.push(idx + 1);
        locationProblems.set(sceneId, rec);
      }
    }
    const wantItems = itemsFor(staging, sceneId);
    if (!deepEqual(n.data?.items, wantItems)) {
      errors.push(`${n.key} data.items 与 locations[] 按 sceneId=${sceneId || '（空）'} 匹配的结果不一致（只该有 name / plan / on）`);
    }

    if (!Array.isArray(scene.places)) {
      errors.push(`第 ${idx + 1} 场（${wantTitle}）没有 places 数组（先排站位再投影）`);
    } else if (!deepEqual(n.data?.places, cloneJson(scene.places, []))) {
      errors.push(`${n.key} data.places 与数据不一致（回写会把这四个键原样同步回 staging.json）`);
    }
    const wantExtras = hasOwn(scene, 'extras') ? cloneJson(scene.extras, null) : 0;
    if (!deepEqual(n.data?.extras, wantExtras)) errors.push(`${n.key} data.extras 与数据不一致`);
    const wantWhere = hasOwn(scene, 'extrasWhere') ? cloneJson(scene.extrasWhere, null) : null;
    if (!deepEqual(n.data?.extrasWhere, wantWhere)) errors.push(`${n.key} data.extrasWhere 与数据不一致`);
    if (!deepEqual(n.data?.why, str(scene.why))) errors.push(`${n.key} data.why 与数据不一致`);
  }
  for (const [sceneId, rec] of locationProblems) {
    const where = `第 ${rec.scenes.join('、')} 场`;
    errors.push(rec.problem === 'miss'
      ? `地点 ${sceneId} 在 locations[] 里没有认图结果（${where}用到它；先认图再投影）`
      : `地点「${rec.name || sceneId}」（${sceneId}）还没认图：items 空（${where}用到它）`);
  }
  const stages = (plan?.nodes || []).filter((n) => n.kind === 'entity' && n.view?.theme === 'novel-staging/stage').length;
  if (stages !== scenes.length) errors.push(`站位卡数 ${stages} 与场数 ${scenes.length} 不一致`);

  // 报告页：key 稳定、数据与 buildReport 同源（否则画布上的报告会和导出 HTML 对不上）
  const pages = (plan?.nodes || []).filter((n) => n.kind === 'page');
  if (pages.length !== 1) errors.push(`报告 page 节点必须恰好 1 个（当前 ${pages.length}）`);
  else {
    const page = pages[0];
    if (str(page.key).trim() !== PAGE_KEY) errors.push(`报告 page 的 key 应为 ${PAGE_KEY}，实际「${page.key}」`);
    if (!deepEqual(page.page?.report, buildReport(staging))) {
      errors.push('报告 page 的 page.report 与 buildReport(staging) 不同源（重跑 plan.mjs 生成，不要手改）');
    }
  }
  return errors;
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

const USAGE = `用法：
  node plan.mjs <staging.json> --out <canvas-plan.json> [--dataset <相对路径>]

  <staging.json>   本 skill 的 staging.json（Step 3 排完站位、Step 4 通过之后）
  --out             canvas-plan.json 的落盘路径（必需）
  --dataset         plan.dataset.path（缺省 = staging.json 相对 cwd 的路径）。
                    canvas_apply 按**工作区根**解析这个路径：输出目录不是工作区根时，
                    用 --dataset <相对工作区根>/staging.json 显式给对。

产物：每场一个 stage 站位卡（kind=stage，key staging:scenes[i]）**+ 1 个报告 page 节点**
（key=staging:page；page.report 是报告数据，画布按数据渲染，HTML 只是可选导出物）。
站位卡上半平面图可拖、下半站位文本可改；报告页只读。
`;

function parseArgs(argv) {
  const args = { file: '', out: '', dataset: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { args.help = true; continue; }
    if (a === '--out' || a === '--dataset') {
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
  if (!args.file) throw new Error(`缺 <staging.json>\n\n${USAGE}`);
  if (!args.out) throw new Error(`缺 --out\n\n${USAGE}`);

  const stagingPath = resolve(args.file);
  if (!existsSync(stagingPath)) throw new Error(`staging 不存在：${args.file}`);
  let staging;
  try {
    staging = JSON.parse(readFileSync(stagingPath, 'utf8'));
  } catch (error) {
    throw new Error(`staging 解析失败：${args.file} — ${error?.message || error}`);
  }

  const plan = buildPlan(staging, { datasetPath: args.dataset || args.file });

  const errors = validatePlan(plan);
  const dataErrors = validatePlanAgainst(staging, plan);
  if (errors.length) throw new Error(`plan 不合法：\n  - ${errors.join('\n  - ')}`);
  if (dataErrors.length) throw new Error(`plan 与 staging.json 对不上：\n  - ${dataErrors.join('\n  - ')}`);

  const outAbs = resolve(args.out);
  mkdirSync(dirname(outAbs), { recursive: true });
  writeFileSync(outAbs, JSON.stringify(plan, null, 2) + '\n', 'utf8');

  const stages = plan.nodes.filter((n) => n.kind === 'entity' && n.view?.theme === 'novel-staging/stage');
  const counts = stages.map((n) => n.data.items.length);
  const locations = new Set(stages.map((n) => n.data.scene.sceneId).filter(Boolean));
  const lines = [
    `✓ ${plan.nodes.length} 个节点（${stages.length} 张站位卡 + 1 个报告页）→ ${args.out}`,
    `  dataset：${plan.dataset.name} → ${plan.dataset.path}`,
    `  站位卡标题：${stages[0]?.title || '—'}${stages.length > 1 ? ` … ${stages[stages.length - 1].title}` : ''}`,
    `  items：${stages.length} 场匹配到 ${locations.size} 个地点（${Math.min(...counts)}–${Math.max(...counts)} 件/场）`,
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
