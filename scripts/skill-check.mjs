#!/usr/bin/env node
/**
 * skill-check.mjs — static (no-execution) analysis half of the skill auto-debug tool.
 *
 * USAGE
 *   node scripts/skill-check.mjs <skill-dir-or-name> [--json] [--quiet]
 *   node scripts/skill-check.mjs --selftest
 *
 *   <skill-dir-or-name> is resolved as: an existing directory (path); then `skills/<name>`;
 *   then `~/.dsh/skills/<name>`. Not found => exit 2.
 *
 *   --json     print ONE JSON object to stdout (schemaVersion 1; shape documented below)
 *   --quiet    human report only: suppress info-level issues and the per-section detail
 *   --selftest run the built-in assertions (no skill argument needed)
 *   --help     usage
 *
 * EXIT CODES
 *   0  only info/minor issues
 *   1  any blocker or major issue
 *   2  usage / parse failure (unknown flag, skill not found, unreadable SKILL.md)
 *
 * CHECKS (all grounded in file text; no model calls, no writes)
 *   1  SKILL.md + YAML front-matter (name/description/whenToUse; name === dir name)
 *   2  meta.yaml required keys (else info)
 *   3  .dsh-studio-manifest presence (else info: external skill)
 *   4  tool mentions (inline code spans / tool-mapping table cells / fenced blocks) vs the real
 *      registry from lib/index.js + host tools; unknown => major `unknown-tool`
 *   5  param mentions inside literal-ish `tool(...)` calls: unknown => major `unknown-param`;
 *      bad enum literal => major `invalid-enum`; literal call missing required => minor
 *   6  `references/...` paths must exist (major), unused reference files (info)
 *   7  STEP headings: duplicate id => major, numeric gaps => info
 *   8  cross-skill mentions (`加载 \`<name>\`` / `skill(...)` calls) that match no skill dir
 *   9  description > 500 chars => minor; no 触发词 and no whenToUse => minor
 *
 * JSON SHAPE (--json)
 *   { schemaVersion: 1,
 *     skill: { name, dir, skillMd, hash },          // hash = sha256 of SKILL.md bytes
 *     frontMatter: { ... } | null, meta: { ... } | null,
 *     steps: [{ id, title, line }],
 *     tools: [{ name, known, usedParams: [], unknownParams: [] }],
 *     issues: [{ severity, code, message, where, fix }],
 *     summary: { blocker, major, minor, info } }
 *
 * DELIBERATE CONSERVATIVE CHOICES (documented in the task report):
 *   - a candidate token that is a *parameter name* of any registered tool (e.g. `video_node`)
 *     is never reported as an unknown tool;
 *   - a `references/x.md` that does not exist in this skill but does exist in a sibling skill
 *     is reported as info `foreign-reference` (cross-skill reference), not major;
 *   - `missing-required-param` only fires for calls that look fully literal (no …, no 或,
 *     no |, no ? optional marker) so shorthand prose calls do not nag;
 *   - cross-skill mentions are only judged on explicit load forms (`加载/load \`<name>\``,
 *     `skill(name='...')`), never on every kebab-case token (which is mostly prose vocab);
 *   - a `STEP 1–2` heading covers both ids for gap detection (no false `step-gap`);
 *   - a reference file counts as "used" when its bare basename/stem is mentioned, because
 *     skills often cite `voice-audition.md` instead of the full `references/...` path.
 *
 * No writes anywhere: analysis only reads. --selftest writes a throwaway fixture under
 * os.tmpdir() and removes it again.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const HOME_SKILLS = path.join(os.homedir(), '.dsh', 'skills');
const SCHEMA_VERSION = 1;
const DESCRIPTION_BUDGET = 500; // chars of front-matter description the catalog shows the model

const SEVERITY = ['blocker', 'major', 'minor', 'info'];
const SEVERITY_RANK = Object.fromEntries(SEVERITY.map((s, i) => [s, i]));

/** Host-side tools that are not part of lib/index.js makeTools(). */
const HOST_TOOLS = [
  'ask_user_question',
  'skill',
  'send_file',
  'read',
  'write',
  'edit',
  'bash',
  'glob',
  'grep',
];

/** Tool-name prefixes the plugin owns (a candidate token must start with one of these). */
const TOOL_PREFIXES = ['comfy_', 'canvas_', 'video_', 'extract_', 'image_', 'asset_', 'skill'];

/** A "tool candidate": lowercase snake_case with >= 2 segments. */
const TOOL_CANDIDATE_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

/** Required meta.yaml keys (dsh-short-video-studio skill market metadata). */
const META_REQUIRED = [
  'display-name-zh',
  'version',
  'tag-en',
  'tag-cn',
  'summary-en',
  'summary-cn',
  'desc-en',
  'desc-cn',
];

// ---------------------------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------------------------

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unquote(v) {
  const t = String(v).trim();
  if (t.length >= 2 && ((t[0] === "'" && t.at(-1) === "'") || (t[0] === '"' && t.at(-1) === '"'))) {
    return t.slice(1, -1);
  }
  return t;
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function clip(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[n];
}

function nearestName(name, known) {
  let best = null;
  let bestD = Infinity;
  for (const k of known) {
    const d = levenshtein(name, k);
    if (d < bestD || (d === bestD && best !== null && k.length < best.length)) {
      best = k;
      bestD = d;
    }
  }
  return best ? { name: best, distance: bestD } : null;
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** 0-based offset -> 1-based line number. */
function makeLineLocator(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/**
 * Tiny hand-rolled YAML subset parser: top-level `key: value`, `key: |` / `key: >` block
 * scalars, `key:` + indented `- item` lists. No dependency, no anchors, no multi-doc.
 * `baseLine` is the 1-based line number of `src`'s first line in the original file.
 */
function parseYamlLite(src, baseLine = 1) {
  const map = Object.create(null);
  const keyLine = Object.create(null);
  const lines = String(src).split('\n');
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    if (!raw.trim() || /^\s*#/.test(raw)) {
      i++;
      continue;
    }
    const m = /^([A-Za-z][A-Za-z0-9_.-]*)\s*:\s*(.*)$/.exec(raw);
    if (!m) {
      i++;
      continue;
    }
    const key = m[1];
    const rest = m[2];
    keyLine[key] = baseLine + i;
    i++;
    if (/^[|>][+-]?\s*$/.test(rest.trim())) {
      const block = [];
      while (i < lines.length && (!lines[i].trim() || /^\s/.test(lines[i]))) {
        block.push(lines[i]);
        i++;
      }
      const indents = block.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)[0].length);
      const indent = indents.length ? Math.min(...indents) : 0;
      map[key] = block
        .map((l) => l.slice(Math.min(indent, l.length)))
        .join('\n')
        .replace(/\s+$/, '');
      continue;
    }
    if (rest.trim() === '') {
      const block = [];
      while (i < lines.length && (!lines[i].trim() || /^\s/.test(lines[i]))) {
        block.push(lines[i]);
        i++;
      }
      const items = block.map((l) => l.trim()).filter(Boolean);
      if (items.length && items.every((l) => l.startsWith('- '))) {
        map[key] = items.map((l) => unquote(l.slice(2).trim()));
      } else {
        map[key] = block.join('\n').trim();
      }
      continue;
    }
    map[key] = unquote(rest.trim());
  }
  return { map, keyLine };
}

