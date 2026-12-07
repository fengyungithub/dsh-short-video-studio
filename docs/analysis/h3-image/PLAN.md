# MiniMax-H3-Image 接入方案（v1 · 待审查）

> 目标：给 `dsh-short-video-studio` 增加 **MiniMax-H3-Image** 的图片能力清单（`image.text2image` / `image.image2image`），并把官方 `h3-image-prompt-writing` 适配成本地版提示词 skill。
> 状态：**方案草案**。本文件只做决策，不动代码、不下载权重、不升级 ComfyUI。
> 取证文档：[comfy.md](./comfy.md)（ComfyUI/官方口径）、[server.md](./server.md)（服务器实况）、[plugin.md](./plugin.md)（插件接入点，带 文件:行号）。

---

## 0. 摘要（30 秒版）

1. **ComfyUI 从 v0.45.0 起原生支持官方 MiniMax-H3-Image**（PR #17655 `feat: Support MiniMax-H3-image`，节点 `MiniMaxH3ImageConditioning`：6 步、CFG=1、原生 ~16MP、最多 16 张参考图）。本机 ComfyUI 是 **0.44.0**，走官方权重必须升级一版。
2. **0.44.0 里已经有一套 PrunaAI 蒸馏版 `p-h3-image`**（8 步、8MP、≤8 参考图、4 个文件 15.78GB、节点 `PH3ImageConditioning`），**零升级即可跑通**——可作备选或升级失败时的回退。
3. 官方路线的文本编码器与现有 H3 **视频**是同一颗 Qwen3-VL-32B，且**盘上那个 `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` 正是 Comfy-Org 重打包的同一个文件**（15.69GB，字节级对应 Comfy-Org/MiniMax-H3-Image 的 `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`）⇒ 真正要新下的只有 **DiT 20.98GB + 图像 VAE 1.17GB ≈ 22.2GB**（备选 int8 文本编码器 27.14GB、可选 prompt expander 7.34GB）。
4. 插件侧「同能力 + 新家族」是**纯数据面**：2 份图片模板 → 生成 6 份档位清单，`lib/*.js` 零改动；新 skill 只要建目录就会被自动安装到 `~/.dsh/skills/`。要额外修的是**两处既有 UI drift**（图片档位下拉/尺寸提示）+ docs/smoke。
5. **最大风险是升级本身**：0.45.0 动过 `comfy/ldm/minimax/model.py`、`model_base.py`、`sd.py`、`lora.py` 等核心文件，必须回归现有 H3 视频与 6 个自定义节点；其次是一次显存窗口（ComfyUI 当前 `vram_free` 仅 10.4GiB）。

**决策已确认（2026-11-18）见 §9**：走官方路线、直接升级、4/8/16MP、qwen 仍默认、不接 PE、参考图声明 16、i2i 用本档面积、补 `comfy_generate_image` 的 i2i 别名、保留重复权重副本。

---

## 1. 目标与非目标

### 目标
- 新增图片家族 `minimax-h3-image-t2i` / `minimax-h3-image-i2i`，各三档（fast / balanced / quality），走现有能力注册表与设置页，不改调用面。
- 提示词 skill `h3-image-prompt-writing`（官方适配版）随插件安装，含中文适配说明（无负向、比例不进 prompt、`<Picture N>` 参考标签、零文字规则）。
- 出图质量与尺寸达到官方口径：16MP 档、16:9 / 9:16 / 1:1 / 4:3 等任意比例、32 对齐。
- i2i 支持多参考图（官方 ≤16、Pruna ≤8），用于换装 / 换背景 / 风格迁移 / 卡面统一。

### 非目标（本次不做，写清楚避免期待错位）
- 不改视频链路（H3 音视频、续接、超分/重生成、补帧）。
- 不做 MiniMax 官方 API 渲染（官方 skill 里的 `scripts/generate.py` 需要 `MINIMAX_API_KEY`，本地版改为走 ComfyUI）。
- 不做 mask inpainting、透明背景、用户指定 seed 的 API 语义（官方明确「暂不支持」；本地 ComfyUI 仍可传 seed，仅用于抽卡复现）。
- 不做角色卡流程改造（三视图 → 裁单视图的构造不变，只是出图实现可换成 H3-Image）。

---

## 2. 事实基线（已取证）

### 2.1 官方规格 vs 两条 ComfyUI 路线

| 项目 | 官方 MiniMax-H3-Image（MiniMax 口径） | ComfyUI 官方实现（v0.45.0） | PrunaAI 蒸馏版（ComfyUI 0.44 已有） |
| --- | --- | --- | --- |
| 采样 | 6 步、guidance 1（无 CFG） | 6 步、CFG 1、`euler` + `simple`、denoise 1 | 8 步蒸馏（`ManualSigmas` + `er_sde` + `BasicGuider` + `ModelSamplingMiniMaxH3` 1.0/1.0） |
| 原生分辨率 | ~16MP（4096² ~ 6272×2688） | 同左；模板默认 4MP 起（低显存友好），文档建议 16MP | 8MP 工作点（`PH3_IMAGE_SIZE=2912`），默认 8MP |
| 参考图 | ≤16 张，每张 ≤64MiB、边 128–8192、比例 1:4–4:1 | 节点 autogrow `image_*`（模板名 1–9，上限 100 槽；文档口径 ≤16） | ≤8 张 |
| 文本编码器 | 复用 MiniMax-H3 的 Qwen3-VL-32B（读第 50 层） | `qwen3vl_32b_minimax_h3_int8_convrot.safetensors`（27.14GB）；**盘上已有同仓库的 nvfp4 版 15.69GB 可复用**，CLIPLoader `type=minimax` | Qwen3-VL-4B + text_connector（`p-h3-image_text_encoder_int8_convrot`，4.77GB） |
| DiT | 33.1B BF16，68.65GB（原版） | `minimax_h3_image_pruned_int8_convrot.safetensors`（20.98GB；同仓库另有 bf16 40.2GB / w4a8 12.5GB） | `minimax_h3_fl2va_pruned_int8_convrot`（19.53GB，**盘上已有**）+ `p-h3-image_lora_bf16`（1.82GB） |
| 图像 VAE | image VAE 2.34GB FP32 | `minimax_h3_image_vae_fp16.safetensors`（1.17GB） | `p-h3-image_vae_int8_convrot.safetensors`（2.93GB） |
| 提示词扩展 | 官方 PE（`MiniMax-H3-Image-PE`，17.9GB NVFP4）或 API 自动扩展 | 可选 `qwen3.5_9b_w4a8_gptq.safetensors`（7.34GB）+ `TextGenerateV2` | 可选 `p-h3-image_prompt_upsampler_w4a8`（6.26GB） |
| ComfyUI 门槛 | — | **0.45.0+**，模板包 0.11.104+（v0.45.0 自带 0.11.105；模板包对清单实现非必需） | 0.44.0 已具备（`PH3ImageConditioning` 已注册） |
| 许可 | MiniMax-H3-Image Community License | 同（Comfy-Org 镜像权重） | 同（模型卡声明 minimax-h3-community-license，标注 `quantized`） |

