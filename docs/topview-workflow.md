# 引入 Topview 3D Builder 后的短剧工作流

> **状态**：方案稿（2026-11-19）。前提：`topview-3d-cli` 作为**计划期 3D 校验 + 参考渲染**的外部工具接入，**不改插件核心契约**（适配层是独立脚本）。
> **延伸**：把 S4–S6 收敛成「白模视频作为生成条件」的契约（工具面、`video.control2video`、`previsGate`、实测与成本）见 [`agent-previs-director-plan.md`](agent-previs-director-plan.md)。
> **一句话**：Topview 不是“生成器”，它是**计划期的空间真相源**——把“文字相机表”变成**可校验的 3D 工程**，把“空间错了”从渲后发现问题变成**渲前测量出来**。生成仍然走我们现有的 r2v/i2v + 门 3 + 空间对账。

---

## 0. 为什么加 Topview（它补哪一刀）

| 现状 | 加 Topview 后 |
|---|---|
| 地理卡/相机表是**文字**，靠人读 | 相机表 → **`.topview-3d/` 工程**，可被 `evaluate`/`inspect` 数值校验 |
| “人站在台阶上/下”“能不能走到窗下”**渲后才发现** | `evaluate`（取景/穿地/非有限变换）+ `inspect nodes`（接地/悬浮/间距）+ `inspect views`（每相机渲染）**渲前测量** |
| 多角度场景卡**各画各的** | **一个 3D 工程、多个相机**，从同一几何渲染参考 |
| 抽帧证据只在门 3 | 计划期也有证据：`render.json`（sha256 + sceneSequence + revision） |

> 它**不替代**：r2v/i2v 生成、门 3 像素自检、`spaceGate` 对账、剪辑拼接。它只把“计划正确性”做成可计算、可留痕的。

---

## 1. 新工作流总览（12 步，5 个阶段）

```text
阶段 A 剧本与规格      S0 场次表 → S1 地理卡 → S2 资产台账
阶段 B 3D 计划（新）    S3 相机表 → S4 Topview 工程 → S5 几何校验 → S6 参考渲染
阶段 C 分镜与提示      S7 镜头表/分镜 → S8 prompt bank
阶段 D 生成与自检      S9 逐镜生成 → S10 门 3 自检 + 空间对账
阶段 E 组装与交付      S11 拼接 → S12 终检交付
```

每步都有**输入 / 动作 / 产出 / 门**，下面逐条给。

---

## 2. 逐步骤：输入、动作、产出、门

### 阶段 A · 剧本与规格

#### S0 场次表（script breakdown）
- **输入**：剧本/大纲。
- **动作**：按**物理场景**归并，列场号/地点/时间/人物/道具/时长/镜号区间/场景卡。
- **产出**：`S0 场次表`（table 节点）。
- **门 G0**：同场镜头连续；每场有场景卡候选；无“一场两地点”。

#### S1 空间地理卡（geography card）
- **输入**：场次表 + 场景参考（或参考图）。
- **动作**：写墙 N/S/E/W、每个开口归属（`window → N wall`）、地标清单、区域（L0/L1/L2）、轴线（180° 线）、固定 bearing。
- **产出**：`空间地理卡`（text 节点）。
- **门 G1**：每个开口有归属；每个地标有墙/位置；轴线唯一；`giant-pond` 这类“容易摆歪”的地标要写**画面位置**（左前/右后）。

#### S2 资产台账
- **输入**：场次表 + 地理卡 + 资产库。
- **动作**：登记角色卡/场景卡/道具卡/风格锁；同场多角度卡显式登记“可见地标清单”。
- **产出**：`S2 资产台账`（table 节点）。
- **门 G2**：每镜 `固定地标` 都能在某张已登记卡的可见清单里找到；P0 地理审计 **fail 0**。

### 阶段 B · 3D 计划（Topview 新增）

#### S3 相机表（camera sheet）
- **输入**：地理卡 + 镜头意图（beat/情绪/时长）。
- **动作**：每镜写景别/焦段/机位高度/**世界坐标位置**/看向/屏幕左右/画外/运动/人物 IN-OUT/可见地标/续接。
- **产出**：`S3 相机表`（table 节点）。
- **门 G3**：同场无两种墙位说法；沿轴不越轴；`续接` 列与相机表一致。

#### S4 Topview 工程（scene project）**← 新增**
- **输入**：S1 地理卡（墙/开口/比例）+ S2 资产（人偶/道具）+ S3 相机表。
- **动作**（CLI）：
  ```bash
  topview-3d-cli project init <dir>
  topview-3d-cli node batch <dir> changes.json      # 墙/台阶/窗/短墙/池 + 人偶 + 相机
  topview-3d-cli pose apply <dir> <charNodeId> <poseId>
  ```
