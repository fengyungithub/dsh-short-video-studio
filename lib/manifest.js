/**
 * lib/manifest.js — 工作流绑定契约（Workflow Manifest）的执行引擎。
 *
 * 职责（M1）：
 *  - validateManifest：加载期结构强校验（对应 schemas/workflow-manifest.schema.json 的核心不变量，
 *    手写实现以保持零依赖；JSON Schema 作为外部工具/文档的权威参照）。
 *  - resolveAssets：按 env > assetOverrides > default 解析资产文件名。
 *  - buildGraphFromManifest：把「一份清单 + 一份 job 输入」编译成 ComfyUI API 格式的图。
 *  - loadBuiltinManifests：读取一个目录下的 *.json 清单并校验。
 *
 * 注入原语（inject 类型）：
 *  - scalar          把任务标量写到图字段（支持多目标 to[]）。
 *  - image via:field 把已上传图片的文件名字符串写到字段。
 *  - image via:node  建 LoadImage（+可选 preprocess 链）→ 把节点输出连线写到字段。
 *  - video via:field 把已上传视频的文件名字符串写到字段（如 LoadVideo.file）。
 * 资产用 "$assets.<key>" 占位；模型连线用 ["$model", 0] 哨兵，由 mode.loras 决定是否插 LoRA。
 *
 * 本文件刻意零 @deepseek-ai/* 运行时 import，无第三方依赖。
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, extname } from 'node:path'
import { REFINE_ALIGN, REFINE_SIZINGS, REFINE_CHUNKINGS, REFINE_CROPS, REFINE_INPUTS } from './refine-targets.js'

/** 能力词汇表（开放集合，新增能力在此登记即可）。 */
export const CAPABILITIES = [
  'image.text2image',
  'image.image2image',
  // 图片裁切（纯像素）：输入是**已存在的图片**，输出 = 同一像素网格上的一个矩形。
  // 与其它 image.* 不同：无提示词、无采样器。用途：从三视图定妆图裁出正面格当单视图卡
  // （身份按构造一致：裁切不重绘）。未分档，走唯一实现 image-crop。
  'image.crop',
  'video.text2video',
  'video.image2video',
  'video.reference2video',
  // 视频超分（U3）：输入是**已存在的视频**，输出 = 输入 × 模型倍率（可收敛到目标宽度）。
  // 与生成能力不同：没有提示词、没有采样器，图是纯像素空间 CNN 链路（见 docs/video-upscale.md）。
  'video.upscale',
  // 视频补帧（VFI）：输入是已存在的视频，输出 = 同一时长、更高帧率（帧数 × 整数倍，可收敛到目标帧率）。
  // 与超分同构：没有提示词/采样器，纯像素空间链路；差异是逐帧对（跨帧）运算 + 产物 fps 变化。
  'video.interpolate',
  // 视频重生成（1080p/2K/4K）：输入是**已存在的视频 + 提示词**，在**固定目标网格**上重画细节。
  // 与超分的本质区别：尺寸不来自源片、图里有采样器、**会改内容**（不是保内容的放大）——见 docs/video-regenerate.md。
  'video.regenerate',
  // 视频精修（统一契约）：超分 + 重生成收敛成一条能力，尺寸统一由 `target` 表达。
  // 清单用 `refine` 块声明三个正交维度：`output.sizing`（factor/target/grid）、`redraw`（是否重画）、
  // `chunking`（显存归谁管）。换实现 = 换清单（配置面），调用面不变——见 docs/unified-refine-contract.md。
  'video.refine',
  'image.from_video',
  'audio.tts',
  'audio.music',
]

/**
 * 档位词汇表（受控枚举，锁定三档；契约见 docs/tier-strategy-design.md）。
 * 一个清单只服务一个档位（可含加速实现，如 Sol 节点）；同名 group 聚合成组。
 * 展示顺序按成本升序：fast < balanced < quality。
 */
export const TIERS = ['fast', 'balanced', 'quality']

/**
 * 超分实现的**尺寸来源**（`upscale.sizing`，缺省 `factor`；契约见 docs/video-upscale.md §3）：
 *  - `factor`     交付 = 源视频尺寸 × `upscale.factor`。像素空间逐帧 CNN 的形态（RealESRGAN 系），
 *                 倍率写在权重里；`target_width` 只能**事后**收敛（超出倍率的量只是插值，会告警）。
 *  - `short-side` 交付由实现的**目标短边**（`upscale.shortSide` + 可选 `upscale.maxEdge`）推出。
 *                 扩散/恢复类模型的形态（如 SeedVR2 的 `resolution` = 目标短边）：倍率是**推导出来的**，
 *                 所以清单不得声明 `factor`，且必须声明 `params.out_short_side` 让 runner 注入解析结果
 *                 ⇒ `target_width` 变成「让模型按目标渲染」，而不是先渲染再降采样。
 */
export const UPSCALE_SIZINGS = ['factor', 'short-side']

/**
 * 超分实现的**分块归属**（`upscale.chunking`，缺省 `caller`）：
 *  - `caller`   runner 可按像素-帧预算自由分块（逐帧独立 ⇒ 任意切点安全）。
 *  - `internal` 模型自带跨帧时间先验（如 SeedVR2 的 4n+1 batch / temporal_overlap / 内部 tiling），
 *               外层再切一刀等于在它的时间窗上再加一道硬切 ⇒ runner **不自动分块**，显存交给它自己管。
 */
export const UPSCALE_CHUNKINGS = ['caller', 'internal']

const INJECT_KINDS = ['scalar', 'image', 'video', 'audio']
const MEDIA_TYPES = ['image', 'video', 'audio']
const ASSET_KINDS = ['checkpoint', 'clip', 'vae', 'lora', 'other']
/** 链式续接的「上一镜」来源形态（见 docs/shot-chain-continuity.md）。 */
export const CHAIN_SOURCES = ['clip-latent']

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

/** 递归遍历图（节点对象的任意字符串/数组值），收集引用。 */
function walkGraphStrings(node, visit) {
  if (typeof node === 'string') return visit(node)
  if (Array.isArray(node)) { for (const x of node) walkGraphStrings(x, visit); return }
  if (node && typeof node === 'object') { for (const v of Object.values(node)) walkGraphStrings(v, visit) }
}

/**
 * 结构校验一份清单。返回 { ok, errors }。
 * 与 JSON Schema 同源；失败必须拒绝加载（决策 #4），不静默降级。
 */
