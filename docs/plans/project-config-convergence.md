# 项目级硬配置收敛方案（v0.1 · 待拍板）

> 日期：2026-12-02
> 目标：把「档位 / 画幅 / 交付路线」从**调用参数**收敛成**项目属性**——项目配一次，能力按它执行；工具面（能力面）不再出现 `tier` / `mode` / `workflow`。
> 状态：**方案，未实施**。本文件只定契约与迁移路径，不含代码改动。

---

## 0. 一句话

`tier` 不是能力的参数，是项目的属性。

项目配置（`project.settings` + 画布「⚙ 配置」）是唯一真相源；能力面只表达「做什么」（capability + 内容参数：prompt / refs / length / 卡片宽高），不表达「用哪档 / 哪个实现 / 什么交付路线」。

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
| 工具描述（`lib/index.js` 里 9 处 `tier` 参数：8497 / 8645 / 8748 / 9944 / 10640 / 10741 / 10806 / 10927 / 11450） | 「缺省 quality」 |
| 注入条件（`lib/index.js:4523`） | **只有 `settings.configured === true` 才注入**，否则落回工具缺省 |

⇒ 「按项目配置执行」这句话在四张嘴里各说各的；未建卡 / 老项目实际跑的是 `quality`，和配置卡上写的不一定一致。

### 1.3 三个入口都能绕过项目配置

1. **工具参数**：`comfy_generate_image`（`lib/index.js:8645`）、`comfy_generate_video`（`8748`）、`comfy_render`（`9944`）、`comfy_generate_image_request`（`8497`）、`video_upscale`（`10640`）、`video_regenerate`（`10741`）、`video_refine`（`10806`）、`video_interpolate`（`10927`）、`check_shot_plan`（`11450`）——9 个工具面暴露档位。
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

### 1.6 去掉档位会牵动的下游（不能一刀切）

- 提示词库旧式分档（`resolvePromptForTier`，legacy）。
- `ref_variant` 注入只对 `video.reference2video`（`lib/index.js:4650-4658`）。
- `novel-video` 的 `--tier` 与 `maxFrames` 网格（fast 303 / 其它 277，`skills/novel-video/scripts/plan.mjs:91-93`）。
- `fast` 档的参考图形态门禁与音频参考削弱（`lib/index.js:4688`、`4722`）。
- `check_shot_plan` 的帧网格约束来自当前档位。
- `delivery → refine` 路由。

---

## 2. 问题清单

- **P1 双轨**：项目配置与能力参数同时存在，谁赢没有统一规则（重放看 recipe、工具看入参、面板看命令串）。
- **P2 缺省分裂**：`quality` / `balanced` / 空四套缺省，会导致「没配」。用户要的是「不配就是 balanced」。
- **P3 不可审计**：产物上记了 `tier`，但没人校验它是否等于项目档；混档成片可以一路拼出来。
- **P4 名字不收敛**：`mode` / `imageTier` / `tier` / `videoTier` 四个词指两个概念。
- **P5 配置项杂糅**：生成参数、交付后处理、形态、流程上限同列一张卡，其中还有死项（P1.5）。
- **P6 绕过无门**：配置门不查档位，技能传 `tier` 是最短路径，长期一定会漂。

---

## 3. 设计原则

