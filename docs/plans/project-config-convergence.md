# 项目级硬配置收敛方案（v1.0 · 已拍板，待实施）

> 日期：2026-12-02
> 目标：把「档位 / 画幅 / 交付路线」从**调用参数**收敛成**项目属性**——项目配一次，能力按它执行；工具面（能力面）不再出现 `tier` / `mode` / `workflow`。
> 状态：**已实施（2026-12-02，Phase A + B 落地）**。实施记录见文末 §16；Phase C 的可选清理项仍保留。
> 决策记录见 §15。

---

## 0. 一句话

`tier` 不是能力的参数，是项目的属性。

项目配置（`project.settings` + 画布「⚙ 配置」）是唯一真相源；能力面只表达「做什么」（capability + 内容参数：prompt / refs / length / 卡片宽高），不表达「用哪档 / 哪个实现 / 什么交付路线 / 哪个契约 / 哪版角色卡」。

---

## 1. 现状取证

### 1.1 项目配置里与档位相关的字段（`lib/index.js:1410-1419`）

| 键 | 默认值 | 读它的地方 | 语义 |
|---|---|---|---|
| `mode` | `quality` | `runRender` 视频档注入（`lib/index.js:4526`）、面板摘要（`studio/app.js:3420`） | 视频档位，但名字叫 mode |
| `imageTier` | `balanced` | `runRender` 图片档注入（`lib/index.js:4525`） | 图片档位 |
| `imageCanvas` | `follow-tier` | 图片尺寸推导（`lib/index.js:4573`） | 档位默认面积的覆盖 |
| `delivery` | `native` | `video_refine` / `video_regenerate` 的路由（`lib/index.js:7723-7732`） | 交付画质 |

### 1.2 同一个概念有四套缺省

| 位置 | 缺省 |
|---|---|
| 注册表兜底常量 `DEFAULT_TIER`（`lib/index.js:177`） | `quality` |
| 项目配置 `SETTINGS_DEFAULTS`（`lib/index.js:1410-1419`） | 视频 `quality` / 图片 `balanced` |
| 工具描述（`lib/index.js` 里 9 处 `tier` 参数：`8497` / `8645` / `8748` / `9944` / `10640` / `10741` / `10806` / `10927` / `11450`） | 「缺省 quality」 |
| 注入条件（`lib/index.js:4523`） | **只有 `settings.configured === true` 才注入**，否则落回工具缺省 |

⇒ 「按项目配置执行」这句话在四张嘴里各说各的；未建卡 / 老项目实际跑的是 `quality`，和配置卡上写的不一定一致。

### 1.3 三个入口都能绕过项目配置

1. **工具参数**：`comfy_generate_image`（`8645`）、`comfy_generate_video`（`8748`）、`comfy_render`（`9944`）、`comfy_generate_image_request`（`8497`）、`video_upscale`（`10640`）、`video_regenerate`（`10741`）、`video_refine`（`10806`）、`video_interpolate`（`10927`）、`check_shot_plan`（`11450`）——9 个工具面暴露档位。
2. **节点重放**：`POST /canvas/node/<id>/generate` 的优先级是 `body.tier > recipe.tier > configTier`（`lib/index.js:12319`）——**上一次的档位会盖掉当前项目配置**。
3. **客户端面板**：聊天面板自带 `videoTier` / `imageTier` 选择器（`lib/client.js:1330`、`1214-1240`），并把 `tier=` 直接拼进斜杠命令（`svsImageHeader` / `svsVideoHeader`）。

而配置门 `configIssuesFor`（`lib/index.js:7771` 起）**完全不检查档位**——传什么档都放行，没有一道门能发现「项目说 balanced，这一镜跑了 fast」。

### 1.4 命名分裂

- `settings.mode` 是视频档位，工具里叫 `tier`，而 `mode` 又是 `tier` 的**兼容别名**（`tierFromArgs`，`lib/index.js:3399-3408`）。
- 配置卡一行写「视频档位」、另一行写「图片档位」，字段名却是 `mode` / `imageTier`（`CONFIG_FIELD_ROWS`，`lib/index.js:1513-1524`）。
- 提示词库还保留按档取段（`resolvePromptForTier`，`lib/index.js:4155`），档位同时在决定「用哪段提示词」。

### 1.5 配置项里有两处「写了但没人执行」

