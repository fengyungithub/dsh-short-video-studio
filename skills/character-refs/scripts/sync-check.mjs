#!/usr/bin/env node
// sync-check —— 上游 cast.json 与下游 intake.json 的对账。
//
// 为什么要有这一步：character-refs 不依赖 novel-characters（输入只有「一段话描述」），
// 所以 cast 卡里的设计清单（发簪、耳坠、团扇、穿旧感……）只能靠人/模型转写进 intake。
// 转写会丢东西，而两边都发现不了。这个脚本把「丢」变成可检测的：
//
//   期望 = cast.image.sheet 的细节条清单（RIGHT-BOTTOM ZONE 里 "figures:" 之后那串分号项）
//         + cast.image.prompt 里的设计短语（可选，--prompt 打开）
//   实有 = intake 各槽的英文正文（identity/face/hair/build/skin/outfit.top/bottom/details/backCue）
//
// 判定：一项期望里的内容词有 ≥60% 出现在 intake 里 = 覆盖；否则缺。
// 只出现在 backCue 的算「仅背面层」——正面视图看不到，仍然报出来。
//
// 用法：
//   node sync-check.mjs <cast.json> <intake.json> [--char 名字] [--strict] [--json]

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const readJson = (p) => JSON.parse(readFileSync(resolve(p), 'utf8'));

/** 功能词：不参与命中判断（否则 “the / of / its” 会把任何一项都判成覆盖）。 */
const STOP = new Set((
  'a an the and or of with at on in its their his her to for from by is are be as that this these those ' +
  'one two three four five both same very only just also into over under near around against along across ' +
  'which whose where when while it they them we you he she i not no nor but if then than so such can may will'
).split(/\s+/));

/** 英文文本 → 内容词（小写、去功能词、长度 ≥3）。 */
export function contentWords(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP.has(w));
}

/** 从 image.sheet 里取「细节条」清单：figures: A; B; C. */
export function detailStripOf(sheet) {
  const s = String(sheet ?? '');
  const i = s.indexOf('figures:');
  if (i < 0) return [];
  const tail = s.slice(i + 'figures:'.length);
  const end = tail.search(/\.\s+(If these details|If the|Plain pure white|Balanced composition)/);
  const body = end >= 0 ? tail.slice(0, end) : tail;
  return body
    .split(';')
    .map((x) => x.trim().replace(/^[-–—]\s*/, '').replace(/\.$/, '').trim())
    .filter((x) => x.length > 2);
}

/** 从 image.prompt 里取「设计短语」：把句子拆成 "wears / with / tucked / hangs / knotted / holding" 这类实体的从句。
 *  只取包含具体物件的分句，避免把取景/光照句当设计清单。 */
export function designPhrasesOf(prompt) {
  const s = String(prompt ?? '');
  const parts = s.split(/[;.]\s+/).map((x) => x.trim()).filter(Boolean);
  const keep = /(wears|folded|tucked|hangs|knotted|carries|holds|holding|tied|pinned|sleeve|collar|cuff|skirt|trousers|shoes|hair|pin|pendant|cord|sash|thimble|handkerchief|vest|jacket|robe)/i;
  const drop = /(three-quarter view|plain neutral background|key light|depth of field|palette|silhouette|readable|centred|framed)/i;
  return parts.filter((x) => keep.test(x) && !drop.test(x));
}

const SLOTS = [
  ['identity', (x) => x?.identity?.en],
  ['face', (x) => x?.face?.en],
  ['hair', (x) => x?.hair?.en],
  ['build', (x) => x?.build?.en],
  ['skin', (x) => x?.skin?.en],
  ['outfit.top', (x) => x?.outfit?.top?.en],
  ['outfit.bottom', (x) => x?.outfit?.bottom?.en],
  ['details', (x) => (Array.isArray(x?.outfit?.details) ? x.outfit.details.map((d) => d?.en).join('; ') : '')],
];

/** 常用设计物件词：只有出现在这里的词，才被当成「intake 多出来的设计」。 */
const DESIGN_VOCAB = new Set((
  'hairpin pin earring earrings pearl pearls fan thimble sash handkerchief kerchief veil bracelet bangle ring ' +
  'necklace pendant cord ribbon shoe boot sock collar cuff sleeve skirt trousers vest jacket robe coat belt hat ' +
  'cap crown jade lock buckle tassel embroidery pattern weave scar mole freckle tattoo wound bandage badge patch ' +
  'stain dirt scuff wrinkle pleat hem edge braid braids bun buns button buttons closure placket lapel pocket hem ' +
  'knee wrist ankle neckline waistline shoulder seam trim lining fur'
).split(/\s+/));

/** 每个槽单独成文本，用于判断「只在某一层命中」。 */
function slotTexts(intake) {
  const main = {};
  for (const [k, get] of SLOTS) main[k] = String(get(intake) ?? '');
  const back = String(intake?.backCue?.en ?? '');
  return { main, back };
}

