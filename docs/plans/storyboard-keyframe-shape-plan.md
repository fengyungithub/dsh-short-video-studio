# 分镜帧（分镜图）的节点形态：C / C′ / D2 复核 + **C 版施工稿**

> 状态：**已拍板（2026-12-02，用户选 C）· 施工中** ｜ 代码基线：v1.20.0（`lib/index.js` cut-image 路由 @ :12415）
> 决策记录：本文替 [`storyboard-video-ref-node-plan.md`](./storyboard-video-ref-node-plan.md) 的 **D2**——D2 原定「帧归段卡 `mediaList`」，现改判为 **C：一切一 `image` 节点**；该文档的 D1（引用方言）、D3（视频仍独立节点）、D4（视图合并）继续有效。
> 取证会话：`session ada3f5ad`（2026-12-02 11:03 投影 → 11:20，5 次真实抽卡）
> 拍板结果：B1=**C** · B2=保留 `cuts[i].picture` 指针 + 一致性门 · B3=**24 版** · B4=**全做（P1a–P1g）** · B5=已拍板文档补交叉链接

**一句话**：帧是**独立图片产物**，用 `image` 节点承载（版本/配方/重渲/引用全复用现成机制）；段卡只留**指针**（`cuts[i].picture` + `cuts[i].keyframeId`），不再承载产物本身。

---

## 0. 结论速览

| # | 议题 | 结论 |
|---|---|---|
| Z1 | 帧的节点形态 | **C**：每切 1 个 `image` 节点，id 规范 **`kf-<段号>-<切序>`**（例 `kf-E01-01-0`），分组 **⑥ 分镜图** |
| Z2 | 版本历史 | 复用 `image` 节点既有机制：`params.versions[]` + `currentVersion` + `/canvas/node/<id>/version` 切换（UI 已有，`studio/app.js:1340-1354`），上限 **24 版** |
| Z3 | JSON 真相源 | `storyboard.json` 保留 `cuts[i].picture`（当前指针）+ 新增 `cuts[i].keyframeId`（= 节点 id，skill 可算、不依赖 uuid） |
| Z4 | 段卡 | **不新增 `frames` 字段**；`cuts` 仍是只读 list（技能「重投影无条件刷新」不受影响——因为产物不在 `cuts` 里，只剩指针） |
| Z5 | 写入口 | cut-image 端点：推导 refs → ensure 节点（同 id upsert）→ 生成 → 回写 `picture`/`keyframeId` → JSON（只写语义字段）。**不再删节点**（节点就是产物） |
| Z6 | video-plan 引用 | `refs: ["kf-E01-01-0", …]`（画布节点 id，skill 可计算）；`pictureRefs` 保留为兼容字段 |
| Z7 | 代价（明确记账） | 节点数 34/集（30 集 1020）→ 靠 ⑥ 分镜图 分组 + 折叠承载；段卡**失去一屏切版本**能力，版本切换在帧节点卡上做 |

---

## 1. 为什么最终选 C（决策依据，不重开讨论）

三个候选（§2）里，C 是唯一**不需要新造版本机制**的：

- `image` 节点已经有 `params.versions[]`（最近 24 版）、`currentVersion`、`/canvas/node/<id>/version` 路由、以及 studio 里现成的版本下拉（`studio/app.js:1340-1354`）；
- 已有 `recipe`（refs / seed / tier / promptSha）落盘，可重放、可「同 seed 再来一张」（`lib/index.js:4924-4977`）；
- 可直接作 `ref_nodes`（视频层 `Picture N` 锚点），`parseMediaRef` 对节点 id 是**第一优先**形态；
- 写入是「同 id upsert」，重抽天然是追加版本而不是覆盖文件。

D2 / C′ 都要**自己实现一套版本容器**（`values.frames[i].versions` + 主题版本条 + 端点 append 逻辑），而且 `mergePlanValues` 对 `mediaList` 是「plan 给值就跟随 plan」——一旦 plan 不小心带上 `frames`，版本历史就会被重投影抹掉（需要额外合并代码兜底）。

