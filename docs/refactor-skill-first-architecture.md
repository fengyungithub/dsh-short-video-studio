# 重构方案：skill 优先的四层架构、门权下放、画布图与 JSON 数据层

> 状态：**待审核草案**（本轮只做调研与设计，未改动任何代码）
> 日期：2026-11-25 ｜ 基线：`dsh-short-video-studio@1.20.0`（`npm run smoke` 全绿），`shuohao-skills` @ `8af10e0`（六个 skill 自测 249/337/151/154/99/336 全过）
> 目标：把 `shuohao-skills` 作为主 skill 引入本项目；插件退到「能力 + 分档配置 + 门基座 + 画布」，skill 上位；彻底解耦 skill 与下层能力。
>
> **取证材料**（本文所有结论都有出处，见 §13 附录）：
> - `shuohao-skills` 全量源码与六个自测
> - 干净运行产物 `~/Workspace/shuohao-test2/聂小倩-短剧`（Claude 驱动）
> - **同一部戏在本插件里跑通的完整运行**：`~/Workspace/shuohao-claude/canvas/session-4817bf71-…/project.json`（96 节点 / 14 段视频 / 14 段成片，会话 `session-4817bf71-d51d-4cd8-8a80-7770b6cc49fa`）
> - `scripts/check-shot-plan.mjs` 对 shuohao 真实产物的预检结果（本次实跑）

---

## 0. 结论速览

| # | 结论 | 依据 |
| --- | --- | --- |
| **1** | **门不必"下放"——只需要"退回去"。** 插件早已有「skill 声明用哪些门」的机制（`gates.json` + `canvas_set_state(gatesFromSkill)`）。shuohao 七份 `gates.json` 已经全部就位，而且本次实跑证明：采纳后插件**七道流程门一次都没拦过** | §1.2、§4.1 |
| **2** | **本期真正的冲突只有两道**：`config`（插件的配置卡门）与 `shot`（逐镜自检门）。前者由删除 `flow` 自动解决，后者按 D5 归流程门默认关，两道冲突**都已消解** | §4.2、§10 |
| **3** | **数据层已拍板 D2「混合」**：JSON 是**真相**（`frames.json` + 节点表 + 依赖图），画布是**投影**（视图 + 人工操作）。关键不在"存哪"，在**双向可回写**：画布上人工重出的图，必须能回流到 skill 的 JSON，否则下一次 `render` 又把人的改动盖掉 | §5、§12 R6 |
| **4** | **`character-refs` 的 `asset.json` 已经实现了「依赖图 + 上游失效不删除」**：一份文字指纹 + 一份画风指纹 + 上游图版本/哈希，全部**现算过期**。本项目的依赖图直接对齐它，不自造一套 | §6.1（`core.mjs:363-398`） |
| **5** | **shuohao 的「r2v 多关键帧」形态插件现在已经支持**：本次实跑用 `type=r2v` + 6 张参考图（1 张空景 + 2 张角色卡 + 3 张关键帧），没有走首末帧串联。所以「融合」不是通道问题，**是画质与契约问题**（§9） | §3.2、§9 |
| **6** | **最大的结构性风险不是门，是 skill 可见性撞车**：项目目录里一份、`~/.dsh/skills/` 一份、`~/.claude/skills/` 还有一份，同名 skill 的未来版本会**静默泄漏进旧项目** | §12 R2 |
| **7** | `docs/skill-gate-manifest-design.md` §1 / §3 说「`config` 与 `h3` 是常量、永远开、关不掉」，**与今天的代码不一致**：`GATE_IDS` 已经包含它们，也能被声明关掉（本次已在 `smoke-skill-gates` 用例下确认） | §4.3 |
| **8** | **`flow` 直接删除（D1）**：它只有一项真实职责（缺省门画像），而画像的每一行都能被 `gates.json` 表达；五个值里 `brand` 与 `ecommerce` 逐字相同；它本质是某家 skill 的私货被当成了项目缺省 | §4.3 |
| **9** | **本轮 8 项决策已全部落地到文档**：D1 flow 删除、D2 数据层混合、D3 skill 只随插件分发、D4 删 11 个自带 skill、D5 `shot` 归流程门默认关、D6 失效只标记、D7 先归档再删、D8 三类知识归属 | §12 已拍板表 |
| **10** | **知识分层原则**：插件只持有"能力要求"（`promptContract`）与"确定性工具"（`scripts/*`），不持有"写法教程"（方法论 SKILL.md）。H3 提示词结构归 shuohao；运镜词表与 3D 白模用法按实验功能归档 | §8.4 |

**一句话**：这轮重构的重点不是"再造一层门"，而是 **① 删掉 `flow` 这个第二真相源、② 把插件自带的 11 个 skill 清空、只留 shuohao、③ 让画布与 JSON 双向可回写、④ 把节点关系记成可现算的依赖图**。

**重构后的插件只剩四样东西**：「能力 + 分档配置 + 门基座 + 画布」。流程全部在 shuohao。

---

## 1. 现状盘点

### 1.1 插件今天有什么（事实）

| 层 | 实现 | 规模 |
| --- | --- | --- |
| 能力 | `CAPABILITIES` 词汇表 + `lib/manifest.js` 图编译引擎 | 能力 ~10 个 |
| 分档 | 注册表按 `capability + tier → manifest`，`comfy_list_workflows` 给 `timing` / `promptContract` | 94 份 manifest |
| 门 | `tools/pre-execute` 上 **7 个监听器 + 1 个非门钩子**，统一经 `resolveGatePlan()` 解析；`GATE_IDS = [h3, plan, shot, config, approval, production, geography, space]` | `lib/index.js:811-1300`、`:5719-7520` |
| 画布 | `project.json`：`settings` + `approvals` + `askLedger` + `nodes[]`（平铺数组，`order` 排序，`group` 字符串分组） | `lib/index.js:717-780` |
| 工具 | 29 个（生成 6 / 画布 11 / 资产 4 / 后处理 5 / 预检 1 / 其他 2） | `makeTools()` `:7526+` |
| skill | 自带 11 个，安装时拷到 `~/.dsh/skills/`（内容哈希 + 版本戳，用户改过不覆盖） | `syncBundledSkills()` |

**门的三层优先级**（已在代码里实现，本次实跑验证有效）：

```
① 用户手动开关 gateOverrides        ← 最高，永远能一票否决
② 已采纳 skill 声明的严格合并（OR）  ← 任一要开就开
③ flow 画像默认（free/story/series/brand/ecommerce）   ← 本轮决定：删除（见 §4.3 决策 D1）
```

删除后变为两层 + 一层常量基线：

```
① 用户手动开关 gateOverrides
② 已采纳 skill 声明的严格合并（OR）
③ 常量基线：契约门恒开（h3 / capacity），其余恒关
```

### 1.2 本次实跑的门效果（关键正面证据）

会话 `session-4817bf71…` 用 shuohao 管线在本插件里跑完了第 1 集。`project.json` 的 `settings`：

```
flow: "story", configRev: 8, breakingRev: 2, configured: true,
shotGate: "verdict", mode: "fast", subtitles: "none", characterCardVariant: "single"
```

- 14 段视频全部渲出，`params.selfCheck.status` 全部 `pass`
- `approvals.assets` 记了 4 张角色卡的人工锁定（绑定真实 `ask_user_question` 回执）
- 成片 `video_concat(conform='1920x1080')` 一次通过

**结论**：门基座的接线是对的，问题在**缺省策略**（flow=story 会把 `plan` / `approval` 打开，而 shuohao 不用这两套词汇）。shuohao 的 7 份 `gates.json` 正是为此写的。⇒ **本轮决定：删除 `flow`，缺省门集改由 skill 声明决定**（§4.3 决策 D1）。

### 1.3 shuohao-skills 今天有什么

| skill | 产出 | 确定性工具 | 门 | 出图？ |
| --- | --- | --- | --- | --- |
| `novel-outline` | `outline.json` + md + html | `validate` / `checkup`（14 道） | 14 | 否 |
| `novel-characters` | `cast.json` + md + html | `validate`（10 道） | 10 | 否 |
| `novel-art` | `art.json` + md + html | `validate`（10 道） | 10 | 否 |
| `novel-script` | `script.json` + md + html | `validate` / `checkup`（10 道） | 10 | 否 |
| `novel-staging` | `staging.json` + **可拖动 HTML 工具报告** | `validate`（8 道） | 8 | 否 |
| `novel-storyboard` | `storyboard.json` + md + html + `export` 投产包 | `validate`（18 道）+ `.gates.jsonl` + `stats` | 18 | 否 |
| `character-refs` | `asset.json` + 一组 PNG + report.html | `intake-check` / `check` / 过期现算（233 断言） | 5 类检查门 | **是**（自带四个出图后端）|

**七份 `gates.json` 内容完全一致**（逐个读过）：`h3: {on:true, contract:"minimax-h3-i2va"}`，其余 `plan/shot/config/approval/production` 全 `false`。理由写在文件里：

> 「本仓库 7 个 skill 共用同一份门声明：一条管线会在同一个项目里跨多个 skill，各自声明不同会导致中途换 skill 时门集被翻掉。」

---

## 2. 目标架构：四层 + 一条正交的被依赖轴

```
┌──────────────────────────────────────────────────────────────────────┐
│ L4 · skill 层（可替换、可扩展，**唯一拥有流程的地方**）                │
│   shuohao-skills：novel-outline → characters → art → script           │
│                   → staging → storyboard → character-refs             │
│   自带：JSON 契约 · validate 门 · HTML 报告 · .gates.jsonl · seed      │
├──────────────────────────────────────────────────────────────────────┤
│ L3 · 门基座（插件提供，**不判断流程，只提供拦截点与账本**）              │
│   拦截点 pre-execute / post-execute；账本 approvals · askLedger       │
│   两类：契约门（能力能不能跑）· 流程门（skill 声明用不用）              │
├──────────────────────────────────────────────────────────────────────┤
│ L2 · 画布（**产物载体**）：视图 + 人工操作 + 图（依赖关系）              │
│   project.json：settings / approvals / askLedger / nodes[] / edges[]  │
│   edges 是**派生索引**，永远可从 nodes 重建；失效状态**现算不落盘**      │
├──────────────────────────────────────────────────────────────────────┤
│ L1 · 能力 + 分档配置（插件提供，**不认识任何片型**）                    │
│   capability × tier → manifest（数据）；timing / promptContract 可查   │
│   0 个流程概念，0 个片型词汇                                           │
└──────────────────────────────────────────────────────────────────────┘
```

**一条正交的被依赖轴**（不是第五层，而是贯穿 L2）：

```
数据 D（skill 的 JSON）不是某一层，而是「画布节点的一种内容」。
  同一份 frames.json 既可以被 skill 的 render 渲染成 md/html，
  也可以被 canvas 投影成 44 张独立图片节点 + 14 个提示词节点 + 1 张节点表。
  投影的方向是 D → 画布；回写的方向是 画布 → D。两者都必须存在。
```

四条硬边界（建议写进代码与评审清单）：

| 边界 | 允许 | 禁止 |
| --- | --- | --- |
| 能力层 | 认识 capability / tier / timing / 参考图数量上限 | 认识「镜头」「段」「集」「爽点」「Kling 微调」 |
| 门基座 | 提供 `gate(id, {where, when, how})` 注册点 + 账本 | 内置任何「必须按 Sxx 命名」「必须七列」的检查 |
| 画布 | 存节点、记图、现算失效、投影/回写数据 | 决定流程顺序、决定哪些门该开 |
| skill 层 | 定义产物结构、自带门、决定用插件的哪些门 | 写死 manifest id、依赖别的 skill 才能跑 |

---

## 3. 数据层：JSON 与画布的关系（问题 3 的答案）

### 3.1 先看今天两边各自的强项

| 维度 | JSON（shuohao 风格） | 画布（插件风格） |
| --- | --- | --- |
| 真相来源 | 一份文件，脚本可确定性校验 | 节点数组 + params，工具与 UI 同写 |
| 人的操作 | 只能改文件或跑报告页导出 | 就地编辑、重做回填、入库、分组、拖动（staging 报告） |
| 工具链 | `seed` 确定性搬事实、`validate` 断言、`render` 出报告 | 生成/抽帧/拼接/精修直接在节点上 |
| 长内容 | 一份 58 KB 的 storyboard.json | 44 张图 + 14 段视频 + 14 份提示词 = **独立可操作** |
| 修改的可追溯 | `.gates.jsonl` + 版本号 | `approvals` + `askLedger` + `selfCheck` |
| 弱点 | 人没法直接拖、图没法就地重出 | 结构隐在散文里，脚本没法断言 |

### 3.2 实跑暴露的问题（这一节是决策依据）

本次实跑同时存在**两份真相**：

1. `聂小倩-短剧/聂小倩-storyboard.json` 由 skill 产出
2. `canvas/session-…/project.json` 里有「E01-01 分镜」「E01-01 提示词（分档）」「E01-01 f1 …」等节点

结果是：

- **画布上的提示词被改过，但 storyboard.json 没变**。提示词库节点标题写着「v3：不再挂角色卡…改成首切只给手、末切只给裙角，各用一句话写死」——这是模块里**人工迭代**的结果，而 `storyboard.json` 里仍是 v2。
- **`render` 会把它盖掉**。用户下次跑 `node novel-storyboard.mjs render …` 或 report 时，读到的是 v2 提示词，而画布上是 v3。**这是本期最该修的问题。**
- 反方向也有：`E01-01 提示词（分档）` 是"旧式单段文本，已按 fast 档原样使用"（`params.warnings` 原文），说明投影过来的是**分档提示词库格式**，而 shuohao 的 `h3Prompt` 是**单条整段**。两种格式在画布上并存。
- `E01-03 分镜`、`E01-04 分镜` 等是**文本节点**（markdown 表 + 两段提示词代码块），而 `聂小倩 E01 镜头表` 是**表格节点**（44 行）。同一份数据投影了两次，**改一处另一处不会变**。

