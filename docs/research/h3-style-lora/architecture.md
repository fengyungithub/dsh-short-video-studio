# H3 风格 LoRA 架构分析：在保留加速 LoRA 的前提下新增「风格」维度

> **快照**：`fcfb607`（1.19.0，2026-11-09）。文中 `file:line` 均以该快照为准；改动后请以函数名为锚重新定位。
> **范围**：只做只读分析。本文不含任何已落地的源码改动；所有"建议改动"都是方案，不是现状。
> **读者**：要实现这个特性的人 + 要决定产品形态的人。

---

## 0. 结论先行

### 0.1 四个必答问题

| # | 问题 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 清单层是否**已经支持**多 LoRA 叠加？ | **是**。`modes.<tier>.loras` 本来就是**数组**，`resolveModel()` 按数组顺序串 `LoraLoaderModelOnly`（每条可独立 `strength`），没有条数上限。今天每份清单只写 1 条，是**用法**上只用了 1 条，不是**能力**上只支持 1 条。 | `lib/manifest.js:254-261`（校验）、`:609-636`（串链）、`:626`（strength 缺省 1.0）；`docs/workflow-contract.md:127-128,154` |
| 2 | 为什么 PDD / Pika 两条路径**不能直接**吃 `modes.loras`？ | **Pika 能直接吃**（图里有 `$model` 哨兵，挂在 `2b BlockSparseAttention.model`）。**PDD 不能**：PDD 家族 10 份清单**整份图里没有 `$model` 哨兵**（`2 MiniMaxH3SigmaShift.model = ["1",0]` 硬连线），而 `resolveModel()` 在找不到哨兵时**直接 `return null`**（`lib/manifest.js:618`）——于是 `modes.loras` 被**静默忽略**：既不报错也不告警，渲染照常出片，只是没有 LoRA。这是本次分析里最危险的坑。 | `workflows/minimax-h3-ref2v-ctx-balanced-pika-solattn.json:281-285`、`workflows/minimax-h3-ref2v-ctx-balanced-pdd-solattn.json:56-65`、`lib/manifest.js:611-618` |
| 3 | 三个方案的改动面？ | A（每风格一份 JSON）：**零 JS**，但组合爆炸（7 风格 × N 变体）且风格与加速件**互斥**；B（job 级 `extraLoras` 注入）：改 2 个 JS（约 60–90 行）+ 2 个脚本，**零 JSON**，组合自由；C（配置/策略层承载选择）：是 B 的**选择面**，复用 `settings.style` 可零成本拿到 rev/breaking/批准语义，新增独立字段则必须改 6 处表（含 UI）。 | 见 §3 |
| 4 | MVP + 推荐路线？ | **C 的选择面 + B2 的执行面**：复用 `settings.style`（7 个 id 已在画布配置里）→ `cfg.styleLoras` 映射到权重文件/强度 → 作为 `job.extraLoras` 在**引擎层**插到模型链尾（有 `$model` 哨兵就追加到链尾；没有就回退到 `BasicGuider.model` 的喂线前）。**不声明清单槽位、不改任何 JSON、不改 UI**。 | 见 §5 |

### 0.2 一句话

> **能，而且不需要动任何工作流 JSON**：把风格 LoRA 当成"引擎可注入的第 N 条 LoRA"（B2），选择面复用项目级 `settings.style` + 配置里的 `styleLoras` 映射（C），风格与加速 LoRA 在同一条 `LoraLoaderModelOnly` 链上按序叠加即可；真正的工作量不在接线，在**风格 LoRA 与既有三条风格通道（提示词锁 / 参考图 / 蒸馏训练域）的一致性验收**。

### 0.3 改动规模（按阶段）

| 阶段 | 内容 | 改文件数 |
|---|---|---|
| **阶段一（MVP）** | 引擎 `extraLoras` + 选择面 + 记账 + 预检 | **5**：`lib/manifest.js`、`lib/index.js`、`scripts/smoke-style-lora.mjs`（新）、`scripts/e2e-tier-render.mjs`（改）、本文档。**0 个 JSON、0 行 client.js / studio/app.js** |
| **阶段二（可选，产品化）** | ① 配置映射编辑器（ComfyUI 设置页一行一个 style id）② 若要把槽位摆进"每清单资产覆盖"UI：声明 `style_lora` 资产槽 → 42 模板 + 生成器 + 55 产物 ③ `delivery=regen2k` 透传风格 | 阶段二 ①：`lib/client.js` +1 块（~40 行）；②：脚本化批量改 97 个 JSON；③：`lib/index.js` 2 处调用点 |

---

## 1. 现状证据

### 1.1 清单层：`modes.<tier>.loras` 已经是数组，按序串 `LoraLoaderModelOnly`

**校验**：只要求每条 lora 的 `asset` 是已声明的资产键，数组本身不限条数、不限顺序语义（顺序即链路顺序）：

```js
// lib/manifest.js:254-261
if (mc.loras !== undefined) {
  if (!Array.isArray(mc.loras)) fail(`modes.${mn}.loras 必须是数组`)
  else for (const l of mc.loras) {
    if (!l || typeof l !== 'object' || typeof l.asset !== 'string' || !assetKeys.has(l.asset)) {
      fail(`modes.${mn}.loras 引用了未声明的资产 "${l && l.asset}"`)
    }
  }
}
```

JSON Schema 侧同构（`asset` 必填、`strength` 可选）：`schemas/workflow-manifest.schema.json:255-270`。

**执行**：从 `modelNode`（缺省 `1` = UNETLoader）开始，逐条建节点并串成链，最后把**所有** `["$model", idx]` 重定向到链尾：

```js
// lib/manifest.js:619-635（节选）
let cur = m.modelNode || '1'
for (const lora of modeCfg.loras || []) {
  const name = assets[lora.asset] || ''
  const nid = allocId()
  graph[nid] = {
    class_type: 'LoraLoaderModelOnly',
    inputs: { model: [cur, 0], lora_name: name, strength_model: lora.strength !== undefined ? lora.strength : 1.0 },
  }
  cur = nid
}
for (const node of Object.values(graph)) {
  for (const [k, v] of Object.entries(node.inputs || {})) {
    if (Array.isArray(v) && v[0] === '$model') node.inputs[k] = [cur, v[1] !== undefined ? v[1] : 0]
  }
}
```

**调用时机**：`$assets` 解析 → 模板渲染 → `params` 注入 → **最后**才 `resolveModel`（`lib/manifest.js:662-735`，调用点在 `:735`）。即 LoRA 链是图编译的**最后一步**，插在"模型链的末端"而不是最前端——这对后面判断 PDD 断点很重要。

**契约文档**：`docs/workflow-contract.md:127-128`（数组示例）、`:154-156`（`$model` 哨兵语义："在 `$model` 之前动态插入"）。注意文档里的 `"onWire": "$model"`（`:128`）**在代码里从未被读取**（全仓 grep `onWire` 仅命中文档），属于文档漂移；插入点实际**完全由 `$model` 哨兵出现的位置决定**，清单无法另行指定。

### 1.2 致命细节：没有 `$model` 哨兵时，`modes.loras` 被静默忽略

```js
// lib/manifest.js:609-618
function resolveModel(graph, allocId, m, modeCfg, assets) {
  // 无 $model 哨兵（图内已硬连线到具体模型节点）则无需处理，直接返回。
  let hasModelSentinel = false
  for (const node of Object.values(graph)) {
    for (const v of Object.values(node.inputs || {})) {
      if (Array.isArray(v) && v[0] === '$model') { hasModelSentinel = true; break }
    }
    if (hasModelSentinel) break
  }
  if (!hasModelSentinel) return null      // ← 静默跳过
  ...
```

后果：给 PDD 清单的 `modes.balanced.loras` 里加一条风格 LoRA，`validateManifest` 会**通过**（`1.1` 的校验只看资产键存在），`buildGraphFromManifest` 会**成功**（返回 m 正常图），ComfyUI 会**正常出片**——只是那条 LoRA 从头到尾没进图。这类"配置了但没生效"的失败在插件里本来是被明确禁止的行为（"参数未生效"都会告警，见 `lib/index.js:3072-3080`），但 LoRA 走的是另一条路，漏了告警。

**契约侧为什么允许这样**：`docs/workflow-contract.md:397-398` 明确写"普通工作流硬连线即可，无需 `$model`"——当时的设计意图是"只有换档靠 LoRA 才需要哨兵"。要加风格 LoRA，这条约定必须补一句：**需要 job 级/LoRA 级注入的清单必须有哨兵，或者引擎必须提供无哨兵时的回退插入点**。

