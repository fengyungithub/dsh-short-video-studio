# 新增图片模型（MiniMax-H3-Image）· 插件侧接入点全清单

> 调研范围：`dsh-short-video-studio` 仓库（branch 当前 checkout），**只读代码**，不改实现。
> 证据格式 `文件:行号`；行号以本 checkout 为准（`package.json` version 1.20.0，package.json:3）。
> 结论先行：**「新增一个图片模型家族」在代码面上基本是零改动**（清单是数据，注册表热重载，档位解析按 `group` 家族聚合）；真正需要写代码的只有三处：① 新**能力**（不是新家族）才要动能力词汇表与工具面；② 新**注入原语/尺寸策略**；③ 新**提示词 skill**（skill 目录 + 一个契约冒烟脚本 + 文档）。§7 给最小改动清单。

---

## 0. 一页速查（必读的三条结论）

| 问题 | 结论 | 证据 |
|---|---|---|
| 新增图片模型要写代码吗？ | 同一能力（`image.text2image` / `image.image2image`）下新增家族＝**纯数据面**：加 `workflows/<family>-<tier>.json`，注册表按目录指纹自动重载，设置页/`comfy_list_workflows` 自动出现 | lib/index.js:1723-1774（指纹+重载）、lib/index.js:2626-2627（按 group 聚）、lib/index.js:2695-2731（API 体） |
| i2i 参考图上限在哪校验？ | **完全没有运行时校验**。清单里的 `params.<名>.max` 只在加载期校验「是正整数」，runner 从不读它；工具 schema 的 `ref_nodes` 也没有 `maxItems` | manifest.js:229（只校验形状）、lib/index.js:3255-3259（无上限循环上传）、lib/index.js:6440（无 maxItems） |
| 提示词 skill 从哪装到用户目录？ | 插件 `apply()` 启动时调 `installBundledSkills()` → `syncBundledSkills()`，把 `packageRoot/skills/*` 复制到 `~/.dsh/skills/`，带内容哈希版本戳，用户改过则不覆盖 | lib/index.js:8368 → 8318-8325 → 8223-8315 |

---

## 1. 清单契约（`lib/manifest.js`）

### 1.1 顶层字段：哪些必填、哪些被硬校验

`validateManifest()`（manifest.js:101-668）是唯一的加载期硬门，`loadBuiltinManifests()` 里校验失败的清单**直接不入注册表**（manifest.js:924-928；决策「拒绝加载，不静默降级」见 99 行注释）。

| 字段 | 必需 | 校验位置 | 规则 |
|---|---|---|---|
| `id` | **是** | manifest.js:108-109 | 非空字符串，`^[a-z0-9][a-z0-9._-]*$`，**必须小写**、以字母/数字开头 |
| `capability` | **是** | manifest.js:110 | 必须命中 `CAPABILITIES`（manifest.js:26-52） |
| `graph` | **是** | manifest.js:178-215 | `{nodeId: {class_type, inputs}}`，非空；每个节点 `class_type` 必填（185）；`inputs` 里的 `["id", idx]` 连线必须指向存在的节点（190-196，`$model` 哨兵除外） |
| `params` | **是**（schema 里 required） | manifest.js:221-251 | 必须是对象；每项都要 `inject` + `to`（详见 §1.3） |
| `version` | schema 必需 | manifest.js:112 | 可选但给了就必须是 ≥1 整数 |
| `runner` | 否 | manifest.js:111 | 只允许 `'comfyui'` |
| `tier` | 否（**参与档位解析的必要条件**） | manifest.js:115 | `fast|balanced|quality` |
| `group` | 否 | manifest.js:116 | 非空字符串；**家族聚合的唯一依据**，缺省=自身 id（lib/index.js:2150） |
| `displayName` / `description` / `assets.<key>.label` | 否 | **无校验**（schema 只声明 `string`） | `displayName` 用于 UI 与工具渲染（lib/index.js:2632、2712）；`label` 是资产槽的展示名 |
| `note` | 否 | manifest.js:124 | 字符串；UI 一行事实（lib/index.js:2640） |
| `accel` | 否 | manifest.js:117 | 字符串（如 `sol`），只做 UI 标注 + 同档排序让位（lib/index.js:2145） |
| `priority` | 否 | **无校验** | 同能力候选排序权重（lib/index.js:1752-1754、2142-2147） |
| `internal` | 否 | manifest.js:125 | 布尔；`true` 时永不参与档位解析/UI（lib/index.js:2006、2154、2622-2623） |
| `estSeconds` | 否 | manifest.js:123 | 正数秒；UI 显示（lib/index.js:2639、7302） |
| `requiresNodes` | 否 | manifest.js:118-122 | 非空字符串数组；预检用（lib/index.js:2638，`assertImplementationUsable` 2278） |
| `output` | 否 | manifest.js:157-160 | 对象；`mediaType ∈ image|video|audio`；`hasAudio` 等其它键不校验 |
| `modelNode` | 否 | manifest.js:214 | 只有用到 `$model` 时才校验类型 |
| `lengthGrid` | 否 | manifest.js:129-134 | `[步长, 偏移]` 两个正整数（视频用，图片不需要） |
| `chain` / `upscale` / `interpolate` / `regenerate` / `refine` / `resolutionLock` | 否 | 见 manifest.js:139-155 / 321-337 / 373-402 / 407-433 / 460-660 | 后处理/视频专用；图片清单**不要声明**（`resolutionLock` 对图片无意义，会让交付尺寸被 `manifestDeliverySize` 再乘一次，lib/index.js:2084-2088） |
| `constraints` | 否 | manifest.js:663-665（仅对象）；`maxDurationFramesByRatio` 另有形状校验（343-357） | **`constraints.aspectRatios` 不校验、运行时也不读**（全仓库只有生成器/冒烟引用它：scripts/make-image-variants.mjs:111、scripts/smoke-hires-lock.mjs:225），属文档性元数据 |

> schema 侧的对应物是 `schemas/workflow-manifest.schema.json`：`required` = id/version/capability/graph/params（第 7-13 行），**`additionalProperties: true`**（第 14 行）⇒ 新加字段不会让 schema 变红，只有能力枚举（第 26-38 行）需要跟随新**能力**更新（见 §5.7）。

### 1.2 `assets` 槽位（换模型文件的唯一入口）

- 形状：`assets.<key> = { kind?, default, env?, label? }`；校验在 manifest.js:162-175：
  - `default` **必填非空字符串**（170）；
  - `kind` 可选，限定 `checkpoint|clip|vae|lora|other`（manifest.js:82、171）——**没有 `unet` 这个取值**，UNet 权重按惯例写 `checkpoint`（workflows/qwen-image-21-t2i-quality.json:21-26）；
  - `env` 可选字符串（172），作为**最高优先级**覆盖（resolveAssets，manifest.js:675-684：`env > assetOverrides > default`）。
- 图里的引用写法是字符串占位 `"$assets.<key>"`（manifest.js:16、代码注释 198-205）：
  - 校验期：`walkGraphStrings` 扫 `$assets.x`，**未在 assets 里声明就 fail**（manifest.js:199-205）；
  - 编译期：`replaceAssets` 把字符串里的占位替换成解析后的文件名（manifest.js:822-831、845-847）。
