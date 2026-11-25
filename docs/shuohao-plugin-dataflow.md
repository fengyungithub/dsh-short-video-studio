# shuohao 流程在插件上的完整链路：指令、数据、能力发现、人工确认点

> 状态：**流程梳理（调研产出，供审核）**｜日期 2026-11-25
> 配套：[refactor-skill-first-architecture.md](refactor-skill-first-architecture.md)（重构方案，决策 D1–D8）
> 取证：`shuohao-test2/聂小倩-短剧`（干净运行）、`shuohao-claude/canvas/session-4817bf71…/project.json`（插件实跑，96 节点 / 14 段 / 成片）、`lib/index.js` GUIDANCE 全文（16277 字符 / 76 行）、`makeTools()` 29 个工具描述（7504 字符）

---

## 0. 四个问题的答案（先看这里）

| 问题 | 答案 | 致命处 |
| --- | --- | --- |
| **指令怎么传？** | 三条路并行：① **GUIDANCE**（systemPrompt，16277 字符，**每轮都注入**）② **29 个工具的 JSON Schema description**（7504 字符，每轮必见）③ **SKILL.md**（触发才加载） | GUIDANCE 里**通篇是 `story-short-generator` 的流程词汇**（七列镜头表 / STEP 0 / Sxx / 门 3 / 片段批准 / 角色卡单视图），而它自称"不定义任何生产流程"。**这是最大的耦合点** |
| **数据怎么传？** | **三级传递**：算出来的（脚本算，如每拍秒数）→ 模型写的（JSON 字段）→ `seed` 确定性搬运（上游事实不重想）。插件侧产物落画布，**shuohao 侧的 JSON 与画布是两条并行的真相**（重构方案 D2 要解决的就是这条） | 实跑里画布提示词已改到 v3，`storyboard.json` 还是 v2——`render` 会盖掉人的修改 |
| **skill 怎么发现能力？** | **靠 GUIDANCE 的散文**（"能力 + 档位"约定），运行时**只有 `comfy_list_workflows` 是机读的**；而它返回**工作流 id**（散文却明令"不要向用户或流程暴露具体工作流 id"——自相矛盾） | skill 想约束自己产物（帧数/参考图数/时长）只能**调工具试错**着问，或者读散文里写死的数字（会漂） |
| **人工确认点有多少？** | **19 处**：shuohao 自带 **11 处**（脚本门 + ⛔ 拍板点），插件 **8 处**（批准账本 + 逐镜自检）。实跑**触发了 8 次** | 三套批准语义**互不承认**：`canvas_approve` / `character-refs confirm` / `staging` 报告导出 |

---

## 1. 参与者与他们的位置

```
┌──────────────────────────────────────────────────────────────┐
│ DSH 宿主                                                     │
│  ├─ skills 扫描：项目/.dsh/skills → 项目/.agents → custom →   │
│  │                  ~/.dsh/skills → ~/.agents → bundled       │
│  ├─ 技能目录：每次只把 name + description 前 500 字给模型      │
│  └─ systemPrompt 段：插件注册 order 150 的 GUIDANCE           │
├──────────────────────────────────────────────────────────────┤
│ 插件（宿主半 lib/index.js）                                  │
│  ├─ 能力注册表（workflow manifest 94 份）                    │
│  ├─ ComfyUI 执行（HTTP 8188）                                │
│  ├─ 画布存储 canvas/<sid>/project.json                       │
│  └─ pre-execute 门 ×7 + ask/post-execute 钩子                │
├──────────────────────────────────────────────────────────────┤
│ 模型（唯一的"指挥")                                         │
│  ├─ 每轮必见：GUIDANCE 16277 字 + 29 工具 schema 7504 字      │
│  ├─ 触发才见：SKILL.md（如 novel-storyboard 190 行）          │
│  └─ 执行：Bash 跑 shuohao 脚本 + 调插件工具                   │
├──────────────────────────────────────────────────────────────┤
│ shuohao skill 自带脚本（零依赖 node）                        │
│  seed / validate / render / checkup / export / gen …          │
└──────────────────────────────────────────────────────────────┘
```

