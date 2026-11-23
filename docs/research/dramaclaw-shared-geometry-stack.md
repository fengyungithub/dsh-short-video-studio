# dramaclaw 的「一套共享几何」：七阶段拆解

> **性质**：机制说明文档，不是插件契约。模型名 / 文件路径只作证据。
> **对象**：`/Users/seiue/Workspace/dramaclaw`（DramaClaw / SuperTale CE，Elastic-2.0）
> **与其它文档的关系**：
> - 管线级对标与 fl2v 结论 → [dramaclaw-pipeline-comparison.md](./dramaclaw-pipeline-comparison.md)
> - 白模 DSL / 编译器 / 软光栅细节 → [dramaclaw-3d-previz.md](./dramaclaw-3d-previz.md)
> - 空间一致性的通用机制（A/B/C）与本地实测 → [spatial-consistency-research.md](../spatial-consistency-research.md)
>
> 本文只回答一件事：**「一套共享几何」在他们的代码里具体是怎么落成一条流水线的——几个阶段、每阶段吃什么吐什么、为什么这么设计、哪里会坏。**

---

## 0. 一句话与总览

**一句话**：他们把「一个场景」做成**一个可复用的 3D 片场**（契约 + 360 全景 + 3DGS 世界），每一条 beat 只是这个片场上的一台相机；相机取景被固化成**控制帧**，再翻译成**草图**，最后才进入图像/视频生成。

**五层是能力层，落地是七个阶段**：

```text
[0] 场景输入        master.png + reverse_master.png（或 360 / 文本 / 单图）
      │
[1] 重叠分析        overlap_continuation_analysis.json   ← 两张图侧边到底是"同一物"还是"延续面"
      │
[2] 空间契约        scene_spatial_contract.json          ← 坐标自由的拓扑 + 排他锁 + 推断区
      │
[3] 360 全景        pano_360.png                         ← 把两份半球缝成一圈（2.5D 近似）
      │
[4] 3DGS 世界       pano_sharp_merged.sog + stage_manifest.json  ← 6 面 → SHARP → 合并点云
      │
[5] 逐 beat 控制帧  director_control_frames/epNNN/beat_MM/{combined,env_only,actor_mask,frame_meta}
      │
[6] 生产草图        sketches/epNNN/beat_MM.png           ← 3D 投影 → 故事板线稿（只换语言不换结构）
      │
[7] 首帧 / 视频     frames/epNNN/beat_MM.png → videos/beats/epNNN/beat_MM.mp4
```

| 阶段 | 主要输入 | 谁在做 | 关键产物 | 谁在查 |
|---|---|---|---|---|
| 0 场景输入 | 场景 master / reverse / 360 / 文本 | 人 + 图像模型 | `assets/scenes/<scene>/master.png`、`reverse_master.png` | 人眼 + 场景菜单 |
| 1 重叠分析 | master + reverse 拼接对照图 | 视觉 LLM（`SCENE_OVERLAP_ANALYSIS_MODEL`） | `overlap_continuation_test/overlap_continuation_analysis.json` | 四分类 + confidence |
| 2 空间契约 | 8 面板契约表 + 重叠分析 | 视觉 LLM（`SCENE_SPATIAL_CONTRACT_MODEL`）+ 确定性后处理 | `scene_spatial_contract/scene_spatial_contract.json` + `_sheet.jpg` | schema 版本 + 锁合法性 |
| 3 360 全景 | master(REF1) + reverse(REF2) + 方位图(REF3) + 拓扑条(REF4) + 两段 prompt insert | 图像模型 | `director_worlds/<scene>/v1/pano_360.png`、`scene_360_generation/` | 接缝 / 极区 / 畸变（提示词 + 人眼） |
| 4 3DGS 世界 | pano（或单面 master/reverse） | `pano_sharp.py`（Apple ml-sharp + 可选 DA-2 depth） | `*.sog/.ply`（pano/master/reverse）、`scene.collision.glb`、`stage_manifest.json` | manifest 完整性、碰撞、pano 修正角 |
| 5 控制帧 | 3DGS 世界 + beat 表 + beat blocking + 演员/道具标记 | PlayCanvas 舞台（人 / agent 摆机位）+ 后端图层切分 | `director_control_frames/epNNN/beat_MM/` 六件套 | `frame_meta` 完整性 + 接触面规则 |
| 6 生产草图 | 控制帧 + 角色身份色 + 风格 | 图像模型（NanoBanana 1×1 模式） | `sketches/epNNN/beat_MM.png` | VLM 视觉门 + 失败码注册表 |
| 7 首帧/视频 | 草图 + 身份图 + 场景锚 | 图像模型 → 视频模型 | `frames/…`、`videos/beats/…` | 首帧质检 / 连贯性 / 一致性 |

