# 场景卡创作空间松绑方案（blockout3d 链路）

> **状态**：**已实施**（2026-11-20，方案 A+D + §4.1 尺寸修复全部落地；编号从 4a 改为 **STEP 3.9**，理由见 §5 顶注）。验证：approval-gate smoke 42/42（新增 12 断言）、skill-dryrun 覆盖 STEP 3.9（40 步全过、`none` 豁免与措辞 deny 都经真门验证）、skill-check 0 blocker/major。
> **触发问题**：`storyboardMode='blockout3d'` 下场景卡从白模代表帧 i2i 派生，保证了与白模的几何一致性，但把场景卡的创作空间压死了——成片场景"死板、像给灰盒上色"。
> **本期结论**：先做 **方案 A（提示词契约）+ 方案 D（美术方向前置）**，只动 skill 文本；**方案 B（分区位多卡）/ C（几何锁转控制通道）留作下一期**，但本文记录了本期取证中发现的两个硬约束（§4），它们决定了 B/C 的做法。

---

## 1. 诊断：死板的四个来源

| # | 来源 | 证据 | 本期处置 |
|---|---|---|---|
| **P1** | **i2i 配方把改动范围限成 retexture**：`Change only the surface and light` + `Do not move, resize, add or remove any architectural element` + `Same camera angle, same proportions, same horizon`。三句叠起来，模型被授权做的事 = 换贴图 | [`blockout-3d` §7 L275-285](../skills/blockout-3d/SKILL.md) | **方案 A** |
| **P2** | **一张 staging 代表帧通吃全场 → 景别污染**：实测"广角 3/4 板把 MCU 镜拉宽"，于是补了反向规则"差两级以上 → 该镜不传场景卡" | [`blockout-3d` §7 L286-289](../skills/blockout-3d/SKILL.md)、[SSG L384](../skills/story-short-generator/SKILL.md) | 本期只**显式化风险**，解法是 **B** |
| **P3** | **几何被放在错误的层**。skill 自己写了"白模是几何投影，场景卡是美术投影"，但实践中卡同时充当几何证据 + 美术圣经 ⇒ 两个职责拉扯，只能取最保守解（照灰盒描） | [`blockout-3d` §7 L274](../skills/blockout-3d/SKILL.md) | 本期靠 A 措辞缓解，根治靠 **C** |
| **P4** | **制度性来源**：卡一进 `approvals.assets`，改卡 = 批准作废 + 连锁重渲。于是"出保守的卡"在流程上局部最优，"出有想法的卡"是风险 | [lib/index.js L3905-3912](../lib/index.js)、[SSG L386](../skills/story-short-generator/SKILL.md) | **方案 D**（自由前置到批准之前） |

### 1.1 为什么"只放措辞"就够治 P1（而不是必须换机制）

本期取证确认了**几何权威本来就不在场景卡身上**：

- `ref_videos`（白模视频）已是既有能力，且只在 `type=r2v` 生效；契约明确"**prompt 里用 `<Video 1>` 声明并写 Reference lock，否则参考可能被忽略**"——说明几何锁应当由 `<Video 1>` 承担。
- skill 已把生成侧分工写死：`<Video 1>` = blocking / 机位 / 运镜**权威**；`<Picture N>` = **表面 / 光色参考**。
- 地理门（`geographyGate`）已在结构层校验墙位字段与地标可见清单。
- `spaceGate` 已做跨镜首末帧空间对账。

⇒ **场景卡在几何上是冗余的**。它被要求"不许改建筑"是防御性的重复锁定，而不是唯一的锁。P1 可以安全松口。
⚠ 前提：**只在同时传了该镜白模视频（`ref_videos`）时才松**；纯 t2i（L1 路线）仍锁死建筑——这条要写进配方，不能全局放松。

---

## 2. 分层：把一张卡拆成四层可变性

现在卡把四层焊在一起，所以只能整体锁死。改进 = 按可变性分层，各归各位：

