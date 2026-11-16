# 统一精修契约 `video.refine`：超分 / 重生成一条调用面 + 1080p 目标分辨率（设计提案 v1.0）

> 状态：**已拍板 v1.1**（2026-11-16；D1–D6 六项决策见 §0.1，尚未实施）
> 关联：[`docs/video-upscale.md`](video-upscale.md)、[`docs/video-regenerate.md`](video-regenerate.md)、[`docs/unified-tier-tool-design.md`](unified-tier-tool-design.md)、[`docs/tier-strategy-design.md`](tier-strategy-design.md)
> 证据：源码审计 [`docs/analysis/refine-contract-source-audit.md`](analysis/refine-contract-source-audit.md)（425 行，逐条 `file:line`）、社区调研 [`docs/analysis/refine-1080p-community-research.md`](analysis/refine-1080p-community-research.md)（381 行，带链接与可信度分级）

---

## 0. TL;DR（一页看完）

| 问题 | 现状 | 提案 |
|---|---|---|
| 调用面 | 两个工具、两条能力：`video_upscale`（尺寸跟源片）、`video_regenerate`（尺寸跟清单常量） | **一个工具 `video_refine` + 一个能力 `video.refine`**，尺寸只由 `target` 表达 |
| 实现切换 | 换实现=换清单，但**两种清单的尺寸语义不同**，调用方必须记住「我在用哪一类」 | 清单统一声明 `refine.output.sizing`（`factor`/`target`/`grid`）+ `refine.redraw`，**同一调用换清单不改语义**；配置面（pin/tier/preferred family）换实现 |
| 1080p | 重生成能出精确 `1920×1080`（但只 quality 一档、会重画、121–362 帧护栏）；超分**只能** `1920×1088`（`snap32`） | 命名目标表（720p/1080p/1440p/2k/4k）统一口径；**默认 `keep` = 1920×1088 / 1088×1920**（零裁切、零重采样）；**`fit=cover` = 精确 1920×1080 / 1080×1920**（居中裁 ≤8 px） |
| 1080p 的难点 | 交付尺寸是**图里的常量**（`OpenH3RegenFinish.crop = "auto (1088 -> 1080, …)"`，无注入点）⇒ 每加一个目标就要加一张图 | 把 `crop` 变成**可注入量**（新增 `crop` 注入点 / 纯像素裁切节点）⇒ 「新增 1440p」变成加一行目标表，不是加清单 |
| 兼容 | — | 旧**工具与能力**保留（参数表/output schema 不变）；用户自建**旧清单块**读兼容（归一化）；内置 8 份清单与对应断言 **P0 一次性迁移**；旧 `params` 键双写一个 minor 版本 |

**一句话**：不是把两个工具合并成一个名字，而是把「尺寸从哪来」从**实现细节**提升为**契约的一等公民**（`sizing`），再让 `target`（人类语言）→ `sizing`（实现能力）→ `delivery`（交付事实）这条链在**一个纯函数**里闭合；1080p 不过是目标表里的一行，但要精确到 `1920×1080` 需要显式 `fit=cover` 换一次裁切。

### 0.1 决策记录（2026-11-16 拍板）

| # | 决策 | 结论 |
|---|---|---|
| D1 | 能力/工具命名 | **`video.refine` + `video_refine`**；旧 `video_upscale` / `video_regenerate` 保留参数表与 output schema 一个 minor 版本 |
| D2 | 1080p 交付口径 | **默认 `keep`（1920×1088 / 1088×1920）**，精确 `1920×1080 / 1080×1920` 用显式 `fit=cover`（裁 8 px） |
| D3 | 缺省策略 | **不自动跨类**：选超分工作流就只超分、选重画工作流才重画；缺省落到 `preserve`，重画必须显式 `strategy=regenerate`（或配置指向重画清单） |
| D4 | 重画产物审查 | **不进逐镜自检门**；产物打 `needsReview=true`，交付卡强制提示抽帧核对（身份/口型/构图/画面文字） |
| D5 | 混尺寸拼接 | **警告 + 新增 `video_concat(conform:'1080p')`**：只警告不阻断，成片阶段统一裁一次 |
| D6 | 红果送审档 | **不内置**；交付前由外部脚本处理（1080×1920 conform、24→25/30 fps、码率/音频/时长校验），见 §5.7 |

---

## 1. 现状与问题（证据见附录 A）

### 1.1 两条能力已经是「同一套壳、两套内核」

入参校验、档位解析、上传、提交、落画布、作废片段批准几乎逐行同构；分歧集中在两处：

| 分歧 | `video.upscale` | `video.regenerate` |
|---|---|---|
| 尺寸来源 | 源片推出：`factor`（源×N）/ `short-side`（目标短边回注），允许 `target_width` 事后收敛 | 清单常量：`regenerate.targets.{graph,delivery}`，**调用方没有任何尺寸入口** |
| 图注入 | `source_video`、`out_width`、`out_height`、`out_short_side`、`prefix` | 视频入口：`source_video`、`prompt`、`width`、`height`、`seed`、`audio_mode`、`steps`、`start_sigma`、`prefix`；latent 入口：`latent_file` 取代 `source_video`，**无 `audio_mode`** |
| 交接物 | 无 | `handoff = auto/latent/video`（第二份清单、手写解析、绕过解析器且不过滤 `internal`） |
| 分块 | `chunking = caller/internal` + 像素-帧预算 + 切口 | 无（长片直接报错要求拆镜） |
| 提示词 | 无 | 必需（缺则报错） |
| 产物校正 | 无（信规划值） | `probeMp4` 校正交付尺寸/帧数并告警 |
| 交付护栏 | 无 | 24fps、121–362 帧、必须有 prompt（分布外直接报错） |

### 1.2 1080p 今天为什么「重生成能精确、超分不能」

```
源 1344×768（H3 1.75:1）
  ├─ 超分 ×2 → 2688×1536，target_width=1920 → 高 1097 → snap32 → 1088 ⇒ 1920×1088
  └─ 重生成   → 图内渲染 1920×1088，Finish 裁掉 8 行 → 1920×1080（精确）
```

- `1920×1088` 不是实现偷懒，是**网格的必然**：H3 VAE 空间 16× + DiT `patch_size=(1,2,2)` ⇒ 像素 32 网格；`1080/32 = 33.75` 不在网格上，`1088 = 34×32` 才是。上游 Open-H3 官方参考代码的分辨率表就是 `"1080p": (1088, 1920, 1080)`——**按 1088 行计算、只保留中心 1080 行**（附录 B §4）。
- 但精确 `1920×1080` 目前**只能**从重生成拿，而重生成：只 `quality` 一档、**会重画内容**、要求源片 24fps + 121–362 帧 + 必须有 prompt、2K 实测 ≈557 s/镜。想「保内容地出 1080p」今天做不到。
- 更根本的问题：**1080p 的 1088→1080 裁切写死在图的节点参数里**（`OpenH3RegenFinish.crop = "auto (1088 -> 1080, 2176 -> 2160)"`），`params` 里没有 `crop` 注入点。⇒ 想支持 1440p，只能**再加一张图**。

### 1.3 结构性问题（统一契约要一次收口）

1. **一个 tool 只解析出一份实现**：`resolveTieredManifest` 返回单份 `manifest`；「一个调用 + 多份清单」的唯一先例是 handoff，而它是手写的一段（不过滤 `internal`、不吃 pin/preferred），与解析器规则冲突。
2. **校验器「不得互串」是单向的**：`regenerate` 清单带 `upscale` 块会被拒；`upscale` 清单带 `regenerate` 块**不会被拒**（实测）。两块并存的过渡期必须双向互斥。
3. **JSON Schema 落后一代**：`schemas/workflow-manifest.schema.json` 的 capability 枚举里没有 `video.regenerate`，也没有 `regenerate` 块定义——契约层已是「手写校验器 + JSON Schema」双源漂移。
4. **目标尺寸有 4 份副本**：清单 `targets` / `smoke-regenerate.mjs` 硬编码表 / `e2e-b-handoff.mjs:40` 硬编码 `TARGETS` / skills 文案。加一个目标要改四处。
5. **门的字符串豁免名单有 5 处**，其中逐镜自检门**已经漏了 `video.interpolate`**（只排除 upscale/regenerate）——统一能力时若不重排，必被错门拦或错放。
6. **`settings.delivery` 六个枚举值零代码消费**：只进校验/配置卡/UI/集制作包 schema，靠 skill 文字分派。`video.refine` 是第一个可以真正读它的地方。

