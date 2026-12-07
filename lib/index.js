/**
 * dsh-short-video-studio — host half.
 *
 * MiniMax-Design 风格的短剧/动画画布工作室：
 *  - ComfyUI 生成引擎（图片 FLUX / 视频 MiniMax H3，默认 http://localhost:8188）
 *  - 画布持久存储 <workspace>/canvas/<sessionId>/project.json + 媒体文件
 *  - /dsh-short-video-studio 路由（画布 API + 媒体伺服 + studio 静态站）
 *  - Agent 工具：comfy_generate_image / comfy_generate_video / canvas_*
 *  - systemPrompt 段：流水线 + 工具契约 + 选项卡门控
 *  - pre-ask 自动送达：tools/pre-execute 钩子在 ask_user_question 前把画布
 *    未送达产物经 send_file 发到飞书（文本节点自动导出 .html）
 *
 * 本文件刻意零 @deepseek-ai/* 运行时 import：工具用原生 ToolDefinition
 * 注册（parameters 直接写 JSON Schema），服务全部走注入的 ctx
 * （webServer/tools/systemPrompt/workspaceRegistry），从而 link:/file: 安装
 * 都不受 peer 解析路径影响。
 */

import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, writeFileSync, cpSync, copyFileSync, readdirSync, mkdirSync, statSync, rmSync } from 'node:fs'
import {
  mkdir,
  readFile,
  readdir,
  writeFile,
  rename,
  realpath,
  stat,
  unlink,
  link,
  copyFile,
  rm,
} from 'node:fs/promises'
import { resolve, basename, dirname, join, relative, sep, extname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { execFile, execFileSync } from 'node:child_process'
import { loadBuiltinManifests, buildGraphFromManifest, validateManifest, resolveAssets, CAPABILITIES, TIERS } from './manifest.js'
import { BUILTIN_PROMPT_CONTRACTS, resolvePromptContract, missingSections, missingAlignment, timingFromManifest } from './capability-contract.js'
import { checkPlan } from './shot-plan-check.js'
import { analyzeProject, deriveEdges } from './graph.js'
import { buildRecordFor, inputSha, inputsFromReferences } from './build.js'
import { resolveNeeds, describePacket, generationInput, mergeInputs } from './context.js'
import { validateReport } from './report-render.js'
import { exportReportFile } from './report-export.js'
import { rewriteReportAssets } from './report-inline.js'
import { projectValues, projectNodeValues } from './projection.js'
import { commitInMemory, applyNodeDeps, revConflict } from './store.js'
import { writeNodeFields } from './writeback.js'
import { ACCEPTED_KINDS, canonicalKind, payloadHash, validatePutNode, stageReport, stageMedia, splitFields, readEditableValues } from './canvas-api.js'
import { hashValueV2, baseMatches, getPath, setPath, hashFile, parseJsonPath, readDataset, writeDataset, registerDataset, datasetOf, resolveInside, stableStringify } from './dataset.js'
import { loadPlanFile, validatePlan, buildNodeSpec, mergePlanValues, findPageFile, resolvePlanPath, sameValue } from './canvas-plan.js'
import { pickMediaField, writeMediaIntoNode, markWritebackSource, keyframeNodeId, ensureImageNode, ensureGroupOrder, keyframeRefSpecOf } from './canvas-media.js'
import { REF_DIALECT, parseMediaRef, describeRefError, mediaExtKind } from './refs.js'
import { viewBaseOf, viewConflicts } from './canvas-writeback.js'
import { convertComfyExport, isRawComfyExport, isLegacyWorkflowFormat } from './convert.js'
import {
  DEFAULT_RECHECK_MS, DEFAULT_SETTLE_MS, archiveSessionDir, diffArchived, dirStats,
  normalizeArchiveRoot, probeArchiveRoot, readArchiveIndex, restoreSessionDir, updateArchiveIndex,
} from './archive-move.js'
import {
  loadLibrary, isAssetRef, canonicalAssetId, assetFilename, newAssetId, normalizeDisplayName, findAssetByLabel,
  assetDisplayName, assetDisplayState,
  resolveAssetImagePath, resolveAssetPath, registerAsset, removeAsset, renameAsset, slugifyName,
  ASSET_TYPES, TYPE_KINDS, NODE_KINDS, assetKind, assetTypesForKind,
} from './assets.js'
import { buildConcatGraph, detectFfmpeg, ffmpegConcat, ffmpegRetimeFps, ffmpegConform } from './concat.js'
import {
  probeMp4, snapToAlign, planUpscale, planUpscaleChunks, chunkRanges, sliceUpscaleGraph,
  PIXEL_FRAME_WARN,
} from './upscale.js'
import { planRegenerate, normalizeRegenerateTargets, resolveRegenerateTarget, decideRegenerateHandoff } from './regenerate.js'
import { normalizeRefineBlock, planRefine, supportsRequest, refineSizeLabel } from './refine.js'
import { REFINE_ALIGN, parseTargetRequest, boxFor, orientationOf } from './refine-targets.js'
import { markdownToHtml, escapeHtmlText, inlineFormat } from '../studio/markdown.js'

export const name = 'short-video-studio'

/** 宿主服务依赖（fiber 等待这些服务先就绪）。 */
export const inject = ['webServer', 'tools', 'systemPrompt', 'workspaceRegistry']

// ---------------------------------------------------------------------------
// 配置（优先级：env > 配置文件 ~/.dsh/dsh-short-video-studio.json > 默认）
// 配置文件示例见 README「配置」；也支持 DSH_SVS_CONFIG 指向其它路径。
// ---------------------------------------------------------------------------
function loadConfigFile() {
  const path = process.env.DSH_SVS_CONFIG || join(homedir(), '.dsh', 'dsh-short-video-studio.json')
  try {
    if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')) || {}
  } catch { /* 忽略损坏的配置，回退默认 */ }
  return {}
}
const _cfg = loadConfigFile()
const _models = _cfg.models || {}
const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d)

const COMFY_BASE_URL = env('DSH_SVS_COMFY_URL', _cfg.baseUrl || 'http://localhost:8188').replace(/\/+$/, '')
const COMFY_API_KEY = env('DSH_SVS_COMFY_KEY', _cfg.apiKey || '')
const POLL_INTERVAL_MS = Number(env('DSH_SVS_POLL_MS', _cfg.pollMs || 2000))
const GENERATION_TIMEOUT_MS = Number(env('DSH_SVS_TIMEOUT_MS', _cfg.timeoutMs || 15 * 60 * 1000))

const ROUTE_ROOT = '/dsh-short-video-studio'
const CANVAS_DIR = 'canvas'

// FLUX 2 本地模型（图片）
const FLUX_MODEL = env('DSH_SVS_FLUX_MODEL', _models.fluxUnet || 'flux2_dev_fp8mixed.safetensors')
const FLUX_CLIP = env('DSH_SVS_FLUX_CLIP', _models.fluxClip || 'mistral_3_small_flux2_bf16.safetensors')
const FLUX_CLIP_TYPE = 'flux2'
const FLUX_VAE = env('DSH_SVS_FLUX_VAE', _models.fluxVae || 'flux2-vae.safetensors')

// MiniMax H3 本地模型（视频，音视频 AV）
const H3_MODEL = env('DSH_SVS_H3_MODEL', _models.h3Unet || 'minimax_h3_fl2va_pruned_int8_convrot.safetensors')
const H3_CLIP = env('DSH_SVS_H3_CLIP', _models.h3Clip || 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors')
const H3_CLIP_TYPE = 'minimax'
const H3_VAE = env('DSH_SVS_H3_VAE', _models.h3VideoVae || 'minimax_h3_video_vae_fp16.safetensors')
const H3_AUDIO_VAE = env('DSH_SVS_H3_AUDIO_VAE', _models.h3AudioVae || 'minimax_h3_audio_vae_fp32.safetensors')
const H3_MODEL_REF = env('DSH_SVS_H3_MODEL_REF', _models.h3RefUnet || 'minimax_h3_ref2va_pruned_int8_convrot.safetensors')
const H3_LORA_FAST = env('DSH_SVS_H3_LORA_FAST', _models.h3FastLora || 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors')
const H3_FPS = Number(env('DSH_SVS_H3_FPS', _models.h3Fps || 24))

/** 配置持久化路径（与 loadConfigFile 一致）。 */
const CONFIG_PATH = process.env.DSH_SVS_CONFIG || join(homedir(), '.dsh', 'dsh-short-video-studio.json')

/**
 * 运行时配置（每次调用重读 env + 配置文件，使设置即时生效）。
 * 优先级：env > 配置文件 ~/.dsh/dsh-short-video-studio.json > 默认。
 */
function getCfg() {
  const c = loadConfigFile()
  const m = c.models || {}
  return {
    baseUrl: env('DSH_SVS_COMFY_URL', c.baseUrl || 'http://localhost:8188').replace(/\/+$/, ''),
    apiKey: env('DSH_SVS_COMFY_KEY', c.apiKey || ''),
    // 本机 ffmpeg 路径（显式配置最稳；不配时先看 PATH 里的全局 ffmpeg，再向上层目录搜索 tools/ffmpeg）。
    ffmpegPath: env('DSH_SVS_FFMPEG', c.ffmpegPath || ''),
    pollMs: Number(env('DSH_SVS_POLL_MS', c.pollMs || 2000)),
    timeoutMs: Number(env('DSH_SVS_TIMEOUT_MS', c.timeoutMs || 15 * 60 * 1000)),
    // 画布的家：'tab' = 会话区视图标签页（默认，向后兼容现状）；'sidebar' = 右侧栏标签页。
    // 白名单兜底：任何非法/缺失值都回落 'tab'。浏览器半在插件启动时读此值，**只注册一个家**，
    // 因此两种配置下结构上都不可能出现两个 studio iframe 实例（见 docs/right-sidebar-canvas-research.md §13）。
    canvasHome: c.canvasHome === 'sidebar' ? 'sidebar' : 'tab',
    // 归档路径：会话归档时把 <工作区>/canvas/<sessionId> 搬到这个路径，取消归档再搬回。
    // 留空 = 关闭（画布留在工作区，等同旧行为）。支持本地盘 / 外置盘 / NAS 挂载点；跨盘自动
    // 退化为「拷贝 + 删源」。相对路径非法（不同工作区语义不清），由 normalizeArchiveRoot 置 null。
    archiveRoot: env('DSH_SVS_ARCHIVE_ROOT', c.archiveRoot || ''),
    models: {
      fluxUnet: env('DSH_SVS_FLUX_MODEL', m.fluxUnet || 'flux2_dev_fp8mixed.safetensors'),
      fluxClip: env('DSH_SVS_FLUX_CLIP', m.fluxClip || 'mistral_3_small_flux2_bf16.safetensors'),
      fluxVae: env('DSH_SVS_FLUX_VAE', m.fluxVae || 'flux2-vae.safetensors'),
      h3RefUnet: env('DSH_SVS_H3_MODEL_REF', m.h3RefUnet || 'minimax_h3_ref2va_pruned_int8_convrot.safetensors'),
      // i2v（首/末帧串联）用 FL2VA 变体：官方 I2V/T2V 即这套权重，与 ref2va 是两套不同 base
      h3FlUnet: env('DSH_SVS_H3_MODEL_FL', m.h3FlUnet || 'minimax_h3_fl2va_pruned_int8_convrot.safetensors'),
      h3Clip: env('DSH_SVS_H3_CLIP', m.h3Clip || 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors'),
      h3VideoVae: env('DSH_SVS_H3_VAE', m.h3VideoVae || 'minimax_h3_video_vae_fp16.safetensors'),
      h3AudioVae: env('DSH_SVS_H3_AUDIO_VAE', m.h3AudioVae || 'minimax_h3_audio_vae_fp32.safetensors'),
      h3FastLora: env('DSH_SVS_H3_LORA_FAST', m.h3FastLora || 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors'),
      // fl2v 系 4 步 LoRA（544p 训练域，shift 12/3）—— 与 fl2va base 配对给 i2v 的 fast 档
      h3FlFastLora: env('DSH_SVS_H3_LORA_FL_FAST', m.h3FlFastLora || 'minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors'),
      // ref2v 的 8 步 768p LoRA（balanced 档，shift 6/3 + euler）
      h3BalancedLora: env('DSH_SVS_H3_LORA_BALANCED', m.h3BalancedLora || 'minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors'),
      // fl2v 的 8 步 768p LoRA（i2v 平衡档，shift 6/3 + euler）——必须与 544p 系（shift 12/3）区分
      h3FlBalancedLora: env('DSH_SVS_H3_LORA_FL_BALANCED', m.h3FlBalancedLora || 'minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors'),
      // PDD（Parallel Decoding Distillation）权重：**必须放 models/pdd_acc/**（节点只从该目录取，
      // 放 models/loras/ 会被 LoraLoader 系列看到但 PDD 节点取不到）。与 base 变体严格配对：
      // ref2va UNET ↔ Ref2VA 权重，fl2va UNET ↔ FL2VA 权重（节点有指纹守卫，错配直接报错）。
      h3PddRef2v: env('DSH_SVS_H3_PDD_REF2V', m.h3PddRef2v || 'minimax_h3_ref2va_pdd_acc_8step_comfyui.safetensors'),
      h3PddFl2v: env('DSH_SVS_H3_PDD_FL2VA', m.h3PddFl2v || 'minimax_h3_fl2va_pdd_acc_8step_comfyui.safetensors'),
      h3Fps: Number(env('DSH_SVS_H3_FPS', m.h3Fps || 24)),
    },
    assetOverrides: c.assetOverrides || {},
    preferred: c.preferred || {},
    // 档位选择：capability → tier → 实现 id（见 docs/tier-strategy-design.md）
    tiers: c.tiers && typeof c.tiers === 'object' ? c.tiers : {},
    // 用户自建策略：capability → [{ id, name, tiers:{tier→实现id} }]（策略由用户命名与组合）
    strategies: c.strategies && typeof c.strategies === 'object' ? c.strategies : {},
    // 当前选中的策略 id（仅用于 UI 点亮；真正生效的仍是上面的 tiers 快照）
    strategyOf: c.strategyOf && typeof c.strategyOf === 'object' ? c.strategyOf : {},
  }
}

/**
 * 未指定档位时的默认档（沿用旧行为：旧路径的默认是清单首个 mode，内置 ref2v 的
 * 首个 mode 即 quality）。解析结果里会带 resolution='tier-default' 与警告，不静默。
 */
const DEFAULT_TIER = 'quality'

const GUIDANCE_ORDER = 150

// 未指定分组时的中性兜底名。分组词汇由 skill 自由定义，执行层不认识任何片型名词；
// 展示顺序由画布 settings.groupOrder（skill 通过 canvas_set_state 声明）决定，未声明的按首次出现排。
const DEFAULT_GROUP = 'ungrouped'

// 分镜帧（keyframe）的独立分组：一切一 image 节点（见 docs/plans/storyboard-keyframe-shape-plan.md）。
// 节点数会比「帧挂段卡」多，靠分组折叠承载；排序紧跟在 ⑥ 分镜 之后。
const KEYFRAME_GROUP = '⑥ 分镜图'
const KEYFRAME_GROUP_AFTER = '⑥ 分镜'

/**
 * 辅助产物：为流程本身服务、不是交付物的节点（目前只有「自检抽帧」）。
 *
 * 背景：每镜自检要抽 1–3 帧，全片下来能把画布节点数抬高一倍（实测 image 占全部节点的 50%）。
 * 但它们不是给人看的内容，只是自检门的证据；而且自检门需要它记住 sourceVideo 才能做
 * 跨镜空间对账——所以**不能删节点，只能不当它是画布内容**。
 *
 * 处置：仍在 project.json 里（门直接读文件，不受影响），但从画布展示、canvas_list_nodes、
 * 未送达收集、节点计数里排除。`includeAux: true` 可显式取回。
 */
const AUX_KIND_SELF_CHECK = 'self-check-frame'
const AUX_TRUTHY = new Set([true, 1, '1', 'true', 'yes', 'on'])
function isAuxNode(node) {
  const v = node?.params?.auxiliary
  return typeof v === 'boolean' ? v : AUX_TRUTHY.has(v)
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const text = (value) => [{ type: 'text', text: String(value) }]

function HttpError(status, message) {
  const e = new Error(message)
  e.status = status
  return e
}

function errorCode(error) {
  if (!error || typeof error !== 'object') return ''
  const code = Reflect.get(error, 'code')
  return typeof code === 'string' ? code : ''
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

/** 校验 workspace 内相对路径，防路径逃逸（借鉴 idesign / dsh-ssh）。 */
function safeRelative(value, prefix = '') {
  const normalized = String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!normalized || isAbsolute(normalized) || normalized.includes('\0')) {
    throw HttpError(400, 'invalid canvas path')
  }
  if (normalized.split('/').some((p) => !p || p === '.' || p === '..')) {
    throw HttpError(400, 'invalid canvas path')
  }
  if (prefix) {
    const root = prefix.replace(/\/+$/, '')
    if (normalized !== root && !normalized.startsWith(root + '/')) {
      throw HttpError(403, 'path escapes canvas folder')
    }
  }
  return normalized
}

function inside(root, target) {
  const r = relative(root, target)
  return r === '' || (!r.startsWith('..' + sep) && r !== '..' && !isAbsolute(r))
}

async function requestJson(req, maxBytes = 8 * 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > maxBytes) throw HttpError(413, 'request too large')
    chunks.push(buf)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not object')
    return value
  } catch {
    throw HttpError(400, 'invalid JSON body')
  }
}

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.mp4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/ogg',
}

const contentType = (p) => CONTENT_TYPES[extname(p).toLowerCase()] || 'application/octet-stream'

/** 计算一个媒体相对路径的交付信息：绝对路径 / 媒体类型 / 字节数（供 TUI/飞书渠道送达）。 */
function mediaDelivery(root, media) {
  if (!media) return { absPath: '', mediaType: '', bytes: 0 }
  const absPath = join(root, ...String(media).split('/'))
  let bytes = 0
  try { bytes = statSync(absPath).size } catch { /* 文件缺失时保持 0 */ }
  return { absPath, mediaType: contentType(absPath), bytes }
}

/** 字节数 → 人类可读（交付时对照 send_file 的单文件上限）。 */
function humanSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB']
  let value = bytes
  let i = 0
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++ }
  return (i === 0 ? String(Math.round(value)) : value.toFixed(1)) + ' ' + units[i]
}

/** 生成类工具结果的统一交付信息文本：相对路径供 send_file，绝对路径供终端打开。 */
function mediaResultDetail(value) {
  const lines = [`相对路径(send_file 交付): ${value.media}`]
  if (value.absPath) lines.push(`绝对路径(终端打开): ${value.absPath}`)
  if (value.mediaType || value.bytes) lines.push(`媒体: ${value.mediaType || 'unknown'} · ${humanSize(value.bytes)}`)
  return lines.join('\n')
}

/** 图片结果说明：交付尺寸 + 尺寸推导的如实回报（夹取 / follow-input 忽略 / 超原生区间）。 */
function imageSizeNote(value) {
  if (!value || !value.ok) return ''
  const bits = []
  if (value.width && value.height) bits.push(`尺寸 ${value.width}×${value.height}`)
  const warn = Array.isArray(value.warnings) && value.warnings.length ? `\n注意：${value.warnings.join('；')}` : ''
  return (bits.length ? `\n${bits.join(' · ')}` : '') + warn
}

/**
 * 渲染结果的档位透明度说明：档位 → 实现 → 解析来源（+ 警告）。
 * 产品层必须能一眼看出"这次实际用了哪个实现"，否则又回到"显示 fast 实际跑 20 步"的失真。
 */
function renderResolutionNote(value) {
  if (!value || !value.ok) return ''
  const bits = []
  if (value.tier) bits.push(`档位 ${value.tier}`)
  if (value.implementation) bits.push(`实现 ${value.implementation}`)
  if (value.resolution) bits.push(`解析 ${value.resolution}`)
  const warn = Array.isArray(value.warnings) && value.warnings.length ? `\n注意：${value.warnings.join('；')}` : ''
  return (bits.length ? `\n${bits.join(' · ')}` : '') + warn
}

/** 视频提示词库结果说明：让调用方看到「这次真正用了哪一档提示词」。 */
function promptBankNote(value) {
  if (!value || !value.ok || !value.promptNodeId) return ''
  const bits = [`提示词库 ${value.promptNodeId}`]
  if (value.promptTier) bits.push(`用 ${value.promptTier} 档`)
  if (value.promptFallback) bits.push(`（无本档段落，回退到 ${value.promptFallback}）`)
  return `\n${bits.join(' ')}`
}

// ---------------------------------------------------------------------------
// ComfyUI 客户端
// ---------------------------------------------------------------------------

async function comfyFetch(path, init) {
  const cfg = getCfg()
  const headers = { ...(init?.headers || {}) }
  if (cfg.apiKey) headers.authorization = 'Bearer ' + cfg.apiKey
  let res
  try {
    res = await fetch(cfg.baseUrl + path, { ...init, headers })
  } catch (error) {
    throw new Error('comfy-unreachable: ComfyUI 不可达（' + cfg.baseUrl + '）：' + (error?.message || String(error)))
  }
  return res
}

/** 提交工作流，返回 prompt_id。 */
async function comfySubmit(graph) {
  const res = await comfyFetch('/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: 'dsh-short-video-studio-' + randomUUID() }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body?.prompt_id) {
    let detail = ''
    if (body?.node_errors && Object.keys(body.node_errors).length) detail = JSON.stringify(body.node_errors)
    else if (body?.error) detail = typeof body.error === 'string' ? body.error : JSON.stringify(body.error)
    else if (body?.message) detail = body.message
    else detail = res.status + (typeof res.statusText === 'string' ? ' ' + res.statusText : '')
    throw new Error('workflow-validation: ComfyUI 拒绝工作流：' + (detail || res.status))
  }
  return body.prompt_id
}

/** 轮询 /history/{id} 直到 completed/error，带超时与 signal。 */
async function comfyWait(promptId, signal) {
  const deadline = Date.now() + GENERATION_TIMEOUT_MS
  for (;;) {
    if (signal?.aborted) throw new Error('generation cancelled')
    if (Date.now() > deadline) throw new Error('timeout: ComfyUI 生成超时（>' + GENERATION_TIMEOUT_MS + 'ms）')
    const res = await comfyFetch('/history/' + encodeURIComponent(promptId))
    const body = await res.json().catch(() => ({}))
    const entry = body?.[promptId]
    if (entry) {
      const status = entry.status
      if (status?.completed) return entry
      if (status?.status_str === 'error') {
        const errs = []
        for (const out of Object.values(entry.outputs || {})) {
          for (const e of out?.node_errors || []) errs.push(e?.message || JSON.stringify(e))
        }
        throw new Error('generation-error: ' + (errs.join('; ') || 'ComfyUI 节点报错'))
      }
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
  }
}

/** 从 history 抽取输出文件。 */
function comfyOutputs(entry) {
  const files = []
  const seen = new Set()
  for (const out of Object.values(entry?.outputs || {})) {
    for (const kind of ['images', 'videos', 'gifs', 'audio']) {
      for (const item of out?.[kind] || []) {
        // LoadVideo/LoadImage 等**加载类节点**会把输入文件回显成 images/videos 条目（type=input）。
        // 那不是产物：误收会把「上一镜」当成这一镜的结果存进画布（链式续接里尤其致命）。
        if (item.type === 'input') continue
        const key = (item.type || 'output') + '/' + (item.subfolder || '') + '/' + item.filename
        if (seen.has(key)) continue
        seen.add(key)
        files.push({ filename: item.filename, subfolder: item.subfolder || '', type: item.type || 'output' })
      }
    }
  }
  return files
}

/** 下载产物为 Buffer。 */
async function comfyDownload(file) {
  const params = new URLSearchParams({
    filename: file.filename,
    subfolder: file.subfolder,
    type: file.type || 'output',
  })
  const res = await comfyFetch('/view?' + params.toString())
  if (!res.ok) throw new Error('comfy-download-failed: ' + res.status + ' ' + file.filename)
  return Buffer.from(await res.arrayBuffer())
}

/** 上传媒体文件（图片 / 音频 / 视频）到 ComfyUI input 目录，返回 {name, subfolder, type}。 */
async function comfyUploadMedia(buffer, filename) {
  const form = new FormData()
  form.append('image', new Blob([buffer]), filename)
  form.append('overwrite', 'true')
  const res = await comfyFetch('/upload/image', { method: 'POST', body: form })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body?.name) {
    throw new Error('comfy-upload-failed: ' + (body?.error || body?.message || res.status))
  }
  return body
}

/** 兼容旧调用名（/upload/image 同时接受图片与音频/视频，行为不变）。 */
const comfyUploadImage = comfyUploadMedia

/**
 * 参考视频上限（与 H3 官方 Ref2VA 的 ref_videos 规格一致：≤3 段、每段 2–15s @ 24fps）。
 * 注意 ref_videos 的输入类型是 IMAGE（帧序列），所以图里要先 LoadVideo → GetVideoComponents。
 */
const REF_VIDEO_MAX_COUNT = 3
const REF_VIDEO_MIN_SEC = 2
const REF_VIDEO_MAX_SEC = 15

/** 参考音频上限（与 H3 官方 Ref2VA 规格一致：≤3 段、每段 2–15s、总 15s、单文件 15MB）。 */
const AUDIO_REF_MAX_COUNT = 3
const AUDIO_REF_MAX_BYTES = 15 * 1024 * 1024
const AUDIO_REF_MIN_SEC = 2
const AUDIO_REF_MAX_SEC = 15
const AUDIO_REF_TOTAL_SEC = 15

/** 直接从 WAV 头读时长（不依赖 ffprobe；本机没装也能校验 2–15s，最常见的情况）。 */
function probeWavDurationSec(buf) {
  try {
    if (buf.length < 44) return null
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null
    let off = 12
    let byteRate = 0
    while (off + 8 <= buf.length) {
      const id = buf.toString('ascii', off, off + 4)
      const size = buf.readUInt32LE(off + 4)
      if (id === 'fmt ' && off + 20 <= buf.length) byteRate = buf.readUInt32LE(off + 16)
      else if (id === 'data') {
        if (byteRate > 0 && size > 0) return size / byteRate
        return null
      }
      off += 8 + size + (size % 2)
    }
  } catch { /* 不是合法 WAV：交给上层判定 */ }
  return null
}

/** 用 ffprobe 读时长（本机可能没有 ffprobe；失败返回 null，由调用方降级为警告）。 */
function probeMediaDurationSec(absPath) {
  // 先试 ffprobe（准，机器可读）；没有 ffprobe 时退回 ffmpeg（很多机器只装了 ffmpeg），
  // 从 `ffmpeg -i` 的 stderr 里解析 `Duration: HH:MM:SS.ss`。两者都没有才返回 null。
  const fromFfprobe = () => new Promise((resolvePromise) => {
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', absPath],
      { timeout: 8000 }, (error, stdout) => {
        if (error) return resolvePromise(null)
        const v = Number(String(stdout || '').trim().split('\n')[0])
        resolvePromise(Number.isFinite(v) && v > 0 ? v : null)
      })
  })
  const fromFfmpeg = () => new Promise((resolvePromise) => {
    // ffmpeg 把探针信息写到 stderr；`-i` 无输出文件时以非零码退出，正常。
    execFile('ffmpeg', ['-hide_banner', '-i', absPath], { timeout: 8000 }, (error, stdout, stderr) => {
      const text = String(stderr || '') + String(stdout || '')
      const m = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text)
      if (!m) return resolvePromise(null)
      const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      resolvePromise(Number.isFinite(sec) && sec > 0 ? sec : null)
    })
  })
  return (async () => (await fromFfprobe()) ?? (await fromFfmpeg()))()
}

// ---------------------------------------------------------------------------
// 工作流模板（ComfyUI API 格式）
// ---------------------------------------------------------------------------

/**
 * FLUX 2 文生图工作流。
 * UNETLoader → ModelSamplingFlux → CLIPLoader → VAELoader →
 * CLIPTextEncode(通用，mistral flux2 CLIP) → FluxGuidance →
 * EmptyFlux2LatentImage → Flux2Scheduler →
 * RandomNoise + BasicGuider + KSamplerSelect → SamplerCustomAdvanced → VAEDecode → SaveImage
 */
function buildFluxImageWorkflow({ prompt, width, height, seed, steps, guidance, filenamePrefix }) {
  const models = getCfg().models
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: models.fluxUnet, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: models.fluxClip, type: FLUX_CLIP_TYPE } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: models.fluxVae } },
    '4': { class_type: 'ModelSamplingFlux', inputs: { model: ['1', 0], max_shift: 1.15, base_shift: 0.5, width, height } },
    '5': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    '5b': { class_type: 'FluxGuidance', inputs: { conditioning: ['5', 0], guidance } },
    '6': { class_type: 'EmptyFlux2LatentImage', inputs: { width, height, batch_size: 1 } },
    '7': { class_type: 'Flux2Scheduler', inputs: { steps, width, height } },
    '8': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    '9': { class_type: 'BasicGuider', inputs: { model: ['4', 0], conditioning: ['5b', 0] } },
    '10': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    '11': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['8', 0], guider: ['9', 0], sampler: ['10', 0], sigmas: ['7', 0], latent_image: ['6', 0] } },
    '12': { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['3', 0] } },
    '13': { class_type: 'SaveImage', inputs: { images: ['12', 0], filename_prefix: filenamePrefix } },
  }
}

// ---------------------------------------------------------------------------
// 分辨率计算：fast/quality 均按「每档固定长边 + 画布 aspectRatio」推导宽高，
// 因此 fast 也支持 9:16 / 1:1 等任意比例（不再写死 832×480）。
// ---------------------------------------------------------------------------
const VIDEO_MODE_LONG = { fast: 832, quality: 1344 }
const VIDEO_MODE_DEFAULT = { fast: { w: 832, h: 480 }, quality: { w: 1344, h: 768 } }
/** 起链序号：会话级单调递增；起点随机（latent 槽位跨会话共享，随机起点避免两会话互踩）。 */
function allocateChainIndex(project) {
  if (!project.settings || typeof project.settings !== 'object') project.settings = {}
  const s = project.settings
  if (!Number.isInteger(s.chainNext) || s.chainNext < 1) s.chainNext = 1 + Math.floor(Math.random() * 9000)
  return s.chainNext
}

/** 采样帧数取整到模型合法网格（清单声明 [步长, 偏移]，如 17k+5）：**向上**取整，不缩短交付。 */
function snapLengthToGrid(len, grid) {
  const n = Math.max(1, Math.round(Number(len) || 1))
  if (!Array.isArray(grid) || grid.length !== 2) return n
  const step = Math.max(1, Math.round(Number(grid[0]) || 1))
  const offset = Math.max(1, Math.round(Number(grid[1]) || 1))
  if (n <= offset) return offset
  return offset + Math.ceil((n - offset) / step) * step
}

function snap32(n) { return Math.max(32, Math.round(n / 32) * 32) }

// ---------------------------------------------------------------------------
// 容量门（capacity gate，决策 D1 4'）
//
// 为什么要有：`snapLengthToGrid` 只做**向上取整**，不查上下限——一个 360 帧的请求会
// 照单全收，由实现自己截断/报错。V1 实证里 shuohao 的 10 段有 9 段超限或不在网格上，
// `check_shot_plan` 能查出来，但**它只是预检工具，模型不调就没人查**。
//
// 这是与任何流程无关的**物理约束**：帧数不在实现的训练区间里，采样就是白烧。
// 所以它属于契约门（CONTRACT_GATES），不进 FLOW_GATES。
//
// 检查的上下限来自清单（timingFromManifest）：frameStep / minFrames / maxFrames / fps。
// ---------------------------------------------------------------------------

/** 距离目标最近的两个合法帧数（用于失败文案给"最近可用"）。 */
function nearestLegalFrames(len, { frameStep, minFrames, maxFrames }) {
  const n = Math.max(1, Math.round(Number(len) || 1))
  const offset = Math.max(1, Math.round(Number(minFrames) || 1))
  const step = Math.max(1, Math.round(Number(frameStep) || 1))
  // 清单里的 maxDurationFrames 是**模型的硬上限**，不一定落在网格上
  //（H3 是 5+17k，而上限写 310 —— 310 = 5 + 17×17.94，不是网格点）。
  // 所以网格上的可用值 = min(网格点, floor 到不超过 maxFrames 的那个网格点)。
  const gridMax = maxFrames == null
    ? null
    : offset + Math.floor((maxFrames - offset) / step) * step
  const cap = gridMax == null ? null : Math.min(maxFrames, gridMax)
  const lo = offset + Math.floor((n - offset) / step) * step
  const hi = lo + step
  const within = (v) => v >= offset && (cap == null || v <= cap)
  return [lo, hi].filter(within).filter((v) => v > 0)
}

/**
 * 纯检查：这份 length 能不能被该实现跑。返回 { ok, code?, message?, hint? }。
 * 没有 timing 声明（清单没写 lengthGrid）时不判——不猜。
 */
function checkLengthCapacity(length, timing) {
  if (!timing) return { ok: true }
  const n = Math.max(1, Math.round(Number(length) || 1))
  const { frameStep, minFrames, maxFrames, fps } = timing
  const nearest = nearestLegalFrames(n, timing)
  const nearestText = nearest.length ? `最近可用 ${nearest.join(' / ')} 帧（${nearest.map((v) => (v / fps).toFixed(2) + ' 秒').join(' / ')}）` : ''
  if (maxFrames != null && n > maxFrames) {
    const gridMax = minFrames + Math.floor((maxFrames - minFrames) / frameStep) * frameStep
    const upper = Math.min(maxFrames, gridMax)
    return {
      ok: false,
      code: 'duration-over-max',
      message: `${n} 帧超过单段上限 ${maxFrames} 帧（${(maxFrames / fps).toFixed(2)} 秒 @${fps}fps）`,
      hint: `改到 ${upper} 帧以内（网格上限，${(upper / fps).toFixed(2)} 秒）${nearestText ? `；${nearestText}` : ''}，或把这一段拆成多段`,
    }
  }
  if (n < minFrames) {
    return {
      ok: false,
      code: 'duration-under-min',
      message: `${n} 帧低于单段下限 ${minFrames} 帧（${(minFrames / fps).toFixed(2)} 秒 @${fps}fps）`,
      hint: `至少 ${minFrames} 帧${nearestText ? `；${nearestText}` : ''}，或与相邻镜合并`,
    }
  }
  if (frameStep > 1 && (n - minFrames) % frameStep !== 0) {
    return {
      ok: false,
      code: 'duration-off-grid',
      message: `${n} 帧不在帧网格上（步进 ${frameStep}，从 ${minFrames} 起）`,
      hint: `${nearestText || '取最近的合法帧数'}；切点时刻要随之重算`,
    }
  }
  return { ok: true }
}
/**
 * 计算单镜头视频实际宽高。
 * - 显式传入 width/height：直接采用（snap 到 32 倍数）；
 * - 否则按 aspectRatio（如 '16:9'/'9:16'/'1:1'）以「每档长边」推导；
 * - 都没给：回退每档默认（fast 832×480 / quality 1344×768）。
 */
function computeVideoSize({ mode, width, height, aspectRatio }) {
  const hasW = Number.isFinite(width) && width > 0
  const hasH = Number.isFinite(height) && height > 0
  if (hasW && hasH) return { w: snap32(width), h: snap32(height) }
  const m = /^\s*(\d+)\s*[:/x]\s*(\d+)\s*$/.exec(String(aspectRatio || '').trim())
  if (m) {
    const rw = Number(m[1])
    const rh = Number(m[2])
    const long = VIDEO_MODE_LONG[mode] || VIDEO_MODE_LONG.quality
    if (rw >= rh) return { w: long, h: snap32(long * rh / rw) }
    return { w: snap32(long * rw / rh), h: long }
  }
  return VIDEO_MODE_DEFAULT[mode] || VIDEO_MODE_DEFAULT.quality
}

/**
 * MiniMax H3 音视频 + 参考绑定工作流（静音→有声，去参考→参考绑定）。
 * - 模式 quality：1344×768 / 20 步 / 无 LoRA；fast：4 步 / Lightning LoRA（调试）。
 * - 分辨率由调用方按画布 aspectRatio 传入 width/height（fast/quality 均支持任意比例）。
 * - refComfyNames 为已上传到 ComfyUI 的参考图文件名（角色/场景卡），经
 *   MiniMaxH3ReferenceToVideo 的 ref_images.ref_image_N（dotted）绑定身份/环境。
 * - refVideoComfyNames 为已上传到 ComfyUI 的**白模/参考视频**文件名，经 ref_videos.ref_video_N 绑定。
 *   该输入是 IMAGE 帧序列，所以每个视频都要 LoadVideo → GetVideoComponents（输出 0 = 帧）再接线。
 * - 音频经 VAEDecodeAudio(audio_vae) → CreateVideo(audio) 合成，不再静音。
 */
function buildH3VideoWorkflow({ prompt, width, height, length, seed, steps, filenamePrefix, mode = 'quality', refComfyNames = [], refVideoComfyNames = [] }) {
  const fast = mode === 'fast'
  const w = width
  const h = height
  const st = fast ? 4 : steps
  const sampler = 'res_multistep'
  const scheduler = 'simple'
  const models = getCfg().models

  const graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: models.h3RefUnet, weight_dtype: 'default' } },
    '3': { class_type: 'CLIPLoader', inputs: { clip_name: models.h3Clip, type: H3_CLIP_TYPE } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: models.h3VideoVae } },
    '4a': { class_type: 'VAELoader', inputs: { vae_name: models.h3AudioVae } },
  }

  // 模型链路：fast 档插入 Lightning LoRA（4 步 turbo）
  let modelRef = ['1', 0]
  if (fast) {
    graph['1a'] = { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: models.h3FastLora, strength_model: 1.0, model: ['1', 0] } }
    modelRef = ['1a', 0]
  }
  graph['2'] = { class_type: 'MiniMaxH3SigmaShift', inputs: { model: modelRef, shift_video: 12.0, shift_audio: 3.0 } }

  const n5 = { clip: ['3', 0], vae: ['4', 0], audio_vae: ['4a', 0], prompt, width: w, height: h, length, ref_image_size: 'match' }
  if (Array.isArray(refComfyNames) && refComfyNames.length) {
    for (let i = 0; i < refComfyNames.length; i++) {
      const nodeKey = String(200 + i)
      graph[nodeKey] = { class_type: 'LoadImage', inputs: { image: refComfyNames[i] } }
      n5['ref_images.ref_image_' + i] = [nodeKey, 0]
    }
  }
  // 参考视频（白模）：视频文件 → 解码成帧序列 → ref_videos.ref_video_N
  if (Array.isArray(refVideoComfyNames) && refVideoComfyNames.length) {
    for (let i = 0; i < refVideoComfyNames.length; i++) {
      const loadKey = String(300 + i * 2)
      const compKey = String(301 + i * 2)
      graph[loadKey] = { class_type: 'LoadVideo', inputs: { file: refVideoComfyNames[i] } }
      graph[compKey] = { class_type: 'GetVideoComponents', inputs: { video: [loadKey, 0] } }
      n5['ref_videos.ref_video_' + i] = [compKey, 0]
    }
  }
  graph['5'] = { class_type: 'MiniMaxH3ReferenceToVideo', inputs: n5 }

  graph['6'] = { class_type: 'RandomNoise', inputs: { noise_seed: seed } }
  graph['7'] = { class_type: 'BasicGuider', inputs: { model: ['2', 0], conditioning: ['5', 0] } }
  graph['8'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: sampler } }
  graph['9'] = { class_type: 'BasicScheduler', inputs: { model: ['2', 0], scheduler, steps: st, denoise: 1.0 } }
  graph['10'] = { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['6', 0], guider: ['7', 0], sampler: ['8', 0], sigmas: ['9', 0], latent_image: ['5', 1] } }
  graph['11'] = { class_type: 'VAEDecode', inputs: { samples: ['10', 0], vae: ['4', 0] } }
  graph['11a'] = { class_type: 'VAEDecodeAudio', inputs: { samples: ['10', 0], vae: ['4a', 0] } }
  graph['12'] = { class_type: 'CreateVideo', inputs: { images: ['11', 0], audio: ['11a', 0], fps: H3_FPS } }
  graph['13'] = { class_type: 'SaveVideo', inputs: { video: ['12', 0], filename_prefix: filenamePrefix, format: 'mp4', codec: 'h264' } }

  return graph
}

/**
 * MiniMax H3 首/末帧串联 + 音频工作流（用于同场景续接镜，改善 Q5 过渡）。
 * - first_frame_node/last_frame_node：把上一镜末帧 / 本镜末帧作为首帧/末帧，实现连续性。
 * - 与 buildH3VideoWorkflow 不同，它用 MiniMaxH3ImageToVideo（无 ref_images，但 latent 仍可
 *   VAEDecodeAudio 取音频），身份/环境由首帧（真实帧）继承。
 */
function buildH3ImageToVideoWorkflow({ prompt, width, height, length, seed, steps, filenamePrefix, mode = 'quality', firstFrameComfyName = null, lastFrameComfyName = null }) {
  const fast = mode === 'fast'
  const w = width
  const h = height
  const st = fast ? 4 : steps
  const sampler = 'res_multistep'
  const scheduler = 'simple'
  const models = getCfg().models

  const graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: models.h3FlUnet, weight_dtype: 'default' } },
    '3': { class_type: 'CLIPLoader', inputs: { clip_name: models.h3Clip, type: H3_CLIP_TYPE } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: models.h3VideoVae } },
    '4a': { class_type: 'VAELoader', inputs: { vae_name: models.h3AudioVae } },
  }
  let modelRef = ['1', 0]
  if (fast) {
    graph['1a'] = { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: models.h3FlFastLora, strength_model: 1.0, model: ['1', 0] } }
    modelRef = ['1a', 0]
  }
  graph['2'] = { class_type: 'MiniMaxH3SigmaShift', inputs: { model: modelRef, shift_video: 12.0, shift_audio: 3.0 } }

  const n5 = { clip: ['3', 0], vae: ['4', 0], prompt, width: w, height: h, length }
  let nid = 200
  if (firstFrameComfyName) {
    graph[String(nid)] = { class_type: 'LoadImage', inputs: { image: firstFrameComfyName } }
    graph[String(nid + 1)] = { class_type: 'ImageScale', inputs: { image: [String(nid), 0], upscale_method: 'lanczos', width: w, height: h, crop: 'disabled' } }
    n5.first_frame = [String(nid + 1), 0]
    nid += 2
  }
  if (lastFrameComfyName) {
    graph[String(nid)] = { class_type: 'LoadImage', inputs: { image: lastFrameComfyName } }
    graph[String(nid + 1)] = { class_type: 'ImageScale', inputs: { image: [String(nid), 0], upscale_method: 'lanczos', width: w, height: h, crop: 'disabled' } }
    n5.last_frame = [String(nid + 1), 0]
  }
  graph['5'] = { class_type: 'MiniMaxH3ImageToVideo', inputs: n5 }

  graph['6'] = { class_type: 'RandomNoise', inputs: { noise_seed: seed } }
  graph['7'] = { class_type: 'BasicGuider', inputs: { model: ['2', 0], conditioning: ['5', 0] } }
  graph['8'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: sampler } }
  graph['9'] = { class_type: 'BasicScheduler', inputs: { model: ['2', 0], scheduler, steps: st, denoise: 1.0 } }
  graph['10'] = { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['6', 0], guider: ['7', 0], sampler: ['8', 0], sigmas: ['9', 0], latent_image: ['5', 1] } }
  graph['11'] = { class_type: 'VAEDecode', inputs: { samples: ['10', 0], vae: ['4', 0] } }
  graph['11a'] = { class_type: 'VAEDecodeAudio', inputs: { samples: ['10', 0], vae: ['4a', 0] } }
  graph['12'] = { class_type: 'CreateVideo', inputs: { images: ['11', 0], audio: ['11a', 0], fps: H3_FPS } }
  graph['13'] = { class_type: 'SaveVideo', inputs: { video: ['12', 0], filename_prefix: filenamePrefix, format: 'mp4', codec: 'h264' } }

  return graph
}

// ---------------------------------------------------------------------------
// 画布存储
// ---------------------------------------------------------------------------

function projectDir(root, sessionId) {
  return join(root, CANVAS_DIR, sessionId)
}
function projectFile(root, sessionId) {
  return join(projectDir(root, sessionId), 'project.json')
}

function emptyProject(sessionId) {
  return {
    schemaVersion: 1,
    sessionId,
    settings: normalizeSettings({}),
    approvals: {},
    // 已答复的 ask_user_question 账本（批准门「人答过」的证据源；canvas_approve 绑定后写进 approvals）
    askLedger: [],
    nodes: [],
  }
}

/**
 * 写入一个文本/表格节点（**模块级纯实现**，不给工具之间互相调用用）。
 *
 * 为什么抽出来：`canvas_apply` 与 `canvas_import_dataset` 原先直接调
 * `writeNodeTool.execute(...)`。在宿主的 PTC（程序式工具调用）模式下，这种
 * 「工具内部再调工具」会让内层返回值被当成外层的结果交回 PTC 层——而内层返回的是
 * 普通对象（`{nodeId, error}`），没有 `content` 数组，于是宿主在
 * `parked.result.content.some(...)` 处崩（`content.some is not a function`）。
 * 工具之间不该互相 execute，抽成函数后调用链是纯的。
 */
async function writeTextOrTableNode({ root, sid, kind, title, content, group, nodeId: wantId, exportFiles, project }) {
  const nodeId = wantId || randomUUID()
  const prevCard = project.nodes.find((n) => n.id === nodeId)
  if (prevCard?.params?.configCard) {
    return { nodeId: '', error: '配置卡由系统维护：请用画布「⚙ 配置」或 canvas_set_state 修改，不要直接写配置卡节点' }
  }
  const node = {
    id: nodeId,
    kind: kind === 'table' ? 'table' : 'text',
    title,
    content,
    group: group || DEFAULT_GROUP,
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  if (textExportEnabled() && exportFiles !== false) {
    try {
      const out = await exportTextNode(root, sid, nodeId, title, node.kind, group || DEFAULT_GROUP, content)
      node.file = out.rel
    } catch (error) {
      console.warn('[dsh-short-video-studio] text node export failed:', error?.message || String(error))
    }
  }
  node.params = { ...(node.params || {}), configRev: Number(project.settings?.rev) || 0 }
  // 期 3（决策 Q-D 的 a：编辑接口置 dirty）
  if (prevCard?.params) node.params = { ...prevCard.params, ...(node.params || {}) }
  {
    const src = node.params?.source
    if (src && src.dataset && src.path) {
      const contentNow = String(node.content ?? '')
      if (src.baseHash && !baseMatches(src.baseHash, contentNow)) {
        const fields = Array.isArray(src.fields) && src.fields.length ? src.fields : []
        if (fields.length) node.params.dirty = fields
      }
    }
  }
  if (!project.approvals) project.approvals = {}
  const contentHash = textHash(node.content)
  if (node.kind === 'table' && parseShotTableContent(node.content)
    && storyboardModeOf(project) === 'blockout3d' && !hasBlockoutBlueprint(project)
    && String(process.env.DSH_SVS_BLOCKOUT_ORDER_GATE || '').toLowerCase() !== 'off') {
    return { nodeId: '', error: '3D 白模顺序门：blockout3d 下先写镜头表会跳过 STEP 3.8（3D 几何与代表帧）。先补「空间地理卡」的 ```json 3D 蓝图 → blockout:build 建 set → blockout:still 代表帧 → blockout:check，再写镜头表；或改回 text（canvas_set_state(storyboardMode=\'text\')）。' }
  }
  if (node.kind === 'table' && parseShotTableContent(node.content)) {
    const prevHash = prevCard?.content ? textHash(prevCard.content) : ''
    if (prevHash !== contentHash) delete project.approvals.shotTable
  }
  if (node.kind === 'text' && /分镜/.test(String(node.title || ''))) {
    const prevHash = prevCard?.content ? textHash(prevCard.content) : ''
    if (prevHash !== contentHash) delete project.approvals.storyboard
  }
  const existing = project.nodes.findIndex((n) => n.id === nodeId)
  if (existing >= 0) { node.order = project.nodes[existing].order; node.createdAt = project.nodes[existing].createdAt; project.nodes[existing] = node }
  else project.nodes.push(node)
  await saveProject(root, sid, project)
  return { nodeId, error: '' }
}

async function loadProject(root, sessionId) {
  const file = projectFile(root, sessionId)
  if (!existsSync(file)) return emptyProject(sessionId)
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return emptyProject(sessionId)
    if (!Array.isArray(parsed.nodes)) parsed.nodes = []
    if (!parsed.approvals || typeof parsed.approvals !== 'object') parsed.approvals = {}
    if (!Array.isArray(parsed.askLedger)) parsed.askLedger = []
    parsed.settings = normalizeSettings(parsed.settings, { project: parsed, root })
    // 配置卡是 settings 的投影：读回时按当前 settings 重算正文，避免旧卡（旧字段/旧口径）
    // 与真实配置各说各话。只改内存；下一次写盘时自然落盘。
    try {
      const card = findConfigCard(parsed)
      if (card) {
        const md = renderConfigMarkdown(parsed.settings)
        if (card.content !== md) card.content = md
        card.params = { ...(card.params || {}), configRev: parsed.settings.rev, config: JSON.parse(JSON.stringify(parsed.settings)) }
      }
    } catch { /* 投影失败不影响读画布 */ }
    return parsed
  } catch {
    return emptyProject(sessionId)
  }
}

/** 原子写 project.json（临时文件 + rename），带 per-session 串行化。 */
const writeLocks = new Map()
async function saveProject(root, sessionId, project) {
  const key = root + ':' + sessionId
  const prev = writeLocks.get(key) || Promise.resolve()
  let release
  const tail = new Promise((r) => (release = r))
  const queued = prev.then(() => tail, () => tail)
  writeLocks.set(key, queued)
  await prev.catch(() => {})
  try {
    // 项目级 rev 的唯一真相点：任何落盘都 +1。这样 expectedRev 对**所有**写路径都成立，
    // 不再只有 commit/fields/deps 会 bump（审计问题 #2）。
    project.rev = (Number.isInteger(project.rev) && project.rev >= 0 ? project.rev : 0) + 1
    const dir = projectDir(root, sessionId)
    await mkdir(dir, { recursive: true })
    const file = projectFile(root, sessionId)
    const tmp = join(dir, '.project.' + randomUUID() + '.tmp')
    await writeFile(tmp, JSON.stringify(project, null, 2), 'utf8')
    await rename(tmp, file)
    return project.rev
  } finally {
    release()
    if (writeLocks.get(key) === queued) writeLocks.delete(key)
  }
}

/**
 * session 级「读-改-写」锁：load → 校验 → 变更 → save 必须在同一把锁里，
 * 否则两个并发 commit 都读到旧 rev、都通过 expectedRev、各自整份落盘，后写覆盖先写。
 */
const rmwLocks = new Map()
async function withProjectLock(root, sessionId, fn) {
  const key = root + ':' + sessionId
  const prev = rmwLocks.get(key) || Promise.resolve()
  let release
  const turn = new Promise((r) => (release = r))
  const queued = prev.then(() => turn, () => turn)
  rmwLocks.set(key, queued)
  await prev.catch(() => {})
  try {
    return await fn()
  } finally {
    release()
    if (rmwLocks.get(key) === queued) rmwLocks.delete(key)
  }
}

/**
 * 提交一次长耗时操作（渲染）的结果。
 *
 * 为什么不能直接 `saveProject(project)`：runRender 在**开头**读整份 project，
 * 采样/下载要几十秒到几分钟，结束时写回的是那时的旧快照——期间用户在画布上
 * 改的字段、另一个并发渲染建的节点，会被整份旧快照覆盖（last-writer-wins）。
 *
 * 这里做保守合并：
 *   · 磁盘没变 → 直接写快照（快路径，行为与以前一致）；
 *   · 磁盘变了 → 以磁盘为基底，只覆盖本次操作**拥有的**节点（渲染节点 / 提示词节点 /
 *     配对节点），并对这些节点镜像批准失效；settings.chainNext 取较大值。
 *
 * 不合并的内容（有意为之）：其它节点、其它设置项、askLedger —— 那些属于并发写者。
 *
 * @returns {{ merged: boolean }}
 */
async function commitRenderProject(root, sessionId, project, snapshotText, ownedIds = []) {
  // 记录「本次产物消费上游的时刻」：失效判定用它代替 createdAt，
  // 否则同 nodeId 重渲时 createdAt 不变，下游会一直被判 stale。
  const builtAt = Date.now()
  const ownerList = (ownedIds || []).filter(Boolean).map(String)
  for (const id of ownerList) {
    const n = (project.nodes || []).find((x) => x.id === id)
    if (!n) continue
    if (!['image', 'video', 'audio'].includes(String(n.kind || ''))) continue
    n.params = { ...(n.params || {}), builtAt }
    // P1：写构建记录（build.inputs 是「这次生成实际消耗了什么」的事实）。
    // 渲染提交不能因为记录失败而中断，所以兜底 catch；失败时节点按 legacy（builtAt）判定。
    try {
      const recipe = recipeFromNode(n)
      n.params.build = buildRecordFor(n, recipe, { project, root }, builtAt)
    } catch (e) {
      n.params.buildError = e?.message || String(e)
    }
  }
  let fresh = null
  try { fresh = await loadProject(root, sessionId) } catch { fresh = null }
  if (!fresh) { await saveProject(root, sessionId, project); return { merged: false } }
  if (stableStringify(fresh) === snapshotText) { await saveProject(root, sessionId, project); return { merged: false } }

  const owned = new Set((ownedIds || []).filter(Boolean).map(String))
  if (!Array.isArray(fresh.nodes)) fresh.nodes = []
  for (const id of owned) {
    const mine = (project.nodes || []).find((n) => n.id === id)
    if (!mine) continue
    const idx = fresh.nodes.findIndex((n) => n.id === id)
    if (idx >= 0) fresh.nodes[idx] = mine
    else fresh.nodes.push(mine)
  }
  if (!fresh.approvals) fresh.approvals = {}
  for (const id of owned) {
    const n = fresh.nodes.find((x) => x.id === id)
    if (!n) continue
    if (n.kind === 'image' && fresh.approvals.assets) {
      const ap = fresh.approvals.assets
      ap.nodeIds = (Array.isArray(ap.nodeIds) ? ap.nodeIds : []).filter((x) => x !== id)
      if (ap.nodeAsks && typeof ap.nodeAsks === 'object') delete ap.nodeAsks[id]
      if (!ap.nodeIds.length) delete fresh.approvals.assets
    }
    if (n.kind === 'video') invalidateClipApproval(fresh, id)
  }
  const chainNext = Math.max(Number(fresh.settings?.chainNext) || 0, Number(project.settings?.chainNext) || 0)
  fresh.settings = { ...(fresh.settings || {}), ...(chainNext ? { chainNext } : {}) }
  await saveProject(root, sessionId, fresh)
  return { merged: true }
}

/**
 * P2.5 档 3：生成路径按 needs 解析后，把文本/媒体输入并进 build.inputs。
 * 与 recipe 输入合并（同 ref 以新解析为准），并记下 promptSource/needsCtx。
 */
async function recordNeedsBuild(root, sessionId, nodeId, needsGen) {
  if (!needsGen) return
  const project = await loadProject(root, sessionId)
  const node = project.nodes.find((n) => n.id === nodeId)
  if (!node) return
  node.params = { ...(node.params || {}) }
  const build = node.params.build && Number(node.params.build.v) === 1
    ? node.params.build
    : { v: 1, at: Date.now(), recipeHash: 'needs', inputs: [], output: {} }
  node.params.build = { ...build, inputs: mergeInputs(build.inputs, needsGen.inputs) }
  node.params.promptSource = 'needs'
  node.params.needsCtx = needsGen.ctxId
  // 本次 needs 的逐字槽就是全集：skill 去掉 verbatim 后不能残留旧的硬失效标记。
  const verbatim = [...new Set(needsGen.verbatimRefs || [])]
  if (verbatim.length) node.params.verbatimRefs = verbatim
  else delete node.params.verbatimRefs
  await saveProject(root, sessionId, project)
}

/**
 * 「生成到 owner」：把一份已生成的媒体写进某张卡片的媒体字段。
 *
 * 这是修「生成角色图/场景图却得到散图」的关键：以前只有 UI 按钮做这件事
 * （生成临时节点 → 删掉 → 写 values[field]），agent 侧的图片工具只会新建 image 节点。
 * 现在工具与 UI 共用这一个函数。
 *
 * @returns {{ok:true,targetNodeId,field,kind,created,count,media}|{ok:false,error}}
 */
async function attachMediaToOwner(root, sessionId, { targetNodeId, field = '', item = null, mediaPath = '', renderNodeId = '' } = {}) {
  const targetId = String(targetNodeId || '').trim()
  if (!targetId) return { ok: false, error: 'attach_to.nodeId 不能为空' }
  const project = await loadProject(root, sessionId)
  const target = (project.nodes || []).find((n) => n.id === targetId)
  if (!target) return { ok: false, error: `目标节点不存在：${targetId}` }
  const picked = pickMediaField(target, field)
  if (!picked.ok) return { ok: false, error: picked.error }

  // refMedia（P1.5）：卡片字段存产物节点 id，媒体留在可见的产物节点上。
  // 不建隐藏 owner 记录——产物节点本身就是账本对象。
  if (String(picked.field?.type) === 'refMedia') {
    if (!renderNodeId) return { ok: false, error: 'refMedia 字段需要 renderNodeId（先渲染出产物，再写引用）' }
    const w = writeMediaIntoNode(target, { field, nodeRef: renderNodeId })
    if (!w.ok) return { ok: false, error: w.error }
    const renderNode = (project.nodes || []).find((n) => n.id === renderNodeId)
    if (!renderNode) return { ok: false, error: `产物节点不存在：${renderNodeId}` }
    renderNode.params = { ...(renderNode.params || {}), owner: { nodeId: targetId, field: w.field } }
    delete renderNode.params.auxiliary
    delete renderNode.params.auxKind
    target.params = { ...(target.params || {}) }
    target.params.mediaRecords = { ...(target.params.mediaRecords || {}), [w.field]: renderNodeId }
    await saveProject(root, sessionId, project)
    return {
      ok: true, targetNodeId: targetId, field: w.field, kind: 'refMedia', created: true, count: 1,
      media: renderNode.media, artifactNodeId: renderNodeId,
    }
  }

  const staged = stageMedia(root, sessionId, CANVAS_DIR, mediaPath)
  if (staged.error) return { ok: false, error: staged.error }
  const w = writeMediaIntoNode(target, { field, item, mediaPath: staged.media })
  if (!w.ok) return { ok: false, error: w.error }

  // D1「认产物」：为这份媒体建一条**隐藏的产物记录**，由它进批准账本；
  // 卡片字段只是引用。记录 id 稳定，重出时原地更新并作废旧批准。
  const recordId = ownerRecordId(targetId, w.field)
  const assetKind = assetKindForCard(target)
  const now = Date.now()
  const recordParams = {
    auxiliary: true,
    auxKind: 'owner-media',
    owner: { nodeId: targetId, field: w.field },
    source: 'attach_to',
    builtAt: now,
    ...(assetKind ? { assetKind } : {}),
    ...(target.params?.meta?.character ? { character: String(target.params.meta.character) } : {}),
  }
  let record = (project.nodes || []).find((n) => n.id === recordId)
  if (record) {
    record.media = staged.media
    record.params = { ...(record.params || {}), ...recordParams }
    record.updatedAt = now
    record.status = 'ready'
  } else {
    record = {
      id: recordId,
      kind: 'image',
      title: `${target.title || targetId} · ${w.field}`,
      group: target.group || DEFAULT_GROUP,
      media: staged.media,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      order: nextOrder(project.nodes),
      params: recordParams,
    }
    project.nodes.push(record)
  }
  if (project.approvals?.assets) {
    const ap = project.approvals.assets
    ap.nodeIds = (Array.isArray(ap.nodeIds) ? ap.nodeIds : []).filter((id) => id !== recordId)
    if (ap.nodeAsks && typeof ap.nodeAsks === 'object') delete ap.nodeAsks[recordId]
    if (!ap.nodeIds.length) delete project.approvals.assets
  }
  target.params = { ...(target.params || {}) }
  target.params.mediaRecords = { ...(target.params.mediaRecords || {}), [w.field]: recordId }

  if (renderNodeId) {
    const renderNode = (project.nodes || []).find((n) => n.id === renderNodeId)
    if (renderNode) markWritebackSource(renderNode, { targetNodeId: targetId, field: w.field })
  }
  await saveProject(root, sessionId, project)
  return { ok: true, targetNodeId: targetId, field: w.field, kind: w.kind, created: w.created, count: w.count, media: staged.media, recordId }
}

/**
 * 毁卡防护：用 `nodeId` 复用节点时，只允许复用媒体节点。
 * 以前 `comfy_generate_image({nodeId: <entity 卡>})` 会把整张卡替换成 image 节点，
 * 字段、模板、data、回写锚点全部丢失。要给卡片配图请用 attach_to。
 */
function assertNodeIdReplaceable(project, nodeId, mediaType) {
  const prev = (project?.nodes || []).find((n) => n.id === nodeId)
  if (!prev) return
  const kind = String(prev.kind || '')
  if (kind === 'image' || kind === 'video' || kind === 'audio') return
  throw new Error(
    `nodeId 指向的是 ${kind || '未知'} 节点「${prev.title || nodeId}」，不能整节点替换成 ${mediaType}。`
    + ' 要给卡片配图请用 attach_to: { nodeId, field }；要新建独立图片请不要传 nodeId。',
  )
}

// ---------------------------------------------------------------------------
// 项目配置（settings v2）：STEP 0 参数的结构化真相源
//
// 真相源是 project.settings；画布上的「配置卡」只是它的投影（同一写入口
// applyProjectConfig 原子更新）。所有生成/后处理门都读这一份。
// ---------------------------------------------------------------------------
// v1.21：片型 flow 已删除（决策 D1）。这组值只用于**老项目迁移**——
// 把历史 settings.flow 冻结成一份 inline 门声明，保证门集逐位不变。
// 它不参与任何门判定，也不接受新的写入。
const LEGACY_FLOW_VALUES = ['story', 'series', 'brand', 'ecommerce', 'free']
// 注意：这些是**删除前 resolveGatePlan 实际解析出的门集**，不是 GATE_PROFILES 的字面值。
// 旧基线里 `config` 是"恒开"的（不来自画像），所以 free 那行也必须有 config——
// 照抄字面值 `['h3']` 会让老 free 项目从"config 开"退化成"config 关"，属于行为回归。
const LEGACY_FLOW_GATES = {
  story: ['h3', 'plan', 'shot', 'config', 'approval'],
  series: ['h3', 'plan', 'shot', 'production', 'config', 'approval'],
  brand: ['h3', 'config', 'shot'],
  ecommerce: ['h3', 'config', 'shot'],
  free: ['h3', 'config'],
}
const CONFIG_GROUP = '项目配置'
const CONFIG_CARD_TITLE = '项目配置（STEP 0）'
const CONFIG_CARD_PREFIX = 'cfg-'
const DELIVERY_VALUES = ['native', 'upscale1080', 'upscale2k', 'upscale4k', 'regen1080', 'regen2k', 'fps48']

/**
 * 交付画质的人类可读标签（项目配置卡 / 设置页共用）。
 * 关键点写进标签里，用户不用记枚举：**精修默认 keep（短边 32 对齐，1080 ⇒ 1088）**，
 * 要标准框走 `fit='cover'` 或成片 `video_concat(conform=…)`；`regen*` 会重画内容。
 */
const DELIVERY_LABELS = {
  native: '原生（不额外放大）',
  upscale1080: '1080 精修（keep 1088 短边 / cover 精确 1080）',
  upscale2k: '1440p 精修（短边 1440；1:1 时 1440×1440）',
  upscale4k: '4K 精修（短边 2160）',
  regen1080: '1080 重生成（会重画内容；1080×1920 / 1920×1080）',
  regen2k: '2K 重生成（会重画内容；1440×2560 / 2560×1440）',
  fps48: '48fps 逐镜补帧（不改尺寸）',
}
// ---------------------------------------------------------------------------
// 门的基线（v1.21，决策 D1：删除片型 flow）
//
// 旧世界：`GATE_PROFILES[flow]` 按"片型"选一组门。问题是——
//   ① 那五行其实是五家 skill 的私货（story 那行 = story-short-generator 的七列镜头表词汇）；
//   ② `brand` 与 `ecommerce` 两行逐字相同，"片型"这个维度在门的视角下不承载信息；
//   ③ 每一行都能被 skill 的 gates.json 原样表达（已验证）。
// 所以画像表整体删除，门基线改成一个**常量**：契约门恒开，流程门恒关。
//
//   CONTRACT_GATES  与任何流程无关，是"这个请求能不能被这个实现跑"的物理约束 /
//                   像素层护栏。去掉任何一家 skill，它们都还有校验对象。
//   FLOW_GATES      全部依赖某一家的产物结构（七列表 / Sxx / approvals /
//                   production-state.json / 空间地理卡 / staging 坐标）。
//                   没有声明就没有那套结构，开着只会误伤 —— 恒关，只由
//                   skill 的 gates.json 或用户手动开关打开。
//
// 老项目的 `settings.flow` 见 normalizeSettings 里的迁移（冻结成一份 inline 声明）。
// ---------------------------------------------------------------------------
const CONTRACT_GATES = { h3: true, capacity: true }
const FLOW_GATES = ['plan', 'shot', 'config', 'approval', 'production', 'geography', 'space']

/** 缺省门集：契约门开，流程门关。 */
function defaultGateBase() {
  const base = {}
  for (const id of GATE_IDS) base[id] = CONTRACT_GATES[id] === true
  return base
}

/** 「净损失」判据的参照：本项目的缺省基线（不再依赖 flow）。 */
function profileBaseline() {
  return defaultGateBase()
}

/** 当前项目是否启用某个流程门（兼容旧调用点；内部统一走 resolveGatePlan）。 */
function gateOn(settings, id) {
  return Boolean(resolveGatePlan({ settings }).resolved[id])
}

// ---------------------------------------------------------------------------
// 门的统一解析层（阶段 1：**行为与改造前逐位一致**）
//
// 背景（见 docs/skill-gate-manifest-design.md）：门此前有 4 种互不统一的开关来源——
// 常量、flow 画像表、独立 settings 布尔、环境变量。要支持「skill 声明用哪些门」，
// 得先让**所有门都过同一个入口**，否则加声明只覆盖得到一部分。
//
// 本期只做「收口」：resolveGatePlan 复刻今天的判定，一个字节的行为都不变。
// 阶段的下一期才让它读 skill 声明。
// ---------------------------------------------------------------------------

/** 门 id 白名单（未知 id 一律拒绝应用声明，见设计稿 §4.1）。 */
// v1.21：`shotTable` 是 `plan` 的正式名（plan 是 story-short-generator 时代的叫法）；
// 两者都接受，解析时取「任一开就开」，回读统一显示 shotTable。老声明里的 plan 不会报错。
const GATE_ID_ALIASES = { plan: 'shotTable' }
// v1.22：新增两个「媒体审查门」——生成后要求人看过才允许下一步。
// 与逐镜自检门（shot）的区别：shot 是 **AI 抽帧自检**（技术护栏），
// imageReview / videoReview 是 **人看片确认**（创作判断）。两者独立、可同时开。
const GATE_IDS = ['h3', 'shotTable', 'plan', 'shot', 'config', 'approval', 'production', 'geography', 'space', 'capacity', 'imageReview', 'videoReview']
/** 把可能的别名归一成正式 id（未知 id 原样返回）。 */
function canonicalGateId(id) { return GATE_ID_ALIASES[id] || id }

/**
 * 解析本项目的门计划。
 *
 * 层级（高 → 低）：手动开关 > 多 skill 严格合并（OR）> 常量基线。
 * v1.21 起**不再有 flow 画像**这一层（决策 D1）。
 *
 * @returns {{ source: string, resolved: Record<string, boolean> }}
 */
function resolveGatePlan(project) {
  const settings = project?.settings || {}
  // ① 基线：契约门开、流程门关（常量，与"片型"无关）
  const base = defaultGateBase()

  const decl = normalizeGatesState(settings.gates)
  const sources = decl.sources
  const params = {}

  // ② 多 skill 严格合并：某道门只要**任一**声明要开，就开（宁多一道，不少一道）。
  //    没有任何声明提到它 → 回落到 flow 画像。
  if (sources.length) {
    for (const id of GATE_IDS) {
      const mentioned = sources.filter((src) => src.gates && src.gates[id] && typeof src.gates[id].on === 'boolean')
      if (!mentioned.length) continue
      base[id] = mentioned.some((src) => src.gates[id].on === true)
      // 门参数（如 h3.contract）取**第一个开着的**声明的值
      const paramSrc = mentioned.find((src) => src.gates[id].on === true && Object.keys(src.gates[id]).length > 1)
      if (paramSrc) {
        const { on, ...rest } = paramSrc.gates[id]
        params[id] = rest
      }
    }
  }

  // ②' 别名合并：plan 与 shotTable 是同一道门，取「任一开就开」
  for (const [alias, canon] of Object.entries(GATE_ID_ALIASES)) {
    if (base[alias] === true || base[canon] === true) { base[alias] = true; base[canon] = true }
  }

  // ③ 用户手动开关：最高优先（项目配置卡里的门开关就是写这里）
  //
  // 别名要**双向同步**：plan 与 shotTable 是同一道门。只做「别名 → 正式名」单向的话，
  // 用户在面板上勾 shotTable 时 plan 会留在旧值，两个勾选框显示不一致，而且
  // 后面按 plan 判定的代码读到的是错的。这里两个方向都写。
  for (const [id, v] of Object.entries(decl.manual)) {
    if (!GATE_IDS.includes(id) || typeof v !== 'boolean') continue
    base[id] = v
    const canon = canonicalGateId(id)
    if (canon !== id) base[canon] = v
    // 反向：写的是正式名 → 别名跟着走
    for (const [alias, c2] of Object.entries(GATE_ID_ALIASES)) {
      if (c2 === id) base[alias] = v
    }
  }

  // 需要人工确认的情形：合并结果**关掉了基线本来开着的门**（净损失保护）。
  // 基线只有契约门（h3/capacity），所以只有"关掉契约门"才需要确认——
  // 关掉流程门是常态（它们本来就默认关），不该打扰用户。
  const profileDefault = profileBaseline()
  const turnedOff = GATE_IDS.some((id) => profileDefault[id] === true && base[id] === false)
  const needsConfirm = sources.length > 0 && decl.confirmed !== true && turnedOff

  // 分镜模式（v1.23）：用户手动覆盖 > 最近一次 skill 声明 > 旧顶层字段 > text。
  const sbState = normalizeStoryboardState(decl.storyboard)
  let storyboardMode = sbState.mode
  let storyboardSource = sbState.manual ? (sbState.source || 'user') : 'default'
  if (!sbState.manual) {
    for (let i = sources.length - 1; i >= 0; i--) {
      const m = sources[i]?.storyboard?.mode
      if (STORYBOARD_MODES.includes(m)) { storyboardMode = m; storyboardSource = sources[i].id || 'skill'; break }
    }
    if (storyboardSource === 'default' && STORYBOARD_MODES.includes(settings?.storyboardMode)) {
      storyboardMode = settings.storyboardMode
      storyboardSource = 'legacy'
    }
  }

  return {
    source: sources.length === 0 ? 'baseline' : (sources.length === 1 ? sources[0].id : 'skills'),
    resolved: base,
    params,
    reason: sources.length === 1 ? (sources[0].reason || '')
      : sources.map((src) => `${src.id}：${src.reason || ''}`).join('；'),
    sources,
    manual: decl.manual,
    storyboard: { mode: storyboardMode, source: storyboardSource, manual: sbState.manual === true },
    confirmed: decl.confirmed === true,
    needsConfirm,
    autoConfirmed: decl.autoConfirmed === true,
    mergedSig: gatesSignature(base),
  }
}

/** 合并结果指纹：用来判断「要不要重新确认」——结果没变就不打扰用户。 */
function gatesSignature(resolved) {
  return GATE_IDS.map((id) => `${id}:${resolved[id] ? 1 : 0}`).join(',')
}

/**
 * 把 settings.gates 归一到当前结构（并兼容旧结构）。
 *
 * 旧结构（本稿之前）：{ source, gates, confirmed } —— 单一来源、后写覆盖。
 * 新结构：{ sources: [...], manual: {...}, confirmed, mergedSig }
 *   - 多来源**严格合并**（任一要开就开），符合「不同 skill 配置冲突以严格的为准」
 *   - manual 是用户在项目配置卡里的手动开关，优先级最高
 */
function normalizeGatesState(raw) {
  const empty = () => ({
    sources: [], manual: {}, storyboard: normalizeStoryboardState(null),
    confirmed: false, autoConfirmed: false, mergedSig: '',
  })
  if (!raw || typeof raw !== 'object') return empty()
  if (Array.isArray(raw.sources)) {
    return {
      sources: raw.sources.filter((x) => x && typeof x === 'object' && x.gates),
      manual: (raw.manual && typeof raw.manual === 'object') ? raw.manual : {},
      storyboard: normalizeStoryboardState(raw.storyboard),
      confirmed: raw.confirmed === true,
      autoConfirmed: raw.autoConfirmed === true,
      mergedSig: String(raw.mergedSig || ''),
    }
  }
  // 旧结构迁移
  if (raw.gates && typeof raw.gates === 'object') {
    return {
      sources: [{ id: raw.source || 'inline', gates: raw.gates, reason: raw.reason || '', hash: raw.hash || '' }],
      manual: {},
      storyboard: normalizeStoryboardState(raw.storyboard),
      confirmed: raw.confirmed === true,
      autoConfirmed: raw.autoConfirmed === true,
      mergedSig: '',
    }
  }
  // 局部 gates（例如 legacy 布尔刚迁出的 { manual: { space: true } }）：保留 manual / storyboard
  return {
    sources: [],
    manual: (raw.manual && typeof raw.manual === 'object') ? raw.manual : {},
    storyboard: normalizeStoryboardState(raw.storyboard),
    confirmed: raw.confirmed === true,
    autoConfirmed: raw.autoConfirmed === true,
    mergedSig: String(raw.mergedSig || ''),
  }
}

// ---------------------------------------------------------------------------
// skill 门声明（gates.json）——读取、校验、采纳
// 设计见 docs/skill-gate-manifest-design.md §4.1 / §8
// ---------------------------------------------------------------------------

/** 一份合法的门声明的架构。 */
const GATES_SCHEMA_VERSION = 1

/**
 * 校验并归一一份门声明。
 * 规则（故意从严）：
 *   - schemaVersion 必须等于 1
 *   - gates 的每个键必须是已知门 id（拼错要报错，不能静默忽略）
 *   - 每个门的 on 必须是布尔
 *   - reason 必填（人读；没有理由就关门的配置无法评审）
 */
function validateGatesDeclaration(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '门声明必须是对象' }
  }
  if (Number(raw.schemaVersion) !== GATES_SCHEMA_VERSION) {
    return { ok: false, error: `schemaVersion 必须是 ${GATES_SCHEMA_VERSION}` }
  }
  const src = raw.gates
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    return { ok: false, error: 'gates 必须是对象：{ <门id>: { on: boolean, ... } }' }
  }
  const unknown = Object.keys(src).filter((k) => !GATE_IDS.includes(k))
  if (unknown.length) {
    return { ok: false, error: `未知门 id：${unknown.join(', ')}（可用：${GATE_IDS.join(' / ')}）` }
  }
  const gates = {}
  for (const [id, val] of Object.entries(src)) {
    const v = val && typeof val === 'object' ? val : {}
    if (typeof v.on !== 'boolean') {
      return { ok: false, error: `gates.${id}.on 必须是布尔（写 true / false，不要写字符串）` }
    }
    gates[id] = { ...v, on: v.on }
  }
  if (!Object.keys(gates).length) return { ok: false, error: 'gates 不能为空对象' }
  const reason = String(raw.reason || '').trim()
  if (!reason) return { ok: false, error: 'reason 必填：一句话说明为什么要这样开/关门（评审用）' }
  // 可选：分镜模式声明（v1.23 起从项目配置移入门域）
  let storyboard = null
  if (raw.storyboard !== undefined) {
    if (!raw.storyboard || typeof raw.storyboard !== 'object' || Array.isArray(raw.storyboard)) {
      return { ok: false, error: 'storyboard 必须是对象：{ mode: "text" | "pencil" | "blockout3d" }' }
    }
    const mode = raw.storyboard.mode
    if (mode !== undefined && !STORYBOARD_MODES.includes(mode)) {
      return { ok: false, error: `storyboard.mode 非法：${String(mode)}（可用：${STORYBOARD_MODES.join(' / ')}）` }
    }
    if (mode !== undefined) storyboard = { mode }
  }
  return { ok: true, gates, reason, storyboard }
}

/** 找到某个 skill 的 gates.json（开发态优先工作区，其次安装目录）。 */
function findSkillGatesFile(skillName, root) {
  const name = String(skillName || '').trim()
  if (!name || /[\\/]/.test(name) || name.includes('..')) return null
  const candidates = [
    root ? join(root, 'skills', name, 'gates.json') : null,
    join(homedir(), '.dsh', 'skills', name, 'gates.json'),
    join(packageRoot, 'skills', name, 'gates.json'),
  ].filter(Boolean)
  return candidates.find((f) => existsSync(f)) || null
}

/** 读 + 校验某 skill 的门声明。 */
function readSkillGates(skillName, root) {
  const file = findSkillGatesFile(skillName, root)
  if (!file) return { ok: false, error: `找不到 skill「${skillName}」的 gates.json（查过工作区 / ~/.dsh/skills / 插件自带）` }
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    return { ok: false, error: `gates.json 解析失败：${e?.message || String(e)}` }
  }
  const v = validateGatesDeclaration(raw)
  if (!v.ok) return v
  const hash = createHash('sha256').update(`${JSON.stringify(raw)}\n`).digest('hex').slice(0, 16)
  return { ok: true, gates: v.gates, storyboard: v.storyboard || null, reason: v.reason, hash: 'sha256:' + hash, file }
}

/** 唯一入口：这道门在本项目是否启用。 */
function gateEnabled(project, id) {
  if (!GATE_IDS.includes(id)) return false
  return Boolean(resolveGatePlan(project).resolved[id])
}
// 破坏性配置变更（会让已有产物失效）。v1.23 起按「域」命名：
// 项目配置回答「怎么交付」，不回答「交付什么」——后者属于 skill 的 JSON。
// 说明：tier 变更**非破坏**（只换实现）；image.canvas 也是非破坏（只影响后续尺寸推导）。
const BREAKING_FIELDS = new Set([
  'aspectRatio', 'video.delivery', 'video.subtitles',
])
// 项目图片画布目标（契约 v2，见 docs/analysis/image-tier-resolution-contract.md §3.1）：
//   'follow-tier'      沿用档位默认目标面积（= 旧行为，默认值）
//   'area:<像素>'      项目级固定目标面积（按画布比例反解，面积守恒）
//   'longSide:<像素>'  项目级固定长边（按画布比例推导另一边）
// 优先级：单次显式 width/height > area > long_side > 项目 image.canvas > 档位默认。
const IMAGE_CANVAS_FOLLOW_TIER = 'follow-tier'
/** 解析图片画布目标：'follow-tier' → null（不覆盖档位），'area:<px>' / 'longSide:<px>' → {type,value}。 */
function parseImageCanvasTarget(raw) {
  const s = String(raw == null ? '' : raw).trim()
  const m = /^(area|longSide):(\d+)$/.exec(s)
  if (!m) return null
  const value = Number(m[2])
  if (!Number.isFinite(value) || value <= 0) return null
  return { type: m[1], value }
}
/** 规范化 image.canvas：非法值回落 'follow-tier'（不静默保留坏值）。 */
function normalizeImageCanvas(raw) {
  const s = String(raw == null ? '' : raw).trim()
  if (s === IMAGE_CANVAS_FOLLOW_TIER) return s
  return parseImageCanvasTarget(s) ? s : IMAGE_CANVAS_FOLLOW_TIER
}
// 项目配置只保留「怎么交付」与「生成口径」：
//   - 画幅（跨域）/ 图片档位 + 尺寸口径 / 视频档位 + 交付路线 + 字幕 + 提示词契约
// 已删除（v1.22）：duration / audioMode / reviewMode / voicePlan / language / style / bgmMode；
// 已删除（v1.23 本方案）：characterCardVariant / maxSegmentSeconds / 顶层 storyboardMode。
// 门（shotGate / spaceGate / geographyGate / storyboardMode / promptContract）归 gates 域。
const SETTINGS_SCHEMA_VERSION = 3
const STORYBOARD_MODES = ['text', 'pencil', 'blockout3d']
const SETTINGS_DEFAULTS = {
  aspectRatio: '16:9',
  image: { tier: 'balanced', canvas: IMAGE_CANVAS_FOLLOW_TIER },
  video: {
    tier: 'balanced',
    delivery: 'native',
    subtitles: 'none',
    promptContract: '',
  },
}

function pickEnum(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback
}

/** 提示词契约：字符串 id 或内联对象；空值/非法一律归成 ''（= 按形状兜底）。 */
function normalizePromptContractValue(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return { ...v }
  if (typeof v === 'string') return v.trim()
  if (Array.isArray(v)) return { id: 'inline', requiredSections: v.map(String) }
  return ''
}

/** 分镜模式状态：{ mode, manual, source }（门域）。 */
function normalizeStoryboardState(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    mode: STORYBOARD_MODES.includes(src.mode) ? src.mode : 'text',
    manual: src.manual === true,
    source: typeof src.source === 'string' && src.source ? src.source : 'default',
  }
}

/**
 * 规范化 settings（缺省值 / 枚举 / 一致性 / v3 迁移）。不写盘，纯函数。
 * v3 结构：{ aspectRatio, image:{tier,canvas}, video:{tier,delivery,subtitles,promptContract}, gates }
 * 旧平铺键（mode / imageTier / imageCanvas / delivery / subtitles / promptContract）读取时投影。
 */
function normalizeSettings(input, { project = null, root = '' } = {}) {
  const src = input && typeof input === 'object' ? input : {}
  const out = { ...SETTINGS_DEFAULTS, ...src }
  out.aspectRatio = typeof out.aspectRatio === 'string' && out.aspectRatio.trim() ? out.aspectRatio.trim() : '16:9'

  // ---- image / video 域：嵌套优先，旧平铺键兜底 ----
  const imageSrc = src.image && typeof src.image === 'object' && !Array.isArray(src.image) ? src.image : {}
  const videoSrc = src.video && typeof src.video === 'object' && !Array.isArray(src.video) ? src.video : {}
  const image = {
    tier: imageSrc.tier !== undefined ? imageSrc.tier : src.imageTier,
    canvas: imageSrc.canvas !== undefined ? imageSrc.canvas : src.imageCanvas,
  }
  const video = {
    tier: videoSrc.tier !== undefined ? videoSrc.tier : src.mode,
    delivery: videoSrc.delivery !== undefined ? videoSrc.delivery : src.delivery,
    subtitles: videoSrc.subtitles !== undefined ? videoSrc.subtitles : src.subtitles,
    promptContract: videoSrc.promptContract !== undefined ? videoSrc.promptContract : src.promptContract,
  }
  out.image = {
    tier: pickEnum(image.tier, TIERS, 'balanced'),
    canvas: normalizeImageCanvas(image.canvas),
  }
  out.video = {
    tier: pickEnum(video.tier, TIERS, 'balanced'),
    delivery: pickEnum(video.delivery, DELIVERY_VALUES, 'native'),
    subtitles: pickEnum(video.subtitles, ['none', 'burned-in'], 'none'),
    promptContract: normalizePromptContractValue(video.promptContract),
  }
  delete out.mode
  delete out.imageTier
  delete out.imageCanvas
  delete out.delivery
  delete out.subtitles
  delete out.promptContract
  delete out.characterCardVariant
  delete out.maxSegmentSeconds

  // ---- 门域：legacy 布尔字段迁进 gates.manual ----
  {
    const legacy = {
      shot: src.shotGate === 'verdict' || src.shotGate === 'frames' ? true : (src.shotGate === 'off' ? false : undefined),
      space: src.spaceGate === true || String(src.spaceGate).toLowerCase() === 'true' ? true : (src.spaceGate === false ? false : undefined),
      geography: src.geographyGate === true || String(src.geographyGate).toLowerCase() === 'true' ? true : (src.geographyGate === false ? false : undefined),
    }
    const moved = Object.entries(legacy).filter(([, v]) => v !== undefined)
    if (moved.length) {
      const g = out.gates && typeof out.gates === 'object' ? { ...out.gates } : {}
      const manual = { ...(g.manual || {}) }
      for (const [id, v] of moved) if (!(id in manual)) manual[id] = v
      g.manual = manual
      out.gates = g
    }
    delete out.shotGate
    delete out.spaceGate
    delete out.geographyGate
  }

  // v1.21：flow 字段删除。老项目读到的历史 flow 值**冻结成一份 inline 门声明**，
  // 保证门集逐位不变（见 refactor-skill-first-architecture.md §4.3.6）。
  if (out.flow !== undefined && out.flow !== null && out.flow !== '') {
    const legacy = LEGACY_FLOW_VALUES.includes(out.flow) ? out.flow : 'free'
    const existing = normalizeGatesState(src.gates)
    if (!existing.sources.length) {
      const gates = {}
      for (const id of LEGACY_FLOW_GATES[legacy]) gates[id] = { on: true }
      out.gates = {
        sources: [{
          id: `migrated:${legacy}`,
          gates,
          reason: `从旧片型画像 ${legacy} 迁移（v1.21 起片型字段已移除，门集保持不变）`,
        }],
        manual: existing.manual,
        confirmed: true,
        autoConfirmed: true,
        mergedSig: '',
      }
    }
  }
  delete out.flow

  // ---- 分镜模式：顶层旧键迁进门域（用户手动覆盖）----
  const gates = normalizeGatesState(out.gates)
  if (src.storyboardMode !== undefined && gates.storyboard.manual !== true) {
    const mode = STORYBOARD_MODES.includes(src.storyboardMode) ? src.storyboardMode : 'text'
    if (mode !== 'text') gates.storyboard = { mode, manual: true, source: 'migrated' }
  }
  out.gates = gates
  delete out.storyboardMode

  const rawGroupOrder = Array.isArray(src.groupOrder)
    ? src.groupOrder.filter((g) => typeof g === 'string' && g.trim()).map((g) => g.trim())
    : (Array.isArray(out.groupOrder) ? out.groupOrder : null)
  if (rawGroupOrder) {
    out.groupOrder = rawGroupOrder.includes(CONFIG_GROUP) ? rawGroupOrder : [CONFIG_GROUP, ...rawGroupOrder]
  } else {
    // 显式 delete：留下 `groupOrder: undefined` 会让工具输出的 JSON 往返不一致（lossless JSON 校验失败）
    delete out.groupOrder
  }
  out.schemaVersion = SETTINGS_SCHEMA_VERSION
  out.rev = Number.isInteger(out.rev) && out.rev >= 0 ? out.rev : 0
  out.breakingRev = Number.isInteger(out.breakingRev) && out.breakingRev >= 0 ? out.breakingRev : 0
  out.configured = out.configured === true
  out.meta = out.meta && typeof out.meta === 'object' ? out.meta : {}
  out.series = out.series && typeof out.series === 'object' ? out.series : undefined
  if (!out.series) delete out.series
  return out
}

/** 生成口径（唯一读入口）：所有生成 / 后处理 / 预检都从它取档位。 */
function generationProfileOf(project) {
  const s = normalizeSettings(project?.settings)
  return {
    image: { tier: s.image.tier, canvas: s.image.canvas },
    video: { tier: s.video.tier, delivery: s.video.delivery },
  }
}

/**
 * 分镜模式解析（门域）：用户手动覆盖 > 最近一次 skill 声明 > 旧顶层字段 > text。
 * 4 处分镜模式门与配置卡/面板都读它。
 */
function storyboardModeOf(project) {
  return resolveGatePlan(project).storyboard.mode
}

/** 提示词契约（唯一读入口）：项目声明优先，缺省按视频形状兜底。 */
function promptContractOf(project, shape = '') {
  const s = normalizeSettings(project?.settings)
  if (s.video.promptContract) return s.video.promptContract
  return shape === 'i2v' ? 'minimax-h3-i2va' : 'minimax-h3-ref2va'
}

const CONFIG_FIELD_ROWS = [
  // v1.23：项目配置只列「生成口径 + 交付」。内容类（语言/风格/BGM/时长/声线）在 skill 的 JSON；
  // 门开关与分镜模式在 gates 域（配置卡的门区块展示）。
  ['aspectRatio', '画幅'],
  ['video.tier', '视频档位'],
  ['video.delivery', '交付画质'],
  ['video.subtitles', '字幕'],
  ['image.tier', '图片档位'],
  ['image.canvas', '图片画布'],
]

const CONFIG_IMPACT_NOTES = {
  aspectRatio: '已出卡片/分镜/片段比例不对',
  'video.tier': '非破坏性（只换后续实现；已有片段保持原档，拼接会被混档门拦）',
  'video.delivery': '交付路线变化（目标分辨率与是否重画都会变；regen* 会重画内容、需抽帧核对）',
  'video.subtitles': '提示词与成片是否带字',
  'image.tier': '非破坏性（已有卡片仍有效）',
  'image.canvas': '非破坏性（只影响后续图片尺寸推导，已有卡片仍有效）',
}

/** 按点号路径取配置值（image.tier / video.delivery …）。 */
function getConfigField(settings, key) {
  const parts = String(key).split('.')
  let cur = settings
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[p]
  }
  return cur
}

function configValueLabel(key, value) {
  if (key === 'spaceGate' || key === 'geographyGate') return value === true ? '开启' : '关闭'
  if (value === '' || value == null) return '（未设）'
  if (key === 'video.delivery') return `${value} — ${DELIVERY_LABELS[value] || '未知路线'}`
  return String(value)
}

/** 配置卡正文（由 settings 生成，不手改）。 */
function renderConfigMarkdown(settings) {
  const meta = settings.meta || {}
  const sources = meta.sources || {}
  const locked = new Set(Array.isArray(meta.locked) ? meta.locked : [])
  const header = [
    `## ${CONFIG_CARD_TITLE}`,
    '',
    `- 配置版本 rev ${settings.rev} · 更新者 ${meta.updatedBy || 'default'}`,
    `- 状态：${settings.configured ? '已配置' : '未配置'}${locked.size ? ' · 锁定字段：' + [...locked].join(' / ') : ''}`,
    '',
    '| 项 | 值 | 来源 | 改动影响 |',
    '|---|---|---|---|',
  ]
  const rows = CONFIG_FIELD_ROWS.map(([key, label]) => {
    const src = locked.has(key) ? '系列锁定' : (sources[key] || 'default')
    return `| ${label} | ${configValueLabel(key, getConfigField(settings, key))} | ${src} | ${CONFIG_IMPACT_NOTES[key] || ''} |`
  })
  return [
    ...header,
    ...rows,
    '',
    ...renderGatesSection(settings),
    '',
    '> 本卡由系统维护，直接改文本会被拒绝。改配置请在画布点「⚙ 配置」，或让 Agent 调用 canvas_set_state。',
  ].join('\n')
}

/**
 * 配置卡里的「门开关」区块。
 *
 * 这是门开关在画布上的**唯一可见入口**：每道门一行，写明当前开关、来源与理由。
 * 手动开关（`gateOverrides`）优先级最高，压过所有 skill 声明——skill 只能建议，
 * 用户永远能一票否决。
 */
function renderGatesSection(settings) {
  const plan = resolveGatePlan({ settings })
  const manual = plan.manual || {}
  const lines = [
    `### 门开关（${plan.source === 'baseline' ? '按缺省基线（契约门开 / 流程门关）' : plan.source}）`,
    '',
    `- 分镜模式：**${plan.storyboard?.mode || 'text'}**（来源：${plan.storyboard?.source || 'default'}${plan.storyboard?.manual ? ' · 用户手动' : ''}）`,
    '',
    '| 门 | 当前 | 来源 | 说明 |',
    '|---|---|---|---|',
  ]
  // 顺序与文案都取自 GATE_CATALOG（与「⚙ 配置」面板同源，防漂）
  for (const gate of GATE_CATALOG) {
    const id = gate.id
    const on = plan.resolved[id] === true
    const isManual = typeof manual[id] === 'boolean'
    const fromSkill = (plan.sources || []).filter((src) => src.gates && src.gates[id])
    // v1.21：flow 已删除，「片型画像」这个来源不存在了 → 改成「缺省基线」
    const src = isManual ? '**手动**'
      : fromSkill.length ? fromSkill.map((x) => x.id).join(' / ')
        : (gate.default === true ? '**契约门（恒开）**' : '缺省基线')
    lines.push(`| ${gate.zh} | ${on ? '开' : '关'} | ${src} | ${gate.note} |`)
  }
  if (plan.needsConfirm) {
    lines.push('', '> ⚠ 合并结果还没人确认过：下一个生成请求会被拒一次，先问用户再 `gatesConfirmed=true`。')
  } else if (plan.autoConfirmed) {
    lines.push('', '> 当前合并结果只加严/等价，无需人工确认（若有 skill 关掉默认门才需要）。')
  }
  return lines
}

// ---------------------------------------------------------------------------
// 门的**唯一**人读定义（配置卡与画布「⚙ 配置」面板都从这里读）
//
// v1.21 之前的教训：这份清单曾在 studio/app.js 里硬编码过一份（GATE_LABELS），
// 结果前端显示 8 道旧门、后端已有 10 道（含 capacity / shotTable），文案还停在
// 「七列镜头表」「要求配置卡」这些旧世界说法。**两处各自维护一份 = 必然漂。**
// 现在前端只渲染这里给的东西。
// ---------------------------------------------------------------------------
const GATE_CATALOG = [
  { id: 'h3', zh: 'H3 提示词契约', kind: 'contract',
    note: '校验视频提示词的分段结构（关掉也可能白烧采样）。缺省契约是 free——不猜结构，谁声明谁负责',
    default: true },
  { id: 'capacity', zh: '容量（帧数上下限）', kind: 'contract',
    note: '帧数必须在实现的训练区间内且落在网格上，否则直接拒绝并给最近可用帧数（防白烧采样）',
    default: true },
  { id: 'imageReview', zh: '图片人工审查', kind: 'flow',
    note: '每张图生成后要人看过确认，才允许继续下一步。与「逐镜自检」不同：那个是 AI 抽帧核，这个是人看片',
    default: false },
  { id: 'videoReview', zh: '视频人工审查', kind: 'flow',
    note: '每段视频生成后：先由 AI 抽帧自检（shot 门），再要人确认。人没点头不放下一步',
    default: false },
  { id: 'shotTable', zh: '镜头表一致性', kind: 'flow',
    note: '按镜头表逐条对账台词 / 时长 / 声线。这是「七列镜头表」那套流程的词汇，只由声明它的 skill 打开',
    default: false },
  { id: 'plan', zh: '镜头表一致性（旧名 plan）', kind: 'flow',
    note: 'shotTable 的别名，两者等价。老 gates.json 里写 plan 仍然有效',
    default: false },
  { id: 'shot', zh: '逐镜自检', kind: 'flow',
    note: '每镜渲完必须抽帧核对（canvas_record_check pass）才能渲下一镜。像素层护栏，但按「门权交给 skill」默认关',
    default: false },
  { id: 'config', zh: '项目配置', kind: 'flow',
    note: '要求先建项目配置卡；关掉时不做项目级缺省注入。v1.21 起默认关（外部 skill 零误伤）',
    default: false },
  { id: 'approval', zh: '创作批准', kind: 'flow',
    note: '资产卡 / 镜头表 / 分镜 / 片段需人工批准（绑定真实 ask 回执）',
    default: false },
  { id: 'production', zh: '系列制片', kind: 'flow',
    note: '系列模式校验制片阶段与集制作包版本（读 series/production-state.json）',
    default: false },
  { id: 'geography', zh: '空间地理', kind: 'flow',
    note: '校验镜头表的墙位字段与地标可见性（空间地理卡的词汇）',
    default: false },
  { id: 'space', zh: '空间对账', kind: 'flow',
    note: '同场景续接 / 硬切镜要做跨镜空间对账',
    default: false },
]

/** 门的中文名（配置卡用）。由 GATE_CATALOG 派生，不再单独维护。 */
const GATE_IDS_ZH = Object.fromEntries(GATE_CATALOG.map((g) => [g.id, g.zh]))

/** 一句话说清「关掉它意味着什么」（配置卡用）。同样从 GATE_CATALOG 派生。 */
const GATE_NOTES = Object.fromEntries(GATE_CATALOG.map((g) => [g.id, g.note]))

function configCardId(sessionId) {
  return CONFIG_CARD_PREFIX + sessionId
}

function findConfigCard(project) {
  return (project?.nodes || []).find((n) => n?.params?.configCard) || null
}

function upsertConfigCard(project, settings, sessionId) {
  const id = configCardId(sessionId)
  const content = renderConfigMarkdown(settings)
  let node = (project.nodes || []).find((n) => n.id === id || n?.params?.configCard) || null
  if (!node) {
    const minOrder = project.nodes.reduce((m, n) => Math.min(m, Number(n.order) || 0), 0)
    node = {
      id,
      kind: 'text',
      title: CONFIG_CARD_TITLE,
      content,
      media: '',
      group: CONFIG_GROUP,
      params: {},
      status: 'ready',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      order: minOrder - 1,
    }
    project.nodes.push(node)
  }
  node.kind = 'text'
  node.title = CONFIG_CARD_TITLE
  node.content = content
  node.media = ''
  node.group = CONFIG_GROUP
  node.status = 'ready'
  node.params = {
    ...(node.params || {}),
    configCard: true,
    configRev: settings.rev,
    config: JSON.parse(JSON.stringify(settings)),
  }
  return node
}

/** 配置变更影响面（给 UI/工具返回一个可读的数字）。 */
function computeConfigImpact(project, changed = []) {
  const nodes = (project?.nodes || []).filter((n) => !n?.params?.configCard)
  return {
    changed: [...new Set(changed)],
    images: nodes.filter((n) => n.kind === 'image').length,
    videos: nodes.filter((n) => n.kind === 'video').length,
    tables: nodes.filter((n) => n.kind === 'table').length,
    total: nodes.length,
  }
}

function configChangedFields(prev, next) {
  const keys = new Set([...Object.keys(prev || {}), ...Object.keys(next || {})])
  const out = []
  for (const k of keys) {
    if (k === 'meta' || k === 'rev' || k === 'breakingRev' || k === 'configured') continue
    // image / video 是域：逐字段比较并输出点号路径（否则改一个 tier 会被记成整域变更）
    if (k === 'image' || k === 'video') {
      const a = prev?.[k] || {}
      const b = next?.[k] || {}
      for (const f of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (JSON.stringify(a[f]) !== JSON.stringify(b[f])) out.push(`${k}.${f}`)
      }
      continue
    }
    if (JSON.stringify(prev?.[k]) !== JSON.stringify(next?.[k])) out.push(k)
  }
  return out
}

/** 把配置卡导出成 .html（送达链路读 node.file）；失败不影响配置保存。 */
async function exportConfigCard(root, sessionId, node) {
  try {
    const out = await exportTextNode(root, sessionId, node.id, node.title, node.kind, node.group, node.content)
    node.file = out.rel
  } catch (error) {
    console.warn('[dsh-short-video-studio] 配置卡导出失败（不影响保存）:', error?.message || error)
  }
}

/**
 * 唯一配置写入口：校验 + 交叉规则 + rev/breakingRev + 配置卡同步 + 落盘。
 * - source: user | agent | package | migration
 * - expectedRev: 乐观并发；不一致抛 code=CONFIG_REV_CONFLICT（errors.settings 带最新配置）
 */
async function applyProjectConfig(root, sessionId, patch = {}, opts = {}) {
  const source = ['user', 'agent', 'package', 'migration'].includes(opts.source) ? opts.source : 'agent'
  const project = await loadProject(root, sessionId)
  const prev = normalizeSettings(project.settings, { project, root })
  if (opts.expectedRev !== undefined && opts.expectedRev !== null && Number(opts.expectedRev) !== prev.rev) {
    const error = new Error(`配置已被更新（当前 rev ${prev.rev}，你看到的是 rev ${opts.expectedRev}）`)
    error.code = 'CONFIG_REV_CONFLICT'
    error.settings = prev
    throw error
  }
  const cleanPatch = {}
  const warnings = []
  // 旧平铺键 → 新嵌套域（v1.23 迁移期兼容；写入口统一收敛成 image / video）
  const FLAT_ALIASES = {
    mode: ['video', 'tier'],
    videoTier: ['video', 'tier'],
    imageTier: ['image', 'tier'],
    imageCanvas: ['image', 'canvas'],
    delivery: ['video', 'delivery'],
    subtitles: ['video', 'subtitles'],
    promptContract: ['video', 'promptContract'],
  }
  const aliased = { image: {}, video: {} }
  for (const [k, v] of Object.entries(patch && typeof patch === 'object' ? patch : {})) {
    if (k === 'sessionId' || k === 'workspaceId') continue
    if (k === 'image' || k === 'video') {
      if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(aliased[k], v)
      else if (v !== undefined) warnings.push(`${k} 必须是对象（{ tier, … }），本次忽略`)
      continue
    }
    const alias = FLAT_ALIASES[k]
    if (alias) {
      aliased[alias[0]][alias[1]] = v
      if (k === 'mode') warnings.push('canvas_set_state(mode=…) 已改名 videoTier（v1.23 起档位在 video.tier）')
      if (k === 'imageTier') warnings.push('canvas_set_state(imageTier=…) 已改名 image={{tier}}（v1.23 起档位在 image.tier）')
      continue
    }
    cleanPatch[k] = v
  }
  if (Object.keys(aliased.image).length) cleanPatch.image = { ...(cleanPatch.image || {}), ...aliased.image }
  if (Object.keys(aliased.video).length) cleanPatch.video = { ...(cleanPatch.video || {}), ...aliased.video }
  // ---- 门声明：入口参数翻译成 settings.gates（多来源 + 用户手动开关 + 确认态）----
  if (cleanPatch.gatesFromSkill !== undefined || cleanPatch.gatePlan !== undefined
    || cleanPatch.gatesConfirmed !== undefined || cleanPatch.gateOverrides !== undefined) {
    const prevDecl = normalizeGatesState(prev.gates)
    let sources = prevDecl.sources.slice()
    const upsertSource = (entry) => {
      const i = sources.findIndex((x) => x.id === entry.id)
      if (i >= 0) sources[i] = entry
      else sources.push(entry)
    }

    if (cleanPatch.gatesFromSkill !== undefined) {
      const skillName = String(cleanPatch.gatesFromSkill || '').trim()
      if (!skillName) {
        warnings.push('gatesFromSkill 为空，未采纳任何声明')
      } else {
        const r = readSkillGates(skillName, root)
        if (!r.ok) throw Object.assign(new Error(`门声明未应用：${r.error}`), { code: 'GATES_INVALID' })
        upsertSource({
          id: `skill:${skillName}`,
          file: r.file,
          hash: r.hash,
          reason: r.reason,
          gates: r.gates,
          ...(r.storyboard ? { storyboard: r.storyboard } : {}),
          at: Date.now(),
        })
        const allOff = Object.values(r.gates).every((g) => g.on === false)
        if (allOff) {
          warnings.push(`门声明（${skillName}）把全部 ${Object.keys(r.gates).length} 道门都关掉了——插件不再为它提供流程保护（reason：${r.reason}）`)
        }
        if (r.gates.h3 && typeof r.gates.h3.contract === 'string' && r.gates.h3.contract.trim()) {
          cleanPatch.video = { ...(cleanPatch.video || {}), promptContract: r.gates.h3.contract.trim() }
        }
      }
    } else if (cleanPatch.gatePlan !== undefined) {
      const v = validateGatesDeclaration({ schemaVersion: GATES_SCHEMA_VERSION, ...(cleanPatch.gatePlan || {}) })
      if (!v.ok) throw Object.assign(new Error(`门声明未应用：${v.error}`), { code: 'GATES_INVALID' })
      upsertSource({ id: 'inline', file: '', hash: '', reason: v.reason, gates: v.gates, ...(v.storyboard ? { storyboard: v.storyboard } : {}), at: Date.now() })
      if (v.gates.h3 && typeof v.gates.h3.contract === 'string' && v.gates.h3.contract.trim()) {
        cleanPatch.video = { ...(cleanPatch.video || {}), promptContract: v.gates.h3.contract.trim() }
      }
    }

    // 用户手动开关：项目配置卡上的勾选框写这里，优先级高于一切 skill 声明
    let manual = { ...prevDecl.manual }
    if (cleanPatch.gateOverrides && typeof cleanPatch.gateOverrides === 'object') {
      for (const [id, v] of Object.entries(cleanPatch.gateOverrides)) {
        if (!GATE_IDS.includes(id)) throw Object.assign(new Error(`门开关未应用：未知门 id「${id}」（可用：${GATE_IDS.join(' / ')}）`), { code: 'GATES_INVALID' })
        if (v === null) delete manual[id]
        else if (typeof v === 'boolean') manual[id] = v
        else throw Object.assign(new Error(`门开关未应用：gateOverrides.${id} 必须是布尔或 null`), { code: 'GATES_INVALID' })
      }
    }

    cleanPatch.gates = { sources, manual, storyboard: prevDecl.storyboard, confirmed: false, confirmedAt: null, autoConfirmed: false, mergedSig: prevDecl.mergedSig }
    if (cleanPatch.gatesConfirmed !== undefined) {
      cleanPatch.gates.confirmed = cleanPatch.gatesConfirmed === true
      cleanPatch.gates.confirmedAt = cleanPatch.gates.confirmed === true ? Date.now() : null
    }
    delete cleanPatch.gatesFromSkill
    delete cleanPatch.gatePlan
    delete cleanPatch.gatesConfirmed
    delete cleanPatch.gateOverrides
  }
  // 分镜模式：写门域的用户手动覆盖（STEP 0 的 pencil / blockout3d 就靠这条入口表达）
  if (cleanPatch.storyboardMode !== undefined) {
    const rawMode = cleanPatch.storyboardMode
    const mode = STORYBOARD_MODES.includes(rawMode) ? rawMode : 'text'
    if (mode !== rawMode) warnings.push(`分镜模式 "${String(rawMode)}" 非法，已回落 text（可用：${STORYBOARD_MODES.join(' / ')}）`)
    const baseGates = normalizeGatesState(cleanPatch.gates !== undefined ? cleanPatch.gates : prev.gates)
    cleanPatch.gates = { ...baseGates, storyboard: { mode, manual: true, source: 'user' } }
    delete cleanPatch.storyboardMode
  }
  const merged = {
    ...prev,
    ...cleanPatch,
    image: { ...prev.image, ...(cleanPatch.image || {}) },
    video: { ...prev.video, ...(cleanPatch.video || {}) },
    ...(cleanPatch.gates !== undefined ? { gates: cleanPatch.gates } : {}),
  }
  const next = normalizeSettings(merged, { project, root })
  // 声明如果**没有关掉任何默认开启的门**（等价或纯加严），就不该留下「未确认」的悬空状态：
  // 直接标成自动确认，并把依据写进账本，读回来一目了然。
  if (next.gates) {
    const probe = resolveGatePlan({ settings: next })
    const prevSig = normalizeGatesState(prev.gates).mergedSig
    // 合并结果变了（新 skill 加入 / 手动开关改动）→ 之前的确认作废，需要再看一眼
    if (probe.mergedSig !== prevSig) {
      next.gates = { ...next.gates, mergedSig: probe.mergedSig, confirmed: next.gates.confirmed === true && prevSig === '' ? true : next.gates.confirmed }
    }
    if (next.gates.confirmed !== true) {
      if (!probe.needsConfirm) {
        next.gates = {
          ...next.gates,
          confirmed: true,
          confirmedAt: Date.now(),
          autoConfirmed: true,
          autoReason: '没有关掉缺省基线本来开着的门（等价或纯加严），无需人工确认',
        }
      }
    } else {
      next.gates = { ...next.gates, mergedSig: probe.mergedSig }
    }
  }
  // v1.21：flow 已移除。老调用方仍传 flow= 时不报错，但明确告警（不静默吞掉）。
  if (cleanPatch.flow !== undefined) {
    warnings.push('片型 flow 已在 v1.21 移除（决策 D1）：门集改由 skill 的 gates.json 声明或 gateOverrides 决定。本次传入的 flow 被忽略')
  }
  if (next.video.subtitles === 'burned-in' && next.video.tier !== 'quality') {
    warnings.push('画面内字幕建议用 quality 档（fast/balanced 实测不稳）')
  }
  if (cleanPatch.image && cleanPatch.image.canvas !== undefined
    && normalizeImageCanvas(cleanPatch.image.canvas) !== String(cleanPatch.image.canvas).trim()) {
    warnings.push(`图片画布 image.canvas="${cleanPatch.image.canvas}" 非法，已回落 ${IMAGE_CANVAS_FOLLOW_TIER}（可用：follow-tier / area:<像素> / longSide:<像素>）`)
  }
  next.configured = true
  if (!next.groupOrder) next.groupOrder = [CONFIG_GROUP]
  const changed = configChangedFields(prev, next)
  if (!prev.configured && next.configured) changed.push('configured')
  if (changed.length) {
    next.rev = prev.rev + 1
    if (changed.some((f) => BREAKING_FIELDS.has(f))) {
      next.breakingRev = next.rev
      // 期 2：记一条**破坏性变更台账**。节点只记 configRev，单靠它无法判断
      // 「我生成之后有没有发生过破坏性变更」（configRev < breakingRev 会把"在破坏之前生成"
      // 和"在破坏之后生成"混在一起）。这张表让 graph.js 的判定变成确定性的。
      next.meta = {
        ...(next.meta || {}),
        configHistory: [
          ...((next.meta?.configHistory) || []),
          { rev: next.rev, at: new Date().toISOString(), fields: changed.filter((f) => BREAKING_FIELDS.has(f)) },
        ].slice(-50),
      }
    }
    next.meta = {
      ...(next.meta || {}),
      updatedAt: new Date().toISOString(),
      updatedBy: source,
      sources: {
        ...(next.meta?.sources || {}),
        ...Object.fromEntries(changed.filter((f) => f !== 'configured').map((f) => [f, source])),
      },
    }
  } else {
    next.rev = prev.rev
  }
  project.settings = next
  // 破坏性配置变更（画幅/风格/角色卡版本/字幕/音频…）让所有创作批准作废：
  // 旧卡、旧镜头表、旧分镜、旧片段都不再可信，必须重做并重新确认。
  if (changed.some((f) => BREAKING_FIELDS.has(f))) project.approvals = {}
  const prevCard = findConfigCard(project)
  const prevContent = prevCard?.content || ''
  const card = upsertConfigCard(project, next, sessionId)
  if (card.content !== prevContent || !card.file) await exportConfigCard(root, sessionId, card)
  await saveProject(root, sessionId, project)
  return {
    ok: true,
    rev: next.rev,
    cardNodeId: card.id,
    changed: [...new Set(changed)],
    warnings,
    impact: computeConfigImpact(project, changed),
  }
}

function nextOrder(nodes) {
  return nodes.reduce((m, n) => Math.max(m, Number(n.order) || 0), -1) + 1
}

// ---------------------------------------------------------------------------
// workspace / session 解析
// ---------------------------------------------------------------------------

/**
 * 解析会话工作区根目录。
 * 优先级：显式 workspaceId → agent 会话 cwd → workspaceRegistry 会话成员扫描。
 */
function resolveSessionRoot(ctx, sessionId, workspaceId, exec) {
  const sid = sessionId || exec?.agent?.id
  if (!sid) throw HttpError(400, 'sessionId required')

  if (workspaceId) {
    const w = ctx.workspaceRegistry.get(workspaceId)
    if (w) return { sessionId: sid, root: w.path, workspaceId: String(w.id) }
  }

  const cwd = exec?.agent?.session?.meta?.cwd
  if (cwd) return { sessionId: sid, root: cwd, workspaceId: '' }

  for (const w of ctx.workspaceRegistry.list()) {
    if (w.sessionIds.includes(sid)) return { sessionId: sid, root: w.path, workspaceId: String(w.id) }
  }

  throw HttpError(404, 'workspace not found for session ' + sid)
}

// ---------------------------------------------------------------------------
// 归档搬迁：DSH 的「归档会话」只在 registry 里加一个 flag（不碰工作区文件）。
// 这里订阅 domain/changed 的 workspace.global put，把 <工作区>/canvas/<sid>
// 搬到配置的 archiveRoot，取消归档再从归档路径搬回工作区。
// archiveRoot 为空 = 不迁移（与旧行为完全一致）。
// ---------------------------------------------------------------------------

/** 设置页「最近操作」环形缓冲（进程内，重启即空）。 */
const archiveRecent = []
const ARCHIVE_RECENT_MAX = 30

function recordArchiveOp(entry) {
  archiveRecent.unshift({ at: new Date().toISOString(), ...entry })
  if (archiveRecent.length > ARCHIVE_RECENT_MAX) archiveRecent.length = ARCHIVE_RECENT_MAX
}

/** 归档路径（规范化后）。'' = 未配置 → 关闭；null = 非法（相对路径）。 */
function configuredArchiveRoot() {
  return normalizeArchiveRoot(getCfg().archiveRoot)
}

/** 会话 → 工作区记录。归档不动 workspace.sessionIds，所以归档中的会话仍能查到归属。 */
function workspaceOfSession(ctx, sessionId) {
  const sid = String(sessionId)
  for (const w of ctx.workspaceRegistry.list()) {
    if ((w.sessionIds || []).some((id) => String(id) === sid)) return w
  }
  return undefined
}

const ARCHIVE_MOVED_STATUSES = new Set(['moved', 'copied', 'merged', 'deduped', 'conflict'])

/** 归档一个会话的画布目录；返回迁移结果并记入最近操作。 */
async function archiveOneSession(ctx, sessionId) {
  const archiveRoot = configuredArchiveRoot()
  if (!archiveRoot) return { status: 'disabled' }
  const sid = String(sessionId)
  const ws = workspaceOfSession(ctx, sid)
  if (!ws) {
    recordArchiveOp({ action: 'archive', sessionId: sid, status: 'no-workspace' })
    return { status: 'no-workspace' }
  }
  const stats = await dirStats(join(ws.path, CANVAS_DIR, sid))
  const res = await archiveSessionDir({ workspacePath: ws.path, sessionId: sid, archiveRoot, canvasDirName: CANVAS_DIR })
  if (ARCHIVE_MOVED_STATUSES.has(res.status)) {
    await updateArchiveIndex(archiveRoot, sid, {
      workspaceId: String(ws.id), workspaceTitle: ws.title || '', workspacePath: ws.path,
      archivedAt: new Date().toISOString(), status: res.status,
      files: stats?.files ?? null, bytes: stats?.bytes ?? null,
    }).catch((error) => {
      recordArchiveOp({ action: 'index', sessionId: sid, status: 'error', error: String(error?.message || error) })
    })
  }
  recordArchiveOp({
    action: 'archive', sessionId: sid, status: res.status, via: res.via || '',
    files: stats?.files ?? null, bytes: stats?.bytes ?? null,
    workspaceTitle: ws.title || '', workspacePath: ws.path,
    ...(res.renamed ? { renamed: res.renamed } : {}),
  })
  return res
}

/** 取消归档：把归档区里的画布目录搬回工作区（工作区未知时用索引兜底定位）。 */
async function restoreOneSession(ctx, sessionId) {
  const archiveRoot = configuredArchiveRoot()
  if (!archiveRoot) return { status: 'disabled' }
  const sid = String(sessionId)
  let ws = workspaceOfSession(ctx, sid)
  if (!ws) {
    const index = await readArchiveIndex(archiveRoot).catch(() => ({ sessions: {} }))
    const meta = index.sessions?.[sid]
    if (meta?.workspacePath) ws = { id: meta.workspaceId || '', path: meta.workspacePath, title: meta.workspaceTitle || '' }
  }
  if (!ws) {
    recordArchiveOp({ action: 'restore', sessionId: sid, status: 'no-workspace' })
    return { status: 'no-workspace' }
  }
  const res = await restoreSessionDir({ workspacePath: ws.path, sessionId: sid, archiveRoot, canvasDirName: CANVAS_DIR })
  if (res.status !== 'in-workspace' && res.status !== 'missing') {
    await updateArchiveIndex(archiveRoot, sid, null).catch(() => {})
  }
  recordArchiveOp({
    action: 'restore', sessionId: sid, status: res.status, via: res.via || '',
    workspacePath: ws.path, ...(res.renamed ? { renamed: res.renamed } : {}),
  })
  return res
}

/**
 * 同一会话的搬迁任务串行化（watcher 的归档/取消归档、以及「打开画布时按需回迁」共用一条链）。
 * 用 catch 吞掉失败只影响链的推进，调用方拿到的是原始 promise。
 */
const archiveTaskChains = new Map()

function queueArchiveTask(sessionId, task) {
  const sid = String(sessionId)
  const prev = archiveTaskChains.get(sid) || Promise.resolve()
  const next = prev.then(task, task)
  const tail = next.catch(() => {})
  archiveTaskChains.set(sid, tail)
  tail.finally(() => { if (archiveTaskChains.get(sid) === tail) archiveTaskChains.delete(sid) })
  return next
}

/**
 * 打开画布前的按需回迁：会话已取消归档、但画布还在归档区（大工程从 NAS 回迁要几秒到几十秒），
 * 此时直接读 project.json 会得到空画布。GET /canvas 先等回迁落位再返回。
 * 与 watcher 共用同一会话的串行链，不会重复搬。
 */
async function ensureArchiveRestored(ctx, workspacePath, sessionId) {
  const archiveRoot = configuredArchiveRoot()
  if (!archiveRoot) return { status: 'disabled' }
  const sid = String(sessionId)
  if (existsSync(join(workspacePath, CANVAS_DIR, sid))) return { status: 'in-workspace' }
  if (!existsSync(join(archiveRoot, sid))) return { status: 'missing' }
  // 仍在归档中的会话不主动搬回（正常路径是 DSH 的「取消归档」事件）
  try {
    if (ctx.workspaceRegistry.archivedSessionIds.map(String).includes(sid)) return { status: 'still-archived' }
  } catch { /* registry 未就绪：继续按缺失处理 */ }
  return queueArchiveTask(sid, () => restoreOneSession(ctx, sid))
}

let reconcileRunning = null

/**
 * 手动 / 启动对账：把「已归档但画布还在工作区」的搬出去，把「已取消归档但画布还在归档区」的搬回来。
 * 幂等；同一时刻只跑一份。插件在会话已归档之后才加载时，靠它补一次。
 */
function reconcileArchive(ctx) {
  if (reconcileRunning) return reconcileRunning
  reconcileRunning = (async () => {
    const archiveRoot = configuredArchiveRoot()
    if (!archiveRoot) return { ok: true, configured: false, skipped: 'archiveRoot 未配置' }
    const summary = { ok: true, configured: true, archiveRoot, archivedMoved: 0, restored: 0, errors: [], details: [] }
    let archived = new Set()
    try { archived = new Set(ctx.workspaceRegistry.archivedSessionIds.map(String)) } catch { /* 域未就绪 */ }

    // 1) 已归档 → 搬到归档区（只处理工作区里还留着 canvas 目录的）
    for (const ws of ctx.workspaceRegistry.list()) {
      for (const rawId of ws.sessionIds || []) {
        const sid = String(rawId)
        if (!archived.has(sid)) continue
        if (!existsSync(join(ws.path, CANVAS_DIR, sid))) continue
        try {
          const res = await queueArchiveTask(sid, () => archiveOneSession(ctx, sid))
          if (res.status === 'moved' || res.status === 'copied' || res.status === 'merged') summary.archivedMoved++
          summary.details.push({ sessionId: sid, action: 'archive', status: res.status })
        } catch (error) {
          summary.errors.push(`archive ${sid}: ${error?.message || error}`)
        }
      }
    }

    // 2) 归档区里已取消归档的 → 搬回工作区（工作区未知的目录不动，避免无主回迁）
    let entries = []
    try { entries = await readdir(archiveRoot, { withFileTypes: true }) } catch { entries = [] }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const sid = ent.name
      if (archived.has(sid)) continue
      if (!workspaceOfSession(ctx, sid)) continue
      try {
        const res = await queueArchiveTask(sid, () => restoreOneSession(ctx, sid))
        if (res.status === 'restored' || res.status === 'copied' || res.status === 'merged') summary.restored++
        summary.details.push({ sessionId: sid, action: 'restore', status: res.status })
      } catch (error) {
        summary.errors.push(`restore ${sid}: ${error?.message || error}`)
      }
    }
    return summary
  })().finally(() => { reconcileRunning = null })
  return reconcileRunning
}

/**
 * 订阅 workspace 域的 global put，diff 出新增/移除的归档 id 并排搬迁。
 * 搬迁前留一点稳定时间（「停止并归档」的取消在事件之后才下达，别和还在飞的写入抢目录）；
 * 搬完再复查一次，防止 abort 期间又写回 canvas/<sid>。
 * @returns {() => void} 注销函数
 */
function startArchiveWatcher(ctx) {
  let known = null
  try { known = new Set(ctx.workspaceRegistry.archivedSessionIds.map(String)) } catch { known = null }

  const timers = new Map()
  const rawSettle = Number(process.env.DSH_SVS_ARCHIVE_SETTLE_MS ?? DEFAULT_SETTLE_MS)
  const settleMs = Number.isFinite(rawSettle) && rawSettle >= 0 ? rawSettle : DEFAULT_SETTLE_MS
  const rawRecheck = Number(process.env.DSH_SVS_ARCHIVE_RECHECK_MS ?? DEFAULT_RECHECK_MS)
  const recheckMs = Number.isFinite(rawRecheck) && rawRecheck >= 0 ? rawRecheck : DEFAULT_RECHECK_MS

  /** 当前归档集里的成员判定（读 registry；读不到按"非归档"处理，避免误搬）。 */
  const archivedNow = (sessionId) => {
    try { return ctx.workspaceRegistry.archivedSessionIds.map(String).includes(String(sessionId)) } catch { return false }
  }

  /**
   * 执行一次搬迁。**按 sessionId 串行**（归档与取消归档共用一条链），
   * 并在执行前复核 registry 现状：期间用户可能又点了取消归档，
   * 这时旧的 archive 任务必须作废，否则会把刚回迁的画布再搬走。
   */
  const run = (sessionId, action) => {
    const sid = String(sessionId)
    return queueArchiveTask(sid, () => {
        if (archivedNow(sid) !== (action === 'archive')) {
          recordArchiveOp({ action, sessionId: sid, status: 'superseded' })
          return { status: 'superseded' }
        }
        return action === 'archive' ? archiveOneSession(ctx, sid) : restoreOneSession(ctx, sid)
      })
      .then((res) => {
        // 复查：归档后再扫一次，处理 abort 竞态遗留的写回；取消归档则确认已回位。
        const moved = res.status === 'moved' || res.status === 'copied' || res.status === 'merged' || res.status === 'conflict'
        if (moved && !timers.has(sid)) {
          const t = setTimeout(() => { timers.delete(sid); run(sid, action) }, recheckMs)
          if (typeof t.unref === 'function') t.unref()
          timers.set(sid, t)
        }
      })
      .catch((error) => {
        recordArchiveOp({ action, sessionId: sid, status: 'error', error: String(error?.message || error) })
        console.warn('[dsh-short-video-studio] 归档搬迁失败:', sid, error?.message || error)
      })
  }

  /** 排一次搬迁；同一会话只保留一个待执行动作（后到的覆盖先到的，例如快速"归档→取消归档"）。 */
  const schedule = (sessionId, action, delay) => {
    const sid = String(sessionId)
    if (timers.has(sid)) clearTimeout(timers.get(sid))
    const t = setTimeout(() => { timers.delete(sid); run(sid, action) }, Math.max(0, delay))
    if (typeof t.unref === 'function') t.unref()
    timers.set(sid, t)
  }

  const onChange = (change) => {
    try {
      if (!change || change.domain !== 'workspace' || change.table !== '' || change.operation !== 'put') return
      const next = new Set(((change.value && change.value.archivedSessionIds) || []).map(String))
      if (known === null) { known = next; return } // 首帧只做基线，不搬历史
      const { added, removed } = diffArchived(known, [...next])
      known = next
      for (const id of added) schedule(id, 'archive', settleMs)
      for (const id of removed) schedule(id, 'restore', 0)
    } catch (error) {
      console.warn('[dsh-short-video-studio] 归档事件处理失败:', error?.message || error)
    }
  }

  const off = ctx.on('domain/changed', onChange, { global: true })

  // 启动对账：插件可能在「已归档」之后才加载（或曾禁用/旧版本），补搬一次。
  const reconcileTimer = setTimeout(() => {
    reconcileArchive(ctx).catch((error) => console.warn('[dsh-short-video-studio] 归档对账失败:', error?.message || error))
  }, 8000)
  if (typeof reconcileTimer.unref === 'function') reconcileTimer.unref()

  return () => {
    off?.()
    clearTimeout(reconcileTimer)
    for (const t of timers.values()) clearTimeout(t)
    timers.clear()
  }
}

// ---------------------------------------------------------------------------
// 生成执行（图片 / 视频），写回画布
// ---------------------------------------------------------------------------

/**
 * 读图片的**真实像素尺寸**（PNG / JPEG / WebP）。读不出返回 null（不猜）。
 *
 * 为什么需要它：交付尺寸必须**如实记账**——i2i 的尺寸跟随参考图、放大类实现的交付 = 首遍 ×倍率，
 * 都与「图内推导出来的尺寸」不同。旧行为是拿推导值写进画布节点（i2i 会记 1344×768 而产物是 1056×1056），
 * 拼接/续接的一致性判断读这个字段就会错。
 */
function probeImageSize(absPath) {
  let buf
  try { buf = readFileSync(absPath) } catch { return null }
  if (buf.length > 24 && buf.toString('latin1', 1, 4) === 'PNG') {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  }
  if (buf.length > 30 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    const fmt = buf.toString('latin1', 12, 16)
    try {
      if (fmt === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) }
      if (fmt === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff }
      if (fmt === 'VP8L') {
        const b = buf.readUInt32LE(21)
        return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }
      }
    } catch { return null }
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) { off++; continue }
      const marker = buf[off + 1]
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: buf.readUInt16BE(off + 5), w: buf.readUInt16BE(off + 7) }
      }
      off += 2 + buf.readUInt16BE(off + 2)
    }
  }
  return null
}

async function persistMedia(root, sessionId, buffer, filename) {
  const dir = projectDir(root, sessionId)
  await mkdir(dir, { recursive: true })
  const target = join(dir, filename)
  await writeFile(target, buffer)
  return CANVAS_DIR + '/' + sessionId + '/' + filename
}

// ---------------------------------------------------------------------------
// 手动资产导入（画布「自己添加角色卡/场景卡」）
//   importManualImage    — 上传的本地图片 → 画布 image 节点
//   copyAssetToCanvas    — 资产库中的资产 → 画布 image 节点（工具/路由共用）
// 入库仍是用户可选的独立动作（画布卡片「入库」按钮），与「入库由用户人工完成」
// 的契约一致：此处只落画布卡，不写资产库。
// ---------------------------------------------------------------------------

const UPLOAD_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  // 参考音频（P1）：画布可以直接收人声样本，作为 H3 Ref2VA 的 <Audio N>
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/flac': '.flac',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'audio/aac': '.aac',
  'audio/opus': '.opus',
}
const AUDIO_UPLOAD_EXTS = new Set(['.wav', '.mp3', '.m4a', '.flac', '.ogg', '.webm', '.aac', '.opus'])
const UPLOAD_MAX_FILE = 24 * 1024 * 1024
const UPLOAD_MAX_FILES = 12


/** data:image/...;base64 → { buffer, ext }；非法输入抛错（图片专用，替换图片走这条）。 */
function parseDataUrlImage(dataUrl) {
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || '').trim())
  if (!m) throw new Error('仅支持 png / jpg / webp / gif 图片的 dataURL')
  const buffer = Buffer.from(m[2], 'base64')
  if (!buffer.length) throw new Error('图片内容为空')
  if (buffer.length > UPLOAD_MAX_FILE) throw new Error('图片超过 24MB 上限')
  return { buffer, ext: UPLOAD_MIME[m[1]] }
}

/** data:<mime>;base64 → { buffer, ext, kind }；图片与音频都收（画布手动添加）。 */
function parseDataUrlMedia(dataUrl) {
  const m = /^data:((?:image|audio)\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || '').trim())
  if (!m) throw new Error('仅支持图片（png/jpg/webp/gif）或音频（wav/mp3/m4a/flac/ogg/webm）的 dataURL')
  const ext = UPLOAD_MIME[m[1].toLowerCase()]
  if (!ext) throw new Error('不支持的媒体类型：' + m[1])
  const buffer = Buffer.from(m[2], 'base64')
  if (!buffer.length) throw new Error('媒体内容为空')
  if (buffer.length > UPLOAD_MAX_FILE) throw new Error('媒体超过 24MB 上限')
  return { buffer, ext, kind: AUDIO_UPLOAD_EXTS.has(ext) ? 'audio' : 'image' }
}

/** 把上传的本地媒体（图片 / 音频）存成画布节点（params.source='manual-upload'）。 */
async function importManualImage(root, sessionId, item, group) {
  const { buffer, ext, kind } = parseDataUrlMedia(item && item.dataUrl)
  const durationSec = kind === 'audio' ? probeWavDurationSec(buffer) : null
  const nodeId = randomUUID()
  const rel = await persistMedia(root, sessionId, buffer, 'upload-' + nodeId + ext)
  const fallbackName = kind === 'audio' ? '音频' : '图片'
  const rawName = String((item && item.filename) || '').replace(/\\/g, '/').split('/').pop() || fallbackName
  const baseName = rawName.replace(/\.[^.]+$/, '').trim().slice(0, 60) || fallbackName
  const project = await loadProject(root, sessionId)
  const node = {
    id: nodeId,
    kind,
    title: (item && typeof item.title === 'string' && item.title.trim()) ? item.title.trim().slice(0, 60) : baseName,
    media: rel,
    group: group || DEFAULT_GROUP,
    params: {
      source: 'manual-upload', originalName: rawName,
      ...(durationSec ? { durationSec: Math.round(durationSec * 1000) / 1000 } : {}),
    },
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  project.nodes.push(node)
  await saveProject(root, sessionId, project)
  return node
}

/**
 * 把资产库（.dsh-assets/library.json）中的资产物化为当前画布节点，按 kind 决定产物：
 *   - image / video：库文件拷贝到 canvas/<sessionId>/，建同 kind 的媒体节点（params.assetId 绑定资产 id）
 *   - text：不落文件，直接建 text/table 节点，正文取资产记录的 text
 * 三种情况都写 params.assetId，方便「已入库」态与后续追溯。
 */
async function copyAssetToCanvas(root, sessionId, ref, opts = {}) {
  const lib = loadLibrary(root)
  const id = canonicalAssetId(ref)
  const a = lib.assets[id]
  if (!a) throw new Error('资产不存在: ' + ref)
  const kind = assetKind(a)

  const nodeId = opts.nodeId || randomUUID()
  const project = await loadProject(root, sessionId)
  const prev = project.nodes.find((n) => n.id === nodeId)

  let node
  if (kind === 'text') {
    node = {
      id: nodeId,
      kind: a.nodeKind === 'table' ? 'table' : 'text',
      title: opts.title || a.title || a.name || id,
      content: String(a.text == null ? '' : a.text),
      group: opts.group || DEFAULT_GROUP,
      params: { assetId: id, model: 'asset:' + id, capability: opts.capability || null },
      status: 'ready',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      order: nextOrder(project.nodes),
    }
  } else {
    const abs = resolveAssetPath(root, lib, id)
    if (!abs) throw new Error('资产文件缺失: ' + (a.file || a.image || id))
    const buf = await readFile(abs)
    const rel = await persistMedia(root, sessionId, buf, 'asset-' + assetFilename(id) + (extname(abs) || '.png'))
    node = {
      id: nodeId,
      kind, // image / video / audio
      title: opts.title || a.name || id,
      media: rel,
      group: opts.group || DEFAULT_GROUP,
      params: {
        assetId: id,
        model: 'asset:' + id,
        speaksOnScreen: a.speaksOnScreen,
        // 角色卡双版本：把资产里的配对元数据带到画布节点，显式 ref_variant 才能换到同角色目标版本
        ...(a.character ? { character: String(a.character) } : {}),
        ...(a.cardVariant === 'single' || a.cardVariant === 'three' ? { cardVariant: a.cardVariant } : {}),
      },
      status: 'ready',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      order: nextOrder(project.nodes),
    }
  }

  if (prev) { node.order = prev.order; node.createdAt = prev.createdAt }
  if (prev) project.nodes[project.nodes.findIndex((n) => n.id === nodeId)] = node
  else project.nodes.push(node)
  await saveProject(root, sessionId, project)
  return node
}

/**
 * 替换画布某 image 节点的图片（画布卡「编辑 → 本地上传替换」）。
 * - 新图落盘为 upload-<uuid><ext>，节点 media 指向新文件（原文件保留在磁盘）。
 * - 该节点此前若已绑定资产库（params.assetId，来自入库或 asset_to_canvas），
 *   替换后**解除绑定**（库中旧图不被被动更新），返回 prevAssetId 供提示用户按需重新「入库」。
 * - 生成类元数据（model/prompt/seed/steps/width/height 等）一并清掉，避免误导
 *   「这张图是按旧参数生成」；capability/状态类 params 保留。
 * - 清除 deliveredAt/deliveryError：替换后的新图会在下次 ask 前重新自动送达（飞书）。
 */
async function replaceNodeImage(root, sessionId, nodeId, item) {
  const { buffer, ext } = parseDataUrlImage(item && item.dataUrl)
  const project = await loadProject(root, sessionId)
  const idx = project.nodes.findIndex((n) => n.id === nodeId)
  if (idx < 0) throw new Error('节点不存在: ' + nodeId)
  const n = project.nodes[idx]
  if (n.kind !== 'image') throw new Error('仅 image 节点可替换图片（当前 ' + (n.kind || '?') + '）')

  const rel = await persistMedia(root, sessionId, buffer, 'upload-' + randomUUID() + ext)
  const params = { ...(n.params || {}) }
  const prevAssetId = params.assetId
  delete params.assetId
  for (const k of ['model', 'prompt', 'seed', 'steps', 'guidance', 'width', 'height', 'length', 'count']) delete params[k]
  const rawName = String((item && item.filename) || '').replace(/\\/g, '/').split('/').pop() || ''
  params.source = 'manual-upload'
  params.replacedAt = Date.now()
  if (rawName) params.originalName = rawName
  delete params.deliveredAt
  delete params.deliveryError

  n.media = rel
  n.params = params
  project.nodes[idx] = n
  await saveProject(root, sessionId, project)
  return { node: n, prevAssetId, assetIdCleared: Boolean(prevAssetId) }
}

async function runImageGeneration(ctx, opts) {
  const { workspaceId, exec } = opts
  const { root, sessionId } = resolveSessionRoot(ctx, opts.sessionId, workspaceId, exec)
  const width = intArg(opts, 'width', 1344)
  const height = intArg(opts, 'height', 768)
  const seed = intArg(opts, 'seed', Math.floor(Math.random() * 2 ** 31))
  const steps = intArg(opts, 'steps', 20)
  const guidance = floatArg(opts, 'guidance', 3.5)
  const count = Math.min(Math.max(intArg(opts, 'count', 1), 1), 4)
  const nodeId = opts.nodeId || randomUUID()

  const files = []
  for (let i = 0; i < count; i++) {
    const prefix = CANVAS_DIR + '/' + sessionId + '/' + nodeId
    const graph = buildFluxImageWorkflow({ prompt: opts.prompt, width, height, seed: seed + i, steps, guidance, filenamePrefix: prefix })
    const promptId = await comfySubmit(graph)
    const entry = await comfyWait(promptId, opts.signal)
    const outputs = comfyOutputs(entry)
    if (outputs.length === 0) throw new Error('generation-error: ComfyUI 无输出')
    for (const f of outputs) {
      const buf = await comfyDownload(f)
      files.push(await persistMedia(root, sessionId, buf, f.filename))
    }
  }

  const project = await loadProject(root, sessionId)
  const node = {
    id: nodeId,
    kind: 'image',
    title: opts.title || 'FLUX 图片',
    media: files[0] || '',
    group: opts.group || DEFAULT_GROUP,
    params: { model: 'flux', seed, width, height, steps, guidance, prompt: opts.prompt },
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  const existing = project.nodes.findIndex((n) => n.id === nodeId)
  if (existing >= 0) { node.order = project.nodes[existing].order; node.createdAt = project.nodes[existing].createdAt; project.nodes[existing] = node }
  else project.nodes.push(node)
  await saveProject(root, sessionId, project)

  return { ok: true, node, files }
}

async function runVideoGeneration(ctx, opts) {
  const { workspaceId, exec } = opts
  const { root, sessionId } = resolveSessionRoot(ctx, opts.sessionId, workspaceId, exec)
  const explicitW = opts.width !== undefined && opts.width !== null && opts.width !== ''
  const explicitH = opts.height !== undefined && opts.height !== null && opts.height !== ''
  const width = intArg(opts, 'width', 1344)
  const height = intArg(opts, 'height', 768)
  const length = intArg(opts, 'length', 124)
  const seed = intArg(opts, 'seed', Math.floor(Math.random() * 2 ** 31))
  const steps = intArg(opts, 'steps', 20)
  const mode = opts.mode === 'fast' ? 'fast' : 'quality'
  const nodeId = opts.nodeId || randomUUID()

  const project = await loadProject(root, sessionId)
  // 实际生效分辨率：显式 width/height 优先，否则按画布 aspectRatio 推导（fast/quality 均支持任意比例）
  const { w: effW, h: effH } = computeVideoSize({
    mode,
    width: explicitW ? width : undefined,
    height: explicitH ? height : undefined,
    aspectRatio: project.settings?.aspectRatio,
  })
  // 上传画布图片节点 → ComfyUI 文件名（参考图 / 首末帧）
  const uploadNode = async (nid) => {
    const n = project.nodes.find((x) => x.id === nid)
    if (n?.media) {
      const absPath = join(root, ...n.media.split('/'))
      if (existsSync(absPath)) {
        const buf = await readFile(absPath)
        const up = await comfyUploadImage(buf, basename(n.media))
        return up.name
      }
    }
    return null
  }

  // 参考绑定（角色卡/场景卡）→ ReferenceToVideo 路径
  const refNodeIds = Array.isArray(opts.ref_nodes) ? opts.ref_nodes : []
  const refComfyNames = []
  for (const rid of refNodeIds) {
    const name = await uploadNode(rid)
    if (name) refComfyNames.push(name)
  }

  // 首/末帧串联（同场景续接）→ ImageToVideo 路径
  const firstFrameComfyName = opts.first_frame_node ? await uploadNode(opts.first_frame_node) : null
  const lastFrameComfyName = opts.last_frame_node ? await uploadNode(opts.last_frame_node) : null
  const useChaining = Boolean(firstFrameComfyName || lastFrameComfyName)

  // 参考视频（白模）：只走 ReferenceToVideo 路径——ImageToVideo 没有 ref_videos 注入点。
  const refVideoIds = (Array.isArray(opts.ref_video_nodes) ? opts.ref_video_nodes : [])
    .map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
  const refVideosResolved = []
  if (refVideoIds.length) {
    if (refVideoIds.length > REF_VIDEO_MAX_COUNT) {
      throw new Error(`ref-video-limit: 参考视频最多 ${REF_VIDEO_MAX_COUNT} 段（当前 ${refVideoIds.length} 段）`)
    }
    if (useChaining) {
      throw new Error('ref-video-shape: 参考视频（ref_video_nodes）与首/末帧串联（first_frame_node / last_frame_node）互斥：ImageToVideo 没有 ref_videos 注入点。同场景续接请用 continuity_from，或去掉首帧改用参考视频。')
    }
    const vlib = opts.lib || loadLibrary(root)
    for (const rid of refVideoIds) refVideosResolved.push(await resolveRefVideo(root, project, vlib, rid))
    for (const v of refVideosResolved) {
      if (v.durationSec == null) continue
      if (v.durationSec < REF_VIDEO_MIN_SEC - 0.05 || v.durationSec > REF_VIDEO_MAX_SEC + 0.05) {
        throw new Error(`ref-video-invalid: 参考视频 ${v.file} 时长 ${v.durationSec.toFixed(2)}s，H3 Ref2VA 要求每段 2–15s（超长请先截断或用 continuity_from 续接）`)
      }
    }
    if (refVideosResolved.some((v) => v.durationSec == null)) {
      console.warn('[dsh-short-video-studio] ref-video: 时长无法校验（来源节点未记录时长且本机无 ffprobe），请自行确认每段 2–15s')
    }
  }

  const prefix = CANVAS_DIR + '/' + sessionId + '/' + nodeId
  const graph = useChaining
    ? buildH3ImageToVideoWorkflow({ prompt: opts.prompt, width: effW, height: effH, length, seed, steps, filenamePrefix: prefix, mode, firstFrameComfyName, lastFrameComfyName })
    : buildH3VideoWorkflow({ prompt: opts.prompt, width: effW, height: effH, length, seed, steps, filenamePrefix: prefix, mode, refComfyNames, refVideoComfyNames: refVideosResolved.map((v) => v.name) })
  const promptId = await comfySubmit(graph)
  const entry = await comfyWait(promptId, opts.signal)
  const outputs = comfyOutputs(entry)
  if (outputs.length === 0) throw new Error('generation-error: ComfyUI 无输出')

  const files = []
  for (const f of outputs) {
    const buf = await comfyDownload(f)
    files.push(await persistMedia(root, sessionId, buf, f.filename))
  }

  // 记录实际生效分辨率（fast/quality 均按画布比例或传入宽高计算）
  const node = {
    id: nodeId,
    kind: 'video',
    title: opts.title || 'MiniMax H3 视频',
    media: files[0] || '',
    group: opts.group || DEFAULT_GROUP,
    params: { model: 'minimax-h3' + (mode === 'fast' ? '-fast' : ''), seed, width: effW, height: effH, length, fps: H3_FPS, steps: mode === 'fast' ? 4 : steps, mode, ref_nodes: refNodeIds, first_frame_node: opts.first_frame_node || null, last_frame_node: opts.last_frame_node || null, prompt: opts.prompt },
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  const existing = project.nodes.findIndex((n) => n.id === nodeId)
  if (existing >= 0) { node.order = project.nodes[existing].order; node.createdAt = project.nodes[existing].createdAt; project.nodes[existing] = node }
  else project.nodes.push(node)
  await saveProject(root, sessionId, project)

  return { ok: true, node, files }
}

function intArg(obj, key, dflt) {
  const v = obj?.[key]
  if (v === undefined || v === null || v === '') return dflt
  const n = Number(v)
  return Number.isFinite(n) ? Math.floor(n) : dflt
}
function floatArg(obj, key, dflt) {
  const v = obj?.[key]
  if (v === undefined || v === null || v === '') return dflt
  const n = Number(v)
  return Number.isFinite(n) ? n : dflt
}

// ---------------------------------------------------------------------------
// 通用渲染（M2）：capability → manifest → 编译图 → ComfyUI → 写画布
// ---------------------------------------------------------------------------

let _registry = null
let _registrySig = null
// 用户清单目录。`DSH_SVS_USER_WORKFLOWS` 是**测试接缝**：e2e 脚本指到临时目录，
// 就不必往用户真实配置目录里塞夹具（也能保证跑完不留垃圾）。缺省仍是标准位置。
const USER_WORKFLOWS_DIR = process.env.DSH_SVS_USER_WORKFLOWS || join(homedir(), '.dsh', 'dsh-short-video-studio', 'workflows')

/**
 * 清单目录指纹：文件名 + mtime + size。任一清单被生成器重写、新增或删除都会变。
 * 两处目录都很小（内置 ~31 个 json），readdir + stat 约 0.1ms，够便宜到每次 getRegistry 都查。
 */
function manifestSignature() {
  return [resolve(packageRoot, 'workflows'), USER_WORKFLOWS_DIR].map((dir) => {
    try {
      return readdirSync(dir)
        .filter((n) => n.endsWith('.json'))
        .sort()
        .map((n) => {
          try { const s = statSync(join(dir, n)); return `${n}:${s.mtimeMs}:${s.size}` } catch { return `${n}:?` }
        })
        .join(',')
    } catch { return '(absent)' }
  }).join('|')
}

/** 重新加载内置 + 用户清单（用户同名遮蔽内置）。 */
function reloadRegistry() {
  // 先取指纹再读文件：若读取途中恰好有人改清单，指纹会偏旧 → 下次调用再重载一次（多一次无害）
  const sig = manifestSignature()
  const builtin = loadBuiltinManifests(resolve(packageRoot, 'workflows'))
  const user = loadBuiltinManifests(USER_WORKFLOWS_DIR)
  for (const m of builtin.manifests) m._source = 'builtin'
  for (const m of user.manifests) m._source = 'user'
  const byId = { ...builtin.byId, ...user.byId }
  const byCapability = {}
  for (const m of Object.values(byId)) (byCapability[m.capability] ||= []).push(m)
  // 同能力候选**确定性排序**：priority 降序（缺省 0），再按 id 升序。
  // 该顺序决定 `preferred` 为空时的隐式默认档（resolveManifest 取 candidates[0]），
  // 所以不能依赖文件系统枚举顺序（曾导致"新增一份清单就悄悄改掉默认档"）。
  // 约定：想永不被选为隐式默认的清单写负数 priority（如实验/依赖自定义节点的加速变体）。
  for (const list of Object.values(byCapability)) {
    list.sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0) || String(a.id).localeCompare(String(b.id)))
  }
  _registry = {
    manifests: Object.values(byId),
    byId,
    byCapability,
    errors: [...builtin.errors, ...user.errors],
  }
  // 清单变动 → 节点可用性预检缓存作废（用户可能刚装了 Sol 之类的第三方节点）
  _nodeProbe.clear()
  _registrySig = sig
  return _registry
}

function getRegistry() {
  if (!_registry) return reloadRegistry()
  // 清单目录变了（生成器重跑 / 用户新增）→ 自动重载。否则新清单要重启 dsh 才可见，
  // 表现为「脚本刚生成的工作流在 comfy_list_workflows 里查不到、workflow= 也解析不到」。
  if (_registrySig !== manifestSignature()) return reloadRegistry()
  return _registry
}

/** 读取某 capability 的有序 preferred 工作流 id 列表（**家族序**：家族 = group，或清单自身 id）。 */
function getPreferred(capability, cfg = null) {
  const c = cfg || loadConfigFile()
  return (Array.isArray(c.preferred?.[capability]) ? c.preferred[capability] : []).filter((id) => typeof id === 'string')
}

/**
 * 配置面「钉实现」：`cfg.pins[capability]` 可以是**实现 id**（如 `qwen-image-21-t2i-quality`）
 * 或**家族名**（如 `qwen-image-21-t2i`，= 清单的 group）。
 *
 * 存在意义：工具面不再接受 `workflow=`（实现选择归配置面），但排障与基准脚本仍需要一个
 * 「临时钉死某实现」的通道。钉死**不等于**允许跨档：钉的是 fast 档却请求 quality ⇒ 报错。
 *
 * @returns 命中的清单；未配置返回 null；配置非法/冲突抛错（不静默忽略）。
 */
function resolvePinnedImplementation(capability, tier, cfg, registry) {
  const raw = cfg?.pins?.[capability]
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string') throw new Error(`配置 pins["${capability}"] 必须是字符串（实现 id 或家族名）`)
  const key = raw.trim()
  const direct = registry.byId[key]
  if (direct) {
    if (direct.capability !== capability) {
      throw new Error(`配置 pins["${capability}"] = "${key}" 的能力是 ${direct.capability}，与该能力不匹配：请在设置页修正`)
    }
    if (direct.tier && tier && direct.tier !== tier) {
      throw new Error(`配置 pins["${capability}"] 钉的是 ${direct.tier} 档实现 "${key}"，与请求的 ${tier} 档冲突（钉实现不跨档）：请改档位或改 pin`)
    }
    return direct
  }
  const pool = tierImplementations(capability, tier, registry)
  const hit = pool.find((m) => groupNameOf(m) === key)
  if (!hit) {
    const fams = [...new Set(tierImplementations(capability, tier, registry).map(groupNameOf))]
    throw new Error(
      `配置 pins["${capability}"] = "${key}" 既不是实现 id，也不是该能力 ${tier} 档的家族名` +
      `（该档可用家族：${fams.join(' / ') || '无'}）：请在设置页修正`)
  }
  return hit
}

/**
 * 旧 models.* 键 → 各工作流资产的别名映射（升级后旧配置不失效）。
 * P2 拆分后每个档位是独立清单（<组名>-<档位>[-sol]），因此按族登记。
 */
const H3_REF2V_IDS = [
  'minimax-h3-ref2v-fast', 'minimax-h3-ref2v-balanced', 'minimax-h3-ref2v-balanced-sol',
  'minimax-h3-ref2v-quality', 'minimax-h3-ref2v-quality-sol',
  // PDD 是**独立组/独立策略**（不是同组里的另一种"加速"）：base 仍属 ref2va 同族，
  // 因此沿用本族资产表，只多一个 pdd 槽。
  'minimax-h3-ref2v-balanced-pdd', 'minimax-h3-ref2v-balanced-pdd-sol',
  // 链式续接（ctx）用同一批权重，只是多了上下文节点：资产继承与同档标准实现一致。
  'minimax-h3-ref2v-ctx-fast', 'minimax-h3-ref2v-ctx-balanced', 'minimax-h3-ref2v-ctx-quality',
  'minimax-h3-ref2v-ctx-balanced-pdd',
  // 链式续接 + 原生块稀疏（BlockSparseAttention）：权重与 PDD 版完全一致（只多一个注意力 patch 节点），
  // 资产继承与 PDD+ctx 相同（pdd 槽 → h3PddRef2v）。
  'minimax-h3-ref2v-ctx-balanced-pdd-solattn',
  // quality 版原生块稀疏：非 PDD 路径（20 步 base），资产继承与 ctx-quality 相同（无 pdd 槽）
  'minimax-h3-ref2v-ctx-quality-solattn',
  // 两阶段放大（hires）同样用 ref2va 同族权重（首遍与二遍共用一个 UNet），只是图里多了放大与二遍节点。
  'minimax-h3-ref2v-hires',
  // 学习式放大（2k）：仍是 ref2va 同族权重，只多一个 latent_upscaler 资产槽
  // （该槽没有旧 models.* 键，所以不进 LEGACY 映射，仅继承本族其余资产）。
  // ctx 版（同一族的 3 个档位）：链式续接 + 学习式放大可叠用——链上流动的是首遍 latent，
  // 放大在其之后，所以续接契约落在首遍尺寸上而不是交付尺寸。
  'minimax-h3-ref2v-ctx-quality-2k',
  'minimax-h3-ref2v-ctx-quality-pdd2-2k',
  'minimax-h3-ref2v-ctx-balanced-pdd-2k',
  'minimax-h3-ref2v-ctx-balanced-2k',
  'minimax-h3-ref2v-ctx-fast-2k',
  // Pika H3 Flex（2026-11）：base 仍是 ref2va 同族，只多一个 lora_pika 槽（无旧 models.* 键）。
  // 普通版与 ctx / ctx+原生块稀疏三个实现共用同一批权重，只是图结构不同。
  'minimax-h3-ref2v-balanced-pika',
  'minimax-h3-ref2v-ctx-balanced-pika',
  'minimax-h3-ref2v-ctx-balanced-pika-solattn',
  // Sol-H3-VAE 变体（解码器换 24 层蒸馏非因果解码，多一个只喂 VAEDecode 的 vae_decode 槽）
  'minimax-h3-ref2v-ctx-balanced-pika-solattn-solvae',
  'minimax-h3-ref2v-ctx-fast-solvae',
  'minimax-h3-ref2v-ctx-fast-pika-solattn',
  'minimax-h3-ref2v-ctx-fast-pika-solattn-solvae',
  'minimax-h3-ref2v-fast-pika',
  'minimax-h3-ref2v-fast-pika-solvae',
  // Sol-H3-VAE × Pika lite / quality 组合（同为 ref2va 同族权重，只多 vae_decode 槽）
  'minimax-h3-ref2v-ctx-balanced-pika-lite-solattn-solvae',
  'minimax-h3-ref2v-ctx-quality-solattn-solvae',
]
const H3_I2V_IDS = [
  'minimax-h3-i2v-balanced', 'minimax-h3-i2v-balanced-sol',
  'minimax-h3-i2v-quality', 'minimax-h3-i2v-quality-sol',
  'minimax-h3-i2v-balanced-pdd', 'minimax-h3-i2v-balanced-pdd-sol',
  // i2v 版链式续接（ctx）：同样只多上下文节点，资产与同档标准 i2v 实现一致（走 fl2va/fl2v 配对键）
  'minimax-h3-i2v-ctx-balanced', 'minimax-h3-i2v-ctx-balanced-pdd', 'minimax-h3-i2v-ctx-quality',
  // 链式续接 + 原生块稀疏：资产与 i2v 的 PDD+ctx 相同（含 pdd 槽 → h3PddFl2v）
  'minimax-h3-i2v-ctx-balanced-pdd-solattn',
  // quality 版（非 PDD 路径，20 步 base）：资产继承与 i2v ctx-quality 相同
  'minimax-h3-i2v-ctx-quality-solattn',
  // 两阶段放大（hires）：fl2va 同族权重
  'minimax-h3-i2v-hires',
  // 学习式放大（2k）：fl2va 同族权重（同上，latent_upscaler 无旧键）
  // ctx 版三档：balanced-pdd 额外继承 pdd 槽（h3PddFl2v）
  'minimax-h3-i2v-ctx-quality-2k',
  'minimax-h3-i2v-ctx-quality-pdd2-2k',
  'minimax-h3-i2v-ctx-balanced-pdd-2k',
  'minimax-h3-i2v-ctx-balanced-2k',
  // Pika H3 Flex（i2v / FL2VA）：与 ref2v 同构，只多一个 lora_pika 槽（走 fl2va 配对键）
  // 4 步 fast 档（与 ref2v 的 Pika fast 对齐）：非 ctx / ctx 各一份
  'minimax-h3-i2v-fast-pika', 'minimax-h3-i2v-ctx-fast-pika',
  'minimax-h3-i2v-balanced-pika',
  'minimax-h3-i2v-ctx-balanced-pika',
  'minimax-h3-i2v-ctx-balanced-pika-solattn',
  // Sol-H3-VAE × Pika（i2v 版）：同为 fl2va 同族权重，只多 vae_decode 槽
  'minimax-h3-i2v-ctx-balanced-pika-solattn-solvae',
  'minimax-h3-i2v-ctx-balanced-pika-lite-solattn-solvae',
]
const H3_REF2V_ASSETS = { unet: 'h3RefUnet', clip: 'h3Clip', vae: 'h3VideoVae', audio_vae: 'h3AudioVae', fast_lora: 'h3FastLora', lora_8step: 'h3BalancedLora', pdd: 'h3PddRef2v', lora_pika: 'h3PikaLora', vae_decode: 'h3SolVae' }
// i2v 走 fl2va/fl2v 配对：**不能**复用 ref2v 的 h3RefUnet/h3FastLora，
// 否则 manifest 里的 fl2va 默认值会被旧键静默覆盖（跨变体错配复现）。
const H3_I2V_ASSETS = { unet: 'h3FlUnet', clip: 'h3Clip', vae: 'h3VideoVae', audio_vae: 'h3AudioVae', fast_lora: 'h3FlFastLora', lora_8step: 'h3FlBalancedLora', pdd: 'h3PddFl2v', lora_pika: 'h3PikaFlLora', vae_decode: 'h3SolVae' }

const LEGACY_MODEL_ASSET_MAP = {
  'flux-text2image': { unet: 'fluxUnet', clip: 'fluxClip', vae: 'fluxVae' },
  ...Object.fromEntries(H3_REF2V_IDS.map((id) => [id, H3_REF2V_ASSETS])),
  ...Object.fromEntries(H3_I2V_IDS.map((id) => [id, H3_I2V_ASSETS])),
  // 拆分前的旧 id：用户配置里可能仍写着它们，保留映射以便平滑迁移
  'minimax-h3-ref2v': H3_REF2V_ASSETS,
  'minimax-h3-ref2v-8step': H3_REF2V_ASSETS,
  'minimax-h3-i2v': H3_I2V_ASSETS,
}

/**
 * 旧清单 id 的 assetOverrides 继承：拆分后新 id 会同时读旧 id 的覆盖，
 * 使用户既有的 assetOverrides（如 int8 VAE 选择）不因拆分而失效。
 */
const ASSET_OVERRIDE_ALIASES = Object.fromEntries([
  // PDD 有独立的 base id（用户可能覆盖过它）；链式续接 / 两阶段放大沿用同档标准实现的覆盖
  // （它们与标准实现共用同一批权重，只是图结构不同），显式覆盖仍以 assetOverrides[自身 id] 最优先。
  ...H3_REF2V_IDS.map((id) => [id, id.includes('-pdd') ? ['minimax-h3-ref2v'] : (id.includes('balanced') ? ['minimax-h3-ref2v-8step', 'minimax-h3-ref2v'] : ['minimax-h3-ref2v'])]),
  ...H3_I2V_IDS.map((id) => [id, id.includes('-pdd') ? ['minimax-h3-i2v-balanced-pdd', 'minimax-h3-i2v'] : (id.includes('balanced') ? ['minimax-h3-i2v-8step', 'minimax-h3-i2v'] : ['minimax-h3-i2v'])]),
])

/** 某工作流的资产覆盖：显式 assetOverrides[id] > 旧 id 覆盖 > 旧 models.* 兜底。 */
function getAssetOverrides(workflowId) {
  const c = loadConfigFile()
  const explicit = (c.assetOverrides && c.assetOverrides[workflowId]) || {}
  const alias = {}
  for (const oldId of ASSET_OVERRIDE_ALIASES[workflowId] || []) {
    Object.assign(alias, (c.assetOverrides && c.assetOverrides[oldId]) || {})
  }
  const legacy = {}
  const map = LEGACY_MODEL_ASSET_MAP[workflowId] || {}
  const models = c.models || {}
  for (const [assetKey, modelKey] of Object.entries(map)) {
    if (models[modelKey] !== undefined && models[modelKey] !== '') legacy[assetKey] = models[modelKey]
  }
  return { ...legacy, ...alias, ...explicit }
}

/**
 * 视频「形状」真值表：工具面对调用者显式声明走哪条条件路径（= capability），
 * 与「续接」正交——形状决定条件节点与必须/禁止的绑定参数，continuity_from 决定是否继承上一镜。
 *
 * 为什么要有这张表：形状此前是被**副作用**推断的（传了 first_frame 就当 i2v），
 * 于是"两个都传"会把参数静默丢掉（i2v 清单没有 refs 槽位 → 上传了但不接线）。
 * 现在：形状必须显式传，冲突直接报错并给出修法。
 * **跨形状续接是允许的**（上一镜 r2v → 本镜 i2v + continuity_from），所以这里不校验上一镜的形状。
 */
const VIDEO_SHAPES = {
  r2v: {
    capability: 'video.reference2video',
    label: '参考绑定',
    expect: ['ref_nodes'],
    forbid: ['first_frame_node', 'last_frame_node'],
    forbidHint: 'r2v 没有首帧/末帧槽位（以前会被静默忽略）。同场景续接请用 continuity_from=上一镜节点 id；要首帧锚定请改 type=i2v',
  },
  i2v: {
    capability: 'video.image2video',
    label: '首帧/末帧串联',
    require: ['first_frame_node'],
    forbid: ['ref_nodes'],
    forbidHint: 'i2v 不接受 ref_nodes：身份与环境由首帧继承。请删掉 ref_nodes，或改 type=r2v（参考绑定）',
    // 链式续接已支持：i2v 版 ctx 模板（scripts/make-h3-ctx-templates.mjs 派生 → minimax-h3-i2v-ctx-*）
    // 把 Motion Context 挂在 MiniMaxH3ImageToVideo 之后 ⇒ 首帧锚定与"继承上一镜尾部"可同时用。
    // 注意 i2v 的**普通实现不声明 chain**（无 clipIndex）：要用续接必须选到链式实现，否则报「上一镜没有链式序号」。
    chain: true,
  },
}
const SHAPE_OF_CAPABILITY = Object.fromEntries(Object.entries(VIDEO_SHAPES).map(([k, v]) => [v.capability, k]))

/**
 * 校验 shape × 参数。errors 抛错（带修法），warnings 随结果返回。
 * 只对视频能力生效；image.* / audio.* / image.from_video 直接放行。
 */
function validateVideoArgs(capability, args = {}) {
  const shapeId = SHAPE_OF_CAPABILITY[capability]
  const warnings = []
  if (!shapeId) return { shape: null, warnings }
  const shape = VIDEO_SHAPES[shapeId]
  if (args.type !== undefined && args.type !== null && args.type !== '' && args.type !== shapeId) {
    throw new Error(`参数冲突：type=${args.type} 与 capability=${capability} 不一致（type=${args.type} 对应 ${VIDEO_SHAPES[args.type] ? VIDEO_SHAPES[args.type].capability : '未知'}）`)
  }
  const given = (v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== '')
  for (const k of shape.forbid || []) {
    if (given(args[k])) throw new Error(`type=${shapeId}（${shape.label}）不接受 ${k}。${shape.forbidHint}`)
  }
  for (const k of shape.require || []) {
    if (!given(args[k])) throw new Error(`type=${shapeId}（${shape.label}）必须传 ${k}：首帧决定身份与构图（末帧 last_frame_node 可选）`)
  }
  if (shapeId === 'r2v' && !given(args.ref_nodes)) {
    warnings.push('r2v 未传 ref_nodes：本次按「只有文本提示词」生成，角色/场景一致性无从保证（要绑定身份请传角色卡/场景卡）')
  }
  if (given(args.continuity_from) && shape.chain === false) {
    throw new Error(`type=${shapeId} 的形状不支持链式续接（continuity_from）。请改用支持续接的形状，或不传 continuity_from`)
  }
  // 参考音频（H3 Ref2VA 的 <Audio N>）：只有 r2v 有条件槽；官方要求音频必须伴随图像/视频，
  // 不能单独作为唯一输入。放在上传之前校验，非法请求不产生副作用。
  if (given(args.audio_ref_nodes)) {
    const audioList = Array.isArray(args.audio_ref_nodes) ? args.audio_ref_nodes : [args.audio_ref_nodes]
    if (shapeId !== 'r2v') {
      throw new Error('audio-ref-shape: 参考音频只有 r2v（参考绑定）支持；i2v 的 ImageToVideo 节点没有音频输入槽。请改 type=r2v，或改成后期配音')
    }
    if (audioList.length > AUDIO_REF_MAX_COUNT) {
      throw new Error(`audio-ref-limit: 参考音频最多 ${AUDIO_REF_MAX_COUNT} 段（当前 ${audioList.length} 段）`)
    }
    if (!given(args.ref_nodes)) {
      throw new Error('audio-ref-companion: 参考音频不能单独作为唯一输入——H3 官方要求它必须伴随图像或视频。请同时传 ref_nodes（角色卡/场景卡）')
    }
  }
  return { shape: shapeId, warnings }
}

/** 显式 workflow > preferred 顺序 > 该 capability 任意清单（internal 诊断清单不参与隐式选中）。 */
function resolveManifest(registry, capability, workflowId) {
  const candidates = (registry.byCapability[capability] || []).filter((m) => !m.internal)
  if (workflowId) {
    const m = registry.byId[workflowId]
    if (!m) throw new Error(`workflow "${workflowId}" 不存在`)
    if (m.capability !== capability) throw new Error(`workflow "${workflowId}" 能力是 ${m.capability}，非 ${capability}`)
    return m
  }
  if (!candidates.length) throw new Error(`no workflow for capability ${capability}`)
  for (const id of getPreferred(capability)) {
    const m = registry.byId[id]
    if (m && m.capability === capability && !m.internal) return m
  }
  return candidates[0]
}

/**
 * 解析 mode：显式合法 mode > 单档清单的唯一 mode > 清单首个 mode。
 * strict=true 时，显式请求的 mode 不存在于清单 → **报错**（禁止静默跨档替换）。
 * 例外：已声明 tier 且只有一个 mode 的清单（P2 之后的分档实现），其唯一 mode 就是该档的参数组，
 * 名称不同也照用——这不算跨档替换。
 */
function resolveMode(manifest, mode, { strict = false } = {}) {
  const names = Object.keys(manifest.modes || {})
  if (!names.length) return null
  if (mode && manifest.modes[mode]) return mode
  if (mode && strict) {
    if (manifest.tier && names.length === 1) return names[0]
    throw new Error(
      `工作流 "${manifest.id}" 不提供 "${mode}" 档（可用：${names.join(' / ')}）：` +
      '本插件不会静默跨档替换，请改档位或改用提供该档的实现')
  }
  return names[0]
}

// ---------------------------------------------------------------------------
// 图片尺寸轴（契约 v2，见 docs/analysis/image-tier-resolution-contract.md §3）：
// 档位只给「默认目标面积」，面积/长边是独立的输出意图。三种显式入口互斥：
// {width/height}（精确框）/ area（MP）/ long_side（像素）。
// 夹取只作用于**推导**尺寸（area / long_side / imageCanvas / 档位默认）；
// 显式 width/height 不夹取，超出实现原生区间只给 warning。
// ---------------------------------------------------------------------------
const SIZE_MAX_EDGE = 16384

/** 本次调用显式用了哪几类尺寸参数（宽高算一类）。 */
function explicitSizeAxes(opts = {}) {
  const has = (v) => v !== undefined && v !== null && v !== ''
  const axes = []
  if (has(opts.width) || has(opts.height)) axes.push('px')
  if (has(opts.area) || has(opts.areaPixels)) axes.push('area')
  if (has(opts.long_side) || has(opts.longSide)) axes.push('longSide')
  return axes
}

/** 互斥校验：同时给超过一类 → 报错（不静默挑一个，否则尺寸意图会被悄悄丢弃）。 */
function assertSizeAxesExclusive(opts = {}) {
  const axes = explicitSizeAxes(opts)
  if (axes.length <= 1) return
  const label = { px: 'width/height（精确框）', area: 'area（MP）', longSide: 'long_side（像素）' }
  throw new Error(
    `size-args-conflict: 尺寸参数互斥，本次同时给了 ${axes.map((a) => label[a]).join(' + ')}；` +
    '一次只能表达一类：width/height 精确框、area 目标面积、long_side 目标长边')
}

/** area 参数（工具面单位 MP，float）→ 像素；内部调用方也可直接传 areaPixels（像素）。 */
function areaPixelsOf(opts = {}) {
  const isMp = opts.area !== undefined && opts.area !== null && opts.area !== ''
  const raw = isMp ? opts.area : opts.areaPixels
  if (raw === undefined || raw === null || raw === '') return 0
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`size-args-invalid: area 必须是正数（单位 MP，如 16.81）；实际 ${raw}`)
  }
  return Math.max(1, Math.round(isMp ? n * 1e6 : n))
}

/** long_side 参数（像素，整数）→ 像素。 */
function longSideOf(opts = {}) {
  const raw = opts.long_side !== undefined && opts.long_side !== null && opts.long_side !== ''
    ? opts.long_side
    : opts.longSide
  if (raw === undefined || raw === null || raw === '') return 0
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`size-args-invalid: long_side 必须是正整数像素（实际 ${raw}）`)
  }
  return Math.round(n)
}

/** 调用参数 + 项目图片画布 → computeManifestSize 的 extra。 */
function sizeExtraOf(opts = {}, { imageCanvas } = {}) {
  return {
    areaPixels: areaPixelsOf(opts),
    longSide: longSideOf(opts),
    canvasTarget: parseImageCanvasTarget(imageCanvas),
  }
}

/** 长边 + 画幅比 → 尺寸对（r<1 时长边是高度）。 */
function sizeFromLongSide(longPx, ratio) {
  const long = snap32(longPx)
  const r = Number.isFinite(ratio) && ratio > 0 ? ratio : 16 / 9
  return r >= 1 ? { w: long, h: snap32(long / r) } : { w: snap32(long * r), h: long }
}

/**
 * 目标面积（像素）+ 画幅比 → 尺寸对。面积守恒：
 * 长边 = snap32(√(面积 × max(r, 1/r)))，另一边 = snap32(长边 / r)。
 * snap32 是**四舍五入到 32**（不是向下取整）：16:9 的 16.81MP ⇒ 5472，不是 5440。
 */
function sizeFromArea(areaPixels, ratio) {
  const r = Number.isFinite(ratio) && ratio > 0 ? ratio : 16 / 9
  const long = snap32(Math.sqrt(areaPixels * Math.max(r, 1 / r)))
  return r >= 1 ? { w: long, h: snap32(long / r) } : { w: snap32(long * r), h: long }
}

function formatMp(pixels) {
  return `${(pixels / 1e6).toFixed(2)}MP`
}

/** 显式宽高的原生区间告警（不夹取、只如实回报）。 */
function explicitSizeWarnings(manifest, size) {
  const native = manifest?.resolution?.native
  if (!native || typeof native !== 'object') return []
  const area = size.w * size.h
  const minArea = Number(native.minArea) || 0
  const maxArea = Number(native.maxArea) || 0
  const out = []
  if (maxArea > 0 && area > maxArea) {
    out.push(`size-exceeds-native: 显式尺寸 ${size.w}×${size.h}（${formatMp(area)}）超出实现 ${manifest.id} 的原生上限 ${formatMp(maxArea)}；显式尺寸不夹取，按请求出图`)
  } else if (minArea > 0 && area < minArea) {
    out.push(`size-below-native: 显式尺寸 ${size.w}×${size.h}（${formatMp(area)}）低于实现 ${manifest.id} 的原生下限 ${formatMp(minArea)}；显式尺寸不夹取，按请求出图`)
  }
  return out
}

/**
 * 原生区间夹取（只对推导尺寸调用）：
 * - 面积超 resolution.native.maxArea → 长边按 32 步降，直到落回；
 * - 面积低于 minArea → 长边按 32 步升；
 * - 单边上限 16384（极端画幅的面积反解可能超）。
 * 每次夹取都进 warnings（不静默）。清单没声明 native → 原样返回（旧清单零回归）。
 */
function clampToNative(manifest, size, ratio, warnings = [], label = '') {
  const native = manifest?.resolution?.native
  if (!native || typeof native !== 'object') return size
  const minArea = Math.max(0, Number(native.minArea) || 0)
  const maxArea = Math.max(0, Number(native.maxArea) || 0)
  const r = Number.isFinite(ratio) && ratio > 0 ? ratio : 16 / 9
  const pairFor = (long) => (r >= 1
    ? { w: snap32(long), h: snap32(long / r) }
    : { w: snap32(long * r), h: snap32(long) })
  const areaOf = (s) => s.w * s.h
  const why = label ? `（${label}）` : ''
  let cur = { w: size.w, h: size.h }
  let long = r >= 1 ? cur.w : cur.h
  if (maxArea > 0 && areaOf(cur) > maxArea) {
    const before = areaOf(cur)
    let guard = 0
    while (areaOf(cur) > maxArea && long > 64 && guard++ < 8192) {
      long -= 32
      cur = pairFor(long)
    }
    warnings.push(`size-clamped-max-area: 目标面积 ${formatMp(before)}${why}超过实现 ${manifest.id} 的原生上限 ${formatMp(maxArea)}，已按 32 步夹取到 ${cur.w}×${cur.h}（${formatMp(areaOf(cur))}）`)
  } else if (minArea > 0 && areaOf(cur) < minArea) {
    const before = areaOf(cur)
    let guard = 0
    while (areaOf(cur) < minArea && long < SIZE_MAX_EDGE && guard++ < 8192) {
      long += 32
      cur = pairFor(long)
    }
    warnings.push(areaOf(cur) >= minArea
      ? `size-clamped-min-area: 目标面积 ${formatMp(before)}${why}低于实现 ${manifest.id} 的原生下限 ${formatMp(minArea)}，已按 32 步放大到 ${cur.w}×${cur.h}（${formatMp(areaOf(cur))}）`
      : `size-clamped-max-edge: 目标面积 ${formatMp(before)}${why}低于原生下限 ${formatMp(minArea)}，但已到单边上限 ${SIZE_MAX_EDGE}，停在 ${cur.w}×${cur.h}（${formatMp(areaOf(cur))}）`)
  }
  if (Math.max(cur.w, cur.h) > SIZE_MAX_EDGE) {
    const before = { ...cur }
    long = Math.min(long, SIZE_MAX_EDGE)
    cur = pairFor(long)
    warnings.push(`size-clamped-max-edge: 推导尺寸 ${before.w}×${before.h}${why}单边超过 ${SIZE_MAX_EDGE}，已夹取到 ${cur.w}×${cur.h}`)
  }
  return cur
}

/**
 * 首遍尺寸（图片契约 v2，见 docs/analysis/image-tier-resolution-contract.md §3.1）：
 *  ① resolutionLock.graph（图锁定，不可覆盖）
 *  ② 显式 width/height（只给一边 → 另一边按画布比例；**不夹取**，只 warning）
 *  ③ 显式 long_side
 *  ④ 显式 area
 *  ⑤ 项目 imageCanvas
 *  ⑥ 档位默认面积（modes[t].area / resolution.area）
 *  ⑦ 档位长边（modes[t].longSide / resolution.longSide，旧语义）
 *  ⑧ resolution.default / 兜底
 * ③~⑦ 是推导尺寸，按 resolution.native 夹取并产 warning（旧清单无 native → 逐字节不变）。
 * 返回 { w, h, warnings }；调用方忽略 warnings 也兼容。
 */
function computeManifestSize(manifest, mode, explicitW, explicitH, aspectRatio, extra = {}) {
  const warnings = []
  // 只有**图锁定**形态（resolutionLock.graph）优先于一切：首遍尺寸是图结构的一部分
  // （放大倍率写在图内节点上），显式 width/height 与画布比例都不得覆盖它，否则「放大」会从错的
  // 底片开始。**只锁倍率**形态（只有 scale）不锁首遍，照常往下走。
  // 无论哪种形态，交付尺寸都用 manifestDeliverySize() 推。
  const lock = manifest.resolutionLock
  if (lock && Array.isArray(lock.graph) && lock.graph.length >= 2) {
    return { w: snap32(lock.graph[0]), h: snap32(lock.graph[1]), warnings }
  }
  const res = manifest.resolution || {}
  const ratioOf = (s) => {
    const m = /^\s*(\d+)\s*[:/x]\s*(\d+)\s*$/.exec(String(s || '').trim())
    if (!m) return null
    const rw = Number(m[1]); const rh = Number(m[2])
    return rw > 0 && rh > 0 ? rw / rh : null
  }
  const canvasRatio = ratioOf(aspectRatio)
  const defaultPair = Array.isArray(res.default)
    ? res.default
    : (res.default && typeof res.default === 'object' && Array.isArray(res.default[mode]) ? res.default[mode] : null)
  const hasW = Number.isFinite(explicitW) && explicitW > 0
  const hasH = Number.isFinite(explicitH) && explicitH > 0
  // ② 显式宽高：两边都给原样采用；只给一边：另一边按「画布比例 → 本档 default 比例 → 16:9」推导。
  // 显式尺寸**不夹取**（用户明确要这个框），只按实现原生区间如实告警。
  if (hasW && hasH) {
    const out = { w: snap32(explicitW), h: snap32(explicitH) }
    warnings.push(...explicitSizeWarnings(manifest, out))
    return { ...out, warnings }
  }
  if (hasW || hasH) {
    const ratio = canvasRatio || (defaultPair ? defaultPair[0] / defaultPair[1] : 16 / 9)
    const out = hasW
      ? { w: snap32(explicitW), h: snap32(explicitW / ratio) }
      : { w: snap32(explicitH * ratio), h: snap32(explicitH) }
    warnings.push(...explicitSizeWarnings(manifest, out))
    return { ...out, warnings }
  }
  // follow-input（i2i 输出跟随参考图）：面积/长边**不生效**，但**不报错**，按原逻辑出图并如实告警。
  const followInput = res.policy === 'follow-input'
  if (followInput) {
    if (Number(extra.longSide) > 0 || Number(extra.areaPixels) > 0) {
      warnings.push('size-ignored-follow-input: 该实现输出跟随参考图（follow-input），area/long_side 已忽略')
    }
    if (extra.canvasTarget) {
      warnings.push('size-ignored-follow-input-canvas: 该实现输出跟随参考图（follow-input），项目图片画布（imageCanvas）不生效')
    }
  }
  // ③~⑥ 推导尺寸：先定目标面积或长边，再统一按画布比例反解 + 原生区间夹取。
  // follow-input 不参与（输出跟随参考图，任何目标面积/长边都不生效）。
  const derivedRatio = canvasRatio || 16 / 9      // 面积/长边推导：非法比例回落 16:9
  let derived = null
  let derivedLabel = ''
  if (followInput) {
    derived = null
  } else if (Number.isFinite(extra.longSide) && extra.longSide > 0) {
    derived = sizeFromLongSide(extra.longSide, derivedRatio)
    derivedLabel = '显式 long_side'
  } else if (Number.isFinite(extra.areaPixels) && extra.areaPixels > 0) {
    derived = sizeFromArea(extra.areaPixels, derivedRatio)
    derivedLabel = '显式 area'
  } else if (extra.canvasTarget && extra.canvasTarget.value > 0) {
    derived = extra.canvasTarget.type === 'area'
      ? sizeFromArea(extra.canvasTarget.value, derivedRatio)
      : sizeFromLongSide(extra.canvasTarget.value, derivedRatio)
    derivedLabel = '项目图片画布'
  } else {
    const modeArea = Number(mode && manifest.modes?.[mode]?.area) || Number(res.area) || 0
    if (modeArea > 0) {
      derived = sizeFromArea(modeArea, derivedRatio)
      derivedLabel = '档位默认面积'
    }
  }
  if (derived) {
    const clamped = clampToNative(manifest, derived, derivedRatio, warnings, derivedLabel)
    return { ...clamped, warnings }
  }
  // ⑦ 档位长边（旧语义，逐字节保持）：只有 aspect-ratio 策略且画布比例合法时生效。
  if (res.policy === 'aspect-ratio') {
    const long = (mode && manifest.modes?.[mode]?.longSide) || res.longSide || 1344
    if (canvasRatio) {
      const size = canvasRatio >= 1 ? { w: long, h: snap32(long / canvasRatio) } : { w: snap32(long * canvasRatio), h: long }
      const clamped = clampToNative(manifest, size, canvasRatio, warnings, '档位长边')
      return { ...clamped, warnings }
    }
  }
  // ⑧ default / 兜底
  const d = res.default
  if (Array.isArray(d) && d.length >= 2) return { w: snap32(d[0]), h: snap32(d[1]), warnings }
  if (d && typeof d === 'object' && Array.isArray(d[mode]) && d[mode].length >= 2) return { w: snap32(d[mode][0]), h: snap32(d[mode][1]), warnings }
  return { w: 1344, h: 768, warnings }
}

/** 交付分辨率 = 图分辨率 × resolutionLock.scale（缺省 1）。无锁时等于图分辨率。 */
function manifestDeliverySize(manifest, graphSize) {
  const scale = Number(manifest?.resolutionLock?.scale)
  if (!Number.isFinite(scale) || scale <= 0 || scale === 1) return { w: graphSize.w, h: graphSize.h }
  return { w: snap32(graphSize.w * scale), h: snap32(graphSize.h * scale) }
}

/**
 * 分辨率解析警告：让调用方知道「请求的尺寸」与「实际交付」的关系（不静默）。
 * 两种形态要分开措辞——被改写的东西不同：
 *   ① 图锁定   ：首遍尺寸被实现改写（显式宽高/画布比例都不生效）。
 *   ② 只锁倍率 ：首遍尺寸**照请求生效**，只是交付 = 首遍 × scale（二阶段，不是改写）。
 */
function resolutionLockWarning(manifest, graphSize) {
  const lock = manifest?.resolutionLock
  if (!lock) return null
  const del = manifestDeliverySize(manifest, graphSize)
  const why = lock.note ? `（${lock.note}）` : ''
  const scaleNote = Number(lock.scale) > 1 ? `（×${lock.scale} 潜空间放大）` : ''
  if (Array.isArray(lock.graph)) {
    return `实现 ${manifest.id} 锁定图分辨率 ${graphSize.w}x${graphSize.h}${why}：` +
      `显式 width/height 与画布比例均不生效，实际交付 ${del.w}x${del.h}` + scaleNote
  }
  if (!(Number(lock.scale) > 1)) return null
  return `实现 ${manifest.id} 为两阶段放大${why}：首遍 ${graphSize.w}x${graphSize.h}（按请求尺寸生效）` +
    ` → 实际交付 ${del.w}x${del.h}` + scaleNote
}

/**
 * 链式续接的兼容性判据 = **首遍尺寸一致**（不是交付尺寸一致）。
 *
 * 为什么：链上流动的是**首遍 latent**——ctx 图的 `MiniMaxH3MotionContextSaveLatent`（node 22）
 * 存的是 node 10（采样器输出），而两阶段/学习式放大发生在它**之后**。
 * 所以带 resolutionLock 的实现（hires / 学习式 2K 族）同样可以续接，
 * 只要能保证「一条链内首遍尺寸一致」；交付尺寸可以不同。
 *
 * 节点上记的两个尺寸：`width/height` = 交付尺寸，`graphWidth/graphHeight` = 首遍尺寸
 * （后者只有两阶段实现才记；普通实现两者相同）。
 *
 * @returns 不兼容时返回可直接抛出的错误信息；兼容返回 null。
 */
export function chainGraphMismatch(prevParams, graphSize) {
  const w = Number(prevParams?.graphWidth ?? prevParams?.width)
  const h = Number(prevParams?.graphHeight ?? prevParams?.height)
  if (!w || !h) return null                    // 旧节点没记尺寸：不判死，交给后续步骤
  if (w === graphSize.w && h === graphSize.h) return null
  return `链式续接要求**首遍尺寸**一致：上一镜首遍 ${w}×${h}，本镜 ${graphSize.w}×${graphSize.h}。` +
    '链上传递的是首遍 latent（放大发生在其之后），latent 无法缩放——' +
    '请让两镜用首遍尺寸相同的实现（交付尺寸可以不同），或从这里另起一链（不传 continuity_from）'
}

// ---------------------------------------------------------------------------
// 档位解析层（契约见 docs/tier-strategy-design.md）
//   产品层：capability + tier(fast|balanced|quality) → 一个实现清单
//   注册层：同 group 聚合、无加速/有加速策略投影、可用性预检
//   铁律：不静默跨档替换；选定的实现不可用就显式报错（可由用户改选，不自动换）
// ---------------------------------------------------------------------------

/** 同档候选排序：priority 降序 → 无加速优先 → id 升序（确定性；内置默认＝无加速）。 */
function sortTierCandidates(list) {
  return list.slice().sort((a, b) =>
    (Number(b.priority) || 0) - (Number(a.priority) || 0)
    || (a.accel ? 1 : 0) - (b.accel ? 1 : 0)
    || String(a.id).localeCompare(String(b.id)))
}

/** 组名：显式 group 优先，缺省以自身 id 成组（不从文件名猜）。 */
const groupNameOf = (m) => (typeof m.group === 'string' && m.group ? m.group : m.id)

/** 某能力某档的实现（排除 internal 诊断清单），已按确定性顺序排好。 */
function tierImplementations(capability, tier, registry = getRegistry()) {
  return sortTierCandidates((registry.byCapability[capability] || []).filter((m) => m.tier === tier && !m.internal))
}

/** 该能力是否已分档（至少有一档实现）。未分档 → 走旧清单兼容路径。 */
function isTieredCapability(capability, registry = getRegistry()) {
  return TIERS.some((t) => tierImplementations(capability, t, registry).length > 0)
}

/** 配置里的档位选择：capability → tier → 实现 id。 */
function getTierSelection(capability, cfg = null) {
  const c = cfg || loadConfigFile()
  const t = c.tiers && c.tiers[capability]
  return t && typeof t === 'object' && !Array.isArray(t) ? t : {}
}

/** 未分档能力的旧清单候选顺序：preferred 命中者优先，其余按注册表顺序。 */
function orderLegacyCandidates(registry, capability) {
  const list = (registry.byCapability[capability] || []).filter((m) => !m.internal)
  const pref = getPreferred(capability)
  const rank = (m) => { const i = pref.indexOf(m.id); return i < 0 ? pref.length + 1 : i }
  return list.slice().sort((a, b) => rank(a) - rank(b))
}

/**
 * `video.refine` 的解析：先走常规解析（pin / 档位 / 家族 / 候选序），再按**策略**校验，
 * 不满足时在**同档候选池**里按原序重选；显式指定/被 pin 的实现不满足 → 直接报错（不静默换）。
 *
 * 为什么单独一层：一个档位下同时有 preserve（factor/target）与 regenerate（grid）两类实现，
 * 常规解析器只按 priority 选，不知道「这次是要放大还是要重画」——那是调用面的语义。
 */
async function resolveRefineManifest(tier, explicit, strategy, registry) {
  const want = strategy === 'regenerate' ? true : false
  const pick = (list) => list
    .filter((m) => !m.internal)
    .sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0))[0]
  const matches = (m) => {
    try { return normalizeRefineBlock(m).redraw === want } catch { return false }
  }
  const first = await resolveTieredManifest('video.refine', tier, explicit, { registry })
  if (matches(first.manifest)) return first
  if (explicit) {
    throw new Error(`refine-invalid: 实现 "${explicit}" 不满足 strategy=${strategy}（redraw=${want}），请改用同类实现`)
  }
  const pool = (registry.byCapability['video.refine'] || []).filter((m) => m.tier === tier)
  const alt = pick(pool.filter(matches))
  if (!alt) {
    throw new Error(`refine-invalid: ${tier} 档没有 strategy=${strategy}（redraw=${want}）的实现`)
  }
  return {
    manifest: alt,
    tier,
    resolution: 'strategy-pool',
    warnings: [`${tier} 档默认候选不满足 strategy=${strategy}，已在该档同类实现里重选（${alt.id}）`],
  }
}

// --- 可用性预检（读 ComfyUI /object_info，带 TTL 缓存；离线＝未知，不判死）---------

const NODE_PROBE_TTL_MS = 5 * 60 * 1000
const _nodeProbe = new Map() // class_type → { ok: true|false|null, at }

/**
 * 探测 ComfyUI 是否注册某节点类。
 * true=已注册 / false=未注册 / null=未知（ComfyUI 不可达或探测失败）。
 * 离线时不判死：否则一断网整个设置页会被判为不可用。
 */
async function probeNodeClass(classType, { ttlMs = NODE_PROBE_TTL_MS, force = false } = {}) {
  const hit = _nodeProbe.get(classType)
  const now = Date.now()
  if (!force && hit && now - hit.at < ttlMs) return hit.ok
  let ok = null
  try {
    const res = await comfyFetch('/object_info/' + encodeURIComponent(classType))
    if (res.ok) {
      const json = await res.json()
      // ComfyUI 对未知节点返回 {}（空对象），已注册则返回该类名的条目
      ok = Boolean(json && typeof json === 'object' && Object.keys(json).length > 0)
    }
  } catch { ok = null }
  _nodeProbe.set(classType, { ok, at: now })
  return ok
}

// --- 存盘的 draft latent 列表（Open-H3 latent 交接用）-------------------------
const _latentFilesProbe = { at: 0, files: null }
/**
 * 读 ComfyUI 的 `OpenH3LoadRefinedLatent` 下拉，拿到 output/open_h3_latents/ 里现存的文件名——
 * `handoff='auto'` 靠它确认「文件真的还在」，而不是盲信节点 params。ttl 很短：每次渲染都会新增文件。
 * 返回 null = 查不到（节点包没装 / 离线）⇒ 调用方跳过存在性检查，不据此判死。
 */
async function probeLatentFiles({ ttlMs = 15000, force = false } = {}) {
  const now = Date.now()
  if (!force && _latentFilesProbe.files && now - _latentFilesProbe.at < ttlMs) return _latentFilesProbe.files
  try {
    const res = await comfyFetch('/object_info/OpenH3LoadRefinedLatent')
    if (res.ok) {
      const json = await res.json()
      const list = json?.OpenH3LoadRefinedLatent?.input?.required?.latent_file?.[0]
      if (Array.isArray(list)) {
        _latentFilesProbe.at = now
        _latentFilesProbe.files = list.filter((x) => typeof x === 'string' && x.endsWith('.safetensors'))
        return _latentFilesProbe.files
      }
    }
  } catch {}
  return null
}

/** 该实现的可用性：{ ok, unknown, missing }；无 requiresNodes 视为可用（不探测）。 */
async function checkAvailability(m, opts = {}) {
  const req = Array.isArray(m.requiresNodes) ? m.requiresNodes : []
  if (!req.length) return { ok: true, unknown: false, missing: [] }
  const probe = typeof opts.probe === 'function' ? opts.probe : probeNodeClass
  const missing = []
  let unknown = false
  for (const cls of req) {
    const r = await probe(cls, opts)
    if (r === false) missing.push(cls)
    else if (r === null) unknown = true
  }
  return { ok: missing.length === 0, unknown, missing }
}

/** 不可用 → 显式报错（含补救指引；**绝不静默替换**用户选定的实现）。 */
async function assertImplementationUsable(m, tier, opts = {}) {
  const a = await checkAvailability(m, opts)
  if (a.ok) return a
  const registry = opts.registry || getRegistry()
  const std = sortTierCandidates(tierImplementations(m.capability, m.tier || tier, registry).filter((x) => !x.accel && x.id !== m.id))
  throw new Error(
    `档位 ${m.tier || tier} 的实现 "${m.id}" 不可用：ComfyUI 未注册节点 ${a.missing.join('、')}。` +
    (std.length ? `可在设置页改选标准实现「${std[0].id}」，或安装对应节点后重试。` : '请安装对应节点后重试。') +
    '（本插件不会静默替换你选定的实现）')
}

// --- 解析 -------------------------------------------------------------------

/** 从调用参数取档位：显式 tier，或 mode 恰为档位名（mode 是档位的兼容别名）。 */
function tierFromArgs(opts) {
  const t = typeof opts.tier === 'string' ? opts.tier.trim() : ''
  if (TIERS.includes(t)) return t
  // 弃用别名：mode 曾是「图片 mode 轴 / 视频 mode」的入参，现在等同于 tier（兼容一版后删除）
  const m = typeof opts.mode === 'string' ? opts.mode.trim() : ''
  return TIERS.includes(m) ? m : null
}

/**
 * **内部通道**的「显式实现」：只有脚本 / 内部调用能传（`_internals.runRender(..., implementation: 'id')`）。
 *
 * 工具面**已删除** `workflow=`（实现由配置决定：设置页档位选择 / `cfg.preferred` / `cfg.pins`）。
 * 这里刻意：
 *   - 显式拒绝 `workflow=`——旧调用点必须报错，而不是静默生效（否则「实现由配置决定」立刻破功）；
 *   - 用新名字 `implementation`，与旧参数区分开。
 */
function explicitImplementationOf(opts) {
  if (opts.workflow !== undefined && opts.workflow !== null && opts.workflow !== '') {
    throw new Error(
      '不再接受 workflow=（实现由配置决定：设置页的档位选择 / cfg.preferred 家族 / cfg.pins 钉实现）。' +
      '调用方请只表达能力 + tier；脚本要钉实现请走 _internals 的 implementation= 通道')
  }
  const v = opts.implementation
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/** 非档位含义的 mode 名（旧清单自定义档，如 high/low），仅旧路径使用。 */
function legacyModeFromArgs(opts) {
  const m = typeof opts.mode === 'string' ? opts.mode.trim() : ''
  return m && !TIERS.includes(m) ? m : null
}

/**
 * capability + tier → 清单。
 * 返回 { manifest, tier, resolution, warnings }，resolution ∈ explicit | tier-config | tier-default | legacy-mode | legacy。
 * 规则（docs/tier-strategy-design.md §5）：
 *   1. 显式 workflow 优先；其 tier 与请求档位不符 → 报错（不静默）
 *   2. 配置 tiers[capability][tier] 选定的实现
 *   3. 否则该档候选首个
 *   4. 该档无实现 → 报错并列出可用档位
 *   5. 该能力完全未分档（旧清单）→ 用旧清单的 mode 名匹配请求档位；匹配不到 → 报错（不猜）
 */
async function resolveTieredManifest(capability, tier, explicitWorkflow, opts = {}) {
  const registry = opts.registry || getRegistry()
  const warnings = []

  if (explicitWorkflow) {
    const m = registry.byId[explicitWorkflow]
    if (!m) throw new Error(`workflow "${explicitWorkflow}" 不存在`)
    if (m.capability !== capability) throw new Error(`workflow "${explicitWorkflow}" 能力是 ${m.capability}，非 ${capability}`)
    if (tier && m.tier && m.tier !== tier) {
      throw new Error(
        `workflow "${m.id}" 是 ${m.tier} 档，与请求的 ${tier} 档不匹配（不静默跨档替换）：` +
        `请改请求档位，或改用提供 ${tier} 档的实现`)
    }
    if (opts.chainOnly && !m.chain) {
      const sizeHint = m.resolutionLock
        ? (Array.isArray(m.resolutionLock.graph)
          ? `。该实现锁定了图分辨率（${m.resolutionLock.graph.join('×')}）`
          : `。该实现是两阶段放大（交付 = 首遍 ×${m.resolutionLock.scale}）`)
        : ''
      throw new Error(
        `workflow "${m.id}" 不是链式续接实现：continuity_from 需要声明了 chain 的实现` +
        `（契约见 docs/shot-chain-continuity.md）` +
        sizeHint +
        (sizeHint ? `：要与它续接，上一镜必须也是**首遍尺寸相同**的实现（放大在链式存档之后，交付尺寸不参与续接）` : ''))
    }
    await assertImplementationUsable(m, tier, { ...opts, registry })
    return { manifest: m, tier: m.tier || tier || null, resolution: 'explicit', warnings }
  }

  // 未分档能力：只可能是**尚未迁移的旧清单**（如 image.from_video，或用户自建、还没声明 tier 的清单）。
  // 【重构：删除】旧的「按 mode 名匹配请求档位」路径——`mode=quality` 会凭名字隐式挑一个实现，
  // 正是「同一请求被悄悄换实现」的根源（实测踩过：漏传 workflow 时落到了别的模型）。
  // 现在只按 preferred / 候选序取一个，并**明确告知未分档、忽略请求档位**。
  if (!isTieredCapability(capability, registry)) {
    const pick = resolveManifest(registry, capability, null)
    if (tier) {
      warnings.push(
        `能力 ${capability} 尚未分档（清单 "${pick.id}" 未声明 tier）：按该实现执行，**忽略请求的 ${tier} 档**。` +
        '要让该能力支持档位，请给它提供带 tier 声明的档位清单（见 docs/unified-tier-tool-design.md）')
    }
    if (pick.modes && Object.keys(pick.modes).length) {
      warnings.push(`清单 "${pick.id}" 仍声明已废弃的 modes 字段（${Object.keys(pick.modes).join(' / ')}）：请迁移为「一档一清单 + tier 声明」`)
    }
    return { manifest: pick, tier: null, resolution: 'legacy', warnings }
  }

  let want = tier || DEFAULT_TIER
  if (!tier) warnings.push(`未指定档位，按默认 ${DEFAULT_TIER} 档解析`)

  const cfgForStrategy = opts.cfg || loadConfigFile()

  // ① 配置面**钉实现**（cfg.pins[capability]）：钉死了就不再走策略/档位默认/家族序，
  //    但**档位冲突仍然报错**（钉的是 fast 档却请求 quality ⇒ 不静默换档）。
  //    这是「去掉工具面 workflow= 之后」留给排障与基准脚本的通道（设置页可写）。
  const pinned = resolvePinnedImplementation(capability, want, cfgForStrategy, registry)
  if (pinned) {
    warnings.push(`能力 ${capability} 被配置 pin 到 "${pinned.id}"（家族 ${groupNameOf(pinned)}）：跳过档位默认与家族序`)
    await assertImplementationUsable(pinned, want, { ...opts, registry })
    return { manifest: pinned, tier: want, resolution: 'pin', warnings }
  }

  // 选中了用户自建策略时：该策略**没有**的档位就是"不存在"，显式报错而不是回退到别的实现。
  // （逐档手写快照不受此限：手写条目本身就是显式选择，照常生效。）
  const selMap = (opts.selection !== undefined ? (opts.selection || {}) : getTierSelection(capability, cfgForStrategy)) || {}
  const strat = opts.strategy !== undefined ? opts.strategy : selectedUserStrategyOf(cfgForStrategy, capability)
  // 「没指定档位」＝交给策略决定，不是"点名要 quality"：策略不含默认档时用**策略自己的**档位
  // （取该策略里最靠前的一档），并发 warning。只有**显式**点名策略不提供的档位才报错。
  if (strat && !tier && !strat.tiers[want] && !selMap[want]) {
    const mine = TIERS.filter((t) => strat.tiers[t])
    const fallback = mine[0] || Object.keys(strat.tiers)[0]
    if (fallback) {
      warnings.push(`未指定档位；当前策略「${strat.label}」只提供 ${mine.join(' / ')}，按 ${fallback} 档解析（策略没有的档位不会回退到别的实现；要 ${DEFAULT_TIER} 档请改请求或给策略加上该档）`)
      want = fallback
    }
  }
  if (strat && !strat.tiers[want] && !selMap[want]) {
    const mine = Object.keys(strat.tiers)
    throw new Error(
      `当前策略「${strat.label}」只提供 ${mine.join(' / ') || '（无档位）'} 档，没有 ${want} 档（策略定义了它提供哪些档位，不是回退到默认实现）：` +
      `请改请求档位（${mine.join(' / ')}），或在设置页把该策略加上 ${want} 档 / 改选内置默认策略 / 单档显式指定 workflow=`)
  }

  // 配置选定（opts.selection 可注入：让测试/预览不依赖本机配置里已保存的选择）
  const selected = selMap[want]
  if (selected) {
    const m = registry.byId[selected]
    if (!m) throw new Error(`档位 ${want} 选定的实现 "${selected}" 不存在（可能已被删除）：请在设置页重选`)
    if (m.capability !== capability) throw new Error(`档位 ${want} 选定的实现 "${selected}" 能力是 ${m.capability}，非 ${capability}：请在设置页重选`)
    if (m.internal) throw new Error(`档位 ${want} 选定的实现 "${selected}" 是内部诊断清单，不能作为档位实现：请在设置页重选`)
    if (m.tier && m.tier !== want) throw new Error(`档位 ${want} 选定的实现 "${selected}" 实际是 ${m.tier} 档：请在设置页修正`)
    if (opts.chainOnly && !m.chain) {
      throw new Error(
        `档位 ${want} 配置选定的实现 "${selected}" 不是链式续接实现：续接镜请显式指定 workflow=` +
        `（该档声明了 chain 的实现），或在设置页把该档改成链式实现`)
    }
    await assertImplementationUsable(m, want, { ...opts, registry })
    return { manifest: m, tier: want, resolution: 'tier-config', warnings }
  }

  // ④ 配置 preferred[capability] = **家族优先序**（家族 = group，或清单自身 id）：
  //    取第一个在「请求档位」上**有实现**的家族。图片能力从「未分档 + mode 轴」迁移到
  //    「一档一清单」后，用户原先写的 preferred: ["qwen-image-21-t2i"] **无需改动**即继续生效
  //    （三份档位清单的 group 都是 qwen-image-21-t2i）。
  const prefFamilies = getPreferred(capability, cfgForStrategy)
  if (prefFamilies.length) {
    const poolAll = tierImplementations(capability, want, registry)
    const pool = opts.chainOnly ? poolAll.filter((m) => m.chain) : poolAll
    for (const fam of prefFamilies) {
      const hit = pool.find((m) => groupNameOf(m) === fam || m.id === fam)
      if (!hit) continue
      await assertImplementationUsable(hit, want, { ...opts, registry })
      return { manifest: hit, tier: want, resolution: 'preferred-family', warnings }
    }
  }

  // ⑤ 该档候选首个。chainOnly（请求了上一镜续接）时只在**声明了 chain 的实现**里挑：
  // 不能悄悄退回普通实现——那会静默丢掉连续性，是把「续接」做成了「另起一镜」。
  const candsAll = tierImplementations(capability, want, registry)
  const cands = opts.chainOnly ? candsAll.filter((m) => m.chain) : candsAll
  if (!cands.length) {
    if (opts.chainOnly && candsAll.length) {
      throw new Error(
        `能力 ${capability} 的 ${want} 档没有链式续接实现（该档现有实现均未声明 chain）：` +
        `请改档位、安装链式续接实现，或改用它档的链式实现（显式 workflow=）`)
    }
    const avail = TIERS.filter((t) => tierImplementations(capability, t, registry).length)
    throw new Error(
      `能力 ${capability} 没有 ${want} 档实现（可用档位：${avail.join(' / ') || '无'}）：` +
      '请改档位，或上传/声明该档实现')
  }
  const pick = cands[0]
  await assertImplementationUsable(pick, want, { ...opts, registry })
  return { manifest: pick, tier: want, resolution: 'tier-default', warnings }
}

// --- 策略投影与矩阵（配置页 / UI / 技能读同一份数据） ------------------------

const DEFAULT_STRATEGY_ID = '__default'

/**
 * 每能力的策略清单（配置页单选列表的唯一数据源）：
 *  ① 一条**内置默认**：跟随注册表首选（各档的非加速首选实现），label = 该能力主家族名；
 *  ② 用户自建策略：用户在配置页用现有 workflow 逐档组合、**自己命名**（见 cfg.strategies）。
 *
 * 为什么不再按组投影出「（无加速）/（有加速）」：workflow 是原材料，**策略该由用户命名与组合**
 * （Sol / PDD 只是可选清单，不应自动变成"官方策略"）。注册表只把"默认"这一条说清楚。
 */
function projectCapabilityStrategies(registry, capability, cfg = {}, effective = null) {
  // 内置默认策略的**快照与标题都取「实际生效」**（effective 由 effectiveTiersOf 算出，含 preferred 家族序 / pins）：
  // 否则会出现「标题写 FLUX 2 文生图、实际跑 qwen-image-21-t2i」这种自相矛盾的显示。
  const tiers = {}
  for (const tier of TIERS) {
    const list = tierImplementations(capability, tier, registry)
    if (!list.length) continue
    const eff = effective && effective[tier] ? list.find((m) => m.id === effective[tier]) : null
    const pick = eff || list.find((m) => !m.accel) || list[0]
    if (pick?.id) tiers[tier] = pick.id
  }
  if (!Object.keys(tiers).length) return []
  const effFamily = (() => {
    const firstTier = TIERS.find((t) => tiers[t])
    const m = firstTier ? registry.byId[tiers[firstTier]] : null
    return m ? familyDisplayName(registry, m.capability, groupNameOf(m)) : null
  })()
  const label = effFamily || groupDisplayNameOf(registry, capability) || capability
  const sel = currentTierSelection(cfg, capability)
  // "选中态"按**实际生效**口径判定：显式选择优先，未显式选择的档位取内置默认（= effective）。
  const effOf = (tier) => sel[tier] || tiers[tier] || null
  const matches = (s) =>
    Object.keys(s.tiers || {}).length > 0 &&
    Object.entries(s.tiers).every(([t, id]) => effOf(t) === id) &&
    Object.entries(sel).every(([t, id]) => !s.tiers[t] || s.tiers[t] === id)
  const builtin = { id: DEFAULT_STRATEGY_ID, label, tiers, builtin: true, available: true, selected: matches({ tiers }) }
  const user = userStrategiesOf(cfg, capability).map((s) => ({ ...s, available: userStrategyAvailable(registry, capability, s), selected: matches(s) }))
  const all = [builtin, ...user]
  // 消歧：若某条用户策略的组合**恰好等于默认**，按匹配规则会两条同时点亮（UI 上出现两个选中单选）。
  // 此时以用户实际点过的 strategyOf 为准，只点亮那一条；没记过就仍按匹配规则。
  const picked = (cfg.strategyOf || {})[capability]
  if (picked && all.some((s) => s.id === picked)) {
    for (const s of all) s.selected = s.id === picked
  } else if (all.filter((s) => s.selected).length > 1) {
    for (const s of all) s.selected = s.builtin
  }
  return all
}

/** 该能力的主家族名（第一个有档位的实现所属组的显示名）；用于内置默认策略的显示名。 */
/** 某**家族**（group）的展示名（去掉档位括号后缀）；找不到就退回家族 id。 */
function familyDisplayName(registry, capability, family) {
  const ms = (registry.byCapability || {})[capability] || []
  const m = ms.find((x) => groupNameOf(x) === family && !x.internal)
  if (!m) return family
  return String(m.displayName || family).replace(/（[^）]*）\s*$/, '').trim() || family
}

function groupDisplayNameOf(registry, capability) {
  const ms = (registry.byCapability || {})[capability] || []
  const first = ms.find((m) => m.tier && !m.internal)
  return first ? (first.displayName || groupNameOf(first)) : ''
}

/**
 * 用户策略的规范形：`{ id, name, tiers:{tier→实现id} }`。
 * 只保留合法选择（未知 id / 跨能力跨档 id 一律丢弃），避免配置里留下死引用。
 */
function userStrategiesOf(cfg, capability) {
  const raw = ((cfg.strategies || {})[capability]) || []
  if (!Array.isArray(raw)) return []
  const out = []
  for (const s of raw) {
    if (!s || typeof s !== 'object') continue
    const name = typeof s.name === 'string' ? s.name.trim().slice(0, 40) : ''
    if (!name) continue
    const tiers = {}
    for (const [tier, id] of Object.entries(s.tiers || {})) if (typeof id === 'string' && id) tiers[tier] = id
    out.push({ id: typeof s.id === 'string' && s.id ? s.id : 'strategy-' + (out.length + 1), label: name, tiers, builtin: false })
  }
  return out.slice(0, 24)
}

/**
 * 当前选中的**用户自建策略**（没有则 null）。
 * 用途：策略定义"它提供哪些档位"——不在其中的档位对该策略而言**就不存在**（不是回退到默认）。
 */
function selectedUserStrategyOf(cfg, capability) {
  const id = (cfg.strategyOf || {})[capability]
  if (!id || id === DEFAULT_STRATEGY_ID) return null
  return userStrategiesOf(cfg, capability).find((s) => s.id === id) || null
}

/** 该能力当前生效的档位选择（配置快照；未出现的档位 = 跟随注册表首选）。 */
function currentTierSelection(cfg, capability) {
  const t = ((cfg.tiers || {})[capability]) || {}
  return typeof t === 'object' && t ? t : {}
}

/**
 * 每档**实际生效**的实现 id（与 runner 同一套顺序：pins → cfg.tiers/策略快照 → preferred 家族序 → 候选首个）。
 *
 * 为什么必须在后端算这一份：preferred 现在是**家族序**，UI 若只按「selection || 注册表首个」显示，
 * 就会把「配置指向 qwen 家族」显示成 flux —— 设置页会对用户撒谎（内置默认的标题、档位摘要、
 * 以及「编辑档位」表单的预填都会错）。唯一口径 = 这个函数。
 */
function effectiveTiersOf(cap, cfg, registry) {
  const eff = {}
  const sel = getTierSelection(cap, cfg)
  const pin = typeof cfg?.pins?.[cap] === 'string' ? cfg.pins[cap].trim() : ''
  const pref = getPreferred(cap, cfg)
  for (const tier of TIERS) {
    const cands = tierImplementations(cap, tier, registry)
    if (!cands.length) continue
    if (pin) {
      const hit = cands.find((m) => m.id === pin) || cands.find((m) => groupNameOf(m) === pin)
      if (hit) { eff[tier] = hit.id; continue }
    }
    const chosen = sel[tier] ? cands.find((m) => m.id === sel[tier]) : null
    if (chosen) { eff[tier] = chosen.id; continue }
    let famHit = null
    for (const fam of pref) {
      const h = cands.find((m) => groupNameOf(m) === fam || m.id === fam)
      if (h) { famHit = h; break }
    }
    eff[tier] = (famHit || cands[0]).id
  }
  return eff
}

/** 用户策略里选中的实现是否都可用（任一不可用 → 该策略如实置灰）。 */
function userStrategyAvailable(registry, capability, strategy) {
  for (const [tier, id] of Object.entries(strategy.tiers || {})) {
    const list = tierImplementations(capability, tier, registry)
    const hit = list.find((m) => m.id === id)
    if (!hit) return false
    if (hit.available === false) return false
  }
  return true
}

/**
 * 档位 × 实现 × 可用性矩阵（UI 与技能的唯一数据源）。
 * opts.probe=false 时不做节点预检（可用性返回 null=未知）。
 */
async function describeTierMatrix(registry = getRegistry(), opts = {}) {
  const probe = opts.probe !== false
  // 配置来源可注入（测试与工具都读同一份口径）；默认读真实配置文件。
  const cfg = opts.cfg || loadConfigFile()
  const out = {}
  for (const [cap, ms] of Object.entries(registry.byCapability)) {
    const classified = ms.filter((m) => m.tier && !m.internal)
    const unclassified = ms.filter((m) => !m.tier && !m.internal)
    if (!classified.length && !unclassified.length) continue
    const groups = {}
    for (const m of classified) (groups[groupNameOf(m)] ||= { id: groupNameOf(m), displayName: m.displayName || groupNameOf(m), tiers: {} })
    for (const m of classified) (groups[groupNameOf(m)].tiers[m.tier] ||= []).push(m)
    const desc = async (m) => {
      const a = probe ? await checkAvailability(m, opts) : { ok: null, unknown: true, missing: [] }
      return {
        id: m.id,
        displayName: m.displayName || m.id,
        tier: m.tier,
        group: groupNameOf(m),
        accel: m.accel || '',
        available: a.ok,
        missingNodes: a.missing,
        requiresNodes: m.requiresNodes || [],
        estSeconds: Number.isFinite(m.estSeconds) ? m.estSeconds : null,
        note: m.note || '',
        source: m._source || 'builtin',
        modes: Object.keys(m.modes || {}),
        // 该档的生效参数（UI 显示尺寸/步数与后端同源，不硬编码）
        longSide: (m.modes && m.modes[m.tier] && m.modes[m.tier].longSide) || null,
        // 契约 v2：档位默认目标面积 / 实现原生面积区间 / 输出口径（follow-input 跟随参考图）
        area: (m.modes && m.modes[m.tier] && m.modes[m.tier].area) || (m.resolution && m.resolution.area) || null,
        native: (m.resolution && m.resolution.native) || null,
        policy: (m.resolution && m.resolution.policy) || null,
        steps: (m.modes && m.modes[m.tier] && m.modes[m.tier].steps) || null,
        // 视频精修：同一档位下 preserve / regenerate 两类实现要分开显示（D3 不自动跨类）
        redraw: m.refine ? m.refine.redraw === true : null,
        sizing: (m.refine && m.refine.output && m.refine.output.sizing) || null,
        // 契约 v3：下游 skill 必须知道的时序与提示词约束（此前只有实现自己知道）
        timing: timingFromManifest(m),
        promptContract: resolvePromptContract({ capability: m.capability || cap, manifest: m }).id,
      }
    }
    const groupList = []
    for (const g of Object.values(groups)) {
      const tiers = {}
      for (const [tier, list] of Object.entries(g.tiers)) {
        tiers[tier] = await Promise.all(sortTierCandidates(list).map(desc))
      }
      const built = { id: g.id, displayName: g.displayName, tiers }
      groupList.push(built)
    }
    out[cap] = {
      capability: cap,
      tiered: classified.length > 0,
      tiers: TIERS.filter((t) => classified.some((m) => m.tier === t)),
      groups: groupList,
      // 策略：一条内置默认 + 用户自建（命名）策略。组只负责"清单怎么分组显示"，不再自动生成策略。
      strategies: projectCapabilityStrategies(registry, cap, cfg, effectiveTiersOf(cap, cfg, registry)),
      // 当前选中策略实际提供的档位：工具条/UI 据此收敛（策略没这个档位＝不提供，而不是回退）
      availableTiers: (() => {
        const st = selectedUserStrategyOf(cfg, cap)
        return st ? TIERS.filter((t) => st.tiers[t]) : null
      })(),
      selection: getTierSelection(cap, cfg),
      // **实际生效**的实现（与 runner 同一套顺序：pins → cfg.tiers/策略快照 → preferred 家族序 → 候选首个）。
      // 为什么必须在后端算：preferred 现在是**家族序**，UI 若只按「selection || 注册表首个」显示，
      // 就会把「配置指向 qwen 家族」显示成 flux——设置页会对用户撒谎（且内置默认的编辑表单预填也会错）。
      effective: effectiveTiersOf(cap, cfg, registry),
      unclassified: unclassified.map((m) => {
        const firstMode = Object.values(m.modes || {})[0] || {}
        // 未分档清单的分辨率声明原样透出（mode.longSide / resolution.longSide / resolution.default），
        // UI 不再硬编码 1344 之类的尺寸
        const longSide = firstMode.longSide || (m.resolution && m.resolution.longSide) || null
        const def = (m.resolution && m.resolution.default) || null
        return {
          id: m.id, displayName: m.displayName || m.id, modes: Object.keys(m.modes || {}), source: m._source || 'builtin',
          longSide,
          resolution: { policy: (m.resolution && m.resolution.policy) || null, longSide, default: def },
          timing: timingFromManifest(m),
        }
      }),
    }
  }
  return out
}

/** /api/workflows 的响应体（设置页与工具条的唯一数据源；抽成函数便于测试与复用）。 */
async function describeWorkflowsApi(registry = getRegistry(), opts = {}) {
  const matrix = await describeTierMatrix(registry, opts)
  const capabilities = Object.entries(registry.byCapability).map(([cap, ms]) => ({
    capability: cap,
    preferred: getPreferred(cap),
    tiered: Boolean((matrix[cap] || {}).tiered),
    tiers: (matrix[cap] || {}).tiers || [],
    effective: (matrix[cap] || {}).effective || {},
    selection: (matrix[cap] || {}).selection || {},
    groups: (matrix[cap] || {}).groups || [],
    // 策略：一条内置默认 + 用户自建（配置页单选列表的数据源）
    strategies: (matrix[cap] || {}).strategies || [],
    // null/undefined = 未选用户策略（档位＝各实现并集）；数组 = 当前策略只提供这些档位
    availableTiers: (matrix[cap] || {}).availableTiers || null,
    unclassified: (matrix[cap] || {}).unclassified || [],
    workflows: ms.map((m) => ({
      id: m.id,
      displayName: m.displayName || m.id,
      modes: Object.keys(m.modes || {}),
      tier: m.tier || '',
      group: groupNameOf(m),
      accel: m.accel || '',
      internal: Boolean(m.internal),
      requiresNodes: m.requiresNodes || [],
      estSeconds: Number.isFinite(m.estSeconds) ? m.estSeconds : null,
      note: m.note || '',
      output: m.output || {},
      constraints: m.constraints || {},
      assets: m.assets || {},
      // 实际生效的资产值（清单默认 ← 旧配置 models.* 映射 ← 旧 id 覆盖继承 ← 显式覆盖），
      // 供设置页显示：避免"界面显示 fp16、实际跑 int8"这类失真。
      effectiveAssets: effectiveAssetsOf(m),
      source: m._source || 'builtin',
    })),
  }))
  return { ok: true, capabilities, tiers: TIERS, errors: registry.errors }
}

/** 某清单的资产键 → 实际生效值（覆盖 > 别名/旧配置 > 清单默认）。 */
function effectiveAssetsOf(m) {
  const ov = getAssetOverrides(m.id)
  const out = {}
  for (const [k, a] of Object.entries(m.assets || {})) {
    out[k] = (ov && ov[k] !== undefined) ? ov[k] : ((a && a.default) || '')
  }
  return out
}

/** 纯逻辑：manifest + opts + aspectRatio → { mode, job, graph }（opts.refs/first_frame/last_frame 为已上传 comfy 文件名）。 */
function buildRenderGraph(manifest, opts, aspectRatio) {
  const mode = resolveMode(manifest, opts.mode)
  const isAudio = manifest.output?.mediaType === 'audio'
  const explicitW = opts.width !== undefined && opts.width !== null && opts.width !== '' ? intArg(opts, 'width', 1344) : undefined
  const explicitH = opts.height !== undefined && opts.height !== null && opts.height !== '' ? intArg(opts, 'height', 768) : undefined
  // 图片尺寸轴（契约 v2）：area / long_side / 项目 imageCanvas 只对图片能力生效；
  // 视频分辨率是模型网格 + 续接约束，本期不动（契约 §4.1）。
  const sizeExtra = String(manifest.capability || '').startsWith('image.')
    ? sizeExtraOf(opts, { imageCanvas: opts.imageCanvas })
    : {}
  const { w, h } = computeManifestSize(manifest, mode, explicitW, explicitH, aspectRatio, sizeExtra)
  const length = intArg(opts, 'length', 124)
  const seed = intArg(opts, 'seed', Math.floor(Math.random() * 2 ** 31))
  const modeCfg = mode && manifest.modes ? (manifest.modes[mode] || {}) : {}
  const steps = opts.steps !== undefined && opts.steps !== null && opts.steps !== ''
    ? intArg(opts, 'steps', 20)
    : (isAudio && manifest.params?.steps?.default !== undefined
      ? Math.max(1, Math.floor(Number(manifest.params.steps.default) || 30))
      : (modeCfg.steps ?? 20))
  const guidance = floatArg(opts, 'guidance', 3.5)
  const fps = (manifest.params?.fps?.default) || 24
  const job = {
    prompt: opts.prompt,
    width: w,
    height: h,
    length,
    seed,
    steps,
    guidance,
    fps,
    mode,
    prefix: opts.prefix || '',
    assetOverrides: getAssetOverrides(manifest.id),
  }
  if (opts.refs !== undefined) job.refs = opts.refs
  if (opts.first_frame !== undefined && opts.first_frame !== null) job.first_frame = opts.first_frame
  if (opts.last_frame !== undefined && opts.last_frame !== null) job.last_frame = opts.last_frame
  // 自动注入 manifest params 中 opts 提供的其余字段（source_video / frame_index / 未来新 param），
  // 避免新 param 漏注入（曾致 extract-frame 的 LoadVideo.file 为 null → ComfyUI 校验失败）。
  for (const pname of Object.keys(manifest.params || {})) {
    if (opts[pname] !== undefined && opts[pname] !== null && job[pname] === undefined) job[pname] = opts[pname]
  }
  const graph = buildGraphFromManifest(manifest, job)
  return { mode, job, graph }
}

/**
 * 解析「参考图引用」→ 工作区相对媒体路径（兼容旧签名：只给 project，不解析文件）。
 * 新逻辑统一在 lib/refs.js（parseMediaRef）；这里只保留 `{nodeId, media, reason}` 的旧返回形状，
 * 供 smoke-canvas-ref-resolve 与错误文案使用。
 */
function pickRefMediaPath(project, ref) {
  const p = parseMediaRef(project, ref)
  const head = String(ref || '').split('#')[0].trim()
  if (p.kind === 'asset') return { nodeId: head, media: '', reason: 'asset' }
  if (p.kind === 'invalid') return { nodeId: head, media: '', reason: p.reason }
  return { nodeId: p.ownerNodeId || head, media: p.media, reason: '' }
}

/**
 * 解析参考图 → ComfyUI 文件名。
 * 引用形态见 lib/refs.js（资产 / 节点 / 节点#字段 / 节点#data.路径 / 工作区文件）。
 * 返回 { name, media, ownerNodeId, fieldPath, kind } 或 { error: {ref, reason, candidates} }。
 */
async function resolveRefImage(root, project, lib, ref) {
  if (!ref) return { error: { ref: '', reason: '空引用', candidates: [] } }
  const parsed = parseMediaRef(project, ref, { root, kind: 'image' })
  if (parsed.kind === 'invalid') return { error: parsed }
  if (parsed.kind === 'asset') {
    const abs = resolveAssetImagePath(root, lib, parsed.assetId)
    if (!abs) return { error: { ...parsed, reason: `资产里没有图片：${parsed.assetId}` } }
    const buf = await readFile(abs)
    const up = await comfyUploadImage(buf, basename(abs))
    return { name: up.name, media: String(parsed.assetId), asset: parsed.assetId, source: parsed.ref, kind: 'asset' }
  }
  const absPath = join(root, ...String(parsed.media).split('/'))
  if (!existsSync(absPath)) return { error: { ...parsed, reason: `文件不存在：${parsed.media}` } }
  const buf = await readFile(absPath)
  const up = await comfyUploadImage(buf, basename(parsed.media))
  return {
    name: up.name, media: parsed.media, ownerNodeId: parsed.ownerNodeId || '', fieldPath: parsed.fieldPath || '',
    source: parsed.ref, kind: parsed.kind,
  }
}

/**
 * 解析参考音频 → ComfyUI input 文件名。
 * 来源：画布 audio 节点 / 画布 video 节点（取其音轨——LoadAudio 能直接读 mp4，实测无需 ffmpeg）/
 * voice:（音频资产）或 clip:（视频资产）。返回 { name, source, file, bytes, durationSec, kind }。
 */
async function resolveRefAudio(root, project, lib, ref) {
  let abs = ''
  let kind = ''
  let durationSec = null
  if (isAssetRef(ref)) {
    const id = canonicalAssetId(ref)
    const a = lib.assets[id]
    if (!a) throw new Error(`audio-ref-invalid: 资产不存在 ${ref}`)
    kind = assetKind(a)
    if (kind !== 'audio' && kind !== 'video') {
      throw new Error(`audio-ref-invalid: 资产 ${ref} 是 ${kind}，参考音频只接受音频/视频资产（图片资产请放 ref_nodes）`)
    }
    abs = resolveAssetPath(root, lib, id)
  } else {
    // 镜头表里写的是 `canvas:<音频节点 id>`（skill 的规范），工具这里同时接受带前缀与裸 id，
    // 否则「表里写 canvas:、调用传裸 id」两套写法永远对不上，门也无法逐字比对。
    const raw = String(ref).replace(/^canvas:/, '')
    const n = project.nodes.find((x) => x.id === raw)
    if (n) {
      if (n.kind !== 'audio' && n.kind !== 'video') {
        throw new Error(`audio-ref-invalid: 节点 ${ref} 是 ${n.kind}，参考音频只接受画布音频节点或视频节点（视频取其音轨）`)
      }
      if (!n.media) throw new Error(`audio-ref-invalid: 节点 ${ref} 没有媒体文件`)
      kind = n.kind
      abs = join(root, ...String(n.media).split('/'))
      // 节点自带时长优先：上传音频时按 WAV 头记过 durationSec；H3 视频节点有 length/fps。
      const recorded = Number(n.params?.durationSec)
      if (Number.isFinite(recorded) && recorded > 0) durationSec = recorded
      const len = Number(n.params?.length)
      const fps = Number(n.params?.fps) || 24
      if (durationSec == null && Number.isFinite(len) && len > 0 && fps > 0) durationSec = len / fps
    } else {
      // 统一方言：卡片#字段 / 工作区文件（audio 或 video 扩展名）
      const p = parseMediaRef(project, raw, { root })
      if (p.kind === 'invalid') {
        throw new Error(`audio-ref-invalid: ${describeRefError(p)}（可传画布音频/视频节点 id（可带 canvas: 前缀）、voice:/clip: 资产 id，或工作区音频/视频文件）`)
      }
      const k = mediaExtKind(p.media)
      if (k !== 'audio' && k !== 'video') {
        throw new Error(`audio-ref-invalid: ${basename(String(p.media))} 不是音频/视频`)
      }
      kind = k
      abs = join(root, ...String(p.media).split('/'))
    }
  }
  if (!abs || !existsSync(abs)) throw new Error(`audio-ref-invalid: 文件不存在（${ref}）`)
  const buf = await readFile(abs)
  if (buf.length > AUDIO_REF_MAX_BYTES) {
    throw new Error(`audio-ref-limit: 参考音频 ${basename(abs)} 超过 15MB（实际 ${(buf.length / 1048576).toFixed(1)}MB）`)
  }
  if (durationSec == null && kind === 'audio') durationSec = probeWavDurationSec(buf)
  if (durationSec == null) durationSec = await probeMediaDurationSec(abs)
  const up = await comfyUploadMedia(buf, basename(abs))
  return { name: up.name, source: String(ref), file: basename(abs), bytes: buf.length, durationSec, kind }
}

/**
 * 解析参考视频（H3 Ref2VA 的 ref_videos）：画布视频节点 / clip: 视频资产 → 上传 ComfyUI。
 * 与参考图不同，这里接受视频；上传后由 buildH3VideoWorkflow 用 LoadVideo→GetVideoComponents 解码成帧。
 */
async function resolveRefVideo(root, project, lib, ref) {
  let abs = ''
  let durationSec = null
  let frames = null
  if (isAssetRef(ref)) {
    const id = canonicalAssetId(ref)
    const a = lib.assets[id]
    if (!a) throw new Error(`ref-video-invalid: 资产不存在 ${ref}`)
    const kind = assetKind(a)
    if (kind !== 'video') {
      throw new Error(`ref-video-invalid: 资产 ${ref} 是 ${kind}，参考视频只接受视频资产（图片请放 ref_nodes，音频请放 audio_ref_nodes）`)
    }
    abs = resolveAssetPath(root, lib, id)
  } else {
    const raw = String(ref).replace(/^canvas:/, '')
    const n = project.nodes.find((x) => x.id === raw)
    if (n) {
      if (n.kind !== 'video') {
        throw new Error(`ref-video-invalid: 节点 ${ref} 是 ${n.kind}，参考视频只接受画布视频节点`)
      }
      if (!n.media) throw new Error(`ref-video-invalid: 节点 ${ref} 没有媒体文件`)
      abs = join(root, ...String(n.media).split('/'))
      const recorded = Number(n.params?.durationSec)
      if (Number.isFinite(recorded) && recorded > 0) durationSec = recorded
      const len = Number(n.params?.length ?? n.params?.frames)
      if (Number.isFinite(len) && len > 0) frames = len
    } else {
      // 统一方言：卡片#字段 / 工作区视频文件
      const p = parseMediaRef(project, raw, { root })
      if (p.kind === 'invalid') {
        throw new Error(`ref-video-invalid: ${describeRefError(p)}（可传画布视频节点 id、clip: 视频资产 id，或工作区视频文件）`)
      }
      if (mediaExtKind(p.media) !== 'video') {
        throw new Error(`ref-video-invalid: ${basename(String(p.media))} 不是视频（图片请放 ref_nodes，音频请放 audio_ref_nodes）`)
      }
      abs = join(root, ...String(p.media).split('/'))
    }
  }
  if (!abs || !existsSync(abs)) throw new Error(`ref-video-invalid: 文件不存在（${ref}）`)
  const buf = await readFile(abs)
  // 时长优先用**文件实测**：节点的 frames 可能是「抽样渲帧数」（白模视频是抽样后补帧的），
  // 用它除 fps 会得出远小于真实时长的值，进而被 2–15s 的规格检查误拒。
  if (durationSec == null) durationSec = await probeMediaDurationSec(abs)
  const up = await comfyUploadMedia(buf, basename(abs))
  return { name: up.name, source: String(ref), file: basename(abs), bytes: buf.length, durationSec, frames }
}

/** 画布 video 节点 → 上传到 ComfyUI input（LoadVideo 只认 input 目录）→ 返回文件名。 */
async function resolveSourceVideo(root, project, ref) {
  const n = project.nodes.find((x) => x.id === ref)
  if (!n) throw new Error('extract-invalid: 画布无此节点 ' + ref)
  if (n.kind !== 'video') throw new Error(`extract-invalid: 节点 ${ref} 不是视频节点（kind=${n.kind}）`)
  if (!n.media) throw new Error('extract-invalid: 节点无媒体文件 ' + ref)
  const abs = join(root, ...String(n.media).split('/'))
  if (!existsSync(abs)) throw new Error('extract-invalid: 媒体文件不存在 ' + n.media)
  const up = await comfyUploadImage(await readFile(abs), basename(abs))
  return up.subfolder ? up.subfolder + '/' + up.name : up.name
}

// ---------------------------------------------------------------------------
// 分档提示词库（prompt bank）
// ---------------------------------------------------------------------------
// 每个镜头一份画布文本节点，用 `## fast` / `## balanced` / `## quality` 分段存
// 该档的完整提示词。视频生成传 `prompt_node` 时按 `tier` 取对应段：缺该档就
// 降级到最近的较低档（没有则较高档）并回告 warnings——升档重渲时不会因为
// 「只写过 fast」而丢掉原提示词。生成后自动把本次实际使用的 prompt 回写本档段，
// 所以「每次生成视频的提示词都持久化在画布」不依赖调用方记得另存。

const PROMPT_BANK_MARK = 'dsh-svs-prompt-bank'
const PROMPT_BANK_VERSION = 1
const PROMPT_TIERS = TIERS

/** 从视频标题推导提示词库标题：`S01 片段` → `S01 提示词（分档）`。 */
function promptBankTitleFor(title) {
  const base = String(title || '')
    .replace(/（分档）\s*$/, '')
    .replace(/\s*[·\-—]\s*(升档|降档|重渲|重渲染|重出|quality|balanced|fast)\s*$/i, '')
    .replace(/\s*(片段|视频|镜头)\s*$/g, '')
    .replace(/[·]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\s·\-—]+$/, '')
    .trim()
  return `${base || '单镜'} 提示词（分档）`
}

/**
 * 解析提示词节点正文。
 * 返回 { title, note, tiers:{fast?,balanced?,quality?}, raw }：
 * - `tiers` 是 `## <tier>` 分段内容；
 * - `raw` 是「没有分档标题、但整段就是提示词」的旧式文本节点（兼容手写）。
 */
function parsePromptBank(content) {
  const text = String(content == null ? '' : content)
  const titleMatch = /^\s*#\s+(.+?)\s*$/m.exec(text)
  const title = titleMatch ? titleMatch[1].trim() : ''
  const lines = text.split(/\r?\n/)
  const tiers = {}
  const noteLines = []
  let current = null
  for (const line of lines) {
    if (/^\s*#\s+/.test(line)) continue
    if (/^\s*<!--\s*dsh-svs-prompt-bank\b/.test(line)) continue
    const m = /^\s*##\s+(fast|balanced|quality)\s*$/i.exec(line)
    if (m) {
      current = m[1].toLowerCase()
      if (!tiers[current]) tiers[current] = []
      continue
    }
    if (current) tiers[current].push(line)
    else noteLines.push(line)
  }
  const out = {}
  for (const tier of PROMPT_TIERS) {
    const body = (tiers[tier] || []).join('\n').trim()
    if (body) out[tier] = body
  }
  // 单份提示词库（无 ## 分段）：正文就是提示词，但要把**标题行与标记注释**剥掉——
  // 那些是节点元信息，混进 prompt 会变成「让模型照着念标题」。
  // 只对带本插件标记的内容做剥离；普通文本节点仍原样返回，避免改变既有行为。
  let raw = ''
  if (!Object.keys(out).length) {
    if (/<!--\s*dsh-svs-prompt-bank\b/.test(text)) {
      raw = lines
        .filter((l) => !/^\s*#\s+/.test(l) && !/^\s*<!--\s*dsh-svs-prompt-bank\b/.test(l))
        .join('\n').trim()
    } else {
      raw = text.trim()
    }
  }
  return { title, note: noteLines.join('\n').trim(), tiers: out, raw }
}

/** 序列化提示词节点正文（固定分段顺序，空段不写）。 */
function serializePromptBank({ title, note, tiers }) {
  const lines = [`# ${title || '提示词（分档）'}`]
  if (note) lines.push('', note)
  lines.push('', `<!-- ${PROMPT_BANK_MARK} v${PROMPT_BANK_VERSION} -->`)
  for (const tier of PROMPT_TIERS) {
    const body = String(tiers?.[tier] == null ? '' : tiers[tier]).trim()
    if (!body) continue
    lines.push('', `## ${tier}`, '', body)
  }
  return lines.join('\n').trim() + '\n'
}

/** 按档位取提示词：同档 → 最近较低档 → 最近较高档。 */
function resolvePromptForTier(bank, tier) {
  const want = PROMPT_TIERS.includes(tier) ? tier : 'quality'
  if (!bank) return { prompt: '', tierUsed: null, fallback: false, availableTiers: [] }
  if (bank.raw) return { prompt: bank.raw, tierUsed: 'raw', fallback: want !== 'quality', availableTiers: ['raw'] }
  const availableTiers = PROMPT_TIERS.filter((t) => bank.tiers?.[t])
  if (bank.tiers?.[want]) return { prompt: bank.tiers[want], tierUsed: want, fallback: false, availableTiers }
  const wi = PROMPT_TIERS.indexOf(want)
  const lower = PROMPT_TIERS.slice(0, wi).reverse().find((t) => bank.tiers?.[t])
  const higher = PROMPT_TIERS.slice(wi + 1).find((t) => bank.tiers?.[t])
  const used = lower || higher || null
  return {
    prompt: used ? bank.tiers[used] : '',
    tierUsed: used,
    fallback: Boolean(used),
    availableTiers,
  }
}

/** 找画布上属于某个视频节点的提示词库。 */
function findPromptBankForNode(project, videoNodeId) {
  if (!videoNodeId) return null
  return (project.nodes || []).find((n) => n.params?.promptBank && (n.params?.promptFor === videoNodeId || n.params?.promptForNode === videoNodeId)) || null
}

/** 找提示词节点本身（画布文本/表格节点）。 */
function findPromptBankNode(project, nodeId) {
  if (!nodeId) return null
  return (project.nodes || []).find((n) => n.id === nodeId) || null
}

/**
 * 写入/更新提示词节点。返回节点（已挂到 project.nodes）。
 * - 已有节点：保留标题/分组/顺序，只更新正文与提示词元数据；
 * - 新节点：用 opts.title 建文本节点（不导出交付文件，避免被自动送达当成交付物）。
 */
/**
 * 在 project 里写一个节点（**模块级纯实现**，工具与生成链路共用）。
 *
 * 为什么要有它：`canvas_put` 是画布的唯一写入入口，但**生成链路内部**
 * （comfy_generate_video 把提示词自动持久化）也需要写节点。两边各写一套 =
 * 两套幂等规则、两套参数，迟早漂。所以抽成这一个函数，两边都调它。
 *
 * 返回 { node, created }；不合法时抛错。
 */
/**
 * 同 nodeId 重渲时要**保留**的参数（D9：重渲是合并，不是整体替换）。
 *
 * 只保留「产物身份 / 归属 / 人工决定」这一层；生成类参数（ref_nodes / prompt / recipe /
 * versions / selfCheck …）由本次渲染重新写入，避免旧的引用或自检结论冒充新的。
 */
const PRESERVED_RENDER_PARAMS = ['meta', 'dependsOn', 'shot', 'shotId', 'character', 'cardVariant', 'pairedNodeId', 'auxiliary', 'auxKind', 'owner']
function preservedParamsFor(prev) {
  const out = {}
  const p = prev?.params || {}
  for (const k of PRESERVED_RENDER_PARAMS) if (p[k] !== undefined) out[k] = p[k]
  return out
}

/**
 * 节点 → 生成配方（recipe）。
 * 新节点从 `params.recipe` 原样取；D8 之前的老节点从散落参数回退推断——
 * 否则「老节点点抽卡」会退化成纯文本生成（参考图/形状/镜号全丢）。
 */
function recipeFromNode(node) {
  const p = node?.params || {}
  const stored = p.recipe && typeof p.recipe === 'object' ? p.recipe : null
  if (stored) return { ...stored }
  const isVideo = node?.kind === 'video'
  const refs = Array.isArray(p.ref_nodes) ? p.ref_nodes.filter(Boolean) : []
  return {
    dialectVersion: REF_DIALECT,
    capability: p.capability || (isVideo
      ? 'video.reference2video'
      : (refs.length ? 'image.image2image' : 'image.text2image')),
    type: isVideo ? (p.type || (p.first_frame_node || p.last_frame_node ? 'i2v' : 'r2v')) : null,
    ref_nodes: refs,
    first_frame_node: p.first_frame_node || null,
    last_frame_node: p.last_frame_node || null,
    audio_ref_nodes: Array.isArray(p.audio_ref_nodes) ? p.audio_ref_nodes : [],
    ref_video_nodes: Array.isArray(p.ref_video_nodes) ? p.ref_video_nodes : [],
    continuity_from: p.continuity_from || p.continuityFrom || null,
    width: null,
    height: null,
    length: isVideo ? (Number(p.requestedLength) || Number(p.length) || null) : null,
    tier: p.tier || null,
    shot_id: p.shotId || null,
    ref_variant: p.ref_variant || null,
    prompt_contract: null,
    asset_kind: p.assetKind || p.asset_kind || null,
    character: p.character || null,
    card_variant: p.cardVariant || p.card_variant || null,
  }
}

/** 一次生成用到的全部参考槽位（顺序即 UI 展示顺序）。 */
const REF_SLOTS = ['ref_nodes', 'first_frame_node', 'last_frame_node', 'ref_video_nodes', 'audio_ref_nodes', 'continuity_from']
/**
 * 节点类型能用的参考槽位。
 * 图片节点只有 i2i 的图片参考；首/末帧、参考视频、参考音频、续接都是**视频生成**的输入，
 * 出现在图片节点上只会误导（保存了也不会被图片能力使用）。
 */
function refSlotsForKind(kind) {
  if (kind === 'video') return REF_SLOTS
  if (kind === 'image') return ['ref_nodes']
  return []
}
function refSlotsOf(node) {
  const r = recipeFromNode(node)
  const out = []
  for (const slot of REF_SLOTS) {
    const v = r[slot]
    if (Array.isArray(v)) v.forEach((ref, index) => { if (ref) out.push({ slot, index, ref: String(ref) }) })
    else if (v) out.push({ slot, index: 0, ref: String(v) })
  }
  return out
}

/** 单个引用 → 画布展示信息（label / 媒体路径 / 失效原因）。 */
function describeRefForUi(root, project, lib, item) {
  const p = parseMediaRef(project, item.ref, { root })
  if (p.kind === 'invalid') return { ...item, error: p.reason, candidates: p.candidates || [] }
  if (p.kind === 'asset') {
    const a = lib.assets[p.assetId]
    return {
      ...item,
      resolved: {
        kind: 'asset', assetId: p.assetId,
        label: a ? assetDisplayName(a) : p.assetId,
        mediaKind: a ? assetKind(a) : '',
      },
    }
  }
  const owner = p.ownerNodeId ? project.nodes.find((n) => n.id === p.ownerNodeId) : null
  let label = owner?.title || basename(String(p.media))
  if (owner && p.fieldKey) {
    const idx = Number(p.itemIndex)
    const list = Array.isArray(owner.params?.values?.[p.fieldKey]) ? owner.params.values[p.fieldKey] : []
    const it = idx >= 0 ? list[idx] : null
    if (it) label = `${owner.title} · ${it.label || it.key || `#${idx + 1}`}`
    else label = `${owner.title} · ${p.fieldKey}`
  } else if (owner && String(p.fieldPath || '').startsWith('data.')) {
    label = `${owner.title} · ${String(p.fieldPath).slice(5)}`
  }
  return {
    ...item,
    resolved: {
      kind: p.kind,
      label,
      media: p.media,
      mediaKind: mediaExtKind(p.media),
      ownerNodeId: p.ownerNodeId || null,
      fieldPath: p.fieldPath || null,
    },
  }
}

function putNodeInProject(project, spec) {
  const group = String(spec.group || DEFAULT_GROUP)
  const title = String(spec.title || '').trim()
  if (!title) throw new Error('节点必须有 title')
  const kind = canonicalKind(spec.kind || 'text')
  let node = spec.nodeId ? project.nodes.find((n) => n.id === spec.nodeId) : null
  if (spec.nodeId && !node) throw new Error(`节点不存在：${spec.nodeId}`)
  if (!node && spec.upsert !== false) {
    node = project.nodes.find((n) => n.title === title && (n.group || DEFAULT_GROUP) === group) || null
  }
  const created = !node
  if (!node) {
    node = {
      id: randomUUID(),
      kind,
      title,
      content: '',
      group,
      status: 'ready',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      order: nextOrder(project.nodes),
      params: {},
    }
    project.nodes.push(node)
  }
  if (spec.kind && canonicalKind(node.kind) !== kind) {
    throw new Error(`不能改 kind：节点 ${node.id} 是 ${node.kind}，请求写 ${spec.kind}`)
  }
  // report → page 的兼容迁移：旧节点被新写入命中时升级 kind（同一语义，不新建节点）
  if (node.kind !== kind) node.kind = kind
  // 配置卡由系统维护（内容/参数都由 applyProjectConfig 生成），任何写入入口都不许直接改它。
  if (node.params?.configCard && spec.content !== undefined && String(spec.content) !== String(node.content ?? '')) {
    throw new Error('配置卡由系统维护：请用画布「⚙ 配置」或 canvas_set_state 修改，不要直接写配置卡节点')
  }
  if (spec.content !== undefined) node.content = String(spec.content)
  if (spec.media !== undefined) node.media = spec.media
  node.title = title
  node.group = group
  node.status = 'ready'
  node.updatedAt = Date.now()
  const p = { ...(node.params || {}) }
  if (spec.meta && typeof spec.meta === 'object') p.meta = { ...(p.meta || {}), ...spec.meta }
  if (Array.isArray(spec.dependsOn)) p.dependsOn = spec.dependsOn.map(String)
  if (Array.isArray(spec.editable)) p.editable = spec.editable.map(String)
  if (Array.isArray(spec.readonly)) p.readonly = spec.readonly.map(String)
  if (spec.values && typeof spec.values === 'object') p.values = { ...(p.values || {}), ...spec.values }
  if (spec.editor) p.editor = String(spec.editor)
  if (Array.isArray(spec.fields)) {
    p.fields = spec.fields.map((f) => ({
      key: String(f.key || ''),
      label: String(f.label || f.key || ''),
      type: String(f.type || 'text'),
      path: f.path === undefined ? '' : String(f.path),
      editable: f.editable === true,
      ...(Number.isInteger(f.rows) ? { rows: f.rows } : {}),
      ...(Array.isArray(f.options) ? { options: f.options } : {}),
      ...(f.item && typeof f.item === 'object' ? { item: f.item } : {}),
      ...(f.derive ? { derive: String(f.derive) } : {}),
    }))
  }
  if (spec.key) p.key = String(spec.key)
  if (spec.layout) p.layout = String(spec.layout)
  if (spec.derived && typeof spec.derived === 'object') p.derived = spec.derived
  if (spec.base && typeof spec.base === 'object') p.base = spec.base
  if (spec.page) p.page = spec.page
  if (spec.report) p.page = spec.report   // 旧入口：report 参数落到 page
  if (p.report && !p.page) { p.page = p.report; delete p.report }  // 旧节点迁移
  if (spec.data && typeof spec.data === 'object') p.data = spec.data
  if (spec.template && typeof spec.template === 'object') p.template = spec.template
  if (spec.card && typeof spec.card === 'object') p.card = spec.card
  if (spec.generate && typeof spec.generate === 'object') p.generate = spec.generate
  if (spec.view && typeof spec.view === 'object') p.view = spec.view
  // 数据坐标（双向同步锚点）：写一次就记住，之后 values 一改自动写回 JSON。
  // 保留已存在的 base/baseRev：重投影只刷新坐标，不能把同步基线抹掉。
  if (spec.source && typeof spec.source === 'object' && spec.source.dataset && spec.source.path) {
    p.source = {
      ...(p.source || {}),
      dataset: String(spec.source.dataset),
      path: String(spec.source.path),
      fields: Array.isArray(spec.source.fields) ? spec.source.fields.map(String) : [],
    }
  }
  node.params = p
  delete node.file
  return { node, created }
}

function upsertPromptBankNode(project, opts) {
  const { nodeId, title, group, tier, prompt, promptFor } = opts
  let node = nodeId ? findPromptBankNode(project, nodeId) : null
  if (node && node.kind !== 'text' && node.kind !== 'table') {
    throw new Error(`prompt_node 必须是画布文本节点（当前是 ${node.kind || '未知'}）：${nodeId}`)
  }
  const isNew = !node
  if (!node) {
    node = {
      id: randomUUID(),
      kind: 'text',
      title: title || '提示词（分档）',
      content: '',
      group: group || DEFAULT_GROUP,
      params: {},
      status: 'ready',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      order: nextOrder(project.nodes),
    }
    project.nodes.push(node)
  }
  // v1.21：**提示词不分档**——节点正文就是提示词本身，不再写 `## fast / ## balanced / ## quality`。
  // 换档只变采样（步数 / 耗时），不换提示词。
  const keepTitle = node.title || title || '提示词'
  const nextTitle = title && (isNew || !node.title) ? title : keepTitle
  node.title = nextTitle
  node.content = String(prompt || '').trim()
  delete node.file
  node.group = node.group || group || DEFAULT_GROUP
  node.status = 'ready'
  node.params = {
    ...(node.params || {}),
    promptBank: true,
    promptBankVersion: PROMPT_BANK_VERSION,
    promptFor: promptFor || node.params?.promptFor || null,
    updatedAt: Date.now(),
  }
  return node
}

/** 通用渲染：capability → manifest → 编译图 → ComfyUI → 下载 → 写画布节点。 */
/** 抽取类能力不需要提示词：不要用生成能力的 prompt 门禁拦截它。 */
export function isPromptFreeCapability(capability) {
  return String(capability) === 'image.from_video' || String(capability) === 'image.crop'
}

/**
 * 通用渲染入口：能力 + 档位 → 注册表解析实现 → 构图 → 提交 ComfyUI。
 */
async function runRender(ctx, opts) {
  const { workspaceId, exec } = opts
  const { root, sessionId } = resolveSessionRoot(ctx, opts.sessionId, workspaceId, exec)
  const project = await loadProject(root, sessionId)
  // 长任务并发保护（见 commitRenderProject）：记下读入时的快照，提交时比对磁盘是否被改过。
  const projectSnapshotText = stableStringify(project)
  const aspectRatio = project.settings?.aspectRatio
  const settings = project.settings || {}
  // 尺寸参数互斥（契约 v2）：{width/height} / area / long_side 一次只能表达一类。
  // 放在任何副作用（上传参考图、建节点）之前——非法请求不产生任何痕迹。
  assertSizeAxesExclusive(opts)

  // 档位 = 项目属性：能力入参一律不采信（v1.23 起 tier 不是能力参数）。
  // 旧调用方仍传 tier / mode 时给一条可照做的 warning，然后按项目配置执行。
  const cap = String(opts.capability || '')
  const profile = generationProfileOf(project)
  const tierForCapability = (c) => {
    if (c === 'image.text2image' || c === 'image.image2image') return profile.image.tier
    if (c === 'video.reference2video' || c === 'video.image2video' || c === 'video.text2video'
      || c === 'video.upscale' || c === 'video.interpolate' || c === 'video.regenerate' || c === 'video.refine') return profile.video.tier
    return null
  }
  const inputTier = typeof opts.tier === 'string' && TIERS.includes(opts.tier) ? opts.tier : null
  const inputMode = typeof opts.mode === 'string' && TIERS.includes(opts.mode) ? opts.mode : null
  // 内部通道（scripts/e2e/bench 走 _internals.runRender）保留显式档位；工具面不采信。
  const internalTier = opts._internalTier === true ? inputTier : null

  const registry = getRegistry()
  // 档位解析：capability + 项目档位 → 实现清单（不静默跨档替换；不可用显式报错）
  // 内部通道可显式覆盖档位；工具面只有项目配置一条路。
  const wantTier = internalTier || tierForCapability(cap)
  const wantContinuity = typeof opts.continuity_from === 'string' && opts.continuity_from.trim() !== ''
  const resolved = await resolveTieredManifest(opts.capability, wantTier, explicitImplementationOf(opts), { registry, chainOnly: wantContinuity })
  const manifest = resolved.manifest
  if ((inputTier || inputMode) && !internalTier) {
    const used = resolved.tier || wantTier || '(未分档)'
    resolved.warnings = [...(resolved.warnings || []),
      `档位属于项目配置（本次 ${used}）：传入的 ${inputTier ? `tier=${inputTier}` : ''}${inputMode ? `${inputTier ? ' / ' : ''}mode=${inputMode}` : ''} 未生效。`
      + `要换档请用 canvas_set_state(${String(opts.capability || '').startsWith('image.') ? 'imageTier' : 'videoTier'}=…) 改项目档位`]
  }
  if (opts.ref_variant !== undefined) {
    resolved.warnings = [...(resolved.warnings || []), 'ref_variant 已废弃（v1.23）：新管线用分镜帧当参考，角色卡版本由出卡流程决定。本次传入被忽略']
  }
  if (opts.prompt_contract !== undefined) {
    resolved.warnings = [...(resolved.warnings || []), 'prompt_contract 已收进项目配置（video.promptContract）：本次传入的逐次覆盖被忽略']
  }
  // 音频能力（如 audio.music）：没有画面尺寸，runner 要跳过分辨率推导与尺寸告警。
  const isAudioOutput = manifest.output?.mediaType === 'audio'
  // 形状 × 参数校验：尽早做，所有入口（工具面 / HTTP 路由 / 脚本）受同一张真值表约束；
  // 放在上传之前，非法请求不产生任何副作用（不上传参考图、不建节点）。
  const shapeCheck = validateVideoArgs(manifest.capability, { ...opts, capability: manifest.capability })
  if (shapeCheck.warnings.length) resolved.warnings = [...(resolved.warnings || []), ...shapeCheck.warnings]
  // 参数支持面检查：调用方传了、但所选实现**没有注入点**的参数 → 明确告警（禁止静默丢弃）。
  // 典型：给 Qwen 清单传 guidance（cfg 固定 1）、给 i2i 传 width/height（尺寸跟随参考图）。
  const supportedParams = isAudioOutput
    ? ['steps', 'seed', 'guidance', 'duration', 'cfg']
    : ['width', 'height', 'length', 'steps', 'seed', 'guidance']
  for (const k of ['width', 'height', 'length', 'steps', 'seed', 'guidance', 'duration', 'cfg']) {
    const v = opts[k]
    if (v === undefined || v === null || v === '') continue
    if (supportedParams.includes(k) && manifest.params && manifest.params[k] !== undefined) continue
    resolved.warnings = [...(resolved.warnings || []), `参数 ${k} 未生效：实现 ${manifest.id} 没有它的注入点（该参数由实现自身固定或由输入决定）`]
  }
  if (isAudioOutput) {
    if (opts.duration !== undefined && opts.duration !== null && opts.duration !== '') {
      const dur = Number(opts.duration)
      const c = manifest.constraints?.audio || {}
      if (!Number.isFinite(dur) || dur <= 0) throw new Error(`duration 非法：${opts.duration}（应为正数秒）`)
      if (c.minSeconds !== undefined && dur < c.minSeconds) throw new Error(`duration 太小：${dur}s（实现下限 ${c.minSeconds}s）`)
      if (c.maxSeconds !== undefined && dur > c.maxSeconds) throw new Error(`duration 太大：${dur}s（实现上限 ${c.maxSeconds}s）`)
    }
  }
  const mode = resolveMode(manifest, resolved.tier || (typeof opts.mode === 'string' ? opts.mode : null), {
    strict: Boolean(wantTier || resolved.tier),
  })
  const nodeId = opts.nodeId || randomUUID()
  // 重放差异提示：节点上记的是上次的产物戳，档位以项目配置为准（不按旧档复现）。
  {
    const prevStamp = project.nodes.find((n) => n.id === nodeId)?.params?.tier
    if (prevStamp && resolved.tier && prevStamp !== resolved.tier) {
      resolved.warnings = [...(resolved.warnings || []),
        `本节点上次是 ${prevStamp} 档渲的，本次按项目配置 ${resolved.tier} 重渲（要复现旧档请先把项目档位改回 ${prevStamp}）`]
    }
  }
  // 图片尺寸轴（契约 v2）：area（MP→像素）/ long_side（像素）/ 项目 imageCanvas 只作用于图片能力。
  // 非图片能力传了 area/long_side 不报错，但**如实告警**（视频分辨率是模型网格 + 续接约束，本期不动）。
  const isImageCapability = String(manifest.capability || '').startsWith('image.')
  const sizeExtra = sizeExtraOf(opts, { imageCanvas: profile.image.canvas })
  if (!isImageCapability && (sizeExtra.areaPixels > 0 || sizeExtra.longSide > 0)) {
    resolved.warnings = [...(resolved.warnings || []), `size-args-ignored-capability: area/long_side 只作用于图片能力（image.*），本次实现 ${manifest.id} 是 ${manifest.capability}，已忽略`]
  }
  if (isImageCapability && (sizeExtra.areaPixels > 0 || sizeExtra.longSide > 0)
    && manifest.resolution?.policy !== 'follow-input'
    && !manifest.params?.width && !manifest.params?.height) {
    resolved.warnings = [...(resolved.warnings || []), `size-args-ignored-injection: 实现 ${manifest.id} 没有 width/height 注入点（输出由参考图/实现决定），area/long_side 无法生效`]
  }
  const effSize = isAudioOutput ? { w: 0, h: 0 } : computeManifestSize(manifest, mode,
    opts.width !== undefined && opts.width !== null && opts.width !== '' ? intArg(opts, 'width', 1344) : undefined,
    opts.height !== undefined && opts.height !== null && opts.height !== '' ? intArg(opts, 'height', 768) : undefined,
    aspectRatio, isImageCapability ? sizeExtra : {})
  // 尺寸推导的如实回报（夹取 / follow-input 忽略 / 显式尺寸超原生区间）并入本次结果。
  if (!isAudioOutput && Array.isArray(effSize.warnings) && effSize.warnings.length) {
    resolved.warnings = [...(resolved.warnings || []), ...effSize.warnings]
  }
  // effSize 是**图分辨率**（注入到图里的 width/height）。带 resolutionLock 的实现（两阶段潜空间放大）
  // 在二遍把 latent 放大 scale 倍，所以**实际交付**尺寸是 manifestDeliverySize()——画布节点要记交付尺寸，
  // 否则「同分辨率才能拼接」的判断会拿底片尺寸去比成片。
  const lockSize = isAudioOutput ? { w: 0, h: 0 } : manifestDeliverySize(manifest, effSize)
  const lockWarn = isAudioOutput ? null : resolutionLockWarning(manifest, effSize)
  if (lockWarn) resolved.warnings = [...(resolved.warnings || []), lockWarn]
  const modeCfg = mode && manifest.modes ? (manifest.modes[mode] || {}) : {}
  const steps = opts.steps !== undefined && opts.steps !== null && opts.steps !== ''
    ? intArg(opts, 'steps', 20)
    : (isAudioOutput && manifest.params?.steps?.default !== undefined
      ? Math.max(1, Math.floor(Number(manifest.params.steps.default) || 30))
      : (modeCfg.steps ?? 20))
  const guidance = floatArg(opts, 'guidance', 3.5)

  // ---- 提示词：节点自身 params.prompt（唯一真相）或显式 prompt_node（外部提示词库） ----
  // D7：提示词属于产物节点本身。生成视频不再自动建文本节点；prompt_node 只在调用方
  // **显式**传进来时使用（skill 自定义提示词库 / 人工指定）。重渲时优先读节点自己上次的
  // prompt，而不是读一个可能已经过期的文本节点。
  const promptFree = isPromptFreeCapability(manifest.capability)
  const promptTier = resolved.tier || wantTier || (PROMPT_TIERS.includes(mode) ? mode : 'quality')
  let inlinePrompt = String(opts.prompt == null ? '' : opts.prompt).trim()
  let promptSource = inlinePrompt ? 'inline' : ''
  let promptBankNode = null
  const promptBankId = typeof opts.prompt_node === 'string' ? opts.prompt_node.trim() : ''
  if (promptBankId) {
    promptBankNode = findPromptBankNode(project, promptBankId)
    if (!promptBankNode) throw new Error(`prompt_node 指向的画布节点不存在: ${promptBankId}`)
  }
  if (!inlinePrompt && !promptBankId && opts.nodeId) {
    // 同节点重渲的零参数路径：读节点自己的提示词（不是它可能引用过的文本节点）
    const prev = project.nodes.find((n) => n.id === opts.nodeId)
    const own = String(prev?.params?.prompt || '').trim()
    if (own) { inlinePrompt = own; promptSource = 'node' }
  }
  let effectivePrompt = inlinePrompt
  let promptPick = null
  if (!promptSource) promptSource = 'bank'
  if (!effectivePrompt && !promptFree) {
    if (!promptBankNode) throw new Error('缺少 prompt：请传 prompt，或传 prompt_node（分档提示词库画布文本节点）')
    // v1.21：**提示词不分档**。prompt_node 指向的节点正文就是提示词本身，原样使用。
    // 存量数据里可能有旧的「## fast / ## balanced / ## quality」分段——读取时自动降级为
    // 「按 tier 取对应段」，取不到就把整段正文当提示词（不报错），行为可预期且不会让人白跑。
    const parsed = parsePromptBank(promptBankNode.content)
    const hasTiers = parsed.tiers && Object.keys(parsed.tiers).length > 0
    if (hasTiers) {
      const picked = resolvePromptForTier(parsed, promptTier)
      if (picked?.prompt) {
        effectivePrompt = picked.prompt
        promptPick = picked
        resolved.warnings = [...(resolved.warnings || []), `提示词节点「${promptBankNode.title || promptBankNode.id}」是旧式分档格式，已按 ${promptTier} 档取用；新写法直接写一整段正文即可`]
      }
    }
    if (!effectivePrompt) {
      const body = String(promptBankNode.content || '').trim()
      if (!body) throw new Error(`提示词节点「${promptBankNode.title || promptBankNode.id}」正文为空`)
      effectivePrompt = body
      promptPick = { prompt: body, tierUsed: 'single', fallback: false, availableTiers: ['single'] }
    }
  }

  const lib = loadLibrary(root)
  const refNodes = Array.isArray(opts.ref_nodes) ? [...opts.ref_nodes] : []

  // 参考音频（Ref2VA <Audio N>）→ 上传 ComfyUI。放在参考图之前解析，校验失败不上传任何东西。
  const audioRefIds = (Array.isArray(opts.audio_ref_nodes) ? opts.audio_ref_nodes : [])
    .map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
  const audioRefsResolved = []
  if (audioRefIds.length) {
    if (manifest.capability !== 'video.reference2video') {
      throw new Error(`audio-ref-shape: 参考音频只支持视频参考生成（video.reference2video），当前实现 ${manifest.id} 是 ${manifest.capability}`)
    }
    // 所选实现必须有音频注入点（清单声明 params.ref_audios）。没有 = 显式失败，不静默丢弃。
    if (!manifest.params || manifest.params.ref_audios === undefined) {
      throw new Error(`audio-ref-unsupported: 实现 ${manifest.id} 没有参考音频注入点（params.ref_audios）。请换支持 <Audio N> 的 ref2v 实现，或不传 audio_ref_nodes`)
    }
    for (const rid of audioRefIds) audioRefsResolved.push(await resolveRefAudio(root, project, lib, rid))
    const totalSec = audioRefsResolved.reduce((acc, a) => acc + (a.durationSec || 0), 0)
    const unknown = audioRefsResolved.some((a) => a.durationSec == null)
    for (const a of audioRefsResolved) {
      if (a.durationSec == null) continue
      if (a.durationSec < AUDIO_REF_MIN_SEC - 0.05 || a.durationSec > AUDIO_REF_MAX_SEC + 0.05) {
        throw new Error(`audio-ref-invalid: 参考音频 ${a.file} 时长 ${a.durationSec.toFixed(2)}s，官方要求每段 2–15s`)
      }
    }
    if (!unknown && totalSec > AUDIO_REF_TOTAL_SEC + 0.05) {
      throw new Error(`audio-ref-invalid: 参考音频总时长 ${totalSec.toFixed(2)}s 超过 15s 上限`)
    }
    resolved.warnings = [...(resolved.warnings || [])]
    if (unknown) resolved.warnings.push('参考音频时长无法校验（本机无 ffprobe 且来源节点未记录时长）：请自行确认每段 2–15s、总时长 ≤15s')
    if (promptTier === 'fast') resolved.warnings.push('fast 档是 4 步 turbo 蒸馏：官方文档说明会削弱 reference/audio 强度。要稳住声线建议 balanced / quality')
    // prompt 守卫：传了音频却没写 <Audio N>，参考可能只被当环境音；反过来声明了却没输入也是空绑定。
    if (!/<Audio\s*\d/i.test(effectivePrompt)) {
      resolved.warnings.push('已传参考音频，但 prompt 未出现 <Audio N> 声明：参考可能只被当环境音。按官方 Ref2VA 规范补 "<Audio 1> is the voice-timbre reference for <Subject 1> (S1)." 与 "<Audio 1>: reference - ..."')
    }
  } else if (/<Audio\s*\d/i.test(effectivePrompt)) {
    resolved.warnings = [...(resolved.warnings || []), 'prompt 声明了 <Audio N> 但本次没有传 audio_ref_nodes：这是空绑定，模型只能靠文字描述猜音色']
  }

  // 参考视频（白模，H3 Ref2VA 的 ref_videos）：只支持视频参考生成。
  // 与参考图不同，它进的是 ref_videos.ref_video_N（IMAGE 帧序列），由清单的 preprocess 链解码。
  const refVideoIds = (Array.isArray(opts.ref_video_nodes) ? opts.ref_video_nodes : [])
    .map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
  const refVideosResolved = []
  if (refVideoIds.length) {
    if (manifest.capability !== 'video.reference2video') {
      throw new Error(`ref-video-shape: 参考视频只支持视频参考生成（video.reference2video），当前实现 ${manifest.id} 是 ${manifest.capability}`)
    }
    if (!manifest.params || manifest.params.ref_videos === undefined) {
      throw new Error(`ref-video-unsupported: 实现 ${manifest.id} 没有参考视频注入点（params.ref_videos）。请换支持 ref_videos 的 ref2v 实现，或不传 ref_video_nodes`)
    }
    if (refVideoIds.length > REF_VIDEO_MAX_COUNT) {
      throw new Error(`ref-video-limit: 参考视频最多 ${REF_VIDEO_MAX_COUNT} 段（当前 ${refVideoIds.length} 段）`)
    }
    for (const rid of refVideoIds) refVideosResolved.push(await resolveRefVideo(root, project, lib, rid))
    for (const v of refVideosResolved) {
      if (v.durationSec == null) continue
      if (v.durationSec < REF_VIDEO_MIN_SEC - 0.05 || v.durationSec > REF_VIDEO_MAX_SEC + 0.05) {
        throw new Error(`ref-video-invalid: 参考视频 ${v.file} 时长 ${v.durationSec.toFixed(2)}s，H3 Ref2VA 要求每段 2–15s（超长请先截断，或用 continuity_from 续接）`)
      }
    }
    if (refVideosResolved.some((v) => v.durationSec == null)) {
      resolved.warnings = [...(resolved.warnings || []), '参考视频时长无法校验（来源节点未记录时长且本机无 ffprobe）：请自行确认每段 2–15s']
    }
    if (promptTier === 'fast') {
      resolved.warnings = [...(resolved.warnings || []), 'fast 档是 4 步 turbo 蒸馏：官方说明会削弱 reference 强度，参考视频对构图/摆位的约束会变松']
    }
    if (!/<Video\s*\d/i.test(effectivePrompt)) {
      resolved.warnings = [...(resolved.warnings || []), '已传参考视频，但 prompt 未出现 <Video N> 声明：按官方 Ref2VA 规范补「<Video 1> is the reference for blocking and camera.」，否则参考可能被忽略']
    }
  } else if (/<Video\s*\d/i.test(effectivePrompt)) {
    resolved.warnings = [...(resolved.warnings || []), 'prompt 声明了 <Video N> 但本次没有传 ref_video_nodes：这是空绑定，模型只能靠文字描述猜构图']
  }

  // 上传参考图/首末帧（资产 id / 画布节点 id / 节点#字段 / 工作区文件 → ComfyUI 文件名）
  const refs = []
  const unresolvedRefs = []
  // 引用的溯源：文件引用写 ref_files，能反查到 owner 的写 ref_owners（依赖边 / 失效传播用）
  const refFiles = []
  const refOwners = []
  const noteRefOrigin = (got) => {
    if (!got) return
    if (got.ownerNodeId && !refOwners.includes(got.ownerNodeId)) refOwners.push(got.ownerNodeId)
    if (got.kind === 'file' && got.media && !refFiles.includes(got.media)) refFiles.push(got.media)
  }
  for (const rid of refNodes) {
    const got = await resolveRefImage(root, project, lib, rid)
    if (got?.name) { refs.push(got.name); noteRefOrigin(got) }
    else unresolvedRefs.push(got?.error || { ref: rid, reason: '无法解析' })
  }
  // 参考图解析失败**必须报错**：以前是静默跳过，于是 r2v 变成零参考生成，
  // 用户拿到身份漂移的片子却没有任何提示。
  if (unresolvedRefs.length) {
    const detail = unresolvedRefs.map((e) => describeRefError(e)).join('；')
    throw new Error(
      `ref-unresolved: 以下参考图无法解析成图片：${detail}。`
      + '可接受：画布节点 id、<节点id>#<字段>[i]、<节点id>#data.<路径>、资产 id、工作区文件路径（如 canvas/<sid>/x.png 或 file:frames/x.png）。',
    )
  }
  // ref_files：工作区内的文件路径（character-refs 的 plugin 请求用）。只允许 root 内。
  for (const p of Array.isArray(opts.ref_files) ? opts.ref_files : []) {
    const raw = String(p || '').trim()
    if (!raw) continue
    const abs = isAbsolute(raw) ? resolve(raw) : resolve(root, raw)
    if (!inside(root, abs)) throw new Error(`ref_files 越界：${raw}`)
    if (!existsSync(abs)) throw new Error(`ref_files 不存在：${raw}`)
    const up = await comfyUploadImage(await readFile(abs), basename(abs))
    if (up && up.name) refs.push(up.name)
  }
  const firstFrameRef = opts.first_frame_node ? await resolveRefImage(root, project, lib, opts.first_frame_node) : undefined
  if (opts.first_frame_node && !firstFrameRef?.name) {
    throw new Error(`ref-unresolved: 首帧 ${describeRefError(firstFrameRef?.error || { ref: opts.first_frame_node })}`)
  }
  if (firstFrameRef?.name) noteRefOrigin(firstFrameRef)
  const lastFrameRef = opts.last_frame_node ? await resolveRefImage(root, project, lib, opts.last_frame_node) : undefined
  if (opts.last_frame_node && !lastFrameRef?.name) {
    throw new Error(`ref-unresolved: 末帧 ${describeRefError(lastFrameRef?.error || { ref: opts.last_frame_node })}`)
  }
  if (lastFrameRef?.name) noteRefOrigin(lastFrameRef)
  const firstFrame = firstFrameRef?.name
  const lastFrame = lastFrameRef?.name
  const sourceVideo = opts.video_node ? await resolveSourceVideo(root, project, opts.video_node) : undefined

  // 链式续接（manifest.chain）。协议由清单声明，runner 只管两件事：
  //   ① 序号：上一镜的链序号从**画布上一镜节点**取（params.clipIndex），本镜 Load=它、Save=它+1；
  //      不传 continuity_from = **起链**（Load 0：没有上文，上下文节点原样放行、不裁帧）。
  //   ② 长度：请求的是「交付帧数」，续接要多采 sampleExtra 帧做继承再裁掉，并按模型合法长度网格向上取整。
  // 序号在 ComfyUI 输出目录里是跨会话共享的文件槽位，所以起链起点按会话随机取、会话内单调递增。
  const chain = manifest.chain || null
  const wantLength = intArg(opts, 'length', 124)
  // 容量门（decision D1 4'）：帧数必须在实现的训练区间内且落在网格上。
  // 放在这里 = **任何副作用之前**（不上传、不建节点、不烧采样）。
  // 只对视频能力生效；续接镜的交付帧数同样按交付值校验（继承帧由实现自己多采再裁）。
  if (String(manifest.capability || '').startsWith('video.') && manifest.output?.mediaType !== 'audio') {
    const capTiming = timingFromManifest(manifest)
    const capOk = checkLengthCapacity(wantLength, capTiming)
    if (!capOk.ok) {
      const sid0 = sessionId
      throw Object.assign(
        new Error(`capacity-denied（${capOk.code}）：${capOk.message}。${capOk.hint || ''}`
          + ` [实现 ${manifest.id} / 画布 ${sid0 ? 'session:' + sid0 : '—'}]`),
        { code: 'CAPACITY_DENIED', detail: capOk },
      )
    }
  }
  const lengthGrid = chain?.lengthGrid || manifest.lengthGrid || null
  let sampledLength = wantLength
  let deliveredLength = wantLength
  let chainLoadIdx = null
  let chainSaveIdx = null
  if (!chain && lengthGrid) {
    // 非链式：模型自己也会按网格取整，这里先取整并如实记账（否则 length 与产物差最多一个步长）
    sampledLength = snapLengthToGrid(wantLength, lengthGrid)
    deliveredLength = sampledLength
  }
  if (chain) {
    const grid = chain.lengthGrid
    if (wantContinuity) {
      const fromId = String(opts.continuity_from).trim()
      const prev = project.nodes.find((n) => n.id === fromId)
      if (!prev) {
        throw new Error(`continuity_from 指向的画布节点不存在: ${fromId}`
          + '（续接只接受画布视频节点 id：它消费上一镜的服务端 latent 与 clipIndex，文件/路径不能续接）')
      }
      if (prev.kind !== 'video') throw new Error(`continuity_from 必须是画布视频节点（当前是 ${prev.kind}）：${fromId}`)
      const prevIdx = Number(prev.params?.clipIndex)
      if (!Number.isInteger(prevIdx) || prevIdx < 1) {
        throw new Error(
          `上一镜没有链式序号（params.clipIndex）：它必须也是链式实现渲染的。` +
          `上一镜「${prev.title || fromId}」用的是 ${prev.params?.workflow || '未知'}——` +
          '同场景第一镜请直接用链式实现渲染（不传 continuity_from 就是起链），后续镜再传它的节点 id')
      }
      // 续接的一致性判据是**首遍尺寸**，不是交付尺寸（判据本身是纯函数，见 chainGraphMismatch）：
      // 链上流动的是首遍 latent（ctx 图的 node 22 存 node 10），放大发生在它之后
      // ⇒ 学习式/两阶段放大的实现同样可以续接，只要两镜的首遍尺寸一致。
      const mismatch = chainGraphMismatch(prev.params, effSize)
      if (mismatch) throw new Error(mismatch)
      chainLoadIdx = prevIdx
      chainSaveIdx = prevIdx + 1
      sampledLength = snapLengthToGrid(wantLength + chain.sampleExtra, grid)
      // 网格向上取整会让**交付**略长于请求（146 → 采样 158 → 交付 136）：以实际交付为准记录，
      // 否则下游按 length 排时长/拼接会跟成片差出去。
      deliveredLength = Math.max(1, sampledLength - chain.sampleExtra)
    } else {
      chainLoadIdx = 0                       // 起链：没有上文
      chainSaveIdx = allocateChainIndex(project)
      sampledLength = snapLengthToGrid(wantLength, grid)
      deliveredLength = sampledLength        // 起链没有继承帧要裁，采样即交付
    }
    project.settings.chainNext = Math.max(Number(project.settings.chainNext) || 1, chainSaveIdx + 1)
  }

  const prefix = CANVAS_DIR + '/' + sessionId + '/' + nodeId
  const isImage = manifest.output?.mediaType === 'image'
  const count = isImage ? Math.min(Math.max(intArg(opts, 'count', 1), 1), 4) : 1
  const baseSeed = intArg(opts, 'seed', Math.floor(Math.random() * 2 ** 31))

  const files = []
  let lastEntry = null
  for (let i = 0; i < count; i++) {
    const { graph } = buildRenderGraph(manifest, {
      ...opts,
      prompt: effectivePrompt,
      seed: baseSeed + i,
      prefix,
      refs,
      first_frame: firstFrame,
      last_frame: lastFrame,
      source_video: sourceVideo,
      ...(audioRefsResolved.length ? { ref_audios: audioRefsResolved.map((a) => a.name) } : {}),
      ...(refVideosResolved.length ? { ref_videos: refVideosResolved.map((v) => v.name) } : {}),
      ...(isAudioOutput ? {} : { width: effSize.w, height: effSize.h }),
      // 尺寸轴（契约 v2）：buildRenderGraph 按同一套 extra 复算；这里显式宽高已是推导结果，
      // 优先级上会直接命中，extra 只保证两条路径读同一份项目设置（imageCanvas）。
      ...(isAudioOutput ? {} : { imageCanvas: profile.image.canvas }),
      // B 方案交接（可选）：清单声明了 latent 存盘节点时，runner 给每次渲染一个**独立前缀**并写明
      // **交付帧数**（链式续接镜是 deliveredLength，不是多采了 22 帧的采样长度）。没声明这两个注入点的
      // 清单照旧忽略它们。
      ...(isAudioOutput ? {} : { latent_prefix: prefix + '_latent', latent_frame_count: deliveredLength }),
      ...(chain ? { length: sampledLength, context_clip_index: chainLoadIdx, save_clip_index: chainSaveIdx } : {}),
    }, aspectRatio)
    // B 交接的 save 节点是**可选依赖**：节点包没装时把它从图里摘掉（balanced 照常出片），
    // 而不是让整个 balanced 档因为一个旁路节点变成「缺节点」。
    if (Object.values(graph).some((n) => n.class_type === 'OpenH3SaveRefinedLatent')) {
      const available = await probeNodeClass('OpenH3SaveRefinedLatent')
      if (available === false) {
        for (const [gid, n] of Object.entries(graph)) {
          if (n.class_type === 'OpenH3SaveRefinedLatent') delete graph[gid]
        }
        resolved.warnings = [...(resolved.warnings || []), '未安装 Open-H3 节点包：本次未保存 draft latent（不影响出片；video_regenerate 的 handoff=auto 会退回视频入口）']
      }
    }
    const promptId = await comfySubmit(graph)
    const entry = await comfyWait(promptId, opts.signal)
    lastEntry = entry
    const outputs = comfyOutputs(entry)
    if (!outputs.length) throw new Error('generation-error: ComfyUI 无输出')
    for (const f of outputs) {
      const buf = await comfyDownload(f)
      files.push(await persistMedia(root, sessionId, buf, f.filename))
    }
  }
  // B 方案：从 history 的 ui.text 里抓回存盘节点写出的 latent 文件名（「saved output/open_h3_latents/…」）。
  // 找不到就如实记为 null（节点包没装就不会有这一行——但那种情况渲染本身会先失败）。
  const latentFile = (() => {
    const raw = JSON.stringify(lastEntry || {})
    const m = raw.match(/open_h3_latents\/([A-Za-z0-9._-]+\.safetensors)/)
    return m ? m[1] : null
  })()

  const mediaType = manifest.output?.mediaType || (manifest.capability.startsWith('video') ? 'video' : 'image')
  // 显式 asset_kind 记账；缺省时**继承该节点上一次的声明**——重出同一张方向卡时漏传参数，
  // 不会退回标题正则把非契约产物翻转成「待批准资产卡」（批准身份跟着节点走，不跟着本次参数消失）。
  const normalizeAssetKind = (v) => {
    const k = String(v || '').trim().toLowerCase()
    return ['character', 'scene', 'prop', 'none'].includes(k) ? k : ''
  }
  const prevImageNode = mediaType === 'image' && opts.nodeId
    ? project.nodes.find((n) => n.id === opts.nodeId) : null
  const declaredAssetKind = normalizeAssetKind(opts.asset_kind) || normalizeAssetKind(prevImageNode?.params?.assetKind)
  // 交付尺寸如实记账：图片产物落盘后读真实像素（视频沿用 probeMp4 的记录口径）
  let deliverySize = lockSize
  if (!isAudioOutput && mediaType === 'image' && files[0]) {
    const actual = probeImageSize(join(root, ...String(files[0]).split('/')))
    if (actual) {
      if (actual.w !== lockSize.w || actual.h !== lockSize.h) {
        resolved.warnings = [...(resolved.warnings || []), `交付尺寸以产物为准：${actual.w}×${actual.h}（推导/图内尺寸 ${effSize.w}×${effSize.h}）`]
      }
      deliverySize = actual
    }
  }
  // ---- 生成配方（recipe）：抽卡重放 / 参考区展示的唯一真相 ----
  // 记**调用方原始输入**（ref_variant 换卡之前的 refs），重放时再走一遍同一套选版逻辑，
  // 否则「换卡后的 refs + 再换一次」会把已经换好的卡再换回去。
  const recipeRefNodes = Array.isArray(opts.ref_nodes) ? opts.ref_nodes.map(String).filter(Boolean) : []
  const explicitDim = (v) => (v === undefined || v === null || v === '' ? null : Number(v))
  const recipe = {
    dialectVersion: REF_DIALECT,
    capability: manifest.capability,
    type: shapeCheck.shape || null,
    ref_nodes: recipeRefNodes,
    first_frame_node: opts.first_frame_node || null,
    last_frame_node: opts.last_frame_node || null,
    audio_ref_nodes: audioRefIds,
    ref_video_nodes: refVideoIds,
    continuity_from: wantContinuity ? String(opts.continuity_from).trim() : null,
    width: explicitDim(opts.width),
    height: explicitDim(opts.height),
    length: isAudioOutput ? null : wantLength,
    // 档位 / 契约 / 角色卡版本都不进 recipe：它们是项目属性，重放时按当时的项目配置重新解析。
    shot_id: normalizeShotId(opts.shot_id) || null,
    asset_kind: typeof opts.asset_kind === 'string' ? opts.asset_kind : null,
    character: opts.character ? String(opts.character).trim() : null,
    card_variant: opts.card_variant === 'single' || opts.card_variant === 'three' ? opts.card_variant : null,
    ...(isAudioOutput ? {
      duration: opts.duration === undefined || opts.duration === null || opts.duration === '' ? null : Number(opts.duration),
      lyrics: typeof opts.lyrics === 'string' && opts.lyrics ? opts.lyrics : '',
    } : {}),
  }
  // ---- 抽卡版本（D9）：每次渲出一个新 take，旧产物进 versions[]，currentVersion 指当前 ----
  const prevNode = project.nodes.find((n) => n.id === nodeId) || null
  const versions = (Array.isArray(prevNode?.params?.versions) ? prevNode.params.versions : [])
    .filter((v) => v && typeof v === 'object' && v.media)
    .map((v) => ({ ...v }))
  if (prevNode?.media && files[0] && prevNode.media !== files[0] && !versions.some((v) => v.media === prevNode.media)) {
    const nextV = versions.reduce((m, x) => Math.max(m, Number(x?.v) || 0), 0) + 1
    versions.push({
      v: nextV, media: prevNode.media, at: Number(prevNode.updatedAt) || Date.now(),
      seed: prevNode.params?.seed ?? null, tier: prevNode.params?.tier || '',
      ...(prevNode.params?.recipe ? { recipe: prevNode.params.recipe } : {}),
    })
  }
  let currentVersion = Number(prevNode?.params?.currentVersion) || 0
  if (files[0]) {
    currentVersion = versions.reduce((m, x) => Math.max(m, Number(x?.v) || 0), 0) + 1
    versions.push({
      v: currentVersion, media: files[0], at: Date.now(), seed: baseSeed, tier: resolved.tier || '',
      promptSha: createHash('sha256').update(String(effectivePrompt)).digest('hex').slice(0, 16),
      ...(isAudioOutput ? {} : { width: deliverySize.w, height: deliverySize.h }),
      recipe,
    })
  }
  const versionsKept = versions.slice(-24)
  const node = {
    id: nodeId,
    kind: mediaType,
    title: opts.title || manifest.displayName || (mediaType === 'video' ? '视频' : mediaType === 'audio' ? '音乐' : '图片'),
    media: files[0] || '',
    group: opts.group || DEFAULT_GROUP,
    params: {
      ...(prevNode ? preservedParamsFor(prevNode) : {}),
      workflow: manifest.id,
      capability: manifest.capability,
      // 配置版本：产物按哪一版 STEP 0 配置生成（漂移检查 / 追溯用）
      configRev: Number(settings.rev) || 0,
      // 形状（r2v / i2v）记在节点上：画布据此辨识「转场镜 / 锚点式重渲」这类 i2v 镜，
      // 也便于节点自检（`params.type` 与 `params.first_frame_node` 互相印证）
      ...(shapeCheck.shape ? { type: shapeCheck.shape } : {}),
      model: manifest.id,
      mode,
      tier: resolved.tier,
      accel: manifest.accel || '',
      ...(isAudioOutput ? {} : { resolution: resolved.resolution }),
      ...(isAudioOutput ? {
        duration: opts.duration !== undefined && opts.duration !== null && opts.duration !== ''
          ? Number(opts.duration)
          : (manifest.params?.duration?.default ?? null),
        ...(manifest.output?.sampleRate ? { sampleRate: manifest.output.sampleRate } : {}),
        ...(manifest.license ? { license: manifest.license } : {}),
        ...(typeof opts.lyrics === 'string' && opts.lyrics ? { lyrics: opts.lyrics } : {}),
      } : {}),
      seed: baseSeed,
      // 画布上记**交付**分辨率（成片尺寸），不是图内首遍尺寸——拼接/续接的一致性判断都读这里。
      // 图片以**产物真实像素**为准（probeImageSize）；读不出才退回推导值。
      ...(isAudioOutput ? {} : {
        width: deliverySize.w,
        height: deliverySize.h,
        // 与图内首遍/推导尺寸不同时，把底片尺寸也记下来（i2i 跟随参考图、两阶段放大都属此类）
        ...(deliverySize.w !== effSize.w || deliverySize.h !== effSize.h
          ? { graphWidth: effSize.w, graphHeight: effSize.h, ...(Number(manifest.resolutionLock?.scale) > 1 ? { upscaleScale: Number(manifest.resolutionLock.scale) } : {}) }
          : {}),
      }),
      ...(resolved.warnings && resolved.warnings.length ? { warnings: resolved.warnings } : {}),
      ...(isAudioOutput ? {} : { length: deliveredLength }),
      ...(chain ? {
        requestedLength: wantLength,
        sampledLength,
        clipIndex: chainSaveIdx,
        contextClipIndex: chainLoadIdx,
        continuityFrom: wantContinuity ? String(opts.continuity_from).trim() : null,
        chain: { source: chain.source, sampleExtra: chain.sampleExtra },
      } : {}),
      // 逐镜自检门：视频产物默认「待自检」。渲完必须抽帧核对 + canvas_record_check
      // 通过（重渲同一 nodeId 不受限），否则 pre-execute 门会拒绝下一镜（见 makeShotGateListener）。
      // 镜号：**由 skill 显式传入**（命名是 skill 的事）。存进 params.shotId，
      // 门一律读这个字段，不再从标题里猜格式。没传就不写（兼容旧流程）。
      ...(mediaType === 'video' && normalizeShotId(opts.shot_id) ? { shotId: normalizeShotId(opts.shot_id) } : {}),
      ...(mediaType === 'video' && (shotGateLevel(project.settings) !== 'off' || prevNode?.params?.selfCheck)
        ? { shot: shotGateLevel(project.settings) !== 'off' ? true : Boolean(prevNode?.params?.shot), selfCheck: { status: 'pending', at: Date.now(), frames: [], checks: {}, notes: '' } }
        : {}),
      steps,
      ...(isAudioOutput ? {} : { guidance, fps: (manifest.params?.fps?.default) || 24 }),
      ref_nodes: refNodes,
      ...(refFiles.length ? { ref_files: refFiles } : {}),
      ...(refOwners.length ? { ref_owners: refOwners } : {}),
      ref_dialect: REF_DIALECT,
      ...(refVideoIds.length ? { ref_video_nodes: refVideoIds } : {}),

      first_frame_node: opts.first_frame_node || null,
      last_frame_node: opts.last_frame_node || null,
      ...(audioRefIds.length ? {
        audio_ref_nodes: audioRefIds,
        audioRefMeta: audioRefsResolved.map((a) => ({ source: a.source, file: a.file, kind: a.kind, durationSec: a.durationSec })),
        audio_ref_declared: /<Audio\s*\d/i.test(effectivePrompt),
      } : {}),
      prompt: effectivePrompt,
      recipe,
      ...(versionsKept.length ? { versions: versionsKept, currentVersion } : {}),
      // B 方案交接：这次渲染顺手存下的 draft latent（清单里声明了 OpenH3SaveRefinedLatent 才有）。
      // 只记**文件名**（在 ComfyUI output/open_h3_latents/ 下）+ 交付帧数/首遍尺寸；
      // `video_regenerate(handoff='auto')` 靠这几个字段判定能不能走 latent 交接。
      ...(latentFile ? {
        latentFile,
        latentFrames: deliveredLength,
        latentWidth: effSize.w,
        latentHeight: effSize.h,
      } : {}),
      // 显式资产类别（`asset_kind`）：character / scene / prop = 契约产物（进批准账本）；
      // none = **非契约产物**（美术方向卡、色彩脚本等）——既不被识别成资产卡、不进批准账本，
      // 也不受「逐张锁定才出下一张」的批准门约束。缺省 = 继承节点上次声明，再缺省按标题/分组正则自动识别。
      ...(declaredAssetKind ? { assetKind: declaredAssetKind } : {}),
      // 角色卡双版本元数据（单视图 / 三视图互配；两版节点都记同一个 character）
      ...(opts.character ? { character: String(opts.character).trim() } : {}),
      ...(opts.card_variant === 'single' || opts.card_variant === 'three' ? { cardVariant: opts.card_variant } : {}),
      ...(opts.paired_node_id ? { pairedNodeId: String(opts.paired_node_id) } : {}),
      assets: resolveAssets(manifest, getAssetOverrides(manifest.id)),
    },
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  const existing = project.nodes.findIndex((n) => n.id === nodeId)
  if (existing >= 0) assertNodeIdReplaceable(project, nodeId, mediaType)
  if (existing >= 0) { node.order = project.nodes[existing].order; node.createdAt = project.nodes[existing].createdAt; project.nodes[existing] = node }
  else project.nodes.push(node)

  // ---- 创作批准失效：新产物 / 重渲替换了内容，旧批准不再代表这一版 ----
  if (!project.approvals) project.approvals = {}
  if (mediaType === 'image') {
    const kind = assetKindOf(node)
    if (kind) node.params = { ...(node.params || {}), assetKind: kind }
    if (isAssetCard(node) && project.approvals.assets) {
      const ap = project.approvals.assets
      ap.nodeIds = (Array.isArray(ap.nodeIds) ? ap.nodeIds : []).filter((id) => id !== node.id)
      if (ap.nodeAsks && typeof ap.nodeAsks === 'object') delete ap.nodeAsks[node.id]
      if (!ap.nodeIds.length) delete project.approvals.assets
    }
  }
  if (mediaType === 'video' && (node.params?.shot === true || shotIdFromText(node.title))) {
    invalidateClipApproval(project, node.id)
  }

  // ---- 提示词节点（D7）：**只有显式要求时才写**（prompt_node 给了，或 persist_prompt=true） ----
  // 默认不建：提示词就存在视频节点自己的 params.prompt 里，画布上不再多一张文本卡。
  // 保留这条通道是给「skill 自定义提示词库 / 人工指定一份共享提示词」用的。
  const keepPromptBank = Boolean(promptBankId) || opts.persist_prompt === true
  if (mediaType === 'video' && keepPromptBank) {
    let bank = promptBankNode
    const bankTitle = promptBankTitleFor(opts.title || node.title)
    const bankGroup = opts.prompt_group || opts.group || DEFAULT_GROUP
    // 同镜重渲（新 nodeId）但标题/分组一致 → 复用同一份提示词库，避免画布上堆同名库
    if (!bank && opts.nodeId) bank = findPromptBankForNode(project, nodeId)
    if (!bank) bank = (project.nodes || []).find((n) => n.params?.promptBank && n.title === bankTitle && n.group === bankGroup) || null
    if (bank) {
      if (inlinePrompt) {
        bank = upsertPromptBankNode(project, { nodeId: bank.id, tier: promptTier, prompt: effectivePrompt, promptFor: nodeId })
      } else {
        bank.params = {
          ...(bank.params || {}),
          promptBank: true,
          promptBankVersion: PROMPT_BANK_VERSION,
          promptFor: bank.params?.promptFor || nodeId,
          lastTier: promptPick?.tierUsed || promptTier,
          updatedAt: Date.now(),
        }
      }
    } else if (inlinePrompt) {
      bank = upsertPromptBankNode(project, {
        title: bankTitle,
        group: bankGroup,
        tier: promptTier,
        prompt: effectivePrompt,
        promptFor: nodeId,
      })
    }
    if (bank) {
      node.params = {
        ...node.params,
        prompt_node: bank.id,
        prompt_tier: promptTier,
        prompt_used_tier: promptPick?.tierUsed || promptTier,
        prompt_source: promptSource,
        prompt_tiers: bank.params?.tiers || [],
        ...(promptPick?.fallback ? { prompt_fallback_from: promptPick.tierUsed } : {}),
      }
    }
  }

  // ---- 角色卡双版本配对：两节点互记 pairedNodeId（不传就只记自己的 cardVariant） ----
  if (opts.paired_node_id) {
    const pairId = String(opts.paired_node_id)
    if (pairId && pairId !== nodeId) {
      const pair = project.nodes.find((n) => n.id === pairId)
      if (pair) {
        pair.params = {
          ...(pair.params || {}),
          pairedNodeId: nodeId,
          ...(opts.character ? { character: String(opts.character).trim() } : {}),
        }
      }
    }
  }

  const committed = await commitRenderProject(root, sessionId, project, projectSnapshotText, [
    node.id,
    node.params?.prompt_node,
    opts.paired_node_id,
  ].filter(Boolean))
  if (committed.merged) {
    resolved.warnings = [...(resolved.warnings || []), '渲染期间画布被其它操作修改：已按节点合并提交（只覆盖本节点 / 提示词节点 / 配对节点），其它改动保留']
  }

  return {
    ok: true,
    node,
    files,
    tier: resolved.tier,
    implementation: manifest.id,
    resolution: resolved.resolution,
    warnings: resolved.warnings,
    promptNodeId: node.params?.prompt_node || '',
    promptTier: node.params?.prompt_used_tier || '',
    promptFallback: node.params?.prompt_fallback_from || '',
    audioRefs: audioRefsResolved.map((a) => ({ source: a.source, file: a.file, durationSec: a.durationSec })),
    ...mediaDelivery(root, node.media),
  }
}

/**
 * 按顺序拼接画布上的多个视频节点，产物写回画布。
 * 后端：本机有 ffmpeg 走 ffmpeg（stream copy），否则退化到 ComfyUI 纯节点链路。
 */
/**
 * 从画布视频节点抽音轨 → 画布 audio 节点（声线参考素材）。
 * 后端与 video_concat 同构：有 ffmpeg 走 ffmpeg（零模型开销）；没有就走 ComfyUI 的
 * LoadVideo → GetVideoComponents → SaveAudio 纯节点链路（本机实测无需本地二进制）。
 */
async function runExtractAudio(ctx, opts) {
  const { root, sessionId } = resolveSessionRoot(ctx, opts.sessionId, opts.workspaceId, opts.exec)
  const project = await loadProject(root, sessionId)
  // 长任务并发保护：记快照，提交时合并并发编辑（见 commitRenderProject）。
  const projectSnapshotText = stableStringify(project)
  const src = project.nodes.find((n) => n.id === opts.video_node)
  if (!src) throw new Error('extract-audio-invalid: 画布无此节点 ' + opts.video_node)
  if (src.kind !== 'video') throw new Error(`extract-audio-invalid: 节点 ${opts.video_node} 不是视频节点（kind=${src.kind}）`)
  if (!src.media) throw new Error('extract-audio-invalid: 节点无媒体文件')
  const abs = join(root, ...String(src.media).split('/'))
  if (!existsSync(abs)) throw new Error('extract-audio-invalid: 媒体文件不存在 ' + src.media)

  const nodeId = opts.nodeId || randomUUID()
  const dir = projectDir(root, sessionId)
  await mkdir(dir, { recursive: true })
  let media = ''
  let backend = ''
  if (await detectFfmpeg()) {
    const outName = nodeId + '.wav'
    const ok = await new Promise((resolvePromise) => {
      execFile('ffmpeg', ['-y', '-i', abs, '-vn', '-ac', '2', '-ar', '32000', join(dir, outName)],
        { timeout: 120000 }, (error) => resolvePromise(!error))
    })
    if (ok) { backend = 'ffmpeg'; media = CANVAS_DIR + '/' + sessionId + '/' + outName }
  }
  if (!media) {
    const up = await comfyUploadMedia(await readFile(abs), basename(abs))
    const name = up.subfolder ? up.subfolder + '/' + up.name : up.name
    const graph = {
      load: { class_type: 'LoadVideo', inputs: { file: name } },
      comp: { class_type: 'GetVideoComponents', inputs: { video: ['load', 0] } },
      save: { class_type: 'SaveAudio', inputs: { audio: ['comp', 1], filename_prefix: 'extract-audio/' + nodeId } },
    }
    const promptId = await comfySubmit(graph)
    const entry = await comfyWait(promptId, opts.signal)
    const outputs = comfyOutputs(entry)
    if (!outputs.length) throw new Error('extract-audio-error: ComfyUI 没有返回音频（该视频可能没有音轨）')
    const buf = await comfyDownload(outputs[0])
    const ext = extname(outputs[0].filename) || '.flac'
    media = await persistMedia(root, sessionId, buf, nodeId + ext)
    backend = 'comfyui'
  }

  const node = {
    id: nodeId,
    kind: 'audio',
    title: opts.title || ((src.title || '片段') + ' 音轨'),
    media,
    group: opts.group || DEFAULT_GROUP,
    params: { source: src.id, sourceTitle: src.title || '', backend },
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  const existing = project.nodes.findIndex((n) => n.id === nodeId)
  if (existing >= 0) {
    node.order = project.nodes[existing].order
    node.createdAt = project.nodes[existing].createdAt
    project.nodes[existing] = node
  } else {
    project.nodes.push(node)
  }
  await commitRenderProject(root, sessionId, project, projectSnapshotText, [nodeId])
  return { ok: true, node, backend, ...mediaDelivery(root, node.media) }
}

async function runConcat(ctx, opts) {
  const { root, sessionId } = resolveSessionRoot(ctx, opts.sessionId, opts.workspaceId, opts.exec)
  const project = await loadProject(root, sessionId)
  // 长任务并发保护：记快照，提交时合并并发编辑（见 commitRenderProject）。
  const projectSnapshotText = stableStringify(project)

  const ids = Array.isArray(opts.nodes) ? opts.nodes : []
  if (ids.length < 2) throw new Error('concat-invalid: nodes 至少要 2 个视频节点 id')

  // 期 2（D6）：失效片段不进成片。**放在素材解析之前**——它比"文件在不在"更根本：
  // 一个已失效的片段即使文件还在，也不该进交付物。成片是交付物，混进一段已知过期的
  // 画面没人看得出来。失效只标记不删除：片段还留在画布上，重渲后状态自动回 ready。
  if (opts.allowStale !== true) {
    const graph = analyzeProject(project, { shaOf: (ref) => inputSha(ref, { project, root }), strictBuild: project.settings?.features?.canvasV2 === true })
    const stale = ids
      .map((id) => ({ id, node: project.nodes.find((n) => n.id === id) }))
      .filter(({ id, node }) => node && ['stale', 'blocked'].includes(graph.nodes.get(id)?.status))
    if (stale.length) {
      const detail = stale.slice(0, 5).map(({ id, node }) => {
        const info = graph.nodes.get(id)
        return `「${node.title || id}」${info?.reasons?.[0]?.detail || ''}`
      }).join('；')
      throw new Error(
        `concat-stale: 这些片段已失效，不能拼进成片：${stale.map(({ node, id }) => node.title || id).join('、')}。`
        + `原因：${detail}。修法：重渲这些镜（重渲后自动恢复），或确认接受混版后传 allowStale=true。`
        + `用 canvas_graph 可查完整失效清单。`)
    }
  }

  // 解析素材：必须是画布上已就绪的 video 节点，且媒体文件存在
  const sources = []
  for (const id of ids) {
    const n = project.nodes.find((x) => x.id === id)
    if (!n) throw new Error('concat-invalid: 画布无此节点 ' + id)
    if (n.kind !== 'video') throw new Error(`concat-invalid: 节点 ${id} 不是视频节点（kind=${n.kind}）`)
    if (!n.media) throw new Error('concat-invalid: 节点无媒体文件 ' + id)
    const abs = join(root, ...String(n.media).split('/'))
    if (!existsSync(abs)) throw new Error('concat-invalid: 媒体文件不存在 ' + n.media)
    const probe = probeMp4(abs)
    sources.push({
      id, abs, node: n, probe,
      fps: Number(n.params?.fps) || (probe.frames && probe.duration ? probe.frames / probe.duration : null),
    })
  }

  const warnings = []
  // v1.23 硬配置门：档位混拼（R15）与交付路线未落实（R16）。
  // 这两条都是「项目配置说了一套、实际片段是另一套」的检测——没有它们，配置只是提示。
  {
    const tiers = [...new Set(sources.map((x) => String(x.node.params?.tier || '')).filter(Boolean))]
    if (tiers.length > 1 && opts.allowMixed !== true) {
      throw new Error(
        `concat-mixed-tier: 输入片段的生成档位不一致（${sources.map((x) => `${x.node.title || x.id}=${x.node.params?.tier || '?'}`).join(' / ')}）。`
        + `项目档位是 ${normalizeSettings(project.settings).video.tier}——混档成片的风格/清晰度会跳。`
        + `修法：统一重渲这几个镜，或确认接受混版后传 allowMixed=true。`)
    }
    if (tiers.length > 1 && opts.allowMixed === true) {
      warnings.push(`已按 allowMixed=true 拼接混档片段：${tiers.join(' / ')}`)
    }
    const delivery = normalizeSettings(project.settings).video.delivery
    if (delivery !== 'native') {
      const route = refineRouteFromDelivery(project.settings)
      const bad = []
      for (const x of sources) {
        const p = x.node.params || {}
        if (delivery === 'fps48') {
          if (!(Number(p.fps) >= 48)) bad.push(`${x.node.title || x.id} 仍是 ${Number(p.fps) || 24}fps`)
          continue
        }
        if (!p.refineStrategy && !p.upscaleFrom) { bad.push(`${x.node.title || x.id} 未精修`); continue }
        if (route) {
          const req = parseTargetRequest(route.target)
          const box = req ? boxFor(req, orientationOf({ w: x.probe.w, h: x.probe.h })) : null
          if (box && (x.probe.w < box.w * 0.98 || x.probe.h < box.h * 0.98)) {
            bad.push(`${x.node.title || x.id} 交付 ${x.probe.w}×${x.probe.h} 未达 ${route.target}`)
          }
        }
      }
      if (bad.length && opts.allowUnrefined !== true) {
        throw new Error(
          `concat-delivery-unmet: 项目交付路线是 ${delivery}，但这些片段没有落实：${bad.join('；')}。`
          + `修法：逐镜 video_refine（或 video_interpolate）后再拼；或把项目交付路线改回 native（canvas_set_state(delivery='native')）并传 allowUnrefined=true 明确接受。`)
      }
    }
  }

  // 帧率一致性守卫（fail-closed）：混 fps 拼接不会报错，但非首段会按错误速度播放。
  // 这是补帧（video.interpolate）引入后最容易踩的坑：48fps 镜混进 24fps 成片 = 半速。
  const fpsGuard = concatFpsGuard(sources)

  // 尺寸一致性：**只告警不拦**（D5 拍板）——混尺寸是真实错误，但拦截会误伤「少量特写用更高分辨率」的合法用法。
  const sizes = [...new Set(sources.map((s) => `${s.probe.w}×${s.probe.h}`))]
  if (sizes.length > 1) {
    warnings.push(`输入片段交付尺寸不一致：${sizes.join(' / ')}（拼接后按首段记账；如需统一请传 conform）`)
  }
  const conformReq = opts.conform !== undefined && opts.conform !== '' ? parseTargetRequest(opts.conform) : null
  if (conformReq && (conformReq.kind === 'factor' || conformReq.kind === 'edge')) {
    throw new Error('concat-invalid: conform 需要命名目标或精确框（如 "1080p" / "1920x1080"），不能是倍率或单边')
  }
  let conformBox = null
  if (conformReq) {
    const first = sources[0]?.probe
    if (!first?.w || !first?.h) throw new Error('concat-invalid: 读不出首段尺寸，无法计算 conform 目标')
    conformBox = boxFor(conformReq, orientationOf({ w: first.w, h: first.h }))
  }

  const nodeId = opts.nodeId || randomUUID()
  let media
  let backend
  let reencoded = false

  const ffmpegBin = await detectFfmpeg({ roots: [root, packageRoot], extraPaths: [getCfg().ffmpegPath].filter(Boolean) })
  if (ffmpegBin) {
    backend = 'ffmpeg'
    const dir = projectDir(root, sessionId)
    await mkdir(dir, { recursive: true })
    const outName = nodeId + '.mp4'
    // 必须复用上面探测到的 bin：ffmpegConcat 内部的无参探测只看 PATH，会与这里口径不一致
    if (conformBox) {
      const tmpName = nodeId + '.raw.mp4'
      const r = await ffmpegConcat(sources.map((s) => s.abs), join(dir, tmpName), ffmpegBin)
      reencoded = r.reencoded
      await ffmpegConform(ffmpegBin, join(dir, tmpName), join(dir, outName), conformBox)
      await rm(join(dir, tmpName), { force: true }).catch(() => {})
    } else {
      const r = await ffmpegConcat(sources.map((s) => s.abs), join(dir, outName), ffmpegBin)
      reencoded = r.reencoded
    }
    media = CANVAS_DIR + '/' + sessionId + '/' + outName
  } else {
    if (conformBox) {
      throw new Error('concat-conform-no-ffmpeg: conform 需要本机 ffmpeg（ComfyUI 纯节点链路没有「缩放+裁切」的成片后处理）；请装 ffmpeg 或去掉 conform')
    }
    backend = 'comfyui'
    // ComfyUI 的 LoadVideo 只认 input 目录，先把每段上传（/upload/image 同时接受 mp4）
    const names = []
    for (const s of sources) {
      const uploaded = await comfyUploadImage(await readFile(s.abs), basename(s.abs))
      names.push(uploaded.subfolder ? uploaded.subfolder + '/' + uploaded.name : uploaded.name)
    }
    const graph = buildConcatGraph(names, CANVAS_DIR + '/' + sessionId + '/' + nodeId)
    const promptId = await comfySubmit(graph)
    const entry = await comfyWait(promptId, opts.signal)
    const outputs = comfyOutputs(entry)
    if (!outputs.length) throw new Error('generation-error: ComfyUI 拼接无输出')
    media = await persistMedia(root, sessionId, await comfyDownload(outputs[0]), outputs[0].filename)
  }

  const node = {
    id: nodeId,
    kind: 'video',
    title: opts.title || '拼接成片',
    media,
    group: opts.group || DEFAULT_GROUP,
    params: {
      backend, reencoded, sources: sources.map((s) => s.id),
      // 时基如实记账（补帧后下游/终检要靠它判断一致性；此前 concat 节点只有 backend/sources）
      ...(fpsGuard.fps ? { fps: Number(fpsGuard.fps.toFixed(3)) } : {}),
      ...(conformBox ? { width: conformBox.w, height: conformBox.h, conformed: true }
        : (sources[0]?.probe ? { width: sources[0].probe.w, height: sources[0].probe.h } : {})),
      ...(sources.every((s) => s.probe) ? { length: sources.reduce((n, s) => n + (s.probe.frames || 0), 0) } : {}),
    },
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  const existing = project.nodes.findIndex((n) => n.id === nodeId)
  if (existing >= 0) { node.order = project.nodes[existing].order; node.createdAt = project.nodes[existing].createdAt; project.nodes[existing] = node }
  else project.nodes.push(node)
  await commitRenderProject(root, sessionId, project, projectSnapshotText, [nodeId])

  return { ok: true, node, backend, warnings, ...mediaDelivery(root, media) }
}

// ---------------------------------------------------------------------------
// 图片裁切（纯像素后处理）：capability=image.crop
// ---------------------------------------------------------------------------
/**
 * 裁切矩形（纯逻辑）：源图尺寸 + 面板均分 / 显式矩形 → { x, y, w, h }。
 *
 * 优先显式矩形（x / y / width / height 给任意一个就走显式路径，缺的分量按面板/整高补），
 * 否则按 panel / panels 均分：第 panel 格（0 起）= 图上第 (panel/panels) 竖条、高度取满。
 * 三视图定妆图（1×3）默认切第 0 格 = **正面**。
 *
 * 全部夹在源图边界内：越界裁切在 ComfyUI 侧要么给黑边要么直接报错，错误点离调用方很远，
 * 这里先收敛掉（宽高不足时缩小、坐标越界时贴边），调用方拿到的一定是合法矩形。
 */
export function computeCropRect({ srcW, srcH, panel = 0, panels = 3, x, y, width, height } = {}) {
  const W = Math.floor(Number(srcW))
  const H = Math.floor(Number(srcH))
  if (!Number.isFinite(W) || !Number.isFinite(H) || W < 1 || H < 1) {
    throw new Error(`crop-invalid: 源图尺寸非法（${srcW}×${srcH}）：读不出像素尺寸，请显式传 width/height`)
  }
  const int = (v) => (v === undefined || v === null || v === '' ? undefined : (Number.isFinite(Number(v)) ? Math.round(Number(v)) : undefined))
  const n = Math.max(1, int(panels) || 3)
  const hasExplicit = [x, y, width, height].some((v) => v !== undefined && v !== null && v !== '')
  let rect
  if (hasExplicit) {
    const w = int(width) ?? Math.floor(W / n)
    const h = int(height) ?? H
    rect = { x: int(x) ?? 0, y: int(y) ?? 0, w, h }
  } else {
    const idx = Math.min(Math.max(0, int(panel) ?? 0), n - 1)
    const w = Math.floor(W / n)
    rect = { x: idx * w, y: 0, w, h: H }
  }
  if (!Number.isFinite(rect.w) || !Number.isFinite(rect.h) || rect.w < 1 || rect.h < 1) {
    throw new Error(`crop-invalid: 裁切尺寸非法（${rect.w}×${rect.h}）`)
  }
  rect.w = Math.min(rect.w, W)
  rect.h = Math.min(rect.h, H)
  rect.x = Math.min(Math.max(0, rect.x), W - rect.w)
  rect.y = Math.min(Math.max(0, rect.y), H - rect.h)
  return rect
}

/**
 * 把画布上的一个图片节点（或图片资产）裁出一块，产物写成新的画布图片节点。
 *
 * 为什么要有它：角色卡"两版身份一致"最省事的做法是**先出三视图、再从里面裁正面**
 * ——裁切不重绘，正面格与三视图逐像素同源，一致性按构造成立（不需要同 seed / 文本锁 / 自检兜底）。
 * 走注册表（capability=image.crop → 唯一实现 image-crop），与超分/补帧同构：
 * 没有提示词、没有采样器、不推导分辨率，产物尺寸 = 裁切矩形。
 */
async function runCrop(ctx, opts) {
  const { root, sessionId } = resolveSessionRoot(ctx, opts.sessionId, opts.workspaceId, opts.exec)
  const project = await loadProject(root, sessionId)
  // 长任务并发保护：记快照，提交时合并并发编辑（见 commitRenderProject）。
  const projectSnapshotText = stableStringify(project)

  const srcRef = String(opts.image_node || opts.source_node || '').trim()
  if (!srcRef) throw new Error('crop-invalid: 必须给 image_node（画布图片节点 id 或图片资产 id）')

  // 来源解析：资产 id（character:…）或画布图片节点
  let srcAbs = ''
  let srcNode = null
  let srcTitle = srcRef
  if (isAssetRef(srcRef)) {
    const lib = loadLibrary(root)
    srcAbs = resolveAssetImagePath(root, lib, srcRef) || ''
    if (!srcAbs) throw new Error(`crop-invalid: 资产 ${srcRef} 不是图片（只有图片资产能裁切）`)
    if (!existsSync(srcAbs)) throw new Error(`crop-invalid: 资产文件不存在（${srcAbs}）`)
    srcTitle = srcRef
  } else {
    srcNode = project.nodes.find((n) => n.id === srcRef)
    if (!srcNode) throw new Error('crop-invalid: 画布无此节点 ' + srcRef)
    if (srcNode.kind !== 'image') throw new Error(`crop-invalid: 节点 ${srcRef} 不是图片节点（kind=${srcNode.kind}）`)
    if (!srcNode.media) throw new Error('crop-invalid: 节点无媒体文件 ' + srcRef)
    srcAbs = join(root, ...String(srcNode.media).split('/'))
    if (!existsSync(srcAbs)) throw new Error('crop-invalid: 媒体文件不存在 ' + srcNode.media)
    srcTitle = srcNode.title || srcRef
  }

  // 源尺寸：**读真实像素**优先（画布 params 只是记账，可能被手传/替换过的文件推翻）
  const probed = probeImageSize(srcAbs)
  const srcW = probed?.w || Number(srcNode?.params?.width) || 0
  const srcH = probed?.h || Number(srcNode?.params?.height) || 0
  const rect = computeCropRect({
    srcW, srcH,
    panel: opts.panel,
    panels: opts.panels,
    x: opts.x,
    y: opts.y,
    width: opts.width,
    height: opts.height,
  })

  const registry = getRegistry()
  const { manifest } = await resolveTieredManifest('image.crop', null, null, { registry })
  const nodeId = opts.nodeId || randomUUID()
  const uploaded = await comfyUploadImage(await readFile(srcAbs), basename(srcAbs))
  const name = uploaded.subfolder ? uploaded.subfolder + '/' + uploaded.name : uploaded.name
  const prefix = CANVAS_DIR + '/' + sessionId + '/' + nodeId

  const graph = buildGraphFromManifest(manifest, {
    assetOverrides: getAssetOverrides(manifest.id),
    source_image: name,
    crop_x: rect.x,
    crop_y: rect.y,
    crop_width: rect.w,
    crop_height: rect.h,
    prefix,
  })
  const promptId = await comfySubmit(graph)
  const entry = await comfyWait(promptId, opts.signal)
  const outs = comfyOutputs(entry)
  if (!outs.length) throw new Error('crop-error: ComfyUI 无输出')
  const media = await persistMedia(root, sessionId, await comfyDownload(outs[0]), outs[0].filename)

  const node = {
    id: nodeId,
    kind: 'image',
    title: opts.title || `${srcTitle} · 裁切 ${rect.w}×${rect.h}`,
    media,
    group: opts.group || DEFAULT_GROUP,
    params: {
      workflow: manifest.id,
      capability: 'image.crop',
      model: manifest.id,
      // 产物尺寸照常记：下游（例如后续再裁/再引用）不必重新读文件
      width: rect.w,
      height: rect.h,
      cropFrom: srcRef,
      cropFromMedia: srcNode?.media || srcAbs,
      sourceWidth: srcW,
      sourceHeight: srcH,
      crop: rect,
      panel: opts.panel === undefined || opts.panel === null ? null : Math.max(0, Math.round(Number(opts.panel)) || 0),
      panels: opts.panels === undefined || opts.panels === null ? null : Math.max(1, Math.round(Number(opts.panels)) || 3),
      // 角色卡双版本元数据（与 comfy_generate_image 的 single/three 同一套键）
      ...(opts.character ? { character: String(opts.character).trim() } : {}),
      ...(opts.card_variant === 'single' || opts.card_variant === 'three' ? { cardVariant: opts.card_variant } : {}),
      ...(opts.paired_node_id ? { pairedNodeId: String(opts.paired_node_id) } : {}),
      assets: resolveAssets(manifest, getAssetOverrides(manifest.id)),
    },
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  const existing = project.nodes.findIndex((n) => n.id === nodeId)
  if (existing >= 0) { node.order = project.nodes[existing].order; node.createdAt = project.nodes[existing].createdAt; project.nodes[existing] = node }
  else project.nodes.push(node)

  // 裁切产物也是资产卡：复用已批准节点重裁时，旧批准失效（像素内容变了）。
  if (!project.approvals) project.approvals = {}
  if (project.approvals.assets) {
    const ap = project.approvals.assets
    ap.nodeIds = (Array.isArray(ap.nodeIds) ? ap.nodeIds : []).filter((id) => id !== node.id)
    if (ap.nodeAsks && typeof ap.nodeAsks === 'object') delete ap.nodeAsks[node.id]
    if (!ap.nodeIds.length) delete project.approvals.assets
  }

  // 角色卡双版本配对：两节点互记 pairedNodeId（与 comfy_generate_image 完全同一条规则）
  if (opts.paired_node_id) {
    const pairId = String(opts.paired_node_id)
    if (pairId && pairId !== nodeId) {
      const pair = project.nodes.find((n) => n.id === pairId)
      if (pair) {
        pair.params = {
          ...(pair.params || {}),
          pairedNodeId: nodeId,
          ...(opts.character ? { character: String(opts.character).trim() } : {}),
        }
      }
    }
  }

  await commitRenderProject(root, sessionId, project, projectSnapshotText, [nodeId, pairId].filter(Boolean))
  return { ok: true, node, rect, srcW, srcH, ...mediaDelivery(root, media) }
}

// ---------------------------------------------------------------------------
// 视频超分（U3）：工具层的确定性后处理，走注册表（capability=video.upscale）
// ---------------------------------------------------------------------------
/**
 * 把画布上的一个视频节点放大，产物写回画布。
 *
 * 与 runRender 的分工：这里没有提示词、没有采样器、不推导分辨率——尺寸来自**源视频本身**
 * （清单声明尺寸来源：`upscale.sizing='factor'` 交付 = 源 × 倍率；`='short-side'` 交付由实现的
 * 目标短边推导），所以不经过 buildRenderGraph 的尺寸策略。
 *
 * 长片：`upscale.chunking`（缺省 caller）说清显存归谁管。逐帧独立 ⇒ 可按「像素-帧预算」自动分块
 * （ImageFromBatch 切帧 + TrimAudioDuration 切音轨），再把各块拼回一条（ComfyUI 纯节点链路；
 * 本机无 ffmpeg 时这是唯一后端）。声明 `internal` 的实现（自带跨帧时间先验，如 SeedVR2）
 * **不自动分块**——切开会打断它自己的时间窗。
 */
async function runUpscale(ctx, opts) {
  const { root, sessionId } = resolveSessionRoot(ctx, opts.sessionId, opts.workspaceId, opts.exec)
  const project = await loadProject(root, sessionId)
  // 长任务并发保护：记快照，提交时合并并发编辑（见 commitRenderProject）。
  const projectSnapshotText = stableStringify(project)

  const srcId = String(opts.video_node || '').trim()
  if (!srcId) throw new Error('upscale-invalid: 必须给 video_node（画布上的视频节点 id）')
  const srcNode = project.nodes.find((n) => n.id === srcId)
  if (!srcNode) throw new Error('upscale-invalid: 画布无此节点 ' + srcId)
  if (srcNode.kind !== 'video') throw new Error(`upscale-invalid: 节点 ${srcId} 不是视频节点（kind=${srcNode.kind}）`)
  if (!srcNode.media) throw new Error('upscale-invalid: 节点无媒体文件 ' + srcId)
  const abs = join(root, ...String(srcNode.media).split('/'))
  if (!existsSync(abs)) throw new Error('upscale-invalid: 媒体文件不存在 ' + srcNode.media)

  // 档位 = 项目配置（v1.23）：后处理也读 generationProfileOf，能力入参不采信。
  const inputTier = (typeof opts.tier === 'string' && opts.tier.trim()) || (typeof opts.mode === 'string' && opts.mode.trim()) || ''
  const tier = generationProfileOf(project).video.tier
  // 统一契约后：超分是 `video.refine` 里 redraw=false 的那一类。旧工具保持不变，
  // 只是「解析哪个能力」从 upscale 换成 refine（实现由配置面决定，调用面不出现 id）。
  const { manifest, warnings: resolveWarnings } = await resolveRefineManifest(tier, explicitImplementationOf(opts), 'preserve', getRegistry())
  if (inputTier) resolveWarnings.push(`档位属于项目配置（本次 ${tier}）：传入的 tier=${inputTier} 未生效（canvas_set_state(videoTier=…) 改项目档位）`)
  const impl = normalizeRefineBlock(manifest)
  if (impl.redraw) {
    throw new Error(`upscale-invalid: 实现 ${manifest.id} 会重画内容（redraw=true），请改用 video_refine(strategy='regenerate')`)
  }

  // 源尺寸：优先画布 params（生成时就记下了），缺失回退到容器解析（手传/拼接的节点没有 params）
  const probe = probeMp4(abs)
  const srcW = Number(srcNode.params?.width) || probe.w
  const srcH = Number(srcNode.params?.height) || probe.h
  if (!(srcW > 0) || !(srcH > 0)) throw new Error('upscale-invalid: 读不出源视频尺寸（' + srcNode.media + '）')
  const frames = Number(srcNode.params?.length) || probe.frames || 0
  const fps = Number(srcNode.params?.fps) || 24
  const targetWidth = intArg(opts, 'target_width', 0)
  // 目标优先级：工具参数 > 项目配置卡 delivery > 实现默认（design §5.4）
  const route = refineRouteFromDelivery(project.settings)
  const routeTarget = (!opts.target && !(targetWidth > 0) && route && route.strategy === 'preserve') ? route.target : ''
  const deliveryNote = routeTarget ? `目标 ${routeTarget} 来自项目配置 video.delivery=${project.settings?.video?.delivery || ''}` : ''
  const plan = planRefine({
    source: { w: srcW, h: srcH, frames, fps },
    request: {
      target: opts.target !== undefined && opts.target !== '' ? opts.target : (targetWidth > 0 ? { width: targetWidth } : (routeTarget || undefined)),
      fit: opts.fit === 'cover' ? 'cover' : 'keep',
      input: 'video',
      hasPrompt: true, // 超分不吃 prompt，这里只是让 prompt.required 的实现被 supports/planRefine 拦掉
    },
    impl,
  })
  const warnings = [...(resolveWarnings || []), ...plan.warnings, ...(deliveryNote ? [deliveryNote] : [])]
  if (!probe.hasAudio && !(Number(srcNode.params?.length) > 0)) warnings.push('源片没有音轨（或读不出）——产物也将无音轨')

  // 显存安全阀：像素-帧总量（帧数 × 交付宽 × 交付高）。实测 248 帧 × 5376×3072 = 4.09e9 通过；
  // 超过告警线就分块，每块压到预算内（代价线性，分块几乎不额外花时间）。
  // **但这条预算只对「逐帧独立」的实现成立**（chunking='caller'）：自带跨帧时间先验的实现
  // 声明 chunking='internal'，显存由它自己管（batch / tiling / offload），外层切开会出接缝。
  const chunking = impl.chunking
  const chunkPlan = plan.chunkPlan || {
    frameLimit: 0,
    reason: '',
    pixelFrames: frames * plan.delivery.w * plan.delivery.h,
    warnings: [],
  }
  const chunks = chunkRanges(frames, chunkPlan.frameLimit)
  if (chunks.length > 1) {
    // 文案必须说清**为什么**分块：说是"超过安全线"但其实没超，就是在误导排障
    const amount = `${frames} 帧 × 交付 ${plan.delivery.w}×${plan.delivery.h} = ${(chunkPlan.pixelFrames / 1e9).toFixed(2)}e9 像素-帧`
    warnings.push(chunkPlan.reason === 'manual'
      ? `按调用方指定分 ${chunks.length} 块（${chunkPlan.frameLimit} 帧/块）；${amount}（安全线 ${(PIXEL_FRAME_WARN / 1e9).toFixed(1)}e9）`
      : `${amount}，超过安全线 ${(PIXEL_FRAME_WARN / 1e9).toFixed(1)}e9 ⇒ 自动分 ${chunks.length} 块逐段超分再拼回`)
  }

  const nodeId = opts.nodeId || randomUUID()
  const uploaded = await comfyUploadImage(await readFile(abs), basename(abs))
  const srcName = uploaded.subfolder ? uploaded.subfolder + '/' + uploaded.name : uploaded.name
  const assetOverrides = getAssetOverrides(manifest.id)

  const outFiles = []
  for (const [i, c] of chunks.entries()) {
    const prefix = CANVAS_DIR + '/' + sessionId + '/' + nodeId + (chunks.length > 1 ? '-c' + String(i).padStart(3, '0') : '')
    const base = buildGraphFromManifest(manifest, {
      mode: null,
      assetOverrides,
      source_video: srcName,
      out_width: plan.render.w,
      out_height: plan.render.h,
      // short-side 形态（历史）要把已对齐的短边回注；其余实现没有这个注入点，值为 undefined 会被忽略
      out_short_side: impl.output.shortSideOnly ? Math.min(plan.render.w, plan.render.h) : undefined,
      // ImageCrop 没有全画面默认值 ⇒ keep 时也必须显式注入「全画面」矩形
      crop_x: plan.crop ? plan.crop.x : 0,
      crop_y: plan.crop ? plan.crop.y : 0,
      crop_w: plan.crop ? plan.crop.w : plan.render.w,
      crop_h: plan.crop ? plan.crop.h : plan.render.h,
      prefix,
    })
    const graph = sliceUpscaleGraph(base, { start: c.start, frames: c.frames, fps, sourceNode: '2' })
    const promptId = await comfySubmit(graph)
    const entry = await comfyWait(promptId, opts.signal)
    const outs = comfyOutputs(entry)
    if (!outs.length) throw new Error('upscale-error: ComfyUI 无输出' + (chunks.length > 1 ? `（第 ${i + 1}/${chunks.length} 块）` : ''))
    outFiles.push(outs[0])
  }

  let media
  let backend = 'comfyui-pixel'
  if (outFiles.length === 1) {
    media = await persistMedia(root, sessionId, await comfyDownload(outFiles[0]), outFiles[0].filename)
  } else {
    // 分块拼接：把各块**下载再上传**（concat 图吃 input 目录里的文件名）。
    // 不用 ffmpeg：本机多半没有，而这条链路已在 concat 工具里验证过。
    backend = 'comfyui-pixel+concat'
    const names = []
    for (let i = 0; i < outFiles.length; i++) {
      const chunkAbs = await tmpChunkPath(root, sessionId, nodeId, i)
      await writeFile(chunkAbs, await comfyDownload(outFiles[i]))
      const up = await comfyUploadImage(await readFile(chunkAbs), basename(chunkAbs))
      names.push(up.subfolder ? up.subfolder + '/' + up.name : up.name)
    }
    const graph = buildConcatGraph(names, CANVAS_DIR + '/' + sessionId + '/' + nodeId)
    const promptId = await comfySubmit(graph)
    const entry = await comfyWait(promptId, opts.signal)
    const outs = comfyOutputs(entry)
    if (!outs.length) throw new Error('upscale-error: 分块拼接无输出')
    media = await persistMedia(root, sessionId, await comfyDownload(outs[0]), outs[0].filename)
    for (const nm of names) { /* 临时块文件留在 input 目录由 ComfyUI 管理，不额外清理 */ void nm }
  }

  // 标题里的尺寸口径要跟**尺寸来源**一致：倍率形态写 ×N，短边形态写短边（编个倍率出来会与交付不符）
  const sizeLabel = plan.factor ? `×${plan.factor}` : `${plan.delivery.w}×${plan.delivery.h}`
  const node = {
    id: nodeId,
    kind: 'video',
    title: opts.title || `${srcNode.title || '片段'} · 超分 ${sizeLabel}`,
    media,
    group: opts.group || DEFAULT_GROUP,
    params: {
      workflow: manifest.id,
      capability: 'video.refine',
      model: manifest.id,
      tier,
      refineStrategy: 'preserve',
      refineTarget: plan.target?.label || '',
      refineSizing: plan.sizing,
      refineExact: plan.exact,
      refineFit: 'keep',
      refineFrom: srcId,
      refineFromMedia: srcNode.media,
      // 交付尺寸与帧数照常记（画布靠这两个字段判断拼接/续接一致性）
      width: plan.delivery.w,
      height: plan.delivery.h,
      length: frames,
      fps,
      // 超分特有的溯源
      upscaleFrom: srcId,
      upscaleFromMedia: srcNode.media,
      sourceWidth: srcW,
      sourceHeight: srcH,
      sizing: plan.sizing,
      // 倍率只在 factor 形态下成立；target 形态如实记 0（不编一个数出来）
      factor: plan.factor || null,
      shortSide: plan.target?.shortSide ?? null,
      naturalWidth: plan.natural.w,
      naturalHeight: plan.natural.h,
      targetWidth: targetWidth || null,
      crop: plan.crop ? { ...plan.crop } : null,
      chunks: chunks.length,
      assets: resolveAssets(manifest, assetOverrides),
    },
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  const existing = project.nodes.findIndex((n) => n.id === nodeId)
  if (existing >= 0) { node.order = project.nodes[existing].order; node.createdAt = project.nodes[existing].createdAt; project.nodes[existing] = node }
  else project.nodes.push(node)
  invalidateClipApproval(project, node.id)
  await commitRenderProject(root, sessionId, project, projectSnapshotText, [nodeId])

  return { ok: true, node, backend, plan, chunks: chunks.length, warnings, ...mediaDelivery(root, media) }
}

/** 分块临时文件的落点（与画布同目录，便于排障；ComfyUI 只认 input 目录的副本）。 */
async function tmpChunkPath(root, sessionId, nodeId, i) {
  const dir = projectDir(root, sessionId)
  await mkdir(dir, { recursive: true })
  return join(dir, `${nodeId}-chunk${String(i).padStart(3, '0')}.mp4`)
}

// ---------------------------------------------------------------------------
// 视频重生成（video.regenerate）：输入「已存在的片段 + 提示词」，在**固定目标网格**上重画
// ---------------------------------------------------------------------------
/**
 * 与 runUpscale 的分工：这里**没有尺寸推导**——交付尺寸是清单声明的目标网格（重生成模型在固定
 * 分辨率上训练），源片的比例只决定横/竖方向；也正因如此它不能塞进 upscale 契约（见 docs/video-regenerate.md）。
 *
 * 与 runRender 的分工：输入不是提示词 + 参考图，而是**画布上已有的视频**；提示词缺省沿用源节点
 * 记录的那一份（我们自己生成/续接的视频节点都存了 `params.prompt`）。外部导入、拼接成片没有 prompt
 * ⇒ 必须显式传，否则报错（精修是条件生成，空条件等于让它自由发挥）。
 *
 * 音频：图里用 `OpenH3RegenRefineLatent` 把音频 mask 在 σ=0（不参与重采样），出片再把**源音轨原样接回**
 * —— 音轨逐字节不变，口型跟着源音轨走；画面是重画的，所以口型/身份是否还贴合必须抽帧+听核。
 */
async function runRegenerate(ctx, opts) {
  const { root, sessionId } = resolveSessionRoot(ctx, opts.sessionId, opts.workspaceId, opts.exec)
  const project = await loadProject(root, sessionId)
  // 长任务并发保护：记快照，提交时合并并发编辑（见 commitRenderProject）。
  const projectSnapshotText = stableStringify(project)

  const srcId = String(opts.video_node || '').trim()
  if (!srcId) throw new Error('regenerate-invalid: 必须给 video_node（画布上的视频节点 id）')
  const srcNode = project.nodes.find((n) => n.id === srcId)
  if (!srcNode) throw new Error('regenerate-invalid: 画布无此节点 ' + srcId)
  if (srcNode.kind !== 'video') throw new Error(`regenerate-invalid: 节点 ${srcId} 不是视频节点（kind=${srcNode.kind}）`)
  if (!srcNode.media) throw new Error('regenerate-invalid: 节点无媒体文件 ' + srcId)
  const abs = join(root, ...String(srcNode.media).split('/'))
  if (!existsSync(abs)) throw new Error('regenerate-invalid: 媒体文件不存在 ' + srcNode.media)

  // 档位 = 项目配置（v1.23）：能力入参不采信。
  const inputTier = (typeof opts.tier === 'string' && opts.tier.trim()) || (typeof opts.mode === 'string' && opts.mode.trim()) || ''
  const tier = generationProfileOf(project).video.tier
  const registry = getRegistry()
  // 先解析「视频入口」实现：统一契约后重生成是 `video.refine` 里 redraw=true 的那一类。
  // 它同时提供目标网格与护栏声明，handoff 的判定要用它们。
  const { manifest: videoManifest, warnings: resolveWarnings } = await resolveRefineManifest(tier, explicitImplementationOf(opts), 'regenerate', registry)
  if (inputTier) resolveWarnings.push(`档位属于项目配置（本次 ${tier}）：传入的 tier=${inputTier} 未生效（canvas_set_state(videoTier=…) 改项目档位）`)
  const videoImpl = normalizeRefineBlock(videoManifest)
  if (!videoImpl.redraw) {
    throw new Error(`regenerate-invalid: 实现 ${videoManifest.id} 不重画内容（redraw=false），请改用 video_upscale / video_refine(strategy='preserve')`)
  }

  // 交接方式：auto（默认）/ latent / video。latent 入口是同一能力下的另一份清单（input.accepts 含 latent），
  // **只在同档内找**（不跨档替换）；找不到就按 handoff 的语义退/报错。
  const requestedHandoff = String(opts.handoff || 'auto').trim()
  const route = refineRouteFromDelivery(project.settings)
  const routeTarget = (!opts.target && route && route.strategy === 'regenerate') ? route.target : ''
  const targetName = String(opts.target || '').trim() || routeTarget || String(videoImpl.output.default?.grid || '')
  const deliveryNote = routeTarget ? `目标 ${routeTarget} 来自项目配置 video.delivery=${project.settings?.video?.delivery || ''}` : ''
  const gridKey = targetName || Object.keys(videoImpl.output.grids)[0] || ''
  const gridSpec = videoImpl.output.grids[gridKey]
  if (!gridSpec) {
    throw new Error(`regenerate-invalid: 未知目标 "${gridKey}"（该实现可选 ${Object.keys(videoImpl.output.grids).join(' / ') || '（无）'}）`)
  }
  const latentCandidates = (registry.byCapability['video.refine'] || [])
    .filter((m) => {
      try {
        const im = normalizeRefineBlock(m)
        return im.redraw && im.accepts.includes('latent') && (!m.tier || m.tier === tier)
      } catch { return false }
    })
    .sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0))
  const latentManifest = latentCandidates[0] || null
  const availableLatentFiles = await probeLatentFiles()
  let decision = decideRegenerateHandoff({
    requested: requestedHandoff,
    latent: {
      file: srcNode.params?.latentFile,
      frames: srcNode.params?.latentFrames,
      width: srcNode.params?.latentWidth,
      height: srcNode.params?.latentHeight,
    },
    cfg: {
      inputFps: videoImpl.temporal.fps || 24,
      fpsTolerance: videoImpl.temporal.fpsTolerance,
      minFrames: videoImpl.temporal.minFrames || 121,
      maxFrames: videoImpl.temporal.maxFrames || 362,
      requiresPrompt: videoImpl.promptRequired,
    },
    targetGraph: { w: gridSpec.graph[0], h: gridSpec.graph[1] },
    availableLatentFiles,
  })
  if (decision.mode === 'latent' && !latentManifest) {
    if (requestedHandoff.toLowerCase() === 'latent') {
      throw new Error(`regenerate-invalid: ${tier} 档没有 latent 入口实现（handoff=latent 需要它）。请改用 handoff=video，或换一个提供 latent 入口的档位`)
    }
    decision = { mode: 'video', reason: `没有 ${tier} 档的 latent 入口实现，已退回视频交接`, warnings: decision.warnings }
  }
  const useLatent = decision.mode === 'latent'
  const manifest = useLatent ? latentManifest : videoManifest
  const impl = useLatent ? normalizeRefineBlock(manifest) : videoImpl
  const cfg = { inputFps: impl.temporal.fps || 24, fpsTolerance: impl.temporal.fpsTolerance, minFrames: impl.temporal.minFrames, maxFrames: impl.temporal.maxFrames, requiresPrompt: impl.promptRequired }

  const probe = probeMp4(abs)
  // latent 入口的「源片」是存下来的 draft latent：尺寸/帧数用渲染时登记的值（不是画布节点的交付尺寸）
  const srcW = Number((useLatent ? srcNode.params?.latentWidth : srcNode.params?.width) || probe.w)
  const srcH = Number((useLatent ? srcNode.params?.latentHeight : srcNode.params?.height) || probe.h)
  const frames = Number((useLatent ? srcNode.params?.latentFrames : srcNode.params?.length) || probe.frames) || 0
  const fps = useLatent
    ? (Number(cfg.inputFps) || 24)
    : (Number(srcNode.params?.fps) || (probe.frames && probe.duration ? probe.frames / probe.duration : null))

  const ownPrompt = String(srcNode.params?.prompt || '').trim()
  const prompt = String(opts.prompt ?? '').trim() || ownPrompt
  // 统一尺寸规划：网格实现只认命名网格，交付 = 网格声明的 delivery（图内裁切）
  const plan = planRefine({
    source: { w: srcW, h: srcH, frames, fps },
    request: { target: gridKey, fit: 'keep', input: useLatent ? 'latent' : 'video', hasPrompt: !!prompt },
    impl,
  })
  // 兼容下游记账形状（graph = 图内渲染网格；frames/fps/portrait 供 probe 校正与标题用）
  plan.graph = plan.render
  plan.frames = frames
  plan.fps = fps
  plan.portrait = srcH > srcW

  const warnings = [...(resolveWarnings || []), ...plan.warnings, ...(decision.warnings || []), ...(deliveryNote ? [deliveryNote] : [])]
  warnings.push(useLatent
    ? `交接：latent（${decision.reason}）——没有经过 mp4 解码 / VAE 重编码`
    : `交接：video（${decision.reason}）`)
  if (useLatent && manifest.internal) warnings.push('latent 入口是 experimental（internal）清单：与视频入口的输出差异在 3 步模型的敏感度内，改用前请抽帧比对')
  if (!ownPrompt) warnings.push('源节点没有记录 prompt：本次用的是显式传入的提示词（精修条件与源片可能不是同一段描述）')
  // 音频：latent 入口的音轨来自存盘的 draft（含 waveform），不用再上传/重编码源片
  if (!useLatent && !probe.hasAudio) warnings.push('源片没有音轨：精修用编码静音，产物也将无音轨')
  warnings.push('重生成会重画内容（σ0.909 起 3 步）：请 extract_frame 抽帧核对身份/口型，再用 canvas_record_check 记录')

  const nodeId = opts.nodeId || randomUUID()
  const assetOverrides = getAssetOverrides(manifest.id)
  const prefix = CANVAS_DIR + '/' + sessionId + '/' + nodeId
  const seed = intArg(opts, 'seed', Math.floor(Math.random() * 2 ** 31))
  // 只有视频入口需要上传源片；latent 入口直接引用服务端 output/open_h3_latents/ 里的文件
  let srcName = null
  if (!useLatent) {
    const uploaded = await comfyUploadImage(await readFile(abs), basename(abs))
    srcName = uploaded.subfolder ? uploaded.subfolder + '/' + uploaded.name : uploaded.name
  }
  const graph = useLatent
    ? buildGraphFromManifest(manifest, {
        mode: null,
        assetOverrides,
        latent_file: String(srcNode.params.latentFile),
        prompt,
        out_width: plan.graph.w,
        out_height: plan.graph.h,
        crop_x: plan.crop ? plan.crop.x : 0,
        crop_y: plan.crop ? plan.crop.y : 0,
        crop_w: plan.crop ? plan.crop.w : plan.graph.w,
        crop_h: plan.crop ? plan.crop.h : plan.graph.h,
        seed,
        steps: opts.steps,
        start_sigma: opts.start_sigma,
        prefix,
      })
    : buildGraphFromManifest(manifest, {
        mode: null,
        assetOverrides,
        source_video: srcName,
        prompt,
        // 图内按 **graph** 网格渲染（1080p 是 1088 行），交付由注入的 ImageCrop 裁回 delivery
        out_width: plan.graph.w,
        out_height: plan.graph.h,
        crop_x: plan.crop ? plan.crop.x : 0,
        crop_y: plan.crop ? plan.crop.y : 0,
        crop_w: plan.crop ? plan.crop.w : plan.graph.w,
        crop_h: plan.crop ? plan.crop.h : plan.graph.h,
        seed,
        // 源片有音轨就用它（mask 在 σ=0）；没有就用参考实现的编码静音
        audio_mode: probe.hasAudio ? 'draft audio (AUDIO input)' : 'silence (reference)',
        steps: opts.steps,
        start_sigma: opts.start_sigma,
        prefix,
      })
  const promptId = await comfySubmit(graph)
  const entry = await comfyWait(promptId, opts.signal)
  const outs = comfyOutputs(entry)
  if (!outs.length) throw new Error('regenerate-error: ComfyUI 无输出')
  const media = await persistMedia(root, sessionId, await comfyDownload(outs[0]), outs[0].filename)

  // 产物实测：尺寸/帧数与规划不一致时**以产物为准**记账（下游拼接按这里的 width/height/length 判一致性）
  const outAbs = join(root, ...String(media).split('/'))
  const outProbe = probeMp4(outAbs)
  let delivery = { ...plan.delivery }
  if (outProbe.w && outProbe.h && (outProbe.w !== plan.delivery.w || outProbe.h !== plan.delivery.h)) {
    warnings.push(`交付尺寸以产物为准：${outProbe.w}×${outProbe.h}（规划 ${plan.delivery.w}×${plan.delivery.h}）`)
    delivery = { w: outProbe.w, h: outProbe.h }
  }
  let length = plan.frames
  if (outProbe.frames && outProbe.frames !== plan.frames) {
    warnings.push(`交付帧数以产物为准：${outProbe.frames} 帧（规划 ${plan.frames}）`)
    length = outProbe.frames
  }

  const stepsValue = opts.steps !== undefined && opts.steps !== '' ? Number(opts.steps) : (manifest.params?.steps?.default ?? 3)
  const startSigmaValue = opts.start_sigma !== undefined && opts.start_sigma !== '' ? Number(opts.start_sigma) : (manifest.params?.start_sigma?.default ?? 0)
  const node = {
    id: nodeId,
    kind: 'video',
    title: opts.title || `${srcNode.title || '片段'} · 重生成 ${plan.target?.label || plan.sizing} ${delivery.w}×${delivery.h}`,
    media,
    group: opts.group || DEFAULT_GROUP,
    params: {
      workflow: manifest.id,
      capability: 'video.refine',
      model: manifest.id,
      refineStrategy: 'regenerate',
      refineTarget: plan.target?.label || '',
      refineSizing: plan.sizing,
      refineExact: plan.exact,
      refineFit: 'keep',
      // D4 拍板：重画产物不进逐镜自检门，但必须显式标记「需人工核对」（身份/口型/构图/画面文字）
      needsReview: true,
      tier,
      width: delivery.w,
      height: delivery.h,
      length,
      fps: Number(cfg.inputFps) || 24,
      // 溯源：从哪个片段重生成的（与超分的 upscaleFrom 同构）
      regenerateFrom: srcId,
      regenerateFromMedia: srcNode.media,
      // 交接方式与原因（auto 退回到 video 时这里能看到为什么，不静默）
      handoff: decision.mode,
      handoffReason: decision.reason,
      ...(useLatent ? { latentFile: String(srcNode.params.latentFile) } : {}),
      sourceWidth: srcW,
      sourceHeight: srcH,
      target: plan.target,
      graphWidth: plan.graph.w,
      graphHeight: plan.graph.h,
      steps: stepsValue,
      startSigma: startSigmaValue,
      audioMode: probe.hasAudio ? 'draft audio' : 'silence',
      prompt,
      seed,
      assets: resolveAssets(manifest, assetOverrides),
    },
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  const existing = project.nodes.findIndex((n) => n.id === nodeId)
  if (existing >= 0) {
    node.order = project.nodes[existing].order
    node.createdAt = project.nodes[existing].createdAt
    project.nodes[existing] = node
  } else project.nodes.push(node)
  invalidateClipApproval(project, node.id)
  await commitRenderProject(root, sessionId, project, projectSnapshotText, [nodeId])

  return {
    ok: true,
    node,
    backend: useLatent ? 'comfyui-regenerate-latent' : 'comfyui-regenerate',
    handoff: decision.mode,
    handoffReason: decision.reason,
    plan: { ...plan, delivery },
    seed,
    warnings,
    ...mediaDelivery(root, media),
  }
}


// ---------------------------------------------------------------------------
// 视频补帧（VFI）：工具层的确定性后处理，走注册表（capability=video.interpolate）
// ---------------------------------------------------------------------------
/**
 * 拼接前的帧率一致性检查（纯函数，可测）。
 * 混 fps 拼接**不会报错**（ComfyUI 后端取首段 fps、ffmpeg copy 也可能成功），
 * 但非首段会按错误速度播放 —— 补帧引入后这是最容易踩的坑，所以 fail-closed。
 * @param {Array<{id:string, fps:number|null}>} sources
 */
function concatFpsGuard(sources) {
  const known = sources.map((s) => ({ id: s.id, fps: Number(s.fps) || null }))
  const first = known.find((x) => x.fps)
  if (!first) return { fps: null, warnings: ['所有片段都读不出帧率（容器探测失败）——拼接后时基以首段为准'] }
  const bad = known.filter((x) => x.fps && Math.abs(x.fps - first.fps) > 0.02)
  if (bad.length) {
    const detail = bad.map((b) => `${b.id}=${b.fps}fps`).join('、')
    throw new Error(
      `concat-fps-mismatch: 片段帧率不一致（首段 ${first.id}=${first.fps}fps；${detail}）。` +
      '混帧率拼接会让非首段片段按错误速度播放，且不会报错（ComfyUI 后端取首段 fps）。' +
      `请先把片段统一到同一帧率：video_interpolate(video_node=…, target_fps=${first.fps})，或重出/去掉该镜。`)
  }
  return { fps: first.fps, warnings: [] }
}

/**
 * 补帧计划（纯函数，可测）：源 fps/帧数 + 目标帧率 → 倍率 m、母版 fps、抽取步长、帧数账。
 *
 * 契约（docs/video-interpolate.md）：
 *  - 模型只支持整数倍 2–16（ComfyUI FrameInterpolate）；
 *  - 目标帧率必须是母版（srcFps×m）的整数因子，否则抽取不整；
 *  - D2：模型输出 (N−1)m+1 帧，比 N×m 少 m−1 帧 ⇒ 尾部补 m−1 帧（末帧重复），
 *    母版帧数 = N×m、时长严格等于源；否则每镜短 1/(m·f) 秒，逐镜拼接会累积漂移。
 */
function planInterpolate({ srcFps, frames, targetFps, multiplier, min = 2, max = 16 }) {
  const warnings = []
  if (!(srcFps > 0) || !(frames > 0)) throw new Error('interpolate-invalid: 读不出源视频的帧率或帧数')
  if (!(targetFps > 0)) throw new Error('interpolate-invalid: target_fps 必须是正数')
  if (Math.abs(targetFps - srcFps) < 1e-6) throw new Error(`interpolate-invalid: 源片已经是 ${srcFps}fps，无需补帧`)
  if (targetFps < srcFps) throw new Error(`interpolate-invalid: 只做提帧率：源 ${srcFps}fps → 目标 ${targetFps}fps 是降帧`)

  let m = null
  if (multiplier !== undefined && multiplier !== null && multiplier !== '') {
    const mm = Number(multiplier)
    if (!Number.isInteger(mm) || mm < min || mm > max) throw new Error(`interpolate-invalid: multiplier 必须是 ${min}–${max} 的整数`)
    const out = srcFps * mm
    if (Math.abs(out - targetFps) > 1e-6 && Math.abs(out % targetFps) > 1e-6) {
      throw new Error(`interpolate-invalid: 源 ${srcFps}fps × ${mm} = ${out}fps，不是目标 ${targetFps}fps 的整数倍，抽取不整`)
    }
    m = mm
  } else {
    for (let cand = min; cand <= max; cand++) {
      const out = srcFps * cand
      if (out + 1e-9 < targetFps) continue
      if (Math.abs(out - targetFps) < 1e-6 || Math.abs(out % targetFps) < 1e-6) { m = cand; break }
    }
    if (!m) {
      const reachable = []
      for (let cand = min; cand <= max; cand++) {
        const out = srcFps * cand
        if (Math.abs(out % targetFps) < 1e-6) reachable.push(out)
      }
      throw new Error(
        `interpolate-invalid: 从 ${srcFps}fps 到 ${targetFps}fps 没有整数倍路径（模型只支持 ×${min}–×${max}）。` +
        (reachable.length
          ? `可达母版帧率：${reachable.join(' / ')}fps`
          : `请改目标为源帧率的整数倍（如 ${srcFps * 2}fps）`))
    }
  }
  const outFps = srcFps * m
  const stage = Math.round(outFps / targetFps)
  const vfiFrames = (frames - 1) * m + 1
  const targetFrames = frames * m
  const padFrames = targetFrames - vfiFrames
  const finalFrames = Math.round((frames / srcFps) * targetFps)
  if (padFrames > 0) {
    warnings.push(`D2 补齐：模型输出 ${vfiFrames} 帧，比目标母版 ${targetFrames} 帧（源 ${frames} 帧 × ${m}）少 ${padFrames} 帧 ⇒ 尾部重复末帧补齐，时长钉回 ${(frames / srcFps).toFixed(3)}s`)
  }
  if (stage > 1) {
    warnings.push(`目标 ${targetFps}fps 不是源帧率的整数倍：先出 ${outFps}fps 母版，再由 ffmpeg 每 ${stage} 帧取 1 帧抽到 ${targetFps}fps（需要本机 ffmpeg）`)
  }
  return { m, outFps, stage, vfiFrames, targetFrames, padFrames, finalFrames, srcFps, frames, targetFps, warnings }
}

/**
 * 把画布上的一个视频节点补帧，产物写回画布。
 * 与 runUpscale 同构：无提示词、无采样器；源片上传 → 清单编译 → ComfyUI →（必要时 ffmpeg 抽取）→ 落画布。
 */
async function runInterpolate(ctx, opts) {
  const { root, sessionId } = resolveSessionRoot(ctx, opts.sessionId, opts.workspaceId, opts.exec)
  const project = await loadProject(root, sessionId)
  // 长任务并发保护：记快照，提交时合并并发编辑（见 commitRenderProject）。
  const projectSnapshotText = stableStringify(project)

  // 便宜参数先校验（报错优先指向调用方传错的参数，而不是画布内容）
  const inputTier = (typeof opts.tier === 'string' && opts.tier.trim()) || ''
  const srcId = String(opts.video_node || '').trim()
  if (!srcId) throw new Error('interpolate-invalid: 必须给 video_node（画布上的视频节点 id）')
  const srcNode = project.nodes.find((n) => n.id === srcId)
  if (!srcNode) throw new Error('interpolate-invalid: 画布无此节点 ' + srcId)
  if (srcNode.kind !== 'video') throw new Error(`interpolate-invalid: 节点 ${srcId} 不是视频节点（kind=${srcNode.kind}）`)
  if (!srcNode.media) throw new Error('interpolate-invalid: 节点无媒体文件 ' + srcId)
  const abs = join(root, ...String(srcNode.media).split('/'))
  if (!existsSync(abs)) throw new Error('interpolate-invalid: 媒体文件不存在 ' + srcNode.media)

  const tier = generationProfileOf(project).video.tier
  const { manifest, warnings: interpolateWarnings } = await resolveTieredManifest('video.interpolate', tier, explicitImplementationOf(opts), { registry: getRegistry() })
  if (inputTier) interpolateWarnings.push(`档位属于项目配置（本次 ${tier}）：传入的 tier=${inputTier} 未生效（canvas_set_state(videoTier=…) 改项目档位）`)
  const spec = manifest.interpolate
  if (!spec) throw new Error(`interpolate-invalid: 实现 ${manifest.id} 没有声明 interpolate 块`)

  const probe = probeMp4(abs)
  const frames = Number(srcNode.params?.length) || probe.frames || 0
  const fps = Number(srcNode.params?.fps) || (probe.frames && probe.duration ? Number((probe.frames / probe.duration).toFixed(3)) : 0) || 24
  const srcW = Number(srcNode.params?.width) || probe.w
  const srcH = Number(srcNode.params?.height) || probe.h
  if (!(srcW > 0) || !(srcH > 0)) throw new Error('interpolate-invalid: 读不出源视频尺寸（' + srcNode.media + '）')

  const multArg = opts.multiplier === undefined || opts.multiplier === null || opts.multiplier === '' ? null : Number(opts.multiplier)
  const defaultM = Number(spec.defaultMultiplier) || 2
  const targetFps = intArg(opts, 'target_fps', 0) || fps * (multArg || defaultM)
  const plan = planInterpolate({
    srcFps: fps, frames, targetFps, multiplier: multArg,
    min: spec.minMultiplier ?? 2, max: spec.maxMultiplier ?? 16,
  })

  const nodeId = opts.nodeId || randomUUID()
  const uploaded = await comfyUploadImage(await readFile(abs), basename(abs))
  const srcName = uploaded.subfolder ? uploaded.subfolder + '/' + uploaded.name : uploaded.name
  const assetOverrides = getAssetOverrides(manifest.id)
  const prefix = CANVAS_DIR + '/' + sessionId + '/' + nodeId
  const graph = buildGraphFromManifest(manifest, {
    mode: null,
    assetOverrides,
    source_video: srcName,
    multiplier: plan.m,
    out_fps: plan.outFps,
    // D2：VFI 输出的最后一帧索引 = (N−1)·m；补 m−1 帧到 N×m
    pad_from: (frames - 1) * plan.m,
    pad_amount: plan.padFrames,
    prefix,
  })
  const promptId = await comfySubmit(graph)
  const entry = await comfyWait(promptId, opts.signal)
  const outs = comfyOutputs(entry)
  if (!outs.length) throw new Error('interpolate-error: ComfyUI 无输出')
  let media = await persistMedia(root, sessionId, await comfyDownload(outs[0]), outs[0].filename)

  let retimed = false
  if (plan.stage > 1) {
    const bin = await detectFfmpeg({ roots: [root, packageRoot], extraPaths: [getCfg().ffmpegPath].filter(Boolean) })
    if (!bin) {
      throw new Error(
        `interpolate-needs-ffmpeg: 目标 ${plan.targetFps}fps 需要从 ${plan.outFps}fps 母版抽取（每 ${plan.stage} 帧取 1），本机没有 ffmpeg。` +
        `装 ffmpeg（或配 ffmpegPath / env DSH_SVS_FFMPEG），或把目标改成源帧率的整数倍（如 ${fps * 2}fps，纯 ComfyUI 即可）`)
    }
    const vfiAbs = join(root, ...String(media).split('/'))
    const outRel = CANVAS_DIR + '/' + sessionId + '/' + nodeId + '.mp4'
    const outAbs = join(root, ...outRel.split('/'))
    await ffmpegRetimeFps(bin, vfiAbs, outAbs, plan.targetFps)
    await unlink(vfiAbs).catch(() => {})
    media = outRel
    retimed = true
  }

  const node = {
    id: nodeId,
    kind: 'video',
    title: opts.title || `${srcNode.title || '片段'} · 补帧 ${plan.targetFps}fps`,
    media,
    group: opts.group || DEFAULT_GROUP,
    params: {
      workflow: manifest.id,
      capability: 'video.interpolate',
      model: manifest.id,
      tier,
      // 分辨率不变（补帧只改时间轴），尺寸照常记，供拼接一致性判断
      width: srcW,
      height: srcH,
      length: plan.finalFrames,
      fps: plan.targetFps,
      // 补帧溯源：源片 + 倍率链路 + D2 补齐账
      interpolateFrom: srcId,
      interpolateFromMedia: srcNode.media,
      sourceFps: fps,
      sourceFrames: frames,
      multiplier: plan.m,
      masterFps: plan.outFps,
      stage: plan.stage,
      vfiFrames: plan.vfiFrames,
      padFrames: plan.padFrames,
      retimed,
      assets: resolveAssets(manifest, assetOverrides),
    },
    status: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: nextOrder(project.nodes),
  }
  const existing = project.nodes.findIndex((n) => n.id === nodeId)
  if (existing >= 0) { node.order = project.nodes[existing].order; node.createdAt = project.nodes[existing].createdAt; project.nodes[existing] = node }
  else project.nodes.push(node)
  invalidateClipApproval(project, node.id)
  await commitRenderProject(root, sessionId, project, projectSnapshotText, [nodeId])

  return { ok: true, node, plan, retimed, warnings: [...(plan.warnings || []), ...(interpolateWarnings || [])], ...mediaDelivery(root, media) }
}

// ---------------------------------------------------------------------------
// pre-ask 自动送达（飞书渠道）
// ---------------------------------------------------------------------------
// 机制：宿主每个工具执行前都过 `tools/pre-execute` waterfall（可扩展、异步、
// 按 agent scope 分发）。本插件注册一个监听器：当 agent 即将调用
// `ask_user_question` 时，先把画布中「未送达」的产物程序化调 send_file
// 送达，再放行 ask。
// - 媒体（图片/视频/音频）直接发原文件；文本/表格节点导出为 .html 发送（零依赖）。
// - 文件名：send_file 没有 name 参数（聊天显示名 = 路径 basename），钩子把产物
//   以「节点标题」命名的副本放到 workspace 内 .delivery/<sid>/ 再发送
//   （如 主角卡.png / 简报.pdf），发完即删；副本建不出来退回原路径。
// - send_file 是 dsh-lark per-agent 注册的工具；本插件用 ctx.tools.get(name, agent)
//   探测可见性（不可见 = Web/TUI 或 sendFiles=false → 自动跳过，不推）。
// - 去重：送达成功后写回节点 params.deliveredAt；失败不标记，下次 ask 前重试。
// - 该监听器只对 ask_user_question 生效，send_file 自身执行不会递归触发。
// 开关（改这里即可整体关闭 / 关闭文本导出）：
const AUTO_DELIVER_BEFORE_ASK = true
const TEXT_NODE_EXPORT_DELIVERABLE = true

/**
 * 是否在写文本/表格节点时导出交付件（.html）。
 *
 * 试运行时必须关：导出要起 puppeteer/Chrome，每个节点 3–4s，而「交付件长什么样」
 * 不属于流程/参数/门禁正确性（试运行也不走 pre-ask 送达）。开关：
 *  - DSH_SVS_DRYRUN=1     → 关（skill 试运行引擎会设）
 *  - DSH_SVS_TEXT_EXPORT=off/0 → 关（离线/CI 想省时间也可单独用）
 */
function textExportEnabled() {
  if (process.env.DSH_SVS_DRYRUN === '1') return false
  const v = String(process.env.DSH_SVS_TEXT_EXPORT || '').toLowerCase()
  if (v === 'off' || v === '0' || v === 'false') return false
  return TEXT_NODE_EXPORT_DELIVERABLE
}

/** 收集画布中尚未送达的产物（按 order 升序）。 */
function collectUndelivered(project) {
  const pending = []
  for (const n of (project?.nodes || [])) {
    if (n.status !== 'ready') continue
    if (isAuxNode(n)) continue            // 自检帧是证据，不是交付物，不推给用户
    if (n.params?.deliveredAt) continue
    if (n.kind === 'image' || n.kind === 'video' || n.kind === 'audio') {
      if (n.media) pending.push({ node: n, path: n.media })
    } else if (textExportEnabled() && (n.kind === 'text' || n.kind === 'table')) {
      if (n.file) pending.push({ node: n, path: n.file })
    }
  }
  return pending.sort((a, b) => (a.node.order || 0) - (b.node.order || 0))
}

// ---- 文本节点 markdown → HTML：渲染器在 studio/markdown.js（双端共享，与画布一致）----

/** 文本/表格节点 → 完整 HTML 文档。 */
function renderNodeHtml(title, kind, group, content) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtmlText(title)}</title>
<style>
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;max-width:860px;margin:32px auto;padding:0 20px;color:#1f2328;line-height:1.7}
h1{font-size:1.5em;border-bottom:1px solid #e5e7eb;padding-bottom:8px}
h2,h3,h4{line-height:1.3}
table{border-collapse:collapse;width:100%;margin:12px 0}
th,td{border:1px solid #d8dee4;padding:6px 10px;text-align:left;font-size:0.92em}
th{background:#f6f8fa}
pre{background:#f6f8fa;border:1px solid #d8dee4;border-radius:6px;padding:12px;overflow-x:auto}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:0.9em}
blockquote{border-left:4px solid #d0d7de;margin:12px 0;padding:4px 14px;color:#57606a}
.meta{color:#6e7781;font-size:0.85em;margin-bottom:16px}
</style>
</head>
<body>
<h1>${escapeHtmlText(title)}</h1>
<p class="meta">kind: ${escapeHtmlText(kind)} · group: ${escapeHtmlText(group)}</p>
${markdownToHtml(content)}
</body>
</html>`
}

/**
 * 文本/表格节点导出交付文件：**只出 .html**（零依赖，直接写文件）。
 * 返回 { rel, ext }。不再做 HTML→PDF 转换——那需要 puppeteer/Chrome，
 * 每个节点 3–4s，且为一个可选交付形态背一个几十 MB 的依赖不划算。
 */
async function exportTextNode(root, sid, nodeId, title, kind, group, content) {
  const htmlRel = CANVAS_DIR + '/' + sid + '/' + nodeId + '.html'
  const htmlAbs = join(root, ...htmlRel.split('/'))
  await mkdir(dirname(htmlAbs), { recursive: true })
  await writeFile(htmlAbs, renderNodeHtml(title, kind, group, content), 'utf8')
  return { rel: htmlRel, ext: 'html' }
}

// ---- 交付文件名：send_file 没有 name 参数（dsh-lark 只收 {path}），
//      聊天显示名 = path 的 basename（outbound-file.ts `fileName: basename(canonical)`）。
//      因此把产物以「节点标题」命名的副本放到 workspace 内 .delivery/<sid>/，
//      发副本路径 → 飞书显示 主角卡.png / 简报.pdf，而不是内部 nodeId。发完即删。

/** workspace 内交付副本目录（隐藏目录，不参与画布伺服/资产）。 */
const DELIVERY_DIR = '.delivery'

/** 由节点派生友好文件名：`<title>.<ext>`，清理非法字符；title 为空回退 `<kind>-<nodeId前8>.<ext>`。 */
function deliveryFilename(node, path) {
  const ext = extname(path).toLowerCase()
  let base = String(node.title || '').trim()
  base = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.+$/g, '').slice(0, 60)
  if (!base) base = (node.kind || 'file') + '-' + String(node.id || '').slice(0, 8)
  return base + ext
}

/**
 * 为送达建友好名副本（硬链接零拷贝，失败退复制）。同名冲突加 -2/-3 后缀。
 * 副本建不出来返回 null（调用方退回原路径发送，不阻塞送达）。
 * @returns {{rel:string, abs:string}|null} 副本的 workspace 相对路径与绝对路径
 */
async function stageDeliveryFile(root, sid, item) {
  const name = deliveryFilename(item.node, item.path)
  if (name === basename(item.path)) return null // 原名已是友好名
  const srcAbs = join(root, ...item.path.split('/'))
  const relDir = DELIVERY_DIR + '/' + sid
  const dirAbs = join(root, ...relDir.split('/'))
  await mkdir(dirAbs, { recursive: true })
  let rel = relDir + '/' + name
  let abs = join(dirAbs, name)
  const stem = name.replace(/\.[^.]*$/, '')
  const ext = extname(name)
  let i = 2
  while (existsSync(abs)) {
    rel = relDir + '/' + `${stem}-${i}${ext}`
    abs = join(dirAbs, `${stem}-${i}${ext}`)
    i++
  }
  try {
    await link(srcAbs, abs)
  } catch {
    try { await copyFile(srcAbs, abs) } catch { return null }
  }
  return { rel, abs }
}

/**
 * 把 pending 列表逐个经 send_file 送达（友好文件名副本）；成功者打 deliveredAt 标记，
 * 失败者记 deliveryError（下次 ask 前会重试，模型可用 canvas_get_node 查原因）。
 * 失败只 console.warn（不阻塞 ask）。返回 { sent, errored }。
 */
async function deliverPending(ctx, exec, root, sid, project, pending) {
  let sent = 0
  let errored = 0
  for (const item of pending) {
    const n = project.nodes.find((x) => x.id === item.node.id)
    let staged = null
    try {
      staged = await stageDeliveryFile(root, sid, item)
      await ctx.tools.execute({
        name: 'send_file',
        arguments: { path: staged ? staged.rel : item.path },
        agent: exec.agent,
        signal: exec.signal,
      })
      if (n) n.params = { ...(n.params || {}), deliveredAt: Date.now() }
      sent++
    } catch (error) {
      if (n) n.params = { ...(n.params || {}), deliveryError: String(error?.message || error) }
      errored++
      console.warn(`[dsh-short-video-studio] pre-ask deliver failed for ${item.path}:`, error?.message || String(error))
    } finally {
      if (staged) await unlink(staged.abs).catch(() => {})
    }
  }
  if (sent > 0 || errored > 0) await saveProject(root, sid, project)
  return { sent, errored }
}

/**
 * 构造 tools/pre-execute 监听器：只拦 ask_user_question；当前 agent scope 可见
 * send_file 时（飞书渠道），先把画布未送达产物送达，再放行 ask。
 * 任何异常都不阻塞 ask（只 warn）。
 */
function makePreAskDeliverListener(ctx) {
  return async function preAskDeliverListener(exec, next) {
    if (!AUTO_DELIVER_BEFORE_ASK || exec?.name !== 'ask_user_question') return next()
    try {
      const agent = exec.agent
      if (!agent || typeof ctx.tools?.get !== 'function') return next()
      // 渠道探测：当前 agent scope 看不到 send_file（Web/TUI，或飞书 sendFiles=false）→ 不推送
      if (!ctx.tools.get('send_file', agent)) return next()
      const sid = agent.id
      const { root } = resolveSessionRoot(ctx, sid, '', exec)
      const project = await loadProject(root, sid)
      const pending = collectUndelivered(project)
      if (pending.length > 0) await deliverPending(ctx, exec, root, sid, project, pending)
    } catch (error) {
      console.warn('[dsh-short-video-studio] pre-ask deliver skipped:', error?.message || String(error))
    }
    return next()
  }
}

// ---------------------------------------------------------------------------
// 人工问询账本（tools/post-execute）
// ---------------------------------------------------------------------------
// 批准门要能证明「用户真的答过」，唯一可靠的证据源是 ask_user_question 的**结果**。
// 宿主在工具执行后会过 `tools/post-execute` waterfall：这里把已答复的 ask（问题 / 选项 /
// 答案）追加进 project.askLedger，供 canvas_approve 绑定、供人工追溯。
// - 记「已答复」的批（{answers:[...]}）；{pending:true}（前台等待超时、问题仍可答）记为
//   pending 条目——它**不能**给批准背书，但让 canvas_approve 能区分「问了没答」与「没问过人」。
// - 只追加、不覆盖；上限 ASK_LEDGER_MAX 条（淘汰旧条不影响已写账本的 askId 追溯——
//   审计读的是会话记录）。
// - 任何异常都不阻塞宿主流程（只 warn）。
function makeAskLedgerListener(ctx) {
  return async function askLedgerListener(exec, result, next) {
    try {
      if (exec?.name !== 'ask_user_question') return next()
      if (!result || result.isError) return next()
      const value = result.value
      const pending = value?.pending === true
      if (!pending && !Array.isArray(value?.answers)) return next()
      const sid = exec?.agent?.id
      if (!sid) return next()
      const args = exec.arguments || {}
      const questions = (Array.isArray(args.questions) ? args.questions : []).map((q) => ({
        id: String(q?.id || ''),
        header: String(q?.header || ''),
        question: String(q?.question || ''),
        options: (Array.isArray(q?.options) ? q.options : []).map((o) => String(o?.label || '')).filter(Boolean),
      }))
      const { root } = resolveSessionRoot(ctx, sid, '', exec)
      // 不给无关会话凭空建画布目录：没有画布项目、且这道 ask 跟批准无关时直接跳过。
      if (!existsSync(projectFile(root, sid))) {
        const hint = questions.map((q) => [q.header, q.question, ...q.options].join(' ')).join(' ')
        if (!/锁定|批准|角色卡|场景卡|道具卡|镜头表|分镜|片段|白模|blockout|approve/i.test(hint)) return next()
      }
      const project = await loadProject(root, sid)
      const answers = pending ? [] : value.answers.map((a) => ({
        id: String(a?.id || ''),
        selected: (Array.isArray(a?.selected) ? a.selected : []).map(String),
        ...(typeof a?.custom === 'string' && a.custom.trim() ? { custom: a.custom } : {}),
      }))
      const ledger = Array.isArray(project.askLedger) ? project.askLedger : []
      ledger.push({
        callId: String(exec.callId || ''), at: Date.now(),
        // 破坏性配置变更后旧确认作废（approvals 清空时 ledger 还在，不能靠旧 ask 直接补回来）
        configRev: approvalConfigRev(project),
        questions, answers, ...(pending ? { pending: true } : {}),
      })
      project.askLedger = ledger.slice(-ASK_LEDGER_MAX)
      await saveProject(root, sid, project)
    } catch (error) {
      console.warn('[dsh-short-video-studio] ask ledger skipped:', error?.message || String(error))
    }
    return next()
  }
}

// ---------------------------------------------------------------------------
// H3 结构化 prompt 质检门（tools/pre-execute 兜底）
// ---------------------------------------------------------------------------
// 机制：宿主每个工具执行前都过 `tools/pre-execute` waterfall。本监听器对
// 视频生成工具（comfy_generate_video / comfy_render）做 H3 结构化 prompt 校验：
// - 仅当解析出的工作流 id 前缀为 minimax-h3- 时启用（模型无关：其他工作流直接放行）；
// - 参考绑定镜（video.reference2video）要求 Ref2VA 六段式字段齐全；
//   首末帧串联镜 / 转场镜（video.image2video）要求 I2VA/FL2VA 三段式 + 对齐指令；
// - 不满足 → deny，reason 列出缺失字段并指引加载 h3-prompt-writing skill 重写；
// - 防死循环：同一 agent 连续 deny ≥ H3_GATE_MAX_DENIES 次后降级放行（不无限打回）。
// 开关（改这里即可整体关闭）：
const H3_PROMPT_GATE = true
const H3_GATE_MAX_DENIES = 2
const H3_WORKFLOW_PREFIX = 'minimax-h3-'
const H3_REF2V_SECTIONS = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music']
const H3_I2V_SECTIONS = ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music']
const h3GateDenies = new Map() // agentId -> 连续 deny 次数

/** prompt 是否已含某 H3 字段标题（行首 `<字段>:`）。 */
function h3HasSection(prompt, section) {
  return new RegExp(`(^|\\n)\\s*${section}\\s*:`, 'm').test(prompt)
}

/**
 * 质检门前置读提示词库：`prompt_node` + `tier` → 本档 prompt。
 * 读不到就返回空串（门放行，交给 execute 显式报错，避免把「节点丢了」误报成结构化缺失）。
 */
async function readPromptBankPromptForGate(ctx, exec, args) {
  try {
    const sid = args.sessionId || exec?.agent?.id
    const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
    const project = await loadProject(root, sid)
    const node = findPromptBankNode(project, args.prompt_node)
    if (!node) return ''
    const tier = tierFromArgs(args) || DEFAULT_TIER
    return resolvePromptForTier(parsePromptBank(node.content), tier).prompt || ''
  } catch {
    return ''
  }
}

/**
 * 门内解析本次调用生效的提示词契约。
 * 项目声明从「项目配置」（settings.video.promptContract）读，由 gates.json 的 h3.contract 写入。
 */
async function resolveContractForGate(ctx, exec, args, capability, manifest, loadedProject) {
  let settings = null
  if (loadedProject) {
    settings = loadedProject.settings || null
  } else {
    try {
      const sid = args.sessionId || exec?.agent?.id
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      settings = project?.settings || null
    } catch {
      settings = null
    }
  }
  // 逐次覆盖已收进项目配置（v1.23）：门只按项目声明 + 形状兜底解析
  return resolvePromptContract({
    capability,
    manifest,
    settings,
  })
}

/**
 * 门声明的「首次采纳确认」前置检查（tools/pre-execute，prepend）。
 *
 * 为什么单独一个监听器：它不属于任何一道**策略门**——它管的是「这份声明有没有人看过」。
 * 设计决策（docs/skill-gate-manifest-design.md §8.2）：采纳来自 skill 的 gates.json 时
 * `confirmed=false`，首个生成请求被拒一次，引导 agent 先问用户、再写 `gatesConfirmed=true`。
 * 插件不自己弹选项卡（`ask_user_question` 是 agent 的工具），只把未确认变成硬前置。
 *
 * 全关不二次确认（决策 3）——采纳时已打警告。
 */
const GATE_CONFIRM_TOOLS = new Set(['comfy_generate_video', 'comfy_generate_image', 'comfy_render', 'video_concat'])
function makeGateAdoptionListener(ctx) {
  return async function gateAdoptionListener(exec, next) {
    try {
      if (!exec?.arguments || !GATE_CONFIRM_TOOLS.has(exec.name)) return next()
      const args = exec.arguments
      const sid = args.sessionId || exec?.agent?.id
      if (!sid) return next()
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      const plan = resolveGatePlan(project)
      if (!plan.sources.length || plan.confirmed === true) return next()
      // 纯加严（或与 flow 默认等价）不需要人工确认：只有「关掉默认开启的门」才拦
      if (!plan.needsConfirm) return next()
      const onIds = GATE_IDS.filter((id) => plan.resolved[id] === true)
      const offIds = GATE_IDS.filter((id) => plan.resolved[id] === false)
      const srcLabel = plan.sources.map((x) => x.id).join(' + ') || '声明'
      return {
        kind: 'deny',
        reason: `本项目的门策略合并自 ${srcLabel}，**还没有人确认过**：`
          + `开 ${onIds.length} 道（${onIds.join(' / ') || '无'}）、关 ${offIds.length} 道（${offIds.join(' / ') || '无'}）。`
          + `理由：${plan.reason || '（声明未写 reason）'}。`
          + `（多份 skill 声明冲突时按「严格」合并：任一声明要开就开；你在项目配置卡里也能手动改。）`
          + `请先用 ask_user_question 把这份「开/关清单 + 理由」给用户确认；用户同意后调用 `
          + `canvas_set_state(gatesConfirmed=true) 再重试本步。`
          + `（不想用这份声明就 canvas_set_state(gatePlan={schemaVersion:1, gates:{…}, reason:'…'}) 另写，或用 gateOverrides 手动关掉。）`,
      }
    } catch {
      return next()
    }
  }
}

/**
 * 构造 tools/pre-execute 监听器：只拦 H3 系工作流的视频生成；校验结构化字段，
 * 缺失则 deny 引导（防死循环上限后降级放行）。任何异常都放行（不阻塞生成）。
 */
function makeH3PromptGateListener(ctx) {
  return async function h3PromptGateListener(exec, next) {
    try {
      if (!exec?.arguments) return next()
      if (!H3_PROMPT_GATE) return next()
      const name = exec.name
      const args = exec.arguments
      // 定位 capability
      let capability = null
      if (name === 'comfy_generate_video') {
        capability = (args.type && VIDEO_SHAPES[args.type]?.capability) || (args.first_frame_node || args.last_frame_node ? 'video.image2video' : 'video.reference2video')
      } else if (name === 'comfy_render' && typeof args.capability === 'string') {
        capability = args.capability
      } else {
        return next()
      }
      if (!capability || !String(capability).startsWith('video.')) return next()
      // 走统一入口（阶段 1 仍是常量决定；下一期由 skill 声明决定）
      let h3Project = null
      try {
        const h3sid = args.sessionId || exec?.agent?.id
        const { root: h3root } = resolveSessionRoot(ctx, h3sid, args.workspaceId, exec)
        h3Project = await loadProject(h3root, h3sid)
      } catch { h3Project = null }
      if (h3Project && !gateEnabled(h3Project, 'h3')) return next()
      let prompt = typeof args.prompt === 'string' ? args.prompt : ''
      // 分档提示词库：prompt 省略时按 tier 从 prompt_node 读取（与 runRender 同一套回退规则）
      if (!prompt.trim() && args.prompt_node) prompt = await readPromptBankPromptForGate(ctx, exec, args)
      if (!prompt.trim()) return next()
      // 显式回退通道：skill 失败回退时在 prompt 首行加 [PROMPT_FALLBACK]，质检门放行
      // （结构化重写质量倒退 → 该镜回退自由格式时使用，避免被误拦）。
      if (/^\s*\[PROMPT_FALLBACK\]/.test(prompt)) return next()
      // 解析工作流 id（显式 workflow > preferred > 任意清单）；解析失败放行
      let manifest
      try {
        manifest = resolveManifest(getRegistry(), capability, typeof args.workflow === 'string' ? args.workflow : undefined)
      } catch {
        return next()
      }
      if (!manifest || typeof manifest.id !== 'string' || !manifest.id.startsWith(H3_WORKFLOW_PREFIX)) return next()
      // 结构校验：契约由「调用参数 > 项目设置 > 清单声明 > 形状兜底」解析，
      // 不再由 capability 直接决定（视频形状与提示词契约是两个独立维度）。
      const contract = await resolveContractForGate(ctx, exec, args, capability, manifest, h3Project)
      if (contract.unknown) {
        // 契约 id 拼错：不静默当 free 放行，明确报错让调用方修正
        return {
          kind: 'deny',
          reason: `未知的提示词契约 id「${contract.id}」。可用内置契约：${Object.keys(BUILTIN_PROMPT_CONTRACTS).join(' / ')}；`
            + '也可以传 { requiredSections: [...] } 内联声明。',
        }
      }
      const missing = missingSections(prompt, contract)
      if (missingAlignment(prompt, contract)) {
        missing.unshift('对齐指令（For the target video… / How the reference pictures align…）')
      }
      if (missing.length === 0) {
        h3GateDenies.delete(exec.agent?.id || 'unknown')
        return next()
      }
      // 防死循环：连续 deny 超上限 → 降级放行
      const key = exec.agent?.id || 'unknown'
      const denies = (h3GateDenies.get(key) || 0) + 1
      h3GateDenies.set(key, denies)
      if (denies > H3_GATE_MAX_DENIES) return next()
      // 拒绝文案不再点名具体 skill：契约与修法由调用方自己的 skill 决定
      return {
        kind: 'deny',
        reason: `提示词契约校验未通过（契约 ${contract.id}，来源 ${contract.source}），缺失：${missing.join(' / ')}。`
          + `本契约要求的段：${contract.requiredSections.join(' / ') || '（无）'}。`
          + '按你所用 skill 的规范补齐这些段后重试；'
          + '若该 skill 的写法与当前契约不同，在项目里声明 promptContract（canvas_set_state）或本次调用传 prompt_contract 覆盖。',
      }
    } catch {
      return next()
    }
  }
}

// ---------------------------------------------------------------------------
// 短剧制片门（production gate，tools/pre-execute）
//
// 为什么要有：planGate / shotGate 都在**画布层**，没人读 series/production-state.json，
// 于是「阶段还没到就开渲」「G-P 方案卡没批准就烧 GPU」「library 模式资产没锁定」这些
// 系列层违规，代码完全看不见（L3 才暴露）。本门只在 workspace 里存在
// `series/production-state.json` 时激活，单片流程零影响。
//
// 它验的是**留痕**（state 里写了什么），不是「人真的点过头」——真实性由会话审计补。
// 任何读取/解析异常一律放行（不许把缺文件当成违规）。
const PRODUCTION_GATE_MAX_DENIES = 2
const PRODUCTION_GATE_STAGES = ['shotlist', 'clips', 'final', 'delivered']
const productionGateDenies = new Map()

function readJsonSafe(abs) {
  try { return JSON.parse(readFileSync(abs, 'utf8')) } catch { return null }
}

function packageJsonOf(md) {
  const m = String(md || '').match(/```json\n([\s\S]*?)\n```/)
  if (!m) return null
  try { return JSON.parse(m[1]) } catch { return null }
}

/**
 * 构造 tools/pre-execute 监听器：视频生成前校验系列层前置条件。
 * 检查项：stage / G-P 批准 / 包与剧本版本一致 / library 模式资产锁定与 ref 来源。
 */
function makeProductionGateListener(ctx) {
  return async function productionGateListener(exec, next) {
    try {
      if (String(process.env.DSH_SVS_PRODUCTION_GATE || '').toLowerCase() === 'off') return next()
      if (!exec?.arguments) return next()
      const name = exec.name
      const args = exec.arguments
      const isGenerate = name === 'comfy_generate_video'
        || (name === 'comfy_render' && typeof args.capability === 'string'
          && args.capability.startsWith('video.')
          && args.capability !== 'video.upscale'
          && args.capability !== 'video.interpolate'
          && args.capability !== 'video.regenerate')
      if (!isGenerate) return next()
      const sid = args.sessionId || exec?.agent?.id
      if (!sid) return next()
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const projectForProfile = await loadProject(root, sid)
      if (!gateEnabled(projectForProfile, 'production')) return next()
      const statePath = join(root, 'series', 'production-state.json')
      if (!existsSync(statePath)) return next()
      const state = readJsonSafe(statePath)
      if (!state || typeof state !== 'object') return next()

      const eps = state.episodes || {}
      const epId = state.currentEpisode
        || String(state.next || '').split('/')[0]
        || Object.keys(eps)[0]
      const ep = eps[epId]
      if (!ep) return next()

      const issues = []
      // ① 阶段：没过方案卡（G-P）就不该出片
      if (!PRODUCTION_GATE_STAGES.includes(String(ep.stage || ''))) {
        issues.push(`本集 stage=${ep.stage || '?'}：还没过方案卡（G-P）就开渲；先「方案卡批准 → stage=shotlist」`)
      }
      // ② G-P 批准留痕
      const pkgGate = ep.gate?.package?.status
      if (pkgGate !== 'approved') {
        issues.push(`方案卡（G-P）未批准：state.episodes.${epId}.gate.package.status=${pkgGate || 'missing'}（批准后写 approved 再渲）`)
      }
      // ③ 包 / 剧本版本一致（改台词不重建包 = 版本对不上）
      const pkgRel = String(ep.package || `series/episodes/${epId}/package.md`)
      const pkgPath = join(root, ...pkgRel.split('/'))
      const pkg = existsSync(pkgPath) ? packageJsonOf(readFileSync(pkgPath, 'utf8')) : null
      if (pkg?.episode) {
        if (Number(pkg.episode.packageVersion) !== Number(ep.packageVersion)) {
          issues.push(`集制作包版本不一致：package=${pkg.episode.packageVersion} / state=${ep.packageVersion}（改包后回写 state）`)
        }
        if (Number(pkg.episode.scriptVersion) !== Number(ep.scriptVersion)) {
          issues.push(`剧本版本不一致：package=${pkg.episode.scriptVersion} / state=${ep.scriptVersion}（改台词必须重建包并同步版本）`)
        }
      }
      // ④ library 模式：资产必须锁定，参考图必须来自资产库
      if (pkg?.params?.assetMode === 'library') {
        const assets = state.assets || {}
        for (const [kind, list] of [['characters', assets.characters], ['scenes', assets.scenes], ['voices', assets.voices]]) {
          if (!Array.isArray(list) || list.length === 0) {
            issues.push(`assetMode=library 但 assets.${kind} 为空：阶段 C（G-A）没做完`)
          } else if (list.some((x) => !['locked', 'deprecated'].includes(String(x.status || '')))) {
            issues.push(`assetMode=library 但 assets.${kind} 有未锁定条目（status≠locked）`)
          }
        }
        const refIds = Array.isArray(args.ref_nodes) ? args.ref_nodes : []
        if (refIds.length) {
          const project = await loadProject(root, sid)
          const loose = refIds.filter((id) => {
            const n = (project?.nodes || []).find((x) => x.id === id)
            return n && !n.params?.assetId
          })
          if (loose.length) issues.push(`library 模式下参考图必须是资产库物化的节点（缺 params.assetId）：${loose.join('、')}`)
        }
      }

      if (!issues.length) {
        productionGateDenies.delete(exec.agent?.id || 'unknown')
        return next()
      }
      const key = exec.agent?.id || 'unknown'
      const denies = (productionGateDenies.get(key) || 0) + 1
      productionGateDenies.set(key, denies)
      if (denies > PRODUCTION_GATE_MAX_DENIES) return next()
      return {
        kind: 'deny',
        reason: `制片门未通过：${issues.join('；')}。先补 state / 重建包，再渲（连续 ${PRODUCTION_GATE_MAX_DENIES} 次后降级放行；DSH_SVS_PRODUCTION_GATE=off 可关）。`,
      }
    } catch {
      return next()
    }
  }
}

// 镜头表一致性门（plan gate，tools/pre-execute）
// ---------------------------------------------------------------------------
// 机制：视频生成前，按标题里的 Sxx 在画布「七列镜头表」里找到该行，核对
//   · prompt ↔ 表：台词 / 字幕逐字（dialogue 镜）、时长 vs 表时长；
//   · 参数 ↔ 表：声线参考 vs audio_ref_nodes、画幅比例 vs 项目 aspectRatio；
//   · 参考图：不校验角色卡版本（fast + 三视图放行，形态由门 3 抽帧自检）。
// 不一致 → deny 并列出差异；同一 agent 连续 deny ≥ PLAN_GATE_MAX_DENIES 次后降级放行（防死循环）。
// 不参与：转场镜（标题含「转场」/「→」）、锚点式重渲（标题含「锚点」）、试镜片段、
// 无 Sxx 标题、画布没有可解析的镜头表（老项目平滑接入）。
const PLAN_GATE = true
const PLAN_GATE_MAX_DENIES = 2
const PLAN_GATE_SEC_TOLERANCE = 1.0
// 3%：容忍 fast 档 832×480 / 480×832 与 16:9 / 9:16 的 snap 误差（2.5%），仍能拦住竖横混用。
const PLAN_GATE_RATIO_TOLERANCE = 0.03
const PLAN_GATE_FIELDS = ['模式', '对白', '口型', '声线参考', '音效', 'BGM', '画面文案', '字幕', '表演备注']
const planGateDenies = new Map() // agentId -> 连续 deny 次数

/** `<br>` → 换行，去掉首尾空白（表格单元格里的富文本）。 */
function normalizeCellText(value) {
  return String(value == null ? '' : value).replace(/<br\s*\/?>/gi, '\n').trim()
}

/** 台词 / 字幕比对用：去空白、去引号与标点、忽略大小写（只比文字本身）。 */
function normForMatch(value) {
  return String(value == null ? '' : value)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\s+/g, '')
    .replace(/[“”"'‘’「」『』《》〈〉（）()【】\[\]，。！？、；：,.!?;:—–\-…·]/g, '')
    .toLowerCase()
}

/** 从表格「对白」子字段里抽出真正要说出口的台词（引号优先，其次去说话人前缀/时间备注）。 */
function cleanPlanDialogue(raw) {
  let s = String(raw == null ? '' : raw).replace(/<br\s*\/?>/gi, ' ').replace(/<\/?d>/gi, '').trim()
  const quotes = [...s.matchAll(/[“"「『]([^”"」』]{1,200})[”"」』]/g)].map((m) => m[1]).filter(Boolean)
  if (quotes.length) {
    s = quotes.join(' ')
  } else {
    // 剥**每一处**说话人前缀，不只第一个：一格里常写 `甲：… / 乙：…`，
    // 而 H3 契约禁止 prompt 出现角色名 —— 留着人名会让「逐字」永远无法满足。
    s = s.replace(/(^|[\s/、；;，,])\s*[^:：\s/、；;，,]{1,24}[:：]\s*/g, '$1')
  }
  // 单元格里的 `/` `|` `／` 是**分句/分人分隔符**，不是台词内容；
  // 不归一掉会让逐字对账要求 prompt 里出现 `A / B` 这种写法，永远对不上。
  return s.replace(/[（(][^）)]{0,60}[）)]/g, ' ')
    .replace(/[／|]/g, ' ')
    .replace(/\s*\/\s*/g, ' ')
    .replace(/\s+/g, ' ').trim()
}

/**
 * 把要逐字对账的文本切成**可独立出现的短句**。
 *
 * 为什么不能整段匹配：prompt 里每句台词各自在一个 `<d>` 块里，句与句之间被
 * `</d> … <d>[Chinese]` 隔开，整段连续子串根本不会出现。按句切、逐句查，
 * 才是「台词逐字进 <d> 块」这条规则的真正含义。
 */
function dialogueSegments(text) {
  return String(text || '')
    .split(/[。！？!?；;…\n]+/)
    .map((x) => x.trim().replace(/[，,、：:]+$/, '').trim())
    .filter((x) => x.length >= 2)
}

/** 逐句检查：返回 prompt 里**缺失**的句子。 */
function missingDialogueSegments(promptNorm, requiredText) {
  return dialogueSegments(requiredText).filter((seg) => !promptNorm.includes(normForMatch(seg)))
}

/**
 * 从「对白」单元格取**可以逐字对账**的台词。
 *
 * 只对能无歧义解析的内容较真：单元格写的是人读备注（`无语（本镜只保留表演…）`、
 * `成片统一叠加`）时，不能把它当成「必须出现在 prompt 里的台词」——否则门会
 * 逼着 agent 把备注塞进提示词（真实会话里就这么发生过）。
 *
 * @returns {{ text: string, checkable: boolean, reason: string }}
 */
function planDialogueForCheck(raw) {
  const cleaned = cleanPlanDialogue(raw)
  if (!cleaned) return { text: '', checkable: false, reason: '空' }
  if (/^(无台词|无语|无对白|无|none|n\/a|na|—|-)$/i.test(cleaned)) {
    return { text: '', checkable: false, reason: '标注为无台词' }
  }
  // 制作备注型：说的是「这一镜怎么处理声音/字幕」，不是要说出口的台词
  if (/统一叠加|留到成片|后期(?:统一)?(?:加|叠|做)|不在画面里写/.test(cleaned)) {
    return { text: '', checkable: false, reason: '备注型内容' }
  }
  return { text: cleaned, checkable: true, reason: '' }
}

/** 从「S01 / 5s」里取时长（秒）；也接受帧数写法（如 124f）。 */
function parsePlanDuration(cell, fps = 24) {
  const s = normalizeCellText(cell)
  let m = s.match(/(\d+(?:\.\d+)?)\s*(?:s|秒|sec(?:onds?)?)(?![a-z])/i)
  if (m) return Number(m[1])
  m = s.match(/(\d+)\s*f(?:rames?)?(?![a-z])/i)
  if (m) return Number(m[1]) / fps
  return null
}

/** 表格行里的 `镜头描述` 首行 `剧本依据: B01, B03a` → beat 编号。 */
function extractBeatIds(text) {
  return [...String(text == null ? '' : text).matchAll(/(?:^|[^A-Za-z0-9])B(\d{1,3})([a-z])?(?![0-9])/gi)]
    .map((m) => 'B' + m[1].padStart(2, '0') + (m[2] ? m[2].toUpperCase() : ''))
}

/** 标题 / 表格里的镜头号：S01 / S01a。 */
/**
 * 镜号的**规范化**（不是格式约束）。
 *
 * 设计立场：**怎么命名由 skill 决定，门不决定命名。** 所以这里既不校验格式、
 * 也不假设前缀——任意字符串都可以是镜号（`S03` / `E01-10` / `镜头-12` / `A1`）。
 * 唯一做的事是把「同一镜的两种写法」归一（`S3` → `S03`，仅对 S+数字 这种既有习惯生效），
 * 以及去掉时长后缀（`S03 / 5s` → `S03`）。
 */
function normalizeShotId(raw) {
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return ''
  const m = s.match(/^S(\d{1,3})([A-Za-z])?$/i)
  return m ? 'S' + m[1].padStart(2, '0') + (m[2] ? m[2].toUpperCase() : '') : s
}

/** 镜头表「镜头编号」单元格 → 镜号（去掉 `/ 5s` 这类时长后缀，其余原样保留）。 */
function shotIdFromCell(cell) {
  return normalizeShotId(String(cell == null ? '' : cell).split('/')[0])
}

/**
 * 从自由文本里认 Sxx（**兼容路径，不是规则**）。
 * 老 skill 习惯把镜号写进标题；保留它只为不打断既有项目。
 * 新流程应当显式传 `shot_id`，或让标题里直接包含镜头表里的镜号。
 */
function shotIdFromText(text) {
  const m = String(text == null ? '' : text).match(/(?:^|[^A-Za-z0-9])S(\d{1,3})([A-Za-z])?(?![0-9])/i)
  return m ? 'S' + m[1].padStart(2, '0') + (m[2] ? m[2].toUpperCase() : '') : ''
}

/**
 * 解析「这次生成属于镜头表里的哪一镜」。三条来源，按可靠度递减：
 *   1. 显式 `-shot_id`（工具参数）→ 最可靠，命名完全由 skill 决定
 *   2. 镜头表里某个镜号**出现在标题里**（任意格式都成立，门不假设命名）
 *   3. 兼容：标题里的 Sxx（老 skill 习惯）
 * 三者都取不到 → 返回 ''，调用方按「无镜号」放行（试镜片段 / 单条生成）。
 *
 * @param {{ title?: string, explicit?: string, plan?: { shots: Array<{shotId: string}> } }} p
 */
function resolveShotId({ title, explicit, plan } = {}) {
  const exp = normalizeShotId(explicit)
  if (exp) return exp
  const ids = (plan?.shots || []).map((x) => x.shotId).filter(Boolean)
  if (ids.length) {
    const t = String(title || '')
    // 长的先匹配，避免 'S1' 抢走 'S10'
    const hit = [...ids].sort((a, b) => b.length - a.length).find((id) => t.includes(id))
    if (hit) return hit
  }
  return shotIdFromText(title)
}

/** 视频节点自己记的镜号（显式字段优先，其次兼容标题）。 */
function shotIdOfNode(node) {
  return normalizeShotId(node?.params?.shotId) || shotIdFromText(node?.title)
}

/** 给抽帧节点记来源（spaceGate 靠它判断帧是否出自上一镜）。 */
function annotateFrameProvenance(project, frameId, sourceVideo, frameIndex) {
  const frame = (project?.nodes || []).find((n) => n.id === frameId)
  if (!frame || !sourceVideo?.id) return null
  frame.params = {
    ...(frame.params || {}),
    sourceVideo: sourceVideo.id,
    frameIndex: frameIndex === undefined || frameIndex === null ? -1 : frameIndex,
    shotId: shotIdFromText(sourceVideo.title),
  }
  return frame
}

/** 拆 markdown 表格行（容忍首尾竖线）。 */
function splitMarkdownRow(line) {
  let s = String(line == null ? '' : line).trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) s = s.slice(0, -1)
  return s.split('|').map((c) => c.trim())
}

/** 解析「音频与对白轨」单元格里的 `键: 值` 子字段（按换行 / 分号切，支持多行值）。 */
function parsePlanSubfields(cell) {
  const text = normalizeCellText(cell)
  const out = {}
  const label = `(?:${PLAN_GATE_FIELDS.join('|')})`
  const parts = text
    .split(new RegExp(`\\n|(?=[;；]\\s*${label}\\s*[:：])`))
    .map((s) => s.replace(/^[;；]\s*/, '').trim())
    .filter(Boolean)
  let current = ''
  for (const part of parts) {
    const m = part.match(new RegExp(`^(${PLAN_GATE_FIELDS.join('|')})\\s*[:：]\\s*([\\s\\S]*)$`))
    if (m) { current = m[1]; out[current] = m[2].replace(/[;；]\s*$/, '').trim() }
    else if (current) out[current] += '\n' + part.replace(/[;；]\s*$/, '')
  }
  return out
}

/** 一张卡片的可见清单（来自「空间地理卡」）：{ label, visible:Set, invisible:Set }。 */
function parseGeographyCard(text, max = 40000) {
  const src = String(text == null ? '' : text).slice(0, max)
  const landmarks = new Map()
  const cards = new Map()
  let axis = ''
  for (const line of src.split('\n')) {
    const lm = line.match(/^\s*-\s*`([^`]+)`\s*(?:→|->)\s*([A-Za-z-]+)/)
    if (lm) landmarks.set(lm[1].trim(), lm[2].trim())
    const cm = line.match(/^\s*-\s*`([0-9a-f]{6,})`\s*=\s*([^（(]+)[（(]\s*可见[：:]\s*([^；;）)]*)/i)
    if (cm) {
      const visible = new Set(String(cm[3]).split(/[、,，]/).map((x) => x.trim()).filter(Boolean))
      const inv = line.match(/不可见[：:]\s*([^）)]*)/)
      const invisible = new Set(inv ? String(inv[1]).split(/[、,，]/).map((x) => x.trim()).filter(Boolean) : [])
      cards.set(cm[1], { label: cm[2].trim(), visible, invisible })
    }
    const am = line.match(/轴线[：:]\s*(.+)/)
    if (am) axis = am[1].trim()
  }
  return { landmarks, cards, axis }
}

/** 「空间地理卡」节点：标题含「空间地理卡」的文本节点。 */
function findGeographyCard(project) {
  return (project?.nodes || []).find((n) => n?.kind === 'text' && /空间地理卡/.test(String(n.title || ''))) || null
}

/** 从「参考锚点」单元格读 P0 字段：固定地标 / 可见墙 / 画外墙 / 屏幕左 / 屏幕右 / 绑定。 */
function parseShotGeometry(cell) {
  const text = normalizeCellText(cell)
  const fields = {}
  // 与 parsePlanSubfields 同思路：按 ；分段，再按「字段：值」切，允许值里带括号逗号
  for (const part of text.split(/[；;]/).map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^([^：:]{1,16})[：:]\s*([\s\S]*)$/)
    if (!m) continue
    const key = m[1].trim()
    if (['固定地标', '可见墙', '画外墙', '屏幕左', '屏幕右', '绑定', '人物位置（机位视角）'].includes(key)) {
      fields[key] = m[2].trim()
    }
  }
  // 地标名：只按括号外的 、/，切；去掉括号里的画面位置说明与反引号
  const parts = []
  let buf = ''
  let depth = 0
  for (const ch of String(fields['固定地标'] || '')) {
    if (ch === '（' || ch === '(') depth++
    else if (ch === '）' || ch === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && /[、,，]/.test(ch)) { if (buf.trim()) parts.push(buf.trim()); buf = '' }
    else buf += ch
  }
  if (buf.trim()) parts.push(buf.trim())
  const landmarks = parts.map((x) => x.replace(/[（(].*$/, '').replace(/^`|`$/g, '').trim()).filter(Boolean)
  const compass = (v) => [...String(v || '').matchAll(/(?:^|[^A-Za-z])([NSEW])(?=[（(、,，;；\s]|$)/g)].map((m) => m[1])
  const sceneIds = [...String(fields['绑定'] || '').matchAll(/scene:([0-9a-f-]{6,})/gi)].map((m) => m[1])
  return {
    landmarks,
    visible: compass(fields['可见墙']),
    behind: compass(fields['画外墙']),
    screenLeft: compass(fields['屏幕左']),
    screenRight: compass(fields['屏幕右']),
    sceneIds,
    declared: !!(fields['可见墙'] || fields['画外墙'] || fields['屏幕左'] || fields['屏幕右']),
  }
}

/** 地理审计（纯函数，门与脚本共用）：返回 { issues:[{level,shotId,code,message}] }。 */
function auditGeography(project, plan) {
  const issues = []
  const card = findGeographyCard(project)
  const parsed = card ? parseGeographyCard(card.content) : { landmarks: new Map(), cards: new Map(), axis: '' }
  const usedCards = new Set()
  for (const shot of plan.shots) {
    const geo = shot.geo || {}
    if (!geo.declared) {
      issues.push({ level: 'fail', shotId: shot.shotId, code: 'missing-wall-fields', message: `${shot.shotId} 缺少 P0 墙位字段（可见墙 / 画外墙 / 屏幕左右）` })
    } else {
      for (const f of ['可见墙', '画外墙', '屏幕左', '屏幕右']) {
        // parseShotGeometry 已把四个字段翻成数组；空数组 = 没写
        const arrName = { 可见墙: 'visible', 画外墙: 'behind', 屏幕左: 'screenLeft', 屏幕右: 'screenRight' }[f]
        if (!(geo[arrName] || []).length) {
          issues.push({ level: 'fail', shotId: shot.shotId, code: 'missing-wall-field', message: `${shot.shotId} 缺少墙位字段 \`${f}\`` })
        }
      }
    }
    for (const id of geo.sceneIds || []) usedCards.add(id)
    if ((geo.sceneIds || []).length > 1) {
      issues.push({ level: 'warn', shotId: shot.shotId, code: 'multi-scene-card', message: `${shot.shotId} 绑定了多张场景卡：${geo.sceneIds.join(', ')}` })
    }
    if (!card) continue
    for (const lm of geo.landmarks || []) {
      if (!parsed.landmarks.has(lm)) {
        issues.push({ level: 'warn', shotId: shot.shotId, code: 'landmark-not-in-card', message: `${shot.shotId} 固定地标 \`${lm}\` 不在空间地理卡地标清单里` })
        continue
      }
      const sceneId = (geo.sceneIds || [])[0]
      if (!sceneId) continue
      const key = [...parsed.cards.keys()].find((k) => sceneId.startsWith(k))
      if (!key) continue
      const inv = parsed.cards.get(key)
      if (inv.invisible.has(lm)) {
        issues.push({ level: 'fail', shotId: shot.shotId, code: 'landmark-invisible', message: `${shot.shotId} 固定地标 \`${lm}\` 被场景卡 ${key.slice(0, 8)} 标记为不可见` })
      } else if (!inv.visible.has(lm)) {
        issues.push({ level: 'fail', shotId: shot.shotId, code: 'landmark-not-visible', message: `${shot.shotId} 固定地标 \`${lm}\` 不在场景卡 ${key.slice(0, 8)} 的可见清单（画面可能没有它）` })
      }
    }
  }
  if (usedCards.size > 1) {
    issues.push({ level: 'warn', shotId: '', code: 'multi-scene-card-scene', message: `同场使用了 ${usedCards.size} 张场景卡（${[...usedCards].map((x) => x.slice(0, 8)).join(', ')}）；P0 要求 1 张 master 或显式登记多角度` })
  }
  for (let i = 1; i < plan.shots.length; i++) {
    const a = plan.shots[i - 1]
    const b = plan.shots[i]
    const av = new Set(a.geo?.visible || [])
    const ab = new Set(a.geo?.behind || [])
    const bv = new Set(b.geo?.visible || [])
    const bb = new Set(b.geo?.behind || [])
    const swap = [...av].some((w) => bb.has(w)) || [...ab].some((w) => bv.has(w))
    if (swap && !/HARD\s*CUT\s*[—-]\s*视角重置/i.test(String(a.continuityIntent || '') + ' ' + String(b.continuityIntent || ''))) {
      issues.push({ level: 'warn', shotId: b.shotId, code: 'wall-swap-without-reset', message: `${a.shotId}→${b.shotId} 墙位互换（可见/画外对调），但未写 \`HARD CUT — 视角重置\`` })
    }
  }
  return { issues, usedCards: [...usedCards], hasCard: !!card }
}

/**
 * 解析七列镜头表（markdown 表格或带表格的文本节点内容）：
 * 按表头定位列（镜头编号 / 镜头描述 / 音频与对白轨 / 可选剧本依据），逐行产出结构化镜头。
 * 解析不出表头 → null（门直接放行，老项目不受影响）。
 */
/**
 * 这次调用是否在写「七列镜头表」——批准门的判据。
 * v1.21 起写入入口统一成 `canvas_put`（参数是 nodes 数组），旧的 canvas_write_node 保留兼容。
 */
function writesShotTable(name, args) {
  if (name === 'canvas_put') {
    const list = Array.isArray(args?.nodes) ? args.nodes : []
    return list.some((n) => n?.kind === 'table' && typeof n.content === 'string' && parseShotTableContent(n.content))
  }
  if (name === 'canvas_write_node') {
    return args?.kind === 'table' && typeof args.content === 'string' && parseShotTableContent(args.content)
  }
  return false
}

function parseShotTableContent(content) {
  const lines = String(content == null ? '' : content).replace(/\r\n?/g, '\n').split('\n')
  const headerIdx = lines.findIndex((l) => l.includes('|') && /镜头编号/.test(l) && /音频与对白轨/.test(l))
  if (headerIdx < 0) return null
  const headers = splitMarkdownRow(lines[headerIdx])
  const col = (kw) => headers.findIndex((h) => h.includes(kw))
  const idx = { shot: col('镜头编号'), desc: col('镜头描述'), audio: col('音频与对白轨'), beats: col('剧本依据'), continuity: headers.findIndex((h) => /^续接/.test(h)), ref: col('参考锚点') }
  if (idx.shot < 0 || idx.audio < 0) return null
  const shots = []
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line.includes('|')) continue
    const cells = splitMarkdownRow(line)
    if (!cells.some((c) => c && !/^:?-{2,}:?$/.test(c))) continue
    // 镜号 = 单元格原文（去时长后缀）。**不校验格式**——命名是 skill 的事；
    // 只跳过明显不是镜号的行（空、纯分隔符）。
    const shotId = shotIdFromCell(cells[idx.shot])
    if (!shotId || /^:?-{2,}:?$/.test(shotId)) continue
    const audio = parsePlanSubfields(cells[idx.audio])
    const desc = idx.desc >= 0 ? normalizeCellText(cells[idx.desc]) : ''
    let beats = idx.beats >= 0 ? extractBeatIds(cells[idx.beats]) : []
    if (!beats.length) {
      const m = desc.match(/剧本依据\s*[:：]\s*([^\n]*)/)
      if (m) beats = extractBeatIds(m[1])
    }
    const modeRaw = String(audio['模式'] || '')
    const mode = /dialogue/i.test(modeRaw) ? 'dialogue'
      : /silent/i.test(modeRaw) ? 'silent'
        : (audio['对白'] ? 'dialogue' : '')
    // P0 地理标注（可见墙 / 画外墙 / 屏幕左右 / 绑定场景卡），写进「参考锚点」单元格；
    // 缺省为空，老表不受影响，由 geography 门决定是否校验。
    const refCell = idx.ref >= 0 ? cells[idx.ref] : ''
    const geo = parseShotGeometry(refCell)
    const dlg = planDialogueForCheck(audio['对白'] || '')
    const subCheck = planDialogueForCheck(audio['字幕'] || '')
    shots.push({
      shotId,
      durationSec: parsePlanDuration(cells[idx.shot]),
      mode,
      geo,
      continuityIntent: idx.continuity >= 0 ? normalizeCellText(cells[idx.continuity]) : '',
      // 台词/字幕只在**能无歧义解析**时才参与逐字对账（见 planDialogueForCheck）：
      // 单元格写的是人读备注（「无语（…）」「成片统一叠加」）时跳过，而不是逼 agent 把备注塞进 prompt。
      dialogue: dlg.text,
      dialogueCheckable: dlg.checkable,
      subtitle: String(audio['字幕'] || '').trim(),
      subtitleCheckable: subCheck.checkable,
      voiceRef: String(audio['声线参考'] || '').trim(),
      beats,
    })
  }
  return shots.length ? { headers, shots } : null
}

/** 画布上最后一份可解析的镜头表（按 order；同名多份时取最新）。 */
function findShotPlan(project) {
  const candidates = []
  for (const node of project?.nodes || []) {
    if (node?.kind !== 'table' || typeof node.content !== 'string') continue
    const parsed = parseShotTableContent(node.content)
    if (parsed) candidates.push({ node, ...parsed })
  }
  if (!candidates.length) return null
  candidates.sort((a, b) => (Number(a.node.order) || 0) - (Number(b.node.order) || 0))
  return candidates[candidates.length - 1]
}

/** 画布宽高比（"9:16" / "16:9" / "1:1"）→ 数值；解析不出返回 null。 */
function parseAspectRatio(text) {
  const m = String(text == null ? '' : text).match(/(\d+(?:\.\d+)?)\s*[:：/x×]\s*(\d+(?:\.\d+)?)/)
  if (!m) return null
  const a = Number(m[1])
  const b = Number(m[2])
  return a > 0 && b > 0 ? a / b : null
}

/** 声线参考是否等于「没有」。 */
/**
 * 「这个字段等于没填」的判定。
 *
 * 要容忍括号注释：真实会话里表格单元格写成 `none（text-only，不锁声线）`，
 * 旧实现只认精确的 `none`，于是把它当成「有真声线参考」→ 误拒。
 * 这与 cleanPlanDialogue 的处理保持一致（它本来就会剥括号）。
 */
function isNoneRef(value) {
  const s = String(value == null ? '' : value)
    .replace(/[（(][^）)]{0,60}[）)]/g, ' ')
    .trim()
  return !s || /^(none|n\/a|na|无|无台词|无语|—|-)$/i.test(s)
}

// ---------------------------------------------------------------------------
// 地理门（geography gate，tools/pre-execute）
//
// P0 的「墙位/地标可见性」从纪律变成代码门（2026-11-19）：
// - 镜头表「参考锚点」单元格里写 `可见墙 / 画外墙 / 屏幕左 / 屏幕右`（P0 字段）；
// - 画布上的「空间地理卡」登记场景卡的可见地标清单；
// - 生成 Sxx 视频前校验：P0 字段齐全；`固定地标` 在地理卡清单里；
//   该地标在本镜绑定场景卡的「可见」清单里（被标不可见 → 直接拦）。
//
// 只在项目设置 `geographyGate=on` 时启用（缺省 off，历史项目零回归）；
// 与 plan gate 一样：连续 deny >= 2 后降级放行，防死循环；门自身异常一律放行。
const GEOGRAPHY_GATE_MAX_DENIES = 2
const geographyGateDenies = new Map()

/** 地理门开关（缺省 off）。v1.22：走 resolveGatePlan，不再读 settings.geographyGate 老字段。 */
function geographyGateOn(settings) {
  if (settings?.geographyGate === true || settings?.geographyGate === 'true') return true
  return Boolean(resolveGatePlan({ settings }).resolved.geography)
}

/** 构造 tools/pre-execute 监听器：视频生成前做墙位 / 地标可见性校验。 */
function makeGeographyGateListener(ctx) {
  return async function geographyGateListener(exec, next) {
    try {
      if (!exec?.arguments) return next()
      const name = exec.name
      const args = exec.arguments
      const isGenerate = name === 'comfy_generate_video'
        || (name === 'comfy_render' && typeof args.capability === 'string'
          && args.capability.startsWith('video.')
          && args.capability !== 'video.upscale'
          && args.capability !== 'video.interpolate'
          && args.capability !== 'video.regenerate')
      if (!isGenerate) return next()
      const sid = args.sessionId || exec?.agent?.id
      if (!sid) return next()
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      if (!gateEnabled(project, 'geography')) return next()
      const plan = findShotPlan(project)
      if (!plan) return next()
      const title = String(args.title || '')
      if (/转场|→|->|锚点/.test(title)) return next()
      const { issues } = auditGeography(project, plan)
      // 别的镜头缺字段不影响本镜：只对本镜 + 相邻墙位互换告警做判定
      // 镜号：显式 shot_id > 表内镜号出现在标题里 > 兼容 Sxx（见 resolveShotId）
      let shotId = resolveShotId({ title, explicit: args.shot_id, plan })
      if (!shotId && args.prompt_node) {
        const bank = project.nodes.find((n) => n.id === args.prompt_node)
        shotId = resolveShotId({ title: bank?.title || '', plan })
      }
      const mine = issues.filter((i) => (shotId && i.shotId === shotId) || (shotId && i.code === 'wall-swap-without-reset' && i.shotId === shotId))
      const fails = mine.filter((i) => i.level === 'fail')
      if (!fails.length) {
        geographyGateDenies.delete(exec.agent?.id || 'unknown')
        return next()
      }
      const key = exec.agent?.id || 'unknown'
      const denies = (geographyGateDenies.get(key) || 0) + 1
      geographyGateDenies.set(key, denies)
      if (denies > GEOGRAPHY_GATE_MAX_DENIES) return next()
      return {
        kind: 'deny',
        reason: `地理门未通过：${fails.map((i) => i.message).join('；')}。修法：补「参考锚点」里的墙位字段，或把地标写进绑定场景卡的可见清单（用 canvas_put 更新「空间地理卡」）；关闭：canvas_set_state(geographyGate=false)。`,
      }
    } catch {
      return next()
    }
  }
}

/**
 * 构造 tools/pre-execute 监听器：视频生成前做镜头表一致性校验。
 * 任何解析异常都放行（不阻塞生成），只有**能确证**的不一致才 deny。
 */
function makePlanGateListener(ctx) {
  return async function planGateListener(exec, next) {
    try {
      if (!PLAN_GATE || !exec?.arguments) return next()
      const name = exec.name
      const args = exec.arguments
      const isGenerate = name === 'comfy_generate_video'
        || (name === 'comfy_render' && typeof args.capability === 'string'
          && args.capability.startsWith('video.')
          && args.capability !== 'video.upscale'
          && args.capability !== 'video.interpolate'
          && args.capability !== 'video.regenerate')
      if (!isGenerate) return next()
      const sid = args.sessionId || exec?.agent?.id
      if (!sid) return next()
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      if (!gateEnabled(project, 'shotTable')) return next()
      const plan = findShotPlan(project)
      if (!plan) return next()
      // 转场镜 / 锚点式重渲不是镜头表里的独立行，不参与按行比对
      const title = String(args.title || '')
      if (/转场|→|->|锚点/.test(title)) return next()
      // 镜号：显式 shot_id > 表内镜号出现在标题里 > 兼容 Sxx（见 resolveShotId）
      let shotId = resolveShotId({ title, explicit: args.shot_id, plan })
      if (!shotId && args.prompt_node) {
        const bank = project.nodes.find((n) => n.id === args.prompt_node)
        shotId = resolveShotId({ title: bank?.title || '', plan })
      }
      if (!shotId) return next()
      const shot = plan.shots.find((s) => s.shotId === shotId)
      const issues = []
      if (!shot) {
        issues.push(`镜头表「${plan.node.title || plan.node.id}」里没有 ${shotId}（新镜 / 拆镜必须先落表再渲）`)
      } else {
        // 画幅比例：显式传了 width+height 才校验（缺省由画布比例推导）
        const ar = parseAspectRatio(project.settings?.aspectRatio)
        const w = Number(args.width)
        const h = Number(args.height)
        if (ar && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0
          && Math.abs((w / h) / ar - 1) > PLAN_GATE_RATIO_TOLERANCE) {
          issues.push(`画幅比例不一致：请求 ${w}×${h}（${(w / h).toFixed(3)}）≠ 项目 ${project.settings?.aspectRatio}（${ar.toFixed(3)}）；去掉 width/height 让工具按项目比例推导`)
        }
        // 声线参考 ↔ audio_ref_nodes
        const audioRefs = (Array.isArray(args.audio_ref_nodes) ? args.audio_ref_nodes : [])
          .filter((x) => typeof x === 'string' && x.trim())
        const voiceRef = String(shot.voiceRef || '').trim()
        if (shot.mode === 'dialogue' && !isNoneRef(voiceRef) && audioRefs.length === 0) {
          issues.push(`对白镜 ${shotId} 缺声线参考：镜头表写的是 ${voiceRef}，本次没有传 audio_ref_nodes（声线方案 audition/existing 必须传；text-only 请把表里改成 none）`)
        }
        // 时长 ↔ length（24fps）
        const wantLen = Number(args.length)
        if (shot.durationSec && Number.isFinite(wantLen) && wantLen > 0) {
          const reqSec = wantLen / 24
          if (Math.abs(reqSec - shot.durationSec) > PLAN_GATE_SEC_TOLERANCE) {
            issues.push(`时长与镜头表 ${shotId} 不一致：请求 ${reqSec.toFixed(1)}s（${wantLen} 帧 @24fps）≠ 表 ${shot.durationSec}s（先改表再渲，或按表改 length）`)
          }
        }
        // prompt ↔ 表：台词 / 字幕逐字（prompt_node / 重渲节点上的 prompt_node 都可读）
        let prompt = String(args.prompt || '')
        if (!prompt.trim() && args.prompt_node) prompt = await readPromptBankPromptForGate(ctx, exec, args)
        if (!prompt.trim() && args.nodeId) {
          const prev = project.nodes.find((n) => n.id === args.nodeId)
          const bankId = prev?.params?.prompt_node
          if (bankId) prompt = await readPromptBankPromptForGate(ctx, exec, { ...args, prompt_node: bankId })
        }
        if (prompt.trim()) {
          const pn = normForMatch(prompt)
          if (shot.mode === 'dialogue' && shot.dialogue && shot.dialogueCheckable !== false) {
            const miss = missingDialogueSegments(pn, shot.dialogue)
            if (miss.length) {
              issues.push(`台词与镜头表 ${shotId} 不一致：prompt 里找不到「${miss.join('」「')}」（台词必须逐字）`)
            }
          }
          // 字幕逐字只在**项目确实要烧字幕**时才查：项目设 subtitles='none' 时
          // 把字幕文本塞进 prompt 反而是错的（会诱导模型在画面里写字）。
          const wantBurnedSubs = String(project.settings?.video?.subtitles || 'none') === 'burned-in'
          const sub = String(shot.subtitle || '').trim()
          if (wantBurnedSubs
            && shot.subtitleCheckable !== false
            && !isNoneRef(sub)
            && normForMatch(sub) !== normForMatch(shot.dialogue)) {
            const missSub = missingDialogueSegments(pn, sub)
            if (missSub.length) {
              issues.push(`字幕与镜头表 ${shotId} 不一致：prompt 里找不到「${missSub.join('」「')}」（字幕必须逐字）`)
            }
          }
          if (audioRefs.length && !/<Audio\s*\d/i.test(prompt)) {
            console.warn(`[dsh-short-video-studio] plan gate: ${shotId} 传了 audio_ref_nodes 但 prompt 未声明 <Audio N>（参考可能只被当环境音）`)
          }
        }
      }
      if (!issues.length) {
        planGateDenies.delete(exec.agent?.id || 'unknown')
        return next()
      }
      // 防死循环：连续 deny 超上限 → 降级放行（与 H3 门同策略）
      const key = exec.agent?.id || 'unknown'
      const denies = (planGateDenies.get(key) || 0) + 1
      planGateDenies.set(key, denies)
      if (denies > PLAN_GATE_MAX_DENIES) return next()
      return {
        kind: 'deny',
        reason: `镜头表一致性门未通过：${issues.join('；')}。先按镜头表改 prompt / 参数（新镜或拆镜先改表）再重渲。`,
      }
    } catch {
      return next()
    }
  }
}

// 逐镜自检（门 3）结构化结论：六项内容 + audio 的人工听核占位。
// pass|fail 由 AI 判定；na = 本镜不适用 / 只能人工核（audio 恒为 na 或人工结论）。
const RECORD_CHECK_KEYS = ['plan', 'character', 'lipsync', 'subtitle', 'contamination', 'audio', 'style', 'space']

/** 跨镜空间对账门开关（缺省 false）。v1.22：走 resolveGatePlan，兼容老字段。 */
function spaceGateOn(settings) {
  if (settings?.spaceGate === true || settings?.spaceGate === 'true') return true
  return Boolean(resolveGatePlan({ settings }).resolved.space)
}

/** 镜头表「续接」列 → 门要判的意图（只认四种合法写法）。 */
function spaceGateIntent(raw) {
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return 'unknown'
  if (/^起链/.test(s)) return 'chain-start'
  if (/^硬切/.test(s)) return 'hard-cut'
  if (/^接\s*S\d/i.test(s)) return 'continue'
  if (/^锚定/.test(s)) return 'anchor'
  return 'unknown'
}

/** 本镜的上一镜：优先用 continuityFrom（续接镜的真实来源），否则按 order 取最近一镜。 */
function previousShotNode(project, node) {
  const from = typeof node?.params?.continuityFrom === 'string' ? node.params.continuityFrom.trim() : ''
  if (from) {
    const prev = (project?.nodes || []).find((n) => n.id === from)
    if (prev && isShotNode(prev)) return prev
  }
  const order = Number(node?.order) || 0
  return (project?.nodes || [])
    .filter((n) => n.id !== node?.id && isShotNode(n) && (Number(n.order) || 0) < order)
    .sort((a, b) => (Number(b.order) || 0) - (Number(a.order) || 0))[0] || null
}

/** 按标题里的 Sxx 在七列镜头表里取本镜那一行（取不到返回 null）。 */
function findShotPlanRow(project, node) {
  const shotId = shotIdFromText(node?.title)
  if (!shotId) return null
  const plan = findShotPlan(project)
  return (plan?.shots || []).find((s) => s.shotId === shotId) || null
}
const RECORD_CHECK_VALUES = ['pass', 'fail', 'na']

// ---------------------------------------------------------------------------
// 逐镜自检门（shot gate，tools/pre-execute）
// ---------------------------------------------------------------------------
// 机制：宿主每个工具执行前都过 `tools/pre-execute` waterfall。本监听器把
// 「一镜自检通过后才能开下一镜」从流程纪律变成代码门：
// - 视频生成（comfy_generate_video / comfy_render 的 video.*）前，检查画布上
//   已打标的镜头（params.shot=true，由 runRender 的视频产物自动打标）：
//   · verdict 档（默认）：镜头必须 selfCheck.status === 'pass'；任何 pending / fail
//     的镜头都会挡住新镜（防「渲完就忘」）；continuity_from 指向的镜头必须在 pass。
//   · frames 档：镜头至少要抽过一帧（params.checkFrames 非空）——只强制看片，不强制结论。
//   · off：完全关闭。
// - 显式重渲同一节点（nodeId = 被挡的那一镜）放行——修片本来就该重渲。
// - 老镜头（打标前生成的）没有 params.shot，不参与门控，便于旧项目平滑接入。
// - 防死循环：同一 agent 连续 deny ≥ SHOT_GATE_MAX_DENIES 次后降级放行。
// 开关：项目设置 shotGate = off | frames | verdict（canvas_set_state）。
const SHOT_GATE = true
const SHOT_GATE_MAX_DENIES = 2
const shotGateDenies = new Map() // agentId -> 连续 deny 次数

/**
 * 项目设置 → 逐镜自检门档位（v1.22 简化为两档：on / off）。
 * 老的 'frames' 档（只抽帧不看结论）已废弃——它只会让人少写一条审计记录。
 * 兼容：老项目里 shotGate='off' → 关；'frames'/'verdict'/未设 → 按 resolveGatePlan 的 shot 门。
 */
function shotGateLevel(settings) {
  const legacy = settings?.shotGate
  // 'off' 与废弃的 'frames' 都表示"不拦"（frames 当年是"只抽帧不看结论"，已并入 off）
  if (legacy === 'off' || legacy === 'frames') return 'off'
  const on = Boolean(resolveGatePlan({ settings }).resolved.shot)
  return on ? 'verdict' : 'off'
}

/** 镜头节点：视频产物（runRender 打 shot=true）；拼接 / 超分节点不算。 */
function isShotNode(n) {
  return n?.kind === 'video' && n?.params?.shot === true
}

function selfCheckStatus(n) {
  return String(n?.params?.selfCheck?.status || '')
}

function shotFrames(n) {
  const f = n?.params?.checkFrames
  return Array.isArray(f) ? f : []
}

/** 镜头是否已过门：verdict 档看结论，frames 档只看有没有抽帧。 */
function shotGateSatisfied(n, level) {
  return level === 'frames' ? shotFrames(n).length > 0 : selfCheckStatus(n) === 'pass'
}

function shotLabel(n) {
  return `「${n?.title || n?.id || '?'}」(${n?.id || '?'})`
}

/** deny reason 里的可执行下一步。 */
function shotGateFixHint(level) {
  return level === 'frames'
    ? '先用 extract_frame 抽 1–3 帧看图核对，再继续'
    : '先 extract_frame 抽首/中/末帧 → 看图核对 → canvas_record_check(nodeId=…, verdict="pass", notes=…)'
}

/**
 * 构造 tools/pre-execute 监听器：视频生成 / 拼接前检查镜头自检状态，
 * 未过门则 deny 并给出下一步（防死循环上限后降级放行）。任何异常都放行。
 */
// ---------------------------------------------------------------------------
// 媒体人工审查门（imageReview / videoReview）
// ---------------------------------------------------------------------------
// 与逐镜自检门（shot）的区别：
//   shot        —— **AI** 抽帧自检（技术护栏：角色一致性 / 参考污染 / 字幕烙印）。
//                  凭据是 canvas_record_check(pass)。
//   imageReview / videoReview —— **人** 看片确认（创作判断：够不够好、要不要重出）。
//                  凭据是 askLedger 里一条针对该节点、答复为「通过」的 ask。
//
// 顺序：两个门都挂在 **pre-execute**（拦"下一步"），所以天然是
//   生成第 N 镜 → shot 门要求 AI 自检 → 审查门要求人确认 → 才能生成第 N+1 镜。
//
// 防死循环：同一 agent 连续 deny >= 2 后降级放行（与其它门一致）。
const REVIEW_GATE_MAX_DENIES = 2
const reviewGateDenies = new Map()

/** 审查门的判定词：答复里出现这些词才算"人看过并通过"。 */
const REVIEW_PASS_WORDS = /通过|可以|没问题|批准|保留|OK|ok|pass/i
/** 「不通过 / 重出」类答复：明确否决，不放行。 */
const REVIEW_FAIL_WORDS = /不通过|不行|重出|重做|重来|换一张|换一段|弃用|废弃/i

/** 该节点是否已有人确认通过（查 askLedger）。 */
function reviewedByHuman(project, node) {
  const title = String(node?.title || '').trim()
  const id = String(node?.id || '')
  if (!title && !id) return false
  const bornAt = Number(node?.createdAt) || 0
  const ledger = Array.isArray(project?.askLedger) ? project.askLedger : []
  for (let i = ledger.length - 1; i >= 0; i -= 1) {
    const e = ledger[i]
    if (!e || e.pending) continue
    // 确认必须晚于产物创建（改了产物就作废）
    if (bornAt && Number(e.at) < bornAt) continue
    const qText = (e.questions || []).map((q) => `${q.question || ''} ${q.header || ''}`).join(' ')
    // 问题里必须点名这个产物（标题或 id）
    if (!(id && qText.includes(id)) && !(title && qText.includes(title))) continue
    const answers = (e.answers || []).map((a) => [...(a.selected || []), a.custom || ''].join(' ')).join(' ')
    if (REVIEW_FAIL_WORDS.test(answers)) continue
    if (REVIEW_PASS_WORDS.test(answers)) return true
  }
  return false
}

/** 构造 tools/pre-execute 监听器：图片/视频生成前，要求上一个产物已被人确认。 */
function makeReviewGateListener(ctx) {
  return async function reviewGateListener(exec, next) {
    try {
      if (!exec?.arguments) return next()
      const name = exec.name
      const args = exec.arguments
      const capability = String(args.capability || '')
      const isImageGen = name === 'comfy_generate_image'
        || (name === 'comfy_render' && (capability === 'image.text2image' || capability === 'image.image2image'))
      const isVideoGen = name === 'comfy_generate_video'
        || (name === 'comfy_render' && capability.startsWith('video.') && capability !== 'video.upscale' && capability !== 'video.regenerate')
      if (!isImageGen && !isVideoGen) return next()
      const sid = args.sessionId || exec?.agent?.id
      if (!sid) return next()
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      const gateId = isImageGen ? 'imageReview' : 'videoReview'
      if (!gateEnabled(project, gateId)) return next()

      // 待审产物：同类的、还没被人确认过的最近若干项（按创建时间倒序）。
      // 只看**同类**：审图不该被视频卡住，反之亦然。
      const kind = isImageGen ? 'image' : 'video'
      const pending = project.nodes
        .filter((n) => n.kind === kind && !n.params?.aux)
        .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
        .filter((n) => !reviewedByHuman(project, n))
      // 只追最近一个未确认的（老的不该无限期堵住生成）
      const blocker = pending[0]
      if (!blocker) return next()

      const agentId = String(exec?.agent?.id || sid)
      const key = `${agentId}:${gateId}`
      const denies = (reviewGateDenies.get(key) || 0) + 1
      reviewGateDenies.set(key, denies)
      if (denies > REVIEW_GATE_MAX_DENIES) return next()

      const what = isImageGen ? '图片' : '视频'
      return {
        kind: 'deny',
        reason: `人工审查门未通过：${what}「${blocker.title || blocker.id}」还没被你确认过，`
          + `不能继续生成新的${what}。`
          + `下一步：用 ask_user_question 把这张${what}给用户看，问「是否通过」。`
          + `用户答复含「通过/可以/没问题」即放行；含「不通过/重出」则重做该${what}。`
          + `（AI 自检由 shot 门负责，与本门独立）`
          + `整体关闭：canvas_set_state(gateOverrides={'${gateId}':false})。`,
      }
    } catch {
      return next()
    }
  }
}

function makeShotGateListener(ctx) {
  return async function shotGateListener(exec, next) {
    try {
      if (!SHOT_GATE || !exec?.arguments) return next()
      const name = exec.name
      const args = exec.arguments
      // 只拦视频**生成**；video_concat / video_upscale / video_regenerate 是后处理，不要求先过自检。
      const isGenerate = name === 'comfy_generate_video'
        || (name === 'comfy_render' && typeof args.capability === 'string' && args.capability.startsWith('video.') && args.capability !== 'video.upscale' && args.capability !== 'video.regenerate')
      if (!isGenerate) return next()
      const sid = args.sessionId || exec?.agent?.id
      if (!sid) return next()
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      if (!gateEnabled(project, 'shot')) return next()
      const level = shotGateLevel(project.settings)
      if (level === 'off') return next()
      const shots = project.nodes.filter(isShotNode).sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
      const blocking = []
      const add = (n, why) => {
        if (n && !blocking.some((b) => b.node.id === n.id)) blocking.push({ node: n, why })
      }
      // 1) 续接来源必须已过门（不能从没看过的镜头接着往下走）
      const fromId = typeof args.continuity_from === 'string' ? args.continuity_from.trim() : ''
      if (fromId) {
        const prev = project.nodes.find((n) => n.id === fromId)
        if (prev && isShotNode(prev) && !shotGateSatisfied(prev, level)) add(prev, '是本镜的续接来源')
      }
      // 2) 显式重渲某镜：放过它本人（修片就是重渲）
      const targetId = typeof args.nodeId === 'string' ? args.nodeId.trim() : ''
      const latest = shots[shots.length - 1]
      for (const s of shots) {
        if (s.id === targetId) continue
        if (!shotGateSatisfied(s, level)) add(s, s === latest ? '是最近一镜' : '自检未通过')
      }
      if (!blocking.length) {
        shotGateDenies.delete(exec.agent?.id || 'unknown')
        return next()
      }
      // 防死循环：连续 deny 超上限 → 降级放行
      const key = exec.agent?.id || 'unknown'
      const denies = (shotGateDenies.get(key) || 0) + 1
      shotGateDenies.set(key, denies)
      if (denies > SHOT_GATE_MAX_DENIES) return next()
      const detail = blocking.slice(0, 5).map(({ node, why }) =>
        `${shotLabel(node)} ${why}（selfCheck=${selfCheckStatus(node) || 'none'}，抽帧=${shotFrames(node).length}）`).join('；')
      const action = `${shotGateFixHint(level)}；通过后才能生成下一镜。只改这一镜请复用它自己的 nodeId 重渲（重渲会把自检重置为 pending）。`
      return {
        kind: 'deny',
        reason: `逐镜自检门未通过：${detail}。${action}要整体关闭/降档：canvas_set_state(shotGate='off'|'frames'|'verdict')。`,
      }
    } catch {
      return next()
    }
  }
}

// ---------------------------------------------------------------------------
// 配置门（config gate，tools/pre-execute）
//
// 把「STEP 0 配置卡是唯一真相源」从纪律变成代码门（P0 契约检查）：
// - R12 未建配置卡（configured=false）→ 生成/后处理 deny 一次，提示先建卡；
// - R1 显式 width/height 与画布 aspectRatio 不一致 → deny；
// - R2/R3 已下线（2026-11）：角色卡版本不再当契约门——fast 也能用三视图，
//   配置 single 却请求 three 同样放行（缺版本按现有卡回退 + warning）。
// 契约门（几何/形态）不受 flow 影响；流程门按 flow 选择（§10，P1 接入）。
// 逃生阀：DSH_SVS_CONFIG_GATE=off（测试/脚本）。门自身异常一律放行。
// 项目配置卡里的「交付画质」→ refine 路由（D6 拍板：平台差异不进契约，但项目级路线是 refine 的输入）
const DELIVERY_REFINE_ROUTE = {
  upscale1080: { strategy: 'preserve', target: '1080p' },
  upscale2k: { strategy: 'preserve', target: '1440p' },
  upscale4k: { strategy: 'preserve', target: '4k' },
  regen1080: { strategy: 'regenerate', target: '1080p' },
  regen2k: { strategy: 'regenerate', target: '2k' },
}
function refineRouteFromDelivery(settings) {
  const v = settings?.video?.delivery ?? settings?.delivery
  return DELIVERY_REFINE_ROUTE[v] || null
}

const CONFIG_GATE = true
const CONFIG_GATE_MAX_DENIES = 3
const configGateDenies = new Map()
const CONFIG_GEN_CAPABILITIES = ['image.text2image', 'image.image2image', 'video.reference2video', 'video.image2video', 'video.text2video']
const CONFIG_POST_CAPABILITIES = ['video.refine', 'video.upscale', 'video.regenerate', 'video.interpolate']
const CONFIG_POST_TOOLS = new Set(['video_refine', 'video_upscale', 'video_regenerate', 'video_interpolate', 'video_concat'])

/** 配置门覆盖的操作：image / video / post；其余返回 null。 */
function configGateOp(name, args) {
  if (name === 'comfy_generate_image') return 'image'
  if (name === 'comfy_generate_video') return 'video'
  if (name === 'comfy_generate_music') return 'post'
  if (name === 'comfy_render' && typeof args?.capability === 'string') {
    if (args.capability.startsWith('image.') && args.capability !== 'image.from_video' && args.capability !== 'image.crop') return 'image'
    if (CONFIG_GEN_CAPABILITIES.includes(args.capability)) return 'video'
    if (CONFIG_POST_CAPABILITIES.includes(args.capability)) return 'post'
    if (args.capability === 'audio.music') return 'post'
  }
  if (CONFIG_POST_TOOLS.has(name)) return 'post'
  return null
}

/** 场景卡判定（用于 blockout3d 的顺序门）。 */
const SCENE_CARD_RE = /场景卡|scene\s*cards?/i

/** 空间地理卡里是否已有 3D 蓝图（blockout3d 的前置；没有它就不该先出场景卡）。 */
function hasBlockoutBlueprint(project) {
  return (project?.nodes || []).some((n) => {
    if (n?.kind !== 'text') return false
    if (!/空间地理卡|地理卡/.test(String(n.title || ''))) return false
    return /```json[\s\S]*?"(?:boxes|cylinders|actors)"\s*:/.test(String(n.content || ''))
  })
}

/** 纯检查：返回配置冲突列表（空 = 通过）。pre-execute 门与 HTTP 生成入口共用同一份规则。 */
function configIssuesFor(project, op, args = {}) {
  const settings = project?.settings || {}
  const issues = []
  // R12：未建卡（Q3：首次生成前强制建配置卡）
  if (settings.configured !== true) {
    issues.push('本项目还没有配置卡：先调用 canvas_set_state(aspectRatio=…, image={tier:…}, video={tier:…}, …) 建卡（画布「⚙ 配置」也可建），再生成')
    return issues
  }
  // R1：显式宽高必须与画布比例一致
  // 例外（ISSUE-004）：**卡片类图片本来就不继承影片比例**——角色卡三视图固定 16:9、
  // 道具/LOGO 板 1:1。带卡片语义（card_variant / character）或 1:1 方形的图片请求放行；
  // 其余图片与全部视频仍要求等于画布比例（防止把横版素材/成片硬塞进竖屏项目）。
  const w = Number(args.width)
  const h = Number(args.height)
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    const cardLike = op === 'image' && (args.card_variant !== undefined || args.character !== undefined || w === h)
    const want = parseAspectRatio(settings.aspectRatio)
    if (!cardLike && want && Math.abs((w / h) - want) / want > 0.01) {
      issues.push(`画幅比例不一致：请求 ${w}×${h}（${(w / h).toFixed(3)}）≠ 画布 ${settings.aspectRatio}（${want.toFixed(3)}）；去掉 width/height 让工具按配置推导（卡片类请带 card_variant / character，或用 1:1 方形）`)
    }
  }
  // R13：blockout3d 顺序门——没有 3D 蓝图时不许先出场景卡（STEP 3.8 在 STEP 4 之前）
  if (op === 'image' && storyboardModeOf(project) === 'blockout3d') {
    const isSceneCard = SCENE_CARD_RE.test(String(args.title || '')) || SCENE_CARD_RE.test(String(args.group || ''))
    if (isSceneCard && !hasBlockoutBlueprint(project)) {
      issues.push('3D 白模顺序门：blockout3d 下不允许先出场景卡。先完成 STEP 3.8——空间地理卡里写 ```json 3D 蓝图（boxes/cylinders/actors）→ blockout:build 建 set → blockout:still 渲代表帧 → blockout:check；再回 STEP 4 用代表帧 i2i 派生场景卡。或把分镜模式改回 text（canvas_set_state(storyboardMode=\'text\')）。')
    }
  }
  // R2/R3：角色卡版本（只对视频生成）
  const breakingRev = Number(settings.breakingRev) || 0
  const staleOf = (node) => {
    const rev = Number(node?.params?.configRev)
    return Number.isFinite(rev) && rev < breakingRev ? rev : null
  }
  if (op === 'video') {
    // v1.23：档位由项目配置决定，能力入参不参与校验（R14 在 runRender 里给 warning）。
    // R6：镜头表过期（配置改过破坏性字段后必须先重建镜头表）
    const plan = findShotPlan(project)
    const planRev = staleOf(plan?.node)
    if (planRev !== null) {
      issues.push(`镜头表「${plan.node.title || plan.node.id}」是 rev ${planRev} 写的，当前配置 breakingRev=${breakingRev}；请先按新配置重建镜头表再渲`)
    }
    // R9：参考卡过期（画幅 / 风格 / 角色卡版本等破坏性变更后需重出卡片）
    for (const rid of Array.isArray(args.ref_nodes) ? args.ref_nodes : []) {
      if (typeof rid !== 'string' || /^(character|scene|style|clip|voice|text):/.test(rid)) continue
      const node = project.nodes.find((n) => n.id === rid)
      const rev = staleOf(node)
      if (rev !== null) issues.push(`参考卡「${node.title || rid}」是 rev ${rev} 生成的，当前配置 breakingRev=${breakingRev}；请先按新配置重出该卡`)
    }
  }
  // R8：拼接旧片段（配置变更后旧片段需重渲，或先接受混版）
  if (op === 'post' && Array.isArray(args.nodes)) {
    for (const nid of args.nodes) {
      const node = project.nodes.find((n) => n.id === nid)
      const rev = staleOf(node)
      if (rev !== null) issues.push(`片段「${node.title || nid}」是 rev ${rev} 生成的，当前配置 breakingRev=${breakingRev}；请先重渲或明确接受混版`)
    }
  }
  return issues
}

/**
 * 构造 tools/pre-execute 监听器：生成 / 后处理前读画布配置做契约检查。
 * 连续 deny 超上限后降级放行（防死循环；逃生阀见 DSH_SVS_CONFIG_GATE）。
 */
function makeConfigGateListener(ctx) {
  return async function configGateListener(exec, next) {
    try {
      if (!exec?.arguments) return next()
      if (!CONFIG_GATE) return next()
      if (String(process.env.DSH_SVS_CONFIG_GATE || '').toLowerCase() === 'off') return next()
      const args = exec.arguments
      const op = configGateOp(exec.name, args)
      if (!op) return next()
      const sid = args.sessionId || exec?.agent?.id
      if (!sid) return next()
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      // 走统一入口（阶段 1 仍是「永远开」；下一期由 skill 声明决定）
      if (!gateEnabled(project, 'config')) return next()
      const issues = configIssuesFor(project, op, args)

      if (!issues.length) {
        configGateDenies.delete(exec.agent?.id || 'unknown')
        return next()
      }
      // 3D 白模顺序门是硬门（顺序错了会直接产出与 3D 几何不同源的场景卡）：
      // 不走「连续 deny 降级」，只能补蓝图 / 改回 text。
      const orderIssue = issues.find((i) => i.startsWith('3D 白模顺序门'))
      if (orderIssue && String(process.env.DSH_SVS_BLOCKOUT_ORDER_GATE || '').toLowerCase() !== 'off') {
        return {
          kind: 'deny',
          reason: `${orderIssue} 修复：先做 STEP 3.8（或改回 text）；整体关闭：DSH_SVS_BLOCKOUT_ORDER_GATE=off。`,
        }
      }
      // 防死循环：同一 agent 连续 deny 超上限 → 降级放行
      const key = exec.agent?.id || 'unknown'
      const denies = (configGateDenies.get(key) || 0) + 1
      configGateDenies.set(key, denies)
      if (denies > CONFIG_GATE_MAX_DENIES) return next()
      return {
        kind: 'deny',
        reason: `配置门未通过：${issues.join('；')}。修复：画布「⚙ 配置」或 canvas_set_state；整体关闭：DSH_SVS_CONFIG_GATE=off。`,
      }
    } catch {
      return next()
    }
  }
}

// ---------------------------------------------------------------------------
// 创作批准账本（approval ledger）+ 批准门（approval gate，tools/pre-execute）
//
// 为什么要有：config / plan / shot / production 四道门都在**参数/产物层**，
// 「角色卡锁定、场景卡锁定、镜头表批准、分镜批准、门 3 人工确认」这些
// **创作批准**在代码里没有任何凭据——agent 不出选项卡直接推进也合法
// （实测会话 ff621764：6 张角色卡前后 0 次 ask，audit 仍 7/7）。
//
// 本门把「用户已批准某阶段产物」落成 project.approvals，并在推进下一步前校验：
//   assets    角色卡/场景卡/道具卡锁定（每张卡）
//   shotTable 七列镜头表批准（必须已打 shot-table self-check: passed 戳）
//   storyboard 分镜批准
//   clips     门 3 片段批准（per-shot 逐镜 / batch 批量）
// 批准按 settings.breakingRev 失效；重出卡 / 改表 / 改分镜 / 重渲片段会失效对应项；
// 破坏性配置变更清空全部批准。本门**没有**连续 deny 降级（批准只需一次显式调用，
// 不满足就是流程没走到），逃生阀 DSH_SVS_APPROVAL_GATE=off。
// ---------------------------------------------------------------------------
const APPROVAL_GATE = true
const APPROVAL_TARGETS = ['assets', 'shotTable', 'storyboard', 'blockout', 'clips']

function textHash(text) {
  return createHash('sha1').update(String(text || '')).digest('hex').slice(0, 16)
}

/**
 * 图片节点的资产类别：character / scene / prop / ''（分镜图、检查帧等不是资产卡）。
 * `params.assetKind` 优先——它可能来自生成时的显式 `asset_kind`（含 `none` = 声明"非契约产物"），
 * 也可能来自上一轮的自动识别回写。`none` / 空值都表示"不是资产卡"，不再回落到标题正则，
 * 这样显式声明不会被措辞意外推翻（措辞是脆弱的契约）。
 */
function assetKindOf(node) {
  if (!node || node.kind !== 'image') return ''
  const p = node.params || {}
  if (p.assetKind) {
    const declared = String(p.assetKind).trim().toLowerCase()
    return declared === 'none' ? '' : declared
  }
  if (p.character || p.cardVariant) return 'character'
  const s = `${node.title || ''} ${node.group || ''}`
  if (/角色卡|角色设计|character\s*(card|design)/i.test(s)) return 'character'
  if (/场景卡|场景设计|scene\s*(card|design)|environment/i.test(s)) return 'scene'
  if (/道具卡|prop\s*card/i.test(s)) return 'prop'
  return ''
}

function isAssetCard(node) {
  return ['character', 'scene', 'prop'].includes(assetKindOf(node))
}

/**
 * 卡片的「产物」记账节点 id：一产物一 owner，记录稳定可重入。
 * 记录本身是隐藏的 image 节点（auxiliary），批准账本认它而不是认卡。
 */
function ownerRecordId(cardId, field) {
  const safe = (v) => String(v || '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'x'
  return `media-${safe(cardId)}-${safe(field)}`
}

/** 卡片的资产类别（复用 image 节点的判定：显式 assetKind → meta.character → 标题/分组）。 */
function assetKindForCard(card) {
  const p = card?.params || {}
  const declared = String(p.assetKind || p.meta?.assetKind || '').trim()
  const pseudo = {
    kind: 'image',
    title: card?.title || '',
    group: card?.group || '',
    params: {
      ...(declared ? { assetKind: declared } : {}),
      ...(p.meta?.character ? { character: String(p.meta.character) } : {}),
    },
  }
  return assetKindOf(pseudo)
}

/** 带产物记录的 entity 卡（D1：批准账本认产物）。 */
function ownerCardsWithRecords(project) {
  return (project?.nodes || []).filter((n) => n.kind === 'entity'
    && n.params?.mediaRecords && typeof n.params.mediaRecords === 'object'
    && Object.keys(n.params.mediaRecords).some((k) => n.params.mediaRecords[k]))
}

function assetCardsOf(project) {
  return (project?.nodes || []).filter(isAssetCard)
}

/**
 * 白模视频节点：params.blockout === true。
 * 它是「3D 预演出来的参考视频」，与真片段（params.shot）不是一回事——别混。
 */
function isBlockoutNode(node) {
  return !!node && node.kind === 'video' && node.params?.blockout === true
}

/** 取某镜的白模视频节点（按 params.shotId 或标题里的 Sxx）。 */
function blockoutNodeFor(project, shotId) {
  const want = String(shotId || '').toUpperCase()
  if (!want) return null
  const found = (project?.nodes || []).filter((n) => isBlockoutNode(n)
    && (String(n.params?.shotId || '').toUpperCase() === want || shotIdFromText(n.title) === want))
  found.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
  return found[found.length - 1] || null
}

/** 分镜文本节点（标题/分组含「分镜」；提示词库不算）。 */
function storyboardNodeOf(project) {
  const nodes = (project?.nodes || []).filter((n) =>
    n?.kind === 'text' && /分镜/.test(`${n.title || ''} ${n.group || ''}`) && !/提示词/.test(String(n.title || '')))
  nodes.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
  return nodes[nodes.length - 1] || null
}

function approvalEntry(project, target) {
  return project?.approvals?.[target] || null
}

function approvalConfigRev(project) {
  return Number(project?.settings?.breakingRev) || 0
}

// ---------------------------------------------------------------------------
// 人工问询凭据（ask ledger）
// ---------------------------------------------------------------------------
// 批准门的原始缺陷：`project.approvals` 里只有 `by:'canvas_approve'` 一个来源，
// 证明不了「用户真的答过」——agent 自己调一次 canvas_approve 就能把账本写满。
//
// 现在唯一的「人答过」证据是宿主的 ask_user_question 结果：插件在 tools/post-execute
// 里把**已答复**的 ask（问题 / 选项 / 用户选择）落进 project.askLedger；canvas_approve
// 必须绑定一条满足「主体匹配 + 答复是批准 + 答复晚于产物创建」的 ask，否则拒绝，并
// 说清是「没问过人 / 问了没答 / 答的不是批准 / 确认早于这一版」中的哪一种。
//
// 为什么 askId 不设必填：模型看不到自己的工具调用 id（宿主不回显，只有 timed 模式的
// pending 结果才带 callId），强制必填会让工具不可用。所以 askId 是**可选**的显式指定，
// 缺省按上述条件自动绑定最近一条；账本始终记下绑定的 callId，审计可逐条复核。
// 唯一的自批通道是显式 `unattended:true`：账本记 autoApproved，`audit:session --strict` 判红。
const ASK_APPROVE_RE = /锁定|批准|通过|确认|可以|继续|approve|lock|\bok\b/i
const ASK_REJECT_RE = /不通过|不批准|不锁定|拒绝|重出|重做|重新生成|重新|改一版|修改|取消|不要|暂不|reject|redo|revise/i
const ASK_CONFIRM_RE = /锁定|批准|通过|确认|继续/
/** 账本里表示「这一项是 unattended 自批」的标记（审计据此判红）。 */
const UNATTENDED_PROOF = 'unattended'
const ASK_LEDGER_MAX = 120
const ASK_SUBJECT_KEYWORDS = {
  assets: /角色卡|角色设计|场景卡|场景设计|道具卡|character\s*(card|design)|scene\s*(card|design)|prop\s*card/i,
  shotTable: /镜头表|分镜表|shot\s*table|shot\s*list/i,
  storyboard: /分镜|storyboard/i,
  clips: /片段|门\s*3|镜头片段|\bclips?\b/i,
  blockout: /白模|blockout|previz|预演/i,
}

function escapeRegExp(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function askLedgerOf(project) {
  return Array.isArray(project?.askLedger) ? project.askLedger : []
}

/** ask 的问题/选项全文（不含答案）。 */
function askEntryText(ask) {
  const questions = Array.isArray(ask?.questions) ? ask.questions : []
  return questions.map((q) => [q?.header, q?.question, ...(Array.isArray(q?.options) ? q.options : [])].filter(Boolean).join(' ')).join(' ')
}

/**
 * 逐题看答复：把 answers 依 id（缺失时退回位置）对到 questions。
 * approving 要求该题的选中项/自定义文本命中批准词且不命中否决词（「不通过」不会因含「通过」被误判）。
 */
function askQuestionResults(ask) {
  const questions = Array.isArray(ask?.questions) ? ask.questions : []
  const answers = Array.isArray(ask?.answers) ? ask.answers : []
  return questions.map((q, idx) => {
    const qid = String(q?.id || '')
    const byId = qid ? answers.find((a) => String(a?.id || '') === qid) : null
    const a = byId || answers[idx] || {}
    const selected = (Array.isArray(a.selected) ? a.selected : []).map(String).filter(Boolean)
    const custom = typeof a.custom === 'string' ? a.custom.trim() : ''
    const texts = [...selected, ...(custom ? [custom] : [])]
    const rejected = texts.some((t) => ASK_REJECT_RE.test(t))
    return {
      text: [q?.header, q?.question, ...(Array.isArray(q?.options) ? q.options : [])].filter(Boolean).join(' '),
      selected,
      custom,
      skipped: texts.length === 0,
      approving: !rejected && texts.some((t) => ASK_APPROVE_RE.test(t)),
    }
  })
}

/** 这条 ask 的答复里是否至少有一题是「批准」。 */
function askIsApproving(ask) {
  const results = askQuestionResults(ask)
  if (results.length) return results.some((q) => q.approving)
  const texts = (Array.isArray(ask?.answers) ? ask.answers : []).flatMap((a) =>
    [...(Array.isArray(a?.selected) ? a.selected : []), ...(typeof a?.custom === 'string' ? [a.custom] : [])].map(String))
  return texts.length > 0 && !texts.some((t) => ASK_REJECT_RE.test(t)) && texts.some((t) => ASK_APPROVE_RE.test(t))
}

/** 校验一条 ask 是否能为 target 作凭据。 */
function checkApprovalAsk(ask, { target, subjectRes = [], subjectAt = 0, kindRe = null, configRev = null } = {}) {
  if (!Array.isArray(ask?.answers) || !ask.answers.length) return { ok: false, reason: 'unanswered' }
  if (configRev !== null && ask.configRev !== undefined && Number(ask.configRev) !== Number(configRev)) {
    return { ok: false, reason: 'config' }
  }
  const asked = askEntryText(ask)
  const kind = kindRe || ASK_SUBJECT_KEYWORDS[target] || null
  const subjectOk = subjectRes.some((re) => re.test(asked)) || (kind ? kind.test(asked) : false)
  if (!subjectOk) return { ok: false, reason: 'subject' }
  const approving = askQuestionResults(ask).filter((q) => q.approving && ASK_CONFIRM_RE.test(q.text))
  if (!approving.length) return { ok: false, reason: 'not-approved' }
  if (subjectAt && Number(ask.at) + 2000 < Number(subjectAt)) return { ok: false, reason: 'early' }
  return { ok: true, question: approving[0] }
}

/** 在账本里找最近一条能作凭据的 ask。 */
function findApprovalAsk(project, target, opts = {}) {
  let best = null
  for (const ask of askLedgerOf(project)) {
    const checked = checkApprovalAsk(ask, { ...opts, target })
    if (!checked.ok) continue
    if (!best || Number(ask.at) > Number(best.ask.at)) best = { ask, question: checked.question }
  }
  return best
}

/** 人工确认的状态：解释「为什么找不到可用凭据」，供 deny 文案分流。 */
function askDiagnosis(project, target, opts = {}) {
  const ledger = askLedgerOf(project)
  const kind = opts.kindRe || ASK_SUBJECT_KEYWORDS[target] || null
  const subjectOk = (ask) => {
    const text = askEntryText(ask)
    return (opts.subjectRes || []).some((re) => re.test(text)) || (kind ? kind.test(text) : false)
  }
  if (!ledger.length) return { state: 'no-ask-at-all' }
  const talked = ledger.filter(subjectOk)
  if (!talked.length) return { state: 'no-ask-for-subject' }
  const answered = talked.filter((a) => Array.isArray(a.answers) && a.answers.length)
  if (!answered.length) return { state: 'asked-not-answered', askId: String(talked[talked.length - 1]?.callId || '') }
  const approving = answered.filter(askIsApproving)
  if (!approving.length) return { state: 'answered-not-approved', askId: String(answered[answered.length - 1]?.callId || '') }
  if (opts.configRev !== null && opts.configRev !== undefined) {
    const current = approving.filter((a) => a.configRev === undefined || Number(a.configRev) === Number(opts.configRev))
    if (!current.length) return { state: 'config-changed', askId: String(approving[approving.length - 1]?.callId || '') }
  }
  if (opts.subjectAt && approving.every((a) => Number(a.at) + 2000 < Number(opts.subjectAt))) {
    return { state: 'ask-before-artifact', askId: String(approving[approving.length - 1]?.callId || '') }
  }
  return { state: 'ok' }
}

/** 把诊断翻成一句可执行的话（「没问过人」≠「账本过期」）。 */
function askProofAdvice(project, target, label, call, opts = {}) {
  const diag = askDiagnosis(project, target, opts)
  const head = {
    'no-ask-at-all': `还没问过人：先 ask_user_question 出「${label}」确认选项卡（选项含「锁定/批准」）`,
    'no-ask-for-subject': `问询记录里没有关于「${label}」的确认选项卡`,
    'asked-not-answered': `「${label}」的选项卡还没有答案（待答/超时）`,
    'answered-not-approved': `用户对「${label}」的选择不是批准（重出/修改/拒绝/跳过）`,
    'ask-before-artifact': `「${label}」的确认早于这一版产物（确认后产物又改过）`,
    'config-changed': `「${label}」的确认是在旧配置下答的（breakingRev 变了）：重新出选项卡确认`,
  }[diag.state] || `缺少「${label}」的人工确认（先出选项卡）`
  return `${head}；用户答完后调用 ${call}`
}

/**
 * 解析本次 canvas_approve 的人工凭据。
 * @returns {{ok:true, askId:string}|{ok:false, error:string}} askId 为空串表示显式 unattended。
 */
function resolveAskProof(project, target, { label, call, subjectRes = [], subjectAt = 0, kindRe = null, askId = '' } = {}) {
  const ctx = { target, subjectRes, subjectAt, kindRe, configRev: approvalConfigRev(project) }
  const explicit = String(askId || '').trim()
  if (explicit) {
    const ask = askLedgerOf(project).find((a) => String(a?.callId || '') === explicit)
    if (!ask) {
      return { ok: false, error: `askId ${explicit} 不在问询账本里（本会话已答复的 ask 共 ${askLedgerOf(project).length} 条）。不要编造 id：先出选项卡确认，然后不传 askId 由插件自动绑定` }
    }
    const checked = checkApprovalAsk(ask, ctx)
    if (!checked.ok) {
      const why = {
        unanswered: `askId ${explicit} 还没有答案（待答/超时）`,
        subject: `askId ${explicit} 的选项卡内容与「${label}」无关（主体没对上）`,
        'not-approved': `askId ${explicit} 的答复不是批准（重出/修改/拒绝/跳过）`,
        early: `askId ${explicit} 早于这一版产物：确认后产物又改过，必须重新确认`,
        config: `askId ${explicit} 是在旧配置下答的（breakingRev 变了）：重新确认`,
      }[checked.reason] || `askId ${explicit} 不能作为「${label}」的凭据`
      return { ok: false, error: why }
    }
    return { ok: true, askId: explicit }
  }
  const found = findApprovalAsk(project, target, ctx)
  if (found) return { ok: true, askId: String(found.ask.callId || '') }
  return { ok: false, error: askProofAdvice(project, target, label, call, ctx) }
}

/** 某个 target 的账本是否带「人答过」的凭据（autoApproved 只说明是显式自批，不等于有凭据）。 */
function approvalHasProof(project, target) {
  const ap = approvalEntry(project, target)
  if (!ap) return false
  if (ap.autoApproved === true) return true
  const asks = ap.nodeAsks && typeof ap.nodeAsks === 'object' ? ap.nodeAsks : null
  if (target === 'assets' || target === 'clips' || target === 'blockout') {
    const ids = Array.isArray(ap.nodeIds) ? ap.nodeIds : []
    if (!ids.length) return !!ap.askId
    if (asks) return ids.every((id) => typeof asks[id] === 'string' && asks[id])
    return !!ap.askId
  }
  return typeof ap.askId === 'string' && ap.askId.length > 0
}

/** 账本状态：missing（没批过）/ stale（配置版本变了）/ no-proof（旧账本或缺人证）/ ok。 */
function assetsLedgerState(project) {
  const ap = approvalEntry(project, 'assets')
  if (!ap) return 'missing'
  if (Number(ap.configRev) !== approvalConfigRev(project)) return 'stale'
  return approvalHasProof(project, 'assets') ? 'ok' : 'no-proof'
}

/** 该 target 的批准是否仍然有效（配置版本 + 内容哈希 + 节点集合 + 人工凭据）。 */
function approvalIsCurrent(project, target) {
  const ap = approvalEntry(project, target)
  if (!ap) return false
  if (Number(ap.configRev) !== approvalConfigRev(project)) return false
  const asks = ap.nodeAsks && typeof ap.nodeAsks === 'object' ? ap.nodeAsks : null
  const hasProof = (id) => ap.autoApproved === true || (asks ? !!(asks[id] || ap.askId) : !!ap.askId)
  if (target === 'shotTable') {
    const node = findShotPlan(project)?.node
    return !!node && ap.nodeId === node.id && ap.hash === textHash(node.content) && hasProof()
  }
  if (target === 'storyboard') {
    const node = (project.nodes || []).find((n) => n.id === ap.nodeId)
    return !!node && ap.hash === textHash(node.content) && hasProof()
  }
  if (target === 'assets') {
    const ids = new Set(Array.isArray(ap.nodeIds) ? ap.nodeIds : [])
    const cards = assetCardsOf(project)
    return cards.length > 0 && cards.every((c) => ids.has(c.id) && hasProof(c.id))
  }
  if (target === 'blockout') {
    // 白模批准要同时满足：节点集合没变、每个节点仍是白模、场景指纹没变（改了场景没重渲 = 旧批准作废）
    const ids = Array.isArray(ap.nodeIds) ? ap.nodeIds : []
    if (!ids.length || !ids.every((id) => hasProof(id))) return false
    const nodes = ids.map((id) => (project.nodes || []).find((n) => n.id === id))
    if (nodes.some((n) => !isBlockoutNode(n))) return false
    const hash = textHash(ids.map((id) => {
      const n = nodes.find((x) => x.id === id)
      return `${id}:${n?.params?.documentSha256 || ''}:${n?.params?.sceneSeq || ''}`
    }).join('|'))
    return ap.hash === hash
  }
  if (target === 'clips') {
    const ids = Array.isArray(ap.nodeIds) ? ap.nodeIds : []
    return ids.length > 0 && ids.every((id) => hasProof(id))
  }
  return false
}

/** 已批准资产卡的 id 集合（configRev + 单卡成员 + 该卡的人证）。 */
function approvedAssetIds(project) {
  const ap = approvalEntry(project, 'assets')
  if (!ap || Number(ap.configRev) !== approvalConfigRev(project)) return new Set()
  const asks = ap.nodeAsks && typeof ap.nodeAsks === 'object' ? ap.nodeAsks : null
  const ids = Array.isArray(ap.nodeIds) ? ap.nodeIds : []
  return new Set(ids.filter((id) => ap.autoApproved === true || (asks ? !!asks[id] : !!ap.askId)))
}

function unapprovedCards(project) {
  const approved = approvedAssetIds(project)
  const imageCards = assetCardsOf(project).filter((c) => !approved.has(c.id))
  // D1「认产物」：带产物记录的 entity 卡也参与批准门——只要还有产物没批准，就还算未批准。
  const ownerCards = ownerCardsWithRecords(project).filter((card) => {
    const recs = Object.values(card.params.mediaRecords || {}).filter(Boolean)
    return recs.some((rid) => !approved.has(rid) && (project.nodes || []).some((n) => n.id === rid))
  })
  return [...imageCards, ...ownerCards]
}

function cardsLabel(cards) {
  const list = cards || []
  const head = list.slice(0, 4).map((c) => `「${c.title || c.id}」`).join('、')
  return head + (list.length > 4 ? ` 等 ${list.length} 张` : '')
}

/**
 * 批准缺失/过期的可执行提示。**必须区分三种状态**，否则「账本被覆盖/过期」会被
 * 伪装成「没问过人」，让 agent 以为再问一次用户就能解决（这正是旧版 deny 文案的坑）：
 *   missing   没有任何批准记录          → 问人
 *   stale     配置版本改了，批准作废     → 重新确认
 *   no-proof  有账本但没人答过的凭据     → 重新确认（旧账本 / 自批）
 *   other     内容/节点集合变了          → 重新确认这一版
 */
function approvalPatchHint(project, target, label, call) {
  const ap = approvalEntry(project, target)
  if (!ap) return `还没问过人：先 ask_user_question 出「${label}」确认选项卡（选项含「锁定/批准」），用户答完后 ${call}`
  if (Number(ap.configRev) !== approvalConfigRev(project)) return `账本已过期（配置版本变了）：重新出「${label}」选项卡确认后 ${call}`
  if (!approvalHasProof(project, target)) return `账本不完整：「${label}」的批准没有「人答过」的凭据（旧版账本 / 缺 askId）→ 重新出选项卡确认后 ${call}`
  return `这一版还没被批准（确认后内容或节点集合又变过）：重新确认后 ${call}`
}

/** 同一张卡重出（允许，不算推进下一步）；title 忽略空格与尾部 v2/v3。 */
function sameCardTitle(a, b) {
  const norm = (s) => String(s || '').replace(/\s+/g, '').replace(/v\d+$/i, '')
  return !!a && !!b && norm(a) === norm(b)
}

/**
 * 本次调用的资产类别声明：显式 `asset_kind` 优先，其次**继承被更新节点上一次的声明**
 * （params.assetKind 由 runRender 记账）。继承是为了：重出同一张方向卡时漏传参数，
 * 也不会因标题里混进了「场景卡」字样而突然变成待批准资产卡。
 * @returns {string} 'character' | 'scene' | 'prop' | 'none' | ''（'' = 未声明，回落正则）
 */
function declaredAssetKindOf(project, args) {
  const explicit = typeof args.asset_kind === 'string' ? args.asset_kind.trim().toLowerCase() : ''
  if (['character', 'scene', 'prop', 'none'].includes(explicit)) return explicit
  const targetId = typeof args.nodeId === 'string' ? args.nodeId.trim() : ''
  if (!targetId) return ''
  const prev = (project.nodes || []).find((n) => n.id === targetId)
  const inherited = String(prev?.params?.assetKind || '').trim().toLowerCase()
  return ['character', 'scene', 'prop', 'none'].includes(inherited) ? inherited : ''
}

/** 图片生成阶段的批准检查（只拦「出新卡」，重出同一张卡放行）。 */
function imageApprovalIssues(project, args) {
  const issues = []
  const title = String(args.title || '')
  const character = typeof args.character === 'string' ? args.character.trim() : ''
  const group = String(args.group || '')
  // 显式声明「非契约产物」（如美术方向卡）→ 不参与资产卡批准门。
  // 这是 comfy_generate_image 的 `asset_kind=none`，取代"靠命名躲门"的脆弱做法。
  const declaredKind = declaredAssetKindOf(project, args)
  if (declaredKind === 'none') return issues
  const targetId = typeof args.nodeId === 'string' ? args.nodeId.trim() : ''
  const targetNode = targetId ? (project.nodes || []).find((n) => n.id === targetId) : null
  let isCharacter = !!character || /角色卡|角色设计|character\s*card/i.test(title)
  let isScene = !isCharacter && /场景卡|场景设计|scene\s*card|environment/i.test(`${title} ${group}`)
  let isProp = !isCharacter && !isScene && /道具卡|prop\s*card/i.test(`${title} ${group}`)
  // 显式 `asset_kind` 优先于标题/分组正则——措辞不再决定门的行为（正则是缺省回退，不是契约）
  if (['character', 'scene', 'prop'].includes(declaredKind)) {
    isCharacter = declaredKind === 'character'
    isScene = declaredKind === 'scene'
    isProp = declaredKind === 'prop'
  }
  if (!isCharacter && !isScene && !isProp) return issues
  const cards = assetCardsOf(project)
  const sameIdentity = (targetNode && isAssetCard(targetNode))
    || (isCharacter && character && cards.some((n) => assetKindOf(n) === 'character' && n.params?.character === character))
    || ((isScene || isProp) && cards.some((n) => sameCardTitle(n.title, title)))
  if (sameIdentity) return issues
  const pending = unapprovedCards(project)
  if (!pending.length) return issues
  const assetsCall = "canvas_approve(target='assets')"
  if (isCharacter) {
    const others = pending.filter((n) => assetKindOf(n) === 'character' && (n.params?.character || '') !== character)
    if (others.length) {
      issues.push(`角色卡还没人工锁定：${cardsLabel(others)}。${approvalPatchHint(project, 'assets', '角色卡锁定', assetsCall)}，再生成下一个角色。`)
    }
  } else {
    const chars = pending.filter((n) => assetKindOf(n) === 'character')
    if (chars.length) {
      issues.push(`角色卡还没人工锁定：${cardsLabel(chars)}。场景卡/道具卡必须在角色卡锁定之后才生成。${approvalPatchHint(project, 'assets', '角色卡锁定', assetsCall)}`)
    } else {
      const sameKind = pending.filter((n) => assetKindOf(n) === (isScene ? 'scene' : 'prop'))
      if (sameKind.length) {
        issues.push(`上一张${isScene ? '场景' : '道具'}卡还没人工锁定：${cardsLabel(sameKind)}。${approvalPatchHint(project, 'assets', isScene ? '场景卡锁定' : '道具卡锁定', assetsCall)}，再生成下一张。`)
      }
    }
  }
  return issues
}

/** 写七列镜头表前的批准检查。 */
function tableApprovalIssues(project) {
  const pending = unapprovedCards(project)
  if (!pending.length) return []
  return [`资产卡还没人工锁定：${cardsLabel(pending)}。${approvalPatchHint(project, 'assets', '资产卡锁定', "canvas_approve(target='assets')")}，再写镜头表。`]
}

/** Sxx 视频生成前的批准检查（试镜/无镜头号片段不参与）。 */
function videoApprovalIssues(project, args) {
  // 镜号：显式 shot_id > 表内镜号出现在标题里 > 兼容 Sxx（见 resolveShotId）。
  // 命名由 skill 决定，门只按 id 对账。
  const planForId = findShotPlan(project)
  let shotId = resolveShotId({ title: String(args.title || ''), explicit: args.shot_id, plan: planForId })
  if (!shotId && args.prompt_node) {
    const bank = (project.nodes || []).find((n) => n.id === args.prompt_node)
    shotId = resolveShotId({ title: bank?.title || '', plan: planForId })
  }
  if (!shotId) return []
  const issues = []
  const cards = assetCardsOf(project)
  if (cards.length && !approvalIsCurrent(project, 'assets')) {
    issues.push(`资产卡未全部人工锁定（${cards.length} 张，未锁：${cardsLabel(unapprovedCards(project)) || '—'}）。${approvalPatchHint(project, 'assets', '资产卡锁定', "canvas_approve(target='assets')")}`)
  }
  const plan = planForId
  if (plan?.node && !approvalIsCurrent(project, 'shotTable')) {
    issues.push(`镜头表未人工批准（须先跑 STEP 5.5 并在表格顶部写 shot-table self-check: passed）。${approvalPatchHint(project, 'shotTable', '镜头表', `canvas_approve(target='shotTable', nodeId='${plan.node.id}')`)}`)
  }
  const sb = storyboardNodeOf(project)
  if (sb && !approvalIsCurrent(project, 'storyboard')) {
    issues.push(`分镜未人工批准。${approvalPatchHint(project, 'storyboard', '分镜', `canvas_approve(target='storyboard', nodeId='${sb.id}')`)}`)
  }
  // 3D 白模路径：白模视频是这一镜的第一生成条件，必须先生成过、并对得上场景指纹。
  if (storyboardModeOf(project) === 'blockout3d') {
    const blk = blockoutNodeFor(project, shotId)
    if (!blk) {
      issues.push(`${shotId} 走 3D 白模路径（storyboardMode=blockout3d），但画布上没有它的白模视频 —— 先跑 blockout:build + blockout:film，把白模视频落到 params.blockout=true / params.shotId='${shotId}' 的节点上`)
    } else if (!approvalIsCurrent(project, 'blockout')) {
      issues.push(`白模视频未人工批准。${approvalPatchHint(project, 'blockout', '白模', "canvas_approve(target='blockout', nodeIds=[…])")}；改了场景要重渲，旧批准会因场景指纹变化自动作废`)
    }
  }
  return issues
}

/** 拼接前的片段批准检查。 */
function concatApprovalIssues(project, args) {
  const ids = (Array.isArray(args.nodes) ? args.nodes : []).filter((x) => typeof x === 'string' && x.trim())
  const shotIds = ids.filter((id) => {
    const n = (project.nodes || []).find((x) => x.id === id)
    return n && (isShotNode(n) || (n.kind === 'video' && shotIdFromText(n.title)))
  })
  if (!shotIds.length) return []
  const ap = approvalEntry(project, 'clips')
  const current = Number(ap?.configRev) === approvalConfigRev(project) && approvalHasProof(project, 'clips')
  const approved = new Set(current ? (ap?.nodeIds || []) : [])
  const missing = shotIds.filter((id) => !approved.has(id))
  if (!missing.length) return []
  return [`这些镜头还没有人工片段批准：${missing.join('、')}。${approvalPatchHint(project, 'clips', '片段', "canvas_approve(target='clips', nodeIds=[...])")}`]
}

/** 重渲/换媒体的片段：把它从 clips 批准里移除（内容变了，旧批准作废）。 */
function invalidateClipApproval(project, nodeId) {
  if (!project?.approvals?.clips) return
  const ap = project.approvals.clips
  ap.nodeIds = (Array.isArray(ap.nodeIds) ? ap.nodeIds : []).filter((id) => id !== nodeId)
  if (ap.nodeAsks && typeof ap.nodeAsks === 'object') delete ap.nodeAsks[nodeId]
  if (!ap.nodeIds.length) delete project.approvals.clips
}

/** 批准状态摘要（canvas_get_state 用）。 */
function approvalSummary(project) {
  const out = {}
  for (const target of APPROVAL_TARGETS) {
    const ap = approvalEntry(project, target)
    const entry = {
      approved: approvalIsCurrent(project, target),
      at: ap?.at || null,
      // autoApproved=true = 显式 unattended 自批（audit:session --strict 判红）
      autoApproved: ap ? ap.autoApproved === true : false,
      // hasAskProof=false = 账本在，但没有「人答过」的凭据（旧版账本/自批之外的缺证）
      hasAskProof: ap ? approvalHasProof(project, target) : false,
    }
    // assets / clips 才有 nodeIds；其余 target 不写 count —— 显式 undefined 会让工具输出
    // 的 JSON 往返不一致（宿主 lossless JSON 校验会直接报 "value is not lossless JSON"）。
    if (target === 'assets' || target === 'clips' || target === 'blockout') entry.count = (ap?.nodeIds || []).length
    out[target] = entry
  }
  return out
}

/**
 * 构造 tools/pre-execute 监听器：卡 → 表 → 视频 → 拼接 四道创作批准门。
 * 任何异常都放行（不阻塞生成）；但**不做连续 deny 降级**——批准是显式一次调用。
 */
function makeApprovalGateListener(ctx) {
  return async function approvalGateListener(exec, next) {
    try {
      if (!APPROVAL_GATE || !exec?.arguments) return next()
      if (String(process.env.DSH_SVS_APPROVAL_GATE || '').toLowerCase() === 'off') return next()
      const name = exec.name
      const args = exec.arguments
      const sid = args.sessionId || exec?.agent?.id
      if (!sid) return next()
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      if (!gateEnabled(project, 'approval')) return next()
      let issues = []
      const capability = String(args.capability || '')
      const isImageGen = name === 'comfy_generate_image'
        || (name === 'comfy_render' && (capability === 'image.text2image' || capability === 'image.image2image'))
      const isVideoGen = name === 'comfy_generate_video'
        || (name === 'comfy_render' && capability.startsWith('video.')
          && capability !== 'video.upscale' && capability !== 'video.interpolate' && capability !== 'video.regenerate')
      if (isImageGen) {
        issues = imageApprovalIssues(project, args)
      } else if (writesShotTable(name, args)) {
        issues = tableApprovalIssues(project)
      } else if (isVideoGen) {
        issues = videoApprovalIssues(project, args)
      } else if (name === 'video_concat') {
        issues = concatApprovalIssues(project, args)
      }
      if (!issues.length) return next()
      return {
        kind: 'deny',
        reason: `创作批准门未通过：${issues.join('；')}。批准账本：canvas_approve(target=assets|shotTable|storyboard|blockout|clips)；整体关闭：DSH_SVS_APPROVAL_GATE=off。`,
      }
    } catch {
      return next()
    }
  }
}

// ---------------------------------------------------------------------------
// Agent 工具（原生 ToolDefinition，parameters 用 JSON Schema）
// ---------------------------------------------------------------------------

function makeTools() {
  const imageRequestTool = {
    name: 'comfy_generate_image_request',
    description:
      '消费 character-refs 的插件出图请求 JSON（_requests/*.json），用插件的图片能力出图并写入画布。请求里的 prompt / negative / width / height / refs / seed 都由 skill 给出；本工具只负责解析、走 image.text2image / image.image2image、返回节点与文件。出图后用 character-refs record 登记回 asset.json。'
      + '**产物归属（一产物一 owner）**：本工具**默认不在画布上留可见卡**——参考图集的图属于「<角色> 参考图集」节点。owner 解析顺序：显式 `target_node_id` → 按请求 id 的 `<角色>` 找 `charrefs:<角色>` / 「<角色> 参考图集」；找到就把图写进该节点的 `values[field]`（`field` 缺省取首个 mediaList，`item` 如 { view:"front-full", label:"正面全身（锚点）", current:8, confirmed:false }），本次渲染节点标成辅助产物（不上画布）。**找不到 owner 也不建散图**：只返回文件并给 warning（先 `plan.mjs --allow-empty` 建出图集）。只有 `standalone:true`（临时单张图，不进图集）才建独立可见 image 卡。',
    parameters: {
      type: 'object',
      properties: {
        request_path: { type: 'string', description: '请求 JSON 路径（工作区内相对路径或绝对路径）' },
        title: { type: 'string', description: '画布节点标题（缺省用请求的 note/id）' },
        group: { type: 'string', description: '画布分组（缺省 use 请求 note 或 ungrouped）' },
        target_node_id: { type: 'string', description: '产物归属的 owner 节点 id。缺省按请求 id 的 `<角色>` 自动找 `charrefs:<角色>` / 「<角色> 参考图集」节点；找到就写回，找不到也不建可见散图。' },
        field: { type: 'string', description: 'owner 节点上的媒体字段 key（缺省取第一个 mediaList，再退第一个 media）' },
        item: { type: 'object', additionalProperties: true, description: 'mediaList 项（按 view/key/id/slot 找同一条并合并；`file` 由本工具写）。例：{ view:"front-full", label:"正面全身（锚点）", current:8, versions:[1,2,3], confirmed:false }' },
        standalone: { type: 'boolean', description: '默认 false：本次渲染节点只作中间产物，不上画布（参考图集的图属于图集节点）。传 true 才建一张独立的可见 image 卡（「临时单张图」才这么用）。' },
        aux: { type: 'boolean', description: '兼容旧参数：等价于 standalone=false（渲染节点标辅助产物）。' },
        sessionId: { type: 'string' },
        workspaceId: { type: 'string' },
      },
      required: ['request_path'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' },
          width: { type: 'number' }, height: { type: 'number' }, implementation: { type: 'string' }, tier: { type: 'string' },
          warnings: { type: 'array', items: { type: 'string' } },
          targetNodeId: { type: 'string' }, field: { type: 'string' }, written: { type: 'object' },
          autoOwner: { type: 'boolean' }, standalone: { type: 'boolean' },
          request: { type: 'object' }, error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (!value.ok) return text(`生成失败: ${value.error}`)
        const bits = [`已生成图片节点 ${value.nodeId}`]
        if (value.written && value.written.targetNodeId) {
          bits.push(`已写回 owner 节点 ${value.written.targetNodeId} · ${value.written.field}`
            + `（${value.written.created ? '新增' : '更新'}，共 ${value.written.count} 项${value.written.autoOwner ? '，owner 自动解析' : ''}；本次渲染节点不上画布）`)
        } else if (value.auxiliary) {
          bits.push('本次渲染节点不上画布（辅助产物）')
        } else if (value.standalone) {
          bits.push('standalone：已建独立 image 卡')
        }
        bits.push(mediaResultDetail(value))
        if (value.warnings && value.warnings.length) bits.push(`注意：${value.warnings.join('；')}`)
        return text(bits.join('\n'))
      },
    },
    async execute(args, exec) {
      try {
        const { root, sessionId } = resolveSessionRoot(ctx, args.sessionId, args.workspaceId, exec)
        const raw = String(args.request_path || '').trim()
        if (!raw) return { ok: false, error: '缺少 request_path' }
        const abs = isAbsolute(raw) ? resolve(raw) : resolve(root, raw)
        if (!inside(root, abs)) return { ok: false, error: `request_path 越界：${raw}` }
        if (!existsSync(abs)) return { ok: false, error: `请求文件不存在：${raw}` }
        const req = JSON.parse(await readFile(abs, 'utf8'))
        const warnings = []
        // 本工具是 character-refs 的专用出图通道：**默认不在画布上留可见卡**——
        // 参考图集的图属于图集节点（一产物一 owner），散图会让画布变成同名卡墙。
        // 只有显式 standalone:true（临时单张图）才建可见 image 节点。
        const standalone = args.standalone === true
        const character = String(req.id || '').split('/')[0].trim()
        // 产物归属：owner 节点与字段先校验再渲染，避免「渲染成功才发现写不回去」留下孤儿节点。
        const pre = await loadProject(root, sessionId)
        let target = null
        let targetId = String(args.target_node_id || '').trim()
        let autoOwner = false
        if (targetId) {
          target = pre.nodes.find((n) => n.id === targetId)
          if (!target) return { ok: false, error: `目标节点不存在：${targetId}` }
        } else if (!standalone && character) {
          target = pre.nodes.find((n) => n.params?.key === `charrefs:${character}`)
            || pre.nodes.find((n) => (n.title || '') === `${character} 参考图集`)
            || null
          if (target) { targetId = target.id; autoOwner = true }
        }
        let targetField = ''
        if (target) {
          const picked = pickMediaField(target, args.field)
          if (!picked.ok) return { ok: false, error: picked.error }
          targetField = String(picked.field.key)
        }
        let prompt = String(req.prompt || '').trim()
        if (!prompt) return { ok: false, error: '请求缺 prompt' }
        if (req.negative) {
          prompt += '\n\nAvoid: ' + String(req.negative)
          warnings.push('negative-merged: 当前图片能力没有独立 negative 槽，负面词已并入 prompt')
        }
        const refs = Array.isArray(req.refs) ? req.refs.map(String).filter(Boolean) : []
        const capability = refs.length ? 'image.image2image' : 'image.text2image'
        const r = await runRender(ctx, {
          capability,
          prompt,
          width: Number.isFinite(req.width) ? req.width : undefined,
          height: Number.isFinite(req.height) ? req.height : undefined,
          seed: Number.isFinite(req.seed) ? req.seed : undefined,
          ref_files: refs,
          title: args.title || req.note || req.id || '角色参考图',
          group: args.group || 'ungrouped',
          persist_prompt: false,
          sessionId,
          workspaceId: args.workspaceId,
          exec,
        })
        let written = null
        const auxiliary = !standalone
        if (auxiliary) {
          const project = await loadProject(root, sessionId)
          const renderNode = project.nodes.find((n) => n.id === r.node.id)
          if (target) {
            const live = project.nodes.find((n) => n.id === targetId)
            if (!live) return { ok: false, error: `目标节点不存在：${targetId}` }
            const staged = stageMedia(root, sessionId, CANVAS_DIR, r.node.media)
            if (staged.error) return { ok: false, error: staged.error }
            const existing = (live.params?.values?.[targetField] || []).find((x) => x && String(x.view) === String(req.view))
            const item = {
              ...(existing?.label ? { label: existing.label } : {}),
              ...(req.view ? { view: req.view } : {}),
              ...(args.item && typeof args.item === 'object' ? args.item : {}),
            }
            const w = writeMediaIntoNode(live, { field: targetField, item, mediaPath: staged.media })
            if (!w.ok) return { ok: false, error: w.error }
            written = { targetNodeId: targetId, field: w.field, kind: w.kind, created: w.created, count: w.count, autoOwner }
            if (renderNode) markWritebackSource(renderNode, { targetNodeId: targetId, field: w.field })
          } else {
            warnings.push(
              `未写回图集：画布上没有 owner 节点（charrefs:${character || '?'}）。图已生成，先 \`plan.mjs --allow-empty\` + canvas_apply 建出图集再重跑，或传 target_node_id；`
              + '本次渲染节点按辅助产物处理（不上画布），不会留散图。')
            if (renderNode) markWritebackSource(renderNode, { targetNodeId: '', field: '' })
          }
          await saveProject(root, sessionId, project)
        }
        return {
          ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath,
          width: r.node.params?.width || 0, height: r.node.params?.height || 0,
          implementation: r.node.params?.workflow || '', tier: r.node.params?.tier || '',
          warnings: [...(r.warnings || []), ...warnings],
          targetNodeId: targetId, field: targetField, written, autoOwner, auxiliary, standalone, request: req, error: '',
        }
      } catch (error) {
        return { ok: false, error: error?.message || String(error) }
      }
    },
  }

  const imageTool = {
    name: 'comfy_generate_image',
    description:
      '生成图片（**档位由项目配置 image.tier 决定，默认 balanced**；能力入参不接受 tier）。**模型/实现由配置决定**（设置页的档位选择 / cfg.preferred），调用方只表达能力（文生图 / 图生图）与内容：**不传 ref_nodes = 文生图（image.text2image）；传 ref_nodes = 图生图（image.image2image）**。产物写入会话画布并返回节点 id 与媒体相对路径（在「画布」tab 可见）。用于角色卡、场景卡、铅笔分镜等图片资产；改图 / 换装 / 风格迁移用 ref_nodes。角色卡按 STEP 0 的选择**只出一版**：`card_variant=three`（16:9 三视图横排）或 `card_variant=single`（一图一人正面全身，比例/面积自由）。不再强制两版、不再用 image_crop 裁单视图；需要另一版时用 i2i（ref_nodes=[已有卡]）派生。**分镜段的关键帧请用 canvas_generate_keyframe**（本工具出的图是独立 image 节点，不会回写段卡 cuts[i].picture）。触发词：生成图片/角色卡/场景卡/分镜图/改图。',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '图片提示词（含风格、角色/场景描述、负向约束）。只给 nodeId 且该节点有 params.needs 时可省略：服务端按 needs 解析并记入 build.inputs。' },
        width: { type: 'integer', description: '宽（可选；缺省按画布 aspectRatio × 档位默认面积推导）。与 area / long_side 互斥（同时给超过一类报 size-args-conflict）。' },
        height: { type: 'integer', description: '高（可选；只传一边时另一边按画布比例推导）。与 area / long_side 互斥。' },
        area: { type: 'number', description: '目标输出面积（MP，float，如 16.81）：按画布比例反解（面积守恒），再按实现原生区间夹取（超出会进 warnings）。与 width/height、long_side 互斥。缺省 = 档位默认面积 / 项目 imageCanvas。' },
        long_side: { type: 'integer', description: '目标长边（像素，会 snap 到 32 倍数）：按画布比例推导另一边，再按实现原生区间夹取。与 width/height、area 互斥。' },
        seed: { type: 'integer', description: '随机种子（可选，缺省随机）。' },
        steps: { type: 'integer', description: '采样步数（缺省取该档声明的步数）。' },
        guidance: { type: 'number', description: '引导强度（仅对声明了 guidance 注入点的实现生效，如 FLUX；Qwen 走 cfg=1 官方路径，传了会收到 warning）。' },
        count: { type: 'integer', description: '生成张数（1–4，默认 1）。' },
        ref_nodes: { type: 'array', items: { type: 'string' }, description: '参考图（可选，**传了就按图生图 image.image2image 解析**，不传 = 文生图 image.text2image）：画布图片节点 id、`节点id#字段[i]`（mediaList）、资产 id（character:luna / scene:bridge）、或工作区文件路径（canvas/<sid>/x.png、frames/f1.png、file:…）。**裸文件名（f1.png）不接受**。与 comfy_render 的 ref_nodes 同一口径；数量上限由实现清单声明。' },
        character: { type: 'string', description: '角色名（角色卡版本元数据：同一角色的 single / three 共用）。' },
        card_variant: { type: 'string', enum: ['single', 'three'], description: '角色卡形态标记：single=单视图正面全身 / three=三视图横排。' },
        asset_kind: { type: 'string', enum: ['character', 'scene', 'prop', 'none'], description: '显式声明这张图的资产类别（可选，**优先于按标题/分组自动识别**）。`character`/`scene`/`prop` = 契约产物，进 `approvals.assets` 账本并受「逐张锁定才出下一张」的批准门约束；**`none` = 非契约产物**（美术方向卡、色彩脚本、氛围板等）——不识别为资产卡、不进批准账本、不受资产批准门约束，也不入库。重出已有节点时缺省沿用该节点上次的声明，不传即继承。' },
        paired_node_id: { type: 'string', description: '配对节点 id（角色卡另一版）；两节点会互记 pairedNodeId。' },
        title: { type: 'string', description: '画布节点标题，如「主角卡·单视图」。' },
        group: { type: 'string', description: '画布分组（自由字符串，由流程 skill 定义；缺省 ungrouped）。' },
        nodeId: { type: 'string', description: '复用节点 id（更新而非新增）。**只能指向媒体节点**；指向卡片会被拒绝（见 attach_to）。' },
        attach_to: {
          type: 'object',
          description: '把结果直接写进某张卡片的媒体字段，不产生散图：{ nodeId, field?, item? }。与 nodeId 互斥。'
            + '写回后本次渲染节点标为辅助产物（不上画布）。',
          properties: {
            nodeId: { type: 'string', description: '目标卡片节点 id（entity）。' },
            field: { type: 'string', description: '目标媒体字段 key（缺省取第一个 mediaList，再退第一个 media）。' },
            item: { type: 'object', additionalProperties: true, description: 'mediaList 条目（按 view/key/id/slot 合并），如 { view: "image" }。' },
          },
          required: ['nodeId'],
        },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: [],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' }, mediaType: { type: 'string' }, bytes: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' }, implementation: { type: 'string' }, tier: { type: 'string' }, targetNodeId: { type: 'string' }, field: { type: 'string' }, attached: { type: 'boolean' }, warnings: { type: 'array', items: { type: 'string' } }, error: { type: 'string' } } },
      render: (_args, value) => text(value.ok
        ? (value.attached
          ? `已生成并写回卡片 ${value.targetNodeId} · ${value.field}\n${mediaResultDetail(value)}`
          : `已生成图片节点 ${value.nodeId}${imageSizeNote(value)}\n${mediaResultDetail(value)}`)
        : `生成失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        // P2.5 档 3：只给 nodeId（不传 prompt）且节点声明了 needs 时，服务端解析 prompt/参考。
        let needsGen = null
        if (!String(args.prompt || '').trim() && args.nodeId) {
          const { root, sessionId } = resolveSessionRoot(ctx, args.sessionId || exec?.agent?.id, args.workspaceId, exec)
          const project = await loadProject(root, sessionId)
          const node = project.nodes.find((n) => n.id === String(args.nodeId))
          if (node?.params?.needs) {
            needsGen = generationInput(node, { project, root })
            if (!needsGen?.prompt?.trim()) throw new Error('needs 解析出的提示词为空')
            if (needsGen.missingVerbatim?.length) throw new Error(`逐字槽缺失，不能生成：${needsGen.missingVerbatim.map((m) => m.role || m.ref).join('、')}`)
            args.prompt = needsGen.prompt
            args.ref_nodes = [...(Array.isArray(args.ref_nodes) ? args.ref_nodes : []), ...needsGen.refs]
          }
        }
        const needWarnings = (needsGen?.missing || []).map((m) => `needs 槽缺失：${m.role}（${m.reason}）`)
        // Q8 决策：同一入口承载 t2i / i2i —— **传了 ref_nodes 就是图生图**（其余参数原样透传）。
        const refNodes = Array.isArray(args.ref_nodes)
          ? args.ref_nodes.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean)
          : []
        const capability = refNodes.length ? 'image.image2image' : 'image.text2image'
        const attachTo = args.attach_to && typeof args.attach_to === 'object' && !Array.isArray(args.attach_to) ? args.attach_to : null
        if (attachTo && args.nodeId) {
          throw new Error('attach_to 与 nodeId 互斥：给卡片配图用 attach_to；重渲一张独立图片用 nodeId')
        }
        const r = await runRender(ctx, { ...args, ref_nodes: refNodes, capability, exec })
        if (attachTo) {
          const { root, sessionId } = resolveSessionRoot(ctx, args.sessionId || exec?.agent?.id, args.workspaceId, exec)
          const a = await attachMediaToOwner(root, sessionId, {
            targetNodeId: attachTo.nodeId,
            field: attachTo.field,
            item: attachTo.item || null,
            mediaPath: r.node.media,
            renderNodeId: r.node.id,
          })
          if (!a.ok) {
            return {
              ok: false, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes,
              width: r.node.params?.width || 0, height: r.node.params?.height || 0,
              implementation: r.implementation || '', tier: r.tier || '', warnings: r.warnings || [],
              error: `已生成但写回卡片失败：${a.error}（图片仍在画布上：${r.node.id}）`,
            }
          }
          await recordNeedsBuild(root, sessionId, r.node.id, needsGen)
          return {
            ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes,
            width: r.node.params?.width || 0, height: r.node.params?.height || 0,
            implementation: r.implementation || '', tier: r.tier || '',
            targetNodeId: a.targetNodeId, field: a.field, attached: true,
            warnings: [...(r.warnings || []), ...needWarnings], error: '',
          }
        }
        if (needsGen) {
          const { root, sessionId } = resolveSessionRoot(ctx, args.sessionId || exec?.agent?.id, args.workspaceId, exec)
          await recordNeedsBuild(root, sessionId, r.node.id, needsGen)
        }
        return {
          ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes,
          // 交付尺寸如实回报（契约 v2 §6.5：夹取/回退都进 warnings，不静默）
          width: r.node.params?.width || 0, height: r.node.params?.height || 0,
          implementation: r.implementation || '', tier: r.tier || '',
          warnings: [...(r.warnings || []), ...needWarnings], error: '',
        }
      } catch (error) {
        return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, width: 0, height: 0, warnings: [], error: error?.message || String(error) }
      }
    },
  }

  const videoTool = {
    name: 'comfy_generate_video',
    description:
      '用 ComfyUI 的 MiniMax H3 音视频模型生成单镜头视频（带声音）。两种路径：传 first_frame_node/last_frame_node（画布图片节点）→ 用 ImageToVideo 做首/末帧串联（同场景续接，身份/环境由首帧继承，改善过渡）；不传 → 用 ReferenceToVideo 并支持 ref_nodes（角色/场景卡）作参考绑定。**档位由项目配置 video.tier 决定**（默认 balanced），由注册表解析到具体实现——不会静默跨档替换。提示词默认存在视频节点自身的 params.prompt（传 prompt_node 或 persist_prompt:true 才落文本卡）。ref_variant 已废弃（v1.23）：参考图原样使用，角色卡形态由出卡流程决定。产物写入画布并返回节点 id + 媒体相对路径。用于单镜头视频。触发词：生成视频/单镜头/片段。',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '视频提示词（含每秒动作、镜头运动、说话人绑定等）。传了 prompt_node 时可省略（工具按 tier 从提示词库读对应段落）。' },
        prompt_node: { type: 'string', description: '提示词节点的画布文本节点 id（canvas_write_prompt 产物）。**节点正文就是提示词本身**（不分档）；生成后会把本次 prompt 写回该节点。' },
        persist_prompt: { type: 'boolean', description: '是否把提示词落到画布文本节点（默认 false：提示词存在产物节点自己的 params.prompt 里）。只有需要外部维护/共享提示词时才开。' },
        prompt_group: { type: 'string', description: '自动创建的提示词节点分组（缺省沿用视频节点 group）。' },
        type: { type: 'string', enum: Object.keys(VIDEO_SHAPES), description: '**必填**：单镜头视频的形状（条件路径）。r2v=参考绑定（传 ref_nodes=角色卡/场景卡；不许传 first/last_frame）；i2v=首末帧串联（传 first_frame_node，可选 last_frame_node；不许传 ref_nodes）。形状与"续接"正交：同场景续接 = type=r2v + continuity_from。' },
        ref_nodes: { type: 'array', items: { type: 'string' }, description: '参考图：画布图片节点 id（分镜帧节点形如 `kf-E01-01-0`）、`节点id#字段[i]`（mediaList，如 `<图集>#views[0]`）、`节点id#data.<路径>`（如 `storyboard:segment:E01-01#data.cuts.0.picture`）、资产 id（character:luna / scene:bridge）、或工作区文件路径（裸文件名不接受）。绑定身份/环境（一致性）。与 first/last_frame 二选一。角色卡可只传双版本中的任意一张，按 ref_variant 换版。' },
        audio_ref_nodes: { type: 'array', items: { type: 'string' }, description: '参考音频（H3 Ref2VA 的 <Audio N>）：≤3 段，每段 2–15s、总 ≤15s、单文件 ≤15MB。传画布音频节点 id / 画布视频节点 id（取其音轨）/ voice:（音频资产）/ clip:（视频资产）/ 工作区音频或视频文件路径。只在 type=r2v 生效，且必须同时传 ref_nodes（官方要求音频伴随视觉输入）；prompt 里要写 <Audio N> 声明。' },
        ref_video_nodes: { type: 'array', items: { type: 'string' }, description: '参考视频（H3 Ref2VA 的 ref_videos，白模/预演视频）：≤3 段，每段 2–15s @24fps。传画布视频节点 id、clip: 视频资产 id，或工作区视频文件路径。图的内部接线是 LoadVideo→GetVideoComponents→ref_videos.ref_video_N（该输入是 IMAGE 帧序列，不是 VIDEO）。只在 type=r2v 生效；与 first_frame_node / last_frame_node 互斥（i2v 没有该注入点）。prompt 里用 <Video 1> 声明并写 Reference lock，否则参考可能被忽略。' },
        first_frame_node: { type: 'string', description: '首帧：画布图片节点 id、`节点#字段[i]`、资产 id，或工作区文件路径（末帧串联：传上一镜末帧来接续）。' },
        last_frame_node: { type: 'string', description: '末帧：画布图片节点 id、`节点#字段[i]`、资产 id，或工作区文件路径（供下一镜首帧串联）。' },
        continuity_from: { type: 'string', description: '同场景续接（链式续接）：传**上一镜的画布视频节点 id**。选中的实现会消费上一镜的服务端 latent，逐帧钉住它的结尾、音频从接缝继续（画质无损、不需上传）。传了它=只要支持续接的实现（没有则显式报错，不会悄悄退回普通生成）；首次续接的那一镜本身也必须由支持续接的实现渲染。跨场景/首镜不要传。用 comfy_list_workflows 可查当前哪些实现支持续接。' },
        shot_id: { type: 'string', description: "镜号（**命名由 skill 决定，门不做格式假设**）：本镜在画布镜头表里那一行的「镜头编号」，任意字符串都行（`S03` / `E01-10` / `镜头-12`…）。传了它，镜头表一致性门 / 创作批准门 / 地理门就按这个 id 精确对账；不传则退回「标题里包含表内镜号」与「标题里的 Sxx」两种兼容识别。" },
        width: { type: 'integer', description: '宽，显式传入则优先采用（snap 到 32 倍数）；缺省按画布 aspectRatio 推导，默认 1344。fast/quality 均支持任意比例。**例外**：若该档解析到的实现锁定了自己的原生分辨率（放大类实现），本参数不生效，交付尺寸由该实现决定，返回里会带 warnings 说明。' },
        height: { type: 'integer', description: '高，显式传入则优先采用（snap 到 32 倍数）；缺省按画布 aspectRatio 推导，默认 768。fast/quality 均支持任意比例。**例外**：若该档解析到的实现锁定了自己的原生分辨率（放大类实现），本参数不生效，交付尺寸由该实现决定，返回里会带 warnings 说明。' },
        length: { type: 'integer', description: '帧数（24fps；124≈5s，步进 17）。默认 124。' },
        seed: { type: 'integer', description: '随机种子（可选）。' },
        steps: { type: 'integer', description: '采样步数，默认 20（fast 档强制 4）。' },
        title: { type: 'string', description: '画布节点标题，如「S01 片段」。' },
        group: { type: 'string', description: '画布分组（自由字符串，由流程 skill 定义；缺省 ungrouped）。' },
        nodeId: { type: 'string', description: '复用节点 id。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['type'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' }, mediaType: { type: 'string' }, bytes: { type: 'number' }, tier: { type: 'string' }, implementation: { type: 'string' }, resolution: { type: 'string' }, warnings: { type: 'array', items: { type: 'string' } }, promptNodeId: { type: 'string' }, promptTier: { type: 'string' }, promptFallback: { type: 'string' }, audioRefs: { type: 'array', items: { type: 'object' } }, error: { type: 'string' } } },
      render: (_args, value) => text(value.ok
        ? `已生成视频节点 ${value.nodeId}${renderResolutionNote(value)}${promptBankNote(value)}\n${mediaResultDetail(value)}`
        : `生成失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        // 形状**必须显式声明**（type=r2v|i2v）：不再按"传没传 first_frame"猜能力，
        // 否则两个都传时会把参数静默丢掉（i2v 清单没有参考图槽位）。
        const capability = args.type ? VIDEO_SHAPES[args.type]?.capability : null
        if (!capability) {
          return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, tier: '', implementation: '', resolution: '', warnings: [], promptNodeId: '', promptTier: '', promptFallback: '', audioRefs: [], error: `缺少或非法的 type：${args.type === undefined ? '必须显式声明' : String(args.type)}。type=r2v（参考绑定：ref_nodes=角色卡/场景卡）或 type=i2v（首帧/末帧串联：first_frame_node，可选 last_frame_node）。同场景续接用 type=r2v + continuity_from=上一镜节点 id。` }
        }
        const hasPrompt = typeof args.prompt === 'string' && args.prompt.trim() !== ''
        // P2.5 档 3：只给 nodeId（不传 prompt / prompt_node）且节点有 needs → 服务端解析。
        let needsGen = null
        const needWarnings = []
        if (!hasPrompt && !args.prompt_node && args.nodeId) {
          const { root, sessionId } = resolveSessionRoot(ctx, args.sessionId || exec?.agent?.id, args.workspaceId, exec)
          const project = await loadProject(root, sessionId)
          const node = project.nodes.find((n) => n.id === String(args.nodeId))
          if (node?.params?.needs) {
            needsGen = generationInput(node, { project, root })
            if (!needsGen?.prompt?.trim()) throw new Error('needs 解析出的提示词为空')
            if (needsGen.missingVerbatim?.length) throw new Error(`逐字槽缺失，不能生成：${needsGen.missingVerbatim.map((m) => m.role || m.ref).join('、')}`)
            args.prompt = needsGen.prompt
            if (args.type === 'r2v') args.ref_nodes = [...(Array.isArray(args.ref_nodes) ? args.ref_nodes : []), ...needsGen.refs]
            else if (needsGen.refs.length) needWarnings.push('needs 的 attach 槽在 i2v 下被忽略（i2v 不接受参考图）')
            for (const m of needsGen.missing || []) needWarnings.push(`needs 槽缺失：${m.role}（${m.reason}）`)
          }
        }
        if (!hasPrompt && !args.prompt && !args.prompt_node && !args.nodeId && !args.title) {
          return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, tier: '', implementation: '', resolution: '', warnings: [], promptNodeId: '', promptTier: '', promptFallback: '', audioRefs: [], error: '缺少 prompt：请传 prompt，或传 prompt_node（分档提示词节点），或复用同一个 nodeId / 同标题（会读回该镜上次持久化的提示词）' }
        }
        const r = await runRender(ctx, { ...args, capability, exec })
        if (needsGen) {
          const { root, sessionId } = resolveSessionRoot(ctx, args.sessionId || exec?.agent?.id, args.workspaceId, exec)
          await recordNeedsBuild(root, sessionId, r.node.id, needsGen)
        }
        return { ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes, tier: r.tier || '', implementation: r.implementation || '', resolution: r.resolution || '', warnings: [...(r.warnings || []), ...needWarnings], promptNodeId: r.promptNodeId || '', promptTier: r.promptTier || '', promptFallback: r.promptFallback || '', audioRefs: r.audioRefs || [], error: '' }
      } catch (error) {
        return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, tier: '', implementation: '', resolution: '', warnings: [], promptNodeId: '', promptTier: '', promptFallback: '', audioRefs: [], error: error?.message || String(error) }
      }
    },
  }


  const listNodesTool = {
    name: 'canvas_list_nodes',
    description:
      '列出会话画布的节点（含分组、状态、媒体相对路径）。'
      + '**默认不列辅助产物**（自检抽帧、已写回 owner 节点的生成源等：它们不是画布内容）；排查时传 includeAux=true。',
    parameters: {
      type: 'object',
      properties: {
        includeAux: { type: 'boolean', description: '是否包含辅助产物（自检帧）。缺省 false。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: [],
    },
    output: {
      schema: { type: 'object', properties: { nodes: { type: 'array', items: { type: 'object' } }, hiddenAux: { type: 'number' } } },
      render: (_args, value) => {
        const lines = (Array.isArray(value.nodes) ? value.nodes : []).map((n) => `${n.kind}\t${n.group}\t${n.id}\t${n.title}\t${n.status}`)
        const note = value.hiddenAux ? `\n（另隐藏 ${value.hiddenAux} 个辅助产物：自检抽帧 / 已写回 owner 的生成源，includeAux=true 可看）` : ''
        return text((lines.join('\n') || '(空画布)') + note)
      },
    },
    async execute(args, exec) {
      const sid = args.sessionId || exec?.agent?.id
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      // 辅助产物（自检抽帧）默认不列出：它们不是画布内容。
      // 需要排查自检证据时传 includeAux: true。
      const all = Array.isArray(project.nodes) ? project.nodes : []
      const nodes = args.includeAux === true ? all : all.filter((n) => !isAuxNode(n))
      return { nodes, hiddenAux: all.length - nodes.length }
    },
  }


  // =====================================================================
  // canvas_put / canvas_pull / canvas_get —— 画布三件套（重构期 5）
  //
  // 用户定的原则：**skill 决定何时写、写什么、顺序、依赖谁；
  // 插件只规定节点类型、写入参数、记录元数据与依赖关系。**
  // 所以这三个工具**不解析任何片型 JSON、不做投影、不判断粒度**。
  // =====================================================================
  const canvasPutTool = {
    name: 'canvas_put',
    description:
      '**画布唯一写入入口**（skill 主动调用）。skill 决定写什么、什么顺序、依赖谁；'
      + '插件只校验类型、按 (title, group) 幂等 upsert、记录依赖边与元数据。'
      + '节点类型：text / table / image / video / audio / page / entity（page = 嵌入 HTML，旧 report 别名；entity 是结构化节点，form 只是编辑态，不是类型）。'
      + '`depends_on` 显式声明上游节点 → 依赖图据此建边（不再从生成参数反推）。'
      + '`editable` / `readonly` 声明哪些字段人能改、哪些由脚本维护（画布据此渲染）。'
      + '重跑同一批不产生重复节点。触发词：写画布/落画布/上画布。',
    parameters: {
      type: 'object',
      properties: {
        nodes: {
          type: 'array',
          description: '要写入的节点。按数组顺序创建（order 依次递增）。',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ACCEPTED_KINDS, description: '节点类型（report 为旧别名，新写入请用 page）。' },
              title: { type: 'string', description: '节点标题（幂等 upsert 的键，与 group 一起定位）。' },
              group: { type: 'string', description: '画布分组。' },
              content: { type: 'string', description: 'text/table 的正文。' },
              path: { type: 'string', description: 'image/video/audio 的媒体文件（工作区内相对路径；会自动拷进 canvas/<sid>/）。' },
              html: { type: 'string', description: 'page 的 HTML 文件（工作区内相对路径；会自动拷进 canvas/<sid>/ 才能被 iframe 读取）。' },
              height: { type: 'integer', description: 'page 嵌入高度（px，缺省 900）。' },
              depends_on: {
                type: 'array', items: { type: 'string' },
                description: '上游节点 id 列表。**skill 显式声明依赖**，依赖图据此建边。',
              },
              editable: {
                type: 'array', items: { type: 'string' },
                description: '人能改的字段名（画布渲染成编辑框）。改后 skill 用 canvas_pull 拉回。',
              },
              readonly: {
                type: 'array', items: { type: 'string' },
                description: '脚本维护的字段名（画布只读展示，改了也会被下次重算覆盖）。',
              },
              values: {
                type: 'object',
                description: 'editable 字段的当前值，形如 {frame:"中景，浓雾…"}。skill 写入时同时给出初值。',
              },
              meta: { type: 'object', description: '任意元数据（skill 自定义，插件原样保存）。' },
              source: {
                type: 'object',
                description: '**数据坐标**（双向同步的锚点）：这个节点对应 skill JSON 的哪一格。'
                  + '给了它，画布上的 `values` 一改就自动写回该 JSON 的 `fields`；'
                  + 'skill 重跑时也照这个坐标原地更新，不会产生重复节点。'
                  + '格式：{dataset, path, fields}，path 支持 episodes[0].scenes[1] 与 /episodes/0 两种写法。',
                properties: {
                  dataset: { type: 'string', description: '数据集名（对应 datasets 注册表里的 key）。' },
                  path: { type: 'string', description: 'JSON 路径，如 episodes[0] 或 characters[2]。' },
                  fields: {
                    type: 'array', items: { type: 'string' },
                    description: '本节点可改字段 → 回写目标键（支持点号嵌套，如 persona.appearance）。',
                  },
                },
                required: ['dataset', 'path'],
              },
              data: {
                type: 'object',
                description: '复合节点（stage / character）的结构化载荷，由前端渲染。'
                  + 'stage = {scene:{...}, items:[{name,plan}], places:[{name,item,side,along,posture,facing}]}；'
                  + 'character = {name, oneLiner, layers:{face,hair,build,skin}, outfit, voice, views:[{id,media,v}], prompt}',
              },
              key: { type: 'string', description: '稳定幂等键（form/page 由 canvas_apply 写入；同一 key 重跑原地更新）。' },
              layout: { type: 'string', description: 'form 的布局预设：default / segment / map / gallery。' },
              fields: {
                type: 'array',
                description: 'form 的字段 schema：{key,label,type,path,editable,rows,options,item,derive}。',
                items: { type: 'object', properties: {} },
              },
              base: { type: 'object', description: '字段基线指纹 {字段key:{hash,rev}}（canvas_apply 维护）。' },
              derived: { type: 'object', description: '只读派生值（如总时长），由 skill 计算。' },
              page: {
                type: 'object',
                description: 'page 节点的 HTML：{file,height} 或 {globs,height}。报告类内容统一用 page，不再用 report。',
                properties: {
                  file: { type: 'string' }, globs: { type: 'array', items: { type: 'string' } },
                  height: { type: 'integer' }, optional: { type: 'boolean' },
                },
              },
              nodeId: { type: 'string', description: '显式指定节点 id（更新而非新增）。' },
              upsert: { type: 'boolean', description: '是否按 (title, group) upsert（缺省 true）。' },
              exportFiles: { type: 'boolean', description: 'text/table 是否导出 .html 交付文件（缺省 true；批量写中间产物时传 false 省掉渲染开销）。' },
            },
            required: ['kind', 'title'],
          },
        },
        order: { type: 'array', items: { type: 'string' }, description: '分组展示顺序。' },
        dryRun: { type: 'boolean', description: '只校验不写。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: ['nodes'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          nodes: { type: 'array' },
          byKey: { type: 'object', additionalProperties: true },
          orphans: { type: 'array', items: { type: 'object', additionalProperties: true } },
          warnings: { type: 'array' },
          error: { type: 'string' },
        },
      },
      render: (_args, v) => {
        // 失败时也要把**每个节点的原因**列出来：只说「1 个节点写入失败」等于没说，
        // 调用方（尤其 agent）拿不到「为什么」，只能盲猜重试。
        const lines = [`${v.ok ? '写入' : '写画布失败'}：${(v.nodes || []).length} 个节点${v.error ? `（${v.error}）` : ''}`]
        for (const n of v.nodes || []) {
          const mark = n.action === 'created' ? '+' : n.action === 'updated' ? '~' : '✗'
          lines.push(`  ${mark} ${String(n.kind).padEnd(6)} ${n.title}${n.nodeId ? `  → ${n.nodeId.slice(0, 8)}` : ''}${n.error ? `  失败：${n.error}` : ''}`)
        }
        for (const w of v.warnings || []) lines.push(`  ⚠ ${w}`)
        return text(lines.join('\n'))
      },
    },
    async execute(args, exec) {
      const warnings = []
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const specs = Array.isArray(args.nodes) ? args.nodes : []
        const project = await loadProject(root, sid)
        const results = []
        const byKey = {}

        for (const spec of specs) {
          const bad = validatePutNode(spec)
          if (bad) { results.push({ kind: spec.kind || '', title: spec.title || '', nodeId: '', action: 'failed', error: bad }); continue }
          const kind = canonicalKind(spec.kind)
          // 3D 白模顺序门：blockout3d 下没有 3D 蓝图就写镜头表，会跳过 STEP 3.8。
          if (kind === 'table' && parseShotTableContent(String(spec.content || ''))
            && storyboardModeOf(project) === 'blockout3d' && !hasBlockoutBlueprint(project)
            && String(process.env.DSH_SVS_BLOCKOUT_ORDER_GATE || '').toLowerCase() !== 'off') {
            results.push({ kind: spec.kind, title: spec.title, nodeId: '', action: 'failed', error: '3D 白模顺序门：blockout3d 下先写镜头表会跳过 STEP 3.8（3D 几何与代表帧）。先补「空间地理卡」的 ```json 3D 蓝图 → blockout:build 建 set → blockout:still 代表帧 → blockout:check，再写镜头表；或改回 text（canvas_set_state(storyboardMode=\'text\')）。' })
            continue
          }
          // 载荷落地（dryRun 只校验存在，**不拷贝**——以前 dryRun 也会把文件拷进 canvas/）
          let media
          let page
          if (kind === 'page') {
            const htmlRel = spec.html || spec.page?.file || spec.report?.file
            const insideCanvas = String(htmlRel || '').startsWith(`${CANVAS_DIR}/${sid}/`)
            let file = htmlRel
            if (!insideCanvas) {
              if (args.dryRun) {
                const abs = resolve(root, String(htmlRel || ''))
                if (!htmlRel || !existsSync(abs)) { results.push({ kind, title: spec.title, nodeId: '', action: 'failed', error: `报告文件不存在：${htmlRel || '(空)'}` }); continue }
                file = htmlRel
              } else {
                const st = stageReport(root, sid, CANVAS_DIR, htmlRel)
                if (st.error) { results.push({ kind, title: spec.title, nodeId: '', action: 'failed', error: st.error }); continue }
                file = st.file
              }
            }
            page = {
              ...(spec.page || spec.report || {}),
              file,
              // 原位置（相对工作区根）：画布内嵌 HTML 时按它解析相对图片路径
              source: String(htmlRel || file || ''),
              height: Number.isInteger(spec.page?.height || spec.height) ? (spec.page?.height || spec.height) : 900,
            }
          } else if (['image', 'video', 'audio'].includes(kind)) {
            // 只改元数据（meta / depends_on / 分组）时**允许不传 path**：沿用已有媒体。
            // 这条以前是硬失败——`canvas_put({nodeId, meta})` 写不进去，产物的归属信息
            // （segmentKey / planId / 依赖边）就没法补，D5 的 provenance 也就落不了地。
            const prevNode = project.nodes.find((n) => (spec.nodeId && n.id === spec.nodeId)
              || (n.title === String(spec.title || '') && (n.group || DEFAULT_GROUP) === String(spec.group || DEFAULT_GROUP)))
            const relIn = spec.path || spec.media
            if (!relIn && prevNode?.media) {
              media = prevNode.media
            } else if (!relIn) {
              results.push({ kind, title: spec.title, nodeId: '', action: 'failed', error: `${kind} 节点需要 path（媒体文件）；若只想改元数据，请传已有节点的 nodeId` })
              continue
            } else {
              if (args.dryRun) {
                const abs = resolve(root, String(relIn || ''))
                if (!existsSync(abs)) { results.push({ kind, title: spec.title, nodeId: '', action: 'failed', error: `媒体文件不存在：${relIn}` }); continue }
                media = relIn
              } else {
                const st = stageMedia(root, sid, CANVAS_DIR, relIn)
                if (st.error) { results.push({ kind, title: spec.title, nodeId: '', action: 'failed', error: st.error }); continue }
                media = st.media
              }
            }
          }
          const prevTitle = spec.title
          if (args.dryRun) { results.push({ kind: spec.kind, title: prevTitle, nodeId: spec.nodeId || '(new)', action: spec.nodeId ? 'updated' : 'created' }); continue }
          // 记下改前的内容哈希（批准失效要靠它判断"内容是不是真变了"）
          const before = project.nodes.find((n) => n.id === spec.nodeId
            || (n.title === String(spec.title) && (n.group || DEFAULT_GROUP) === String(spec.group || DEFAULT_GROUP)))
          const prevHash = before?.content ? textHash(before.content) : ''
          try {
            const { node, created } = putNodeInProject(project, {
              kind, title: spec.title, group: spec.group, nodeId: spec.nodeId,
              upsert: spec.upsert, content: spec.content, media, page,
              meta: spec.meta, dependsOn: spec.depends_on,
              editable: spec.editable, readonly: spec.readonly, values: spec.values,
              data: spec.data, source: spec.source, fields: spec.fields, base: spec.base,
              key: spec.key, layout: spec.layout, derived: spec.derived,
            })
            // 内容变了 → 对应的创作批准失效（表/分镜批准绑定内容哈希）
            if (!project.approvals) project.approvals = {}
            const nowHash = textHash(String(node.content ?? ''))
            if (node.kind === 'table' && parseShotTableContent(String(node.content ?? '')) && prevHash !== nowHash) delete project.approvals.shotTable
            if (node.kind === 'text' && /分镜/.test(String(node.title || '')) && prevHash !== nowHash) delete project.approvals.storyboard
            // 文本/表格节点导出 .html 交付文件（随 pre-ask 钩子送达飞书；失败不阻塞写入）
            if ((node.kind === 'text' || node.kind === 'table') && textExportEnabled() && spec.exportFiles !== false && kind !== 'page') {
              try {
                const out = await exportTextNode(root, sid, node.id, node.title, node.kind, node.group, node.content)
                node.file = out.rel
              } catch (error) {
                warnings.push(`文本节点导出失败（不影响写入）：${node.title} — ${error?.message || String(error)}`)
              }
            }
            results.push({ kind: node.kind, title: node.title, nodeId: node.id, action: created ? 'created' : 'updated' })
            if (spec.key) byKey[spec.key] = node.id
          } catch (error) {
            results.push({ kind: spec.kind, title: prevTitle, nodeId: '', action: 'failed', error: error?.message || String(error) })
          }
        }

        if (!args.dryRun) {
          if (Array.isArray(args.order) && args.order.length) project.settings = { ...(project.settings || {}), groupOrder: args.order }
          await saveProject(root, sid, project)
        }
        const failed = results.filter((r) => r.action === 'failed')
        return { ok: failed.length === 0, nodes: results, byKey, warnings, error: failed.length ? `${failed.length} 个节点写入失败` : '' }
      } catch (error) {
        return { ok: false, nodes: [], byKey: {}, warnings, error: error?.message || String(error) }
      }
    },
  }

  // canvas_apply：skill 产出的 canvas-plan.json → 画布节点（投影 + 三方合并）。
  // 与 canvas_put 的分工：canvas_put 是底层写入口；canvas_apply 是 skill 流程的唯一投影入口，
  // 负责校验 plan、注册数据集、按 key 幂等、算字段基线、报告冲突。
  const canvasApplyTool = {
    name: 'canvas_apply',
    description:
      '按 skill 产出的 **canvas-plan.json** 投影到画布（skill 流程唯一入口）。'
      + '校验 plan、注册数据集（source 坐标的锚）、按稳定 key 幂等 upsert、计算字段基线 baseHash；'
      + '不认识的片型结构一概不解析。dryRun 只返回将创建/更新/冲突的清单。'
      + '重跑同一份 plan 不产生重复节点；人改过的字段（dirty）不会被 plan 覆盖，同字段两边都改会报冲突。'
      + '触发词：投影/apply/落画布。',
    parameters: {
      type: 'object',
      properties: {
        planPath: { type: 'string', description: 'canvas-plan.json 的路径（工作区内相对路径）。与 plan 二选一。' },
        plan: { type: 'object', description: '直接传 plan 对象（调试/测试用）。与 planPath 二选一。' },
        dryRun: { type: 'boolean', description: '只校验与 diff，不写画布/不注册数据集。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          created: { type: 'integer' },
          updated: { type: 'integer' },
          unchanged: { type: 'integer' },
          conflicts: { type: 'array' },
          nodes: { type: 'array' },
          byKey: { type: 'object', additionalProperties: true },
          warnings: { type: 'array' },
          error: { type: 'string' },
        },
      },
      render: (_a, v) => {
        if (!v.ok && v.error) return text(`投影失败: ${v.error}`)
        const out = [
          `投影完成：新建 ${v.created || 0} · 更新 ${v.updated || 0} · 未变 ${v.unchanged || 0} · 冲突 ${(v.conflicts || []).length}`,
        ]
        for (const c of v.conflicts || []) out.push(`  ⚠ 冲突 ${c.title}：${c.reason || (c.fields || []).map((f) => f.field).join(' / ')}`)
        if (Array.isArray(v.orphans) && v.orphans.length) out.push(`  ⚠ 孤儿节点 ${v.orphans.length} 个（本数据集里已不在本次 plan 中，未删除）：${v.orphans.map((x) => x.title || x.nodeId).join(' / ')}`)
        for (const w of v.warnings || []) out.push(`  · ${w}`)
        return text(out.join('\n'))
      },
    },
    async execute(args, exec) {
      const warnings = []
      const conflicts = []
      const results = []
      const byKey = {}
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        let plan = args.plan
        let planRel = ''
        if (!plan) {
          const loaded = loadPlanFile(root, args.planPath)
          if (!loaded.ok) return { ok: false, created: 0, updated: 0, unchanged: 0, conflicts, nodes: [], byKey, warnings, error: loaded.error }
          plan = loaded.plan
          planRel = loaded.rel
        }
        const check = validatePlan(plan)
        if (check.errors.length) {
          return { ok: false, created: 0, updated: 0, unchanged: 0, conflicts, nodes: [], byKey, warnings: check.warnings, error: `plan 校验失败：${check.errors.slice(0, 6).join('；')}` }
        }
        warnings.push(...check.warnings)
        const dsPath = resolvePlanPath(root, plan.dataset.path)
        if (dsPath.error) return { ok: false, created: 0, updated: 0, unchanged: 0, conflicts, nodes: [], byKey, warnings, error: dsPath.error }
        const read = readDataset(root, { jsonPath: dsPath.rel })
        if (!read.ok) return fail(read.error)
        const datasetName = String(plan.dataset.name)
        const project = await loadProject(root, sid)
        const prevDs = datasetOf(project, datasetName) || {}
        // 数据集重绑保护：同名数据集指向了**另一个文件**，多半是换了作品/换了文件，
        // 静默换绑会让同一会话里两套数据互相覆盖（旧节点的 source.path 全指错对象）。
        // 默认拦下；plan 显式写 dataset.rebind: true 才允许。
        if (prevDs.jsonPath && prevDs.jsonPath !== dsPath.rel && plan.dataset.rebind !== true) {
          conflicts.push({
            dataset: datasetName,
            reason: `数据集「${datasetName}」已绑定到 ${prevDs.jsonPath}，本次是 ${dsPath.rel}。`
              + '同一个会话里换绑会让旧节点指向错误的文件；确认要换绑请在 plan.dataset 里写 rebind: true（或换一个新的 dataset.name）。',
          })
          return {
            ok: false, created: 0, updated: 0, unchanged: 0,
            conflicts, nodes: [], byKey, warnings,
            error: `数据集重绑被拦下：${datasetName}（${prevDs.jsonPath} → ${dsPath.rel}）`,
          }
        }
        const dsEntry = { jsonPath: dsPath.rel, rev: Number(prevDs.rev) || 0, sha256: read.sha256 }
        const baseDir = dirname(dsPath.abs)

        // page 节点的 HTML：解析 file/globs → 拷进 canvas/<sid>/（iframe 只伺服这个目录）
        const pageFiles = new Map()
        for (const pn of plan.nodes) {
          if (canonicalKind(pn.kind) !== 'page') continue
          const page = pn.page || {}
          let file = page.file ? String(page.file) : ''
          if (!file) {
            const hit = findPageFile(root, baseDir, page.globs)
            if (hit) file = hit.file
          }
          if (!file) {
            if (page.optional) { warnings.push(`page 节点「${pn.title}」找不到 HTML，按 optional 跳过`); continue }
            return finish(false, `page 节点「${pn.title}」找不到 HTML（globs: ${(page.globs || []).join(', ')}）`)
          }
          let staged = file
          let source = file
          if (!String(file).startsWith(`${CANVAS_DIR}/${sid}/`)) {
            if (args.dryRun) {
              staged = file
            } else {
              const st = stageReport(root, sid, CANVAS_DIR, file)
              if (st.error) return finish(false, st.error)
              staged = st.file
              source = st.source || file
            }
          }
          pageFiles.set(pn.key, { ...page, file: staged, source, height: Number(page.height) || 1200 })
        }

        // 附件字段（media / mediaList）：把工作区里的外部文件拷进 canvas/<sid>/，
        // 再把值改写成画布可伺服的路径。媒体路由只伺服 canvas/，这里不做就会 403。
        function stageMediaValue(v) {
          if (typeof v === 'string') {
            const st = stageMedia(root, sid, CANVAS_DIR, v)
            if (st.error) throw new Error(st.error)
            return st.media
          }
          if (Array.isArray(v)) return v.map(stageMediaValue)
          if (v && typeof v === 'object') {
            const out = { ...v }
            for (const key of ['file', 'media', 'path', 'src']) {
              if (typeof out[key] === 'string' && out[key]) {
                const st = stageMedia(root, sid, CANVAS_DIR, out[key])
                if (st.error) throw new Error(st.error)
                out[key] = st.media
                break
              }
            }
            return out
          }
          return v
        }
        function stageSpecMedia(spec) {
          if (!spec || !Array.isArray(spec.fields)) return
          for (const f of spec.fields) {
            if (!['media', 'mediaList'].includes(String(f.type))) continue
            if (spec.values && f.key in spec.values) spec.values[f.key] = stageMediaValue(spec.values[f.key])
          }
        }

        function finish(ok, error) {
          return { ok: ok && conflicts.length === 0, created: results.filter((r) => r.action === 'created').length, updated: results.filter((r) => r.action === 'updated').length, unchanged: results.filter((r) => r.action === 'unchanged').length, conflicts, nodes: results, byKey, warnings, error: error || (conflicts.length ? `${conflicts.length} 个节点字段冲突，未写入` : '') }
        }
        function fail(error) { return finish(false, error) }

        for (const pn of plan.nodes) {
          let spec
          if (canonicalKind(pn.kind) === 'page') {
            const declared = pn.page && typeof pn.page === 'object' ? pn.page : {}
            const resolved = pageFiles.get(pn.key)
            const hasReport = Array.isArray(declared.report?.blocks) && declared.report.blocks.length > 0
            // P2：报告节点可以只有数据（page.report）没有 HTML；有 HTML 时把数据一并带上，
            // 画布优先渲染数据，HTML 只作导出物。
            const page = resolved
              ? { ...resolved, ...(hasReport ? { report: declared.report } : {}) }
              : (hasReport ? { ...declared } : null)
            if (!page) { results.push({ key: pn.key, title: pn.title, action: 'skipped', reason: 'page optional 未找到 HTML' }); continue }
            if (page.report) {
              const vr = validateReport(page.report)
              for (const e of vr.errors.slice(0, 5)) warnings.push(`节点「${pn.title}」报告数据：${e}`)
              for (const w of vr.warnings.slice(0, 5)) warnings.push(`节点「${pn.title}」报告数据：${w}`)
            }
            spec = {
              kind: 'page', title: String(pn.title), group: String(pn.group || DEFAULT_GROUP),
              key: String(pn.key), page, meta: { ...(pn.meta || {}), planKey: String(pn.key) },
              fields: [], values: {}, base: {}, derived: {}, source: null, layout: '',
            }
          } else {
            const built = buildNodeSpec(pn, { json: read.json, datasetName, datasetRev: dsEntry.rev })
            if (!built.ok) return finish(false, built.error)
            spec = built.spec
          }
          if (!args.dryRun && spec.kind !== 'page') {
            try { stageSpecMedia(spec) } catch (error) { return finish(false, error?.message || String(error)) }
          }
          // 媒体节点（image/video/audio）：把工作区文件拷进 canvas/<sid>/ 再写节点，
          // 否则画布媒体路由（只伺服 canvas/）读不到。dryRun 不落地。
          if (!args.dryRun && (spec.kind === 'image' || spec.kind === 'video' || spec.kind === 'audio')) {
            const st = stageMedia(root, sid, CANVAS_DIR, spec.media)
            if (st.error) return finish(false, `节点「${spec.title}」的媒体落地失败：${st.error}`)
            spec.media = st.media
          }
          // 认领顺序：稳定业务 ID → 稳定 key → 标题/分组 → 数据坐标（旧投影兼容）。
          // entityId 排最前，数组下标 key 因重排而漂也不会把旧卡挪给别的对象。
          const existing = (spec.entityId ? project.nodes.find((n) => String(n.params?.entityId || '') === String(spec.entityId)) : null)
            || project.nodes.find((n) => n.params?.key === spec.key)
            || project.nodes.find((n) => n.title === spec.title && (n.group || DEFAULT_GROUP) === String(spec.group || DEFAULT_GROUP))
            // 旧版投影（apply-canvas-spec）没有 key：按数据坐标认领，避免重跑产生第二套节点
            || (spec.source ? project.nodes.find((n) => n.params?.source?.dataset === spec.source.dataset && n.params?.source?.path === spec.source.path) : null)
          // 业务身份断言：source.path 指向的对象必须仍是期望的业务 id。
          // 触发场景：数组插入/重排、换了作品但复用了数据集名 —— 不拦就会把旧卡/旧图错绑到新对象。
          if (spec.source?.expectedId) {
            const at = getPath(read.json, spec.source.path)
            const idField = spec.source.expectedIdField || 'id'
            const got = at.ok ? getPath(at.value, idField) : { ok: false, reason: at.reason }
            if (!got.ok || String(got.value) !== String(spec.source.expectedId)) {
              conflicts.push({
                key: spec.key, title: spec.title, fields: [],
                reason: `数据身份不匹配：${spec.source.path}.${idField}=${got.ok ? JSON.stringify(got.value) : '（缺）'}，期望 ${spec.source.expectedId}（数组可能被重排或换了作品）`,
              })
              results.push({ key: spec.key, title: spec.title, action: 'conflict' })
              continue
            }
          }
          if (existing && canonicalKind(existing.kind) !== canonicalKind(spec.kind)) {
            // text → form 的迁移只有一种安全情形：同一个 source.path 的旧文本卡（字段/正文可保留）
            if (existing.kind === 'text' && canonicalKind(spec.kind) === 'entity') {
              existing.kind = 'entity'
            } else {
              conflicts.push({ key: spec.key, title: spec.title, fields: [], reason: `节点类型不兼容：已有 ${existing.kind}，plan 要 ${spec.kind}` })
              results.push({ key: spec.key, title: spec.title, action: 'conflict' })
              continue
            }
          }
          const merged = mergePlanValues(existing, spec)
          if (merged.conflicts.length) {
            conflicts.push({ key: spec.key, title: spec.title, fields: merged.conflicts })
            results.push({ key: spec.key, title: spec.title, action: 'conflict' })
            continue
          }
          const prevDirty = new Set(Array.isArray(existing?.params?.dirty) ? existing.params.dirty : [])
          const dirty = [...prevDirty].filter((f) => {
            if (!spec.fields.some((x) => x.key === f)) return false
            const oldH = existing?.params?.base?.[f]?.hash
            const newH = merged.base[f]?.hash
            // JSON 没变 → 人工改动仍未回写，保留 dirty；JSON 已变成同值 → 可清
            return Boolean(oldH && newH && oldH === newH)
          })
          // 幂等判定：完全一致就记 unchanged，不重写（审批/失效/差分都依赖“未变”）
          if (existing) {
            const metaView = (m) => {
              if (!m || typeof m !== 'object') return null
              const { projectedAt, ...rest } = m
              return Object.keys(rest).length ? rest : null
            }
            const view = (n, p2) => stableStringify({
              title: n.title, group: n.group, kind: n.kind,
              params: {
                key: p2.key, entityId: p2.entityId || '', layout: p2.layout || '', editor: p2.editor || '', fields: p2.fields, values: p2.values, base: p2.base, media: p2.media || '',
                derived: p2.derived, page: p2.page || null, data: p2.data || null, template: p2.template || null, card: p2.card || null, generate: p2.generate || null, view: p2.view || null,
                source: p2.source ? { dataset: p2.source.dataset, path: p2.source.path } : null,
                meta: metaView(p2.meta),
              },
            })
            // 媒体节点的 media 在 node.media（顶层），不在 params 里，比较时要带上。
            const before = view(existing, { ...(existing.params || {}), media: existing.media || '' })
            const after = view({ title: spec.title, group: spec.group, kind: spec.kind }, {
              key: spec.key, entityId: spec.entityId || '', layout: spec.layout, editor: spec.editor || '', fields: spec.fields, values: merged.values, base: merged.base, media: spec.media || '',
              derived: spec.derived, page: spec.page, data: spec.data, template: spec.template, card: spec.card, generate: spec.generate, view: spec.view, source: spec.source, meta: spec.meta,
            })
            if (before === after) {
              // P0：幂等分支也要补 viewBase。旧实现遇到 unchanged 直接 continue，而写
              // viewBase 在下面「写节点」分支里，所以老节点重投影再多次也没有整块基线
              // （拖站位永远不判冲突）。view() 比较不含 viewBase，补写不会影响幂等判定。
              if (spec.view?.writeback?.length && spec.source && !existing.params?.viewBase) {
                const at = getPath(read.json, spec.source.path)
                if (at.ok && at.value && typeof at.value === 'object') {
                  existing.params = { ...(existing.params || {}), viewBase: viewBaseOf(at.value, spec.view.writeback.map(String)) }
                }
              }
              results.push({ key: spec.key, title: spec.title, nodeId: existing.id, action: 'unchanged' })
              byKey[spec.key] = existing.id
              continue
            }
          }
          if (args.dryRun) {
            results.push({ key: spec.key, title: spec.title, nodeId: existing?.id || '', action: existing ? 'updated' : 'created' })
            if (existing) byKey[spec.key] = existing.id
            continue
          }
          const { node } = putNodeInProject(project, {
            kind: spec.kind, title: spec.title, group: spec.group,
            // 已有节点按 source.path 认领时，必须显式传 id：否则 putNodeInProject 会再按 title 查一遍并新建
            nodeId: existing?.id,
            key: spec.key, layout: spec.layout, editor: spec.editor, source: spec.source || undefined,
            fields: spec.fields, values: merged.values, base: merged.base,
            derived: spec.derived, page: spec.page, data: spec.data, template: spec.template, card: spec.card, generate: spec.generate, view: spec.view, meta: spec.meta,
            dependsOn: [], content: typeof pn.content === 'string' ? pn.content : undefined,
            media: spec.media,
          })
          // 精确覆盖（putNodeInProject 对 values 是合并，这里按 plan 的字段集重写）
          node.params.fields = spec.fields
          node.params.values = merged.values
          node.params.base = merged.base
          node.params.dirty = dirty
          node.params.derived = spec.derived
          node.params.key = spec.key
          if (spec.entityId) node.params.entityId = spec.entityId
          node.params.layout = spec.layout || ''
          if (spec.editor) node.params.editor = spec.editor
          if (spec.data) node.params.data = spec.data
          if (spec.template) node.params.template = spec.template
          if (spec.card) node.params.card = spec.card
          if (spec.generate) node.params.generate = spec.generate
          if (spec.view) {
            node.params.view = spec.view
            // 整块回写（分镜 cuts / 站位 data）的基线：投影时记下 JSON 各键指纹，
            // 之后 UI 改 data 回写前先比对，避免旧画布数据或并发编辑静默覆盖 JSON。
            if (Array.isArray(spec.view.writeback) && spec.view.writeback.length && spec.source) {
              const at = getPath(read.json, spec.source.path)
              if (at.ok && at.value && typeof at.value === 'object') {
                node.params.viewBase = viewBaseOf(at.value, spec.view.writeback.map(String))
              }
            }
          }
          if (spec.page) node.params.page = spec.page
          results.push({ key: spec.key, title: spec.title, nodeId: node.id, action: existing ? 'updated' : 'created' })
          byKey[spec.key] = node.id
        }

        // dependsOn：plan 里用 key 引用 → 解析成节点 id（两遍，先建节点）
        //
        // 冲突时**整批不写**：上面循环只在内存里改 project，真正的 saveProject 只在这里发生。
        // 旧实现遇到冲突节点就 continue，其余节点照写，却在返回里说「未写入」——
        // 用户看到 ok:false，画布其实已经改了一半。冲突应该是「什么都没发生」。
        if (conflicts.length) {
          return {
            ok: false, created: 0, updated: 0, unchanged: 0,
            conflicts, nodes: results, byKey, warnings,
            error: `${conflicts.length} 个节点冲突，整批未写入（画布与数据集均未改动）`,
          }
        }
        // 孤儿节点：归属于本数据集、但这次 plan 里已经没有它们。
        // 只报告，不删除——删不删是用户的决定（可能只是这次只投影了部分节点）。
        const claimedIds = new Set(Object.values(byKey))
        const orphans = project.nodes
          .filter((n) => n.params?.source?.dataset === datasetName && !claimedIds.has(n.id))
          .map((n) => ({ nodeId: n.id, title: n.title || '', key: String(n.params?.key || '') }))
        if (!args.dryRun) {
          for (const pn of plan.nodes) {
            const id = byKey[pn.key]
            if (!id) continue
            const node = project.nodes.find((n) => n.id === id)
            const missingDeps = []
            const deps = (Array.isArray(pn.dependsOn) ? pn.dependsOn : []).map((d) => {
              const s = String(d)
              if (byKey[s]) return byKey[s]
              // 稳定业务 ID（entityId）优先于标题：plan 之间用 entityId 串依赖，标题改了边也不断
              const hit = project.nodes.find((n) => n.params?.entityId === s)
                || project.nodes.find((n) => n.params?.key === s || n.title === s)
              if (!hit) { missingDeps.push(s); return '' }
              return hit.id
            }).filter(Boolean)
            // P0：解析不到的依赖以前是静默丢弃（边没了也没人知道）。现在必须出声。
            if (missingDeps.length) {
              warnings.push(`「${node.title}」的依赖无法解析：${missingDeps.slice(0, 5).join('、')}${missingDeps.length > 5 ? '…' : ''}（entityId/key/标题都没认领到，边已跳过）`)
            }
            if (node) node.params.dependsOn = deps
          }
          // P1.5：refMedia 字段里的 `key:<planKey>`（plan 阶段还不知道节点 id）
          // 在节点都创建之后解析成真实节点 id，并补 owner / mediaRecords 记账。
          for (const node of project.nodes) {
            const fields = Array.isArray(node.params?.fields) ? node.params.fields : []
            const refFields = fields.filter((f) => String(f?.type) === 'refMedia')
            if (!refFields.length) continue
            for (const f of refFields) {
              const val = node.params?.values?.[f.key]
              if (typeof val !== 'string') continue
              const m = /^key:(.+)$/.exec(val.trim())
              if (!m) continue
              const targetId = byKey[m[1]]
              if (!targetId) {
                warnings.push(`节点「${node.title || node.id}」的 refMedia 引用无法解析：key:${m[1]}（产物节点没建出来？）`)
                continue
              }
              node.params.values[f.key] = targetId
              node.params.mediaRecords = { ...(node.params.mediaRecords || {}), [f.key]: targetId }
              const art = project.nodes.find((n) => n.id === targetId)
              if (art) art.params = { ...(art.params || {}), owner: { nodeId: node.id, field: f.key } }
            }
          }

          if (!project.datasets) project.datasets = {}
          project.datasets[datasetName] = dsEntry
          // P1：plan 节点声明的 inputs（数据集级 / 节点级引用）→ 写成 build.inputs。
          // 数据集必须已注册（上面那行）才能算 sha；所以放在写盘前、节点循环之后。
          for (const pn of plan.nodes) {
            const declaredInputs = Array.isArray(pn.inputs) ? pn.inputs : (Array.isArray(pn.page?.inputs) ? pn.page.inputs : [])
            if (!declaredInputs.length) continue
            const id = byKey[pn.key]
            const node = id ? project.nodes.find((n) => n.id === id) : null
            if (!node) continue
            const inputs = declaredInputs.map((x) => {
              const item = typeof x === 'string' ? { role: 'ref', ref: x } : (x && typeof x === 'object' ? x : null)
              if (!item || !String(item.ref || '').trim()) return null
              let ref = String(item.ref)
              // plan 之间用 key / entityId / 标题串硬边：`node:<alias>#field:...` 在
              // 节点都建好后解析成真实 id，再算 sha（否则只能退化成软边 dependsOn）。
              const m = ref.match(/^node:([^#]+)(#.*)?$/)
              if (m && !project.nodes.some((n) => n.id === m[1])) {
                const alias = m[1]
                const hit = byKey[alias]
                  ? project.nodes.find((n) => n.id === byKey[alias])
                  : project.nodes.find((n) => n.params?.entityId === alias
                    || n.params?.key === alias || n.title === alias)
                if (hit) ref = `node:${hit.id}${m[2] || ''}`
              }
              const got = inputSha(ref, { project, root })
              return { role: String(item.role || 'ref'), ref, sha: got.ok ? got.sha : null, kind: got.kind, ...(got.ok ? {} : { unresolved: got.reason }) }
            }).filter(Boolean)
            if (!inputs.length) continue
            node.params = { ...(node.params || {}) }
            node.params.build = {
              v: 1,
              at: Date.now(),
              recipeHash: 'plan:' + String(pn.key || ''),
              inputs,
              output: {},
              configRev: Number(project.settings?.rev) || 0,
            }
          }
          const groups = Array.isArray(plan.groupOrder) && plan.groupOrder.length
            ? plan.groupOrder
            : [...new Set(plan.nodes.map((n) => String(n.group || DEFAULT_GROUP)))]
          const cur = Array.isArray(project.settings?.groupOrder) ? project.settings.groupOrder : []
          project.settings = { ...(project.settings || {}), groupOrder: [...cur, ...groups.filter((g) => !cur.includes(g))] }
          await saveProject(root, sid, project)
        }
        const out = finish(true, '')
        out.orphans = orphans
        return out
      } catch (error) {
        return { ok: false, created: 0, updated: 0, unchanged: 0, conflicts, nodes: results, byKey, warnings, error: error?.message || String(error) }
      }
    },
  }

  const canvasPullTool = {
    name: 'canvas_pull',
    description:
      '把画布上**人改过的可编辑字段**拉回给 skill（`canvas_put` 的逆操作）。'
      + 'skill 在跑校验/重算之前调用它，拿到人最新改的值，再覆盖自己的 JSON。'
      + '只返回节点 `params.editable` 白名单里的字段——`readonly` 字段（脚本维护的）永远不会被人手改污染。'
      + '传 `apply:true` 时把 dirty 字段**真正写回 JSON**（写前按字段 baseHash 检测冲突；冲突则整批不写）。'
      + '触发词：拉回/取画布修改/同步回来。',
    parameters: {
      type: 'object',
      properties: {
        nodeIds: { type: 'array', items: { type: 'string' }, description: '要拉回的节点 id（不传 = 全部带 editable 的节点）。' },
        group: { type: 'string', description: '只拉这个分组。' },
        apply: { type: 'boolean', description: 'true = 把 dirty 字段写回 JSON（校验前用）；缺省只读。' },
        force: { type: 'boolean', description: 'apply 时忽略 baseHash 冲突（慎用）。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          nodes: { type: 'array' },
          applied: { type: 'array' },
          conflicts: { type: 'array' },
          changed: { type: 'boolean' },
          projection: { type: 'boolean' },
          note: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_a, v) => {
        if (!v.ok) return text(`拉回失败: ${v.error || ''}`)
        if (v.projection === true && v.changed === false) return text(v.note || '投影模式下无 dirty 字段，pull 无操作')
        const lines = [`拉回 ${(v.nodes || []).length} 个节点的人改值`]
        if (Array.isArray(v.applied) && v.applied.length) lines.push(`  已写回 ${v.applied.length} 个字段`)
        for (const c of v.conflicts || []) lines.push(`  ⚠ ${c.title || c.dataset || ''}${c.field ? '·' + c.field : ''}：${c.reason || '冲突'}`)
        for (const n of v.nodes || []) {
          const fs2 = Object.keys(n.values || {})
          lines.push(`  ${n.title}${fs2.length ? `：${fs2.join(' / ')}` : '（无改动）'}`)
        }
        return text(lines.join('\n'))
      },
    },
    async execute(args, exec) {
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        const want = Array.isArray(args.nodeIds) && args.nodeIds.length ? new Set(args.nodeIds) : null

        // P3：投影模式下，没有「可应用的 dirty」时 pull 就是 no-op（投影本来就是从 JSON 算出来的），
        // 不能把投影结果再「写回」一次；但返回形状保持原样（调用方仍要拿到可编辑清单）。
        const selected = (project.nodes || []).filter((n) => {
          if (want && !want.has(n.id)) return false
          if (args.group && (n.group || DEFAULT_GROUP) !== args.group) return false
          return true
        })
        const applicableDirty = (n) => {
          const src = n.params?.source
          if (!src?.dataset || !src.path) return false
          const fields = Array.isArray(n.params?.fields) ? n.params.fields : []
          const dirty = Array.isArray(n.params?.dirty) ? n.params.dirty : []
          return dirty.some((k) => fields.some((f) => f.key === k && f.path && f.editable === true))
        }
        if (args.apply === true && project.settings?.features?.valuesProjection !== false && !selected.some(applicableDirty)) {
          const nodes0 = []
          for (const n of selected) {
            const { editable, readonly } = splitFields(n)
            if (!editable.length) continue
            nodes0.push({
              nodeId: n.id, title: n.title, group: n.group || DEFAULT_GROUP, editable, readonly,
              values: projectNodeValues(n, project, root).values, dirty: n.params?.dirty || [],
            })
          }
          return { ok: true, nodes: nodes0, applied: [], conflicts: [], changed: false, projection: true, note: '投影模式下没有可应用的 dirty 字段，pull 无操作' }
        }

        // apply:true —— 把画布上 dirty 的字段按字段级 baseHash 回写 JSON（校验/重跑前的同步）
        if (args.apply === true) {
          const applied = []
          const conflicts = []
          const byDataset = new Map()
          for (const n of project.nodes) {
            if (want && !want.has(n.id)) continue
            if (args.group && (n.group || DEFAULT_GROUP) !== args.group) continue
            const src = n.params?.source
            if (!src?.dataset || !src.path) continue
            const dirty = Array.isArray(n.params?.dirty) ? n.params.dirty : []
            if (!dirty.length) continue
            if (!byDataset.has(src.dataset)) byDataset.set(src.dataset, [])
            byDataset.get(src.dataset).push(n)
          }
          // 两阶段提交：先**全量预检**（读数据集 + 逐字段比对 baseHash），
          // 只要有任何一处冲突就整批不写。
          //
          // 为什么必须这样：旧实现边比对边写，字段冲突对象没有 dataset 字段，
          // 而写盘条件只检查 `c.dataset === dsName` —— 于是「h3Prompt 冲突、
          // blocking 已落盘」，工具却返回 ok:false（「未写入」），用户拿到的
          // 状态与实际磁盘相反。回归见 scripts/smoke-canvas-pull-atomic.mjs。
          const prepared = []
          for (const [dsName, list] of byDataset) {
            const ds = datasetOf(project, dsName)
            if (!ds) { conflicts.push({ dataset: dsName, reason: '数据集未注册' }); continue }
            const read = readDataset(root, ds)
            if (!read.ok) { conflicts.push({ dataset: dsName, reason: read.error }); continue }
            const pending = []
            for (const n of list) {
              const src = n.params.source
              const sourceAt = getPath(read.json, src.path)
              if (!sourceAt.ok || !sourceAt.value || typeof sourceAt.value !== 'object') {
                conflicts.push({ dataset: dsName, nodeId: n.id, title: n.title, reason: `路径取不到：${sourceAt.reason || src.path}` })
                continue
              }
              const fields = Array.isArray(n.params.fields) ? n.params.fields : []
              for (const key of (n.params.dirty || [])) {
                const f = fields.find((x) => x.key === key)
                if (!f || f.editable !== true || !f.path) continue
                const got = getPath(sourceAt.value, f.path)
                if (!got.ok) {
                  conflicts.push({ dataset: dsName, nodeId: n.id, title: n.title, field: key, reason: `字段路径取不到：${f.path}` })
                  continue
                }
                const baseHash = n.params.base?.[key]?.hash
                if (!args.force && baseHash && !baseMatches(baseHash, got.value)) {
                  conflicts.push({ dataset: dsName, nodeId: n.id, title: n.title, field: key, base: baseHash, canvas: n.params.values?.[key], json: got.value })
                  continue
                }
                // 注意：f.path 是**相对 source.path** 的，回写必须落在 sourceAt.value 上，
                // 不能直接 setPath(read.json, f.path) —— 那会写到数据根上（曾把字段写到同名的顶层键）。
                pending.push({ node: n, key, target: sourceAt.value, path: f.path, value: n.params.values?.[key] })
              }
            }
            prepared.push({ dsName, json: read.json, pending })
          }
          if (!conflicts.length) {
            for (const { dsName, json, pending } of prepared) {
              if (!pending.length) continue
              for (const p of pending) setPath(p.target, p.path, p.value)
              const w = writeDataset(root, project, dsName, json)
              if (!w.ok) { conflicts.push({ dataset: dsName, reason: w.error }); break }
              for (const p of pending) {
                p.node.params.source = { ...p.node.params.source, baseRev: w.rev }
                if (!p.node.params.base) p.node.params.base = {}
                p.node.params.base[p.key] = { hash: hashValueV2(p.value), rev: w.rev }
                p.node.params.dirty = (p.node.params.dirty || []).filter((x) => x !== p.key)
                applied.push({ nodeId: p.node.id, title: p.node.title, field: p.key })
              }
            }
          }
          if (applied.length || conflicts.length) await saveProject(root, sid, project)
          const nodes2 = []
          for (const n of project.nodes) {
            if (want && !want.has(n.id)) continue
            if (args.group && (n.group || DEFAULT_GROUP) !== args.group) continue
            const { editable, readonly } = splitFields(n)
            if (!editable.length && !(n.params?.dirty || []).length) continue
            nodes2.push({ nodeId: n.id, title: n.title, group: n.group || DEFAULT_GROUP, editable, readonly, values: readEditableValues(n), dirty: n.params?.dirty || [] })
          }
          return { ok: conflicts.length === 0, nodes: nodes2, applied, conflicts, error: conflicts.length ? `${conflicts.length} 个字段未能写回（冲突/路径错误）` : '' }
        }

        const nodes = []
        for (const n of project.nodes) {
          if (want && !want.has(n.id)) continue
          if (args.group && (n.group || DEFAULT_GROUP) !== args.group) continue
          const { editable, readonly } = splitFields(n)
          if (!editable.length) continue
          nodes.push({
            nodeId: n.id, title: n.title, group: n.group || DEFAULT_GROUP,
            editable, readonly,
            values: projectNodeValues(n, project, root).values,
            dependsOn: n.params?.dependsOn || [],
            meta: n.params?.meta || {},
          })
        }
        return { ok: true, nodes, error: '' }
      } catch (error) {
        return { ok: false, nodes: [], error: error?.message || String(error) }
      }
    },
  }

  const canvasGetTool = {
    name: 'canvas_get',
    description:
      '读画布：节点 / 依赖图 / 失效状态（**只读**）。'
      + '传 nodeId 看单个节点（含上下游）；传 onlyStale 看哪些节点该重出；不传看全图汇总。'
      + '依赖边来自 skill 用 `canvas_put` 显式声明的 `depends_on`。'
      + '**失效只标记不删除**：重渲后自动回到 ready。触发词：读画布/依赖图/哪些要重出。',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: '看单个节点的上下游与失效原因。' },
        onlyStale: { type: 'boolean', description: '只列失效节点。' },
        limit: { type: 'integer', description: '最多返回多少个节点（缺省 50）。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' }, counts: { type: 'object' }, edges: { type: 'number' },
          nodes: { type: 'array' }, node: { type: 'object' }, truncated: { type: 'number' }, error: { type: 'string' },
        },
      },
      render: (_a, v) => {
        if (!v.ok) return text(`读画布失败: ${v.error || ''}`)
        const c = v.counts || {}
        const head = `画布：${v.edges} 条依赖边 · ready ${c.ready || 0} / stale ${c.stale || 0} / blocked ${c.blocked || 0}`
        if (v.node && v.node.id) {
          const n = v.node
          const out = [head, '', `# ${n.title}（${n.kind}）→ ${n.status}`]
          if (Array.isArray(n.upstream) && n.upstream.length) out.push('', '上游：', ...n.upstream.map((u) => `  ← ${u.title || u.from}（${u.kind}）`))
          if (Array.isArray(n.downstream) && n.downstream.length) out.push('', '下游：', ...n.downstream.map((d) => `  → ${d.title || d.to}（${d.kind}）`))
          return text(out.join('\n'))
        }
        const rows = (Array.isArray(v.nodes) ? v.nodes : []).map((n) => `  ${String(n.status || 'ready').padEnd(7)} ${String(n.title || n.id).slice(0, 34)}`)
        return text([head, '', ...rows].join('\n'))
      },
    },
    async execute(args, exec) {
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        const graph = analyzeProject(project, { shaOf: (ref) => inputSha(ref, { project, root }), strictBuild: project.settings?.features?.canvasV2 === true })
        const limit = Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 50
        const titleOf = (id) => (project.nodes || []).find((n) => n.id === id)?.title || id

        if (args.nodeId) {
          const info = graph.nodes.get(String(args.nodeId))
          if (!info) return { ok: false, counts: graph.counts, edges: graph.edges.length, nodes: [], node: {}, truncated: 0, error: `画布无此节点：${args.nodeId}` }
          return {
            ok: true, counts: graph.counts, edges: graph.edges.length, nodes: [], truncated: 0,
            node: {
              ...info,
              upstream: graph.edges.filter((e) => e.to === info.id).map((e) => ({ from: e.from, title: titleOf(e.from), kind: e.kind })),
              downstream: graph.edges.filter((e) => e.from === info.id).map((e) => ({ to: e.to, title: titleOf(e.to), kind: e.kind })),
            },
            error: '',
          }
        }
        let list = [...graph.nodes.values()]
        if (args.onlyStale === true) list = list.filter((n) => n.status !== 'ready')
        list.sort((a, b) => (a.status === 'ready') - (b.status === 'ready'))
        const truncated = Math.max(0, list.length - limit)
        return {
          ok: true, counts: graph.counts, edges: graph.edges.length, truncated, node: {}, error: '',
          nodes: list.slice(0, limit).map((n) => ({ id: n.id, kind: n.kind, title: n.title, status: n.status, reason: n.reasons?.[0]?.detail || '' })),
        }
      } catch (error) {
        return { ok: false, counts: {}, edges: 0, nodes: [], node: {}, truncated: 0, error: error?.message || String(error) }
      }
    },
  }

  const getNodeTool = {
    name: 'canvas_get_node',
    description: '读取会话画布单个节点。',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: '节点 id。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: ['nodeId'],
    },
    output: {
      schema: { type: 'object', properties: { node: { type: 'object' } } },
      render: (_args, value) => text(value.node ? `${value.node.kind}\t${value.node.id}\t${value.node.title}\n${value.node.content || value.node.media || ''}` : '(未找到)'),
    },
    async execute(args, exec) {
      const sid = args.sessionId || exec?.agent?.id
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      const raw = project.nodes.find((n) => n.id === args.nodeId) || {}
      if (!raw.id) return { node: {} }
      // 与 GET /canvas 同一套读法：values 用投影（dirty 字段保留画布值）。
      const projected = projectNodeValues(raw, project, root)
      return { node: { ...raw, params: { ...(raw.params || {}), values: projected.values } } }
    },
  }


  const getPromptTool = {
    name: 'canvas_get_prompt',
    description: '读取提示词节点的正文（不分档：一个节点一份提示词）。',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: '提示词节点 id。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: ['nodeId'],
    },
    output: {
      schema: { type: 'object', properties: { prompt: { type: 'string' }, title: { type: 'string' }, error: { type: 'string' } } },
      render: (_a, v) => text(v.error ? '读取失败: ' + v.error : v.prompt),
    },
    async execute(args, exec) {
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        const node = (project.nodes || []).find((n) => n.id === args.nodeId)
        if (!node) return { prompt: '', title: '', error: `画布无此节点：${args.nodeId}` }
        return { prompt: String(node.content || ''), title: node.title || '', error: '' }
      } catch (error) {
        return { prompt: '', title: '', error: error?.message || String(error) }
      }
    },
  }

  const stateTool = {
    name: 'canvas_get_state',
    description: '读取会话画布的项目设置（v1.23 结构：aspectRatio / image.{tier,canvas} / video.{tier,delivery,subtitles,promptContract} / gates 声明与分镜模式）、配置版本 rev、门解析结果与创作批准状态 approvals（assets/shotTable/storyboard/clips）。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          settings: { type: 'object' },
          rev: { type: 'number' },
          configured: { type: 'boolean' },
          cardNodeId: { type: 'string' },
          approvals: { type: 'object' },
        },
      },
      render: (_args, value) => text(JSON.stringify({ settings: value.settings || {}, approvals: value.approvals || {} })),
    },
    async execute(args, exec) {
      const sid = args.sessionId || exec?.agent?.id
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      // 工具输出必须是 lossless JSON：settings 里若残留 undefined 属性，宿主校验会直接报
      // "value is not lossless JSON"（实测踩过 groupOrder）。这里统一往返一次，顺带剔除函数/undefined。
      const lossless = (v) => { try { return JSON.parse(JSON.stringify(v === undefined ? null : v)) } catch { return null } }
      const settings = lossless(normalizeSettings(project.settings, { project, root })) || {}
      // 门计划：一律回读**解析后**的结果（而不是只回显声明），
      // 这样「声明写了什么」与「实际生效什么」不会各说各话。
      const gatePlan = resolveGatePlan(project)
      return {
        settings,
        rev: Number(settings.rev) || 0,
        configured: settings.configured === true,
        cardNodeId: findConfigCard(project)?.id || '',
        approvals: lossless(approvalSummary(project)) || {},
        gates: {
          source: gatePlan.source,
          confirmed: gatePlan.confirmed,
          needsConfirm: gatePlan.needsConfirm,
          autoConfirmed: gatePlan.autoConfirmed,
          reason: gatePlan.reason,
          resolved: gatePlan.resolved,
          params: gatePlan.params,
          // 分镜模式（门域）：解析后的值 + 来源
          storyboard: gatePlan.storyboard,
          // 多来源：每份 skill 声明一条；manual 是用户在项目配置卡里的手动开关
          sources: gatePlan.sources.map((x) => ({ id: x.id, reason: x.reason, hash: x.hash || '', file: x.file || '', gates: x.gates, ...(x.storyboard ? { storyboard: x.storyboard } : {}) })),
          manual: gatePlan.manual,
          mergedSig: gatePlan.mergedSig,
          // 门的人读定义（id / 中文名 / 说明 / 类别 / 缺省开不开）
          catalog: GATE_CATALOG,
        },
      }
    },
  }

  const setStateTool = {
    name: 'canvas_set_state',
    description:
      '写入会话画布的项目设置（v1.23 结构：画幅 / image.tier + canvas / video.tier + delivery + subtitles / 门声明与分镜模式），并同步画布上的「项目配置」卡。**档位是项目属性**：配一次，之后所有生成与后处理都读它；能力面不再接受 tier。生成前先建卡（配置门）。',
    parameters: {
      type: 'object',
      properties: {

        aspectRatio: { type: 'string', description: '画面比例，如 16:9 / 9:16 / 1:1（跨域：图片与视频共用）。' },
        image: {
          type: 'object',
          additionalProperties: false,
          description: '图片生成口径。',
          properties: {
            tier: { type: 'string', enum: TIERS, description: '图片档位（默认 balanced）。所有图片能力读它。' },
            canvas: { type: 'string', description: '图片尺寸口径：follow-tier / area:<像素> / longSide:<像素>（默认 follow-tier）。' },
          },
        },
        video: {
          type: 'object',
          additionalProperties: false,
          description: '视频生成与交付口径。',
          properties: {
            tier: { type: 'string', enum: TIERS, description: '视频档位（默认 balanced）。所有视频生成/后处理读它。' },
            delivery: { type: 'string', enum: DELIVERY_VALUES, description: '交付画质路线：native / upscale1080 / upscale2k / upscale4k / regen1080 / regen2k / fps48。' },
            subtitles: { type: 'string', enum: ['none', 'burned-in'], description: '画面内字幕：none=无 / burned-in=逐字烧进画面。' },
          },
        },
        videoTier: { type: 'string', enum: TIERS, description: '（旧参数字面量）等价于 video={tier}；v1.23 起建议直接用 video.tier。' },
        imageTier: { type: 'string', enum: TIERS, description: '（旧参数字面量）等价于 image={tier}。' },
        imageCanvas: {
          type: 'string',
          description: '（旧参数字面量）等价于 image={canvas}：follow-tier / area:<像素> / longSide:<像素>。',
        },
        delivery: { type: 'string', enum: DELIVERY_VALUES, description: '（旧参数字面量）等价于 video={delivery}。' },
        subtitles: { type: 'string', enum: ['none', 'burned-in'], description: '（旧参数字面量）等价于 video={subtitles}。' },
        shotGate: {
          type: 'string',
          enum: ['off', 'frames', 'verdict'],
          description:
            '逐镜自检门（缺省 verdict，工具层 pre-execute 硬门）：verdict = 每镜必须 canvas_record_check(pass) 才能生成下一镜；frames = 只要求上一镜抽过帧（只强制看片，不强制结论）；off = 关闭。重渲同一 nodeId 始终放行。',
        },
        spaceGate: {
          type: 'boolean',
          description:
            '跨镜空间对账门（缺省 false）：开启后，同场景 `接 S0x` / `硬切` 镜在 canvas_record_check(pass) 时必须给出 checks.space（pass|fail|na），且 frames 里要有出自上一镜的抽帧（上一镜末帧 ↔ 本镜首帧对账）。na 必须在 notes 写 UNEVIDENCED。默认关，历史项目不受影响。',
        },
        storyboardMode: {
          type: 'string',
          enum: ['text', 'pencil', 'blockout3d'],
          description:
            '分镜模式（**门域**，不是项目配置卡的一行）：text=单文本分镜文档（默认）/ pencil=文本 + 多宫格铅笔图 / blockout3d=文本 + 3D 白模视频。写入 gates.storyboard（manual=true，用户覆盖）。选 blockout3d 后，Sxx 生成前必须有该镜的白模视频节点（params.blockout=true）且已 canvas_approve(target=\'blockout\')。',
        },
        geographyGate: {
          type: 'boolean',
          description:
            '地理门（P0，缺省 false）：开启后，生成 Sxx 视频前校验镜头表「参考锚点」里的墙位字段（可见墙/画外墙/屏幕左右）是否齐全、固定地标是否在绑定场景卡的可见清单（画布「空间地理卡」登记）。默认关。',
        },
        gatesFromSkill: {
          type: 'string',
          description:
            '采纳某个 skill 的门声明（读 skills/<name>/gates.json）：写明用插件的哪些门、关哪些门。'
            + '采纳后 `confirmed:false`，首个生成请求会被拒一次，引导你先问用户；用户确认后调用 '
            + 'canvas_set_state(gatesConfirmed=true)。声明里 h3.contract 会同时写成 promptContract。',
        },
        gatePlan: {
          type: 'object',
          description:
            '内联门声明（调试/临时用），等价于 gatesFromSkill 但直接给对象：'
            + '{ schemaVersion:1, gates:{ <门id>:{on:boolean,...} }, reason:"…" }。'
            + '门 id 只接受 h3 / plan / shot / config / approval / production / geography / space；'
            + '未知 id 会报错而不是被忽略。reason 必填。',
          additionalProperties: true,
        },
        gatesConfirmed: {
          type: 'boolean',
          description: '确认已采纳的门声明（用户在选项卡里同意后传 true）。未确认时生成会被拒一次。',
        },
        gateOverrides: {
          type: 'object',
          description:
            '单道门的手动开关（写进项目配置，**优先级最高**，压过所有 skill 声明）：'
            + '{ <门id>: true|false|null }，null = 清除手动设置回到声明/画像解析。'
            + '门 id：h3 / plan / shot / config / approval / production / geography / space。',
          additionalProperties: true,
        },
        promptContract: {
          description:
            '（旧参数字面量）等价于 video={promptContract}。提示词契约与视频形状正交：'
            + '内置 minimax-h3-ref2va（六段式）/ minimax-h3-i2va（三段式）/ free（不校验），也可传 { requiredSections: [...] }。'
            + '**通常不用手传**：skill 的 gates.json 里写 h3.contract，采纳时会自动写入 video.promptContract；'
            + '留空 = 按形状兜底（r2v 六段式 / i2v 三段式）。',
        },
        groupOrder: {
          type: 'array',
          items: { type: 'string' },
          description: '画布分组的展示顺序（分组名由流程 skill 自由定义）。画布按此顺序渲染分组；未列出的分组排在其后、按首次出现顺序。流程 skill 应在开场一次性声明。',
        },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          rev: { type: 'number' },
          cardNodeId: { type: 'string' },
          warnings: { type: 'array', items: { type: 'string' } },
          changed: { type: 'array', items: { type: 'string' } },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? `已保存画布设置（rev ${value.rev}，配置卡 ${value.cardNodeId}）` + (Array.isArray(value.warnings) && value.warnings.length ? '\n注意：' + value.warnings.join('；') : '')
        : '保存失败: ' + value.error),
    },
    async execute(args, exec) {
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const keys = [
          'aspectRatio', 'image', 'video', 'videoTier', 'imageTier', 'imageCanvas', 'delivery', 'subtitles', 'mode',
          'storyboardMode', 'groupOrder', 'promptContract',
          'gatesFromSkill', 'gatePlan', 'gatesConfirmed', 'gateOverrides',
        ]
        const patch = {}
        for (const k of keys) if (args[k] !== undefined) patch[k] = args[k]
        const r = await applyProjectConfig(root, sid, patch, { source: 'agent' })
        return { ok: true, rev: r.rev, cardNodeId: r.cardNodeId, warnings: r.warnings, changed: r.changed, error: '' }
      } catch (error) {
        return { ok: false, rev: 0, cardNodeId: '', warnings: [], changed: [], error: error?.message || String(error) }
      }
    },
  }

  const musicTool = {
    name: 'comfy_generate_music',
    description:
      '用本地 ComfyUI 的 MiniMax Music 3 生成背景音乐（BGM）。输入文本描述（风格/乐器/情绪/BPM/结构），输出 44.1kHz 立体声画布音频节点。纯器乐：prompt 写 instrumental / no vocals，lyrics 留空；带人声：lyrics 用 [Verse] / [Chorus] 分段。触发词：BGM/配乐/背景音乐/生成音乐。',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '音乐描述：风格、乐器、情绪、BPM、结构。纯器乐务必写 instrumental / no vocals。' },
        duration: { type: 'number', description: '时长（秒，1–360；缺省 30）。' },
        lyrics: { type: 'string', description: '歌词（可选）。纯器乐留空。' },
        seed: { type: 'integer', description: '随机种子（可选；同 seed 可复现）。' },
        steps: { type: 'integer', description: '采样步数（可选，默认 30）。' },
        cfg: { type: 'number', description: '引导强度（可选，默认 1.7）。' },
        title: { type: 'string', description: '画布节点标题，如「BGM 主题」。' },
        group: { type: 'string', description: '画布分组（如 music）。' },
        nodeId: { type: 'string', description: '复用节点 id。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['prompt'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' }, mediaType: { type: 'string' }, bytes: { type: 'number' }, tier: { type: 'string' }, implementation: { type: 'string' }, resolution: { type: 'string' }, warnings: { type: 'array', items: { type: 'string' } }, error: { type: 'string' } } },
      render: (_args, value) => text(value.ok
        ? `已生成音乐节点 ${value.nodeId}（${value.implementation || 'audio.music'}）\n${mediaResultDetail(value)}`
        : `生成音乐失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        const r = await runRender(ctx, { ...args, capability: 'audio.music', exec })
        return { ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes, tier: r.tier || '', implementation: r.implementation || '', resolution: r.resolution || '', warnings: r.warnings || [], error: '' }
      } catch (error) {
        return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, tier: '', implementation: '', resolution: '', warnings: [], error: error?.message || String(error) }
      }
    },
  }

  const renderTool = {
    name: 'comfy_render',
    description:
      '通用渲染入口（模型/实现无关）：按 capability + **项目配置的档位**调用注册表解析出的实现。**实现由配置决定**（设置页/配置文件的 preferred、tiers、pins），调用方只表达能力与内容——不接受 tier / workflow。产物写入画布。触发词：生成/渲染。',
    parameters: {
      type: 'object',
      properties: {
        capability: { type: 'string', enum: CAPABILITIES, description: '能力（见 comfy_list_workflows）。' },
        type: { type: 'string', enum: Object.keys(VIDEO_SHAPES), description: '视频形状别名（可选）：r2v=视频参考绑定、i2v=视频首末帧串联；传了就必须与 capability 一致。不传则按 capability 推导形状做参数校验（例如 capability=video.reference2video 时不许传 first/last_frame）。' },
        prompt: { type: 'string', description: '提示词。传了 prompt_node 时可省略（工具按 tier 从提示词库读对应段落）。' },
        prompt_node: { type: 'string', description: '提示词节点的画布文本节点 id（canvas_write_prompt 产物）。节点正文就是提示词本身（不分档）；生成后会把本次 prompt 写回该节点。' },
        persist_prompt: { type: 'boolean', description: '是否把提示词落到画布文本节点（默认 false；视频专用）。默认存在视频节点自身的 params.prompt，不再自动建文本卡。' },
        prompt_group: { type: 'string', description: '自动创建的提示词节点分组（缺省沿用视频节点 group）。' },
        character: { type: 'string', description: '角色名（角色卡版本元数据：同一角色的 single / three 共用）。' },
        card_variant: { type: 'string', enum: ['single', 'three'], description: '角色卡形态标记：single=单视图 / three=三视图横排。' },
        asset_kind: { type: 'string', enum: ['character', 'scene', 'prop', 'none'], description: '显式声明这张图的资产类别（仅图片能力；**优先于按标题/分组自动识别**）。`character`/`scene`/`prop` = 契约产物（进 `approvals.assets`、受资产批准门约束）；`none` = 非契约产物（美术方向卡、色彩脚本等），不进账本、不受批准门、不入库。' },
        paired_node_id: { type: 'string', description: '配对节点 id（角色卡另一版）；两节点会互记 pairedNodeId。' },
        width: { type: 'integer', description: '宽（可选，缺省按能力/画布推导；视频显式传入则优先采用）。与 area / long_side 互斥（同时给超过一类报 size-args-conflict）。' },
        height: { type: 'integer', description: '高（可选，缺省按能力/画布推导；视频显式传入则优先采用）。与 area / long_side 互斥。' },
        area: { type: 'number', description: '目标输出面积（MP，float，如 16.81，仅图片能力）：按画布比例反解（面积守恒），再按实现原生区间夹取（夹取进 warnings）。与 width/height、long_side 互斥。缺省 = 档位默认面积 / 项目 imageCanvas。' },
        long_side: { type: 'integer', description: '目标长边（像素，会 snap 到 32 倍数，仅图片能力）：按画布比例推导另一边，再按实现原生区间夹取。与 width/height、area 互斥。' },
        length: { type: 'integer', description: '帧数（视频，默认 124）。' },
        duration: { type: 'number', description: '音频时长（秒，audio.music 用；1–360）。视频请用 length。' },
        lyrics: { type: 'string', description: '歌词（audio.music 可选；纯器乐留空）。' },
        cfg: { type: 'number', description: '音乐 CFG（audio.music 可选，默认 1.7）。' },
        seed: { type: 'integer', description: '随机种子（可选）。' },
        steps: { type: 'integer', description: '采样步数（缺省取 mode 声明的 steps）。' },
        guidance: { type: 'number', description: '引导强度。' },
        count: { type: 'integer', description: '图片张数（1–4，默认 1）。' },
        ref_nodes: { type: 'array', items: { type: 'string' }, description: '参考图：画布图片节点 id、`节点id#字段[i]`、资产 id（character:luna / scene:bridge）、或工作区文件路径（裸文件名不接受）。角色卡版本由 ref_variant 显式选择（不传则原样使用传入的卡）。' },
        audio_ref_nodes: { type: 'array', items: { type: 'string' }, description: '参考音频（H3 Ref2VA 的 <Audio N>）：≤3 段，每段 2–15s、总 ≤15s、单文件 ≤15MB。传画布音频节点 id / 画布视频节点 id（取其音轨）/ voice:（音频资产）/ clip:（视频资产）/ 工作区音频或视频文件路径。只在 type=r2v 生效，且必须同时传 ref_nodes（官方要求音频伴随视觉输入）；prompt 里要写 <Audio N> 声明。' },
        ref_video_nodes: { type: 'array', items: { type: 'string' }, description: '参考视频（H3 Ref2VA 的 ref_videos，白模/预演视频）：≤3 段，每段 2–15s @24fps。传画布视频节点 id、clip: 视频资产 id，或工作区视频文件路径。图的内部接线是 LoadVideo→GetVideoComponents→ref_videos.ref_video_N（该输入是 IMAGE 帧序列，不是 VIDEO）。只在 type=r2v 生效；与 first_frame_node / last_frame_node 互斥（i2v 没有该注入点）。prompt 里用 <Video 1> 声明并写 Reference lock，否则参考可能被忽略。' },
        first_frame_node: { type: 'string', description: '首帧（画布图片节点 id 或资产 id）。' },
        last_frame_node: { type: 'string', description: '末帧（画布图片节点 id 或资产 id）。' },
        continuity_from: { type: 'string', description: '同场景续接（链式续接）：传**上一镜的画布视频节点 id**。选中的实现会消费上一镜的服务端 latent，逐帧钉住它的结尾、音频从接缝继续（画质无损、不需上传）。传了它=只要支持续接的实现（没有则显式报错，不会悄悄退回普通生成）；首次续接的那一镜本身也必须由支持续接的实现渲染。跨场景/首镜不要传。用 comfy_list_workflows 可查当前哪些实现支持续接。' },
        shot_id: { type: 'string', description: "镜号（**命名由 skill 决定，门不做格式假设**）：本镜在画布镜头表里那一行的「镜头编号」，任意字符串都行（`S03` / `E01-10` / `镜头-12`…）。传了它，镜头表一致性门 / 创作批准门 / 地理门就按这个 id 精确对账；不传则退回「标题里包含表内镜号」与「标题里的 Sxx」两种兼容识别。" },
        title: { type: 'string', description: '画布节点标题。' },
        group: { type: 'string', description: '画布分组。' },
        nodeId: { type: 'string', description: '复用节点 id。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: ['capability'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' }, mediaType: { type: 'string' }, bytes: { type: 'number' }, tier: { type: 'string' }, implementation: { type: 'string' }, resolution: { type: 'string' }, warnings: { type: 'array', items: { type: 'string' } }, promptNodeId: { type: 'string' }, promptTier: { type: 'string' }, promptFallback: { type: 'string' }, audioRefs: { type: 'array', items: { type: 'object' } }, error: { type: 'string' } } },
      render: (_args, value) => text(value.ok
        ? `已渲染节点 ${value.nodeId}${renderResolutionNote(value)}${promptBankNote(value)}\n${mediaResultDetail(value)}`
        : `渲染失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        // 后处理能力走各自 runner（与专用工具同一条路径，避免落到 runRender 的生成图逻辑）
        if (args.capability === 'video.interpolate') {
          const ir = await runInterpolate(ctx, { ...args, exec })
          return {
            ok: true, nodeId: ir.node.id, media: ir.node.media, absPath: ir.absPath, mediaType: ir.mediaType, bytes: ir.bytes,
            tier: ir.node.params.tier, implementation: ir.node.params.workflow,
            resolution: `${ir.node.params.width}×${ir.node.params.height}`,
            warnings: ir.warnings || [], promptNodeId: '', promptTier: '', promptFallback: '', audioRefs: [], error: '',
          }
        }
        if (args.capability === 'image.crop') {
          const cr = await runCrop(ctx, { ...args, exec })
          const res = `${cr.node.params.width}×${cr.node.params.height}`
          return {
            ok: true, nodeId: cr.node.id, media: cr.node.media, absPath: cr.absPath, mediaType: cr.mediaType, bytes: cr.bytes,
            tier: '', implementation: cr.node.params.workflow, resolution: res,
            warnings: [`裁切不重绘：产物与源图逐像素同源（${res}）`],
            promptNodeId: '', promptTier: '', promptFallback: '', audioRefs: [], error: '',
          }
        }
        // 输入是「画布上已有的视频」的能力不走 runRender（它按提示词 + 参考图建图）。
        // 这两个能力在工具面有专用入口；这里给一条能指路的错误，而不是让它落到生成图逻辑里报难懂的错。
        if (args.capability === 'video.upscale' || args.capability === 'video.regenerate' || args.capability === 'video.refine') {
          const toolName = args.capability === 'video.upscale' ? 'video_upscale' : args.capability === 'video.regenerate' ? 'video_regenerate' : 'video_refine'
          return {
            ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, tier: '', implementation: '', resolution: '',
            warnings: [], promptNodeId: '', promptTier: '', promptFallback: '', audioRefs: [],
            error: `capability=${args.capability} 的输入是画布上**已有的视频**（不是 prompt/参考图）：请用 ${toolName}(video_node=…)`,
          }
        }
        const hasPrompt = typeof args.prompt === 'string' && args.prompt.trim() !== ''
        if (!hasPrompt && !args.prompt_node && !args.nodeId && !args.title) {
          return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, tier: '', implementation: '', resolution: '', warnings: [], promptNodeId: '', promptTier: '', promptFallback: '', audioRefs: [], error: '缺少 prompt：请传 prompt，或传 prompt_node（分档提示词节点），或复用同一个 nodeId / 同标题' }
        }
        const r = await runRender(ctx, { ...args, exec })
        return { ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes, tier: r.tier || '', implementation: r.implementation || '', resolution: r.resolution || '', warnings: r.warnings || [], promptNodeId: r.promptNodeId || '', promptTier: r.promptTier || '', promptFallback: r.promptFallback || '', audioRefs: r.audioRefs || [], error: '' }
      } catch (error) {
        return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, tier: '', implementation: '', resolution: '', warnings: [], promptNodeId: '', promptTier: '', promptFallback: '', audioRefs: [], error: error?.message || String(error) }
      }
    },
  }

  const concatTool = {
    name: 'video_concat',
    description:
      '按给定顺序把画布上的多个视频节点拼接成一条完整成片，产物写回画布。后端自动选择：本机有 ffmpeg 走 ffmpeg（零重编码、秒级），否则退化到 ComfyUI 纯节点链路（无需任何本地二进制）。只做硬切，不做转场。**拼接会校验项目配置**：混档（R15）与交付路线未落实（R16）默认拒绝。触发词：拼接/合成全片/连成一条。',
    parameters: {
      type: 'object',
      properties: {
        nodes: {
          type: 'array',
          items: { type: 'string' },
          description: '要拼接的画布视频节点 id，按成片顺序排列（至少 2 个）。',
        },
        allowStale: { type: 'boolean', description: '默认 false：含失效片段（上游改过 / 配置变过）时拒绝拼接。确认接受混版时传 true。' },
        allowMixed: { type: 'boolean', description: '默认 false：输入片段生成档位不一致时拒绝拼接（R15）。确认接受混档时传 true。' },
        allowUnrefined: { type: 'boolean', description: '默认 false：项目 video.delivery 非 native 而片段未精修/未补帧时拒绝拼接（R16）。确认接受时传 true。' },
        conform: { type: 'string', description: "成片统一尺寸（可选）：'1080p' / '2k' / '1920x1080' 等。按「保比例铺满 + 居中裁」统一到精确框（只裁不拉伸）；需要本机 ffmpeg。混尺寸拼接时会先告警。" },
        title: { type: 'string', description: '画布节点标题，如「拼接成片」。' },
        group: { type: 'string', description: '画布分组（自由字符串，由流程 skill 定义；缺省 ungrouped）。' },
        nodeId: { type: 'string', description: '复用节点 id。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['nodes'],
    },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' }, mediaType: { type: 'string' }, bytes: { type: 'number' }, backend: { type: 'string' }, warnings: { type: 'array', items: { type: 'string' } }, error: { type: 'string' } },
      },
      render: (_args, value) => text(value.ok
        ? `已拼接节点 ${value.nodeId}（后端 ${value.backend}）\n${mediaResultDetail(value)}${value.warnings && value.warnings.length ? `\n⚠ ${value.warnings.join('\n⚠ ')}` : ''}`
        : `拼接失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        const r = await runConcat(ctx, { ...args, exec })
        return { ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes, backend: r.backend, warnings: r.warnings || [], error: '' }
      } catch (error) {
        return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, backend: '', warnings: [], error: error?.message || String(error) }
      }
    },
  }

  const extractFrameTool = {
    name: 'extract_frame',
    description:
      '从画布上的视频节点抽取一帧。用途分两类，靠 purpose 区分：'
      + '**purpose=\'check\'（缺省）** = 自检证据：只产出文件，**不进画布**（标为辅助产物，'
      + '不出现在卡片墙/节点列表/自动送达里），供 canvas_record_check 与跨镜空间对账溯源；'
      + '**purpose=\'anchor\'** = 首/末帧锚点：建画布图片节点，供 comfy_generate_video 的 '
      + 'first_frame_node / last_frame_node 引用（续接、转场镜必须用这个）。'
      + '触发词：抽帧/取末帧/取首帧。',
    parameters: {
      type: 'object',
      properties: {
        video_node: { type: 'string', description: '来源视频节点的画布 id。' },
        frame_index: {
          type: 'integer',
          description: '帧序号。负数从末尾数：-1 = 末帧（默认），0 = 首帧。',
        },
        purpose: {
          type: 'string',
          enum: ['check', 'anchor'],
          description: '用途：check（缺省）= 自检证据，只落文件、不进画布；anchor = 首/末帧锚点，建画布节点以便被 first_frame_node / last_frame_node 引用（续接镜与转场镜必须用 anchor）。',
        },
        title: { type: 'string', description: '画布节点标题，如「S03 末帧」。' },
        group: { type: 'string', description: '画布分组（自由字符串，由流程 skill 定义；缺省 ungrouped）。' },
        nodeId: { type: 'string', description: '复用节点 id。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['video_node'],
    },
    output: {
      schema: { type: 'object', properties: {
        ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' },
        mediaType: { type: 'string' }, bytes: { type: 'number' },
        purpose: { type: 'string' }, onCanvas: { type: 'boolean' },
        error: { type: 'string' },
      } },
      render: (_args, value) => text(value.ok
        ? (value.onCanvas === false
          ? `已抽帧（自检证据，不进画布）\n${value.absPath}`
          : `已抽帧节点 ${value.nodeId}\n${mediaResultDetail(value)}`)
        : `抽帧失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        const r = await runRender(ctx, {
          ...args,
          capability: 'image.from_video',
          frame_index: args.frame_index === undefined ? -1 : args.frame_index,
          exec,
        })
        // 自检留痕：把这张帧记进来源镜头的 params.checkFrames（canvas_record_check 的 pass 凭据）。
        // 记账失败不影响抽帧本身。
        const isAnchor = args.purpose === 'anchor'
        try {
          const sid = args.sessionId || exec?.agent?.id
          const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
          const project = await loadProject(root, sid)
          const src = project.nodes.find((n) => n.id === args.video_node)
          if (src) {
            // 自检帧标为辅助产物：留在 project.json 里（门要读 sourceVideo），但不作为画布内容显示。
            // anchor 帧除外——它要被 first_frame_node 引用，必须是一张正常的画布图片节点。
            if (!isAnchor) {
              const frameNode = project.nodes.find((n) => n.id === r.node.id)
              if (frameNode) {
                frameNode.params = {
                  ...(frameNode.params || {}),
                  auxiliary: true,
                  auxKind: AUX_KIND_SELF_CHECK,
                }
              }
            }
            const prev = Array.isArray(src.params?.checkFrames) ? src.params.checkFrames : []
            if (!prev.includes(r.node.id)) prev.push(r.node.id)
            src.params = { ...(src.params || {}), checkFrames: prev }
            // 抽帧溯源（与 extract_audio 的 params.source / image_crop 的 cropFrom 同构）：
            // 空间对账门要能证伪「拿别镜的帧充数」，帧节点必须记住自己出自哪一镜、哪一帧。
            annotateFrameProvenance(project, r.node.id, src, args.frame_index)
            await saveProject(root, sid, project)
          }
        } catch (e) {
          console.warn('[dsh-short-video-studio] extract_frame 记账失败（不影响抽帧）:', e?.message || String(e))
        }
        return {
          ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath,
          mediaType: r.mediaType, bytes: r.bytes,
          purpose: isAnchor ? 'anchor' : 'check',
          onCanvas: isAnchor,   // false = 不进画布（自检证据）
          error: '',
        }
      } catch (error) {
        return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, error: error?.message || String(error) }
      }
    },
  }

  const cropTool = {
    name: 'image_crop',
    description:
      '从画布上的图片节点（或图片资产）裁出一块，写成新的图片节点。**纯像素裁切**：不重绘、不采样、无提示词，产物与源图逐像素同源。默认按「面板均分」切：panels=3（三视图横排）+ panel=0 ⇒ 左侧正面格。角色卡流程**不再强制**用它派生单视图（按需只出一版）；临时要从三视图取一格时可用。触发词：裁切/裁出正面/裁单视图/切一格。',
    parameters: {
      type: 'object',
      properties: {
        image_node: { type: 'string', description: '来源：画布图片节点 id 或图片资产 id（character:…）。只有图片能裁。' },
        panel: { type: 'integer', description: '面板序号（0 起，默认 0）。只在没给 x/y/width/height 时生效：按 panels 均分取第 panel 竖条。' },
        panels: { type: 'integer', description: '面板数（默认 3，即 1×3 三视图横排）。' },
        x: { type: 'integer', description: '显式裁切左上角 x（像素）。给了任一显式矩形就走显式路径。' },
        y: { type: 'integer', description: '显式裁切左上角 y（像素），默认 0。' },
        width: { type: 'integer', description: '显式裁切宽（像素），缺省按 panels 均分。' },
        height: { type: 'integer', description: '显式裁切高（像素），缺省取满高度。' },
        character: { type: 'string', description: '角色名（角色卡双版本：与三视图卡共用同一 character）。' },
        card_variant: { type: 'string', enum: ['single', 'three'], description: '角色卡形态标记：裁正面格通常填 single。' },
        paired_node_id: { type: 'string', description: '配对节点 id（三视图卡节点）；两节点互记 pairedNodeId。' },
        title: { type: 'string', description: '画布节点标题，如「Mia 角色卡·单视图」。' },
        group: { type: 'string', description: '画布分组（自由字符串，由流程 skill 定义；缺省 ungrouped）。' },
        nodeId: { type: 'string', description: '复用节点 id（更新而非新增）。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['image_node'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' },
          mediaType: { type: 'string' }, bytes: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' },
          crop: { type: 'object' }, error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? `已裁切节点 ${value.nodeId}（${value.width}×${value.height}，来自 x=${value.crop?.x} y=${value.crop?.y}）\n${mediaResultDetail(value)}`
        : `裁切失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        const r = await runCrop(ctx, { ...args, exec })
        return {
          ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes,
          width: r.node.params.width, height: r.node.params.height, crop: r.rect, error: '',
        }
      } catch (error) {
        return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, width: 0, height: 0, crop: {}, error: error?.message || String(error) }
      }
    },
  }

  // 逐镜自检门：把「这镜看过、判定通过」落成画布上的凭据。
  // 没有 pass 记录的镜头会挡住下一镜生成（pre-execute 门，见 makeShotGateListener）。
  const recordCheckTool = {
    name: 'canvas_record_check',
    description:
      '记录某镜头的自检结论（写 node.params.selfCheck），是「逐镜自检门」的放行凭据：verdict=pass 后才会放行下一镜生成。' +
      'pass 必须至少有一张抽帧证据（extract_frame 产出的图片节点，或 frames 参数显式给出）。' +
      'checks 可选但推荐（plan/character/lipsync/subtitle/contamination/audio/style/space → pass|fail|na）：把门 3 六项 + 跨镜空间对账落成结构化结论；verdict=pass 时任何一项 fail 会被拒绝。`space` 在项目开启 spaceGate 后对同场景接/硬切镜必填（na 须在 notes 写 UNEVIDENCED）。触发词：自检通过/记录自检/标记已看。',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: '要记录的画布视频节点 id（片段）。' },
        verdict: { type: 'string', enum: ['pass', 'fail'], description: '自检结论：pass=通过、可进入下一镜；fail=不通过、需重渲本镜（重渲会重置为 pending）。' },
        frames: { type: 'array', items: { type: 'string' }, description: '本次核对用到的帧（画布图片节点 id，extract_frame 产物）。不传则用该镜头已抽的帧（params.checkFrames）。' },
        notes: { type: 'string', description: '判定说明：角色一致性 / 动作锚点 / 音频 / 字幕 / 参考图污染等，便于追溯。' },
        checks: {
          type: 'object',
          description: '门 3 六项 + 跨镜空间对账的结构化结论（推荐）：plan/character/lipsync/subtitle/contamination/audio/style/space → pass|fail|na。audio 由人工听核时写 na；silent 镜 lipsync/subtitle 可写 na；space 在 spaceGate 开启后对同场景接/硬切镜必填。verdict=pass 时任何一项 fail 都会被拒绝。',
          properties: Object.fromEntries(RECORD_CHECK_KEYS.map((k) => [k, { type: 'string', enum: RECORD_CHECK_VALUES }])),
          additionalProperties: false,
        },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['nodeId', 'verdict'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' }, status: { type: 'string' }, frames: { type: 'array', items: { type: 'string' } }, checks: { type: 'object' }, hint: { type: 'string' }, error: { type: 'string' } } },
      render: (_args, value) => text(value.ok
        ? `已记录 ${value.nodeId} 自检=${value.status}（抽帧 ${(value.frames || []).length} 张${Object.keys(value.checks || {}).length ? `，checks ${Object.entries(value.checks).map(([k, v]) => `${k}=${v}`).join(' ')}` : ''}）\n${value.hint}`
        : `记录失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        const verdict = args.verdict === 'pass' ? 'pass' : args.verdict === 'fail' ? 'fail' : ''
        const empty = (error) => ({ ok: false, nodeId: args.nodeId || '', status: '', frames: [], checks: {}, hint: '', error })
        if (!verdict) return empty("verdict 必须是 'pass' 或 'fail'")
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        const node = project.nodes.find((n) => n.id === args.nodeId)
        if (!node) return empty('画布节点不存在: ' + args.nodeId)
        if (node.kind !== 'video') return empty(`只有视频节点可以记录自检（当前 kind=${node.kind}）`)
        const given = Array.isArray(args.frames) ? args.frames.filter((x) => typeof x === 'string' && x.trim()) : []
        for (const fid of given) {
          const f = project.nodes.find((n) => n.id === fid)
          if (!f) return empty(`抽帧节点不存在: ${fid}`)
          if (f.kind !== 'image') return empty(`抽帧节点必须是图片节点: ${fid}（当前 ${f.kind}）`)
        }
        const known = Array.isArray(node.params?.checkFrames) ? node.params.checkFrames : []
        const frames = [...new Set([...known, ...given])]
        if (verdict === 'pass' && frames.length === 0) {
          return empty(`pass 需要抽帧证据：先 extract_frame(video_node='${node.id}', frame_index=0 或 -1) 抽 1–3 帧看过画面，再记录（或用 frames 参数传已抽的帧节点 id）。`)
        }
        // 结构化 checks（可选；给了就必须是已知键 + 合法值）
        let checks = {}
        if (args.checks !== undefined && args.checks !== null) {
          if (typeof args.checks !== 'object' || Array.isArray(args.checks)) return empty('checks 必须是对象')
          const unknown = Object.keys(args.checks).filter((k) => !RECORD_CHECK_KEYS.includes(k))
          if (unknown.length) return empty(`checks 含未知项：${unknown.join(' / ')}（允许：${RECORD_CHECK_KEYS.join(' / ')}）`)
          const bad = Object.entries(args.checks).filter(([, v]) => !RECORD_CHECK_VALUES.includes(v))
          if (bad.length) return empty(`checks 值非法：${bad.map(([k, v]) => `${k}=${v}`).join(' / ')}（只允许 pass / fail / na）`)
          checks = { ...args.checks }
          if (verdict === 'pass') {
            const fails = Object.entries(checks).filter(([, v]) => v === 'fail').map(([k]) => k)
            if (fails.length) {
              return empty(`verdict=pass 与 checks 冲突：${fails.join(' / ')} 是 fail。要么把 verdict 改成 fail 并重渲，要么确认后把这些项改成 pass/na。`)
            }
          }
        }
        // 跨镜空间对账门（spaceGate，默认关）：同场景 `接 S0x` / `硬切` 镜 pass 时，
        // 必须做一次「上一镜末帧 ↔ 本镜首帧」对账，并把成对帧留痕（防止拿别镜的帧充数）。
        let spacePair = null
        // 走统一入口（空间对账门不是独立监听器，位置在 canvas_record_check 内）
        if (gateEnabled(project, 'space') && verdict === 'pass') {
          const planRow = findShotPlanRow(project, node)
          const intent = spaceGateIntent(planRow?.continuityIntent)
          const prev = previousShotNode(project, node)
          if (prev && (intent === 'continue' || intent === 'hard-cut')) {
            if (!Object.prototype.hasOwnProperty.call(checks, 'space')) {
              return empty(`空间对账门未通过：${shotIdFromText(node.title) || node.title} 是同场景 ${intent === 'continue' ? '续接' : '硬切'} 镜，pass 时必须做跨镜空间对账并在 checks 里给 space=pass|fail|na（上一镜末帧 ↔ 本镜首帧）。先 extract_frame(上一镜, -1) 再记录。关闭：canvas_set_state(spaceGate=false)。`)
            }
            if (checks.space === 'na' && !/UNEVIDENCED/i.test(String(args.notes || ''))) {
              return empty('checks.space=na 时必须在 notes 里写 UNEVIDENCED，并说明看不见什么（如脚 / 地标 / 踏步），不得静默弃权。')
            }
            const paired = frames.find((fid) => {
              const f = project.nodes.find((n) => n.id === fid)
              return f?.params?.sourceVideo === prev.id
            })
            if (!paired) {
              return empty(`空间对账门未通过：frames 里没有出自上一镜「${prev.title || prev.id}」的抽帧。先 extract_frame(video_node='${prev.id}', frame_index=-1) 抽出上一镜末帧，再和本镜首帧并排对账。`)
            }
            spacePair = [prev.id, paired]
          }
        }
        node.params = {
          ...(node.params || {}),
          checkFrames: frames,
          selfCheck: {
            status: verdict, at: Date.now(), frames, checks,
            notes: String(args.notes || '').slice(0, 2000), by: 'canvas_record_check',
            ...(spacePair ? { spacePair } : {}),
          },
        }
        await saveProject(root, sid, project)
        const level = shotGateLevel(project.settings)
        const hint = verdict === 'pass'
          ? (level === 'off' ? '（shotGate=off，门控未启用）' : '下一镜可以继续渲染了。')
          : '本镜未通过：改本镜 prompt 后复用同一 nodeId 重渲（重渲会把自检重置为 pending），再自检。'
        return { ok: true, nodeId: node.id, status: verdict, frames, checks, hint, error: '' }
      } catch (error) {
        return { ok: false, nodeId: '', status: '', frames: [], checks: {}, hint: '', error: error?.message || String(error) }
      }
    },
  }

  // 创作批准账本：把「用户已确认某阶段产物」落成 project.approvals。
  // 这是 approval gate 的放行凭据——没有它，新卡/写表/Sxx 视频/拼接都会被挡。
  //
  // 账本不止记「谁调了工具」，还要记「哪一次 ask 真的被用户答了」：
  //   askId       本次绑定的人工确认（ask_user_question 的 callId，自动绑定或显式指定）
  //   nodeAsks    逐节点的凭据（assets / clips / blockout 合并批准时保留每张卡各自的那一条）
  //   autoApproved 显式 unattended 自批（无凭据；audit:session --strict 判红）
  // assets / clips / blockout 是**合并写**：本次没传的、此前已批准的节点会保留。
  const approveTool = {
    name: 'canvas_approve',
    description:
      '记录「用户已人工批准某阶段产物」的凭据（写 project.approvals），是创作批准门的放行凭据。' +
      'target=assets（角色卡/场景卡/道具卡锁定，每张卡/每组卡一次）、shotTable（七列镜头表批准，先跑 STEP 5.5 并打 shot-table self-check: passed 戳）、' +
      'storyboard（分镜批准）、clips（门 3 片段批准：per-shot 每镜一次 / batch 批量一次，要求片段已 canvas_record_check pass）、blockout（白模批准）。' +
      '**必须真的问过人**：插件自动绑定最近一次匹配的、用户答复为「锁定/批准」的 ask_user_question；没有这样的确认就拒绝（并说清是没问过人 / 问了没答 / 答的不是批准 / 确认早于这一版）。' +
      'assets / clips / blockout 与已有批准合并写，不会覆盖掉其他已批准的卡/片段。' +
      '无人值守（全程没有人在线）必须显式传 unattended:true —— 账本记 autoApproved，审计 audit:session --strict 判红。' +
      '未调用时：生成新卡、写七列镜头表、生成 Sxx 视频、video_concat 都会被 pre-execute 门 deny。' +
      '批准按配置 breakingRev 失效；重出卡 / 改表 / 改分镜 / 重渲片段会让对应批准失效。触发词：用户确认/锁定/批准。',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: APPROVAL_TARGETS, description: '批准对象：assets / shotTable / storyboard / blockout / clips。' },
        nodeIds: { type: 'array', items: { type: 'string' }, description: '目标节点 id。assets 缺省=当前全部资产卡；clips 缺省=全部镜头视频节点（params.shot=true）；blockout 缺省=全部白模视频。assets / clips / blockout 会与已有批准**合并**（不覆盖其他已批准节点）。' },
        nodeId: { type: 'string', description: 'shotTable / storyboard 的节点 id（缺省自动找镜头表 / 分镜节点）。' },
        allowStale: { type: 'boolean', description: '（仅 clips）默认 false：失效片段（上游改过 / 配置变过）不能批准。确认接受混版时传 true，会记进批准备注。' },
        askId: { type: 'string', description: '人工确认的 ask_user_question callId（可选）。缺省由插件自动绑定最近一次「主体匹配 + 答复为批准 + 晚于产物创建」的 ask；显式传时校验该 ask 确实存在且答复为批准。' },
        unattended: { type: 'boolean', description: '无人值守自批（默认 false）。仅当确实没有人在线、无法出选项卡时使用；账本记 autoApproved=true，审计 audit:session --strict 判红。' },
        note: { type: 'string', description: '用户选择或备注（可选，便于追溯）。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['target'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          target: { type: 'string' },
          nodeIds: { type: 'array', items: { type: 'string' } },
          nodeId: { type: 'string' },
          askId: { type: 'string' },
          autoApproved: { type: 'boolean' },
          hint: { type: 'string' },
          approvals: { type: 'object' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? `已记录 ${value.target} 批准${value.nodeId ? `（节点 ${value.nodeId}）` : ''}${value.nodeIds?.length ? `（${value.nodeIds.length} 个节点）` : ''}` +
          `${value.askId ? `｜绑定人工确认 askId=${value.askId}` : ''}` +
          `${value.autoApproved ? '｜⚠ 无人值守自批（autoApproved）' : ''}\n${value.hint}`
        : `批准失败: ${value.error}`),
    },
    async execute(args, exec) {
      const target = String(args.target || '')
      const fail = (error) => ({ ok: false, target, nodeIds: [], nodeId: '', askId: '', autoApproved: false, hint: '', approvals: {}, error })
      try {
        if (!APPROVAL_TARGETS.includes(target)) return fail(`target 必须是 ${APPROVAL_TARGETS.join(' / ')}`)
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        if (!project.approvals) project.approvals = {}
        const rev = approvalConfigRev(project)
        const at = Date.now()
        const note = String(args.note || '').slice(0, 500)
        const unattended = args.unattended === true
        const givenIds = Array.isArray(args.nodeIds)
          ? args.nodeIds.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
          : []
        const nodeById = (id) => (project.nodes || []).find((n) => n.id === id)
        // 「这一版产物」的时间：重出/换媒体保留 createdAt，所以取 createdAt 与 updatedAt 的较大者，
        // 否则重出后的新内容会被旧确认背书（实测漏洞）。
        const maxCreatedAt = (nodes) => nodes.reduce((max, n) => Math.max(max, Number(n?.createdAt) || 0, Number(n?.updatedAt) || 0), 0)

        // ---- 1. 选节点 ----
        let nodes = []
        let nodeId = ''
        if (target === 'assets') {
          // D1「认产物」：给的是 entity 卡时，展开成它的产物记录（记录才进账本）。
          const expandOwner = (n) => {
            if (!n) return []
            if (isAssetCard(n)) return [n]
            if (n.kind === 'entity' && n.params?.mediaRecords && typeof n.params.mediaRecords === 'object') {
              return Object.values(n.params.mediaRecords).filter(Boolean).map(nodeById).filter(Boolean)
            }
            return [n]
          }
          if (givenIds.length) {
            const picked = givenIds.map(nodeById)
            if (picked.some((n) => !n)) return fail('以下节点不存在：' + givenIds.join('、'))
            nodes = picked.flatMap(expandOwner)
          } else {
            nodes = [...assetCardsOf(project), ...ownerCardsWithRecords(project).flatMap(expandOwner)]
          }
          if (!nodes.length) return fail('画布上还没有可批准的资产产物（角色卡/场景卡/道具卡，或带产物记录的卡片）；先出卡，锁定后再批准')
          const bad = nodes.filter((n) => !isAssetCard(n))
          if (bad.length) return fail('以下节点不是可批准的资产产物（需要是资产卡，或带产物记录的卡片）：' + bad.map((n) => n?.id || '?').join('、'))
        } else if (target === 'shotTable') {
          const node = args.nodeId ? nodeById(args.nodeId) : findShotPlan(project)?.node
          if (!node) return fail('找不到镜头表节点：先用 canvas_put 写七列镜头表（nodes 里 kind=table）')
          if (!parseShotTableContent(node.content)) return fail('该节点不是七列镜头表（列头/分隔不匹配）')
          if (!/shot-table self-check:\s*passed/i.test(String(node.content))) {
            return fail('镜头表还没打自检戳：先跑 STEP 5.5 十四项自检，在表格顶部写 `shot-table self-check: passed at <时间戳>`，再批准')
          }
          nodeId = node.id
          nodes = [node]
        } else if (target === 'storyboard') {
          const node = args.nodeId ? nodeById(args.nodeId) : storyboardNodeOf(project)
          if (!node) return fail('找不到分镜文本节点：先 canvas_put 写分镜文本节点（nodes 里 kind=text、标题含「分镜」）')
          if (node.kind !== 'text') return fail(`分镜节点必须是 text（当前 kind=${node.kind}）`)
          nodeId = node.id
          nodes = [node]
        } else if (target === 'blockout') {
          // 白模视频批准：节点必须是 params.blockout=true 的视频；镜头号取自 params.shotId / 标题。
          nodes = givenIds.length ? givenIds.map(nodeById) : (project.nodes || []).filter(isBlockoutNode)
          if (!nodes.length) return fail('没有可批准的白模视频（节点需 params.blockout=true；先跑 blockout:film 并按镜头落节点）')
          const bad = nodes.filter((n) => !isBlockoutNode(n))
          if (bad.length) return fail('以下节点不是白模视频（需 kind=video 且 params.blockout=true）：' + bad.map((n) => n?.id || '?').join('、'))
          const noShot = nodes.filter((n) => !(String(n.params?.shotId || '') || shotIdFromText(n.title)))
          if (noShot.length) {
            return fail('这些白模视频没有镜头号（params.shotId 或标题里的 Sxx）：' + noShot.map((n) => n.id).join('、'))
          }
        } else if (target === 'clips') {
          nodes = givenIds.length ? givenIds.map(nodeById) : (project.nodes || []).filter((n) => n.kind === 'video' && (n.params?.shot === true || shotIdFromText(n.title)))
          if (!nodes.length) return fail('没有可批准的片段（镜头节点需 params.shot=true；先渲片段）')
          const bad = nodes.filter((n) => !n || n.kind !== 'video')
          if (bad.length) return fail('以下节点不是视频：' + bad.map((n) => n?.id || '?').join('、'))
          // 期 2（D6）：**失效片段不能被批准**。失效只标记不删除，但"批准一个已知过期的片段"
          // 会让批准账本说谎——批准的是"这一版可以进成片"，而这一版的上游已经变了。
          // 要过这道，要么重渲该镜（状态自然回到 ready），要么显式放宽（下面 allowStale）。
          {
            const graph = analyzeProject(project, { shaOf: (ref) => inputSha(ref, { project, root }), strictBuild: project.settings?.features?.canvasV2 === true })
            const staleNodes = nodes.filter((n) => {
              const st = graph.nodes.get(n.id)?.status
              return st === 'stale' || st === 'blocked'
            })
            if (staleNodes.length && args.allowStale !== true) {
              const detail = staleNodes.slice(0, 5).map((n) => {
                const info = graph.nodes.get(n.id)
                return `「${n.title || n.id}」${info?.reasons?.[0]?.detail || info?.status || ''}`
              }).join('；')
              return fail(`这些片段已失效（上游改过或配置变过），不能带着过期状态被批准：`
                + `${staleNodes.map((n) => n.title || n.id).join('、')}。原因：${detail}。`
                + `修法：重渲这些镜（重渲后状态自动回到 ready），或确认接受混版后传 allowStale=true（会记进批准备注）。`
                + `用 canvas_graph 可查完整失效清单。`)
            }
          }
          const level = shotGateLevel(project.settings)
          if (level !== 'off') {
            const pending = nodes.filter((n) => String(n.params?.selfCheck?.status || '') !== 'pass')
            if (pending.length) {
              return fail(`这些片段还没通过 AI 自检（先 extract_frame 抽帧核对 + canvas_record_check pass）：${pending.map((n) => n.id).join('、')}`)
            }
          }
        }

        // ---- 2. 人工凭据 ----
        // 主体匹配用的正则：卡片按「角色名 / 卡种词」；其余 target 按关键词（见 ASK_SUBJECT_KEYWORDS）。
        const cardSubjectRes = (cards) => {
          const res = []
          for (const card of cards) {
            const kind = assetKindOf(card)
            const kindRe = kind === 'character'
              ? /角色卡|角色设计|character\s*(card|design)/i
              : kind === 'scene'
                ? /场景卡|场景设计|scene\s*(card|design)|environment/i
                : /道具卡|prop\s*card/i
            res.push(kindRe)
            const name = String(card?.params?.character || '').trim() || String(card?.title || '')
              .replace(/角色卡|角色设计|场景卡|场景设计|道具卡|场景|角色|·|v\d+$/gi, '').replace(/\s+/g, ' ').trim()
            if (name) res.push(new RegExp(escapeRegExp(name), 'i'))
          }
          return res
        }
        const label = {
          assets: '资产卡锁定',
          shotTable: '镜头表批准',
          storyboard: '分镜批准',
          clips: '片段批准',
          blockout: '白模批准',
        }[target]
        const call = (target === 'shotTable' || target === 'storyboard')
          ? `canvas_approve(target='${target}', nodeId='${nodeId}')`
          : `canvas_approve(target='${target}', nodeIds=[...])`
        const proofArgs = {
          label,
          call,
          subjectRes: target === 'assets' ? cardSubjectRes(nodes) : [],
          subjectAt: maxCreatedAt(nodes),
          askId: args.askId,
        }
        let askId = ''
        if (!unattended) {
          const proof = resolveAskProof(project, target, proofArgs)
          if (!proof.ok) {
            return fail(`${proof.error}。若本次确实无人值守（全程无人在线、无法出选项卡），必须显式传 unattended:true —— 账本会记 autoApproved，audit:session --strict 判红`)
          }
          askId = proof.askId
        }

        // ---- 3. 写账本（带合并语义） ----
        const prev = approvalEntry(project, target)
        const sameRev = prev && Number(prev.configRev) === rev
        const prevIds = sameRev && Array.isArray(prev.nodeIds) ? prev.nodeIds : []
        const prevAsks = sameRev && prev.nodeAsks && typeof prev.nodeAsks === 'object' ? { ...prev.nodeAsks } : {}
        const proofFor = (id) => (unattended ? UNATTENDED_PROOF : (askId || ''))
        let entry
        if (target === 'assets' || target === 'clips' || target === 'blockout') {
          const nodeAsks = { ...prevAsks }
          for (const n of nodes) nodeAsks[n.id] = proofFor(n.id)
          const ids = [...new Set([...prevIds, ...nodes.map((n) => n.id)])]
          const base = { at, configRev: rev, nodeIds: ids, nodeAsks, by: 'canvas_approve', note }
          if (target === 'blockout') {
            // 白模批准还要绑场景指纹：hash 覆盖合并后的全部节点
            const byId = new Map(nodes.map((n) => [n.id, n]))
            const get = (id) => byId.get(id) || nodeById(id)
            base.hash = textHash(ids.map((id) => {
              const n = get(id)
              return `${id}:${n?.params?.documentSha256 || ''}:${n?.params?.sceneSeq || ''}`
            }).join('|'))
            // 合并来的节点若已不是白模/已消失，剔除（避免用一个过时节点把 hash 撑大）
            base.nodeIds = ids.filter((id) => isBlockoutNode(get(id)))
          }
          base.autoApproved = Object.values(nodeAsks).some((v) => v === UNATTENDED_PROOF)
          entry = base
        } else {
          entry = {
            at, configRev: rev, nodeId, hash: textHash(nodes[0].content), by: 'canvas_approve', note,
            ...(askId ? { askId } : {}),
            ...(unattended ? { autoApproved: true } : {}),
          }
        }
        project.approvals[target] = entry
        await saveProject(root, sid, project)
        return {
          ok: true,
          target,
          nodeIds: entry.nodeIds || [],
          nodeId,
          askId,
          autoApproved: entry.autoApproved === true,
          hint: unattended
            ? '⚠ 已按无人值守落账（autoApproved）：这份批准没有人工确认，audit:session --strict 会判红；有人在线时应重新出选项卡确认。'
            : target === 'clips'
              ? '片段批准已记录；可以 video_concat 拼接了。'
              : target === 'blockout'
                ? '白模已批准；可以用它作 ref_video_nodes 渲 Sxx 真视频了。'
                : '批准已记录；下一步可以继续（生成下一张卡 / 写镜头表 / 渲 Sxx 视频）。',
          approvals: approvalSummary(project),
          error: '',
        }
      } catch (error) {
        return fail(error?.message || String(error))
      }
    },
  }

  const extractAudioTool = {
    name: 'extract_audio',
    description:
      '从画布视频节点抽取音轨，存为画布音频节点（可再作 comfy_generate_video 的 audio_ref_nodes 声线参考）。优先 ffmpeg；本机没有 ffmpeg 时自动走 ComfyUI 的 LoadVideo→GetVideoComponents→SaveAudio，无需本地二进制。触发词：抽音轨/取声线/提取声音。',
    parameters: {
      type: 'object',
      properties: {
        video_node: { type: 'string', description: '来源视频节点的画布 id。' },
        title: { type: 'string', description: '画布节点标题，如「S01 声线参考」。' },
        group: { type: 'string', description: '画布分组。' },
        nodeId: { type: 'string', description: '复用节点 id（更新而非新增）。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['video_node'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' }, mediaType: { type: 'string' }, bytes: { type: 'number' }, backend: { type: 'string' }, error: { type: 'string' } } },
      render: (_args, value) => text(value.ok ? `已抽音轨节点 ${value.nodeId}（后端 ${value.backend}）\n${mediaResultDetail(value)}` : `抽音轨失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        const r = await runExtractAudio(ctx, { ...args, exec })
        return { ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes, backend: r.backend, warnings: r.warnings || [], error: '' }
      } catch (error) {
        return { ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, backend: '', warnings: [], error: error?.message || String(error) }
      }
    },
  }

  const upscaleTool = {
    name: 'video_upscale',
    description:
      '**（旧别名，建议改用 video_refine）** 视频超分/恢复（U3）：把画布上一个**已生成的视频节点**放大并写回画布（音轨原样带回——音频从不经过模型）。' +
      '与生成工具同构：tier 走注册表解析，workflow 可显式指定实现，模型走资产槽可替换。' +
      '交付尺寸由实现的**尺寸来源**决定：倍率形态（像素空间 CNN，交付 = 源 × 倍率）或短边形态' +
      '（扩散/恢复类模型，交付由实现的目标短边推导）。target_width 两种形态都可用——' +
      '前者是事后收敛（超出倍率能力只是插值，会告警），后者**回注给模型按目标渲染**；都按 32 对齐。' +
      '长片只在实现声明可被外层切块（chunking=caller，逐帧独立）时按像素-帧预算自动分块再拼回；' +
      '自带跨帧时间先验的实现由它自己管显存（batch / tiling），外层不切。' +
      '推荐**对单个分镜放大**（成片先拼后放会让失败代价与显存峰值都放大到全片）。触发词：超分/放大/提分辨率/2K/4K。',
    parameters: {
      type: 'object',
      properties: {
        video_node: { type: 'string', description: '要放大的画布视频节点 id（源片）。' },
        target_width: { type: 'integer', description: '目标交付宽度（可选；按 32 对齐，高度按原比例同步）。倍率形态=事后收敛到该宽度（超过实现的倍率能力时只是插值，会告警）；短边形态=反解短边回注实现，让它按目标渲染。不传=用实现自己的尺寸。' },
        chunk_frames: { type: 'integer', description: '每块帧数（可选；缺省按像素-帧预算自动决定，只有超预算的长片才会分块）。实现声明 upscale.chunking="internal"（自带跨帧时间先验）时不会自动分块，显式传它会出警告。' },
        title: { type: 'string', description: '画布节点标题。' },
        group: { type: 'string', description: '画布分组。' },
        nodeId: { type: 'string', description: '复用节点 id（更新而非新增）。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['video_node'],
    },
    // 宿主 tools.register 强制要求 output { schema, render }：缺了会在注册时抛
    // TypeError，整条 apply 随之失败（工具与路由一起没了）。schema 只允许
    // type/oneOf/properties/required/additionalProperties/items/enum/const 子集，
    // 且 type 不能写成数组 ⇒ plan 的"空"用 {} 而不是 null。
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          nodeId: { type: 'string' },
          media: { type: 'string' },
          absPath: { type: 'string' },
          mediaType: { type: 'string' },
          bytes: { type: 'number' },
          backend: { type: 'string' },
          chunks: { type: 'integer' },
          plan: {
            type: 'object',
            properties: {
              natural: { type: 'object' },
              delivery: { type: 'object' },
              // sizing='short-side' 时 factor 为 null（倍率是推导的），输出侧省略该键（见 execute）
              factor: { type: 'number' },
              shortSide: { type: 'integer' },
              maxEdge: { type: 'integer' },
              sizing: { type: 'string' },
              align: { type: 'integer' },
              warning: { type: 'string' },
            },
          },
          warnings: { type: 'array', items: { type: 'string' } },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? `已超分 ${value.nodeId} → ${value.media}` +
          (value.plan && value.plan.delivery ? `（交付 ${value.plan.delivery.w}×${value.plan.delivery.h}）` : '') +
          (value.chunks > 1 ? ` · 分 ${value.chunks} 块` : '') +
          (value.warnings && value.warnings.length ? `\n⚠ ${value.warnings.join('\n⚠ ')}` : '')
        : `超分失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        const r = await runUpscale(ctx, { ...args, exec })
        // output schema 里 factor 是 number、shortSide 是 integer，而两个形态各自会把**不属于自己的**
        // 那个键置为 null（短边形态无倍率、倍率形态无短边——都不编数）。宿主 schema 子集不支持
        // type 数组 / null 联合 ⇒ 输出侧统一**省略** null 键，改由 sizing 表明是哪种形态。
        // 旧 output schema 只认这几个键；新 plan 形状更宽，这里显式回填（不是透传）
        const rp = r.plan || {}
        const plan = {
          natural: rp.natural || { w: 0, h: 0 },
          delivery: rp.delivery || { w: 0, h: 0 },
          sizing: rp.sizing || '',
          align: REFINE_ALIGN,
        }
        if (rp.factor) plan.factor = rp.factor
        else if (rp.target?.shortSide) plan.shortSide = rp.target.shortSide
        plan.warning = (rp.warnings && rp.warnings[0]) || ''
        return {
          ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType,
          bytes: r.bytes, backend: r.backend, chunks: r.chunks, plan, warnings: r.warnings || [], error: '',
        }
      } catch (error) {
        return {
          ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0,
          backend: '', chunks: 0, plan: {}, warnings: [], error: error?.message || String(error),
        }
      }
    },
  }

  const regenerateTool = {
    name: 'video_regenerate',
    description:
      '**（旧别名，建议改用 video_refine(strategy="regenerate")）** 视频重生成（1080p / 2K）：把画布上一个**已生成的 768p 片段**在目标分辨率上**重新生成**——' +
      'latent 3D 放大 → σ0.909 起 3 步 Euler（CFG=1）→ 快解码，**会重画内容**（不是超分，也不保身份）。' +
      '输入是画布视频节点；提示词缺省沿用源片段记录的那一份（外部导入/拼接成片没有 prompt，必须显式传）。' +
      '音频不参与重采样（σ=0），产物把**源音轨原样接回**；帧数与源片一致，交付尺寸由实现声明的目标网格决定' +
      '（1080p → 1920×1080、2k → 2560×1440，竖屏自动翻转）。' +
      '源片护栏：24fps、帧数在实现训练区间内（约 121–362 帧）、必须有提示词——不符合会**显式报错**而不是硬跑。' +
      '**产物必须抽帧核对**（身份/口型会漂），`start_sigma` 0.8 更贴草稿。要保内容的放大请用 video_upscale。',
    parameters: {
      type: 'object',
      properties: {
        video_node: { type: 'string', description: '要重生成的画布视频节点 id（源片，通常是 768p 片段）。' },
        prompt: { type: 'string', description: '提示词（可选）。缺省沿用源节点记录的 prompt；外部/拼接片段必须显式传。' },
        handoff: { type: 'string', enum: ['auto', 'latent', 'video'], description: '交接方式（缺省 auto）：auto=源节点有可用 draft latent 就走 latent（无 mp4 往返），否则退回视频入口并说明原因；latent=强制，不满足直接报错；video=强制走视频入口。返回里 handoff/handoffReason 会写明这次实际走了哪条。' },
        target: { type: 'string', description: '目标网格名（由实现声明，如 1080p / 2k）。缺省用实现的默认目标。' },
        start_sigma: { type: 'number', description: '起始噪声（可选，0 = 发布配方 0.909；0.8 更贴草稿但细节少）。' },
        steps: { type: 'integer', description: '重生成步数（可选，缺省 3；2 步更快但细纹理更软）。' },
        seed: { type: 'integer', description: '随机种子（可选；同源同 seed 可复现）。' },
        title: { type: 'string', description: '画布节点标题。' },
        group: { type: 'string', description: '画布分组。' },
        nodeId: { type: 'string', description: '复用节点 id（重生成同一节点时传它）。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['video_node'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' },
          mediaType: { type: 'string' }, bytes: { type: 'number' }, backend: { type: 'string' },
          target: { type: 'string' },
          handoff: { type: 'string' }, handoffReason: { type: 'string' },
          delivery: { type: 'object', properties: { w: { type: 'integer' }, h: { type: 'integer' } } },
          frames: { type: 'integer' }, seed: { type: 'integer' },
          warnings: { type: 'array', items: { type: 'string' } }, error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? `已重生成 ${value.nodeId} → ${value.media}` +
          (value.delivery ? `（${value.target} ${value.delivery.w}×${value.delivery.h} · ${value.frames} 帧）` : '') +
          (value.handoff ? ` · 交接 ${value.handoff}${value.handoffReason ? `（${value.handoffReason}）` : ''}` : '') +
          (value.warnings && value.warnings.length ? `\n⚠ ${value.warnings.join('\n⚠ ')}` : '')
        : `重生成失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        const r = await runRegenerate(ctx, { ...args, exec })
        return {
          ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType,
          bytes: r.bytes, backend: r.backend, target: r.node.params.target,
          handoff: r.handoff || '', handoffReason: r.handoffReason || '',
          delivery: r.plan.delivery, frames: r.node.params.length, seed: r.seed,
          warnings: r.warnings || [], error: '',
        }
      } catch (error) {
        return {
          ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, backend: '',
          target: '', handoff: '', handoffReason: '', delivery: { w: 0, h: 0 }, frames: 0, seed: 0, warnings: [], error: error?.message || String(error),
        }
      }
    },
  }

  const refineTool = {
    name: 'video_refine',
    description:
      '视频精修（统一契约）：把画布上的**已生成片段**放大（保内容）或重画到目标分辨率。' +
      '一个调用表达「目标分辨率」，实现由配置决定：strategy=preserve 只做保内容放大（factor/target 类），' +
      "strategy=regenerate 会重画内容（grid 类，需要 prompt、要求 24fps 与 121–362 帧）。" +
      "target 支持 '1080p' / '720p' / '1440p' / '2k' / '4k' / '1920x1080' / '2x'；" +
      'fit=keep（默认）保比例交付（1.75:1 源 1080p ⇒ 1920×1088），fit=cover 裁到精确框（1920×1080）。' +
      '音轨从不经过模型（原样带回）。触发词：超分/放大/提分辨率/重生成/精修。',
    parameters: {
      type: 'object',
      properties: {
        video_node: { type: 'string', description: '要精修的画布视频节点 id（源片）。' },
        target: { type: 'string', description: "目标分辨率：'720p' | '1080p' | '1440p' | '2k' | '4k' | '1920x1080' | '2x' | '4x'（省略 = 实现默认，不猜）" },
        fit: { type: 'string', enum: ['keep', 'cover'], description: 'keep=保比例（1080p ⇒ 1920×1088，零裁切）；cover=精确框（1920×1080，居中裁 8 px）。缺省 keep。' },
        strategy: { type: 'string', enum: ['preserve', 'regenerate'], description: 'preserve=只放大不改内容（缺省）；regenerate=重画内容（会改身份/口型，必须给 prompt）。不自动跨类。' },
        prompt: { type: 'string', description: '重画（regenerate）用的提示词；缺省沿用源节点记录的那一份（外部导入片段必须显式传）。' },
        handoff: { type: 'string', enum: ['auto', 'latent', 'video'], description: '重画的交接物：auto 优先吃 balanced 渲染存的 draft latent；缺省 auto。' },
        start_sigma: { type: 'number', description: '重画的起始噪声（0.8 更贴草稿，0.909 是发布配方）。' },
        steps: { type: 'integer', description: '重画的采样步数（缺省取实现声明，通常 3）。' },
        seed: { type: 'integer', description: '随机种子（可选）。' },
        target_width: { type: 'integer', description: '兼容旧参数：等价 target={width}（按该宽收敛、高度跟源比例）；与新 target 二选一。' },
        chunk_frames: { type: 'integer', description: '放大的分块帧数（可选；缺省按像素-帧预算自动决定）。' },
        title: { type: 'string', description: '画布节点标题。' },
        group: { type: 'string', description: '画布分组。' },
        nodeId: { type: 'string', description: '复用节点 id（更新而非新增）。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['video_node'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          nodeId: { type: 'string' },
          media: { type: 'string' },
          absPath: { type: 'string' },
          mediaType: { type: 'string' },
          bytes: { type: 'number' },
          backend: { type: 'string' },
          refine: {
            type: 'object',
            properties: {
              strategy: { type: 'string' },
              sizing: { type: 'string' },
              targetLabel: { type: 'string' },
              deliveryWidth: { type: 'integer' },
              deliveryHeight: { type: 'integer' },
              exact: { type: 'boolean' },
              cropX: { type: 'integer' },
              cropY: { type: 'integer' },
              cropW: { type: 'integer' },
              cropH: { type: 'integer' },
              factor: { type: 'integer' },
              handoff: { type: 'string' },
              chunks: { type: 'integer' },
            },
          },
          warnings: { type: 'array', items: { type: 'string' } },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? `已精修 ${value.nodeId} → ${value.media}（${(value.refine || {}).strategy} · ${(value.refine || {}).targetLabel || (value.refine || {}).sizing} · 交付 ${(value.refine || {}).deliveryWidth}×${(value.refine || {}).deliveryHeight}${(value.refine || {}).exact ? ' · 精确' : ''}）` +
          ((value.refine || {}).cropW ? `（裁 ${value.refine.cropW}×${value.refine.cropH} @ ${value.refine.cropX},${value.refine.cropY}）` : '') +
          ((value.warnings || []).length ? `\n⚠ ${value.warnings.join('\n⚠ ')}` : '')
        : `精修失败: ${value.error}`),
    },
    async execute(args, exec) {
      let strategy = args.strategy === 'regenerate' || args.strategy === 'preserve' ? args.strategy : ''
      let target = args.target
      // 缺省策略/目标：读项目配置卡（delivery → strategy/target），但绝不被配置**改写显式参数**
      if (!strategy || (!target && !args.target_width)) {
        try {
          const { root, sessionId } = resolveSessionRoot(ctx, args.sessionId, args.workspaceId, exec)
          const project = await loadProject(root, sessionId)
          const route = refineRouteFromDelivery(project.settings)
          if (route) {
            if (!strategy) strategy = route.strategy
            if (!target && !args.target_width) target = route.target
            if (!args.strategy) {
              console.error(`[video_refine] 路由来自项目配置 video.delivery=${project.settings?.video?.delivery || ''} → strategy=${route.strategy} target=${route.target}`)
            }
          }
        } catch { /* 读不到配置就按缺省走 */ }
      }
      if (!strategy) strategy = 'preserve'
      const blank = {
        ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0, backend: '',
        refine: { strategy, sizing: '', targetLabel: '', deliveryWidth: 0, deliveryHeight: 0, exact: false, cropX: 0, cropY: 0, cropW: 0, cropH: 0, factor: 0, handoff: '', chunks: 0 },
        warnings: [], error: '',
      }
      try {
        const r = strategy === 'regenerate'
          ? await runRegenerate(ctx, { ...args, target, exec })
          : await runUpscale(ctx, { ...args, target, exec })
        const p = r.plan || {}
        return {
          ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes,
          backend: r.backend || '', refine: {
            strategy,
            sizing: p.sizing || '',
            targetLabel: p.target?.label || '',
            deliveryWidth: p.delivery?.w || 0,
            deliveryHeight: p.delivery?.h || 0,
            exact: p.exact === true,
            cropX: p.crop?.x || 0,
            cropY: p.crop?.y || 0,
            cropW: p.crop?.w || 0,
            cropH: p.crop?.h || 0,
            factor: p.factor || 0,
            handoff: r.handoff || '',
            chunks: r.chunks || 0,
          },
          warnings: r.warnings || [], error: '',
        }
      } catch (error) {
        return { ...blank, error: error?.message || String(error) }
      }
    },
  }

  const interpolateTool = {
    name: 'video_interpolate',
    description:
      '视频补帧（VFI）：把画布上一个**已生成的视频节点**提升帧率并写回画布（音轨直通、时长与源一致、分辨率不变）。' +
      '整数倍目标（24→48/72/96）走 ComfyUI 原生补帧；非整数倍（24→60、24→30）先出整数倍母版，再由 runner 用 ffmpeg 抽到目标帧率（需本机 ffmpeg）。' +
      'D2：尾部补齐到「源帧数 × 倍率」，避免逐镜拼接累积漂移。**逐镜补、不要对成片补**（硬切处会生成两场之间的形变帧）。触发词：补帧/提帧率/48fps/60fps/丝滑。',
    parameters: {
      type: 'object',
      properties: {
        video_node: { type: 'string', description: '要补帧的画布视频节点 id（源片，kind=video）。' },
        target_fps: { type: 'integer', description: '目标帧率（如 48 / 60 / 30）。缺省 = 源帧率 × 默认倍率（清单 defaultMultiplier，RIFE 为 ×2 ⇒ 48fps）。' },
        multiplier: { type: 'integer', description: '模型补帧倍率（2–16 整数）。显式传时母版帧率 = 源×倍率；不传则按 target_fps 自动反解最小整数倍（24→60 解得 ×5）。' },
        title: { type: 'string', description: '画布节点标题，如「S01 片段 · 补帧 48fps」。' },
        group: { type: 'string', description: '画布分组（自由字符串，由流程 skill 定义；缺省 ungrouped）。' },
        nodeId: { type: 'string', description: '复用节点 id（更新而非新增）。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['video_node'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, absPath: { type: 'string' },
          mediaType: { type: 'string' }, bytes: { type: 'number' },
          targetFps: { type: 'integer' }, sourceFps: { type: 'number' }, multiplier: { type: 'integer' },
          plan: { type: 'object' }, retimed: { type: 'boolean' },
          warnings: { type: 'array', items: { type: 'string' } }, error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? `已补帧 ${value.nodeId} → ${value.media}\n源 ${value.sourceFps}fps ×${value.multiplier} → ${value.targetFps}fps`
          + (value.warnings && value.warnings.length ? `\n⚠ ${value.warnings.join('\n⚠ ')}` : '')
        : `补帧失败: ${value.error}`),
    },
    async execute(args, exec) {
      try {
        const r = await runInterpolate(ctx, { ...args, exec })
        return {
          ok: true, nodeId: r.node.id, media: r.node.media, absPath: r.absPath, mediaType: r.mediaType, bytes: r.bytes,
          targetFps: r.node.params.fps, sourceFps: r.node.params.sourceFps, multiplier: r.node.params.multiplier,
          plan: r.plan, retimed: r.retimed, warnings: r.warnings || [], error: '',
        }
      } catch (error) {
        return {
          ok: false, nodeId: '', media: '', absPath: '', mediaType: '', bytes: 0,
          targetFps: 0, sourceFps: 0, multiplier: 0, plan: {}, retimed: false, warnings: [], error: error?.message || String(error),
        }
      }
    },
  }

  const listWorkflowsTool = {
    name: 'comfy_list_workflows',
    description: '列出可用的生成能力与**档位**（含可用性、交付尺寸、实测耗时）。**实现由配置决定**，调用方只按「能力 + 档位」请求，不需要（也不应该）知道具体工作流 id。',
    parameters: { type: 'object', properties: {}, required: [] },
    output: {
      schema: { type: 'object', properties: { capabilities: { type: 'array', items: { type: 'object' } }, diagnostics: { type: 'string' } } },
      render: (_args, value) => {
        const main = (Array.isArray(value.capabilities) ? value.capabilities : []).map((c) => {
          if (!c.tiered) {
            return `${c.capability}（未分档：只有唯一实现，忽略档位请求）`
          }
          const lines = [`${c.capability}\t档位=${(c.tiers || []).join(' / ')}`]
          for (const t of c.tierInfo || []) {
            const av = t.ok ? '✓可用' : `✗不可用${t.missing && t.missing.length ? `(缺节点 ${t.missing.join(',')})` : ''}`
            const nativeNote = t.native && (t.native.minArea || t.native.maxArea)
              ? `（原生 ${t.native.minArea ? (t.native.minArea / 1e6).toFixed(2) : '0'}–${t.native.maxArea ? (t.native.maxArea / 1e6).toFixed(2) : '∞'}MP）`
              : ''
            const size = t.regenerateTargets && t.regenerateTargets.length
              ? `目标 ${t.regenerateTargets.join(' / ')}`
              : (t.area
                ? `默认面积 ${(t.area / 1e6).toFixed(2)}MP${nativeNote}`
                : (t.longSide
                  ? `长边 ${t.longSide}${nativeNote}`
                  : (t.referencePixels ? `参考图预算 ${t.referencePixels}px` : '跟随输入')))
            const policyNote = t.policy === 'follow-input' ? ' · 跟参考图' : ''
            lines.push(`  [${t.tier}] ${av} · ${size}${policyNote}${t.estSeconds ? ` · 约 ${t.estSeconds}s` : ''}${t.count > 1 ? ` · ${t.count} 个并列实现` : ''}`)
            // 时序与提示词约束：下游 skill 必须知道才能产出合规产物（不写就只能靠实测反推再硬编码）
            const bits = []
            if (t.timing) {
              const { frameStep, minFrames, maxFrames, fps } = t.timing
              const grid = maxFrames
                ? `帧数 = ${minFrames} + ${frameStep}k ≤ ${maxFrames}（${fps}fps）`
                : `帧数 = ${minFrames} + ${frameStep}k（${fps}fps）`
              bits.push(grid)
            }
            if (t.promptContract) bits.push(`提示词契约 ${t.promptContract}`)
            if (bits.length) lines.push(`      ↳ ${bits.join(' · ')}`)
          }
          return lines.join('\n')
        }).join('\n') || '(无工作流)'
        const diag = value.diagnostics ? `\n\n诊断（排障用，技能/流程不必引用）：\n${value.diagnostics}` : ''
        return text(main + diag)
      },
    },
    async execute() {
      const registry = getRegistry()
      const matrix = await describeTierMatrix(registry)
      const capabilities = Object.entries(registry.byCapability).map(([cap, ms]) => {
        const preferred = getPreferred(cap)
        const m = matrix[cap] || {}
        return {
          capability: cap,
          default: preferred[0] || (ms[0] && ms[0].id) || '',
          tiered: Boolean(m.tiered),
          tiers: m.tiers || [],
          selection: m.selection || {},
          groups: m.groups || [],
          unclassified: m.unclassified || [],
          workflows: ms.map((w) => ({
            id: w.id,
            displayName: w.displayName || w.id,
            modes: Object.keys(w.modes || {}),
            tier: w.tier || '',
            group: groupNameOf(w),
            accel: w.accel || '',
            internal: Boolean(w.internal),
            requiresNodes: w.requiresNodes || [],
            estSeconds: Number.isFinite(w.estSeconds) ? w.estSeconds : null,
            output: w.output || {},
            constraints: w.constraints || {},
          })),
          // 主输出用的**档位视角**：每个档位一行（可用性 / 交付尺寸 / 耗时 / 并列实现数）。
          // 实现 id 只出现在 diagnostics 里——调用方按「能力 + 档位」请求，不需要知道工作流。
          tierInfo: (m.tiers || []).map((t) => {
            const list = (m.groups || []).flatMap((g) => g.tiers?.[t] || [])
            const pick = list.find((w) => !w.accel) || list[0]
            const man = pick ? registry.byId[pick.id] : null
            const mp = (man && man.modes && man.modes[man.tier]) || {}
            return {
              tier: t,
              ok: list.some((w) => w.available !== false),
              count: list.length,
              longSide: mp.longSide || man?.resolution?.longSide || null,
              // 契约 v2：本档默认目标面积 / 实现原生面积区间 / 输出口径（不再把分辨率写进档位名）
              area: mp.area || man?.resolution?.area || null,
              native: man?.resolution?.native || null,
              policy: man?.resolution?.policy || null,
              referencePixels: mp.referencePixels || null,
              // 重生成类能力的交付尺寸是**目标网格**（不跟随输入）：矩阵里如实显示可选目标，
              // 否则会被渲染成「跟随输入」——那正好是它与超分的区别所在。
              regenerateTargets: man?.regenerate ? Object.keys(man.regenerate.targets || {}) : null,
              estSeconds: pick && Number.isFinite(pick.estSeconds) ? Math.round(pick.estSeconds) : null,
              missing: [...new Set(list.filter((w) => w.available === false).flatMap((w) => w.missingNodes || []))],
              // 契约 v3：下游 skill 产出前必须知道时序网格与提示词结构（此前只有实现自己知道，
              // skill 只能实测反推再硬编码，于是随实现漂移）
              timing: man ? timingFromManifest(man) : null,
              promptContract: man ? resolvePromptContract({ capability: cap, manifest: man }).id : null,
            }
          }),
        }
      })
      // 诊断段：实现 id / 家族 / 策略 / 未分级清单——排障与配置用，技能与流程不必引用
      const diagLines = []
      for (const c of capabilities) {
        if (!c.tiered) {
          diagLines.push(`${c.capability}（未分档）: ` + ((c.workflows || []).filter((w) => !w.internal).map((w) => w.id).join(', ') || '(无)'))
          continue
        }
        diagLines.push(`${c.capability}`)
        for (const g of c.groups || []) {
          for (const [tier, list] of Object.entries(g.tiers || {})) {
            for (const w of list) {
              const av = w.available === true ? '✓' : w.available === false ? `✗缺${(w.missingNodes || []).join(',')}` : '?未知'
              diagLines.push(`  [${tier}] 家族=${w.group || g.id} 实现=${w.id}${w.accel ? ` 加速=${w.accel}` : ''} ${av}`)
            }
          }
        }
        for (const s of c.strategies || []) {
          diagLines.push(`  策略「${s.label}」${s.builtin ? '(内置默认)' : '(用户自建)'} = ` +
            Object.entries(s.tiers || {}).map(([t, id]) => `${t}→${id}`).join(' ') + (s.available === false ? '  ✗ 所选实现缺节点' : ''))
        }
        if ((c.unclassified || []).length) diagLines.push(`  未分级清单（不参与档位解析）: ` + c.unclassified.map((w) => w.id).join(', '))
      }
      return { capabilities, diagnostics: diagLines.join('\n') }
    },
  }

  const assetListTool = {
    name: 'asset_list',
    description:
      '列出跨会话资产库中的素材（角色卡/场景卡/风格锚点/视频片段/文本/声线）。返回稳定资产 id（新入库形如 character:<16 位 hex>；老资产可能是 character:luna、clip:shot01、text:shotlist），图片类可用 ref_nodes 直接引用；音频类（voice:，声线样本）可作 audio_ref_nodes（视频/文本不可作参考图）。触发词：资产库/已有角色/已有场景/复用。',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ASSET_TYPES, description: '按类型过滤（character/scene/style/clip/text/voice）。' },
        query: { type: 'string', description: '按 name/state/tags 模糊匹配（可选）。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: [],
    },
    output: {
      schema: { type: 'object', properties: { assets: { type: 'array', items: { type: 'object' } } } },
      render: (_args, value) => text((Array.isArray(value.assets) ? value.assets : []).map((a) =>
        `${a.id}\t${assetKind(a)}\t${a.displayState || a.state}\t${a.displayName || a.name}${a.tags && a.tags.length ? '\t[' + a.tags.join(',') + ']' : ''}`
      ).join('\n') || '(资产库为空)'),
    },
    async execute(args, exec) {
      const sid = args.sessionId || exec?.agent?.id
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const lib = loadLibrary(root)
      let list = Object.values(lib.assets).map((a) => ({
        ...a, displayName: assetDisplayName(a), displayState: assetDisplayState(a),
      }))
      if (args.type) list = list.filter((a) => a.type === args.type)
      if (args.query) {
        const q = String(args.query).toLowerCase()
        list = list.filter((a) =>
          (a.displayName && String(a.displayName).toLowerCase().includes(q)) ||
          (a.displayState && String(a.displayState).toLowerCase().includes(q)) ||
          (a.id && String(a.id).toLowerCase().includes(q)) ||
          (Array.isArray(a.tags) && a.tags.some((t) => String(t).toLowerCase().includes(q))))
      }
      return { assets: list }
    },
  }

  const assetToCanvasTool = {
    name: 'asset_to_canvas',
    description:
      '把资产库中的素材物化为当前会话画布节点（复用资产时，卡片仍要出现在画布）。图片/视频/音频资产拷贝库文件并建同 kind 的媒体节点；文本资产直接建 text/table 节点。返回节点 id；图片类节点的 id 或资产 id 可再传给 ref_nodes，音频类（voice:）可传给 audio_ref_nodes。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '资产 id（如 character:luna）。' },
        title: { type: 'string', description: '画布节点标题（缺省用资产显示名）。' },
        group: { type: 'string', description: '画布分组（自由字符串，由流程 skill 定义；缺省 ungrouped）。' },
        nodeId: { type: 'string', description: '复用节点 id。' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['id'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' }, media: { type: 'string' }, error: { type: 'string' } } },
      render: (_args, value) => text(value.ok ? '已物化画布节点 ' + value.nodeId : '物化失败: ' + value.error),
    },
    async execute(args, exec) {
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const node = await copyAssetToCanvas(root, sid, args.id, { title: args.title, group: args.group, nodeId: args.nodeId })
        return { ok: true, nodeId: node.id, media: node.media, error: '' }
      } catch (error) {
        return { ok: false, nodeId: '', media: '', error: error?.message || String(error) }
      }
    },
  }

  const assetIngestTool = {
    name: 'asset_ingest',
    description:
      '系列模式下，把用户已批准的画布节点/文件登记进跨会话资产库（人工批准清单后由 AI 执行）。必须传 approvalNodeId（画布文本节点，正文含 asset-ingest-approved 与本次每个 nodeId/srcPath/name）。默认不覆盖同名资产；allowOverwrite=true 才覆盖并 version+1。返回稳定 assetId；单项目/未批准场景不要调用。',
    parameters: {
      type: 'object',
      properties: {
        approvalNodeId: { type: 'string', description: '用户批准清单的画布文本节点 id（正文必须含 asset-ingest-approved 与本次条目）。' },
        allowOverwrite: { type: 'boolean', description: '允许覆盖同名资产（version+1）。默认 false。' },
        items: {
          type: 'array',
          description: '要入库的条目。每项给 nodeId（画布节点）或 srcPath（文件），二选一。',
          items: {
            type: 'object',
            properties: {
              nodeId: { type: 'string', description: '画布节点 id（与 srcPath 二选一）。' },
              srcPath: { type: 'string', description: '工作区内文件路径（与 nodeId 二选一；限 canvas/ 或 .dsh-assets/）。' },
              type: { type: 'string', enum: ASSET_TYPES, description: '资产类型。' },
              name: { type: 'string', description: '资产显示名（建议「角色-状态-版本」）。' },
              state: { type: 'string', description: '状态（可选）。' },
              character: { type: 'string', description: '角色名（角色卡必填，用于 ref_variant 配对）。' },
              cardVariant: { type: 'string', enum: ['single', 'three'], description: '角色卡版本（角色卡必填）。' },
              source: { type: 'string', enum: ['audition', 'existing', 'text-only'], description: '声线来源（voice 可选）。' },
              tags: { type: 'array', items: { type: 'string' }, description: '标签（可选）。' },
            },
            required: ['type', 'name'],
          },
        },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['approvalNodeId', 'items'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, items: { type: 'array', items: { type: 'object' } }, errors: { type: 'array', items: { type: 'object' } } } },
      render: (_args, value) => {
        // 注意：不要写成 `text(...) || '未入库任何条目'`——text() 永远返回真值数组，
        // 那个兜底永远不生效；而且 || 的右侧是字符串，一旦生效就会把裸字符串交给宿主。
        const items = Array.isArray(value.items) ? value.items : []
        const errors = Array.isArray(value.errors) ? value.errors : []
        const lines = items.map((x) => `${x.created ? '新增' : '更新'} ${x.assetId}\t${x.name}\tv${x.version}`)
        if (errors.length) lines.push(`失败 ${errors.length}: ` + errors.map((e) => `${e.name}: ${e.error}`).join('; '))
        return text(lines.join('\n') || '未入库任何条目')
      },
    },
    async execute(args, exec) {
      const sid = args.sessionId || exec?.agent?.id
      const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
      const project = await loadProject(root, sid)
      const approval = project.nodes.find((n) => n.id === args.approvalNodeId)
      const approvalText = approval && (approval.kind === 'text' || approval.kind === 'table') ? String(approval.content || '') : ''
      if (!approvalText.includes('asset-ingest-approved')) {
        return { ok: false, items: [], errors: [{ name: '(approval)', error: '缺少有效的用户批准节点（正文需含 asset-ingest-approved）' }] }
      }
      const lib = loadLibrary(root)
      const done = []
      const errors = []
      const kindExt = {
        image: ['.png', '.jpg', '.jpeg', '.webp'],
        video: ['.mp4', '.webm', '.mov'],
        audio: ['.wav', '.mp3', '.m4a', '.flac', '.ogg'],
      }
      const expectedKind = (type) => TYPE_KINDS[type]
      for (const item of args.items || []) {
        try {
          const type = String(item.type || '')
          const kind = expectedKind(type)
          if (!kind) throw new Error(`资产类型非法: ${type}`)
          const name = normalizeDisplayName(item.name)
          if (!name) throw new Error('name 不能为空')
          const token = item.nodeId || item.srcPath || name
          if (!approvalText.includes(String(token)) || !approvalText.includes(name)) {
            throw new Error('批准节点未包含该条目的 nodeId/srcPath 与 name')
          }
          let srcAbs = ''
          let node = null
          let textContent
          if (item.nodeId) {
            node = project.nodes.find((n) => n.id === item.nodeId)
            if (!node) throw new Error('画布节点不存在: ' + item.nodeId)
            if (node.status && node.status !== 'ready') throw new Error('节点未 ready: ' + node.status)
            const nodeKind = node.kind === 'table' ? 'text' : node.kind
            if (nodeKind !== kind) throw new Error(`节点载体 ${nodeKind} 与资产类型 ${type}(${kind}) 不匹配`)
            if (kind === 'text') textContent = String(node.content || '')
            else {
              if (!node.media) throw new Error('节点没有 media 文件')
              srcAbs = join(root, ...String(node.media).split('/'))
              if (!existsSync(srcAbs)) throw new Error('节点 media 文件不存在: ' + node.media)
            }
          } else if (item.srcPath) {
            const rel = String(item.srcPath)
            if (isAbsolute(rel)) throw new Error('srcPath 必须是工作区相对路径')
            const abs = resolve(root, rel)
            const relToRoot = relative(root, abs)
            if (!relToRoot || relToRoot.startsWith('..') || isAbsolute(relToRoot)) throw new Error('srcPath 越出工作区')
            if (!/^(canvas|\.dsh-assets)[\/\\]/.test(relToRoot)) throw new Error('srcPath 仅允许 canvas/ 或 .dsh-assets/')
            if (!existsSync(abs)) throw new Error('srcPath 文件不存在')
            const ext = extname(abs).toLowerCase()
            if (kind !== 'text' && !(kindExt[kind] || []).includes(ext)) throw new Error(`文件扩展名 ${ext} 与 ${kind} 不匹配`)
            if (kind === 'text') throw new Error('text 资产请用 nodeId')
            srcAbs = abs
          } else {
            throw new Error('缺少 nodeId 或 srcPath')
          }
          const existingId = findAssetByLabel(lib, type, name)
          if (existingId && !args.allowOverwrite) throw new Error('同名资产已存在；需覆盖请传 allowOverwrite=true')
          const prev = existingId ? lib.assets[existingId] : null
          const id = existingId || newAssetId(lib, type)
          const version = prev ? (Number(prev.version) || 1) + 1 : 1
          const meta = {
            sourceSession: sid,
            sourceNode: node ? node.id : '',
            ingestedBy: 'agent',
            approvedAt: Date.now(),
            approvalNodeId: args.approvalNodeId,
            version,
            ...(node?.params?.prompt ? { prompt: node.params.prompt } : {}),
            ...(node?.params?.seed !== undefined ? { seed: node.params.seed } : {}),
            ...(item.character || node?.params?.character ? { character: String(item.character || node.params.character) } : {}),
            ...((item.cardVariant === 'single' || item.cardVariant === 'three') || node?.params?.cardVariant === 'single' || node?.params?.cardVariant === 'three' ? { cardVariant: item.cardVariant || node.params.cardVariant } : {}),
            ...(item.source ? { source: item.source } : {}),
            ...(Array.isArray(item.tags) ? { tags: item.tags } : {}),
          }
          const rec = registerAsset(root, lib, {
            id, type, name, state: item.state, srcAbsPath: srcAbs,
            text: textContent, title: node?.title || name, nodeKind: node?.kind, meta,
          })
          done.push({ name, assetId: rec.id, created: !prev, version })
        } catch (e) {
          errors.push({ name: item?.name || '(unknown)', error: e?.message || String(e) })
        }
      }
      return { ok: errors.length === 0, items: done, errors }
    },
  }

  // check_shot_plan：纯函数预检，不渲染、不花钱。
  // 让 skill 不必把「帧数网格 / 单段上限 / 提示词分段」背进正文——跑一下就知道错在哪。
  // canvas_apply：声明式写入 —— 一次调用提交一批节点。
  //
  // 为什么需要它（见 docs/canvas-as-substrate.md）：
  //   画布此前只能命令式写（一个节点一次调用），于是「产物落画布」成了昂贵约定：
  //   本插件自带的 story skill 愿意付这个成本（170 次工具提及里 canvas 占 82），
  //   任何别的 skill 都会选择写本地文件——画布就空了。
  //   这不是「外部 skill 不合规」：契约里本来就没有外部/内部分类。
  //   把它变成契约，前提是让遵守的成本降到一次调用。
  //
  // 语义：
  //   - **幂等**：默认按 title(+group) upsert，重跑同一份产物不产生重复节点
  //   - **复用**：text/table 写 content、媒体直接给 path（落地走 stageMedia），
  //     批准失效、配置卡保护、路径越界校验全部沿用同一套实现，不另开分支
  //   - **部分成功如实报告**：不做假原子性，逐项给 created/updated/failed



  const canvasGraphTool = {
    name: 'canvas_graph',
    description:
      '查画布节点的依赖图与失效状态（**只读，不改画布、不重渲**）。'
      + '回答两个问题：① 这个节点依赖哪些上游、被哪些下游依赖；② 哪些节点已失效（上游改过 / 配置变过）需要重出。'
      + '**失效只标记不删除**：媒体、参数、批准记录都还在；重渲该节点后状态自动回到 ready，不需要手动"取消失效"。'
      + '状态三态：ready=可用 / stale=自己该重出 / blocked=只因上游失效（上游好了自然就好）。'
      + '失效片段不能被 canvas_approve(clips) 批准、也不能进 video_concat（除非显式 allowStale=true）。'
      + '触发词：依赖图/哪些要重出/失效/过期/受影响。',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: '只看某个节点的上游/下游与失效原因（可选；缺省返回全图汇总）' },
        onlyStale: { type: 'boolean', description: '只列失效的节点（缺省 false）' },
        limit: { type: 'integer', description: '最多列多少个节点（缺省 50）' },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          counts: { type: 'object' },
          edges: { type: 'number' },
          nodes: { type: 'array' },
          // 宿主只支持单一 type 字符串（type 数组会抛 JsonSchemaError，导致整个插件注册失败）。
          // 全图查询时没有单节点——这时**返回空对象**而不是 null，schema 里不要写可空。
          node: { type: 'object' },
          truncated: { type: 'number' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (!value.ok) return text(`查依赖图失败: ${value.error || '未知错误'}`)
        const c = value.counts || {}
        const head = `依赖图：${value.edges} 条边 · ready ${c.ready || 0} / stale ${c.stale || 0} / blocked ${c.blocked || 0}`
        if (value.node && value.node.id) {
          const n = value.node
          const lines = [`${head}`, '', `# ${n.title}（${n.kind}）→ ${n.status}`]
          // 深读未声明字段时必须先确认是数组：宿主契约测试会用深 Proxy 调 render，
          // `reasons?.length` 对 Proxy 恒真、`.map` 却会抛（render 抛错会丢掉整个结果）。
          if (Array.isArray(n.reasons) && n.reasons.length) lines.push('', '失效原因：', ...n.reasons.map((r) => `  · ${r.code}：${r.detail}`))
          if (Array.isArray(n.upstream) && n.upstream.length) lines.push('', '上游：', ...n.upstream.map((u) => `  ← ${u.title || u.from}（${u.kind}）`))
          if (Array.isArray(n.downstream) && n.downstream.length) lines.push('', '下游：', ...n.downstream.map((d) => `  → ${d.title || d.to}（${d.kind}）`))
          if (n.promptReview === true && Array.isArray(n.reviews) && n.reviews.length) {
            lines.push('', `提示词参考已变：${n.reviews.map((r) => r.role || r.ref).join('、')}（不阻塞生成，建议按新上游重写）`)
          }
          return text(lines.join('\n'))
        }
        // n.status 可能缺失（失败路径 / 老数据）——不能直接 padEnd，否则 render 抛错、宿主丢掉整个结果
        const rows = (Array.isArray(value.nodes) ? value.nodes : []).map((n) => {
          const st = String(n.status || 'ready')
          return `  ${st === 'ready' ? '✓' : st === 'stale' ? '✗' : '·'} ${st.padEnd(7)} ${String(n.title || n.id || '').slice(0, 30)}${n.reason ? `  ← ${n.reason}` : ''}`
        })
        return text([head, '', ...rows].join('\n') + (value.truncated ? `\n… 还有 ${value.truncated} 个未列出（加大 limit）` : ''))
      },
    },
    async execute(args, exec) {
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        const graph = analyzeProject(project, { shaOf: (ref) => inputSha(ref, { project, root }), strictBuild: project.settings?.features?.canvasV2 === true })
        const limit = Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 50
        const titleOf = (id) => (project.nodes || []).find((n) => n.id === id)?.title || id

        if (args.nodeId) {
          const info = graph.nodes.get(String(args.nodeId))
          if (!info) return { ok: false, counts: graph.counts, edges: graph.edges.length, nodes: [], node: {}, truncated: 0, error: `画布无此节点：${args.nodeId}` }
          const edgesIn = graph.edges.filter((e) => e.to === info.id).map((e) => ({ from: e.from, title: titleOf(e.from), kind: e.kind }))
          const edgesOut = graph.edges.filter((e) => e.from === info.id).map((e) => ({ to: e.to, title: titleOf(e.to), kind: e.kind }))
          return {
            ok: true, counts: graph.counts, edges: graph.edges.length, nodes: [],
            node: { ...info, upstream: edgesIn, downstream: edgesOut },
            truncated: 0,
            error: '',
          }
        }

        let list = [...graph.nodes.values()]
        if (args.onlyStale === true) list = list.filter((n) => n.status !== 'ready')
        // 失效的排前面，便于"哪些要重出"一眼看到
        list.sort((a, b) => (a.status === 'ready') - (b.status === 'ready'))
        const truncated = Math.max(0, list.length - limit)
        const rows = list.slice(0, limit).map((n) => ({
          id: n.id, kind: n.kind, title: n.title, status: n.status,
          reason: n.reasons?.[0]?.detail || '',
        }))
        return { ok: true, counts: graph.counts, edges: graph.edges.length, nodes: rows, truncated, node: {}, error: '' }
      } catch (error) {
        return { ok: false, counts: {}, edges: 0, nodes: [], node: {}, truncated: 0, error: error?.message || String(error) }
      }
    },
  }



  const checkShotPlanTool = {
    name: 'check_shot_plan',
    description:
      '预检一份镜头计划能不能喂给**当前项目视频档位**跑起来（**纯计算，不渲染、不花钱**）。'
      + '检查三项：① 每段时长是否落在帧网格上（不在网格上会被渲染器吸附，导致切点时刻全部错位）；'
      + '② 是否超过单段帧数上限；③ 提示词是否满足当前生效的提示词契约的必需段。'
      + '用途：批量出片前先跑一次，避免「渲到第 3 段才被门拒」。'
      + '约束来自 comfy_list_workflows 的 timing / promptContract，不写死在本工具里。'
      + '触发词：预检/检查镜头计划/能不能跑/帧数对不对。',
    parameters: {
      type: 'object',
      properties: {
        shots: {
          type: 'array',
          description: '待检查的段。每项 { id?, durationSec 或 seconds, prompt?, length? }。'
            + '给定 length（帧数）时优先用它，否则用秒数 × fps 折算。',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '段编号（任意字符串，本工具不校验命名规则）。' },
              durationSec: { type: 'number', description: '段时长（秒）。' },
              seconds: { type: 'number', description: 'durationSec 的别名。' },
              length: { type: 'integer', description: '段帧数（优先于秒数）。' },
              prompt: { type: 'string', description: '该段的视频提示词。' },
            },
          },
        },
        capability: {
          type: 'string',
          enum: ['video.reference2video', 'video.image2video'],
          description: '目标能力（决定取哪套默认约束）。缺省 video.reference2video。',
        },
        promptContract: {
          description: '覆盖提示词契约（字符串 id 或 { requiredSections }）。缺省用项目设置 → 形状兜底。',
        },
        sessionId: { type: 'string', description: '会话 id（缺省取当前 agent 会话）。' },
        workspaceId: { type: 'string', description: '工作区 id（缺省自动解析）。' },
      },
      required: ['shots'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          valid: { type: 'boolean' },
          stats: { type: 'object' },
          timing: { type: 'object' },
          promptContract: { type: 'string' },
          issues: { type: 'array' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (!value.ok && value.error) return text(`预检失败: ${value.error}`)
        const st = value.stats || {}
        const head = `预检 ${value.capability} / ${value.tier}：段 ${st.shots} · 帧网格对齐 ${st.onGrid}/${st.shots} · `
          + `错误 ${st.errors} · 警告 ${st.warnings}`
        const tm = value.timing
          ? `\n帧数 = ${value.timing.minFrames} + ${value.timing.frameStep}k`
            + (value.timing.maxFrames ? ` ≤ ${value.timing.maxFrames}（${(value.timing.maxFrames / value.timing.fps).toFixed(2)} 秒）` : '')
            + `\n提示词契约 ${value.promptContract}`
          : ''
        if (value.valid) return text(`${head}${tm}\n✓ 计划合格`)
        const body = (value.issues || []).map((i) => `  [${i.severity}] ${i.shotId} · ${i.code}\n      ${i.message}`
          + (i.hint ? `\n      → ${i.hint}` : '')).join('\n')
        return text(`${head}${tm}\n\n${body}`)
      },
    },
    async execute(args, exec) {
      try {
        const shots = Array.isArray(args.shots) ? args.shots : []
        if (!shots.length) return { ok: false, stats: {}, timing: null, promptContract: '', issues: [], error: 'shots 为空' }
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        const settings = project?.settings || null
        const capability = args.capability || 'video.reference2video'
        // v1.23：档位取项目配置（入参 tier 已从工具面删除；脚本仍传则忽略并说明）
        const tier = generationProfileOf(project).video.tier
        // 取该能力该档位的一个代表实现来读约束（与注册表同一套解析）
        const cands = tierImplementations(capability, tier, getRegistry())
        const man = cands[0] || null
        const timing = man ? timingFromManifest(man) : null
        const contract = resolvePromptContract({
          capability,
          manifest: man,
          settings,
          override: args.promptContract,
        })
        if (contract.unknown) {
          return {
            ok: false, stats: {}, timing, promptContract: contract.id, issues: [],
            error: `未知的提示词契约 id「${contract.id}」。可用：${Object.keys(BUILTIN_PROMPT_CONTRACTS).join(' / ')}，或传 { requiredSections: [...] }`,
          }
        }
        if (!timing) {
          return {
            ok: false, stats: {}, timing: null, promptContract: contract.id, issues: [],
            error: `能力 ${capability} 的 ${tier} 档没有声明 lengthGrid 的清单，无法校验时长`,
          }
        }
        // 统一输入：length 优先，否则秒数按 fps 折算
        const normalized = shots.map((s, i) => {
          const id = String(s.id ?? `#${i + 1}`)
          let durationSec = s.durationSec ?? s.seconds ?? null
          if (s.length != null) durationSec = Number(s.length) / timing.fps
          return { id, durationSec, prompt: s.prompt ?? '' }
        })
        const result = checkPlan({ shots: normalized }, { capability, tier, timing, promptContract: contract })
        // 关键语义：ok = **这次预检跑成功了**；valid = **计划本身合格**。
        // 预检发现问题是正常工作，不是工具失败——否则调用方无法区分
        // 「计划有错」和「工具坏了」，也会被逐镜自检门误判成执行失败。
        return {
          ok: true,
          valid: result.ok,
          capability, tier,
          stats: result.stats,
          timing,
          promptContract: contract.id,
          contractSource: contract.source,
          issues: result.issues,
          error: '',
        }
      } catch (error) {
        return { ok: false, stats: {}, timing: null, promptContract: '', issues: [], error: error?.message || String(error) }
      }
    },
  }

  const canvasExportReportTool = {
    name: 'canvas_export_report',
    description: '把 page 节点的 report 数据渲染成自包含 HTML，写入 page.file（导出物）并落盘。数据仍是真相源，HTML 只是导出。',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: '带 report 数据的画布节点 id（page 节点）' },
        subtitle: { type: 'string', description: '导出 HTML 的副标题（可选）' },
        sessionId: { type: 'string' },
        workspaceId: { type: 'string' },
      },
      required: ['nodeId'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' }, file: { type: 'string' }, absPath: { type: 'string' }, bytes: { type: 'number' }, error: { type: 'string' } } },
      render: (_a, v) => text(v?.ok ? `已导出报告 HTML：${v.file}（${v.bytes} 字节）` : `导出失败：${v?.error || ''}`),
    },
    async execute(args, exec) {
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        const nodeId = String(args.nodeId || '')
        const relFile = `canvas/${sid}/${nodeId}-report.html`
        const r = await exportReportFile({ dir: projectDir(root, sid), relFile, project, nodeId, subtitle: args.subtitle })
        if (!r.ok) return { ok: false, nodeId: '', file: '', absPath: '', bytes: 0, error: r.error }
        await saveProject(root, sid, project)
        return { ok: true, nodeId: r.node.id, file: r.file, absPath: r.abs, bytes: r.bytes, error: '' }
      } catch (e) {
        return { ok: false, nodeId: '', file: '', absPath: '', bytes: 0, error: e?.message || String(e) }
      }
    },
  }

  const canvasContextTool = {
    name: 'canvas_context',
    description: '取下游生成需要的上游上下文包（P2.5）：按节点的 needs 解析文本槽、裁剪预算、去重、带来源标记；返回 ctxId，写字段时带上它可记账 authoredWith。',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: '节点 id（用它的 params.needs）' },
        needs: { type: 'object', description: '内联 needs（与 nodeId 二选一）' },
        purpose: { type: 'string', description: 'author（作者路径，默认）/ generate' },
        budget: { type: 'number', description: '总字符预算（默认 4000）' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' }, ctxId: { type: 'string' }, at: { type: 'string' },
          packet: { type: 'object' }, attach: { type: 'array' }, missing: { type: 'array' },
          dropped: { type: 'array' }, render: { type: 'string' }, renderNegative: { type: 'string' },
          inputs: { type: 'array' }, chars: { type: 'number' }, budget: { type: 'number' }, error: { type: 'string' },
        },
      },
      render: (_a, v) => text(v?.ok
        ? `上下文包 ${v.ctxId}：${describePacket(v)}${v.render ? `\n\n${String(v.render).slice(0, 600)}` : ''}`
        : `取上下文失败：${v?.error || ''}`),
    },
    async execute(args, exec) {
      const empty = { ok: false, ctxId: '', packet: {}, attach: [], missing: [], dropped: [], render: '', renderNegative: '', inputs: [], chars: 0, budget: 0 }
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        const node = args.nodeId ? (project.nodes || []).find((n) => n.id === String(args.nodeId)) : null
        if (args.nodeId && !node) return { ...empty, error: `画布无此节点：${args.nodeId}` }
        const needs = args.needs || node?.params?.needs
        if (!needs) return { ...empty, error: '该节点没有 needs（先写 params.needs 或传 needs）' }
        const res = resolveNeeds(needs, { project, root, purpose: args.purpose, budget: args.budget })
        // ctxId 记账：短期保留最近 20 条，写字段时据此盖 authoredWith。
        if (!project.ctxLedger || typeof project.ctxLedger !== 'object') project.ctxLedger = {}
        project.ctxLedger[res.ctxId] = { at: Date.now(), nodeId: node?.id || '', inputs: res.inputs }
        const keys = Object.keys(project.ctxLedger)
        if (keys.length > 20) for (const k of keys.slice(0, keys.length - 20)) delete project.ctxLedger[k]
        await saveProject(root, sid, project)
        return {
          ok: true, ctxId: res.ctxId, at: new Date().toISOString(),
          packet: res.packet, attach: res.attach, missing: res.missing, dropped: res.dropped,
          render: res.render, renderNegative: res.renderNegative, inputs: res.inputs, chars: res.chars, budget: res.budget,
        }
      } catch (e) {
        return { ...empty, error: e?.message || String(e) }
      }
    },
  }

  const generateKeyframeTool = {
    name: 'canvas_generate_keyframe',
    description:
      '按分镜段（storyboard 段卡）的某一切生成或重抽关键帧：用 cut 的 frame 提示词 + 语义参考（角色参考图集视图 / 场景图 / 道具图）出图，写到 canonical `kf-<段号>-<切序>` 节点，并回写段卡 `cuts[i].picture`。'
      + '与画布详情页「生成/重抽关键帧」按钮**同一实现**；TUI/飞书没有按钮时用它出帧。找不到角色图集会 warning 并退到场景参考（身份不保证）。'
      + '**出段卡的关键帧只用本工具，不要用 comfy_generate_image 手工建图**——手工图是独立 image 节点，不会回写段卡指针。'
      + '参数：segment_node_id（段卡节点 id）或 segment_id（段号如 E01-01）二选一、cut_index（第几切，0 起）。',
    parameters: {
      type: 'object',
      properties: {
        segment_node_id: { type: 'string', description: '分镜段节点 id（⑥ 分镜 组里的 entity 卡）；与 segment_id 二选一' },
        segment_id: { type: 'string', description: '段号（如 E01-01）：按段卡 data.id / entityId / key 反查；与 segment_node_id 二选一' },
        cut_index: { type: 'integer', description: '第几切（0 起）' },
        prompt: { type: 'string', description: '覆盖提示词（缺省用 cut.frame）' },
        refs: { type: 'array', items: { type: 'string' }, description: '显式参考图（缺省按 cut 的角色/场景/道具语义解析）' },
        sessionId: { type: 'string' },
        workspaceId: { type: 'string' },
      },
      required: ['cut_index'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' }, media: { type: 'string' }, keyframeId: { type: 'string' }, keyframeNodeId: { type: 'string' },
          capability: { type: 'string' }, refs: { type: 'array', items: { type: 'string' } },
          // 这四个允许 null：失败分支 / 调用方显式传 refs 时没有语义解析结果，
          // 硬写 object 会让宿主判「not an object」（历史事故：返回 undefined/null 被整次判错）。
          references: { oneOf: [{ type: 'object' }, { type: 'null' }] },
          refSpec: { oneOf: [{ type: 'object' }, { type: 'null' }] },
          synced: { oneOf: [{ type: 'object' }, { type: 'null' }] },
          warnings: { type: 'array', items: { type: 'string' } },
          node: { oneOf: [{ type: 'object' }, { type: 'null' }] },
          error: { type: 'string' },
        },
      },
      render: (_a, v) => text(v.ok
        ? `已生成关键帧 ${v.keyframeNodeId}（${v.capability}）\n${v.media}\n参考：${(v.refs || []).length} 张${(v.warnings || []).length ? `\n${v.warnings.join('\n')}` : ''}`
        : `生成关键帧失败: ${v.error}`),
    },
    async execute(args, exec) {
      try {
        return await runKeyframeGenerate(ctx, args, exec)
      } catch (e) {
        return { ok: false, media: '', keyframeId: '', keyframeNodeId: '', capability: '', refs: [], references: null, refSpec: null, synced: null, warnings: [], node: null, error: e?.message || String(e) }
      }
    },
  }

  // -------------------------------------------------------------------------
  // 1.x 兼容别名（2.0 起画布写入收敛到 canvas_put / canvas_set_state）
  //
  // 为什么要留：**外部 skill 不在本包里**，它们是按 1.x 的工具名写的。直接删掉会
  // 把这些 skill 从「能跑」变成「调用一个不存在的工具」，而且失败点出现在流程中段。
  // 仓库对 `video_upscale` / `video_regenerate` 已经做过同样的承诺（保留一个 minor
  // 版本），这里沿用同一条兼容口径：别名只做参数映射 + 一次 warning，行为等同新
  // 入口，不做静默降级，也不假装支持已经反转的语义（那条走定向报错）。
  // -------------------------------------------------------------------------
  const legacyAliasNote = (oldName, newName) =>
    `${oldName} 是 1.x 工具名，2.0 起已收敛到 ${newName}；本次照常执行，请把 skill 里的名字改掉（别名只保留一个 minor 版本）`

  const legacyWriteNodeTool = {
    name: 'canvas_write_node',
    description: '**（1.x 别名，2.0 起请用 canvas_put）** 在会话画布写入/更新文本或表格节点。转发到 canvas_put，行为一致（含文本节点 .html 导出、镜头表/分镜批准失效判断）。',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: '节点类型：text / table。' },
        title: { type: 'string', description: '节点标题。' },
        content: { type: 'string', description: '文本/markdown 内容。' },
        group: { type: 'string', description: '分组。' },
        nodeId: { type: 'string', description: '复用节点 id（更新而非新增）。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: ['kind', 'title', 'content'],
    },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' }, error: { type: 'string' }, warning: { type: 'string' } },
      },
      render: (_args, v) => text(v.ok ? `已写入画布节点 ${v.nodeId}\n⚠ ${v.warning}` : `写入失败: ${v.error}`),
    },
    async execute(args, exec) {
      const res = await canvasPutTool.execute({
        nodes: [{
          kind: args.kind === 'table' ? 'table' : 'text',
          title: args.title,
          content: args.content,
          group: args.group,
          nodeId: args.nodeId,
        }],
        sessionId: args.sessionId,
        workspaceId: args.workspaceId,
      }, exec)
      const first = res?.nodes?.[0] || {}
      const error = res?.error || first.error || ''
      return { ok: !error, nodeId: first.nodeId || '', error, warning: legacyAliasNote('canvas_write_node', 'canvas_put') }
    },
  }

  const legacyGroupTool = {
    name: 'canvas_group_nodes',
    description: '**（1.x 别名，2.0 起请用 canvas_put 的 group，或 canvas_set_state(groupOrder) 声明分组顺序）** 把画布多个节点归到同一分组。',
    parameters: {
      type: 'object',
      properties: {
        nodeIds: { type: 'array', items: { type: 'string' }, description: '节点 id 列表。' },
        group: { type: 'string', description: '目标分组。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: ['nodeIds', 'group'],
    },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, moved: { type: 'integer' }, error: { type: 'string' }, warning: { type: 'string' } },
      },
      render: (_args, v) => text(v.ok ? `已分组 ${v.moved} 个节点\n⚠ ${v.warning}` : `分组失败: ${v.error}`),
    },
    async execute(args, exec) {
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        const ids = new Set((args.nodeIds || []).map(String))
        let moved = 0
        for (const node of project.nodes) {
          if (!ids.has(node.id)) continue
          if (node.params?.configCard) continue // 配置卡的分组由系统维护
          node.group = String(args.group)
          moved += 1
        }
        await saveProject(root, sid, project)
        return { ok: true, moved, error: '', warning: legacyAliasNote('canvas_group_nodes', 'canvas_put / canvas_set_state(groupOrder)') }
      } catch (error) {
        return { ok: false, moved: 0, error: error?.message || String(error), warning: '' }
      }
    },
  }

  const legacyReorderTool = {
    name: 'canvas_reorder',
    description: '**（1.x 别名，2.0 起请用 canvas_put 的 order 参数声明分组展示顺序）** 按给定节点 id 顺序重排画布（未列出的节点按原顺序排到末尾）。',
    parameters: {
      type: 'object',
      properties: {
        nodeIds: { type: 'array', items: { type: 'string' }, description: '新顺序节点 id 列表。' },
        sessionId: { type: 'string', description: '会话 id。' },
        workspaceId: { type: 'string', description: '工作区 id。' },
      },
      required: ['nodeIds'],
    },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, error: { type: 'string' }, warning: { type: 'string' } },
      },
      render: (_args, v) => text(v.ok ? `已重排\n⚠ ${v.warning}` : `重排失败: ${v.error}`),
    },
    async execute(args, exec) {
      try {
        const sid = args.sessionId || exec?.agent?.id
        const { root } = resolveSessionRoot(ctx, sid, args.workspaceId, exec)
        const project = await loadProject(root, sid)
        const byId = new Map(project.nodes.map((n) => [n.id, n]))
        const ordered = []
        for (const id of args.nodeIds || []) {
          const node = byId.get(String(id))
          if (node) { ordered.push(node); byId.delete(String(id)) }
        }
        for (const node of project.nodes) if (byId.has(node.id)) ordered.push(node)
        ordered.forEach((node, i) => { node.order = i })
        project.nodes = ordered
        await saveProject(root, sid, project)
        return { ok: true, error: '', warning: legacyAliasNote('canvas_reorder', 'canvas_put({ order })') }
      } catch (error) {
        return { ok: false, error: error?.message || String(error), warning: '' }
      }
    },
  }

  // 这条**不做转发**：1.x 的「分档提示词库」在 2.0 里语义反转了（v1.26 起提示词属于
  // 产物节点自己的 params.prompt，不再按 tier 拆段落）。把老调用静默改成「写进产物
  // 节点」会丢掉分段，也会让调用方以为还能按档读回。只给一条能照着做的报错。
  const legacyPromptBankTool = {
    name: 'canvas_write_prompt_bank',
    description: '**（2.0 已废弃，保留同名只为给出可执行的报错）** 分档提示词库在 v1.26 起取消：提示词属于产物节点自己的 params.prompt，不再按 tier 拆段落。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' }, group: { type: 'string' }, prompts: { type: 'object' },
        sessionId: { type: 'string' }, workspaceId: { type: 'string' },
      },
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, error: { type: 'string' } } },
      render: (_args, v) => text(`写入失败: ${v.error}`),
    },
    async execute() {
      return {
        ok: false,
        error: 'canvas_write_prompt_bank 在 2.0 已废弃：提示词不再分档，它属于产物节点自己的 params.prompt。'
          + '新写提示词用 comfy_generate_video({ prompt }) 或 comfy_generate_image({ prompt })（可加 persist_prompt:true 落文本节点）；'
          + '存量项目用 node scripts/migrate-prompt-bank.mjs --workspace <root> --session <sid> --apply --backfill-recipe 把老库合并进产物节点。',
      }
    },
  }

  return [
    // 画布三件套（重构期 5：skill 主导写入）
    canvasPutTool, canvasApplyTool, canvasPullTool, canvasGetTool, canvasGraphTool, canvasContextTool, canvasExportReportTool, getNodeTool, listNodesTool, getPromptTool,
    // 1.x 兼容别名（保留一个 minor 版本；见上方注释）
    legacyWriteNodeTool, legacyGroupTool, legacyReorderTool, legacyPromptBankTool,
    // 关键帧（与画布按钮同一实现）
    generateKeyframeTool,
    // 生成
    imageTool, imageRequestTool, videoTool, musicTool, renderTool, listWorkflowsTool,
    // 生成后处理
    concatTool, extractFrameTool, cropTool, extractAudioTool, upscaleTool, regenerateTool, refineTool, interpolateTool,
    // 门与账本
    recordCheckTool, approveTool,
    // 资产库
    assetListTool, assetToCanvasTool, assetIngestTool,
    // 预检与设置
    checkShotPlanTool, stateTool, setStateTool,
  ]
}

// ---------------------------------------------------------------------------
// HTTP 路由
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 分镜帧的语义参考：角色 / 场景 / 道具
//
// 规则来自 novel-storyboard 的原始意图（SKILL.md：「分镜图提示词直呼角色名，配合设定图出图」，
// 报告里还有「场景设定图」批次单）。所以一帧的出图参考应当由 cut 的语义字段决定，
// 而不是靠人每次手挂：
//   · 角色：`cut.characters`（C01…）→ 该角色的参考图集；特写优先 face-front、其余优先
//     front-full（每人取一张锚点，避免参考过载）；
//   · 场景：`cut.sceneIndex` / 段 sceneIndex → 场景卡的 `values.image`（空景图）；
//   · 道具：`cut.props`（P01…）→ 道具卡的 `values.image`。
// 缺哪张要如实报（warnings），**不允许静默降级**——否则人会以为「这张分镜图吃过场景参考」。
// ---------------------------------------------------------------------------

/**
 * 语义规格 → 具体参考文件（按画布当前状态解析，所以「场景图后来补上了」重抽就能吃到）。
 * @returns {{ refs: string[], references: object, warnings: string[] }}
 */
/** 卡片媒体字段的取值：refMedia 存节点 id，老数据存路径 —— 两种都要能解析成文件。 */
function cardMediaFile(nodes, value) {
  const v = String(value == null ? '' : value).trim()
  if (!v) return null
  const looksPath = /[/\\]/.test(v) || /\.(png|jpe?g|webp|gif|mp4|webm|mov|m4v|mp3|wav|m4a|flac|ogg|aac)$/i.test(v)
  if (!looksPath) {
    const n = (nodes || []).find((x) => x.id === v)
    if (n) return String(n.media || '').trim() || null
  }
  return v
}

function resolveKeyframeRefs(project, root, spec = {}) {
  const refs = []
  const warnings = []
  const seen = new Set()
  const add = (file) => {
    const f = String(file || '').trim()
    if (!f || seen.has(f)) return false
    seen.add(f)
    refs.push(f)
    return true
  }
  const references = { characters: [], scene: null, props: [] }
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []

  // 角色 cid → name（outline 数据集；缺了就只认已经跳过的 cid）
  const byName = new Map()
  try {
    const ds = datasetOf(project, 'outline')
    if (ds) {
      const read = readDataset(root, ds)
      if (read.ok) for (const c of (read.json.characters || [])) byName.set(String(c.id || ''), String(c.name || ''))
    }
  } catch (e) { /* outline 不可读时按 cid 处理 */ }

  const VIEW_ORDER = spec.closeup ? ['face-front', 'front-full'] : ['front-full', 'face-front']
  for (const cid of (Array.isArray(spec.characters) ? spec.characters : [])) {
    const id = String(cid)
    const name = byName.get(id) || ''
    if (!name) {
      warnings.push(`角色 ${id} 在 outline.characters 里找不到名字，未加角色参考`)
      references.characters.push({ id, name: '', view: '', file: null })
      continue
    }
    const refNode = nodes.find((n) => n.params?.meta?.assetType === 'character-refs' && String(n.params.meta.character || '') === name)
    const views = Array.isArray(refNode?.params?.values?.views) ? refNode.params.values.views : []
    const hit = VIEW_ORDER.map((v) => views.find((x) => x.view === v && x.file)).find(Boolean) || null
    const file = hit ? String(hit.file) : null
    if (!file) warnings.push(`角色「${name}」没有可用的参考图（front-full / face-front）`)
    else add(file)
    references.characters.push({ id, name, view: hit?.view || '', file })
  }

  const sceneIndex = Number(spec.sceneIndex)
  if (Number.isFinite(sceneIndex)) {
    const sceneNode = nodes.find((n) => n.params?.meta?.assetKind === 'scene' && Number(n.params.meta.index) === sceneIndex - 1)
    const file = cardMediaFile(nodes, sceneNode?.params?.values?.image)
    const id = String(sceneNode?.params?.meta?.assetId || `S${String(sceneIndex).padStart(2, '0')}`)
    if (file) add(file)
    else warnings.push(`场景 ${id} 场景图未出，本帧没有场景参考`)
    references.scene = { index: sceneIndex, id, label: String(sceneNode?.title || ''), file }
  } else {
    warnings.push('该 cut 没有场景索引（sceneIndex），本帧没有场景参考')
  }

  for (const pid of (Array.isArray(spec.props) ? spec.props : [])) {
    const id = String(pid)
    const pNode = nodes.find((n) => n.params?.meta?.assetKind === 'prop' && String(n.params.meta.assetId || '') === id)
    const file = cardMediaFile(nodes, pNode?.params?.values?.image)
    if (file) add(file)
    else warnings.push(`道具「${id}」道具图未出，本帧没有道具参考`)
    references.props.push({ id, label: String(pNode?.title || ''), file })
  }

  const MAX_REFS = 9
  if (refs.length > MAX_REFS) {
    warnings.push(`参考图 ${refs.length} 张超过上限 ${MAX_REFS}，只取前 ${MAX_REFS} 张`)
  }
  return { refs: refs.slice(0, MAX_REFS), references, warnings }
}

/** frame 是否已经写明姿态/朝向（坐/站/侧身/背向…）。写明了就不再追加布局句。 */
function frameStatesPose(text) {
  return /(面向|正对|侧身|侧对|背向|背对|回头|坐|站|躺|靠|倚|蹲|跪|俯身|弯腰)/.test(String(text || ''))
}

/**
 * 找分镜段卡：优先节点 id（HTTP 路由与老调用都传这个），否则按段号反查
 * （`data.id` / `entityId` / `meta.segment` / plan key）。段号命中多张卡时**报错不猜**。
 */
function findSegmentNode(project, segmentNodeId, segmentRef) {
  const nodes = Array.isArray(project?.nodes) ? project.nodes : []
  const byId = segmentNodeId ? nodes.find((n) => n.id === segmentNodeId) : null
  if (byId) return byId
  const ref = String(segmentRef || '').trim()
  if (!ref) return null
  const matches = nodes.filter((n) => {
    const d = n?.params?.data && typeof n.params.data === 'object' ? n.params.data : {}
    return String(d.id || '') === ref
      || String(n?.params?.entityId || '') === ref
      || String(n?.params?.meta?.segment || '') === ref
      || String(n?.params?.key || '') === ref
  })
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) {
    throw new HttpError(400, `段号 ${ref} 匹配到多个画布节点（${matches.map((m) => m.id).join(' / ')}），请改传 segment_node_id`)
  }
  return null
}

/**
 * 关键帧生成：agent 工具与 HTTP「生成/重抽关键帧」按钮共用同一实现。
 * 职责：按 cut 的语义（角色 / 场景 / 道具）解析参考图 → canonical 帧节点 → 生成 → 回写段卡指针。
 */
async function runKeyframeGenerate(ctx, args = {}, exec = null, genTool = null) {
  const warnings = []
  const { root, sessionId, workspaceId } = resolveSessionRoot(ctx, args.sessionId, args.workspaceId, exec)
  const segmentNodeId = String(args.segment_node_id || args.segmentNodeId || '').trim()
  const segmentRef = String(args.segment_id || args.segmentId || segmentNodeId || '').trim()
  const cutIndex = Number(args.cut_index ?? args.cutIndex)
  if (!segmentRef) throw new HttpError(400, '缺 segment_node_id / segment_id（分镜段节点 id 或段号）')
  if (!Number.isInteger(cutIndex) || cutIndex < 0) throw new HttpError(400, 'cut_index 必须是非负整数')
  const project = await loadProject(root, sessionId)
  const node = findSegmentNode(project, segmentNodeId, segmentRef)
  if (!node) throw new HttpError(404, `分镜段节点不存在：${segmentNodeId || segmentRef}`)
  const data = node.params?.data && typeof node.params.data === 'object' ? node.params.data : {}
  const cuts = Array.isArray(data.cuts) ? data.cuts : []
  const cut = cuts[cutIndex] || null
  if (!cut) throw new HttpError(400, `第 ${cutIndex} 个 cut 不存在（该段共 ${cuts.length} 切）`)
  const prompt = String(args.prompt || '').trim() || String(cut?.frame || '').trim()
  if (!prompt) throw new HttpError(400, '缺 prompt（cut.frame 为空）')

  const refSpec = keyframeRefSpecOf(cut, data)
  let refs = Array.isArray(args.refs) ? args.refs.map(String).filter(Boolean) : []
  let references = null
  if (!refs.length) {
    const resolved = resolveKeyframeRefs(project, root, refSpec)
    refs = resolved.refs
    references = resolved.references
    warnings.push(...resolved.warnings)
  } else {
    warnings.push('调用方显式传了 refs：跳过语义解析（本次只用手给的参考）')
  }

  const segmentId = String(data.id || node.params?.meta?.segment || '').trim() || String(segmentNodeId)
  const segmentEntityId = String(node.params?.entityId || (data.id ? `storyboard:segment:${data.id}` : ''))
  const kfId = keyframeNodeId(segmentId, cutIndex)
  const atOfCut = () => {
    let t = 0
    for (let i = 0; i < cutIndex; i++) t += Number(cuts[i]?.seconds) || 0
    return Number(t.toFixed(3))
  }
  const kfMeta = {
    role: 'keyframe', segmentId, segmentEntityId,
    segmentKey: String(node.params?.key || ''), cutIndex, at: atOfCut(), size: String(cut?.size || ''),
    refSpec, references, promptFrame: prompt,
  }
  const kfTitle = `${segmentId} f${cutIndex}`

  // 布局句只作缺省空间信息：frame 已经写明姿态/朝向时不再追加。
  // 实测无条件追加会把「侧坐靠窗」改成「背向站立」（见本轮 e2e 实验）。
  const sceneNode = Number.isFinite(Number(refSpec?.sceneIndex))
    ? project.nodes.find((n) => n.params?.meta?.assetKind === 'scene' && Number(n.params.meta.index) === Number(refSpec.sceneIndex) - 1)
    : null
  const spaceHint = frameStatesPose(prompt) ? '' : spacePromptHint(sceneNode?.params?.values?.space)
  const genPrompt = spaceHint ? `${prompt}\n\n${spaceHint}` : prompt
  if (spaceHint) kfMeta.spaceHint = spaceHint

  ensureImageNode(project, { id: kfId, title: kfTitle, group: KEYFRAME_GROUP, meta: kfMeta, prompt: genPrompt })
  ensureGroupOrder(project, KEYFRAME_GROUP, KEYFRAME_GROUP_AFTER)
  await saveProject(root, sessionId, project)

  let result
  if (genTool && typeof genTool.execute === 'function') {
    // HTTP 路由传入 runtime.tools.comfy_generate_image：让测试/宿主可替换生成实现。
    result = await genTool.execute({
      prompt: genPrompt,
      nodeId: kfId,
      title: kfTitle,
      group: KEYFRAME_GROUP,
      ...(refs.length ? { ref_nodes: refs } : {}),
      sessionId,
      workspaceId,
    }, exec)
    if (result?.ok === false || result?.error) throw new Error(result.error || '生成失败')
  } else {
    result = await runRender(ctx, {
      capability: refs.length ? 'image.image2image' : 'image.text2image',
      prompt: genPrompt,
      nodeId: kfId,
      title: kfTitle,
      group: KEYFRAME_GROUP,
      ...(refs.length ? { ref_nodes: refs } : {}),
      sessionId,
      workspaceId,
      exec,
    })
  }
  if (result?.warnings?.length) warnings.push(...result.warnings.map(String))
  if (!refs.length) warnings.push('没有可用参考图：本次走文生图（image.text2image），构图与身份不受参考约束')
  // 实测：Qwen-Image i2i 多参考只保留第一张 / 复刻场景，角色身份会丢；多参考关键帧需要多图实现。
  if (refs.length > 1 && /^qwen-image-.*i2i/.test(String(result?.implementation || ''))) {
    warnings.push(`当前图片实现 ${result.implementation} 对多参考支持不稳（实测会丢角色）；关键帧建议把 image.tier 设为 quality（MiniMax-H3-Image i2i），或只给一张角色参考`)
  }

  const after = await loadProject(root, sessionId)
  const kf = after.nodes.find((n) => n.id === kfId)
  if (!kf) throw new Error('帧节点写入后丢失')
  kf.params = { ...(kf.params || {}) }
  kf.params.meta = { ...(kf.params.meta || {}), ...kfMeta }
  if (references) {
    kf.params.build = {
      ...(kf.params.build || { v: 1, at: Date.now() }),
      inputs: inputsFromReferences(after, root, references),
    }
  }
  const synced = syncKeyframePointer(after, root, kf)
  // 用**解析后的**段卡 id 回查：`segment_id` 路径下 segmentNodeId 是空的，
  // 按它查会得到 undefined——工具返回 undefined 会被宿主判成「不是 lossless JSON」。
  const current = after.nodes.find((n) => n.id === node.id) || null
  await saveProject(root, sessionId, after)
  return {
    ok: true,
    media: kf.media,
    keyframeId: kfId,
    keyframeNodeId: kfId,
    capability: refs.length ? 'image.image2image' : 'image.text2image',
    refs,
    references,
    refSpec,
    synced,
    warnings,
    node: current,
    error: '',
  }
}

/**
 * 把「帧节点当前媒体」同步成段卡指针（`cuts[i].picture` + `keyframeId`）。
 *
 * 帧节点是产物的真相源（版本/配方都在它身上），段卡的 `cuts[i].picture` 只是**指针**
 * （脚本 / video-plan 读它）。所以两条写路径都要回写指针：
 *   · cut-image 抽卡（首次建帧 + 每次重抽）
 *   · 帧节点自己的「抽卡」（`POST /canvas/node/<id>/generate`）——否则人换个版本，
 *     指针就悄悄指向旧图（本项目真出现过：帧节点 media=kf-…_00001_.png，指针还停在上一张）
 *
 * 只写 `cuts` 的语义字段（index/start 是前端/plan 派生的，不进作者文档）。
 * @returns {{ segmentNodeId: string, cutIndex: number, media: string }|null}
 */
function syncKeyframePointer(project, root, kfNode) {
  const meta = kfNode?.params?.meta || {}
  if (meta.role !== 'keyframe') return null
  const cutIndex = Number(meta.cutIndex)
  if (!Number.isFinite(cutIndex)) return null
  const seg = (project.nodes || []).find((n) => meta.segmentEntityId && n.params?.entityId === meta.segmentEntityId)
    || (project.nodes || []).find((n) => meta.segmentKey && n.params?.key === meta.segmentKey)
  if (!seg) return null
  const media = String(kfNode.media || '')
  if (!media) return null
  seg.params = { ...(seg.params || {}) }
  seg.params.data = { ...(seg.params.data || {}) }
  const nextCuts = (Array.isArray(seg.params.data.cuts) ? seg.params.data.cuts : []).map((c) => ({ ...c }))
  if (!nextCuts[cutIndex]) nextCuts[cutIndex] = {}
  nextCuts[cutIndex].picture = media
  nextCuts[cutIndex].keyframeId = kfNode.id
  seg.params.data.cuts = nextCuts
  if (seg.params.values && Array.isArray(seg.params.values.cuts)) {
    const vc = seg.params.values.cuts.map((c) => ({ ...c }))
    if (!vc[cutIndex]) vc[cutIndex] = {}
    vc[cutIndex].picture = media
    vc[cutIndex].keyframeId = kfNode.id
    seg.params.values = { ...seg.params.values, cuts: vc }
  }
  const src = seg.params?.source
  const wb = Array.isArray(seg.params?.view?.writeback) ? seg.params.view.writeback.map(String) : []
  if (src?.dataset && src.path && wb.length) {
    const ds = datasetOf(project, src.dataset)
    if (ds) {
      const read = readDataset(root, ds)
      if (read.ok) {
        const got = getPath(read.json, src.path)
        if (got.ok && got.value && typeof got.value === 'object') {
          for (const key of wb) {
            if (!(key in seg.params.data)) continue
            let v = seg.params.data[key]
            if (key === 'cuts' && Array.isArray(v)) {
              v = v.map((c) => { const o = { ...c }; delete o.index; delete o.start; return o })
            }
            got.value[key] = v
          }
          const w = writeDataset(root, project, src.dataset, read.json)
          if (w.ok) seg.params.source = { ...src, baseRev: w.rev }
        }
      }
    }
  }
  return { segmentNodeId: seg.id, cutIndex, media }
}

/**
 * 场景卡 `space` → 一句英文空间提示（给图像模型）。
 *
 * 依据 docs/plans/space-consistency-plan.md P2：关键帧不能只靠 `frame` 文本描述空间——
 * 把场景卡的主视角与可站物按 yaw 投影成「谁在画面哪一侧、多深」，作为提示词的最后一句。
 * 与 novel-art 的 spaceViewPhrase/spaceItemScreen 同一套规则（skill 与插件各自持有一份，
 * 因为 skill 会被单独安装，跨 skill 引用会断）。
 */
function spacePromptHint(space) {
  if (!space || typeof space !== 'object') return ''
  const YAWS = { 0: ['south end', 'north'], 90: ['west end', 'east'], 180: ['north end', 'south'], 270: ['east end', 'west'] }
  const yaw = Number(space?.camera?.yaw)
  const view = YAWS[Number.isFinite(yaw) ? yaw : 0] || YAWS[0]
  const phrase = `Seen from the ${view[0]} at eye height, looking ${view[1]}.`
  const rad = ((Number.isFinite(yaw) ? yaw : 0) * Math.PI) / 180
  const fx = Math.sin(rad); const fy = -Math.cos(rad)
  const rx = Math.cos(rad); const ry = Math.sin(rad)
  const parts = []
  for (const it of (Array.isArray(space.items) ? space.items : [])) {
    const b = Array.isArray(it?.plan) && it.plan.length === 4 ? it.plan : null
    if (!b) continue
    const dx = (b[0] + b[2]) / 2 - 0.5
    const dy = (b[1] + b[3]) / 2 - 0.95
    const forward = dx * fx + dy * fy
    const lateral = dx * rx + dy * ry
    const side = lateral > 0.12 ? 'on the right' : lateral < -0.12 ? 'on the left' : 'ahead'
    const depth = forward > 0.55 ? 'far' : forward > 0.25 ? 'mid' : 'near'
    const name = String(it?.alt || it?.name || '').trim()
    if (name) parts.push(`${name} ${side}, ${depth}`)
  }
  return [phrase, parts.length ? `Layout: ${parts.join('; ')}.` : ''].filter(Boolean).join(' ')
}

function makeRoutes(runtime) {
  const apiPrefix = ROUTE_ROOT + '/api'

  /** 从 query 解析 workspace（显式 workspaceId 优先，否则按 session 成员扫描）。 */
  function resolveFromQuery(ctx, url) {
    const sessionId = url.searchParams.get('sessionId')?.trim()
    const workspaceId = url.searchParams.get('workspaceId')?.trim()
    if (!sessionId) throw HttpError(400, 'sessionId required')
    if (workspaceId) {
      const w = ctx.workspaceRegistry.get(workspaceId)
      if (w) return { sessionId, root: w.path, workspaceId: String(w.id) }
    }
    for (const w of ctx.workspaceRegistry.list()) {
      if (w.sessionIds.includes(sessionId)) return { sessionId, root: w.path, workspaceId: String(w.id) }
    }
    throw HttpError(404, 'workspace not found for session ' + sessionId)
  }

  async function handleApi(ctx, req, res, url) {
    const action = url.pathname.slice(apiPrefix.length)

    // GET /canvas/theme?id=<skill>/<theme> —— 主题清单（只读已安装 skill）
    if (req.method === 'GET' && action === '/canvas/theme') {
      const id = String(url.searchParams.get('id') || '').trim()
      const skill = id.split('/')[0]
      if (!skill || !/^[a-z0-9-]+$/.test(skill)) throw HttpError(400, 'theme id required')
      const skillsRoot = process.env.DSH_SKILLS_ROOT || join(homedir(), '.dsh', 'skills')
      const manifestPath = join(skillsRoot, skill, 'theme.json')
      if (!existsSync(manifestPath)) throw HttpError(404, `theme not found: ${id}`)
      const theme = JSON.parse(await readFile(manifestPath, 'utf8'))
      if (theme.id !== id) throw HttpError(404, `theme id mismatch: ${id}`)
      sendJson(res, 200, { ok: true, theme })
      return
    }

    // 配置路由（供 DSH 设置页调用；tokenless，仅读写本插件配置）
    if (req.method === 'GET' && action === '/config') {
      sendJson(res, 200, { ok: true, config: getCfg(), path: CONFIG_PATH })
      return
    }
    if (req.method === 'POST' && action === '/config') {
      const body = await requestJson(req)
      const safe = {
        baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : getCfg().baseUrl,
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : getCfg().apiKey,
        pollMs: body.pollMs != null ? Number(body.pollMs) : getCfg().pollMs,
        timeoutMs: body.timeoutMs != null ? Number(body.timeoutMs) : getCfg().timeoutMs,
        canvasHome: body.canvasHome === 'sidebar' ? 'sidebar' : (body.canvasHome === 'tab' ? 'tab' : getCfg().canvasHome),
        archiveRoot: typeof body.archiveRoot === 'string' ? body.archiveRoot.trim() : getCfg().archiveRoot,
        models: body.models && typeof body.models === 'object' ? body.models : getCfg().models,
        assetOverrides: body.assetOverrides && typeof body.assetOverrides === 'object' ? body.assetOverrides : getCfg().assetOverrides,
        preferred: body.preferred && typeof body.preferred === 'object' ? body.preferred : getCfg().preferred,
        tiers: body.tiers && typeof body.tiers === 'object' ? body.tiers : getCfg().tiers,
        strategies: body.strategies && typeof body.strategies === 'object' ? body.strategies : getCfg().strategies,
        strategyOf: body.strategyOf && typeof body.strategyOf === 'object' ? body.strategyOf : getCfg().strategyOf,
      }
      try {
        mkdirSync(dirname(CONFIG_PATH), { recursive: true })
        writeFileSync(CONFIG_PATH, JSON.stringify(safe, null, 2), 'utf8')
        sendJson(res, 200, { ok: true, config: safe })
      } catch (error) {
        sendJson(res, 500, { ok: false, error: error?.message || String(error) })
      }
      return
    }

    // 归档搬迁：状态（配置 / 路径探测 / 索引 / 最近操作）与手动对账。
    // tokenless，与 /config 同级：只读本插件配置 + 归档区，不读写会话数据。
    if (req.method === 'GET' && action === '/archive/status') {
      const cfg = getCfg()
      const raw = cfg.archiveRoot || ''
      const archiveRoot = normalizeArchiveRoot(raw)
      const probe = archiveRoot ? await probeArchiveRoot(archiveRoot) : { configured: false, path: '', exists: false, writable: false, error: '' }
      const index = archiveRoot ? await readArchiveIndex(archiveRoot) : { sessions: {} }
      let archivedCount = 0
      try { archivedCount = ctx.workspaceRegistry.archivedSessionIds.length } catch { /* 域未就绪 */ }
      const entries = Object.values(index.sessions || {})
        .sort((a, b) => String(b?.archivedAt || '').localeCompare(String(a?.archivedAt || '')))
      sendJson(res, 200, {
        ok: true,
        config: { archiveRoot: raw, normalized: archiveRoot, valid: archiveRoot !== null },
        probe,
        archivedCount,
        index: { count: entries.length, sessions: entries.slice(0, 50) },
        recent: archiveRecent.slice(0, 20),
      })
      return
    }
    if (req.method === 'POST' && action === '/archive/sync') {
      sendJson(res, 200, await reconcileArchive(ctx))
      return
    }

    // 工作流注册表（tokenless，与 /config 同级：管理本地清单，不涉及会话数据）
    // ?probe=0 跳过节点预检（可用性返回 null=未知），用于加速首屏。
    if (req.method === 'GET' && action === '/workflows') {
      const payload = await describeWorkflowsApi(getRegistry(), { probe: url.searchParams.get('probe') !== '0' })
      sendJson(res, 200, payload)
      return
    }

    if (req.method === 'POST' && action === '/workflows') {
      const body = await requestJson(req)
      let manifest = body
      let todos = []

      // 原始 ComfyUI 导出自动转换：body = { raw: {...nodes}, id, capability, displayName? }
      if (body && typeof body === 'object' && body.raw && isRawComfyExport(body.raw)) {
        const r = convertComfyExport(body.raw, { id: body.id, capability: body.capability, displayName: body.displayName })
        if (!r.ok) { sendJson(res, 400, { ok: false, errors: r.errors }); return }
        manifest = r.manifest
        todos = r.todos
      } else if (isLegacyWorkflowFormat(body)) {
        sendJson(res, 400, { ok: false, errors: ['检测到旧版 ComfyUI「Save workflow」格式（nodes/links 数组）。请改用菜单里的「Export (API)」导出（{nodeId:{class_type,inputs}} 格式），再导入。'] })
        return
      } else if (isRawComfyExport(body)) {
        sendJson(res, 400, { ok: false, errors: ['检测到 ComfyUI 原始导出（缺少 id/capability 字段）。请在导入时填写 id 与能力，或先运行 scripts/import-comfy.mjs 转换。'] })
        return
      }

      // 档位声明（导入时选择档位 → 落盘约定 <组名>-<档位>）：字段为准，文件名只是约定
      if (body && typeof body === 'object' && (body.tier || body.group || body.accel)) {
        const tier = typeof body.tier === 'string' ? body.tier.trim() : ''
        if (tier && !TIERS.includes(tier)) { sendJson(res, 400, { ok: false, errors: [`tier "${tier}" 不在档位词汇表（${TIERS.join('|')}）`] }); return }
        const group = typeof body.group === 'string' && body.group.trim() ? body.group.trim() : (manifest.group || '')
        if (tier) manifest.tier = tier
        if (group) manifest.group = group
        if (typeof body.accel === 'string' && body.accel.trim()) manifest.accel = body.accel.trim()
        // 未显式给 id 时按约定合成 <组名>-<档位>[-加速]
        if (!body.id && group && tier) manifest.id = `${group}-${tier}${manifest.accel ? '-' + manifest.accel : ''}`
      }

      const idOk = typeof manifest?.id === 'string' && /^[a-z0-9][a-z0-9._-]*$/.test(manifest.id)
      if (!idOk) { sendJson(res, 400, { ok: false, errors: ['id 非法（仅小写字母/数字/._-，且字母或数字开头）'] }); return }
      const v = validateManifest(manifest, manifest.id || 'workflow')
      if (!v.ok) { sendJson(res, 400, { ok: false, errors: v.errors }); return }
      mkdirSync(USER_WORKFLOWS_DIR, { recursive: true })
      writeFileSync(join(USER_WORKFLOWS_DIR, manifest.id + '.json'), JSON.stringify(manifest, null, 2), 'utf8')
      reloadRegistry()
      sendJson(res, 200, { ok: true, id: manifest.id, todos })
      return
    }

    if (req.method === 'DELETE' && action === '/workflows') {
      const id = url.searchParams.get('id')?.trim()
      if (!id || !/^[a-z0-9][a-z0-9._-]*$/.test(id)) { sendJson(res, 400, { ok: false, message: 'id 非法' }); return }
      const file = join(USER_WORKFLOWS_DIR, id + '.json')
      if (!existsSync(file)) { sendJson(res, 404, { ok: false, message: 'workflow not found (仅用户清单可删)' }); return }
      await unlink(file)
      reloadRegistry()
      sendJson(res, 200, { ok: true })
      return
    }

    requireToken(req, runtime)

    // GET /canvas
    if (req.method === 'GET' && action === '/canvas') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      // 已取消归档但画布还在归档区（NAS 回迁未完成）时先等回迁落位，避免用户看到空画布后又写出一份新工程。
      await ensureArchiveRestored(ctx, root, sessionId).catch(() => {})
      const project = await loadProject(root, sessionId)
      // P3：values 默认按 dataset 读时投影（不再是第二真相源）。
      // 回退口：项目 `settings.features.valuesProjection=false`，或请求 `?values=stored`。
      const valuesMode = url.searchParams.get('values') || url.searchParams.get('project')
      const flagOff = project.settings?.features?.valuesProjection === false
      if (valuesMode === 'project' || (valuesMode !== 'stored' && !flagOff)) {
        const { project: projected, stats } = projectValues(project, root)
        sendJson(res, 200, { ...projected, projection: stats })
        return
      }
      sendJson(res, 200, project)
      return
    }

    // GET /canvas/graph —— 依赖图与失效（P0）
    // 薄壳：只调 analyzeProject，返回 counts / edges / 每个节点的状态与原因。
    // 前端画布用它画角标、「只看失效」、关系条；Agent 用 canvas_graph 工具拿同一份结果。
    if (req.method === 'GET' && action === '/canvas/graph') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const project = await loadProject(root, sessionId)
      const graph = analyzeProject(project, { shaOf: (ref) => inputSha(ref, { project, root }), strictBuild: project.settings?.features?.canvasV2 === true })
      const titleOf = (id) => (project.nodes || []).find((n) => n.id === id)?.title || id
      sendJson(res, 200, {
        ok: true,
        counts: graph.counts,
        edges: graph.edges.map((e) => ({ ...e, fromTitle: titleOf(e.from), toTitle: titleOf(e.to) })),
        nodes: [...graph.nodes.values()].map((info) => ({
          id: info.id,
          title: info.title,
          kind: info.kind,
          group: info.group,
          status: info.status,
          reasons: info.reasons,
          promptReview: info.promptReview === true,
          reviews: Array.isArray(info.reviews) ? info.reviews : [],
          downstream: info.downstream,
          upstream: graph.edges
            .filter((e) => e.to === info.id)
            .map((e) => ({ from: e.from, title: titleOf(e.from), kind: e.kind, key: e.key })),
        })),
      })
      return
    }

    // GET /canvas/state（配置面板读回：settings + 解析后的门计划）
    // 与工具 canvas_get_state 同源——面板上的门开关必须显示**服务端解析结果**，
    // 不能在前端重算「多 skill 严格合并」那套规则。
    if (req.method === 'GET' && action === '/canvas/state') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const project = await loadProject(root, sessionId)
      const settings = project.settings || {}
      const gatePlan = resolveGatePlan(project)
      sendJson(res, 200, {
        settings,
        rev: Number(settings.rev) || 0,
        configured: settings.configured === true,
        cardNodeId: findConfigCard(project)?.id || '',
        gates: {
          source: gatePlan.source,
          confirmed: gatePlan.confirmed,
          needsConfirm: gatePlan.needsConfirm,
          autoConfirmed: gatePlan.autoConfirmed,
          reason: gatePlan.reason,
          resolved: gatePlan.resolved,
          params: gatePlan.params,
          sources: gatePlan.sources.map((x) => ({ id: x.id, reason: x.reason, hash: x.hash || '', file: x.file || '' })),
          manual: gatePlan.manual,
        },
        // 门的**人读定义**由后端唯一下发（前端只渲染，不再自己维护一份 → 防漂）
        gateCatalog: GATE_CATALOG,
      })
      return
    }

    // POST /canvas/state（配置面板保存：乐观并发 expectedRev；返回 rev / 影响面）
    if (req.method === 'POST' && action === '/canvas/state') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      const patch = body.patch && typeof body.patch === 'object' ? body.patch : {}
      try {
        const r = await applyProjectConfig(root, sessionId, patch, { source: 'user', expectedRev: body.expectedRev })
        sendJson(res, 200, r)
      } catch (error) {
        if (error?.code === 'CONFIG_REV_CONFLICT') {
          sendJson(res, 409, { ok: false, message: error.message, settings: error.settings || {} })
          return
        }
        throw error
      }
      return
    }

    // POST /canvas/node  (写入/更新节点，含文本编辑、分组、排序、状态)
    // 资产卡回写：媒体节点上改的 `params.prompt` 写回它 source 指向的那个 JSON 字段。
    // 只写 `source.fields` 里声明的键（通常就一个），其余字段一律不碰。
    if (req.method === 'POST' && action === '/canvas/writeback-node') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const nodeId = url.searchParams.get('id')?.trim()
      if (!nodeId) throw HttpError(400, 'id required')
      const project = await loadProject(root, sessionId)
      const node = project.nodes.find((n) => n.id === nodeId)
      if (!node) throw HttpError(404, 'node not found')
      const src = node.params?.source
      if (!src?.dataset) throw HttpError(400, '该节点没有数据坐标（source.dataset）')
      const ds = datasetOf(project, src.dataset)
      if (!ds) throw HttpError(400, `未知数据集：${src.dataset}`)
      const read = readDataset(root, ds)
      if (!read.ok) throw HttpError(400, read.error)
      const got = getPath(read.json, src.path)
      if (!got.ok) throw HttpError(400, `路径取不到：${got.reason}`)
      const obj = got.value
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw HttpError(400, 'path 指向的不是对象')
      const fields = Array.isArray(src.fields) && src.fields.length ? src.fields : []
      if (!fields.length) throw HttpError(400, 'source.fields 为空，不知道写哪个键')
      const value = String(node.params?.prompt ?? '')
      if (value === String(obj[fields[0]] ?? '')) { sendJson(res, 200, { ok: true, rev: ds.rev || 0, changed: false }); return }
      // 支持点号嵌套（如 image.prompt）
      const segs = String(fields[0]).split('.')
      let holder = obj
      for (let i = 0; i < segs.length - 1; i += 1) {
        if (!holder[segs[i]] || typeof holder[segs[i]] !== 'object') holder[segs[i]] = {}
        holder = holder[segs[i]]
      }
      holder[segs[segs.length - 1]] = value
      const w = writeDataset(root, project, src.dataset, read.json)
      if (!w.ok) throw HttpError(500, w.error)
      node.params.source = { ...src, baseRev: w.rev }
      delete node.params.promptEdited
      await saveProject(root, sessionId, project)
      sendJson(res, 200, { ok: true, rev: w.rev, changed: true })
      return
    }

    // 报告内嵌节点的回写入口：iframe 里的报告（如 staging 的拖动）改完后 postMessage 到这里。
    // 只接受**补丁**（按场次的差量），不做整份覆盖——画布上同一份 JSON 可能还有别的节点在改。
    if (req.method === 'POST' && action === '/canvas/export-dataset') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      const name = String(body.dataset || '').trim()
      const project = await loadProject(root, sessionId)
      const ds = datasetOf(project, name)
      if (!ds) throw HttpError(400, `未知数据集：${name}`)
      const read = readDataset(root, ds)
      if (!read.ok) throw HttpError(400, read.error)
      const json = read.json
      let applied = 0
      const patch = body.patch || {}
      // ① staging 补丁：只覆盖 patch.scenes 里那几个场次（按 ep + scene 定位）
      if (patch.kind === 'staging.patch' && Array.isArray(patch.scenes)) {
        const scenes = Array.isArray(json.scenes) ? json.scenes : []
        for (const s of patch.scenes) {
          const i = scenes.findIndex((x) => Number(x.ep) === Number(s.ep) && Number(x.scene) === Number(s.scene))
          if (i < 0) continue
          scenes[i] = s
          applied++
        }
      } else if (Array.isArray(body.scenes)) {
        // ② 兜底：显式给整场
        const scenes = Array.isArray(json.scenes) ? json.scenes : []
        for (const s of body.scenes) {
          const i = scenes.findIndex((x) => Number(x.ep) === Number(s.ep) && Number(x.scene) === Number(s.scene))
          if (i < 0) continue
          scenes[i] = s
          applied++
        }
      }
      if (!applied) sendJson(res, 200, { ok: true, applied: 0, rev: ds.rev || 0, message: '没有改动' })
      else {
        const w = writeDataset(root, project, name, json)
        if (!w.ok) throw HttpError(500, w.error)
        await saveProject(root, sessionId, project)
        sendJson(res, 200, { ok: true, applied, rev: w.rev })
      }
      return
    }

    if (req.method === 'POST' && action === '/canvas/node') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      const project = await loadProject(root, sessionId)
      const nodeId = typeof body.id === 'string' && body.id ? body.id : randomUUID()
      const existingIdx = project.nodes.findIndex((n) => n.id === nodeId)
      const prev = existingIdx >= 0 ? project.nodes[existingIdx] : null
      // 配置卡写保护：内容/参数由 applyProjectConfig 维护，只允许改分组 / 排序 / 作废状态。
      if (prev?.params?.configCard) {
        if (body.content !== undefined && body.content !== prev.content) {
          throw HttpError(400, '配置卡由系统维护：请用画布「⚙ 配置」或 canvas_set_state 修改')
        }
        const params = { ...(prev.params || {}) }
        if (body.params && typeof body.params === 'object') {
          if (body.params.deprecated) params.deprecated = true
          else delete params.deprecated
        }
        const node = {
          ...prev,
          group: typeof body.group === 'string' ? body.group : prev.group,
          order: typeof body.order === 'number' ? body.order : prev.order,
          status: typeof body.status === 'string' ? body.status : prev.status,
          params,
        }
        project.nodes[existingIdx] = node
        await saveProject(root, sessionId, project)
        sendJson(res, 200, { node })
        return
      }
      // P3：只改 title/group/status/media 的「简单 patch」走统一 commit（乐观并发、rev 语义一致）；
      // 带 params / content / data 的复杂写入仍走下面的老逻辑（含数据集回写），行为不变。
      const SIMPLE_KEYS = new Set(['id', 'title', 'group', 'status', 'media'])
      const simple = Boolean(prev) && !prev.params?.configCard
        && Object.keys(body).every((k) => SIMPLE_KEYS.has(k))
        && Object.keys(body).some((k) => k !== 'id')
      if (simple) {
        const changes = {}
        for (const k of ['title', 'group', 'status', 'media']) if (typeof body[k] === 'string') changes[k] = body[k]
        const out = await withProjectLock(root, sessionId, async () => {
          const fresh = await loadProject(root, sessionId)
          const r = commitInMemory(fresh, { op: 'patch', nodeId, changes })
          if (!r.ok) return { status: r.status || 400, body: { ok: false, error: r.error } }
          if (Array.isArray(r.changed) && r.changed.length) await saveProject(root, sessionId, fresh)
          return { status: 200, body: { ok: true, node: r.node, wroteBack: null, rev: Number(fresh.rev) || 0 } }
        })
        sendJson(res, out.status, out.body)
        return
      }

      const node = {
        id: nodeId,
        kind: ACCEPTED_KINDS.includes(canonicalKind(body.kind)) ? canonicalKind(body.kind) : (prev?.kind || 'text'),
        title: typeof body.title === 'string' ? body.title : (prev?.title || ''),
        content: typeof body.content === 'string' ? body.content : (prev?.content || ''),
        media: typeof body.media === 'string' ? body.media : (prev?.media || ''),
        group: typeof body.group === 'string' ? body.group : (prev?.group || DEFAULT_GROUP),
        params: body.params && typeof body.params === 'object' ? body.params : (prev?.params || {}),
        status: typeof body.status === 'string' ? body.status : (prev?.status || 'ready'),
        error: typeof body.error === 'string' ? body.error : (prev?.error || ''),
        createdAt: prev?.createdAt || Date.now(),
        // P0：以前这里丢了 updatedAt，改一次标题节点就没有时间戳，依赖它的
        // upstream-replaced 判定永久失效（graph.js 的 bornAt 退化到 createdAt 也救不回来）。
        updatedAt: Date.now(),
        order: typeof body.order === 'number' ? body.order : (prev?.order ?? nextOrder(project.nodes)),
      }
      if (existingIdx >= 0) project.nodes[existingIdx] = node
      else project.nodes.push(node)

      // ── 自动回写（v1.24）：只处理**单字段 text 节点**（content 就是该字段）。
      // 多字段 / 结构化节点一律走 POST /canvas/node/<id>/fields（字段级、带冲突检测）。
      // 这里不再「画布无条件优先」：JSON 侧改过就拒绝并返回冲突线索，避免静默吞掉 skill 的重新生成。
      let wroteBack = null
      const src = node.params?.source
      // 站位卡（stage）：拖动/坐站/朝向改的是 params.data；这里把可写字段同步回 staging.json
      const viewWriteback = Array.isArray(node.params?.view?.writeback) ? node.params.view.writeback.map(String) : []
      if (node.kind === 'entity' && viewWriteback.length && src?.dataset && src.path && node.params?.data && typeof node.params.data === 'object') {
        // 整块 data 回写（分镜 cuts / 站位 places…）走与字段级一致的顺序：
        // 先校验数据集与基线 → 冲突则 409 且**不保存 project**（否则画布已改、JSON 未写，
        // 两边不一致）→ 写 JSON 成功 → 再保存 project。写失败显式 500，不再只 console.warn。
        const ds = datasetOf(project, src.dataset)
        if (!ds) throw HttpError(400, `数据集未注册：${src.dataset}（先用 canvas_apply 投影一次）`)
        const read = readDataset(root, ds)
        if (!read.ok) throw HttpError(500, read.error)
        const got = getPath(read.json, src.path)
        if (!got.ok || !got.value || typeof got.value !== 'object') {
          throw HttpError(400, `路径取不到：${got.reason || src.path}`)
        }
        const conflicts = viewConflicts(node, got.value, viewWriteback)
        if (conflicts.length) {
          sendJson(res, 409, { ok: false, code: 'conflict', conflicts, message: 'JSON 侧已变化，需人工确认' })
          return
        }
        let changed = 0
        for (const key of viewWriteback) {
          if (!(key in node.params.data)) continue
          if (sameValue(got.value[key], node.params.data[key])) continue
          got.value[key] = node.params.data[key]
          changed += 1
        }
        if (changed) {
          const w = writeDataset(root, project, src.dataset, read.json)
          if (!w.ok) throw HttpError(500, `回写失败：${w.error}`)
          node.params.source = { ...src, baseRev: w.rev }
          node.params.viewBase = viewBaseOf(got.value, viewWriteback)
          wroteBack = { dataset: src.dataset, path: src.path, fields: changed, rev: w.rev }
        }
        await saveProject(root, sessionId, project)
        sendJson(res, 200, { node, wroteBack })
        return
      } else if (src?.dataset && src.path && canonicalKind(node.kind) !== 'entity'
        && Array.isArray(src.fields) && src.fields.length === 1) {
        try {
          const field = src.fields[0]
          // P3：只接受显式 `content` 触发的回写。不再从 `params.values` 隐式取值——
          // 投影默认读之后，客户端带回的 values 可能是过期缓存，拿它写 JSON 会倒退数据。
          const contentChanged = typeof body.content === 'string' && String(body.content) !== String(prev?.content ?? '')
          const next = contentChanged ? node.content : undefined
          const ds = datasetOf(project, src.dataset)
          if (ds && next !== undefined) {
            const read = readDataset(root, ds)
            if (read.ok) {
              const got = getPath(read.json, src.path)
              if (got.ok && got.value && typeof got.value === 'object') {
                const segs = String(field).split('.')
                let holder = got.value
                let okPath = true
                for (let k = 0; k < segs.length - 1; k += 1) {
                  if (!holder[segs[k]] || typeof holder[segs[k]] !== 'object') { okPath = false; break }
                  holder = holder[segs[k]]
                }
                const leaf = segs[segs.length - 1]
                if (okPath && holder && typeof holder === 'object' && !sameValue(holder[leaf], next)) {
                  holder[leaf] = next
                  const w = writeDataset(root, project, src.dataset, read.json)
                  if (w.ok) {
                    node.params.source = { ...src, baseRev: w.rev }
                    if (node.params.base?.[field]) node.params.base[field] = { hash: hashValueV2(next), rev: w.rev }
                    node.params.dirty = (node.params.dirty || []).filter((f) => f !== field)
                    wroteBack = { dataset: src.dataset, path: src.path, fields: 1, rev: w.rev }
                    try {
                      await saveProject(root, sessionId, project)
                    } catch (e) {
                      await writeFile(read.abs, read.text).catch(() => {})
                      throw HttpError(500, `保存失败，已回滚数据集：${e?.message || e}`)
                    }
                    sendJson(res, 200, { node, wroteBack })
                    return
                  }
                } else if (okPath && holder && typeof holder === 'object' && sameValue(holder[leaf], next)) {
                  node.params.dirty = (node.params.dirty || []).filter((f) => f !== field)
                  await saveProject(root, sessionId, project)
                  sendJson(res, 200, { node, wroteBack: null })
                  return
                }
              }
            }
          }
        } catch (error) {
          console.warn('[dsh-short-video-studio] 自动回写失败:', error?.message || String(error))
        }
      }
      // 非实体分支（业务数据的单字段回写）仍要落盘节点本身；
      // 实体整块回写分支在上面已保存并 return，不会重复走到这里。
      await saveProject(root, sessionId, project)
      sendJson(res, 200, { node, wroteBack })
      return
    }

    // POST /canvas/node/<id>/fields —— 字段级保存（entity 节点，form 只是编辑态）
    // 只写 fields 声明为 editable 的字段；baseHash 与 JSON 当前值不一致 → 409，不静默覆盖。
    if (req.method === 'POST' && action.startsWith('/canvas/node/') && action.endsWith('/fields')) {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const nodeId = decodeURIComponent(action.slice('/canvas/node/'.length, -'/fields'.length))
      const body = await requestJson(req)
      const changes = body.changes && typeof body.changes === 'object' && !Array.isArray(body.changes) ? body.changes : null
      if (!changes) throw HttpError(400, 'changes 必须是 {字段key: 新值} 对象')
      const force = body.force === true
      const ctxId = String(body.ctxId || '').trim()
      // 与 commit 共用同一把 session 锁：dataset 写 + project 写必须整体串行。
      const r = await withProjectLock(root, sessionId, async () => {
        const project = await loadProject(root, sessionId)
        const w = writeNodeFields(project, root, { nodeId, changes, force, ctxId })
        if (!w.ok) return w
        if (w.changed || (w.dirtyCleared || []).length) {
          try { await saveProject(root, sessionId, project) }
          catch (e) {
            if (w.rollback) await writeFile(w.rollback.abs, w.rollback.text).catch(() => {})
            return { ok: false, status: 500, error: `保存失败，已回滚数据集：${e?.message || e}` }
          }
        }
        return w
      })
      if (!r.ok) {
        if (r.status === 409) {
          sendJson(res, 409, { ok: false, code: 'conflict', conflict: r.conflict, conflicts: r.conflicts, message: r.error })
          return
        }
        throw HttpError(r.status || 400, r.error)
      }
      sendJson(res, 200, {
        ok: true, changed: r.changed, node: r.node,
        ...(r.wroteBack ? { wroteBack: r.wroteBack } : {}),
        ...(r.authoredWith ? { authoredWith: r.authoredWith } : {}),
      })
      return
    }

    // POST /canvas/commit —— 统一写入口（P3 第一切片）
    // 先把「节点基础属性 patch」与「软边 deps」收进来；fields / prompt 等逐步迁移。
    // 带 expectedRev 时严格比对，冲突 409（不 last-writer-wins）。
    if (req.method === 'POST' && action === '/canvas/commit') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      // 整个 load → 校验 rev → 变更 → save 在 session 锁里；否则并发 commit 会双 200 + 丢写。
      const out = await withProjectLock(root, sessionId, async () => {
        const project = await loadProject(root, sessionId)
        if (String(body.op || '') === 'fields') {
          if (revConflict(project, body.expectedRev)) {
            return { status: 409, body: { ok: false, code: 'conflict', rev: Number(project.rev) || 0, message: `版本冲突：expectedRev=${body.expectedRev}，当前 rev=${Number(project.rev) || 0}` } }
          }
          const r = writeNodeFields(project, root, { nodeId: body.nodeId, changes: body.changes, force: body.force === true, ctxId: String(body.ctxId || '').trim() })
          if (!r.ok) {
            if (r.status === 409) return { status: 409, body: { ok: false, code: 'conflict', conflict: r.conflict, conflicts: r.conflicts, message: r.error } }
            return { status: r.status || 400, body: { ok: false, error: r.error } }
          }
          if (r.changed || (r.dirtyCleared || []).length) {
            try { await saveProject(root, sessionId, project) }
            catch (e) {
              if (r.rollback) await writeFile(r.rollback.abs, r.rollback.text).catch(() => {})
              return { status: 500, body: { ok: false, error: `保存失败，已回滚数据集：${e?.message || e}` } }
            }
          }
          return {
            status: 200,
            body: { ok: true, rev: Number(project.rev) || 0, changed: r.changed, node: r.node, ...(r.wroteBack ? { wroteBack: r.wroteBack } : {}), ...(r.authoredWith ? { authoredWith: r.authoredWith } : {}) },
          }
        }
        const r = commitInMemory(project, body)
        if (!r.ok) {
          if (r.code === 'conflict') return { status: 409, body: { ok: false, code: 'conflict', rev: r.rev, message: r.error } }
          return { status: r.status || 400, body: { ok: false, error: r.error } }
        }
        const changed = Array.isArray(r.changed) ? r.changed.length > 0 : true
        if (changed) await saveProject(root, sessionId, project)
        return {
          status: 200,
          body: {
            ok: true,
            rev: Number(project.rev) || 0,
            ...(r.node ? { node: r.node } : {}),
            ...(Array.isArray(r.dependsOn) ? { dependsOn: r.dependsOn } : {}),
            ...(Array.isArray(r.changed) ? { changed: r.changed } : {}),
          },
        }
      })
      sendJson(res, out.status, out.body)
      return
    }

    // POST /canvas/node/<id>/deps —— 只改软边 dependsOn（P1）
    // 硬边 build.inputs 是「这次生成实际消耗了什么」的事实，不能从这里改：
    // 要换参考/首帧，走「抽卡」用新配方重新生成（重建后 build.inputs 自然更新）。
    if (req.method === 'POST' && action.startsWith('/canvas/node/') && action.endsWith('/deps')) {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const nodeId = decodeURIComponent(action.slice('/canvas/node/'.length, -'/deps'.length))
      const body = await requestJson(req)
      const out = await withProjectLock(root, sessionId, async () => {
        const project = await loadProject(root, sessionId)
        const node = project.nodes.find((n) => n.id === nodeId)
        if (!node) return { status: 404, body: { ok: false, error: 'node not found' } }
        const r = applyNodeDeps(project, nodeId, { add: body.add, remove: body.remove })
        if (!r.ok) return { status: 400, body: { ok: false, error: r.error } }
        if (r.changed !== false) await saveProject(root, sessionId, project)
        return { status: 200, body: { ok: true, dependsOn: r.dependsOn, rev: Number(project.rev) || 0 } }
      })
      sendJson(res, out.status, out.body)
      return
    }

    // POST /canvas/node/<id>/export-report —— 报告数据 → 自包含 HTML（导出物）
    if (req.method === 'POST' && action.startsWith('/canvas/node/') && action.endsWith('/export-report')) {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const nodeId = decodeURIComponent(action.slice('/canvas/node/'.length, -'/export-report'.length))
      const body = await requestJson(req).catch(() => ({}))
      const out = await withProjectLock(root, sessionId, async () => {
        const project = await loadProject(root, sessionId)
        const relFile = `canvas/${sessionId}/${nodeId}-report.html`
        const r = await exportReportFile({ dir: projectDir(root, sessionId), relFile, project, nodeId, subtitle: body.subtitle })
        if (!r.ok) return { status: 400, body: { ok: false, error: r.error } }
        await saveProject(root, sessionId, project)
        return { status: 200, body: { ok: true, nodeId: r.node.id, file: r.file, absPath: r.abs, bytes: r.bytes } }
      })
      sendJson(res, out.status, out.body)
      return
    }

    // POST /canvas/node/<id>/generate —— 画布上的「生成 / 重生成」按钮
    // 用户主动点击，直接调用已注册的生成工具（与 agent 调用同一实现）；不经过 pre-execute 门。
    if (req.method === 'POST' && action.startsWith('/canvas/node/') && action.endsWith('/generate')) {
      const { root, sessionId, workspaceId } = resolveFromQuery(ctx, url)
      const nodeId = decodeURIComponent(action.slice('/canvas/node/'.length, -'/generate'.length))
      const body = await requestJson(req)
      const project = await loadProject(root, sessionId)
      const node = project.nodes.find((n) => n.id === nodeId)
      if (!node) throw HttpError(404, 'node not found')
      const explicitTier = ['fast', 'balanced', 'quality'].includes(body.tier) ? body.tier : undefined
      const exec = { agent: { id: sessionId, session: { id: sessionId, meta: { cwd: root } } } }
      // record + generate 描述：生成图片 → 写回 record 的 media 字段（不替换 record）
      if (node.kind === 'entity' && node.params?.generate && typeof node.params.generate === 'object') {
        const g = node.params.generate
        const tool = runtime.tools?.comfy_generate_image
        if (!tool) throw HttpError(500, '生成工具未注册（插件未加载生成能力）')
        const prompt = typeof body.prompt === 'string' && body.prompt.trim()
          ? body.prompt
          : String(node.params?.values?.[g.promptField] || '')
        if (!prompt.trim()) throw HttpError(400, '该记录没有可用的生成提示词（generate.promptField 为空）')
        const negative = g.negativeField ? String(node.params?.values?.[g.negativeField] || '') : ''
        const target = String(g.targetField || '')
        const targetField = (Array.isArray(node.params.fields) ? node.params.fields : []).find((f) => f.key === target && (f.type === 'media' || f.type === 'refMedia'))
        if (!targetField) throw HttpError(400, `generate.targetField 不是该节点的 media/refMedia 字段：${target || '(空)'}`)
        // 与 agent 侧同一条写回实现：工具负责生成 + attach_to 写回卡片（渲染节点标辅助）。
        // 若卡片已有 owner 产物（refMedia 指向它），直接复用该 image 节点追加版本，
        // 不再每次生成都新建一个 image 节点（否则场景/道具会堆重复图）。
        const existingRef = targetField.type === 'refMedia' ? String(node.params?.values?.[target] || '') : ''
        const existingArtifact = existingRef ? (project.nodes || []).find((n) => n.id === existingRef && n.kind === 'image') : null
        const result = existingArtifact
          ? await tool.execute({
              prompt: prompt + (negative ? '\n\nAvoid: ' + negative : ''),
              width: Number.isFinite(g.width) ? g.width : undefined,
              height: Number.isFinite(g.height) ? g.height : undefined,
              title: existingArtifact.title || (node.title + ' · 图'),
              group: node.group,
              nodeId: existingArtifact.id,
              sessionId,
              workspaceId,
            }, exec)
          : await tool.execute({
              prompt: prompt + (negative ? '\n\nAvoid: ' + negative : ''),
              width: Number.isFinite(g.width) ? g.width : undefined,
              height: Number.isFinite(g.height) ? g.height : undefined,
              title: g.title || (node.title + ' · 图'),
              group: node.group,
              attach_to: { nodeId, field: target },
              sessionId,
              workspaceId,
            }, exec)
        if (result?.ok === false || result?.error) throw HttpError(500, result.error || '生成失败')
        const after = await loadProject(root, sessionId)
        const current = after.nodes.find((n) => n.id === nodeId)
        if (!current) throw HttpError(404, 'node not found after generate')
        // D2：UI 触发的生成留审计（谁触发、走没走契约门可在 audit 里区分）。
        if (!Array.isArray(after.audit)) after.audit = []
        after.audit.push({ at: new Date().toISOString(), kind: 'ui-generate', nodeId, op: 'entity-attach', targetField: target, tier: result?.tier || '' })
        await saveProject(root, sessionId, after)
        sendJson(res, 200, { ok: true, node: current, result })
        return
      }
      // ---- 媒体节点（image / video）：按 recipe 重放（D8） ----
      // 旧实现只重放 prompt + `params.refNodes`（键名写错，永远是空），结果「改提示词点抽卡」
      // 会把参考图 / 形状 / 镜号 / 续接全丢掉（docs/plans/… §13.2 有实测样本）。
      const recipe = recipeFromNode(node)
      // 分镜帧：带语义参考规格、且人没手改参考时，按画布**当前**状态重新解析
      // （场景图/道具图后来补上，重抽也能吃到；recipeDirty=true = 人手工改过参考，尊重它）
      let keyframeRefs = null
      if (node.kind === 'image' && node.params?.meta?.role === 'keyframe'
        && node.params?.meta?.refSpec && !node.params?.recipeDirty) {
        keyframeRefs = resolveKeyframeRefs(project, root, node.params.meta.refSpec)
      }
      const prompt = typeof body.prompt === 'string' && body.prompt.trim()
        ? body.prompt
        : String(node.params?.prompt || '')
      if (!prompt.trim()) throw HttpError(400, '该节点没有提示词，先在卡片里填写提示词')
      // 档位属于项目配置（v1.23）：UI 传入的 body.tier 与 recipe.tier 都不再参与解析。
      const profile = generationProfileOf(project)
      const tier = node.kind === 'image' ? profile.image.tier : profile.video.tier
      const seedNum = Number(body.seed)
      const seedArg = Number.isFinite(seedNum) ? seedNum : undefined
      const common = {
        prompt, nodeId: node.id, title: node.title, group: node.group, sessionId, workspaceId,
        ...(seedArg !== undefined ? { seed: seedArg } : {}),
      }
      let tool
      let args
      if (node.kind === 'image') {
        tool = runtime.tools?.comfy_generate_image
        args = {
          ...common,
          ref_nodes: keyframeRefs
            ? keyframeRefs.refs
            : (Array.isArray(recipe.ref_nodes) ? recipe.ref_nodes : []),
          ...(recipe.width ? { width: recipe.width } : {}),
          ...(recipe.height ? { height: recipe.height } : {}),
          ...(recipe.asset_kind ? { asset_kind: recipe.asset_kind } : {}),
          ...(recipe.character ? { character: recipe.character } : {}),
          ...(recipe.card_variant ? { card_variant: recipe.card_variant } : {}),
        }
      } else if (node.kind === 'video') {
        tool = runtime.tools?.comfy_generate_video
        args = {
          ...common,
          type: recipe.type || 'r2v',
          ref_nodes: Array.isArray(recipe.ref_nodes) ? recipe.ref_nodes : [],
          ...(recipe.first_frame_node ? { first_frame_node: recipe.first_frame_node } : {}),
          ...(recipe.last_frame_node ? { last_frame_node: recipe.last_frame_node } : {}),
          ...(Array.isArray(recipe.audio_ref_nodes) && recipe.audio_ref_nodes.length ? { audio_ref_nodes: recipe.audio_ref_nodes } : {}),
          ...(Array.isArray(recipe.ref_video_nodes) && recipe.ref_video_nodes.length ? { ref_video_nodes: recipe.ref_video_nodes } : {}),
          ...(recipe.continuity_from ? { continuity_from: recipe.continuity_from } : {}),
          ...(recipe.width ? { width: recipe.width } : {}),
          ...(recipe.height ? { height: recipe.height } : {}),
          ...(recipe.length ? { length: recipe.length } : {}),
          ...(recipe.shot_id ? { shot_id: recipe.shot_id } : {}),
        }
      } else {
        throw HttpError(400, `该节点类型不支持直接生成：${node.kind}`)
      }
      if (!tool) throw HttpError(500, '生成工具未注册（插件未加载生成能力）')
      const result = await tool.execute(args, exec)
      if (result?.ok === false || result?.error) throw HttpError(500, result.error || '生成失败')
      const after = await loadProject(root, sessionId)
      const kfNode = after.nodes.find((n) => n.id === nodeId)
      // 帧节点重抽后：更新 references，并**回写段卡指针**（否则人换个版本，cuts[i].picture 指向旧图）
      if (kfNode) {
        kfNode.params = { ...(kfNode.params || {}) }
        if (keyframeRefs) {
          kfNode.params.meta = { ...(kfNode.params.meta || {}), references: keyframeRefs.references }
          // P1.5：重抽也必须保留视图级 build.inputs（commitRenderProject 先用文件路径写过一次，
          // 这里用语义解析结果覆盖，否则「抽卡」会把视图引用降级成文件路径）。
          kfNode.params.build = {
            ...(kfNode.params.build || { v: 1, at: Date.now() }),
            inputs: inputsFromReferences(after, root, keyframeRefs.references),
          }
        }
        if (kfNode.params?.meta?.role === 'keyframe') syncKeyframePointer(after, root, kfNode)
      }
      if (!Array.isArray(after.audit)) after.audit = []
      after.audit.push({ at: new Date().toISOString(), kind: 'ui-generate', nodeId, op: node.kind, tier: tier || '', result: result?.ok === false ? 'failed' : 'ok' })
      await saveProject(root, sessionId, after)
      sendJson(res, 200, {
        ok: true,
        node: after.nodes.find((n) => n.id === nodeId) || node,
        result,
        ...(keyframeRefs ? { refs: keyframeRefs.refs, references: keyframeRefs.references, warnings: keyframeRefs.warnings } : {}),
      })
      return
    }

    // GET /canvas/node/<id>/refs —— 参考区：当前节点会用什么参考（D10 读）
    if (req.method === 'GET' && action.startsWith('/canvas/node/') && action.endsWith('/refs')) {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const nodeId = decodeURIComponent(action.slice('/canvas/node/'.length, -'/refs'.length))
      const project = await loadProject(root, sessionId)
      const node = project.nodes.find((n) => n.id === nodeId)
      if (!node) throw HttpError(404, 'node not found')
      const lib = loadLibrary(root)
      const recipe = recipeFromNode(node)
      // 只返回该节点**类型**能用的槽位；历史遗留的（例如图片节点上误存的 first_frame_node）
      // 仍然返回，但标 notApplicable —— 让 UI 显示红 chip 并允许删除，而不是藏起来。
      const allowedSlots = refSlotsForKind(node.kind)
      const slots = refSlotsOf(node).map((it) => {
        const described = describeRefForUi(root, project, lib, it)
        return allowedSlots.includes(it.slot) ? described : { ...described, notApplicable: true }
      })
      // <Picture N> 对账：只提示，不改提示词（决策 3）
      const picNums = [...String(node.params?.prompt || '').matchAll(/<Picture\s*(\d+)/gi)].map((m) => Number(m[1]))
      const maxPic = picNums.length ? Math.max(...picNums) : 0
      const picCount = Array.isArray(recipe.ref_nodes) ? recipe.ref_nodes.length : 0
      const pictureWarning = maxPic > picCount
        ? `提示词里引用了 <Picture ${maxPic}>，但当前只有 ${picCount} 张图片参考——重抽前请核对（不会自动改提示词）`
        : ''
      const meta = node.params?.meta || {}
      // 分镜帧：语义来源（角色/场景/道具）。老帧节点还没存过 references 时现场解析一次（只读，不回写），
      // 这样迁移来的节点也能在参考区看到「该吃哪些参考」。
      let kfReferences = meta.references || null
      if (meta.role === 'keyframe' && meta.refSpec && !kfReferences) {
        try { kfReferences = resolveKeyframeRefs(project, root, meta.refSpec).references } catch (e) { kfReferences = null }
      }
      sendJson(res, 200, {
        ok: true, nodeId, kind: node.kind, type: node.params?.type || recipe.type || '',
        allowedSlots, slots, recipe,
        refDirty: Boolean(node.params?.recipeDirty), pictureWarning,
        ...(meta.role === 'keyframe' ? {
          keyframe: { refSpec: meta.refSpec || null, references: kfReferences, segmentId: meta.segmentId || '', cutIndex: meta.cutIndex },
        } : {}),
      })
      return
    }

    // POST /canvas/node/<id>/refs —— 参考区：加/删引用（只写 recipe，不重生成）
    if (req.method === 'POST' && action.startsWith('/canvas/node/') && action.endsWith('/refs')) {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const nodeId = decodeURIComponent(action.slice('/canvas/node/'.length, -'/refs'.length))
      const body = await requestJson(req)
      const project = await loadProject(root, sessionId)
      const node = project.nodes.find((n) => n.id === nodeId)
      if (!node) throw HttpError(404, 'node not found')
      const slot = String(body.slot || '').trim()
      if (!REF_SLOTS.includes(slot)) throw HttpError(400, `不支持的槽位：${slot}（可用：${REF_SLOTS.join(' / ')}）`)
      const actionName = String(body.action || '').trim()
      const recipe = recipeFromNode(node)
      const shape = String(node.params?.type || recipe.type || '')
      const allowedSlots = refSlotsForKind(node.kind)
      if (!allowedSlots.length) {
        throw HttpError(400, `${node.kind} 节点没有参考槽位（参考只属于 image / video 产物）`)
      }
      if (actionName === 'add' && !allowedSlots.includes(slot)) {
        throw HttpError(400, `${node.kind} 节点不能用 ${slot}（可用：${allowedSlots.join(' / ')}）；`
          + '首/末帧、参考视频、参考音频、续接都是视频生成的输入')
      }
      const arraySlots = new Set(['ref_nodes', 'ref_video_nodes', 'audio_ref_nodes'])
      const MAX_SLOT = { ref_nodes: 9, ref_video_nodes: 3, audio_ref_nodes: 3 }
      if (actionName === 'add') {
        const ref = String(body.ref || '').trim()
        if (!ref) throw HttpError(400, '缺 ref')
        const p = parseMediaRef(project, ref, { root })
        if (p.kind === 'invalid') throw HttpError(400, `引用无法解析：${describeRefError(p)}`)
        if (shape === 'i2v' && !['first_frame_node', 'last_frame_node'].includes(slot)) {
          throw HttpError(400, `这是 i2v 节点（首末帧串联），不能用 ${slot}；图片参考只属于 r2v`)
        }
        if (shape === 'r2v' && ['first_frame_node', 'last_frame_node'].includes(slot)) {
          throw HttpError(400, `这是 r2v 节点（参考绑定），不能用 ${slot}；首末帧属于 i2v`)
        }
        if (slot === 'ref_video_nodes' && p.media && mediaExtKind(p.media) !== 'video') throw HttpError(400, '参考视频槽只接受视频')
        if (slot === 'audio_ref_nodes' && ['image'].includes(mediaExtKind(p.media))) throw HttpError(400, '参考音频槽只接受音频/视频')
        if (arraySlots.has(slot)) {
          const cur = Array.isArray(recipe[slot]) ? recipe[slot].slice() : []
          if (cur.length >= (MAX_SLOT[slot] || 3)) throw HttpError(400, `${slot} 最多 ${MAX_SLOT[slot] || 3} 条`)
          cur.push(ref)
          recipe[slot] = cur
        } else {
          if (recipe[slot]) throw HttpError(400, `${slot} 已有引用，请先删除`)
          recipe[slot] = ref
        }
      } else if (actionName === 'remove') {
        if (arraySlots.has(slot)) {
          const cur = Array.isArray(recipe[slot]) ? recipe[slot].slice() : []
          const idx = Number(body.index)
          if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) throw HttpError(400, `索引越界：${body.index}`)
          cur.splice(idx, 1)
          recipe[slot] = cur
        } else {
          recipe[slot] = null
        }
      } else {
        throw HttpError(400, `不支持的 action：${actionName}（add / remove）`)
      }
      node.params = {
        ...(node.params || {}),
        recipe,
        // 顶层镜像（工具与人读都按这几个键）：保持与 recipe 一致
        ref_nodes: Array.isArray(recipe.ref_nodes) ? recipe.ref_nodes : [],
        first_frame_node: recipe.first_frame_node || null,
        last_frame_node: recipe.last_frame_node || null,
        ref_video_nodes: Array.isArray(recipe.ref_video_nodes) ? recipe.ref_video_nodes : [],
        audio_ref_nodes: Array.isArray(recipe.audio_ref_nodes) ? recipe.audio_ref_nodes : [],
        recipeDirty: true,
      }
      if (!recipe.audio_ref_nodes || !recipe.audio_ref_nodes.length) delete node.params.audioRefMeta
      await saveProject(root, sessionId, project)
      const lib = loadLibrary(root)
      sendJson(res, 200, {
        ok: true, nodeId, slots: refSlotsOf(node).map((it) => describeRefForUi(root, project, lib, it)),
        recipe, refDirty: true,
      })
      return
    }

    // POST /canvas/node/<id>/refs-upload —— 参考区「上传文件」：只把媒体落进 canvas/<sid>/，
    // **不建节点**（引用只需要一个工作区路径；建节点会让画布多出垃圾卡）。
    if (req.method === 'POST' && action.startsWith('/canvas/node/') && action.endsWith('/refs-upload')) {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const nodeId = decodeURIComponent(action.slice('/canvas/node/'.length, -'/refs-upload'.length))
      const body = await requestJson(req, 64 * 1024 * 1024)
      const project = await loadProject(root, sessionId)
      if (!project.nodes.some((n) => n.id === nodeId)) throw HttpError(404, 'node not found')
      const parsed = parseDataUrlMedia(body.dataUrl)
      const rel = await persistMedia(root, sessionId, parsed.buffer, 'ref-' + randomUUID() + parsed.ext)
      sendJson(res, 200, { ok: true, media: rel, kind: parsed.kind })
      return
    }

    // POST /canvas/node/<id>/version —— 切抽卡版本（只换 media，不重生成）
    if (req.method === 'POST' && action.startsWith('/canvas/node/') && action.endsWith('/version')) {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const nodeId = decodeURIComponent(action.slice('/canvas/node/'.length, -'/version'.length))
      const body = await requestJson(req)
      const project = await loadProject(root, sessionId)
      const node = project.nodes.find((n) => n.id === nodeId)
      if (!node) throw HttpError(404, 'node not found')
      const versions = Array.isArray(node.params?.versions) ? node.params.versions : []
      const v = Number(body.v)
      const hit = versions.find((x) => Number(x.v) === v)
      if (!hit || !hit.media) throw HttpError(404, `没有这个版本：${body.v}`)
      const abs = join(root, ...String(hit.media).split('/'))
      if (!existsSync(abs)) throw HttpError(404, `该版本的文件不在了：${hit.media}`)
      node.media = String(hit.media)
      node.params = { ...(node.params || {}), currentVersion: v }
      // 版本快照里的 recipe 跟着切回：参考区展示的必须是这一版真正用的参考
      if (hit.recipe && typeof hit.recipe === 'object') node.params.recipe = { ...hit.recipe }
      node.updatedAt = Date.now()
      await saveProject(root, sessionId, project)
      sendJson(res, 200, { ok: true, node })
      return
    }

    // POST /canvas/node/<id>/action —— 画布直接执行 skill 动作（run.type='skill'）
    // character-refs: reroll / select / edit（i2i）。
    if (req.method === 'POST' && action.startsWith('/canvas/node/') && action.endsWith('/action')) {
      const { root, sessionId, workspaceId } = resolveFromQuery(ctx, url)
      const nodeId = decodeURIComponent(action.slice('/canvas/node/'.length, -'/action'.length))
      const body = await requestJson(req)
      const project = await loadProject(root, sessionId)
      const node = project.nodes.find((n) => n.id === nodeId)
      if (!node) throw HttpError(404, 'node not found')
      if (node.params?.meta?.assetType !== 'character-refs') throw HttpError(400, '该节点不是参考图集')
      const skill = String(body.skill || 'character-refs')
      if (skill !== 'character-refs') throw HttpError(400, `不支持的 skill 动作：${skill}`)
      const command = String(body.command || 'reroll')
      const view = String(body.view || '')
      if (!view) throw HttpError(400, '缺少 view')
      const seed = body.seed === '' || body.seed === null || body.seed === undefined ? null : Number(body.seed)
      const assetJson = String(node.params?.meta?.assetJson || '')
      if (!assetJson) throw HttpError(400, '节点缺少 meta.assetJson')
      const skillRoot = process.env.DSH_SKILLS_ROOT || join(homedir(), '.dsh', 'skills')
      const script = join(skillRoot, 'character-refs', 'scripts', 'character-refs.mjs')
      if (!existsSync(script)) throw HttpError(500, `未找到 character-refs 脚本：${script}`)
      const execCtx = { agent: { id: sessionId, session: { id: sessionId, meta: { cwd: root } } } }
      const reqTool = runtime.tools?.comfy_generate_image_request
      const applyTool = runtime.tools?.canvas_apply
      if (!applyTool) throw HttpError(500, 'canvas_apply 未注册')
      const projectReference = async () => {
        const planPath = join(dirname(resolve(root, assetJson)), 'canvas-plan.json')
        const planScript = join(skillRoot, 'character-refs', 'scripts', 'plan.mjs')
        try { execFileSync(process.execPath, [planScript, assetJson, '--out', planPath], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
        catch (e) { throw HttpError(500, `character-refs plan 失败：${e?.stderr || e?.message || e}`) }
        const applied = await applyTool.execute({ sessionId, workspaceId, planPath: relative(root, planPath) }, execCtx)
        if (applied?.ok === false) throw HttpError(500, applied.error || 'canvas_apply 失败')
        const finalProject = await loadProject(root, sessionId)
        return finalProject.nodes.find((n) => n.id === nodeId) || node
      }
      if (command === 'select') {
        const version = Number(body.version)
        if (!Number.isFinite(version)) throw HttpError(400, '选版本需要 version')
        try { execFileSync(process.execPath, [script, 'select', assetJson, view, String(version)], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
        catch (e) { throw HttpError(500, `character-refs select 失败：${e?.stderr || e?.message || e}`) }
        const currentNode = await projectReference()
        sendJson(res, 200, { ok: true, node: currentNode, actionId: body.actionId || '', command, view, version })
        return
      }
      if (!reqTool) throw HttpError(500, 'comfy_generate_image_request 未注册')
      let requestPath = ''
      let finalSeed = Number.isFinite(seed) ? seed : null
      if (command === 'edit') {
        const prompt = String(body.prompt || '').trim()
        if (!prompt) throw HttpError(400, '编辑此图需要 prompt')
        const assetAbs = resolve(root, assetJson)
        const asset = JSON.parse(await readFile(assetAbs, 'utf8'))
        const outfit = asset.outfits?.default || Object.values(asset.outfits || {})[0]
        const spec = outfit?.views?.[view]
        if (!spec) throw HttpError(400, `asset 里没有视图 ${view}`)
        const cur = (spec.versions || []).find((v) => Number(v.v) === Number(spec.current)) || spec.versions.at(-1)
        if (!cur?.file) throw HttpError(400, `视图 ${view} 没有当前图`)
        const refAbs = resolve(dirname(assetAbs), cur.file)
        if (!existsSync(refAbs)) throw HttpError(404, `当前图不存在：${cur.file}`)
        const dims = view === 'face-front' || view === 'face-45' ? [1152, 1440] : (String(view).startsWith('detail') ? [1344, 1344] : [1056, 1584])
        const reqDir = join(dirname(assetAbs), '..', '_requests')
        mkdirSync(reqDir, { recursive: true })
        requestPath = join(reqDir, `edit_${view}_${Date.now()}.json`)
        writeFileSync(requestPath, JSON.stringify({
          schemaVersion: 1, kind: 'image.generate', id: `edit/${view}`, view,
          prompt, negative: cur.negative || '', ratio: view === 'face-front' ? '4:5' : '2:3',
          width: dims[0], height: dims[1], refs: [refAbs], seed: finalSeed,
        }, null, 2))
      } else {
        const genArgs = [script, 'gen', assetJson, view, '--model', 'plugin']
        if (Number.isFinite(seed)) genArgs.push('--seed', String(seed))
        let out = ''
        try { out = execFileSync(process.execPath, genArgs, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
        catch (e) { throw HttpError(500, `character-refs gen 失败：${e?.stderr || e?.message || e}`) }
        const reqMatch = out.match(/请求：(.+?\.json)/)
        if (!reqMatch) throw HttpError(500, `没有拿到请求文件：${out.slice(-500)}`)
        requestPath = reqMatch[1].trim()
      }
      const generated = await reqTool.execute({ request_path: requestPath, title: `${node.title} · ${view}`, group: node.group, sessionId, workspaceId }, execCtx)
      if (generated?.ok === false || generated?.error) throw HttpError(500, generated.error || '生成失败')
      try {
        execFileSync(process.execPath, [script, 'record', assetJson, '--view', view, '--image', generated.absPath, '--model', 'plugin', ...(Number.isFinite(seed) ? ['--seed', String(seed)] : [])], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (e) { throw HttpError(500, `character-refs record 失败：${e?.stderr || e?.message || e}`) }
      const after = await loadProject(root, sessionId)
      after.nodes = after.nodes.filter((n) => n.id !== generated.nodeId)
      await saveProject(root, sessionId, after)
      const currentNode = await projectReference()
      sendJson(res, 200, { ok: true, node: currentNode, actionId: body.actionId || '', command, view, seed, generated })
      return
    }

    // POST /canvas/node/<id>/cut-image —— 主题 cut 抽卡：分镜帧（C：一切一 image 节点）
    //
    // 设计（docs/plans/storyboard-keyframe-shape-plan.md，2026-12-02 拍板 C）：
    //   · 帧是一等图片产物：节点 id 规范 `kf-<段号>-<切序>`，versions/recipe/版本切换全由
    //     `comfy_generate_image(nodeId=…)` 维护（24 版上限）；
    //   · 段卡只留指针：`cuts[i].picture` + `cuts[i].keyframeId`（画布 data 与 JSON 双写；
    //     values.cuts 是投影快照，同步一份避免长期分叉）；
    //   · **不删节点、不删文件**：产物即节点，重抽 = 同节点追加版本。
    if (req.method === 'POST' && action.startsWith('/canvas/node/') && action.endsWith('/cut-image')) {
      const { root, sessionId, workspaceId } = resolveFromQuery(ctx, url)
      const nodeId = decodeURIComponent(action.slice('/canvas/node/'.length, -'/cut-image'.length))
      const body = await requestJson(req)
      const targetPath = String(body.targetPath || '').trim()
      const cutMatch = targetPath.match(/^cuts\.(\d+)\.picture$/)
      if (!cutMatch) throw HttpError(400, `targetPath 必须是 cuts.<i>.picture（当前：${targetPath || '(空)'}）`)
      const cutIndex = Number(cutMatch[1])
      const execCtx = { agent: { id: sessionId, session: { id: sessionId, meta: { cwd: root } } } }
      const result = await runKeyframeGenerate(ctx, {
        segment_node_id: nodeId,
        cut_index: cutIndex,
        ...(String(body.prompt || '').trim() ? { prompt: String(body.prompt) } : {}),
        ...(Array.isArray(body.refs) ? { refs: body.refs.map(String).filter(Boolean) } : {}),
        sessionId,
        workspaceId,
      }, execCtx, runtime.tools?.comfy_generate_image)
      if (result?.ok === false) throw HttpError(500, result.error || '生成失败')
      sendJson(res, 200, result)
      return
    }

    // POST /canvas/group
    if (req.method === 'POST' && action === '/canvas/group') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      const group = typeof body.group === 'string' ? body.group : ''
      const ids = Array.isArray(body.nodeIds) ? body.nodeIds : []
      const project = await loadProject(root, sessionId)
      for (const n of project.nodes) if (ids.includes(n.id)) n.group = group
      await saveProject(root, sessionId, project)
      sendJson(res, 200, { ok: true })
      return
    }

    // POST /canvas/reorder
    if (req.method === 'POST' && action === '/canvas/reorder') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      const ids = Array.isArray(body.nodeIds) ? body.nodeIds : []
      const project = await loadProject(root, sessionId)
      const byId = new Map(project.nodes.map((n) => [n.id, n]))
      const ordered = []
      for (const id of ids) { const n = byId.get(id); if (n) { ordered.push(n); byId.delete(id) } }
      for (const n of project.nodes) if (byId.has(n.id)) ordered.push(n)
      ordered.forEach((n, i) => { n.order = i })
      project.nodes = ordered
      await saveProject(root, sessionId, project)
      sendJson(res, 200, { ok: true })
      return
    }

    // DELETE /canvas/node?id=
    if (req.method === 'DELETE' && action === '/canvas/node') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const id = url.searchParams.get('id')?.trim()
      if (!id) throw HttpError(400, 'id required')
      const project = await loadProject(root, sessionId)
      const target = project.nodes.find((n) => n.id === id)
      if (target?.params?.configCard) throw HttpError(400, '配置卡不能删除：请在画布「⚙ 配置」里改（改配置会同步更新本卡）')
      const removed = project.nodes.filter((n) => n.id === id)
      project.nodes = project.nodes.filter((n) => n.id !== id)
      await saveProject(root, sessionId, project)
      // 同步清理被删节点的媒体文件（参考图/首末帧等手动上传节点），避免画布残留孤儿文件
      const mediaBase = join(root, CANVAS_DIR) + '/'
      for (const n of removed) {
        if (!n.media) continue
        try {
          const abs = join(root, ...String(n.media).split('/'))
          if (abs.startsWith(mediaBase) && existsSync(abs)) await unlink(abs)
        } catch (e) {
          console.warn('[dsh-short-video-studio] 节点媒体文件清理失败:', n.id, e?.message || e)
        }
      }
      sendJson(res, 200, { ok: true })
      return
    }

    // GET /assets（资产库列表；老记录没有 kind 字段，这里补齐后再给前端）
    if (req.method === 'GET' && action === '/assets') {
      const { root } = resolveFromQuery(ctx, url)
      const lib = loadLibrary(root)
      // displayName / displayState 是给 UI 与 Agent 看的可读字段（老记录缺字段时从 id 兜底解析）
      const assets = Object.values(lib.assets).map((a) => ({
        ...a, kind: assetKind(a), displayName: assetDisplayName(a), displayState: assetDisplayState(a),
      }))
      sendJson(res, 200, { ok: true, assets })
      return
    }

    // POST /assets（把画布节点一键入库：图片/视频拷文件，text/table 存正文）
    if (req.method === 'POST' && action === '/assets') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      const project = await loadProject(root, sessionId)
      const n = project.nodes.find((x) => x.id === body.nodeId)
      if (!n) throw HttpError(404, '画布节点不存在: ' + (body.nodeId || '(空)'))

      const kind = NODE_KINDS[n.kind]
      if (!kind) throw HttpError(400, `该节点类型不可入库（${n.kind || '未知'}）：只有 image / video / text / table 可以`)
      const allowed = assetTypesForKind(kind)
      const type = body.type || allowed[0]
      if (!allowed.includes(type)) {
        throw HttpError(400, `载体为 ${kind} 的节点只能用这些资产类型：${allowed.join(' / ')}`)
      }

      // 显示名是自由文本（不再是 id 的一部分）；没填就用节点标题 slug 一版兜底
      let name = normalizeDisplayName(body.name)
      if (!name) name = normalizeDisplayName(slugifyName(n.title || ''))
      if (!name) throw HttpError(400, '请提供显示名（支持中文 / 英文 / 拼音，如 小狐狸 / luna）')

      let srcAbs = null
      if (kind === 'text') {
        if (!n.content) throw HttpError(400, '节点没有文本内容')
      } else {
        if (!n.media) throw HttpError(400, '节点无媒体文件')
        srcAbs = join(root, ...String(n.media).split('/'))
        if (!existsSync(srcAbs)) throw HttpError(404, '媒体文件不存在')
      }

      const lib = loadLibrary(root)
      // 唯一性只看「类型 + 显示名」（state 不参与）：同名即更新同一资产，沿用旧 id、保留 createdAt。
      // 这样重出角色卡后再入库仍是同一个引用；没有命中才新建随机 id。
      // UI 入库表单不填 state，所以同名更新时保留原资产的状态，不要被默认值冲掉。
      const existingId = findAssetByLabel(lib, type, name)
      const state = normalizeDisplayName(body.state)
        || (existingId ? assetDisplayState(lib.assets[existingId]) : 'default')
      // registerAsset 抛的是普通 Error（纯模块，不依赖 HttpError），转成 400 给出原因分类。
      let rec
      try {
        const id = existingId || newAssetId(lib, type)
        const meta = { sourceSession: sessionId, sourceNode: n.id }
        if (n.params?.seed !== undefined && n.params?.seed !== null) meta.seed = n.params.seed
        if (n.params?.prompt) meta.prompt = n.params.prompt
        // 角色卡双版本：把配对元数据带进资产库，跨会话显式 ref_variant 才能换到同角色目标版本
        if (n.params?.character) meta.character = String(n.params.character)
        if (n.params?.cardVariant === 'single' || n.params?.cardVariant === 'three') meta.cardVariant = n.params.cardVariant
        if (body.tags) meta.tags = body.tags
        if (body.speaksOnScreen !== undefined) meta.speaksOnScreen = Boolean(body.speaksOnScreen)

        rec = registerAsset(root, lib, {
          id, type, name, state, srcAbsPath: srcAbs, meta,
          text: kind === 'text' ? n.content : undefined,
          title: n.title,
          nodeKind: n.kind,
        })
      } catch (e) {
        throw HttpError(400, e?.message || String(e))
      }
      sendJson(res, 200, { ok: true, id: rec.id, kind: rec.kind })
      return
    }

    // DELETE /assets?id=xxx（从库里删除；它留下的文件在没有别的记录引用时一并清理）
    if (req.method === 'DELETE' && action === '/assets') {
      const { root } = resolveFromQuery(ctx, url)
      const id = (url.searchParams.get('id') || '').trim()
      if (!id) throw HttpError(400, 'id 必填（如 character:luna）')
      const lib = loadLibrary(root)
      const r = removeAsset(root, lib, id)
      if (!r.removed) throw HttpError(404, '资产不存在: ' + id)
      sendJson(res, 200, { ok: true, id: r.id, fileDeleted: r.fileDeleted })
      return
    }

    // POST /assets/rename（重命名：只改显示名，id 与所有引用不变；state 仅作 API 兼容）
    if (req.method === 'POST' && action === '/assets/rename') {
      const { root } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      const rawId = typeof body.id === 'string' ? body.id.trim() : ''
      if (!rawId) throw HttpError(400, 'id 必填')
      const lib = loadLibrary(root)
      let r
      try {
        r = renameAsset(root, lib, rawId, {
          name: typeof body.name === 'string' ? body.name : undefined,
          state: typeof body.state === 'string' ? body.state : undefined,
        })
      } catch (e) {
        const status = e?.code === 'ASSET_NOT_FOUND' ? 404 : e?.code === 'ASSET_EXISTS' ? 409 : 400
        throw HttpError(status, e?.message || String(e))
      }
      sendJson(res, 200, { ok: true, ...r })
      return
    }

    // POST /canvas/upload（画布手动添加资产：本地图片 → 资产卡；JSON 带 base64 dataURL）
    if (req.method === 'POST' && action === '/canvas/upload') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req, 64 * 1024 * 1024)
      const files = Array.isArray(body.files) ? body.files.slice(0, UPLOAD_MAX_FILES) : []
      if (!files.length) throw HttpError(400, 'files 为空（最多 ' + UPLOAD_MAX_FILES + ' 个媒体文件）')
      const group = typeof body.group === 'string' && body.group.trim() ? body.group.trim() : DEFAULT_GROUP
      const added = []
      const errors = []
      for (const f of files) {
        try {
          const node = await importManualImage(root, sessionId, f, group)
          added.push({ id: node.id, title: node.title, media: node.media })
        } catch (error) {
          errors.push({ filename: (f && f.filename) || '', message: error?.message || String(error) })
        }
      }
      if (!added.length) throw HttpError(400, '没有可用媒体：' + errors.map((e) => e.message).join('；'))
      sendJson(res, 200, { ok: true, added, errors })
      return
    }

    // POST /assets/to-canvas（把资产库中的资产物化到当前画布，带缩略图取用）
    if (req.method === 'POST' && action === '/assets/to-canvas') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      if (!body.id || typeof body.id !== 'string') throw HttpError(400, 'id 必填（如 character:luna）')
      const node = await copyAssetToCanvas(root, sessionId, body.id, {
        title: typeof body.title === 'string' ? body.title : undefined,
        group: typeof body.group === 'string' ? body.group : undefined,
        nodeId: typeof body.nodeId === 'string' ? body.nodeId : undefined,
      })
      sendJson(res, 200, { ok: true, nodeId: node.id, media: node.media, title: node.title })
      return
    }

    // POST /canvas/node/replace-image（画布卡「编辑 → 本地上传替换图片」）
    if (req.method === 'POST' && action === '/canvas/node/replace-image') {
      const { root, sessionId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req, 64 * 1024 * 1024)
      if (!body.nodeId) throw HttpError(400, 'nodeId 必填')
      const r = await replaceNodeImage(root, sessionId, body.nodeId, { filename: body.filename, dataUrl: body.dataUrl })
      sendJson(res, 200, { ok: true, nodeId: r.node.id, media: r.node.media, prevAssetId: r.prevAssetId || '', assetIdCleared: r.assetIdCleared })
      return
    }

    // POST /generate/image
    if (req.method === 'POST' && action === '/generate/image') {
      const { root, sessionId, workspaceId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      // HTTP 入口不走 tools/pre-execute：用同一份 configIssuesFor 规则兜底。
      const gateIssues = configIssuesFor(await loadProject(root, sessionId), 'image', body)
      if (gateIssues.length) throw HttpError(403, '配置门未通过：' + gateIssues.join('；'))
      const r = await runRender(ctx, { ...body, capability: 'image.text2image', sessionId, workspaceId, exec: null })
      sendJson(res, 200, r)
      return
    }

    // POST /generate/video
    if (req.method === 'POST' && action === '/generate/video') {
      const { root, sessionId, workspaceId } = resolveFromQuery(ctx, url)
      const body = await requestJson(req)
      const capability = body.type ? VIDEO_SHAPES[body.type]?.capability : null
      if (!capability) throw HttpError(400, `type 必须显式声明且合法（${Object.keys(VIDEO_SHAPES).join(' / ')}）`)
      const gateIssues = configIssuesFor(await loadProject(root, sessionId), 'video', body)
      if (gateIssues.length) throw HttpError(403, '配置门未通过：' + gateIssues.join('；'))
      const r = await runRender(ctx, { ...body, capability, sessionId, workspaceId, exec: null })
      sendJson(res, 200, r)
      return
    }

    throw HttpError(404, 'unknown canvas api route: ' + action)
  }

  // 媒体伺服（token 走 query，便于 <img>/<video> 直接加载）
  // 两种来源：path=canvas/<sessionId>/…（画布媒体）；asset=<id>（跨会话资产库图，供缩略图预览）
  async function handleMedia(ctx, res, url) {
    if (url.searchParams.get('token') !== runtime.token) throw HttpError(403, 'unauthorized')
    const { root, sessionId, workspaceId } = resolveFromQuery(ctx, url)
    const assetId = url.searchParams.get('asset')?.trim()
    // ?ref= 走统一引用方言（节点#字段 / 资产 / 工作区文件）：参考区缩略图用。
    // 放在 path 之前——引用可能是文件路径，但解析和越界校验都交给 parseMediaRef 一份实现。
    const refParam = url.searchParams.get('ref')?.trim()
    let target
    if (assetId) {
      const lib = loadLibrary(root)
      // 用 resolveAssetPath（任意 kind）而不是 resolveAssetImagePath：
      // 视频资产走 <video src="/media?asset=clip:xxx">，只认图片会让它 404。
      const abs = resolveAssetPath(root, lib, canonicalAssetId(assetId))
      if (!abs) throw HttpError(404, 'asset file not found: ' + assetId)
      target = abs
    } else if (refParam) {
      const project = await loadProject(root, sessionId)
      const p = parseMediaRef(project, refParam, { root })
      if (p.kind === 'asset') {
        const abs = resolveAssetPath(root, loadLibrary(root), p.assetId)
        if (!abs) throw HttpError(404, 'asset file not found: ' + p.assetId)
        target = abs
      } else if (p.media) {
        target = resolve(root, ...String(p.media).split('/'))
        if (!inside(root, target)) throw HttpError(403, 'ref escapes workspace')
      } else {
        throw HttpError(404, `ref not resolvable: ${p.reason || refParam}`)
      }
    } else {
      const path = url.searchParams.get('path')?.trim()
      if (!path) throw HttpError(400, 'path required')
      const rel = safeRelative(path, CANVAS_DIR)
      target = resolve(root, rel)
      if (!inside(root, target)) throw HttpError(403, 'path escapes workspace')
    }
    const canonical = await realpath(target).catch((e) => { if (errorCode(e) === 'ENOENT') throw HttpError(404, 'media not found'); throw e })
    if (!inside(root, canonical)) throw HttpError(403, 'symlink escapes workspace')
    const info = await stat(canonical)
    if (!info.isFile()) throw HttpError(400, 'not a file')

    // 画布 iframe 里的报告 HTML：相对图片路径在 `/api/` base 下会 404。
    // 只有 `inline=1`（画布内嵌专用）才读出来重写成 `/api/media?ref=…`；下载/打印走原文件。
    const ext = extname(canonical).toLowerCase()
    if ((ext === '.html' || ext === '.htm') && url.searchParams.get('inline')) {
      const baseRel = url.searchParams.get('base')?.trim() || ''
      const makeUrl = (rel) => {
        const q = new URLSearchParams({
          token: runtime.token,
          sessionId,
          workspaceId: workspaceId || '',
          ref: rel,
        })
        return `${ROUTE_ROOT}/api/media?${q.toString()}`
      }
      const out = rewriteReportAssets(await readFile(canonical, 'utf8'), { root, baseRel, makeUrl })
      const buf = Buffer.from(out, 'utf8')
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': buf.length,
        'cache-control': 'no-store',
      })
      res.end(buf)
      return
    }

    res.writeHead(200, { 'content-type': contentType(canonical), 'content-length': info.size, 'cache-control': 'no-store' })
    createReadStream(canonical).pipe(res)
  }

  // skill 主题静态资源（CSS/JS/JSON）；限定在 skills/<skill>/ 内
  async function handleThemeAsset(res, url) {
    const rel = url.pathname.slice((ROUTE_ROOT + '/skill-theme/').length)
    const segs = rel.split('/').filter(Boolean).map(decodeURIComponent)
    if (segs.length < 2) throw HttpError(400, 'theme asset path required')
    const [skill, ...rest] = segs
    if (!/^[a-z0-9-]+$/.test(skill)) throw HttpError(400, 'bad skill')
    const skillsRoot = process.env.DSH_SKILLS_ROOT || join(homedir(), '.dsh', 'skills')
    const base = resolve(skillsRoot, skill)
    const file = resolve(base, ...rest)
    if (!inside(base, file)) throw HttpError(403, 'theme asset escape')
    if (!/\.(css|js|json)$/i.test(file)) throw HttpError(403, 'theme asset extension not allowed')
    const info = await stat(file).catch((e) => { if (errorCode(e) === 'ENOENT') throw HttpError(404, 'theme asset not found'); throw e })
    if (!info.isFile()) throw HttpError(404, 'theme asset not found')
    res.writeHead(200, { 'content-type': contentType(file), 'content-length': info.size, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' })
    createReadStream(file).pipe(res)
  }

  // 静态 studio
  async function handleStatic(res, url) {
    let requested = url.pathname.slice(ROUTE_ROOT.length).replace(/^\/+/, '')
    if (requested === '') requested = 'index.html'
    const file = resolve(runtime.studioRoot, requested)
    if (!inside(runtime.studioRoot, file)) throw HttpError(403, 'asset path escape')
    const info = await stat(file).catch((e) => { if (errorCode(e) === 'ENOENT') throw HttpError(404, 'studio asset not found'); throw e })
    if (!info.isFile()) throw HttpError(404, 'studio asset not found')
    if (basename(file) === 'index.html') {
      const html = (await readFile(file, 'utf8')).replace('__DSH_SVS_TOKEN_VALUE__', runtime.token)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.end(html)
      return
    }
    // 开发期反复改 app.js/app.css，用 no-cache 让浏览器每次重验，避免旧代码被 immutable 永久缓存
    res.writeHead(200, { 'content-type': contentType(file), 'content-length': info.size, 'cache-control': 'no-cache' })
    createReadStream(file).pipe(res)
  }

  return { apiPrefix, handleApi, handleMedia, handleStatic, handleThemeAsset }
}

function requireToken(req, runtime) {
  if (req.headers['x-dsh-svs-token'] !== runtime.token) throw HttpError(403, 'unauthorized')
}

// ---------------------------------------------------------------------------
// systemPrompt 段
// ---------------------------------------------------------------------------

const GUIDANCE = `本机已安装 dsh-short-video-studio 插件（短剧/动画画布工作室）。它给每个会话提供一个「画布」视图 tab，并把生成请求经「能力注册表」派发到本地 ComfyUI（http://localhost:8188）执行。用户提到「画布/短剧/动画短片/故事转视频/卡通短片」时即指本插件。

## 基本约定
- **只表达能力与内容，不写死模型/档位/工作流**：capability（image.text2image / video.reference2video / ...）由注册表按**项目配置**解析到具体实现；实现可随时增删替换。勿在 prompt、流程或对话里出现工作流 id 或模型名；换实现是配置面的事（设置页）。**档位不是能力参数**：项目配置 \`image.tier\` / \`video.tier\`（默认都是 balanced）在生成前一次定好，工具不接受 tier；要换档用 \`canvas_set_state(videoTier=… / image.tier=…)\` 改项目配置。
- **耐用产物必须落画布**：简报/大纲/角色卡/场景卡/镜头表/分镜/片段都要写成画布节点，不要只留在对话里。
- **角色卡形态由出卡流程决定**：three（16:9 三视图横排，正/侧/背）或 single（一图一人正面全身，比例/面积自由），由 \`character-refs\` 自己的流程选；**不再强制两版、不再用 image_crop 裁单视图**，需要另一版时用 i2i（ref_nodes=[已有卡]）派生。\`ref_variant\` / \`characterCardVariant\` 已在 v1.23 废弃：视频参考图**原样使用**，不再按版本换卡。成片自检发现多角色副本 / 版面投影 / 环境材质被替换时，改参考图（换单视图卡或换分镜帧）后重渲本镜。
- **分辨率（图片契约 v2）**：图片按**目标面积**反解——面积守恒，长边 = snap32(√(面积 × 画幅比))，另一边 = snap32(长边 / 画幅比)，支持 16:9 / 9:16 / 1:1 等任意比例。项目配置的 \`image.tier\` 只给**默认目标面积**（如 fast/balanced/quality = 4/8/16MP 级，以 comfy_list_workflows 为准）；单次可用 area（MP，float）或 long_side（px）覆盖，项目可用 canvas_set_state(image={canvas:'follow-tier'|'area:<px>'|'longSide:<px>'}) 固定（旧 imageCanvas= 仍兼容）。**显式 width/height 优先级最高**（只传一边时另一边按画布比例补出来）。width/height、area、long_side 三类**互斥**（同时给报 size-args-conflict）。**推导尺寸**会被实现的原生面积区间（native.minArea/maxArea）夹取（超上限按 32 步降、低于下限按 32 步升，单边≤16384），每次夹取都进 warnings；**显式 width/height 不夹取**，超区间只 warning——**照实回报**。policy=follow-input 的 i2i 实现输出跟随参考图，area/long_side 不生效（会 warning）。**视频仍按项目视频档位的长边推导**（832/1344/1344，模型网格 + 续接约束，本期不动）。**例外**：若该档解析到的实现**锁定了自己的原生分辨率**（放大类），则显式宽高与画布比例都不生效（交付尺寸由该实现决定，通常大于采样尺寸），工具会返回 warning——**别声称用了请求的尺寸**。
- **视频工作流是 AV 模型**：默认带声音，且支持画面内原生字幕——把字幕要求写进 video prompt 末尾即可，无需后期叠加。
- **失败不要重复提交未改动的同一请求**：先改锚点/缩时长/换项目档位/简化动作再重试。

## 工具契约
- comfy_list_workflows()：列出**能力 → 档位 → 实现**（可用性、交付尺寸、实测耗时）与**当前项目档位会落到哪个实现**。**只读诊断**：档位由项目配置决定，这里不是让你逐次选档。**不要**向用户或流程暴露具体工作流 id——实现是配置面的事（诊断字段仅供排障）。
- comfy_render(capability, prompt?, prompt_node?, persist_prompt?, width?, height?, area?, long_side?, length?, duration?, lyrics?, cfg?, seed?, steps?, guidance?, count?, ref_nodes?, audio_ref_nodes?, first_frame_node?, last_frame_node?, continuity_from?, title?, group?, nodeId?)：通用渲染入口（模型/实现无关）。capability ∈ image.text2image / image.image2image / video.reference2video / video.image2video / audio.music / ...；audio.music 用 duration（秒）而不是 length（帧）；**实现由配置解析**（设置页的档位选择 / cfg.preferred 家族 / cfg.pins），**档位取项目配置**（image.tier / video.tier）。**不接受 tier / workflow=**——传了会被忽略（tier）或报错（workflow）。
- comfy_generate_image_request(request_path, title?, group?)：消费 character-refs 的 _requests/*.json，用插件图片能力出图（refs 按工作区文件上传）；出图后用 character-refs record 登记回 asset.json。
- comfy_generate_image(prompt, width?, height?, area?, long_side?, seed?, steps?, guidance?, count?, ref_nodes?, character?, card_variant?, asset_kind?, paired_node_id?, title?, group?, nodeId?)：图片别名（档位取项目 image.tier）——**不传 ref_nodes = 文生图（= comfy_render capability=image.text2image）；传 ref_nodes（画布图片节点 id 或资产 id，口径同 comfy_render）= 图生图（capability=image.image2image）**。写入画布，返回节点 id + 媒体相对路径。角色卡/场景卡/铅笔分镜用它；**要更快的抽卡就改项目 image.tier（非破坏），不要在调用里传 tier**。角色卡按 STEP 0 只出一版；需要另一版用 i2i 派生并传 paired_node_id 建立配对。**asset_kind=none 声明非契约产物（美术方向卡等）：不进批准账本、不受资产批准门约束、不入库**。**分镜段的关键帧不要用它**——那要走 canvas_generate_keyframe，否则图只是独立 image 节点、不写回段卡 cuts[i].picture。
- canvas_generate_keyframe(segment_node_id? | segment_id?, cut_index, prompt?, refs?)：**分镜段的关键帧只走这里**——用 cut 的 frame + 语义参考（角色图集视图 / 场景图 / 道具图）出图，写 canonical \`kf-<段号>-<切序>\` 节点，并**回写段卡 \`cuts[i].picture\` + \`keyframeId\`**（画布 data 与 storyboard.json 双写）。\`comfy_generate_image\` 手工出的图只是独立 image 节点，**不会回写指针**，下游视频计划按 \`kf-…\` 取参考时会取不到。段号（E01-01）与段卡节点 id 二选一。
- comfy_generate_video(prompt?, prompt_node?, type, persist_prompt?, ref_nodes?, audio_ref_nodes?, first_frame_node?, last_frame_node?, continuity_from?, width?, height?, length?, seed?, steps?, title?, group?, nodeId?)：（档位取项目 video.tier）单镜头视频别名。**type 必填**（type=形状=条件路径，不再由「传没传首帧」隐式推断）：
  - prompt 与 prompt_node 二选一：**提示词不分档**，prompt_node 的正文就是提示词；不传 prompt_node 时传 prompt 即可，工具会自动把本次 prompt 持久化进该镜头的提示词节点（可用 persist_prompt=false 关闭），返回 promptNodeId。
  - type=r2v（参考绑定）：用 ref_nodes=[角色卡, 场景卡, 分镜帧] 绑定身份/环境；**参考图原样使用**（ref_variant 已废弃，v1.23）。**不许传** first_frame_node/last_frame_node（直接报错）；不传 ref_nodes 仍可跑（纯文本生成）但会给警告。
  - type=i2v（首/末帧串联）：必须传 first_frame_node（可选 last_frame_node）；**不许传** ref_nodes（身份由首帧继承）。
  - audio_ref_nodes（参考音频，仅 r2v）：≤3 段，每段 2–15s、总 ≤15s、单文件 ≤15MB；传画布音频节点 / 画布视频节点（取音轨）/ voice:（音频资产）/ clip:（视频资产）。**必须同时传 ref_nodes**（官方要求音频伴随视觉输入）。传了它 prompt 里要写 「<Audio 1> is the voice-timbre reference for <Subject 1> (S1).」+「<Audio 1>: reference - …」，否则会给「参考可能只被当环境音」警告。项目档位=fast 时是 4 步 turbo，官方说明会削弱参考/音频强度；要稳声线就把项目 video.tier 改成 balanced/quality。2K/hires 实现暂不支持（显式报 audio-ref-unsupported）。
  - 形状与「续接」正交：continuity_from=上一镜画布视频节点 id → **链式续接**（消费上一镜的服务端 latent：画面逐帧钉住它的结尾、音频从接缝继续，实测接缝画面差 2.6–7.0 vs 无续接对照 32–68）。**跨形状续接允许**（上一镜 r2v、本镜 i2v + continuity_from），两种形状都有支持续接的实现，用「comfy_list_workflows」查当前哪些可用。注意续接要求**选中的实现支持续接**（不支持时报「上一镜没有链式序号」，意思是上一镜用的实现不支持）。length 是**交付帧数**（续接实现会自己多采、裁掉继承帧，你按交付时长填即可）。mode=quality(成片)/fast(调试快)。**分辨率由画布 aspectRatio 推导（支持 16:9/9:16/1:1 等任意比例），显式传 width/height 可覆盖**。length 为 24fps 帧数（124≈5s）。
- comfy_generate_music(prompt, duration?, lyrics?, seed?, steps?, cfg?, title?, group?, nodeId?)：用注册表解析的 audio.music 实现生成 BGM（当前 = 本地 MiniMax Music 3）。duration 为秒（1–360，缺省 30）；纯器乐在 prompt 写 instrumental / no vocals 且 lyrics 留空；产物是画布音频节点（44.1kHz 立体声）。触发词：BGM/配乐/背景音乐。
- extract_frame(video_node, frame_index?, title?, group?, nodeId?)：从画布视频节点抽一帧存为图片节点（frame_index 负数从末尾数，-1=末帧默认，0=首帧）。抽出的图片节点可直接作 first_frame_node / last_frame_node。
- image_crop(image_node, panel?, panels?, x?, y?, width?, height?, character?, card_variant?, paired_node_id?, title?, group?, nodeId?)：**纯像素裁切**（不重绘、不采样、无提示词），从画布图片节点或图片资产裁出一块，写成新的图片节点。默认按面板均分：panels=3 + panel=0 ⇒ 三视图的左侧正面格（角色卡「单视图」就是这么来的）。裁切矩形自动夹进源图边界；角色卡元数据（character / card_variant / paired_node_id）与 comfy_generate_image 同一套键、双向配对。
- extract_audio(video_node, title?, group?, nodeId?)：从画布视频节点抽音轨存为音频节点（可作 audio_ref_nodes 的声线参考）。有 ffmpeg 走 ffmpeg，否则走 ComfyUI LoadVideo→GetVideoComponents→SaveAudio。
- canvas_record_check(nodeId, verdict: pass|fail, frames?, checks?, notes?)：记录某镜头的自检结论（写 params.selfCheck）。**逐镜自检门的放行凭据**：视频产物渲完默认「待自检」，必须 extract_frame 抽帧核对 + canvas_record_check(verdict="pass") 后才允许生成下一镜；pass 必须至少有一张抽帧证据（extract_frame 产物）。**checks 把门 3 六项 + 跨镜空间对账落成结构化结论**：plan / character / lipsync / subtitle / contamination / audio / style / space → pass|fail|na（audio 由人工听核写 na；silent 镜 lipsync/subtitle 可 na；space 在 spaceGate 开启后对同场景接/硬切镜必填，na 须在 notes 写 UNEVIDENCED）；verdict=pass 时任何 fail 会被拒绝。重渲同一 nodeId 不受限；video_concat / video_upscale 是后处理，不受此门约束。
- canvas_approve(target: assets|shotTable|storyboard|blockout|clips, nodeIds?, nodeId?, askId?, unattended?, note?)：记录**用户已人工批准**某阶段产物（写 project.approvals），是创作批准门的放行凭据。assets=角色卡/场景卡/道具卡锁定（每张/每组一次，**合并写**，不会覆盖其他已批准的卡）；shotTable=七列镜头表批准（先跑 STEP 5.5 并在表顶写「shot-table self-check: passed」）；storyboard=分镜批准；blockout=白模批准；clips=门 3 片段批准（per-shot 逐镜 / batch 批量，节点须已 canvas_record_check pass，**合并写**）。**必须先真的问过人**：插件在 ask_user_question 有答案后把它记进问询账本，canvas_approve 自动绑定「主体匹配 + 答复为锁定/批准 + 晚于产物创建」的最近一条；没有这样的确认会拒绝并说清原因（没问过人 / 问了没答 / 答的不是批准 / 确认早于这一版）。**禁止自批**：无人值守必须显式传 unattended:true（账本记 autoApproved，audit:session --strict 判红）。未调用时：生成新卡、写七列镜头表、生成 Sxx 视频、video_concat 都会被 pre-execute 门 deny。批准按配置 breakingRev 失效；重出卡/改表/改分镜/重渲片段会失效对应批准。
- video_interpolate(video_node, target_fps?, multiplier?)：把画布上一个已生成的片段补帧到更高帧率（48/60fps），时长与音轨不变。整数倍（48/72/96）纯 ComfyUI；非整数倍（60/30）先出整数倍母版再由 ffmpeg 抽取（需本机 ffmpeg）。**逐镜补、不要对成片补**（硬切处会生成两场之间的形变帧）；成片里混不同帧率会被 video_concat 直接拒绝。
- video_refine(video_node, target?, fit?, strategy?, prompt?, handoff?, target_width?, chunk_frames?)：**精修唯一入口**（超分/重画统一）。target = 720p / 1080p / 1440p / 2k / 4k / "1920x1080" / "2x"；fit = keep（缺省，保比例：1.75:1 源 1080p ⇒ **1920×1088**）/ cover（精确框 **1920×1080**，居中裁 8 px）；strategy = preserve（缺省，只放大、不改内容）/ regenerate（**会重画**：需 prompt、源片 24fps + 121–362 帧、handoff=auto|latent|video）。实现由配置决定——**同一个调用换清单不改语义**；项目配置 \`video.delivery\` 可作为缺省目标。旧 video_upscale / video_regenerate 是别名（保留参数与输出形状一个 minor 版本）。
- video_concat(nodes[], allowStale?, allowMixed?, allowUnrefined?, conform?, title?, group?, nodeId?)：把画布上的多个视频节点按给定顺序拼接成完整成片（含音轨），产物写回画布。后端自动选择：有 ffmpeg 走 ffmpeg（零重编码），否则走 ComfyUI 纯节点链路。**拼接会校验项目配置**：混档（R15）与 \`video.delivery\` 未落实（R16）默认拒绝，确认接受混版才传 allowMixed/allowUnrefined。拼接本身只做硬切；跨场景过渡应由「转场镜」承担（extract_frame 抽前一镜末帧 + 后一镜首帧 → comfy_generate_video 首末帧生成一个短过渡镜，当普通片段参与拼接）。
- **加载 skill 后先看它有没有 \`gates.json\`**：技能目录下若有这个文件，说明它声明了自己要用插件的哪些门（\`{ gates: { <门id>: { on, ... } }, reason }\`）。**立刻**用 \`canvas_set_state(gatesFromSkill='<skill 名>')\` 采纳，再开始干活；采纳后首个生成会被拒一次，按提示先问用户、再 \`canvas_set_state(gatesConfirmed=true)\`。不采纳 = 只有能力契约门（v1.21 起片型 flow 已删除；插件不会自己去读 skill 目录里的文件）。
- canvas_put(nodes: [{kind, title, content|path, group, meta, depends_on, ...}]) / canvas_get_node / canvas_list_nodes / canvas_get / canvas_pull / canvas_get_state / canvas_set_state：读写画布与项目设置。**v1.23 配置形状**：\`aspectRatio\`（跨域画幅）/ \`image:{tier,canvas}\` / \`video:{tier,delivery,subtitles,promptContract}\` / \`gates\`（门声明 + \`gates.storyboard.mode\`）/ \`groupOrder\`；旧平铺键（videoTier / imageTier / imageCanvas / delivery / subtitles / promptContract / storyboardMode）仍兼容并给 warning。所有耐用产物都要落到画布。
- **项目配置卡（STEP 0 的结构化真相源）**：canvas_set_state 一次写全后，插件自动建/更新画布「项目配置」卡（group=项目配置，含 rev 与来源）。用户可在画布「⚙ 配置」里改；改完后续生成按新配置走。**生成前有配置门**：未建卡时首次生成会被拒一次（先 canvas_set_state 建卡）、显式 width/height 与画幅不一致、blockout3d 下先写镜头表（跳过 STEP 3.8）都会被 deny。**档位是项目属性**：改 \`image.tier\` / \`video.tier\` 不失效已有批准；分镜模式在门域（写在配置卡的门区块，\`canvas_set_state(storyboardMode=…)\` 是用户覆盖入口）。不要用 canvas_put 直接改配置卡（会被拒绝）。
- canvas_get_prompt(nodeId)：读提示词文本节点的正文（正文就是提示词，不分档）。提示词默认存在产物节点上（见「提示词归属」）；要写文本节点用 canvas_put({kind:'text'})，或在生成时传 prompt_node / persist_prompt:true 让工具写。
- **分组是自由字符串**：group 由流程 skill 自行定义，插件不预设任何片型词汇（缺省 ungrouped）。用 canvas_set_state(groupOrder=[...]) 一次性声明分组展示顺序，画布即按此顺序渲染；未列出的分组排在其后、按首次出现顺序。
- asset_list(type?, query?)：列出跨会话资产库中已入库的素材（角色卡/场景卡/风格锚点/视频片段/文本，返回稳定资产 id：新入库形如 character:<16 位 hex>，老资产可能是 character:luna）。
- asset_to_canvas(id, title?, group?)：把资产物化为当前会话画布节点（复用卡片也要在画布出现）。返回节点 id。
- asset_ingest(approvalNodeId, items[], allowOverwrite?)：**系列模式**下，用户批准清单后由 AI 把节点/文件登记进资产库（默认不覆盖同名；覆盖需 allowOverwrite=true 且 version+1）。单项目不要调用。

## 提示词归属（v1.26：提示词属于产物节点）
- **默认不建提示词文本节点**：image / video 节点自己的 params.prompt 就是唯一真相源。生成时传 prompt，或对已有节点传 nodeId 不传 prompt（工具读回该节点自己的提示词）。
- **只有显式要求才落文本节点**：传 prompt_node（读写已有文本节点）或 persist_prompt:true（新建/更新）。返回的 promptNodeId 是这条通道的节点 id。
- **换档重渲**：先 \`canvas_set_state(videoTier=…)\` 改项目档位，再复用同一个 nodeId 重渲，提示词不动；工具按节点上的 recipe 重放全部内容输入（参考图/首末帧/音频/续接/镜号），不要手抄旧 prompt 或另建节点。
- 想在卡片上改词重抽：直接改画布节点里的提示词 → 点「抽卡」；旧产物进 params.versions[]，不会被覆盖丢失。
- 存量项目里老的「XX 提示词（分档）」文本节点用 node scripts/migrate-prompt-bank.mjs --workspace <root> --session <sid> --apply --backfill-recipe 合并进产物节点。

## 媒体引用方言（ref_nodes / first_frame_node / last_frame_node / audio_ref_nodes / ref_video_nodes）
- 可接受的引用：画布节点 id（分镜帧节点形如 kf-E01-01-0）、节点id#字段、节点id#字段[i]（mediaList，如 <图集>#views[0]）、节点id#data.<路径>（如 storyboard:segment:E01-01#data.cuts.0.picture）、entityId 写法、资产 id（character: / scene: / clip: / voice:）、工作区文件路径（canvas/<sid>/x.png、frames/E01-01/f1.png、绝对路径、file: 前缀）。
- **裸文件名（f1.png）一律拒绝**——分镜目录里每段都有同名文件，按名字猜会指错图；写相对工作区根的路径。
- continuity_from / video_concat / video_refine / video_interpolate 只接受画布节点 id（要读节点元数据、批准状态与服务端 latent），不接受文件。
- 解析失败会明确报 ref-unresolved 并给候选；不要靠重试绕过，按提示改写引用。

## 参考图硬规则（实测，适用于任何 ref_nodes / first_frame_node 用法）
- **角色卡只出一版（按 STEP 0 选择）**：single 单视图正面全身（一图一人、纯底、零文字，比例自由）或 three 三视图横排（正/侧/背，1×3、纯底、零文字，16:9）。不再强制两版、不再裁切；需要另一版用 i2i 派生。
  - **视频引用哪一版由出卡流程决定**（v1.23 起不再有 \`ref_variant\` / \`characterCardVariant\`）：参考图原样使用；项目档位=fast 时多主体参考图仍须抽帧自检。
  - **回退规则**：生成后自检若发现「参考图形态类」问题（多出角色副本、参考图的版面 / 文字被印进画面、环境被参考图内容替换），**先把 ref_nodes 换成单视图卡 / 单张分镜帧重渲本镜**（同 prompt / 同 seed 优先），再走 prompt 修复；仍不过才走失败梯度。不要用 prompt 声明「只出现一只」来压——实测无效。
  - **场景卡与道具卡仍只出单视图**（不随档位改形态）。在 prompt 里声明「同一角色多角度、只出现一只」**经实测完全无效**——只能从参考图形态或档位下手。⇒ **项目档位=fast 时**对进 \`ref_nodes\` 的参考图有形态门禁（单主体 / 单视图 / 零文字 / 无拼图），流程 skill 须按**项目的 video.tier**在渲染前判定；balanced / quality 不受此门禁限制。档位解析到哪个实现由配置决定，改配置后本结论需重新取证。
- **图内零文字**：参考图上的角色名、「正面/侧面/背面」、FRONT VIEW 之类标注、水印，会被视频模型当成「该出现在画面里的内容」印进成片，标注越清晰烙印越重——「fast」 档尤甚（文档类参考图会以墙面投影的形式把文字烙进画面）。文字信息只写画布节点标题或资产库元数据。
- **多角度信息来源**：单张正面卡已足以支撑转身/走远等镜头；非「fast」档直接用三视图横排卡即可，需要更多角度时把多张图分别放进不同 ref_nodes 槽位，**绝不临时拼成一张图**（拼图会同时改变形态与档位风险）。
- **first_frame_node 只用于同场景续接镜**（改善过渡）；跨场景只传角色卡 + 场景卡，不带上一镜末帧。
- **同场景续接优先用 continuity_from（链式续接）而不是 first_frame_node**：前者把上一镜的 latent 逐帧钉进新镜、音频也接着走，接缝几乎看不出来；后者只是拿一张静帧当首帧，模型仍要重新猜运动与声音。链的硬约束：① **首次续接的上一镜必须也是支持续接的实现渲染的**（否则报「上一镜没有链式序号」）——另起一镜就用普通实现；② 一条链内**采样尺寸必须一致**（＝采样器实际跑的尺寸，**不是交付尺寸**——链上流动的是采样 latent，不能缩放）；普通实现的采样尺寸＝交付尺寸，而两阶段放大类实现两者不同 ⇒ **交付尺寸可以不同**（同档的普通实现与放大实现能互接）；③ 跨场景不要续接，直接换镜。
- **入库默认由用户人工完成**：单项目/未批准场景，跨会话入库必须由用户在画布点该卡的「入库」按钮（图片/视频/文本节点均可），AI 不代劳。**系列模式例外**：用户先批准一份「入库清单」（画布文本节点，正文含 asset-ingest-approved 与每个 nodeId/srcPath/name），AI 才可调用 asset_ingest 执行登记；未批准条目不得入库。**系列模式资产生成完必须主动出「资产总览卡」让用户审核并询问是否入库；批准后由 AI 调 asset_ingest，禁止提示「AI 不代劳 / 请自己点入库」。**新会话先 asset_list 查库，命中就用 asset_list 返回的资产 id 直接复用（**新入库的 id 形如 character:<16 位 hex>；老资产可能仍是 character:luna 这类可读 id**，一律以返回值为准）；**只有图片类资产能作 ref_nodes**，视频/文本资产只能物化回画布当素材或参考。**资产库对话框里用户还能重命名 / 删除**：重命名只改**显示名**（同类型内唯一；state 是历史字段，界面不再提供编辑），**资产 id 永久不变、所有画布与历史对话里的引用继续有效**——不要因为用户改名就去找新 id，继续用原 id 即可。

## 渠道交付（TUI / 飞书）
- 「画布」tab 只在 Web 可见；TUI / 飞书看不到画布，产物要主动送达用户，不能只报一句媒体路径。
- **ask 前自动送达（飞书）**：插件会在每次「ask_user_question」执行前，自动把画布中未送达的产物经「send_file」发到飞书——媒体文件（图片/视频/音频）直接发；文本/表格节点已自动导出为 .pdf 一并送达（puppeteer/Chrome 渲染，飞书可直接预览；本机无 PDF 工具时兜底 .html）。**发送的文件名取自节点标题**（如 主角卡.png、简报.pdf、S01-片段.mp4），不再是内部 id。**不要手动调「send_file」**，避免与自动送达重复。群聊会先弹审批卡、再出选项卡，均由用户在飞书确认，照常调用即可。
- **文本同时进回复**：简报/大纲/镜头表/分镜等文本节点除 .html 文件外，把要点写进助手回复，飞书回复本身即可读。
- **没有 send_file（Web / TUI）**：无自动送达，产物已在画布/工作区；TUI 用户按工具返回的 absPath 自行打开。
- send_file 有单文件上限（默认 20 MiB，可配）：自动送达失败的产物会在画布节点「params.deliveryError」记录原因（可用「canvas_get_node」查看），下次 ask 前会自动重试；若用户反馈未收到，改用 fast 档 / 更短镜头 / 分镜分开发，或提示用户到画布取。

## 生产流程
**创作批准门（代码强制，story/series）**：project.approvals 是「用户已人工确认」的唯一凭据（由 canvas_approve 写入）。四道校验：① 出新角色卡前，同项目其他角色卡未批准会被拒；② 出场景/道具卡前，角色卡未批准会被拒；③ 写七列镜头表前，资产卡未全部批准会被拒；④ 渲 Sxx 视频前，资产（若已有卡）/镜头表（若已有表，且表顶有 shot-table self-check: passed 戳）/分镜（若已有分镜节点）都必须已批准；⑤ video_concat 前，所有输入镜头必须已在 approvals.clips。**账本本身受「人答过」约束**：每条批准必须绑定一条真实答复为「锁定/批准」的 ask_user_question（插件在 tools/post-execute 记进 project.askLedger 并自动绑定；没有就 deny，而不是收下 AI 自批）。**本门没有连续 deny 降级**；批准按 settings.breakingRev 失效，重出卡/改表/改分镜/重渲片段会让对应批准失效，破坏性配置变更清空全部批准。整体关闭：DSH_SVS_APPROVAL_GATE=off。
**镜头表一致性门（代码强制，先于生成）**：视频生成前，插件按 title 里的 Sxx 在画布七列镜头表里找该行，校验：prompt 里台词 / 字幕与表**逐字一致**、length/24 与表时长一致（±1s）、audio_ref_nodes 与「声线参考」一致、显式 width/height 与画布 aspectRatio 一致。不一致会 deny 并列出差异；同一 agent 连续 deny 2 次后降级放行。转场镜（标题含「转场」/「→」）、锚点式重渲（标题含「锚点」）、试镜片段、无 Sxx 标题不参与。⇒ 每镜 title 必须带镜头号（如「S03 片段」），且**新镜 / 拆镜必须先写进镜头表再渲**。

**制片门（代码强制，仅系列项目）**：workspace 里有 \`series/production-state.json\` 时，视频生成前会校验 \`state.episodes[ep]\` 的 \`stage\`（必须在 shotlist/clips/final/delivered）、\`gate.package.status==='approved'\`（G-P 方案卡批准留痕）、包与剧本的 \`packageVersion/scriptVersion\` 一致（改台词必须重建包）、以及 \`assetMode=library\` 时的资产锁定与「参考图必须带 \`params.assetId\`」。不满足会 deny 并列出缺哪一项——**先补 state / 重建包再渲**，不要靠连续重试绕过（连续 2 次后降级放行；\`DSH_SVS_PRODUCTION_GATE=off\` 可整体关闭）。这一门只验「留痕」，是否真的问过人由 \`npm run audit:session\` 从会话记录核对。

**逐镜自检门（代码强制，不是纪律）**：每渲完一镜立即 extract_frame 抽 1–3 帧（首/中/末，含说话窗）→ 看图核对（与计划一致 / 角色一致 / 口型字幕 / 参考图污染 / 音频 / 风格）→ canvas_record_check(verdict="pass"|"fail", frames=[…], checks={plan,character,lipsync,subtitle,contamination,audio,style}, notes=…)。未 pass 时 comfy_generate_video 会被 pre-execute 门直接 deny 并给出下一步；重渲该镜本人（复用 nodeId）放行，连续 deny 2 次后降级放行。项目设置 shotGate=off|frames|verdict 控制强度（缺省 verdict）。**空间对账门 \`spaceGate\` 默认关**：开启后，同场景 \`接 S0x\` / \`硬切\` 镜在 \`canvas_record_check(pass)\` 时必须给 \`checks.space\`，且 frames 里要有出自上一镜的抽帧（上一镜末帧 ↔ 本镜首帧）；\`space=na\` 必须在 notes 写 \`UNEVIDENCED\`。**分镜模式 \`storyboardMode\`**：\`text\`（默认）/ \`pencil\`（文本+铅笔图）/ \`blockout3d\`（文本+3D 白模视频）。选 \`blockout3d\` 后，Sxx 生成前必须有该镜的白模视频节点（\`params.blockout=true\`）且已 \`canvas_approve(target='blockout')\`；白模改了场景指纹会作废旧批准。**地理门 \`geographyGate\` 默认关**：开启后，生成 Sxx 前校验镜头表「参考锚点」里的墙位字段（可见墙/画外墙/屏幕左右）是否齐全、\`固定地标\` 是否在绑定场景卡（画布「空间地理卡」登记）的可见清单里；被标不可见或缺字段会 deny。注意：自检是 AI 逐镜必做，人工确认仍按 reviewMode 决定时机；audio 项 AI 不能听音，写 na 并在确认卡请用户听核。

本段只定义工具契约与硬约束，**不定义任何生产流程**。完整片型流程（简报/大纲/卡片/镜头表/分镜/逐镜生成/交付的顺序、选项卡门控、失败梯度、终检清单）由 skill 定义。本插件随包分发的是短剧制作 skill 管线（大纲 → 角色 → 美术 → 剧本 → 站位 → 分镜 → 角色参考图），安装时拷到 ~/.dsh/skills/；用户也可自行放置别的 skill。触发到某个 skill 就按该 skill 的**流程**执行；未触发任何 skill 时，按用户当下要求直接用上述工具生成。

**画布是所有流程的统一基底，与 skill 来源无关。** 不论流程来自本插件自带的 skill、用户自带的 skill，还是根本没有 skill，**耐用的中间产物都要进画布**——简报、大纲、角色/场景/道具卡、镜头表、分镜、逐镜提示词、片段、交付清单。**不要只留在磁盘上**：磁盘上的 json / md / html / png 对用户不可见、不能在画布上审阅，中断后也无法从画布状态续跑。

落地方式用 \`canvas_apply\`：**一次调用提交一批节点**（text/table/image/video/audio），按标题幂等（重跑同一份产物不会产生重复节点），并可同时声明 \`groupOrder\`。外部工具产出的文件（分镜 JSON、报告 HTML 对应的数据、切图 png）一并导入，媒体走工作区内相对路径。批量导入中间产物时传 \`exportFiles:false\`，避免每个文本节点 3–4s 的 PDF 渲染开销。不要把「一批产物」拆成一堆单节点调用——那样成本高到没人愿意遵守，画布就会重新变空。`

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let ctx = null

/** 本插件自带 skill 的安装标记文件（存在 = 该目录由本插件安装过）。 */
const STUDIO_SKILL_MARK = '.dsh-studio-manifest'
/** 刷新策略开关：off=完全不刷新（只做首次安装与冲突提示）；force=连用户改过的副本也覆盖。 */
const SKILL_REFRESH = String(process.env.DSH_SVS_SKILL_REFRESH || '').toLowerCase()

let cachedPluginVersion = null
/** 读本插件版本（package.json），用于写入 skill 安装标记的版本戳。 */
function readPluginVersion() {
  if (cachedPluginVersion) return cachedPluginVersion
  try {
    cachedPluginVersion = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')).version || '0.0.0'
  } catch { cachedPluginVersion = '0.0.0' }
  return cachedPluginVersion
}

/** 解析安装标记（`key: value` 纯文本；`#` 开头为注释）。 */
function readSkillStamp(dir) {
  const file = join(dir, STUDIO_SKILL_MARK)
  if (!existsSync(file)) return null
  const out = {}
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const t = line.trim()
      if (!t || t.startsWith('#')) continue
      const i = t.indexOf(':')
      if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).trim()
    }
  } catch { return null }
  return out
}

/** 写安装标记（含版本戳与内容哈希）。 */
function writeSkillStamp(dir, { name, pluginVersion, contentHash }) {
  const body = [
    '# dsh-short-video-studio 安装标记',
    '# 本目录由插件安装逻辑复制：内容未被修改时会随插件升级自动刷新；',
    '# 一旦内容哈希与记录不符（= 用户改过），插件不再覆盖，只在日志里提示。',
    `name: ${name}`,
    'source: bundled',
    `pluginVersion: ${pluginVersion}`,
    `contentHash: ${contentHash}`,
    `installedAt: ${new Date().toISOString()}`,
    '',
  ].join('\n')
  writeFileSync(join(dir, STUDIO_SKILL_MARK), body, 'utf8')
}

/**
 * skill 目录内容哈希（sha256，跳过安装标记本身）：
 * 只按"排序后的相对路径 + 内容"计算，所以与 mtime / 复制方式无关，可跨机器比对。
 */
function hashSkillDir(dir) {
  const files = []
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (rel === '' && e.name === STUDIO_SKILL_MARK) continue
      if (e.name === '.DS_Store') continue
      const r = rel ? rel + '/' + e.name : e.name
      if (e.isDirectory()) walk(join(d, e.name), r)
      else if (e.isFile()) files.push(r)
    }
  }
  walk(dir, '')
  const h = createHash('sha256')
  for (const r of files.sort()) {
    h.update(r)
    h.update('\0')
    h.update(readFileSync(join(dir, ...r.split('/'))))
    h.update('\0')
  }
  return 'sha256:' + h.digest('hex')
}

/**
 * 同步自带 skill（版本戳刷新）——本插件 skill 分发的唯一实现，可注入路径以便测试。
 *
 * 策略（目标目录存在的四种情形）：
 *  1. 带标记 + 内容哈希与记录一致（用户没改过）
 *     → 与源不同就**刷新**（删掉重拷 + 更新版本戳）；相同就只更新版本戳（静默）。
 *  2. 带标记 + 内容哈希与记录不符（用户改过）→ **不覆盖**，记入 keptUserEdited 并提示取新版的方法；
 *     `DSH_SVS_SKILL_REFRESH=force` 时才强制覆盖。
 *  3. 带标记但没有内容哈希（旧版安装）→ 内容与源一致就只补戳（stamped）；不一致则按用户改过处理。
 *  4. 不带标记 → 视为用户自建同名 skill，**不覆盖**，记入 conflicts 并给合并指引。
 * `DSH_SVS_SKILL_REFRESH=off` 时只做首次安装 + 冲突提示，完全不碰已有目录。
 */
function syncBundledSkills({ srcRoot, dstRoot, pluginVersion, log = () => {}, refresh = SKILL_REFRESH } = {}) {
  const report = { installed: [], refreshed: [], adopted: [], stamped: [], upToDate: [], keptUserEdited: [], legacyUpgraded: [], conflicts: [], reaped: [], keptOrphans: [], errors: [] }
  if (!existsSync(srcRoot)) return report
  mkdirSync(dstRoot, { recursive: true })
  for (const entry of readdirSync(srcRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const srcDir = join(srcRoot, entry.name)
    const target = join(dstRoot, entry.name)
    const srcHasMark = existsSync(join(srcDir, STUDIO_SKILL_MARK))
    try {
      const srcHash = hashSkillDir(srcDir)
      if (!existsSync(target)) {
        cpSync(srcDir, target, { recursive: true })
        writeSkillStamp(target, { name: entry.name, pluginVersion, contentHash: srcHash })
        report.installed.push(entry.name)
        continue
      }
      const stamp = readSkillStamp(target)
      if (!stamp) {
        // 目标没有安装标记。两种情况要分开：
        //  - 内容与源逐字节一致 → 无法区分「插件早期装的（当时没落戳）」和「全新安装」，
        //    收编：补写版本戳（只写标记文件，绝不碰 skill 内容），从此纳入刷新管理；
        //  - 内容与源不同 → 视为用户/第三方同名 skill，不覆盖，仅记冲突（源带标记时才提示）。
        const curHash = hashSkillDir(target)
        if (srcHasMark && curHash === srcHash) {
          writeSkillStamp(target, { name: entry.name, pluginVersion, contentHash: srcHash })
          report.adopted.push(entry.name)
          continue
        }
        if (srcHasMark) report.conflicts.push(entry.name)
        continue
      }
      if (refresh === 'off') { report.upToDate.push(entry.name); continue }
      const curHash = hashSkillDir(target)
      const userEdited = stamp.contentHash ? curHash !== stamp.contentHash : null // null = 旧版无戳，未知
      if (userEdited === true && refresh !== 'force') {
        report.keptUserEdited.push(entry.name)
        continue
      }
      if (userEdited === null && curHash !== srcHash) {
        // 旧版安装且内容与源不一致：没有基线哈希，无法判断是用户改的还是插件改的。
        // 仍保守不覆盖，但**先做一次可回退迁移**：备份整目录 → 用插件源覆盖 → 写内容戳。
        // 理由：旧戳只出现在「本插件早期安装」的目录上，长期不升级会让 skill 永远拿不到新流程；
        // 备份保留用户改动，日志明确告知路径，可人工取回。
        if (refresh === 'force') {
          rmSync(target, { recursive: true, force: true })
          cpSync(srcDir, target, { recursive: true })
          writeSkillStamp(target, { name: entry.name, pluginVersion, contentHash: srcHash })
          report.refreshed.push(entry.name)
          continue
        }
        try {
          const backupDir = join(dstRoot, '.backup')
          mkdirSync(backupDir, { recursive: true })
          const backup = join(backupDir, `${entry.name}-${Date.now()}`)
          cpSync(target, backup, { recursive: true })
          rmSync(target, { recursive: true, force: true })
          cpSync(srcDir, target, { recursive: true })
          writeSkillStamp(target, { name: entry.name, pluginVersion, contentHash: srcHash })
          report.legacyUpgraded.push(`${entry.name}（备份：${backup}）`)
        } catch (error) {
          report.keptUserEdited.push(entry.name)
          report.errors.push(`${entry.name}: 旧版迁移失败（已保留原目录）— ${error?.message || String(error)}`)
        }
        continue
      }
      if (curHash !== srcHash) {
        rmSync(target, { recursive: true, force: true })
        cpSync(srcDir, target, { recursive: true })
        writeSkillStamp(target, { name: entry.name, pluginVersion, contentHash: srcHash })
        report.refreshed.push(entry.name)
        continue
      }
      // 内容一致：只在版本戳落后（或旧版无戳）时补戳
      if (stamp.contentHash !== srcHash || stamp.pluginVersion !== pluginVersion) {
        writeSkillStamp(target, { name: entry.name, pluginVersion, contentHash: srcHash })
        report.stamped.push(entry.name)
      } else {
        report.upToDate.push(entry.name)
      }
    } catch (error) {
      report.errors.push(`${entry.name}: ${error?.message || String(error)}`)
    }
  }
  // 孤儿回收：目标端带本插件安装戳、但源 bundle 里已不存在同名 skill 的目录。
  // 改名或下线自带 skill 时必须清掉旧目录——主循环只遍历源目录，从不删目标端多余项，
  // 不回收的话旧名会永久留在 ~/.dsh/skills/ 并被技能目录同时列出（新旧触发词打架）。
  // 安全底线：无安装戳 = 非本插件安装，永不删；用户改过的孤儿默认也不删，只提示（force 才删）。
  if (refresh !== 'off') {
    const sourceNames = new Set(
      readdirSync(srcRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name),
    )
    for (const entry of readdirSync(dstRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || sourceNames.has(entry.name)) continue
      const target = join(dstRoot, entry.name)
      try {
        const stamp = readSkillStamp(target)
        if (!stamp) continue
        const curHash = hashSkillDir(target)
        const userEdited = stamp.contentHash ? curHash !== stamp.contentHash : false
        if (userEdited && refresh !== 'force') {
          report.keptOrphans.push(entry.name)
          continue
        }
        rmSync(target, { recursive: true, force: true })
        report.reaped.push(entry.name)
      } catch (error) {
        report.errors.push(`${entry.name}: ${error?.message || String(error)}`)
      }
    }
  }
  return report
}

/**
 * 是否把自带 skills 同步到 ~/.dsh/skills。
 *
 * 默认 **同步**：每次启动（插件 apply）都把 <包>/skills 按「版本戳 + 内容哈希」刷新到
 * ~/.dsh/skills。你**手改过**的副本仍然不会被覆盖（只提示），所以默认打开是安全的；
 * 开发态想完全停手（不装、不刷、不回收）就设 `off`。
 *
 * 取值（优先级：环境变量 > 配置文件 > 默认 on）：
 *   DSH_SVS_SKILL_INSTALL=off   → 永不（向后兼容的老开关，仍然最优先）
 *   DSH_SVS_SKILL_SYNC=on|off|auto
 *   cfg.skillSync=on|off|auto（~/.dsh/dsh-short-video-studio.json）
 *   未设置 / 无法识别的值 → **开（同步）**
 *   auto → 显式选择「按加载方式」：从 git 工作树加载（开发态）不同步，安装态同步。
 *
 * @returns {{ sync: boolean, reason: string }}
 */
function skillSyncDecision() {
  const explicitOff = String(process.env.DSH_SVS_SKILL_INSTALL || '').toLowerCase() === 'off'
  if (explicitOff) return { sync: false, reason: 'DSH_SVS_SKILL_INSTALL=off' }
  const raw = String(process.env.DSH_SVS_SKILL_SYNC ?? _cfg.skillSync ?? '').trim().toLowerCase()
  if (raw === 'off' || raw === 'false' || raw === '0' || raw === 'never') {
    return { sync: false, reason: `skillSync=${raw}` }
  }
  if (raw === 'on' || raw === 'true' || raw === '1' || raw === 'always') {
    return { sync: true, reason: `skillSync=${raw}` }
  }
  if (raw === 'auto') {
    // 显式选择「按加载方式」：开发态（packageRoot 是 git 工作树）不推；安装态照常
    if (existsSync(join(packageRoot, '.git'))) {
      return { sync: false, reason: 'skillSync=auto，且当前从 git 工作树加载（开发态）→ 不同步' }
    }
    return { sync: true, reason: 'skillSync=auto：安装态' }
  }
  // 默认：同步（未设置、空串、无法识别的值都按这个走；无法识别时 reason 里带上原值便于排查）
  return { sync: true, reason: raw ? `skillSync=${raw}（未识别，按默认同步）` : '默认同步（未设置）' }
}

/** 安装/刷新自带 skills 到 ~/.dsh/skills（启动时调用；只报告发生了变化的部分，避免刷屏）。 */
function installBundledSkills() {
  // 试运行（scripts/skill-dryrun.mjs）与离线测试不该改用户的 skills 目录：
  // DSH_SVS_SKILL_INSTALL=off 时完全跳过（正常启动不受影响）。
  const decision = skillSyncDecision()
  if (!decision.sync) {
    // 不做就**说清楚为什么**——静默跳过会让人以为 skill 同步坏了
    if (String(process.env.DSH_SVS_SKILL_QUIET || '').toLowerCase() !== 'on') {
      console.warn(`[dsh-short-video-studio] 跳过 skill 同步：${decision.reason}`)
    }
    return
  }
  try {
    const report = syncBundledSkills({
      srcRoot: resolve(packageRoot, 'skills'),
      dstRoot: join(homedir(), '.dsh', 'skills'),
      pluginVersion: readPluginVersion(),
      log: (m) => console.warn(m),
    })
    if (report.installed.length) console.warn(`[dsh-short-video-studio] 已安装自带 skill：${report.installed.join(', ')}`)
    if (report.refreshed.length) console.warn(`[dsh-short-video-studio] 已刷新自带 skill（插件 v${readPluginVersion()}）：${report.refreshed.join(', ')}`)
    if (report.adopted.length) console.warn(`[dsh-short-video-studio] 已纳入刷新管理（补写版本戳）：${report.adopted.join(', ')}`)
    for (const m of report.legacyUpgraded) console.warn(`[dsh-short-video-studio] 已升级旧版自带 skill：${m}`)
    for (const name of report.keptUserEdited) {
      console.warn(
        `[dsh-short-video-studio] 自带 skill "${name}" 的内容与安装记录不符（你改过），本次未覆盖。` +
        `要取插件新版：删除 ~/.dsh/skills/${name} 后重启（或手动合并）；` +
        `要强制覆盖：设 DSH_SVS_SKILL_REFRESH=force 重启。`
      )
    }
    if (report.reaped.length) {
      console.warn(
        `[dsh-short-video-studio] 已回收下线/改名的自带 skill：${report.reaped.join(', ')}` +
        `（源 bundle 里已无同名目录，副本未被你改过）`
      )
    }
    for (const name of report.keptOrphans) {
      console.warn(
        `[dsh-short-video-studio] 自带 skill "${name}" 已从源 bundle 下线/改名，但你的副本被改过，本次未回收。` +
        `确认不再需要就手动删除 ~/.dsh/skills/${name}/；要强制回收：设 DSH_SVS_SKILL_REFRESH=force 重启。`
      )
    }
    for (const name of report.conflicts) {
      console.warn(
        `[dsh-short-video-studio] 检测到同名 skill "${name}" 已存在于 ~/.dsh/skills/（非本插件安装），未覆盖。` +
        `如需本插件适配版，请删除 ~/.dsh/skills/${name} 后重装插件，或手动合并所需文件。`
      )
    }
    for (const e of report.errors) console.warn('[dsh-short-video-studio] skill 同步失败：' + e)
  } catch (error) {
    console.warn('[dsh-short-video-studio] install skills failed:', error?.message || String(error))
  }
}

export function apply(hostCtx) {
  ctx = hostCtx
  const runtime = {
    token: randomBytes(32).toString('base64url'),
    studioRoot: resolve(packageRoot, 'studio'),
  }

  // 安装自带 skill（供模型/技能中心发现）
  installBundledSkills()

  // M1：加载并校验内置工作流清单（纯观察，工具/路由仍走旧 builder，M2 再切换到 registry）
  const manifestReport = loadBuiltinManifests(resolve(packageRoot, 'workflows'))
  if (manifestReport.errors.length) {
    console.warn('[dsh-short-video-studio] 内置工作流清单校验失败:', manifestReport.errors)
  }

  // 工具
  const tools = makeTools()
  // P3：工具侧写路径与 commit 共用同一把 session 锁（load→改→save 不能被并发覆盖）。
  const LOCKED_TOOLS = new Set(['canvas_put', 'canvas_apply', 'canvas_pull', 'canvas_export_report'])
  for (const t of tools) {
    if (!LOCKED_TOOLS.has(t.name)) continue
    const orig = t.execute.bind(t)
    t.execute = (args, exec) => {
      const sid = args?.sessionId || exec?.agent?.id
      const { root } = resolveSessionRoot(ctx, sid, args?.workspaceId, exec)
      return withProjectLock(root, sid, () => orig(args, exec))
    }
  }
  // HTTP 路由里的「生成 / 重生成」按钮要复用同一批工具实现（不另写一份生成逻辑）
  runtime.tools = Object.fromEntries(tools.map((t) => [t.name, t]))
  const disposeTools = ctx.effect(() => {
    const disposers = tools.map((t) => ctx.tools.register(t))
    return () => disposers.forEach((d) => d())
  }, 'dsh-short-video-studio: tools')

  // pre-ask 自动送达：ask_user_question 执行前，把画布中未送达的产物经
  // send_file 送达（仅飞书渠道有 send_file；Web/TUI 自动跳过）。
  // 只拦 ask_user_question，send_file 自身执行不会递归触发。
  // global:true = 全局监听器不受 agent context filter 限制，所有 scope 的 dispatch 都收到。
  const disposePreAskDeliver = ctx.effect(() => ctx.on('tools/pre-execute', makePreAskDeliverListener(ctx), { global: true }), 'dsh-short-video-studio: pre-ask deliver')

  // H3 结构化 prompt 质检门：comfy_generate_video / comfy_render 在 H3 系工作流下
  // 必须携带结构化字段（六段式 / 三段式 + 对齐指令），缺失 deny 引导加载
  // h3-prompt-writing skill 重写（防死循环上限后降级放行）。
  const disposeH3Gate = ctx.effect(() => ctx.on('tools/pre-execute', makeH3PromptGateListener(ctx), { global: true }), 'dsh-short-video-studio: h3 prompt gate')

  // 镜头表一致性门：视频生成前按标题 Sxx 对照画布镜头表，校验台词/字幕逐字、
  // 时长、声线参考、画幅比例与 fast 档参考图形态（不一致 deny；连续 deny 2 次后降级放行）。
  const disposePlanGate = ctx.effect(() => ctx.on('tools/pre-execute', makePlanGateListener(ctx), { global: true }), 'dsh-short-video-studio: plan gate')
  const disposeGeoGate = ctx.effect(() => ctx.on('tools/pre-execute', makeGeographyGateListener(ctx), { global: true }), 'dsh-short-video-studio: geography gate')

  // 短剧制片门：series/production-state.json 存在时，校验 stage / G-P 批准 / 包版本 / 资产锁定
  // （封面「跳过阶段 C 直接开渲」这类系列层违规；单片项目不触发）。
  const disposeProductionGate = ctx.effect(() => ctx.on('tools/pre-execute', makeProductionGateListener(ctx), { global: true }), 'dsh-short-video-studio: production gate')

  // 配置门：生成 / 后处理前读画布配置（未建卡 / 画幅不一致 / blockout3d 顺序 → deny）
  const disposeConfigGate = ctx.effect(() => ctx.on('tools/pre-execute', makeConfigGateListener(ctx), { global: true, prepend: true }), 'dsh-short-video-studio: config gate')
  const disposeGateAdoption = ctx.effect(() => ctx.on('tools/pre-execute', makeGateAdoptionListener(ctx), { global: true, prepend: true }), 'dsh-short-video-studio: gate adoption confirm')

  // 逐镜自检门：视频生成 / 拼接前检查镜头是否已抽帧并记录通过
  // （项目设置 shotGate=off 可整体关闭；重渲同一 nodeId 放行）。
  const disposeShotGate = ctx.effect(() => ctx.on('tools/pre-execute', makeShotGateListener(ctx), { global: true }), 'dsh-short-video-studio: shot gate')
  const disposeReviewGate = ctx.effect(() => ctx.on('tools/pre-execute', makeReviewGateListener(ctx), { global: true }), 'dsh-short-video-studio: review gate')

  // 创作批准门：卡 → 镜头表 → 分镜 → 视频 → 拼接 的人工批准凭据
  // （project.approvals，由 canvas_approve 写入；无连续 deny 降级）。
  const disposeApprovalGate = ctx.effect(() => ctx.on('tools/pre-execute', makeApprovalGateListener(ctx), { global: true }), 'dsh-short-video-studio: approval gate')

  // 人工问询账本：ask_user_question 得到答案后，把「问题 + 用户选择」落进 project.askLedger。
  // canvas_approve 只能绑定这里记录过的 ask —— 这就是账本「证明人答过」的来源。
  const disposeAskLedger = ctx.effect(() => ctx.on('tools/post-execute', makeAskLedgerListener(ctx), { global: true }), 'dsh-short-video-studio: ask ledger')

  // systemPrompt 段
  const disposeSection = ctx.systemPrompt.section({
    name: 'plugin:dsh-short-video-studio',
    order: GUIDANCE_ORDER,
    text: GUIDANCE,
  })

  // 归档搬迁：订阅 workspace 域变更，把归档会话的 canvas/<sid> 搬到 archiveRoot（取消归档再搬回）。
  // archiveRoot 未配置时监听器仍在，但每次搬迁都是纯 no-op。
  const disposeArchiveMover = ctx.effect(() => startArchiveWatcher(ctx), 'dsh-short-video-studio: archive mover')

  // 路由
  const { apiPrefix, handleApi, handleMedia, handleStatic, handleThemeAsset } = makeRoutes(runtime)
  const disposeRoutes = ctx.effect(() => {
    return ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE_ROOT,
      handler: async (req, res) => {
        try {
          const url = new URL(req.url ?? ROUTE_ROOT, 'http://localhost')
          if (url.pathname.startsWith(apiPrefix)) await handleApi(ctx, req, res, url)
          else if (url.pathname.startsWith(ROUTE_ROOT + '/media')) await handleMedia(ctx, res, url)
          else if (url.pathname.startsWith(ROUTE_ROOT + '/skill-theme/')) await handleThemeAsset(res, url)
          else await handleStatic(res, url)
        } catch (error) {
          if (res.headersSent) { res.destroy(error instanceof Error ? error : undefined); return }
          sendJson(res, error?.status || 500, { ok: false, message: error?.message || 'request failed' })
        }
      },
    })
  }, 'dsh-short-video-studio: routes')

}

// 暴露部分内部供测试
export const _internals = {
  // P1.5：卡片媒体字段的取值（refMedia 节点 id / 旧路径）→ 文件，供 smoke 校验
  cardMediaFile,
  // 工具定义（供 scripts/smoke-tools.mjs 按宿主 register 契约校验：output 缺失、
  // schema 越界这类错误在真宿主里表现为「插件整个不加载」，必须离线拦住）
  makeTools,
  // 归档搬迁：供 scripts/smoke-archive-move.mjs 用假宿主验证「归档→搬出 / 取消归档→搬回」
  startArchiveWatcher,
  reconcileArchive,
  archiveOneSession,
  restoreOneSession,
  ensureArchiveRestored,
  configuredArchiveRoot,
  // 视频超分（U3）：供 scripts/e2e-upscale.mjs 真机验证整条链路（读画布源节点 → 上传 → 编译图 → 落画布）
  runUpscale,
  resolveRefineManifest,
  // 视频重生成（Open-H3）：目标网格规划 / 源片护栏 / 真机链路
  runRegenerate,
  planRegenerate,
  normalizeRegenerateTargets,
  resolveRegenerateTarget,
  decideRegenerateHandoff,
  probeLatentFiles,
  // 视频补帧（VFI）：工具层后处理（整数倍补帧 + D2 补齐 + 非整数倍 ffmpeg 抽取）
  runInterpolate,
  planInterpolate,
  // 图片裁切（纯像素后处理）：供 scripts/smoke-crop.mjs 校验矩形收敛逻辑与真机链路
  computeCropRect,
  runCrop,
  concatFpsGuard,
  detectFfmpeg,
  ffmpegRetimeFps,
  runExtractAudio,
  // skill 分发（版本戳刷新）：供 scripts/smoke-skill-install.mjs 注入临时路径测试
  syncBundledSkills,
  hashSkillDir,
  readSkillStamp,
  readPluginVersion,
  STUDIO_SKILL_MARK,
  buildFluxImageWorkflow,
  buildH3VideoWorkflow,
  buildH3ImageToVideoWorkflow,
  comfySubmit,
  comfyWait,
  comfyOutputs,
  comfyDownload,
  comfyUploadImage,
  resolveTieredManifest,
  getCfg,
  getTierSelection,
  DEFAULT_GROUP,
  ROUTE_ROOT,
  CANVAS_DIR,
  // 画布 HTTP 路由：供 scripts/smoke-canvas-viewbase.mjs 直接调 handler（带已知 token），
  // 覆盖「整块 data 回写冲突 → 409 且不保存」这类只能从路由层验证的行为。
  makeRoutes,
  // 长任务提交合并：供 scripts/smoke-canvas-concurrent-commit.mjs 覆盖「渲染期间用户改画布」
  commitRenderProject,
  // 生成到 owner / 毁卡防护：供 scripts/smoke-canvas-attach-to.mjs 覆盖
  attachMediaToOwner,
  keyframeRefSpecOf,
  resolveKeyframeRefs,
  // 关键帧生成（agent 工具与画布按钮同一实现）：供 smoke 注入桩生成工具，覆盖 segment_id 反查
  runKeyframeGenerate,
  assertNodeIdReplaceable,
  // 参考图解析（卡片字段）：供 scripts/smoke-canvas-ref-resolve.mjs 覆盖
  pickRefMediaPath,
  // 引用方言 / 配方 / 参考区：供 smoke-ref-* 与 migrate-prompt-bank 覆盖
  parseMediaRef,
  recipeFromNode,
  refSlotsOf,
  describeRefForUi,
  preservedParamsFor,
  REF_SLOTS,
  // 系统提示词正文：供 smoke-tool-registry 断言「提示词里点名的工具都已注册」
  GUIDANCE,
  // 产物记录与批准（D1）：供 scripts/smoke-canvas-owner-approval.mjs 覆盖
  ownerRecordId,
  ownerCardsWithRecords,
  unapprovedCards,
  // 项目配置（settings v2）：供 scripts/smoke-config-*.mjs 覆盖规范化 / 推断 / 写入口 / 门
  normalizeSettings,
  applyProjectConfig,
  renderConfigMarkdown,
  configCardId,
  findConfigCard,
  computeConfigImpact,
  makeConfigGateListener,
  configGateOp,
  configIssuesFor,
  LEGACY_FLOW_VALUES,
  LEGACY_FLOW_GATES,
  CONTRACT_GATES,
  FLOW_GATES,
  defaultGateBase,
  gateOn,
  CONFIG_GROUP,
  CONFIG_CARD_TITLE,
  BREAKING_FIELDS,
  // M1：工作流契约引擎
  loadBuiltinManifests,
  buildGraphFromManifest,
  VIDEO_SHAPES,
  validateVideoArgs,
  validateManifest,
  resolveAssets,
  // 档位解析层（契约见 docs/tier-strategy-design.md）
  TIERS,
  tierImplementations,
  sortTierCandidates,
  groupNameOf,
  isTieredCapability,
  getTierSelection,
  tierFromArgs,
  legacyModeFromArgs,
  explicitImplementationOf,
  probeImageSize,
  projectCapabilityStrategies,
  userStrategiesOf,
  DEFAULT_STRATEGY_ID,
  describeTierMatrix,
  describeWorkflowsApi,
  effectiveAssetsOf,
  ASSET_OVERRIDE_ALIASES,
  LEGACY_MODEL_ASSET_MAP,
  checkAvailability,
  probeNodeClass,
  DEFAULT_TIER,
  CAPABILITIES,
  // M2：通用渲染
  // 内部通道：脚本/e2e/bench 可显式传 tier（工具面已删除该入参）。
  runRender: (ctx, opts) => runRender(ctx, { ...opts, _internalTier: true }),
  // 分档提示词库（契约见 docs/prompt-bank.md）
  parsePromptBank,
  serializePromptBank,
  resolvePromptForTier,
  promptBankTitleFor,
  findPromptBankNode,
  upsertPromptBankNode,
  reviewedByHuman,
  makeReviewGateListener,
  REVIEW_PASS_WORDS,
  PROMPT_TIERS,
  PROMPT_BANK_MARK,
  buildRenderGraph,
  resolveManifest,
  resolveMode,
  computeManifestSize,
  // 图片尺寸轴（契约 v2）：area / long_side / imageCanvas 与原生区间夹取
  explicitSizeAxes,
  assertSizeAxesExclusive,
  areaPixelsOf,
  longSideOf,
  sizeExtraOf,
  sizeFromArea,
  sizeFromLongSide,
  clampToNative,
  parseImageCanvasTarget,
  normalizeImageCanvas,
  IMAGE_CANVAS_FOLLOW_TIER,
  manifestDeliverySize,
  resolutionLockWarning,
  snapLengthToGrid,
  checkLengthCapacity,
  nearestLegalFrames,
  getAssetOverrides,
  getRegistry,
  reloadRegistry,
  // 短剧制片门（production gate）：离线测试用
  makeProductionGateListener,
  // 创作批准门（approval gate）：离线测试用
  makeApprovalGateListener,
  makeAskLedgerListener,
  APPROVAL_GATE,
  APPROVAL_TARGETS,
  approvalSummary,
  approvalIsCurrent,
  approvalHasProof,
  approvedAssetIds,
  unapprovedCards,
  findApprovalAsk,
  resolveAskProof,
  askIsApproving,
  assetKindOf,
  declaredAssetKindOf,
  isAssetCard,
  textHash,
  // 逐镜自检门（shot gate）：离线测试用
  makeShotGateListener,
  shotGateLevel,
  isShotNode,
  shotGateSatisfied,
  selfCheckStatus,
  shotFrames,
  spaceGateOn,
  spaceGateIntent,
  previousShotNode,
  findShotPlanRow,
  annotateFrameProvenance,
  // 渠道交付：pre-ask 自动送达
  collectUndelivered,
  isAuxNode,
  AUX_KIND_SELF_CHECK,
  skillSyncDecision,
  deliverPending,
  makePreAskDeliverListener,
  // 手动资产导入（画布上传 / 资产库取用 / 替换）
  parseDataUrlImage,
  importManualImage,
  copyAssetToCanvas,
  replaceNodeImage,
  isPromptFreeCapability,
  UPLOAD_MAX_FILE,
  UPLOAD_MAX_FILES,
  // H3 结构化 prompt 质检门
  makeH3PromptGateListener,
  h3HasSection,
  H3_PROMPT_GATE,
  H3_GATE_MAX_DENIES,
  // 镜头表一致性门（plan gate）：离线测试用
  makePlanGateListener,
  makeApprovalGateListener,
  makeGeographyGateListener,
  isBlockoutNode,
  blockoutNodeFor,
  approvalIsCurrent,
  videoApprovalIssues,
  APPROVAL_TARGETS,
  geographyGateOn,
  parseGeographyCard,
  findGeographyCard,
  parseShotGeometry,
  auditGeography,
  parseShotTableContent,
  findShotPlan,
  shotIdFromText,
  normalizeShotId,
  GATE_IDS,
  GATE_CATALOG,
  GATE_IDS_ZH,
  GATE_NOTES,
  GATE_ID_ALIASES,
  canonicalGateId,
  resolveGatePlan,
  normalizeGatesState,
  gatesSignature,
  gateEnabled,
  validateGatesDeclaration,
  generationProfileOf,
  storyboardModeOf,
  promptContractOf,
  SETTINGS_SCHEMA_VERSION,
  STORYBOARD_MODES,
  normForMatch,
  isNoneRef,
  planDialogueForCheck,
  dialogueSegments,
  missingDialogueSegments,
  cleanPlanDialogue,
  readSkillGates,
  findSkillGatesFile,
  resolveShotId,
  shotIdFromCell,
  shotIdOfNode,
  parseAspectRatio,
  PLAN_GATE,
  PLAN_GATE_MAX_DENIES,
  exportTextNode,
  deliveryFilename,
  markdownToHtml,
  renderNodeHtml,
  AUTO_DELIVER_BEFORE_ASK,
  TEXT_NODE_EXPORT_DELIVERABLE,
}
