# Agent 版「导演台」：用白模预演视频约束视频生成 —— 方案

> **状态**：方案稿（2026-11-19）。输入材料：`docs/spatial-consistency-research.md`（调研 + 本机实测）、`docs/topview-workflow.md`（12 步流程稿）、`docs/industrial-spatial-workflow.md`（工业流程）、`docs/director-tools-integration.md`（外部导演台评估）、`docs/position-drift-selfcheck-design.md`（空间对账门）、`.tmp-research/spatial-consistency-external.md`（外部证据）。
> **一句话**：把「空间一致性」从 prompt 问题改成**工程问题**——每场先由 agent 写一份可计算的 3D 白模工程，渲染出**每镜的白模视频**，再把它当 `control_video` 条件喂给 H3，生成后对着白模**量**墙/窗/地标。导演台从「人点 UI」变成「agent 写 JSON + 门」。
> **本机已具备**：Topview 3D CLI（doctor 全绿）、H3 Fun-ControlNet patch（`MiniMaxH3FunControlNetApply` + 已装权重）、ReShot depth/canny 节点、ffmpeg。**缺的只有三样**：把这条链包成 agent 工具、一个 `video.control2video` 能力、一个数字验收门。

---

## 0. 三十秒结论

| # | 结论 | 依据 |
|---|---|---|
| 1 | 跨镜空间一致只有三条机制：**A 一套几何多次采样 / B 每镜用同一套几何做条件 / C 只靠参考图与文字**。当前管线在 **C**，而 C 里根本没有「墙的分配」这个变量 | 三张场景卡实测各生成一套窗/墙/短墙；`spatial-consistency-research.md` §1 |
| 2 | 近期最便宜的真解是 **B：作者制白模 → 每镜渲染 → 控制视频**。渲染半链本机已通，控制半链（H3 Fun-ControlNet）已验证 | §3.2.1–§3.2.7 |
| 3 | **白模必须动起来**（白模**视频**，不是静帧）：无控制基线也会「往前走」，但它重新发明了房间；有运动 Canny 控制时窗/矮墙/院子保持同一套 | §3.2.3 |
| 4 | **要求跨镜一致的结构，必须在白模里建模**。窗格实验：fast 与 quality 都无法统一窗格，因为灰盒窗洞只有外框、没有窗棂 | §3.2.6 / §3.2.7 |
| 5 | 控制通道 **depth 优于 canny**（窗洞有纵深，不像平墙贴纸）；strength **0.6–0.8**；**不要同时叠场景卡**（红线泄漏 / 人物副本） | §3.2.4 / §3.2.5 / §3.2.8 |
| 6 | 「导演台」不需要 UI：**agent 能读 JSON、能调 CLI、能看抽帧**，所以契约 + 门就是导演台 | 本方案 §2/§3 |
| 7 | 白模视频的**帧数必须与交付 `length` 逐帧对齐**（124 = 5+7×17），稀疏渲染 + 补帧后要补/裁到精确帧数（本次 demo 补帧后是 120，差 4 帧） | 本方案 §5.3 实测 |
| 8 | 先做**适配脚本 + skill 规则**（不改核心），再做 `video.control2video` 能力，最后才考虑把 3D 引擎写成插件 runner | 风险隔离；`director-tools-integration.md` §6 |

---

## 1. 为什么必须走「白模视频」这一刀

### 1.1 失败链（已实测）

```
三张场景卡独立 t2i  →  窗/墙/短墙/墙外各一套
i2i 派生「北壁」      →  只做同一构图的局部变体，没有换角度
t2i 新角度           →  构图对了，窗格纹样又变了
加更多卡             →  第二张卡是「第二个房间」，模型每镜各挑一个先验，矛盾更多
逐镜自检             →  只能事后发现，且查不出「两张卡是不是同一个地方」
```

### 1.2 三条机制，以及「白模视频」落在哪

| 机制 | 一致性的来源 | 白模视频的位置 |
|---|---|---|
| A 一套几何、多次采样 | 3D 资产（结构性） | 白模工程本身就是 A 的载体 |
| **B 每镜用同一套几何做条件** | 3D 资产 + 生成器遵从度（有界） | **白模视频 = B 的条件输入** |
| C 参考图 / 链式 latent / 文字 | prompt（启发式） | 白模负责把 C 缺的「墙位」补上 |

