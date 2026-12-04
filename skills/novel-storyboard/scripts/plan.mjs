#!/usr/bin/env node
// plan.mjs — storyboard.json → canvas-plan.json（schemaVersion 1）
//
// 为什么有这个文件（见 docs/canvas-first-projection-design.md §5.1）：
//   画布投影的模板/派生逻辑是**片型知识**，必须留在 skill 里；插件只消费
//   已经具体化好的 plan（校验 / 注册数据集 / 幂等 upsert）。所以节点由这个
//   确定性脚本产出，**AI 只负责调一次 canvas_apply + 核对节点数**，不手写节点。
//
// 契约：
//   - 每个「段」（一次视频生成）一个 record 节点，layout=segment，key 用数组下标；
//   - 段内的切（cuts）**不拆节点**——它是段的只读列表字段；
//   - 字段只声明该段数据里**真实存在**的路径（`music` 可选：没有配乐就不出这一栏）；
//   - 报告一个 page 节点（带 report 数据 blocks；找不到 HTML 时保留 globs，由 canvas_apply 自己解析）。
//
// 零依赖（Node 18+，只用标准库）。派生逻辑复用同目录 novel-storyboard.mjs。

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport, segSeconds } from './novel-storyboard.mjs';

/* ------------------------------------------------------------------ */
/* 常量（与 skills/novel-storyboard/canvas.json 的声明一一对应）        */
/* ------------------------------------------------------------------ */

export const PLAN_SCHEMA_VERSION = 1;
export const SKILL_NAME = 'novel-storyboard';

export const GROUP_SECTION = '⑥ 分镜';
export const PAGE_TITLE = '⑥ 分镜报告';
export const GROUP_PAGE = GROUP_SECTION;
export const GROUP_ORDER = [GROUP_SECTION];

/** 报告节点的查找 globs（相对输出目录 / 其 reports/ 子目录）。 */
export const PAGE_GLOBS = ['*storyboard*-report.html', 'reports/storyboard.html'];
export const PAGE_HEIGHT = 1200;

/**
 * 段卡字段 schema。顺序即渲染顺序：
 *   四个可编辑字段（人审时改的就是这些）→ 只读的切清单 → 派生总时长。
 * `path` 是相对于 source.path 的 JSON 路径；`derived` 字段没有 path。
 *
 * **music 是可选字段**（schema 里「有配乐再写」）：没有音乐的那一段，storyboard.json
 * 里根本没有 `music` 这个键。字段只声明**数据里真实存在的路径**——插件的
 * canvas_apply 取不到字段路径会直接失败（`字段路径取不到：缺键 music`），
 * 所以 `fieldsFor()` 会按段过滤，而不是无脑发全 6 个字段。
 */
export function segmentFields() {
  return [
    { key: 'h3Prompt', label: 'H3 视频提示词', type: 'markdown', path: 'h3Prompt', editable: true, rows: 14 },
    { key: 'blocking', label: '开场走位', type: 'text', path: 'blocking', editable: true, rows: 3 },
    { key: 'soundscape', label: '环境声', type: 'text', path: 'soundscape', editable: true, rows: 2 },
    { key: 'music', label: '音乐', type: 'text', path: 'music', editable: true, rows: 2 },
    {
      key: 'cuts',
      label: '本段的切（只读）',
      type: 'list',
      path: 'cuts',
      editable: false,
      item: { title: '#{{index}} · {{size}} / {{camera}} / {{seconds}}s', body: '{{frame}}' },
    },
    { key: 'duration', label: '总时长', type: 'derived', editable: false, derive: 'sum(cuts[].seconds)' },
    // 空间坐标（docs/plans/space-consistency-plan.md）：由站位 + 场景卡 space 推导，只读
    { key: 'spaceRef', label: '空间坐标（只读：主视角 / 人站位）', type: 'json', path: 'spaceRef', editable: false, rows: 8 },
    { key: 'spaceLine', label: '空间锁句（只读：英文，需逐字进 H3 提示词）', type: 'text', path: 'spaceLine', editable: false },
  ];
}

export const EDITABLE_FIELDS = ['h3Prompt', 'blocking', 'soundscape', 'music'];
/** 每张段卡都必须有的字段：切清单 + 派生时长；提示词类按数据实际存在与否出现。 */
export const REQUIRED_FIELD_KEYS = ['cuts', 'duration'];