用户选择承担节点数代价、换取「零新造机制 + 版本能力原生」。本稿把代价写清楚（§2.3、§9），不做隐性妥协。

---

## 2. 三个候选与代价账（保留分析，供以后复审）

### 2.1 定义

| 代号 | 形态 | 节点 | 版本载体 |
|---|---|---|---|
| **C**（已选） | 一切一 `image` 节点 | 12 段 + 22 图/集 = **34** | 图片节点自身 |
| C′ | 一段一独立「图集」节点 | 24/集 | 独立 entity 的 `mediaList` |
| D2 | 帧挂段卡 `mediaList` | 12/集 | 段卡 `values.frames` |

### 2.2 对比

| 判据 | **C（已选）** | C′ | D2 |
|---|---|---|---|
| 节点数（12 段 / 22 切 / 集） | **34**（30 集 1020） | 24（720） | 12（360） |
| 版本 / 重抽 | ✅ **现成**（节点 `versions` + `recipe` + 版本下拉） | 需新写 | 需新写 |
| 版本切换 UI | ✅ 现成（image 卡） | 需新写 | 需新写 |
| 引用稳定度 | ✅ `kf-E01-01-0`（skill 可算） | `节点id#frames[i]` | `entityId#frames[i]` |
| 视频工具消费 | ✅ 节点 id 第一优先 | ✅ | ✅ |
| 一段一屏评审 | ⚠️ 缩略图可见，切版本要跨节点 | 要进另一个节点 | ✅ 最好 |
| 段卡变胖 | ✅ 不变 | ✅ 不变 | ⚠️ |
| 帧单独入库/复用 | ✅ 原生 | 要「抽成节点」 | 要「抽成节点」 |
| 节点预算 | ❌ 34/集（30 集 1020）→ 必须分组折叠 | ⚠️ | ✅ |
| 实现成本 | **低**（复用为主） | 中 | 中 |

### 2.3 节点预算怎么兜（C 的已知代价）

- 加分组 **⑥ 分镜图**（排在 ⑥ 分镜 之后、⑥ 分镜报告 之前），画布默认折叠；
- `docs/canvas-node-rules.md` §3.8：>60 节点必须分组折叠、>100 要提供聚合/搜索 —— 本项目 34+（含其它分组 61）已经进入「必须分组」区间，分组即满足；
- 若单部剧超过 **40 切/集**或单画布 > 300 节点，按 §9 改判 C′（不再继续堆节点）。

### 2.4 已知不做的取舍

- 段卡**没有封面**（它是 entity，没有媒体字段；`mediaCover` 需要 `field` 指向 media/mediaList）。若要封面需要额外加一个只读 `cover` 媒体字段 → 本期不做，段卡在卡片墙仍是文本卡。
- 段卡上**不做**版本切换（版本切换在帧节点卡上）。理由：主题 ctx 只有当前节点，看不到兄弟节点（`studio/app.js:939-952`），要在段卡里切版本就得扩 ctx 或把版本拷进 `cuts`（= 又一份副本）。

---

## 3. 节点与数据规格

### 3.1 帧节点（`image`）

```jsonc
{
  "id": "kf-E01-01-0",                 // 规范 id：kf-<段号>-<切序>，skill 侧可计算
  "kind": "image",
  "title": "E01-01 f0",
  "group": "⑥ 分镜图",
  "media": "canvas/<sid>/<uuid>_00001_.png",
  "params": {
    "prompt": "全景——月白长袄的宝钗沿冰裂纹卵石路向北走……",   // = cut.frame
    "meta": { "role": "keyframe", "segmentId": "E01-01", "segmentEntityId": "storyboard:segment:E01-01",
              "segmentKey": "storyboard:episodes[0].segments[0]", "cutIndex": 0, "at": 0 },
    "recipe": { "capability": "image.image2image", "ref_nodes": ["canvas/<sid>/…png", …],
                "width": null, "height": null, "tier": "quality" },
    "versions": [ { "v": 1, "media": "…", "seed": 7, "tier": "quality", "recipe": {…} } ],
    "currentVersion": 2
  }
}
```

