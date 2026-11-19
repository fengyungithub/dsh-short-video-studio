# 图片档位 × 分辨率契约 v2（方案，待审查）

> 背景：新增 MiniMax-H3-Image 后暴露出「档位」与「分辨率」两个语义被绑死的问题（H3 三档只差面积、qwen/flux 三档同时改步数与长边、i2i 甚至完全不由档位决定输出尺寸）。
> 本方案只定契约与迁移路径，不改代码。涉及文件：`lib/manifest.js`（校验）、`lib/index.js`（`computeManifestSize` / `computeVideoSize`）、`scripts/make-image-variants.mjs`、`lib/client.js`（生成条）、`scripts/image-templates/*`、`workflows/*`。

---

## 0. 结论（推荐）

**档位与分辨率「软解绑」**：

- **档位（tier）只表达一件事：选哪种实现取舍**（步数、加速件、量化、模型变体）——即「更快 vs 更好」。
- **分辨率（resolution）是独立的输出意图**：画幅 + 目标面积（或长边）。档位只提供一个**默认值**，用户/项目可以覆盖。
- 每个实现声明自己的**原生面积区间**（`native.minArea/maxArea/preferredArea`），引擎按画幅反解并**夹取**——H3 方形超 20MP 这类问题从此在契约层解决，而不是每个清单单独打补丁。
- i2i 的输出口径用显式 `policy` 区分：`follow-input`（跟参考图，qwen/flux）vs `aspect-ratio`（跟画布，H3），不再靠家族名猜。

一句话：**档位决定「用哪个实现、多快多好」，分辨率决定「画多大」；两者独立，档位只给默认。**

---

## 1. 现状：三个轴被绑在一起（证据）

同一档位名在各家族的actual输出：

| 家族 | fast | balanced | quality | 档位同时改变的东西 |
| --- | --- | --- | --- | --- |
| `flux-text2image` | 1024 长边 / 20 步 | 1344 / 20 步 | 2048 / 25 步 | 分辨率 + 步数 |
| `qwen-image-21-t2i` | 1024 / 20 步 | 1344 / 30 步 | 2048 / 40 步 | 分辨率 + 步数 |
| `qwen-image-21-i2i` | 参考图 768 长边 / 20 步 | 1056 / 30 步 | 2048 / 40 步 | **参考图预算** + 步数（输出跟随输入） |
| `flux2-img2img` | 参考图 0.5MP / 8 步 + LoRA | 1MP / 20 步 | 2MP / 30 步 | 参考图预算 + 步数 + 加速件 |
| `minimax-h3-image-*` | 长边 **2688** / 6 步 | **3872** / 6 步 | **5472** / 6 步 | **只有分辨率**（步数固定） |

16:9 实际像素：

| | fast | balanced | quality |
| --- | --- | --- | --- |
| FLUX / Qwen | 0.59MP | 1.03MP | 2.36MP |
| H3-Image | **4.04MP** | **8.43MP** | **16.81MP** |

⇒ 同名档位差 4–7 倍；「quality」在不同家族里意味 2.4MP 或 16.8MP。

### 1.1 由此产生的五个问题

| # | 问题 | 证据 |
| --- | --- | --- |
| P1 | **切家族尺寸突变**：用户在设置页把图片实现从 qwen 切到 H3，quality 从 2048 长边跳到 5472，画布/角色卡尺寸全变，且没有提示 | §1 表 |
| P2 | **非 16:9 面积失控**：档位按「长边」定，方形/4:3 在 H3 下超模型有效区 | quality 1:1 = 5472² = **29.94MP**、4:3 = 22.41MP（官方有效区 4–20MP） |
| P3 | **i2i 语义分裂**：qwen/flux 的档位控制参考图预算、输出跟随输入；H3 的档位控制输出画布 | §1 表 |
| P4 | **轴被绑死**：想「4K 画布 + fast 步数」或「2MP 画布 + quality 细节」时无法表达（只能二选一） | `computeManifestSize` 只有 `mode.longSide` 一路 |
| P5 | **UI 说谎**：档位标签把分辨率当身份（「成片 2K」），但 i2i 下它其实不决定输出尺寸 | `lib/client.js` 档位标签、`estSeconds` 旁的尺寸提示 |

### 1.2 现状实现位置