**关键认知**：白模视频不是「更好的参考图」，它是**可测量的条件**——生成之后可以拿同一台相机再渲一遍、对成片算边缘重合度，把「空间有没有守住」变成一个数。

### 1.3 工业流程的对应物（为什么这不是我们发明的）

传统剧组靠「平面图 + 同场景集中拍 + 场记」；PAR2 Labs 的 2026 案例把同一套搬到 AI：Blender 灰盒、14 台相机、28–120mm 镜头，五个军官「pinned to a fixed bearing around the table」——*每个镜头都是对同一 arrangement 的不同相机*，所以 shot 3 的脸和 shot 11 是同一张脸。两条可直接搬的规则：

1. **clean plate**：给模型的是无文字/无标注版；带标签版只给人看（文字会被视频模型当画面内容复现）。
2. **镜头是「对同一空间的不同取景」**，不是「每镜重新描述房间」。

### 1.4 备选路线与取舍（为什么是白模视频）

| 路线 | 锁几何 | 跨镜 | 本机可跑 | 为什么不选/降级 |
|---|---|---|---|---|
| 更多场景卡 / i2i 派生角度 | 弱 | 差 | ✅ | 第二张卡是「第二个房间」，矛盾更多（实测） |
| 全景 / 360 裁切 | 单点 | 仅旋转 | ⚠️ 缺权重 + 2:1 画幅门 | 零视差，平移就穿帮；8K 裁 40° 只剩 ~850px，只能当 condition |
| 相机控制 LoRA / CameraEmbedding | 镜内 | ❌ | ✅（9 预设） | 只锁「怎么动」，不锁「拍的是什么」；没有世界位姿 |
| 3D 重建 / 测量（DA3 / VGGT） | 相对 | 中 | ⚠️ `geometry_estimation` 空 | 从生成帧重建 = 错得很一致；只能当量尺，不能当作者 |
| 3D 资产生成（Tripo / Hunyuan / Trellis） | 单物体 | 资产级 | ❌/API | 适合道具，不适合整场房间布局 |
| 3D-native / 世界模型 | 理论强 | 理论强 | ❌ | 研究级/闭源，本地不可控 |
| **白模 blockout + 控制视频** | **强** | **高** | ✅（渲染+控制都已实测） | **本方案** |

---

## 2. 目标链路：agent 当导演、摄影、3D、场记

```text
剧本
 └─ S0 场次表（按物理场景归并）
     └─ S1 空间地理卡（墙 N/S/E/W、开口归属、地标、180° 线、固定 bearing）
         └─ S2 相机表（每镜：景别/焦段/机位世界坐标/看向/屏幕左右/画外/IN-OUT）
             └─ S3 白模工程 scene.json（一场一工程：墙/窗/短墙/台阶/水池 + 人偶 + 相机 + 相机运动）
                 └─ S4 数值预检（evaluate / inspect views：取景、穿地、接地、间距）
                     └─ S5 逐镜白模视频（稀疏渲染 → 24fps → 与 length 对齐；clean plate）
                         └─ S6 条件化（白模视频 → depth/canny → control_video）
                             └─ S7 生成（H3 control2video + 角色卡；原生音频）
                                 └─ S8 数字验收（边缘 IoU / 墙窗地标计数 + 门 3 六项 + spaceGate）
                                     └─ S9 拼接 / 终检 / 交付
```

四个「导演台职能」由 agent 承担，不需要人点任何东西：

| 职能 | agent 做什么 | 产物 |
|---|---|---|
| 导演 | 把 beat/情绪翻成景别、机位、运动 | 相机表的 CAM 行 |
| 摄影 | CAM 行 → 世界坐标 pos/target/fov/roll + 运动预设 | `shot.camera.json` |
| 3D/预演 | 相机表 + 地理卡 → 白模场景 → 渲染 | `scene.json`、白模视频 |
| 场记 | 预检数值 + 抽帧看图 + 对账 | `previs report`、`space` 结论 |

与现有文档的关系：`topview-workflow.md` 已经给出 12 步的骨架；**本文把它收敛成一条「白模视频作为生成条件」的契约**，并补上工具面、门、成本与实测。

### 2.1 产物清单（全部落画布，可审可回溯）

