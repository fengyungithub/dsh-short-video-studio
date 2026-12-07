/**
 * scripts/skill-dryrun/skilldoc.mjs — 读 skill 目录（front-matter / STEP 标题 / 引用 / 哈希）
 *
 * 只做**读取与解析**，不改任何文件。试运行与静态检查共用同一套 STEP 解析口径，
 * 免得「报告说覆盖了 STEP 5」而场景其实是按另一套编号写的。
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'

/** 解析 SKILL.md 的 YAML front-matter（只用得到 name / description / whenToUse）。 */
export function parseFrontMatter(text) {
  const out = {}
  const m = String(text || '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return out
  const lines = m[1].split(/\r?\n/)
  let key = null
  let buf = []
  const flush = () => {
    if (!key) return
    out[key] = buf.join('\n').trim()
    key = null
    buf = []
  }
  for (const line of lines) {
    const kv = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/)
    if (kv) {
      flush()
      key = kv[1]
      const v = kv[2].trim()
      if (v === '|' || v === '>' || v === '') buf = []
      else buf = [v]
      continue
    }
    if (key) buf.push(line.replace(/^\s{2}/, ''))
  }
  flush()
  return out
}

/** 从 markdown 提取 STEP 标题（`## STEP 3.5：…` / `### STEP 5.5 …`），返回 [{id, ids, title, line}]。 */
export function extractSteps(text) {
  const out = []
  const seen = new Set()
  const lines = String(text || '').split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^#{2,3}\s*STEP\s*([0-9]+(?:\s*[–—-]\s*[0-9]+)?(?:\.[0-9]+)?)\s*[:：]?\s*(.*)$/)
    if (!m) continue
    const raw = m[1].replace(/\s+/g, '')
    const ids = /[–—-]/.test(raw) ? raw.split(/[–—-]/).filter(Boolean) : [raw]
    const id = ids.join('–')
    if (seen.has(id)) continue
    seen.add(id)
    out.push({ id, ids, title: (m[2] || '').trim(), line: i + 1 })
  }
  return out
}

/**
 * source 归一化：'SKILL.md#STEP 3.5' / 'STEP 3.5' / 'step 1–2' → ['3.5'] / ['1','2']。
 * 范围写法（STEP 1–2）同时覆盖两段——覆盖度按「全部 id」算，避免范围步骤永远算未覆盖。
 */
export function stepIdsOfSource(source) {
  const s = String(source || '').replace(/^.*?#/, '').trim()
  const m = s.match(/STEP\s*([0-9]+(?:\s*[–—-]\s*[0-9]+)?(?:\.[0-9]+)?)/i)
    || s.match(/^([0-9]+(?:\.[0-9]+)?)$/)
  if (!m) return []
  const raw = m[1].replace(/\s+/g, '')
  return /[–—-]/.test(raw) ? raw.split(/[–—-]/).filter(Boolean) : [raw]
}

/** 单值形态（报告/日志用）。 */
export function stepIdOfSource(source) {
  return stepIdsOfSource(source)[0] || ''
}

/** 解析 skill 目录里的 references 引用（行内代码 / 链接 / 正文路径）。 */
export function referencedFiles(text) {
  const refs = new Set()
  const re = /(?:^|[\s(`'"[])((?:\.\/)?references\/[A-Za-z0-9_\-./]+)/g
  let m
  while ((m = re.exec(String(text || '')))) refs.add(m[1].replace(/^\.\//, ''))
  return [...refs]
}

/** 目录内容哈希（SKILL.md + references + meta.yaml），用于报告溯源「验的是哪一版」。 */
export function hashSkillDir(dir) {
  const files = []
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === '.DS_Store' || e.name === '.dsh-studio-manifest') continue
      const r = rel ? rel + '/' + e.name : e.name
      if (e.isDirectory()) walk(join(d, e.name), r)
      else if (e.isFile()) files.push(r)
    }
  }
  if (existsSync(dir)) walk(dir, '')
  const h = createHash('sha256')
  for (const f of files) {
    h.update(f)
    h.update('\0')
    h.update(readFileSync(join(dir, ...f.split('/'))))
    h.update('\0')
  }
  return 'sha256:' + h.digest('hex').slice(0, 16)
}

/**
 * 定位 skill 目录：
 *  1. 显式路径（含 SKILL.md 或目录）；
 *  2. 仓库内 `skills/<name>`；
 *  3. `~/.dsh/skills/<name>`（插件分发的安装位置）。
 */
export function resolveSkill(nameOrPath, repoRoot) {
  if (!nameOrPath) return null
  const candidates = []
  const asPath = resolve(String(nameOrPath))
  if (asPath.endsWith('SKILL.md')) candidates.push(resolve(asPath, '..'))
  else candidates.push(asPath)
  candidates.push(join(repoRoot, 'skills', String(nameOrPath)))
  candidates.push(join(homedir(), '.dsh', 'skills', String(nameOrPath)))
  for (const dir of candidates) {
    if (existsSync(join(dir, 'SKILL.md'))) {
      const skillMd = join(dir, 'SKILL.md')
      const text = readFileSync(skillMd, 'utf8')
      const fm = parseFrontMatter(text)
      return { name: fm.name || basename(dir), dir, skillMd, text, frontMatter: fm }
    }
  }
  return null
}

/** 读 skill 全貌（供 runner / 报告用）。 */
export function loadSkill(nameOrPath, repoRoot) {
  const found = resolveSkill(nameOrPath, repoRoot)
  if (!found) {
    const err = new Error(`找不到 skill：${nameOrPath}（找过 skills/ 与 ~/.dsh/skills/）`)
    err.code = 'skill-not-found'
    throw err
  }
  return {
    ...found,
    steps: extractSteps(found.text),
    references: referencedFiles(found.text),
    meta: readMeta(found.dir),
    manifest: existsSync(join(found.dir, '.dsh-studio-manifest')),
    hash: hashSkillDir(found.dir),
  }
}

/** meta.yaml 只做「存在 + 几个键是否非空」，不做完整 YAML 解析。 */
export function readMeta(dir) {
  const p = join(dir, 'meta.yaml')
  if (!existsSync(p)) return null
  const text = readFileSync(p, 'utf8')
  const out = {}
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/)
    if (m) out[m[1]] = m[2].trim()
  }
  return { path: p, keys: out, bytes: statSync(p).size }
}
