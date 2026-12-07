/**
 * scripts/smoke-keyframes.mjs —— 分镜帧节点（C 方案）的纯逻辑自检
 *
 * 覆盖：id 规范（插件 ↔ skill 两边同一规则）、帧节点 upsert（不重复）、
 * 分组插入、存量迁移计划/应用、一致性门、引用解析、孤儿文件识别。
 */
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keyframeNodeId, ensureImageNode, ensureGroupOrder } from '../lib/canvas-media.js'
import { keyframeRef } from '../skills/novel-video/scripts/plan.mjs'
import { planMigration, applyMigration } from './migrate-keyframes.mjs'
import { checkKeyframes } from './check-keyframes.mjs'
import { findOrphanMedia } from './gc-canvas-media.mjs'
import { parseMediaRef } from '../lib/refs.js'
import { _internals } from '../lib/index.js'

const SID = 'kf-smoke'
const KEYFRAME_GROUP = '⑥ 分镜图'
let checks = 0

function fixture() {
  return {
    schemaVersion: 2,
    sessionId: SID,
    settings: { groupOrder: ['项目配置', '⑥ 分镜', '⑥ 分镜报告'] },
    approvals: {},
    nodes: [
      {
        id: 'seg-1',
        kind: 'entity',
        title: 'E01-01 分镜段',
        group: '⑥ 分镜',
        params: {
          key: 'storyboard:episodes[0].segments[0]',
          entityId: 'storyboard:segment:E01-01',
          source: { dataset: 'storyboard', path: 'episodes[0].segments[0]' },
          data: {
            id: 'E01-01', sceneIndex: 1, duration: 5,
            cuts: [
              { index: 0, seconds: 2.5, size: 'wide', frame: '全景——她沿路向北走', picture: 'canvas/kf-smoke/a.png' },
              { index: 1, seconds: 2.5, size: 'close', frame: '特写——侧脸', picture: 'canvas/kf-smoke/b.png' },
              { index: 2, seconds: 2.5, size: 'medium', frame: '还没出图' },
            ],
          },
        },
      },
    ],
    datasets: { storyboard: { jsonPath: 'data/kf-smoke/storyboard.json', rev: 0 } },
  }
}

// 1) id 规范：插件与 skill 两侧必须逐字一致
{
  assert.equal(keyframeNodeId('E01-01', 0), 'kf-E01-01-0')
  assert.equal(keyframeRef('E01-01', 0), 'kf-E01-01-0')
  assert.equal(keyframeRef('E01-01', 12), keyframeNodeId('E01-01', 12))
  assert.equal(keyframeNodeId('a/b c', 3), 'kf-a-b-c-3', '非法字符折成 -')
  assert.equal(keyframeNodeId('', 1), 'kf-seg-1', '空段号有兜底')
  checks++
}

// 2) 帧节点：同 id upsert，绝不建第二个
{
  const project = fixture()
  const media1 = 'canvas/kf-smoke/a.png'
  const n1 = ensureImageNode(project, { id: 'kf-E01-01-0', title: 'E01-01 f0', group: KEYFRAME_GROUP, meta: { role: 'keyframe', cutIndex: 0 }, prompt: 'p1', media: media1 })
  assert.equal(project.nodes.filter((n) => n.id === 'kf-E01-01-0').length, 1)
  const n2 = ensureImageNode(project, { id: 'kf-E01-01-0', title: 'E01-01 f0', group: KEYFRAME_GROUP, meta: { at: 2.5 }, media: 'canvas/kf-smoke/a2.png' })
  assert.equal(project.nodes.filter((n) => n.id === 'kf-E01-01-0').length, 1, '重跑不新增节点')
  assert.equal(n2.media, 'canvas/kf-smoke/a2.png', 'media 覆盖为最新')
  assert.equal(n2.params.meta.role, 'keyframe', '旧 meta 保留')
  assert.equal(n2.params.meta.at, 2.5, '新 meta 合并')
  assert.equal(n2.params.prompt, 'p1', 'prompt 不被 undefined 覆盖')
  assert.equal(n1, n2, '返回同一节点对象')
  checks++
}

// 3) 分组顺序：插到 ⑥ 分镜 之后，幂等
{
  const project = fixture()
  assert.equal(ensureGroupOrder(project, KEYFRAME_GROUP, '⑥ 分镜'), true)
  assert.deepEqual(project.settings.groupOrder, ['项目配置', '⑥ 分镜', KEYFRAME_GROUP, '⑥ 分镜报告'])
  assert.equal(ensureGroupOrder(project, KEYFRAME_GROUP, '⑥ 分镜'), false, '已存在则不动')
  checks++
}

