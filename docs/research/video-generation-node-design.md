# 调研与方案：视频生成应该由谁负责、视频节点怎么放

> 日期：2026-12-01 ｜ 状态：方案研究（待拍板）
> 关联：`docs/entity-template-theme.md`、`skills/novel-storyboard`、`docs/video-shape-contract.md`、`docs/shot-chain-continuity.md`
> 背景：分镜段已经能出 cut 图，但 skill/画布都没有“视频生成”这一层；当前 E01-01 是临时手工拆段 + 拼接，节点之间没有正式关系。

---

## 0. 已拍板（2026-12-01）

| # | 决策 |
|---|---|
| 1 | 新增编排 skill：**`novel-video`** |
| 2 | 视频节点独立分组：**`⑦ 视频`** |
| 3 | 拆 chunk **只按 cut 边界**，不切单个 cut 内部 |
| 4 | 视频档位受**项目配置**控制：项目 `mode` 优先；未配置时默认 **balanced**；单次显式覆盖仍可支持 |
| 5 | 同一 chunk **覆盖当前 clip**；失败/重试的旧版本保留为历史（回收站/历史版本），不并行多个当前节点 |
| 6 | 现有 E01-01 A/B/final **作废重出**，不认领 |

> 以上为定稿；下面保留方案研究过程，开发按本表执行。

## 1. 结论先行

推荐：

1. **不新增节点 kind**。视频继续用已有的 `video` 节点。
2. **不把视频塞进分镜段 entity 的 data/media**。分镜段是“怎么拍”的前置数据；视频是独立产物。
3. **新增一个编排 skill：`novel-video`**（名字可再定），负责“分镜段 → 可生成 chunk → 视频节点 → 拼接/报告”。
4. **`novel-storyboard` 不生成视频**。它继续只交付段、cut、分镜图、H3 提示词。
5. 视频节点用 **meta 关联回分镜段**，不依赖 storyboard.json 里存 `videoNodeId`。
6. 画布新增分组 `⑦ 视频`（片段 + 成片），不新增节点类型。

一句话：

> **storyboard 管“怎么拍”，novel-video 管“怎么渲”，video 节点存“渲出来的东西”。**

---

## 2. 现状事实

### 2.1 分镜 skill 的能力边界

`novel-storyboard` 的 README 明确写：

> **本 skill 不出图**，交付的是提示词和挂图清单。

它产出：

- `episodes[].segments[]`
- `cuts[]`
- `cut.frame`（分镜图提示词）
- `cut.picture`（画布侧补的分镜图）
- `segment.h3Prompt`
- `segment.blocking / soundscape / music`
- `segment.duration`

没有：

- 视频生成
- chunk 拆分
- 视频节点
- 拼接
- 视频自检/重试

### 2.2 插件已有的视频能力

已有：

- `comfy_generate_video(type=r2v|i2v)`
- `ref_nodes` 参考图
- `continuity_from` 链式续接
- `video_refine`
- `video_concat`
- `canvas_record_check`
- 视频 kind + 视频节点卡片/门禁

缺的是：

- 从分镜段到生成参数的编排
- 15s 段落超过单段上限时的拆段规则
- 视频节点和分镜段的正式关联
- 视频产物在画布上的分组/状态/报告

### 2.3 当前临时产物

E01-01 实际是：

- `E01-01A 0-10s 片段`
- `E01-01B 10-15s 片段`
- `E01-01 分镜段 成片`

三个独立 video 节点，和 `E01-01 分镜段` 之间没有 meta 关联，也没有正式的拆分记录。

这是“能跑”，不是“架构”。

---

## 3. 核心问题

1. 视频生成属于 skill 还是插件？
2. 视频节点和分镜段是什么关系？
3. 15s 分镜段超过 H3 单段上限时怎么拆？
4. 拆出来的 chunk 如何保 prompt/图片/时间轴对齐？
5. 视频节点放哪个分组、怎么命名、怎么在分镜卡上显示？
6. 自检、审批、重试、拼接由谁负责？
7. 分镜 skill 要不要直接长出视频能力？