**关键事实：模型是唯一的指挥。** skill 不能直接调用插件工具（skill 是文本 + 脚本，脚本只有文件系统与网络）；插件也不能直接读 SKILL.md。两者唯一的交汇点是**模型**——它读到 GUIDANCE 与工具 schema，也读到 SKILL.md，然后决定调谁。

---

## 2. 指令如何传递（三条路 + 一个断点）

### 2.1 三条传递通道

| 通道 | 载体 | 注入时机 | 体量 | 谁写 |
| --- | --- | --- | --- | --- |
| **① GUIDANCE** | `ctx.systemPrompt.section({order:150})` | **每轮**（systemPrompt） | **16277 字符 / 76 行** | 插件（`lib/index.js:10564`） |
| **② 工具 schema** | 29 个 `ToolDefinition.description` | **每轮**（工具列表） | **7504 字符** | 插件（`makeTools()`） |
| **③ SKILL.md** | 技能目录 500 字预览 → 命中后全文 | **触发时** | 155–245 行/skill | shuohao |

### 2.2 一次典型请求的指令时序

```
用户："把这个故事做成短剧"
  │
  ├─① 模型看到技能目录（每个 skill 只有 name + description 前 500 字）
  │     shuohao 的 7 条 description 里含触发词：改编大纲 / 拆小说角色 / 场景设定 /
  │     写剧本 / 站位 / 分镜。模型据此选一个（或按用户明示）
  │
  ├─② 加载 novel-outline/SKILL.md（178 行）
  │     └─ Step 0 ⛔ 缺参数不开工 → 模型调 ask_user_question
  │     └─ 每步末尾给 Bash 命令：node {baseDir}/scripts/novel-outline.mjs seed|validate|render
  │
  ├─③ 模型执行 Bash → 脚本读写 outline.json / 打报告到 stdout
  │     （此时完全不经过插件）
  │
  ├─④ 到分镜层加载 novel-storyboard/SKILL.md（190 行）
  │     └─ Step 1 seed → Step 2 切镜（模型写 JSON）→ Step 3 ⛔ validate 不能跳
  │     └─ export 出 H3 投产包
  │
  ├─⑤ 要真出图/出视频了 —— 这里才第一次碰插件
  │     模型此时会读 GUIDANCE 里的工具契约（每轮都在上下文里）
  │     └─ 调 comfy_generate_image / comfy_generate_video / canvas_*
  │
  └─⑥ 画布节点生成，模型回报
```

**观察**：shuohao 的 5 个规划层（outline → characters → art → script → staging）**全程不碰插件**——它们只吃文件、吐文件。**只有分镜之后的两步（出图、出视频）需要插件**。

### 2.3 断点：GUIDANCE 通篇是 `story-short-generator` 的词汇

这是本次梳理最重要的发现。GUIDANCE 自称：

> 「本段只定义工具契约与硬约束，**不定义任何生产流程**。」

但实测全文（16277 字符）里至少有 **7 处**把 `story-short-generator` 的私有流程写成硬约束：

| # | 位置 | 原文（节选） | 冲突的对象 |
| --- | --- | --- | --- |
| 1 | 生产流程段 | 「**创作批准门（代码强制，story/series）** … ① 出新角色卡前 … ② 出场景/道具卡前 … ③ 写**七列镜头表**前 … ④ 渲 **Sxx 视频**前 … ⑤ `video_concat` 前」 | shuohao 没有七列镜头表、没有 `Sxx`，且声明 `approval:false` |
| 2 | 生产流程段 | 「每镜 title 必须带镜头号（如「S03 片段」），且**新镜 / 拆镜必须先写进镜头表再渲**」 | shuohao 的段号是 `E01-01`，且分镜表不是"七列" |
| 3 | 生产流程段 | 「**逐镜自检门（代码强制，不是纪律）**：每渲完一镜立即 `extract_frame` … `canvas_record_check`」 | shuohao 明确把像素层划出去，且 `shot:false` |
| 4 | 基本约定 | 「**角色卡按 STEP 0 选择只出一版**：three / single …」 | shuohao 用 `character-refs` 的 `asset.json` 视图体系（front-full / face-front / side-full…），没有"单/三视图"这个二分 |
| 5 | 提示词分档 | 「当前 **story/brand 片型策略**是三段同文」 | `flow` 已决定删除（D1） |
| 6 | 参考图硬规则 | 「**first_frame_node 只用于同场景续接镜**；同场景续接**优先用 `continuity_from`**」 | shuohao 走 r2v 多关键帧，不用首末帧 |
| 7 | 工具契约 | 「`comfy_list_workflows` … **不要**向用户或流程暴露具体工作流 id」 | 但它自己返回 `id` 字段（见 §4.2） |

