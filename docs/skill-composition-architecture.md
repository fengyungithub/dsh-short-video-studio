# Skill 组合架构：story 框架 × 可插拔扩展（风格 / 运镜 / 提示词）

> 日期：2026-11-10 ｜ 状态：**部分拍板（2026-11-18）**——camera 项已定（见 §9 与 [camera-direction-design.md](camera-direction-design.md)），P0/P1/P3 仍待排期 ｜ 范围：`story-short-generator`（下称 **SSG** / 框架）与它的扩展生态
> 问题：**SSG 如何与其他 skill 配合？"新增一种风格""要做运镜"这类能力，怎么插进 SSG 的框架里？**
> 先读：[短剧三 skill 结构分析](short-drama-skills-structure-report.md)（层级与交接的既有结论）、[ARCHITECTURE.md](ARCHITECTURE.md)（插件分层）、[USAGE-ROUTING.md](USAGE-ROUTING.md)（触发词重叠）。

---

## 0. 结论速览

把 SSG 从「一个什么都写的 958 行 skill」改成「**一个框架 + 三类扩展**」：

| | 现在 | 目标 |
|---|---|---|
| SSG 的角色 | 流程 + 规则 + 7 套风格 + 选型表 + 负向矩阵，全在一个文件里 | 只保留**流程 / 门 / 装配顺序 / 硬约束**（≤860 行） |
| 新增一种风格 | 改 **5 处** + 加 1 个文件（§1.2） | 改 **1 处** + 加 1 个文件；**SSG 正文 0 行改动** |
| 运镜这类能力 | **没有插槽**，只能塞进「镜头描述」散文 | 内容通道的**保留子槽** `CAM:`（与「音频与对白轨」同构的 key:value） |
| 校验 | 无（`style` 是自由字符串，写错静默无锁渲染） | 契约 front-matter + lint + **运行期指纹** + provenance |

**五条决策（本方案的核心）**

- **D1 · 三类接法，用三个判据选**：层（Owner）/ 能力（Capability）/ 知识包（Pack）。**风格是"参数"不是"入口"**，所以风格**不做成独立 skill**（见 §2.1）。
- **D2 · 三通道模型**：容器（prompt 结构，例 `h3-prompt-writing`）/ 内容（运镜、叙事、对白风格）/ 渲染（视觉风格）。固定装配序：**容器骨架 → 内容内嵌 → 渲染锁 A/B/C → 负向尾句**，冲突按通道裁决（见 §2.2）。
- **D3 · 扩展只填保留子槽，不动七列 / 门序号 / 硬约束**。运镜写进 `镜头描述` 的 `CAM:` 行，**不加第八列**（理由见 §6 冲突矩阵）。
- **D4 · 用户扩展必须放在 skill 目录之外**。往 `~/.dsh/skills/story-short-generator/` 里加文件会改变目录哈希 ⇒ 插件判定"用户改过"⇒ **从此不再随插件升级**（`lib/index.js:7966-7975`）。
- **D5 · 每个扩展带契约 + lint + 出处**：front-matter 声明插槽/版本/锁段/约束，`npm run smoke` 里一条脚本校验，`state` 与镜头表头记 `style@ver · camera@ver`。

**一句话**：**框架管「门 / 契约 / 顺序 / 硬约束」，扩展管「词表 / 片段 / 证据」；扩展永不新增门、永不改列、永不复述框架规则。**

---

## 1. 现状：三种接法已经存在，但没有一份契约

### 1.1 已落地的三种接法

| 机制 | 现有实例 | 接法 | 契约载体 | 缺什么 |
|---|---|---|---|---|
| **层委托** | `short-drama-series-production` ↔ SSG；`short-drama-series-writer` | `skill` 工具 + 唯一交接物 | `schemas/episode-package.schema.json` + `scripts/smoke-skill-contract.mjs`（实测 61 条断言） | ——（**唯一有 schema 的一类**，可当模板） |
| **能力委托** | `h3-prompt-writing`（SSG 在 STEP 7 调它重写 prompt） | `skill` 工具 + 条件启用（工作流前缀 `minimax-h3-`） | `references/studio-mapping.md` + 段名校验（`lib/index.js:4645-4745`）+ `[PROMPT_FALLBACK]` 逃生阀 | 无 `frameworks:` 声明、无版本、无"写回位置"契约 |
| **知识包** | `references/styles/*.md` × 7 | 直接 `read` 文件 | 8 段固定格式（`style-selection.md` §5） | 无 front-matter、无 lint、**`id` 不校验**、加一套要改 5 处 |

> 结论：**shape 是对的，缺的是"契约"这一层**。层委托已经证明「schema + smoke 断言」这套能跑；能力委托已经证明「适配节 + 条件启用 + 逃生阀」这套能跑。把同一套做法下沉到知识包，就是本方案。

### 1.2 现在新增一套风格要改哪 5 处（实测清点）

| # | 位置 | 内容 | 漏改的后果 |
|---|---|---|---|
| 1 | `SKILL.md:65-71` | 7 行风格清单表 | 模型看不到新风格 |
| 2 | `references/style-selection.md:12-18` | 选型表（适用题材 / 推荐档位 / 一致性压力） | 选型时推荐不出来 |
| 3 | `references/style-selection.md:62-69` | 「负向要按风格取反」矩阵 | **负向自洽检查失效 → 风格自相矛盾**（最贵的一处；P0 下沉进 pack 的 `negatives`） |
| 4 | `references/style-selection.md:105-113` | §7 实测状态表 | 证据状态未知，被当成已验收 |
| 5 | `references/single-film-mode.md:12` | STEP 0 选项卡的选项串 | **用户根本选不到新风格** |
| 6 | `references/styles/<id>.md`（新） | 8 段正文 | —— |

