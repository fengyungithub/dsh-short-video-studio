# 视频重生成（video.regenerate）：把 768p 片段在目标分辨率上重画

> **⚠ 契约已升级（v1.1，2026-11）**：本能力已并入统一契约 **`video.refine`**（工具 `video_refine`）——`video.regenerate` 作为**旧能力**保留一个 minor 版本（旧工具照常可用、输出形状不变），新代码请用 `video.refine`（`strategy="regenerate"`）。统一的目标语义（720p/1080p/1440p/2k/4k、keep/cover、exact 判定）与迁移口径见 [`docs/unified-refine-contract.md`](unified-refine-contract.md)。**本文保留作测量数据与语义底稿**，其中工具名/能力名按历史口径书写。

> 状态：**已实现 · 首版**（2026-11-07）· balanced 渲染自动存 draft latent，`handoff='auto'` 已接线（§9.5）
> 能力 `video.regenerate` · 工具 `video_regenerate(video_node, prompt?, target?, start_sigma?, steps?, tier?, seed?)`
> 清单 `open-h3-regenerate-2k`（`priority: -30`，不做隐式默认）
> 相关：[`research/open-h3-regenerate-2k.md`](research/open-h3-regenerate-2k.md)（选型调研）·
> [`video-upscale.md`](video-upscale.md)（**保内容**的放大，不是一回事）·
> [`learned-latent-upscale-2k.md`](learned-latent-upscale-2k.md)（生成内两遍放大）·
> [`research/sol-h3-vae-ab.md`](research/sol-h3-vae-ab.md)（快解码器）

## 0. 它是什么 / 不是什么

| | 说明 |
|---|---|
| 能力 | `video.regenerate`（与 generation / upscale / interpolate 并列） |
| 工具 | `video_regenerate(video_node, prompt?, target?, start_sigma?, steps?, tier?, seed?)` |
| 输入 | 画布上**已存在**的视频节点（通常是本插件渲出的 768p 片段）+ 提示词 |
| 输出 | **同帧数**、源音轨原样接回的 mp4；画面在**目标网格**上**重新生成** |
| **不是超分** | 超分（`video.upscale`）承诺「同帧数 / 同 fps / 同音轨、内容不变、尺寸由源片推导」；重生成会**改内容**（身份/口型可能漂）、尺寸由**清单声明**、要提示词 |
| **不是生成** | 不生成新镜头（没有镜头号、不进镜头表一致性门）；它是**后处理**，输入是已有片段 |
| 实现 | Open-H3-Regenerate-2K（NVIDIA）：latent 3D 放大 → 音频 mask → **3 步 Euler（σ0.909 起）** → 快解码 |
| 模型 | base **FL2VA**（精修段必须是 fl2va，不能用 Ref2VA）+ 合并 LoRA（refiner + LightX2V FL2VA Turbo + LMS Sharp）+ 50 条 Sharp 曲线分支 |

**为什么单开一个能力而不是塞进 `video.upscale`**：两份契约的承诺直接冲突（提示词 / 尺寸来源 / 内容不变性 /
fps 与帧数不变量 / 门禁待遇）。逐条对比见 [`research/open-h3-regenerate-2k.md`](research/open-h3-regenerate-2k.md) §6.5。

## 1. 契约（清单字段）

```jsonc
"regenerate": {
  "targets": {
    "1080p": { "graph": [1920, 1088], "delivery": [1920, 1080] },
    "2k":    { "graph": [2560, 1440], "delivery": [2560, 1440] }
  },
  "default": "2k",
  "inputFps": 24, "fpsTolerance": 0.02,
  "minFrames": 121, "maxFrames": 362,
  "requiresPrompt": true
}
```

* **`graph` / `delivery` 分开**：`graph` 是图内真正渲染的网格，必须 **32 对齐**；`delivery` 是裁切后的交付尺寸。
  1080p 必须渲染 1088 行再裁掉 8 行——1080 不是 32 的倍数（4K 的 2160 同理，需要 2176）。
* **竖屏自动翻转**：源片 `h > w` 时 runner 把 `graph`/`delivery` 的宽高对调（2K 竖屏 = 1440×2560）。
* **尺寸不来自源片**：源片比例只决定方向，不决定像素量。这是与 `upscale.sizing` 的根本差异。
* **护栏是声明的**：`inputFps` / `minFrames` / `maxFrames` / `requiresPrompt` 由清单给，runner 只执行、不认模型名。
* 校验器（`lib/manifest.js`）fail-closed：缺 `regenerate` 块、`graph` 不对齐 32、`delivery > graph`、
  `default` 不在 `targets` 里、缺 `params.{source_video,prompt,width,height}`、误声明 `upscale`/`resolutionLock` 都拒绝加载。

工具注入点（清单 `params`）：`source_video`（video → `LoadVideo.file`）、`prompt`（→ `CLIPTextEncode.text`）、
`width`/`height`（→ 放大器目标网格）、`seed`、`audio_mode`、`steps`、`start_sigma`、`prefix`。

## 2. 图（23 节点，清单 `open-h3-regenerate-2k`）

