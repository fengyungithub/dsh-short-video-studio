#!/usr/bin/env node
// novel-script 自测：不调模型、不花额度，只验确定性逻辑。
// 原则与仓库里其他 skill 一致：每道质量门都要有击穿用例——
// 证明它真的会拦，不是一个永远为真的假测试。

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PARAMS,
  computeStats,
  gateReport,
  lineChars,
  paramsOf,
  renderHtml,
  renderMarkdown,
  sceneSeconds,
  seedFromOutline,
  slug,
  validateScript,
} from './novel-script.mjs';
import { buildPlan, validatePlan, validatePlanAgainst } from './plan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = JSON.parse(readFileSync(join(here, '../examples/渡口-script.json'), 'utf8'));
const OUTLINE = JSON.parse(readFileSync(join(here, '../references/test-fixtures/upstream/渡口-outline.json'), 'utf8'));
const ART = JSON.parse(readFileSync(join(here, '../references/test-fixtures/upstream/渡口-art.json'), 'utf8'));
const CAST = JSON.parse(readFileSync(join(here, '../references/test-fixtures/upstream/渡口-cast.json'), 'utf8'));
const CTX = { outline: OUTLINE, art: ART };

let passed = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  passed += 1;
}
function eq(actual, expected, label) {
  assert.equal(actual, expected, `${label} — 期望 ${expected}，实际 ${actual}`);
  passed += 1;
}
const clone = (x) => structuredClone(x);
const gate = (doc, id, ctx = {}) => gateReport(doc, ctx).find((g) => g.id === id);

/* ---------------- 时长引擎 ---------------- */

eq(lineChars('你好，世界。'), 6, '标点算时间——停顿也是时间');
eq(lineChars('  你 好  '), 2, '空白不算字符');
eq(lineChars(''), 0, '空串为零');
eq(lineChars(null), 0, 'null 不崩');

const sc = {
  flow: [
    { action: '雾漫上来。' },
    { speaker: 'C01', line: '一二三四五六七八九' }, // 9 字 → 2 秒
    { action: '船离岸。' },
  ],
};
const sec = sceneSeconds(sc);
eq(sec.action, 5, '两个动作节拍 × 2.5 秒');
eq(sec.dialogue, 2, '9 字 ÷ 4.5 字每秒 = 2 秒');
eq(sec.total, 7, '总时长 = 台词 + 动作');
eq(sceneSeconds({ flow: [] }).total, 0, '空节拍流为零秒');

eq(paramsOf({}).charsPerSecond, DEFAULT_PARAMS.charsPerSecond, '默认参数生效');
eq(paramsOf({ params: { charsPerSecond: 6 } }).charsPerSecond, 6, 'params 可覆盖语速');
eq(paramsOf({ params: { charsPerSecond: 6 } }).tolerance, DEFAULT_PARAMS.tolerance, '只覆盖给出的键');
eq(sceneSeconds(sc, { ...DEFAULT_PARAMS, charsPerSecond: 9 }).dialogue, 1, '语速参数参与计算');

/* ---------------- computeStats ---------------- */

const stats = computeStats(FIXTURE);
eq(stats.totals.episodes, 6, '样例全六集');
eq(stats.totals.scenes, 9, '样例九场');
eq(stats.totals.lines, 123, '样例台词句数');
ok(stats.totals.estSeconds > 600 && stats.totals.estSeconds < 750, '预估总时长在目标带附近');
eq(stats.totals.targetSeconds, 720, '目标秒数汇总');
ok(stats.episodes.every((e) => e.est >= 102 && e.est <= 138), '每一集都落在 ±15% 容差带内');
ok(stats.episodes[0].dialogueSeconds > 0 && stats.episodes[0].actionSeconds > 0, '台词与动作分开计秒');
eq(stats.sceneTable.length, 9, '场次总表九行');
eq(stats.sceneTable[0].sceneId, 'S02', '场次总表按出场顺序');
ok(stats.sceneTable[0].lineCount > 0, '场次表带台词句数');
eq(stats.castLines.length, 6, '台词本六个说话人（含画外音，含第 6 集才开口的更夫）');
ok(stats.castLines[0].count >= stats.castLines[stats.castLines.length - 1].count, '台词本按句数降序');
const voEntry = stats.castLines.find((c) => c.id === 'VO');
ok(voEntry, '画外音单独成组');
eq(voEntry.lines[0].ep, 1, '台词条目带集号');
ok(voEntry.lines[0].sceneId === 'S01', '台词条目带场景');