export function validateManifest(m, source = 'manifest') {
  const errors = []
  const fail = (msg) => errors.push(`${source}: ${msg}`)

  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    return { ok: false, errors: [`${source}: 清单必须是对象`] }
  }
  if (typeof m.id !== 'string' || !m.id) fail('id 必须是非空字符串')
  else if (!/^[a-z0-9][a-z0-9._-]*$/.test(m.id)) fail('id 只能含小写字母/数字/._-，且以字母或数字开头')
  if (!CAPABILITIES.includes(m.capability)) fail(`capability "${m.capability}" 不在能力词汇表`)
  if (m.runner !== undefined && m.runner !== 'comfyui') fail(`runner "${m.runner}" 本期不支持（仅 comfyui）`)
  if (m.version !== undefined && (!Number.isInteger(m.version) || m.version < 1)) fail('version 必须是不小于 1 的整数')

  // 档位/分组/加速元数据（可选；声明了 tier 才参与档位解析，见 docs/tier-strategy-design.md）
  if (m.tier !== undefined && !TIERS.includes(m.tier)) fail(`tier "${m.tier}" 不在档位词汇表（${TIERS.join('|')}）`)
  if (m.group !== undefined && (typeof m.group !== 'string' || !m.group)) fail('group 必须是非空字符串')
  if (m.accel !== undefined && (typeof m.accel !== 'string' || !m.accel)) fail('accel 必须是非空字符串（如 sol）')
  if (m.requiresNodes !== undefined) {
    if (!Array.isArray(m.requiresNodes) || m.requiresNodes.some((s) => typeof s !== 'string' || !s)) {
      fail('requiresNodes 必须是非空字符串数组（ComfyUI 节点 class_type）')
    }
  }
  if (m.estSeconds !== undefined && (!Number.isFinite(m.estSeconds) || m.estSeconds <= 0)) fail('estSeconds 必须是正数（秒）')
  if (m.note !== undefined && typeof m.note !== 'string') fail('note 必须是字符串')
  if (m.internal !== undefined && typeof m.internal !== 'boolean') fail('internal 必须是布尔')

  // 模型合法的采样帧数网格（如 H3 的 17k+5）。声明后 runner 会把请求帧数**向上取整**到网格，
  // 并据此记录实际交付帧数——否则节点上的 length 会与产物差最多一个步长（曾实测请求 136 → 产物 141 帧）。
  if (m.lengthGrid !== undefined) {
    const g = m.lengthGrid
    if (!Array.isArray(g) || g.length !== 2 || !g.every((x) => Number.isInteger(x) && x > 0)) {
      fail('lengthGrid 必须是 [步长, 偏移] 两个正整数（合法采样帧数 = 步长*k + 偏移）')
    }
  }

  // 链式续接声明：本实现消费「上一镜」的产物（服务端 latent）以延续画面与音频。
  // 采样长度补偿与合法长度网格也在这里声明——**runner 不认识任何模型的名字**，
  // 换算规则由清单提供（同 params/resolution 的思路）。契约见 docs/shot-chain-continuity.md。
  if (m.chain !== undefined) {
    const c = m.chain
    if (!c || typeof c !== 'object' || Array.isArray(c)) fail('chain 必须是对象')
    else {
      if (!CHAIN_SOURCES.includes(c.source)) fail(`chain.source 必须是 ${CHAIN_SOURCES.join('|')}`)
      if (!Number.isInteger(c.sampleExtra) || c.sampleExtra < 0) fail('chain.sampleExtra 必须是非负整数（为继承而多采样的帧数）')
      if (c.lengthGrid !== undefined) {
        const g = c.lengthGrid
        if (!Array.isArray(g) || g.length !== 2 || !g.every((x) => Number.isInteger(x) && x > 0)) {
          fail('chain.lengthGrid 必须是 [步长, 偏移] 两个正整数（合法采样帧数 = 步长*k + 偏移）')
        }
      }
      for (const p of [c.indexParam || 'context_clip_index', c.saveIndexParam || 'save_clip_index']) {
        if (!m.params || !m.params[p]) fail(`chain 需要 params.${p}（把链序号注入到 Load/Save 节点）`)
      }
    }
  }

  if (m.output !== undefined) {
    if (typeof m.output !== 'object' || Array.isArray(m.output)) fail('output 必须是对象')
    else if (m.output.mediaType && !MEDIA_TYPES.includes(m.output.mediaType)) fail('output.mediaType 非法')
  }

  // assets
  const assetKeys = new Set()
  if (m.assets !== undefined) {
    if (typeof m.assets !== 'object' || Array.isArray(m.assets)) fail('assets 必须是对象')
    else {
      for (const [key, a] of Object.entries(m.assets)) {
        assetKeys.add(key)
        if (!a || typeof a !== 'object' || Array.isArray(a)) { fail(`assets.${key} 必须是对象`); continue }
        if (typeof a.default !== 'string' || !a.default) fail(`assets.${key}.default 必须是非空字符串`)
        if (a.kind && !ASSET_KINDS.includes(a.kind)) fail(`assets.${key}.kind 非法`)
        if (a.env !== undefined && typeof a.env !== 'string') fail(`assets.${key}.env 必须是字符串`)
      }
    }
  }

  // graph
  if (typeof m.graph !== 'object' || Array.isArray(m.graph) || !m.graph) {
    fail('graph 必须是 {nodeId: {...}} 对象')
  } else {
    const nodeIds = new Set(Object.keys(m.graph))
    if (!nodeIds.size) fail('graph 不能为空')
    for (const [id, node] of Object.entries(m.graph)) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) { fail(`graph.${id} 必须是节点对象`); continue }
      if (typeof node.class_type !== 'string' || !node.class_type) fail(`graph.${id}.class_type 缺失`)
      if (node.inputs !== undefined && (typeof node.inputs !== 'object' || Array.isArray(node.inputs))) {
        fail(`graph.${id}.inputs 必须是对象`)
      }
      // 连线引用完整性：["id", idx] 里的 id 必须存在（$model 哨兵除外）
      if (node.inputs && typeof node.inputs === 'object') {
        for (const v of Object.values(node.inputs)) {
          if (Array.isArray(v) && v.length >= 1 && typeof v[0] === 'string' && v[0] !== '$model' && !nodeIds.has(v[0])) {
            fail(`graph.${id} 引用了不存在的节点 "${v[0]}"`)
          }
        }
      }
    }
    // $assets.* 引用必须落在 assets 里
    const assetRefs = new Set()
    for (const node of Object.values(m.graph)) {
      walkGraphStrings(node.inputs, (s) => {
        for (const mch of s.matchAll(/\$assets\.([A-Za-z0-9_]+)/g)) assetRefs.add(mch[1])
      })
    }
    for (const k of assetRefs) if (!assetKeys.has(k)) fail(`graph 引用未声明的资产 "$assets.${k}"`)
    // 使用 $model 哨兵时需 modelNode（缺省 '1'）
    let usesModel = false
    for (const node of Object.values(m.graph)) {
      walkGraphStrings(node.inputs, (s) => { if (s === '$model' || (Array.isArray(s) && s[0] === '$model')) usesModel = true })
      for (const v of Object.values(node.inputs || {})) {
        if (Array.isArray(v) && v[0] === '$model') usesModel = true
      }
    }
    if (usesModel && m.modelNode !== undefined && typeof m.modelNode !== 'string') fail('modelNode 必须是节点 id 字符串')
  }

  // params（注入点）：目标节点必须在图里——见下面 to.node 的存在性检查
  const graphNodeIds = m.graph && typeof m.graph === 'object' && !Array.isArray(m.graph)
    ? new Set(Object.keys(m.graph))
    : null
  if (typeof m.params !== 'object' || Array.isArray(m.params)) {
    fail('params 必须是对象')
  } else {
    for (const [name, p] of Object.entries(m.params)) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) { fail(`params.${name} 必须是对象`); continue }
      if (!INJECT_KINDS.includes(p.inject)) { fail(`params.${name}.inject 非法（${p.inject}）`); continue }
      if (p.inject === 'image' || p.inject === 'audio' || p.inject === 'video') {
        if (!['field', 'node'].includes(p.via)) fail(`params.${name}.via 非法（${p.inject} 需 field|node）`)
        if (p.max !== undefined && (!Number.isInteger(p.max) || p.max < 1)) fail(`params.${name}.max 非法`)
        if (p.preprocess !== undefined && !Array.isArray(p.preprocess)) fail(`params.${name}.preprocess 必须是数组`)
        // 加载器节点上的输入字段名（LoadImage → image / LoadAudio → audio / LoadVideo → file）。缺省按节点类型推导。
        if (p.input !== undefined && (typeof p.input !== 'string' || !p.input)) fail(`params.${name}.input 必须是非空字符串`)
      }
      const tos = Array.isArray(p.to) ? p.to : (p.to ? [p.to] : [])
      if (!tos.length) { fail(`params.${name}.to 缺失`); continue }
      for (const t of tos) {
        if (!t || typeof t !== 'object' || typeof t.node !== 'string' || typeof t.field !== 'string') {
          fail(`params.${name}.to 需含 {node, field}`)
          continue
        }
        // 注入目标必须在图里：否则要到渲染期 setField 才抛「注入目标节点不存在」，
        // 而那时已经排过队/占过 GPU（2026-11 统一契约时补上的加载期护栏）。
        if (graphNodeIds && !graphNodeIds.has(t.node)) {
          fail(`params.${name}.to.node "${t.node}" 不在 graph 里（注入会到渲染期才抛错）`)
        }
      }
    }
  }

  // modes
  if (m.modes !== undefined) {
    if (typeof m.modes !== 'object' || Array.isArray(m.modes)) fail('modes 必须是对象')
    else {
      for (const [mn, mc] of Object.entries(m.modes)) {
        if (!mc || typeof mc !== 'object' || Array.isArray(mc)) { fail(`modes.${mn} 必须是对象`); continue }
        if (mc.steps !== undefined && (!Number.isInteger(mc.steps) || mc.steps < 1)) fail(`modes.${mn}.steps 非法`)
        // 档位级长边（图片/视频共用）：32 对齐，否则 computeManifestSize 会推出非对齐尺寸
        if (mc.longSide !== undefined && (!Number.isInteger(mc.longSide) || mc.longSide <= 0 || mc.longSide % 32 !== 0)) {
          fail(`modes.${mn}.longSide 必须是 32 的倍数的正整数（实际 ${mc.longSide}）`)
        }
        // 档位级参考图预算（i2i）：总像素预算，正整数
        if (mc.referencePixels !== undefined && (!Number.isInteger(mc.referencePixels) || mc.referencePixels <= 0)) {
          fail(`modes.${mn}.referencePixels 必须是正整数像素预算（实际 ${mc.referencePixels}）`)
        }
        // 档位级默认面积（契约 v2）：档位只表达取舍，面积是独立的输出意图。
        // 有 area 的清单按「面积守恒」反解（16:9 下等于历史 longSide 的参考画幅，其它比例同面积）。
        if (mc.area !== undefined && (!Number.isInteger(mc.area) || mc.area <= 0)) {
          fail(`modes.${mn}.area 必须是正整数像素面积（实际 ${mc.area}）`)
        }
        if (mc.loras !== undefined) {
          if (!Array.isArray(mc.loras)) fail(`modes.${mn}.loras 必须是数组`)
          else for (const l of mc.loras) {
            if (!l || typeof l !== 'object' || typeof l.asset !== 'string' || !assetKeys.has(l.asset)) {
              fail(`modes.${mn}.loras 引用了未声明的资产 "${l && l.asset}"`)
            }
          }
        }
      }
    }
  }

  // 分辨率声明（图片与视频统一走这一套，见 docs/unified-tier-tool-design.md §3.4，
  // 图片的面积语义见 docs/analysis/image-tier-resolution-contract.md §3）：
  //   policy='aspect-ratio' 交付 = 画布 aspectRatio × 目标面积/本档长边（longSide），显式 width/height 可覆盖；
  //   policy='follow-input' i2i 输出跟随第一张参考图（尺寸由参考图预算决定，画布比例不生效）；
  //   policy='explicit'     只认显式宽高与 default（旧清单兼容）。
  // longSide 必须 32 对齐——否则「画布比例 × 长边」推出来的另一条边会跟着不对齐。
  if (m.resolution !== undefined) {
    const r = m.resolution
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail('resolution 必须是对象')
    else {
      if (r.policy !== undefined && !['explicit', 'aspect-ratio', 'follow-input'].includes(String(r.policy))) {
        fail(`resolution.policy 只能是 explicit | aspect-ratio | follow-input（实际 "${r.policy}"）`)
      }
      if (r.longSide !== undefined && (!Number.isInteger(r.longSide) || r.longSide <= 0 || r.longSide % 32 !== 0)) {
        fail(`resolution.longSide 必须是 32 的倍数的正整数（实际 ${r.longSide}）`)
      }
      // 分辨率级默认面积（契约 v2，可选）：档位没有 area 时的回退目标面积（像素）。
      if (r.area !== undefined && (!Number.isInteger(r.area) || r.area <= 0)) {
        fail(`resolution.area 必须是正整数像素面积（实际 ${r.area}）`)
      }
      // 实现固有面积区间（契约 v2）：夹取推导尺寸用；preferredArea 只用于展示/建议，不参与夹取。
      if (r.native !== undefined) {
        const n = r.native
        if (!n || typeof n !== 'object' || Array.isArray(n)) {
          fail('resolution.native 必须是对象 { minArea?, maxArea?, preferredArea? }')
        } else {
          for (const k of ['minArea', 'maxArea', 'preferredArea']) {
            if (n[k] === undefined) continue
            if (!Number.isInteger(n[k]) || n[k] <= 0) {
              fail(`resolution.native.${k} 必须是正整数像素面积（实际 ${n[k]}）`)
            }
          }
          if (Number.isInteger(n.minArea) && Number.isInteger(n.maxArea) && n.minArea > n.maxArea) {
            fail(`resolution.native.minArea 不能大于 maxArea（${n.minArea} > ${n.maxArea}）`)
          }
        }
      }
      if (r.snap !== undefined && (!Number.isInteger(r.snap) || r.snap <= 0)) fail('resolution.snap 必须是正整数')
      const pairOk = (v) => Array.isArray(v) && v.length === 2 && v.every((x) => Number.isInteger(x) && x > 0)
      if (r.default !== undefined) {
        if (Array.isArray(r.default)) {
          if (!pairOk(r.default)) fail('resolution.default 必须是 [宽, 高] 两个正整数')
        } else if (r.default && typeof r.default === 'object') {
          for (const [k, v] of Object.entries(r.default)) {
            if (!pairOk(v)) fail(`resolution.default.${k} 必须是 [宽, 高] 两个正整数`)
          }
        } else {
          fail('resolution.default 必须是 [宽, 高] 或 { 档位: [宽, 高] } 对象')
        }
      }
    }
  }

  // 分辨率声明：两阶段实现（首遍采样 → 放大/精修 → 交付）的尺寸契约，**两种形态**：
  //
  //   ① 图锁定（`graph: [w,h]`，如 hires）——首遍尺寸是图结构的一部分（放大倍率写在图内节点上），
  //      显式 width/height 与画布 aspectRatio **都不得覆盖**；交付尺寸 = graph × scale。
  //   ② 只锁倍率（只有 `scale`，如学习式 2K 族）——首遍尺寸**不锁**：按「显式 width/height →
  //      画布 aspectRatio × 档位长边 → resolution.default」正常推导；交付尺寸 = 首遍 × scale。
  //      用于「放大器与首遍尺寸无关」的实现：图内目标尺寸由算术模板跟着首遍走
  //      （node 17 写 `"${width * 2}"`），所以天然支持任意画幅比例。
  //
  // 共同点：**交付尺寸一律 = 首遍 × scale**，由 manifestDeliverySize() 推出；两种形态都由
  // resolutionLockWarning() 显式回报（不静默）。至少要声明 graph / scale 之一，否则字段无语义。
  if (m.resolutionLock !== undefined) {
    const l = m.resolutionLock
    if (!l || typeof l !== 'object' || Array.isArray(l)) fail('resolutionLock 必须是对象')
    else {
      const g = l.graph
      if (g !== undefined && (!Array.isArray(g) || g.length !== 2 || !g.every((x) => Number.isInteger(x) && x > 0))) {
        fail('resolutionLock.graph 必须是 [宽, 高] 两个正整数（省略 = 不锁首遍，只按 scale 声明交付倍率）')
      }
      if (l.scale !== undefined && (!Number.isFinite(l.scale) || l.scale <= 0)) {
        fail('resolutionLock.scale 必须是正数（交付尺寸 = 首遍 × scale）')
      }
      if (g === undefined && l.scale === undefined) {
        fail('resolutionLock 至少要声明 graph 或 scale 之一（只有 note 没有语义）')
      }
      if (l.note !== undefined && typeof l.note !== 'string') fail('resolutionLock.note 必须是字符串')
    }
  }

  // 按画幅比例的建议帧数上限（**只声明、不强制**：渲染不会被拦，供 UI/文档/排障提示）。
  // 存在意义：同一实现在某些比例下显存余量很小（如两阶段放大族 1:1 的交付像素是 16:9 的 1.78 倍），
  // 用一个结构化字段把「这个比例别跑太长」记下来，而不是只写在 note 的散文里。
  // 这里只做形状校验：比例键写错（如 "1x1" 之外的拼法）会让声明被静默忽略，所以必须 fail-closed。
  if (m.constraints?.maxDurationFramesByRatio !== undefined) {
    const cap = m.constraints.maxDurationFramesByRatio
    if (!cap || typeof cap !== 'object' || Array.isArray(cap)) {
      fail('constraints.maxDurationFramesByRatio 必须是 { 比例: 帧数 } 对象（只声明不强制）')
    } else {
      for (const [k, v] of Object.entries(cap)) {
        if (!/^\d+\s*[:/x]\s*\d+$/.test(String(k).trim())) {
          fail(`constraints.maxDurationFramesByRatio 的键 "${k}" 不是画幅比例（形如 "1:1" / "9:16"）——写错会被静默忽略`)
        }
        if (!Number.isInteger(v) || v < 1) {
          fail(`constraints.maxDurationFramesByRatio["${k}"] 必须是正整数帧数`)
        }
      }
    }
  }

  // 视频超分（capability=video.upscale）的结构声明。**尺寸来源有两种形态**，清单必须说清是哪一种：
  //
  //   sizing='factor'      交付 = 源视频尺寸 × factor。像素空间逐帧 CNN 的形态（RealESRGAN 系），
  //                        倍率写在权重里，图里靠 factor 声明；`target_width` 只能事后收敛（超出倍率=插值）。
  //   sizing='short-side'  交付由实现的**目标短边**推出（扩散/恢复类模型的形态，如 SeedVR2 的 `resolution`）。
  //                        倍率是**推导出来的**，所以**不得**再声明 factor（写死会与实际交付悄悄不符），
  //                        且必须声明 `params.out_short_side`——runner 把解析出的短边注入实现，
  //                        这样 `target_width` 是**让模型按目标渲染**，而不是先渲染再降采样。
  //
  // 分块归属同理要声明：逐帧独立的实现（chunking='caller'）随便切；自带跨帧时间先验的实现
  // （chunking='internal'，如 SeedVR2 的 4n+1 batch / temporal_overlap）被外层切开会在它的时间窗上
  // 再加一道硬切 ⇒ runner 不自动分块，把显存交给它自己管。
  //
  // 与 resolutionLock 仍然互斥：那里的尺寸来源是「图结构 / 档位 × 画布比例」，这里的尺寸**跟着输入视频走**。
  if (m.upscale !== undefined) {
    const u = m.upscale
    if (!u || typeof u !== 'object' || Array.isArray(u)) fail('upscale 必须是对象')
    else {
      const sizing = u.sizing === undefined ? 'factor' : String(u.sizing)
      if (!UPSCALE_SIZINGS.includes(sizing)) {
        fail(`upscale.sizing 只能是 ${UPSCALE_SIZINGS.join(' | ')}（实际 "${u.sizing}"）`)
      }
      if (sizing === 'factor') {
        if (!Number.isFinite(u.factor) || u.factor <= 0) fail('upscale.factor 必须是正数（交付尺寸 = 源尺寸 × factor）')
      } else {
        if (u.factor !== undefined) {
          fail('upscale.sizing="short-side" 时不应声明 factor（倍率由短边推导，写死会与实际交付不符）')
        }
        if (!Number.isInteger(u.shortSide) || u.shortSide <= 0) {
          fail('upscale.sizing="short-side" 必须声明 upscale.shortSide（目标短边像素，正整数）')
        }
        if (u.maxEdge !== undefined && (!Number.isInteger(u.maxEdge) || u.maxEdge < 0)) {
          fail('upscale.maxEdge 必须是非负整数（0 = 不限；仅 sizing="short-side" 有意义）')
        }
      }
      if (u.align !== undefined && (!Number.isInteger(u.align) || u.align <= 0)) {
        fail('upscale.align 必须是正整数（交付尺寸按它对齐，缺省 32）')
      }
      if (u.chunking !== undefined && !UPSCALE_CHUNKINGS.includes(String(u.chunking))) {
        fail(`upscale.chunking 只能是 ${UPSCALE_CHUNKINGS.join(' | ')}（实际 "${u.chunking}"）`)
      }
      if (u.note !== undefined && typeof u.note !== 'string') fail('upscale.note 必须是字符串')
    }
  }
  // 超分能力必须声明尺寸来源（否则 runner 无从知道交付多大），且不应同时声明 resolutionLock
  // （两者的尺寸语义互斥：一个锁图分辨率、一个跟着输入走）
  // 视频补帧（capability=video.interpolate）的结构声明：倍率范围 / 帧数规则 / 音频策略。
  // 契约见 docs/video-interpolate.md；runner 只认这些声明，不认模型名。
  if (m.interpolate !== undefined) {
    const it = m.interpolate
    if (!it || typeof it !== 'object' || Array.isArray(it)) fail('interpolate 必须是对象')
    else {
      const min = it.minMultiplier ?? 2
      const max = it.maxMultiplier ?? 16
      if (it.mode !== undefined && !['param', 'fixed'].includes(it.mode)) fail('interpolate.mode 只能是 param | fixed')
      if (!Number.isInteger(min) || min < 2) fail('interpolate.minMultiplier 必须是 ≥2 的整数')
      if (!Number.isInteger(max) || max < min) fail('interpolate.maxMultiplier 必须是 ≥ minMultiplier 的整数')
      if (it.mode === 'fixed' && !Number.isInteger(it.multiplier)) fail('interpolate.mode="fixed" 必须声明整数 interpolate.multiplier')
      if (it.defaultMultiplier !== undefined && (!Number.isInteger(it.defaultMultiplier) || it.defaultMultiplier < min || it.defaultMultiplier > max)) {
        fail('interpolate.defaultMultiplier 必须是 [minMultiplier, maxMultiplier] 内的整数')
      }
      if (it.outRule !== undefined && it.outRule !== 'n-minus-1-times-m-plus-1') {
        fail('interpolate.outRule 目前只支持 "n-minus-1-times-m-plus-1"')
      }
      if (it.audio !== undefined && it.audio !== 'passthrough') fail('interpolate.audio 目前只支持 "passthrough"')
      if (it.note !== undefined && typeof it.note !== 'string') fail('interpolate.note 必须是字符串')
    }
  }
  if (m.capability === 'video.interpolate') {
    if (m.interpolate === undefined) fail('capability=video.interpolate 的清单必须声明 interpolate 块（倍率范围 / 帧数规则 / 音频策略）')
    if (m.resolutionLock !== undefined) fail('capability=video.interpolate 的清单不应声明 resolutionLock（补帧只改时间轴，不改分辨率）')
    for (const p of ['source_video', 'multiplier', 'out_fps', 'prefix']) {
      if (!m.params?.[p]) fail(`capability=video.interpolate 的清单必须声明 params.${p}`)
    }
  }

  if (m.capability === 'video.upscale') {
    if (m.upscale === undefined) {
      fail('capability=video.upscale 的清单必须声明 upscale.factor（或 upscale.sizing="short-side" + upscale.shortSide）')
    }
    if (m.refine !== undefined) fail('capability=video.upscale 的清单不应声明 refine 块（请迁移到 capability=video.refine）')
    if (m.regenerate !== undefined) fail('capability=video.upscale 的清单不应声明 regenerate 块（尺寸语义相反：尺寸不来自源片）')
    if (m.resolutionLock !== undefined) fail('capability=video.upscale 的清单不应声明 resolutionLock（尺寸跟着输入视频走）')
    // 短边驱动的实现必须留出注入点：没有它，runner 解析出的尺寸落不到模型上，
    // 交付尺寸会与画布记录的 width/height 悄悄不一致（拼接一致性判据接着错）。
    if (m.upscale && m.upscale.sizing === 'short-side' && !m.params?.out_short_side) {
      fail('upscale.sizing="short-side" 的清单必须声明 params.out_short_side（把解析出的短边注入实现，否则 target_width 落不到模型上）')
    }
  }

  // 视频精修（capability=video.refine）：统一契约的**唯一新写法**。
  //
  // 三个正交维度必须分开声明（见 docs/unified-refine-contract.md §2.3）：
  //   output.sizing  factor | target | grid  —— 「尺寸从哪来」
  //   redraw         true | false            —— 「会不会重画内容」
  //   chunking       caller | internal       —— 「显存归谁管」
  // 混在一起写会让「换清单」变成「换语义」，这是统一契约要消除的东西。
  //
  // 与旧块（upscale / regenerate）**双向互斥**：`video.refine` 清单不得再声明旧块，
  // 旧能力清单也不得声明 `refine`（迁移期两套并存，但一份清单只能属于一套）。
  const isPair = (v) => Array.isArray(v) && v.length === 2 && v.every((x) => Number.isInteger(x) && x > 0)
  if (m.refine !== undefined) {
    const r = m.refine
    if (m.capability !== 'video.refine') {
      fail('refine 块只允许出现在 capability=video.refine 的清单里（旧能力请继续用 upscale / regenerate 块）')
    }
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail('refine 必须是对象')
    else {
      if (r.input !== undefined) {
        if (!r.input || typeof r.input !== 'object' || Array.isArray(r.input)) fail('refine.input 必须是对象')
        else if (r.input.accepts !== undefined) {
          if (!Array.isArray(r.input.accepts) || !r.input.accepts.length) fail('refine.input.accepts 必须是非空数组（video | latent）')
          else for (const k of r.input.accepts) {
            if (!REFINE_INPUTS.includes(String(k))) fail(`refine.input.accepts 含未知入口 "${k}"（只能 ${REFINE_INPUTS.join(' | ')}）`)
          }
        }
      }
      if (r.redraw !== undefined && typeof r.redraw !== 'boolean') fail('refine.redraw 必须是布尔值')
      if (r.prompt !== undefined) {
        if (!r.prompt || typeof r.prompt !== 'object' || Array.isArray(r.prompt)) fail('refine.prompt 必须是对象')
        else if (r.prompt.required !== undefined && typeof r.prompt.required !== 'boolean') {
          fail('refine.prompt.required 必须是布尔值')
        }
      }
      const out = r.output
      if (!out || typeof out !== 'object' || Array.isArray(out)) fail('refine.output 必须是对象')
      else {
        const sizing = out.sizing === undefined ? 'factor' : String(out.sizing)
        if (!REFINE_SIZINGS.includes(sizing)) fail(`refine.output.sizing 只能是 ${REFINE_SIZINGS.join(' | ')}（实际 "${out.sizing}"）`)
        if (out.factor !== undefined && (!Number.isFinite(out.factor) || out.factor <= 0)) fail('refine.output.factor 必须是正数')
        if (sizing === 'factor' && !(Number(out.factor) > 0)) fail('refine.output.sizing="factor" 必须声明 factor > 0')
        if (sizing === 'target' && out.factor !== undefined) fail('refine.output.sizing="target" 不应声明 factor（倍率由目标推导）')
        if (out.align !== undefined) {
          if (!Number.isInteger(out.align) || out.align <= 0) fail('refine.output.align 必须是正整数')
          else if (REFINE_ALIGN % out.align !== 0) fail(`refine.output.align 必须整除统一交付网格 ${REFINE_ALIGN}（实际 ${out.align}）`)
        }
        if (out.maxEdge !== undefined && (!Number.isInteger(out.maxEdge) || out.maxEdge < 0)) {
          fail('refine.output.maxEdge 必须是非负整数（0 = 不限）')
        }
        if (out.crop !== undefined && !REFINE_CROPS.includes(String(out.crop))) {
          fail(`refine.output.crop 只能是 ${REFINE_CROPS.join(' | ')}（实际 "${out.crop}"）`)
        }
        if (out.shortSideOnly !== undefined && typeof out.shortSideOnly !== 'boolean') fail('refine.output.shortSideOnly 必须是布尔值')
        if (sizing === 'grid') {
          if (!out.grids || typeof out.grids !== 'object' || Array.isArray(out.grids) || !Object.keys(out.grids).length) {
            fail('refine.output.sizing="grid" 必须声明非空 output.grids（命名网格表）')
          } else {
            for (const [name, g] of Object.entries(out.grids)) {
              if (!g || typeof g !== 'object' || Array.isArray(g)) { fail(`refine.output.grids.${name} 必须是对象`); continue }
              for (const key of ['graph', 'delivery']) {
                if (!isPair(g[key])) { fail(`refine.output.grids.${name}.${key} 必须是 [宽, 高] 两个正整数`); continue }
                if (key === 'graph' && g[key].some((x) => x % REFINE_ALIGN !== 0)) {
                  fail(`refine.output.grids.${name}.graph 必须按 ${REFINE_ALIGN} 对齐（实际 ${g[key].join('×')}）`)
                }
              }
              if (isPair(g.graph) && isPair(g.delivery) && (g.delivery[0] > g.graph[0] || g.delivery[1] > g.graph[1])) {
                fail(`refine.output.grids.${name}.delivery 不能大于 graph（交付是裁切后的尺寸）`)
              }
            }
          }
        } else if (out.grids !== undefined) {
          fail('只有 sizing="grid" 才声明 refine.output.grids')
        }
        if (out.default !== undefined) {
          if (!out.default || typeof out.default !== 'object' || Array.isArray(out.default)) fail('refine.output.default 必须是对象')
          else {
            const d = out.default
            const given = ['factor', 'shortSide', 'grid'].filter((k) => d[k] !== undefined)
            if (given.length !== 1) fail('refine.output.default 必须且只能含 factor / shortSide / grid 之一')
            if (d.factor !== undefined && (!Number.isFinite(d.factor) || d.factor <= 0)) fail('refine.output.default.factor 必须是正数')
            if (d.shortSide !== undefined && (!Number.isInteger(d.shortSide) || d.shortSide <= 0)) fail('refine.output.default.shortSide 必须是正整数')
            if (d.grid !== undefined && (sizing !== 'grid' || !out.grids || !out.grids[d.grid])) {
              fail('refine.output.default.grid 必须是 grids 里的名字（且 sizing="grid"）')
            }
          }
        }
      }
      if (r.temporal !== undefined) {
        const t = r.temporal
        if (!t || typeof t !== 'object' || Array.isArray(t)) fail('refine.temporal 必须是对象')
        else {
          if (t.fps !== undefined && (!Number.isFinite(t.fps) || t.fps <= 0)) fail('refine.temporal.fps 必须是正数')
          if (t.fpsTolerance !== undefined && (!Number.isFinite(t.fpsTolerance) || t.fpsTolerance < 0)) fail('refine.temporal.fpsTolerance 必须是非负数')
          for (const k of ['minFrames', 'maxFrames']) {
            if (t[k] !== undefined && (!Number.isInteger(t[k]) || t[k] < 1)) fail(`refine.temporal.${k} 必须是正整数帧数`)
          }
          if (Number.isInteger(t.minFrames) && Number.isInteger(t.maxFrames) && t.minFrames > t.maxFrames) {
            fail('refine.temporal.minFrames 不能大于 maxFrames')
          }
        }
      }
      if (r.chunking !== undefined && !REFINE_CHUNKINGS.includes(String(r.chunking))) {
        fail(`refine.chunking 只能是 ${REFINE_CHUNKINGS.join(' | ')}（实际 "${r.chunking}"）`)
      }
      if (r.audio !== undefined && String(r.audio) !== 'passthrough') fail('refine.audio 目前只支持 passthrough（音轨从不经过模型）')
      if (r.note !== undefined && typeof r.note !== 'string') fail('refine.note 必须是字符串')
    }
  }

  // 视频重生成（capability=video.regenerate）的结构声明。
  //
  // 与 upscale 相反：这里的交付尺寸**不来自源片**，而是清单声明的**固定目标网格**
  // （重生成模型在固定分辨率上训练；让调用方随便给宽高就会跑到分布外）。目标网格分两半：
  //   graph     图内实际渲染的网格（32 对齐；1080p 要 1088、4K 要 2176，因为 1080/2160 不是 32 的倍数）
  //   delivery  裁切后的交付尺寸（1088 → 1080、2176 → 2160）；竖屏由 runner 自动翻转
  // 源片的比例只决定方向，不决定像素量 —— 这正是它不能塞进 upscale 契约的原因（见 docs/video-regenerate.md §1）。
  //
  // 其余声明是**训练域护栏**（24fps / 帧数区间 / 必须有提示词）：跑在分布外时宁可直接报错，
  // 也不要产出一条"看起来像成品"的废片。runner 只照声明执行，不认模型名。
  if (m.regenerate !== undefined) {
    const r = m.regenerate
    const isPair = (v) => Array.isArray(v) && v.length === 2 && v.every((x) => Number.isInteger(x) && x > 0)
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail('regenerate 必须是对象')
    else {
      // 入口形态：video（默认，解码/重编码后进 VAE）或 latent（直接吃上游存下的 H3 latent，跳过像素往返）。
      // 两种形态的注入点不同：video 要 params.source_video，latent 要 params.latent_file。
      if (r.input !== undefined && !['video', 'latent'].includes(String(r.input))) {
        fail(`regenerate.input 只能是 video | latent（实际 "${r.input}"）`)
      }
      if (!r.targets || typeof r.targets !== 'object' || Array.isArray(r.targets)) {
        fail('regenerate.targets 必须是 { 名字: { graph:[w,h], delivery:[w,h] } } 对象')
      } else {
        const names = Object.keys(r.targets)
        if (!names.length) fail('regenerate.targets 至少要声明一个目标')
        for (const [name, t] of Object.entries(r.targets)) {
          if (!t || typeof t !== 'object' || Array.isArray(t)) { fail(`regenerate.targets.${name} 必须是对象`); continue }
          for (const key of ['graph', 'delivery']) {
            if (!isPair(t[key])) { fail(`regenerate.targets.${name}.${key} 必须是 [宽, 高] 两个正整数`); continue }
            // 只有**图内网格**必须 32 对齐（放大器/VAE 的下采样粒度）；delivery 是裁切后的交付尺寸，
            // 1080 / 2160 本来就不是 32 的倍数（裁回标准分辨率正是图内多渲染 8/16 行的原因）。
            if (key === 'graph' && t[key].some((x) => x % 32 !== 0)) {
              fail(`regenerate.targets.${name}.graph 的宽高必须按 32 对齐（实际 ${t[key].join('×')}）`)
            }
          }
          if (isPair(t.graph) && isPair(t.delivery) && (t.delivery[0] > t.graph[0] || t.delivery[1] > t.graph[1])) {
            fail(`regenerate.targets.${name}.delivery 不能大于 graph（交付是裁切后的尺寸）`)
          }
        }
        if (r.default !== undefined && (typeof r.default !== 'string' || !names.includes(r.default))) {
          fail(`regenerate.default 必须是 targets 里的一个名字（实际 "${r.default}"）`)
        }
      }
      if (r.inputFps !== undefined && (!Number.isFinite(r.inputFps) || r.inputFps <= 0)) fail('regenerate.inputFps 必须是正数（该实现训练时的帧率）')
      if (r.fpsTolerance !== undefined && (!Number.isFinite(r.fpsTolerance) || r.fpsTolerance < 0)) fail('regenerate.fpsTolerance 必须是非负数')
      for (const key of ['minFrames', 'maxFrames']) {
        if (r[key] !== undefined && (!Number.isInteger(r[key]) || r[key] < 1)) fail(`regenerate.${key} 必须是正整数帧数`)
      }
      if (Number.isInteger(r.minFrames) && Number.isInteger(r.maxFrames) && r.minFrames > r.maxFrames) {
        fail('regenerate.minFrames 不能大于 maxFrames')
      }
      if (r.requiresPrompt !== undefined && typeof r.requiresPrompt !== 'boolean') fail('regenerate.requiresPrompt 必须是布尔值')
      if (r.note !== undefined && typeof r.note !== 'string') fail('regenerate.note 必须是字符串')
    }
  }

  if (m.capability === 'video.regenerate') {
    if (m.regenerate === undefined) fail('capability=video.regenerate 的清单必须声明 regenerate 块（目标网格 / 训练域护栏）')
    if (m.refine !== undefined) fail('capability=video.regenerate 的清单不应声明 refine 块（请迁移到 capability=video.refine）')
    if (m.upscale !== undefined) fail('capability=video.regenerate 的清单不应声明 upscale 块（尺寸语义与超分相反：不来自源片）')
    if (m.resolutionLock !== undefined) fail('capability=video.regenerate 的清单不应声明 resolutionLock（尺寸由目标网格声明）')
    // 注入点必须齐全（按入口形态）：video ⇒ 源视频；latent ⇒ latent 文件。两者都要提示词与图内目标尺寸。
    // 缺任何一个，runner 解析出的值都落不到模型上。
    const inputKind = m.regenerate?.input === 'latent' ? 'latent' : 'video'
    const sizeParams = ['prompt', 'width', 'height']
    const entryParam = inputKind === 'latent' ? 'latent_file' : 'source_video'
    for (const p of [entryParam, ...sizeParams]) {
      if (!m.params?.[p]) fail(`capability=video.regenerate 的清单（input=${inputKind}）必须声明 params.${p}`)
    }
  }

  // 视频精修：块既然必填，注入点也必须齐全——跑在分布外的「参数被静默丢弃」比报错更贵。
  if (m.capability === 'video.refine') {
    if (m.refine === undefined) fail('capability=video.refine 的清单必须声明 refine 块')
    if (m.upscale !== undefined) fail('capability=video.refine 的清单不应声明旧块 upscale（请归一化到 refine.output.sizing）')
    if (m.regenerate !== undefined) fail('capability=video.refine 的清单不应声明旧块 regenerate（请归一化到 refine.output.sizing="grid"）')
    if (m.resolutionLock !== undefined) fail('capability=video.refine 的清单不应声明 resolutionLock（尺寸由 target 驱动）')
    const r = m.refine || {}
    const out = r.output || {}
    const sizing = out.sizing === undefined ? 'factor' : String(out.sizing)
    const need = (key, why) => {
      if (!m.params || !m.params[key]) fail(`capability=video.refine 的清单必须声明 params.${key}（${why}）`)
    }
    const accepts = Array.isArray(r.input?.accepts) && r.input.accepts.length ? r.input.accepts.map(String) : ['video']
    if (accepts.includes('video')) need('source_video', '视频入口：上传后的源片文件名')
    if (accepts.includes('latent')) need('latent_file', 'latent 入口：服务端 draft latent 文件名')
    // factor / target / grid 都要把「渲染尺寸」注入实现（grid 的渲染尺寸 = 图内网格）
    if (out.shortSideOnly === true) {
      // 短边形态只吃短边，另一边由实现按比例推 ⇒ 不需要 out_width / out_height
      need('out_short_side', '短边形态要把已对齐的短边回注实现')
    } else {
      need('out_width', '把解析出的渲染宽度落到图上')
      need('out_height', '把解析出的渲染高度落到图上')
    }
    if (String(out.crop || 'none') === 'graph') {
      for (const k of ['crop_x', 'crop_y', 'crop_w', 'crop_h']) need(k, 'cover 要注入居中裁切矩形（ImageCrop 没有全画面默认值）')
    }
    if (r.prompt && r.prompt.required === true) need('prompt', '重画是条件生成，缺 prompt 等于让它自由发挥')
    if (sizing === 'grid' && r.redraw !== true) {
      // grid 不是「必须重画」，但 grid 实现通常是扩散精修；不拦，只提示这是非常规组合
      // （保留给未来「固定网格的纯像素放大」实现）
    }
  }

  // constraints
  if (m.constraints !== undefined && (typeof m.constraints !== 'object' || Array.isArray(m.constraints))) {
    fail('constraints 必须是对象')
  }

  return { ok: errors.length === 0, errors }
}