### 1.3 五条模型链路的真实接线（决定"断在哪根线"）

对 `workflows/minimax-h3-*.json` 全量清点（55 份生成类清单）：

| 家族 | 代表清单 | 模型链（按数据流） | `$model` 哨兵位置 | 风格 LoRA 插入点 |
|---|---|---|---|---|
| 标准 fast/balanced/quality | `minimax-h3-ref2v-ctx-fast.json` | `1 UNETLoader → 2 SigmaShift → 7 BasicGuider / 9 BasicScheduler` | **节点 2 的 `model` 输入**（`:56-62`） | 现有机制：插在 `1` 与 `2` 之间（加速 LoRA 就在这里，`modes.fast.loras` 见 `:398`） |
| 原生块稀疏（quality / solattn） | `minimax-h3-ref2v-ctx-quality-solattn.json` | `1 → 2 SigmaShift → 2b BlockSparseAttention → 7/9` | 节点 2 的 `model` | 同上：插在 `1` 与 `2` 之间 |
| **Pika（6 步 DMD）** | `minimax-h3-ref2v-ctx-balanced-pika-solattn.json` | `1 → 2b BlockSparseAttention → 7`（**无 SigmaShift**） | **节点 2b 的 `model` 输入**（`:281-285`） | 现有机制：插在 `1` 与 `2b` 之间；与 Pika LoRA 同链（顺序 = 数组顺序） |
| **PDD（8 步蒸馏节点）** | `minimax-h3-ref2v-ctx-balanced-pdd-solattn.json` | `1 → 2 SigmaShift → 2a MiniMaxH3PDDAccApply → 2b BlockSparseAttention → 7` | **无**（`2.model = ["1",0]` 见 `:56-65`；`2a.model = ["2",0]` 见 `:283-295`；`2b.model = ["2a",0]` 见 `:302-306`） | 必须**改一处连线**或**走引擎回退**，见下 |
| 视频重生成（`video.regenerate`） | `open-h3-regenerate-2k.json` | `… → 9 → 15 BasicGuider` | 无（另一条能力路径） | 本次不覆盖；若 `delivery=regen2k` 要保风格需单独接（§7-Q5） |

**PDD 断点具体断在哪**：

- 想复用现有哨兵机制（与标准家族同位置，插在 `SigmaShift` 之前）：把 `2.model` 从 `["1",0]` 改成 `["$model",0]`（`modelNode` 已是 `"1"`，`lib/manifest.js:619` 的缺省即可）。**每份 PDD 清单 1 个字段**，共 10 份，模板侧同步（`scripts/h3-templates/minimax-h3-pdd-*.json`）。
- 想插在 PDD 之后（`2a → [风格] → 2b`）：把 `2b.model` 改成 `["$model",0]`，并把 `modelNode` 置为 `"2a"`。**每份 PDD 清单 2 个字段**。注意这会让风格 LoRA 与 PDD 的 trunk LoRA 都在 PDD 节点之后叠加（PDD 节点的 `lora_strength`/`head_strength` 只管它自己那份，`workflows/…-pdd-*.json` 里两者都是 `1`）。
- 想零 JSON 改动：由引擎做「无哨兵 → 在 `BasicGuider.model` 的喂线前插节点并重定向该喂线的所有消费者」回退（§5-S2）。喂线即该族链条末端：纯 PDD 清单是 `2a`，带稀疏的清单是 `2b`（`workflows/…-pdd-solattn.json:110-115` 的 `7.model = ["2b",0]`）；回退后风格落在链条末端之后，且 `10.sigmas` 仍取 `2a`（PDD 训练网格）不受影响。

> 三种都成立，**推荐第三种（引擎回退）**，理由见 §3.5：它把"清单是否声明哨兵"从"功能是否生效"里解耦，并且一次覆盖未来任何新增的硬连线清单。

### 1.4 资产 / 覆盖 / 空槽：三个必须先知道的卡点

| 卡点 | 行为 | 证据 | 对风格 LoRA 的影响 |
|---|---|---|---|
| 资产 `default` **必须非空** | 声明 `"style_lora": { "default": "" }` 会**校验失败**，整个清单被拒绝加载 | `lib/manifest.js:165`（`if (typeof a.default !== 'string' \|\| !a.default) fail(...)`） | ⇒ **不能靠"声明一个空槽位"** 来实现"默认不挂、需要时再挂"。要么给哨兵文件名（如 `"none"`）并在引擎里跳过，要么走 job 级注入（不需要槽位） |
| 覆盖值为空串时**被忽略**、回落到 default | `resolveAssets` 只在 `assetOverrides[key] !== ''` 时覆盖 | `lib/manifest.js:516-525`（判断在 `:520`） | ⇒ 即使有了槽位，也**无法用"清空覆盖"来关闭风格**；必须有哨兵值语义 |
| 资产覆盖是**每清单 id** 的，不是每项目 | `getAssetOverrides(workflowId)` 读 `cfg.assetOverrides[<清单 id>]`（含旧 id 别名继承、`models.*` 兜底） | `lib/index.js:1895-1913`；设置页 UI `lib/client.js:760-771` | ⇒ 用"设置页填资产覆盖"来选风格，需要为 **55 个清单 id** 各填一次；不可作为产品方案，只能作为排障手段 |

### 1.5 引擎侧：job 从哪来、资产怎么进图、产物记了什么

```js
// lib/index.js:2689-2727（buildRenderGraph，节选）
const job = {
  prompt, width, height, length, seed, steps, guidance, fps, mode,
  prefix: opts.prefix || '',
  assetOverrides: getAssetOverrides(manifest.id),   // ← 只来自配置文件（2716）
}
...
for (const pname of Object.keys(manifest.params || {})) { ... }  // 其余 params 透传（2718-2721）
const graph = buildGraphFromManifest(manifest, job)              // ← 唯一编译点（2726）
```

- **唯一生成调用点**是 `runRender`（`lib/index.js:3268`）；另 6 处 `buildGraphFromManifest` 调用属于裁切 / 超分 / 重生成 / 补帧（`lib/index.js:3763, 3930, 4138, 4150, 4376`），与生成链无关。
- **画布配置 → job 的注入口**已经存在（档位、角色卡版本）：`lib/index.js:3049-3060`。风格 LoRA 的选择面挂在这里最省事。
- **产物记账**：节点 `params` 里已记 `workflow / model / mode / tier / accel / assets`（`lib/index.js:3333-3410`，`assets` 在 `:3406`），但**没有记 loras**。要追溯"这条片子挂了哪个风格 LoRA"，必须新增字段。
- **参数未生效告警**只覆盖 `width/height/length/steps/seed/guidance/duration/cfg` 这些白名单（`lib/index.js:3072-3080`），LoRA 不在其中 ⇒ 静默失效无人发现。

### 1.6 测试面：哪些断言会把改动打红

| 脚本 | 断言 | 会不会被"加风格 LoRA"打红 |
|---|---|---|
| `scripts/verify-h3-variants.mjs:119-122` | 每份清单的 `modes[tier].loras` 的 asset 列表**必须逐字等于**期望数组（如 `['fast_lora']`），`lora: null` 时必须**空数组** | **会**（只要动 JSON 的 `modes.loras`） |
| `scripts/verify-h3-variants.mjs:165` | PDD 清单"图里没有任何蒸馏 LoRA"——直接断言静态图里**没有** `LoraLoaderModelOnly` 类 | **会**（只要 PDD 清单真的挂上了 LoRA） |
| `scripts/verify-h3-variants.mjs:84-88` + `:49` | 生成物与模板的 `graph / assets / params / output / resolution / constraints / modelNode` **逐字段相等**，`ALLOW_DIFF` 白名单里**没有 `assets`** | **会**（只要给清单加 `style_lora` 资产键） |
| `scripts/smoke-manifest.mjs:49,144,164` | 编译图"无残留 `$model` / `$assets`、无悬空连线" | 不会（只要新节点接线正确） |
| `scripts/smoke-manifest.mjs:96-100` | 内置清单 id 清单 | 不会（除非新增清单） |
| `scripts/smoke-tools.mjs:95-101` | 生成工具必须暴露 `tier`、不得暴露 `mode` | 不会（新增 `style_lora` 参数不冲突） |
| `scripts/smoke-tier-resolution.mjs` | 解析层语义（跨档报错、策略、旧 id 覆盖继承） | 不会（只要不改解析层） |