/** Split SKILL.md into front-matter + body, keeping line numbers honest. */
function splitFrontMatter(raw) {
  if (!raw.startsWith('---')) return { fm: null, fmEndLine: 0, body: raw };
  const close = raw.indexOf('\n---', 3);
  if (close === -1) return { fm: null, fmEndLine: 0, body: raw, unterminated: true };
  const fmRaw = raw.slice(3, close);
  const fm = parseYamlLite(fmRaw, 1);
  // body starts on the line after the closing fence
  const after = raw.indexOf('\n', close + 1);
  const body = after === -1 ? '' : raw.slice(after + 1);
  const bodyLine = after === -1 ? raw.split('\n').length : makeLineLocator(raw)(after + 1);
  return { fm, fmEndLine: bodyLine - 1, body, bodyLine };
}

// ---------------------------------------------------------------------------------------------
// target resolution
// ---------------------------------------------------------------------------------------------

function skillDirsIn(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/** Resolve a CLI argument to an absolute skill directory; null when not found. */
function resolveTarget(arg) {
  const expandHome = (p) => (p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
  const target = expandHome(arg);
  const tries = [];
  if (path.isAbsolute(target) || target.includes('/') || target.includes('\\')) {
    tries.push(path.resolve(target));
  }
  tries.push(path.resolve(REPO_ROOT, 'skills', target));
  tries.push(path.resolve(HOME_SKILLS, target));
  // last: plain path relative to cwd
  tries.push(path.resolve(process.cwd(), target));
  for (const dir of tries) {
    if (isDir(dir) && isFile(path.join(dir, 'SKILL.md'))) return dir;
  }
  for (const dir of tries) {
    if (isDir(dir)) return dir; // dir without SKILL.md -> analyze reports the blocker
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// tool registry
// ---------------------------------------------------------------------------------------------

let __registryPromise = null;

/** Real registered tools, imported WITHOUT booting the host. */
async function loadRegistry() {
  if (!__registryPromise) {
    __registryPromise = (async () => {
      try {
        const mod = await import(pathToFileURL(path.join(REPO_ROOT, 'lib', 'index.js')).href);
        const makeTools = mod?._internals?.makeTools;
        if (typeof makeTools !== 'function') throw new Error('lib/index.js does not export _internals.makeTools');
        const tools = makeTools();
        const registry = new Map();
        for (const t of tools) {
          const props = (t && t.parameters && t.parameters.properties) || {};
          registry.set(t.name, {
            name: t.name,
            props,
            propNames: Object.keys(props),
            required: Array.isArray(t.parameters?.required) ? t.parameters.required : [],
          });
        }
        return { ok: true, registry, host: new Set(HOST_TOOLS) };
      } catch (err) {
        return { ok: false, error: String(err && err.stack ? err.stack.split('\n')[0] : err) };
      }
    })();
  }
  return __registryPromise;
}

// ---------------------------------------------------------------------------------------------
// call / token extraction
// ---------------------------------------------------------------------------------------------

/** Extract inline code spans, table cells and fenced-block lines as { text, line } chunks. */
function collectChunks(text) {
  const chunks = [];
  const lines = text.split('\n');
  let inFence = false;
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line);
    if (fenceMatch) {
      inFence = !inFence;
      fence = inFence ? fenceMatch[1][0] : null;
      continue;
    }
    if (inFence) {
      chunks.push({ text: line, line: i + 1, kind: 'fence' });
      continue;
    }
    for (const m of line.matchAll(/`([^`\n]+)`/g)) {
      chunks.push({ text: m[1], line: i + 1, kind: 'span' });
    }
    if (/^\s*\|/.test(line)) {
      // table row: each cell is a chunk (covers bare tool names in mapping tables)
      const cells = line.split(/(?<!\\)\|/);
      for (const cell of cells) {
        const t = cell.trim();
        if (t) chunks.push({ text: t, line: i + 1, kind: 'cell' });
      }
    }
  }
  return chunks;
}

/** Tokens inside a chunk, as { token, index } against the chunk text. */
function tokensOf(chunk) {
  const out = [];
  for (const m of chunk.matchAll(/[A-Za-z][A-Za-z0-9_]*/g)) out.push({ token: m[0], index: m.index });
  return out;
}

/**
 * Find `toolName(...)` calls across the whole document, with balanced parens and the
 * 1-based line of the opening paren. Calls that never close within a sane window are
 * skipped (conservative: prose, not a call).
 */
function findCalls(text, registry, locator) {
  const names = [...registry.keys()].sort((a, b) => b.length - a.length);
  if (!names.length) return [];
  const re = new RegExp(`(?<![A-Za-z0-9_])(${names.map(escapeRe).join('|')})\\s*\\(`, 'g');
  const calls = [];
  let m;
  while ((m = re.exec(text))) {
    const name = m[1];
    const open = text.indexOf('(', m.index + name.length);
    if (open === -1) continue;
    let depth = 0;
    let close = -1;
    const limit = Math.min(text.length, open + 8000);
    for (let j = open; j < limit; j++) {
      const c = text[j];
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) {
          close = j;
          break;
        }
      }
    }
    if (close === -1) continue; // unbalanced => not a literal call, do not guess
    calls.push({ name, open, close, args: text.slice(open + 1, close), line: locator(open) });
    re.lastIndex = close + 1;
  }
  return calls;
}

/** Split a call's argument list at top-level commas (respects (), [], {}, quotes). */
function splitArgs(args) {
  const out = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      continue;
    }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      out.push(args.slice(start, i));
      start = i + 1;
    }
  }
  out.push(args.slice(start));
  return out.map((s) => s.trim()).filter((s) => s.length > 0);
}

const OPTIONALISH_RE = /…|\.\.\.|或|\?|\||～|~|＜|<[^>]*>/;

// ---------------------------------------------------------------------------------------------
// analysis
// ---------------------------------------------------------------------------------------------

function makeIssueBucket() {
  const issues = [];
  const seen = new Set();
  function add(severity, code, message, where, fix, dedupeKey) {
    const key = dedupeKey ?? `${code}|${where}|${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({ severity, code, message, where, fix });
  }
  add.issueList = issues;
  return add;
}

/**
 * Analyze one skill directory. Returns the JSON payload (schemaVersion 1) plus a
 * non-serialized `_meta` bag (line count, elapsed) for the human renderer.
 */
async function analyzeSkill(dir, { registryInfo } = {}) {
  const started = process.hrtime.bigint();
  const addIssue = makeIssueBucket();
  const skillMdPath = path.join(dir, 'SKILL.md');
  const dirName = path.basename(dir);
  const relToRepo = (p) => {
    const rel = path.relative(REPO_ROOT, p);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p;
  };

  const result = {
    schemaVersion: SCHEMA_VERSION,
    skill: {
      name: dirName,
      dir: relToRepo(dir),
      skillMd: relToRepo(skillMdPath),
      hash: null,
    },
    frontMatter: null,
    meta: null,
    steps: [],
    tools: [],
    issues: addIssue.issueList,
    summary: { blocker: 0, major: 0, minor: 0, info: 0 },
  };
  const metaBag = { lines: 0, elapsedMs: 0, registryOk: true, manifest: false };

  if (!isFile(skillMdPath)) {
    addIssue(
      'blocker',
      'missing-skill-md',
      `SKILL.md not found in ${relToRepo(dir)}`,
      'SKILL.md',
      'Create SKILL.md with YAML front-matter (name, description, whenToUse) and the skill body.',
    );
    const reg = registryInfo ?? (await loadRegistry());
    metaBag.registryOk = !!reg.ok;
    finish();
    return { result, metaBag };
  }

  const raw = fs.readFileSync(skillMdPath, 'utf8');
  const text = raw.replace(/\r\n/g, '\n');
  const locator = makeLineLocator(text);
  metaBag.lines = text.split('\n').length;
  result.skill.hash = sha256(raw);

  // ---- check 1: SKILL.md + front-matter ------------------------------------------------------
  const fmSplit = splitFrontMatter(text);
  if (!fmSplit.fm) {
    addIssue(
      'major',
      fmSplit.unterminated ? 'unterminated-front-matter' : 'missing-front-matter',
      fmSplit.unterminated
        ? 'front-matter opens with `---` but has no closing `---`'
        : 'SKILL.md has no YAML front-matter',
      'SKILL.md:1',
      'Add front-matter delimited by `---` with name, description and whenToUse.',
    );
  } else {
    const fm = fmSplit.fm.map;
    result.frontMatter = { ...fm };
    const name = typeof fm.name === 'string' ? fm.name.trim() : '';
    const desc = typeof fm.description === 'string' ? fm.description : '';
    const whenToUse = typeof fm.whenToUse === 'string' ? fm.whenToUse : '';
    const nameLine = fmSplit.fm.keyLine.name ?? 2;
    const descLine = fmSplit.fm.keyLine.description ?? 2;

    if (!name) {
      addIssue('major', 'missing-name', 'front-matter has no `name`', 'SKILL.md:2', 'Add `name: <same-as-directory>`.');
    } else if (name !== dirName) {
      addIssue(
        'blocker',
        'name-mismatch',
        `front-matter name "${name}" does not match directory "${dirName}"`,
        `SKILL.md:${nameLine}`,
        `Rename the directory to "${name}" or change the front-matter to \`name: ${dirName}\`; the loader keys skills by directory name and mentions by front-matter name.`,
      );
    }
    if (!desc) {
      addIssue(
        'major',
        'missing-description',
        'front-matter has no `description` (this is the only text the catalog shows the model)',
        'SKILL.md:2',
        'Add `description:` (or a `|` block scalar) starting with what the skill does, then when to use it and 触发词.',
      );
    }
    if (!whenToUse) {
      addIssue(
        'minor',
        'missing-when-to-use',
        'front-matter has no `whenToUse` (optional for this plugin, but it is the routing hint the loader prefers)',
        'SKILL.md:2',
        'Add `whenToUse: |` describing the user situations that should route here.',
      );
    }

    // ---- check 9: description budget + trigger words ----------------------------------------
    if (desc) {
      const len = desc.trim().length;
      if (len > DESCRIPTION_BUDGET) {
        addIssue(
          'minor',
          'description-budget',
          `description is ${len} chars; only the first ${DESCRIPTION_BUDGET} are what the catalog gives the model — everything after that is invisible at routing time`,
          `SKILL.md:${descLine}`,
          `Trim the description to <= ${DESCRIPTION_BUDGET} chars (keep "what + when + 触发词" up front; move the rest into whenToUse or the body).`,
        );
      }
    }
    const hasTriggerWords = /触发词|trigger words|Triggers on/i.test(text);
    if (!whenToUse && !hasTriggerWords) {
      addIssue(
        'minor',
        'no-trigger-words',
        'no `whenToUse` and no 触发词 list anywhere in SKILL.md — routing relies on description alone',
        `SKILL.md:${fmSplit.fm.keyLine.description ?? 2}`,
        'Add a `触发词：a、b、c` line to the description (or a `whenToUse:` block) naming the user phrasings that should select this skill.',
      );
    }
  }

  // ---- check 2: meta.yaml --------------------------------------------------------------------
  const metaPath = path.join(dir, 'meta.yaml');
  if (isFile(metaPath)) {
    const metaRaw = fs.readFileSync(metaPath, 'utf8').replace(/\r\n/g, '\n');
    const { map } = parseYamlLite(metaRaw, 1);
    result.meta = { ...map };
    const missing = META_REQUIRED.filter((k) => !(typeof map[k] === 'string' ? map[k].trim() : map[k]));
    if (missing.length) {
      addIssue(
        'major',
        'meta-missing-key',
        `meta.yaml is missing required market metadata: ${missing.join(', ')}`,
        'meta.yaml',
        `Add the missing keys (${missing.join(', ')}) to meta.yaml; the plugin's skill market reads them.`,
      );
    }
  } else {
    addIssue(
      'info',
      'missing-meta',
      'no meta.yaml (market metadata: display-name-zh / version / tag-* / summary-* / desc-*)',
      'meta.yaml',
      'Add meta.yaml if this skill is distributed through the plugin skill market; harmless for a purely local skill.',
    );
  }

  // ---- check 3: .dsh-studio-manifest ---------------------------------------------------------
  const manifestPath = path.join(dir, '.dsh-studio-manifest');
  metaBag.manifest = isFile(manifestPath);
  if (!metaBag.manifest) {
    addIssue(
      'info',
      'missing-manifest',
      '.dsh-studio-manifest absent — treated as an external/unbundled skill (installer will not refresh it)',
      '.dsh-studio-manifest',
      'Add `.dsh-studio-manifest` (name / source / mark) when the plugin should ship and auto-refresh this skill.',
    );
  }

  // ---- check 3b: gates.json（skill 声明用插件的哪些门）-------------------------------------
  // 声明格式见 docs/skill-gate-manifest-design.md §4.1。这里做静态校验，开跑前就发现拼错。
  const gatesPath = path.join(dir, 'gates.json');
  if (isFile(gatesPath)) {
    const GATE_IDS = ['h3', 'plan', 'shot', 'config', 'approval', 'production', 'geography', 'space'];
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(gatesPath, 'utf8'));
    } catch (e) {
      addIssue('blocker', 'gates-json-parse', `gates.json 解析失败：${e.message}`, 'gates.json', '修好 JSON 语法。');
    }
    if (raw) {
      if (Number(raw.schemaVersion) !== 1) {
        addIssue('blocker', 'gates-schema-version', 'gates.json schemaVersion 必须是 1', 'gates.json', '写 "schemaVersion": 1。');
      }
      if (!raw.gates || typeof raw.gates !== 'object' || Array.isArray(raw.gates)) {
        addIssue('blocker', 'gates-shape', 'gates.json 缺 gates 对象', 'gates.json', '写 { gates: { <门id>: { on: boolean } } }。');
      } else {
        const unknown = Object.keys(raw.gates).filter((k) => !GATE_IDS.includes(k));
        if (unknown.length) {
          addIssue('blocker', 'gates-unknown-id', `gates.json 有未知门 id：${unknown.join(', ')}`, 'gates.json', `可用：${GATE_IDS.join(' / ')}`);
        }
        for (const [id, v] of Object.entries(raw.gates)) {
          if (!v || typeof v.on !== 'boolean') {
            addIssue('blocker', 'gates-on-type', `gates.${id}.on 必须是布尔`, 'gates.json', '写 true / false，不要写字符串。');
          }
        }
      }
      const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
      if (!reason) {
        addIssue('major', 'gates-missing-reason', 'gates.json 缺 reason', 'gates.json', '写一句话说明为什么要这样开关门（评审用）。');
      }
      const off = Object.entries(raw.gates || {}).filter(([, v]) => v && v.on === false).map(([k]) => k);
      if (off.length >= 6) {
        addIssue('info', 'gates-mostly-off', `gates.json 关掉了 ${off.length} 道门（${off.join(' / ')}）`, 'gates.json', '确认这是有意的：关掉的流程门意味着插件不再提供那部分保护。');
      }
    }
  }

  // ---- registry ------------------------------------------------------------------------------
  const reg = registryInfo ?? (await loadRegistry());
  metaBag.registryOk = !!reg.ok;
  const registry = reg.ok ? reg.registry : new Map();
  const hostTools = reg.ok ? reg.host : new Set(HOST_TOOLS);
  const allKnown = [...registry.keys(), ...hostTools];
  const allKnownSet = new Set(allKnown);
  const paramNameUniverse = new Set();
  for (const t of registry.values()) for (const p of t.propNames) paramNameUniverse.add(p);

  if (!reg.ok) {
    addIssue(
      'major',
      'tool-registry-unavailable',
      `could not load the real tool registry from lib/index.js: ${reg.error}`,
      'lib/index.js',
      'Fix the lib/index.js import (or run from the plugin repo root) — tool and parameter checks were skipped.',
    );
  }

  // ---- checks 4/5: tools + params ------------------------------------------------------------
  /** @type {Map<string, {name:string, known:boolean, usedParams:Set<string>, unknownParams:Set<string>, firstLine:number}>} */
  const toolMap = new Map();
  const chunks = collectChunks(text);
  const spanLine = new Map(); // token -> first code-span/cell line

  for (const chunk of chunks) {
    for (const { token } of tokensOf(chunk.text)) {
      if (!TOOL_CANDIDATE_RE.test(token)) continue;
      if (!TOOL_PREFIXES.some((p) => token.startsWith(p))) continue;
      if (paramNameUniverse.has(token)) continue; // e.g. `video_node` / `image_node`: a param, not a tool
      if (!spanLine.has(token)) spanLine.set(token, chunk.line);
    }
  }

  const calls = findCalls(text, registry, locator);
  const callsByTool = new Map();
  for (const call of calls) {
    if (!callsByTool.has(call.name)) callsByTool.set(call.name, []);
    callsByTool.get(call.name).push(call);
  }

  // tool mentions: candidate tokens (spans/cells/fences) + every tool actually called
  const mentionOrder = [];
  for (const [token, line] of spanLine) {
    toolMap.set(token, {
      name: token,
      known: allKnownSet.has(token),
      usedParams: new Set(),
      unknownParams: new Set(),
      firstLine: line,
    });
    mentionOrder.push(token);
  }
  for (const name of callsByTool.keys()) {
    if (toolMap.has(name)) continue;
    if (registry.has(name)) {
      toolMap.set(name, {
        name,
        known: true,
        usedParams: new Set(),
        unknownParams: new Set(),
        firstLine: callsByTool.get(name)[0].line,
      });
      mentionOrder.push(name);
    }
  }

  // unknown tools (major) + dead skill references (minor)
  const repoSkillDirs = new Set(skillDirsIn(path.join(REPO_ROOT, 'skills')));
  const homeSkillDirs = new Set(skillDirsIn(HOME_SKILLS));
  const allSkillDirs = new Set([...repoSkillDirs, ...homeSkillDirs]);

  for (const name of mentionOrder) {
    const entry = toolMap.get(name);
    if (entry.known) continue;
    if (!reg.ok) continue; // registry unavailable: the single `tool-registry-unavailable` major already covers it
    if (allSkillDirs.has(name)) continue; // cross-skill mention of a real skill dir
    const near = nearestName(name, allKnown);
    const hint = near ? ` nearest known tool: "${near.name}" (edit distance ${near.distance})` : '';
    addIssue(
      'major',
      'unknown-tool',
      `"${name}" is not a registered tool.${hint}`,
      `SKILL.md:${entry.firstLine}`,
      near && near.distance <= 6
        ? `Use "${near.name}" if that is what you meant, or drop the name from the tool map.`
        : 'Use a registered tool name (or a host tool), or remove the backticked mention.',
    );
  }

  // param checks
  for (const [name, list] of callsByTool) {
    const tool = registry.get(name);
    const entry = toolMap.get(name);
    if (!tool || !entry) continue;
    for (const call of list) {
      const segs = splitArgs(call.args);
      const assigned = new Set();
      const positional = new Set();
      for (const seg of segs) {
        const eq = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]*)$/.exec(seg);
        if (eq) {
          const pname = eq[1];
          const value = eq[2].trim();
          assigned.add(pname);
          if (!tool.propNames.includes(pname)) {
            entry.unknownParams.add(pname);
            addIssue(
              'major',
              'unknown-param',
              `"${name}" has no parameter "${pname}"`,
              `SKILL.md:${call.line}`,
              `Remove or rename "${pname}"; valid params: ${listedParams(tool.propNames, 12)}.`,
              `unknown-param|${name}|${pname}`,
            );
            continue;
          }
          entry.usedParams.add(pname);
          const spec = tool.props[pname];
          if (spec && Array.isArray(spec.enum)) {
            const lit = /^(['"])([^'"\n]*)\1$/.exec(value);
            if (lit && !spec.enum.includes(lit[2])) {
              addIssue(
                'major',
                'invalid-enum',
                `"${name}" parameter "${pname}" was given "${lit[2]}" which is not one of: ${spec.enum.join(' | ')}`,
                `SKILL.md:${call.line}`,
                `Use one of: ${spec.enum.map((v) => `'${v}'`).join(', ')}.`,
                `invalid-enum|${name}|${pname}|${lit[2]}`,
              );
            }
          }
        } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(seg)) {
          const pname = seg;
          if (tool.propNames.includes(pname)) {
            positional.add(pname);
            entry.usedParams.add(pname);
          }
        }
      }
      // conservative missing-required check: only for calls that look fully literal
      const literalish =
        segs.length > 0 &&
        !OPTIONALISH_RE.test(call.args) &&
        segs.every(
          (seg) =>
            /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*[\s\S]*$/.test(seg) || /^[A-Za-z_][A-Za-z0-9_]*$/.test(seg),
        ) &&
        segs.every((seg) => {
          const m = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(seg);
          return !m || tool.propNames.includes(m[1]);
        }) &&
        (assigned.size > 0 || positional.size > 0);
      if (literalish) {
        const provided = new Set([...assigned, ...positional]);
        const missing = tool.required.filter((r) => !provided.has(r));
        if (missing.length) {
          addIssue(
            'minor',
            'missing-required-param',
            `"${name}" call at SKILL.md:${call.line} looks literal but omits required ${missing.map((r) => `"${r}"`).join(', ')}`,
            `SKILL.md:${call.line}`,
            `Add ${missing.map((r) => `"${r}"`).join(', ')} (or add "…" if the call is shorthand prose, not a literal call).`,
            `missing-required-param|${name}|${missing.join(',')}|${call.line}`,
          );
        }
      }
    }
  }

  result.tools = mentionOrder.map((name) => {
    const e = toolMap.get(name);
    return {
      name: e.name,
      known: e.known,
      usedParams: [...e.usedParams].sort(),
      unknownParams: [...e.unknownParams].sort(),
    };
  });

  // ---- check 6: references -------------------------------------------------------------------
  const refsDir = path.join(dir, 'references');
  const refMentions = [];
  for (const m of text.matchAll(/references\/[A-Za-z0-9_<>{}.*[\]-]+/g)) {
    const rawTok = m[0].replace(/[.,;:)\]]+$/, '');
    refMentions.push({ token: rawTok, line: locator(m.index) });
  }
  const siblingSkillDirs = [...repoSkillDirs, ...homeSkillDirs].filter(
    (n) => path.resolve(REPO_ROOT, 'skills', n) !== path.resolve(dir) && path.resolve(HOME_SKILLS, n) !== path.resolve(dir),
  );
  const mentionTargets = new Set();
  for (const { token, line } of refMentions) {
    const templated = /[<>{}*[\]]/.test(token);
    const rel = token.replace(/\/+$/, '');
    mentionTargets.add(rel);
    if (templated) continue; // e.g. `references/styles/<id>.md` — a template, not a path
    const candidates = [path.join(dir, rel)];
    // `references/foo.md` may be written relative to the skill dir or the repo root
    if (!rel.startsWith('references/')) candidates.push(path.join(dir, 'references', rel));
    const exists = candidates.some((p) => isFile(p) || isDir(p));
    if (exists) continue;
    const foreign = siblingSkillDirs
      .map((n) => path.join(REPO_ROOT, 'skills', n, rel))
      .concat(siblingSkillDirs.map((n) => path.join(HOME_SKILLS, n, rel)))
      .some((p) => isFile(p) || isDir(p));
    if (foreign) {
      addIssue(
        'info',
        'foreign-reference',
        `"${token}" does not exist in this skill but does exist in a sibling skill — looks like a cross-skill reference`,
        `SKILL.md:${line}`,
        'Make the cross-skill reference explicit (name the owning skill) so nobody edits the wrong file.',
        `foreign-reference|${token}`,
      );
    } else {
      addIssue(
        'major',
        'missing-reference',
        `referenced path "${token}" does not exist (neither ${rel} nor references/${rel.replace(/^references\//, '')})`,
        `SKILL.md:${line}`,
        `Create the file, fix the path, or drop the reference.`,
        `missing-reference|${token}`,
      );
    }
  }
  if (isDir(refsDir)) {
    const walk = (d, out = []) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) walk(p, out);
        else if (ent.isFile()) out.push(p);
      }
      return out;
    };
    for (const file of walk(refsDir)) {
      const relToSkill = path.relative(dir, file).split(path.sep).join('/');
      const relToRefs = path.relative(refsDir, file).split(path.sep).join('/');
      const base = path.basename(file);
      const stem = base.replace(/\.[^.]+$/, '');
      const mentioned =
        mentionTargets.has(relToSkill) ||
        mentionTargets.has(relToRefs) ||
        text.includes(base) ||
        new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(stem)}(?![A-Za-z0-9_.-])`).test(text);
      if (!mentioned) {
        addIssue(
          'info',
          'unreferenced-reference',
          `reference file "${relToSkill}" is never mentioned in SKILL.md — dead weight the model will never load`,
          relToSkill,
          'Reference it from the relevant step, or delete it.',
          `unreferenced-reference|${relToSkill}`,
        );
      }
    }
  }

  // ---- check 7: STEP headings ----------------------------------------------------------------
  const stepRe = /^#{2,3}\s*Step\s*([0-9]+(?:\.[0-9]+)?)/gmi;
  let sm;
  const seenStepIds = new Map();
  const covered = new Set();
  while ((sm = stepRe.exec(text))) {
    const lineStart = sm.index;
    const lineEnd = text.indexOf('\n', lineStart) === -1 ? text.length : text.indexOf('\n', lineStart);
    const heading = text.slice(lineStart, lineEnd);
    const id = sm[1];
    // everything after "STEP <id>", e.g. "：角色卡（按 STEP 0 只出一版）" or "–2：简报 / 大纲"
    const rawTail = heading.slice(sm.index - lineStart + sm[0].length);
    const line = locator(lineStart);
    // "STEP 1–2" covers both ids for gap detection and is folded out of the title
    const rangeMatch = /^\s*[–—~-]\s*([0-9]+)/.exec(rawTail);
    const rangeEnd = rangeMatch ? Number(rangeMatch[1]) : null;
    const title = rawTail
      .replace(/^\s*[–—~-]\s*[0-9]+\s*/, '') // drop the "–2" range tail
      .replace(/^\s*[：:\-–—]+\s*/, '')
      .trim();
    result.steps.push({ id, title: title || heading.replace(/^#+\s*/, '').trim(), line });
    if (seenStepIds.has(id)) {
      addIssue(
        'major',
        'duplicate-step',
        `STEP ${id} is defined twice (first at line ${seenStepIds.get(id)}, again at line ${line})`,
        `SKILL.md:${line}`,
        'Renumber or merge the duplicate step; the flow is addressed by step id.',
        `duplicate-step|${id}`,
      );
    } else {
      seenStepIds.set(id, line);
    }
    covered.add(parseInt(id, 10));
    if (rangeEnd !== null && Number.isFinite(rangeEnd)) covered.add(rangeEnd);
  }
  if (result.steps.length) {
    const ints = [...covered].filter((n) => Number.isFinite(n));
    if (ints.length) {
      const min = Math.min(...ints);
      const max = Math.max(...ints);
      const gaps = [];
      for (let n = min; n <= max; n++) if (!covered.has(n)) gaps.push(n);
      if (gaps.length) {
        addIssue(
          'info',
          'step-gap',
          `STEP ids skip ${gaps.join(', ')} (present: ${[...seenStepIds.keys()].join(', ')})`,
          `SKILL.md:${result.steps[0].line}`,
          'Either add the missing step, fold it into a neighbour, or write the range ("STEP 1–2") so readers know it is deliberate.',
          `step-gap|${gaps.join(',')}`,
        );
      }
    }
  }

  // ---- check 8: cross-skill mentions ---------------------------------------------------------
  const loadedSkillMentions = [];
  for (const m of text.matchAll(/(?:加载|载入|load)\s*(?:一次|它|其)?\s*`([^`\n]+)`/g)) {
    loadedSkillMentions.push({ name: m[1].trim(), line: locator(m.index) });
  }
  for (const m of text.matchAll(/\bskill\s*\(\s*(?:name\s*=\s*)?['"]([^'"]+)['"]/g)) {
    loadedSkillMentions.push({ name: m[1].trim(), line: locator(m.index) });
  }
  for (const m of text.matchAll(/`skill`\s*工具[^\n]{0,40}?`([a-z][a-z0-9-]+)`/g)) {
    loadedSkillMentions.push({ name: m[1].trim(), line: locator(m.index) });
  }
  for (const { name, line } of loadedSkillMentions) {
    if (!/^[a-z][a-z0-9-]+$/.test(name)) continue; // `加载本 skill` etc.
    if (allSkillDirs.has(name)) continue;
    if (name === dirName) continue;
    const near = nearestName(name, [...allSkillDirs]);
    addIssue(
      'minor',
      'dead-skill-reference',
      `"${name}" is loaded as a skill but matches no skill directory in skills/ or ~/.dsh/skills/${near ? ` (nearest: ${near.name})` : ''}`,
      `SKILL.md:${line}`,
      'Fix the skill name, or make it explicit that the skill is external/optional (and what to do when it is absent).',
      `dead-skill-reference|${name}`,
    );
  }

  // unknown-tool entries that turned out to be skill dirs are dropped from `tools`
  result.tools = result.tools.filter((t) => t.known || !allSkillDirs.has(t.name));

  finish();
  return { result, metaBag };

  function finish() {
    result.summary = { blocker: 0, major: 0, minor: 0, info: 0 };
    for (const issue of result.issues) result.summary[issue.severity] += 1;
    metaBag.elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  }
}

