# 短剧 skill 管线：阶段产物 · 上下游 · 依赖关系

> 日期 2026-12-02 ｜ 范围：`skills/` 下随包分发的 10 个 skill（6 段主链规划 + 1 个横切画风层 + 2 段生成 + 1 套 QA）
> 口径：只写能在 `SKILL.md` / `scripts/*.mjs` / `canvas.json` / `examples/*.json` 里读到的事实；推断处标「推断」
> 相关文档：[shuohao-plugin-dataflow.md](shuohao-plugin-dataflow.md)（指令与数据怎么过插件）、[skills-pipeline-gap-analysis.md](skills-pipeline-gap-analysis.md)（缺口清单）、[canvas-projection-spec.md](canvas-projection-spec.md)（投影规范）

---

## 0. 先看四句话

1. **管线 = 一条文件链 + 一条画布链。** 规划层（outline → characters → art → script → staging → storyboard）**只吃文件、吐文件**，全程不碰插件；只有 `character-refs`（出图）与 `novel-video`（出视频）真正调用生成工具。
2. **三种依赖形态并存**，必须分开看：**文件级**（`seed` / `--art` / `--script` 这类参数）、**画布级**（`plan.mjs` → `canvas_apply` → 人改 → `canvas_pull` 回写）、**运行时级**（生成工具读项目配置、参考图、门）。混在一起看会得出「改了上游，下游必然跟着改」的错误结论——实际上**没有一处是自动重算的**。
3. **跨阶段共享的只有两套坐标**：业务 id（`C01` 角色 / `S01` 场景 / `P01` 道具）与段号（`E01-01` + 切序）。所有对账门（角色对账、场景对账、节拍认领、`kf-<段号>-<切序>`）都建立在它们上面；id 一改，下游全部断。
4. **画布是投影，不是真相源。** 每个 skill 的真相在自己的 JSON；画布可编辑字段要 `canvas_pull({apply:true})` 回写后 `validate` 才看得见（7 个规划 skill + character-refs 的「校验/重投影」前都有这一步；staging 例外，它的 `stage` 卡走 `data` 回写，`canvas_pull` 是空操作）。

---

## 1. 全景：谁产什么、谁吃谁

```mermaid
flowchart LR
  BOOK["小说原文 / 短故事 .txt"]

  subgraph PLAN["规划层 · 只吃文件吐文件（不碰插件）"]
    direction TB
    OL["novel-outline<br/>outline.json"]
    CA["novel-characters<br/>cast.json"]
    AR["novel-art<br/>art.json / art.styled.json"]
    SC["novel-script<br/>script.json"]
    ST["novel-staging<br/>staging.json"]
    SB["novel-storyboard<br/>storyboard.json"]
  end

  subgraph GEN["生成层 · 吃画布 + 插件能力"]
    direction TB
    CR["character-refs<br/>asset.json + PNG"]
    VD["novel-video<br/>video-plan.json"]
    CLIP["画布 video 节点<br/>⑦ 视频"]
  end

  BOOK --> OL
  OL -->|"seed：characters"| CA
  OL -->|"seed：scenes / props"| AR
  OL -->|"seed：episodes / beats"| SC
  CA -->|"--cast：角色名黑名单 / 报告显示名"| AR
  AR -->|"--art：场景 / 光照 / 道具对账"| SC
  OL -->|"C01 → 人名"| ST
  AR -->|"地点名 + space.items + 场景图"| ST
  SC -->|"seed：场次 / 人物 / 地点 / 光照"| ST
  SC -->|"seed：节拍清单 + 每拍秒数"| SB
  AR -->|"锚点 / 光照 / space.camera.yaw"| SB
  CA -->|"形象要点 / 禁人名"| SB
  ST -.->|"blocking 句（人工抄写，不自动读）"| SB
  SB -->|"cuts → chunk + kf 帧引用"| VD
  CR -->|"参考图（图集 views / 媒体节点）"| VD
  VD -->|"comfy_generate_video"| CLIP
  CLIP -->|"video_concat"| OUT["成片"]
```

