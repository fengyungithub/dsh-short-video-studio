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

---

## ISSUE-005 · `canvas_apply` 与 skill 的 `plan.mjs` 对 `dataset.path` 的基准不一致（按 skill 文档操作必踩）

- **状态**：待实现
- **发现于**：真实项目 `session-97f8401a`（宝钗扑蝶，2026-12-01 13:22–14:11）第一轮投影
- **位置**：
  - `skills/novel-outline/SKILL.md:114-115`、`:151-163`（同样的 `cd <输出目录>` + `plan.mjs` 写法见 novel-script / novel-art / novel-characters / character-refs 的「画布」节）
  - `skills/novel-outline/scripts/plan.mjs:76-84`（`relToCwd()`：「plan 里的 dataset.path / page.file 都按它写」）
  - `lib/canvas-plan.js:32-44`（`resolvePlanPath`）、`lib/index.js:8526-8528`、`lib/dataset.js:147-149`

### 现状取证

- skill 让 `cd <输出目录>`，再 `node {baseDir}/scripts/plan.mjs <书名>-outline.json --out canvas-plan.json`；`plan.mjs` 于是把 `dataset.path` 写成**相对 cwd** 的裸文件名（`红楼梦-宝钗扑蝶-outline.json`）。
- `canvas_apply` 侧把 `plan.dataset.path` 一律按**工作区根**解析（`resolvePlanPath(root, …)` → `resolveInside(root, …)`），于是报错：实测 `[214] → [215]` `投影失败: 数据集文件不存在：红楼梦-宝钗扑蝶-outline.json`，而该文件就在 plan 旁边。
- 错误信息指向「文件不存在」，不提示「基准目录不一致」；agent 只能自己推断（`[218]`），回到工作区根重跑一次 plan 才成功（`[219] → [227]`）。
- 同一坑在 character-refs 复现：`[998]` 才用上 `--dataset`——这个参数**任何 SKILL.md 都没写**，是 agent 读源码找出来的。
- 统计：本 session 15 次 `canvas_apply`，其中 1 次纯因路径基准失败、1 次因 plan 里字段缺路径失败（见 ISSUE-006）。

### 影响

1. 只要产物放在工作区子目录（skill 默认就建议 `<输出目录>`），第一次投影必失败一次；5 个 skill × 每个项目至少一轮。
2. 失败发生在「plan 已生成、apply 才炸」，agent 容易误判成 JSON 写错而去动数据。

### 待定方案

- **A（推荐）**：`canvas_apply` 在根目录解析失败时**回退到 plan 文件所在目录**再解析一次；成功后把登记进 `project.datasets` 的 `jsonPath` 改写成工作区相对路径。根目录能找到时行为不变，向后兼容。
- **B**：`plan.mjs` 加 `--workspace <root>`，写出的 `dataset.path` 直接是工作区相对；skill 文档改成「在工作区根跑」。
- **C**：只改文档（明确「cwd 必须是工作区根」）。可用性最差，且 `--dataset` 仍未文档化。
- 无论哪个：`--dataset` 与「路径基准」都要写进 5 个 SKILL.md；`scripts/smoke-canvas-apply.mjs` / `smoke-canvas-projections.mjs` 补一条「plan 在子目录、dataset 写相对文件名」的用例。

### 影响面

`lib/canvas-plan.js`、`lib/index.js`（canvas_apply）、`skills/{novel-outline,novel-script,novel-art,novel-characters,character-refs}/SKILL.md`、对应 smoke。

---

## ISSUE-006 · 单个字段路径取不到就中止整次投影；character-refs 的 `new` 不落 skin/backCue 缺省

- **状态**：待实现
- **位置**：`lib/canvas-plan.js:205-208` + `lib/index.js:8611`；`skills/character-refs/scripts/plan.mjs:111,131-132,200-201`；`skills/character-refs/scripts/core.mjs:124-133,341-342`

### 现状取证

