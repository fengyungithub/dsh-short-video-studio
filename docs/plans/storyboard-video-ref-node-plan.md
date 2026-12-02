# 分镜 ↔ 视频：媒体引用与节点形态方案

> 状态：**已拍板（2026-12-02，两轮共六项逐条确认）· 待实施** ｜ 日期：2026-12-02 ｜ 版本基线：v1.20.0（`lib/index.js` @ 2026-12-01 16:33）
> 取证样本：session `15ab2214-c7e0-4fce-8331-0e17896677ff`（工作区 `/Users/seiue/Workspace/hlm-test`，2026-12-01 21:21 → 22:20）
> 相关文档：[`../skills-pipeline-gap-analysis.md`](../skills-pipeline-gap-analysis.md)（B2 / #5）、[`../canvas-node-rules.md`](../canvas-node-rules.md)（§3 合并判据 / §4 产物归属）、[`../ui-node-spec.md`](../ui-node-spec.md)（card / generate / theme）
> 一句话：**引用要和产物用同一种话说**——分镜帧是文件、视频工具只认节点，于是中间被迫长出一层「包装节点」。这一层应该从工具端消掉，而不是靠 skill 教人手工包。
>
> ⚠️ **D2 已改判（2026-12-02 追加拍板）**：分镜帧改为独立 `image` 节点（id `kf-<段号>-<切序>`，版本/配方/版本切换复用现成机制），本表其余决策（D1/D3/D4/D5/D7–D10）不变。施工规格见 [`storyboard-keyframe-shape-plan.md`](./storyboard-keyframe-shape-plan.md)。

---

## 0. 结论速览

| # | 决策 | 内容 | 影响面 |
|---|---|---|---|
| D1 | **媒体引用统一方言** | `ref_nodes` / `first_frame_node` / `last_frame_node` / `audio_ref_nodes` / `ref_video_nodes` 除「画布节点 id / 资产 id」外，再接受**工作区文件路径**（含 `file:` 显式前缀）与 `nodeId#字段`、`nodeId#data.<路径>`、`nodeId#字段[i]` | 工具层，向后兼容 |
| D2 | **分镜帧归段卡，不建 image 节点**（✅ 已拍板） | 帧作为段卡的 `mediaList` 字段 `frames`（每切一项，带**完整**版本历史），`data.cuts[i].picture` 继续作为 JSON 真相源的「当前指针」 | storyboard plan + theme + cut-image 端点 |
| D3 | **视频片段仍是独立 `video` 节点**（✅ 已拍板） | 不塞进段卡的 media 字段 | 保持 concat / refine / interpolate / clips 批准全链不变 |
| D4 | **视图层合并、数据层分开**（✅ 已拍板） | 视频节点记 `segmentNodeId` + `dependsOn=[段卡]`；段卡记 `params.clips[]` 并在卡内渲染片段槽；列表卡用 `mediaCover` 显示首帧封面 | studio 视图 + 生成工具写回 |
| D5 | **生成工具自带 provenance** | 生成时可传 `owner_node` / `plan_id` / `chunk_index`，工具自己写回段卡 `clips[]` 与视频节点 `dependsOn`，**取消「生成完再 canvas_put 一次补 meta」** | 工具层 |
| D6 | **修提示词/注册表漂移**（✅ 已拍板：删掉） | `canvas_add_media` 确认无效，连同提示词里其它已下线工具名（`canvas_write_node` / `canvas_group_nodes` / `canvas_reorder` / `canvas_write_prompt`）一起删除；新增 `smoke-tool-registry` 断言「提示词点名的工具都已注册」 | 插件自检 |
| D7 | **提示词归媒体节点，不再单开文本节点** | `image` / `video` 节点自己的 `params.prompt` 是唯一真相源；`persist_prompt` 默认 false，只有调用方显式传 `prompt_node` 时才用文本节点 | 生成工具 + UI + 迁移 |
| D8 | **重生成 = 重放配方** | 生成时把完整输入存成 `params.recipe`，UI 的「抽卡 / 重生成」按 recipe + 新 prompt 重放，**不再手写一套残缺参数**（当前会丢 refs / 形状 / 镜号） | 生成工具 + `/canvas/node/<id>/generate` |
| D9 | **重渲是合并，不是整体替换** | 复用 `nodeId` 重渲时保留未重写的 params（`meta` / `dependsOn` / `shotId` / `selfCheck` / `versions`…），并按「一产物多版本」记 `versions[] + current` | 生成工具 |
| D10 | **媒体卡显示并编辑参考**（✅ 已拍板） | 详情里按槽位显示图片 / 首末帧 / 参考视频 / 参考音频 / 续接，可删可加；改动只写 `recipe`，**只影响下次抽卡**；卡片墙只给 `🔗N` 角标 | studio + 新端点 |

一句话版本：**一次视频生成 = 一次工具调用**（现在的样本镜头是 5 次，其中 2 次直接报错）；
**提示词属于产物节点本身**，不另开文本卡（D7，详见 §13）。
**参考（图片 / 音频 / 视频）作为「生成输入」在媒体卡上可见可编辑**（D10，详见 §14）。

---

## 1. 取证：session-15ab2214 里到底卡在哪

### 1.1 现场

| 事实 | 证据 |
|---|---|
| 该会话画布共 105 个节点：`entity 53 · image 44 · page 5 · text 2 · video 1` | `canvas/session-15ab2214-.../project.json` |
| 分镜 12 段卡、22 个切，只有第 1 段出了 2 张帧 | 同上：`⑥ 分镜` 组 14 节点 = 12 段卡 + 2 image |
| 段卡的帧存在 `params.data.cuts[i].picture`（工作区路径），**不是媒体字段、不是节点** | `E01-01` 段卡 `data.cuts[0].picture = "canvas/session-.../bd928012-..._00001_.png"` |
| 视频节点的 `ref_nodes` 指向两张临时 image 节点 | `585d2447…`：`ref_nodes: ["f492afee…", "2349cb94…"]` |
| 视频节点 `dependsOn: null`、`shotId: null`，段卡与片段之间**没有任何边** | 同上 |

### 1.2 生成一个镜头花了 5 次工具调用

第 10 轮（turn 10）的完整时序：

| step | 调用 | 结果 |
|---|---|---|
| 8 | `canvas_add_media(path="canvas/session-.../bd928012….png")` | ❌ `Error: unknown tool "canvas_add_media"`（`ToolNotFoundError`） |
| 8 | `canvas_add_media(path="canvas/session-.../f0dcfefd….png")` | ❌ 同上 |
| 9 | `canvas_put({nodes:[image "E01-01 f1 分镜图", image "E01-01 f2 分镜图"]})` | ✅ 建了 2 个 image 节点（路径已在 `canvas/<sid>/` 内，`stageMedia` 不复制，`lib/canvas-api.js:130`） |
| 11 | `comfy_generate_video({type:"r2v", ref_nodes:[两个新节点 id], …})` | ✅ 出片（1344×768 / 209f / 8.7s） |
| 17 | `canvas_put({nodeId:"585d2447…", meta:{role:"video-clip", segmentKey, segmentId, planId, chunkIndex, chunkStart, chunkLength}})` | ✅ 补关联元数据（`putNodeInProject` 是参数合并，`lib/index.js:4255`，没冲掉生成参数） |

**5 次调用里有 4 次纯粹是「把路径翻译成节点 / 把节点身份补回去」，只有 1 次在生成。**而且前 2 次直接报错（见 §1.4）。

### 1.3 成本换算

- 单段 2 切：3 次包装调用（2 失败 + 1 建节点）+ 1 次补 meta = 4 次冗余。
- 一集 12 段 → **48 次冗余调用**；30 集 → **1440 次**。
- 节点膨胀：按 2 切/段计，一集 24 个 frame image 节点，30 集 **720 个**——而画布规则本身要求「>60 节点必须折叠、>100 要聚合」（`docs/canvas-node-rules.md:132`）。
- 一集 22 个切里只出 2 张帧，已经产生 2 个多余节点——**比例是 1:1**。

### 1.4 附带发现：提示词与注册表不同步