- **产出**：`<dir>/.topview-3d/`（`entities.json` / `document.json` / `fcurves.json`），**一份可版本化的空间工程**；画布记一行 `topview: <dir> @ sceneSequence=N`。
- **门 G4**：`project status` 无 dangling；`document validate` 通过；同场**只有一个工程**（一场景一工程，不按镜拆）。

#### S5 几何校验（geometry check）**← 新增**
- **输入**：S4 工程。
- **动作**（CLI，纯 Node，不渲染）：
  ```bash
  topview-3d-cli evaluate <dir> --frames 0,62,123
  topview-3d-cli inspect nodes <dir> <nodeId>… --frame N
  ```
  检查：相机取景（目标在画面内）、原点在视锥、**地面穿透**、非有限变换、角色接地/悬浮/间距。
- **产出**：`S5 几何校验报告`（text 节点：每镜 pass/fail + 具体数值）。
- **门 G5**：**fail 0**；特别检查我们踩过的坑：
  - 人是否“穿地/站在水面”（`grounding=penetrating`）；
  - 短墙/窗是否挡住到窗的路径（间距/遮挡）；
  - S02 类“走不到目标位”的路径不连续。

#### S6 参考渲染（reference renders）**← 新增**
- **输入**：S4 工程 + S5 通过。
- **动作**：
  ```bash
  topview-3d-cli inspect views <dir> views.json    # 每相机渲染 + 数值检查 + 证据
  topview-3d-cli render <dir> payload.json          # 指定帧 PNG + contact sheet + render.json
  ```
- **产出**：
  - 每镜 1–3 张 **3D 参考静帧**（灰盒/白模）→ 上传回画布，挂 `shot prompts` 或 `blockout` 组；
  - `render.json`（sha256/sceneSequence/revision）作为**计划期证据**；
  - 可选：`generation record` 记“哪张渲染帧生成了哪条视频”。
- **门 G6**：每镜都有参考静帧；参考与 S3 相机表一致（可用 `spatial-probe.py` 对地标做模板匹配抽检）。

### 阶段 C · 分镜与提示词

#### S7 镜头表 + 分镜
- **输入**：S1/S2/S3 + S6 参考图（可选作为分镜依据）。
- **动作**：写七列镜头表（含 `space:` 词典、`IN/OUT`、可见墙）；P0 审计；分镜文档。
- **产出**：`七列镜头表`、`单文本分镜`。
- **门 G7**：STEP 5.5 十四项 + P0 审计 + 分镜与表逐字一致；批准 `shotTable` / `storyboard`。

#### S8 prompt bank
- **输入**：镜头表 + 分镜 + 风格锁 + S6 参考图（知道画面该怎么长）。
- **动作**：每镜写 Ref2VA 六段式；把 **S3 相机表的英文运动句**（CAM）写进 `[Shot 1]`；加 NIGHT/PATH 这类**场景级锁**（按需）。
- **产出**：每镜一份 `Sxx 提示词（分档）`（三档同文）。
- **门 G8**：prompt 里无分镜标记；台词/字幕与表逐字；`ref_nodes` 与资产台账一致。

### 阶段 D · 生成与自检

#### S9 逐镜生成
- **输入**：S8 prompt bank + S2 资产（角色/场景卡）+ S6 参考（可选）。
- **动作**：
  - `接 S0x` → `continuity_from`；
  - 首镜/硬切 → r2v + 角色卡 + 场景卡/master；
  - S6 参考静帧可用于 i2v 首帧（**注意灰盒化**，需二次风格化）。
- **产出**：每镜 `Sxx 片段`。
- **门 G9**：续接链不断；空间地理卡可见清单与 `ref_nodes` 一致。

#### S10 门 3 自检 + 空间对账
- **输入**：每镜片段。
- **动作**：抽首/中/末帧 → 与 S3 计划 + S6 参考对账 → `canvas_record_check`（六项 + `space`）→ `spaceGate` 要求上一镜抽帧。
- **产出**：`selfCheck` + `spacePair` + 失败修复记录。
- **门 G10**：`pass` 才能下一镜；失败按“改计划 > 重渲 > 补镜”处理（见 `pickup-shot-principles.md`）。

### 阶段 E · 组装与交付

#### S11 拼接
- **输入**：通过门 3 的片段。
- **动作**：`video_concat`；必要时补镜（bridge/insert/reaction）。
- **产出**：`拼接成片`。
- **门 G11**：片段全部已批准；补镜已过门 3。

