# 3D 白模视频作为第一路径 —— 可行性调研与架构设计

> 状态：**设计稿（待评审）** ｜ 日期：2026-11-19 ｜ 关联：`docs/position-drift-selfcheck-design.md`（P0/P1/P2）、`docs/spatial-consistency-research.md`
>
> 本文的结论建立在**已实测**的三件事上：
> ① Topview CLI 在本机可跑通（场景 → 相机运动 → 渲染）；
> ② `ref_videos`（参考视频）路线显著优于 `control_video`（depth）路线，尤其人物接地；
> ③ 插件当前**完全不支持** `ref_videos` —— 这是头号代码缺口。

---

## 0. 三十秒结论

| 问题 | 结论 |
|---|---|
| 能不能把 Topview 作为第一路径？ | **能**，而且是当前证据下**最优**的路径：白模视频同时解决"空间可控"和"人物接地"两个问题。 |
| 怎么集成？ | **本地 CLI 依赖（必须）+ MCP（可选兜底）**。MCP 是 Topview 的**云端视频生成**服务，不做白模，不能替代本地 CLI。 |
| 依赖有多重？ | Python ≥3.11 + Node ≥20.6 + Playwright Chromium（headless shell ≈100 MB）。**可做成可选依赖 + 能力探测**，没装就降级回文本/铅笔模式。 |
| 最大代码缺口？ | `comfy_generate_video` **没有 `ref_video_nodes` 参数**，所有工作流清单也没有 `ref_videos` 绑定。必须先补这个。 |
| 循环验证怎么落地？ | 把**白模视频**变成新的批准对象（`canvas_approve(target='blockout')`），并在它之前复用已落地的 P0 地理门 + spaceGate 对账。**白模阶段做对账比生成后做可靠得多**（白模是确定几何）。 |
| 工作量（不含文档） | P0 文案 ≈0 行；P1 代码 ≈250–350 行 + 3 个 smoke；P2 脚本 ≈400 行。 |

---

## 1. 为什么是"第一路径"——三条实测证据

### 1.1 A/B/AB 三臂对比（2026-11-19）

同灰盒、同相机路径、同 prompt、同 seed 7777、同 124 帧、balanced 8 步：

| 臂 | 条件 | 构图跟随 | **人物接地** | 窗/墙/竹 | 结论 |
|---|---|---|---|---|---|
| **A** | `ref_videos` = 白模视频 | ✅ 严格 | ✅ 站在地面、矮墙前 | ✅ 一致 | **最佳** |
| **B** | `control_video` = depth 帧 | ✅ 大致 | ❌ 漂到矮墙顶上 | ✅ 一致 | 可用但接地错 |
| **AB** | 两者同时 | ⚠️ 窗框重造 | ❌ 漂进窗洞里 | ⚠️ 矮墙变高石柱 | **最差** |

**机理**（源码已核）：
- `ref_videos` → Qwen3-VL 以 2 fps 带时间戳采样 + 全帧 VAE 编码 → 进 `minimax_refs` conditioning，**每步重新注入、永不被去噪**。它携带**完整语义**（墙上有洞、圆柱是人、矮墙矮）。
- `control_video` → VAE 编码成 control latent → ControlNet-Union 独立分支算残差 → `out["img"].add_(skip, alpha=strength)`，**逐层软注入**；`skip[audio_pos]=0`（音频不受控）。
- 深度图里人物只是一根亮白竖条，与墙柱不可区分 ⇒ 模型按柱子的方式安置 ⇒ **接地漂移**。

### 1.2 人形资产是关键补丁

| 白模里的"人" | A 输出 |
|---|---|
| 手工圆柱 | 认得出是人，但**构图偏**（人物跑到画面左侧） |
| **Topview `Man` + `walk-fwd`** | ✅ **构图与白模一致**：窗前居中、背对镜头、矮墙前景遮腿 |

Topview 内置：**4 个人形 GLB**（Man/Female/Youth/Child）+ **121 个静态姿势**（`stand` 31 / `sit` 26 / `action` 39 / `lie` 13 / `move` 12）+ 5 种 primitive。

### 1.3 白模是"廉价产物"，天然适合循环

| 产物 | 耗时 | 成本 |
|---|---|---|
| 白模视频（1 镜 124 帧） | ≈1–2 分钟（4 批 × ≤9 帧 + ffmpeg） | 纯光栅化，0 推理成本 |
| 真视频（1 镜 124 帧，balanced） | ≈2–3 分钟 | GPU |
| 真视频（quality） | ≈15–20 分钟/镜 | GPU 大头 |

**白模便宜 10–20 倍** ⇒ 用户改十次白模的成本 < 改一次真视频。这就是循环验证的经济学基础。

---

## 2. 集成方案选型

### 2.1 两个候选（用户提的两条）

| 方案 | 是什么 | 能做什么 | 判断 |
|---|---|---|---|
| **A. 依赖项目**：`github.com/topviewai/topview-3d-builder/tree/main/skills/topview-3d-cli` | 本地 Python CLI（`pip install topview-3d-cli`）+ Node 渲染器 + Playwright | 建场景、摆人、套姿势、相机运动烘焙、逐帧渲染、数值检查 | ✅ **必选**——白模视频只能这样离线产出 |
| **B. 外部服务（MCP）**：`https://mcp-browser.topview.ai` | Topview **云端视频生成**服务，`taskType=omni_reference`，接 `inputVideos`/`inputImages` | 把参考视频生成为成片 | ⚠️ **只作兜底**——它**不做白模**，且需上传+付费；我们有本地 H3 |

**结论：A 是主路径，B 只在"用户没有 ComfyUI"时兜底。** 两者不是二选一，是不同层。

### 2.2 依赖清单与体积（实测）

| 项 | 版本 | 体积 | 现状 |
|---|---|---|---|
| `topview-3d-cli`（pip） | 0.1.8 | 约 300 KB | 可装 |
| Node | ≥20.6 | — | 本机 24.19 ✅ |
| Playwright | 1.63.0（pin） | ≈2 MB | 随 CLI |
| **Chromium headless shell** | 153.0.8010.12 | **≈100 MB** | 需装（`browser ensure`） |
| 完整 Chrome for Testing | 同上 | ≈190 MB | Studio UI 才需要 |
| Python | ≥3.11 | — | **本机默认 3.10 ⚠️** |
| `builtin-assets` | 130 资产 | **2.1 MB** | 随 CLI |

**关键**：`bake`（相机运动）与 `document apply` 是**纯 Node，不需要浏览器**；只有 `render` / `inspect views` / `inspect nodes` 需要 Chromium。`evaluate` 是纯 Node。

⇒ **Chromium 只在"渲白模帧"和"数值视锥检查"时必需**。可以做成"首次使用时安装"。

### 2.3 本机已知的安装坑（必须写进安装脚本）