| 层 | 内容 | 权威来源 | 可变性 | 卡内怎么写 |
|---|---|---|---|---|
| **G 几何** | 墙/开口/地标位置、地面层级 | 地理卡蓝图 → 白模 `ref_videos` + `geographyGate` | **硬锁** | 正面陈述清单（保留现有句式） |
| **S 身份地标** | 跨镜必须是同一物的 landmark | master 卡可见清单 + 镜头表 `固定地标` | **锁位置，开放外观** | "在哪 / 多大 / 朝向"固定；"什么材质什么色"开放 |
| **M 美术** | 表面 / 材质 / 色彩 / 光 / 氛围 | 风格锁 A + C + 用户选定的方向 | **半可变**（选定后全片一致） | 卡的本体职责 |
| **C 陈设与生命感** | 家具杂物、植被、磨损、天气痕迹、生活痕迹、时间 | 无 | **完全自由** | 明确授权模型自行补充 |

**目标产出**：卡 = 一张有构图、有光线、有叙事温度、有美术主张的**环境剧照**，同时几何仍可被白模与门核对。

---

## 3. 方案 A：i2i 配方 v2（改写 `blockout-3d` §7）

### 3.1 四条改写原则（依据现有实测）

1. **负面禁令 → 正面锁定清单**。现有配方把 G/S 禁令放前、M/C 授权放后，模型按"少动为安全"解读。改为**逐条正面列出必须原样保留的建筑构件**，其余一切默认开放。
2. **授权写成正向任务，并带最低数量**。M/C 不能只写"你可以改"，要写成必须交付的东西（≥3 个具体材质及其纹理 / ≥3 个光源 / ≥4 件陈设或生活痕迹）。抽卡经验里"泛泛的许可"不产出内容，"具体到可数"才产出。
3. **"灰盒外观"必须在负面清单里点名**。这是"像给灰盒上色"的直接来源——i2i 参考的色调是最强的低频先验。现有配方已写 `Do NOT copy the flat grey shading or the sky-blue background`，但它埋在末尾且只否定不替代 ⇒ 补**正向替代方案**（明确主光色温、明确材质层）。
4. **保留已验证的资产—设定一致性纪律**：不许用 prompt 否定卡里已有的内容（实测会产生**镜头内形变**，比原问题更贵）。所以松绑只在**出卡时**发生；出卡后镜头 prompt 仍服从卡。

### 3.2 配方 v2 草案

```text
Source: a grey 3D blockout still of <场景> (<主景别>, camera <cam-staging>).
Task: art-direct this into a <风格> environment plate for <本片>.

HARD LOCK (geometry & identity — keep exactly as laid out):
- <墙 A> on the <左/右> of frame, <窗 B> at <位置>, occupying ~<n>% of the frame height
- <台阶 / 矮墙 /  landmark C> at <位置>; same camera height, same lens, same horizon line
- Floor levels and their order: <...>
These facts are verified against the 3D set; do not relocate, resize, add or remove any
architectural element or opening.

ART DIRECTION (this is the job — decide it, do not average it):
- Surface: at least 3 named materials with their texture and wear
  (e.g. <wet bluestone>, <oxidised brass>, <cracked plaster over brick>).
- Light: at least 3 sources with direction, colour temperature and hardness
  (e.g. <key: low winter sun from the window, 3200K, hard>, <fill: bounce from the floor>,
  <practical: a wall lamp, 2700K>).
- Furnishings & life: add 4–8 props that explain who lives/works here and what time it is
  (<chipped cup on the sill>, <a folded blanket>, <scattered papers>). Props must not
  occlude the HARD LOCK items.
- Atmosphere & palette: <time of day>, <weather>, <air>, a colour script with one dominant
  and one accent hue. Mood: <one sentence>.

Do NOT copy the blockout's flat grey shading or sky-blue background — replace them entirely
with the materials and lighting above.
No people, no figures, no silhouettes, no hands. No text, no watermark, no border, single image.
```

`<...>` 处由片型 skill 从地理卡蓝图与选定方向填入。

### 3.3 自检同步改动（SSG STEP 4 自检点 2）

新增一项，防止"松绑 = 模型偷懒交白卷"：

- **4. 美术交付完整度**：卡内是否出现 ≥3 种可辨材质、≥3 个光源方向/色温差异、≥4 件陈设或生活痕迹？任一不足 = 模型只做了 retexture ⇒ 同 seed 强化「ART DIRECTION」段措辞重出，**不许直接进锁定选项卡**。

⚠ **必须写死这条**：实测存在"自检通过但内容单薄"的失败模式（`guofeng-xianxia` v1 场景卡因 bloom 三重过曝、轮廓糊掉而"合格但难看"）。没有量化底线，自检会退化为橡皮章。

