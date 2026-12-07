#!/usr/bin/env node
// style-migrate —— 把旧版 style.json（v2/v3）迁到 schema v4。
//
// v3 → v4：
//   renderChar → person.skin
//   world      → place.world
//   light      → 丢弃（光归资产：场景用 novel-art 的 lighting 状态，角色用固定白底棚拍光）
//   新增 neg.scene（场景/道具禁人禁手）
// v2 → v4：art → render；没有人物皮肤描述的，会报错让你补一句或改用预置。
//
// 用法：
//   node scripts/style-migrate.mjs <style.json> [--out 新路径 | --in-place] [--print]

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkStyle } from './style-plan.mjs';

const SCENE_NEG = 'people, human figures, characters, crowds, silhouettes of people, hands';

/** 纯函数：返回 { doc, notes[] }。 */
export function migrateStyle(src) {
  const notes = [];
  const p = src?.profile ?? src;
  if (!p || typeof p !== 'object') throw new Error('源文件没有 profile');
  const from = Number(src?.schemaVersion ?? 0);
  if (from === 4) return { doc: src, notes: ['已经是 v4，无需迁移'] };

  const render = String(p.render ?? p.art ?? '').trim();
  const skin = String(p?.person?.skin ?? p.renderChar ?? '').trim();
  const world = String(p?.place?.world ?? p.world ?? '').trim();
  if (p.renderChar) notes.push('renderChar → person.skin');
  if (p.world && !p.place) notes.push('world → place.world');
  if (p.light) notes.push('light 已删除（光归资产：场景用 lighting 状态，角色用固定棚拍光）');
  if (p.art && !p.render) notes.push('art → render');

  const doc = {
    schemaVersion: 4,
    profile: {
      id: p.id ?? 'style',
      label: { ...(p.label ?? {}) },
      medium: p.medium ?? 'photo',
      render,
      person: { skin },
      place: { world },
      palette: String(p.palette ?? '').trim(),
      neg: {
        defect: String(p?.neg?.defect ?? '').trim(),
        medium: String(p?.neg?.medium ?? '').trim(),
        scene: String(p?.neg?.scene ?? '').trim() || SCENE_NEG,
      },
      rules: { sceneUsesMediumNeg: p?.rules?.sceneUsesMediumNeg !== false },
      notes: String(p.notes ?? '').trim(),
      version: Number(p.version ?? 1),
    },
  };
  if (!doc.profile.neg.scene) notes.push('neg.scene 用默认值（禁人禁手）');
  return { doc, notes };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const pos = args.filter((a) => !a.startsWith('--'));
  const flag = (n, d = null) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
  if (!pos[0]) { console.log('用法：node scripts/style-migrate.mjs <style.json> [--out 新路径 | --in-place] [--print]'); process.exit(2); }
  const src = JSON.parse(readFileSync(resolve(pos[0]), 'utf8'));
  const { doc, notes } = migrateStyle(src);
  const { errors, warnings } = checkStyle(doc);
  for (const n of notes) console.log(`· ${n}`);
  for (const w of warnings) console.log(`⚠ ${w}`);
  if (errors.length) {
    for (const e of errors) console.log(`✗ ${e}`);
    console.log('\n迁移后仍未通过校验：补齐上面的字段（常见是 person.skin / place.world 为空）。');
    process.exit(1);
  }
  const text = JSON.stringify(doc, null, 2) + '\n';
  if (args.includes('--print')) { process.stdout.write(text); process.exit(0); }
  const outPath = args.includes('--in-place') ? pos[0] : flag('--out', pos[0].replace(/\.json$/, '.v4.json'));
  writeFileSync(resolve(outPath), text, 'utf8');
  console.log(`✓ ${outPath}（${doc.profile.id} · schema v4 · v${doc.profile.version}）`);
}