---

## 1. 「共享」到底共享的是什么

不是提示词，不是参考图，而是**三样场景级资产**：

1. **一份拓扑契约**（文字，坐标自由）：谁在哪面墙、哪些是同一件、哪里没拍到。
2. **一个 3D 世界**（点云 + 碰撞体 + 清单）：可以换机位、可以取景、可以导出图层。
3. **一套像素化通道**（控制帧 → 草图）：把几何"翻译"成生成模型能吃的图像条件。

每镜复用的是这三样；**每镜重新生成的只有一张草图和一个镜头**。

这对应工业剧组的三件东西：平面图（契约）、搭好的实景（3D 世界）、场记单（每镜的取景与站位）。

---

## 2. 阶段 0：场景输入——**必须成对**

**输入**：`assets/scenes/<scene>/master.png`（正面半球视觉圣经）+ `reverse_master.png`（同一相机点 yaw-180 的背面半球）。

- 生成入口：`POST /scenes/{name}/master/generate-async`、`…/reverse/generate-async`；也支持上传。
- 另有三种冷启动：上传 360（`pano/upload`）、文本→360（`pano/generate-async`，`source="text"`）、自定义点云（`custom/upload`）。

**原理**：一张图只能给一个半球；要造 360，必须有第二个半球。这不是"更多参考图"，而是**覆盖的另一半**——这也是为什么他们明确反对"一个场景多张不同角度的卡"（那只会得到互相矛盾的先验）。

**产物判据**：两张图风格/材质/光位必须可缝；后面所有锁都建立在这两张图上。

---

## 3. 阶段 1：重叠分析——先把「左右接合」判成四类

**输入**：master 与 reverse 拼成的对照图。
**执行**：`director_world/scene_overlap_analyzer.py` → 视觉 LLM，`max_tokens=2200`。

**输出的核心是 `pairs[]`**，每个侧接合（`left_side_join` = MASTER_LEFT + REVERSE_RIGHT，`right_side_join` = MASTER_RIGHT + REVERSE_LEFT）判一个 **relationship**：

| 取值 | 含义 | 下游动作 |
|---|---|---|
| `overlap_only` | 两边拍到的是**同一批物体**（重叠区） | 合并成一件（merge_once） |
| `continuation_only` | 两边是**连续面**（同一面墙的延续） | 平滑延续（continue_smoothly） |
| `mixed_overlap_and_continuation` | 既有同物也有延续 | 分项处理 |
| `conflict_or_unrelated` | 对不上（可能是两个房间） | 提示冲突，交人判断 |

另外输出 `overlap_items[].merge_instruction`、`continuation_items[].stitch_instruction`、`front_unique_items`、`back_unique_items`、`do_not_duplicate`、`pano_prompt_insert`、`confidence`。

**原理**：360 缝合的失败几乎都来自"同一件东西被画了两份"或"连续的面被切断"。这四分类把这件事变成**可枚举的判断**，而不是让生成模型自由发挥。它是阶段 2 的输入（契约会引用它），也是阶段 3 prompt 的一段插入。

**失效处理**：由 `stage_asset_tasks.py` 按 **mtime** 判断是否需要重跑（`analysis_path.stat().st_mtime < max(master, reverse)`）；LLM 网关不可配置时**跳过**（`scene_analysis_gateway_configured()`），流程继续但少一层锁。

---

## 4. 阶段 2：空间契约——把空间降解成「拓扑 + 分区 + 排他」

### 4.1 输入拼图：8 面板契约表

`make_contract_sheet()` 把两张图拼成 8 格（`scene_spatial_contract_sheet.jpg`）：

| 格 | 内容 | 标注 |
|---|---|---|
| 1 | FULL MASTER | 正半球 |
| 2 | FULL REVERSE | 背半球 / **接缝中心** |
| 3 | MASTER 左 38% | → pano x=0..25 / 接缝侧 |
| 4 | MASTER 中 38% | 前墙 |
| 5 | MASTER 右 38% | → pano x=25..50 |
| 6 | REVERSE 屏左 38% | → pano x=50..75 |
| 7 | REVERSE 中 38% | 后墙 |
| 8 | REVERSE 屏右 38% | → pano x=75..100 / 接缝侧 |

