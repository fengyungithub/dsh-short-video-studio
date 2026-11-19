---
name: camera-direction
description: 把剧本节拍与情绪翻译成可执行的镜头语言——景别、焦段、机位高度、运动类型、幅度、速度、收尾状态，输出可直接写进镜头表的 CAM 行、一句 H3 英文运动句和一句动机。适用于故事短片、竖屏短剧、品牌短片的分镜与运镜设计，也适用于「这场戏运镜太死了」「这段该怎么拍」「只帮我设计运镜」这类单点请求。触发词：运镜、镜头语言、景别、机位、推拉摇移、环绕、手持、运镜设计、分镜运镜、镜头太死、镜头怎么动。不适用于：改写视频 prompt 的段结构（交给 h3-prompt-writing）、选视觉风格（交给 style）、生成图片/视频（交给片型 skill 的生成步骤）。
---

# 运镜与镜头语言设计（camera-direction）

> 这个 skill 只回答一个问题：**这一镜该怎么拍，为什么。** 它不写 prompt 段结构、不选视觉风格、不调生成工具。

## 0. 适用与不适用

- **适用**：镜头表某一行已知「剧本依据 + 情绪 + 空间」，要产出运镜；或用户丢一段戏/一句情绪要运镜方案；或成片「镜头太死/太晕」要改。
- **不适用**：要改 H3 六段式/三段式（→ `h3-prompt-writing`）；要选或换视觉风格（→ style 包）；要出图/出片（→ 片型 skill 的渲染步骤）；要长镜头调度或一镜到底的全片运动设计（当前版本不做，先按普通镜拆）。

## 1. 两种模式

### A · 独立模式（用户直接调用）

输入：一段戏 / 一场对白 / 一句情绪 / 一个已有 prompt。
输出（不碰画布、不调工具）：

```
Shot 1 · 4s · "她把信推过来"
  CAM: MCU·85mm·eye·PushIn·small·slow·settle | why: B02 她确认名字，逼近=认知收拢
  EN: The camera pushes in with small amplitude at slow speed toward the letter under her fingers.
  Join: 停在手指压住名字的瞬间 → 下一镜硬切门后
  Watch out: 长焦 + 前景手部易糊，别再加第二个运动
```

若只有一句情绪、没有剧本，先补三件事再设计：谁在画面里、这一镜要让观众多知道什么、镜头多长。

### B · 框架内模式（片型 skill 在镜头表阶段调用）

输入一行镜头表 + 项目配置，输出该行要写回的 `CAM:` 行（格式见 §5）。调用契约见 §9。

## 2. 输入契约

| 字段 | 必填 | 说明 |
|---|---|---|
| `beat` | 是 | beat 编号（`B03` / 集制作包 `B07`），`why` 必须引用它 |
| `function` | 是 | `establish / reveal / react / speak / escalate / reversal / climax / release / tender / suspense / comedy / transition` |
| `emotion` + `intensity` | 是 | 情绪标签 + 强度 1–5；缺失时按对白/动作推断并标 `inferred` |
| `space` | 是 | 地标 + 人物画面位置 + 前景（来自参考锚点） |
| `info` | 是 | 本镜**新增什么信息**（观众/角色各知道什么）；没有新增就写 `none` |
| `duration` | 是 | 秒（按交付帧折算） |
| `continuity` | 是 | `起链` / `接 S0x` / `硬切` / `锚定 S0x↔S0y` |
| `tier` | 是 | `fast` / `balanced` / `quality`（决定可用词表，见 §4.6 R6） |
| `style` / `aspect` | 是 | 风格 id、画幅（16:9 / 9:16 / 1:1） |

缺 `info` 或缺 `duration` 时**不要猜**：先回问或标 `assumed` 并在输出里注明。

## 3. L1 读戏：把 beat 翻译成 INTENT

```
INTENT = {function, arousal, valence, dominance, intimacy, info_state, focus}
```

- **arousal（1–5）**：这场戏的能量。静坐对话=1–2；争执=3–4；爆发/追逐=5。
- **valence（−2..+2）**：正负。恐惧/悲伤/压抑为负；温柔/喜悦/释怀为正。
- **dominance（−2..+2）**：**本镜主体**在关系里的强弱（不是观众）。弱势=负，强势=正。
- **intimacy（1–3）**：观众与被摄者的心理距离。1=旁观，3=贴脸。
- **info_state**：本镜让观众「看见/知道」什么；没有新信息 → 本镜倾向 `Static`。
- **focus**：信息落点（脸 / 手 / 道具 / 门口 / 环境）。运镜要往这个点走。