**读法**：实线 = 有明确命令/参数落地的数据边；虚线 = 需要模型或人做一次文本搬运。注意 `novel-style` 不在这张主链上——它是横切层（见 §3.8）。

---

## 2. 同一份数据的三条通道

每个阶段都同时存在这三条通道，任何一条被跳过都会出现「看起来做了、其实没生效」（典型：画布上改了提示词，但没 `canvas_pull`，`validate` 校验的是旧快照）。

```mermaid
flowchart LR
  JSON["阶段 JSON<br/>（唯一真相源）"]
  PLAN["canvas-plan.json<br/>（plan.mjs 确定性展开）"]
  NODE["画布节点<br/>entity / stage / page / media"]

  JSON -->|"plan.mjs"| PLAN
  PLAN -->|"canvas_apply<br/>按 key 幂等 upsert"| NODE
  NODE -->|"人在画布改可编辑字段"| NODE
  NODE -->|"canvas_pull(apply:true)<br/>按 source.path 回写"| JSON
  JSON -->|"validate / render / export"| OUT["报告 · 投产包 · 校验结论"]
  NODE -->|"ref_nodes / --staging / 门 / 报告插图"| RUNTIME["生成工具 & 下游 skill"]
```

| 通道 | 方向 | 谁负责 | 失效方式 |
| --- | --- | --- | --- |
| 文件级 | 上 → 下（`seed` 参数） | 阶段脚本（确定性搬运） | 上游改了**不会**自动重 seed，下游仍是旧骨架 |
| 画布级 | 文件 ⇄ 画布 | `plan.mjs` + `canvas_apply` + `canvas_pull` | 忘记 pull：校验旧快照；忘记重跑 plan：画布显示旧值 |
| 运行时级 | 画布 → 生成工具 | `comfy_generate_*`（读项目配置 + 参考图 + 门） | 引用解析失败会抛 `ref-unresolved` 并给候选（v1.2x 起不再静默跳过）；档位/画幅取项目配置，传参覆盖才生效 |

---

## 3. 逐阶段：输入 / 产物 / 下游 / 门

每个阶段都写四行：**输入**（标 [硬] 缺了不成立 / [软] 有则更好）、**产物**（文件 + 画布节点）、**下游**（谁用什么命令吃）、**门**（本层代码质量门数量）。

### 3.1 novel-outline —「什么」：结构与分集

- **输入**：小说原文 + Step 0 拍板的参数（集数 × 单集时长、题材）；可选已有 `cast.json` 当人物原料。
- **产物**：`outline.json`（`params` / `adaptation` / `characters` / `scenes` / `props` / `beats` / `episodes`）、`-outline.md`、`outline-report.html`、`canvas-plan.json`；画布 **① 大纲** = 每集一个 `entity`（key `outline:episodes[i]`）+ 1 个 `page`。
- **下游**：`novel-characters seed`（characters）、`novel-art seed`（scenes / props）、`novel-script seed`（episodes / beats）、`novel-staging --outline`（C01 → 人名）、`novel-storyboard --outline/--cast`。
- **门**：14 道（角色分档、主场景上限、爽点间隔、钩子、引用完整、叙述体无对白……）。**它没有任何上游**——整条链的根。

### 3.2 novel-characters —「谁」：角色设定 + 提示词

- **输入**：原文；[软] `outline.json` 走 `seed`（名单与分档不再重判）。
- **产物**：`cast.json`（`characters[].{name, aliases, importance, oneLiner, persona, image.{prompt,sheet}, voice.prompt}`）、`-cast.md`、`report.html`；画布 **② 角色设定** = 每角色一个 `entity`（key `cast:characters[i]`，可编辑 `oneLiner` / `persona.appearance` / `persona.temperament` / `voice.prompt` / `image.prompt`）+ 1 个 `page`。
- **下游**：`novel-art --cast`（禁人名核对 + 报告名）、`novel-script --outline`（爽点认领 / 人名）、`novel-storyboard --cast`（禁人名）；`image.sheet` 供 `comfy_generate_image(attach_to=卡)` 出设定图。
- **门**：结构、`importance` 枚举、引文逐字、出图提示词不含人名、语言分工、非内置语言必须有 `ui`。
- **注意**：`cast.json` 与 `character-refs/asset.json` **没有数据边**——两者是并行资产，只靠 `meta.character` 在画布上关联（§3.8）。