**为什么这样切**：让模型同时看到"整幅（判尺度）"和"边缘特写（判接合）"，并把每一格**预先绑定到 pano 的一个 x 区间**——方位不是模型猜的，是拼图时就编码进去的。

### 4.2 契约的坐标约定：**safe-seam 布局**

```text
x=0% / 100%  = 低细节左侧接缝（MASTER 左 ↔ REVERSE 屏右）
x=25%        = MASTER 正面中心
x=50%        = 右侧接合（MASTER 右 ↔ REVERSE 屏左）
x=75%        = REVERSE 背面中心
```

**至少四条硬约束写死在提示词里**（`build_prompt()`）：

1. 接缝只能落在**低细节侧墙**，不许切门 / 走廊 / 展示板 / 柜子；
2. 背面中心在 x=75%，**不许落在 x=0/100 的接缝上**；
3. REVERSE 屏左 → x=50..75、屏右 → x=75..100（**不允许把 reverse 镜像**）；
4. 大件且占墙的物件：正面中心件只能在 x=25%，背面中心件只能在 x=75%，**不许拿背墙家具去填 x=50 的右侧接合**。

### 4.3 输出 schema（`scene_spatial_contract_v8_topology_only_locks`）

| 字段 | 含义 | 用途 |
|---|---|---|
| `walls.{front,back,left,right}` | 每面墙的 `panorama_position` / `source` / `must_preserve[]` / `shared_overlap[]` / `inferred_fill[]` | 逐墙的"必须保留清单" |
| `must_preserve[].{name,type,count,source_view,source_side,panorama_zone,size_lock,visual_identity,must_not_become[]}` | 每件陈设的身份、计数、尺度锁、方位、禁止变成什么 | 生成时逐条约束；审核时逐条核对 |
| `joins[].{merge_once,continue_smoothly,do_not_duplicate}` | 侧接合的三类处理 | 直接来自阶段 1，做**确定性合并** |
| `must_not_transform[]` | 源物体 / 禁止变换 / 理由 | 防"大件变小、小件变大" |
| `direction_exclusion_locks[].{required_direction,required_panorama_zone,must_not_appear_in,reason}` | 方向排他 | 防"前墙的东西漂到侧接合" |
| `coverage_assessment.{master_coverage,reverse_coverage,coverage_gaps[]{area,description,inference_rule}}` | 覆盖率与**推断区** | 允许模型补，但必须显式声明补哪里、怎么补 |
| `pano_prompt_insert` | 一段压缩后的硬约束 | 直接拼进 360 生成 prompt |

**关键：契约是坐标自由的**。提示词明确要求 *"Do not output bbox or original-image coordinates."*、*"The downstream topology guide is coordinate-free."* —— 模型只回答"看到什么、属于哪个方位、多大、几件"，**不回答 xyz**。

### 4.4 确定性后处理（不是模型做的部分）

- `apply_overlap_analysis()`：把阶段 1 的 `overlap_items` / `do_not_duplicate` 合并进契约（含去重、唯一性判断、同义名匹配，`_is_unique_overlap_anchor` 等）。
- `add_direction_exclusion_locks()`：按"前/后中心的大件"规则**自动生成排他锁**，理由字段写死。
- `synthesize_prompt_insert()`：把 schema 渲染成生成 prompt 的硬约束块（`SAFE-SEAM ORIENTATION LOCK` / `FRONT/BACK DIRECTION LOCK` / `SHARED OVERLAP LOCK` / `DIRECTION EXCLUSION LOCKS` / `COVERAGE GAPS` / 逐墙 `MUST PRESERVE` + `COUNT/SCALE LOCK`）。

**原理**：**凡是能确定性算的，就不交给模型**。模型负责读图与命名，代码负责合并、排他、渲染成约束。

### 4.5 失效与重建

`needs_contract = 不存在 || mtime < max(master, reverse, analysis) || schema 版本不符`。改一张参考图 → 分析 → 契约 → 全景 → 点云 → 控制帧，**全链重算**。所以顺序必须是"先把两张图定死，再往下走"。

---

## 5. 阶段 3：360 全景——把两个半球缝成一圈

**输入（4 张图 + 2 段文本约束）**：