⇒ 这套"复制粘贴式扩展"没有任何 lint 能兜住。第 5 处最容易漏：文件写得再好，选项串没加就等于没做。

### 1.3 四个结构性缺口

- **G1 · 无契约**：风格文件没有 front-matter，机器读不出「提供哪几段锁 / 适用哪些产物 / 证据到哪一档 / 版本号」。
- **G2 · 无作用域**：`canvas_set_state(style=…)` 是**自由字符串**（`lib/index.js:6161` 的描述写着"7 套之一"，但不校验）⇒ 写错 id 不报错，**直接无风格锁渲染**，成片风格散掉才发现。
- **G3 · 无内容通道**：运镜 / 叙事节奏 / 表演风格这类"内容侧"知识**没有插槽**——它不属于 `style`（不是渲染基调），也不属于 `h3`（不是段落结构），今天只能揉进「镜头描述」散文里，无法校验、无法复用、无法单独换。
- **G4 · 无出处**：成片交付后回答不了「这条片子用的哪版风格锁、哪版运镜规则」；重跑/复现时无从对齐。

---

## 2. 组合模型

### 2.1 三类接法 + 三个判据

```
               用户会不会单独调用它？（"只写提示词" / "整部剧"）
                          │
         会 ──────────────┴────────────── 不会
          │                               │
   需要独立版本 / 证据 / 可执行件？      它只是"一组参数"？
          │                               │
  是 ─────┴───── 否                 →  知识包（Pack）
   │             │                       例：styles/*.md
  层（Owner）  能力（Capability）        接法：直接 read + front-matter
  例：production / writer               代价：0 目录预算 / 0 路由风险
  接法：skill 委托 + 单一写者 + schema
```

| 判据 | 层（Owner） | 能力（Capability） | 知识包（Pack） |
|---|---|---|---|
| 用户会单独调用吗 | 会（"整部剧" / "只要剧本"） | 会（"只写提示词" / "这段运镜改改"） | **不会**（只会说"我要赛博朋克风"） |
| 需要独立版本 / 证据 / 可执行件 | 是（状态文件 / 成本 / 门） | 是（规范文件 / 脚本 / 失败回退） | 否（1 个 md） |
| 体积 | 大（>300 行） | 中（100–300 行） | 小（60–150 行） |
| 接法 | `skill` 委托 + **单一写者** + 交接 schema | `skill` 调用 + `## 插件对接` 节 + 条件启用 | 直接 `read` + front-matter 契约 |
| 落点 | 独立 skill | 独立 skill | 框架 `references/` 下 |
| 现有实例 | production / writer | `h3-prompt-writing` | `styles/*.md` × 7 |

**反直觉但关键的一条：不要让每套风格成为一个 skill。**

- 技能目录只把 `description` 前 500 字给模型（见 [结构分析](short-drama-skills-structure-report.md) P2-4）——7 套风格各占一条会把路由预算吃光，而 story 自己的片型门已经在这个窗口里很挤了。
- 用户从不会说"我要用 `cyberpunk-neon` skill"，他会说"**我要赛博朋克风**"。**风格是参数，不是入口**。
- 独立 skill 的正当理由只有三个：**自带可执行件**（LoRA 下载 / 调色脚本 / 参考帧库）、**自带证据体系**（要独立抽卡报告与版本）、**需要单独的状态与批准门**。三者都没有 ⇒ 它是包，不是 skill。

> 反过来：**运镜**三条里命中第一条的一半（用户会说"运镜太死了"），所以它可以是**能力**，同时保留"包"形态给只想用词表的人。见 §9。

### 2.2 三通道 + 固定装配序

```
   ┌─ 容器 container ──────────────────────────────────────────────┐
   │ prompt-structure（h3-prompt-writing）                          │
   │ 输入：镜头表行 + 分镜章节 + 参考绑定 + 音频模式 + 字幕开关        │
   │ 产出：Ref2VA 六段式 / I2VA·FL2VA 三段式（= 骨架）                │
   └──────────────────────────────┬────────────────────────────────┘
                                  │ 骨架
   ┌─ 内容 content ───────────────▼────────────────────────────────┐
   │ camera / narrative：写进骨架内部（[Shot N] 镜头子句 / CAM 行）  │
   └──────────────────────────────┬────────────────────────────────┘
                                  │ 完整正文
   ┌─ 渲染 render ────────────────▼────────────────────────────────┐
   │ style：锁 A → 锁 B → 锁 C（只追加在骨架之后，逐字复制）          │
   └──────────────────────────────┬────────────────────────────────┘
                                  ▼
                        负向尾句（框架提供）→ 提示词库 SXX 提示词（分档）
```

**装配序是硬规则**（`style-selection.md` §3 已有"后缀追加在 H3 结构化 prompt 之后"，这里升级为全通道契约）：

