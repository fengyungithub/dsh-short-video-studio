# 短剧管线 skills 缺口分析

> 日期：2026-12-01 ｜ 范围：`skills/` 下 8 个随包分发的 skill（novel-outline → novel-characters → novel-art → novel-script → novel-staging → novel-storyboard → novel-video，加上 character-refs 与 QA 用的 skill-dryrun-debugger）
> 结论口径：**只写已验证的事实**（命令输出 / 代码行号 / 文件行号）。凡是推断都标「推断」。

---

## 0 结论速览

| # | 缺口 | 严重度 | 一句话 |
|---|---|---|---|
| 1 | **没有任何 skill 用 `ask_user_question`** | P0 | 8 个 skill 里 0 处调用；`canvas_approve` 也只有 QA skill 的示例里出现，生产 skill 一次都不调。人工确认全靠散文（「摆给用户拍板」「用户确认后才往下走」），在 TUI / 飞书渠道等于没有确认，也**不会触发插件的 pre-ask 自动送达**。 |
| 2 | **画幅契约断在 storyboard → video** | P0 | `storyboard.json` 的 `aspectRatio` 自称「正式合同」，但没人写进画布设置；`novel-video` 不传 `width/height`，插件按项目设置 `aspectRatio`（默认 **16:9**）推导 ⇒ 竖屏短剧静默出横屏。 |
| 3 | **分镜图（`picture`）没有归属人** | P0 | storyboard 说「下游出完放这儿」、video 说「把 pictureRefs 物化成画布图片节点」，但**没有任何 skill 负责生成**；`picture` 目前只由画布 UI 的 `POST /canvas/node/<id>/cut-image` 写（`lib/index.js:11606`）。 |
| 4 | **参考图传进去会被静默丢弃** | P0 | `pictureRefs` 是工作区**文件路径**，`ref_nodes` 只认「画布图片节点 id / 资产 id」。`resolveRefImage()` 对路径返回 `null`，`runRender` 里 `if (name) refs.push(name)` 直接跳过（`lib/index.js:3768`、`4435`）⇒ r2v 变成零参考生成，**连 warning 都没有**。 |
| 5 | **角色参考图集同样不能作 `ref_nodes`** | P1 | character-refs 的产物写进 entity 节点的 `values.views`（mediaList），`writeMediaIntoNode` 不写 `node.media` ⇒ `resolveRefImage` 认不出。要复用只能先把图入库成 `character:` 资产，而 skill 没写这一步。 |
| 6 | **门声明基本是空转** | P1 | 7 份 `gates.json` 把 `plan/shot/config/approval/production` 全设 `false`——v1.21 起这些门**默认就是关的**（`lib/index.js:982`），声明等于没声明；理由文案还停在「关掉插件的流程门」的旧世界。唯一有效的是 `h3.contract=minimax-h3-i2va`，但没有 skill 让 agent 调 `canvas_set_state(gatesFromSkill=…)`，所以**连这一条也没被采纳**。 |
| 7 | **`novel-video` 是半成品** | P1 | 只有 V0/V1（拆 chunk + 重写 prompt），CHANGELOG 自己写着「V2–V6（生成/自检/拼接/主题/迁移）待接」；无 `gates.json`、无 `.dsh-studio-manifest`、路径写成 `scripts/plan.mjs` 而不是 `{baseDir}`。 |
| 8 | **自带 QA 链路对这批 skill 完全瞎** | P1 | `scripts/skill-check.mjs` 的 STEP 正则只认 `## STEP n`（大写），8 个 skill 全报 `steps 0 (none)`；`skill-dryrun --list-steps` 直接回「没有解析到 `## STEP n` 标题」；`skill-dryrun-debugger` 的全文示例还停在已删除的 `story-short-generator` 与已废弃的 `flow=` / `canvas_write_prompt_bank`。 |
| 9 | **2/8 自测现在就是红的** | P2 | `novel-characters`（断言 `canvas.json` 是 `record`，实际 `entity`）、`novel-staging`（断言 plan 节点 `layout==='stage'` 且模板有 stage 段，实际 `layout='default'`、模板只有 `why`）——FORK.md §5「自测必须全过」已破。 |

---