function listedParams(names, limit) {
  if (names.length <= limit) return names.join(', ');
  return `${names.slice(0, limit).join(', ')}, … (+${names.length - limit} more)`;
}

// ---------------------------------------------------------------------------------------------
// rendering
// ---------------------------------------------------------------------------------------------

function issueLine(issue) {
  return `  ${issue.severity.toUpperCase().padEnd(7)} ${issue.code.padEnd(24)} ${issue.where}`;
}

function renderHuman({ result, metaBag }, { quiet = false } = {}) {
  const out = [];
  const { skill, frontMatter, meta, steps, tools, summary } = result;
  const known = tools.filter((t) => t.known).length;

  if (!quiet) {
    out.push(`skill-check · ${skill.name}`);
    out.push(`  dir        ${skill.dir}`);
    out.push(
      `  SKILL.md   ${metaBag.lines} lines · sha256 ${skill.hash ? `${skill.hash.slice(0, 16)}…` : 'n/a (no SKILL.md)'} · front-matter ${
        frontMatter ? `ok (name=${String(frontMatter.name ?? '?')})` : 'MISSING'
      }`,
    );
    out.push(
      `  meta.yaml  ${
        meta ? `ok (${Object.keys(meta).length} keys, ${META_REQUIRED.filter((k) => !meta[k]).length} required missing)` : 'absent'
      } · manifest ${metaBag.manifest ? 'present' : 'absent'} · registry ${metaBag.registryOk ? 'ok' : 'UNAVAILABLE'}`,
    );
    out.push(
      `  steps      ${steps.length}${steps.length ? ` → ${steps.map((s) => s.id).join(', ')}` : ' (none)'}`,
    );
    out.push(`  tools      ${known}/${tools.length} known${tools.length ? `: ${tools.map((t) => t.name).join(', ')}` : ''}`);
    out.push(
      `  summary    ${summary.blocker} blocker · ${summary.major} major · ${summary.minor} minor · ${summary.info} info · ${metaBag.elapsedMs.toFixed(0)} ms`,
    );
  }

  const visible = result.issues.filter((i) => !quiet || SEVERITY_RANK[i.severity] <= SEVERITY_RANK.minor);
  if (visible.length) {
    if (!quiet) out.push('');
    for (const severity of SEVERITY) {
      const group = visible.filter((i) => i.severity === severity);
      if (!group.length) continue;
      for (const issue of group) {
        out.push(issueLine(issue));
        out.push(`          ${clip(issue.message, 220)}`);
        if (!quiet) out.push(`          fix: ${clip(issue.fix, 200)}`);
      }
    }
  } else if (!quiet) {
    out.push('');
    out.push('  no issues found (static checks only).');
  }

  if (quiet) out.push(`summary: ${summary.blocker} blocker · ${summary.major} major · ${summary.minor} minor`);
  return `${out.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// selftest
// ---------------------------------------------------------------------------------------------

const BROKEN_SKILL_MD = `---
name: broken-skill
description: A deliberately broken fixture used by --selftest. 触发词：selftest.
whenToUse: |
  Selftest only.
---

# broken-skill

## 工具映射

| 用途 | 用这个工具 |
|---|---|
| 生成视频 | \`comfy_bogus_tool\` |
| 生成视频（真名） | \`comfy_generate_video(type='r2v', bogus_param=1)\` |
| 抽帧 | \`extract_frame(video_node=…)\` |

加载 \`no-such-skill-dir\` 继续。

参考 \`references/nope.md\` 与 \`references/also-missing/guide.md\`。

## STEP 1：第一步
## STEP 1：重复的一步

\`canvas_approve(target='not-a-target')\`
`;

function runSelftest() {
  const results = [];
  const t0 = process.hrtime.bigint();
  let failed = 0;

  const check = (name, ok, detail) => {
    results.push({ name, ok, detail });
    if (!ok) failed++;
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}\n`);
  };

  return (async () => {
    // (a) 一个真实自带 skill 必须无 blocker（v1.21：video-generate 已下线，换成 novel-storyboard——
    //     它是自带 skill 里唯一引用插件工具（comfy_* / canvas_*）的一个，能同时验证"工具名能在注册表里解析"）
    const SAMPLE = 'skill-dryrun-debugger'
    try {
      const dir = path.resolve(REPO_ROOT, 'skills', SAMPLE);
      const { result } = await analyzeSkill(dir);
      check(
        `${SAMPLE} has no blocker`,
        result.summary.blocker === 0,
        `blocker=${result.summary.blocker} major=${result.summary.major} minor=${result.summary.minor} info=${result.summary.info}`,
      );
      check(
        `${SAMPLE} JSON shape is complete`,
        result.schemaVersion === 1 &&
          typeof result.skill.name === 'string' &&
          typeof result.skill.hash === 'string' &&
          result.skill.hash.length === 64 &&
          result.frontMatter &&
          typeof result.frontMatter.name === 'string' &&
          Array.isArray(result.steps) &&
          Array.isArray(result.tools) &&
          Array.isArray(result.issues) &&
          ['blocker', 'major', 'minor', 'info'].every((k) => typeof result.summary[k] === 'number'),
        'schemaVersion/skill/frontMatter/steps/tools/issues/summary present',
      );
      check(
        `${SAMPLE} tool mentions resolve against the registry`,
        result.tools.length > 0 && result.tools.every((t) => t.known),
        result.tools.map((t) => `${t.name}${t.known ? '' : '(UNKNOWN)'}`).join(', '),
      );
    } catch (err) {
      check(`${SAMPLE} has no blocker`, false, `threw: ${err && err.message}`);
    }

    // (b) deliberately broken fixture must be flagged
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-check-selftest-'));
    const brokenDir = path.join(tmpRoot, 'broken-skill');
    try {
      fs.mkdirSync(brokenDir, { recursive: true });
      fs.writeFileSync(path.join(brokenDir, 'SKILL.md'), BROKEN_SKILL_MD, 'utf8');
      fs.writeFileSync(
        path.join(brokenDir, 'meta.yaml'),
        'display-name-zh: 坏skill\nversion: 0.0.1\ntag-en: Test\ntag-cn: 测试\n',
        'utf8',
      );
      const { result } = await analyzeSkill(brokenDir);
      const codes = new Set(result.issues.map((i) => i.code));
      check(
        'broken fixture: unknown tool flagged',
        result.issues.some((i) => i.code === 'unknown-tool' && i.severity === 'major' && i.message.includes('comfy_bogus_tool')),
        [...codes].join(', '),
      );
      check(
        'broken fixture: unknown param flagged',
        result.issues.some((i) => i.code === 'unknown-param' && i.message.includes('bogus_param')),
        `unknown-param count=${result.issues.filter((i) => i.code === 'unknown-param').length}`,
      );
      check(
        'broken fixture: missing reference flagged',
        result.issues.filter((i) => i.code === 'missing-reference').length >= 1,
        `missing-reference count=${result.issues.filter((i) => i.code === 'missing-reference').length}`,
      );
      check(
        'broken fixture: duplicate step + dead skill + bad enum flagged',
        result.issues.some((i) => i.code === 'duplicate-step') &&
          result.issues.some((i) => i.code === 'dead-skill-reference') &&
          result.issues.some((i) => i.code === 'invalid-enum'),
        [...codes].join(', '),
      );
      check(
        'broken fixture: param name `video_node` is not a tool',
        !result.tools.some((t) => t.name === 'video_node'),
        result.tools.map((t) => t.name).join(', '),
      );
      check(
        'broken fixture: missing meta keys are major',
        result.issues.some((i) => i.code === 'meta-missing-key' && i.severity === 'major'),
        `summary major=${result.summary.major}`,
      );
      check('broken fixture would exit 1', result.summary.blocker + result.summary.major > 0, '');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    // (c) --json is one parseable object through the real CLI
    try {
      const res = spawnSync(
        process.execPath,
        [SCRIPT_PATH, path.resolve(REPO_ROOT, 'skills', SAMPLE), '--json'],
        { encoding: 'utf8', timeout: 20000 },
      );
      let parsed = null;
      let parseErr = null;
      try {
        parsed = JSON.parse(res.stdout);
      } catch (err) {
        parseErr = err;
      }
      check(
        '--json output parses and matches the documented shape',
        !!parsed &&
          parsed.schemaVersion === 1 &&
          !!parsed.skill &&
          Array.isArray(parsed.issues) &&
          !!parsed.summary &&
          typeof parsed.summary.major === 'number',
        parseErr ? `JSON.parse failed: ${parseErr.message}` : `keys=${Object.keys(parsed ?? {}).join(',')} exit=${res.status}`,
      );
      check(
        '--json exit code is 0 or 1',
        res.status === 0 || res.status === 1,
        `exit=${res.status}`,
      );
    } catch (err) {
      check('--json output parses and matches the documented shape', false, `threw: ${err && err.message}`);
    }

    // (d) every skill in skills/ analyzes robustly and fast. A dir without SKILL.md is a
    // legitimate `missing-skill-md` blocker (e.g. a skill still being authored), so this
    // assertion is about crash-freedom + shape + latency, not about content being clean.
    const dirs = skillDirsIn(path.join(REPO_ROOT, 'skills'));
    check('skills/ has at least one skill to check', dirs.length > 0, `${dirs.length} dirs`);
    for (const name of dirs) {
      const dir = path.join(REPO_ROOT, 'skills', name);
      try {
        const started = process.hrtime.bigint();
        const { result } = await analyzeSkill(dir);
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        const shapeOk =
          result.schemaVersion === 1 &&
          Array.isArray(result.issues) &&
          ['blocker', 'major', 'minor', 'info'].every((k) => typeof result.summary[k] === 'number') &&
          result.issues.every(
            (i) =>
              ['blocker', 'major', 'minor', 'info'].includes(i.severity) &&
              typeof i.code === 'string' &&
              typeof i.message === 'string' &&
              typeof i.where === 'string' &&
              typeof i.fix === 'string',
          );
        check(
          `${name}: analyzes in < 3000 ms with a complete issue list`,
          shapeOk && ms < 3000,
          `${ms.toFixed(0)} ms · blocker=${result.summary.blocker} major=${result.summary.major} minor=${result.summary.minor} info=${result.summary.info} · steps=${result.steps.length} tools=${result.tools.length}`,
        );
      } catch (err) {
        check(`${name}: analyzes in < 3000 ms with a complete issue list`, false, `threw: ${err && err.message}`);
      }
    }

    // CLI resolves both a bare name and a path, and exits 2 for garbage
    const byName = spawnSync(process.execPath, [SCRIPT_PATH, SAMPLE, '--quiet'], {
      encoding: 'utf8',
      timeout: 20000,
    });
    check(
      'CLI resolves a bare skill name',
      byName.status === 0 || byName.status === 1,
      `exit=${byName.status} stdout=${clip(byName.stdout, 120)}`,
    );
    const bogus = spawnSync(process.execPath, [SCRIPT_PATH, 'definitely-not-a-skill-xyz'], {
      encoding: 'utf8',
      timeout: 20000,
    });
    check('CLI exits 2 when the skill is not found', bogus.status === 2, `exit=${bogus.status}`);
    const badFlag = spawnSync(process.execPath, [SCRIPT_PATH, '--nope'], { encoding: 'utf8', timeout: 20000 });
    check('CLI exits 2 on an unknown flag', badFlag.status === 2, `exit=${badFlag.status}`);

    const totalMs = Number(process.hrtime.bigint() - t0) / 1e6;
    process.stdout.write(`\nselftest: ${results.length - failed}/${results.length} passed in ${totalMs.toFixed(0)} ms\n`);
    return failed === 0 ? 0 : 1;
  })();
}

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

const HELP = `skill-check — static analysis for dsh-short-video-studio skills

Usage:
  node scripts/skill-check.mjs <skill-dir-or-name> [--json] [--quiet]
  node scripts/skill-check.mjs --selftest

Arguments:
  <skill-dir-or-name>   resolved as: existing directory, then skills/<name>,
                        then ~/.dsh/skills/<name>

Options:
  --json       print one JSON object to stdout (schemaVersion: 1)
  --quiet      human report only: hide info issues and section detail
  --selftest   run built-in assertions (sampleskill / broken fixture / JSON shape / all skills)
  --help       this text

Exit codes:
  0 = only info/minor issues, 1 = any blocker/major, 2 = usage or parse failure

Checks: front-matter, meta.yaml keys, .dsh-studio-manifest, tool + parameter mentions against
the real registry (lib/index.js + host tools), references/ paths, STEP headings, cross-skill
mentions, description budget. Read-only; never writes to the repo.
`;

async function main(argv) {
  const args = argv.slice(2);
  const flags = new Set();
  const positional = [];
  for (const a of args) {
    if (a.startsWith('--')) {
      const known = ['--json', '--quiet', '--selftest', '--help', '-h'];
      if (!known.includes(a)) {
        process.stderr.write(`skill-check: unknown flag "${a}"\n\n${HELP}`);
        return 2;
      }
      flags.add(a === '-h' ? '--help' : a);
    } else {
      positional.push(a);
    }
  }

  if (flags.has('--help')) {
    process.stdout.write(HELP);
    return 0;
  }
  if (flags.has('--selftest')) return runSelftest();
  if (!positional.length) {
    process.stderr.write(`skill-check: missing <skill-dir-or-name>\n\n${HELP}`);
    return 2;
  }
  if (positional.length > 1) {
    process.stderr.write(`skill-check: expected one skill, got ${positional.length}: ${positional.join(' ')}\n\n${HELP}`);
    return 2;
  }

  const target = resolveTarget(positional[0]);
  if (!target) {
    process.stderr.write(
      `skill-check: skill not found: "${positional[0]}" (looked in ${path.join(REPO_ROOT, 'skills', positional[0])}, ${path.join(HOME_SKILLS, positional[0])}, ${path.resolve(positional[0])})\n`,
    );
    return 2;
  }

  const registryInfo = await loadRegistry();
  let analysis;
  try {
    analysis = await analyzeSkill(target, { registryInfo });
  } catch (err) {
    process.stderr.write(`skill-check: failed to analyze ${target}: ${err && err.stack ? err.stack : err}\n`);
    return 2;
  }

  const { result } = analysis;
  if (flags.has('--json')) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(renderHuman(analysis, { quiet: flags.has('--quiet') }));
  }
  return result.summary.blocker > 0 || result.summary.major > 0 ? 1 : 0;
}

main(process.argv).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`skill-check: unexpected failure: ${err && err.stack ? err.stack : err}\n`);
    process.exitCode = 2;
  },
);