1. **容器先定骨架**——段名是机器校验目标（`lib/index.js:4645-4745` 按 `^\s*段名\s*:` 判缺段并 deny）。
2. **内容在骨架内部写**——camera 写 `[Shot N]` 的镜头子句，**不许在骨架外另起段落**。
3. **渲染锁只追加在骨架之后**——A → B → C（顺序固定，便于指纹比对）。
4. **负向尾句最后**——框架提供；扩展不得重复（重复会稀释权重）。

⇒ 结构上消灭两类冲突：**两个内容扩展不会互相改写同一句话**（各写各的子槽），**渲染扩展无法篡改内容**（只能尾部追加）。

### 2.3 边界

| | 框架（SSG 正文） | 扩展 |
|---|---|---|
| 拥有 | 步骤顺序、人工门清单、硬约束（G-ref / tier / 一镜一说话人 / ≤15s / 续接链 / 七列）、装配序、失败梯度 | 词表、风格锁片段、负向清单、证据、写回格式 |
| 不得写 | 具体词表 / 某套风格的锁 / 某个运镜手法 | **门、七列、tier 定义、`canvas_*` 工具契约** |
| 改动的频率 | 低（架构级） | 高（每加一套风格 / 一种手法） |

---

## 3. 扩展点清单（slot registry）

| slot | 基数 | 作用域 | 通道 | 必填 | 缺省 | **缺失/失败时** | 破坏性 | 契约 |
|---|---|---|---|---|---|---|---|---|
| `prompt-structure` | 1 | 项目 | 容器 | 条件（解析到 H3 实现时） | `h3-prompt-writing` | **自由格式兜底**（§5.4） | 否 | prompt v1（§10） |
| `style` | 1 | 项目 | 渲染 | **是** | `pixar-3d`（仅用户没意见时） | **停线问人**（禁止无锁渲染） | **是**：清全部批准 | style pack v2（§4.1） |
| `camera` | 0..1 | 项目 + **镜级覆盖** | 内容 | 否 | **`camera-direction`（默认自动开，可关）** | **降级 + 警告**（关掉退回散文规则） | 是：清 `shotTable` 及下游 | camera pack v1（§4.2） |
| `narrative` | 0..1 | 项目 | 内容 | 否 | `none` | 降级 | 否 | 复用 camera 模板 |
| `voice` | 0..1 | 项目 | 内容（音频） | 有对白**必答** | 不许默认 | 已有门控（`voice-audition.md`） | 是：受影响镜重渲 | 已在框架内 |
| `delivery` | — | 项目 | 后处理 | 是（STEP 0 已问） | `native` | —— | 否（可追加） | 已在框架内 |

**这张表最重要的列是"缺失时怎么办"**：今天三者都没区分——风格缺失静默无锁（最坏），h3 缺失有兜底，运镜压根不存在。分级失败是架构而非细节。

---

## 4. 契约

### 4.1 style pack v2（front-matter + 原有 8 段）

```yaml
---
contract: style/2
extends: story-short-generator
id: cyberpunk-neon            # 必须等于文件名，kebab-case
label: 霓虹赛博
version: 1.0.0                # semver；改锁 = 升 minor，改 DNA = 升 major
locks: [A, B, C]
applies_to:                   # 每类产物带哪几段锁（§4 取用表的机器可读版）
  character: [A, B]
  scene: [A, C]
  prop: [A]
  clip: [A, B, C]
  audition: [A, B]
  pencil: []                  # 铅笔图恒为 []
risk: [fast-multi-subject, neon-bloom, text-bake]
negatives:                    # 取代 style-selection.md §3 的跨风格「负向取反」矩阵
  require: [live-action photography]   # §4 的 fence 里必须出现 NOT <项>
  forbid: [photorealistic]             # §4 的 fence 里绝不能出现 <项>
evidence:
  image: {date: 2026-11-10, tier: balanced, verdict: pass}
  video: {date: null, tier: null, verdict: untested}
owner: <作者>
---
```

正文仍是 8 段（`style-selection.md` §5），但加**三条新硬要求**：

1. **§4 的锁必须是机器可提取的 fenced block，块首行 `[锁 A · 渲染基调]`**。理由：现在模型是"读散文然后手抄英文串"，**转述即漂移**；fence 化后生成端可以**逐字复制**，并且能在渲染前做**指纹校验**（§7 L2）。
2. **负向自洽下沉到每个 pack**：front-matter 的 `negatives.require / forbid` 取代 `style-selection.md:62-69` 那张手工维护的跨风格矩阵——矩阵每加一套风格就要人工补一行，且无法校验；下沉后由 lint 逐包交叉比对 §4 的 fence。
3. **§7/§8 的证据必须用词表值 `pass / fail / untested` + 日期**（今天靠散文，audit 读不出来）。

### 4.2 camera pack v1（`camera-direction`）

> **2026-11-18 拍板**：id 由 `camera-movement` 改为 **`camera-direction`**（含景别/机位/运动）；默认由 opt-in 改为**自动开启、可关**；决策规则、验收与验证方案见 [camera-direction-design.md](camera-direction-design.md)。**本节只保留契约，不重复规则**（规则单源在 skill 正文与 `references/`）。

