# dramaclaw × 本插件：管线级对标调研（附 fl2v 主线路与空间一致性结论）

> **性质**：调研报告，不是插件契约。文中的模型名 / 工作流 id 只作证据，**不得写进 skill 流程、prompt 模板或工具契约**。
> **对象 A**：`/Users/seiue/Workspace/dramaclaw`（DramaClaw / SuperTale CE，Elastic-2.0，本地检出）
> **对象 B**：本仓库 `dsh-short-video-studio`（DSH 插件，Apache-2.0）
> **方法**：两边源码逐文件阅读 + 既有内部调研/实验记录交叉引用。dramaclaw 侧**没有跑起来**，所有「它怎么做」都来自代码与仓库文档；所有「它更好」都是机制推断，不是实测对比。
> **日期**：2026-11-21
> **与既有文档的关系**：白模内部实现（DSL/编译器/软光栅）已有一份很深的调研——[dramaclaw-3d-previz.md](./dramaclaw-3d-previz.md)。本文**不再重复**那部分，只做**管线级**对标，并回答两个具体问题：① 要不要把 fl2v 升为主线路；② 空间一致性该走哪条路。
> **引用写法**：dramaclaw 的行号相对其仓库根；本仓库文档用相对链接。

---

## 0. 结论速览

| # | 问题 | 结论 | 依据 |
|---|---|---|---|
| 1 | 两边是不是同类产品？ | **不是同一个东西，但解同一类问题**。dramaclaw 是完整剧集生产线（图像优先：草图→首帧→视频，TTS 配音，服务端队列，~80 万行）；本插件是模型无关的**单次生成 + 门**的轻量工作台（视频优先：参考绑定直出原生 AV 视频，~2 万行）。 | §1 |
| 2 | 要不要把 fl2v 升为**全片主线路**？ | **不建议**。fl2v 解决的是「接缝落点」，不是「空间一致」也不是「身份/声线」。把它当主线会同时丢掉声线锚定、参考图身份绑定，并与现有链式续接语义冲突（链式里首帧被钉住覆盖）。 | §3 |
| 3 | 那 fl2v 该放在哪？ | 作为**边界锚定层**：跨场景转场（已在用）、同场景硬切/时间跳、链不可用时的降级。并且**前置条件是「关键帧层」**——没有可校验的两端帧，fl2v 只是换了个形状的空话。 | §3.5 |
| 4 | 有没有比「换形状」更好的路？ | 有：给 **r2v 加锚帧注入点**（官方 Multiframe Reference / Add Guide 形态），保持参考绑定 + 声线 + 链式，同时拿到「端点锁定」。fl2v 退为兜底。 | §3.6 |
| 5 | 空间一致性靠什么？ | **只能靠「一套共享几何」**（机制 A/B）。fl2v、续接、参考图都只是 C。dramaclaw 的答案不是 fl2v，而是 `空间契约 + 360/3DGS 世界 + 每镜控制帧 + 草图作为构图真相 + VLM 审核` 五层。 | §4.1–§4.2 |
| 6 | 我们最该补的四件事 | ① 方向排他锁 / 重叠合并锁 / 推断区声明（纯文本 + 门，0 新模型）② 几何自洽检查（我们有真 3D，可以比他们的投影对账更强）③ **硬条件通道**（现在 `ref_videos` 是软参考）④ 场景几何资产化。 | §4.5–§4.6 |
| 7 | 最值钱的一个借鉴点 | **「关键帧层」不是 fl2v 的附属品，而是「最便宜的失败预检点」**。我们本地一镜 124 帧要 166–396s（balanced/quality），他们走外部 API 快模、单镜 3–5s——所以关键帧预检对我们的 ROI 更高。 | §5-A1 |
| 8 | 哪些绝不搬 | 整套 in-browser previz 编辑器（2.9 万行 + Elastic-2.0）、TTS 外挂配音架构、服务端多租户/计费、散文 Recipe 复制链。 | §6 |

---

## 1. 两个系统是什么

| | dramaclaw | 本插件 |
|---|---|---|
| 形态 | 自托管 Web 产品（画布 + 内置 agent + 剧集流水线） | DSH 插件（画布视图 + canvas 工具 + 自带 skill） |
| 后端 | Python / FastAPI / `task_backend` 任务队列 / SQLite + 图库 | ComfyUI 本地服务（能力注册表解析实现） |
| 前端 | React + PlayCanvas（3DGS 世界）+ three.js（预演台） | 画布 Web 视图（React）+ 侧栏 |
| 规模 | `src/novelvideo` **499 个 py / 25.4 万行**；`frontend/src` **2142 个 ts(x) / 54.4 万行**；**496 个测试文件** | `lib/*.js` **1.6 万行**；`skills/**/SKILL.md` **4147 行**；127 个脚本；81 份 workflow 清单 |
| 许可 | **Elastic-2.0**（源码可得，非 OSI；不得用于提供竞争性托管服务） | **Apache-2.0** |
| 核心链路 | 摄入 → 角色/身份 → 剧本 beats → 场景/道具 → **草图 → 首帧** → 配音 → 单 beat 视频 → 合成 | 简报 → 大纲 → 卡 → **七列镜头表 → 分镜** → 逐镜视频（原生 AV）→ 拼接 → 精修 |
| 谁做决策 | 内置 agent 调 HTTP API；大量 LLM 审核 agent 打分 | DSH agent 调画布工具；**代码门**（批准账本 / 表一致性 / 逐镜自检）+ 人工选项卡 |
| 模型耦合 | 媒体模型目录 + NewAPI 映射；skill 只声明能力需求 | capability + tier 注册表；skill **不写模型名** |

**规模差 40 倍的原因不是我们做得少，而是取舍不同**：他们买「图像优先 + 服务端队列 + 审核 agent 全家桶」，我们买「原生音视频 + 代码门 + 模型无关」。这个取舍决定了后面每一条结论。

---

## 2. 管线结构对比：真相源在哪一层