**结论**：模型读完 shuohao 的 SKILL.md，再读 GUIDANCE 里的"硬约束"，会得到**互相矛盾的指令**。实跑里模型没有照 GUIDANCE 做（因为它以 SKILL.md 为准），所以没炸——但这是**靠模型自觉**，不是靠机制。

**重构对应**：§11 期 1 的「GUIDANCE 瘦身」必须做的事——**GUIDANCE 只留能力契约 + 工具契约 + 通道约定，删净所有流程词汇**。这条比删 `flow` 更影响实际行为。

---

## 3. 数据如何传递

### 3.1 一条数据从产生到落画的完整路径

```
                    ┌── 算出来的（脚本确定性）──────────────┐
小说原文 ──seed──►  │ 每拍秒数 / 每集目标秒数 / 钩子位置     │
                    │ 资产清单（"四件模型写、一件脚本算"）    │
                    └───────────────┬──────────────────────┘
                                    │
            模型写 JSON 字段 ◄──────┘
                    │
        outline.json / cast.json / art.json / script.json /
        staging.json / storyboard.json / asset.json
                    │
       ┌────────────┴─────────────┐
       │                          │
  validate（脚本门）          render --html（报告）
       │                          │
       ▼                          ▼
  通过/失败清单              单页 HTML（可拖动/可导出）
       │                          │
       └────────┬─────────────────┘
                │  模型调 canvas_apply / canvas_add_media
                ▼
        画布 project.json（nodes[]）
                │
                ▼
        用户操作（重出图 / 改提示词 / 拖动站位 / 入库）
                │
                ⚠ 改动只落在画布，回不到 JSON（D2 要解决）
```

### 3.2 数据的三级传递约定（shuohao 的设计）

| 级 | 含义 | 实例 | 为什么这么做 |
| --- | --- | --- | --- |
| **算出来的** | 脚本确定性计算，模型不得重估 | 每拍秒数、每集目标秒、爽点间隔、资产清单 | 「不要让模型重新估」——重估就是漂移源 |
| **模型写的** | 剧本、镜头描述、提示词正文 | `cuts[].shot` / `frame` / `h3Prompt` | 创造性内容 |
| **seed 搬运** | 上游事实确定性搬到下游骨架 | `seedFromScript` 把集号/场号/人物/节拍搬进 storyboard 骨架 | 「这些事实不要让模型重新想一遍」 |

**插件侧缺少对等机制**：插件没有 `seed`，也没有"算出来的"这一级——尺寸、时长、帧数全靠散文或模型自觉。

### 3.3 落画布的三条路（现状）

| 路 | 工具 | 实跑里用了几次 |
| --- | --- | --- |
| 批量声明式 | `canvas_apply`（按标题幂等） | 未用（GUIDANCE 推荐，但实跑没走） |
| 单节点 | `canvas_write_node` / `canvas_add_media` | 主要路径 |
| 生成即落画 | `comfy_generate_*` 自带 | 14 段视频 + 50 张图 |

**实跑暴露的问题**：同一份 `storyboard.json` 在画布上被投影了**两次**——

- 1 张表格节点「聂小倩 E01 镜头表（14 段 44 切）」（44 行 × 10 列）
- 6 个文本节点「E01-01 分镜」…「E01-04 分镜」（markdown 表 + 两段提示词代码块）

