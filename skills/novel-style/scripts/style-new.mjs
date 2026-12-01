#!/usr/bin/env node
// style-new —— 创建 / 派生项目画风 style.json。
//
// 这一层以前没人管：novel-art 规定「画风不写进提示词、反向词不许禁画风词」，
// character-refs 只有 look 快照（默认动漫），插件的项目设置 v1.22 起已删掉 style。
// 于是画风定义落在工作区文件里：这个脚本创建它，style-plan 投影到画布。
//
// 用法：
//   node scripts/style-new.mjs --list
//   node scripts/style-new.mjs --preset qing-garden-photo [--out style.json] [--force]
//   node scripts/style-new.mjs --from 别的项目/style.json --out style.json    # 复用（version+1）
//   node scripts/style-new.mjs --preset classical-gongbi --print

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const flag = (a, n, d = null) => { const i = a.indexOf(n); return i >= 0 && a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : d; };

/** 预置：三种。render 只讲质感（角色+场景），world 只讲这世界长什么样（只给场景）。 */
export const PRESETS = {
  'qing-garden-photo': {
    label: { zh: '清代园景 · 写实剧照', en: 'Qing garden, photographic' },
    medium: 'photo',
    render: 'Photographic rendering: true-to-life colour and white balance, natural materials with real weight and creases, visible weave in silk, satin and coarse cotton, real skin with its own texture, no stylisation.',
    world: '18th-century Qing-era Chinese aristocratic garden household: grey brick walls, carved lattice windows, painted timber pavilions over water, stone-slab paths, willow and bamboo.',
    palette: 'muted ink-blue, celadon, apricot and grey-green; low saturation, natural daylight white balance',
    light: 'soft directional daylight from the upper left with a cool fill, gentle falloff, ambient occlusion in fabric folds, under eaves and in the hollow of the throat; overcast sky, no hard specular',
    neg: {
      defect: 'text, watermark, logo, extra fingers, malformed hands, deformed faces, duplicated limbs, oversaturated colour, HDR, heavy vignette',
      medium: 'illustration, anime, cel-shading, 3D render, CGI, plastic or waxy skin, over-smooth airbrushed skin, modern objects, zippers, printed modern patterns',
    },
    rules: { sceneUsesMediumNeg: true },
    notes: '角色侧只用 render + palette + light，不拼 world（否则人像里会长出灰砖墙）；场景侧拼 world + render + palette。',
  },
  'classical-gongbi': {
    label: { zh: '古典工笔重彩', en: 'Classical gongbi' },
    medium: 'drawn',
    render: 'Chinese gongbi painting technique: fine even ink outline, layered mineral pigment, gilded details, flat decorative surfaces, ornament drawn as pattern rather than rendered texture.',
    world: 'An imperial-era Chinese garden household: whitewashed walls with grey tile roofs, carved wooden lattice, painted beams, stone terraces, peonies and old pines.',
    palette: 'azurite blue, malachite green, cinnabar red, shell white and old gold; flat even coverage',
    light: 'no directional light: flat even illumination with no cast shadows, colour built by pigment layers; only a faint tonal wash for volume',
    neg: {
      defect: 'text, watermark, logo, extra fingers, malformed hands, deformed faces, duplicated limbs, muddy colour, blotchy pigment, HDR, heavy vignette',
      medium: 'photograph, photorealistic, 3D render, CGI, anime, cel-shading, western oil painting, airbrushed skin, film grain',
    },
    rules: { sceneUsesMediumNeg: true },
    notes: '画出来的风格：角色侧 look.medium 必须是 drawn，否则提示词会去写毛孔。',
  },
  'guofeng-illustration': {
    label: { zh: '国风插画', en: 'Chinese-style illustration' },
    medium: 'drawn',
    render: 'Modern Chinese-style digital illustration: clean line work, soft painterly shading, cloth and hair drawn in flowing shapes, architecture simplified into silhouettes with a few detailed accents, cinematic staging.',
    world: 'A classical Chinese garden household seen as illustration: lattice windows, painted corridors, lotus pond, bamboo and rockery.',
    palette: 'ink blue, muted vermilion, jade green and warm paper beige; medium saturation with one accent colour',
    light: 'soft rim light from the upper left, gentle atmospheric haze, soft shadows; warm-cool contrast kept calm',
    neg: {
      defect: 'text, watermark, logo, extra fingers, malformed hands, deformed faces, duplicated limbs, oversaturated colour, HDR, heavy vignette',
      medium: 'photograph, photorealistic, 3D render, CGI, anime, cel-shading, western cartoon, airbrushed skin',
    },
    rules: { sceneUsesMediumNeg: true },
    notes: '画出来的风格；比工笔更接近现代插画，适合节奏快的短剧。',
  },
  'guofeng-cg3d': {
    label: { zh: '国风 CG · 3D 电影', en: 'Chinese-style CG 3D cinematic' },
    medium: '3d',
    render: 'Cinematic 3D CG rendering in the Chinese-style blockbuster look: physically-based materials, subsurface skin, cloth and hair built from real fibres, volumetric light, lens bloom and true depth of field, film-grade colour grading. High detail, crisp material definition, high resolution.',
    world: 'An imperial-era Chinese palace-and-garden world built as a 3D environment: glazed tile roofs, carved timber lattice, lake pavilions on stone bridges, hanging lanterns, willow, plum and rockery.',
    palette: 'jade green, imperial red, gold leaf and deep lacquer black; cinematic teal-and-amber balance with controlled saturation',
    light: 'volumetric key light from the upper left with a cool rim light and atmospheric haze, soft god-rays through lattice and leaves, shallow depth of field with practical lantern glow',
    neg: {
      defect: 'text, watermark, logo, extra fingers, malformed hands, deformed faces, duplicated limbs, oversaturated colour, HDR halos, heavy vignette',
      medium: 'photograph, photorealistic still, flat 2D illustration, anime, cel-shading, watercolour, rough sketch, low-poly, blurry texture, jpeg artefacts',
    },
    rules: { sceneUsesMediumNeg: true },
    notes: '3D 介质：角色端按 photo 处理（写皮肤层、禁平面插画），场景端拼 world + render + palette。负面词禁的是「不像 CG」的东西，不要禁 3D 本身。',
  },
};

