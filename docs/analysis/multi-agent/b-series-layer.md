# 系列层解剖：PROD/WRI 状态机、集制作包字段级契约、跨集并行度与共享写面

> 只读调研。除本文件外未修改任何文件。
> 结论一律以**代码实际行为**为准；skill 文本与代码不符处单独标「文档/代码差异」。
> 与既有 docs 的增量：`docs/series-production-flow.md` 已写全景与单集时序，`docs/analysis/flow-and-human-gates.md` 已清点人工门，`docs/analysis/contract-conflicts.md` 已列 C1–C15 契约冲突，`docs/analysis/series-asset-management.md` 已拆资产库三层存储。**本文只补三件事**：① `production-state.json` 与 `package.md` 的**字段级**契约与代码读取点；② **N 集并发**时的写冲突面；③ PROD/WRI 内部**可按什么粒度切分**。

## 0. 引用约定与取证方法

| 简写 | 文件 |
|---|---|
| `PROD:NNN` | `skills/short-drama-series-production/SKILL.md`（524 行） |
| `RUN:NNN` | `skills/short-drama-series-production/references/production-runbook.md`（181 行） |
| `PACK:NNN` | `skills/short-drama-series-production/references/episode-package.md`（258 行） |
| `BIBLE:NNN` | `skills/short-drama-series-production/references/series-bible.md`（106 行） |
| `CHG:NNN` | `skills/short-drama-series-production/references/script-change.md`（118 行） |
| `WRI:NNN` | `skills/short-drama-series-writer/SKILL.md`（600 行） |
| `SCHEMA:NNN` | `schemas/episode-package.schema.json`（732 行） |
| `VAL:NNN` | `scripts/validate-episode-package.mjs`（171 行） |
| `SMOKE:NNN` | `scripts/smoke-skill-contract.mjs`（187 行） |
| `LIB:NNN` | `lib/index.js`（8323 行，制片门 / 批准门 / 配置写入口） |

实跑取证（本机，2026-11-10）：

```
node scripts/validate-episode-package.mjs docs/analysis/ep001-bridge/package.md
  → ✓ 通过：0 错误 / 3 警告（源剧本 24 句 vs 机读块 21 行；缺 beats；toBuild=7）
node scripts/smoke-skill-contract.mjs
  → ✓ 61 通过 / 0 失败
```

---

## 1. PROD 的完整状态机

### 1.1 六个阶段（A–F）：位置 / 产物 / 门 / 写者 / 批准

| 阶段 | 在哪执行 | 产物（文件 + 画布） | 门 | 门由谁落地 | 唯一写者 |
|---|---|---|---|---|---|
| **A 立项与圣经** | 主会话 | `series/bible.md` + 主会话 `series bible` 组节点 + 初始化 `series/production-state.json` | **G-S**（`PROD:276`） | `ask_user_question` | production |
| **B 剧本流水** | 主会话（**委托 WRI**） | `creative-plan.md` / `characters.md` / `episode-directory.md` / `episodes/epNNN.md` | **G-B**（`PROD:288`，每批一次） | `ask_user_question` | **writer**（production 不代写，`PROD:43`） |
| **C 资产锁定（一次性）** | **EP01 会话** | 角色双版本卡 / 状态卡 / 场景卡 / 道具卡 / 声线试镜 + 资产总览卡 + 入库清单 + 台账 | **G-A**（`PROD:323-335`） | 生成与自检**委托 SSG 执行**；`canvas_approve(target='assets')` **由执行方（SSG）调用**（`PROD:335`） | production 主持清单/入库/台账（`PROD:298`） |
| **D 样片集（EP01）** | EP01 会话 | 第 1 集成片 + 一致性基线 + 声线听核矩阵 + 超分/帧率对照 | **G-SAMPLE**（`PROD:350`） | `ask_user_question` | production（主持） |
| **E 量产（每集一会话）** | 每集新会话 | 每集成片 + `series/delivery/epNNN/` + ledger 行 | **G-E**＝每集 3 张卡：方案 G-P / 片段 / 交付（`PROD:378`、`RUN:35`） | 3 张卡批准后**由 SSG 落账**（`shotTable`+`storyboard`+`clips`，`PROD:366`、`RUN:74-79`、`RUN:93`） | production 主持；SSG 执行 |
| **F 收尾** | 主会话 | 整季交付清单 + 成本复盘 + 重渲记录 | **G-F**（`PROD:179`） | — | production |

**顺序硬约束**：`A → B（至少前 1 集）→ C → D → E`，**不允许在 C 之前开渲片段**（`PROD:181`）。样片集未过 G-SAMPLE 不进第 2 集（`PROD:352`、`PROD:420`）。

### 1.2 `stage` 七态与代码门禁的映射

skill 定义的七态（`PROD:209`）：`script` → `package` → `assets` → `shotlist` → `clips` → `final` → `delivered`（`final` = 已拼接、交付卡待批；`delivered` = 交付卡已批）。

代码只认四个（`LIB:4759`）：

```js
PRODUCTION_GATE_STAGES = ['shotlist', 'clips', 'final', 'delivered']
```

| stage | 代码是否放行视频生成 | 备注 |
|---|---|---|
| `script` / `package` / `assets` | **deny** | `LIB:4809-4811`：提示「还没过方案卡（G-P）就开渲；先『方案卡批准 → stage=shotlist』」 |
| `paused` | **deny** | 不在白名单；`CHG:24` 的停线状态与代码门一致（停线即不可渲） |
| `shotlist` / `clips` / `final` / `delivered` | allow（仍受其余 3 项检查） | — |

连续 deny 上限 `PRODUCTION_GATE_MAX_DENIES = 2`，第 3 次起降级放行（`LIB:4758`、`LIB:4858-4861`）；`DSH_SVS_PRODUCTION_GATE=off` 整体关闭（`LIB:4779`）。

### 1.3 制片门实际校验的 5 项（字段级）+ 1 步集定位

`makeProductionGateListener`（`LIB:4776-4866`）在 `comfy_generate_video` / `comfy_render(capability=video.*)` 前执行，**只读 `series/production-state.json` + `package.md`**：

| # | 检查 | 读的字段 | 代码 |
|---|---|---|---|
| 0 | 定位是哪一集 | `state.currentEpisode` → 否则 `String(state.next).split('/')[0]` → 否则 `Object.keys(episodes)[0]` | `LIB:4801-4803` |
| 1 | 阶段 | `episodes[ep].stage` ∈ 上述四态 | `LIB:4809-4811` |
| 2 | G-P 批准留痕 | `episodes[ep].gate.package.status === 'approved'` | `LIB:4813-4816` |
| 3 | 包/剧本版本一致 | `package.md` 机读块 `episode.packageVersion` / `episode.scriptVersion` ↔ `episodes[ep].packageVersion` / `.scriptVersion` | `LIB:4818-4828` |
| 4 | library 模式资产锁定 | `assets.characters` / `assets.scenes` / `assets.voices` 非空，且每项 `status ∈ {locked, deprecated}` | `LIB:4830-4838` |
| 5 | 参考图必须是资产库物化节点 | `args.ref_nodes` 里能在画布找到、且 `params.assetId` 为空的节点 | `LIB:4839-4847` |