---

## 4. 本期取证的两个硬约束（会改变 B/C 的做法，必须先记下来）

### 4.1 `image.image2image` 是 `policy=follow-input` —— 卡尺寸被代表帧钳制

`comfy_list_workflows` 实测：

| 能力 | 档位 | 尺寸行为 | 参考图预算 |
|---|---|---|---|
| `image.text2image` | fast / balanced / quality | 0.59 / 1.03 / 2.36 MP（原生 0.59–4.19 MP） | — |
| `image.image2image` | fast / balanced / quality | **跟随参考图**（3/2/3 个并列实现） | 500k / 1M / 2M px |

推论三条：

1. **方向卡不能走 i2i**：i2i 的构图天然贴着参考图走，实测结论也是"压不住，源图才是决定因素"（实验 2）。⇒ STEP 3.9 的美术方向卡**必须走 t2i**（只有几何事实，自由构图、自由光），定稿卡才走 i2i（从代表帧派生）。这条既是"松绑"的机制根据，也是本期方案能成立的原因。
2. **卡的实际分辨率 = 代表帧的分辨率**：`area` / `long_side` / `imageCanvas` 在 i2i 下被忽略并 warning。代表帧若渲成 1344×768（1.03 MP），卡就只有 1 MP 级，`quality` 图片档对卡**不生效**。
   ⇒ 顺带解掉一半 P2：**staging 相机应直接按本场主景别的目标面积渲**（如 9:16 按 2.36 MP），卡自然到定稿档。
3. **`ref_nodes` 的 fast 档参考预算只有 500k px**：多张参考图共享预算 ⇒ 卡出得再大，fast 镜进模型前仍可能被降采样。这条影响 fast 档自检预期，与本期方案无冲突，记录备查。

### 4.2 链式续接的 latent 链要求"同采样尺寸" → C 路线（ControlNet）接不进现有续接链

若走 C（几何锁转移到 depth 控制通道），实现必然是一个新的视频实现。但：

- `continuity_from` 的硬约束是"**一条链内采样尺寸必须一致（= 采样器实际跑的尺寸，不是交付尺寸）**"；
- `video.reference2video` 的 quality 档有独立的 `minimax-h3-ref2v-hires` 家族（两阶段 ⇒ 采样尺寸 ≠ 交付尺寸）。

⇒ **C 路线若做成"带自己采样网格的实现"，会整条断掉续接链**（不是性能问题，是机制不兼容）。C 要落地，只有两条路：① 采样尺寸与现有 balanced/quality 实现对齐；② 接受控制镜一律"起链"、放弃续接。**这是本期把 C 推到下一期的真实理由**，不是优先级问题。

---

## 5. 方案 D：美术方向前置（已落地为 SSG **STEP 3.9**）

> 实施说明：编号用 3.9 而非 4a——它与 STEP 3.8 同属「场景卡之前」的前置步，且 dryrun 的 coverage 检查按 `STEP x` 编号匹配；触发条件是「本项目将新建场景卡」，库内全命中复用时不跑。

### 5.1 步骤

**3.9-1 先出方向卡（t2i）** — 每个物理场景 **4 张**，同一套几何事实（建筑事实写成"必须包含 X、Y 在 Z 位置"的正面清单），**自由构图 + 自由光 + 自由美术**。差异落在两个轴上：
- 光态 × 时段（日/夜、晴/雨）× 主色温
- 美术基调（简素 / 丰富陈设 / 风格化强调）
4 张应覆盖 2 个轴的不同组合，不要 4 张同质。

**3.9-2 对比板 + 选项卡（人工门）** — 4 张并排上画布，选项：选 A / 选 B / 选 C / 选 D / **混合（写清取哪个方向的光、哪个方向的陈设，再跑一轮方向卡）** / 都不满意（回 STEP 0 重看风格锁）。
这是本步**唯一**真正需要用户做美术判断的地方。

**3.9-3 定稿派生** — 选定方向的美术语言 + 代表帧几何 → 走 §3.2 配方 v2 i2i 出正式场景卡 → §3.3 自检（实施后为自检第 3 项「美术交付完整度」）→ 锁定选项卡 → `canvas_approve(target='assets')`。
方向卡保留在画布（它记录"为什么这么拍"），但**不进批准账本、不入库**。

