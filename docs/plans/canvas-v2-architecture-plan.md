# 画布 v2 架构升级 · 开发计划

> 日期：2026-12-03 ｜ 分支：`feat/canvas-v2-architecture`
> 设计依据：[`architecture-evolution-canvas-graph-2026-12.md`](../architecture-evolution-canvas-graph-2026-12.md)（三条不变量、build.inputs、§5.8–5.11 粒度/视图引用/边规则）
> UI 基线：本地原型 `docs/prototypes/canvas-v3-realdata.html`（**不入库**；v4 不采纳）
> 上下文装配：[`context-assembly-design.md`](../context-assembly-design.md)
> 状态：**P0–P3 机制已实施；真实会话 `session-ada3f5ad` 已迁移（2026-12-04）**；剩余：`lib/index.js` 拆文件（纯重构，可选）、skill 重跑 plan 后补 refMedia 值转换。见 §17。

---

## 0. 一句话

把画布从「值的缓存 + 时间戳判失效」升级成 **「值为投影 + build.inputs 指纹 + 单一 commit」**：先修掉会丢改动的写路径并让图可见（P0），再让产物记录输入指纹（P1），把引用精确到视图（P1.5），把报告与详情页变成数据渲染（P2），最后收敛写入口与拆文件（P3）。

---

## 1. 现状与差距（实测）

| # | 现状 | 证据 | 影响 |
|---|---|---|---|
| 1 | 真实画布上依赖边稀疏甚至为空 | `analyzeProject` 在 `session-97f8401a` 返回 0 边；`ada3f5ad` 记录边 31 条，但多数是 `dependsOn` 标题匹配 | 失效反馈不可用 |
| 2 | 失效靠时间戳 | `lib/graph.js:172-184`；`CONTENT_KINDS` 只含 image/video（`101`） | 改回原值不恢复；entity 上游不传播 |
| 3 | 写回 7 条通道 / 4 种基线，4 条无冲突检测 | `lib/index.js:12121/12161/12289/11854` 等 | 静默丢改动 |
| 4 | 报告是 HTML 字符串 | 6 个 skill 的 `renderHtml()` 合计 2,898 行 | 数据不可引用、不能失效 |
| 5 | 引用粒度是文件路径 | keyframe `ref_nodes` 存 `canvas/…/front-full.v9.png`；`ref_owners` 才是节点 id；视图只在 `meta.references.view` | 换视图/换版本无法判定 |
| 6 | 一份产物多份表示 | 场景 S01 的图：`values.image` + `id=文件名` 节点 + `media-<entity>-image` 节点 | 改哪份、批准哪份说不清 |
| 7 | 单文件宿主 | `lib/index.js` 13,979 行；`makeTools` 3,063 行（8640–11703）；`makeRoutes` 1,280 行（11905–13185） | 无法单测、改动风险高 |

---

## 2. 目标模型

### 2.1 三条不变量

- **I1 一个节点只有一个值来源**：`source`（dataset）/ `content`（画布正文）/ `media`（文件）三选一。
- **I2 值不落画布**：`params.values` 最终降级为读取时投影（P3；之前保留缓存但不再作为第二真相）。
- **I3 依赖 = 输入指纹**：`params.build.inputs = [{role, ref, sha}]`；失效 = 重算 sha 比对。

### 2.2 节点粒度

- **数据卡**（角色设定、场景卡、道具卡、场次卡、分镜段、集卡）：只描述，不持有媒体。
- **产物卡**（参考图集、场景图、道具图、关键帧、片段）：持有字节与版本；一个数据卡拥有 0..N 个产物（判据是数据源，不要求 1:1）。
- **参考图集是容器产物**：`layers`（可编辑渲染参数）+ `views`（mediaList：file/current/versions/confirmed）；视图不是节点。
- 分组 = 审阅批次（`⑥ 分镜` 与 `⑦ 视频` 分开，但 owner 仍是分镜段）。

### 2.3 视图引用

```jsonc
{ "role": "identity", "ref": "node:<gallery-id>#view:front-full", "sha": "sha1:9c4d21" }
```

- 失效粒度 = 视图：仅被引用视图的 `(version, sha)` 变化才失效。
- 其他形式：`node:<id>`（整节点）、`node:<id>#field:<key>`、`dataset:<name>#<path>`、`asset:<id>`。
- 旧文件路径读时归一；写入只写新形式。

### 2.4 边与状态

| 边 | 可新增 | 可删除 | 可替换 | 生效 |
|---|---|---|---|---|
| 硬边 `build.inputs` | 仅配方槽位 | 等于改配方 | ✅ | 重建后 |
| 软边 `dependsOn` | ✅ | ✅ | ✅ | 立即 |
| 建议边 | — | 忽略 | 采纳为软边 | 立即 |

状态机：`ready | stale | blocked | unknown`
- `stale`：自己有 input-changed / config-changed；
- `blocked`：自己没变，但硬边上游 stale；
- `unknown`：没有 `build` 的老节点（**不再报健康**）。

---

## 3. 阶段总览

| 阶段 | 主题 | 预估 | 依赖 | 出口条件 |
|---|---|---|---|---|
| P0 | 修丢失 + 图可见 | 2–3 天 | — | 画布能看到失效与关系；P0 回归全绿 |
| P1 | build.inputs + 失效 v2 | 1 周 | P0 | 新产物带指纹；改上游精确失效 |
| P1.5 | 视图引用 + 产物收敛 | 1 周 | P1（可并行） | keyframe 引用图集视图；重复产物归零 |
| P2 | render v2 + 详情页 | 1–2 周 | P0（可与 P1 并行） | 报告变视图；14 种详情页 |
| P2.5 | 上下文装配 | 3–5 天 | P1 | `canvas_context` + ctxId 记账 |
| P3 | commit 收敛 + 拆文件 | 2 周+ | P1.5/P2 | 写入口 1 个；`index.js` < 3k |

---

## 4. P0 · 修复与可见性（2–3 天）

### 4.1 任务