## 1 分析范围与验证方法

读完的文本：8 个 `SKILL.md`（共 2096 行）、8 份 `canvas.json`、7 份 `gates.json`、`skills/FORK.md`、`CHANGELOG.md` 头部、`novel-video/scripts/plan.mjs`。

跑过的命令与结果：

| 命令 | 结果 |
|---|---|
| `node scripts/skill-check.mjs <skill>` ×8 | 全部 `0 blocker · 0 major`，但每份都报 `steps 0 (none)` ← **静态检查的步骤覆盖率检查在这批 skill 上完全空转** |
| `node scripts/skill-dryrun.mjs --skill novel-video --list-steps` | 「（没有解析到 `## STEP n` 标题；场景可只用 note/user 步骤）」 |
| `cd skills/<s> && node scripts/selftest.mjs` ×8 | 6 通过（outline 249 / art 151 / script 228 / storyboard 384 / character-refs 234 / video 10 段 14 chunks）；**2 失败**（characters、staging） |
| `comfy_list_workflows` | 视频三档统一 `帧数 = 5 + 17k ≤ 310（24fps）` ⇒ **合法上限 294 帧**，不是 303 |
| `canvas_get_state` | 本会话 `configured:false`、`aspectRatio:"16:9"`、`mode:"quality"`、`approvals.*` 全 `approved:false / hasAskProof:false` |
| 读 `lib/index.js` / `lib/canvas-media.js` | 门解析层（982–1098）、参考图解析（3768–3782、4435）、容量门（4450–4470、618–650）、自检门（7102–7256）、`canvas_record_check`（9615+）、cut-image 端点（11606） |

范围外：没有真跑 ComfyUI、没有改任何 `SKILL.md`、没有评价片子观感。

---

## 2 管线现状：谁产什么，谁真的生成媒体

```
novel-outline    → outline.json    （结构/分集；canvas: ① 大纲）
novel-characters → cast.json       （角色文字设定 + 出图提示词；② 角色设定）
novel-art        → art.json        （场景/道具设定 + 空景提示词；③ 场景卡/道具卡）
novel-script     → script.json     （场次/节拍/台词；④ 剧本）
novel-staging    → staging.json    （每场开场站位；⑤ 站位，stage 主题卡）
novel-storyboard → storyboard.json （段/切/分镜图提示词/H3 提示词；⑥ 分镜）
novel-video      → video-plan.json （chunk + 重写后的 H3 prompt；⑦ 视频 由生成工具建节点）
character-refs   → asset.json + PNG（② 角色参考图集，entity + mediaList）
```

**关键事实：整条管线里真正调用生成工具的只有两处**

| 工具 | 出现在哪 | 说明 |
|---|---|---|
| `comfy_generate_video` | `skills/novel-video/SKILL.md:76` | 唯一的视频生成调用，且只有 V1 的纸质指令 |
| `comfy_generate_image` / `comfy_generate_image_request` | `skills/character-refs/SKILL.md` | 角色参考图 |
| `extract_frame` | **0 个生产 skill**（只有 QA skill 提到） | novel-video 写的是「抽首/中/末帧」，没点工具名 |
| `canvas_put`（媒体节点） | **0 个 skill** | 把工作区 png 变成画布图片节点的工具是 `canvas_put({ kind: "image", path })`（旧 `canvas_add_media` 已下线，见 v1.21） |
| `canvas_write_prompt` | **0 个生产 skill** | 提示词节点全靠工具自动持久化 |
| `video_concat` | 1（novel-video） | 只写了「只用 video_concat 做硬切」 |
| `video_refine` / `video_interpolate` / `comfy_generate_music` | **0 个 skill** | 交付画质（1080p/2K/48fps）与 BGM 在流程里没有位置 |

其余图片（角色设定图、场景设定图、分镜图）**都不是 skill 产的**：novel-characters / novel-art 把它们挂在画布卡的 `generate` 按钮上（人点），novel-storyboard 干脆写「本 skill 不产生这些文件」。

---

## 3 缺口 A：人工确认门 —— 有没有用 ask 工具问用户决策？

### 3.1 事实：0 处