// ---------------------------------------------------------------------------
// 资产解析
// ---------------------------------------------------------------------------

/** 解析资产文件名：env > assetOverrides > default。返回 {<key>: filename}。 */
export function resolveAssets(m, assetOverrides = {}) {
  const out = {}
  for (const [key, a] of Object.entries(m.assets || {})) {
    let v = a && typeof a.default === 'string' ? a.default : ''
    if (assetOverrides && assetOverrides[key] !== undefined && assetOverrides[key] !== '') v = assetOverrides[key]
    if (a && a.env && process.env[a.env]) v = process.env[a.env]
    out[key] = v
  }
  return out
}

// ---------------------------------------------------------------------------
// 图编译（注入引擎）
// ---------------------------------------------------------------------------

function setField(graph, nodeId, field, value) {
  const node = graph[nodeId]
  if (!node) throw new Error(`注入目标节点不存在: ${nodeId}`)
  if (!node.inputs || typeof node.inputs !== 'object') node.inputs = {}
  node.inputs[field] = value
}

/**
 * 替换 "${name}" 模板（引用 job 标量，用于 preprocess 等）。整串精确匹配时保留原类型（数字不转字符串）。
 *
 * 支持 `+ - * / ()` 与数字常量的**纯算术**组合（如 `${seed + 1000000}`）：两阶段实现需要「二遍 seed
 * 必须不同于首遍」——同 seed 会把二遍退化成重放首遍的高噪声步，二遍就白跑了。这里只做算术，
 * 不求值任意表达式（不用 eval）。
 *
 * 算术在**整串**与**内嵌**两种形态下都成立：内嵌用于「字段名本身要带序号」的场景——例如
 * Qwen-Image 2.1 的参考图槽位叫 `images.image_1…image_16`（1 起），而 refs 循环给的是 0 起的 `${i}`，
 * 于是字段写 `"images.image_${i+1}"`。内嵌形态下值一定是字符串（字段名/文件名），保留原类型只对整串有意义。
 */
