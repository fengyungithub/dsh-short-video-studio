# 结合点评估：鲲鹏导演台 / DirectorDesk × dsh-short-video-studio

> **状态**：只读调研（2026-11-19）。两个项目都是**独立 3D 预演台**，不是本项目依赖；本文只回答：它们能补我们哪一块、怎么接、值不值得。
> **一句话结论**：**先做“数据契约 + 无头调用”，不做“产品级合并”**。鲲鹏的 MCP 面（15 个工具、稳定 ID、帧级关键帧、锁定/撤销/校验）和我们“镜头表 → 相机表 → 控制信号”的链路能对上，是最值得验的一条；DirectorDesk 更适合“人肉预演 + 提示词”，作为备选和 prompt 文法参考。

---

## 0. 两个项目的客观画像（GitHub API，2026-11-19）

| 项 | 鲲鹏导演台 `pengfeiqiao/kunpeng-director` | DirectorDesk `mangfufu/director-desk` |
|---|---|---|
| 定位 | Agent-controllable local 3D previs stage | AI 短剧白模预演与摄影机调度 |
| Star / Fork | 53 / 7 | 538 / 121 |
| 创建 / 最后 push | 2026-07-15 / 2026-07-15 | 2026-09-06 / 2026-11-12 |
| License | **MIT** | **MIT**（自有代码；第三方动作素材另计，见 NOTICE） |
| 语言 / 形态 | TypeScript；Web 舞台 + MCP 服务 | JavaScript/TypeScript；Web + Electron 桌面（Win/macOS） |
| 运行 | `npm run server` + `npm run dev`（127.0.0.1:5173 / 4318）；可打包 MCP 插件 | 下载安装包/免安装 ZIP；局域网网页版；桌面版含 MCP |
| Agent 入口 | **MCP：15 个 `director_*` 工具**（stdio / HTTP） | **MCP + 内置助手 + 技能**（`skills/director-desk/SKILL.md`） |
| 时间轴 | **24fps 整数帧**、分镜轨/摄影机轨/动作轨、入点出点 | 时间轴 + 曲线；多场戏接拍（从上一段末帧继承） |
| 相机 | **28 类运镜模板** + 任意相机关键帧（pos/target/fov/roll）+ easing | 运镜预设、**希区柯克变焦、手持晃动、畸变、景深、对焦**、多机位切镜 |
| 导出 | 当前帧 PNG；1080p/24fps H.264 MP4（FFmpeg + FFprobe 校验） | 单场/批量 MP4 + **配套提示词**（参考视频版 / 纯文字版两套） |
| 工程数据 | 默认 `~/.kunpeng-director`；JSON 原子写；50 步撤销快照 | `.director` 工程（可离线由 `project-tool.mjs` 生成；Node 22+） |
| 与我们重叠 | 相机表、IN/OUT、运镜模板、校验 | 分镜/运镜/提示词、多场接拍、提示词双版本 |
| 我们缺的 | **可交互的 3D 机位编辑 + 轨迹录制 + Agent 可写** | 同上 + 专业镜头效果（希区柯克/景深/手持/畸变） |

> 说明：star/fork 是快照，会变；鲲鹏最后一次 push 是 2026-07-15（近 4 个月没动），DirectorDesk 上周还在更新——**维护活跃度是选型硬指标**。

---

## 1. 我们现在的链路（对照用）

```text
剧本 → 场次表 → 地理卡 → 资产卡 → 七列镜头表（IN/OUT、可见墙、相机描述 CAM）
     → 分镜 → prompt bank → r2v/i2v 生成 → 门 3 自检 → spaceGate 对账 → 拼接
```

- **有**：地理卡/相机表的“文字版”、`spaceGate`/`spatial-ledger` 的事后对账、`RenderMesh` 的单帧相机渲染（P1 已验）。
- **缺**：① 可交互摆机位/轨迹的编辑面；② 录“运动参考”（control_video）的能力；③ 相机表与 3D 工程的双向同步；④ 镜头效果（景深/变焦/手持）的参考。
- **硬约束**：控制权重未装（H3 Fun-ControlNet / Wan Fun / VACE / Uni3C）；插件没有“任意工作流/任意 MCP”入口；图片配置门限制 2:1 画幅。

---

## 2. 结合点（按“能不能立刻用”排序）

### 结合点 A：相机表 ↔ 3D 工程 **双向同步**（最有意义）