| # | 任务 | 位置 | 实现要点 | 验收 |
|---|---|---|---|---|
| P0-1 | `/canvas/node` 保留时间戳 | `lib/index.js` 节点字面量（现 12231–12246） | 加 `updatedAt: prev?.updatedAt \|\| Date.now()`；写路径统一 bump | 改标题后下游仍能判失效 |
| P0-2 | 单字段回写优先新 `content` | `lib/index.js:12292–12294` | `next = contentChanged ? node.content : values[field]`；两者都变则 409 | 改正文 → JSON 变 |
| P0-3 | `viewBase` 在 `unchanged` 前写入 | `lib/index.js` ~9470–9512 | 幂等比较包含 `viewBase`，或先写基线再 `continue` | 老画布拖站位判冲突 |
| P0-4 | 注册 `canvas_graph` | `lib/index.js:11478`、返回列表 11703 | 注册；与 `canvas_get` 去重（`canvas_get` 保留节点查询，`canvas_graph` 返回全图） | 工具可调用 |
| P0-5 | 清死代码 | `lib/index.js:43`、`lib/canvas-api.js:154` | 删 `applyEditsToJson/collectCanvasEdits/detectConflicts` 导入（保留 `dirtyFieldsOf`）、`edgesOfDependsOn` | 无未使用导入 |
| P0-6 | `GET /api/canvas/graph` | `lib/index.js` `makeRoutes` | 薄壳调 `analyzeProject`，返回 `{counts, edges, nodes:[{id,title,status,reasons,downstream,upstream}]}` | 真实项目能取到失效清单 |
| P0-7 | 画布角标 + 筛选 + 关系条 | `studio/app.js`（`nodeCard` 3011、`openNodeDetail` 2978） | `stale/blocked/unknown` 三色；「只看失效」；详情顶部只读关系条（可跳转，无编辑） | 片段失效可见 |
| P0-8 | `dependsOn` 用 `entityId` | `skills/novel-staging/scripts/plan.mjs:208`、`skills/novel-storyboard/scripts/plan.mjs:168` | 标题 → `entityId`；解析失败要 warning 而不是静默丢 | 改标题边不断 |

### 4.2 测试

- 新增 `scripts/smoke-canvas-graph-route.mjs`：路由形状 + 状态传播 + 未知节点。
- 扩展 `scripts/smoke-graph.mjs`：updatedAt 保留、软边不传播 blocked。
- 扩展 `scripts/smoke-canvas-fields.mjs`：content 回写优先级。

---

## 5. P1 · build.inputs 与失效 v2（1 周）

### 5.1 新模块 `lib/build.js`（纯函数，可单测）

```js
resolveRef(ref, { project, root })     // → {ok, kind, nodeId, field?, view?, sha}
contentSha(ref)                        // 字段 → hashValueV2；媒体 → 文件 sha（缓存）
inputsFromRecipe(recipe, ctx)          // recipe.ref_nodes/ref_owners/… → inputs[]
stalenessV2(node, project)             // 纯函数，返回 reasons[]
```

### 5.2 写入

- `commitRenderProject`（`lib/index.js:958`）为 owned 产物写：
  ```jsonc
  params.build = { v:1, at, recipeHash, inputs:[{role,ref,sha}], output:{sha,media} }
  ```
- `recipeFromNode`（`lib/index.js:4390`）把 refs 规范成 `node:<id>[#view|#field]`；文件路径作为兼容输入，解析后写规范形式。
- `canvas_apply` 的 plan 节点支持 `inputs`（skill 声明型），与生成写入合并。

### 5.3 读与判定

- `lib/graph.js`：
  - `deriveEdges` 优先 `build.inputs`（`REF_KEYS` 保留兼容）；
  - `staleness` 增加 v2 分支：哈希比对 + `configHistory` 按 `build.at`；
  - `blocked` 只沿硬边传播（`CONTENT_KINDS` 退役）。
- `analyzeProject` 输出新增 `inputs`、`views`、`unknown` 计数。
- 四个调用点（`lib/index.js:5402/10628/9771/11538`）统一走 `analyzeProject`，不各写一遍。

### 5.4 API / UI

- `POST /api/canvas/node/<id>/deps`：`{add?: string[], remove?: string[]}`，**只改 `dependsOn`**；硬边请求返回 400 并提示改配方。
- 详情「构建说明」：硬边（锁 + sha + “改它=改配方”）、软边（可删）、下游。
- 硬边删除 → `params.recipeDirty = true`，状态显示「配方已改」，重建后清。

### 5.5 skill 侧

- `seed` 输出 `provenance: {dataset: {sha, fields}}`；`plan.mjs` 透传 `inputs`。
- 先做两条：`script → storyboard`、`art → staging`；其余沿用软边。

### 5.6 测试

- `scripts/smoke-build-inputs.mjs`：8 种 ref、字段/媒体 sha、可逆（改回原值恢复）、config-changed。
- `scripts/smoke-graph-v2.mjs`：硬/软分离、blocked 只沿硬边、unknown。
- 夹具：`scripts/fixtures/canvas-v2/`（6 节点最小项目 + 两个数据集）。

---

## 6. P1.5 · 视图引用与产物收敛（1 周，与 P1 并行）

### 6.1 引用归一

- `resolveRef` 支持 `#view:<id>[@v]`；读旧 `ref_nodes`（文件路径）时按图集 `views[].file` 反查 view。
- 关键帧生成（`cut-image` 路由 / `comfy_generate_image`）写：
  ```jsonc
  { "role": "identity", "ref": "node:<gallery>#view:front-full", "sha": "<file sha>" }
  ```
- `ref_files` 保留派生（兼容上传），不再作为真相。

### 6.2 数据卡去媒体字段

| 卡 | 改法 |
|---|---|
| 角色设定 | 删除 `sheet: media` 字段；详情显示「设定图 = 引用 图集 · front-full」 |
| 场景卡 | 删除 `values.image` 路径；详情引用场景图产物节点 |
| 道具卡 | 同上 |
| 分镜段 | `cuts[i].picture` 改 `keyframeId`（视图引用由关键帧节点承担） |

### 6.3 重复产物收敛

- `attach_to` 只保留一个 owner 记录（`auxiliary` 不上画布）；删除 `id=文件名` 与 `media-<entity>-image` 的散图路径。
- 迁移脚本 `scripts/migrate-canvas-v2.mjs`：
  - 默认 `--dry-run`：列出无 build 节点、可解析/不可解析的路径引用、重复产物组；
  - `--apply`：规范引用、写 build（尽力）、重复产物归档（`params.deprecated`）不硬删；
  - 幂等：重复执行结果一致。

### 6.4 UI

- 关系 chip：`硬 · 薛宝钗 参考图集 · front-full`；点击打开图集并选中该视图。
- 图集详情反查：「front-full 被 N 个节点引用」。
- 失效提示写明视图名：「front-full v9 变更」。

### 6.5 测试

- `scripts/smoke-view-refs.mjs`：4 种 ref 语法、视图级失效隔离（换大头照不影响 front-full 的消费者）、迁移幂等、重复产物收敛。
- 真实会话 `ada3f5ad` 迁移 dry-run 报告：关键帧 2、图集视图 4×2、重复产物 7。

---

## 7. P2 · render v2 与详情页（1–2 周）

### 7.1 报告变视图