- **`maxSegmentSeconds`**：插件只存不读（`lib/` 里只有默认值 / 规范化 / 配置卡 / `canvas_set_state` 入参，没有任何生成侧读取），分镜 skill 用的是自己的 `params.maxSegmentSeconds`（`skills/novel-storyboard/scripts/novel-storyboard.mjs:27`）。⇒ 这是一个**死配置项**。
- **`delivery`**：只有 `video_refine` / `video_regenerate` 被调用时才读；视频生成完**不会自动执行**放大/重画。⇒ 配置写 `upscale2k`，事实什么都不发生——不是硬配置，是提示。
- 附带的台账不一致：`CONFIG_IMPACT_NOTES.imageCanvas` 写「非破坏性」，但它实际在 `BREAKING_FIELDS` 里（`lib/index.js:1374-1376`）——两者必须统一（§4.3 按非破坏处理）。

### 1.6 去掉档位会牵动的下游（不能一刀切）

- 提示词库旧式分档（`resolvePromptForTier`，legacy）。
- `ref_variant` 的注入只对 `video.reference2video`（`lib/index.js:4650-4658`），而现役 skill 已不再传它（只有 `skills/skill-dryrun-debugger` 的示例场景还在传）。
- `characterCardVariant` 的唯一读取方就是注入 `ref_variant`（`lib/index.js:4528-4530`）⇒ 两者是同一条腿。
- `novel-video` 的 `--tier` 与 `maxFrames` 网格（fast 303 / 其它 277，`skills/novel-video/scripts/plan.mjs:91-93`）。
- `fast` 档的参考图形态门禁与音频参考削弱（`lib/index.js:4688`、`4722`）。
- `check_shot_plan` 的帧网格约束来自当前档位。
- `delivery → refine` 路由。
- `storyboardMode` 被 4 处门读取（`lib/index.js:874`、`7793`、`8383`、`8975`）。

---

## 2. 问题清单

- **P1 双轨**：项目配置与能力参数同时存在，谁赢没有统一规则（重放看 recipe、工具看入参、面板看命令串）。
- **P2 缺省分裂**：`quality` / `balanced` / 空四套缺省，会导致「没配」。用户要的是「不配就是 balanced」。
- **P3 不可审计**：产物上记了 `tier`，但没人校验它是否等于项目档；混档成片可以一路拼出来。
- **P4 名字不收敛**：`mode` / `imageTier` / `tier` / `videoTier` 四个词指两个概念。
- **P5 配置项杂糅**：生成参数、交付后处理、形态、流程上限同列一张卡，其中还有死项（§1.5）。
- **P6 绕过无门**：配置门不查档位，技能传 `tier` 是最短路径，长期一定会漂。
- **P7 已死的形态参数**：`ref_variant` / `characterCardVariant` 在新管线（分镜帧当参考）里没有使用方，却还占着两个入口。

---

## 3. 设计原则

1. **单一真相源**：档位 / 画幅 / 交付路线只在 `project.settings`。
2. **能力面收敛**：工具**输入**不出现 `tier` / `mode` / `workflow`；**输出**仍返回 `tier` / `implementation` 作诊断（只读）。
3. **单写入口**：`applyProjectConfig()`（已有，`lib/index.js:1744`）是唯一写配置的函数；`canvas_set_state`、画布面板、HTTP 全走它。
4. **单读入口**：新增 `generationProfileOf(project)`，所有生成/后处理/预检都从它取档位；工具体内不再出现 `opts.tier`。
5. **缺省一致**：图片 `balanced`、视频 `balanced`、交付 `native`；`DEFAULT_TIER` 退化为「注册表层兜底」，不再影响项目行为。
6. **覆盖只有一条路**：要换档就改项目配置（可追溯：`rev` + 配置卡 + 审计）。**不允许逐次调用覆盖**；唯一例外是内部脚本通道（§6.2）。
7. **档位 ↔ 实现解耦**：`tier` 只在注册表里解析成实现（策略 / preferred 家族 / pins 仍归设备级设置页）。
8. **形态与契约归声明**：角色卡形态归 `character-refs` 自己的流程；提示词契约归项目声明 + 形状推导；分镜模式归门域声明（§4.4）。
9. **死配置不迁移**：`maxSegmentSeconds`、`ref_variant`、`characterCardVariant` 直接删，不留兼容层。

---

## 4. 目标数据模型：`settings` v3