**形状**
- 我们已经有 `S3 相机表`（世界坐标、朝向、屏幕左右、可见地标、IN/OUT）。
- 鲲鹏的工程模型是**稳定 ID + 24fps 帧 + 关键帧 + 锁定**；它的 MCP 正好有：
  - `director_get_state`（读工程/人物/镜头/关键帧 ID）
  - `director_add_element` / `director_update_element`（摆人/道具）
  - `director_apply_camera`（运镜模板）/ `director_set_camera_keyframe`（frame/position/target/fov/roll/easing）
  - `director_manage_shot`（增删改分镜）
  - `director_set_lock` / `director_delete` / `director_undo` / `director_redo`
  - `director_validate`（碰撞/重叠/不连续/路径缺失/机位问题）
- **同步方向**：镜头表 → 工程（建机位/关键帧）→ 人工改 → 工程 → 镜头表（回写相机列 + 锁定标记）。

**意义**：这是我们“文字相机表”的**可执行版本**；`director_validate` 相当于把 5.5 的运镜检查（E1–E6）做成了 3D 空间里的自动检查。

**成本**：需要一个适配脚本（MCP stdio 客户端）+ 约定字段映射；不改插件核心。

### 结合点 B：MP4 参考 = `control_video` 的来源（最有价值，但有门槛）

**形状**
- 鲲鹏/ComfyBlockout 都能录 1080p/24fps MP4；这正是 H3 Fun-ControlNet / Wan Fun / VACE / Uni3C 的 `control_video` 输入。
- 我们已有 `RenderMesh`（单帧）；缺的是**逐帧运动**。

**意义**：把“灰盒”从“构图参考”升级成“结构条件”，才真正进入机制 B（每镜用同一套几何做条件）。

**门槛**：**控制权重没装**（§8.7 已核实：`model_patches`/`controlnet` 为空）；装之前只能当“i2v 首帧/运动参考”，不是硬条件。

### 结合点 C：`director_validate` 接进我们的门

**形状**
- 我们门 3 的空间对账是“两张静帧 + 六问”；鲲鹏的 validate 是“3D 空间里的碰撞/重叠/不连续/路径缺失/机位问题”。
- 把它接成 **P0/P1 之外的第三道计划门**（仅当项目有 3D 工程）：镜头表相机列 ↔ 工程关键帧一致；人物路径不穿墙、不踩水。

**意义**：S02 “踩水/走不到窗下”这类问题，正是它的 `validate` 能提前抓的。

**注意**：它不是“画面校验”，是“工程校验”；仍不能替代门 3 的像素自检。

### 结合点 D：DirectorDesk 的**提示词双版本**（可借鉴，不必集成）

- DirectorDesk 每个戏段默认配两套提示词：`reference-video`（以 `@视频1` 为参考，写身份映射、cut 时点、景别/运镜沿用）和 `text-only`（纯文字交代画面/摄影/调度）。
- 它的写作规范很细（只写当前画面可见内容、反应直接接续、对白与摄影说明分开、动作因果、揭示顺序……），**可以吸收进我们 `h3-prompt-writing` 的镜头描述规范**，不依赖它的软件。
- 它的“多场戏接拍：从上一段末帧继承场景与人物状态”和我们 `续接` 列（`接 S0x`）语义一致，可作术语对齐。

### 结合点 E：DirectorDesk 的镜头效果（参考实现）

- 希区柯克变焦、景深/对焦、手持晃动、畸变——我们 `camera-direction` 目前只有词表，没有“参数化”的镜头效果；可以从它的预设/文档取参数化定义，补进 vocab，不必接软件。

### 结合点 F：不建议的方向

- **不要把导演台做成画布节点的硬依赖**：插件要保持“模型无关 + 本地优先”，外部软件会引入 Node/Electron 安装、端口、版本漂移。
- **不要试图复刻 UI**：我们的门/工具已经覆盖“计划—渲染—自检”；再抄一个 3D 舞台是重复投资。
- **不要接“渲染进项目”**：导演台出的是灰盒参考，不是成片；成片仍走我们的 r2v/i2v。

---

## 3. 值得 / 不值得（判断表）