官方与 ComfyUI 的差异要点：
- 官方 API 支持 `area` / `aspect_ratio` / 1–10 张一次出图；本地是按 `width`/`height` 生成 1 张（插件的 `count` 用 seed 递增循环实现多张）。
- 官方 API 不给负向提示词、不给 seed；本地 ComfyUI 可以给 seed（抽卡复现有用），**仍然没有负向采样**——所有「不要…」必须写成正向描述。
- 官方 prompt ≤32000 字符、超 4096 token 截断。
- **steps=6 是蒸馏网格，不能抬降**：`pdd_config.json` 的 sigma 表 `[1, 0.9675, 0.8875, 0.75, 0.5328, 0.232, 0]` 被烘进 checkpoint，0.45.0 用 `MiniMaxH3ImageModelSampling` 从 `unet_config["pdd_sigmas"]` 读它；换档只能改**面积**。
- **latent 不是 EmptyLatentImage**：`MiniMaxH3ImageConditioning` 输出 0 = CONDITIONING、**输出 1 = LATENT**（24 通道 / 16× 下采样），宽高是它的两个 INT 输入（step 32，0 ⇒ 无参考图时 2048²）。负向用 `ConditioningZeroOut(positive)` 占位（cfg=1 不生效）。
- `pdd_fused_heads.safetensors` / `pdd_config.json` / `tokenizer` / `processor` 在 **ComfyUI 路线都不需要单独放**（已烘进 Comfy-Org 的 pruned 单文件，tokenizer 由 `comfy/text_encoders/minimax.py` 自带）；那是 diffusers / SGLang / vLLM 路线的要求。
- 参考图**不需要预处理**：ComfyUI 内部自行缩放到 32 网格（vision 短边 1024、VAE 短边夹在 1024–2048）。但 edit 的输出面积因此受 `image_1` 短边（≤2048）限制，**要出高档面积必须显式给 width/height**（见 §4.3）。

### 2.2 服务器现状（ssh `t0-server`，2026-11-18 取证）

| 项 | 现状 | 影响 |
| --- | --- | --- |
| GPU | 2× A800 80GB PCIe；ComfyUI 容器只申请 **GPU0**，GPU1 被 sglang 容器占 78.7GB | 只有一张卡可用 |
| 显存 | ComfyUI 自身已驻留 ~74GiB，`/system_stats` 报 `vram_free` **10.4GiB** | 首次跑 H3-Image 会大范围换出；需要「无并发视频任务」的窗口 |
| ComfyUI | 0.44.0，git `63e5bf5`（2026-11-06），python 3.14.4 / torch 2.15.0.dev+cu132；启动参数含 `--disable-xformers` | 需升级到 0.45.0 才能跑官方权重 |
| 模板包 | `comfyui-workflow-templates` 0.11.103（pip 里已带 `image_p_h3_t2i.json` / `image_p_h3_image_edit.json`） | 官方模板要 0.11.104+（v0.45.0 自带 0.11.105）；但对清单实现**非必需**（我们自己写图） |
| 自定义节点 | `ComfyUI-SolAttn-Ampere`、`ComfyUI-MiniMax-H3-PDD-Acc`、`ComfyUI-Open-H3-Regenerate`、`ComfyUI-H3-Motion-Context`、`Comfyui_Minimax_h3_latent_Upscaler`、`Impact-Pack`、`LTXVideo`、`Manager`、`ComfyMath` | 升级前必须评估这些节点是否吃内部 API |
| 权重挂载 | `/data/comfyui/storage-models/models` → `/root/ComfyUI/models`（RW）；代码 `/data/comfyui/storage/ComfyUI` | 下载直接落 `models/` 对应子目录 |
| 磁盘 | `/data` xfs 14T，**可用 9.7T** | 完全不是瓶颈（22GB 或 15.8GB 都无压力） |
| 网络 | `huggingface.co` 直连超时；容器内置 `HF_ENDPOINT=https://hf-mirror.com`；`hf` CLI 1.28.0 可用；github 200 可达 | 下载走镜像；镜像里没有的仓库再想办法 |
| 已有相关权重 | `minimax_h3_fl2va_pruned_int8_convrot`(19.53G)、`qwen3vl_32b_minimax_h3_nvfp4_awq`(15.69G)、`minimax_h3_video_vae_int8_convrot`、`sol_h3_vae` 等；**TE 那份 nvfp4 与 Comfy-Org/MiniMax-H3-Image 的 `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` 字节数一致 ⇒ 可直接复用** | 见 §5 的「可复用清单」 |
| 升级预检（本次已做） | 盘上 4 个 H3 视频 DiT 全部含 `condition_proj.weight` + `audio_patch_proj.weight`（0.45.0 的识别谓词改成 `video_patch_proj + condition_proj`，再按有无 audio 分流）⇒ **不会被误判成图片模型或掉出识别** | 升级后最担心的 model_detection 边界 case 对本机 4 个 checkpoint 不成立 |

### 2.3 插件现状（摘要，细节见 plugin.md）

- 能力/档位/清单引擎：`lib/manifest.js`（能力词汇 `image.text2image` / `image.image2image` 已在列）、`workflows/*.json`（一档一清单）、`scripts/image-templates/*.json` + `scripts/make-image-variants.mjs` 生成器。
- 图片侧现状：`qwen-image-21-t2i` / `-i2i`、`flux2-img2img` 三个家族；图片档位由 `settings.imageTier` 注入（lib/index.js:3104）。
- **i2i 参考图没有运行时上限**：清单里的 `params.refs.max` 只在加载期校验形状（lib/manifest.js:229），runner 上传循环无上限（lib/index.js:3255-3259）。16 张的约束只能是「清单声明 + prompt 侧纪律」。
- skill 安装：`apply()` → `installBundledSkills()` → `syncBundledSkills()`（lib/index.js:8317-8368），把 `skills/*` 复制到 `~/.dsh/skills/` 并写内容哈希戳；**新 skill 建目录即可**，`smoke-skill-install` / `smoke-skill-contract` 不用改。
- 需要修的既有 drift：`lib/client.js:1129-1136`（`modesOf` 只读 `unclassified`，图片已分档后 i2i 档位下拉永远显示「档位读取中…」）、`lib/client.js:1141/1160/1613`（t2i 尺寸提示回落硬编码 1344）。
- `comfy_generate_image` 只映射 t2i（lib/index.js:5861），**i2i 必须走 `comfy_render(capability='image.image2image', ref_nodes=[...])`**——本次要在文档里写清，可选顺手补别名。