### 3.3 novel-art —「哪里 + 手里拿的」：场景 / 道具设定

- **输入**：`outline.json` 走 `seed`（场景 id / 主场景 / 出现集 / 爽点 / props）；[软] `cast.json` 做禁人名；[软] `style.json` 走 `style-join`。
- **产物**：`art.json`、`art.styled.json`（拼了画风的生成用版本）、`-art.md`、`art-report.html`；画布 **③ 场景卡**（key `art:scenes[i]`）/ **③ 道具卡**（key `art:props[i]`）/ **③ 美术报告** `page`。卡上的 `generate` 描述让画布按钮能出图，结果写回卡片媒体字段。
- **下游**：`novel-script --art`（场景 / 光照状态 / 道具对账）、`novel-staging --art`（地点名 + `space.items` + 场景图）、`novel-storyboard --art`（锚点 / 光照 / 批次单嵌图）。
- **门**：10 道（锚点 3–5、光照 ≥1、无人、提示词全英文、不含角色名、变体引用完整；道具：状态 ≥1、尺度短语、反向词禁手、纯白背景）。
- **关键**：`space`（`camera.yaw` + `items[]`）是**空间真相源**，站位与分镜的空间对账都从这里出发。

### 3.4 novel-script —「戏」：场次 + 节拍流 + 台词

- **输入**：[硬] `outline.json`（`seed` 搬 `targetSeconds` / `hook` / `suspense` / 爽点认领 / 候选场景人物）；[软] `--art`、`--outline`。
- **产物**：`script.json`（`episodes[].{targetSeconds, hook, cliff, hookBeat, beatsClaimed, scenes[].{sceneId, lighting, characters, props, flow}}`）、`-script.md`、`script-report.html`；画布 **④ 剧本** = 每场一个 `entity`（key `script:episodes[e].scenes[s]`，可编辑 `flow`(json) / `lighting`）+ 1 个 `page`。
- **下游**：`novel-staging seed`（场次 / 人物 / 地点 / 光照）、`novel-storyboard seed`（节拍清单 + 每拍秒数）、报告里的「配音对齐单」→ TTS。
- **门**：10 道（时长 ±15%、单句 ≤35 字、说话人合法、钩子悬念、钩子具象前 3 拍、每场有动作、爽点认领、角色对账、场景/光照/道具对账）。
- **注意**：本层**不分镜头**，台词是结构化条目（`flow` 里 action / line 交替）——这是分镜能机械对账的前提。

### 3.5 novel-staging —「开场谁在哪」

- **输入**：[硬] `script.json` 走 `seed`（地点按首次出现排序、每场集号场号、出场人物）；[软] `art.json`（地点名、`space.items`、场景图）、`outline.json`（C01 → 人名）、场景图 `images/<地点名>-sheet.png`。
- **产物**：`staging.json`（`locations[].{sceneId, name, readFrom, items[]}`、`scenes[].{ep,scene,sceneId,lighting,cast,places[],extras,extrasWhere,why}`）、`staging-report.html`（可拖动，默认主交付）、`canvas-plan.json`；画布 **⑤ 站位** = 每场一个 `stage` 复合节点（key `staging:scenes[i]`）——**没有 `page` 节点**（卡片就是报告）。
- **下游**：`novel-storyboard` 的 `blocking` 字段（**照抄** `blocking` 命令输出的开场走位句，人工搬运）；`novel-storyboard validate --staging` 的软门 `space-consistency`。
- **门**：8 道（认图 4–20 件、`box` 合法、每场地点都有认图、出场人物不多不少、在场落点合法、同侧不叠人、群演写明、`enter-at` 与剧本拍号一致）+ 空间对账 `space-items`（按图认的硬拦）。

### 3.6 novel-storyboard —「怎么拍」