### 3.3 方案：JSON 为真相，画布为投影，双向回写

```
                 ┌──────────────── 真相（truth）────────────────┐
                 │ frames.json（节点表）  nodes.json  relations   │
                 │ 由 skill 的确定性脚本产出/校验（seed+validate）  │
                 └───────▲───────────────────────────┬──────────┘
                         │ ② 回写（画布 → JSON）       │ ① 投影（JSON → 画布）
                         │   仅对"人改过"的字段         │   幂等，可反复跑
                 ┌───────┴───────────────────────────▼──────────┐
                 │ 画布 project.json：nodes[]（含 params.truth） │
                 │ 人工操作：重出图 / 改提示词 / 拖动站位 / 入库  │
                 └──────────────────────────────────────────────┘
```

**四条规则**（已拍板 D2 的具体实现口径；编号用 **R-1…R-4** 以免与决策号 D1–D7 混淆）：

| # | 规则 | 理由 |
| --- | --- | --- |
| **R-1** | **一份数据 = 一份真相 + 一个投影节点族**。`storyboard.json` 的每段投影成：1 个提示词节点 + 1 个分镜组节点 + N 个分镜图节点 **+ 1 张数据节点（隐藏）**，不要既投影成表格又投影成若干文本 | 消除「镜头表」与「E01-01 分镜」双份 |
| **R-2** | **投影幂等**：节点 `params.source = { dataId: "storyboard", path: "episodes[0].segments[2]", rev }`，重投影按该键 upsert，不产生重复 | 现有 `canvas_apply` 已按标题 upsert，但跨 skill 产物标题会变（如段号改组），需要更强的键 |
| **R-3** | **回写只写回"脏字段"**：节点改过的字段记 `params.dirty = ["h3Prompt"]`，回写时只覆盖这些键；未改字段以 JSON 为准 | 人的改动只应影响他改的那一处 |
| **R-4** | **冲突显式报告，不静默选一边**：回写时若 `jsonRev ≠ baseRev`（别人也改过），返回冲突清单，要求用户选（保留 JSON / 保留画布 / 合并） | 与现有「批准门不静默收下 AI 自批」同源 |

> 备选方案（**不推荐**）：把画布 `project.json` 直接当真相，skill 脚本去读画布。
> 理由：① shuohao 有硬约束「skill 必须自包含、可单独拷走」（`AGENTS.md`），让它依赖插件的存储格式就破坏了这条；
> ② 画布节点是**平铺数组**，`episodes[0].segments[2].cuts[1]` 这种结构只能编码进 params，脚本读起来比读自己的 JSON 更脆；
> ③ 全部 33 个 smoke 与 `/api/canvas` 路由都要跟着结构改，回归面远大于收益。

---

## 4. 门：插件自带门 vs skill 自带门（问题 5 的答案）

### 4.1 先把两侧的门全部列出来

**插件侧（8 个门 id，代码强制）**

| 门 | 检查什么 | 判据来源 | 在 shuohao 声明下 |
| --- | --- | --- | --- |
| `h3` 提示词契约 | 视频 prompt 的必需段 / 对齐指令 | `capability-contract.js` 内置契约表 | **开**（契约 `minimax-h3-i2va`） |
| `plan` 镜头表一致性 | 台词/字幕/时长/声线与画布七列镜头表逐字对账 | 画布表格节点 | 关 |
| `shot` 逐镜自检 | 每镜渲完必须 `canvas_record_check(pass)` | `params.selfCheck` | **关**（但实跑里还是做了） |
| `config` 项目配置 | 必须先有配置卡；显式 width/height 与画幅一致；blockout3d 顺序 | `settings.configured` | **关不掉**（见 §4.3） |
| `approval` 创作批准 | 卡/表/分镜/片段需人工批准（绑定真实 ask 回执） | `approvals` + `askLedger` | 关 |
| `production` 制片 | `series/production-state.json` 阶段与包版本 | 工作区文件 | 关 |
| `geography` 空间地理 | 镜头表墙位字段 + 地标可见清单 | 画布「空间地理卡」 | 未声明 → flow 画像（默认关） |
| `space` 空间对账 | 同场景接/硬切镜要 `checks.space` | `params.sourceVideo` | 未声明 → 默认关 |

**skill 侧（shuohao 自带，脚本强制，不进 pre-execute）**

| skill | 门数 | 检查对象 | 何时跑 | 与插件门的关系 |
| --- | --- | --- | --- | --- |
| `novel-outline` | 14 | `outline.json` 内部自洽 + 量化阈值 | `validate --stage` | 无重叠（插件不看大纲） |
| `novel-characters` | 10 | `cast.json` | `validate` | 无重叠 |
| `novel-art` | 10 | `art.json` | `validate` | 无重叠 |
| `novel-script` | 10 | `script.json` + 上游 ID 对账 | `validate` | 与 `plan` 门**语义相近但对象不同**（见 §4.2） |
| `novel-staging` | 8 | `staging.json` | `validate` | 与 `geography` 门**语义相近但词汇不同** |
| `novel-storyboard` | 18 | `storyboard.json` | `validate` | 与 `h3` / `plan` **有实质重叠** |
| `character-refs` | 5 类 | `asset.json` + PNG | `check` | 与 `approval` 门**重叠**（锚点确认） |

### 4.2 冲突矩阵：底 X = 与 shuohao 冲突／重叠；底 ✓ = 互补保留

| 插件门 | `h3` | `plan` | `shot` | `config` | `approval` | `production` | `geography` | `space` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **outline 14 道** | | | | | | | | |
| **characters 10 道** | | | | | | | | |
| **art 10 道** | | | | | | | | |
| **script 10 道** | | **X** ① | | | | | | |
| **staging 8 道** | | | | | **X** ② | | **X** ② | |
| **storyboard 18 道** | **X** ③ | **X** ④ | | | | | | |
| **character-refs 检查门** | | | | | **X** ⑤ | | | |
| 能力时序/参考图上限（非门） | ✓ | ✓ | ✓ | ✓ | ✓ | | | |
| **段时长上限 / 帧网格** | — | — | — | — | — | — | — | — |
| ↑ 两侧都没有在**生成时**拦：预检有、硬门没有 ⇒ **缺口 ⑥**（见本节末） | | | | | | | | |

- **① script↔plan**：两者都做「台词逐字对账、时长折算」，但 `plan` 对的是画布**七列镜头表**，shuohao 对的是 `script.json` 的节拍流。**同一件事，两套词汇**——`plan` 对 shuohao 项目只会误伤。
- **② staging↔approval + geography**：`staging` 已带 8 道门（认图件数、东西在图上、在场人物落在认出来的东西上、同一侧不叠人……），且它的真相是**俯视平面坐标**；`geography` 门要的是「参考锚点 / 可见墙 / 固定地标」这套词。**`approval` 门要的是画布节点级批准，`staging` 要的是 HTML 报告里的拖动调整 + 导出 JSON**——两种"人工确认"形态。
- **③ storyboard↔h3**：**这是唯一真实的双重拦截**。storyboard 的 18 道里至少 3 道与 `h3` 门重叠：
  - `h3-alignment`：对齐指令逐字对账（比插件契约门**更严**：逐字比，插件只查段落存在与对齐模式）
  - 三字段按序 + 切点时刻逐个对
  - `camera-phrase`：运镜词必须在自己的 `[Shot k]` 段里

  本次实跑正是被它抓到：`.gates.jsonl` 里 `camera-phrase` 一次 `failed:1`（31 条 `static shot` 缺失），改完才 `failed:0`。
  **同一个 prompt 要过两道结构门**：`h3` 门（契约 `minimax-h3-i2va`：三字段 + 对齐模式）与 storyboard 的逐字对账。前者放行 ≠ 后者放行，后者放行也必然过前者（**严格包含**）。
- **④ storyboard↔plan**：storyboard 的 `beats-coverage` / `duration` / `fit` 做的正是 `plan` 门想做的事，但对象是它的三层结构（段→切），不是七列表。
- **⑥ 时长约束无人兜底（不是冲突，是缺口）**：`check_shot_plan` 会按清单的 `timing` 报「超上限 / 不在网格」（本次实跑：10 段里 9 段落红），但**它只是预检，不是门**；`comfy_generate_video` 对 `length` 只做 `snapLengthToGrid` 的**向上取整**（`lib/index.js:564-572`、`:4104-4114`），**不检查 `maxDurationFrames`、也不检查 `minFrames`**。所以一个 360 帧的段会被照单全收、由实现自己截断。**这是"门不在该在的地方"的典型**——建议把 `timing` 的上下限检查从预检提升为运行期硬校验（见 §10 第 4' 项）。
- **⑤ character-refs↔approval**：锚点必须 `confirm` 过才可派生（`core.mjs:400-408`），这是**比插件批准门更细的批准**（按资产、按视图）。插件批准门按画布节点，两者粒度不同、时机不同。

### 4.3 决策 D1：`flow` 直接删除（本轮已拍板）

> 问题：片型 flow 能否移除？它是不是就等于"不同的门组合"？它本质是不是"不同 skill 产生的差异"？
> **结论：三问全为是，因此直接删除。** 下面的取证是指令性的——期 1 按此执行。

#### 4.3.1 取证：`flow` 在代码里到底干了什么

全量搜索 `lib/`、`studio/`、`schemas/`、`scripts/` 后，`flow` 只有 **1 项功能性职责 + 4 项装饰性职责**：

| 位置 | 干什么 | 性质 | 删除影响 |
| --- | --- | --- | --- |
| `resolveGatePlan()` `:821,845,846` | 缺省门画像 `GATE_PROFILES[flow]` | **唯一真实职责** | 由 `gates.json` 完全替代（见 4.3.3） |
| `inferFlow()` `:1079-1087` | 老项目没有 flow 时**猜**（有表或有视频 → story） | 猜测 | 删除；不再猜 |
| `BREAKING_FIELDS` `:1028` | 改 flow → `breakingRev+1` | **有害** | 移出（见 4.3.5） |
| `renderConfigMarkdown` `:1142,1165,1201` | 配置卡上写一行「片型 flow」 | 纯展示 | 删除该行 |
| `studio/app.js` `:366,1526` | 配置面板下拉 + 顶栏「片型 xxx」 | 纯展示 | 删除控件与文案 |
| 工具 schema `:8205` | `canvas_set_state(flow=…)` | 冗余参数 | 删除参数 |

**关键**：没有任何一处按 flow 分叉「字段 schema」或「生成行为」。`CONFIG_IMPACT_NOTES.flow` 写着「门组与字段 schema 变化」——**字段 schema 那半句是假的**。

#### 4.3.2 取证：`flow` 严格等于门的组合

`GATE_PROFILES`（`lib/index.js:811-818`）逐行实测：

```
story     开: h3, plan, shot, config, approval
series    开: h3, plan, shot, config, approval, production
brand     开: h3, shot, config
ecommerce 开: h3, shot, config        ← 与 brand 逐字相同：五个值里已有一对重复
free      开: h3, config
```

反向验证（本次实跑 `resolveGatePlan`）：

```
free + skill 声明 {plan, approval, shot, production} → h3, plan, shot, config, approval, production
```

⇒ **画像表能产出的每一行，`gates.json` 都能产出，且更精确**（可表达任意子集，不必受五种值限制）。

#### 4.3.3 取证：`flow` 本质是"某家 skill 的私货"

**证据 1**：`brand-promo-video-generator/gates.json` 自己写明：「品牌片用六列标准镜头表 + 硬确认卡，与插件的七列镜头表/批准账本不是一套：`plan` 与 `approval` 开着会和本 skill 自己的门重复且互相打架」。⇒ skill 已经会自己声明门集，画像表是多余的。

**证据 2**：`story` 那一行 = `story-short-generator` 的私有词汇（七列镜头表 + `Sxx`）被**强制写成了所有"故事类项目"的缺省**。shuohao 的 7 份 `gates.json` 一致声明关 `plan`/`approval`，但只要项目被 `inferFlow` 判成 story（"有视频产物 → story"），缺省又开回来。**猜片型与 skill 选择在互相打架。**

**证据 3**：`brand` 与 `ecommerce` 画像逐字相同 ⇒ "片子类型"这个维度在门的视角下**不承载信息**。

**结论**：`flow` 是 `gates.json` 建成之前做的替身；替身建成后它退化成**第二个真相源**，而且是个会让全部产物失效的真相源。

#### 4.3.4 删除后的门基线（这是本次唯一的语义变化）

```
改前：base[id] = GATE_PROFILES[flow].includes(id)
改后：base[id] = DEFAULTS[id]
      契约门恒开：h3（提示词结构）、capacity（帧数上下限，见 §10 4'）
      流程门恒关：plan / shot / approval / production / spatial / config
```

**为什么流程门默认关**：它们全部依赖**某一家的产物结构**（七列表、`Sxx`、`approvals`、`production-state.json`、`staging` 坐标）。没有声明就没有那套结构，开着只会误伤——shuohao 实跑里 `plan`/`approval` 从未有校验对象就是证明。

**为什么契约门恒开**：它们与任何流程无关，是「这个请求能不能被这个实现跑」的物理约束，关掉只会白烧采样。

> **`shot` 的归属需要你确认一处（见 §12 Q4'）**：本次实跑里 `shot` 在 shuohao 的声明下是**关**的，但 agent 实际逐镜抽帧自检了 14 段且全 pass——说明它不依赖声明就有人用。它检查的是**像素层**（角色漂移/参考图污染/字幕烙印），与流程词汇无关。**我建议把 `shot` 从"流程门"改列为"像素契约门"（恒开）**；若你不同意，就保持默认关、由各 skill 声明。

#### 4.3.5 连带删除：`flow` 移出 `BREAKING_FIELDS`