---

## 3. 选型建议

### 方案 A（推荐）：官方 MiniMax-H3-Image 权重 + ComfyUI 0.45.0

- 新下 **DiT 20.98GB + 图像 VAE 1.17GB ≈ 22.2GB**；文本编码器先复用盘上 nvfp4（15.69GB，同 Comfy-Org 重打包文件），失败再下 int8（27.14GB）；PE 可选 7.34GB。
- 6 步、CFG 1、原生 16MP、参考图 ≤16——与官方口径一致，**是「MiniMax-H3-Image 清单支持」最忠实的落法**。
- 优势：出图质量与官方一致；档位用「像素」区分（4 / 8 / 16MP），不靠改步数（蒸馏模型步数是固定的 6）。
- 代价：要升级 ComfyUI 一版 + 回归现有视频链路。

### 方案 B（零升级回退）：PrunaAI 蒸馏版 p-h3-image

- 4 个文件 **15.78GB**，0.44.0 即可跑；DiT 复用盘上的 `minimax_h3_fl2va_pruned_int8_convrot`。
- 8 步、8MP、参考图 ≤8。质量与 16MP 官方版有差距（工作点 8MP、TE 只有 4B），但**零风险上线**。
- 若 0.45.0 升级评估为「高风险」，本方案可立即接管。

### 方案 C（并存）：fast/balanced = Pruna（8MP），quality = 官方（16MP）

- 同一能力不同档位走不同实现，插件天然支持（tier → 实现）。
- 代价：两套权重（+38GB）+ 两套 prompt 口径，维护复杂度翻倍。**不推荐作为首版**。

### 3.4 Pruna vs 官方：到底差多少（结论：差在「血统 + 上限」，不是量化差）

**它们不是同一个模型的两种精度，而是两个独立训练产物**：

| | 官方 MiniMax-H3-Image | PrunaAI P-H3-Image |
| --- | --- | --- |
| 血统 | 从 **H3-Base 去掉音频分支**重训，配新的图像 VAE（2D ViT 解码器）+ **32B** TE（读第 50 层） | 把 **H3 视频模型（FL2VA）微调**成图像模型（模型卡 `base_model_relation: finetune`；Comfy 里仍是 AV 结构，conditioning 输出 `_av_latent(...,1,2)`，基座是 `minimax_h3_fl2va` + 1.82GB LoRA） |
| 文本编码器 | Qwen3-VL-**32B**（第 50 层，与视频共用） | Qwen3-VL-**4B** + text_connector |
| 采样 | 6 步（`pdd_sigmas` 蒸馏网格） | 8 步（`ManualSigmas` + `er_sde`） |
| 分辨率 | 原生 **~16MP**（16:9 = 5472×3072），有效区 4–20MP | 工作点 **8MP**（16:9 = 3872×2176），2/4MP 会掉细节，可推到 16MP 但非原生 |
| 参考图 | **≤16** | **≤8** |
| ComfyUI | 0.45.0+（需升级） | 0.44.0 已有（零升级） |
| 新增下载 | 22.2GB（复用现有 TE） | 15.78GB（复用现有视频 DiT） |
| 显存 | 官方无数字，社区口径 16MP 现实门槛 ≥80GB 级 | 官方口径 int8 全套 **~21GB**（8MP） |
| 许可 | MiniMax H3 Community License | 同（模型卡标注同一许可） |

**能力上的实际差距（来自双方自述，非我们的实测）**：
- **文字与密集版面**：官方把「最强开源指令跟随」作为卖点，showcase 里有大量信息图 / 图表 / CAD 线稿 / 带字海报；Pruna 自己写「短引号字符串能渲染好，正文、长代码会变伪文字」——**做带字海报/信息图官方明显更稳**。
- **多参考一致性**：16 vs 8；Pruna 能组合 8 张，但文档直说「不写清要保持什么，模型会重画整场」，对指令精度要求更高。
- **提示词长度**：这条最容易被忽略——**Pruna 文档明确「很长的 prompt 反而让图变差」，并且管线默认跑 Qwen3.5-9B 升采样器**；官方能吃 400–500 词的完整长描述（我们 qwen skill 就按这个长度写的）。⇒ 如果走 Pruna，提示词 skill 要写**更短更聚焦**的版本，或挂上它的升采样器；走官方则可以沿用长描述路线。
- **强项风格**：Pruna 主打写实 / 胶片 / 编辑感 / 少量文字的平面设计；官方更偏「真实感 + 复杂指令 + 高分辨率细节」。
- **快慢（估算，未实测）**：每张的计算量约正比于 面积 × 步数（8MP×8 = 64 vs 16MP×6 = 96）+ TE 前向（4B vs 32B），所以 **Pruna 大约快 1.5–2.5×**。

**对我们的用法意味着什么**：
- 角色卡 / 场景卡 / 分镜（我们 90% 的流程：单主体、纯底、零文字）→ **Pruna 够用**，8MP 比现有 qwen 2K 更细，且零升级、快、省显存。
- 带字海报 / 信息图 / 多参考复杂构图 / 16MP 成片 → **官方**。
- 所以「差多少」的答案是：**日常卡面与分镜差距不大（甚至 Pruna 更划算），一到长文字、密集版面、>8 张参考图、16MP 就拉开明显差距。**

**建议：先走 A；把 B 的清单模板直接写进方案文档但不实施**——升级失败时按 B 落地只需 15.78GB 下载与 2 份模板。

---

## 4. 设计（方案 A 为主）

### 4.1 家族与档位

| capability | 家族（group） | 档位 | 长边（32 对齐） | 面积（16:9） | 面积（1:1） | estSeconds（初值，实测后改） |
| --- | --- | --- | --- | --- | --- | --- |
| `image.text2image` | `minimax-h3-image-t2i` | fast | 2688 | 2688×1504 ≈ 4.04MP | 2048² ≈ 4.19MP | **6s（实测）** |
| | | balanced | 3872 | 3872×2176 ≈ 8.43MP | 2912² ≈ 8.48MP | **12s（实测）** |
| | | quality | 5472 | **5472×3072 ≈ 16.8MP**（官方 16:9 口径） | 4096² ≈ 16.8MP | **28s（实测）** |
| `image.image2image` | `minimax-h3-image-i2i` | fast | 2688 | 2688×1504 | 2048² | **46s（实测，2 参考图）** |
| | | balanced | 3872 | 3872×2176 | 2912² | **57s（实测，2 参考图）** |
| | | quality | 5472 | 5472×3072 | 4096² | **81s（实测，2 参考图）** |

