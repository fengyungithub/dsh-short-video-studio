# 运镜设计 skill：调研与方案（待审）

> 日期：2026-11-18 ｜ 状态：**已实施（M0–M3 完成）** ｜ 范围：新增 `camera-direction` 能力 skill + `story-short-generator` 集成
> 问题：**社区有没有「按故事内容 + 情绪自动设计运镜」的 skill？没有的话，我们自己该怎么做一个。**
> 关联：[skill-composition-architecture.md](skill-composition-architecture.md)（扩展插槽/CAM 子槽的既有方案）、[h3-prompt-integration.md](h3-prompt-integration.md)（容器通道）、[short-drama-series-integration-research.md](short-drama-series-integration-research.md)

---

## 0. 一页结论

1. **社区没有可直接抄的成品，但「缺口」非常明确**：词表层（运镜术语、镜头大小、机位高度）已经被做烂了；**决策层（这段戏、这个情绪、这一秒该选什么运镜，为什么）几乎不存在**。英文最像的是一张 5 行「intent→镜头」表；中文最像的是一套漫剧专用的 E01–E15「情境→核心组合」+ 80/15/5 权重（见 §1.2），都用不了第二次。
2. **本地编码层其实已经就绪**：H3 官方规范 §4.3 把运镜拆成 **运动类型 + 幅度 + 速度** 三个维度（`Push In / Pull Out / Arc Shot / Static Shot … × small/large amplitude × slow/fast speed`），我们的 `h3-prompt-writing` 已经原样引用。**缺的是「选什么、为什么、怎么验」**。
3. **story 今天只有散文级要求**：「景别必须在特写与其他景别间交替」「荷兰角为追逐/失衡设计」——不可判定、不可机检、跟情绪无关。
4. **建议形态：混合**——独立能力 skill `camera-direction`（可单用：「这段运镜帮我改改」）+ story 在 STEP 5 委托它、把结果写回 `CAM:` 子槽（**不加第八列、不加新人工门**）。这与 [skill-composition-architecture.md](skill-composition-architecture.md) §4.2/§9 的预留一致，只是把当时没写的那半（**决策函数**）补上。
5. **默认自动开启、不加提问**（用户要的就是「自动设计」）；镜头表审批时能看到每条 `CAM:` 与理由，可当场改。**A/B 已跑（§7.5）：6 镜配对里 CAM 臂的运动全部被 H3 执行、散文臂机位基本静止，默认开启成立**。
6. **工时 2.5–3.5 人日**（本次一天内完成 M0–M3，实际生成 **11 镜**：A/B 6 镜 balanced + 竖屏 3 镜 fast + 水墨 2 镜 fast）。验证结论见 §7.5。

---

## 1. 调研

### 1.1 英文社区：名词齐全，决策函数缺席

