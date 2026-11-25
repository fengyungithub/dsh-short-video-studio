# 示例（3 个，可照抄结构）

> 每个例子都给：`INTENT`（推断过程）→ `CAM` 行 → 英文句 → `Join / Watch out`。`INTENT` 是给你看的推导，不写进镜头表。

## 例 1 · 单片故事（16:9，balanced，5 镜）

剧情：Mia 在厨房接过奶奶的苹果筐，看到筐底一张旧照片，抬头。

| # | 输入（摘要） | INTENT | CAM | 英文句 |
|---|---|---|---|---|
| S01 | B01 厨房全景，奶奶在灶台 | establish / arousal 1 / dom 0 / info 空间 | `WS·35mm·eye·Static·mid·mid·hold` | `The camera holds a static shot as steam rises behind Grandma at the stove.` |
| S02 | B02 奶奶把筐递过来 | react / arousal 2 / val +1 / dom −1 | `MCU·50mm·eye·PushIn·small·slow·settle` | `The camera pushes in with small amplitude at slow speed as Grandma holds out the basket.` |
| S03 | B03 Mia 接住，筐底露出照片 | reveal / arousal 2 / info 观众未知→已知 | `MCU·85mm·high·TiltDown·small·slow·hold` | `The camera tilts down with small amplitude at slow speed onto the old photograph at the bottom of the basket, then holds.` |
| S04 | B04 Mia 抬头看奶奶 | react / arousal 3 / val −1 / dom −1 | `CU·85mm·eye·Static·mid·mid·hold` | `The camera holds a static shot as Mia lifts her eyes from the photograph to Grandma.` |
| S05 | B05 奶奶避开视线，转身 | release / arousal 2 / val −1.5 | `MWS·35mm·high·PullOut·large·slow·hold` | `The camera pulls out with large amplitude at slow speed, revealing the kitchen as Grandma turns away, then holds.` |

- `Join`：S03 停在照片上 → S04 硬切到脸（信息落到人）；S05 拉远交给下一场空镜。
- `Watch out`：S03 是 `TiltDown` 到 `ECU`，H3 容易把"照片"糊成"纸片"——英文句里带 `old photograph` 具名词。
- `E2`：五镜景别 `WS/MCU/MCU/CU/MWS` —— S02/S03 同为 `MCU`，但机位一个 `eye` 一个 `high`，不算跳切；若两镜都 `eye` 则必须改。

## 例 2 · 竖屏短剧（9:16，balanced，3 镜）

剧情：林晚把协议推给对面，对方不签，她笑了。

| # | 输入 | INTENT | CAM | 英文句 |
|---|---|---|---|---|
| S01 | B07 林晚推协议 | speak / arousal 3 / dom +1 | `MCU·50mm·low·PushIn·small·slow·settle` | `The camera pushes in with small amplitude at slow speed as she slides the agreement across the table.` |
| S02 | B08 对方把协议推回 | reversal / arousal 4 / dom −1 | `MCU·85mm·eye·Static·mid·mid·hold` | `The camera holds a static shot as the agreement slides back into frame.` |
| S03 | B09 林晚笑了 | climax（情绪峰值，非动作） / arousal 4 / dom +1 | `CU·85mm·eye·PushIn·small·slow·settle` | `The camera pushes in with small amplitude at slow speed as she smiles, settling on her eyes.` |

- `Join`：S01 推、S02 完全静止（反差就是"被打回"）、S03 再推（反攻）——**同一运动用两次，中间用 `Static` 隔开**，是短剧控节奏的常用手法。
- `Watch out`：9:16 里 `PushIn` 安全；不要改成 `Truck`（横移会把两人推出画）。
- `E3`：三条 `why` 都引了 beat；S03 的 `why` 写"笑=反攻开始"，不是"情绪很好"。

## 例 3 · 品牌短片（16:9，quality，3 镜）

剧情：香水瓶 → 空间 → 收尾。

| # | 输入 | INTENT | CAM | 英文句 |
|---|---|---|---|---|
| S01 | B02 瓶身在石台上 | establish / arousal 1 / intimacy 3 | `ECU·135mm·low·Static·mid·mid·hold` | `The camera holds a static shot on the bottle, the light moving slowly across the glass.` |
| S02 | B03 拉远露出整个空间 | reveal / arousal 2 / intimacy 1 | `WS·24mm·high·PullOut·large·slow·hold` | `The camera pulls out with large amplitude at slow speed, revealing the empty stone hall around the bottle, then holds.` |
| S03 | B04 收尾，光影落在瓶标 | release / arousal 1 / val +1 | `MCU·85mm·eye·PedestalUp·small·slow·settle` | `The camera pedestals up with small amplitude at slow speed as the last light reaches the label.` |

- `Join`：S02 拉远给"空间"，S03 升镜给"收束"，两镜运动方向不同但都朝上/后退，不冲突。
- `Watch out`：产品镜禁 `Shake`（标签文字会糊）；`quality` 才允许 `Pedestal` 的小幅慢速。
- `E6`：`quality` 档，`PedestalUp` 合法；若项目是 `fast`，S02 的 `PullOut·large` 仍可，但 S03 应降为 `Static`。

## 反例（同一场戏的错误写法）

```
CAM: MCU·85mm·eye·PushIn+Arc·large·fast·moving | why: 情绪很强
```

问题：① 一镜两个运动（R1）；② `why` 没有 beat、没有具体变化（E3）；③ 5s 镜配 `large+fast` 且非峰值（R9）；④ `moving` 收尾没有落点，下一镜无法接（R4）。正确做法：拆成两镜，或只留 `PushIn·small·slow·settle`。
