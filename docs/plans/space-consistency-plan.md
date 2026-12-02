# 空间一致性：场景图 ↔ 站位 ↔ 分镜（开发计划）

> 状态：**实施中（P0 已完成，P1 部分完成）** ｜ 日期：2026-12-02 ｜ 代码基线：v1.20.0
> 上游已落地：[`storyboard-keyframe-shape-plan.md`](./storyboard-keyframe-shape-plan.md)（C：分镜帧 = 独立 `image` 节点，`refSpec` 语义参考已实现）
> 相关：[`../canvas-node-rules.md`](../canvas-node-rules.md)（§3 节点合并判据 / kind 表）、[`storyboard-video-ref-node-plan.md`](./storyboard-video-ref-node-plan.md)（D1 引用方言）
> 取证：session `ada3f5ad`（《宝钗扑蝶》EP01 全链产物：style / art / script / staging / storyboard，2026-12-01 21:25 → 2026-12-02）

**一句话**：空间关系现在只活在三段**互不校验**的自然语言里——美术的空景提示词、站位卡的 `why`、分镜段的 `blocking`。本计划给它一个**机器可读的唯一真相源**（场景卡 `space`），并把三份产出钉在它上面；同时补三道对账门，把「站到不存在的东西上」「美术没画的东西在分镜里出现」变成会红的门而不是静默错误。

---

## 0. 结论速览

| # | 决策 | 内容 |
|---|---|---|
| S1 | **空间真相源 = 场景卡 `space`** | 场景卡新增 `space: { camera, scaleRef, items[] }`；场景图提示词由它派生，站位把实测 `plan` 回写它 |
| S2 | **方向不变、补回环** | 场景图 → 站位（认图）依然是主方向；新增「站位发现缺东西 → 改美术 → 重出图 → 重跑站位」的显式回环与失效标记 |
| S3 | **站位补 `enterAt`** | 现在只有 `present: true/false`，天生和「第 3 拍才撞上来」冲突；补「第几拍进场」才能与剧本/分镜对账 |
| S4 | **三道对账门** | G1 编项（items ⊆ space/anchors）、G2 漏项（剧本/分镜空间名词 ⊆ 场景卡）、G3 站位↔分镜（首段 blocking / 人物集合 / 进出场） |
| S5 | **画布补依赖边** | `③ 场景卡 → ⑤ 站位 → ⑥ 分镜`，改上游自动标 stale |
| S6 | **生成侧渐进** | P2 才把 `space` 注入提示词（关键帧 `frame` 拼装 + H3 spatial line）；P0/P1 只做数据与门，不动生成 |
| S7 | **不动已拍板的东西** | C 方案（帧独立节点）、引用方言、批准账本、18 道分镜门全部保留；本计划只**加**字段与门 |

**拍板点见 §10。**

---

## 1. 现状取证（两轮讨论的结论，带证据）

### 1.1 现在的链路

```
style.json（项目画风，1040 字世界前缀）
   + 场景卡（summary / anchors 4 件 / lighting 变体 / 主视角散文）
        ↓ 拼成 ~2.2k 英文「空景提示词」
     场景图（纯文生图，无参考，negative 禁人）
        ↓ 认图 + 透视推算（readFrom: picture | prompt）
   站位 plan（俯视归一化 [x,y,w,h]）→ places（item/side/along/posture/facing）
        ↓ 世界方位
   分镜 blocking（画面左/右）→ 每镜构图六字段 + frame 文本
        ↓ refSpec（已实现）
   关键帧参考 = 角色参考图 + 场景图 + 道具图
```

**站位不影响场景图**（方向是反的）；唯一的回环靠人手动做，且**没有任何自动失效**。

### 1.2 六个断点

