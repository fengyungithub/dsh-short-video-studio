# dsh-short-video-studio
[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/fengyungithub/dsh-short-video-studio)

**完全本地 · 免费 · 零云端依赖**的**短剧 / 动画画布工作室**，作为 [DeepSeek Harness](https://github.com/deepseek-ai) 双面插件运行。所有生成都跑在**本地 ComfyUI** 上——不需要任何付费云 API、不消耗额度，装好即用，一次生成、无限出片。

**统一契约（v1.1）**：后处理里的「超分」与「重生成」已收敛成一个能力 **`video.refine`**（工具 `video_refine`）：`target` 表达 `720p/1080p/1440p/2k/4k`（或 `1920x1080`），`strategy='preserve'|'regenerate'` 决定「只放大」还是「重画」，`fit='keep'|'cover'` 决定「保比例（1080p ⇒ 1920×1088）」还是「精确框（1920×1080，裁 8 px）」。旧 `video_upscale` / `video_regenerate` 与旧能力保留一个 minor 版本。详见 [`docs/unified-refine-contract.md`](docs/unified-refine-contract.md)。

**画质已可达 2K / 4K 交付**：生成侧有**两阶段潜空间放大**（hires：首遍 896×512 → latent ×1.5 → 二遍重建，交付 1344×768）与**学习式 3D latent 放大**（`…-2k` 族：×2 → 交付 **2688×1536**）；后处理侧有独立的**视频超分** `video.upscale`（逐帧 CNN ×2/×4 + **RelayVSR** 参考帧扩散 ×2/×4，×2 仅 **25.3s**，**内容不变、音轨原样带回**）与**视频重生成** `video.regenerate`（Open-H3 Regenerate，1080p/2K，**会重画内容**；2026-11 新增 **IC 版** —— 草稿作为 Ref2VA 参考视频留在上下文里重画，只 16:9 / 113–124 帧）。加速侧可选 **Pika H3 Flex 6 步 / PDD 8 步 / Sol-Attn 块稀疏**，见[社区加速与放大技术](#社区加速与放大技术2026-11-重点)。

> 一句话：**Agent 按你定义的 skill 编排流程，把生成请求派发到本地 ComfyUI 执行，产物落进可视化画布，还能通过飞书远程操控创作。**

> **🌟 模型无关**：FLUX 2 / MiniMax H3 只是插件随附的**内置默认工作流**，不是产品边界。本插件是通用的 ComfyUI 工作流执行器 + 能力注册表——**任何 ComfyUI 能跑的模型**（SDXL / SD3.5 / Qwen-Image / Wan / CogVideoX / LTX / 本地 Kling 等，图片或视频、带不带声音都可以）都能通过[导入一份工作流清单](#扩展导入你自己的-comfyui-workflow)接入，skill 与工具契约无需任何改动。换模型 = 加一份 JSON。

> [!IMPORTANT]
> **当前分支是 `2.0.0-alpha.3`（预发布，走 `alpha` 通道）**。2.0 不是功能累加，是一次**定位重置**：从「自带一条短剧生产线的插件」变成「通用画布底座 + 可替换 skill」。因此**工具面、画布数据模型、项目配置、自带 skill 四层都变了**，不能当 minor 升。
>
> `latest` 仍然是 `1.19.0`，存量用户按原命令安装拿到的还是 1.x。要试 2.0 请显式装 `@alpha`，**升级步骤见 [2.0 升级指引](#20-升级指引从-1x)**。

## 30 秒速览

- **是什么**：本地 ComfyUI 上的短剧 / 动画画布工作室——Agent 按 skill 编排，产物落画布，可飞书远程创作。
- **零云端成本**：默认图片 FLUX 2、视频 MiniMax H3（带声音、原生字幕），全部本地跑；模型可整体替换。
- **画质**：原生 768p → 独立超分 2K/4K（内容不变）或独立重生成 1080p/2K（会重画）；可选 48fps 补帧。
- **安装**：`dsh plugin --profile web add dsh-short-video-studio` → `dsh web` → 打开「画布」tab。（装 2.0 预发布：`dsh-short-video-studio@alpha`）
- **第一句**：把「一只想当宇航员的小狐狸」做成 30 秒 3D 动画短片。
- **深入**：[架构](#架构概览) · [工作流目录](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/workflows-catalog.md) · [实测数据](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/benchmarks.md) · [文档索引](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/README.md) · [更新日志](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/CHANGELOG.md)

## 社区加速与放大技术（2026-11 重点）

2026-11 最值得用的社区**加速**与**放大 / 重建**技术都已在注册表里，且都做成了**可选实现**：新实现一律 `priority < 0`（或 `internal`），**不改变任何既有默认**，在设置页「＋ 新增策略 / 逐档下拉」里选用；缺节点 / 缺权重会如实置灰，不会静默换实现。实测机器：本机单卡。

### 🚀 加速（同 prompt / seed · 1344×768 · 124 帧）

| 技术 | 来源 / 依赖 | 实测收益 | 怎么开 |
|---|---|---|---|
| **Pika H3 Flex 6 步** | Pika 后训练 LoRA（`pika_h3_flex_ref2va_v1` / `fl2va_v1`，各 1.82GB） | ref2v **178.8 → 135.9s**、i2v **173.6 → 132.2s**（**1.30–1.32×**）；叠原生块稀疏 **84.4s** | 放 `models/loras/`，策略里选 `…-balanced-pika` |
| **PDD 8 步蒸馏** | [ComfyUI-MiniMax-H3-PDD-Acc](https://github.com/Jalen-Brunson/ComfyUI-MiniMax-H3-PDD-Acc) + acc LoRA（放 `models/pdd_acc/`） | **8 步拿到 20 步以上细节**（锐度 +10.3% / +7.9%）：ref2v 184.7s / i2v 178.8s；叠 Sol **137.3 / 134.1s** | 策略里选 `…-balanced-pdd[-sol]` |
| **Sol-Attn 块稀疏** | [ComfyUI-SolAttn-Ampere](https://github.com/cicalooo/ComfyUI-SolAttn-Ampere)（`flex_attention`，sm_80+，无需 nvcc） | 成片档 **1.27× / 1.25×**、balanced **1.23×**；fast / 480p 仅 1.03× 且高频 −13.8% ⇒ 低档不要开 | 装节点包后选 `-sol` 实现 |
| **RIFE 补帧** | RIFE 4.25（ComfyUI 原生节点） | 48fps：124 帧 768×1344 **10.5s**（×2）、120fps 母版 **21.0s** | 后处理 `video_interpolate`；**逐镜补、成片不补** |

### 🔍 放大 / 重建（画布上已有片段 → 更大 / 更实）

| 技术 | 能力 / 实现 | 机制 | 实测（124 帧 · 1344×768 源片） | 什么时候选 |
|---|---|---|---|---|
| **像素空间 U3 ×2/×4** | `video.upscale` · `video-upscale-x2/x4` | 逐帧 RealESRGAN | ×2 68.1s → 2688×1536；×4 241.3s → 4032×2304 | 最便宜、时间最稳 |
| **SeedVR2 3B** | `video.upscale` · `video-upscale-seedvr2-3b` | 一步扩散恢复 | 2K **187.2s**（同会话复测）；有效宽 2654、锐度 311 | 要纹理 / 材质，接受平坦区颗粒 |
| **RelayVSR ×2 / ×4** | `video.upscale` · `video-upscale-relayvsr-x2/x4` | 每 15 帧一次 Wan2.2 5B 参考分支 + Flash 解码 | ×2 **25.3s** → 2688×1536；×4 **83.4s** → 5376×3072；有效宽 2117、闪烁 1.057 | **最快 + 最干净**（振铃少）；不是细节最多 |
| **Open-H3 Regenerate 2K** | `video.regenerate` · `open-h3-regenerate-2k`（需 `ComfyUI-Open-H3-Regenerate` 节点包 + 权重） | latent 3D 放大 → σ0.909 / 3 步重画 | 2K **557.3s**（对照 `-ctx-quality-2k` 2120.9s = **3.8×**）；latent 交接 540.3s | **要「纹理 / 小字 / 材质」**，且接受**重画内容**、需提示词 + 抽帧核对 |
| **Open-H3 Regenerate 2K·IC** | `video.refine` · `open-h3-regenerate-2k-ic`（需 IC 分支节点包 + full Ref2VA int8 34GB + 本仓库 `ic_adapter.py` 补丁） | 草稿留作 Ref2VA 参考视频 → latent ×2 → **HyperFlow up3** 3 步（σ0.834942 起） | 1080p **510.2s**（≈65/80GiB）/ 2K **1000.3s**（≈70/80GiB；比 dense C 版 549.7s 慢 1.8×） | **参考视频上下文里的重画**：身份/构图跟草稿更紧；16:9 · 1080p/2K · 113–124 帧；仍要抽帧核对 |
| **Open-H3 Regenerate 2K·IC + Sol-Attn** | `video.refine` · `open-h3-regenerate-2k-ic-solattn`（同上 + 原生 `BlockSparseAttention`） | IC 同一张图插 sol-attn（tau 1.0 / start 0.2 / min_tokens 12288） | 1080p **270.1s** / 2K **460.2s**（对 dense IC **≈2.0×**）；同 seed 2K 输出 PSNR Y 43.49 / SSIM Y 0.9895 | IC 的加速首选；同样是重画，仍需抽帧核对 |
| **生成内 3D latent ×2** | `…-2k` 族（`video.*`） | 首遍 768p → latent ×2 → 低 σ 精修 | 交付 2688×1536，二遍 620–2700s | 生成内 >2K、可与链式续接叠用 |

> **保内容 vs 重画**：`video.upscale`（含 RelayVSR / SeedVR2）**不改内容**；`video.regenerate` **会重画**（身份 / 口型可能漂，必须抽帧核对）。两者都是后处理、都不占 H3 的 token。选型细节：Pika [`docs/research/pika-h3-flex-assessment.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/research/pika-h3-flex-assessment.md) · PDD / Sol [`docs/minimax-h3-acceleration-lora.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/minimax-h3-acceleration-lora.md) · 超分 [`docs/video-upscale.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/video-upscale.md) · 重生成 [`docs/video-regenerate.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/video-regenerate.md) · 补帧 [`docs/video-interpolate.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/video-interpolate.md)。

## 功能亮点

- **完全本地 · 零云端成本**：默认图片 FLUX 2、视频 MiniMax H3 **AV 模型**（带声音、参考图绑定、画面内原生字幕），全部跑本地 ComfyUI；所有模型都只是内置默认，可整体替换为任何 ComfyUI 工作流。
- **能力注册表 · 受控三档**：Agent 只表达能力（capability）与档位（`fast` / `balanced` / `quality`），实现由配置解析；**工具面不接受 `workflow=`**，换模型 = 加一份 JSON。
- **画布 + 飞书**：每个会话一个画布 tab（简报 / 卡片 / 镜头表 / 分镜 / 片段 / 成片），文本实时 markdown、媒体内嵌；飞书里远程对话创作，产物自动送达（文本导出 HTML）。
- **同场景续接**：`continuity_from=上一镜节点 id` 把上一镜的服务端 latent 钉进本镜（画面逐帧接住结尾、音频从接缝继续），r2v / i2v 双侧支持、可跨形状续接。
- **通用后处理**：抽帧 / 抽音轨 / 裁切 / 拼接 / **超分**（像素 · SeedVR2 · RelayVSR）/ **重生成**（Open-H3）/ **补帧**（RIFE）/ BGM（Music 3）——一条龙出片。
- **归档可搬走**：给画布配一个归档路径（本地盘 / NAS），DSH 里归档会话时把这个会话的 `canvas/<sessionId>` 整体搬过去、取消归档再搬回；跨盘自动拷贝+删源、冲突留 `.dup`、绝不覆盖，留空则完全等同旧行为。
- **画布编辑 + 资产库**：画布上的图片 / 视频 / 音频 / 文本都能入库为跨会话资产（id 永久不变、显示名可改），图片可直接作 `ref_nodes`、音频作 `audio_ref_nodes`；画布内可上传、替换、重排、删除。
- **开场可选的字幕与审查节奏**：画面内字幕 `burned-in`（默认，逐字烧进画面）/ `none`（对白照常发声、无字幕）；片段审查 `per-shot` 逐镜确认 / `batch` 全部渲完一次确认（AI 自检两种模式都逐镜执行）。
- **输入框生成条**：会话输入框直接写 `/video-generate` / `/image-generate` 斜杠命令，工具条选类型 / 档位 / 比例 / 时长 / 参考图；prompt 写在命令行后，走原生发送键提交。
- **运镜可自动设计**：`camera-direction` 按剧本节拍与情绪推出景别 / 焦段 / 机位 / 运动 / 幅度 / 速度，写回镜头表 `CAM:` 行 + 一句对齐 H3 官方词表的英文运动句（**不加列、不加人工门、可整片关闭**）。实测 A/B：CAM 臂的运动全部被执行、散文臂机位基本静止。详见[运镜设计](#运镜设计camera-direction-skill)。
- **可扩展**：内置故事短片（7 套视觉风格）、品牌宣传、短剧系列制片 3 个场景 skill，外加运镜设计 / 3D 白模预演 / 三份提示词写作等能力 skill；任何「输入 X → 产出视频」场景都能写一份 `SKILL.md` 复用执行层。
- **画质可上 2K / 4K**：四条路线（生成内两阶段 / 3D latent ×2 / 独立超分 / 独立重生成），详见[分辨率与画质](#分辨率与画质2k--4k)与[社区加速与放大技术](#社区加速与放大技术2026-11-重点)。

### 🎨 七套内置视觉风格（`story-short-generator`，STEP 0 选定、全流程统一）

| id | 风格 | 适用 |
|---|---|---|
| `pixar-3d` | 皮克斯感 3D 卡通（默认） | 合家欢、童话、成长 |
| `cinematic-live-action` | 电影真人写实 | 现代剧情、悬疑、纪实 |
| `ghibli-2d` | 吉卜力 2D 手绘 | 治愈、自然、奇幻 |
| `anime-cel` | 日式二次元赛璐璐 | 校园、青春、恋爱 |
| `ink-wash-oriental` | 水墨东方古风 | 古装、仙侠、武侠 |
| `comic-halftone` | 欧美漫画半调 | 超英、暗黑奇幻、动作 |
| `guofeng-xianxia` | 国风仙侠 3D | 仙侠、修真、玄幻 |

![七套内置视觉风格示例](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/styles/style-preview.jpg)

> 风格是一份文档（`skills/story-short-generator/references/styles/<id>.md`，含三段风格锁后缀）；换风格 = 已批准卡片与片段作废，须显式确认。

## 快速开始

前置条件：本机或者远程主机已运行 [ComfyUI](http://localhost:8188)，并已下载你计划使用的模型——内置默认（FLUX 2 / MiniMax H3）或你自己导入的模型（见[配置](#配置个性化)与[导入 workflow](#扩展导入你自己的-comfyui-workflow)）。**版本要求**：内置视频（H3 音视频）与默认图片家族无额外门槛；可选的 **MiniMax-H3-Image 图片家族需要 ComfyUI ≥ v0.45.0**（`MiniMaxH3ImageConditioning` 是 0.45.0 新增节点，旧版会在 `comfy_list_workflows` 里如实标「缺节点」而不是跑失败）。

```bash
# 安装插件（三种来源任选其一；npm 为正式发布渠道，推荐）

# ① npm（正式发布，随版本自动更新安装源）
dsh plugin --profile web add dsh-short-video-studio
# ② GitHub（最新源码）
# dsh plugin --profile web add github:fengyungithub/dsh-short-video-studio
# ③ 本地源码（开发用）
# dsh plugin --profile web add file:/path/to/dsh-short-video-studio

dsh web   # 重启后会话出现「画布」tab；自带 skill 已自动装到 ~/.dsh/skills/
```

安装后自动完成三件事：`skills/` 下 skill 复制到 `~/.dsh/skills/`（**版本戳刷新**：每个副本的 `.dsh-studio-manifest` 记下插件版本 + 内容哈希，内容被你改过就只提示、绝不覆盖，没改过才随插件升级刷新；`DSH_SVS_SKILL_REFRESH=off` 关掉刷新、`=force` 连改过的也覆盖）。**默认同步**（含从 git 工作树加载的开发态：每次启动把 `<包>/skills` 刷到 `~/.dsh/skills`，手改过的副本仍只提示不覆盖）；要按加载方式区分就设 `DSH_SVS_SKILL_SYNC=auto`（开发态不同步），要彻底关掉设 `=off`（旧开关 `DSH_SVS_SKILL_INSTALL=off` 仍然最优先），配置文件里等价键是 `skillSync: on|off|auto`（缺省 `on`）；Web 设置页新增 **ComfyUI** 配置菜单；会话多出「画布」视图 tab。

开始创作：在会话里说

> 把「一只想当宇航员的小狐狸」做成 30 秒 3D 动画短片

Agent 会按 skill 定义的流程推进：项目简报 → 故事大纲 → 角色卡 → 场景卡 → 镜头表 → 分镜 → 逐镜生成 → 拼接合成，关键节点用选项卡确认。产品界面（真实会话截图）：

| 对话体验：流程叙述 + 任务看板 | 对话体验：可视化画布 |
|---|---|
| ![会话截图1](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/harness-dialogue-1.png) | ![画布真实截图](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/harness-dialogue-2.png) |

### 输入框生成条（真实 UI 截图）

会话输入框工具行左端「🎨 图片 / 🎬 视频」开关，点开后即在官方输入卡内弹出紧凑参数条，命令头自动写入草稿首行、prompt 写在空行后，直接走 dsh 原生发送键提交（截图均为真实会话）：

| 🎬 视频生成（r2v · 默认 fast 档） | 🎨 图片 · 文生图（t2i） | 🎨 图片 · 图生图（i2i · 参考图 chip） |
|---|---|---|
| ![ui-video](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/ui/ui-video.png) | ![ui-image-t2i](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/ui/ui-image-t2i.png) | ![ui-image-i2i](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/ui/ui-image-i2i.png) |

视频条：类型 **r2v（参考图）/ i2v（首/末帧）** · 档位 **来自档位矩阵**（能力有几个档、每档长边与耗时全部读注册表 —— UI 不预设档位数量与名称，默认取该能力首个可用档）——**矩阵未加载时不猜档位，命令行也不拼 `tier=`（交给服务端按清单解析）**，并显示解析到的实现 id、加速标记与缺节点告警 · 比例 · 时长，参考图/首帧/末帧可上传画布节点。图片条：类型 **文生图 / 图生图**——t2i 选比例 + **分辨率（面积口径：1080p·2.1MP / 1440p·3.7MP / 4K·8.4MP / 5.5K·16.8MP，选项按生效实现的原生区间过滤、并实时显示换算后的 W×H）** + 张数，命令头写 `area=<MP>` 而不是死尺寸；i2i 传**单张参考图**，档位来自分档矩阵（默认 **quality**）、可出 1–4 张，尺寸**看该实现的 `policy`**：`follow-input`（qwen·flux）跟随参考图（传 `area`/`long_side` 会被忽略并 warning）、`aspect-ratio`（MiniMax-H3-Image）按画布比例 × 目标面积。

## 架构概览

完整设计文档见 [`docs/ARCHITECTURE.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/ARCHITECTURE.md) 与 [`docs/workflow-contract.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/workflow-contract.md)。核心分层：

```
┌──────────────────────────────────────────────────────────────┐
│ 展示层（浏览器半）  lib/client.js + studio/                     │
│  「画布」会话 tab + 「ComfyUI」设置页（配置 / 注册表 / 导入）      │
├──────────────────────────────────────────────────────────────┤
│ 契约层（纯数据 + 校验）  workflows/*.json + lib/manifest.js      │
│  能力词汇表 · 注入原语 · $assets 占位 · $model 哨兵 · 强校验     │
├──────────────────────────────────────────────────────────────┤
│ 执行层（宿主半）  lib/index.js                                 │
│  ComfyUI 客户端 · 渲染编排 · 分辨率策略 · 注册表解析 · 画布存储  │
├──────────────────────────────────────────────────────────────┤
│ 集成层                                                        │
│  Agent 工具注册 · GUIDANCE · HTTP 路由 · skill 安装 · 渠道送达  │
└──────────────────────────────────────────────────────────────┘
```

**设计主张：插件不认识「FLUX」「H3」这些名字，只认识能力（capability）与工作流清单（manifest，数据而非代码）**——FLUX 2 / MiniMax H3 只是注册表里「恰好是默认」的两条记录，任何模型接入后享有同等地位。三层正交契约：

| 层 | 内容 | 载体 |
|---|---|---|
| ① 任务契约 | Agent 只描述「要什么」：capability + 类型化输入 | Agent 工具参数 |
| ② 能力契约 | 抽象作业词汇表：`image.text2image` / `video.reference2video` / `video.upscale` / `audio.tts`…（开放集合） | `CAPABILITIES` |
| ③ 工作流绑定契约 | 一份清单 = 一个 capability → 一个 ComfyUI 图 + 注入点 + 资产 + 质量档（**JSON 数据**） | `workflows/*.json` |

清单里的 `$assets.<key>` 占位让「换模型文件只改配置」；`["$model", 0]` 哨兵让「按质量档插 LoRA 链」由编译期自动完成。**注册表来源优先级**：内置 `workflows/` < 用户 `~/.dsh/dsh-short-video-studio/workflows/`（同名遮蔽）< `assetOverrides` / 环境变量（换模型文件名，不动图结构）。

## 分辨率与画质（2K / 4K）

**开源版 H3 原生采样上限是 768p（1344×768）**，更高分辨率都由放大路线合成。五条实测路线：

| 路线 | 机制 | 交付 | 代价（124 帧 · 本机） |
|---|---|---|---|
| 生成内两阶段（hires） | 首遍 896×512 → latent ×1.5 → 二遍重建 | 1344×768 | 分钟级 |
| 生成内学习式放大（`…-2k`） | 原生 768p → 3D latent ×2 → 低 σ 精修 | 2688×1536（fast 1664×960） | 620–2700s |
| 独立超分（像素 / SeedVR2 / RelayVSR） | 逐帧 CNN / 一步扩散 / 参考帧 + Flash 解码 | 2K–5.4K | 68.1 / 187.2 / **25.3s** |
| 独立重生成（Open-H3） | latent 放大 → σ0.909 起 3 步重画 | 1080p / 2K | 557.3s |
| 独立补帧（RIFE） | 整数倍补帧 + D2 尾部补齐 | 分辨率 / 时长不变 | 10.5s（48fps） |

**怎么选**：统一入口 `video_refine`（缺省 `strategy='preserve'`，按配置解析实现）：要最便宜/最稳就让它落到像素 ×2；要更快更干净在设置页把该档指到 **RelayVSR**；要纹理/材质指到 **SeedVR2**；要「纹理 / 小字 / 材质」且接受重画用 `strategy='regenerate'`；生成内放大（hires/2K 清单）只在需要与续接链叠用时选。**精修按分镜做，不要对成片做**（成片统一尺寸用 `video_concat(conform='1080p')`）。

**诚实边界**：2K/4K 的像素尺寸是真的，但「交付 2K」≠「细节等于 2K 渲染」——像素链路没有跨帧先验，合成的高频不等于真实细节（实测 2K 交付有效细节约 1.9K）。倍数放大适合交付规格与观感；两条 4K 路线优劣必须眼判。详见 [`docs/video-upscale.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/video-upscale.md) 与 [`docs/benchmarks.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/benchmarks.md)。

## 目录结构

```
├── lib/
│   ├── index.js          # 宿主半：ComfyUI 客户端、渲染编排、画布存储、路由、Agent 工具、GUIDANCE
│   ├── manifest.js       # 契约引擎：能力词汇、manifest 校验、图编译、注册表加载
│   ├── concat.js         # 视频拼接（ffmpeg 优先 / ComfyUI 纯节点退化；conform 铺满+居中裁）
│   ├── refine.js         # 精修尺寸规划纯函数（planRefine：target → sizing → delivery）
│   ├── refine-targets.js # 命名目标表 + parseTargetRequest（720p/1080p/1440p/2k/4k 与各实现的网格）
│   ├── upscale.js        # 视频超分的纯逻辑（MP4 自解析探尺寸、两种尺寸来源的规划、分块决策与切片）
│   ├── regenerate.js     # 重生成护栏（训练域校验：24fps / 帧数区间 / 必须有 prompt）
│   ├── convert.js        # ComfyUI「导出 API」JSON → workflow manifest 转换器
│   ├── assets.js         # 跨会话资产库（type=角色/场景/风格锚点/片段/文本 × kind=image/video/text）
│   ├── archive-move.js   # 会话归档时搬迁画布目录（跨盘拷贝+删源、冲突留 .dup）
│   └── client.js         # 浏览器半：画布 tab + ComfyUI 设置页
├── studio/               # 画布页（自包含 HTML/CSS/JS，无构建）
├── workflows/            # 内置工作流清单（数据，非代码）
├── schemas/              # workflow-manifest 权威 JSON Schema
├── skills/               # 自带 skill（安装时复制到 ~/.dsh/skills/）
├── docs/                 # 架构 / 契约 / 实验报告
└── scripts/              # 冒烟 / e2e / 导入转换 / 模板生成（h3-templates → workflows）与实测（bench-h3）脚本
```

## 工作流与档位（家族级）

> 完整清单（每份 manifest 的能力、图结构、资产与实测备注）见 [`docs/workflows-catalog.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/workflows-catalog.md)；换模型 = 增删一份 JSON。

| 家族 | 能力 | 档位 | 交付 | 备注 |
|---|---|---|---|---|
| `flux-text2image-*` / `flux2-img2img-*` | 文生图 / 参考图改绘 | fast / balanced / quality | **面积 0.59 / 1.03 / 2.36 MP**（16:9 → 1024×576 / 1344×768 / 2048×1152，32 对齐）；i2i `follow-input`（跟随参考图） | FLUX 2，默认图片实现 |
| `qwen-image-21-t2i-*` / `-i2i-*` | 文生图 / 改绘（可选） | fast / balanced / quality | 面积同左；i2i `follow-input`（跟随参考图） | 需 ComfyUI ≥ 0.37 + 三件权重 |
| `minimax-h3-image-{t2i,i2i}-quality` | 文生图 / 参考图改绘（可选） | **quality 单清单（默认 8.4MP，分辨率走面积轴）**（默认 8mp） | **面积 4.2 / 8.4 / 16.8 MP**（16:9 → 2688×1504 / 3872×2176 / 5472×3072，32 对齐）；i2i 输出画幅 = 画布比例 × 目标面积 | 需 **ComfyUI ≥ 0.45.0**（`MiniMaxH3ImageConditioning`，旧版如实标「缺节点」）；**6 步蒸馏固定、无负向提示词**；i2i 参考图 **≤16**（`<Picture 1>…<Picture 16>`，`image_1` 是被编辑图）；文本编码器复用 H3 视频的 Qwen3-VL-32B；尺寸用 `area`/`long_side`/`image.canvas` 覆盖（旧 `imageCanvas` 兼容），超 20MP 或低于 4MP 自动夹取 |
| `minimax-h3-ref2v-*` / `minimax-h3-i2v-*` | 视频参考绑定 / 首末帧 | fast / balanced / quality | 832×480 / 1344×768 | H3 AV 模型（带声音、原生字幕） |
| `minimax-h3-{ref2v,i2v}-ctx-*` | 链式续接 | 同左（`priority -100`） | 同左 | 传 `continuity_from` 时选用 |
| `minimax-h3-*-2k` / `-hires` | 生成内放大 | quality（+ fast/pdd 变体） | 2688×1536 / 1344×768 | 学习式 latent ×2 或两阶段 |
| `video-upscale-{x2,x4,seedvr2-3b,relayvsr-x2,relayvsr-x4}` / `open-h3-regenerate-2k{,-solattn,-ic,-ic-solattn}` | 视频精修（`video.refine`，preserve 5 份 + regenerate 4 份；另有 latent 入口 1 份 internal） | quality（并列实现，按 `strategy` 过滤） | 720p/1080p/1440p/2k/4k 命名目标；keep 保比例、cover 精确框（IC 只有 2k） | preserve **内容不变**；regenerate **会重画**、需抽帧核对 |
| `open-h3-regenerate-2k`（+ `-latent` 实验件） | 视频重生成 | quality（`priority -30`） | 1080p / 2K（**竖屏自动翻转**：2K 1440×2560 实测 644.8s；1080p 1080×1920 实测 300.1s） | **会重画**、需提示词 |
| `open-h3-regenerate-2k-ic` | 视频重生成（Ref2VA 上下文 · IC） | quality（`priority -35`） | **1080p / 2K**（横版；4K 单卡不可行） | 参考视频上下文重画；113–124 帧；需 IC 分支节点包 + 34GB 基座 |
| `open-h3-regenerate-2k-ic-solattn` | IC + Sol-Attn | quality（`priority -36`） | **1080p / 2K** | 同 IC，插原生 BlockSparseAttention；≈2.0×，质量 PSNR Y 43.5 / SSIM 0.99 vs dense |
| `video-interpolate-rife` / `minimax-music3` / `extract-frame` / `image-crop` | 补帧 / 音乐 / 抽帧 / 裁切 | 未分档 | — | 后处理与音频 |

> 档位契约与加速策略见下节；逐份清单的注入点、资产槽与 `priority` 见目录文档。
>
> **图片的「分辨率」不是档位属性**（契约 v2）：档位只给默认目标面积，实际尺寸由 `area`（MP）/ `long_side`（px）/ 项目 `image.canvas`（旧 `imageCanvas` 兼容）/ 显式 `width`+`height` 决定，见下节第 2 条。



### 档位（tier）与加速策略

- **视频形状 `type` 必填**：`comfy_generate_video(type='r2v', …)`（参考绑定，配 `ref_nodes`）或 `type='i2v'`（首末帧串联，配 `first_frame_node`）。r2v 另可传 `audio_ref_nodes`（≤3 段 2–15s 人声）作 H3 的参考音色（`<Audio N>`），必须同时有 `ref_nodes`。形状与参数冲突**直接报错并给修法**（此前是静默丢弃参数）；形状与续接（`continuity_from`）正交，详见 `docs/video-shape-contract.md`。
- **档位是项目属性，不是能力参数（v1.23）**：受控三档 `fast` / `balanced` / `quality`，图片与视频各自一项（`image.tier` / `video.tier`，**默认都是 `balanced`**）。生成工具**不接受 `tier`**——配一次，之后所有生成/后处理都读它；要换档用 `canvas_set_state(videoTier=… / image={tier:…})`（非破坏，不失效已有批准，但混档拼接会被 R15 拦）。**视频档位含分辨率**（长边 832 / 1344 / 1344，是模型网格属性；链式续接还要求同链采样尺寸一致）。
- **图片分辨率是独立轴（契约 v2 · 面积语义）**：尺寸 = **目标面积**按画布比例反解（`长边 = snap32(√(面积 × 画幅比))`、另一边同步 32 对齐 ⇒ 16:9 / 9:16 / 1:1 都成立），档位只决定**采样预算 + 默认目标面积**。qwen·flux（t2i）0.59 / 1.03 / 2.36 MP；MiniMax-H3-Image 是 `quality` 单清单（默认 8.43 MP，可用 `area` 覆盖到 4.04–16.81 MP）。单次用 `area`（MP）/ `long_side`（px）覆盖，项目级用 `canvas_set_state(image={canvas:'follow-tier'|'area:<像素>'|'longSide:<像素>'})` 固定（旧 `imageCanvas=` 仍兼容）。**优先级**：显式 `width`/`height` > `area` > `long_side` > 项目 `image.canvas` > 档位默认；**三类互斥**（同时给会报 `size-args-conflict`）。**推导尺寸**超出实现原生区间会被 **32 步夹取并 warning**（qwen·flux 0.59–4.19 MP），**显式 `width`/`height` 不夹取**、超区间只 warning。`policy=follow-input` 的 i2i（qwen·flux）输出跟随参考图，收到 `area`/`long_side` **warning 并忽略**；`aspect-ratio`（H3-Image）才按目标面积出。
- **MiniMax-H3-Image 家族的三条硬规则**（换档只改面积，不改配方）：① **步数固定 6**——6 步是权重里烘死的蒸馏网格，抬降步数只会偏离配方；② **没有负向提示词**（`cfg=1` 时负向分支不进前向），所有「不要…」必须正向写进 prompt；③ **i2i 参考图 ≤16**，prompt 用 `<Picture 1>…<Picture 16>` 指代（`image_1` 是被编辑图，其余作身份/道具/材质/构图参考），**输出画幅 = 画布比例 × 目标面积**（`policy=aspect-ratio`；可用 `area`/`long_side` 覆盖）——官方模板跟随 `image_1` 时面积上限只有 ≈5.6MP，够不到 8/16MP 档，所以清单强制注入尺寸。改图入口：`comfy_generate_image(ref_nodes=[…])`（传了参考图就走 `image.image2image`）或 `comfy_render(capability='image.image2image', ref_nodes=…)`。
- **工具面不接受 `workflow=`**：实现由**配置**决定（`preferred` 家族序 / `tiers` 档位选择 / `pins` 钉实现，设置页可改）；传 `workflow=` 会**报错并指路**。`comfy_list_workflows` 主输出只给「能力 → 档位（可用性 / 交付尺寸 / 耗时）」，实现 id 收在诊断字段里。
- **请求了不存在的档位不会静默换档**：如 i2v 请求 `tier=balanced` → 工具**显式报错并列出可用档位**，改请求可用档位即可（不要原样重试）。
- **分辨率读清单（长边）+ 画布比例推导**：`fast` 长边 832、`balanced`/`quality` 长边 1344；工具条会显式传 `size=WxH`（显式优先）。长边由**清单**声明，UI 不按档位名硬编码。
- **`resolutionLock`：有些实现的尺寸不能被调用方改写**。两阶段放大类清单（`…-hires` / `…-2k`）的**首遍尺寸是图结构的一部分**（放大倍率写死在节点上），所以它们声明 `resolutionLock: { graph, scale }`：显式 `width`/`height` 与画布 `aspectRatio` **都不生效**，交付尺寸 = `graph × scale`，并且**一定带一条 `warnings` 如实说明尺寸被改写**。这不是"忽略参数"，是清单在保护自己的底片——从错的尺寸起放大，交付尺寸会与调用方以为的静默不一致。校验 `node scripts/smoke-hires-lock.mjs`；契约见 [`docs/tier-strategy-design.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/tier-strategy-design.md) §2、[`docs/hires-two-pass-upscale.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/hires-two-pass-upscale.md)。
- **`video.refine` 用三个正交维度描述实现**：`refine.output.sizing`（`factor` 源×N / `target` 按目标渲染 / `grid` 固定命名网格）、`refine.redraw`（是否重画内容）、`refine.chunking`（`caller` 逐帧独立可外层切 / `internal` 自带跨帧时间窗）。尺寸入口统一是 `output.default` + 调用面的 `target`；网格实现声明 `output.grids`（1080p/2k/1440p/4k）与 `output.crop`（`graph` = 用注入的 ImageCrop 裁、`builtin` = 实现内部裁、`none` = 不能裁）。**不得**声明 `resolutionLock`；`refine` 块与旧 `upscale`/`regenerate` 块**双向互斥**；注入点 `params.*.to.node` 必须存在于图里（加载期 fail-closed）。旧的 `upscale.sizing`/`short-side` 语义在迁移期仍可读（归一化为 `target` + `shortSideOnly`）。
- **策略与档位的关系**：策略就是把「哪些档用哪份清单」存成一套并起个名；点选后写入配置 `tiers`（快照语义）。**策略声明了它提供哪些档位**——只挑了 balanced 的策略就没有 fast/quality，工具条不显示、请求会显式报错。设置页**默认只列策略与名称**，档位表单点该策略的「编辑档位」才展开：内置默认那条＝把逐档实现一次配齐（保存为逐档显式选择），自建策略＝就地改它的档位快照。两者都随时可改，技能侧始终只传 `tier`。
- **链式续接（`continuity_from`）怎么用**：同场景后续镜传 `continuity_from=上一镜的视频节点 id`；该镜**必须**用声明了 `chain` 的实现渲染（各能力的 `…-ctx-*` 清单，或由配置面 `pins` 指到它们）——上一镜没有链式序号时会**显式报错**，不会悄悄退化成"另起一镜"。硬约束：① **一条链内首遍尺寸必须一致**（= 采样器实际跑的尺寸，**不是交付尺寸**——链上传递的是首遍 latent，latent 不能缩放；交付尺寸可以不同，所以放大档与同首遍的非放大档能互接，首遍不同则显式报错）；② **首镜（起链）也得用链式实现**，否则下一镜接不上；③ `length` 填**交付帧数**（续接实现自己多采 22 帧再裁掉）；④ 跨场景**不要**续接，直接换镜。成本：续接镜比同档标准实现慢约 **1.3–1.5×**（i2v `fast` 实测 40.4s vs 30.5s，多采 22 帧 + 多一组上下文 conditioning）。
- **加速不暴露到产品层**：设置页每个能力默认只放**一条内置默认策略**（跟随注册表首选 = 各档非加速首选实现）。**技能与文档只写 `tier`，不写加速实现 id 或节点名。**
- **策略由你自己命名与组合**：点「＋ 新增策略（命名 + 逐档组合）」→ 起名 + 逐档从现有清单里挑（可按家族跨清单组合，例如 balanced 用 PDD+Sol、quality 用标准），保存即选用；之后可重命名/删除。**只挑一个或两个档位也行**（≥1 即可）——**没挑的档位不属于这条策略**：配置页的策略行与工具条档位下拉都会跟着收敛（没这个档位就连行都不显示），**显式**请求那个档位会报错（不会回退到别的实现），**不写档位**时则按这条策略提供的最靠前那档走（并给提示）——所以「只把 balanced 换成 PDD」得到的是一条"只有 balanced"的策略，想三档都能出就用策略行的「编辑档位」把三档都挑上。Sol / PDD 都只是**可选清单**，不会被自动包装成"官方策略"。逐档下拉也随时可用（不保存为策略时显示为「自定义」）。
  - ⚠️ Sol 清单**需自装第三方节点** [ComfyUI-SolAttn-Ampere](https://github.com/cicalooo/ComfyUI-SolAttn-Ampere)（注册名 `SolAttnMiniMaxH3`，没装会报 node type not found）；缺节点时该实现**置灰不可用**（不静默回退到标准实现）。
  - **同 seed 关/开对照实测**：成片档 20 步 768p 收益最大——ref2v 396.6s→311.2s（**1.27×**）、i2v 394.8s→314.7s（**1.25×**），高频细节持平（±2.5%）；`balanced` 8 步 166.3s→136.3s（1.23×）；**480p / fast 档只有 1.03× 且高频细节 −13.8%，不要开**。⚠️ 本插件栈**必须 `dense_first_percent: 0`**（默认 0.2 会让节点把每次调用判为"去噪早期"而**完全不稀疏**）；诊断清单可复核 `sol_attn>0`。⚠️ **同 seed 不再复现同像素**（注意力内核换了，即使不稀疏也差 15.1/255）→ 一部片子里要一致地全用或全不用，不能逐镜混用。由 `node scripts/make-h3-variants.mjs` 从 `scripts/h3-templates/` 生成，详见 `docs/minimax-h3-acceleration-lora.md` §9.8 与 `docs/tier-strategy-design.md`。

### 实测数据（headline）

> 完整口径（冷/热、源片、目标、显存）与全部指标见 [`docs/benchmarks.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/benchmarks.md)；绝对耗时随硬件变化。

| 场景（124 帧 · 本机单卡） | 交付 | 实测 |
|---|---|---|
| H3 ref2v / i2v · balanced | 1344×768 | 166.3s / 177.3s（带 Sol 136.3 / 130.5s） |
| H3 ref2v / i2v · quality | 1344×768 | 396.6s / 394.8s（带 Sol 311.2 / 314.7s） |
| Pika 6 步 / PDD 8 步 | 1344×768 | 135.9 / 132.2s · 184.7 / 178.8s |
| 像素 U3 ×2 / RelayVSR ×2 | 2688×1536 | **68.1s**（冷 155.7s）/ **25.3s** |
| SeedVR2 3B / RelayVSR ×4 | 2688×1536 / 5376×3072 | **187.2s**（冷 483.4s）/ **83.4s** |
| Open-H3 Regenerate | 2K 2560×1440 | **557.3s**（latent 交接 540.3s） |
| RIFE 补帧 | 分辨率不变 | 768×1344 ×2 **10.5s** |


## Agent 工具契约

| 组 | 工具 |
|---|---|
| 生成 | `comfy_generate_image`（文生图；**传 `ref_nodes` 时走图生图** `image.image2image`）· `comfy_generate_video` · `comfy_generate_music`（BGM）· `comfy_render`（通用入口，模型无关）· `comfy_list_workflows`（查能力/工作流） |
| 后处理 | `extract_frame`（抽帧）· `extract_audio`（抽音轨，作声线参考）· `image_crop`（图片裁切：画布图片节点 / 图片资产 → 指定矩形或按面板均分；可选工具，**不再是角色卡标准步骤**）· `video_concat`（拼接成片）· `video_refine`（精修：目标分辨率 + keep/cover + preserve/regenerate，一调用换实现）· `video_upscale`（旧，超分）· `video_regenerate`（旧，重画）· `video_interpolate`（补帧：48/60fps，时长与音轨不变） |
| 画布 | `canvas_list_nodes` · `canvas_write_node` · `canvas_get_node` · `canvas_write_prompt_bank`（每镜分档提示词） · `canvas_get_prompt` · `canvas_group_nodes` · `canvas_reorder` · `canvas_get_state` · `canvas_set_state` |
| 资产 | `asset_list`（列出跨会话资产，含 kind）· `asset_to_canvas`（物化回画布：图片/视频/音频→媒体节点，文本→text/table 节点）· `asset_ingest`（系列模式：用户批准清单后，AI 把节点/文件登记进资产库；默认不覆盖同名） |

> 全部工具**模型无关**：capability 由注册表 `preferred` 解析到具体工作流，prompt 与流程里不硬编码模型名。

## 扩展：开发你自己的场景 skill

**适配场景**：插件默认内置三种场景 skill——**故事短片**（故事创意 → 角色/场景/镜头/分镜/逐镜/合成，内置 7 套视觉风格）、**品牌宣传短片**（品牌素材 → 事实核验/创意方向/镜头表/逐镜/合成）与**短剧系列制片**（分集剧本 → 集制作包 → 单集成片，整部量产）。但**场景不是插件边界**——任何「输入 X → 产出视频内容」的创作场景，都能通过扩展 skill 覆盖，复用同一套执行层工具（生成 / 画布 / 资产 / 拼接 / 飞书交付），只换编排规则：

| 场景 | 输入 | skill 定义的编排重点 |
|---|---|---|
| 故事短片（内置） | 一句话故事创意 | 角色一致、场景连续（**七列镜头表含「续接」列 + 链式续接**）、镜头表十四项自检门、H3 原生字幕 |
| 品牌宣传短片（内置） | 品牌素材 / 推广目标 | 身份核验、来源清单、LOGO 首帧锁定、H3 原生画面文案 |
| **短剧系列制片**（内置） | 分集剧本 / 一句话题材 | 系列圣经、集制作包（8 列镜头意图）、资产台账、逐集生产与成本闸门（组合 `short-drama-series-writer` + `story-short-generator`） |
| **电商宣传视频** | 商品 / 卖点文案 | 产品展示分镜、口播逐字稿、卖点高光镜、BGM 与节奏 |
| **教育课件讲解** | 知识点 / 讲义 | 图解卡片、讲解分镜、字幕与口型绑定、节奏控制 |
| 品牌故事 / 纪念短片 / Vlog 解说… | 素材与主题 | 按你的业务规范自定义 |

> 另有**剧本层** `short-drama-series-writer`（自 `0xsline/short-drama` 收编，MIT）：负责选题、分集大纲与单集剧本，供 `short-drama-series-production` 调用；只写文本、不出视频；它的 `export/` 只做剧本汇编（不含分镜 / 镜头表），**生产交接物是由 series-production 生成的「集制作包」**。
>
> **怎么触发、触发词重叠、以及与外部 `shortdrama-*` 的区别**：[docs/USAGE-ROUTING.md](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/USAGE-ROUTING.md)。

每个场景 skill 就是一个 `SKILL.md`（纯文本编排规则），插件对它零认知——触发哪个 skill 就完全按它执行。三步即可定义一种新场景：

1. **在 `~/.dsh/skills/` 下新建目录**（或本仓库 `skills/` 下），写 `SKILL.md`，frontmatter 声明触发条件：

```markdown
---
name: my-niche-skill
description: 把 X 素材做成 Y 风格短片的完整流程。当用户提到「X 转 Y 短片」时使用。
whenToUse: 适用于……不适用于……
---

## 生产流程
1. 开场：用 canvas_set_state 声明画幅与生成口径（v1.23：`image:{tier,canvas}` / `video:{tier,delivery,subtitles}`；默认都是 `balanced`）与分组展示顺序；分镜模式在门域（`storyboardMode`）
2. 用 comfy_generate_image 建卡片（**每个角色按 STEP 0 选择只出一版**：单视图或三视图；场景卡与道具卡单视图；全部零文字）
3. 用 comfy_generate_video(type=…, prompt / prompt_node, ref_nodes=…) 逐镜生成——**档位取项目 `video.tier`，调用里不传 tier**；要换档就 `canvas_set_state(videoTier=…)`（非破坏），换档只变采样、不换提示词
4. 用 video_concat 拼接，交付前把文本要点写进回复（飞书自动送达产物）
```

2. **用能力词汇而非模型名**：skill 里只写 `comfy_render(capability=video.reference2video)` 这类调用；具体工作流由注册表 `preferred` 决定，用户换模型时你的 skill 不用改。

3. **关键节点用选项卡确认**（`ask_user_question`），把耐用产物全部落画布。

## 调试 skill：试运行（dry-run，不真生成）

skill 是契约文本，最容易坏在「参数名写错 / 漏了一步门 / 门没按文档生效」——这些都能在**不花一次采样**的前提下测出来。`scripts/skill-dryrun.mjs` 把 skill 的每个 STEP 降维成一份**场景 JSON**（每步 = skill 要求的一次具体工具调用或用户选择），在一次性沙箱里用**真插件工具 + 真 pre-execute 门**跑一遍；只有 ComfyUI 采样是假的（进程内假 server，PNG 尺寸 / MP4 帧数时长按 graph 造，ffmpeg 由 `DSH_SVS_DRYRUN=1` 关掉）。

```bash
node scripts/skill-check.mjs story-short-generator     # ① 静态：工具名 / 参数 / 枚举 / 引用 / STEP 编号
node scripts/skill-dryrun.mjs --skill story-short-generator --list-steps
node scripts/skill-dryrun.mjs --skill story-short-generator --scaffold > /tmp/story.json
node scripts/skill-dryrun.mjs --skill story-short-generator --scenario /tmp/story.json
```

产物：`report.md`（人读）/ `report.json`（机器读）/ `comfy-trace.jsonl`（每次 `/prompt` 的完整 graph）/ `workspace/canvas/<sid>/project.json`（沙箱画布）。退出码 `0` 通过、`1` 有 blocker/major、`2` 用法或场景错。

- **能验证**：工具 / 参数 / 枚举是否真实；每道门在「不满足前置」时是否真的拒（配置门 / 创作批准门 / 镜头表一致性门 / 逐镜自检门 / H3 结构化门 / 制片门…）；按 skill 顺序执行后节点 / 批准 / settings 是否落下；H3 prompt 段是否齐全。
- **不能验证**：观感、角色一致性、口型、字幕、模型质量、真实耗时；ffmpeg 真机路径。⇒ mock 不是「更快的渲染」，是**契约测试**。
- **隔离**：`no-real-comfy` check 自证 URL 指向假 server 且 ffmpeg 被关；工作区是 `<out>/workspace`，不读写用户画布；`DSH_SVS_SKILL_INSTALL=off` 让试运行不碰 `~/.dsh/skills`。
- **agent 侧流程**：`skill-dryrun-debugger` skill（STEP 0–6：定范围 → 静态检查 → 造场景 → 试运行 → 三方归因 → 报告 / 可选修复）。
- **设计与字段**：[docs/skill-dryrun-debugger.md](docs/skill-dryrun-debugger.md)、[场景格式](skills/skill-dryrun-debugger/references/scenario-format.md)、[finding 分级与归因](skills/skill-dryrun-debugger/references/findings-and-triage.md)。
- **示例与回归**：`scripts/fixtures/skill-dryrun/`（story 35 步全流程 / video 最小 / 角色卡版本回退）、`docs/skill-dryrun-first-run.md`（首次运行实测结论与 5 条 skill 文档漂移）、`npm run smoke:skill-dryrun`。

## 扩展：导入你自己的 ComfyUI workflow

三种途径，任选其一：

**方式 A · 设置页粘贴（推荐）**：Web 设置页 → ComfyUI → 工作流导入。粘贴你的工作流清单 JSON，或直接粘贴 ComfyUI「**Export (API)**」导出的原始 JSON（`{nodeId:{class_type,inputs}}` 格式）——插件会自动转换：抽取模型资产、识别可注入的标量字段，并输出「待人工确认的语义绑定」清单（哪些字段对应 prompt / 宽高 / 参考图）。

**方式 B · CLI 转换**：

```bash
node scripts/import-comfy.mjs exported.json \
  --id sdxl-text2image --capability image.text2image --name "SDXL 文生图"
```

**方式 C · 手写 manifest**：参照 [`schemas/workflow-manifest.schema.json`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/schemas/workflow-manifest.schema.json) 与内置 `workflows/` 示例，写一份清单放到 `~/.dsh/dsh-short-video-studio/workflows/<id>.json`（**入注册表的触发条件**：重启插件进程，或在设置页导入/删除任意一份清单——注册表只在写入后重载，纯刷新不会重读磁盘）。**强校验**保证错误清单被拒绝而不是静默降级：

```json
{
  "id": "my-video",
  "version": 1,
  "capability": "video.reference2video",
  "runner": "comfyui",
  "displayName": "我的视频工作流",
  "output": { "mediaType": "video", "hasAudio": true },
  "assets": { "unet": { "kind": "checkpoint", "default": "my_model.safetensors" } },
  "graph": {
    "1": { "class_type": "UNETLoader", "inputs": { "unet_name": "$assets.unet" } }
  },
  "params": [
    { "name": "prompt", "inject": { "type": "scalar", "to": [["5", "prompt"]] } },
    { "name": "width",  "inject": { "type": "scalar", "to": [["5", "width"]] } }
  ]
}
```

导入后即可用 `comfy_render` / `comfy_list_workflows` 按能力调用；同名清单遮蔽内置版本；`preferred` 决定默认工作流。

## 配置（个性化）

优先级：**环境变量 > 配置文件 > 默认值**。Web 设置页的 **ComfyUI** 菜单提供可视化编辑，保存即生效：

| ComfyUI 设置页 |
|---|
| ![ComfyUI 设置](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/harness-dialogue-3.png) |

配置文件：`~/.dsh/dsh-short-video-studio.json`（或 `DSH_SVS_CONFIG` 指定路径）：

```json
{
  "canvasHome": "tab",
  "archiveRoot": "",
  "baseUrl": "http://localhost:8188",
  "apiKey": "",
  "pollMs": 2000,
  "timeoutMs": 900000,
  "models": { "fluxUnet": "flux2_dev_fp8mixed.safetensors", "h3Fps": 24, "…": "…" },
  "tiers": {
    "video.reference2video": { "fast": "minimax-h3-ref2v-fast-pika", "balanced": "minimax-h3-ref2v-balanced-sol", "quality": "minimax-h3-ref2v-quality-sol" }
  },
  "preferred": { "image.image2image": ["flux2-img2img"] }   // 写家族名：该家族在各档的实现都会被优先选中,
  "assetOverrides": { "minimax-h3-ref2v-quality": { "unet": "my_custom.safetensors" } }
}
```

- `canvasHome`：**画布挂在哪儿**。`"tab"`（默认）＝会话区视图标签页（与「对话」并列，整屏工作态）；`"sidebar"`＝**右侧栏**标签页（边看对话边生成，还能浮动成可拖拽缩放的面板）。设置页 **ComfyUI → 界面** 里改。两种取值下**只有一个画布实例**——插件启动时只注册选中的那个家，互斥由结构保证，不存在两个 iframe 抢同一份工程的状态问题。入口与「工作区文件」「新建终端」同一套原生做法：右栏折叠时从会话标题栏右上角的展开按钮进入，在引导页点「短视频画布」胶囊。**改选即保存，刷新页面后生效**（设置页有「立即刷新」按钮）。换家只换挂载点：工程数据、生成能力、Agent 工具全都不受影响；
- `archiveRoot`：**归档路径**（绝对路径，支持 `~/…` 与 NAS 挂载点；设置页 ComfyUI → 归档 里改：点「浏览…」弹宿主系统目录选择器（macOS Finder 风格 / Windows 资源管理器 / Linux zenity，选中后自动保存），也可手输；旁边有路径探测与「立即同步归档」。注意该对话框由 DSH 以 `osascript` + `NSOpenPanel` 打开，面板标准文案按 osascript 的英文 bundle 选语言，**中文系统下也会显示英文**（DSH 实现所致，插件无法改其语言））。DSH 的「归档会话」本身只在注册表里打标记、**不碰工作区文件**；配置该项后，插件在会话归档时把 `<工作区>/canvas/<sessionId>`（`project.json` + 该会话的图片/视频/音频）整体搬到 `archiveRoot/<sessionId>/`，**取消归档时再搬回工作区**（画布首次加载会等回迁落位，不会读到空工程）；插件启动与手动同步会补搬遗漏项。跨盘（NAS/外置盘）自动退化为「拷到 `<目标>.partial-*` → 改名就位 → 删源」，中断时源目录保持原样；目标已有同名不同内容文件会改名 `.dup-<时间>` 保留，绝不覆盖。**留空 = 不迁移**（与旧行为一致；环境变量 `DSH_SVS_ARCHIVE_ROOT` 可覆盖配置文件，搬迁稳定等待用 `DSH_SVS_ARCHIVE_SETTLE_MS` 调）；
- `models.*` / 环境变量（`DSH_SVS_COMFY_URL` / `DSH_SVS_FLUX_MODEL` / `DSH_SVS_H3_MODEL_REF` / `DSH_SVS_H3_MODEL_FL` / `DSH_SVS_H3_LORA_FL_FAST` / `DSH_SVS_H3_LORA_8STEP` 等）：换模型文件不改图结构；
- `preferred`：**未分档**能力默认用哪个工作流（设置页「设为默认」写回这里）——**把你导入的工作流设为某能力的默认，即完成「换模型」，内置清单可保留可遮蔽可删除**。H3 视频能力已分档，默认由 `tiers` / 设置页策略决定，不走 `preferred`；
- `tiers`：**已分档**能力的档位选择（capability → tier → 实现 id，见 [`docs/tier-strategy-design.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/tier-strategy-design.md) §4.1）；设置页点选策略/逐档下拉就是写这里。选「内置默认」= **清空**该能力的条目（回到跟随注册表首选）；
- `strategies`：**你自己命名并组合的策略**（capability → `[{ id, name, tiers }]`）。设置页「＋ 新增策略（命名 + 逐档组合）」写这里，可重命名 / **编辑档位** / 删除，上限 24 条/能力；`tiers` **只需 ≥1 个档位**，而**策略定义了它提供哪些档位**（没写的档位不属于它，请求会显式报错而不是回退）；指向不存在实现的选择在投影时被丢弃（不留死引用）；
- `strategyOf`：最近一次点过的策略 id（capability → 策略 id），**只用于 UI 点亮与消歧**（某条用户策略的组合恰好等于默认时，避免两个单选同时点亮）；真正生效的仍然是 `tiers`；
- `assetOverrides`：覆盖资产文件（同 `$assets` 机制，优先级最高）。**精确匹配该档 id 的覆盖 > 旧 id 继承的覆盖**（`minimax-h3-ref2v-*` 继承 `minimax-h3-ref2v`、`*-balanced*` 额外继承 `minimax-h3-ref2v-8step`、`minimax-h3-i2v-*` 继承 `minimax-h3-i2v`）；
- `apiKey` 非空时请求带 `Authorization: Bearer`（适配需鉴权的 ComfyUI 网关）。

> **关于"某能力的默认工作流是哪一个"**：**已分档能力（H3 视频）不用 `preferred` 解析档位**——档位由 `tiers` 配置或**各实现里该档的首选**（priority 降序 → 非加速优先 → id 升序）决定（见 [`docs/tier-strategy-design.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/tier-strategy-design.md)）。`preferred` 对**未分档清单**（图片能力、你导入的自定义清单）仍是固定选择；没有 `preferred` 时取候选列表第一个，顺序是**确定性的**：`priority` 降序（缺省 0），相同则按 `id` 升序。想让某份清单**永不被选为隐式默认**（实验性、依赖自定义节点），在它的 JSON 里写负数 `priority`（内置的 PDD 清单用 `-30`；显式在设置页选进策略仍可用，缺节点时如实置灰而不是静默换实现）。`internal: true` 的诊断清单（如 `minimax-h3-ref2v-sol-stats`）则完全不参与解析。要显式钉住未分档能力的默认：
>
> ```jsonc
> "preferred": { "image.image2image": ["flux2-img2img"] }   // 写家族名：该家族在各档的实现都会被优先选中
> ```

### 可选的加速件（非内置默认，按需开启）

| 项 | 收益（124 帧 · 同 seed） | 怎么开 |
|---|---|---|
| **Pika H3 Flex 6 步** | ref2v **135.9s** / i2v **132.2s**（1.30–1.32×）；叠原生块稀疏 84.4s | 2 个 LoRA 放 `models/loras/`，策略选 `…-balanced-pika` |
| **PDD 8 步** | ref2v **184.7s** / i2v **178.8s**，叠 Sol 137.3 / 134.1s（细节 ≥ 20 步档） | 节点包 + 权重放 `models/pdd_acc/`，策略选 `…-balanced-pdd[-sol]` |
| **Sol-Attn 块稀疏** | 成片档 1.27× / 1.25×、balanced 1.23×（fast/480p 不要开） | 装节点包，策略里选 `-sol` |
| **int8_convrot 视频 VAE** | 解码 ~1.2–1.5×、常驻显存 2.7GB vs 5.0GB | `models.h3VideoVae` / `assetOverrides.<id>.vae` |

> 完整矩阵（LoRA 全家福、shift/steps 硬约束、字幕与运动退化、剩余杠杆）：[`docs/acceleration.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/acceleration.md) · [`docs/minimax-h3-acceleration-lora.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/minimax-h3-acceleration-lora.md)。


> **档位契约全文**：见 [`docs/tier-strategy-design.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/tier-strategy-design.md)（三层模型、受控三档、清单字段契约、**策略＝内置默认 + 用户命名组合**、解析与错误语义、实施阶段与验收脚本）。

> 内置清单**不**默认使用第三方 int8 VAE：它是社区实验件，通过配置或 `assetOverrides` 开启，符合"换模型=改配置/加清单"的设计。**`balanced`（8 步）与加速实现（`-sol`）已改为内置**：前者是正式档位之一；后者需自装第三方节点，**缺节点时该实现置灰不可用（不静默回退）**，并在设置页「＋ 新增策略」里自行组合、命名、选用。

**H3 加速选型与实测数据**：见 [`docs/minimax-h3-acceleration-lora.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/minimax-h3-acceleration-lora.md)（LoRA 全家福、shift/steps/分辨率/base 四条硬约束、三档成本阶梯、**PDD 复测与落地（§9.9）**、Sol-Attn 细则、剩余杠杆排序）。

**全工作流 Benchmark（分辨率 × 档位 × LoRA × Sol 加速）**：见 [`docs/minimax-h3-video-benchmark.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/minimax-h3-video-benchmark.md) —— 速查结论表、token/成本模型（分辨率超线性 tokens^1.5、步数线性 `t≈19s+18.9s×步数`）、Sol 交叉点（768p 才值得，1.25–1.38×）、一条 60 镜短片的时间换算、陷阱与未测清单。取数脚本：`node e2e-out/bench.mjs`、`node e2e-out/inventory.mjs`。

**I2V 与 Ref2V 的概念差别 · 跨模型选型参考（LTX-2.5 vs MiniMax H3）**：见 [`docs/i2v-vs-ref2v-and-model-comparison.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/i2v-vs-ref2v-and-model-comparison.md) —— 两种"图生视频"的机制差别、角色一致性 / 分辨率 / 时长 / 速度 / 音频与字幕 / 部署成本逐维对照、按镜头类型的选型建议与未验证清单。**本文是技术选型参考，不属于插件契约**（插件侧只说能力、保持模型无关）。

## 渠道交付（飞书 / TUI）

> 前置：飞书渠道 dsh-lark 是 **web profile 插件**，需 `dsh plugin --profile web add dsh-lark-channel@latest`（与 dsh web 共用同一 profile，见[飞书集成](#-飞书集成远程操控工作台创作)）。

「画布」tab 只在 Web 可见；跑在 **TUI / 飞书**时，插件在每次提问（`ask_user_question`）前自动把画布未送达产物发到飞书：**媒体文件直接发，文本/表格节点自动导出 HTML**（文件名取节点标题，如 `主角卡.png` / `简报.html`）。群聊会先弹审批卡、再出选项卡。Web / TUI 无此通道，产物在画布/工作区，按工具返回的绝对路径自取。详见 [`docs/channel-delivery.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/channel-delivery.md)。

## 实战要点（沉淀自真实生产）

1. **角色卡按 STEP 0 选择只出一版**（`single` 单视图正面全身 或 `three` 三视图横排 1×3），不再强制两版、不再用 `image_crop` 派生；需要另一版时以已有卡为参考做 i2i 派生。参考图风险按**实现**而非档位：非 Pika 的 ref2v fast 清单已废弃，`fast` 目前只有 Pika 系实现（三视图实测单角色）；出现多角色副本 / 版面投影 / 环境材质被替换时，传 `ref_variant=single` 重渲。

2. **参考图内不得有任何文字**：角色名、FRONT VIEW 之类标注会被视频模型渲进成片，`fast` 档尤甚（文档类参考图会以墙面投影形式把文字烙进画面）。名字只写画布标题与资产元数据。
3. **多角度由卡片形态承担，不要临时拼图**：单张正面卡足以支撑转身/走远，非 `fast` 档直接用三视图横排卡；确需更多角度时把多张图分别放进不同 `ref_nodes` 槽位（实测仍只出 1 个角色），**绝不临时拼成一张图**。
4. **原生字幕**：使用带原生字幕能力的视频模型（如内置默认 H3）时，对白字幕写进 prompt 末尾即可端到端渲染（含中文）；换成不带该能力的模型后，此条不适用，字幕需走其它方式。
5. **同场景续接优先用链式续接（`continuity_from`），不是末帧串联**：前者把上一镜的 latent 逐帧钉进本镜、音频也接着走，接缝几乎看不出来；后者只是拿一张静帧当首帧，模型仍要重新猜运动与声音。**跨场景不续接**，只放「角色 + 场景」参考。
6. **转场镜与锚点式重渲是 i2v 的两处专用场景**：转场镜要精确落回下一镜首帧（末帧锚定），锚点式重渲要在改中段时保住下游首帧。两者都能**再叠**链式续接（用 `…-i2v-ctx-*`）：链式 i2v 里**首帧锚点会被丢弃**（开头由上一镜尾部决定）、**末帧锚点保留** ⇒ 尾部连续 + 精确落点同时拿到。
7. **角色分状态建卡**：同一角色不同着装分别建一张状态卡（只出选定的一版）。
8. **每镜提示词库落画布（prompt bank）**：`canvas_write_prompt_bank` 写 `fast` / `balanced` / `quality` 三段；当前 story/brand 策略是**三段同文、共用 quality 提示词**，换档只变采样。生成传 `prompt_node`，工具按 tier 取段、缺档自动回退并告警，生成后回写本档。**换档重渲复用同一个 prompt_node + 新 tier**，不重写 prompt；只传 prompt 时工具也会自动建库并返回 `promptNodeId`。

### 参考音频（声线一致性）

- **能一次生成就别切次**：H3 官方只保证单次 4–15s 内的多镜头声画同源；跨调用没有官方机制。
- **跨镜音色靠参考音频**：`comfy_generate_video(type='r2v', ref_nodes=[角色卡, 场景卡], audio_ref_nodes=[声线样本], …)`，并在 prompt 写 `<Audio 1> is the voice-timbre reference for <Subject 1> (S1).` + `<Audio 1>: reference - …`（只借音色时不要把参考音频里的原台词搬进成片）。
- **参考音频来源**：画布音频节点（上传 wav/mp3/m4a）、画布视频节点（自动取音轨，`extract_audio` 也能抽成独立音频节点）、或入库后的 `voice:` 资产。
- **限制**：只有 `r2v` 支持；`≤3` 段、每段 `2–15s`、总 `≤15s`、单文件 `≤15MB`；`2K` / `hires` 实现暂不支持（显式报 `audio-ref-unsupported`）。
- **档位**：`fast` 是 4 步 turbo，官方说明会削弱参考/音频强度——要稳住声线用 `balanced` / `quality`。
- **续接与参考音频正交**：参考音频管“是谁的声音”，`continuity_from` 管“接缝不断”；两者可以同镜使用。

### 背景音乐（`audio.music`）

- 工具：`comfy_generate_music(prompt, duration=30, lyrics='', seed=…)`，产物直接是画布音频节点。
- 模型：内置 `minimax-music3`（本地权重已装）；纯器乐：prompt 里写 `instrumental / no vocals`，`lyrics` 留空。
- 时长：`duration` 单位是**秒**（1–360），与视频的 `length`（帧数）不是一回事。
- 带人声：`lyrics` 用 `[Verse]` / `[Chorus]` 分段；BGM 建议纯器乐。
- 混音尚未自动化：目前只产独立音轨；`loudnorm` / 对白 ducking / loop crossfade 属于后续交付层工作。
- **BGM 模式**：`bgmMode=none`（默认）/ `in-model`（H3 逐镜自带 BGM，本期支持）/ `separate`（Music 3 独立音轨 + 后期混音，下一期）。`in-model` 的 BGM 烘进片段音轨，不可单独替换/duck，硬切可能换曲；`separate` 时 H3 必须 `N/A`。

## H3 结构化 prompt（本地版 H3-Context-IR 替代）

本地 H3 工作流（`minimax-h3-*`）的逐镜 prompt 默认走 **H3 结构化格式**，用「本地 agent + skill」复刻官方云端 H3-Context-IR 的核心产物，提升成片质量（官方明言 Context-IR 直接决定输出质量）：

- **`h3-prompt-writing` skill（插件适配版）**：官方 MiniMax 规范（`references/base-en.txt` / `ref-en.txt` 只读引用）+ 插件映射表 `references/studio-mapping.md`。参考绑定镜输出 **Ref2VA 六段式**（subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music）；首末帧串联镜 / 转场镜输出 **I2VA / FL2VA 三段式**（对齐指令 + integrated_multimodal_description + overall_soundscape + non_diegetic_music）。仅当解析工作流 id 前缀为 `minimax-h3-` 时启用，其他模型自动回退自由格式（模型无关）。
- **片型 skill 委托**：故事短片、品牌宣传等片型 skill 的逐镜生成步骤只写「加载 h3-prompt-writing 重写」，不内置任何 H3 字段细节（职能单一）。
- **hook 门兜底**：`tools/pre-execute` 校验 H3 系工作流的 prompt 是否携带结构化字段，缺失时 deny 并引导 agent 加载 skill 重写（同一 agent 连续 2 次后降级放行，不会死循环）。
- **关闭方式**：覆盖 / 删除 `~/.dsh/skills/h3-prompt-writing` 的「插件对接」适配节（或整体删目录）即回到自由格式组装；`lib/index.js` 的 `H3_PROMPT_GATE` 常量可单独关掉 hook 门。

> ✅ 字幕兼容已实测定稿（A/B 六变体，见画布「A/B 实验结论」，**配方唯一权威版在 `skills/h3-prompt-writing/SKILL.md` 的 §字幕**）：六段式下字幕以英文双引号 on-screen text 声明内嵌 `detailed_description` 对白处（中文措辞指令任何位置不生效），四条限定词缺一不可——**声明紧贴对白句 + `reading exactly "原文"` + 强调描边对比 + 只给结束点（不给起止时间窗）**；失败写法：给时间窗、台词 1.0s 才起。**每档都能出字幕、没有档位硬规则**（由用户/脚本需求决定）；实测 `quality` 20 步逐字一致、`balanced` 8 步整段未烧、`fast` 4 步有错字，故成片字幕建议 `quality`，其余档走自检门逐镜核对后再按需升档。口型安全 / 一致性 / 音频与旧格式同级，动作执行略优。

## Qwen-Image 提示词增强（`qwen-image-prompt-writing` skill）

Qwen 官方对出图的建议是「用提示词改写器」：一句短需求 → 一段**像在描述已完成的画面**的长英文段落 + 推荐画幅。本 skill 把官方 PE-T2I / PE-I2I 的 system prompt 落成可复用流程（图片侧的 `prompt_rewrite` 对应物）：

- **八步骨架**：拆题 → 定画幅 → 开篇句 → 盘点元素与文字 → 走画面 → 逐条定文字 → 光照单独一句 → 单一收尾句。目标篇幅 **400–500 词 / 约 20 句**。
- **改图走属性解耦**：只动点名的那一个属性并推到明确强度，其余用**毯式保留条款**锁住（越具体地描写"要保住的东西"，模型越容易把它重画）；多图必须用 `<image1>` 标注；扩图 / 全景 / 三视图各有画幅决策表（三视图 = `(单格宽×列):(单格高×行)`，本插件 16:9 + 1×3 与之自洽）。
- **五条硬事实**（决定怎么写，不是建议）：本链路 `cfg=1` ⇒ **没有负向提示词**，约束必须正向陈述；**比例绝不进 prompt**（走 `width`/`height` 或画布比例）；**禁质量词**（masterpiece / 8K / highly detailed）；**RGBA 套固定句柄**；**图内文字保持原语种、双引号逐字给**。
- **机械规则检查器** `scripts/check_prompt.mjs`：抓比例泄漏 / 质量词 / 指令语气 / 篇幅 / 位置覆盖 / 光照句 / 收尾句 / 卡类误带文字；`--self-test` 用 `references/examples.md` 里的完整长度示例回归。**不接 `tools/pre-execute`、不做门禁**，纯离线自查。
- **只产 prompt 文本与画幅判定**，不跑片型流程；卡片规则与 `story-short-generator` 的参考图契约一致（零文字、单主体、纯底；单视图独立生成，不再从三视图裁格）。
- **规范来源**：[QwenLM/Qwen-Image-2.1 `prompt_rewrite/`](https://github.com/QwenLM/Qwen-Image-2.1/tree/main/prompt_rewrite)（Qwen Research License），规则未改，只做本地化与工具映射。

## MiniMax-H3-Image 提示词（`h3-image-prompt-writing` skill）

MiniMax 官方为 H3-Image 提供了写作指南（`t2i` / `edit` 两份）。本 skill 把它落成可复用流程（本地适配版，随插件安装）：

- **先确认家族再选 skill**：图片实现由**配置**解析，skill 不预设。`comfy_list_workflows` 的图片能力（或设置页「图片档位」）解析到 `minimax-h3-image-*` 时用本 skill，解析到 `qwen-image-21-*` 时改用 `qwen-image-prompt-writing`。
- **五条硬事实**（决定怎么写，不是建议）：① `cfg=1` ⇒ **没有负向提示词**，约束必须正向陈述（「不要模糊」⇒「edges are crisp and sharply defined」）；② **比例绝不进 prompt**，只走 `width`/`height` 或画布比例；③ **步数固定 6**（蒸馏网格），别写「更多步数」；④ 参考图 **≤16**，prompt 里逐个声明 `<Picture 1>…<Picture 16>`——`image_1` 是被编辑图，其余说明它贡献什么、什么必须保持；**改图不写清「保留什么」，模型容易重画整场**；⑤ 图内文字逐字双引号 + 位置/字号/颜色；不要文字时写 `The image contains no text, letters or numbers.`（角色卡 / 场景卡必写）。
- **改图怎么调**：`comfy_generate_image(ref_nodes=[被编辑图, 参考图…])`——传了参考图就走 `image.image2image`；`comfy_render(capability='image.image2image', ref_nodes=…)` 等价可用。**输出画幅 = 画布比例 × 目标面积**（`policy=aspect-ratio`；可用 `area`/`long_side` 覆盖）；官方模板在尺寸留空时跟随 `image_1`、面积上限 ≈5.6MP，到不了 8/16MP 档 ⇒ 要高档面积就显式给 `area`。
- **篇幅与接线**：官方家族吃 **400–500 词**完整长描述（与 Qwen 路线同量级）；**未接 prompt expander**（不下载 PE 权重），prompt 完全由本 skill 写。卡片纪律与既有流程一致：单主体、纯底、零文字；单视图独立生成的构造不变，只是底层实现可换成 H3-Image（16MP 档对卡面细节更有利）。
- **机械规则检查器** `scripts/check_prompt.mjs`：抓画幅泄漏 / 指令语气 / 质量词 / 引号配平 / **负向字段**（`cfg=1` 没有负向通道）/ 卡片误带文字与零文字声明 / 编辑段落的 `<Picture N>`·`<Subject N>` 标注；`--mode t2i|edit|card` 切口径，`--self-test` 用 `references/examples.md` 回归。**不接 `tools/pre-execute`、不做门禁**，纯离线自查。
- **规范来源**：[MiniMaxAI/MiniMax-H3-Image `skills/h3-image-prompt-writing`](https://github.com/MiniMax-AI/MiniMax-H3-Image/tree/main/skills/h3-image-prompt-writing)（规则未改，只做本地化与工具映射：能力/家族路由、画幅走参数、`<Picture N>` ↔ `ref_nodes` 顺序、16 张上限、零文字规则）。

## 运镜设计（`camera-direction` skill）

**问题**：运镜「词表」满地都是（运动类型、景别、机位、焦段），但「**这一镜为什么这么拍**」几乎没有可执行的决策层——社区最像的成品要么是 5 行「情绪→镜头」查表，要么是把情境 ID 锁死的漫剧公式，换一部戏就废。`camera-direction` 补的正是这一层：**把情绪降成连续轴 → 由轴与叙事作用推镜头参数 → 强制写动机 → 用可机检规则兜底**。

- **三层确定性流程**：L1 **读戏**（beat → `INTENT`：function + arousal / valence / dominance / intimacy 四轴，情绪强度 1–5 连续）→ L2 **选参数**（12 类叙事功能 → 主运动候选，再由四轴细调幅度 / 速度 / 景别 / 焦段 / 机位；含「时长-运动相容」表与竖屏 9:16 专节）→ L3 **修冲突**（九条硬规则：一镜一主动运动、景别阶梯、180° 轴、续接镜起幅接上一镜落幅、档位 / 风格 / 竖屏约束、`Static` 占比下限…）。
- **输出可直接机检**：`CAM: MCU·85mm·eye·PushIn·small·slow·settle | why: B02 她确认名字，逼近=认知收拢` + **一句**英文运动句（H3 会跟随句首那个运动词，叠两层会融）+ 一句动机（`why` 必须引用 beat）。词表对齐 H3 官方 §4.3：**13 种运动 × 幅度 2 档 × 速度 2 档**。
- **两种用法**：**独立模式**——丢一段戏 / 一句情绪就出运镜方案（不碰画布、不调生成工具）；**框架内模式**——`story-short-generator` 在 STEP 5 委托，`CAM:` 写进镜头表「镜头描述」第二行，**七列不变、不新增人工门**，STEP 5.5 与既有十四项自检打同一个戳；分镜的「镜头语法」与它逐字一致。
- **开关与兼容**：默认开启；项目简报写 `camera: camera-direction@<ver>`，关掉写 `camera: none` 并退回散文级运镜要求（不停线、不降级生产）。旧版插件里没有该 skill 时跳过 CAM 行、不阻塞生产。`h3-prompt-writing` 只决定这句放在 `[Shot N]` 的哪里、怎么断句，**不改运动语义**，也不许在 `detailed_description` 里另写第二个运动。
- **实测与边界**（2026-11-18，11 镜）：A/B 3 对里 CAM 臂的运动全部被执行、散文臂中位背景光流 **≈0.00**；竖屏 `TruckR·large·fast` 的失败模式不是「出画」而是**空间被重造** ⇒ 直接拒 `Truck/Pan·large`；水墨 `ShakeStrong` 能执行而质感未破 ⇒「禁 Shake」改为「慎用」。**光流只证明机位动了，不证明好看**——审美仍需人看片。调研 / 设计全文（英 / 中社区调研逐条判断、E1–E6、A/B 方法与局限）：[`docs/camera-direction-design.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/camera-direction-design.md)。

## 示例：《一只想当宇航员的小狐狸》

一个完整走完流水线的 30 秒风格化短片（6 镜、quality 档、H3 原生字幕；示例用皮克斯感 3D 风格），展示画布各步骤的**真实产物**。

### 角色卡与场景卡

> ⚠️ 以下角色卡为**历史示例（仍属反面）**：多视图拼图 **+ 图内文字标注**，且用的是「左侧 1 全身 + 右侧 3 个头部特写」的卡面布局。按现行规则每个角色只出一版（单视图或三视图横排），都要求**零文字、无分隔线**；这些标注与头特写混排仍不符合。

| 小狐狸（不穿） | 小狐狸（穿宇航服） | 小兔子 |
|---|---|---|
| ![小狐狸不穿](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/char_fox_no_suit.png) | ![小狐狸穿](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/char_fox_with_suit.png) | ![小兔子](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/char_rabbit.png) |

| 夜晚森林 | 白天工作台 | 森林小径 | 山顶星空 |
|---|---|---|---|
| ![场景A](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/scene_A.png) | ![场景B](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/scene_B.png) | ![场景C](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/scene_C.png) | ![场景D](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/scene_D.png) |

### 逐镜成片截图

| S01 | S02 | S03 |
|---|---|---|
| ![S01](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/shot_S01.png) | ![S02](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/shot_S02.png) | ![S03](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/shot_S03.png) |
| S04 | S05 | S06 |
| ![S04](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/shot_S04.png) | ![S05](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/shot_S05.png) | ![S06](https://raw.githubusercontent.com/fengyungithub/dsh-short-video-studio/main/examples/fox/shot_S06.png) |

成片 1344×768 · 24fps · 29.6s · H.264 + AAC（H3 声音）· H3 原生中文字幕。对白（含字幕）：S01「总有一天，我要飞到星星上去！」→ S02「我要做一件宇航服！」→ S03 小兔子「狐狸怎么能当宇航员呀？」→ S04「梦想又不需要翅膀，只需要勇气！」→ S05「看，我就要起飞啦！」→ S06「星星……我来啦……」。

> 复现：在会话里说「把『一只想当宇航员的小狐狸』做成 30 秒 3D 动画短片」，Agent 会按 skill 的 Step 0→8 逐步落画布并逐镜生成。

---

## 更新日志

> 完整历史（含更早版本与历史测量值）见 [`CHANGELOG.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/CHANGELOG.md)。

> 更早版本的完整变更见 [GitHub Releases](https://github.com/fengyungithub/dsh-short-video-studio/releases)（每次打 `v*` tag 自动生成）。

### Unreleased — 批准账本硬化：账本必须能证明「人答过」

> 问题：`canvas_approve` 的账本只有 `by:'canvas_approve'` 一个来源，证明不了用户真的答过——门只防「忘了调工具」，不防「没问过人」。实测会话里 AI 自批 4 次、插件照收，审计又只数 ask 调用、无产物时真空判 ✓。细节见 [`CHANGELOG.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/CHANGELOG.md)。

> ① **`tools/post-execute` 落「问询账本」**（`project.askLedger`）：每次 `ask_user_question` 的**已答复**结果（问题/选项/用户选择）被记下；`canvas_approve` 必须绑定「主体匹配 + 答复为锁定/批准 + 晚于产物创建」的那一条，否则拒绝并分流说明（没问过人 / 问了没答 / 答的不是批准 / 确认早于这一版）。
> ② **自批只剩显式通道**：`unattended:true` 才会落账并记 `autoApproved`，`audit:session --strict` 判红、exit 2。`canvas_get_state` 的 approvals 摘要新增 `autoApproved` / `hasAskProof`。
> ③ **`assets` / `clips` / `blockout` 改合并写**：逐节点记 `nodeAsks`，批第二张卡不再把第一张挤出账本（旧版覆盖写是「刚批过的卡又被 deny」的直接原因）。
> ④ **审计器**：A1/A2 校验答案、无产物改 SKIP（不计分母）、新增 A7「账本有人工凭据」、`--strict` exit 2。
> ⑤ **顺带修**：`parseCam` 容忍 `Static` 5/6 token；`blockout:still` 读回实际尺寸，被 CLI 夹小时 stderr 告警并在输出里给 `requested`/`actual`/`warnings`（不再静默交付 1024×576）。

### Unreleased — 运镜设计 skill · 图片分辨率契约 v2 · MiniMax-H3-Image 家族 · 统一精修契约 v1.1 · 场景卡创作空间松绑

> 五项都已落地待发版，细节见 [`CHANGELOG.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/CHANGELOG.md)。
>
> ① **`camera-direction` 运镜 skill**（`story-short-generator` 3.11.0）：按 beat + 情绪四轴推出景别 / 焦段 / 机位 / 运动 / 幅度 / 速度，写回镜头表 `CAM:` 行；默认开启、不加列不加门、可整片关闭。11 镜实测 CAM 臂运动全部被执行、散文臂机位基本静止。
> ② **图片「档位 × 分辨率」契约 v2**：分辨率成为独立轴（`area`(MP) / `long_side`(px) / 项目 `image.canvas`（旧 `imageCanvas` 兼容）/ 显式 w/h，互斥 + native 区间夹取 + warning）；输入框出图条新增分辨率下拉；H3-Image 收敛为 `quality` 单清单（默认 8.4MP，分辨率走面积轴）。**视频本期不动**。
> ③ **MiniMax-H3-Image 图片家族** + `h3-image-prompt-writing` skill：33.1B DiT、6 步蒸馏、CFG=1（无负向提示词），`comfy_generate_image(ref_nodes=…)` 传参考图即走 i2i。
> ④ **统一精修契约 v1.1**：`video_refine`（`target` + `fit` keep/cover + `strategy` preserve/regenerate）收敛超分与重生成，清单声明 `sizing` / `redraw` / `chunking` 三轴；`settings.delivery` 第一次有代码消费；`video_concat(conform=…)` 成片统一尺寸。
> ⑤ **场景卡创作空间松绑**（`blockout3d` 场景"死板"的根治）：取证发现几何权威本就不在场景卡（白模 `<Video 1>` + 地理卡蓝图 + geographyGate/spaceGate 三重锁定），卡却被要求 retexture——**新增 STEP 3.9 美术方向前置**（每场 4 张 fast t2i 方向卡 4 选 1，选完整进定稿卡；成本 ~24s/场，对照改卡连锁重渲 ~166s/镜）+ `blockout-3d` §7 **配方 v2**（HARD LOCK 正面清单只锁建筑构件，材质 ≥3 / 光源 ≥3 / 陈设 ≥4 写成必交付任务）+ 自检新增「美术交付完整度」。配套**新工具参数 `asset_kind`**：`none` = 非契约产物（方向卡/色彩脚本等），不进批准账本、不受逐张批准门约束、不入库；声明优先于标题正则、重出同节点自动继承。顺带修一处钳制：`image.image2image` 跟随参考图，**代表帧现在按 STEP 0 图片档位面积渲**（否则 quality 图片档对场景卡完全不生效）。设计稿 `docs/scene-card-creative-freedom-plan.md`。

### v1.20.0 — Open-H3-Regenerate-2K-IC（Ref2VA 上下文重生成）

> 新实现 `open-h3-regenerate-2k-ic`（`video.refine` · regenerate · `priority -35`）：草稿作为 **Ref2VA 参考视频**留在上下文里，换成 **HyperFlow 8 步适配器**的训练网格（`up3` σ0.834942 起 3 步）+ **IC rank-384 LoRA** + LMS Sharp v1.0，基座是 **full Ref2VA int8（34 GB）**。新增三个采样节点（`OpenH3ICHyperFlow` / `OpenH3ICHyperFlowSigmas` / `OpenH3ICVideoVAELoader`），随本地 `deploy/` 的 provision 脚本打入节点包（节点包 pin 上游 IC 分支 + 用 `ic_adapter.py` 补的采样适配器）。**实测（A800 80GB · 121 帧）：1080p 510.2 s / 2K 1000.3 s；另有 Sol-Attn 变体 `-ic-solattn`（1080p 270.1 s / 2K 460.2 s，≈2.0×，PSNR Y 43.5 dB vs dense）。只 16:9 · 1080p/2K · 113–124 帧，会改内容；4K 单卡不可行。** 详见 `docs/video-regenerate.md` §12。

### v1.19.0 — 创作批准门（approval gate）· 审计补卡片检查

> **修复**：角色卡锁定、场景卡锁定、镜头表批准、分镜批准、门 3 片段批准此前只是 SKILL.md 里的文字纪律，agent 跳过完全合法（实测会话 `ff621764`：6 张角色卡前后 0 次 ask，`audit:session` 仍 7/7）。本版把「用户已人工批准」落成 `project.approvals`，并在推进下一步前做代码硬校验。

- **新工具 `canvas_approve(target=assets|shotTable|storyboard|clips, nodeIds?, nodeId?, note?)`**：把用户的锁定/批准落账。`shotTable` 要求表顶已有 `shot-table self-check: passed` 戳；`clips` 要求片段已 `canvas_record_check(pass)`。
- **创作批准门（`tools/pre-execute`，story/series）**：出新角色卡前其他角色卡必须已批；出场景/道具卡前角色卡必须已批；写七列镜头表前资产卡必须全批；Sxx 视频前资产/镜头表/分镜必须已批；`video_concat` 前所有输入镜头必须在 `approvals.clips`。**没有连续 deny 降级**；逃生阀 `DSH_SVS_APPROVAL_GATE=off`。
- **失效规则**：批准绑定 `settings.breakingRev` 与内容哈希；重出卡 / 改表 / 改分镜 / 重渲片段会失效对应批准，破坏性配置变更清空全部批准。
- **`canvas_get_state` 返回 `approvals` 摘要**；门组新增 `approval`，并删掉声明了但从未实现的 `deliver` 死字段。
- **`audit:session` 修复**：单片模式不再 SKIP A1/A2，改为检查角色卡/场景卡确认、镜头表+分镜 ask 在首个 Sxx 视频之前；`--session` 同时识别裸 id 与 `session-` 前缀，显式 sid 找不到时 exit 2（不再静默审计最新会话）；新增 `scripts/smoke-audit-session.mjs`。

### v1.18.0 — 会话归档搬迁画布目录 · Open-H3 重生成 Sol-Attn 变体（2026-11-09）

> **本版重点：归档会话时画布不再原地积压**——配置 `archiveRoot` 后，DSH 里归档会话会把该会话的 `<工作区>/canvas/<sessionId>`（`project.json` + 全部图片/视频/音频）整体搬到归档路径（本地盘 / 外置盘 / NAS），取消归档再搬回；**不配置则与旧版本完全一致**。
>
> **另一项（可选、不改默认）**：`video.regenerate` 新增 Sol-Attn 变体 `open-h3-regenerate-2k-solattn`（2K 整轮 **2.50×**），`priority: -31`，需在设置页显式选用。

### v1.17.0 — Open-H3 Regenerate 2K · RelayVSR 超分 · balanced 自动存 draft latent（2026-11-07）

> **本版重点：社区加速 / 放大技术全部「可选化」**——Pika H3 Flex 6 步、PDD 8 步、Sol-Attn 块稀疏、SeedVR2 3B、RelayVSR ×2/×4、Open-H3 Regenerate 2K、RIFE 补帧都已在注册表里，可在设置页「＋ 新增策略 / 逐档下拉」选用；**全部不改变既有默认**（`priority<0` / `internal`），缺节点 / 缺权重会如实置灰。速查表见 [社区加速与放大技术](#社区加速与放大技术2026-11-重点)。
>
> **升级须知**：① 新能力 `video.regenerate` 需自装 `ComfyUI-Open-H3-Regenerate` 节点包与对应权重（base **FL2VA** + 合并 LoRA）；② RelayVSR 需 ComfyUI 含 PR #17511 且 `comfy-kitchen ≥ 0.2.41`；③ 28 份 balanced 视频清单都新增了一个**旁路** `OpenH3SaveRefinedLatent`（可选依赖：缺包时 runner 自动摘除 + 告警，balanced 照常出片）。

#### 新能力：视频重生成 `video.regenerate`（Open-H3 Regenerate）

- **是什么**：画布上**已有的 768p 片段** + 提示词 → latent 3D 放大 → **σ0.909 起 3 步 Euler（CFG=1）** 在**目标网格**上**重画**；交付 **1080p 1920×1080** / **2K 2560×1440**（竖屏自动翻转），帧数与源片一致、**源音轨原样接回**（音频 mask σ=0，从不经过采样器）。**会改内容，不是超分**——身份 / 口型可能漂，产物必须抽帧核对。
- **契约**：清单声明 `regenerate.targets`（`graph` 32 对齐与实际渲染网格 / `delivery` 裁切后的交付尺寸，1080p 渲 1088 行再裁回）+ 训练域护栏（24fps、121–362 帧、必须有提示词）；校验器 fail-closed。图 23 节点：`PrepareDraft → VAEEncode → LatentUpscale → RefineLatent → SamplerCustomAdvanced(3 步) → Finish(裁帧/接回原音轨)`。
- **latent 交接**：28 份 balanced 清单渲染时**顺手存 draft latent**（旁路节点，不影响出片）；`video_regenerate(handoff='auto'|'latent'|'video')` 缺省 `auto`——源节点有可用 latent（文件在服务端、121–362 帧、不大于目标网格）就走 latent，否则退回视频入口并在 `handoffReason` 说明；显式 `latent` 不满足**直接报错**，不静默退。
- **实测（本机单卡 · 124 帧 · 2K）**：**557.3s**（≈9.3min，显存峰值 ≈57GiB）——对照 `-ctx-quality-2k` 的 **2120.9s** 为 **3.8×**、`-ctx-quality-pdd2-2k` 的 1277.8s 为 **2.3×**。B 方案（latent 交接）同草稿同 seed 精修 **540.3s vs 557.2s**（快 3.0%，端到端约 4.5%），但 1:1 眼判差异很小 ⇒ B 的精修清单保持 `internal` 实验件，不替换 C。
- **短剧系列**：`delivery=regen2k`（9:16 交付 **1440×2560**，≈+150 min/集，≈3.2× 原生；**整季同一路线、不混**）；样片集对照卡新增「2K 重生成」一臂。
- 文档：[`docs/video-regenerate.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/video-regenerate.md)（契约 / 图 / 护栏 / A/B / 装法）· 调研 [`docs/research/open-h3-regenerate-2k.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/research/open-h3-regenerate-2k.md)。

#### 新超分实现：RelayVSR ×2 / ×4

- **接入**：`video-upscale-relayvsr-x2` / `-x4` 两份清单（Comfy-Org 重打包权重，ComfyUI **原生支持**，不需要自定义节点包）。结构 = 每 15 帧抽一帧过一次**一步 Wan2.2 5B 参考分支**（无文本条件）→ `VSRDecode` 的 Flash 解码器逐帧结合「低清帧 + keyframe latent」输出；音轨不进模型。`x2`（lightx2v 版）与 `x4`（原生 4×）是**两套权重** ⇒ 两份平级清单；自带因果窗口 + int8 K/V cache ⇒ `chunking="internal"`。
- **依赖**：ComfyUI ≥ PR #17511 + `comfy-kitchen ≥ 0.2.41`。权重：`relayvsr_x2_lightx2v_int8_convrot.safetensors` / `relayvsr_x4_int8_convrot.safetensors`（`models/diffusion_models/`，各 5.16 GB）与 `relayvsr_flash_vae_x2_fp32.safetensors` / `relayvsr_flash_vae_x4_fp32.safetensors`（`models/vae/`，各 128 MB）。
- **实测（124 帧 · 1344×768 · 含权重加载）**：×2 → 2688×1536 **25.3s**；×4 → 5376×3072 **83.4s**。同会话对照：像素 U3 ×2 **68.1s**、SeedVR2 3B **187.2s** ⇒ RelayVSR ×2 是像素链路的 **1/2.7**、SeedVR2 的 **1/7.4**。
- **画质（自校准尺子，2K 网格）**：有效宽 **2117（×1.575）**、平坦区闪烁 **1.057**、锐度 192.7；像素 U3 ×2 是 2218 / 0.958 / 193.9，SeedVR2 是 2654 / 1.045 / 311.3 ⇒ RelayVSR 是「**便宜 + 干净**」的一档（1:1 眼判招牌边缘振铃更少），**不是细节最多**。

#### 社区加速与放大（本版重点整理）

- **Pika H3 Flex 6 步**：ref2v **178.8 → 135.9s**、i2v **173.6 → 132.2s**（**1.30–1.32×**），叠原生块稀疏 **84.4s**；两个 1.82GB LoRA 放 `models/loras/`，策略里选 `…-balanced-pika`。
- **PDD 8 步蒸馏**：8 步拿到 20 步以上细节（锐度 +10.3% / +7.9%）：ref2v 184.7s / i2v 178.8s；叠 Sol **137.3 / 134.1s**。
- **Sol-Attn 块稀疏**：成片档 1.27× / 1.25×、balanced 1.23×；fast / 480p 仅 1.03× 且高频 −13.8% ⇒ 低档不要开。
- **SeedVR2 3B**：2K 187.2s（同会话复测）；细节最多、平坦区带颗粒 ⇒ `video.upscale` 的 quality 并列实现。
- **RIFE 补帧**：48fps 124 帧 768×1344 **10.5s**；逐镜补、成片不补。

#### 文档 / 测试

- 新增 `scripts/smoke-regenerate.mjs`（129 项）并接入 `npm run smoke`；新增 `docs/video-regenerate.md`、`docs/research/open-h3-regenerate-2k.md`。
- [`docs/video-upscale.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/video-upscale.md) 新增 §6.6（RelayVSR 结构 / 依赖 / 实测 / 装法）；README 新增「社区加速与放大技术」速查表。
- 全量 `npm run smoke` 通过（与 CI 发布门同一条链路）。自带 skill 升版：`story-short-generator` **3.9.0**（开场交付规格新增「逐镜重生成 2K / 生成内放大 / 48fps」组合）、`short-drama-series-production` **0.3.0**（`delivery=regen2k`）。

[→ 查看完整更新日志](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/CHANGELOG.md)


## 2.0 升级指引（从 1.x）

### 安装通道

```bash
# 1.x（正式线，latest 在 2.0 转正前不动，继续收 1.19.x hotfix）
dsh plugin --profile web add dsh-short-video-studio

# 2.0 预发布
dsh plugin --profile web add dsh-short-video-studio@alpha

# 回退
dsh plugin --profile web add dsh-short-video-studio@1.19.0
```

`npm view dsh-short-video-studio dist-tags` 可随时确认两条线各指向哪一版。

### 四层破坏面

| 层 | 1.19.0 | 2.0 | 影响 |
|---|---|---|---|
| Agent 工具 | 28 个 | 35 个 | 新增 11 个、下线 4 个（见下） |
| 画布数据 | 无 v2 模块 | `canvas-api` / `store` / `graph` / `projection` / `writeback` / `build` / `context` | `project.json` 结构升级 |
| 项目配置 | 平铺键 | `schemaVersion 3`：`aspectRatio` / `image.{tier,canvas}` / `video.{tier,delivery,subtitles}` / `gates` | 档位收归项目，能力面不再接受 `tier` |
| 自带 skill | 8 个 | 10 个（`novel-*` + `character-refs`） | 触发词 / 产物 JSON / 分组全换 |

新增工具：`canvas_put` / `canvas_apply` / `canvas_get` / `canvas_pull` / `canvas_graph` / `canvas_context` / `canvas_export_report` / `canvas_generate_keyframe` / `comfy_generate_image_request` / `check_shot_plan` / `video_refine`。

### 旧工具 → 新入口

| 1.x 工具 | 2.0 对应 | 兼容方式 |
|---|---|---|
| `canvas_write_node` | `canvas_put({ nodes: [...] })` | **别名保留**（转发 + 警告） |
| `canvas_group_nodes` | `canvas_put` 的 `group` / `canvas_set_state(groupOrder)` | **别名保留** |
| `canvas_reorder` | `canvas_put` 的 `order` | **别名保留** |
| `canvas_write_prompt_bank` | 提示词属于产物节点自己的 `params.prompt`（要独立文本节点传 `persist_prompt: true`） | **不转发**，给定向报错 + 迁移指引 |

别名只保留一个 minor 版本，请尽快改成新名字。`canvas_write_prompt_bank` 的语义已经反转（不再按档拆段落），硬转发会静默丢分段，所以只报错不假装执行。

### 自带 skill 变动（**不是等价替换**）

| 1.x skill | 2.0 对应 |
|---|---|
| `story-short-generator` | `novel-outline → novel-characters → novel-style → novel-art → novel-script → novel-staging → novel-storyboard → novel-video` |
| `h3-prompt-writing` | `novel-storyboard/references/h3-prompt.md`（内化进分镜） |
| `qwen-image-prompt-writing` | 部分并入 `novel-style` / `novel-art` |
| `image-generate` / `video-generate`（斜杠轻链路） | **无对应** |
| `short-drama-series-writer` / `short-drama-series-production`（系列圣经 / 集制作包 / 资产台账） | **无对应** |
| `brand-promo-video-generator` | **无对应** |

> 最后三行是**真实的能力下线**，不是重构。需要这些能力请留在 `1.19.x`。

升级时旧 skill 目录会被**孤儿回收**清掉（带本插件安装戳且未手改的）；手改过的会保留并提示，要强制覆盖设 `DSH_SVS_SKILL_REFRESH=force`。

### 老画布 / 老项目怎么办

**读兼容已有**：`project.json` 缺字段补默认；老的项目配置（含已删除的片型 `flow`）会被冻结成一份 inline 门声明，门集不变。

**写兼容要手动迁移**，三个脚本都默认 dry-run（只读），确认后再 `--apply`：

```bash
# ① 画布 v2：ref_nodes 归一成 build.inputs；重复产物只标 deprecated（不删）
node scripts/migrate-canvas-v2.mjs --project <工作区>/canvas/<sessionId>/project.json
node scripts/migrate-canvas-v2.mjs --project <…> --apply

# ② 分档提示词库 → 产物节点 prompt（1.x 的 canvas_write_prompt_bank 产物）
node scripts/migrate-prompt-bank.mjs --workspace <工作区> --session <sessionId>
node scripts/migrate-prompt-bank.mjs --workspace <工作区> --session <sessionId> --apply --backfill-recipe

# ③ 分镜帧 canonical 化（补 kf-<段号>-<切序> 节点与 cuts[i].keyframeId）
node scripts/migrate-keyframes.mjs --session <sessionId> --workspace <工作区>
node scripts/migrate-keyframes.mjs --session <sessionId> --workspace <工作区> --apply
```

迁移前先备份 `canvas/<sessionId>/`。三个脚本都不删节点、不删文件，只改写索引与指针，但 `--apply` 会改 `project.json`。

## 发布新版本（维护者）

npm 包由 GitHub Actions 自动发布（推送 `v*` tag 触发，见 `.github/workflows/npm-publish.yml`；发布前自动跑冒烟自检并带 provenance 供应链签名），并在 npm 发版成功后**自动为同一 tag 生成 GitHub Release**——变更摘要取「上一个 tag → 本 tag」的提交，按 **✨ 新增/改进 · 🐛 修复 · 📝 文档/其它** 自动归类，打开 Releases 页即可看到每版新增的功能。前提：仓库已配置 `NPM_TOKEN` secret 与 `GITHUB_TOKEN`（Actions 内置，无需配置）。

**`NPM_TOKEN` 的硬要求**（踩过一次 404，记下来）：

| 要求 | 说明 |
|---|---|
| 必须是**包维护者账号**签发 | 当前维护者 `fengyunran`。别的账号的 token 无论权限多大都发不出去 |
| classic 用 **Automation** 类型 | `npmjs.com → Access Tokens → Granular/Automation`；Automation 绕过 2FA，适合 CI |
| granular 要在 **Packages** 里显式勾本包 | 勾 `dsh-short-video-studio` 并给 **Read and write**；不勾 = 看不见这个包 |
| 有有效期 | 到期后 `npm whoami` 直接就失败，重新生成再更新 secret |

**看到 `404 Not Found - PUT https://registry.npmjs.org/dsh-short-video-studio` 意味着什么**：包名明明存在、打包也没问题，但**这个 token 看不见它**。npm 对「PUT 一个自己没有权限的包名」故意回 404 而不是 403（避免泄露包是否存在），所以别往打包方向查。workflow 里的 `Preflight（token / 身份 / 包归属）` 步骤会把认证身份和包维护者列表打出来并提前失败，省得每次都看到同一个 404。

**可选：改用 trusted publishing（不再存 token）**——在 npmjs.com 的包设置里配 GitHub 仓库 + workflow 文件名，CI 用 OIDC（本 workflow 已有 `id-token: write`）直接签发。要求 npm CLI ≥ 11.5.1（`setup-node` 的 `node-version: 22` 自带的是 npm 10.x，需要额外 `npm i -g npm@latest`），且 `NPM_TOKEN` 与 OIDC 二选一，不要同时留。

```bash
npm version patch        # bump 版本并打 vX.Y.Z tag（minor / major 同理）
git push origin main --follow-tags   # 推送即触发自动发布（npm + GitHub Release）
```

发布后安装方式：`dsh plugin --profile web add dsh-short-video-studio`。

**预发布通道**：版本号带后缀（`2.0.0-alpha.3` / `-rc.1`）时 CI 自动发到 `alpha` dist-tag、GitHub Release 自动标 Pre-release，`latest` 不受影响。

```bash
npm version 2.0.0-alpha.3 --no-git-tag-version   # 只改文件，不自动打 tag
git commit -am "chore(release): 2.0.0-alpha.3"
git tag -a v2.0.0-alpha.3 -m "2.0.0-alpha.3"
git push origin v2.0.0-alpha.3                    # 推送 tag 即触发（无需推 main）
```

---

更多设计细节：架构 [`docs/ARCHITECTURE.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/ARCHITECTURE.md) · 工作流契约 [`docs/workflow-contract.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/workflow-contract.md) · **链式续接**（机制验证矩阵 / 档位覆盖矩阵 / i2v 实测 / 测量口径）[`docs/shot-chain-continuity.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/shot-chain-continuity.md) · **形状与续接契约**（`type` 必填、r2v↔i2v 参数表）[`docs/video-shape-contract.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/video-shape-contract.md) · **视频超分** [`docs/video-upscale.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/video-upscale.md) · **视频重生成**（Open-H3，2K/1080p）[`docs/video-regenerate.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/video-regenerate.md) · **声音一致性**（参考音频机制 / 试镜流水线 / 路线图）[`docs/h3-voice-consistency-plan.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/h3-voice-consistency-plan.md) · [`docs/research/audition-voice-pipeline.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/research/audition-voice-pipeline.md) · [`docs/research/audio-capability-roadmap.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/research/audio-capability-roadmap.md) · **短剧系列化** [`docs/short-drama-series-integration-research.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/short-drama-series-integration-research.md) · 渠道交付 [`docs/channel-delivery.md`](https://github.com/fengyungithub/dsh-short-video-studio/blob/main/docs/channel-delivery.md)。
