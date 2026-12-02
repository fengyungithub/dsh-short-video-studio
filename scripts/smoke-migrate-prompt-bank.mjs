/**
 * 冒烟：提示词节点迁移（D7 存量）
 *
 * 覆盖 scripts/migrate-prompt-bank.mjs 的四条规则：
 *   ① 正文一致 → 软删；② 产物没提示词 → 回填后软删；
 *   ③ 两份不一致 → 以产物为准、旧正文进 promptHistory；④ 孤儿不动；
 * 外加 `--backfill-recipe`：老 image/video 节点补 recipe（抽卡可重放）。
 *
 * 用法：node scripts/smoke-migrate-prompt-bank.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
process.env.DSH_SVS_CONFIG = '/nonexistent/svs-smoke-config.json'

const { migrateProject } = await import('./migrate-prompt-bank.mjs')
const { _internals } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-migrate-pb-'))
const SID = 's1'
const dir = join(ws, 'canvas', SID)
mkdirSync(dir, { recursive: true })

const bank = (id, promptFor, content, title) => ({
  id, kind: 'text', title: title || `${id} 提示词（分档）`, content, group: '⑦ 视频',
  params: { promptBank: true, promptFor, updatedAt: 1 }, createdAt: 1, updatedAt: 1, order: 1, status: 'ready',
})
const video = (id, prompt, extra = {}) => ({
  id, kind: 'video', title: `${id} 片段`, media: `canvas/${SID}/${id}_00001_.mp4`, group: '⑦ 视频',
  params: { capability: 'video.reference2video', type: 'r2v', prompt, length: 124, tier: 'fast', ...extra },
  createdAt: 1, updatedAt: 1, order: 2, status: 'ready',
})

const project = {
  settings: {}, approvals: {}, askLedger: [], datasets: {},
  nodes: [
    video('v1', 'SAME_PROMPT'),
    bank('b1', 'v1', 'SAME_PROMPT'),
    video('v2', ''),
    bank('b2', 'v2', 'FILL_PROMPT'),
    video('v3', 'NEW_PROMPT'),
    bank('b3', 'v3', 'OLD_PROMPT'),
    bank('b4', 'missing-node', 'ORPHAN_PROMPT'),
    { id: 'img1', kind: 'image', title: '老图片', media: `canvas/${SID}/old.png`, group: 'refs', params: { prompt: '老图的提示词', ref_nodes: [] }, createdAt: 1, updatedAt: 1, order: 3, status: 'ready' },
  ],
}
writeFileSync(join(dir, 'project.json'), JSON.stringify(project, null, 2))

console.log('# 1 migrateProject（纯函数）')
const report = migrateProject(project, { recipeFromNode: _internals.recipeFromNode, backfillRecipe: true })
{
  const byId = new Map(project.nodes.map((n) => [n.id, n]))
  ok(report.merged.length === 1 && report.merged[0].nodeId === 'v1', '① 一致 → 合并', JSON.stringify(report.merged))
  ok(byId.get('b1').params.deprecated === true && byId.get('b1').params.mergedInto === 'v1', '一致 → 文本节点软删')
  ok(report.filled.length === 1 && byId.get('v2').params.prompt === 'FILL_PROMPT', '② 空提示词 → 回填', String(byId.get('v2').params.prompt))
  ok(byId.get('b2').params.deprecated === true, '回填后文本节点软删')
  ok(report.history.length === 1 && byId.get('v3').params.prompt === 'NEW_PROMPT', '③ 不一致 → 以产物为准', String(byId.get('v3').params.prompt))
  ok(Array.isArray(byId.get('v3').params.promptHistory) && byId.get('v3').params.promptHistory[0].prompt === 'OLD_PROMPT', '旧正文进 promptHistory')
  ok(report.orphans.length === 1 && report.orphans[0].nodeId === 'b4', '④ 孤儿只报告', JSON.stringify(report.orphans))
  ok(byId.get('b4').params.deprecated === undefined, '孤儿不被软删')
  ok(report.recipes.some((r) => r.nodeId === 'img1'), '⑤ 老图片节点补 recipe')
  ok(byId.get('img1').params.recipe && byId.get('img1').params.recipe.capability === 'image.text2image', '补出来的 recipe 能力正确', JSON.stringify(byId.get('img1').params.recipe?.capability))
  ok(byId.get('v1').params.recipe && byId.get('v1').params.recipe.type === 'r2v', '老视频节点补 recipe 形状正确')
}

console.log('# 2 CLI --apply 写回')
{
  // 重新造一份（上一步已经改过内存对象）
  writeFileSync(join(dir, 'project.json'), JSON.stringify(JSON.parse(JSON.stringify(project)), null, 2))
  const out = execFileSync(process.execPath, ['scripts/migrate-prompt-bank.mjs', '--workspace', ws, '--session', SID, '--apply', '--backfill-recipe'], { encoding: 'utf8', cwd: process.cwd() })
  ok(/已写回/.test(out), 'CLI 报告已写回', out.split('\n').slice(-2).join(' | '))
  const after = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'))
  const byId = new Map(after.nodes.map((n) => [n.id, n]))
  ok(byId.get('b1').params.deprecated === true && byId.get('b2').params.deprecated === true && byId.get('b3').params.deprecated === true, '三个关联提示词节点都软删')
  ok(byId.get('b4').params.deprecated === undefined, '孤儿保持原样')
  ok(Boolean(byId.get('img1').params.recipe), 'recipe 落盘')
}

console.log('# 3 dry-run 不写文件')
{
  const before = JSON.stringify(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).nodes.map((n) => n.params?.deprecated))
  const out = execFileSync(process.execPath, ['scripts/migrate-prompt-bank.mjs', '--workspace', ws, '--session', SID], { encoding: 'utf8', cwd: process.cwd() })
  ok(/dry-run/.test(out), 'dry-run 有提示', out.split('\n').slice(-1)[0])
  const after = JSON.stringify(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).nodes.map((n) => n.params?.deprecated))
  ok(before === after, 'dry-run 没有改动文件')
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
