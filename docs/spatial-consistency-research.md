# 视频生成中的空间一致性：全景 / 3D / 轻量方案调研

> **状态**：调研稿（2026-11-19）。触发问题：同一场戏三张场景卡各自生成，出现「窗不是同一扇、墙不是同一面、短墙外变云海悬崖」；用 i2i 换角度又只是同一张图的变体。
> **一句话结论**：跨镜空间一致只有三条路——**（A）一套几何多次采样**、**（B）每镜用同一套几何做条件**、**（C）只靠记忆/参考图**。当前管线完全在 C，C 在结构上就装不下「窗在哪面墙」。**近期最便宜的真解是「作者制 blockout → 每镜渲染相机参考」**；本地渲染链已装好，H3 Fun-ControlNet patch 已补并验证了静态 Canny 控制；运动/风格/插件集成仍待做。全景只是 2.5D 近似；3D 重建从生成帧出发是循环论证。

---

## 0. 三十秒结论

| 路线 | 它真正约束什么 | 跨镜一致性 | 本地现状（2026-11-19） | 建议 |
|---|---|---|---|---|
| **2D master + 地理卡/相机表** | 一套文字/平面布局 + 每镜相机描述 | 中（可判定，但无像素级保证） | **现在就能做** | **P0 立即做** |
| **Blockout → RenderMesh → 控制条件** | 几何 + 相机位姿 + 镜内运动 | **高（结构性）** | **fast/quality 多镜墙/窗位置已验证**；**窗格纹理会漂**（灰盒无窗格，档位救不了）；插件集成待做 | **P1 主攻** |
| **全景 / 360 裁切** | 单点全方向环境 | 旋转成立；**平移失效** | 无 360/MoGe 权重；2:1 画幅受插件门限制 | P1.5，仅旋转/建立镜 |
| **3D 重建 / 测量（DA3/DUSt3R/3DGS）** | 估计几何 + 位姿 | 仅相对重建成立；从生成帧出发**循环** | 节点在，`geometry_estimation` 权重空 | P2，做验证不做作者 |
| **相机控制视频（WanCamera/LTX LoRA）** | 镜内相机运动 | **不解决跨镜记忆** | Wan 可用；只有 9 个预设，非世界位姿 | 镜内工具 |
| **3D-native / 世界模型** | 一次生成带 3D 记忆的多镜 | 理论高 | 研究级/闭源，不在本地 | P3，观察 |

---

## 1. 本质：三条机制，当前在 C

| | 机制 | “一致”的含义 | 真相源 |
|---|---|---|---|
| **A** | 一套 3D 几何，按每镜相机多次采样 | **结构性**：两镜一致，因为它们是同一物体的两次投影 | 3D 资产 |
| **B** | 每镜独立生成，但用同一套几何的渲染做条件（depth/point-cloud/blockout video） | **有界**：生成器可偏离，偏离可对着渲染量出来、可修 | 3D 资产 + 生成器遵从度 |
| **C** | 参考图、链式 latent、文字「同一个房间」、逐镜自检 | **启发式**：锁外观/风格，不锁墙在哪 | prompt |

MVAgent（2026）把这件事说得很直接：

