# 03 · 项目侧盘点：权重清单、体积、下载源、运行依赖与显存边界

> 调研日期 **2026-11-13**，分支 `feat/autodl-cloud-image`，仓库基线 `workflows/*.json` 共 **81 份**清单。
> 本文只写**项目侧事实**（代码 + 文档 + 上游仓库 API 读数），不写 AutoDL 平台能力、不写最终方案。
> 体积一律给 **GB（十进制，1e9）**，括注 GiB；两者差异约 7%（例：16.1 GiB ↔ 17.29 GB）。
> 标注约定：`[代码]` = 仓库代码行；`[文档]` = 仓库 docs；`[上游]` = 2026-11-13 经 `hf-mirror.com` 模型 API 读到的文件字节数；**`推算`** = 无一手数字，按参数/位宽或同类文件推。

---

## 0. 结论先行（给方案侧的输入）

1. **「默认工作清单」≠ 任务书假设的画像**：在**没有任何配置**（无 `preferred` / `tiers` / `pins` / `strategies`）时，`image.text2image` / `image.image2image` 的隐式默认是 **FLUX 2 家族**（`flux-text2image-*` / `flux2-img2img-*`），不是 Qwen-Image 2.1。原因是隐式默认取「priority 降序 → 无加速优先 → **id 升序**」的首个，`flux-…` < `qwen-…`（`lib/index.js:2123-2131`，`lib/index.js:2412`；README 亦写明族表里 FLUX 是「默认图片实现」`README.md:187`）。
2. **FLUX 一套 74.4 GB，Qwen 一套 17.3 GB**。也就是说：**换掉图片默认实现，能省 57.1 GB**。这是本次镜像里最大的单个体积决策，比任何「淘汰策略」都值钱（见 §5）。
3. **默认全能力集合 = 179.97 GB / 167.6 GiB**（23 个文件）；**只求「出片」（图片三档 + H3 视频三档）= 145.68 GB（FLUX）/ 88.58 GB（Qwen）**；**全量 39 个文件 = 231.39 GB / 215.5 GiB**。
4. **H3 视频是硬底座**：两个 base（ref2va / fl2va）各 **20.97 GB**，加上 CLIP **15.69 GB** 与两套 turbo LoRA，视频三档（ref2v + i2v）合计 **71.29 GB**——这部分**不可能再压**（ref2v 与 i2v 是两个不同 base，换 base 必须重载；`[文档] docs/benchmarks.md:91`、`docs/minimax-h3-video-benchmark.md:41`）。
5. **有 1 个权重在公开仓库里找不到同名文件**：`minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors`（i2v `fast` 档 LoRA）。其余 38 个都能定位到上游仓库+路径（§4）。
6. **最低可用卡型**：24GB 只能稳跑 `fast`（832×480）+ 全部后处理；**1344×768 全档建议 ≥32GB**（外部同构实测峰值 31.3 GB）；**生成内 2K 建议 ≥48GB**（16:9）；**1:1 / 124 帧 2K 与 Open-H3 2K 重生成要 80GB**（§6）。
7. **插件没有任何「权重路径」配置项**：`DSH_SVS_*` 只能改**文件名**，不能改**目录**；ComfyUI 只认自己的 `models/` 搜索路径（§7.3）。⇒ 镜像里的权重**必须落到 ComfyUI 的 models 树**，靠 env 重定向目录是不可能的。

---

## 1. 事实基础：清单（manifest）模型

### 1.1 81 份清单的字段与统计

每份 `workflows/*.json` 的关键字段（`[代码] lib/manifest.js:96-509` 校验）：

| 字段 | 语义 | 备注 |
|---|---|---|
| `id` | 实现 id（唯一） | 小写 `[a-z0-9._-]` |
| `capability` | 能力词汇（10 个在用） | `lib/manifest.js:25-47` |
| `tier` | `fast`/`balanced`/`quality`；缺省=未分档 | `lib/manifest.js:54` |
| `group` | **家族**（配置面的选择单位） | `lib/index.js:2131` `groupNameOf` |
| `priority` | 隐式默认可选性的唯一开关 | 降序排序，负数靠后 |
| `accel` | 加速标签（加速实现排在同 priority 之后） | `lib/index.js:2125-2127` |
| `internal` | 诊断清单，**完全不参与解析** | `lib/index.js:2135` |
| `requiresNodes` | 节点可用性预检 | `lib/index.js:2211-2224` |
| `estSeconds` | 耗时估算（文档/实测回填） | 全部列于 §2 |
| `assets` | **权重槽**：`{key: {kind, default, env, label}}` | `lib/manifest.js:157-170` |
| `resolution` / `resolutionLock` / `upscale` / `regenerate` | 尺寸契约 | `lib/manifest.js:266-501` |

清单盘点（脚本统计自 `workflows/*.json`）：

| 维度 | 值 |
|---|---|
| 清单数 | **81** |
| capability | `audio.music`、`image.crop`、`image.from_video`、`image.image2image`、`image.text2image`、`video.image2video`、`video.interpolate`、`video.reference2video`、`video.regenerate`、`video.upscale` |
| group（家族） | 15 个 + 1 个 `undefined`（`minimax-music3`/`image-crop`/`extract-frame` 未声明 group，按 `id` 自成家族） |
| 分档分布 | `video.reference2video` **31** 份（含 1 份 `internal` 诊断清单）、`video.image2video` 24 份、`image.text2image` 8 份、`image.image2image` 6 份、`video.upscale` 5 份、`video.regenerate` 3 份、`audio.music` / `image.crop` / `image.from_video` / `video.interpolate` 各 1 份 |
| **去重后的权重文件** | **39 个** |
| 资产 `kind` 取值 | `checkpoint` / `clip` / `vae` / `lora` / `other`（`lib/manifest.js:77` `ASSET_KINDS`） |

### 1.2 关键纠偏：`kind` 与 ComfyUI 目录**没有代码映射**

- `ASSET_KINDS`（`lib/manifest.js:77`）只是**字段合法性枚举**；仓库里**不存在** `kind → models/<subdir>` 的映射表。`grep -rn "models/" lib/*.js` 只命中一条注释：`lib/index.js:144-145`（PDD 权重**必须**放 `models/pdd_acc/`，因为节点只从该目录取）。
- 目录信息只存在于 **`assets.*.label` 的散文**（如「放 models/pdd_acc/」）与文档（`USER-MANUAL.md:148-198`、`docs/video-upscale.md:322-333`、`docs/video-regenerate.md:160-200`）。
- 因此：**落盘目录必须按「加载节点」判断**，不能按 `kind` 猜。§3 给出逐文件目录（有文档依据的标 `[文档]`，纯约定的标 `约定`）。

### 1.3 资产解析链：env > assetOverrides > default

`[代码] lib/manifest.js:516-525`：

```js
export function resolveAssets(m, assetOverrides = {}) {
  for (const [key, a] of Object.entries(m.assets || {})) {
    let v = a.default || ''
    if (assetOverrides[key]) v = assetOverrides[key]
    if (a.env && process.env[a.env]) v = process.env[a.env]   // ← env 最优先
    out[key] = v
  }
}
```

覆盖优先级（完整链）：**`assets[key].env` 的进程环境变量 > 直接 `assetOverrides[key]`（`lib/index.js:1897-1910`）> 旧 `models.*` 键（`LEGACY_MODEL_ASSET_MAP`，`lib/index.js:1874-1883`）> 清单 `default`**。
注意 `resolveAssets` 返回的是**纯文件名**，最终写到 ComfyUI 图的 `unet_name`/`clip_name`/`vae_name`/`lora_name` 字段上（`lib/manifest.js:663-672`），**由 ComfyUI 在自己的模型搜索路径里解析**。

---

## 2. ① 默认工作清单（无配置时每个 capability × tier 实际选中哪份）

解析算法（逐层短路，`lib/index.js:2328-2414`）：
`显式 implementation（仅内部通道）` → `cfg.pins[capability]`（`:2336`）→ `cfg.tiers[capability][tier]` / 用户策略快照（`:2345`）→ `cfg.preferred[capability]` 的**家族序**（`:2385`）→ **候选序首个**（`:2412`）。
候选排序 `[代码] lib/index.js:2123-2131`：`priority` 降序 → **无 `accel` 优先** → `id` 升序；`internal` 清单被排除（`:2135`）。
未指定档位时默认 `quality`（`[代码] lib/index.js:166` `DEFAULT_TIER`）。