/** 该段实际有的字段（path 在数据里取得到才声明，否则 canvas_apply 会失败）。 */
function fieldsFor(seg) {
  const src = seg && typeof seg === 'object' ? seg : {};
  return segmentFields().filter((f) => f.type === 'derived' || Object.prototype.hasOwnProperty.call(src, f.path));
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

/** 段号：优先 seg.id，没有就按「集-序号」兜底（E01-01）。 */
function segIdOf(seg, epNumber, segIndex) {
  const id = str(seg?.id).trim();
  if (id) return id;
  return `E${pad2(epNumber)}-${pad2(segIndex + 1)}`;
}

/* ------------------------------------------------------------------ */
/* plan 构造                                                           */
/* ------------------------------------------------------------------ */

/**
 * 把 storyboard.json 展开成 canvas-plan（纯函数，无 IO）。
 *
 * @param {object} board storyboard.json 解析后的对象
 * @param {{ datasetPath: string, htmlPath?: string, datasetName?: string }} opts
 *   datasetPath 必填（相对 cwd 或绝对，输出时统一成相对 cwd 的正斜杠路径）
 *   htmlPath 可选：给了就写 page.file，否则保留 page.globs
 * @returns {object} canvas-plan.json 的内容（schemaVersion 1）
 */
export function buildPlan(board, opts = {}) {
  const { datasetPath, htmlPath, datasetName = 'storyboard' } = opts;
  if (!board || typeof board !== 'object' || Array.isArray(board)) {
    throw new Error('storyboard 必须是 JSON 对象');
  }
  if (!Array.isArray(board.episodes)) throw new Error('storyboard 缺 episodes 数组');
  const dsPath = relToCwd(datasetPath);
  if (!dsPath) throw new Error('缺 dataset.path（storyboard.json 的路径）');

  const nodes = [];
  for (const [e, ep] of board.episodes.entries()) {
    const segs = Array.isArray(ep?.segments) ? ep.segments : [];
    for (const [s, seg] of segs.entries()) {
      const epNumber = epNumberOf(ep, e);
      const segId = segIdOf(seg, epNumber, s);
      const fields = fieldsFor(seg);
      const values = {};
      for (const f of fields) if (f.editable) values[f.key] = str(seg?.[f.path]);
      const cuts = Array.isArray(seg?.cuts) ? seg.cuts.map((c, i) => ({ ...c, index: i })) : []
      let start = 0
      for (const c of cuts) { c.start = start; start += Number(c.seconds) || 0 }
      const segKey = str(seg?.id).trim();
      const prevId = s > 0 ? segIdOf(segs[s - 1], epNumber, s - 1) : ''
      const castIds = [...new Set(cuts.flatMap((c) => (Array.isArray(c?.characters) ? c.characters : [])).map(str).filter(Boolean))]
      nodes.push({
        key: `storyboard:episodes[${e}].segments[${s}]`,
        // 稳定业务 ID：段重排时按段号认领，不把段卡/分镜图挪给别的段。
        entityId: `storyboard:segment:${segId}`,
        kind: 'entity',
        layout: 'segment',
        role: 'storyboard-segment',
        view: { theme: 'novel-storyboard/segment', version: '1.0.0', writeback: ['h3Prompt', 'blocking', 'soundscape', 'music', 'cuts'] },
        data: { id: segId, sceneIndex: seg?.sceneIndex, duration: segSeconds(seg), cuts, h3Prompt: str(seg?.h3Prompt), blocking: str(seg?.blocking), soundscape: str(seg?.soundscape), music: str(seg?.music), ...(seg?.spaceRef ? { spaceRef: seg.spaceRef } : {}), ...(seg?.spaceLine ? { spaceLine: String(seg.spaceLine) } : {}) },
        title: `${segId} 分镜段`,
        group: GROUP_SECTION,
        source: { path: `episodes[${e}].segments[${s}]`, ...(segKey ? { expectedId: segKey, expectedIdField: 'id' } : {}) },
        fields,
        values,
        derived: { duration: segSeconds(seg) },
        // 依赖边：段卡 → 站位卡（软）、场次卡（软）、画风（软）；场景锚点走硬边。
        // 注意 sceneId 是段数据的扩展字段（storyboard schema 不强制），没有就只挂站位。
        ...(Number.isInteger(seg?.sceneIndex) ? {
          dependsOn: [
            `staging:ep${epNumber}:S${seg.sceneIndex}`,
            `EP${pad2(epNumber)}-S${seg.sceneIndex}`,
            'style:project',
            ...(prevId ? [`storyboard:segment:${prevId}`] : []),
            ...castIds.map((id) => `character:${id}`),
          ],
          ...(str(seg?.sceneId).trim() ? { inputs: [{ role: 'scene', ref: `node:scene:${str(seg.sceneId).trim()}#field:anchors` }] } : {}),
        } : {}),
        meta: { episode: epNumber, segment: segId, sceneIndex: seg?.sceneIndex },
      });
    }
  }

  // 报告节点永远在：找不到 HTML 也不能静默省略（省略 = 用户看不到报告）。
  //
  // `optional` 的语义是「**这一版 plan 允许报告还没生成**」，不是「可以没有报告节点」：
  //   · Step 2（还没 render）：只给 globs + optional —— 报告不存在时 canvas_apply 记一条
  //     warning 并跳过该节点，**其余段卡照常投影**（否则整次 apply 会被一份还没生成的报告搞失败）；
  //   · Step 4（render 完）：给 --html 写 page.file，**不设 optional** —— 文件缺失就是硬错误。
  //
  // P2：报告节点同时带**数据**（report.blocks）与可选的导出 HTML。
  // 画布优先渲染 blocks；HTML 只是导出物（旧调用方仍可传 --html）。
  const report = buildReport(board);
  const inputs = [{ role: 'source', ref: `dataset:${datasetName}` }];
  const page = htmlPath
    ? { file: relToCwd(htmlPath), report, height: PAGE_HEIGHT }
    : { globs: [...PAGE_GLOBS], report, height: PAGE_HEIGHT, optional: true };
  nodes.push({
    key: 'storyboard:page',
    kind: 'page',
    title: PAGE_TITLE,
    group: GROUP_SECTION,
    page,
    inputs,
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
      for (const [j, f] of n.fields.entries()) {
        const fat = `${at}.fields[${j}]`;
        if (!f || typeof f !== 'object') { errors.push(`${fat} 必须是对象`); continue; }
        const fk = str(f.key).trim();
        if (!fk) errors.push(`${fat} 缺 key`);
        else if (fkeys.has(fk)) errors.push(`${fat} key 重复：${fk}`);
        else fkeys.add(fk);
        if (f.type !== 'derived' && !str(f.path).trim()) errors.push(`${fat}（${fk}）缺 path`);
        if (f.type === 'derived' && !str(f.derive).trim()) errors.push(`${fat}（${fk}）缺 derive`);
        if (f.editable === true) {
          if (!EDITABLE_FIELDS.includes(fk)) errors.push(`${fat}（${fk}）不是可编辑字段（可编辑只允许 ${EDITABLE_FIELDS.join(' / ')}）`);
          else editableKeys.add(fk);
        }
      }
      for (const want of REQUIRED_FIELD_KEYS) {
        if (!fkeys.has(want)) errors.push(`${at}（${key}）fields 缺 ${want}`);
      }
      if (!n.values || typeof n.values !== 'object' || Array.isArray(n.values)) {
        errors.push(`${at}（${key}）缺 values 对象`);
      } else {
        const vkeys = Object.keys(n.values).sort().join(',');
        const ekeys = [...editableKeys].sort().join(',');
        if (vkeys !== ekeys) errors.push(`${at}（${key}）values 键与可编辑字段不一致：values=${vkeys || '(空)'}，fields=${ekeys || '(空)'}`);
        for (const [vk, vv] of Object.entries(n.values)) {
          if (typeof vv !== 'string') errors.push(`${at}（${key}）values.${vk} 必须是字符串`);
        }
      }
      const d = n.derived?.duration;
      if (typeof d !== 'number' || !Number.isFinite(d) || d < 0) {
        errors.push(`${at}（${key}）derived.duration 必须是非负数字`);
      }
      if (!str(n.meta?.segment).trim()) errors.push(`${at}（${key}）meta.segment 缺失`);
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
  if (!forms) errors.push('没有任何 record 节点（段卡）');
  if (pages !== 1) errors.push(`page 节点必须恰好 1 个（当前 ${pages}）`);
  return errors;
}

/**
 * 用 storyboard 数据反查 plan（结构对了不等于数据对得上）：
 *   · 每个字段的 path 必须能在该段里取到（否则 canvas_apply 直接失败）；
 *   · 数据里真实存在的可编辑字段必须都声明（否则人改了没处回写）；
 *   · derived.duration / values 与数据逐值一致；
 *   · 段卡数 === 段数（一个段一个节点，不多不少）。
 */
export function validatePlanAgainst(board, plan) {
  const errors = [];
  const episodes = Array.isArray(board?.episodes) ? board.episodes : [];
  const SRC_RE = /^episodes\[(\d+)\]\.segments\[(\d+)\]$/;
  for (const n of plan?.nodes || []) {
    if (n.kind !== 'entity') continue;
    const m = SRC_RE.exec(str(n.source?.path));
    if (!m) { errors.push(`${n.key} source.path 不是 episodes[e].segments[s] 形式：${n.source?.path}`); continue; }
    const seg = episodes[Number(m[1])]?.segments?.[Number(m[2])];
    if (!seg || typeof seg !== 'object') { errors.push(`${n.key} 在 storyboard 里取不到该段`); continue; }
    const fields = Array.isArray(n.fields) ? n.fields : [];
    for (const f of fields) {
      if (f.type === 'derived') continue;
      if (!Object.prototype.hasOwnProperty.call(seg, f.path)) {
        errors.push(`${n.key} 字段 ${f.key} 的 path「${f.path}」在数据里取不到（canvas_apply 会失败）`);
      }
    }
    for (const k of EDITABLE_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(seg, k)) continue;
      if (!fields.some((f) => f.key === k)) errors.push(`${n.key} 漏声明字段 ${k}（数据里有，fields 里没有）`);
    }
    const want = segSeconds(seg);
    if (n.derived?.duration !== want) {
      errors.push(`${n.key} derived.duration=${n.derived?.duration} 与切秒数求和 ${want} 不一致`);
    }
    for (const f of fields) {
      if (f.editable !== true) continue;
      if (n.values?.[f.key] !== str(seg[f.path])) errors.push(`${n.key} values.${f.key} 与数据不一致`);
    }
  }
  let segTotal = 0;
  for (const ep of episodes) segTotal += Array.isArray(ep?.segments) ? ep.segments.length : 0;
  const forms = (plan?.nodes || []).filter((n) => n.kind === 'entity').length;
  if (forms !== segTotal) errors.push(`段卡数 ${forms} 与 storyboard 段数 ${segTotal} 不一致`);
  return errors;
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

const USAGE = `用法：
  node plan.mjs <storyboard.json> --out <canvas-plan.json> [--dataset <相对路径>] [--html <报告HTML>]

  <storyboard.json>   本 skill 的 storyboard.json（Step 2 产出）
  --out               canvas-plan.json 的落盘路径（必需）
  --dataset           plan.dataset.path（缺省 = storyboard.json 相对 cwd 的路径）
  --html              报告 HTML 的相对路径；给了就写 page.file（文件缺失＝硬错误）。
                      不给则 page.globs + optional（*storyboard*-report.html /
                      reports/storyboard.html）——Step 2 报告还没生成，apply 会跳过该节点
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
  if (!args.file) throw new Error(`缺 <storyboard.json>\n\n${USAGE}`);
  if (!args.out) throw new Error(`缺 --out\n\n${USAGE}`);

  const boardPath = resolve(args.file);
  if (!existsSync(boardPath)) throw new Error(`storyboard 不存在：${args.file}`);
  let board;
  try {
    board = JSON.parse(readFileSync(boardPath, 'utf8'));
  } catch (error) {
    throw new Error(`storyboard 解析失败：${args.file} — ${error?.message || error}`);
  }

  const plan = buildPlan(board, {
    datasetPath: args.dataset || args.file,
    htmlPath: args.html || undefined,
  });

  const errors = validatePlan(plan);
  const dataErrors = validatePlanAgainst(board, plan);
  if (errors.length) throw new Error(`plan 不合法：\n  - ${errors.join('\n  - ')}`);
  if (dataErrors.length) throw new Error(`plan 与 storyboard 数据对不上：\n  - ${dataErrors.join('\n  - ')}`);

  const outAbs = resolve(args.out);
  mkdirSync(dirname(outAbs), { recursive: true });
  writeFileSync(outAbs, JSON.stringify(plan, null, 2) + '\n', 'utf8');

  const forms = plan.nodes.filter((n) => n.kind === 'entity');
  const page = plan.nodes.find((n) => n.kind === 'page');
  const total = forms.reduce((n, x) => n + (x.derived?.duration || 0), 0);
  const lines = [
    `✓ ${plan.nodes.length} 个节点（${forms.length} 个段卡 + 1 个报告页）→ ${args.out}`,
    `  dataset：${plan.dataset.name} → ${plan.dataset.path}`,
    `  段卡标题：${forms[0]?.title || '—'}${forms.length > 1 ? ` … ${forms[forms.length - 1].title}` : ''}`,
    `  总时长：${Math.round(total * 10) / 10}s（sum(derived.duration)）`,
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