- **输入**：[硬] `script.json`（`seed` 展开 `seedScenes`：每拍编号 / 种类 / 秒数 / 说话人）；[软] `--outline` `--cast` `--art` `--staging` `--shots`（外部配方卡库，开第 18 道门）。
- **产物**：`storyboard.json`（顶层 `aspectRatio`；`episodes[].segments[].{id, sceneIndex, cuts[], h3Prompt, blocking, soundscape, music}`，`cuts[].{beats:[起,止], seconds, size, camera, characters, props, frame, shot, lens, cameraPosition, composition, eyeline, focus, stability}`）、`-storyboard.md`、`storyboard-report.html`、`export` 投产包（`E01-01/f*.png` + `prompt.md` + `manifest.json`）；画布 **⑥ 分镜** = 每段一个 `entity`（key `storyboard:episodes[e].segments[s]`，可编辑 `h3Prompt` / `blocking` / `soundscape` / `music`）+ 1 个 `page`。
- **下游**：`novel-video`（`plan.mjs` 读段与切，拆 chunk）、分镜图出图（画布 `cut-image` 动作按 `cut.frame` 建 `kf-<段号>-<切序>` 帧节点）、TTS 配音对齐。
- **门**：18 道（节拍全覆盖、段 ≤10s、切 2–5s、台词装得下、H3 对齐指令逐字、切点时刻逐个对、台词逐字进 `<d>`、提示词语言、禁人名、构图字段齐全、场次/人物/道具对账、配方对账……）+ 框外检查 `aspectRatio ∈ {16:9, 9:16}`。

### 3.7 novel-video —「怎么渲」

- **输入**：[硬] `storyboard.json`（段 + 切 + `h3Prompt`）；[硬] 帧节点已存在（`kf-<段号>-<切序>`）；档位来自**项目配置** `video.tier`（脚本的 `--tier` 只用于本地帧网格规划，不传给生成工具）。
- **产物**：`video-plan.json`（`segments[].chunks[].{planId, start, seconds, length, cutIndexes, refs, pictureRefs, prompt}`）、画布 **⑦ 视频** 的 `video` 节点（`meta.{segmentKey, segmentId, planId, chunkIndex}`）、段成片 / 集成片。
- **下游**：`comfy_generate_video`（`type=r2v`，`ref_nodes=chunk.refs`）→ 自检 → `video_concat`。
- **门**：本层无自有门；受插件侧硬门约束（配置门 / 逐镜自检门 / 创作批准门）。镜头表一致性门按 `Sxx` 匹配，本线标题形如 `E01-01-1 片段`、不带 `Sxx`，**不参与**该门。

### 3.8 横切层：novel-style × character-refs

这两项不在主链上，而是被主链**按需取用**：`style.json` 决定所有图共用的那一层质感，`asset.json` 提供视频生成真正要的参考图。

```mermaid
flowchart LR
  STY["novel-style<br/>style.json<br/>⓪ 项目画风"]
  STY -->|"style-join.mjs<br/>place.world + render + palette"| ASTY["art.styled.json<br/>（生成用版本）"]
  STY -->|"restyle --from-style<br/>render + person.skin + palette"| CR["character-refs<br/>asset.json（lookHash 变化 → 图标过期）"]
  STY -->|"render + palette<br/>（调用方附加到提示词）"| PROMPT["分镜 / 视频提示词的风格段"]
  CR -->|"图集 views / 帧节点"| GEN["comfy_generate_image / video<br/>ref_nodes"]
  ASTY --> GEN
```

- **novel-style 产物**：`style.json` + 画布 ⓪ 一个 `entity`（key `style:project`，可编辑 render / person.skin / place.world / palette / neg.*）。
- **character-refs 产物**：`asset.json`（每张图全版本）+ PNG + `character-refs.html` + 画布 ② **角色参考图集**（每角色一个 `entity`，key `charrefs:<slug>`，`views` 只读、8 个输入槽可编辑）。
- **口径**：角色 = `render + person.skin + palette`；场景 = `place.world + render + palette`；道具 = `render + palette`。**人物词绝不能进 `render`**（会把人物烙进场景图）。
- **下游**：参考图 → 视频 `ref_nodes`（按图集节点 `#views[i]` 或帧节点 id）；`asset.json` 与 `cast.json` **没有数据边**（只靠 `meta.character` 关联，§7 第 7 条）。