### 2.1 两条链的形状

```text
dramaclaw（图像优先）
文稿 → 摄入/结构化 → 角色 & 身份(identity = 角色×着装状态) → 剧本 beats
     → 场景/道具 → 草图(grid，身份色编码) → 首帧(render)
     → TTS 配音 → 单 beat 视频(first_frame i2v，可选 keyframe=fl2v)
     → ffmpeg 合成(clip + 独立音轨 + 可选字幕) → 成片

本插件（视频优先）
简报 → 大纲 → 角色/场景/道具卡 → 七列镜头表(+space 词典/地理卡)
     → 分镜(文本/铅笔/白模) → 逐镜视频(r2v 参考绑定 + continuity_from 链式续接，原生 AV)
     → 门 3 逐镜自检 → 拼接 → 精修/补帧 → 交付
```

### 2.2 逐阶段对照

| 阶段 | dramaclaw | 本插件 | 差异意味着什么 |
|---|---|---|---|
| 剧本结构 | beats 落 SQLite，`visual_description` / `video_prompt` / `keyframe_prompt` / `video_mode` 都是**逐 beat 可编辑字段**（`.hermes/skills/dramaclaw/references/editable-fields.md:89-110`） | 七列镜头表（画布 table 节点）+ 表头 `space:` 词典 | 他们的真相源是**数据库行**，我们的是**表 + 门**。我们是「规划期严格、生成期自由」，他们是「每镜字段可单独重跑」 |
| 图像层 | **强制**：每题必出草图、首帧（`playbooks/episode.md:78,105`） | **无关键帧层**（只有卡、可选铅笔图、可选白模） | 他们每一步都有廉价中间产物可审；我们直接烧视频 |
| 音频 | TTS 配音独立生成，再 `ffmpeg` 把音轨铺到视频上（`task_backend/runners/video.py:462-540`，`-map 0:v -map 1:a` + `apad`） | **H3 原生 AV**：口型、音效、BGM、烧录字幕同一次生成 | 他们可控（台词/时长/音色可单独重做），我们一致（真口型 + 原生字幕），但**声线跨镜只能靠参考音频** |
| 连续性 | ① 尾帧自动承接（下一镜首帧 = 上一镜尾帧，prompt 注入 `[FMV自动承接]` + `@图片N`）② 可选 fl2v | ① `continuity_from` 链式续接（latent 钉住 22 帧 + 1s 音频）② `first_frame_node` 首帧串联 ③ 转场镜双端锚定 | 我们的接缝强一个量级（实测接缝差 5.9/255 vs 不续接 67/255），他们的分支/复用更灵活 |
| 质量门 | VLM 审核 agent（首帧 vs 草图 / 跨 beat 一致性 / 连贯性 / 草图视觉门）+ 失败模式注册表 + 收敛轮次 | 代码门（批准账本、镜头表一致性、逐镜自检 verdict）+ agent 看图 | 他们是**自动打分**，我们是**结构化留痕**。两者互补，不互斥 |
| 失败恢复 | 任务队列 + `pipeline/status.next_step` + 断点续跑 | agent 会话内串行 + 失败阶梯 + 画布产物为记忆 | 他们能「无人值守跑一夜」，我们每轮要人/agent 在场 |
| 成本模型 | 单 beat 3–5s、720×1280；图像 1 张 + 视频 1 条 | 单镜 124 帧、832/1344；**视频 24.6s / 166s / 396s**（fast/balanced/quality） | **视频成本差一个量级** ⇒ 我们做「预检层」的性价比更高 |

### 2.3 三个可以直接下判断的地方

1. **他们的「图像优先」是被成本结构逼出来的合理选择**：走外部 API 快模、单镜 3–5s，多付一张图换「首帧可审」非常划算。我们反过来——本地一镜 166–396s，所以**任何能在视频前发现问题的中间产物都值得**。这条直接支撑 §5-A1（关键帧层）。
2. **他们的连续性方案不如我们硬**：`continuous-shot-generation.md:17` 自己承认「多图参考模式下…无法保证生成画面严格等于输入帧」。我们的链式续接是 latent 级钉住 + 音频续接，机制上更强（[shot-chain-continuity.md](../shot-chain-continuity.md)）。
3. **他们的空间一致性方案比我们完整**：五层结构（契约 → 全景 → 3D 世界 → 控制帧 → 审核），我们目前是「地理卡 + 门 + 软参考」。这是本文第 4 节的主战场。

---

## 3. 专题一：fl2v 该不该做主线

### 3.1 先把五个东西分开（混着谈必然得出错结论）

| 形状 | 锁什么 | 不锁什么 | 本插件工具面 |
|---|---|---|---|
| **r2v**（Ref2VA） | 身份 / 环境 / **音色**（`audio_ref_nodes`） | 任何一帧的像素构图 | ✅ 主线 |
| **i2v 首帧**（I2VA） | 第 0 帧构图 | 身份（除首帧像素里有的）、音色 | ✅ 转场 / 锚定重渲 |
| **fl2v**（首+末） | 两端构图 | 身份、音色、中间怎么走 | ✅ 转场镜 / 锚点重渲 |
| **链式续接**（`continuity_from`） | 上一镜末 ≈22 帧画面 + 1s 音频（采样期钉住，交付裁掉） | 本镜 **第 0 帧构图**（交付头是新构图） | ✅ 同场景主线 |
| **尾帧串联**（上一镜末帧 → `first_frame_node`） | 首帧像素 ≈ 上一镜末帧 | 身份（除帧内）、音色 | ✅ 仅品牌片 / 兜底 |

> 关键事实：**fl2v 和「链式续接」不是叠加关系，而是部分互斥**。链式实现里 `first_frame_node` 会被钉住的 head 覆盖（`CHANGELOG.md:716`；图里 `MiniMaxH3MotionContext` 在条件节点之后接管前 22 帧）。所以「fl2v + 续接」实际退化成「**L2V**（只锚末帧）」——这正是我们现在转场镜的做法（`锚定 S0x↔S0y`）。