| 引用 | 内容 | 角色 |
|---|---|---|
| REF1 | master.png | 正面半球视觉圣经（身份/风格/前半设计） |
| REF2 | reverse_master.png | 背面半球视觉圣经（必须 yaw-180 对位） |
| REF3 | direction_alignment_guide.jpg | **纯方位图**：标出 screen-left / center / screen-right，禁止把标签画进结果 |
| REF4 | topology_strip_2to1.jpg | 2:1 拓扑条（两图按分区拼好的参考） |
| 文本 | 契约 `pano_prompt_insert` | 逐墙必须保留 / 方向锁 / 推断区 |
| 文本 | 重叠分析 `overlap_prompt_insert` | 接合处 merge / continue / 不重复 |

**产物**：`pano_360.png`（严格 2:1）、`scene_360_generation/`（每次生成的 trace 与 manifest）、以及写进 `stage_manifest.json` 的 `pano_path` + `pano_correction`。

**pano_correction**：因为接缝放在左侧低细节墙，全景的"正面"并不在图像中心；因此记录一个球面修正 `yaw = -90°`（`SAFE_SEAM_SPHERE_YAW_DEG`），让 3DGS / 查看器里**默认 yaw 0° 仍然朝向 master 正面**。

**提示词里的验收清单**（就是这一层的判据）：2:1、水平接缝闭合、地平线居中、墙线在球面缠绕后仍直、门窗矩形不融不复制、接缝不切独特物件、极区干净无黑洞、无文字/边框/鱼眼/立方体图集。

**原理**：全景是**单点、零视差**的 2.5D 近似——它只解决"同一相机点看一圈"，不解决"换位置"。它的价值不是当最终场景资产，而是**给 3DGS 一个全向输入**。所以它必须干净、无缝、无人物、无剧情道具。

---

## 6. 阶段 4：3DGS 世界——把图像"立起来"

### 6.1 两条造世界路径

| 路径 | 输入 | 产物 | 适用 |
|---|---|---|---|
| **pano → 3DGS** | `pano_360.png` | `pano_sharp_merged.sog/.ply` | 有 master+reverse（主流） |
| **单面 → 3DGS** | master 或 reverse 单图 | `master_sharp.sog`、`reverse_sharp.sog` | 只有一张图、或要"正面视角的世界" |
| 上传 360 / 自定义 | 已有 360 / 现成点云 | `custom.ply/.sog/.splat/.ksplat` | 实拍/外购资产 |
| 体素世界（可选） | 360 | `scene.voxel.json` | 喜欢"方块感"的分镜台（需 Node 运行时） |

### 6.2 pano → cubemap → SHARP → 合并

`director_world/pano_sharp.py` 的流程（自带说明：*"Minimal panorama → cubemap → SHARP → merged 3DGS builder"*）：

1. 归一化到严格 2:1（`normalize_pano_2to1`）；
2. 切成 **6 个立方体面**（`--cubemap-dir`，落 `pano_sharp_runs/<ts>/cubemap_faces/{front,right,back,left,up,down}.png`）；
3. 每面过 **Apple ml-sharp**（image → 3DGS）——权重从 Apple CDN 拉，`sharp_2572gikvuh.pt`；
4. 用**距离图**把 6 面统一到同一尺度后合并，输出 `pano_sharp_merged.ply`，再压成 `.sog`；
5. 可选 **DA-2 等距柱状深度**替代常量距离图（生产质量路径，代码里保留 `--depth-source da2`）。

**为什么是 6 面而不是整张全景**：主流 3DGS 重建模型吃的是**透视图像**；等距柱状投影在极区畸变极大，直接喂会崩。切成 6 面等于把球面问题变成 6 个"普通照片"问题。

**为什么还要 DA-2**：默认常量距离图只能保证"看着像同一个房间"，**不保证尺度**。DA-2 给每像素距离，才谈得上跨面尺度一致。

### 6.3 `stage_manifest.json`：世界的"户口本"

`director_worlds/<scene>/v1/stage_manifest.json`，schema `stage_manifest_v1`，记录：

- `source`：`custom_scene | uploaded_360 | uploaded_master | text_to_360 | single_face_master | single_face_reverse`
- `pano_path`、`ply_path`、`pano_ply_path`、`master_ply_path`、`reverse_ply_path`、`custom_scene_path`
- `collision_glb_path`（`scene.collision.glb`，给舞台做碰撞/贴地）
- `voxel_json_path`
- `pano_correction`（front yaw + 球面修正）
- `pano_sharp_args` / `single_face_sharp_args` / `scene_360_args`（**可复现参数**）
- `scene` / `scenes_by_source_id` / `active_source_id`（一个场景可以有多个"源世界"，当前激活哪个）