**这条表就是选方案的判据**：B2（引擎注入、零 JSON）能让上表**全绿且零改动**；A 与 B1（声明槽位）必然要顺带改测试。

另外：`workflows/*.json` **是生成物，不是源码**——"本脚本是唯一源头——从 scripts/h3-templates/ 的图模板产出 workflows/*.json（产物，勿手改）"（`scripts/make-h3-variants.mjs:1-16`）。所以任何"直接手改 workflows/xxx.json"的方案，下次跑生成器就会被覆盖。

---

## 2. 「风格」现在挂在哪一层（这决定风格 LoRA 挂哪层）

### 2.1 事实

| 通道 | 载体 | 是否影响出图 | 证据 |
|---|---|---|---|
| ① 画布配置 `settings.style`（7 个 id） | 项目级、STEP 0 一次选定 | **不影响**——只写进配置卡与 state，渲染路径**从不读**它 | `normalizeSettings` 里唯一一处：`lib/index.js:795`；全仓 `settings.style` 仅此 1 处命中；`buildRenderGraph` 只有 1 个调用点（`lib/index.js:3268`），里面没有 style |
| ② 配置卡/⚙ 面板 | 展示 + 校验 | 展示 | 字段表 `lib/index.js:816-832`（`['style','视觉风格']` 在 `:825`）、影响说明 `:840`（"全部卡片/片段作废"）、破坏性字段集合 `:743-748`、UI `studio/app.js:267-277 / 289 / 295` |
| ③ 提示词风格锁 | 每次生成的 **prompt 尾部**（A/B/C 三段后缀 + 负向风格约束） | **是**（间接） | `skills/story-short-generator/references/style-selection.md:31-60`；`skills/story-short-generator/references/styles/<id>.md` |
| ④ 参考图 | 角色卡/场景卡本身是按该风格生成的；`style:` 资产是**图片**型"风格锚点" | **是**（间接，且是最强的一条） | `lib/assets.js:27,31-34`（`TYPE_KINDS.style = 'image'`）；`lib/index.js:2742-2752`（`resolveRefImage` 接受任意 `style:` 资产） |
| ⑤ LoRA | **不存在** | — | 清单 `assets` 里只有 `unet/clip/vae/audio_vae/lora_*`（见 §1.3 各清单 `assets` 块） |

### 2.2 判断

1. **风格已经是"项目级"概念**：STEP 0 选定、写 `settings.style`、进 `BREAKING_FIELDS`（`lib/index.js:743-748`）、变更会 `breakingRev = rev` 并**清空全部创作批准**（`:994`、`:1010`）。所以风格 LoRA **应该挂在项目级**，与现有语义同层；做成"单镜 override"会与"一键换风格要作废全片"的既有契约打架。
2. **风格目前靠两条通道落地**（提示词锁 + 参考图），LoRA 会是**第三条**。三者的一致性**没有任何机制保证**：提示词锁在文本侧、参考图由**图片模型**（Qwen-Image / FLUX，`lib/index.js:93-101`）产出、LoRA 作用在**视频模型**（H3）侧。这是本特性最大的架构风险（§7-Q1）。
3. **`style:` 资产 ≠ 风格 LoRA**：资产库的 `style` 类型是图片（`lib/assets.js:31-34`），资产库**没有 lora 类型**（`ASSET_TYPES` 见 `lib/assets.js:27`；工具参数 enum 见 `lib/index.js:7050, 7132`）。⇒ 风格 LoRA 的"库"只能落在**配置文件**（`cfg.styleLoras`）或清单资产槽里，不能复用 `asset_list / asset_ingest`。
4. **7 个 id 的单一真相源在 UI 里**：`studio/app.js:267-277`。服务端只把 `style` 当自由字符串（`lib/index.js:795`），**不做枚举校验** —— 意味着 `cfg.styleLoras` 用什么 key 都能匹配，但也意味着拼错 id 不会报错（需要在引擎侧补 warning）。

---

## 3. 三个方案对比

### 3.1 总表

| 维度 | **A. 每风格一份清单 JSON** | **B. job 级 `extraLoras` 注入（B1 声明槽位 / B2 引擎注入）** | **C. 配置/策略层承载选择，导出到 job** |
|---|---|---|---|
| 一句话 | 风格 = 一个新"实现"，用策略切换 | 风格 = 渲染任务的一个参数，插在模型链尾 | 风格 = 项目配置的一项，由引擎翻译成 job 参数 |
| 改 JS？ | 否 | **是**（B2：2 个文件 ~60–90 行；B1：另加 97 个 JSON） | 是（选择面；执行面复用 B） |
| 改 JSON？ | **是**（7 风格 × 变体数；源头是 `scripts/h3-templates/`） | B2：**否**；B1：42 模板 + 55 产物 | 否 |
| 碰 `lib/client.js`？ | 否（复用现有"策略"UI，`lib/client.js:402-494`） | B2：否；B1：否（资产槽按 registry 自动渲染，`lib/client.js:760-771`） | 若要映射编辑器：+~40 行；否则只改配置文件 |
| 碰 `studio/app.js`？ | 否 | 否 | **是**（`CONFIG_FIELD_DEFS` `:289` 附近、`CONFIG_BREAKING` `:295`）——除非复用既有 `style` 字段 |
| 组合能力 | **风格与加速件互斥**（一档只能选一个实现） | **自由叠加**（风格 + turbo/8step/Pika/PDD/Sol/2K 都行） | 同 B |
| 单镜 override | 不支持（要换策略 = 换整档） | 支持（工具参数） | 不支持（项目级；若要支持需额外做） |
| 配置 rev / 批准失效 | **不进 `settings` ⇒ 不 bump rev、不作废批准**（混版风险） | 不进 `settings` ⇒ 同上（per-shot 由门 3 逐镜批准兜） | **复用 `style` ⇒ 自动 bump + 作废批准**（正确语义） |
| 新增清单会不会被隐式选中 | 会（必须 `priority < 0`，否则可能被"该档候选首个"选中，`lib/index.js:2407-2421`） | 不会（不新增实现） | 不会 |
| 回归风险 | 中（测试要改，注册表变长，策略矩阵变复杂） | **低**（无风格时图逐节点不变） | 低 |
| 试验成本 | 高（每试一个风格要生成/维护一份 JSON） | **低**（改一行配置即可 A/B） | 低 |
| 工作量（估） | 每种风格 × 每个需要的 (shape,tier,variant) 一份；MVP 若只做 `balanced+ctx`（ref2v/i2v）≈ **7×2=14 份**；覆盖 fast/quality/solattn/2k ≈ **7×30≈210 份** | B2：**2–3 人日**（含测试）；B1：+1 人日机械改动 | 选择面：**0.5 人日**（复用 `style`）/ +1 人日（新增字段与 UI） |

### 3.2 方案 A：每风格一份清单 JSON（现状能力最大化）

**怎么做**：在 `scripts/h3-templates/` 里复制目标模板，`assets` 加 `style_x`（`kind: lora`，`default` 填真实文件），`modes.<tier>.loras` 变成 `[加速条, 风格条]`；在 `scripts/make-h3-variants.mjs` 的 `VARIANTS` 表加条目（`priority: -70` 之类，避免被隐式默认选中），重跑生成器；用户在设置页用"新增策略"把每档指到对应风格的清单（`lib/client.js:458-494`）。

**改动清单**：

| 文件 | 改什么 |
|---|---|
| `scripts/h3-templates/*.json`（每种风格 × 目标模板） | 加 `style_x` 资产 + 第二条 lora |
| `scripts/make-h3-variants.mjs:71+`（`VARIANTS`） | 每风格 × 每变体一条 |
| `workflows/*.json` | 生成物，重跑产出（**勿手改**，`:1-16`） |
| `scripts/verify-h3-variants.mjs:119-122` | LoRA 期望从 `[accel]` 放宽为 `[accel, style_x]`（或按风格分组断言） |
| 测试：`smoke-manifest` 内置 id 列表（`:96-100`） | 若新增清单 id |

**优点**：零 JS；与"一个 json = 一个档位实现"契约完全一致（`docs/tier-strategy-design.md:16-18`）；每份 JSON 可以**自带**不同的 `shift/长边/VAE/采样器`——如果某个风格 LoRA 需要独立训练域，这是**唯一**干净的表达方式。