- 尺寸推导：`lib/index.js:2041 computeManifestSize`（① 图锁定 → ② 显式宽高 → ③ `mode.longSide × 画布比例` → ④ `resolution.default`）。
- 清单校验：`lib/manifest.js:283-310`（`resolution.policy ∈ {explicit, aspect-ratio}`、`longSide` 32 对齐）。
- 生成器：`scripts/make-image-variants.mjs:60-88`（`tiers[t].longSide` → `modes[t].longSide`；i2i 用 `refBudget/refTarget`）。
- UI：`lib/client.js:1156 imageLongSide`、`:1637-1665` 尺寸提示。

---

## 2. 概念模型：三个轴 + 两种分辨率语义

```
capability  做什么（image.text2image / image.image2image）
   └─ tier      用哪种取舍：步数 / 加速件 / 量化 / 模型变体      ← 速度与质量
   └─ resolution 输出多大：画幅 × 目标面积（或长边）             ← 输出意图
```

**分辨率有两种语义，必须分开写**：

1. **实现固有区间（native）**：模型能稳定工作的面积范围与推荐工作点。它是**实现的属性**，不该由档位伪装。
   - H3-Image：4–20MP，推荐 16MP（官方）；本地实测 16.8MP 可跑。
   - Qwen-Image 2.1：原生约 2K（≈4MP 级，t2i 长边 2048 档）。
   - FLUX.2：2MP 级。
2. **用户输出意图**：我要多大画布。来源优先级：单次显式 > 项目设置 > 档位默认 > 家族默认。

**档位只提供「默认面积」**——它是便利值，不是身份。

---

## 3. 契约 v2（manifest 层）

```jsonc
"resolution": {
  "policy": "aspect-ratio",          // aspect-ratio（跟画布）| follow-input（i2i 跟第一张参考图）
  "snap": 32,
  "native": {                        // 实现固有区间（新）：用于夹取与 UI 提示
    "minArea": 655360,               // 0.66 MP
    "maxArea": 20000000,             // 20 MP
    "preferredArea": 16777216        // 16 MP（官方最佳）
  },
  "default": { "type": "area", "value": 4194304 }   // 或 { "type": "longSide", "value": 2688 }
},
"modes": {
  "fast":     { "steps": 6, "area": 4040000 },      // 新：本档默认面积（= 16:9 参考画幅 2688×1504）
  "balanced": { "steps": 6, "area": 8430000 },      //                      3872×2176
  "quality":  { "steps": 6, "area": 16810000 }      //                      5472×3072
}
```

**兼容规则**：没有 `default.type` / `modes[t].area` 时按旧语义（`longSide`）解释；`referencePixels` 保留为 i2i 的实现内部预算别名（新名 `refBudgetPixels`）。

### 3.1 解析顺序（替换 `computeManifestSize` 的 ③④）

1. `resolutionLock.graph`（图锁定，不可覆盖，保持现状）
2. **显式 `width`/`height`**（两边都给原样；只给一边按画布比例推导）
3. **显式 `area`**（新参数，MP 或像素；与 width/height 互斥，冲突报错）
4. **项目画布目标**（新设置 `imageCanvas`：`follow-tier` | `{type:'area',value}` | `{type:'longSide',value}`）
5. **档位默认**（`modes[t].area` / `modes[t].longSide`）
6. `resolution.default` / 兜底

**最后一步统一夹取**：按 `policy` 算出画幅 → 由目标面积反解长边（`长边 = round32(sqrt(目标面积 × 画幅比))`）→ 用 `native.minArea/maxArea` 夹取（超上限则长边下调一档 32 重算）→ 单边超 `maxEdge`（16384）再夹。任何一次夹取都返回 `warnings`，不静默。

> 面积取「16:9 参考画幅下的目标面积」：所以 16:9 精确落在 2688×1504 / 3872×2176 / 5472×3072（与已发布清单一致），其它画幅按同面积反解。

例（H3 quality）：
- 16:9 目标 16MP → 5472×3072（未夹）
- 1:1 目标 16MP → sqrt(16.78e6)=4096 → **4096×4096**（不再 5472²）
- 4:3 目标 16MP → 4736×3552（官方 16MP 表原值）
- 21:9 目标 16MP → 6272×2688（官方表原值）

### 3.2 i2i 的 `policy`