1. **`cdn.playwright.dev` 在本机 TCP 443 完全不通**（DNS 解析正常，IPv4/IPv6 均超时；无 proxy）。
   → 必须从可达镜像下载：`npmmirror.com/mirrors/playwright/builds/cft/<version>/<platform>/…`
2. **路径必须是 `builds/cft/<version>/`**，`builds/chromium/<rev>/` 是 404。
3. **需要两个包**：`chrome-mac-x64.zip` **和** `chrome-headless-shell-mac-x64.zip`；后者缺失时 Playwright 报 `Executable doesn't exist at …chromium_headless_shell-1243`。
4. **目录结构**：`~/Library/Caches/ms-playwright/chromium-1243/chrome-mac-x64/…` 与 `…/chromium_headless_shell-1243/chrome-headless-shell-mac-x64/…`。
5. **Python 3.11+**：本机默认 3.10，需显式建 venv（或 `uv venv --python 3.11`）。

---

## 3. 架构

### 3.1 三层

```
┌─ 流程层（skill 文案，0 行代码）────────────────────────────────┐
│  story-short-generator STEP 0：分镜模式 = 文本 / 铅笔 / 3D白模   │
│  STEP 5 镜头表 + 地理卡 → STEP 5.5 位置审查                     │
│  STEP 6.1–6.4 白模循环（建场景 → 数值审 → 渲白模 → 自检）        │
│  门 2.6 用户确认（白模）→ STEP 7 生成                           │
└──────────────────────────────────────────────────────────────┘
              ↓ 调用
┌─ 执行层（脚本 + CLI）─────────────────────────────────────────┐
│  scripts/blockout-build.mjs   地理卡+镜头表 → Topview scene.json │
│  scripts/blockout-film.mjs    批量渲帧 → mp4 → 上传画布          │
│  scripts/blockout-inspect.mjs 包装 inspect views（数值审查）     │
│  topview-3d-cli               外部依赖（node batch/pose/bake/render）│
└──────────────────────────────────────────────────────────────┘
              ↓ 产物
┌─ 数据层（画布节点 + 项目设置）─────────────────────────────────┐
│  空间地理卡（文本，带 3D 坐标）                                  │
│  七列镜头表（含 CAM 行 + 参考锚点）                              │
│  白模视频节点（video，params.blockout=true, shotId）             │
│  settings.storyboardMode='blockout3d'                           │
│  approvals.blockout（白模批准）                                  │
└──────────────────────────────────────────────────────────────┘
```

### 3.2 skill 集成策略：**vendor references，不 vendor 流程**

Topview 的 `skills/topview-3d-cli/` 有 SKILL.md + 14 个 references（132 KB）。直接引入会有冲突：
- 它 Stage 10 会"接外部服务"（MCP / 云端），与我们的 STEP 7 冲突；
- 它的阶段边界问询（"要不要继续到下一阶段"）与我们的门机制重复。

**决策：**

| 内容 | 处理 |
|---|---|
| `references/{layout, add-character, add-prop, asset-selection, pose, camera, checks, edit, doctor-browser}.md` | **vendor 成只读参考**，放到 `skills/blockout-3d/references/official/`（含 `NOTICE.md`），供新 skill 查阅 ✅ 2026-11-20 |
| `references/{generate, video-prompt, doctor-browser}.md` | **只保留 `video-prompt.md` 的七段式模板**（改写为 H3 `<Video 1>` 语法），其余不引入 |
| 它的 `SKILL.md` | **不引入**；流程由我们自己的 STEP 6.x 承担 |

理由：场景搭建的规范（怎么摆人、怎么选姿势、怎么检查）是真正的知识；流程编排是我们自己的责任。

**落地状态（2026-11-20）**：3D 能力已从 SSG 抽成独立的**能力型 skill** `skills/blockout-3d/`——它拥有蓝图契约、建场 / 相机 / 渲帧 / 检查、产物字段与降级；SSG 只在 STEP 3.8 / STEP 4（L2）/ STEP 6.0–6.1 保留「加载 `blockout-3d` + 本步判据」。「不 vendor 流程」按原决策执行：官方 `SKILL.md`、`generate.md`、`video-prompt.md` 均未收录；契约与 lint 见 `smoke-skill-contract` 的 blockout-3d 段。

### 3.3 与 P0/P1/P2 的关系（**P0 依然有效，且被强化**）

| 已落地 | 在 3D 白模路径下的新角色 |
|---|---|
| **P0 空间词典**（`space:`/`space-checkpoints:`） | **升级为场景构建输入**：词典里的区/地标，要映射到 3D 坐标 |
| **P0 地理卡** | **升级为 3D 蓝图**：每面墙/开口/地标要有坐标（见 §4.1） |
| **P0 每镜 `IN → OUT`** | 不变；并且现在可以在**白模阶段**就验证（几何真值，不是猜） |
| **P1 `geographyGate`** | 前移：建场景**之前**就拦（墙位不齐/地标不可见） |
| **P1 `spaceGate`** | 前移：白模视频抽帧对账（比生成后对账可靠得多） |
| **P1 帧溯源**（`params.sourceVideo`） | 复用：白模帧也知道出自哪一镜 |
| **P2 `spatial-ledger` / `spatial-probe`** | 复用：`IN→OUT` 链审计；地标匹配 |
| **P2 `spatial-geography-audit`** | 复用：改表后立刻重跑 |
| **`spatial-blockout-render.mjs`** | **降级为备用**：只用于"没有 Topview / 只有 OBJ"的场景 |

**新增的一层**：3D 场景的**数值审查**（`inspect views` 的视锥/接地/间距）——这是纯 2D 卡片时代做不到的。

---

## 4. 数据契约

### 4.1 空间地理卡 → 需要 **3D 坐标**

现状（只有文字）：

```text
- `stair-edge` → W
- 轴线：N–S（窗内/窗外）
- `00d962cd` = 主场景卡（可见：stair-edge、giant-pond）
```

**必须扩展为带坐标**（否则无法自动建场景）：

```text
## 3D 蓝图（单位：米；坐标原点 = 院子中心地面；+x 东，+y 上，+z 南）
- `north-wall` 墙: z=-5.0, x∈[-5.0,5.0], y∈[0,3.2], 厚 0.24
- `window-hole` 开口: 在 `north-wall` 上, x∈[-0.9,0.9], y∈[1.2,2.8]
- `short-wall` 矮墙: z=-3.0, x∈[-2.2,2.2], y∈[0,1.0]
- `step-1..3` 台阶: x∈[-4.8,-2.2], z∈[1.2,2.6], 高 0.18/0.36/0.54
- `bamboo-1..4` 竹: (3.6,-4.2) (3.9,-3.6) (4.2,-4.6) (3.4,-4.8), 高 3.2
- `pool` 水池: x∈[2.2,4.6], z∈[3.0,4.4]
- `floor` 地面: x∈[-5,5], z∈[-5,5]
## 地标
- `stair-edge` → 位于 `step-1` 前沿 (x=-2.2, z=1.2)
- `stone-window` → 位于 `window-hole` 中心 (0, 2.0, -5.0)
## 绑定
- `00d962cd` = 主场景卡（可见：stair-edge、short-wall、stone-window）
```