**缺点**：① 组合爆炸；② 风格与加速件**互斥**（策略是"每档一个实现"），做不到"PDD + 风格"；③ 换风格 = 换实现 = 换图 = seed/构图漂移，**跨镜一致性更难**；④ 单镜 override 无从表达；⑤ 换风格走的是**机器本地配置**（`cfg.tiers/strategies`），不进 `project.settings` ⇒ **不作废批准**，旧片段仍"已批准"，容易出现混版成片（§7-Q6）。

**适用**：某个风格 LoRA 与现有训练域（shift/分辨率）**不兼容**、必须独立配图时；或只做 1–2 个"官方风格"、追求最短路径时。

### 3.3 方案 B：job 级注入（两条子路线）

#### B2（推荐）：引擎注入 `job.extraLoras`，不改任何 JSON

**契约**：`buildGraphFromManifest(m, job)` 新增 `job.extraLoras: [{ file, strength }]`（`file` 直接是权重文件名，不走 `$assets`）。

**`resolveModel` 扩展**（`lib/manifest.js:609-636`）：

1. `const loras = [...(modeCfg.loras || []), ...extraLoras]` —— 顺序 = 加速在前、风格在后（后打的补丁覆盖同 key）。
2. 有 `$model` 哨兵：按现状串链（标准家族 → 插在 `1` 与 `2` 之间；Pika → 插在 `1` 与 `2b` 之间）。
3. **无哨兵（PDD）**：找唯一 `BasicGuider`（55 份生成清单全部满足，实测节点 id 恒为 `7`，重生成族为 `15`）→ 取 `guider.inputs.model[0]` 作喂线 `feed` → 串链 → 把图中**所有**引用 `[feed, 0]` 的输入重定向到链尾。PDD 的 `feed` 是链条末端（纯 PDD 清单为 `2a`、带稀疏的为 `2b`），于是风格落在 `PDD →（稀疏）→ 风格 → guider`；`10.sigmas` 仍取 `2a`（PDD 网格）不受影响（`workflows/…-pdd-solattn.json:283-306`）。
4. `file` 为空 / `strength === 0` → **不建节点**（落实"空槽跳过"，绕开 §1.4 的空槽卡点）。
5. 找不到哨兵也找不到 `BasicGuider` → **抛错**（fail-closed，不静默）。
6. 把实际插入的 `{file, strength, nodeId}` 收集到 `meta.warnings` / 返回值，供 `runRender` 记进节点 `params`。

**其余改动**：

| 位置 | 改什么 | 量 |
|---|---|---|
| `lib/manifest.js:643-737` | 透传 `job.extraLoras` 给 `resolveModel`，收集 warnings（建议 `buildGraphFromManifest(m, job, meta = {})` 第三参，7 个既有调用点不受影响） | ~10 行 |
| `lib/index.js:2689-2727`（`buildRenderGraph`） | `const styleLora = resolveStyleLora(opts, settings, cfg)` → 合进 job；返回 `{mode, job, graph, styleLora}` | ~12 行 |
| `lib/index.js:3049-3060` + `:3268`（`runRender`） | 解析优先级（显式参数 > 项目 `settings.style` > 无）并传入；把 `styleLora/styleId/styleStrength` 记进 `node.params`（`~3340-3410`） | ~15 行 |
| `lib/index.js:5714-5742`（`comfy_generate_video`）、`:6258+`（`comfy_render`） | 新增参数 `style_lora`（文件名）、`style_lora_strength`（0–1，缺省取配置）、`style`（id）；**不得**出现在 `required` 里 | ~10 行 |
| 新增配置读取 `getCfg()`（`lib/index.js:105-158`） | `styleLoras: c.styleLoras || {}` | 1 行 |
| （可选）LoRA 存在性预检 | 复用 `probeNodeClass` 的 `/object_info/<class>` 套路（`lib/index.js:2174`），读 `LoraLoaderModelOnly` 的 `lora_name` 枚举，缺文件在**提交前**报错，别烧 3 分钟 | ~20 行 |

**优点**：零 JSON 改动；自然覆盖 PDD/Pika/2K/Sol；单镜 override 天然；无风格时**编译图逐节点与今天完全一致**（向后兼容的硬判据）；不动解析层与档位语义。

**缺点/风险**：① 引擎"认识"了 LoRA 这一概念，轻微偏离"实现细节全在清单里"的架构主张；② PDD 回退插入点是**隐式**的（靠 `BasicGuider` 类名），需要在代码注释与文档里写死这条约定；③ PDD 节点有 trunk 指纹守卫（`docs/minimax-h3-acceleration-lora.md:549`），**"前置/后置 LoRA 是否影响指纹判定"必须实测**（§7-Q3）。

#### B1（可选，产品化）：声明 `style_lora` 资产槽

在 42 个模板 + 55 份产物清单的 `assets` 里加 `style_lora`（`kind: lora`），`modes.<tier>.loras` 追加 `{asset:'style_lora', strength: <配置>}`。收益：设置页"资产覆盖"区**自动出现一行输入框**（`lib/client.js:760-771` 按 registry 的 `assets` 渲染，`effectiveAssets` 见 `lib/index.js:2655-2673`），零 UI 代码。代价：97 个 JSON + 生成器 + `verify-h3-variants` 的 `assets` 白名单与 PDD 的"无 LoraLoader"断言（`:165`）都要改；且**空槽没法安全表达**（§1.4），必须引入哨兵值或 `optional` 资产语义（改 `lib/manifest.js:165` + schema `:255-270` + `docs/workflow-contract.md`）。

> 结论：B1 是"把旋钮摆到设置页"的体验优化，**不是接线的必需品**，应放在阶段二。

### 3.4 方案 C：配置/策略层承载风格选择

C 不替代 B，它决定"用户在哪选、选择怎么变成 job 参数"：

```
settings.style (7 个 id，已有)  ──┐
                                  ├─→ runRender: resolveStyleLora() ─→ job.extraLoras ─→ B 的执行面
cfg.styleLoras[<styleId>]        ──┘        （file + strength + 可选 note/训练域标签）
   { file, strength, tier? }
```

**C-lite（推荐）**：**复用既有 `settings.style`**，不新增任何 settings 字段。

- 服务端改动只在 `getCfg()` 加 `styleLoras` 映射 + `runRender` 里翻译；**配置卡、rev、批准语义全部免费继承**（`style ∈ BREAKING_FIELDS`：`lib/index.js:743-748`；`breakingRev = rev` 与 `project.approvals = {}`：`:994`、`:1010`）。⇒ "换风格 → 旧卡/旧表/旧片段全部作废"这条既有产品语义**自动成立**。
- 改风格的唯一入口仍是画布 ⚙ 配置/`canvas_set_state`（`keys` 表 `lib/index.js:6211-6215` 已含 `style`），**零 UI 改动**。
- 映射表放配置文件（`~/.dsh/dsh-short-video-studio.json`），形状与既有 `models/assetOverrides/preferred/tiers/strategies` 一致（`lib/index.js:145-158`）：

```jsonc
{
  "styleLoras": {
    "pixar-3d":              { "file": "h3_style_pixar3d_v1_bf16.safetensors", "strength": 0.70 },
    "cinematic-live-action": { "file": "h3_style_cinematic_v2_bf16.safetensors", "strength": 0.60 },
    "ghibli-2d":             { "file": "", "strength": 0.70, "note": "未训练/未下载：留空=不挂" }
  }
}
```

- 未配置映射但 `settings.style` 非空 → **warning**（"风格已选但无对应 LoRA 映射，本次只用提示词锁"），不报错（存量项目不能因此变红）。

**C-full（若产品要"在设置页管理风格 LoRA"）**：

| 位置 | 改什么 |
|---|---|
| `lib/client.js`（ComfyUI 设置页，`~:520-780`） | 新增一块"风格 LoRA 映射"编辑器（7 行 × file/strength） |
| `lib/index.js:816-832 / 830-845` | 若新增 `settings.styleLora/styleStrength` 字段：加 `CONFIG_FIELD_ROWS` + `CONFIG_IMPACT_NOTES` |
| `lib/index.js:743-748` | **必须**把新字段加进 `BREAKING_FIELDS`，否则换风格 LoRA **不作废**批准（混版） |
| `lib/index.js:6211-6215` | 加进 `canvas_set_state` 的 keys，否则 skill 写不进去 |
| `studio/app.js:267-297 / 295` | 画布 ⚙ 面板 `CONFIG_FIELD_DEFS` + `CONFIG_BREAKING` |

### 3.5 为什么推荐「C-lite + B2」