| # | 断点 | 证据（本项目实测） |
|---|---|---|
| B1 | **分镜脚本完全不读 `staging.json`** | `skills/novel-storyboard/scripts/*.mjs` 与 `SKILL.md` 里 `staging` 命中 **0**；只吃 `--script / --art / --cast / --outline` |
| B2 | **「首段照抄站位句」没兑现** | 站位 skill 写「分镜这一场第一段照抄它，一字不差」；实际 `E01-01.blocking` 是镜头内构图句（「画面中央偏右…距镜头约六步」）。两套坐标（top-view vs screen-space）本来就不一致 |
| B3 | **站位把「后来才出场」排成「开场就在」** | staging `places[坠儿].present = true`；剧本第 1–2 拍只有宝钗，**第 3 拍**坠儿「迎面撞上来」；分镜按剧本做（`E01-01` 只有宝钗）→ 站位与分镜冲突，无人知晓 |
| B4 | **美术漏项** | `草坡`：outline **2** 次、剧本 **2** 次、分镜 **6** 次、4 张场景卡 **0** 次 → 场景图不会有草坡 |
| B5 | **站位编项** | `短竹丛`：art / outline / script **0** 次，只在 staging（3 次）与 storyboard（1 次）里；**坠儿正是被排在它旁边**（plan `[0.04,0.36,0.3,0.58]`） |
| B6 | **门与边都缺位** | `readFrom: prompt` 时 `box` 不校验，「东西在图上」这道门失效；画布 `③ / ⑤ / ⑥` 的 `dependsOn` 全空；改场景图不会让站位/分镜失效 |

> B5 的后果是具体的：场景图按提示词出 → 图里没有那片竹子；分镜里「坠儿从西侧短竹丛岔路出来」是真实镜头；关键帧又把**场景图**当环境锚 → 模型每镜临时补一片竹子，跨镜稳定性直接没了。

### 1.3 根因

空间关系没有**机器可读的唯一真相源**。它同时存在于：

1. 美术提示词里的散文方位（`from the foreground toward` / `On the right` / `Ahead` / `in the middle distance`）；
2. 站位 `why` 与 `plan` 坐标（俯视，离散 4–20 件 item）；
3. 分镜 `blocking`（画面左/右/步数，世界→画面未经标定）。

三份各写各的 → 编项、漏项、左右反了都无人发现。

---

## 2. 目标数据模型

### 2.1 场景卡新增 `space`（art.json）

```jsonc
{
  "id": "S01", "name": "大观园花径柳堤",
  "primary": true,
  "summary": "…设计意图…",
  "anchors": [{ "name": "冰裂纹卵石路", "desc": "…" }],
  "lighting": [{ "state": "午后强光", "prompt": "Steep afternoon sun from the upper left…" }],
  "space": {                                  // ← 新增：空间唯一真相源
    "camera": { "pos": [0.5, 0.95], "yaw": 0, "pitchDeg": -4, "heightM": 1.6 },  // 主视角（yaw=0 朝北）
    "scaleRef": { "item": "冰裂纹卵石路", "widthM": 2.4 },                        // 尺度参照
    "items": [
      { "name": "冰裂纹卵石路", "plan": [0.34, 0.30, 0.62, 0.96], "on": true,  "round": false, "readFrom": "prompt" },
      { "name": "三叠湖石",     "plan": [0.66, 0.28, 0.92, 0.60], "on": true,  "round": false, "readFrom": "prompt" },
      { "name": "双株老垂柳",   "plan": [0.12, 0.10, 0.38, 0.30], "on": false, "round": false, "readFrom": "prompt" },
      { "name": "尽头石阶",     "plan": [0.40, 0.04, 0.60, 0.12], "on": true,  "round": false, "readFrom": "prompt" }
    ]
  },
  "image": { "prompt": "…由 space 派生…" }
}
```

规则：

- `space.items` 的 `name` 必须与 `anchors[].name` **并集一致**（anchor 是「认得出场景」的视觉锚，item 是「能站能坐」的空间物；同一件东西可以两边都有，但**任一侧出现名字，另一侧必须在**）。
- `camera.yaw` 是**画面→世界的唯一换算依据**：`yaw=0` 表示主视角朝北（画面右 = 东、画面上 = 北）。没有它，「站位给 west、分镜写左」就永远只能靠模型猜。
- `readFrom` 标这一条 plan 是**按图认的**（`picture`，带 `box`）还是**按提示词推算的**（`prompt`，草稿）。
- 场景图提示词由 `space` 派生（人仍可改，但门会比对二者是否还一致）。