- `mode.loras[]` 引用的 `asset` 也必须在 assets 里（manifest.js:268-275），运行期插 `LoraLoaderModelOnly`（manifest.js:780-788）。
- 用户覆盖：`getAssetOverrides()`（lib/index.js:1915-1929）叠加 `LEGACY_MODEL_ASSET_MAP`（旧 `models.*` 键）→ `effectiveAssetsOf()` 供 UI 显示实际生效值（lib/index.js:2734-2741）。

### 1.3 `params` 注入原语（scalar / image via:field / image via:node / video / audio）

校验（manifest.js:221-251）：

- `inject` 必须 ∈ `scalar|image|video|audio`（80、226）。
- `image` / `audio`：`via` 必须 ∈ `field|node`（227-228）；`max` 可选但必须是正整数（229，**仅校验形状，运行时不使用**）；`preprocess` 必须是数组（230）；`input` 可选非空字符串（232，加载器输入字段名，缺省按 `LoadImage→image` / `LoadAudio→audio` 推导，manifest.js:751-753）。
- `video`：**只支持 `via:'field'`**（234-236）。
- `to` 必填，可以是单个对象或数组（237-249）；每个目标必须 `{node, field}`，且 **`to.node` 必须存在于 graph**（246-248，2026-11 补的加载期护栏，避免排队后才抛错）。

编译（`buildGraphFromManifest`，manifest.js:802-897）：

| 原语 | 语义 | 代码 |
|---|---|---|
| `scalar` | 把 job 值写到 `to.node.inputs.<field>`；`to` 可以是数组 → 一值多写（如宽高同时写 3 个节点） | manifest.js:855-857；多点示例 workflows/flux-text2image-quality.json:189-222 |
| `image` + `via:'field'` | 把**已上传的文件名字符串**写到字段（如 `LoadImage.image`、`LoadVideo.file`） | manifest.js:866-869 |
| `image` + `via:'node'` | 为每张图建 `LoadImage`（+可选 `preprocess` 链）→ 把 `[新节点, 0]` 连线写到字段；`to.field` 支持 `"${i}"` 模板，**`i` 由循环注入** | manifest.js:870-875、`buildImageChain` 750-765、`resolveTemplate` 722-747 |
| `video` + `via:'field'` | 文件名写字段 | manifest.js:858-863 |
| `audio` | 与 image 同构，加载器换 `LoadAudio`（`p.node` 或默认 `LoadImage`，字段 `audio`） | manifest.js:876-890 |

关键细节：

- **字段名本身可以是模板**，且支持纯算术（不是任意表达式）：`"images.image_${i+1}"` 就是给 Qwen 的 1 起槽位准备的 —— 这句设计意图明写在 manifest.js:704-706。求值器 `evalTemplateArithmetic`（manifest.js:708-720）只允许 `0-9+-*/().` 与 job 里的数值标识符。
- 缺省值：`job[name]` 为空时取 `params[name].default`，仍为空则**跳过注入**（manifest.js:851-853）——所以「参考图预算」这类档位差异可以写成每档清单的 `params.reference_pixels.default`（qwen i2i 三份文件的 `default` 都在第 **186** 行：fast `768` / balanced `1056` / quality `2048`，即 workflows/qwen-image-21-i2i-fast.json:186、-balanced.json:186、-quality.json:186）。
- `buildRenderGraph` 还有一条兜底：**opts 里出现的新字段会自动进 job**，只要清单 `params` 里有同名键（lib/index.js:2776-2780）——新增注入点不必改 runner，前提是键名与工具入参一致。

### 1.4 分辨率：`resolution` 策略与尺寸推导链

校验（manifest.js:280-308）：

- `policy ∈ explicit | aspect-ratio`（288-290）；
- `longSide` 必须是 **32 的倍数**正整数（291-293，原因：画布比例 × 长边推出来的另一边必须也 32 对齐）；
- `snap` 正整数（294）；`default` 是 `[w,h]` 或 `{档位: [w,h]}`（296-306）。

推导（`computeManifestSize`，lib/index.js:2041-2081）优先级：

1. `resolutionLock.graph`（仅视频两阶段实现）→ 直接返回（2046-2049）；
2. 显式 `width && height`（2050-2052）；
3. **只给一边** → 另一边按画布比例、再退 default 比例、再退 16:9（2053-2069）；
4. `policy='aspect-ratio'` → `long = mode.longSide || resolution.longSide || 1344`，按画布比例分配长短边（2070-2076）；
5. `resolution.default`（2077-2079）；
6. 兜底 1344×768（2080）。

交付尺寸：`manifestDeliverySize` = 图尺寸 × `resolutionLock.scale`（2084-2088），并对被改写的尺寸发 `warnings`（`resolutionLockWarning`，2096-2109）。图片产物落盘后还会**读真实像素回写**节点 `width/height`，与推导值不同时另记 `graphWidth/graphHeight`（lib/index.js:3370-3380、3410-3419）。

> i2i 的「尺寸」特殊：清单仍有 `resolution`（方形 default），但**没有 width/height 注入点** ⇒ `runRender` 的「参数无注入点」检查会发 warning（lib/index.js:3125-3135），尺寸实际由参考图与实现内部缩放决定（workflows/qwen-image-21-i2i-quality.json:8 的 note、flux2-img2img-quality.json:8）。

### 1.5 `constraints`

- 只校验整体是对象（manifest.js:663-665）。
- 唯一有形状校验的子键是 `constraints.maxDurationFramesByRatio`（manifest.js:343-357，键必须是 `"1:1" / "9:16"` 形式，值正整数），且**只声明不强制**（注释 339-342）。
- `constraints.aspectRatios`：无校验、运行时无消费者（见 §1.1 表末行）。

### 1.6 tier / group / estSeconds / requiresNodes / output 在运行时的用途

| 字段 | 消费者 | 行号 |
|---|---|---|
| `tier` | 档位候选池 `tierImplementations` | lib/index.js:2153-2155 |
| `tier` + `group` | 矩阵分组 `describeTierMatrix` / `groupNameOf` | lib/index.js:2150、2626-2627 |
| `tier` + 可用性 | 预检 `checkAvailability` / `assertImplementationUsable` | lib/index.js:2263-2287 |
| `estSeconds` | 设置页下拉标签、`comfy_list_workflows` 的「约 Ns」 | lib/index.js:2639、7302；lib/client.js:568-575 |
| `requiresNodes` | 缺节点 → 该实现 `available:false`（不静默回退） | lib/index.js:2628-2649、2278-2287 |
| `output.mediaType` | 决定画布节点 `kind`、是否走「图片 count/read-back」分支 | lib/index.js:3369-3379 |
| `output.mediaType='audio'` | 让 runner 跳过分辨率推导（音频能力） | lib/index.js:3120、3149、3160-3164 |
| `modes.<tier>.steps` / `.longSide` / `.loras` / `.referencePixels` | 步数缺省、长边缺省、LoRA 链、UI 展示 | lib/index.js:3159-3164、2071、manifest.js:780-788、2644-2645 |
| `priority` | 同档排序（降序）、隐式默认档 | lib/index.js:1752-1754、2142-2147 |