| policy | 输出 | 档位里的 `refBudgetPixels` | 家族 |
| --- | --- | --- | --- |
| `follow-input` | 第一张参考图缩放到该预算后的尺寸 | 决定参考图与输出尺寸 | qwen i2i、flux2 i2i（现状） |
| `aspect-ratio` | 画布比例 × 目标面积 | 只影响参考图编码，不影响输出 | H3-Image i2i |

UI 与文档必须显示 policy：`follow-input` 的家族在生成条上写「尺寸跟随参考图（≈N MP）」，`aspect-ratio` 的写「画布 × 目标面积 → W×H」。

### 3.3 工具面（最小改动）

- `comfy_render` / `comfy_generate_image` 增加**可选** `area`（MP，float）与 `long_side`（int）；与显式 `width`/`height` 互斥（同时给报错）。
- `comfy_list_workflows` 每档输出：`默认面积`、`native 区间`、`policy`；不再把分辨率写进档位名。
- 不改变现有调用：不传 `area`/`long_side` 时行为与今天完全一致（档位默认）。

---

## 4. 迁移矩阵

| 对象 | 现状 | v2 | 是否需要改 |
| --- | --- | --- | --- |
| 旧清单（qwen/flux） | `resolution.longSide` + `modes[t].longSide` | 原样可用（兼容分支） | 否 |
| 新清单（H3） | `modes[t].longSide` 2688/3872/5472 | 改 `modes[t].area` 4/8/16MP + `native` 4–20MP | **是**（模板 + 重新生成） |
| 生成器 | 只认 `longSide` / `refBudget` | 支持 `area` / `native` / `policy` | 是（小改） |
| 引擎尺寸推导 | 长边一路 | 六步优先 + 夹取 | 是（约 60 行） |
| 项目设置 | 无图片画布目标 | 新增 `imageCanvas`（默认 `follow-tier`，保持旧行为） | 是（settings + 配置卡） |
| 生成条 UI | 档位标签带分辨率 | 显示「画幅 × 目标 → W×H」，档位只标步数/耗时 | 是 |
| 工具 schema | width/height | + area / long_side | 是 |
| 视频 | 档位绑定分辨率（832/1344/1344 + 模型网格） | **本期不动**，文档说明差异 | 否 |

### 4.1 为什么视频先不动

- 视频分辨率是**模型训练网格 + 续接约束**（`continuity_from` 要求同一链采样尺寸一致），解绑会直接破坏链式续接与 2K 家族（`-2k` 实现自带网格）。
- 视频的「档位」已经通过文件名与实现家族表达了加速件（4 步/8 步、PDD、SolAttn），分辨率是实现的固有属性，语义上更接近 native。
- 后续若要统一，建议先做「视频分辨率 = 实现 native 网格 + 显式覆盖」，不与图片同批。

---

## 5. 实施步骤

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| **P1 引擎** | `computeManifestSize` 支持 `area` / `native` 夹取 / `policy`；解析顺序按 §3.1；夹取返回 `warnings` | 单测：H3 1:1 quality → 4096²；16:9 → 5472×3072；旧清单结果不变 |
| **P2 H3 清单** | 模板改 `tiers[t].area` 4/8/16MP + `native` 4–20MP；重新生成 6 份 | `make-image-variants --check`、`smoke-manifest` 通过；方形不再超限 |
| **P3 工具面** | `comfy_render` / `comfy_generate_image` 加 `area` / `long_side`（互斥校验）；`comfy_list_workflows` 输出默认面积/native/policy | `smoke-tools` / `smoke-render` 通过；不传新参数行为不变 |
| **P4 UI + 配置** | `imageCanvas` 设置（默认 `follow-tier`）；生成条显示实际尺寸；档位标签去掉分辨率身份 | `preview-toolbar --assert` / `preview-canvas --assert`；截图对比 |
| **P5 文档** | USER-MANUAL 档位/尺寸章、README、workflows-catalog、GUIDANCE | 四处一致 |
| **P6（可选）** | 把 qwen/flux 的档位默认也改成 `area` 语义（1/1.5/2.5MP），全家族统一 | 回归测试；A/B 确认画质未降 |

---

## 6. 验收标准

1. **不超限**：任何家族 × 任何画幅 × 任何档位，输出面积落在 `native.minArea..maxArea`（H3 1:1 quality = 4096²）。
2. **可预期**：同一 `imageCanvas=follow-tier` 下切家族，生成条在渲染前显示「目标面积 → W×H」，尺寸变化可见；`imageCanvas=固定面积` 时切家族尺寸不变（只有步数/耗时变）。
3. **轴独立**：同一家族可表达「fast + 16MP」（若 native 允许）与「quality + 4MP」。
4. **零回归**：旧清单、旧配置、不传新参数的调用，行为与今天一致。
5. **如实回报**：任何夹取/回退都进 `warnings`，不静默。