### 2.2 站位侧（staging.json）

```jsonc
"locations": [{
  "sceneId": "S01", "name": "大观园花径柳堤",
  "readFrom": "picture", "sceneImageRev": "sha256:…",   // ← 新增：认的是哪一版场景图
  "items": [ /* 回写 space.items 同一份 */ ]
}],
"scenes": [{
  "ep": 1, "scene": 1, "sceneId": "S01",
  "cast": [{ "id": "C01", "name": "薛宝钗" }, { "id": "C04", "name": "坠儿" }],
  "places": [
    { "id": "C01", "present": true,  "enterAt": 1, "item": "冰裂纹卵石路", "side": "west", "along": 0.72, "posture": "stand", "facing": "north" },
    { "id": "C04", "present": true,  "enterAt": 3, "item": "冰裂纹卵石路", "side": "east", "along": 0.40, "posture": "stand", "facing": "west" }
  ],
  "extras": 0, "why": "…"
}]
```

- **`enterAt`（第几拍进场）是 B3 的解**：`present=true` 只说「这一场她会出现」，`enterAt` 说「第 3 拍才进画面」。剧本第 1–2 拍没有她 → 站位不再和剧本打架。
- `sceneImageRev`：场景图换了，站位就 stale（触发重认 + 重跑）。

### 2.3 分镜侧（storyboard.json）

- 段 `blocking` 改为**可由 `space` 校验的形式**：保留自然语言（人读），但新增机器字段：

```jsonc
"spaceRef": {
  "sceneId": "S01",
  "camera": { "yaw": 0 },                                 // 从场景卡继承
  "actors": [
    { "id": "C01", "screenSide": "right", "depth": "near", "facing": "north", "posture": "stand" },
    { "id": "C04", "screenSide": "left",  "depth": "mid",  "facing": "north-east", "posture": "stand" }
  ]
}
```

- G3 用 `space.camera.yaw` 做 **world→screen 投影**，与 `spaceRef.actors` 对账（左右反了会红）。
- `blocking` 文本仍必填（composition 门不变），两个字段一个给人读、一个给门读。

---

## 3. 三道对账门（规格）

| 门 | 归属 | 判据 | 报错示例 |
|---|---|---|---|
| **G1 编项** ✅ | `novel-staging`（`stagingProblems`，门 `space-items`） | `locations[].items[].name` ⊆ 场景卡 `space.items ∪ anchors`；**`readFrom=prompt` 时降级为软提示**（`soft` 标记：不阻断 validate，只在门里显示「草稿提示」） | `「大观园花径柳堤·短竹丛」不在场景卡的空间物/锚点里——场景图不会有它，人站上去每镜都要现编` |
| **G2 漏项** ✅软门 | `novel-art`（门 `space-terms`，需 `--outline`） | 大纲场景文本里出现的空间名词（`SPACE_NOUNS` 词表，如草坡/竹丛/石阶）在场景卡全篇（name/summary/anchors/space/prompt/sheet）都找不到 → 提示。**只做确定性词表扫描，宁少不误报**；分镜侧的剧本词扫描未做（P2） | `「S01」剧本用了「草坡」，场景卡没有——场景图不会长出来` |
| **G3 站位↔分镜** ✅软门 | `novel-storyboard`（第 19 道门 `space-consistency`） | ① 已启用：本场首拍同框的人物集合 == 站位 `places[present && enterAt<=首拍]`（首拍 = 覆盖该拍的 cut）；③ 已启用：`spaceRef.sceneId` 与该场一致、`spaceRef.actors` 与 `cuts[].characters` 一致；② **只提供 `worldSideToScreen()` 纯函数（18 例单测），门内暂不启用**——左右投影要等 `camera.yaw` 在存量项目里补齐（P2） | `E01-01 的 actors 只有 C01，但站位把 C04 排成 enterAt=1 开场就在` |

