# 统一 `video.refine` 契约：`video.upscale` × `video.regenerate` 源码级分歧审计

> 审计对象：`dsh-short-video-studio`（JS，无 TS）当前工作树（HEAD `38ff08c`）。
> 审计方法：只读源码 + 只读 `workflows/*.json` + 一次纯函数探针（`node --input-type=module` 校验器，不写文件）。
> 目的：为「把两条能力统一成一条 `video.refine` 契约、用不同工作流清单切换实现、并支持 1080p 目标」的设计文档提供**证据与改动面清单**。
> 约定：`file:line` 均为当前工作区行号；结论分「实测/源码事实」与「推断」两类，推断处显式标注。

---

## 0. 结论先行（10 条）

| # | 结论 | 关键证据 |
|---|---|---|
| C1 | **两条路已经是「同一套壳、两套内核」**：入参校验、档位解析、上传、提交、落画布几乎逐行同构；分歧集中在**「尺寸从哪来」**与**「图里注入什么」**。 | `lib/index.js:3854-4017` vs `:4040-4245` |
| C2 | **尺寸语义是唯一不可调和的硬分歧**：upscale 的交付尺寸由**源片**推出（`factor` / `short-side`），regenerate 由**清单常量**给出（`targets.graph` / `targets.delivery`）。前者允许调用方传 `target_width` 事后收敛，后者**没有任何调用方尺寸入口**。 | `lib/upscale.js:114-182`；`lib/regenerate.js:44-63`；`lib/index.js:3876-3895` vs `:4069-4070` |
| C3 | **1080p 在 regenerate 侧已经存在**（清单已声明 `1080p: graph 1920×1088 / delivery 1920×1080`），但**交付尺寸不是 runner 算出来的、也不是注入的**——它是图里 `OpenH3RegenFinish.crop` 的一个**硬编码枚举字符串**。这是「新增目标分辨率」的真正成本所在。 | `workflows/minimax-h3-regenerate-2k.json` 节点 `19.inputs.crop`；`lib/manifest.js` 无 crop 注入点声明；`lib/index.js:4143-4164` 只注入 width/height |
| C4 | **1080p 在 upscale 侧不存在、且不可能精确存在**：`target_width` 只给宽度，高度按比例 + `snapToAlign(32)` ⇒ 1920 宽只能得到 1088 高，拿不到 1920×1080。生成侧同病（`snap32(1080)=1088`）。 | `lib/upscale.js:20-23, 165-171`；`lib/index.js:522`；`scripts/smoke-hires-lock.mjs:163` |
| C5 | **一个 tool 只解析出一份实现**是结构性的：`resolveTieredManifest` 返回单份 `{manifest}`，而一份清单=一整张图+它自己的注入点。唯一「一次调用用两份清单」的先例是 handoff，且它是**绕过解析器手写的一段**（不过 `internal` 过滤、不进档位矩阵）。 | `lib/index.js:2282-2415`；`:4071-4095`；`lib/index.js:2134-2136`（`internal` 排除） |
| C6 | **校验器的「不得互串」是单向的**：regenerate 清单声明 `upscale` 块会被拒；upscale 清单声明 `regenerate` 块**不会被拒**（实测）。 | `lib/manifest.js:491` vs `:421-431`；探针结果见 §2.3 |
| C7 | **`schemas/workflow-manifest.schema.json` 整体落后一代**：capability 枚举里没有 `video.regenerate`，也没有 `regenerate` 块定义。契约层已是「手写校验器 + JSON Schema」双源漂移。 | `schemas/workflow-manifest.schema.json:24-40`、无 `regenerate` 键；`docs/toonflow-comparison.md:144` 已记录该风险 |
| C8 | **5 份 upscale 清单全部是 `sizing:"factor"`，`short-side` 分支零产品实现**——只有 `scripts/fixtures/upscale-shortside-probe.json` 这份 `internal` 几何探针在真机上跑它。统一契约若以 `target` 为主语义，`short-side` 是**没有存量用户的空分支**。 | `workflows/video-upscale-*.json` 实测；`scripts/fixtures/upscale-shortside-probe.json`；`scripts/e2e-upscale-shortside.mjs:19-45` |
| C9 | **`settings.delivery` 六个枚举值全部只是「声明」**：进 settings 校验、配置卡、破坏性字段集、UI 下拉与集制作包 schema，但**没有任何 runner 读它**。`regen2k` / `upscale1080` 的语义完全靠 skill 文字指令落地。 | `lib/index.js:724,744,755,790,820,838`；全文无 `settings.delivery` 消费点；`studio/app.js:284`；`schemas/episode-package.schema.json:622-630` |
| C10 | **下游按 `params` 键名读取的地方逐项可数（§8.4），但没有一处校验「尺寸一致」**：concat 只对 fps fail-closed，尺寸只在节点上如实记账（取首段 probe），混分辨率既不会报错也不会被纠正。 | `lib/index.js:3599-3607`（fps guard）、`:3646-3652`（记账）；`lib/index.js:4257-4270` |

**我认为统一契约的最大技术障碍**（三条，按难度排序）：

1. **交付尺寸目前不是 runner 的产出，而是图的常量**（C3）：regenerate 的 1088→1080 裁切写在图节点里，runner 只「规划并事后 probe 校正」。要让 `video.refine` 用 `target` 驱动交付，必须先让「delivery 尺寸」成为一个**可注入的注入点**（或把 crop 改成算术模板/目标尺寸参数），否则「新增 1080p（乃至 1440p/4K）」每次都是新清单而非新配置。
2. **一份清单 = 一张图 + 一套注入点契约，而一个 tool 只解析出一份清单**（C5）：`target` 语义若跨两种图形态（像素超分图 / 重生成图），必须在**同一 tool 内做多解析或多阶段**，现有解析器没有这个形状；handoff（`:4071-4095`）是可抄的唯一先例，但它是手写盲区。
3. **`params` 键名是跨层公开契约**（C10 + `docs/`、`skills/`、门）：`upscaleFrom` / `regenerateFrom` / `sizing` / `factor` / `target` / `graphWidth` / `handoff` 被画布 UI、门、测试、技能文案引用；改名不是重构而是**破坏对外契约**。

---

## 1. 清单声明实测：5 份 upscale + 3 份 regenerate

> 读取方式：`python3` 解析 `workflows/*.json`（不 cat 整份）。`note` 字段过长，下表省略。

### 1.1 `video.upscale`（5 份，全部 `tier: quality`、全部 `sizing: factor`）

| 清单 | priority | est(s) | sizing | factor | align | chunking | 尺寸注入点 | 图内落点 |
|---|---:|---:|---|---:|---:|---|---|---|
| `video-upscale-x2` | 0 | 261.6 | factor | 2 | 32 | `caller` | `out_width`,`out_height` | 节点 `5`（`ImageScale` 的 width/height） |
| `video-upscale-x4` | -10 | 241.3 | factor | 4 | 32 | `caller` | 同上 | 同上 |
| `video-upscale-seedvr2-3b` | -20 | 483 | factor | 2 | 32 | `internal` | `out_width`,`out_height` | 节点 `3`（重采样到交付尺寸后交给 SeedVR2） |
| `video-upscale-relayvsr-x2` | -30 | 25.3 | factor | 2 | 32 | `internal` | `out_width`,`out_height` | 节点 `8`（`ImageScale` 收敛 `VSRDecode` 输出） |
| `video-upscale-relayvsr-x4` | -40 | 83.4 | factor | 4 | 32 | `internal` | 同上 | 同上 |

