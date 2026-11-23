---
name: blockout-3d
description: 3D 白模预演（blockout / previz）能力：把地理卡的 3D 蓝图建成 Topview 场景，渲「代表帧」与每镜白模视频，跑数值（evaluate / inspect）与抽帧检查，产出片型 skill 可直接消费的产物与场景指纹。触发词：白模、3D 预演、blockout、previz、站位、机位、空间对账、代表帧、改白模。只做预演：不生成成片、不写剧本、不替片型 skill 出角色 / 场景卡、不新增人工门。片型流程内被调用时，取代官方 topview-3d-cli skill 的流程部分（不使用其阶段边界与外呼生成），只沿用其 references 知识。
---

# 3D 白模预演（blockout-3d）

> 这个 skill 只回答一个问题：**这场戏的空间怎么变成可渲、可测、可复用的 3D 白模，以及白模产物怎么交给片型流程。** 它不做片型流程、不批准卡片、不生成成片。

## 0. 定位与边界

- **能力型 skill**：片型 skill 在固定步骤加载（`storyboardMode='blockout3d'`），也可被用户直接调用（"先做白模看看空间""这条镜头的白模改一下"）。
- **拥有**：蓝图契约、建场 / 相机 / 渲帧 / 检查、场景指纹、失败降级、官方知识索引。
- **不拥有**：镜头表结构、人工门与批准、tier、画布 / 生成工具契约、角色卡 / 场景卡设计——这些归片型 skill。本文只提供「代表帧 + 派生配方」，卡由片型 skill 出并批准。
- **与官方 `topview-3d-cli` skill 的关系**：只沿用 `references/official/` 的知识；**不采用它的流程**——不逐阶段问"要不要继续到下一阶段"、不走它的 Stage 10 外呼生成、不强制 BOM 必填。两者冲突时以本文为准。

## 1. 何时用 / 不用

**用**：
- 片型 skill 的 `storyboardMode='blockout3d'`（空间调度高风险：同场多镜、走位、上下阶、穿门、隔窗看、运镜复杂）；
- 用户直接说"建白模 / 3D 预演 / 先看空间 / 白模重渲"。

**不用（回片型 skill 的 text / pencil）**：
- 单镜插入 / 反应 / 特写、纯氛围空镜——没有空间跨度，白模收益低；
- 地理卡没有 3D 蓝图；
- 本机没有 Topview CLI / Chromium，且用户不接受降级；
- 用户明确只要快。

## 2. 依赖与许可

| 依赖 | 要求 | 说明 |
|---|---|---|
| `topview-3d-cli` | **0.1.8**（pin） | `doctor --json` 的 `ok` 为真才继续；CLI 装在共享环境，不要在项目里建 venv |
| Node | ≥ 20.6 | CLI 的渲染器与 bake 都是 Node |
| Chromium | Playwright headless shell | 首次 `topview-3d-cli browser ensure`；渲帧与 `inspect views` 必需，`bake` / `document apply` 不需要 |
| Python | ≥ 3.11（CLI 运行环境） | 版本不足时先装 CLI 环境 |
| ffmpeg | 编码白模视频 | 帧序列 → 24fps mp4 |

**许可**：官方代码与文档 Apache-2.0；内置角色 / 姿势 CC-BY-4.0——成片需署名 "© Topview, CC BY 4.0"，或换成自有资产。`references/official/` 为只读 vendor，升级时整目录替换，不要手改。

**依赖解析与安装（先看这个）**：

```bash
npm run topview:doctor          # 打印实际解析到的 CLI / director-cli + doctor 结果
npm run topview:doctor -- --json
```

解析顺序（`lib/topview.js`）：