> 门的开关沿用各 skill 的 `gates.json` 约定；新增门默认**开**，但 `readFrom: prompt` 的降级规则保证老项目不会被卡死。

---

## 4. 分阶段实施

### P0 · 数据与门（1.5 人日，可独立上线）

| 任务 | 改动 | 验收 |
|---|---|---|
| **P0.1** ✅ | `skills/novel-art/references/schema.md`、`scripts/novel-art.mjs`（规范 + `--space` 校验）、`scripts/plan.mjs`（画布卡加 `space` 只读展示） | 老 art.json 缺 `space` → 只是 warning；新写的必须有 `camera.yaw` 与 `items` |
| **P0.2** ✅ | `novel-art` 的 scene-pass 模板 + `selftest` 夹具 | 同一 `space` 两次生成 → 提示词方位句一致；改 `space` 后提示词随之变 |
| **P0.3** ✅ | `scripts/novel-staging.mjs`（seed 预填 `enterAt: null`、`place-valid` 门校验 1..拍数）、报告/画布卡 | 给了 `--script` 时，`enterAt` 与「第几拍首次出现」对不上 → 门红 |
| **P0.4** ✅ | `scripts/novel-staging.mjs` `locationProblems`（新增 `space-items` gate） | 本项目：`短竹丛` 立刻红；`readFrom=prompt` 时为 warning |
| **P0.5** ✅（软门） | `scripts/novel-art.mjs` `validateArt`（新增 `space-terms` gate，扫 outline/script） | 本项目：`草坡` 立刻红 |
| **P0.6** ⏳ 待做（需要画布场景图版本号） | `staging.json` 写 `sceneImageRev`；画布卡 meta 记 `sceneImageRev` | 换图后站位卡标 stale |

**回滚**：P0 全是新增字段与门；删字段声明即回到今天。门可用 `gates.json` 单独关。

### P1 · 分镜接入（1.0 人日）

| 任务 | 改动 | 验收 |
|---|---|---|
| **P1.1** ✅ | `skills/novel-storyboard/scripts/novel-storyboard.mjs`（`loadCtx` 加 `staging`）、`SKILL.md` Step 2 | 不传 = 老行为（门跳过并注明） |
| **P1.2** ✅（结构校验；plan/画布展示待做） | `references/schema.md`、`scripts/plan.mjs`、storyboard 校验器 | 段卡多一个只读结构；`blocking` 文本仍必填 |
| **P1.3** ✅（软门，19 道） | `scripts/novel-storyboard.mjs` `gateReport`/`validateStoryboard` | 本项目：`E01-01` 的「C04 enterAt=1」冲突立刻红 |
| **P1.4** ✅（纯函数 + 18 例单测；门内投影待启用） | 同文件纯函数 `projectSide(yaw, worldSide)` + 单测（8 方位 × 4 yaw） | 左右反了会红；`yaw` 缺失只 warning |
| **P1.5** ✅ | `skills/*/scripts/plan.mjs` 写 `depends_on`（场景卡 → 站位 → 段卡） | 改场景卡 → 站位卡 stale；改站位 → 段卡 stale |

### P2 · 生成侧（1.0 人日）

| 任务 | 改动 | 验收 |
|---|---|---|
| P2.1 关键帧提示词拼装 | `lib/index.js` cut-image：`frame` 文本 + `space` 的文本版平面（「镜头在路南端朝北，人在路西侧」） | 同一个 `frame`，有无 `space` 生成的提示词不同；不改变现有 `refSpec` 语义参考 |
| P2.2 H3 视频提示词 spatial line | `skills/novel-storyboard` 的 h3 模板 + `h3-prompt.md`（可选段） | 段 prompt 里出现一句空间关系，且不破坏六段式契约 |
| P2.3 白模/机位通道（可选） | 复用 `blockout` 能力，把 `space` 渲染成机位图/白模当 `ref_nodes`/`ref_video_nodes` | 只做 PoC，不进门 |