const TEMPLATE_ARITH = /^[0-9+\-*/().\s]+$/
function evalTemplateArithmetic(expr, job) {
  const substituted = expr.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (k) => {
    const v = job[k]
    return Number.isFinite(Number(v)) ? String(Number(v)) : 'NaN'
  })
  if (!TEMPLATE_ARITH.test(substituted) || substituted.includes('NaN')) return null
  try {
    // eslint-disable-next-line no-new-func -- 输入已被上面的字符白名单限制为纯算术
    const out = Function(`"use strict";return (${substituted})`)()
    return Number.isFinite(out) ? out : null
  } catch { return null }
}

function resolveTemplate(v, job) {
  if (typeof v === 'string') {
    const exact = /^\$\{([A-Za-z0-9_]+)\}$/.exec(v)
    if (exact) return job[exact[1]] !== undefined ? job[exact[1]] : ''
    const arith = /^\$\{([^{}]+)\}$/.exec(v)
    if (arith) {
      const out = evalTemplateArithmetic(arith[1], job)
      if (out !== null) return out
      return ''
    }
    // 内嵌占位：标识符取 job 值（缺失 → 空串，保持旧行为），其余按**同一套白名单算术**求值，
    // 两者都不成立时原样保留（如 `${foo.bar}`）。
    return v.replace(/\$\{([^{}]+)\}/g, (full, expr) => {
      if (/^[A-Za-z0-9_]+$/.test(expr)) return job[expr] !== undefined ? String(job[expr]) : ''
      const out = evalTemplateArithmetic(expr, job)
      return out !== null ? String(out) : full
    })
  }
  if (Array.isArray(v)) return v.map((x) => resolveTemplate(x, job))
  if (v && typeof v === 'object') {
    const o = {}
    for (const [k, x] of Object.entries(v)) o[k] = resolveTemplate(x, job)
    return o
  }
  return v
}

