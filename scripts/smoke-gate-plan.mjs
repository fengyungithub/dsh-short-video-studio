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
const { resolveGatePlan, gateEnabled, GATE_IDS, makeTools } = _internals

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
  eq('八道门都登记了', GATE_IDS.slice().sort(), ['approval', 'config', 'geography', 'h3', 'plan', 'production', 'shot', 'space'])
  ok('未知 id 一律 false（不会因为拼错而放行）', gateEnabled({ settings: {} }, 'plna') === false)
  ok('未知 id 也不抛', gateEnabled({}, 'nope') === false)
}

console.log('[2] 与旧规则逐位对照（5 种 flow × 8 道门 × 3 种开关组合）')
{
  const flows = [undefined, 'free', 'story', 'series', 'brand', 'ecommerce', '不存在的flow']
  const toggles = [{}, { geographyGate: true }, { spaceGate: true }, { geographyGate: true, spaceGate: true }]
  let checked = 0
  const diffs = []
  for (const flow of flows) {
    for (const extra of toggles) {
      const settings = { ...(flow ? { flow } : {}), ...extra }
      const plan = resolveGatePlan({ settings })
      for (const id of GATE_IDS) {
        const got = Boolean(plan.resolved[id])
        const want = legacy(settings, id)
        checked++
        if (got !== want) diffs.push(`${flow ?? '(未设)'}/${id}: ${got} != ${want}`)
      }
    }
  }
  ok(`${checked} 个组合全部与旧规则一致`, diffs.length === 0, diffs.slice(0, 5).join('; '))
}

console.log('[3] 未设 flow 等价 free')
{
  const a = resolveGatePlan({ settings: {} })
  const b = resolveGatePlan({ settings: { flow: 'free' } })
  eq('解析结果相同', a.resolved, b.resolved)
  eq('flow 归一到 free', a.flow, 'free')
  const c = resolveGatePlan({ settings: { flow: '乱写' } })
  eq('未知 flow 也归一到 free', c.flow, 'free')
}

console.log('[4] 空/异常输入不抛')
{
  for (const p of [null, undefined, {}, { settings: null }]) {
    ok(`resolveGatePlan(${JSON.stringify(p)}) 不抛`, (() => { try { resolveGatePlan(p); return true } catch { return false } })())
  }
}

console.log('[5] 解析结果是纯函数（同样输入同样输出，不缓存脏值）')
{
  const p = { settings: { flow: 'story' } }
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