改一处另一处不动。这就是 D2 的 R-1 规则（一份数据 = 一个投影节点族）要解决的。

---

## 4. skill 如何发现插件的能力并使用

### 4.1 发现在哪发生

| 手段 | 机读？ | 内容 | 现状问题 |
| --- | --- | --- | --- |
| **GUIDANCE 散文** | ❌ | "只表达能力与档位……capability + tier 由注册表按配置解析" | 靠模型阅读理解 |
| **工具 schema** | ✅（schema） | 29 个工具的参数枚举 | 参数级可读，**约束级不可读** |
| **`comfy_list_workflows`** | ✅（**运行时唯一**） | 能力 → 档位 → 可用性 / 交付尺寸 / 耗时 / `timing` / `promptContract` | 见 §4.2 |
| **`check_shot_plan`** | ✅ | 纯预检：帧网格 / 上限 / 契约段 | 只在**模型想起来调**的时候用 |
| 画布 `canvas_get_state` | ✅ | 项目设置 | 读不到能力约束 |

### 4.2 `comfy_list_workflows`：唯一的机读能力面，但有三个问题

它返回的数据结构（`lib/index.js:9386-9440`）包含：`capability / tiers / tierInfo[].{ok, estSeconds, longSide, timing:{frameStep,minFrames,maxFrames,fps}, promptContract}`。

| # | 问题 | 证据（已核对代码） | 影响 |
| --- | --- | --- | --- |
| **1** | **返回工作流 id** | 返回值里 `capabilities[].default` = 首选实现 id；`capabilities[].workflows[].id` 是**全部**实现 id；`diagnostics` 文本里还有 id | 代码注释写「实现 id 只出现在 diagnostics 里」（`:9439`）**与事实不符**——它在 `workflows[]` 里整列返回。而 GUIDANCE 明令「**不要**向用户或流程暴露具体工作流 id」（`:10575`）。**散文、注释、实际返回值三者不一致**；skill 可能据此写死实现名（正是要防的漂移） |
| **2** | **文本层能看到 timing，但看不到"约束面"** | ✅ 已核对：`render()` **确实**输出「帧数 = 5 + 17k ≤ 310（24fps）· 提示词契约 minimax-h3-i2va」（`:9393-9405`）。缺的是**参考图数量上限 / 音频时长上限 / 能否续接 / 是否锁原生分辨率**——这些散在散文里 | skill 能知道帧网格，但**不知道"最多挂几张参考图"**（实跑挂了 6 张，无任何校验）。预检工具 `check_shot_plan` 只查三项（网格/上限/契约段） |
| **3** | **没有"约束总表"工具** | 想知道"我这个能力最多几张参考图/最长几秒/必须哪些段"，要拆成三次工具调用 + 散文拼 | skill 无法在产出前自查；实跑里模型从没调过 `comfy_list_workflows`，全靠散文里的数字 |

### 4.3 使用：一次视频生成的完整调用链

```
模型（读完 SKILL.md 与 GUIDANCE）
  │
  ├─① comfy_list_workflows()                       ← 可选，实跑里没调
  │
  ├─② comfy_generate_video(
  │       type='r2v',
  │       tier='fast',
  │       ref_nodes=[空景, 角色卡×N, 关键帧×M],     ← r2v 多关键帧（shuohao 形态）
  │       ref_variant='single',
  │       prompt=<H3 三段式 + 对齐指令>,
  │       length=192)                              ← 8 秒 × 24fps
  │
  │   ↓ pre-execute 门（按项目声明顺序）
  │     config 门 ── settings.configured? 比例一致?   （D1 后恒关）
  │     h3 门 ──── 契约 requireSections?              （声明 i2va → 查三段）
  │     plan 门 ── 找七列表对账                        （shuohao 声明关）
  │     shot 门 ── 上一镜 selfCheck pass?              （D5 后默认关）
  │     approval 门 ── approvals.clips?                （声明关）
  │
  │   ↓ runRender
  │     resolveTieredManifest(capability, tier)      ← 按配置解析到实现
  │     validateVideoArgs()  ← 形状 × 参数（r2v 不许传 first_frame）
  │     snapshotLengthToGrid(192, [17,5]) → 192      ← 只向上取整，不查上限
  │     uploadRefImages() × 6
  │     buildGraphFromManifest() → POST /prompt → 轮询 → 下载 mp4
  │
  └─③ 写画布节点（params 记 tier/workflow/resolution/seed/ref_nodes/prompt/chain）
        返回 { nodeId, media, warnings }
```