- 所有 5 份**都没有** `params.out_short_side`（`grep` 只命中 `scripts/fixtures/upscale-shortside-probe.json`）⇒ `short-side` 形态在产品清单里**零覆盖**，只有校验器与单测/几何探针覆盖（C8）。
- 同一能力的 `priority` 全部**非正**（除 x2=0）是刻意约定：想永不被隐式选中的清单写负数（`lib/index.js:1729-1736`）。
- 注入点契约在 `lib/manifest.js:690-732` 消费，**未在清单里声明的 job 键会被静默忽略**（`for (const [name, p] of Object.entries(m.params || {}))`，`lib/manifest.js:691`）——这条对统一契约很关键：runner 传「超集」是安全的，但清单少声明一个注入点就会**静默丢值**（无报错）。

### 1.2 `video.regenerate`（3 份，全部 `tier: quality`）

| 清单 | priority | internal | `regenerate.input` | targets（graph / delivery） | default | 注入点 |
|---|---:|---|---|---|---|---|
| `open-h3-regenerate-2k` | -30 | false | `video`（缺省） | `1080p: [1920,1088]/[1920,1080]`；`2k: [2560,1440]/[2560,1440]` | `2k` | `source_video→1.file`, `prompt→11.text`, `width/height→6`, `seed→13`, `audio_mode→7`, `steps/start_sigma→12`, `prefix→21` |
| `open-h3-regenerate-2k-solattn` | -31 | false | `video` | 同上（逐字相同） | `2k` | 同上 |
| `open-h3-regenerate-2k-latent` | -96 | **true** | `latent` | 同上（逐字相同） | `2k` | `latent_file→1.latent_file`, `prompt→8.text`, `width/height→3`, `seed→10`, `steps/start_sigma→9`, `prefix→18`（**无 `audio_mode`**） |

三份共有的训练域护栏（`lib/manifest.js:476-484` 校验、`lib/regenerate.js:17-23` 兜底同值）：
`inputFps: 24`、`fpsTolerance: 0.02`、`minFrames: 121`、`maxFrames: 362`、`requiresPrompt: true`。

**1080p 的真相**（C3）：`delivery` 与 `graph` 的差（1088→1080 / 2176→2160）**在图里**：

```
workflows/minimax-h3-regenerate-2k.json  → graph["19"].inputs.crop = "auto (1088 -> 1080, 2176 -> 2160)"
workflows/minimax-h3-regenerate-2k-solattn.json → 同上
workflows/open-h3-regenerate-2k-latent.json     → graph["16"].inputs.crop = 同上
```

`crop` 既不在 `params` 里（三份清单的 `params` 键里没有 `crop`），也没有任何 `crop` 注入代码（`grep crop lib/` 只命中图片裁切 `image.crop` 链路）。⇒ **清单声明 `delivery` 与图内实际裁切是两条独立事实**，runner 只能事后 `probeMp4` 发现不一致并告警（`lib/index.js:4171-4183`）。

---

## 2. 校验器（`lib/manifest.js`）的 fail-closed 规则

### 2.1 `video.upscale`

| 规则 | 位置 | 拒绝条件 |
|---|---|---|
| capability 必须在词汇表 | `lib/manifest.js:25-47`（`:37` = `video.upscale`）、`:105` | 拼错/未登记 |
| 必须声明 `upscale` 块 | `:421-424` | 缺块 |
| **不得**声明 `resolutionLock` | `:425` | 声明即拒（尺寸语义互斥） |
| `sizing` ∈ `factor|short-side`（缺省 factor） | `:65`、`:363-366` | 未知值 |
| `factor` 为正数（`sizing=factor`） | `:367-368` | 缺失/≤0 |
| `sizing=short-side` ⇒ **不得**声明 `factor` | `:370-372` | 同时声明 |
| `sizing=short-side` ⇒ 必须 `shortSide` 正整数 | `:373-375` | 缺失/≤0 |
| `maxEdge` 非负整数（0=不限） | `:376-378` | 负数 |
| `align` 正整数（缺省 32） | `:380-382` | ≤0 |
| `chunking` ∈ `caller|internal`（缺省 caller） | `:73`、`:383-385` | 未知值 |
| `sizing=short-side` ⇒ 必须 `params.out_short_side` | `:428-430` | 缺注入点（"尺寸落不到模型上"） |

### 2.2 `video.regenerate`

| 规则 | 位置 | 拒绝条件 |
|---|---|---|
| 必须声明 `regenerate` 块 | `:489-490` | 缺块 |
| **不得**声明 `upscale` 块 | `:491` | 声明即拒 |
| **不得**声明 `resolutionLock` | `:492` | 声明即拒 |
| `input` ∈ `video|latent` | `:450-452` | 其他值 |
| `targets` 非空对象，每项 `{graph:[w,h], delivery:[w,h]}` 正整数对 | `:453-461` | 形状非法 |
| **只有 `graph` 必须 32 对齐** | `:464-466` | `graph` 任一边 %32≠0（**delivery 明确不加对齐**，:462-463 注释说明 1080/2160 本来不是 32 倍数） |
| `delivery ≤ graph` | `:468-470` | 交付大于图内网格 |
| `default` 必须是 targets 里的名字 | `:472-474` | 不存在 |
| `inputFps` 正数 / `fpsTolerance` 非负 | `:476-477` | 非法 |
| `minFrames`/`maxFrames` 正整数且 min≤max | `:478-483` | 非法 |
| `requiresPrompt` 布尔 | `:484` | 非法 |
| 注入点按入口形态齐全：`video`⇒`source_video`、`latent`⇒`latent_file`，外加 `prompt`/`width`/`height` | `:495-500` | 缺任一 |

### 2.3 「不得互串」只单向（实测）

用校验器跑三组构造清单（`node --input-type=module`，纯函数、不写文件）：

| 构造 | 结果 |
|---|---|
| `capability:video.upscale` + 合法 `upscale` + 合法 `regenerate` 块 | **`ok:true`（不拒）** |
| `capability:video.regenerate` + 合法 `regenerate` + `upscale` 块 | `errors:[…不应声明 upscale 块…]` |
| `capability:video.regenerate` + `input:latent` 但只有 `source_video` | `errors:[…必须声明 params.latent_file…]` |

⇒ 现有规则**允许**「超分能力清单带重生成块」（只会被块级校验检查形状），反向被拒。统一契约若用一个 `refine` 块，这条不对称正好可以借机收口；若保留两块的过渡期，需要**双向**互斥。