```
1 LoadVideo(源片) → 2 GetVideoComponents
   ├─ 3 OpenH3RegenPrepareDraft(768p)     ← 覆盖缩放/居中裁到 768p，帧数补齐到 17k+5
   │    → 4 VAEEncode($vae)               ← 编码草稿（fp16 视频 VAE）
   │    → 5 LatentUpscaleModelLoader($latent_upscaler)
   │    → 6 MiniMaxH3LatentUpscaleWithModel(width=$width, height=$height)   ← 图内网格
   │    → 7 OpenH3RegenRefineLatent(audio_mode=$audio_mode, audio_vae, audio=源音轨)
   │         ↑ 音频 mask=0（σ=0 不参与重采样），视频部分由采样器重新加噪
   ├─ 8 UNETLoader($unet=fl2va) → 9 OpenH3RegenLora($regenerate_lora + $sharp_curves + $curve_table)
   ├─ 10 CLIPLoader(minimax) → 11 CLIPTextEncode($prompt)     ← 精修是**纯文本**条件
   └─ 12 OpenH3RegenSigmas(steps, start_sigma) 13 RandomNoise 14 euler 15 BasicGuider
        → 16 SamplerCustomAdvanced(latent=7)
        → 18 VAEDecode(vae=17 VAELoader($vae_decode=sol_h3_vae))
        → 24 ImageCrop($crop_x,$crop_y,$crop_w,$crop_h)   ← 横版 1080p 裁 8 行（y=4）；竖版 1080p 裁 8 列（x=4）
        → 19 OpenH3RegenFinish(frame_count=3.frame_count, crop=none, audio=源音轨)  ← 只裁补齐帧、接回源音轨
        → 20 CreateVideo(audio=19.audio) → 21 SaveVideo
```

要点：

* **音频从不经过采样器**：`RefineLatent` 把音频 mask 在 σ=0；出片用 `Finish` 裁到保留帧数后接回源音轨。
  ⇒ 音轨是**源片那一份**（重采样到 32 kHz 再编码），不是模型重新生成的。
* **精修条件只有文本**：不传角色卡/场景卡（身份由草稿承载）；源节点 `params.prompt` 就是默认提示词。
* **快解码器走独立 `VAELoader`**：与编码 VAE 分开（Sol-H3-VAE 是 decoder-only，直接替换编码 VAE 会报
  `'MiniMaxH3VideoVAE' object has no attribute 'quant_conv'`）。
* **竖屏（9:16）路径**：`PrepareDraft` 按草稿方向把 768p 预设转成 **768×1344**；runner 把目标网格宽高对调
  （2K → 1440×2560；1080p → 图内 1088×1920、交付 1080×1920）；1080p 的 8px 裁切落在**宽度**上
  （`ImageCrop` 注入 `x=4, w=1080, h=1920`），不是横屏那套裁行。实测见 §5。
* **帧数不变**：`PrepareDraft` 补齐到 17k+5 网格、`Finish` 按源帧数裁回 ⇒ 交付帧数 = 源帧数。

## 3. 源片护栏（跑在分布外宁可报错）

| 护栏 | 规则 | 报错/告警 |
|---|---|---|
| 帧率 | 必须 ≈ `inputFps`（默认 24，容差 0.02） | 报错并指路：`video_interpolate` / 转码到 24fps |
| 帧数 | `minFrames ≤ n ≤ maxFrames`（121–362，即 5–15s） | 短了指路 `video_upscale`；长了要求按分镜拆开 |
| 提示词 | 源节点没有 `params.prompt` 时必须显式传 | 报错（精修是条件生成，空条件等于自由发挥） |
| 帧率读不出 | 允许，但记一条告警（按 24fps 处理） | 告警 |
| 源片 >768p | 允许，但会先降到 768p 再重画 | 告警「细节是重画的，不是保留的」 |
| 源片 <720p | 允许，但草稿信息少 | 告警「会补出模型认为该有的细节」 |

## 4. 与另外两条「提清晰度」路线的取舍

| | **video.upscale**（U3/SeedVR2） | **2K 清单**（`…-2k`，生成内两遍） | **video.regenerate**（本条） |
|---|---|---|---|
| 输入 | 任意已有视频 | 提示词 + 参考图（重渲一遍） | 已有片段 + 提示词 |
| 尺寸来源 | 源片 × 倍率 / 短边 | 首遍 ×2（`resolutionLock`） | **清单声明的目标网格** |
| 内容 | 不变 | 低噪声补细节（denoise 0.3） | **重画**（σ0.909 起 3 步） |
| 音轨 | 原样 | 锁在 σ=0 | 锁在 σ=0，源音轨接回 |
| 代价（本机） | 69 s（×2，124 帧） | 2120.9 s（quality）/ 1277.8 s（PDD2） | **557.3 s（2K，124 帧，实测）** |
| 适用 | 交付前统一提分辨率；保身份 | 生成时直接出 2K | **已经渲好的片子想更清晰/更真实，且愿意接受重画** |

**顺序建议**：新片优先走 2K 清单（提示词与自检都在同一镜头里）；只有「片段已经存在、不想重渲」时才用
`video_regenerate`（例如历史素材、外部草稿、临时加急）。要保内容的放大永远用 `video_upscale`。

## 5. 实测（本机单卡 · ComfyUI 0.44.1）

| 用例 | 图内网格 | 帧数 | 墙钟 | 备注 |
|---|---|---:|---:|---|
| 接线冒烟 | 2560×1440 | 5 | **32.8 s** | 冷启：含加载合并 LoRA（12.45 GB）+ 曲线分支；产物 2560×1440 / 24fps / 带音轨 |
| **全量（生产口径）** | 2560×1440 | **124** | **557.3 s**（≈9.3 min） | 暖机、dense（无 Sol-Attn/MXFP8）、int8 FL2VA、源音轨接回；**显存峰值 ≈57 GiB**；产物 31.7 MB |
| **竖屏 2K**（9:16） | 1440×2560 | 121 | **644.8 s** | A800 80GB · U06 裁 9:16 草稿 · 源音轨接回；产物 1440×2560 / 121 帧 / 24fps / 带音轨（竖屏自动翻转生效） |
| **竖屏 1080p**（9:16） | 1088×1920 → 裁 **1080×1920** | 121 | **300.1 s** | 同一草稿；8px 裁切落在**宽度**（`ImageCrop` x=4），验证竖屏裁切轴正确；产物 1080×1920 / 121 帧 |

