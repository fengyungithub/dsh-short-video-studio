# MiniMax-H3-Image × ComfyUI 官方支持事实（供新增 image.text2image / image.image2image 清单）

取证时间：2026-11-18。全部结论来自原始文件（模板 JSON / 官方教程页 / ComfyUI 源码与 PR patch / HF 仓库文件树），不采信搜索摘要。
取证范围：官方资料（本机 ComfyUI 172.16.190.20 侧的实机取证见 `server.md`）。

## 0. 结论速览（清单层）

| 项 | 事实 |
| --- | --- |
| ComfyUI 最低版本 | **v0.45.0**（2026-11-10 发布，含 PR #17655 `feat: Support MiniMax-H3-image`）；教程页要求「ComfyUI 0.45.0+ 与模板包 0.11.104+」 |
| 额外自定义节点 | **不需要**。全部是 core 节点（UNETLoader / CLIPLoader / VAELoader / MiniMaxH3ImageConditioning / ConditioningZeroOut / KSampler / VAEDecode / SaveImage） |
| 一个 checkpoint 通吃 | T2I 与 Edit **同一套权重、同一个 conditioning 节点**，edit 只是多接 `images.image_N` |
| latent 来源 | **不是 EmptyLatentImage**。`MiniMaxH3ImageConditioning` 第 2 个输出就是 LATENT，宽高是它的输入字段 |
| 采样 | `steps=6, cfg=1, sampler=euler, scheduler=simple, denoise=1`（蒸馏 6 步，无 CFG 通道 ⇒ **没有负向提示词**） |
| 尺寸 | 面积 4MP～20MP（16MP 最佳），每边 **32 对齐**；节点默认 0 ⇒ 无参考图时 2048×2048 |
| 显存 | 权重合计 ≈ 47.5 GB（DiT 21 + TE 25.28 + VAE 1.17），**单卡 24 GB 跑不动 16MP** |
| 16MP 耗时 | 官方三方基准（vLLM 4×H200）：4736×3552 ≈ **3.84 s**；ComfyUI 单卡无官方数字（见 §6） |

## 1. 证据来源

- 官方教程页（全文已抓）：https://docs.comfy.org/tutorials/image/minimax/minimax-h3-image
- 模板（**本地推理版**，本文图结构以此为准）：
  - https://raw.githubusercontent.com/Comfy-Org/workflow_templates/main/templates/image_minimax_h3_image_t2i.json
  - https://raw.githubusercontent.com/Comfy-Org/workflow_templates/main/templates/image_minimax_h3_image_edit.json
- 同名 `api_*` 模板是**托管 API 节点**（单个 `MinimaxH3ImageNode`，widget 是 `model/size=2K/size.aspect_ratio/enhance_prompt/seed`），**与本地推理无关，不要照抄**：
  - templates/api_minimax_h3_image_t2i.json、templates/api_minimax_h3_image_image_edit.json
- 节点实现：https://raw.githubusercontent.com/comfyanonymous/ComfyUI/master/comfy_extras/nodes_minimax_h3.py （`MiniMaxH3ImageConditioning`，line 711 起）
- PR #17655 变更文件清单与 patch：https://api.github.com/repos/comfyanonymous/ComfyUI/pulls/17655/files
- 版本：https://api.github.com/repos/comfyanonymous/ComfyUI/releases/tags/v0.45.0 （`comfyui_version.py` = `0.45.0`）
- HF 文件树（真实字节数）：`https://huggingface.co/api/models/<repo>/tree/main?recursive=true`
  - Comfy-Org/MiniMax-H3-Image、MiniMaxAI/MiniMax-H3-Image、MiniMaxAI/MiniMax-H3
- 模型卡：https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/README.md
- 三方基准（模型卡引用）：https://recipes.vllm.ai/MiniMaxAI/MiniMax-H3-Image

> 注意：官方模板文件名是 `image_minimax_h3_image_t2i.json`，**不是** `templates/image_minimax_h3_image_t2i.json` 之外的其它变体；`templates/` 目录经 git tree API 全量枚举确认存在（该目录 >1000 文件，GitHub contents API 会截断，枚举必须用 git tree API）。

