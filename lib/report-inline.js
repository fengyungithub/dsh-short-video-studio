/**
 * lib/report-inline.js —— 画布内嵌报告 HTML 的资源重写（inline 模式）
 *
 * 背景：报告 HTML 由 skill 在**工作区**里生成，图片按相对路径引用（如 `h3/E01-01/f1.png`）。
 * 画布把 HTML 拷进 `canvas/<sid>/` 后用 `/media?path=…` 做 iframe 的 src——此时文档 base 是
 * `/dsh-short-video-studio/api/`，相对路径会解析成 `/api/h3/...` → 404。所以「报告数据」tab 里
 * 能看到表，图全裂。
 *
 * 做法：只有画布 iframe 走 `inline=1`。服务端读 HTML，把 `src` / `poster` / `data-src` 里的
 * **相对路径**解析到工作区文件，换成 `/api/media?token=…&ref=<工作区相对路径>`；外部 URL、
 * data:、绝对路径、页内锚点一律不动。下载 / 打印走不带 inline 的原 URL，文件保持原样
 * （拷到别的机器上仍可离线打开）。
 *
 * 纯函数（`exists` / `makeUrl` 可注入），便于 smoke 在没有 HTTP 的场景下覆盖。
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'

const ATTR = /(\b(?:src|poster|data-src)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi
// script / style / 注释块原样跳过：报告里的交互脚本可能带 `src="..."` 字符串，不能误改。
const OPAQUE = /(<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>|<!--[\s\S]*?-->)/i

function toPosix(p) {
  return String(p).split(sep).join('/').replace(/\\/g, '/')
}

/** 外部 / 绝对 / 页内引用：不重写。 */
function isAbsoluteUrl(v) {
  return /^[a-z][a-z0-9+.-]*:/i.test(v) || v.startsWith('//') || v.startsWith('#') || v.startsWith('/')
}

function decodeLoose(v) {
  try { return decodeURIComponent(v) } catch { return v }
}

/** 纯路径归一化（不碰文件系统）；越出根返回 null。 */
function posixNormalize(p) {
  const out = []
  for (const seg of String(p).replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (!out.length) return null
      out.pop()
    } else out.push(seg)
  }
  return out.join('/')
}

/**
 * 重写报告 HTML 里的相对资源引用。
 *
 * @param {string} html
 * @param {{root?:string, baseRel?:string, makeUrl?:(rel:string)=>string, exists?:(abs:string)=>boolean}} opts
 *        root    工作区根（相对路径都相对它解析）
 *        baseRel 报告 HTML 的原位置（相对工作区根）；相对图片先相对它解析，再退回工作区根
 *        makeUrl 工作区相对路径 → 浏览器可访问 URL
 *        exists  文件存在性探测（测试注入）
 * @returns {string}
 */
export function rewriteReportAssets(html, opts = {}) {
  const text = String(html || '')
  const root = opts.root ? resolve(opts.root) : ''
  const makeUrl = typeof opts.makeUrl === 'function' ? opts.makeUrl : null
  if (!root || !makeUrl) return text
  const exists = typeof opts.exists === 'function' ? opts.exists : existsSync
  const baseRel = String(opts.baseRel || '').replace(/^[/\\]+/, '')
  const inside = (abs) => abs === root || abs.startsWith(root + sep)

  const rewriteOne = (raw) => {
    const val = String(raw || '').trim()
    if (!val || isAbsoluteUrl(val)) return raw
    // 去掉 query / hash 再解析（报告里的图片路径不带这些，保险起见）
    const clean = decodeLoose(val.split('#')[0]).split('?')[0]
    if (!clean) return raw
    const candidates = []
    if (baseRel) {
      const dir = dirname(baseRel).replace(/\\/g, '/')
      const joined = posixNormalize(`${dir}/${clean}`)
      if (joined) candidates.push(joined)
    }
    const rootRel = posixNormalize(clean)
    if (rootRel) candidates.push(rootRel)
    for (const rel of candidates) {
      const abs = resolve(root, rel)
      if (!inside(abs) || !exists(abs)) continue
      const url = makeUrl(toPosix(relative(root, abs)))
      if (url) return url
    }
    return raw
  }

  const rewriteChunk = (chunk) => chunk.replace(ATTR, (m, lead, dq, sq) => {
    const raw = dq !== undefined ? dq : sq
    const next = rewriteOne(raw)
    if (next === raw) return m
    return `${lead}"${String(next).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`
  })
  return text
    .split(OPAQUE)
    .map((chunk) => (/^<(?:script\b|style\b|!--)/i.test(chunk) ? chunk : rewriteChunk(chunk)))
    .join('')
}

/** 报告 HTML 里第一张可重写的相对图片（诊断用：为什么图没显示时直接看这里）。 */
export function firstRelativeAsset(html) {
  const m = String(html || '').match(ATTR)
  for (const hit of m || []) {
    const v = /(?:src|poster|data-src)\s*=\s*"([^"]*)"|(?:src|poster|data-src)\s*=\s*'([^']*)'/i.exec(hit)
    const raw = v ? (v[1] !== undefined ? v[1] : v[2]) : ''
    if (raw && !isAbsoluteUrl(raw.trim())) return raw
  }
  return ''
}

/** 读文件 + 重写（路由层用）。 */
export function rewriteReportFile(absFile, opts = {}) {
  return rewriteReportAssets(readFileSync(absFile, 'utf8'), opts)
}
