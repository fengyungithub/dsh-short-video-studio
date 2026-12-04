# 14 类节点详情页实施记录（2026-12-04）

> 目标：把 v3 原型的 14 类节点详情页落地，但**不新增存储节点类型**；详情类型是 `kind + role/assetType/assetKind/theme + source.dataset` 派生的 UI 分类。
> 分工：插件负责壳/通用 renderer/声明式布局渲染器；skill 负责 `view.kind` + `template.sections`；staging/script/segment 保留 skill 客户端主题。

## 决策

| # | 决策 |
|---|---|
| D1 | `params.view.kind` 是 UI 视图分类（14+generic），不是存储 kind；旧数据由 `viewKindOf(node)` 派生 |
| D2 | 布局用节点上已有的 `params.template.sections` 扩展，不另起 theme DSL；客户端主题只保留给 staging/script/segment |
| D3 | 插件提供原语：`fields / media / split / table / chips / kv / gallery / banner / actions` |
| D4 | 保留居中弹窗（不改成 drawer）；新增类型头部条 `.dv-head` |
| D5 | 动作走白名单 `runViewAction`（generate / exportReport / openNode / characterRefsAction），模板不能直接 fetch |
| D6 | 旧节点无 `view.kind`/`template` 时回退原表单/媒体/文本渲染 |

## 已实施

### 插件（`studio/app.js`、`studio/app.css`）

- `viewKindOf(node)`：显式 `view.kind` → theme → `assetType=character-refs` → `assetKind=scene/prop` → `source.dataset=style/outline/cast/script` → configCard → report → kind 兜底（image→keyframe、video→clip、audio→media）。
- 详情头部条：类型标签、状态、assetType/assetKind、source、输入/下游数。
- 模板 section 渲染器 `renderDvSections`（支持 `split` 递归、未知 section warn 后降级）。
- 图集 `appendGalleryView`：大图 + 视图条 + 版本/确认 chips + 当前视图动作（复用 gallery actions）。
- `media` 段：`refMedia` 跟随产物节点、旧路径兼容；大图点击放大。
- `table/chips/kv` 从 `values.*` / `data.*` 取值，支持点号扁平 key（`values["persona.personality"]`）与 `a[0].b` 下标。
- report：数据视图 / 原 HTML 双 tab；keyframe：所属段/切点/景别 + 语义来源；clip：自检段；doc：衬线窄行只读；config：只读 JSON + 打开配置面板。
- 动作注册表：`generate / exportReport / openNode / characterRefsAction`；未实现动作弹提示，不留死按钮。
- 主题宿主新增 `ctx.saveFields`（字段级写回）；topic manifest 新增 `editor:'self'`（主题自管编辑/保存，脚本编辑器用）。

### skill 布局（`plan.mjs` 产 `view.kind` + `template.sections`）

| skill | 节点 | 布局 |
|---|---|---|
| novel-style | 项目画风 | 身份 kv → render/personSkin/placeWorld → 负面词两栏 → 其余折叠 |
| novel-outline | 集卡 | 三句话 → 本集场次/角色 chips → 节拍表（展示用 `data`） |
| novel-characters | 角色设定 | split（左设定图/右人读四段）→ 气质 chips → 机器指令折叠 |
| character-refs | 参考图集 | 图集大图/视图条 → 固定特征 6 → 服装细节 6 → 版本目录表 |
| novel-art | 场景/道具 | 大图 → 意图/提示词 → 锚点 chips → 光照/状态表 → 空间 kv |
| novel-script | 场次卡 | `view.kind=script` + `view.theme=novel-script/script`；逐行编辑器 |

### script 主题（`skills/novel-script/theme.json`、`view/script.js`、`view/script.css`）

- 动作行 / 台词行（说话人、台词、语气）逐行编辑；加一拍、删除、保存。
- 保存走 `ctx.saveFields({flow})` → `/canvas/node/:id/fields`（commit 锁/冲突检测），不直接写 project.json。

