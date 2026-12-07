#!/usr/bin/env node
// style-new —— 创建 / 派生项目画风 style.json（schema v4）。
//
// v4 按「主体」分组：
//   render        介质与材质（三端共用）
//   person.skin   人物专用（皮肤/脸/发）
//   place.world   场景专用（地点与建筑）
//   palette       色板（三端共用）
//   neg.defect / neg.medium / neg.scene
// 光是资产的：场景靠 novel-art 的 lighting 状态，角色靠固定的白底棚拍光——style 里不再有 light。
//
// 用法：
//   node scripts/style-new.mjs --list
//   node scripts/style-new.mjs --preset guofeng-cg3d [--out style.json] [--force]
//   node scripts/style-new.mjs --from 别的项目/style.json --out style.json    # 复用（version+1）
//   node scripts/style-new.mjs --preset classical-gongbi --print

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const flag = (a, n, d = null) => { const i = a.indexOf(n); return i >= 0 && a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : d; };
export const SCHEMA_VERSION = 4;

const SCENE_NEG = 'people, human figures, characters, crowds, silhouettes of people, hands';

export const PRESETS = {
  'qing-garden-photo': {
    label: { zh: '清代园景 · 写实剧照', en: 'Qing garden, photographic' },
    medium: 'photo',
    render: 'Photographic rendering: true-to-life colour and white balance, natural materials with real weight and creases, visible weave in silk, satin and coarse cotton, real surface micro-detail, no stylisation.',
    person: { skin: 'Real skin: visible pores, fine lines, uneven tone and a natural sheen, no retouching; hair as individual strands.' },
    place: { world: '18th-century Qing-era Chinese aristocratic garden household: grey brick walls, carved lattice windows, painted timber pavilions over water, stone-slab paths, willow and bamboo.' },
    palette: 'muted ink-blue, celadon, apricot and grey-green; low saturation, natural daylight white balance',
    neg: {
      defect: 'text, watermark, logo, extra fingers, malformed hands, deformed faces, duplicated limbs, oversaturated colour, HDR, heavy vignette',
      medium: 'illustration, anime, cel-shading, 3D render, CGI, plastic or waxy skin, over-smooth airbrushed skin, modern objects, zippers, printed modern patterns',
      scene: SCENE_NEG,
    },
    rules: { sceneUsesMediumNeg: true },
    notes: '角色端 = render + person.skin + palette；场景端 = place.world + render + palette；道具端 = render + palette。',
  },
  'classical-gongbi': {
    label: { zh: '古典工笔重彩', en: 'Classical gongbi' },
    medium: 'drawn',
    render: 'Chinese gongbi painting technique: fine even ink outline, layered mineral pigment, gilded details, flat decorative surfaces, ornament drawn as pattern rather than rendered texture.',
    person: { skin: 'Faces built from fine even outline and flat pigment layers: pale ground, a single blush at the cheeks, no rendered pores; hair drawn as fine parallel strands.' },
    place: { world: 'An imperial-era Chinese garden household: whitewashed walls with grey tile roofs, carved wooden lattice, painted beams, stone terraces, peonies and old pines.' },
    palette: 'azurite blue, malachite green, cinnabar red, shell white and old gold; flat even coverage',
    neg: {
      defect: 'text, watermark, logo, extra fingers, malformed hands, deformed faces, duplicated limbs, muddy colour, blotchy pigment, HDR, heavy vignette',
      medium: 'photograph, photorealistic, 3D render, CGI, anime, cel-shading, western oil painting, airbrushed skin, film grain',
      scene: SCENE_NEG,
    },
    rules: { sceneUsesMediumNeg: true },
    notes: '画出来的风格：角色端 look.medium 必须是 drawn，否则提示词会去写毛孔。',
  },
  'guofeng-illustration': {
    label: { zh: '国风插画', en: 'Chinese-style illustration' },
    medium: 'drawn',
    render: 'Modern Chinese-style digital illustration: clean line work, soft painterly shading, cloth and hair drawn in flowing shapes, architecture simplified into silhouettes with a few detailed accents, cinematic staging.',
    person: { skin: 'Skin painted with soft blended shading and a single blush at the cheeks, fine lines only at the eyes and lips; hair drawn in flowing shapes with a glossy highlight band.' },
    place: { world: 'A classical Chinese garden household seen as illustration: lattice windows, painted corridors, lotus pond, bamboo and rockery.' },
    palette: 'ink blue, muted vermilion, jade green and warm paper beige; medium saturation with one accent colour',
    neg: {
      defect: 'text, watermark, logo, extra fingers, malformed hands, deformed faces, duplicated limbs, oversaturated colour, HDR, heavy vignette',
      medium: 'photograph, photorealistic, 3D render, CGI, anime, cel-shading, western cartoon, airbrushed skin',
      scene: SCENE_NEG,
    },
    rules: { sceneUsesMediumNeg: true },
    notes: '画出来的风格；比工笔更接近现代插画，适合节奏快的短剧。',
  },
  'guofeng-cg3d': {
    label: { zh: '国风 CG · 3D 电影', en: 'Chinese-style CG 3D cinematic' },
    medium: '3d',
    render: 'Cinematic 3D CG rendering in the Chinese-style blockbuster look: physically-based materials, cloth, wood and metal built from real fibres and surfaces, volumetric light, lens bloom and true depth of field, film-grade colour grading. High detail, crisp material definition, high resolution.',
    person: { skin: 'Real skin texture: visible pores, fine lines and a natural sheen, never plastic or waxy; subsurface scattering at the ear rims and lips. Faces clean and beautiful: soft even light, no grime, sweat or blemishes. Hair built from real individual fibres.' },
    place: { world: 'An imperial-era Chinese palace-and-garden world built as a 3D environment: glazed tile roofs, carved timber lattice, lake pavilions on stone bridges, hanging lanterns, willow, plum and rockery.' },
    palette: 'jade green, imperial red, gold leaf and deep lacquer black; cinematic teal-and-amber balance with controlled saturation',
    neg: {
      defect: 'text, watermark, logo, extra fingers, malformed hands, deformed faces, duplicated limbs, oversaturated colour, HDR halos, heavy vignette',
      medium: 'photograph, photorealistic still, flat 2D illustration, anime, cel-shading, watercolour, rough sketch, low-poly, blurry texture, jpeg artefacts',
      scene: SCENE_NEG,
    },
    rules: { sceneUsesMediumNeg: true },
    notes: '3D 介质：角色端按 photo 处理（写皮肤层、禁平面插画），场景端拼 place.world + render + palette。',
  },
};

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
      person: { ...p.person },
      place: { ...p.place },
      palette: p.palette,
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
      person: { ...(p.person ?? { skin: p.renderChar ?? '' }) },
      place: { ...(p.place ?? { world: p.world ?? '' }) },
      palette: p.palette,
      neg: {
        defect: p?.neg?.defect ?? '',
        medium: p?.neg?.medium ?? '',
        scene: p?.neg?.scene ?? SCENE_NEG,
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
  console.log(`✓ ${outPath}（${doc.profile.id} · medium=${doc.profile.medium} · v${doc.profile.version} · schema v${SCHEMA_VERSION}）`);
  console.log(`  下一步：node scripts/style-plan.mjs --style ${outPath}`);
}