/** 建「LoadImage / LoadAudio → preprocess 链」并返回末端节点 id。 */
function buildImageChain(graph, allocId, filename, p, job) {
  const loaderClass = p.node || 'LoadImage'
  // 加载器节点的输入字段：图片是 image、音频是 audio；显式 p.input 优先。
  const inputField = p.input || (loaderClass === 'LoadAudio' ? 'audio' : loaderClass === 'LoadVideo' ? 'file' : 'image')
  const nid = allocId()
  graph[nid] = { class_type: loaderClass, inputs: { [inputField]: filename } }
  let prev = nid
  for (const pre of p.preprocess || []) {
    const pid = allocId()
    const inputs = resolveTemplate(pre.inputs || {}, job)
    inputs[pre.imageInput || 'image'] = [prev, 0]
    graph[pid] = { class_type: pre.class_type, inputs }
    prev = pid
  }
  return prev
}

/** 解析 $model 哨兵：按 mode.loras 在基础模型节点后插 LoRA 链，再替换所有 ["$model", idx]。 */
function resolveModel(graph, allocId, m, modeCfg, assets) {
  // 无 $model 哨兵（图内已硬连线到具体模型节点）则无需处理，直接返回。
  let hasModelSentinel = false
  for (const node of Object.values(graph)) {
    for (const v of Object.values(node.inputs || {})) {
      if (Array.isArray(v) && v[0] === '$model') { hasModelSentinel = true; break }
    }
    if (hasModelSentinel) break
  }
  if (!hasModelSentinel) return null
  let cur = m.modelNode || '1'
  if (!graph[cur]) throw new Error(`modelNode "${cur}" 不在 graph 中`)
  for (const lora of modeCfg.loras || []) {
    const name = assets[lora.asset] || ''
    const nid = allocId()
    graph[nid] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: [cur, 0], lora_name: name, strength_model: lora.strength !== undefined ? lora.strength : 1.0 },
    }
    cur = nid
  }
  for (const node of Object.values(graph)) {
    for (const [k, v] of Object.entries(node.inputs || {})) {
      if (Array.isArray(v) && v[0] === '$model') node.inputs[k] = [cur, v[1] !== undefined ? v[1] : 0]
    }
  }
  return cur
}