export const SCHEMA_VERSION = 3;

export function styleFromPreset(presetId, { version = 1, id = presetId } = {}) {
  const p = PRESETS[presetId];
  if (!p) throw new Error(`没有预置「${presetId}」。可用：${Object.keys(PRESETS).join(' / ')}`);
  return {
    schemaVersion: SCHEMA_VERSION,
    profile: {
      id,
      label: { ...p.label },
      medium: p.medium,
      render: p.render,
      world: p.world,
      palette: p.palette,
      light: p.light,
      neg: { ...p.neg },
      rules: { ...p.rules },
      notes: p.notes,
      version,
    },
  };
}

/** 从已有 style.json 派生：内容原样、version+1、id 加后缀。 */
export function styleFromExisting(doc) {
  const p = doc?.profile ?? doc;
  if (!p || typeof p !== 'object') throw new Error('源文件没有 profile');
  const v = Number(p.version ?? 1);
  return {
    schemaVersion: SCHEMA_VERSION,
    profile: {
      id: `${p.id ?? 'style'}-copy${v + 1}`,
      label: { ...(p.label ?? {}) },
      medium: p.medium,
      render: p.render ?? p.art ?? '',
      world: p.world ?? '',
      palette: p.palette,
      light: p.light,
      neg: {
        defect: p?.neg?.defect ?? '',
        medium: p?.neg?.medium ?? '',
      },
      rules: { sceneUsesMediumNeg: p?.rules?.sceneUsesMediumNeg !== false },
      notes: p.notes ?? '',
      version: v + 1,
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  if (args.includes('--list') || args.length === 0) {
    console.log('预置画风：');
    for (const [id, p] of Object.entries(PRESETS)) console.log(`  ${id.padEnd(22)} ${p.label.zh}（medium=${p.medium}）`);
    console.log('\n用法：--preset <id> [--out 路径] [--force] | --from <style.json> [--out 路径] | --print');
    process.exit(0);
  }
  const outPath = flag(args, '--out', 'style.json');
  const from = flag(args, '--from');
  const presetId = flag(args, '--preset');

  let doc;
  if (from) {
    doc = styleFromExisting(JSON.parse(readFileSync(resolve(from), 'utf8')));
    console.log(`← 复用 ${from}（→ ${doc.profile.id} · v${doc.profile.version}）`);
  } else if (presetId) {
    doc = styleFromPreset(presetId);
  } else {
    console.error('✗ 需要 --preset <id> 或 --from <style.json>（--list 看预置）');
    process.exit(1);
  }

  const text = JSON.stringify(doc, null, 2) + '\n';
  if (args.includes('--print')) { process.stdout.write(text); process.exit(0); }
  if (existsSync(resolve(outPath)) && !args.includes('--force')) {
    console.error(`✗ ${outPath} 已存在。要覆盖加 --force；复用现有文件用 --from。`);
    process.exit(1);
  }
  writeFileSync(resolve(outPath), text, 'utf8');
  console.log(`✓ ${outPath}（${doc.profile.id} · medium=${doc.profile.medium} · v${doc.profile.version}）`);
  console.log(`  下一步：node scripts/style-plan.mjs --style ${outPath}`);
}