**三个断点**：
1. **`length` 只取整不校验上限**（`lib/index.js:4104-4114`）——192 帧合法，但 361 帧会照单全收（§4.2 的 4' 容量门）
2. **参考图数量/时长没有上限校验**——清单没有声明上限，工具也不查（实跑挂了 6 张）
3. **能力约束只在散文里**——模型写 `length=192` 时不知道"本实现的 `maxDurationFrames` 是 288"

---

## 5. 人工确认点全表（19 处，已分类）

### 5.1 分类标准

| 类 | 谁发起 | 凭据落在哪 | 失败会怎样 |
| --- | --- | --- | --- |
| **A · 参数门** | shuohao SKILL.md（⛔） | 对话里（无持久凭据） | 模型不停下，直接错下去 |
| **B · 复核门** | shuohao SKILL.md（⛔） | 终端 exit code + `.gates.jsonl` | 脚本拦，但只拦自查不拦后续 |
| **C · 编辑器确认** | skill 产出的 HTML 报告 | 导出 JSON（覆盖回工作区） | 改动只活在浏览器里 |
| **D · 插件批准账本** | 插件（`canvas_approve`） | `project.approvals` + `askLedger`（真实 ask 回执） | **代码强制 deny** |
| **E · 插件的可选项** | 插件默认行为 | `params.selfCheck` | 记录性质，不阻塞 |

### 5.2 全表

| # | 类 | 位置 | 确认什么 | 实跑触发次数 |
| --- | --- | --- | --- | --- |
| 1 | A | `novel-outline` Step 0 ⛔ | 总集数 × 单集时长（必问）、题材（必问）、改编幅度（默认抽核）、已有偏好 | 0（用户已在提示里给齐） |
| 2 | A | `novel-outline` Step 3 ⛔ | 快版骨架拍板：砍了哪条线、合了哪些人、大爆点落在第几集 | 0 |
| 3 | A | `novel-characters` Step 0 | 报告语言（没说 = zh） | 0 |
| 4 | A | `novel-script` Step 0 | 一次写几集（默认 ≤ 3） | 0 |
| 5 | A | `novel-staging` Step 0 | 输入来源（默认 script + art） | 0 |
| 6 | A | `novel-storyboard` Step 0 / Step 4 | 切几集、报告语言 | 0 |
| 7 | B | 五个 skill 的 `validate --stage` / `checkup` ⛔ | 产物是否自洽（14/10/10/10/18 道门） | 多次（`.gates.jsonl` 记 1 次失败） |
| 8 | B | `character-refs` `intake-check` | 角色输入确认表（推断/默认项标出） | 0 |
| 9 | B | `character-refs` `gen --tier 1` + `confirm` ⛔ | **锚点确认**（锚点不对后面全白出） | 0（实跑没走 character-refs） |
| 10 | C | `novel-staging` 报告「导出 JSON」 | 拖动调整站位后覆盖 `staging.json` | 0 |
| 11 | D | `canvas_approve(target='assets')` | 角色卡锁定 | **2 次**（宁采臣 / 余下三张） |
| 12 | D | `canvas_approve(target='shotTable')` | 七列镜头表批准 | 0（shuohao 无此表） |
| 13 | D | `canvas_approve(target='storyboard')` | 分镜批准 | 0 |
| 14 | D | `canvas_approve(target='clips')` | 片段批准（拼片前） | **1 次**（14 段全锁） |
| 15 | D | `canvas_approve(target='blockout')` | 白模批准 | 0 |
| 16 | E | `canvas_record_check(checks.audio='na')` | ⚠ **这是人必须听核的点**，但代码只信 AI 写 `na` | **14 次**（14 段全部 `audio:na`，**无一条 ask 回执**） |
| 17 | E | 项目配置卡 | 画幅/档位/风格等 STEP 0 十项 | 实跑里 agent 自建（无用户确认） |
| 18 | E | `reviewMode` per-shot / batch | 人工确认时机 | 未设（默认 per-shot） |
| 19 | E | 入库 `asset_ingest` | 系列模式需用户批准清单 | 0 |