- `versions` / `currentVersion` / `recipe` **全部由 `comfy_generate_image` 自动维护**，端点不手写；
- `meta` 由端点补（生成工具不接收 meta）。

### 3.2 JSON 指针（B2）

`storyboard.json` 每个 cut 保留/新增两个字段：

```jsonc
{
  "index": 0, "seconds": 2.5, "size": "wide", "camera": "Tracking Shot", "frame": "…",
  "picture": "canvas/<sid>/<uuid>_00001_.png",  // 当前帧（既有字段，保留）
  "keyframeId": "kf-E01-01-0"                   // 新增：帧节点 id（skill 可直接拼，不必查画布）
}
```

规则：

- 写入者只有一处：cut-image 端点（同时写 `picture` + `keyframeId` + 节点 `meta`）；
- `keyframeId` 由 `(segmentId, cutIndex)` **确定性推导**，所以即使 JSON 里丢了，也能算回来；
- 画布重投影时 `data` 由 plan 从 JSON 重建 → 指针随 JSON 走，**不会再出现「重投影抹图」**（这正是 C 相对 D2 的额外收益：产物不在 `data` 里）。

### 3.3 一致性门（P1e）

```
对每个段、每个 cut i：
  cut.picture 非空       ⇒ kf-<段号>-<i> 节点存在，且 node.media === cut.picture
  cut.keyframeId 非空    ⇒ 等于 kf-<段号>-<i>，且节点存在
  cut.picture 为空       ⇒ 不存在该节点的「有媒体」状态（允许节点不存在）
```

脚本：`scripts/check-keyframes.mjs --session <sid>`（P1e），报 `drift` 列表并以非零码退出。

---

## 4. 端点改造（cut-image，唯一写入口）

### 4.1 现状问题（`lib/index.js:12415-12495`）

| # | 问题 | 位置 |
|---|---|---|
| 1 | 生成完把节点删掉 → 无版本/无 seed/无配方 | :12473 |
| 2 | 文件不登记也不清理 → 孤儿（本项目 5 张里 2 张无人引用） | :12473 |
| 3 | 宽高写死 `1344×768`、比例写死 `16:9` | :12463 |
| 4 | 场景/道具缺图时静默跳过 | :12449-12455 |
| 5 | `refs` 为空时静默掉到 `text2image` | :12465-12469 |
| 6 | 业务语义埋在插件（`'outline'` 数据集名、`C01` 编号、`cuts.<i>.picture` 路径格式） | :12430-12438 |
| 7 | 回写 JSON 时整块写 `cuts`（把前端注入的 `index`/`start` 也写回） | :12476-12493 |

### 4.2 目标流程

```
1. i = targetPath 里的切序；cut = node.params.data.cuts[i]；prompt = cut.frame（空则 400）
2. refs = body.refs ?? cut.refs ?? 自动推导（角色图集 face-front/front-full + 场景卡 values.image + 道具卡 values.image）
3. 推导出的缺失项 → warnings（例如「S01 场景图未出，本帧没有场景参考」），随响应返回，前端显示
4. refs 为空 → 允许，但响应里显式标 `capability: image.text2image`（不静默）
5. id = keyframeNodeId(segmentId, i)；ensure 节点（createWithId，kind=image，group=⑥ 分镜图，title=<段号> f<i>）
6. comfy_generate_image({ nodeId: id, prompt, ref_nodes: refs })   // 尺寸不传：按项目 aspectRatio + 档位默认面积
7. 生成后补 meta（role/segmentId/segmentEntityId/segmentKey/cutIndex/at）
8. data.cuts[i].picture = 节点 media；data.cuts[i].keyframeId = id
9. 回写 JSON：只写 cuts 的**语义字段**（白名单，不含 index/start），并更新 keyframeId 指针
10. 不删节点、不删文件；返回 { media, keyframeId, capability, refs, warnings }
```