### 3.2 dramaclaw 实际怎么用 fl2v：**它不是主线**

证据链（都可复核）：

1. **形状枚举**：`Seedance2I2VMode` 有 `text_to_video` / `first_frame` / `first_last_frame` / `multimodal_reference` 四态（`src/novelvideo/seedance2_i2v/models.py:17-21`）。
2. **逐 beat 可编辑**：`video_mode` ∈ `first_frame|keyframe`，DB 默认 **`first_frame`**（`src/novelvideo/models.py:1441`，`sqlite_store.py:234`）。
3. **`keyframe` 会被强制改写成 fl2v**（`seedance2_i2v/pipeline.py:267-268`），于是「keyframe 模式」= fl2v 的别名。
4. **fl2v 的末帧取自下一 beat 的首帧**（`seedance2_i2v/assets.py:964-990`）：`last_frame = paths.frame(next_beat)`。即「用下一个镜头自己的关键帧当本镜落点」，从根上保证**镜头边界对齐**。
5. **有专门的首尾帧提示词 agent**：`keyframe_prompt_builder.py:1-5,21` — "You craft 5-second transitions between two keyframes… describe the *journey* between frames"。
6. **但生产主线的默认决策是「每题都用 first_frame」**：`agents/global_video_optimizer.py:48` 明确写 *"Use `first_frame` mode for every Beat"*；逐集 playbook 的 Step 13 是「首帧生成」、Step 15 是「单 beat 视频」（`playbooks/episode.md:78,105`）。
7. **另一条连续性靠「尾帧承接」而不是 fl2v**：`docs/zh/continuous-shot-generation.md` 一整套规则（自动承接 / 多上游选来源 / 同版本帧去重 / `keyframeSlot: first`），并**如实写明局限**：多图参考模式下首帧只是「开场参考」，不保证等于输入帧。

**结论**：一个已经量产过剧集的成熟产线，**主线是「1 张关键帧 + i2v」，连续性靠尾帧承接，fl2v 是可选第二模式**。它没有把 fl2v 当主线路——这是本文最重要的一条外部证据。

### 3.3 我们的现状（及为什么当前选择是对的）

- 主线：`type='r2v'` + `ref_nodes=[角色卡, 场景卡]` + `continuity_from`（同场景后续镜）+ `audio_ref_nodes`（对白镜声线）。
- i2v 只出现在两处：**跨场景转场镜**（双端锚定）、**锚点式重渲**。
- 形状互斥是**代码强制**的：`r2v` 传首/末帧直接报错，`i2v` 传 `ref_nodes` 直接报错（`lib/index.js:2060-2110`）。
- 参考音频**只支持 `video.reference2video`**：`lib/index.js:3627` 抛 `audio-ref-shape`。

这几条不是随手定的，是「身份 / 声线必须由参考绑定保证」的必然结果。

### 3.4 决策矩阵

| 维度 | r2v 独立 | **r2v + 链式（现状主线）** | i2v 首帧 | **fl2v** | fl2v + 链式 | r2v + 锚帧（建议实验） |
|---|---|---|---|---|---|---|
| 身份锚定 | ✅ 卡 | ✅ 卡 | ⚠️ 仅首帧像素 | ⚠️ 仅两端像素 | ⚠️ 仅末帧像素（首帧被覆盖） | ✅ 卡 |
| 声线锚定 | ✅ `audio_ref` | ✅ | ❌ 无注入点 | ❌ 无注入点 | ❌ | ✅ |
| 接缝（画面） | ❌ | ✅ 5.9/255 | ⚠️ 取决于首帧质量 | ⚠️ 边界对齐、中间自走 | ✅ 但首帧失效 | ✅ 链式 + 端点 |
| 音频连续 | ❌ | ✅ 1s 继承 | ❌ | ❌ | ✅ | ✅ |
| 每镜额外成本 | 0 | 0（多采 22 帧，噪声内） | +1 图 | **+1 图（且需 N+1 张）** | +1 图 | +1 图 |
| 上游重渲代价 | 低 | **高（下游顺次重渲）** | 低 | 中（只依赖两张图） | 高 | 中 |
| 分支 / 多版本 | ✅ | ❌ 线性链 | ✅ | ✅ | ❌ | ✅ |
| 跨场景 | ✅ | ❌（禁止） | ✅（但拖环境） | ✅ 转场专用 | ❌ | ✅ |
| 与现有门兼容 | ✅ | ✅ | ✅ | ✅ | ✅ | 需新增能力 |

### 3.5 结论：**不做全片主线，做「边界锚定层」**

四条硬理由：

1. **fl2v 不解决空间一致性**。它锁的是「这一镜头尾两帧长什么样」，不锁「墙在哪面墙、窗是不是同一扇」。把 fl2v 当空间方案是**类别错误**（与我们 [spatial-consistency-research.md](../spatial-consistency-research.md) §1 同源）。
2. **它和链式续接部分冲突**。链式里首帧被 head 覆盖 ⇒ fl2v 在链上只能当 L2V 用。要「真 fl2v + 连续」，必须放弃链式，退回「每镜独立 + 图像锚点」——那是**另一种架构**，不是加一个参数。
3. **它砍掉声线锚定**。`audio_ref_nodes` 只在 r2v 生效。对白密集短剧里，「每镜各自掷一个音色」是硬伤，而 H3 的跨调用音色一致性**官方没有机制**（[h3-audio-consistency.md](./h3-audio-consistency.md) §0 的 C 项）。
4. **它砍掉参考图身份绑定**。`i2v` 没有 `ref_nodes` 注入点，身份只能从关键帧像素继承 ⇒ 必须先有「关键帧层」，且关键帧要靠 i2i 从角色卡派生 ⇒ **整条身份链要重做**。这不是「换个形状」，是「换条产线」。