| capability | tier | **隐式默认实现** | priority | 交付尺寸 / 说明 | estSeconds |
|---|---|---|---|---|---|
| `image.text2image` | fast | `flux-text2image-fast` | 0 | 长边 1024（1024×576） | 4 |
| | balanced | `flux-text2image-balanced` | 0 | 长边 1344 | 6 |
| | quality | `flux-text2image-quality` | 0 | 长边 2048（2048×1152） | 45 |
| `image.image2image` | fast | `flux2-img2img-fast` | 0 | 跟随参考图，预算 0.5MP | 3 |
| | balanced | `flux2-img2img-balanced` | 0 | 1MP | 8 |
| | quality | `flux2-img2img-quality` | 0 | 2MP | 30 |
| `image.crop` | —（未分档） | `image-crop` | 0 | 纯像素裁切，**零权重** | — |
| `image.from_video` | —（未分档） | `extract-frame` | 0 | 抽帧，**零权重** | — |
| `video.reference2video` | fast | `minimax-h3-ref2v-fast` | 0 | 832×480，4 步 | 24.6 |
| | balanced | `minimax-h3-ref2v-balanced` | 0 | 1344×768，8 步 | 166.3 |
| | quality | `minimax-h3-ref2v-quality` | 0 | 1344×768，20 步 | 396.6 |
| `video.image2video` | fast | `minimax-h3-i2v-fast` | 0 | 832×480，4 步 | 26.1 |
| | balanced | `minimax-h3-i2v-balanced` | 0 | 1344×768，8 步 | 177 |
| | quality | `minimax-h3-i2v-quality` | 0 | 1344×768，20 步 | 394.8 |
| `video.upscale` | quality | `video-upscale-x2` | 0 | 源 ×2（像素 CNN） | 261.6 |
| `video.interpolate` | quality | `video-interpolate-rife` | 0 | 时长不变，×2 起 | 22 |
| `video.regenerate` | quality | `open-h3-regenerate-2k` | **−30** | 1080p / 2K 网格 | 557 |
| `audio.music` | —（未分档） | `minimax-music3` | 0 | 44.1 kHz 立体声 | — |

> ⚠️ **两处与直觉不符，必须记录**：
> ① **图片默认是 FLUX**（见 §0-1）。Qwen-Image 2.1 三档（`qwen-image-21-t2i-*`）与 PE 变体、i2i 三档都只是**候选**，没有配置时不会被选中。
> ② **`priority<0` 并不等于「永不被选」**：README 写「想永不被选为隐式默认就写负数 priority」`README.md:354`，但代码只做**排序**并取 `cands[0]`（`lib/index.js:2123-2131`、`:2412`）。`video.regenerate` 的 3 份候选**全是负数**（−30 / −31 / −96），于是 `open-h3-regenerate-2k`（−30）仍然是隐式默认。**例外是 `internal: true` 的 `minimax-h3-ref2v-sol-stats`，它被真正排除。**

### 2.1 未分档能力的兼容路径

`video.reference2video` 里存在一份 `minimax-h3-ref2v-sol-stats`（`internal: true`），其他 9 个加权能力都已分档。未分档能力（`audio.music`、`image.crop`、`image.from_video`）走 `lib/index.js:2313-2330`：只按 `preferred` / 候选序取一个，**忽略请求的 tier** 并给 warning。

---

## 3. ② 家族权重矩阵（文件 → 目录 → 被谁用 → 体积）

### 3.1 家族 × 档位 × 权重槽

| 家族（group） | 清单 | tier | 资产槽 → 文件 | 是否需要额外节点 |
|---|---|---|---|---|
| `flux-text2image` | 3 份（fast/balanced/quality） | 全 | `unet`→`flux2_dev_fp8mixed`、`clip`→`mistral_3_small_flux2_bf16`、`vae`→`flux2-vae` | 否（仅 core） |
| `flux2-img2img` | 3 份 | 全 | 同上 + `vae`→`full_encoder_small_decoder`（**i2i 专用 VAE**）+ `turbo_lora`→`Flux_2-Turbo-LoRA_comfyui`（**仅 fast 档图里真引用**） | 否 |
| `qwen-image-21-t2i` | 3 份 | 全 | `unet`→`qwen_image_2.1_int8_convrot`、`clip`→`qwen3vl_8b_int8_convrot`、`vae`→`qwen_image_2.1_vae_bf16` | **ComfyUI ≥ v0.37.0**（`TextEncodeQwenImage21`） |
| `qwen-image-21-t2i-pe` | 2 份（balanced/quality） | — | 同上 + `pe`→`qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot` | 同上（+`TextGenerate`/`JsonExtractString`） |
| `qwen-image-21-i2i` | 3 份 | 全 | 同 t2i 三件 | 同上 + `QwenImage21Cache` |
| `minimax-h3-ref2v`（标准） | 3 份 | fast/balanced/quality | `unet`→`minimax_h3_ref2va_pruned_int8_convrot`、`clip`→`qwen3vl_32b_minimax_h3_nvfp4_awq`、`vae`→`minimax_h3_video_vae_fp16`、`audio_vae`→`minimax_h3_audio_vae_fp32`、`fast_lora`→`…ref2v_turbo_4step_v0.1_comfyui_bf16`（fast）、`lora_8step`→`…ref2v_turbo_8step_v1.0_768p_comfyui_bf16`（balanced） | 否 |
| `minimax-h3-ref2v`（`-sol` / `-pdd-sol`） | 3 份 | balanced/quality | 同上（无额外权重） | **第三方 `ComfyUI-SolAttn-Ampere`**（`SolAttnMiniMaxH3`）——**`requiresNodes` 完全没声明**，缺包时预检不报（§7.2.1） |
| `minimax-h3-ref2v`（`-pdd` / `-pdd-sol`） | 2 份 | balanced | 同上 + `pdd`→`minimax_h3_ref2va_pdd_acc_8step_comfyui` | **`ComfyUI-MiniMax-H3-PDD-Acc`** |
| `minimax-h3-ref2v`（`-pika`） | 1 份 | balanced | 同上但 `vae`→`minimax_h3_video_vae_int8_convrot`、`lora_pika`→`pika_h3_flex_ref2va_v1_bf16` | 否 |
| `minimax-h3-ref2v-ctx` | 17 份（fast/balanced/quality × pdd/pika/solvae/2k 组合） | 全 | 同标准族（ctx 只多节点，不多权重） | **`ComfyUI-H3-Motion-Context`**（`MiniMaxH3MotionContext{,LoadLatent,SaveLatent,Trim}`） |
| `minimax-h3-ref2v-ctx-2k` | 6 份 | fast/balanced/quality | 同 ctx + `latent_upscaler`→`minimax_h3_latent_upscaler_3d_conv_v1_bf16` | **`Comfyui_Minimax_h3_latent_Upscaler`** |
| `minimax-h3-ref2v-hires` | 1 份 | quality | 同标准族（**无新增权重**；两遍共用一个 UNet） | `MiniMaxH3AVLatentUpscaleBy`（见 §5.2 归属存疑） |
| `minimax-h3-i2v`（标准/`-sol`/`-pdd`/`-pika`） | 4 份 | fast/balanced/quality | `unet`→`minimax_h3_fl2va_pruned_int8_convrot`（**与 ref2v 不是同一 base**）、`fast_lora`→`minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy`、`lora_8step`→`…fl2v_turbo_8step_v1.0_768p_comfyui_bf16`、`pdd`→`minimax_h3_fl2va_pdd_acc_8step_comfyui`、`lora_pika`→`pika_h3_flex_fl2va_v1_bf16` | 同 ref2v 分支配对 |
| `minimax-h3-i2v-ctx` / `-hires` | 15 份 | 全 | 同 i2v 标准族 | 同 ctx / hires |
| `minimax-h3-regenerate` | 3 份 | quality | `regenerate_lora`→`open_h3_regenerate_2k_lora`、`sharp_curves`→`sharp_curve_branches`、`vae_decode`→`sol_h3_vae`、`latent_upscaler`→`minimax_h3_latent_upscaler_3d_conv_v1_bf16`、`curve_table`→**复用 `minimax_h3_ref2va_pruned_int8_convrot`**（只读 32 KB 的 `adaln_t_table`）+ fl2va/clip/vae/audio_vae | **`ComfyUI-Open-H3-Regenerate`** |
| `video-upscale` | 5 份 | quality | `upscale_x2/x4`→`RealESRGAN_x2.pth`/`_x4.pth`；`seedvr2_dit`/`seedvr2_vae`；`relayvsr_dit`/`relayvsr_vae`（×2 与 ×4 两套） | 像素：core；SeedVR2：core（PR #14424）；RelayVSR：**core PR #17511 + comfy-kitchen ≥ 0.2.41** |
| `video-interpolate` | 1 份 | quality | `vfi_weights`→`rife_v4.25` | core `FrameInterpolate` |
| （无 group）`minimax-music3` | 1 份（未分档） | — | `unet`/`clip`/`vae` 三件 | core 音频节点 |
| （无 group）`image-crop` / `extract-frame` | 2 份 | — | **零权重** | core |