这份 manifest 是三方的共享真相：编辑器 UI、导演台 URL 生成、下游参考解析都读它。

### 6.4 原理与边界

- **原理**：图像 → 3DGS 是"视觉上成立"的重建。它给的是**可换机位取景**的环境，不是可测量的建筑。所以后面所有校验都不测"米"，只测"关系"（墙在哪、谁和谁同侧）。
- **边界**：单点全景 + 近似深度 ⇒ 相机**平移**越大越假；拉丝/糊面/动态鬼影都可能有；灰盒感要靠下一层"翻译"洗掉。这也是他们为什么要把 3D 世界**再翻译成草图**，而不是直接拿 3D 截图去生成。

---

## 7. 阶段 5：逐 beat 控制帧——几何第一次变成像素

### 7.1 舞台与操作

- 舞台：`viewer/supertale_playcanvas_3gs_stage.html`（默认 `127.0.0.1:9024`），在浏览器里加载 3DGS/360/网格三者之一。
- 编辑器 URL 由 `DirectorWorldService.make_editor_url()` 拼：带 `scene_3gs_ply_fs`、`master/reverse/pano` 四类 PLY、`blockings_dir_fs`、`control_frames_dir_fs`、`shape_hint_registry_fs`、`actor_state_registry_fs`。
- 每镜要摆三样东西：**机位**（位置/朝向/FOV/画幅）、**演员人偶**（身份 + 状态/姿势 + 标记色）、**道具/置景标记**（hero prop 与 staging 替身）。
- staging 替身可由 LLM 提案（`staging_prop_ai.py`：只加一个 `prop_staging` 对象，映射到 `shape_hint` 预设，如 `quadruped_mount` / `wheeled_artillery` / `pile`），**不重生成世界**。
- 每镜的摆位存 `director_blockings/epNNN/beat_MM.json`；场景级世界快照存 `director_worlds/<scene>/v1/stage_manifest.json` 的 `scene` / `scenes_by_source_id`。

### 7.2 导出的六件套

`director_control_frames/epNNN/beat_MM/`：

| 文件 | 内容 | 用途 |
|---|---|---|
| `combined.png` | 环境 + 演员/道具（视口遮挡关系保留） | 主参考（导演渲染） |
| `env_only.png` | 只有环境（无演员/道具） | 环境板、图层合成 |
| `actor_overlay_black.png` | 黑底 + 演员/道具网格 | 抠图层 |
| `actor_mask.png` | 白在黑上的遮罩 | 合成掩码 |
| `env_actor_only.png` | 环境 + 演员（**剔除道具/置景标记**） | 给图像模型"只改环境+人"的干净底 |
| `prop_staging_overlay.png` / `prop_staging_mask.png` | 道具/置景标记的透明层与掩码 | 置景是"制作标记"，不该进成片 |
| `frame_meta.json` | `director_frame_meta_v1`：source（ply/url/pano/collision）、camera（mode/aspect/state）、layer、actors[]（identity_id/marker_color/state）、props[]/stagings[]（type/category/marker_color/semantic_label/shape_hint）、beat_context | 下游做颜色法、身份绑定、审核的机器可读凭据 |

### 7.3 原理：三层分离

- **环境**：由 3DGS 决定 → 空间真相；
- **人偶**：由身份 + 标记色决定 → 站位与"这是谁"的载体（草图阶段用颜色代替脸）；
- **道具/置景**：是**制作标记**，不是美术 → 从模型看到的图里剔除（`env_actor_only`），只在需要时用 overlay 合回去。

这样模型看到的输入永远是"干净环境 + 彩色人偶"，不会把灰色方块、贴图噪声、道具标记当成要画的东西。

### 7.4 这一层会坏在哪

3DGS 的视口遮挡/投影不完美：人偶可能"陷进"桌子、被压扁、贴在错误的深度。所以他们不在这一层修，而是把**修法写进下一层的提示词**：把投影错误当"控制帧 artifact"，按**最小物理修正**在当前屏幕区域内修，**不许换座位、换机位、换房间**。

---

## 8. 阶段 6：控制帧 → 生产草图——只换语言，不换结构

**执行**：`director_world/control_frame_to_sketch.py` → `NanoBananaGridGenerator`，**1×1 单格模式**（默认 `1x1_2-3_sketch`，画幅 2:3；也会按控制帧实际比例选 `1x1_16-9/9-16/1-1`）。

**产物**：`sketches/epNNN/beat_MM.png`（或 scoped 文件名后 promote 到规范路径）。