### 2.4 JSON Schema（对外权威）已落后

| 事实 | 位置 |
|---|---|
| capability 枚举**没有** `video.regenerate`，也没有 `video.refine` | `schemas/workflow-manifest.schema.json:24-40` |
| 有 `resolutionLock` / `upscale` / `interpolate` 定义，**没有 `regenerate`** | 同文件 `:316`、`:340`、`:450`；全文 `"regenerate"` 命中 0 次 |
| 校验器是手写双源，与 Schema 会漂移（已记录的风险） | `lib/manifest.js:5-6`（"对应 schema 的核心不变量，手写实现"）；`docs/toonflow-comparison.md:144` |
| 集制作包 schema 的 `deliveryQuality` 枚举只有 5 值（缺 `fps48`，且没有单独的 1080p 目标概念） | `schemas/episode-package.schema.json:622-630` |

---

## 3. 解析器：档位 → 实现（为什么「一个 tool 只能解析出一份实现」）

### 3.1 解析顺序（`resolveTieredManifest`，`lib/index.js:2282-2415`）

| 步 | 规则 | 位置 | 产物 `resolution` 字段 |
|---|---|---|---|
| ① | 显式 `implementation=`（内部通道；工具面 `workflow=` **已删除**，传了直接抛错） | `:2286-2309`；报错在 `:2256-2263` | `explicit` |
| ② | 能力未分档（旧清单）⇒ 取 preferred/候选首个并警告"忽略档位" | `:2315-2326` | `legacy` |
| ③ | `cfg.pins[capability]` 钉实现（档位冲突报错；可钉家族名） | `:2336-2341`；实现 `:1771-1795` | `pin` |
| ④ | 用户策略 / `cfg.tiers[capability][tier]` 显式选定 | `:2345-2379` | `tier-config` |
| ⑤ | `cfg.preferred[capability]` **家族序**（家族 = `group` 或自身 id） | `:2385-2395`；`getPreferred` `:1757-1760` | `preferred-family` |
| ⑥ | 该档候选首个（`priority` 降序 → 无 accel 优先 → id 升序） | `:2399-2414`；排序 `:2123-2128` | `tier-default` |
| — | 全程排除 `internal` 诊断清单 | `:2134-2136` | — |

### 3.2 关键结构性事实

| 事实 | 位置 | 对统一契约的含义 |
|---|---|---|
| 返回**单份** `manifest`（`{ manifest, tier, resolution, warnings }`） | `:2282`、`:2308/2325/2340/2378/2393/2414` | 一个 tool 一次调用只能有一张图 |
| 调用方都按 `const { manifest } = await …` 解构 | `:3875`（upscale）、`:4062`（regenerate）、`:4352`（interpolate）、`:3757`（crop） | 双实现 = 双次解析，需新形状 |
| 一份清单 = 图 + 资产槽 + `params` 注入点 + `requiresNodes` + `estSeconds` + `priority` | 见 §1、§2 | 换实现确实是"换清单"，但清单**自带尺寸语义**，所以换清单=换语义 |
| 同档多实现并存（upscale 5 份全 `quality`）是正常态 | `docs/video-upscale.md:93-95` | "用清单切实现"这条路对 upscale 已成立 |
| regenerate 侧**手工第二解析**：在同档里扫 `regenerate.input==='latent'` 并按 priority 排 | `lib/index.js:4071-4074` | ① 绕过 `resolveTieredManifest`（不吃 pins/preferred/selection）② **不过滤 `internal`**（`:2135` 的排除规则在这里失效），`open-h3-regenerate-2k-latent` 就是 `internal:true` 却被当 latent 入口用（`:4095`、`:4121` 还专门为它发 experimental 告警） |

---

## 4. runner 逐步对比：`runUpscale` vs `runRegenerate`

> 位置：`lib/index.js:3854-4017`（upscale）、`:4040-4245`（regenerate）。

### 4.1 步骤顺序对照

| # | 步骤 | `runUpscale` | `runRegenerate` | 是否分歧 |
|---|---|---|---|---|
| 1 | 会话根 / 载入 project | `:3855-3856` | `:4041-4042` | 同 |
| 2 | `video_node` 存在性 / kind=video / media 存在 | `:3858-3865`（错误码 `upscale-invalid`） | `:4044-4051`（`regenerate-invalid`） | 文案前缀不同 |
| 3 | tier 校验（写错**必报错**，不静默退 quality） | `:3869-3874` | `:4054-4059` | 同口径 |
| 4 | 解析实现 | `resolveTieredManifest('video.upscale', …)` `:3875` | `resolveTieredManifest('video.regenerate', …)` `:4062` | 能力名 |
| 5 | 取清单能力块 | `manifest.upscale`（缺失即抛）`:3876-3877` | `manifest.regenerate`（缺失即抛）`:4063-4064` | 块名 |
| 6 | **尺寸规划入口** | `planUpscale({srcW,srcH,sizing,factor,shortSide,maxEdge,align,targetWidth})` `:3886-3895` | `resolveRegenerateTarget({targets,target})` + `planRegenerate({srcW,srcH,frames,fps,targets,target,guards,hasPrompt})` `:4069-4070`、`:4109-4115` | **核心分歧 A** |
| 7 | 源尺寸来源 | `params.width/height/length/fps`，回退 `probeMp4` `:3880-3885` | 视频入口同上；**latent 入口**改用 `params.latentWidth/Height/Frames` 且 fps 取 `cfg.inputFps` `:4100-4105` | **核心分歧 B**（第二套源尺寸来源） |
| 8 | 交接物决策 | **无** | `decideRegenerateHandoff(...)` `:4076-4095`（auto/latent/video + 原因） | **核心分歧 C** |
| 9 | 提示词 | **无**（不读 prompt） | `opts.prompt ?? srcNode.params.prompt`，`requiresPrompt` 时缺即抛 `:4107-4108`、`lib/regenerate.js:104-108` | **核心分歧 D** |
| 10 | 分块 | `planUpscaleChunks` + `chunkRanges`，多块时逐块渲染再 concat `:3904-3920`、`:3928-3971` | **无分块**（长片直接报错要求拆镜，`lib/regenerate.js:86-90`） | **核心分歧 E** |
| 11 | 源片上传 | 总是上传 `:3923-3924` | 仅视频入口上传；latent 入口直接引用服务端文件名 `:4133-4136` | 分歧 F |
| 12 | 图注入键 | `source_video`,`out_width`,`out_height`,`out_short_side`,`prefix` `:3930-3940` | 视频入口：`source_video`,`prompt`,`width`,`height`,`seed`,`audio_mode`,`steps`,`start_sigma`,`prefix`；latent 入口：`latent_file` 替代 `source_video`、**无 `audio_mode`** `:4137-4164` | **核心分歧 G** |
| 13 | 图变换 | `sliceUpscaleGraph` 插切口（`ImageFromBatch`/`TrimAudioDuration`）`:3941` | 无 | 分歧 E 的延伸 |
| 14 | 提交/等待/取输出 | `:3942-3946`（多块循环）、`:3964-3968`（拼接） | `:4165-4169`（单次） | 分歧 E |
| 15 | **产物 probe 回写** | **没有**（信规划值） | `probeMp4` 校正 `delivery`/`length` 并告警 `:4171-4183` | **核心分歧 H** |
| 16 | 标题 | `${源标题} · 超分 ${sizeLabel}`，`sizeLabel` 按形态写 `×N` 或 `短边 N` `:3974-3978` | `${源标题} · 重生成 ${target} ${delivery.w}×${delivery.h}` `:4190` | 文案分歧（但都继承 `Sxx`，见 §8.3） |
| 17 | 落画布 / 作废片段批准 | `:4010-4014`（`invalidateClipApproval`） | `:4225-4232`（同） | 同 |
| 18 | 返回值 | `{node,backend,plan,chunks,warnings}` `:4016` | `{node,backend,handoff,handoffReason,plan,seed,warnings}` `:4234-4244` | 字段分歧 |