```jsonc
{
  "schemaVersion": 3,
  "aspectRatio": "16:9",              // 交付
  "image": {
    "tier": "balanced",               // 生成：图片
    "canvas": "follow-tier"           // 生成：follow-tier / area:<px> / longSide:<px>
  },
  "video": {
    "tier": "balanced",               // 生成：视频
    "delivery": "native",             // 交付：native / upscale1080 / upscale2k / upscale4k / regen1080 / regen2k / fps48
    "subtitles": "none",              // 交付：none / burned-in
    "promptContract": ""              // 生成：空 = 按形状兜底；由 gates.json 的 h3.contract 写入
  },
  "gates": {
    "sources": [ /* skill 声明（含可选的 storyboard.mode） */ ],
    "manual": { /* 用户手动开关 */ },
    "storyboard": { "mode": "text", "manual": false, "source": "default" }
  },
  "rev": 12,
  "breakingRev": 0,
  "configured": true
}
```

### 4.1 字段处置表

| 旧键 | 新键 | 处置 | 理由 |
|---|---|---|---|
| `mode` | `video.tier` | **改名 + 移进 video** | 它一直是视频档位，叫 mode 是历史包袱 |
| `imageTier` | `image.tier` | 移进 image | 与 `video.tier` 对称 |
| `imageCanvas` | `image.canvas` | 移进 image | 是图片档位的细化轴 |
| `delivery` | `video.delivery` | 移进 video | 交付路线只作用于视频 |
| `aspectRatio` | 不变 | 保留 | 跨域（图片卡片按内容可不继承，见配置门 R1） |
| `subtitles` | `video.subtitles` | **移进 video** | 只作用于视频（H3 门的字幕检查只读视频，图片侧无读取） |
| `promptContract` | `video.promptContract` | **移进 video**（声明仍在门域） | 只校验视频提示词；生效值由 `gates.json` 的 `h3.contract` 写入，工具不再接受逐次覆盖 |
| `storyboardMode` | `gates.storyboard.mode` | **移出门域**（§4.4） | 它是流程/门域决策，不是「怎么交付」 |
| `characterCardVariant` | — | **删除** | 唯一读取方是 ref_variant 注入，而 ref_variant 已废弃 |
| `maxSegmentSeconds` | — | **删除** | 插件无读取方；skill 用自己的 `params.maxSegmentSeconds` |

### 4.2 不再回来的配置项

v1.22 已把「交付什么」移出（时长 / 声线 / 语言 / 风格 / BGM / 审查节奏，见 `lib/index.js:1398-1409` 注释）。本方案**不往回加**：档位是「怎么交付」，留在项目；内容归 skill 的 JSON。形态（角色卡版本）与契约归各自的声明方，也不回到项目配置卡。

### 4.3 破坏性语义

- **非破坏性**（不改 `breakingRev`、不失效批准）：`image.tier`、`video.tier`。
- **破坏性**（保持现状）：`aspectRatio`、`video.delivery`、`video.subtitles`。
- **顺带修正**：`image.canvas` 在代码里是破坏项、说明里写「非破坏」——本方案统一为**非破坏**（它只影响后续尺寸推导，不改变已有产物有效性），并从 `BREAKING_FIELDS` 移除。

### 4.4 分镜模式（`storyboardMode`）归门域

`storyboardMode` 是**流程决策**，从配置卡移出，但**用户的 STEP 0 选择必须保留**（否则 pencil / blockout3d 没法表达）。落法：

```jsonc
// settings.gates
{
  "sources": [
    { "id": "skill:novel-storyboard", "gates": {…}, "storyboard": { "mode": "blockout3d" } }
  ],
  "storyboard": { "mode": "pencil", "manual": true, "source": "user" }   // 用户覆盖，优先级最高
}
```

- `gates.json` 增加**可选**顶层键 `storyboard: { mode: 'text'|'pencil'|'blockout3d' }`（`schemaVersion:1` 保持兼容，未知键原本被忽略，现在校验它）。
- 解析：`storyboardModeOf(project)` = `gates.storyboard.mode`（manual=true，用户覆盖）> 最近一次 skill 声明（`gates.sources[].storyboard.mode`）> 旧 `settings.storyboardMode`（迁移用）> `text`。
- `canvas_set_state(storyboardMode=…)` **保留**，但语义变成「写门域手动覆盖」（写进 `gates.storyboard = { mode, manual:true, source:'user' }`），不再写顶层键。
- 4 处门（`lib/index.js:874`、`7793`、`8383`、`8975`）改读 `storyboardModeOf(project)`。
- 配置卡：从「生成/交付」表移出，改为在**门开关区块**只读展示「分镜模式：pencil（来源：用户覆盖）」。
- 旧项目迁移：`settings.storyboardMode !== 'text'` → 写成 `gates.storyboard = { mode, manual:true, source:'migrated' }`；`text` 直接删键。