### 5.2 ⚠ 命名必须避开资产卡识别（本期取证）

`assetKindOf()` 按 title+group 正则识别资产卡，**其中含 `environment`**（[lib/index.js L6290-6300](../lib/index.js)）。实测结果：

| 标题 / 分组 | 被识别为场景卡？ |
|---|---|
| `S01 美术方向 · 夜雨巷` / `场景美术方向 A` / `scene art direction A` / `环境氛围板` / `mood board 夜雨巷` | ❌ 否（安全） |
| **`environment 氛围板`** | ✅ **是**（会进批准账本） |
| 标题干净但 **group = `scene cards`** | ✅ **是**（会进批准账本） |

⇒ 方向卡的标题与分组**不得含** `environment` / `scene card` / `场景卡`，分组另起（建议 `scene art direction`）。
否则每张方向卡都成为待批资产，触发"上一张场景卡还没人工锁定"的逐张 deny（`imageApprovalIssues` 对同 kind 未批卡逐一拦），流程会退化成"问 5 次"。

**更好的做法（代码侧，约 1 个参数）**：给 `comfy_generate_image` 加 `asset_kind` 入参（`''` / `'art-direction'` = 非契约产物）。`assetKindOf()` 已经优先读 `params.assetKind` 并在建节点时回写（[L3907-3908](../lib/index.js)），所以只需允许显式传入，无需改正则。
⚠ 注意"靠命名躲门"是脆弱契约（改一次措辞就破），且**靠命名躲过批准 = 绕过人工确认**；要么加参数，要么就老实逐张批准——不能既躲门又声称有批准。

### 5.3 成本（关键：方向卡很便宜，贵的是下游重渲）

| 项 | 档 | 单价 | 每场 | 9:16 短剧（≈6 场） |
|---|---|---|---|---|
| 方向卡 ×4 | `fast` t2i（0.59 MP） | ~4 s | ~16 s | ~1.6 min |
| 对比 + 选择 | — | 人工 | 1 次 | 1 次 |
| 定稿卡 i2i | `balanced`（跟随参考图） | ~8 s | ~8 s | ~0.8 min |
| **合计** | | | **~24 s** | **~2.4 min** |

对照代价：`video.reference2video` balanced ~166 s / quality ~397 s **每镜**，外加镜头表批准、分镜批准失效。
⇒ **每场花 24 秒买一次真美术决策，是这条链上回报率最高的选择。**

⚠ `fast` 方向卡不得当定稿（既有纪律：抽卡降档的产物锁定前必须重出定稿）。方向卡本就不锁定，不冲突；但要在 3.9-3 写明"定稿用 STEP 0 图片档"。

### 5.4 风格锁一致性

方向卡是场景类产物：带**锁 A + 锁 C**、不带锁 B（B 的角色/表演词会把人物拉进空场景，多套风格已实测复现）。自由发生在锁之内——否则 4 张方向卡会退化成"4 种画风"，选择变成换风格。
若用户想要的是"换风格"，那是 STEP 0 的决定（换风格 = 破坏性操作），不是 3.9 的职责。

---

## 6. 留待下一期

| 方案 | 内容 | 卡在哪 |
|---|---|---|
| **B** | 分区位 staging：set 阶段加 2–3 个 `cam-staging-<zone>`，每区一张代表帧 → 一张卡 | 需改 `blockout-3d` 的 staging 相机契约 + §6 产物字段（每张代表帧带 `zone`）+ SSG 3.8/4 的绑定按分区选卡。P2 的根治法；本期先用 §4.1 第 2 条（按主景别渲代表帧）减一半 |
| **C** | 几何锁转 depth 控制通道，场景卡退出几何职责 | ① §4.2 的续接链尺寸冲突；② 需新 capability（清单 + 节点，非"装个模型就自动进流程"）；③ 本机显存约 10 GB 空闲。价值最高、代价最实。**动手前先定一条可测判据**：地标位置偏差量（`blockout:inspect` 地标投影 ↔ 成片抽帧标注点）——实测 0.6 档曾出现"角色中段才出现 + 副本"，说明代价真实存在，没有判据不能上主路径 |

---

## 7. 改动清单