### 4.2 注入点逐键对照

| 注入键 | upscale 声明处 | regenerate(video) 声明处 | regenerate(latent) | 含义 |
|---|---|---|---|---|
| `source_video` | `inject: scalar` → `1.file`（upscale 图直接 `LoadVideo.file`） | `inject: video` → `1.file` | 无 | 注意 upscale 用 **scalar**、regenerate 用 **video**（`lib/manifest.js:696-704` 两条分支都最终 `setField`，语义等价但声明形态不一致） |
| `out_width` / `out_height` | 5 份全有 | **无** | **无** | upscale 专用尺寸注入 |
| `out_short_side` | 无（仅 fixture） | — | — | 短边形态专用 |
| `width` / `height` | **无** | `6.width/height`（图内网格） | `3.width/height` | regenerate 的「图内渲染网格」 |
| `prompt` | **无** | `11.text` | `8.text` | regenerate 必需 |
| `seed` | **无** | `13.noise_seed` | `10.noise_seed` | 可复现 |
| `audio_mode` | **无** | `7.audio_mode`（默认 `silence (reference)`） | **无** | latent 入口音频来自存档 draft |
| `steps` / `start_sigma` | **无** | `12.steps` / `12.start_sigma`（默认 3 / 0.0） | `9.steps` / `9.start_sigma` | 派生 UI 默认值见 `:4185-4186` |
| `prefix` | `7/10/13.filename_prefix` | `21.filename_prefix` | `18.filename_prefix` | 产出文件名 |

### 4.3 画布节点 `params` 键名对照（这是对外契约，下游按它读）

| 键 | upscale `:3981-4005` | regenerate `:4193-4220` | 下游读者 |
|---|---|---|---|
| `workflow` / `capability` / `model` / `tier` | ✓ | ✓ | 设置页/诊断、`comfy_render` 回填（`:6311`） |
| `width` / `height` / `length` / `fps` | ✓（交付尺寸） | ✓（**校正后的**交付尺寸） | concat `:3601`、interpolate `:4357-4360`、upscale `:3881-3885`、regenerate `:4100-4105`、chain `:2105-2113` |
| 溯源 | `upscaleFrom`、`upscaleFromMedia` | `regenerateFrom`、`regenerateFromMedia` | 目前**无代码读者**（只人看/排障） |
| 源尺寸 | `sourceWidth` / `sourceHeight` | `sourceWidth` / `sourceHeight` | 无代码读者 |
| 尺寸语义 | `sizing`、`factor`、`shortSide`、`naturalWidth`、`naturalHeight`、`targetWidth` | `target`、`graphWidth`、`graphHeight` | `list_workflows` 读 `man.regenerate.targets`（`:7010`）；`graphWidth/Height` 被链式续接判据读（`:2105-2113`） |
| 分块 | `chunks` | — | 无 |
| 交接 | — | `handoff`、`handoffReason`、`latentFile?` | 无代码读者（工具回填 `:6875-6877`） |
| 生成参数 | — | `steps`、`startSigma`、`audioMode`、`prompt`、`seed` | `prompt` 被**下一次 regenerate** 读（`:4107`） |
| 资产 | `assets` | `assets` | 复现/排障 |
| **没有**的键 | `shot`、`selfCheck` | 同 | 见 §8.3（决定它们不是"镜头"） |

---

## 5. 纯函数对照：`lib/upscale.js` vs `lib/regenerate.js`

| 维度 | `lib/upscale.js` | `lib/regenerate.js` | 分歧性质 |
|---|---|---|---|
| 对齐常量 | `snapToAlign(v, align=32)` `:20-23`（**就地 round**，可上可下） | `REGENERATE_ALIGN = 32` `:15` + 内部 `snap()` `:26`；`resolveRegenerateTarget` 只**校验**对齐、不 snap `:56-58` | 一个"算"，一个"验" |
| 尺寸规划 | `planUpscale({srcW,srcH,sizing,factor,shortSide,maxEdge,align,targetWidth})` `:114` → `{sizing,natural,delivery,factor,shortSide,maxEdge,align,warning}` | `planRegenerate({srcW,srcH,frames,fps,targets,target,guards,hasPrompt})` `:72` → `{target,graph,delivery,frames,fps,portrait,source,warnings}` | **入参集合完全不同**：upscale 要`factor/shortSide`，regenerate 要`targets/frames/fps/guards` |
| 目标选择 | 无「名字」概念；只有 `targetWidth` | `resolveRegenerateTarget({targets,target})` `:44` → 名字 → 尺寸对，含方向翻转前的横版网格 | **核心分歧：命名字符串 vs 数值收敛** |
| 方向处理 | 靠 `srcW >= srcH`（`:127`）决定 `target_width` 是长边还是短边 | `planRegenerate` 用 `portrait = srcH > srcW`（`:110-112`）**翻转 graph/delivery 的宽高** | 两套方向逻辑，符号不同（`>=` vs `>`） |
| 护栏 | 无（但 `planUpscaleChunks` 有像素-帧预算） | 帧率/帧数区间/必须有 prompt，**抛错而非降级** `:81-108` | regenerate 独有"分布外拒绝" |
| 警告 | `planUpscale` 只在 `target>natural` 或 `maxEdge` 压回时告警 `:141-146`、`:165-171` | 源片短边 >768 或 <720 提示"重画而非保留" `:114-117` | — |
| 分块 | `chunkRanges` `:188`、`planUpscaleChunks` `:288`、`chunkFramesForBudget` `:273`、`sliceUpscaleGraph` `:216`、`PIXEL_FRAME_WARN=3.0e9`/`PIXEL_FRAME_CHUNK=2.0e9` `:269-270` | **无** | 分块是 upscale 独占能力 |
| 容器探测 | `probeMp4(absPath)` `:34`（moov/trak/tkhd/stsz/mvhd 手写解析；失败返回 null 字段） | **复用同一个** `probeMp4`（`lib/index.js:3880,4098,4356`） | 共享 |
| 交接 | 无 | `HANDOFF_MODES = ['auto','latent','video']` `:137`、`decideRegenerateHandoff` `:149`、`normalizeRegenerateTargets` `:32`、`regenerateSizeLabel` `:132` | regenerate 独有 |
| 默认目标 | 无 | 清单 `regenerate.default`（缺省回退 targets 第一个键，`:48`） | — |

