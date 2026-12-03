/**
 * scripts/smoke-concat-ffmpeg.mjs — 回归：ffmpegConcat 必须复用调用方探测到的 bin
 *
 * 背景（实验 L1-b 抓到）：runConcat 用 detectFfmpeg({roots:[root,packageRoot]}) 能向上层目录
 * 找到 ffmpeg，于是选 ffmpeg 后端；但 ffmpegConcat 内部又调了一次**无参** detectFfmpeg()（只看
 * PATH），拿不到同一个 bin 就抛 `concat-no-ffmpeg` —— ComfyUI 纯节点兜底永远不可达。
 *
 * 本测试用 stub ffmpeg（不在 PATH 上）证明：只要把 bin 传进去，拼接就能跑完。
 * 用法：node scripts/smoke-concat-ffmpeg.mjs
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, writeFileSync, chmodSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ffmpegConcat, ffmpegConform } from '../lib/concat.js'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
let passed = 0
const ok = (cond, name) => { assert.ok(cond, name); passed++; console.log('  ok -', name) }

const dir = mkdtempSync(join(tmpdir(), 'dsh-svs-concat-smoke-'))
try {
  // stub ffmpeg：-version 返回 0；否则把最后一个参数当输出文件写出来
  const stub = join(dir, 'fake-ffmpeg')
  writeFileSync(stub, `#!/bin/sh
if [ "$1" = "-version" ]; then echo "ffmpeg version stub"; exit 0; fi
for last; do :; done
printf 'stub-output' > "$last"
exit 0
`)
  chmodSync(stub, 0o755)

  const a = join(dir, 'a.mp4')
  const b = join(dir, 'b.mp4')
  const out = join(dir, 'out.mp4')
  writeFileSync(a, 'a')
  writeFileSync(b, 'b')

  const r = await ffmpegConcat([a, b], out, stub)
  ok(r && r.reencoded === false, '显式传 bin 时走 stream copy 路径')
  ok(existsSync(out) && readFileSync(out, 'utf8') === 'stub-output', '产物由传入的 bin 生成')

  // conform（D5）：同样是「保比例铺满 + 居中裁」，且必须走调用方探测到的 bin
  const outC = join(dir, 'out-conform.mp4')
  await ffmpegConform(stub, a, outC, { w: 1080, h: 1920 })
  ok(existsSync(outC), 'ffmpegConform 用传入 bin 生成产物')
  const concatSrc = readFileSync(join(root, 'lib/concat.js'), 'utf8')
  ok(/force_original_aspect_ratio=increase,crop=\$\{bw\}:\$\{bh\}/.test(concatSrc), 'conform 用「铺满+居中裁」而不是拉伸')
  const libSrc = readFileSync(join(root, 'lib/index.js'), 'utf8')
  ok(/await ffmpegConform\(ffmpegBin/.test(libSrc), 'runConcat 把 ffmpegBin 传给 ffmpegConform')
  ok(/conform: \{ type: 'string'/.test(libSrc), 'video_concat 暴露 conform 参数')

  // 调用点文本断言：runConcat 必须把探测到的 bin 传下去
  const lib = readFileSync(join(root, 'lib/index.js'), 'utf8')
  ok(/ffmpegConcat\([^\n]*ffmpegBin\)/.test(lib), 'runConcat 把 ffmpegBin 传给 ffmpegConcat')
  ok(/export async function ffmpegConcat\(absPaths, outAbsPath, binArg\)/.test(readFileSync(join(root, 'lib/concat.js'), 'utf8')), 'ffmpegConcat 接受外部 bin')
  // v1.23：拼接前的项目配置门（R15 混档 / R16 交付路线未落实）
  ok(/concat-mixed-tier/.test(lib), 'runConcat 有混档门（R15）')
  ok(/concat-delivery-unmet/.test(lib), 'runConcat 有交付路线门（R16）')
  ok(/allowMixed/.test(lib) && /allowUnrefined/.test(lib), 'video_concat 暴露 allowMixed / allowUnrefined')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n✓ smoke-concat-ffmpeg：${passed} 项通过`)
