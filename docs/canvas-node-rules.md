# 画布节点规则（v1.25）

> 日期：2026-11-30 ｜ 对应提交：`00fa73c`（form→record）、`6058545`（六 skill 迁移）
> 目的：把「节点类型 / 依赖 / 合并 / 产物归属」拆成四套互不混用的规则。
> 一句话：**kind 说明存什么，fields 说明能改什么，dependsOn 说明消费谁，source 说明从哪同步。**

---

## 0. 四条总原则

1. **一个节点 = 一个审阅单元，不是一条数据记录。** 人一次要看/要改/要批准的最小单位，才建一个节点。
2. **kind 只表达「存什么」。** `form` 是编辑态，不是 kind；`editor` / `layout` 是展示层参数。
3. **四套关系分开**：
   - **类型**：这个节点是文本 / 记录 / 媒体 / 页面；
   - **数据坐标**（`source`）：节点的值从哪份 JSON 同步；
   - **依赖**（`dependsOn`）：这个节点消费了谁；
   - **归属**（attachment）：这个产物属于哪个节点。
4. **产物有唯一 owner。** 生成图应写回 owner 节点的 media 字段，而不是新建一个「同类兄弟节点」。

---

## 1. 节点类型（kind）

| kind | 存什么 | 编辑态 | 说明 |
|---|---|---|---|
| `text` | 单段正文 | `inline` | 简报、说明、审核意见；正文就是唯一字段 |
| `table` | 表格 | `inline` | 镜头表、汇总表；单元格编辑第二期 |
| `entity` | 结构化实体（fields + values + data） | `form` 编辑态 | 角色设定、场景卡、道具卡、分集梗概、场次卡、段卡 |
| `image` | 图片产物 | 只读 + 提示词 | 角色图、分镜图、参考图 |
| `video` | 视频产物 | 只读 + 提示词 | 片段、转场、成片 |
| `audio` | 音频产物 | 只读 + 提示词 | BGM、声线参考 |
| `page` | HTML 页面 | 只读 | 报告/评审页；旧 `report` 归一为 page |
| `stage` | 站位复合节点（兼容） | 专用 | 平面图 + 站位；新节点应迁到 `entity + role=staging + theme=novel-staging/stage` |
| `character` | 角色复合节点（兼容） | 专用 | 图组 + 分层；新节点应迁到 `entity + role=character + theme` |

**兼容别名**：

- `form` 不是 kind；只有 `params.editor = "form"`；
- 旧 `report` → 读入归一为 `page`。

**entity 的字段模型**：

```jsonc
{
  "kind": "entity",
  "params": {
    "editor": "form",              // form 只是编辑态
    "layout": "segment",           // default / segment / map / gallery
    "key": "storyboard:episodes[0].segments[0]",
    "source": { "dataset": "storyboard", "path": "episodes[0].segments[0]" },
    "fields": [{ "key": "h3Prompt", "type": "markdown", "path": "h3Prompt", "editable": true }],
    "values": { "h3Prompt": "…" },
    "base": { "h3Prompt": { "hash": "sha256:…", "rev": 7 } },
    "dirty": ["h3Prompt"]
  }
}
```

**记录卡的编辑语义**：默认预览态；点「编辑」进入表单，可连续改多个字段；点「保存」一次批量提交（只带改动字段），保存后回预览；「取消」丢弃草稿。

**字段类型**：`text` / `markdown` / `number` / `select` / `toggle` / `lines` / `list` / `media` / `mediaList` / `derived` / `json`。

- `list`：只读行渲染（切清单、锚点、状态变体）；
- `json`：数组/对象整体编辑（剧本 `flow`）；
- `media`：图片/视频槽（**当前只读渲染，尚未接生成回填**）。

---

## 2. 依赖关系存在哪里

### 2.1 唯一持久化位置

```
project.nodes[].params.dependsOn: string[]   // 上游节点的 id 列表
```

- `canvas_put({ nodes:[{ depends_on:[...] }] })` 写入；
- `canvas_apply` 的 plan 里 `dependsOn` 可以用 **key 或标题** 引用，投影时解析成节点 id；
- 只存**节点 id**，不存边对象、不存路径。

### 2.2 边是「读时派生」，不落盘

`lib/graph.js:deriveEdges()` 每次读取时从 `params` 推边：

```
dependsOn        → declared
ref_nodes        → ref
ref_video_nodes  → video-ref
first_frame_node → frame
last_frame_node  → frame
audio_ref_nodes  → audio-ref
prompt_node      → prompt
continuity_from  → continuity
sources          → concat
```

