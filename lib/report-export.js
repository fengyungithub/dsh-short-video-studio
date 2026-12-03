/**
 * lib/report-export.js —— 把 report 数据导出成自包含 HTML（工具与路由共用）
 *
 * 数据仍是真相源；导出物写到 canvas/<sid>/<nodeId>-report.html，并回写 page.file。
 * 只做渲染 + 落盘；project.json 由调用方 saveProject（保持串行化）。
 */
import { writeFile } from 'node:fs/promises'
import { validateReport, renderReportHtml } from './report-render.js'
import { resolveInside } from './dataset.js'

/**
 * @param {{dir:string, relFile:string, project:object, nodeId:string, subtitle?:string}} opts
 * @returns {Promise<{ok:true,node:object,abs:string,bytes:number,file:string}|{ok:false,error:string}>}
 */
export async function exportReportFile({ dir, relFile, project, nodeId, subtitle = '' }) {
  const node = (project?.nodes || []).find((n) => n.id === String(nodeId || ''))
  if (!node) return { ok: false, error: `节点不存在：${nodeId || '(空)'}` }
  const report = node.params?.page?.report || node.params?.report?.report || node.params?.report
  if (!Array.isArray(report?.blocks) || !report.blocks.length) {
    return { ok: false, error: '该节点没有 report.blocks（先让 skill 产 report 数据）' }
  }
  const v = validateReport(report)
  if (v.errors.length) return { ok: false, error: `报告数据校验失败：${v.errors.slice(0, 6).join('；')}` }
  const html = renderReportHtml(report, {
    subtitle: String(subtitle || node.title || ''),
    footer: '由画布 report 数据渲染 · 同一份数据也可在画布内查看',
  })
  // 同数据集写回一样做越界约束：节点 id 若被手改成 `../x`，不能写出 canvas/<sid>/。
  const abs = resolveInside(dir, `${node.id}-report.html`)
  if (!abs) return { ok: false, error: `导出路径越界：${node.id}` }
  await writeFile(abs, html, 'utf8')
  node.params = { ...(node.params || {}) }
  const page = node.params.page || node.params.report || {}
  node.params.page = { ...page, report, file: relFile }
  return { ok: true, node, abs, bytes: Buffer.byteLength(html), file: relFile }
}