### 4.3 尺寸

不传 `width/height`：`comfy_generate_image` 按「画布 `aspectRatio` × 该档默认目标面积」推导（图片契约 v2），彻底去掉 `1344×768` 硬编码。项目想固定尺寸时用 `canvas_set_state(imageCanvas=…)`，端点不参与决策。

### 4.4 业务语义上移（渐进）

- 一期保留现有推导，但**必须**先做到「缺图出声」；
- 二期把 `cut.refs` 的推导交给 `novel-storyboard` 的 plan（skill 知道 characters/sceneIndex/props 与图集的关系），插件只解析 refs 字符串。

### 4.5 参考规则：角色 / 场景 / 道具（语义优先）

依据 `novel-storyboard` 的原始意图（SKILL.md：「分镜图提示词直呼角色名，配合设定图出图」；
报告里的「生成批次单」也是拿**场景设定图**当参考）。所以一帧吃什么参考由 **cut 的语义字段**决定，
不由人每次手挂：

| 参考 | 来源 | 取值规则 |
|---|---|---|
| 角色 | `cut.characters`（`C01`…）→ 该角色**参考图集** | 每人取 **1 张锚点**：特写（`close`/特写/近景）优先 `face-front`，其余优先 `front-full`；不再每人塞 2 张（参考过载） |
| 场景 | 段的 `sceneIndex` → `meta.assetKind=scene && meta.index=sceneIndex-1` 的**场景卡** | 取 `values.image`（空景图） |
| 道具 | `cut.props`（`P01`…）→ `meta.assetKind=prop && meta.assetId` 的**道具卡** | 取 `values.image` |

**缺什么必须出声**（`warnings`：`场景 S01 场景图未出，本帧没有场景参考`），并且**不阻断生成**；
没有任何参考时响应里显式标 `capability: image.text2image`（不许静默降级）。

**节点上要看得见**（帧节点 `meta`）：

```jsonc
{
  "refSpec":    { "characters": ["C01"], "props": ["P01"], "sceneIndex": 1, "closeup": false },
  "references": {
    "characters": [{ "id": "C01", "name": "薛宝钗", "view": "front-full", "file": "canvas/<sid>/…png" }],
    "scene": { "index": 1, "id": "S01", "label": "S01 大观园花径柳堤", "file": "canvas/<sid>/…png" },
    "props": [{ "id": "P01", "label": "P01 洒金折扇", "file": "canvas/<sid>/…png" }]
  }
}
```

- `refSpec` = **语义来源**（可重算）；`references` = **本次解析结果**（含 `file: null` 的缺图项）；
- 参考区的「生成参考（Recipe）」面板照旧显示实际 refs 缩略图；新增一行 `参考来源：角色 薛宝钗（front-full）· 场景 S01 · 道具 P01`，
  缺图的项标 `⚠ 无图`（老帧节点没存 `references` 时，`GET /refs` 会按 `refSpec` 现场解析一次只读结果）。

**重抽要按当前画布重新解析**：帧节点重抽（`POST /canvas/node/<id>/generate`）时，若 `meta.refSpec` 存在
且人没手改过参考（`recipeDirty` 不为真），就用 `refSpec` **重新解析** refs——所以「场景图后来才出」「换了角色卡版本」
重抽就能吃到，不需要人手动补参考。人手工改过参考则尊重人的选择。

**指针同步**：帧节点是产物真相源，段卡 `cuts[i].picture` 只是指针。**任何**帧节点重抽（含帧卡上的「抽卡」）
都要回写指针，否则人换个版本后 `cuts[i].picture` 静默指向旧图（本项目真实发生过：节点到 v2，指针停在 v1）。