### 1.7 三份清单逐字段对照

**A. 文生图成片档** `workflows/qwen-image-21-t2i-quality.json`

| 字段 | 位置 | 值/形态 |
|---|---|---|
| `id` / `version` / `capability` / `runner` | 2-5 | `qwen-image-21-t2i-quality` / 1 / `image.text2image` / `comfyui` |
| `displayName` / `description` / `note` | 6-8 | note 里写了「40-50 步建议」「2048 实测 63-65s」「RGBA 固定句」等事实 |
| `tier` / `group` | 9-10 | `quality` / `qwen-image-21-t2i` |
| `estSeconds` | 11 | 45 |
| `requiresNodes` | 12-14 | `['TextEncodeQwenImage21']` |
| `output` | 15-18 | `{mediaType:'image', hasAudio:false}` |
| `modelNode` | 19 | `'1'` |
| `assets` | 20-39 | unet/clip/vae 三个槽，`kind` = checkpoint/clip/vae，各自带 `env` + `label` |
| `graph` | 40-131 | `UNETLoader → CLIPLoader/VAELoader → TextEncodeQwenImage21 → EmptyLatentImage → KSampler(cfg=1,euler/simple) → VAEDecode → SaveImage` |
| `params` | 133-176 | `prompt`(scalar→4)、`width/height`(scalar→5)、`seed/steps`(scalar→6)、`prefix`(scalar→8)；**没有 guidance 注入点**（所以传 guidance 会 warn，lib/index.js:3127-3135） |
| `modes` | 177-182 | `{quality:{steps:40,longSide:2048}}` |
| `resolution` | 183-191 | `{policy:'aspect-ratio', snap:32, longSide:2048, default:[2048,1152]}` |
| `constraints` | 192-200 | `aspectRatios: ['16:9','9:16','1:1','4:3','3:2']`（无消费者） |

**B. 图生图成片档** `workflows/qwen-image-21-i2i-quality.json`

| 字段 | 位置 | 值/形态 | 与 A 的差异 |
|---|---|---|---|
| `capability` | 4 | `image.image2image` | 能力不同 |
| `tier`/`group`/`estSeconds` | 9-11 | `quality` / `qwen-image-21-i2i` / 60 | 独立家族 |
| `requiresNodes` | 12-15 | `+QwenImage21Cache` | 缓存节点也预检 |
| `graph` | 41-140 | 多一层 `QwenImage21Cache(model=$model)`（63-73）；`TextEncodeQwenImage21` 带 `vae` 输入与 `resolution`（74-89）；**Sample latent 直接取 `TextEncodeQwenImage21` 的第 2 输出**（`latent_image: ["5",2]`，111-114）⇒ 尺寸由参考图决定 | 图结构与 A 不同 |
| `params` | 141-188 | `prompt/seed/steps/prefix` + **`refs`**（170-179）+ `reference_pixels`（180-187） | 无 width/height |
| `params.refs` | 170-179 | `{inject:'image', via:'node', node:'LoadImage', to:{node:'5', field:'images.image_${i+1}'}, max:10}` | **1 起槽位 + 内嵌算术**；`max` 仅声明 |
| `params.reference_pixels` | 180-187 | `{inject:'scalar', to:{node:'5',field:'resolution'}, default:2048}` | 档位差异靠每份清单的 `default` 注入，不靠 runner 读 `modes.referencePixels` |
| `modes` | 189-194 | `{quality:{steps:40, referencePixels:4194304}}` | `referencePixels` 只被 UI 显示（lib/index.js:7298）与冒烟断言（scripts/smoke-manifest.mjs:102）使用 |
| `resolution` | 195-202 | `{policy:'aspect-ratio', snap:32, default:[2048,2048]}` | **无 `longSide`**（尺寸不来自画布比例） |
| `constraints` | 203-205 | `aspectRatios: []` | — |

**C. FLUX.2 图生图成片档** `workflows/flux2-img2img-quality.json`

| 字段 | 位置 | 值/形态 | 与 B 的差异 |
|---|---|---|---|
| `group` / `estSeconds` | 10-11 | `flux2-img2img` / 30 | 另一家族 |
| `assets` | 17-42 | 多一个 `turbo_lora`（`kind:'lora'`，36-41） | 仅 fast 档用（见 fast 文件 279-289） |
| `graph` | 43-230 | `ImageScaleToTotalPixels(scale) → GetImageSize(dim) → Flux2Scheduler/EmptyFlux2LatentImage` 用 `dim` 定尺寸；`VAEEncode(enc) → ReferenceLatent(reflat)`；`SamplerCustomAdvanced` | 尺寸从参考图经 `ImageScaleToTotalPixels` 推出 |
| `params.refs` | 260-269 | `max: 1`（单张参考图） | Qwen 是 10，FLUX 是 1 |
| `params.ref_megapixels` | 270-277 | `default: 2`（写 `scale.megapixels`） | Qwen 是边长形式的 `reference_pixels` |
| `modes` | 279-284 | `{quality:{steps:30, referencePixels:2000000}}` | 同 B 的「展示用」语义 |

> 三份的档位产物都由 **模板生成**：`scripts/image-templates/*.json` → `scripts/make-image-variants.mjs`；生成器把 `refBudget[tier]`（总像素）按 `refTarget.unit` 换算成边长或 megapixels，并回填 `modes.<tier>.referencePixels` 与 `params.<param>.default`（scripts/make-image-variants.mjs:64-86）。**不要手改 `workflows/<family>-<tier>.json`**（该脚本头注释 5-8；`--check` 会抓漂移，见 §5.6）。

---

## 2. 档位解析（fast / balanced / quality）与设置页

### 2.1 函数链（按执行顺序）

| 步骤 | 函数 | 行号 |
|---|---|---|
| 1 | 工具入参取档：`tierFromArgs`（`tier` 优先，`mode` 作兼容别名） | lib/index.js:2292-2298 |
| 2 | 配置卡注入缺省档（仅 `settings.configured` 时，图片读 `settings.imageTier`） | lib/index.js:3102-3110 |
| 3 | 解析实现：`resolveTieredManifest(capability, tier, explicit, {registry, chainOnly})` | lib/index.js:2334-2467（入口 3117） |
| 4 | 候选池：`tierImplementations` = 该能力该档、非 `internal`、`sortTierCandidates` 排序 | lib/index.js:2153-2155、2142-2147 |
| 5 | 分组：`groupNameOf`（显式 group，缺省自身 id） | lib/index.js:2150 |
| 6 | 可用性预检：`assertImplementationUsable` → `checkAvailability`（`requiresNodes`） | lib/index.js:2278-2287、2263 |

### 2.2 解析顺序（`resolveTieredManifest` 内部）

