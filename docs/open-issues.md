# 未决问题登记（Open Issues）

> 用途：把**已查证但暂不实施**的问题固定下来（谁发现的、证据是什么、有哪些待定方案），避免只留在对话里。
> 新条目格式：`ISSUE-<序号>` + 状态 + 位置 + 现状取证（可复核） + 影响 + 待定方案 + 影响面。
> 状态取值：`待实现` / `已排期` / `已解决（指向改动）` / `不修（写明理由）`。

---

## ISSUE-001 · 3d skill 的角色卡/场景卡未定义「档位 + 尺寸 + 张数」（连带一处过时口径）

- **状态**：待实现（用户 2026-09-24 明确「先记录，先不修改」）
- **发现于**：统一档位重构（`docs/unified-tier-tool-design.md` P1–P5）之后的走查
- **位置**：
  - `skills/story-short-generator/SKILL.md` STEP 3 角色卡（L152–177）、STEP 4 场景卡（L178–195）、工具表 L29
  - 口径过时点：同文件 L47（i2i「尺寸跟随参考图（≤1MP）」）

### 现状取证

技能里**已定义**的：查库/复用（`asset_list` → `asset_to_canvas`，未命中才新建）、生成工具（`comfy_generate_image`）、形态硬约束（**角色卡双版本：每个角色出单视图 + 三视图；视频引用按档位选（`fast` 单视图 / `balanced`·`quality` 三视图），非 fast 形态问题先退回单视图**（2026-10-21 起）/ 背景纯净 / 图内零文字 / 不临时拼图 / 不同着装分建状态卡 / 记录 seed 供同 seed 重出 / 带风格锁后缀）、画布分组（`character cards` / `scene cards`）。

技能里**未定义**的：**档位、显式宽高、张数**。

⇒ 实际执行时走工具缺省：`tier=quality`（`DEFAULT_TIER`）、尺寸 = 画布 `aspectRatio` × 该档长边 **2048**（snap32）、`count=1`。

实测/推算尺寸与成本（本机单卡 · Qwen-Image 2.1 int8 · 40 步）：

| 档位 | 长边 | 16:9 | 9:16 | 1:1 | 成本 |
|---|---|---|---|---|---|
| `quality`（**当前缺省**） | 2048 | 2048×1152 | 1152×2048 | 2048×2048 | 4.19MP 实测 **63.4s**；2.36MP 未实测，按像素量估 ≈35s |
| `balanced` | 1344 | 1344×768 | 768×1344 | 1344×1344 | 1.03MP，清单标 ≈5s |
| `fast` | 1024 | 1024×576 | 576×1024 | 1024×1024 | 实测 **~4s**（576×1024） |

（视频侧不受此问题影响：STEP 0 / STEP 7 已要求**逐镜显式传 `tier=`**，长边 832/1344/1344，不许依赖缺省。）

### 影响

1. **成本集中在卡片阶段**：单张卡 40–63s，而技能又要求「自检不过 → 复用同 seed 重出」+ 同一角色多状态卡 ⇒ 一个短剧项目几十张卡、每张可能重出 2–3 次。
2. ✅ **画幅不合适** —— **已修（2026-10-08）**：`story-short-generator` 的资产目录规定**角色卡用 2:3 竖版并显式传 `width`/`height`、不继承影片比例**（`fast` 672×1024 · `balanced` 896×1344 · `quality` 1344×2016）；**道具卡用 1:1**；**场景卡保持影片比例**（它要直接当镜头参考）。实测 `balanced` 896×1344 的卡人物占比明显变大。⚠️ 竖版卡对视频模型 `ref_nodes` 的副作用**未实测**——需确认不会把成片构图往竖版带。
3. **抽卡语义缺失**：`count=1` 等于「一张定生死」，与「抽卡 → 人工选 → 锁定」的流程不匹配。
4. **口径过时（L47）**：i2i 仍写「尺寸跟随参考图（≤1MP）」。统一档位后参考图预算是按档给的（`fast 768 / balanced 1056 / quality 2048`）⇒ quality 档实际是 **2K 级改绘**，与文档描述不符。

### 待定方案（等拍板后实施）

1. **卡片档位分两段**：抽卡迭代（构图/姿态/风格试）用 `tier='fast'`（~4s）；人工选定后**定稿重出**用 `tier='quality'`（卡面细节最实，喂给视频当 `ref_nodes` 更稳）；`balanced` 用于「要快但要能看」的取舍。
2. ✅ **卡片画幅显式指定、不继承影片比例**（已采纳并落地，2026-10-08）：角色卡 2:3 竖版（`fast` 672×1024 · `balanced` 896×1344 · `quality` 1344×2016）；道具卡 1:1；场景卡与影片同比例。落点：`references/asset-catalog.md`（各类资产的「比例」行）+ `SKILL.md` STEP 3。
3. **抽卡张数写死**：每张卡先出 `count=2` 供人选。
4. **同步修正 L47**：把 `≤1MP` 改成按档位预算的口径，并写明 i2i 的 `tier` 决定改绘清晰度上限。

