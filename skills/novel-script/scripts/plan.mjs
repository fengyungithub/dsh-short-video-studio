#!/usr/bin/env node
// plan.mjs — script.json → canvas-plan.json（schemaVersion 1）
//
// 为什么有这个文件（见 docs/canvas-first-projection-design.md §5.1）：
//   画布投影的模板/派生逻辑是**片型知识**，必须留在 skill 里；插件只消费
//   已经具体化好的 plan（校验 / 注册数据集 / 幂等 upsert）。所以节点由这个
//   确定性脚本产出，**AI 只负责调一次 canvas_apply + 核对节点数**，不手写节点。
//
// 契约（与 skills/novel-script/canvas.json 一一对应）：
//   - 每个「场」（scene）一个 record 节点，key 用数组下标；
//   - 场次的节拍流（flow）**不拆节点**——它是卡里的 `json` 字段（数组字段的
//     过渡编辑形态：文本编辑 JSON，保存前 parse），说话人/台词/语气都在里面；
//   - 出面人物 / 道具是只读 list 字段（`{{index}}` + `{{value}}`），不拆节点；
//   - 字段只声明该场数据里**真实存在**的路径（`lighting` 可选：没写光照的场就不出这一栏）；
//   - 报告一个 page 节点（找不到 HTML 时保留 globs，由 canvas_apply 自己解析）。
//
// 零依赖（Node 18+，只用标准库）。

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport } from './novel-script.mjs';

/* ------------------------------------------------------------------ */
/* 常量（与 skills/novel-script/canvas.json 的声明一一对应）            */
/* ------------------------------------------------------------------ */

export const PLAN_SCHEMA_VERSION = 1;
export const SKILL_NAME = 'novel-script';

export const GROUP_SECTION = '④ 剧本';
// R3：报告与场次卡同组，不单独开分组；标题仍叫「剧本报告」。
export const PAGE_TITLE = '④ 剧本报告';
export const GROUP_PAGE = GROUP_SECTION;
export const GROUP_ORDER = [GROUP_SECTION];

/** 场次卡布局（record 的默认布局；场次卡不需要段卡那样的 segment 版式）。 */
export const CARD_LAYOUT = 'default';

/** 报告节点的查找 globs（相对输出目录 / 其 reports/ 子目录）。 */
export const PAGE_GLOBS = ['*script*-report.html', 'reports/script.html'];
export const PAGE_HEIGHT = 1100;

/**
 * 场次卡字段 schema。顺序即渲染顺序：
 *   可编辑的节拍流 / 光照 → 只读的出场人物 / 道具 → 派生节拍数。
 * `path` 是相对于 source.path 的 JSON 路径；`derived` 字段没有 path。
 *
 * **flow 用 type=json**：节拍流是「动作拍 / 台词行」混排的**数组**，画布当前
 * 的数组字段编辑形态就是 JSON 文本框（改坏 JSON 不会静默落盘）——比按行拼
 * 剧本格式再解析回结构可靠。人审改的就是这一栏。
 *
 * **lighting 是可选字段**（schema 里「有光照状态才写」）：没有写光照的场，
 * script.json 里根本没有 `lighting` 这个键。字段只声明**数据里真实存在的路径**
 * ——插件的 canvas_apply 取不到字段路径会直接失败（`字段路径取不到：缺键 lighting`），
 * 所以 `fieldsFor()` 会按场过滤，而不是无脑发全 5 个字段。
 */
export function sceneFields() {
  return [
    {
      key: 'flow',
      label: '节拍流（JSON：动作拍 / 台词行）',
      type: 'json',
      path: 'flow',
      editable: true,
      rows: 18,
    },
    { key: 'lighting', label: '光照', type: 'text', path: 'lighting', editable: true, rows: 2 },
    {
      key: 'characters',
      label: '出场人物（只读）',
      type: 'list',
      path: 'characters',
      editable: false,
      item: { title: '{{index}}', body: '{{value}}' },
    },
    {
      key: 'props',
      label: '道具（只读）',
      type: 'list',
      path: 'props',
      editable: false,
      item: { title: '{{index}}', body: '{{value}}' },
    },
    { key: 'beats', label: '节拍数', type: 'derived', editable: false, derive: 'flow.length' },
  ];
}