- `ask_user_question` 在整个 `skills/` 里只出现在两处，且都不是生产流程：`skills/FORK.md:32,74`（设计稿引用）、`skill-dryrun-debugger`（示例）。
- `canvas_approve` 同样只在 QA skill 的示例里出现。
- 生产 skill 的「确认」全是散文：

| skill | 原文（行号） | 有没有可执行动作 |
|---|---|---|
| novel-outline | `SKILL.md:99`「把三件事摆给用户拍板……不点头不进 Step 4」 | 无（没有 ask、没有 approve、没有落盘的批准标记） |
| novel-characters | `SKILL.md:116`「用户确认（或改完再确认）之后才往下走」 | 无 |
| novel-art | — | **没有任何人工确认点** |
| novel-script | — | 无 |
| novel-staging | — | 无 |
| novel-storyboard | — | 无 |
| novel-video | — | 无 |
| character-refs | `SKILL.md:116,153-161` 锚点确认 + `confirm` 子命令 | 有脚本级门（`gen` 拒出派生图），但**不产生 ask 凭据** |

### 3.2 为什么这是硬缺口（三条，都能追到插件代码）

1. **插件唯一认可的「人答过」证据是 ask 账本**：`canvas_approve` 绑定 `project.askLedger` 里一条「答复 = 锁定/批准」的 ask，否则拒绝并提示「还没问过人」（`lib/index.js:754-790` 附近文案、`7688`）。skill 不问 → 账本永远空 → 一旦用户打开创作批准门（项目配置里 `approval: on`），**每一步都被拒且无法自救**，只能用 `unattended:true` 自批（审计判红）。
2. **飞书 / TUI 的产物送达挂在 ask 上**：插件在 `tools/pre-execute` 拦 `ask_user_question`，先把画布未送达产物 `send_file` 出去（`lib/index.js:6018-6030`）。skill 不问 → **飞书/TUI 用户收不到任何简报、卡片、镜头表、片段**，只能回 Web 画布自己找。
3. **FORK 已经把这件事写成设计且标了「待实施」**：`skills/FORK.md:47-63` 列了 11 处「validate 前强制 `approvals.<stage>.askId`」，并要新增统一的 `approve --stage <key> --ask-id <callId>` 子命令。实测：8 个 skill 的脚本里**没有 `approve` 子命令、没有 `approvals` 字段**（`grep -rn "'approve'\|approvals" skills/*/scripts/*.mjs` 无命中，样例 JSON 也都没有 `approvals`）。

### 3.3 结论

> **没有。全部 8 个 skill 都没有用 `ask_user_question` 询问用户决策，也没有调用 `canvas_approve` 落批准。**
> 现有「确认」是给 AI 读的自然语言约束，不是机器可验证的门；在 Web 画布上勉强成立（用户能自己看卡片），在 TUI / 飞书 / 无人值守下等于不存在。

### 3.4 还有一个反向坑

`gates.json` 的 7 份声明**不会**触发「采纳后首个生成被拒一次」——因为它们只关流程门（本来就关），没有关掉契约门，`needsConfirm` 判据（关掉基线开着的门）不成立（`lib/index.js:1078-1083`）。所以「先问用户再 `gatesConfirmed=true`」这条流程在这批 skill 上根本不会被触发，agent 也就不会顺手学会「该问人了」。

---

## 4 缺口 B：媒体生成类指令问题

### B1 画幅合同断链（P0）

- `skills/novel-storyboard/SKILL.md:74`：`aspectRatio` 是「分镜与**下游出图**共同遵守的正式合同」，只接受 16:9 / 9:16。
- 实测：没有任何 skill 调 `canvas_set_state`（`grep -rn canvas_set_state skills/*/SKILL.md` 在生产 skill 里 0 命中）；`canvas_get_state` 显示本会话 `aspectRatio:"16:9"`、`configured:false`。
- `novel-video/SKILL.md:76-85` 的生成调用**不传 `width/height`**，插件按 `project.settings.aspectRatio` 推导（`lib/index.js:1255` 默认 `'16:9'`，`computeVideoSize`）。
- ⇒ 一个 9:16 的竖屏短剧，分镜按竖屏构图、画面提示词写竖屏，**渲染出来是 1344×768 横屏**，而且没有任何报错（配置门默认关，`config` 门只在显式打开时才校验）。