1. **单一真相源**：档位 / 画幅 / 交付路线只在 `project.settings`。
2. **能力面收敛**：工具**输入**不出现 `tier` / `mode` / `workflow`；**输出**仍返回 `tier` / `implementation` 作诊断（只读）。
3. **单写入口**：`applyProjectConfig()`（已有，`lib/index.js:1744`）是唯一写配置的函数；`canvas_set_state`、画布面板、HTTP 全走它。
4. **单读入口**：新增 `generationProfileOf(project)`，所有生成/后处理/预检都从它取档位；工具体内不再出现 `opts.tier`。
5. **缺省一致**：图片 `balanced`、视频 `balanced`、交付 `native`；`DEFAULT_TIER` 常量退化为「注册表层兜底」，不再影响项目行为。
6. **覆盖只有一条路**：要换档就改项目配置（可追溯：`rev` + 配置卡 + 审计）。**不允许逐次调用覆盖**。
7. **档位 ↔ 实现解耦**：`tier` 只在注册表里解析成实现（策略 / preferred 家族 / pins 仍归设备级设置页）。
8. **逃生门在内部通道**：基准脚本 / 迁移脚本走 `_internals.runRender({ tier })`，不经工具面。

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
    "delivery": "native"              // 交付：native / upscale1080 / upscale2k / upscale4k / regen1080 / regen2k / fps48
  },
  "subtitles": "none",                // 交付
  "characterCardVariant": "single",   // 形态
  "storyboardMode": "text",           // 流程（候选移出，见 4.1）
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
| `subtitles` | 不变 | 保留 | 影响提示词与成片，暂不并入 video |
| `characterCardVariant` | 不变 | 保留 | 身份形态，属于项目 |
| `storyboardMode` | 不变 | **保留（候选移出）** | 它其实是流程门（blockout 顺序门），更适合 `gates.json`；本期不动，避免连带改 skill 流程 |
| `maxSegmentSeconds` | — | **删除** | 插件无读取方；skill 用自己的 `params.maxSegmentSeconds` |

### 4.2 不再回来的配置项

v1.22 已把「交付什么」移出（时长 / 声线 / 语言 / 风格 / BGM / 审查节奏，见 `lib/index.js:1398-1409` 注释）。本方案**不往回加**：档位是「怎么交付」，留在项目；内容归 skill 的 JSON。

### 4.3 破坏性语义

- **非破坏性**（不改 `breakingRev`、不失效批准）：`image.tier`、`video.tier`、`image.canvas`、`video.delivery`。
- **破坏性**（保持现状）：`aspectRatio`、`characterCardVariant`、`subtitles`。
- 档位变更虽然非破坏，但**后续产物会带不同的档位戳**——拼接时由 R15 拦（见 §8）。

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
| `comfy_generate_video` | `tier` | `profile.video.tier` |
| `comfy_render` | `tier` | 按 capability 域取 |
| `video_upscale` | `tier` | `profile.video.tier` |
| `video_regenerate` | `tier` | 同上 |
| `video_refine` | `tier` | 同上 |
| `video_interpolate` | `tier` | 同上（补帧只有一档，保留为内部常量） |
| `check_shot_plan` | `tier` | `profile.video.tier` |

保留不动：`comfy_generate_music`（无档位参数）、`canvas_set_state`（**写入口**，但参数改名）、`comfy_list_workflows`（只读诊断）。

### 6.1 传了 `tier` 怎么办（两阶段）

- **Phase A（兼容一期）**：schema 保留 `tier`，但**忽略**并返回强 warning，同时记 `node.params.tierIgnored = { tier, at, source }`。warning 文案要能直接照做：
  > 「档位属于项目配置（当前视频 balanced）。本次传入的 tier=fast 未生效：请用 canvas_set_state(videoTier='fast') 改项目档位。」
- **Phase B（收口）**：schema 删除 `tier`；传入即 schema 校验失败。`mode` 别名一并删除。

### 6.2 内部通道（明确保留）

- `_internals.runRender({ tier, implementation })`：基准 / e2e / 迁移脚本（`scripts/bench-chain-continuity.mjs`、`scripts/e2e-2k-vs-regen.mjs` 等已这么用）。
- `scripts/*.mjs` 里大量 `tier` 调用走的是 `_internals` 低层（如 `scripts/e2e-tier-render.mjs` 直接 `resolveTieredManifest`），不受影响。
- HTTP `POST /canvas/node/<id>/generate` 的 `body.tier`：**删除**（Phase B），重放改按项目配置。

---

## 7. 重放语义与产物戳

现状：`recipe.tier` 参与重放（`lib/index.js:12319`），所以改项目档位后，点旧节点的「重生成」仍按旧档跑——项目配置被静默绕过。

新语义：