---

## 5. 读路径：唯一解析函数

```js
// 新增（lib/index.js）
function generationProfileOf(project) {
  const s = normalizeSettings(project?.settings)
  return {
    image: { tier: s.image.tier, canvas: s.image.canvas },
    video: { tier: s.video.tier, delivery: s.video.delivery },
  }
}

function promptContractOf(project, shape) {
  const declared = normalizeSettings(project?.settings).video.promptContract
  if (declared) return declared
  return shape === 'i2v' ? 'minimax-h3-i2va' : 'minimax-h3-ref2va'
}
```

- `runRender` 开头取一次 `const profile = generationProfileOf(project)`，删掉现在的 `settings.configured === true` 分支（`lib/index.js:4523-4530`）。
- 解析链保持：`profile.image.tier` / `profile.video.tier` → `resolveTieredManifest` → 实现（策略 / preferred / pins）。
- 工具体内不再有 `opts.tier` / `settings.mode`；`tierFromArgs` 只服务内部通道。
- `check_shot_plan`、`video_*` 后处理同样读 `generationProfileOf`。
- `comfy_list_workflows` 的输出增加一段**项目解析结果**，让人知道「当前项目这两档各落到哪个实现、交付尺寸多少」：

```jsonc
{
  "project": {
    "image": { "tier": "balanced", "implementation": "...", "deliveryLongSide": 1344 },
    "video": { "tier": "balanced", "implementation": "...", "deliverySize": [1344, 768], "chain": true }
  },
  "capabilities": [ /* 现有清单 */ ]
}
```

> 实现名仍属诊断字段；**调用方不靠它做选择**。

---

## 6. 能力面契约：删什么

| 工具 | 删除的入参 | 删除后从哪取 |
|---|---|---|
| `comfy_generate_image` | `tier` | `profile.image.tier` |
| `comfy_generate_image_request` | `tier` | 同上 |
| `comfy_generate_video` | `tier`、`ref_variant`、`prompt_contract` | `profile.video.tier`；契约 `promptContractOf(project, type)` |
| `comfy_render` | `tier`、`ref_variant`、`prompt_contract` | 按 capability 域取；契约按形状推导 |
| `video_upscale` | `tier` | `profile.video.tier` |
| `video_regenerate` | `tier` | 同上 |
| `video_refine` | `tier` | 同上 |
| `video_interpolate` | `tier` | 同上（补帧只有一档，保留为内部常量） |
| `check_shot_plan` | `tier` | `profile.video.tier` |
| `canvas_set_state` | `characterCardVariant`、`maxSegmentSeconds` | —（`storyboardMode` 改写到门域，字段名保留） |

保留不动：`comfy_generate_music`（无档位参数）、`comfy_list_workflows`（只读诊断）。

### 6.1 传了已删参数怎么办（两阶段）

- **Phase A（兼容一期）**：
  - `tier` / `mode`：**忽略**并返回强 warning，同时记 `node.params.tierIgnored = { tier, at, source }`。文案要能直接照做：
    > 「档位属于项目配置（当前视频 balanced）。本次传入的 tier=fast 未生效：请用 canvas_set_state(videoTier='fast') 改项目档位。」
  - `ref_variant`：仍生效，但返回弃用 warning（「ref_variant 已废弃，Phase B 删除；角色卡形态请在 character-refs 里定」）。
  - `prompt_contract`：仍生效（校验用途），但返回弃用 warning。
- **Phase B（收口）**：schema 删除 `tier` / `mode` / `ref_variant` / `prompt_contract`；传入即 schema 校验失败。

### 6.2 内部通道（明确保留）

- `_internals.runRender({ tier, implementation })`：基准 / e2e / 迁移脚本（`scripts/bench-chain-continuity.mjs`、`scripts/e2e-2k-vs-regen.mjs` 等已这么用）。
- `scripts/*.mjs` 里大量 `tier` 调用走的是 `_internals` 低层（如 `scripts/e2e-tier-render.mjs` 直接 `resolveTieredManifest`），不受影响。
- HTTP `POST /canvas/node/<id>/generate` 的 `body.tier`：**删除**（Phase B），重放改按项目配置。

---

## 7. 重放语义与产物戳

现状：`recipe.tier` 参与重放（`lib/index.js:12319`），所以改项目档位后，点旧节点的「重生成」仍按旧档跑——项目配置被静默绕过。

新语义：