---

## 2. 统一契约

### 2.1 三层边界（沿用 `unified-tier-tool-design.md`）

```
能力 capability        →  档位 tier        →  实现 manifest
video.refine              fast/balanced/quality   real-esrgan-x2 / seedvr2 / relayvsr / open-h3-regenerate…
   ↑ 调用面只说「目标分辨率」                        ↑ 只在配置面出现（pin / tier / preferred family）
                      ↑ 调用面只说档位（缺省 quality）
```

**调用面永不出现 workflow id。** 「通过设置不同的工作流清单来切换」= 配置面把档位/家族指向另一份清单，**调用不变**；返回值里说明这次实际用了哪一类实现（`sizing` / `redraw`），但**不暴露 id**（id 只进 `comfy_list_workflows` 的诊断段）。

### 2.2 能力与工具

| 项 | 新 | 旧（别名期，1 个 minor） |
|---|---|---|
| 能力 | `video.refine` | `video.upscale` / `video.regenerate` 保留为**旧能力**（只为读旧清单/旧脚本），运行时归一化为 refine 语义 + deprecation warning |
| 工具 | `video_refine({ video_node, target?, fit?, strategy?, tier?, … })` | `video_upscale` / `video_regenerate` **保留参数表与 output schema 不变**，execute 改调统一 runner 并按旧形状回填（`plan.{natural,delivery,factor,shortSide,maxEdge,sizing,align,warning}`；短边形态仍**省略** `factor` 键）；`_internals.runUpscale/runRegenerate` 保留为薄包装（`e2e-upscale-shortside.mjs` 的探针通道要靠它） |
| `comfy_render` | 新增 `video.refine` 分支（转调 refine runner） | 旧两能力保留分支，返回「请改用 video_refine」 |

```js
video_refine({
  video_node,                  // 必填：画布上的视频节点
  target,                      // '720p'|'1080p'|'1440p'|'2k'|'4k' | '1920x1080' | {width,height} | '2x'|'4x' | 省略=实现默认
  fit,                         // 'keep'（默认）| 'cover'   ← 只影响「是否裁到精确框」
  strategy,                    // 'preserve'（默认，绝不重画）| 'regenerate'（会重画）| 'auto'（只在 preserve 池里挑；D3：不自动跨类）
  tier,                        // 缺省 quality
  prompt,                      // regenerate 用；缺省沿用源节点记录的 prompt
  handoff,                     // regenerate 用：'auto'|'latent'|'video'
  start_sigma, steps, seed,    // regenerate 用
  chunk_frames,                // preserve 用（按像素-帧预算自动分块；显式值优先）
  title, group, nodeId,
})
```

返回（宿主 schema 子集限制：**不允许 null / 联合类型**，缺失用 `0`/`''`）：

```js
{
  ok, nodeId, media, absPath, bytes, backend,
  refine: {
    strategy, sizing,            // 'preserve'|'regenerate' ; 'factor'|'target'|'grid'
    targetLabel,                 // '1080p'
    deliveryWidth, deliveryHeight,
    exact,                       // true = 交付＝精确框（1920×1080 / 1080×1920）
    cropX, cropY, cropW, cropH,  // 0,0,0,0 = 未裁切
    factor,                      // 0 = 非倍率实现
    handoff,                     // '' = 非重生成
    chunks,
  },
  warnings, error,
}
```

### 2.3 清单块 `refine`（草案）

```jsonc
{
  "id": "video-upscale-seedvr2-3b",
  "capability": "video.refine",
  "tier": "quality",
  "group": "seedvr2",              // 家族 = 配置面的选择单位（pin / preferred 都吃家族名）
  "priority": -20,
  "estSeconds": 483,
  "requiresNodes": ["SeedVR2Preprocess", "..."],
  "assets": { "seedvr2_dit": { ... } },
  "params": {                      // 注入点：沿用现有四种形态（scalar / video / image / audio；模板只是 scalar 值里的 ${}）
    "source_video": { "inject": "scalar", "to": { "node": "1", "field": "file" } },
    "out_width":    { "inject": "scalar", "to": { "node": "3", "field": "width" } },
    "out_height":   { "inject": "scalar", "to": { "node": "3", "field": "height" } },
    "crop_x":       { "inject": "scalar", "to": { "node": "14", "field": "x" } },       // 14 = 图内新增 ImageCrop（挂 CreateVideo.images 上游）
    "crop_y":       { "inject": "scalar", "to": { "node": "14", "field": "y" } },
    "crop_w":       { "inject": "scalar", "to": { "node": "14", "field": "width" } },
    "crop_h":       { "inject": "scalar", "to": { "node": "14", "field": "height" } },
    "prefix":       { "inject": "scalar", "to": { "node": "13", "field": "filename_prefix" } }
  },

  "refine": {
    "input":   { "accepts": ["video"] },            // 或 ["video","latent"]（latent 交接）
    "redraw":  false,                               // ★ 是否重画内容：决定 strategy 归属与产物审查要求
    "prompt":  { "required": false },
    "output": {
      "sizing": "target",                           // ★ factor | target | grid
      "default": { "factor": 2 },                   // 不传 target 时的默认（= 源×2，与今天行为一致；也可 {"shortSide":1088}）
      "factor": 0,                                  // sizing=factor 必填 >0
      "shortSideOnly": false,                       // 历史 short-side 形态：只注入短边（out_short_side），交付仍按目标表
      "align": 2,                                   // ★ 实现能接受的最小对齐粒度（2|4|8|16|32；必须整除 32）
      "maxEdge": 0,                                 // 长边上限（0=不限）
      "catchUp": false,                             // sizing=factor 时：倍率是否够到 target（natural ≥ 目标）
      "crop": "graph",                              // ★ graph | builtin | none（cover 是否需要/可用裁切）
      "grids": {}                                   // sizing=grid 必填：{"1080p":{"graph":[1920,1088],"delivery":[1920,1080]}, …}
    },
    "temporal": { "fps": 0, "fpsTolerance": 0.02, "minFrames": 0, "maxFrames": 0 },  // 0=不限（preserve 无护栏）
    "chunking": "internal",                         // caller | internal
    "audio": "passthrough"
  }
}
```

字段语义（3 个正交维度，**别混**）：

| 维度 | 字段 | 取值 | 谁决定 |
|---|---|---|---|
| 尺寸从哪来 | `output.sizing` | `factor` = 源×N（像素 CNN / 参考帧扩散）<br>`target` = 按目标尺寸渲染（SeedVR2 短边语义 / 先重采样再让模型工作）<br>`grid` = 固定命名网格（扩散精修：训练分布要求） | 实现（清单声明），**工具不猜** |
| 会不会重画 | `redraw` | `false` / `true` | 实现（模型性质） |
| 显存归谁管 | `chunking` | `caller` = 逐帧独立，外层可按预算切开再拼回<br>`internal` = 自带跨帧时间窗，外层不切 | 实现 |

> **为什么必须分成三个字段**：社区调研的结论是「没有任何成熟工具把 factor / short-side / fixed-grid 统一成一个 width/height 参数」（附录 B §6）——ComfyUI 拆成 5 个节点、HandBrake 用「宽高 + modulus」、各家模型封装各自不同。**同一模型换封装，尺寸语义就不同**（SeedVR2 社区包 = 目标短边；ComfyUI 原生模板 = 倍率 + 预缩放）。所以统一契约的形态必须是「一个 tool + 显式 sizing 模式 + 实现自报能力与上限」，而不是让工具去猜。