**代码里能看出来的三处「门不严」**（事实，不是建议）：

1. **`package.md` 不存在时，第 3、4、5 项全部静默跳过**——`pkg` 为 `null` 时只走 `if (pkg?.episode)` 与 `if (pkg?.params?.assetMode === 'library')`（`LIB:4820-4830`）。于是「包没写 → 资产没锁也能渲」。
2. **`props` 不在 library 检查列表里**——只遍历 `characters` / `scenes` / `voices`（`LIB:4832`）。
3. **`ref_nodes` 传资产 id 字符串（`character:xxxx`）不会被拦**——过滤条件是「找到 id 相同的节点且该节点无 `params.assetId`」，找不到节点就通过（`LIB:4842-4846`）。

另：`deprecated` 状态被当作合格（`LIB:4835`），即「引用已废弃声线」不会被制片门拦。

### 1.4 门的激活前置：`series/` 必须正好在工作区根下

`lib/index.js:4795-4796` 是 `join(root, 'series', 'production-state.json')`，而 `root` 来自 `resolveSessionRoot`：优先 `workspaceId`，其次**会话 `cwd`**（`LIB:1038-1054`）。

⇒ 两个推论：

- 真实项目把项目根放在 `.dsh-assets/绛珠泪/series/…`、`.dsh-assets/绛珠泪-交付包/series/…`，**仓库根下没有 `series/`**。以仓库根为 cwd 的会话里，制片门**静默不激活**（`existsSync` 为假 → `return next()`）。
- 反过来，多 agent 若给某个成员换了 cwd（例如另开 worktree），它会看到另一份（或不存在的）`series/`，门与状态一起「漂移」。

### 1.5 `production-state.json` 字段级

草案（`PROD:213-250`）与真实项目（`.dsh-assets/绛珠泪/series/production-state.json`、`…绛珠泪-交付包/series/production-state.json`）的差量：

| 层 | 草案字段（PROD 行号） | 真实项目实况 | 代码读它吗 |
|---|---|---|---|
| `series` | title / episodes / episodeSeconds / episodeSecondsRange / episodeSecondsException / mode / aspectRatio / style / audioMode / tier / imageTier / subtitles / delivery / characterCardVariant / reviewMode / shotGate / voicePlan / bgmMode / packageContract / assetMode（`:215-223`） | 多 `subtitle` / `source` / `bible`；**丢了草案里的** `episodeSecondsRange` / `packageContract` / `shotGate`；`currentEpisode` 两处都没有 | **不读**（制片门完全不看 `series`） |
| `assets.characters[]` | name / state / `states[]` 嵌套 / assetIdSingle / assetIdThree / version / status / episodes（`:225-228`） | **扁平**：name / state / variant / episodes / `lastNodeSingle` / `lastNodeThree` / assetIdSingle / assetIdThree / version / status | 只读 `status`（`LIB:4835`） |
| `assets.scenes[]` | name / assetId / landmarks[] / lightBaseline / version / status（`:229`） | 同构；但**出现过 `assetId: "character:…"` 的类型错绑**（天刑台）；另一份该字段为空 | 只读 `status` |
| `assets.props[]` | `assetId: "scene:prop-…"` / version / status（`:230`） | `assetId: ""` + `status: "prompt-only"` / `"to-build"`、`version: 0` | 只读 `status`（且 props 本就不被遍历） |
| `assets.voices[]` | character / voiceAssetId / source / version / status / episodes（`:232`） | 同构 | 只读 `status` |
| `assets.rejectedDrafts[]` | **草案无** | 有（name/nodeIds/reason） | 不读 |
| `episodes[ep]` | stage / package / shots / scriptVersion / packageVersion / episodeVersion / changeRequest / doneShots / clipNodeIds / finalNodeId / costMinutes / gate{package,clips,delivery} / delivery（`:235-246`） | 多 `seconds` / `shotTableNode` / `pilotOnlyShots` / `previewConcat` / `notes` / `rejectedDrafts`；`clipNodeIds` 是**对象**而非数组 | 读 `stage` / `package` / `packageVersion` / `scriptVersion` / `gate.package.status` |
| `next` | `"ep002/package"` | `"ep001/assets"`、`"ep01/shots11-25"`（自由文本） | **读第一段当集号**（`LIB:4802`）；第二段无任何用途 |

**关键结构性事实**：`next` 既是「进度游标」又是「集定位键」。草案里没有 `currentEpisode`，所以**代码实际用 `next` 的第一段决定校验哪一集**。如果 `next` 被写成 `ep002/…` 而正在渲 EP001，门会去查 `episodes.ep002`；查不到就 `return next()`（放行），查到 `script` 就 deny。⇒ 一个全局字符串同时承担两种语义，是系列层最容易踩的隐式耦合。

另外，真实项目出现了 `ep01` 这种两位写法（`绛珠泪-交付包` 的 `episodes.ep01`），与 `PROD:195`「一律三位补零」冲突；`SCHEMA:41` 的 `EP[0-9]{3}` 与 `VAL:61-62` 的同构校验也会因此失败。

### 1.6 六阶段各自的「写什么」与「谁能改」

| 产物 | 写入者 | 读取者（代码/文本） | 备注 |
|---|---|---|---|
| `series/bible.md` | production（`PROD:267`） | 人读；SSG 入口三级查找可能命中 | 规格唯一真相（`PROD:278`） |
| `episode-directory.md` / `episodes/epNNN.md` | **writer**（`WRI:233`、`WRI:357`） | production 读「分集目录该行 + 本集剧本」（`PROD:361`） | 改稿**只回 writer**（`CHG:3`） |
| `series/episodes/epNNN/package.md` | production（`PROD:365`、`PACK:22-24`） | SSG 读 ⑥（及 ③④⑤，`PACK:61-71`）；**代码只读 `episode.packageVersion/scriptVersion` 与 `params.assetMode`** | 唯一交接物 |
| `series/production-state.json` | production（每次推进先写文件，`PROD:211`、`RUN:31`） | **只有制片门读**（5 个字段，见 1.3） | 无 schema 校验器 |
| 画布 `settings`（配置卡） | production 每集写一次（`PROD:362`、`RUN:13`） | 各生成门读 | **per-session**，见 §4.3 |
| `.dsh-assets/library.json` | `asset_ingest`（G-A 批准后由 AI 调，`PROD:328`） | `asset_list` / `asset_to_canvas` | 同名覆盖 = version+1（`LIB:7214-7218`） |
| `series/delivery/epNNN/` | production（`PROD:472`、`RUN:106`） | 人读 | 交付卡批准后才写 `stage=delivered` |

---

## 2. 集制作包（`package.md`）的精确契约

### 2.1 落两处 + 版本三元组

- 文件 `series/episodes/epNNN/package.md`（归档/续跑）与画布文本节点（`group="story planning"`，标题 `EP00X 集制作包`），**内容逐字一致**（`PACK:22-24`）。
- 机读块位置：`# EP{NNN} 集制作包` **之前**的 fenced `json`（`PACK:26-31`），`contract: "episode-package/v1"`。
- 三元组（`SCHEMA:56-70`）：`episode.scriptVersion`（writer 每次改稿 +1）、`episode.packageVersion`（重建包 +1）、`episode.episodeVersion`（重渲/重交付 +1）。制片门比对前两个（`LIB:4822-4826`）。
- 冲突裁决：**机读块与六节不一致时以机读块为准并回写六节**（`PACK:40`）。