| 文件 | 改动 | 性质 |
|---|---|---|
| `skills/blockout-3d/SKILL.md` §7 | ✅ 已替换为配方 v2；新增"几何权威不在卡上，仅在传了白模时放松，L1 无白模仍锁建筑"前提 | 文本 |
| 同上 §7 | 新增一行：staging 代表帧按本场主景别的**目标面积**渲（§4.1 第 2 条） | 文本 |
| `skills/story-short-generator/SKILL.md` | ✅ 已新增 **STEP 3.9**（§5.1 的落地，含委托模式 G-A 合并规则）；STEP 4 自检新增第 3 项「美术交付完整度」（§3.3）；分组 `scene art direction` 进 groupOrder（十一个分组，production/runbook/single-film-mode/USER-MANUAL 同步） | 文本 |
| `skills/story-short-generator/references/asset-catalog.md` §3 | 补"方向卡"条目：非契约产物、不入库、不批准、命名规则 | 文本 |
| `docs/blockout3d-first-path-design.md` L1/L2/L3 表 | 加一行注：L2 已落地，创作空间问题走本文方案 | 文本 |
| `lib/index.js` | ✅ 已落地 `asset_kind` 入参（§5.2 方案 b）：两工具 schema + runRender 记账 + `declaredAssetKindOf` 节点继承 + `assetKindOf` 对 `none` 不回退正则；`smoke-approval-gate` +12 断言、dryrun fixture 扩到 40 步（含"漏声明+措辞像卡 → deny"反向护栏） | 代码 |

---

## 8. 三个决定（已拍板，2026-11-20）

1. **方向卡张数：4**（光态 × 美术浓度两轴组合；已写入 STEP 3.9）。
2. **混合轮上限 1**（真实用户常要"A 的光 + C 的陈设"；上限防无界抽卡；已写入）。
3. **加 `asset_kind` 入参**（代码侧已落地：lib/index.js 工具 schema ×2 + runRender 记账 + `declaredAssetKindOf` 继承 + 回写不翻转；`none` = 非契约产物）。命名禁令保留为**第二道保险**（§5.2 措辞表继续有效，防漏传声明）。

## 9. 验证计划（本期）

1. 同一场（已有代表帧）跑一次 3.9：4 张 t2i 方向卡 → 选定 → 配方 v2 出定稿卡。
2. 用**改造前**的卡与**改造后**的卡，各渲同一镜（同 seed / 同 prompt / 同 `ref_videos`），做三格对照。
3. 核对项：
   - **几何守住没有**：地标位置与蓝图逐项对账（`spaceGate` 的首末帧对账 + 人工看 2–3 个关键地标）；
   - **美术放开多少**：§3.3 第 4 项的数量底线（材质/光源/陈设计数）；
   - **景别有没被卡拖走**：MCU 镜与卡的景别距离，验证 §4.1 第 2 条的效果；
   - **是否出现新失败**：红线泄漏 / 人物副本 / 材质被参考图污染。
4. 通过判据（写成可判的形态）：地标位置 0 处偏移，且卡内材质 ≥3 / 光源 ≥3 / 陈设 ≥4，且镜间地标仍可读。

---

## 10. 参考（本文全部结论的取证处）

- [`skills/blockout-3d/SKILL.md`](../skills/blockout-3d/SKILL.md) §6 产物契约 / §7 与场景卡、生成的关系（L274-291）
- [`skills/story-short-generator/SKILL.md`](../skills/story-short-generator/SKILL.md) STEP 3.8（L332-358）、STEP 4（L360-388）
- [`docs/spatial-consistency-research.md`](spatial-consistency-research.md) §3.2.4-3.2.8、§8（控制通道、depth > canny、0.6–0.8、不叠场景卡、显存）
- [`docs/agent-previs-director-plan.md`](agent-previs-director-plan.md) 结论 5 / 第 10 条
- [`docs/blockout3d-first-path-design.md`](blockout3d-first-path-design.md) L1/L2/L3（L685-692）
- [`lib/index.js`](../lib/index.js) `assetKindOf`（L6290）、`imageApprovalIssues`（L6399-6437）、批准回写（L3905-3912）
- `comfy_list_workflows` 实测（2026-11-20）：`image.image2image` 三档均"跟参考图"；fast/balanced/quality 参考预算 500k/1M/2M px；`video.*` 各档实现与耗时