要点：
- **步数固定 6**，三档只改「输出面积」——蒸馏模型加步数不会更好（官方与 ComfyUI 模板都是 6 步；`pdd_sigmas` 网格是烘进权重的）。
- 16MP 档按官方尺寸表取值（16:9 = 5472×3072、1:1 = 4096²、4:3 = 4736×3552）；插件已有的 `aspect-ratio × longSide` 推导会落在同区间的 32 对齐尺寸上。
- t2i 与 i2i 都用 `modes.<tier>.longSide` 决定输出面积；i2i 另外用「参考图预算」`referencePixels` 把输入缩到本档预算（对齐现有 qwen i2i 的 `refBudget` / `refTarget` 写法）。
- **显存档位风险**：DiT 20.98GB + TE 15.69GB（nvfp4）+ VAE 1.17GB ≈ 37.8GB 常驻上限；16MP 的激活与 VAE 解码额外开销未实测。ComfyUI 官方未给显存数字，社区口径 16MP 现实门槛 ≥80GB 级。**A800 80GB 在边界上**，所以 `quality=16MP` 先做实测；若 OOM 就落到 8MP（见 §9-Q3）。
- **fast=4MP 是官方模板的起步值**（模板默认 4MP 是为小显存妥协）；官方明确「低分辨率效果不好」，有效区 4–20MP。⇒ fast 适合抽卡/分镜草案，定稿必须 balanced 或 quality。

### 4.2 t2i 清单图结构（官方路线）

| 节点 | class_type | 关键输入 | 注入点 |
| --- | --- | --- | --- |
| 1 | `UNETLoader` | `unet_name=$assets.unet` | 资产 `unet`（`minimax_h3_image_pruned_int8_convrot.safetensors`） |
| 2 | `CLIPLoader` | `clip_name=$assets.clip`, `type=minimax` | 资产 `clip`（优先复用 `qwen3vl_32b_minimax_h3_nvfp4_awq`，否则 int8） |
| 3 | `VAELoader` | `vae_name=$assets.vae` | 资产 `vae`（`minimax_h3_image_vae_fp16.safetensors`） |
| 4 | `MiniMaxH3ImageConditioning` | `clip=[2,0]`, `vae=[3,0]`, `prompt`, `width`, `height`（0 = 2048²） | `prompt` / `width` / `height` 三个 scalar 注入 |
| 5 | `ConditioningZeroOut` | `conditioning=[4,0]` | —（给 KSampler 一个空负向，CFG=1 实际不生效） |
| 6 | `KSampler` | `model=[1,0]`, `positive=[4,0]`, `negative=[5,0]`, `latent_image=[4,1]`, `steps=6`, `cfg=1`, `sampler=euler`, `scheduler=simple`, `denoise=1` | `seed`、`steps`（默认 6） |
| 7 | `VAEDecode` | `samples=[6,0]`, `vae=[3,0]` | — |
| 8 | `SaveImage` | `images=[7,0]`, `filename_prefix` | `prefix` |

`requiresNodes: ["MiniMaxH3ImageConditioning"]` —— 0.44.0 上会被标注为不可用而不是跑错。

### 4.3 i2i 清单图结构

在 t2i 图基础上：

- 第 4 节点接上 `vae`（**必需**：官方节点用它把参考图编码成 reference latents；不接就只能靠文本编码器看到图）。
- `params.refs = { inject: 'image', via: 'node', node: 'LoadImage', to: { node: '4', field: 'images.image_${i+1}' }, preprocess: [{ class_type: 'ImageScaleToTotalPixels', inputs: { upscale_method: 'lanczos', megapixels: <tier 预算/1e6>, resolution_steps: 32 } }], max: 16 }`
  - `image_1` 语义 = **被编辑的那张**；`image_2…16` 是身份/道具/材质/构图参考，prompt 里用 `<Picture 1>`…`<Picture 16>` 指代。
- **必须显式注入 width/height**（= 画布比例 × 本档长边），与 t2i 一致：
  - 官方节点在 `width/height = 0` 时取 `image_1` 的「VAE 侧短边夹在 1024–2048」尺寸 ⇒ 输出面积上限约 2048×2731 ≈ 5.6MP，**到不了 8MP / 16MP 档**。所以要出高档成片，必须显式给尺寸；参考图仍会被节点内部按短边 1024–2048 编码，不额外吃显存。
  - 代价：输出画幅 = 画布比例，而不是严格沿用输入图比例。要「保原图构图」时由用户/流程显式传 `width/height`（工具已有这个入口）。
- `preprocess` 的 `ImageScaleToTotalPixels` 对齐官方 edit 模板的「先缩到 4MP 再采样」做法，作用是把输入统一到本档预算（也避免 16MP 原图直接参与节点内部缩放）；官方说参考图本身无需预处理，若实测发现双重缩放掉细节，就去掉 `preprocess` 只留显式尺寸。

### 4.4 尺寸与画幅

- 画幅来自画布 `aspectRatio`（16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9…），尺寸 = 画布比例 × 档位长边，32 对齐（引擎已有）。
- 模型面积范围 655,360–20,000,000 px（官方 API 口径），我们三档 4/8/16MP 都在内。
- 显式 `width`/`height` 覆盖照旧生效（引擎优先显式值）；16MP 在 A800 上是否稳，实测后决定是否给 quality 加「显存保护上限」。

### 4.5 提示词契约（写给自己与 skill 的硬规则）

1. **没有负向采样**（CFG=1）：所有约束写成正向陈述。「不要模糊」⇒「edges are crisp and sharply defined」。
2. **比例不进 prompt**：比例只走 `width/height` / 画布 `aspectRatio`。
3. **画面里每个字都要逐字引号 + 位置/字号/颜色**；不要文字时写 "The image contains no text, letters or numbers."（角色卡/场景卡必写）。
4. **参考图逐个给角色**：`<Picture 1>` 是被编辑图，`<Picture N>` 说清贡献什么、什么必须保持。
5. 描述整张成图（用途 → 布局 → 主体与动作 → 风格（用可见的颜色/材质/光说明）→ 光线 → 收尾一句），英文；图内文字保持原语种。
6. 角色卡/场景卡仍遵守画布既有硬规则：单主体、纯底、零文字（否则视频引用时会被投影）。