竖屏口径：目标网格由 runner 按源片方向翻转（2K → 1440×2560；1080p → 图内 1088×1920、交付 1080×1920），
草稿由 `PrepareDraft` 按方向取 **768×1344**；**输出比例固定为网格比例（9:16），源片是 4:5 / 3:4 也会被 cover 裁成 9:16**。

对照（同卡、124 帧）：`-ctx-quality-2k` **2120.9 s**、`-ctx-quality-pdd2-2k` **1277.8 s**
⇒ 本实现 **3.8× / 2.3×** 更快。`estSeconds` 按 557 s 填（暖机含解码；换卡或换帧数要重测）。
同卡另一组参考：U3 像素超分 ×2 只要 69 s——**它便宜 8×**，但保内容、不重画细节。

## 6. 已知边界

* **会改内容**：σ₀0.909 的 3 步重画幅度大（社区实测「小狐狸的脸漂向狼」）。`start_sigma` 0.8 更贴草稿；
  无论哪种，**产物必须抽帧核对身份/口型**（`extract_frame` + `canvas_record_check`）。
* **口型**：音轨是源片那一份、画面是重画的，可能出现「嘴型对不上」。逐镜听核；必要时降 `start_sigma`。
* **比例会轻微变化**：H3 草稿 1344×768 = 1.75，2K 网格 2560×1440 ≈ 1.778（官方映射本来就不是等比）。
  9:16 用 1440×2560。
* **4K 未提供**：4K 需要两次放大（经 2K），不是一份图能表达的；要做另加清单。
* **能力门禁**：不进镜头表一致性门 / 制片门 / 逐镜自检门（它是后处理，不产生新镜头）。
  但**产物仍需人工看片**——工具结果里每次都会带一条「会重画内容」的告警。
* **依赖第三方节点包**：`rdh9616/ComfyUI-Open-H3-Regenerate`（Apache-2.0），`requiresNodes` 会显式缺节点置灰。
  其中存 latent 的节点是**可选依赖**（没装也不影响 balanced 出片，只是不存 latent）。
* **`handoff='auto'` 能不能走 latent，取决于该镜怎么渲的**：只有 **balanced** 清单会顺手存 latent；
  fast / quality / 外部导入 / 拼接片段没有 ⇒ auto 退回视频入口（返回 `handoff=video` + 原因）。
* **许可**：模型权重是 MiniMax H3 Community License，不随插件分发，由用户自备。

## 7. 怎么用

```js
// 1) 最常用：把一个已经渲好的 768p 镜头重生成到 2K（提示词沿用该镜头记录的 prompt）
video_regenerate({ video_node: '<S03 片段>' })

// 2) 想更贴草稿（少重画）：降起始噪声
video_regenerate({ video_node: '<S03 片段>', start_sigma: 0.8 })

// 3) 外部/拼接片段没有 prompt：必须显式给
video_regenerate({ video_node: '<外部片段>', prompt: '...' })

// 4) 1080p（少一半像素，快很多）
video_regenerate({ video_node: '<S03 片段>', target: '1080p' })

// 5) 交接方式（缺省 auto）：balanced 渲染过的镜头会自动带 draft latent，auto 直接用；
//    显式强制 / 禁止 latent 也可（latent 不可用时会直接报错，不会静默退）
video_regenerate({ video_node: '<S03 片段>', handoff: 'latent' })
video_regenerate({ video_node: '<S03 片段>', handoff: 'video' })
```

验收：

```bash
node scripts/smoke-regenerate.mjs   # 100 断言：目标解析 / 护栏 / 图编译 / 校验器 / 工具注册
```

## 8. 安装（本机已就绪，换机器时照这个来）

宿主机（`server@211.68.76.4`）上 ComfyUI 跑在 docker 容器 `comfyui` 里，挂载关系：

| 宿主机 | 容器内 | 用途 |
|---|---|---|
| `/data/comfyui/storage/ComfyUI` | `/root/ComfyUI` | 代码与 `custom_nodes/` |
| `/data/comfyui/storage-models/models` | `/root/ComfyUI/models` | 权重 |

```bash
# 1) 节点包（Apache-2.0）
git clone --depth 1 https://github.com/rdh9616/ComfyUI-Open-H3-Regenerate \
  /data/comfyui/storage/ComfyUI/custom_nodes/ComfyUI-Open-H3-Regenerate

# 2) 权重（13.7 GB；下载后校验 sha256）
cd /data/comfyui/storage-models/models/loras
wget -c https://hf-mirror.com/Efficient-Large-Model/Open-H3-Regenerate-2K/resolve/main/lora/open_h3_regenerate_2k_lora.safetensors
wget -c https://hf-mirror.com/Efficient-Large-Model/Open-H3-Regenerate-2K/resolve/main/lora/sharp_curve_branches.safetensors
sha256sum open_h3_regenerate_2k_lora.safetensors sharp_curve_branches.safetensors
#   open_h3_regenerate_2k_lora  8e36a0912ab72f7f3b00f41e3c7c97c7dfdec21e66c88ab22f08b9b0c681bb04
#   sharp_curve_branches        26ff1c4ea50fc5b0cea252912b67ec308a65d534cef026ef56f415ae92102e4e

# 3) 重启容器（必须：新节点只在启动时加载）
sudo docker restart comfyui     # 若报 "did not receive an exit event"，用 sudo docker start comfyui

# 4) 验收：节点与权重可见
curl -s localhost:8188/object_info | python3 -c "import sys,json;d=json.load(sys.stdin);print([k for k in d if k.startswith('OpenH3Regen')])"
```