### 2.4 注入点契约（fail-closed）

| 条件 | 必须存在的注入键 | 校验 |
|---|---|---|
| `sizing=factor` | `out_width`、`out_height` | 缺 → 拒 |
| `sizing=target` | `out_width`、`out_height` | 缺 → 拒 |
| `sizing=grid` | `out_width`、`out_height`（图内网格）、`crop_x/crop_y/crop_w/crop_h` 或声明 `crop:"builtin"` | 缺 → 拒 |
| `output.crop="graph"` | `crop_x/crop_y/crop_w/crop_h` | 缺 → 拒（否则 `fit=cover` 会静默不生效） |
| `prompt.required=true` | `prompt` | 缺 → 拒 |
| `input.accepts` 含 `latent` | `latent_file` | 缺 → 拒 |
| 任意 refine | **不得**声明 `resolutionLock` | 拒（生成侧两阶段放大不属本能力） |
| `capability=video.refine` | **不得**声明旧块 `upscale`/`regenerate` | 拒（旧块只允许出现在**旧能力**清单里，见 §5.1） |
| 任意清单 | `params.*.to.node` 必须出现在该清单的 `graph` 里 | 拒（现在缺失要到渲染期 `setField` 才抛错——这条正是 §3.3 插节点方案的护栏） |

**注入点不声明 = 值被静默丢弃**（现有 `buildGraphFromManifest` 只遍历清单声明的 `params`）——所以上面每条都必须在校验器里 fail-closed，不能靠 runner 传超集兜底。

### 2.5 尺寸解析：一个纯函数 `planRefine()`

取代 `planUpscale` + `resolveRegenerateTarget` + `planRegenerate` 的目标解析部分（`lib/upscale.js` / `lib/regenerate.js` 的其余函数——分块、切口、handoff、`probeMp4`——原样保留）。

```js
planRefine({
  source: { w, h, frames, fps },
  request: { target, fit, strategy },     // 调用面原样
  impl: manifest.refine,                  // 归一化后的实现声明
}) => {
  sizing,                                 // factor | target | grid
  target: { label, shortSide, box },      // 命名目标的规范解（'' = 实现默认）
  render: { w, h },                       // **注入实现的目标尺寸**（factor = keep/fill 尺寸；target = 同；grid = 图内网格）
  natural: { w, h },                      // 该实现的「天然上限」（factor = 源×factor；target = maxEdge 压回后；grid = graph）
  factor,                                 // 0 = 非倍率实现（保留旧键双写与 e2e 断言）
  delivery: { w, h },                     // 交付尺寸（= render，或 cover 裁切后）
  crop: { x, y, w, h } | null,            // cover 的裁切矩形（居中）
  exact,                                  // delivery == box
  feasible,                               // 'exact' | 'approx' | 'no'
  guards: { ok, errors, warnings },       // 帧率/帧数/prompt/倍率充足性
  chunkPlan,                              // 只有 chunking=caller 才有
  warnings,                               // 比例畸变、插值告警、护栏提示
}
```

> `render` 与 `natural` 别混：**factor 类实现注入的是「预缩放尺寸」（render）**，模型天然只会给 `natural`；
> `natural ≥ delivery` 是「不是纯插值」的判据（`natural < 大于交付` 时写告警，§2.6①）。

### 2.6 三种 sizing 的统一语义

```
① factor（源×N）
   natural  = 源 × factor（模型天然上限；按 32 对齐后与源同比例）
   render   = keep 尺寸或 fill 尺寸（注入预缩放尺寸，模型在其上跑）
   delivery = render（keep）或 render 裁切后（cover）
   可行性   = natural ≥ delivery ⇒ 真放大；否则"只是插值"，写 warnings（不拦——插值放大仍是合法诉求）
   注意     = 降采样会削高频（本仓库实测 5376→4032 细节 2352→2268 px）；优先「按目标渲染」

② target（按目标渲染）
   natural  = maxEdge / minShortSide 约束下的上限
   render   = keep 尺寸（1080p ⇒ 1920×1088）或 fill 尺寸（cover 且 keep 装不下框时）
   delivery = render（keep）或 render 裁切后（cover）
   可行性   = 受 maxEdge 限制；超出 → 压回 + warnings（不静默）
   注意     = 这是「1080p 最干净」的形态：模型在交付尺寸上工作，没有事后重采样

③ grid（固定命名网格）
   natural  = grids[target].graph
   render   = grids[target].graph（或 default）
   delivery = grids[target].delivery（= 精确框）
   可行性   = target 必须命中 grids 名字（大小写敏感）；不命中 → 'no'（换实现或换目标）
   注意     = exact 由裁切保证（1088→1080），裁切必须可注入（§2.4）
```

### 2.7 交付网格（全局唯一的 32 对齐口径）

**所有 refine 产物的交付尺寸按同一张表算**（与实现无关），保证同项目可拼接：

| 目标 | 短边 | 横屏框（精确） | 竖屏框（精确） |
|---|---:|---|---|
| `720p` | 720 | 1280×720 | 720×1280 |
| `1080p` | 1080 | **1920×1080** | **1080×1920** |
| `1440p` / `2k`（别名） | 1440 | 2560×1440 | 1440×2560 |
| `4k` | 2160 | 3840×2160 | 2160×3840 |

`fit=keep` 的交付（按源比例 + 双轴 32 对齐；`720p` 同样会 snap 到 736）：

| 源 | 720p | 1080p | 1440p | 4k |
|---|---|---|---|---|
| 1344×768（1.75，H3 横） | 1280×736 | 1920×1088 | 2528×1440 | 3808×2176 |
| 768×1344（0.571，H3 竖） | 736×1280 | 1088×1920 | 1440×2528 | 2176×3808 |
| 2560×1440（16:9，2K 重生成产物） | 1312×736 | 1920×1088 | 2560×1440 | 3872×2176 |
| 832×480（1.733，fast 横） | 1280×736 | 1888×1088 | 2496×1440 | 3776×2176 |

> `keep` 的长边对齐会带来 ≤0.9% 的各向异性（1.75 → 1920/1088 = 1.7647）。这是「跨实现尺寸统一」的代价，写进 warnings 如实报告。若用户要求零畸变，用 `align.longEdge='exact'`（见 §9 D2）——代价是不同实现可能给出 1904×1088 与 1920×1088 两种尺寸。

`fit=cover` 的交付恒为**精确框**。是否能用「keep + 裁」取决于**逐格判据** `keep.w ≥ box.w && keep.h ≥ box.h`（注意：1080p 能覆盖是 32 圆整的巧合，1440p/4k 覆盖不了）：

| 源 | 目标 | 路径 | 渲染 | 裁切 | 构图损失 |
|---|---|---|---|---|---|
| 1344×768 | 1080p | keep + 裁 | 1920×1088 | 上下各 4 行 | 0.74% 高 |
| 1344×768 | 1440p | **fill + 裁** | 2560×1472 | 上下各 16 行 | 2.2% 高 |
| 1344×768 | 4k | **fill + 裁** | 3840×2208 | 上下各 24 行 | 2.2% 高 |
| 768×1344 | 1080p | keep + 裁 | 1088×1920 | 左右各 4 列 | 0.74% 宽 |
| 768×1344 | 1440p | **fill + 裁** | 1472×2560 | 左右各 16 列 | 2.2% 宽 |
| 768×1344 | 4k | **fill + 裁** | 2208×3840 | 左右各 24 列 | 2.2% 宽 |
| 832×480 | 1080p | **fill + 裁** | 1920×1120 | 上下各 20 行 | 3.6% 高 |

