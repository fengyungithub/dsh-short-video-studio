/**
 * scripts/smoke-report-inline.mjs —— 画布内嵌报告 HTML 的相对资源重写
 *
 * 背景（2026-12-05 取证）：storyboard 报告 HTML 里是 `<img src="h3/E01-01/f1.png">`，
 * 拷进 canvas/<sid>/ 后用 `/media?path=…` 做 iframe——文档 base 是 `/api/`，
 * 相对路径解析成 `/api/h3/...` → 404，画布里报告图全裂。
 *
 * 覆盖：
 *   ① 相对路径 → makeUrl(工作区相对路径)；
 *   ② 相对 baseRel（报告原位置）解析，找不到再退回工作区根；
 *   ③ 外部 / data: / 绝对 / 页内锚点 / 不存在的文件 → 原样保留；
 *   ④ 越出工作区（../..）→ 不重写；
 *   ⑤ 属性里的 `&` 转义成 `&amp;`；单引号属性也能改。
 *
 * 用法：node scripts/smoke-report-inline.mjs
 */
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { rewriteReportAssets, firstRelativeAsset } from '../lib/report-inline.js'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { _internals } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(a === b, name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

// macOS 的 /var → /private/var 是符号链接；媒体路由会 realpath 后再比 inside，必须从真实路径起。
const ws = mkdtempSync(join(realpathSync(tmpdir()), 'smoke-report-inline-'))
mkdirSync(join(ws, 'h3', 'E01-01'), { recursive: true })
mkdirSync(join(ws, 'reports', 'img'), { recursive: true })
writeFileSync(join(ws, 'h3', 'E01-01', 'f1.png'), 'png')
writeFileSync(join(ws, 'reports', 'img', 'a.png'), 'png')

const seen = []
const makeUrl = (rel) => {
  seen.push(rel)
  return `/api/media?token=T&ref=${encodeURIComponent(rel)}`
}
const run = (html, baseRel) => rewriteReportAssets(html, { root: ws, baseRel, makeUrl })

console.log('# 1 相对路径 → 媒体 URL（base 处回落工作区根）')
{
  const html = '<p><img src="h3/E01-01/f1.png" alt="f1"></p>'
  const out = run(html, 'storyboard-report.html')
  ok(out.includes('/api/media?token=T&amp;ref=h3%2FE01-01%2Ff1.png'), 'src 被重写且 & 转义', out)
  ok(!out.includes('src="h3/E01-01/f1.png"'), '原相对路径不再出现')
  eq(firstRelativeAsset(html), 'h3/E01-01/f1.png', '诊断出口能指出第一张相对图')
}

console.log('# 2 先按报告原位置解析，找不到再退回工作区根')
{
  const out = run('<img src="img/a.png">', 'reports/storyboard.html')
  ok(out.includes('ref=reports%2Fimg%2Fa.png'), '相对报告目录解析', out)
  const fallback = run('<img src="h3/E01-01/f1.png">', 'reports/storyboard.html')
  ok(fallback.includes('ref=h3%2FE01-01%2Ff1.png'), 'base 下找不到 → 退回根', fallback)
}

console.log('# 3 不该动的引用保持原样')
{
  const html = [
    '<img src="https://x.test/a.png">',
    '<img src="data:image/png;base64,AAA">',
    '<img src="/api/media?path=x">',
    '<img src="#anchor">',
    '<img src="nope/missing.png">',
    "<video poster='h3/E01-01/f1.png'></video>",
  ].join('\n')
  const out = run(html, 'storyboard-report.html')
  ok(out.includes('src="https://x.test/a.png"'), 'https 不动')
  ok(out.includes('src="data:image/png;base64,AAA"'), 'data URI 不动')
  ok(out.includes('src="/api/media?path=x"'), '绝对路径不动')
  ok(out.includes('src="#anchor"'), '锚点不动')
  ok(out.includes('src="nope/missing.png"'), '不存在的文件不动')
  ok(out.includes("poster='h3/E01-01/f1.png'") === false && out.includes('poster="'), 'poster 也会重写')
}

console.log('# 4 越出工作区不重写')
{
  const out = run('<img src="../../etc/passwd">', 'reports/storyboard.html')
  eq(out, '<img src="../../etc/passwd">', '../ 越界原样保留')
}

console.log('# 5 没有 makeUrl / root 时直通')
{
  eq(rewriteReportAssets('<img src="h3/E01-01/f1.png">', {}), '<img src="h3/E01-01/f1.png">', '缺上下文不重写')
}

console.log('# 5b script / style / 注释块不碰')
{
  const html = [
    '<script>const tpl = `<img src="h3/E01-01/f1.png">`</script>',
    '<style>.a{background:url("h3/E01-01/f1.png")}</style>',
    '<!-- <img src="h3/E01-01/f1.png"> -->',
    '<img src="h3/E01-01/f1.png">',
  ].join('\n')
  const out = run(html, 'storyboard-report.html')
  ok(out.includes('const tpl = `<img src="h3/E01-01/f1.png">`'), 'script 内字符串不动')
  ok(out.includes('.a{background:url("h3/E01-01/f1.png")}'), 'style 内 url 不动')
  ok(out.includes('<!-- <img src="h3/E01-01/f1.png"> -->'), '注释不动')
  ok(out.includes('/api/media?token=T&amp;ref=h3%2FE01-01%2Ff1.png'), '注释外的 img 仍重写')
}

console.log('# 6 媒体路由 inline=1：真的按 inline 重写（其它模式原样）')
{
  const sid = 's1'
  mkdirSync(join(ws, 'canvas', sid), { recursive: true })
  const report = join(ws, 'canvas', sid, 'report.html')
  writeFileSync(report, '<!doctype html><img src="h3/E01-01/f1.png">')
  const api = _internals.makeRoutes({ token: 'tk', tools: {} })
  const get = async (extra) => {
    const u = new URL('http://localhost' + _internals.ROUTE_ROOT + '/api/media')
    for (const [k, v] of Object.entries({ token: 'tk', sessionId: sid, workspaceId: 'w', path: `canvas/${sid}/report.html`, ...extra })) {
      u.searchParams.set(k, v)
    }
    const out = { status: 0, headers: {}, body: '' }
    const chunks = []
    const res = new Writable({ write(chunk, enc, cb) { chunks.push(Buffer.from(chunk)); cb() } })
    res.headersSent = false
    res.writeHead = (status, headers) => {
      out.status = status
      out.headers = headers || {}
      res.headersSent = true
    }
    res.on('finish', () => { out.body = Buffer.concat(chunks).toString('utf8') })
    const fakeCtx = {
      workspaceRegistry: {
        get: () => ({ id: 'w', path: ws, sessionIds: [sid] }),
        list: () => [{ id: 'w', path: ws, sessionIds: [sid] }],
      },
    }
    await api.handleMedia(fakeCtx, res, u)
    await new Promise((r) => res.on('finish', r))
    return out
  }
  const inline = await get({ inline: '1', base: 'storyboard-report.html' })
  eq(inline.status, 200, 'inline 200')
  ok(String(inline.headers['content-type'] || '').includes('text/html'), 'content-type 是 html')
  ok(inline.body.includes('token=tk') && inline.body.includes('ref=h3%2FE01-01%2Ff1.png'), 'src 换成带 token 的媒体 URL', inline.body)
  ok(!inline.body.includes('src="h3/E01-01/f1.png"'), '原相对路径被替换')

  const plain = await get({})
  eq(plain.status, 200, '普通模式 200')
  ok(plain.body.includes('src="h3/E01-01/f1.png"'), '下载/打印模式保持原文件不变')

  // 重写出来的 ?ref= URL 必须真的能取到文件（相对路径 → 工作区文件）
  const ref = await get({ ref: 'h3/E01-01/f1.png' })
  eq(ref.status, 200, '?ref= 200（重写后的图能加载）')
  eq(ref.body, 'png', '?ref= 返回文件内容')
}

console.log(`\n${failed ? '✗' : '✓'} smoke-report-inline：${passed} 通过 / ${failed} 失败`)
process.exit(failed ? 1 : 0)