### B2 `pictureRefs` → `ref_nodes` 类型不匹配，且静默丢（P0）

- `video-plan.json` 里 `pictureRefs` 形如 `canvas/session-xxx/xxx.png`（`demo/渡口/video-plan.json` 实测），来自 storyboard 的 `cut.picture`。
- `novel-video/SKILL.md:72-73` 只写「把 `pictureRefs` 物化成画布图片节点（若还没有），拿 node id」——**没写用哪个工具**（正解是 `canvas_put({ kind: "image", path })`；旧 `canvas_add_media` 已下线）。
- 若 agent 直接把路径当 `ref_nodes` 传：`resolveRefImage()` 只处理「资产 id」或「画布节点 id + `node.media`」（`lib/index.js:3768-3782`），路径两者都不是 → 返回 `null` → `refs` 空（`4435`）→ 模型零参考生成，**工具只在 `ref_nodes` 参数为空时才 warning**（`2727`），传了非空但解析失败**不报警**。
- 更常见的情况：`cut.picture` 根本不存在（`pictureRefs` 被 `.filter(Boolean)` 过滤成空数组，`plan.mjs:112`），同样静默。

### B3 角色参考图集不能当参考图（P1）

- character-refs 明确「**默认不在画布上留可见卡**」，产物写进图集节点的 `values.views`（`SKILL.md:207-210`、`canvas.json` writeback.field=`views`）。
- `writeMediaIntoNode` 只写 `params.values[field]`，不设 `node.media`（`lib/canvas-media.js:78+`）⇒ `resolveRefImage` 的 `uploadCanvasNodeImage` 拿不到文件（`lib/index.js:3760` 要求 `n.media`）。
- 想复用只有一条路：把图入库成 `character:` 资产（`resolveAssetImagePath`）。但 character-refs 一个字都没提入库，novel-video 也没提。

### B4 设定图落点与下游期望对不上（P1）

| 谁 | 写/读 | 路径或字段 |
|---|---|---|
| novel-characters `SKILL.md:197` | 按钮生成 → 写 `targetField: "sheet"`（画布节点 values） | 不在磁盘 `images/` |
| novel-characters `SKILL.md:227` | `render` 去找 `images/<slug>-sheet.png` | **同一个 skill 的读写口径不一致** |
| novel-art `SKILL.md:99` | 按钮生成 → 写 `image` 字段，硬编码 `1344×768` + `tier: quality` | 与画幅/档位无关 |
| novel-art `SKILL.md:138` | `render` 找 `images/<slug>-sheet.png` | 同上不一致 |
| novel-staging `SKILL.md:63` | 认图读 `images/<地点名>-sheet.png` | 没有任何步骤会产出这个文件 |
| novel-storyboard `SKILL.md:154,183` | `--frames <目录>/<段号>/f<切序>.png`、`images/<场景 slug>-sheet.png` | 同上 |

⇒ 「`images/<slug>-sheet.png`」是一条只存在于散文里的约定，没有任何脚本写它、也没有任何门校验它。

### B5 帧网格与上限（P1，条件触发）

- 权威约束：`帧数 = 5 + 17k ≤ 310` ⇒ 网格上限 **294**。
- `novel-video/scripts/plan.mjs:8` 写 `MAX_FRAMES = { fast: 303, balanced: 277, quality: 277 }`；`fast: 303` **既不在网格上（303−5=298 不是 17 的倍数）又超过 294**。
- 触发路径：`maxSeconds = 303/24 = 12.625s`，`length = Math.min(303, framesFor(秒))`（`plan.mjs:100`）⇒ 任何 ≥ ~12.4s 的 fast chunk 会被算成 303 帧，`capacity` 门直接 `duration-off-grid` 拒绝（`lib/index.js:639-646`）。
- 顺带：`framesFor()` 用 `Math.round`（`plan.mjs:34`），**可能向下取整**——样例 `E01-02-2` 的最后一个 cut 是 4.000s，交付 `90 帧 = 3.750s`，最后 0.25s 被截掉，而 plan 不报错、不警告。

### B6 续接能力零使用（P1）