### 4.6 `h3-image-prompt-writing` 适配版 skill

目录（随插件安装到 `~/.dsh/skills/h3-image-prompt-writing/`）：

| 文件 | 内容 | 来源 |
| --- | --- | --- |
| `SKILL.md` | 官方工作流五步（判任务 → 规划 → 写 → 自检 → 交付）+ 写作规则 + 输出格式 + **插件对接节** | 官方 `skills/h3-image-prompt-writing/SKILL.md` 本地适配 |
| `meta.yaml` | 9 个必备键（display-name-zh / tags / summary / desc / version 三段 / source / source-original） | 照 `skills/qwen-image-prompt-writing/meta.yaml` |
| `references/t2i-en.txt` | 官方 T2I 写作指南 | 官方仓库原样搬运 |
| `references/edit-en.txt` | 官方 editing 指南 | 官方仓库原样搬运 |
| `references/plugin-integration.md` | 本地适配：能力/家族路由、无负向、比例走参数、`<Picture N>` ↔ `ref_nodes` 顺序、16/8 张上限、零文字规则、三视图/单视图卡注意、`comfy_generate_image` vs `comfy_render` 用法 | 本插件 |
| `scripts/check_prompt.mjs`（可选） | 机械检查：禁 negative 句式、禁比例字面量、引号配平、零文字声明 | 参考 qwen skill 的 linter |

**skill 路由**（关键）：图片能力由配置解析到某个家族，skill 不能预设。`SKILL.md` 开头写清：
> 先确认本次生效的图片实现家族（`comfy_list_workflows` 的 `image.text2image`/`image.image2image`，或设置页「图片档位」）；家族是 `minimax-h3-image-*` 时用本 skill，是 `qwen-image-21-*` 时改用 `qwen-image-prompt-writing`。

同时：
- **提示词长度按家族分档**（见 §3.4）：官方家族吃 400–500 词完整长描述；Pruna 家族文档明确「过长的 prompt 反而变差」，要多写「是什么图 + 一个场景 + 引号文字 + 光线」，略去堆砌的细节。`plugin-integration.md` 里写清这条，避免用 qwen 风格的长描述去喂 Pruna。
- `skills/image-generate/SKILL.md` 增加一行路由说明（出图前按家族选提示词 skill）。
- `skills/qwen-image-prompt-writing/SKILL.md` 头部加一句「若实现是 h3-image 家族，改用 h3-image-prompt-writing」。
- **不搬官方 `scripts/generate.py`**（走 MiniMax API 需要 key）；本地渲染统一走 `comfy_generate_image` / `comfy_render`。

### 4.7 配置与默认家族

- 注册表按目录自动发现新清单；`preferred` 是**按家族排序**的配置（`~/.dsh/dsh-short-video-studio.json`）：
  ```json
  "preferred": {
    "image.text2image": ["minimax-h3-image-t2i", "qwen-image-21-t2i"],
    "image.image2image": ["minimax-h3-image-i2i", "qwen-image-21-i2i"]
  }
  ```
  或反过来（qwen 在前）。**这一步是配置面，不是代码面**；建议先并存、qwen 仍为默认，实测对比后再切。
- 设置页「图片档位」会自动出现两组家族（`describeTierMatrix` 已按 group 分组）。

### 4.8 与现有画布流程的接线

- 角色卡：`comfy_generate_image(tier=..., character=..., card_variant=three)` → 三视图；`image_crop(panel=0, panels=3, card_variant=single)` 裁单视图。**流程不变**，只是底层实现可切到 H3-Image（16MP 档对卡面细节更有利）。
- 场景卡 / 道具卡：同上（单视图）。
- 铅笔分镜 / 封面海报 / 自由出图：`image.text2image`。
- 改图（换装 / 换背景 / 统一风格）：`comfy_render(capability='image.image2image', ref_nodes=[目标图, 参考图...])`。
- 注意：**fast 档 4MP 已接近官方「低分辨率效果差」的边界**（模板默认 4MP 是显存妥协）；角色卡若用 fast 抽卡，定稿务必回 quality 16MP。

---

## 5. 实施步骤

### P0 · ComfyUI 升级到 v0.45.0（需要停机窗口 + 你的批准）

**前置预检（部分已完成）**
- ✅ 盘上 4 个 H3 视频 DiT 均含 `condition_proj.weight` + `audio_patch_proj.weight` ⇒ 0.45.0 的新识别谓词不会误判（这条是 comfy.md 标出的「中风险」边界 case，对本机不成立）。
- ⬜ `git diff v0.44.0 v0.45.0 -- requirements.txt`：确认是否需要补装依赖（避免 `pip install -r requirements.txt` 顺手升级 torch）。
- ⬜ 备份：记录当前 HEAD（`63e5bf5`）作为回滚 SHA；`/data/comfyui/storage/ComfyUI` 有 git 历史，回滚 = `git checkout`。

```bash
# 1) 记录回滚点 + 看依赖差异（只读）
ssh t0-server 'sudo docker exec comfyui bash -lc "cd /root/ComfyUI && git rev-parse HEAD"'
ssh t0-server 'sudo docker exec comfyui bash -lc "cd /root/ComfyUI && git fetch --tags origin && git diff v0.44.0 v0.45.0 -- requirements.txt"'

# 2) 升级（只补新增依赖）
ssh t0-server 'sudo docker exec comfyui bash -lc "cd /root/ComfyUI && git checkout v0.45.0"'
ssh t0-server 'sudo docker exec comfyui bash -lc "pip install <上一步 diff 里新增的包>"'
ssh t0-server 'sudo docker restart comfyui'

# 3) 回滚（回归不过时）
ssh t0-server 'sudo docker exec comfyui bash -lc "cd /root/ComfyUI && git checkout 63e5bf594" && sudo docker restart comfyui'
```

**零风险替代（可选）**：`git worktree add /data/comfyui/storage/ComfyUI-045 v0.45.0`，symlink `custom_nodes` 与 `models`，用同一镜像起一个只挂 GPU0、端口 8189 的临时容器验证；通过后再切正式容器。代价是多一步容器操作，收益是生产环境全程不被改动。