1. `TOPVIEW_CLI`（显式；指向不存在的文件会报错，不静默回退）
2. `PATH` 上的 `topview-3d-cli`
3. 共享安装 `~/.local/share/topview-3d-cli/venv/bin/topview-3d-cli`（Windows：`%LOCALAPPDATA%\topview-3d-cli\venv\Scripts\`）
4. 本仓库开发回退 `<repo>/.tmp-topview/venv/bin/topview-3d-cli`

**相机运镜（bake）**另需 Node 的 `director-cli`：`TOPVIEW_DIRECTOR_CLI` → `<repo>/.tmp-topview/topview-3d-builder-main/editor/packages/director-cli/cli.mjs`。**pip 包不含 bake**，只有完整 checkout 才有；缺它时场景 / 代表帧 / 白模视频仍可用，`blockout:cams --apply` 不可用。

安装（完整 checkout，官方脚本；pip 包不够）：

```bash
git clone https://github.com/topviewai/topview-3d-builder ~/tools/topview-3d-builder
cd ~/tools/topview-3d-builder && ./scripts/install.sh
export TOPVIEW_CLI="$HOME/.local/share/topview-3d-cli/venv/bin/topview-3d-cli"
export TOPVIEW_DIRECTOR_CLI="$HOME/tools/topview-3d-builder/editor/packages/director-cli/cli.mjs"
# 或把 CLI 软链到 PATH：ln -s "$TOPVIEW_CLI" ~/.local/bin/topview-3d-cli
```

> 本仓库的 `.tmp-topview/` 只是**开发回退**（gitignore，换工作区/清理后会消失）；生产或换机器请用共享安装 + 两个环境变量，并先跑 `npm run topview:doctor` 确认 `doctor: ok`。

**本插件封装**（脚本在插件仓库，不在本 skill 目录）：

```bash
npm run blockout:build   # 蓝图 → 场景（set / cast 分阶段、staging 机位、鸟瞰机位）
npm run blockout:cams    # CAM 行 → 相机 + 运镜（bake → 重定向 → document apply）
npm run blockout:still   # cam-staging 渲一帧（代表帧）
npm run blockout:actors  # IN → OUT 根位移关键帧（fcurves）
npm run blockout:check   # evaluate + inspect views → 检查报告（ok / blocking）
npm run blockout:film    # 逐镜渲帧 → ffmpeg → mp4（--check-report 校验后才渲）
```

每个脚本都有 `--selftest`，改动后先跑它。

## 3. 输入契约

### 3.1 地理卡的 3D 蓝图

画布「空间地理卡」文本节点里要有一个 `json` 围栏块：

```json
{
  "units": "m",
  "boxes": [{"id": "floor", "x": [-5, 5], "y": [-0.12, 0], "z": [-5, 5], "label": "地面"}],
  "cylinders": [{"id": "bamboo-1", "x": 3.6, "z": -4.2, "r": 0.06, "y": [0, 3.2]}],
  "actors": [{"id": "scholar", "character": "Man", "x": 0, "z": -3.9, "yaw": 180, "pose": "a3d_pose_loco-walk-fwd"}],
  "overview": {"height": 9, "fov": 60}
}
```

- 单位米；**+x 东、+y 上、+z 南**；原点 = 场景中心地面。
- `boxes` 三个轴都用 `[min, max]`（`max > min`）；`cylinders` 用 `x / z / r / y`；`actors` 用 `character`（`Man` / `Female` / `Youth` / `Child`）+ `yaw`（度）+ `pose`（内置 121 个**静态**姿势；走路用 `a3d_pose_loco-walk-fwd`，是"一步定格"，不是循环）。
- `overview` 是**鸟瞰检视机位**，只用于体检和给人看布局，**不能当场景卡或代表帧**。
- `id` 只能 `[A-Za-z0-9_-]{1,128}` 且不重复；节点总数 ≤ 64（Topview `node batch` 上限）。
- **代表帧机位（`staging`）**：想显式指定就加

  ```json
  "staging": {"lens": "50mm", "height": 1.6, "from": [2.4, 1.8], "lookAt": "window-hole", "note": "本场以 MS/MCU 文戏为主"}
  ```

  `lib/blockout.js` 已解析：`lens`（→ 垂直 fov）、`height`、`from`（`[x,z]` 或 `n/s/e/w/ne/nw/se/sw`）、`lookAt`（地标 id 或 `[x,y,z]`）。`blockout:build` 会据此自动生成 `cam-staging`；没给 `staging` 时才按 §4.2 手工加，**不许默认一张广角**。
- **没有蓝图就不能走 `blockout3d`**：补蓝图，或让片型 skill 改回 `text`。

### 3.2 镜头表

- 每镜 `CAM:` 行（由 `camera-direction` 产出，受控词表）；缺它 → 机位靠启发式，**必须 warning**。
- 人物 `IN → OUT`（层级 / 站立面 / 朝向 / 手持道具）；蓝图里的 `actors` 坐标必须与它对得上，否则白模表达的是另一套站位。
- `续接` 列（`起链` / `接 S0x` / `硬切` / 锚定）——白模本身不表达续接，但相机与人物起点要对得上。
- 时长（`length` 帧 / 24fps，124 ≈ 5.17s）。

### 3.3 画幅与尺寸

- **白模视频**与目标档**逐像素同尺寸**：`fast` 832×480；`balanced` / `quality` 1344×768（16:9）。竖屏按画布比例翻转。⚠ 这条**只适用于白模视频**（它走 `ref_videos`，尺寸与档位无关但时长受约束）；**代表帧的尺寸另按 §4.2 的图片档位口径**——两者不要混同。
- 白模视频 2–15s（进 `ref_videos` 的硬约束）；我们的镜头 124 帧 ≈ 5.17s，正好在区间内。
- 分辨率与画幅由片型 skill 的画布配置决定，本 skill 不自定。

## 4. 构建（顺序不可换）

### 4.1 建 set：墙 / 开口 / 地标 / 道具（**先不放人**）

```bash
npm run topview:doctor          # 先确认解析到的 CLI 与 doctor 状态
topview-3d-cli project init <dir>
npm run blockout:build -- --card <地理卡导出文件> --no-actors --aspect 16:9               # 只看转换（不落盘）
npm run blockout:build -- --card <地理卡导出文件> --no-actors --project <dir> --apply      # 只建 set
```

`--no-actors` 只下墙 / 开口 / 地标 / 道具 + 鸟瞰机位（蓝图里的 `actors` 先跳过）；代表帧必须在无人物时渲，所以**先 set、后 cast**。

- `blockout:build` 默认只做转换、不落盘；真建用 `--apply`。CLI 原生命令按官方纪律先 `--dry-run`，写完 `document get --summary` 复核。
- 脚本会自动加**鸟瞰检视机位** `cam-overview`（官方要求每个场景一个 `layout_overview`）。
- **为什么先不放人**：代表帧与场景卡必须无人物；把 cast 放到 §4.3。

### 4.2 加 staging 机位，渲「代表帧」：无人物、无文字

代表帧是**本场主景别**的定场帧，只服务两件事：给片型 skill 做场景卡的 i2i 源；给人和模型一个"这间房长什么样"的基准。

- 机位规则：**不是**某一镜的故事机位，也不是鸟瞰。文戏 / 对话场用 `MS` 或 `MCU`、平视 50mm；环境建立场用 `WS`、24–35mm、略高。目标是**保住 2–3 个关键地标**（窗、门、矮墙、台座…），而不是好看。
- **蓝图给了 `staging` 就自动生成 `cam-staging`**：`blockout:build` 会按 `lens`/`from`/`lookAt` 算出机位并一起下（`--no-actors` 阶段也会下）。没给 `staging` 时才手工加相机（`camera.json` 用 `add_camera`，`view.mode=world` + `fov`；`presetId` 可留 `forty-five`）。
- 渲一帧。**尺寸按 STEP 0 图片档位的默认目标面积 × 画布比例反解**（32 对齐、面积守恒），不是固定 1344×768：`balanced`≈1.03 MP（16:9 → 1344×768；9:16 → 768×1344）、`quality`≈2.36 MP（16:9 → 2048×1152；9:16 → 1152×2048）。原因：**场景卡走 i2i，实际分辨率 = 代表帧分辨率**（image2image 跟随参考图，`area`/`long_side` 不生效）——代表帧渲小了，STEP 0 选的 quality 图片档对卡完全不生效（钳制，见 §7）。片型 skill 把画布比例与图片档位传进来。**CLI 的尺寸上限未实测**：渲完以产物实际像素记账（`canvas_add_media` 后核对节点记录），CLI 若内部夹取到更低尺寸，如实记进场景工程卡 `warnings` 并告知片型 skill（卡的清晰度上限由此决定）：

  ```bash
  npm run blockout:still -- --project <dir> --camera cam-staging \
    --width <按档位面积反解的宽> --height <对应高> --out /tmp/plate.png
  ```

- 登记成画布图片节点（默认拷贝进 `canvas/<sid>/`）：

  ```text
  canvas_add_media(
    path='/tmp/plate.png', title='代表帧 · <场景>', group='预演',
    params={role:'scene_plate', cameraNodeId:'cam-staging', documentSha256:'<blockout:still 输出里的 sha>'}
  )
  ```

- **clean plate**：无人物、无文字、无标注、无箭头。给模型看的和给人看的要分开——带标注版只给人看，绝不进 i2i / 生成。
- 检查后再进 §4.3；代表帧不合格就改机位或改蓝图，**不要用 prompt 去修几何**。

### 4.3 加 cast：人偶 + 静态姿势

```bash
npm run blockout:build -- --card <地理卡导出文件> --only-actors --project <dir> --apply
```

`--only-actors` 只加人物（`add_library` + 姿势编译，姿势编译需要 Chromium），不会重复加已经存在的墙 / 道具；如果不给 `--no-actors` / `--only-actors`，首次建场会一次下齐 set + cast；已经建过 set 的工程只能用 `--only-actors`，否则会重复 add。

- 姿势只从内置 121 个里选（`topview-3d-cli pose catalog`，或 `asset search <关键词> --kind pose`）；**复制 id，不要臆造**。
- **没有动作库**：走路 / 跑步 / 打斗都是**静态姿势**；肢体不会动。要表达"从 A 到 B"，只能给根节点关键帧（`transform.position` / `rotation`，见 §4.6 与官方 `references/official/edit.md`），而且那仍然是"滑步"，要在产物里如实标注。
- 摆位优先于选姿势：先落坐标与朝向，再挑姿势；姿势不能弥补错误的空间关系。

### 4.4 加故事相机与运镜（CAM 行 → 相机）

```bash
npm run blockout:cams -- --project <dir> --apply \
  --shots "S01:cam-s01:<CAM行>:<人物x,y,z>:<yaw>:<镜头毫秒>;S02:…"