---

## 5. 与已落地工作的关系

| 已有能力 | 本计划怎么用 |
|---|---|
| C 方案（帧独立节点 + `meta.refSpec`） | 不变；`refSpec` 的「场景」参考继续取 `values.image`（场景图） |
| 帧卡重抽按 `refSpec` 重新解析 | 场景图换版后重抽自动吃新图——**已实现**，无需改动 |
| 指针同步（`cuts[i].picture`） | 不变 |
| 引用方言（`nodeId#data.…` / `kf-…`） | G3 若要把站位卡当证据，可用 `station:…` 的 entityId 引用 |

---

## 6. 迁移（本项目 session `ada3f5ad`）

1. `space` 回填：从现有 `staging.locations[].items` + 场景卡 `anchors` **反推** `space.items`（保留 plan 坐标），`camera.yaw` 由主视角句人工确认（S01 建议 `yaw=0` 朝北）；
2. `enterAt` 回填：按剧本第几拍首次出现自动填（C01→1、C04→3），人工核对；
3. 跑 G1/G2/G3 → 期望红 3 条：`短竹丛`（编项）、`草坡`（漏项）、`E01-01 C04`（进出场）；
4. 决策题：`短竹丛` 是「删掉（坠儿改站在路边）」还是「补进美术（加一个短竹丛锚点 + 重出 S01 场景图）」——**拍板项 S8**；
5. 场景图若要重出，走已有的 `生成场景图`（art 卡 generate），之后重跑站位 + 分镜（依赖边会标 stale）。

---

## 7. 风险与回滚

| 风险 | 说明 | 缓解 |
|---|---|---|
| 门太严卡住老项目 | 老 art.json 没有 `space` | 缺 `space` = warning 不红；`readFrom=prompt` 的编项降级为 warning |
| `camera.yaw` 是猜的 | 主视角句没写朝向 | `space.camera` 缺失时 G3 只 warning；补朝向是人工一步 |
| 双份 items（art 与 staging 各一份） | 谁真？ | 约定 `staging` 是**实测**（有图时），`art` 是**意图**；`sceneImageRev` 不一致时 staging 标 stale |
| 场景图重出成本 | 每张 ~30s（quality） | P0 不强制重出；只标 stale，等下次真需要时再出 |
| 与已拍板的 C 方案冲突 | 无 | 本计划只加字段/门，不动帧节点形态 |

**回滚矩阵**：P0 删 `space`/`enterAt` 字段与两道门 → 回到今天；P1 去掉 `--staging` → 分镜行为与今天完全一致；P2 去掉注入 → 生成回归纯 `frame`。

---

## 8. 验收标准

| # | 标准 | 判定 |
|---|---|---|
| AC-S1 | `space.items` 与 `anchors` 并集一致；`camera.yaw` ∈ {0,90,180,270} | art `validate` |
| AC-S2 | 场景图提示词由 `space` 派生：改 `plan` → 提示词方位句同步变化 | selftest 夹具对比 |
| AC-S3 | 编项门：items 里出现不在 `space/anchors` 的名字 → 红（`readFrom=prompt` 时黄） | 本项目 `短竹丛` 用例 |
| AC-S4 | 漏项门：剧本/分镜空间词在场景卡缺失 → 红 | 本项目 `草坡` 用例 |
| AC-S5 | `enterAt` 与剧本首次出现拍一致 | `E01-S01`：C04 = 3 |
| AC-S6 | G3：首段 `spaceRef.actors` 与站位 `enterAt<=首拍` 集合一致 | 本项目 `E01-01` 用例 |
| AC-S7 | world→screen 投影单测（8 方位 × 4 yaw = 32 例） | 纯函数单测 |
| AC-S8 | 画布依赖边：改场景卡 meta → 站位/段卡标 stale | `canvas_get` 断言 |
| AC-S9 | 老项目回归：无 `space` 时三套门全部不红（只 warning） | 用 `tmp/demo/渡口` 跑一遍 |