**语义差异总结（一句话）**：`planUpscale` 回答「**源片 × 多少** / 收到多宽」，`planRegenerate` 回答「**画到哪个命名网格、裁回多少**」。统一契约必须选一个"目标语义"当主口径，另一侧降级为它的特例。

---

## 6. 工具 schema / 能力枚举 / `list_workflows` 输出

| 面 | 位置 | 现状 | 统一后的改动点 |
|---|---|---|---|
| `video_upscale` 参数表 | `lib/index.js:6734-6757` | `video_node`(必填), `tier`, `target_width`, `chunk_frames`, `title`, `group`, `nodeId`, `sessionId`, `workspaceId` | 需并入 `target`/`prompt`/`handoff`（或保留别名） |
| `video_upscale` 描述 | `:6735-6743` | 含 **"workflow 可显式指定实现"** —— 与 `:2256-2263` 直接矛盾（现在传 `workflow=` 会抛错），属**已存在的文档漂移** | 顺手修 |
| `video_upscale` output schema | `:6763-6799` | `plan.{natural,delivery,factor:number,shortSide:integer,maxEdge,sizing,align,warning}`；**输出侧省略 null 键**（`:6803-6807`，因为宿主 schema 子集不支持 null 联合） | 新 `plan` 形状必须避开 null 联合 |
| `video_regenerate` 参数表 | `:6821-6848` | `video_node`(必填), `prompt`, `handoff`, `target`, `start_sigma`, `steps`, `tier`, `seed`, … | 同上 |
| `video_regenerate` output schema | `:6850-6886` | `target`,`handoff`,`handoffReason`,`delivery`,`frames`,`seed` | 两套 output 形状需归一 |
| `comfy_render` 的 `capability` 枚举 | `:6264`（`enum: CAPABILITIES`，来源 `lib/manifest.js:25-47`） | 含 `video.upscale` / `video.regenerate`，但**执行时直接拒绝**并指路专用工具 `:6326-6335` | `video.refine` 若走 `comfy_render`，必须新增分支（现在后处理能力是逐个 if 硬编码：`:6307-6325`） |
| `comfy_list_workflows` 每档「交付尺寸」 | `:6957-6959`（渲染）+ `:6997-7014`（取值） | 三档取值优先级：`regenerateTargets`（`man.regenerate.targets` 的键名）→ `longSide`（`man.modes[tier].longSide` 或 `man.resolution.longSide`）→ `referencePixels` → 兜底字符串 **「跟随输入」** | upscale 5 份清单都没有 `modes`/`resolution` ⇒ 现在显示"跟随输入"（正确但无信息量）；统一成 `target` 语义后应显示"可选目标 = …" |
| 「并列实现数」 | `:6960`、`:7005` | `count = list.length`（体现同档 5 份 upscale） | 保留 |
| 诊断段（实现 id） | `:7017-7038` | 实现 id 只在 diagnostics 输出 | 保留 |

---

## 7. 配置面：`settings.delivery` **只声明、不消费**

| 事实 | 位置 |
|---|---|
| 枚举定义 `['native','upscale1080','upscale2k','upscale4k','regen2k','fps48']` | `lib/index.js:724` |
| 计为**破坏性配置**（改动即失效批准） | `:743-746` |
| 默认值 `native` | `:755` |
| 规范化（非法回退 native） | `:790` |
| 配置卡字段行「交付画质」 | `:820` |
| 破坏性影响文案「交付路线变化」 | `:838` |
| `canvas_set_state` 工具参数（含描述） | `:6156`、`:6206` |
| Web 配置面板下拉（含中文标签「1080 超分 / 2K 超分 / 2K 重生成」） | `studio/app.js:284`、`:295`（破坏性集合） |
| 集制作包 schema 枚举（5 值，缺 `fps48`） | `schemas/episode-package.schema.json:622-630` |
| 设计文档口径 | `docs/project-config-card-design.md:93`、`:213` |
| **消费点** | **没有**：全仓 `grep 'settings.delivery'` 零命中；`runUpscale`/`runRegenerate`/`runInterpolate`/`runRender` 都不读 `project.settings.delivery` |

⇒ 现实是：**skill 文字把 `delivery` 当指令读**（例：`skills/short-drama-series-production/references/production-runbook.md:98`「若 delivery=regen2k：逐镜 video_regenerate」）。代码层没有任何一条路径会自动按 `delivery` 派发到 upscale/regenerate。

**统一契约的机会**：`video.refine` 是第一个可以真正**消费** `settings.delivery` 的地方（把 `upscale1080 / upscale2k / upscale4k / regen2k` 映射到 `{target, mode}`），但要注意：
- `delivery` 在 `BREAKING_FIELDS`（`:743`）⇒ 改它会让批准失效，行为是有意的；
- 集制作包 schema 少 `fps48`，若统一枚举需同步 `schemas/episode-package.schema.json:622-630` 与 `studio/app.js:284`（两处独立枚举副本 + `lib/index.js:724` 共 3 份）。

---

## 8. 关联面：concat / interpolate / 门 / params 下游

### 8.1 `video_concat`：只校验 fps，**不校验尺寸**

| 事实 | 位置 |
|---|---|
| 素材解析只为拿 `fps`：`Number(n.params?.fps) || probe.frames/probe.duration` | `:3599-3602` |
| **帧率守卫 fail-closed**：混 fps 直接抛 `concat-fps-mismatch` 并指路 `video_interpolate` | `:3605-3607`、实现 `:4257-4270` |
| 尺寸**没有任何校验**：产物节点只把首段 probe 的 `width/height` 与总帧数记账 | `:3646-3652` |
| ffmpeg 后端 `-c copy` 失败才降级重编码 | `lib/concat.js:164-185`（`:174` copy、`:177-183` reencode） |
| 文档已承认这是"实践约束"而非判据 | `docs/video-upscale.md:107-109` |

⇒ 统一契约若允许同一 tool 输出不同交付尺寸（1080p vs 2K vs ×2 自然尺寸），**concat 会静默混拼**。"尺寸一致性"要么由 `video.refine` 的 `target` 保证（同一项目同一 target），要么必须给 concat 加尺寸守卫（改 `concatFpsGuard` 的同构位置 `:4257-4270`）。

### 8.2 `video_interpolate`：与 upscale 结构同构的第三个后处理

| 事实 | 位置 |
|---|---|
| runner `runInterpolate` | `:4335-4449` |
| 注入键 `source_video`/`multiplier`/`out_fps`/`pad_from`/`pad_amount`/`prefix` | `:4376-4386` |
| `params` 键：`interpolateFrom`/`sourceFps`/`sourceFrames`/`multiplier`/`masterFps`/`stage`/`vfiFrames`/`padFrames`/`retimed` | `:4416-4438` |
| 非整数倍需 ffmpeg 抽取，缺 ffmpeg 显式报错 | `:4394-4408` |
| 尺寸**不变**（`width/height` 直接沿用源） | `:4422-4423` |