### 3.9 阶段间的「非显然边」

| 边 | 实际发生了什么 | 为什么容易误判 |
| --- | --- | --- |
| `script → staging` | `seed` 把**场**摊平，地点按首次出现顺序去重 | staging 的 `sceneIndex` 与 script 的 `scenes[i]` 不是同一套下标，靠 `sceneId` 对上 |
| `staging → storyboard` | 只有一句 `blocking` 文本，人工/模型抄进段里 | `storyboard` **不读** `staging.json`；给了 `--staging` 也只是跑软门 |
| `storyboard → video` | 读的是 JSON 的段与切，不是画布 | 改画布 `h3Prompt` 若没 pull 回写，`video-plan` 生成的是旧词 |
| `art → 出图` | 卡片的 `generate` 描述 + agent 调 `comfy_generate_image(attach_to=…)` | 产物不回写成散图节点，只写进卡片媒体字段 |
| `storyboard → 分镜图` | 段卡的 `cuts[i].picture` / `keyframeId` 指针 + `kf-*` 帧节点 | 帧节点由**插件**的画布动作建，skill 只算 id（§7 第 3 条断点） |

---

## 4. 字段级依赖矩阵

只列**真的被下游读过**的字段（读法：`seed` / `--xxx` 参数 / 对账门 / 生成参数）。路径简写：`script.scenes[]` = `script.episodes[].scenes[]`，`art.scenes[]` 同理。

| 上游字段 | 下游消费点 | 怎么读 | 有门兜住吗 |
| --- | --- | --- | --- |
| `outline.params.minutesPerEpisode` | `script.episodes[].targetSeconds` | `seed` 算 `×60` | 剧本时长 ±15% 门 |
| `outline.characters[].id` | `script.scenes[].characters[]` → `storyboard.cuts[].characters[]` → `staging.cast[].id` | 原样透传 | 角色对账 / 场次人物对账 |
| `outline.characters[].tier` | `cast.characters[].importance` | `seed` 映射 lead→protagonist / support→supporting / functional→minor | 分档枚举门 |
| `outline.characters[].role` / `from` | `cast.seedNote` | `seed` | 无（提示性） |
| `outline.characters[].arc` | `cast.persona.arc` | `seed` | 无 |
| `outline.characters[].name` | 报告显示名 / 禁人名检查 / `staging` 人名 | `--outline` / `--cast` | 出图与视频提示词禁人名门 |
| `outline.episodes[].suspense` | `script.episodes[].cliff` | `seed` | 钩子悬念门 |
| `outline.episodes[].hook` | `script.episodes[].hook` | `seed` | 钩子门 |
| `outline.beats[].{episode,type}` | `script.episodes[].beatsClaimed` | `seed` 按集聚合 | 爽点认领门 |
| `outline.scenes[].{id,name,primary,reusePlan}` | `art.scenes[]` → `script.scenes[].sceneId` → `staging.locations[].sceneId` → `storyboard.segments[].sceneIndex` | 逐段 `seed` 透传 | 场景对账门 |
| `outline.props[]` | `art.props[]` → `script.scenes[].props` → `storyboard.cuts[].props` | `seed` + 对账 | 道具对账门 |
| `art.scenes[].lighting[].state` | `script.scenes[].lighting` → `staging.scenes[].lighting` → 分镜批次单 | 对账 + `seed` | 光照对账门（剧本层） |
| `art.scenes[].anchors` | 场景提示词 / 认图核对 / 批次单 | 人工 + 报告 | 无（质量门在本层） |
| `art.scenes[].space.items` | `staging.locations[].items` 的合法性 | 编项门 | `space-items`（按图认的硬拦） |
| `art.scenes[].space.camera.yaw` | `storyboard` 的世界→画面换算 `worldSideToScreen` | 段上 `spaceRef` 校验 | `space-consistency`（软） |
| `art.scenes[].image.rev` | `staging.locations[].sceneImageRev` | 版本比对 | 不一致提示「重新认图」 |
| `script.episodes[].scenes[].beats[].{n,seconds}` | `storyboard.seedScenes` → 切镜认领与时长 | `seed` 展开 | 节拍全覆盖 / 台词装得下 / 时长门 |
| `script.scenes[].characters` | `staging.cast[]`；`storyboard` 同框 ≤3 | `seed` + 对账 | 出场人物不多不少 / 同框门 |
| `script.scenes[].flow`（台词逐字） | `storyboard.cuts[].beats` → `h3Prompt` 的 `<d>` 块 | 认领区间的台词 | 台词逐字进 `<d>` 门 |
| `staging.scenes[].places`（`blocking` 句） | `storyboard.segments[].blocking`（每场第一段） | **人工抄写** | 无（只是文本） |
| `storyboard.aspectRatio` | 下游出图 / 视频画幅 | 「正式合同」 | ⚠️ 断点，见 §7 |
| `storyboard.cuts[].frame` | `kf-*` 帧节点的生成提示词 | 画布 `cut-image` | 分镜图提示词门 |
| `storyboard.cuts[].{seconds,picture,keyframeId}` | `video-plan` 的 chunk 边界 / refs | `plan.mjs` | 无（本层门在下游） |
| `storyboard.segments[].h3Prompt` | `video-plan.chunks[].prompt` | 重写 + 切点重映射 | H3 逐字对账门 |
| `style.*` | `art.styled.json` / `character-refs` look / 视频提示词风格段 | `style-join` / `restyle` | style 自身 lint |

