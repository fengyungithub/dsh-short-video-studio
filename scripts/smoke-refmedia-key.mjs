/**
 * 冒烟：refMedia 的 `key:` 解析（P1.5 收尾）
 *
 * plan 阶段还不知道节点 id，所以设定图这类产物先写 `key:<planKey>`；
 * canvas_apply 在节点都建好后解析成真实 id，并补 owner/mediaRecords。
 *
 * 用法：node scripts/smoke-refmedia-key.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

const ws = mkdtempSync(join(tmpdir(), 'smoke-key-'))
const SID = 'k1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
writeFileSync(join(ws, 'd.json'), JSON.stringify({ characters: [{ id: 'C01', name: '沈知微' }] }, null, 2))
writeFileSync(join(ws, 'art.png'), Buffer.from('89504e470d0a1a0aAAAA', 'hex'))

const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: [SID] }), list: () => [{ id: 'w', path: ws, sessionIds: [SID] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const exec = { agent: { id: SID, session: { id: SID, meta: { cwd: ws } } } }
const call = (n, a) => T[n].execute({ sessionId: SID, workspaceId: 'w', ...a }, exec)

const basePlan = (cardValue) => ({
  schemaVersion: 1,
  skill: 'test',
  dataset: { name: 'cast', path: 'd.json' },
  groupOrder: ['g'],
  nodes: [
    {
      key: 'card', kind: 'entity', title: '角色设定', group: 'g',
      fields: [{ key: 'sheet', label: '设定图', type: 'refMedia', editable: false }],
      values: { sheet: cardValue },
    },
    { key: 'art', kind: 'image', title: '设定图产物', group: 'g', path: 'art.png' },
  ],
})

const prev = process.cwd()
process.chdir(ws)
try {
  console.log('# 1 key: 解析成真实节点 id')
  {
    const r = await call('canvas_apply', { plan: basePlan('key:art') })
    ok(r.ok !== false, 'apply 成功', JSON.stringify(r).slice(0, 200))
    const p = JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8'))
    const card = p.nodes.find((n) => n.params?.key === 'card')
    const art = p.nodes.find((n) => n.params?.key === 'art')
    ok(Boolean(art), '产物节点已创建')
    eq(card.params.values.sheet, art.id, '卡片字段 = 产物节点 id')
    eq(card.params.mediaRecords?.sheet, art.id, 'mediaRecords 指向产物')
    eq(art.params?.owner?.nodeId, card.id, '产物记 owner')
    eq(art.params?.owner?.field, 'sheet', 'owner.field 正确')
  }

  console.log('# 1b 分批重投：只投卡片时，已解析的 id 不能被 key: 打回')
  {
    const p0 = JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8'))
    const cardId = p0.nodes.find((n) => n.params?.key === 'card').id
    const artId = p0.nodes.find((n) => n.params?.key === 'art').id
    const only = basePlan('key:art')
    only.nodes = only.nodes.filter((n) => n.key === 'card')
    const r = await call('canvas_apply', { plan: only })
    ok(r.ok !== false, '只投卡片成功', JSON.stringify(r).slice(0, 160))
    const p1 = JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8'))
    eq(p1.nodes.find((n) => n.id === cardId).params.values.sheet, artId, '已解析的 id 保留（不被打回 key:art）')
  }

  console.log('# 2 解析不到 → warning，值保留（新卡，没有旧值可保留）')
  {
    const plan = basePlan('key:nope')
    plan.nodes = [{
      key: 'card2', kind: 'entity', title: '新卡', group: 'g',
      fields: [{ key: 'sheet', label: '设定图', type: 'refMedia', editable: false }],
      values: { sheet: 'key:nope' },
    }]
    const r = await call('canvas_apply', { plan })
    ok(r.ok !== false, 'apply 仍成功', JSON.stringify(r).slice(0, 200))
    ok((r.warnings || []).some((w) => /refMedia 引用无法解析/.test(w)), 'warning 出声', JSON.stringify(r.warnings))
    const p = JSON.parse(readFileSync(join(ws, 'canvas', SID, 'project.json'), 'utf8'))
    const card = p.nodes.find((n) => n.params?.key === 'card2')
    eq(card.params.values.sheet, 'key:nope', '未解析的值保留（不写坏 id）')
  }

  console.log('# 3 cast plan：自动内嵌图落成产物节点 + key 引用')
  {
    mkdirSync(join(ws, 'images'), { recursive: true })
    writeFileSync(join(ws, 'images', '沈知微-sheet.png'), Buffer.from('89504e470d0a1a0aBBBB', 'hex'))
    writeFileSync(join(ws, 'cast.json'), JSON.stringify({
      source: '渡口',
      characters: [{ id: 'C01', name: '沈知微', importance: 'lead', oneLiner: '一句话', image: { prompt: 'p', sheet: 's' } }],
    }, null, 2))
    const { buildPlan } = await import('../skills/novel-characters/scripts/plan.mjs')
    const cast = JSON.parse(readFileSync(join(ws, 'cast.json'), 'utf8'))
    const plan = buildPlan(cast, { datasetPath: 'cast.json' })
    const cardNode = plan.nodes.find((n) => n.kind === 'entity')
    const artNode = plan.nodes.find((n) => n.kind === 'image')
    ok(Boolean(artNode), 'plan 产出设定图节点')
    eq(cardNode.values.sheet, 'key:cast:sheet:0', '卡片写 key 引用')
    eq(artNode.path, 'images/沈知微-sheet.png', '产物节点指向图片文件')
  }
} finally {
  process.chdir(prev)
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