`project.json` 里**没有 `edges` 数组**。`canvas_get` 的上下游、`stale` 判定都是读时算的：

- `lib/graph.js:deriveEdges` 建边；
- `staleness()` 纯函数算失效，不落盘；
- 失效只标记，不删除媒体/参数/批准。

### 2.3 当前状态

- 六个 skill 的 plan **目前都没有写 `dependsOn`**（渡口 52 节点里 0 条依赖）。
- 图能力是通的，但还没被 plan 使用；下一步应在 plan 里声明「段卡依赖场景卡/角色卡」「报告依赖数据集」等。

### 2.4 不要混淆

| 关系 | 存在哪 | 回答的问题 |
|---|---|---|
| 数据坐标 | `params.source {dataset,path,fields}` | 这个节点的值从哪份 JSON 来 |
| 依赖 | `params.dependsOn` | 这个节点消费了谁 |
| 归属 | media 字段 / `params.assetId` | 这个产物属于谁 |
| 分组 | `node.group` | 展示在哪一栏 |

`source` 不是依赖：它只说明「同一份数据」；`dependsOn` 不是归属：它不把两个节点合成一个。

---

## 3. 什么情况下应该合并节点

合并 = **把多个信息放进同一个节点**；拆分 = **建多个节点**。判据按顺序：

1. **同一审阅单元？** 人是否会一次看/一次改/一次批准？是 → 合并。
2. **同一数据对象？** 同一集、同一场、同一段、同一角色、同一场景、同一道具 → 合并。
3. **派生内容只服务父级？** 切（cuts）、节拍、锚点、光照、状态变体、计数 → 作为父节点的只读字段/列表，**不拆节点**。
4. **同一份报告？** 一份报告 = 一个 `page` 节点；报告内部不再拆卡片。
5. **独立生成/独立版本？** 每次视频生成、每张图、每个片段是独立产物 → 默认独立 media 节点；**但如果它是某个 entity 的固有属性**（角色定妆图、场景空景图），应作为该 entity 的 media 字段（见 §4），而不是兄弟节点。
6. **不同阶段/不同批准？** 大纲、角色、美术、剧本、站位、分镜是不同 skill 阶段 → 不合并。
7. **聚合视图 vs 明细？** 镜头表/汇总表是聚合，独立 `table` 或 `page`；不要和单条卡合并。
8. **节点预算**：单画布 > 60 节点必须分组折叠；> 100 节点要提供聚合/搜索，但不靠随便合并解决。

### 合并/拆分示例

| 场景 | 决定 | 理由 |
|---|---|---|
| 一段 + 段内 2–4 个切 | 合并（cuts 是 list 字段） | 一次视频生成，切只服务这一段 |
| 一场剧本 + 它的节拍流 | 合并（flow 是 json 字段） | 一个场次审阅单元 |
| 一个角色 + 外貌/音色/提示词 | 合并（entity 字段） | 同一角色设定 |
| 一个角色 + 设定图 + 参考图集 | **两个节点**：cast 角色设定（内嵌设定图 media）+ character-refs 参考图集；设定图属于角色设定，参考图集独立 | 设定图的 prompt/media 同卡；参考图集有独立版本/锚点/确认 |
| 角色图作为独立资产/多版本 | 可独立 `image` 节点 + `assetId` | 需要单独入库/复用/重生成 |
| 一份分镜报告 | 独立 `page` | 只读聚合，整体交付 |
| 镜头表 | 独立 `table` | 聚合审阅，不能替代单段卡 |
| 大纲 vs 剧本 | 不合并 | 不同阶段、不同 skill、不同批准 |
| 站位平面图 + 站位文本 | 合并（stage / record+layout map） | 同一场站位 |

**谁决定合并**：skill 的 plan（它知道业务结构）；插件只按 plan 写节点，不替 skill 决定粒度。画布可以用「节点预算/折叠」否决过细的投影，但不能把业务上该分开的东西合成一张卡。

---

## 4. 产物归属规则（生成图写回哪个节点）

### 4.0 角色产物命名

- **设定图**：cast 的 `image.sheet` → 一张 16:9 版面，内嵌在角色设定卡；
- **参考图集**：character-refs 的 `asset.json` → 多视图/多版本资产，独立节点，分组 `② 角色参考图集`；
- **形象图**：cast 的 `image.prompt` → 单张人物图。

三者不互换，不再用「角色图」统称。

### 4.1 先分清两个 skill 的产物

