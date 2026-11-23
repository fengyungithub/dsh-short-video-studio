/**
 * scripts/smoke-aux-frames.mjs —— 自检抽帧「不上画布」的行为回归
 *
 * 背景：每镜自检要抽 1–3 帧，全片下来能把画布节点数抬高一倍（实测 image 占全部节点 50%）。
 * 它们不是交付内容，只是自检门的证据；而自检门又要靠它记住 sourceVideo 做跨镜空间对账，
 * 所以**不能删节点，只能不当它是画布内容**：留在 project.json，但从列表/计数/送达里排除。
 *
 * 本测试锁住四件事：
 *   1. 标记与识别（isAuxNode）
 *   2. canvas_list_nodes 默认隐藏、includeAux 可取回
 *   3. 未送达收集不推自检帧（它们不是交付物）
 *   4. anchor 帧不进辅助集合（续接/转场要用它当 first_frame_node）
 */

import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { apply, _internals } = await import('../lib/index.js')
const { isAuxNode, collectUndelivered, AUX_KIND_SELF_CHECK } = _internals

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; return true }
  fail++
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`)
  return false
}

console.log('[1] 标记与识别')
{
  ok('无 params 不算辅助', isAuxNode({ id: 'a' }) === false)
  ok('auxiliary:true 算辅助', isAuxNode({ id: 'a', params: { auxiliary: true } }) === true)
  ok('auxiliary:"0" 不算（严格真值）', isAuxNode({ id: 'a', params: { auxiliary: '0' } }) === false)
  ok('普通帧节点不算辅助', isAuxNode({ id: 'a', params: { sourceVideo: 'v1' } }) === false)
  ok('常量名稳定', AUX_KIND_SELF_CHECK === 'self-check-frame')
}

console.log('[2] 未送达收集：不推自检帧')
{
  const project = {
    nodes: [
      { id: 'clip', kind: 'video', media: 'canvas/s/clip.mp4', status: 'ready', order: 0 },
      { id: 'f1', kind: 'image', media: 'canvas/s/check1.png', status: 'ready', order: 1, params: { auxiliary: true, auxKind: AUX_KIND_SELF_CHECK } },
      { id: 'anchor', kind: 'image', media: 'canvas/s/anchor.png', status: 'ready', order: 2, params: { sourceVideo: 'clip' } },
    ],
  }
  const pending = collectUndelivered(project).map((p) => p.node.id)
  ok('片段被收集', pending.includes('clip'))
  ok('anchor 帧被收集（它是正常产物）', pending.includes('anchor'))
  ok('自检帧不被收集', !pending.includes('f1'), pending.join(','))
}

console.log('[3] canvas_list_nodes：默认隐藏，includeAux 取回')
{
  const tmpRoot = mkdtempSync(join(tmpdir(), 'svs-aux-'))
  const SID = 'smoke-aux'
  mkdirSync(join(tmpRoot, 'canvas', SID), { recursive: true })
  writeFileSync(join(tmpRoot, 'canvas', SID, 'project.json'), JSON.stringify({
    schemaVersion: 1,
    sessionId: SID,
    settings: { aspectRatio: '9:16' },
    nodes: [
      { id: 'n-brief', kind: 'text', title: '简报', content: 'x', group: 'story planning', status: 'ready', order: 0 },
      { id: 'n-clip', kind: 'video', title: 'S01 片段', media: 'canvas/s/x.mp4', group: 'shot clips', status: 'ready', order: 1 },
      { id: 'n-f1', kind: 'image', title: 'S01 首帧', media: 'canvas/s/f1.png', group: 'shot clips', status: 'ready', order: 2, params: { auxiliary: true, auxKind: AUX_KIND_SELF_CHECK, sourceVideo: 'n-clip', frameIndex: 0 } },
      { id: 'n-f2', kind: 'image', title: 'S01 末帧', media: 'canvas/s/f2.png', group: 'shot clips', status: 'ready', order: 3, params: { auxiliary: true, auxKind: AUX_KIND_SELF_CHECK, sourceVideo: 'n-clip', frameIndex: -1 } },
    ],
  }, null, 2))

  const registered = []
  const workspace = { id: 'ws', path: tmpRoot, sessionIds: [SID] }
  process.env.DSH_SVS_SKILL_INSTALL = 'off'
  apply({
    webServer: { register: () => () => {} },
    tools: { register: (t) => { registered.push(t); return () => {} } },
    systemPrompt: { section: () => () => {} },
    workspaceRegistry: { get: () => workspace, list: () => [workspace] },
    on: () => () => {},
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  })
  const byName = Object.fromEntries(registered.map((t) => [t.name, t]))
  const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: tmpRoot } } } }
  const call = (name, args) => byName[name].execute({ sessionId: SID, workspaceId: 'ws', ...args }, exec)

  const t = byName['canvas_list_nodes']
  ok('工具已注册', Boolean(t))
  ok('schema 暴露 includeAux', Boolean(t?.parameters?.properties?.includeAux))

  const def = await call('canvas_list_nodes', {})
  const ids = def.nodes.map((n) => n.id)
  ok('默认不列自检帧', !ids.includes('n-f1') && !ids.includes('n-f2'), ids.join(','))
  ok('普通节点照常列出', ids.includes('n-brief') && ids.includes('n-clip'))
  ok('报告隐藏了多少个', def.hiddenAux === 2, String(def.hiddenAux))

  const withAux = await call('canvas_list_nodes', { includeAux: true })
  const allIds = withAux.nodes.map((n) => n.id)
  ok('includeAux 能取回', allIds.includes('n-f1') && allIds.includes('n-f2'), allIds.join(','))
  ok('取回时 hiddenAux=0', withAux.hiddenAux === 0, String(withAux.hiddenAux))

  console.log('[4] 自检门证据不受影响')
  // checkFrames 记的是帧 id，门直接从 project.json 读——辅助标记不该影响它
  const project = (await import('node:fs')).readFileSync
    ? JSON.parse((await import('node:fs')).readFileSync(join(tmpRoot, 'canvas', SID, 'project.json'), 'utf8'))
    : null
  ok('自检帧仍在 project.json 里（门能溯源）', project.nodes.some((n) => n.id === 'n-f1'))
  ok('保留了 sourceVideo（空间对账要用）', project.nodes.find((n) => n.id === 'n-f1')?.params?.sourceVideo === 'n-clip')
  ok('保留了 frameIndex', project.nodes.find((n) => n.id === 'n-f2')?.params?.frameIndex === -1)

  console.log('[5] extract_frame 的参数契约')
  const ef = byName['extract_frame']
  ok('暴露 purpose', JSON.stringify(ef?.parameters?.properties?.purpose?.enum) === '["check","anchor"]')
  ok('purpose 不是必填（缺省 check）', !(ef?.parameters?.required || []).includes('purpose'))
  ok('输出声明 onCanvas', Boolean(ef?.output?.schema?.properties?.onCanvas))
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