情绪标签只用来给四轴赋初值（见 `references/emotion-map.md`）；复合情绪取轴加权，**不要查不到就套模板**。

## 4. L2 选参数：先功能，后轴

### 4.1 先按叙事功能选主运动

| function | 首选 | 次选 | 禁用 |
|---|---|---|---|
| `establish` | `Static`（大景深）/ `PedestalUp` | 慢 `TruckL/R` | 无动机推近 |
| `reveal` | 遮挡/远景 → `PushIn` 或 `PanL/R` 扫出 | 小弧度 `Arc` | 一上来给 CU |
| `react` | `Static` / 极缓 `PushIn` | — | 幅度大于上一镜 |
| `speak` | `Static` | 极缓 `PushIn` / 过肩 `Static` | 大幅运动（口型/字幕风险） |
| `escalate` | 景别收紧 + 提速 `Tracking` | `PushIn` | 每镜都大运动 |
| `reversal` | 前半 `Static` → 后半 `PushIn`/`PullOut` | 硬切 | 镜内两次反转 |
| `climax` | 一个 `large+fast` | `ShakeSlight` | 一镜多运动 |
| `release` | `PullOut`（slow，大景深） | `PedestalDown` | 继续推 |
| `tender` | `Static` / 极缓 `PushIn`（85mm） | 微 `ShakeSlight` | 环绕/甩 |
| `suspense` | 慢 `Pan` 扫空白 → `hold` | 极缓 `PushIn` | 快运动 |
| `comedy` | `Static` + 突兀 `ZoomIn`(fast) | 甩镜 | 手持 |
| `transition` | `PullOut` / 穿遮挡（只写运动+光变） | — | 角色动作/对白 |

**写不出 `why`（引 beat + 一个具体变化）→ 本镜强制 `Static`。** 这是本 skill 的第一硬规则。

### 4.2 再按四轴细调

| 轴 | 高 | 低 |
|---|---|---|
| arousal | 速度↑、幅度↑、镜长↓、允许 `Shake` | 优先 `Static`/`slow`、镜长↑ |
| valence 负 | 允许 `dutch ±3–8°`（全片 ≤1）、负空间、前景遮挡、背光 | 开阔构图、正面光 |
| dominance 主体强 | `low` 机位、`TiltUp`、`PushIn`（逼近=施压） | `high` 机位、`PullOut`（退让=孤立） |
| intimacy 高 | `CU/ECU` + 85mm + 浅景深 + 前景遮挡 | `WS/EWS` + 24–35mm + 深焦 |

`info_state` 决定运动方向：**新增「人/物存在」→ 用 `Pan/Tilt/PullOut` 揭示**（推是"接近"，不是"展示"）；**新增「认知/决定」→ `PushIn`**（接近思想）。

### 4.3 时长-运动相容

| 时长 | 允许 | 说明 |
|---|---|---|
| ≤2.5s | `Static` / `Zoom` / `Shake` / 小幅 `Push` | 装不下完整运动 |
| 3–5s | 单运动 | 标准 |
| ≥6s | 「运动→停住」两段式 | 不许两个不同运动 |

≥6s 若是 `Static`，必须写明理由（等待/压迫/让表演落地），否则 E4 警告。

### 4.4 覆盖模式（对白/动作/揭示/转场）

先读 `references/coverage.md`。最常用的三条：

- **对白场**：master 建立空间 → 每个说话人一个 single（同焦段/同高度/同景别）→ 反应镜 → insert。正反打守 180°，同主体两镜机位差 >30°。
- **揭示**：先给「不知道」的视角（遮挡/远景/背身），再给「知道」的视角；信息落点后 `hold` ≥0.5s。
- **转场镜**：只写运动与光变，不写角色动作与对白。

### 4.5 竖屏 9:16

优先 `PushIn/PullOut/Tilt/Pedestal`（沿镜头轴或垂直）；大 `Truck/Pan`（尤其 `large+fast`）会让主体出画、甚至重造空间——竖屏只允许 `small+slow` 的横移；单人居中优于三分；眼线在画面上 1/3（距顶 35–40%）；禁并排双人近景（改单人或纵深叠置）。