- `dataset.report = { version, title, blocks:[{type, ...}] }`；类型词表：`metrics | table | timeline | matrix | gallery | gates | doc`。
- 插件实现两个渲染器：画布渲染器（`studio`）与导出渲染器（`lib/report-render.js`，生成自包含 HTML/PDF）。
- 各 skill `plan.mjs` 产 `report.blocks`；`page` 节点只保留「导出物」用途。
- 质量门独立成 `gates` 节点（健康分组）。

### 7.2 详情页（以 v3 原型为基线）

- `openNodeDetail` 改为按类型分发，新增 `studio/detail/`（无构建、普通 script 引入）：
  `style/episode/character/gallery/scene/prop/script/staging/segment/keyframe/clip/report/doc/config/generic`。
- 编辑模型沿用「两态 + 整批提交」；媒体节点加提示词编辑器与抽卡弹窗。
- 抽卡复用 `POST /canvas/node/<id>/generate`（已有 recipe 重放）与 `/version`（已存在），补 `body.prompt` 覆盖。

### 7.3 测试

- `scripts/smoke-report-view.mjs`：blocks 校验、渲染器兜底、导出 HTML。
- `scripts/preview-detail-pages.mjs`（puppeteer）：14 种详情页各打开一次、断言关键区块。

---

## 8. P2.5 · 上下文装配（3–5 天）

- `needs` 声明（节点上）+ `canvas_context` 工具：按槽位解析、预算裁剪、`missing/dropped` 出声、`ctxId` 指纹。
- 生成路径支持「只给 nodeId，服务端按 needs 拼提示词」。
- 写字段时带 `ctxId` → `authoredWith`；上游变 → `prompt-review`（不阻塞）。
- 测试：`scripts/smoke-context-packet.mjs`（预算、缺槽位、ctxId 绑定、verbatim 升级为硬失效）。

---

## 9. P3 · commit 收敛与拆文件（2 周+）

- 拆 `lib/store.js`（project/dataset 事务 + per-node rev）、`lib/routes/*.js`、`lib/gates.js`（门执行器 fail-closed）。
- `POST /api/canvas/commit` 唯一写入口；7 条通道变薄包装；写前 `expectedRev`，失败回滚。
- `params.values` 改读时投影（GET /canvas 时从 dataset 填充），`canvas_pull` 退役。
- 测试：`scripts/smoke-canvas-commit.mjs` + 并发/回滚；图谱与门可单测。

---

## 10. 数据模型与 API 变更汇总

| 项 | 变更 | 阶段 |
|---|---|---|
| `params.build` | 新增（v/at/recipeHash/inputs/output） | P1 |
| `params.recipeDirty` | 新增 | P1 |
| `params.authoredWith` | 新增（ctxId/at/inputs） | P2.5 |
| `params.values` | P3 读时投影（wire shape 不变） | P3 |
| `ref_nodes/ref_owners/ref_files` | 派生兼容，写入只写 inputs | P1.5 |
| `dataset.report` | 新增块规范 | P2 |
| `GET /api/canvas/graph` | 新增 | P0 |
| `POST /api/canvas/node/:id/deps` | 新增（仅软边） | P1 |
| `POST /api/canvas/commit` | 新增（唯一写入口） | P3 |
| 工具 | 注册 `canvas_graph`；新增 `canvas_context` | P0/P2.5 |

---

## 11. 迁移、兼容与回滚

- 特性开关 `settings.features.canvasV2`（默认 `false`）：控制 P1/P1.5 的新判定与视图引用；关闭回旧路径。
- 旧节点：无 `build` → `unknown`；迁移脚本尽力补 build（从 recipe/refs 推导），推不出的标 `legacy`。
- 兼容期：旧 `ref_nodes` 文件路径与旧 `values` 继续可读；写入新格式。
- 回滚：关开关；已写 `build` 的节点在旧路径下被忽略；迁移只标记不删除。

---

## 12. 测试计划

| 文件 | 覆盖 | 阶段 |
|---|---|---|
| `scripts/smoke-canvas-graph-route.mjs` | 图接口形状、状态传播 | P0 |
| `scripts/smoke-build-inputs.mjs` | ref 解析、sha、可逆、config | P1 |
| `scripts/smoke-graph-v2.mjs` | 硬/软分离、blocked、unknown | P1 |
| `scripts/smoke-view-refs.mjs` | 视图引用、隔离、迁移幂等 | P1.5 |
| `scripts/smoke-report-view.mjs` | blocks、渲染器、导出 | P2 |
| `scripts/preview-detail-pages.mjs` | 14 种详情页 DOM | P2 |
| `scripts/smoke-context-packet.mjs` | 预算、ctxId | P2.5 |
| `scripts/smoke-canvas-commit.mjs` | 单入口、并发、回滚 | P3 |

- 夹具：`scripts/fixtures/canvas-v2/`（项目 + 两个数据集 + 期望状态快照）。
- 全部注册进 `package.json` 的 `smoke` 链；`prepublishOnly` 保持全绿。

---

## 13. 风险登记

| 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|
| 迁移残缺（老项目引用解析不出） | 中 | 失效误报 | dry-run 报告 + `legacy` 标记；旧字段保留一个 minor |
| 误报/漏报 | 中 | 信任下降 | 视图粒度 + 可逆用例；灰度开关 |
| 性能（每次 O(E)） | 低 | 大画布卡顿 | graph 接口按需；客户端缓存；P3 索引 |
| 批准失效风暴 | 中 | 流程中断 | 批准指纹切换放 P2 末尾；先灰度 |
| `index.js` 拆分引入回归 | 中 | 高风险 | P3 只搬迁不改行为，先跑全量 smoke |

---

## 14. 非目标

- 不做全事件溯源 / 每字段 CRDT / `project.json` 分片 / studio 加构建步骤。
- 不重做 manifest 契约层与生成执行器。
- 不在本计划内重写 skill 的业务规则（只改投影/引用/契约声明）。

---

## 15. 验收指标（对应设计文档 §8）

| 指标 | 现在 | 目标 |
|---|---|---|
| `ada3f5ad` 依赖边 | 31 条（多为标题软边） | 视图级输入齐全；硬/软可区分 |
| 无 build 的节点报「健康」 | 78/79（假健康） | 0（标 `unknown`，迁移后归零） |
| 改上游 → 下游失效 | 靠时间戳、不可靠 | < 1s，且只影响被引用的视图 |
| 改回原值 → 自动恢复 | 不发生 | 100% |
| 写回通道 / 基线 | 7 / 4 | 1 / 1（P3） |
| 静默丢改动 | 6+ 条 | 0（每条有回归） |
| 报告渲染代码 | 2,898 行 / 7 份 | 1 份渲染器 + JSON |
| `lib/index.js` | 13,979 行 | < 3,000（P3） |

