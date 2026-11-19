#!/usr/bin/env node
/**
 * scripts/make-image-variants.mjs — 从「图片模板」生成**一实现一清单**的产物。
 *
 * 契约见 docs/unified-tier-tool-design.md（P1）与 docs/analysis/image-tier-resolution-contract.md（v2）：
 *   - 人只改 scripts/image-templates/<family>.json（图结构 + 档位/实现差异表）
 *   - 产物 workflows/<id>.json **勿手改**（与 H3 的 make-h3-variants.mjs 同一约定）
 *   - 图片与视频共用同一套档位词汇（fast < balanced < quality），清单声明 tier + group=家族
 *
 * 两种模板形态：
 *   ① 旧形态：`tiers = { fast: { steps, longSide | area, ... } }` ⇒ 产物 id = `<family>-<tier>`
 *   ② 同族同档多实现（H3 图片）：`implementations = [{ idSuffix, tier, steps, area | longSide,
 *      label, priority, estSeconds }]` ⇒ 产物 id = `<family>-<tier>-<idSuffix>`
 *      （tier 仍写 tier、group 仍写 family；priority 最大的实现是该档默认）
 *
 * 分辨率语义（v2）：
 *   - 模板声明 `resolutionPolicy`：`aspect-ratio`（跟画布比例 × 默认面积，缺省）| `follow-input`
 *     （i2i 跟第一张参考图，**不注入 width/height**）。
 *   - 模板声明 `native: { minArea, maxArea, preferredArea }`（整数像素）⇒ 写进清单 `resolution.native`；
 *     面积 → 具体宽高由**引擎**按画布比例反解并夹取，生成器只负责表达式面（不做尺寸数学）。
 *   - 档位默认面积写 `modes[tier].area` + `resolution.area`（整数像素）；
 *     参考图预算（i2i）仍写 `modes[tier].referencePixels` + 注入点。
 *
 * 用法：
 *   node scripts/make-image-variants.mjs          # 生成/覆盖产物
 *   node scripts/make-image-variants.mjs --check   # 只校验产物是否与模板一致（CI 用，不写盘）
 */

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { validateManifest } from '../lib/manifest.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const TEMPLATE_DIR = join(__dirname, 'image-templates')
const OUT_DIR = join(__dirname, '..', 'workflows')
const CHECK = process.argv.includes('--check')

const TIER_ORDER = ['fast', 'balanced', 'quality']
const POLICIES = ['aspect-ratio', 'follow-input']
const snap32 = (v) => Math.max(32, Math.round(Number(v) / 32) * 32)
const isPosInt = (v) => Number.isInteger(v) && v > 0

/** 深合并：对象递归、数组/标量后者覆盖（档位补丁用）。 */
function merge(base, patch) {
  if (patch === undefined) return base
  if (Array.isArray(base) || Array.isArray(patch)) return patch
  if (base && patch && typeof base === 'object' && typeof patch === 'object') {
    const out = { ...base }
    for (const [k, v] of Object.entries(patch)) out[k] = merge(base[k], v)
    return out
  }
  return patch
}

/** 面积 → 16:9 参考画幅 [宽, 高]。**仅用于换算/自检**：真实交付尺寸由引擎按画布比例反解。 */
function areaTo16x9(area) {
  const w = snap32(Math.sqrt((area * 16) / 9))
  return [w, snap32((w * 9) / 16)]
}

/** 参考图预算（总像素）→ 方形边长（与写入 refTarget 的值同一口径）。 */
const budgetSide = (budget) => snap32(Math.sqrt(budget))

/** native 区间校验：minArea ≤ preferredArea（可选）≤ maxArea，全部正整数像素。 */
function checkNative(tpl, native) {
  if (native === undefined) return undefined
  if (!native || typeof native !== 'object' || Array.isArray(native)) {
    throw new Error(`${tpl.family}: native 必须是对象 { minArea, maxArea, preferredArea? }`)
  }
  for (const k of ['minArea', 'maxArea', 'preferredArea']) {
    if (native[k] !== undefined && !isPosInt(native[k])) {
      throw new Error(`${tpl.family}: native.${k} 必须是正整数像素（实际 ${native[k]}）`)
    }
  }
  if (!isPosInt(native.minArea) || !isPosInt(native.maxArea)) {
    throw new Error(`${tpl.family}: native 至少要声明 minArea 与 maxArea（正整数像素）`)
  }
  if (native.minArea > native.maxArea) {
    throw new Error(`${tpl.family}: native.minArea(${native.minArea}) 不得大于 maxArea(${native.maxArea})`)
  }
  if (native.preferredArea !== undefined && (native.preferredArea < native.minArea || native.preferredArea > native.maxArea)) {
    throw new Error(`${tpl.family}: native.preferredArea(${native.preferredArea}) 必须落在 [minArea, maxArea] 内`)
  }
  return structuredClone(native)
}

/**
 * 展开一份模板 → [{ tier, manifest }]。
 * 有 implementations 时一档多实现；否则走旧的 tiers 一路。
 */