`BREAKING_FIELDS`（`:1028`）决定"改什么会让全部批准失效"。`flow` 在里面是错的——**改门组合不改变任何已产出物的内容**。删除后：

```
BREAKING_FIELDS = aspectRatio, duration, audioMode, delivery,
                  characterCardVariant, voicePlan, subtitles, language, style, bgmMode
```

这条与 §6 的依赖图直接相关：`breakingRev` 从"门组合也参与"变成"只看真正影响像素的配置"。

#### 4.3.6 迁移方案（老项目零回归）

老项目 `settings` 里已有 `flow: "story"` 等值。直接删除字段会让它们**丢掉原来的门集**（story 项目失去 `plan`/`shot`/`approval`）。

**迁移规则**（`loadProject` 时一次性、幂等、不写盘直到下次写节点）：

```js
// normalizeSettings：读到 flow 但 gates.sources 为空时，把画像"冻结"成一份 inline 声明
if (raw.flow && !normalizeGatesState(raw.gates).sources.length) {
  settings.gates = {
    sources: [{ id: `migrated:${raw.flow}`,
                gates: Object.fromEntries(GATE_PROFILES[raw.flow].map(id => [id, { on: true }])),
                reason: `从旧片型画像 ${raw.flow} 迁移（片型字段已移除）` }],
    manual: {}, confirmed: true, autoConfirmed: true,
  }
}
delete settings.flow        // 字段不再存在
```

要点：
- **旧项目行为完全不变**（门集逐位一致），只是来源从"画像"变成"一份自动生成的声明"
- **迁移后这份声明就是可见、可改的**——用户在配置面板里能直接看到"这个项目的门集来自旧 flow:story，来源理由：迁移"
- 新项目不再有 `flow`，门集靠 `gatesFromSkill` 或手动开关
- `inferFlow` 删除，不再有"猜片型"这条路径

#### 4.3.7 测试与文档的连带改动（清单，期 1 一次做完）

| 文件 | 现状 | 改法 |
| --- | --- | --- |
| `scripts/smoke-gate-plan.mjs` | 224 个组合对"旧规则（含 flow 画像）"逐位对照 | **重写**：旧规则函数换成"已迁移的 inline 声明"，对照目标改为"迁移前后门集一致" |
| `scripts/smoke-config-profile.mjs` | 33 项，核心断言是 `gateOn({flow:'story'},'plan')` | **重写**：断言改为「`gatesFromSkill` 声明能表达原 story/series/brand 三套门集」+「无声明时基线 = 契约门」 |
| `scripts/smoke-skill-gates.mjs` | §[8]「自带 skill 的 gates.json 与 flow 画像不得漂移」 | 这是**最重要的一条**，不能删：改为「自带 skill 的声明**冻结**成一份 fixture，声明变了就报警」——画像删了，但"某家 skill 的门集不该悄悄变"这个意图要留下 |
| `scripts/smoke-config-card.mjs` | 断言 `flow` 持久化 / 打印 | 改为断言 `flow` **不再出现在** settings 与配置卡 |
| `docs/skill-gate-manifest-design.md` | §1/§3.1 声称 `h3`/`config`「常量不可关」 | 纠正：`GATE_IDS` 早已含二者；同时删除整节 `GATE_PROFILES` 描述 |
| `docs/ARCHITECTURE.md` | §3.1「契约层」提到 flow 画像 | 同步 |
| `USER-MANUAL.md` (43 处 flow) / `README.md` | 讲"写你自己的片型 skill" | 改为「写你自己的 gates.json」；`canvas_set_state(flow=…)` 示例删掉 |
| `GUIDANCE` (`lib/index.js:10593` 等) | 「不采纳 = 按本项目 flow 的默认画像」 | 改为「不采纳 = 只有能力契约门」 |

**验收**：`npm run smoke` 全绿；**回归用例**——一个 `flow: "story"` 的老 `project.json` 加载后 `resolveGatePlan().resolved` 与删除前**逐位相同**。

### 4.4 减少插件门的方案

**总原则：插件的门收敛为"能力契约 + 人机账本"两类，流程判断全部交给 skill。** 具体四条：

#### S1 · 用 shuohao 的声明做项目缺省（本期立刻可做，零代码）

> 删除 `flow` 之后这一条**变更重要了**：以前"没声明 → 按 flow 画像"，现在"没声明 → 只有契约门"。所以"声明一定要到"这件事从"锦上添花"变成了"必须落地"。

shuohao 的 `gates.json` 已经是正确的一组声明。缺的是**"什么时候采纳"**：现在要 agent 手动 `canvas_set_state(gatesFromSkill=…)`，而 agent 在 STEP 0 时还不知道会用到 shuohao。

两个可选做法（**推荐 ②**）：

```
① 管线清单方式的"来源优先级层"（要改 shuohao，跨仓协商）
     gates.source = "project-default" → 读 <管线>/pipeline.json 里的 gates
② 插件侧零改动：把 shuohao 放进项目级 .dsh/skills/（§8 方案 B），
   并在项目根放一份 .dsh/story-studio.json { "gatesFromSkill": ["novel-storyboard"] }
   插件在首次生成时自动采纳一次（等价于替 agent 执行了那句 canvas_set_state）
```

配合一个**管线清单文件** `shuohao-skills/pipeline.json`（新文件，放仓库根，做法 ① 才需要）：

```jsonc
{
  "schemaVersion": 1,
  "id": "shuohao-short-drama",
  "skills": ["novel-outline", "novel-characters", "novel-art",
             "novel-script", "novel-staging", "novel-storyboard", "character-refs"],
  "gates": "shared",
  "entry": "novel-outline",
  "report": { "ready": ["outline", "characters", "art", "script", "staging", "storyboard"] }
}
```

理由：七份 `gates.json` 现在是**复制的**（内容逐字相同，`note` 字段自己就承认了"共用同一份"）。复制的东西一定会漂。`gates: "shared"` 表示"以 `novel-storyboard/gates.json` 那一份为准，其余六份必须与它逐字一致"——这条一致性可以由 `smoke-skill-gates` 的 §[8] 改成去 shuohao 仓库校验（若同机存在）。

#### S1-b · `storyboardMode` / `reviewMode` 跟着一起收敛（与 flow 同类）

删除 `flow` 时发现两个**同构的"流程参数混进项目配置"**，建议一并处理：

| 设置键 | 现状 | 问题 | 建议 |
| --- | --- | --- | --- |
| `storyboardMode` = `text`/`pencil`/`blockout3d` | 进 `config` 门：`blockout3d` 下 **不允许先出场景卡**（R13 顺序门） | 这是 `story-short-generator` 的 **STEP 3.8 顺序**，完全属于 skill 的流程知识；shuohao 没有这个概念，却有这个字段 | **移出项目配置，改为 skill 声明**：`gates.json` 里加 `"blockout": { "on": true }` 才启用 R13；字段本身保留但只作标注 |
| `reviewMode` = `per-shot`/`batch` | 只影响人工确认时机，不影响任何门 | 它是"人什么时候看"的偏好，**属于项目设置是合理的** | **保留**，不算流程越界 |

这条与 D1 同源：**凡是"某家 skill 的步骤顺序"，都不该占着项目配置的坑。**

#### S2 · `h3` 契约门：降级为"包含检查"

现状是两道结构门串联。建议把 `h3` 门对 video 的判定改为：

```
若 prompt 已通过某个"更强契约"（由清单 promptContract 声明 strictness 等级），则 h3 门只做 no-op 记账
```

即：`minimax-h3-i2va` 不要求"某种形状"，改成**契约对象可带 `validator` 描述符**，由 manifest 声明（数据不是代码）：

```jsonc
// workflows/minimax-h3-ref2v-*.json
"promptContract": { "id": "minimax-h3-i2va", "strictness": "lenient",
                    "supersededBy": ["shuohao-storyboard-h3"] }
```

shuohao 的框架在 `canvas_set_state(promptContract={ requiredSections: [...], strictness: "strict", provenance: "shuohao-storyboard" })` 里声明自己是严的，插件就**不再重复拦**。

> 只降不删：契约门是唯一防止"白烧采样"的护栏，删了代价大；降级为"不重复检查"成本几乎为零。

#### S3 · `plan` 门：改名为 `shotTable`，**恒关**（只由声明打开）

`plan` 门是 `story-short-generator` 的私有词汇（七列表 + `Sxx`）。删除 `flow` 后它不再有任何缺省来源。

```js
// 删除 GATE_PROFILES 之后，plan 的门集来源只有两个：
//   ① 某家 skill 的 gates.json 显式声明 { plan: { on: true } }
//   ② 用户在配置面板手动打开 gateOverrides.plan = true
story-short-generator / short-drama-series-production 的 gates.json 已经这么声明了
```

理由：`gates.json` 机制本来就是为"skill 自己决定用不用门"设计的。让 `flow=story` 携带某一家 skill 的私货，等于把画像表复活成了第二套真相。

#### S4 · 合并 `geography` 与 `space` → 一个 `spatial` 门

两者都是空间一致性检查，分两处（一个在 pre-execute、一个在 `canvas_record_check` 内），开关却是两个独立布尔。建议合并为 `spatial`，参数区分三种强度：`off` / `pair`（对账相邻镜）/ `geo`（墙位与地标）。

同时**把它的判据改成可插拔的 provider**（`docs/architecture-capability-vs-skill.md` §4.3 早有计划）：

```jsonc
// 项目声明
"spatialGate": { "provider": "staging", "dataId": "staging", "strict": "pair" }
```

`staging` provider 读 `staging.json`（俯视坐标 + 每场 places），不再读「参考锚点 / 可见墙」这些 shuohao 词汇里根本没有的字段。

#### S5 · `shot` 逐镜自检门：**保留**，但加"自检由谁做"的声明

这是本轮唯一建议**保留并加强**的门，理由：它防的是「像素层问题」（角色漂移、参考图污染、字幕烙进画面），而 shuohao 明确把这一层划出去（"口型/唇形同步暂不管——那是生成管线的事"）。本次实跑 14 段全部 `selfCheck.pass`，说明它是可用的。

但要修一处（**已拍板 Q-I：记录但不强制**）：

```
现在：checks 由 AI 填，`audio: "na"` 靠 AI 自觉（实跑里确实写了 na）
本期：不强制 ask 回执；写入时给账本打 audioUnverified: true 标记
理由：音频目前没有可靠的自动判据，强要回执只会诱发"AI 自己编一条 ask"
未来：可做自动检测（静音 / 音轨存在性 / 响度），届时 na 由检测结果替代
```

**门的收敛结果**：8 道 → **6 道**（`h3` / `shot` / `config` / `approval` / `production` / `spatial`），且 `plan` 退出缺省画像、`geography`+`space` 合一。

### 4.5 shuohao 侧需要配合的三件事（属"下一步规划融合"的范围）

| # | 建议 | 理由 |
| --- | --- | --- |
| 1 | `pipeline.json` 管线清单（见 S1） | 七份 `gates.json` 靠复制保一致，是结构性问题 |
| 2 | `canvas.json` 投影侧车（§5.3） | 回写需要"哪个画布节点对应 JSON 哪个路径"的映射，只有 skill 知道自己的结构 |
| 3 | `.gates.jsonl` 推广与否 | 现在只有 `novel-storyboard` 有，`AGENTS.md` 明确写了"不要主动再提推广"。**本方案不提**，只建议插件侧提供对等的 `gates:stats`（对**插件门**的 deny 统计）|

---

## 5. 画布与 JSON 的具体形态

### 5.1 画布 `project.json` 建议结构（向后兼容增量）

> **⚠ 本节开头原写"工作台、可以全丢"——该判断已被决策 Q-G 推翻。以 §5.1e「账本：永不丢弃」为准。**
> `params.source` 与 `edges` 在本版里**仍按"可以重建"设计**（因为 Q-J 只改了存放位置，依赖图独立文件与版本历史留到下一期），但**语义上它们是账本的一部分**，不得被静默丢弃。

```jsonc
{
  "schemaVersion": 2,                      // 1 → 2：新增 edges / datasets / 节点 status 词表
  "sessionId": "…",
  "settings": { … },                       // 不变
  "approvals": { … },                      // 不变
  "askLedger": [],                         // 不变

  "datasets": {                            // 新增：数据集注册表（投影/回写的锚）
    "storyboard": {
      "jsonPath": "聂小倩-短剧/聂小倩-storyboard.json",   // 工作区相对路径
      "rev": 7,                              // 每次回写 +1
      "sha256": "…",                         // 回写前的文件指纹（冲突检测用）
      "proxy": null                          // 可选：JSON 太大时的手工镜像
    }
  },

  "nodes": [
    {
      "id": "…", "kind": "text", "title": "E01-02 提示词",
      "content": "<h3Prompt 原文，一字不多>",
      "group": "提示词", "order": 12,
      "status": "ready",                     // ready | stale | blocked | pending
      "params": {
        "source": {                          // 新增（R-2）：这个节点是 JSON 哪一格的视图
          "dataset": "storyboard",           // 键进 datasets
          "path": "episodes[0].segments[1]", // 节点级：一个 JSON 对象
          "fields": ["h3Prompt"],            // 本节点 content 对应的字段（= 该对象的唯一字段）
          "baseRev": 7,                      // 投影时 datasets.rev
          "baseHash": "sha256:…"             // 投影时 content 的指纹（脏判定兜底）
        },
        "dirty": ["h3Prompt"]                // 新增（R-3）：人改过的字段
      }
    }
  ],

  "edges": [                                 // 新增：依赖图（派生索引，可从 nodes 重建）
    { "from": "<imgC>", "to": "<imgB>", "kind": "ref" },
    { "from": "<prompt>", "to": "<clip>", "kind": "consumes" }
  ]
}
```

