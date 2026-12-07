/**
 * 冒烟：系统提示词 ↔ 工具注册表一致性
 *
 * 复现过的事故：系统提示词里写着 `canvas_add_media(...)`，但注册表里没有这个工具——
 * agent 按文档调用，拿到 `unknown tool`，白烧调用（session 15ab2214 turn 10 step 8 ×2）。
 *
 * 断言：
 *   ① 提示词里出现的**工具样式名字**（canvas_/comfy_/asset_/extract_/video_/image_/audio_）
 *      必须都在注册表里（少数非工具词进显式白名单，白名单必须短）；
 *   ② 已下线的工具名（canvas_add_media / canvas_write_prompt_bank / canvas_write_node /
 *      canvas_group_nodes / canvas_reorder / canvas_embed_report）不得再出现在提示词里；
 *   ③ 关键工具必须在（防误删）。
 *
 * 用法：node scripts/smoke-tool-registry.mjs
 */
process.env.DSH_SVS_SKILL_INSTALL = 'off'
process.env.DSH_SVS_SKILL_REFRESH = 'off'

const { apply, _internals } = await import('../lib/index.js')

let passed = 0
let failed = 0
const ok = (cond, name, detail = '') => {
  if (cond) { passed++; console.log('  ok -', name); return }
  failed++
  console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
}

const ws = '/tmp/svs-tool-registry-ws'
const tools = []
apply({
  webServer: { register: () => () => {} },
  tools: { register: (t) => { tools.push(t); return () => {} } },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: { get: () => ({ id: 'w', path: ws, sessionIds: ['s'] }), list: () => [{ id: 'w', path: ws, sessionIds: ['s'] }] },
  on: () => () => {},
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
})

const names = new Set(tools.map((t) => t.name))
const prompt = String(_internals.GUIDANCE || '')

// 提示词里「像工具名」的 token；白名单只放确实不是工具的固定词
const NON_TOOL = new Set([
  // 参数名 / 字段名：长得像工具但不是工具
  'audio_ref_nodes', 'asset_kind', 'video_node', 'image_node', 'prompt_node',
])
const hits = [...new Set([...prompt.matchAll(/\b(?:canvas|comfy|asset|extract|video|image|audio)_[a-z][a-z0-9_]*\b/g)].map((m) => m[0]))]
const missing = hits.filter((n) => !names.has(n) && !NON_TOOL.has(n))

console.log('# 1 提示词点名的工具都必须已注册')
{
  ok(prompt.length > 500, '拿到系统提示词正文', String(prompt.length))
  ok(hits.length >= 10, '扫到足够多的工具名（防止正则失效）', String(hits.length))
  ok(missing.length === 0, '提示词里没有未注册的工具名', missing.join(', '))
}

console.log('# 2 已下线工具不得再出现在提示词里')
{
  const REMOVED = [
    'canvas_add_media', 'canvas_write_prompt_bank', 'canvas_write_node',
    'canvas_group_nodes', 'canvas_reorder', 'canvas_embed_report',
  ]
  for (const t of REMOVED) ok(!prompt.includes(t), `提示词里没有 ${t}`)
  ok(!names.has('canvas_add_media'), '注册表里也没有 canvas_add_media')
}

console.log('# 3 关键工具没有被误删')
{
  for (const t of [
    'canvas_put', 'canvas_apply', 'canvas_get_node', 'canvas_list_nodes',
    'canvas_set_state', 'canvas_record_check', 'canvas_approve',
    'comfy_generate_image', 'comfy_generate_video', 'comfy_render',
    'extract_frame', 'extract_audio', 'image_crop', 'video_concat',
  ]) ok(names.has(t), `工具在册：${t}`)
}

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