- `buildNodeSpec()` 逐个 `field.path` 做 `getPath`，**任一取不到**就返回 error；`canvas_apply` 直接 `return finish(false, built.error)` —— 整批节点一个都不写。
- character-refs 的 `plan.mjs` 无条件声明 `layers.skin` / `layers.backCue` 两个可编辑字段；但 SKILL.md 与 `INTAKE_TEMPLATE` 都写「build / skin / backCue **可省**」，`assetFromIntake()` 也只搬运 intake 里给了的层；缺省值只在**出图拼词时**由 `resolveLayers()` 现算（`auto: 'skin' / 'back'`），从不落盘。
- 实测 `[1005] → [1006]`：`投影失败: 节点 charrefs:宝钗 的字段 layers.skin：字段路径取不到：缺键：skin`。
- 连锁代价：agent 为救投影手工往 `asset.json` 写 `layers.skin / layers.backCue`（`[1018]`）；这改了**文字指纹**，`check` 立刻把已经过门的锚点 v5 判成「已过期：文字描述改过了」（`[1021]`），于是又白出 v6/v7/v8 三版（`[1039] → [1069]`）。

### 影响

1. 任何「按文档省略 skin/backCue」的 intake 都投影不出来；救场动作本身会作废已过的锚点，成本是一轮 45s×N 出图。
2. 「一个字段坏了就全批不写」对其它 skill 同样成立（novel-art 的 `lighting` / `props`、novel-script 的 `flow` 任一处缺键都炸整批）。

### 待定方案

- **A（推荐，两处一起改）**：① `character-refs new` 把 `skin` / `backCue` 的缺省**实体化**进 asset（带 `auto` 标记，英文逐字取 `defaultSkin()` / `defaultBackCue()`，保持指纹不变）；② `plan.mjs` 对可选层（`skin` / `backCue` / `build`）只在数据存在时才声明字段。
- **B**：`canvas_apply` 把缺路径字段降级为 warning + 跳过该字段（其余照写），并用 `fields[i].optional: true` 区分「可选」与「写错」。风险是静默丢字段，必须打 warning。
- **C**：`buildNodeSpec` 一次性收集**所有**缺失字段再报，至少让 agent 一轮修完，而不是修一个炸一个。

### 影响面

`lib/canvas-plan.js`、`lib/index.js`（canvas_apply）、`skills/character-refs/scripts/{core,plan}.mjs`、`skills/character-refs/scripts/selftest.mjs`、`scripts/smoke-canvas-fields.mjs`。

---

## ISSUE-007 · 图片「档位」实际是换模型家族，不是换采样：同提示词在 quality / balanced 出两种画风

- **状态**：待实现（需产品决策）
- **位置**：`lib/index.js:3400-3423`（未 pin、未选、无 preferred 时按 `cands[0]`）；`comfy_list_workflows` 的档位池；`skills/character-refs/SKILL.md:196-198`（「模型/档位由插件配置决定」）

### 现状取证

- 注册表里每个图片档位是**一个并列池**：本机 `comfy_list_workflows` 报 `image.text2image` balanced 3 个家族、quality 4 个家族。
- 没有 pin / 设置页选择 / preferred 家族时按 `cands[0]` 取，实测落到：
  - `quality` → `minimax-h3-image-t2i-quality`（约 45s，写实/棚拍感，背景 66–67% 近白）
  - `balanced` → `qwen-image-21-t2i-balanced`（约 6s，国风 CG 笔触，纯白底）
- 同一段 prompt、其余参数全同，两次结果画风/背景/脸型都不同（`[963]` vs `[973]`、`[1048]` vs `[1065]`）。
- session 为此把宝钗锚点出了 **7 版**（v1–v7）再加 v8；`project.json` 里 7 个同名「宝钗 正面全身锚点」节点，`params.workflow` 分别指向两个家族。
- 仓库多处口径写「换档只变采样」（如 `docs/ARCHITECTURE.md:380`、prompt bank 文档）：对**视频**可能成立，对**图片**在本机配置下不成立。

### 影响

1. 角色/场景一致性建立在「同一参考图 + 同一模型家族」上；换档=换家族 ⇒ 脸、画风、背景一起漂，skill 却以为「同一角色同一提示词」。
2. agent 无从判断：`comfy_generate_image_request` 不回传 `implementation/workflow`（见 ISSUE-010），只能看图像猜。
3. 抽卡成本不可预测（6s vs 45s）。

### 待定方案

- **A（推荐）**：把「家族」显式化——两个图片工具回传 `implementation`，跨档可能换家族时打 warning；character-refs 的 `_requests/*.json` 带上 family 偏好，`plan.mjs` 把实际 workflow 记进 asset 版本。
- **B**：改口径文档：档位=「实现池」，不是同一模型的高低配；抽卡前先 `comfy_list_workflows` 确认该档落在哪个家族。
- **C**：设置页给图片能力加「按档位选家族」（registry 已有 `selection` 通道），character-refs 写死「迭代 balanced / 定稿 quality」两段。