1. **显式实现**（只走内部 `_internals` 的 `implementation=` 通道；工具面传 `workflow=` **直接报错**）：2338-2361；`explicitImplementationOf` 的拒绝逻辑在 2308-2316。
2. **能力完全未分档**（无任何清单声明 `tier`）→ 旧路径 `resolveManifest`（preferred 命中的实现 id 或候选首个），并 warn 忽略档位请求：2367-2378。
3. **`cfg.pins[capability]`**（可写实现 id 或家族名；跨档/跨能力冲突报错）：2388-2393；实现 `resolvePinnedImplementation` 1790-1814。
4. **用户策略 / `cfg.tiers` 快照**：2397-2431（策略缺档 → 显式报错，2411-2413；选中实现跨档/跨能力/`internal` → 报错，2419-2423）。
5. **`cfg.preferred[capability]` = 家族优先序**：2433-2447；`getPreferred` 1776-1779。**写家族名（= `group`）即可跨档生效**，这是图片从「未分档 + mode 轴」迁到「一档一清单」后旧配置继续有效的机制（注释 2433-2436）。
6. **该档候选首个**（`sortTierCandidates`：priority 降序 → 无 `accel` 优先 → id 升序）：2449-2466。
7. 该档无实现 → 报错并列出可用档位：2453-2463。

> 隐式默认档是 `quality`（`DEFAULT_TIER = 'quality'`，lib/index.js:169；未指定档时 warn，2380-2381）。

### 2.3 `comfy_list_workflows` 返回字段来自哪

- 工具定义：lib/index.js:7234-7332。
- `capabilities[]` 字段：`default`（preferred[0] 或首个清单）、`tiered`、`tiers`、`selection`、`groups`、`unclassified`、`workflows[]`（id/displayName/modes/tier/group/accel/internal/requiresNodes/estSeconds/output/constraints）、`tierInfo`（每档一行：`ok / count / longSide / referencePixels / regenerateTargets / estSeconds / missing`）、`diagnostics`（实现 id / 家族 / 策略，排障用）：7262-7307。
- `tierInfo.longSide` = `modes[tier].longSide`，否则 `resolution.longSide`；`referencePixels` = `modes[tier].referencePixels`：7292-7298。
- 渲染文案：有 `longSide` → 「长边 N」，否则有 `referencePixels` → 「参考图预算 N px」，否则「跟随输入」：7245-7253。
- 数据源头是 `describeTierMatrix`（lib/index.js:2616-2692）：`groups` 由 `m.tier && !m.internal` 的清单按 `groupNameOf` 聚合（2622-2627），每档再 `sortTierCandidates` 排序（2655）。

### 2.4 设置页如何列出可选项

设置页在**浏览器半** `lib/client.js`（package.json:26 的 `./client` 导出），数据来自 `/api/workflows`（client.js:224）→ 后端 `describeWorkflowsApi`（lib/index.js:2695-2731；该 HTTP 面在 USER-MANUAL.md:1320 被称为「内部面，排障用」）。

- 能力分块：`tieredBlock(c)` 渲染「策略（单选）+ 逐档实现（自由组合）+ 未分级清单」（client.js:578-746）；
- 逐档下拉选项文字只用「短 id + ⚡加速 + 实测耗时 + 可用性」，避免撑破控件（client.js:565-575）；
- 家族短 id 的推导：`groups.find(x => id.startsWith(x.id + '-'))`（client.js:581-584）；策略摘要读后端算好的 `c.effective`（client.js:596-605，`effectiveTiersOf` lib/index.js:2577-2599）；
- 导入工作流表单：组名 + 档位即自动命名 `<组名>-<档位>`（client.js:893-900）；
- 资产覆盖选择器：列出全部清单（client.js:887-892）。

画布「⚙ 配置」面板是**另一套**：`studio/app.js` 的 `CONFIG_FIELD_DEFS` 把 `imageTier` 硬编码成三档下拉（studio/app.js:283），只写项目 settings，不列实现。

### 2.5 新增一个 `group` 后会自动出现吗？

**会，纯配置面（目录里放 JSON 即可）**：

1. `getRegistry()` 每次调用比对目录指纹（文件名+mtime+size），变了就 `reloadRegistry()`（lib/index.js:1723-1774）——新增/重写清单**不需要重启 dsh**（注释 1768-1770）。
2. `reloadRegistry` 同时读内置 `workflows/` 与用户 `~/.dsh/dsh-short-video-studio/workflows/`（用户同名遮蔽内置）：1737-1760；用户目录可用 `DSH_SVS_USER_WORKFLOWS` 指向临时目录（1715-1717）。
3. `describeTierMatrix` 按 `group` 自动聚合（2626-2627），`describeWorkflowsApi` 自动透出（2697-2729），设置页自动渲染（client.js:578+），`comfy_list_workflows` 自动列出（7288-7305）。
4. 同档排序由 `priority`（默认 0）与 id 决定（1752-1754、2142-2147）⇒ **新家族不会抢走隐式默认**，除非你写正 `priority` 或用 `preferred`/`pins` 指向它。

需要提供的「让 UI 不裸奔」的元数据：`displayName`（家族标题，`familyDisplayName` 会去掉末尾「（…）」后缀当策略名，lib/index.js:2522-2527）、`note`（一行事实，2640）、`estSeconds`（耗时，2639/7302）、`requiresNodes`（缺节点置灰，2638）、以及每档 `modes.<tier>` 的 `longSide` 或 `referencePixels`（尺寸读法，7297-7298）。

**代码面仍然存在的两处旧口径（会影响新图片家族的 UI，属既有 drift，不是新模型引入）**：
- 生成条 i2i 的档位下拉读的是 `modesOf()`，而该函数只读 `unclassified` 清单（client.js:1129-1136、1629-1635）——图片已分档后 `unclassified` 为空，下拉会一直显示「档位读取中…」；
- 生成条 t2i 的尺寸提示走 `unclassifiedLongSide()`（client.js:1121-1130、1141、1160、1613），分档后返回 null，实际回落到硬编码 1344。

---

## 3. i2i 参考图通道（最多几张？怎么解析？）

### 3.1 两个入口，只有一个是 i2i

| 工具 | 能力 | 能否传参考图 |
|---|---|---|
| `comfy_generate_image` | **硬编码** `image.text2image`（lib/index.js:5861） | **不能**：schema 里没有 `ref_nodes`（lib/index.js:5831-5851） |
| `comfy_render` | 任意 capability | 能：`ref_nodes`（lib/index.js:6440）、`ref_variant`（6441） |

⇒ 新增 H3-Image 的 i2i 路径**必须**走 `comfy_render(capability='image.image2image', ref_nodes=[...])`；`skills/image-generate/SKILL.md:17` 也是这么写的。

### 3.2 解析链（画布节点 id / 资产 id → 待上传文件）

1. `runRender` 里 `refNodes` 原样接收（lib/index.js:3209）；角色卡双版本替换**只对 `video.*` 生效**（3212-3217，`resolveCharacterRefs` 3031-3083）⇒ 图片 refs 不做任何选版改写。
2. 逐个解析并上传：`for (const rid of refNodes) resolveRefImage(...)`（3254-3259）。
3. `resolveRefImage`（2796-2807）：
   - **资产 id**（`character:` / `scene:` / `style:` …）→ `isAssetRef`（lib/assets.js:121）+ `resolveAssetImagePath`（lib/assets.js:212）拿绝对路径 → `readFile` → `comfyUploadImage`；
   - **画布节点 id** → `uploadCanvasNodeImage`（2785-2794）：按 `node.media` 拼绝对路径，读文件 → 上传。