### 3.2 一张表看完：39 个权重文件

体积列来源：`[上游]` = 2026-11-13 `hf-mirror.com/api/models/<repo>?blobs=true` 的 `size` 字段；`[文档]` = 仓库文档已记录且与上游一致/可交叉；`推算` = 无一手数字。

| # | 文件 | 目录（依据） | 体积 | 被哪些家族用 | 上游仓库 |
|---|---|---|---|---|---|
| 1 | `flux2_dev_fp8mixed.safetensors` | `diffusion_models`（`[文档]` ComfyUI 官方模板） | **35.46 GB** | flux t2i / flux2 i2i | `Comfy-Org/flux2-dev` `split_files/diffusion_models/` |
| 2 | `mistral_3_small_flux2_bf16.safetensors` | `text_encoders`（同上） | **35.58 GB** | 同上 | `Comfy-Org/flux2-dev` `split_files/text_encoders/` |
| 3 | `flux2-vae.safetensors` | `vae`（同上） | **0.34 GB** | flux t2i | `Comfy-Org/flux2-dev` `split_files/vae/` |
| 4 | `full_encoder_small_decoder.safetensors` | `vae`（同上） | **0.25 GB** | flux2 i2i | `black-forest-labs/FLUX.2-small-decoder` |
| 5 | `Flux_2-Turbo-LoRA_comfyui.safetensors` | `loras`（约定） | **2.76 GB** | flux2 i2i（**仅 fast 档真引用**） | `ByteZSzn/Flux.2-Turbo-ComfyUI` |
| 6 | `qwen_image_2.1_int8_convrot.safetensors` | `diffusion_models` | **7.26 GB** | qwen t2i / t2i-pe / i2i | `Comfy-Org/Qwen-Image-2.1` `diffusion_models/` |
| 7 | `qwen3vl_8b_int8_convrot.safetensors` | `text_encoders` | **9.35 GB** | 同上 | `Comfy-Org/Qwen-Image-2.1` `text_encoders/` |
| 8 | `qwen_image_2.1_vae_bf16.safetensors` | `vae` | **0.68 GB** | 同上 | `Comfy-Org/Qwen-Image-2.1` `vae/` |
| 9 | `qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors` | `text_encoders` | **9.47 GB** | qwen t2i-**pe** 两档 | `Comfy-Org/Qwen-Image-2.1` `text_encoders/` |
| 10 | `minimax_h3_ref2va_pruned_int8_convrot.safetensors` | `diffusion_models` | **20.97 GB** | 全部 ref2v 系 + Open-H3 `curve_table` | `Comfy-Org/MiniMax-H3` `diffusion_models/` |
| 11 | `minimax_h3_fl2va_pruned_int8_convrot.safetensors` | `diffusion_models` | **20.97 GB** | 全部 i2v 系 + Open-H3 重生成 base | 同上 |
| 12 | `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` | `text_encoders` | **15.69 GB**（文档 14.61 GiB） | **所有** H3 清单（58 处引用） | 同上 |
| 13 | `minimax_h3_video_vae_fp16.safetensors` | `vae` | **5.21 GB** | H3 默认视频 VAE（43 处引用） | 同上 |
| 14 | `minimax_h3_video_vae_int8_convrot.safetensors` | `vae` | **2.81 GB**（Comfy-Org）/ 3.17 GB（Kijai 版） | `-pika` 系清单（14 处）+ 文档推荐的 P0 加速件 | 同上 / `Kijai/MiniMax-H3-experimental` |
| 15 | `minimax_h3_audio_vae_fp32.safetensors` | `vae` | **0.61 GB** | 全部 H3 清单（57 处） | `Comfy-Org/MiniMax-H3` `vae/` |
| 16 | `minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors` | `loras` | **1.96 GB** | ref2v `fast`（及 quality 清单里声明但未引用的死槽） | `Comfy-Org/MiniMax-H3` `loras/`、`lightx2v/Minimax-h3-Turbo` |
| 17 | `minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors` | `loras` | **1.96 GB** | ref2v `balanced` | `lightx2v/Minimax-h3-Turbo` |
| 18 | `minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors` | `loras` | **≈1.96 GB（推算）** | i2v `fast` | ⚠️ **未找到同名上游文件**（见 §4.2） |
| 19 | `minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors` | `loras` | **1.96 GB** | i2v `balanced` | `lightx2v/Minimax-h3-Turbo` |
| 20 | `minimax_h3_ref2va_pdd_acc_8step_comfyui.safetensors` | **`pdd_acc`**（`[代码] lib/index.js:144-145` 强制） | **1.66 GB** | ref2v `-pdd*` | `aptech0081/MiniMax-H3-Acc-LoRAs-ComfyUI` |
| 21 | `minimax_h3_fl2va_pdd_acc_8step_comfyui.safetensors` | **`pdd_acc`** | **1.66 GB** | i2v `-pdd*`（含 2k-pdd2） | 同上 |
| 22 | `pika_h3_flex_ref2va_v1_bf16.safetensors` | `loras` | **1.96 GB**（=1,956,172,304 B，`[文档]`） | ref2v `-pika*`（9 处） | `Comfy-Org/MiniMax-H3` `loras/` |
| 23 | `pika_h3_flex_fl2va_v1_bf16.safetensors` | `loras` | **1.96 GB** | i2v `-pika*`（5 处） | 同上 |
| 24 | `sol_h3_vae.safetensors` | `vae` | **6.47 GB** | `-solvae` 变体 + Open-H3 重生成解码器 | `Efficient-Large-Model/Sol-H3-VAE` |
| 25 | `minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors` | **`latent_upscale_models`**（`[文档] docs/video-regenerate.md:193`） | **0.69 GB** | 全部 `-2k` 系 + 重生成 | `Efficient-Large-Model/Open-H3-Regenerate-2K` `latent_upsampler/` |
| 26 | `open_h3_regenerate_2k_lora.safetensors` | `loras` | **12.45 GB** | `video.regenerate` 3 份 | 同上 `lora/` |
| 27 | `sharp_curve_branches.safetensors` | `loras` | **1.24 GB** | 同上 | 同上 `lora/` |
| 28 | `RealESRGAN_x2.pth` | `upscale_models` | **0.067 GB** | `video-upscale-x2`（默认超分） | `ai-forever/Real-ESRGAN` |
| 29 | `RealESRGAN_x4.pth` | `upscale_models` | **0.067 GB** | `video-upscale-x4` | 同上 |
| 30 | `seedvr2_3b_int8_convrot.safetensors` | `diffusion_models` | **3.46 GB** | `video-upscale-seedvr2-3b` | `Comfy-Org/SeedVR2` |
| 31 | `seedvr2_ema_vae_fp16.safetensors` | `vae` | **0.50 GB** | 同上 | 同上 |
| 32 | `relayvsr_x2_lightx2v_int8_convrot.safetensors` | `diffusion_models` | **5.16 GB** | `video-upscale-relayvsr-x2` | `Comfy-Org/RelayVSR` |
| 33 | `relayvsr_x4_int8_convrot.safetensors` | `diffusion_models` | **5.16 GB** | `-relayvsr-x4` | 同上 |
| 34 | `relayvsr_flash_vae_x2_fp32.safetensors` | `vae` | **0.13 GB** | `-relayvsr-x2` | 同上 |
| 35 | `relayvsr_flash_vae_x4_fp32.safetensors` | `vae` | **0.13 GB** | `-relayvsr-x4` | 同上 |
| 36 | `rife_v4.25.safetensors` | **`frame_interpolation`**（`[文档]` label + `docs/fps-interpolation.md:240`） | **0.02 GB**（21.6 MB） | `video-interpolate-rife` | `Comfy-Org/frame_interpolation` `frame_interpolation/` |
| 37 | `minimax_music3_dit_fp16.safetensors` | `diffusion_models` | **4.58 GB** | `audio.music` | `Comfy-Org/MiniMax-Music-3` |
| 38 | `minimax_music3_text_encoder_pruned_int8_convrot.safetensors` | `text_encoders` | **8.57 GB** | 同上 | 同上 |
| 39 | `minimax_music3_dav.safetensors` | `vae` | **0.21 GB**（206.7 MB） | 同上 | 同上 |

