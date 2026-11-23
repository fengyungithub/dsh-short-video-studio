/**
 * scripts/experiment/mock-comfy.mjs — 假 ComfyUI CLI（零 GPU 干跑）
 *
 * 内核在 `scripts/lib/mock-comfy-core.mjs`（同一份实现也被 skill 试运行调试器
 * `scripts/skill-dryrun.mjs` 在进程内直接使用）。本文件只负责 CLI 参数与端口。
 *
 * 用途：三 skill 一致性实验的 L1/L3/L4 层。真工具链、真画布、真门禁，只把「采样」
 * 换成假产物，并把**每次 /prompt 的完整 graph** 记进 trace —— 这是唯一可信的
 * 「实际发出去什么」证据（prompt / tier / steps / width / length / seed / ref 上传，全在 graph 里）。
 *
 * 用法：
 *   node scripts/experiment/mock-comfy.mjs                # 默认 http://127.0.0.1:8299
 *   MOCK_COMFY_PORT=8300 MOCK_COMFY_OUT=experiment-out/run1 node scripts/experiment/mock-comfy.mjs
 *
 * 产物：
 *   <out>/comfy-trace.jsonl   每行 {t, kind:'prompt'|'upload'|'view', id, mediaKind, graph?}
 *   <out>/media/              假产物文件（.png / .wav / .mp4，尺寸/时长按 graph 推导）
 *   <out>/uploads/            参考图/视频/音频上传原件
 *
 * 已知局限（写进实验报告的「有效性威胁」）：
 *   - MP4 只有容器头，不可播放；L1 只验证流程与参数，不验证观感。
 *   - 试运行必须关闭本地 ffmpeg（`DSH_SVS_DRYRUN=1`），否则 ffmpeg 会去解这个占位容器。
 */
import { join, resolve } from 'node:path'
import { startMockComfy } from '../lib/mock-comfy-core.mjs'

const PORT = Number(process.env.MOCK_COMFY_PORT || 8299)
const OUT = resolve(process.env.MOCK_COMFY_OUT || join(process.cwd(), 'experiment-out'))

const mock = await startMockComfy({ out: OUT, port: PORT })
console.log(`[mock-comfy] ${mock.url}  trace → ${mock.tracePath}`)

const stop = async () => { await mock.close(); process.exit(0) }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