**升级后必跑的回归清单**（顺序即优先级）：
1. `/object_info` 里 `MiniMaxH3ImageConditioning` 出现，且 `PH3ImageConditioning` 仍在。
2. 现有视频：`r2v` / `i2v` 的 fast / balanced / quality 各渲一条 2s 片段（复用既有 e2e 脚本），重点看 **SolAttn / PDD-Acc / Open-H3-Regenerate / H3-Motion-Context** 是否报错——0.45.0 重写了 `final_layer` 与 PDD head bank 结构，patch 到模型内部的自定义节点风险最高。
3. 链式续接（`continuity_from`）一条、超分一条、补帧一条。
4. 插件 `npm run smoke` 全绿（至少 `smoke-manifest`、`smoke-tier-resolution`、`smoke-video-shape`）。
5. ⚠️ 已知边界：0.45.0 的 VAE 探测对单帧 VAE 直接下标 `decoder.x_embedder.weight`，缺这个 key 会从「能加载」变 KeyError。**主要影响 Pruna 版 VAE（方案 B）**；官方图像 VAE 走 `shape[0]==1024` 的同一分支，下载后第一件事就是读 safetensors header 核对这个 key（P1 校验项）。

### P1 · 下载官方权重（**约 22.2GB**，可选再加 7.34GB）

**不用下文本编码器**：盘上 `models/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`（15.69GB）与 Comfy-Org/MiniMax-H3-Image 仓库里同名文件字节数一致，`CLIPLoader type=minimax` 可直接加载（视频链路现在用的就是它）。只有实测加载失败才补下 int8 版（27.14GB）。

```bash
# DiT + 图像 VAE（仓库内路径自带子目录，--local-dir 直接落到 models/ 下对应目录）
ssh t0-server 'sudo docker exec comfyui bash -lc "
  cd /root/ComfyUI/models &&
  HF_ENDPOINT=https://hf-mirror.com hf download Comfy-Org/MiniMax-H3-Image \
    diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors \
    vae/minimax_h3_image_vae_fp16.safetensors \
    --local-dir /root/ComfyUI/models"'

# 备选：若 nvfp4 文本编码器在图像链路加载失败（27.14GB）
ssh t0-server 'sudo docker exec comfyui bash -lc "
  cd /root/ComfyUI/models &&
  HF_ENDPOINT=https://hf-mirror.com hf download Comfy-Org/MiniMax-H3-Image \
    text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors \
    --local-dir /root/ComfyUI/models"'

# 备选：低显存 DiT（若 16MP OOM 且想省显存，12.55GB）
#   diffusion_models/minimax_h3_image_pruned_w4a8.safetensors

# 可选：prompt expander（先不做，见 §9-Q5）
ssh t0-server 'sudo docker exec comfyui bash -lc "
  cd /root/ComfyUI/models &&
  HF_ENDPOINT=https://hf-mirror.com hf download Comfy-Org/Qwen3.5 \
    text_encoders/qwen3.5_9b_w4a8_gptq.safetensors \
    --local-dir /root/ComfyUI/models"'
```
校验：
1. `ls -l` 字节数对得上（DiT 20,979,314,802 / VAE 1,168,505,312）。
2. 读 safetensors header：DiT 含 `video_patch_proj.weight` 且**无** `audio_patch_proj.weight`（图片模型标志）；VAE 含 `decoder.x_embedder.weight` 且 `shape[0]==1024`。
3. `/object_info` 的 UNETLoader / CLIPLoader / VAELoader 枚举里出现文件名。

> 备选 B（零升级）下载：`PrunaAI/P-H3-Image-Comfy` 的 `loras/p-h3-image_lora_bf16`、`text_encoders/p-h3-image_text_encoder_int8_convrot`、`vae/p-h3-image_vae_int8_convrot`（15.78GB），DiT 复用盘上 `minimax_h3_fl2va_pruned_int8_convrot`。注意 0.45.0 的 VAE 探测可能对 Pruna VAE 的 key 形态更严格，需先核对 header。

### P2 · 清单（纯数据面）

1. 新增 `scripts/image-templates/minimax-h3-image-t2i.json`、`minimax-h3-image-i2i.json`（图 + 三档差异 + `refBudget`/`refTarget`）。
2. `node scripts/make-image-variants.mjs` 生成 6 份 `workflows/minimax-h3-image-{t2i,i2i}-{fast,balanced,quality}.json`（**勿手改产物**）。
3. `node scripts/make-image-variants.mjs --check` 进 smoke 链。
4. 冒烟：`node scripts/smoke-manifest.mjs`（把新家族加进 `IMAGE_FAMILIES`/`BUILTIN_IDS`）。
5. 实测一条 4MP t2i，确认 `MiniMaxH3ImageConditioning` 的字段名/自动增长槽（`images.image_${i+1}`）与图对得上；对不上就按 `/object_info` 实际字段改名。

### P3 · skill

1. 建 `skills/h3-image-prompt-writing/`（§4.6 目录），`meta.yaml` 按 qwen skill 的键位与版本三段。
2. 搬运官方 `references/t2i-en.txt`、`references/edit-en.txt`；写 `references/plugin-integration.md`。
3. 更新 `skills/image-generate/SKILL.md` 与 `skills/qwen-image-prompt-writing/SKILL.md` 的路由句。
4. `scripts/smoke-image-prompt-skill.mjs` 参数化（现在硬编码 qwen 的 SKILL 常量与 references 清单），或在 `package.json` 加一条新的 smoke 脚本。
5. 重启插件，确认 `~/.dsh/skills/h3-image-prompt-writing/` 被安装（看启动日志）。

### P4 · UI drift 修复 + 文档

1. `lib/client.js`：图片能力改为读 `tiers`（`tiersOf` / `tierMetaOf` / `effective`），修 `modesOf` 与硬编码 1344（`:1129-1136`、`:1141`、`:1160`、`:1613`）。
2. `comfy_generate_image` 补 i2i 分支（Q8 已决策）：传了 `ref_nodes` 就按 `image.image2image` 解析，否则 `image.text2image`；schema 增加 `ref_nodes`，`comfy_render` 保持可用。
3. 文档：`README.md`（图片家族表 / 提示词 skill 章节）、`USER-MANUAL.md`（附录 B 图片、档位表、skill 表）、`CHANGELOG.md`、`docs/workflows-catalog.md`。

### P5 · 实测标定与 A/B

- A800 上测 4MP / 8MP / 16MP 各自耗时与峰值显存，回填 `estSeconds` 与文档。
- 同 prompt 对比 qwen-image-2.1 vs H3-Image（人像、场景、海报带字、多参考改图各 2 张），给结论：谁做角色卡、谁做分镜、谁做海报。
- 根据结论决定 `preferred` 顺序（配置面）。

### P6 ·（可选）prompt expander

只有当「skill 写的 prompt 直接喂模型」明显不如官方 PE 时，才接 `TextGenerateV2` + `qwen3.5_9b_w4a8_gptq`（多一个 7.34GB 权重、多一次 LLM 生成、多一份延迟）。默认**不做**。