1. **改动面最小且可回滚**：2 个 JS 文件、零 JSON、零 UI；无风格时编译图**逐节点不变**（可用现有 `smoke-manifest` 的等价断言直接证明）。
2. **组合自由**：风格能叠在 turbo / 8step / Pika / PDD / Sol-Attn / 2K 之上——这正是"保留加速 LoRA"这个前提要求的；A 做不到（互斥）。
3. **不用碰 97 个生成物 JSON** 与它们的模板/生成器/校验三方闭环（`scripts/make-h3-variants.mjs:1-16`）。
4. **能吃到 PDD 的坑**：唯一需要"改连线"的家族由引擎回退兜住，不需要为 10 份 PDD 清单手工加哨兵；同时保留"以后想显式声明哨兵也可以"的升级路径。
5. **批准/rev 语义正确**：复用 `settings.style` 直接继承破坏性字段语义（`:743-748`、`:994`、`:1010`）。
6. **可观测**：产物节点记录 `styleId/styleLora/strength`，自检里已有 `style` 项（`lib/index.js:5152` 的 7 项之一）可以逐镜落结论；同一条链上"风格是否一致"可以据此校验。

> A 保留为**兜底**：当某个风格 LoRA 的训练域与现有 `shift/分辨率` 不匹配、必须独立配图时，走 A（新增一份带哨兵的清单）；这也是插件一贯的"换模型 = 加一份 JSON"主张。

---

## 4. 硬约束清单（每条都会单独把片子做废）

### H1. shift 必须与 LoRA 训练域配对——错配是**结构崩坏**，不是"略糊"

- 544p 系 LoRA ↔ `shift_video=12.0 / shift_audio=3.0`；768p 系 ↔ `6.0 / 3.0`（`docs/minimax-h3-acceleration-lora.md:122-129`）。shift 目前**硬编码在图的节点 2 里**（如 `workflows/minimax-h3-ref2v-ctx-fast.json:56-65`），不是可注入参数（同文档 `:27`）。
- 对风格 LoRA 的含义：**风格 LoRA 不提供、也不允许改变 shift**。它与加速 LoRA 共享同一个采样配方（同一个 `SigmaShift` 节点、同一个 sigma 串）。如果某个风格 LoRA 只在 base 50 步域有效（社区多数风格 LoRA 在 base 上训），它就只能挂 **quality 档**，不能挂 fast/balanced（那里是 4/8 步蒸馏域）。
- 验收要求：风格 LoRA 的模型卡/训练记录必须注明 base 变体（`ref2va` / `fl2va`）与步数域；查不到就必须按 quality 档试，不许直接上 fast。

### H2. pruned base 配对

- 本机 base 全是 `*_pruned_int8_convrot`（`lib/index.js:117-129` 的 `h3RefUnet/h3FlUnet` 默认值；清单 `assets.unet` 同）。
- 文档明确：**pruned 与 full base 也要匹配；pruned 会丢掉部分 AdaLN 投影，某些社区 LoRA 在 pruned base 上"明显更弱"——有 pruned 专版就绝不用 full 版**（`docs/minimax-h3-acceleration-lora.md:148, 301`）。
- 对风格 LoRA：**必须优先选 pruned 专版**；没有就在 quality 档先做 A/B，弱到不可用就放弃该权重。
- 反例澄清：int8 本身**不是**障碍——fast 档已经在 `pruned_int8_convrot` base 上挂 turbo LoRA 跑了（`workflows/minimax-h3-ref2v-ctx-fast.json:398` + `:56-65`），证明"LoRA 打 int8 convrot base"这条路是通的。

### H3. `BasicGuider` 无 CFG ⇒ 风格强度只能靠 `strength_model`

- 全链路是 `BasicGuider`（无 negative/cfg 输入，`workflows/…-ctx-fast.json:110-120`），采样 CFG 恒为 1（`docs/minimax-h3-acceleration-lora.md:549`；`docs/research/open-h3-regenerate-2k.md:97` 同结论）。H3 条件节点只有 `prompt` 一个文本口（`workflows/…-pika-solattn.json` node 5）。
- 含义：**没有负向提示词通道**，"NOT 3D / NOT photoreal" 这类反向约束只能写进正向 prompt 文本里（`skills/.../style-selection.md:62-66` 就是这么做的），不能靠调 CFG 压风格外溢。风格 LoRA 的**唯一定量旋钮是 `strength_model`**（0.6–0.8 起步，0.4/0.6/0.8/1.0 做 A/B）。
- 也意味着：风格 LoRA 过强时**没有"降 CFG 找回来"的退路**，只能降 strength 或换权重。

### H4. 采样器 / sigma 串 / 蒸馏节点绑定不可动

| 档位 | 采样器 | sigma | 备注 |
|---|---|---|---|
| fast | `res_multistep` + `SigmaShift 12/3` | `BasicScheduler` | 4 步 turbo 域 |
| balanced | `euler` + `SigmaShift 6/3` | `BasicScheduler` | 8 步 768p 域 |
| PDD | `euler` + `SigmaShift 12/3` | **`MiniMaxH3PDDAccApply` 的 sigmas 输出**（`10.sigmas = ["2a",1]`） | 训练网格，`nfe=8`、`on_off_grid=error`（fail-closed） |
| Pika | `lcm` + `ManualSigmas`（7 值=6 步） | 固定串 | **不接 SigmaShift**、不叠 turbo |

证据：`scripts/verify-h3-variants.mjs:96-124, 150-172`（把上述不变量全部断言）；`docs/research/pika-h3-flex-assessment.md:28, 241`。

对风格 LoRA：**插 LoRA 不得改动 sampler / sigmas / nfe / SigmaShift 的任何一个字段**，也不得让 PDD 的 `10.sigmas` 断线。B2 的回退插入点选在 `BasicGuider.model` 的喂线上，天然不动 `10.sigmas`（它取 `2a`）。

### H5. strength 冲突：加速 LoRA 必须 1.0，风格要 0.6–0.8

- 加速 LoRA 的 `strength` 在清单里写死 `1`（`minimax_h3_ref2v_turbo_4step_v0.1` / `lora_8step` / `lora_pika`，见各清单 `modes.<tier>.loras`），PDD 的 `lora_strength` / `head_strength` 也是 `1`（`workflows/…-pdd-solattn.json:283-295`），文档明确"trained at 1.0"（`docs/minimax-h3-acceleration-lora.md:549`）。
- 含义：**不能把加速 LoRA 降到 0.7 去"给风格腾空间"**——那会离开蒸馏训练域（H1/H4），输出结构性变差。两条 LoRA 的补丁在同一个 MODEL 上**累加**，实际旋钮只有风格的 `strength_model`。
- 二者都挂在 trunk（PDD 尤其如此：trunk LoRA + head bank），所以**过饱和**（塑料感/边缘光晕）是首要症状，而不是"风格没出来"。

### H6. 音频与画面内字幕：H3 是 AV 联生，trunk 补丁会波及音轨

- H3 视频与音频在**同一个 forward** 里生成（`docs/minimax-h3-acceleration-lora.md:63`）；4 步蒸馏的短板首先暴露在音频与运动上（同处），插件已针对"fast 档削弱 reference/audio 强度"发内置警告（`lib/index.js:3190`）。
- 风格 LoRA 打的是 trunk 权重，**没有"只改画面不改音频"的保证**；画面内原生字幕的清晰度同理（`subtitles=burned-in` 时字符在画面里）。
- 验收要求：每个风格 × 每档都要**听音轨**（对白可辨、噪声地板不升）+ **看字幕**，不能只看抽帧。门 3 的 `checks` 里已有 `audio / subtitle / style` 三项（`lib/index.js:5152`），逐镜落结论即可。

### H7. LoRA 是"加载期合并 + 缓存"，不是每步矩阵乘；代价是**显存**与**首次合并**

- ComfyUI 的 `LoraLoaderModelOnly` 把 LoRA 变成 MODEL 上的**权重补丁**（`ModelPatcher.patches`），采样时不是每步重算一次 LoRA 矩阵乘，而是在权重载入显存时按层合并一次并缓存。
- ⇒ 额外开销 ≈ ①被 patch 层的**浮点权重副本**（显存）②首次合并的计算（一次性）。
- ⇒ 若显存紧张触发 offload/换入换出，合并会**反复发生**，代价从"显存"转成"每步耗时"——这正是本仓库反复出现 OOM 争议的原因（`docs/research/pika-h3-flex-assessment.md:325-334`）。
- 验收要求：按现有 A/B 协议记录**单镜墙钟 + 峰值显存**（`docs/minimax-h3-acceleration-lora.md:285-291` 的 5 项指标），不能只报耗时。base 是 ~19.5GB pruned int8（`docs/research/pika-h3-flex-assessment.md:66-73` 清点表），余量并不宽裕。