- 系统提示词明确列了 `canvas_add_media(path, title?, group?, nodeId?, kind?, params?, copy?)`（`lib/index.js:12481`）。
- 但代码里没有它的注册（`grep "name: 'canvas_add_media'"` 无命中；`canvas-api.js:15` 的注释写着它已被 `canvas_put` 取代）。
- 实测（本会话 + 会话 15ab2214）都返回 `unknown tool`。
- ⇒ **agent 按文档调用一个不存在的工具，白烧 2 次调用后才自己找到 `canvas_put`**。这不是 skill 的问题，是提示词与注册表漂移。

### 1.5 为什么当时「只能」这么做

`comfy_generate_video` 的 `ref_nodes` 只走一条解析链：

```
ref_nodes[i] → isAssetRef?（character:/scene:/style:/clip:/voice:）      lib/assets.js:121
             → 画布节点 id → node.media 或 entity 的 media/mediaList 字段   lib/index.js:3926 pickRefMediaPath
             → 都没有 → null → throw ref-unresolved                          lib/index.js:4647
```

`data.cuts[0].picture` 是**字符串路径**：不是资产 id、不是节点 id，`pickRefMediaPath` 直接返回「节点不存在」。所以要么建节点，要么改工具。会话选了前者，因为当时没有后者。

> 订正一条旧结论：`docs/skills-pipeline-gap-analysis.md` #4 说「路径会被静默丢弃」。**当前代码已经会报硬错误**（`lib/index.js:4647-4656` 抛 `ref-unresolved: …（节点不存在）`）。也就是说问题从「静默出错」变成了「明确不可用」——仍然是断的，但至少不骗人。该文档这一条需要更新。

---

## 2. 根因

| # | 根因 | 表现 | 修在哪一层 |
|---|---|---|---|
| R1 | **引用口径比产物口径窄** | 产物（帧、抽帧锚点、脚本切图）天然是文件；引用只认节点/资产 | 工具（D1） |
| R2 | **分镜帧没有「可寻址的媒体身份」** | 帧只存在于 `data.cuts[i].picture`（一个字符串），既不是媒体字段也不是节点 ⇒ 任何按节点取媒体的能力都看不见它 | skill 数据模型（D2） |
| R3 | **skill 的产物契约与工具的参数契约之间缺一层翻译** | `novel-video` 的 `video-plan.json` 给的是 `pictureRefs`（路径，`skills/novel-video/scripts/plan.mjs:106`），视频工具要 node id；`novel-video/SKILL.md` 只写「物化成画布图片节点」，没写用哪个工具 | skill + 工具共同（D1/D2/D5） |

三者的关系：**R2 让帧「不存在于画布数据模型里」，R1 让工具「不认文件」，R3 让 agent 每次都要现场手写翻译。**只修 R1 就能让流程跑通；同时修 R2 才能让画布、依赖图、失效判定都认识到「这段视频用的是这两张帧」。

---

## 3. 需要先冻结的判据（来自既有文档）

讨论节点形态前，先把判据摆出来，避免变成口味之争（全部引自 `docs/canvas-node-rules.md`）：

1. **一个节点 = 一个审阅单元**，不是一条数据记录（§0.1）。
2. **派生内容只服务父级 → 做父节点的只读字段，不拆节点**（§3.3）：切、节拍、锚点属于此类。
3. **独立生成 / 独立版本 → 独立 media 节点**；但若是某个 entity 的固有属性 → 写进 entity 的 media 字段（§3.5）。
4. **产物有唯一 owner**（§4.2）：生成工具应接受 `targetNodeId + field`，不建同类兄弟节点。
5. **依赖 ≠ 归属 ≠ 合并**（§2.4）：`dependsOn` 只说明「消费了谁」，不把两个节点合成一个。
6. 节点预算：>60 折叠、>100 聚合（§3.8）。

下面每个决策都对照这几条来判。

---

## 4. 方案 A：媒体引用统一方言（D1）

### 4.1 语法

| 写法 | 语义 | 现状 |
|---|---|---|
| `character:luna` / `scene:bridge` / `clip:shot01` / `voice:x` | 资产库条目 | ✅ 已有 |
| `<nodeId>` | 画布节点：媒体节点的 `media`，或 entity 的第一个 `media`/`mediaList` 字段 | ✅ 已有 |
| `<nodeId>#<field>` | 显式指定 entity 的字段 | ✅ 已有 |
| `<nodeId>#<field>[<i>]` | **新**：`mediaList` 的第 i 项（如 `<段卡>#frames[0]`） | ❌ |
| `<nodeId>#data.<path>` | **新**：结构化 `data` 里的路径（如 `<段卡>#data.cuts.0.picture`） | ❌ |
| `canvas/session-xxx/a.png` | **新**：工作区相对路径 | ❌ |
| `./frames/E01-01/f1.png`、`frames/E01-01/f1.png` | **新**：同上（相对工作区根，不是 cwd） | ❌ |
| `/Users/…/a.png` | **新**：绝对路径（**必须落在工作区内**） | ❌ |
| `file:<path>` | **新**：显式前缀，用于消除歧义 | ❌ |
| `f1.png`（裸文件名） | **永远不接受**（决策 3）：含义不唯一，分镜目录里每段都有 `f1.png` | ❌ |

解析优先级（写死，避免歧义）：

```
1. 资产 id（有前缀 → 资产）
2. 节点 id 精确命中（uuid 不会与路径冲突）
3. 含 '#' 且 '#' 前是节点 id → 字段 / 列表项 / data 路径
4. 视作文件路径：去 file: → 相对 root 解析 → inside(root) 校验 → 存在性校验
   （含 '/' 或以 . 开头才进入本步；**裸文件名直接判不合格**，不做 basename 猜测）
5. 全部落空 → 抛 ref-unresolved，附「同 basename 的节点 / 同目录的候选文件」最多 3 条
   裸文件名报错文案额外提示「请写成相对工作区根的路径，如 frames/E01-01/f1.png」
```

### 4.2 覆盖哪些参数

| 参数 | 接受文件 | 说明 |
|---|---|---|
| `ref_nodes`（图片） | ✅ | 视频 r2v 与图片 i2i 共用同一段解析（`lib/index.js:4638-4656`） |
| `first_frame_node` / `last_frame_node` | ✅ | 抽帧锚点常常是脚本落盘的 png |
| `audio_ref_nodes` | ✅ | 需类型/时长校验（现有 `resolveRefAudio` 已有 15MB / 2–15s 检查，`lib/index.js:4022`） |
| `ref_video_nodes` | ✅ | 白模/预演视频 |
| `continuity_from` | ❌ **只接受画布视频节点 id** | 续接消费的是**服务端 latent** 与 `params.clipIndex`，文件没有这两个东西。报错必须说清楚 |
| `video_concat.nodes` | ❌ 只接受节点 | 要读 `params.length/fps`、要参与 clips 批准与失效判定 |
| `video_refine(video_node)` / `video_interpolate(video_node)` | ❌ 只接受节点 | 同上（音轨、帧数、自检状态都挂在节点上） |
| `image_crop(image_node)` | ✅ 可放宽 | 纯像素裁切，文件/资产/节点都行 |

> 原则：**「需要读节点元数据或批准状态」的参数坚持要节点；「只要像素/采样」的参数接受文件。**不搞一刀切，也不给文件路径伪造节点身份。

### 4.3 一条隐藏收益：文件引用能反查回 owner

如果传入的路径**恰好等于某个节点 media / mediaList 字段的值**，解析时顺手记住 `(nodeId, fieldPath)`：

- `params.ref_nodes` 存**规范化后的引用**：能反查到就存 `<nodeId>#<field>`，否则存 `file:<relPath>`；
- `params.ref_files` 存原始路径（溯源用）；
- `params.ref_owners` 存反查到的节点 id，并在 `lib/graph.js` 的 `REF_KEYS` 加一条 `refOwners: 'ref'`。

这样：

- 依赖图不会因为「传的是路径」而断边（现在 `deriveEdges` 只认节点 id，`lib/graph.js:29-40`）；
- 失效判定能沿边传播；
- 画布上「这段视频用了哪张分镜帧」是可查的，而不是一段死字符串。

反查只扫**声明过的媒体槽**（`node.media` + `media`/`mediaList` 字段），不猜 data 里的任意字符串——猜字符串会把 `prompt` 里的 URL 也当媒体。

### 4.4 安全与去重