### 8.1 提示词的全部要点（这是整套系统最浓缩的一段）

`DIRECTOR CONTROL FRAME LOCK`：

1. **只当空间/机位输入，不当像素保留**：翻译成故事板线稿风格；
2. **必须保留**：camera intent、crop、FOV、地平线、镜头距离、物体屏幕位置、演员屏幕区域、桌沿/凳位/窗-扇-墙关系、柜台侧、调料/物件摆放、局部家具拓扑；
3. **家具接触是调度的一部分**：坐着的人偶必须坐在可见/可推断的座位上，**不许陷进桌面/柜台/长凳体积**；腿可以伸到桌下，但髋/躯干/头必须在家具体外且有可读的遮挡关系；
4. **投影错误最小修正**：若 3DGS 的标记穿模/深度排序错误 → 当作控制帧 artifact，在**同一屏幕区域**内做物理合理的最小调整；不许换座位/换桌/换侧/换机位；
5. **不照抄投影缺陷**：鱼眼弯曲、超广角拉伸、弯墙、驼背柜台、扭曲地面、断开的墙/地 → 修成一个连贯的故事板透视（直的建构线），但**不许改机位/裁切/尺度/物体顺序/家具位置**；
6. **门窗拓扑锁死、表面状况不锁**：门洞通不通、开/关、侧角、纵深线索、屏幕区域都要保持；但**不许把脏污/破损/材质/反射带进草图**（那些属于后面渲染阶段）；
7. 环境重画成**简化线稿 / 浅灰建构**，风格化留给后续渲染。

### 8.2 为什么必须有这一层

- 裸 3D 截图不能直接当首帧（灰盒化、畸形、标记入画）——与本插件 `blockout-3d` 的实测结论一致；
- 但**直接文生图**会丢掉机位与屏幕位置。草图是唯一同时满足"结构不变 + 语言换掉"的中间态；
- 它也是**修正投影误差的唯一合理位置**：模型有足够的自由度把"穿模/弯墙"修成"物理合理"，同时被约束不许改结构。

### 8.3 身份色的机器可读环

- 项目里给每个 identity 分配草图色（`assign-colors`）；
- `frame_meta.actors[].marker_color` 必须与之一致（代码里有 `_write_canonical_director_ref` 做规范化，并注明"图像参考、prompt COLOR LAW、下游渲染颜色检测必须用同一套色"）；
- 草图提示词里有 `COLOR LAW (NON-NEGOTIABLE)`：命名角色有指定色块、无名群演只能是灰色方向人偶、全局道具色只作用于被点名的那件、置景替身只能是黑白线稿。

**原理**：在草图语言里，**颜色就是身份**（脸不可靠、线稿没细节）。把颜色变成契约字段，跨镜身份就变成"颜色对不对"这个可判定问题。

---

## 9. 阶段 7：草图 → 首帧 → 视频

- **首帧生成**：草图是**构图绝对真相**；场景锚图只提供建筑/材质/陈设/地点身份/氛围；身份图锁人；3DGS 粗糙环境只当材质/机位参考且必须清 splat 噪声。
- **背景选择是 beat 级显式决定**：默认用场景正面 master；要换角度时，可以显式选一张 beat 级背景（`selected_background.png`，来自 360 查看器截图或上传），或直接用 `director_image`（控制帧）当场景参考。
- **视频**：`first_frame` 主线；`keyframe`（fl2v）可选；连续性靠尾帧承接。

**原理**：几何约束在阶段 5–6 已经"像素化"完毕，到这里只剩下"把这张图动起来"，所以视频模型不需要知道 3D 世界的存在。这就是这套架构能接任何视频模型的原因。

---

## 10. 校验点地图

| 层 | 可判定物 | 谁判 | 失败后 |
|---|---|---|---|
| 重叠分析 | 四分类 + `do_not_duplicate` + confidence | LLM + 人 | 重跑 / 人工裁定 |
| 契约 | schema 版本 + 锁合法性 + 逐墙清单 | 代码（后处理） | 重算契约 |
| 全景 | 2:1 / 接缝 / 极区 / 畸变 / 无文字 | 提示词 + 人眼 | 重生成（可换模型/seed） |
| 3DGS | manifest 完整性 / 碰撞 glb / pano 修正角 | 代码 | 重跑 pano_sharp / 重摆 |
| 控制帧 | `frame_meta` 完整 / 接触面关系 | 代码 + 下游提示词 | 重摆机位/人偶 |
| 草图 | VLM 视觉门 + 失败码（`cross_beat_blocking_drift` / `scene_anchor_drift` / `shot_scale_angle_mismatch`） | VLM（unsure→pass） | 定向修图（correction worker） |
| 首帧/视频 | 首帧质检 / 连贯性 / 一致性 / 帧级审核 | VLM + 人工审核开关 | 重渲 / 收敛轮次 |

