/**
 * 冒烟：上下文装配（P2.5）
 *
 * ① resolveNeeds：解析 / 预算 / 截断 / 去重 / attach / missing / dropped / 来源标记；
 * ② canvas_context 工具：返回 ctxId，并把 packet 记进 ctxLedger；
 * ③ POST /fields 带 ctxId：盖 authoredWith；未知 ctxId → 400。
 *
 * 用法：node scripts/smoke-context.mjs
 */
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveNeeds, generationInput, mergeInputs } from '../lib/context.js'
import { analyzeProject } from '../lib/graph.js'
import { inputSha } from '../lib/build.js'

process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
const { apply } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)} / 实际 ${JSON.stringify(a)}`)

const ws = mkdtempSync(join(tmpdir(), 'smoke-context-'))
mkdirSync(join(ws, 'canvas', 'c1'), { recursive: true })
writeFileSync(join(ws, 'ds.json'), JSON.stringify({ episodes: [{ hook: '雨夜渡口' }] }, null, 2))

const project = {
  nodes: [
    { id: 'cast', kind: 'entity', title: '沈知微', params: { values: { persona: { appearance: '鹅蛋脸，眉尖微蹙' }, image: { prompt: '月白立领对襟衫' } } } },
    { id: 'seg', kind: 'entity', title: 'E01-01', params: { values: { h3Prompt: '上一镜的走位句，尾巴要保留' } } },
  ],
  datasets: { outline: { jsonPath: 'ds.json', rev: 1 } },
}
const ctx = { project, root: ws }

console.log('# 1 解析与来源标记')
{
  const needs = {
    template: '{{look}} — {{face}}',
    slots: [
      { role: 'look', ref: 'dataset:outline#episodes[0].hook', priority: 1 },
      { role: 'face', ref: 'node:cast#field:persona.appearance', priority: 1, maxChars: 6 },
      { role: 'wardrobe', ref: 'node:cast#field:image.prompt', priority: 2 },
      { role: 'prevShot', ref: 'node:seg#field:h3Prompt', priority: 5, truncate: 'tail', maxChars: 5 },
      { role: 'ref', ref: 'asset:character:8f3a', mode: 'attach' },
      { role: 'fileimg', ref: 'canvas/c1/ref.png', mode: 'attach' },
      { role: 'gone', ref: 'node:nope#field:x' },
    ],
  }
  const r = resolveNeeds(needs, ctx)
  eq(Object.keys(r.packet).sort(), ['face', 'look', 'prevShot', 'wardrobe'], '四个文本槽')
  eq(r.attach.length, 2, '两个媒体槽（asset + file，都不进文本）')
  ok(!r.missing.some((m) => m.role === 'fileimg'), '文件 attach 槽不进 missing')
  eq(r.missing.length, 1, '缺失槽出声', JSON.stringify(r.missing))
  eq(r.render, '雨夜渡口 — 鹅蛋脸，眉尖', 'template 按槽填充（maxChars=6）')
  ok(r.packet.face.chars === 6 && r.packet.face.truncated, 'maxChars 截断并标记')
  eq(r.packet.prevShot.content, '尾巴要保留', 'truncate: tail 保留结尾（5 字）')
  ok(r.inputs.every((x) => x.role && x.ref), 'inputs 可用于 authoredWith 记账')
  ok(/^ctx_[0-9a-f]{12}$/.test(r.ctxId), 'ctxId 形态', r.ctxId)

  const again = resolveNeeds(needs, ctx)
  eq(again.ctxId, r.ctxId, '同输入同 ctxId（可复现）')
}

console.log('# 2 去重与预算')
{
  const needs = { slots: [
    { role: 'a', ref: 'dataset:outline#episodes[0].hook' },
    { role: 'b', ref: 'dataset:outline#episodes[0].hook' },
    { role: 'c', ref: 'node:cast#field:image.prompt', priority: 9 },
  ] }
  const r = resolveNeeds(needs, ctx)
  eq(Object.keys(r.packet), ['a', 'c'], '不同 ref 各自保留')
  const dup = resolveNeeds({ slots: [
    { role: 'a', ref: 'dataset:outline#episodes[0].hook' },
    { role: 'b', ref: 'dataset:outline#episodes[0].hook' },
  ] }, ctx)
  eq(Object.keys(dup.packet), ['a'], '同 ref+sha 只出现一次')
  const tiny = resolveNeeds({ slots: [
    { role: 'keep', ref: 'dataset:outline#episodes[0].hook', priority: 1 },
    { role: 'drop', ref: 'node:cast#field:image.prompt', priority: 9 },
  ] }, { ...ctx, budget: 8 })
  ok(tiny.dropped.some((d) => d.role === 'drop'), '超预算丢低优先级', JSON.stringify(tiny.dropped))
  ok(Boolean(tiny.packet.keep), '高优先级保留')
}

console.log('# 3 canvas_context + fields(ctxId)')
{
  // 数据坐标节点：fields 路由要求 source.dataset/path + editable 字段
  const proj = {
    schemaVersion: 1, sessionId: 'c1', settings: {}, approvals: {},
    datasets: { outline: { jsonPath: 'ds.json', rev: 1 } },
    nodes: [
      {
        id: 'other', kind: 'entity', title: '另一张卡', order: 2, createdAt: 1, updatedAt: 1,
        params: {
          source: { dataset: 'outline', path: 'episodes[0]' },
          fields: [{ key: 'hook', label: '钩子', type: 'text', path: 'hook', editable: true }],
          values: { hook: '雨夜渡口' },
        },
      },
      {
        id: 'cast', kind: 'entity', title: '沈知微', order: 1, createdAt: 1, updatedAt: 1,
        params: {
          source: { dataset: 'outline', path: 'episodes[0]' },
          fields: [{ key: 'hook', label: '钩子', type: 'text', path: 'hook', editable: true }],
          values: { hook: '雨夜渡口' },
          needs: { slots: [{ role: 'look', ref: 'dataset:outline#episodes[0].hook' }] },
        },
      },
    ],
  }
  writeFileSync(join(ws, 'canvas', 'c1', 'project.json'), JSON.stringify(proj, null, 2))

  const routes = []
  const reg = []
  apply({
    webServer: { register: (spec) => { routes.push(spec); return () => {} } },
    tools: { register: (t) => { reg.push(t); return () => {} } },
    systemPrompt: { section: () => () => {} },
    workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: ['c1'] }), list: () => [{ id: 'w', path: ws, sessionIds: ['c1'] }] },
    on: () => () => {},
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  })
  const T = Object.fromEntries(reg.map((t) => [t.name, t]))
  const exec = { agent: { id: 'c1', session: { id: 'c1', meta: { cwd: ws } } } }
  const out = await T.canvas_context.execute({ sessionId: 'c1', workspaceId: 'w', nodeId: 'cast' }, exec)
  ok(out.ok === true && /^ctx_/.test(out.ctxId), '工具返回 ctxId', JSON.stringify(out).slice(0, 200))
  eq(out.packet.look.content, '雨夜渡口', 'packet 内容来自数据集')

  const server = createServer((req, res) => routes[0].handler(req, res))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}/dsh-short-video-studio`
  const html = await (await fetch(base + '/')).text()
  const token = (html.match(/__DSH_SVS_TOKEN__ = "([^"]+)"/) || [])[1]
  const headers = { 'content-type': 'application/json', 'x-dsh-svs-token': token }
  const post = (path, body) => fetch(`${base}/api${path}?sessionId=c1&workspaceId=w`, { method: 'POST', headers, body: JSON.stringify(body) })

  const bad = await post('/canvas/node/cast/fields', { changes: { hook: '新钩子' }, ctxId: 'ctx_nope' })
  ok(bad.status === 400, '未知 ctxId → 400', String(bad.status))

  const wrong = await post('/canvas/node/other/fields', { changes: { hook: '盗用上下文' }, ctxId: out.ctxId })
  ok(wrong.status === 400, 'ctxId 属于别的节点 → 400', String(wrong.status))


  const good = await post('/canvas/node/cast/fields', { changes: { hook: '新钩子' }, ctxId: out.ctxId })
  const gb = await good.json()
  ok(good.status === 200 && gb.ok !== false, '带 ctxId 写字段成功', JSON.stringify(gb).slice(0, 200))
  const after = JSON.parse(readFileSync(join(ws, 'canvas', 'c1', 'project.json'), 'utf8')).nodes.find((n) => n.id === 'cast')
  eq(after.params.authoredWith?.ctxId, out.ctxId, 'authoredWith 记下 ctxId')
  ok(Array.isArray(after.params.authoredWith?.inputs) && after.params.authoredWith.inputs[0].ref === 'dataset:outline#episodes[0].hook', 'authoredWith 带输入指纹')

  // 不带 ctxId 的人工编辑：authoredWith 保留（软提示还能比较），只标 promptEdited
  const manual = await post('/canvas/node/cast/fields', { changes: { hook: '人工改' } })
  ok(manual.status === 200, '人工编辑成功', String(manual.status))
  const manualNode = JSON.parse(readFileSync(join(ws, 'canvas', 'c1', 'project.json'), 'utf8')).nodes.find((n) => n.id === 'cast')
  ok(Boolean(manualNode.params?.authoredWith?.ctxId), 'authoredWith 不被清空', JSON.stringify(manualNode.params?.authoredWith))
  eq(manualNode.params?.promptEdited, true, 'promptEdited 标记人工编辑')

  console.log('# 4 authoredWith 软失效：prompt-review（不阻塞）')
  {
    // fields 路由已把 hook 改成「新钩子」；authoredWith 记的是「雨夜渡口」的 sha
    const projNow = JSON.parse(readFileSync(join(ws, 'canvas', 'c1', 'project.json'), 'utf8'))
    const shaOf = (ref) => inputSha(ref, { project: projNow, root: ws })
    const g = analyzeProject(projNow, { shaOf })
    const info = g.nodes.get('cast')
    ok(info.status === 'ready', '软失效不阻塞：status 仍 ready', info.status)
    ok(info.promptReview === true, 'promptReview = true')
    eq(info.reviews?.[0]?.role, 'look', 'review 指出是哪个槽变了')

    const resp = await fetch(`${base}/api/canvas/graph?sessionId=c1&workspaceId=w`, { headers })
    const body = await resp.json()
    const routed = body.nodes.find((n) => n.id === 'cast')
    ok(routed?.promptReview === true && Array.isArray(routed.reviews), '图接口带出 promptReview/reviews', JSON.stringify(routed).slice(0, 200))

    // 上游改回原值 → 软失效消失
    writeFileSync(join(ws, 'ds.json'), JSON.stringify({ episodes: [{ hook: '雨夜渡口' }] }, null, 2))
    const g2 = analyzeProject(projNow, { shaOf: (ref) => inputSha(ref, { project: projNow, root: ws }) })
    ok(g2.nodes.get('cast').promptReview === false, '上游改回 → 软失效消失')
  }
  await new Promise((r) => server.close(r))
}