| 项 | 规则 |
|---|---|
| 越界 | `inside(root, abs)`（已有 helper，`lib/index.js:247`）——工作区外一律拒，报「越界」而不是「不存在」 |
| 类型 | 按参数类别校验扩展名（图片 png/jpg/webp；音频 wav/mp3/flac；视频 mp4/webm） |
| 大小 | 复用现有上限：参考音频 15MB、媒体导入 512MB（`lib/index.js:2277`） |
| 落地 | **文件引用不自动拷进 `canvas/<sid>/`**（它只是输入，不是画布产物）；只有当它成为某个节点的 `media`/字段值时才落地（`stageMedia`，`lib/canvas-api.js:130`） |
| 上传去重 | 按内容 sha256 在进程内缓存 `hash → comfy input name`，同一张帧重复引用不重复上传 |
| 路径规范化 | 统一正斜杠、`resolve()` 后比较；大小写在 macOS 上不敏感、Linux 敏感——比较用 realpath |

### 4.5 错误信息（这次要一次说清）

```
ref-unresolved: <ref>（<reason>）
可接受的引用：资产 id（character:…/scene:…）、画布节点 id、<节点id>#<字段>[i]、
             <节点id>#data.<路径>、工作区文件路径（如 canvas/<sid>/x.png 或 file:frames/x.png）
候选：节点「E01-01 f1 分镜图」(f492afee…) ；文件 frames/E01-01/f1.png
```

规则：**任何一次解析失败都要给出候选**，且优先给「同 basename / 同目录」的候选——现场最常见的错就是 `f1.png` vs `E01-01/f1.png`。

### 4.6 代码触点

| 位置 | 改动 |
|---|---|
| `lib/index.js:3926` `pickRefMediaPath` | 增加 `#field[i]` 与 `#data.<path>` 两种解析；返回 `{nodeId, fieldPath, media, reason}` |
| `lib/index.js:3964` `resolveRefImage` | 末尾加「文件路径」分支（`inside` + 扩展名 + 大小 + 上传） |
| `lib/index.js:3988` `resolveRefAudio` | 同上（复用 15MB/时长校验） |
| `lib/index.js:4035` `resolveRefVideo` | 同上 |
| `lib/index.js:4638-4670` `runRender` | 收集 `ref_files` / `ref_owners` 并写进 `params`；错误信息统一 |
| `lib/index.js:4876-4880` 节点参数写入 | 增 `ref_files` / `ref_owners` / `ref_dialect: 1` |
| `lib/graph.js:29` `REF_KEYS` | 增 `refOwners: 'ref'` |
| `lib/index.js:2483` `runVideoGeneration`（旧路径） | 它有另一套 `uploadNode`，**同样只认节点**——要么删掉，要么接同一个 resolver（否则两套解析迟早分叉） |
| 工具 schema（`comfy_render` / `comfy_generate_video` / `comfy_generate_image` 的 `ref_nodes` 描述） | 写明三类引用与优先级 |

---

## 5. 方案 B：分镜节点（D2）

### 5.1 现状

```jsonc
// 段卡：entity，layout=segment，theme=novel-storyboard/segment
{
  "kind": "entity",
  "title": "E01-01 分镜段",
  "params": {
    "key": "storyboard:episodes[0].segments[0]",
    "role": "storyboard-segment",
    "layout": "segment",
    "view": { "theme": "novel-storyboard/segment", "writeback": ["h3Prompt","blocking","soundscape","music","cuts"] },
    "fields": [
      { "key": "h3Prompt", "type": "markdown", "editable": true },
      { "key": "blocking", "type": "text" }, { "key": "soundscape", "type": "text" }, { "key": "music", "type": "text" },
      { "key": "cuts", "type": "list", "editable": false },     // 只读列表，渲染“#序 · 景别/运镜/秒数 + frame”
      { "key": "duration", "type": "derived" }
    ],
    "data": { "id": "E01-01", "cuts": [ { "index": 0, "picture": "canvas/<sid>/xxx.png", … } ] }
  }
}
```

问题：**`picture` 是 `data` 里的一个字符串**，不构成画布能识别的媒体槽。

- 段卡没有 `media` 字段 ⇒ `pickRefMediaPath(段卡id)` 返回「节点没有可用媒体」；
- 列表卡（卡片墙）没有 `card` ⇒ 段卡在墙上是纯文本卡，看不见帧；
- 帧的多版本（抽卡抽了 5 次）只留在文件系统里，画布上只有「最后一次」。

### 5.2 image 还是 entity：给帧一个 `mediaList` 字段

**决策：帧 = 段卡的 `mediaList` 字段 `frames`，不建 image 节点。**

| 判据 | 帧 | 结论 |
|---|---|---|
| 人会不会单独看/改/批准它？ | 会看（每切一张），但**审批对象是段/片段**，不是单帧 | 不单独建节点 |
| 是不是同一数据对象的另一组字段？ | 是：帧属于「这一段」 | 并进段卡 |
| 派生内容只服务父级？ | 是：帧是这 2–5 秒的构图锚 | 并进段卡 |
| 数量 | 一集 ~22 帧、30 集 ~660 帧 | 独立节点会直接压垮画布 |
| 需要独立入库/复用？ | 偶尔（拿某帧做资产/首帧锚点） | 提供「抽成节点」动作，而不是默认建节点 |

目标结构（决策 2 已确认：**保留全部版本**，`versions` 不是可选项）：

```jsonc
"fields": [
  { "key": "frames", "label": "分镜图（每切一帧）", "type": "mediaList", "editable": false },
  { "key": "cuts", "type": "list", "editable": false },
  …
],
"values": {
  "frames": [
    { "key": "cut0", "cutIndex": 0, "at": 0.0, "label": "0.00s · 全景",
      "file": "canvas/<sid>/xxx.png", "current": 2,
      "versions": [ { "v": 1, "file": "…/v1.png", "seed": 7 }, { "v": 2, "file": "…/v2.png", "seed": 19 } ] },
    { "key": "cut1", "cutIndex": 1, "at": 2.5, "label": "2.50s · 侧脸特写", "file": "…/yyy.png", "current": 1, "versions": [ … ] }
  ]
}
```

**真相源怎么定（避免双写漂移）**：

- `storyboard.json` 的 `cut.picture` = **当前指针**（脚本/`novel-video plan` 读它）；
- 段卡 `values.frames` = **渲染 + 版本容器**（画布读它）；
- 唯一的写入口 `POST /canvas/node/<id>/cut-image`（`lib/index.js:12050`）**同时更新两者**：新图 append 到 `versions`、`current` 指向它、`data.cuts[i].picture` 改成同一路径，再按 `view.writeback` 写回 JSON。
- plan 重投影时，`frames` 以 `data.cuts[i].picture` 为准**合并**已有 `versions`（不能因为重投影把「抽卡第 1 版」丢了）。

**什么时候才建 image 节点**：段卡动作「把这一帧抽成节点」——一次 `canvas_put({kind:'image', path})`，用于入库、复用、做首帧锚点。默认不建。

### 5.3 视图与样式

| 层 | 现状 | 目标 |
|---|---|---|
| 卡片墙（列表卡） | 没有 `card`，纯文本 | `card: { type:'mediaCover', field:'frames', coverWhen:{cutIndex:0}, subtitle:"{{count}} 切 · {{duration}}s · 片段 {{clipState}}", badges:[{text:"待出帧",when:{framesEmpty:true}},{text:"片段已出",when:{hasClip:true}}] }`（`mediaCover` 已实现：`studio/app.js:2415`） |
| 详情预览态 | timeline + 每切图（`<img>`）+ `frame` 文本 | timeline + 每切「帧缩略 + 版本切换 v1/v2 + 切点时刻」+ **片段槽**（见 §6.4） |
| 详情编辑态 | 每切两个 textarea（frame/shot）+ 段级四栏 | 保持；补只读展示 `soundscape/music`（现在预览态看不到） |
| 动作 | 每切「抽卡」 | 抽卡（写 `versions`）、「抽成节点」、段级「生成片段」 |
| 主题 | `theme: novel-storyboard/segment`（`skills/novel-storyboard/theme.json`） | 不变，theme 里读 `ctx.node.params.values.frames` 与 `ctx.node.params.clips` |

主题 ctx 现在只有 `node / data / fields / mediaUrl / openImage / generateCut / patchData / reload`（`studio/app.js:934-948`），**没有全量节点**——所以片段槽不能靠 theme 去扫 `⑦ 视频` 组，必须由段卡自己记 `params.clips`（见 D4/D5）。这是本节唯一需要新增数据的地方。