---

## 5. video-plan 引用方式

### 5.1 现状：路径快照会腐坏

`skills/novel-video/scripts/plan.mjs:106` 把 `cut.picture` 抄成 `pictureRefs`；本项目 `video-plan.json` 里 E01-01 的两个 Picture 指向 **`canvas/session-15ab2214-…`（已不存在的会话）**。

### 5.2 目标

```jsonc
{
  "segmentEntityId": "storyboard:segment:E01-01",
  "chunks": [{
    "planId": "E01-01-1", "cutIndexes": [0, 1],
    "refs": ["kf-E01-01-0", "kf-E01-01-1"],
    "pictureRefs": ["canvas/<sid>/…png", "…"]   // 保留，导出/兼容用
  }]
}
```

- `refs` = 帧节点 id（确定性，skill 不需要查画布、不需要 uuid）；
- 生成时 `comfy_generate_video({ ref_nodes: chunk.refs })`；`parseMediaRef` 对节点 id 优先解析（`lib/refs.js:160-215`）；
- `pictureRefs` 继续写，但**编排与生成只读 `refs`**。

### 5.3 校验

`plan.mjs --check` 增断言：`refs.length === cutIndexes.length`；`refs[i] === kf-<segmentId>-<cutIndexes[i]>`；`pictureRefs.length === refs.length`（只对已出帧的 cut 生成 ref）。

---

## 6. 主题与 UI

| 项 | 现状 | 本期 |
|---|---|---|
| 每切的图 | 段卡里画 `<img>`（150px 图位，`view/segment.js:26`） | **不再显示图片**：只留一行状态 `f<i> · 已出帧 / 待出帧`，`title` 提示帧节点 id；图片去 **⑥ 分镜图** 看（C 方案的必然结果——产物不再在段卡里） |
| 抽卡 | `ctx.generateCut(prompt, 'cuts.<i>.picture', c.refs)` | 保留（端点内部 upsert 帧节点；段卡上抽卡仍然是最顺手入口） |
| 抽卡中反馈 | 图位上的 spinner 遮罩 | 状态行文字变「抽卡中…」（图位没了，遮罩没意义） |
| 版本切换 | 无 | 在 **⑥ 分镜图** 的帧节点卡上（studio 现成版本下拉） |
| 段卡封面 | 无 | 不做（§2.4） |

---

## 7. 迁移步骤（B4=全做）

| 步 | 内容 | 改动面 | 验收 |
|---|---|---|---|
| **P1a** ✅ | 节点 id 规范 + `ensureImageNode`（按 id upsert、绝不建第二个） | `lib/canvas-media.js`（`keyframeNodeId` / `ensureImageNode` / `ensureGroupOrder`） | `kf-E01-01-0` 稳定推导；重跑不重复（smoke-keyframes 覆盖） |
| **P1b** ✅（桩生成器下 28 项断言） | cut-image 端点改造（§4） | `lib/index.js` cut-image 路由 | `smoke-keyframe-route`：同节点追加版本、指针三处同步、分组插入、缺图 warning、无参考降级；真实抽卡待重启后验 |
| **P1c** ✅ | video-plan `refs`（§5） | `skills/novel-video/scripts/plan.mjs`、`SKILL.md` | selftest 断言 refs；`ref_nodes:["kf-…"]` 能解析 |
| **P1d** ✅ | 存量迁移脚本：为已有 `picture` 建帧节点 | `scripts/migrate-keyframes.mjs` | 本项目实跑：补 2 个帧节点、2 条指针 |
| **P1e** ✅ | 一致性门（§3.3） | `scripts/check-keyframes.mjs` | 迁移前报 2 条漂移、迁移后 0 条 |
| **附** ✅ | 路由级回归 | `scripts/smoke-keyframe-route.mjs` | 28 项断言全绿（已并入 `npm run smoke`） |
| **P1f** ✅ | 段卡帧角标（`f<i>` / 待出帧） | `skills/novel-storyboard/view/segment.js`、`segment.css` | 有帧显示 `f0`，无帧显示「待出帧」 |
| **P1g** ✅脚本（未执行删除） | 孤儿文件回收（显式执行） | `scripts/gc-canvas-media.mjs` | 本项目 dryRun 认出 2 个孤儿（2.5 MiB），未删 |