| 阶段 | 产物 | 画布节点 | 谁消费 |
|---|---|---|---|
| S1 | 空间地理卡 | text `地理卡` | 相机表 / 白模 |
| S2 | 相机表 | table `相机表` | 白模工程 / prompt |
| S3–S4 | 场景工程卡 + 几何校验 | text `场景工程（path·seq·sha）`、text `几何校验` | 白模渲染 / 门 |
| S5 | **白模视频 ×N** | video `Sxx 白模`（group `预演`） | 人审 / 控制 / 数字验收 |
| S7 | 片段 ×N | video `Sxx 片段` | 拼接 |
| S8 | 数字验收 | table `Sxx 数字验收` | 门 / 交付 |
| S9 | 成片 | video `成片` | 交付 |

---

## 3. 三个契约（agent 不点 UI，只写 JSON）

### 3.1 `scene.json` —— 场景真相源（一场一份）

沿用 Topview `node batch` 的语法（已被 CLI 契约锁定），只加我们自己的字段约定：

```jsonc
{
  "expectedSceneSequence": 33,          // 单写者/乐观并发：必须带
  "changes": [
    { "action": "add_primitive", "nodeId": "nw", "name": "north-wall",
      "primitive": { "kind": "BoxGeometry", "parameters": { "width": 9, "height": 3.2, "depth": 0.24 } },
      "position": { "x": 0, "y": 1.6, "z": -5 } },
    { "action": "add_primitive", "nodeId": "win-mullion-1", "name": "window-mullion-v1",
      "primitive": { "kind": "BoxGeometry", "parameters": { "width": 0.06, "height": 1.6, "depth": 0.12 } },
      "position": { "x": -0.3, "y": 1.8, "z": -5 } },   // ← 要求跨镜一致的结构，建模！
    { "action": "add_library", "kind": "characters", "nodeId": "ning",
      "libraryId": "a3d_char_…",                       // ← 从 asset list / asset show 复制，勿臆造
      "name": "宁采臣", "position": { "x": 0, "z": -4.2 }, "rotation": { "y": 180 } },
    { "action": "add_camera", "nodeId": "cam-s01", "name": "S01 wide",
      "presetId": "forty-five",
      "view": { "mode": "world", "position": { "x": 6, "y": 3.2, "z": 6.5 }, "target": { "x": 0, "y": 1.4, "z": -3 } },
      "fov": 45 }
  ]
}
```

**约定**：
- 单位米、y 向上；相机 `view.mode = "world"`（世界坐标 pos + target），**不用 subject 模式**（agent 要可复现的绝对机位）。
- 一个物理场景 = 一个工程（不按镜拆）。多机位靠多个 `add_camera`。
- 相机运动用 Topview 的 30 个预设（`dolly_in` / `truck_left` / `orbit_180` / `fpv_flythrough` …）bake 成 fcurves；`distance` 是**相对倍率不是米**（1.6 会推 6.3m 穿墙）。
- 所有「要求跨镜一致的可见结构」必须建模：窗棂、门框、柱数、台阶级数、矮墙高度、水池边界。**不建模 = 不受控**（窗格实验）。
- 工程目录落工作区 `previs/<sceneId>/`，画布记一张 `场景工程` 卡：路径 + `sceneSequence` + `documentSha256`。

### 3.2 `shot.camera.json` —— 相机表到工程的映射（每镜一份）

```jsonc
{
  "shotId": "S02", "cameraNodeId": "cam-s02",
  "lens": { "fov": 40, "height": 1.6 },
  "floorPlan": { "position": [1.2, 1.7, 1.5], "target": [0, 1.7, -5] },
  "visibleWalls": ["N"], "behindCamera": ["S"], "screenLeft": "W", "screenRight": "E",
  "motion": { "presetId": "dolly_in", "durationMs": 5166, "strength": 0.55, "distance": 0.75, "easing": "ease-in-out" },
  "frames": { "fps": 24, "delivery": 124 },
  "actors": [ { "character": "宁采臣", "bearing": "窗内，面朝 N", "in": "阶上", "out": "窗前" } ]
}
```

这张表的**目的不是美化**，是让「机位背后是哪面墙 / 屏幕左是什么」变成可计算字段——两镜说法不一致时，在渲染前就能抓到。

### 3.3 `previs report` —— 数值证据（渲前 + 渲后）