**兼容性**：没有 3D 蓝图的旧地理卡仍可走文本/铅笔模式；有蓝图才提供 `blockout3d` 选项。

### 4.2 镜头表 → 需要 **CAM 行**

现状「参考锚点」只有画面相对位置（`画面左 1/3`），无法反推 3D 机位。

**新增一行**（不改七列，写在「参考锚点」单元格内，与 P0 字段同级）：

```text
CAM: pos(1.2,1.7,1.5) → look(0,1.7,-5.0) fov 40 | move: dolly_in 3.0m
```

- 可由 `camera-direction` skill 产出（它已经在输出景别/焦段/机位高度/运动类型）；
- 缺 CAM 行时降级：用 `人物位置` + 景别**启发式**估机位（不可靠，会 warning）。

### 4.3 白模视频节点契约

```json
{
  "kind": "video",
  "title": "白模 S02",
  "media": "canvas/<sid>/blockout-S02.mp4",
  "params": {
    "blockout": true,
    "shotId": "S02",
    "sceneSeq": 38,
    "documentSha256": "…",
    "cameraNodeId": "cam-s02",
    "frames": 124,
    "fps": 24,
    "renderer": "topview-3d-cli/0.1.8",
    "warnings": []
  }
}
```

- `blockout=true` 是门识别的唯一凭据；
- `documentSha256` 用于**防"改了场景但没重渲"**——门可以比对。

### 4.4 生成时的绑定（STEP 7）

```js
comfy_generate_video({
  type: 'r2v',
  ref_video_nodes: [blockoutS02NodeId],      // ← 新增参数
  ref_nodes: [characterCard, sceneCard],
  ref_variant: 'single',
  audio_ref_nodes: [voiceNode],
  prompt_node: shotPromptBankId,
  length: 124,
  tier: 'balanced',
})
```

**prompt 语法**：H3 用 `<Video 1>`（不是 omni 的 `<<<Video1>>>`）。模板见 §5.4。

---

## 5. 循环验证机制

### 5.1 状态机

```
        ┌────────────────────────────────────────────────────────┐
        │                                                        │
        ▼                                                        │
  ┌───────────┐   ┌────────────┐   ┌───────────┐   ┌──────────┐ │
  │ S0 镜头表  │──▶│ S1 位置审查 │──▶│ S2 建场景  │──▶│ S3 数值审 │ │
  │ （含地理卡）│   │ geography  │   │ build 3D  │   │ inspect  │ │
  └───────────┘   └────────────┘   └───────────┘   └──────────┘ │
        ▲                │ deny           │ warn/fail             │
        │                ▼                ▼                       │
        │           ┌─────────┐    ┌──────────────┐               │
        │           │ 修表    │    │ 改场景参数    │               │
        │           └─────────┘    └──────────────┘               │
        │                                                        │
        │                ┌───────────────────────────┐           │
        └────────────────│ S4 渲白模视频 → 抽帧自检  │◀──────────┘
                         │  ├─ 抽帧（首/中/末）       │
                         │  ├─ P0 六问对账（跨镜）    │
                         │  └─ 生成 canvas 确认卡     │
                         └───────────────────────────┘
                                    │
                        ┌───────────┴───────────┐
                        │                       │
                  「通过」                  「要改」
                        │                       │
                        ▼                       ▼
              ┌──────────────────┐      ┌──────────────┐
              │ canvas_approve   │      │ 用户意见      │
              │ target='blockout'│      │ → 改镜头表    │
              └──────────────────┘      │ → 回 S0      │
                        │               └──────────────┘
                        ▼
              ┌──────────────────┐
              │ STEP 7 逐镜生成   │
              │ ref_videos=白模   │
              │ + 角色卡/场景卡   │
              │ + 声线参考        │
              └──────────────────┘
```

### 5.2 四个关卡，职责分明

| 关 | 名字 | 输入 | 判据 | 失败处理 |
|---|---|---|---|---|
| **G-A** | 地理门（已有，前移） | 镜头表 + 地理卡 | 墙位字段齐全；地标在绑定卡的可见清单 | deny，列缺哪项 |
| **G-B** | 3D 数值门（新） | Topview 场景 | `inspect views`：origin 是否在视锥、是否穿地、间距/碰撞 | warn（可强制 deny） |
| **G-C** | 白模对账门（复用 spaceGate） | 白模视频抽帧 | P0 六问：支撑面/地标序/踏步数/朝向/景深/机位 | `checks.space` 三态 |
| **G-D** | 白模确认门（新） | 用户 | 人眼看白模视频 | 不通过 → 回改表 |

**为什么白模阶段对账更可靠**：白模是**确定几何**渲染出来的，像素与 3D 一一对应；而生成视频是模型"发挥"的，同样的偏移可能是模型风格也可能是真错。**先在白模上把空间钉死，生成阶段就只剩"渲染像不像"一个问题。**

### 5.3 留痕格式

白模批准时写：

```json
{
  "approvals": {
    "blockout": {
      "at": "2026-11-19T20:00:00Z",
      "nodeIds": ["blk-s01", "blk-s02", "blk-s03"],
      "sceneSeq": 38,
      "documentSha256": "…",
      "checks": { "S01": "pass", "S02": "pass", "S03": "na(UNEVIDENCED)" },
      "rev": 3
    }
  }
}
```

**失效规则**（与现有批准一致）：改镜头表 → `shotTable` 失效并**连带 `blockout` 失效**；改场景 → 重渲后 `documentSha256` 变 → 门拒绝旧批准。

### 5.4 生成用 prompt 模板（Topview 七段式 → H3 语法）

```text
Render the white model video into a realistic cinematic feel.

### Reference lock
Follow <Video 1> exactly for blocking, scale and camera: …（景别/机位/运动/时长）
Do not copy the flat grey look, the plain mannequin, or the black voids.

### Spec
832x480, 24 fps, {时长}s, one continuous shot, no cuts.

### Scene & subject
…（场景、人物、光线；身份由 <Picture 1> 锁定）

### Timeline
0.0-1.7s: …
1.7-3.4s: …
3.4-5.17s: …

### Sound Design
…

### Prohibited
No text, no subtitles, no watermark; no people other than <Subject 1>; …
```

- `<Video 1>` = 本镜白模视频；`<Picture 1>` = 角色卡；`<Audio 1>` = 声线参考（有对白时）。
- **必须写 Reference lock**：否则模型可能把"白模是灰的"当风格照抄。

---