**不需要**再下的两件（本机已有、与上游同文件，sha256 已核对）：

| 资产 | 本机文件 | 与上游关系 |
|---|---|---|
| 快解码器 | `models/vae/sol_h3_vae.safetensors`（6.47 GB） | sha256 `8658f1e8…` = 上游 `vae_fast/fast_h3_vae_noncausal_24l.safetensors` |
| 学习式放大器 | `models/latent_upscale_models/minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors` | sha256 `4f57821f…` = 上游 `latent_upsampler/` 同名文件 |

资产槽可用 env 覆盖：`DSH_SVS_OPEN_H3_LORA` / `DSH_SVS_OPEN_H3_CURVES`（`DSH_SVS_H3_SOL_VAE` /
`DSH_SVS_H3_LATENT_UPSCALER` 沿用已有）。曲线表 `curve_table` 默认读
`minimax_h3_ref2va_pruned_int8_convrot.safetensors` 里的 `adaln_t_table`（只读 32KB）。

## 9. B 方案实验：latent 交接（A/B 实测，2026-11-07）

> 目的：验证「两段作业 + latent 交接」是否值得从实验变成产品路径。**结论：B 略快、交接更干净，但这一镜上眼判差异很小；暂留实验清单（`internal`），不替换 C。**

### 9.1 实验清单（都是内置、`internal: true`，不进档位矩阵）

| 清单 | 角色 |
|---|---|
| `minimax-h3-ref2v-ctx-balanced-pika-solattn-solvae`（balanced 清单本身） | **草稿段**：**§9.5 已产品化**——`OpenH3SaveRefinedLatent`（存采样输出 latent + 帧数 + 音轨）进**全部 balanced 清单**，不再单开 `-latent` 克隆（实验期的克隆已退役） |
| `open-h3-regenerate-2k-latent` | **质量档精修段**：`OpenH3LoadRefinedLatent → 3D 放大 → σ0.909/3 步 → 快解码`，**没有 mp4 解码与 VAE 重编码** |
| `open-h3-regenerate-2k` | 对照（C）：入口是视频（`LoadVideo → PrepareDraft → VAEEncode`） |

> 草稿段的两个注入点：`latent_prefix`（文件名前缀）与 `latent_frame_count`（**交付**帧数——链式续接镜要填
> `deliveredLength`，不是多采了 22 帧的采样长度；第二段会按它裁帧/裁音轨）。**§9.5 已接到 `runRender` 的账本**，
> `scripts/e2e-b-handoff.mjs` 仍可单独复现 B 臂。

### 9.2 设计

同一份草稿（pika ctx + solattn + solvae，6 步，124 帧，1344×768，含音轨）、同一 prompt、同一 refine seed（42）、
同一目标网格（2K）。**只换交接物**：B 吃草稿的 latent，C 吃草稿的 mp4。

### 9.3 结果（本机单卡，2K，124 帧，同进程连跑）

| | 草稿段 | 精修段（B，latent） | 精修段（C，视频） |
|---|---:|---:|---:|
| 墙钟 | **116.5 s** | **540.3 s** | **557.2 s** |
| 产物 | 4.6 MB mp4 + 15 MB latent | 32.4 MB（2560×1440） | 29.1 MB（2560×1440） |
| 交接开销 | — | 0（latent 直通） | +8.7 s 上传 + 解码 + VAE 重编码 |

* **B 比 C 快 16.9 s（3.0%）**；把它省掉的上传（8.7 s）也算进去 ⇒ 端到端约 **4.5%**。
* **交接噪声（精修前）**：两臂「放大到 2K 的 latent」相对 L2 **0.182**、相关系数 0.9836、MAE 0.131 ——
  h264 往返 + VAE 重编码确实改了 18% 的 latent（不是舍入级）。
* **产物差异**：B vs C 输出 PSNR Y **28.81 dB**（avg 30.5）、SSIM Y **0.898**（All 0.926）——
  3 步模型在 σ0.909 上对初始状态很敏感，18% 的输入差被放大成两张"同场景不同细节"的图。
* **细节量**：同一帧的 Laplacian 方差 B **701.5** vs C **596.9**（+17.5%）；1:1 裁切眼判两者几乎不可分，
  B 的石桥/树冠边缘略干净（但这一项不足以单独作为决策依据）。
* **与草稿的距离**：两臂缩回 768p 与草稿比，PSNR ≈18.1 dB、SSIM ≈0.43 —— 重画幅度本来就大，这个指标只作口径参考。

图：`e2e-out/b-handoff/`（两臂 mp4、同帧 1:1 裁切、`result.json`）。复现：

```bash
node scripts/e2e-b-handoff.mjs                 # 默认宝钗镜；约 20 分钟
node scripts/e2e-b-handoff.mjs --target 1080p  # 换目标网格
```

### 9.4 观察与结论