```

它一次做完：`add_camera` → `bake` 运镜 → **重定向成精确米数** → `document apply`。

> **两个实测坑（必须知道，所以不要手工 bake）**：
> 1. `bake` 的 `config.distance` 是**相对倍率不是米**（实测约 ×3.9），而且相机沿视线移动会把高度一起带走——`small` 幅度写 0.6 实际推了 2.4m 还下沉，`mid` 写 1.4 直接推 5.3m **穿进人物**。脚本保留烘焙的时间轴与缓动，只把位置端点改成「水平推 N 米、高度不变」，并夹到「到主体距离 − 0.35m」。
> 2. **提前结束 clip 会让相机弹回基础位姿**（实测 3.6s 后画面瞬回起点）。所以 `settle` 不能靠缩短 clip 实现，而是让 **clip 覆盖全镜、关键帧在 70% 处收住**。

- 跑完自查：`document get` 里每个相机只有**一段** clip（同一相机挂两段时渲染只用第一段），且 `frameStart=0 / frameEnd=全镜帧数`。
- `RollCW / RollCCW` 没有对应预设 → 降级为静态 + warning，要么改 `Arc`，要么接受静止。
- `node scripts/cam-to-topview.mjs` / `npm run spatial:cam` 只用来**查参数或自测**，不落库。

### 4.5 渲白模视频

```bash
# 先检查（fail 0 才渲）：数值 + 每个相机渲一帧
npm run blockout:check -- --project <dir> --camera cam-s01 --camera cam-s02 --primary cam-s01 \
  --frames 0,62,124 --out /tmp/check.json