/**
 * 把「一份清单 + 一份 job 输入」编译成 ComfyUI API 格式图。
 * job 字段与清单 params 的键名一致（prompt/width/height/length/seed/steps/guidance/fps/
 * refs[]/first_frame/last_frame/prefix），另有 job.mode、job.assetOverrides。
 */
export function buildGraphFromManifest(m, job = {}) {
  const v = validateManifest(m, m.id || 'manifest')
  if (!v.ok) throw new Error('manifest 校验失败: ' + v.errors.join('; '))

  const assets = resolveAssets(m, job.assetOverrides)
  const modeNames = Object.keys(m.modes || {})
  const mode = job.mode && m.modes && m.modes[job.mode] ? job.mode : (modeNames[0] || null)
  const modeCfg = mode ? (m.modes[mode] || {}) : {}

  const graph = JSON.parse(JSON.stringify(m.graph))
  const usedIds = new Set(Object.keys(graph))
  let dyn = 1000
  const allocId = () => {
    let id
    do { id = String(dyn++) } while (usedIds.has(id))
    usedIds.add(id)
    return id
  }

  // 1) 解析 $assets.<key> 字符串占位（深拷贝后，只处理字符串/数组元素）
  const replaceAssets = (x) => {
    if (typeof x === 'string') return x.replace(/\$assets\.([A-Za-z0-9_]+)/g, (full, k) => (assets[k] !== undefined ? assets[k] : full))
    if (Array.isArray(x)) return x.map(replaceAssets)
    if (x && typeof x === 'object') {
      const o = {}
      for (const [k, val] of Object.entries(x)) o[k] = replaceAssets(val)
      return o
    }
    return x
  }
  // 2) 渲染图内 `${...}` 模板（引用 job 标量，支持纯算术）。
  //    与 replaceAssets 分开两步：先把模型文件名换掉，再渲染模板——模板值本身可能来自 job
  //    （如两阶段实现的二遍 seed `${seed + 1000000}`），不能在第一步就被当成普通字符串放过。
  const renderTemplates = (x) => {
    if (typeof x === 'string') return /\$\{[^{}]*\}/.test(x) ? resolveTemplate(x, job) : x
    if (Array.isArray(x)) return x.map(renderTemplates)
    if (x && typeof x === 'object') {
      const o = {}
      for (const [k, val] of Object.entries(x)) o[k] = renderTemplates(val)
      return o
    }
    return x
  }
  for (const [id, node] of Object.entries(graph)) {
    graph[id] = renderTemplates({ class_type: node.class_type, inputs: replaceAssets(node.inputs || {}) })
  }

  // 2) 注入 params（scalar / image）
  for (const [name, p] of Object.entries(m.params || {})) {
    const raw = job[name]
    const value = (raw !== undefined && raw !== null && raw !== '') ? raw : (p.default !== undefined ? p.default : undefined)
    if (value === undefined) continue

    if (p.inject === 'scalar') {
      const tos = Array.isArray(p.to) ? p.to : [p.to]
      for (const t of tos) setField(graph, t.node, resolveTemplate(t.field, job), value)
    } else if (p.inject === 'video') {
      // 已上传视频的文件名字符串。
      // via=field：直接写进某个字段（如 LoadVideo.file）。
      // via=node：先建加载器（默认 LoadVideo），再按 preprocess 接链（H3 的 ref_videos 需要
      //           LoadVideo → GetVideoComponents，因为该输入是 IMAGE 帧序列而不是 VIDEO）。
      const videos = Array.isArray(value) ? value : [value]
      if (p.via === 'field') {
        for (let i = 0; i < videos.length; i++) {
          setField(graph, p.to.node, resolveTemplate(p.to.field, { ...job, i }), videos[i])
        }
      } else { // via 'node'
        for (let i = 0; i < videos.length; i++) {
          const outId = buildImageChain(graph, allocId, videos[i], p, job)
          setField(graph, p.to.node, resolveTemplate(p.to.field, { ...job, i }), [outId, 0])
        }
      }
    } else if (p.inject === 'image') {
      const images = Array.isArray(value) ? value : [value]
      if (p.via === 'field') {
        for (let i = 0; i < images.length; i++) {
          setField(graph, p.to.node, resolveTemplate(p.to.field, { ...job, i }), images[i])
        }
      } else { // via 'node'
        for (let i = 0; i < images.length; i++) {
          const outId = buildImageChain(graph, allocId, images[i], p, job)
          setField(graph, p.to.node, resolveTemplate(p.to.field, { ...job, i }), [outId, 0])
        }
      }
    } else if (p.inject === 'audio') {
      // 参考音频（H3 Ref2VA 的 <Audio N>）：LoadAudio → node.ref_audios.ref_audio_${i}。
      // 与 image 同构，只是加载器换成 LoadAudio、输入字段是 audio。
      const audios = Array.isArray(value) ? value : [value]
      if (p.via === 'field') {
        for (let i = 0; i < audios.length; i++) {
          setField(graph, p.to.node, resolveTemplate(p.to.field, { ...job, i }), audios[i])
        }
      } else { // via 'node'
        for (let i = 0; i < audios.length; i++) {
          const outId = buildImageChain(graph, allocId, audios[i], p, job)
          setField(graph, p.to.node, resolveTemplate(p.to.field, { ...job, i }), [outId, 0])
        }
      }
    }
  }

  // 3) 解析 $model 哨兵（按 mode 插 LoRA）
  resolveModel(graph, allocId, m, modeCfg, assets)

  return graph
}

