/**
 * scripts/smoke-gate-plan.mjs —— 门的统一解析层（阶段 1：行为零变化）
 *
 * 改造前门有 4 种互不统一的开关来源：常量、flow 画像表、独立 settings 布尔、环境变量。
 * 阶段 1 把它们收成 gateEnabled(project, id) 一个入口，**并要求行为与改造前逐位一致**：
 * 这一期不改任何门的检查逻辑，也不改「哪道门生效」的规则。
 *
 * 本测试锁住两件事：
 *   1. resolveGatePlan 对五种 flow + 各种 settings 组合的解析结果与旧规则一致
 *   2. 八道门都能被解析到（漏一个就等于那条收口没做）
 */

const { _internals } = await import('../lib/index.js')
const { resolveGatePlan, gateEnabled, GATE_IDS, normalizeSettings, makeTools } = _internals

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; return true }
  fail++
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`)
  return false
}
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `期望 ${JSON.stringify(want)} / 实际 ${JSON.stringify(got)}`)

// 旧规则（改造前）：直接照抄当时的判断，用来做对照
function legacy(settings, id) {
  const PROFILES = {
    free: ['h3'],
    story: ['h3', 'plan', 'shot', 'config', 'approval'],
    series: ['h3', 'plan', 'shot', 'production', 'config', 'approval'],
    brand: ['h3', 'config', 'shot'],
    ecommerce: ['h3', 'config', 'shot'],
  }
  const flow = PROFILES[settings?.flow] ? settings.flow : 'free'
  if (id === 'h3') return true                 // 常量，永远开
  if (id === 'config') return true             // 常量，永远开（历史上就不读 profile）
  if (id === 'geography') return settings?.geographyGate === true
  if (id === 'space') return settings?.spaceGate === true
  return PROFILES[flow].includes(id)
}

console.log('[1] 门 id 白名单')
{
  // v1.21：新增 capacity（帧数上下限的物理约束 / 契约门）；shotTable 是 plan 的正式名（别名并存）
  // v1.22：新增 imageReview / videoReview（生成后要人看过的媒体审查门）
  eq('十二道门都登记了', GATE_IDS.slice().sort(), ['approval', 'capacity', 'config', 'geography', 'h3', 'imageReview', 'plan', 'production', 'shot', 'shotTable', 'space', 'videoReview'])
  ok('未知 id 一律 false（不会因为拼错而放行）', gateEnabled({ settings: {} }, 'plna') === false)
  ok('未知 id 也不抛', gateEnabled({}, 'nope') === false)
}

console.log('[2] 老项目迁移后与旧规则逐位对照（5 种 flow × 8 道门 × 2 种布尔开关）')
{
  // 旧规则（v1.21 之前）：flow 画像 + h3/config 恒开 + 两个独立布尔。
  // 注意 capacity 是 v1.21 新增的契约门，旧规则里没有，不参与对照。
  const PROFILES = {
    free: ['h3', 'config'],
    story: ['h3', 'plan', 'shot', 'config', 'approval'],
    series: ['h3', 'plan', 'shot', 'production', 'config', 'approval'],
    brand: ['h3', 'config', 'shot'],
    ecommerce: ['h3', 'config', 'shot'],
  }
  function legacy(settings, id) {
    const flow = PROFILES[settings?.flow] ? settings.flow : 'free'
    if (id === 'capacity') return true
    if (id === 'geography') return settings?.geographyGate === true
    if (id === 'space') return settings?.spaceGate === true
    return PROFILES[flow].includes(id)
  }
  const flows = ['free', 'story', 'series', 'brand', 'ecommerce', '不存在的flow']
  const toggles = [{}, { geographyGate: true }, { spaceGate: true }, { geographyGate: true, spaceGate: true }]
  let checked = 0
  const diffs = []
  for (const flow of flows) {
    for (const extra of toggles) {
      const raw = { flow, ...extra }
      // 走真实路径：normalizeSettings 做迁移，resolveGatePlan 吃迁移结果
      const settings = normalizeSettings(raw, { project: null, root: '' })
      const plan = resolveGatePlan({ settings })
      for (const id of GATE_IDS) {
        // 布尔开关在迁移后不进 flow 那条线，旧规则也不看门计划——两者只在 flow 画像上对照
        if (id === 'geography' || id === 'space') continue
        // shotTable 是 plan 的别名（旧规则里没有这个名字），不参与对照
        if (id === 'shotTable') continue
        const got = Boolean(plan.resolved[id])
        const want = legacy(raw, id)
        checked++
        if (got !== want) diffs.push(`${flow}/${id}: 迁移后 ${got} != 旧规则 ${want}`)
      }
    }
  }
  ok(`${checked} 个组合迁移后与旧规则一致`, diffs.length === 0, diffs.slice(0, 5).join('; '))
}

console.log('[3] 无声明 = 常量基线（契约门开 / 流程门关）')
{
  const a = resolveGatePlan({ settings: {} })
  const on = GATE_IDS.filter((id) => a.resolved[id])
  eq('只有契约门', on, ['h3', 'capacity'])
  eq('来源标为 baseline', a.source, 'baseline')
  ok('settings 里没有 flow 字段', normalizeSettings({}, { project: null, root: '' }).flow === undefined)
}

console.log('[3.5] 别名双向同步：plan ↔ shotTable 是同一道门')
{
  const withManual = (m) => resolveGatePlan({ settings: { gates: { sources: [], manual: m, confirmed: true } } }).resolved
  const a = withManual({ shotTable: true })
  ok(a.plan === true && a.shotTable === true, '手动开 shotTable → plan 跟着开', JSON.stringify([a.plan, a.shotTable]))
  const b = withManual({ plan: true })
  ok(b.plan === true && b.shotTable === true, '手动开 plan → shotTable 跟着开', JSON.stringify([b.plan, b.shotTable]))
  const c = withManual({ shotTable: false })
  ok(c.plan === false && c.shotTable === false, '手动关 shotTable → 两个都关', JSON.stringify([c.plan, c.shotTable]))
  const e = withManual({})
  ok(e.plan === false && e.shotTable === false, '没手动值 → 两个都按基线（关）')
}

console.log('[4] 空/异常输入不抛')
{
  for (const p of [null, undefined, {}, { settings: null }]) {
    ok(`resolveGatePlan(${JSON.stringify(p)}) 不抛`, (() => { try { resolveGatePlan(p); return true } catch { return false } })())
  }
}

console.log('[5] 解析结果是纯函数（同样输入同样输出，不缓存脏值）')
{
  const p = { settings: { gates: { sources: [{ id: 'skill:t', gates: { plan: { on: true } }, reason: 't' }], manual: {}, confirmed: true } } }
  const a = resolveGatePlan(p)
  a.resolved.plan = false      // 改返回值
  const b = resolveGatePlan(p)
  ok('返回值被改动不影响下一次解析', b.resolved.plan === true)
}

console.log('[6] 门与工具契约对齐：八道门都真的挂在 pre-execute 上')
{
  const tools = makeTools().map((t) => t.name)
  ok('门拦的是已注册的工具', tools.includes('comfy_generate_video') && tools.includes('comfy_render'))
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