### 8.3 门的豁免名单（5 处，字符串硬编码 —— 统一契约的**高危遗漏点**）

| 门 | 位置 | 判定 | 是否含 interpolate 豁免 |
|---|---|---|---|
| 制片门 | `:4783-4789` | `comfy_render` + `capability.startsWith('video.')` 且 ≠ upscale/interpolate/regenerate | ✓（`:4787`） |
| 镜头表一致性门 | `:5038-5044` | 同上排除三项 | ✓（`:5042`） |
| 逐镜自检门 | `:5221-5223` | `comfy_render` + `video.` 且 ≠ upscale / ≠ regenerate | ✗ **漏了 `video.interpolate`**（`:5222`）⇒ 经 `comfy_render` 调补帧会被当"生成"拦 |
| 配置门 | `:5284-5301` | `CONFIG_POST_CAPABILITIES = ['video.upscale','video.regenerate','video.interpolate']`；`CONFIG_POST_TOOLS = {video_upscale, video_regenerate, video_interpolate, video_concat}` | ✓ |
| 创作批准门 | `:5642-5644` | 同排除三项 | ✓ |

另有一层**结构性**豁免（不靠名单）：镜头节点由 `params.shot === true` 定义（`isShotNode` `:5181-5183`），而 `shot/selfCheck` 只由 `runRender` 的视频产物写入（`:3378-3379`）。三份后处理 runner 的 `params` 里**都没有 `shot`** ⇒ 超分/重生成/补帧产物**天然不是镜头节点**，不参与逐镜自检门。这是好事，但也意味着：**统一成 `video.refine` 后如果顺手复用 runRender 的落节点逻辑，就可能把后处理产物错误打上 `shot:true`**。

### 8.4 `params` 键名的下游读者（按读取点列举）

| 键 | 读取处 | 用途 |
|---|---|---|
| `params.width` / `height` | `:3881-3882`（upscale 源尺寸）、`:4100-4101`（regenerate 源尺寸）、`:4359-4360`（interpolate）、`:3744-3745`（crop 源尺寸） | 源尺寸回退（优先 probe 之外的缓存） |
| `params.length` | `:3884`、`:4102`、`:4357`、`:2787-2788`（音频/视频时长统计） | 帧数 |
| `params.fps` | `:3601`（concat 守卫）、`:3885`、`:4105`、`:4358` | 帧率一致性 |
| `params.prompt` | `:4107`（regenerate 默认提示词） | 精修条件 |
| `params.latentFile/Frames/Width/Height` | `:4079-4083`（handoff 判定）、`:4141` | latent 交接 |
| `params.graphWidth` / `graphHeight` | `:2105-2113`（`chainGraphMismatch`，链式续接首遍尺寸判据） | 续接兼容 |
| `params.shot` / `params.selfCheck` / `params.checkFrames` | `:5181-5192`、`:6594`、`:6669` | 门与批准 |
| `params.cardVariant` / `character` / `pairedNodeId` | `:5077-5086`（fast 档形态门）、`:3821-3832` | 角色卡版本 |
| `params.assetId` | `studio/app.js:1054-1056` | 资产库回链 |
| `params.deliveryError` | `:4609`、`studio/app.js`（送达失败提示） | 渠道送达 |
| 标题里的 `Sxx` | `:4925-4928`（`shotIdFromText`）、`:5588-5591`（concat 批准按标题识别镜头） | **副作用**：`S03 片段 · 超分 ×2` 仍被当"镜头"，拼接这些派生节点必须 `canvas_approve(target='clips')` | 
| 标题/画面里的 `×` | `scripts/e2e-upscale-shortside.mjs:110` 断言标题"不写 ×N" | 标题文案被测试锁 |

---

## 9. 文档与技能：既有口径与改动面

### 9.1 核心设计文档

| 文档 | 关键结论 | 与本次需求的关系 |
|---|---|---|
| `docs/video-upscale.md:58-88`（§2.1） | `sizing` × `chunking` 两维契约、4 条硬约束、`target_width` 两种含义（事后收敛 vs 回注） | **已经是"目标语义"的一次抽象**，可直接继承 |
| `docs/video-upscale.md:91-116`（§2.2） | "5 份并列实现"、切换三入口（`workflow=` / `tier` / 设置页） | **已漂移**：`:101` 的 `workflow=` 入口已在 `lib/index.js:2256-2263` 被删（传即抛错） |
| `docs/video-upscale.md:120-133`（§3） | 交付=源×factor；`target_width` 按 32 对齐；比例永远跟源片（4032×2304 不是 16:9 3840×2160） | **1080p 精确交付不可能**的依据 |
| `docs/video-upscale.md:185-194`（§5） | 像素-帧安全线 3.0e9 / 每块 2.0e9 | 分块预算常量来源 `lib/upscale.js:269-270` |
| `docs/video-regenerate.md:27-51`（§1） | `targets` 契约、graph/delivery 分离、竖屏翻转、护栏、"尺寸不来自源片" | **1080p 已在契约里**；`:47-48` 列的校验器规则与 §2 实测一致 |
| `docs/video-regenerate.md:81-90`（§3） | 源片护栏表（fps/帧数/prompt/短边告警） | 与 `lib/regenerate.js:81-117` 一一对应 |
| `docs/video-regenerate.md:92-104`（§4） | 三条"提清晰度"路线取舍表（含生成内 2K） | 统一契约需要覆盖这三者的**表达**（不是实现） |
| `docs/video-regenerate.md:133-150`（§7） | 工具用法，含 `video_regenerate({..., target:'1080p'})` | 1080p 已是公开用法 |
| `docs/benchmarks.md:27-28,32,37` | 2K 账本：Regenerate 2K 557.3s、×2 261.6s；像素-帧包线 4.09e9 | 成本口径 |
| `docs/hires-two-pass-upscale.md:50-81` | `resolutionLock` **图锁定**形态；`params` 额外记 `graphWidth/graphHeight/upscaleScale` | 第三种"目标网格"形态（生成侧），统一契约要考虑是否收编 |
| `docs/learned-latent-upscale-2k.md:127-152`（§4） | `resolutionLock` **只锁倍率**形态；图内目标尺寸用算术模板 `"${width * 2}"` | **关键先例**：图内目标尺寸可以"跟着请求走"，不必是字面量 ⇒ 1080p 也可做成模板（推断） |
| `docs/learned-latent-upscale-2k.md:40-52` | 节点 `MinimaxH3LatentUpscaler3DRefineHandoff(mode="target dimensions", width, height, scale, align=32, keep_proportion)` | 上游节点**本身支持目标尺寸注入** ⇒ "target 语义"有原生实现可依 |
| `docs/upscale-latency-optimization-research.md:355-395` | SeedVR2 的 `resolution`=目标短边 ⇒ 促成 `short-side` 形态；`:389` 的清单草案 | 统一契约的历史来源 |
| `docs/workflows-catalog.md:23,25,26` | 三条清单的产品口径（含 1080p 1920×1080、"竖屏自动翻转"） | 改契约后需同步 |
| `README.md:6,38-41,44,157,208,236,490,496-502` | 能力总览/选型/"不改内容 vs 重画"/manifest 契约段 | 用户可见面 |
| `USER-MANUAL.md:425,846-847,881,886-890,1189,1286` | 能力表、路由表、超分 vs 重生成经验、manifest 字段表、工具参数表 | 用户可见面 |
| `docs/toonflow-comparison.md:144` | 已记录"手写校验器 vs JSON Schema 双源会漂移" | §2.4 的证据 |