- `continuity_from`（链式续接，插件里接缝实测 2.6–7.0 vs 无续接 32–68）在 8 个 skill 里**0 引用**。
- 同一场的 chunk 2+、以及同场景相邻段，目前全是独立的 r2v 生成 ⇒ 段间/块间靠模型自己猜动作与声音的延续。

### B7 生成调用的参数残缺（P2）

`novel-video/SKILL.md:76-85` 的调用只给了 `type/tier/prompt/ref_nodes/length/title/group`：

- 没有 `shot_id`（插件「镜号由 skill 显式传入」，`lib/index.js:4649`）⇒ 镜头表一致性门/地理门/空间对账门全都无对象可查；
- 没有 `seed`（重渲不可复现）；
- 没有 `aspectRatio` 来源（见 B1）；
- 没有 `continuity_from`（见 B6）；
- 没有 `prompt_node`（提示词只能靠工具自动持久化，换档重渲时无稳定节点可复用）。

### B8 `tier` 一词两义（P2）

`character-refs` 的 `gen --tier 3` 是**视图档位**（细节图那一档，`scripts/character-refs.mjs:468` `viewsOfTier`），而同一节的 `comfy_generate_image_request({tier})` 是**模型档位** fast/balanced/quality。同一个标题下两个 `tier`，agent 很容易把 `3` 喂给工具或把 `quality` 喂给 `--tier`。

---

## 5 缺口 C：skill 之间的衔接

| # | 断点 | 证据 | 后果 |
|---|---|---|---|
| C1 | **staging → storyboard 靠人抄** | `novel-staging/SKILL.md:182`「novel-storyboard 目前**不自动读** staging.json：使用 `blocking` 命令打出的句子，写进分镜每场第一段的 `blocking`」 | 站位白排；分镜第一段走位与站位卡不一致时没有任何门发现 |
| C2 | **storyboard → video 的分镜图链断裂** | 见 B2/B3/B4 | 视频拿不到身份/构图锚，退回纯文本生成 |
| C3 | **art / characters → staging / storyboard 的图链断裂** | 见 B4 | 认图退化为「按提示词推算」（`novel-staging:79` 自认「只是草稿」），报告永远标 `readFrom: prompt` |
| C4 | **画幅只有一个 skill 认** | C1/B1 | 见 B1 |
| C5 | **「改动上游后谁失效」只实现了 1/7 层** | `novel-outline/SKILL.md:216-218` 有「联动更新」；characters / art / script / staging / storyboard 均无对应段，画布也没有 `depends_on` 声明 | 改了剧本，分镜不重校验；改了分镜，已生成的片段不会标失效（插件有 `depends_on`/stale 机制，但没有 skill 用） |
| C6 | **输出目录/相对路径口径反复踩坑** | 4 个 skill 各自教一遍「`dataset.path` 按工作区根解析，cwd 不一致就 `--dataset`」（characters:180-183、script:107、staging、storyboard） | 同一个坑在每个 skill 里重教一次，说明它是结构性的：plan 用 cwd 写相对路径，apply 用工作区根读 |
| C7 | **档位/画幅/画质三套设置没有统一入口** | 没有任何 skill 建项目配置卡；`mode`/`imageTier`/`imageCanvas`/`delivery`/`subtitles` 在 8 个 skill 里 0 引用 | 每条命令都得手传，且默认值与 skill 的意图（9:16 / 竖屏 / 1080p 交付）不一致 |

---

## 6 缺口 D：门声明与配置面

### D1 7 份 `gates.json` 的实际效力 ≈ 0（除了 h3 契约）

```json
"gates": { "h3": {on:true, contract:"minimax-h3-i2va"},
           "plan":{on:false}, "shot":{on:false}, "config":{on:false},
           "approval":{on:false}, "production":{on:false} }
```