| 结合点 | 是否有意义 | 现在能做吗 | 依赖 | 建议 |
|---|---|---|---|---|
| A 相机表 ↔ 3D 工程同步 | **高**：把文字相机表变成可执行工程 | 能（MCP stdio client + 字段映射） | 鲲鹏本地装上 | **先做 A 的最小验证** |
| B MP4 → control_video | **高**：进入机制 B | **不能**（控制权重缺） | 装 H3 Fun-ControlNet / Wan Fun 权重 | 等权重；先当“运动参考” |
| C validate 接门 | 中高：提前抓“穿墙/踩水/路径缺失” | 能 | A 的同一套工程 | 与 A 一起做 |
| D 提示词双版本 | 中：提升 prompt 质量 | 能（纯文档） | 无 | 吸收进 `h3-prompt-writing` |
| E 镜头效果参数化 | 中：补 `camera-direction` | 能（文档/词表） | 无 | 可选 |
| F 产品级合并 | **低**：维护/部署/耦合风险 | — | — | 不做 |

---

## 4. 建议的验证（一步到位的最小实验）

**目标**：证明“镜头表相机表 → 3D 工程 → 录参考 → 回写镜头表”这条链路跑得通，并且能抓到我们现在的 S02 类错误。

1. 装鲲鹏导演台（`git clone` + `npm install && npm run build`；MCP 走 stdio）。
2. 用 `S3 相机表` 的 S01/S02/S03 三个机位，通过 MCP 建工程：
   - `director_create_project` → `director_manage_shot`（3 shot，124/136/136 帧）
   - `director_add_element`（宁采臣、小倩；用灰盒/人偶）
   - `director_set_camera_keyframe`（S01 静态；S02 PanR；S03 PushIn）
   - `director_apply_camera` 选模板（若模板更贴近 CAM 行）
3. 跑 `director_validate`，看它是否报“S02 到不了窗下/路径穿池”。
4. 导出 3 段 MP4（1080p/24fps），与 P1 的 `RenderMesh` 单帧对比。
5. 回写：把工程里实际机位/关键帧写回 `S3 相机表`，比较“计划相机表 vs 工程相机表”的差异。

**验收**：① 3 段参考与相机表一致；② validate 能报出我们已知的 S02 问题；③ 全程不碰插件核心代码（只加一个 `scripts/spatial-kunpeng-sync.mjs` 适配器）。

**若鲲鹏不可用/不活跃**：退到 ComfyBlockout（已调研，`custom_nodes` 装）+ 手写相机表；或纯 `RenderMesh` 单帧。DirectorDesk 作为“人工预演 + 提示词”的备选，不进自动化链路。

---

## 5. 术语与字段映射（草案）

| 我们 | 鲲鹏 | DirectorDesk |
|---|---|---|
| `S3 相机表` 机位（世界坐标） | `DirectorShot.position` / `camera keyframe.position` | 摄影机路径关键帧 |
| 看向 | `target` | 视线/跟随 |
| 焦段/景别 | `fov`（垂直 FOV） | 焦段 + 景别预设 |
| 滚转 | `roll` | 滚转 |
| 帧号 | `frame`（24fps 整数） | 时间轴秒/帧 |
| `续接` | `director_manage_shot` + 镜头顺序 | 多场戏接拍（末帧继承） |
| 锁定 | `director_set_lock` | 人工锁定（Agent 不覆盖） |
| 校验 | `director_validate` | 检查/撤销 |

---

## 6. 风险与前提

- **鲲鹏近 4 个月无提交**（最后 push 2026-07-15）：若长期不更新，Node/Three 版本漂移会先坏；用它做“一次性导出参考”比做“长期依赖”稳。
- **DirectorDesk 是桌面/局域网应用**：要接自动化得走它的 MCP/HTTP；Windows 安装包为主，macOS 未签名。
- **两者都不解决“资产级地理一致”**：它们只帮你把**同一套空间**摆对；摆错照样错。
- **控制权重仍是硬门槛**：没有 H3 Fun-ControlNet/Wan Fun 权重，MP4 只能当参考，不能当硬条件。
- **许可证**：两者自有代码 MIT；鲲鹏的模型/素材来源、DirectorDesk 的动作素材另有 NOTICE——商用前逐项确认。
- **数据**：鲲鹏默认 `~/.kunpeng-director`，DirectorDesk 工程是 `.director` 文件；进我们工作区前先定归档/备份策略。
- **插件边界**：不要把外部软件的安装/端口/版本写进插件契约；适配层做成独立脚本，失败时插件照常工作。

---

## 7. 一句话建议

**值得做的结合点只有一条主线**：`S3 相机表 ↔ 3D 工程（鲲鹏 MCP）→ validate → MP4 参考`；其余（提示词双版本、镜头效果、术语）是**文档级吸收**，不集成。产品级合并、把导演台做成硬依赖、在控制权重缺失前承诺“硬控制”，都不值得。