```yaml
---
contract: camera/1
extends: story-short-generator
id: camera-direction
version: 1.0.0
scope: project                # project | shot（镜级覆盖时靠 state 里逐镜覆盖表）
fills: {cell: 镜头描述, slot: CAM, schema: cam/1}
constraints: [continuity-safe, one-move-per-shot, hook-aware, duration-aware, tier-aware, aspect-aware]
default: on                   # 新项目自动启用；「改规格卡」可关，关 = 退回散文规则
fallback: prose               # 缺失/关闭不停线，只降级
evidence: {shots: 11, verdict: pass, date: 2026-11-18}   # 6 镜 A/B + 3 竖屏 + 2 水墨，见 design doc §7.5
---
```

正文的 6 块（受控词表 / `CAM:` 格式 / 分配规则 / prompt 写回 / 续接交互表 / 反例）的**内容以 design doc §4 为准**；本文只要求这 6 块存在且可机检。

正文必须给齐 6 块：

1. **受控词表**（不许自由散文）：景别（ECU/CU/MS/MWS/WS/EWS）× 焦段（14/24/35/50/85）× 机位角（eye/low/high/dutch N°）× 运动（locked/push/pull/pan/tilt/dolly/orbit/handheld）× 速度（slow/mid/fast/ramp）× 收尾状态（settle/hold/continue/moving）
2. **`CAM:` 行格式**（≤120 字）：`CAM: <景别> <焦段> · <机位角> · <运动> · <速度> · <收尾>`
3. **分配规则**（每条都必须**可判定**）：
   - 景别交替：连续 3 镜不得同景别（现在 STEP 5 只有"应交替"的散文要求，无判定）
   - hook→运镜映射：`chase` → handheld+push；`reveal` → 缓推或环绕；`tender` → locked 或极缓推；`climax` → 一个明确的大幅运动
   - 时长-速度：≤3s 不用 orbit；≥6s 必须给一个中段运动变化（避免一镜到底的"死"）
   - **链内**：`接 S0x` 镜的**起始运动方向**必须等于上一镜的 `收尾`；只有 `起链` / `硬切` 才允许重置机位与方向
4. **prompt 写回格式**：CAM 如何展开成 `[Shot N]` 里的英文 camera clause（与 h3 `detailed_description` 对齐）
5. **与 `续接` 列四值的交互表**（`起链` / `接 S0x` / `硬切` / `锚定 S0x↔S0y` × 允许的运镜）
6. **反例**：跳轴、镜内切换、对比剪辑式的机位突变

### 4.3 三类共用的通用要求

- `id` 永久稳定（不随版本改；与资产库 id 同一原则）
- `contract:` / `extends:` / `version:` 必填
- **`constraints:` 必须显式列出"本扩展不改变哪些硬约束"**，lint 检查这 6 个词是否都出现：`G-ref / tier / 一镜一说话人 / ≤15s / 续接链 / 七列`
- 体积预算：单包 ≤150 行；超出拆 `references/` 子文件
- 黑名单（lint 拦）：工作流 id / 模型名 / tier 定义 / 门序号 / `canvas_*` 工具契约复述

---

## 5. 加载协议

### 5.1 查找顺序（lookup）

| 序 | 位置 | 说明 |
|---|---|---|
| 1 | `$DSH_SVS_EXTENSIONS` | 环境变量（与 `DSH_SVS_CONFIG` 同风格） |
| 2 | `~/.dsh/dsh-short-video-studio.json` 的 `extensionsRoot` | 插件配置文件（`lib/index.js:64-103` 已有配置优先级惯例） |
| 3 | `~/.dsh/short-video-studio/extensions/` | 默认用户扩展根 |
| 4 | `<skill>/references/{styles,camera}/` | 内置 |

**同名时用户版赢 + 日志**。理由见 D4：内置目录一旦被写就脱管，所以用户扩展必须走外置根（§11 P3 才需要改插件，P0–P2 纯文档层面即可）。

### 5.2 时序（何时读、读几次）

| 时点 | 动作 | 读什么 |
|---|---|---|
| STEP 0 | 选 style；**不问 camera（默认自动开，只在「改规格卡」里可关）** | **只读 `registry.md`**（索引，不含正文） |
| STEP 0 末 | `canvas_set_state(style=…, extensions={camera:"camera-direction@1.0.0"})`（关闭时写 `none`） | —— |
| STEP 1 | 项目简报写 **provenance 行** | —— |
| STEP 3 / 4 / 4.5 | 出卡 | style §1–3 + §5（按 `applies_to` 取锁段） |
| STEP 5 | 填 `CAM:` | camera 全文（**全片只读一次**） |
| STEP 5.5 | 跑 E1–E6（§9.4） | 扩展 `constraints:` 声明的判定规则 |
| STEP 6 | 分镜「镜头语法」子块（与 `CAM:` 逐字一致） | 只回读本镜 `CAM:` 一行 |
| STEP 7 | 装配 | style §4 的锁 fence（**逐字**）；CAM 的运动句放在 `[Shot N]` 构图之后 |

**禁止**：每镜重读 style / camera 文件。原因有二——上下文成本 × 镜数；且容易与已落库的提示词版本不一致（提示词库才是唯一 prompt 权威）。

### 5.3 上下文预算

| 项 | 现状 | 目标 |
|---|---|---|
| SSG 正文 | 958 行 | ≤860 行（风格表 / 负向矩阵 / 状态表外移到 registry） |
| 风格索引 | 散在 3 个文件（3 张表） | `registry.md` ≈ 30 行，**只在这一处加新风格** |
| 单风格读取量 | 60–90 行 | 同（fence 化后更短：散文里的锁说明可删） |
| camera pack | —— | ≤150 行；每镜只回读 `CAM:` 一行 |
| **新增第二个扩展的框架增量** | —— | **0 行**（这是本架构的核心指标） |