### 5.3 实跑的 8 次 `ask_user_question`（真实发生的）

| # | header | 问什么 | 类别 |
| --- | --- | --- | --- |
| 1 | 分镜交付形态 | 补全分镜图 + 落画布 / 只落画布 / 连视频一起跑 / 重做 | A（范围） |
| 2 | 宁采臣角色卡 | 锁定 / 重出 | **D** |
| 3 | 余下三张角色卡 | 全锁定 / 重出一张 / 重抽 | **D** |
| 4 | 分镜图风格确认 | 接着跑 / 要调 / 人物不够像 | E |
| 5 | E01-01~04 分镜图 | 跑批次 2 / 剩下全跑 / 重出一张 | E |
| 6 | 批次 2 与剩余 | 跑批次 3 / 图够用了 | E |
| 7 | 确认起始镜 | "后面 5 个"的两种数法 | A（歧义澄清） |
| 8 | 拼片前确认 | 全部锁定 / E01-01 用旧片段 / 先别拼 | **D** |

### 5.4 三个必须解决的问题

**问题 1：三套批准语义互不承认**

| 批准体系 | 凭据 | 谁能读 |
| --- | --- | --- |
| 插件 `canvas_approve` | `project.approvals` + `askLedger` | 插件门 |
| `character-refs` `confirm` | `asset.json.views[*].versions[*].confirmed` | 只有 character-refs 自己 |
| `novel-staging` 报告导出 | 浏览器 localStorage → 下载文件 | 无人校验 |

⇒ 重构方案 §4.4 S4 已提出"锚点确认可作为等价凭据"，但**staging 那条还没解决**（它的确认只在浏览器里）。

**问题 2：`audio: na` 是假确认**

实跑 14 段全部写 `checks.audio: 'na'`（"音频需人工听核"），但**没有任何一条 ask 回执证明人真的听过**。GUIDANCE 原文承认："audio 项 AI 不能听音，写 na 并在确认卡请用户听核"——**"请"是散文，不是机制**。

⇒ 建议：`audio` 写 `na` 时**必须**绑定一条 ask 回执（或 `unattended:true` 进账本），否则 `canvas_record_check(pass)` 拒绝。

**问题 3：8 次 ask 里只有 3 次是必要的**

#4/#5/#6 三次都是"接着跑吗"——属**节奏确认**，`reviewMode=batch` 就能合并成一次。重构后可省 3 次打断。

---

## 6. 端到端时序（一次完整生产）

```
用户: "把这个故事做成短剧，出第 1 集"
 │
 ├─[插件] 模型看到技能目录（shuohao 7 条 + skill-dryrun-debugger）
 │        GUIDANCE 16277 字已注入（含七列镜头表/Sxx/门3 等流程词汇 ⚠）
 │
 ├─[skill] novel-outline:
 │    Step0 ask(集数×时长, 题材) → seed 输入 → 模型写骨架
 │    → validate --stage beats → ask(拍板三件事) → 模型写分集
 │    → validate full → render --html
 │    产物: outline.json / .md / outline-report.html
 │
 ├─[skill] novel-characters → cast.json（模型写形象/音色提示词）
 ├─[skill] novel-art      → art.json（场景锚点 / 光照变体 / 道具尺度）
 ├─[skill] novel-script   → script.json（场次 + 节拍流 + 逐句台词）
 │    ↑ 每一步 validate 都是脚本门，插在生成之前
 │
 ├─[skill→插件的唯一桥] 模型决定"该出图了"
 │    读 GUIDANCE 的工具契约 → 调 comfy_generate_image
 │    ⚠ 此处没有 seed：角色卡的提示词来自 cast.json 的 image.prompt（模型转录）
 │
 ├─[skill] novel-staging  → staging.json + 可拖动报告
 │    ⚠ 人工确认发生在浏览器：拖动 → 导出 JSON → 覆盖回文件
 │
 ├─[skill] novel-storyboard:
 │    seed(script) → 模型切镜（段/切/帧/构图字段/h3Prompt）
 │    → validate 18 道（逐字对账）→ export 投产包
 │
 ├─[桥] 每段：comfy_generate_image × N（分镜图）
 │         comfy_generate_video × 1（r2v，ref_nodes = 空景+角色卡+关键帧）
 │         → 逐镜 canvas_record_check
 │
 └─[插件] video_concat → 成片节点
```