### 4.6 L3 修冲突（九条硬规则）

| # | 规则 | 违反时 |
|---|---|---|
| R1 | **一镜一主运动**（伴随的手持微动不算第二个） | 删到只剩一个；不确定就 `Static` |
| R2 | **景别阶梯**：连续 3 镜不同景别；相邻镜不得同景别 + 同机位 | 改景别或机位；母题式重复标 `motif` |
| R3 | **时长相容**（§4.3） | 缩时长 / 拆镜（回片型 skill 拆行） |
| R4 | **链内连续**：`接 S0x` 的起始方向 = 上一镜收尾方向；`起链`/`硬切` 才可重置 | 改本镜方向，不改表 |
| R5 | **越轴**：同场不跨 180°；正反打同焦段/同高度 | 回 master 或换机位 |
| R6 | **档位**：`fast` 仅 `Static/Push/Pull/Pan/Tilt` + `slow/fast`，禁 `Arc/Shake/Tracking large/Zoom 大变焦`；`balanced` 全表；`quality` 全表 + 复合 | 降级，不硬跑 |
| R7 | **风格**：见 `references/style-camera.md`（水墨只缓摇/移/升；二次元少环绕；漫画未实测） | 按风格覆盖 |
| R8 | **竖屏**（§4.5） | 换运动方向/构图 |
| R9 | **全片配额**：`Zoom 大变焦` ≤1、`dutch` ≤1、`Shake` ≤3 处、`large+fast` 仅峰值、`Static` ≥20% | 超配额降级 |

## 5. 输出格式

### 5.1 写回镜头表（框架内）

```
剧本依据: B03
CAM: MCU·85mm·low·PushIn·small·slow·settle | why: B03 她确认名字，逼近=认知收拢
Per-Second Directives:
  ...
```

- 7 个必填 token，`·` 分隔，顺序固定：`景别·焦段·机位高度·运动·幅度·速度·收尾`。
- 景别 `ECU/CU/MCU/MS/MWS/WS/EWS`；焦段 `14/24/35/50/85/135mm`；高度 `low/eye/high/overhead`；运动取词表（§6）；幅度 `small/mid/large`；速度 `slow/mid/fast`；收尾 `settle/hold/continue/moving`。
- 需要荷兰角时在高度后加可选 token `dutch3°`（全片 ≤1）。
- `why` ≤40 字，**必须含本镜 beat 编号 + 一个具体变化**。
- 只写一行 `CAM:`；不要在单元格里另起一段运镜散文。

### 5.2 给 h3 的英文句（只写一句）

把一个 token 序列展开成**一句**自然英文，放在 `[Shot N]` 的构图之后、动作之前：

```
The camera pushes in with small amplitude at slow speed toward the letter under her fingers, settling as her fingers stop.
The camera pulls out with large amplitude at slow speed, revealing the empty doorway behind her.
The camera holds a static shot as the runner exits the frame.
```

- 幅度/速度是 `mid` 时省略（H3 的中幅/中速默认即省略）。
- `settle/hold` 用分词或从句表达结束状态；`continue` 写 "continuing into the next shot"。
- **一句只写一个运动**；不要在同句塞 `zoom in` 与 `push in`（模型会跟句首那个词）。
- 不写"cinematic / dynamic / 8K"这类无像素含义的词。

### 5.3 独立模式的附加三段

`Join`（本镜怎么交出去：方向、切点、匹配动作）、`Watch out`（这一镜最可能崩的一点）、`Alt`（模型不听话时的备选：换静态/换通道/拆镜）。

## 6. 受控词表

完整表 + 中英对照 + 禁用写法见 `references/vocabulary.md`。运动只允许：

`Static / PushIn / PullOut / ZoomIn / ZoomOut / PanL / PanR / TruckL / TruckR / TiltUp / TiltDown / PedestalUp / PedestalDown / Arc / Tracking / ShakeSlight / ShakeStrong / POV / RollCW / RollCCW`

## 7. 自检 E1–E6（片型 skill 的镜头表自检里跑，不新增人工门）

