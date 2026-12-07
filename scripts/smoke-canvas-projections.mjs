/**
 * 冒烟：自带 skill 的 plan 全部能被 canvas_apply 投影（总数 = 50 节点）
 *
 * 每个 skill 独立会话；覆盖：
 *   ① 节点数 / kind / page；② 重跑幂等；③ 可编辑字段 pull 回写 JSON；④ staging 无 page；
 *   ⑤ novel-style：paletteSwatches 是派生字段（无 JSON 路径），plan 必须能直接 apply。
 *
 * 用法：node scripts/smoke-canvas-projections.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPath } from '../lib/dataset.js'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')

const { buildPlan: outlinePlan } = await import('../skills/novel-outline/scripts/plan.mjs')
const { buildPlan: artPlan } = await import('../skills/novel-art/scripts/plan.mjs')
const { buildPlan: castPlan } = await import('../skills/novel-characters/scripts/plan.mjs')
const { buildPlan: scriptPlan } = await import('../skills/novel-script/scripts/plan.mjs')
const { buildPlan: stagingPlan } = await import('../skills/novel-staging/scripts/plan.mjs')
const { buildPlan: storyboardPlan } = await import('../skills/novel-storyboard/scripts/plan.mjs')
const { buildPlan: stylePlan } = await import('../skills/novel-style/scripts/style-plan.mjs')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = mkdtempSync(join(tmpdir(), 'smoke-projections-'))
mkdirSync(join(ws, 'out'), { recursive: true })
const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [] }), list: () => [{ id: 'w', path: ws, sessionIds: [] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const callAs = (sid, n, a) => T[n].execute({ sessionId: sid, workspaceId: 'w', ...a }, { agent: { id: sid, session: { id: sid, meta: { cwd: ws } } } })

const SRC = {
  outline: 'skills/novel-outline/examples/渡口-outline.json',
  art: 'skills/novel-art/examples/渡口-art.json',
  cast: 'skills/novel-characters/examples/渡口-cast.json',
  script: 'skills/novel-script/examples/渡口-script.json',
  staging: 'skills/novel-staging/examples/渡口-staging.json',
  storyboard: 'skills/novel-storyboard/examples/渡口-storyboard.json',
}
const builders = { outline: outlinePlan, art: artPlan, cast: castPlan, script: scriptPlan, staging: stagingPlan, storyboard: storyboardPlan }
const EXPECT = { outline: { form: 6, page: 1 }, art: { form: 5, page: 1 }, cast: { form: 4, page: 1 }, script: { form: 9, page: 1 }, staging: { form: 9, page: 1 }, storyboard: { form: 10, page: 1 } }
const HTML = { outline: 'outline', art: 'art', cast: 'cast', script: 'script', storyboard: 'storyboard' }

let total = 0
for (const name of Object.keys(SRC)) {
  console.log(`# ${name}`)
  const jsonRel = `out/${name}.json`
  copyFileSync(SRC[name], join(ws, jsonRel))
  const htmlRel = `out/${name}-report.html`
  if (HTML[name]) writeFileSync(join(ws, htmlRel), `<!doctype html><title>${name}</title><p>ok</p>`)
  const board = JSON.parse(readFileSync(join(ws, jsonRel), 'utf8'))
  const plan = builders[name](board, { datasetPath: jsonRel, ...(HTML[name] ? { htmlPath: htmlRel } : {}) })
  const sid = `s-${name}`
  const r = await callAs(sid, 'canvas_apply', { plan })
  ok(r.ok === true, `${name} 投影成功`, r.error)
  const p = JSON.parse(readFileSync(join(ws, 'canvas', sid, 'project.json'), 'utf8'))
  const forms = p.nodes.filter((n) => n.kind === 'entity').length
  const pages = p.nodes.filter((n) => n.kind === 'page').length
  const stage = p.nodes.filter((n) => n.kind === 'stage').length
  ok(forms === EXPECT[name].form, `${name} record 节点 ${forms}/${EXPECT[name].form}`)
  ok(pages === EXPECT[name].page, `${name} page 节点 ${pages}/${EXPECT[name].page}`)
  if (EXPECT[name].stage !== undefined) ok(stage === EXPECT[name].stage, `${name} stage 节点 ${stage}/${EXPECT[name].stage}`)
  total += p.nodes.length
  const r2 = await callAs(sid, 'canvas_apply', { plan })
  ok(r2.ok === true && r2.created === 0 && r2.updated === 0, `${name} 重跑幂等（unchanged=${r2.unchanged}）`, JSON.stringify({ c: r2.created, u: r2.updated }))

  // 可编辑字段 → canvas_pull(apply) 写回
  const node = p.nodes.find((n) => n.kind === 'entity' && Array.isArray(n.params?.fields) && n.params.fields.some((f) => f.editable === true && f.type !== 'json'))
  if (node) {
    const field = node.params.fields.find((f) => f.editable === true && f.type !== 'json')
    node.params.values[field.key] = `画布改-${name}`
    node.params.dirty = [field.key]
    writeFileSync(join(ws, 'canvas', sid, 'project.json'), JSON.stringify(p, null, 2))
    const pr = await callAs(sid, 'canvas_pull', { apply: true })
    ok(pr.ok === true && pr.applied.length >= 1, `${name} pull apply 写回`, pr.error)
    const json = JSON.parse(readFileSync(join(ws, jsonRel), 'utf8'))
    const at = getPath(json, node.params.source.path)
    const got = at.ok ? getPath(at.value, field.path) : { ok: false }
    ok(got.ok && got.value === `画布改-${name}`, `${name} JSON 字段已更新（${field.path}）`, JSON.stringify(got))
  }
}
console.log('# style')
{
  const jsonRel = 'out/style.json'
  copyFileSync('skills/novel-style/examples/rain-night.json', join(ws, jsonRel))
  const doc = JSON.parse(readFileSync(join(ws, jsonRel), 'utf8'))
  const plan = stylePlan(doc, jsonRel)
  const sid = 's-style'
  const r = await callAs(sid, 'canvas_apply', { plan })
  ok(r.ok === true, 'style 投影成功', r.error)
  const p = JSON.parse(readFileSync(join(ws, 'canvas', sid, 'project.json'), 'utf8'))
  const node = p.nodes.find((n) => n.params?.key === 'style:project')
  ok(node && Array.isArray(node.params.values.paletteSwatches) && node.params.values.paletteSwatches.length === 5, 'style 色板 swatches 落值')
  const f = node?.params.fields.find((x) => x.key === 'paletteSwatches')
  ok(f && f.type === 'derived' && !f.path, 'paletteSwatches 是派生字段（无 JSON 路径，缺键不会让 apply 失败）')
  total += p.nodes.length
  const r2 = await callAs(sid, 'canvas_apply', { plan })
  ok(r2.ok === true && r2.created === 0 && r2.updated === 0, 'style 重跑幂等', JSON.stringify({ c: r2.created, u: r2.updated }))
}
ok(total === 50, `七 skill 节点总数 = 50（实际 ${total}）`)

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