* **B 的价值是"确定性的干净交接 + 3–5% 时间"**，不是画质跃升；C 已经能交付。
* **显存**：两段作业在同一 ComfyUI 进程里连跑时，ref2va（草稿）与 fl2va（精修）两个 base 会同时被缓存，
  实测峰值 **≈80.8 GiB / 82 GiB**（另一轮单段、草稿来自旧文件时是 ≈57 GiB）⇒ 同机连跑要按这个规划；
  跨机/换进程则天然只有一个 base。
* **升级为产品路径的条件**（满足任意一条再动）：
  1) 2K 变成默认交付（每镜都走重生成，3–5% 会累积）；
  2) 实拍/皮肤/布料/小字素材上出现「h264 伪影被画实」的证据（B 从源头避免）；
  3) 需要直接消费外部 H3 latent（别的工具只给 latent）。
* 否则维持现状：C 是产品能力，B 是实验清单 + 一个可复现脚本。

### 9.5 已接线：balanced 自动存 latent + `handoff='auto'`（2026-11-07）

A/B 之后我们把交接链路做成了产品可用的形态（B 的清单仍是 `internal` 实验件）：

1. **29 份 balanced 视频清单**都加了 `OpenH3SaveRefinedLatent`（旁路存采样输出 latent + 帧数 + 音轨），
   由 `scripts/add-latent-save.mjs` 幂等维护（生成器重跑后需再执行一次）。
   - `samples` 接**采样器输出**、`audio` 接**同一遍的音频解码**；2K 清单接的是**第一遍 768p 采样**，
     存下来的正是能当 draft 用的 latent（放大在它之后）。
2. **runner 注入与回抓**：`runRender` 给每次渲染注入 `latent_prefix = <canvas>/<sid>/<nodeId>_latent` 与
   `latent_frame_count = deliveredLength`（链式续接镜是**交付帧数**，不是多采 22 帧后的采样长度），
   并从 history 的 ui.text 里抓回文件名，写进节点 `params.latentFile / latentFrames / latentWidth / latentHeight`。
3. **可选依赖**：`OpenH3SaveRefinedLatent` **不写进 `requiresNodes`**；节点包没装时 runner 会把这个旁路节点从图里
   摘掉并告警，**balanced 照常出片**（随后 `handoff='auto'` 自然退回视频入口）。写进 requiresNodes 会让整个
   balanced 档在没装包的环境里变成「缺节点」，那是误伤。
4. **`handoff` 三态**（默认 `auto`）：`video_regenerate(..., handoff='auto'|'latent'|'video')`。
   - `auto` 全部条件通过才走 latent：源节点有 `latentFile`、文件在服务端（读 `OpenH3LoadRefinedLatent` 的下拉）、
     帧数 121–362、latent 不大于目标网格（放大器只升不降）；任一不满足**退回视频入口**并把原因写进
     `handoffReason`（工具返回 + 节点 params 都记）。
   - `latent` 是显式要求：不满足**直接报错**，不静默退。
   - `video` 强制走视频入口。
5. **真机验证（2K 对比实验）**：balanced Pika 草稿渲完 `params.latentFile` 已写入；
   `video_regenerate(..., handoff='auto')` 返回 `handoff: "latent"`（reason 写了文件名与 124 帧），
   精修 **557.3 s**；同草稿像素超分 **77.8 s**、SeedVR2 **347.1 s**（详见 §10）。

> 升级为**默认路径**仍建议等条件成熟（2K 默认交付 / 出现 h264 伪影证据 / 需要外部 latent）：
> 现在 `handoff=auto` 会让"有没有 latent"影响耗时与结果（3–5% 时间 + 交接噪声），属于可解释但非零的差异。

## 10. 2K 路线对比：像素超分 / SeedVR2 / 重生成（2026-11-07）

同一份 **balanced Pika** 草稿（1344×768 · 124 帧 · 新写的「雨巷」场景 prompt）、同 seed、同帧数，
三条 2K 路线（本机单卡，单机）：

| | 像素超分 ×2 | SeedVR2 3B | 重生成 2K |
|---|---:|---:|---:|
| 能力 / 入口 | `video.upscale` / x2 | `video.upscale` / seedvr2-3b | `video.regenerate`（handoff=auto ⇒ latent） |
| 耗时 | **77.8 s** | 347.1 s | **541.5 s** |
| 交付 | 2688×1536（跟随源片 1.75:1） | 2560×1472 | **2560×1440（16:9 网格）** |
| Laplacian 方差（同帧，共同区域） | 36.2 | 61.1 | **136.3** |
| 时域闪烁（逐帧 mean\|Δ\|，8-bit） | **3.02** | 3.48 | 4.23 |
| PSNR/SSIM（Y）对像素臂 | — | 19.55 / 0.608 | 18.33 / 0.537 |
| PSNR/SSIM（Y）对 SeedVR2 | — | — | 21.93 / 0.599 |

口径：三条路线都从同一帧草稿出发；像素臂与 SeedVR2 按源片比例交付，重生成按目标网格，
指标与 1:1 裁切在**居中共同区域 2560×1440** 上计算。对照图：
[`e2e-out/2k-vs-regen/compare-3arms-crops.png`](../e2e-out/2k-vs-regen/compare-3arms-crops.png)（画布「实验·2K对比」组里也有）。

**结论**

- 像素 ×2 最便宜、最稳（闪烁最低），但**最软**——它只搬像素、不造细节。
- SeedVR2 中档：细节比像素臂多 ≈1.7×（Laplacian 61 vs 36），代价 ≈4.5× 时间，闪烁 +15%。
- 重生成细节最高（≈3.8× 像素臂 / 2.2× SeedVR2），但**最贵**（≈7× 像素臂）且**会重画内容**——
  这次布幡上的伪汉字被画实、闪烁 +40%。适合"要纹理/小字/材质"的镜头，不适合"必须逐像素保内容"的镜头。