export const EDITABLE_FIELDS = ['flow', 'lighting'];
/** 本 plan 会产出的字段类型（与插件 FIELD_TYPES 的交集）。 */
export const FIELD_TYPES = ['json', 'text', 'list', 'derived'];
/** 每张场次卡都必须有的字段：节拍流 + 派生节拍数；其余按数据实际存在与否出现。 */
export const REQUIRED_FIELD_KEYS = ['flow', 'beats'];
/**
 * schema 里必填、因此无条件声明的字段（`references/schema.md`：`flow` 与
 * `characters` 必有，`lighting` / `props` 可省略）。必填字段在数据里缺失时，
 * canvas_apply 会以「字段路径取不到」硬失败——这正是想要的：剧本漏了 flow
 * 或 characters 是被投影拦下，而不是出现一张没有戏的卡片。
 */
export const ALWAYS_DECLARED = ['flow', 'characters'];

/** 该场实际有的字段（可省略的 path 在数据里取得到才声明，否则 canvas_apply 会失败）。 */
function fieldsFor(scene) {
  const src = scene && typeof scene === 'object' ? scene : {};
  return sceneFields().filter(
    (f) =>
      f.type === 'derived'
      || ALWAYS_DECLARED.includes(f.key)
      || Object.prototype.hasOwnProperty.call(src, f.path),
  );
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

/** 场次号（S 序号）：**该集内下标 + 1**，不是 script.json 里的全局 sceneSeq。 */
function sceneOrdOf(sceneIndex) {
  return sceneIndex + 1;
}

/** 场次标题：`EP01-S1` —— 集号补零、S 序号用集内下标；sceneId 留在数据里，不进标题。 */
function titleOf(epNumber, sceneIndex) {
  return `EP${pad2(epNumber)}-S${sceneOrdOf(sceneIndex)}`;
}

/** 键序无关的 JSON 规范化，用于 values 与数据的逐值对账。 */
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

/* ------------------------------------------------------------------ */
/* plan 构造                                                           */
/* ------------------------------------------------------------------ */

/**
 * 把 script.json 展开成 canvas-plan（纯函数，无 IO）。
 *
 * @param {object} script script.json 解析后的对象
 * @param {{ datasetPath: string, htmlPath?: string, datasetName?: string }} opts
 *   datasetPath 必填（相对 cwd 或绝对，输出时统一成相对 cwd 的正斜杠路径）
 *   htmlPath 可选：给了就写 page.file，否则保留 page.globs
 * @returns {object} canvas-plan.json 的内容（schemaVersion 1）
 */
export function buildPlan(script, opts = {}) {
  const { datasetPath, htmlPath, datasetName = 'script' } = opts;
  if (!script || typeof script !== 'object' || Array.isArray(script)) {
    throw new Error('script 必须是 JSON 对象');
  }
  if (!Array.isArray(script.episodes)) throw new Error('script 缺 episodes 数组');
  const dsPath = relToCwd(datasetPath);
  if (!dsPath) throw new Error('缺 dataset.path（script.json 的路径）');

  const nodes = [];
  for (const [e, ep] of script.episodes.entries()) {
    const scenes = Array.isArray(ep?.scenes) ? ep.scenes : [];
    // 同一集里同一取景地可能出现多次（sceneId 是地点，不是场次实例），
    // 用「集号 + 地点 + 该集内第几次」拼出稳定业务 ID，避免两场撞同一个 id。
    const seenInEp = new Map();
    for (const [s, scene] of scenes.entries()) {
      const epNumber = epNumberOf(ep, e);
      const fields = fieldsFor(scene);
      const values = {};
      // values 覆盖全部非派生字段：flow 原样是数组（json 字段），人物/道具也是数组
      for (const f of fields) if (f.type !== 'derived') values[f.key] = scene?.[f.path];
      const flow = Array.isArray(scene?.flow) ? scene.flow : [];
      const sceneKey = str(scene?.sceneId).trim() || 'scene';
      const occurrence = (seenInEp.get(sceneKey) || 0) + 1;
      seenInEp.set(sceneKey, occurrence);
      const castIds = Array.isArray(scene?.characters) ? scene.characters.map(str).filter(Boolean) : [];
      const propIds = Array.isArray(scene?.props) ? scene.props.map(str).filter(Boolean) : [];
      const deps = [`EP${pad2(epNumber)} 梗概`];
      if (sceneKey) deps.push(`scene:${sceneKey}`);
      deps.push(...castIds.map((id) => `character:${id}`), ...propIds.map((id) => `prop:${id}`));
      nodes.push({
        key: `script:episodes[${e}].scenes[${s}]`,
        // 稳定业务 ID：集号 + 地点 + 该集内第几次（不随其它地点插入而整体漂移）。
        entityId: `script:ep${epNumber}:${sceneKey}#${occurrence}`,
        kind: 'entity',
        layout: CARD_LAYOUT,
        // 详情页视图类型：场次卡（插件按它选布局与标签，不再靠 source.dataset 猜）。
        // 本节点**不带 template**：默认字段渲染（可编辑的 flow / 光照 → 只读的人物 / 道具 →
        // 派生节拍数）已经把这张卡要的东西按顺序排好了，写死 sections 反而会挡住以后新加的字段。
        // 逐行编辑器是插件后续阶段的事，这一版 flow 仍是 json 字段（文本编辑 JSON、保存前 parse）。
        view: { kind: 'script', theme: 'novel-script/script' },
        title: titleOf(epNumber, s),
        group: GROUP_SECTION,
        source: { path: `episodes[${e}].scenes[${s}]`, ...(sceneKey ? { expectedId: sceneKey, expectedIdField: 'sceneId' } : {}) },
        fields,
        values,
        derived: { beats: flow.length },
        dependsOn: deps,
        meta: { episode: epNumber, scene: sceneOrdOf(s), sceneId: str(scene?.sceneId) || '' },
      });
    }
  }

  // 报告节点永远在：找不到 HTML 也不能静默省略（省略 = 用户看不到报告）。
  //
  // `optional` 的语义是「**这一版 plan 允许报告还没生成**」，不是「可以没有报告节点」：
  //   · Step 2（还没 render）：只给 globs + optional —— 报告不存在时 canvas_apply 记一条
  //     warning 并跳过该节点，**其余场次卡照常投影**（否则整次 apply 会被一份还没生成的报告搞失败）；
  //   · Step 4（render 完）：给 --html 写 page.file，**不设 optional** —— 文件缺失就是硬错误。
  // P2：报告节点带数据（report.blocks）；HTML 只是导出物。
  const report = buildReport(script);
  const page = {
    ...(htmlPath
      ? { file: relToCwd(htmlPath) }
      : { globs: [...PAGE_GLOBS], optional: true }),
    report,
    height: PAGE_HEIGHT,
  };
  nodes.push({
    key: 'script:page',
    kind: 'page',
    title: PAGE_TITLE,
    group: GROUP_SECTION,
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
      const valueKeys = new Set();
      for (const [j, f] of n.fields.entries()) {
        const fat = `${at}.fields[${j}]`;
        if (!f || typeof f !== 'object') { errors.push(`${fat} 必须是对象`); continue; }
        const fk = str(f.key).trim();
        if (!fk) errors.push(`${fat} 缺 key`);
        else if (fkeys.has(fk)) errors.push(`${fat} key 重复：${fk}`);
        else fkeys.add(fk);
        if (!FIELD_TYPES.includes(str(f.type))) {
          errors.push(`${fat}（${fk}）字段类型不支持：${f.type}（本 plan 只产 ${FIELD_TYPES.join(' / ')}）`);
        }
        if (f.type !== 'derived' && !str(f.path).trim()) errors.push(`${fat}（${fk}）缺 path`);
        if (f.type === 'derived' && !str(f.derive).trim()) errors.push(`${fat}（${fk}）缺 derive`);
        if (f.editable === true && !EDITABLE_FIELDS.includes(fk)) {
          errors.push(`${fat}（${fk}）不是可编辑字段（可编辑只允许 ${EDITABLE_FIELDS.join(' / ')}）`);
        }
        if (f.type !== 'derived') valueKeys.add(fk);
      }
      for (const want of REQUIRED_FIELD_KEYS) {
        if (!fkeys.has(want)) errors.push(`${at}（${key}）fields 缺 ${want}`);
      }
      if (!n.values || typeof n.values !== 'object' || Array.isArray(n.values)) {
        errors.push(`${at}（${key}）缺 values 对象`);
      } else {
        const vkeys = Object.keys(n.values).sort().join(',');
        const ekeys = [...valueKeys].sort().join(',');
        if (vkeys !== ekeys) {
          errors.push(`${at}（${key}）values 键与非派生字段不一致：values=${vkeys || '(空)'}，fields=${ekeys || '(空)'}`);
        }
      }
      const beats = n.derived?.beats;
      if (!Number.isInteger(beats) || beats < 0) {
        errors.push(`${at}（${key}）derived.beats 必须是非负整数（flow.length）`);
      }
    } else if (n.kind === 'page') {
      pages += 1;
      const hasFile = !!str(n.page?.file).trim();
      const hasGlobs = Array.isArray(n.page?.globs) && n.page.globs.some((g) => str(g).trim());
      const hasReport = Array.isArray(n.page?.report?.blocks) && n.page.report.blocks.length > 0;
      if (!hasFile && !hasGlobs && !hasReport) errors.push(`${at}（${key}）page 需要 page.file / page.globs / page.report`);
    } else {
      errors.push(`${at}（${key}）kind 不支持：${n.kind}（本 plan 只产 entity / page）`);
    }
  }
  if (!forms) errors.push('没有任何 record 节点（场次卡）');
  if (pages !== 1) errors.push(`page 节点必须恰好 1 个（当前 ${pages}）`);
  return errors;
}

/**
 * 用 script 数据反查 plan（结构对了不等于数据对得上）：
 *   · 每个字段的 path 必须能在该场里取到（否则 canvas_apply 直接失败）；
 *   · 数据里真实存在的可编辑字段必须都声明（否则人改了没处回写）；
 *   · values 与数据逐值一致（flow 是数组，按深比较）、derived.beats === flow.length；
 *   · 标题形如 `EP01-S1`——S 序号必须是**集内下标 + 1**，用全局 sceneSeq 会被这里拦下；
 *   · 场次卡数 === 场数（一场一个节点，不多不少）。
 */
export function validatePlanAgainst(script, plan) {
  const errors = [];
  const episodes = Array.isArray(script?.episodes) ? script.episodes : [];
  const SRC_RE = /^episodes\[(\d+)\]\.scenes\[(\d+)\]$/;
  for (const n of plan?.nodes || []) {
    if (n.kind !== 'entity') continue;
    const m = SRC_RE.exec(str(n.source?.path));
    if (!m) { errors.push(`${n.key} source.path 不是 episodes[e].scenes[s] 形式：${n.source?.path}`); continue; }
    const ep = episodes[Number(m[1])];
    const scene = ep?.scenes?.[Number(m[2])];
    if (!scene || typeof scene !== 'object') { errors.push(`${n.key} 在 script 里取不到该场`); continue; }
    const fields = Array.isArray(n.fields) ? n.fields : [];
    for (const f of fields) {
      if (f.type === 'derived') continue;
      if (!Object.prototype.hasOwnProperty.call(scene, f.path)) {
        errors.push(`${n.key} 字段 ${f.key} 的 path「${f.path}」在数据里取不到（canvas_apply 会失败）`);
      }
    }
    for (const f of sceneFields()) {
      if (f.type === 'derived') continue;
      if (!Object.prototype.hasOwnProperty.call(scene, f.path)) continue;
      if (!fields.some((x) => x.key === f.key)) {
        errors.push(`${n.key} 漏声明字段 ${f.key}（数据里有，fields 里没有）`);
      }
    }
    const flow = Array.isArray(scene.flow) ? scene.flow : [];
    if (n.derived?.beats !== flow.length) {
      errors.push(`${n.key} derived.beats=${n.derived?.beats} 与 flow.length=${flow.length} 不一致`);
    }
    for (const f of fields) {
      if (f.type === 'derived') continue;
      if (canon(n.values?.[f.key]) !== canon(scene[f.path])) {
        errors.push(`${n.key} values.${f.key} 与数据不一致`);
      }
    }
    const epNumber = epNumberOf(ep, Number(m[1]));
    const wantTitle = titleOf(epNumber, Number(m[2]));
    if (str(n.title) !== wantTitle) {
      errors.push(`${n.key} 标题「${n.title}」应为「${wantTitle}」（S 序号用集内下标 + 1）`);
    }
  }
  let sceneTotal = 0;
  for (const ep of episodes) sceneTotal += Array.isArray(ep?.scenes) ? ep.scenes.length : 0;
  const forms = (plan?.nodes || []).filter((n) => n.kind === 'entity').length;
  if (forms !== sceneTotal) errors.push(`场次卡数 ${forms} 与 script 场数 ${sceneTotal} 不一致`);
  return errors;
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

const USAGE = `用法：
  node plan.mjs <script.json> --out <canvas-plan.json> [--dataset <相对路径>] [--html <报告HTML>]

  <script.json>       本 skill 的 script.json（Step 2 产出）
  --out               canvas-plan.json 的落盘路径（必需）
  --dataset           plan.dataset.path（缺省 = script.json 相对 cwd 的路径）
  --html              报告 HTML 的相对路径；给了就写 page.file（文件缺失＝硬错误）。
                      不给则 page.globs + optional（*script*-report.html /
                      reports/script.html）——Step 2 报告还没生成，apply 会跳过该节点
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
  if (!args.file) throw new Error(`缺 <script.json>\n\n${USAGE}`);
  if (!args.out) throw new Error(`缺 --out\n\n${USAGE}`);

  const scriptPath = resolve(args.file);
  if (!existsSync(scriptPath)) throw new Error(`script 不存在：${args.file}`);
  let script;
  try {
    script = JSON.parse(readFileSync(scriptPath, 'utf8'));
  } catch (error) {
    throw new Error(`script 解析失败：${args.file} — ${error?.message || error}`);
  }

  const plan = buildPlan(script, {
    datasetPath: args.dataset || args.file,
    htmlPath: args.html || undefined,
  });

  const errors = validatePlan(plan);
  const dataErrors = validatePlanAgainst(script, plan);
  if (errors.length) throw new Error(`plan 不合法：\n  - ${errors.join('\n  - ')}`);
  if (dataErrors.length) throw new Error(`plan 与 script 数据对不上：\n  - ${dataErrors.join('\n  - ')}`);

  const outAbs = resolve(args.out);
  mkdirSync(dirname(outAbs), { recursive: true });
  writeFileSync(outAbs, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');

  const forms = plan.nodes.filter((n) => n.kind === 'entity');
  const page = plan.nodes.find((n) => n.kind === 'page');
  const beats = forms.reduce((n, x) => n + (x.derived?.beats || 0), 0);
  const lines = [
    `✓ ${plan.nodes.length} 个节点（${forms.length} 个场次卡 + 1 个报告页）→ ${args.out}`,
    `  dataset：${plan.dataset.name} → ${plan.dataset.path}`,
    `  场次卡标题：${forms[0]?.title || '—'}${forms.length > 1 ? ` … ${forms[forms.length - 1].title}` : ''}`,
    `  节拍总数：${beats}（sum(derived.beats)）`,
    page.page.file
      ? `  报告页：${page.page.file}`
      : `  报告页：globs ${page.page.globs.join(' / ')}（optional——Step 4 render 后用 --html 重跑补上）`,
  ];
  // 插件按**画布工作区根**解析 page.file / dataset.path；这里只提醒 cwd 下找不到的情况，
  // 不代它判错（文件可能相对工作区根而不是 cwd）。
  if (args.html && !existsSync(resolve(args.html))) {
    lines.push(`  ⚠ --html 在 cwd 下找不到：${args.html}——插件按画布工作区根解析，确认给的是工作区相对路径`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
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