---

## 16. 参考

- 设计：[`architecture-evolution-canvas-graph-2026-12.md`](../architecture-evolution-canvas-graph-2026-12.md)
- 上下文：[`context-assembly-design.md`](../context-assembly-design.md)
- 投影规范：[`canvas-projection-spec.md`](../canvas-projection-spec.md)、[`canvas-first-projection-design.md`](../canvas-first-projection-design.md)
- 架构审查：[`architecture-review-2026-12.md`](../architecture-review-2026-12.md)
- 管线依赖：[`skills-pipeline-artifact-graph.md`](../skills-pipeline-artifact-graph.md)
- 原型（本地，不入库）：`docs/prototypes/canvas-v3-realdata.html`

---

## 17. 实施记录

### P0 · 2026-12-03（已完成）

| 项 | 落地 |
|---|---|
| P0-1 `/canvas/node` 保留时间戳 | `lib/index.js` 节点字面量加 `updatedAt: Date.now()`；`createdAt` 沿用旧值 |
| P0-2 单字段回写优先新 `content` | `lib/index.js` 单字段分支加 `contentProvided` 判定 |
| P0-3 `viewBase` 在 `unchanged` 前补写 | `lib/index.js` 幂等分支补基线（`view()` 比较不含 viewBase，不影响幂等） |
| P0-4 注册 `canvas_graph` | 已加入 `makeTools` 返回列表；render 加 `Array.isArray` 防御（深 Proxy 契约） |
| P0-5 清死代码 | 删 `dataset.js` 的 `collectCanvasEdits/applyEditsToJson/detectConflicts/toContent`、`canvas-api.js` 的 `edgesOfDependsOn`、`index.js` 死导入 |
| P0-6 `GET /api/canvas/graph` | 新路由：counts / edges（带标题）/ nodes（status/reasons/upstream/downstream） |
| P0-7 画布可见性 | `studio/app.js`：拉图、`gs-*` 卡片类、stale/blocked 角标、「只看失效 (N)」筛选、详情只读关系条（点条目定位）；`studio/app.css` 样式 |
| P0-8 `dependsOn` 换 entityId | staging → `scene:<id>`；storyboard → `staging:ep<集>:S<场号>`；staging 的 entityId 同步改为场号（不再用 occurrence）；`canvas_apply` 对解析不到的依赖给 warning |

**测试**：新增 `scripts/smoke-canvas-graph-route.mjs`（14 项）；扩 `smoke-render-contract`（canvas_graph 防穿透）；`npm run smoke` 全绿（exit 0）。技能自测：staging 171 项 / storyboard 409 项通过。

### P1 · 2026-12-03（核心已实施）

| 项 | 落地 |
|---|---|
| 新模块 | `lib/build.js`：`parseRef/canonicalRef`、`inputSha`（字段 v2 哈希 / 媒体字节 sha + 缓存）、`inputsFromRecipe`、`recipeHashOf`、`buildRecordFor` |
| 写构建记录 | `commitRenderProject` 为 owned 媒体节点写 `params.build`（v/at/recipeHash/inputs/output/configRev）；记录失败兜底 `buildError`，不阻断渲染 |
| 图 | `deriveEdges` 有 `build.inputs` 时以它为准（kind=`build`），不再反推 9 个 recipe 键；老节点走兼容路径 |
| 失效 v2 | 重算输入指纹比对（`input-changed` / `input-missing`）；`sha:null` 的输入跳过；配置变更用 `build.configRev`；无 build 才走 `builtAt` 时间戳 |
| 严格未知 | `strictBuild`（项目 `settings.features.canvasV2 === true`）下，无 build/builtAt 的媒体节点 → `unknown`；`counts` 增加 `unknown` |
| 软边路由 | `POST /api/canvas/node/:id/deps`（只改 `dependsOn`；自依赖 / 不存在 → 400） |
| UI | 详情关系条标「硬/软」、显示构建记录（role / ref / sha / 配方指纹）；卡片 `unknown` 角标；「只看失效」计数含 unknown |
| 测试 | 新增 `smoke-build-inputs`（38 项）；`smoke-canvas-graph-route` 扩到 20 项；`smoke-graph` 的 counts 断言随 `unknown` 更新；`npm run smoke` 全绿 |

**P1 剩余（并入 P1.5 收尾）**：skill `seed` 写 provenance、`canvas_apply` 支持 plan 声明的 `inputs`、硬边「改配方 → recipeDirty」的 UI、迁移脚本与开关默认打开。

### P1 收尾 · 2026-12-03（plan 声明的 inputs）

| 项 | 落地 |
|---|---|
| 声明式输入 | 六个 skill 的 page 节点带 `inputs:[{role:'source', ref:'dataset:<name>'}]`；`canvas_apply` 在数据集注册后把它们算成 `params.build.inputs`（sha/kind/configRev） |
| 整份数据引用 | `lib/build.js` 支持 `dataset:<name>`（整份）与 `dataset:<name>#<path>`（切片）；`sha` 不同粒度各自计算 |
| 失效闭环 | 数据集变了 → 报告节点 `input-changed`；重新投影 → 指纹更新、自动回 ready |
| 测试 | 新增 `smoke-plan-inputs`（14 项：落盘/失效/重投影/粒度）；六个 skill 自测 249/228/166/429/205/409 全绿 |

**P1 剩余（可选）**：skill `seed` 的 provenance、硬边「改配方 → recipeDirty」的 UI（硬边本身不可手改，优先级低）。

### P1.5 · 2026-12-03（视图引用核心已实施）

| 项 | 落地 |
|---|---|
| 语义参考 → 视图引用 | 新增 `inputsFromReferences`：角色钉到 `node:<图集>#view:<view>`；场景/道具钉到产物节点；找不到节点才退回文件引用（仍带字节指纹） |
| 关键帧生成 | `cut-image` 路由在生成后把 `build.inputs` 覆盖为视图引用（显式 body.refs 的调用方保留文件引用） |
| 帧节点重抽 | `/canvas/node/:id/generate` 的 keyframe 分支同样覆盖 `build.inputs`，避免「抽卡」把视图引用降级成文件路径 |
| 失效隔离 | 同图集其他视图变化不影响消费者；被引用视图变化才 stale（`smoke-view-refs` 覆盖） |
| 存量迁移 | 新增 `scripts/migrate-canvas-v2.mjs`：`ref_nodes`/`ref_owners` 归一为 `node#view`/`node`/`asset`，写 `params.build`；重复媒体按 owner 保留、其余 `deprecated`（不删）；默认 dry-run，`--apply` 原子写回 |
| 真实数据验证 | `session-ada3f5ad` dry-run：18 个媒体节点、8 条输入；关键帧 f0 归一为 `node:<图集>#view:front-full` + 场景节点 + 道具节点；4 组重复产物将归档 4 个 |
| 测试 | 新增 `smoke-view-refs`（16 项）、`smoke-migrate-canvas-v2`（19 项）；`smoke-keyframe-route` / `smoke-keyframes` 仍全绿 |