4. 上传实现：`comfyUploadMedia` POST `/upload/image`（`form.image` + `overwrite=true`），返回 `{name,...}`（lib/index.js:414-425）；`comfyUploadImage = comfyUploadMedia` 别名（428）。
5. 上传结果数组进 `job.refs`（3328 → buildRenderGraph 2773 → 清单 `params.refs` 循环注入，见 §1.3）。

### 3.3 有没有图数上限校验？——**没有**

- 清单 `params.<名>.max`：只在加载期校验「正整数」（manifest.js:229），**运行期零消费者**（全仓库 grep：无 `refs.max` / `.max` 读取；lib/index.js 里唯一的 `max` 相关是音频 `AUDIO_REF_MAX_COUNT`，430-435、1989-1999）。
- `runRender` 的上传循环没有上限/去重检查（3255-3259），传 20 张就上传 20 张。
- 工具 schema：`comfy_render.ref_nodes` 是 `{type:'array', items:{type:'string'}}`，**无 `maxItems`**（lib/index.js:6440）；`comfy_generate_video.ref_nodes` 同样无（5882）。
- `buildGraphFromManifest` 对多出来的图只是继续 `setField("images.image_N")`（manifest.js:870-875）——字段名完全由清单模板决定，**不会与图的既有键做数量校验**。
- 现有清单的实际「上限」都是**声明式的**：Qwen i2i `max: 10`（workflows/qwen-image-21-i2i-quality.json:178）、FLUX.2 i2i `max: 1`（workflows/flux2-img2img-quality.json:268），只用于文档与人工约定；`docs/workflows-catalog.md:13` 把 Qwen「最多 10 张」写成事实描述。

### 3.4 与 H3-Image 官方「最多 16 张」的关系

- 插件的槽位命名空间本身是按 16 准备的：Qwen 的节点字段就是 `images.image_1…image_16`（**1 起**），清单里用 `"images.image_${i+1}"` 映射 0 起的 refs 下标 —— 这条设计意图写在 lib/manifest.js:704-706。
- 因此 H3-Image 若同构（节点接受 `image_1..image_N` 或 `images.image_N`），**只需在清单里写 `max: 16` + 正确的 `to.field` 模板**，零代码即可支持 16 张。
- 若要做**真正的** 16 张强制，需要新增代码（三选一，均属可选增强）：
  1. 在 `runRender` 上传前按 `manifest.params[<图槽名>].max` 截断/报错（改动点：lib/index.js:3255 前）；
  2. 在 `validateManifest` 增加语义校验（`to.field` 模板里的槽位命名与 `max` 一致性）——改动点 manifest.js:227-233；
  3. 在工具 schema 给 `ref_nodes` 加 `maxItems`（只能按能力统一写死，无法按实现区分，不推荐）。
- 另注意：**画布输入框生成条**的 i2i 只允许 1 张参考图（`st.refs[0]`，lib/client.js:1615-1621），视频 r2v 上限 8（lib/client.js:1661、1497）。若产品上要「多图参考」的手动入口，这块 UI 也要放宽——那是浏览器半的改动，不在清单层面。

---

## 4. 提示词 skill 机制

### 4.1 安装入口（skill 从 `skills/` → `~/.dsh/skills/`）

| 环节 | 代码 | 行号 |
|---|---|---|
| 触发点 | `apply(hostCtx)` 启动时调 `installBundledSkills()` | lib/index.js:8360、**8368** |
| 收集 | `srcRoot = resolve(packageRoot,'skills')`，`dstRoot = join(homedir(),'.dsh','skills')` | lib/index.js:8320-8323 |
| 同步策略 | `syncBundledSkills({srcRoot,dstRoot,pluginVersion,refresh})`：无目录→复制+落戳；有戳且未被改→刷新；被改→**不覆盖**只提示；无戳且内容相同→收编补戳；无戳且不同→视为第三方同名，`conflicts` 提示；源里已删的带戳目录→**孤儿回收** | lib/index.js:8223-8315 |
| 安装标记 | `.dsh-studio-manifest`（`name/source/pluginVersion/contentHash/installedAt`） | lib/index.js:8139、8170-8183 |
| 内容哈希 | `hashSkillDir`：排序后「相对路径+内容」sha256，跳过标记与 `.DS_Store` | lib/index.js:8189-8209 |
| 刷新开关 | `DSH_SVS_SKILL_REFRESH=off|force`（缺省=按戳刷新） | lib/index.js:8141、8255-8273 |
| 测试接缝 | `_internals` 导出 `syncBundledSkills/hashSkillDir/readSkillStamp/readPluginVersion/STUDIO_SKILL_MARK` | lib/index.js:8478-8483 |

> 结论：**新增 h3-image-prompt-writing 只要在 `skills/` 下建目录**（带 SKILL.md + meta.yaml + 可选 references/scripts），下次插件加载就会自动安装到 `~/.dsh/skills/`；不需要改安装逻辑。若目录里**不带** `.dsh-studio-manifest` 也会被安装并补戳（smoke 用例 [1] beta，scripts/smoke-skill-install.mjs:46、54）。

### 4.2 `scripts/smoke-skill-install.mjs` 断言什么

全程在临时目录跑，不碰真实 `~/.dsh/skills`（scripts/smoke-skill-install.mjs:7、27-30）。10 组用例：

| 组 | 行号 | 断言 |
|---|---|---|
| [1] 首次安装 | 44-54 | 复制全部目录 + 落戳（版本/哈希/时间）；无标记的也安装并补戳 |
| [2] 重复同步 | 56-61 | 不重写、不刷新、记 upToDate |
| [3] 源变更 | 63-70 | 自动刷新 + 更新版本戳与哈希 |
| [4] 用户改过 | 72-79 | 不覆盖、记 keptUserEdited、戳不变 |
| [5] force | 81-85 | 覆盖用户改动 |
| [6] off | 87-91 | 完全不碰已有目录 |
| [7] 旧版无哈希戳 | 93-109 | 内容一致→补戳；不一致→按用户改过处理 |
| [8]/[8b] 收编 / 第三方同名 | 111-132 | 内容一致→adopted；不同→conflicts 且不覆盖 |
| [9] 哈希与 mtime 无关 | 134-143 | 标记文件不参与哈希 |
| [10]…[10c] 孤儿回收 | 145-175 | 源里删掉的带戳目录→reaped；用户改过的→keptOrphans；无戳→永不删；off 不回收；force 连用户改过的一起回收 |

⇒ 新增/改名 skill **不需要**改这个脚本（它用临时 bundle 自造 alpha/beta/legacy/foreign 等）。

### 4.3 `scripts/smoke-skill-contract.mjs` 断言什么（以及不覆盖什么）

