# 受控词表（CAM v1）

> 只允许用本表的词。`CAM:` 与英文句必须一一对应；不许自由散文、不许发明新词。

## 1. 景别（shot size）

| token | 中文 | 画面里装什么 | 常用焦段 |
|---|---|---|---|
| `ECU` | 大特写 | 眼睛/手指/道具细节 | 85–135mm |
| `CU` | 特写 | 头肩；情绪与反应 | 85mm |
| `MCU` | 中近景 | 胸以上；对话主用 | 50–85mm |
| `MS` | 中景 | 腰以上；动作与姿态 | 35–50mm |
| `MWS` | 中远景 | 全身 + 一点环境 | 24–35mm |
| `WS` | 全景 | 人物 + 完整空间 | 24–35mm |
| `EWS` | 大远景 | 空间为主、人物很小 | 14–24mm |

## 2. 焦段 / 机位 / 角度

- 焦段：`14 / 24 / 35 / 50 / 85 / 135mm`。14–24 夸张纵深（空间/压迫）；35–50 自然；85–135 压缩背景、浅景深（亲密/窥视）。
- 高度：`low`（机位低于视线，主体显强）、`eye`（平视，中立）、`high`（俯，显弱/显布局）、`overhead`（正俯，图形化/命运感）。
- 角度：默认 `d0°`；需要失衡时 `dutch ±3–8°`（`dutch3°`），全片 ≤1。荷兰角不是"酷"，是"地平线歪了"。

## 3. 运动（H3 §4.3 词表，唯一合法集合）

| token | H3 英文 | 物理上改变什么 | 叙事作用 |
|---|---|---|---|
| `Static` | `holds a static shot` | 无 | 让表演主导、等待、旁观、困住 |
| `PushIn` | `pushes in` | 机位沿光轴前进，透视变化、背景向外扩 | 接近思想/决定、施压 |
| `PullOut` | `pulls out` | 机位后退，边缘进新环境 | 揭示环境、疏离、结束 |
| `ZoomIn` | `zooms in` | 只改焦距，机位不动 | 光学强调、突发发现 |
| `ZoomOut` | `zooms out` | 只改焦距 | 抽离、喜剧重音 |
| `PanL/PanR` | `pans left/right` | 原地水平转，无视差 | 跟视线、逐步揭示 |
| `TruckL/TruckR` | `trucks left/right` | 水平平移，有视差 | 陪伴、沿途揭示 |
| `TiltUp/TiltDown` | `tilts up/down` | 原地俯仰 | 仰望规模、从物件揭示人物 |
| `PedestalUp/Down` | `pedestals up/down` | 机身垂直升降、朝向不变 | 揭示上下空间、状态变化 |
| `Arc` | `moves in an arc` | 绕主体弧线，背景扫过 | 重组关系、紧张或亲密 |
| `Tracking` | `tracks` | 跟随运动主体 | 陪伴行动、悬念目的地 |
| `ShakeSlight/Strong` | `shakes slightly/strongly` | 持续小幅/大幅抖动 | 主观慌乱、冲击 |
| `POV` | `POV` | 主观视角 | 代入 |
| `RollCW/RollCCW` | `rolls clockwise/counterclockwise` | 绕光轴旋转 | 失衡、权力反转 |

**幅度**：`small` / `mid` / `large`（H3：small/large，mid 省略）。
**速度**：`slow` / `mid` / `fast`（H3：slow/fast，mid 省略）。
**收尾**：`settle`（缓停）/ `hold`（停住）/ `continue`（持续交接下一镜）/ `moving`（保持速率收尾）。

## 4. 词 → 英文句的展开

| CAM token | 英文句（示例） |
|---|---|
| `PushIn·small·slow·settle` | `The camera pushes in with small amplitude at slow speed toward the folded letter, settling as her fingers stop.` |
| `PullOut·large·slow·hold` | `The camera pulls out with large amplitude at slow speed, revealing the empty doorway behind her, then holds.` |
| `Arc·large·slow·hold` | `The camera moves in an arc around the two of them with large amplitude at slow speed, holding on her face at the end.` |
| `Static·hold` | `The camera holds a static shot as the runner exits the frame.` |
| `ZoomIn·large·fast·settle` | `The camera zooms in with large amplitude at fast speed, settling on the name written on the page.` |

规则：

1. **一句一个运动**。`PushIn` 与 `ZoomIn` 不混写（dolly≠zoom：推有视差，变焦没有）。
2. 运动句放**句首或紧跟构图**，不要放段尾（段尾会被当可选项）。
3. 写**结束状态**（`settling / then holds / continuing into the next shot`），否则模型会自己漂。
4. 中文侧只出现在 `why`，不进英文句。

## 5. 禁用写法

| 禁止 | 原因 | 改写 |
|---|---|---|
| `cinematic camera` / `dynamic shot` / `beautiful angle` | 无像素含义 | 写景别+运动+幅度 |
| `dolly in, orbit, zoom` 三连 | 模型取混合或振荡 | 只留一个 |
| `slow motion` 放进运镜 | 慢动作不是运镜 | 放动作/后期，运镜槽不写 |
| `zoom in and push in` | 模型跟句首词，两个都做不好 | 二选一 |
| `no pan, no tilt` 写进 H3 六段式 | 负向在 H3 里不可靠 | 只在独立模式的 `Camera:` 兜底句里用 |
| 只写 `PushIn` 不写幅度/速度 | 模型默认"随便推一点" | 至少给幅度或速度之一 |

## 6. 兜底禁止句（仅独立模式 / 自由格式，不进 H3 六段式）

模型不听话时，可在 prompt 末尾加一句**只禁运镜**的话（点名操作，不点名物体）：

```
Camera: one move only — a slow dolly in along the lens axis. The camera does not pan, tilt, zoom, orbit, roll, or shake.
```