**`cover` 的两条实现路径**（`planRefine` 逐格判定，并把路径写进返回值）：

| 路径 | 条件 | 做法 | 代价 |
|---|---|---|---|
| **keep + 裁切**（优先） | `keep` 两边都 ≥ 精确框 | 渲染 keep 尺寸 → 居中裁到框 | 零重采样；**与同 target 的 `keep` 产物裁切后逐像素一致**（1.75 源裁 8 px） |
| fill + 裁切 | `keep` 有一边 < 框 | 渲染到「铺满框」的尺寸 → 居中裁到框 | 多渲 0.4%–3% 像素、裁 32–40 px |

> 反面教材：如果把「keep 一定覆盖框」当默认假设写死，1440p/4k 会算出负裁切量。判据必须是逐格的。

### 2.8 产物核对：一律 probe 回写（含 preserve 侧）

现状只有重生成做 `probeMp4` 校正（`lib/index.js:4171-4183`），preserve 侧「信规划值」——但 refine 的 `exact` / `crop` 语义**必须**用产物核对，否则「交付 1920×1080」只是声明：

1. 产物落盘后 `probeMp4` 读真实宽高/帧数；
2. 与 `planRefine.delivery` 不一致 ⇒ 以产物为准记账 + 追加 warning（沿用重生成的既有文案口径）；
3. `exact` 以**产物**为准写进 `params.refineExact`（不是以规划为准）；
4. 音轨存在性也核（preserve 侧「音频从不经过模型」是承诺，要可验证）。

---

## 3. 1080p 支持设计（本文档的主要目标）

### 3.1 能力矩阵：8 份清单在 1080p 上的表现

| 实现（清单） | sizing | redraw | 1080p keep | 1080p cover（= 精确 1920×1080） | 代价（124 帧，本机实测/声明） |
|---|---|---|---|---|---|
| `real-esrgan-x2`（现 `video-upscale-x2`） | factor 2 | ✗ | 1920×1088（×2 后缩） | 1920×1080（裁 8 行，纯像素） | ≈262 s（与目标无关：模型在源×2 上跑） |
| `real-esrgan-x4` | factor 4 | ✗ | 同上（更贵、无收益） | 同上 | ≈241 s（口径待重测，见 §7 R7） |
| `seedvr2-3b`（迁移后 `sizing:target`；现为 `factor:2`） | **target** | ✗ | 1920×1088（模型在目标尺寸工作） | 1920×1080（裁 8 行） | ≈483 s（目标像素量驱动） |
| `relayvsr-x2` | factor 2 | ✗ | 1920×1088 | 1920×1080（裁 8 行） | ≈25 s（口径待复核） |
| `relayvsr-x4` | factor 4 | ✗ | 1920×1088 | 同上 | ≈83 s |
| `open-h3-regenerate-2k` | grid | **✓** | —（网格即精确） | **1920×1080（图内 1088→1080）** | ≈310 s（按 2K 557 s × 像素比 0.56 外推，**未实测**） |
| `open-h3-regenerate-2k-solattn` | grid | ✓ | — | 同上 | 同上 |
| `open-h3-regenerate-2k-latent`（internal） | grid | ✓ | — | 同上 | ≈540 s（latent 交接，B 臂实测 2K） |

> 竖屏 9:16 时：keep = `1088×1920`，cover = `1080×1920`，grid = `1080×1920`。

### 3.2 三条路线，怎么选

| 诉求 | 路线 | 调用 | 交付 |
|---|---|---|---|
| 保内容、只想更清晰（推荐先试） | preserve + keep | `video_refine({ video_node, target:'1080p' })` | 1920×1088（零裁切、零重采样） |
| 交付链硬要求标准 1080p | preserve + cover | `video_refine({ video_node, target:'1080p', fit:'cover' })` | 1920×1080（裁 8 行） |
| 要更实的纹理/小字，接受重画 | regenerate（grid 原生精确） | `video_refine({ video_node, target:'1080p', strategy:'regenerate' })` | 1920×1080（图内 1088 裁剪） |

**默认不给精确框**，理由（附录 B §7）：

1. 平台不查分辨率：抖音开放文档只写下限 720p；「1080×1920」是 9:16 的算术，不是规则（C 级，需人工复核）。
2. 1920×1088 只多 0.74% 像素，客户端自会缩放；**零裁切、零重采样**。
3. 「渲更大再降采样到 1080」只有削高频的代价，没有收益。
4. 若逐镜 cover，源比例不一致时会有取景漂移；**成片阶段裁一次**更稳（D5 已拍板：`video_concat(conform:'1080p')`，P2 实施）。

### 3.3 1080p 能力的关键修复：交付尺寸必须可注入

今天 `grid` 的 `1088→1080` 是图节点里的**硬编码字符串**（`crop: "auto (1088 -> 1080, 2176 -> 2160)"`），没有注入点。三种修法，推荐第 1 种：

| 方案 | 做法 | 优点 | 风险 |
|---|---|---|---|
| **① 新增 `crop_*` 注入点 + 图内纯像素裁切节点**（推荐） | 在每份 refine 清单的 **`CreateVideo.images` 上游**插一个 `ImageCrop`（只改 CreateVideo 的那一条边），模板默认写满画面（`x:0,y:0,width:"${out_width}",height:"${out_height}"`）；cover 时由 `crop_*` 注入覆盖。`grid` 实现则校验 `OpenH3RegenFinish` 是否接受 `crop="none"`，接受则统一走同一注入点 | 任意目标都能精确；不改第三方节点；裁剪纯像素、无重采样 | 节点 id 各图不同（x2/x4 用 `8`、seedvr2 用 `14`、relayvsr 用 `11`）；会碰 `smoke-upscale.mjs:463`（13 节点）/`:510`（10 节点）断言；须验 `ImageCrop` 越界的 clamp/报错语义 |
| ② runner 第二遍纯像素裁切 | 先按 keep 出片，再用 `LoadVideo→ImageCrop→CreateVideo→SaveVideo` 裁一刀 | 完全不碰现有图；最小改动 | 多一次编解码（≈秒级，画质微损）；多一个中间产物 |
| ③ 每个目标加一条网格字面量 | 复制清单，改 `crop` 字符串 | 无代码改动 | 目标数 × 清单数；正是要摆脱的现状 |

**为什么插在 `CreateVideo.images` 上游是安全的**：5 份 preserve 图都是「单一图像末端 → CreateVideo.images」（x2/x4: `5→6`；seedvr2: `11→12`；relayvsr: `8→9`），而 `[2,0]` 另有消费者（`4`/`3`/`5+7`）——只改 CreateVideo 那一条边，不会触发 `sliceUpscaleGraph` 的按引用改线（它按 `[2,0]`/`[2,1]` 找消费者），「接不上就抛错」的守卫仍由原消费者满足。

**P0 验收点（2026-11-16 已用 `/object_info` 验证）**：
1. `OpenH3RegenFinish.crop` 枚举 = `["auto (1088 -> 1080, 2176 -> 2160)", "none"]` ⇒ **接受 `none`**，`grid` 可以统一走注入的 `ImageCrop`；`auto` 只覆盖现有两个网格，新目标必须走注入。
2. `ImageCrop` 输入 = `image/width/height/x/y`（int、step 1、无对齐要求），**没有全画面默认值**（默认 512×512）⇒ 必须每次注入四个数值；越界是切片截断（不报错）⇒ 矩形要由 `planRefine` 保证落在界内。

### 3.4 1080p 代价账（供交付卡报价）

| 路线 | 单镜 124 帧 | 一集 17 镜（≈90 s，9:16） |
|---|---:|---:|
| preserve keep 1080p（×2） | ≈262 s | ≈74 min |
| preserve cover 1080p（×2 + 裁切） | ≈262 s + 秒级裁切 | ≈75 min |
| preserve keep/cover（RelayVSR ×2） | ≈25–85 s（口径待复核） | ≈7–24 min |
| regenerate 1080p（grid） | ≈310 s（外推，未实测） | ≈88 min + 重画核对 |
| 对照：regenerate 2K | ≈557 s（实测） | ≈158 min |