| 阶段 | 命令 | 抓什么 | 落点 |
|---|---|---|---|
| 渲前 | `evaluate` | 目标在视锥内、原点在视锥、地面穿透、非有限变换 | `S05 几何校验` 文本节点 |
| 渲前 | `inspect views` | 每相机数值检查 + 渲染 + `render.json`（sha256/sceneSequence/revision） | 同上 + 证据 |
| 渲后 | `previs-verify` | 控制视频 vs 成片：边缘 IoU / Chamfer / 墙窗地标计数 | `S08 数字验收` 表格 |

`inspect views` 有一个我们自己的审计脚本做不到的能力：它报 `ORIGIN_OUTSIDE_FRUSTUM: [st1, st2, st3, person]`——**S02 机位里台阶和人物都不在画面内**（`spatial-consistency-research.md` §3.2.9 实测）。这正是「看片才发现」的那类问题，被前移到渲前。

---

## 4. 工具面：分三个阶段落到插件

### 阶段 1（P1，不改插件核心）：适配脚本 + skill 规则

```bash
node scripts/previs.mjs \
  --scene previs/lanruo-north \
  --shots shots.json \
  --size 832x480 --fps 24 --length 124 \
  --group "预演" --session <sid>
```

脚本职责（全部离线、纯本地）：

```text
scene.json → topview-3d-cli node batch / pose batch   （建白模/人偶/相机）
           → topview-3d-cli evaluate / inspect views   （数值预检，fail 就停）
           → topview-3d-cli render                     （每 9 帧一批，稀疏帧）
           → ffmpeg minterpolate / tpad / trim          （24fps，帧数 = length）
           → 写回画布：group=预演 的 video 节点 + 校验文本节点
```

- 画布写回沿用现有约定：`<workspace>/canvas/<sid>/project.json` + 同目录媒体文件（`scripts/e2e-*.mjs` 已有先例）。
- 失败只打 warning、不阻塞主流程；没有工程时退回纯文字相机表（与 `topview-workflow.md` §6 一致）。

**为什么先做脚本**：Topview 带 Node + pnpm + Playwright + Chromium（~300MB）与单次 ≤9 帧的渲染限制，**不适合写进插件契约**；脚本层可以随时换引擎（Blender / 鲲鹏 MCP / DirectorDesk）。

### 阶段 2（P2，进能力注册表）：`video.control2video`

这是**唯一必须进注册表**的能力，因为它在 ComfyUI 队列里、要吃 refs、要分档、要落画布。

```text
capability: video.control2video      （shape = r2v 变体：不许 first/last_frame）
输入：prompt, ref_nodes(角色卡), control_video_node(画布视频节点), control_mode=depth|canny,
      control_strength(0–1), control_end_percent, length, width/height, tier
图：LoadVideo → (ReShotDepthVideo | ReShotCannyVideo)[#1 IMAGE 帧批]
   → MiniMaxH3FunControlNetApply(model_patch=H3 Fun-ControlNet)
   → H3 采样 → SaveVideo（含原生音频）
```

已核实（本机 `/object_info`）：
- `MiniMaxH3FunControlNetApply.control_video` 是 **IMAGE**（帧批），所以取 `ReShotDepthVideo` 的 **index 1**（depth_frames），不是 VIDEO 口。
- `ModelPatchLoader` 枚举里只有 `minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors`（已装）。
- `ReShotDepthVideo(target="h3", quality="fast")`、`ReShotCannyVideo(target="h3")` 都在。

**分档**：与 ref2v 同构（fast 832×480 / balanced / quality 1344×768），清单各自一份；`strength` 不进档位、按镜传。

### 阶段 3（P3，可选）：`video.previs` 本地 runner

只有当「多机器/多人协作、必须走工具契约」时才做：runner 类型 `topview` + 工程目录作为参数。否则保持阶段 1 的脚本形态，避免把外部软件装进插件生命周期。

---

## 5. 白模视频的规格（决定成败的细节）

### 5.1 两个消费者，一份产物

| 消费者 | 要什么 | 做法 |
|---|---|---|
| 人（审片/批准） | 看得懂空间 | 同一段白模视频 + 一张带标注的 contact sheet（**标注不进视频**） |
| 模型（控制） | 干净的结构信号 | **clean plate**：无文字、无水印、无色块标签 |

### 5.2 分辨率与画幅

