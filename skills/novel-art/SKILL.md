---
name: novel-art
version: 2.0.0
description: |
  给 AI 短剧出美术设定集（场景 + 叙事道具）：场景的设计意图、一致性锚点、光照时段变体、
  空景提示词；道具的戏剧功能、状态变体、尺度参照、白底无手提示词。
  产出 art.json + Markdown + 单页评审报告（含导出 JSON）。
  为 AI 生成而设计，不是实拍——环境和道具都是生成资产，交付的是让它们跨集长一样的一致性方案；
  10 道质量门全部由脚本确定性检查（锚点 3–5、无人无手、白底可抠、尺度短语、提示词英文……）。
  有 novel-outline 的 outline.json 就用 seed 预填场景清单与出现集。
  零依赖、零 API key、不出图——交付的是提示词，出图在下游。
  Use when asked to 场景设定、出场景、环境设定集、场景一致性、scene bibles for AI short drama。
allowed-tools:
  - Read
  - Write
  - Bash
  - Task
  - Glob
triggers:
  - novel-art
  - 美术设定
  - 场景设定
  - 场景道具
  - 出场景
  - 道具设定
  - 环境设定
  - scene bible
  - prop sheet
metadata:
  license: Apache-2.0
  requires:
    bins:
      - node          # >= 18，只用标准库，无 npm 依赖
  runtimes:
    - claude-code
    - codex
---

## novel-art

给 AI 短剧出**美术设定集**：场景 + 叙事道具。**前提刻在骨子里：这是 AI 生成，不是实拍**——没有堪景搭景置景采买，环境和道具都是要被生成几十次还得长一样的资产，所以交付物全部围绕一致性：

| 交付 | 解决什么 |
| --- | --- |
| 一致性锚点（每景 3–5 个） | 观众靠它认场景，QC 靠它核对生成镜头有没有漂 |
| 光照时段变体 | AI 换时段是重新生成不是重新打灯，每个状态落成完整提示词 |
| 空景出图提示词 | 环境和角色是两层资产，参考图里混进人，一致性全毁 |
| 变体机制（variantOf） | 生成新景便宜，但变体复用母场景资产更一致 |
| 道具状态变体 | 皮箱的合上与打开是两张参考图——道具有状态弧，场景没有 |
| 道具尺度参照 | AI 经常把手持道具画成家具尺寸，提示词必须带尺度短语 |
| 道具白底无手 | 道具图要被贴进各种镜头，必须可抠；拿着道具的手是最常见污染 |

`{baseDir}` = 本文件所在目录。脚本 `{baseDir}/scripts/novel-art.mjs`，零依赖，`node` 直接跑。

**边界（不做的事）**：不做分镜、不写剧本、不管角色（`novel-characters` 的活）、不排大纲（`novel-outline` 的活）。**道具只收叙事道具**（有特写、跨集、承载剧情的，通常 3–8 件）——场景陈设归场景锚点，一次性手部道具镜头级提示词解决，都不单独建资产。

---

### Step 0 — 定输入

三种输入，优先级从高到低：

1. **outline.json**（novel-outline 的产出）——最优，场景清单、出现集、承载爽点、复用方案都是现成的
2. 小说原文——自己归纳场景清单（主舞台优先，参考 novel-outline 的主场景上限思路：别贪多）
3. 用户手写的场景清单

有 cast.json（novel-characters 的产出）也带上——校验「提示词不含角色名」要用。

### Step 1 — seed 骨架（有 outline.json 才有这步）

```bash
node {baseDir}/scripts/novel-art.mjs seed <outline.json> > <workdir>/art.json
```

确定性搬运：场景 id/名称/主场景标记/出现集/承载爽点，带复用方案的场景会有 `seedNote` 提示做成变体。**这些事实不要让模型重新想一遍。**

没有 outline.json 就自己按 `references/schema.md` 建清单。

### Step 2 — 逐场景填设定 + 提取叙事道具

每个场景一份，能并发就并发。每份任务拿到：

- `{baseDir}/references/scene-pass.md` 和 `{baseDir}/references/schema.md`（读它们，照着做）
- 该场景的骨架 + 原文/大纲里关于这个空间的全部信息
- **同批其他场景的名字**（空间气质要区分开，别都写成同一种破旧）

核心要求都在 scene-pass.md 里，最重的三条：锚点要**可画可认可核对**（「补丁船篷」是锚点，「陈旧的氛围」是形容词）；光照状态**从分集反推**，不写用不上的全家桶；**能做变体就别开新景**。

**叙事道具优先吃大纲**：`outline.json` 从 1.1.0 起带 `props`，`seed` 会把道具表连同「承载什么」「托起哪几个爽点」「哪几集出现」一起搬过来，这一层只填设计字段（尺度、锚点、状态变体、白底提示词）。**大纲没有 props 就从原文提取**，那时这步是模型的活：只收**有特写、跨集出现、承载剧情**的，通常 3–8 件，跟主角数量一个量级。每件按 `references/prop-pass.md` 填：戏剧功能、锚点、状态变体、尺度、白底无手提示词。皮箱这种「跟人走的道具」就该在这——塞进场景锚点和角色画像都不对。