1. `recipe` **只记内容**：prompt / refs / first-last frame / audio refs / length / seed / width-height。**不记 tier、不记 ref_variant、不记 prompt_contract**。
2. `node.params.tier` 保留为**产物戳**（这次用了哪档），只读、只作诊断与一致性检查。
3. 重放用**当前** `generationProfileOf`；与产物戳不同时返回 warning：
   > 「本节点上次是 fast 档渲的，本次按项目配置 balanced 重渲。要复现旧档请先把项目档位改回 fast。」
4. 想让某一镜换档 = 改项目档位 → 重渲该镜。**没有**「这一镜单独 quality」的入口（§15 Q3）。

---

## 8. 门：把「硬」落到代码

| 门 | 触发 | 行为 |
|---|---|---|
| **R14 档位入参** | 工具入参出现 `tier` / `mode` | Phase A：忽略 + warning + `tierIgnored` 戳；Phase B：schema 拒绝 |
| **R15 混档拼接** | `video_concat` 的输入节点 `params.tier` 不一致 | deny，列出每镜档位；`allowMixed:true` 才放行（记审计） |
| **R16 交付路线落实** | `video_concat` 前，`video.delivery !== 'native'` 但输入片段未精修到目标 | deny：「项目交付路线是 upscale2k，但这些片段仍是 768p；先对每镜 video_refine 或把 delivery 改回 native」 |
| **R17 配置写入交叉校验** | `applyProjectConfig` | `video.subtitles=burned-in` 且 `video.tier!=='quality'` → warning（延续 `lib/index.js:1853`）；`image.canvas` 非法 → warning（已有） |
| **R18 分镜模式来源** | `applyProjectConfig(gatesFromSkill=…)` 与 `canvas_set_state(storyboardMode=…)` | skill 声明写入 `gates.sources[].storyboard`；用户值写 `gates.storyboard`（manual=true）并胜出；两者冲突不 deny，只在配置卡显示来源 |

补充：

- 档位变更**不**让已有批准失效（非破坏性），但配置卡「改动影响」一栏要写清「后续生成换档；已有片段保持原档，拼接会被 R15 拦」。
- 项目里**已有片段**时改 `video.tier`：不 deny、不失效批准，但配置写入返回 warning（「已有 N 个片段是 balanced 渲的；后续生成将用 quality，拼接时按 R15 拦」）。
- R12（未建配置卡）保留——它保证了「项目配置一定存在」，这正是本方案的前提。
- R1（显式宽高 vs 画幅）保留：卡片类内容参数仍允许显式宽高，它不属于「档位」。
- 废弃 `ref_variant` 后，`lib/index.js:4650-4658` 的自动注入整段删除；`characterCardVariant` 不再是门/配置项。

---

## 9. 客户端与画布面板

- `lib/client.js`：
  - `GEN_DEFAULT.videoTier / imageTier`（`1330`）删除；面板改为**只读展示**「项目档位：图片 balanced / 视频 balanced」+「去 ⚙ 配置改」。
  - `svsImageHeader` / `svsVideoHeader` 去掉 `tier=`（`1214-1240`）；`tierPick` / `imageTierImpl` 仅用于展示解析结果。
- `studio/app.js`：
  - `CONFIG_FIELD_DEFS`（`2024-2033`）改成按「域」分组渲染（生成 / 交付），删除 `characterCardVariant` / `maxSegmentSeconds` 两行。
  - `storyboardMode` 从配置字段表移到「门开关」区块，只读展示解析结果与来源（用户覆盖 / skill 声明）。
  - 顶栏摘要（`3419-3425`）同时显示图片与视频档位；`3D 白模` 标记改读 `storyboardModeOf`。
- 配置卡（`renderConfigMarkdown`，`lib/index.js:1547`）：按 §4 的分组出表，删除 `characterCardVariant` / `maxSegmentSeconds` 行；分镜模式移入门区块。

---

## 10. skill 侧改造

| skill | 现状 | 改法 |
|---|---|---|
| `novel-video` | `plan.mjs --tier` 决定 `maxFrames`；SKILL 里调 `comfy_generate_video({tier})` | `--tier` 删除：读项目视频档位；`video-plan.json` 里 `tier` 改记 `source:'project'` |
| `novel-storyboard` | 不传 tier（只产出提示词） | 无改动；文档里「档位」表述改成「项目档位」 |
| `character-refs` | 自己的 `tier` 1/2/3/4（视图档） | **改名 `level`**，与插件 tier 脱钩（避免「tier=2 被当成 balanced」的误读）；它自己决定出单视图还是三视图，不再读插件配置 |
| `skill-dryrun-debugger` | 场景 JSON 里写 `mode` / `tier` / `ref_variant`（`references/scenario-format.md:102-139`、`SKILL.md:161-182`） | 场景改成只写 `canvas_set_state(videoTier=…)`，工具调用去掉 `tier` / `ref_variant`；顺带清掉已删除的 `style` / `reviewMode` / `duration` |
| 全部 skill | `gates.json` 共用一份门声明 | 需要 pencil / blockout3d 的 skill 在声明里加 `storyboard.mode`；其余不写（默认 text） |