**但要承认 fl2v 值得存在的三个位置**（现状只用了第一个）：

- 跨场景转场镜（已在用，`锚定 S0x↔S0y`）；
- **同场景硬切 / 时间跳 / 视角重置**：现在这类镜是纯 r2v 独立生成，两端都不锚，边界靠自检兜；改成 fl2v 双端锚定可以**把「边界对齐」从事后检查变成事前条件**；
- **链式不可用时的降级**：上游重渲导致链断裂、或某档实现不支持 chain 时，fl2v 是唯一还能保住边界的形状。

### 3.6 更好的路：先给 r2v 加「锚帧」注入点

我们自己的调研已经把这条路写清楚了（[ref2va-shot-continuity-research.md](../ref2va-shot-continuity-research.md) §0/§1.3）：官方模板 **MiniMax H3 Multiframe Reference = `ReferenceToVideo` + 链式 `Add Guide`**，定位就是「视频续写与多镜头场景」。它给画面锚点，代价是**不续接音频**（guide audio 只能从锚点向前铺）。

所以最优解不是「把 fl2v 变主线」，而是：

```text
主线保持 r2v（身份 + 声线 + 链式）
  └─ 新增可选注入：锚帧（首/末）      ← 拿到 fl2v 的端点能力
       ├─ 与 continuity_from 二选一（同一实现内互斥，语义不同）
       └─ 不可用时退回 type='i2v' + fl2v（现状形状）
```

好处：不打断身份链、不丢声线、不打断链式；fl2v 从「主线路」降级为「同一主线上的一个条件」。代价：要新增/改一份清单 + 一个注入点 + 门的语义（表「续接」列要增加一个取值，或复用 `硬切` + 锚帧说明）。

### 3.7 若坚持 fl2v 主线：必须先补的六件事

1. **关键帧层**：每镜（至少每个镜边界）产出可审的首/末帧，且由 i2i 从角色卡派生；进 `ref_nodes` 的零文字/单视图规则照样适用。
2. **声线方案改写**：要么给 i2v 加音频注入点（依赖实现能力），要么接受「文本音色 + 每镜 TTS 随机」并要求人工听核。
3. **链式语义重写**：明确「fl2v 链」= 每镜独立 + 图像锚点，`continuity_from` 要么禁用、要么只保留 L2V 语义。
4. **镜头表门重写**：`续接` 列四取值不够，需要区分「链式接」「图像锚」「硬切」「起链」；`length/24` 容差、转场镜定义都要跟着改。
5. **成本模型重算**：每镜 +1 图 × N+1 边界 + 人工审关键帧的时间；省下的是废片率——**必须先量出废片率**（§7 E1）。
6. **放弃「上游重渲只影响下游一镜」的优势**：图像锚点链断开的代价比 latent 链低，但身份漂移的代价比链式高——两笔账要分开算。

### 3.8 一句话版本

> **fl2v 是「接缝工具」，不是「主线路」也不是「空间方案」。** 我们的主线（r2v + 链式 + 原生 AV）在身份、声线、接缝、音频连续四项上都更强；fl2v 应该被收进**边界锚定层**，并且它值不值得存在，取决于我们愿不愿意补「关键帧层」——而关键帧层的价值**与 fl2v 无关**（它是最便宜的失败预检点）。

---

## 4. 专题二：空间一致性怎么解决

### 4.1 三条机制，先对齐认知

沿用 [spatial-consistency-research.md](../spatial-consistency-research.md) §1 的分类：

| 机制 | 一致性来源 | 能不能装下「墙的分配」 |
|---|---|---|
| **A 一套几何多次采样** | 3D 资产（结构性） | ✅ |
| **B 每镜用同一套几何做条件** | 3D 资产 + 生成器遵从度（有界、可量） | ✅ |
| **C 参考图 / 链式 latent / 文字** | prompt（启发式） | ❌ |

**fl2v / 续接 / 参考图全部属于 C。** 这就是「为什么 fl2v 主线解决不了空间一致性」的机制级回答。

### 4.2 dramaclaw 的答案：五层空间栈

他们不是靠一个技巧，而是五层叠起来（这是本文最值得精读的部分）：

**L1 · 场景空间契约（结构化真相源）** — `director_world/scene_spatial_contract.py`

- 输入：`master.png` + `reverse_master.png`（**同一场景的正反两张图**，不是一个角度的多张卡）；
- 视觉模型输出契约 JSON（schema `scene_spatial_contract_v8_topology_only_locks`，`:33`）：`walls`（front/back/left/right + `must_preserve` + `panorama_position`）、`overlap_merge_locks`、`direction_exclusion_locks`、`coverage_gaps` / `inferred_fill`；
- 生成提示词把契约变成**硬约束清单**（`synthesize_prompt_insert()`，`:902-960`）：
  - `SAFE-SEAM ORIENTATION LOCK`：pano x=0/100 是左侧接缝，master 正面中心 = x=25%，右侧接合 = x=50%，reverse 背面中心 = x=75%；
  - `FRONT/BACK DIRECTION LOCK`：只在前面的物件**必须**留在 x=25%，不能漂到 50% 的侧接合；
  - `SHARED OVERLAP LOCK`：正反两张图都拍到的同一个物理锚点，**渲染成一件**，绝不复制；
  - `DIRECTION EXCLUSION LOCKS`：`required_direction` + `must_not_appear_in` + 理由；
  - `COVERAGE GAPS`：没拍到的区域**显式声明为「推断区」**，规则是「只延续墙/地/顶的朴素材质」。

> **这一层能直接抄（思路，不是代码）**：它把我们「地理卡」里缺的三件事补上了——**方向排他**、**重叠合并**、**推断区**。我们的地理门只查「地标在不在卡里」，查不到「这个地标是不是漂到别的墙上去了」。

**L2 · 360 全景 / 立方体视图（可复用的环境资产）** — `director_world/scene_360_builder.py`、`utils/asset_resolver.py:58-63`