- 覆盖范围：`schemas/episode-package.schema.json` + fixture 校验（scripts/smoke-skill-contract.mjs:30-75）、跨字段规则（77-100）、以及**三个短剧 skill** 的文本契约（103-179：story-short-generator / short-drama-series-production / short-drama-series-writer 的路由词、`groupOrder` 10 组、PACK 12 项自检、h3-prompt-writing 的 studio-mapping 含 bgmMode 等）。
- **不覆盖**任何图片/提示词 skill ⇒ 新增 h3-image-prompt-writing 不需要碰它（唯一相关的是它读了 `lib/index.js` 文本做断言，如 164 行「禁止提示『AI 不代劳』」——与图片无关）。

### 4.4 `scripts/smoke-image-prompt-skill.mjs` 断言什么（新 skill 的模板）

脚本把 skill 名硬编码为 `qwen-image-prompt-writing`（scripts/smoke-image-prompt-skill.mjs:20），检查 5 类：

1. **文件骨架**（33-46）：`SKILL.md`、`meta.yaml`、`references/t2i-spec.md`、`references/edit-spec.md`、`references/examples.md`、`references/studio-mapping.md`、`scripts/check_prompt.mjs` 都存在且 **size > 200**；
2. **frontmatter**（49-65）：`name` 必须等于目录名；`description` 存在、**≤1024 字符、无尖括号、含触发词**（`/提示词增强|提示词优化|扩写/`）；只允许白名单键 `name/description/license/metadata/compatibility/whenToUse`；
3. **meta.yaml**（68-73）：必备键 `display-name-zh/version/tag-en/tag-cn/summary-en/summary-cn/desc-en/desc-cn/source`；`version` 三段号；`source: official-adapted` + `source-original: http(s)://…`；
4. **文档引用路径存在**（76-80）：把 SKILL.md 里所有 `` `references/…` ``/`` `scripts/…` `` 反引号路径抽出来，逐个 `exists`，且**至少 4 条**；
5. **检查器自检**（83-88）：`scripts/check_prompt.mjs --self-test` 退出码 0、输出无 `✗`、统计行 `≥6 项通过`。

### 4.5 `skills/qwen-image-prompt-writing/` 的结构（可直接作为 h3 版模板）

```
skills/qwen-image-prompt-writing/
├── SKILL.md          # 186 行；YAML frontmatter(1-6) + 五条硬事实(14-20) + 八步骨架(32+) + 属性解耦 + 卡类规则
├── meta.yaml         # 16 行；display-name-zh/version/tag-*/summary-*/desc-*/source(1-16)
├── references/       # t2i-spec.md / edit-spec.md / examples.md / studio-mapping.md（由 smoke 断言）
└── scripts/check_prompt.mjs   # 机械规则检查器（--json/--strict/--self-test）
```

`meta.yaml` 头部字段（skills/qwen-image-prompt-writing/meta.yaml:1-16）与 `SKILL.md` frontmatter（skills/qwen-image-prompt-writing/SKILL.md:1-6：`name` / `description` / `whenToUse`）。

### 4.6 `skills/image-generate/SKILL.md` 怎么引用它

- 工具映射表：i2i 走 `comfy_render` + `ref_nodes`（skills/image-generate/SKILL.md:17）；
- 档位口径（图片已并入统一档位，t2i 看长边、i2i 看参考图预算）：57-61；
- **硬引用提示词 skill 的位置**：`skills/image-generate/SKILL.md:83`「…加载 `qwen-image-prompt-writing` skill；它带机械规则检查器 `scripts/check_prompt.mjs`…」；
- 参考图硬规则（i2i 单张整图、零文字）：85-89。

⇒ 新增 h3 版提示词 skill 时，**必须在这里加一行**（或改成「按模型家族选择对应提示词 skill」），否则 agent 不会在手动出图链路里想到它。

### 4.7 打包

`package.json` 的 `files` 已包含 `skills`（package.json:53-63，`"skills"` 在第 56 行）⇒ 新目录自动随包发布，无需改 `files`。`exports` 只有 `.` / `./client` / `./package.json`（24-28），skill 不是 JS 入口、不需要导出。

---

## 5. 需要同步的文档、测试与生成器

### 5.1 README.md

| 位置 | 行号 | 内容 |
|---|---|---|
| 目录结构 | 165-183 | `workflows/` = 数据，`skills/` = 自带 skill（180 行） |
| 工作流与档位（家族级） | 185-202 | **表格里的图片两行是新增家族必须加的位置**：191（flux 两家族）、192（qwen t2i/i2i） |
| 档位（tier）与加速策略 | 206-220 | 209（图片档位长边 1024/1344/2048）、210（不接受 `workflow=`）、211（不静默换档）、212（分辨率读清单） |
| 实测数据 | 222-235 | 新增模型若要写耗时，加在这里 |
| H3 结构化 prompt | 424-433 | 视频侧提示词 skill 的对应章节（可参照写图片版） |
| **Qwen-Image 提示词增强** | **435-444** | 提示词 skill 的专门章节：八步骨架(439)、改图(440)、五条硬事实(441)、检查器(442)、边界(443)、出处(444) |
| 更新日志摘要 | 476-540 | 版本条目 |

### 5.2 USER-MANUAL.md

| 位置 | 行号 | 内容 |
|---|---|---|
| 4.2 档位（tier） | 433-459 | **图片档位速查表 437-441**（fast/balanced/quality × t2i 长边 × i2i 预算），443 解释「参考图预算由实现声明」 |
| 4.3 交付尺寸怎么算 | 461-464 | 公式 |
| 7.2 出图片（🎨） | 793-813 | 手动图片链路 |
| 13.2 配置键 | 1082-1101 | `preferred/tiers/strategies/pins` 的位置（新增家族若要写推荐配置） |
| 14.2 清单能表达什么（速查） | 1180-1195 | 清单字段速查 |
| 15.4 可直接参考的实现 | 1263-1274 | **1264-1270 是 skill 清单表**，1270 行就是 `qwen-image-prompt-writing` 那一行 ⇒ 新 skill 加一行 |
| 附录 B · 图片 | **1484-1497** | 内置图片清单速查表（1488-1494）与 `-pe-` 变体说明（1497）⇒ 新家族加行 |
| 附录 C 自检命令 | 1535+ | 冒烟链说明 |

### 5.3 CHANGELOG.md

| 位置 | 行号 | 参考价值 |
|---|---|---|
| v1.20.0 | 8-25 | 当前版本段（新条目加在其上方） |
| v1.15.0 — Qwen 提示词 skill | 138-160 | 153-159 是「新增 skill」的写作范例（含检查器与冒烟并入说明） |
| v1.8.0 — Qwen-Image 2.1 接入 | 343-369 | 新增图片模型的范例：349（模型接入 6 份清单 + i2i 10 张）、350（档位并轨 + 长边/预算）、351（模板生成 + `--check` 进冒烟链）、354（设置页 effective 矩阵） |

### 5.4 其它会被读者当权威的文档（建议同步，非门禁）