### H8. 链式续接：一条链内必须同风格

- 续接靠"上一镜的服务端 latent"逐帧钉住（`docs/shot-chain-continuity.md`；引擎实现 `lib/index.js:3214-3258`，`chainGraphMismatch` 只校验**首遍尺寸**）。
- ⇒ 链上**不校验** LoRA/风格一致性。若两镜用了不同风格（或一镜挂了/一镜没挂），latent 钉住的是"上一镜的画面"，而本镜用不同权重去续——接缝处会出现风格跳变，且门 3 未必能发现（它只看单镜抽帧）。
- 规则：**一条链内风格必须相同**（项目级选择天然满足）；若要做单镜 override，必须禁止跨风格续接（或在链上记 style 并在续接时校验）。

### H9. 交付路线：只有"重生成"会洗掉风格

| 交付路线 | 是否保风格 | 原因 |
|---|---|---|
| `native` | ✅ | 就是本镜产物 |
| `upscale1080/2k/4k`（`video_upscale`） | ✅ | 像素空间 CNN，无 MODEL、无采样器（`lib/manifest.js:35-36, 359-388`） |
| `fps48`（`video_interpolate`） | ✅ | 纯时间轴（`lib/manifest.js:38-40, 393-412`） |
| `regen2k`（`video_regenerate`） | **❌ 会丢** | 用固定目标网格**重新生成**（会重画内容，`lib/manifest.js:41-43, 443-501`），走的是另一份清单（`open-h3-regenerate-2k*.json`），当前**不带**任何 `modes.loras` |
| `video_concat` | ✅ | 硬切/转封装 |

⇒ 若项目使用 `delivery=regen2k`，MVP 的 `job.extraLoras` 必须**同时**接进 `runRegenerate`（`lib/index.js:4138-4150` 两个 `buildGraphFromManifest` 调用点），否则"2K 成片比草稿少了一整个风格"。

---

## 5. MVP 实施步骤（可直接照做）

> 原则：**引擎可注入、选择走配置、产物可追溯、无风格时图不变**。以下所有改动都是建议，未落地。

### S1. 配置：`styleLoras` 映射（1 行读取 + 解析函数）

`lib/index.js:105-160`（`getCfg()` 返回体）加：

```js
styleLoras: (c.styleLoras && typeof c.styleLoras === 'object') ? c.styleLoras : {},
```

新增纯函数（建议放 `lib/index.js` 靠近 `getAssetOverrides`，`~:1895` 附近）：

```js
/**
 * 解析本次渲染要挂的风格 LoRA。
 * 优先级：显式 opts.style_lora（文件名）> opts.style（id）> 项目 settings.style（id）> 无。
 * 返回 { file, strength, styleId, source } 或 null；找不到映射时给 warning 但**不失败**（存量项目不能因此变红）。
 */
function resolveStyleLora(opts, settings, cfg) {
  const explicitFile = typeof opts.style_lora === 'string' ? opts.style_lora.trim() : ''
  const styleId = String(opts.style || settings?.style || '').trim()
  if (explicitFile) {
    return { file: explicitFile, strength: clamp01(opts.style_lora_strength, 0.7), styleId, source: 'explicit' }
  }
  const m = styleId ? cfg.styleLoras?.[styleId] : null
  if (!m || !m.file) return styleId ? { warning: `风格 "${styleId}" 没有配置风格 LoRA 映射（cfg.styleLoras）：本次只用提示词锁与参考图` } : null
  return { file: m.file, strength: clamp01(opts.style_lora_strength, Number(m.strength ?? 0.7)), styleId, source: 'config' }
}
```

> `clamp01`：0–1 夹取；`strength <= 0` 视同不挂（S2 的跳过条件）。

### S2. 引擎：`resolveModel` 支持 `extraLoras` + 空槽跳过 + 无哨兵回退

`lib/manifest.js:609-636` 改签名与主体（保持"无额外 LoRA 且无 mode loras 时行为完全不变"）：

```js
function resolveModel(graph, allocId, m, modeCfg, assets, extraLoras = [], meta = {}) {
  const loras = [...(modeCfg.loras || []), ...extraLoras]
  const build = (cur, l) => { /* 同现状：建 LoraLoaderModelOnly，strength 缺省 1.0 */ }

  // 1) 有哨兵：从 modelNode 起串 loras（= 加速条 + 风格条），再把所有 ["$model",*] 重定向到链尾
  if (hasModelSentinel(graph)) { /* 现状逻辑 + 追加 extraLoras */ return tail }

  // 2) 无哨兵：只为**额外** LoRA 做回退（mode.loras 维持"硬连线清单本来就不吃 LoRA"的旧语义）
  const extra = extraLoras.filter((l) => l && l.file && Number(l.strength ?? 1) > 0)
  if (!extra.length) return null
  const guider = Object.entries(graph).find(([, n]) => n.class_type === 'BasicGuider')
  if (!guider) throw new Error(`清单 ${m.id} 既无 $model 哨兵也无 BasicGuider：无法注入 job 级 LoRA（请在清单里加哨兵）`)
  const feed = guider[1].inputs?.model?.[0]
  if (typeof feed !== 'string') throw new Error(`清单 ${m.id} 的 BasicGuider.model 不是节点连线：无法注入 LoRA`)
  let cur = feed
  for (const l of extra) cur = build(cur, l)
  for (const node of Object.values(graph)) {
    for (const [k, v] of Object.entries(node.inputs || {})) {
      if (Array.isArray(v) && v[0] === feed) node.inputs[k] = [cur, v[1] ?? 0]
    }
  }
  meta.loras = [...(meta.loras || []), ...extra.map((l) => ({ file: l.file, strength: l.strength }))]
  return cur
}
```

要点：

- **只对 `extraLoras` 做回退**，不改 `mode.loras` 的旧语义（"硬连线清单里的 `modes.loras` 本来就不生效"这个已有行为保持不变，避免影响存量清单）。
- 重定向"所有引用 `[feed,0]` 的输入"是安全的：`feed` 是链条末端；PDD 的 `7.model` 是唯一消费者（`workflows/…-pdd-solattn.json:110-115`），`10.sigmas` 走 `2a` 不受影响。
- **不要**在这里改任何 `class_type`/采样器/sigma 字段（H4）。

### S3. 编译入口：传参 + 收集 meta

- `lib/manifest.js:643`：`export function buildGraphFromManifest(m, job = {}, meta = {})`；`:735` 改为 `resolveModel(graph, allocId, m, modeCfg, assets, job.extraLoras || [], meta)`。
- 7 个既有调用点（`lib/index.js:2726, 3763, 3930, 4138, 4150, 4376`）**无需改动**（可选第三参）。

### S4. `buildRenderGraph`：把选择翻成 `job.extraLoras`

`lib/index.js:2689-2727`：入参增加 `settings`/`cfg`（或由调用方算好 `styleLora` 传进来，更干净）：

```js
const styleLora = opts.styleLoraResolved || null   // 由 runRender 算好传入
const job = { ..., ...(styleLora?.file ? { extraLoras: [{ file: styleLora.file, strength: styleLora.strength }] } : {}) }
const meta = {}
const graph = buildGraphFromManifest(manifest, job, meta)
return { mode, job, graph, styleLora, loraMeta: meta }
```

### S5. `runRender`：解析 + 传参 + 记账 + 告警

- 在配置注入口（`lib/index.js:3049-3060`）之后加风格解析（复用 `settings`/`cfg`）。
- `lib/index.js:3268` 调用处传入 `styleLoraResolved`。
- 节点 `params`（`~3333-3410`）新增：

```js
...(styleLora?.file ? {
  styleId: styleLora.styleId || '',
  styleLora: styleLora.file,
  styleLoraStrength: styleLora.strength,
  ...(styleLora.source ? { styleLoraSource: styleLora.source } : {}),
} : {}),
```

- 告警（并入 `resolved.warnings`）：
  - 选了风格但无映射 → 见 S1；
  - 实现**不支持**注入（既无哨兵又无 `BasicGuider`）→ S2 已抛错；
  - 风格 LoRA 文件不在 `models/loras`（若做了 S6 预检）→ 报错（fail-closed，别烧 3 分钟）。