### 2.2 机读块根字段（`SCHEMA:8-20` required）

| 字段 | 类型/约束 | 来源（谁产出） | 下游消费者 |
|---|---|---|---|
| `contract` | const `episode-package/v1` | production | 校验器 / 制片门（不校验 const，只被 `packageJsonOf` 解析） |
| `episode` | object（见下） | writer 剧本 + production | 制片门（`packageVersion`/`scriptVersion`；`id`/`number` 只被校验器用） |
| `targetSeconds` | number 30–180，**本片型 80–110**（`SCHEMA:73-78`） | 包 ① 目标时长 | 人读；代码不读 |
| `shotBudget` | int 4–40 | 镜头预算公式（`PACK:91-100`） | `VAL:63` 强制 = `shots.length` |
| `paywall` | boolean | writer 分集目录 💰 标记 | 无语义校验（只类型） |
| `hookType` | enum 10 值（`SCHEMA:88-101`） | 8 列节拍 → `PACK:203-217` 映射 | 无语义校验（只 enum） |
| `prevRecap` / `nextTeaser` | string（可选） | 包 ① 前情/下集预告 | 人读 |
| `scenes` | array 1–2 项（**硬上限 2**） | 剧本场次压缩（`PACK:104`） | `VAL:161-162` 与 ② 表行数比对 |
| `dialogue` | array，逐句 | 剧本逐字台词 | `VAL:64/70/76-79` |
| `shots` | array 4–40 项，8 列 | production 8 列镜头意图 | `VAL:159-160` 与 ④ 表行数比对；**SSG 不直接读这个数组**（它读 ④ 表 / 包 ⑥） |
| `assets` | {characters, scenes, props, voices, toBuild} | 台账资产 id（`PACK:170-184`） | `VAL:127-139` library 闭合；制片门读 **state** 而非这个块 |
| `params` | 14 必填项（`SCHEMA:546-562`） | ⑥ 预填表 | **只有 `assetMode` 被代码读**（`LIB:4830`） |
| `beats` | 可选（建议 8–14，`SCHEMA:247-275`） | ② 场次冲突升级点 | `VAL:82-100` 覆盖校验 |
| `budget` | {estimatedMinutes, shotCount, dialogueCount} | 成本估计 | `VAL:64/67` 交叉校验 |
| `gates` | {packageApprovedAt, approvedBy, changeApprovedAt, changeRequestId} | G-P / G-CHG 留痕 | `VAL:124-125` 只在 version>1 时 warning |

`episode` 子对象：`number`(≥1) / `id`(`^EP[0-9]{3}$`) / `title` / `sourceScript` + 可选 `sourceDialogueCount` / `scriptVersion` / `packageVersion` / `episodeVersion`（`SCHEMA:25-71`）。

### 2.3 主要数组/对象字段的逐字段约束（只列会影响生产的）

**`scenes[]`**（`SCHEMA:108-193`，required 9 项）：`id`(`^SC[0-9]{2}$`) / `intExt`(内|外|内外) / `location` / `dayNight`(日|夜|晨|昏) / `cast[]`(≥1) / `event` / `escalation` / `landmarks[{name,position}]` / `lightBaseline`（`VAL:147` 对 ② 场次另有一道 `lightBaseline` 必填检查）。

**`dialogue[]`**（`SCHEMA:195-245`，required 7 项）：`no`(≥1) / `speaker` / `text` / `emotion` / `targetSeconds`(0.5–15) / `subtitle` / **`voiceRef`**(`^(voice:[…]|canvas:[…]|none)$`，`SCHEMA:235`)；可选 `sfx[]`。

**`shots[]`**（`SCHEMA:276-351`，8 列 + `beatId`）：`shotId`(`^S[0-9]{2,3}$`) / `seconds`(1–15) / `sceneId`(`^SC[0-9]{2}$` 或 `TRANSITION`) / `speaker` / `line` / `performance` / `shotSizeCamera` / `screenPositions` / `chainIntent`(`^(起链|接 Sxx|转场|硬切)$`) / `beat` / `beatId`(`^B[0-9]{2}$`)。

**`assets`**（`SCHEMA:352-543`）：
- `characters[]` required `name`/`state`/`episodes`；library 下必须有 `assetIdSingle`，建议 `assetIdThree`（`VAL:130-131`）。
- `scenes[]` required `name`/`assetId`/`landmarks`/`lightBaseline`；library 必须有 `assetId`（`VAL:133`）。
- `props[]` required `name`/`assetId`/`episodes`；library 必须有 `assetId`（`VAL:134`）——**但资产库没有 prop 类型**，约定归 `scene`（`PROD:321`）。
- `voices[]` required `character`/`voiceAssetId`/`source`/`tier`/`seed`/`episodes`；`source ∈ {audition, existing, text-only}`；library 必须有 `voiceAssetId`（`VAL:135`），`draft` 下可用 `canvasNodeId` 临时引用（`SCHEMA:527-530`）。
- `toBuild[]` **maxItems 8**（`SCHEMA:534-541`）；`VAL:120-121`：>8 为 error，>2 为 warning（量产期应 ≤2）。

**`params`**（`SCHEMA:544-678`，14 项必填）：`styleId`(7 套风格枚举) / `aspectRatio`(`^[0-9]+:[0-9]+$`) / `duration` / `audioMode`(dialogue-led|silent) / `subtitleMode`(burned-in|none) / `videoTier` / `imageTier` / `characterCardVariant` / `deliveryQuality`(native|upscale1080|upscale2k|upscale4k|regen2k) / `reviewMode` / `voicePlan` / `storyboardMode`(text|text+pencil) / **`groupOrderVersion`（恰好 10 项）** / `assetMode`(draft|library)；可选 `bgmMode`(none|in-model)。

> 注意：`deliveryQuality` 枚举**没有 `fps48`**，而 `canvas_set_state.delivery` 有 `fps48`（`PROD:95`、`LIB:724`）。→ 走 48fps 路线时，包里的 `deliveryQuality` 无处安放（只能填 `native` 另加文字说明）。

### 2.4 六节 ↔ 机读块的对应

| 节 | 内容（`PROD:434-439`、`PACK:9-19`） | 对应机读块字段 |
|---|---|---|
| ① 集元数据 | 集号/标题/目标时长/是否卡点/钩子类型/前情/下集预告/合规标记 | `episode` + `targetSeconds` + `paywall` + `hookType` + `prevRecap`/`nextTeaser` |
| ② 场次表 | 1–2 个物理场景；目标/阻力/结果/冲突升级 | `scenes[]` |
| ③ 对白表 | 逐句「说话人/逐字台词/情绪/目标时长/字幕=none」 | `dialogue[]` |
| ④ 8 列镜头意图 | 见 §2.5 | `shots[]` |
| ⑤ 本集资产清单 | 角色（含状态）/场景（含地标）/道具/声线，优先 `asset:` id，缺卡标 `TO-BUILD` | `assets.*` + `toBuild[]` |
| ⑥ 生产参数预填 | 13 项 + 镜头预算 + 成本 + 合规 | `params` + `budget` |

