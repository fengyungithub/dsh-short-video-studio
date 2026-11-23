# dramaclaw 的 3D 预演（previz）实现调研

> 调研对象：<https://github.com/dramaclaw/dramaclaw>（main @ `f0d0b66`，2026-11-20 拉取）
> 方法：`--filter=blob:none` 稀疏检出 + 逐文件阅读；文内行号均对上述 commit。
> 规模参考：3D 预演前端 `frontend/src/features/previz` 共 **103 个源文件 / 28,911 行**，配套测试 **105 个文件**；后端白模编译器 `src/novelvideo/director_world/blockout` 共 **8 个文件 / 2,971 行**。

---

## 0. 三十秒结论

dramaclaw 的「3D 预演」不是一个功能，而是**两条互不引用的 3D 线**，各解决一半问题：

1. **预演台 previz（P2，本调研主体）**：浏览器内的 three.js 可编辑分镜台，挂在画布上当一个节点。
   数据 = 纯数值场景 JSON（对象 + 三张时间轴表），操作 = 摆位/机位/时间线/切镜，产物 = **恒定 30fps 的 MP4** 或单帧 PNG，落成画布上的**普通视频/图片节点**。
   它自己不起任何模型：**唯一的 AI 环节是「参考图 → 白模」那一次异步任务**。
2. **导演世界 director world（另一条线，容易混淆）**：目录叫 `viewer-kit/three-d` 但底层是 **PlayCanvas**，在一个生成出来的真实感 3D 世界（3GS 高斯 / 360 全景）里摆演员/道具标记并取景，产物是**单帧控制图**（combined / env_only / frame_meta）。它和预演台**没有任何代码引用关系**，只共用「都往画布产物节点上落」这一层。

真正有独特工程价值的是**参考图 → 白模**这条链：让视觉模型写一门**只能被解析、永远不会被执行**的场景 DSL 程序，后端用**确定性编译器**把它变成可编辑几何体，再用**两条自检回路**（画面投影对账 / 白模渲染对拍）与**最多 3 次自愈重试**把模型输出收敛到「认得出是同一个场景」。

---

## 1. 系统全景

| | 预演台 `previzNode` | 导演世界 `threeDWorldNode` |
|---|---|---|
| 引擎 | three.js `0.185.1`（`frontend/package.json:69`） | **PlayCanvas** `^2.18.2`（`package.json:56`；`viewer-kit/three-d/engine/viewerApp.ts:3` `import * as pc from 'playcanvas'`） |
| 内容 | 基础几何体 + 导入模型（glb/gltf/obj） + 人偶 + 真实摄影参数机位 + 时间线 | 图片生成的 3GS/360 世界 + actor/prop/staging 标记 |
| 产物 | 整段 MP4（恒定 30fps） + 单帧 PNG | 单帧 control frame（`director_control_bundle_v1`） |
| 后端参与 | 仅「参考图→白模」一次 LLM 任务 | 每次导出落盘 `director_control_frames/epNNN/beat_MM/` |

> 别被目录名骗了：`viewer-kit/three-d/` 是历史包袱，实际引擎是 PlayCanvas。

---

## 2. 核心：参考图 → 白模（后端）

一句话链路：

```
参考图 + 可选补充说明
  → 视觉模型写 SceneBlockoutDSL 文本程序（scene.room / scene.box / scene.camera / scene.seen …）
  → ast.parse + 白名单校验（从不执行）
  → SceneIR（米制、DSL 坐标系、pydantic frozen）
  → 确定性编译 → previz objects（three.js 坐标系、primitive 契约）
  → 合理性检查（6 类硬错误 / 3 类警告）+ 可选投影对账 + 可选渲染对拍
  → 不过就带着错误清单重写（最多 3 次草稿 + 2 轮渲染核对）
  → result.json / scene_ir.json / scene.blockout.dsl / generation.json / render_N.png
```

### 2.1 为什么让模型写「程序」而不是直接写 JSON

模块开头把立场写在文档字符串里（`blockout/__init__.py:1-5`）：

> The vision model writes a SceneBlockoutDSL program. The program is parsed with an AST whitelist and compiled deterministically. **It is never executed.**

收益是三件事同时成立：

- **可校验**：语法/参数/几何约束都能在编译前给出**带行号**的具体错误（`BlockoutProgramError(message, line=…)`，`scene_ir.py:40-50`），模型能照着改——纯 JSON 只能报 schema mismatch。
- **可解释**：程序本身就是"模型怎么理解这张图"的完整记录，失败时原样落盘（`artifacts.py:153-171`）。
- **零执行风险**：`ast.parse` 拿到的树逐个 statement 检查，只允许 `scene.<op>(kwargs)`（`dsl_parser.py:167-227`）；变量、运算、import、赋值、循环、条件、函数定义一律拒。
- **物理摆放交给编译器**：`against=`（靠墙）/`on=`（叠放）是**关系**，由编译器解成坐标（`dsl_parser.py:497-628`），模型只判"靠哪面墙、占墙几分之几"——这是视觉模型真能判对的东西。