### 5.4 失败梯度（按 slot 分级，不是一刀切）

| 情形 | `style` | `camera` | `prompt-structure` |
|---|---|---|---|
| id 找不到 / 文件缺失 | **停线**，出选项卡（改选 / 用默认 / 给路径） | 降级 `prose`（= 关闭，退回散文规则）+ 警告 | 自由格式兜底 |
| 契约不符（缺段 / 缺锁 / lint 不过） | **停线**（不许无锁渲染） | 只警告（能力降级） | 校验失败 → deny（已有机制） |
| 与硬约束冲突 | 扩展让路 | 扩展让路 | 让路给模型无关兜底 |

> 为什么风格是"停线"而不是"降级到默认"：风格是**项目级破坏性选择**，静默换默认等于让用户拿到的片子与确认过的风格不一致——比停下来更贵。

---

## 6. 冲突与优先级

### 6.1 三条裁决原则

- **P1 · 硬约束 > 扩展**：G-ref / tier 采样 / 一镜一说话人 / ≤15s / 续接链 / 七列与门序号 —— 扩展只能**声明遵守**（`constraints:`），不能推翻。
- **P2 · 字段级独占**：同一子槽（`CAM:` 行、`对白`、`锁 A`）只允许一个写者；第二个写者被 lint 拦。
- **P3 · 通道隔离**：内容扩展不能写尾部锁；渲染扩展不能写 `[Shot N]`；容器扩展不能定义锁。

### 6.2 冲突矩阵（常见 6 种）

| 冲突 | 判定 | 处置 |
|---|---|---|
| 风格锁写 "NOT neon"，但运镜要求"霓虹反光地面" | 通道不同，**不冲突**；渲染锁最终生效 | 记备注，不改 |
| 锁 A 段混进角色词（服饰/皮肤/头发）或场景物件词 | 违反"渲染基调"定义（`style-selection.md` §3 实测：两向污染） | lint 拦：锁 A fence 命中角色词/场景物件词表 → 报错 |
| camera 要求在 `接 S0x` 镜开场硬切机位 | 违反链内约束 | 重写 `CAM:`，不许改表 |
| 两个 style id 同时选中 | 单选 | 拒绝，出选项卡重选 |
| 扩展想加**第八列「运镜」** | 契约拒绝 | 用 `CAM:` 子槽（见下方说明） |
| 扩展想加**一道人工门** | 契约拒绝 | 用 STEP 5.5 的 **E 项**（自动检查，不加门） |

> **为什么坚决不加第八列**：列头虽然按关键词定位（`lib/index.js:4963` 找 `镜头编号` + `音频与对白轨`，**技术上加列不会崩**），但会同时漂移 **5 个公共锚点**：七列命名（全流程文案）、集制作包「8 列镜头意图 → 7 列」映射、`smoke-skill-contract` 断言、分镜 §双绑定/四象限抽取规则、所有 reference 的引用文案。收益（多一个字段位）远小于代价，而 `镜头描述` 单元格本来就是富文本、可容 `CAM:` 行。
>
> **为什么不加门**：人工门数是**产品决策**且已被实测计数（单片 batch 28 张 / per-shot 38 张，见结构分析 §4.3）。扩展自己加门 = 悄悄把 28 变成 30，用户会在第三次被问同一件事时放弃流程。扩展只能提供**自动检查**。

---

## 7. 校验与治理

### 7.1 三层校验

| 层 | 谁做 | 内容 |
|---|---|---|
| **L0 人工** | 包作者 + 用户 | 抽卡：风格 1 场景 + 1 角色；运镜 3 镜 |
| **L1 契约 lint** | `scripts/smoke-skill-extensions.mjs`（新增，挂进 `npm run smoke` 长链） | 12 条规则，见下 |
| **L2 运行期留痕** | SSG 在 STEP 7 / STEP 8 | 提示词**指纹**、`state` provenance、镜头表头 provenance 行 |

### 7.2 L1 的 12 条规则

1. front-matter 可解析；`contract` / `extends` / `id` / `version` 齐
2. `id` == 文件名（`styles/<id>.md`），kebab-case
3. 段落齐：style = 8 段；camera = 6 块
4. 锁 fence 存在且块首行匹配 `^\[锁 [ABC] ·`
5. `applies_to` 覆盖 6 类产物；`pencil` 必须为 `[]`
6. `constraints:` 含六个硬约束词（§4.3）
7. **负向自洽**：front-matter `negatives.require` 每项在 §4 fence 里有 `NOT <项>`；`negatives.forbid` 每项在 §4 fence 里**不出现**（这条取代了原来手工维护的跨风格矩阵）
8. 体积 ≤150 行
9. 黑名单无命中（工作流 id / 模型名 / tier 定义 / 门序号）
10. 不复述 `canvas_*` 工具契约（正则黑名单）
11. `evidence` 值 ∈ `{pass, fail, untested}` + 日期格式
12. `registry.md` 与磁盘文件**一一对应**（多文件少登记、有登记无文件都报）

### 7.3 L2 运行期留痕（这条最能立刻止损）