### 2.5 8 列 → 7 列的映射，以及 3 列「不可机械映射」

`PACK:61-71` 给的映射表：

| 七列（SSG） | 来自 8 列 |
|---|---|
| 镜头编号 & 时长 | 列 1 |
| 连续性衔接 | **由列 4/6 与上一镜推导**（生产层写） |
| 续接 | 列 7 建议值 → 生产层按实际场景边界重定 |
| 参考锚点（空间+身份） | 列 6 + ⑤ 资产 id/地标（生产层补光位/退场状态） |
| Hook 类型 | 列 8 节拍类型按 `PACK:203-217` 词表转换 |
| 镜头描述（每秒指令） | 列 4/5 展开；**首行 `剧本依据: B0x` 取列 8 的 beatId** |
| 音频与对白轨 | 列 3 + 列 4（生产层补口型/音效/字幕） |

不可机械映射的三列：`连续性衔接`（推导）、`参考锚点`（补光位/退场状态）、`镜头描述`（每秒展开）。**包里的 8 列一旦进表，就再也没有机械对账**：代码强制的是「表 ↔ 单镜 prompt」（`LIB:5111-5125` 台词/字幕逐字、`LIB:5096-5101` 时长）、「表 ↔ audio_ref_nodes」（`LIB:5088-5094`）、「表 ↔ 画幅」（`LIB:5066-5073`）、「fast ↔ 三视图」（`LIB:5074-5087`）——**没有一条检查「表 ↔ 包 ④」**。包的保真度只靠两处人工：`VAL` 的 beat 覆盖（建包时跑一次）与 SSG 的第 12 项自检（`PROD:377`）。

### 2.6 `beats[]`：剧本覆盖的唯一机械证据

- 粒度 = ② 场次的冲突升级点，不是每句台词；一集 8–14 个，`B01…`，**集内唯一、跨集不复用**（`PACK:77`）。
- 一 beat 可被多镜引用；**每个 beat 至少被 1 镜引用，每镜必须有且只有 1 个 beatId**（`PACK:79`）。
- 校验方式（`VAL:82-100`）：beatId 重复 → error；有 beats 但某镜缺 beatId → error；beatId 不在清单 → error；某 beat 无镜覆盖 → error；beats 数量不在 6–16 → warning。
- 为什么必须有（`PACK:75`）：剧集模式**没有单片的故事大纲**，`剧本依据` 若无 `B0x` 可回指，SSG 只能自创编号 ⇒「每个 beat 被覆盖」退化成同义反复，漏拍无人发现。

### 2.7 ⑥「13 项」与 smoke「12 项」的口径差

- `PROD:439`、`PACK:221` 说 **13 项**；`PACK:223-237` 的表确为 13 行（含 `BGM 模式`）。
- `SMOKE:131-132` 用正则只匹配 12 个表头（**不含 `BGM 模式`**），断言 `six.length === 12`。
- 结论：**两个数字都对，口径不同**（表格 13 行 / 冒烟断言 12 个模式）。改写 ⑥ 表时必须同时满足冒烟的正则集合，否则 `smoke-skill-contract` 会红。

### 2.8 `validate-episode-package.mjs` 实际校验了什么

**error 级（阻断），25 条检查**（schema 三项拆开计；库级错误一旦出现即 `exit 1`）：

| # | 校验 | 行 |
|---|---|---|
| 1 | fenced json 块存在、可解析 | `VAL:54-57` |
| 2–4 | schema 类型/enum/const/pattern/minLength/minimum/maximum/minItems/maxItems/required/additionalProperties 全量走一遍（自定义 `check()`） | `VAL:26-58` |
| 5 | `episode.id === EP{number%03d}` | `VAL:61-62` |
| 6 | `shots.length === shotBudget` | `VAL:63` |
| 7 | `dialogue.length === budget.dialogueCount` | `VAL:64` |
| 8 | `sourceDialogueCount < dialogue.length` | `VAL:65` |
| 9 | `shots.length === budget.shotCount` | `VAL:67` |
| 10 | 对白 `speaker` 必须在 `assets.characters` | `VAL:70` |
| 11 | `voiceRef` 必须在 voices 台账（`none` 除外） | `VAL:77` |
| 12 | `voicePlan=existing` 但对白 `voiceRef=none` | `VAL:78` |
| 13 | beatId 重复 / 缺 beatId / beatId 未定义 / beat 无覆盖 | `VAL:87-96` |
| 14 | 首镜必须 `起链` | `VAL:103` |
| 15 | `接 Sxx` 必须接相邻上一镜 | `VAL:109-110` |
| 16 | `toBuild > 8` | `VAL:120` |
| 17 | `groupOrderVersion ≠ canonical 10 组` | `VAL:122` |
| 18–20 | library：角色缺 `assetIdSingle` / 场景缺 `assetId` / 道具缺 `assetId` / 声线缺 `voiceAssetId` / 仍有 TO-BUILD / `voicePlan=existing` 时 voiceRef 非 `voice:` | `VAL:128-139` |
| 21 | `assetMode` 非 draft/library；② 场次缺 `lightBaseline` | `VAL:144-147` |
| 22–25 | markdown：缺 `## ①…⑥` 任一节；④ 表行数 ≠ shots；② 表行数 ≠ scenes；③ 表行数 ≠ dialogue | `VAL:150-164` |

**warning 级**：源剧本句数 > 机读块行数；缺 beats；beats 数量不在 8–14；同场景紧随却标起链；≥2 物理地点但无 TRANSITION；TRANSITION >1；`targetSeconds` 不在 80–110；镜数不在 17–26；toBuild >2；`packageVersion>1` 无 G-CHG 留痕；`episodeVersion>1` 无变更批准；draft 模式有 canvas 声线/纯 node 角色；① 未出现 `targetSeconds`。

**明确不校验**（对多 agent 交接影响最大的一组）：

| 未校验项 | 后果 |
|---|---|
| `Σ shots[].seconds` 与 `targetSeconds` 的算术关系 | 「时长回写」规则（`PROD:454`、`PACK:102`）无机械证据；`PACK:102` 自述「只查超过会让一条 37.6s 的成片合法通过 45s 的集（实测）」 |
| `shots[].speaker/line` ↔ `dialogue[]` 的一致性 | ④ 可直接写与 ③ 不同的台词，只要镜表行数对 |
| `shots[].sceneId` 是否真的在 `scenes[]` 里 | 幽灵场次可通过（schema 只校验格式） |
| `dialogue[].no` 连续/唯一 | 重号可通过 |
| `hookType` 与 8 列节拍映射是否一致 | `paywall/hookType` 只做 enum |
| `params` 与 `production-state.series` / `series/bible.md §1` 的一致性 | 画幅/档位/字幕/声线跨层漂移无人拦（校验器读不到 state） |
| `budget.estimatedMinutes` 与实际成本模型 | 纯人读 |
| `assets.characters[].episodes` 与 `episode.number` 的包含关系 | 出现「该角色不适用本集」也可过 |

### 2.9 schema 与校验器/文档的已知不一致（事实）

