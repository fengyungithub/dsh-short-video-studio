/**
 * 冒烟：plan 声明的 inputs → build.inputs（P1 收尾）
 *
 * 验证：
 *   ① `canvas_apply` 把 plan 节点的 `inputs`（dataset:<name>）写成 build.inputs；
 *   ② 数据集内容变了 → 报告/卡片按 input-changed 失效（不是时间戳猜的）；
 *   ③ 重新投影后指纹更新，状态自动回 ready；
 *   ④ 整个数据集的引用（dataset:<name>）与切片引用（dataset:<name>#path）都能解析。
 *
 * 用法：node scripts/smoke-plan-inputs.mjs
 */
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')
const { buildPlan } = await import('../skills/novel-outline/scripts/plan.mjs')
const { analyzeProject } = await import('../lib/graph.js')
const { inputSha } = await import('../lib/build.js')

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

const ws = mkdtempSync(join(tmpdir(), 'smoke-plan-inputs-'))
mkdirSync(join(ws, 'canvas', 's1'), { recursive: true })
copyFileSync(resolve(ROOT, 'skills/novel-outline/examples/渡口-outline.json'), join(ws, 'outline.json'))
const outlinePath = join(ws, 'outline.json')
const outline = JSON.parse(readFileSync(outlinePath, 'utf8'))

const prev = process.cwd()
process.chdir(ws)
const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: ['s1'] }), list: () => [{ id: 'w', path: ws, sessionIds: ['s1'] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const exec = { agent: { id: 's1', session: { id: 's1', meta: { cwd: ws } } } }
const call = (n, a) => T[n].execute({ sessionId: 's1', workspaceId: 'w', ...a }, exec)
const projectPath = join(ws, 'canvas', 's1', 'project.json')
const readProject = () => JSON.parse(readFileSync(projectPath, 'utf8'))
const pageOf = (p) => p.nodes.find((n) => n.kind === 'page')
let firstSha = ''

try {
  console.log('# 1 plan 的 dataset 输入写进 build.inputs')
  {
    const plan = buildPlan(outline, { datasetPath: 'outline.json' })
    const r = await call('canvas_apply', { plan })
    ok(r.ok !== false, 'apply 成功', JSON.stringify(r).slice(0, 200))
    const page = pageOf(readProject())
    ok(Array.isArray(page?.params?.build?.inputs) && page.params.build.inputs.length === 1, 'page 有 1 条 build.input')
    eq(page.params.build.inputs[0].ref, 'dataset:outline', '引用是整份数据集')
    ok(/^sha256:/.test(page.params.build.inputs[0].sha || ''), '输入带内容指纹', JSON.stringify(page.params.build.inputs[0]))
    firstSha = page.params.build.inputs[0].sha
    eq(page.params.build.recipeHash, 'plan:outline:page', 'recipeHash 记录 plan key')
  }

  console.log('# 2 数据集变化 → 报告节点 stale（input-changed）')
  {
    const p1 = readProject()
    const page = pageOf(p1)
    const shaOf = (ref) => inputSha(ref, { project: p1, root: ws })
    ok(analyzeProject(p1, { shaOf }).nodes.get(page.id).status === 'ready', '初始 ready')

    const next = JSON.parse(readFileSync(outlinePath, 'utf8'))
    next.episodes[0].hook = '改动后的钩子'
    writeFileSync(outlinePath, JSON.stringify(next, null, 2))

    const g = analyzeProject(p1, { shaOf })
    const st = g.nodes.get(page.id)
    ok(st.status === 'stale', '数据集变 → stale', JSON.stringify(st.reasons))
    ok((st.reasons || []).some((x) => x.code === 'input-changed' && String(x.detail || '').includes('dataset:outline')), '原因是 input-changed（数据集）', JSON.stringify(st.reasons))
  }

  console.log('# 3 重新投影 → 指纹更新、自动恢复')
  {
    const next = JSON.parse(readFileSync(outlinePath, 'utf8'))
    const plan = buildPlan(next, { datasetPath: 'outline.json' })
    const r = await call('canvas_apply', { plan })
    ok(r.ok !== false, 're-apply 成功', JSON.stringify(r).slice(0, 200))
    const p2 = readProject()
    const page = pageOf(p2)
    const shaOf = (ref) => inputSha(ref, { project: p2, root: ws })
    ok(analyzeProject(p2, { shaOf }).nodes.get(page.id).status === 'ready', '重投影后 ready')
    ok(page.params.build.inputs[0].sha !== firstSha, 'sha 已随数据更新')
  }

  console.log('# 4 整份数据集与切片引用都能解析')
  {
    const p = readProject()
    const whole = inputSha('dataset:outline', { project: p, root: ws })
    const slice = inputSha('dataset:outline#episodes[0].hook', { project: p, root: ws })
    ok(whole.ok && slice.ok, '两种引用都 ok')
    ok(whole.sha !== slice.sha, '整份与切片的指纹不同（粒度不同）')
    const missing = inputSha('dataset:nope', { project: p, root: ws })
    ok(!missing.ok && /未注册/.test(missing.reason || ''), '未注册数据集 → ok:false')
  }
} finally {
  process.chdir(prev)
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