### 2.2 DSL 形状

指令白名单（`dsl_parser.py:55-95`）：

| 指令 | 作用 | 关键参数 |
|---|---|---|
| `scene.room` | 矩形房间（1 地 + 3 墙，朝相机一侧敞开） | `width depth height center wall_thickness` |
| `scene.floor` | 独立地面块（室外/不规则） | `center size` |
| `scene.wall` | 任意一段墙（可斜） | `start end height thickness` |
| `scene.opening` | 在墙上开洞 | `wall offset width height kind door/window/arch sill` |
| `scene.box` / `cylinder` | 实体 | 三选一摆放：`position` / `against`(+`offset bottom gap`) / `on`(+`shift`) |
| `scene.wedge` / `stairs` | 斜坡 / 楼梯（只能 `position`） | — |
| `scene.repeat` | 同件多份 | `primitive ids positions` |
| `scene.camera` | **有且只有一条**，还原拍这张图的相机 | `position target fov`（横向） |
| `scene.seen` | **画面读数**：某件东西在图中占哪一段宽度 | `id left right bottom` |

配套硬上限（`scene_ir.py:12-22`）：程序 ≤ 20k 字符、AST ≤ 5k 节点、编译后对象 ≤ 150 件、坐标绝对值 ≤ 100 m、label ≤ 24 字。提示词里建议 **40 件**左右（`prompts.py:14`）。

### 2.3 解析器在替模型兜住哪些坑

`dsl_parser.py` 里能读到一长串"模型经常写错的东西"的修复策略：

- 位置参数一律拒，必须关键字（`:196-200`）；重复/未知参数直接给出**允许清单**与提示（`:203-218`）。
- `center=` 用在 box 上时，专门追加 `_POSITION_HINT` 纠正"y 是底面高度不是中心"（`:97-101`、`:202-207`）。
- `against=` 时自动判断墙朝房间里的那一面：room 的墙朝房间中心，非 room 的墙朝参考相机；相机与墙共线时**明确拒绝并要求改用 position**（`:497-568`）。
- `on=` 的 `shift` 按被叠放件**自己的宽/深**解释，再旋转回场景轴（`:570-627`）——模型说"沿柜台往左挪 20cm"就真的是柜台自己的左。
- 墙上的洞口不允许互相重叠（沿墙与竖直两个方向都有交集才算，门上方开高窗合法）：`_openings_cross`（`:652-658`）。
- 墙 + 开口在编译期被**扫成不相交的实心块**（"段 / 门楣 / 窗台 / 腰墙"，`compiler.py:155-220`）：相邻两块若高度区间相同会被重新合并，所以窗上过梁能横跨门洞。

### 2.4 SceneIR → 几何体：确定性编译

`compiler.py` 是**唯一**做坐标系转换的地方（`:1-16` 的模块注释就是转换表）：

- DSL 帧：x 右、y 上、z 向前（远离参考相机），单位米；previz 帧：three.js 右手系，`(x,y,z) → (x,y,-z)`，旋转角定义一致所以原样带过。
- primitive 契约：单位 1×1×1、底面在 y=0、XZ 居中 ⇒ `scale` 就是米制尺寸，`position.y` 是底面高度（与前端 `primitiveBuilder.ts` 对齐）。
- 机位：`fov(横向) → focalMm = 36 / (2·tan(fov/2))`，夹 12–200mm；`position/target → Euler(YXZ)`，俯仰用 `asin`、偏航用 `atan2`，正上/正下时 yaw 记 0（`:92-111`、`:264-287`）。**机位被编译成真正的 previz 相机对象**（`sensor:'ff'`、`aperture:2.8`），命名「参考机位」。
- 语义 → 中文名映射表（`SEMANTIC_LABELS`，`:45-66`），所以画布物件列表里看到的是"柜子 2"而不是 `cabinet_2`。
- 对象 id 一律加前缀 `blockout-`，并把 `blockout:{id, semanticType}` 烙在对象上——**这就是前端"替换现有白模"能只删白模、不动手摆物件的凭据**（`compiler.py:127-152`；前端 `scene.ts:180-189`）。

### 2.5 合理性检查：没有渲染器的"廉价替代"

`plausibility.py:1-23` 的立场很有意思：*"视觉模型写绝对坐标时倾向于产出漂浮、陷地、互穿的东西。后端没有渲染器，所以没有渲染对比循环；这些检查就是廉价替代。"*

**硬错误**（回给模型重写）：

| 检查 | 判据 |
|---|---|
| 相机朝 −z | `target.z > position.z`（`:422-427`） |
| 相机在地板以下 | `position.y > 0`（`:428-432`） |
| 物件陷地 | `position.y ≥ −1cm`（`:433-439`） |
| 相机跑到房间外 | x 在左右墙之间、z 在后墙之前（`_outside_every_room`，`:380-404`）——错误信息直接给出合法区间与"要斜拍就挪 target.x" |
| 物件大面积不在画面里 | 中心投影落在 ±55% 画幅内者需 ≥ 50%（`:134-149`、`:443-450`） |
| **画面读数对账（可选）** | `scene.seen` 写的占比 vs 场景投影回画面的占比：中心偏差 ≤8%、宽度比 ≤1.6×、底边偏差 ≤10%（`:224-310`） |