## 6. 插件代码改动清单

### P0（文案，0 行代码，先落地看效果）

| 文件 | 改动 |
|---|---|
| `skills/story-short-generator/SKILL.md` | STEP 0 分镜模式加第三项「3D 白模视频」；STEP 6 加 6.1–6.4 循环；门 2.6；STEP 7 传 `ref_video_nodes` |
| `skills/story-short-generator/references/` | vendor Topview 的 `layout/add-character/pose/camera/checks/asset-selection.md`；新增 `blockout-video-prompt.md`（七段式 H3 版） |

### P1（代码，约 250–350 行）

| # | 改动 | 位置 | 行数 | 说明 |
|---|---|---|---|---|
| 1 | **`ref_videos` 支持** | `lib/index.js` `buildH3VideoWorkflow` + 各 manifest | ~60 | `n5['ref_videos.ref_video_'+i]=[nodeKey,0]`；`comfy_generate_video` 加 `ref_video_nodes` |
| 2 | `settings.storyboardMode` | `SETTINGS_DEFAULTS` / `normalizeSettings` / 配置面板 / `canvas_set_state` | ~25 | `text`/`pencil`/`blockout3d` |
| 3 | `canvas_approve(target='blockout')` | `lib/index.js` | ~40 | 新批准对象 + 失效规则 |
| 4 | 白模门（pre-execute） | 新 listener | ~60 | `storyboardMode=blockout3d` 时，Sxx 生成前必须有对应白模节点 + blockout 批准 + sha 一致 |
| 5 | 白模视频节点识别 | `canvas_record_check` / 门 | ~20 | `params.blockout===true` |
| 6 | 测试 | `scripts/smoke-blockout-gate.mjs` 等 | ~100 | 覆盖：无白模拒绝、sha 变拒绝、批准放行、非 blockout3d 不受影响 |

### P2（脚本，约 400 行）

| 脚本 | 作用 | 输入 | 输出 |
|---|---|---|---|
| `scripts/blockout-build.mjs` | 地理卡 3D 蓝图 + 镜头表 CAM → Topview `node batch` JSON | 画布节点 | `scene.json` + 执行并落盘 |
| `scripts/blockout-film.mjs` | 批量渲帧（≤9/批）→ ffmpeg → 上传画布 | 场景 + 相机列表 | 白模视频节点 |
| `scripts/blockout-inspect.mjs` | 包装 `inspect views`，转成 `checks.space` 语言 | 场景 | 数值报告 |
| `scripts/install-topview.mjs` | 检测/安装 CLI + Chromium（含镜像兜底） | — | 能力状态 |

---

## 7. 失败模式与降级

| 失败 | 检测 | 处理 |
|---|---|---|
| Topview CLI 未安装 | `which topview-3d-cli` | STEP 0 **不显示**「3D 白模」选项，或显示但标注"需安装"，给命令 |
| Chromium 缺失/装不上 | `doctor` 失败 | 降级：仍可 `bake`/`apply`，但**不能渲白模** → 回退文本/铅笔模式并说明原因 |
| Python < 3.11 | `doctor` | 同上；给 `uv venv --python 3.11` 提示 |
| 没有 3D 蓝图 | 地理卡缺坐标 | 不允许 `blockout3d`；提示补蓝图（或者说"用文本模式"） |
| 缺 CAM 行 | 镜头表无 CAM | 启发式估机位 + `warning`；白模可能构图不符 |
| 场景与镜头数不匹配 | 白模节点数 < 镜头数 | 门 deny，列出缺哪镜 |
| 改了场景未重渲 | `documentSha256` 不一致 | 门 deny，要求重渲 |
| H3 不支持 `ref_videos` 长度 | 白模 >15s | 自动截断/分镜；warning |
| 用户想要 MCP 云端 | 用户指定 | 走 MCP 兜底（`omni_reference`），此时 prompt 用 `<<<Video1>>>` 语法 |

---

## 8. 验收实验（设计）

### 8.1 主实验：3 镜 + 一轮修改

1. 用兰若寺故事写镜头表（S01/S02/S03）+ 地理卡 3D 蓝图；
2. 跑 G-A（地理门）→ G-B（数值）→ 渲白模 → G-C（对账）→ 出确认卡；
3. **故意让用户提一个空间修改**（如"S02 人应该更靠右"）；
4. 改镜头表 → 重跑 G-A → 重渲白模 → 再出确认卡；
5. 通过 → `approve(blockout)` → STEP 7 生成；
6. **验收指标**：
   - 白模改动是否**只**影响预期镜（不该牵连其他镜）；
   - 最终视频与白模的构图一致性（人眼 + 地标位置偏差）；
   - 人物接地是否正确（对比 B 臂历史结果）；
   - 总耗时/成本 vs 旧路径（文本→直接生成）。

### 8.2 对照：白模 ≠ 保险

必须诚实记录**白模对了但成片错**的情况（ref_videos 是软参考）。设计上要有 `checks.plan=fail` 的出口。

---

## 9. 开放问题

1. **相机怎么定？** 现在靠 CAM 行手写。能不能从"人物位置 + 景别 + 地理卡"自动求解机位？（需要构图求解器，本期不做）
2. **白模动画只有根节点关键帧**——Topview 明确"没有动作库"，人物只能静态姿势 + 整体位移。走/跑的身体动画做不到。这对"书生走路"够用吗？
3. **`ref_videos` + `ref_images` 同时用**的效果未测（AB 臂测的是 `ref_videos`+`control_video`）。需要补 A' = `ref_videos` + `ref_images`（本来我们就是这么传的）。
4. **多镜的一致性**：白模能保证同一场景多机位一致，但**跨场景**（换房间）仍靠地理卡。
5. **Chromium 依赖能不能彻底去掉？** 若能把 Topview 的场景导出成 OBJ/GLB（带姿势），就能用我们的 `RenderMesh` 渲，省掉 100 MB。目前 CLI 不支持导出 mesh。
6. **版本漂移**：Topview 0.1.8 的 `document` schema 可能变；需要一个 `schemaVersion` 检查 + 失败降级。

---

## 10. 建议的落地顺序

| 阶段 | 内容 | 产出 | 工期 |
|---|---|---|---|
| **第 0 步** | 补 `ref_videos`（P1-#1）+ 一个手工 A 臂复现 | 能手动跑通"白模→H3" | 半天 |
| **第 1 步** | P0 文案（分镜模式 + 循环 + prompt 模板） | 用户能看到选项、能走流程（手工执行底层命令） | 半天 |
| **第 2 步** | P2 脚本三件套（build/film/inspect） | 一条命令出白模视频 | 1–2 天 |
| **第 3 步** | P1 门（storyboardMode + blockout 批准 + 白模门） | 循环被代码强制 | 1 天 |
| **第 4 步** | §8 验收实验 | 数据 + 是否默认开启的判断 | 半天 |

