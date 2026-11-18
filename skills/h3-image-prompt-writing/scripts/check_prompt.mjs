#!/usr/bin/env node
/**
 * check_prompt.mjs — MiniMax-H3-Image prompt 机械规则检查器。
 *
 * 只抓机械性错误：画幅行 / 画幅字面量泄漏、指令语气、质量词、引号配平、
 * 负向字段（cfg=1 无负向通道）、markdown 结构、卡类误带文字与零文字声明、
 * 编辑段落结构与 <Picture N> / <Subject N> 标注。
 *
 * 它不判内容好坏——创意部分得人眼过。
 *
 * 用法：
 *   node scripts/check_prompt.mjs <file|-> [--mode t2i|edit|card] [--json] [--strict]
 *   node scripts/check_prompt.mjs --self-test        # 用 references/examples.md 回归 + 规则断言
 *
 * 退出码：0 = 无 error；1 = 有 error（--strict 下 warning 也算）；2 = 用法/IO 错误。
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const EXAMPLES = join(HERE, '..', 'references', 'examples.md')

// ── 词表 ────────────────────────────────────────────────────────────────
const RATIOS = /\b(1:1|4:3|3:4|3:2|2:3|16:9|9:16|21:9|9:21|2:1|1:2|1:3|3:1|5:4|4:5)\b/
const PIXELS = /\b\d{2,5}\s*[x×]\s*\d{2,5}\b/
const RES_WORDS = /\b(720p|1080p|1440p|2160p|uhd|4k|8k|2k|hdr)\b/i

const QUALITY_BOOSTERS = [
  'masterpiece', 'best quality', 'high quality', 'highest quality', 'top quality',
  'ultra detailed', 'ultra-detailed', 'highly detailed', 'hyper detailed', 'hyper-detailed',
  'award winning', 'award-winning', 'trending on artstation', 'professional photography',
  'perfect anatomy', '8k', '4k', 'hd', '超高清', '高清', '高质量', '高级感', '细节丰富',
  '细节拉满', '质感拉满', '大师作品', '顶级', '极品', '精致', '完美', '壁纸级', '大片',
  '高端大气', '上档次', '超清', '超精细', '电影级质感',
]

const INSTRUCTION_START = /^(create|generate|produce|render|draw|paint|design|make|please|give me)\b/i
const INSTRUCTION_MID = [
  'please', 'make sure', 'ensure that', 'you should', 'the ai', 'we want', 'i want',
  '请生成', '请画', '生成一张', '帮我', '确保', '保证', '务必', '要求是',
]

const NEGATIVE_FIELD = /(?:^|[\n\r]|\s)(?:negative prompt|negative|负面提示词|反向提示词|负向提示词)\s*[:：]/i
const NEGATION_IMPERATIVE = /\b(don't|do not|avoid|never)\b|不要|避免|禁止|严禁/i
const MARKUP_LINE = /^(#{1,6}\s|[-*•]\s|\d+\.\s)/m
const ASPECT_LINE = /aspect\s*ratio\s*[:：]\s*[\d.]/i

const POSITIONAL = [
  'upper-left', 'upper left', 'lower-left', 'lower left', 'upper-right', 'upper right',
  'lower-right', 'lower right', 'top edge', 'bottom edge', 'left side', 'right side',
  'on the left', 'on the right', 'in the centre', 'in the center', 'centre of the frame',
  'center of the frame', 'foreground', 'background', 'corner', 'across the top',
  'across the bottom', 'in front of', 'behind', 'beside', 'along the', 'on the far',
  'tucked into', 'lower third', 'upper third', 'top of the frame', 'bottom of the frame',
  'middle band', 'left panel', 'centre panel', 'center panel', 'right panel',
  'lower centre', 'lower center', 'upper centre', 'upper center', 'middle panel',
]

const LIGHT_WORDS = /\b(light|lighting|lit|illuminat|shadow|shadows|glow|sunlight|daylight|scrim|backlit|rim|highlight|specular|光线|光照|逆光|阴影)\b/i

// ── 工具 ────────────────────────────────────────────────────────────────
const stripQuoted = (s) => s.replace(/"[^"]*"/g, '""').replace(/“[^”]*”/g, '""').replace(/'[^']*'/g, "''")
const splitSentences = (s) => s.split(/(?<=[.!?。！？])\s+/).map((x) => x.trim()).filter(Boolean)
const countWords = (s) => (s.match(/[A-Za-z0-9][A-Za-z0-9'’\-]*/g) || []).length
const countCJK = (s) => (s.match(/[\u4e00-\u9fff]/g) || []).length
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const hasAny = (hay, needles) => {
  const hits = []
  for (const n of needles) {
    if (/[\u4e00-\u9fff]/.test(n)) {
      if (hay.includes(n)) hits.push(n)
    } else if (new RegExp(`\\b${escRe(n)}\\b`, 'i').test(hay)) hits.push(n)
  }
  return hits
}
const quotesIn = (s) => [
  ...[...s.matchAll(/"([^"]*)"/g)].map((m) => m[1]),
  ...[...s.matchAll(/'([^']{3,})'/g)].map((m) => m[1]),
]
const hasZeroText = (s) =>
  /no text|no lettering|no letters|contains no text|without any text|no labels|没有文字|无文字|不要文字/i.test(s)

