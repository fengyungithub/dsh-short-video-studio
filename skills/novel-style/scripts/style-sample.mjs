#!/usr/bin/env node
// style-sample —— 用当前画风打印两张样片提示词（1 场景 + 1 角色），供定稿前先看效果。
//
// 为什么要有这一步：文字描述的「唯美/干净/电影感」成功率远低于看图。
// 出两张样片（场景 + 角色各一张）比问卷更准；样片过了再往下投影/派生。
//
// 用法：
//   node scripts/style-sample.mjs <style.json> [--kind scene|character|both] [--json]

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { lookFromStyle, scenePrefixOf } from './style-plan.mjs';

const SCENE_SUBJECT = 'The standard view of one representative place in this world: a courtyard or hall seen from eye height, '
  + 'built from the materials described above, with clear depth layers and readable geometry.';
const CHARACTER_SUBJECT = 'Full-body front view of a single person in period Chinese dress standing naturally and facing the camera squarely, '
  + 'whole figure visible head to feet, centred, arms relaxed at the sides.';

/** 返回 { scene, character } 两段提示词。 */
export function samplePrompts(doc) {
  const s = scenePrefixOf(doc);
  return {
    scene: `${s.prefix} ${SCENE_SUBJECT} ${s.guard} No text, no watermark.`,
    character: `${lookFromStyle(doc).style} ${CHARACTER_SUBJECT} ${lookFromStyle(doc).clean}`,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const pos = args.filter((a) => !a.startsWith('--'));
  const flag = (n, d = null) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
  if (!pos[0]) { console.log('用法：node scripts/style-sample.mjs <style.json> [--kind scene|character|both] [--json]'); process.exit(2); }
  const doc = JSON.parse(readFileSync(resolve(pos[0]), 'utf8'));
  const all = samplePrompts(doc);
  const kind = flag('--kind', 'both');
  const out = kind === 'both' ? all : { [kind]: all[kind] };
  if (!out[kind] && kind !== 'both') { console.error(`✗ 不认识的 kind：${kind}（scene / character / both）`); process.exit(2); }
  if (args.includes('--json')) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }
  for (const [k, v] of Object.entries(out)) console.log(`\n=== ${k} ===\n${v}`);
}