- **风格锁指纹**：渲染前，本镜提示词库的 quality 段必须**逐字包含** `锁 A` fence 的前 40 字符（有 C 段则一并查）。不包含 ⇒ **不渲**，回 STEP 7 重新装配。
  ⇒ 这是把「风格锁真的加上了吗」从**纪律**变成**可验证**。今天这一步全靠模型自觉，正是风格漂移的主要来源。
- **provenance 行**：镜头表表头写一行
  `style: cyberpunk-neon@1.0.0 · camera: camera-direction@1.0.0 · prompt: h3-prompt-writing@1.0.1`
- **批准失效**：换 `style` = 破坏性 → 清全部批准（现有 `breakingRev` 机制纳入 style 即可）；换 `camera` → 清 `shotTable` 及其下游。
- **审计**：`npm run audit:session` 能读到 provenance（与现有审计脚本同一入口）。

### 7.4 治理（谁能写什么）

| 角色 | 可写 | 不可写 |
|---|---|---|
| 包作者 | 自己的 pack 文件 | 框架 SKILL.md / 门 / 七列 / 插件代码 |
| 框架维护者 | SKILL.md + registry + lint | 别人的 pack 正文 |
| 用户 | 扩展根下的 pack + 配置 | `~/.dsh/skills/*`（写入即脱管，D4） |

---

## 8. 实例 A：新增一套风格（`cyberpunk-neon`）

### 8.1 三种落地形态

| 形态 | 落点 | 改动 | 路由影响 | 推荐 |
|---|---|---|---|---|
| **A · Pack** | `references/styles/<id>.md` + registry 一行 | 1–2 个文件 | 无 | ✅ **95% 场景** |
| **B · 用户扩展根** | `~/.dsh/short-video-studio/extensions/styles/<id>.md` | 1 个文件 | 无 | ✅ 私藏 / 实验 / 未验收 |
| **C · 独立 skill** | `~/.dsh/skills/style-<id>/` | 1 个 skill + 适配节 | **占 500 字目录预算，与 SSG 抢路由** | ❌ 仅当自带 LoRA/脚本/独立证据体系（§2.1 三判据） |

### 8.2 A 形态的 6 步（P1 之后）

1. 复制 `references/styles/_template.md` → `<id>.md`
2. 写 8 段；**§4 锁必须 fence 化**（`[锁 A · 渲染基调]` / `[锁 B · 角色与表演]` / `[锁 C · 环境与氛围]`）
3. `registry.md` 加一行：`id / 中文名 / 适用题材 / 推荐档位 / 一致性压力 / 证据状态`
4. `node scripts/smoke-skill-extensions.mjs` 过（12 条）
5. **抽卡**：1 张场景卡 + 1 张角色卡（`balanced`）。**风格验收至少 `balanced`**——`fast` 下 4 套风格的脸都出现年轻化/中性化/Q 化漂移（`style-selection.md` §8 结论 2），只能验链路
6. **视频层**：1 条 5s `r2v` 单视图镜（seed 固定），抽中帧检视后填 §8 证据

**完成标准：SKILL.md 0 行改动**；`canvas_set_state(style="cyberpunk-neon")` 直接生效。这就是本架构要买的那个东西——**加新能力不改框架**。

### 8.3 骨架要点（`cyberpunk-neon` 的三个已知坑，写进 §7）

| 坑 | 现象 | 锁的处置 |
|---|---|---|
| 霓虹 → bloom 失控 | 光源糊成灰雾，细节全丢（`guofeng-xianxia` 踩过同款） | 锁 A 写 `only subtle controlled bloom at light sources` + 负向 `NOT heavy bloom glare / NOT milky haze` |
| 湿地面 → 文字反光烙印 | 招牌/UI 文字被当画面内容印进来（参考图零文字规则的同类风险） | 锁 C 只写材质（wet asphalt, reflective puddles），**不写任何可读文字**；负向加 `no readable signage text` |
| 写实脸 → 身份漂移 | 跨镜脸变（`cinematic-live-action` 是漂移最重的一套） | 建议 `quality` 打对白镜；锁 B 写具体骨相而不是"realistic face" |

---

## 9. 实例 B：运镜 skill（`camera-direction`）

> **2026-11-18 拍板**：命名定为 `camera-direction`（含景别/机位/运动）；默认自动开；决策规则见 [camera-direction-design.md](camera-direction-design.md)。本节只管它在组合架构里的位置。

### 9.1 它为什么不是"又一套风格"

| | `style` | `camera` |
|---|---|---|
| 回答什么问题 | **看起来像什么** | **镜头怎么动** |
| 通道 | 渲染（尾部锁） | 内容（正文） |
| 粒度 | 项目级 | 项目级 + **镜级覆盖** |
| 换掉代价 | 全片重渲（破坏性） | 只影响镜头表 → 分镜 → 片段 |
| 失败现象 | 风格漂移 | **跳轴 / 镜内切换 / 运镜与节拍错位** |

把运镜当风格 = 用渲染通道表达内容意图，**通道用错，装配序就失效**。

### 9.2 双模式（与 `h3-prompt-writing` 同构）

- **框架内模式**：SSG 在 STEP 5 加载。输入 = 镜头表行 + 场景卡地标 + `续接` 链 + 时长；输出 = 每镜的 `CAM:` 行，**写回画布镜头表单元格**。
- **独立模式**：用户直接 `/camera-direction`。输入 = 一段戏 / 一个 prompt；输出 = 运镜方案 doc；**不碰画布、不调生成工具**。