1. `recipe` **只记内容**：prompt / refs / first-last frame / audio refs / length / seed / width-height / ref_variant / prompt_contract。**不记 tier**。
2. `node.params.tier` 保留为**产物戳**（这次用了哪档），只读、只作诊断与一致性检查。
3. 重放用**当前** `generationProfileOf`；与产物戳不同时返回 warning：
   > 「本节点上次是 fast 档渲的，本次按项目配置 balanced 重渲。要复现旧档请先把项目档位改回 fast。」
4. 想让某一镜换档 = 改项目档位 → 重渲该镜。**没有**「这一镜单独 quality」的入口（见 Q3）。

---

## 8. 门：把「硬」落到代码

| 门 | 触发 | 行为 |
|---|---|---|
| **R14 档位入参** | 工具入参出现 `tier` / `mode` | Phase A：忽略 + warning + `tierIgnored` 戳；Phase B：schema 拒绝 |
| **R15 混档拼接** | `video_concat` 的输入节点 `params.tier` 不一致 | deny，列出每镜档位；`allowMixed:true` 才放行（记审计） |
| **R16 交付路线落实** | `video_concat` 前，`video.delivery !== 'native'` 但输入片段未精修到目标 | deny：「项目交付路线是 upscale2k，但这些片段仍是 768p；先对每镜 video_refine 或把 delivery 改回 native」 |
| **R17 配置写入交叉校验** | `applyProjectConfig` | `subtitles=burned-in` 且 `video.tier!=='quality'` → warning（延续 `lib/index.js:1853`）；`image.canvas` 非法 → warning（已有） |

补充：

- 档位变更**不**让已有批准失效（非破坏性），但配置卡「改动影响」一栏要写清「后续生成换档；已有片段保持原档，拼接会被 R15 拦」。
- R12（未建配置卡）保留——它保证了「项目配置一定存在」，这正是本方案的前提。
- R1（显式宽高 vs 画幅）保留：卡片类内容参数仍允许显式宽高，它不属于「档位」。
- 项目里**已有片段**时改 `video.tier`：不 deny、不失效批准，但配置写入返回 warning（「已有 N 个片段是 balanced 渲的；后续生成将用 quality，拼接时按 R15 拦」）。

---

## 9. 客户端与画布面板

- `lib/client.js`：
  - `GEN_DEFAULT.videoTier / imageTier`（`1330`）删除；面板改为**只读展示**「项目档位：图片 balanced / 视频 balanced」+「去 ⚙ 配置改」。
  - `svsImageHeader` / `svsVideoHeader` 去掉 `tier=`（`1214-1240`）；`tierPick` / `imageTierImpl` 仅用于展示解析结果。
- `studio/app.js`：
  - `CONFIG_FIELD_DEFS`（`2024-2033`）改成按「域」分组渲染（生成 / 交付 / 形态），支持嵌套 key。
  - 顶栏摘要（`3419-3425`）同时显示图片与视频档位。
- 配置卡（`renderConfigMarkdown`，`lib/index.js:1547`）：按 §4 的分组出表，`maxSegmentSeconds` 行删除。

---

## 10. skill 侧改造

| skill | 现状 | 改法 |
|---|---|---|
| `novel-video` | `plan.mjs --tier` 决定 `maxFrames`；SKILL 里调 `comfy_generate_video({tier})` | `--tier` 删除：读项目视频档位；`video-plan.json` 里 `tier` 改记 `source:'project'` |
| `novel-storyboard` | 不传 tier（只产出提示词） | 无改动；文档里「档位」表述改成「项目档位」 |
| `character-refs` | 自己的 `tier` 1/2/3/4（视图档） | **改名 `level`**，与插件 tier 脱钩（避免「tier=2 被当成 balanced」的误读） |
| `skill-dryrun-debugger` | 场景 JSON 里写 `mode` / `tier`（`references/scenario-format.md:102-139`） | 场景改成只写 `canvas_set_state(videoTier=…)`，工具调用不再带 tier |

外部 skill 传 `tier` 时由 R14 给出可照做的 warning（Phase A），不会静默生效。

---

## 11. 迁移与三阶段

### Phase A · 数据模型 + 读路径（兼容期，1 个 minor）