// ---------------------------------------------------------------------------
// 注册表加载
// ---------------------------------------------------------------------------

/**
 * 读取一个目录下的 *.json 清单并校验。
 * 返回 { manifests: [], byId: {}, byCapability: {}, errors: [] }。
 * 校验失败的清单不会进入 byId/byCapability（决策 #4：拒绝加载）。
 */
export function loadBuiltinManifests(dir) {
  const manifests = []
  const byId = {}
  const byCapability = {}
  const errors = []
  if (!existsSync(dir)) return { manifests, byId, byCapability, errors }
  for (const entry of readdirSync(dir)) {
    if (extname(entry).toLowerCase() !== '.json') continue
    const file = join(dir, entry)
    let m
    try {
      m = JSON.parse(readFileSync(file, 'utf8'))
    } catch (e) {
      errors.push(`${entry}: JSON 解析失败（${e.message}）`)
      continue
    }
    const v = validateManifest(m, entry)
    if (!v.ok) {
      errors.push(...v.errors)
      continue
    }
    if (byId[m.id]) errors.push(`${entry}: id "${m.id}" 与已有清单重复（后者覆盖）`)
    manifests.push(m)
    byId[m.id] = m
    ;(byCapability[m.capability] ||= []).push(m)
  }
  return { manifests, byId, byCapability, errors }
}