> **目录约定的三条硬事实**（镜像里必须照做，否则 loader 下拉里看不到文件）：
> 1. `pdd_acc` 是**唯一**有代码注释强制的目录（`lib/index.js:144-145`）。
> 2. `latent_upscale_models` 与 `frame_interpolation` 是**非默认子目录**，靠 label/文档记录（`minimax_h3_latent_upscaler_*` 若放进 `diffusion_models/`，`LatentUpscaleModelLoader` 的下拉里没有它）。
> 3. 新旧 ComfyUI 目录名不同：`diffusion_models`↔`unet`、`text_encoders`↔`clip`（`USER-MANUAL.md:148`）。

### 3.3 声明了但图里没用到的资产槽（可以不下，但清单默认值会「解析」出文件名）

脚本比对 `assets` 声明 vs `graph`/`modes.loras` 引用，发现 **17 份清单存在「声明未引用」槽**：

| 清单 | 未引用的槽 | 影响 |
|---|---|---|
| `flux2-img2img-balanced` / `-quality` | `turbo_lora` | 只有 fast 档真加载 LoRA；balanced/quality 不需要这 2.76 GB（但若整目录打包会一起进镜像） |
| 15 份 `*-quality*` / `*-hires` 的 H3 清单 | `fast_lora` | **quality 档 20 步不加载任何 turbo LoRA**；`fast_lora` 只服务 fast 档。⇒ 「H3 三档」的 LoRA 需求是 **fast 2 个 + balanced 2 个**，quality 档 0 个 |

> 结论：按「清单全部 assets」算体积会**高估**；按「graph 真引用」算，quality 档确实不需要 4 步 LoRA。本文 §5 的体积按**「该档实际会加载」**口径算。

---

## 4. ④ 下载源：文件名 → URL（或「未知」）

### 4.1 有公开源的 38 个文件

前缀统一为 `https://hf-mirror.com/<repo>/resolve/main/<path>`（**hf-mirror 可通，直连 huggingface.co 在测试机不通**，`[文档] docs/ref2va-shot-continuity-research.md:92`、`docs/research/pika-h3-flex-assessment.md:112`）。把 `hf-mirror.com` 换成 `huggingface.co` 即官方地址。

| 仓库 | 路径 | 覆盖的文件 |
|---|---|---|
| `Comfy-Org/MiniMax-H3` | `diffusion_models/` `text_encoders/` `vae/` `loras/` | #10~#16、#22、#23、#14（int8 VAE 的 Comfy-Org 重打包版） |
| `lightx2v/Minimax-h3-Turbo` | 根目录 | #17、#19（8 步 768p LoRA 的 `_comfyui_bf16` 版） |
| `aptech0081/MiniMax-H3-Acc-LoRAs-ComfyUI` | 根目录 | #20、#21（PDD，**必须放 `models/pdd_acc/`**） |
| `Efficient-Large-Model/Open-H3-Regenerate-2K` | `lora/` `latent_upsampler/` `vae_fast/` | #26、#27、#25 |
| `Efficient-Large-Model/Sol-H3-VAE` | 根目录 `sol_h3_vae.safetensors` | #24 |
| `Comfy-Org/Qwen-Image-2.1` | `diffusion_models/` `text_encoders/` `vae/` | #6、#7、#8、#9 |
| `Comfy-Org/flux2-dev` | `split_files/diffusion_models/` `split_files/text_encoders/` `split_files/vae/` | #1、#2、#3 |
| `black-forest-labs/FLUX.2-small-decoder` | 根目录 | #4 |
| `ByteZSzn/Flux.2-Turbo-ComfyUI` | 根目录 | #5 |
| `Comfy-Org/SeedVR2` | `diffusion_models/` `vae/` | #30、#31 |
| `Comfy-Org/RelayVSR` | `diffusion_models/` `vae/` | #32~#35 |
| `Comfy-Org/frame_interpolation` | `frame_interpolation/` | #36 |
| `Comfy-Org/MiniMax-Music-3` | `diffusion_models/` `text_encoders/` `vae/` | #37~#39（**有 ModelScope 镜像**：`modelscope.cn/models/Comfy-Org/MiniMax-Music-3`，`[上游] ComfyUI 官方模板元数据`） |
| `ai-forever/Real-ESRGAN` | 根目录 `RealESRGAN_x2.pth` / `RealESRGAN_x4.pth` | #28、#29 |

辅证：`[文档] USER-MANUAL.md:196` 明写「H3 权重的 ComfyUI 重打包版本见 `Comfy-Org/MiniMax-H3`」；Open-H3 的两个 LoRA 与该放大器的完整 `wget` 命令见 `docs/video-regenerate.md:172-180`；`docs/video-upscale.md:322-333` 给了 RelayVSR 的安装序列（含 ComfyUI 提交 `63e5bf59` / `comfy-kitchen==0.2.41` / `comfyui-frontend-package==1.58.5`）。

### 4.2 ⚠️ 没有公开同名源的 1 个文件

| 文件 | 现状 | 可行处置（供方案侧参考，不是结论） |
|---|---|---|
| `minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors`（i2v `fast` 档，约 1.96 GB 推算） | 在 `Comfy-Org/MiniMax-H3`（5 个 LoRA）、`lightx2v/Minimax-h3-Turbo`（30 个文件，含 `minimax_h3_fl2v_turbo_4step_v0.1.safetensors` 1.38 GB 与 `…v1.0_768p_comfyui_bf16` 1.96 GB）、`Kijai/MiniMax-H3-experimental`（10+ 个文件）中**均无同名文件**。文件名里同时带 `lightx2v` 与 `comfy`，像是本机对「lightx2v 544p 4 步 LoRA」做的 ComfyUI 键名重打包/重命名。`[文档] docs/benchmarks.md:91` 只记录了「换成 `minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy`（+2GB）」这一事实，未记来源。 | ① 从**现网机器按 sha256 回溯**；② 用 `assetOverrides` / `DSH_SVS_H3_LORA_FL_FAST` 指向官方同为 4 步的 `minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16`（**但 shift 从 12/3 变 6/3，属结构性配对改变**，见 §5.2）；③ 私有分发。 |

其余「容易误判为缺源」但实际有源的：
- `minimax_h3_video_vae_int8_convrot`（2.81 GB，Comfy-Org 版）与 `Kijai` 版（3.17 GB）**是两个不同文件**，`[文档] docs/minimax-h3-acceleration-lora.md:269` 指的是 Kijai 版；
- `sol_h3_vae`：`Efficient-Large-Model/Sol-H3-VAE` 是 6.47 GB（= 上游 `vae_fast/fast_h3_vae_noncausal_24l`，`[文档] docs/video-regenerate.md:193` sha256 已核）；而 `Comfy-Org/MiniMax-H3` 另有 `vae/minimax_h3_sol_vae_fp16.safetensors` **3.6 GB**（同名不同物）——镜像里别混用；
- `RealESRGAN_x2.pth` / `_x4.pth` 在 `Comfy-Org/Real-ESRGAN` **只有** `RealESRGAN_x4plus.safetensors`（66.9 MB, 不同文件名），要 `_x2.pth`/`_x4.pth` 得走 `ai-forever/Real-ESRGAN`。