### 影响面

仅技能文档（可选：把上面的「卡片建议」一并写进 `comfy_generate_image` 的工具描述）。**不涉及 runner / manifest 改动**——档位、尺寸推导、i2i 参考图预算注入点都已在 P1–P4 具备。

---

## ISSUE-002 · 角色卡「先三视图 → 裁正面当单视图」的剩余未知（视频层未实测）

- **状态**：已实现（2026-10-27），但**视频层收益未实测**，附带 3 个已知代价
- **位置**：`workflows/image-crop.json`、`lib/index.js`（`computeCropRect` / `runCrop` / `image_crop`）、`skills/story-short-generator/SKILL.md` STEP 3

### 背景与已取证

角色卡两版（单视图 + 三视图）原先各自文生图，靠「同一份设定文本 + 同 seed + 风格锁 + 跨版本并排自检」兜一致性。实测这对组合**不保证跨画幅一致**：`绛珠` 的 2:3 单视图与 16:9 三视图并排核对时，三视图正面格多了编发冠、发饰与单视图不同。

替代路径（已实现）：**先出三视图（16:9、1×3），再用 `image_crop(panel=0, panels=3)` 裁正面格当单视图**——裁切是纯像素操作，两版同源，一致性按构造成立。

- 真机验证（`scripts/e2e-crop.mjs`）：2048×1152 三视图 → 正面格 **682×1152**，画布配对双向、复用 nodeId 重裁不堆节点；裁切本身 ≈0.1–0.2s。
- 尺寸：三视图 `fast` 1024×576 / `balanced` 1344×768 / `quality` 2048×1152；单视图 = 面板 `341×576` / `448×768` / `682×1152`（比例 ≈0.59，不再是 2:3）。

### 已知代价（不阻塞，登记待观察）

1. **单视图分辨率降到整张的 1/3**：`quality` 0.79MP（旧 2:3 独立单视图 2.71MP，低 3.4×），`balanced` 仅 0.34MP。⚠️ **喂 H3 `ref_nodes` 时这算不算够用未实测**——H3 侧本来会把参考图重采样到采样尺寸，理论上够，但目前没有任何对照组（同角色：裁切单视图 vs 2:3 独立单视图，同 prompt / seed 各跑一条 r2v）。
2. **裁切可能带进旁格内容**：面板边界固定按 `floor(宽/3)` 均分，若三视图里侧面格的头发 / 衣袖越过 1/3 线，会出现在单视图右缘。自检里已加「左右边缘无相邻格残留」一项，但**没有自动检测**（靠人/模型看图）。
3. **单视图不能单独修**：三视图一格画坏（脚被切、背面画错）⇒ 单视图一起废，只能重出三视图再重裁。相比独立生成，这是**修复粒度变粗**的代价，换来的是身份确定性。

### 已试过但**未采纳**的另一条路（记录证据，避免重复试）

「单视图 → 补宽到 16:9（人物放左 1/3、其余纯灰）→ `image.image2image` 生成三视图」：实测可行（正面格几乎是原卡复刻，`quality` 档），但

- 侧面 / 背面两格是**新生成**的，会自创配饰（实测给角色加了金色发冠 / 步摇）；
- 产出物带白色分栏缝（prompt 里"格间留白"被模型理解成白边框）；
- 需要额外一个「补宽 / outpaint」能力（当前没有），链路更长。

⇒ 该路线只在「已有单视图、想补三视图」的场景有价值，暂不实现对外的工具。若要支持，落点是新增 `image.outpaint`（参考图 + 显式画布尺寸，先把参考图 contain 进目标画布再走 ReferenceLatent）。

### 影响面

技能文档与一个新增能力/工具；`image.text2image` / `image.image2image` 的清单与 runner 未改动（`image.crop` 是独立能力，未分档）。存量资产（2:3 单视图 + 16:9 三视图分别生成）**继续合法可用**，不强制迁移。

---

## ISSUE-003 · `canvas_approve` / `canvas_get_state` 工具返回「invalid output: not lossless JSON」，但写操作其实已生效

- **状态**：待实现（2026-11-18 运镜 skill M2 验证时发现）
- **位置**：`lib/index.js` 的 `canvas_approve` / `canvas_get_state` 工具返回体
- **发现于**：`camera-direction` M2 实测（会话 `session-165c580e-b1f4-4dc2-a76d-f9538c636266`）

### 现状取证

- 连续 5 次 `canvas_approve(target='assets'|'shotTable')` 均返回 `Error: tool "canvas_approve" returned invalid output: value is not lossless JSON`；
- 但 `canvas/<session>/project.json` 的 `approvals` **确实写入**了 `at/configRev/nodeIds/note`，后续生成也因此被放行；
- `canvas_get_state` 在**同一会话**稳定复现同一错误（空画布/新建项目时也报），说明不是 approvals 内容导致，而更像返回体里含 `undefined` 之类非 JSON 值（`lossless JSON` 校验直接拒绝）。
- 对照：`canvas_list_nodes` / `canvas_write_node` / `canvas_record_check` / `canvas_set_state` 均正常。

