/**
 * 冒烟：文本/表格节点 → 交付文件导出（只出 .html，零依赖）。
 *
 * 历史：这里原本测 HTML→PDF 转换（puppeteer-core + 本机 Chrome）。
 * PDF 已移除——每个节点 3–4s、且为一个可选交付形态背几十 MB 依赖不划算。
 * 现在只验「写节点会产出可打开的 .html」这条实际链路。
 *
 * 用法：node scripts/smoke-text-export.mjs
 */

import { mkdtempSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { apply } = await import('../lib/index.js')

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; return true }
  fail++
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`)
  return false
}

const tmpRoot = mkdtempSync(join(tmpdir(), 'svs-text-export-'))
const SID = 'smoke-export'
mkdirSync(join(tmpRoot, 'canvas', SID), { recursive: true })

const registered = []
const workspace = { id: 'ws', path: tmpRoot, sessionIds: [SID] }
process.env.DSH_SVS_SKILL_INSTALL = 'off'
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { registered.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: (id) => (id === 'ws' ? workspace : undefined), list: () => [workspace] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const byName = Object.fromEntries(registered.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: tmpRoot } } } }
// v1.21：写入入口统一成 canvas_put（nodes 数组）。这里做一层薄适配，
// 让本文件的旧签名（kind/title/content/group/nodeId）不用逐处改。
const call = async (name, args) => {
  if (name === 'canvas_write_node') {
    const r = await byName.canvas_put.execute({ sessionId: SID, workspaceId: 'ws',
      nodes: [{ kind: args.kind, title: args.title, content: args.content, group: args.group, nodeId: args.nodeId, exportFiles: args.exportFiles }] }, exec)
    const n = r.nodes?.[0] || {}
    return { nodeId: n.nodeId || '', error: n.error || r.error || '' }
  }
  return byName[name].execute({ sessionId: SID, workspaceId: 'ws', ...args }, exec)
}

console.log('[1] 文本节点导出 .html')
{
  const t0 = Date.now()
  const r = await call('canvas_write_node', {
    kind: 'text', title: '项目简报', content: '# 标题\n\n段落内容 **粗体**', group: 'story planning',
  })
  const ms = Date.now() - t0
  ok('写入成功', !r.error, r.error)
  ok(`导出很快（实际 ${ms}ms，不再有 Chrome 启动的 3–4s）`, ms < 1500)

  const project = JSON.parse(readFileSync(join(tmpRoot, 'canvas', SID, 'project.json'), 'utf8'))
  const node = project.nodes.find((n) => n.id === r.nodeId)
  ok('节点记了 file 字段', Boolean(node?.file), JSON.stringify(node?.file))
  ok('扩展名是 .html', String(node?.file || '').endsWith('.html'), node?.file)
  ok('文件真的存在', existsSync(join(tmpRoot, node.file)), node.file)

  const html = readFileSync(join(tmpRoot, node.file), 'utf8')
  ok('是完整 HTML', /<html[\s>]/i.test(html) && /<\/html>/i.test(html))
  ok('标题进去了', html.includes('项目简报'))
  ok('正文进去了', html.includes('段落内容'))
  ok('markdown 被渲染（粗体→strong/em）', /<strong>|<b>|<em>/.test(html))
  ok('不再是 PDF', !node.file.endsWith('.pdf'))
}

console.log('[2] 表格节点同样导出')
{
  const r = await call('canvas_write_node', {
    kind: 'table', title: '镜头表', content: '| 镜头编号 | 描述 |\n| --- | --- |\n| S01 | 河岸 |\n', group: 'shot table',
  })
  ok('写入成功', !r.error, r.error)
  const project = JSON.parse(readFileSync(join(tmpRoot, 'canvas', SID, 'project.json'), 'utf8'))
  const node = project.nodes.find((n) => n.id === r.nodeId)
  ok('.html 存在', existsSync(join(tmpRoot, node.file)))
  const html = readFileSync(join(tmpRoot, node.file), 'utf8')
  ok('表格被渲染成 <table>', /<table[\s>]/i.test(html))
}

console.log('[3] exportFiles:false 跳过导出')
{
  const t0 = Date.now()
  const r = await call('canvas_write_node', {
    kind: 'text', title: '中间产物', content: 'x', group: 'story planning', exportFiles: false,
  })
  const ms = Date.now() - t0
  ok('写入成功', !r.error, r.error)
  ok(`跳过导出更快（实际 ${ms}ms）`, ms < 500)
  const project = JSON.parse(readFileSync(join(tmpRoot, 'canvas', SID, 'project.json'), 'utf8'))
  const node = project.nodes.find((n) => n.id === r.nodeId)
  ok('没有 file 字段', !node?.file, JSON.stringify(node?.file))
}

console.log('[4] 不再有 PDF 依赖')
{
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  ok('package.json 无 puppeteer-core', !pkg.dependencies?.['puppeteer-core'],
    JSON.stringify(pkg.dependencies))
  ok('package.json 无 dependencies.puppeteer',
    !Object.keys(pkg.dependencies || {}).some((k) => /puppeteer/i.test(k)))
  ok('lib/pdf.js 已移除', !existsSync(new URL('../lib/pdf.js', import.meta.url)))
  ok('smoke 链里没有 smoke-pdf', !String(pkg.scripts?.smoke || '').includes('smoke-pdf'))
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