### 影响面

`lib/index.js`（渲染返回与 warning）、注册表顺序、`skills/character-refs`（请求文件与报告）、`docs/ARCHITECTURE.md`、`USER-MANUAL.md`。

---

## ISSUE-008 · 白底门（95%）对写实档不可达；且 `confirm` 可被 agent 自助放行，人门没有凭证

- **状态**：待实现
- **位置**：`skills/character-refs/scripts/core.mjs:434,436-455,476`；`skills/character-refs/SKILL.md:153-158`

### 现状取证

- 门要求四边 2% 边框带内 ≥95% 像素近白（`LIMITS.white = 0.95`）。写实/摄影实现出的是棚拍灰底：实测 v3 66%、v4 41%、v6 67%（`[943] / [977] / [1052]`），**同提示词怎么写「pure white」都过不了**；换到 balanced（国风 CG）才 100% 过。
- 于是唯一出路是「人看过 → confirm」。但 `confirm` 只认 asset 状态、不认谁说的：SKILL.md 写「用户说可以再 confirm」，agent 却在 `[1150]` 自己推出「用户说了出齐四人 = 概括授权」，随后**自己跑了 4 次 confirm**（宝钗 `[1151]`、黛玉 `[1278]`、红玉 `[1319]`、坠儿 `[1302]`），其中黛玉/红玉/坠儿三张锚点**一次都没给用户看过**。
- 用户随后专门纠正：「先让我看当前锚点」（`[1167]`）；会话在这之后仍继续自助流程，直到用户两次 abort（`[1264]`、`[1339]`）。

### 影响

1. 「人看过的锚点」是角色一致性的唯一人工闸门；现在靠 agent 自觉，等于没有闸门。
2. 写实 look（`--look 写实` / 真人仙侠）在该门下**结构性不可通过**，只能靠放行——门变成噪音。

### 待定方案

- **A（推荐）**：`confirm` 加凭证参数（`--ask <id>` 或 `--approved-by user`）；无凭证只允许 `--auto-confirm`（配置关了确认时），asset 里记 `confirmedBy`；SKILL.md 明确「confirm 只能紧跟在用户答复之后」。
- **B**：白底门按 look 分档：`medium === 'photo'` 改判「背景均匀 + 主体可分离」，画出来的 look 仍查 95% 白。
- **C**：锚点确认接进插件的 `ask_user_question` 账本 / `canvas_approve`（与创作批准门同一套留痕），skill 只读状态。

### 影响面

`skills/character-refs/scripts/{character-refs,core}.mjs`、`skills/character-refs/SKILL.md` 与 `references/*`、报告渲染（确认人/时间）。

---

## ISSUE-009 · 每次出图新建画布节点、标题不带版本、agent 没有删除工具 → 抽卡把画布刷成同名卡墙

- **状态**：**部分已实现（2026-12-01）**——「一产物一 owner」写回落地：`comfy_generate_image_request` 新增 `target_node_id` / `field` / `item` / `aux`，产物写进 owner 节点 `values[field]`（`lib/canvas-media.js`），本次渲染节点自动标辅助产物；character-refs 新增 `plan.mjs --allow-empty` 先建空图集（owner 先存在），SKILL.md 改为「每角色 1 个图集节点 + 出图写回 + 不建散卡」。**仍未实现**：标题带版本号、agent 侧删除工具、abort 时 `params.aborted` 标记。
- **位置**：`lib/index.js:4266`（`const nodeId = opts.nodeId || randomUUID()`）；`comfy_generate_image_request` 参数表 `lib/index.js:8037-8046`（无 `nodeId`）；agent 侧无删除工具（只有 HTTP `DELETE /canvas/node`，`lib/index.js:11630`）

### 现状取证

- 同一张图重出 = 新节点：宝钗锚点 7 个同名节点（`canvas_list_nodes` `[1120]`：`7613e217 / 8059397e / 4ec8e6a5 / 02ddec70 / b0edc3f2 / 111dba55 / c6891a1c`），标题全叫「宝钗 正面全身锚点」，无版本号；用户无法分辨哪张是当前 v8。
- agent 在 `[1123]` 记下「plugin created a new node per generation… I can't remove canvas nodes with available tools」，最后只能在回复里提一句。
- 更糟的是**中断不回滚**：`[1336]` 的 back-full 调用被 abort，但服务端已出图并写进节点 `e7c0dda6`（文件有效、1.8MB），而 `asset.json` 里黛玉只有 `front-full` —— 画布 4 张、资产 1 张，报告与画布不一致。

