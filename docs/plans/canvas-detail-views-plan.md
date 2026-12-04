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

## 未做 / 后续（对照原型 v3）

- **segment**：切卡 6 个镜头字段、切点缩略图、对齐指令校验、契约分段编辑、空间锁、产物计数、校验/上下文/生成片段动作（差距最大）。
- **keyframe**：设为尾帧、下载原图、重抽专属按钮（当前用通用抽卡）。
- **clip**：补帧/精修/抽帧片段/批准按钮，自检记录入口（当前只读展示）。
- **gallery**：确认/取消确认、下载全部（抽卡/选版本/编辑此图已有）。
- **character**：设定图 refnote、人设原文（castExtra）、打开图集/锁卡/生成设定图动作。
- **scene/prop**：重复图告警、复制提示词/打开原图/用于站位、白底专用提示（抽卡已有）。
- **style**：色板 swatches、样片、锁定/派生/出样片动作。
- **episode**：场次/角色计数、道具 chips、上游原文、重写/跳剧本动作。
- **script**：时长/句长/说话人校验摘要、定位站位、节拍显示。
- **staging**：明细表、复位、加群演（拖拽/姿态/朝向/托盘/自动保存/why 已有）。
- **report**：导出 PDF（当前导出 HTML）。
- **doc/config**：文档复制/定位；配置键值表（当前 JSON 原文）。
- **公共壳**：drawer/返回栈、关系迷你图、构建说明折叠与硬软边计数、按类型集中动作栏（当前是弹窗 + chips + inline build）。