### S6.（可选但建议）LoRA 存在性预检

复用 `/object_info` 套路（`lib/index.js:2174` 的 `probeNodeClass`）：

```js
// 缓存一次 LoraLoaderModelOnly 的 lora_name 枚举
const info = await comfyFetch('/object_info/LoraLoaderModelOnly')
const names = info?.LoraLoaderModelOnly?.input?.required?.lora_name?.[0] || []
if (Array.isArray(names) && names.length && !names.includes(file)) throw new Error(`style-lora-missing: models/loras 里没有 ${file}`)
```

### S7. 工具参数（单镜 override 与排障）

`comfy_generate_video`（`lib/index.js:5714-5742`）与 `comfy_render`（`:6258+`）新增：

| 参数 | 类型 | 说明 |
|---|---|---|
| `style_lora` | string | 风格 LoRA 文件名（相对 `models/loras`）；给值即覆盖项目选择 |
| `style_lora_strength` | number | 0–1，缺省取配置（建议 0.7） |
| `style` | string | 风格 id（走 `cfg.styleLoras` 映射），用于"本镜临时换风格" |

> 不传 = 跟项目 `settings.style`；**不要**把这些放进 `required`。

### S8. 回归自检

1. `node scripts/smoke-manifest.mjs` —— 应**零改动全绿**（证明无风格时图不变）。
2. `node scripts/smoke-style-lora.mjs`（新，见 §6.1）。
3. `node scripts/verify-h3-variants.mjs` —— 应**零改动全绿**（证明没动 JSON）。
4. 真跑一镜（见 §6.3），抽帧 + 听音 + 记耗时/显存。

### S9. 阶段二（按需）

1. 配置映射编辑器（`lib/client.js`）—— 只有在"用户要自己换权重"时才做。
2. 声明 `style_lora` 资产槽（B1）—— 只有要"按清单覆盖"时才做（97 JSON + 测试）。
3. `regen2k` 透传（H9）—— 只要项目用这条交付路线就必须做。

---

## 6. 验收测试清单

### 6.1 新增纯图编译冒烟：`scripts/smoke-style-lora.mjs`（不触网、不跑 GPU）

复用 `scripts/smoke-manifest.mjs` 的 `assertCleanGraph`（`:44-66`）套路：

| # | 场景 | 断言 |
|---|---|---|
| 1 | 标准 ctx 清单（`minimax-h3-ref2v-ctx-fast`）+ 1 条 extraLora | 图里多 1 个 `LoraLoaderModelOnly`；链为 `1 → accel(现有) → style → 2.SigmaShift.model`；`style.model[0] === accelId`、`2.model[0] === styleId` |
| 2 | 标准清单 quality（`modes.loras = []`）+ 1 条 extraLora | 链为 `1 → style → 2`（没有加速条，风格条就是链头） |
| 3 | Pika 清单 + 1 条 | 链为 `1 → pika → style → 2b.BlockSparseAttention.model` |
| 4 | **PDD 清单**（无哨兵）+ 1 条（两种各测：纯 PDD 与 PDD+solattn） | 回退插入：`7.BasicGuider.model[0] === styleId`；`style.model[0]` 等于该族链条末端（纯 PDD=`'2a'`、solattn=`'2b'`）；且 `10.sigmas[0] === '2a'`（PDD 网格未断）、`2a.nfe === '8'`（未变） |
| 5 | 空 `file` / `strength=0` | 编译图与**无风格基线逐节点相等**（节点数、class 多重集、全部 inputs 深比较） |
| 6 | `strength=0.7` | `style.inputs.strength_model === 0.7` |
| 7 | 全部清单 × 有/无风格 | 无 `$model` 残留、无 `$assets` 残留、无悬空连线（沿用 `assertCleanGraph`） |
| 8 | 断言"不需要哨兵也能工作" | 遍历 `workflows/minimax-h3-*.json`，对**每份**注入 1 条 extraLora 都不抛错、且新增节点数 = 1 |

### 6.2 回归（B2 阶段应"零改动全绿"，这是判定方案优劣的硬标准）

```bash
node scripts/smoke-manifest.mjs          # 清单校验 + 编译图等价
node scripts/smoke-tier-resolution.mjs   # 解析层（109 断言）
node scripts/verify-h3-variants.mjs      # 生成物 vs 模板（含 LoRA/PDD 不变量）
node scripts/smoke-tools.mjs             # 工具 schema（tier 暴露 / mode 不暴露）
node scripts/smoke-config-gate.mjs       # 配置门
node scripts/smoke-shot-gate.mjs         # 逐镜自检门
node scripts/smoke-approval-gate.mjs     # 创作批准门
```

> 若其中任何一条需要改动才能过，说明方案滑向了 A/B1（动了 JSON），应回退到"只动引擎"。

### 6.3 真跑单镜（改 `scripts/e2e-tier-render.mjs`）

现有脚本已具备"按 tier 解析 → `buildRenderGraph` → 提交 → 下载"的骨架（`:46-95`），改造点：

1. 加参数 `--style-lora=<file>` / `--style-strength=<0.7>` / `--style=<id>`，注入到 `buildRenderGraph` 的 opts（走 S4 路径）。
2. 打印时带上 `styleLora / styleLoraStrength / implementation`，便于记录。
3. 同 seed / prompt / ref / length（脚本默认 `42424242` / `124` / `16:9`）跑**两臂**：`无风格` vs `有风格`。

```bash
node scripts/e2e-tier-render.mjs --tier=balanced
node scripts/e2e-tier-render.mjs --tier=balanced --style-lora=h3_style_pixar3d_v1_bf16.safetensors --style-strength=0.7
node scripts/e2e-tier-render.mjs --tier=balanced --workflow=minimax-h3-ref2v-ctx-balanced-pdd --style-lora=... # PDD 回退路径
```

### 6.4 风格 A/B 实验（新建 `scripts/experiment-style-lora-ab.mjs`，仿 `experiment-solvae-ab.mjs`）

- 臂：`0 / 0.4 / 0.6 / 0.8` × `balanced`、`PDD`（两种加速件各验一次，证明"叠加不互斥"）。
- 固定：同 seed、同 prompt、同参考图（**单视图**）、`length=124`、同 ratio。
- 指标（照 `docs/minimax-h3-acceleration-lora.md:285-291`）：
  1. 单镜墙钟（`Prompt executed in`，不是估时）；
  2. 峰值显存（H7）；
  3. 抽帧首/中/末像素 diff（对齐脚本 `analyze-hires.mjs` / `analyze-2k-pair.py` 的口径）；
  4. **音轨**：`extract_audio` 抽音后对比（对白可辨、噪声地板不升——H6）；
  5. 字幕可读性（`subtitles=burned-in` 的镜）；
  6. 自检 `checks.style`（`lib/index.js:5152` 已有该项）逐臂写 pass/fail。
- 通过线（建议）：`strength` 达到"风格可辨"的最低值，且音轨主观不降、字幕仍可读、单镜耗时增幅 < 10%（对齐"fast 档提速 <10% 的改动不进 fast 档"的同一条口径，`:291`）。

### 6.5 画布/配置面（仅当走 C-full）

```bash
node scripts/smoke-config-card.mjs    # 配置卡渲染（新增字段要出现在卡里）
node scripts/smoke-config-profile.mjs # 配置档位/策略
```

断言：改 `style` → `rev` +1、`breakingRev === rev`、`project.approvals` 清空（`lib/index.js:994, 1010`）；改 `style` 但 `cfg.styleLoras` 无映射 → warning 而不是失败。

### 6.6 交付链

- `upscale` / `interpolate` / `concat`：**无需重测**（不碰模型，H9 表），但要在真实成片里确认风格未被二次处理改变（视觉抽查）。
- `regen2k`：若已接 S9-3，用 6.3 的两臂在 `regen` 路径上重跑一次，确认 2K 成片风格一致；未接则**禁止**在带风格项目里使用 `regen2k`（应报错或强警告）。

---

## 7. 未决问题

