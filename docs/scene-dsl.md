# 场景语义 DSL（`scene_dsl_v1`）契约

> **一句话**：用「关系」描述一场戏的 3D 白模，编译器把关系解成 Topview `node batch` 的坐标。
> 代码：`lib/scene-dsl.js`（纯函数）+ `scripts/scene-dsl.mjs`（CLI）。示例：`examples/scene-dsl/teahouse.json`。
> 背景：对比见 [pipeline-v2-theory.md](./pipeline-v2-theory.md) §4；实测见画布 EXP-3D-01 / 回归卡。

---

## 1. 为什么不是「让模型直接写 node」

- **模型判关系准、判绝对坐标不准**。`against`/`on`/`hang` 是它能判对的东西；`x=2.85, z=-1.3` 不是。
- **几何计算应下沉到代码**：开口扫掠（墙 → 左右段 + 窗下 + 过梁 + 窗棂）、贴墙对齐（含半墙厚）、叠放高度、悬挂中心、沿边排布——这些手算一次错一次。
- **要能报字段级错误**：`walls.N.openings[0].sill` 必须 < 窗高；纯 JSON schema 只能报类型错。
- **要能 diff / 回归**：同一份 DSL → 同一份 changes → 同一指纹。

这与 dramaclaw `SceneBlockoutDSL` 的立场一致：**模型写程序，编译器确定性解算，从不执行模型输出**。

---

## 2. 顶层形状

```json
{
  "units": "m",
  "room": { "w": 6.4, "d": 6.0, "h": 3.0, "wallThickness": 0.14 },
  "walls": { "N": {...}, "S": {}, "E": {}, "W": {...} },
  "ceiling": true,
  "props": [ ... ],
  "cameras": [ ... ],
  "overview": { "height": 5.9, "fov": 60 }
}
```

坐标：米；**+x 东、+y 上、+z 南**；原点 = 房间中心地面。
墙体：内表面贴房间边界、向外加厚（房间内部严格 `w×d`）——与手写蓝图「墙在房间内」不同，这是有意的。

## 3. 墙与开口

```json
"walls": {
  "N": { "openings": [{ "kind": "window", "w": 2.4, "h": 1.2, "sill": 1.0, "at": 0.5, "bars": "4x4" }] },
  "W": { "openings": [{ "kind": "door", "w": 1.0, "h": 2.1, "at": 0.667, "panel": "half-open" }] }
}
```

| 字段 | 规则 | 编译结果 |
|---|---|---|
| `kind` | `window` / `door` / `opening` | door 默认 `sill=0`，window 默认 `sill=1.0` |
| `at` | 0..1，沿墙比例（默认 0.5） | 中心 = `at*L - L/2` |
| `sill` + `h` | `sill+h ≤ room.h` | 开口上方生成过梁，下方（sill>0）生成窗下墙 |
| `bars` | `"列x行"`（1..12） | 生成 `(列-1)` 竖棂 + `(行-1)` 横棂 |
| `panel` | `closed` / `half-open` / `open` | 生成门扇（半开绕铰链转 35°/70°） |

墙被开口切成若干段，节点 id 可预测：`wall-N-seg-0`、`wall-N-open-0-below`、`wall-N-open-0-above`、`wall-N-seg-end`、`win-N-0-v1`、`door-W-0`。

## 4. 道具摆放（只写关系）

| 摆放 | 写法 | 编译器做什么 |
|---|---|---|
| 房间中心 | `"at": "center"` | (0,0) |
| 绝对位置 | `"at": [x, z]` | 直接用 |
| 贴墙 | `"against": "E", "along": 0.154` | 外缘贴内墙；`along` 是沿墙比例 |
| 叠放 | `"on": "stove"` | 底座 = 被叠件顶面；x/z 默认对齐，可 `at`/`shift` 覆盖 |
| 悬挂 | `"hang": { "wall": "E", "at": 0.28, "y": 1.9 }` | 壶身中心 = y，自动加挂钩 |
| 沿边排布 | `"near": "table", "side": "S", "n": 2` | 沿支撑件某边等距放 n 件（id 加 `-1/-2` 后缀） |
| 抬升 | `"y": 2.8` | 底座抬到 y（横梁/灯泡/壁架） |
| 微调 | `"shift": [dx, dz]` | 在解出的位置上加偏移 |

支持的 `kind`：`table / stool / counter / stove / wok / kettle / cabinet / shelf / beam / bulb / box / cylinder`。
每个 kind 有默认尺寸（门高 2.1、桌面高 0.75 级、凳高 0.45），可被 `size`/`h`/`r` 覆盖。

## 5. 相机

```json
{ "id": "A", "from": [0, 1.55, 2.7], "look": "N", "fov": 42, "primary": true }
{ "id": "B", "from": [-2.1, 1.7, 0.8], "lookAt": [2.3, 0.95, -1.9], "fov": 38 }
```

- `look` ∈ `N|S|E|W`：瞄向该墙中心（默认 `lookY=1.3`）；`lookAt` 直接给目标；二者只能给一个。
- **`fov` 是垂直视场角**（Topview 口径，12..120）。16:9 下 `hfov ≈ 2·atan(tan(fov/2)·16/9)`。
- 位置与目标重合 → 编译期报错（会渲成空白）。
- `overview` → `cam-overview`（俯视；高度低于房高会给 warning：会被顶挡住）。

## 6. 编译产物

```json
{ "ok": true, "errors": [], "warnings": [], "changes": [ ... ], "fingerprint": "f7d1bc16eefa2a91",
  "stats": { "primitives": 38, "cameras": 3, "props": 13, "wallSegments": 9, "dslBytes": 1385 } }
```

- `changes` 直接喂 `node batch`；**超过 64 条自动分批**，每批读最新 `sceneSequence`。
- `fingerprint` 是语义内容的 sha256 前 16 位：可用于「同场景跨集复用」的版本判断。
- 上限：原语 ≤ 64（单批），props ≤ 40。

## 7. 命令

```bash
npm run scene:dsl:selftest                                   # 44 项规则自测
npm run scene:dsl -- --dsl scene.json                        # 只编译
npm run scene:dsl -- --dsl scene.json --json                 # 完整 changes
npm run scene:dsl -- --dsl scene.json --apply --project DIR  # 真建场景（自动分批）
```

## 8. 已知边界

1. **只支持矩形房间 + 正交墙**。斜墙 / 弧形 / 多层要拆成多场或用 `box` 手摆。
2. **没有人物**。演员走位仍走 `blockout-3d` 的 `actors` 蓝图（Topview 人形 + 121 静态姿势）。
3. **不解决「不存在的墙」**：没建模的家具/墙段在换机位时不会出现——这是作者化的固有代价。
4. **窗棂/门扇会改变渲染轮廓**：与手写蓝图对比时，边缘差异有一部分是 DSL「更接近参考图」，不是回归误差。