---

## 5. ③ 体积汇总

> 口径：**该档实际会加载的文件**（已剔除 §3.3 的死槽）；GB 十进制；估算项已标。

### 5.1 分块体积

| 块 | 组成（对应 §3.2 编号） | 体积 |
|---|---|---|
| **H3 视频三档（ref2v + i2v）** | #10 #11 #12 #13 #15 #16 #17 #18 #19 | **71.29 GB**（66.4 GiB） |
| ├ ref2v 三档独有 | ref2va 20.97 + 4 步 LoRA 1.96 + 8 步 LoRA 1.96 | 24.89 GB |
| ├ i2v 三档独有 | fl2va 20.97 + fl2v 4 步 ≈1.96 + fl2v 8 步 1.96 | 24.89 GB |
| └ 共享底座 | CLIP 15.69 + 视频 VAE 5.21 + 音频 VAE 0.61 | 21.51 GB |
| **FLUX 图片全套（= 代码默认）** | #1 #2 #3 #4 #5 | **74.39 GB**（69.3 GiB） |
| **Qwen 图片全套（配置切换后用）** | #6 #7 #8 | **17.29 GB**（16.1 GiB，与 `USER-MANUAL.md:186` 的 ≈16.1 GiB 一致） |
| **默认后处理 + 音乐** | #28（pixel ×2）+ #36（RIFE）+ #37~#39（Music3） | **13.45 GB** |
| **Open-H3 重生成族** | #24 快解码器 + #25 放大器 + #26 LoRA + #27 曲线 | **20.85 GB** |
| **变体件（非常规默认）** | #20 #21（PDD）+ #22 #23（Pika）+ #29（pixel ×4） | **7.31 GB** |
| **其余可选件** | #14 int8 视频 VAE 2.81、#30 #31 SeedVR2 3.96、#32~#35 RelayVSR 10.58、#9 Qwen PE 9.47 | 26.82 GB |

### 5.2 场景总量（**这是方案侧最该看的一张表**）

| 场景 | 文件数 | 体积 | 说明 |
|---|---|---|---|
| **S3 只求「出片」· 代码默认（FLUX + H3 三档）** | 14 | **145.68 GB**（135.7 GiB） | 不装音乐/超分/重生成也能跑完整片型流程 |
| **S4 只求「出片」· 换 Qwen（Qwen + H3 三档）** | 12 | **88.58 GB**（82.5 GiB） | 换掉图片默认实现即可，**省 57.1 GB** |
| **S1 代码默认 · 全能力**（S3 + 默认后处理 + 音乐 + 重生成） | 23 | **179.97 GB**（167.6 GiB） | 「不配置就能用到所有内置能力」的最小集合 |
| **S2 同 S1 但图片换 Qwen** | 21 | **122.87 GB**（114.4 GiB） | |
| **C 全量**（现仓库 39 个文件） | 39 | **231.39 GB**（215.5 GiB） | 含 PDD/Pika/solvae/2K/RelayVSR×2/SeedVR2/两套图片实现/全部音乐；不含任何「仓库之外的实验权重」（Singularity、w4a8、SeedVR2 7B 等） |

### 5.3 增量对账（从最小可用往上加，每步多花多少）

| 增量 | +体积 | 累计 |
|---|---|---|
| 基线：Qwen 图片三档 + H3 视频三档（= S4） | — | **88.58 GB** |
| + 默认后处理与音乐（pixel ×2 / RIFE / Music3） | +13.45 | 102.03 GB |
| + Open-H3 重生成族（快解码器/放大器/LoRA/曲线） | +20.85 | 122.88 GB（≈S2） |
| + 把图片换成 FLUX（代码默认走这条） | +57.10 | 179.98 GB（≈S1） |
| + PDD 两档 + Pika 两档 + pixel ×4 | +7.31 | 187.29 GB |
| + SeedVR2（3B） | +3.96 | 191.25 GB |
| + RelayVSR ×2/×4 | +10.58 | 201.83 GB |
| + int8 视频 VAE（`-pika` 系清单要它） | +2.81 | 204.64 GB |
| + Qwen PE 改写器（两档） | +9.47 | 214.11 GB |
| + Qwen 图片三档（若与 FLUX 并存） | +17.29 | **231.40 GB ≈ C 全量** |

**敏感性**：S3/S4/S1/S2/§5.3 里 `#18` 按 1.96 GB 推算；若它实际是 1.38 GB（lightx2v 非 comfy 版大小），各场景各减 0.58 GB，不影响任何结论。

---

## 6. ⑥ 显存实测与「最低可用卡型」

### 6.1 一手数据（仓库内实测与外部同构实测）

| 场景 | 交付 / 帧数 | 峰值 | 出处 |
|---|---|---|---|
| H3 原生 int8 8 步（外部，RTX 5090 **32GB**） | 1344×768 / 73 帧 | **31.3 GB** | `[文档] docs/upscale-latency-optimization-research.md:74`（引 Chaosyn，2026-11） |
| H3 两阶段 1.5× / 2.0×（同上） | 2016×1152 / 2688×1536 | 29.5 / 30.8 GB；**2.0× 换 Turbo 首遍 → OOM** | 同上 `:75-77` |
| H3 int8 常驻（社区，RTX 4090 **24GB**） | 5s 片段 | 全程常驻 **22.67 GiB**；**10s 可能在 VAE 解码处卡死** | `[文档] docs/i2v-vs-ref2v-and-model-comparison.md:165` |
| H3 distilled（社区，RTX 3090 24GB） | 5s | ≈2.5 min（可用，但慢） | 同上 `:164` |
| 生成内 2K（`-ctx-quality-pdd2-2k`，本机 80GB 级） | 2688×1536 / 124 帧 | **17.3 GiB**（另一口径下 base 7.9 / PDD 8.1 GiB） | `[文档] docs/2k-pdd-ab-verdict.md:81,86` |
| 生成内 2K · **1:1**（`-ctx-fast-2k`，本机） | 1664×1664 / 56 帧 → 124 帧 | 空闲 13.0 GiB → **124 帧仅剩 6.6 GiB（占用 72.6/79.2）**，且有一次被中断 | `[文档] docs/learned-latent-upscale-2k.md:162-168` |
| Open-H3 2K 重生成（本机 80GB） | 2560×1440 / 124 帧 | **≈57 GiB**；另一轮同机连跑 **≈80.8 / 82 GiB** | `[文档] docs/video-regenerate.md:111,249` |
| Open-H3 快解码器（外部） | 2K / 5s → 15s | 21 GB → 45 GB | `[文档] docs/research/open-h3-regenerate-2k.md:159` |
| 像素超分（外部，4090 24GB，LTX 同构链路） | 1080p→4K 各档 | **18.4 → 18.2 GB（几乎不随分辨率涨）**；4K 默认 tile 在 `vae_decode` 阶段 OOM | `[文档] docs/upscale-latency-optimization-research.md:268-277` |
| RelayVSR ×2 / ×4（本机 80GB） | 2688×1536 / 5376×3072 | 耗时 25.3 / 83.4s；**产物是 24–25 GB 级张量**（峰值未单列） | `[文档] docs/video-upscale.md:147,318` |
| SeedVR2 3B | — | 「**8GB 也能跑**（BlockSwap + Q8_0）」 | `[文档] docs/upscale-latency-optimization-research.md:375` |
| MiniMax Music 3 | 300s 上限 | 全精度 **<24 GB**，自动 CPU offload 后 ≈22 GB | `[文档] docs/research/music-generation-models.md:126` |
| 本机卡的绝对上限 | — | 总显存 **79.2 GiB（≈82 GB）**，即 80GB 级；架构 sm_80 单卡 | `[文档] docs/learned-latent-upscale-2k.md:163`、`docs/ref2va-shot-continuity-research.md:89` |