console.log('# 5 生成路径（档 3）：needs → prompt/refs，合并 build.inputs')
{
  const node = { id: 'n1', params: { needs: { template: '{{look}} — {{face}}', slots: [
    { role: 'look', ref: 'dataset:outline#episodes[0].hook' },
    { role: 'face', ref: 'node:cast#field:persona.appearance' },
    { role: 'ref', ref: 'asset:character:8f3a', mode: 'attach' },
  ] } } }
  const gen = generationInput(node, ctx)
  ok(gen.prompt.includes('雨夜渡口'), 'prompt 由 needs 拼出')
  eq(gen.refs, ['asset:character:8f3a'], 'attach 槽进 refs')
  eq(gen.inputs.length, 3, 'inputs 覆盖文本与 attach')
  eq(generationInput({ id: 'x', params: {} }, ctx), null, '没有 needs → null')

  const merged = mergeInputs(
    [{ role: 'ref', ref: 'node:a', sha: 'old' }, { role: 'ref', ref: 'node:b', sha: 'b' }],
    [{ role: 'ref', ref: 'node:a', sha: 'new' }],
  )
  eq(merged.find((x) => x.ref === 'node:a').sha, 'new', '同 ref 新值覆盖')
  eq(merged.length, 2, '不同 ref 保留')
}