#### S12 终检交付
- **输入**：成片 + 全部证据。
- **动作**：终检清单（角色/字幕/音频/空间 roll-up/尺寸帧率）；交付清单。
- **产出**：`交付清单与终检` + 成片。
- **门 G12**：`空间对账：N 对 / M 例`、`几何校验：fail 0`、`参考渲染：每镜有` 三项齐全。

---

## 3. 每步产出对照表

| 步骤 | 产出 | 载体 | 谁消费 |
|---|---|---|---|
| S0 | 场次表 | 画布 table | S1/S2 |
| S1 | 地理卡 | 画布 text | S3/S4 |
| S2 | 资产台账 | 画布 table | S3/S7 |
| **S3** | **相机表** | 画布 table | **S4/S8** |
| **S4** | **`.topview-3d/` 工程** | 本地目录 + 画布记录 | **S5/S6** |
| **S5** | **几何校验报告** | 画布 text | **G5** |
| **S6** | **3D 参考静帧 + render.json** | 画布 image + 本地 | S7/S8/S9 |
| S7 | 镜头表 / 分镜 | 画布 table/text | S8/S10 |
| S8 | prompt bank | 画布 text × N | S9 |
| S9 | 片段 | 画布 video × N | S10 |
| S10 | selfCheck / spacePair | 节点 params | G10/G11 |
| S11 | 成片 | 画布 video | S12 |
| S12 | 交付清单 | 画布 text | 交付 |

---

## 4. 命令与节点映射（Topview）

| 步骤 | 命令 | 产出文件 | 对应画布节点 |
|---|---|---|---|
| S4 | `project init` / `node batch` / `pose apply` / `asset import` | `.topview-3d/entities.json` | `topview:` 记录行 |
| S5 | `evaluate` / `inspect nodes` | stdout JSON | `S5 几何校验报告`（text） |
| S6 | `inspect views` / `render` / `renders show` | `.topview-3d/renders/<run>/frame-N.png`、`contact-sheet.png`、`render.json` | `Sxx 3D 参考`（image ×N） |
| S8（可选） | `generation record` | `.topview-3d/generations/<id>/` | 交付清单里记一行 |

**适配脚本**（新文件，不进插件核心）：
- `scripts/spatial-topview-sync.mjs`：相机表(table 节点) → `changes.json` → 调 CLI → 回写校验报告；
- 失败时只打 warning，不阻塞主流程（Topview 不可用时退回纯文字相机表）。

---

## 5. 和现有门的衔接

| 现有门 | 是否变化 | 说明 |
|---|---|---|
| 配置门 | 不变 | — |
| 镜头表一致性门（plan gate） | 不变 | 台词/时长/声线仍按表核 |
| 逐镜自检门（shot gate） | 不变 | 仍然每镜 pass 才能下一镜 |
| 空间对账门（spaceGate） | **加强** | S10 的 `space` 结论要同时对照 **S5 几何校验**和 **S6 参考**，不只两张静帧 |
| 创作批准门 | **增加一个审阅点** | S5/S6 的产出进 G5/G6，可并入 `shotTable` 批准前的审阅卡（不新增硬门） |

---

## 6. 什么时候用 / 不用 Topview

**用**：
- 同场 ≥3 镜、有固定地理的戏（小院/室内/街角）；
- 有人物走动、上下台阶、穿门、隔窗看的戏；
- 需要“相机轨迹”参考的戏。

**不用（退回纯文字相机表）**：
- 单镜插入/反应/特写（无空间跨度）；
- 纯氛围镜、空镜；
- Topview 不可用/装不上时——流程照走，只是少了 S4–S6 的数值校验。

---

## 7. 成本与风险

- **安装**：Python 3.11+、Node 20.6+、Playwright+Chromium（`browser ensure`），首次约几分钟；内网需预置浏览器缓存。
- **时间**：一个场景建工程 10–30 分钟；`evaluate`/`inspect` 秒级；`render` 每帧几秒。
- **不产出视频**：CLI 出单帧；运动参考仍需 Studio 导出或后续接控制权重。
- **许可证**：代码 Apache-2.0；内置角色/姿势 CC-BY-4.0，成片需保留 “© Topview, CC BY 4.0” 署名（或换成自己的角色资产）。
- **耦合**：适配脚本独立，Topview 升级/不可用不影响插件主流程；**不把 CLI 写进插件契约**。

---

## 8. 最小落地（第一周）

1. 装 `topview-3d-cli` 并跑通 `doctor`；
2. 用现有「兰若夜窥」的 S0–S3 数据，建一个兰若寺工程；
3. 跑 `evaluate` + `inspect views`，看能否抓到“S02 踩水/到不了窗下”；
4. 每镜导 1 张参考静帧，作为 S8 prompt 与 S10 对账的**空间基线**；
5. 复跑一次 S01–S03 生成，比较“有拓扑参考 vs 没有”的失败率。