- 契约 → 一张 360 全景 → 切 `front/right/back/left` 四张立方体面；
- 四张面作为「**次级环境修复参考**」按镜头朝向选用（`asset_resolver.py:271-292`，文本明写 "Secondary environment repair reference only; do not override the 3GS Director Render camera"）。

**L3 · 3D 世界 → 每镜控制帧（机制 B 的执行通道）** — `director_world/control_frame_*.py`

- PlayCanvas 里 3DGS 世界 + actor/prop 标记，每 beat 导出四张图层：`env_only.png` / `actor_overlay_black.png` / `actor_mask.png` / `combined.png`（`control_frame_compose.py:1-20`）；
- `control_frame_to_sketch.py:1-10` 把它桥成生产草图：**下游只消费 `sketches/beat_MM.png`，不消费裸 3D 截图**；
- 图像级条件（i2i 控制）而不是「把灰盒帧当首帧」——这正好避开我们踩过的坑（[blockout-3d SKILL:307](../../skills/blockout-3d/SKILL.md)「白模帧不要当 i2v 首帧」）。

**L4 · 草图 = 构图唯一真相（优先级裁决）** — `generators/prompt_builder.py:1846-1874`

三层引用各管一段，冲突时**明确裁决**：

- 草图：`COMPOSITION HIERARCHY: The sketch's spatial layout is the ABSOLUTE GROUND TRUTH`（`:1873`）；
- 场景锚图：只给「建筑 / 材质 / 陈设 / 主道具 / 地点身份 / 氛围」，**不定义时间光、不覆盖构图/机位/景深/人物位置**（`:1846`）；
- 3DGS 粗糙环境：只当材质与机位参考，且必须**清理 splat 噪声**（`:1857`）。

**L5 · 审核层（把空间问题变成可判定的失败码）** — `verification/failure_registry.py`

注册表条目含 `detection` / `prevention_rule` / `correction_template` / `negative_prompt_clause`，并且分层（generator / correction / director）。与空间直接相关的三条：

| code | 查什么 | 我们的对应能力 |
|---|---|---|
| `cross_beat_blocking_drift`（`:216`） | 同场景座位/桌位/前后景/机位轴是否翻 | 部分（step 5.5 第 4/6 项） |
| `scene_anchor_drift`（`:240`） | 是否无理由翻 180° 轴线 | ❌ 无 |
| `shot_scale_angle_mismatch`（`:261`） | 按 180° 线与景别，某些角色**本不该在画内** | ❌ 无 |

审核执行者是 VLM，且**带空间契约当上下文**（`sketch_visual_gate.py:110-160`），策略是 `unsure → pass`（宁可放过，不误杀）。

**L1' · 冷启动：参考图 → 白模 DSL**（`director_world/blockout/*`）——已有专文 [dramaclaw-3d-previz.md](./dramaclaw-3d-previz.md)，本文不重复。只记两条可迁移结论：**「让模型写程序、后端确定性编译 + 带行号错误重试」**、**「`scene.seen` 投影对账（用模型自己写的画面读数反查坐标是否自洽）」**。

### 4.3 我们的空间栈

| 层 | 现状 | 强度 |
|---|---|---|
| 场景文本 | 空间地理卡（墙/开口/地标/区域/轴线/可见清单）+ 镜头表 `space:` 词典 + `人物位置 IN→OUT` 四元组 | 中（可判定，但靠人写） |
| 门 | `geographyGate`（墙位字段齐全 / 地标在可见清单 / 相邻镜墙位互换需写 `HARD CUT — 视角重置`）+ `spaceGate`（同场景接/硬切镜必须给 `checks.space` + 成对抽帧） | 中（**查声明，不查几何**） |
| 3D | `blockout3d`（Topview：地理卡 3D 蓝图 → 场景 → 相机 bake → 代表帧 + 每镜白模视频 + 场景指纹 + evaluate/inspect） | 高（真 3D、真机位、可测） |
| 条件 | 白模视频进 `ref_video_nodes`（Ref2VA 软参考，`<Video 1>` + Reference lock） | **低-中（软约束，latent 每步重算）** |
| 对账 | 门 3 跨镜空间对账（六问 + 三态 + `UNEVIDENCED`）+ 抽帧成对比较 | 中 |

**结构性缺口只有一个**：我们有真 3D（比他们的 pano 近似更强），但**通往生成器的通道是软的**。他们用的是「图像级控制帧」（i2i），强度介于「软视频参考」和「硬 ControlNet」之间；我们的内部调研已经验证了硬通道（H3 Fun-ControlNet，depth 优于 canny，strength 0.6–0.8，**不要叠场景卡**），但**插件还没有 `control_video` 入参**（[agent-previs-director-plan.md](../agent-previs-director-plan.md) §0 结论 8）。

### 4.4 逐项对照

| 维度 | dramaclaw | 本插件 | 谁强 |
|---|---|---|---|
| 场景真相源 | 双图 → 结构化契约（含锁/缺口） | 人手写地理卡 | **他们**（可推导、有排他锁） |
| 多角度环境资产 | 360 全景 → 4 面 → 每镜按朝向取 | 3D 白模 → 每镜视频 | 平（我们是真几何，他们是廉价覆盖） |
| 几何条件通道 | 3D 控制帧 → i2i（图像级） | 白模视频 → `ref_videos`（软） | **他们** |
| 硬控制通道 | 未使用（走图像条件，管线不发视频 ControlNet） | 已验证未接入（Fun-ControlNet） | 我们（有路，未通） |
| 构图优先级裁决 | 明写「草图=绝对真相，锚图只给材质」 | 有 Reference lock，缺冲突裁决表 | **他们**（写得死） |
| 轴线 / 180° 规则 | 失败码 + 负向条款 | 只在地理门里查「墙位互换要写 HARD CUT」 | **他们** |
| 人物层级/站位跨镜对账 | 靠 VLM + 失败码 | **`IN→OUT` 四元组 + spaceGate 成对抽帧** | **我们**（更结构化） |
| 几何自洽检查 | `scene.seen` 投影对账 + `inspect views` | `inspect views` 有，但规则化不足 | 平 |
| 全流程可判定 | VLM 打分（不可复现） | 代码门（可复现） | **我们** |
| 成本 | 双图 + 全景 + 3DGS + 控制帧，人工重 | 白模可选，纯文本默认 | **我们** |