---

## 11. CAM 行 → Topview 参数（已落地脚本 + 实测）

### 11.1 结论：**可以，而且几乎是机械映射**

`camera-direction` 已经输出 7 个受控 token，Topview 的相机模型恰好能逐个吃下：

```
CAM: MCU·50mm·eye·PushIn·small·slow·settle | why: B03 她确认名字
     景别 焦段  高度  运动    幅度   速度  收尾
```

| CAM token | Topview 字段 | 换算 | 状态 |
|---|---|---|---|
| **景别** `ECU/CU/MCU/MS/MWS/WS/EWS` | `view.position` 的距离 | `d = 画面高度 / (2·tan(fov/2))`；画面高度按 1.7m 成人标定（ECU 0.30 / CU 0.60 / MCU 1.00 / MS 1.30 / MWS 1.55 / WS 2.20 / EWS 4.50） | ✅ |
| **焦段** `14/24/35/50/85/135mm` | `fov`（**垂直**，12–120） | `fov = 2·atan(12 / f)`；135mm 得 10.2° 会被夹到 12 | ✅ |
| **高度** `low/eye/high/overhead` | `view.position.y` | 0.40 / 1.60 / 2.60 / 4.00 m | ✅ |
| **dutch N°** | 无直接字段 | 需在 `rotation` 上叠加；Topview 有 `dutch` 机位预设可近似 | ⚠️ 部分 |
| **运动** | `bake` 的 `presetId` | 见 11.2 对照表 | ✅ 18/20 |
| **幅度** `small/mid/large` | `config.distance` | 0.6 / 1.4 / 2.8 m | ✅ |
| **速度** `slow/mid/fast` | `config.easing` | fast → `ease-out`，其余 `ease-in-out` | ✅（近似） |
| **收尾** `settle/hold/continue/moving` | `frameEnd` | settle → 70% 帧；hold → 0（静态）；continue/moving → 100% | ✅ |

**运动 token → 预设对照（20 → 30）**

| CAM | Topview | CAM | Topview |
|---|---|---|---|
| `Static` | `static_shot` | `TiltUp` | `tilt_up` |
| `PushIn` | `dolly_in` | `TiltDown` | `tilt_down` |
| `PullOut` | `dolly_out` | `PedestalUp` | `crane_up` |
| `ZoomIn` | `zoom_in` | `PedestalDown` | `crane_down` |
| `ZoomOut` | `zoom_out` | `Arc` | `orbit_180` |
| `PanL` | `pan_left` | `Tracking` | `follow_tracking` |
| `PanR` | `pan_right` | `ShakeSlight` | `handheld_shot` |
| `TruckL` | `truck_left` | `ShakeStrong` | `handheld_shot`（加强 config） |
| `TruckR` | `truck_right` | `POV` | `fpv_flythrough` |
| | | `RollCW` / `RollCCW` | **✗ 无对应**（诚实降级 + warning） |

### 11.2 已落地脚本

`scripts/cam-to-topview.mjs`（含 `--selftest`，**28 项断言**）：

```bash
node scripts/cam-to-topview.mjs \
  --cam "MCU·50mm·eye·PushIn·small·slow·settle | why: B03" \
  --subject 0,0,-3.9 --side back --yaw 180 --duration 5166 --camera-id cam-s02
```

输出两份可直接投喂的 JSON：

```json
{"camera": {"nodeId":"cam-s02","view":{"mode":"world",
             "position":{"x":0,"y":1.6,"z":-1.817},
             "target":{"x":0,"y":1.5,"z":-3.9}},"fov":26.99},
 "motion": {"cameraNodeId":"cam-s02","presetId":"dolly_in",
            "frameStart":0,"frameEnd":87,
            "config":{"durationMs":3616,"strength":0.55,"distance":0.6,"easing":"ease-in-out"}},
 "derived": {"distanceToSubject":2.08,"cameraHeight":1.6,"motionFrames":87},
 "warnings": []}
```

**公式表（1.7 m 成人，机位距离 m）**

| 景别 | 14mm | 24mm | 35mm | 50mm | 85mm | 135mm |
|---|---|---|---|---|---|---|
| ECU | 0.17 | 0.30 | 0.44 | 0.63 | 1.06 | 1.43 |
| CU | 0.35 | 0.60 | 0.87 | 1.25 | 2.12 | 2.85 |
| MCU | 0.58 | 1.00 | 1.46 | **2.08** | 3.54 | 4.76 |
| MS | 0.76 | 1.30 | 1.90 | 2.71 | 4.60 | 6.18 |
| MWS | 0.90 | 1.55 | 2.26 | 3.23 | 5.49 | 7.37 |
| WS | 1.28 | 2.20 | 3.21 | 4.58 | 7.79 | 10.47 |
| EWS | 2.63 | 4.50 | 6.56 | 9.38 | 15.94 | 21.41 |

> ⚠️ `14mm + ECU = 0.17 m` 是**贴脸广角**，正是 Topview `camera.md` 与 `camera-direction` E6 都明令避免的组合。`cam-to-topview` 不拦，由 E6 在镜头表自检里拦。

### 11.3 实测验证（2026-11-19）

用 `MCU·50mm·eye` 反推机位 `(0, 1.6, -1.82) → (0, 1.5, -3.9) fov 27` 建相机并渲染：
**确认得到中近景（腰以上）构图，人体在画面中占比与 MCU 预期一致**。公式成立。

### 11.4 仍需人工/别的 skill 补的

| 缺什么 | 谁补 |
|---|---|
| 主体的 3D 坐标 `(x,y,z)` | 地理卡 3D 蓝图（§4.1） |
| 主体朝向 `yaw` | 镜头表 `人物位置` 里的「朝向」（P0 已有） |
| 相机在主体的哪一侧（前/背/左/右） | `人物位置` 的「朝向」+ 镜头目的；`--side` |
| 过肩镜头的具体偏移 | Topview `camera.md` 给了配方：`A − 0.5·d + 0.35·s`，高 1.5–1.6，fov 30–40 |
| 180° 轴线取舍 | 地理卡「轴线」+ Topview 的有向面积判据 |

---

## 12. Topview 原项目的五段流程拆解（它到底怎么解决的）

README 的一句话：**"An idea → Agent builds the 3D scene → Auto-check and refine → Multi-camera render → Real animated video"**。逐段拆：

### 12.1 An idea（想法）

不直接写 prompt。它先落成 **BOM**（`.topview-3d/bom.json`）——**语义层**：