契约要求一个 `## 插件对接` 节（照抄 h3 的 `references/studio-mapping.md` 模式）声明：框架名 / 插槽 / 写回格式 / 禁用项。

### 9.3 写回位置：不改七列，填保留子槽

七列结构不变，`CAM:` 写在「镜头描述」单元格内部（`剧本依据` 行之后、每秒指令之前）：

```markdown
| S03 / 5s | ← 该单元格内容见下 | 接 S02 | door-frame 右侧 1/3 | reveal | … |
```

「镜头描述」单元格内容：

```text
剧本依据: B04
CAM: MS 35mm · eye-level 微仰 · push · mid · settle
Per-Second Directives:
  0–1s …  1–2s …  2–3s …  3–4s …  4–5s …
```

- 与「音频与对白轨」单元格的 **key:value 子槽同构**——插件解析器本来就按 `字段：值` 切分该单元格（`lib/index.js:4939` `parsePlanSubfields`，字段表 `lib/index.js:4882`：模式/对白/口型/声线参考/音效/BGM/画面文案/字幕/表演备注）。所以 `CAM:` 是**既有约定的延伸，不是新发明**。
- 分镜侧：在 §4「空间锚点卡」之后加 **`镜头语法`** 子块，内容与 `CAM:` **逐字一致**（分镜是渲染的权威参考，两处必须同源）。

### 9.4 与 STEP 5.5 的联动：新增 E 项，**不加门**

挂在现有十四项之后作为「扩展检查」小节：

| 项 | 检查 | 判定 |
|---|---|---|
| **E1** | 景别交替 | 连续 3 镜不得同景别（补上 STEP 5 里"应交替"缺失的判定） |
| **E2** | hook 映射 | 按 camera pack 的 hook→运镜表逐镜核对 |
| **E3** | 时长-速度 | ≤3s 禁 orbit；≥6s 必须有中段运动变化 |
| **E4** | 链内连续 | `接 S0x` 镜的 `起始运动` == 上一镜 `收尾`；`硬切`/`起链` 才允许重置 |

⇒ 全部自动检查，**不产生新的人工卡**（门数不变）。

### 9.5 用户视角长什么样

用户：「这片子运镜太死了。」
→ 「改规格卡」里确认 camera 已启用（默认启用；被关过就打开）
→ 重跑 STEP 5（补 `CAM:` 子槽）+ 5.5 的 E1–E6
→ 受影响镜重渲（链内**顺次**重渲下游，规则照旧）
→ `shotTable` 及下游批准失效 → 重新确认、重新落账。

### 9.6 什么时候它该升级成"层"

只有当运镜需要**跨镜的全局运动设计**（一镜到底 / 长镜头调度 / 摄影指导级方案，需要自己的状态文件与批准门）时，才按 §2.1 三判据升级成"层"。**当前形态已经是独立 skill（能力），不再升级为层**：它没有自己的状态文件与批准门，共用 story 的门账。

---

## 10. 实例 C：把 `h3-prompt-writing` 正式化为容器契约

现状已经具备四件套，只差"契约外壳"：

| 已有 | 位置 |
|---|---|
| 条件启用（工作流前缀 `minimax-h3-`） | `studio-mapping.md` §0 |
| 适配映射（片型产物 → H3 段） | `studio-mapping.md` §1/§2 |
| 段名机器校验（缺段 deny） | `lib/index.js:4645-4745` |
| 失败回退逃生阀 `[PROMPT_FALLBACK]` | `lib/index.js:4710` |

要补 4 项：

1. front-matter 增 `contract: prompt/1` + `frameworks: [story-short-generator, brand-promo-video-generator, video-generate]` + `provides: {sections: [ref2va6, i2va3]}` + `fallback: free-form`
2. 段名清单外置为机器可读（`references/sections.yaml`），**插件校验与 skill 共用一份**（消灭"两处漂移"的隐患）
3. `state.extensions.prompt = "h3-prompt-writing@1.0.1"`；走 `[PROMPT_FALLBACK]` 的镜要进交付清单（今天只留在 prompt 首行）
4. `## 插件对接` 节补一句边界：**哪些段由内容通道写**（`detailed_description`）、**锁 A/B/C 不进任何段**（只在骨架之后）

---

## 11. 落地路线

| 阶段 | 内容 | 改动面 | 工作量 | 验收 |
|---|---|---|---|---|
| **P0 契约先行**（不改流程） | style `_template.md` + `registry.md` + 7 套补 front-matter + `schemas/style-pack.schema.json` + `smoke-skill-extensions.mjs` | 11 文件 + `package.json` 一行（**零 SKILL 逻辑**） | 1–1.5 天 | lint 12/12；7 套全 pass；`smoke-skill-contract` 仍 61/61 |
| **P1 拆包瘦身** | SKILL.md 删 7 行风格表；选型/负向矩阵/状态表外移；`single-film-mode` 选项卡改成"读 registry 生成候选" | 4 文件 | 1 天 | **新增风格时 SKILL.md 0 改动**；门数不变 |
| **P2 内容通道** | `camera-direction` skill（知识层 + 决策函数）+ `CAM:` 子槽 + 5.5 的 E1–E6 + 分镜「镜头语法」+ 装配序写死 | 1 skill + 3 处 SKILL 改动 | 1.5–2 天（另加验证 1 天） | 1 条片子跑通 E1–E6；**无新增人工门**；A/B 达标（design doc §7） |
| **P3 用户扩展根 + 审计** | 配置项 `extensionsRoot` + 查找顺序 + provenance 写入 + `audit:session` 可读 | 2 文件（插件侧仅读配置） | 1 天 | 用户自建 pack 生效；`~/.dsh/skills` 哈希不变 |