外部 skill 传 `tier` 时由 R14 给出可照做的 warning（Phase A），不会静默生效。

---

## 11. 迁移与三阶段

### Phase A · 数据模型 + 读路径（兼容期，1 个 minor）

1. `SETTINGS_DEFAULTS` 改 `image.tier=balanced`、`video.tier=balanced`、`video.delivery=native`；`schemaVersion=3`。
2. `normalizeSettings` 读旧键投影：`mode→video.tier`、`imageTier→image.tier`、`imageCanvas→image.canvas`、`delivery→video.delivery`、`subtitles→video.subtitles`、`promptContract→video.promptContract`；同时 `delete` 旧键（与 v1.22 的迁移写法一致，幂等）。
3. `characterCardVariant` / `maxSegmentSeconds` 读取后删除；`storyboardMode` 迁进 `gates.storyboard`（manual=true，source=migrated）。
4. 新增 `generationProfileOf` / `storyboardModeOf` / `promptContractOf`，`runRender` / 后处理 / 预检 / 4 处分镜模式门全部改读它们；删除 `settings.configured` 条件注入。
5. 工具**保留**已删参数但按 §6.1 处理（tier 忽略 / ref_variant 与 prompt_contract 弃用 warning）。
6. `canvas_set_state` 接受 `videoTier` / `imageTier`（旧 `mode` 映射 + warning）；`storyboardMode` 改写门域。
7. `maxSegmentSeconds` / `characterCardVariant` 停止写入配置卡。
8. 配置卡 / 面板按新分组渲染。

### Phase B · 收口（下个 breaking minor）

9. 删除全部工具的 `tier` / `mode` / `ref_variant` / `prompt_contract` 入参；删除 `POST /canvas/node/<id>/generate` 的 `body.tier`。
10. `recipe` 不再记 tier / ref_variant / prompt_contract；重放按项目配置 + 差异 warning。
11. 删除 `characterCardVariant` 注入代码与设置字段；删除 `maxSegmentSeconds` 字段。
12. 加 R15 / R16 / R17 / R18。
13. 客户端面板去选择器；斜杠命令去 `tier=`。
14. skill 改造（§10）。
15. `canvas_set_state` 删除 `mode` 别名。

### Phase C · 清理

16. `SETTINGS_DEFAULTS` / 配置卡 / 面板里不再有 `maxSegmentSeconds` 与 `characterCardVariant`。
17. 提示词库旧式分档（`resolvePromptForTier`）降级为只读兼容，新提示词一律单段。
18. 删 `tierFromArgs` 的 `mode` 别名、`legacyModeFromArgs`（若已无调用方）。
19. `BREAKING_FIELDS` 移除 `imageCanvas`（与说明统一）与已删字段。
20. 文档全量替换：`docs/USAGE-ROUTING.md`、`README.md`、工具描述里的「缺省 quality」。

**回滚**：`DSH_SVS_CONFIG_GATE=off` 已有；本方案再加 `DSH_SVS_TIER_SURFACE=legacy`（Phase A 期间可回到「入参生效」的旧行为），Phase B 删除该开关。

---

## 12. 影响面清单

| 文件 | 改动 |
|---|---|
| `lib/index.js` | settings 默认/规范化/迁移、`normalizeGatesState` / `resolveGatePlan` / `validateGatesDeclaration`（分镜模式）、`generationProfileOf` / `storyboardModeOf` / `promptContractOf`、`runRender` 注入、9 处工具 schema、`configIssuesFor`（R14）、`video_concat`（R15/R16）、`applyProjectConfig`（R17/R18）、`renderConfigMarkdown`、`recipeFromNode`（去 tier）、`check_shot_plan`、`comfy_list_workflows` 输出、删除 ref_variant 注入（4650-4658） |
| `lib/client.js` | 面板档位选择器、斜杠命令、`GEN_DEFAULT` |
| `lib/graph.js` | 无功能改动（档位非破坏）；顺带清理 `BREAKING_SETTING_KEYS`（`93-97`）里已删除的 `duration` / `audioMode` / `voicePlan` / `language` / `style` / `bgmMode` |
| `studio/app.js` | ⚙ 配置面板字段表、门区块（分镜模式）、顶栏摘要 |
| `skills/novel-video` | `plan.mjs` / `SKILL.md` 去 `--tier` |
| `skills/character-refs` | `tier` 改名 `level`（文档 + 脚本 + 报告标签），不再读插件项目配置 |
| `skills/skill-dryrun-debugger` | 场景格式去 tier / ref_variant；清掉已删除的 `style` / `reviewMode` / `duration`（`references/scenario-format.md:136` 仍在传） |
| `skills/*/gates.json` | 可选新增 `storyboard.mode`；不需要的保持原样 |
| `docs/open-issues.md` | 关闭 ISSUE-001 的档位相关条目（若适用）；ISSUE-011 的契约冲突随 Q5 一并解决 |
| 测试 | 见 §13 |