**只会警告**（记录并回给用户，不重试）：物件悬空且底下没东西、不在任何地面上、两件互穿体积 > 较小的 50%（`:454-478`）。

`scene.seen` 那条是全系统最精巧的设计。`prompts.py:43-55` 对模型的说明是：

> 这些数字是读图读出来的，不是从坐标算出来的。编译器会把你写的场景通过你写的相机投影回画面，和这里的数字对照，对不上就把差在哪里退回给你改；它是用来发现坐标、尺寸和相机互相矛盾的，所以**要照图老实写，不要反过来凑坐标**。

投影器 `_Projector` 实现针孔投影（`plausibility.py:84-131`），并对越过相机的墙先做近平面裁剪（`:190-213`），避免"墙角在相机后面"时整块丢失。误差信息还带因果归因，例如"too wide: 物件太大或离相机太近，或相机 fov 太窄"（`:281-302`）。

### 2.6 渲染对拍：一个 240 行的 numpy 软光栅

`render.py` 是一个**只依赖 numpy + Pillow** 的软件光栅器（`:1-10` 明说"只需可读，不需好看"）：

- 自建 unit mesh（plane / 20 边圆柱 / wedge / cube），世界变换 + 近平面裁剪 + 1/z 插值 z-buffer 三角填充（`:52-96`、`:221-241`）。
- 光照：单方向光 + 双面片取朝相机那侧的法线，`shade = 0.45 + 0.55·max(0, N·L)`（`:148-174`）。
- **玩偶屋切**：相机站在墙外侧时，那面墙被剔除（`_camera_outside`，`:112-121`、`:161-164`）——所以相机放到房间外面一点，渲出来仍是"看得见房间"而不是一堵平墙。
- 每个非墙非地面的块上**打印它的 blockout id**（`:197-215`），长边 1024、2× 超采样、按参考图宽高比输出。
- 逐语义类型的着色（`_TINTS`，`:25-44`），颜色只用于区分类型。

它的消费者只有一个：`render_check` 回路把这张 PNG 和参考图一起喂回模型。

### 2.7 生成 agent：三条闭环保底

`generation_agent.py` 把"贵且可能失败"的模型调用包成可收敛的循环：

1. **草稿重试**：最多 `BLOCKOUT_MAX_ATTEMPTS = 3`（`:47`）。每次解析/编译失败或合理性检查有错，就把**上一次程序 + 带行号的错误清单**发回去重写（`prompts.py` `build_blockout_retry_prompt`）。
2. **降级交付**：3 次都还有错时，交出"错误数最少"的那份，把错误降级成 warnings —— *"一份能改的白模比一次失败有用"*（`:280-282`、`:336-350`）。
3. **渲染对拍**（可选）：`BLOCKOUT_REVIEW_ROUNDS = 2`（`:50`，注释解释"再多收益很小，而每轮都是一次模型调用"）。每轮：把当前场景渲成 PNG → 与参考图一起给模型 → 要求**先文字列最多 12 条最明显差别（缺什么结构 / 多什么 / 相机与房间尺度对不对）、再逐件给数字改法**、允许大改（`prompts.py` `build_blockout_review_prompt`）→ 拿回的稿子若仍有校验错，**再补一次修复**（只补一次）→ 最终**只接受"不比手里这份更差"的改法**（`:366-392`）。

另外两个产品化细节：
- 模型选择三级回退：用户在对话框选的 → `PREVIZ_BLOCKOUT_MODEL` → 设置页映射的默认（`:58-73`）；超时可按 `PREVIZ_BLOCKOUT_TIMEOUT_SECONDS` 调（reasoning 模型单次可达数分钟，`:90-108`）。
- 从回复里抽程序的容错：优先取第一个代码围栏；围栏不成对（被截断）就整行剥掉围栏；**先 dedent 再 strip**（顺序反了只有第一行顶格，第二行起全语法错）（`:111-118`）。

### 2.8 产物与 HTTP 面

- `POST /projects/{project}/freezone/image-to-blockout`（`api/routes/freezone.py:10433-10490`），body：`source_url / description / picture_check / render_check / model / canvas_id / node_id`（`api/schemas.py:1497-1523`）。**异步任务** `freezone_image_to_blockout`，队列跑在 `task_backend/runners/freezone.py:2018-2072`。
- 产物落盘（`blockout/artifacts.py:23-27`）：`scene.blockout.dsl`（**故意不用 `.py`**——"失败任务会把模型写的东西原样留下，里面可能有 import"）、`scene_ir.json`、`generation.json`（含每次 attempt 的程序/错误/耗时/是否 review）、`result.json`、每轮 `render_N.png`。
- **`objects` 不进任务 SSE**：runner 只回 `counts/warnings/model/retries`，物件清单要单独 GET `.../jobs/{taskType}/{jobId}/result`（`runners/freezone.py:2060-2070` 的注释："150 件物件不该跟着进度事件反复下发"）。