- 与目标档**逐像素同尺寸**：fast 832×480 / quality 1344×768（16:9 项目）。
- 不做 2:1 全景（插件画幅门 + 单点无视差，见调研 §3.3/§7）——白模是多机位透视，不是全景。

### 5.3 帧数与帧率（本次实测踩到的坑）

- 交付 `length` 走 H3 网格：124 = 5 + 7×17；**120 不是网格值**。
- 本次 demo：61 张稀疏帧（0..120 step 2）→ `minterpolate` 到 24fps → **实测 120 帧**，比 124 少 4 帧。
- 因此 S5 必须显式对齐：`minterpolate=fps=24` 后 `tpad=stop_mode=clone` + `-frames:v <length>`；控制视频帧数与采样 `length` **逐帧一致**（`MiniMaxH3FunControlNetApply` 要求控制序列与主序列同长）。

### 5.4 稀疏渲染 + 补帧（成本关键）

- `render` 单次 **≤9 帧**（25 帧会 `RENDER_FAILED`）。
- 实测（本机，seq 33，832×480）：9 帧/批 **2.5–3.8 s**；61 帧/镜 = 7 批 ≈ 20 s；**3 镜 21 批 + 3 段 mp4 = 89 s**。
- 渲染步长用 2（61 帧）足够：控制信号对插值帧不敏感；**人看版**可以再渲 124 帧（多 ≈40 s/镜）。

### 5.5 人偶与表演

- Topview 内置 4 个角色 / 121 个静态姿势，**没有运动库**：走动靠 root 关键帧 + 合适的静态姿势（迈步姿）。
- 白模的人偶只提供**位置/朝向/遮挡关系**，不提供表演；prompt 里必须写明「按白模的位置/走位/机位，不复制灰盒材质与替身形状」。
- 若要人物位置更硬，可加 **pose 控制**（H3 Fun-ControlNet Union 支持 pose；实测 pose 比 depth 更能稳住人物）——列为 P3 验证项。

### 5.6 一场景一工程、版本可回溯

- 工程只由 agent 用 CLI 改（单写者），每次 apply `sceneSequence +1`。
- `render.json` 自带 `sceneSequence / documentSha256 / revision`；**混用不同 seq 的帧会得到穿地/看天的废帧**（本次 demo 第一版就踩了：61 帧里混入旧 seq，第 60 帧变成看地板/天空）。适配脚本必须按 `(cameraNodeId, sceneSequence)` 过滤，且优先最新 run。

---

## 6. 生成端：控制通道与参数

| 项 | 建议 | 依据 |
|---|---|---|
| 控制类型 | **depth 优先**，canny 作为备选/对照 | ReShot depth 让窗洞有纵深；Canny 只有轮廓，模型容易把窗洞画成平面装饰 |
| strength | **0.6–0.8** 起步；0.6 最均衡（锁几何 + 给角色/风格留空间）；1.0 最贴控制但压风格 | §3.2.4 |
| strength 预算 | 多控制叠加是共享预算（depth 1.0 + pose 1.0 ≈ 2.0 会饱和） | §8.7 |
| end_percent | 结构锁住、后段补纹理 → 常用 0.6；要全程硬锁用 1.0 | §8.7 |
| 角色参考 | 角色卡（单视图）+ 白模控制；**不叠场景卡** | 叠场景卡出红线泄漏 / 人物副本（§3.2.4） |
| 不要做 | 把灰盒帧当 i2v 首帧（i2v 会强跟随首帧 → 灰盒化） | §7.5 |
| 续接 | 与 `continuity_from` 正交，**但未实测**：链式续接消费上一镜 latent，控制再叠几何可能互相拉扯 → 列为必测项 | 本方案 §12 E5 |
| 档位 | **balanced 先跑通**：fast 是 4 步 turbo，官方说明会削弱参考/音频强度，控制遵从度可能同步变弱；quality 质感最好但 15–20 min/镜 | 插件 fast 档说明 + §3.2.7 |
| 音频 | patch 的 skip 只加到 video rows，audio rows 不变——控制不影响原生音频 | §8.7 |

**prompt 侧规则**（写进 `h3-prompt-writing` 的镜头描述）：
1. 只写「当前画面可见内容」，不写「同一个房间」这类抽象断言。
2. 明确「按参考视频（白模）的位置/走位/机位，不复制灰盒材质与替身形状」。
3. 白模里建模了什么，就允许画面里出现什么；没建模的结构不要用文字硬要（会被模型重新发明）。