---

## 6. 方案 C：视频节点（D3/D4）

### 6.1 现状

```
kind=video, media=…mp4
params: { capability, workflow, type:'r2v', tier, seed, width, height, length, fps,
          ref_nodes:[两个临时 image 节点], first_frame_node:null, prompt,
          shot:true, selfCheck:{…} }      // 没有 dependsOn，没有 segmentNodeId，没有 shotId
```

### 6.2 一个节点还是两个节点：先把失败模式列出来

| 失败模式 | 合并（视频塞进段卡 media 字段） | 分开（独立 video 节点） |
|---|---|---|
| 一段拆 2 个 chunk（>277 帧） | ✗ 一段只能有一个视频槽，chunk2 无处安放 | ✓ 天然多片段 |
| 抽卡多版本、选一版 | ✗ 除非再给 mediaList 套版本（等于重造 video 节点） | ✓ 已经是 `nodeId` 复用重渲 |
| `video_concat` / `video_refine` / `video_interpolate` | ✗ 全部要改写成「吃 `entity#field`」，并读不到 `params.length/fps/selfCheck` | ✓ 输入就是 video 节点 |
| clips 批准账本 | ✗ 账本按节点 id 记，段卡批准与片段批准会混在一起 | ✓ 批准对象就是片段 |
| 自检门（`canvas_record_check`） | ✗ 要改写成「对段卡的某个字段抽帧」 | ✓ 现成 |
| 段间续接 `continuity_from` | ✗ 上一镜必须是一个视频节点 | ✓ 现成 |
| 交付画质（1080p/2K/48fps） | ✗ 产物会盖掉原片 | ✓ 产物是另一个节点 |

**结论：必须分开（决策 1 已拍板）。**合并方案要把拼接、放大、补帧、批准、自检五条链全部改写，收益只是少一个节点；分开后每段多一个视频节点，由 §6.3 的 `dependsOn` + 片段槽补回可读性。

### 6.3 那「两个节点」怎么让用户觉得是一个东西

用 `dependsOn` + 段卡上的片段槽：

```jsonc
// 视频节点
{
  "kind": "video",
  "title": "E01-01-1 片段",
  "params": {
    "segmentNodeId": "d1299fb2-…",                  // 归属段卡
    "segmentKey": "storyboard:episodes[0].segments[0]",
    "planId": "E01-01-1", "chunkIndex": 0,
    "dependsOn": ["d1299fb2-…"],                     // 建边：段卡 → 片段
    "ref_nodes": ["d1299fb2-…#frames[0]", "d1299fb2-…#frames[1]"],  // 引用也指向段卡
    "shotId": "E01-01",
    …
  }
}

// 段卡
"params": {
  "clips": [
    { "nodeId": "585d2447-…", "planId": "E01-01-1", "chunkIndex": 0,
      "media": "canvas/<sid>/585d2447-…_00001_.mp4", "length": 209, "fps": 24,
      "selfCheck": "pass", "approved": false }
  ]
}
```

这样：

- **依赖图**：`段卡 → 片段`（`dependsOn`）与 `段卡 → 片段`（`ref_nodes` 的 `#frames`）两条边，改帧/改提示词能标失效；
- **视图**：段卡内直接看到片段（播放器缩略 + 时长 + 自检/批准徽章），点击跳视频节点；
- **后处理**：concat/refine 仍然只吃视频节点，零改动。

### 6.4 视图规格

| 节点 | 卡片墙 | 详情 |
|---|---|---|
| 段卡 | 封面 = `frames[0]`；副标题 = `2 切 · 4.9s · 片段 1`；角标 = 待出帧 / 片段已出 / 自检 pass | timeline + 帧条（带版本）+ 片段槽（`<video>` + `209f / 8.7s` + 「重渲」「自检」）+ 提示词编辑 |
| 视频卡 | 封面 = 首帧（`<video preload=metadata>`）；副标题 = `E01-01 · 8.7s · 1344×768`；角标 = 待自检 / 已批准 | 播放器 + 提示词 + 上游（段卡）+ 自检结论 |

---

## 7. 方案 D：端到端流程（D5）

### 7.1 现状链路（一次生成 = 5 次调用）

```
novel-video plan.mjs → video-plan.json（pictureRefs 是路径）
  ├─ 找/建 image 节点（canvas_add_media ×N → 失败 → canvas_put ×1）
  ├─ comfy_generate_video(ref_nodes=[节点 id])
  ├─ canvas_put(补 meta: segmentKey/planId/chunkIndex)
  └─ extract_frame ×3 → canvas_record_check(pass)
```

### 7.2 目标链路（一次生成 = 1 次调用）

```
novel-video plan.mjs → video-plan.json（每个 chunk 带 segmentNodeId + refs）
  └─ comfy_generate_video({
       type: 'r2v',
       ref_nodes: ["d1299fb2-…#frames[0]", "d1299fb2-…#frames[1]"],   // 或直接给路径
       owner_node: "d1299fb2-…", plan_id: "E01-01-1", chunk_index: 0,
       shot_id: "E01-01", length: 209, tier: 'balanced',
     })
     → 工具写：video.params.segmentNodeId/segmentKey/planId/chunkIndex + dependsOn=[段卡]
              段卡.params.clips += {…}
     → 画布上直接就是「段卡里挂着这个片段」
  └─ extract_frame ×3 → canvas_record_check(pass)      // 不变，这是必须的 QA
```

### 7.3 调用数对照

| 步骤 | 现在 | 优化后 |
|---|---|---|
| 帧 → 可引用 | 2 次失败 + 1 次 canvas_put | 0（直接给路径 / `#frames[i]`） |
| 生成 | 1 | 1 |
| 关联 meta | 1 次 canvas_put | 0（`owner_node`） |
| 自检 | 3 次 extract_frame + 1 次 record_check | 不变 |
| **合计（不含 QA）** | **5** | **1** |

### 7.4 `video-plan.json` 契约变更

```jsonc
{
  "segments": [{
    "segmentKey": "storyboard:episodes[0].segments[0]",
    "segmentId": "E01-01",
    "segmentEntityId": "storyboard:segment:E01-01",      // 与段卡 params.entityId 对齐（plan.mjs:151）
    "chunks": [{
      "planId": "E01-01-1", "chunkIndex": 0, "length": 209, "seconds": 8.708,
      "cutIndexes": [0, 1],
      "refs": ["storyboard:segment:E01-01#frames[0]", "storyboard:segment:E01-01#frames[1]"],
      "pictureRefs": ["canvas/<sid>/xxx.png", "canvas/<sid>/yyy.png"]   // 保留，脚本/兼容用
    }]
  }]
}
```

`refs` 用 `entityId#frames[i]`：`entityId` 是稳定业务 id（`storyboard:segment:E01-01`），重投影不漂；解析时先按 `entityId` 找到节点 id 再取字段。**这是「路径」与「节点」之外的第三种写法，让 skill 不需要知道节点 uuid。**

### 7.5 自检与批准保持不变

- 逐镜自检门：`selfCheck` 仍写在视频节点上，`canvas_record_check` 不变；
- clips 批准：仍按视频节点记；
- 段卡是「预览聚合」，不是批准对象——避免同一件事批准两次。

---

## 8. 实施计划