---

## 7. 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| 新旧语义混用导致尺寸漂移 | `resolution.default.type` 显式判别；旧清单走兼容分支，冒烟锁死旧结果 |
| 极端画幅（21:9 / 3:1）面积反解后单边超 16384 | 单边 `maxEdge` 二次夹取 + warning |
| 用户困惑「档位不再决定尺寸」 | UI 在渲染前显示实际尺寸；文档把「档位=取舍，面积=多大」写成一句话 |
| i2i 两种 policy 容易踩 | 清单必须声明；`comfy_list_workflows` 展示 policy；skill 里按 policy 写建议 |
| 视频不一致 | 本期明确不动，文档写清「视频档位含分辨率是模型网格属性」 |
| 生成器/引擎双份逻辑漂移 | 面积与夹取只在引擎实现；生成器只做模板展开 |

---

## 8. 决策记录（2026-11-18 已确认）

| # | 问题 | 决策 |
| --- | --- | --- |
| Q1 | 解绑程度 | **软解绑**：档位=实现取舍 + 默认面积；`area` / `long_side` / `imageCanvas` 可覆盖 |
| Q2 | 面积语义 | **目标面积 + native 夹取**（H3 默认 4.04/8.43/16.81MP，16:9 精确落官方尺寸） |
| Q3 | 项目画布 | **加 `imageCanvas`**，默认 `follow-tier`（旧行为不变） |
| Q4 | 工具参数 | **加 `area`(MP) + `long_side`(px)**，与 width/height 互斥 |
| Q5 | H3 清单 | **只保留 quality 单清单 + 面积轴**（同 group，4.2/8.4/16.8MP，8.4MP 为默认），别名 `2.7K / 4K / 5.5K` |
| Q6 | qwen/flux 迁移 | **本期一起改成面积语义**（t2i 0.59/1.03/2.36MP；i2i 标 `follow-input`） |
| Q7 | 视频 | **本期不动**（档位含分辨率是模型网格属性；续接要求同链采样尺寸一致） |
| Q8 | 冲突处理 | 同时给多类尺寸表达 → **报错** `size-args-conflict` |
| Q9 | follow-input 收到尺寸参数 | **warning 并忽略**（`size-ignored-follow-input`） |
| Q10 | 分辨率 UI 标签 | **别名（按 16:9 高度）+ 面积双显示**，实时显示 W×H |

### 8.1 卡片规格（角色卡 / 场景卡，硬规格）

| 项 | 要求 |
| --- | --- |
| 主体 | 单主体（全身/半身完整） |
| 背景 | 纯色或极简纯底 |
| 文字 | 零文字（标题/水印/标注/编号都算） |
| 版式 | 禁多格拼图、拼贴、UI 边框 |
| 比例 | 三视图 16:9 横排；单视图 = 正面格 ≈0.59:1 |
| 最小尺寸 | **合格线 = 覆盖视频 ref 采样预算（≈1.03MP / 1344 长边）**：qwen·flux `quality` 单视图 682×1152、H3-Image 默认 8.43MP 单视图 1290×2176 均达标；短边 ≥1024 只能由 H3-Image 默认面积（1290×2176）或显式宽高达成（qwen·flux 顶到 native 上限也只有 ≈906×1536） |
| 元数据 | character + cardVariant + pairedNodeId 必填 |

不拦生成：出图后自检不合格 → 重出；卡片不承担海报/排版职责。

### 8.2 实施落点（本期）

| 层 | 改动 |
| --- | --- |
| 引擎 | `computeManifestSize` 支持 longSide/area/imageCanvas/native 夹取；工具加 `area`/`long_side` + 互斥校验；settings 加 `imageCanvas` |
| 清单 | H3：`minimax-h3-image-{t2i,i2i}-quality` 6 份；qwen/flux：t2i 改面积、i2i 标 `follow-input` |
| UI | 输入框生成条加「分辨率」下拉（别名+面积+实时 W×H） |
| 文档 | README / USER-MANUAL / CHANGELOG / workflows-catalog + 卡片规格 + 两个片型 skill |
| 视频 | 不动 |