### 9.2 `skills/` 里的调用点（改名/改参数的**必改面**）

| 文件:行 | 内容 |
|---|---|
| `skills/story-short-generator/SKILL.md:50-51` | 路由表：`video_upscale` / `video_regenerate(..., target='2k'|'1080p', handoff='auto')` |
| `…/SKILL.md:698` | "改档前先问超分"（内容不变 vs 重渲的判断） |
| `…/SKILL.md:725` | 自检门豁免说明（concat/upscale 后处理；regenerate 不被门拦但仍要抽帧留痕） |
| `…/SKILL.md:735,743` | 逐镜/批量确认卡的"放大本镜"选项 |
| `…/SKILL.md:808` | 拼接前 `approvals.clips` 说明 |
| `…/SKILL.md:826-827` | 超分/重生成对比表（含"只在 quality 档有实现、121–362 帧、目标只有 1080p/2k、≈541.5 s/镜"） |
| `…/SKILL.md:837,852,884,890` | 交付体积警告（20MiB）、交付清单、终检选项、分组名 |
| `skills/story-short-generator/references/single-film-mode.md:49-50` | STEP 0 的"后处理超分 / 2K 重生成"两条选路 |
| `…/single-film-mode.md:60` | 把结论写进 state `delivery` |
| `…/single-film-mode.md:70` | 自检门与后处理的豁免 |
| `skills/story-short-generator/references/series-delegated-mode.md:53` | `delivery` 六值 + 整季同一路线 |
| `skills/short-drama-series-production/SKILL.md:83,95,126,135,137,142` | 交付画质套餐表（A/B/C/D）+ `delivery` 枚举 + 成本 |
| `…/SKILL.md:221` | state 里写 `delivery` |
| `…/SKILL.md:348,389,407,413,421` | 交付对照实验、工时账、`regen2k` 硬约束（每镜 ≥124 帧 / 1440×2560 / 不混） |
| `skills/short-drama-series-production/references/production-runbook.md:23,67,98,101,103,109,168` | 开工配置、`delivery` 分派、逐镜重生成/补帧命令、交付卡选项、送达失败排查 |
| `…/references/episode-package.md:190,235` | 集制作包 ⑥ 的交付画质选项 |
| `skills/brand-promo-video-generator/SKILL.md:38,99,382,394,400,404,437` | 能力表、STEP 0 配置、拼接、超分建议、体积警告、交付清单、分组 |

**结论**：`skills/` 对这两条能力的依赖是**工具名 + 参数名 + "1080p/2k 目标名" + "quality 单档" + "121–362 帧护栏"** 五类。统一契约若改其中任一项，上表 ~25 处需同步（其中 `skills/*/SKILL.md` 还会被 `scripts/smoke-skill-contract.mjs` 之类校验）。

---

## 10. 测试：各脚本锁住了什么，改契约后会破哪些

| 脚本 | 断言主题（按段） | 改契约后的破面 |
|---|---|---|
| `scripts/smoke-upscale.mjs`（517 行，离线） | ① 5 份清单注册/无 `resolutionLock`/无 `modes`/`estSeconds`/资产槽名带倍率/`requiresNodes` 覆盖（`:44-63`）② 校验器 12 条（`:79-139`，含 `sizing`/`chunking`/`out_short_side`/`factor` 互斥）③ `planUpscale` factor 与 short-side 两形态 + 告警文案（`:158-215`）④ 探针夹具合法性与 `internal`（`:225-244`）⑤ 像素-帧预算与分块区间（`:266-298`）⑥ 切口接线 `ImageFromBatch`/`TrimAudioDuration`/接不上抛错/纯函数不改原图（`:318-364`）⑦ `probeMp4` 容错（`:415`）⑧ 注册表优先级（x4<0、x2≥0，`:425-429`）⑨ SeedVR2 图 13 节点 + 注入节点 3 + 能被切片（`:433-468`）⑩ RelayVSR ×2/×4 图 10 节点 + `steps/cfg/denoise=1/1/1` + 注入节点 8（`:472-513`） | 改 `upscale` 块名→②④全破；改注入键 `out_width`→⑨⑩破；改 `planUpscale` 返回形状→③破（`factor:null` 等）；改清单 id/priority→⑧破；改切口节点类名→⑥破 |
| `scripts/smoke-regenerate.mjs`（299 行，离线） | ① 清单契约：targets 含 1080p/2k、default=2k、护栏值、注入点、资产槽 7 个、`requiresNodes` 5 个（`:45-77`）② 方向翻转与 32 对齐（含 **1080p 竖版 1088×1920 / 1080×1920**，`:78-107`）③ 护栏 6 类（120/363 帧、30fps、无 prompt、边界 121/362、fps 读不出告警、短边告警，`:108-118`）④ 图编译 23 节点 + 9 个注入值 + 无残留哨兵 + 连线不悬空（`:120-171`）⑤ 校验器 12 条（含"误声明 upscale / resolutionLock"、latent 入口缺 `latent_file`，`:174-201`）⑥ 注册表/工具：`quality` 仍解析到 dense、sol 变体 priority 更低、工具参数表与 `render`（`:205-249`）⑦ handoff 决策 12 条（auto/latent/video + 每条 reason 关键词，`:252-288`）⑧ 28 份 balanced 清单都带旁路 `OpenH3SaveRefinedLatent` 且不写进 `requiresNodes`（`:291-297`） | 改 `regenerate` 块/目标名→①②④⑤破；把 delivery 从图里改成注入→④的 `crop` 断言（"1088 -> 1080"）需重写；改工具名/参数→⑥破；改 handoff 语义→⑦破；改 `resolution`/`tools` 枚举→`scripts/smoke-tools.mjs:148`（`INERT_ON_EMPTY_ARGS` 含 `video_upscale`） |
| `scripts/smoke-hires-lock.mjs`（427 行，离线） | `resolutionLock` 两形态：图锁定全忽略显式宽高与画布比例（`:78-87`）、必带 warning（`:90-97`）、图结构（放大→二遍低噪声→解码读二遍，`:100-141`）、不做隐式默认（`:144-153`）、无锁回归（`:156-167`）、学习式只锁倍率 + 三比例推导（`:170-213`） | 与 refine 契约**间接相关**：它是"第三种目标语义（生成内两阶段）"的守门测试。`:163`「标准实现显式 1920×1080 → 1920×1088（snap32）」是 **1080p 无法精确交付**的既有断言语义，若把 `snap32` 改成"允许非 32 对齐交付"，这条会破 |
| `scripts/e2e-upscale-shortside.mjs`（147 行，**真机**） | 用 `internal` 几何探针（`fixtures/upscale-shortside-probe.json`）跑 3 臂：A 默认短边 1080、B `target_width=1504` 反解短边（断言"短边≠默认值"，`:129`）、C `chunk_frames=60` 在 `chunking=internal` 下照办且告警点名"接缝"。每臂按**容器实测**核对交付尺寸、`params.sizing/factor(null)/shortSide`、标题写"短边"不写"×"、帧数与音轨守恒、只新增 1 节点（`:100-115`） | 这是 `short-side` 分支**唯一**真机证据；若统一契约删掉 `short-side`/`out_short_side`/`chunking=internal` 语义，此脚本失去对象；它靠 `_internals.runUpscale + implementation:` 通道（`:107`），统一后需保留内部通道 |
| `scripts/e2e-b-handoff.mjs`（140 行，**真机**） | B（latent 交接）/C（视频交接）两臂 A/B：**目标网格表硬编码** `{'1080p':{graph:[1920,1088]},'2k':{graph:[2560,1440]}}`（`:47-49`）；直连三份清单 id（`:59-61`）；分别用 `latent_file` / `source_video` 编译图并计时，产出 `result.json`（`:96-133`） | 目标表硬编码是**第四份目标尺寸副本**（清单/schema/测试）；统一契约改目标命名或新增目标必须同步此处。另外它直接 `buildGraphFromManifest`（绕过 runner），所以只锁"清单注入契约"，不锁 runner 规划 |