> 真实耗时受 GPU 与显存优化档影响；SeedVR2 1080p 在官方语境里是「4×H100 才 further support」的重活，**上线前必须真机 A/B 测一次**（§6.3 四臂）。

---

## 4. 一个调用怎么挑清单（选实现）

### 4.1 请求 → 需求对象

```js
requirements = {
  strategy: 'preserve' | 'regenerate' | 'auto',   // 缺省 preserve（绝不自动重画）
  target: { label, shortSide, box } | null,       // null = 用实现默认
  fit: 'keep' | 'cover',
  source: { w, h, frames, fps },
  hasPrompt: Boolean(prompt || srcNode.params.prompt),
  handoff: 'auto' | 'latent' | 'video',
}
```

### 4.2 候选过滤 `supports()`

| 检查 | 不过的结论 |
|---|---|
| `redraw` 与 `strategy` 匹配（`auto` 只取 `redraw=false`） | 不进候选 |
| `sizing=grid` 且 `target` 未命中 `grids` | `no` |
| `sizing=factor` 且 `natural < delivery` | `approx`（可选，写告警；插值仍合法） |
| `sizing=target` 且超出 `maxEdge` | `approx`（压回 + 告警） |
| `prompt.required` 但 `hasPrompt=false` | `no`（并提示「该实现会重画、需要提示词；请传 prompt 或改 preserve」） |
| `temporal` 护栏不满足（帧率/帧数） | `no`（错误信息给出可修法） |
| `input.accepts` 不含 `latent` 且要求 latent 交接 | `no` |
| `align` 不整除 32 | `no`（实现达不到统一交付网格） |

### 4.3 选择顺序（沿用现有解析器的序，只加过滤）

```
① cfg.pins[capability]（钉死实现；不满足需求 → 显式报错，列出「它能做什么」，不静默换）
② cfg.tiers / 用户策略选定（同上）
③ cfg.preferred family（家族优先序；在满足需求的家族里取第一个）
④ 该档候选：priority 降序 → 无 accel 优先 → id 升序
   （priority 仍是「生产默认」的唯一表达：x2=0 为默认，其余负值=备选/实验）
⑤ strategy='auto' 且 preserve 池里无可达目标 → 报错并提示「要精确/更实纹理需显式 strategy:'regenerate'（会重画）」
```

**实现方式：不要改 `resolveTieredManifest`，另写一层 `resolveRefineManifest()`。**
理由：现有解析器被 4 个能力共用，且它的 `chainOnly` 在 pin 分支就漏了过滤（`lib/index.js:2336-2341`）——照抄那条结构会让「pin 到不支持 target 的实现」静默通过。最小切入是：

```js
resolveRefineManifest(req) = {
  const first = await resolveTieredManifest('video.refine', tier, explicit, { registry })  // 原样
  const s = supports(first.manifest.refine, req)
  if (s !== 'no') return { manifest: first.manifest, resolution: first.resolution, warnings }
  // 不满足：config 路径（pin/tier-config）→ 报错（列出它能做的目标/护栏）
  //           自动路径（preferred/tier-default）→ 在候选池内按原序重选
  //           候选池空 → 报错（提示策略：preserve 无解时是否显式改 regenerate）
}
```

**D3 拍板口径**：**选超分工作流就只超分、选重画工作流才重画**——`redraw` 由清单声明，调用面不自动跨类。重画会改身份/口型/构图，这是**创作决策**，不是性能决策；自动换过去等于替用户做了「接受重画」的决定，违反「不静默换语义」的原则。

### 4.4 `comfy_list_workflows` 的展示改造

现状：upscale 5 份清单都没有 `modes`/`resolution` ⇒ 每档只显示「跟随输入」，无信息量（审计 §6）。
改为按**能力视图**聚合：

```
video.refine  档位=quality
  [quality] ✓可用 · 目标 1080p/1440p/2k/4k（keep 或 cover） · 2×/4× · 8 个并列实现 · 约 25–557s
```

诊断段（排障用，不给技能引用）逐实现列出：家族 / sizing / redraw / 可精确达成的目标 / chunking / estSeconds。

---

## 5. 兼容与迁移

### 5.1 内置清单迁移 + 旧清单读兼容（两条分开处理）

**内置 8 份清单在 P0 一次性迁到 `capability:"video.refine"` + `refine` 块**，不保留旧块混写——因为现有测试按块名断言：
`smoke-upscale.mjs` 有 31 处 `m.upscale.*`、`smoke-regenerate.mjs` 有 31 处 `.regenerate.*`、`e2e-upscale.mjs:150` 还按 `params.workflow` 反查 `.upscale?.factor`。**断言必须同步改写**（清单见 §6.2），不能承诺"旧断言全绿"。
P0 同时改两个**生成器**（否则下次重跑就被抹掉）：`scripts/make-upscale-manifests.mjs:510`（5 份 upscale 由它写盘）、`scripts/make-regen-solattn-manifest.mjs`（solattn 由 base 派生）；`open-h3-regenerate-2k` 与 `-latent` 是手写。

**读兼容只给旧能力**（用户自建 / 外部导入的旧清单）：

| 旧清单 | 归一化为 | 备注 |
|---|---|---|
| `capability:"video.upscale"` + `upscale:{sizing:'factor', factor, align, chunking}` | `refine.output.sizing='factor'` + `redraw=false` + `prompt.required=false` + `chunking` | `align` 语义从「交付对齐」改为「实现最小粒度」（32 对齐时等价） |
| `capability:"video.upscale"` + `upscale:{sizing:'short-side', shortSide, maxEdge}` | `refine.output.sizing='target'` + `default:{shortSide}` + `shortSideOnly:true` | `short-side` 作为历史形态保留，产品清单零覆盖（仅 internal 几何探针用） |
| `capability:"video.regenerate"` + `regenerate:{targets, default, inputFps…, requiresPrompt}` | `refine.output.sizing='grid'` + `grids=targets` + `redraw=true` + `prompt:{required:requiresPrompt}` + `temporal` + `input.accepts` | `delivery`/`graph` 语义原样保留 |

规则：**旧块只允许出现在旧能力清单里**；`capability:"video.refine"` 的清单里出现 `upscale`/`regenerate` 块 → 校验器拒（这就是 §2.4 那条「双向互斥」的真实含义）。旧能力清单在注册时归一化为 refine 语义并打 `legacyRefine:true`，`comfy_list_workflows` 诊断段显示 `[legacy]`。

### 5.2 画布 `params`：双写 + 只增不改

保留（**下游有代码读者，不得改名**）：`width` / `height` / `length` / `fps` / `workflow` / `capability` / `model` / `tier` / `sourceWidth` / `sourceHeight` / `assets` / `chunks` / `prompt` / `handoff` / `handoffReason` / `latentFile*`。

新增：`refineStrategy` / `refineTarget` / `refineSizing` / `refineExact` / `refineFit` / `refineFrom` / `refineFromMedia` / `crop:{x,y,w,h}` / `needsReview`（`redraw=true` 时 true）。

弃用但双写一个版本：`upscaleFrom` / `upscaleFromMedia` / `regenerateFrom` / `regenerateFromMedia` / `factor` / `shortSide` / `naturalWidth` / `naturalHeight` / `targetWidth` / `graphWidth` / `graphHeight`。

**⚠ 不要顺手加 `shot:true`**：后处理产物天然不是镜头节点（`params.shot` 只由 `runRender` 写），加了会被逐镜自检门/批准门当镜头处理。

**⚠ warnings 顺序不要重排**：技能与交付卡文案按固定顺序引用（审计 §8.4）；新增告警一律**追加在末尾**。