顺序：P1a → P1b → P1f → P1c → P1d → P1e → P1g（P1b 是核心，其余围绕它）。
主题（P1f）**不再需要版本条**——版本切换在帧节点卡上，这是 C 相对 D2 省下来的最大一块工作。

### 7.2 二轮追加（2026-12-02，用户反馈「段卡不该显示图片 + 参考要可见可用」）

| # | 内容 | 文件 | 验收 |
|---|---|---|---|
| P1h ✅ | 段卡不再显示分镜图，只留 `f<i> · 已出帧/待出帧` 状态行 | `skills/novel-storyboard/view/segment.js`、`segment.css` | 段卡无 `<img>`；加载态改文字 |
| P1i ✅ | **参考规则**：`keyframeRefSpecOf`（语义）+ `resolveKeyframeRefs`（解析）+ `meta.refSpec/references` + 参考区「参考来源」一行 | `lib/canvas-media.js`、`lib/index.js`、`studio/app.js`、`studio/app.css` | `smoke-keyframe-route` 35→37 项：三张参考齐全、特写取 face-front、缺图 warning、`references.scene.file=null` |
| P1j ✅ | 帧卡重抽按 `refSpec` **重新解析**参考（场景图补出后自动带上） | `lib/index.js` `/generate` | 同上：补场景图后 `/generate` refs 含场景 |
| P1k ✅ | **指针同步**：帧节点重抽后回写段卡 `cuts[i].picture/keyframeId`（+ JSON）；`migrate-keyframes --sync-pointers` 修历史漂移 | `lib/index.js`（`syncKeyframePointer`）、`scripts/migrate-keyframes.mjs` | 本项目实跑修复 2 条漂移；smoke 断言指针跟随新图 |

### 7.1 本项目（session ada3f5ad）的落地动作 —— **已执行**

1. ~~dryRun 确认~~ → `migrate-keyframes --apply`：补 **2** 个帧节点（`kf-E01-01-0` / `kf-E01-01-1`，指向现有两张图）；
2. 画布 `⑥ 分镜图` 分组已就位（排在 `⑥ 分镜` 之后），2 张帧卡可见；
3. `node scripts/check-keyframes.mjs --session ada3f5ad` → **0 drift**；
4. 之后每次抽卡：同一节点追加版本，`picture`/`keyframeId` 同步（需重启插件后生效）；
5. `video-plan` **重建后** `refs` 才会变 `kf-E01-01-0/1`（现有那份仍是旧的路径快照，重建时会自然更新）。

> 注意：插件代码改动要**重启 DSH** 才对运行中的画布生效；本次迁移脚本是离线写盘，不受重启影响。

---

## 8. 回滚

| 层 | 回滚动作 | 影响 |
|---|---|---|
| 端到端（P1b/P1c） | 恢复旧 cut-image（只写 picture、删节点）与 `pictureRefs` 读取 | 新抽的帧不再有版本；已有帧节点与 versions 保留（只是不再增长） |
| 帧角标（P1f） | 去掉角标 | 无副作用 |
| 一致性门/迁移（P1d/P1e） | 停用脚本 | 无副作用（纯读+一次性写） |

**数据兼容**：`cuts[i].keyframeId` 是纯新增字段；`cuts[i].picture` 语义不变；旧 plan 重投不会删帧节点（`canvas_apply` 不删节点，只报孤儿）。回滚不需要删任何节点或文件。