- **三条路线不要混**：重生成 2560×1440、超分跟随源片 1.75:1，混用会让拼接尺寸不一致。全片统一一条路线。

复现：`node scripts/e2e-2k-vs-regen.mjs`（新写 prompt，约 12–15 分钟，产物落 `e2e-out/2k-vs-regen/`）。

## 11. Sol-Attn 与快解码器 A/B（2026-11-09，本机 本机 80 GB）

**目的**：社区的 3.9× 是 B200 + MXFP8 + CUDA graph 的账；本机能不能只靠**原生 `BlockSparseAttention`（sol-attn）** 拿到大头？
以及清单里已在用的**快解码器**（`sol_h3_vae`）到底省多少。

**清单**：`workflows/minimax-h3-regenerate-2k-solattn.json`（由 `scripts/make-regen-solattn-manifest.mjs` 从 C 派生，
`priority: -31`，不改隐式默认）。与 C 的唯一差异 = 在 `OpenH3RegenLora` 与 `BasicGuider` 之间插一个
`BlockSparseAttention(selection=sol-attn, tau=1.0, start_percent=0.2, min_tokens=12288)`。

**夹具**：同一份 768p 草稿（`e2e-out/2k-vs-regen/rain-alley-draft.mp4`，1344×768 / 124 帧 / 24fps / 带音轨）、
同 prompt、同 refine seed（424242）、同目标网格 2560×1440、3 步 σ₀.909、同 int8 FL2VA + 合并 LoRA。
节点级耗时来自 ComfyUI `/ws` 的 `executing` 事件（脚本 `scripts/experiment-regen-solattn.mjs`）。

| 臂 | 3 步采样 | VAEDecode | 整轮 | 采样加速 | 整轮加速 |
|---|---:|---:|---:|---:|---:|
| C（dense） | **506.2 s** | 18.4 s | **549.7 s** | 1× | 1× |
| **sol-attn（tau 1.0）** | **176.9 s** | 19.2 s | **220.2 s** | **2.86×** | **2.50×** |
| sol-attn（tau 1.3） | **149.7 s** | 18.8 s | **193.9 s** | **3.38×** | **2.84×** |
| sol-attn + 原版 VAE | 176.1 s | **54.1 s** | 254.0 s | — | — |

* **快解码器**：19.2 s vs 原版 VAE 54.1 s ⇒ **2.82×**、每轮省 ~35 s（2K/124 帧）。清单里本来就是它，
  这次是把它和替代项放在同一张图里量了一次。
* **质量证据（同 seed、同输入，只差注意力路径）**：
  - sol(tau1.0) vs dense：PSNR Y **31.17 dB**（avg 32.85）、SSIM All **0.930**；
  - sol(tau1.3) vs dense：PSNR Y **30.02 dB**、SSIM All **0.914**；
  - 闪烁代理（相邻帧 mean|Δ|，8-bit）：dense **7.374** / tau1.0 **7.203** / tau1.3 **7.230** ⇒ **没有变抖**；
  - 1:1 裁切目检（[`e2e-out/regen-solattn/compare-3arms-1to1.png`](../e2e-out/regen-solattn/compare-3arms-1to1.png)）：
    结构 / 光影 / 植物叶簇与 dense 一致，只有微纹理级的重画差异。
* **口径提醒**：3 步模型对舍入级变化极敏感（上游自己也写了），**PSNR 不能当质量判据**；这里只用它证明「没有结构性崩坏」。
  真正判据是 1:1 目检 + 闪烁 + 逐镜抽帧核身份/口型（后者仍是人工/自检门的事）。
* **冷启成本**：sol-attn 首次调用有 JIT 编译（17 帧冒烟里采样 27.2 s；同图第二次 15.5 s），
  批量跑第二镜起就没有这项开销。

**怎么用**：设置页 → `video.regenerate` 的档位选择里会多出这个实现（非 `internal`）；
脚本可走内部通道 `_internals.runRegenerate(..., implementation: 'open-h3-regenerate-2k-solattn')`。
默认（不改配置）仍是 dense C，行为与以前一致。

**复现**：

```bash
node scripts/experiment-regen-solattn.mjs --arm=sol   --vae=fast  --length=124 --tag=sol-124f
node scripts/experiment-regen-solattn.mjs --arm=dense --vae=fast  --length=124 --tag=dense-124f
node scripts/experiment-regen-solattn.mjs --arm=sol   --vae=stock --length=124 --tag=sol-124f-stockdec
```

## 12. IC 版（Ref2VA 上下文重生成 · 2026-11）