## 2. T2I 图结构（API-format 可用的等价图）

官方 `image_minimax_h3_image_t2i.json` 是 UI 格式，主体被封在一个 **subgraph**（`Text to Image (MiniMax H3 Image)`）里；subgraph 与顶层同为 14 个节点。下面是解包后的真实节点与连接（class_type 为 ComfyUI 真实节点 id）：

| # | class_type | 关键 inputs | 输出 |
| --- | --- | --- | --- |
| 1 | `UNETLoader` | `unet_name = minimax_h3_image_pruned_int8_convrot.safetensors`，`weight_dtype = default` | MODEL |
| 2 | `CLIPLoader` | `clip_name = qwen3vl_32b_minimax_h3_int8_convrot.safetensors`，**`type = "minimax"`**，`device = default` | CLIP（主文本编码器） |
| 3 | `VAELoader` | `vae_name = minimax_h3_image_vae_fp16.safetensors` | VAE |
| 4 | `MiniMaxH3ImageConditioning` | `clip←2[0]`、`vae←3[0]`、`prompt`、`width←ResolutionSelector`、`height←ResolutionSelector`、可选 `images.image_1..image_N` | **`positive` = 输出0（CONDITIONING）**、**`LATENT` = 输出1** |
| 5 | `ConditioningZeroOut` | `conditioning←4[0]` | CONDITIONING（= 负向，纯占位） |
| 6 | `KSampler` | `model←1[0]`、`positive←4[0]`、`negative←5[0]`、**`latent_image←4[1]`**、`seed`、`steps=6`、`cfg=1`、`sampler_name=euler`、`scheduler=simple`、`denoise=1` | LATENT |
| 7 | `VAEDecode` | `samples←6[0]`、`vae←3[0]` | IMAGE |
| 8 | `SaveImage` | `images←7[0]`、`filename_prefix` | — |
| (9) | `ResolutionSelector` | `aspect_ratio / megapixels / multiple=32` | width INT、height INT → 4 的 width/height |

要点（写清单必须遵守）：

1. **没有 EmptyLatentImage**。像素尺寸是 conditioning 节点的两个 INT 输入；latent 由它算出：`torch.zeros([1, 24, 1, height//16, width//16])`（**24 通道、16× 空间下采样**，不是常见的 16ch/8×）。
2. **prompt 注入点是 conditioning 节点（nodeId 对应上面 #4）的 `prompt` 字段**，不是任何一个「TextEncode*」节点。
3. `width`/`height` 允许填 0：填 0 时 = 有参考图则取 `image_1` 参考缩放后的尺寸，无参考图则 **2048×2048**。节点 `step=32`。
4. 负向是 `ConditioningZeroOut(positive)`。因为 cfg=1，负向分支实际不产生作用 —— **模型侧没有真正的负向提示词能力**。
5. 可选 PE（提示词扩写）分支：`CLIPLoader(qwen3.5_9b_w4a8_gptq.safetensors, type="minimax")` → `TextGenerateV2`（`thinking=true, use_default_template=true, max_length=8192`）→ `JsonExtractString(key="expanded_caption")` → `ComfySwitchNode`（在「原始 prompt」与「扩写后 prompt」之间切换）→ `PreviewAny` → 4 的 `prompt`。**T2I 模板默认 PE 关闭**（`ComfySwitchNode.switch = false`），**Edit 模板默认开启**。
6. 模板默认画布是 4MP（`ResolutionSelector.megapixels = 4`，1:1），刻意低于原生分辨率以照顾小显存；上升档位靠调 megapixels。

### 2.1 与本地清单 schema 的对应（`workflows/qwen-image-21-*.json` 同构写法）