---

## 7. 验收：把「空间守住」变成数

### 7.1 渲前（工程校验，秒级）

- `evaluate --frames 0,62,123`：目标/原点在视锥、地面穿透、非有限变换。
- `inspect views`：每相机接地/悬浮/间距 + `origin` 在视锥 + 渲染证据。
- **fail 0 才允许渲白模视频**（否则改场景，不要靠改 prompt 救）。

### 7.2 渲后（像素对账）

| 指标 | 算法 | 用途 | 初始门限 |
|---|---|---|---|
| 边缘 IoU | 控制帧与成片帧各自 Canny → 膨胀 → IoU | 墙/窗位置是否守住 | ≥0.55（**需在已知好/坏对上校准**） |
| Chamfer 距离 | 边缘点集双向距离 | IoU 的连续版，抗稀疏 | 待校准 |
| 墙/窗/地标计数 | agent 抽帧目视 + 结构化 `checks` | 枚举事实，最可靠 | 与相机表逐项一致 |
| 窗格/纹理 | 抽帧目视 + 同源 master 卡 | 白模没建模就注定失败，先补几何 | 一致 |

**诚实边界**：自动指标只能量「控制-像素」的几何接近度，不能证明「是同一个房间」；「是同一个房间」靠白模本身（A/B 机制）+ agent 看图确认。这与现有 `spaceGate` 的分工一致：`spaceGate` 查「计划 ↔ 像素」的枚举事实，`previs` 查「控制 ↔ 像素」的几何。

### 7.3 新增门 `previsGate`（默认关）

```
生成 Sxx 前校验（仅当项目有预演产物时）：
  ① Sxx 白模视频存在，params.previs = {sceneId, sceneSequence, frames, sha256}
  ② 该镜的 previs report pass（渲前 fail 0）
  ③ 控制视频帧数 = length；分辨率 = 目标档
  ④ （可选）该镜的 control_strength 已记录
不满足 → deny，并给「改场景 > 重渲白模 > 改控制 > 改 prompt」的下一步
```

- 开关：`DSH_SVS_PREVIS_GATE=off` 整体关闭；项目设置 `previsGate: true|false`（与 `spaceGate` 同构）。
- **不新增人工批准点**：白模视频并进现有 `storyboard` 批准（人工会看到白模视频+校验报告），避免门越堆越多。

---

## 8. 与现有门的衔接

| 现有门 | 变化 | 说明 |
|---|---|---|
| 配置门 | 不变 | — |
| 镜头表一致性门 | 不变 | 台词/时长/声线仍按表核 |
| 逐镜自检门 | **加强** | 除了六项，`character`/`contamination` 可对着白模控制帧看 |
| 空间对账门 `spaceGate` | **加强** | `space` 结论要同时对照白模视频与数字验收，不只两张静帧 |
| 地理门 `geographyGate` | **被白模升级** | 有工程时，墙位/地标直接由 `evaluate` 判定，不再只查字段齐全 |
| 创作批准门 | 不变（并入 storyboard） | 白模视频是审阅产物，不是新批准点 |
| **新增** `previsGate` | 默认关 | 见 §7.3 |

---

## 9. 分阶段路线

| 阶段 | 内容 | 产出 | 工作量 | 验收 | 回退 |
|---|---|---|---|---|---|
| **P0** | 地理卡/相机表补 `可见墙/画外墙/屏幕左右`；`spatial-geography-audit` 进 5.5；不建 3D | 文本/表格节点 | 0.5–1 天（skill 文案） | 审计 fail 0 | 无 |
| **P1** | `scripts/previs.mjs`（scene.json → 预检 → 逐镜白模视频 → 画布）；skill 增加「预演」步 | 白模视频 ×N + 校验报告 | 3–5 天 | 3 镜白模视频帧数=length、画布可见、预检 fail 0 | 只保留 P0 |
| **P2** | `video.control2video` 清单 + 工具入参 + `previs-verify.mjs` + `previsGate` | 能力 + 门 | 3–5 天 | A/B：控制臂墙窗地标一致，基线臂不一致；门能拦住无白模的镜 | 控制档降级为「白模当参考静帧」 |
| **P3** | pose 控制、3DGS/带纹理白模、`DA3` 位姿对账、`video.previs` runner | 增量 | 按需 | 单项实验 | 不做 |