> “When every shot is a separate request to a frozen generator, repeated text does not determine appearance, layout or state.” — [MVAgent, arXiv:2609.30609](https://arxiv.org/abs/2609.30609)

所以「窗跑到另一面墙」不是 prompt 不够好，是**类别错误**：C 没有“墙的分配”这个变量。

### 1.1 本次三卡实测正好是 C 的失效

- 三张卡独立 t2i：窗/墙/短墙/墙外各生成一套。
- 用主场景卡做 i2i 派生「北壁」：i2i 倾向保留主图构图，只做局部变体，**没有真的换角度**。
- 直接 t2i 新角度：构图对了，但窗格纹样又变了——**纹样无法跨图复现**。
- **更多卡 = 更糟**：第二张卡不是“房间的另一面”，而是“第二个房间”；两张互相矛盾的先验，模型每镜各挑一个。这与本项目既有的「不要把多角度拼进一张参考图」规则同源。

### 1.2 逐镜自检能做什么、不能做什么

- `spaceGate`/`spatial-ledger` 能查：人物是否同层/同地标区、`IN/OUT` 链是否断、有没有上一镜抽帧证据。
- **不能查**：两张场景卡是否同一个地方、窗格是否同一张、短墙在窗里还是窗外。
- 结论：**自检是事后保险，不是空间生成机制**。

---

## 2. 本地能力审计（ComfyUI 0.45.0 / A800 80GB）

> 取证：`GET /object_info`（1419 节点）、`GET /models/<folder>`、`GET /system_stats`；只读。**关键原则：节点在 ≠ 权重在。**

### 2.1 已安装、可用的部分

| 类别 | 节点 | 现状 |
|---|---|---|
| **3D 渲染** | `Load3D` / `Load3DAdvanced` / `Get3DComponents` / `CreateCameraInfo` / `BatchCameras` / `RenderMesh` / `RenderSplat` | ✅ 节点齐；`RenderMesh` 支持“一个 mesh + 一组相机 → 每相机一张图”；`CreateCameraInfo` 支持 orbit / look_at（世界坐标） |
| **相机控制** | `WanCameraImageToVideo`、`WanCameraEmbedding`、`CreateCameraInfo`、`CameraAngle`、`MiniMaxHailuo03MaxCameraControlNode` | ✅ WanCamera 可用；但 `WanCameraEmbedding` 只有 9 个预设（Static/Pan/ Zoom / ACW / CW），**不能给世界位姿**；Hailuo 相机是云端 partner |
| **视频/图像模型** | Wan2.1/2.2 t2v、LTX-2、H3、Qwen/FLUX | ✅ 权重在；LTX 有 `dolly-left` camera LoRA，只有这一个方向 |

### 2.2 缺权重/缺工具的部分（硬约束）

| 能力 | 节点 | 缺什么 | 影响 |
|---|---|---|---|
| 深度/全景几何 | `MoGePanoramaInference`、`DA3Inference`、`DA3Render`、`DA3GeometryToMesh` | `geometry_estimation` 目录为空 | 全景深度、多视图位姿、3D 重建都**不能跑** |
| ControlNet 条件 | `ControlNetApply*` | `controlnet` 目录为空 | 深度/边缘条件**不能跑** |
| H3 Fun-ControlNet | `MiniMaxH3FunControlNetApply` | **已装** `minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors`（2.2GB，sha256 `9c645c0a…`） | 静态 Canny 控制已验证；运动/风格待测 |
| Wan Fun / VACE / Uni3C | `Wan22FunControlToVideo`、`WanVaceToVideo`、`WanUni3CControlnetApply` | 需要对应的 Fun/VACE/Uni3C 模型或 `model_patch`；`diffusion_models` 里只有 Wan t2v | Wan 控制分支仍**不能直接跑**（H3 分支已通） |
| 3D 资产生成 | `Tripo*`、`Hunyuan3Dv2*`、`Trellis2*` | Tripo 是 partner API；Hunyuan/Trellis 本地权重不在 `diffusion_models` | 只能当外部/待装能力 |
| 3D 建模 | — | 本机没有 Blender/trimesh/pygltflib | 需要手写 OBJ 或外部 Blender |

**结论**：Phase 1 是**半装好**的——`Load3D + CreateCameraInfo + BatchCameras + RenderMesh` 可以出“每镜相机静帧”；但要把它变成 H3/Wan 的**控制视频**，还差一个控制模型/patch（H3 Fun-ControlNet patch，或 Wan Fun/VACE/Uni3C 权重）。不要在设计里假设“节点在就能跑”。

### 2.3 其他本地事实

- GPU：A800 80GB，当前空闲显存约 10GB（跑大模型要注意 offload/排队）。
- `ffmpeg`、`numpy`、`cv2` 在；`blender`、`trimesh`、`pygltflib` 不在。
- 插件图片配置门要求显式宽高与画布比例一致 → **2:1 equirect 不能直接在 16:9 项目里出**，需要单独画幅/项目或新能力。
- 插件没有“任意工作流”入口：要接 `RenderMesh`/全景，需要新增 workflow 清单 + capability + 工具，或离线渲染后上传回画布。

---

## 3. 方案逐类

### 3.1 P0：把场景变成“文档”，不是更多图

**做法**

1. **每场一张 `geography card`**（画布文本/表格节点）：平面 ASCII 草图，墙标 N/S/E/W；每个开口归属到墙（`window → N wall`、`door → E wall`）；人物固定方位（`Mia W of table, facing E`）；场景 180° 线。
2. **镜头表加“墙位/屏幕侧”子信息**（不新增第 8 列，写进现有 `参考锚点` 单元格）：
   - `可见墙` / `画外墙` / `屏幕左` / `屏幕右`；
   - 同一场两镜如果对“摄影机背后是哪面墙”说法不一致，**在生成前**就抓到了。
3. **镜头设计限制在 2D 能承载的范围**：同轴、±30–45°、不做 180° 反打；需要反打就设计插入/过肩/遮挡，不要逼模型重新发明墙。
4. **镜头表 `固定地标` 必须能在场景卡里逐项看到**；看不到就补卡/改表，不能“写一个地标让模型自己找”。

**优点**：零新模型、立刻可用；把 bug 从“事后看片”变成“事前可判定”。
**缺点**：不提供像素级几何；仍依赖模型遵从。

**这是我们现在就该补的**：本次三卡矛盾，靠地理卡 + 墙位表在生成前就能发现。

**P0 实测（2026-11-19）**：在兰若寺 3 镜上落地理卡 + 镜头表 `可见墙/画外墙/屏幕左右`，跑 `scripts/spatial-geography-audit.mjs`：

```text
P0 地理审计：3 镜 · 3 张场景卡
❌ S02 固定地标 `stair-edge` 不在场景卡 12a992e6 的可见清单
❌ S02 固定地标 `short-wall` 不在场景卡 12a992e6 的可见清单
⚠️ 同场使用了 3 张场景卡（00d962cd, 12a992e6, 7d9bd8d4）
结论：不通过（fail 2 / warn 1）
```

同一份表跑 `spatial-ledger` 是 **0 未解释**（人物位置链没断）。两层结论不矛盾：ledger 查“人物状态”，P0 查“资产级地理”。P0 的价值是**在生成前**把“镜头表声明的地标不在绑定卡里”变成具体 fail，而不是等成片里窗/墙跑位。

### 3.2 P1：Blockout → 每镜相机渲染 → 控制条件（最可靠）

**做法**

1. **作者制一个灰盒**：地面、台阶、殿廊、北墙、方窗、矮短墙、小院、水池边界；真实尺度；Blender 或手写 OBJ/GLB。
2. **每镜相机写在世界坐标**：`CreateCameraInfo(mode="look_at", position=…, target=…, fov=…)` 或 orbit；`BatchCameras` 把 14 个相机排成一条相机表；`RenderMesh` 每相机出一张静帧（需要运动参考就渲染一串相机/Blender playblast）。
3. **用渲染图做条件**：
   - 静帧/首帧：depth/edge ControlNet 或 i2i（注意风格化，不要直接灰盒首帧）；
   - 序列：`MiniMaxH3FunControlNetApply(control_video=…)`（H3 分支）或 `Wan22FunControlToVideo` / `WanVaceToVideo` / `WanUni3CControlnetApply(render_video=…)`；
   - **当前缺的是这些控制分支的权重/patch**；渲染静帧本身已经能做。
4. **给人看带标签的 blockout，给模型看 clean plate**：blockout 上的文字/标注会被视频模型当画面内容复现（PAR2 的 clean plate 规则，与本项目“参考图零文字”同源）。
5. **验收量化**：重渲同一相机，对控制图和成片做 Canny 边缘 IoU/Chamfer，加“墙数量/墙位”检查；把“空间有没有守住”变成可过门的数。

**优点**：唯一“结构性 + 便宜 + 渲染链已装”的路线；相机位姿可证明。
**缺点**：每场 10–60 分钟作者时间；灰盒风格与成片差距大；控制权重还需补一个；需要新工作流/工具集成。

**PAR2 Labs 的 2026 案例**把这条讲透了：14 个镜头、5 个说话角色、一个 blocking、4K 交付；先用 Blender 灰盒拍 previz，14 台相机、28–120mm 镜头；演员“pinned to a fixed bearing around the table”，所以“每个镜头都是对同一 arrangement 的不同相机”，shot 3 的脸和 shot 11 是同一张脸。原话：

> “The officers never move: each is pinned to a fixed bearing around the table, so every shot is a different camera onto the same arrangement.” — [PAR2 Labs, Greybox Previz to 4K AI Film](https://par2labs.com/works/greybox-previz-to-ai-film)

### 3.2.2 H3 Fun-ControlNet 静态 Canny 控制验证（2026-11-19）

**结论：控制半链跑通。** 用灰盒渲染的 **Canny 图**作为 `control_video`，H3 按控制图的几何生成了同一套空间：墙上的窗、窗前的矮墙、左侧台阶/台座、院子边界都能对上；不是纯 prompt 自由发挥。

- 权重：`minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors`（2.2GB，sha256 `9c645c0a308c8af361efd43b409710f6f8fec0db297c29503e141a84991fed0c`；Comfy-Org/MiniMax-H3，hf-mirror 下载）。
- 位置：`/data/comfyui/storage-models/models/model_patches/`（容器 `models/model_patches/`）。
- 图：`workflows/minimax-h3-ref2v-balanced.json` 的 graph，插入 `ModelPatchLoader` + `MiniMaxH3FunControlNetApply(model=UNet, patch, vae, control_video, strength=1.0, 0→1)`；`LoadImage(canny) → RepeatImageBatch(124)` 作为控制视频；832×480，8 步，124 帧。
- 结果：5.17s / 124 帧；画布 `blockout test` 组：控制输入 `bce02952…`、输出首帧 `119dd884…`、视频 `d3aef2b4…`。
- 局限：**静态 Canny**、无角色/风格参考；输出偏“废墟砖墙”，不是最终国风质感；只证明“几何控制生效”，还没证明“运动跟随 + 多镜一致 + 风格一致”。
- 复现：`node scripts/spatial-h3-control-test.mjs --canny /tmp/blockout-render/canny_wide.png`（原型，直接调 ComfyUI `/prompt`；插件 `comfy_generate_video` 尚无 `control_video` 入参）。

### 3.2.3 运动控制 A/B（2026-11-19）

**结论：镜头运动也能被灰盒控制。** 同一个灰盒、50 个相机位置（庭院 → 北壁窗），插值成 5s/124 帧，Canny 化成控制视频；H3 生成时镜头跟着推进，窗/矮短墙/墙面保持同一套。同 prompt/seed/步数的**无控制基线**也“往前走”了（prompt 里写了 camera moves），但**没有矮短墙、窗格花纹不同、左侧结构不同**——它重新发明了一个房间。

- 相机路径：`pos` (2.5,2.0,3.2) → (0.8,1.6,-1.2)，`target` (0,1.2,-3) → (0,1.8,-5)，FOV 40→35；50 帧 @10fps → `minterpolate` 24fps/124 帧 → `edgedetect`。
- H3：`LoadVideo → GetVideoComponents → control_video`，832×480，8 步，124 帧，`strength=1.0`。
- 产物（画布 `blockout test`）：控制 `24e4fb51…`、基线 `a74212a1…`、对照图 `5d0120a2…`。
- 关键差异：控制臂保留了灰盒独有的**窗前矮短墙**；基线臂没有。窗格/墙面关系也更接近灰盒。
- 局限：Canny 较稀疏；无角色/风格 refs；基线 prompt 也要求了运动，所以对比的是几何；strength 未扫、多镜未做。

### 3.2.4 角色 / 风格叠加（2026-11-19）

- **strength 0.6 / 0.8 / 1.0**：同一 Canny 运动控制下，三档都保住窗前矮短墙/窗/墙面；0.6–0.8 更适合叠加 refs，1.0 最贴控制但可能压风格。
- **控制 + 角色卡（0.6，无场景卡）**：干净——单人、首帧即蹲在窗前、蓝灰长衫、手扶窗台；窗/矮墙/院子都在；无副本、无红线。
- **控制 + 角色卡 + 场景卡**：失败——角色中段才出现、出现副本，且有**红色控制线泄漏**；判定为场景卡（红柱白墙特写）与灰盒控制/角色 ref 冲突，不是控制本身的问题。
- **控制 + 角色卡 + 国风仙侠 prompt（无场景卡）**：可用——单人、身份稳定、几何在，偏冷蓝夜景；风格比无 prompt 版更接近目标，但还没到最终国风仙侠 3D 质感。

**经验**：加角色/风格时 strength 从 0.6–0.8 起步；场景卡要选**与灰盒同源、同材质**的 master，不要用强红柱/花纹的特写卡；否则容易出红线/副本。**运动 + 角色**、**多镜**还没合测。

### 3.2.5 单镜全链路：运动 + 角色 + 风格（2026-11-19）

- 输入：灰盒 50 相机推镜 → Canny 控制视频；H3 Fun-ControlNet `strength=0.6`；角色卡 `ref_image_0`；国风仙侠/冷蓝月夜 prompt；**不叠场景卡**。
- 结果：单人、首帧即在窗前、推镜全程保持窗/矮短墙/院子；无副本、无红线；镜头跟灰盒推进；风格偏冷蓝、更接近目标。
- 关键：0.6 足够锁几何又给角色/风格留空间；**不叠场景卡**才干净（之前“控制+角色+场景卡”出红线/副本）。
- 局限：角色多为背面/侧面，脸部身份未强验证；只测一镜；插件仍无 `control_video` 入参。
- 画布：`90fb4f01…`（`blockout test`）。

### 3.2.6 多镜验证：同一灰盒 + 3 条相机路径（2026-11-19）

同一灰盒、S01（全面/阶上）/ S02（下阶到窗前）/ S03（窗前）三条相机路径、同一角色卡、同风格 prompt、strength 0.6。

| 跨镜项 | 结果 |
|---|---|
| 矮短墙位置 | ✅ 三镜一致（都在窗前、墙上、同一侧） |
| 墙/院子布局 | ✅ 同一套 |
| 相机运动 | ✅ 各自按灰盒 Canny 推进 |
| 人物身份 | ✅ 蓝灰长衫/发髻/体态一致（站/走/蹲） |
| **窗格花纹** | ❌ **不一致**：S02 圆形花心格、S03 几何碎格、S01 另一个小方格 |
| 光照/风格 | ⚠️ S01 窗被画成发光窗，S02/S03 暗格；S01 5s 有一条竖直亮边（疑似控制边缘残留） |

**根因**：灰盒窗洞只有外框、没有窗格；Canny 只传外框，窗格纹理由模型自由发挥。结构（墙/窗位置）守住了，纹理没守住——比之前的“窗跑墙”降了一级，但仍是资产级不一致。

**修法**：① 灰盒窗洞加窗格薄板，让 Canny 带纹理（改 OBJ，最直接）；② 给灰盒贴窗格纹理（需 UV）；③ 同源 master 场景卡（注意之前叠场景卡出红线/副本）；④ 接受窗格差异。

- 画布：`ecba8522…` / `41ea125e…` / `88f1ab73…` / 对照 `d94ca765…`。

### 3.2.7 quality 档多镜（2026-11-19）

同一灰盒、三条相机路径、同一角色卡、同风格 prompt、strength 0.6，只换档位：fast(832×480, 8 步) → **quality(1344×768, 20 步, res_multistep)**。

| 跨镜项 | fast | quality |
|---|---|---|
| 矮短墙 / 墙 / 台阶 / 院子 | ✅ | ✅ 更准 |
| 相机运动 | ✅ | ✅ |
| 人物身份 | ✅ | ✅ 更稳 |
| 画面质感 | 偏灰平 | ✅ 明显更好 |
| 光照一致 | ⚠️ S01 发光窗 | ✅ 三镜一致（暗窗冷光） |
| **窗格花纹** | ❌ 三种 | ❌ **仍三种**（圆形花心 / 方形回纹 / 六瓣菱格） |

- quality 修掉了 fast 的“发光窗”和发灰，但**不能统一窗格**：灰盒窗洞没有窗格，控制信号只有外框，档位提高只是让“发挥”更精致。
- 结论：**窗格一致性必须从灰盒几何来**（给窗洞加窗格条），不能指望档位。
- quality 单镜约 15–20 分钟；fast 约 1 分钟/镜。
- 画布：`f1a08d02…` / `17a314e9…` / `9427a1bf…` / 对照 `f6afa78f…`。

### 3.2.8 社区方案落地：ComfyUI-ReShot（depth 控制，2026-11-19）

**已安装并验证**：`maosika-ai/ComfyUI-ReShot`（**Apache-2.0**）装进 `custom_nodes/ComfyUI-ReShot`，`pip install reshot[pose]`（0.5.0）；节点 `ReShotDepthVideo / DepthMap / PoseVideo / PoseMap / CannyVideo / CannyMap` 全部出现在 `/object_info`。

- 图：`LoadVideo → ReShotDepthVideo(target='h3', quality='fast') → control_video`（取输出 index 1；index 0 是 VIDEO、index 2 是 FPS）。
- S02 实测（balanced 8 步，832×480）：镜头按灰盒推进；**窗洞有真实纵深感**，窗格自然、不再是“平墙上贴纸”；矮短墙/竹/院子都在。
- **优于手工 Canny**：Canny 只有轮廓，模型容易把窗洞画成平面装饰；depth 有前后景关系，窗洞更像真的开在墙上。
- 局限：单目 depth 的“洞”不是几何真值；只跑了 S02；仍是直连 ComfyUI，未接插件能力。
- 踩坑：自定义节点 id 要避开 manifest 已有节点（`23` 是 MotionContextTrim）；`$assets.vae_decode / lora_pika` 必须替换；同名源视频上传会互相覆盖（用 `grey-s0X.mp4` + md5 核对）；ctx 图在缓存全命中时 `SaveVideo` 可能不落盘（改用非 ctx 图 + 新 seed）。
- 画布：成片 `f4a3e3ca…`、depth 输入帧 `62800ff7…`。

### 3.2.9 社区方案落地：Topview 3D Builder（本机实测，2026-11-19）

**结论：能跑，适合「作者化 + 相机运动 + 数值检查」；相机运动经实测可用（见下，此前判断有误已更正）。**

**安装（本机 macOS）**
1. 仓库 zip（`codeload.github.com`，105MB）+ `editor/` 下 `pnpm install` + `pnpm --filter @topview/3d-builder build`；
2. Python ≥3.11 venv（本机默认 3.10 不够）`pip install -e agent`；
3. Chromium：`browser ensure` 下载失败 —— **`cdn.playwright.dev` 本机 TCP 443 完全不通**（不是抖动：DNS 解析到 `150.171.110.103`，nc/curl 全超时，IPv4/IPv6 都一样；环境无 proxy）。
   - 从服务器（能连通）下载后 scp 回本机：
     - 完整 Chrome：`builds/cft/153.0.8010.12/mac-x64/chrome-mac-x64.zip`（npmmirror 镜像可用，193MB）→ `~/Library/Caches/ms-playwright/chromium-1243/chrome-mac-x64/`
     - **headless shell（Playwright 默认用它，缺了必失败）**：`builds/cft/153.0.8010.12/mac-x64/chrome-headless-shell-mac-x64.zip`（npmmirror，100MB）→ `~/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-x64/`
   - 注意路径规律：`builds/chromium/<rev>/...` 是 404，**必须用 `builds/cft/<version>/<platform>/...`**；
4. `doctor` 全绿（python / node / workspace runtime / assets / playwright 1.63.0 / chromium / pnpm）。

**实测（顶视角灰盒 = 兰若寺北院）**
- 用 `node batch` 建 14 个 primitive（地面 / 北墙四块留窗洞 / 4 根窗棂 / 矮短墙 / 3 级台阶 / 人物圆柱）+ 3 个相机（`view.mode=world` 世界坐标 pos+target）；
- `render` 每相机出一张 832×480 PNG：三镜确实是同一套几何的不同机位，窗洞/矮墙/台阶都在正确位置；
- **`inspect views` 的数值检查很有价值**：它直接报出 `ORIGIN_OUTSIDE_FRUSTUM: [st1, st2, st3, person]`——**S02 机位里台阶和人物都不在画面内**。这是我们自己的 `spatial-geography-audit` 做不到的（我们没有 3D 求解）。

**相机运动：第一次判断错了，已实测更正 —— CLI 可以做。**

`bake_camera_motion` 确实存在，只是**只在 Node 层 `director-cli`**（`cli.mjs` 的 `bake` 子命令），**Python CLI 没暴露**。直接调 Node 即可：

```bash
# 1) document get > doc.json
# 2) node editor/packages/director-cli/cli.mjs bake bake.json
#    bake.json = {document, cameraNodeId, presetId, frameStart, config:{durationMs,strength,distance,easing}}
# 3) topview-3d-cli document apply proj ops.json
#    ops.json = {expectedSceneSequence, operations:[{kind:'director.clip.upsert',entityId:clip.id,
#               payload:{clipKind:'cameraMotion', clip}}]}
# 4) topview-3d-cli render proj payload.json   # {frames:[…], cameraNodeId}
```

- **内置 30 个运动预设**：`dolly_in` / `dolly_out` / `truck_left` / `crane_up` / `pan_left` / `tilt_up` / `zoom_in` / `orbit_180` / `ascending_orbit` / `aerial_establishing` / `fpv_flythrough` / `follow_tracking` / `whip_pan` / `push_through` / `rack_focus` / `crash_zoom` / `drone_dive` / `pull_away`（参数 `durationMs` 400–6000 / `strength` 0–1 / `easing` / 各预设特有 `distance|angleDeg|height|fovDelta|keyframeCount`）
- 实测：`dolly_in`（5000ms, strength .5, distance .75）→ 相机 z 1.50→−1.45（3m 前推，120 帧），`document apply` 接受，分 5 批渲 41 帧，窗口由小到大，**机位确实在动**。

**踩过的坑**
1. **同一相机挂两个 clip 时渲染用第一个**——先 apply 的 clip 生效；删掉旧的（`director.clip.delete` + `payload:{}`）新的才生效。
2. `document apply` 必须带 `expectedSceneSequence`（每次 apply 后 seq+1，要重新 `document get`）。
3. `render` 一次**最多 9 帧**（25 帧 → `RENDER_FAILED`）；124 帧要多次调用再拼。
4. `distance` 是**相对倍率不是米**：1.6 会推 6.3m（穿墙），0.75 推 3m（刚好）。
5. payload 必须是**文件路径**；stdout 是 JSON、进度在 stderr。
- 依赖链重：Node + pnpm + Playwright + Chromium（~300MB）；不适合塞进 ComfyUI 容器。
- 与 ComfyUI 无集成，产物要手动搬。

**判断（更正后）**
- ✅ **能承担「相机轨迹作者化」**：30 个运动预设 + 缓动 + `document apply` + 多帧渲染，正好替代我们手写 50 个相机插值的脚本；`inspect views` 还能做数值验收（抓到了「S02 机位里台阶和人物不在画面内」）。
- ⚠️ **不能塞进插件**（Node + Playwright + Chromium ~300MB，且 `render` 单次 ≤9 帧）——定位是**离线预演工具**：Topview 出帧 → 上传回画布 → ReShot/Canny → H3。
- ✅ 与 `scripts/spatial-blockout-render.mjs` **互补**：Topview 负责「怎么动」（预设/缓动），我们的脚本负责「批量出帧进 ComfyUI」。
- 💡 可借鉴：`inspect views` 的「origin 是否在视锥内 / 是否穿地」检查，接 3D 时搬进地理门。

### 3.3 P1.5：全景 / 360（旋转可用，平移不行）

**做法**：一张 equirect（2:1）或 cubemap；每镜按 yaw/pitch/fov 裁透视图，作为参考/条件。

**硬限制**

- **单点、零视差**：全景只有一个视点；相机一平移，近景/远景关系就错，窗框/短墙会穿帮。只适合原地环视、轻推拉、建立镜。
- **分辨率不够**：8K equirect 裁 40° 视角只有约 `8192×40/360 ≈ 910` 像素宽（再考虑镜头/插值，约 853×480）；它是 preview/condition，不是 master。
- **ERP 拓扑**：通用视频模型不满足 equirect 的球面约束，高俯仰/接缝最明显；SpheRoPE 明确说通用模型“fail to satisfy the rigorous topological constraints”，需要专门的球面 RoPE/畸变 CFG；Wan360/MUGEN 这类把接缝/极区都重做了一遍。
- **本地**：没有 360 视频模型；`MoGePanoramaInference` 节点在，但 `geometry_estimation` 权重空；通用 t2i 生成“全景”未必真 equirect；插件还有 2:1 画幅门。

**结论**：全景只做 **rotation-only 建立镜/环视**，不要拿它当“一套全景裁所有镜”的 master。

### 3.4 P2：3D 重建 / 几何测量（验证，不是作者）

- `DA3Inference(mode=multi-view)` + `DA3Render` + `DA3GeometryToMesh` + `RenderSplat` 可以在本地做多视图几何；但 `geometry_estimation` 权重缺，需要先装 DA3/MoGe。
- **循环性**：从已经漂移的生成帧重建，会得到“错得很一致”的房间；VideoScene 把这类问题称为 “reconstruction artifacts that do not align with real-world geometry”。
- VGGT 这类 feed-forward 几何很快（<1s），但多视图位姿可靠性会随视图数量/几何复杂度下降（DUSt3R/MASt3R/VGGT 的航拍评测也明确说 pose reliability declines with more images）。
- **正确用法**：不是“重建出真相”，而是**测“隐含相机位姿 vs 计划相机位姿”**——先在已知好/坏对上校准，再考虑进门。

### 3.5 P3：3D 资产生成 / 世界模型

- **Tripo / Hunyuan3D / Trellis**：适合道具/hero 资产（一个物体跨镜不漂），不适合整场房间布局；Tripo 是 partner API，Hunyuan/Trellis 本地权重缺。
- **3D-native / 世界模型**（Genie、WonderWorld、CAT3D、SceneScape 类）：一次生成带 3D 记忆的场景/漫游，是研究方向；本地不可用，且多数是“场景漫游”，不是“多镜叙事 + 角色表演”。**观察，不投入。**

### 3.6 相机控制：镜内工具，不是空间方案

- `WanCameraImageToVideo` + `WanCameraEmbedding` 能按要求做 Static/Pan/Zoom/ACW/CW 等 9 种运动；`CreateCameraInfo`/`CameraAngle` 可从图像估角度。
- **它不知道相机在拍什么**：两镜都可以“完美执行”，但窗还在不同墙。相机控制必须和 master/blockout 一起用。

### 3.2.1 P1 原型验证（2026-11-19，渲染半链）

**结论：渲染半链通过。** 同一个灰盒、4 个世界坐标相机、一次工作流提交，出 4 张不同视图；窗洞 / 矮短墙 / 台阶 / 地面在 plan 与 wide 视图里能对上。**控制半链未验证**（H3 Fun-ControlNet patch / Wan Fun/VACE/Uni3C 权重未装）。

- 灰盒：`scripts/fixtures/spatial/greybox.obj`（10×10 房间、北墙方窗洞、矮短墙、台阶；双面）。
- 渲染：`node scripts/spatial-blockout-render.mjs --out /tmp/blockout-render`（上传 OBJ → `Load3DAdvanced` → `Get3DComponents` → `CreateCameraInfo` → `RenderMesh` → `SaveImage`）。
- 链路细节：`Load3DAdvanced.viewport_state={}` 在 API 模式可用；`CreateCameraInfo(mode="look_at")` 的动态参数要写成 `mode.position_x/y/z`；`ModelPatch` 不在本测试内。
- 相机表：

| 视图 | 位置 (x,y,z) | 看向 | FOV | 画面 |
|---|---|---|---|---|
| plan 高角 | (0, 10, 7) | (0, 0, -2) | 45° | 俯看地面/北墙/短墙/台阶 |
| wide 3/4 | (8, 4, 9) | (0, 1.2, -2) | 40° | 全景：地面、北墙窗洞、短墙、台阶 |
| inside 窗内 | (0, 1.6, 0.5) | (0, 1.6, -5) | 35° | 窗内看北墙窗洞与短墙顶 |
| outside 窗外 | (0, 1.6, -7) | (0, 1.6, -3) | 35° | 窗外看窗洞/短墙 |

- 画布产物（group `blockout test`）：plan `a3efa642…`、wide `265cc40a…`、inside `f8c783b1…`、outside `95cbeb7e…`、相机表平面图 `20621c15…`。
- 观察：plan / wide 可读性好，足以证明“同一套几何的四个相机”；inside / outside 灰盒无纹理/灯光，可读性一般，适合结构参考，不适合当最终画面。
- 后续：H3 Fun-ControlNet patch 已装，静态 Canny 控制已验证（§3.2.2）；下一步做相机运动序列、叠角色/风格 refs，并用 Canny 边缘 IoU/Chamfer + 墙位检查验收。

---

## 4. 对比矩阵

| 方案 | 锁几何 | 锁材质/风格 | 跨镜 | 视差正确 | 本地可跑 | 成本 | 成熟度 |
|---|---|---|---|---|---|---|---|
| 2D master + 地理卡/相机表 | 弱-中 | 强 | 中（可判定） | 无 | ✅ | 低 | 生产可用 |
| Blockout 渲染 + 控制条件 | **强** | 弱（灰盒） | **高** | ✅ | ⚠️ 渲染半链可用，控制权重缺 | 中高 | 可工程化 |
| 全景 / 360 裁切 | 中（单点） | 强 | 中高（仅旋转） | ❌ | ⚠️ 缺模型/权重 | 中 | 实验 |
| 3D 重建 / 测量 | 中 | 中 | 相对重建 | 部分 | ⚠️ 缺 geometry 权重 | 中 | 验证工具 |
| 3D 资产（Tripo/Hunyuan/Trellis） | 强（单物体） | 中 | 资产级 | — | ❌/API | 中 | 生产-ish |
| 相机控制视频 | 镜内 | — | ❌ | 镜内 | ✅（9 预设） | 中 | 可用 |
| 3D-native / 世界模型 | 强（理论） | 强 | 强 | ✅ | ❌ | 极高 | 研究 |

**一句话**：同时满足“结构性、便宜、本地已装”的只有 **blockout 渲染**；但它的“控制条件”还差一个权重。全景是 preview；重建是量尺；相机控制是镜内工具。

---

## 5. 推荐路线（针对本插件）

### P0（本周，0 新模型）

- 每场一张 `geography card`（平面/墙归属/固定方位/180°线）。
- 镜头表 `参考锚点` 里写 `可见墙/画外墙/屏幕左右`；`固定地标` 与场景卡逐项对账。
- **不再为每个角度独立 t2i 场景卡**；需要新角度时，先问“这个角度是否必要”，能用过肩/插入/同轴解决就不换角度。
- `spaceGate` 从“看起来像”升级为“同一组枚举墙位”；`spatial-ledger` 继续做状态链审计。

### P1（主攻；渲染 + 静态/运动 Canny 控制已验证）

1. 手写/Blender 做灰盒；`Load3D + CreateCameraInfo + BatchCameras + RenderMesh` 出每镜静帧。
2. 先做**构图/深度参考**（给人看、给 i2i 做结构参考），不要直接当 i2v 首帧。
3. **H3 Fun-ControlNet patch 已补**：运动 Canny + 角色卡 + 风格 prompt（0.6）单镜全链路已验证；下一步多镜、正面身份镜、同源 master 场景卡、插件集成。
4. 插件集成：`comfy_generate_video` 还没有 `control_video` 入参；先离线/直连 ComfyUI 跑通，再新增 capability（如 `video.control2video`）或工具。

### P1.5（条件）

- 只做旋转/建立镜的全景：一张 equirect（或 3D 渲染的球面全景）→ 按 yaw/fov 裁；先验证通用模型能否出“真 equirect”。
- 不拿全景做“人物从阶上走到窗下”的 master。

### P2（验证）

- 装 DA3/MoGe 权重；对“上一镜末帧 / 下一镜首帧”做多视图几何，比较**隐含位姿 vs 计划位姿**；先在已知好/坏对上校准，再谈进门。

### P3（观察）

- 3D 资产生成只做道具/hero；世界模型/多镜原生模型不投入。

---

## 6. 实验设计（建议）

**E1：同一场 3 镜 × 4 臂**

| 臂 | 做法 |
|---|---|
| A | 三张独立场景卡（现状） |
| B | 一张 master + 地理卡/相机表 |
| C | 全景裁切（旋转-only 场景） |
| D | 灰盒 + RenderMesh 相机参考（静帧） |

指标：① 资产级矛盾数（窗/墙/短墙/台阶/水池是否同一套，0/1）；② `spatial-ledger` 未解释数；③ 角色/风格一致性（1–5）；④ 额外时间/成本；⑤ 同 seed/同相机重跑稳定性。

**E2：blockout 条件的遵从度**

- 用同一灰盒渲染序列做 H3 Fun-ControlNet / Wan Fun / VACE / Uni3C 条件；对成片做 Canny 边缘 IoU/Chamfer + 墙位检查；比较“无控制 / 静帧 i2i / 控制视频”三档。
- 注意：控制权重未装时只能做“静帧参考”臂，先跑通链路再谈遵从度。

**E3：相机控制**

- 同一 master 首帧 + WanCamera 9 预设；看“只动相机、不重造空间”是否成立；不要期待世界位姿。

**E4：全景可行性**

- 用当前 t2i 生成 2:1 “equirectangular”，检查接缝/极区/透视；不可用就等 360 模型或 3D 渲染。

---

## 7. 反常识 / 陷阱

1. **全景不是 3D**：单点、零视差；相机一平移就穿帮。8K 裁 40° 只有约 853×480，是 preview 不是 master。
2. **相机 LoRA 不记场景**：只锁“怎么动”，不锁“拍的是什么”；本地 WanCamera 只有 9 个预设，不能给世界位姿。
3. **3D 重建会固化错误**：从漂移的生成帧重建 = 错得很一致；它是量尺，不是真相源。
4. **灰盒首帧会灰盒化**：i2v 强跟随首帧；灰盒应做结构条件/二次风格化，不要直接当首帧。
5. **更多卡更糟**：第二张卡是“第二个房间”，不是“房间的另一面”；两张矛盾先验会让模型每镜各挑一个。
6. **节点在 ≠ 权重在**：`geometry_estimation`/`controlnet` 目录仍为空，Wan Fun/VACE/Uni3C 模型未装；H3 Fun-ControlNet patch 已装并验证静态 Canny。不要因为节点在就假设“已装”。
7. **插件画幅门**：2:1 全景不能直接在 16:9 项目出；需要单独画幅/项目或新能力。

---

## 8. ControlNet 专项：能做，但先分清是哪一种

**先说结论**：ControlNet **可以做**，本地节点也齐；**H3 Fun-ControlNet patch 已装并验证了静态 Canny**，经典 ControlNet / Qwen / Wan 控制权重仍未装。它单独也**不保证跨镜**——ControlNet 只约束“这一帧/这一条控制序列”的布局；要跨镜一致，必须让**每一镜都吃同一套共享几何的渲染**（depth/canny/point-cloud），ControlNet 只是执行通道。

### 8.1 三条不同的“ControlNet”路线

| 路线 | 本地节点 | 需要的权重 | 本地现状 | 它能解决什么 |
|---|---|---|---|---|
| **经典 ControlNet**（SD1.5/SDXL/Flux） | `ControlNetLoader` + `ControlNetApplyAdvanced` | 对应底模的 controlnet（canny/depth/lineart…） | `controlnet` 目录空；`ControlNetLoader` 枚举空 | **单张图/单帧**布局；底模不是 H3/Qwen，和当前视频链不兼容 |
| **Qwen-Image 2.1 Fun-ControlNet Union**（图） | `QwenImageDiffsynthControlnet` | Qwen-Image 2.1 的 Fun-ControlNet Union patch | 节点在；`model_patches` 空 | 用线稿/深度/pose 生成**场景卡/master**，锁墙/窗布局 |
| **MiniMax H3 Fun-ControlNet Union**（视频） | `MiniMaxH3FunControlNetApply` | H3 的 Fun-ControlNet Union `MODEL_PATCH` | **已装**（2.2GB，sha256 `9c645c0a…`）；静态 Canny 已验证 | 用 **control_video（depth/canny/pose 序列）** 条件 H3 视频——跨镜的“共享 blockout → 每镜控制”就靠它 |
| **Wan2.2 Fun / VACE / Uni3C**（视频，备选） | `Wan22FunControlToVideo` / `WanVaceToVideo` / `WanUni3CControlnetApply` | Wan Fun / VACE / Uni3C 模型或 patch | `diffusion_models` 只有 Wan t2v；控制模型/patch 缺 | 换 backbone 的控制视频；Uni3C 直接吃点云渲染 |
| **LTX Union Control IC-LoRA**（视频，备选） | `LTXICLoRALoaderModelOnly` + `LTXAddVideoICLoRAGuide` | LTX 的 depth/canny/pose IC-LoRA | LTX-2 在；只有 `dolly-left` camera LoRA，没有 depth IC-LoRA | 若 H3 控制遵从度不够，LTX 分支的廉价备选 |

### 8.2 上游确实有这些权重（不是理论）

- MiniMax H3 Fun-ControlNet Union：ComfyUI 内置节点文档 + 教程；社区也有 Union 节点包，支持 **pose / depth / canny**。
  - <https://docs.comfy.org/built-in-nodes/MiniMaxH3FunControlNetApply>
  - <https://docs.comfy.org/tutorials/video/minimax/minimax-h3-fun-controlnet>
  - <https://github.com/nikhilash6/ComfyUI-MiniMax-H3-Fun-ControlNet-Union>
- Qwen-Image 2.1 Fun-ControlNet Union（ComfyUI 适配）：<https://huggingface.co/t8star/Qwen-Image-2.1-Fun-Controlnet-Union-Comfy>
- Wan2.2 Fun 原生支持：<https://blog.comfy.org/p/comfyui-wan22-fun-inp-support>
- LTX Union Control（IC-LoRA）：<https://docs.ltx.io/open-source-model/feature-guides/structural-control/union-control>
- 本地取证（2026-11-19）：H3 patch 已装并进 `model_patches`；`ControlNetLoader` 的经典 controlnet 枚举仍空，`controlnet` / `geometry_estimation` 目录为空，Wan 控制模型未装。

### 8.3 它到底能不能解决“窗/墙矛盾”

- **只装 ControlNet、不给共享几何**：每镜各自画一张 depth/canny → 每镜各自“正确地”服从一张**不同的**布局 → 仍然矛盾。ControlNet 不是空间记忆。
- **共享 blockout → 每镜渲染 depth/canny → 每镜 ControlNet/control-video**：这是机制 B，**能**把“墙/窗分配”从记忆变成条件；生成器仍可能偏离，但偏离可以对着渲染量出来。
- **只做场景卡**：Qwen-Image ControlNet 可以从一张手绘平面/线稿生成 **一张 master 卡**，锁住“窗在哪面墙、短墙在哪”；这比独立 t2i 多角度卡可靠得多，而且**不需要视频控制权重**。

### 8.4 建议的最小实验（按风险从低到高）

1. **先做 Qwen-Image ControlNet 的 master 卡**（低风险）：装 Qwen-Image 2.1 Fun-ControlNet Union patch → 用一张手绘平面/线稿（或在现有主卡上描的线稿）生成一张 master；A/B：无 ControlNet vs 有 ControlNet，看窗/墙是否按图。
2. **H3 Fun-ControlNet 的视频控制**（高价值，patch 已装）：静态 + 运动 Canny 都已验证；下一步加角色/风格 refs、strength 扫描、多镜 A/B（无控制 vs 有控制，测墙位/Canny 边缘 IoU）。
3. **不装权重时的退路**：blockout 渲染静帧作为 r2v/i2v 参考（不经过 ControlNet），配合 P0 地理卡/墙位表；能改善，但没有“硬条件”。

### 8.5 风险

- 权重体积/来源/许可证要确认；H3 patch 与当前 `Minimax-h3_Singularity_ref2va_v2_pruned_int8` 的兼容性未实测。
- 控制视频的强度/时段要调；太强会压风格/动作，太弱不锁墙。
- 需要新增 ComfyUI 工作流 + 插件 capability（或离线跑通再上传），不是“装个模型就自动进现有流程”。
- 本地显存当前只有约 10GB 空闲；大模型要排队/offload。

### 8.6 AdaControlNet 是什么（易混淆）

- **出处**：Modular-Cam: Modular Dynamic Camera-view Video Generation with LLM（AAAI 2025，[arXiv:2504.12048](https://arxiv.org/abs/2504.12048)，[项目页](https://modular-cam.github.io/)）。
- **它不是通用 ControlNet**，而是这篇论文里的一个**跨场景续接模块**：
  - 复制 U-Net encoder 的结构与参数作为控制分支，并加入 **temporal attention**，让条件图不只影响第一帧、而是影响整段；
  - 条件图 = **上一场（scene）的最后一帧**；当前场以自回归方式生成；
  - **Adaptive pixel normalization**：按 RGB 三通道的均值/方差把生成帧对齐到条件图，减少色偏；
  - **Randomized blending**：以概率 λ 把第一帧 latent 替换成条件 latent，进一步稳住起始帧与色调；
  - 相机运动由 **CamOperator**（Zoom/Pan/Tilt 等 LoRA 模块）控制，LLM-Director 负责拆多场景。
- **它约束什么**：上一场结尾 → 当前场开头的**外观/布局/色调连续性**（2D 条件），不是 3D 几何；如果上一场结尾没拍到窗/墙，当前场换角度仍要模型自己发明。
- **不是什么**：不是 ComfyUI 节点，不是 3D 重建，也不是 H3/Qwen 的 Fun-ControlNet；本地没有它的权重/实现。`ADControlNetLoader` 是 AsyncDiff 包的加载器（另一回事）；`Adaptively Distilled ControlNet` 是医学图像论文（也另一回事）。
- **对本案的启示**：它相当于“上一镜末帧 + 时序注意力 + 色彩归一化”的强化版，能改善**转场/色调**，但**不能替代 blockout 的墙位约束**；我们的 `continuity_from` 是更轻的近似。

### 8.7 H3 Fun-ControlNet 的原理（补充）

H3 是 **DiT/Transformer 单流**（packed sequence = `[text | cond | audio | video]`），不是 UNet，所以它的 ControlNet 不是“给 UNet encoder 加一条并行支路”，而是 **model patch**：把控制塔接进 H3 的 DiT block。

公开实现（ComfyUI core `MiniMaxH3FunControlNetApply` 与第三方 `ComfyUI-H3-FunControl` 文档）给出的形状：

- **控制输入打包**：`control latent 96 | mask 4 | masked latent 96` = 49 通道，patchify (1,2,2) 到 196 packed；控制视频经 H3 的 video VAE 编码，与主序列**同长**。
- **控制塔**：5 个 control block（本质是 `DiTBlock` + `before_proj`/`after_proj`），注入 base 的第 **0 / 10 / 20 / 30 / 40** 层（共 50 层）；`before_proj` 只在 block 0（流入口），`after_proj` 每层都有，**零门控 skip**（初始为 0，训练后学会加控制）。
- **单流形状**：控制流是 packed stream 的**全长兄弟**，从 packed hidden state seed 出来；H3 是 batch-free 2D `[tokens, hidden]`，不能加 batch 维。
- **音频隔离**：skip 只加到 **video rows**；audio rows 必须不变，否则声音会悄悄坏掉。
- **强度/时段**：`strength` 缩放每层 skip；多个控制塔串联时 strength 是**共享预算**（depth 1.0 + pose 1.0 ≈ 单个 2.0，会饱和）；`start_percent`/`end_percent` 限定采样时段（提前松开可让后段补纹理）。
- **Union / inpainting**：一个权重覆盖 canny/depth/HED/MLSD/pose；`mask` + `source_video` 做视频 inpainting（控制只作用于 mask 区）。
- **权重形态**：原始 Alibaba 权重是 full-width AdaLN（配 34GB 非剪枝 base）；社区实际跑的是剪枝/curve-form H3，需要 **Kijai 的 curve-form ControlNet**（`minimax_h3_fun_controlnet_union_pruned_bf16.safetensors`），否则 AdaLN 形状对不上。ComfyUI core 会检查并拒绝错误形态。
- **实践结论**（同一 shot 的实测）：pose 比 depth 更能稳住人物（H3 VAE 16× + patch 2×2 后 token 很粗，depth 的坡度在 3 个 token 里几乎是平的）；strength >1.0 不解决问题；`end_percent≈0.6` 常用于“结构锁住、后段补细节”；sparse attention 要在 ControlNet **之前**加（core 的 0.35 有 ordering bug，PR #16344 修）。
- **本地**：`MiniMaxH3FunControlNetApply` 节点在；`model_patches` 空 → 权重没装，今天不能跑。装 Kijai 的 curve-form union 权重后，还要一条 H3 控制工作流（当前插件没有该 capability）。

参考：ComfyUI 节点文档 <https://docs.comfy.org/built-in-nodes/MiniMaxH3FunControlNetApply>；第三方实现 README <https://github.com/wyzborrero/ComfyUI-H3-FunControl>；权重 <https://huggingface.co/alibaba-pai/MiniMax-H3-Fun-Controlnet-Union> 与 <https://huggingface.co/Kijai/MiniMax-H3-experimental>；PR <https://github.com/Comfy-Org/ComfyUI/pull/15975>。

## 8.8 ComfyBlockout 调研（2026-11-19）

**是什么**：第三方 ComfyUI 自定义节点（`spiritform/comfyblockout`），一个**嵌进节点里的 three.js 3D previz 编辑器**：搭灰盒场景、给相机和物体打关键帧、录制 mp4，把 `image`（首帧）/ `video`（录屏）/ `prompt`（可编辑系统提示）三路输出接给 Seedance / Nano Banana / Flux / Wan 等下游。

**它做什么**
- 场景：7 种基本体（cube/sphere/capsule/cylinder/cone/plane/custom）+ GLB/GLTF/FBX（带 AnimationMixer）/OBJ/PLY/高斯 splat；粒子发射器；HDRI 环境；Outliner 改名/显隐。
- 动画：相机关键帧（pos/target/up/fov + easing）、物体关键帧（pos/rot/scale）、through 航点（Catmull-Rom）。
- 录制：`canvas.captureStream()` → `MediaRecorder`（WebM/VP9）→ 上传 `/comfyblockout/save_video` → ffmpeg 转 h264 mp4（`yuv420p` + `+faststart`）；录制时把渲染缓冲提到 1280 宽，避开“录出来太小被 Seedance 拒”。
- 输出：`image` = 快照或首帧（opencv 抽帧）；`video` = mp4；`prompt` = 默认系统提示（要求模型匹配相机/构图/尺度，但**不要**匹配灰盒颜色和风格）。

**本地事实（只读核查）**
- 本机 ComfyUI `/object_info`（1419 节点）**没有** `ComfyBlockout`；`custom_nodes` 里也没装 → **当前不可用**。
- 它是**纯工具节点，零权重**：装完即可用，不需要下载模型；依赖 `imageio-ffmpeg` / `opencv-python` / `Pillow` / `numpy`，建议系统 `ffmpeg`。
- 前端依赖 **CDN**：`editor.html` 里 three@0.180.0 走 `cdn.jsdelivr.net`；离线/内网环境需要本地化，否则编辑器起不来。
- 后端把场景/录制/项目数据存 `custom_nodes/ComfyBlockout/data/`（README 写 temp，代码已迁）；以稳定 UUID 做键，重开 workflow 可恢复。
- 仓库状态（2026-11-19 GitHub API）：创建 2026-06-27，最后 push 2026-07-02，**14 star / 1 fork / 0 issue**，**无 license 字段**（README 写“See LICENSE”，但 API 未识别 SPDX）——许可证需人工确认后商用。
- 最近提交集中在粒子、编辑播放头、持久化；作者自述“brand new，expect rough edges”。

**和本机已有能力的关系**
- 本机已有 `Load3D` / `Get3DComponents` / `CreateCameraInfo` / `RenderMesh` 可以“一个 mesh → 多个相机静帧”，但**没有交互式编辑器、没有时间线、没有相机轨迹录制**；ComfyBlockout 补的正是“画布内直接摆机位/打关键帧/录运动参考”这一层。
- 它输出的 `video` 恰好是 H3 Fun-ControlNet / Wan Fun / VACE / Uni3C 想要的 `control_video` 来源（灰盒运动参考）；但**控制权重仍需另装**（见 §2.2）。

**适合用在哪**
1. 需要**相机轨迹**的镜头（推拉摇移、环绕）：录一段灰盒运动当参考/控制；
2. 需要**跨镜一致的地理**：在同一个 ComfyBlockout 场景里排 3–5 个机位，逐个录，天然同一套几何；
3. 需要**人和物的相对位置**：用彩色基本体标“红方块是车、蓝胶囊是人”，配 prompt 输出。

**局限**
- 相机是**自由 3D 机位**，不是电影焦段/景深模拟；灰盒→成片仍需二次风格化。
- 录制的是**浏览器 WebGL**，画质/稳定性受浏览器与机器影响；它录的是“参考”，不是最终画面。
- 编辑器**依赖 CDN**（three.js）；内网需自托管。
- 项目极新、无 license 元数据、无 issue 讨论；商用/团队协作前要确认许可与维护状态。
- 它不解决“资产级地理一致”：灰盒摆错墙位，录出来的也是错的——仍要配 §3 的地理卡/相机表。

**建议**
- **先做一次可行性验证**：装到本机 ComfyUI（需用户批准安装第三方节点），用现有 `greybox_ds.obj` 或基本体重建兰若寺北院，排 S01/S02/S03 三个机位，录 3 段 5s 参考；对比 P1 手写工作流（`RenderMesh` 单帧）看是否值得引入。
- 若不装：继续用本机 `RenderMesh` 渲染单帧 + 手写相机表；缺的是运动参考，不是机位。
- 装之前确认：license、CDN 可达性、`data/` 备份策略。

## 9. 引用

**主引用（12）**

1. [MVAgent — arXiv:2609.30609](https://arxiv.org/abs/2609.30609)：根因——“repeated text does not determine appearance, layout or state”；其 spatial-grounding / continuity-memory 设计可借鉴。
2. [Uni3C — arXiv:2504.14899](https://arxiv.org/abs/2504.14899)：PCDController 用点云渲染做相机控制——正是“共享几何 → 每镜控制”的形状；本地有 `WanUni3CControlnetApply`。
3. [Mise-en-Video — arXiv:2610.26801](https://arxiv.org/abs/2610.26801)：把多镜在 3D 空间里 staging，每镜空间控制 + oriented 3D bbox。
4. [ShotVerse — arXiv:2603.11421](https://arxiv.org/abs/2603.11421)：把不相邻单镜轨迹对齐到同一全局坐标系——我们缺的“相机表”。
5. [Probing into Camera Control of Video Models — arXiv:2605.14815](https://arxiv.org/abs/2605.14815)：training-free 位移场相机控制 + 多视图 benchmark，记录每模型相机偏差。
6. [SpheRoPE — arXiv:2606.32033](https://arxiv.org/abs/2606.32033)：通用模型“fail to satisfy the rigorous topological constraints” of ERP；球面 RoPE + 畸变 CFG。
7. [Wan360 / MUGEN — arXiv:2609.38077](https://arxiv.org/abs/2609.38077)：全景视频生成的接缝/极区/Plücker ray 改造，说明 360 路线的工程量。
8. [VGGT — arXiv:2503.11651](https://arxiv.org/abs/2503.11651)：<1s feed-forward 相机+深度+点图；本地 `DA3Inference` 是同族测量工具。
9. [DUSt3R/MASt3R/VGGT aerial evaluation — arXiv:2507.14798](https://arxiv.org/abs/2507.14798)：多视图位姿可靠性随图像数量/几何复杂度下降的失败边界。
10. [VideoScene — arXiv:2504.01956](https://arxiv.org/abs/2504.01956)：视频先验 3D 的 “reconstruction artifacts that do not align with real-world geometry”。
11. [PAR2 Labs, Greybox Previz to 4K AI Film (2026)](https://par2labs.com/works/greybox-previz-to-ai-film)：14 相机、28–120mm、固定 bearing、playblast、clean plate——生产级灰盒 previz 案例。
12. [ComfyUI Wan 2.2 Fun Camera Control 官方工作流](https://comfy.org/hub/workflows/wan-2-2-14b-fun-camera-control-9dac2dae8bfc/) + [docs](https://docs.comfy.org/tutorials/video/wan/wan2-2-fun-camera)：证明 camera-embedding I2V 是一等能力，也证明它只有预设。

**补充（按类别）**

- 3D 场景生成： [Text2Room](https://arxiv.org/abs/2303.11989) · [SceneScape](https://arxiv.org/abs/2302.01133) · [LucidDreamer](https://arxiv.org/abs/2311.13384) · [WonderWorld](https://arxiv.org/abs/2406.09394) · [WonderJourney](https://arxiv.org/abs/2312.03884) · [CAT3D](https://arxiv.org/abs/2405.10314) · [SceneCraft](https://arxiv.org/abs/2403.01248) · [Director3D](https://arxiv.org/abs/2406.17601)
- 全景： [Imagine360](https://arxiv.org/abs/2412.03552) · [ViewPoint](https://arxiv.org/abs/2506.23513) · [TiP4GEN](https://arxiv.org/abs/2508.12415) · [dual-cubemap depth](https://arxiv.org/abs/2203.09733)
- 相机/几何控制： [CameraCtrl](https://arxiv.org/abs/2404.02101) · [CamTrol](https://arxiv.org/abs/2406.10126) · [GimbalDiffusion](https://arxiv.org/abs/2512.09112) · [ReRoPE](https://arxiv.org/abs/2602.08068) · [CameraAnything](https://arxiv.org/abs/2607.24591) · [StreetCrafter](https://arxiv.org/abs/2412.13188) · [UniWorld-View](https://arxiv.org/abs/2608.04701) · [ControlNet](https://arxiv.org/abs/2302.05543)
- 重建/资产： [MASt3R](https://arxiv.org/abs/2406.09756) · [3DGS survey](https://arxiv.org/abs/2401.03890) · [TRELLIS](https://arxiv.org/abs/2412.01506)
- 多镜/世界模型： [Genie](https://arxiv.org/abs/2402.15391) · [MovieGrid](https://arxiv.org/abs/2609.06373) · [DreamShot](https://arxiv.org/abs/2604.17195)
- 生产实践： [Lynxflow/updream Previs Studio](https://blog.lynxflow.co/en/posts/ai-video-enters-the-previs-stage-as-3d-blockouts-improve-shot-control/) · [I3D 2026 posters（Scene2Scene）](https://i3dsymposium.org/2026/posters.html)

> **未验证/保留**：Scene2Scene 的 ACM 全文被 Cloudflare 拦，只按 I3D 程序页引用标题/作者/venue；`wassermanproductions/blockout` README 抓取超时，未作为结论依据；Genie-3 博客抓取失败，只引 Genie 论文。外部研究原件与本地取证见 `.tmp-research/spatial-consistency-external.md`。