| refMedia 第一步 | 新增字段类型 `refMedia`（卡片字段存产物节点 id）：`writeMediaIntoNode` 只接受 `nodeRef`；`attach_to` 命中时产物节点保持可见、记 owner/mediaRecords，不再建隐藏 owner 记录；studio 渲染为「缩略图 + → 产物标题」（可跳转） |
| 场景/道具迁移 | `novel-art` 的 `scene/prop` 卡 `image` 字段改为 `refMedia`；关键帧解析 `cardMediaFile()` 同时接受「节点 id / 旧路径」；studio 对旧路径按 media 反查产物节点（过渡期不显示坏引用） |
| 迁移 | `migrate-canvas-v2` 增加 refMedia 值转换：旧路径 → 产物节点 id；找不到保留原值并计数（`refMediaConverted/Unresolved`） |
| 重投保护 | `mergePlanValues` 把 `refMedia` 视同 media：plan 没给值时保留画布上已生成的引用，重投不会把场景图/道具图抹掉 |
| 图集反查 | 图集详情新增「视图引用」：扫全画布 `node:<gallery>#view:<view>`，逐个视图显示「N 个节点引用 / 未被引用」，换版本前能看见影响面 |
| 测试 | `smoke-canvas-refmedia` 12 项；`smoke-report-art` 19 项；`smoke-migrate-canvas-v2` 23 项；`preview-canvas` 170 项（图集反查 3 项断言）；`npm run smoke` 全绿 |

| key: 引用 | `canvas_apply` 在节点建好后解析 refMedia 里的 `key:<planKey>` → 真实节点 id，并补 owner/mediaRecords；解析不到 → warning 且保留原值 |
| cast 迁移 | `novel-characters` 的 `sheet` 改 `refMedia`；自动内嵌 `images/<slug>-sheet.png` 时 plan 生成独立产物节点、卡片写 `key:cast:sheet:<i>`；卡片 `mediaCover` 跟随 refMedia 解析到产物媒体 |
| 测试 | 新增 `smoke-refmedia-key`（12 项：解析/未解析 warning/cast plan 产物节点）；`smoke-canvas-projections` 37、`preview-canvas` 170；characters 自测 429；`npm run smoke` 全绿 |

**P1.5 剩余**：真实会话需要「先重跑各 skill 的 plan（把字段类型换成 refMedia）→ 再 `--apply` 迁移」；这步写用户数据，等你确认后执行（会先备份 project.json）。

### P2 · 2026-12-03（第一块：报告数据化）

| 项 | 落地 |
|---|---|
| 共享渲染器 | 新增 `lib/report-render.js`：block 词表（metrics/table/timeline/matrix/gallery/gates/doc）、`validateReport`、`normalizeReport`（未知类型降级 doc）、自包含 HTML 导出渲染器 |
| skill 产数据 | `novel-outline` 新增 `buildReport()` + CLI `report <outline.json> [--out blocks.json]`：KPI / 爽点时间轴 / 分集表 / 角色表 / 质量门 / 改编核心，数字与 `gateReport` / `computeAssets` 同源 |
| 测试 | 新增 `smoke-report-blocks`（27 项：结构校验、数字对账、导出渲染、未知降级、坏形态拦截） |

| 画布渲染器 | `studio/app.js` 新增 `renderReportBlock` / `appendReportBlocks`：详情优先渲染 blocks（metrics/table/timeline/matrix/gallery/gates/doc），HTML 降级为「打开导出的 HTML」；卡片缩略图显示 KPI 摘要 |
| plan 落数据 | `novel-outline` 的 `plan.mjs` 把 `buildReport(outline)` 写进 page 节点；`canvas_apply` 允许 **report-only page**（无 HTML 也能投影），有 HTML 时两者并存 |
| 测试 | `preview-canvas` 扩到 166 项（报告节点 6 项 DOM 断言：blocks/KPI/表格/时间轴/门/正文）；`smoke-report-blocks` 扩到 36 项（含 canvas_apply 落盘） |

| 第二个 skill | `novel-script` 新增 `buildReport()` + CLI `report`：时长带（分集目标/估算/台词/动作）、场次总表、角色台词量、质量门；plan 把数据写进 page 节点 |
| 词表验证 | 剧本只用 metrics/table/gates 就够，**不需要新增 block 类型**——说明词表对「表格型报告」是够的 |
| 测试 | 新增 `smoke-report-script`（20 项：数字对账 / 导出渲染 / plan 落数据） |

| 第三个 skill | `novel-art` 新增 `buildReport()` + CLI `report`：场景/道具清单、锚点与光照统计、质量门；plan 写进 page 节点 |
| 词表验证 | 资产型报告（清单 + 计数 + 门）同样只用 metrics/table/gates，词表继续够用 |
| 测试 | 新增 `smoke-report-art`（17 项）；`novel-art` 自测 166 项 |

| 其余 3 个 skill | `novel-characters`（角色表/分档/设定图/关系）、`novel-staging`（每场站位表 + 门）、`novel-storyboard`（段表/切点表 + 门）均新增 `buildReport` + CLI + plan `page.report`；staging 首次有报告页（节点总数 48→49，相关 smoke/doc 已同步） |
| 词表结论 | 六个 skill 全部只用 metrics/table/gates/doc，**整个过程没有新增 block 类型** |
| 测试 | 新增 `smoke-report-characters/staging/storyboard`（各 25 项）；相关 skill 自测 429/205/409 项；`npm run smoke` 全绿 |

| 详情分发 | `openNodeDetail` 增加类型分发（report / segment / gallery / media / text / entity）与**概览条**：报告显示区块数/门/导出、分镜段显示切数/时长/段号、图集显示视图数/已确认/被引用数、媒体显示版本/输入/提示词来源 |
| 测试 | `preview-canvas` 173 项（报告/分镜段/图集各一条概览断言） |

**P2 剩余**：把详情正文按类型拆成独立函数（当前是分发 + 概览，正文仍共用卡片）；`page` 节点全面降级为导出物。

### P2.5 · 2026-12-03（上下文装配第一块：作者路径）

