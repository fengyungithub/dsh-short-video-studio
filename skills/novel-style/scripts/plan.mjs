#!/usr/bin/env node
// plan.mjs — novel-style 的 plan 入口（`<style.json> --out …` 形态）。
//
// 为什么有这个文件：
//   本 skill 的投影脚本历史上叫 style-plan.mjs（SKILL.md / canvas.json 都指它），
//   而各 skill 的 plan 入口正在统一成 `scripts/plan.mjs <数据.json> --out …`。
//   这里只做**参数归一 + 转调**，逻辑仍然只有一份在 style-plan.mjs 里——
//   不复制 buildPlan / styleSections，避免两份版式各改一半。
//
// 用法：
//   node scripts/plan.mjs <style.json> --out <canvas-plan-style.json>
//                          [--dataset <工作区相对路径>] [--check]
//   等价于：node scripts/style-plan.mjs --style <style.json> --out <同左> …

import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { buildPlan, checkStyle, planViewErrors } from './style-plan.mjs';

const USAGE = `用法：
  node plan.mjs <style.json> --out <canvas-plan-style.json> [--dataset <相对路径>] [--check]

  <style.json>      本 skill 的 style.json（Step 2 产；也可继续用 --style <路径>）
  --out             plan 落盘路径（缺省 canvas-plan-style.json）
  --dataset         plan.dataset.path（缺省 = style.json 相对 cwd 的路径）
  --check           只跑 checkStyle，不写 plan
`;

function fail(message) {
  process.stderr.write(message + '\n');
  process.exit(1);
}

function parseArgs(argv) {
  const args = { file: '', style: '', out: 'canvas-plan-style.json', dataset: '', check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') { args.check = true; continue; }
    if (a === '--help' || a === '-h') { args.help = true; continue; }
    if (a === '--out' || a === '--dataset' || a === '--style') {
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
  const stylePath = args.style || args.file;
  if (!stylePath) fail(`缺 <style.json>\n\n${USAGE}`);
  const datasetPath = args.dataset || (() => {
    const rel = relative(process.cwd(), resolve(stylePath)).split('\\').join('/');
    return rel.startsWith('..') ? stylePath : rel;
  })();

  let doc;
  try {
    doc = JSON.parse(readFileSync(resolve(stylePath), 'utf8'));
  } catch (error) {
    fail(`style.json 读不了：${stylePath} — ${error?.message || error}`);
  }

  const { errors, warnings } = checkStyle(doc);
  for (const w of warnings) console.log(`⚠ ${w}`);
  if (errors.length) {
    for (const e of errors) console.log(`✗ ${e}`);
    process.exit(1);
  }
  if (args.check) {
    console.log(`✓ style.json 通过检查（${doc.profile.id} · medium=${doc.profile.medium} · v${doc.profile.version} · schema v${doc.schemaVersion}）`);
    return;
  }

  const plan = buildPlan(doc, datasetPath);
  const viewErrors = planViewErrors(plan);
  if (viewErrors.length) {
    for (const e of viewErrors) console.log(`✗ ${e}`);
    process.exit(1);
  }
  writeFileSync(resolve(args.out), JSON.stringify(plan, null, 2) + '\n', 'utf8');
  console.log(`✓ 1 个节点「项目画风」（${doc.profile.id} · medium=${doc.profile.medium}）→ ${args.out}`);
  console.log(`  dataset：style → ${datasetPath}`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
  process.exit(1);
}