**兼容性**：`schemaVersion: 1` 的 project 在加载时**不迁移、不写盘**，只是没有 `edges`（此时依赖图按 `params` 现推，见 §6.2）。只有第一次发生"写节点"时才落 `schemaVersion: 2`。这与现有"原子写 + per-session 写锁"完全不冲突。

> `params.source` 与 `edges` **是账本的一部分**（Q-G）：它们记录"哪一格被谁改过、依赖什么"。丢了就意味着一轮人工编辑与依赖历史丢失——这在账本语义下是**事故**，不是常态。

### 5.1b 投影与回写的字段约定（Q-A…Q-F 已拍板）

| 决策 | 定案 | 含义 |
| --- | --- | --- |
| **Q-A 粒度** | **分层**：节点级 `path` + 字段级 `dirty` | `path` 指到 JSON 的一个对象；`fields` 声明本节点 content 对应其中哪些键 |
| **Q-B 提示词节点内容** | **只存 `h3Prompt` 原文** | 一字不多。人工批注不放进来（要写说明另开节点），保证回写机械可完成 |
| **Q-C 谁给 path** | **B：调用方显式给，插件纯搬运** | `canvas_apply` 的 item 加可选 `source`；插件不解析 JSON 结构 |
| **Q-D 脏判定** | **a+b：编辑接口置 `dirty` + `baseHash` 指纹兜底** | 编辑路径主动标记；不在编辑路径上的写入由指纹发现 |
| **Q-E 冲突范围** | **只做单边** | 只有画布改 → 回写；只有 JSON 改 → 重投影覆盖。**两边都改 → 拒绝回写**并列出冲突，要求人工处理 |
| **Q-F 先验证** | **跳过，直接实现** | 直接进期 3 |

### 5.1c 各类节点的 `source` 形状

| 节点 | `path` | `fields` | content 是什么 |
| --- | --- | --- | --- |
| 提示词节点 | `episodes[0].segments[1]` | `["h3Prompt"]` | `h3Prompt` 原文 |
| 分镜图节点 | `episodes[0].segments[1].cuts[0]` | 生成用：`frame`（出图 prompt） | **不存 content**（图片节点无正文）；`params.source` 只用于"JSON 改了 → 这张图该不该重画" |
| 片段节点 | `episodes[0].segments[1]` | 生成用：`h3Prompt` | 同上 |
| 角色卡节点 | `characters[1]`（cast.json） | `["image.prompt"]` | 不存 content |
| 站位节点 | `scenes[2]`（staging.json） | `["places"]` | 不存 content |
| 报告节点 | `—`（无 path） | — | 报告是 skill 侧渲染产物，只 `params.reportFor` |

**要点**：`path` 对**有正文的节点**（提示词）和**无正文的节点**（图/视频）语义不同——

- 有正文：`source` 是**回写锚点**（改 content → 写回 `fields` 指定的键）
- 无正文：`source` 是**失效锚点**（JSON 对应格变了 → 标记 `stale`，但不自动重画，见 D6）

这正好把"投影/回写"（D2）和"失效标记"（D6、§6）接在同一条 `path` 上，**不引入两套坐标**。

### 5.1e 决策 Q-G：`project.json` 是「账本」，永不丢弃

> 与 §5.1 开头写的"工作台"**相反**——以本节为准。

**现状（要改掉的）**：画布满了就 `video_concat` 成片并保存，之后的 `canvas/<sid>/project.json` 实际被抛弃。

**目标（已拍板）**：`project.json` 是**长期账本**，成片只是它的一个产物。

#### 连带影响（这一条改变了许多设计的前提）

| 受影响的设计 | 工作台下（原方案） | 账本下（现在） |
| --- | --- | --- |
| `params.source` | 丢得起 | **必须持久**：丢了人工编辑与回写断链 |
| `edges[]` 依赖图 | 可从 params 现推，丢了重投影 | **必须持久**：依赖历史本身是账本的一部分 |
| `datasets.rev / sha256` | 单轮工作用 | 跨轮有效，回写冲突检测依赖它 |
| D6「失效只标记不删除」 | 单轮内标记 | **正是账本该干的**（`character-refs` 的"只标不删"立场在账本语境下更站得住） |
| Q-E「双边冲突拒绝」 | 少见 | 会变常见（跨轮累积） |

#### Q-J：本期只做一件事——改存放位置

| 项 | 处置 | 验收 |
| --- | --- | --- |
| 存放位置 | `<workspace>/canvas/<sid>/project.json` → **`<workspace>/projects/<sid>/project.json`**；媒体仍可留在 `canvas/<sid>/`（体积大） | 旧路径读到后**迁移一次**（拷贝 + 校验 + 原文件留 `.pre-ledger` 备份） |
| 依赖图独立文件 | **下一期** | — |
| 版本历史（重渲只追加） | **下一期** | — |
| 交付包自动导出 | **下一期** | — |

**迁移安全**：`projects/<sid>/` 不存在而 `canvas/<sid>/project.json` 存在 → 拷贝过去 + 校验 sha256 一致 → 原文件改名 `.pre-ledger`（不删）。任何一步失败 → 留在原路径并警告，不阻塞。

---

### 5.1d 关于「跳过只读校验」的一个风险提示

Q-F 选择了直接实现，那就在实施第一周补一条**极低成本的替代验证**（约半天，不单独排期）：

```
投影时顺手统计：本次投影有多少个节点拿到了 source.path、
其中有多少个 content ≠ JSON[path]（= 投影那一刻就已分叉）
```

结果写进 `canvas_apply` 的返回值 warnings。**这不是额外功能，是投影器本来就有的信息**，顺手就拿到了——万一实跑那 96 个节点里"投影即分叉"的比例很高，说明投影器本身有问题，及早发现比事后查强。

### 5.2 投影的粒度建议（解决 §3.2 的重复投影）

| shuohao 数据 | 当前画布有什么 | 建议投影 |
| --- | --- | --- |
| `storyboard.json` 每段 | 提示词节点 + 分镜文本节点 + 表格行 | **提示词节点（1）× 段 + 分镜组里的图（N）**；表格/文本**只作只读视图**，`params.viewOf = 提示词节点`，改正文失效 |
| `staging.json` | 无（只有 report.html） | **1 个"站位"节点**：内嵌 report 的 iframe 或导出图 + 数据节点 |
| `asset.json`（character-refs） | 已有角色卡图片节点 | 保持；补 `params.assetJson = {dir, outfit, view}`，让 `check` 能顺手标过期 |
| `outline/cast/art/script` | 无 | 文本节点（md）+ 数据节点；**不要逐个角色建图节点**（那是 §6 依赖图的下游） |

### 5.3 回写机制的落地方式

```
① 用户在画布改「E01-02 提示词」的正文
     → 节点 params.dirty = ["h3Prompt"], params.source.rev = 7（自增）
② 任意时刻用户跑 skill 的 validate/render
     → skill 读自己的 JSON 照旧（不知道画布存在）
③ 用户在画布点「回写 JSON」或 agent 调 canvas_export_dataset(dataset="storyboard")
     → 插件按 params.source.path 写回，只覆盖 dirty 字段
     → 若 jsonRev ≠ baseRev：返回冲突清单，等用户选
④ 回写后 dirty 清空，坐标带 rev=8
```

**这需要一个绑定层**：`~/.dsh/skills/novel-storyboard/` 里不加文件（会触发"用户改过 → 永不刷新"）；改为在**工作区**放 `canvas/<sid>/bindings.json`：

```jsonc
{
  "dataset:storyboard": {
    "jsonPath": "聂小倩-短剧/聂小倩-storyboard.json",
    "rev": 7,
    "mappings": [
      { "node": "<promptNode>", "path": "episodes[0].segments[1].h3Prompt", "fields": ["content"] }
    ]
  }
}
```

映射由**投影时自动生成**（投影知道自己在投哪一段），不需要人手写。

---

## 6. 依赖图与失效传播（问题 4）

### 6.1 直接对齐 `character-refs` 的做法

`character-refs` 已经有一套成熟得多的机制（`scripts/core.mjs:363-398`）：

> 「过期**不存标记，每次现算**：看这张图记下的『文字指纹、画风指纹、参考图版本与文件指纹』……
> 重出锚点 → 其余全部过期……**过期只标记，不删除**；要不要重出由人决定。」

本项目的依赖图**照抄这套**，三个要点：

1. **失效不落盘**：节点只记"我在什么上游条件下生成"（指纹），过期是**读取时现算**的纯函数。好处：上游变回原值，下游自动恢复有效（不需要人点"取消失效"）。
2. **只标记不删除**：失效节点的媒体文件、params、批准记录全部保留。
3. **`confirm` 是显式的**：锚点这类根节点即使被判定过期，也需要人重出并 `confirm` 一次（`core.mjs:400-408`）。

### 6.2 边的来源（全部可从现有 `params` 推出，不需要改工具调用）

| 边 kind | 从哪推出 | 现状 |
| --- | --- | --- |
| `ref`（参考绑定） | `params.ref_nodes[]` | 已有（实跑里 `E01-02 片段.ref_nodes` 有 6 个） |
| `frame`（首/末帧） | `params.first_frame_node` / `last_frame_node` | 已有 |
| `continuity`（链式续接） | `params.continuityFrom` + `params.clipIndex` | 已有（实跑里 `clipIndex: 3268`） |
| `audio-ref` | `params.audio_ref_nodes[]` | 已有 |
| `video-ref`（白模） | `params.ref_video_nodes[]` | 已有 |
| `prompt`（提示词） | `params.prompt_node` | 已有 |
| `source`（投影） | `params.source.dataset` + `.path` | **新增（§5.3）** |
| `config`（配置卡） | `params.configRev` | 已有（实跑里 `configRev` 到处都是） |
| `concat`（拼接） | `params.sources[]` | 已有 |

**注意**：实跑数据里 `configRev` 有 2/6/7/8 四个值并存——说明"配置变了，下游没跟上"这件事**今天已经发生了**，只是没人算它。这就是依赖图要解决的第一个真实问题。

### 6.3 失效条件（建议实现为纯函数 `staleness(node, project) → [{code, upstream?, detail?}]`）

| code | 条件 | 触发场景 |
| --- | --- | --- |
| `config-changed` | 影响该节点的配置键变了（`params.configRev < settings.rev` 且 `breakingRev` 变了） | 改画幅/风格/交付 |
| `upstream-restale` | 任一 `ref` / `frame` 上游节点处于 stale | 重出角色卡 → 所有引用它的分镜图与片段 |
| `upstream-replaced` | 上游节点 `updatedAt` 变了（同一 id 被重渲） | 重渲 E01-02 f1 → E01-02 片段 |
| `upstream-version` | 上游是资产且资产 version 变了 | 资产库覆盖入库 |
| `prompt-changed` | `prompt_node` 的内容哈希变了 | 改提示词 |
| `source-json-changed` | `datasets[ds].rev > node.params.source.baseRev` 且**该节点 `fields` 里的键真的变了**（比 sha256，不是只看 rev） | skill 重新 validate/render 后回写；或人手工改 JSON |
| `chain-broken` | `continuityFrom` 上游被重渲（旧 latent 槽位已失效） | 链式续接的铁律 |
| `schema-changed` | 契约 id 变了（如 h3 契约从 i2va 换成 ref2va） | 项目换契约 |

**默认策略（本期）**：全部只**标记**，不自动重渲、不删除。UI 上分三种显示：`stale`（需重出）/ `blocked`（上游 stale，重出也无意义）/ `ready`。

**与现有内容的对接**：

- `shot` 门：对 `stale` 的片段，`canvas_record_check(pass)` 要求先重渲（现有"重渲会重置为 pending"的行为正好适配）
- `clips` 批准：`stale` 的片段**自动失效其批准**（现有"重渲片段会让批准失效"已实现，扩展为"被上游带脏也失效"）
- `video_concat`：拒绝拼接含 `stale` 的片段，除非显式 `allowStale: true` 并记进账本

### 6.4 一个必须说清的边界

`character-refs` 的"过期现算"依赖 **3 个指纹**（文字 / 画风 / 参考图）。本项目的节点有 `params.seed` + `params.workflow` + `params.scale` + `configRev`，**但这些不足以还原一张图**（ComfyUI 实现升级后同 seed 不同结果）。所以本项目的过期判定只能是**保守的**：

> 判据 = 「上游文件的 sha256 + 生成参数指纹 + 实现 id + 契约 id」四件套。
> 实现 id 或契约 id 一变 → 一定判过期（哪怕别人认为兼容）。

这与 `character-refs` 的立场一致（它也不做"更聪明"的判定，只做能确定的）。**宁可多标，不能漏标**。

### 6.5 对外的工具面（建议新增 2 个工具，改 0 个）

| 工具 | 作用 | 说明 |
| --- | --- | --- |
| `canvas_graph({ root?, depth? })` | 返回节点图与每节点的 stale 原因 | 只读；给 agent 回答"哪些要重出" |
| `canvas_revalidate({ scope })` | 重算并返回失效清单 | 只读（状态本来就现算）；给 UI 刷新用 |

**不加** `canvas_regenerate_stale`：自动重渲违反"过期只标记，不删除；要不要重出由人决定"的原则，也与批准门冲突。

---

## 7. shuohao 的 report 与自检机制怎么接进来（问题 3 的另一半）

### 7.1 report 已经有了一个天然入口

六个 skill 的 `render --html|--md` **都输出到 stdout**（`novel-outline.mjs:1640`、`novel-storyboard.mjs:2015`、`novel-staging.mjs:1284`……）。这意味着插件可以**不启动子进程、不改 skill**地拿到报告：

```
① 读 skill 的 JSON（工作区内路径）
② 直接 import 它的脚本模块（ESM，全是 `export function renderHtml/renderMarkdown`）
③ stdout 等价内容 → 写成工作区文件 → canvas_add_media / 节点带 params.reportFor
```