---

## 5. 画布层：分组、节点、回写坐标

```mermaid
flowchart TB
  subgraph FILES["工作区文件（真相源）"]
    direction LR
    F0["style.json"]
    F1["outline.json"]
    F2["cast.json"]
    F3["art.json"]
    F4["script.json"]
    F5["staging.json"]
    F6["storyboard.json"]
    F7["asset.json"]
  end
  subgraph CANVAS["画布（投影 + 人工编辑）"]
    direction LR
    G0["⓪ 项目画风"]
    G1["① 大纲"]
    G2["② 角色设定 / 参考图集"]
    G3["③ 场景卡 / 道具卡"]
    G4["④ 剧本"]
    G5["⑤ 站位（stage）"]
    G6["⑥ 分镜"]
    G7["⑦ 视频（video 节点）"]
  end
  F0 --> G0
  F1 --> G1
  F2 --> G2
  F7 --> G2
  F3 --> G3
  F4 --> G4
  F5 --> G5
  F6 --> G6
  G6 -->|"cut-image 抽卡"| KF["kf-段号-切序 帧节点"]
  KF --> G7
  G0 -.->|"canvas_pull(apply)"| F0
  G1 -.->|"canvas_pull(apply)"| F1
  G2 -.->|"canvas_pull(apply)"| F2
  G3 -.->|"canvas_pull(apply)"| F3
  G4 -.->|"canvas_pull(apply)"| F4
  G6 -.->|"canvas_pull(apply)"| F6
```

| 分组 | 节点 | key | 可编辑（回写目标） | 只读 / 派生 |
| --- | --- | --- | --- | --- |
| ⓪ 项目画风 | `entity` | `style:project` | render / person.skin / place.world / palette / neg.* / rules | label / medium / version |
| ① 大纲 | `entity` + `page` | `outline:episodes[i]` | hook / synopsis / suspense | sceneCount / characterCount |
| ② 角色设定 | `entity` + `page` | `cast:characters[i]` | oneLiner / persona.appearance / persona.temperament / voice.prompt / image.prompt | persona.personality / importance |
| ② 角色参考图集 | `entity`（gallery） | `charrefs:<slug>` | 输入槽 8 个（identity 只读，其余可改） | views / catalog |
| ③ 场景卡 / 道具卡 | `entity` + `page` | `art:scenes[i]` / `art:props[i]` | summary / scale / prompt / negativePrompt | anchors / lighting / states |
| ④ 剧本 | `entity` + `page` | `script:episodes[e].scenes[s]` | flow(json) / lighting | characters / props / beats |
| ⑤ 站位 | `stage`（**无 page**） | `staging:scenes[i]` | data.places / extras / extrasWhere / why（走 `POST /canvas/node` 回写，不走 `canvas_pull`） | data.items（认图结果） |
| ⑥ 分镜 | `entity` + `page` | `storyboard:episodes[e].segments[s]` | h3Prompt / blocking / soundscape / music | cuts / duration |
| ⑦ 视频 | `video` | 由生成工具建 | — | 片段 meta / selfCheck |