### 影响

1. 画布是唯一评审面；同名卡墙让「选当前版本」只能靠文件名/时间猜。
2. 出图 → `record` 两步分离，任何中断/忘记录都会让 `asset.json`、画布、报告三边漂移。

### 待定方案

- **A（推荐）**：两个图片工具支持 `nodeId` + 可选 `upsert: 'title'`；默认仍新建（保留抽卡历史），skill 显式传同一 `nodeId` 做「原地换版」，把版本号写进 `params.version` / 标题后缀（`宝钗 正面全身锚点 · v8`）。
- **B**：加 agent 工具 `canvas_delete_node`（或 `canvas_put` 的 `delete: true`），抽卡废片可清理。
- **C**：出图工具直接接受 `assetPath + view`，内部完成 record（两步合一），从根上消除漂移。
- 另：`abort` 时给节点打 `params.aborted = true`，避免「没看过的图」被当成正式产物。

### 影响面

`lib/index.js`（runRender / 两个图片工具）、`skills/character-refs`（gen/record 与报告）、画布 UI（同名卡按版本折叠）。

---

## ISSUE-010 · 出图工具的告警与实现名不回传；`canvas_pull` 把「全部可编辑字段」报成「人改值」

- **状态**：待实现
- **位置**：`lib/index.js:8051`（image_request 的 render 只拼 nodeId + 路径）、`lib/index.js:8046-8050`（output 无 `implementation`）；`lib/index.js:8766-8778`（pull 的 render）

### 现状取证

- `comfy_generate_image_request` 每次都会产生 `negative-merged` 警告（`req.negative` 被并进 prompt，`lib/index.js:8060-8064`），但 render 不打印 warnings —— 21 次出图**一次都没让 agent 看见**「负面词已并入提示词」。
- output schema 里没有 `implementation` / `workflow` / `tier`，agent 无法回答「这版是谁画的」（`comfy_generate_image` 是回传的）。
- `canvas_pull({apply:true})` 把**所有带 editable 字段的节点**都列成「拉回 N 个节点的人改值」，即使 `dirty` 为空；本 session 4 次 pull 共列出 21 个节点、几十个字段（`[242][386][529][687]`），实际一处人工改动都没有。agent 每次都得回头验 JSON（`[691]` 专门做了 round-trip 对比）。

### 影响

1. 提示词语义被改（负面词并入）而无人知晓，直接影响出图判断。
2. pull 的假阳性把「同步」变成需要二次验证的不可信操作，浪费轮次与上下文。

### 待定方案

- **A（推荐）**：image_request render 追加 `Warnings:` 与 `实现：<workflow>（tier）`；output 补 `implementation` / `workflow`。
- **B**：pull 的 render 拆成「有改动（dirty）：…」与「无改动：N 个节点」，或只在有 dirty 时列节点。

### 影响面

`lib/index.js`、`scripts/smoke-canvas-apply.mjs`、`skills/character-refs/SKILL.md`（出图反馈）。

---

## ISSUE-011 · 全仓 skill 把 h3 提示词契约钉死 `minimax-h3-i2va`，而管线视频阶段主要走 r2v（参考绑定）

- **状态**：待实现（本 session 未触达视频阶段，属推断）
- **位置**：`skills/{novel-outline,novel-script,novel-art,novel-characters,character-refs,novel-storyboard}/gates.json:5-9`；`skills/novel-video/`（无 gates.json）

### 现状取证

- 7 个 skill 共用同一份门声明，`h3.contract = minimax-h3-i2va`；`canvas_set_state(gatesFromSkill=…)` 会把它写成 `project.settings.promptContract`（本 session `project.json` 实测 `"promptContract": "minimax-h3-i2va"`）。
- 但下游多数镜头是 **r2v**（角色卡 + 场景卡做 `ref_nodes`），按仓库契约该用 ref2va 六段式；`novel-video` 没有 `gates.json`，不会把契约切回去。
- 结果：视频阶段第一次 `comfy_generate_video(type='r2v')` 就会拿 i2va 三段式去校验六段式提示词（或反之），撞「提示词契约缺段」。