function expand(tpl) {
  if (!tpl || typeof tpl.family !== 'string' || !tpl.family) throw new Error('模板缺少 family')
  const tiers = tpl.tiers || {}
  const impls = tpl.implementations
  if (impls !== undefined) {
    if (!Array.isArray(impls) || !impls.length) {
      throw new Error(`${tpl.family}: implementations 必须是非空数组（或整个省略走 tiers）`)
    }
    const seen = new Set()
    return impls.map((impl, i) => {
      if (!impl || typeof impl !== 'object' || Array.isArray(impl)) {
        throw new Error(`${tpl.family}/implementations[${i}]: 必须是对象`)
      }
      if (typeof impl.idSuffix !== 'string' || !impl.idSuffix) {
        throw new Error(`${tpl.family}/implementations[${i}]: idSuffix 必须是非空字符串`)
      }
      const tier = impl.tier
      if (!TIER_ORDER.includes(tier)) {
        throw new Error(`${tpl.family}/implementations[${i}]: tier 不在档位词汇表（${tier}）`)
      }
      if (seen.has(impl.idSuffix)) {
        throw new Error(`${tpl.family}: idSuffix "${impl.idSuffix}" 重复（产物 id 会撞车）`)
      }
      seen.add(impl.idSuffix)
      // 实现条目自身就是该档的参数（不再套 tierPatches 语义）
      return { tier, cfg: impl, idSuffix: impl.idSuffix, manifest: buildManifest(tpl, tier, impl, impl.idSuffix) }
    })
  }

  const names = TIER_ORDER.filter((t) => tiers[t])
  if (!names.length) throw new Error(`${tpl.family}: 模板没有声明任何 tier / implementations`)
  return names.map((tier) => ({
    tier,
    cfg: tiers[tier],
    idSuffix: null,
    manifest: buildManifest(tpl, tier, tiers[tier], null),
  }))
}

/** 按「模板 + 一档参数」装配一份清单。 */
function buildManifest(tpl, tier, cfg, idSuffix) {
  const who = idSuffix ? `${tpl.family}-${tier}-${idSuffix}` : `${tpl.family}-${tier}`
  const patch = (tpl.tierPatches || {})[tier] || {}

  // 1) 图 / 资产 / 参数：模板 + 档位补丁
  const assets = merge(structuredClone(tpl.assets || {}), patch.assets)
  const graph = merge(structuredClone(tpl.graph), patch.graph)
  const params = merge(structuredClone(tpl.params || {}), patch.params)

  // 2) 档位参数：steps / loras
  const steps = cfg.steps
  if (!Number.isInteger(steps) || steps < 1) throw new Error(`${who}: steps 非法（${steps}）`)
  const modeCfg = { steps }
  if (Array.isArray(cfg.loras) && cfg.loras.length) modeCfg.loras = cfg.loras
  for (const l of modeCfg.loras || []) {
    if (!assets[l.asset]) throw new Error(`${who}: LoRA 引用了未声明的资产 "${l.asset}"`)
  }

  // 3) 分辨率语义：policy + native（面积 → 宽高由引擎反解并夹取，这里只写意图）
  const policy = tpl.resolutionPolicy || 'aspect-ratio'
  if (!POLICIES.includes(policy)) {
    throw new Error(`${tpl.family}: resolutionPolicy 只能是 ${POLICIES.join(' | ')}（实际 "${policy}"）`)
  }
  const native = checkNative(tpl, merge(structuredClone(tpl.native), cfg.native))
  const resolution = { policy, snap: 32 }
  if (native) resolution.native = native

  // 4) 档位默认尺寸意图：参考图预算（i2i）> 面积 > 长边（旧语义）
  const refBudget = cfg.refBudget !== undefined ? cfg.refBudget : (tpl.refBudget ? tpl.refBudget[tier] : undefined)
  const area = cfg.area
  const longSide = cfg.longSide
  if (refBudget === undefined && area === undefined && longSide === undefined) {
    throw new Error(`${who}: 需要 area / longSide / refBudget 之一（该档没有任何尺寸意图）`)
  }

  if (refBudget !== undefined) {
    if (!isPosInt(refBudget)) throw new Error(`${who}: refBudget 必须是正整数像素（实际 ${refBudget}）`)
    const rt = tpl.refTarget
    if (!rt || !rt.node || !rt.field || !rt.param) {
      throw new Error(`${tpl.family}: 声明了 refBudget 就必须给 refTarget{node,field,param}`)
    }
    // 参考图预算：i2i 的尺寸由「参考图缩到该预算」决定（policy=follow-input 时输出也跟随它）；
    // 写进目标字段时按 refTarget.unit 换算：side（缺省）→ 边长 = snap32(√budget)，megapixels → budget/1e6。
    const side = budgetSide(refBudget)
    modeCfg.referencePixels = refBudget
    resolution.default = [side, side]
    params[rt.param] = {
      inject: 'scalar',
      to: { node: rt.node, field: rt.field },
      default: rt.unit === 'megapixels' ? refBudget / 1e6 : side,
    }
  }
  if (area !== undefined) {
    if (!isPosInt(area)) throw new Error(`${who}: area 必须是正整数像素（实际 ${area}）`)
    modeCfg.area = area
    // 清单只写「面积意图」：**不写 default 宽高**，缺 area 支持的引擎会显式失败而不是静默退回旧尺寸。
    resolution.area = area
  }
  if (longSide !== undefined) {
    if (!isPosInt(longSide) || longSide % 32 !== 0) {
      throw new Error(`${who}: longSide 必须是 32 的倍数的正整数（${longSide}）`)
    }
    modeCfg.longSide = longSide
    resolution.longSide = longSide
    resolution.default = [longSide, snap32((longSide * 9) / 16)]
  }
  // policy=follow-input 才允许「尺寸跟随参考图」：必须真的有参考图预算，且不得注入宽高。
  if (policy === 'follow-input') {
    if (refBudget === undefined) throw new Error(`${who}: policy=follow-input 需要 refBudget（否则无从推尺寸）`)
    if (params.width !== undefined || params.height !== undefined) {
      throw new Error(`${who}: policy=follow-input 不应声明 width/height 注入点（尺寸跟随参考图）`)
    }
  }

  // 5) 清单头
  const id = idSuffix ? `${tpl.family}-${tier}-${idSuffix}` : `${tpl.family}-${tier}`
  const label = cfg.label ? `（${cfg.label}）` : ''
  const manifest = {
    id,
    version: 1,
    capability: tpl.capability,
    runner: 'comfyui',
    displayName: `${tpl.displayName}${label}`,
    description: tpl.description,
    ...(tpl.note ? { note: tpl.note } : {}),
    tier,
    group: tpl.family,
    ...(cfg.priority !== undefined ? { priority: cfg.priority } : (tpl.priority !== undefined ? { priority: tpl.priority } : {})),
    ...(cfg.estSeconds ? { estSeconds: cfg.estSeconds } : {}),
    ...(tpl.requiresNodes ? { requiresNodes: tpl.requiresNodes } : {}),
    output: tpl.output,
    ...(tpl.modelNode ? { modelNode: tpl.modelNode } : {}),
    assets,
    graph,
    params,
    modes: { [tier]: modeCfg },
    resolution,
    constraints: structuredClone(tpl.constraints || {}),
  }
  return manifest
}