| skill | 产物 | 本质 |
|---|---|---|
| `novel-characters` | `cast.json` + 角色设定报告 | **角色身份设定 + 设定图槽位**；`image.prompt`/`image.sheet` 是设定图产物指令，`images/<slug>-sheet.png` 存在时内嵌为 media 字段 |
| `character-refs` | `asset.json` + 一组 PNG + 报告 | **角色参考图集**；有 `front-full` 锚点、`face-front`/`side-full`/`back-full`/细节图，每张图有版本（重出只追加）、锚点确认、文字/画风指纹过期判定；layers 可在画布编辑并回写 asset.json |

所以「角色设定」和「参考图集」**不是同一个数据对象**：

- cast 记录的是「这个人是谁、怎么描述、出图提示词怎么写」；
- character-refs 记录的是「这个人的参考图集，每张图第几版、确认过没有、是否过期」。

**默认结论：两个节点**。除非只做「总览展示」，否则不要把两份数据压成一张卡。

### 4.2 一产物一 owner

> **每个产物有且只有一个 owner 节点；生成产物时写回 owner 的字段，不新建同类兄弟节点。**

- 角色文字设定的 owner = `cast` record；
- 角色参考图集的 owner = `character-refs` 资产节点（entity + `mediaList` 视图，或兼容的 `character` 复合节点）；
- 单张临时图（比如这次手工出的「定妆图」）的 owner = 它自己的 image 节点；它是**临时产物**，不是 character-refs 资产，也不应该写进 cast record。
- 生成工具应接受目标：`targetNodeId + fieldKey`；产物写回该节点的 `values[fieldKey]`（或 `params.assetId`），不产生兄弟节点。**已实现**：`comfy_generate_image_request` 默认**不建可见卡**——owner 按请求 id 的 `<角色>` 自动解析（`charrefs:<角色>` / 「<角色> 参考图集」，也可显式传 `target_node_id` / `field`），图写进 `mediaList`/`media`，本次渲染节点标辅助产物（不上画布）；**找不到 owner 也不建散图**（只给 warning，先 `plan --allow-empty` 建图集）。只有 `standalone: true`（临时单张图）才建独立可见 image 卡。

### 4.2 它和依赖、合并的关系

| 规则 | 是否同一件事 |
|---|---|
| 依赖（dependsOn） | ❌ 依赖是「消费谁」，不决定归属，也不合并节点 |
| 合并（§3） | ⚠️ 归属规则**间接**要求合并：一个 owner 只有一个卡；但合并还管派生字段、报告、阶段等 |
| 数据同步（source/fields） | ✅ 实现机制相同：都是「值写回某节点的字段」；区别是 media 字段没有 JSON 源路径 |
| 节点类型 | ❌ 不需要新增 kind；用 entity 的 media 字段 |

所以「生成图写回角色卡」的准确归类是：

> **L4 写回机制 + L5 产物归属规则**；
> 不是依赖规则，也不是「新建一个 kind」；
> 它是「一产物一 owner」原则在图片上的具体实现。

### 4.2b 媒体伺服规则（为什么外部路径会空白）

画布的媒体路由**只伺服 `canvas/<sid>/`**（`lib/index.js:safeRelative(path, CANVAS_DIR)`）。
因此 `canvas_apply` 投影 `media` / `mediaList` 字段时会：

1. 把工作区里的源文件拷进 `canvas/<sid>/`（内容/路径哈希命名）；
2. 把节点 `values` 里的路径改写成画布可伺服的 `canvas/<sid>/...`；
3. `asset.json` 仍保留原路径，作为脚本的真相源。

所以「参考图集节点只有文字、没有图」通常不是字段模型的问题，而是**节点值指向了工作区外部路径**（403）。投影时做附件落地即可。

### 4.3 目标形态：两个节点 + 一条身份关联

```jsonc
// 节点 A：cast 角色设定（novel-characters）
{
  "kind": "entity",
  "title": "沈知微 角色设定",
  "params": {
    "editor": "form",
    "fields": [
      { "key": "oneLiner", "type": "text", "path": "oneLiner", "editable": true },
      { "key": "image.prompt", "type": "markdown", "path": "image.prompt", "editable": true }
    ],
    "meta": { "character": "沈知微", "source_dataset": "cast" }
  }
}

// 节点 B：character-refs 参考图集（单独 plan / 单独脚本）
{
  "kind": "entity",
  "title": "沈知微 参考图集",
  "params": {
    "editor": "form",
    "layout": "gallery",
    "fields": [
      { "key": "front-full", "type": "media", "path": null, "editable": false },
      { "key": "face-front", "type": "media", "path": null, "editable": false },
      { "key": "side-full", "type": "media", "path": null, "editable": false }
    ],
    "values": {
      "front-full": "…/front-full.v2.png",
      "face-front": "…/face-front.v1.png"
    },
    "meta": { "character": "沈知微", "assetJson": "渡口/沈知微/asset.json", "assetId": "character:…" }
  }
}
```