---

## 13. 验收

**功能**

- [ ] 新项目 `canvas_set_state()` 不传档位 → 配置卡显示图片/视频均 `balanced`；`comfy_generate_image` / `video` 的输出 `tier` 均为 `balanced`。
- [ ] 工具传 `tier:'quality'`（Phase A）→ 实际仍按项目档执行，返回 warning，节点上有 `tierIgnored`。
- [ ] `canvas_set_state(videoTier:'quality')` 后重渲旧节点 → 按 `quality` 执行，返回「上次是 balanced」的 warning。
- [ ] 传 `ref_variant` / `prompt_contract`（Phase A）→ 生效但返回弃用 warning；Phase B → schema 拒绝。
- [ ] `video_concat` 混档 → deny，除非 `allowMixed:true`。
- [ ] `video.delivery='upscale2k'` 且片段未精修 → `video_concat` deny 并给修复指令。
- [ ] 画布「⚙ 配置」改档位 → 配置卡 rev+1、`breakingRev` 不变、已有批准不失效。
- [ ] 老项目（`mode:'quality'`）打开 → 投影成 `video.tier='quality'`，不强制改成 balanced。
- [ ] `storyboardMode`：skill 声明 `blockout3d` 后门生效；用户 `canvas_set_state(storyboardMode='text')` 覆盖后门关闭；配置卡不再有该行，门区块显示来源。

**回归**

- [ ] `npm test` / 现有 smoke（含 `scripts/e2e-tier-render.mjs` 等走 `_internals` 的脚本）不受影响。
- [ ] `scripts/skill-dryrun.mjs` 对六个 skill 的干跑仍通过（R14 的 warning 不当作失败）。
- [ ] 未建卡项目首次生成仍被 R12 拒（提示建卡）。
- [ ] `comfy_list_workflows` 仍能列出档位（只读诊断），且新增 project 解析段。
- [ ] 配置卡导出（`renderConfigMarkdown` 落 HTML）在新分组下正常。

---

## 14. 风险与取舍

| 风险 | 说明 | 缓解 |
|---|---|---|
| **草稿迭代变慢** | 以前逐次 `tier=fast` 抽卡，现在要改项目配置 | 切档非破坏、面板一键；接受「抽卡也用 balanced」（balanced 本就是默认） |
| **单镜例外消失** | 某些镜确实想单独 quality | §15 Q3：先不支持；真要支持应做成「活动/批次」，而不是镜头参数 |
| **fast 的弱点变成全项目承担** | fast 会削弱参考与音频（`lib/index.js:4688`） | 配置卡标「fast=调试档，不建议交付」；字幕烧字与 fast 交叉 warning |
| **第三方 skill 传 tier 报错** | 外部 skill 不受我们控制 | Phase A 兼容 + 可照做的 warning；`DSH_SVS_TIER_SURFACE=legacy` 回退 |
| **基准脚本** | 需要逐档对比 | `_internals` 保留 tier，文档写明「只有脚本能这么干」 |
| **档位语义漂移** | 同一档换实现是设置页的事 | 不在本方案范围；`comfy_list_workflows` 的 project 段让人看得见 |
| **分镜模式移出后用户找不到入口** | 它仍是 STEP 0 的用户选择 | 保留 `canvas_set_state(storyboardMode=…)` 写入门域；⚙ 面板门区块可见、可改 |
| **废弃 ref_variant 的回归面** | 自检发现参考污染时的旧补救手段没了 | 现役 skill 不传它；污染补救改走「重出参考卡 / 换参考帧」，Phase A 仍可临时用 |

---

## 15. 已拍板（2026-12-02）