---

## 9. 不做什么

- **不**改分镜帧的节点形态（C 方案已拍板）；
- **不**让站位去写场景图（方向不变，回环靠人）；
- **不**在 P0/P1 阶段动生成提示词（避免一次改太多，回归面失控）；
- **不**做「自动从图里重建平面」的新算法（认图 + 透视推算沿用 staging 现有实现）；
- **不**给每个 item 建画布节点（站位卡内 `items` 仍是只读列表）。

---

## 10. 待拍板

| # | 选项 | 建议 |
|---|---|---|
| **S8** | `短竹丛` 怎么处理：**删掉**（坠儿改站在「冰裂纹卵石路」东侧）/ **补进美术**（加锚点 + 重出 S01 场景图） | 先**删掉**（成本最低，且不改变已出的东西）；若后续剧情确实需要，再补美术 |
| **S9** | `space` 的 `camera` 用**单主视角**（一场景一个）还是**多机位表**（正/反/俯） | 单主视角 + `yaw`；反打镜头由分镜自己写 `spaceRef`，不进场景卡 |
| **S10** | G3 严格度：硬门 / 软门（只 warning）起步 | 先**软门**跑一个项目，稳了再转硬门 |
| **S11** | 本批范围：只做 P0 / P0+P1 / 全做 | **P0+P1**（数据与门先跑通，生成侧 P2 单独一批） |

拍板后按 §4 顺序施工；P0.4 / P0.5 落地当天就能在本项目上报出「短竹丛」「草坡」两条真问题，这是本计划最想先拿到的那条证据。

## 11. 施工记录