---

## 3. 浏览器里的预演台（前端，three.js）

### 3.1 数据模型：扁平对象 + 三张时间轴表

```ts
// frontend/src/features/previz/domain/scene.ts:364-378
interface PrevizScene {
  schemaVersion: 1;
  settings: { displayMode: 'solid'|'translucent'|'clay'; outputAspect: `${number}:${number}` };
  motions: PrevizImportedMotion[];
  objects: PrevizObject[];                    // character | camera | light | prop
  timeline: { tracks: PrevizTrack[]; program: PrevizCutClip[]; audio: PrevizAudioClip[] };
}
```

- **fps 钉死 30 写进 schema**（`scene.ts:16-17`，`parseScene` 还会硬写回 `:928`），时长 1–360 帧、默认 120（`:18-22`）。
- **没有 room / wall / opening 类型**：房间和墙是 `prop`——参考图生成的白模是 `assetFormat:'primitive'` 的 prop，用户自带的整间屋子是 OBJ 导入的 prop，门洞是模型库里的 `architecture/doorway*` 条目。一面开了洞的墙 = 几个共用同一 `blockout.id` 的块（`scene.ts:186-189`）。
- **对象之间没有父子关系**：全部直接挂在 `objectRoot` 下，"层级"体现在 对象↔轨道↔片段（`PrevizTrack.objectId`，`scene.ts:350-354`）；跨对象引用一律裸 id，悬空引用在 `parseScene` 里统一清掉。
- 片段有 5 种（`scene.ts:228-341`）：`path`（关键帧走位，闭区间）/ `action`（动作库，**半开区间**，理由：首尾相接时交界帧只能属于后一段）/ `rig`（跟拍特写，球坐标反解机位）/ `cut`（镜头轨切片）/ `audio`。
- 机位是**真实摄影参数**：`focalMm 12–200`、`aperture f/1.2–22`、`sensor 'ff'|'s35'`、`cameraBody`/`lensSeries` 两个字段**明确只是标签、不参与光学计算**（`scene.ts:190-205` 的注释把这件事写清楚了）。
- 读入层是"修复器"不是校验器：`parseScene` 只丢三种不可修的情形（不是对象 / 无可用 id / kind 不认识），其余越界值夹回、非有限值回默认、枚举白名单用 `Record<K,true>` 让编译器兜住（`scene.ts:636-726`、`:899-943`）。**schema 版本过新直接抛 `PrevizSceneVersionError`，不做有损降级**（`:403-412`）。

### 3.2 渲染层

- three 全部**动态 import 并以构造参数注入**（`engine/PrevizRenderer.ts:352-362`；`engine/sceneGraph.ts:296-306` 说明两条理由：① jsdom 里能喂假 three 做结构单测；② 静态 import 会把 three 拽出懒加载 chunk，破坏"不开预演台就不下载"）。
- 光照/材质固定配方（`PrevizRenderer.ts:143-409`）：`HemisphereLight` 半球光代替 Ambient（"会把白模抹平"）、`DirectionalLight 1.8` @(4,8,6) + 固定 ±20m 正交阴影相机 + 2048²、`PCFSoftShadowMap`、`ACESFilmicToneMapping`（白模高光必超 1.0）、自定义 shader 无限网格 + 单独 `ShadowMaterial` 承影面（沉 1mm、`depthWrite:false`、不可 raycast）。
- **按需重绘**：`needsRender` 置位才渲（`:1901-1912`、`:612-614`）；`resize()` 里当场画一帧（否则 `setSize` 清位图会闪）。
- **单 WebGLRenderer 服务所有视图**：主视口、右下角监看（第二趟 scissor pass，复用主视图阴影图）、四视图那格"机位眼里的画面"、机位创建预览、人物预览、俯视选位图。理由：浏览器并发 WebGL 上下文上限约 16 个，而预演台是反复开关的（`:538-540`），`dispose()` 里显式 `forceContextLoss()`（`:1995-2000`）。
- 增量同步：`sync(scene)` 按 `object.id` 查 Map，缺的建、多余的 `disposeSubtree`、属性变了就地改（`sceneGraph.ts:415-504`）；共享几何体/材质靠 `previzSharedModel` 标记让 dispose 整棵跳过。
- 素材：`primitive` 由 `primitiveBuilder` 现造（24 种形状，**统一底面贴地、XZ 居中、最长边 1m**）；glb/gltf/obj **不做归一化缩放**，只做"整十倍单位换算"（`propUnits.ts:25-68`：最长边落在 2cm–200m 之外才按 `[0.01,0.001,100,1000]` 挑乘数，换不对就原样放行），换算烙在缓存里的源模型上；导入模型**全改双面**、Phong/Lambert 换 standard（`importedMaterials.ts:8-67`）；模型库模型一律换成水泥灰 `applyClayMaterial`。