- v1.21 起缺省门集就是「契约门开（h3/capacity）、流程门全关」（`lib/index.js:982-990`、GATE_CATALOG 里每道流程门都标 `default:false`）。**声明 false = 复述缺省值**。
- `reason` 文案（「关掉插件的流程门」）是 v1.21 之前的语境，现在读起来像在解释一件没发生的事。
- 真正有信息的只有 `h3.contract = minimax-h3-i2va`；但它要生效必须有人调 `canvas_set_state(gatesFromSkill=…)`——8 个 skill **都没写这一句**，插件也不自动读（只有 `canvas_set_state` 才会去读 `gates.json`，`lib/index.js:1183-1200`）。所以实际 `promptContract` 是空 → 形状兜底 `free`（`lib/capability-contract.js:53`）→ **H3 提示词的段结构完全没人校验**。

### D2 `novel-video` 游离在声明体系之外

- 无 `gates.json`、无 `.dsh-studio-manifest`（`skill-check` 明确报 `missing-manifest`）。
- 4 个 `SKILL.md` 里的「五个 skill 的接力」都只数到 storyboard，**没有 video**；`FORK.md` 也只列 7 个 skill（`FORK.md:12-20`）。note 里写的「本仓库 7 个 skill 共用同一份门声明」在 8 个 skill 的现状下已经不成立。
- `FORK.md:111` 要求「`gates.json` 七份必须逐字一致」，novel-video 的第 8 份不存在——**新增 skill 没有走同一份声明流程**。

### D3 逐镜自检门默认关，skill 还写着要过

`novel-video/SKILL.md:101-109` 要求每 clip 抽帧 + `canvas_record_check(pass)`。但 `shot` 门默认关（`lib/index.js:1466-1470` 与 `7102-7107`），`runRender` 因此**不会**给节点打 `params.shot/selfCheck`（`4650`）。结果：skill 的纪律在，门不在；`canvas_record_check` 变成一条没人读的备注。

---

## 7 缺口 E：QA / 工具链覆盖不到这批 skill

| # | 事实 | 影响 |
|---|---|---|
| E1 | `scripts/skill-check.mjs:932` 的 STEP 正则 `^#{2,3}\s*STEP\s*([0-9]+…)` 只认大写 `## STEP`；8 个 skill 用 `### Step 0 — …` | 静态检查每次都报 `steps 0 (none)`，「STEP 编号缺号/重复」这类它能查的东西**全查不到**；8/8 skill 的覆盖率检查都是空的 |
| E2 | `skill-dryrun --list-steps` 对 novel-video 直接回「没有解析到 `## STEP n` 标题」 | 无法按 STEP 造场景；`source` 全成 `unmapped`，覆盖率断言无意义 |
| E3 | `skill-dryrun-debugger` 全文以 `story-short-generator` 为例（`SKILL.md:12,63,82,218` 等），该 skill 已不在 `skills/` 里 | 新维护者照着调试器做，第一步就找不到 skill |
| E4 | 同一份示例里用了已废弃的 `flow: "story"` 与已消失的 `canvas_write_prompt_bank`（`SKILL.md:161,196`） | 示例本身跑不通；`flow` 现在只会给一条 ignored warning（`lib/index.js:1695`） |
| E5 | 2/8 自测红（characters、staging） | FORK.md §5 的「必须全过」不成立，这两个 skill 的回归没有护栏 |

---

## 8 影响排序

**P0（今天就会产出错东西 / 卡死）**

1. 画幅断链 → 竖屏剧出横屏（静默）。
2. `ref_nodes` 传路径 → 静默零参考（静默）。
3. 分镜图无归属人 → video 永远没有构图/身份锚。
4. 人工确认无 ask → 批准门一旦打开就寸步难行；飞书/TUI 收不到产物。

**P1（能跑，但质量与可维护性不可控）**

5. 角色图集不能作参考图、设定图路径三套口径。
6. fast 档 303 帧越界、chunk 帧数向下取整截掉最后一个 cut。
7. 续接能力零使用、`shot_id`/`seed` 缺省。
8. gates.json 空转 + novel-video 无声明。
9. staging→storyboard 手工衔接、上游失效传导只做了 1/7 层。

**P2（技术债）**

10. 两处自测红、QA 工具链对这批 skill 全瞎、skill-dryrun-debugger 文档腐烂。
11. `tier` 一词两义、`canvas_write_prompt` 未用、交付画质/BGM 无位置。

---

## 9 建议补丁要点（按优先级，全部可逐字落进 skill）

**P0-1 画幅显式落盘**（novel-storyboard Step 0 / novel-video Step 0）