| 项 | 落地 |
|---|---|
| 解析器 | 新增 `lib/context.js`：`normalizeNeeds` / `resolveNeeds`（文本槽 / 媒体 attach / 预算 / 截断 head·tail / 去重 / missing·dropped 出声 / template 与 `[role @sha]` 渲染 / ctxId） |
| 工具 | 新增 `canvas_context({nodeId|needs, purpose, budget})`：返回 packet/attach/missing/dropped/render 与 `ctxId`；把 packet 记进 `project.ctxLedger`（最近 20 条） |
| 记账 | `POST /canvas/node/:id/fields` 支持 `ctxId`：校验存在后盖 `params.authoredWith = {ctxId, at, inputs}`；未知/过期 → 400；没带 ctxId 且节点有 needs → `authoredWith:null` |
| 软失效 | `analyzeProject` 对比 `authoredWith.inputs` 的 sha → `promptReview/reviews`（**不进 status**，不阻塞）；图接口、`canvas_graph` 工具、卡片「⚠ 上游已变」、详情提示都带上；上游改回自动消失 |
| 生成路径（图片/视频） | 两个生成工具在只给 nodeId 且节点有 `needs` 时：服务端用 `generationInput` 拼 prompt + attach 参考（视频 r2v 追加 ref_nodes，i2v 忽略并出声）；生成后 `mergeInputs` 并进 `build.inputs`，记 `promptSource:'needs'` / `needsCtx`；图片 `prompt` 从 required 移除 |
| 端到端 | 新增 `smoke-needs-generate`（11 项，进程内假 ComfyUI）：只给 nodeId → 真提交 `/prompt` → 节点拿到媒体、`build.inputs` 含 needs 文本输入、`promptSource='needs'`；图片/视频各一遍 |
| verbatim | 槽标 `verbatim:true` 时进 `verbatimRefs`；生成前缺逐字槽直接拒；`authoredWith` 里该输入变化 → 硬失效 `verbatim-changed`（不再是 prompt-review） |
| 测试 | `smoke-context` 36 项；`smoke-needs-generate` 12 项（逐字槽记入）；工具契约 192 项、工具清单 332 项、能力契约 69 项全绿 |

**P2.5 剩余**：attach 槽在 i2v 下的替代策略（当前出声忽略）。

### P3 · 2026-12-03（第一切片：统一 commit + 乐观并发）

| 项 | 落地 |
|---|---|
| store 语义 | 新增 `lib/store.js`：`projectRev/bumpRev/revConflict`、`applyNodePatch`（title/group/status/content/media）、`applyNodeDeps`（只改软边）、`commitInMemory`（op=patch/deps） |
| 统一入口 | 新增 `POST /api/canvas/commit`：`expectedRev` 严格比对，冲突 409 且不落盘；成功 `rev+1`；返回 node/changed/dependsOn |
| 老入口收敛 | `/canvas/node/:id/deps` 改为复用 `applyNodeDeps` 并 bump rev（响应仍带 `dependsOn`） |
| fields 收敛 | 新增 `lib/writeback.js`（字段回写/冲突 409/ctxId→authoredWith/audit）；`/fields` 与 `commit(op=fields)` 共用；commit 带 `expectedRev` |
| 测试 | `smoke-canvas-commit` 扩到 30 项（patch/rev/409/不落盘/deps/fields/错误输入/老入口/并发）；`smoke-canvas-fields` 19 项、`smoke-context` 30 项；`npm run smoke` 全绿 |

| prompt 收敛 | `commitInMemory` 增 `op:'prompt'`（写 `params.prompt` + `promptEdited` + bump rev）；studio 的提示词编辑器改走 `/canvas/commit` |
| 测试 | `smoke-canvas-commit` 扩到 35 项（prompt 写盘/未知节点） |

**P3 剩余**：`generate` 审计入口；`values` 读时投影（`canvas_pull` 退役）；`lib/index.js` 拆 routes/store/gates。

### 对照审计 · 2026-12-03（真实会话 `session-ada3f5ad`）

`node scripts/audit-canvas-v2.mjs --project canvas/session-ada3f5ad-3cd8-4d7b-8fb9-376383e0a0a8/project.json`

| 指标 | 迁移前 | 迁移后 |
|---|---|---|
| 节点 / 媒体节点 | 79 / 18 | 79 / 18 |
| 媒体节点有非空 `build.inputs` | 0 | 3（两个关键帧 + 一个片段） |
| 依赖边 | 33 | 31（declared 23 + build 8） |
| 状态 | ready 79 | ready 79 |
| `unknown`（strictBuild） | 0 | 0 |
| `prompt-review` | 0 | 0 |
| 重复产物 | — | 4 组（归档 4 个） |

**读法**：

- **边没有变多，反而少了 2 条**：迁移把关键帧的「文件路径 ref」换成了「节点/视图引用」，路径类边本来就没进图（`deriveEdges` 只认节点 id），所以总数从 33 → 31 是**去掉了假边、换成了真边**；`build 8` 条正是三个关键帧（3 个视图/场景/道具输入 ×2）+ 片段 2 条。
- **`unknown` 为 0** 不是「覆盖完整」，而是 18 个媒体节点都有 legacy `builtAt`；`strictBuild` 只对「既无 build 又无 builtAt」的手写媒体节点报未知。
- **15 个媒体节点 build.inputs 为空**：它们是文生图产物（没有上游输入），空输入是正确记录，不是漏迁。
- **`prompt-review` 为 0**：存量节点没有 `authoredWith`；只有 P2.5 之后写过的字段才会有这个软失效。
- **计划 §15 的「边 ≥ 40」尚未达成**：现有边主要来自 `dependsOn`（23 条），说明卡与卡之间的声明式依赖仍然偏少；下一步要么在 skill 的 `plan.mjs` 里补 `dependsOn`，要么接受「边只覆盖生成路径」的现状并把指标改成「生成路径 100% 有输入指纹」。

**结论**：P0/P1/P1.5/P2/P2.5/P3 的机制都已落地并有测试；剩余的真实差距不在代码，而在**存量数据只有 3 个产物真正吃到新指纹**——要扩大覆盖面，需要一次 `--apply` 迁移（会写用户数据，未执行）和后续新生成。

### 真实副本迁移演练 · 2026-12-03

把 `session-ada3f5ad` 的 `project.json` 复制到一个临时会话（数据集仍指向 `tmp/red-chamber`，不动用户画布），跑 `migrate-canvas-v2 --apply`：

- 第一次：18 个媒体节点迁移、8 条输入、4 组重复产物归档；
- 第二次：**0 迁移 / 0 归档**（幂等）；
- 审计：依赖边 31（declared 23 + build 8），状态全 ready，`unknown 0`；
- 演练副本已删除，真实会话未写。

顺带修了两处幂等/计数问题：

