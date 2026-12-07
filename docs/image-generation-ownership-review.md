# 为什么「让 agent 生成角色图 / 场景图」拿到的都是散图 —— 调研与架构判断

> 日期：2026-12-01 ｜ 现象：对 agent 说「帮我生成角色图 / 场景图」，产物是普通图片节点（散图），不是 skill 定义的卡片（entity + 字段 + 模板 + media）。
> 口径：结论都指到代码行号或实测输出；推断的地方标「推断」。

---

## 0 结论

1. **agent 侧没有「生成并写进这张卡」的一等公民入口。** 通用图片工具 `comfy_generate_image` 的语义是「生成 → 建一个 media 节点」（`lib/index.js:4599`、`4690`），它只会产 `kind=image`。要写进卡片字段，今天只有两条偏门：
   - `comfy_generate_image_request`（`target_node_id` + `field`，但它被定位成 character-refs 专用通道，`lib/index.js:8035-8058`）；
   - `canvas_put({ nodeId, values })` 的 values 合并（`lib/index.js:4057`）——没有任何文档或 skill 提过。

2. **卡片上的「生成」按钮走的是另一条代码路径，而且没工具化。** `POST /canvas/node/<id>/generate` 在 HTTP handler 里手工做三件事：调工具 → **删掉刚生成的 image 节点** → 把路径写进 `values[field]`（`lib/index.js:11465-11483`）。agent 调不到这段，所以复现不了卡片按钮的行为。

3. **工具描述把 agent 往旧模型上带。** `comfy_generate_image` 的 description 明写「**用于角色卡、场景卡、铅笔分镜等图片资产**」（`lib/index.js:8186`），还带 `character` / `card_variant` / `asset_kind` 参数（那套是「image 节点就是卡」的旧流程）。agent 读到这里，自然而然就用它出「角色卡 / 场景卡」——产出的却是 `kind=image`，与 novel-* 系列 skill 定义的 entity 卡不是一回事。

4. **skill 侧对「生成场景图」没有任何可执行指令。** novel-art 只说「场景卡/道具卡带 `generate` 描述，画布上有『生成场景图 / 生成道具图』按钮」（`skills/novel-art/canvas.json:91-99`、`SKILL.md:99`），并反复强调「本 skill 不出图」「不要说已出图」（`SKILL.md:155`）。agent 读到的结论是「这件事不归我」；用户真要图时，它只能挑一个通用工具 → 散图。

5. **character-refs 是唯一做对 owner 写回的 skill，但它脆。** owner 解析靠 `params.key === 'charrefs:<角色>'` 或标题「<角色> 参考图集」（`lib/index.js:8092-8106`）；找不到 owner 时**不建卡也不建节点，只给一条 warning**（`lib/index.js:8038`）。用户看不到图 → 再要一次 → agent 退化到通用工具 → 散图。

6. **架构判断：模式方向对，落点错。** 「卡片承载可编辑数据 + 能力层产出媒体」本身是合理的（editor-first），但现在同时存在**两套卡片模型**和**四套媒体图解析器**，产物身份不唯一。不收敛的话，每加一个 skill 就要再写一遍 handler + 一套 ref 解析，「散图」会持续复发。

---

## 1 三条生成路径的对照（全部来自代码）

| | A 通用图片工具 | B 卡片按钮 | C 参考图集 |
|---|---|---|---|
| 谁触发 | agent | 人（浏览器点击） | agent（character-refs） |
| 入口 | `comfy_generate_image` → `runRender` | `POST /canvas/node/<id>/generate` | `comfy_generate_image_request` |
| 产物节点 | **新建/整替 `kind=image` 节点** | 生成临时 image 节点 → **删除** → `values[field]=路径` | 写 `values.views`；渲染节点标 auxiliary |
| 画布上看到 | 一张图片卡（散图） | 卡片里的图（无独立节点） | 参考图集卡（gallery 布局） |
| 能否作 `ref_nodes` | ✅ 节点有 `media` | ❌ `resolveRefImage` 只认 `node.media` / 资产 id（`3768-3782`）；字段里的路径不算 | ❌ 同左，`writeMediaIntoNode` 不写 `node.media`（`lib/canvas-media.js:78`） |
| 重投 plan 会不会丢 | 不涉及 | 不丢（media 字段「plan 没给就保留画布值」，`lib/canvas-plan.js:279-288`） | 不丢（`plan.mjs:200` 把 views 写进 values） |
| 有没有版本/seed/模型 | 节点 params 里有 `seed/model/resolution` | **没有**（只写路径） | 有，留在 asset.json |
| 能否重出这一张 | 传同一 `nodeId` 重渲 | 再点一次按钮（无版本可回） | `gen --seed/--model` 出 vN |

> 结论：**「卡片图」和「可被下游引用的图」是两个不相交的集合。** A 可引用但不是卡；B/C 是卡但不可引用。

---

## 2 为什么 agent 会走 A（四条证据链）

**2.1 工具描述自己说的**
`lib/index.js:8186`：「…**用于角色卡、场景卡、铅笔分镜等图片资产**…」。这是 agent 唯一能看到的「该用什么工具做角色卡」的权威说明。