```jsonc
"graph": {
  "1": {"class_type":"UNETLoader","inputs":{"unet_name":"$assets.unet","weight_dtype":"default"}},
  "2": {"class_type":"CLIPLoader","inputs":{"clip_name":"$assets.clip","type":"minimax","device":"default"}},
  "3": {"class_type":"VAELoader","inputs":{"vae_name":"$assets.vae"}},
  "4": {"class_type":"MiniMaxH3ImageConditioning","inputs":{"clip":["2",0],"vae":["3",0],"prompt":null,"width":null,"height":null}},
  "5": {"class_type":"ConditioningZeroOut","inputs":{"conditioning":["4",0]}},
  "6": {"class_type":"KSampler","inputs":{"seed":null,"steps":6,"cfg":1,"sampler_name":"euler","scheduler":"simple","denoise":1,"model":["1",0],"positive":["4",0],"negative":["5",0],"latent_image":["4",1]}},
  "7": {"class_type":"VAEDecode","inputs":{"samples":["6",0],"vae":["3",0]}},
  "8": {"class_type":"SaveImage","inputs":{"images":["7",0],"filename_prefix":null}}
}
```

与现有清单 schema 的两处**结构性差异**（写新清单时会踩）：

- `params.width/height` 的注入目标要从「latent 节点」改成 **conditioning 节点**（上表 #4），因为不存在 EmptyLatentImage。
- `params.steps` **不能由档位随意抬降**：6 是蒸馏网格（见 §4），换档应改**面积**而不是步数。

## 3. Edit 图结构（与 T2I 的差异只有 4 处）

官方 `image_minimax_h3_image_edit.json`（UI 格式，无 subgraph）解包：

- 多一个 `LoadImage`（模板示例 `vintage_yellow_taxi.png`）→ **`MiniMaxH3ImageConditioning.images.image_1`**；要加参考图就再加 `LoadImage` 接 `images.image_2`/`image_3`……，并且（若开 PE）**同时接到 `TextGenerateV2.images.imageN`**（官方 Note 明确要求两处都接）。
- 多一条参考图预处理链：`LoadImage` → `ResizeImageMaskNode(resize_type="scale total pixels", resize_type.megapixels=4, scale_method="area")` → `ResizeImageMaskNode(resize_type="scale to multiple", resize_type.multiple=32)` → 既喂 `images.image_1`，又喂 `GetImageSize`。
- `GetImageSize` 的 width/height 输出 → conditioning 的 `width`/`height`（**即 edit 默认沿用输入图尺寸，而非 ResolutionSelector**）。对应 API 模板里 `size.aspect_ratio = "auto"`。
- 结尾多一个 `ImageCompare`（前/后对照，纯展示，可省）。
- 采样参数与 T2I 完全一致：6 / 1 / euler / simple / denoise 1。

清单含义：**edit 不需要额外模型或 adapter**，只要把参考图接到 `images.image_1`（要编辑的那张）以及 `image_2+`（身份/道具/材质/构图参考），并在 prompt 里用 `<Picture 1>`、`<Picture 2>`… 指代。

## 4. 采样与尺寸约束（模型侧硬事实）

- **6 步是蒸馏网格，不是经验值**。原仓库 `pdd_config.json` 内容就是这张表：
  ```json
  {"num_inference_steps":6,"sigmas":[1.0,0.9675236940383911,0.8875485062599182,0.75,0.5327739119529724,0.23200887441635132,0.0]}
  ```
  ComfyUI 走的是 `comfy/ldm/minimax/sampling.py` 新增的 `MiniMaxH3ImageModelSampling`：它从 checkpoint 的 `unet_config["pdd_sigmas"]` 读这张网格，`sigma()` 在**网格索引上线性插值**。类注释原文：「sigma() is linear in the grid index, so the stock schedulers at pdd_steps steps land on the grid the heads were distilled for; the flow shift is unused.」
  ⇒ **非 6 步落在网格之外（插值/跳格），不是「报错」而是「偏离蒸馏配方」**；官方模板与教程都只给 6 步。清单应把 steps 固定 6，用面积分档。
- **cfg 必须 1**：教程原文「With guidance at 1 there is no classifier-free guidance pass, so the templates carry no negative prompt. Write everything you want, including things to avoid, into the positive prompt.」
  ⇒ 负向提示词**不是被拒绝，而是无效**（cfg=1 时负向分支不进前向）。**要规避的东西必须写进正向 prompt。**