### 3.3 相机系统：三套视场角严格分工

`domain/camera.ts:5-14` 开篇声明"镜头换算全仓只此一份"：

| 函数 | 语义 |
|---|---|
| `horizontalFovDeg` | 水平角**只**由传感器宽度 + 焦距决定，与出片画幅无关 |
| `verticalFovDeg` | 喂给 `PerspectiveCamera.fov`，由出片画幅**回推** |
| `sensorVerticalFovDeg` | 镜头参数表上那个读数（FF 50mm → 27.0°） |
| `focalFromHorizontalFovDeg` | 反解焦距 |
| `coverFovDeg` | 把某画幅画面铺满另一比例画布（裁而不留边） |

- 出片像素：预设 `16:9→1920×1080 / 9:16→1080×1920 / 1:1→1440×1440 / 4:3→1600×1200`，自定义画幅按 1080p 面积换算、两边取偶；`aspectRatio()` **从像素反算**而不是直接 W/H（"取景和截图必须对同一块画面"，`camera.ts:28-64`）。
- 视口里机位是可视化实体：~0.51m 五件机身 + 1.6m 橙色视锥线框，焦距/传感器/画幅任一变化立刻可见，视锥张角与监看相机同一个函数（`engine/cameraModel.ts:9-98`）；当前"直播"机位视锥涂 tally 红。
- 监看相机每帧从机位节点的**世界矩阵**取位姿（为将来的特写 rig 父节点留路），`fov` 取 `verticalFovDeg`（`engine/cameraRig.ts:44-56`）。
- **运镜不是另一套起止值，而是对静态取景的插值**：`RigMotion = static|orbit|arcLeft|arcRight|push|pull|craneUp|craneDown`，orbit 整圈 360°、arc ±90°、crane ±30°、push 收到 0.45×、pull 放到 2.2×，全部夹回区间（`domain/closeup.ts:57-155`）；锚点部位按身高比例取（脚 0 / 膝 0.28 / 骨盆 0.5 / 胸 0.72 / 肩 0.82 …）。跟拍结果可**单向烤成普通路径关键帧**（每 10 帧采样，强制 `rotationEdited`，`closeupClip.ts:158-200`）。
- **cut to camera** 不是"复制机位"，而是在时间轴上写剪辑点：`insertCut` 在播放头把当前镜头段切开，处理 5 种情形（同机位不动 / 起点重合只换机位 / 段内截断 / 空隙新建 / 无空间或达上限拒绝），上限 60 段（`domain/program.ts:12-94`）；拒绝返回原因而不是场景（"避免往 undo 栈塞空操作"）。渲染时 `liveCameraAt(frame)` 决定这一帧看哪台，空隙回落导演视角。数字键切镜 → 同一个 store 动作（`ui/useCutToCamera.ts:12-24`）。

### 3.4 角色与站位的"数值可靠"部分

`domain/evaluate.ts:76-155` 是唯一的时间轴求值函数，**轮次顺序本身就是语义**（每轮为什么排在这都写在注释里）：

```
静态 transform 基线
→ 路径采样 + 走/跑循环              （走位）
→ 动作片段盖上去（不碰位置）
→ applyMoveAssist：XZ 推开 0.25m / 夹进地块   （必须早于特写，否则机位盯着被推开之前的位置）
→ applyHeightPolicies：plane 策略压平
→ applyCloseups：机位 = 锚点反推     （要等锚点解完）
→ applyPathAims：看向               （要等双方都解完）
```

配套常量都很保守且写明了理由：动作交叉淡化固定 0.2s 且 `blend ≤ 片段长/2`；贴地射线只打包围盒**顶面**、网格不可拾取故未命中落 y=0；碰撞只是 XZ 轴对齐盒 + 半径推开（**不吃旋转**，刻意近似）；拖拽吸附阈值按屏幕 12px 折算成米（`snap.ts:35-73`）。

### 3.5 出片：恒定帧率优先，实时录制只是退路

决策点 `PrevizEditor.tsx:1282-1300`：`canEncodeOffline(像素尺寸)` 通过就走出片路径，否则退实时并 toast 警告"可变帧率"。

**离线路径 = WebCodecs H.264 + mediabunny 封 mp4**（不是 ffmpeg.wasm；`frontend/package.json:53` mediabunny `^1.50.0`）：

```ts
// capture/encodeTimeline.ts:100-131
const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
const video  = new CanvasSource(canvas, { codec: 'avc', bitrate: 12_000_000, keyFrameInterval: 1 });
output.addVideoTrack(video, { frameRate: 30 });
addFrame: (frame) => video.add(frame / 30, 1 / 30),   // 时间戳只由帧号决定
```