**两条铁律**（8 个 skill 一致）：

1. **不手写 `canvas_put`**——节点由各 skill 的 `plan.mjs` 确定性产出，按 `key` 幂等；数量对不上就修 JSON 重跑 plan。
2. **报告 `page` 在首轮投影时是 `optional`**（HTML 还没 render），`--html` 重跑后变必填。跳过 = 正常，删节点 = 错。

---

## 6. 变更传播：改一个上游，谁会过期

```mermaid
flowchart LR
  OL["outline.json"] -->|"改角色 / 场景 / 集数"| D1["cast 名单 · art 场景 · script 场次 · staging 地点 · storyboard 节拍<br/>（要各自重 seed）"]
  SC["script.json"] -->|"改节拍 / 台词 / 时长"| D2["storyboard 节拍认领失效 · 配音对齐单失效"]
  AR["art.json"] -->|"换场景图 / 改 space"| D3["staging 需重新认图（readFrom 回 picture）· storyboard 空间门"]
  SB["storyboard.json"] -->|"改 cut 时长 / 秒数"| D4["h3Prompt 对齐指令与切点漂 → validate 逐字拦 · video chunk 边界变"]
  STY["style.json"] -->|"改介质 / 皮肤 / world"| D5["character-refs lookHash 过期 · art 要重跑 style-join"]
  CV["画布上改字段"] -->|"没 canvas_pull"| D6["validate 校验旧快照"]
  VD["重渲 clip"] -->|"新版本"| D7["clips 批准失效 · 段成片需重拼"]
```

| 改动 | 必须做的动作 | 不做会怎样 |
| --- | --- | --- |
| `outline.json` 的角色 / 场景 / 集数 | 重跑 `seed`（characters / art / script）→ 各自 `validate` | 下游还引用被删的 `C0x` / `S0x`，`refs-*` 门会点名，但**骨架不会自动更新** |
| `script.json` 的节拍 / 台词 | 重跑 `novel-storyboard seed`（会丢已切好的镜头）或手工改 `cuts[].beats` | 节拍认领门点名「未覆盖 / 重复认领」 |
| `storyboard` 的 cut 秒数 | 重跑 `validate`（H3 对齐指令会漂）；重跑 `novel-video plan` | 生成时长与 `<d>` 台词秒数不匹配 |
| `art` 的场景图换了 | `novel-staging` 回 Step 2 重新认图 | 站位落在图上不存在的东西上 |
| `style.json` | `character-refs restyle` + `novel-art style-join` | 图集仍按旧画风，且 `lookHash` 标记过期 |
| 画布字段 | `canvas_pull({apply:true})` → `validate` | 校验的是投影时的旧快照 |
| 重渲某镜 | 重新 `canvas_record_check` + `video_concat` | 旧批准仍指向旧片段（批准已失效） |

---

## 7. 已知断点（有证据，别当成设计）

