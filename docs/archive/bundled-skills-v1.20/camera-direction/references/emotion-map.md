# 情绪 → 四轴 → 镜头参数

> **这不是情绪查表，是赋值表。** 标签只负责给四轴一个起点；真正的镜头参数由轴推出来，所以「压抑的喜悦」「颤抖的愤怒」也有解。

## 1. 四轴定义与强度

| 轴 | 范围 | 含义 | 拍摄前问自己 |
|---|---|---|---|
| arousal 唤醒 | 1–5 | 能量/紧张度 | 这一镜的心跳是快还是慢？ |
| valence 效价 | −2..+2 | 正负感受 | 观众该觉得暖，还是冷？ |
| dominance 支配 | −2..+2 | **本镜主体**的强弱（不是观众） | 谁在这场戏里占上风？ |
| intimacy 亲近 | 1–3 | 观众与被摄者的心理距离 | 观众是旁观者，还是贴在耳边？ |

强度（1–5）只作用在 arousal 上：

| 强度 | 表现 | 镜头后果 |
|---|---|---|
| 1 | 几乎不动 | `Static`，长镜，深焦 |
| 2 | 缓慢 | `slow` + `small`，允许长时间 `hold` |
| 3 | 正常叙事 | 单运动，`mid` 幅度/速度 |
| 4 | 明显 | `fast` 或 `large`（二选一），镜长缩短 |
| 5 | 峰值 | `large` + `fast`，全片只给峰值镜 |

## 2. 情绪预设（15 条常用）

| 情绪 | arousal | valence | dominance | intimacy | 首推镜头语言 |
|---|---|---|---|---|---|
| 平静 calm | 1 | 0 | 0 | 2 | `MS·50mm·eye·Static·mid·mid·hold`，深焦 |
| 温柔 tender | 2 | +1 | 0 | 3 | `CU·85mm·eye·Static` 或极缓 `PushIn·small`，浅景深 |
| 喜悦 joy | 4 | +2 | +1 | 2 | `MS·35mm·eye·Tracking·mid·slow`，暖光 |
| 期待 anticipation | 2 | +0.5 | 0 | 2 | `MCU·85mm·eye·Static` + 前景遮挡，末段微 `PushIn` |
| 紧张 tension | 4 | −1 | −1 | 2 | `MCU·85mm·eye·ShakeSlight·small·slow`，短镜 |
| 恐惧 fear | 5 | −2 | −2 | 3 | `CU·85mm·high·ShakeSlight`；允许 `dutch`（≤1/片） |
| 愤怒 anger | 5 | −2 | +1 | 2 | `WS·24mm·low·ShakeStrong·large·fast`（峰值专用） |
| 压抑 repression | 2 | −2 | −2 | 2 | `WS·35mm·high·Static`，头顶贴边，长镜 |
| 悲伤 grief | 2 | −1.5 | −1 | 3 | `CU·85mm·eye·Static` 或极缓 `PullOut·small`，负空间 |
| 决绝 resolve | 3 | −0.5 | +1 | 2 | `MCU·50mm·low·PushIn·small·slow·settle` |
| 荒诞 absurd | 3 | 0 | 0 | 1 | `WS·24mm·eye·Static` + 突兀 `ZoomIn·large·fast` |
| 敬畏 awe | 2 | +1 | −1 | 1 | `EWS·14mm·low·PedestalUp·large·slow·hold` |
| 失控 vertigo | 5 | −1 | −1 | 3 | `Zoom` 与机位反向（滑动变焦，≤1/片）；或 `RollCW`（quality） |
| 释怀 relief | 1.5 | +1 | 0 | 2 | `MWS·35mm·high·PullOut·large·slow·hold`，大景深 |
| 羞耻 shame | 3 | −1 | −2 | 3 | `CU·85mm·high·Static` + 前景遮挡，少运动 |

> 表里没有的情绪：找最接近的 2 条，四轴取加权平均，再走 §3。**不要自创镜头组合表。**

## 3. 轴 → 参数（真正干活的一层）

| 轴值 | 景别 | 焦段 | 高度 | 运动偏好 | 幅度/速度 |
|---|---|---|---|---|---|
| arousal 1–2 | `MS/MWS/WS` | 35–50 | eye | `Static` > `PushIn small` | small / slow |
| arousal 3 | `MCU/MS` | 35–85 | eye | 单运动 | mid |
| arousal 4–5 | `CU/WS`（两极） | 24/85 | low/high | `Shake`/`Tracking`/`PushIn` | large 或 fast，不同时超过一处 |
| valence 负 | 允许负空间/遮挡/背光 | 85 压缩 | 可 high | 慢 `PullOut` 或静止 | slow |
| valence 正 | 开阔、留白 | 24–50 | eye/low | `PedestalUp`/`Tracking` | mid |
| dominance + | 主体占画面 ≥1/3 | 35–50 | low | `PushIn`/`TiltUp` | small–mid |
| dominance − | 主体小、被环境压 | 24 或 85 | high | `Static`/`PullOut` | slow |
| intimacy 3 | `CU/ECU` | 85–135 | eye | 极缓 `PushIn` 或 `Static` | small |
| intimacy 1 | `WS/EWS` | 14–35 | high或eye | `Pedestal`/`PullOut` | mid–large |

## 4. 复合情绪

取两轴的**冲突项**，用镜头把它演出来：

- **压抑的愤怒**（arousal 4、dominance +1、valence −2，但角色不能爆发）→ `MCU·50mm·eye·Static` + 极缓 `PushIn·small`；把爆发留给下一秒的硬切。**运动越少，压迫越强。**
- **温柔的不舍**（valence +1、arousal 2、intimacy 3）→ `CU·85mm·eye·PullOut·small·slow·hold`：先贴近，再慢慢退开。
- **恐惧的期待**（valence −1、arousal 4、intimacy 2）→ `MCU·85mm·eye·Static`，末 1s `PushIn·small·slow` 停在门口。

## 5. 反教条（必读）

1. **同一运动可以有两种意义**：推近既可以是"接近思想"，也可以是"压迫逼近"；环绕既可以是"亲密"，也可以是"围困"。**先写剧情依据（`why`），再选形式**；写不出依据就 `Static`。
2. **情绪不是唯一输入**：信息状态、空间关系、续接方向、档位能力都可能推翻情绪偏好。冲突时优先级：**硬约束（R1–R9）> 信息/空间 > 情绪轴**。
3. **静态不是"没设计"**：`Static` 是主动选择，用来让表演、构图、声音干活。全片 `Static` 占比低于 20% 视为过度设计。
4. **不要给情绪打分**：四轴是设计工具，不是心理测量。输出里不写"情绪强度 4.2"这类伪精确值，只写 1–5 的整数与理由。