# 渲白模视频；把检查报告一并传入（过期 / 不通过会被拒）
npm run blockout:film -- --project <dir> \
  --shots "S01:cam-s01:0-124,S02:cam-s02:0-124" --out-dir /tmp/blockout --session <sessionId> \
  --check-report /tmp/check.json
```

- `blockout:check` 的 `ok=true` 才允许渲；报告带 `sceneSequence` 与 `documentSha256`，场景改过后旧报告会被 `blockout:film` 拒绝（`--skip-visual` 只做数值，适合快速迭代）。**`--session`（生产落画布）不带 `--check-report` 会被直接拒绝**；只有 dry-run / 不落画布的试渲才允许不带。
- `blockout:film` 会打印 `documentSha256` 与 `sceneSequence`——把它们连同 `blockout=true / shotId` 一起写进白模节点 params（用 `canvas_add_media` 的 `params`），否则批准无法区分重渲前后的版本。
- 每批 ≤9 帧（Topview 硬上限）→ 按取样帧数反解编码帧率 → 24fps mp4。
- 一个物理场景**一个工程**，多机位不拆工程；渲染时按 `(cameraNodeId, sceneSequence)` 过滤，**不同 seq 的帧不能混**（混了会穿地 / 看天）。
- 产物是 **clean plate**：无文字、无标注、无水印。

### 4.6 人物位移（可选，默认不做）

有走位的镜，白模若只给"站在终点"会和 prompt 的"走过去"冲突。两种处置，二选一并写进报告：

1. **加根位移关键帧**（整体平移 / 转向，姿势仍是定格）：
   ```bash
   npm run blockout:actors -- --project <dir> --apply --scene-sequence <当前 seq> \
     --moves "scholar:<x0>,<z0>:<x1>,<z1>:<yaw0>,<yaw1>:0-124:linear"
   ```
   坐标由镜头表 `IN → OUT` 翻译成世界坐标（参考地理卡蓝图）；`fcurves.set` 是**整节点替换**，脚本会按节点一次写全 x/z 位移与 yaw。写完用 `blockout:check` 看首 / 中 / 末，确认人物没有走进相机（终点离故事相机太近会变成大特写）。
2. **不加**，白模只表达站位与机位；在报告里写"本镜的位移不在白模内"，由片型 skill 在 prompt 与自检里承担。

## 5. 检查（先数值、后视觉；unknown 不算通过）

### 5.1 渲前（秒级，必须 fail 0）

```bash
# 一键：evaluate + inspect views（每相机渲一帧）+ 报告
npm run blockout:check -- --project <dir> --camera cam-s01 --camera cam-s02 --primary cam-s01 \
  --frames 0,62,124 --out /tmp/check.json