console.log('# 5b 生成路径不按 400 字默认截断')
{
  const long = '长'.repeat(1000)
  const p3 = { nodes: [{ id: 'big', kind: 'text', title: 'big', params: { values: {} }, content: long }], datasets: {} }
  const gen = generationInput({ id: 'g', params: { needs: { template: '{{body}}', slots: [{ role: 'body', ref: 'node:big' }] } } }, { project: p3, root: ws })
  ok(gen.prompt.length > 900, '长内容完整进 prompt（不被 400 字截断）', String(gen.prompt.length))
}

console.log('# 6 verbatim：逐字槽一变就升硬失效，缺失则不能生成')
{
  const needs = { slots: [{ role: 'line', ref: 'dataset:outline#episodes[0].hook', verbatim: true }] }
  const r = resolveNeeds(needs, ctx)
  ok(r.inputs[0].verbatim === true, 'inputs 保留 verbatim 标记')
  const gen = generationInput({ id: 'v', params: { needs } }, ctx)
  eq(gen.verbatimRefs, ['dataset:outline#episodes[0].hook'], 'generationInput 给出 verbatimRefs')
  const miss = generationInput({ id: 'v', params: { needs: { slots: [{ role: 'x', ref: 'node:nope', verbatim: true }] } } }, ctx)
  eq(miss.missingVerbatim.length, 1, '缺失的逐字槽进 missingVerbatim')

  // 图：authoredWith 的逐字输入变了 → status=stale（不是 prompt-review）
  const p2 = { nodes: [], datasets: ctx.project.datasets, settings: {} }
  const sha = inputSha('dataset:outline#episodes[0].hook', { project: p2, root: ws })
  p2.nodes.push({ id: 'k', kind: 'text', title: 'k', updatedAt: 1, createdAt: 1, params: {
    authoredWith: { ctxId: 'ctx_x', at: 1, inputs: [{ role: 'line', ref: 'dataset:outline#episodes[0].hook', sha: sha.sha }] },
    verbatimRefs: ['dataset:outline#episodes[0].hook'],
  } })
  const old = readFileSync(join(ws, 'ds.json'), 'utf8')
  writeFileSync(join(ws, 'ds.json'), JSON.stringify({ episodes: [{ hook: '改过的逐字台词' }] }, null, 2))
  const g = analyzeProject(p2, { shaOf: (ref) => inputSha(ref, { project: p2, root: ws }) })
  ok(g.nodes.get('k').status === 'stale', '逐字槽变 → stale', JSON.stringify(g.nodes.get('k')))
  ok((g.nodes.get('k').reasons || []).some((x) => x.code === 'verbatim-changed'), '原因是 verbatim-changed', JSON.stringify(g.nodes.get('k').reasons))
  eq(g.nodes.get('k').promptReview, false, '不再只是软提示')
  writeFileSync(join(ws, 'ds.json'), old)
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