// 4) 迁移计划：只对「有 picture 的 cut」立项；已有节点 media 不一致记冲突
{
  const project = fixture()
  const plan = planMigration(project)
  assert.equal(plan.actions.length, 2, '两个有图的 cut')
  assert.deepEqual(plan.actions.map((a) => a.keyframeId), ['kf-E01-01-0', 'kf-E01-01-1'])
  assert.ok(plan.actions.every((a) => a.created))
  assert.equal(plan.datasetUpdates.get('data/kf-smoke/storyboard.json').sets.get('episodes[0].segments[0]').get(0), 'kf-E01-01-0')

  const conflictProject = fixture()
  ensureImageNode(conflictProject, { id: 'kf-E01-01-0', title: 'E01-01 f0', group: KEYFRAME_GROUP, media: 'canvas/kf-smoke/OTHER.png' })
  const p2 = planMigration(conflictProject)
  assert.equal(p2.actions.length, 1, '冲突的 cut 不立项')
  assert.equal(p2.conflicts.length, 1)
  assert.match(p2.conflicts[0].reason, /不一致/)
  checks++
}

// 5) 应用迁移 + 一致性门
{
  const project = fixture()
  const plan = planMigration(project)
  applyMigration(project, plan)
  assert.equal(project.nodes.filter((n) => String(n.params?.meta?.role) === 'keyframe').length, 2)
  assert.equal(project.nodes.find((n) => n.id === 'seg-1').params.data.cuts[0].keyframeId, 'kf-E01-01-0')
  assert.equal(project.nodes.find((n) => n.id === 'seg-1').params.data.cuts[2].keyframeId, undefined, '没图的 cut 不产生指针')
  assert.ok(project.settings.groupOrder.includes(KEYFRAME_GROUP))

  const gate = checkKeyframes(project)
  assert.deepEqual(gate.drift, [], `迁移后应无漂移：${gate.drift.join('; ')}`)
  assert.equal(gate.stats.checked, 2)

  // 人为改坏一份媒体 → 必须报漂移
  project.nodes.find((n) => n.id === 'kf-E01-01-1').media = 'canvas/kf-smoke/DRIFT.png'
  const bad = checkKeyframes(project)
  assert.equal(bad.drift.length, 1)
  assert.match(bad.drift[0], /≠ cut\.picture/)
  checks++
}

// 6) 引用解析：`kf-<段号>-<切序>` 是「节点 id」，能直接当 ref_nodes
{
  const project = fixture()
  applyMigration(project, planMigration(project))
  const r = parseMediaRef(project, 'kf-E01-01-0', { kind: 'image' })
  assert.equal(r.kind, 'node', `应解析成节点引用：${r.reason}`)
  assert.equal(r.media, 'canvas/kf-smoke/a.png')
  assert.equal(r.ownerNodeId, 'kf-E01-01-0')
  // 不存在的帧 id 要报「节点不存在」，不猜
  const miss = parseMediaRef(project, 'kf-E01-09-7', { kind: 'image' })
  assert.equal(miss.kind, 'invalid')
  assert.match(miss.reason, /节点不存在/)
  checks++
}

// 7) 孤儿识别：被引用的不算，没人引用的算
{
  const root = mkdtempSync(join(tmpdir(), 'kf-smoke-'))
  const sessionDir = join(root, 'canvas', SID)
  mkdirSync(sessionDir, { recursive: true })
  mkdirSync(join(root, 'data', 'kf-smoke'), { recursive: true })
  writeFileSync(join(sessionDir, 'a.png'), 'a')
  writeFileSync(join(sessionDir, 'orphan.png'), 'o')
  const project = fixture()
  project.datasets = {}
  writeFileSync(join(sessionDir, 'project.json'), '{}')
  const { orphans } = findOrphanMedia(project, sessionDir)
  assert.deepEqual(orphans, ['orphan.png'], `只该剩 orphan.png：${orphans}`)
  checks++
}

// 8) 语义参考规格：角色 / 场景 / 道具 + 特写判定
{
  const spec = _internals.keyframeRefSpecOf(
    { characters: ['C01', 'C04'], props: ['P01'], size: 'close-up' },
    { sceneIndex: 2 },
  )
  assert.deepEqual(spec, { characters: ['C01', 'C04'], props: ['P01'], sceneIndex: 2, closeup: true })
  const wide = _internals.keyframeRefSpecOf({ characters: ['C01'], size: 'wide' }, { sceneIndex: 1 })
  assert.equal(wide.closeup, false)
  assert.equal(wide.sceneIndex, 1, 'cut 没写 sceneIndex 时回退段 sceneIndex')
  const none = _internals.keyframeRefSpecOf({}, {})
  assert.equal(none.sceneIndex, null, '都没有就是 null（解析时给 warning，不猜）')
  checks++
}

console.log(`✓ smoke-keyframes 通过（${checks} 组断言）`)