> 注意：**每层都有校验，但没有一层是"全自动闭环"**。契约与全景靠提示词约束（不可复现）；3DGS 靠人工判断；控制帧靠摆位的人；草图靠 VLM（保守放行）。这套系统的一致性上限，最终由"摆机位的人"和"VLM 判得准不准"共同决定。

---

## 11. 六个原理（为什么这样设计）

**P1 空间问题必须先变成"分配问题"**
"窗在哪面墙、谁是同一件、哪里没拍到"是可枚举的离散断言；文字描述和参考图都判不了真假。契约就是把空间降解成这种断言表。

**P2 坐标是模型的弱项，拓扑是强项**
契约刻意坐标自由（只有 `x=25%` 这种分区，没有 bbox / xyz）；物理位置由投影/渲染去解。这与他们白模 DSL 里"让模型写位置关系、编译器解坐标"是同一个思想。

**P3 几何只能以像素进入生成器**
模型不吃相机矩阵，只吃图。所以 3D 必须变成控制帧，控制帧必须变成草图，草图才进首帧。任何"把位姿当参数喂给视频模型"的想法，在这条链上都不成立。

**P4 每次降维都要"换语言"，但只换语言**
3D 渲染 → 线稿 → 成片渲染，三次换语言，三次都在说"保留结构、替换表现"。这是他们不用 ControlNet 却仍能锁空间的真正原因：**硬结构不是靠条件强度，而是靠上游已经画好的图**。

**P5 每层都要有一个可判定物**
契约（锁）、manifest（完整性）、frame_meta（谁在哪）、颜色法（谁是谁）、失败码（错在哪）。没有可判定物的一层，错误只会在下游以"不可归因"的方式出现。

**P6 复用的是场景资产，不是每镜提示词**
一个 scene → 一个 world → 每 beat 一台相机。这正是 PAR2 Labs 那种"14 台相机拍同一个 arrangement"的 AI 版；换成"每镜重新描述房间"，无论提示词多好都必然漂移。

**P7（经济性）越靠上游越贵**
改 master → 重算 overlap → 重算契约 → 重生成全景 → 重跑 3DGS → 重摆所有机位。所以他们的流程是"**先把两张图定死，再往上叠**"，而不是边做边改。

---

## 12. 代价与边界（诚实清单）

1. **必须成对**：没有 reverse 就要先生成一张；单图场景只能走单面 PLY（视角受限）。
2. **全景是一次图像模型调用，3DGS 是一次 6 面推理**：都依赖外部/本地重资产（SHARP、可选 DA-2、MPS/CUDA）。不是"插件里装个节点"能解决的。
3. **3DGS 不是测量**：单点全景 + 近似深度 ⇒ 相机平移越大越假；尺度/视差/材质都只是"看着对"。
4. **成本中心是摆机位**：每 beat 都要有人在 3D 舞台里摆机位、摆人偶、摆道具；这是人力，不是算力。
5. **镜内运镜没有几何约束**：控制帧是每 beat 一张静态图；推拉摇移靠视频模型自由发挥（所以他们的 beat 只有 3–5s）。
6. **单镜/多场景的片子不划算**：全套只在"同一场景多镜"时回本。
7. **许可**：Elastic-2.0；代码不能搬，思路可以。
8. **它没有解决"跨场景"**：换场景就是换 world，跨场景一致性仍靠角色/风格资产，不靠几何。

---

## 13. 对本插件的最小可迁移集

> 结论先说：**抄"契约 → 控制帧 → 草图"这条"几何换语言三次"的链，不要抄 360/3DGS/PlayCanvas。** 我们已经有 Topview 真 3D，缺的是"把几何变成像素条件"的那一段和"把空间变成可判定断言"的那一层。