**建议顺序**：P0 立刻（零依赖、已能抓 bug）→ P1 打通「一场三镜的白模视频」→ P2 只对**有空间跨度的戏**开控制（单镜/特写/空镜不用），避免无谓开销。

---

## 10. 成本（本机实测 + 估算）

| 项 | 数字 | 说明 |
|---|---|---|
| 首次安装 | 已完成（doctor 全绿：cli 0.1.8 / builder 1.0.12 / Playwright 1.63.0 / Chromium） | 换机器要解决 `cdn.playwright.dev` 不通（用 npmmirror 的 `builds/cft/…`，含 headless shell） |
| 每场工程作者 | agent 10–30 min（含人工审 2–5 min） | 场景越复杂越长；可复用道具库 |
| 每镜白模渲染 | 61 帧 ≈ 20 s；124 帧 ≈ 40 s | 9 帧/批，2.5–3.8 s/批 |
| 一段白模 mp4 | ≈ 1 s | ffmpeg |
| 三镜 demo 总耗时 | **89 s**（21 批渲染 + 3 段 mp4） | 本次实测 |
| 生成端 | 不变（控制 patch 的采样开销与同档无控制接近） | H3 仍出原生音频 |
| 省下的 | quality 单镜 15–20 min 的重渲 | 空间错在渲前就修 |

---

## 11. 风险与坑（实测清单）

1. **Chromium 依赖**：Playwright + Chromium ~300MB；本机 `cdn.playwright.dev:443` 不通，必须走 npmmirror 的 `builds/cft/`（且 headless shell 不能漏）。agent sandbox 可能直接拦浏览器——渲染命令要单独批准跑。
2. **`render` 单次 ≤9 帧**：超了 `RENDER_FAILED`；要分批 + 拼接。
3. **`distance` 是相对倍率不是米**：1.6 会推 6.3m（穿墙），0.75 ≈ 3m。
4. **同一相机挂两个 clip 时渲染用第一个**：先删旧 clip（`director.clip.delete`）再 apply。
5. **`document apply` 必须带 `expectedSceneSequence`**（每次 apply 后 seq+1，要重新 `document get`）。
6. **单写者**：不要与 Studio 同时写同一工程；Studio 的回写走 `project adopt`。
7. **陈旧帧混用**：不同 `sceneSequence` 的帧不能混（本次 demo 第一版第 60 帧直接看地板/天空）；按 `(camera, seq)` 过滤 + 优先最新 run。
8. **相机无碰撞**：`dolly_in` 会把机位推进窗里；必须看帧后再用（或先 `inspect views`）。
9. **灰盒风格污染**：不要当 i2v 首帧；只当 control_video。
10. **控制 + 场景卡 = 红线泄漏/副本**：控制镜不要叠场景卡；角色只用单视图卡。
11. **没建模的结构不受控**：窗格在 fast/quality 都是三种花纹（窗洞没有窗棂）；要一致就建模。
12. **控制强度 × 加速件**：fast 的 4 步 turbo 会削弱参考强度，控制遵从度可能下降；控制镜优先 balanced，先按档 A/B 再定档。
13. **内部角色/姿势授权**：内置角色/姿势 CC-BY-4.0，成片需保留 “© Topview, CC BY 4.0” 署名，或替换成自有资产。
14. **不要产品级合并外部软件**：CLI 出问题只影响预演，不应拖垮主流程。
15. **全景不是 3D**：单点、零视差、分辨率不够；不要拿它当 master（本方案不用）。

---

## 12. 验证实验（可直接执行）

| # | 实验 | 变量 | 通过标准 |
|---|---|---|---|
| E1 | 同一场 3 镜 × 3 臂：无控制 / 静态 depth / 运动 depth | 控制类型 | 运动 depth 臂：矮墙/窗/台阶/院子三镜同一套；基线与静态臂至少一项不一致 |
| E2 | 灰盒加窗棂 vs 不加 | 是否建模 | 加窗棂后三镜窗格一致（fast 与 quality 各一次） |
| E3 | strength 0.5 / 0.7 / 1.0，end_percent 0.6 / 1.0 | 强度/时段 | 0.6–0.8 锁几何且不压风格；1.0 出现风格僵化 |
| E4 | 稀疏 61 帧 vs 124 帧 | 渲染成本 | 边缘 IoU 差 < 5%，渲染时间减半 → 用稀疏 |
| E5 | `continuity_from` × 控制 | 是否可叠 | 接缝指标与画面对账都通过；失败则链式镜不用控制 |
| E6 | 角色身份（正面镜） | 控制是否抢脸 | 正脸镜头身份稳定；不稳定则控制镜只用侧面/背面或加 pose |