### 4.5 我们真正缺的四件事

**① 三类「锁」+ 推断区（P0，纯文本 + 门，0 新模型）**

把地理卡从「清单」升级成「契约」：

```text
- 方向排他：`stone-window` → 只能出现在 N 壁与「北壁卡」；不得出现在 S 壁/侧接合
- 重叠合并：`newel` 在「主卡」与「北壁卡」都可见 → 同一物理件，渲一次，不做两份
- 推断区：S 侧未拍 → 只延续墙/地朴素材质，禁止新增门/窗/招牌
- 接缝规则（若将来做 360/反打卡）：接缝位置放低细节侧墙，正/背中心不得落在接缝
```

落点：`geographyGate` 增加三个字段校验（`must_not_appear_in` / `shared_overlap` / `inferred_zones`），仍默认关、不动历史项目。

**② 几何自洽检查（P0.5，脚本级）**

我们比他们更有条件：Topview 能渲、能 `inspect views`。补一条他们那套「投影对账」的等价物：

> 把地理卡里的地标按镜头机位投影回画面，与「参考锚点」里写的相对位置（地标在画面哪一侧、占比多少）比对；偏差超阈值 = 计划自相矛盾，**渲前**就报。

这比他们的 `scene.seen` 更硬（我们有真相机参数），且能直接接进门 3 的 `checks.space` 留痕。

**③ 硬条件通道（P1，新 capability）**

两条路，按成本排序：

- **P1-a 关键帧 i2i（推荐先做）**：白模帧（clean plate，无文字/无灰盒质感）→ `image.image2image` 生成「本镜首帧」→ 再进 i2v/或作为人工审核点。不需要新控制权重，复用现有能力，**同时把「关键帧层」建起来**。风险：灰盒质感被继承（用 i2i 而不是首帧、prompt 声明只取几何）。
- **P1-b 控制视频（`video.control2video`）**：白模视频 → depth/canny → Fun-ControlNet。已实测可行（[spatial-consistency-research.md](../spatial-consistency-research.md) §3.2.2–§3.2.5），但要新清单 + 新工具入参 + 强度/时段调参，且 strength>1 无效、叠场景卡会出红线/副本。

**④ 场景几何资产化（P2）**

他们每个场景目录就是「一个世界」：3DGS/360/控制帧都在场景名下，跨集复用。我们的白模现在是工程目录产物（`.tmp`/`blockout/`），**未资产化**。补：场景几何入库（蓝图 + 指纹 + 代表帧 + 机位表），跨集复用同一 `sceneSequence`。

### 4.6 推荐路线（与既有计划对齐后的升级版）

| 阶段 | 动作 | 改动面 | 验收 |
|---|---|---|---|
| **P0 本周** | 地理卡三类锁 + 推断区；`geographyGate` 校验扩三项；镜头表 `参考锚点` 增「不可见地标」子字段 | skill 文案 + 一个门 | 用 [spatial-geography-audit](../spatial-consistency-research.md) 同款脚本跑 3 镜，能把「窗漂到侧墙」判成 fail |
| **P0.5 本周** | 投影对账脚本（地标按机位投影 vs 参考锚点声明） | 1 个脚本 + blockout-3d 一节 | 人为写错一个地标位置 → 脚本报出，且不误报正确项 |
| **P1 2–4 周** | 关键帧层（白模帧 → i2i 首帧）+ 关键帧审核点 | 新流程步骤（可选）+ 无新 capability | 3 镜 A/B：有/无关键帧预检，废片率与总耗时 |
| **P1.5** | `video.control2video`（depth 优先，strength 0.6–0.8） | 新清单 + 工具入参 + 门 | 同一白模 3 镜，墙/窗/矮墙一致；Canny/depth IoU 或墙位检查 |
| **P2** | 场景几何资产化 + 反打卡（master/reverse 成对制度） | 画布资产 + 卡规则 | 同一场两集复用，几何指纹一致 |
| **P3 观察** | 原生多镜单次生成（H3 `[Shot N]` 一次 4–15s 出 2–3 镜） | 大改，暂不做 | 只在同一场对白连镜上试一条 |

### 4.7 为什么**不**照搬他们的 360 / 3DGS / PlayCanvas

- **许可**：Elastic-2.0，代码不能进 Apache-2.0 仓库；思路可以。
- **成本**：他们的 3DGS 世界需要一个生成出来的真实感环境 + PlayCanvas 运行时；我们 Topview 已经是「真 3D + 真机位 + 数值检查」，不需要再引一套。
- **他们的 360 只做「廉价覆盖」**：`asset_resolver` 自己标注为 "secondary environment repair reference"；核心条件仍来自 control frame。
- **但要借的**：**双图契约（master + reverse）**。这解决我们「一个场景只能有一张 master、换个角度就变成第二个房间」的死结——合法地允许**一对**正反卡，并靠「重叠合并锁 + 方向排他锁」保证它们是同一个房间。

---

## 5. 其他可借鉴点（按性价比排序）

> 评分：收益 × 确定性 ÷ 成本。全部按「本插件是否能在不引新模型的前提下落地」筛过。

### A. P0（改文案/门/脚本即可）

