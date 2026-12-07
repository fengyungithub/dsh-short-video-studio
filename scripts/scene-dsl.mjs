/**
 * scripts/scene-dsl.mjs — 场景语义 DSL：编译 / 校验 / 落地 / 自测
 *
 * 用法：
 *   node scripts/scene-dsl.mjs --dsl scene.json                # 只编译，打印摘要（不落地）
 *   node scripts/scene-dsl.mjs --dsl scene.json --json          # 打印完整 node batch changes
 *   node scripts/scene-dsl.mjs --dsl scene.json --apply --project <topview 工程>
 *   node scripts/scene-dsl.mjs --selftest
 *
 * 设计要点（见 lib/scene-dsl.js）：
 *   - agent 只写关系（against / on / near / hang），编译器解坐标；
 *   - 开口扫掠、贴墙、叠放、沿边排布都在编译期完成；
 *   - 字段级报错，agent 能自己修；
 *   - 超过 node batch 单批上限（64）时自动分批，每批读最新 sceneSequence。
 */

import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { requireTopviewCli } from '../lib/topview.js'
import { compileSceneDsl, DSL_EXAMPLE, DSL_VERSION } from '../lib/scene-dsl.js'

function parseArgv(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) out[key] = true
    else { out[key] = next; i++ }
  }
  return out
}