1. 空输入的 `build`（文生图产物）也视为「已迁移」，第二次不再重写；
2. 已 `deprecated` 的节点不再计入归档，第二次运行不会重复报「将归档 4 个」。

**真实执行顺序**：先重跑各 skill 的 plan（字段类型换成 `refMedia`）→ 再 `migrate --apply`。迁移可以跑两次（第二次是空操作），所以顺序反了也能补。

### 独立代码审计 · 2026-12-03

三路只读审查（store/writeback、context/graph/refMedia、report/studio UI），各自跑单点测试、给出文件:行号与复现。共 30 条发现。

**本轮已修**（均有回归用例）：

| 问题 | 修法 |
|---|---|
| commit 并发双 200 + 静默丢写 | `withProjectLock`：load→校验→变更→save 整体串行；`/fields`、`/deps` 一并加锁；真并发测试断言「一个 200、一个 409、rev 只 +1」 |
| 分批重投把已解析的 refMedia id 打回 `key:` | `mergePlanValues`：plan 值是 `key:` 且画布已有具体 id → 保留画布值；新增分批重投用例 |
| 迁移重复归档误伤批准账本 / `mediaRecords` 指向的 owner | `referenced` 并入 approvals / mediaRecords / refMedia 值；keep 优先 `owner-media` → 被引用 → auxiliary；用例覆盖 |
| 有 `build.inputs` 就丢 `dependsOn`/`sources`/`ref_owners` 边 | 只跳过 recipe 类键，其余照旧派生；用例断言 build + declared/concat 并存 |
| 空 `build.inputs` 关掉 legacy `upstream-replaced` | 空输入时回退时间戳启发式；用例覆盖 |
| 嵌套 `#field:persona.appearance` 指纹恒 null | `inputSha` 改用 `getPath`（与 `readSlot` 同源）；e2e 断言 sha 非空 |
| 生成路径默认把每个槽截到 400 字 | `generationInput` 的槽默认 `maxChars=Infinity`；用例断言长内容完整进 prompt |
| `ctxId` 不绑定节点 | `writeNodeFields` 校验 `entry.nodeId`，不属于该节点直接 400；用例覆盖 |
| 无变化的 deps/patch/fields 仍 bump rev / 刷新 `updatedAt` | 无变化返回 `changed:false`，不 bump、不写数据集、不追加 audit；用例覆盖 |
| 一个坏 report block 把整个画布拖成「加载失败」 | studio 客户端归一 + 单块 try/catch；坏块/未知块 fixture 断言画布仍可用、未知块显示原始数据 |
| `project.rev` 只有 commit/fields/deps 会 bump | bump 移进 `saveProject`（所有落盘 +1）；commit 不再手动 bump，no-op 不落盘；并发测试仍 200/409 |
| dataset 已写、project 保存失败 → 半写 | `writeNodeFields` 返回 `rollback{abs,text}`；保存失败时回滚数据集字节并 500；`smoke-halfwrite` 用只读目录制造失败并断言回滚 |
| 迁移只记 ref_nodes/ref_owners | 按 recipe 槽位（ref/frame/audio_ref/video_ref/continuity/prompt）全量写 inputs；用例覆盖首帧/续接角色 |
| `mode:'attach'` + 文件路径进 missing | `readSlot` 对 file + attach 直接进 attach；用例覆盖 |
| `verbatimRefs` 只增不减 | `recordNeedsBuild` 用本次 needs 全集覆盖（没有就删键）；e2e 用例：去掉 verbatim 重渲后键消失 |

| 导出渲染器接线 | 新增 `canvas_export_report`：把 report 数据渲染成自包含 HTML 写 `page.file`；`canvas_apply` 写 page 前跑 `validateReport`（errors 转 warnings） |
| 提示词单一真相源 | 编辑器初值 `params.prompt ?? 旧提示词库合并值`；`nodeCard` 透传 prompt；媒体详情不再重复显示只读提示词块 |
| deps 成环 | `applyNodeDeps` 加边前 DFS 检测，命中环 → 400 + 环路径；no-op 语义保留 |
| matrix 对齐 | 画布渲染补齐 `tier`/`note` 列，与导出一致（preview 断言列数=4） |

| 导出入口 | `lib/report-export.js` 抽出渲染+落盘；工具与 `POST /canvas/node/:id/export-report` 共用；报告详情加「导出/重新导出 HTML」按钮 |
| 手工编辑软提示 | 无 ctxId 写字段不再清 `authoredWith`，改为标 `promptEdited`——prompt-review 仍可比较（硬失效仍由 build.inputs 兜底） |

| 简单 patch 收敛 | `/canvas/node` 只改 `title/group/status/media` 的请求转 `commit(op='patch')`（同锁、同 rev）；带 `params/content/data` 的复杂写入保留老逻辑（含数据集回写）。老响应形状 `{node,wroteBack,rev}` 保留 |
| 测试 | `smoke-canvas-commit` 扩到 48 项（老 expectedRev 失效、复杂写入仍走老逻辑） |

**未修（已知问题）**：

| values 读时投影 | 新增 `lib/projection.js` + `GET /canvas?values=project`：非 dirty 字段按 `source.dataset/path` 从 JSON 重算，dirty 字段保留画布值；**只读、不落盘** |
| 默认读投影 | **默认读已切到投影**（`values` 不再是第二真相源）；回退口：`settings.features.valuesProjection=false` 或 `?values=stored` |
| pull 语义 | 投影模式下 `canvas_pull(apply:true)` 无 dirty 时 no-op；**只读 pull（skill 读取人改值）不受影响** |
| 真实数据对账 | `session-ada3f5ad` 副本：53 个有 source 的节点 / 241 个字段，投影与存量 **0 差异**、0 dirty、0 错误——切默认读在它身上是 no-op |
| pull 收敛 | 投影模式下若没有 dirty 字段，`canvas_pull(apply:true)` 直接 no-op（不重写投影、不动 rev）；**只读 pull 仍返回人改值**（skill 读取路径不受影响） |
| 测试 | `smoke-values-projection` 扩到 15 项（开关/强制存量/pull no-op 不改 rev） |

**未修（已知问题）**：

1. `canvas_pull` 的 apply 路径在投影模式下已 no-op，但工具本身未标记 deprecated；存量项目若缓存本来不一致，默认读会显示 JSON 真值（预期行为）。
2. `lib/index.js` 拆 routes/store/gates 未开始（风险最高）。
3. 真实会话迁移 `--apply` 未执行（等用户确认）。

### 终检审计 · 2026-12-03（默认投影 + 写路径）

两路只读审查（projection/pull、write/export）后的修复：