/** 展开一份模板并返回 [{ tier, manifest, tpl }]（保留 tpl 供自检换算用）。 */
function expandWithTpl(tpl, file) {
  try {
    return expand(tpl).map((v) => ({ ...v, tpl }))
  } catch (e) {
    e.message = `${file}: ${e.message}`
    throw e
  }
}

const files = existsSync(TEMPLATE_DIR) ? readdirSync(TEMPLATE_DIR).filter((f) => f.endsWith('.json')).sort() : []
if (!files.length) {
  console.error(`✗ 没有模板：${TEMPLATE_DIR}`)
  process.exit(1)
}

let written = 0
let drifted = 0
let failed = 0
const seenIds = new Map() // id → 模板文件（跨模板撞车检查）

for (const file of files) {
  const tpl = JSON.parse(readFileSync(join(TEMPLATE_DIR, file), 'utf8'))
  let variants
  try {
    variants = expandWithTpl(tpl, file)
  } catch (e) {
    console.error(`✗ ${e.message}`)
    failed++
    continue
  }
  for (const { tier, manifest } of variants) {
    if (seenIds.has(manifest.id)) {
      console.error(`✗ ${file}: 产物 id "${manifest.id}" 与 ${seenIds.get(manifest.id)} 撞车`)
      failed++
      continue
    }
    seenIds.set(manifest.id, file)
    const v = validateManifest(manifest, `${manifest.id}`)
    if (!v.ok) {
      console.error(`✗ ${manifest.id} 校验失败：\n  - ${v.errors.join('\n  - ')}`)
      failed++
      continue
    }
    const outPath = join(OUT_DIR, `${manifest.id}.json`)
    const text = JSON.stringify(manifest, null, 2) + '\n'
    if (CHECK) {
      const cur = existsSync(outPath) ? readFileSync(outPath, 'utf8') : ''
      if (cur !== text) {
        console.error(`✗ ${manifest.id}.json 与模板不一致（跑 node scripts/make-image-variants.mjs 重新生成）`)
        drifted++
      }
      continue
    }
    if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true })
    writeFileSync(outPath, text, 'utf8')
    written++
    const bits = Object.entries(manifest.modes[tier])
      .map(([k, val]) => (k === 'loras' ? `loras=${val.length}` : `${k}=${val}`))
      .join(' ')
    console.log(`  ✓ ${manifest.id}  ${bits}  ${manifest.resolution.policy}`)
  }
}

if (failed) process.exit(1)
if (CHECK) {
  console.log(drifted ? `✗ ${drifted} 份产物与模板不一致` : '✓ 所有图片产物与模板一致')
  process.exit(drifted ? 1 : 0)
}
console.log(`✓ 生成 ${written} 份图片实现清单`)