| BOM 字段 | 存什么 | 不存什么 |
|---|---|---|
| `intent` | 用户原话、推断的意图（标 `inference`）、活动需求、假设、开放问题 | — |
| `relationships` | 每条空间关系：`id/type/subjectId/targetId/priority(hard|soft)/source/parameters/status(unknown|passed|failed)` | — |
| `constraints` | 持久决策：身份→节点 id、模型正面、支撑高度、**180° 轴端点与选定侧** | — |
| `cameras` | `id/nodeId/role(story|layout_overview)/purpose/subjectIds` | 实际变换与镜头值（留在场景里） |
| `notes` | 待办、阻塞、已告知的简化 | — |
| `observed` / `verification` | **派生，只读**（`inspect views` 写） | — |

> **关键洞察：Topview 的 BOM 与我们的 P0 地理卡是同构的。**
>
> | Topview BOM | 我们的 P0 |
> |---|---|
> | `relationships[].status = unknown` | `UNEVIDENCED` |
> | `priority = hard/soft` | （我们缺，应补） |
> | `constraints` 里的 180° 轴端点 + 选定侧 | 地理卡「轴线」 |
> | `cameras[].role = story/layout_overview` | 镜头表 + 检视机位（我们缺鸟瞰） |
>
> ⇒ **不需要另造数据格式：地理卡直接生成 BOM。**

### 12.2 Agent builds the 3D scene（建场景）

- 文档是**几何权威**（节点/变换/几何/姿势/相机），BOM 是**意义权威**（场景自己恢复不出来的需求）；
- 建人：`asset search --kind character` → `add_library` + `name`（身份写在 BOM `constraints`）；
- **先摆位，再选姿势**（"Choose the static pose after placement"）；
- 人是"mannequin"，不追服装还原；**"A pleasing individual pose cannot compensate for a wrong relationship between people."**
- 相机：先定故事视图，再选预设；**必须有一个鸟瞰检视机位**（`layout_overview`），每次视觉检查都渲它；
- 覆盖规则：1 人 → ≥2 镜；2 人 → ≥3 镜；3+ → 4–8 镜。冗余永远不是低于下限的理由。

### 12.3 Auto-check and refine（自动检查与修正）—— 这段最值得抄

**两层检查，先数值后视觉：**

1. **写之前数值检查**：`inspect nodes`（包围盒/接地/间距/地标）→ `evaluate`（干跑：正 scale、有限坐标、穿地、主体-相机距离、FOV、构图）→ 才 `node batch` 落盘。
2. **视觉检查**：`inspect views` 一次跑完所有故事机位 + 鸟瞰，冻结 `sceneSequence`，返回每视图的 `numerical.issues` + `renderStatus` + `contactSheet.sha256`。**强制要求"打开每一张返回的 PNG 看"**。

**`checksComplete` 四条硬条件**（缺一即 false，并在 `checksBlockedBy` 写原因）：

1. 检查期间场景没变（`stale: false`）；
2. primitive `geometry` 检查无问题；
3. 没有视图报错/低于地面（`MESH_BELOW_GROUND`、`ORIGIN_BELOW_GROUND`），且每个相机自己的 `targetInFrustum`；
4. 每个视图都渲出来了（`renderStatus: "complete"`、非空白、无渲染警告）。

两条与我们的设计哲学完全一致的关键句：

> **"unknown is not a pass."**
>
> **"Never claim to have seen it."**（打不开图就说视觉验证不完整，不许假装看过）

**纪律**：一轮修正最多一次 `inspect views`；同一关系连续两次没变就停下来报告；诊断时不许动机位（用鸟瞰或临时相机，事后删）；**绝不加关键帧当 workaround**。

### 12.4 Multi-camera render（多机位渲染）

- `render` 一次 **≤9 帧**，出 `frame-<n>.png` + `contact-sheet.png` + `render.json`（runId/sha256/sceneSequence/warnings）；
- 视频要**自己拼**：分批渲帧 → `ffmpeg` 按时间线帧率编码；
- **优先故事机位，不是鸟瞰**（鸟瞰只用于检视）；
- `renders list` / `renders show` 取回路径与 sha256。

### 12.5 Real animated video（真视频）

见本文件 §5.4 与 §2.1：**默认 omni 参考视频模式**，把导出的白模视频当 `Video1`，prompt 用固定开场句 + Reference lock + Spec + Scene + Timeline + Sound + Prohibited，目标模型包括 **MiniMax H3**。

### 12.6 对我们的三条直接启示

| Topview 的做法 | 我们该怎么用 |
|---|---|
| **BOM = 语义层，文档 = 几何层，分开** | 地理卡（语义）+ Topview 场景（几何）；不要试图把语义塞进场景 JSON |
| **`unknown` 不算通过；`stale` 要拒** | 我们的 `UNEVIDENCED` 已有；**补 `stale`**（场景改了没重渲 → 拒绝旧白模批准，用 `documentSha256`） |
| **必须有鸟瞰检视机位** | 每个场景加一个 `layout_overview` 机位，白模自检时必看——这是"人在哪、墙在哪"最省事的证据 |
| **先数值后视觉，且视觉必须真的看图** | G-B（数值）在 G-C（看图）之前；`inspect views` 的 PNG 必须真的打开 |

---

## 13. 场景构建时机：几何提前，取景留后

### 13.1 先拆解：这不是"早 vs 晚"，是两个不同的东西

| 内容 | 依据 | 最早何时可得 |
|---|---|---|
| **几何**：墙 / 开口 / 地标 / 道具 / 人物站位 | 剧本 + 常识 + 地理卡 3D 蓝图 | **大纲定下场景后**（与镜头无关） |
| **取景**：机位 / 构图 / 运镜 | 镜头表 `CAM:` 行 | **镜头表之后** |

⇒ 答案不是二选一，而是：**几何提前到场景卡之前，取景留在分镜位置。**

### 13.2 三个候选位置及各自能截住什么

| 位置 | 插在哪 | 能截住 | 截不住 |
|---|---|---|---|
| **A · 大纲后 / 场景卡前** | STEP 2 → 4 | 房间布局错：窗在错墙、台阶位置错、水池穿墙、地标不存在 | 构图 / 遮挡 / 越轴 / 接地 |
| **B · 场景卡后 / 镜头表前** | STEP 4 → 5 | 同 A | 同 A |
| **C · 镜头表后（当前设计的 STEP 6）** | STEP 5.5 → 6 | 构图 / 遮挡 / 越轴 / 接地 / 运镜 | **房间布局错——此时场景卡已锁定批准，改起来最贵** |

### 13.3 决定性论据：AB 实验证明"条件冲突会互相污染"

2026-11-19 的 A/B/AB 三臂实验结论：`ref_videos`（白模）与 `control_video`（depth）**同时给且语义冲突**时，结果比任何单臂都差——人物漂进窗洞里、矮墙变成高石柱。

而生成时我们传的条件是：

| 条件 | 来源 | 语义冲突时的后果 |
|---|---|---|
| `ref_nodes` = 角色卡 + **场景卡** | STEP 4 文生图，模型想象几何 | — |
| `ref_videos` = **白模视频** | 3D 场景，几何真值 | **两者描述的墙面/窗位置不一致 → 必然漂** |