| # | 断点 | 证据 | 后果 |
| --- | --- | --- | --- |
| 1 | **`aspectRatio` 没写进项目设置** | `skills/` 里 0 处 `canvas_set_state`（grep 全目录，只有 QA skill 的示例）；`storyboard.json` 只把它当自己的合同；[skills-pipeline-gap-analysis.md](skills-pipeline-gap-analysis.md) §0 亦记录 | 竖屏项目：分镜按 9:16 排，`comfy_generate_video` 按项目默认 16:9 推导 → 静默出横屏（推断；依据是工具按项目 `aspectRatio` 推导 + 无人写它） |
| 2 | **`staging → storyboard` 是文本边** | `novel-staging/SKILL.md` 明写「novel-storyboard 目前**不自动读** staging.json」 | 站位改了不重抄，分镜第一段的走位句仍是旧的 |
| 3 | **分镜图（kf 帧）没有归属 skill** | 帧节点由插件画布动作 `POST /canvas/node/<id>/cut-image` 建（`lib/index.js` 的 cut-image 段）；`novel-storyboard` 只写 `frame` 提示词、`novel-video` 只算 id | 没抽卡就跑 video：`refs` 指向不存在的节点 |
| 4 | **`refs` 与 `pictureRefs` 双口径** | `novel-video/scripts/plan.mjs`：`refs` 是可计算的 kf 节点 id（编排真相），`pictureRefs` 只给导出/兼容 | 消费方误用 `pictureRefs` 当生成参考 → 变成路径引用 |
| 5 | **画布 ⇄ JSON 的拉取靠纪律** | 每个 SKILL 的「校验」前都写「先 `canvas_pull({apply:true})`」（staging 为空操作，走 `data` 回写） | 人改得越多，校验越失真 |
| 6 | **画风有两条并行出口，容易只用一条** | `art.json` 本身画风中立，出图必须用 `art.styled.json`；`character-refs` 用 `restyle --from-style` 另走一路 | 场景有画风、角色没有（或反之），成片两种质感 |
| 7 | **`cast` 与 `asset` 无数据边** | `character-refs/SKILL.md`：两者按 `meta.character` 关联，「存储不合并」 | 改角色设定不会让参考图集过期，全靠人记得重出 |

---

## 8. 速查：每条边对应哪条命令

| 边 | 命令 / 调用 |
| --- | --- |
| 原文 → outline | `novel-outline.mjs validate <outline.json> --stage beats` → `render --md/--html` |
| outline → cast | `novel-characters.mjs seed <outline.json> > seed.json` |
| outline → art | `novel-art.mjs seed <outline.json> > art.json` |
| outline → script | `novel-script.mjs seed <outline.json> --eps 1-3 > script.json` |
| cast → art | `novel-art.mjs validate art.json --cast cast.json` |
| art → script | `novel-script.mjs validate script.json --outline outline.json --art art.json` |
| script → staging | `novel-staging.mjs seed <script.json> --art art.json --outline outline.json` |
| script → storyboard | `novel-storyboard.mjs seed <script.json> --eps 1-3 --aspect 16:9` |
| staging → storyboard | `novel-staging.mjs blocking staging.json`（句子粘贴进 `segments[].blocking`） |
| storyboard → video | `node skills/novel-video/scripts/plan.mjs <storyboard.json> --out video-plan.json --tier balanced` |
| style → art | `node skills/novel-art/scripts/style-join.mjs art.json style.json --out art.styled.json` |
| style → character-refs | `character-refs.mjs restyle <asset.json> --from-style <style.json>` |
| 文件 → 画布 | `node <skill>/scripts/plan.mjs <doc.json> --out canvas-plan.json [--html <report>]` + `canvas_apply` |
| 画布 → 文件 | `canvas_pull({ apply: true })` |
| 出图 | `comfy_generate_image({ prompt, attach_to: { nodeId, field } })` / `comfy_generate_image_request({ request_path })` |
| 出视频 | `comfy_generate_video({ type:'r2v', prompt: chunk.prompt, ref_nodes: chunk.refs, length: chunk.length })` |
| 成片 | `video_concat({ nodes: [...] })` |

---

## 9. 一句话总结依赖拓扑

> **一条线性文件链 + 一个横切画风层 + 一个画布投影层，所有跨阶段的「自动」都只发生在 `seed`（确定性搬运）与 `validate`（确定性对账）两处；其余衔接（staging 的走位句、分镜图的抽卡、画幅的同步）目前都是人工/模型搬运，属于已知断点。**