| 阶段 | 内容 | 产出 | 预估 |
|---|---|---|---|
| P0 | 引用方言（D1）+ 错误信息 + `ref_files/ref_owners` + 图边 | `lib/refs.js`、`scripts/smoke-ref-dialect.mjs`（≥20 例） | 1 人日 |
| P0.5 | 提示词/注册表一致性断言（D6）：把提示词里点名的工具与注册表对账 | `scripts/smoke-tool-registry.mjs` | 0.25 人日 |
| P1 | 段卡 `frames` mediaList + **完整版本历史** + `card` + cut-image 双写（D2，决策 2） | `skills/novel-storyboard/scripts/plan.mjs`、`view/segment.js`、`lib/index.js:12050` 附近 | 1.5 人日 |
| P2 | 生成工具 provenance：`owner_node/plan_id/chunk_index`，段卡 `clips[]`、视频 `dependsOn`（D5） | `lib/index.js` 生成参数 + 写回 | 1 人日 |
| P1.5 | 提示词自治：`persist_prompt` 默认 false、媒体节点 `params.prompt` 单点、存量 `promptBank` 迁移（D7） | `lib/index.js:4933` 附近、`studio/app.js:1221`、`docs/prompt-bank.md` | 0.75 人日 |
| P2.5 | 重放与版本：`params.recipe` 落盘 + `/canvas/node/<id>/generate` 按 recipe 重放 + `versions[] + current` + 重渲合并（D8/D9）+ 参考区 `GET /canvas/node/<id>/refs` 与前端组件（D10） | `lib/index.js:11929-11947`、`lib/index.js:4910`、`studio/app.js` | 3.0 人日 |
| P3 | novel-video：`segments[].refs` + `segmentEntityId`，SKILL 步骤改写（不再物化节点） | `skills/novel-video/scripts/plan.mjs`、`SKILL.md` | 0.75 人日 |
| P3.5 | 存量迁移：`scripts/migrate-prompt-bank.mjs`（三张清单 + `--apply`）+ 画布版本切换控件 | `scripts/migrate-prompt-bank.mjs`、`studio/app.js` | 0.5 人日 |
| P4 | 回归：会话回放（用 session-15ab2214 的数据造 e2e）、skill dryrun、文档更新 | `scripts/e2e-*.mjs`、`docs/skills-pipeline-gap-analysis.md` 订正 | 1 人日 |

合计约 **9.75 人日**，P0 单独可上线（不动 skill、不动 UI）。

### 8.1 P0 的最小实现顺序

1. `pickRefMediaPath` 支持 `#field[i]`、`#data.<path>`；
2. 三个 resolver 各加一个「文件」分支（共用 `resolveMediaFile(root, raw, kind)`）；
3. `runRender` 收集并落 `ref_files/ref_owners`；`REF_KEYS` 加 `refOwners`；
4. 统一错误信息 + 候选；
5. 工具描述更新（`ref_nodes` 三类引用 + 优先级 + 哪些参数不接受文件）。

---

## 9. 验收标准

| # | 标准 | 判定方式 |
|---|---|---|
| AC1 | `ref_nodes:["canvas/<sid>/x.png"]` 能出片，`params.ref_files` 记录、`ref_owners` 为空（无 owner） | smoke 用例 |
| AC2 | `ref_nodes:["<段卡>#frames[0]"]` 能出片，且 `ref_owners=[段卡]`、`canvas_get` 能看到段卡 → 片段这条边 | smoke + `canvas_get` |
| AC3 | 传不存在的路径 → `ref-unresolved` 且带候选 | 错误快照 |
| AC4 | 传工作区外绝对路径 → 「越界」，而不是「不存在」 | 错误快照 |
| AC5 | `continuity_from` 传文件 → 明确报「只接受画布视频节点（续接需要服务端 latent）」 | 错误快照 |
| AC6 | 回放 session-15ab2214 turn 10：包装调用 5 → 1（`canvas_add_media`/`canvas_put` 归零） | e2e 计数断言 |
| AC7 | 段卡在卡片墙有封面；详情有片段槽与帧版本切换 | 手工 + 组件快照 |
| AC8 | 12 段/集的项目，节点数不随帧数增长（frames 不建 image 节点） | 投影后节点计数 |
| AC9 | 提示词里每个工具名都在注册表里 | 一致性脚本 |
| AC10 | 传裸文件名 `f1.png` → 直接报不合格并给出正确写法示例（**不猜**） | 错误快照 |
| AC11 | 同一切抽卡 3 次 → `frames[i].versions` 有 3 项、`current=3`、`data.cuts[i].picture` 指向 v3，且 v1/v2 文件仍在 | smoke 用例 |

> 提示词归属（§13）与参考区（§14）的验收见 **AC12–AC23**，分别位于 §13.6 与 §14.7。

---

## 10. 风险与回滚

| 风险 | 说明 | 缓解 |
|---|---|---|
| 引用语义变宽 → 误传 | 传错路径会被当文件，报错信息变成「文件不存在」而不是「节点不存在」 | 错误信息区分「像节点但不存在」与「像路径但不存在」，并给双份候选 |
| 依赖图对纯文件引用无边 | `file:` 引用没有 owner | 只对**反查得到 owner** 的引用建边；纯文件引用在 `params.ref_files` 里如实记录，文档标明「不传播失效」 |
| 双写漂移（`cut.picture` ↔ `frames`） | 两个地方记同一张图 | 单写入点（cut-image 端点）+ plan 合并 `versions` + 质量门校验「`frames[i].file` 与 `cuts[i].picture` 同值」 |
| 大文件每次都上传 | 900 帧重复引用 | 内容哈希缓存 + 复用 ComfyUI 已有 input 名 |
| 旧节点兼容 | 已存在的 video 节点 `ref_nodes` 是 uuid | 分辨率不变；旧数据无需迁移（新语法只是新增接受形态） |
| 与旧 `runVideoGeneration` 分叉 | 那条路径有自己的 `uploadNode` | P0 一并收口到同一 resolver，或直接删除 |

回滚：D1 是纯增量（不改变既有语法），D2/D5 只加字段与视图，旧节点照常渲染——三层都可单独 revert。

---

## 11. 不做什么

- **不**给每个分镜帧建 image 节点（节点预算）。
- **不**把视频塞进段卡的 media 字段（见 §6.2 的失败模式）。
- **不**让 `continuity_from` / `video_concat` / `video_refine` 接受文件（它们需要节点元数据与批准状态）。
- **不**按目录引用（`frames/E01-01/` 自动取全部）——排序规则一模糊就是静默错位；要批量就由 skill 展开成数组。
- **不**按裸文件名猜路径（决策 3）：`f1.png` 一律拒绝，只接受能唯一定位的写法。
- **不**做「路径自动物化成节点」的隐式副作用：要么用户显式「抽成节点」，要么就不建。

---

## 12. 决策记录（2026-12-02 已拍板）

| # | 问题 | 选择 | 理由 / 接受的代价 |
|---|---|---|---|
| 1 | 段卡与片段：一个节点还是两个 | **两个节点 + 段卡内片段槽** | 后处理五条链（concat / refine / interpolate / clips 批准 / 自检）零改动；代价是每段多一个视频节点，用 `dependsOn` + `params.clips[]` + 片段槽补回可读性 |
| 2 | 分镜帧是否保留抽卡历史 | **保留全部版本**（`versions` + `current`） | 抽卡是常态，不保留就只能重抽；代价是 `frames` 值变胖、视图要版本切换控件 |
| 3 | `ref_nodes` 是否接受裸文件名 | **不接受** | 只收「相对工作区根 / 绝对路径 / `file:` 前缀」；分镜目录里每段都有 `f1.png`，按 basename 猜会静默指错图。写错时报错并给候选 |

> D1 的其余部分（`ref_nodes` 等参数接受文件引用）来自用户原始需求「生成视频不仅能引用节点，也能引用文件」，不另设选项；本次只就「裸文件名」一条做了取舍。

拍板后的连带影响：

- §6.2 的「合并方案」不再作为备选，只保留为决策依据的记录；
- §5.2 的 `frames` 版本容器是**必需项**，不是可选项（P1 必须一起做，否则「抽卡历史」这条落不了地）；
- §4 的解析器**不做 basename 匹配**，因此 §4.5 的候选列表要用「同目录 / 同 basename 候选」提示用户改写成正确路径，而不是替他猜。

---

## 13. 追加考察（2026-12-02）：提示词节点的归属与「编辑 → 抽卡」

> 触发：用户指出「生成视频节点时同时生成了一个提示词节点，预期提示词应该合并进视频节点；点编辑能改提示词再重生成；图片同理」。本节只写**现状**与目标形态，不改动前面已拍板的三项。

### 13.1 现状（六条事实）