**建议新增一个能力（画布侧，不是生成能力）**：

```jsonc
// 节点
{ "kind": "text", "title": "outline 报告", "params": {
    "reportFor": { "skill": "novel-outline", "dataset": "outline", "render": "html" },
    "exportFile": "reports/outline-report.html" } }
```

这样报告**不是插件的功能，而是 skill 的功能，插件只负责"把它挂到画布上并随产物一起送达"**——与 `pre-ask` 自动送达天然契合（飞书会发 `.pdf/.html`）。

### 7.2 关于"是否也把 `report.mjs` 的渲染搬进画布"

`shuohao-skills/scripts/report.mjs`（25.8 KB）是六个 skill 共用的报告渲染层。**不建议搬到插件里**：

| 理由 | 说明 |
| --- | --- |
| 它属于 skill 的展示层 | 搬进插件 = 插件要认识 `outline.html` 的 KPI 带、`storyboard` 的节奏带——这就是本方案要消灭的耦合 |
| 它有自测 | `report-selftest.mjs`（12 KB）跟着 skill 走，插件搬过来就丢了测试 |
| 画布已有自己的展示 | `studio/app.js` 已有 markdown 渲染、媒体播放、双主题；再造一套报告 UI 维护两份 |

**正确做法**：报告**原样**以 HTML 文件形式进画布（`canvas_add_media` + `kind: "text"` 的 `exportFile`）。用户在画布点开就是同一个报告，不存在"两份 UI"。

### 7.3 关于"`.gates.jsonl` 作为数据底层"

**不建议**把它升格为数据底层，理由：

- 它是**经验回路**（哪道门最常响），不是**质量记录**（这一版过没过）。`gates.jsonl` 每条是 `{kind, at, gate, label, ok, detail}`，不含"应当如何"。
- 它写在**当前目录**的 `.gates.jsonl`（`novel-storyboard/SKILL.md` 末尾），没有项目级聚合，也没有与画布节点绑定。
- `AGENTS.md` 明确写了"不要主动再提推广"。

**建议**：把「本版产物的门结论」落在**画布节点**上（`params.gates = [{id, ok, detail, at}]`），由 skill 的 `validate` 输出（它已经有 JSON 形态的 `gateReport()`）；`gates.jsonl` 保持它现在的定位（skill 侧的经验回路）。

---

## 8. skill 的引入与可见性（问题 1）

### 8.1 决策 D3：只走 A（随插件分发）

| 方案 | 结论 | 理由 |
| --- | --- | --- |
| **A · 随插件分发** | **采纳** | 复用现成的 `syncBundledSkills()`：内容哈希 + 版本戳 + 「用户改过不覆盖」+ 孤儿回收。零新机制、零新配置 |
| **B · 项目级 `.dsh/skills/`** | **不做** | 每个项目重复一份；而「锁版本」这个诉求已经被 A 的**版本戳**部分满足（`.dsh-studio-manifest` 记 `pluginVersion` + `contentHash`） |
| **C · 依赖外部仓库** | **不做** | 破坏 shuohao「skill 必须自包含、可单独拷走」的硬约束（`AGENTS.md`），且跨机器不可用 |

`<包>/skills/` 的最终形态：**`skill-dryrun-debugger/` + shuohao 七件**（六件 + `character-refs`）= 8 个目录。

### 8.2 决策 D4：删 11 个自带 skill（保留 1 个）

**删除清单**（`git rm`，删前归档见 §8.3）：

| # | skill | SKILL.md 行数 | 删因 |
| --- | --- | --- | --- |
| 1 | `story-short-generator` | 1119 | 片型流程，与 shuohao 全流程触发词撞车 |
| 2 | `short-drama-series-production` | 526 | 同上（系列层） |
| 3 | `short-drama-series-writer` | 600 | 同上（编剧层），与 `novel-script` 撞车 |
| 4 | `brand-promo-video-generator` | 474 | 片型流程 |
| 5 | `image-generate` | 110 | 能力入口，工具的 description 已承载同一信息 |
| 6 | `video-generate` | 73 | 同上 |
| 7 | `h3-prompt-writing` | 135 | 方法论，shuohao 已内化为 `references/h3-prompt.md`；且插件代码曾硬编码点名它（§4.2 根因三） |
| 8 | `h3-image-prompt-writing` | 109 | 方法论（带脚本），能力面 description 已承载 |
| 9 | `qwen-image-prompt-writing` | 198 | 同上（`accepts` 槽位注入结构已在 `workflows/*.json` 里） |
| 10 | `camera-direction` | 223 | 方法论/知识包，属 skill 侧内容（见 Q2'） |
| 11 | `blockout-3d` | 357 | 3D 白模能力（脚本在 `scripts/blockout-*.mjs`，**脚本保留**，只删 SKILL.md） |
| — | `skill-dryrun-debugger` | 227 | **保留**——它是调试工具，与片型/能力无关，且 `npm run skill:dryrun*` 依赖它的 `references/scenario-format.md` |

**必须同步处理的连带项**（否则 `npm run smoke` 直接红）：

| 连带项 | 现状 | 处理 |
| --- | --- | --- |
| `scripts/smoke-skill-contract.mjs`（~80 断言） | 专门读 `story-short-generator` / `short-drama-series-production` / `short-drama-series-writer` / `blockout-3d` / `h3-prompt-writing` 的文本 | **整个删除**（被测对象不存在了，断言没有意义）；一并移出 `package.json` 的 smoke 脚本 |
| `scripts/smoke-image-prompt-skill.mjs` | 读 `image-generate` / `qwen-image-prompt-writing` / `h3-image-prompt-writing` 的 SKILL.md | **整个删除**；移出 smoke 脚本 |
| `scripts/smoke-capability-contract.mjs` | 有 3 条断言读 `story-short-generator` / `image-generate` / `brand-promo-video-generator` 的 SKILL.md | **改写这 3 条**：改为断言"能力面 description 已包含该约束"，不再读 skill 文本 |
| `docs/analysis/*` 里 37 处引用 `story-short-generator` | 分析文档 | **不改**（历史文档，标注为"已归档"） |
| `USER-MANUAL.md` 第 5/6 章讲这三个片型 skill | 用户手册 | 改为「安装 shuohao-skills 后按它的 SKILL.md 走」 |
| `lib/index.js` GUIDANCE 的 skill 指针 | 「本插件会把自带的流程 skill 安装到 ~/.dsh/skills/」 | 改为「自带 `skill-dryrun-debugger`；短剧流程 skill 由 shuohao-skills 提供」 |
| **老用户的 `~/.dsh/skills/` 残留** | 11 个带版本戳的目录 | 下次启动**孤儿回收自动删除**（`syncBundledSkills` 既有逻辑；`:10797` 注释写明动机就是改名/下线清旧目录）。**要在 CHANGELOG 里明确写**，否则用户会以为技能莫名消失 |

### 8.3 决策 D7：先归档再删

```
docs/archive/bundled-skills-v1.20/
├── README.md                     归档说明：为什么删、删了什么、怎么取回
├── story-short-generator/        （整目录）
├── short-drama-series-production/
├── short-drama-series-writer/
├── brand-promo-video-generator/
├── blockout-3d/
├── camera-direction/
├── h3-prompt-writing/
├── h3-image-prompt-writing/
├── qwen-image-prompt-writing/
├── image-generate/
└── video-generate/
```

**为什么不直接靠 git 历史**：这四个片型 skill 里有真实拍片经验（七列镜头表规范、失败梯度、六问空间对账、运镜词表），而且 `smoke-skill-contract` 的 ~80 条断言就是它们的"可执行规格"。归档成目录 + 一份 README 索引，将来要做融合时**直接能翻**；`git show` 需要先知道去哪个提交找，摩擦大得多。

> 归档目录**不进 `package.json` 的 `files`**，不随插件分发（只是仓库内资料）。

### 8.4 决策 D8：删完之后的三类知识归属（已拍板）

| 空缺 | 归属决定 | 落地 |
| --- | --- | --- |
| **H3 提示词结构** | **归 shuohao，插件不再持有** | 与 `novel-storyboard/references/h3-prompt.md` **重叠**——那份已经把官方方法论内化（对齐指令由分镜结构推导、`[Shot k]` 切点逐字对账、`<d>[Chinese]` 台词块、`promptLang` 双语），且自带三道门校验。插件再留一份 `h3-prompt-writing` 等于同一个规范两处漂移。插件侧只保留 `workflow-manifest` 的 `promptContract`（**能力要求**，不是写法教程） |
| **运镜词表**（`camera-direction`） | **归档处理**（实验功能） | 进 `docs/archive/bundled-skills-v1.20/camera-direction/`；后续若需要，由 shuohao 侧决定是否并入 `references/` |
| **3D 白模用法**（`blockout-3d` 的 SKILL.md） | **归档处理**（实验功能） | 进 `docs/archive/bundled-skills-v1.20/blockout-3d/` |

**关于 3D 白模的脚本**（这条要说清，避免误解）：

| 组成部分 | 处置 | 理由 |
| --- | --- | --- |
| `skills/blockout-3d/SKILL.md` + `references/official/` | **归档** | 它是"教模型怎么用"的方法论层 |
| `scripts/blockout-{build,film,cams,still,actors,check}.mjs` | **保留** | 它们是**确定性工具**（建场、渲代表帧、渲白模视频、检查），与 `pipeline.json` / `spatial-*` 脚本同类；`npm run blockout:*` 仍可用；`smoke-blockout-gate` 仍要过 |
| `settings.storyboardMode = 'blockout3d'` | **保留字段，但 R13 顺序门改由声明驱动**（§4.4 S1-b） | 字段本身是实验开关；顺序门是流程知识，不该恒开 |
| `spatial-*` 系列脚本 | **保留**（实验功能，不删） | 属能力面工具，不是 skill |

> 一句话：**方法论归档，工具保留。** 归档的是"怎么用"的说明书，不是"能用"的机器。

---

## 9. 生成形态的关键差异：shuohao 的 r2v 多关键帧

### 9.1 事实核对（本次实证）

**你的判断是对的，但要精确到"哪一层"**：

| 层 | 形态 | 证据 |
| --- | --- | --- |
| **shuohao 的语义层** | 一段 = 一次生成，段内 2–5 秒多切，**每切一张关键帧**，第 k 张钉在第 k 切的起始秒 | `storyboard.json` 的 `cuts[].frame` + `h3Prompt` 的 `Picture 2 … aligns with the 3.00-second mark` |
| **散文层** | 规范文档写的是 **I2VA**（`references/h3-prompt.md` 首行：「方法论学自 MiniMax-H3 官方提示词指南（**I2VA / 多图对齐模式**）」） | `h3-prompt.md:3` |
| **实际怎么喂给插件** | **`type=r2v`，`ref_nodes` 按顺序放**：空景 → 角色卡 → 关键帧 | 实跑 `E01-02 片段.params`：<br>`type: "r2v"`<br>`ref_nodes: [空景, 宁采臣卡, 燕赤霞卡, f1, f2, f3]`<br>`prompt: "参考图挂载口径：ref_nodes 顺序 = 荒殿廊空景 / 宁采臣卡 / 燕赤霞卡 / E01-02 f1 / f2 / f3"` |
| **干净运行（Claude 驱动）** | 用的是外部视频服务，`video/E01-01.mp4` 是 **1366×768 / 10.13s** —— 不是本插件能产出的分辨率，说明它走的是别的 H3 入口 | `video/E01-01.mp4` 无 ffprobe 可读，按 mp4 box 解析 `tkhd` 得 1366×768 |

**结论**：shuohao 的语义（多关键帧 + 分段钉时刻）与插件的 `r2v` 形状**完全兼容**，且本次实跑已经这么做了。**不需要新能力，不需要新形状。**

### 9.2 但画质与契约有三个真实差距

| 差距 | 现状 | 影响 |
| --- | --- | --- |
| **参考图组合方式** | r2v 把空景 + 角色卡 + 关键帧**全塞进同一个参考序列** | 参考图越多，角色卡的身份权重越被稀释（`E01-01 最弱：首切只有门闩没有女人的手`——交付单自己记的） |
| **关键帧质量** | 实跑 14 段里 E01-02~14 是 **fast 档 832×480**；成片靠 `conform='1920x1080'` 铺满裁切 | 交付单原文：「源片为 832×480，统一到 1080p 是放大所得，细节不会增加」 |
| **时长网格** | shuohao 一段 6.7–10.0 秒；插件帧网格 `5 + 17k`，`maxDurationFrames: 288–310` | 交付单原文：「fast 档按帧网格向上取整，成片比分镜时长多约 5 秒」 |

### 9.3 三条建议（按性价比排序）

1. **段时长上网格（零成本，收益最大）**
   shuohao 的 `params` 已有 `minCutSeconds/maxCutSeconds/maxSegmentSeconds`。建议把 `maxSegmentSeconds` 的取值与清单的 `timing.maxFrames` 对齐（`novel-storyboard.mjs` 的 `paramsOf`），并在 `validate` 加一道可选门「段时长落在交付实现的帧网格上」。
   **这样可以消掉"成片多 5 秒"这个已知问题**，且不改插件一行代码。

2. **关键帧与角色卡的挂载口径写成数据（中成本）**
   现在 `ref_nodes` 的语义全靠 agent 在 prompt 里用一句散文说明（"参考图挂载口径：ref_nodes 顺序 = …"）。建议画布节点支持结构化声明：
   ```jsonc
   "params": {
     "ref_roles": [
       { "node": "<空景>", "role": "environment" },
       { "node": "<角色卡:宁采臣>", "role": "identity" },
       { "node": "<f1>", "role": "keyframe", "pictureIndex": 1, "atSec": 0.0 },
       { "node": "<f2>", "role": "keyframe", "pictureIndex": 2, "atSec": 2.5 }
     ]
   }
   ```
   这样 `h3` 契约门 / 预检 / 依赖图都读同一份结构，**不用再解析散文**。

