#!/usr/bin/env node
// style-join —— 把项目画风 style.json 拼进 art.json（场景 + 叙事道具）。
//
// 为什么是这一步而不是写进 skill 的提示词规则：novel-art 的规则写死「画风不写进提示词、
// 反向词不许禁画风词」——那是说「别把某一档画风写死进数据」。项目既然已经锁定了介质与美术方向，
// 就由这一步在**生成前**统一拼一遍，art.json 本身保持画风中立，换画风只重跑这一步，不改数据。
//
// 拼接位置：
//   image.prompt        = <world> <render> <palette> + 原 prompt          （scene）
//                       = <render> <palette> + 原 prompt                 （prop：道具是白底特写，不要 world）
//   image.negativePrompt = 原负面词 + neg.defect（+ neg.medium，若 rules.sceneUsesMediumNeg）
//
// 用法：
//   node scripts/style-join.mjs <art.json> <style.json> [--out art.styled.json] [--print]

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** 场景前缀与负面词：与 novel-style/scripts/style-plan.mjs 的 scenePrefixOf 同一口径（schema v4）。
 *  这里内联而不是 import——skill 之间不建立运行时依赖，novel-style 没装也能跑。
 *  v4 口径：场景 = place.world + render + palette；person.skin 绝不拼（拼了场景图会长出人）。 */
export const SCENE_GUARD = 'Empty scene, no people, no figures, no animals.';
export function scenePrefixOf(styleDoc) {
  const p = styleDoc?.profile ?? styleDoc ?? {};
  const parts = [p?.place?.world, p.render, p.palette].map((x) => String(x ?? '').trim()).filter(Boolean);
  return {
    prefix: parts.join('. '),
    negDefect: String(p?.neg?.defect ?? '').trim(),
    negMedium: p?.rules?.sceneUsesMediumNeg === false ? '' : String(p?.neg?.medium ?? '').trim(),
    negScene: String(p?.neg?.scene ?? '').trim(),
    guard: SCENE_GUARD,
  };
}

const flag = (a, n, d = null) => { const i = a.indexOf(n); return i >= 0 && a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : d; };
const uniq = (xs) => [...new Set(xs.map((x) => String(x ?? '').trim()).filter(Boolean))];
const cap = (x) => { const t = String(x ?? '').trim().replace(/[.。]+$/, ''); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
const joinNeg = (base, extra) => uniq([String(base ?? '').replace(/[,\s]+$/, ''), ...extra].filter(Boolean).join(', ').split(/\s*,\s*/)).join(', ');

/**
 * @param art      art.json
 * @param styleDoc style.json
 * @param opts     { includeWorldForProps?: boolean }
 * @returns 新的 art 对象（不改原对象）
 */
export function joinStyle(art, styleDoc, opts = {}) {
  const { prefix, negDefect, negMedium, negScene, guard } = scenePrefixOf(styleDoc);
  const p = styleDoc?.profile ?? styleDoc ?? {};
  const renderPart = [p.render, p.palette].map(cap).filter(Boolean).join('. ');
  const extraNeg = [negDefect, negMedium, negScene].filter(Boolean);

  const out = JSON.parse(JSON.stringify(art));
  const sceneHeading = [cap(p?.place?.world), renderPart].filter(Boolean).join('. ');
  out.__style = {
    id: p.id ?? null,
    version: p.version ?? null,
    medium: p.medium ?? null,
    appliedAt: new Date().toISOString(),
    scenePrefix: prefix,
    propPrefix: renderPart,
    negExtra: extraNeg,
  };

  for (const s of out.scenes ?? []) {
    if (!s?.image) continue;
    const body = String(s.image.prompt ?? '').trim();
    const alreadyEmpty = /empty scene|no people/i.test(body);
    s.image.prompt = `${sceneHeading.trim()} ${body} ${alreadyEmpty ? '' : guard}`.trim();
    s.image.negativePrompt = joinNeg(s.image.negativePrompt, extraNeg);
    s.image.styleId = out.__style.id;
    s.image.styleVersion = out.__style.version;
  }
  for (const pr of out.props ?? []) {
    if (!pr?.image) continue;
    // 道具是白底特写：只拼质感与色板，不拼 world（否则道具背后长出屋子）
    if (opts.includeWorldForProps) {
      pr.image.prompt = `${sceneHeading.trim()} ${String(pr.image.prompt ?? '').trim()}`.trim();
    } else {
      pr.image.prompt = `${renderPart} ${String(pr.image.prompt ?? '').trim()}`.trim();
    }
    pr.image.negativePrompt = joinNeg(pr.image.negativePrompt, [negDefect, negMedium, negScene].filter(Boolean));
    pr.image.styleId = out.__style.id;
    pr.image.styleVersion = out.__style.version;
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [artPath, stylePath] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!artPath || !stylePath) {
    console.log('用法：node scripts/style-join.mjs <art.json> <style.json> [--out art.styled.json] [--print]');
    process.exit(2);
  }
  const art = JSON.parse(readFileSync(resolve(artPath), 'utf8'));
  const styleDoc = JSON.parse(readFileSync(resolve(stylePath), 'utf8'));
  const out = joinStyle(art, styleDoc, { includeWorldForProps: process.argv.includes('--world-on-props') });
  const text = JSON.stringify(out, null, 2) + '\n';
  if (process.argv.includes('--print')) { process.stdout.write(text); process.exit(0); }
  const outPath = flag(process.argv.slice(2), '--out', artPath.replace(/\.json$/, '.styled.json'));
  writeFileSync(resolve(outPath), text, 'utf8');
  console.log(`✓ ${outPath}（${out.scenes?.length ?? 0} 场景 · ${out.props?.length ?? 0} 道具 · style=${out.__style.id} v${out.__style.version}）`);
  console.log(`  场景前缀：${out.__style.scenePrefix.slice(0, 80)}…`);
  console.log('  下一步：node scripts/plan.mjs ' + outPath);
}