1. `SCHEMA:8-20` **required 含 `paywall` 与 `hookType`**；而 `PACK:31` 的字段骨架 JSON 未列这两个字段。该行自述「不可直接送校验」，所以不算错，但**照抄骨架必然缺必填**。
2. `SCHEMA` 用 `additionalProperties: false` + 单 schema，没有 `if/then`、没有 `oneOf`；`beats` 存在时 `beatId` 必填这条**只能写在 prose（`SCHEMA:347`）并由 `VAL:92` 实现**，纯 schema 校验器（如 ajv）不会拦。
3. `SCHEMA` 文件到 732 行结束，`gates` 是最后一个属性（`SCHEMA:702-730`）；`params.deliveryQuality` 缺 `fps48`（见 §2.3 末）。

### 2.10 消费者矩阵：谁读包的哪一部分

| 消费者 | 读什么 | 是否代码强制 |
|---|---|---|
| 制片门 | `episode.packageVersion` / `episode.scriptVersion` / `params.assetMode` | ✅ 强制（`LIB:4818-4847`） |
| SSG（生成侧） | ⑥（13 项参数）、④（8 列意图）、③（逐字台词）、⑤（资产 id）、`beats[]`（剧本依据回指） | ❌ 全靠 skill 纪律 + STEP 5.5 第 12 项 |
| `validate-episode-package.mjs` | 机读块 + 六节一致性 + beat 覆盖 + assetMode 闭合 | ✅ 但**需人工/agent 主动调用**（`/scripts` 只在插件仓库，`PROD:432`） |
| `smoke-skill-contract.mjs` | fixture + 三个 SKILL.md 的文本契约（61 条断言） | ✅ 但是**对文档的**冒烟，不针对某一份包 |
| 人 | 全部 | — |

---

## 3. WRI（剧本层）的产出结构与 fan-out 面

### 3.1 产物树与状态文件

```
{项目目录}/
├── creative-plan.md      # /plan
├── characters.md         # /characters
├── episode-directory.md  # /outline
├── episodes/epNNN.md     # /episode（三位补零，WRI:357）
├── compliance-report.md  # /compliance
├── export/               # /export（审阅/归档；**生产链不读**，WRI:428）
└── .drama-state.json     # 创作状态（WRI:39-51）
```

`.drama-state.json` 字段：`currentStep / genre / audience / tone / totalEpisodes / completedEpisodes / language / mode / dramaTitle`（`WRI:41-50`）；**写入点只有 `/start` 一处**（`WRI:97`），后续命令不再回写（`WRI:39` 明说恢复进度靠「检查目录里是否已有产物」）。⇒ 它与 `production-state.json` 的 `episodes[*].stage` / `series.episodes` 是两套互不校验的进度真相（此点 `docs/analysis/contract-conflicts.md` C5 已列，此处只记为交叉事实）。

### 3.2 命令序列与前置条件（依赖是链式的）

| 命令 | 前置 | 主要产物 | 关键约束 |
|---|---|---|---|
| `/start` | — | `.drama-state.json` | 题材 13 选 1+/受众/基调/结局/集数/语言（`WRI:78-97`） |
| `/plan` | `/start` | `creative-plan.md` | 三幕/节奏波形/卡点规划/爽点矩阵/结局（`WRI:128-142`） |
| `/characters` | `/plan` | `characters.md` | 角色档案 + 关系图 + 弧线 + 4 层反派（`WRI:160-195`） |
| `/outline` | `/characters` | `episode-directory.md` | 覆盖全部集数；前 10 集 ≥3🔥+2💰；🔥 占 25–35%；💰 占 10–15%（`WRI:226-235`） |
| `/episode N` / `/episode 5-8` / `/episode next` | `/outline` | `episodes/epNNN.md` | 每集 3–5 戏剧场次、**物理地点 1–2**、800 字+、集尾钩子（`WRI:338-349`） |
| `/review N` / `1-10` / `all` | 该集已完成 | 报告（5 维 × 10 分，45/50 为通过线，`WRI:410-414`） | 不过关先改再进（`PROD:286`） |
| `/compliance` | 已完成集 | `compliance-report.md` | 红线/灰区/短剧雷区/正向价值观（`WRI:537-566`） |
| `/overseas` | 任意阶段 | 切换格式/语言 | 出海（`WRI:505-527`） |
| `/export` | 部分完成 | `export/*` | **不产出制作包**；`episodes-production/` 已废弃（`WRI:428-435`） |

### 3.3 同一份剧本要喂给多少下游

以单集 `episodes/epNNN.md` 为源，实际有 **4 个消费点 + 1 个死产物**：

| 下游 | 消费什么 | 强制度 |
|---|---|---|
| 集制作包 ③ 对白表 | 逐字台词 | 文本规定「逐字、没有改写、没有概括」（`PACK:246`）；`VAL:65-66` 只查句数 |
| 集制作包 ② 场次表 | 3–5 戏剧场次 → **压缩到 1–2 物理场景**（`PACK:104`） | 文本；schema `scenes` maxItems 2 |
| 集制作包 ① 元数据 | 集尾钩子、下集预告、前情、💰 标记 | 文本 |
| 集制作包 ④ 8 列 | 列 3 逐字台词（一镜一说话人）、列 4 表演意图 | 文本 |
| `export/{剧名}-完整剧本.md` | 全量汇编 | **无人读**（`WRI:428`） |

⇒ 剧本层是**单源多派生**：一份 md 被 4 个派生视图消费，其中 3 个是「改写/压缩」而非「拷贝」。**改写处没有机械对账**（`VAL` 只校验「逐字台词出现在 ④ 里」这一件事的对白行数；② 场次压缩与 ④ 的对应关系完全靠人）。

### 3.4 剧本层内部哪些步骤可并行（按数据依赖判定）

| 步骤 | 读的输入 | 写的输出 | 可并行粒度 | 依据 |
|---|---|---|---|---|
| `/start` `/plan` `/characters` | 用户选项 | 三个全局文件 | ❌ 串行（后者读前者） | `WRI:120`、`WRI:152`、`WRI:205` |
| `/outline` | `characters.md` + `creative-plan.md` | `episode-directory.md`（**全局单文件**） | ❌ 必须一次成篇（覆盖率/占比/三幕节奏都是全剧指标） | `WRI:226-235` |
| `/episode N` | `episode-directory.md` 第 N 行 + `characters.md` + **前序集** | `episodes/epNNN.md`（**每集一文件**） | ✅ 按集并行；但「回顾前面已完成集数」（`WRI:352-355`）使其真实依赖 = **前驱集**，不是全集 | `WRI:249-254`（`/episode 5-8` 批量即串行不变量） |
| `/review N` | 该集 md + 前后集 | 报告（`WRI:384-408` 只给输出格式，**未规定落盘路径**） | ✅ 按集并行（只读）；落点未定义 | `WRI:363-416` |
| `/compliance` | 已完成集 | `compliance-report.md`（**全局单文件**） | ⚠️ 逐集检查可并行，**汇总写单文件会冲突**（`WRI:544`） | `WRI:531-566` |
| `/export` | 全部集 | `export/*`（全局单文件）、`export-status.md` | ❌ 末尾串行 | `WRI:420-497` |

**写冲突面**：`episode-directory.md`、`compliance-report.md`、`export/*` 都是**单文件全局产物**；`episodes/epNNN.md` 是**每集私有文件**。⇒ 剧本层唯一天然可切分的写面是 `episodes/`。