**⚠ 新键若进工具返回值**：宿主 output schema 子集不支持 null/联合类型 ⇒ `cropX/cropY/cropW/cropH` 用 `0` 表示「未裁切」、`needsReview` 用布尔、`handoff` 用 `''`；`crop:{...}` 只写进 `node.params`（画布无 schema 校验，多键安全）。

### 5.3 五处门的字符串名单必须同步

| 门 | 现状 | 改法 |
|---|---|---|
| 制片门 | `lib/index.js:4786-4788` 排除 upscale/interpolate/regenerate | 改为**白名单**：`POST_CAPABILITIES = ['video.refine','video.interpolate','video.upscale','video.regenerate']`（后三项别名期保留，P3 删） |
| 镜头表一致性门 | `:5041-5043` 同上 | 同上（用同一常量） |
| 逐镜自检门 | `:5222` 排除 upscale/regenerate（**漏了 interpolate**） | 同上 + 顺手修 interpolate 漏项 |
| 配置门 | `:5285-5286` `CONFIG_POST_CAPABILITIES` / `CONFIG_POST_TOOLS` | 加 `video.refine` / `video_refine` |
| 创作批准门 | `:5643-5644` 排除三项 | 用同一常量 |

> 统一抽成一个 `const POST_CAPABILITIES` / `POST_TOOLS`，避免下次再漏。

### 5.4 `settings.delivery` 变成真消费（P2）

| 值 | 映射 |
|---|---|
| `native` | 不 refine |
| `upscale1080` | `{strategy:'preserve', target:'1080p', fit:'keep'}` |
| `upscale2k` / `upscale4k` | preserve + `1440p` / `4k` |
| `regen1080`（新增）/ `regen2k` | `{strategy:'regenerate', target:'1080p'|'2k'}` |
| `fps48` | 补帧（不属 refine） |

优先级：**工具参数 > 画布配置卡 > 实现默认**。枚举有 3 份副本（`lib/index.js:724`、`studio/app.js:284`、`schemas/episode-package.schema.json:622-630`，后者已缺 `fps48`），收敛时一次改齐。

### 5.5 文档与技能

- 文档 8 份：`docs/video-upscale.md`（顺手修 `:101` 的 `workflow=` 已失效）、`docs/video-regenerate.md`、`docs/workflows-catalog.md`、`README.md`、`USER-MANUAL.md`、`docs/benchmarks.md`、`docs/hires-two-pass-upscale.md`、`docs/learned-latent-upscale-2k.md`。
- 技能 ~25 处调用点（审计 §9.2）：`story-short-generator/SKILL.md:50-51,826-827`、`single-film-mode.md:49-50,60,70`、`series-delegated-mode.md:53`、`short-drama-series-production/SKILL.md:83,95,126,135,137,142,221,348,389,407,413,421`、`production-runbook.md:23,67,98,101,103,109,168`、`episode-package.md:190,235`、`brand-promo-video-generator/SKILL.md:38,99,382,394,400,404,437`。
- 技能层要同步的五类信息：**工具名**、**参数名**（`target`/`fit`/`strategy`）、**目标名表**、**单档/护栏事实**（regenerate 仍只 quality、121–362 帧）、**`delivery` 枚举**。

### 5.6 清单 id / group 改名必须走别名表（否则 pin 与权重覆盖静默失效）

现 5 份 upscale 共用 `group:"video-upscale"`、3 份 regenerate 共用 `minimax-h3-regenerate`；提案改成 `real-esrgan-x2` / `seedvr2` / `relayvsr` / `open-h3-regenerate` 等家族。但：

- `cfg.pins` 可钉**家族名或清单 id**（`lib/index.js:1771-1791`）——改名让用户 pin 静默失效；
- `assetOverrides` 按 **manifest id** 索引（`:1896-1909`）——改名丢掉用户的权重覆盖；
- 历史画布节点 `params.workflow` 存旧 id——设置页/诊断会显示未知实现。

⇒ 加一张别名表（照抄仓里 `ASSET_OVERRIDE_ALIASES` 的先例 `:1888-1893`）：`oldId → newId`、`oldGroup → newGroup`；解析 pin、读 `assetOverrides`、读历史 `params.workflow` 时先过别名表。别名表保留到 P3（大版本）再删。


### 5.7 平台交付（外挂，不入核心契约）——以红果为例（D6 拍板）

**契约只负责"把画面做到目标尺寸"**；平台送审规范（分辨率精确性、帧率、码率、音频、时长、水印、备案）属**交付包装**，由外部脚本处理，避免把某家平台的规则写进能力层。

红果送审版的外部处理清单（公开口径为 C 级，送审前以创作者平台/合同为准）：

| 项 | 目标 | 做法 |
|---|---|---|
| 分辨率 | **1080×1920**（9:16） | 成片 `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920`（只裁不移位）；逐镜做则用 `fit=cover` |
| 帧率 | **≥25 fps**（我们的源是 24 fps） | `-vf fps=25`（或 30）；**不要**用 48/60 补帧交平台（体积翻倍、收益为零） |
| 码率 | **≥4 Mbps**（建议 8–12） | x264 `-b:v 10M -maxrate 12M -bufsize 24M`；别为体积压到 4 Mbps 以下 |
| 音频 | AAC **48 kHz**、立体声 | `-c:a aac -ar 48000 -ac 2`；H3 原音轨直接符合 |
| 时长 | 单集 **60–120 s** | 我们默认 90 s；成片 `ffprobe` 校验 |
| 洁净度 | 无水印、无黑边、无第三方 logo | `ffprobe` + 抽帧目检 |
| 字幕 | 简体、白字黑描边（内嵌） | 画布 `subtitles=burned-in`；要"无字幕母版"另出一条 |
| 体积 | 1080p 90 s 约 **100–300 MB** | 超出飞书 20 MiB 自动送达上限 ⇒ 走画布/网盘取件 |

建议落成 `scripts/deliver-check.mjs`（ffprobe 校验 + 报告"能否送审"）与 `scripts/deliver-conform.mjs`（conform + 重定时 + 音轨），两者**不进核心 runner**。

---

## 6. 验证计划

### 6.1 纯函数单测（新增 `scripts/smoke-refine.mjs`）

| 组 | 用例 |
|---|---|
| 目标表 | 5 个命名目标 × 2 方向 × 4 源尺寸 ⇒ 交付尺寸、`exact`、裁切矩形 |
| 语义 | `fit=keep/cover`、`target='1920x1080'`、`target='2x'`、省略 target（实现默认） |
| 可行性 | `factor` 不够（832 源要 1080p）、`maxEdge` 压回、`grid` 不命中、`align` 不整除 32 |
| 护栏 | 帧率/帧数/prompt/短边（>768 / <720）告警与拒绝 |
| 分块 | `caller` 预算切分、`internal` 不切 + 告警、显式 `chunk_frames` 优先 |
| 畸变 | `keep` 长边 32 对齐的 anisotropy 计算与 warning 文案 |
| 产物核对 | `probeMp4` 回写：产物与规划不一致时以产物为准 + `exact` 以产物为准（§2.8） |

### 6.2 校验器/解析器/测试改写