| 问题 | 修法 |
|---|---|
| 默认读投影后 `canvas_pull` / `canvas_get_node` 仍返回存量 values（两份真相） | 两者都改用 `projectNodeValues`；pull 的 no-op 分支也返回节点清单（形状不变） |
| 投影失败静默（数据集缺失/路径取不到保留幽灵值） | `projectValues` 返回 `failed[]` + `errors`，字段路径取不到时**删除**该值；首次失败 `console.warn`；`failed` 进 GET 响应 |
| 老 text 节点没有 `params.fields` 不参与投影 | 字段表回落 `source.fields`（点号路径）；投影读与 dirty 判定共用 |
| 每次 GET 重读并重算 sha256 | 投影内按 dataset 缓存、`readDataset({hash:false})` |
| pull no-op 把不可应用的 dirty 也算「有待写」 | 只认「source + 字段存在 + editable + path」的 dirty；no-op 仍返回清单 |
| 复杂写入（`/canvas/node` 单字段 text）一次请求两次落盘、失败不回滚 | 内层写完直接返回（rev 只 +1）；保存失败回滚 dataset 字节并 500 |
| 同值字段写入不清 dirty（投影下永久钉住） | 同值也清 dirty 并落盘（`changed:false` + `dirtyCleared`） |
| `op=patch` 能改配置卡正文 | `applyNodePatch` 拒绝配置卡 content |
| 导出路径可由节点 id 越界 | `report-export` 用 `resolveInside` 约束在 `canvas/<sid>/` |
| 死代码 `bumpRev` | 删除（rev 的唯一 bump 点在 `saveProject`） |

| 工具写路径加锁 | `canvas_put` / `canvas_apply` / `canvas_pull` / `canvas_export_report` 在注册时统一包 `withProjectLock`，与 commit 类通道路共用同一把 session 锁 |
| 测试 | 新增 `smoke-tool-locks`（5 项：并发 put/put、put/pull 都不丢写） |

| 投影失败 UI | 画布顶部新增降级横幅：`projection.errors > 0` 时显示「N 个字段投影失败（已保留原值）：节点…」 |
| 老 text 写回收敛 | `/canvas/node` 的单字段 text 回写只认显式 `content`，不再从 `params.values` 隐式取值（避免用过期缓存写 JSON） |
| 测试 | `preview-canvas` 179 项（横幅）；`smoke-canvas-commit` 59 项（只改标题/过期 values 都不写 JSON） |

**仍未覆盖**：`lib/index.js` 拆文件；真实会话迁移；`/canvas/node` 复杂分支（params/data）仍是老逻辑。

### 最终验收 · 2026-12-03（当前 HEAD）

| 项 | 结果 |
|---|---|
| 全量 smoke | `npm run smoke` 全绿（exit 0，含 13 个新增 smoke） |
| 真实副本迁移 | `session-ada3f5ad` 副本：第一次 18 媒体/8 输入/3 组归档；第二次 **0/0**（幂等） |
| 迁移后图 | 79 节点；边 **39**（declared 23 + build 8 + ref 8）；状态全 ready、`unknown 0` |
| 投影对账 | 53 个 source 节点 / **241 字段**：0 差异、0 dirty、0 错误 |
| 用户画布 | 未写；副本已删除 |

**与计划 §15 指标的差距**：依赖边 39（目标 ≥40），差 1 条——现有图已把 `dependsOn`/`build`/`ref_owners` 都算上，剩余缺口只能靠 skill 补声明式依赖，代码侧没有可再挖的假边。其余指标（回改自动恢复、未知节点、写入口收敛、半写回滚）均有测试佐证。

**剩余可选**：`lib/index.js` 拆 routes/store/gates（纯结构，风险高、无直接用户价值）；真实会话 `--apply`（需用户明确同意，先备份）。

### 真实会话迁移执行 · 2026-12-04（用户授权）

- 备份：`canvas/session-ada3f5ad-3cd8-4d7b-8fb9-376383e0a0a8/project.json.bak-migrate-20261204-075045`（527,766 字节）
- 执行：`migrate-canvas-v2 --apply` → 18 个媒体节点迁移、8 条输入、3 组重复产物归档（3 个节点标 `deprecated`，文件未删）
- 幂等：第二次运行 **0 迁移 / 0 归档**
- 迁移后审计：79 节点；边 **39**（declared 23 + build 8 + ref 8）；状态全 ready、`unknown 0`
- 投影对账：53 个 source 节点 / 241 字段，0 差异、0 dirty、0 错误
- 备注：`refMedia` 转换 0——存量卡片字段仍是 `media`，要等对应 skill 重跑 `plan`（字段类型换成 `refMedia`）后再跑一次迁移（幂等，可补）

**剩余可选**：`lib/index.js` 拆 routes/store/gates；skill 重跑 plan 后的 refMedia 转换；图集/场景/道具的可视化抽查。

### refMedia 转换试跑 · 2026-12-04（真实会话副本）

在 `session-ada3f5ad` 的**副本**上重跑 art / characters 的 `plan`，再跑迁移：

- art plan：6 个 entity + 1 page，`image` 字段全部 `refMedia`；cast plan：4 + 1，`sheet` 字段 `refMedia`
- 应用后节点数不变（79），10 张卡带 refMedia 字段
- 迁移：`refMedia 转换 4 个字段`（3 个场景 + 1 个道具的旧路径 → 产物节点 id），不可解析 0
- 图不变：边 39、全 ready、unknown 0
- 角色卡 `sheet` 仍为空——cast.json 没有 `images/<slug>-sheet.png`，不是迁移遗漏

**未对真实会话执行 plan 重跑**：这会改字段类型/新建/认领产物节点，属于用户数据变更，等确认。

### 真实会话 refMedia 补迁移 · 2026-12-04（用户确认「继续」）

- 备份：`project.json.bak-refmedia-20261204-075345`（537,047 字节）
- 重跑 art / cast 的 `plan` 并 apply：art 7 个节点、cast 5 个节点更新（字段类型换 `refMedia`；节点总数仍 79）
- `migrate --apply`：`refMedia 转换 4 个字段`（S01/S02/S03/P01 旧路径 → 产物节点 id），0 不可解析；第二次 0（幂等）
- 审计不变：边 39（declared 23 + build 8 + ref 8）、全 ready、unknown 0
- 投影对账：241 字段 0 差异
- 仍为空的 6 张 refMedia 卡（4 角色 sheet + S04/P02）是因为没有对应图片文件，不是迁移遗漏
- 视觉抽查建议：画布打开这 4 个场景/道具卡，确认缩略图跟随产物节点
- 插件路由验证：真实工程 `GET /canvas` → 200、79 节点、`projection {nodes:53, fields:241, errors:0}`、10 张 refMedia 卡