**并行会破坏的三个不变量**（skill 明写的，不是推测）：

1. 「写第 N 集前回顾前面已完成的集数」（`WRI:352`）——N 集同时开写，前驱集内容不存在 ⇒ 钩子回应（`WRI:347`）、前情一致性（`WRI:354`）无法保证。
2. 钩子/卡点/爽点的**同类不连续**约束（`BIBLE:32`、`BIBLE:46`：同类不连续超 3 集；`PACK:203-217` 的 Hook 词表）——需要相邻集互相可见才能判定。
3. `/outline` 的**占比类指标**（🔥 25–35%、💰 10–15%、前 10 集 ≥3🔥+2💰，`WRI:228-231`）是整季统计量，逐集并行写无法在写的时候就保证。

### 3.5 WRI 的人工确认密度（引用既有结论，不重复计数）

每阶段至少 1 组确认（`WRI:574-578`）：`/start`、`/plan`、`/characters`、`/outline`、`/episode`（写前确认输出级别/对白密度/钩子强度）、`/export` 共 6 处；批量入口 `/episode 5-8` 是**一次确认覆盖一批**（`WRI:249-256`）。触达次数的量化见 `docs/analysis/flow-and-human-gates.md` §2.3/§3.2，本文不复算。

---

## 4. 跨集并行度评估

### 4.1 三种资源分类

| 类别 | 内容 | 隔离机制 | 冲突可能 |
|---|---|---|---|
| **全局共享·单写者** | `series/bible.md`、`series/production-state.json`、`episode-directory.md`、`characters.md`、`compliance-report.md`、`export/*`、`.drama-state.json` | **无锁**；只靠「skill 规定谁是写者」 | 高：后写覆盖 |
| **全局共享·可追加写** | `.dsh-assets/library.json`（+ 图片文件） | 同名查重 + `version+1`；`asset_ingest` 要批准节点 | 中：同名覆盖、并发读改写丢条目 |
| **每集私有** | `series/episodes/epNNN/package.md`、`series/delivery/epNNN/`、`canvas/<sessionId>/project.json`（节点/片段/成片/`settings`/`approvals`）、`episodes/epNNN.md` | **文件路径按集隔离**；画布按 session 隔离（`LIB:663`） | 低 |

### 4.2 写冲突矩阵（N 集同时开工）

| 共享对象 | A 集会话写 | B 集会话写 | 结果 | 代码是否拦 |
|---|---|---|---|---|
| `series/production-state.json` | 推进 `episodes.epA.stage`、`next` | 推进 `episodes.epB.stage`、`next` | **整文件 last-writer-wins**；A 的 stage 更新丢失 | ❌ 无锁、无 schema、无 merge（生产门只读不写） |
| `state.next` | 写 `epA/clips` | 写 `epB/clips` | 门定位的集会跟着最后一个写者跳；**可能去校验别的集**（`LIB:4801-4803`） | ❌ |
| `series/bible.md` | 改 §6 台账 | 改 §6 台账（新增状态卡） | 表格互相覆盖 | ❌ |
| `.dsh-assets/library.json` | `asset_ingest` 2 条 | `asset_ingest` 3 条 | 若并发读-改-写，可能丢条目；同名则 version 角力 | ⚠️ 只有同名校验（`LIB:7214-7218`），无文件锁 |
| 画布 `settings`（配置卡） | 每集 `canvas_set_state` 一次（`PROD:362`） | 同 | **物理上不冲突**（per-session），但 N 份配置靠人抄圣经 §1 对齐 | ❌ 无跨会话一致性校验 |
| `project.approvals` | 本集卡片/表/片段批准 | 同 | **物理上不冲突**（per-session）；但**同一批资产卡要在每个会话重新批准**（见 4.4） | ✅ 批准门按会话判定（`LIB:5471-5497`） |
| GPU / ComfyUI 队列 | N 集并发提交 | N 集并发提交 | 排队、显存峰值不可控 | ❌ 插件层无渲染并发限制（`grep queue` 只有 archive 队列） |

### 4.3 代码层的并发事实（可直接引用）

1. **画布写有锁，但是 per-session**：`saveProject` 用 `writeLocks` + 临时文件 rename，key = `root + ':' + sessionId`（`LIB:691-712`）。**同一会话串行，跨会话完全不管**。
2. **配置（含 `rev` / `breakingRev`）是 per-session**：`applyProjectConfig` 走 `loadProject(root, sessionId)` + 乐观并发 `expectedRev`（`LIB:961-970`、`LIB:994`）。⇒ 「项目配置卡是唯一真相源」这句话在代码里是**每会话一份**，不是每系列一份。
3. **批准账本 per-session**：`approvalIsCurrent` 读 `project.approvals`（`LIB:5471-5490`），失效条件是 `configRev` 变化 + 内容哈希 + 卡片集合。
4. **逐镜自检门 per-session**：`canvas_record_check` 写 `node.params.selfCheck` / `checkFrames`（`LIB:6564-6570`），`shotGate` 读本会话节点（`LIB:5175-5177`）。⇒ N 集并行时每集各自卡自己的镜，互不阻塞。
5. **`BREAKING_FIELDS` 不含 `mode` / `imageTier` / `reviewMode` / `shotGate`**（`LIB:743-746`）：只有 `flow/aspectRatio/duration/audioMode/delivery/characterCardVariant/voicePlan/subtitles/language/style/bgmMode` 会 bump `breakingRev` 并清空批准（`LIB:994`、`LIB:1010`）。⇒ **换视频档位（balanced→quality）不会让批准失效**，尽管 `PROD:421` 要求「换档 = 已产集作废/重渲」。
6. **资产物化节点带 `params.assetId` / `params.character` / `params.cardVariant`**（`LIB:1492-1499`）——这决定了它们在批准门里被认成「资产卡」（`assetKindOf` → `character`，`LIB:5434-5444`）。

### 4.4 一个被忽略的放大项：资产批准在每集会话被重算

- 每集 SOP 要求「把本集用到的角色/状态/场景/道具/声线取回画布，复用也要可见」（`PROD:363`、`RUN:12`）。
- `asset_to_canvas` 建的节点带 `params.character`/`cardVariant` ⇒ 被 `isAssetCard` 判定为资产卡（`LIB:5446-5448`）⇒ 在新会话里它们**未批准**。
- 于是 `tableApprovalIssues`（写七列镜头表前，`LIB:5555-5559`）与 `videoApprovalIssues`（渲 Sxx 前，`LIB:5571-5573`）都会 deny，直到本会话再做一次 `canvas_approve(target='assets')`。批准门**没有连续 deny 降级**（`LIB:5423`、`smoke-approval-gate` 断言「连续 3 次仍 deny」）。
- 推论（事实层）：**资产批准的人工作业量 ≈ 集数 × 资产数**，与「G-A 一次性锁定、跨集复用」（`PROD:294`）在代码层并不等价。场景/道具卡是否被识别取决于标题/分组是否含「场景卡/道具卡」（`LIB:5439-5443`）——若标题只写资产名（如「天刑台」），则不被当资产卡，也就不会被拦；**这是识别口径的隐含依赖**。

### 4.5 必须串行的硬约束（来自 skill 文本与代码）