# 只看数值（不渲，秒级）
npm run blockout:check -- --project <dir> --skip-visual
```

- 阻断项：非有限坐标 / scale 非正 / 道具穿地 / `MESH_BELOW_GROUND` / 视图 `renderStatus≠complete` / `blank` / 场景 `stale` / 没有任何相机。
- 只警告：`ORIGIN_OUTSIDE_FRUSTUM`（道具出画属正常）、地板共面、角色 origin 穿地（坐姿误报）、`BOX_*` 几何 warning。
- **`ok=true` 才允许渲白模视频**；不通过就改场景参数，不要靠改 prompt 救。报告里的 `blocking` / `warnings` 要抄进「几何校验」节点。

### 5.2 渲后（必须打开 PNG 看）

```bash
topview-3d-cli inspect views <dir> --camera cam-s01 --camera cam-s02 --primary cam-s01
topview-3d-cli renders list <dir>            # 或 renders show <dir> <runId> --frame N
```

- `blockout:check` 已经跑了 `inspect views` 并把每张 PNG / contact sheet 路径写进报告；但**报告不等于看过**——官方纪律：**没打开过的 PNG 不算视觉证据**；`unknown is not a pass`。
- 逐镜看首 / 中 / 末：构图对不对、人有没有出画、运镜方向对不对、遮挡关系对不对。
- 代表帧检查 3 条：① 2–3 个关键地标在画面里；② 无人物 / 无文字 / 无标注；③ 与蓝图（墙 / 开口位置）一致。
- 把结论与证据路径写进一份「几何校验」文本节点（片型 skill 会把它并入审阅）；**不要只留在对话里**。

### 5.3 场景指纹

- 每次 `apply` 后 `sceneSequence + 1`；`blockout:still` / `blockout:film` / `blockout:check` 都会从 `document get` 算出 `documentSha256`（`lib/blockout.js` 的 `documentFingerprint`）。**同一阶段内的输出一致；代表帧在 set 阶段、白模在加完 cast/相机之后，两者 sha 本来就不同**——不要把「同源」误读成「sha 相同」。
- 改了蓝图 / 道具 / 人物 / 相机，都必须重渲白模；旧指纹的白模不能再用。

## 6. 产物契约

| 产物 | 形态 | 必须带的字段 |
|---|---|---|
| **场景工程卡** | 文本节点 | `path` / `sceneSeq` / `documentSha256`（取自 `blockout:check` / `still` / `film` 输出）/ `renderer`（CLI 版本）/ `warnings` |
| **代表帧** | 图片节点（或文件） | `role='scene_plate'` / `cameraNodeId='cam-staging'` / `sourceProject` / `documentSha256` |
| **白模视频** | 视频节点（每镜一支） | `blockout=true` / `shotId='Sxx'` / `cameraNodeId` / `frames`（取样数）/ `fps=24` / `sceneSeq` / `documentSha256` / `renderer` / `warnings` |

- **落画布**：用 `canvas_add_media(path, title, group, nodeId?, kind?, params?, copy?)` 把代表帧 / 白模 mp4 登记成画布节点（默认拷贝进 `canvas/<sid>/`，同 kind 节点：`image` / `video` / `audio`）。`params` 里带齐上表字段；`blockout:film --session` 产出的 mp4 也可用 `copy=false` 直接引用。**落完核对节点的 kind 与 params**，不要只说文件路径。
- **时长以 ffprobe 实测为准**：`frames` 是取样数（如 32），不是交付帧数；用 `frames/fps` 推时长会把 5.17s 误判成 1.33s。
- **失效链**：蓝图改 → 白模指纹变 → 旧批准作废 → 重渲；镜头表改 → 相机要重跑（白模随之重渲）；只改提示词不影响白模。

## 7. 与场景卡、生成的关系

- **白模是几何投影，场景卡是美术投影**：白模管"人在哪、墙在哪、镜头怎么走"，场景卡管"表面 / 材质 / 光色 / 地标外观"。两者必须**同源**（同一 3D 工程、同一套墙/开口：代表帧取自 set 阶段的 `cam-staging`，白模取自同一工程加 cast/相机后的状态）。**同源 ≠ sha 相同**：set 阶段与最终阶段的 `documentSha256` 本来就不同；只有改了 set 几何，才需要两边都重做。
  - **几何权威不在这张卡**：进生成时几何由 `<Video 1>`（白模）+ 地理卡蓝图 + `geographyGate` / `spaceGate` 三重锁定，场景卡在几何上是**冗余的第二道锁**。它被要求"不许改建筑"是防御性重复，不是唯一锁——所以**卡的美术自由度可以放开**（见下面的配方 v2）。⚠ 前提：该镜同时传了白模 `ref_videos`；L1 纯文生图路线（没有白模进生成）不适用放松。
- **代表帧 → 场景卡（i2i）配方 v2**（正面锁定清单 + 授权式美术任务；替代旧版"Change only the surface and light"的 retexture 口径）：
  ```text
  Source: a grey 3D blockout still of <场景>（<本场主景别>, camera cam-staging）.
  Task: art-direct this into a <风格> environment plate for <本片>.

  HARD LOCK — geometry & identity, keep exactly as laid out:
  - <逐条正面列出：哪面墙有什么开口、在画面哪一侧、占画面高度比例；地标在画面里的位置；地面层级>
  - Same camera height, same lens, same horizon line.
  These facts are verified against the 3D set: do not relocate, resize, add or remove any
  architectural element or opening.

  ART DIRECTION — this is the job, decide it, do not average it:
  - Surface: at least 3 named materials with their texture and wear (e.g. <wet bluestone>,
    <oxidised brass>, <cracked plaster over brick>).
  - Light: at least 3 sources with direction, colour temperature and hardness.
  - Furnishings & life: add 4–8 props that explain who lives/works here and what time it is;
    props must not occlude the HARD LOCK items.
  - Atmosphere & palette: <time of day / weather / air>, one dominant hue + one accent hue,
    mood in one sentence. Take the art direction from the approved direction sheet（美术方向卡）.

  Do NOT copy the blockout's flat grey shading or sky-blue background — replace them entirely
  with the materials and lighting above.
  No people, no figures, no silhouettes, no hands. No text, no watermark, no border, single image.
  ```
  读法：**HARD LOCK 是白名单**（逐条正面陈述"什么必须原样"），其余一切默认开放；ART DIRECTION 写成**带最低数量的任务**而不是许可——"可以改材质光影"这种泛泛授权实测不产出内容，"≥3 材质 / ≥3 光源 / ≥4 陈设"才产出。灰调必须**点名 + 正向替代**（只否定不给替代方案，模型会保留低频色先验 → "像给灰盒上色"）。
- **卡的实际分辨率 = 代表帧的分辨率**：`image.image2image` 的实现跟随参考图（policy=follow-input），`area` / `long_side` 不生效——**想要高清卡，高清必须渲在代表帧上**。代表帧尺寸按 §4.2 的目标面积口径渲。
- **实测结论（实验 2）**：i2i 没把灰调带进成品卡；但卡会把**景别**一起带进生成——广角 3/4 板会把 MCU 镜拉宽。所以：
  - staging 机位要按**本场主景别**定，不要随手一张广角通吃；
  - 片型 skill 按**镜别距离**决定这一镜要不要把卡放进参考图：同景别 / 差一级 → 放；差两级以上（WS 对 CU）→ **不放**，只传角色卡（当前建议；实验 2 只覆盖 MCU 单镜，不是定论）；
  - prompt 里的"构图以白模为准"压不住卡的影响，**源图才是决定因素**。
- **生成侧分工**：`<Video 1>` = blocking / 机位 / 运镜权威；`<Picture N>` = 表面 / 光色参考。参考视频是软约束，生成后仍要抽帧自检。
- **人物**：白模里是静态姿势，**不表达表演**，也不保证肢体动作。有走位 / 动作的镜按 §4.6 处理；白模帧**不要**当 i2v 首帧（会把灰盒质感带进成片）。

## 8. 失败与降级

| 失败 | 检测 | 处理 |
|---|---|---|
| CLI 未安装 / 版本不符 | `doctor --json` | 不提供 `blockout3d` 或提示安装；片型 skill 回 `text` |
| Chromium 缺失 / 装不上 | `doctor` / 渲染报错 | 仍可 `bake` / `apply`，但**不能渲** → 回 `text` 并说明原因 |
| 没有 3D 蓝图 | 地理卡无 json 块 | 不允许 `blockout3d`；补蓝图或回 `text` |
| 缺 `CAM:` 行 | 镜头表无 CAM | 启发式机位 + warning；白模可能构图不符 |
| 缺 `staging` | 无 `cam-staging` | 按本场主景别在 §4.2 手工加相机；**不许默认一张广角** |
| 人物穿地 / 悬浮 | `inspect nodes` / `evaluate` | 先改坐标 / 支撑面，不改 prompt |
| 改了场景没重渲 | 重新登记后节点上的 `documentSha256` / `sceneSeq` 变 | 重渲 + 重新登记；**不重渲时门无法感知**，这是流程纪律 |
| 白模 >15s | ffprobe | 超 `ref_videos` 区间：截短或分镜 |
| 检查报告过期 / 未通过 | `blockout:film --check-report` 读 `ok` / `project` / `sceneSequence` | 重跑 `blockout:check`；场景改过必须重跑 |
| 人物走进相机 | 检查抽帧 / 报告 | 终点离故事相机太近 → 改 `moves` 的终点或机位 |
| 渲染在 agent sandbox 里失败 | 官方 doctor 提示 | 请用户批准在沙箱外跑渲染；不要自造替代渲染器 |

**降级不停线**：任何一步失败都先保住片型流程（回 `text` / `pencil`），把失败原因与已做产物写进交付清单，不要用"假白模"或"静态截图"充数。

## 9. 禁止

- 不写镜头表结构、不定义人工门 / 批准、不定义 tier、不复述画布与生成工具契约（归片型 skill）。
- 不承诺肢体动画 / 走跑循环；不把静态姿势说成"表演"。
- 不把鸟瞰图当场景卡或代表帧；不把带文字 / 标注的图给模型。
- 不把白模帧当 i2v 首帧；不在同一工程里混不同 `sceneSequence` 的帧。
- 不用 prompt 去"修"几何问题（墙错位、人物穿地只能改场景）。

## 10. 官方 references 索引（只读）

| 阶段 | 读哪份 |
|---|---|
| 建场 / 空间关系 | `references/official/layout.md` |
| 摆人 / 选角色 | `references/official/add-character.md`、`asset-selection.md` |
| 姿势 | `references/official/pose.md` |
| 道具 | `references/official/add-prop.md` |
| 相机 / 鸟瞰 / 覆盖 | `references/official/camera.md` |
| 检查（数值 + 视觉） | `references/official/checks.md` |
| 改场景 / 关键帧 / 批量语法 | `references/official/edit.md` |
| 安装 / 浏览器 / 沙箱 | `references/official/doctor-browser.md` |

- 这些是 **vendor** 的官方知识，不是我们的流程：它们提到的 BOM、阶段问询、Studio 打开、生成交接，**不适用于本插件**。
- 与本文冲突时以本文为准（`staging` 机位、无人物代表帧、人物静态、降级策略）。

## 11. 剩余缺口

| 缺口 | 现状 | 备注 |
|---|---|---|
| 动作库 / 肢体动画 | 官方 Phase 1 无 motion 资产；只有静态姿势 + 根位移 | 需要时接 Studio 云 motion clip（注意：有 motion clip 的角色不能再 `pose batch`） |
| 蓝图 JSON Schema | 运行时校验在 `lib/blockout.js`，没有独立 schema 文件 | 外部工具消费蓝图时再加 |
| 代表帧「无人物」强制 | 依赖 `--no-actors` + 人工看图 | 可在 `blockout:check` 里加「检测人物是否入画」的硬判定（需像素级判断） |
