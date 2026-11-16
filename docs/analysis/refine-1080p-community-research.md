# 1080p 目标分辨率：社区 / 上游实现与语义惯例（外部调研）

> 任务：为「把 `video.upscale` 与 `video.regenerate` 统一成一条契约、并正式支持 1080p 目标」提供**外部证据**。
> 范围：只做外部调研 + 少量仓库内比对，**不改任何源码 / 清单**。
> 方法：web_search / web_fetch 抓上游 README、上游推理代码、官方 ComfyUI 文档与模板 JSON、GitHub issue/PR；拿不到的明确标注。
> **可信度分级**：**A** = 上游官方文档 / 官方代码（可复现）；**B** = 上游仓库内的 issue/PR、维护者说明、官方模板（一手但非规范）；**C** = 第三方汇总/教程（交叉参考用，不作判据）。
> **本文所有 API 名、参数名、数字均来自下列链接，未做推测性命名。** 抓取失败的页面单列在 §9，不冒充已核实。

---

## 0. 结论速览（TL;DR）

1. **唯一「原生按目标短边工作」的成熟实现是 SeedVR2**：ComfyUI 封装把 `resolution` 直接定义为「目标**短边**像素（默认 1080），自动保持比例」，并用 `max_resolution`（任一边上限，超出自动压回）兜 OOM —— 这正是「target 语义」在模型侧的现实形态。[numz README](https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler)（A）
2. **但 ComfyUI 官方原生 SeedVR2 支持走的是另一条路：倍率 + 像素预缩放**（`ResizeImageMaskNode` = "scale by multiplier" 2、lanczos，然后 SeedVR2 在该尺寸上做恢复），**没有** target 短边控件。[官方模板 JSON](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/utility_seedvr2_3b_int8_upscale_video.json)（A）⇒ **同一个模型，封装不同，尺寸语义就不同**：「模型能力」与「封装语义」必须分开声明。
3. **Real-ESRGAN 的倍率写在权重里**（x2 / x4 是两套 checkpoint），官方 CLI 的 `--outscale` 语义是「模型按原生倍率出图 → **Lanczos 重采样**到目标倍率」，默认 4。存在支持 X1–X3 的小模型（`realesr-general-x4v3`、`realesr-animevideov3`），但仍是在 4× 图上重采样，不是原生任意尺寸。[model_zoo](https://github.com/xinntao/Real-ESRGAN/blob/master/docs/model_zoo.md)、[utils.py](https://github.com/xinntao/Real-ESRGAN/blob/master/realesrgan/utils.py)（A）
4. **RelayVSR 的倍率来自 checkpoint、不是参数**：2× 模型只能配 2× VAE，混配直接失败；官方示例 768×1344 → 1536×2688；OOM 只能「分段跑」。**没有**任意目标尺寸入口。[官网文档](https://github.com/comfy-org/docs/blob/main/tutorials/utility/relayvsr.mdx)（A）
5. **重生成类（扩散精修）必须落在固定网格，且「1080p」在上游就是 `1920×1088` 计算 + 裁掉 8 行**：NVIDIA 参考代码 `RESOLUTIONS = {"1080p": (1088, 1920, 1080), ...}` 注释写明「1080P 与 4K 按 1088 / 2176 行计算（整 latent patch），只保留中心 1080 / 2160 行」。[pipeline.py](https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/pipeline.py)（A）社区包同样有 `Finish Frames` 做「1088 → 1080 裁行」。[rdh9616 README](https://github.com/rdh9616/ComfyUI-Open-H3-Regenerate)（B）
6. **32 对齐不是玄学，是「VAE 空间压缩 × DiT patch」**：H3 VAE 空间 16×（latent `h//16`）、DiT `patch_size=(1,2,2)` ⇒ 像素 32 网格；1080/32 = 33.75 **不在网格上**，1088 = 34×32 才是最近的网格点。[geometry.py](https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/geometry.py)（A）⇒ 「1080p 只能出 1088」是**网格的必然**，不是实现偷懒。
7. **「1080p」没有国际强制标准，平台也没有分辨率门禁**：抖音**官方公开文档只写了下限 720p（1280×720）**，「1080×1920 是最佳尺寸」是 9:16 的算术而不是官方规则（第三方核对 + 转引官方链接，**C，需人工复核**）。[scenemixer 核对页](https://scenemixer.cn/guides/best-resolution-for-youtube-shorts/)（C）
8. **没有任何成熟工具把 `factor / short-side / fixed-grid` 统一进一个 `target` 字段**。业界做法相反：**把语义分家并显式命名** —— ComfyUI 拆成 `Upscale Image`(w,h) / `Upscale Image By`(factor) / `Scale Image to Max Dimension` / `Scale Image to Total Pixels` / `Upscale Image (using Model)` 五个节点；ffmpeg 用 `scale=` 表达式同时覆盖「倍率」(`iw*2`) 与「目标」(`-2`)；HandBrake 用「目标宽高 + modulus(2/16)」。⇒ **统一契约应该是「一个 tool + 显式 sizing 模式 + 显式 target 表」，而不是「一个 width/height 参数吃掉三种语义」。**（§6，A）
9. **要「精确 1920×1080」：重生成路径是原生的（内部 1088 再裁）；超分路径需要一次裁切或一次重采样，社区没有统一答案**。对 1.75:1 源的量化代价极小（裁掉约 0.8% 高度），对竖屏 0.571 源则要裁约 1.5% 宽度。建议默认「短边 1080 + 比例跟随（交付 1088）」，把「精确 1920×1080 / 1080×1920」做成**显式可选 fit=cover**，并在**成片阶段**一次性裁（§7）。

---

## 1. SeedVR2（ByteDance）：唯一原生支持「目标短边」的实现

### 1.1 官方能力：任意分辨率，但 1080p 有明确的硬件门槛

- SeedVR 系列的立论就是**任意分辨率恢复**，不依赖固定分辨率的扩散先验（对比「只能 512/1024、必须 patch 采样」的老方法）：*"enabling arbitrary-resolution restoration w/o relying on any pretrained diffusion prior"*。[ByteDance-Seed/SeedVR readme.md](https://github.com/ByteDance-Seed/SeedVR/blob/main/readme.md)（A）
- 官方 GPU 要求原文：**"1 H100-80G can handle videos with 100x720x1280. 4 H100-80G further support 1080p and 2K videos (sp_size=4)."**（A）
  ⇒ **1080p 在官方语境里是「4 卡 H100 级别」的目标**，单卡 80G 的参考档是 720p。这是「1080p 很贵」最权威的原始出处。
- 官方同时给了**质量陷阱**：*"Our methods tend to overly generate details on inputs with very light degradations, e.g., **720p AIGC videos**, leading to oversharpened results occasionally"*（A）。
  ⇒ 我们的源片正是 768p 的 AIGC ⇒ **AIGC 768p → 1080p 是「轻退化输入」，存在过度生成/过锐的已知风险**，需要实测对照，不能假设「倍率越高越好」。

### 1.2 ComfyUI 两条封装，尺寸语义完全不同

| | numz 社区包（官方推荐） | ComfyUI 原生支持 |
|---|---|---|
| 尺寸入口 | `resolution` = **目标短边**（默认 1080）+ `max_resolution`（任一边上限，超出自动压回） | `ResizeImageMaskNode`：`scale by multiplier` = **倍率**（模板默认 2，lanczos），SeedVR2 在放大后的尺寸上做恢复 |
| 时间维 | `batch_size`（4n+1）、`temporal_overlap`、`prepend_frames`；也可 `SeedVR2TemporalChunk(temporal_overlap)` | 同（`SeedVR2TemporalChunk` + `SeedVR2TemporalMerge`） |
| 显存 | VAE `encode_tiled/decode_tiled` + `tile_size/tile_overlap`、BlockSwap、GGUF | `VAEEncodeTiled`/`VAEDecodeTiled`（模板 512/128/64/8） |
| 来源 | [numz README](https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler)（A） | [模板 JSON](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/utility_seedvr2_3b_int8_upscale_video.json)（A）、[PR #14424](https://github.com/Comfy-Org/ComfyUI/pull/14424)（A）、[docs.comfy.org 教程](https://docs.comfy.org/tutorials/utility/seedvr2)（A） |

**要点**：原生模板那条路**先按倍率做像素重采样、再让模型在该尺寸上恢复**；numz 那条路**由模型自己决定目标尺寸**。
⇒ 统一契约里「尺寸来源」必须是**实现自报**的字段（factor / short-side / grid），不能由工具猜。

### 1.3 numz 封装暴露的尺寸相关参数（逐条，A）

- `resolution`：**目标最短边像素，默认 1080，自动保持比例**。
- `max_resolution`：**任意边的上限，默认 0 = 不限制；超出就自动缩小以避 OOM**。
- **"Flexible Resolution Support: Upscale to any resolution divisible by 2 with lossless padding approach"**（2.5.0 release notes）⇒ 官方**只承诺「能被 2 整除」**，没有 32/16 网格承诺。
- `batch_size`：**必须 4n+1（1, 5, 9, 13, 17, 21, 25, …）**；**时间一致性最少 5**；最好「等于镜头长度」；OOM 时官方要求**先上优化（offload / BlockSwap / GGUF），不要先降 batch 或分辨率**——因为它们直接掉质量。
- `uniform_batch_size`：把最后一批补齐（45 帧 + batch 33 → [33,33] 而不是 [33,12]），避免尾批时间伪影。
- `temporal_overlap`：批间重叠，**0–16 帧**。
- `prepend_frames`：开头反向补帧，**0–32 帧**，用于压开头伪影（处理后自动去掉）。

### 1.4 1080p 的实际上限与坑（B 级：官方仓库 issue/PR）

| 现象 | 数字 | 出处 |
|---|---|---|
| MPS 上单张 **1080×1440** 图，VAE decode 阶段 RAM 冲到 **52 GB**（debug 报的 4.03GB 是假的） | 52 GB / batch 1 | [issue #363](https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler/issues/363) |
| 「720 → 1080」直接把 Linux 进程打到申请 **178 GB RAM**（不是 VRAM），系统崩溃 | 178 GB | [issue #450](https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler/issues/450) |
| RTX 4070Ti 12GB，`resolution=1080` + `max_resolution=1920` + `batch_size=33`，480×854 → 跑 **2 小时**后画面闪烁/抖动 | 2 h，flicker/twitch | [issue #264](https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler/issues/264) |
| MPS 上 512×288 五帧 → **1920×1080**，VAE decode 内部张量是 **`(1,256,1,1088,1920)`**，父张量 `(1,256,5,1088,1920)` 超 INT_MAX 触发 MPS 报错 | 内部 **1088** 行 | [PR #629](https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler/pull/629) |

**最后一条尤其重要**：连 SeedVR2 在交付 1080 时，VAE 解码内部也是按 **1088** 行算的 —— 「1080 的像素网格上是 1088」不是我们这套 H3 管线的特例，而是 16× VAE 家族的共同事实。

### 1.5 对 1080p 的适用性结论

- **能做**：短边 1080 是官方默认值（numz）／模板里「×2 预缩放」也能到 1920 宽（ComfyUI 原生）。
- **代价是真金白银**：官方参考是 4×H100 才「further support 1080p and 2K」；社区 issue 里 1080 级别普遍撞 **RAM/VRAM 与时间**，而不是画质。
- **质量上有反向风险**：AIGC 轻退化输入容易过锐（官方 limitation 原文）。
- ⇒ 设计上应把 1080p 当**重活**：默认档给 720p 短边，1080p 需要显式选择 + 预估耗时/显存 + 失败可降级（先出 1088 短边结果、再视情况裁到 1080）。

---

## 2. Real-ESRGAN / 通用像素放大：倍率写死在权重里

### 2.1 权重清单：x2 / x4，另有两个「可用于 X1–X3」的小模型（A）

| 权重 | Scale | 备注 |
|---|---|---|
| `RealESRGAN_x4plus` | **X4** | 通用 |
| `RealESRGAN_x2plus` | **X2** | 通用 |
| `RealESRNet_x4plus` | X4 | MSE 损失，偏平滑 |
| `official ESRGAN_x4` | X4 | 原版 ESRGAN |
| `realesr-general-x4v3` | **X4（can also be used for X1, X2, X3）** | 小模型，省显存/时间，deblur 弱 |
| `realesr-animevideov3` | **X4**（注 1：can also be used for X1, X2, X3） | 动漫视频 |
| `RealESRGAN_x4plus_anime_6B` | X4 | 动漫图 |

来源：[docs/model_zoo.md](https://github.com/xinntao/Real-ESRGAN/blob/master/docs/model_zoo.md)（A）。
代码侧一致：`inference_realesrgan.py` 里每个模型都写死 `netscale`（`RRDBNet(..., scale=4)` / `scale=2`、`SRVGGNetCompact(..., upscale=4)`），**X1–X3 不是换了网络，而是 `outscale` 的重采样**。[inference_realesrgan.py](https://github.com/xinntao/Real-ESRGAN/blob/master/inference_realesrgan.py)（A）

### 2.2 `--outscale` 的真实语义：模型原生倍率 → Lanczos 重采样（A）

`realesrgan/utils.py` 的 `enhance()` 结尾：

```python
if outscale is not None and outscale != float(self.scale):
    output = cv2.resize(output, (int(w_input * outscale), int(h_input * outscale)),
                        interpolation=cv2.INTER_LANCZOS4)
```

[utils.py](https://github.com/xinntao/Real-ESRGAN/blob/master/realesrgan/utils.py)（A）
⇒ 官方 CLI 的 `--outscale`（help 文本 *"The final upsampling scale of the image"*，默认 4）**就是「先按网络倍率出图，再 Lanczos 缩到目标倍率」**。这正是我们 `sizing=factor` + `target_width` 收敛的语义祖先，也是「任意分辨率」在像素链路里的唯一实现方式（**只能是重采样，不产生新信息**）。
另外 `pre_process` 里 `scale==1 → mod_scale=4`、`scale==2 → mod_scale=2`，并对输入做 reflect pad 后再裁回 —— **像素放大链路自己的对齐约束是 2/4，不是 32**。

### 2.3 「先 ×N 再缩到目标」vs「先缩再 ×N」

- **官方立场（A）**：`--outscale` 只提供「先 ×N 再缩」，没有提供「先缩再 ×N」的入口；`tile`/`pre_pad` 的说明也只在讨论显存，不讨论预缩放。
- **可复现的机制性结论（依据上面的代码，属推论，非论文）**：
  - 「先 ×N 再缩」：网络在**源分辨率**上工作（信息最大化），代价是多花 N² 的算力；最后那次 Lanczos 会削掉合成出来的最高频。
  - 「先缩再 ×N」：源先被降采样，高频在进网络前就没了，之后再放大只是把残留细节放大 —— 对「源已高于目标」的场景（例如 4K 源要 1080p 交付）纯属浪费。
- **严格 A/B 文献：未查到，需实测**（见 §9）。仓库内已有一条量级证据：`docs/video-upscale.md` §4.2 记录「5376→4032 降采样后细节度量 2352→2268 px 下降」，说明**降采样确实会削高频**——那条是**内部实测（D 级，非外部证据）**，此处只作为需要外部复现的动机。

### 2.4 对 1080p 的含义（算术，源取我们实际尺寸）

- 源 1344×768 是 **1.75:1**（不是 16:9）。
- `x2`：1344×768 → **2688×1536**；要 1080 短边 → 1920×1097 → 32 对齐 **1920×1088**（0.71× 降采样）。
- `x4`：→ **5376×3072**；到 1920×1097 是 0.357× 降采样，算力 4× 于 x2，且高频大多被裁掉。
- ⇒ **1080p 交付用 `x2` + 目标收敛，比 `x4` + 目标收敛更合理**（x4 适合 4K 级交付）。这条与「倍率越高越好」的直觉相反，需要 A/B 证据。

---

## 3. RelayVSR：倍率来自 checkpoint，不接受任意尺寸

ComfyUI 官方文档原文（A）：

- **"The scale factor comes from the checkpoint rather than a widget: a 2x model only works with the 2x VAE, and mixing pairs fails."**
- 2× 对为 LightX2V 重训，**"a 768 x 1344 clip from MiniMax-H3 comes out at 1536 x 2688"**；4× 对为 RelayVSR 原倍率。
- 架构：one-step Wan2.2 5B，每 15 帧写参考 latent，Flash decoder 补帧；**帧率与音频直通**。
- **"If a pass runs out of memory, trim the clip and upscale it in several passes."** ⇒ 显存兜底是**外层切段**，不是目标尺寸参数。

来源：[comfy-org/docs relayvsr.mdx](https://github.com/comfy-org/docs/blob/main/tutorials/utility/relayvsr.mdx)（A）。
**对 1080p 的适用性**：只能给「源 × 2」= 1536×2688（源 768 竖版）或 2688×1536（横版），**要 1080 必须事后重采样**；它没有 short-side 入口，因此统一契约里它只能是 `factor` 形态（与仓库现有清单一致）。

---

## 4. 重生成类（扩散精修）：为什么目标分辨率必须是固定网格

### 4.1 上游把「分辨率」写成一张固定表（A）

```python
# output resolution -> (computed height, width, kept rows): 1080P and 4K are computed at 1088 / 2176 rows (whole latent
# patches) and the centre 1080 / 2160 rows are kept
RESOLUTIONS = {"768p": (768, 1344, 768), "1080p": (1088, 1920, 1080), "2k": (1440, 2560, 1440), "4k": (2176, 3840, 2160)}
```

[pipeline.py](https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/pipeline.py)（A）
⇒ **1080p 在这条路径上不是「1920×1080 的采样」，而是「1920×1088 的采样 + 裁掉中心外 8 行」**。`--resolution` 只有 `768p | 1080p | 2k | 4k` 四个枚举，没有自由宽高（[infer.py](https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/infer.py) 的 `choices=list(RESOLUTIONS)`，A）。

社区 ComfyUI 包把同一条事实写成了用户可见的两个节点（B）：
- `Latent Upscale (LBH 3D)`：**"1080P computes 1920×1088"**；
- `Finish Frames`：**"crops 1088 → 1080 and 2176 → 2160 rows"**。
[rdh9616/ComfyUI-Open-H3-Regenerate README](https://github.com/rdh9616/ComfyUI-Open-H3-Regenerate)（B）

### 4.2 「为什么必须固定网格」——三段可引用的理由

1. **训练分布 / 专用 refiner**：这条管线不是超分，而是「在目标网格上重新画一遍」，靠的是在固定目标尺寸上训练的 refiner LoRA（refiner + LightX2V Turbo + LMS Sharp 合并，312 个 linear）。[NVIDIA 参考 README](https://github.com/NVlabs/Sana/tree/sol-engine/models/Open-H3-Regenerate-2K)（A）
2. **latent 必须是整 patch**：`MiniMaxH3Geometry.validate()` 直接 `raise` 如果 latent 不能被 `patch_size` 整除 —— 不是警告，是硬约束。[geometry.py](https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/geometry.py)（A）
3. **上采样器一次只能到「它训练过的网格」**：>2K 时上游要**跑两次**放大器（先到 2K，再到目标），注释写明 *"so each pass stays within its trained range"*。[pipeline.py](https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/pipeline.py)（A）

### 4.3 32 / 16 / 8 对齐的普遍来源（在本例可完全推导，A）

- H3 **VAE 空间压缩 16×**：`NATIVE_SHAPES = {name: (24, 37, h // 16, w // 16) ...}`；1344×768 → latent 84×48；2560×1440 → 160×90。
- H3 **DiT patch = (1, 2, 2)**：`H3_PATCH_SIZE = (1, 2, 2)`。
- ⇒ 像素对齐 = 16 × 2 = **32**。1080/32 = 33.75（不在网格），**1088 = 34×32** ✓；2160/32 = 67.5（不在网格），**2176 = 68×32** ✓。
- 同一份代码里 1920/16 = 120 ✓、1088/16 = 68 ✓，两次整除都成立。
[geometry.py](https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/geometry.py)（A）
⇒ 一般规律：**对齐 = VAE 空间压缩 × DiT patch**，所以 8 / 16 / 32 都出现过；**具体数字必须由实现声明**，不能全局写死 32。

### 4.4 重生成还会改构图：草稿先 cover 裁到固定输入尺寸（A）

`encode_video()` 的 ffmpeg 命令行：

```
fps=24, scale={width}:{height}:force_original_aspect_ratio=increase:flags=bilinear,
crop={width}:{height}, tpad=stop_mode=clone:stop_duration=6
```

[pipeline.py](https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/pipeline.py)（A）
⇒ 输入 768p 网格是 1344×768（1.75:1），输出 2K/1080p 网格是 16:9 ⇒ **1.75:1 的草稿在进网络前就被上下裁到 16:9**。这就是「重生成会改构图」的机制来源，与超分（比例永远跟源片）**本质不同**。

### 4.5 结论

- 重生成路径**原生能给「精确 1920×1080」**（内部 1088 → 裁 8 行，一次裁切、无重采样）。
- 超分路径**原生只能给 1088**（要么重采样到 1080，要么裁到 1080）。
- 两条路在「1080p」上的差异**不是参数没调好，而是语义不同** —— 统一契约必须把 `exact` 与否作为**可声明、可校验**的东西，而不是假装一致。

---

## 5. 「1080p」的行业语义

### 5.1 横屏按高度、竖屏按宽度（算术，A/C）

- 9:16 竖屏：宽 1080 ⇒ 高 1920；宽 720 ⇒ 高 1280（高 = 宽 × 16 ÷ 9）。来源：第三方核对页给出的对照表 [scenemixer](https://scenemixer.cn/guides/best-resolution-for-youtube-shorts/)（C）
- 16:9 横屏：高 1080 ⇒ 宽 1920。
⇒ **「1080p」= 短边 1080**，在 16:9 下等价于长边 1920；在 1.75:1 下是 1920×1097；在 4:3 下是 1440×1080。**「1080p」本身不承诺 1920×1080**，1920×1080 只是 16:9 的特例 —— 这一点是它们能被分开讨论的根本原因。

### 5.2 平台到底管不管分辨率（抖音：只写了下限；YouTube：未取得）

- **抖音开放平台上传视频接口**：建议分辨率 **720p（1280×720）及以上**，支持常用格式，推荐 mp4/webm —— 转引自 [scenemixer 核对页](https://scenemixer.cn/guides/best-resolution-for-youtube-shorts/)（C），其标注的官方原页为 [抖音开放平台 · 上传视频](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/upload-video)（**本环境未能直接打开，需人工复核**）。
  同一页给出关键判断：**「网上常见的『抖音最佳尺寸 1080×1920』不是这些官方页面里写的规则，它是 9:16 的整数倍尺寸，当算术不当要求。」**（C，但与官方链接并列，可信度高于普通教程）
- **抖店商品主图视频**：分辨率**不低于 1080×1920**、9:16、MP4、建议 ≤15s —— 第三方汇总（C），[biaojixia 抖店规格页](https://www.biaojixia.com/specs/douyin)（其注明来源为第三方电商规范资料，**非官方直连**）。
  ⇒ 只有**电商类**场景出现过「1080×1920 是硬要求」的说法，**内容平台的竖屏短剧没有**。
- **YouTube 推荐上传编码设置**（1920×1080 等）：官方帮助页 `support.google.com/youtube/answer/1722171` 在**本环境 fetch 失败**（§9），**未取得原文 ⇒ 不作结论**。

### 5.3 源片不是 16:9 时的三种处理，以及各自的 ffmpeg 写法

以 1.75:1（1344×768）→ 1080p 为例：

| 策略 | ffmpeg 写法 | 结果 | 代价 |
|---|---|---|---|
| **保比例（短边 1080）** | `scale=-2:1080`（高定 1080，宽按比例并取偶数） | 1920×1097 → 偶数/对齐后 **1920×1088** | 不是「标准 1920×1080」，但**零裁切、零重采样** |
| **cover（填满 1920×1080）** | `scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080` | 恰好 1920×1080 | 上下各裁 ~8 行（≈0.8% 高度），构图微变 |
| **contain（留黑边）** | `scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2` | 1920×1080 带黑边 | 画面有效像素变少、平台二次转码风险 |

ffmpeg 官方 wiki 明确给出 `-1`（保比例）与 `-n`（保比例且为 n 的倍数）语义，并给出实例：`scale=320:-1 → 320x207`、**`scale=320:-2 → 320x206`**（证明 `-2` 会把结果往下取到偶数）。[FFmpeg Trac: Scaling](https://trac.ffmpeg.org/wiki/Scaling)（A）
同页还给了 `force_original_aspect_ratio=decrease` + `pad` 的完整写法（= contain），以及两个坑：`-lavfi/-filter_complex` 下默认算法会变（需显式 `flags=`）、YUV 下 `setsar` 写法易错（`setsar=1:1` 实际是 `r=1:max=1`，要 2:3 应写 `setsar=2/3`）。（A）

---

## 6. 同类工具怎么做「目标分辨率」抽象：**没有统一契约，业界是「语义分家」**

### 6.1 ComfyUI：五个独立节点，语义互不覆盖（A）

内置节点明确拆成（[Built-in Nodes 文档导航](https://docs.comfy.org/built-in-nodes/ImageScale)，A）：

| 节点 | 语义 |
|---|---|
| **Upscale Image** | 目标 `width × height`（+ 插值方法 + crop） |
| **Upscale Image By** | **倍率** |
| **Scale Image to Max Dimension** | 长边上限 |
| **Scale Image to Total Pixels** | 总像素预算（≈ 面积口径） |
| **Upscale Image (using Model)** | 模型自带倍率（不可指定目标） |

⇒ ComfyUI 的答案是**「把四种尺寸意图做成四个节点」**，而不是一个 `target` 参数。这与我们要做的「统一契约」表面相反，但真实启示是：**契约要能表达这四种意图，并让每个实现声明自己支持哪几种**。

### 6.2 ffmpeg：唯一用「一套表达式」覆盖 factor 与 target 的成熟语法（A）

`scale=` 的宽高是**表达式**：`iw*2`（倍率）、`-2:1080`（目标 + 保比例 + 偶数对齐）、`320:-1`（目标 + 保比例）都能写，还可用 `min(...)` 做到「不放大」。示例与坑见 [FFmpeg Trac: Scaling](https://trac.ffmpeg.org/wiki/Scaling)（A）。
⇒ **这是最接近「统一 target 语义」的先例**，但它成立的前提是：ffmpeg 只有**像素重采样**这一种能力，没有「模型在目标尺寸上工作 / 只能落在训练网格」的问题。**所以它的语法不能直接搬到模型侧**。

### 6.3 HandBrake：目标宽高 + modulus，且**明确反对放大**（A）

- 宽高必须能被 **Modulus** 整除，**"It's best left at 2, but if you have a problematic player, you can try setting it to 16."**
- **"The HandBrake GUI's do not allow upscaling. Most of the time this is a bad idea as it reduces (not increases) the quality… You don't gain anything by upscaling with HandBrake."** 需要时只能用 CLI `--width/--height`。
[HandBrake: Resizing Video](https://handbrake.fr/docs/en/1.11.0/advanced/resizing-video.html)（A，注意该页标注 *obsolete*、版本 1.2.0）
⇒ 业界成熟工具把「对齐（modulus）」做成**独立于目标尺寸**的一维，且把「放大」当成需要显式越权的事 —— 与我们要做的「1080p 是可选高档」同构。

### 6.4 模型侧两种主流写法（A）

| 写法 | 谁 | 语义 |
|---|---|---|
| `netscale`（权重固定）+ `outscale`（事后重采样） | Real-ESRGAN | 目标 = 重采样结果，模型只在源分辨率上工作 |
| `resolution`（目标短边）+ `max_resolution`（任一边上限） | SeedVR2(numz) | 目标 **真驱动**模型，超出上限自动压回 |
| `factor`（checkpoint 决定） | RelayVSR | 目标 = 源 × 倍率，无目标入口 |
| `--resolution {768p,1080p,2k,4k}`（固定表 + 裁行） | Open-H3-Regenerate | 目标 = 网格枚举，exact 通过裁切实现 |

⇒ **四种写法就是统一契约必须能表达的四种 sizing**（我们仓库现在叫 `factor` / `short-side` / grid，方向正确）。

### 6.5 Upscayl：**未查到** target 参数（A/B）

- 官方 README 只说明「用 AI 模型放大图像」「底层是 Real-ESRGAN + Vulkan」，FAQ 指向 CLI 是 `upscayl-ncnn`，**没有 `--target-height` 之类的目标尺寸参数**；模型来自 Real-ESRGAN/OpenModelDB 的 **4×** 权重。[upscayl README](https://github.com/upscayl/upscayl)（A）
- 尝试取 `upscayl-ncnn` README 返回 **404**（§9）⇒ **「upscayl 有 `--target-height`」这一说法未获证实，按「未查到」处理**。

### 6.6 §6 结论

**没有**把 `factor / short-side / fixed-grid / total-pixels` 统一成一个 `target` 字段的成熟先例。业界（ComfyUI、HandBrake、ffmpeg、四家模型封装）的共识是：
**① 把尺寸意图显式命名（mode）；② 尺寸与对齐分开声明（modulus/align）；③ 实现声明自己支持哪些 mode 与上限（max_resolution / netscale / grid 表）。**
我们的 `video.refine` 契约照这三点做即可，不必发明「万能 target」。

---

## 7. 要「精确 1920×1080」还是「1088 高」？

### 7.1 两条路各自的事实

| | 交付 1920×1088（保比例） | 交付 1920×1080（cover 裁切） |
|---|---|---|
| 怎么来 | 短边/高 1080 → 按比例 → 32 对齐 | 短边 1080 → 再裁掉中心外 8+8 行 |
| 像素/信息 | 多 0.74% 像素，**无二次重采样** | 丢 16 行（≈0.8% 高度），**无重采样**（纯裁） |
| 谁天生就能给 | SeedVR2（`resolution` 短边，交付再按 `align` 对齐）、Real-ESRGAN（`outscale` 收敛后对齐） | 重生成（内部 1088 → 裁 1080）、或任意实现 + 一次 crop |
| 平台风险 | 1920×1088 不是「标准 1080p」，但平台普遍接受非标分辨率（抖音只写下限 720p，C）；客户端会做一次缩放显示 | 完全标准，转码/预览链路最省心 |
| 构图风险 | 无 | 每镜独立裁 ⇒ 若逐镜裁会有取景偏移；应在**成片**上裁一次 |

### 7.2 社区的两类反馈（B/C，均非严格基准）

- **「1088 → 1080 的那次裁切是上游默认做法」**，不是 hack：Open-H3 两条独立实现都这么干（A/B，§4.1）。说明「差 8 行」在工业实现里被视为**正常收尾**。
- **「先渲染更大再降采样会削高频」** 在本仓库有量级证据（内部，D 级）；外部对应现象是 Real-ESRGAN 官方把「模型原生倍率后 Lanczos 重采样」作为**唯一**收敛手段（A，§2.2）——即**重采样是被接受的**，只是要在信息量最大的阶段之后做。
- **社区没有「必须精确 1920×1080」的证据**：抖音官方只给下限（C）；只有电商主图视频出现「不低于 1080×1920」的第三方说法（C）。

### 7.3 建议（供设计文档采纳）

1. **默认 `1080p` = 短边 1080 + 比例跟随 + 实现声明对齐**（横 1.75:1 → 1920×1088；竖 0.571 → 1088×1904）。理由：零重采样、零裁切、与上游 SeedVR2 的 `resolution` 语义一一对应、且 1088 在 16× VAE 网格上（§4.3）。
2. **把「精确」做成显式第二档**（如 `1080p-exact` 或 `fit=cover`）：仅当交付链明确要求 1920×1080 / 1080×1920 时启用；**在成片阶段（concat 之后）裁一次**，避免逐镜取景漂移；`warnings` 里如实报「裁掉 N 行/N 列」。
3. **不要用「重采样到 1080」当作默认收尾**：它有百害（削高频）而无一利（平台不查）。
4. **不要提供 `contain` 作为 1080p 的默认**：留黑边会让有效像素变少且更易被平台二次转码（§5.3）；可作为显式选项。
5. **对齐值必须由实现声明**（32 / 16 / 8 / 2 都真实存在，§4.3、§2.2），工具只做「按声明的值 snap + 把 snap 掉的差如实写进 warnings」。

---

## 8. 对本仓库现状的直接含义（少量仓库内比对）

| 事实 | 数字 | 含义 |
|---|---|---|
| H3 交付原生尺寸 1344×768 | **1.75:1**（1344/768 = 1.75） | 不是 16:9 ⇒ 「短边 1080」= 1920×1097，32 对齐 **1920×1088**；精确 1920×1080 要裁 ≈16 行（0.8%） |
| 竖版 768×1344 | **0.571:1** | 短边 1080 = 1080×1890 → 对齐 1088×1904；精确 1080×1920 要**横向补/裁 ≈1.5%**（比例 0.5625 vs 0.571） |
| 重生成网格 | 1080p = 计算 1920×1088 → 裁 1080；2k = 2560×1440 | 与上游 `RESOLUTIONS` 完全一致（§4.1）；`docs/video-regenerate.md` 已记「1080 不是 32 的倍数」 |
| 超分 `align` | 32 | 与 H3 的 16×VAE × patch2 一致（§4.3）；SeedVR2 官方只承诺「2 的倍数」（§1.3）⇒ 我们的 32 比模型要求**更严**，属安全侧 |
| 124 帧交付 | `124 = 4×31`，**不是 4n+1** | SeedVR2 `batch_size` 必须 4n+1（§1.3）⇒ 124 帧在 SeedVR2 上需要 `uniform_batch_size` 或 batch=33 分 4 批（**推论，需实测**）。注意 H3 的 121 帧恰好 = 4×30+1 |

> 仓库内既有结论（**内部证据，非外部**）：`docs/video-upscale.md` §2.1/§4.2 已记录「降采样会削掉合成出来的高频（5376→4032：2352→2268 px）」，以及 `sizing='short-side'` 用 `target_width` **反解短边回注实现**而不做事后降采样的设计理由。这两条与 §2.2/§6.4 的外部证据方向一致。

---

## 9. 未取得 / 需实测（诚实清单）

**A. 本环境 fetch 失败、无法核实原文的页面**（链接本身存在，需人工打开核对）：

- `https://support.google.com/youtube/answer/1722171`（YouTube 推荐上传编码设置）— `fetch failed`。
- `https://support.tiktok.com/...`（TikTok 官方视频规格）— `fetch failed`；`https://www.kapwing.com/...` 同样失败。
- `https://en.wikipedia.org/wiki/1080p` — `fetch failed`（重试仍失败）。
- `https://huggingface.co/ByteDance-Seed/SeedVR2-3B`、`https://huggingface.co/Efficient-Large-Model/Open-H3-Regenerate-2K` — `fetch failed`。
- `https://nvlabs.github.io/Sana/Open-H3-Regenerate-2K/`（项目页）— `fetch failed`；其**公式化描述**由参考代码 README 与 `pipeline.py` 覆盖，故本文不转引项目页的营销句。
- `https://github.com/upscayl/upscayl-ncnn` README — **404**。
- `https://developer.open-douyin.com/...`（抖音开放平台上传接口）— **未直接打开**，其「720p 下限」为第三方转引。

**B. 明确「未查到，需实测」的结论**：

1. **SeedVR2 在 124 帧、batch 4n+1 约束下的实际行为**（是否必须 `uniform_batch_size`、尾批伪影量级）——需本机实测。
2. **「先 ×4 再降到 1080」vs「先 ×2 再降到 1080」的画质差**——未查到严格 A/B 文献；建议进 A/B 计划（本机可做）。
3. **SeedVR2 对 768p AIGC 源的过锐程度**（官方只给「可能存在」，无数值）——需眼判 + 与 x2 对照。
4. **upscayl 是否存在 `--target-height`**——未证实（README 无此参数）；不要在设计文档里引用。
5. **YouTube / TikTok 对非标准分辨率（如 1920×1088）是否二次转码、以及转码策略**——官方页不可达，未取得。
6. **`1080p` 在 Vimeo / 视频号等其他平台的规格口径**——本轮未查（超出任务范围）。

---

## 10. 来源清单

### A 级：官方文档 / 官方代码（可复现）

1. ByteDance-Seed/SeedVR 官方仓库（SeedVR2，ICLR 2026）— <https://github.com/ByteDance-Seed/SeedVR> ；原文 README 直链 <https://github.com/ByteDance-Seed/SeedVR/blob/main/readme.md>
2. numz/ComfyUI-SeedVR2_VideoUpscaler 官方 ComfyUI 实现 — <https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler>
3. ComfyUI 官方文档 · SeedVR2 教程 — <https://docs.comfy.org/tutorials/utility/seedvr2>
4. ComfyUI 官方模板 · SeedVR2 3B Int8 视频放大（含 `scale_multiplier` / `resize_type.multiplier` / `SeedVR2TemporalChunk`）— <https://github.com/Comfy-Org/workflow_templates/blob/main/templates/utility_seedvr2_3b_int8_upscale_video.json>
5. ComfyUI 原生 SeedVR2 支持 PR #14424 — <https://github.com/Comfy-Org/ComfyUI/pull/14424>
6. xinntao/Real-ESRGAN · Model Zoo（倍率与权重清单）— <https://github.com/xinntao/Real-ESRGAN/blob/master/docs/model_zoo.md>
7. xinntao/Real-ESRGAN · `inference_realesrgan.py`（`netscale` 与 `--outscale`）— <https://github.com/xinntao/Real-ESRGAN/blob/master/inference_realesrgan.py>
8. xinntao/Real-ESRGAN · `realesrgan/utils.py`（`enhance()` 的 Lanczos 重采样与 `mod_scale`）— <https://github.com/xinntao/Real-ESRGAN/blob/master/realesrgan/utils.py>
9. ComfyUI 官方文档 · RelayVSR（倍率来自 checkpoint、2× VAE 配对、768×1344→1536×2688）— <https://github.com/comfy-org/docs/blob/main/tutorials/utility/relayvsr.mdx>
10. NVIDIA 参考代码 · Open-H3-Regenerate-2K — <https://github.com/NVlabs/Sana/tree/sol-engine/models/Open-H3-Regenerate-2K> ；`pipeline.py`（`RESOLUTIONS` 表）<https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/pipeline.py> ；`geometry.py`（`H3_PATCH_SIZE=(1,2,2)`、`h//16`）<https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/geometry.py> ；`infer.py`（`--resolution` 枚举）<https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/infer.py>
11. FFmpeg Trac Wiki · Scaling（`-1` / `-n` 语义、`force_original_aspect_ratio`、`pad`、lavfi 默认算法与 setsar 坑）— <https://trac.ffmpeg.org/wiki/Scaling>
12. FFmpeg Filters 文档 · `scale` — <https://ffmpeg.org/ffmpeg-filters.html#scale>
13. HandBrake 文档 · Resizing Video（Modulus 2/16、GUI 不允许放大、CLI `--width/--height`）— <https://handbrake.fr/docs/en/1.11.0/advanced/resizing-video.html>
14. ComfyUI 内置节点文档 · Upscale Image — <https://docs.comfy.org/built-in-nodes/ImageScale> ；Upscale Image By — <https://docs.comfy.org/built-in-nodes/ImageScaleBy> ；Upscale Image (using Model) — <https://docs.comfy.org/built-in-nodes/ImageUpscaleWithModel>
15. upscayl/upscayl 官方仓库（Real-ESRGAN + Vulkan、CLI 指向 upscayl-ncnn、无明显 target 参数）— <https://github.com/upscayl/upscayl>

### B 级：上游仓库 issue / PR / 社区包（一手但非规范）

16. SeedVR2 issue #363 · `Absurd MPS (v)RAM usage on VAE decoding`（1080×1440 单图 decode 52 GB）— <https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler/issues/363>
17. SeedVR2 issue #450 · `ram killing process (linux)`（720→1080 申请 178 GB）— <https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler/issues/450>
18. SeedVR2 issue #264 · `Twitching and flickering`（resolution 1080 + max 1920 + batch 33，12GB 卡 2 小时）— <https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler/issues/264>
19. SeedVR2 PR #629 · MPS 大张量护栏（内部 VAE 张量为 `1088×1920`）— <https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler/pull/629>
20. rdh9616/ComfyUI-Open-H3-Regenerate · README（`1080P computes 1920×1088`、`Finish Frames` 裁 1088→1080）— <https://github.com/rdh9616/ComfyUI-Open-H3-Regenerate>

### C 级：第三方汇总（交叉参考，不作判据）

21. SceneMixer · 抖音竖屏视频分辨率核对页（转引抖音开放平台「720p 下限」、指出「1080×1920 是算术不是官方要求」）— <https://scenemixer.cn/guides/best-resolution-for-youtube-shorts/>
22. 标记侠 · 抖店主图与图片规范（主图视频「不低于 1080×1920」，注明为第三方电商规范资料）— <https://www.biaojixia.com/specs/douyin>
23. hubStudio · 抖音视频规格与安全区 — <https://www.hubstudio.ai/zh/resources/insights/douyin-video-specs-safe-zones>

---

### 附：本文与设计文档的对接点

- 「1080p 要不要精确 1920×1080」→ §7.3 的建议（默认短边 1080 + 比例跟随；exact 作为显式 fit=cover，成片阶段一次裁）。
- 「统一契约怎么表达三种 sizing」→ §6.6 的三条（显式 mode / 尺寸与对齐分开 / 实现自报能力与上限）。
- 「对齐值写死 32 吗」→ §4.3 与 §8：32 在本仓库成立（16×VAE × patch2），但必须由实现声明，SeedVR2 官方只承诺 2 的倍数。
- 「重生成 vs 超分为什么对不上」→ §4.5：一个原生 exact（裁）一个原生 1088（对齐），语义不同，不能靠调参统一。