3. **交付档位由 skill 声明而非 agent 拍（低成本）**
   交付单承认"fast 预览档"。建议 skill 的 `storyboard.json` 有 `params.deliveryTier`（或项目配置卡里 `mode` 由管线清单给缺省），避免每段各拍一档导致同一链内尺寸不一致。

---

## 10. 减少插件门的完整清单（问题 5 的落实）

### 10.1 门的两类归属（删除 `flow` 之后的定位）

```
契约门（与流程无关，恒开）
  h3        提示词结构（能力面要求，不满足会白烧采样；缺省契约=free 不猜，见 3'）
  capacity  帧数上下限 / 网格 / 参考图数量与时长上限（新增，见 4'）

流程门（全部依赖某一家的产物结构，默认关，只由声明或手动打开）
  plan      七列镜头表对账        ← story-short-generator / series-production 的词汇
  approval  画布节点级人工批准     ← 同上
  production  series/production-state.json  ← 同上
  spatial   （geography + space 合并）墙位/地标/跨镜对账 ← story 的空间地理卡词汇
  config    项目配置卡 / 步骤顺序   ← story 的 STEP 0 概念，shuohao 没有
  shot      逐镜抽帧自检（D5：归流程门，默认关）
```

> **D5 已拍板：`shot` 归流程门、默认关。**
> 依据：shuohao 的 7 份 `gates.json` 一致声明 `shot:false`，而「门权交给 skill」是本期的第一原则——插件不能一边收下声明、一边按自己的判断把它开回来。
> 代价与兜底：一个**没有采纳任何声明**的裸项目渲完一镜不抽帧也能渲下一镜。这条代价被三件事部分抵消：① `comfy_list_workflows` / 工具 description 仍把"抽帧核对"写成推荐动作；② shuohao 的 SKILL.md 本来就有自己的质检段；③ 任何 skill 只要在 `gates.json` 写 `shot:{on:true}` 就恢复强门。

**判据**：**去掉任何一家 skill，这道门还有没有校验对象？** 有 → 契约门；没有 → 流程门。

### 10.2 逐项处置

| # | 门 | 现在 | 本期处置 | 代码面 | 风险 |
| --- | --- | --- | --- | --- | --- |
| **0** | `flow`（不是门，是门的缺省来源） | `GATE_PROFILES[flow]` 决定全部流程门 | **直接删除**，见 §4.3 | `GATE_PROFILES` / `inferFlow` / `FLOW_VALUES` / `BREAKING_FIELDS` / 配置卡 / studio / 工具 schema / 4 个 smoke / 3 份文档 | 中（迁移规则已在 §4.3.6 定死） |
| 1 | `plan` | `story`/`series` 缺省开 | 删除 flow 后**恒关**，只由声明打开 | 无额外代码 | 自带 skill 已声明，零回归 |
| 2 | `geography` + `space` | 两个独立布尔 | **合并为 `spatial`**，参数 `off/pair/geo`，判据可插拔 provider | 合并两个监听器 + `canvas_record_check` 内一段 | 中（迁移 2 个 settings 键） |
| 3 | `h3` | 与 storyboard 结构门串联重复 | **降级为包含检查**（声明 strict 时不重复拦） | 契约对象加 `strictness` | 低 |
| **3'** | `h3` 缺省契约 | 按形状兜底（r2v→ref2va 六段、i2v→i2va 三段） | **按形状兜底改为 `free`**：无声明 = 不校验段落结构，只校验"有 prompt 且非空"。理由同 4'：形状兜底猜错就是白拒 | 一行 | 低；但意味着"裸项目"不再被六段式拦——这正是 shuohao 声明 `h3:{contract:i2va}` 要解决的问题 |
| 4 | `config` | 行为上强制建配置卡 | 删除 flow 后它**已恒关**；只需确认"无配置卡也能生成、且不注入项目级缺省档位" | 已在 flow 删除范围内 | 低 |
| 5 | `approval` | 画布节点级批准 | 保留（流程门）；补：`character-refs` 的锚点确认可作为等价凭据（`asset.json.confirmed`） | 加一个凭据读取 | 低 |
| 6 | `shot` | 逐镜抽帧自检 | **归流程门、默认关**（D5）——声明 `shot:{on:true}` 才启用强门 | 无（只是不再恒开） | 低 |
| 7 | `production` | `series/production-state.json` | 保留（流程门）；对 shuohao 项目天然空转 | 无 | 无 |
| **4'** | **容量门（新增）** | 无（只在预检里） | `length` 超 `maxDurationFrames` / 低于 `minFrames` **运行期硬拒绝**，并给"最近可用帧数" | `runRender` 一处 | 低（这才是真正防白烧采样的门） |

**合计**：门 id 由 8 个变为 **6 个**（`h3` / `capacity` / `shot` / `plan` / `approval` / `production` / `spatial` 中的 6 道恒定生效 + 若干流程门按声明生效），**缺省生效的门从 3–6 道降为 2–3 道**（只留契约门），且消灭了 `flow` 这个第二真相源。

> 注意 3' 与 4' 的方向相反——这不是矛盾，是**同一条原则的两面**：
> **门只该拦"物理上跑不了"的事（帧数超限、参考图超预算、尺寸与实现不符），不该拦"文体不合我的习惯"的事（段落结构、七列表、命名规则）。**
> 所以容量门**新增并恒开**，提示词结构门**降级为不猜**。

---

## 10.3–10.6 人工确认点与批准凭据（Q-H1…Q-I 已拍板）

### 10.3 Q-H1：不动确认点，只改默认 `reviewMode`

| 项 | 现状 | 改动 |
| --- | --- | --- |
| 确认点本身 | 19 处 | **一个不删、不合并**（11 处圣经层 + 5 处插件批准账本 + 3 处节奏） |
| `settings.reviewMode` | 缺省 `per-shot` | **缺省改 `batch`**（`SETTINGS_DEFAULTS.reviewMode = 'batch'`） |
| 理由 | 实跑 8 次 ask 里 3 次是"接着跑吗" | 改默认值后由 skill 自己按段落决定何时问，插件不硬编码节奏 |
| 兼容 | 老项目 settings 里已有 `per-shot` 的，**保持原值**（normalize 只对缺省生效） | — |

> 注意：这一条与 D5（`shot` 归流程门默认关）方向一致——**节奏与门都交给 skill**。

### 10.4 Q-H2 + Q-K：合并批准凭据；staging 内嵌报告

**问题（已取证）**：三套批准语义互不承认。

| 体系 | 凭据落在哪 | 谁能读 |
| --- | --- | --- |
| 插件 `canvas_approve` | `project.approvals` + `askLedger` | 插件门 |
| `character-refs confirm` | `asset.json…confirmed` | 只有它自己 |
| `novel-staging` 报告导出 | 浏览器 localStorage → 下载 JSON | **无人校验** |

**合并规则（Q-H2）**：

```
project.approvals 成为**唯一批准账本**，来源标记扩展：
  { by: 'canvas_approve' | 'character-refs' | 'staging-report' | 'shuohao-validate',
    nodeIds[], askId, at, configRev, note }

① character-refs confirm 之后，模型调 canvas_approve(target='assets', note='锚点已 confirm')
   → 插件读 asset.json 的 confirmed 做凭据校验（不接受空口声明）
② staging 的报告导出回写后，模型调 canvas_approve(target='storyboard', note='staging 已调整')
   → 插件校验 staging.json 的 sha256 与报告导出时记录的一致
③ 门只读 project.approvals，不再各自为政
```

**Q-K：staging 改用画布编辑 —— 选"内嵌现有报告"**

| 项 | 做法 |
| --- | --- |
| 节点形态 | `kind: 'text'` 的报告节点 + `params.reportFor = { skill: 'novel-staging', dataset: 'staging' }` |
| 渲染 | 用工作区里的 `staging-report.html`（或现跑 `node novel-staging.mjs render --html`）塞进 iframe |
| 编辑 | 拖拽仍在那份 HTML 里做（**复用它现有的几何算法，不重写**） |
| 回写 | 页面内「导出 JSON」改为把 JSON `postMessage` 回父窗（同源）→ `canvas_import_dataset` 写回 `staging.json` |
| 验收 | 拖动一个人 → 导出 → `staging.json` 变了 → 再跑 `validate` 通过 |

> 选 iframe 的理由：report.html 已有 99 项自测覆盖的几何算法，重写成画布原生拖拽等于把那份算法复制一遍。**内嵌是"用它的编辑器"，不是"再造一个"。**

### 10.5 Q-H3 + Q-L + Q-M：11 处 ⛔ 强制（方案 2b）

#### 先定基数：11 处到底是哪些（已逐一核实原文行号）

| # | skill | 位置 | 它是什么 |
| --- | --- | --- | --- |
| 1 | novel-outline | `SKILL.md:45` Step 0 ⛔ | **收参数**（集数×时长 / 题材） |
| 2 | novel-outline | `SKILL.md:91` Step 3 ⛔ | **骨架拍板**（砍哪条线 / 合哪些人 / 大爆点第几集） |
| 3 | novel-outline | 体检模式（`SKILL.md:148`） | 用户贴已有大纲，缺字段要问 |
| 4 | novel-characters | `SKILL.md:177` Step 7 ⛔ | validate |
| 5 | novel-art | `SKILL.md:91` Step 3 ⛔ | validate |
| 6 | novel-script | `SKILL.md:64` | 没有 outline 时问清集数/单集分钟 |
| 7 | novel-script | `SKILL.md:94` Step 3 ⛔ | validate |
| 8 | novel-staging | `SKILL.md:87` Step 4 ⛔ | validate |
| 9 | novel-storyboard | `SKILL.md:101` Step 3 ⛔ | validate（18 道） |
| 10 | character-refs | `SKILL.md:70` Step 0 | 初次配置三问（主图模型 / 派生模型 / 是否停等确认） |
| 11 | character-refs | `SKILL.md:119` + `:164` | **intake 确认表** + **锚点 confirm** |

> 11 处里只有 **#1 #2 #3 #6 #10** 是"问人的"；#4 #5 #7 #8 #9 是"跑校验"；#11 是"确认表 + 锚点确认"。三类都能加 `approvals` 字段，但**含义不同**（见下）。

#### 改法（Q-H3 = 强绑定 askId）

在每处的**返回点之前**加一次字段检查：

```js
// 以 novel-outline.mjs:497 为例（stage === 'beats' 返回前）
if (strict) {
  const ap = outline?.approvals?.beats;
  if (!ap || !thText(ap.askId) || !Number.isInteger(ap.at)) {
    p('骨架没有拍板凭据：outline.approvals.beats 缺 askId/at。'
      + '先用 ask_user_question 拿到答复，再 node novel-outline.mjs approve <outline.json> --stage beats --ask-id <callId>');
  }
}
```

**强绑定（Q-H3 选定）**：`askId` 必须是**插件的 `ask_user_question` callId**（形如 `call_00_xxx|uuid`）。

```
为什么选强绑定：能跨系统核对"人真的答过"——插件在 askLedger 里存了这个 callId，
                shuohao 写进 JSON 的 askId 与它对得上，才算真凭据。
代价：shuohao 离开插件后无法生成这个值 ⇒ 自包含失效（见 Q-L）。
```

#### Q-L：明确声明为 fork

| 项 | 决定 |
| --- | --- |
| 立场 | **明确声明为 fork，接受分叉**，不假设这些改动能回上游 |
| 落点 | 拷贝到 `<包>/skills/` 的副本里放 **`FORK.md`**：列出相对上游改了哪 11 处、为什么、怎么重应用 |
| 上游升级 | 按需重应用（`FORK.md` 里有逐处 diff 锚点）；**不自动同步** |
| `syncBundledSkills` 的影响 | 副本内容与"源"（= 本插件 `skills/`）一致就正常刷新；与上游 shuohao 不一致是**预期的**，`FORK.md` 写清即可 |

#### Q-M：strict 默认开

```js
// 每处：strict 缺省 true；--no-strict 可关（给"单独拷走"的场合留一条退路）
const strict = flags.strict !== false
```

| 行为 | 无 `approvals` 字段 | 有合法 `askId` |
| --- | --- | --- |
| `validate --stage beats`（默认） | **exit 1** | 通过 |
| `validate --stage beats --no-strict` | 通过（今天的行为） | 通过 |

**自测影响（必须同步改）**：`novel-outline` 的 186 条断言里涉及 `validate` 行为的，要么补 `--no-strict`，要么补上 `approvals` 夹具。**这是 11 处里工作量最大的一块**，建议先拿 `novel-outline` 做样板，验证通过后再复制到其余 10 处。

### 10.6 Q-I：`audio:'na'` 记录但不强制

| 项 | 决定 | 说明 |
| --- | --- | --- |
| 本期 | **不强制 ask 回执**，保持现状 | 14 段写 `na` 的现状不变 |
| 但记下来 | `canvas_record_check` 的 `checks.audio='na'` 进账本时打标记 `audioUnverified: true` | 只读审计能区分"人听过"与"AI 代写" |
| 未来 | **可做自动检测**（静音检测 / 音轨存在性 / 响度）—— 届时 `na` 由检测结果替代 | 本期不做 |

> 与 Q-H3 的取舍不同：Q-H3 选了**强绑定强制**，Q-I 选了**记录不强制**。理由：音频目前**没有可靠的自动判据**，强行要求回执只会制造"AI 自己去编一条 ask"的诱因；而骨架拍板有确定的 JSON 落点，可以真校验。

---

## 10.7 期 0 执行记录（已完成，2026-11-25）