### 6.2 最低可用卡型（结论 + 依据）

> 口径：**「能完成一条 5.2s / 124 帧镜头」**。显存下限由**权重常驻**（UNet 20.97 + CLIP 15.69）与**激活**共同决定；ComfyUI 会把 TE 逐层换入换出，所以「能跑」与「好看」之间有灰色地带。

| 卡型 | 能跑什么 | 依据 / 状态 |
|---|---|---|
| **24 GB** | ✅ `fast` 档 832×480 全档（24.6–26.1s）；✅ 全部后处理（像素超分 18 GB 级、RIFE 0.02 GB、Music3 ≈22 GB）；✅ `image.*`（Qwen 三件 17.3 GB 常驻可控）**⚠️ 1344×768（balanced/quality）属灰色**：32GB 卡实测峰值已 31.3 GB，24GB 必然权重 spill；社区 4090 报告 10s 片段在 VAE 解码处卡死 | 外部实测 + 社区，**结论为推算**（没有 24GB 卡的一手 124 帧实测） |
| **32 GB** | ✅ 24GB 全部；✅ **1344×768 三档**（外部 73 帧峰值 31.3 GB，余量薄）；❌ 生成内 2K（两阶段 2.0× 在该卡上已 OOM） | `docs/upscale-latency-optimization-research.md:74-77` |
| **40 GB** | ✅ 32GB 全部 + 余量；⚠️ **生成内 2K（16:9）大概够**（首遍 1344×768 + 3D latent×2 精修在 ≈500k token 上跑；1:1 的 72.6 GiB 明确不够） | 2K 峰值只有 1:1/16:9 两个实测点，中间档**未测 ⇒ 推算** |
| **48 GB** | ✅ 1344×768 全档 + 生成内 2K（16:9）+ SeedVR2/RelayVSR 超分 + Music3；❌ **1:1 × 124 帧 2K**（72.6 GiB）、❌ **Open-H3 2K 重生成**（57 GiB 只是低位，另一轮 80.8 GiB） | 同上 + `docs/video-regenerate.md:111,249` |
| **80 GB** | ✅ **全部**，含 `-ctx-*-2k` 任意比例 124 帧、Open-H3 2K 重生成、RelayVSR ×4（5.4K） | 本机就是这一档，所有实测都在它上面取得 |

**三条容易被忽略的边界**：
- **图片侧的显存门槛**：FLUX 2 是 **35.46 GB UNet + 35.58 GB TE**（§3.2 #1/#2），24GB 卡上只能靠 ComfyUI 权重换入换出——社区普遍这么跑，但 `estSeconds` 45s（`workflows/flux-text2image-quality.json`）是**在大显存机器上**测的，24GB 上会明显更慢（**推算**，无本机实测）。Qwen 三件 17.29 GB 的显存足迹小得多：这是「换 Qwen」除省 57 GB 之外的**第二个理由**。
- **「能跑」不等于「能连续跑」**：`docs/video-regenerate.md:249` 记录同一台机器连跑时峰值从 57 GiB 抬到 **80.8/82 GiB**（碎片化 + 未释放），⇒ 80GB 卡跑重生成也要**逐镜重启/清显存**。
- **1:1 是独立的显存门槛**：同一份 `-fast-2k` 清单，16:9 从容、1:1 只剩 6.6 GiB 余量（`docs/learned-latent-upscale-2k.md:168`，且有一次被中断）；`constraints.maxDurationFramesByRatio` 字段就是为这个存在的（`lib/manifest.js:329-343`，**只声明不强制**——runner 不会拦，靠流程自律）。

---

## 7. ⑤ 运行依赖

### 7.1 ComfyUI / comfy-kitchen / torch

| 依赖 | 最低要求 | 由谁引入 | 出处 |
|---|---|---|---|
| **ComfyUI core** | ≥ **v0.37.0** | Qwen-Image 2.1（`TextEncodeQwenImage21`/`QwenImage21Cache`） | `[文档] README.md:188`、`workflows/qwen-image-21-t2i-*.json` note |
| | ≥ **0.42+** | 原生 `BlockSparseAttention`（**16 份**清单图里用它，13 份写进 `requiresNodes`；`-solattn` 家族走这条路，**不用**第三方 SolAttn） | `[文档] docs/research/pika-h3-flex-assessment.md:88` |
| | ≥ **v0.44.0** | `sol_h3_vae`（低版本 `VAELoader` 不认识该权重） | `[文档] docs/research/sol-h3-vae-ab.md:57`、`CHANGELOG.md:90` |
| | ≥ **v0.44.1** | 原生 `MiniMaxH3LatentUpscaleWithModel` + `LatentUpscaleModelLoader`（重生成 / 2K 放大链） | `[文档] docs/research/open-h3-regenerate-2k.md:31,244` |
| | **PR #17511**（2026-11-05 合入 master；本机 `63e5bf59`，可回滚 `v0.44.1`） | `RelayVSRConditioning` / `VSRDecode` | `[文档] docs/video-upscale.md:322-333` |
| | **PR #14424** | `SeedVR2Preprocess`/`Conditioning`/`PostProcessing`（不需要第三方包） | `[文档] docs/video-upscale.md:246-251` |
| **comfy-kitchen** | ≥ **0.2.41** | RelayVSR 的窗口注意力；低于此版本节点不存在 | `[文档] README.md:510`、`docs/video-upscale.md:331` |
| **comfyui-frontend-package** | == 1.58.5（与上面同一升级窗口） | RelayVSR 安装序列里钉的版本 | `[文档] docs/video-upscale.md:329` |
| **torch** | 实测环境 **2.15.0.dev+cu132**；隐性下限 **≥2.5**（`torch.compile(flex_attention)` 需要） | SolAttn（若用第三方）/ 原生稀疏 | `[文档] docs/minimax-h3-acceleration-lora.md:430`、`:314` |
| **CUDA** | 实测 cu13.2（驱动侧）；**不需要 nvcc**（除非要装 SageAttention） | — | 同上 `:409-419` |
| **Python** | 实测 **3.14.4** | — | 同上 `:314` |
| **ffmpeg** | 需要（拼接零重编码、非整数倍补帧、抽音轨）；可用 `DSH_SVS_FFMPEG` 指定 | `[代码] lib/index.js:116` | |

> **这套版本要求不是「越新越好」而是一条窄走廊**：0.44.0（sol_vae）< 装 PR #17511 的 master < 之后 core 又演进了。镜像必须**钉住一个具体提交**（本机实测 = `63e5bf59` + `comfy-kitchen 0.2.41` + `comfyui-frontend-package 1.58.5`），否则 `requiresNodes` 预检会把一堆清单判成不可用（`[代码] lib/index.js:2211-2224`）。

### 7.2 custom_nodes 清单（按「谁需要」排序）