| 档 | 动作 | 成本 | 对应他们的哪一段 |
|---|---|---|---|
| **T0（0 代码）** | 地理卡升级为"双图契约 + 三类锁（方向排他 / 重叠合并 / 推断区）"；镜头表 `参考锚点` 增「不可见地标」；`geographyGate` 扩校验 | 1–2 天，纯文案 + 一个门 | 阶段 2 |
| **T1（脚本）** | 投影对账：把地理卡地标按镜头机位投影回画面，与 `参考锚点` 声明对账（我们有真相机，比他们的 `scene.seen` 更硬）；白模代表帧当 **clean plate** → i2i 生成"本镜首帧"（关键帧层） | 3–5 天 | 阶段 5–6 的等价物（不上 PlayCanvas） |
| **T2（能力）** | `video.control2video`（白模视频 → depth → Fun-ControlNet）或 r2v 锚帧注入 | 2–4 周 | 阶段 7 的硬条件通道 |
| **不搬** | 360 生成 + 3DGS + in-browser 编辑器 | — | 我们用 Topview 白模替代 3DGS；用 CLI 渲帧替代 PlayCanvas |

**如果只抄一件事**：抄阶段 6 的那段 `DIRECTOR CONTROL FRAME LOCK` 思路——**"保留结构，替换语言，投影错误按最小物理修正"**。我们现在的白模→成片是"软参考视频"，缺的正是这次"显式翻译"。

---

## 14. 证据索引（行号相对 dramaclaw 仓库根）

**阶段 1：重叠分析**
- `src/novelvideo/director_world/scene_overlap_analyzer.py:1-30`（定位与默认）、`:200-255`（输出 schema 与四分类）、`:367-374`（不重复插入块）

**阶段 2：空间契约**
- `src/novelvideo/director_world/scene_spatial_contract.py:33`（schema v8）、`:86-148`（8 面板契约表）、`:181-296`（坐标约定与 schema 提示）、`:657-777`（合并重叠分析）、`:799-862`（方向排他锁）、`:902-1000`（prompt insert 渲染）
- `src/novelvideo/stage_asset_tasks.py:1300-1450`（mtime 失效 + 自动跑分析/契约）

**阶段 3：360 全景**
- `src/novelvideo/director_world/scene_360_builder.py:59`（safe-seam yaw −90）、`:113-175`（REF 角色定义）、`:400-455`（投影/风格/负向要求）、`:485-530`（方位图）、`:533-651`（2:1 拓扑条）、`:718-753`（契约加载）、`:805-1130`（生成主流程）

**阶段 4：3DGS**
- `src/novelvideo/director_world/pano_sharp.py:1-12`（流程与近似说明）、`:116-330`（CLI：pano/cubemap/depth/输出）
- `src/novelvideo/director_world/stage_manifest.py:1-50`（manifest schema）、`:75-124`（读写）、`:161-258`（PLY/碰撞/pano 解析）、`:365-440`（多源世界快照）
- `src/novelvideo/director_world/paths.py:1-144`（世界/阻塞/参考目录约定）

**阶段 5：控制帧**
- `frontend/src/features/viewer-kit/three-d/directorManifest.ts:100-160`（`director_frame_meta_v1` / `director_control_bundle_v1`）
- `src/novelvideo/director_world/control_frame_compose.py:1-20`（图层合成约定）
- `src/novelvideo/director_world/control_frame_layers.py:1-20`（六件套与"道具标记剔除"）、`:160-230`（切层实现）
- `src/novelvideo/director_world/staging_prop_ai.py:1-40`（置景替身提案）
- `src/novelvideo/director_world/service.py:120-230`（舞台 URL 与参数）
- `src/novelvideo/director_world/store.py`（beat blocking 读写）

**阶段 6：草图**
- `src/novelvideo/director_world/control_frame_to_sketch.py:1-10`（"下游只消费草图"）、`:98-146`（1×1 画幅选择）、`:414-620`（转换主流程）
- `src/novelvideo/generators/prompt_builder.py:2895-2945`（COLOR LAW）、`:2946-3060`（DIRECTOR CONTROL FRAME LOCK）

**阶段 7：下游**
- `src/novelvideo/utils/asset_resolver.py:330-470`（场景参考解析：director image / master / 360 面）
- `src/novelvideo/generators/prompt_builder.py:1846-1874`（构图优先级裁决）
- `src/novelvideo/seedance2_i2v/assets.py:943-990`（首帧/尾帧装配）

**校验层**
- `src/novelvideo/verification/failure_registry.py:216,240,261`（空间三条失败码）
- `src/novelvideo/verification/sketch_visual_gate.py:110-160`（VLM 门 + 契约上下文）
- `src/novelvideo/verification/frame_verifier.py`、`continuity_verifier.py`、`consistency_verifier.py`