**画布**（本步产物立刻落画布，不是最后一次性导出）：场景设定与道具填完之后生成 plan 并投影——

```bash
cd <输出目录>
node {baseDir}/scripts/plan.mjs <剧名>-art.json --out canvas-plan.json
```

```js
场景卡/道具卡带 `generate` 描述，画布上有「生成场景图 / 生成道具图」按钮；生成结果写回卡片的 `image` media 字段。

canvas_apply({ planPath: '<输出目录>/canvas-plan.json', dryRun: true })  // 先看「将创建 N / 更新 M」
canvas_apply({ planPath: '<输出目录>/canvas-plan.json' })                // 每场景/每道具一个卡
canvas_get({})   // 断言：③ 场景卡 的 entity 节点数 == 场景数，③ 道具卡 == 道具数，标题 S01 渡船船舱 / P01 旧皮箱 …
```

**生成场景图 / 道具图（agent 侧）**：调 `comfy_generate_image({ prompt: 卡里的空景提示词, attach_to: { nodeId: 卡节点 id, field: 'image' } })`——结果直接写回卡片媒体字段，不产生散图（本次渲染节点标为辅助产物）。画布上的「生成场景图」按钮走同一条写回语义（`generate.targetField`）。

**不要手写 `canvas_put`**：节点由 `plan.mjs` 确定性产出（一个场景一个 `entity` 节点 key `art:scenes[i]`，一个道具一个 `entity` 节点 key `art:props[i]`；锚点 / 光照 / 状态是卡里的只读列表字段，不拆节点）。数量对不上就修 JSON 重跑 plan，别手工补节点。

这一步报告还没 render，plan 里的 `page` 节点是 `optional`——`canvas_apply` 会给一条「找不到 HTML，按 optional 跳过」的 warning，卡片照常投影，**这是正常的**；Step 4 用 `--html` 重跑就补上。不要因为它跳过就删 page 节点。

字段按**该条数据里真实存在的路径**声明：没有 `lighting` 的场景就不出光照那一栏，缺 `image.negativePrompt` 的就不出反向词；声明了取不到路径的字段，`canvas_apply` 会直接以「字段路径取不到」失败。

### Step 2.5 — 拼项目画风（项目里有 style.json 才做）

`novel-art` 的规则是「画风不写进提示词」——指的是**别把某一档画风写死进数据**。项目一旦用 `novel-style` 锁定了介质与美术方向，就由这一步在生成前统一拼一遍，`art.json` 本身保持画风中立：换画风只重跑这一步，不改数据。

```bash
node {baseDir}/scripts/style-join.mjs <剧名>-art.json ../../style.json --out <剧名>-art.styled.json
```

拼接口径（`style-join.mjs`）：

| 载体 | 前缀 | 负面词 |
| --- | --- | --- |
| 场景 | `world + render + palette` | 原负面词 + `neg.defect`（+ `neg.medium`，若 `rules.sceneUsesMediumNeg`） |
| 道具 | `render + palette`（**不拼 world**，否则白底特写背后长出屋子） | 原负面词 + `neg.defect`（+ `neg.medium`） |

之后的校验 / plan / render 都用 `<剧名>-art.styled.json`；`art.styled.json` 里带 `__style` 与每条 `image.styleId / styleVersion`，换过画风一看就知道是哪一版。

**不要手改 art.json 里的 prompt 去贴画风**——那会让换画风变成逐条改数据，还会被「画风词不写进提示词」的规则拦。

### Step 3 — 校验 ⛔ 不能跳

**先把人改的字段拉回来**——Step 2 之后人可能在画布上改了设计意图 / 提示词 / 反向词 / 尺度：

```js
canvas_pull({ apply: true })   // 画布可编辑字段 → 写回 art.json（image.prompt 这类点号路径按 path 回写）
```

validate 读的是**回写后的** JSON；不 pull 就是在校验投影时的旧快照。

```bash
node {baseDir}/scripts/novel-art.mjs validate <art.json> --cast <cast.json>
```

10 道质量门全是代码。场景 + 共用 6 道：锚点 3–5、光照状态 ≥1、**无人**、提示词全英文、不含角色名（给了 --cast 才查）、变体引用完整。道具专属 4 道：**状态 ≥1**、**尺度短语写进提示词**、**反向词禁手**、**设定图纯白背景**。

**有违规逐条修，改完重跑，直到通过。**

### Step 4 — 输出与汇报

```bash
cd <输出目录>
node {baseDir}/scripts/novel-art.mjs render <剧名>-art.json --md   > <剧名>-art.md
node {baseDir}/scripts/novel-art.mjs render <剧名>-art.json --html > art-report.html
```

报告界面默认中文；用户要英文界面就加 `--lang en`（或在 art.json 顶层写 `"lang": "en"`，`--lang` 优先）。`render` 默认去 art.json 同级的 `images/<slug>-sheet.png` 找图（场景和道具都找），图在别处就用 `--images <目录>` 指过去——**本 skill 不产生这些文件**，下游出完图重跑一次 render 就能嵌进报告。报告含：KPI 带、场景清单、场景设定卡、道具清单、道具设定卡（锚点核对表 / 状态变体 / 提示词包全带复制按钮）、质量门面板、导出 JSON（下载的就是 art.json 原样）。