两个节点通过 `meta.character`（以及可选的 `assetId`）关联，**不是** `dependsOn`；只有 character-refs 真的消费 cast 的文字/提示词时，才加一条 `dependsOn`。

生成链路应写回 **B**，不是 A：

```
character-refs gen <asset.json> → front-full.v2.png
  → 更新 B 的 values["front-full"] = 路径
  → 可选写回 asset.json 的 views["front-full"].current = 2
```

cast 卡的 `image.prompt` 只是给 character-refs 的输入；改它会让 B 的图过期（如果 B 依赖它），但不会把图塞回 A。

### 4.4 当前实现缺口

| 项 | 现状 | 缺口 |
|---|---|---|
| media 字段渲染 | ✅ 前端 `formMediaElement` 已支持 | — |
| media 字段投影 | ✅ 允许无 path；`canvas_apply` 会把源文件拷进 `canvas/<sid>/` 并改写值 | — |
| 生成工具目标 | `comfy_generate_image_request` ✅ 支持 `target_node_id + field (+ item)` 写回 owner（`lib/canvas-media.js`）；`comfy_generate_image` ❌ 仍只创建/更新 `image` 节点 | 单图入口（`comfy_generate_image`）与 `/canvas/node/<id>/generate` 需要同一套写回；`item` 的版本/确认字段由 skill 自己维护 |
| 角色参考图集节点 | ✅ plan 已实现（`character-refs/scripts/plan.mjs`，每份 asset.json → 1 个 entity + mediaList + 版本目录）；渡口还没有 asset.json，所以画布上暂无图集节点 | 跑 character-refs 出图后，对每份 asset.json 跑 plan + canvas_apply |
| asset 引用 | ⚠️ 有 `assetId` 元数据，但生成图未自动入库 | 归属与资产库的边界待定 |

**现在画布是「角色设定（含设定图槽位）+ 参考图集」两个节点**：设定图 prompt/media 同卡，参考图集版本/锚点独立；不再有「定妆图」第三张卡。

---

## 5. 当前实现的规则清单（代码事实）

| 规则 | 状态 | 位置 |
|---|---|---|
| kind 只表达内容 | ✅ | `lib/canvas-api.js:PUT_KINDS` |
| `form` 不是节点类型 | ✅ | 只是 `params.editor`；旧 kind=form 别名已移除 |
| 依赖持久化 | ✅ `params.dependsOn` | `canvas_put` / `canvas_apply` |
| 依赖边不落盘 | ✅ 读时派生 | `lib/graph.js:deriveEdges` |
| 失效不落盘 | ✅ 读时计算 | `lib/graph.js:staleness` |
| 字段级回写 | ✅ | `POST /canvas/node/<id>/fields` |
| 站位 data 回写 | ✅ | `POST /canvas/node`（stage） |
| 一份报告一个 page | ✅ | 六 skill plan |
| 派生内容不拆节点 | ✅ | cuts/anchors/lighting/flow 字段 |
| 媒体归属到 record | ❌ | 见 §4.4 |
| plan 声明依赖 | ❌ | 渡口 0 条 dependsOn |
| 结构编辑（增删段/切） | ❌ | 未实现 |
| 批准指纹绑定字段 | ❌ | 未实现 |

---

## 6. 判定流程（给写 plan 的人）

```
这个信息人会不会单独看/改/批准？
├─ 不会 → 并进父节点，做字段（cuts / anchors / counts）
└─ 会
   ├─ 它是一次独立生成/独立版本？ → 独立 media 节点（视频片段/独立图）
   │     └─ 但如果是某个 entity 的固有属性？ → 写进 entity 的 media 字段（归属优先）
   ├─ 它是一份只读聚合？ → 独立 page（报告）
   └─ 它是同一数据对象的另一组字段？ → 并进同一个 entity
```

**一句话收尾**：
> 节点类型回答「存什么」，`dependsOn` 回答「消费谁」，`source` 回答「从哪同步」，
> **产物归属回答「这个图/视频是谁的」——它是 record 的一个字段，不是一个新节点。**