---

## 4. 节点放置方案

### 方案 A：视频塞进分镜段 entity

```jsonc
segment.data.video = "canvas/.../E01-01.mp4"
```

优点：

- 一个 segment 一张卡，概念简单；
- 列表可直接显示视频封面。

问题：

- video 节点的通用能力失效：生成、重渲、补帧、超分、拼接、审批都按 `kind=video`；
- 一个 segment 可能有多个 chunk、多个 take、多个版本，单字段放不下；
- 分镜段变成“数据 + 产物”混合体；
- `video_concat` 无法直接引用 entity 里的视频。

### 方案 B：独立 video 节点 + meta 关联（推荐）

```jsonc
{
  "kind": "video",
  "title": "E01-01-1 片段",
  "media": "canvas/.../e01-01-1.mp4",
  "params": {
    "length": 243,
    "meta": {
      "role": "video-clip",
      "segmentKey": "storyboard:episodes[0].segments[0]",
      "segmentId": "E01-01",
      "chunkIndex": 0,
      "chunkStart": 0,
      "chunkSeconds": 10.125
    }
  }
}
```

优点：

- 复用现有 video 节点全部能力；
- 多 chunk / 多 take / 多版本自然表达；
- `video_concat` 直接按节点拼接；
- 分镜段卡可以读 meta 汇总状态。

问题：

- 需要约定 meta 字段；
- 分镜段和视频节点是软关联，删除/重渲要同步。

### 方案 C：新增 shot/clip 子节点

```
segment entity
  ├─ clip entity
  │    └─ video node
  └─ clip entity
```

优点：

- 层级清晰；
- 每个 chunk 可独立审批。

问题：

- 需要子节点/依赖图/树形画布；
- 当前画布是平铺节点，没有父子容器；
- 容易和已有 entity/video 的职责重叠。

### 结论

选 **B**。

- 不新增 kind；
- clip/final 都是 `video`；
- 用 `meta.role` 区分 `video-clip` / `video-segment-final` / `video-episode-final`；
- 用 `meta.segmentKey` 关联分镜段。

---

## 5. Skill 放置方案

### 方案 A：扩展 novel-storyboard

让分镜 skill 直接出视频。

问题：

- 违背现有边界：storyboard 是 prep，不出图也不出视频；
- 视频生成需要拆段、重试、自检、拼接、审批，和分镜的结构校验是两种生命周期；
- 分镜 plan 会依赖 ComfyUI/生成工具，失去纯确定性；
- 一个 skill 同时负责“写分镜”和“渲视频”，回归面过大。

### 方案 B：新增 novel-video（推荐）

职责：

```
读 storyboard.json
  → 生成 render-plan.json
  → 按 H3 上限拆 chunk
  → 重写每个 chunk 的 H3 prompt / 参考图
  → 调 comfy_generate_video
  → 写 video 节点
  → 逐段自检
  → 拼接 segment / episode
  → 出 video-report
```

`novel-storyboard` 仍然只产出分镜。

### 方案 C：插件加“从 segment 生成视频”按钮

只做快捷动作，不做完整编排。

适合作为 B 的 UI 快捷入口，但不能替代 skill：

- 拆段规则、prompt 重写、重试、报告都需要编排层；
- 插件不应知道 `cuts` / `Picture N` / `beat` 这些业务语义。

### 结论

选 **B + C 作为入口**：

- `novel-video` 负责正式编排；
- 分镜段卡上可以有“生成视频”按钮，点击后仍调用 `novel-video` 的 action，而不是插件自己拆段。

---

## 6. 推荐架构