模块注释把理由钉死（`encodeTimeline.ts:19-24`）：*"实时路径在渲染跟不上时只能丢帧，重场景录出来平均只有十几帧，**下游的视频模型按帧率下限直接拒收**。这里渲染慢只是录得久，成片恒定帧率、一帧不少。"* 音频用 `OfflineAudioContext` 按帧位混成 48kHz 立体声（负帧起片段跳过片头那截）。

**实时路径** `canvas.captureStream(30) + MediaRecorder`（`capture/recordTimeline.ts`）：按**墙上时钟**换算帧号（渲染慢只丢帧、不整体放慢），末尾补 0.25s 保证最后一帧被采到；mime 候选 mp4/avc1 → webm/vp9。

**录制期间不读回像素**——这是最关键的工程取舍（`PrevizRenderer.ts:1211-1218`）：

> 每帧直接画进屏幕上这块 WebGL 画布，编码器用 captureStream 从它上面采样，而不是像 capture() 那样走离屏目标再把像素读回来。读回是同步的，要等 GPU 排空，再加 8MB 的 CPU 翻行与 putImageData，**每帧要卡 50 多毫秒**，用户 1080p 录制因此只剩 18fps 左右。

所以录制时把位图钉在出片分辨率（`setPixelRatio(1)` + `setSize(w,h,false)` + `canvas.style.objectFit='contain'`），并临时藏掉所有辅助物（gizmo、网格、轨迹、名牌、出片机位自己的视锥）；`end()` 一次性还原。单帧 PNG 才走"离屏 render target + readRenderTargetPixels + 逐行上下翻转"（`capture/renderCapture.ts:57-103`），且 render target / buffer / ImageData 只建一次。

### 3.6 落回画布：只是一次上传 + 一个普通节点 + 一条边

```ts
// capture/publishRecording.ts:39-61
const uploaded = await deps.uploadVideo(project, blob, filename);
const nodeId = deps.addDerivedVideoNode(sourceNodeId, url, aspect, displayName, durationMs);
if (!nodeId) return { ok: false, reason: 'node', blob };   // 源节点被删了
deps.addEdge(sourceNodeId, nodeId);
```

- 产出的是**普通 `CANVAS_NODE_TYPES.video` 节点**（`videoUrl / aspectRatio / displayName / durationMs`），节点名形如「预演台轨道录制 1(1080p 16:9)」；截图同理是普通 upload 图节点。
- 任何一步失败都把 Blob 原样带回（重试不必重渲）。
- 录制前最多等模型加载 15s，超限照录并如实 toast；录制期间所有离屏预览入口直接 return（否则它们的 `finally` 会把辅助物"还成可见"，把 gizmo 烤进成片）。

---

## 4. 和视频生成管线怎么接

**结论：零类型耦合。** 预演产物落成普通节点后，自动进入下游所有既有通道，没有任何"previz 专用"协议：

- 视频 → 下游 `VideoNode` 按"存在非空 `data.videoUrl`"识别上游（`nodes/referenceMedia.ts:42-52`），进 `allReference/omni-gen` 的 `references[{type:'video'}]`（即 ref_video 的现实形态）、`videoEdit`、`videoExtend`。
- PNG → 走图通道（参考图 / 首帧）。
- 多素材编号统一按**连线顺序**（`nodes/referenceOrdering.ts:40-60`，注释强调 UI 编号与提交侧必须用同一个函数，否则 prompt 里的 `@图片1` 会指错图）。
- 预演**不写 prompt、不写视频参数**；唯一被预演决定的生成参数是**画幅**（截图/录制都按 `scene.settings.outputAspect`，并写进派生节点的 `aspectRatio`）。

端到端测试证明了这条路径（`frontend/e2e/previz-record.e2e.ts`）：除 `POST /freezone/upload` 外拦截所有接口，跑"加机位 → 录制 → 全局录制"，断言 ① 画布上出现 `{videoUrl, durationMs≈46/30}` 的视频节点；② 用 mediabunny 解上传的 mp4，`codec==='avc'`、`packetCount===46`、`averagePacketRate≈30` ——"掉回实时录制的话帧数跟着渲染快慢走，这里对不上"。

---

## 5. 值得借鉴的设计（按可迁移性排序）

1. **让 LLM 输出"程序"而不是"数据"，后端配确定性编译器 + 版本号 + golden 对拍。**
   DSL 可给出带行号的错误 → 可自愈重试；编译器确定性 → 可回放、可灰度；`BLOCKOUT_PROMPT_VERSION=11` / `BLOCKOUT_COMPILER_VERSION=1` 双版本号 + `tests/fixtures/previz_blockout/golden.json` 钉住前后端约定（`compiler.py:36-37` 明说传感器/焦距"Mirrors frontend/.../camera.ts"）。**这比"让模型直接吐前端 schema"高一个数量级。**

2. **两条自检回路，代价各不相同且都可关。**
   `picture_check` = 用模型自己写的读数做投影对账（零额外推理成本，只多写几行 `scene.seen`）；`render_check` = 渲染对拍（多 2 次模型调用）。两者的接受准则都是**"不比手里这份更差"**而不是"更好"——这条规则让对拍回路永远不会把结果改坏。且两轮上限注释写明"再多收益很小，而每轮都是一次模型调用"。