**是什么**：同一份 768p 草稿，换上游新发布的 **Open-H3-Regenerate-2K-IC**（[NVlabs/Sana `sol-engine` ·
`models/Open-H3-Regenerate-2K/IC`](https://github.com/NVlabs/Sana/tree/sol-engine/models/Open-H3-Regenerate-2K/IC)）来重画。
与 C 版（§1–§11）的区别在**条件与采样配方**：

| | C 版（`open-h3-regenerate-2k`） | **IC 版（`open-h3-regenerate-2k-ic`）** |
|---|---|---|
| 基座 | FL2VA pruned int8 | **full Ref2VA int8**（带 `time_embedder.proj_in/proj_out`；pruned 版不行） |
| 条件 | 纯文本 | 文本 + **草稿作为参考视频留在 Ref2VA 上下文**（草稿 latent 占参考行，t≈0.999） |
| 适配器 | 合并 LoRA（refiner + LightX2V Turbo + Sharp） | **HyperFlow 8 步适配器**（块 LoRA + 二次时间嵌入 `base(t)+gate·(endpoint(r)−base(t))`）+ **IC rank-384 LoRA** + LMS Sharp v1.0 |
| σ 网格 | shift-6 · σ0.909 起 3 步 | **HyperFlow 训练网格 · `up3` = 0.834942 → 0.696852 → 0.468753 → 0**（shift 12） |
| 尺寸 | 1080p / 2K（清单裁切；4K 网格声明但无实现） | **1080p 1920×1080 / 2K 2560×1440**（图内 1088 / 1440 行，居中裁切；**4K 单卡不可行**：token 2.27×、2K 已 ≈70/80 GiB，上游 4K 靠 8×H100 FSDP） |
| 时长 | 121–362 帧 | **113–124 真实帧**（`Prepare Draft` 补到 124，`Finish` 裁回） |

**清单**：`workflows/open-h3-regenerate-2k-ic.json`（`capability=video.refine` · `refine.output.sizing="grid"` ·
`priority -35` · 非 internal）。工具入口仍是 `video_refine(strategy="regenerate", target="2k")`（或在设置页把
`video.refine` 的 quality 档显式指到该实现）；`video_regenerate` 旧工具按同一注册表解析，也能落到它。

**图（23 节点）**：

```
1 LoadVideo($source_video) → 2 GetVideoComponents ─┬─ images → 3 OpenH3ICPrepareDraft(source_fps=2.fps)
                                                   │              → 124 帧 / 1344×768 + frame_count
                                                   │   → 6 OpenH3ICEncode(clip=5, video_vae=4, caption=$prompt, seed=30)
                                                   │        ├─ conditioning（含 minimax_refs 参考视频块 + 0.999 噪声增强）
                                                   │        └─ draft_latent
                                                   │   → 7 LatentUpscaleModelLoader($latent_upscaler)
                                                   │   → 8 MiniMaxH3LatentUpscaleWithModel(width=$out_width, height=$out_height)
                                                   │   → 10 OpenH3ICTargetLatentGrid(reference=6.draft, target=8, audio_vae=9, up3)
                                                   │         （视频 mask=1 / 静音音频 mask=0，AV 嵌套潜变量）
4 OpenH3ICVideoVAELoader(fp32) / 5 CLIPLoader / 9 VAELoader(audio) / 30 PrimitiveInt(seed)
11 UNETLoader(full Ref2VA int8) → 12 OpenH3ICHyperFlow($hyperflow_lora)   ← 合并 HyperFlow + endpoint 时间嵌入
    → 13 OpenH3RegenLora($ic_lora 合并 + $sharp_curves + $curve_table)   ← IC+Sharp 合并 LoRA + 曲线分支
14 OpenH3ICHyperFlowSigmas($hyperflow_lora, up3) → SIGMAS
15 RandomNoise / 16 euler / 17 BasicGuider → 18 SamplerCustomAdvanced(latent=10, sigmas=14)
19 OpenH3RegenFastVAEDecode($vae_decode=sol_h3_vae) → 20 OpenH3RegenFinish(frame_count=3.frame_count, crop=none, 源音轨)
23 ImageCrop($crop_x,$crop_y,$crop_w,$crop_h)   ← 1080p 裁 1088→1080（y=4）；2K 是恒等矩形
21 CreateVideo → 22 SaveVideo($prefix)
```

要点：

* **endpoint 规则**（上游 `ref2va_ic/hyperflow.py::endpoints`）：每步把「当前 timestep = 1−σ」的行（目标视频；
  以及共享同一 timestep 的 Qwen 上下文行）的 endpoint 设为 `r = 1 − σ_next`，其余行 `r = t`；**保留行也会过一次
  endpoint 嵌入**（它有自己的 LoRA，贡献不是 0）。`r` 由 `DIFFUSION_MODEL` wrapper 从
  `transformer_options["sample_sigmas"]` 里按相邻 σ 求出，不依赖自定义采样器 ⇒ 图里仍是标准
  `SamplerCustomAdvanced`（euler）。
* **Sharp 曲线用当前 t，不用 r**（曲线分支是 AdaLN 侧，不是 endpoint 侧）——沿用节点包 `OpenH3RegenLora` 的
  `recorded` 模式（full 模型没有 `adaln_t_table`，t 从时间嵌入输入记录）。
* **FP32 VAE**：IC 的草稿编码对后验采样做 FP32 math + logvar clamp，`OpenH3ICEncode` 会硬拒绝 fp16 VAE；
  因此图里用 `OpenH3ICVideoVAELoader`（同一份权重以 `dtype=float32` 加载），**不需要**给生产 ComfyUI 加
  `--fp32-vae`（那会全局改变标准 VAELoader）。
* **音频不经过采样器**：静音 latent 只占音频行（mask=0）；交付用 `OpenH3RegenFinish` 裁回真实帧数并接回源音轨
  （源音轨更短时自动补静音）。

**装法**（换机器时）：见 [`../deploy/comfyui-nodes/openh3-ic/README.md`](../deploy/comfyui-nodes/openh3-ic/README.md)。
摘要：节点包 pin 到上游 IC 分支 `clawcus/t4-…`（`e86e3aa`）+ 本仓库补丁 `ic_adapter.py`；
权重 = full Ref2VA int8（34 GB）+ HyperFlow（2.8 GB）+ IC/Sharp 合并产物（9.7 GB）+ 曲线分支（1.2 GB，
本地用上游 `merge_lora.py` 生成，必须改名 `sharp_curve_branches_ic` 以免覆盖 C 版）。

**实测（A800 80GB · 124 帧 · 2560×1440 · up3）**

素材：上游验证输入 `U06-input.mp4`（1344×768 / 121 帧 / 24fps / 带 1.7s 音轨），caption 用上游公布的那条。

| 目标网格 | 图内网格 | 整轮 | 显存（整卡口径） | 产物 |
|---|---|---:|---|---|
| **1080p** | 1920×1088 → 裁 1080 | **510.2 s**（8.5 min） | ≈**65/80 GiB** | 1920×1080 / 121 帧 / 24fps / 带音轨 |
| **2K** | 2560×1440（不裁） | **1000.3 s**（冷启）/ **920.3 s**（同机复跑，权重驻留） | ≈**70/80 GiB** | 2560×1440 / 121 帧 / 24fps / 带音轨 |

- 口径：均含 CLIP/VAE/34 GB 基座加载、FP32 草稿编码、latent 放大、up3 3 步采样、快解码；1080p 为冷启，2K 给了冷启与复跑两个值。
- 采样：3 步；首步日志 293.7 s/it（含模型初始化准备），之后两步明显更快（未单独记时）。
- 对照：上一代 dense C 版同草稿 2K 549.7 s ⇒ IC 2K **慢约 1.8×**；比 `-ctx-quality-2k`（2120.9 s）仍快 2.1×。
- 画质：与上游发布的 `U06-ic.mp4`（caption/seed 未知，非同条件）1:1 目检：身份 / 构图 / 光照一致，发辫与金饰细节更清楚；与草稿的动作/口型同源。**不是匹配对照**，仅作视觉 sanity check。

**Sol-Attn 变体**（`open-h3-regenerate-2k-ic-solattn`，`priority -36`，不改隐式默认）：与 dense IC 逐字相同，只在
`OpenH3RegenLora` 与 `BasicGuider` 之间插原生 `BlockSparseAttention`（`selection=sol-attn, tau=1.0,
start_percent=0.2, min_tokens=12288, extra_tokens=256, sink_conditioning=exact_kv_and_rows`）。它作用在注意力层，
与 IC 的 Ref2VA packed layout（参考行 + 目标行）同一套，所以条件节点/端点适配都不用改。

| 实现 | 1080p | 2K | 2K 加速 |
|---|---:|---:|---:|
| dense IC | 510.2 s | 1000.3 s（冷）/ 920.3 s（复跑） | 1× |
| **IC + Sol-Attn** | **270.1 s** | **460.2 s** | **≈2.0×**（1080p 1.89×） |

- **质量**：与 dense 同 seed / 同输入，2K 输出 **PSNR Y 43.49 dB（avg 44.95）、SSIM Y 0.9895 / All 0.9916**，
  1:1 目检无可见差。上一代 3 步模型同条件只有 ~31 dB——差别来自 IC 的参考行把内容钉住了，注意力稀疏化几乎不改变结果。
- 3 步模型对舍入级变化敏感，**PSNR 不作绝对质量判据**；产物仍要抽帧核身份/口型（本实现会改内容，与 dense 同样要求）。
- 冷启成本：Sol-Attn 首次调用可能有 JIT 编译开销（本臂已含冷启加载），批量跑第二镜起更快。

**限制（都是实现边界，不是 bug）**：

* **只支持 16:9 横屏 1080p / 2K**：竖屏草稿会被 runner 翻成 1440×2560，`OpenH3ICTargetLatentGrid` 显式报错
  （上游 IC 的草稿是 cover 裁到 1344×768 的，竖屏输出不是 IC 的配置）。
* **没有 4K**：不是没接线，是**单卡 80GB 放不下**——4K 图内网格 3840×2176 的 token 数是 2K 的 2.27×，
  而 2K 实测整卡已 ≈70/80 GiB（激活约 36 GiB + 34 GB int8 基座）；上游 4K 依赖 8×H100 FSDP。
  要 4K 交付请 IC 出 2K 再走 `video_refine(strategy="preserve")`（SeedVR2 / RelayVSR，内容不变）。
* **113–124 真实帧**：更短的片段请走 preserve 类实现，更长的请按分镜拆开。
* **会改内容**：与 C 版一样，身份 / 口型可能漂移，产物必须 `extract_frame` 抽帧核对。
* **与上游 RNG 不完全一致**：native 参考噪声用 CPU RNG、上游 IC 用 GPU generator；同 seed 不代表逐位相同输出。
* **依赖上游未合并分支**：IC 条件节点目前只在 `clawcus/t4-…` 分支；上游合进 main 后本补丁的 pin 可以去掉
  （补丁里的三个节点仍需要，因为 HyperFlow endpoint 适配器不在上游节点包里）。

## 13. 参考

- 调研与选型：[`research/open-h3-regenerate-2k.md`](research/open-h3-regenerate-2k.md)
- 上游：<https://huggingface.co/Efficient-Large-Model/Open-H3-Regenerate-2K> ·
  <https://nvlabs.github.io/Sana/Open-H3-Regenerate-2K/>
- ComfyUI 适配包：<https://github.com/rdh9616/ComfyUI-Open-H3-Regenerate>（Apache-2.0）
- 快解码器（Sol-H3-VAE = StreamRender-H3 24 层）：[`research/sol-h3-vae-ab.md`](research/sol-h3-vae-ab.md)