### 影响

1. 调用方无法从工具返回确认「批准成功没有」——本次只能靠直接读 `project.json` 验证；
2. 任何依赖 `canvas_get_state` 读 `reviewMode` / `shotGate` / `approvals` 的流程都会拿到错误，**逐镜自检门与批准门的可见性被削弱**；
3. 工具错误信息会误导模型重试或放弃（实际已经成功）。

### 待定方案

- 在工具返回前做一次 `JSON.parse(JSON.stringify(x))` 或剔除 `undefined` 字段；
- 给 `canvas_get_state` 的返回体加单测（空项目 / 有 approvals / 有 config 三种），断言 `JSON.stringify` 可往返；
- 若短期不修，至少在 `canvas_approve` 的错误文案里提示「写操作可能已生效，可用 `canvas_list_nodes` 复核」。

---

## ISSUE-004 · 配置门 R1（显式宽高必须等于画布比例）与「卡片不继承影片比例」互斥

- **状态**：**已解决（2026-11-18，方案 B）**——`configIssuesFor()` R1 增加卡片例外：`op === 'image'` 且带 `card_variant` / `character` 或 `width === height`（1:1 方形）时跳过画幅一致性检查；其余图片与全部视频仍要求等于画布比例。`scripts/smoke-config-gate.mjs` 补 3 项断言（角色卡 16:9 放行 / 1:1 放行 / 视频跨比例仍 deny）。
- **位置**：`lib/index.js` 的 `configIssuesFor()` R1（`画幅比例不一致：…` 分支）与 `scripts/smoke-config-gate.mjs` 的 R1 断言；对侧约束在 `skills/story-short-generator/SKILL.md` STEP 3、`references/asset-catalog.md`（三视图固定 16:9、道具卡 1:1）
- **发现于**：契约 v2 适配（核 `computeManifestSize` 六步与配置门交互时）

### 现状取证

- R1：`comfy_generate_image` / `comfy_render(capability='image.*')` 只要显式给 `width` + `height`，且比例与 `settings.aspectRatio` 偏差 > 1%，配置门直接 deny（`画幅比例不一致：请求 … ≠ 画布 …；去掉 width/height 让工具按配置推导`）；`configIssuesFor` 对 image op **没有卡片例外**。
- 卡片规格要求跨比例：角色卡三视图固定 **16:9**、道具卡 **1:1**（`story-short-generator` STEP 3 / `asset-catalog.md` §2）；连续短剧默认项目画幅 **9:16** ⇒ 在 9:16 项目里生成 16:9 三视图 / 1:1 道具卡**必被 R1 拦**。
- 契约 v2 的尺寸轴（`area` / `long_side` / `imageCanvas` / 档位默认面积）全部**跟随画布比例反解**，没有参数能在不给 `width`/`height` 的情况下要求 16:9 / 1:1 输出 ⇒ 现有工具面无法绕开 R1 得到合规卡片。
- 唯一「出路」是连续 deny 超过 `CONFIG_GATE_MAX_DENIES = 3` 后的降级放行（`configGateDenies` 计数在同一 agent 生命周期内累计），既污染审计，也与「不要原样重试」的纪律冲突。
- `scripts/smoke-config-gate.mjs` 把「9:16 配置下 16:9 的 image 请求 → deny」写成了断言，等于把该冲突固化成预期行为。

### 影响

1. **9:16 系列 / 竖屏项目建不出合规角色卡**：要么三视图退化成竖版三格（裁出的单视图也是竖的、比例错），要么吃降级放行；
2. 1:1 道具卡在任意非 1:1 项目里同样被拦；
3. 图片 v2「尺寸是独立轴」在卡片场景被门反向锁死——skills 只能写「显式宽高」这条正确路径，却跑不通。

### 待定方案（择一）

- **A（推荐，窄豁免）**：R1 只对 `op === 'video'` 生效。图片输出不是成片画幅（卡片 / 板 / 海报本就不继承影片比例），尺寸合理性交给清单 `native` 夹取 + skills 自检；视频仍保留「显式尺寸必须等于项目画幅」的护栏。
- **B（更窄）**：图片保留 R1，但放行「带卡片语义」的调用（`card_variant` / `character` 存在，或 `width === height` 允许 1:1 方形）；场景卡 / 氛围板继续要求等于画布比例。
- **C（不改代码）**：维持现状，skills 明确写「跨比例卡片会被门拦」以及按 deny 提示的处理方式，并在发布说明里告知用户——可用性最差。
- 无论选哪个，`scripts/smoke-config-gate.mjs` 的 image 断言与 `story-short-generator` 的卡片尺寸说明都要同步。

### 影响面

`lib/index.js`（`configIssuesFor`）、`scripts/smoke-config-gate.mjs`、`skills/story-short-generator`（STEP 3 / asset-catalog）、`skills/image-generate`（尺寸规则）、`USER-MANUAL.md`（配置门一节）。
