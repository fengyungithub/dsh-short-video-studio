/**
 * scripts/smoke-image-prompt-skill.mjs — 图片提示词 skill 契约冒烟（qwen + h3-image 两个）。
 *
 * 对每个 skill 校验：
 *  1) SKILL.md / meta.yaml / references / scripts 真实存在且非空；
 *  2) SKILL.md frontmatter 合规（name=目录名、description ≤1024 且无尖括号、只含白名单键、含触发词）；
 *  3) meta.yaml 必备字段齐全、version 是三段版本号、source 标了官方出处；
 *  4) SKILL.md 引用表里列的 references/scripts 路径都存在（防止文档指向已改名/删掉的文件）；
 *  5) 各自的 check_prompt.mjs --self-test 通过（示例回归，0 error）；
 *  6) 内容级要点（官方原文已搬运 / 本地适配节写了必写的口径）。
 * 另校验路由接线：image-generate 提到两个 skill；qwen skill 指向 h3-image（反之亦然）。
 *
 * 用法：node scripts/smoke-image-prompt-skill.mjs
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const META_NEED = [
  'display-name-zh', 'version', 'tag-en', 'tag-cn',
  'complete-tags-en', 'complete-tags-cn',
  'summary-en', 'summary-cn', 'desc-en', 'desc-cn', 'source', 'source-original',
]
const ALLOWED_FM_KEYS = new Set(['name', 'description', 'license', 'metadata', 'compatibility', 'whenToUse'])

const SKILLS = [
  {
    dir: 'qwen-image-prompt-writing',
    files: [
      'SKILL.md',
      'meta.yaml',
      'references/t2i-spec.md',
      'references/edit-spec.md',
      'references/examples.md',
      'references/studio-mapping.md',
      'scripts/check_prompt.mjs',
    ],
    bigFiles: {},
    trigger: /提示词增强|提示词优化|扩写/,
    linter: { script: 'scripts/check_prompt.mjs', minPass: 6 },
    minCited: 4,
    mustInclude: [
      { path: 'SKILL.md', needles: ['qwen-image-21', 'h3-image-prompt-writing'] },
    ],
  },
  {
    dir: 'h3-image-prompt-writing',
    files: [
      'SKILL.md',
      'meta.yaml',
      'references/t2i-en.txt',
      'references/edit-en.txt',
      'references/plugin-integration.md',
      'references/examples.md',
      'scripts/check_prompt.mjs',
    ],
    // 官方原文是搬运件：太小 ⇒ 截断或 404 占位
    bigFiles: { 'references/t2i-en.txt': 6000, 'references/edit-en.txt': 7000 },
    trigger: /提示词|画面描述|出图/,
    linter: { script: 'scripts/check_prompt.mjs', minPass: 12 },
    minCited: 4,
    mustInclude: [
      {
        path: 'SKILL.md',
        needles: ['minimax-h3-image-', 'qwen-image-prompt-writing', 'comfy_generate_image', 'comfy_render', 'Picture', 'Pruna'],
      },
      {
        path: 'references/plugin-integration.md',
        needles: [
          'minimax-h3-image-', 'qwen-image-21', 'cfg=1', 'Picture 1', '16',
          'width', 'comfy_generate_image', 'comfy_render', 'Pruna',
          'The image contains no text, letters or numbers',
        ],
      },
      {
        path: 'references/t2i-en.txt',
        needles: ['# Text-to-image prompt writing guide', 'A scene with physical contact', 'A finished data dashboard'],
      },
      {
        path: 'references/edit-en.txt',
        needles: ['# Reference-image edit prompt writing guide', 'Local color edit', 'property transfer'],
      },
    ],
  },
]

let pass = 0
let fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}

function checkSkill(cfg) {
  const dir = join(root, 'skills', cfg.dir)
  const read = (p) => readFileSync(join(dir, p), 'utf8')
  const exists = (p) => existsSync(join(dir, p))

  // ── 1. 文件骨架 ──────────────────────────────────────────────────────
  console.log(`\n[${cfg.dir}] 1. 文件骨架`)
  ok('skill 目录存在', existsSync(dir))
  for (const f of cfg.files) {
    const full = join(dir, f)
    const min = cfg.bigFiles?.[f] ?? 200
    const size = existsSync(full) ? statSync(full).size : 0
    ok(`${f} 存在且 ≥${min}B`, existsSync(full) && size >= min, existsSync(full) ? `只有 ${size}B` : '缺失')
  }

  // ── 2. frontmatter ──────────────────────────────────────────────────
  console.log(`[${cfg.dir}] 2. SKILL.md frontmatter`)
  const skillMd = read('SKILL.md')
  const fm = (skillMd.match(/^---\n([\s\S]*?)\n---\n/) || [])[1] || ''
  ok('有 frontmatter', !!fm)
  const meta = Object.fromEntries(
    fm.split('\n')
      .filter((l) => /^[a-zA-Z-]+:/.test(l))
      .map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]),
  )
  ok('name 等于目录名', meta.name === cfg.dir, `实际 ${meta.name}`)
  ok('description 存在', !!meta.description)
  ok('description ≤ 1024 字符', (meta.description || '').length <= 1024, `${(meta.description || '').length} 字符`)
  ok('description 无尖括号', !/[<>]/.test(meta.description || ''))
  ok('description 含触发词', cfg.trigger.test(meta.description || ''))
  const oddKeys = Object.keys(meta).filter((k) => !ALLOWED_FM_KEYS.has(k))
  ok('frontmatter 只用白名单键', oddKeys.length === 0, oddKeys.join(', '))

  // ── 3. meta.yaml ──────────────────────────────────────────────────────
  console.log(`[${cfg.dir}] 3. meta.yaml`)
  const metaYaml = read('meta.yaml')
  for (const k of META_NEED) ok(`有 ${k}`, new RegExp(`^${k}:`, 'm').test(metaYaml))
  ok('version 是三段版本号', /^version:\s*\d+\.\d+\.\d+\s*$/m.test(metaYaml), (metaYaml.match(/^version:.*$/m) || [])[0])
  ok('source 标了官方出处', /^source:\s*official-adapted\s*$/m.test(metaYaml) && /^source-original:\s*https?:\/\//m.test(metaYaml))

  // ── 4. 文档引用的路径都存在 ────────────────────────────────────────────
  console.log(`[${cfg.dir}] 4. SKILL.md 引用表路径`)
  const cited = [...skillMd.matchAll(/`((?:references|scripts)\/[^`]+)`/g)].map((m) => m[1])
  const uniqCited = [...new Set(cited)]
  ok('引用表非空', uniqCited.length >= cfg.minCited, `${uniqCited.length} 条`)
  for (const p of uniqCited) ok(`引用存在：${p}`, exists(p))

  // ── 5. 检查器自检 ─────────────────────────────────────────────────────
  if (cfg.linter) {
    console.log(`[${cfg.dir}] 5. ${cfg.linter.script} --self-test`)
    const res = spawnSync(process.execPath, [join(dir, cfg.linter.script), '--self-test'], { encoding: 'utf8' })
    ok('self-test 退出码 0', res.status === 0, `status=${res.status}`)
    ok('self-test 无失败项', !/✗/.test(res.stdout || ''), (res.stdout || '').trim().split('\n').slice(-1)[0])
    const m = (res.stdout || '').match(/(\d+) 通过 \/ (\d+) 失败/)
    ok(`self-test 至少 ${cfg.linter.minPass} 项通过`, m && Number(m[1]) >= cfg.linter.minPass, m ? `${m[1]} 通过` : '未解析到统计行')
  }

  // ── 6. 内容级要点 ─────────────────────────────────────────────────────
  console.log(`[${cfg.dir}] 6. 内容级要点`)
  for (const { path, needles } of cfg.mustInclude || []) {
    const text = exists(path) ? read(path) : ''
    for (const n of needles) ok(`${path} 含「${n}」`, text.includes(n))
  }
}

// ── 逐个 skill ───────────────────────────────────────────────────────────
for (const cfg of SKILLS) {
  console.log(`\n═══ ${cfg.dir} ═══`)
  try {
    checkSkill(cfg)
  } catch (e) {
    fail++
    console.log(`  ✗ 校验抛异常：${e?.message || e}`)
  }
}

// ── 7. 路由接线 ──────────────────────────────────────────────────────────
console.log('\n[路由] image-generate ⇄ 两个提示词 skill')
const readRoot = (p) => readFileSync(join(root, p), 'utf8')
const imageGen = readRoot('skills/image-generate/SKILL.md')
ok('image-generate 提到 h3-image-prompt-writing', imageGen.includes('h3-image-prompt-writing'))
ok('image-generate 提到 qwen-image-prompt-writing', imageGen.includes('qwen-image-prompt-writing'))
ok('image-generate 说明家族判定入口', /comfy_list_workflows|设置页/.test(imageGen))

console.log('\n[路由] qwen ⇄ h3-image 互指')
const qwenSkill = readRoot('skills/qwen-image-prompt-writing/SKILL.md')
const h3Skill = readRoot('skills/h3-image-prompt-writing/SKILL.md')
ok('qwen skill 指向 h3-image-prompt-writing', qwenSkill.includes('h3-image-prompt-writing'))
ok('h3 skill 指向 qwen-image-prompt-writing', h3Skill.includes('qwen-image-prompt-writing'))
ok('两处都写了家族前缀', qwenSkill.includes('minimax-h3-image-') && h3Skill.includes('qwen-image-21-'))

console.log(`\n${fail === 0 ? '✓' : '✗'} smoke-image-prompt-skill：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