| # | 事实 | 代码位置 |
|---|---|---|
| 1 | **只有视频**会额外建一个提示词文本节点：`kind=text`、`params.promptBank=true`、`promptFor=<视频节点 id>`、与视频同组（因此出现在 ⑦ 视频 里）；标题是「<镜名> 提示词（分档）」 | `lib/index.js:4933-4972`、`4097` |
| 2 | 视频节点**同时也存**一份提示词：`params.prompt = effectivePrompt` | `lib/index.js:4886` |
| 3 | 图片**不建**提示词节点（这一点已符合预期），提示词只存 `params.prompt` | 同上（仅 `mediaType === 'video'` 分支） |
| 4 | 媒体卡**已有**内联提示词编辑器与「抽卡 / 重生成」按钮：编辑失焦即 `POST /canvas/node` 写 `params.prompt`；按钮把 `{prompt}` POST 到 `/canvas/node/<id>/generate` | `studio/app.js:1221-1285`、`1314-1345`、`2764` |
| 5 | 重生成端点**只重放极少参数**：`refs` 读的是 `node.params.refNodes`（驼峰）——而工具写的是 `params.ref_nodes`（蛇形）⇒ **永远是空**；`type` 固定 `'r2v'`；不传首/末帧、`audio_ref_nodes`、`ref_video_nodes`、`continuity_from`、`width/height`、`shot_id`、`ref_variant`、`prompt_contract` | `lib/index.js:11929-11947` |
| 6 | 重渲是**整体替换节点对象**，只保留 `order/createdAt`：本次没重新写入的 params 全部消失（`meta`、`dependsOn`、`shotId`、`selfCheck`、`assets`…） | `lib/index.js:4910-4912` |

补充：画布 UI 其实早就按「提示词并入产物卡」做了（CHANGELOG「画布改成卡片墙」：*提示词不再单列，每镜一份，并入产物卡*），**但生成链路仍在建独立文本节点**——两套设计并存，于是画布上多一张文本卡。

### 13.2 真实样本（今天 09:30，就在本会话里发生）

用户在 `E01-01-1 片段` 卡片上把提示词改成「一个小狐狸跑步」并点「重生成」，结果是：

| 项 | 变更前 | 变更后 |
|---|---|---|
| `params.prompt` | 整段 H3 英文提示词（对齐指令 + 两镜 + 声音） | `一个小狐狸跑步` |
| `params.ref_nodes` | `["f492afee…","2349cb94…"]`（两张分镜帧节点） | `[]`，并记 warning「r2v 未传 ref_nodes：本次按「只有文本提示词」生成…」 |
| `params.meta`（`role/segmentKey/planId/chunkIndex`） | 有 | **消失** |
| `params.selfCheck` | `status: pass`（三帧核对证据） | **消失** |
| 媒体 | `_00001_.mp4`（8.7s / 209f） | 换成 `_00002_.mp4`，旧片留在磁盘但节点不再引用 |
| 提示词文本节点正文 | 整段 H3 提示词 | 被同步覆盖成 `一个小狐狸跑步`（`params.updatedAt` 09:30；节点 `updatedAt` 仍是 22:19） |

⇒ **一次「改提示词 + 重生成」同时丢掉了：参考图、镜号、片段归属、自检结论、原片引用。**这就是 D7–D9 要修的。

### 13.3 根因

| # | 根因 | 说明 |
|---|---|---|
| P1 | **提示词有两个 owner** | 视频节点 `params.prompt` 与提示词文本节点正文各写一份；编辑卡片只改前者（`studio/app.js:1234`），只有重生成时才由 `upsertPromptBankNode` 同步后者（`lib/index.js:4942`）⇒ 两份会分叉 |
| P2 | **重生成没有「配方」** | 生成时把 20 多个输入散落在 params 里，重生成端点却手写了一份残缺参数表，而且键名写错（`refNodes` vs `ref_nodes`）⇒ i2i 退化成 t2i、r2v 退化成纯文本、i2v 形状丢失 |
| P3 | **重渲是替换不是合并** | 节点对象整体重建，provenance 类的参数没有重新写入就消失（D5 想写进去的 `segmentNodeId`/`dependsOn` 也会被下一次重渲抹掉） |
| P4 | **「抽卡」没有版本** | 每次生成覆盖 `node.media`；旧片只是没有被删，画布上无法比较、无法回退 |

### 13.4 目标形态（D7/D8/D9）

```
视频/图片节点 = 提示词 + 产物 + 生成配方的唯一 owner
  params.prompt    ← 卡片里编辑的就是它（唯一真相源）
  params.recipe    ← 生成时的完整输入快照（供重放）
  params.versions  ← 每次抽卡一个版本（media/seed/tier/promptSha/at），current 指向当前
  params.meta / dependsOn / shotId / selfCheck ← 重渲时保留，不被冲掉

提示词文本节点（可选）：
  只有调用方显式传 prompt_node 时才读写（skill 自定义提示词库、人工指定）；
  不再自动创建；节点仍把本次生效文本快照进 params.prompt（便于重放）
```

**配方（`params.recipe`）内容**：

```jsonc
{
  "capability": "video.reference2video",
  "type": "r2v",                       // r2v / i2v，决定形状
  "ref_nodes": ["d1299fb2-…#frames[0]", "d1299fb2-…#frames[1]"],
  "first_frame_node": null, "last_frame_node": null,
  "audio_ref_nodes": [], "ref_video_nodes": [],
  "continuity_from": null,
  "width": 1344, "height": 768, "length": 209,
  "tier": "balanced",
  "shot_id": "E01-01",
  "ref_variant": "single",
  "prompt_contract": "free",
  "asset_kind": "none", "character": null, "card_variant": null,
  "dialectVersion": 1
}
```

重生成端点改成：

```js
// POST /canvas/node/<id>/generate  body: { prompt?, tier?, seed? }
const recipe = node.params.recipe || {}          // 老节点没有 recipe → 回退到 params.ref_nodes 等
const args = { ...recipe, ...override(body), prompt: body.prompt ?? node.params.prompt, nodeId: node.id }
```

**交互规格**：

| 动作 | 行为 |
|---|---|
| 卡片里改提示词 | 失焦即存 `params.prompt`；卡片角标显示「提示词已改 · 未重生成」 |
| 点「抽卡」 | 用 `recipe + 当前 prompt` 重放；**seed 默认随机**，可勾选「沿用 seed」 |
| 抽卡结果 | 追加一条 `versions[]`，`current` 指向新版本；卡片右下角出现 `v2 ▾` 可切回旧版本比较 |
| 切回旧版本 | 只改 `current` 与 `node.media`（不重新生成、不烧算力）；入库/拼接用 current |
| 文本提示词节点 | 存量：一次性迁移（见 §13.5）；新增：默认不建 |

### 13.5 存量迁移

| 情况 | 处理 |
|---|---|
| 文本节点正文 == 视频节点 `params.prompt` | 直接软删（`params.deprecated=true` + `params.mergedInto=<视频节点 id>`），内容保留可恢复 |
| 两份不一致 | **以 `params.prompt` 为准**（那才是实际生成用的），文本节点正文转存到视频节点 `params.promptHistory[]`，再软删；不静默丢 |
| skill 主动用 `prompt_node` 的（如自定义提示词库） | 保留，不动；只是不再自动创建 |

迁移用一次性脚本 `scripts/migrate-prompt-bank.mjs --workspace <root> --session <sid> [--apply]`，默认 dry-run 打印三张清单。

### 13.6 实施项与验收

- **P1.5**：`persist_prompt` 默认 false；媒体节点提示词自治；去掉 `prev.params.prompt_node` 的隐式回退（改为读 `prev.params.prompt`）；更新 `docs/prompt-bank.md`（它还写着按档分段）与工具描述。
- **P2.5**：`params.recipe` 落盘 + `/generate` 按 recipe 重放 + `versions[]/current` + 重渲合并（`lib/index.js:4910`）。
- **P3.5**：迁移脚本 + 画布上「版本切换」控件。

验收：

| # | 标准 |
|---|---|
| AC12 | 新生成一个视频：画布上**只有**视频节点，没有提示词文本节点（`params.promptBank` 计数 = 0） |
| AC13 | 在视频卡改提示词 → 抽卡：新片与旧片都以 `versions` 存在，`current` 指向新片，**`ref_nodes` 与 `meta/shotId/selfCheck` 保留** |
| AC14 | 图片卡改提示词 → 抽卡：仍是 i2i（`params.ref_nodes` 不为空，capability 仍是 `image.image2image`） |
| AC15 | 迁移脚本对样本会话 dry-run：3 张清单输出正确，`--apply` 后画布节点数 -1（提示词卡软删） |
| AC16 | 重渲后 `params.recipe` 与本次实际调用参数一致（可回放复现） |

---

## 14. 媒体卡上的「参考」区（2026-12-02 已拍板）

> 问题：视频 / 图片节点上要不要显示参考（图片、音频、视频）的缩略图，并且能删/加？
> 结论：**要**，作为「生成输入」显示并允许编辑（D10）。三项取舍见 §14.8。

