process.env.DSH_SVS_SKILL_INSTALL = 'off' // 测试隔离：不碰真实 ~/.dsh/skills（apply 时读取）
/**
 * scripts/smoke-render-contract.mjs —— **工具 output.render 返回形态契约**回归
 *
 * 为什么要有它（真实事故）：
 *   用户会话里 `canvas_put` 持续报 `Error: content.some is not a function`。
 *   根因不是执行失败——节点早就写进 project.json 了——而是 `output.render`
 *   返回了**裸字符串**。宿主把 render 的返回值原样塞进消息的 `content` 字段，
 *   传输层紧接着做 `msg.content.some(...)`，字符串没有 `.some`，于是下一轮请求
 *   组装时崩掉，症状看起来像是「这个工具坏了」。
 *
 *   正确写法是返回内容块数组：`[{ type: 'text', text: '…' }]`（本仓库的 `text()` 助手）。
 *   本文件在同一产品里还抓到第二次：`check_shot_plan` 的 `value.issues.map(...)`
 *   在失败路径上 `issues` 缺失 → render 抛错 → 宿主丢掉整条结果。
 *
 * 本回归守两件事：
 *   [A] 形态：**每个工具**的 render 在任意输入下都必须返回「内容块数组」，
 *       数组元素必须是 `{ type: string }` 且有对应载荷（text 块必须是字符串）。
 *   [B] 健壮：render **不许抛错**。喂空对象 / undefined 字段 / 失败路径，
 *       用 Proxy 实现「任意未声明字段的读取都返回 undefined」，逼出
 *       `value.foo.bar` 这类未防御的深读。
 *
 * 方法：**行为探针**而非 AST 扫描——直接 import 模块、遍历 `makeTools()` 的产物、
 * 真的调用 render。没有元测试（改测试才能让它通过）。
 *
 * 不渲染、不调 ComfyUI、不写画布。
 *
 * 用法：node scripts/smoke-render-contract.mjs
 */

const { _internals } = await import('../lib/index.js')