- `docs/workflows-catalog.md`：图片行在 8-13（表头 8-9，flux t2i 10、flux i2i 11、qwen t2i 12、qwen i2i 13）；README:187 把它标为「完整清单」。
- `docs/workflow-contract.md`：清单契约正文（`preferred` 家族名示例在 309-310）。
- `docs/unified-tier-tool-design.md`：一档一清单的契约（示例 52-54，pins 115，家族序 124）。
- `docs/tier-strategy-design.md`、`docs/prompt-bank.md`：档位与提示词库的策略文档。

### 5.5 `package.json` 冒烟链

- `scripts.smoke` 是一条 `&&` 长链（package.json:78），**任何脚本失败整个 smoke 失败**；`prepublishOnly = npm run smoke`（79）。
- 与图片/清单/skill 相关的环节（按链上顺序）：`make-image-variants.mjs --check` → `smoke-manifest` → `smoke-render` → `smoke-prompt-bank` → `smoke-tier-resolution` → … → `smoke-skill-install` → `smoke-skill-contract` → `smoke-image-prompt-skill` → …
- 另有独立脚本：`variants:check`（83）、`e2e:tier`（80，真机跑 t2i/i2i/video 三能力，断言实现由配置解析：scripts/e2e-tier-pipeline.mjs:47-71）。
- **新增模型家族会连带影响 `smoke-manifest` 的硬编码清单**：`IMAGE_FAMILIES`（scripts/smoke-manifest.mjs:69）与 `BUILTIN_IDS`（70-76）决定「必须存在的内置清单」；89-106 的循环要求每个图片家族都存在 `-fast/-balanced/-quality`，i2i 家族必须 `modes.<tier>.referencePixels` 是正整数、且有一个「预算注入点」（103-104 用字段名正则 `megapixel|resolution$` 判）；107-113 要求 quality 预算/长边 > fast。⇒ 新增家族要么加入这两个数组（享受覆盖率），要么什么都不改（不检查）。`smoke-render.mjs:60-77、104、137-143` 还硬编码了 flux/qwen 的实现 id 作为解析默认值的对照（改默认家族会红）。

### 5.6 `scripts/image-templates/` 与 `scripts/make-image-variants.mjs`

- `scripts/image-templates/` 是**人类编辑的源**（4 个家族：flux-text2image / flux2-img2img / qwen-image-21-t2i / qwen-image-21-i2i），每份含 `family/capability/displayName/description/note/requiresNodes/output/modelNode/assets/graph/params/refTarget/refBudget/tiers/constraints`；
- `make-image-variants.mjs` 展开成 `workflows/<family>-<tier>.json`（头注释 3-8；展开逻辑 41-116）：
  - 每档 steps / loras / longSide / `refBudget` → `modeCfg`（55-86）；
  - `refTarget.unit='side'` ⇒ 边长 `snap32(√budget)`；`'megapixels'` ⇒ `budget/1e6`；同时回填 `modes.<tier>.referencePixels` 与 `params.<param>.default`（64-78）；
  - 产出前逐份 `validateManifest`（137-141）；
  - `--check` 只比对不写盘（第 12 行用法、23 行开关），已进冒烟链（package.json:78）。
- 结论：**新增 H3-Image 的最省事路径＝加一份 `scripts/image-templates/minimax-h3-image-*.json` 模板 + 跑生成器**，而不是手写 3 份 workflow JSON。

### 5.7 `schemas/workflow-manifest.schema.json` 是否需要改

- **不需要**，前提是「只加同一能力下的新家族」：`capability` 枚举已含 `image.text2image`/`image.image2image`（第 26-38 行），`additionalProperties: true`（第 14 行），新家族用的字段（tier/group/estSeconds/requiresNodes/priority/note/resolution/modes…）都已在 schema 中（206-341）。
- 需要改的情形：① 新增**能力**（枚举 + `lib/manifest.js` 的 `CAPABILITIES` + `lib/client.js` 的 `CAPABILITY_OPTIONS` 三处同步）；② 新增**结构化块**（如新的 sizing 契约）；③ 若希望文档与实际完全对齐，可顺手补两处既有缺口：schema 的 capability 枚举缺 `video.regenerate` / `video.refine`（实际 CAPABILITIES 里有，manifest.js:44-48），`modes` 里也没有 `referencePixels`（schema 247-275 只列 steps/longSide/loras）——但 validator 是手写实现，schema 只作外部参照（manifest.js:5-6、99），**不改也不会挡住新图片模型**。

### 5.8 系统提示词（GUIDANCE）

`lib/index.js` 里的 GUIDANCE 是工具契约的单一文本源（8063-8129）：8063「只表达能力与档位，不写死模型/工作流」；8072 `comfy_render` 签名；8073 `comfy_generate_image` 别名与角色卡两版用法。新增模型家族**不需要**改它（能力与档位口径未变）；若新增能力或要写死某个新工具参数，才需要动这里。

---

## 6. 其它顺带发现（属于「新图片模型会踩到」的既有行为）

1. **`image.image2image` 传 `width/height` 会收到 warning 且不生效**：参数支持面检查在 lib/index.js:3125-3135，i2i 清单没有宽高注入点（见 §1.7 B 的 params 表）。
2. **图片产物尺寸以真实像素为准**：`probeImageSize`（lib/index.js:1350）→ 回写节点 `width/height`，与推导不同时加 `graphWidth/graphHeight`（3370-3380、3416-3418）；`smoke-render` 有对应断言。
3. **`count>1` 时一个画布节点只记 `files[0]`**：`node.media = files[0]`（lib/index.js:3385），其余文件仅落盘（3356-3359；count 上限 4 在 3317）。
4. **配置门对图片同样生效**：`comfy_generate_image` → op `image`；`comfy_render(capability=image.*)`（除 `image.from_video`/`image.crop`）→ op `image`（lib/index.js:5445-5457）；未建配置卡直接 deny（5476-5478），显式宽高与画布比例不一致 deny（5480-5488）。角色卡版本/三视图相关检查**只对视频**（5489-5516）。
5. **族名命名注意**：设置页把家族内 id 截成「短 id」用的是 `id.startsWith(group + '-')`（lib/client.js:581-584），后端 `resolvePinnedImplementation` 用 `groupNameOf` 精确匹配（lib/index.js:1806）。⇒ 新家族名不要与既有家族**前缀相同**（现有 `qwen-image-21-t2i` 与 `qwen-image-21-t2i-pe` 就是前缀包含关系，短 id 推导可能把 `-pe-` 家族裁成 `pe-quality`）。建议 H3-Image 家族用 `minimax-h3-image-t2i` / `minimax-h3-image-i2i` 这类无冲突前缀。
6. **`legacy image builder` 是死代码**：`runImageGeneration`（lib/index.js:1568-1611）与 `buildFluxImageWorkflow`（481-507）仍导出/存在，但工具面已全部走 `runRender`（5859-5866、6460-6497）；新增模型不要照它写。

---

## 7. 最小改动清单（按文件）

### 7.A 新增 H3-Image 清单（同一能力下的新家族：t2i + i2i，各三档）