// ── 检查 ────────────────────────────────────────────────────────────────
function check(raw, mode) {
  const errors = []
  const warnings = []
  const E = (code, message, detail) => errors.push({ code, message, detail })
  const W = (code, message, detail) => warnings.push({ code, message, detail })

  const text = raw.trim()
  if (!text) {
    E('E_EMPTY', 'prompt 为空')
    return { errors, warnings, stats: {} }
  }

  const prose = stripQuoted(text)
  const sentences = splitSentences(text)
  const words = countWords(prose)
  const cjk = countCJK(prose)
  const lower = prose.toLowerCase()
  const pictures = [...text.matchAll(/<picture\s*(\d+)>/gi)].map((m) => Number(m[1]))
  const subjects = [...text.matchAll(/<subject\s*(\d+)>/gi)].map((m) => Number(m[1]))

  // ── 通用 ──
  if (ASPECT_LINE.test(text) || /^aspect\s*ratio\s*[:：]/im.test(text)) {
    E('E_ASPECT_LINE', 'prompt 里不许出现 "Aspect ratio:" 行——比例走 width/height', '')
  }
  if (RATIOS.test(prose)) {
    W('W_RATIO_WORD', '描述里出现画幅字面量：比例走参数，写进描述只是噪声（与画布比例冲突时删掉）', (prose.match(RATIOS) || [])[0])
  }
  if (PIXELS.test(prose)) {
    W('W_PIXEL_WORD', '描述里出现像素尺寸：分辨率走 width/height', (prose.match(PIXELS) || [])[0])
  }
  if (RES_WORDS.test(prose)) {
    E('E_RES_WORD', '描述里出现分辨率词（4K/8K/1080p…）：分辨率走参数', (prose.match(RES_WORDS) || [])[0])
  }
  if (NEGATIVE_FIELD.test(text)) {
    E('E_NEGATIVE_FIELD', 'cfg=1 没有负向通道：写负向字段会被当成描述，改成正向陈述')
  }
  if (MARKUP_LINE.test(text)) {
    E('E_MARKUP', 'prompt 只能是流动散文：去掉标题、列表、编号行')
  }
  const qHits = hasAny(lower, QUALITY_BOOSTERS)
  if (qHits.length) E('E_QUALITY_BOOSTER', '官方规范禁止质量词：换成可见的颜色/材质/光', qHits.join(', '))
  if ((text.match(/"/g) || []).length % 2 !== 0) {
    E('E_UNBALANCED_QUOTES', '双引号未配对（每条要渲染的文字都要成对）')
  }
  if (/[“”]/.test(text)) W('W_CURLY_QUOTES', '使用了弯引号，规范要求直引号')
  if (NEGATION_IMPERATIVE.test(text)) {
    W('W_NEGATION', 'cfg=1 无负向通道：否定式指令改成对成片的正向陈述')
  }
  if (cjk > 0 && cjk / Math.max(1, words + cjk) > 0.15) {
    W('W_PROSE_LANG', '描述正文用英文（画面里的文字才保持原语种）', `${cjk} 个中文字符`)
  }
  if (/\.\.\.|…/.test(text)) W('W_ELLIPSIS', '描述里出现省略号：写全，不要截断')

  if (mode === 'edit') {
    if (/\n/.test(text)) E('E_EDIT_PARAGRAPH', '编辑 prompt 必须是一整段连续文字，不含换行')
    if (!pictures.length) {
      W('W_NO_PICTURE_TAG', '没写 <Picture N>：多图编辑会失去源图绑定（单图也建议显式写 Picture 1）')
    } else {
      if (pictures.some((n) => n < 1)) E('E_PICTURE_TAG', '<Picture N> 编号从 1 开始')
      if (pictures.some((n) => n > 16)) E('E_PICTURE_LIMIT', '参考图上限 16 张（<Picture 1>…<Picture 16>）')
    }
    if (!subjects.length) {
      W('W_NO_SUBJECT_TAG', '没定义 <Subject N>：改动范围与保留关系说不清')
    } else {
      const uniq = [...new Set(subjects)].sort((a, b) => a - b)
      if (uniq[uniq.length - 1] !== uniq.length) W('W_SUBJECT_TAG', '<Subject N> 编号建议从 1 连续', uniq.join(', '))
    }
    if (/第一张图|the first image|\bimage\s+[A-Z]\b|图\s*[1-9]\b(?!\s*[:：])/i.test(prose)) {
      E('E_IMAGE_REF_STYLE', '参考图一律用 <Picture N> 指代，不用「第一张图 / image A / 图 1」')
    }
    if (/^\s*(change|replace|remove|add|put|make|keep|turn|swap|edit|transform|update)\b/i.test(text)) {
      W('W_EDIT_IMPERATIVE', '编辑 prompt 叙述最终状态，不用祈使句开头（「The ... becomes ...」）')
    }
    if (!/preserv|unchanged|stays the same|remain|保持|保留|不变/i.test(text)) {
      W('W_PRESERVATION', '没写保留关系：点名什么被保住（fully preserved / partially preserved）')
    }
    if (words < 80) W('W_LENGTH', '编辑 prompt 偏短：源图定义 + 关系 + 改动容易说不清', `${words} 词`)
  } else {
    if (!hasZeroText(text) && !quotesIn(text).length) {
      W('W_NO_TEXT_DECISION', '没要文字也没声明无文字：官方要求显式写 "no text, letters or numbers"')
    }
    if (!LIGHT_WORDS.test(text)) W('W_LIGHT', '缺光照描述：光是必须显式交代的一句')
    const posCount = POSITIONAL.filter((p) => lower.includes(p)).length
    if (posCount < 4) W('W_POSITIONS', '位置短语偏少：元素会扎堆中间（先版式后细节）', `${posCount} 个`)
    const iHits = hasAny(lower, INSTRUCTION_MID)
    if (iHits.length) E('E_INSTRUCTION', '描述只能陈述画面里有什么，不能下指令', iHits.join(', '))

    if (mode === 'card') {
      const q = quotesIn(text)
      if (q.length) E('E_TEXT_IN_CARD', '角色卡/场景卡/道具卡必须零文字：引号文字会被视频模型烙进画面', q.join(' / '))
      if (!hasZeroText(text)) E('E_NO_ZERO_TEXT', '卡类必写零文字声明："The image contains no text, letters or numbers."')
      if (!/panels|rows|columns|sheet|three-view|3-view|三视图/i.test(text)) {
        W('W_CARD_LAYOUT', '卡类未见版式描述（panels / rows / reference sheet）')
      }
      if (!/background|backdrop|纯底|纯色背景/i.test(text)) W('W_CARD_BG', '卡类需要交代单一纯净背景')
      if (!/full[- ]body|head to toe|全身/i.test(text)) W('W_CARD_FULLBODY', '卡类建议写明全身（full body）')
      if (words < 100) W('W_LENGTH', '卡类描述偏短：体格、每件衣物与材质都要写到', `${words} 词`)
    } else {
      if (INSTRUCTION_START.test(text)) E('E_INSTRUCTION_START', '开篇不能是祈使句：写画面本身，不写下指令')
      if (words < 180) W('W_LENGTH', '篇幅偏短：官方家族吃得下完整长描述（400–500 词是正常量级）', `${words} 词`)
      if (sentences.length < 8) W('W_SENTENCES', '句子偏少：布局、主体、材质、光各需要交代', `${sentences.length} 句`)
    }
  }

  return {
    errors,
    warnings,
    stats: {
      words,
      sentences: sentences.length,
      cjkChars: cjk,
      quotes: quotesIn(text).length,
      pictures: pictures.length,
      subjects: [...new Set(subjects)].length,
    },
  }
}

// ── 自检 ────────────────────────────────────────────────────────────────
function extractBlocks(md) {
  const lines = md.split('\n')
  const out = { good: [], bad: [] }
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    let bucket = null
    if (/\*\*✅/.test(l)) bucket = 'good'
    else if (/\*\*❌/.test(l)) bucket = 'bad'
    if (!bucket) continue
    const modeHint = (l.match(/mode=(t2i|edit|card)/) || [])[1] || null
    let j = i + 1
    while (j < lines.length && lines[j].trim() === '') j++
    const para = []
    while (j < lines.length && lines[j].startsWith('> ')) {
      para.push(lines[j].slice(2))
      j++
    }
    if (para.length) out[bucket].push({ text: para.join(' '), mode: modeHint })
  }
  return out
}

function selfTest() {
  const md = readFileSync(EXAMPLES, 'utf8')
  const { good, bad } = extractBlocks(md)
  let pass = 0
  let fail = 0
  const ok = (name, cond, detail = '') => {
    if (cond) { pass++; console.log(`  ✓ ${name}`) }
    else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
  }

  ok('examples.md 里找到完整长度好样本', good.length >= 3, `${good.length} 个`)
  ok('examples.md 里找到差样本', bad.length >= 2, `${bad.length} 个`)

  for (const [i, item] of good.entries()) {
    const mode = item.mode || 't2i'
    const r = check(item.text, mode)
    const errs = r.errors.map((e) => e.code + ':' + e.detail).join('; ')
    ok(`✅ 样本 #${i + 1}（${mode}）无 error`, r.errors.length === 0, errs)
    if (r.warnings.length) console.log(`      warning: ${r.warnings.map((w) => w.code).join(', ')}`)
  }

  for (const [i, item] of bad.entries()) {
    const mode = item.mode || 't2i'
    const r = check(item.text, mode)
    ok(`❌ 样本 #${i + 1}（${mode}）确实被判出问题`, r.errors.length + r.warnings.length > 0,
      '弱样本居然全绿，检查器可能失效')
  }

  // 规则级断言（不依赖 examples.md 的写法）
  const goodT2i = good.find((g) => (g.mode || 't2i') === 't2i')?.text || ''
  const goodEdit = good.find((g) => g.mode === 'edit')?.text || ''
  const codes = (r) => [...r.errors.map((e) => e.code), ...r.warnings.map((w) => w.code)]
  ok('空 prompt 报 E_EMPTY', codes(check('', 't2i')).includes('E_EMPTY'))
  ok('画幅行报 E_ASPECT_LINE', codes(check(goodT2i + ' Aspect ratio: 3:4', 't2i')).includes('E_ASPECT_LINE'))
  ok('负向字段报 E_NEGATIVE_FIELD', codes(check(goodT2i + ' Negative prompt: blurry', 't2i')).includes('E_NEGATIVE_FIELD'))
  ok('质量词报 E_QUALITY_BOOSTER', codes(check('A poster of a cat, masterpiece, best quality.', 't2i')).includes('E_QUALITY_BOOSTER'))
  ok('指令开篇报 E_INSTRUCTION_START', codes(check('Create a poster of a cat on a wall.', 't2i')).includes('E_INSTRUCTION_START'))
  ok('markdown 列表报 E_MARKUP', codes(check('A poster of a cat.\n- glossy red wall\n- soft light', 't2i')).includes('E_MARKUP'))
  ok('卡类带引号文字报 E_TEXT_IN_CARD', codes(check(goodT2i.replace(/^A /, 'A ') + ' A label reads "MIA" on the wall.', 'card')).includes('E_TEXT_IN_CARD'))
  ok('卡类缺零文字声明报 E_NO_ZERO_TEXT', codes(check('A character reference sheet in three panels on a plain background, full body, soft light.', 'card')).includes('E_NO_ZERO_TEXT'))
  ok('编辑多段报 E_EDIT_PARAGRAPH', codes(check('The cup in <Picture 1> is <Subject 1>.\n<Subject 1> becomes blue.', 'edit')).includes('E_EDIT_PARAGRAPH'))
  ok('编辑用「第一张图」报 E_IMAGE_REF_STYLE', codes(check('Change the sky in the first image to a sunset.', 'edit')).includes('E_IMAGE_REF_STYLE'))
  ok('编辑缺 <Picture N> 给 warning', goodEdit && codes(check(goodEdit.replace(/<Picture \d>/g, 'the source'), 'edit')).includes('W_NO_PICTURE_TAG'))
  ok('好样本本身不误报 E-level', good.every((g) => check(g.text, g.mode || 't2i').errors.length === 0))

  console.log(`\n${fail === 0 ? '✓' : '✗'} check_prompt --self-test：${pass} 通过 / ${fail} 失败`)
  return fail === 0 ? 0 : 1
}

// ── CLI ────────────────────────────────────────────────────────────────
function main(argv) {
  const args = argv.slice(2)
  if (args.includes('--self-test')) return selfTest()

  const modeIdx = args.indexOf('--mode')
  const mode = modeIdx >= 0 ? args[modeIdx + 1] : 't2i'
  if (!['t2i', 'edit', 'card'].includes(mode)) {
    console.error(`未知 mode：${mode}（t2i | edit | card）`)
    return 2
  }
  const json = args.includes('--json')
  const strict = args.includes('--strict')
  const file = args.find((a) => !a.startsWith('--') && a !== mode)

  let raw
  try {
    raw = !file || file === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(file), 'utf8')
  } catch (e) {
    console.error(`读取失败：${e.message}`)
    return 2
  }

  const r = check(raw, mode)
  const failed = r.errors.length > 0 || (strict && r.warnings.length > 0)

  if (json) {
    console.log(JSON.stringify({ mode, ok: !failed, ...r }, null, 2))
  } else {
    const s = r.stats
    console.log(
      `check_prompt [${mode}] · ${s.words ?? 0} 词 / ${s.sentences ?? 0} 句 / ` +
      `${s.quotes ?? 0} 条引号文字 / ${s.pictures ?? 0} 张 Picture`,
    )
    for (const e of r.errors) console.log(`  ✗ ${e.code}  ${e.message}${e.detail ? '  → ' + e.detail : ''}`)
    for (const w of r.warnings) console.log(`  ⚠ ${w.code}  ${w.message}${w.detail ? '  → ' + w.detail : ''}`)
    if (!r.errors.length && !r.warnings.length) console.log('  ✓ 机械规则全过（创意部分仍需人眼过）')
    console.log(
      `\n${failed ? '✗ 不通过' : '✓ 通过'}：${r.errors.length} error / ${r.warnings.length} warning` +
      (strict ? '（--strict：warning 也算失败）' : ''),
    )
  }
  return failed ? 1 : 0
}

process.exit(main(process.argv))