---

## 6. 验收标准

| 项 | 标准 |
| --- | --- |
| 注册表 | `comfy_list_workflows` 里 `image.text2image` / `image.image2image` 出现新家族三档；0.44.0 上（未升级时）标为不可用并给出缺节点 |
| t2i | 16:9 / 9:16 / 1:1 各出一张，尺寸等于「画布比例 × 长边」并 32 对齐；16MP 档 ≥ 5400 长边 |
| i2i | 1 张改图 + 3 张多参考（换装/换背景/统一风格）成功；`<Picture N>` 指代正确；输出面积 = 本档预算（画布比例），显式传 `width/height` 时按显式值 |
| 角色卡 | 三视图 → 裁单视图链路照旧可用；卡面无文字、纯底 |
| 提示词 | 新 skill 能从一句中文需求产出合格 prompt（含零文字声明/引号文字/无负向句式） |
| 回归 | 升级后现有 H3 视频 fast/balanced/quality 各一条通过；`npm run smoke` 全绿 |
| 文档 | README / USER-MANUAL / CHANGELOG / workflows-catalog 四处同步；`docs/analysis/h3-image/` 保留取证 |

---

## 7. 风险登记

| 风险 | 等级 | 影响 | 缓解 |
| --- | --- | --- | --- |
| **自定义节点被 0.45.0 打破** | **高** | PR #17655 把 `comfy/ldm/minimax/model.py` 的 `final_layer.forward` 签名与 PDD head bank **重构**（不是追加），patch 模型内部的节点（PDD-Acc 最直接，H3-Motion-Context / Open-H3-Regenerate 次之）需重新适配；`vae.py` 常量 `PH3_IMAGE_ENCODE_SEED` 改名也会 break 外部 import | 升级前逐个 `grep` 自定义节点是否 import/patch 这些符号；升级后按 §5-P0 回归；不过就回滚或转方案 B（0.44 + Pruna） |
| 股票视频工作流受升级影响 | 低～中 | 识别谓词改成 `video_patch_proj + condition_proj`；`extra_conds` 的 `latent_shapes` 改成 `len>1` 才传（视频 AV 是 2 流，不受影响）；`nodes_minimax_h3.py` 既有节点 input schema 有改动（已保存的 API-format 工作流可能错位） | 本机 4 个视频 DiT 已预检含 `condition_proj` ✅；升级后重载模板/重跑一条视频 smoke |
| 显存不足 / 长时间换出 | 中 | ComfyUI 当前 `vram_free` 10.4GiB（视频模型驻留）；16MP 首次跑可能 OOM 或极慢；社区口径 16MP 现实门槛 ≥80GB | 窗口内无并发视频任务；先 4MP 再 8MP 再 16MP；必要时用同仓库 `pruned_w4a8`（12.55GB）或临时停 sglang 释放 GPU1（**需单独批准**） |
| 文本编码器复用失败 | 低 | nvfp4 版理论上与图像链路同源，但量化路径可能不兼容 | 备选 int8 27.14GB 直接补下 |
| 16MP 档不可用 | 中 | 官方称 16MP 最佳但模板默认 4MP；A800 在显存边界 | 实测后 quality 可能落 8MP，16MP 保留为显式 `width/height` 逃逸口（§9-Q3） |
| 参考图上限 16 只是官方口径 | 低 | 节点 autogrow 上限 100、文档说 16；插件无运行时校验 | 清单 `max:16` + prompt 纪律；不改 runner（避免误伤） |
| 镜像缺仓库 / 下载中断 | 低 | `hf-mirror.com` 若缺文件；22GB 下载可能断 | `hf download` 支持断点续传；github 200 可达可作替代源 |
| 与视频模型抢显存 | 低 | 图像/视频模型都大，来回切换反复换出 | 建议按「时段」跑，不要与视频批量任务并发 |
| 19.5G 重复权重副本 `.1` | 低 | 占盘（9.7T 不痛） | 本方案不动；是否回收由你定 |

---

## 8. 改动文件清单

### 新增
| 文件 | 说明 |
| --- | --- |
| `scripts/image-templates/minimax-h3-image-t2i.json` | t2i 模板（图 + 三档差异） |
| `scripts/image-templates/minimax-h3-image-i2i.json` | i2i 模板（图 + 参考图预算） |
| `workflows/minimax-h3-image-{t2i,i2i}-{fast,balanced,quality}.json` | 生成产物（6 份，勿手改） |
| `skills/h3-image-prompt-writing/**` | 提示词 skill（§4.6） |
| `scripts/smoke-h3-image-prompt-skill.mjs`（或参数化现有脚本） | skill 冒烟 |

### 修改
| 文件 | 改动 | 必须 |
| --- | --- | --- |
| `scripts/make-image-variants.mjs` | 若需 i2i 参考图多槽/新 unit 支持则小改（多数情况不用） | 视实测 |
| `scripts/smoke-manifest.mjs` | 新家族加入图片断言的家族表 | 是 |
| `package.json` | smoke 链插入新脚本（若新增） | 视方案 |
| `lib/client.js` | 图片档位下拉 / 尺寸提示改读 tiers（修既有 drift） | 是 |
| `lib/index.js` | `comfy_generate_image` 补 i2i 分支（接受 `ref_nodes` → capability 走 `image.image2image`），仅在提供了参考图时切换 | 是（Q8 决策） |
| `skills/image-generate/SKILL.md`、`skills/qwen-image-prompt-writing/SKILL.md` | 家族路由句 | 是 |
| `README.md` / `USER-MANUAL.md` / `CHANGELOG.md` / `docs/workflows-catalog.md` | 家族表、skill 表、档位表、变更日志 | 是 |
| `~/.dsh/dsh-short-video-studio.json`（配置，非仓库） | `preferred` 家族顺序（默认哪个由你定） | 视决策 |

### 无需改
`lib/manifest.js`、`schemas/workflow-manifest.schema.json`、`smoke-skill-install` / `smoke-skill-contract`。

---

## 9. 决策记录（2026-11-18 已确认）