/* ---------------- 质量门：全绿基线 ---------------- */

ok(gateReport(FIXTURE, CTX).every((g) => g.ok), '样例带上游全部门通过');
ok(gateReport(FIXTURE).every((g) => g.ok), '不带上游也全部通过（对账门跳过）');
eq(gateReport(FIXTURE).length, 10, '十道门');

/* ---------------- 质量门：逐门击穿 ---------------- */

// duration — 写超
{
  const doc = clone(FIXTURE);
  for (let i = 0; i < 30; i++) doc.episodes[0].scenes[0].flow.push({ action: `加戏第 ${i} 拍。` });
  const g = gate(doc, 'duration');
  ok(!g.ok, '写超时长被拦');
  ok(g.detail.includes('超'), '超时报得出秒数');
}
// duration — 写欠
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes = [doc.episodes[0].scenes[0]];
  const g = gate(doc, 'duration');
  ok(!g.ok, '写欠时长被拦');
  ok(g.detail.includes('欠'), '欠时报得出秒数');
}
// duration — 容差可配
{
  const doc = clone(FIXTURE);
  doc.params = { tolerance: 0.01 };
  ok(!gate(doc, 'duration').ok, '容差收紧到 1% 后原样例不再达标');
}
// line-length
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow.push({ speaker: 'C03', line: '这句台词故意写得非常非常长，长到一口气根本读不完，纯粹为了击穿单句上限这道门而存在。' });
  const g = gate(doc, 'line-length');
  ok(!g.ok, '超长台词被拦');
  ok(g.detail.includes('字'), '报出字数');
}
// speaker
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow.push({ speaker: 'C99', line: '我不在这场里。' });
  ok(!gate(doc, 'speaker').ok, '不在本场的说话人被拦');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow.push({ speaker: 'VO', line: '画外音不受本场人物限制。' });
  ok(gate(doc, 'speaker').ok, 'VO 合法');
}
// hook-cliff
{
  const doc = clone(FIXTURE);
  doc.episodes[0].hook = ' ';
  ok(!gate(doc, 'hook-cliff').ok, '空钩子被拦');
}
{
  const doc = clone(FIXTURE);
  delete doc.episodes[0].cliff;
  ok(!gate(doc, 'hook-cliff').ok, '缺结尾悬念被拦');
}
// hook-open — 钩子必须在全集前 3 拍内兑现（认领机制）
{
  const doc = clone(FIXTURE);
  delete doc.episodes[0].hookBeat;
  const g = gate(doc, 'hook-open');
  ok(!g.ok, '缺 hookBeat 被拦');
  ok(g.detail.includes('hookBeat'), '报出缺的字段');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].hookBeat = [2, 1]; // 第 2 场第 1 拍 = 全集第 14 拍
  const g = gate(doc, 'hook-open');
  ok(!g.ok, '钩子落在第 14 拍被拦——冷开场是门不是建议');
  ok(g.detail.includes('第 14 拍'), '报出实际位置');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].hookBeat = [9, 9];
  ok(gate(doc, 'hook-open').detail.includes('不存在'), '指向不存在的节拍被拦');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].hookBeat = [2, 1];
  doc.params = { hookWindow: 20 };
  ok(gate(doc, 'hook-open').ok, '钩子窗口可按需放宽');
}
// has-action
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow = doc.episodes[0].scenes[0].flow.filter((b) => typeof b.line === 'string');
  const g = gate(doc, 'has-action');
  ok(!g.ok, '纯对白的场（广播剧）被拦');
  ok(g.detail.includes('S02'), '点名到场');
}
// action-prose
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow.push({ action: '老周说「坐稳了」，随即撑篙。' });
  ok(!gate(doc, 'action-prose').ok, '动作里混台词引号被拦');
}
// beats-claimed
{
  const doc = clone(FIXTURE);
  doc.episodes[0].beatsClaimed = [];
  ok(!gate(doc, 'beats-claimed', CTX).ok, '大纲爽点没认领被拦');
  ok(gate(doc, 'beats-claimed').ok, '没给大纲时本门跳过');
  ok(gate(doc, 'beats-claimed').detail.includes('跳过'), '跳过要明说，不静默');
}
// refs-characters
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].characters.push('C99');
  ok(!gate(doc, 'refs-characters', CTX).ok, '大纲里没有的角色被拦');
  ok(gate(doc, 'refs-characters').ok, '没给大纲时本门跳过');
}
// refs-scenes：场景 / 光照 / 道具三个方向都要拦
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].sceneId = 'S99';
  ok(!gate(doc, 'refs-scenes', CTX).ok, '不存在的场景被拦');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].lighting = '正午烈日';
  const g = gate(doc, 'refs-scenes', CTX);
  ok(!g.ok, '没登记过的光照状态被拦');
  ok(g.detail.includes('正午烈日'), '光照违规点得出名');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].props.push('P99');
  ok(!gate(doc, 'refs-scenes', CTX).ok, '不存在的道具被拦');
  ok(gate(doc, 'refs-scenes').ok, '没给美术设定时本门跳过');
}