- **尺寸**：每边 32 对齐（`CANVAS_MULTIPLE = 32`，节点 `step=32`），「any width and height are accepted」；有效工作区 **≈4 MP ~ 20 MP，16 MP 最佳**（模型卡 + 教程 + 模板 Note 三处一致）。
  官方 16MP 尺寸表：

  | 比例 | 尺寸 |
  | --- | --- |
  | 1:1 | 4096×4096 |
  | 4:3 / 3:4 | 4736×3552 / 3552×4736 |
  | 3:2 / 2:3 | 5024×3360 / 3360×5024 |
  | 16:9 / 9:16 | 5472×3072 / 3072×5472 |
  | 21:9 | 6272×2688 |

- **seed**：`KSampler.seed` 正常可用（模板里有 `control_after_generate=randomize`）。
- **参考图上限**：教程「up to 16 references」、模型卡「supports up to 16 reference images」；节点 autogrow `max=100`。**官方承诺 16，节点不拦到 100** —— 清单按 **16** 卡。
- **参考图无需预处理**：教程原文「Reference images need no preparation: the template rounds the source to a multiple of 32 px, and ComfyUI scales the internal copies itself, a 1024 px short edge for the vision side and a short edge clamped between 1024 and 2048 px for the VAE side, both on the 32 px grid.」源码常量印证：`IMAGE_REF_SHORT_EDGE = 1024`、`IMAGE_REF_VAE_MAX_SHORT_EDGE = 2048`。
- **VAE 编码侧有 42 种子**：图像 VAE 的 encode 走「后验采样」（`IMAGE_ENCODE_SEED = 42`，0.45.0 由 `PH3_IMAGE_ENCODE_SEED` 改名而来）⇒ 同图同参数可复现，但 edit 的参考 latent 不是确定性均值编码。

## 5. 权重：放哪些文件、多大（ComfyUI 路径）

官方 4 文件路线（教程「Four files go under ComfyUI/models」，Comfy-Org 重打包单文件；**不是**原仓库 multi-shard diffusers 格式）：

| 目录 | 文件 | 真实字节数（HF tree） | 中文口径 |
| --- | --- | --- | --- |
| `models/diffusion_models/` | `minimax_h3_image_pruned_int8_convrot.safetensors` | 20,979,314,802 | 19.5 GiB / 21 GB |
| `models/text_encoders/` | `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` | 27,141,342,152 | 25.28 GiB |
| `models/vae/` | `minimax_h3_image_vae_fp16.safetensors` | 1,168,505,312 | 1.09 GiB / 1.17 GB |
| `models/text_encoders/` | `qwen3.5_9b_w4a8_gptq.safetensors`（**可选 PE**） | 7,343,591,088 | 6.84 GiB / 7.34 GB |

合计（不含 PE）≈ **49.3 GB**；含 PE ≈ **56.6 GB**。

**同仓库还有其它精度的替代权重**（Comfy-Org/MiniMax-H3-Image 实测文件树，可用于低显存档）：

| 文件 | 字节 | 备注 |
| --- | --- | --- |
| `diffusion_models/minimax_h3_image_pruned_bf16.safetensors` | 40,234,657,162 | BF16，质量上限 |
| `diffusion_models/minimax_h3_image_pruned_w4a8.safetensors` | 12,549,794,530 | W4A8，最省显存 |
| `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` | 15,687,142,551 | NVFP4，需 Blackwell |

### 5.1 能否复用 MiniMax-H3 的 text_encoder？

**能，而且就是同一个**。模型卡 `text_encoder` 行：「the full Qwen3-VL text encoder of MiniMax-H3, unchanged. The DiT reads the hidden states of its 50th layer.」；`MiniMaxAI/MiniMax-H3` 与 `MiniMaxAI/MiniMax-H3-Image` 两个仓库的 `text_encoder/model-0000N-of-00014.safetensors` **逐文件字节数完全一致**（4,932,328,944 / 4,875,990,528 / … / 3,270,697,008，合计 ≈ 66.7 GB）。

但注意两点：