**2.2 skill 里没有替代动作**
- `novel-art`：生成写在 `canvas.json` 的 `generate` 里（UI 契约），SKILL 正文只有「画布上有按钮」。
- `novel-characters`：同样只有按钮（`canvas.json:60-67`，`SKILL.md:197`）。
- `novel-storyboard`：明写「本 skill 不产生这些文件，下游出完图重跑一次 render」（`SKILL.md:154`），「下游」是谁没定义。

**2.3 按钮的实现没有工具化**
`lib/index.js:11442-11483`：handler 内部调 `comfy_generate_image` 拿到 `result.nodeId`，然后

```js
after.nodes = after.nodes.filter((n) => n.id !== result.nodeId)          // 删掉临时 image 节点
current.params.values = { ...(current.params.values || {}), [target]: result.media }  // 写进卡片
```

**这两行只在 HTTP handler 里存在**，`comfy_generate_image` 本身没有「写进 owner 字段」的语义。agent 无法等价复现。

**2.4 owner 解析失败是静默的**
`comfy_generate_image_request` 的 owner 解析（`lib/index.js:8092-8106`）按 `charrefs:<角色>` 或标题匹配；未命中时 `target = null`，随后只返回 `ok:true + 文件 + warning`，**画布上什么都不出现**（`8038` 的描述与代码一致）。用户视角是「没生成」→ 再要一次 → agent 换通用工具 → 散图。

**2.5 还有一个坑：想「塞进卡」的直觉做法会毁卡**
`runRender` 用 `project.nodes[existing] = node` **整节点替换**（`lib/index.js:4690-4692`），且不校验原节点 kind。所以 `comfy_generate_image({ nodeId: <卡 id> })` 会把 entity 卡**替换成 image 节点**——字段、模板、data、回写锚点全部丢失。这条既是对 agent 的雷，也是现在的实现缺口（没有 kind 守卫）。

---

## 3 反例：character-refs 做对了什么

| 做对的 | 位置 |
|---|---|
| views 写进 `plan.values`，重投 plan 不丢 | `skills/character-refs/scripts/plan.mjs:200`；`lib/canvas-plan.js:279-288` 明确「media 字段 plan 没给就保留画布值，否则重投会把生成结果抹掉」 |
| 版本 / seed / 模型留在 `asset.json`，画布只展示当前版本 | `SKILL.md:207-237` |
| 出图不建散卡，owner 先建（`--allow-empty`） | `SKILL.md:214-228` |

它做错的两处，正好是全局问题的缩影：

- **owner 用标题/key 字符串匹配**，改名或复制会话即失配（且失配是静默的）；
- **产物不可 `ref_nodes`**（在 `values.views` 里，不是节点的 `media`），所以角色图出了也接不到视频上。

---

## 4 架构判断：模式对不对？

### 4.1 现状 = 两套卡片模型并存

| | 旧模型（story-short-generator 时代） | 新模型（novel-* 系列） |
|---|---|---|
| 卡是什么 | **image 节点本身就是卡** | **entity 节点是卡**，图在 `media` 字段 |
| 元数据 | `params.character` / `cardVariant` / `assetKind`，进 `approvals.assets` | `params.fields/template/card/source`，靠 `plan.mjs` 投影 |
| 谁在用 | 工具描述、`comfy_generate_image` 的 `character/card_variant/asset_kind` 参数 | 8 个 skill 的 `canvas.json` |
| 图能否 `ref_nodes` | ✅ | ❌ |

工具层只实现旧模型，skill 层只描述新模型，**没有桥**。这是「散图」的结构性原因，不是 agent 不听话。

### 4.2 现状 = 四套媒体图解析器

1. `comfy_generate_video` 的 `ref_nodes`：节点 `media` 或资产 id（`3768-3782`）
2. cut-image 自动引用：读卡字段 `values.views` / `values.image`（`lib/index.js:11638-11645`）
3. `render --images`：找文件系统 `images/<slug>-sheet.png`（各 SKILL）
4. 入库：`asset_ingest` + `character:` / `scene:` 资产 id

同一张图，在四条路径里有四种「能不能用」。这是比散图更贵的问题：**没有一个地方能回答「这张图现在在哪、谁在用」**。

### 4.3 三个结构性问题

| # | 问题 | 表现 |
|---|---|---|
| S1 | **产物身份不唯一** | image 节点有 id 但不在卡里；卡里的图有路径但没有 id/版本/seed；文件系统里还有第三份 |
| S2 | **写回入口不统一** | UI 走 handler（且**绕过 pre-execute 门**，`11443` 注释自认），agent 走 tool；同一次生成，门只在 agent 侧成立 |
| S3 | **解析器分裂** | 见 4.2；加一个消费方就要加一套解析 |

### 4.4 判断

> **「卡片 + 能力层」的模式没错，错在把「产物」和「视图」混在一起，并且产物没有单一身份。**
> 现在的形态是「每个功能各自发明一套产物与写回」（charrefs gallery、cut-image、art generate 各一套），
> 这不是架构，是三个特例的集合。继续这样加 skill，散图会反复出现，且门/批准/失效传导都只能覆盖一半。