1. `SETTINGS_DEFAULTS` 改 `image.tier=balanced`、`video.tier=balanced`、`video.delivery=native`；`schemaVersion=3`。
2. `normalizeSettings` 读旧键投影：`mode→video.tier`、`imageTier→image.tier`、`imageCanvas→image.canvas`、`delivery→video.delivery`；同时 `delete` 旧键（与 v1.22 的迁移写法一致，幂等）。
3. 新增 `generationProfileOf`，`runRender` / 后处理 / 预检全部改读它；删除 `settings.configured` 条件注入。
4. 工具**保留** `tier` 但忽略 + warning（R14）；`DEFAULT_TIER` 只在注册表内部兜底。
5. `canvas_set_state` 接受 `imageTier` / `videoTier`，旧 `mode` 映射到 `videoTier` 并 warning。
6. `maxSegmentSeconds` 停止写入配置卡（保留读取兼容，Phase C 删字段）。
7. 配置卡 / 面板按新分组渲染。

### Phase B · 收口（下个 breaking minor）

8. 删除全部工具的 `tier` / `mode` 入参；`POST /canvas/node/<id>/generate` 的 `body.tier` 删除。
9. `recipe` 不再记 tier；重放按项目配置 + 差异 warning。
10. 加 R15 / R16 / R17。
11. 客户端面板去选择器；斜杠命令去 `tier=`。
12. skill 改造（§10）。
13. `canvas_set_state` 删除 `mode` 别名。

### Phase C · 清理

14. 删 `maxSegmentSeconds` 字段与配置卡行；`SETTINGS_DEFAULTS` 里不再有它。
15. 提示词库旧式分档（`resolvePromptForTier`）降级为只读兼容，新提示词一律单段。
16. 删 `tierFromArgs` 的 `mode` 别名、`legacyModeFromArgs`（若已无调用方）。
17. 文档全量替换：`docs/USAGE-ROUTING.md`、`README.md`、工具描述里的「缺省 quality」。

**回滚**：`DSH_SVS_CONFIG_GATE=off` 已有；本方案再加 `DSH_SVS_TIER_SURFACE=legacy`（Phase A 期间可回到「入参生效」的旧行为），Phase B 删除该开关。

---

## 12. 影响面清单

| 文件 | 改动 |
|---|---|
| `lib/index.js` | settings 默认/规范化/迁移、`generationProfileOf`、`runRender` 注入、9 处工具 schema、`configIssuesFor`（R14）、`video_concat`（R15/R16）、`applyProjectConfig`（R17）、`renderConfigMarkdown`、`recipeFromNode`（去 tier）、`check_shot_plan`、`comfy_list_workflows` 输出 |
| `lib/client.js` | 面板档位选择器、斜杠命令、`GEN_DEFAULT` |
| `lib/graph.js` | 无功能改动（档位非破坏）；顺带清理 `BREAKING_SETTING_KEYS`（`93-97`）里已删除的 `duration` / `audioMode` / `voicePlan` / `language` / `style` / `bgmMode` |
| `studio/app.js` | ⚙ 配置面板字段表、顶栏摘要 |
| `skills/novel-video` | `plan.mjs` / `SKILL.md` 去 `--tier` |
| `skills/character-refs` | `tier` 改名 `level`（文档 + 脚本 + 报告标签） |
| `skills/skill-dryrun-debugger` | 场景格式去 tier；顺带清掉已删除的 `style` / `reviewMode` / `duration` 入参（`references/scenario-format.md:136` 仍在传） |
| `docs/open-issues.md` | 关闭 ISSUE-001 的档位相关条目（若适用） |
| 测试 | 见 §13 |

---

## 13. 验收

**功能**