| 项 | 检查 | 判定 |
|---|---|---|
| E1 | 一镜一主运动 | `CAM` 的运动 token 唯一；复合词直接拒 |
| E2 | 景别阶梯 | 连续 3 镜同景别 → 拒；相邻同景别+同高度 → 拒（`motif` 除外） |
| E3 | 动机闭合 | 每条 `CAM` 有 `why` 且含本镜 beat 编号 |
| E4 | 时长相容 | ≤2.5s 出现 `Arc/Tracking·large` → 拒；≥6s 非 `Static` 且无「运动→停住」→ 警告 |
| E5 | 链内连续 | `接 S0x` 起始方向 ≠ 上一镜收尾 → 拒；跨轴 → 拒 |
| E6 | 档位/风格/竖屏 | `fast` 命中禁用词 → 拒；风格禁用 → 拒；9:16 出现 `Truck/Pan·large` → 拒（实测会重造空间） |

E 项失败只回改镜头表，**不弹新的人工确认卡**。

## 8. 降级阶梯（不要重复提交同一请求）

0. 先查写法：运动句是否在前、有无幅度/速度/结束状态、有无第二个运动词。
1. 加强锚点：把运动绑到物理参照（`toward the letter` / `as she reaches the door`）。
2. 降幅度/降速：`large+fast` → `small+slow`；仍晕 → `Static`。
3. 换通道：`PushIn` 不灵 → `ZoomIn`（纯光学）或 `Truck`；别把两者写在一句。
4. 拆镜：需要两个运动就是两镜（回片型 skill 拆行）。
5. 升档：仅当"内容对、只是没执行"才升档；**升档会断续接链**，同链须同档重出。
6. 兜底：仍不过 → `Static` + 靠表演/调度，标 `motion-fallback` 进交付清单。

## 9. 与其它 skill 的边界

| 谁 | 拥有 | 本 skill 不得写 |
|---|---|---|
| `camera-direction` | 四轴、决策表、词表、`CAM:` 格式、英文运动句、E 项 | 段名/段结构、门、列、tier 定义、`canvas_*` 契约、风格锁 |
| `h3-prompt-writing` | 六段式/三段式、段名、对白/字幕/音效写法 | 选哪个运动 |
| style 包 | 渲染锁 A/B/C、负向 | 运镜 |
| 片型 skill | 步骤、门、七列、时长、续接链、装配顺序 | 运镜词表与决策规则 |

**字段级独占**：`CAM:` 这一行只有本 skill 写；h3 只负责把它放进 `[Shot N]`，不改写运动语义。

## 10. 反模式

一镜多运动；无动机运动；用 `cinematic/dynamic` 代替具体镜头；把运镜写成一串标签；说话镜上加大幅运动；竖屏大横移；把慢动作塞进运镜（慢动作不是运镜）；给 `fast` 档承诺环绕/手持爆发；为"每镜都动"而牺牲 `Static` 的呼吸。

## 11. 插件对接（dsh-short-video-studio）

- **调用点**：`story-short-generator` STEP 5（填 `CAM:` 子槽）、STEP 6（分镜「镜头语法」子块，逐字一致）、STEP 5.5（E1–E6）；`brand-promo-video-generator` 六列表第 4 列与 `short-drama-series-production` 的 8 列第 5 列（二期接入）。
- **写回位置**：镜头表「镜头描述」单元格内，`剧本依据:` 之后、`Per-Second Directives:` 之前。
- **不加**第八列、不新增人工门、不改七列/八列/六列结构。
- **默认**：新项目自动启用；项目简报记 `camera: camera-direction@<ver>`。关闭时记 `camera: none`（用户口头/改规格卡决定）并退回散文规则（不停线）。**当前没有独立的 `state` 字段承载它，项目简报就是开关**。
- **provenance**：镜头表表头与项目简报各写一行 `camera: camera-direction@<ver>`。
- **禁止**：在这里复述片型 skill 的门、列、tier 定义；禁止调用 `comfy_*` 生成工具或写提示词库（prompt 由 h3 与片型 skill 装配）。
- **证据（2026-11-18，11 镜）**：6 镜 A/B（散文基线 vs CAM 设计）+ 3 镜竖屏 + 2 镜水墨，方法是用背景光流中位数测机位运动。结论：散文臂静机位背景光流 ≈ 0.00，CAM 臂按设计的推 / 俯摇 / 拉远均有可测运动（|dy| 0.3–1.7）；竖屏 `Truck·large+fast` 会把空间整个重造（已改为 E6 直接拒），`small+slow` 稳定；水墨强手持实测能出画面 → 该条已从「禁」降为「慎用」。完整数据见 `docs/camera-direction-design.md` §7.5。