| 动作 | 状态 | 证据 |
| --- | --- | --- |
| 归档 11 个 skill 到 `docs/archive/bundled-skills-v1.20/` | ✅ | 89 个文件；归档索引 `README.md` |
| 归档完整性校验 | ✅ | 11 个目录**逐字节一致**（sha256 逐个比对） |
| `rm` 11 个 skill，只留 `skill-dryrun-debugger` | ✅ | `<包>/skills/` 只剩 1 + 7（新拷入） |
| 拷入 shuohao 七件 | ✅ | 与上游 `8af10e0` **逐字节一致**；`config.local.json` 已剔除并进 `.gitignore` |
| 加 `.dsh-studio-manifest` 版本戳（7 个） | ✅ | `syncBundledSkills` 端到端实跑：装出 8 个，冲突 0 / 错误 0 |
| 写 `skills/FORK.md` | ✅ | 立场（明确 fork）+ 11 处待实施改动清单 |
| 删 `smoke-skill-contract.mjs` / `smoke-image-prompt-skill.mjs` | ✅ | 从 `package.json` 的 smoke 链一并移除（60 步 → 58 步） |
| `smoke-capability-contract` 3 条 skill 断言改查 GUIDANCE | ✅ | 69 通过 |
| `smoke-skill-gates` §[8] 改为「七份在/合法/门集与 note 一致」 | ✅ | 67 通过（`reason` 逐份不同是设计如此） |
| `smoke-skill-sync` 改为按目录集合比对 | ✅ | 15 通过 |
| `skill-check.mjs` 的 `--selftest` 样本从 `video-generate` 换成 `skill-dryrun-debugger` | ✅ | 24/24 通过（**该脚本不在 smoke 链里，是顺带修的**） |
| GUIDANCE skill 指针改指 shuohao 管线 | ✅ | — |
| `USER-MANUAL` 第 5/6 章加变更提示 | ✅ | 保留原文作历史参考 |
| `skill-gate-manifest-design.md` 更正 `h3`/`config` 过期说法 | ✅ | 加 ⚠ 更正块 |
| `CHANGELOG` 记录下线 + 老用户提醒 | ✅ | 含"孤儿回收会自动删 11 个目录"的提示 |
| 全量 `npm run smoke` | ✅ | **EXIT=0** |

### 期 0 顺手修掉的两个既有问题（不属于本次改动引入）

1. **`smoke-skill-dryrun` 的 fixture 早就跑不通了**。它一直靠「fixture 失败 → 回退到内联最小场景」掩盖：
   - 两个 `kind: user` 步骤缺 `ask` → `canvas_approve` 没有回执可绑定 → `sceneCard` 从未定义 → 整个 40 步链路 exit 2
   - 6 处 `canvas_approve` 都只能绑到同一个 `S3.9.user` → 违反「主体匹配 + 晚于产物」而失败
   - 一条 `deny` 期望写的是旧文案「H3 结构化」（V2 已改成「提示词契约校验未通过」）

   **修法**：给两个 user 步骤补 `ask`；给每个 approve 插一个专属 user 步骤；更新过期期望；`coverage.require` 清空（skill 换名后 STEP 语义不对应）。
   现在 **fixture 真跑通，`verdict: pass`**，`smoke-skill-dryrun` 109/109。
   ⚠️ 这意味着：**`skill-dryrun` 这条链此前一直没有真正验证过 40 步全流程**，现在才开始验证。

2. **`skill-check.mjs --selftest` 在被删 skill 上硬编码**（`video-generate`）。已改指 `skill-dryrun-debugger`（自带 skill 里唯一引用插件工具的那种，能同时验证"工具名能在注册表里解析"）。

---

## 10.8 期 1 执行记录（已完成，2026-11-25）

| 动作 | 状态 | 证据 |
| --- | --- | --- |
| 删 `GATE_PROFILES` / `inferFlow()` / `FLOW_VALUES` | ✅ | `lib/index.js` 只剩说明性注释 |
| `resolveGatePlan` 基线改常量（`CONTRACT_GATES` / `FLOW_GATES`） | ✅ | 无声明 → 只开 `h3` + `capacity`，来源标 `baseline` |
| 老项目迁移：`flow` 冻结成 `migrated:<flow>` 声明 | ✅ | 5 个 flow × 门集**逐位不变**；迁移幂等；未知值按 free |
| `flow` 移出 `BREAKING_FIELDS` | ✅ | 改门组合不再让产物失效 |
| 配置卡 / studio / 工具 schema 的 flow 清除 | ✅ | `preview-config-panel` 17 项通过（面板 18 → 17 行） |
| `h3` 缺省契约改为 `free`（3'） | ✅ | `smoke-capability-contract` 69 通过 |
| `capacity` 门（4'）：`length` 上下限硬校验 | ✅ | 124/294 放行；311 → `duration-over-max` |
| `plan` → `shotTable`（保留别名） | ✅ | `{plan:on}` 与 `{shotTable:on}` 等价 |
| 重写 / 改写 8 个 smoke | ✅ | 见 CHANGELOG |
| 顺带修复 `skill-dryrun` 40 步 fixture（既有问题） | ✅ | 46 步 / 33 检查 / `verdict: pass` |
| 全量 `npm run smoke` | ✅ | **EXIT=0** |

### 期 1 暴露的两条经验

1. **`canvas_set_state` 写任何配置都会把项目置 `configured=true`**。所以「未建配置卡」这个前提
   **没法用工具调用中途构造**——只能在画布还是空白时成立。为此给 dryrun 加了场景级
   `preset.project`（runtime 起来前写盘），这是构造这类前置条件的唯一干净办法。

2. **`capacity` 的上限必须网格化**。清单 `maxDurationFrames: 310` 与网格 `5+17k` 不同源，
   310 不是网格点；直接用 310 当上限会让 294 合法帧也通过、而 300 这种非网格帧给不出可用建议。
   正确做法：可用上限 = ≤ maxDurationFrames 的最大网格点（H3 → 294）。

---

## 11. 实施路线（分四期，每期可独立验收）

### 期 0 · 事实修正与本项目接入（1 天，零风险）

| 动作 | 验收 |
| --- | --- |
| 修正 `docs/skill-gate-manifest-design.md` §1/§3 关于 `h3`/`config`「常量不可关」的错误 | 文档与 `GATE_IDS` / `resolveGatePlan` 一致 |
| **归档 11 个自带 skill 到 `docs/archive/bundled-skills-v1.20/`**（D7） | 归档目录齐 11 份 + README 索引 |
| **`git rm` 11 个 skill，只留 `skill-dryrun-debugger`**（D4） | `<包>/skills/` 只剩 1 个目录 |
| 删 `smoke-skill-contract.mjs` / `smoke-image-prompt-skill.mjs`，改写 `smoke-capability-contract.mjs` 的 3 条 | `npm run smoke` 全绿（脚本列表同步更新） |
| **shuohao 七件拷进 `<包>/skills/`**（D3 只走 A） | 安装后 `~/.dsh/skills/` 多出七件，且都带版本戳 |
| 把 shuohao 七份 `gates.json` 采纳进本项目（`canvas_set_state(gatesFromSkill=…)`） | `canvas_get_state().gates.resolved` 八项与声明一致 |
| CHANGELOG 写明"11 个自带 skill 已下线，老用户机器上的副本会被孤儿回收" | 一句话即可，但**必须有** |
| 记录一份基线：`project.json` 的 `configRev` 分布、`ref_nodes` 结构 | 作为期 2 依赖图的对账基准 |

### 期 1 · **删除 `flow`** + 门的两类归属落地（1 周）✅ 已完成，见 §10.8

| 动作 | 验收 |
| --- | --- |
| 删 `GATE_PROFILES` / `inferFlow` / `FLOW_VALUES`；`resolveGatePlan` 基线改为常量 | `smoke-gate-plan` 重写后全绿 |
| 老项目迁移：`flow` 冻结成 inline 声明（§4.3.6） | **回归用例**：`flow:"story"` 的老 project 加载后 `resolved` 与删除前逐位相同 |
| `flow` 移出 `BREAKING_FIELDS`；删配置卡与 studio 的 flow 行/控件；删 `canvas_set_state(flow=…)` 参数 | `smoke-config-card` 断言 flow 不再出现；studio 截图对比 |
| `h3` 缺省契约改为 `free`（3'） | 新 smoke：无声明 + r2v + 三段式 prompt → 放行；声明 `i2va` → 正常校验 |
| `capacity` 门（4'）：`length` 上下限运行期硬校验 | 新 smoke：361 帧 → deny 并给最近可用帧数；310 帧 → 放行 |
| `config` 恒关后确认：无配置卡也能生成且不注入项目级缺省 | 新 smoke：全新画布 + 无声明 → 生成放行，`tier` 走工具缺省 |
| `plan` 门改名 `shotTable`（保留 `plan` 别名） | 老 `gates.json` 不报错 |
| `geography` + `space` → `spatial`（迁移 + 兼容） | 两个老键映射到 `spatial` 参数 |
| 新增 `gates:stats`（对插件门 deny 的统计） | 与 shuohao 的 `stats` 同一口径 |

**验收红线**：全量 `npm run smoke` 零回归；**旧项目门集逐位不变**；shuohao 实跑复现（14 段 → 成片）。

### 期 2 · 依赖图 + 失效现算（1–2 周，本期最重的部分）✅ 已完成，见 §11.5

| 动作 | 验收 |
| --- | --- |
| `edges[]` 派生（9 种 kind，全部从现有 `params` 推） | 对本次实跑的 `project.json` 能重建出正确图（44 图 → 14 片段 → 1 成片） |
| `staleness()` 纯函数（8 种 code） | 单测：改 `configRev` → 下游全部 stale；重渲一张图 → 其片段 stale 而其它不动 |
| 节点 `status` 三态 + UI 显示 | studio 里有视觉区分（不新增交互，本期只读） |
| `canvas_graph()` 工具 | agent 能问"哪些要重出" |
| `clips` 批准对 stale 片段自动失效 | smoke 用例 |
| `video_concat` 拒绝含 stale 片段（除非显式放行） | smoke 用例 |

**验收红线**：给实跑项目跑一遍，**必须复现出"`configRev` 2/6/7/8 四值并存"这条真实失效**；且不应把 96 个节点里**健康**的节点误标。

### 期 3 · 投影与回写（1–2 周）✅ 已完成，见 §11.6

| 动作 | 验收 |
| --- | --- |
| **数据集注册表 `datasets{}`**（jsonPath / rev / sha256） | 投影前能定位 JSON；回写后 rev+1 |
| `canvas_apply` 加可选 `source:{dataset,path,fields}` 参数（**Q-C：插件纯搬运**） | 传了 `source` 的节点在 project.json 里落 `params.source` |
| 投影器：`dataset → nodes`（幂等，`(dataset,path)` 作键，**Q-A 分层**） | 重投影两次，节点数不变 |
| 提示词节点 content **只存 `h3Prompt` 原文**（**Q-B**） | 与 JSON 逐字相等（投影那一刻） |
| 脏判定：编辑接口置 `dirty` + `baseHash` 比对（**Q-D**） | 改 content → dirty 有值；改回原值 → dirty 仍在但 hash 等于 baseHash |
| 回写器：**只做单边**，两边都改直接拒绝并列出冲突（**Q-E**） | ① 只画布改 → 回写成功；② 只 JSON 改 → 重投影覆盖；③ 两边都改 → 拒绝且列差异 |
| 投影时统计"投影即分叉"比例进 warnings（**Q-F 的低成本替代验证**） | 返回值里有该数字 |
| 回写器：`nodes → dataset`（只写 `dirty` 字段 + 冲突清单） | 改一个提示词 → 回写 → `storyboard.json` 只有那一条变 |
| `canvas_export_dataset` / `canvas_import_dataset` | agent 可调；UI 有按钮 |
| 报告接入（`params.reportFor`） | 六份报告都能"一节点一 HTML"进画布并随 ask 送达 |
| `pipeline.json` 管线清单 | 采纳时一次读完七件 |

**验收红线**：**跑通"画布改 v3 → 回写 → `render` 出报告里是 v3"**（本次实跑里 v3 被 v2 盖掉的场景必须消失）。

### 期 4 · skill 侧配合（与 shuohao 上游协商，非插件单方能定）

| 动作 | 归属 |
| --- | --- |
| 段时长上帧网格 | shuohao |
| `ref_roles` 结构化挂载口径 | 双方（插件读、shuohao 写） |
| `pipeline.json` | shuohao |
| `.gates.jsonl` 推广 | **不建议**（`AGENTS.md` 明令） |

---

## 11.5 期 2 执行记录（已完成，2026-11-25）

| 动作 | 状态 | 证据 |
| --- | --- | --- |
| 新增 `lib/graph.js`：`deriveEdges` / `staleness` / `analyzeProject` | ✅ | 纯函数、无 I/O；`smoke-graph` 29 项 |
| 边派生 9 种 kind | ✅ | 实跑 96 节点重建出 **143 条边**（ref 115 / prompt 14 / concat 14） |
| 失效判定：`config-changed` / `upstream-restale` / `upstream-replaced` | ✅ | 三态 ready / stale / blocked |
| 失效**读取时现算、不落盘**（D6） | ✅ | 上游修好 → 下游自动恢复（`smoke-graph` §5、`smoke-graph-guards` §6） |
| `canvas_approve(clips)` 拒绝失效片段 | ✅ | 新增 `allowStale` 参数（默认 false） |
| `video_concat` 拒绝含失效片段 | ✅ | 新增 `allowStale`；**守卫放在素材解析之前**（否则会被"媒体文件不存在"抢先） |
| 新增 `canvas_graph` 只读工具 | ✅ | 全图汇总 / 单节点上下游 + 失效原因 |
| 全量 `npm run smoke` | ✅ | **EXIT=0**（62 步，含 2 个新测试） |

### 期 2 实施中发现的三条