| 约束 | 来源 | 性质 |
|---|---|---|
| A→B（≥1 集）→C→D→E 阶段顺序 | `PROD:181` | 文本硬约束（代码间接：stage 白名单 + 资产锁定） |
| C 之前不许渲片段 | `PROD:181` | 文本 |
| 样片集未批准不进第 2 集 | `PROD:352` | 文本 |
| **一次一集、串行**：「不要在同一条机器上并发多集（显存与显存峰值不可控，且拼接/超分要排同一队列）」 | `PROD:388` | 文本 + 物理事实 |
| 整季同一档/同一帧率/同一交付路线 | `PROD:421`、`PROD:83` | 纯文本：`plan` / `shot` 门只看单镜，代码层没有「整季一致性」检查（见 4.3-5） |
| 跨集续接架构上不可用（latent 在另一会话画布） | `PROD:462` | 架构事实 ⇒ 集与集之间本就是硬切，**并行不会打断链** |
| 剧本领先影像 5–10 集 | `PROD:285` | 文本节奏约束 |

### 4.6 并行度上界（用 PROD 自己的数字）

单集 ≈ 70 min（原生）/150 min（超分）/220 min（2K 重生成）（`PROD:410`）；一晚 4–6 集是现实节奏，`regen2k` 时 1–2 集（`PROD:389`）。整季 80 集 ≈ 93 GPU 小时原生（`PROD:411`）。⇒ **瓶颈是单卡吞吐，不是编排**；并行只能压缩「等 GPU 之外」的时长（写剧本、建包、检查、汇总）。注意台账只记 GPU 分钟（`costMinutes`，`PROD:240`），**不记 AI/人工等待时间**，所以这部分收益在现有台账里不可见。

---

## 5. 台账与样片集闸门

### 5.1 成本台账（主会话 `production ledger` 表，`RUN:132-142`）

| 列 | 含义 | 判定规则（`RUN:139-142`） |
|---|---|---|
| 集 | `EP001` | — |
| 镜数 | 该集实际镜数 | — |
| 重渲镜 | 重渲次数 | — |
| GPU 分钟 | `costMinutes` | 单集 > 预算 ×1.5 → 查重渲原因，别直接跑下一集 |
| 新增卡片 | 本集新生成卡数 | >0 就检查是否本该复用台账资产（量产期应趋近 0） |
| 超分 | 是/否 | — |
| 交付 | ✓ / — | — |
| 备注 | 如「样片集」「场景全复用」 | 每 5 集汇总：总时长、均值、偏差、最贵集与原因 |

台账字段与 `production-state.episodes[ep].costMinutes` 的关系：**ledger 是人读表，`costMinutes` 是机读字段**（`PROD:240`）；`RUN:44` 规定 handback 由 SSG 交回 `costMinutes` / `rework` / `warnings` 等。

### 5.2 集状态台账字段（机读 + 人读）

- 机读：`episodes[ep].stage / package / shots / scriptVersion / packageVersion / episodeVersion / changeRequest / doneShots / clipNodeIds / finalNodeId / costMinutes / gate{package,clips,delivery}.status|at / delivery`（`PROD:235-246`）。
- 人读：`production ledger` 表（§5.1）+ `series bible` 组里的**资产台账表**（类型/名称状态/资产 id/版本/适用集/入库，`BIBLE:73-82`）。
- 断点续跑依 `stage` + `doneShots` + `canvas_list_nodes`（`RUN:116-128`）；`scriptVersion` 与当前剧本不一致时**不许续跑旧稿片段**（`RUN:123`）。

### 5.3 成本/时间闸门的三个数

- 样片闸：EP01 未过 G-SAMPLE 不进第 2 集（`PROD:420`）。
- 档位闸：整季同一档，不混档（混档打断续接链 + 拼接清晰度跳变）；`regen2k` 不与超分/原生混（`PROD:421`）。
- 规模闸：≥20 集先出「集数 × 档位 × 是否超分」预算表；跑批期间每 5 集报成本偏差（`PROD:422`）。

### 5.4 样片集（EP01）到底在校准什么

`PROD:339-352` 的六件事 + 为什么必须发生在第 1 集：

| 校准项 | 具体做法 | 为什么必须先做（结构性理由） |
|---|---|---|
| 一致性基线 | 抽 5 帧（首/中/末 + 2 个说话窗）对照角色卡/场景卡，记录漂移项（`PROD:345`） | 角色卡是**全季复用的一次性资产**（`PROD:294`）；样片集是第一次也是唯一一次「在真片段里」检验它。改卡 = 该角色所有未交付集重渲（`PROD:495`） |
| 声线基线（听核矩阵） | 每角色 3 种镜各 1 句：近景对白 / 全景群戏 / **续接镜**（`PROD:346`） | 换声线 = 该角色**全部对白镜 + 下游续接链**重渲（`PROD:315`、`PROD:497`）；成本随集数线性放大 |
| 字幕开关复核 | 确认成片无任何字幕/烧录文字（`PROD:347`） | 字幕属 `BREAKING_FIELDS`（`LIB:743-746`），改开关 = 清空全部批准 + 已产集作废 |
| 交付画质对照 | 原生 vs 1080 超分各 1 镜；考虑 `regen2k`/`fps48` 再加对照（`PROD:348`） | 整季必须同一交付路线，不混（`PROD:421`）；混尺寸会被 `video_concat` 拒 |
| 可选三视图对照 | 挑 1–2 镜用 `ref_variant='three'`（`PROD:349`） | 9:16 下 three 未实测（`PROD:79`）；切换 = 已产集重渲 |
| 档位决策 | **不做三档成本实测**，用注册表实测耗时 + 已测结论（`PROD:343`） | 额外抽镜实测会踩「链内首遍尺寸必须一致」（改档=断链），并把 EP01 与整季撕成两个档 |

**代码层事实**：**没有 G-SAMPLE 门**。`GATE_PROFILES.series = ['h3','plan','shot','production','config','approval']`（`LIB:733`），五道门里没有「样片集」这一项。「EP01 未过不进第 2 集」纯靠 skill 纪律 + 人工。同理 `G-S` / `G-B` / `G-A` / `G-E` 都**没有代码门**，只有对应的**产物级**门（资产卡批准 / 镜头表批准 / 片段批准 / 制片门）。

### 5.5 每 5 集系列抽查（7 项，`RUN:146-154`）

角色跨集 3 帧对照 / 场景地标位置 / 风格漂移 / 规格一致性（出现字幕即停线）/ 剧本-成片一致（逐字、事件、集尾钩子）/ 成本偏差 >20% 停线 / 资产库入库状态。**全部是只读检查**，没有代码门。

---

## 6. 3–5 条最适合先做多 agent 的环节（按可切分性排序）

> 排序依据只有三条事实：① 写面是否天然按集隔离；② 是否需要全局统计量才能判定；③ 是否有代码门兜底。
> 每条只写「可切分的事实 + 风险来源」，不给架构方案。

### 6.1 ① 集制作包构建（`package.md`）——最干净的一刀