// ---------------------------------------------------------------------------
// 自测
// ---------------------------------------------------------------------------
function runSelftest() {
  let passed = 0, failed = 0
  const ok = (cond, name, detail = '') => {
    if (cond) { passed++; console.log('  ok - ' + name) }
    else { failed++; console.error(`  ✗ ${name}${detail ? ': ' + detail : ''}`) }
  }
  const base = () => ({ units: 'm', room: { w: 6.4, d: 6.0, h: 3.0, wallThickness: 0.14 } })
  const prim = (res) => res.changes.filter((c) => c.action === 'add_primitive')
  const cams = (res) => res.changes.filter((c) => c.action === 'add_camera')
  const byId = (res, id) => prim(res).find((c) => c.nodeId === id)

  console.log('# 基本')
  {
    const res = compileSceneDsl(base())
    ok(res.ok, '空房间可编译', JSON.stringify(res.errors))
    ok(prim(res).length === 6, `空房间 = 地板 + 天花板 + 4 墙（实际 ${prim(res).length}）`)
    ok(res.stats.primitives <= 64, '原语数在配额内')
    ok(/^[0-9a-f]{16}$/.test(res.fingerprint), '指纹是 16 位 hex')
  }
  {
    const a = compileSceneDsl(base()), b = compileSceneDsl(base())
    ok(a.fingerprint === b.fingerprint, '同内容 → 同指纹')
    const c = { ...base(), room: { ...base().room, w: 6.5 } }
    ok(compileSceneDsl(c).fingerprint !== a.fingerprint, '改尺寸 → 指纹变')
  }

  console.log('# 开口')
  {
    const res = compileSceneDsl({ ...base(), walls: { N: { openings: [{ kind: 'window', w: 2.4, h: 1.2, sill: 1.0, bars: '4x4' }] } } })
    ok(res.ok, '带窗墙可编译', JSON.stringify(res.errors))
    const ids = prim(res).map((c) => c.nodeId)
    ok(ids.includes('wall-N-open-0-below'), '窗下有墙段')
    ok(ids.includes('wall-N-open-0-above'), '窗上有过梁')
    ok(ids.filter((x) => x.startsWith('win-N-0-v')).length === 3, '4 列 → 3 根竖棂')
    ok(ids.filter((x) => x.startsWith('win-N-0-h')).length === 3, '4 行 → 3 根横棂')
    const below = byId(res, 'wall-N-open-0-below').primitive.parameters
    ok(Math.abs(below.height - 1.0) < 1e-6, '窗下墙高 = sill')
  }
  {
    const res = compileSceneDsl({ ...base(), walls: { W: { openings: [{ kind: 'door', w: 1.0, h: 2.1 }] } } })
    ok(res.ok, '门洞可编译')
    ok(!prim(res).some((c) => c.nodeId === 'wall-W-open-0-below'), '门（sill=0）没有窗下墙')
    ok(prim(res).some((c) => c.nodeId === 'wall-W-open-0-above'), '门有过梁')
  }
  {
    const res = compileSceneDsl({ ...base(), walls: { W: { openings: [{ kind: 'door', w: 1.0, h: 2.1, panel: 'half-open' }] } } })
    ok(res.ok, '门扇 half-open 可编译')
    const door = byId(res, 'door-W-0')
    ok(Boolean(door) && Math.abs(door.rotation.y) > 0.1, '半开门扇带旋转')
  }
  {
    const res = compileSceneDsl({ ...base(), walls: { N: { openings: [{ kind: 'window', w: 7, h: 1 }] } } })
    ok(!res.ok && res.errors.some((e) => e.path.endsWith('.w')), '开口超墙长 → 报错')
    const bad = compileSceneDsl({ ...base(), walls: { N: { openings: [{ kind: 'window', w: 1, h: 2.5, sill: 1 }] } } })
    ok(!bad.ok && bad.errors.some((e) => e.path.includes('openings[0]')), 'sill+h 超房高 → 报错')
    const bad2 = compileSceneDsl({ ...base(), walls: { X: {} } })
    ok(!bad2.ok, '未知墙名 → 报错')
  }

  console.log('# 摆放')
  {
    const res = compileSceneDsl({
      ...base(),
      props: [
        { id: 'stove', kind: 'stove', against: 'E', size: [1.35, 1.05], h: 0.85 },
        { id: 'wok', kind: 'wok', on: 'stove', r: 0.4 },
      ],
    })
    ok(res.ok, '靠墙 + 叠放可编译', JSON.stringify(res.errors))
    const st = byId(res, 'stove')
    const p = st.primitive.parameters
    ok(Math.abs(st.position.x + p.width / 2 - 6.4 / 2) < 1e-4, 'against E：外缘贴内墙')
    const wok = byId(res, 'wok')
    const stoveTop = st.position.y + p.height / 2
    ok(Math.abs(wok.position.y - 0.07 / 2 - stoveTop) < 1e-4, 'on：底座 = 被叠件顶面')
  }
  {
    const res = compileSceneDsl({
      ...base(),
      props: [
        { id: 'table', kind: 'table', at: 'center', size: [1.8, 0.9], h: 0.78 },
        { id: 'stools', kind: 'stool', near: 'table', side: 'W', n: 2 },
      ],
    })
    ok(res.ok, 'near 可编译', JSON.stringify(res.errors))
    const stoolPrims = prim(res).filter((c) => String(c.nodeId).startsWith('stools'))
    ok(stoolPrims.length === 2, `n=2 → 2 个凳子节点（实际 ${stoolPrims.length}）`)
    ok(new Set(stoolPrims.map((c) => c.nodeId)).size === 2, 'n>1 时每个实例 id 唯一')
    if (stoolPrims.length === 2) ok(stoolPrims[0].position.z !== stoolPrims[1].position.z, '两个凳子沿墙分布')
  }
  {
    const res = compileSceneDsl({
      ...base(),
      props: [{ id: 'kettle', kind: 'kettle', hang: { wall: 'E', at: 0.5, y: 1.9 }, r: 0.16 }],
    })
    ok(res.ok, 'hang 可编译', JSON.stringify(res.errors))
    const k = byId(res, 'kettle')
    ok(Math.abs(k.position.y - (1.9 - 0.27 / 2)) < 1e-4 + 0.14, 'hang：壶身中心按 y 落位')
    ok(prim(res).some((c) => c.nodeId === 'kettle-hook'), 'hang 自动加挂钩')
  }

  {
    const res = compileSceneDsl({
      ...base(),
      props: [
        { id: 'stove', kind: 'stove', against: 'E', size: [1.35, 1.05], h: 0.85, shift: [-0.3, 0] },
        { id: 'beam', kind: 'beam', along: 'X', at: 0, y: 2.8, size: [6.4, 0.15], h: 0.15 },
      ],
    })
    ok(res.ok, 'shift / y 可编译', JSON.stringify(res.errors))
    const st = byId(res, 'stove')
    ok(Math.abs(st.position.x + 1.35 / 2 - (6.4 / 2 - 0.3)) < 1e-4, 'shift 在解出的位置上叠加')
    const bm = byId(res, 'beam')
    ok(Math.abs(bm.position.y - (2.8 + 0.075)) < 1e-4, 'y 指定底座高度')
  }

  console.log('# 报错与限制')
  {
    const r1 = compileSceneDsl({ ...base(), props: [{ id: 'x', kind: 'dragon' }] })
    ok(!r1.ok && r1.errors[0].path.includes('props[0].kind'), '未知 kind → 字段级报错')
    const r2 = compileSceneDsl({ ...base(), props: [{ id: 'a', kind: 'box', on: 'b' }, { id: 'b', kind: 'box', on: 'a' }] })
    ok(!r2.ok && r2.errors.some((e) => /循环依赖/.test(e.message)), '循环依赖 → 报错')
    const r3 = compileSceneDsl({ ...base(), props: [{ id: 'a', kind: 'box', on: 'nope' }] })
    ok(!r3.ok && r3.errors.some((e) => /不存在的 prop/.test(e.message)), '引用不存在的 prop → 报错')
    const r4 = compileSceneDsl({ ...base(), props: [{ id: 'a', kind: 'box' }, { id: 'a', kind: 'box' }] })
    ok(!r4.ok && r4.errors.some((e) => /id 重复/.test(e.message)), '重复 id → 报错')
    const r5 = compileSceneDsl({ ...base(), cameras: [{ id: 'A', from: [0, 1.5, 0], lookAt: [0, 1.5, 0] }] })
    ok(!r5.ok && r5.errors.some((e) => /重合/.test(e.message)), '相机与目标重合 → 报错')
    const r6 = compileSceneDsl({ ...base(), cameras: [{ id: 'A', from: [0, 1.5, 2], look: 'N', fov: 200 }] })
    ok(!r6.ok && r6.errors.some((e) => /fov/.test(e.message)), 'fov 越界 → 报错')
  }

  console.log('# 相机')
  {
    const res = compileSceneDsl({
      ...base(),
      cameras: [
        { id: 'A', from: [0, 1.55, 2.7], look: 'N', fov: 42 },
        { id: 'B', from: [-2.1, 1.7, 0.8], lookAt: [2.3, 0.95, -1.9], fov: 38 },
      ],
      overview: { height: 5.9, fov: 60 },
    })
    ok(res.ok, '相机可编译', JSON.stringify(res.errors))
    ok(cams(res).length === 3, '2 镜头机位 + 1 鸟瞰')
    const a = cams(res).find((c) => c.nodeId === 'cam-A')
    ok(a.view.target.z === -3 && a.view.target.x === 0, 'look:N 指向北墙中心')
    ok(a.fov === 42, 'fov 原样写入（垂直口径）')
    const ov = cams(res).find((c) => c.nodeId === 'cam-overview')
    ok(ov.view.position.y === 5.9, '鸟瞰高度')
  }

  console.log('# 全景示例可编译')
  {
    const res = compileSceneDsl(JSON.parse(DSL_EXAMPLE))
    ok(res.ok, 'DSL_EXAMPLE 可编译', JSON.stringify(res.errors))
    ok(res.stats.primitives > 10 && res.stats.primitives <= 64, `示例原语数 ${res.stats.primitives}`)
    ok(res.stats.cameras === 3, `示例相机数 ${res.stats.cameras}`)
  }

  console.log(`\n${passed} checks passed, ${failed} failed`)
  if (failed) process.exit(1)
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--selftest')) return runSelftest()
  const args = parseArgv(argv)

  if (!args.dsl) {
    console.error('用法：node scripts/scene-dsl.mjs --dsl <scene.json> [--json] [--apply --project <topview 工程>]')
    console.error('\nDSL 模板：\n' + DSL_EXAMPLE)
    process.exit(2)
  }
  if (!existsSync(args.dsl)) { console.error(`找不到 DSL 文件：${args.dsl}`); process.exit(2) }

  let dsl
  try { dsl = JSON.parse(readFileSync(args.dsl, 'utf8')) } catch (e) { console.error(`DSL JSON 解析失败：${e.message}`); process.exit(2) }

  const t0 = Date.now()
  const res = compileSceneDsl(dsl)
  const compileMs = Date.now() - t0

  if (!res.ok) {
    console.error(`编译失败：${res.errors.length} 个错误`)
    for (const e of res.errors) console.error(`  - ${e.path || '(root)'}: ${e.message}`)
    process.exit(2)
  }

  if (args.json) {
    process.stdout.write(JSON.stringify({ version: DSL_VERSION, fingerprint: res.fingerprint, stats: res.stats, warnings: res.warnings, changes: res.changes }, null, 2) + '\n')
  } else {
    console.log(`DSL ${DSL_VERSION} · fingerprint ${res.fingerprint}`)
    console.log(`  ${res.stats.props} props · ${res.stats.primitives} primitives · ${res.stats.cameras} cameras · 墙段 ${res.stats.wallSegments}`)
    console.log(`  编译耗时 ${compileMs}ms · DSL ${res.stats.dslBytes} 字节`)
    for (const w of res.warnings) console.log('  warning:', w)
    const camIds = res.changes.filter((c) => c.action === 'add_camera').map((c) => c.nodeId)
    if (camIds.length) console.log('  相机：' + camIds.join(', '))
    console.log('\n（加 --json 看完整 changes；加 --apply --project <dir> 真建场景）')
  }

  if (!args.apply) return
  if (!args.project) { console.error('--apply 需要同时给 --project <topview 工程目录>'); process.exit(2) }

  let cli
  try { cli = requireTopviewCli().path } catch (e) { console.error(e.message); process.exit(2) }

  const run = (cmdArgs, label) => {
    const r = spawnSync(cli, cmdArgs, { encoding: 'utf8' })
    if (r.error) { console.error(`${label} 失败：${r.error.message}`); process.exit(1) }
    const out = (r.stdout || '').trim()
    let j
    try { j = JSON.parse(out) } catch {
      console.error(`${label} 输出不是 JSON：${out.slice(0, 300)}${(r.stderr || '').slice(0, 300)}`)
      process.exit(1)
    }
    if (!j.ok) { console.error(`${label} 失败：${j.code} ${j.error || ''}`); process.exit(1) }
    return j
  }
  const seq = () => {
    const j = run(['document', 'get', args.project, '--summary'], 'document get')
    return j.summary.sceneSequence
  }

  const CHUNK = 64
  let applied = 0
  for (let i = 0; i < res.changes.length; i += CHUNK) {
    const chunk = res.changes.slice(i, i + CHUNK)
    const payload = { expectedSceneSequence: seq(), changes: chunk }
    const tmp = `/tmp/scene-dsl-${Date.now()}-${i}.json`
    writeFileSync(tmp, JSON.stringify(payload))
    const out = run(['node', 'batch', args.project, tmp], `node batch [${i}..${i + chunk.length})`)
    applied += chunk.length
    console.log(`  applied ${chunk.length} changes（sceneSequence=${out.sceneSequence}）`)
  }
  console.log(`node batch ok：${applied} 条 · 总耗时 ${Date.now() - t0}ms（含 CLI 往返）`)
}

if (import.meta.url === `file://${process.argv[1]}`) main()