**五个"桥"的薄弱处**（这五个地方没有确定性，全靠模型）：

| 桥 | 传递什么 | 现在怎么保证 |
| --- | --- | --- |
| ① `cast.json.image.prompt` → `comfy_generate_image(prompt=…)` | 角色卡提示词 | 无（模型转录，可能漏字段） |
| ② `art.json.scenes[].image.prompt` → 场景卡 | 场景提示词 | 无 |
| ③ `storyboard.cuts[].frame` → 分镜图提示词 | 每格构图 | 无 |
| ④ `storyboard.segments[].h3Prompt` → `comfy_generate_video(prompt=…)` | H3 提示词 | 无（`persist_prompt` 会存进画布，但不回写 JSON） |
| ⑤ `staging.scenes[].places` → `storyboard.blocking` | 开场走位句 | **shuohao 自己承认是人工交接**（"分镜目前不会自动读取 staging.json"） |

> 这是 D2（投影/回写）真正要解决的：**这五个桥现在全靠模型抄，抄错没人发现**。有了 `params.source.path` 之后，桥就变成数据引用，可校验。

---

## 7. 梳理结论：五条改进（按影响排序）

| # | 问题 | 影响 | 对应 |
| --- | --- | --- | --- |
| **1** | **GUIDANCE 通篇流程词汇**（7 处），与 SKILL.md 直接冲突 | 模型读到矛盾指令；靠自觉才没炸 | 期 1「GUIDANCE 瘦身」（**本期最高优先**） |
| **2** | **`comfy_list_workflows` 三处自相矛盾**：散文说不许暴露 id / 注释说只在 diagnostics / 实际在 `workflows[]` 整列返回；且缺"参考图与音频上限"的机读字段 | skill 无法自查约束，只能试错 | 期 1：返回值去掉实现 id（移到只在排障模式可见）+ 补 `references: {maxImages, maxVideos, maxAudios, durations}` |
| **3** | **五个桥全靠模型抄** | 抄错无感知 | 期 3 投影/回写（D2 的 R-2/R-3） |
| **4** | **三套批准语义互不承认** + `audio:na` 假确认 | "人确认过"不可靠 | 期 1：`na` 必须绑 ask 回执 |
| **5** | **同一数据投影两次**（镜头表 + 分镜文本） | 改一处另一处不动 | 期 3（R-1） |

---

## 8. 附：本次梳理的取证命令

```bash
# GUIDANCE 全文与体积
node -e 'const s=require("fs").readFileSync("lib/index.js","utf8");...' # 见 §2.1，16277 字符 / 76 行

# 工具描述总量
grep -c "description:" lib/index.js                                    # 29 个工具，7504 字符

# 实跑的人工确认点
node -e 'const p=require(".../project.json"); console.log(p.askLedger.length)'   # 8
node -e '... p.approvals'                                             # assets(4) + clips(14)

# audio:na 无回执
node -e '... nodes.filter(n=>n.params.selfCheck)'                     # 14 段全 audio:"na"

# 能力面机读字段
node -e 'import("./lib/index.js").then(m=>m._internals.describeTierMatrix?)'  # timing/promptContract 在字段里，不在 render 文本里
```