- **可切分事实**：输入 = `episodes/epNNN.md` + `episode-directory.md` 该行 + `series/bible.md`（全只读）；输出 = `series/episodes/epNNN/package.md`（**每集一个文件**，`PROD:205`）+ 一个画布文本节点（per-session）。
- **有校验器兜底**：`validate-episode-package.mjs`（25 条 error / 13 类 warning，见 §2.8）+ `beats` 覆盖（`VAL:82-100`）。
- **风险**：① 包里 `params` 必须与圣经 §1 一致，而校验器**读不到 state/bible**（§2.8 未校验清单第 6 条）⇒ 会静默漂移；② `targetSeconds` / `shotBudget` 出自镜头预算公式（`PROD:443-452`），不同 agent 会算出不同预算；③ 写回 `production-state.episodes[ep]` 时撞 §4.2 的整文件覆盖。
- **风险等级**：低（写面隔离 + 有校验器），中（参数一致性）。

### 6.2 ② 剧本分集写作（`/episode`）——可切但会破坏三个不变量

- **可切分事实**：`episodes/epNNN.md` 每集一文件（`WRI:357`）；`/episode 5-8` 已是「批量串行」的官方入口（`WRI:249-254`）；`/review` 只读（`WRI:363`）。
- **风险**：① 前驱集依赖（`WRI:352`）；② 同类钩子/爽点不连续（`BIBLE:32`、`BIBLE:46`）；③ `/outline` 的占比指标（`WRI:228-231`）。⇒ **只能在与「相邻集可见」的前提下切**，且必须有人持有 `episode-directory.md` 的最终裁决权。
- **风险等级**：中（内容一致性风险，返工成本 = L3 级，`CHG:14`）。

### 6.3 ③ 合规审核 + 质量自检（`/review` / `/compliance`）——纯只读，最安全的并行

- **可切分事实**：`/review N` 读该集 md、产出报告（`WRI:374-408`）；`/compliance` 逐集检查（`compliance-checklist.md:211-217` 的 6 项逐集表）。
- **风险**：唯一写面是 `compliance-report.md`（**全局单文件**，`WRI:544`）⇒ 逐集检查可并行、汇总必须单写者；`/review` 的报告**未规定落盘路径**（`WRI:384-408`），并发时落点未定义（可能落到同一文件互相覆盖）。
- **风险等级**：低（只读为主），但需要「报告落点」协议。

### 6.4 ④ 跨集一致性抽查 / 交付包汇总（每 5 集、整季）——只读多、写一个索引

- **可切分事实**：抽查 7 项全是只读对照（`RUN:146-154`）；每集交付包写 `series/delivery/epNNN/`（按集隔离，`PROD:206`）；整季清单只写主会话 `series delivery` 组（`PROD:484`）。
- **代码可用的证据源**：`production-state.assets`（含 `voices[]`）、`doneShots` / `clipNodeIds`、`costMinutes`。
- **风险**：抽查结论要回写 `production ledger`（**单文件单表**，`RUN:132`）与 `bible §9 变更记录`（`BIBLE:104`）⇒ 汇总口必须单写者。
- **风险等级**：低。

### 6.5 ⑤ 集内逐镜生成——**看起来最能切，实际上被四道门焊在一集一会话里**

- **为什么不能切**：`project.approvals` 是 per-session（`LIB:5471-5497`）；`shotGate` 是 per-session 且**blocking**——任何 pending/fail 的镜头都挡住新镜（`LIB:5160-5168`）；`continuity_from` 消费的是**同一服务端会话的 latent**（`PROD:462` 说跨集不可用，同理跨会话也不可用）；`video_concat` 要求所有输入镜已在 `approvals.clips`（`LIB:5586-5598`）。
- **另加一条物理约束**：单卡 ComfyUI 串行队列（`PROD:388`），并行提交只改变排队顺序。
- **本节的用途**：它是「不要从哪儿开始切」的反例边界，写在这里是为了让前四条的可信度可验证。

---

## 7. 未取证 / 待实测

1. **多 agent 并发写 `production-state.json` 的实际丢更新率**：未做实验；只有代码层事实（无锁、整文件写）。是否会被 `write` 工具的版本守卫拦下，取决于执行方是否用受守卫的写路径——**未取证**。
2. **资产库 `library.json` 并发写的丢条目**：`asset_ingest` 内部是 `loadLibrary` → 改 → 存，无文件锁（`LIB:7164` 起）；并发下是否丢条目**未实测**。
3. **N 集并行时 ComfyUI 的实际耗时/显存峰值**：`PROD:388` 只给结论「不可控」，无实测数字。
4. **9:16 下 `ref_variant=three`**：`PROD:79` 自述「未实测」。
5. **跨集音色一致性**：`PROD:465` 自述「尚未实测」，样片集听核矩阵是唯一补偿。
6. **`props` 在 library 模式下被制片门漏检是否会在真实项目爆**：仅代码事实（`LIB:4832` 不遍历 props）+ 真实项目 `props[0].assetId=""`（`绛珠泪` 与 `绛珠泪-交付包` 两份都是空）。
7. **`.drama-state.json` 是否有仓库外消费者**：仓库内 grep 只命中交付包 README（`docs/analysis/contract-conflicts.md:381` 亦记为未排除）。

---

## 8. 附录

### 8.1 行号证据索引（按主题）

| 主题 | 证据 |
|---|---|
| 六阶段总览 | `PROD:172-181` |
| stage 七态 | `PROD:209`；代码白名单 `LIB:4759` |
| 会话模型 / 目录布局 | `PROD:187-207` |
| state 草案 | `PROD:213-250` |
| 每集 SOP 八步 | `PROD:358-367`、`RUN:7-17` |
| 委托覆盖规则（组合税） | `PROD:369-378` |
| 3 张卡与落账 | `PROD:366`、`RUN:61-112` |
| 制片门实现 | `LIB:4748-4866` |
| 批准门实现 | `LIB:5419-5598`（凭据与检查器）、`LIB:5626-5700`（pre-execute 监听器） |
| 配置写入口 / breakingRev | `LIB:961-1024` |
| 集制作包规范 | `PROD:430-454`、`PACK:1-258` |
| 8 列与映射 | `PACK:48-71` |
| beats | `PACK:73-87`、`VAL:82-100` |
| ⑥ 13 项 | `PACK:221-239`、`SMOKE:131-132` |
| 12 项手工自检 | `PACK:243-258` |
| schema | `SCHEMA:1-732` |
| 校验器 | `VAL:1-171` |
| 契约冒烟 | `SMOKE:1-187`（61 条断言） |
| 剧本变更 L1–L4 | `CHG:10-15`、`CHG:60-76` |
| 系列圣经模板 | `BIBLE:1-106` |
| WRI 命令与产物 | `WRI:14-32`、`WRI:74-497` |
| 成本模型 / 三道闸门 | `PROD:397-426` |
| 样片集六项 | `PROD:339-352` |
| 台账与抽查 | `RUN:132-154` |

### 8.2 复跑命令

```bash
node scripts/validate-episode-package.mjs docs/analysis/ep001-bridge/package.md
node scripts/smoke-skill-contract.mjs
node scripts/smoke-production-gate.mjs    # 实跑 12 项通过（stage/G-P/版本/library/降级/开关）
node scripts/smoke-approval-gate.mjs      # 实跑 30 项通过（含「无降级放行」「breakingRev 失效」断言）
```