3. **把"物理关系"下沉到编译器，让模型只判它能判对的东西。**
   `against=`（靠哪面墙、占墙几分之几）、`on=`（叠在谁上面、沿它自己的方向挪多少）由代码解成坐标；模型还要自己算的只有"房间尺度 + 相机距离"，而相机距离被提示词强制写成一条算术式（`距离 = 后墙宽 ÷ 画面占比 ÷ k(fov)`，`prompts.py` 第 3 步），并要求把算式写进注释。

4. **恒定帧率优先、实时录制兜底，并把"画/驱动/编码"三层拆开。**
   `drawFrame(frame)` / `encodeTimeline(deps)` / `CanvasSource` 三层注入，使驱动循环不依赖 WebGL 也能单测；对两条路的物理差异（时间戳来源）有精确认知，并因此把"下游视频模型按帧率下限拒收"这类外部约束写进了代码注释。

5. **产物落成普通节点，不发明新消费协议。**
   截图=图节点、录制=视频节点、控制帧=图片组。于是预演一旦产出就自动进 ref_image / ref_video / videoEdit / videoExtend / omni 全部通道，e2e 只 stub 一个 upload 就能验证整条落库路径。

6. **"钱已经花了，结果不能丢" + 原子写入。**
   任务句柄写回节点、走画布通用恢复通道（刷新/关编辑器不丢）；落地失败或取结果失败都留 `jobId`（`blockoutHeld`）供按号重取、不重新调模型；白模导入"要么整份写进去，要么一件都不写——写一半比不写更糟"（`domain/blockout.ts:4-10`）。同一条"编辑器在不在场"的落地分叉被白模与 Agent 编辑复用（开着→写 store 得一步撤销 + 立刻 flush；关着→读改写）。

7. **体积/名额护栏写进写入路径。**
   场景 ≥1MB 判 offload **直接拒写**，理由是"超限载荷一进整画布 PUT，canvasSync 收到 413 会永久停掉自动保存"（`nodeScene.ts:29-54`）；对象上限 primitive 150 / 角色 50 / 机位 30 / 灯 12 / 导入模型 200（`limits.ts:11-27`）。

8. **不可信输入的收窄规则。** 白模结果只接受"带 blockout 标记的 primitive 与相机"，Agent 改场景只接受 primitive + 模型库 id——**都拒绝裸 glb URL**，理由："不能让模型调用替用户决定浏览器去哪下载文件"（`blockout.ts:115-121`、`agentEdit.ts:12-15`）。

---

## 6. 局限与"确实没做的事"（诚实清单）

- **没有构图自动判定**：没有三分法/安全框/主体是否入画这类提示，也没有对应的 overlay（`engine/viewOverlays.ts` 只有反向外壳描边与人物名牌）。构图靠人眼看监看画面。
- **没有视线遮挡 / 穿模检测**：贴地射线是唯一的方向性几何查询，且它自己的注释列了 4 条已知缺陷（`PrevizRenderer.ts:872-900`）。
- **碰撞是 XZ 轴对齐盒 + 半径推开，不吃旋转**；人物"踩人"按数组顺序解，会慢一帧。
- **帧率固定 30、对象上限 150、时长上限 360 帧（12s）**：预演台是"短镜头分镜台"，不是长片时间线。混帧率/混尺寸的拼接不在它这里解决。
- **前端不做白模的几何自检**：所有几何校验都在后端（`plausibility.py`），前端只做形状收窄与名额/体积校验。
- **模型库依赖 CDN**（Kenney CC0 glb，根路径带版本段）。

---

## 7. 与本插件 `blockout-3d` 的路线对照

两条路线在**终点上一致**（都认为"白模视频作为 `ref_videos` 进视频模型"显著优于 depth control），起点和工具面不同：

| | dramaclaw | 本插件 `skills/blockout-3d` |
|---|---|---|
| 场景从哪来 | **参考图 → 视觉模型写 DSL → 后端编译**（图像反推空间） | **地理卡的 3D 蓝图 → Topview CLI 建 set**（结构化蓝图直接构建） |
| 建场工具 | 自研 DSL + 确定性编译器 + numpy 软光栅 | Topview `set/staging/cast/story-cams` + headless Chromium 渲帧 + ffmpeg |
| 谁在操作 | **人**在浏览器画布节点里摆位/切镜/录制 | **agent** 按 skill 步骤跑 CLI，产代表帧 + 每镜白模视频 |
| 数值门 | 后端 plausibility（图像→场景方向：陷地/漂浮/互穿/画面占比对账） | `evaluate/inspect` + 场景指纹 + 地理门/spaceGate（场景→机位方向：墙位/可见地标/跨镜空间对账） |
| 人工门 | 无（自由画布；只对生成任务有批准） | 白模批准 `canvas_approve(target='blockout')` + 逐镜自检门 |
| 产物 | 恒定 30fps MP4 / PNG（普通画布节点） | 代表帧 + 白模 mp4（作为 `ref_video_nodes` 喂 H3） |
| 许可 | **Elastic-2.0**（源码可得，非 OSI 开源；不得用于提供竞争性托管服务） | 自有 |