```
先建立项目配置（一次性，后续生成都读它）：
canvas_set_state({ aspectRatio: <storyboard.aspectRatio>, mode: <用户选的档位>, imageTier: <…>,
                   maxSegmentSeconds: 10, subtitles: <none|burned-in>, groupOrder: ['① 大纲', …] })
断言：canvas_get_state().settings.aspectRatio === storyboard.json 的 aspectRatio
```

**P0-2 参考图必须落成节点或资产，且失败要响**

```
每个 chunk 的 pictureRefs：
1) 先用 canvas_list_nodes 按 media 路径找已有 image 节点；
2) 没有就 canvas_put({ nodes: [{ kind: 'image', path: pictureRefs[i], title: `${planId} 分镜图${i+1}` }] })；
3) 收集到的 node id 才进 ref_nodes；**一个都收集不到就停下来报错**（不要带空 ref_nodes 硬渲）。
禁止把工作区相对路径直接传 ref_nodes（工具会静默丢弃）。
```

**P0-3 分镜图给出归属人**（novel-storyboard 新增一步）

```
Step 2.5 分镜图：对每个 cut 用 comfy_generate_image({ prompt: cut.frame, ref_nodes: [角色卡, 场景卡],
            title: `<段号> f<k> 分镜图`, ... })，成功后把返回的 media 路径写回 cut.picture。
（或明确写成「在画布段卡上逐张点『cut 抽卡』，它走 /canvas/node/<id>/cut-image 写回 cut.picture」）
```

**P0-4 人工确认统一成 ask + approve**

```
每个 ⛔ 处：先 ask_user_question（选项含「锁定 / 要改 / 换一版」），拿到答复；
再 canvas_approve({ target: 'assets'|'shotTable'|'storyboard'|'clips', nodeIds: [...] })
（或按 FORK §3 落 approvals.<stage>.askId + approve 子命令）。
不要只写「摆给用户拍板」——那在飞书/TUI 下不会触发送达，也不产生批准凭据。
```

**P1-5 帧网格**：`MAX_FRAMES.fast` 改 294（或直接 `5 + 17*17`），`framesFor()` 改 `Math.ceil` 并断言 `length ≥ 最后一个 cut 的结束时刻×24`。

**P1-6 声明收口**：给 novel-video 补 `gates.json`（至少 `h3.contract` + `shot` + `capacity`），把 7 份旧文件改成「只声明有意义的差异」，并更新理由文案；每个 skill 开头加一句 `canvas_set_state(gatesFromSkill='<name>')`。

**P1-7 衔接自动化**：storyboard `seed` 增加 `--staging <staging.json>`，直接把 `blocking` 灌进每段第一段的 `blocking`；各 skill 的 `plan.mjs` 输出 `dependsOn`，让插件 stale 机制真的生效。

**P2-8 QA 对齐**：`skill-check.mjs` 的 STEP 正则加 `(?i)` 或同时接受 `### Step`；`skill-dryrun-debugger` 换成 novel-video 的例子并删掉 `flow` / `canvas_write_prompt_bank`；修 `novel-characters`、`novel-staging` 两条断言（`record` → `entity`、`layout==='stage'` → `view.theme==='novel-staging/stage'`）。

---

## 10 未验证 / 边界

- 没有真跑 ComfyUI：帧数越界、静默丢参考图这两条是**读代码 + 读清单**得出的，未做端到端实测。
- 没有在飞书/TUI 渠道上验证「不问就不送达」，结论来自 `lib/index.js:6018-6030` 的拦截条件（`exec.name === 'ask_user_question'`）。
- 没有评价任何片子的观感、角色一致性、口型。
- 关于「agent 实际会怎么调」的判断（例如会误用 `--tier 3`、会把路径直接塞 `ref_nodes`）是**推断**，依据是 skill 文本里缺工具名/缺类型说明。
- `novel-staging` 的 stage 卡在运行时是否仍能拖，取决于 `node.view.theme`（plan 输出里有 `view.theme = "novel-staging/stage"`，`/tmp/stg-plan.json`），未在 Web 端点击验证；能确定的只是它的 selftest 断言已经和当前输出不一致。