| # | 文件 | 动作 | 必需性 |
|---|---|---|---|
| A1 | `scripts/image-templates/minimax-h3-image-t2i.json`（新建） | 照 `scripts/image-templates/qwen-image-21-t2i.json` 写：`family/capability=image.text2image/group/displayName/description/note/requiresNodes/output/modelNode/assets/graph/params(prompt,width,height,seed,steps,prefix)/tiers{fast,balanced,quality:steps,longSide,estSeconds,label}/constraints` | **必改**（源） |
| A2 | `scripts/image-templates/minimax-h3-image-i2i.json`（新建） | 照 `qwen-image-21-i2i.json`：加 `params.refs`（`inject:'image', via:'node', node:'LoadImage', to.field='images.image_${i+1}', max:16`）、`refTarget` + `refBudget`（总像素，按档）、无 width/height 注入点 | **必改**（源） |
| A3 | `workflows/minimax-h3-image-t2i-{fast,balanced,quality}.json`、`…-i2i-{fast,balanced,quality}.json`（生成） | `node scripts/make-image-variants.mjs` 产出；**不要手改** | 生成物 |
| A4 | `scripts/smoke-manifest.mjs` | 若希望被覆盖：把两个家族加进 `IMAGE_FAMILIES`（69）与 `BUILTIN_IDS`（70-76）；i2i 家族要满足 102-104 的「`referencePixels` + 预算注入点」断言，107-113 的 quality>fast 断言 | 推荐（否则不检查） |
| A5 | `docs/workflows-catalog.md` | 表格加两行（8-13 之间） | 推荐 |
| A6 | `README.md` | 185-202 家族表加行（图片两行在 191-192）；222-235 若要写实测耗时 | 推荐 |
| A7 | `USER-MANUAL.md` | 附录 B 图片表 1484-1497 加行；4.2 表 437-441 若档位口径不同再补注 | 推荐 |
| A8 | `CHANGELOG.md` | 新版本段（在 8 行上方）写：模型接入 / 档位 / 预算 / `requiresNodes` / 参考图上限 | 必需（发布纪律） |
| A9 | `schemas/workflow-manifest.schema.json` | **无需改**（§5.7） | — |
| A10 | `lib/*.js` | **无需改**（同能力新家族） | — |

> 若 H3-Image 只有 t2i（无参考图能力），删掉 A2/A3 的 i2i 部分即可；若它**不是** `LoadImage→images.image_N` 形态（例如接受 `[LoadImage,0]` 列表输入或专用 `LoadImageBatch`），则 `params.refs` 的 `via`/`to.field` 要按实际节点写（§1.3 原语表），必要时才动代码。

### 7.B 新增 `h3-image-prompt-writing` skill

| # | 文件 | 动作 | 必需性 |
|---|---|---|---|
| B1 | `skills/h3-image-prompt-writing/SKILL.md`（新建） | frontmatter 只允许 `name`（=目录名）/`description`（≤1024、无 `<>`、含触发词）/`license`/`metadata`/`compatibility`/`whenToUse`；正文写模型家族无关的纪律 + H3-Image 特有硬事实 | **必改** |
| B2 | `skills/h3-image-prompt-writing/meta.yaml`（新建） | 必备键：`display-name-zh / version(三段) / tag-en / tag-cn / summary-en / summary-cn / desc-en / desc-cn / source`；若有官方出处再加 `source-original: https://…` | **必改** |
| B3 | `skills/h3-image-prompt-writing/references/{…}.md`（新建，≥4 个被 SKILL.md 反引号引用） | smoke 要求 SKILL.md 里引用的每个 `references/*`、`scripts/*` 都存在且 size>200 | **必改** |
| B4 | `skills/h3-image-prompt-writing/scripts/check_prompt.mjs`（新建，可选） | 若照搬机械检查器：必须支持 `--self-test`、退出码 0、输出统计行 `N 通过 / M 失败` 且 N≥6 | 可选（但 B5 依赖） |
| B5 | `scripts/smoke-image-prompt-skill.mjs` | 当前把 skill 名硬编码为 `qwen-image-prompt-writing`（20 行）并写死 qwen 的 references 清单（35-46）与触发词（63）。**新增：把脚本参数化（`process.argv[2]`）或复制一份 `smoke-h3-image-prompt-skill.mjs`** | **必改**（复制则再加 B6） |
| B6 | `package.json` | 若新增脚本：把它插进 `scripts.smoke` 链（78，靠近 `smoke-image-prompt-skill.mjs` 的位置） | 条件必需 |
| B7 | `skills/image-generate/SKILL.md` | 83 行的「系统化增强 prompt」加一条：手动出图时按**配置选中的家族**选择对应提示词 skill；另 57-61 的档位口径若 H3-Image 预算不同要补 | 推荐 |
| B8 | `lib/index.js` | **无需改**：安装由 `apply()→installBundledSkills()` 自动发现目录（8368/8318-8325）；提示词 skill 默认**不接** `tools/pre-execute` 门（与 qwen 版同口径，README:442） | — |
| B9 | `scripts/smoke-skill-install.mjs` / `scripts/smoke-skill-contract.mjs` | **无需改**（前者自造临时 bundle；后者只覆盖三个短剧 skill） | — |
| B10 | `README.md` 435-444 / `USER-MANUAL.md` 1263-1274、1497 / `CHANGELOG.md` 153-159 附近 | 各加一节/一行 skill 说明与出处 | 推荐 |

### 7.C 若同时新增「能力」（本次不需要）

只有当 H3-Image 要暴露成**新 capability**（例如 `image.reference2image` 之类）时才需要：

1. `lib/manifest.js:26-52` `CAPABILITIES` 加词；
2. `schemas/workflow-manifest.schema.json:26-38` 枚举加词；
3. `lib/client.js:227-230` `CAPABILITY_OPTIONS` 加词（设置页导入表单）；
4. `lib/index.js` 若需要新的形状校验/参数白名单（`validateVideoArgs` 1966-2002、`isPromptFreeCapability` 3085-3090）；
5. `lib/index.js` GUIDANCE 8072 的 capability 列表。

---

## 8. 未验证 / 边界

- H3-Image 的 ComfyUI 节点类名、输入字段名（参考图槽位是否也是 `images.image_N`）、是否带 `reference_latents`/`ReferenceLatent` 通道、实际步数与 CFG 路径：**本调研未接触该模型**（`grep -rin "h3-image\|h3_image\|h3image" lib workflows scripts schemas skills` 只命中 `MiniMaxH3ImageToVideo` 这一**视频**节点，见 lib/index.js:608、643；仓库里没有任何 H3 图片生成清单或代码），上述清单写法是**按现有两种 i2i 实现（Qwen 的 1 起槽位 / FLUX 的 ReferenceLatent）推得的最小充分集**，落地前需以 ComfyUI 的 `object_info` 为准。
- 「官方最多 16 张参考图」是任务给定事实；插件侧只确认了**槽位命名空间到 16**（manifest.js:704-706 的注释）与**无运行时上限**，未验证 H3-Image 节点是否真的接受 16 个。
- 本文件只覆盖插件仓库代码面；`~/.dsh/skills/` 里用户自己放的同名 skill、以及 ComfyUI 侧模型文件安装不在范围内。