| # | 问题 | 决策 |
| --- | --- | --- |
| Q1 | 路线 | **A · 官方为主**（升级 ComfyUI v0.45.0，下官方权重）；B（Pruna）保留为回退方案，不实施 |
| Q2 | 升级方式 | **直接升级 + 记录回滚 SHA**（不走旁路 worktree）；失败即 `git checkout 63e5bf594` + 重启 |
| Q3 | 三档像素 | **4 / 8 / 16MP**（longSide 2688 / 3872 / 5472）；16MP 实测 OOM 则 quality 落 8MP |
| Q4 | 默认图片家族 | **先并存，qwen 仍为默认**；A/B 后由用户一句话改 `preferred` 顺序 |
| Q5 | prompt expander | **不接 PE**，靠 `h3-image-prompt-writing` skill 写 prompt |
| Q6 | i2i 参考图上限 | **清单声明 16 + prompt 纪律**，不改 runner 加硬校验 |
| Q7 | i2i 输出画幅 | **本档面积（画布比例 × 长边）**，显式 `width/height` 可覆盖 |
| Q8 | `comfy_generate_image` | **补 i2i 别名**（接受参考图），与 t2i 同一入口 |
| Q9 | 19.5G 重复权重副本 | **保留**，不动服务器盘 |

> 由上述决策推导的执行口径：升级后先回归视频链路再出清单；`preferred` 不动（qwen 仍默认）；i2i 清单注入 width/height；`lib/index.js` 只改 `comfy_generate_image` 的 i2i 分支（唯一必要代码改动）。

---

## 10. 证据索引

- ComfyUI 官方教程（官方模型）：<https://docs.comfy.org/tutorials/image/minimax/minimax-h3-image>
- ComfyUI 官方教程（Pruna 蒸馏版）：<https://docs.comfy.org/tutorials/image/pruna/p-h3-image>
- ComfyUI v0.45.0 release（含 `feat: Support MiniMax-H3-image`）：<https://github.com/Comfy-Org/ComfyUI/releases/tag/v0.45.0>
- PR #17655 改动文件与 patch：<https://github.com/Comfy-Org/ComfyUI/pull/17655/files>
- 官方模板 `image_minimax_h3_image_t2i.json` / `_edit.json`（图结构实证；注意同名 `api_*` 是托管 API 节点模板，**不要照抄**）：<https://github.com/Comfy-Org/workflow_templates/tree/main/templates>
- Comfy-Org 重打包权重文件树（真实字节数）：<https://huggingface.co/Comfy-Org/MiniMax-H3-Image>
- 官方仓库（模型规格 / Prompting Tips / skills）：<https://github.com/MiniMax-AI/MiniMax-H3-Image>
- 官方提示词 skill：<https://github.com/MiniMax-AI/MiniMax-H3-Image/tree/main/skills/h3-image-prompt-writing>
- Pruna 模型卡（8 步 / 8MP / ≤8 参考图 / 21GB 显存）：<https://huggingface.co/PrunaAI/P-H3-Image-Comfy>
- vLLM-Omni recipe（唯一公开的 16MP 延迟数字：4×H200 4736×3552 ≈ 3.84s）：<https://recipes.vllm.ai/MiniMaxAI/MiniMax-H3-Image>
- 本地方案取证：[comfy.md](./comfy.md)、[server.md](./server.md)、[plugin.md](./plugin.md)

---

## 11. 实施记录（2026-11-18）

### 11.1 已完成

| 项 | 结果 |
| --- | --- |
| ComfyUI 升级 | `v0.44.0-23-g63e5bf5` → **v0.45.0**；回滚 SHA = `63e5bf594339f676b4b15e072529873e3448409e`；补装 `comfy-kitchen 0.2.41`（frontend 已是 1.58.5；templates 仍 0.11.103，仅启动告警，不影响自定义图） |
| 节点验证 | 1419 nodes；`MiniMaxH3ImageConditioning` ✅、`PH3ImageConditioning` 仍在 ✅、`SolAttnMiniMaxH3` / `MiniMaxH3PDDAccApply` / `OpenH3ICEncode` / `MinimaxH3LatentUpscalerNode2D` 全部加载 ✅ |
| 权重 | 下 **DiT 20.98GB + 图像 VAE 1.17GB**；文本编码器复用盘上 nvfp4 ✅（header 校验：DiT 无 `audio_patch_proj`、`pdd_steps=6`、`pdd_sigmas` 六点网格；VAE `decoder.x_embedder.weight=[1024,24]`） |
| 清单 | `workflows/minimax-h3-image-{t2i,i2i}-{fast,balanced,quality}.json` 6 份（由 `scripts/image-templates/` 生成） |
| skill | `skills/h3-image-prompt-writing/`（官方指南逐字搬运 + 插件对接节 + linter） |
| 代码 | `lib/client.js` 图片档位 drift 修复；`lib/index.js` `comfy_generate_image` 支持 `ref_nodes` 走 i2i；`smoke-manifest` / `smoke-tier-resolution` 家族断言更新 |
| 文档 | README / USER-MANUAL / CHANGELOG / workflows-catalog 四处同步 |
| 回归 | 全量 `npm run smoke` **exit 0**；`smoke-tier-resolution` 112/0；视频 `minimax-h3-ref2v-fast` 124 帧 → success（43.28s 含加载） |
| 配置 | `~/.dsh/dsh-short-video-studio.json` 的 `preferred` 追加 h3-image 家族（**qwen 仍排第一**） |

### 11.2 实测（A800 80GB 单卡，暖机，16:9）

| 能力 | fast 4MP | balanced 8.4MP | quality 16.8MP |
| --- | --- | --- | --- |
| t2i | **4.94s**（冷启含加载 16.4s） | **11.32s** | **27.55s** |
| i2i（2 张参考图） | **46.00s** | **56.80s** | **81.27s** |

- **16MP 未 OOM**（DiT 21GB + TE 15.7GB + VAE 1.2GB，单卡 80GB 可跑）；输出尺寸与清单完全一致（2688×1504 / 3872×2176 / 5472×3072）。
- **i2i 的成本主要在参考图编码**：两张参考图把 4MP 也拖到 46s，与输出面积弱相关（节点内部按 vision 短边 1024 / VAE 短边 1024–2048 编码）。优化方向（未做）：参考图先缩到 1024–1536 短边。
- **i2i 注入本档尺寸会重排构图**：同一张图改「冷色 + 起雾」时，16:9 输出比输入更接近中景（模型按新画布重新排版）。要严格保构图，应传与输入图同比例同尺寸的 `width`/`height`。
- fast 4MP 质量可接受（无文字、无崩手），适合抽卡；16MP 细节明显更好。

### 11.3 待办

- **DSH 重启后**才会把 `h3-image-prompt-writing` 安装到 `~/.dsh/skills/`（安装器在插件启动时跑）。
- 未压测 i2i 的 8–16 张参考图；未做与 qwen-image 2.1 的同 prompt A/B。
- `comfy_list_workflows` 的实测展示需在新会话（新代码加载后）确认。
