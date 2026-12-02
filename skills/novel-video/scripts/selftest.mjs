import { strict as assert } from 'node:assert'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildVideoPlan } from './plan.mjs'

// 样例作品在有的 checkout 里在 `demo/`，有的在 `tmp/demo/`（后者是本地跑管线留下的）；两处都认。
const candidates = ['../../../demo/渡口/渡口-storyboard.json', '../../../tmp/demo/渡口/渡口-storyboard.json']
const sampleUrl = candidates.map((p) => fileURLToPath(new URL(p, import.meta.url))).find((p) => existsSync(p))
assert.ok(sampleUrl, '找不到样例 storyboard.json（demo/渡口 或 tmp/demo/渡口）')
const board = JSON.parse(readFileSync(sampleUrl, 'utf8'))
const plan = buildVideoPlan(board, { tier: 'fast', storyboardPath: 'examples/渡口-storyboard.json' })
assert.equal(plan.skill, 'novel-video')
assert.equal(plan.tier, 'fast')
assert.equal(plan.maxFrames, 303)
assert.equal(plan.segments.length, 10)
const s0 = plan.segments[0]
assert.equal(s0.segmentId, 'E01-01')
assert.equal(s0.segmentEntityId, 'storyboard:segment:E01-01')
assert.equal(s0.chunks.length, 2)
assert.deepEqual(s0.chunks[0].cutIndexes, [0, 1, 2])
assert.deepEqual(s0.chunks[1].cutIndexes, [3])
// 帧引用用可计算的节点 id（不依赖画布 uuid / 不拷贝路径）
assert.deepEqual(s0.chunks[0].refs, ['kf-E01-01-0', 'kf-E01-01-1', 'kf-E01-01-2'])
assert.deepEqual(s0.chunks[1].refs, ['kf-E01-01-3'])
assert.equal(s0.chunks[0].refs.length, s0.chunks[0].cutIndexes.length)
assert.equal(s0.chunks[0].length, 243)
assert.equal(s0.chunks[1].length, 124)
assert.ok(s0.chunks[0].prompt.includes('[Shot 3]'))
assert.ok(!s0.chunks[0].prompt.includes('[Shot 4]'))
assert.ok(s0.chunks[1].prompt.includes('[Shot 1] At 00:00.000'))
assert.ok(s0.chunks[1].prompt.includes('<Picture 1>'))
const balanced = buildVideoPlan(board, { tier: 'balanced', storyboardPath: 'examples/渡口-storyboard.json' })
assert.equal(balanced.maxFrames, 277)
const chunks = plan.segments.reduce((n, s) => n + s.chunks.length, 0)
assert.equal(chunks, 14)
console.log('✓ novel-video selftest 通过（10 段 / 14 chunks / E01-01 拆 243+124）')