```
novel-storyboard（prep）
  storyboard.json
  cuts[].frame / cuts[].picture
  segment.h3Prompt / duration
        │
        ▼
novel-video（orchestration）
  video-plan.json
  chunks[]
  chunk prompt / refs / length
        │
        ▼
plugin capabilities
  comfy_generate_video
  canvas_record_check
  video_concat
        │
        ▼
canvas
  ⑥ 分镜：segment entity
  ⑦ 视频：video clip nodes + final nodes
```

---

## 7. 数据模型

### 7.1 分镜段保持干净

```jsonc
{
  "id": "E01-01",
  "duration": 15,
  "cuts": [
    { "index": 0, "seconds": 3, "picture": "...", "frame": "..." }
  ],
  "h3Prompt": "...",
  "blocking": "...",
  "soundscape": "...",
  "music": "..."
}
```

不写 `videoNodeId`。

### 7.2 video-plan.json

```jsonc
{
  "schemaVersion": 1,
  "source": "storyboard",
  "segments": [
    {
      "segmentKey": "storyboard:episodes[0].segments[0]",
      "segmentId": "E01-01",
      "duration": 15,
      "chunks": [
        {
          "id": "E01-01-1",
          "start": 0,
          "seconds": 10.125,
          "length": 243,
          "cutIndexes": [0, 1, 2],
          "pictureRefs": ["...cut0.png", "...cut1.png", "...cut2.png"],
          "prompt": "重写后的 H3 prompt"
        },
        {
          "id": "E01-01-2",
          "start": 10,
          "seconds": 5.17,
          "length": 124,
          "cutIndexes": [3],
          "pictureRefs": ["...cut3.png"],
          "prompt": "重写后的 H3 prompt"
        }
      ]
    }
  ]
}
```

### 7.3 video 节点 meta

```jsonc
{
  "role": "video-clip",
  "segmentKey": "storyboard:episodes[0].segments[0]",
  "segmentId": "E01-01",
  "planId": "E01-01-1",
  "chunkIndex": 0,
  "chunkStart": 0,
  "chunkLength": 243,
  "tier": "fast",
  "sourcePlan": "video-plan.json"
}
```

最终拼接节点：

```jsonc
{
  "role": "video-segment-final",
  "segmentId": "E01-01",
  "sourceNodeIds": ["<clip1>", "<clip2>"]
}
```

集成片：

```jsonc
{
  "role": "video-episode-final",
  "episode": 1,
  "sourceNodeIds": ["<segment-final-1>", "..."]
}
```

---

## 8. 生成流程

### Step 1 读分镜

- 读 `storyboard.json`；
- 逐个 segment；
- 取 `cuts[].picture`、`h3Prompt`、`duration`。

### Step 2 拆 chunk

约束：

```
length = 5 + 17k
fast ≤ 310 帧
quality ≤ 288 帧（部分实现 277 帧网格）
```

优先按 cut 边界拆：

- 每个 chunk 至少 1 个 cut；
- chunk 不超过上限；
- 不把同一个 cut 拆成两半（除非 cut 本身超上限）。

E01-01：

```
3 + 3 + 4 = 10s → 243 帧
5s → 124 帧
```

### Step 3 重写 H3 prompt

不能把完整 15s prompt 直接给 10s chunk。

每个 chunk 必须：

- 只保留本 chunk 的 `[Shot k]`；
- 对齐行只列本 chunk 的 `<Picture N>`；
- 时间戳减去 chunk 起点；
- 环境声/音乐可裁剪或保留；
- `Picture N` 指向本 chunk 的 cut 图。

### Step 4 生成

```js
comfy_generate_video({
  type: 'r2v',
  // tier：项目配置 mode > 默认 balanced；本次显式覆盖优先
  tier,
  prompt: chunk.prompt,
  ref_nodes: chunk.pictureRefs,
  length: chunk.length,
  title: `${chunk.id} 片段`,
  group: '⑦ 视频',
  shot_id: chunk.id
})
```

- 每个 chunk 独立生成；
- 产物写 canvas；
- meta 打 segmentKey / chunkIndex。

### Step 5 自检

每个 clip：