1. **不能直接把原仓库 multi-shard 丢进 ComfyUI**。ComfyUI 的 `CLIPLoader` 吃单文件，实验室用的是 Comfy-Org 重打包的 `qwen3vl_32b_minimax_h3_int8_convrot.safetensors`（int8 + convrot 量化、单文件）。原格式需要转换/合并，官方未提供 ComfyUI 侧转换脚本。
2. **模型卡的「Not in this repository」与实际文件树矛盾**：卡里写 text_encoder 不在本仓库、要从 `MiniMaxAI/MiniMax-H3` 的 `text_encoder/` 载入；但 `MiniMaxAI/MiniMax-H3-Image` 的 tree API 里确实有同名同大小的 `text_encoder/` 14 shard。结论：**两处都能拿到同一份 encoder，复用 H3 的不需要额外下载或转换**（仅指 HF 侧；ComfyUI 侧仍要 Comfy-Org 的单文件）。

### 5.2 `pdd_fused_heads.safetensors` + `pdd_config.json` 是否必需？

- **在 ComfyUI 路线里：不需要单独放置，也不在 `models/` 任何子目录里。** 官方教程的 4 文件清单、模板 `Model Links` 的目录树、均无 pdd_* —— Comfy-Org 的重打包把每步输出头（per-step heads）与蒸馏网格**烘进了 checkpoint**（`pruned` 即指此）。
- 源码印证：`comfy/model_detection.py` 从 checkpoint metadata 读 `transformer.pdd_steps`（`json.loads(metadata["config"]).get("transformer",{}).get("pdd_steps",1)`），并据此把输出层切成每流 `pdd_steps` 个头（`latents_dim = video_out.shape[0] // (4*pdd_steps)`）；`MiniMaxH3ImageModelSampling` 从 `unet_config["pdd_sigmas"]` 读那张 6 步网格。
- **在 HF 原始仓库里：它们是必需的**（`pdd_fused_heads.safetensors` 11.8 MiB 替代 transformer 的输出层，`pdd_config.json` 174 B 给采样表），那是给 diffusers/SGLang/vLLM 路线用的，且 `model_index.json` 会把 `transformer/` 里删掉的输出层从 pdd_fused_heads 补回。两条路线不要混。

### 5.3 tokenizer / processor 是否需要？

**不需要单独放**。ComfyUI 自带 tokenizer：`comfy/text_encoders/minimax.py` 的 `MiniMaxH3Tokenizer`（`embedding_size=5120, embedding_key="qwen3vl_32b"`，继承 `Qwen3VLSDTokenizer`）在仓库内实现，`comfy/text_encoders/` 下没有 `minimax_tokenizer` 文件夹也不影响（HF 原始仓库的 `tokenizer/` + `processor/` 共 23 MB 只有非 ComfyUI 路线才用）。
**PR #17655 只给 tokenizer 加了 `picture_label` 参数**（默认 `"<Picture %d>: "`，image 路线传 `"Picture %d: "` 无尖括号），文本编码逻辑本身没动。

## 6. 硬件：显存、offload、16MP 耗时

**ComfyUI 侧官方没有给显存数字或耗时**（教程页、模板 Note、README 均无）。可从权重与激活推算下限：

- 权重：DiT 21 GB + TE 25.28 GB + VAE 1.17 GB ≈ **47.5 GB**。
- 教程只给了一条 OOM 逃生口：「If an edit runs out of memory, enable the Resize Image/Mask node in the template and lower its megapixels before sampling.」；T2I 的等价手段是调 `ResolutionSelector.megapixels`。
- 模板 Note：「This workflow starts at a reduced default resolution(4MP). Raise the size if your GPU has enough memory.」⇒ 官方预期用户可能连 16MP 都放不下。
- **判断：ComfyUI 单卡 16MP 现实门槛 ≥ 80 GB 级（H100/A100-80G 或 H200），24 GB / 48 GB 卡只能跑 4MP 档且需依赖 ComfyUI 自身的模型 offload。** 这一点属推断，非官方声明。

**16MP 单图耗时（唯一有实测数字的官方引用）**：模型卡把 vLLM-Omni recipe 作为「measured latency」引用，https://recipes.vllm.ai/MiniMaxAI/MiniMax-H3-Image 「Measured latency (4×H200, SP 4)」并发 1、三次热请求中位数：