| # | 问题 | 影响 | 建议处理 |
|---|---|---|---|
| Q1 | **三条风格通道如何对齐**：提示词锁（文本）、参考图（图片模型产出）、风格 LoRA（H3 视频模型）互相独立。三者不一致时会出现"角色卡是皮克斯、视频是真人"或风格过饱和 | 产品级风险，决定特性是否有意义 | 先做 1 个风格端到端（角色卡→场景卡→片段）看是否"更稳"；若 LoRA 与参考图打架，考虑**减提示词锁权重**（LoRA 主导）或相反，并写进 style 文档 |
| Q2 | 现成风格 LoRA 的**训练域未知**（base 变体 / 步数 / shift / pruned 与否） | H1/H2 决定它能不能挂 fast/balanced | 每个候选权重先查模型卡；查不到就只允许 quality 档试跑，A/B 通过再放宽 |
| Q3 | PDD 节点的 **trunk 指纹守卫**对"前置/后置风格 LoRA"是否敏感（`docs/minimax-h3-acceleration-lora.md:549`） | 决定 PDD 路径能否叠风格 | 用 S2 的回退（LoRA 在 PDD **之后**）+ `partition_check=error` 跑一镜；若报错再改成"插在 SigmaShift 之前"或加哨兵 |
| Q4 | 风格 LoRA 对**音轨与原生字幕**的量化影响未测 | H6 | 6.4 的音轨/字幕项，作为放行门槛 |
| Q5 | `delivery=regen2k` 会洗掉风格（H9） | 交付路线正确性 | MVP 之后立刻接 `runRegenerate`（2 处调用点）；未接前在带风格项目里禁用该路线 |
| Q6 | **单镜 override 与批准/镜头表的关系**：七列表没有"风格"列（`parseShotTableContent` 解析 `镜头编号/镜头描述/音频与对白轨/剧本依据`，`lib/index.js:4957-5004`），一致性门也不校验风格 | 若允许逐镜换风格，就没有门能验 | 一期**只做项目级**；要做单镜 override，需加表列 + 一致性门校验 + 禁止跨风格续接（H8） |
| Q7 | 风格切换在方案 A 下**不作废批准**（`cfg.tiers/strategies` 是机器本地配置，不进 `project.settings`） | 混版成片 | 若最终选 A，必须把"风格"写进画布配置（等价于采用 C），否则补一条"策略变更即作废"的检查 |
| Q8 | 风格 LoRA 的**来源与授权**：H3 base 受 MiniMax-H3 Community License 约束，社区风格 LoRA 授权各异 | 商用合规 | 每个权重记录来源/许可到配置文件（`note` 字段）并在资产总览卡里披露 |
| Q9 | 显存与耗时的**实测数据**缺失（H7） | 决定是否值得常挂 | 6.4 的第一轮就跑出数；若单镜增幅 > 15%，改成"只对质量档挂" |
| Q10 | `style` 的**单一真相源**在两处：UI 下拉（`studio/app.js:267-277`）与服务端自由字符串（`lib/index.js:795` 不做枚举校验） | 拼错 id 静默失效 | 引擎侧加"id 不在映射里 → warning"；中期把 7 个 id 提到共享常量 |
| Q11 | 文档与实现的小漂移：`docs/workflow-contract.md:128` 的 `onWire` 从未被读取；`skills/.../style-selection.md:3` 写"6 套"但表里 7 套 | 容易被误读成"可以指定接线点" | 顺手修文档；`onWire` 要么实现要么删 |
| Q12 | 风格 LoRA 能不能进**资产库**（现在是图片型 `style` 锚点，无 lora 类型，`lib/assets.js:27,31-34`） | 跨项目复用体验 | 若要做，需扩 `ASSET_TYPES` + `TYPE_KINDS` + `asset_ingest` 参数；MVP 先用配置文件 |

---

## 附录 A · file:line 索引（快照 `fcfb607`）

**引擎**
- `lib/manifest.js:165` 资产 `default` 必须非空
- `lib/manifest.js:254-261` `modes.<tier>.loras` 校验
- `lib/manifest.js:516-525` `resolveAssets`（env > override > default；空串覆盖被忽略，`:520`）
- `lib/manifest.js:608-636` `resolveModel`（`:618` 无哨兵直接返回；`:621-629` 串链；`:626` strength；`:630-634` 重定向）
- `lib/manifest.js:643-737` `buildGraphFromManifest`（`:647` assets；`:648-650` mode；`:662-688` 资产/模板；`:690-732` params；`:735` resolveModel）
- `lib/index.js:105-160` `getCfg()`（`:117-129` H3 模型/PDD；`:145-158` `assetOverrides/preferred/tiers/strategies`）
- `lib/index.js:1895-1913` `getAssetOverrides`（显式 > 旧 id 别名 > `models.*`）
- `lib/index.js:2689-2727` `buildRenderGraph`（`:2716` 资产覆盖只来自配置；`:2726` 编译）
- `lib/index.js:3037-3060` `runRender` 头 + 配置注入（档位/角色卡版本）
- `lib/index.js:3214-3258` 链式续接（序号/尺寸校验）
- `lib/index.js:3268` 唯一生成编译点
- `lib/index.js:3333-3410` 产物 `params` 记账（`:3406` assets）
- `lib/index.js:4138,4150` 重生成的两个编译点
- `lib/index.js:5152` 自检 7 项（含 `style`）
- `lib/index.js:5714-5742` `comfy_generate_video` 参数；`:6258+` `comfy_render`
- `lib/index.js:8240-8290` `_internals`（`buildRenderGraph / resolveTieredManifest / getRegistry / getAssetOverrides`）

**配置 / 风格**
- `lib/index.js:743-748` `BREAKING_FIELDS`（含 `style`）
- `lib/index.js:795` `normalizeSettings` 里唯一的 `style` 读取
- `lib/index.js:816-832` `CONFIG_FIELD_ROWS`（`:825` 视觉风格）；`:830-845` `CONFIG_IMPACT_NOTES`（`:840`）
- `lib/index.js:957-1020` `applyProjectConfig`（`:994` `breakingRev`；`:1010` 清空批准）
- `lib/index.js:6211-6215` `canvas_set_state` keys
- `studio/app.js:267-277` 7 套 style id；`:289` 配置面板字段；`:295` `CONFIG_BREAKING`
- `lib/client.js:402-494` 策略 UI；`:760-771` 资产覆盖 UI（按 registry 自动渲染）

**清单（三大家族接线证据）**
- `workflows/minimax-h3-ref2v-ctx-fast.json:56-65`（节点 2 `["$model",0]`）、`:398`（`modes.fast.loras`）
- `workflows/minimax-h3-ref2v-ctx-balanced-pika-solattn.json:281-285`（2b `["$model",0]`）、`:423`（loras）
- `workflows/minimax-h3-ref2v-ctx-balanced-pdd-solattn.json:56-65`（2 `["1",0]`）、`:283-295`（2a PDD）、`:302-306`（2b `["2a",0]`）、`:110-115`（BasicGuider）
- `scripts/h3-templates/minimax-h3-pdd-ref2v-ctx-solattn.json`（PDD 模板，同一接线）

**测试 / 生成器**
- `scripts/verify-h3-variants.mjs:49` `ALLOW_DIFF`（无 `assets`）、`:84-88` 逐字段相等、`:96-124` 档位参数表、`:119-122` LoRA 列表逐字相等（`lora:null` 时必须为空数组）、`:150-172` PDD/Sol 不变量（`:165` 无 `LoraLoaderModelOnly`）
- `scripts/smoke-manifest.mjs:44-66` `assertCleanGraph`、`:49` 哨兵检查、`:96-100` 内置 id、`:144,164` `$model` 解析
- `scripts/smoke-tools.mjs:95-101` 工具 schema 断言
- `scripts/e2e-tier-render.mjs:46-95` 单镜 e2e 骨架
- `scripts/experiment-solvae-ab.mjs:1-45` A/B 实验骨架（"两臂图只差一个节点"的自证思路值得照搬）
- `scripts/make-h3-variants.mjs:1-16` 「`workflows/*.json` 是产物，勿手改」

**文档**
- `docs/workflow-contract.md:127-128,154-156,397-398`（`modes.loras` / `$model` / "硬连线即可"）
- `docs/tier-strategy-design.md:16-18,26-32`（一个 json = 一个档位实现）
- `docs/minimax-h3-acceleration-lora.md:27`（shift 硬编码）、`:63`（AV 联生、音频短板）、`:122-129`（shift 配对表）、`:148,301`（pruned 配对）、`:285-291`（验收协议）、`:549`（PDD 配方与 `lora_strength`）
- `docs/research/pika-h3-flex-assessment.md:28,57,241`（Pika 与 turbo 互斥、不接 SigmaShift）
- `skills/story-short-generator/references/style-selection.md:3-20,31-66`（风格清单与风格锁机制）