| 时间 | 内容 |
|---|---|
| 2026-12-02 | **P0.1–P0.5 完成**：`novel-art` 新增 `space` 规格与三道门（space / space-terms 软门 / 11→12 门）、`sceneFields()` 加只读 `space`；`novel-staging` 新增 `enterAt`（seed + 形状门 + 对账剧本）与编项门 `space-items`（按图硬、按提示词软），门 8→10；`novel-storyboard` 接受 `--staging`，新增第 19 道软门 `space-consistency` 与 `worldSideToScreen()`，`spaceRef` 结构校验 |
| 2026-12-02 | 测试：`novel-art` 166 项、`novel-staging` 171 项、`novel-storyboard` 409 项自测全绿；`skill-check` 三份 0 blocker；`smoke-canvas-projections` / `smoke-skill-gates` / `preview-canvas --assert` 等回归通过 |
| 2026-12-02 | 本项目实测：`novel-art checkup --outline` 报 S01「草坡」；`novel-storyboard checkup --staging` 报 `E01-01` 站位说 C01+C04、分镜只有 C01（第 3 拍才该进） |
| 2026-12-02 | 追加两处实现细节：① `checkup` 现在会打印 **ok 但带 detail** 的门（⚠），否则软门等于隐形；② `firstBeatOfScene` 支持「名不带姓」（剧本写「宝钗」、cast 写「薛宝钗」），否则所有人都被误判成第 2 拍才出现 |
| 2026-12-02 | **通用能力追加**：`novel-art.mjs space-sentence <yaw>`（任何项目拿到视角句）；`scripts/check-space-consistency.mjs`（项目无关端到端自检，`npm run space:check`），只把「空间相关」的失败算硬错误，软提示单列 |
| 2026-12-02 | **示例数据重建（本画布）**：给 S01 补第 5 个锚点「草坡」（剧本/分镜用到了，美术原来漏画）并把英文名写进提示词；4 个场景都写 `space`（yaw 0 + 尺度参照 + items 取自该地点的认图清单）；站位删掉编出来的「短竹丛」，坠儿改站「冰裂纹卵石路」东侧、`enterAt=3`；重新投影 ③ 场景卡 / ⑤ 站位。`space:check` 硬错误 0 |
| 2026-12-02 | **P1.5 落地**：`canvas_apply` 的 `depends_on` 解析新增 entityId 优先；`novel-staging` 的站位卡按标题依赖场景卡、`novel-storyboard` 的段卡按标题依赖本场站位卡——本项目已形成 `③ S01 → ⑤ EP01-S1 站位 → ⑥ E01-01 分镜段` 三级链（标题是两边唯一共享坐标；entityId 解析要下次重启才生效，故先用标题） |
| 2026-12-02 | **示例分镜吃到 space**：12 段补 `spaceRef`（场景主视角 yaw + 段内所有人 + 相对主视角的画面侧/景深），`novel-storyboard` 的 plan 新增只读 `spaceRef` 字段并投影到段卡；S02–S04 的 `alt` 全部对齐到提示词原文（22 条改写） |
| 2026-12-02 | **P2.1 生成注入**：cut-image 端点把场景卡 `space` 投影成一句英文空间提示（视角句 + 每个 item 的画面侧/景深），拼进**生成用**提示词（节点 `params.prompt` = frame + hint，重抽跟着走；作者写的 `cut.frame` 仍留在 storyboard.json，另存 `meta.promptFrame` / `meta.spaceHint`）。`smoke-keyframe-route` 40 项断言覆盖 |
| 2026-12-02 | **门 ② 启用（软）**：`expectedActorSide(space, item, worldSide, yaw)` 纯函数；`space-consistency` 现在会核对 `spaceRef.actors[].screenSide` 是否能由「站位 + 场景卡 space + yaw」算出来，不一致点名 |
| 2026-12-02 | **P0.6 场景图换版**：`staging.locations[].sceneImageRev` + art `image.rev`；`space:check` 两边都有且不等 → 软提示「站位是按旧图认的」。示例暂无场景图（null） |
| 2026-12-02 | **blocking 按 spaceRef 重写**：12 段改成「谁在画面左/中/右、近/中/远景、站/坐、朝哪、在哪个物品旁」，与 `spaceRef` 同源；镜头级反打仍由 cuts 的 `composition/cameraPosition` 表达（段级 blocking 只描述主视角下的人物关系） |
| 2026-12-02 | **4 个锚点补空间位置**：S02 六角攒尖亭顶 / 碎倒影、S03 四扇槅子 / 美人靠围栏（不可站的不许站）；软提示只剩 S03「露明梁架」（梁架本来就不能站） |
| 2026-12-02 | **P2.2 空间锁句**：由场景卡 `space`（yaw + items 的侧别/景深）派生英文 `spaceLine`，逐字插进 H3 提示词的 `integrated_multimodal_description` 之后（不动对齐行与 [Shot k] 切点）；段卡新增只读 `spaceLine` 字段；新增第 20 道软门 `space-lock`（写了就必须逐字进 H3）。12 段全部写入，H3 结构/语言/台词三道硬门仍绿 |
| 2026-12-02 | 顺带修：S01 提示词里「柳枝 ahead」「草坡 far right」与 `space.plan`（左/左）矛盾，改成与 plan 一致的方位；`space:check` 纳入 `space-lock` |
| 2026-12-02 | **EP01-S01 重建（按用户指定范围）**：改写 10 句台词（每句长度 ≤ 原句，切点与时长不变）→ 逐条同步分镜 H3 的 `<d>` 块（旧句匹配替换）→ ④ 剧本 / ⑥ 分镜 重新投影。S01 的 25 拍仍被恰好一次连续认领，`h3-dialogue` 逐字门绿；站位（enterAt）与 blocking/spaceRef/spaceLine 在前几轮已按新数据重建 |
| 待做 | **EP01-S04 及 EP02–EP06**：分镜未重建（S04 整场无分镜、EP01 时长 78s/120s 两条门就是它造成的）；S03 露明梁架软提示（梁架不可站，设计上允许） |