/* ---------------- validateScript 结构检查 ---------------- */

eq(validateScript(FIXTURE, CTX).length, 0, '样例零违规');
ok(validateScript(null).length > 0, 'null 不崩');
ok(validateScript({}).some((p) => p.includes('source')), '缺 source 报出来');
ok(validateScript({ source: 'x', episodes: [] }).some((p) => p.includes('episodes')), '空 episodes 报出来');
{
  const doc = clone(FIXTURE);
  doc.episodes.push(clone(doc.episodes[0]));
  ok(validateScript(doc).some((p) => p.includes('重复')), '重复集号报出来');
}
{
  const doc = clone(FIXTURE);
  delete doc.episodes[0].targetSeconds;
  ok(validateScript(doc).some((p) => p.includes('targetSeconds')), '缺目标秒数报出来');
}
{
  const doc = clone(FIXTURE);
  delete doc.episodes[0].beatsClaimed;
  ok(validateScript(doc).some((p) => p.includes('beatsClaimed')), '缺爽点认领字段报出来');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].sceneId = '船舱';
  ok(validateScript(doc).some((p) => p.includes('S01 这种格式')), 'sceneId 格式报出来');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow = [];
  ok(validateScript(doc).some((p) => p.includes('节拍流为空')), '空节拍流报出来');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow.push({ action: '动作', line: '台词', speaker: 'C01' });
  ok(validateScript(doc).some((p) => p.includes('二选一')), '节拍不许既是动作又是台词');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow.push({ delivery: '只有语气' });
  ok(validateScript(doc).some((p) => p.includes('二选一')), '两头都不是也拦');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow.push({ speaker: 'C03', line: '   ' });
  ok(validateScript(doc).some((p) => p.includes('空台词')), '空台词报出来');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow.push({ line: '没有说话人。' });
  ok(validateScript(doc).some((p) => p.includes('speaker')), '台词缺说话人报出来');
}
{
  const doc = clone(FIXTURE);
  doc.episodes[0].scenes[0].flow.push({ action: '  ' });
  ok(validateScript(doc).some((p) => p.includes('空动作')), '空动作节拍报出来');
}
ok(validateScript(clone(FIXTURE)).length === 0, '不带上游校验也通过');

/* ---------------- seed ---------------- */