- `extract_frame` 首/中/末；
- 人看：人物、构图、动作、字幕、音频；
- `canvas_record_check(pass)`。

未过：

- 改 prompt / 换 cut 图 / 重渲本 chunk；
- 不要直接拼。

### Step 6 拼接

- 段内 chunk 硬切拼成 `E01-01 成片`；
- 集内段成片拼成 `E01 成片`；
- `video_concat` 只做硬切；转场镜另生成。

### Step 7 报告

`novel-video` 出：

- `video-plan.json`
- `video-report.md/html`
- 每段 chunk 表、时长、参考图、状态、失败原因。

---

## 9. 画布分组与命名

新增：

```
⑦ 视频
  E01-01-1 片段
  E01-01-2 片段
  E01-01 成片
  E01-02-1 片段
  ...
  E01 集 成片
```

分镜段卡：

- 显示 `2/2 段已生成` 或 `成片已生成`；
- 可折叠显示关联视频；
- 不把视频放进 segment data。

视频列表卡：

- 封面取视频首帧；
- 副标题：`10.1s · 243 帧 · E01-01-1`；
- final 卡：`15.3s · 2 chunks`。

---

## 10. 门禁与审批

- 分镜批准是视频生成前置；
- 每个 clip 必须 `canvas_record_check(pass)`；
- `canvas_approve(target='clips')` 人工批准后才允许 `video_concat`；
- 段成片/集成片各自可再批准；
- 重渲 chunk 会使其批准失效。

---

## 11. 现有 E01-01 的处理

当前 A/B/final 是临时节点，已决定**作废重出**：

- 现有 `E01-01A 0-10s 片段`、`E01-01B 10-15s 片段`、`E01-01 分镜段 成片` 移入回收站/标记作废；
- 新 `novel-video` 生成 `video-plan.json`；
- 按新 plan 重新生成 chunk、自检、拼接；
- 新节点按 `⑦ 视频` 命名，不在旧节点上补 meta。

---

## 12. 方案对比

| 维度 | A 塞进 entity | B 独立 video + meta | C 子节点 |
|---|---|---|---|
| 复用 video 能力 | 差 | 好 | 中 |
| 多 chunk/多 take | 差 | 好 | 好 |
| 拼接 | 差 | 好 | 中 |
| 画布复杂度 | 低 | 中 | 高 |
| 现有架构改动 | 小 | 小 | 大 |
| 推荐 | 否 | **是** | 否 |

| 能力归属 | storyboard 扩展 | novel-video | 插件按钮 |
|---|---|---|---|
| 拆段/重写 prompt | 差 | 好 | 差 |
| 重试/自检/报告 | 差 | 好 | 差 |
| 复用生成能力 | 中 | 好 | 好 |
| 推荐 | 否 | **是** | 入口 |

---

## 13. 已拍板

1. 新 skill：`novel-video`。
2. 分组：独立 `⑦ 视频`。
3. 拆段：只按 cut 边界。
4. 档位：项目配置优先；未配置默认 `balanced`。
5. 重渲：覆盖当前 clip；失败/重试旧版本进历史，不并行多个当前节点。
6. final 节点仍按现有视频批准门：clip 自检 + 人工批准后才能 `video_concat`。
7. 现有 E01-01 A/B/final：作废重出。

---

## 14. 开发计划（建议）

| 阶段 | 内容 |
|---|---|
| V0 | 定契约：video-plan schema、video meta、分组/命名 |
| V1 | `novel-video plan`：拆 chunk、重写 prompt、生成 video-plan + 报告 |
| V2 | 生成执行：逐 chunk 调 comfy_generate_video、写 video 节点、meta |
| V3 | 自检/重试：clip 抽帧 + record_check + 失败梯度 |
| V4 | 拼接：段 final、集 final、video_concat + 批准 |
| V5 | 分镜主题显示：segment 卡关联视频/状态 |
| V6 | 迁移 E01-01，补回归 |