**指标**：资产级矛盾数（窗/墙/短墙/台阶/水池，0/1）、边缘 IoU/Chamfer、`spatial-ledger` 未解释数、角色/风格 1–5 分、额外时间。

---

## 13. 与 MiniMax Design「导演台」的异同

| 维度 | MiniMax Design 导演台（据公开报道，标题级） | 本方案 |
|---|---|---|
| 交互 | 自然语言指挥 + 产品化 UI | **agent 写 JSON / 调 CLI**；人只在画布审片、批准 |
| 3D 预演 | 内置白模 | 本机 Topview 3D（离线 CLI，可换 Blender / 鲲鹏 MCP / DirectorDesk） |
| 控制 | 白模 → 生成 | 白模视频 → ReShot depth → H3 Fun-ControlNet（`video.control2video`） |
| 验收 | 人的眼睛 | **数字（IoU/墙位）+ agent 抽帧看图 + 门** |
| 可移植 | 闭源产品 | 本地工具 + 插件能力；适配层独立，引擎可替换 |
| 本质 | Agent Harness 贯通生产 | 同一件事，但把「导演台」拆成**契约 + 门**，不依赖 UI |

参考报道：[MiniMax Design 发布：用自然语言「指挥」视频创作](https://m.chinaz.com/ainews/30503.shtml)；[MiniMax／MiniMaxDesign：AGENT HARNESS 贯通视频生产全流程](http://stockfinance.sina.cn/stock/go.php/paper/reportid/840652904804/index.phtml?vt=4&autocallup=no&isfromsina=no)。

---

## 14. 本次实测记录（可直接复现）

```bash
# 环境
.tmp-topview/venv/bin/topview-3d-cli doctor --json        # ok: cli 0.1.8, builder 1.0.12, playwright 1.63.0
export TOPVIEW3D_RUNTIME=workspace

# 稀疏渲染：3 机位 × 61 帧（0..120 step 2），每批 ≤9 帧
node .tmp-topview/previs-demo.mjs
#  → cam-s01/02/03 各 61 帧；21 批；总 89 s（含 ffmpeg）
#  → demo2/cam-s0X-previs-24fps.mp4：832×480 / 24fps / 5.00s / 120 帧
```

**观察**：
- 三镜确实是同一套几何的不同机位：三根竖棂 + 两根横棂的窗、窗前矮短墙、左侧台阶+人偶、右侧竹竿，位置一致。
- `dolly_in` 让 S02 从院子推到窗前（窗逐渐变大），运动可用。
- 补帧后 120 帧 ≠ 124 帧（H3 网格）→ 生产脚本必须 `tpad`/`trim` 到 `length`。
- 第一版把不同 `sceneSequence` 的旧帧混进来，第 60 帧变成看地板/天空 → 必须按 seq 过滤。

---

## 15. 结论

1. **要解决的是机制问题，不是 prompt 问题**：用白模把「墙/窗/地标」变成 3D 里的实体，再用每镜渲染出的白模视频当条件。
2. **白模视频是必要形态**：静帧只锁构图，视频才锁「机位怎么动」；无控制基线会重新发明房间。
3. **agent 版导演台 = 三个契约 + 一条工具链 + 两道门**，不需要 UI；人只在画布看片和批准。
4. **落地顺序**：P0 地理卡（今天）→ P1 白模视频（本周）→ P2 `video.control2video` + 数字验收（下周）→ P3 pose/3DGS/位姿对账（按需）。
5. **成本可控**：一场三镜白模 ≈ 90 s 机器时间 + 10–30 min agent 作者时间，换掉 quality 单镜 15–20 min 的重渲。

**下一步（建议立刻做）**：把本次 `previs-demo.mjs` 固化成 `scripts/previs.mjs`（加 `shots.json` 输入、画布写回、帧数对齐、seq 过滤），用「兰若寺北院」S01–S03 跑通「白模视频 → 画布 → 人审」，再动 P2 的能力清单。