### 14.1 现状：参考是「只在参数里、画布上看不见」

| 项 | 现状 |
|---|---|
| 卡片显示 | `paramsSummary` 只显示 `model / tier / seed / 尺寸 / 自检`（`studio/app.js:2295`），**引用一个都不显示** |
| 存了什么 | `ref_nodes`、`first_frame_node`、`last_frame_node`、`audio_ref_nodes` + `audioRefMeta`（source/file/kind/durationSec）、`ref_variant` / `ref_variant_swaps`（`lib/index.js:4876-4890`） |
| 没存什么 | **`ref_video_nodes`（白模/预演参考视频）不写进节点 params**——只在本次 job 里用（`lib/index.js:4604-4630`），所以画布上既看不见也重放不了 |
| 引用形态 | 节点 id / 资产 id /（D1 之后）文件路径 / `nodeId#field` —— 显示前必须先解析 |
| 客户端能力 | 能拿到全量节点（`load()` 拉 `/canvas` 存 `currentProject`）；资产可用 `/media?asset=`；**文件路径过不了 `/media`**（只伺服 `canvas/<sid>/`） |

### 14.2 定位：是「生成输入」，不是「产物内容」

**理由**：参考是**输入**，不是产物；改参考不会改成片，只影响下一次抽卡。把它放进产物视觉层级会让人误以为改了就等于改了片子。所以：

- 只在**详情弹窗**显示，卡片墙不铺缩略图（只给一个 `🔗 3` 角标）；
- 区块标题叫「生成参考（Recipe）」，排在「产物 → 提示词」之后；
- 每个槽位带语义标签，**不同来源不混成一排**（它们的约束完全不同）：

| 槽位 | 字段 | 显示 | 约束（添加时即时校验） |
|---|---|---|---|
| 图片参考 | `ref_nodes` | 缩略图网格（3–4 列），悬浮显示来源：「E01-01 · f1 分镜图」/「角色卡：薛宝钗（three）」/「资产 scene:bridge」 | 数量上限由实现清单声明 |
| 首帧 / 末帧 | `first_frame_node` / `last_frame_node` | 两个锚点槽，角标「首帧」「末帧」 | i2v 至少要首帧；r2v 不可用（形状互斥） |
| 参考视频 | `ref_video_nodes` | 视频缩略图 + 时长 + 帧数 | ≤3 段、每段 2–15s @24fps；与首末帧互斥 |
| 参考音频 | `audio_ref_nodes` | chip + 播放按钮 + 时长；顶部显示「已用 2/3 段 · 8.4/15s」 | ≤3 段、总 ≤15s、单文件 ≤15MB |
| 续接 | `continuity_from` | 「接上一镜 <标题>」chip | 需同采样尺寸；跨场景不续接 |

形状徽章：`type=r2v` 时首/末帧槽位显示为禁用（灰），`type=i2v` 时 refs/音频/视频槽位禁用——**先按形状分槽，再让用户加**，比加了再报错好。

### 14.3 可编辑（删除 / 增加）

| 动作 | 行为 |
|---|---|
| 删除 | 每个槽位右上 `×`；只改 `params.recipe`，不重生成 |
| 增加 | 底部「+ 加参考」→ 选择器三个 tab：**画布节点**（从 `currentProject` 里筛 image/video/audio）、**资产库**（`GET /assets`）、**工作区文件**（`/canvas/upload` 同款选择器） |
| 生效 | 顶部出现「参考已改 · 抽卡生效」；点「抽卡」按 recipe 重放（D8），旧版本进 `versions[]` |
| 不一致提示 | `params.recipeDirty = true` → 卡片角标「产物早于当前参考」；**不作废 clips 批准**（产物没变），抽卡后才按现有规则失效 |
| 版本快照 | `versions[i].recipe` 存当次的引用摘要 → 切回旧版本时参考区跟着切回，用户能看出「这版用的是哪两张帧」 |
| `<Picture N>` 对账 | 提示词里出现 `<Picture N>` 且 N > 当前 ref_nodes 数量时，参考区给一条提示「提示词里的 `<Picture N>` 可能与新参考不匹配」；**只提示，不改提示词**（决策 3） |

> 手工改的是「**这一条产物**的 recipe」。skill 下一次按自己的输入重新生成时，会覆盖 recipe——这是对的（skill 才是流程的 owner），UI 只需在角标上说明。

### 14.4 解析与展示的实现边界

新增 `GET /canvas/node/<id>/refs`，由服务端统一解析后返回：

```jsonc
{ "slots": [
  { "slot": "ref_nodes", "index": 0, "ref": "d1299fb2-…#frames[0]",
    "resolved": { "kind": "node-field", "label": "E01-01 · f1 分镜图",
                  "url": "/dsh-short-video-studio/media?…", "meta": { "w": 1344, "h": 768 } } },
  { "slot": "audio_ref_nodes", "index": 0, "ref": "voice:x",
    "resolved": { "kind": "asset", "label": "声线：薛宝钗", "durationSec": 3.2 } },
  { "slot": "ref_nodes", "index": 1, "ref": "file:frames/E01-01/f2.png",
    "error": "文件不存在：frames/E01-01/f2.png" }
] }
```

要点：

1. **解析走同一套 resolver**（D1）——节点 / 资产 / 文件 / `#field` 四种 引用一套逻辑，不在前端重写。
2. **失效引用必须显示**（红 chip + 原因），不静默隐藏——这是当前 refs 的第二处「静默」（第一处是解析失败报错太晚）。
3. 文件路径引用由服务端出可访问 URL（`/media` 只伺服 `canvas/<sid>/`）；不复制文件，走一个只读的 `?path=` 变体或一次性缩略图。
4. 缩略图懒加载；音频不做波形（要算），用 chip + `<audio preload=metadata>`；视频用 `preload=metadata` 取首帧。
5. label 优先级：节点标题 > 资产显示名 > 文件名；`#frames[i]` 显示成「<段号> · f<i> 分镜图」而不是 uuid。

### 14.5 与其它决策的耦合

| 决策 | 关系 |
|---|---|
| D8 recipe | 引用区展示/编辑的就是 `recipe` 的引用字段，同一份数据 |
| D9 合并重渲 | 重渲不得覆盖 refs（除非调用方显式传新的）；版本快照里带 recipe |
| D7 提示词 | 同一区块上下相邻：产物 → 提示词 → 参考 → 配方摘要（tier/尺寸/seed） |
| D1 文件引用 | 引用区是文件路径最需要的出口（否则用户只能看 uuid） |
| 批准门 | 改 refs 不失效；重渲按现有 clips 失效逻辑 |
| 段卡 frames | 视频节点 refs 显示 `#frames[0]` 时，label 用段卡号 + 切序，让「用的是哪张帧」一眼可见 |

### 14.6 不做的事

- **不**在卡片墙上铺参考缩略图（节点预算 / 视觉噪音）；只给 `🔗N` 角标。
- **不**做参考的拖拽排序（`<Picture N>` 序由提示词与分镜决定，UI 改顺序会让 prompt 里的 `Picture N` 指错）。
- **不**在改 refs 时自动重生成（抽卡是花钱的动作，必须人手点）。
- **不**允许改 `assets`（模型/LoRA 资产槽，配置面的事）。

### 14.7 工作量与验收

| 项 | 预估 |
|---|---|
| `GET /canvas/node/<id>/refs` 解析端点（复用 D1 resolver） | 0.5 人日 |
| 前端引用区组件（槽位 / 缩略图 / 形状禁用 / 角标） | 0.75 人日 |
| 编辑（删除 / 添加 / 选择器三 tab / 约束校验 / recipeDirty） | 0.5 人日 |
| 卡片墙 `🔗N` 角标 + `<Picture N>` 不匹配提示 | 0.25 人日 |
| 合计（并入 P2.5） | **2.0 人日** |