| 节点包 | 提供给谁 | 必需性 | 出处 |
|---|---|---|---|
| `ComfyUI-H3-Motion-Context`（NikoDemon80） | **34 份** `*-ctx-*` 清单的 `MiniMaxH3MotionContext{,LoadLatent,SaveLatent,Trim}`（其中**只有 17 份**写进 `requiresNodes`，见 §7.2.1） | **链式续接必需**（无它则 `continuity_from` 全部不可用） | `[文档] docs/shot-chain-continuity.md:32`、`docs/ref2va-shot-continuity-research.md:107,236` |
| `Comfyui_Minimax_h3_latent_Upscaler`（LBH-123-AI） | **10 份**清单的 `MinimaxH3LatentUpscaler3DRefineHandoff`（8 份 `*-2k` + 2 份 `*-ctx-*-pdd-2k`），`requiresNodes` 声明 11 份覆盖到 `LatentUpscaleModelLoader` | **生成内 >2K 必需** | `[文档] docs/learned-latent-upscale-2k.md:18`、`CHANGELOG.md:359` |
| `ComfyUI-Open-H3-Regenerate`（rdh9616） | `video.regenerate` 3 份（`OpenH3Regen*`、`OpenH3LoadRefinedLatent`） | **重生成必需**；但 balanced 清单的「存 draft latent」是**旁路可选**（缺包时 runner 摘除并告警，照常出片） | `[文档] docs/video-regenerate.md:170-189`、`README.md:496` |
| `ComfyUI-MiniMax-H3-PDD-Acc`（Jalen-Brunson） | `MiniMaxH3PDDAccApply/Scheduler`（**图里 12 份**，`requiresNodes` 只声明 8 份）+ `MiniMaxH3AVLatentUpscaleBy`（2 份 `-hires`） | **PDD 必需**；`MiniMaxH3AVLatentUpscaleBy` 的归属**存疑**（`hires` 文档说「只用内置节点，零安装」`docs/hires-two-pass-upscale.md:118`，而清单把它写进 `requiresNodes` ⇒ 要么 core 0.44.1 也有同名节点，要么 hires 实际依赖 PDD 包，需实测确认） | `[代码] 81 份清单 requiresNodes`、`[文档] docs/minimax-h3-acceleration-lora.md:546` |
| `ComfyUI-SolAttn-Ampere`（cicalooo） | `-sol` / `-pdd-sol` 共 **6 份**生产清单的 `SolAttnMiniMaxH3`（+1 份 `internal` 诊断的 `SolAttnStats`）；**图里 7 份，`requiresNodes` 只声明 1 份** | **不是默认必需**（默认各档都不选 `-sol`），但一旦把策略指向 `-sol` 就必须装。可用但脆弱：本机 sm_80 实测 768p 1.23–1.27×（`docs/minimax-h3-acceleration-lora.md:467`），而在 `cudaMallocAsync` + 2K 组合下会 abort（`:32`、`docs/2k-acceleration-variants-analysis.md:190-195`） | `[代码] requiresNodes`、`[文档]` 同上 |
| `ComfyUI-Manager` | 运维便利（装包/装模型） | 非必需 | `[文档] docs/ref2va-shot-continuity-research.md:91`（本机已装 V3.41） |
| 可选（未接入清单）：SageAttention（python 包，非节点）、KJNodes、ComfyMath、Impact-Pack、LTXVideo | — | 当前 81 份清单**都不需要** | `[文档] docs/ref2va-shot-continuity-research.md:91`（列的是机器上有的，不是插件依赖） |

#### 7.2.1 ⚠️ `requiresNodes` 声明不完整（`comfy_list_workflows`/预检会漏报）

把「图里实际出现的 class_type」与「`requiresNodes` 声明」逐份比对（脚本统计 81 份清单）：

| 节点族 | 图里用到 | `requiresNodes` 声明 | 缺口后果 |
|---|---|---|---|
| `MiniMaxH3MotionContext*` | **34** | 17 | 17 份 ctx 清单缺包时**预检不会报**，渲染时才在 ComfyUI 侧报 `node type not found` |
| `BlockSparseAttention`（core 0.42+） | **16** | 13 | 3 份（含 `-pika-lite-solattn-solvae`）漏声明 |
| `MiniMaxH3PDDAcc*` | **12** | 6 | 6 份漏声明（`requiresNodes` 里只统计 `Apply`，`Scheduler` 另算 2 份） |
| `SolAttnMiniMaxH3`（**第三方**） | **7** | 1 | 6 份 `-sol`/`-pdd-sol` 漏声明 ⇒ 缺包时**不会**在 `comfy_list_workflows` 置灰，跑起来才报 `node type not found`（`README.md:200-230` 明写要装） |
| `MinimaxH3LatentUpscaler3DRefineHandoff` / `LatentUpscaleModelLoader` | **13** | 11 | 2 份 `-ctx-*-pdd-2k` 漏声明 |
| `OpenH3Regen*` | 3 | 3 | —（完整） |
| `RelayVSRConditioning` / `VSRDecode` | 2 | 2 | —（完整） |
| `SeedVR2*` | 1 | 1 | —（完整） |
| `MiniMaxH3AVLatentUpscaleBy` | 2 | 2 | —（完整） |
| `OpenH3SaveRefinedLatent`（**有意不声明**） | **28 份** balanced 清单 | 0 | 设计如此：它是**旁路可选**依赖，缺包时 runner **从图里删掉该节点并告警**，balanced 照常出片（`[代码] lib/index.js:3285-3295`；`README.md:496`） |

> 机制依据：`checkAvailability` 只遍历 `m.requiresNodes`（`[代码] lib/index.js:2211-2224`），数组为空则直接判「可用」。所以**「预检没报缺节点」不等于「装齐了」**——镜像验收必须额外按上表「图里用到」列核对，或直接跑一遍 `comfy_list_workflows` 看各档是否置灰。
> 两个「看起来不需要其实需要」的坑：
> ① `OpenH3SaveRefinedLatent` 在 28 份 balanced 清单里**故意**不声明——它是可摘除的旁路依赖（`lib/index.js:3285-3295`），**别把它当缺节点报错**；
> ② `-sol`（第三方 SolAttn）与 `-solattn`（原生 BlockSparse）是**两条不同的路**，名字像但依赖完全不同：选了 `-sol` 就得装第三方包，选了 `-solattn` 只要 core ≥0.42。

> **必需/可选的分界线**：按「默认三档出片」这个最小目标看，**只需要 ComfyUI core**——H3 的条件节点/采样器、Qwen 的 `TextEncodeQwenImage21`、FLUX 的 loader 都是 core（≥0.44.x + PR #17511 这条走廊）；balanced 清单里那个 `OpenH3SaveRefinedLatent` 会被 runner 自动摘除。**五个第三方包分别对应五个「可选能力」**：链式续接（ctx）、生成内 2K、Open-H3 重生成、PDD 8 步加速、`-sol` 的第三方稀疏注意力（非默认，且 `-solattn` 已改用原生）。

### 7.3 权重路径的解析方（关键事实）

- 插件**只产出文件名**（`lib/manifest.js:663-672` 把 `$assets.key` 替换成 `resolveAssets` 得到的 basename），**从不产出绝对路径**。
- **没有任何 `DSH_SVS_*` 能改模型根目录**：唯一能改的是「用哪个文件名」（§8.1）。目录归属完全由 ComfyUI 的 `extra_model_paths.yaml` / `folder_paths` 决定。
- 因此镜像里若把权重放在 ComfyUI 之外的盘，只能通过 **ComfyUI 侧的 `extra_model_paths.yaml`** 让它可见——这属于 ComfyUI 配置，不是插件配置（插件文档里没有该机制的 hook）。

---

## 8. ⑦ `DSH_SVS_*` 环境变量全集（与权重相关度排序）

### 8.1 权重选择类（清单侧 **39 个** env 名字，覆盖 §3.2 的 39 个文件；其中 PDD fl2va 一把文件挂了 2 个名字）

这些环境变量由 `resolveAssets` **动态读取**（`[代码] lib/manifest.js:521`），**优先级高于 `assetOverrides` 与 `models.*`**。