补充（与门相关的测试）：
- `scripts/smoke-shot-gate.mjs:156` 断言 `video_upscale` 不受自检门控；
- `scripts/smoke-config-gate.mjs:47` 断言 `comfy_render` + `video.upscale` 属于 `post`；
- `scripts/smoke-tools.mjs:148` 的 `INERT_ON_EMPTY_ARGS` 含 `video_upscale`，并校验空参数失败分支符合 `output.schema`（历史事故即 `video_upscale` 的 `plan` 返回 `null`）。

---

## 11. 统一契约的改动面汇总（按层给清单）

| 层 | 文件:行 | 要做什么 |
|---|---|---|
| 能力词表 | `lib/manifest.js:25-47` | 加 `video.refine`（或把两者收敛为一，保留旧名做别名） |
| 结构校验 | `lib/manifest.js:359-388`（`upscale` 块）、`:443-487`（`regenerate` 块）、`:421-431`、`:489-501` | 新增 `refine` 块规则；决定「不得互串」是否改为双向（当前单向，§2.3） |
| JSON Schema | `schemas/workflow-manifest.schema.json:24-40`（capability 枚举）、`:340`（upscale）、新增 refine | 否则外部工具永远看不到新能力（现已缺 `video.regenerate`） |
| 解析器 | `lib/index.js:2282-2415` | 若一个 tool 需多实现（如 draft+refine 两段），需要新形状；单实现场景可复用 |
| 尺寸规划 | `lib/upscale.js:114-182`、`lib/regenerate.js:44-129` | 定义统一 `target` 语义（名字 / 短边 / 倍率 / 精确网格），把另一侧降为特例 |
| 交付尺寸来源 | `workflows/*-regenerate-*.json` 节点 `crop`；`lib/regenerate.js:56-61` | **关键**：让 delivery 可注入（crop 改模板或改节点参数），否则"新增 1080p"仍要新清单 |
| runner | `lib/index.js:3854-4017`、`:4040-4245` | 合并公共前段（1–5 步）、统一 probe 回写（现在只有 regenerate 做，§4 第 15 行）、统一 warnings 顺序 |
| 节点 params | `lib/index.js:3981-4005`、`:4193-4220` | 保留旧键（下游 6 处读者，§8.4）+ 新增 `refine` 语义键；**不要**顺手加 `shot:true` |
| 工具面 | `lib/index.js:6734-6819`、`:6821-6887`、`comfy_render:6326-6335` | 新 tool 或统一入口；`comfy_render` 目前对后处理能力逐个 if 硬编码 |
| 配置面 | `lib/index.js:724,743-746,755,790,820,838` + `studio/app.js:284` + `schemas/episode-package.schema.json:622-630` | 若让 `settings.delivery` 真正消费：3 份枚举副本 + 破坏性语义 |
| 门 | `lib/index.js:4786-4788`、`:5041-5043`、`:5222`（**已知漏 interpolate**）、`:5285-5286`、`:5643-5644` | 5 处字符串名单必须同步；否则统一能力会被错门拦/错放 |
| 关联后处理 | `lib/index.js:4257-4270`（fps guard）、`:3646-3652`（concat 记账） | 若允许同一项目多种 target，需加尺寸守卫 |
| 文档 | §9.1 全表（尤其 `docs/video-upscale.md:91-116` 的 `workflow=` 已失效） | 至少 8 份文档 |
| 技能 | §9.2 的 ~25 处 | 工具名/参数名/目标名/护栏数字 |
| 测试 | §10 五个脚本 + `smoke-shot-gate:156`、`smoke-config-gate:47`、`smoke-tools:148` | 改名/改形状即破 |

---

## 12. 附：可直接复用的既有结论

1. **"目标语义"已被三种形态验证过**：`factor`（源×倍率，`lib/upscale.js:159-181`）、`short-side`（目标短边回注，`:124-156`）、`targets`（命名固定网格，`lib/regenerate.js:44-63`）。统一契约不必发明第四种，只需定义**它们的公共子集**：`{target 或 (factor|shortSide)} → {graph 网格?, delivery 尺寸}`。
2. **图内目标尺寸可以是算术模板**（`docs/learned-latent-upscale-2k.md:132-134`，`"${width * 2}"`），说明"让模型按目标渲染"在清单层是可行的——这是把 `short-side` 的"回注"思想推广到 `target` 的现成先例。
3. **"事后收敛"与"按目标渲染"的差别有实测**：降采样会削掉合成高频（`docs/video-upscale.md:174-175`，5376→4032 使有效宽 2352→2268）⇒ 统一契约应优先"按目标渲染"，把 `target_width` 的事后缩放标为降级路径。
4. **1080 不是 32 的倍数这件事被三处独立确认**：`lib/manifest.js:437-438,462-466`、`lib/regenerate.js:54-58`、`scripts/smoke-regenerate.mjs:58,82-86,149`。任何"精确 1920×1080"方案都必须回答"图内渲染 1088 再裁"还是"改对齐粒度"——现在的答案是前者，且裁切写在图里（§1.2）。
5. **`internal` 清单被两套规则区别对待**（解析器 `lib/index.js:2135` 排除 vs handoff 手写路径 `:4072` 不排除）。统一契约若复用 handoff，需要显式决定"internal 是否允许作为隐式第二实现"。