---

## 5 三个可选架构

### 方案 A（推荐目标态）：**媒体节点是唯一真相，卡片只存引用**

- 生成永远产出一个 media 节点（有 id / meta / seed / 版本 / 可入库 / 可 `ref_nodes`）。
- 卡片字段存**引用**（`{nodeId}` 或 nodeId 字符串），渲染时解析；不再存裸路径。
- `generate` 按钮 = 建节点 + 回填引用（不再删节点）。
- 优点：一套身份，`ref_nodes` / 入库 / 重出 / 版本/ 失效传导全部复用现成机制；「散图」自动消失（因为散图就是真相源，卡只是视图）。
- 代价：卡片渲染要支持「引用 → 媒体」；旧数据（裸路径）要兼容读。

### 方案 B：**卡片字段是唯一真相，媒体不落节点**

- 给所有生成工具加 owner 语义（`attach_to: { nodeId, field }`），产物只写字段。
- `ref_nodes` 解析支持「owner 字段」（像 cut-image 那样）。
- 优点：画布干净，卡片即产物，和现在的 UI 体验一致。
- 代价：产物没有节点身份 → 入库/版本/引用/失效全要另造；跨会话复用难；`render --images` 这类文件约定仍然要单独维护。

### 方案 C（最小过渡，2 天内可落地）

在现状上补三件事，先止血：

1. `comfy_generate_image` 增加 `attach_to: { nodeId, field }`（内部复用 handler 那两行：写 `values[field]`，不删节点或删节点都行，但必须保留 owner 的 kind/fields）。
2. `runRender` 加守卫：`nodeId` 指向非 media 节点时**直接报错**（`nodeId 指向 entity 卡，请用 attach_to`），杜绝毁卡。
3. 把 handler 里的生成写回改成调同一个函数，UI 与 agent 共用一条路径。

> 建议：**C 先做，A 作为目标态排期**。B 不建议——它会把「产物不可引用」固化成架构。

---

## 6 今天就能改的具体条目

| # | 改动 | 落点 |
|---|---|---|
| 1 | `comfy_generate_image` 增 `attach_to`（nodeId + field），生成后写 owner 字段并保留节点结构 | `lib/index.js` 工具 schema + `runRender` |
| 2 | `runRender` 拒绝 `nodeId` 指向非 media 节点 | `lib/index.js:4690` 前 |
| 3 | `POST /canvas/node/<id>/generate` 改为调用带 `attach_to` 的同一函数（删掉 11478-11482 的复制逻辑） | `lib/index.js:11465-11483` |
| 4 | novel-art / novel-characters 的 SKILL 加一条可执行步骤：「生成场景图 = `comfy_generate_image({ prompt: <image.prompt>, attach_to: {nodeId: 卡id, field:'image'} })`」 | `skills/novel-art/SKILL.md:99`、`skills/novel-characters/SKILL.md:197` |
| 5 | owner 解析失败改**硬失败**（或显式要求 `standalone:true`），不许静默 | `lib/index.js:8092-8106` |
| 6 | `ref_nodes` 解析支持 owner 字段（按 `nodeId + field` 取路径） | `lib/index.js:3768-3782` |
| 7 | cut-image 的 `ratio/width/height` 硬编码 16:9 /1344×768 改成读项目 `aspectRatio` | `lib/index.js:11655` |
| 8 | art `generate` 的 1344×768 改成按画幅推导（`canvas.json:91-99`、`185-193`） | 两个 skill 的 canvas.json |
| 9 | 卡片图记 meta（model/tier/seed/尺寸/版本），否则「重出这一张」没有依据 | `lib/index.js:11482` 附近 |

---

## 7 验收清单（改完逐条断言）

1. 让 agent 生成场景图 → `canvas_list_nodes` **不新增** `kind=image` 节点；卡 `values.image` 有值且文件存在。
2. 紧接着跑 `plan.mjs --html` + `canvas_apply` → `values.image` **仍在**（`mergePlanValues` 的 media 分支）。
3. 用该卡图跑 `comfy_generate_video` → 返回 `warnings` 里没有「未传 ref_nodes」，且 ComfyUI trace 有参考图上传。
4. `comfy_generate_image({ nodeId: <卡 id> })` → **报错**，卡结构不变。
5. 改名 / 复制会话后重新生成 → owner 仍能命中（或明确硬失败并给出修复指令），不再静默无产物。

---

## 8 未验证

- 没有真机跑 ComfyUI：所有结论来自代码路径、handler 分支与产物节点形状，不是端到端实测。
- 没有在浏览器里点 `generate` 按钮复现视觉效果；「卡片图」的呈现方式（mediaCover）是按 `canvas.json` 的 `card` 声明推断的。
- 「agent 实际选了哪条路径」是推断：依据是工具描述（`8186`）与 skill 文本（`155`、`197`）的冲突，没有抓会话日志。要确诊，可看用户那次产物节点的 `params`：`kind=image` + `params.workflow/capability` 说明走了 A；`kind=entity` + `values.image` 说明走了 B。
- 未评估方案 A 的迁移成本（旧数据里 `values.image` 是裸路径，需要兼容读）。