**报告进画布**：HTML 出来之后重跑 plan（带上 `--html`），把 `page` 节点补上——卡片按 key 幂等，不会重复创建：

```bash
node {baseDir}/scripts/plan.mjs <剧名>-art.json --out canvas-plan.json --html art-report.html
```

```js
canvas_apply({ planPath: '<输出目录>/canvas-plan.json' })
canvas_get({})   // 断言：③ 美术报告 分组里恰好 1 个 page 节点（标题「③ 美术报告」）
```

报告节点叫 `page`（`kind=page`），不是 `report`。**这一步必须给 `--html`**：此时 `page` 不再是 `optional`，文件缺失就是硬错误（`canvas_apply` 直接失败）——报告已生成却投影不出来，比一条警告更该被看见。

汇报一句话说清：几个场景（主场景/变体各几）、几件道具、锚点总数、报告路径；没过的门明说。

**不要说「已出图」**——这一步不存在了，交付的是提示词。

最终落地：

```
<输出目录>/
├── <剧名>-art.json
├── <剧名>-art.md
├── art-report.html                ← 双击就能开
├── canvas-plan.json               ← plan.mjs 产，喂 canvas_apply 投影到画布
└── images/                        ← 本 skill 不写这个目录
    └── <slug>-sheet.png           ← 下游出完图放这儿，render 会捡起来
```

---

## 三个 skill 的接力

```
novel-outline    → outline.json （什么：结构与分集）
novel-characters → cast.json    （谁：角色资产）
novel-art        → art.json     （哪里 + 手里拿的：美术资产）
```

seed 吃 outline.json 的场景与道具两块（大纲没有 `props` 时道具留空，模型从原文提取），`--cast` 吃 cast.json。三份 JSON 各自的报告都带导出按钮，改完都能喂回各自的 render/validate。

## 画布产物（本 skill 与宿主画布的契约）

机器可读的声明在同目录 `canvas.json`（节点粒度 / 字段 schema / 所属 STEP / key 规则）。运行时**只有一个执行者**：
`{baseDir}/scripts/plan.mjs` 把 art.json 展开成 `canvas-plan.json`，由插件 `canvas_apply` 投影到画布
（按 `key` 幂等，重跑同一份 plan 不产生重复节点）。逐 STEP 的动作写在 Step 2 / Step 3 / Step 4 的「画布」段里，这里不重复。

三条规矩：

- **不再手写 `canvas_put`**，统一走 plan + `canvas_apply`——AI 只调 apply、核对数量，不渲染 plan、不拼路径。
- 粒度：**一个场景 = 一个 `entity` 节点**（key `art:scenes[i]`，标题 `S01 渡船船舱`），**一个道具 = 一个 `entity` 节点**（key `art:props[i]`，标题 `P01 旧皮箱`）。可编辑的是 `summary` / `scale` / `prompt` / `negativePrompt`；锚点 / 光照 / 状态是只读 `list` 字段（`{{name}}`/`{{desc}}`、`{{state}}`/`{{prompt}}` 逐条渲染），不拆节点。报告是一个 **`page`** 节点（`kind=page`，标题 `③ 美术报告`）。
- 双向同步：可编辑字段在画布上改 → Step 3 校验前 `canvas_pull({apply:true})` 回写 `art.json`；`prompt` / `negativePrompt` 的 path 落在 `image.*` 上，回写按 path 走。只读清单重投影无条件刷新。

**验收**：`canvas_get({})` 里 **③ 场景卡** 的 `entity` 节点数 == scenes 数、**③ 道具卡** == props 数（样例《渡口》= 3 + 2），
标题形如 `S01 渡船船舱` / `P01 旧皮箱`；报告页在 Step 2 时还没 HTML（按 `optional` 跳过），**Step 4 用 `--html` 重跑后 ③ 美术报告 分组里恰好 1 个 `page` 节点**。
对不上就修 JSON 重跑 plan，不要手工补/删节点。

## 边界

- 报告界面内置中英（`--lang`，默认中文、或跟 art.json 的 `lang` 字段）；出图提示词永远英文
- **本 skill 不出图。**`image.sheet` 是给下游的版面指令，版面规格见 `references/sheet.md`
- 场景数量不设硬上限——上限在 novel-outline 的主场景门那里管；这里管的是每个资产的质量
- 道具只收叙事道具，3–8 件为宜——每多一件就多一份跨集一致性维护

## 自测

```bash
node {baseDir}/scripts/selftest.mjs
```

151 项断言，不调模型、不花额度。10 道质量门每一道都有击穿用例。改完脚本先跑这个。

## 自带样例

`{baseDir}/examples/渡口-art.json`：《渡口》三场景 + 两件叙事道具（旧皮箱、县衙旧砚）的完整设定，全部质量门通过（含对着 novel-characters 样例 cast 的角色名检查）。当质量基准，也是自测夹具。