| # | 验收 |
|---|---|
| AC17 | 打开一个视频节点：能看到 2 张分镜帧缩略图、首末帧槽（i2v 时）、参考音频 chip、白模视频缩略图；label 是「E01-01 · f1 分镜图」而不是 uuid |
| AC18 | 删掉一张帧 → 角标「产物早于当前参考」；点抽卡后新版本用 1 张帧，旧版本仍显示 2 张（版本快照） |
| AC19 | 加一段 16s 参考音频 → 添加按钮禁用并说明「总时长 16s > 15s」 |
| AC20 | 引用文件被删 → 红 chip「文件不存在」，不隐藏 |
| AC21 | `type=i2v` 的节点：refs 区显示为禁用，不能添加图片参考 |
| AC22 | 有引用的节点在卡片墙上显示 `🔗N` 角标（N = 引用总数：ref_nodes + 首末帧 + 参考视频 + 参考音频 + 续接） |
| AC24 | **槽位按节点类型裁剪**：图片节点只有 `ref_nodes`（i2i），视频节点才有首/末帧、参考视频/音频、续接；API 对图片节点加视频槽位返回 400；历史误存的视频槽位在 GET 里标 `notApplicable` 且可删除 |
| AC23 | 改 refs 后提示区出现「提示词里的 `<Picture N>` 可能与新参考不匹配」，**提示词本身不被修改** |

### 14.8 决策记录（2026-12-02 已拍板）

| # | 问题 | 选择 | 理由 |
|---|---|---|---|
| 1 | refs 能否在卡片上直接改 | **允许，只影响下次抽卡** | 参考会过期（角色卡换版、场景卡重出），只读会逼用户回 agent 重跑；改 recipe 不碰产物，风险可控 |
| 2 | 卡片墙是否给 `🔗N` 角标 | **给** | 成本近零，且能让「这条产物是靠 3 张参考生成的」在墙上一眼可见；不铺缩略图避免节点预算与视觉噪音 |
| 3 | 改 refs 后是否自动改提示词里的 `<Picture N>` | **只提示，不自动改** | 自动改提示词等于替用户改戏；`<Picture N>` 与参考顺序绑死，错位必须由人确认 |

---

## 附录 A：会话取证摘录

| 项 | 值 |
|---|---|
| 会话 | `session-15ab2214-c7e0-4fce-8331-0e17896677ff`（工作区 `/Users/seiue/Workspace/hlm-test`） |
| 画布节点 | 105（entity 53 / image 44 / page 5 / text 2 / video 1） |
| 分镜 | 12 段卡 / 22 切；只有 E01-01 出了 2 张帧 |
| 冗余调用 | turn 10 step 8：`canvas_add_media` ×2 → `ToolNotFoundError`；step 9：`canvas_put` ×1；step 17：`canvas_put` ×1 |
| 生成调用 | turn 10 step 11：`comfy_generate_video`（r2v / balanced / 209f / 1344×768 / 带声） |
| 关联缺失 | 视频节点 `dependsOn:null`、`shotId:null`；段卡无 `frames`、无 `clips` |
| 素材 | `/Users/seiue/Workspace/hlm-test/canvas/session-15ab2214-.../project.json` |

## 附录 B：引用语法速查

```
character:luna | scene:bridge | clip:shot01 | voice:x        # 资产库
9f3a…                                                        # 画布节点 id
d1299fb2-…#frames                                            # entity 的 mediaList 字段
d1299fb2-…#frames[0]                                         # 列表项
d1299fb2-…#data.cuts.0.picture                               # data 路径
canvas/<sid>/x.png | ./frames/f1.png | frames/f1.png         # 工作区相对
/Users/…/x.png | file:frames/f1.png                          # 绝对 / 显式
storyboard:segment:E01-01#frames[0]                          # entityId 写法（skill 侧推荐）
```

## 附录 C：代码触点索引

| 主题 | 位置 |
|---|---|
| 引用解析（图片） | `lib/index.js:3926` `pickRefMediaPath`、`lib/index.js:3964` `resolveRefImage` |
| 引用解析（音频 / 视频） | `lib/index.js:3988`、`lib/index.js:4035` |
| 解析失败硬报错 | `lib/index.js:4647-4656` |
| 内部 `ref_files`（只在 character-refs 请求用） | `lib/index.js:4657-4666` |
| 节点参数写入 | `lib/index.js:4876-4880` |
| 依赖边 | `lib/graph.js:29-40` |
| 媒体落地（已存在就不复制） | `lib/canvas-api.js:130` |
| 分镜段卡 plan | `skills/novel-storyboard/scripts/plan.mjs:126-193` |
| 分镜段卡字段契约 | `skills/novel-storyboard/canvas.json` |
| 分镜段卡视图 | `skills/novel-storyboard/view/segment.js`、`theme.json` |
| cut 抽卡端点（写 `data.cuts[i].picture`） | `lib/index.js:12050-12131` |
| 视频 plan 的 pictureRefs | `skills/novel-video/scripts/plan.mjs:106` |
| 主题 ctx（缺全量节点） | `studio/app.js:934-948` |
| 列表卡 mediaCover | `studio/app.js:2415` |
| 提示词工具清单（与注册表漂移） | `lib/index.js:12481` |
| 提示词节点自动创建（仅视频） | `lib/index.js:4933-4972`、标题生成 `4097` |
| 提示词节点写入/查找 | `lib/index.js:4302` `upsertPromptBankNode`、`4189` `findPromptBankForNode` |
| 媒体卡内联提示词编辑器 | `studio/app.js:1221-1285` |
| 媒体卡「抽卡 / 重生成」按钮 | `studio/app.js:1314-1345`、`2764` |
| UI 重生成端点（丢 refs / 形状） | `lib/index.js:11929-11947` |
| 重渲整体替换节点 | `lib/index.js:4910-4912` |
| 卡片参数摘要（不含引用） | `studio/app.js:2295` `paramsSummary` |
| 参考视频未写入节点 params | `lib/index.js:4604-4630`（仅 job），node params 见 `4818-4905` |
| 资产库接口（引用选择器可复用） | `GET /assets`、`POST /assets/to-canvas`、`/media?asset=` |

---

## 15. 实施记录（2026-12-02，P0 / P1.5 / P2.5 已落地）

| 阶段 | 状态 | 落地内容 | 测试 |
|---|---|---|---|
| P0 引用方言 | ✅ | 新增 `lib/refs.js`（`parseMediaRef` / `findOwnerByMedia` / `describeRefError`）；`resolveRefImage/Audio/Video` 改用它；节点参数新增 `ref_files` / `ref_owners` / `ref_dialect`；`lib/graph.js` 增 `ref_owners` 边；错误文案带候选 | `smoke-ref-dialect`（41）、`smoke-canvas-ref-resolve`（10） |
| P1.5 提示词自治 | ✅ | `persist_prompt` 默认 false；重渲免 prompt 读节点自己的 `params.prompt`；下线「按标题猜提示词节点」；新增 `scripts/migrate-prompt-bank.mjs` + `--backfill-recipe`；重写 [`docs/prompt-bank.md`](../prompt-bank.md) | `smoke-prompt-bank`、`smoke-migrate-prompt-bank`（17） |
| P2.5 配方/版本/参考区 | ✅ | `params.recipe` 落盘；`/canvas/node/<id>/generate` 按 recipe 重放；`versions[] + currentVersion`；重渲合并（`preservedParamsFor`）；`GET/POST /refs`、`POST /version`、`POST /refs-upload`、`/media?ref=`；参考槽位按节点类型裁剪（图片只有 `ref_nodes`，视频才有首/末帧/参考视频/音频/续接），历史脏槽位标 `notApplicable` 可删；`canvas_put` 允许只改元数据 | `smoke-ref-integration`（28）、`smoke-ref-route`（29）、`preview-canvas`（158） |

顺带修掉的两个真 bug：

1. **`canvas_put({nodeId, meta})` 写不进媒体节点**（校验要求 path）——会话 15ab2214 的「补 `segmentKey`」那次调用其实是失败的（`写画布失败: 1 个节点写入失败`），只是错误被汇总文案吞了。现在：带 `nodeId` 可只改元数据（媒体沿用原值），失败时逐条列出原因。
2. **`/generate` 读 `params.refNodes`（驼峰）**——工具写的是 `ref_nodes`（蛇形），所以重生成永远是空参考。recipe 重放一并修掉。

尚未实施：P3（novel-video plan 输出 `refs` / `segmentEntityId`、SKILL 改写）、P4（会话回放 e2e、gap-analysis 订正）。

D6 已落地（2026-12-02）：`canvas_add_media` 从系统提示词 / README / USER-MANUAL 删除，提示词里其它已下线工具名一并清掉，新增 `scripts/smoke-tool-registry.mjs`（24 项）守住「提示词 ↔ 注册表」不再漂移。