| # | 借鉴点 | 他们的做法与证据 | 我们的落点 | 收益 |
|---|---|---|---|---|
| A1 | **关键帧作为失败预检点** | 每题必出草图 + 首帧，且首帧有 VLM 质检（`verification/frame_verifier.py`） | 对高成本镜（群戏/多主体/转场/hero 镜）先出首帧图核对；**不要求全片** | 视频 166–396s/镜，预检 ROI 比他们更高 |
| A2 | **方向排他 / 重叠合并 / 推断区三锁** | `scene_spatial_contract.py:902-960` | 地理卡 + `geographyGate` | 把「窗跑墙」变成渲前 fail |
| A3 | **构图优先级裁决表** | `prompt_builder.py:1873`（草图=绝对真相；锚图只给材质/氛围/身份） | prompt 组装节的「参考优先级」一段：白模/分镜 → 构图；场景卡 → 材质/地点；角色卡 → 身份。冲突时按此裁决 | 直击我们「参考图污染」与「场景卡改写构图」两类失败 |
| A4 | **失败码注册表** | `failure_registry.py` 四段式（检测/预防/纠正/负向），分层，带版本 | 把「实测铁律」变成带 code 的清单；自检 `notes` 里写 `codes=scene_anchor_drift,…` | 让「哪类错误反复出现」可统计 → 才能改门 |
| A5 | **抽帧去重（源版本 + 帧位）** | `continuous-shot-generation.md`：同源同帧位只产一张派生图，并发共享 | `extract_frame` 节点按 `(videoNode, version, frameIndex)` 复用 | 画布噪声、重复上传、上下文膨胀 |
| A6 | **「每轮一个写任务」的成本纪律** | `playbooks/episode.md` 反复强调「本轮最多启动一个写任务，启动后收口」 | 逐镜生成里本来就串行；把「一镜一提交、渲完即自检」写成硬约束 | 防 agent 一次性排 10 镜后无法纠偏 |
| A7 | **身份 = 角色 × 着装状态的文本锁** | `appearance_details` 必须具体到「颜色+款式+材质」（`playbooks/episode.md:43`） | 角色卡元数据补一段 `appearance_lock`（颜色/款式/材质），进 prompt | 我们有多状态卡，但缺「文字锚」兜底 |

### B. P1（要动工具/能力）

| # | 借鉴点 | 证据 | 落点 | 风险 |
|---|---|---|---|---|
| B1 | **r2v 锚帧注入点**（Multiframe Reference / Add Guide） | [ref2va-shot-continuity-research.md](../ref2va-shot-continuity-research.md) §1.3 | 新清单 + `anchor_frame_nodes` 入参，链式二选一 | 不续接音频；需 ComfyUI 核版本 |
| B2 | **收敛日志 / 重试预算** | `verification/convergence_log.py`（round / residual / fixed / new_failures + trend） | 每镜重试记一轮（画布文本或 JSON 节点），连续失败自动停 | 低（纯记账） |
| B3 | **能力声明进清单**（形状集 / 是否支持 audio-ref / 是否支持 chain / maxRefs） | 他们用 `REFERENCE_CAPS_BY_MODE` 在系统层声明模型能力，skill 不写数值 | `manifest.caps` 显式化；工具报错信息从清单读 | 低；但会让「形状禁传」从硬编码变数据驱动 |
| B4 | **硬几何条件通道** | [agent-previs-director-plan.md](../agent-previs-director-plan.md) §0 | `video.control2video` | 中（强度调参、风格被压） |
| B5 | **场景几何资产化** | `director_worlds/<scene>/v1/` 按场景组织 | 资产库补 `scene-geometry` 类型 | 中 |

### C. P2（观察，不投入）

- **原生多镜单次生成**：H3 官方推荐多镜写进一个 prompt（`[Shot N]`），一次 4–15s。理论上能给出「比链式更强的原生连续」。但它会打穿我们「一镜一产物 + 逐镜门」的整个结构，先把链式 + 控制帧路线走完再说。
- **3D 重建当量尺**（DA3/MoGe）：从生成帧重建会「错得很一致」，适合做「隐含位姿 vs 计划位姿」的验证，不适合当作者。我们已有 `inspect views`，优先级低。

---

## 6. 明确不搬（以及为什么）

| 不搬 | 理由 |
|---|---|
| 整套 in-browser previz 编辑器 | `frontend/src/features/previz` **103 个源文件 / 2.9 万行 + 105 个测试文件**，Elastic-2.0，是一个独立产品的量级（细节见 [dramaclaw-3d-previz.md](./dramaclaw-3d-previz.md)） |
| TTS 外挂配音 + ffmpeg 混音 | 我们原生 AV 的口型/字幕/BGM 是优势；换成外挂音轨等于放弃口型同步。**但要承认 tradeoff**：他们的台词时长/音色可逐条重做，我们改一句台词要重渲整镜（代价是 166–396s） |
| `multimodal_reference` 作为默认 | 他们新面板默认四模态参考，但我们的实测表明多主体参考图在低采样配置下会出副本/污染（[reference-image-contract.md](../../skills/story-short-generator/references/reference-image-contract.md)）；默认应保守 |
| 服务端任务队列 / 多租户 / 计费 / Celery | 形态不同；我们的「画布即状态 + agent 串行」更轻。可借的是**断点续跑语义**（先做 B2） |
| 散文 Recipe 复制链 | 他们自己的复盘：30 份 Recipe 跨 Skill 复用 0 份，17/30 依赖一个「运行时规格文本节点」中转，**零校验**（`docs/zh/guides/community-skill-recipe-ecosystem-design.md:375-460`）。教训是：**不要让散文节点成为运行时真相源**——我们已经用结构化镜头表 + 门避开了这个坑，别倒回去 |
| 把 skill 写厚来解决一切 | 同上：他们的结论是「Skill 声明观感与边界，模型能力由系统声明，工艺由可复用 Recipe 提供」。我们的对应物是「skill 声明流程与门，能力由注册表声明，prompt 工艺由 h3-prompt-writing / camera-direction 提供」 |

---

## 7. 实验清单（要下结论前必须先跑的）