| # | 问题 | 决定 |
|---|---|---|
| Q1 | 配置结构 | **嵌套**：`image.tier` / `video.tier`，旧键读取时投影并删除 |
| Q2 | 草稿迭代 | **不加草稿模式**；要快就整项目切档（非破坏、一键），产物带档位戳，混档由 R15 拦 |
| Q3 | 单镜降档 | **不提供**逐镜档位入口；要单镜换档就整项目切 |
| Q4 | `ref_variant` | **废弃**（现役 skill 已不传；Phase B 删参数，Phase A 保留但 warning） |
| Q4b | 连带 `characterCardVariant` | **一并废弃**；出卡形态归 `character-refs` 自己的流程 |
| Q5 | `prompt_contract` | **收进 `video.promptContract`**：删逐次参数；契约取门声明，缺省按形状自动（r2v→六段式 / i2v→三段式） |
| Q6 | 老项目 `mode=quality` | **不强制迁移**，保留旧值；只对新项目生效 balanced |
| Q7 | `storyboardMode` | **本期移出门域**：写 `gates`（skill 声明 + 用户手动覆盖），配置卡只读展示，不再逐次传 |

---

## 附：与既有文档的关系

- `docs/project-config-card-design.md`：配置卡 + 配置门的总体设计（本方案在其上做「档位收敛」）。
- `docs/unified-tier-tool-design.md`：档位 → 实现的解析规则（本方案不改注册表层）。
- `docs/skill-gate-manifest-design.md`：`gates.json` 声明格式（本方案给它加可选的 `storyboard.mode`）。
- `docs/open-issues.md` ISSUE-001：卡片档位建议（本方案会让 `tier` 不再逐次可传，该条需按新语义重写）。
- `docs/open-issues.md` ISSUE-011：h3 契约钉死 i2va（Q5 之后由「按形状兜底」解决）。
- `docs/open-issues.md` ISSUE-012：分镜图参考图视图选择（与本方案无关，独立跟进）。


---

## 16. 实施记录（2026-12-02）

**已落地**

- `lib/index.js`：settings v3（嵌套 + 旧键投影）、`generationProfileOf` / `storyboardModeOf` / `promptContractOf`、`runRender` 按项目档位解析（节点上次档位与本次不同时给重放 warning）、`recipe` 去档位、9 个工具删 `tier` / `ref_variant` / `prompt_contract`、`canvas_set_state` 改 `image` / `video`、分镜模式写门域、R15/R16、配置卡与门区块、GUIDANCE 全面改口径；`_internals.runRender` 保留显式 tier 作为脚本/e2e 通道。
- `lib/capability-contract.js`：项目契约读 `settings.video.promptContract`，缺省按形状（r2v 六段式 / i2v 三段式）。
- `lib/client.js`：删除档位选择器与斜杠命令里的 `tier=`。
- `studio/app.js`：配置面板按域渲染（6 行）+ 门区块的分镜模式选择器 + 顶栏双档位摘要。
- `skills/novel-video`：`--tier` 改为**脚本本地的帧网格参数**（文档写明不传给生成工具），生成调用不再带 tier。
- `skills/skill-dryrun-debugger`：场景示例改用 `image` / `video` 域，删除 tier / ref_variant。
- 测试：新增 `scripts/smoke-config-convergence.mjs`；更新 config-card / config-gate / prompt-bank / skill-dryrun / capability-contract / blockout-gate / client-settings / panel / toolbar / tools / interpolate / regenerate 等断言。

**与拍板稿的差异（按实现需要）**

1. **`ref_variant` 在 Phase A 直接失效**（不是「仍生效 + warning」）：因为 `resolveCharacterRefs` 的自动换卡与配置注入一起删除。传入仍给弃用 warning，参考图原样使用。
2. **`canvas_set_state(mode=…)`**：schema 已删除（宿主会拒绝），但 `execute` 层保留别名映射（HTTP / 直接调用 / 旧测试仍可写），并给改名 warning。
3. **`check_shot_plan` 保留 `promptContract` 覆盖**：它是纯预检、不产生生成，覆盖只影响本次校验；`tier` 已删除并改读项目视频档位。
4. **`character-refs` 的 `tier` 1/2/3/4 未改名 `level`**：它与插件档位不在同一坐标（视图档位，不参与生成口径），本期不动；后续可作为独立命名清理。
5. **`image.canvas` 统一为非破坏**（与配置卡说明一致，移出 `BREAKING_FIELDS`）；`video.delivery` / `video.subtitles` / `aspectRatio` 仍是破坏性。