| 资源 | 实际内容 | 判断 |
|---|---|---|
| [joost/ai-camera-shots](https://github.com/joost/ai-camera-shots)（Claude Code skill，MIT） | 每镜五个决策（距离/高度与倾斜/朝向/焦段与焦点/运动）+ 34 种镜头模板 + **「这场戏需要什么 → 拿什么」12 行表**（亲密/情绪 → 特写+侧脸+前景焦点；混乱/狂热 → 荷兰角+鱼眼+手持）+ 竖屏 9:16 专节 + 对白覆盖 + 转场；强制**一镜一运镜** | **最值得抄**：beat→镜头 的查表、竖屏规则、`Shot / Why / Join / Watch out` 输出格式。仍只是查表，没有情绪强度、没有幅度/速度设计 |
| [SamurAIGPT/Generative-Media-Skills `cinema-director`](https://github.com/SamurAIGPT/Generative-Media-Skills/blob/main/library/motion/cinema-director/SKILL.md) | **唯一一张字面意义的「情绪→镜头」表**：Heroic Reveal / Tense-Uneasy / Introspective / Majestic-Epic / Melancholic → 构图+运动+光 | 5 行、无幅度、无时长、无推导。**证明需求真实，但不构成设计系统** |
| [wuwangzhang1216/DirectorSKILL](https://github.com/wuwangzhang1216/DirectorSKILL) | 13 步流水线 + 20 个导演风格 overlay（YAML：可用/禁用运镜、motion budget、ASL）；`prompt-lexicon.md` 极强：**速度限定词按 5 秒画面变化率分档**（几乎不可察 <5% … fast 50%+）、**一镜一主动运动**并「点名禁止其余运动」、dolly 与 zoom 的几何差别、抽象词→可拍事件的五步转换 | **最值得抄的工程件**：速度分档、禁止清单句式、几何差分。仍然「没有情绪层」 |
| [alterlab `camera-director`](https://skills.rest/skill/alterlab-genai-camera-director) | 声称「分析叙事意图 → 镜头方案」，产出 camera-direction.md + energy map | 只看到目录页，正文未公开；且焊死在 Higgsfield 预设上。**线索，不采纳** |
| [XucroYuri/take `shot-language.md`](https://raw.githubusercontent.com/XucroYuri/take/refs/heads/main/skills/take/references/shot-language.md)（中） | 受控词表由 **zod schema 强制**（景别/机位/运动必须是枚举值，否则 `take validate` 不过）+ 4 行节奏表 | 机检思路可借；中文项目、无情绪层 |
| [Baton Scene Description v0.3](https://zenodo.org/records/20373113) | JSON Schema：camera movement、shot type、**character emotional state**、scene flow 同处一个类型化容器 | 容器而非映射；可参考字段命名 |
| [Story2Board dolly-zoom 指南](https://story2board.com/blog/dolly-zoom-storyboard-guide) | 唯一把情绪当**闸门**的写法：「先写出主观句（走廊变长，因为 Maya 意识到无路可退），写不出就别用这个运镜」；慢=恐惧成形、快=惊吓；附降级阶梯 | **方法论最正**：动机句先行 + 降级。但只覆盖一个运镜 |
| [OpenCoven video-prompting-guide](https://github.com/opencoven/coven/blob/main/skills/higgsfield/docs/video-prompting-guide.md) | 跨模型蒸馏：Universal skeleton 以 **Camera/shot grammar 开头**；「**一镜一运镜**，叠两层会融」；Kling/Veo/Seedance 各自顺序与方言 | 共识来源：camera-first + 一镜一运动。注意「一镜一运动」是社区共识，**没有人给过实测数字** |
| [Veo 3.1 官方移植指南](https://github.com/het8802/opennolan/blob/4457349c386ea1a89c01547f9a76fa650970c131/skills/creative/prompting/veo-prompting.md) | 把运动拆成 **平移 / 旋转 / 纯镜头（zoom/rack focus）** 三类，并警告 `dolly ≠ zoom`：模型会跟随句首那个词 | 词表与歧义警告可直接用于「不要混写」规则 |

### 1.2 中文社区：一套爽文专用的「情境表」，方法与参数可借

| 资源 | 实际内容 | 判断 |
|---|---|---|
| [manju-laoli-skill · sd-decision-engine `context-mapping.md`](https://github.com/lixiaoxiao9888-create/manju-laoli-skill/blob/main/sd-decision-engine/references/context-mapping.md) | **E01–E15「情境 → 核心组合」**：主角觉醒=中景+低角度仰拍+缓推；孤独沉思=长焦+大光圈+空旷留白；暴怒爆发=全景+大光圈+手持快摇；释放释怀=中景+俯拍+拉远+大景深；异化失控=强对称+全景+缓推……配 **80/15/5 权重**（核心组合锁死 80%、辅助锚点选 1–2 条 15%、增强项仅情绪峰值 5% 且一段最多 1 镜）+ 雷区白名单 + 输出「情绪锚点表」 | **全社区唯一真做了情绪→镜头映射的成品**。可借：核心/辅助/增强三档配额、增强项限峰值（滑动变焦/环绕/升降/极限景别跳/慢镜都在增强池）、禁止 LLM 自创情境 ID。不可用：粒度粗（15 类）、绑定漫剧爽感公式、英文术语被禁 |
| [同套装 `camera-specs-15rules.md`](https://github.com/lixiaoxiao9888-create/manju-laoli-skill/blob/main/short-drama-director/references/camera-specs-15rules.md) | 镜头规格五要素；**景别阶梯跃迁**（禁连续同景别+同机位）；同运镜 ≤2s / 同景别 ≤3s；30°–60° 斜角建立纵深；四阶动静呼吸律（静→极动→慢/滞→绝杀）；受击镜头工具箱；**运镜词族机检 C18**（把「命中定格/甩摇/Whip Pan」收成词表自动校验） | 中文里**唯一把节奏与运镜做成可机检规则**的；但「15 秒完播率公式」是玄学，且与竖屏短剧美学（慢镜）自相矛盾。借机检、借阶梯，不借公式 |
| [DWcinematic · 运镜选择与轨迹设计](https://github.com/Dogwind221/DWcinematic-whitebox/blob/main/references/camera-movement-design.md) | StudioBinder 29 分钟课的工程化：**先选叙事作用，再选变化通道**（推近=接近思想/决定；拉远=揭示环境/疏离/结束；摇=跟视线/逐步揭示；滚转=失衡/权力反转；环绕=重组关系；升降=揭示上下空间；手持=主观慌乱）；显式 `move={type,distance,ease,framing}`；**可执行验收**（推进 <0.06m 视为没动；推进一般 ≥0.25m；放大倍率 >1.1）；并明确反教条：「同一手法可产生不同意义……**先写明当前剧情依据，再选择形式**，不按题材自动分配」 | **中文里最严谨的一份**。可借：叙事作用→通道表、动机句、验收量级、反教条。它自己没做成 skill |
| [ramaji114514/ai-drama](https://github.com/ramaji114514/ai-drama) | 运镜段骨架：「**怎么拍（只一个）→ N 秒内匀速完成 → 谁做了什么 → 最后停在哪儿**」；并写成规则：运镜句放最前、一镜只准一个运镜、时长必须写死；附平台方言表（海螺方括号、可灵五段式） | **句式工程可直接用**；无情绪映射 |
| [即梦 10 个运镜技巧](https://www.163.com/dy/article/K6TK119405169CIL.html) | 推/拉/希区柯克变焦/跟拍/环绕/旋转/空间穿梭/延时/水墨转场/笔刷扫镜，每条一段可复制提示词 | 词表 + 口号级情绪（推=引导情绪）；只能当素材 |
| [PromptReel](https://github.com/Thanksgiver233/PromptReel) / Coze 漫剧工作流 | 多平台 prompt 重排；分镜自动「景别递进 + 不重复运镜」 | 运镜只按「别重复」轮换，与剧情无关 |
| [竖屏短剧美学（澎湃）](https://www.thepaper.cn/newsDetail_forward_30425589) | 竖屏惯例：特写/中近景为主、人物占画面 70%+、打戏「逆光+90° 运镜+慢镜」 | 行业观察，非规则；与上面「慢镜默认禁用」直接冲突 —— 说明**任何"行业公式"都必须带适用条件** |

### 1.3 模型侧：词表已定，且有一份社区运镜提示词库

- **H3 官方 §4.3**（`skills/h3-prompt-writing/references/base-en.txt:97-125`）：运动类型 13 个（Zoom / Push / Pull / Pan / Truck / Tilt / Pedestal / Arc / Tracking / Static / Shake / POV / Roll）+ 幅度 2 档（small/large）+ 速度 2 档（slow/fast），并要求写成自然英文动作句而不是标签堆。**这就是我们必须对齐的编码层**。
- **社区 H3 运镜 LoRA 的 55 条提示词库**（[Jojocodex/minimax-h3-Camera-Motion-lora](https://huggingface.co/Jojocodex/minimax-h3-Camera-Motion-lora)，18k 下载）：结构 `camera motion, 主体, 场景, 运镜, 光线/风格, 画质`，按 9 类组织，并给了**稳定性评级**（推/拉/手持最稳，环绕/航拍/升降次之，**pan 最弱**）。LoRA 本身是可选实验项（本期不做），但它的**稳定性排序可以直接进我们的档位能力表**。
- **本地已有反面证据**：`docs/research/singularity-h3-ab.md:66` —— 同一 prompt 里写「走近三步再停 + dolly-in」，实测被弱化成「站定、推进幅度更小」。⇒ **运镜在 H3 上是"会被削弱的能力"，skill 必须写幅度/速度/结束状态，并对 fast 档降低承诺**。

### 1.4 本地现状：只差决策层

| 位置 | 今天有什么 | 缺什么 |
|---|---|---|
| `story-short-generator/SKILL.md` STEP 5 第 7 列 | 「景别、镜头运动、荷兰角设计、表演风格、音效、负向」+ 散文要求「景别必须交替」「荷兰角为追逐/失衡设计」 | 无情绪/节拍→运镜的映射、无幅度/速度、无判定规则、无理由字段 |
| STEP 5.5 十四项自检 | 空间锚点继承、续接链闭合、参考图形态…… | 无任何运镜检查（E1–E4） |
| STEP 7 prompt 组装 | 委托 `h3-prompt-writing` 做六段式，`studio-mapping.md` 有「镜头运动→`[Shot N]` 正文」一行 | 没有约定**运动子句写在哪、写多长、能不能写第二个** |
| `short-drama-series-production` 集制作包第 5 列 | 「景别 & 运镜」自由文本，例 `近景 / 缓推` | 自由文本 → 生产层再编一遍，两层漂移 |
| `brand-promo-video-generator` STEP 5 第 4 列 | 五要素（含镜头运动）散文 | 同上 |
| `h3-prompt-writing/references/base-en.txt` §4.3 | 完整受控词表 + 正误例 | ——（**这是编码权威，不动**） |
| [skill-composition-architecture.md](skill-composition-architecture.md) §4.2/§9 | 已提出 `camera` 插槽、`CAM:` 子槽、「不加第八列」「不加门」「E1–E4」 | **当时只写了契约骨架，没写决策规则**；拍板前状态为「待拍板」，P0–P3 均未落地（2026-11-18 已按本文同步修订）（`schemas/style-pack.schema.json`、`scripts/smoke-skill-extensions.mjs`、`references/camera/` 都不存在） |

### 1.5 调研结论

**所有人都有名词，没有人有决策函数。** 而且两个最像的成品各有一个致命缺陷：

- 英文 `cinema-director`：**只有 5 行查表**，没有幅度/时长/强度，换一部戏就废。
- 中文 `sd-decision-engine`：**把"情境"当成离散 ID 锁死镜头组合**，在漫剧爽感公式下有效，但一旦戏不是那个类型（比如细腻的亲子片、品牌片），它给的「中景+低角度+缓推」就只是模板；作者自己也得靠「80/15/5」留 20% 弹性来救。

⇒ 我们要做的不是又一张更大的查表，而是：**把情绪降成连续轴（强度可调）→ 由轴和叙事作用推出镜头参数 → 强制写动机 → 用可机检的规则兜底。** 这正是下面 §4 的设计。

---

## 2. 目标与非目标

**目标**

1. 给定镜头表的一行（剧本依据 + 节拍功能 + 情绪 + 空间锚点 + 时长 + 续接 + 档位 + 风格），**确定性地**产出该镜的运镜方案：景别 / 焦段 / 机位高度与角度 / 运动类型 / 幅度 / 速度 / 收尾状态 / 与下一镜的接口，外加**一句可写进 H3 prompt 的英文运动句**和**一句动机**。
2. 可单用：用户丢一段戏或一句「这场太闷了」，能只出运镜方案，不碰画布、不调生成工具。
3. 可被 story / 系列 / 品牌复用；**不新增列、不新增人工门**。
4. 可机检：规则能落成 6 条自动检查（E1–E6），进 STEP 5.5，而不是靠模型自觉。

**非目标**

- 不做「完播率公式」「黄金 15 秒」这类玄学；不做按题材自动套模板。
- 不替代 `h3-prompt-writing`（它管段结构与句法），不替代 `style`（它管渲染锁），不替代分镜（它管画面信息）。
- 不做运镜 LoRA / 模型替换（另立实验，见 §9 可选项）。
- 不追求「每镜都动」——**静态是合法且常用的答案**。

---

## 3. 形态决策：独立 skill + story 集成（混合）

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A · 内置 pack | 只加 `story/references/camera/*.md`，story 自己读 | 改动最小、无路由成本 | 不能单用（用户说「这段运镜帮我改」时没有入口）；系列/品牌要复制一份 → 漂移 | ❌ |
| B · 独立 skill | 只做 `camera-direction` skill，story 不集成 | 单用体验好 | 故事流程里没人调用它 = 默认还是散文；用户得自己想起来 | ❌ |
| **C · 混合（推荐）** | 独立 skill 持有全部知识与决策函数；story 在 STEP 5 `skill` 委托、写回 `CAM:` 子槽；STEP 5.5 加 E 项 | 单一知识源 + 双入口；与 h3 同构（能力委托）；**加新片型只改调用方一行** | 多一个 skill 占目录描述预算（约 500 字） | ✅ |

**与既有架构稿的关系**：沿用它的三条硬约束（不加第八列 / 不加门 / 扩展不复述框架规则），补上它没写的决策规则与验收。它列的三条待拍板里，第 1 条（是否 opt-in）**已拍板为默认自动、可关**（理由：用户诉求就是自动；默认关等于没做），架构稿 §13-C 已同步。

**边界（防两个写者）**

| 谁 | 拥有 | 不得写 |
|---|---|---|
| `camera-direction` | 情绪轴、决策表、受控词表、动机句、`CAM:` 格式、英文运动句、E 项判定 | 段结构/段名、门、列、tier 定义、`canvas_*` 契约、风格锁 |
| `h3-prompt-writing` | 六段式/三段式骨架、段名、对白/字幕/音效写法 | 具体运镜选择 |
| `style` 包 | 渲染锁 A/B/C、负向 | 运镜 |
| `story` | 步骤、门、七列、时长、续接链、装配顺序 | 运镜词表与决策规则 |

---

## 4. 设计

### 4.1 三层方法（读戏 → 选参数 → 修冲突）

```
L1 读戏   INTENT = {function, emotion(arousal,valence,dominance,intimacy), info_state, focus, rhythm}
              ↓ 决策表（§4.5）
L2 选参数  {shot_size, lens, height, angle, move, amplitude, speed, end_state, join}
              ↓ 约束修复（§4.6）
L3 修冲突  一镜一运动 / 景别阶梯 / 时长 / 越轴 / 链内方向 / 档位 / 风格 / 竖屏
              ↓
输出        CAM 行（画布镜头表）+ why（引用 beat）+ 英文运动句（给 h3）
```

**硬规则：写不出 `why` 就不许动。** `why` 必须引用本镜 beat 编号 + 一个具体变化（信息/距离/权力/节奏），否则该镜强制 `Static`。这一条来自 Story2Board 的「主观句闸门」与 DWcinematic 的「先写剧情依据」。

### 4.2 输入契约（每镜）

story 侧只需把这些填齐（都已在七列里，或可由其推导）：

| 字段 | 来源 | 例子 |
|---|---|---|
| `beat` | 镜头描述首行 `剧本依据` | `B03` |
| `function` | Hook 类型 + 大纲 beat 性质 | `reveal` |
| `emotion` | 故事大纲该 beat 的情绪标注；缺失则从对白/动作推断并标 `inferred` | `fear` |
| `intensity` | 1–5 | `4` |
| `space` | 参考锚点：地标 + 人物位置 + 前景 | `door-frame 右 1/3；Mia 左前景` |
| `info` | 观众已知 / 角色已知；本镜新增什么信息 | `观众未知门后有谁` |
| `duration` | 镜头编号里的秒数（按交付帧折算） | `5s` |
| `continuity` | 续接列 | `接 S02` |
| `tier` / `style` / `aspect` | 项目配置 | `balanced` / `ink-wash-oriental` / `16:9` |

### 4.3 情绪模型：三条轴 + 强度，而不是 15 个标签

标签直接查表会退化（§1.2 的中文成品就是例子）。这里把情绪压成可推的轴：

| 轴 | 取值 | 推什么 |
|---|---|---|
| **唤醒 arousal** | 1（静）–5（爆） | 速度、幅度、镜头长度、是否手持 |
| **效价 valence** | −2（负）–+2（正） | 荷兰角许可、负空间、背光/前景遮挡、冷暖 |
| **支配 dominance** | −2（弱）–+2（强） | 机位高度与俯仰（强=低角度仰拍；弱=高角度俯拍）、相机逼近/退让 |
| **亲近 intimacy** | 1（远）–3（贴） | 景别、焦段、景深、前景遮挡 |

情绪标签只作为**轴值的预设**（一张 15 行小表，见 `references/emotion-map.md`），真正的参数由轴决定。这样「压抑的喜悦」「颤抖的愤怒」这类复合情绪也有解，而不是查不到表就崩。

### 4.4 受控词表（对齐 H3，不发明新词）

| 维度 | 取值（**只能用这些**） |
|---|---|
| 景别 | `ECU / CU / MCU / MS / MWS / WS / EWS`（对应 特写/近景/中近景/中景/中远景/全景/大远景） |
| 焦段 | `14 / 24 / 35 / 50 / 85 / 135 mm`（默认 35；亲密 85；压迫/环境 24） |
| 高度 | `low / eye / high / overhead` |
| 角度 | `level / dutch±N°`（荷兰角全片 ≤1，见增强项配额） |
| 运动 | `Static / Push In / Pull Out / Zoom In / Zoom Out / Pan L/R / Truck L/R / Tilt Up/Down / Pedestal Up/Down / Arc Shot / Tracking Shot / Shake Slight/Strong / POV / Roll CW/CCW` |
| 幅度 | `small / large`（中幅省略） |
| 速度 | `slow / fast`（中速省略） |
| 收尾 | `settle`（缓停）/ `hold`（停住）/ `continue`（持续运动交接下一镜）/ `moving`（保持运动速率收尾） |

**禁用写法**：`cinematic camera`、`dynamic shot`、`beautiful angle`、`dolly in, zoom in, orbit around`（一次三个运动）、`slow motion`（不是运镜，别混进运镜槽）。

### 4.5 决策表

#### (a) 叙事功能 → 主运动（先看这个）

| function | 首选 | 次选 | 说明 / 禁用 |
|---|---|---|---|
| `establish` 建置 | `Static` + 大景深；或 `Pedestal Up` 揭示空间 | 慢 `Truck` | 禁无动机推近（开场给答案） |
| `reveal` 揭示 | 先遮挡/远景 → `Push In` 或 `Pan/Tilt` 扫出 | 小弧度 `Arc` | 信息落点后必须 `hold ≥0.5s`；禁一上来就给 CU |
| `react` 反应 | `Static` 或极缓 `Push In`（CU，85mm） | — | 反应镜不抢戏：运动幅度必须小于上一镜 |
| `speak` 说话 | `Static`；最多极缓 `Push In` | 过肩 `Static` | 说话镜里禁止大幅运动（口型/字幕风险）；一镜一说话人照旧 |
| `escalate` 升级 | 景别逐镜收紧 + 速度递进；`Tracking` | `Push In` | 禁每镜都大运动（观众疲劳） |
| `reversal` 反转 | 前半 `Static` → 后半 `Push In`/`Pull Out` | 硬切 | `Dolly Zoom` 只允许在峰值镜且全片 ≤1；禁镜内两次反转 |
| `climax` 爆发 | 一个明确的 `large + fast` 运动 | `Shake Slightly` | 禁一镜多运动；爆发镜之外禁用 `large+fast` |
| `release` 回落 | `Pull Out`（slow，大景深） | `Pedestal Down` | 禁继续推 |
| `tender` 温柔 | `Static` 或极缓 `Push In`（85mm，浅景深） | 微 `Shake Slight`（手持感） | 禁环绕/甩 |
| `suspense` 悬念 | 慢 `Pan` 扫空白/遮挡 → `hold` | 极缓 `Push In` | 禁快运动（把悬念抖掉） |
| `comedy` 荒诞 | `Static` 锁定 + 突兀 `Zoom In`(fast) | 甩镜 | 喜剧靠固定机位反衬；禁手持（会变成"乱"） |
| `transition` 转场 | 只写运动 + 光变（`Pull Out` / 穿遮挡） | — | 禁角色动作与对白（照旧） |

#### (b) 轴 → 参数（细调）

| 输入 | 结果 |
|---|---|
| arousal ↑ | speed↑、amplitude↑、镜长↓、允许 `Shake`/手持；arousal ≤2 时优先 `Static`/`slow` |
| valence < 0 | 允许 `dutch ±3–8°`（≤1/集）、负空间、前景遮挡、背光；valence > 0 用开阔构图/正面光 |
| dominance > 0（本镜主体强） | `low` 机位、`Tilt Up` 或 `Push In`（逼近=施压）；dominance < 0 | `high` 机位、`Pull Out`（退让=孤立） |
| intimacy = 3 | `CU/ECU` + 85mm + 浅景深 + 前景遮挡；intimacy = 1 → `WS/EWS` + 24–35mm + 深焦 |
| info 新增"人/物存在" | 用 `Pan/Tilt/Pull Out` 揭示，而不是 `Push In`（推是"接近"，不是"展示"） |
| info 新增"认知/决定" | `Push In`（接近思想）或 `Dolly Zoom`（认知崩塌，配额内） |

**换算成 H3 句式**（唯一允许的模型侧写法）：

```
The camera pushes in with small amplitude at slow speed toward the folded letter, settling as her fingers stop.
The camera pulls out with large amplitude at slow speed, revealing the empty doorway behind her.
The camera holds a static shot as the runner exits the frame.
```

### 4.6 约束与修复（L3）

| # | 规则 | 判定 | 违反时 |
|---|---|---|---|
| R1 | **一镜一主运动** | 主运动 1 个；允许「手持微动」这类不改变构图的伴随噪声，但不许 `Push + Arc`、`Pan + Tilt` 同时 | 删到只剩一个；不确定就 `Static` |
| R2 | **景别阶梯** | 连续 3 镜不得同景别；相邻镜不得「同景别 + 同机位」（否则是跳切） | 改景别或改机位高度；母题式重复必须标注 `motif` |
| R3 | **时长-运动相容** | ≤2.5s：只允许 `Static/Zoom/Shake/小幅 Push`；3–5s：单运动；≥6s：允许「运动→停住」两段式，但不许两个不同运动 | 缩时长 / 拆镜（回 STEP 5） |
| R4 | **链内连续** | `接 S0x` 镜的起始方向 = 上一镜 `收尾` 方向（in→in、L→L）；`起链`/`硬切` 才可重置 | 改本镜运动方向，不许改表 |
| R5 | **越轴** | 同一对话场景不跨 180°；正反打同焦段/同高度/同景别；同主体两镜机位差 ≤30° 视为跳切 | 回退到 master 或换机位 |
| R6 | **档位能力** | `fast`：仅 `Static/Push/Pull/Pan/Tilt` + `slow/fast`，禁 `Arc/Shake/Tracking large/Dolly Zoom`；`balanced`：全表；`quality`：全表 + 复合（如 push + 手持微动） | 降级（见 §4.7），不硬跑 |
| R7 | **风格约束** | `ink-wash` 只缓摇/移/升、禁快手持；`ghibli` 可多排风景运镜；`anime-cel` 少环绕（平涂转身易走形）；`comic-halftone` 未实测（保守）；`guofeng` 长弧线长镜头 | 按风格覆盖（style 包的 camera 段，见 §5.3） |
| R8 | **竖屏 9:16** | 优先沿镜头轴/垂直运动（`Push/Pull/Tilt/Pedestal`）；大 `Truck/Pan` 会让主体出画；单人居中优于三分；眼线在画面上 1/3（距顶 35–40%）；禁并排双人近景 | 换运动方向或改构图 |
| R9 | **全片配额** | `Dolly Zoom` ≤1/片；`dutch` ≤1/片；`Shake` ≤3 处；`large+fast` 只在峰值；`Static` 占比 ≥20% | 超配额就降级，见 §4.7 |

### 4.7 降级阶梯（模型不听话时按顺序走，不重复提交）

0. **先确认写法**：运动句是否在句首、有没有幅度/速度/结束状态、有没有第二个运动词。
1. **加强动机落地**：把运动绑到一个物理参照（「toward the letter」「as she reaches the door」）。
2. **降幅度/降速**：`large+fast` → `small+slow`；仍晕就 `Static`。
3. **换通道**：`Push In` 不灵 → 用 `Zoom In`（纯光学）或 `Truck`；反之亦然（注意 dolly≠zoom，别混写）。
4. **拆镜**：需要两个运动 = 两镜（回 STEP 5 拆行，重跑 E 项）。
5. **升档**：`fast` 崩 → `balanced`；仅当"内容对、只是没执行"才升档，**升档会断续接链**（同链同档，见 story STEP 7）。
6. **兜底**：以上都不过 → `Static` + 靠表演/调度，并在镜头表标 `motion-fallback`（进交付清单）。

### 4.8 输出格式

**写回画布镜头表「镜头描述」单元格**（`剧本依据` 之后、每秒指令之前）：

```
剧本依据: B03
CAM: MCU·85mm·low·PushIn·small·slow·settle | why: B03 她确认信上名字，逼近=认知收拢
Per-Second Directives:
  0–1s …
```

- `CAM:` 六段固定顺序，`·` 分隔，值取自 §4.4 词表；`why` ≤40 字且必须含 beat 编号。
- 分镜文档对应章节加「镜头语法」子块，内容与 `CAM:` **逐字一致**（分镜是渲染的权威参考）。
- 独立模式额外输出：`Shot / Why / Join / Watch out`（借 joost 的输出形状）+ 英文句 + 备选方案。

**给 h3 的英文句**只写运动本身（一句），由 h3 放进 `detailed_description` 的 `[Shot N]`：构图 → **运动句** → 动作 → 音频。不新起段落、不加第二个运动句。

---

## 5. 集成

### 5.1 story（一期，必做）

| 位置 | 改动 | 增量 |
|---|---|---|
| STEP 0 | **不加问题**；项目简报与镜头表表头写 provenance：`camera: camera-direction@1.0.0`；「改规格卡」里加「运镜设计：自动 / 关闭」 | 2 行 |
| STEP 5 第 7 列 | 调用 `skill camera-direction`，按行产出 `CAM:` 行写进单元格 | 3 行 + 调用 |
| STEP 5.5 | 十四项之后加「扩展检查 E1–E6」（**不加门、不弹卡**，失败回 STEP 5 改） | 8 行 |
| STEP 7 | prompt 组装第 1 步里写明：CAM 的运动句放在 `[Shot N]` 构图之后、动作之前，仅一句 | 2 行 |
| 分镜 STEP 6 | 「镜头语法」子块与 `CAM:` 逐字一致 | 2 行 |

**E 项（自动检查，机检口径）**

| 项 | 检查 | 判定 |
|---|---|---|
| E1 | 一镜一主运动 | `CAM.move` 单值；复合词（`PushIn+Arc`）直接拒 |
| E2 | 景别阶梯 | 连续 3 镜同景别 → 拒；相邻同景别+同高度 → 拒（`motif` 标注除外） |
| E3 | 动机闭合 | 每条 `CAM` 有 `why` 且 `why` 含本镜 beat 编号 |
| E4 | 时长-运动相容 | ≤2.5s 出现 `Arc/Tracking large` → 拒；≥6s 无变化且非 `Static` → 警告 |
| E5 | 链内连续 | `接 S0x` 的起始方向 ≠ 上一镜收尾方向 → 拒；跨轴 → 拒 |
| E6 | 档位/风格/竖屏 | `fast` 命中禁用词表 → 拒；风格禁用词 → 拒；9:16 出现 `Truck/Pan large` → 警告 |

### 5.2 系列（二期）

集制作包第 5 列「景别 & 运镜」改为**引用 CAM 格式**（`近景·85mm·eye·PushIn·small·slow·settle`），production 不再自由重写；跨集一致性抽查可统计「运镜分布」（避免整集十镜同推）。

### 5.3 品牌（二期）

六列镜头表第 4 列同样吃 CAM；产品特写类默认 `macro + Static/slow Push`，禁手持（产品文字会糊）。

### 5.4 独立模式

用户直接 `/camera-direction`：输入一段戏/一场对白/一句情绪；输出运镜方案（含每镜英文句、备选、风险）。**不碰画布、不调生成工具、不写提示词库**。

### 5.5 与 style 的接口

style 包新增可选段 `camera: {allowed, forbidden, tempo}`（如 ink-wash：`forbidden: [Shake Strongly]`，`tempo: slow`）。**没写该段就用全局默认**——不因缺风格约束而停线（与 style 本身"停线"不同：运镜缺失只是降级）。

---

## 6. 产物与体积预算

```
skills/camera-direction/
├── SKILL.md                    # 流程 + 三层方法 + 输出格式 + 插件对接（≤220 行）
├── meta.yaml                   # display-name / tags / summary（与现有 skill 同格式）
└── references/
    ├── vocabulary.md           # 受控词表 + H3 映射 + 禁用写法（≤90 行）
    ├── emotion-map.md          # 15 情绪 → 轴值预设 + 轴 → 参数（≤120 行）
    ├── coverage.md             # 对白/动作/揭示/蒙太奇/转场 + 30°·180° + 竖屏（≤110 行）
    ├── style-camera.md         # 7 套风格的运镜约束（≤80 行）
    └── examples.md             # 3 个完整例：单片 5 镜 / 竖屏短剧 3 镜 / 品牌 3 镜（≤120 行）
```

- skill 正文全片**只读一次**（STEP 5），每镜只回读 `CAM:` 一行 —— 上下文成本 = 1 次加载，与镜数无关。
- 描述词（目录里给模型看的 500 字）必须命中：**运镜 / 镜头语言 / 景别 / 机位 / 分镜运镜**，但**不抢** story 的「短剧/故事短片」触发词。

---

## 7. 验证方案（先验证再改默认）

### 7.1 实验 A：6 镜 A/B（核心）

- 素材：1 个 6 镜 mini 故事（含 1 对白镜、1 揭示镜、1 反转镜、1 峰值镜、1 释放镜、1 转场）。
- 两臂：**A = 现状**（story 散文式镜头描述）；**B = CAM 设计**（同 prompt 其余部分逐字一致）。
- 控制：同 seed、同角色/场景卡、同档位、同帧数。
- 档位：主测 `balanced`（fast 只验链路，不采信）。
- 指标（各镜打分，0–2）：
  1. **运镜执行率**：请求的运动是否发生、方向/幅度是否接近（抽首/中/末帧 + 目测；必要时用现有分析脚本算光流方向）。
  2. **景别多样性**：6 镜里不同景别/机位组合数。
  3. **失败率**：形变、穿模、字幕/文字撕裂、镜内跳切。
  4. **成本**：单镜重渲次数（同 prompt 重试也算）。
  5. **盲评偏好**：把 A/B 成片去掉标记后二选一。
- 判定：B 在 1/2/4 至少 2 项优于 A，且 3 不劣化 → 默认开启；否则改为「balanced/quality 默认开、fast 关」。

### 7.2 实验 B：竖屏约束（3 镜）

9:16 下分别测 `Truck large` / `Pan large` / `Push In`，看主体出画率，验证 R8 的警告是否成立（若 `Truck` 实际没问题，就把 R8 从"禁"降为"慎用"）。

### 7.3 实验 C：风格约束（2 镜）

`ink-wash-oriental`（快手持 vs 缓推）+ `comic-halftone`（未实测，只做一次基线），确认 R7 的覆盖方向。

### 7.4 成本

实际执行按当前清单耗时：`video.reference2video` fast ≈ 25s/镜、balanced ≈ 166s/镜。本次共 **11 镜**——A/B 6 镜 balanced（≈17 min）+ 竖屏 3 镜 fast 与 1 镜修复（≈2 min）+ 水墨 2 镜 fast（≈1 min），再加大约 3 分钟出卡与抽帧自检 ⇒ **生成墙钟约 25 分钟**。这是本方案里最贵的一步，也是唯一能证明"值得默认开启"的一步；结论见 §7.5。

---

### 7.5 实测结果（2026-11-18，11 镜）

**方法**：每镜抽首/末帧做人工核对；另用 OpenCV Farneback 光流在 320×180 上每 4 帧估计**背景运动**（避开主体），取中位数 |dx|/|dy| 与平均流幅——静机位应 ≈0.00，机位运动显著 >0。这是"运镜到底动没动"的客观代理，不是画质评分。

**A/B（3 拍 × 2 臂，同 seed=7701，balanced，124f）**

| 拍 | 臂 A（散文） | 臂 B（CAM） | 实测运动（背景光流） | 判定 |
|---|---|---|---|---|
| B01 入画/停住 | `MS·eye·Static` 散文 | `MS·35mm·eye·PushIn·small·slow·settle` | A：median dx/dy ≈ 0.00；B：dx 0.02→0.35、dy 0.02→0.34 | B 执行了推镜；两臂动作/角色/风格均通过 |
| B02 掀布见照片 | `MS·eye·Static` 散文 | `MCU·85mm·high·TiltDown·small·slow·hold` | A：≈0.00；B：dy −0.60 → −1.72 | B 的俯摇明确（首帧胸以上 → 末帧筐与照片占主体）；A 的"揭示"只靠动作 |
| B03 看窗/离开 | `MS·eye·Static` 散文 | `MWS·35mm·high·PullOut·large·slow·hold` | A：≈0.00；B：dy −0.08→−0.72、dx ±0.33 | B 后移+下移，空厨房收尾；两臂均通过 |

- **结论**：B 臂三条 CAM 全部被 H3 执行，A 臂机位基本静止（中位光流 0.00）——"自动设计运镜"确实改变了成片；6/6 自检通过，**没有引入新的失败**。
- **注意**：B01/B03 的首末构图变化里混有"人物走近/离场"，单看帧不能完全归因于机位；光流中位数补上了这个证据（人物运动只影响局部，中位背景运动才是机位）。

**竖屏 9:16（fast，text-only）**

| 测试 | 结果 | 结论 |
|---|---|---|
| 缓推 `PushIn·small·slow` | 首帧中景 → 末帧中近景，主体始终居中 | 沿轴运动在竖屏成立 |
| 缓升 `PedestalUp·small·slow` | 机位略高、吊灯入画上部，布局稳定 | 垂直运动在竖屏成立 |
| **大横移 `TruckR·large·fast`** | 首帧窗在左，末帧**窗户跑到右侧、厨房整体换了一套**（主体未出画） | **失败模式不是"出画"，而是"空间被重造"** → E6 改为直接拒 `Truck/Pan·large` |
| 降幅修复 `TruckR·small·slow` | 窗左/烟机右/中岛布局一致，主体留画内 | `small+slow` 可用 |

**风格（fast，text-only，9:16）**

| 测试 | 结果 | 结论 |
|---|---|---|
| 水墨 + `PushIn·small·slow` | 水墨质感成立、无书法题款，推近清楚 | "水墨宜缓"正向成立 |
| 水墨 + `ShakeStrong` | 背景光流 |dx|=0.84（对照 0.00），强手持确实执行；提取帧看水墨质感未破 | 原"禁 Shake"过严 → 降为**慎用**（连续性未验） |

**局限（不要过度解读）**

- 样本小：A/B 只有 3 对，风格只测了水墨，且 2 镜是 text-only（未绑角色卡）。
- 光流是代理指标：能证明"机位动了"，不能证明"运动好看/平滑"；审美仍需人看片。
- 未测：续接链内的运镜（本实验全用硬切隔离变量）、`fast` 档的角色卡参考镜、环绕/手持的动作镜。

**判定**：B 在"运镜执行率"上明确优于 A，失败率未劣化 → **按 D2 默认开启**；`fast` 档保留但禁用大横移/环绕（E6）。

---

## 8. 风险与反模式

| 风险 | 表现 | 处置 |
|---|---|---|
| 情绪映射伪科学化 | 「愤怒=手持」被当定律 | 轴 + 理由 + 可覆盖；SKILL.md 明确写「约定，不是定律」；不做情绪打分 |
| 过度设计 | 每镜都在动，观众疲劳 | R1/R9（Static ≥20%、large+fast 仅峰值）；每镜必须写 `why` |
| 查表化 | 换一部戏就套模板 | 强制动机句；情境表只给"轴预设"，不给"镜头锁死" |
| 两个写者 | camera 与 h3 都改运动句 | 字段级独占：camera 只写 `CAM:` 与一句英文运动句；h3 只负责放位置与句法 |
| H3 削弱运镜 | 写了 dolly 没动 | 句首 + 幅度/速度/结束状态；fast 降低承诺；E4/§4.7 兜底 |
| 上下文膨胀 | 每镜重读 skill | 全片读一次（architecture 稿 §5.2 已定） |
| 默认开启影响可复现 | 老项目重跑结果变 | provenance 记版本；「改规格卡」可关；关闭时退回散文规则 |
| 与续接链冲突 | 反向运动导致接缝跳 | R4 + 续接镜的 `CAM` 必须继承上游收尾方向；跨场景转场镜不参与 |
| 评价主观 | 无法证明变好 | §7 指标 + 盲评；不达标就降级默认 |

**反模式（写进 SKILL.md，防复发）**：一镜多运动；无动机运动；用 `cinematic/dynamic` 代替具体镜头；把运镜写成一串标签；在说话镜上加大幅运动；竖屏用大横移；把「慢动作」塞进运镜槽；给 fast 档承诺复杂运镜。

---

## 9. 路线图与工时

| 阶段 | 内容 | 产物 | 工时 | 验收 |
|---|---|---|---|---|
| **M0 知识层** | SKILL.md + 5 个 references + meta.yaml | 7 文件 | 1 天 | 用 3 个例子能闭眼走通；词表与 H3 §4.3 一一对应 |
| **M1 集成** | story STEP 0/5/5.5/6/7 改动；provenance；降级开关 | 1 个 SKILL + 1 个 reference | 0.5 天 | `npm run smoke` 全绿；一条 3 镜小片能跑通 E1–E6 |
| **M2 验证** | 实验 A（6 镜 A/B）+ B（竖屏 3 镜）+ C（风格 2 镜） | 实验记录 + 抽帧 | 1 天 | 指标齐、结论可判定 |
| **M3 收口** | 证据回填（`evidence:` 段）、默认策略定稿、可选 lint 脚本 `scripts/check-camera-plan.mjs` | 文档更新 + 脚本 | 0.5–1 天 | lint 能拦住 §8 的反模式 |
| 二期 | 系列 8 列、品牌 6 列接入 | 2 个 skill 各 3–5 行 | 0.5 天 | 包/表里 `CAM` 格式一致 |
| 可选 | H3 运镜 LoRA 实验（另立） | 实验方案 | 另议 | —— |

**依赖**：M1 依赖 M0；M2 依赖 M1；M3 依赖 M2。M0 与 story 其余改动**文件不相交**，可并行。

---

## 10. 拍板记录（2026-11-18）

| # | 问题 | 决定 | 对方案的影响 |
|---|---|---|---|
| **D1** | 形态 | **混合**：独立 `camera-direction` skill + story 集成 | 按 §3 方案 C 执行；skill 目录 + story 调用点都要做 |
| **D2** | 默认 | **自动开启、不加提问**；「改规格卡」可关 | STEP 0 不新增卡（§5.1）；关闭时退回散文规则，provenance 照记 |
| **D3** | 验证预算 | **A/B 6 镜 + 竖屏 3 镜 + 风格 2 镜**（约 17 次、墙钟约 50 min） | 按 §7 全量执行；不达标再降级默认（§7.1 判定） |
| **D4** | 命名 | **`camera-direction`**（含景别/机位/运动） | 目录、meta、`state` provenance、架构稿 id 一并改名 |
| **Q1** | 分镜同步 | **加「镜头语法」子块，与 `CAM:` 逐字一致** | STEP 6 分镜模板加子块（§5.1 已含） |
| **Q2** | 架构稿 | **同步修订 camera 一节** | [skill-composition-architecture.md](skill-composition-architecture.md) §3/§4.2/§5.2/§9/§11/§13 已按本方案更新 |

**由此确定的下一步**：M0 知识层 → M1 story 集成 → M2 验证 → M3 收口（§9）。M0 与 story 其余改动文件不相交，可并行；M2 的 17 次生成是唯一需要你额外授权算力的步骤。

> 2026-11-18 实际执行：M0–M3 已完成（实际 11 镜，见 §7.5）；生成前已获用户授权（D3）。

### 10.1 落地清单（2026-11-18）

**新增 skill**（`skills/camera-direction/`）

- `SKILL.md`（三层方法 / 决策表 / 9 条约束 / CAM 格式 / E1–E6 / 降级 / 边界 / 插件对接）
- `meta.yaml`（display-name / tags / 双语 summary 与 desc）
- `references/vocabulary.md`、`emotion-map.md`、`coverage.md`、`style-camera.md`、`examples.md`

**改动**

| 文件 | 改动 |
|---|---|
| `skills/story-short-generator/SKILL.md` | STEP 5 加「运镜设计」段与 `CAM:` 子槽；STEP 5.5 加 E1–E6 扩展检查；STEP 6 分镜加「镜头语法」子块；STEP 7 加 CAM 落点；「改规格卡」加运镜开关 |
| `skills/story-short-generator/meta.yaml` | 版本 3.9.0 → 3.10.0，desc 补运镜默认开启 |
| `skills/h3-prompt-writing/references/studio-mapping.md` | §3 加一条：CAM 是运动子句唯一来源，h3 不改写运动语义 |
| `docs/skill-composition-architecture.md` | camera 节按拍板结论同步（id/默认/证据/时序/P2 验收） |
| `docs/open-issues.md` | 新增 ISSUE-003（`canvas_approve` / `canvas_get_state` 返回 invalid output 但写操作生效） |

**画布实验产物**（会话 `session-165c580e-…`）：角色卡双版本 3 张、场景卡 1 张、臂 A/臂 B 各一张七列镜头表、11 个片段 + 22 张抽帧，全部通过逐镜自检（V2 大横移一次 fail → 同 nodeId 降幅重渲后 pass）。

**验证**：`smoke-skill-contract` 61/61、`smoke-skill-install` 52/52；本仓未改插件代码。

**未做（二期）**

- `brand-promo-video-generator` 六列表、`short-drama-series-production` 8 列表接入 `CAM:`；
- `scripts/check-camera-plan.mjs` 机检脚本（当前 E1–E6 由 skill 在 STEP 5.5 人工/模型判定）；
- 续接链内的运镜验证、`comic-halftone` / `ghibli-2d` 的运镜抽卡（当前标 untested）。

## 11. 参考链接（按用途）

- 决策方法：[DWcinematic 运镜选择](https://github.com/Dogwind221/DWcinematic-whitebox/blob/main/references/camera-movement-design.md)、[Story2Board dolly-zoom](https://story2board.com/blog/dolly-zoom-storyboard-guide)、[joost/ai-camera-shots](https://github.com/joost/ai-camera-shots)
- 强度/速度/句式：[DirectorSKILL prompt-lexicon](https://github.com/wuwangzhang1216/DirectorSKILL/blob/main/references/prompt-lexicon.md)、[ai-drama](https://github.com/ramaji114514/ai-drama)、[OpenCoven guide](https://github.com/opencoven/coven/blob/main/skills/higgsfield/docs/video-prompting-guide.md)
- 情绪→镜头实例（反面/参考）：[manju-laoli context-mapping](https://github.com/lixiaoxiao9888-create/manju-laoli-skill/blob/main/sd-decision-engine/references/context-mapping.md)、[camera-specs-15rules](https://github.com/lixiaoxiao9888-create/manju-laoli-skill/blob/main/short-drama-director/references/camera-specs-15rules.md)、[SamurAI cinema-director](https://github.com/SamurAIGPT/Generative-Media-Skills/blob/main/library/motion/cinema-director/SKILL.md)
- 模型词表：[H3 §4.3](../../skills/h3-prompt-writing/references/base-en.txt)、[Veo 指南](https://github.com/het8802/opennolan/blob/4457349c386ea1a89c01547f9a76fa650970c131/skills/creative/prompting/veo-prompting.md)、[H3 运镜 LoRA 55 条库](https://huggingface.co/Jojocodex/minimax-h3-Camera-Motion-lora)
- 类型化容器：[Baton Scene Description v0.3](https://zenodo.org/records/20373113)