- **校验器**：§2.4 的 9 条新规则（含「`params.*.to.node` 必须在 graph 里」这条节点存在性护栏）+ 旧能力清单归一化 + 旧块只允许出现在旧能力里 + `schemas/workflow-manifest.schema.json` 补 `video.refine`/`video.regenerate`/`refine` 块。
- **解析器**：新增 `resolveRefineManifest()`（§4.3），**不改** `resolveTieredManifest`；pin 到不满足的实现 → 报错；`auto` 不落 `redraw=true`；handoff 复用同一套过滤（并显式定义 `internal` 清单能否作为 latent 入口——现在它是被手写路径绕过的）。
- **旧测试改写清单**（P0 一次做完）：`smoke-upscale.mjs` 的 31 处 `m.upscale.*` → `m.refine.output.*`；`smoke-regenerate.mjs` 的 31 处 `.regenerate.*` → `m.refine.*` 且节点数断言跟着 ImageCrop 更新（+1 节点）；`e2e-upscale.mjs:150` 的 `byId[..].upscale?.factor` → `refine.output.factor`；`smoke-tools.mjs:148` 的空参分支保持；`smoke-shot-gate.mjs:156`、`smoke-config-gate.mjs:47` 改指 `video_refine`。
- **旧工具 shim**：参数表与 output schema **不变**（工具级 smoke：空参分支 `smoke-tools.mjs:148`、门 `smoke-shot-gate.mjs:156`/`smoke-config-gate.mjs:47` 不用动）；execute 改调统一 runner 并回填旧形状。**必须变**的是清单级断言（`m.upscale.*` / `m.regenerate.*`，见上）。

### 6.3 真机 A/B/C/D（`scripts/e2e-refine-1080p.mjs`）

同一段 124 帧、1344×768、带音轨的片段（balanced 产物），四臂：

| 臂 | 调用 | 验收判据 |
|---|---|---|
| A | `preserve + 1080p + keep` | 交付 **1920×1088**；帧数 124、fps 24、**音轨逐字节相同**；耗时 ≤ 300 s |
| B | `preserve + 1080p + cover` | 交付 **1920×1080**；走「keep + 裁切」路径 ⇒ 与 A 的中心裁切**逐像素一致**（裁切不移位、不重采样）；返回 `cropY = 4` |
| C | `preserve + 1080p`，实现切到 SeedVR2（配置 pin 家族） | 交付 1920×1088；**同一调用不改一行代码**；无过锐异常（官方已知风险，抽 3 帧眼判） |
| D | `regenerate + 1080p`（balanced 源有 latent，auto 交接） | 交付 **1920×1080**；帧数/音轨守恒；抽首/中/末帧核对身份/口型；手型/构图漂移可接受；耗时记账 |

附加：记录显存峰值（`nvidia-smi dmon`）与文件体积（20 MiB 送达上限）；C/D 各跑 2 次取中位数。

### 6.4 回归门槛

`npm run smoke` 全绿 + `e2e-upscale-shortside.mjs`（short-side 归一化后仍能跑 internal 探针）+ `e2e-b-handoff.mjs`（`:40` 的目标表改为读 `lib/refine-targets.js` 单一来源）。

---

## 7. 风险与已知边界

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | 第三方节点 `OpenH3RegenFinish.crop` 可能只接受固定枚举 | `grid` 加新目标受限 | P0 先验证；不行则走 runner 第二遍裁切（§3.3 ②） |
| R2 | 给 5 份 preserve 清单插 `ImageCrop` 会撞 `smoke-upscale.mjs:463`（13 节点）/`:510`（10 节点）断言；`sliceUpscaleGraph` 的切口是按引用接的 | 测试红 / 切口仍要能接上 | 只改 `CreateVideo.images` 那一条边；P0 一次做完图变更并同步断言；`grid` 图只在验证 `crop:"none"` 后才动 |
| R3 | `keep` 的 32 对齐带来 ≤0.9% 各向异性 | 几何微变 | warnings 如实报告；`align.longEdge='exact'` 可选（D2） |
| R4 | 逐镜 `cover` 在混比例项目里取景漂移 | 构图跳变 | 成片阶段 conform（P2）；或项目统一 `fit` |
| R5 | 混实现混尺寸拼接（concat 只校验 fps） | 成片异常 | concat 增加**尺寸警告** + `conform:'1080p'`（D5 已拍板）；交付卡要求整片同一 `target`+`fit` |
| R6 | SeedVR2 对 768p AIGC 有过锐/过度生成风险（官方 limitation） | 观感异常 | 真机 A/B 眼判；必要时降档或用 ×2 |
| R7 | `estSeconds` 口径不一致（x4 241 s < x2 262 s；RelayVSR 25 s 可疑） | 报价失真 | 上线前重测并统一口径（同一片段、同条件） |
| R8 | `params` 键名是对外契约（UI/门/链式续接/测试/技能） | 改名即破坏 | 只增不改 + 双写一个版本（§5.2） |
| R9 | 1080p 片段易超 20 MiB 自动送达上限 | 飞书送达失败 | 记 `params.deliveryError`；交付卡提示；或分镜分包发送 |
| R10 | 1080p 是重活（官方：4×H100 才 further support） | 排队/超时 | 逐镜做、先 720p/keep 做对照；不整片后处理 |
| R11 | 迁移结果被**生成器覆盖**：5 份 upscale 由 `scripts/make-upscale-manifests.mjs:510` 写盘、solattn 由 `make-regen-solattn-manifest.mjs` 派生 | 下次重跑打回原形 | P0 同时改生成器，并让新脚本成为唯一来源；CI 加一条「重跑生成器后 git diff 为空」 |
| R12 | 清单 **id / group 改名**让 `cfg.pins` 与 `assetOverrides`（按 id 索引）静默失效 | 用户配置丢失 | 别名表（§5.6，照抄 `ASSET_OVERRIDE_ALIASES` 先例）；P3 才删 |
| R13 | 设置页「实际使用」在需求相关选择后**说谎**：`effectiveTiersOf` 每档只算一个实现，而 refine 同一档在不同 target 下可能是不同实现 | 用户配置误判 | P1 起显示改成「默认候选 + 本次实际（由工具返回值回显）」双口径；P3 再做完整改造 |

---

## 8. 实施阶段

| 阶段 | 内容 | 验收 |
|---|---|---|
| **P0 契约层** | `lib/refine-targets.js`（目标表唯一来源）+ `planRefine()`（含 `natural`）+ 校验器 9 条 + 8 份清单迁移（含 ImageCrop / `crop_*` 注入点）+ **两个生成器改造** + id/group **别名表** + Schema 补 + 旧测试断言改写 | `smoke-refine.mjs` 纯函数全绿；`smoke-manifest` 新规则 + 旧能力归一化；重跑生成器 `git diff` 为空 |
| **P1 调用面** | `video_refine` 工具 + `resolveRefineManifest` + **产物 probe 回写（含 preserve）** + `comfy_render` 分支 + 门名单收敛（`POST_CAPABILITIES` 常量）+ 旧工具保持原样 + 设置页「双口径」显示 | `smoke-tools`/`smoke-shot-gate`/`smoke-config-gate` 全绿；`video_refine` 的 exact 与产物一致 |
| **P2 1080p 真机** | `e2e-refine-1080p.mjs` 四臂 + `settings.delivery` 消费 + concat 尺寸警告/`conform` + **外挂交付脚本 `deliver-check` / `deliver-conform`（D6）** + 文档/技能改写 | A/B/C/D 判据全过；交付卡能给出实测耗时；红果规格一次校验通过 |
| **P3 清理** | 删旧能力/旧块/旧键/别名表（大版本）+ 设置页完整改造（目标可选列 + 实现能力列） | 全仓无旧键读取残留；`grep` 校验 |

---

## 9. 需你拍板的决策点

**先验两件事（决定 §3.3 走哪条）**：① `OpenH3RegenFinish.crop` 是否接受 `"none"`/自定义值；② `ImageCrop` 的越界语义与必填字段。两件都在 P0 用一张 5 帧小图 + 一张 124 帧片段各跑一次即可定论（≈2 分钟 GPU）。