## 验收

- `preview-canvas --assert`：**195 项**，新增 14 类断言（类型标签 + 专属区块 + report 双 tab + 未知 section 降级）。
- `npm run smoke`：全绿。
- 六个 skill selftest：art 166 / outline 249 / style 86 / characters 429 / character-refs 234 / script 228，全过。
- 六份新 plan `canvas_apply(dryRun)`：0 warning、0 error。
- `smoke-canvas-theme` 34 项（新增 CSS 变量已对齐两套调色板）。

## 真实数据验证（当前会话 canvas）

- 当前会话 `session-185957d6…` 已复制测试工程并应用 6 份新 plan：
  style 1、outline 7、cast 5、art 7、script 12、gallery 1；79 节点。
- 工程内指向旧会话的 36 个媒体文件已复制进当前会话并重写路径；旧会话 `session-ada3f5ad` 可删。
- 真实数据截图核对：场景卡（大图/意图/提示词/锚点/光照/空间）、参考图集（大图/视图条/版本/动作/layers/目录）、角色设定（split）、场次卡（25 拍逐行编辑器）、片段（自检/版本/配方）。
- 修复：`script.json` 的 flow 是 `{action}` / `{speaker,line,delivery}`，编辑器改为双向映射（提交 `9c62d79`）。

## 对照原型 v3 的完成度（2026-12-04 第二轮补齐）

按 14 类 + 公共壳的功能项估算：**约 92%**（类型布局 ~95%，专属动作 ~90%，公共壳 ~80%）。

| 类型 | 已对齐 | 仍缺 |
|---|---|---|
| style | kv/色板 chips/三段提示词/负面词/折叠；锁定/派生/出样片入口 | 真实样片图（需先出图） |
| episode | 三句话/场次/角色/道具 chips/规模/节拍表；跳剧本（重写统一走 AI 修改，不另设按钮） | 上游原文块 |
| character | split/设定图引用/castExtra/关系表/证据 chips/打开图集/refnote | 锁卡（批准入口） |
| gallery | 大图/视图条/版本/确认动作/下载当前+全部/图层/目录 | — |
| scene | 大图/意图/提示词/锚点/光照/空间/重复图告警/复制/打开/站位 | — |
| prop | 大图/尺度/状态/锚点/打开/下载/复制 | — |
| script | 逐行编辑/加拍/保存/拍数统计/超长句提示/定位站位 | 服务端完整校验摘要 |
| staging | 拖拽/姿态/朝向/托盘/自动保存/复位/群演/明细表/why | — |
| segment | 时间轴缩略图/切卡 7 字段/对齐校验/契约分段编辑/空间锁/产物计数/校验/上下文/生成入口 | 对齐指令自动重写 |
| keyframe | 大图/版本/提示词/所属段/语义来源/下载/重抽/设尾帧 | — |
| clip | 播放器/自检/版本/配方/抽帧/补帧/精修/请求批准入口 | 按钮走 AI 交接，不是一键直连 |
| report | blocks/视图与原 HTML 双 tab/导出 HTML/打印 PDF | 门分组样式 |
| doc | 衬线阅读器/复制全文 | — |
| config | 键值表/打开配置面板 | — |
| 公共壳 | 类型头部/关系 chips/关系迷你 SVG/构建说明折叠+硬软边计数/详情返回 | 右侧 drawer 视觉（用居中弹窗 + 返回代替） |

### 仍未做（低优先）

- style 的真实样片图（依赖生成资产，不是布局问题）。
- episode 的上游原文块（需要把 source 原文投影进节点）。
- script 的服务端完整校验摘要（当前只有本地拍数/超长句提示）。
- 右侧 drawer 的视觉形态（当前居中弹窗 + ← 返回，功能等价）。
- segment 的对齐指令自动重写（当前只校验，不自动改提示词）。
