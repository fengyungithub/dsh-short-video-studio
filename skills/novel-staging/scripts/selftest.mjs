#!/usr/bin/env node
// 自测：覆盖 novel-staging.mjs 里所有确定性逻辑。
// 不调用任何模型，不花额度，跑一次 < 1 秒。
//   node scripts/selftest.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ITEM_RANGE,
  MIN_APART,
  blockingLines,
  buildReport,
  defaultFacing,
  firstBeatOfScene,
  gateReport,
  moveTo,
  nearestPlace,
  parseEps,
  placePoint,
  placePoints,
  placeSentence,
  renderHtml,
  renderMarkdown,
  sceneProblems,
  seedFromScript,
  slug,
  stagingBlocking,
  stagingCore,
  validateStaging,
} from './novel-staging.mjs';
import {
  buildPlan,
  deepEqual,
  sceneNumbers,
  PAGE_KEY,
  stagingTitle,
  validatePlan,
  validatePlanAgainst,
} from './plan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p) => JSON.parse(readFileSync(join(here, '..', ...p), 'utf8'));
const FIXTURE = read('examples', '渡口-staging.json');
const SCRIPT = read('references', 'test-fixtures', 'upstream', '渡口-script.json');
const ART = read('references', 'test-fixtures', 'upstream', '渡口-art.json');
const OUTLINE = read('references', 'test-fixtures', 'upstream', '渡口-outline.json');

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  passed++;
}
function eq(actual, expected, msg) {
  assert.deepStrictEqual(actual, expected, `${msg} — 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  passed++;
}
const clone = () => JSON.parse(JSON.stringify(FIXTURE));
const gate = (d, id, opts = {}) => gateReport(d, opts).find((g) => g.id === id);
function throws(fn, msg) {
  assert.throws(fn);
  passed++;
  void msg;
}
const near = (a, b) => Math.abs(a - b) < 1e-9;

/* ---------------- 平面几何 ---------------- */

const TABLE = { name: '长餐桌', alt: 'long table', plan: [0.3, 0.3, 0.7, 0.6], on: false };
const CHAIR = { name: '主位太师椅', alt: 'armchair', plan: [0.45, 0.1, 0.55, 0.2], on: true };
const ROUND = { name: '红木圆桌', alt: 'round table', plan: [0.3, 0.3, 0.7, 0.7], on: false };
{
  const n = placePoint(TABLE, 'north', 0);
  ok(near(n.x, 0.3) && near(n.y, 0.26), '北侧 along 0 在桌子西北角外一点');
  const e = placePoint(TABLE, 'east', 1);
  ok(near(e.x, 0.74) && near(e.y, 0.6), '东侧 along 1 在东南角外一点（东西两侧沿南北排）');
  const s = placePoint(TABLE, 'south', 0.5);
  ok(near(s.x, 0.5) && near(s.y, 0.64), '南侧中段在南边正中外一点');
  const on = placePoint(CHAIR, 'on', 0.3);
  ok(near(on.x, 0.5) && near(on.y, 0.15), '在东西上面：放在它中间，along 不起作用');
  const r = placePoint(ROUND, 'south', 0.5);
  ok(near(r.x, 0.5) && r.y > 0.7, '圆的东西：南侧中段在圆周正下方外面');
  const edge = placePoint({ name: '贴墙柜', plan: [0, 0, 0.1, 0.1], on: false }, 'west', 0.5);
  ok(edge.x === 0, '平面外的点收回到 0–1 里面');
}
{
  const pts = placePoints([
    { id: 'A', present: true, item: '主位太师椅', side: 'on', along: 0.5 },
    { id: 'B', present: true, item: '主位太师椅', side: 'on', along: 0.5 },
    { id: 'C', present: false, item: null },
    { id: 'D', present: true, item: '不存在的东西', side: 'north', along: 0.5 },
  ], [TABLE, CHAIR]);
  ok(pts.has('A') && pts.has('B') && !pts.has('C') && !pts.has('D'), '只给在场、东西认得出来的人算点');
  ok(pts.get('A').x !== pts.get('B').x, '两个人在同一件东西上并排，不叠在一点');
}
{
  eq(nearestPlace({ x: 0.5, y: 0.15 }, [TABLE, CHAIR]), { item: '主位太师椅', side: 'on', along: 0.5 }, '松在能坐的东西里面：坐在它上面');
  const t = nearestPlace({ x: 0.75, y: 0.36 }, [TABLE, CHAIR]);
  ok(t.item === '长餐桌' && t.side === 'east' && near(t.along, 0.2), '松在桌子东边：东侧，沿南北量出 along');
  const inside = nearestPlace({ x: 0.5, y: 0.32 }, [TABLE]);
  ok(inside.item === '长餐桌' && inside.side === 'north', '松在桌面上：落到最近的那条边');
  const r = nearestPlace({ x: 0.5, y: 0.8 }, [ROUND]);
  ok(r.item === '红木圆桌' && r.side === 'south' && Math.abs(r.along - 0.5) < 0.01, '圆桌正下方：南侧中段');
  eq(nearestPlace({ x: 0.5, y: 0.5 }, []), null, '没有东西就没有落点');
}
{
  eq(defaultFacing('east', TABLE), 'west', '在东侧面朝西');
  eq(defaultFacing('north', TABLE), 'south', '在北侧面朝南');
  eq(defaultFacing('on', { plan: [0, 0.4, 0.1, 0.6] }), 'east', '在靠西墙的东西上面：面朝东（房间）');
  eq(defaultFacing('on', CHAIR), 'south', '在中间的东西上面：面朝南');
}
{
  const absent = { id: 'C01', name: '江小白', present: false, item: null, side: null, along: null, posture: null, facing: null };
  const m = moveTo(absent, { item: '长餐桌', side: 'east', along: 0.333 }, [TABLE]);
  ok(m.present && m.posture === 'stand' && m.facing === 'west' && m.along === 0.33, '从托盘拖进来：在场、站着、面朝那件东西，along 取两位');
  const sat = moveTo(m, { item: '主位太师椅', side: 'on', along: 0.5 }, [TABLE, CHAIR]);
  ok(sat.posture === 'sit' && sat.along === 0.5, '拖到能坐的东西上：坐下');
  const turned = { ...m, facing: 'north' };
  eq(moveTo(turned, { item: '长餐桌', side: 'east', along: 0.8 }, [TABLE]).facing, 'north', '同一侧挪一挪：朝向照旧');
  eq(moveTo(turned, { item: '长餐桌', side: 'west', along: 0.8 }, [TABLE]).facing, 'east', '换了一侧：转过去面朝它');
}

/* ---------------- 走位句 ---------------- */

{
  const p = { id: 'C04', name: '胡二爷', present: true, item: '第三排坐板', side: 'on', along: 0.5, posture: 'sit', facing: 'north' };
  eq(placeSentence(p, 'zh'), '胡二爷坐在第三排坐板上，面朝北', '在东西上面的说法');
  eq(placeSentence(p, 'en', undefined, 'third bench row'), '胡二爷 sits on the third bench row, facing north', '英文说法用另一种语言的名字');
  eq(placeSentence({ ...p, present: false }, 'zh'), null, '不在场的人没有句子');
  const a = { id: 'A', name: '萧海龙', present: true, item: '长餐桌', side: 'east', along: 0.1, posture: 'sit', facing: 'west' };
  const b = { id: 'B', name: '萧初然', present: true, item: '长餐桌', side: 'east', along: 0.2, posture: 'sit', facing: 'west' };
  const s = stagingBlocking({ places: [a, b], extras: 0, extrasWhere: null }, 'zh');
  ok(s.startsWith('萧海龙坐在长餐桌东侧靠北，面朝西；萧初然坐在长餐桌东侧靠北、萧海龙南侧，面朝西'), '同一侧落在同一段：说清谁挨着谁');
  ok(s.endsWith('其余座位空着，没有其他人。'), '没有群演：明说没有别人');
  ok(stagingBlocking({ places: [a], extras: 3, extrasWhere: '长桌西侧南端' }, 'zh').includes('另有 3 名群演在长桌西侧南端，只作背景'), '有群演：几个、在哪');
  eq(stagingBlocking({ places: [{ ...a, present: false, item: null }], extras: 0 }, 'zh'), null, '开场没人在场：没有走位句');
}
{
  const lines = blockingLines(FIXTURE, 'en');
  ok(lines[0].blocking.includes('earth bank at the shore'), '英文走位句用认图时写的 alt');
  eq(lines.length, FIXTURE.scenes.length, '每一场一句');
}

/* ---------------- seed ---------------- */

{
  const d = seedFromScript(SCRIPT, { art: ART, outline: OUTLINE });
  eq(d.locations.map((l) => l.sceneId), ['S02', 'S01', 'S03'], '地点按第一次出现的顺序');
  eq(d.locations[0].name, '渡口栈桥', '给了 art.json 地点带名字');
  eq(d.scenes.length, 9, '九场');
  eq(d.scenes[1].cast.map((c) => c.name), ['沈知微', '陆行远', '老周', '胡二爷'], '给了 outline.json 人物带名字');
  ok(d.scenes.every((s) => s.places.length === s.cast.length && s.places.every((p) => p.present === null)), '每个出场人物一条，在不在场留给模型定');
  eq(d.scenes[0].lighting, '浓雾清晨', '剧本的光照时段搬过来');
  eq(seedFromScript(SCRIPT).scenes[0].cast[0].name, 'C01', '没给 outline.json：先用编号');
  eq(seedFromScript(SCRIPT, { eps: parseEps('5-6') }).scenes.map((s) => s.ep), [5, 5, 6, 6], '--eps 只取这几集');
  eq([...parseEps('1,3-4')], [1, 3, 4], '集号写法：逗号和连字符');
  const fresh = seedFromScript(SCRIPT, { art: ART, outline: OUTLINE });
  ok(!gate(fresh, 'items-read').ok && !gate(fresh, 'present-set').ok && !gate(fresh, 'extras').ok, '骨架本身过不了门：认图、在不在场、群演都还没定');
}

/* ---------------- 质量门 ---------------- */

{
  const opts = { script: SCRIPT, art: ART };
  const gates = gateReport(FIXTURE, opts);
  eq(gates.length, 10, '十道门（原 8 道 + enterAt + 空间物对账）');
  ok(gates.every((g) => g.ok), '自带样例全部通过（对着样例剧本和美术）');
  eq(validateStaging(FIXTURE, opts), [], '样例没有违规');
  ok(gate(FIXTURE, 'cast-complete').detail.includes('未提供 script.json'), '没给剧本：明说没跟剧本核对');
}
{
  const d = clone();
  d.locations[0].items = [];
  ok(!gate(d, 'items-read').ok, '没认图：items-read 不过');
  const d2 = clone();
  d2.locations[2].items = d2.locations[2].items.slice(0, ITEM_RANGE[0] - 1);
  ok(!gate(d2, 'items-read').ok, `少于 ${ITEM_RANGE[0]} 件：items-read 不过`);
  const d3 = clone();
  d3.locations[0].readFrom = null;
  ok(!gate(d3, 'items-read').ok, '没写 readFrom：算没认图');
}
{
  const d = clone();
  d.locations[0].items[1].name = d.locations[0].items[0].name;
  ok(!gate(d, 'item-shape').ok, '名字重复：item-shape 不过');
  const d2 = clone();
  d2.locations[0].items[0].plan = [0.5, 0.2, 0.4, 0.3];
  ok(!gate(d2, 'item-shape').ok, 'plan 右小于左：item-shape 不过');
  const d3 = clone();
  d3.locations[0].readFrom = 'picture';
  ok(!gate(d3, 'item-shape').ok, '按图认的却没有 box：item-shape 不过');
  d3.locations[0].items.forEach((i) => { i.box = [0.1, 0.1, 0.2, 0.2]; });
  ok(gate(d3, 'item-shape').ok, '补上 box 就过');
  const d4 = clone();
  d4.locations[0].items[0].on = 'yes';
  ok(!gate(d4, 'item-shape').ok, 'on 不是布尔：item-shape 不过');
}
{
  const d = clone();
  d.scenes[0].sceneId = 'S09';
  ok(!gate(d, 'location-ref').ok, '这一场的地点没有认图结果：location-ref 不过');
  const art = JSON.parse(JSON.stringify(ART));
  art.scenes = art.scenes.filter((s) => s.id !== 'S03');
  ok(!gate(FIXTURE, 'location-ref', { art }).ok, '地点不在 art.json 里：location-ref 不过');
}
{
  const d = clone();
  d.scenes[1].places.pop();
  ok(!gate(d, 'cast-complete').ok, '少一个人：cast-complete 不过');
  const d2 = clone();
  d2.scenes[1].places.push({ ...d2.scenes[1].places[0], id: 'C09', name: '路人' });
  ok(!gate(d2, 'cast-complete').ok, '多一个出场人物表以外的人：cast-complete 不过');
  const d3 = clone();
  d3.scenes[1].places.push({ ...d3.scenes[1].places[1] });
  ok(!gate(d3, 'cast-complete').ok, '同一个人两条：cast-complete 不过');
  const script = JSON.parse(JSON.stringify(SCRIPT));
  script.episodes[0].scenes[0].characters.push('C02');
  ok(!gate(FIXTURE, 'cast-complete', { script }).ok, '出场人物跟剧本不一致：cast-complete 不过');
}
{
  const d = clone();
  d.scenes[2].places[0].present = null;
  ok(!gate(d, 'present-set').ok, '没定在不在场：present-set 不过');
  const d2 = clone();
  d2.scenes[2].places = d2.scenes[2].places.map((p) => ({ ...p, present: false, item: null, side: null, along: null }));
  ok(!gate(d2, 'present-set').ok, '开场一个人都不在：present-set 不过');
}
{
  const breakIt = (change) => {
    const d = clone();
    Object.assign(d.scenes[2].places[0], change);
    return gate(d, 'place-valid').ok;
  };
  ok(!breakIt({ item: '屏风' }), '站在认图里没有的东西旁：place-valid 不过');
  ok(!breakIt({ side: 'up' }), 'side 写错：place-valid 不过');
  ok(!breakIt({ item: '西侧舱壁', side: 'on' }), '写了在不能坐不能站的东西上：place-valid 不过');
  ok(!breakIt({ item: '西侧舱壁', side: 'east', along: 1.5 }), 'along 超出 0–1：place-valid 不过');
  ok(breakIt({ item: '西侧舱壁', side: 'east', along: 0.4, posture: 'stand', facing: 'east' }), '站在舱壁东侧：合法');
  ok(!breakIt({ posture: 'lie' }), 'posture 写错：place-valid 不过');
  ok(!breakIt({ facing: 'up' }), 'facing 写错：place-valid 不过');
  const d = clone();
  d.scenes[1].places[0].item = '第一排坐板';
  ok(!gate(d, 'place-valid').ok, '不在场的人写了 item：place-valid 不过');
}
{
  const d = clone();
  const [a, b] = d.scenes[2].places;
  Object.assign(a, { item: '西侧舱壁', side: 'east', along: 0.5, posture: 'stand', facing: 'east' });
  Object.assign(b, { item: '西侧舱壁', side: 'east', along: 0.5 + MIN_APART / 2, posture: 'stand', facing: 'east' });
  ok(!gate(d, 'no-overlap').ok, '同一侧挨得太近：no-overlap 不过');
  b.along = 0.5 + MIN_APART * 1.5;
  ok(gate(d, 'no-overlap').ok, '拉开就过');
  Object.assign(b, { item: '第一排坐板', side: 'on', along: 0.5 });
  Object.assign(a, { item: '第一排坐板', side: 'on', along: 0.5, posture: 'sit' });
  ok(gate(d, 'no-overlap').ok, '几个人坐在同一条坐板上不算叠：并排画开');
}
{
  const d = clone();
  d.scenes[0].extras = null;
  ok(!gate(d, 'extras').ok, '群演人数没写：extras 不过');
  const d2 = clone();
  d2.scenes[0].extras = 2;
  ok(!gate(d2, 'extras').ok, '有群演没写在哪：extras 不过');
  d2.scenes[0].extrasWhere = '岸端土坡西头';
  ok(gate(d2, 'extras').ok, '写了在哪就过');
  const d3 = clone();
  d3.scenes[0].extrasWhere = '岸端土坡';
  ok(!gate(d3, 'extras').ok, '没有群演却写了在哪：extras 不过');
}
{
  const d = clone();
  d.scenes[0].places[0].item = '屏风';
  const problems = validateStaging(d);
  ok(problems.length === 1 && problems[0].startsWith('第 1 集第 1 场：沈知微'), 'validate 每条带上场次和人');
  const live = sceneProblems(d.scenes[0], d.locations[0], 'en');
  ok(live[0].text.includes('is not one of the things'), '报告页面上的检查有英文说法');
}


/* ---------------- 空间一致性：enterAt / space-items ---------------- */

{
  // 草稿（readFrom=prompt）时编项只提示，不拦
  const g = gate(FIXTURE, 'space-items', { script: SCRIPT, art: ART });
  ok(g.ok, '没有场景图时，编项门只提示不拦（草稿）');
  ok(g.detail.includes('草稿提示'), '草稿提示写进门的 detail');
}
{
  // 按图认的：编项必须硬拦
  const d = clone();
  for (const loc of d.locations) if (loc.readFrom === 'picture') loc.readFrom = 'picture';
  d.locations[0].readFrom = 'picture';
  const art = JSON.parse(JSON.stringify(ART));
  art.scenes[0].space = { camera: { yaw: 0 }, items: [{ name: '只有这一个东西', alt: 'only thing', plan: [0.1, 0.1, 0.3, 0.3], on: true }] };
  const g2 = gate(d, 'space-items', { script: SCRIPT, art });
  ok(!g2.ok, '按图认的场景里，用了不在场景卡的东西就拦');
  ok(g2.detail.includes('不在场景卡的空间物/锚点里'), '报错说清不在场景卡里');
}
{
  // enterAt 形状：0 / 负数 / 非整数都拦
  const d = clone();
  const p0 = d.scenes.find((s) => (s.places ?? []).some((p) => p.present === true));
  const place = p0.places.find((p) => p.present === true);
  place.enterAt = 0;
  ok(!gate(d, 'enter-at').ok, 'enterAt=0 被拦');
  place.enterAt = 1.5;
  ok(!gate(d, 'enter-at').ok, 'enterAt 非整数被拦');
  place.enterAt = null;
  ok(gate(d, 'enter-at').ok, '不写 enterAt 不拦');
}
{
  // enterAt 对账剧本：写错了红
  const d = clone();
  const sc = d.scenes.find((s) => s.sceneId === SCRIPT.episodes[0].scenes[0].sceneId && s.ep === 1);
  const place = sc.places.find((p) => p.present === true);
  const first = firstBeatOfScene(SCRIPT.episodes[0].scenes[0], place);
  ok(Number.isInteger(first), '剧本里能定位到这个人第一次出现的拍');
  place.enterAt = first + 2;
  const g = gate(d, 'enter-at', { script: SCRIPT, art: ART });
  ok(!g.ok, 'enterAt 与剧本不一致被拦');
  ok(g.detail.includes(`第 ${first} 拍`), '报错点名剧本第几拍');
  place.enterAt = first;
  ok(gate(d, 'enter-at', { script: SCRIPT, art: ART }).ok, '改对之后就过');
}
{
  // 开场不在的人不能有 enterAt
  const d = clone();
  const sc = d.scenes.find((s) => (s.places ?? []).some((p) => p.present === false));
  const place = sc.places.find((p) => p.present === false);
  place.enterAt = 1;
  ok(!gate(d, 'enter-at').ok, '开场不在却写了 enterAt 被拦');
}

/* ---------------- 报告 ---------------- */

{
  const md = renderMarkdown(FIXTURE);
  ok(md.startsWith('# 渡口 · 开场站位'), 'markdown 标题');
  ok(md.includes('沈知微站在岸端土坡上，面朝北；老周坐在靠岸的渡船上，面朝南'), 'markdown 带每场的走位句');
  ok(md.includes('开场不在：胡二爷'), 'markdown 写明谁开场不在');
  ok(renderMarkdown(FIXTURE, 'en').includes('Opening staging'), 'markdown 英文界面');
}
{
  const html = renderHtml(FIXTURE);
  ok(html.includes('id="staging-data"') && html.includes('function stagingCore()'), '报告带着数据和同一份算法');
  ok(html.includes('class="card scene"') && html.includes('class="room"'), '每场一张能拖的平面');
  ok(html.includes('导出 JSON') && html.includes('还原到文件里的版本'), '导出和还原按钮');
  ok(html.includes('✓ 质量门 10/10'), '页眉质量门徽章');
  const d = clone();
  d.scenes[0].places[0].name = '</script><b>x';
  const bad = renderHtml(d);
  ok(!bad.includes('</script><b>x'), '数据里的 </script 被转义，截不断脚本');
  ok(renderHtml(FIXTURE, 'en').includes('lang="en"') && renderHtml(FIXTURE, 'en').includes('Opening blocking'), '--lang en 出英文界面');
  let threw = false;
  try { renderHtml(FIXTURE, 'jp'); } catch { threw = true; }
  ok(threw, '非内置语言直接抛错（目前内置 zh / en）');
  const withPic = clone();
  withPic.locations[1].readFrom = 'picture';
  withPic.locations[1].items.forEach((i) => { i.box = [0.1, 0.2, 0.3, 0.4]; });
  const pic = renderHtml(withPic, 'zh', { S01: 'images/渡船船舱-sheet.png' });
  ok(pic.includes('src="images/渡船船舱-sheet.png"') && pic.includes('class="pbox"'), '有图就嵌图，认出来的东西在图上画框');
  ok(!renderHtml(FIXTURE).includes('class="pbox"'), '没图不画框，显示占位');
}
{
  // 页面里那份算法是 stagingCore 的源码原样嵌进去的：单独拿源码重建一份，结果必须一样
  const rebuilt = new Function(`${stagingCore.toString()}\nreturn stagingCore();`)();
  eq(rebuilt.nearestPlace({ x: 0.75, y: 0.36 }, [TABLE, CHAIR]), nearestPlace({ x: 0.75, y: 0.36 }, [TABLE, CHAIR]), '嵌进页面的算法不依赖外面的东西');
  eq(rebuilt.stagingBlocking(FIXTURE.scenes[3], 'zh'), stagingBlocking(FIXTURE.scenes[3], 'zh'), '页面上算出的走位句跟命令行一样');
}
{
  eq(slug('渡口 栈桥/东'), '渡口-栈桥-东', 'slug 去掉空白和斜杠');
  eq(slug('  '), 'scene', '空名字有兜底');
}

/* ---------------- report 数据（P2） ---------------- */
{
  const report = buildReport(FIXTURE);
  const scenes = FIXTURE.scenes;
  const locations = FIXTURE.locations;
  const metrics = report.blocks.find((b) => b.type === 'metrics');
  const table = report.blocks.find((b) => b.type === 'table');
  const gates = report.blocks.find((b) => b.type === 'gates');
  const distinctItems = new Set(locations.flatMap((l) => (l.items ?? []).map((i) => i.name))).size;
  const castIds = new Set(scenes.flatMap((s) => (s.places ?? []).map((p) => p.id)).filter(Boolean));
  const extrasScenes = scenes.filter((s) => Number.isInteger(s.extras) && s.extras > 0).length;

  eq(report.version, 1, 'report version = 1');
  ok(report.title.includes(FIXTURE.source) && report.title.includes('开场站位'), '报告标题带项目名');
  eq(report.blocks.map((b) => b.type), ['metrics', 'table', 'gates', 'doc'], '区块类型全在词表内');
  eq(metrics.items[0].value, scenes.length, 'KPI 场次 = scenes');
  eq(metrics.items[1].value, distinctItems, 'KPI 认图物件 = distinct items');
  eq(metrics.items[2].value, castIds.size, 'KPI 出场人物 = places 里的 distinct id');
  eq(metrics.items[3].value, extrasScenes, 'KPI 群演场次 = extras > 0 的场数');
  eq(metrics.items[4].value, `${gateReport(FIXTURE).filter((g) => g.ok).length}/${gateReport(FIXTURE).length}`, 'KPI 质量门 = gateReport 的通过数');
  eq(table.rows.length, scenes.length, '站位表行数 = 场次数');
  eq(table.columns.length, 7, '站位表 7 列（集/场/场景/光照/在场人物/群演/认图件数）');
  eq(table.rows[0].ep, 'EP01', '集号格式 EP01');
  eq(table.rows[0].items, String((locations.find((l) => l.sceneId === scenes[0].sceneId)?.items ?? []).length), '首行认图件数按 sceneId 匹配');
  eq(table.rows[0].present, '沈知微 / 老周', '在场人物只列 present=true 的人');
  eq(gates.items.length, gateReport(FIXTURE).length, '门数 = gateReport');
  eq(gates.items.map((g) => g.id), gateReport(FIXTURE).map((g) => g.id), '门的 id/顺序与源一致');
  eq(new Set(report.blocks.map((b) => b.title)).size, report.blocks.length, '区块标题不重复（导出渲染器不会撞 id）');
  eq(buildReport(FIXTURE), report, '同输入同输出（确定性）');
  eq(report.source.scenes, scenes.length, 'source 记场次数');
  eq(report.source.items, distinctItems, 'source 记 distinct 认图件数');

  // 群演场次：改数据，报告跟着变（不是另编的）
  const d = clone();
  d.scenes[0].extras = 3;
  d.scenes[0].extrasWhere = '岸边围观';
  const r2 = buildReport(d);
  eq(r2.blocks[0].items[3].value, 1, '加一场群演 → KPI 群演场次 = 1');
  ok(r2.blocks[1].rows[0].extras.includes('3') && r2.blocks[1].rows[0].extras.includes('岸边围观'), '站位表写明群演人数与位置');

  // CLI：report --out 落 blocks.json
  const cli = join(here, 'novel-staging.mjs');
  const fixture = join(here, '..', 'examples', '渡口-staging.json');
  const outFile = join(mkdtempSync(join(tmpdir(), 'stg-report-')), 'blocks.json');
  const run = spawnSync(process.execPath, [cli, 'report', fixture, '--out', outFile], { encoding: 'utf8' });
  eq(run.status, 0, 'report CLI 跑通样例');
  const blocks = JSON.parse(readFileSync(outFile, 'utf8'));
  eq(blocks.version, 1, 'CLI 产物 version = 1');
  eq(blocks.blocks.length, report.blocks.length, 'CLI 产物与 buildReport 区块数一致');
  const piped = spawnSync(process.execPath, [cli, 'report', fixture], { encoding: 'utf8' });
  ok(piped.status === 0 && JSON.parse(piped.stdout).title === report.title, '不给 --out 时打印到 stdout');
}

/* ---------------- CLI 默认交付格式 ---------------- */
{
  const cli = join(here, 'novel-staging.mjs');
  const fixture = join(here, '..', 'examples', '渡口-staging.json');
  const render = (...args) => spawnSync(process.execPath, [cli, 'render', fixture, ...args], { encoding: 'utf8' });
  const primary = render();
  ok(primary.status === 0 && /^<!doctype html>/i.test(primary.stdout), '不指定格式：默认输出 HTML 工具报告');
  const legacy = render('--html');
  ok(legacy.status === 0 && /^<!doctype html>/i.test(legacy.stdout), '显式 --html 继续输出 HTML');
  const text = render('--md');
  ok(text.status === 0 && text.stdout.startsWith('# 渡口 · 开场站位'), '显式 --md 才输出 Markdown');
  const english = render('--lang', 'en');
  ok(english.status === 0 && /<html lang="en">/.test(english.stdout), '默认 HTML 支持英文界面');
  const conflict = render('--html', '--md');
  ok(conflict.status !== 0 && conflict.stdout === '', '格式冲突时不输出混合产物');
}

/* ---------------- 画布投影计划（plan.mjs） ---------------- */
/*
 * plan 是「skill 产 plan、插件只 apply」那一半的产物：确定性、可快照。
 * 这里对账四件事——节点数与粒度、标题/key/data、items 按 sceneId 匹配、校验器真的会拦。
 */
{
  const opts = { datasetPath: 'work/渡口-staging.json' };
  const plan = buildPlan(FIXTURE, opts);

  eq(plan.schemaVersion, 1, 'plan schemaVersion 是 1');
  eq(plan.skill, 'novel-staging', 'plan 声明 skill 名');
  eq(plan.dataset.name, 'staging', 'plan 数据集名是 staging');
  eq(plan.dataset.path, 'work/渡口-staging.json', 'plan 数据集路径原样透传（正斜杠）');
  eq(plan.groupOrder.join(','), '⑤ 站位,⑤ 站位报告', '分组顺序：站位卡 + 报告页');
  eq(plan.nodes.length, FIXTURE.scenes.length + 1, '一场一个节点 + 1 个报告页（样例 9 场 = 10 个）');
  eq(plan.nodes.filter((n) => n.kind === 'entity').length, FIXTURE.scenes.length, '一场一张 entity 站位卡');
  const reportPage = plan.nodes.find((n) => n.kind === 'page');
  eq(reportPage?.key, PAGE_KEY, '报告页 key 稳定（staging:page）');
  eq(reportPage?.group, '⑤ 站位报告', '报告页单独分组');
  eq(reportPage?.meta?.readonly, true, '报告页只读');
  ok(Array.isArray(reportPage?.page?.report?.blocks) && reportPage.page.report.blocks.length >= 3, '报告页带 page.report.blocks');
  eq(reportPage?.page?.report?.blocks?.[0]?.items?.[0]?.value, FIXTURE.scenes.length, '报告页 KPI 场次来自数据');
  ok(reportPage?.page?.optional === true && !reportPage?.page?.file, '报告页允许 HTML 还没生成（globs + optional）');
  // 站位视图由 theme 提供（entity.default + novel-staging/stage），plan 只声明 view。
  const stageNodes = plan.nodes.filter((n) => n.kind === 'entity');
  ok(stageNodes.every((n) => n.view?.theme === 'novel-staging/stage'), 'view.theme 指向 stage 主题');
  ok(stageNodes.every((n) => (n.view?.writeback || []).length === 4), 'view.writeback 声明四个回写键');
  eq(new Set(plan.nodes.map((n) => n.key)).size, plan.nodes.length, 'plan 的 key 全唯一');

  const first = plan.nodes[0];
  eq(first.key, 'staging:scenes[0]', '站位卡 key 用全局数组下标');
  eq(first.title, 'EP01-S1 站位', '标题 = EP 补零 - S场号 + 站位');
  eq(first.group, '⑤ 站位', '站位卡分组');
  eq(first.source.path, 'scenes[0]', '站位卡 source 坐标指向该场（回写锚点）');
  eq(Object.keys(first.data).sort().join(','), 'extras,extrasWhere,items,places,scene,why', 'data 键就是画布要的那六个');
  eq(first.data.scene, { ep: 1, scene: 1, sceneId: 'S02', lighting: '浓雾清晨' }, 'data.scene 取自该场');
  eq(first.data.items.length, 7, 'items 按 sceneId 从 locations[S02] 取（7 件）');
  eq(first.data.items[0], { name: '靠岸的渡船', plan: [0.12, 0.02, 0.38, 0.3], on: true }, 'items 只留 name / plan / on（没有 alt）');
  ok(first.data.items.every((it) => Object.keys(it).sort().join(',') === 'name,on,plan'), '每件东西都只有三个键');
  eq(first.data.places, FIXTURE.scenes[0].places, 'places 原样搬（插件回写就靠它）');
  eq(first.data.extras, 0, 'extras 原样');
  eq(first.data.extrasWhere, null, 'extrasWhere 原样');
  eq(first.data.why, FIXTURE.scenes[0].why, 'why 原样');
  eq(first.meta.itemCount, 7, 'meta 带 items 件数，方便核对');

  // 地点认图结果按 sceneId 匹配，不按出现顺序；同一 sceneId 重复登记取第一条
  const reloc = clone();
  reloc.locations.reverse();
  eq(buildPlan(reloc, opts).nodes[0].data.items[0].name, '靠岸的渡船', '地点顺序打乱也按 sceneId 匹配');
  const dup = clone();
  dup.locations.push({ sceneId: 'S02', name: '重复登记', readFrom: 'prompt', items: [{ name: '假东西', plan: [0, 0, 1, 1], on: true }] });
  eq(buildPlan(dup, opts).nodes[0].data.items.length, 7, '同一 sceneId 重复登记时取第一条认图结果');

  // 场号兜底按「集内下标 + 1」算，不是全局下标
  const sparse = buildPlan({ locations: [], scenes: [{ ep: 1 }, { ep: 1 }, { ep: 2 }] }, { datasetPath: 'x.json' });
  eq(sparse.nodes.filter((n) => n.kind === 'entity').map((n) => n.title).join(','), 'EP01-S1 站位,EP01-S2 站位,EP02-S1 站位', '没有 scene 字段时场号按集内下标 + 1');
  eq(sceneNumbers([{ ep: 5, scene: 2 }, { ep: 6 }]).map((n) => `${n.ep}-${n.scene}`).join(','), '5-2,6-1', 'sceneNumbers 按集分别计数');
  eq(stagingTitle(3, 4), 'EP03-S4 站位', 'sceneId 不进标题');

  // 校验器：干净 plan 无错，坏 plan 逐项拦得住
  eq(validatePlan(plan).length, 0, '样例 plan 校验通过');
  eq(validatePlanAgainst(FIXTURE, plan).length, 0, '样例 plan 与 staging 数据对账通过');

  // 数据没齐：地点没认图 / items 空 / 没写 sceneId —— 都不许投影出去让人对着空平面拖
  const miss = clone();
  miss.scenes[0].sceneId = 'S99';
  ok(validatePlanAgainst(miss, buildPlan(miss, opts)).some((e) => e.includes('S99') && e.includes('认图结果')), '地点没认图 → 对账拦');
  const empty = clone();
  empty.locations[1].items = [];
  const emptyErrs = validatePlanAgainst(empty, buildPlan(empty, opts));
  eq(emptyErrs.length, 1, 'items 空：同一地点只报一条（共用该地点的 6 场不重复刷屏）');
  ok(emptyErrs[0].includes('还没认图'), 'items 空 → 对账拦');
  const noId = clone();
  noId.scenes[2].sceneId = null;
  ok(validatePlanAgainst(noId, buildPlan(noId, opts)).some((e) => e.includes('没写 sceneId')), '没写 sceneId → 对账拦');
  const noPlaces = clone();
  delete noPlaces.scenes[0].places;
  ok(validatePlanAgainst(noPlaces, buildPlan(noPlaces, opts)).some((e) => e.includes('没有 places')), '还没排站位 → 对账拦');

  // 手工改坏的 plan 都要被拦住（结构 / data / 粒度）
  const altLeak = JSON.parse(JSON.stringify(plan));
  altLeak.nodes[0].data.items[0].alt = 'moored ferry';
  ok(validatePlan(altLeak).some((e) => e.includes('alt')), 'items 混进 alt → 校验器拦');
  const noItems = JSON.parse(JSON.stringify(plan));
  delete noItems.nodes[0].data.items;
  ok(validatePlan(noItems).some((e) => e.includes('data.items')), '缺 data.items → 校验器拦');
  const badScene = JSON.parse(JSON.stringify(plan));
  badScene.nodes[0].data.scene.ep = 0;
  ok(validatePlan(badScene).some((e) => e.includes('data.scene.ep')), 'data.scene.ep 非法 → 校验器拦');
  const badWhy = JSON.parse(JSON.stringify(plan));
  badWhy.nodes[0].data.why = null;
  ok(validatePlan(badWhy).some((e) => e.includes('data.why')), 'data.why 非字符串 → 校验器拦');
  // 报告页：数据是产物，所以缺 report / 多一个 / file 与 optional 并存都要拦
  const noReportPage = JSON.parse(JSON.stringify(plan));
  delete noReportPage.nodes.at(-1).page.report;
  ok(validatePlan(noReportPage).some((e) => e.includes('page.report')), '报告页没数据 → 校验器拦');
  const twoPages = JSON.parse(JSON.stringify(plan));
  twoPages.nodes.push({ ...twoPages.nodes.at(-1), key: 'staging:page2' });
  ok(validatePlan(twoPages).some((e) => e.includes('报告 page 节点必须恰好 1 个')), '两个报告页 → 校验器拦');
  const fileOptional = JSON.parse(JSON.stringify(plan));
  fileOptional.nodes.at(-1).page.file = 'x.html';
  ok(validatePlan(fileOptional).some((e) => e.includes('optional')), 'page.file 与 optional 互斥 → 校验器拦');
  const staleReport = JSON.parse(JSON.stringify(plan));
  staleReport.nodes.at(-1).page.report.blocks[0].items[0].value = 99;
  ok(validatePlanAgainst(FIXTURE, staleReport).some((e) => e.includes('不同源')), 'report 与 buildReport 不同源 → 对账拦');
  const dupKey = JSON.parse(JSON.stringify(plan));
  dupKey.nodes[1].key = dupKey.nodes[0].key;
  ok(validatePlan(dupKey).some((e) => e.includes('key 重复')), '校验器拦重复 key');
  const tamperedPlaces = JSON.parse(JSON.stringify(plan));
  tamperedPlaces.nodes[0].data.places[0].facing = 'south';
  ok(validatePlanAgainst(FIXTURE, tamperedPlaces).some((e) => e.includes('data.places')), 'places 与数据不一致 → 对账拦');
  const tamperedItems = JSON.parse(JSON.stringify(plan));
  tamperedItems.nodes[0].data.items[0].plan = [0, 0, 1, 1];
  ok(validatePlanAgainst(FIXTURE, tamperedItems).some((e) => e.includes('data.items')), 'items 与 locations 不一致 → 对账拦');
  const tamperedTitle = JSON.parse(JSON.stringify(plan));
  tamperedTitle.nodes[1].title = 'EP01-S9 S01 站位';
  ok(validatePlanAgainst(FIXTURE, tamperedTitle).some((e) => e.includes('标题应为')), '标题与场次对不上 → 对账拦');
  const shortPlan = JSON.parse(JSON.stringify(plan));
  shortPlan.nodes.splice(1, 1);
  ok(validatePlanAgainst(FIXTURE, shortPlan).some((e) => e.includes('站位卡数')), '少一张站位卡 → 对账拦');

  // 纯结构
  throws(() => buildPlan(null, opts), '非对象 staging 抛错');
  throws(() => buildPlan({}, opts), '缺 scenes 抛错');
  throws(() => buildPlan({ scenes: [] }, opts), '空 scenes 抛错');
  throws(() => buildPlan(FIXTURE, {}), '缺 datasetPath 抛错');
  eq(deepEqual({ a: 1, b: [2] }, { b: [2], a: 1 }), true, 'deepEqual 不看对象键序');
  eq(deepEqual({ a: 1 }, { a: '1' }), false, 'deepEqual 区分类型');
  eq(deepEqual([1, 2], [1, 2, 3]), false, 'deepEqual 看数组长度');
}

/* ---------------- plan CLI ---------------- */
{
  const cli = join(here, 'plan.mjs');
  const fixture = join(here, '..', 'examples', '渡口-staging.json');
  const outDir = mkdtempSync(join(tmpdir(), 'stg-plan-'));
  const out = join(outDir, 'canvas-plan.json');

  const run = spawnSync(process.execPath, [cli, fixture, '--out', out, '--dataset', 'work/staging.json'], { encoding: 'utf8' });
  eq(run.status, 0, 'plan CLI 跑通样例');
  ok(/9 张站位卡/.test(run.stdout), 'CLI 汇报 9 张站位卡');
  const written = JSON.parse(readFileSync(out, 'utf8'));
  eq(written.dataset.path, 'work/staging.json', '--dataset 写进 plan.dataset.path');
  eq(written.nodes.length, 10, 'CLI 产物 10 个节点（9 张站位卡 + 报告页）');
  ok(written.nodes.some((n) => n.kind === 'page' && n.key === PAGE_KEY), 'CLI 产物带报告页');

  const noOut = spawnSync(process.execPath, [cli, fixture], { encoding: 'utf8' });
  ok(noOut.status !== 0 && /--out/.test(noOut.stderr), '缺 --out 时退出码非 0 并说明用法');
  const badFlag = spawnSync(process.execPath, [cli, fixture, '--out', out, '--html', 'x.html'], { encoding: 'utf8' });
  ok(badFlag.status !== 0 && /未知参数/.test(badFlag.stderr), 'plan 不接 --html：HTML 是 render 的导出物，报告页靠 report 数据');
}

console.log(`✓ ${passed} 项自测全部通过`);