- [ ] 新项目 `canvas_set_state()` 不传档位 → 配置卡显示图片/视频均 `balanced`；`comfy_generate_image` / `video` 的输出 `tier` 均为 `balanced`。
- [ ] 工具传 `tier:'quality'`（Phase A）→ 实际仍按项目档执行，返回 warning，节点上有 `tierIgnored`。
- [ ] `canvas_set_state(videoTier:'quality')` 后重渲旧节点 → 按 `quality` 执行，返回「上次是 balanced」的 warning。
- [ ] `video_concat` 混档 → deny，除非 `allowMixed:true`。
- [ ] `video.delivery='upscale2k'` 且片段未精修 → `video_concat` deny 并给修复指令。
- [ ] 画布「⚙ 配置」改档位 → 配置卡 rev+1、`breakingRev` 不变、已有批准不失效。
- [ ] 老项目（`mode:'quality'`）打开 → 投影成 `video.tier='quality'`，不强制改成 balanced。

**回归**

- [ ] `npm test` / 现有 smoke（含 `scripts/e2e-tier-render.mjs` 等走 `_internals` 的脚本）不受影响。
- [ ] `scripts/skill-dryrun.mjs` 对六个 skill 的干跑仍通过（R14 的 warning 不当作失败）。
- [ ] 未建卡项目首次生成仍被 R12 拒（提示建卡）。
- [ ] `comfy_list_workflows` 仍能列出档位（只读诊断），且新增 project 解析段。

---

## 14. 风险与取舍

| 风险 | 说明 | 缓解 |
|---|---|---|
| **草稿迭代变慢** | 以前逐次 `tier=fast` 抽卡，现在要改项目配置 | 切档非破坏、面板一键；或接受「抽卡也用 balanced」（balanced 本就是默认） |
| **单镜例外消失** | 某些镜确实想单独 quality | 见 Q3：先不支持；真要支持应做成「活动/批次」，而不是镜头参数 |
| **fast 的弱点变成全项目承担** | fast 会削弱参考与音频（`lib/index.js:4688`） | 项目档位在配置卡上标「fast=调试档，不建议交付」；字幕烧字与 fast 交叉 warning |
| **第三方 skill 传 tier 报错** | 外部 skill 不受我们控制 | Phase A 兼容 + 可照做的 warning；`DSH_SVS_TIER_SURFACE=legacy` 回退 |
| **基准脚本** | 需要逐档对比 | `_internals` 保留 tier，文档写明「只有脚本能这么干」 |
| **档位语义漂移** | 同一档换实现是设置页的事 | 不在本方案范围；`comfy_list_workflows` 的 project 段让人看得见 |
| **配置项仍有流程项** | `storyboardMode` 严格说不属于「怎么交付」 | 标候选移出（§4.1），下一期再动 |

---

## 15. 待拍板

- **Q1 数据结构**：嵌套（`image.tier` / `video.tier`，本方案推荐）还是平铺（`imageTier` / `videoTier`，改动小）？
- **Q2 草稿**：接受「抽卡也用项目档」吗？还是要一个显式的「草稿模式」（整项目切换，不按镜）？
- **Q3 单镜降档**：确认**不提供**逐镜档位入口？（推荐：不提供；要就整项目切。）
- **Q4 `ref_variant` 是否一起收**：它也是「项目属性」（STEP 0 选择）且已由配置自动注入；但自检发现参考图污染时，逐镜 `ref_variant=single` 是现有补救手段。倾向**保留**为「本镜形态兜底」，不视为档位。
- **Q5 `prompt_contract` 是否一起收**：它已由 `gates.json` 写进项目配置；工具面是否还允许逐镜覆盖？（倾向保留逐镜覆盖，因为形状可能逐镜不同。）
- **Q6 老项目 `mode=quality` 是否强制迁到 balanced**？（倾向：不强制，只对新项目/新建卡生效。）
- **Q7 `storyboardMode` 是否本期移出**到 `gates.json` 的 blockout 声明？

---

## 附：与既有文档的关系

- `docs/project-config-card-design.md`：配置卡 + 配置门的总体设计（本方案在其上做「档位收敛」）。
- `docs/unified-tier-tool-design.md`：档位 → 实现的解析规则（本方案不改注册表层）。
- `docs/open-issues.md` ISSUE-001：卡片档位建议（本方案会让 `tier` 不再逐次可传，该条需按新语义重写）。
- `docs/open-issues.md` ISSUE-012：分镜图参考图视图选择（与本方案无关，独立跟进）。