| 请求 | 延迟 |
| --- | --- |
| t2i 1024×1024 | 0.77 s |
| t2i 2048×2048 | 0.88 s |
| **t2i 4736×3552（≈16.8 MP）** | **3.84 s** |
| edit 2048×2048（1 张参考） | 1.35 s |

⇒ **16MP 单图量级 = 数秒（4 GPU 张量并行、H200、vLLM 优化栈）**。该数字**不能**移植到 ComfyUI 单卡（单卡要顺序走 DiT 50 层 × 6 步 + TE 前向 + VAE 编解码，且无 4 卡切分），仅作量级参考。

补充：同页「Single RTX 4090 (community deployment)」——1×4090 24 GB 用 layerwise offload（`{"mode":"layer","components":["dit","text_encoder"]}`）成功出了 **1024×1024 与 6272×2688** 的 t2i；但明确声明「it does not qualify the public image or establish RTX 4090 peak memory, throughput, or image-editing support」。⇒ 24 GB 能跑通（慢），不能算成片档。

## 7. 已知真实约束（issue / 文档口径）

| 约束 | 事实与出处 |
| --- | --- |
| 16MP OOM | 官方承认会发生，唯一官方手段是**降 megapixels**（教程 §「If an edit runs out of memory…」）。ComfyUI 侧未见针对该模型的自动分块/tiling 开关（VAE 与 DiT 都没有暴露 tile 参数） |
| 低分辨率质量差 | 模板 Note 原文「MiniMax H3 Image doesn't work well in low resolution, so this workflow upscale the input image to 4MP at first.」；有效区 4–20 MP，16 MP 最佳 ⇒ **2048 长边（≈1.2–2.3 MP）落在有效区之下，属「会跑但质量崩塌」区间** |
| 参考图上限 | 官方 16（教程 + 模型卡一致），节点 autogrow `max=100` 只是 schema 上限，**清单按 16 卡** |
| 负向提示词 | cfg=1 ⇒ 无 CFG 通道，负向无效；规避项写进正向 prompt |
| 非 6 步 | 不报错，但离开蒸馏网格（`pdd_sigmas` 线性插值），效果不可控 |
| 32 对齐 | 节点 `step=32`；参考图由 ComfyUI 内部自行缩放到 32 网格（vision 短边 1024 / VAE 短边夹在 1024–2048） |
| 单一 checkpoint | 无 edit 专用模型、无 adapter 需要加载 |

> 未取证：ComfyUI 官方未公布「本机 16MP OOM 的真实显存峰值」与「单卡 16MP 秒数」，`server.md`（本机 172.16.190.20 侧）应以实测评测补这两项。

## 8. 升级兼容性风险（0.45.0 vs 现行 0.44 视频链路）

PR #17655 改了 10 个文件（`git show` 口径的 +/−）：

```
194+  93- comfy/ldm/minimax/model.py
 32+   0- comfy/ldm/minimax/sampling.py      (新文件)
 37+  14- comfy/ldm/minimax/vae.py
  1+   1- comfy/lora.py
 19+   3- comfy/model_base.py
  5+   3- comfy/model_detection.py
  7+   2- comfy/sd.py
 12+   0- comfy/supported_models.py
  3+   2- comfy/text_encoders/minimax.py
 76+  18- comfy_extras/nodes_minimax_h3.py
```

逐项判断（**针对现有 H3 视频工作流 + 第三方自定义节点 SolAttn-Ampere / PDD-Acc / Open-H3-Regenerate / h3 latent upscaler / H3-Motion-Context**）：