let passed = 0
let failed = 0
const failures = []
function ok(name, cond, detail = '') {
  if (cond) { passed++; console.log('  ok -', name); return true }
  failed++
  failures.push({ name, detail })
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`)
  return false
}

const tools = _internals.makeTools({})
const T = Object.fromEntries(tools.map((t) => [t.name, t]))

// ---------------------------------------------------------------------------
// 内容块形态校验
// ---------------------------------------------------------------------------

/** 合法的内容块：必须有 string 的 type，且按类型带载荷。 */
function blockProblem(block) {
  if (!block || typeof block !== 'object') return `块不是对象：${String(block)}`
  if (typeof block.type !== 'string' || !block.type) return `块缺 type：${JSON.stringify(block)}`
  if (block.type === 'text' && typeof block.text !== 'string') return `text 块缺 string 载荷：${JSON.stringify(block)}`
  if (block.type === 'image' && !block.attachment && !block.url && !block.data) return `image 块无载荷：${JSON.stringify(Object.keys(block))}`
  return ''
}

/**
 * 调一次 render 并校验契约。返回 { ok, problem }。
 * 抛错、非数组、元素不合法 → 都算违约（宿主侧都会变成「工具坏了」）。
 */
function checkRender(tool, label, value) {
  let out
  try {
    out = tool.output.render({}, value)
  } catch (error) {
    return { ok: false, problem: `render 抛错：${error?.message || String(error)}` }
  }
  if (!Array.isArray(out)) {
    // 这就是原始事故的形态：字符串进入 msg.content，宿主 content.some 崩
    const kind = out === null ? 'null' : typeof out
    const preview = typeof out === 'string' ? JSON.stringify(out.slice(0, 60)) : String(out)
    return { ok: false, problem: `render 返回 ${kind} 而非数组（宿主会报 content.some is not a function）：${preview}` }
  }
  if (out.length === 0) return { ok: false, problem: 'render 返回空数组（宿主拿不到任何内容）' }
  for (let i = 0; i < out.length; i++) {
    const p = blockProblem(out[i])
    if (p) return { ok: false, problem: `第 ${i} 块不合法：${p}` }
  }
  return { ok: true, problem: '' }
}

/** 深递归 Proxy：第一次读返回子 Proxy（继续深读），调用它得到 undefined。 */
function deepUndefined() {
  const cache = new Map()
  let make
  const handler = {
    get(_t, prop) {
      if (prop === Symbol.toPrimitive || prop === 'toString' || prop === 'valueOf') return () => ''
      if (prop === Symbol.iterator) return function* () {}
      if (prop === 'then') return undefined
      return make()
    },
    apply() { return undefined },
    has() { return false },
  }
  make = () => {
    if (cache.has(handler)) return cache.get(handler)
    const p = new Proxy(function () {}, handler)
    cache.set(handler, p)
    return p
  }
  return make()
}

// ---------------------------------------------------------------------------
// [A] 形态契约：每个工具 × 关键形态
// ---------------------------------------------------------------------------

console.log('# [A] 每个工具的 render 必须返回内容块数组')

ok('makeTools() 有产出', Array.isArray(tools) && tools.length > 0, `实际 ${tools?.length}`)

const allNames = tools.map((t) => t.name)

// 所有工具都必须声明 render（没有 render 的工具有的宿主会直接不显示结果）
for (const t of tools) {
  ok(`${t.name} 声明了 output.render`, typeof t.output?.render === 'function',
    `output=${JSON.stringify(Object.keys(t.output || {}))}`)
}

/**
 * 通用形态集：成功 / 失败 / 空对象。
 * 这三个形态必须对**所有**工具成立——它们不依赖具体字段名。
 * 空对象那一组专治「render 直接读 value.foo.bar」。
 */
const GENERIC_SHAPES = [
  ['成功最小形态 {ok:true}', { ok: true }],
  ['失败形态 {ok:false,error}', { ok: false, error: 'boom' }],
  ['全空对象 {}', {}],
]

for (const t of tools) {
  for (const [label, value] of GENERIC_SHAPES) {
    const r = checkRender(t, label, value)
    ok(`${t.name} · ${label}`, r.ok, r.problem)
  }
}

// ---------------------------------------------------------------------------
// [B] 健壮：深读未防御字段不许让 render 抛错
// ---------------------------------------------------------------------------

console.log('# [B] render 读未声明字段（深 Proxy）不许抛错')

for (const t of tools) {
  const r = checkRender(t, 'deep-undefined', deepUndefined())
  ok(`${t.name} · 任意字段缺失`, r.ok, r.problem)
}

// ---------------------------------------------------------------------------
// [C] 事故复现：canvas_put 必须返回数组（不是裸字符串）
// ---------------------------------------------------------------------------

console.log('# [C] 原始事故回归：canvas_put 的 render 返回形态')

{
  const put = T.canvas_put
  ok('canvas_put 已注册', !!put)

  const success = put.output.render({}, {
    ok: true,
    nodes: [{ kind: 'text', title: '角色卡', nodeId: 'abcdef01-2345', action: 'created' }],
    byKey: {},
    warnings: [],
    error: '',
  })
  ok('canvas_put 成功路径返回数组', Array.isArray(success),
    `实际类型 ${typeof success}：${JSON.stringify(String(success).slice(0, 80))}`)
  ok('canvas_put 成功路径是 text 块', success?.[0]?.type === 'text')
  ok('canvas_put 成功路径带节点标题', String(success?.[0]?.text || '').includes('角色卡'),
    JSON.stringify(success?.[0]?.text))

  const errOut = put.output.render({}, { ok: false, error: '写入失败', nodes: [], warnings: [] })
  ok('canvas_put 失败路径也返回数组', Array.isArray(errOut),
    `实际类型 ${typeof errOut}`)
  ok('canvas_put 失败路径带错误文案', String(errOut?.[0]?.text || '').includes('写入失败'),
    JSON.stringify(errOut?.[0]?.text))

  // 空 nodes + 有 warnings：不进失败分支，走正常渲染
  const warnOut = put.output.render({}, { ok: true, nodes: [], byKey: {}, warnings: ['w1'], error: '' })
  ok('canvas_put 空 nodes + warnings 返回数组', Array.isArray(warnOut))
  ok('canvas_put warnings 渲染出来', String(warnOut?.[0]?.text || '').includes('w1'),
    JSON.stringify(warnOut?.[0]?.text))
}

// ---------------------------------------------------------------------------
// [D] 事故复现：check_shot_plan 失败路径 issues 缺失不许抛错
// ---------------------------------------------------------------------------

console.log('# [D] 第二起事故回归：check_shot_plan 失败路径字段缺失')

{
  const plan = T.check_shot_plan
  ok('check_shot_plan 已注册', !!plan)

  // 失败路径历史上是 `value.issues.map(...)` —— issues 缺失即抛
  const bad = plan.output.render({}, { ok: true, valid: false, error: '', stats: {}, issues: undefined })
  ok('check_shot_plan issues 缺失返回数组', Array.isArray(bad),
    `实际类型 ${typeof bad}`)

  // 正常失败路径
  const normal = plan.output.render({}, {
    ok: true, valid: false, error: '', promptContract: 'free', timing: null,
    stats: { shots: 1, onGrid: 0, errors: 1, warnings: 0 },
    issues: [{ severity: 'error', shotId: 'S01', code: 'duration-off-grid', message: '不在网格上', hint: '改时长' }],
  })
  ok('check_shot_plan 正常失败路径返回数组', Array.isArray(normal))
  ok('check_shot_plan 失败详情渲染出来', String(normal?.[0]?.text || '').includes('duration-off-grid'),
    JSON.stringify(normal?.[0]?.text))
}

// ---------------------------------------------------------------------------
// [E] 其余画布工具（同一批修过的）逐个回归
// ---------------------------------------------------------------------------

console.log('# [E] 同一批修复的其余工具')

const batch = [
  ['canvas_pull', [{ ok: true, nodes: [], error: '' }, { ok: false, nodes: [], error: 'e' }]],
  ['canvas_get', [{ ok: true, counts: {}, edges: 0, nodes: [], node: {}, truncated: 0, error: '' }, { ok: false, error: 'e' }]],
  ['canvas_get_prompt', [{ prompt: '提示词正文', title: 't', error: '' }, { prompt: '', title: '', error: 'e' }]],
  ['canvas_record_check', [{ ok: true, nodeId: 'n', status: 'pass', frames: [], checks: {}, hint: 'h', error: '' }, { ok: false, error: 'e' }]],
  ['video_refine', [
    { ok: true, nodeId: 'n', media: 'm', refine: { strategy: 'preserve', sizing: 's', deliveryWidth: 1920, deliveryHeight: 1088, exact: true, cropW: 0 }, warnings: [], error: '' },
    { ok: true, nodeId: 'n', media: 'm', refine: {}, warnings: [], error: '' },
    { ok: false, error: 'e' },
  ]],
  ['comfy_list_workflows', [{ capabilities: [], diagnostics: '' }, { capabilities: [{ capability: 'image.text2image', tiered: true, tiers: ['fast'], tierInfo: [] }] }]],
]

for (const [name, shapes] of batch) {
  const t = T[name]
  ok(`${name} 已注册`, !!t)
  if (!t) continue
  shapes.forEach((v, i) => {
    const r = checkRender(t, `shape${i}`, v)
    ok(`${name} · shape${i}`, r.ok, r.problem)
  })
}

// ---------------------------------------------------------------------------
// [F] 防逃逸：render 的返回值若是字符串，必须能在测试里被认出来
// ---------------------------------------------------------------------------

console.log('# [F] 自检：检查器本身能识别违约')

{
  // 一个故意违约的假工具，验证 checkRender 真的能判红（防止检查器本身失效）
  const offender = { name: 'fake', output: { render: () => '裸字符串' } }
  const r = checkRender(offender, 'offender', { ok: true })
  ok('检查器能识别裸字符串', !r.ok, '检查器把裸字符串判成了通过')
  ok('检查器报出了 content.some 线索', /content\.some/.test(r.problem), r.problem)

  const thrower = { name: 'fake2', output: { render: () => { throw new Error('x') } } }
  ok('检查器能识别抛错', !checkRender(thrower, 'thrower', {}).ok)

  const emptyArr = { name: 'fake3', output: { render: () => [] } }
  ok('检查器能识别空数组', !checkRender(emptyArr, 'empty', {}).ok)

  const badBlock = { name: 'fake4', output: { render: () => [{ text: 'no type' }] } }
  ok('检查器能识别块缺 type', !checkRender(badBlock, 'badblock', {}).ok)
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------

console.log('')
if (failed) {
  console.log(`# 失败 ${failed} / 共 ${passed + failed}`)
  console.log('# 常见修法：render 返回 text(...)（= [{type:"text",text:String(v)}]），')
  console.log('#           深读字段前用 (value.foo || {}) 兜底。')
  for (const f of failures) console.log(`  - ${f.name}`)
  process.exit(1)
}
console.log(`# 全部通过：${passed} 项（${tools.length} 个工具的 render 契约）`)