| ID | 问题 | 设计 | 通过判据 |
|---|---|---|---|
| **E1** | fl2v vs 链式，接缝与身份谁更好？ | 同场景 3 镜 × 2 臂：A 现状（r2v+链式）、B fl2v（每镜两张关键帧）。同 prompt / 同 seed / 同档 | 接缝像素差、身份相似度、音频响度台阶、总耗时、废片率。**同时记录 fl2v 臂的声线漂移**（无 audio_ref） |
| **E2** | 关键帧预检值不值？ | 6 镜：先出首帧 → 人工/agent 判 plan+身份 → 通过才渲视频；对照 6 镜直接渲 | 废片率下降 %、每镜总耗时变化、**被判不通过的首帧里有多少是视频阶段发现不了的** |
| **E3** | r2v + 锚帧（Add Guide）可行吗？ | 单镜：r2v + 首/末锚帧 + 角色卡 + 声线参考 | 端点是否真的落到锚帧（抽帧比对）；音频是否还跟得上；参考是否被稀释 |
| **E4** | 三类空间锁能不能拦住「窗跑墙」？ | 用 [spatial-consistency-research.md](../spatial-consistency-research.md) §3.1 的三卡反例，加锁后重跑地理审计 | 至少 1 条判 fail 且理由正确；正确项不误报 |
| **E5** | 白模 → 关键帧 i2i 的几何保真度 | 同一白模机位，3 种 i2i 强度 × 2 档；抽帧比对地标位置 | 地标位置偏差 ≤ 阈值；无灰盒质感残留；无场景卡污染 |
| **E6** | （观察）原生多镜单次生成 | 同场景 2 镜写入一个 prompt，`length=232` | 镜间是否真切、角色/光是否连续、字幕是否错位；成本 vs 两条链式 |

> 全部实验的固定条件照抄我们既有口径：同 prompt、同 seed、同档、同画幅；结论必须写「样本量 / 是否绑定当前配置 / 未拆开的变量」。

---

## 8. 路线图

**两周内（0 新模型）**
- A2 三类空间锁 + 推断区 → 地理卡 + `geographyGate`
- A3 构图优先级裁决表 → prompt 组装段
- A5 抽帧去重
- E4、E2 实验

**1–2 月**
- 关键帧层（白模帧 → i2i 首帧）→ E5
- `video.control2video`（depth）→ E5 的硬通道对照
- B2 收敛日志；B3 能力声明
- B1 r2v 锚帧注入点 → E3

**观察**
- 场景几何资产化（P2）
- 原生多镜单次生成（E6）

---

## 9. 证据索引

**dramaclaw（行号相对其仓库根）**

- 形状枚举与默认：`src/novelvideo/seedance2_i2v/models.py:17-21,27`；`src/novelvideo/models.py:893,1441`；`src/novelvideo/sqlite_store.py:234`
- fl2v 接线：`seedance2_i2v/pipeline.py:267-268`；`seedance2_i2v/assets.py:943-990`；`seedance2_i2v/prompt.py:492-500`
- fl2v 提示词 agent：`agents/keyframe_prompt_builder.py:1-5,21-60`
- 主线决策：`agents/global_video_optimizer.py:48`；`playbooks/episode.md:78,105`
- 尾帧承接：`docs/zh/continuous-shot-generation.md`（全文）
- 空间契约：`director_world/scene_spatial_contract.py:33,902-960`；`director_world/scene_360_builder.py`；`utils/asset_resolver.py:58-63,271-292`
- 控制帧：`director_world/control_frame_compose.py:1-20`；`director_world/control_frame_to_sketch.py:1-10`
- 构图优先级：`generators/prompt_builder.py:1846-1874`
- 失败注册表：`verification/failure_registry.py:216,240,261`；`verification/sketch_visual_gate.py:1-20,110-160`
- 收敛日志：`verification/convergence_log.py`
- 合成/配音：`task_backend/runners/video.py:462-540`
- Skill 分层复盘：`docs/zh/guides/community-skill-recipe-ecosystem-design.md:86-168,375-460`
- 规模/许可：`pyproject.toml:11`；`LICENSES/Elastic-2.0.txt`

**本仓库**

- 形状与互斥：`lib/index.js:2060-2110`；音频形状限制 `lib/index.js:3627`
- 链式续接：`lib/index.js:3705-3760`；[shot-chain-continuity.md](../shot-chain-continuity.md)；[ref2va-shot-continuity-research.md](../ref2va-shot-continuity-research.md)
- i2v 链式首帧行为：`CHANGELOG.md:716,723`
- 空间调研与实测：[spatial-consistency-research.md](../spatial-consistency-research.md)；[agent-previs-director-plan.md](../agent-previs-director-plan.md)
- 白模能力：[skills/blockout-3d/SKILL.md](../../skills/blockout-3d/SKILL.md)；[dramaclaw-3d-previz.md](./dramaclaw-3d-previz.md)
- 音色一致性：[h3-audio-consistency.md](./h3-audio-consistency.md)
- 参考图形态：[reference-image-contract.md](../../skills/story-short-generator/references/reference-image-contract.md)

---

## 10. 诚实清单：这份报告没验证什么

1. **没有跑 dramaclaw**。所有「它的行为」来自代码与仓库文档；没有一条是我们实测的。
2. **没有两边同素材 A/B**。所以「他们更稳 / 我们更强」都是机制推断。
3. **fl2v 主线的成本数字是估算**（每镜 +1 图），没有跑过全片；E1 会给真数。
4. **「链式里首帧被覆盖」是行为结论**，依据是我们的 CHANGELOG 与 ctx 图接线，不是逐帧实验。
5. **他们的空间栈只读到契约/控制帧/审核三层**；PlayCanvas 与 3DGS 的工程质量没有评估（已有专文覆盖白模部分）。
6. **Elastic-2.0 只影响代码复制**，不影响思路借鉴；但如果将来要复用他们的 DSL/编译器代码，需要单独做许可评估。
7. **我们的项目配置可能已变**：视频耗时、档位映射、清单数量都随配置变化，实验设计里要重取 `comfy_list_workflows`。