| 文件 | 改动实质 | 风险 |
| --- | --- | --- |
| `comfy/ldm/minimax/model.py` | **重构**：`final_layer.forward` 旧签名 `(x, t_emb, video_seg, audio_seg, sigma, sample_sigmas, shifts)` 被替换（image 变体改为 `self.final_layer(h, t_emb, (va,vb,t_row[t]), None, sigma, …, (self.pdd_sigmas,))`）；PDD head bank 逻辑重写（`pdd_grid` / `pdd_steps` 属性）、packed 序列的 segment/audio_patch_proj 组织被改写 | **高**（对 monkey-patch 型自定义节点）。凡是 patch 了 `final_layer`、`_pdd_head`、`forward` 或依赖旧 `video_seg/audio_seg` 三元组语义的节点（PDD-Acc 最直接、H3-Motion-Context / Open-H3-Regenerate 次之）**必须重新适配**。股票工作流走公开节点不受影响 |
| `comfy/lora.py` | 唯一改动是加守卫：`... for k in ("...video_out.weight","...audio_out.weight") if k in sd` | **低**，纯 bugfix（image 模型没有 audio_out，不加守卫会 KeyError）。PDD 分支（`pdd_steps > 1` 只 patch head 0）逻辑未变 |
| `comfy/model_detection.py` | 识别谓词从 `video_patch_proj + audio_patch_proj` 改为 `video_patch_proj + condition_proj`，再按有无 `audio_patch_proj` 分流 `minimax_h3` / `minimax_h3_image` | **中**。① 若某个在用 H3 视频 checkpoint 缺 `condition_proj.weight`，将**不再被识别为 H3**（直接掉出识别，报 unknown model）；② 视频侧 `audio_latents_dim`/`latents_dim` 公式未变，PDD 仍按 metadata 的 `pdd_steps` 切头 |
| `comfy/model_base.py` | `MiniMaxH3.__init__` 增加 `unet_model=` 关键字（有默认值）；`extra_conds` 的 `latent_shapes` 从「非 None 就传」改成「**长度 > 1 才传**」（注释：the image model samples one stream）；新增 `MiniMaxH3Image` 子类 | **低～中**。视频 AV latent 是 2 流 ⇒ 不变；只有单流视频 latent 的路径才会改行为。新增子类不改旧类 |
| `comfy/sd.py`（VAE 探测） | 单帧解码器分支里新增 `sd["decoder.x_embedder.weight"].shape[0] == 1024` 判据（1024 ⇒ MiniMaxH3ImageVAE，否则 PH3ImageVAE）；**该 key 是直接下标访问** | **中**。若某单帧 VAE 权重缺 `decoder.x_embedder.weight`，从「能加载」变为 **KeyError 崩溃**（影响 p-h3-image / Pruna 路线的 VAE）。需在 0.45.0 上实跑一次该 VAE 验证 |
| `comfy/ldm/minimax/vae.py` | 新增 `MiniMaxH3ImageVAE`；`ViT3DDecoder` 增 `rope_dims`（默认 3）并把 `create_token_ids` 改成取尾部 `self.pos_embed.n_dim` 维；模块常量 `PH3_IMAGE_ENCODE_SEED` → `IMAGE_ENCODE_SEED` | **中低**。默认参数下视频解码路径等价；但**常量改名会 break 任何 import 旧名的外部代码** |
| `comfy/supported_models.py` | 纯新增 `MiniMaxH3Image` 类 + 注册表追加 | **低**（追加式） |
| `comfy/ldm/minimax/sampling.py` | 新文件，仅 image 用 | **低** |
| `comfy/text_encoders/minimax.py` | `tokenize_with_weights` 增 `picture_label="<Picture %d>: "` 默认参数；文档字符串加 image 格式 | **低**（默认值保持视频行为） |
| `comfy_extras/nodes_minimax_h3.py` | 新增 `MiniMaxH3ImageConditioning`；+76/-18 里含既有节点改动 | **低～中**：若既有视频节点的 input schema 顺序变化，**已保存的 API-format 前端工作流 JSON 可能错位**，建议升级后重载一次模板 |

**总评：股票 H3 视频工作流 = 低～中风险（识别谓词与 VAE 探测两处有边界 case）；带自定义节点（PDD-Acc / SolAttn / Regenerate / Motion-Context）= 高风险（`model.py` 的 final_layer/PDD 结构被重写）。**
建议落地顺序：先在旁路环境升 0.45.0 → 跑一条现有视频镜头的 smoke（同一 checkpoint 能被识别、能出片）→ 再逐个验自定义节点；视频产线未验证前不要直接替换生产环境。

---
附：本文件仅覆盖官方资料侧。本机 ComfyUI（172.16.190.20）的实机版本、权重到位情况、显存/耗时实测见同目录 `server.md`。
