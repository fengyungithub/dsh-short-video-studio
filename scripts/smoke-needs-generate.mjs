/**
 * 冒烟：needs → 生成（端到端，假 ComfyUI）
 *
 * 验证 plan §5 的档 3：只给 nodeId + 节点有 needs 时，
 *   ① 服务端解析 prompt 并真的提交采样；
 *   ② 生成后 build.inputs 同时含 needs 的文本输入；
 *   ③ 节点记下 promptSource='needs'。
 *
 * 用法：node scripts/smoke-needs-generate.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMockComfy } from './lib/mock-comfy-core.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const out = mkdtempSync(join(tmpdir(), 'smoke-needs-comfy-'))
const mock = await startMockComfy({ out, quiet: true })
process.env.DSH_SVS_COMFY_URL = mock.url
process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'
process.env.DSH_SVS_DRYRUN = '1'
const { apply } = await import('../lib/index.js')

const ws = mkdtempSync(join(tmpdir(), 'smoke-needs-ws-'))
mkdirSync(join(ws, 'canvas', 'c1'), { recursive: true })
writeFileSync(join(ws, 'outline.json'), JSON.stringify({ episodes: [{ hook: '雨夜渡口', line: '逐字台词' }] }, null, 2))
const project = {
  schemaVersion: 1, sessionId: 'c1',
  settings: { configured: true, aspectRatio: '16:9', imageTier: 'balanced', videoTier: 'balanced', delivery: 'native', subtitles: 'none', promptContract: 'free', video: { tier: 'balanced', delivery: 'native', subtitles: 'none', promptContract: 'free' } },
  approvals: {}, datasets: { outline: { jsonPath: 'outline.json', rev: 1 } },
  nodes: [
    { id: 'cast', kind: 'entity', title: '沈知微', order: 1, createdAt: 1, updatedAt: 1, params: { values: { persona: { appearance: '鹅蛋脸，眉尖微蹙' } } } },
    {
      id: 'v1', kind: 'video', title: '测试镜', group: 'g', status: 'ready', order: 3, createdAt: 1, updatedAt: 1,
      params: {
        needs: {
          template: '{{look}}，{{face}}',
          slots: [
            { role: 'look', ref: 'dataset:outline#episodes[0].hook' },
            { role: 'face', ref: 'node:cast#field:persona.appearance' },
          ],
        },
      },
    },
    {
      id: 'kf1', kind: 'image', title: '测试帧', group: 'g', status: 'ready', order: 2, createdAt: 1, updatedAt: 1,
      params: {
        assetKind: 'none',
        needs: {
          template: '{{look}}，{{face}}，{{line}}',
          slots: [
            { role: 'look', ref: 'dataset:outline#episodes[0].hook' },
            { role: 'face', ref: 'node:cast#field:persona.appearance' },
            { role: 'line', ref: 'dataset:outline#episodes[0].line', verbatim: true },
          ],
        },
      },
    },
  ],
}
writeFileSync(join(ws, 'canvas', 'c1', 'project.json'), JSON.stringify(project, null, 2))

const reg = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { reg.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: ['c1'] }), list: () => [{ id: 'w', path: ws, sessionIds: ['c1'] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})
const T = Object.fromEntries(reg.map((t) => [t.name, t]))
const exec = { agent: { id: 'c1', session: { id: 'c1', meta: { cwd: ws } } } }
const call = (n, a) => T[n].execute({ sessionId: 'c1', workspaceId: 'w', ...a }, exec)

try {
  const r = await call('comfy_generate_image', { nodeId: 'kf1', asset_kind: 'none' })
  ok(r.ok !== false, '只给 nodeId 也生成成功（无 prompt）', JSON.stringify(r).slice(0, 300))
  const prompts = mock.prompts()
  ok(prompts.length >= 1, '假 ComfyUI 真的收到一次 /prompt', String(prompts.length))

  const after = JSON.parse(readFileSync(join(ws, 'canvas', 'c1', 'project.json'), 'utf8'))
  const kf = after.nodes.find((n) => n.id === 'kf1')
  ok(Boolean(kf.media), '节点拿到媒体', kf.media)
  ok(kf.params?.promptSource === 'needs', "promptSource = 'needs'", kf.params?.promptSource)
  const refs = (kf.params?.build?.inputs || []).map((x) => x.ref)
  ok(refs.includes('dataset:outline#episodes[0].hook'), 'build.inputs 含文本输入（数据集）', JSON.stringify(refs))
  ok(refs.includes('node:cast#field:persona.appearance'), 'build.inputs 含节点字段输入', JSON.stringify(refs))
  const faceInput = (kf.params?.build?.inputs || []).find((x) => x.ref === 'node:cast#field:persona.appearance')
  ok(/^sha256:/.test(faceInput?.sha || ''), '嵌套字段指纹非空（#field:persona.appearance）', JSON.stringify(faceInput))
  ok((kf.params?.verbatimRefs || []).includes('dataset:outline#episodes[0].line'), '逐字槽记进 verbatimRefs', JSON.stringify(kf.params?.verbatimRefs))
  const submitted = JSON.stringify(prompts[0] || {})
  ok(submitted.includes('雨夜渡口') || submitted.includes('鹅蛋脸'), '提交的 graph 里带解析后的提示词', submitted.slice(0, 200))

  // 去掉 verbatim 后再渲：verbatimRefs 必须被清掉（不是只增不减）
  {
    const p2 = JSON.parse(readFileSync(join(ws, 'canvas', 'c1', 'project.json'), 'utf8'))
    const kf = p2.nodes.find((n) => n.id === 'kf1')
    kf.params.needs = { template: '{{look}}', slots: [{ role: 'look', ref: 'dataset:outline#episodes[0].hook' }] }
    writeFileSync(join(ws, 'canvas', 'c1', 'project.json'), JSON.stringify(p2, null, 2))
    const r2 = await call('comfy_generate_image', { nodeId: 'kf1', asset_kind: 'none' })
    ok(r2.ok !== false, '去掉 verbatim 后重渲成功', JSON.stringify(r2).slice(0, 200))
    const kf2 = JSON.parse(readFileSync(join(ws, 'canvas', 'c1', 'project.json'), 'utf8')).nodes.find((n) => n.id === 'kf1')
    ok(!('verbatimRefs' in (kf2.params || {})), '去掉 verbatim 后 verbatimRefs 被清掉', JSON.stringify(kf2.params?.verbatimRefs))
  }

  console.log('# 2 视频：只给 nodeId + needs 也能跑')
  const rv = await call('comfy_generate_video', { nodeId: 'v1', type: 'r2v', length: 124 })
  ok(rv.ok !== false, '视频生成成功（无 prompt）', JSON.stringify(rv).slice(0, 300))
  const afterV = JSON.parse(readFileSync(join(ws, 'canvas', 'c1', 'project.json'), 'utf8'))
  const vnode = afterV.nodes.find((n) => n.id === 'v1')
  ok(Boolean(vnode.media), '视频节点拿到媒体', vnode.media)
  ok(vnode.params?.promptSource === 'needs', "视频 promptSource = 'needs'", vnode.params?.promptSource)
  const vrefs = (vnode.params?.build?.inputs || []).map((x) => x.ref)
  ok(vrefs.includes('dataset:outline#episodes[0].hook') && vrefs.includes('node:cast#field:persona.appearance'), '视频 build.inputs 含 needs 输入', JSON.stringify(vrefs))
} finally {
  await mock.close()
}

console.log(`\n${failed ? '✗ 失败 ' + failed + ' 项' : '全部通过'}：${passed} 项`)
process.exit(failed ? 1 : 0)