**场景卡在 STEP 4 就已锁定并经 `canvas_approve(target='assets')` 批准**。若 3D 场景拖到 STEP 6 才建：

- 白模：窗在北墙中央
- 场景卡：模型想象的"窗在左墙偏上"
- ⇒ 生成时两个条件打架 ⇒ **重演 AB 臂的最差结果**

⇒ **3D 几何必须在场景卡之前（或同时），让场景卡从 3D 派生。**

### 13.4 推荐顺序

```
STEP 2  大纲
   ↓  地理卡（含 §4.1 的 3D 蓝图）
STEP 3  角色卡
STEP 3.8 建 3D 几何：墙/开口/地标/道具/人物站位（**先不加相机**）
   ↓  鸟瞰体检：inspect views 只渲 layout_overview + 数值报告
   ↓  （可选）给用户看一眼俯视图，确认"房间对不对"
STEP 4  场景卡 ← 用 3D 渲的代表帧作 i2i 参考（几何与后续白模同源）
STEP 4.5 道具卡
STEP 5  镜头表（CAM 行 + 参考锚点引用场景卡地标）
STEP 5.5 镜头表自检门
STEP 6.0 加相机（cam-to-topview 把 CAM 行 → 相机）+ 运动烘焙
STEP 6.1 渲白模视频（每镜 124 帧）
STEP 6.2 逐镜对账（P0 六问，在几何真值上做）
STEP 6.3 用户确认门 → canvas_approve(target='blockout')
STEP 7  逐镜生成（ref_videos=白模 + ref_nodes=角色卡/场景卡 + audio_ref_nodes=声线）
STEP 8  拼接交付
```

### 13.5 分级落地（按成本从轻到重）

| 级别 | 内容 | 截住什么 | 成本 |
|---|---|---|---|
| **L1 轻** | 地理卡只写墙/开口/地标坐标；建**空房间 + 人物站位**；渲鸟瞰；**场景卡仍文生图**，但 prompt 里写死"窗在北墙中央、画面占比 X" | 房间布局错 | 低（半小时/场景） |
| **L2 中** | 场景卡改为**从 3D 代表帧 i2i 派生** | 布局错 + 卡片与白模同源 | 中（+1 次 i2i/卡） |
| **L3 重** | 道具也进 3D；场景卡多角度都从 3D 派生 | 全部 | 高 |

**建议先做 L1**：成本最低，截住最贵的错误（房间错）；L2 等 L1 跑顺了再说。

### 13.6 什么时候不需要提前

不是所有片子都值得提前建 3D：

- **单场景、一镜到底、无空间调度** → 收益低，走文本/铅笔模式即可；
- **没有 3D 蓝图的地理卡** → 强制走 L0（不建 3D）；
- **用户明确只要快** → `blockout3d` 是 opt-in 模式，不进默认路径。

### 13.7 反方意见（诚实记录）

1. **L2 的 i2i 风险未测**：从灰白模 i2i 派生场景卡，可能把灰调带进成品卡（视频模型那边 `ref_videos` 能换外观，但**图片模型未验证**）。
2. **蓝图写作成本**：作者要心里有空间。缓解：给「最小蓝图」模板（只写墙与开口，道具用相对位置）。
3. **提前建几何 = 提前锁定**：如果后面改剧本要换房间，3D 场景和场景卡都要重做（但那时也本来就要重做）。

### 13.8 一句话总结

> **几何跟着剧本走（早），取景跟着镜头走（晚）。**
> 3D 场景的"墙"必须在场景卡之前定，因为场景卡会作为 `ref_nodes` 跟白模一起进生成——**两个几何不同源的条件会互相污染**，这是 AB 实验已经证实的失败模式。

---

## 14. 落地记录（2026-11-19，分支 `feat-blockout3d-first-path`）

按 §10 的顺序做完，六项全部落地并有测试。

### 14.1 已落地清单

| # | 内容 | 位置 | 测试 |
|---|---|---|---|
| 1 | **`ref_videos` 支持**（第一块地基） | `lib/index.js`（`resolveRefVideo` / `runRender`）、`lib/manifest.js`（video 注入点支持 `via=node`）、28 份 ref2v 清单加 `params.ref_videos` | `smoke-ref-video` 20 项；`e2e-ref-video` 真跑 295s |
| 2 | **CAM 行 → Topview** | `lib/cam.js`（纯函数）+ `scripts/cam-to-topview.mjs`（CLI） | 28 项自测 |
| 3 | **地理卡 3D 蓝图 → 场景** | `lib/blockout.js` + `scripts/blockout-build.mjs` | 29 项自测；兰若寺 12 box/3 cylinder/1 actor → 17 条变更 |
| 4 | **白模视频批量渲帧** | `scripts/blockout-film.mjs` | 20 项自测；实测 32 帧/4 批/14.4s → 5.17s 24fps |
| 5 | **`storyboardMode` + 白模批准 + 白模门** | `lib/index.js`（`storyboardMode` / `isBlockoutNode` / `blockoutNodeFor` / `canvas_approve(target='blockout')` / 白模门）、`studio/app.js` | `smoke-blockout-gate` 30 项 |
| 6 | **skill 文案**（分镜模式第三项 + 6.0–6.4 循环 + STEP 7 传 `ref_video_nodes`） | `skills/story-short-generator/SKILL.md` | `smoke-skill-contract` 61 项 |

### 14.2 关键设计决定（落地时定下的）

1. **蓝图用 json 围栏块，不用自由文本**：`z=-5.0, x∈[-5,5]` 这类写法解析器要容忍十几种变体，一旦解析偏了错的是几何且不易发现。JSON 无歧义、可校验、能直接映射到 Topview 原语。
2. **白模节点契约**：`params.blockout=true` + `params.shotId='Sxx'` + `params.documentSha256` + `params.sceneSeq`。前两个用于识别，后两个用于**让"改了场景没重渲"自动作废旧批准**。
3. **批准哈希覆盖场景指纹**（`documentSha256 + sceneSeq`），而不只是节点 id 集合——否则改了蓝图、白模没重渲，旧批准仍然有效，等于门形同虚设。
4. **时长以文件实测为准**：白模视频是抽样渲帧后补帧的，节点上的 `params.frames` 是**取样数**（32）不是时长（124 帧 / 5.17s）。用 frames/fps 推时长会被 2–15s 的规格检查误拒（实测报 1.33s）。`resolveRefVideo` 改为 ffprobe 优先。

### 14.3 端到端实测（`scripts/e2e-blockout-loop.mjs`）