- **依赖**：P1 依赖 P0 的 registry；P2 与 P0/P1 文件不相交，可并行；P3 最后（要读配置，但**不改任何工具契约**）。
- **不要一次做完**：P0 就能拿到最大一笔收益（新增风格从改 5 处降到改 1 处 + 有 lint 兜底），且完全不碰生产流程。

---

## 12. 反模式（写下来防复发）

1. **每套风格一个 skill** —— 挤 500 字目录预算 + 用户从不按 skill 名点风格。
2. **扩展加第八列** —— 七列是代码门 / 集制作包映射 / smoke 断言 / 全部文案的公共锚点。
3. **扩展复述框架规则** —— 规则单源；PROD 复述 SSG 已漂移 4 处（groupOrder / BGM / 转场档位 / 交付卡），是前车之鉴。
4. **用户扩展写进 `~/.dsh/skills/`** —— 哈希一变永久脱管（D4）。
5. **用 prompt 声明去"修"形态类问题** —— 已有实测结论：`fast` 档「只出现一只」声明无效，只能从参考图形态或档位下手。
6. **扩展做成可选人工门** —— 门清单框架独占；扩展只出自动检查。
7. **每镜重读 style / camera 文件** —— 上下文成本 × 镜数，且易与已落库版本不一致（提示词库才是唯一 prompt 权威）。

---

## 13. 附录

### A. 目标目录

```
skills/story-short-generator/
├── SKILL.md                        # 框架：步骤 + 门 + 装配序（≤860 行，唯一单源）
├── references/
│   ├── single-film-mode.md
│   ├── series-delegated-mode.md
│   ├── voice-audition.md
│   ├── reference-image-contract.md
│   ├── styles/
│   │   ├── _template.md            # 新增（P0）：front-matter + 8 段骨架
│   │   ├── registry.md             # 新增（P0）：唯一索引 + 取用规则 + 证据状态
│   │   └── <id>.md × N
│   └── camera/
│       ├── _template.md            # 新增（P2）
│       └── camera-direction.md     # 新增（P2）
scripts/smoke-skill-extensions.mjs  # 新增（P0）
schemas/style-pack.schema.json      # 新增（P0，与 lint 同源）
schemas/camera-pack.schema.json     # 新增（P2）
~/.dsh/short-video-studio/extensions/{styles,camera}/   # 用户扩展根（P3）
```

### B. 与现有文档的关系

| 文档 | 关系 |
|---|---|
| [short-drama-skills-structure-report.md](short-drama-skills-structure-report.md) | **上游**：解决"层与层之间的接缝"；本文解决"框架与能力之间的接缝"。其 P0-2「交接契约没有单一载体」的解法（schema + smoke）就是本文 L1 的模板 |
| [style-selection.md](../skills/story-short-generator/references/style-selection.md) | **被改造对象**：§5 的 8 段格式升级为 pack v2；§3/§7/§8 移出为 registry |
| [h3-prompt-integration.md](h3-prompt-integration.md) / `studio-mapping.md` | **容器通道的样板**：本文 §10 只补契约外壳，不改其内容 |
| [shot-chain-continuity.md](shot-chain-continuity.md) | camera 的 `链内约束`（E5）必须与它的续接语义一致 |
| [project-config-card-design.md](project-config-card-design.md) | `state.extensions` 的落点；provenance 写在配置卡 |
| [camera-direction-design.md](camera-direction-design.md) | **下游**：camera 的决策规则、`CAM:` 格式、E1–E6 与 A/B 验证都在那里；本文只管插槽契约 |

### C. 三条拍板记录（2026-11-18 更新）

| # | 问题 | 决定 | 备注 |
|---|---|---|---|
| 1 | 运镜是否随片**自动启用**？ | **自动启用、可关**（STEP 0 不加问；「改规格卡」里可关，关 = 退回散文规则） | 原建议 opt-in 已推翻：用户诉求就是"自动设计"，且默认关≈没做 |
| 2 | `style` 是否纳入 `breakingRev`（换风格自动清全部批准）？ | **纳入**（维持原建议） | 换风格本来就要全片重渲，账本该重置 |
| 3 | 用户扩展根放全局还是随项目？ | **全局默认 + 支持 workspace 覆盖**（维持原建议） | 全局便于私藏复用；workspace 便于项目隔离交付 |

> 运镜这一项的命名同步改为 `camera-direction`（原 `camera-movement`），默认值、验收与验证见 [camera-direction-design.md](camera-direction-design.md) §10。

---

> **如果只做一件事**：做 P0 的第 3 步——把「加一套风格」的 5 处收敛成 `registry.md` 的 1 行。它不碰任何生产流程、不改任何工具契约，却能让"扩展 story"从**复制粘贴**变成**登记**，也是后面 P1–P3 的地基。