| 变量 | 覆盖的资产槽 | 对应文件 |
|---|---|---|
| `DSH_SVS_FLUX_MODEL` / `DSH_SVS_FLUX_CLIP` / `DSH_SVS_FLUX_VAE` | flux t2i/i2i 的 unet/clip/vae | #1 #2 #3 |
| `DSH_SVS_FLUX2_II_VAE` / `DSH_SVS_FLUX2_TURBO_LORA` | i2i 专用 vae / turbo lora | #4 #5 |
| `DSH_SVS_QWEN21_UNET` / `_CLIP` / `_VAE` / `_PE` | qwen 四件 | #6 #7 #8 #9 |
| `DSH_SVS_H3_MODEL_REF` / `DSH_SVS_H3_MODEL_FL` | ref2va / fl2va UNet | #10 #11 |
| `DSH_SVS_H3_CLIP` / `DSH_SVS_H3_VAE` / `DSH_SVS_H3_AUDIO_VAE` | CLIP / 视频 VAE / 音频 VAE | #12 #13 #15 |
| `DSH_SVS_H3_LORA_FAST` / `DSH_SVS_H3_LORA_FL_FAST` | ref2v / fl2v 4 步 LoRA | #16 #18 |
| `DSH_SVS_H3_LORA_8STEP` / `DSH_SVS_H3_LORA_FL_8STEP` | ref2v / fl2v 8 步 LoRA（**清单侧名字**） | #17 #19 |
| `DSH_SVS_H3_PDD_REF2V` / `DSH_SVS_H3_PDD_FL2VA`**/**`DSH_SVS_H3_PDD_FL2V` | PDD 两件（**fl2va 有双名**：清单写 `_FL2V`，`getCfg` 写 `_FL2VA`） | #20 #21 |
| `DSH_SVS_H3_LORA_PIKA` / `DSH_SVS_H3_LORA_FL_PIKA` | Pika 两件 | #22 #23 |
| `DSH_SVS_H3_SOL_VAE` | 快解码器 | #24 |
| `DSH_SVS_H3_LATENT_UPSCALER` | 3D latent 放大器 | #25 |
| `DSH_SVS_OPEN_H3_LORA` / `DSH_SVS_OPEN_H3_CURVES` | 重生成 LoRA / 曲线分支 | #26 #27 |
| `DSH_SVS_UPSCALE_X2` / `_X4` | 像素超分 | #28 #29 |
| `DSH_SVS_SEEDVR2_DIT` / `_VAE` | SeedVR2 | #30 #31 |
| `DSH_SVS_RELAYVSR_X2_DIT` / `_X2_VAE` / `_X4_DIT` / `_X4_VAE` | RelayVSR ×2/×4 | #32~#35 |
| `DSH_SVS_VFI_WEIGHTS` | RIFE | #36 |
| `DSH_SVS_MUSIC3_UNET` / `_CLIP` / `_VAE` | Music3 三件 | #37~#39 |

> ⚠️ **双名陷阱（镜像脚本必须一起设）**：同一文件存在「清单 env」与「`models.*` 配置键的 env」两套名字——`DSH_SVS_H3_LORA_8STEP`（清单）vs `DSH_SVS_H3_LORA_BALANCED`（`[代码] lib/index.js:141`）、`DSH_SVS_H3_LORA_FL_8STEP` vs `DSH_SVS_H3_LORA_FL_BALANCED`（`:143`）、`DSH_SVS_H3_PDD_FL2V` vs `DSH_SVS_H3_PDD_FL2VA`（`:148`）。**清单 env 优先级更高**，只设后者在某些清单上会被清单默认值覆盖。

### 8.2 非权重类（运维 / 闸门）

| 变量 | 作用 | 代码位置 |
|---|---|---|
| `DSH_SVS_CONFIG` | 配置文件路径（默认 `~/.dsh/dsh-short-video-studio.json`） | `lib/index.js:68`、`:103` |
| `DSH_SVS_COMFY_URL` / `DSH_SVS_COMFY_KEY` | ComfyUI 地址 / 鉴权 | `lib/index.js:78-79`、`:113-114` |
| `DSH_SVS_POLL_MS` / `DSH_SVS_TIMEOUT_MS` | 轮询间隔 / 生成超时（默认 15 min） | `lib/index.js:80-81`、`:117-118` |
| `DSH_SVS_FFMPEG` | 本机 ffmpeg 路径 | `lib/index.js:116` |
| `DSH_SVS_H3_FPS` / `DSH_SVS_H3_MODEL` | 帧率（24）/ 旧 H3 base 键 | `lib/index.js:93,100,149` |
| `DSH_SVS_ARCHIVE_ROOT` | 会话归档时画布搬到的路径（空=关闭） | `lib/index.js:126` |
| `DSH_SVS_ARCHIVE_SETTLE_MS` / `_RECHECK_MS` | 归档前后等待/复查 | `lib/index.js:1242-1244` |
| `DSH_SVS_USER_WORKFLOWS` | **用户清单目录**（测试接缝；同名遮蔽内置） | `lib/index.js:1696-1698` |
| `DSH_SVS_CONFIG_GATE` / `DSH_SVS_APPROVAL_GATE` / `DSH_SVS_PRODUCTION_GATE` | 三道闸门的整体关闭开关（`=off`） | `lib/index.js:5380` / `:5630` / `:4779` |
| `DSH_SVS_SKILL_REFRESH` | 启动时 skill 刷新策略（`off`/`force`） | `lib/index.js:7850` |
| `DSH_SVS_SESSION_ROOT` / `DSH_SVS_E2E_TMP` | 仅脚本（审计/ e2e）用 | `scripts/audit-session.mjs:38`、`scripts/e2e.mjs:13` |
| `DSH_SVS_TOKEN__` / `__DSH_SVS_TOKEN_VALUE__` | 画布页访问令牌注入（服务端渲染占位符） | `lib/index.js:7748`、`lib/client.js:1012` |

### 8.3 「权重路径」可挂 hook 的位置（文件:行号）

| 位置 | 性质 | 适合挂什么 |
|---|---|---|
| `lib/manifest.js:516-525` `resolveAssets` | **唯一收口点**：清单 → 文件名的转换 | 前置「文件是否存在/是否白名单」检查（返回前校验）。注意它在 `buildGraphFromManifest`（`lib/manifest.js:647`）里被调用，纯函数、无 IO，加 IO 需谨慎（会在每次渲染时打磁盘） |
| `lib/index.js:109-160` `getCfg()` + `models` 对象 | 配置面（env > 文件 > 默认） | 新增「权重根目录 / 权重清单」配置项的自然落点（但**改目录对 ComfyUI 无效**，见 §7.3；只能用于「校验/诊断」） |
| `lib/index.js:1719-1752` `reloadRegistry` | 清单目录指纹 + 排序 | 启动期做一次「所需权重 vs 已装权重」覆盖度统计（此时可读 `assets`） |
| `lib/index.js:2168-2184` `probeNodeClass`（`/object_info/<class>`） | **现成的可用性探针模式**（TTL 缓存、离线不判死） | 权重探针可复用同一机制：`/object_info/UNETLoader` 的 `unet_name` 下拉里就有已装文件列表；`lib/index.js:2196` 已经这么读过 `OpenH3LoadRefinedLatent.latent_file` 的候选列表 |
| `lib/index.js:2211-2244` `checkAvailability` / `assertImplementationUsable` | 不可用 → 显式报错 + 给补救指引（**绝不静默替换**） | 「缺哪个权重文件」应当走同一出口（`missing` 数组 + 可操作提示），这样与现有 node 缺失的行为一致 |
| `lib/index.js:5376` `makeConfigGateListener` 等 `tools/pre-execute` 监听器族 | 生成前的硬闸门（可 `deny` + 给 reason） | 若要做「缺权重就不许启动渲染」的闸门，按这一族写（`lib/index.js:4455-4470` 有机制说明） |
| `lib/index.js:3406 / 3802 / 4004 / 4219 / 4437` `assets: resolveAssets(...)` | **已经**把解析结果写进画布节点 `params` | 事后审计：产物节点上已经记录了本次实际用的 8~10 个文件名，可直接做「这条片子依赖哪些权重」的回溯 |

---

## 9. 待核实 / 交下一棒

1. **`minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors` 的真实来源与 sha256**（§4.2）——影响 i2v `fast` 档能否开箱即用。
2. **`MiniMaxH3AVLatentUpscaleBy` 的归属**：core 0.44.1 内置，还是 PDD 节点包提供？决定「只用 hires 不装 PDD 包」是否可行。
3. **24GB 卡 × 1344×768 × 124 帧的一手实测**缺失（现有最优证据是 32GB 卡 73 帧 31.3 GB）——决定「最低卡型」是不是能压到 24GB。
4. **40GB 档的生成内 2K（16:9）没有实测点**，只有 1:1（72.6 GiB，不够）与 80GB 全程。
5. **FLUX 是否进镜像**：这是 57 GB 的决策（`flux 74.39 GB` vs `qwen 17.29 GB`），且默认实现是 FLUX——要么改默认（配 `cfg.tiers` / `preferred`），要么接受 74 GB。**这不是本文能定的，需要方案侧拍板。**
6. 体积口径统一：本文用 GB 十进制；仓库文档混用 GiB/GB（例：`14.61 GiB` = `15.69 GB`，`≈16.1 GiB` = `17.29 GB`）。镜像排容量时**一律按十进制字节数**对齐上游 API，避免差 7% 把磁盘算爆。