| # | 决策 | 拍板结论（2026-11-16） |
|---|---|---|
| **D1** | 能力/工具命名 | ✅ **`video.refine` + `video_refine`**；旧工具保留参数与 output schema 一个 minor 版本。备选（沿用 `upscale` 作总名 / 只给旧工具加参数）不采用 |
| **D2** | 1080p 交付口径 | ✅ **默认 `keep` = 1920×1088 / 1088×1920**；精确 `1920×1080 / 1080×1920` 用显式 `fit=cover`（裁 8 px，0.74%）。不采用「默认就裁」与「长边严格保比例」 |
| **D3** | 缺省策略 | ✅ **按实现决定**：超分工作流只做保内容放大，重画工作流才重画；缺省 `preserve`，**绝不自动从超分池切到重画池** |
| **D4** | 重画产物审查 | ✅ **不进逐镜自检门**；写 `needsReview=true` + 交付卡强制提示，抽帧核对（身份/口型/构图/画面文字） |
| **D5** | 混尺寸拼接 | ✅ **警告 + `conform:'1080p'`**：concat 只警告并列各段尺寸；成片阶段可统一 conform（只裁不移位） |
| **D6** | 红果送审档 | ✅ **不内置**；外部脚本负责 `1080×1920` conform、`24→25/30 fps`、码率 ≥4 Mbps、AAC 48 kHz、单集 60–120 s（§5.7） |

> D6 的后果：`settings.delivery` 的枚举**不加** `hongguo` 之类的平台值——平台差异属交付包装，不属精修契约。

---

## 10. 备选方案与取舍（为什么不是它们）

| 备选 | 做法 | 为什么不做 |
|---|---|---|
| A. 只给 upscale 补一个 `target_width` 别名，不统一 | 两个工具照旧，各加参数 | 尺寸语义仍藏在「用哪种清单」里；1080p 只能到 1088；新目标继续加清单 |
| B. 把 `video.upscale` 改造成总能力（regenerate 变成它的 strategy） | 少一个新名字 | 「upscale」一词会让调用方误以为**不会重画**；命名与语义冲突比多一个名字更贵 |
| C. 把「用哪种实现」做成 `video_refine(policy='quality'\|'fast'\|'regen')` 参数 | 一个参数选路线 | 实现选择属于**配置面**（本仓库铁律），调用面只表达能力与档位；policy 会成为第二套档位词汇 |
| D. 不做裁切，永远交付 1088 | 少一个 `fit` 参数 | 交付链硬要求 1920×1080 时无解；且重生成已经在裁（1088→1080），拒绝它反而制造两套口径 |
| E. 用「生成内 2K 放大」（hires/`resolutionLock`）替代 refine | 生成时就出高分辨率 | 必须**重渲整镜**（提示词/参考图重来，成本是生成价）；锁 16:9 或锁倍率；不解决「已有片段」的场景 |
| F. 只在成片阶段统一缩放（不对单镜 refine） | concat 后一次放大 | 成片后处理让失败代价与显存峰值放大到全片；重生成有 121–362 帧护栏，成片基本被拒；且逐镜做才能只重做坏掉那一镜 |

---

## 附录 A：源码证据索引

完整审计见 [`docs/analysis/refine-contract-source-audit.md`](analysis/refine-contract-source-audit.md)。关键锚点：

| 事实 | 位置 |
|---|---|
| `runUpscale` / `runRegenerate` 全文 | `lib/index.js:3854-4017` / `:4040-4245` |
| 档位解析（返回单份 manifest；pin→策略→家族→候选） | `lib/index.js:2282-2415`、`:2134-2136` |
| 尺寸规划（两条互不兼容的算法） | `lib/upscale.js:114-182`、`lib/regenerate.js:44-129` |
| 1080p 裁切写在图里（无注入点） | `workflows/minimax-h3-regenerate-2k.json` 节点 19 `.inputs.crop` |
| 校验器「不得互串」单向 | `lib/manifest.js:421-431` vs `:489-492` |
| Schema 缺 `video.regenerate` | `schemas/workflow-manifest.schema.json:24-40` |
| 门名单 5 处（含 interpolate 漏项） | `lib/index.js:4786-4788`、`:5041-5043`、`:5222`、`:5285-5286`、`:5643-5644` |
| `settings.delivery` 零消费 | `lib/index.js:724,743-746,755,790,820,838`；`studio/app.js:284`；`schemas/episode-package.schema.json:622-630` |
| 工具 schema 与 output 限制 | `lib/index.js:6734-6819`、`:6821-6887` |
| 测试锁点 | `scripts/smoke-upscale.mjs`、`smoke-regenerate.mjs`、`smoke-hires-lock.mjs:163`、`e2e-upscale-shortside.mjs`、`e2e-b-handoff.mjs:40` |

## 附录 B：社区证据索引

完整调研见 [`docs/analysis/refine-1080p-community-research.md`](analysis/refine-1080p-community-research.md)（含 A/B/C 可信度分级与「未查到」清单）。关键结论：

| 结论 | 来源（A=官方文档/代码） |
|---|---|
| SeedVR2 封装语义 = `resolution` 目标短边（默认 1080）+ `max_resolution` 兜 OOM | [numz README](https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler)（A） |
| 同一模型 ComfyUI 原生模板用「倍率 + 预缩放」⇒ 尺寸语义随封装变 | [官方模板 JSON](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/utility_seedvr2_3b_int8_upscale_video.json)（A） |
| 1080p 在上游就是 `1920×1088` 计算 + 保留中心 1080 行 | [NVlabs/Sana pipeline.py](https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/pipeline.py)（A） |
| 32 网格 = VAE 16× × DiT patch 2×2 | [geometry.py](https://github.com/NVlabs/Sana/blob/sol-engine/models/Open-H3-Regenerate-2K/open_h3/geometry.py)（A） |
| Real-ESRGAN `--outscale` = 原生倍率 → Lanczos 重采样；权重只有 ×2/×4 | [model_zoo.md](https://github.com/xinntao/Real-ESRGAN/blob/master/docs/model_zoo.md)、[utils.py](https://github.com/xinntao/Real-ESRGAN/blob/master/realesrgan/utils.py)（A） |
| RelayVSR 倍率来自 checkpoint，无目标尺寸入口 | [comfy-org docs](https://github.com/comfy-org/docs/blob/main/tutorials/utility/relayvsr.mdx)（A） |
| ffmpeg `scale=-2:1080` 保比例 + 偶数对齐（唯一「一套表达式覆盖两种语义」的先例） | [FFmpeg Trac: Scaling](https://trac.ffmpeg.org/wiki/Scaling)（A） |
| 业界把「尺寸意图」拆成多节点/多参数，无万能 target | [ComfyUI 内置节点](https://docs.comfy.org/built-in-nodes/ImageScale)、[HandBrake resizing](https://handbrake.fr/docs/en/1.11.0/advanced/resizing-video.html)（A） |
| 平台不查分辨率（抖音只写下限 720p） | 转引自 [scenemixer 核对页](https://scenemixer.cn/guides/best-resolution-for-youtube-shorts/)（C，需人工复核官方页） |
| SeedVR2 1080p 是重活；对 720p AIGC 源有过锐已知风险 | [ByteDance-Seed/SeedVR readme](https://github.com/ByteDance-Seed/SeedVR/blob/main/readme.md)（A） |

---

## 附录 C：术语表

| 术语 | 含义 |
|---|---|
| `sizing` | 实现能提供的「尺寸来源」类型：factor / target / grid |
| `redraw` | 该实现是否重画内容（决定属于 preserve 还是 regenerate） |
| `target` | 调用面的人类语言目标（1080p / 2k / 1920x1080 / 2x） |
| `render` | 注入实现的**图内**尺寸（= grid 的 graph，或重采样后尺寸） |
| `delivery` | 交付尺寸（= render，或 cover 裁切后） |
| `keep` | 保比例口径：短边到目标、长边按比例 + 32 对齐（1080p ⇒ 1920×1088） |
| `cover` | 精确框口径：保比例铺满精确框 + 居中裁切（1080p ⇒ 1920×1080） |
| `exact` | 交付尺寸是否等于精确框 |
| `chunking` | 分块归属：caller（外层可切） / internal（实现自己管显存） |
| `handoff` | 重生成的交接物：latent（免 mp4 往返） / video（解码重编码） |