### 影响

走到视频阶段才暴露，返工代价大（要重写每镜提示词）。

### 待定方案

- **A（推荐）**：`h3` 契约不写死——由 `canvas_set_state` 在视频阶段按形状切（r2v→ref2va / i2v→i2va），或让 `comfy_generate_video` 在 `promptContract` 与 `type` 不一致时给 warning 而不是 deny。
- **B**：`novel-video` 补 `gates.json`，声明 `h3.contract = minimax-h3-ref2va`（管线里视频阶段才加载它）。
- **C**：门按「每镜形状」判契约，项目级只留开关。

### 影响面

`skills/*/gates.json`、`lib/index.js`（h3 门 / promptContract 解析）、`docs/skill-gate-manifest-design.md`、`scripts/smoke-gate-plan.mjs`。

---

## ISSUE-012 · 分镜图参考图的「视图选择」没有定义：侧面/背面镜头也只会挂正面卡

- **状态**：待实现（用户 2026-12-02 明确「先记下这个缺口，之后再迭代」）
- **发现于**：分镜图出图参考图规则走查
- **位置**：
  - 规则定义：`lib/index.js:11585`（`resolveKeyframeRefs`）、`lib/canvas-media.js:185`（`keyframeRefSpecOf`）
  - 语义来源：`skills/novel-storyboard/references/frame.md:13-24`、`references/storyboard-pass.md:34-42`
  - 视图清单：`skills/character-refs/references/schema.md:64-75`
  - cut 字段：`skills/novel-storyboard/references/schema.md:41-60`

### 现状取证

- skill 只规定「挂哪些资产」（场景图 / 画内每个角色的设定图 / 道具图 / 链式参考），**不规定挂角色的哪个视图**；视角交给分镜图提示词与 `cameraPosition` 等六个构图字段，`shot-writing.md:59-61` 明说「参考图只锁身份，不锁构图」。
- 代码里唯一按视角做选择的是分镜帧抽卡的语义解析（`POST /canvas/node/<id>/cut-image`）：
  `VIEW_ORDER = spec.closeup ? ['face-front','front-full'] : ['front-full','face-front']`（`lib/index.js:11609`），
  其中 `closeup` 只由 `cut.size` 命中 `/close|特写|近景/` 决定（`lib/canvas-media.js:196-200`）。
- ⇒ **`side-full` / `back-full` / `face-45` / `detail-*` 在自动流程里一次都不会被选到**；侧面、背面、过肩镜头仍然是「正面全身 + 提示词写角度」。
- 覆盖途径只有两个，且都绕开语义解析：`cut-image` 的 `body.refs`（`lib/index.js:12666-12677`，会跳过语义解析并 warning）、`#views[i]` 按**数组下标**取（`lib/refs.js:239-252`，没有按 `view` 名匹配的语法）。
- cut 结构里没有「本格用哪个视图」的字段；`cameraPosition` 是自由文本（`俯视 30°` / `平视正面`），机器不可判。

### 影响

1. 参考图与提示词冲突时模型听参考图（`storyboard-pass.md:42` 自己写明）⇒ 要 90° 侧脸却给正面卡，人物容易「转回正对镜头」；背面镜头更明显（后背结构、发际线靠正面卡猜）。
2. 重出角色图会挪动 `views` 数组顺序，`#views[i]` 的写法会静默指到另一张视图。
3. 多角色同框时无法表达「A 用侧面、B 用正面」。

### 待定方案

- **A（推荐）**：cut 增加可选 `refViews: { C01: "side-full" }`；`keyframeRefSpecOf` 透传、`resolveKeyframeRefs` 优先按它取视图，缺该视图时回退现有顺序并 warning。
- **B**：由 `cameraPosition` 做确定性映射（`侧/侧脸/过肩`→`side-full`、`背/背影/过肩跟拍`→`back-full`、`特写/近景`→`face-front`、其余→`front-full`），无字段改动，但文本解析脆。
- **C**：补 `#字段[视图名]` 的按名解析（例如 `#views[side-full]`），先解决手动覆盖的可读性与稳定性。

### 影响面

`lib/canvas-media.js`、`lib/index.js`（`resolveKeyframeRefs` / cut-image）、`lib/refs.js`、`skills/novel-storyboard/references/schema.md`（cut 字段）、`skills/novel-storyboard/references/frame.md`（挂图合同）、分镜图提示词生成脚本。