```
地理卡蓝图（12 box/3 cyl/1 actor）
  → 17 条 node batch + 1 条 pose batch → 场景（含鸟瞰机位）
  → CAM "MCU·50mm·eye·PushIn·small·slow·settle" → 相机 + dolly_in（70% 收住）
  → blockout-film：32 帧 / 4 批 / 14.4s → 5.17s 24fps 白模视频
  → 白模门：未批准时拦下（两项理由）→ canvas_approve(blockout) → 拦下消失
  → comfy_generate_video(ref_video_nodes=[白模], ref_nodes=[角色卡], balanced, 124 帧)
     295s → 1344×768 / 4.4MB
  → 抽帧：构图与白模一致（人物在矮墙前、窗在墙上、竹在右），推镜到位
```

### 14.4 已知未做 / 待办

| 项 | 状态 |
|---|---|
| **L2：场景卡从 3D 派生（i2i）** | ❌ 未做。仍走文生图；i2i 会不会把灰调带进成品卡未验证 |
| **§8.1 主实验（3 镜 + 一轮修改的完整循环）** | ⚠️ 只做了单镜 e2e；多镜 + 用户改表 → 重渲 → 再批准的闭环未跑 |
| **§5 的 40 对盲测 pilot** | ❌ 未做 |
| **AddGuide 帧锚点** | ❌ 未接（作为「depth 软引导 + 关键帧硬锚点」双保险的下一步） |
| **多镜白模一次渲** | 脚本支持 `--shots` 多镜，但实测只跑了单镜 |
| **`inspect views` 接进 G-B 门** | ⚠️ 手动验证可用（兰若寺鸟瞰：`numerical.ok=true`），未做成自动判定 |
| **窗格纹理一致性** | ❌ 蓝图里只有 2 根窗棂，H3 仍会自由发挥成不同花格 |

### 14.5 基线遗留问题（非本分支引入）

`npm run smoke` 里 `smoke-regenerate` 的 3 项失败在基线 `b93f79c` 上**同样存在**（133 通过 / 3 失败）：测试期望每份 balanced 清单都带 `OpenH3SaveRefinedLatent` 与 `latent_prefix / latent_frame_count` 注入点，但上一轮的清单刷新把该节点去掉了。属于上一轮的清单与测试没对齐，与本分支无关，留待单独修。

---

## 附录 A：已核实的事实清单

| 事实 | 证据 |
|---|---|
| `MiniMaxH3FunControlNetApply` 输出 MODEL，需 VAE | `object_info` 实测 |
| `ref_videos` 存在于 H3 Ref2VA（≤3 段，2–15s @24fps） | `nodes_minimax_h3.py` 源码 |
| control 是 `out["img"].add_(skip, alpha=strength)`，音频置零 | 同上 |
| 插件**无** `ref_videos` 支持 | `grep -n "ref_video" lib/index.js workflows/*.json` 无结果 |
| Topview 资产：4 人物 / 121 姿势 / 5 primitive，共 2.1 MB | `builtin-assets/manifest.json` |
| Topview CLI 0.1.8；`bake` 纯 Node，`render` 需 Chromium | `director-cli/cli.mjs` `BROWSER_COMMANDS` |
| `render` 单次 ≤9 帧 | `render.mjs` `frames.length > 9` 报错 |
| 本机 `cdn.playwright.dev` 不可达；npmmirror 可达 | curl/nc 实测 |
| 分镜模式现状：文本（默认）+ 铅笔（opt-in） | `SKILL.md` §STEP 6 |

## 附录 B：相关文档

- `docs/position-drift-selfcheck-design.md` —— P0/P1/P2 原设计与落地记录
- `docs/spatial-consistency-research.md` —— §3.2.8 ReShot、§3.2.9 Topview、§8.8 ComfyBlockout
- `scripts/spatial-geography-audit.mjs` / `spatial-ledger.mjs` / `spatial-probe.py` / `spatial-blockout-render.mjs`
- `scripts/fixtures/spatial/greybox-lanruo.obj`（210 顶点测试灰盒）

---

## 15. 拆分记录（2026-11-20，P0+P1）

3D 白模从「SSG 正文里的一串命令」变成「片型 skill + 能力 skill」两层：

| 内容 | 现在的位置 | 说明 |
|---|---|---|
| 流程位置、门 2.6、`canvas_approve(target='blockout')`、失败回步 | `skills/story-short-generator/SKILL.md`（STEP 3.8 / 4 / 6.2） | 片型 skill 拥有「什么时候做、谁批准」 |
| 蓝图契约、建场 / 代表帧 / 相机 / 渲帧 / 检查 / 产物字段 / 降级 | `skills/blockout-3d/SKILL.md` | 能力 skill 拥有「怎么做、怎么查、失败怎么办」 |
| 官方知识（9 份 references + NOTICE） | `skills/blockout-3d/references/official/` | 只读 vendor；不收录会与门 / 外呼冲突的三份 |
| 命令封装 | `scripts/blockout-*.mjs` + `package.json` | skill 只引用，不复制代码 |

**为什么不是塞回 SSG**：按 [skill-composition-architecture.md](skill-composition-architecture.md) §2.1 三判据，3D 白模有独立可执行件（脚本 / CLI pin / Chromium）、独立证据（sceneSeq / documentSha256 / 渲染报告）与跨片型复用需求，属于「能力」而非「知识包」；同时它没有独立状态文件与批准门，所以是能力型 skill，不是「层」。

**P2 落地（2026-11-20）**：

| 缺口 | 落地 |
|---|---|
| 代表帧 / mp4 挂画布 | 新工具 `canvas_add_media`（工作区内媒体 → 同 kind 节点；默认拷贝进 `canvas/<sid>/`；`params` 可带指纹字段） |
| 蓝图 `staging` | `lib/blockout.js` 解析 `lens/height/from/lookAt` → 自动生成 `cam-staging`；`blockout:build` 一起下 |
| 代表帧渲染 | `npm run blockout:still`（`cam-staging` 单帧，`--out` 落盘） |
| 人物根位移 | `npm run blockout:actors`（`IN → OUT` 世界坐标 → `director.fcurves.set` 的 x/z + yaw） |
| `inspect views` 自动判定 | `npm run blockout:check`（evaluate + inspect views + 分级报告）；`blockout:film --check-report` 校验 `ok / project / sceneSequence` 后才渲 |

剩余缺口：动作库（肢体动画）、蓝图独立 JSON Schema、代表帧「无人物」的像素级硬判定——见 `blockout-3d` 的「剩余缺口」。

> **批准失效的边界（2026-11-20 核实）**：`approvalIsCurrent` 只对**节点上**的 `documentSha256 + sceneSeq` 做哈希，不读盘上的 Topview 工程。因此「改了场景但没重渲 / 没重新登记」时旧批准仍有效。现在 `blockout:still` / `blockout:film` / `blockout:check` 会输出同一个 `documentSha256`，重渲后重新登记节点即可让旧批准失效；**真正的自动检测**（插件直接读工程文件比对）留到 P3。