1. **`configRev < breakingRev` 是错判据**。节点记的是"我生成时配置的 rev"，而 `breakingRev`
   是"最近一次破坏性变更的 rev"且**不复位**——一个在破坏**之后**才生成的节点，configRev 仍可能
   小于 breakingRev。正确判据要看"那次破坏性变更在本节点生成时是否已发生"。
   为此新增**配置台账** `settings.meta.configHistory`（每次破坏性变更追加 `{rev, at, fields}`）。

2. **老项目没有台账 → 保守判 ready 是对的**。实跑那份 96 节点是期 2 之前产生的，没有
   configHistory；此时不能凭空说它们过期（误标率 0%）。有台账之后判定才精确。

3. **守卫的顺序也是契约**。`video_concat` 的失效守卫一开始放在素材解析之后，结果被
   "媒体文件不存在"抢先——用户看到的是一个次要错误，而不是"这段已失效"。
   **根本性的检查必须排在前面**。

---

## 11.6 期 3 执行记录（已完成，2026-11-25）

| 动作 | 状态 | 证据 |
| --- | --- | --- |
| 新增 `lib/dataset.js`：JSON Pointer 读写 / 稳定指纹 / 脏判定 / 回写 | ✅ | 纯函数 + 受控 I/O；越界拒绝 |
| `project.datasets` 注册表（`jsonPath` / `rev` / `sha256`） | ✅ | 原子写回（tmp + rename） |
| `canvas_apply` 加可选 `source:{dataset,path,fields}`（**Q-C 插件纯搬运**） | ✅ | `smoke-dataset` 17 项 |
| 节点落 `params.source = {dataset, path, fields, baseHash, baseRev}` | ✅ | 文本与媒体节点都支持 |
| 新增 `canvas_import_dataset`（登记 + 投影，**Q-B 只存字段原文**） | ✅ | 重投影按 `(dataset,path)` 幂等 |
| 新增 `canvas_export_dataset`（回写，**Q-A 字段级 / Q-E 单边**） | ✅ | 冲突直接拒绝；`dryRun` 只算不写 |
| 脏判定 a+b（**Q-D**） | ✅ | 编辑接口置 `dirty` + `baseHash` 指纹兜底，两条都验过 |
| 全量 `npm run smoke` | ✅ | **EXIT=0**（63 步） |

### 期 3 实施中发现的两个真问题

1. **`canvas_write_node` 会丢掉节点原有的 `params`**。它每次都**新建**节点对象再替换进数组，
   于是 `params.source`（以及任何别处写入的 params）在"用工具改一个已有节点"时被静默清空——
   回写链就此断开。这个 bug 在期 3 之前不可见（那时没有跨调用的 params 依赖），
   有了 `source` 之后立刻变成必现问题。已修：重建时继承上一版 params。

2. **媒体节点的 `path` 语义与文本节点不同，但坐标可以共用**。
   文本节点：`source` 是**回写锚点**（改 content → 写回 `fields`）。
   图片/视频：`source` 是**失效锚点**（JSON 对应格变了 → 标记 stale，但不自动重画，见 D6）。
   两者用同一条 `(dataset, path)`，所以依赖图与回写**不引入第二套坐标**。
   已验：媒体节点标题变了仍按数据坐标原地更新，不新建。

---

## 12. 风险与未决问题

| # | 风险 | 影响 | 对策 |
| --- | --- | --- | --- |
| **R1** | 依赖图误标过多 → 用户不再信"stale"标记 | 这个功能等于作废 | 期 2 的验收红线就是"不误标健康节点"；判据保守但**分级**（`stale` 一定要重出 / `suspect` 建议看一眼） |
| **R2** | **skill 可见性撞车**：项目级 `.dsh/skills/` + `~/.dsh/skills/`（插件装的）+ `~/.claude/skills/`（本次实跑里 `gen-frames.mjs` 直接 import 了 `/Users/seiue/.claude/skills/character-refs/scripts/models.mjs`） | 同名 skill 三个版本并存，模型可能用旧版；`character-refs` 的 `config.local.json` 也存在两份 | 期 0 先做**可见性审计**（列出三个根下所有同名 skill 与版本）；长期靠 `docs/skill-profiles-design.md` 的 profile 方案 |
| **R3** | 回写冲突（人改画布 + skill 重跑同时发生） | `storyboard.json` 被盖 | `baseRev` 检查 + **冲突清单让用户选**，不自动合并 |
| **R4** | 门收敛改了缺省行为 | 老项目体验变化 | `plan` 退出缺省只影响"没有 `gates.json` 的项目"；自带 skill 全部已声明 |
| **R5** | 画布 `schemaVersion` 1→2 | 迁移出错丢节点 | 只在**首次写节点**时升级；加载时不写盘；迁移函数纯函数可单测 |
| **R6** | 投影/回写需要一个"绑定层"，而绑定信息只有 skill 懂 | 插件会开始认识 `storyboard.json` 的结构 | 绑定由**投影时自动生成**（投影知道自己投了哪一段），插件只存 `path` 字符串不解析语义 |
| **R7** | shuohao 的 `report.mjs` 与画布 UI 可能视觉冲突 | 用户看到两套风格 | 报告以 iframe/文件形式**原样**呈现，不复刻 |
| **R8** | 本期不解决"口型/唇形同步" | 成片对白镜口型不保证 | 这是 shuohao 明确划出去的层，插件侧无能力补；记录为已知边界 |

### 已拍板

| # | 问题 | 决定 | 落地位置 |
| --- | --- | --- | --- |
| **D1** | 片型 flow 能否移除？ | **直接删除**（三问全为是：它等于门组合、本质是 skill 差异、画像可被 `gates.json` 完全表达） | §4.3 |
| **D1-a** | 删除后缺省门集是什么？ | 契约门恒开（`h3` 降为"不猜"、`capacity` 新增），流程门恒关 | §4.3.4、§10.1 |
| **D1-b** | 老项目怎么办？ | `flow` 值冻结成一份 `migrated:<flow>` 的 inline 声明，门集逐位不变 | §4.3.6 |
| **D1-c** | `flow` 还算破坏性变更吗？ | **不算**，移出 `BREAKING_FIELDS` | §4.3.5 |
| **D2** | 数据层 | **混合：JSON 真相 + 画布投影 + 双向回写** | §3.3、§5 |
| **D3** | skill 怎么进项目 | **只 A：随插件分发**（`syncBundledSkills()`），不做项目级 B、不做外部引用 C | §8.1 改写 |
| **D4** | 自带 11 个 skill | **删 11 个，只留 `skill-dryrun-debugger`**；删前先归档 | §8.2 改写 |
| **D5** | `shot` 门归类 | **流程门，默认关**（严格贯彻门权交给 skill） | §10.1 改写 |
| **D6** | 失效策略 | **只标记，不自动重渲**（现算、不落盘） | §6.3 |
| **D7** | 删除前是否归档 | **先归档再删** | §8.3 新增 |
| **D8** | 删完之后的三类知识归属 | **H3 提示词结构归 shuohao（重叠）**；**运镜词表、3D 白模用法按实验功能归档**；blockout 脚本保留 | §8.4 |
| **Q-A** | `params.source.path` 粒度 | **分层：节点级 path + 字段级 dirty** | §5.1b |
| **Q-B** | 提示词节点 content | **只存 `h3Prompt` 原文**，一字不多（批注另开节点） | §5.1b |
| **Q-C** | path 由谁给 | **B：调用方显式给，插件纯搬运**，不解析 JSON 结构 | §5.1b |
| **Q-D** | 脏判定 | **a+b：编辑接口置 dirty + `baseHash` 指纹兜底** | §5.1b |
| **Q-E** | 回写冲突 | **只做单边**；两边都改 → 拒绝回写并列出冲突 | §5.1b |
| **Q-F** | 先验证还是直接实现 | **跳过只读校验，直接实现**；投影时顺手统计"投影即分叉"比例当低成本验证 | §5.1d |
| **Q-G** | `project.json` 定位 | **账本：永不丢弃**（不是工作台） | §5.1e |
| **Q9** | `gates.json` 加严能力 | **保留**（skill 可打开插件默认不给的门） | §4.4 |
| **Q-H1** | 确认点是否合并 | **不动确认点，只把默认 `reviewMode` 改为 `batch`** | §10.3 |
| **Q-H2** | 三套批准凭据 | **合并凭据 + staging 改用画布编辑（内嵌现有报告 iframe）** | §10.4 |
| **Q-H3** | shuohao 的 ⛔ 拍板点（**11 处**） | **方案 2b：改 shuohao 脚本，强绑定 `askId`，11 处全加** | §10.5 |
| **Q-I** | `audio:'na'` | **记录但不强制回执**（未来可做自动检测） | §10.6 |
| **Q-J** | 账本连带改动 | **只改存放位置**；依赖图独立文件与交付包留到下一期 | §5.1e |
| **Q-K** | staging 画布编辑形态 | **内嵌现有 report.html（iframe），最小改动** | §10.4 |
| **Q-L** | shuohao 副本的 fork 立场 | **明确声明为 fork，接受分叉**（`FORK.md` 记录改了什么） | §10.5 |
| **Q-M** | strict 默认值 | **副本里默认开**（无 approvals 字段就 `exit 1`） | §10.5 |

> **本轮全部决策点已闭合**（D1–D8）。`shot` 归类由 D5 解决，`config` 门由 D1 自动解决，三类知识归属由 D8 解决。

### 唯一保留的待确认项（不阻塞开工）

| # | 问题 | 我的建议 | 备选 |
| --- | --- | --- | --- |
| **Q9** | `gates.json` 要不要保留「**加严**」能力（skill 打开插件默认不给的门）？ | **保留**——shuohao 未来若要 `spatial` / `shot` 强门，不用改插件；现有 `smoke-skill-gates` [4] 已有用例 | 只允许关不允许开（更简单，但堵死扩展，且删掉一条已有测试） |

> 这条不影响期 0–1 开工——它是"要不要删一个已有能力"，可以在期 1 删 flow 时顺手定。

---


## 13. 附录：证据索引

| 结论 | 证据位置 |
| --- | --- |
| 七份 `gates.json` 逐字相同 | `shuohao-skills/skills/*/gates.json`（`note` 字段自述"共用同一份门声明"） |
| `character-refs` 过期现算、只标不删 | `skills/character-refs/scripts/core.mjs:363-398`；`references/schema.md`「过期」节 |
| storyboard 18 道门含 `h3-alignment` / `camera-phrase` | `skills/novel-storyboard/scripts/novel-storyboard.mjs:527-620`；实跑 `.gates.jsonl` 的 `camera-phrase` 失败记录 |
| shuohao 语义是「多关键帧分段钉时刻」 | `storyboard.json` 的 `cuts[].frame` + `h3Prompt` 首行 `Picture k … aligns with the X.XX-second mark` |
| 插件实跑用 `r2v` + 6 张参考图 | `~/Workspace/shuohao-claude/canvas/session-4817bf71…/project.json` → 节点 `E01-02 片段` 的 `params.type / ref_nodes / prompt` |
| 插件侧 `r2v` 已支持多参考图 | 同上；`docs/ARCHITECTURE.md` §4.2 |
| 干净的 shuohao 运行产物 | `~/Workspace/shuohao-test2/聂小倩-短剧`（`manifest.json` 14 段、`package/E01-xx/{f*.png,prompt.md,frames.md}`、`video/`） |
| 关键帧 1664×928（与插件 `emptySD3` 网格一致） | `package/E01-*/f*.png` PNG IHDR 实测 |
| 成片时长/分辨率差距 | 交付单原文「fast 档按帧网格向上取整，成片比分镜时长多约 5 秒」；`video/E01-01.mp4` = 1366×768 / 10.13s |
| `check_shot_plan` 对 shuohao 产物的判定 | 本次实跑：1 集 / 10 段，**9 段 off-grid 或 over-max**（帧网格 `5+17k ≤ 310`）；提示词部分在声明 i2va 后 0 错误 |
| 门的 8 → 6 依据 | `lib/index.js:811-1300`（`GATE_PROFILES` / `GATE_IDS` / `resolveGatePlan`）、`:5719-7520`（7 个监听器） |
| 画布 `project.json` 结构 | `lib/index.js:717-780` |
| `configRev` 四值并存（真实失效已发生） | 实跑 `project.json` 中节点 `params.configRev` ∈ {2, 6, 7, 8} |
| skill 可见性撞车 | `gen-frames.mjs` 里 `import … from '/Users/seiue/.claude/skills/character-refs/scripts/models.mjs'` |
| 技能扫描根与 rank | `docs/skill-profiles-design.md` §1（宿主源码实测） |
| 文档关于 `h3`/`config` "不可关"的说法已过期 | `docs/skill-gate-manifest-design.md` §1 表 / §3.1，对照 `lib/index.js:837, 1024` |
| 注入的 `layer.patch` 与 `resolveGatePlan` | `lib/index.js:866-913`（严格合并 OR + 手动覆盖） |

### 附：本次实跑与干净运行的对照（值得注意）

| 项 | shuohao-test2（Claude 驱动，外部视频服务） | 插件实跑（session-4817bf71） |
| --- | --- | --- |
| 分镜图 | 44 张 / 1664×928 / **全部** | 50 张（含 3 张批次单）/ 插件自己的网格 |
| 视频 | 仅 E01-01（1366×768 / 10.13s） | **14 / 14**（fast 832×480）+ 成片 1080p |
| 时长 | 分镜 117.3s | 成片 122.67s（多 5.4s，帧网格取整） |
| 门的拦阻 | `.gates.jsonl` 1 次失败（camera-phrase） | 7 道流程门零拦截 |
| 已知问题 | 金锭形制、台词未听核 | E01-01 最弱、画幅时长、画质、金锭、台词未听核 |

**这张表就是"融合"要解决的问题清单**：不是谁替代谁，而是把两边的强项拼起来——shuohao 的结构确定性与报告，插件的批量生成、自检与拼接。