---

## 9. 改判条件（什么时候从 C 换 C′ / D2）

| 触发条件 | 转成 | 理由 |
|---|---|---|
| 单画布节点 > 300 或单集切数 > 40 | **C′** | 节点数压不住 |
| 帧只当构图锚、不需要逐帧版本/复用 | **D2** | 省 22 节点/集 |
| 帧需要逐帧审批/自检/单独入库 | **维持 C** | 只有 C 的节点能进批准账本与 refine/interpolate |

---

## 10. 验收标准

| # | 标准 | 判定 |
|---|---|---|
| AC28 | 同一切抽卡 3 次 → `kf-<段>-<i>` 节点 `versions` 3 项、`currentVersion=3`、`cut.picture` 指 v3、v1/v2 文件仍在 | smoke |
| AC29 | `ref_nodes:["kf-E01-01-0"]` 可解析且 owner = 该帧节点 | smoke |
| AC30 | 重复抽卡不产生重复节点（同 id upsert；节点数不变） | 投影/抽卡前后计数 |
| AC31 | 一致性门：`cut.picture === 节点.media`、`cut.keyframeId === 节点.id` | `check-keyframes` |
| AC32 | 重投影后帧指针与帧节点都不丢（JSON 是真相源） | smoke |
| AC33 | 场景/道具图缺失时必须给 warning（不静默降级） | smoke |
| **AC34** | 参考规则：全景取 `front-full`、特写取 `face-front`；场景空景图、道具图按 `sceneIndex`/`props` 命中 | `smoke-keyframe-route` |
| **AC35** | 帧节点 `meta.refSpec` + `meta.references` 落盘；缺图项 `file: null` | 同上 |
| **AC36** | 帧节点重抽（帧卡「抽卡」/`/generate`）→ 段卡指针与 JSON 同步到新图 | 同上 |
| **AC37** | 段卡不再渲染 `<img>`，只显示 `f<i>` 状态 | 目测 + `preview-canvas` |

---

## 11. 不做什么

- **不**给段卡加 `frames` / `cover` 媒体字段（产物归帧节点）；
- **不**在段卡里做版本切换（版本在帧节点卡上）；
- **不**在抽卡时删文件或删节点；
- **不**让 refs 继续以「路径快照」形式进 `video-plan`（改节点 id）；
- **不**给 `refs` 推导再加业务语义进插件（二期上移到 skill）。

---

## 12. 施工记录

| 时间 | 内容 |
|---|---|
| 2026-12-02 | 拍板 B1=C / B2=保留指针 / B3=24 版 / B4=全做 / B5=补交叉链接；本文按 C 重写 |
| 2026-12-02 | P1a/P1c/P1d/P1e/P1f/P1g 实施并验证；P1b 已改代码、待重启插件后做一次真实抽卡验收 |
| 2026-12-02 | 本项目迁移实跑：`migrate-keyframes --apply` → `kf-E01-01-0` / `kf-E01-01-1` 两个帧节点、`⑥ 分镜图` 分组就位、`check-keyframes` 0 漂移 |
| 2026-12-02 | 回归：`smoke-keyframes`（7 组）+ `smoke-keyframe-route`（37 项）+ 既有 smoke 全绿 |
| 2026-12-02 | 二轮（P1h–P1k）：段卡去图、参考规则语义化、重抽重解析、指针同步；本项目用 `--sync-pointers` 修了 2 条历史漂移 |
| 2026-12-02 | `video-plan.json` 重建（`refs` = `kf-E01-01-0/1`，不再指向已删会话）；⑦ 视频生成计划卡同步更新。GC 回收 3 个孤儿（4.1 MiB，已备份 `/tmp/red-chamber-gc-backup/`）——比预期多 1 个：指针同步后 `41a98f8f…`（cut0 的旧 take）也没人引用了 |