const seeded = seedFromOutline(OUTLINE);
eq(seeded.source, '渡口', 'seed 带书名');
eq(seeded.episodes.length, 6, 'seed 全六集');
eq(seeded.episodes[0].targetSeconds, 120, '目标秒数 = 每集分钟 × 60');
eq(seeded.episodes[0].hook, OUTLINE.episodes[0].hook, '钩子从大纲搬');
eq(seeded.episodes[0].cliff, OUTLINE.episodes[0].suspense, '悬念从大纲搬');
eq(seeded.episodes[0].beatsClaimed.join(','), '悬念钩', '第 1 集预填悬念钩');
eq(seeded.episodes[2].beatsClaimed.join(','), '身份揭破', '第 3 集预填身份揭破');
eq(seeded.episodes[1].beatsClaimed.length, 0, '没有爽点的集为空数组');
eq(seeded.episodes[0].scenes.length, 0, 'scenes 留空给模型写戏');
ok(seeded.episodes[0].seedNote.includes('S01'), 'seedNote 带候选场景');
ok(seeded.episodes[0].seedNote.includes(OUTLINE.episodes[0].synopsis.slice(0, 10)), 'seedNote 带梗概');
eq(seedFromOutline(OUTLINE, [3, 5]).episodes.map((e) => e.ep).join(','), '3,4,5', '--eps 区间过滤');
eq(seedFromOutline(OUTLINE, [2, 2]).episodes.length, 1, '单集区间');
eq(seedFromOutline({}).episodes.length, 0, '空大纲不崩');
eq(seedFromOutline({ params: {} }).episodes.length, 0, '缺分钟数用默认值不崩');

/* ---------------- slug ---------------- */

eq(slug('渡口'), '渡口', '中文原样');
eq(slug('a b/c'), 'a-b-c', '空格斜杠转短横');
eq(slug('  '), 'script', '空名兜底');

/* ---------------- render markdown ---------------- */

const md = renderMarkdown(FIXTURE, CTX);
ok(md.includes('# 渡口 · 剧本（第 1–6 集）'), 'md 标题带集数区间');
ok(md.includes('第 1 场 · 渡口栈桥（浓雾清晨）'), 'md 场头显示场景名与光照');
ok(md.includes('**老周**'), 'md 说话人显示名字不是 ID');
ok(md.includes('**画外音**'), 'md 里 VO 显示成画外音');
ok(md.includes('场次总表'), 'md 带场次总表');
ok(md.includes('台词本'), 'md 带台词本');
ok(md.includes('第 1 场第 1 拍兑现'), 'md 钩子行带认领位置');
const mdBare = renderMarkdown(FIXTURE);
ok(mdBare.includes('**C03**'), '不给上游时退回裸 ID');
ok(mdBare.includes('S02'), '场景同样退回 ID');

/* ---------------- render html ---------------- */