// 允许简单的复数后缀：shoe ↔ shoes、cuff ↔ cuffs、braid ↔ braids
const hasWord = (haystack, w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:s|es)?\\b`, 'i').test(haystack);
const vocabWordsOf = (words) => words.filter((w) => DESIGN_VOCAB.has(w));
const countWords = (haystack, words) => words.filter((w) => hasWord(haystack, w)).length;

/**
 * 对账。
 * @param cast      cast.json
 * @param intake    intake.json
 * @param opts      { char?: string, includePrompt?: boolean }
 */
export function syncReport(cast, intake, opts = {}) {
  const chars = Array.isArray(cast?.characters) ? cast.characters : [];
  const wanted = String(opts.char ?? intake?.name ?? '').trim();
  const hitChar = chars.find((c) => String(c?.name ?? '').trim() === wanted);
  if (!hitChar) {
    return { ok: false, error: `cast 里没有叫「${wanted}」的角色（可用：${chars.map((c) => c?.name).join('、')}）` };
  }

  const expected = [];
  for (const item of detailStripOf(hitChar?.image?.sheet)) expected.push({ item, source: 'sheet 细节条' });
  if (opts.includePrompt) {
    for (const item of designPhrasesOf(hitChar?.image?.prompt)) expected.push({ item, source: 'image.prompt' });
  }

  const { main, back } = slotTexts(intake);
  const mainText = Object.values(main).join(' ');
  const allText = `${mainText} ${back}`;
  const castText = `${hitChar?.image?.prompt ?? ''} ${hitChar?.image?.sheet ?? ''}`;

  const rows = expected.map(({ item, source }) => {
    const words = contentWords(item);
    const uniq = [...new Set(words)];
    // 双条件：① 这一项的「头词」（最早出现的物件词）必须出现在该组文本里，② 内容词覆盖 ≥50%。
    // 只看覆盖度会被共用词骗（金锁的 gold、发髻的 bun 都会给发簪当证据）；
    // 没有物件词可抓的项（如 “loose low knot and escaping strands”）退回只按覆盖度判。
    const vocab = vocabWordsOf(uniq);
    const headVocab = vocab[0] ?? null;
    const mainHits = countWords(mainText, uniq);
    const backHits = countWords(back, uniq);
    const mainRatio = uniq.length ? mainHits / uniq.length : 1;
    const backRatio = uniq.length ? backHits / uniq.length : 1;
    const vocabInMain = headVocab ? hasWord(mainText, headVocab) : true;
    const vocabInBack = headVocab ? hasWord(back, headVocab) : true;
    const mainOk = vocabInMain && mainRatio >= 0.5;
    const backOk = vocabInBack && backRatio >= 0.5;
    const status = mainOk ? 'ok' : (backOk ? 'back-only' : 'missing');
    const missing = uniq.filter((w) => !hasWord(mainText, w) && !hasWord(back, w));
    const slots = Object.entries(main)
      .map(([k, t]) => [k, countWords(t, uniq)])
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k);
    return { item, source, status, ratio: mainRatio, headVocab, missing, where: slots.length ? slots.join('/') : '—' };
  });

  const coveredN = rows.filter((r) => r.status === 'ok').length;
  const missingRows = rows.filter((r) => r.status === 'missing');
  const onlyBackRows = rows.filter((r) => r.status === 'back-only');

  // intake 多出来的「设计物件词」（cast 里没有）——只报设计名词，避免 year/old/woman 这种措辞差异噪音
  const castWords = new Set(contentWords(castText));
  const intakeWords = [...new Set(contentWords(`${mainText} ${back}`))];
  const isDesignWord = (w) => DESIGN_VOCAB.has(w) || DESIGN_VOCAB.has(w.replace(/s$/, ''));
  const extras = intakeWords.filter((w) => isDesignWord(w) && !castWords.has(w) && !castWords.has(w.replace(/s$/, ''))).slice(0, 20);

  return {
    ok: true,
    name: hitChar.name,
    expected: rows,
    covered: coveredN,
    total: rows.length,
    missing: missingRows,
    onlyBack: onlyBackRows,
    extras,
  };
}

/** 终端友好输出。 */
export function formatReport(r) {
  if (!r?.ok) return `✗ ${r?.error ?? '对账失败'}`;
  const out = [];
  out.push(`== ${r.name} · sync-check（cast ↔ intake）`);
  out.push(`期望 ${r.total} 项（来自 ${[...new Set(r.expected.map((e) => e.source))].join(' / ')}），覆盖 ${r.covered}/${r.total}`);
  for (const row of r.expected) {
    const mark = row.status === 'ok' ? '✓' : (row.status === 'back-only' ? '◐' : '✗');
    const tail = row.status === 'ok'
      ? `（${row.where}）`
      : (row.status === 'back-only'
        ? '仅写在背面线索里，正面/侧面视图看不到'
        : `缺：${row.missing.join(', ') || '—'}`);
    out.push(`  ${mark} ${row.item}  ${tail}`);
  }
  if (r.extras.length) out.push(`intake 独有（cast 里没有，可能是转写时加的）：${r.extras.join(', ')}`);
  if (r.missing.length) out.push(`\n结论：${r.missing.length} 项没进 intake。补进对应槽后重跑；参考图不会画出没写进去的东西。`);
  if (r.onlyBack.length) out.push(`\n注意：${r.onlyBack.length} 项只落在背面线索里（◐），正面与侧面不会出现——要正脸也带上，得写进 hair/face/outfit。`);
  if (!r.missing.length && !r.onlyBack.length) out.push('\n结论：cast 的设计清单已全部进入正面层（✓ 全部覆盖）。');
  return out.join('\n');
}

// --- 直接跑（便于不经过 CLI 调试） ---
if (import.meta.url === `file://${process.argv[1]}`) {
  const [castPath, intakePath, ...rest] = process.argv.slice(2);
  if (!castPath || !intakePath) {
    console.log('用法：node sync-check.mjs <cast.json> <intake.json> [--char 名字] [--include-prompt] [--strict] [--json]');
    process.exit(2);
  }
  const flag = (n, d = null) => { const i = rest.indexOf(n); return i >= 0 && rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[i + 1] : d; };
  const r = syncReport(readJson(castPath), readJson(intakePath), {
    char: flag('--char'),
    includePrompt: rest.includes('--include-prompt'),
  });
  if (rest.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else console.log(formatReport(r));
  process.exit(!r.ok ? 2 : (rest.includes('--strict') && (r.missing.length || r.onlyBack.length) ? 1 : 0));
}