可迁移到本插件、且不需要引入前端编辑器的三条（成本从低到高）：

1. **`scene.seen` 式投影对账**：我们已经有地理卡蓝图 + 机位，反过来也能做"把蓝图按机位投影回代表帧，和参考图/场景卡量出的画面占比对账"，纯 Python 几十行，可直接嵌进 `blockout-3d` 的 §5 渲前检查（现在的渲前检查偏"字段齐全/可见性"，缺一条真正的**几何自洽**检查）。
2. **"只接受不比手里这份更差"的修复接受准则**：这是任何自动修复/重渲回路的通用规则，可直接写进 `blockout-3d` 的失败梯度与改白模流程。
3. **恒定帧率出片 + 位图钉死**：如果我们将来要在浏览器里做（而不总是 CLI bake），`encodeTimeline` 那套"WebCodecs 逐帧 + 不读回像素"的取舍是现成答案；当前 CLI 路线不受此约束。

不建议照搬的：整套 in-browser previz 编辑器（103 个文件 / 2.9 万行 + 105 个测试文件，是一个独立产品的量级，且许可为 Elastic-2.0）。

---

## 8. 证据索引

**后端（参考图 → 白模）**
- `src/novelvideo/director_world/blockout/__init__.py:1-5` — "程序只解析、从不执行"
- `.../blockout/scene_ir.py:12-22, 40-122` — 硬上限、错误类型、IR 定义
- `.../blockout/dsl_parser.py:55-95` — 指令白名单；`:167-227` AST 白名单；`:497-627` against/on 关系求解；`:652-658` 洞口重叠
- `.../blockout/compiler.py:1-16` 坐标转换；`:92-111` fov↔焦距/欧拉；`:155-220` 墙-开口扫掠；`:290-332` 编译主体
- `.../blockout/plausibility.py:1-23` 设计立场；`:84-131` 投影器；`:224-310` 画面读数对账；`:380-404` 相机在房间外；`:407-478` 主检查
- `.../blockout/render.py:1-10, 112-121, 124-241` — numpy 软光栅 + 玩偶屋切 + 打 id
- `.../blockout/generation_agent.py:47-50` 重试与核对轮数；`:315-350` 草稿循环与降级；`:366-392` 渲染对拍与接受准则
- `.../blockout/prompts.py:16-31` 示例程序；`:43-55` 画面读数说明；第 3 步"相机距离算式"
- `.../blockout/artifacts.py:23-27, 119-171` 落盘与失败留痕
- `src/novelvideo/api/routes/freezone.py:10433-10490` 路由；`task_backend/runners/freezone.py:2018-2072` 任务；`api/schemas.py:1497-1523` 请求体
- `tests/fixtures/previz_blockout/golden.{blockout.dsl,json}` — 前后端 golden 对拍

**前端（预演台）**
- `frontend/src/features/previz/domain/scene.ts:16-22, 180-378, 899-943` — schema/对象/时间线/读入修复器
- `domain/camera.ts:5-119, 151-222` — 三套 fov 与像素尺寸；`domain/closeup.ts:57-200` — 运镜插值与烤路径
- `domain/program.ts:12-112` — cut-to-camera 的 5 种情形；`ui/useCutToCamera.ts:12-24` — 三入口共用
- `domain/evaluate.ts:76-155` — 唯一求值器与轮次序；`domain/timeline.ts:23-26, 323-474` — 纯函数时间轴操作
- `engine/PrevizRenderer.ts:143-409` 光照配方；`:352-362` 注入式 three；`:1211-1326` 录制；`:1480-1519, 1686-1726` 多视图；`:1901-1912` 按需重绘
- `engine/sceneGraph.ts:296-306, 415-504` — 注入理由与增量同步；`engine/cameraModel.ts:9-98` 视锥可视化；`engine/cameraRig.ts:44-56` 监看相机
- `capture/encodeTimeline.ts:19-34, 100-131` — 恒定帧率出片；`capture/recordTimeline.ts:16-23, 88-119` — 实时退路；`capture/renderCapture.ts:57-103` — 单帧读回
- `capture/publishCapture.ts:37-55` / `publishRecording.ts:39-61` — 落画布；`blockoutLanding.ts:93-175` — 落地分叉与 jobId 留存；`domain/blockout.ts:4-10, 115-220` — 原子导入与白名单
- `nodes/referenceMedia.ts:17-52`、`nodes/referenceOrdering.ts:40-60` — 下游识别与编号
- `frontend/e2e/previz-record.e2e.ts:30-68` — 端到端录制证明

**产品口径**
- `README.md:121-136`（3D Previz Stage 一节）、`README.md:319`（能力对比表）、`LICENSES/Elastic-2.0.txt` + `license-inventory.csv`（许可）