const html = renderHtml(FIXTURE, CTX);
ok(html.includes('<!doctype html>'), 'html 完整文档');
ok(!/src="http|href="http|@import|url\(http/.test(html), '零外部资源');
ok(html.includes('时长仪表'), '01 时长仪表');
ok(html.includes('分集剧本'), '02 分集剧本');
ok(html.includes('场次总表'), '03 场次总表');
ok(html.includes('台词本'), '04 台词本');
ok(html.includes('质量门'), '05 质量门');
ok(html.includes('✓ 质量门 10 / 10'), '页眉徽章全绿');
ok(html.includes('class="band"'), '时长条带目标区间');
ok(html.includes('导出 JSON'), '导出按钮在');
ok(html.includes('id="script-data"'), '数据内嵌');
ok(html.includes('渡口-script.json'), '导出文件名');
ok(html.includes('data-copy'), '复制按钮在');
ok(html.includes('复制全部台词'), '台词本整组复制');
ok(html.includes('@media print'), '打印样式在');
ok(html.includes('prefers-reduced-motion'), '动效可关');
ok(html.includes('class="eps"'), '分集剧本一排两集网格');
ok(html.includes('class="scenes clip"'), '场次区默认最多 300px 截断');
ok(html.includes('展开全部场次'), '每集自带展开与收起按钮');
ok(html.includes('class="casts"'), '台词本一排两个网格');
ok(html.includes('max-height:186px'), '台词列表六行高，纵向滚动');
{
  const solo = renderHtml({ source: '渡口', episodes: [clone(FIXTURE.episodes[0])] }, CTX);
  ok(solo.includes('eps solo'), '单集单列，不留空半栏');
  ok(solo.includes('剧本（第 1 集）'), '单集标题不带区间');
}
ok(html.includes('老周'), 'html 里 ID 换成名字');
ok(html.includes('晨雾'), '光照 chips 在');
ok(html.includes('第 1 场第 1 拍兑现'), '钩子行带认领徽章');
ok(html.includes('act-line hooked'), '认领的节拍在正文里高亮');
ok(!html.includes('音色提示词'), '不给 --cast 就没有音色按钮——不猜');
{
  const withCast = renderHtml(FIXTURE, { ...CTX, cast: CAST });
  ok(withCast.includes('音色提示词'), '给了 --cast 台词本带音色提示词按钮');
  // 从 cast 里取，别硬编样例内容——样例的音色提示词改过形态，
  // 写死字符串的断言会跟着挂，而且它验的本来就不是「内容长什么样」
  const anyPrompt = CAST.characters.find((c) => c?.voice?.prompt)?.voice?.prompt ?? '';
  ok(anyPrompt.length > 0, '样例 cast 里有音色提示词');
  // html 里字符是转义过的，取一段不含特殊字符的片段来比对
  const frag = anyPrompt.split(',')[0].trim();
  ok(frag.length > 5 && withCast.includes(frag), '音色提示词是 cast 的 voice.prompt 原文');
}
ok(html.includes('lang="zh"'), '默认报告 html lang 是 zh');

/* ---------------- render — 英文界面 ---------------- */

{
  const en = renderHtml(FIXTURE, { ...CTX, lang: 'en' });
  ok(en.includes('lang="en"'), 'en 报告的 html lang 属性正确');
  ok(en.includes('Export JSON'), 'en 导出按钮标签');
  ok(en.includes('Quality gates 10 / 10'), 'en 页眉徽章全绿');
  ok(en.includes('Line book'), 'en 台词本标题');
  ok(en.includes('Duration gauge'), 'en 时长仪表标题');
  ok(!en.includes('导出 JSON'), 'en 报告不含中文导出标签');
  ok(!en.includes('质量门'), 'en 报告不含中文质量门标签');
  ok(!en.includes('台词本'), 'en 报告不含中文台词本标签');
}
{
  const mdEn = renderMarkdown(FIXTURE, { ...CTX, lang: 'en' });
  ok(mdEn.includes('## Episode 1'), 'en md 分集标题是英文');
  ok(mdEn.includes('## Line book'), 'en md 台词本标题是英文');
}
{
  const doc = clone(FIXTURE);
  doc.lang = 'en';
  ok(renderMarkdown(doc, CTX).includes('## Episode 1'), 'script.json 顶层 lang 字段生效');
  ok(renderMarkdown(doc, { ...CTX, lang: 'zh' }).includes('## 第 1 集'), '--lang 优先于 JSON 的 lang 字段');
}
{
  let threw = false;
  try { renderHtml(FIXTURE, { ...CTX, lang: 'fr' }); } catch { threw = true; }
  ok(threw, '非内置语言直接抛错，不静默回退');
}

// 病灶横幅
{
  const doc = clone(FIXTURE);
  doc.episodes[1].hook = ''; // 击穿 hook-cliff 门
  const h = renderHtml(doc, CTX);
  ok(h.includes('class="galert"'), '有门未过时页顶挂病灶横幅');
  ok(h.includes('gatepill fail'), '徽章翻红');
}

// XSS：模型数据全部过 esc
{
  const doc = clone(FIXTURE);
  doc.source = '<script>alert(1)</script>';
  doc.episodes[0].scenes[0].flow.push({ speaker: 'C03', line: '<img src=x onerror=alert(1)>' });
  const h = renderHtml(doc);
  ok(!h.includes('<script>alert(1)</script>'), '标题被转义');
  ok(!h.includes('<img src=x'), '台词被转义');
  ok(h.includes('\\u003c'), '内嵌 JSON 的 < 转成 \\u003c，防 </script 截断');
}

// 质量门面板是报告的一部分：英文界面下门标签也要翻译（阈值由门自己算，原样保留）
{
  const gateEn = renderHtml(FIXTURE, { ...CTX, lang: 'en' });
  ok(gateEn.includes('Episode duration within'), 'EN 报告的质量门标签翻译且阈值原样保留');
  ok(!gateEn.includes('每集时长在目标'), 'EN 报告不再出现中文门标签');
}

/* ---------------- 画布投影计划（plan.mjs） ---------------- */
/*
 * plan 是「skill 产 plan、插件只 apply」那一半的产物：确定性、可快照。
 * 这里对账三件事——节点数/粒度、字段值与派生、校验器真的会拦。
 */
{
  const opts = { datasetPath: 'work/渡口-script.json' };
  const plan = buildPlan(FIXTURE, opts);
  const forms = plan.nodes.filter((n) => n.kind === 'record');
  const pages = plan.nodes.filter((n) => n.kind === 'page');
  const sceneCount = FIXTURE.episodes.reduce((n, ep) => n + ep.scenes.length, 0);

  eq(plan.schemaVersion, 1, 'plan schemaVersion 是 1');
  eq(plan.skill, 'novel-script', 'plan 声明 skill 名');
  eq(plan.dataset.name, 'script', 'plan 数据集名是 script');
  eq(plan.dataset.path, 'work/渡口-script.json', 'plan 数据集路径原样透传（正斜杠）');
  eq(plan.groupOrder.join(','), '④ 剧本,④ 剧本报告', 'plan 声明分组顺序');
  eq(sceneCount, 9, '样例九场');
  eq(plan.nodes.length, sceneCount + 1, '节点数 = 场数 + 1 个报告页');
  eq(forms.length, 9, '每场一个 record 节点（不拆节拍）');
  eq(pages.length, 1, 'page 节点恰好一个——找不到 HTML 也不许丢');
  eq(new Set(plan.nodes.map((n) => n.key)).size, plan.nodes.length, 'plan 的 key 全唯一');

  const first = forms[0];
  eq(first.key, 'script:episodes[0].scenes[0]', '场次卡 key 用数组下标');
  eq(first.title, 'EP01-S1 S02', '场次卡标题 = 集号 + 集内 S 序号 + sceneId');
  eq(first.group, '④ 剧本', '场次卡分组');
  eq(first.layout, 'default', '场次卡布局是 default');
  eq(first.source.path, 'episodes[0].scenes[0]', '场次卡 source 坐标指向该场');
  eq(first.fields.map((f) => f.key).join(','), 'flow,lighting,characters,props,beats', '字段齐全且有序');

  const scene0 = FIXTURE.episodes[0].scenes[0];
  const flowField = first.fields.find((f) => f.key === 'flow');
  eq(flowField.type, 'json', 'flow 是 json 字段（数组的过渡编辑形态）');
  eq(flowField.editable, true, 'flow 可编辑');
  eq(flowField.rows, 18, 'flow 编辑框 18 行');
  eq(flowField.path, 'flow', 'flow 字段 path 指向该场 flow');
  ok(Array.isArray(first.values.flow), 'values.flow 原样是数组');
  eq(first.values.flow.length, scene0.flow.length, 'values.flow 与数据同长');
  eq(first.values.lighting, scene0.lighting, 'values.lighting 取自该场');
  eq(first.derived.beats, scene0.flow.length, 'derived.beats = flow.length');
  eq(first.fields.find((f) => f.key === 'beats').derive, 'flow.length', 'beats 的 derive 表达式固定');

  const castField = first.fields.find((f) => f.key === 'characters');
  eq(castField.type, 'list', '人物是只读列表字段');
  eq(castField.editable, false, '人物列表不可编辑（改去 JSON）');
  eq(castField.item.title, '{{index}}', '人物列表行标题模板');
  eq(castField.item.body, '{{value}}', '人物列表行正文模板');
  eq(first.fields.find((f) => f.key === 'props').item.body, '{{value}}', '道具列表行正文模板');

  // lighting 是可选字段：ep6 第二场没有写光照，就不声明它——
  // 否则 canvas_apply 会在「字段路径取不到：缺键 lighting」上直接失败。
  const noLight = forms.find((n) => n.key === 'script:episodes[5].scenes[1]');
  ok(!noLight.fields.some((f) => f.key === 'lighting'), '没有光照的场不声明 lighting 字段（apply 才不会失败）');
  ok(!('lighting' in noLight.values), '没有光照的场 values 里也没有 lighting');
  eq(forms.filter((n) => n.fields.some((f) => f.key === 'lighting')).length, 8, '样例 8 场有光照、各自声明 lighting');

  // S 序号用集内下标 + 1，不是全局 sceneSeq
  eq(forms[1].title, 'EP01-S2 S01', '同集第二场 S 序号是 2');
  eq(forms[2].title, 'EP02-S1 S01', '跨集回到 S1（不累计全局场号）');
  eq(forms[5].title, 'EP05-S1 S03', '集内第一场 = S1，即使 sceneId 是 S03');
  eq(forms[6].title, 'EP05-S2 S01', '同集第二场 = S2');
  eq(forms[forms.length - 1].title, 'EP06-S2 S02', '最后一集第二场');
  eq(forms.reduce((n, x) => n + x.derived.beats, 0), 210, '全场节拍总数 210（样例基准）');
  eq(first.meta.scene, 1, 'meta 带集内场次序号');
  eq(first.meta.sceneId, 'S02', 'meta 带 sceneId');

  // page：默认留 globs，--html 时写 page.file
  const last = plan.nodes[plan.nodes.length - 1];
  eq(last.key, 'script:page', '报告节点 key 固定');
  eq(last.title, '④ 剧本报告', '报告节点标题');
  eq(last.group, '④ 剧本报告', '报告节点单独分组');
  ok(Array.isArray(last.page.globs), '不给 --html 时保留 globs');
  eq(last.page.globs.join('|'), '*script*-report.html|reports/script.html', '报告 globs 固定');
  eq(last.page.height, 1100, '报告页高度');
  eq(last.page.optional, true, 'Step 2 的 page 是 optional（报告还没生成也能投影场次卡）');
  const withHtml = buildPlan(FIXTURE, { ...opts, htmlPath: 'work/script-report.html' });
  const lastHtml = withHtml.nodes[withHtml.nodes.length - 1];
  eq(lastHtml.page.file, 'work/script-report.html', '给了 --html 时写 page.file');
  eq(lastHtml.page.optional, undefined, '给了 --html 后 page 不再是 optional（缺文件即硬错误）');

  // 校验器：干净 plan 无错，坏 plan 逐项拦得住
  eq(validatePlan(plan).length, 0, '样例 plan 校验通过');
  eq(validatePlanAgainst(FIXTURE, plan).length, 0, '样例 plan 与 script 数据对账通过');

  const badLight = clone(plan);
  const bl = badLight.nodes.find((n) => n.key === 'script:episodes[5].scenes[1]');
  bl.fields.splice(1, 0, { key: 'lighting', label: '光照', type: 'text', path: 'lighting', editable: true });
  bl.values.lighting = '';
  ok(validatePlanAgainst(FIXTURE, badLight).some((e) => e.includes('lighting')), '数据里没有 lighting 却声明该字段 → 数据对账拦');

  const dropped = clone(plan);
  const d0 = dropped.nodes[0];
  d0.fields = d0.fields.filter((f) => f.key !== 'flow');
  delete d0.values.flow;
  ok(validatePlanAgainst(FIXTURE, dropped).some((e) => e.includes('漏声明字段 flow')), '数据里有 flow 却没声明 → 数据对账拦');

  const badBeats = clone(plan);
  badBeats.nodes[0].derived.beats = 999;
  ok(validatePlanAgainst(FIXTURE, badBeats).some((e) => e.includes('不一致')), '派生节拍数与 flow.length 对不上 → 数据对账拦');

  const badTitle = clone(plan);
  badTitle.nodes[6].title = 'EP05-S6 S01'; // 用全局 sceneSeq 的典型错误
  ok(validatePlanAgainst(FIXTURE, badTitle).some((e) => e.includes('标题')), '标题用全局场号 → 数据对账拦（S 序号必须是集内下标 + 1）');

  const badFlow = clone(plan);
  badFlow.nodes[0].values.flow = [];
  ok(validatePlanAgainst(FIXTURE, badFlow).some((e) => e.includes('values.flow')), 'values.flow 与数据不一致 → 数据对账拦');

  const shortPlan = clone(plan);
  shortPlan.nodes = shortPlan.nodes.filter((n) => n.key !== 'script:episodes[3].scenes[0]');
  ok(validatePlanAgainst(FIXTURE, shortPlan).some((e) => e.includes('场次卡数')), '少一个场次卡 → 数据对账拦');

  const dup = clone(plan);
  dup.nodes[1].key = dup.nodes[0].key;
  ok(validatePlan(dup).some((e) => e.includes('key 重复')), '校验器拦重复 key');

  const missing = clone(plan);
  missing.nodes[0].fields = missing.nodes[0].fields.filter((f) => f.key !== 'flow');
  delete missing.nodes[0].values.flow;
  ok(validatePlan(missing).some((e) => e.includes('缺 flow')), '校验器拦缺 flow 字段');

  const badKind = clone(plan);
  badKind.nodes[0].kind = 'text';
  ok(validatePlan(badKind).some((e) => e.includes('kind 不支持')), '校验器拦非 record/page 的 kind');

  const badType = clone(plan);
  badType.nodes[0].fields[0].type = 'textarea';
  ok(validatePlan(badType).some((e) => e.includes('字段类型不支持')), '校验器拦插件不认的字段类型');

  const badValueKeys = clone(plan);
  badValueKeys.nodes[0].values.beats = 13;
  ok(validatePlan(badValueKeys).some((e) => e.includes('values 键')), '校验器拦 values 混入派生字段');

  const badBeatsType = clone(plan);
  badBeatsType.nodes[0].derived.beats = '13';
  ok(validatePlan(badBeatsType).some((e) => e.includes('derived.beats')), '校验器拦非整数节拍数');

  const noPage = clone(plan);
  noPage.nodes = noPage.nodes.filter((n) => n.kind !== 'page');
  ok(validatePlan(noPage).some((e) => e.includes('page 节点必须恰好 1 个')), '校验器拦缺报告页');

  // 孤立报告页（一个场都没有）也要拦——空 plan 不许投影
  const onlyPage = buildPlan({ episodes: [] }, opts);
  ok(validatePlan(onlyPage).some((e) => e.includes('没有任何 record 节点')), '没有场次卡 → 校验器拦');

  // 兜底：场没有 sceneId 时标题退化成 S+集内序号；没有 flow 不崩
  const bare = buildPlan({ episodes: [{ ep: 2, scenes: [{}, {}] }] }, opts);
  eq(bare.nodes[0].title, 'EP02-S1 S01', '没有 sceneId 时标题兜底 EP02-S1 S01');
  eq(bare.nodes[1].title, 'EP02-S2 S02', '兜底按集内场序号递增');
  eq(bare.nodes[0].derived.beats, 0, '没有 flow 时节拍数为 0（不崩）');
  eq(bare.nodes[0].fields.map((f) => f.key).join(','), 'flow,characters,beats', '必填字段无条件声明；可省略的 lighting/props 没数据就不声明');
  const noCast = { episodes: [{ ep: 2, scenes: [{ flow: [] }] }] };
  ok(validatePlanAgainst(noCast, buildPlan(noCast, opts)).some((e) => e.includes('characters')), '数据里缺必填 characters → 数据对账拦（apply 会硬失败的那一类）');

  const throwsMsg = (fn) => { try { fn(); return ''; } catch (e) { return String(e?.message || e); } };
  ok(throwsMsg(() => buildPlan(null, opts)).includes('必须是 JSON 对象'), '非对象 script 抛错');
  ok(throwsMsg(() => buildPlan({}, opts)).includes('缺 episodes'), '缺 episodes 抛错');
  ok(throwsMsg(() => buildPlan({ episodes: [] }, {})).includes('dataset.path'), '缺 datasetPath 抛错');
}

console.log(`✓ ${passed} 项自测全部通过`);
