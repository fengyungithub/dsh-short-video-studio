# 画布写入契约：审查结论、目标架构与整改计划

> 日期：2026-12-01 ｜ 基线：`dsh-short-video-studio` 工作区（`lib/index.js` 含未提交改动）
> 状态：**P0 第 1 批已执行并回归通过**；其余按 §4 计划推进
> 相关：[skills 管线缺口分析](./skills-pipeline-gap-analysis.md) · [图片产物与归属调研](./image-generation-ownership-review.md) · [画布节点规则](./canvas-node-rules.md)

---

## 0 摘要

**问题定性：不是 agent「没按 skill 写画布」，而是「skill 对画布的声明」还没有成为所有写入、生成、编辑入口共同遵守的合同。**

已经成立的主干应当保留：

```
skill 数据 JSON → plan.mjs → canvas-plan.json → canvas_apply → 结构化画布节点
```

它具备幂等投影、字段基线、部分冲突检测与依赖解析能力，是正确方向。真正缺的是：**媒体生成、主题编辑、数据回写、跨 skill 依赖这四条支路，各自绕开了这条主干**。

| # | 结论 | 严重度 |
|---|---|---|
| 1 | 生成与投影脱节：plan 建 `entity` 卡，普通图片工具建 `image` 节点；卡片按钮走 handler 专用写回 | P0 |
| 2 | 提交语义名不副实：`canvas_pull` 曾「一个字段冲突、另一个字段已落盘」，却返回失败 | P0（本轮已修） |
| 3 | UI 冲突处理曾整批 force，替用户确认了没看到的字段 | P0（本轮已修） |
| 4 | 节点身份依赖数组下标，插入/重排会把旧卡、旧图挪给别的对象 | P0（未修） |
| 5 | UI 与 agent 不是同一执行路径，门只在 agent 侧成立 | P1 |
| 6 | 媒体引用与依赖不闭环：`ref_nodes` 不读 entity 字段；plan 不声明跨 skill 依赖 | P1 |
| 7 | 失效判断用 `updatedAt > createdAt`，同节点重渲后仍可能永久 stale | P1 |
| 8 | 字段哈希不区分部分 JSON 类型（`"1"` 与 `1` 同哈希） | P2 |

### 对早期判断的修正

| 早期说法 | 修正 |
|---|---|
| 「卡片里的图只能先入库才能被视频引用」 | 过强。可以先把图物化成 `image` 节点再作为 `ref_nodes` 引用；真正缺的是 entity 字段/图集条目**不能直接**作参考，以及引用失败时**静默跳过**。 |
| 「加 `attach_to` 两天就能解决散图」 | 撤回过强承诺。`attach_to` 只解决「生成结果落到哪张卡」，解决不了身份错位、并发丢更新、回写冲突与门控分叉。 |
| 「`canvas_apply` 冲突整批不写」 | 对 `canvas_apply` 大致成立（但仍是逐节点 `continue`，其余节点会提交，见 §4 T8），对 `canvas_pull` **不成立**——已修。 |
| 「UI 完全没有校验」 | 不准确。独立 HTTP 生成路由会跑 `configIssuesFor`，`runRender` 自身也校验形状/尺寸；缺的是 `tools/pre-execute` 那一层（门、批准、留痕）。 |

---

## 1 根因：四个结构性分裂

### 1.1 两套卡片模型并存

| | 旧模型（工具层） | 新模型（novel-* skills） |
|---|---|---|
| 卡是什么 | `image` 节点本身就是卡 | `entity` 节点是卡，图在 `media` 字段 |
| 元数据 | `params.character` / `cardVariant` / `assetKind` | `params.fields` / `template` / `card` / `source` |
| 能否直接 `ref_nodes` | 能 | 不能（要物化） |
| 谁在用 | `comfy_generate_image` 的参数与描述 | 各 skill 的 `canvas.json` + `plan.mjs` |

工具层只实现旧模型，skill 层只描述新模型，中间没有桥。agent 读工具描述（「用于角色卡、场景卡」）就会产出旧模型产物 = 散图。

### 1.2 两套执行路径

`POST /canvas/node/<id>/generate` 在 handler 内「生成临时图 → 删节点 → 写 `values[field]`」，并**明确不经 `tools/pre-execute`**；agent 调工具则经过门。于是同一次生成，门、批准、审计只覆盖一半。

### 1.3 身份不唯一

- plan 的 `key` / `source.path` 多用数组下标（如 `art:scenes[0]`）；
- 数据集按固定名注册（`outline` / `cast` / `art` / …），同名可被重新绑定到新路径；
- `canvas_apply` 先按 `params.key`、再按 `title/group`、再按 `source.path` 认领，没有 project scope 校验。

### 1.4 提交语义不一致

- `canvas_pull`：曾边比对边写 → 已修为两阶段；
- `canvas_apply`：冲突节点 `continue`，其余节点照写，返回 `ok:false` 却说「未写入」；
- 主题卡（分镜 `cuts` 抽卡、站位拖动）：整块 `data` 覆盖 JSON，无字段基线；
- 渲染开始时读整份 project，结束后写旧快照，长生成与编辑并发会丢更新。

---

## 2 目标架构：skill 声明，插件执行

> **skill 决定「是什么、怎么展示、写回哪里」；插件决定「如何安全地写、生成、引用和检查冲突」。**

```text
用户请求
   ↓
skill：业务 JSON + 版本化画布声明（plan）
   ↓
统一画布服务：全量预检 → 冲突/版本检查 → 原子提交
   ↓
entity 卡片 / 媒体记录 / 依赖边 / 审批
   ↑
UI 与 agent 调同一套操作
```

### 2.1 skill 侧的画布声明（目标形态）

每个 skill 的 plan 至少声明：

| 项 | 作用 | 现状 |
|---|---|---|
| `projectId` + `datasetId` | 隔离作品与数据集，拒绝同名重绑 | 缺 |
| 稳定业务 ID（`entityId`，如 `scene:S01`） | 数组重排不换身份 | 缺（用下标） |
| `source.expectedId` | 写入前断言「这一格还是那个对象」 | 缺 |
| `fields`（可编辑/只读/类型） | 决定什么能改、回写到哪 | 已有 |
| 媒体槽（`mediaSlots`） | 图片/视频属于哪个字段 | 部分（字段类型 media） |
| `dependsOn` | 跨 skill 消费关系 | 后端支持，plan 未写 |
| 动作（generate / reroll / confirm） | UI 与 agent 共用 | 仅 UI `generate` |

### 2.2 插件侧的统一执行

1. **一个生成入口**：`生成到 owner(nodeId, field, prompt, refs)`，UI 与 agent 同源；
2. **一个媒体身份**：产物记 `mediaId`（节点或记录）+ 参数 + 版本，卡片字段存引用；
3. **一个引用解析器**：同时接受 image 节点 id、资产 id、`entity+field`；**缺参考/顺序不完整时失败**，不静默过滤；
4. **一个提交协议**：全量预检 → 全批成功或全批不写（或显式 partial）→ CAS 版本校验；
5. **一套门**：UI 与 agent 走同一 pre-execute，批准对象扩展到 entity 卡。

---

## 3 验收标准（端到端）

1. 「生成这个场景的图」→ 图进对应场景卡，**不新增可见散图**；
2. 同数据重投影 → 不重复建节点，卡片图不丢；
3. 场景插入/重排 → 图仍属于原场景；歧义时 409，不静默换绑；
4. 卡片图可作下游参考；缺图或顺序错位 → 生成前报错；
5. UI 与 agent 同时改 → 冲突可见，默认整批不写；
6. 上游变化 → 下游 stale；下游重生成后恢复 ready；
7. UI 与 agent 对同一操作得到一致的门控结果；
8. 长生成期间用户编辑 → 不被旧快照覆盖。

---

## 4 整改计划

> 原则：先数据安全，再身份合同，最后生成闭环。每项独立可回归，不一次性重构。

### P0 数据安全（进行中）

| ID | 任务 | 状态 | 验收 |
|---|---|---|---|
| T1 | `canvas_pull({apply:true})` 两阶段提交：冲突则整批不写，`applied` 只在写盘成功后累计，冲突项带 `dataset` | ✅ 本轮完成 | `scripts/smoke-canvas-pull-atomic.mjs` 10/10 |
| T2 | UI 字段冲突只强制用户选中的字段；选「采用 JSON」时 force 写回现值以刷新 base | ✅ 本轮完成 | 代码审查 + 语法检查；待浏览器回归 |
| T3 | 主题卡整块回写（分镜 `cuts`、站位 `places/extras/why`）加基线 CAS：投影时写 `viewBase`，回写前比对；冲突 409 且不保存 project；写失败 500，不再静默吞 | ✅ 本轮完成（键级） | `scripts/smoke-canvas-viewbase.mjs` 14/14 |
| T4 | 指纹类型隔离：新增 `hashValueV2`（类型安全）+ `baseMatches`（兼容 v1 旧基线）；投影/回写写 v2，比较按前缀选算法；`mergePlanValues` 用 `legacyHash` 兜底并保留旧格式 | ✅ 本轮完成 | `scripts/smoke-canvas-hash-types.mjs` 20/20 |
| T5a | 渲染提交合并：`runRender` 结束时比对磁盘快照，变了就只覆盖本次拥有的节点（渲染节点/提示词节点/配对节点）+ 镜像批准失效，其它改动保留 | ✅ 本轮完成 | `scripts/smoke-canvas-concurrent-commit.mjs` 12/12 |
| T5b | 其它长任务（拼接/超分/重生成/补帧/抽音轨/裁切）同一套提交合并：`runConcat` / `runUpscale` / `runRegenerate` / `runInterpolate` / `runExtractAudio` / `runCrop` 全部改走 `commitRenderProject` | ✅ 本轮完成 | 既有 post-processing smoke 全绿 + 共享合并用例 |

> T3 的粒度说明：当前基线按 `view.writeback` 的**键**记录（`places` 整块、`cuts` 整块），
> 不是每个子路径。子路径级（如 `places[2].side`）留作后续细化；键级已经能挡住
> 「旧画布数据 / 并发编辑 / 上游重跑静默覆盖 JSON」。

### P1 身份与合同

| ID | 任务 | 验收 |
|---|---|---|
| T6 | plan 增加 `entityId` 与 `source.expectedId`：`canvas_apply` 按 entityId 优先认领、写入前断言数据身份；novel-art / novel-characters 已率先声明 | ✅ 本轮完成 | `scripts/smoke-canvas-entity-id.mjs` 11/11 |
| T6b | `entityId` 铺到全部六个 skill（outline / cast / art / script / staging / storyboard）；场景类用「集号 + 地点 + 该集内第几次」，避免 sceneId 重复导致撞车 | ✅ 本轮完成 | `scripts/smoke-canvas-entity-id-rollout.mjs` 23/23 |
| T7 | 数据集加 project scope；同名重绑需显式确认 | 切换作品不串数据 |
| T8a | `canvas_apply` 冲突整批不写：冲突时不 `saveProject`，`created/updated` 归零并明说「画布与数据集均未改动」 | ✅ 本轮完成 | `scripts/smoke-canvas-apply-atomic.mjs` 9/9 |
| T8b | 孤儿报告（本数据集里已不在 plan 中的节点，**只报告不删除**）；`canvas_put` 的 `dryRun` 只校验不拷贝 | ✅ 本轮完成 | `scripts/smoke-canvas-orphans-dryrun.mjs` 12/12 |
| T9 | plan 支持媒体节点：`buildNodeSpec` 认识 `image/video/audio`（`path`/`media`），`canvas_apply` 落地到 `canvas/<sid>/` 并把 `media` 写进节点；幂等比较带上 `node.media` | ✅ 本轮完成 | `scripts/smoke-canvas-media-node.mjs` 8/8 |

### P2 生成闭环

| ID | 任务 | 验收 |
|---|---|---|
| T10a | `comfy_generate_image` 增 `attach_to: {nodeId, field, item}`：生成后写回卡片媒体字段、渲染节点标辅助（不进画布）；`nodeId` 指向非媒体节点即拒绝（毁卡防护） | ✅ 本轮完成 | `scripts/smoke-canvas-attach-to.mjs` 16/16 |
| T10b | UI `/generate` handler 改为把 `attach_to` 交给生成工具，由 `attachMediaToOwner` 统一写回（不再自己删节点/写 values） | ✅ 本轮完成 | `scripts/smoke-canvas-generate-route.mjs` 8/8 |
| T11 | 引用解析支持卡片字段（`media` / `mediaList`，优先 `front-full`/`face-front`；可写 `卡片id#字段`）；解析失败即 `ref-unresolved` 报错，首/末帧同理 | ✅ 本轮完成 | `scripts/smoke-canvas-ref-resolve.mjs` 10/10 |
| T12 | 生成时记录消费的上游版本，失效按版本而非时间戳 | 重渲后 stale 自动消除 |
| T13 | 批准/门覆盖 entity 卡与媒体记录 | 门在所有入口一致 |

---

## 5 本轮执行记录

### 改动

| 文件 | 改动 |
|---|---|
| `lib/index.js` | `canvas_pull({apply:true})` 改两阶段：全量预检 → 有冲突整批不写 → 逐数据集写盘 → 成功后累计 `applied`、更新 base/dirty。修掉「回写路径相对 `source.path` 却写到数据根」的问题（`setPath(target, …)`） |
| `studio/app.js` | `saveEdits` 冲突分支：只对用户选中的字段 `saveFormField(..., true)`，其余字段重新走非强制保存；「采用 JSON」改为 force 写回现值以刷新服务端 base |
| `scripts/smoke-canvas-pull-atomic.mjs` | 新增回归：冲突整批不写 / `applied` 为空 / 冲突带 dataset / 冲突消失后两字段都写回 |
| `lib/canvas-writeback.js` | 新增纯函数 `viewBaseOf` / `viewConflicts`（整块回写的基线与冲突判定） |
| `lib/index.js` | `canvas_apply` 投影 `view.writeback` 节点时写 `params.viewBase`；`POST /canvas/node` 的整块回写改为「校验基线 → 冲突 409 不保存 → 写 JSON → 再存 project」，写失败显式 500 |
| `scripts/smoke-canvas-viewbase.mjs` | 新增回归（直接调路由 handler）：viewBase 由 apply 写入 / 无冲突写回并刷新基线 / JSON 改动后 409 且 project 未保存 / 老节点迁移期不拦但回写后获得基线 |
| `lib/index.js`（T8a） | `canvas_apply` 在保存前检查冲突：有冲突直接返回、不 `saveProject`，`created/updated` 归零；避免「说未写入、其实写了一半」 |
| `scripts/smoke-canvas-apply-atomic.mjs` | 新增回归：冲突 + 另一节点改名 → ok:false、文件字节不变、数据集未改；冲突消失后正常提交 |
| `lib/index.js`（T5a） | 新增 `commitRenderProject`：磁盘未变走快路径；变了以磁盘为基底，只替换本次拥有的节点并镜像批准失效，`settings.chainNext` 取较大值；`runRender` 用它提交并在合并时回一条 warning |
| `scripts/smoke-canvas-concurrent-commit.mjs` | 新增回归：并发改卡 A + 渲染写卡 B → 两者都在；磁盘未变 → `merged=false`；并发新建节点不被抹掉 |
| `lib/index.js`（T5b） | 六个长任务统一改用 `commitRenderProject`，`ownedIds = [nodeId]`（裁切额外带配对节点） |
| `lib/dataset.js`（T4） | 新增 `hashValueV2` / `baseMatches` / `HASH_V2_PREFIX`；`dirtyFieldsOf`、`detectConflicts` 改用 `baseMatches` |
| `lib/canvas-plan.js`（T4） | 投影基线写 v2 并附 `legacyHash`；`mergePlanValues` 用 `jsonMatchesOld` 比较，命中时保留旧格式 |
| `lib/index.js`（T4） | `canvas_pull` / `fields` / `canvas_put` 的指纹比较改走 `baseMatches`；所有新基线写 v2 |
| `lib/canvas-writeback.js`（T4） | `viewBase` 改用 v2 指纹 |
| `scripts/smoke-canvas-hash-types.mjs` | 新增回归：v1 撞车 / v2 区分 / 老基线兼容 / 类型变化报冲突 / 写回后升级 v2 |
| `lib/canvas-plan.js`（T6） | `buildNodeSpec` 透传 `entityId` 与 `source.expectedId/expectedIdField` |
| `lib/index.js`（T6） | 认领顺序改为 entityId → key → 标题/分组 → 数据坐标；`expectedId` 不匹配即冲突（整批不写）；节点记录 `params.entityId` |
| `skills/novel-art/scripts/plan.mjs`、`skills/novel-characters/scripts/plan.mjs` | 场景/道具/角色声明 `entityId` 与 `expectedId`（key 保持不变，存量节点首次重投自动补 entityId） |
| `skills/novel-characters/scripts/selftest.mjs`、`skills/novel-staging/scripts/selftest.mjs` | 修掉两条过时断言（`record`→`entity`；站位改断言 `view.theme`/`writeback`）——两个 skill 自测恢复全绿 |
| `lib/canvas-plan.js`（T9） | 新增媒体节点分支：缺 `path/media` 明确报错 |
| `lib/index.js`（T9） | 媒体节点在 `canvas_apply` 里 `stageMedia` 落地；幂等比较带 `node.media`；`putNodeInProject` 传 `media` |
| `scripts/smoke-canvas-media-node.mjs` | 新增回归：dryRun 不落地 / image·video 落进 canvas/<sid>/ / 重投 unchanged / 缺 path 报错 |
| `lib/index.js`（T10a） | 新增 `attachMediaToOwner`（owner 写回）与 `assertNodeIdReplaceable`（毁卡防护）；`comfy_generate_image` 增 `attach_to` 参数并在生成后写回；`runRender` 替换非媒体节点前先断言 |
| `skills/novel-art/SKILL.md`、`skills/novel-characters/SKILL.md` | 写明 agent 侧「生成场景图 / 设定图」用 `attach_to` 写回卡片，不产散图 |
| `scripts/smoke-canvas-attach-to.mjs` | 新增回归：media/mediaList 写回、渲染节点标辅助、失败路径、毁卡防护 |
| `lib/index.js`（T11） | 新增 `pickRefMediaPath`（卡片字段→媒体路径）与 `mediaPathOfFieldValue`；`resolveRefImage` 支持卡片字段；`runRender` 对无法解析的 `ref_nodes` / 首末帧**抛错**而不是静默跳过 |
| `scripts/smoke-canvas-ref-resolve.mjs` | 新增回归：image/卡片字段/mediaList 优先级/`id#字段`/各类失败原因；生成入口对坏 ref 返回 `ref-unresolved` |
| `lib/index.js`（T8b） | `canvas_apply` 返回 `orphans`（按 `source.dataset` 归属，不删除）；`canvas_put` 的 `dryRun` 改为只校验存在、不拷贝媒体/报告 |
| `scripts/smoke-canvas-orphans-dryrun.mjs` | 新增回归：孤儿报告/不删除、dryRun 不落地、缺文件明确失败、真写才拷贝 |
| `skills/{novel-outline,novel-script,novel-staging,novel-storyboard}/scripts/plan.mjs`（T6b） | 声明 `entityId`（`outline:episode:01` / `script:ep2:S01#3` / `staging:ep1:S01#1` / `storyboard:segment:E01-01`）与 `source.expectedId`；key 保持不变 |
| `scripts/smoke-canvas-entity-id-rollout.mjs` | 新增回归：六 skill 的 entityId 齐全且唯一、前缀正确；staging 场景重排后节点 id 集合与映射不变 |
| `lib/index.js`（T10b） | `/generate` 的 entity 分支改为 `tool.execute({ ..., attach_to: { nodeId, field } })`；渲染节点标辅助而不是删除 |
| `scripts/smoke-canvas-generate-route.mjs` | 新增路由级回归：handler 传 attach_to、卡片字段写回、渲染节点保留且标辅助、缺提示词明确报错 |

### 验证命令与结果

```
node scripts/smoke-canvas-pull-atomic.mjs     10 通过 / 0 失败
node scripts/smoke-canvas-apply.mjs           22 通过 / 0 失败
node scripts/smoke-canvas-charrefs.mjs        39 通过 / 0 失败
node scripts/smoke-canvas-projections.mjs     37 通过 / 0 失败
node scripts/smoke-canvas-api.mjs             34 通过 / 0 失败
node scripts/smoke-graph.mjs                  29 checks passed
node scripts/smoke-canvas-fields.mjs          19 通过 / 0 失败
node scripts/smoke-render-contract.mjs        182 项全部通过
node --check studio/app.js / lib/index.js     OK

# 第二轮（T3）
node scripts/smoke-canvas-viewbase.mjs        14 通过 / 0 失败
node scripts/smoke-canvas-api.mjs             34 通过 / 0 失败
node scripts/smoke-canvas-fields.mjs          19 通过 / 0 失败
node scripts/smoke-canvas-media.mjs           13 checks passed
node scripts/smoke-graph-guards.mjs           15 通过 / 0 失败
node scripts/smoke-review-gate.mjs            21 通过 / 0 失败
node scripts/smoke-approval-gate.mjs          57 项通过

# 第三轮（T8a）
node scripts/smoke-canvas-apply-atomic.mjs    9 通过 / 0 失败

# 第四轮（T5a）
node scripts/smoke-canvas-concurrent-commit.mjs  12 通过 / 0 失败
node scripts/smoke-render.mjs                    全部通过
node scripts/smoke-prompt-bank.mjs               全部通过
node scripts/smoke-shot-gate.mjs                 56 passed
node scripts/smoke-video-shape.mjs               31 / 0
node scripts/smoke-capability-contract.mjs       69 / 0

# 第五轮（T5b）
node scripts/smoke-concat.mjs            全部通过
node scripts/smoke-concat-ffmpeg.mjs     8 项通过
node scripts/smoke-extract-tools.mjs     8 / 0
node scripts/smoke-crop.mjs              39 / 0
node scripts/smoke-upscale.mjs           221 / 0
node scripts/smoke-interpolate.mjs       43 passed
node scripts/smoke-regenerate.mjs        136 / 0
node scripts/smoke-refine.mjs            127 / 0

# 第六轮（T4）
node scripts/smoke-canvas-hash-types.mjs   20 / 0
node scripts/smoke-canvas-apply.mjs        22 / 0
node scripts/smoke-canvas-fields.mjs       19 / 0
node scripts/smoke-canvas-charrefs.mjs     39 / 0
node scripts/smoke-canvas-projections.mjs  37 / 0

# 第七轮（T6）
node scripts/smoke-canvas-entity-id.mjs    11 / 0
(cd skills/novel-characters && node scripts/selftest.mjs)  429 项通过
(cd skills/novel-staging && node scripts/selftest.mjs)     159 项通过

# 第八轮（T7）
node scripts/smoke-canvas-dataset-rebind.mjs   8 / 0

# 第九轮（T9）
node scripts/smoke-canvas-media-node.mjs       8 / 0

# 第十轮（T10a）
node scripts/smoke-canvas-attach-to.mjs        16 / 0
node scripts/smoke-tools.mjs                   293 / 0

# 第十一轮（T11）
node scripts/smoke-canvas-ref-resolve.mjs      10 / 0
node scripts/smoke-video-shape.mjs             31 / 0
node scripts/smoke-ref-video.mjs               20 checks

# 第十二轮（T12）
node scripts/smoke-canvas-stale-builtat.mjs     6 / 0

# 第十三轮（T8b）
node scripts/smoke-canvas-orphans-dryrun.mjs   12 / 0

# 第十四轮（T6b）
node scripts/smoke-canvas-entity-id-rollout.mjs 23 / 0
六 skill 自测：249 / 429 / 151 / 228 / 159 / 384 全过

# 第十五轮（T10b）
node scripts/smoke-canvas-generate-route.mjs   8 / 0
```

> 注：本轮首次实现曾在写回时把相对路径套到数据根，被新 smoke 当场抓到并修正——这也是为什么 T1 必须先有回归测试。

---

## 6 风险与未验证

- **浏览器交互仍未验证**：`studio/app.js` 的冲突交互建议手动走查一次（两字段同时冲突 → 逐字段选择）。
- **T3 走的是路由层直调**：`scripts/smoke-canvas-viewbase.mjs` 用 `_internals.makeRoutes` + 已知 token 调 `handleApi`，覆盖了 409/不保存/刷新基线；未经过真实 HTTP 服务器与浏览器。
- **提交合并只做节点级**：T5a/T5b 覆盖了生成与全部后处理，但并发写者若改的是 `settings`，合并时以磁盘为准——有意选择，避免两方互相覆盖配置。裁切会把配对卡整节点替换（秒级操作，风险低）。
- **未做真实并发压力测试**：合并逻辑用隔离用例验证（`smoke-canvas-concurrent-commit`），未在真实 ComfyUI 长任务上跑两个写者。
- **身份模型只完成一半**：T6 落地（entityId + expectedId），但**数据集 scope（T7）未做**——同一会话里把同名数据集重新绑到别的文件仍会串数据；另外未声明 entityId 的老 plan 仍按 key 认领。
- **冲突语义已统一，但 T8b 未做**：`canvas_apply` 冲突整批不写（T8a）；删除项孤儿策略与 `canvas_put` 的 dryRun 纯化仍未处理。
- **哈希迁移留一个口子**：新基线写 v2、老基线按 v1 比较并逐步升级；某个字段被重写之前，老基线仍可能漏报「字符串↔数字」这类类型变化（v1 固有缺陷）。彻底消除需全量迁移，当前选择是「新数据严格、老数据宽松」。
- **T11 让以前静默的配置错误变成显式失败**：如果某个调用一直传了解析不出来的 `ref_nodes`（旧的静默跳过），升级后会直接报 `ref-unresolved`。这是有意的，但上线时可能集中暴露一批历史问题。

---

## 7 T13 决策点：门与批准要不要覆盖 entity 卡（待拍板）

> **已拍板（2026-12-01）**：D1 认产物；D2 契约门 + 审计。落地情况见 §7.3。

现状：

- 资产批准账本（`project.approvals.assets`）只认 `kind=image` 的节点（`assetKindOf` 在 `lib/index.js` 里以 kind 判定）；entity 卡 + `media` 字段的产物**不进账本**。
- 画布「生成」按钮走 `tool.execute`，**不经过** `tools/pre-execute`；agent 调用则经过。同一操作两条门控路径。
- 图片/视频人工审查门（`imageReview` / `videoReview`）也只按媒体节点判定；`attach_to` 写进卡片的图不触发。

两条需要拍板的决策：

### D1：批准账本认「卡」还是认「产物」？

| 方案 | 做法 | 代价 | 评价 |
|---|---|---|---|
| A 认卡 | entity 卡整体纳入 `approvals.assets`，按 `entityId` 记账 | 要改账本结构、UI 勾选、失效规则；一张卡多种媒体时「批准的是什么」说不清 | 语义模糊，不建议 |
| B 不认 | 继续只认 image 节点，entity 卡完全靠工具前的门 | 最简单，但人审环节缺失——卡片图可以不经批准就进下游 | 不解决问题 |
| **C 认产物（推荐）** | `attach_to` 写回时，为这份媒体生成一条**隐藏的媒体记录**（`params.auxiliary` + `assetKind`），由它进账本；卡片字段只是引用 | 需要给 attach 增加「记账」步骤，UI 要能在卡上显示批准状态 | 与「一产物一 owner」一致，账本对象是产物而不是视图 |

### D2：人点「生成」按钮要不要过门？

| 方案 | 做法 | 代价 | 评价 |
|---|---|---|---|
| A 全过 | 按钮也走 `tools/pre-execute` | 会挡住「先抽卡看看」的快速迭代；用户点一下就被拒会很困惑 | 体验差 |
| B 不过（现状） | 只在 agent 侧过门 | UI 与 agent 门控不一致，审计也看不到谁触发的生成 | 现状问题 |
| **C 契约门 + 审计（推荐）** | 按钮跑**契约门**（参数/尺寸/容量/引用可解析），跳过流程门（批准/自检），并写一条 `audit: ui-generate` | 需要把 `configIssuesFor` 等契约检查抽成「可按调用方选择」的入口 | 既防烧 GPU，又保留快速迭代 |

### 落地顺序（拍板后）

1. D2-C：把契约检查抽成 `checkGenerationRequest(kind)`，`/generate` 与 `tool` 共用；补 audit 记录。
2. D1-C：`attach_to` 成功后写一条隐藏媒体记录（含 `assetKind`、来源、seed），账本按它记；卡片显示「已批准 / 待批准」。
3. 回归：UI 点击契约门拒非法参数、批准失效能传到卡片引用、agent 与 UI 的审计可区分。

### 7.3 落地结果

| 决策 | 实现 | 回归 |
|---|---|---|
| D1 认产物 | `attach_to` 写回时创建/更新**隐藏产物记录**（`media-<card>-<field>`，`image` + `auxiliary` + `assetKind` + owner 指针），卡片记 `params.mediaRecords`；重出同一字段原地更新并作废该记录批准；`canvas_approve(target='assets', nodeIds=[卡片])` 自动展开成产物记录；`unapprovedCards` 把「有未批准产物记录」的卡片计为待批准 | `scripts/smoke-canvas-owner-approval.mjs`（18） |
| D2 契约门 + 审计 | UI「抽卡」仍走生成工具的 runRender（**契约检查本来就在这一层**：形状/容量/参考解析），跳过流程门（批准/自检/审查）；每次 UI 生成写 `project.audit` 的 `ui-generate` 记录（含 op / tier / targetField），可与 agent 调用区分 | `scripts/smoke-canvas-generate-route.mjs`（9）+ owner-approval 第 5 组 |
| 浏览器走查 | 真 Chrome：批量编辑 → 冲突对话框 → 选「用画布值覆盖」**只强制一个字段**、其余非强制保存；卡片「抽卡」→ 列表刷新后缩略图显示生成结果 | `scripts/preview-writeback-flows.mjs`（8 项） |

**仍需注意**：

- UI 生成**不经过** `tools/pre-execute` 的流程门（这是 D2 的选择），所以「人点按钮」绕过了批准/自检；审计能追溯但拦不住。
- 产物记录是隐藏节点，`canvas_list_nodes` 默认看不到；要用 `canvas_approve` 显式传卡片或记录 id。
- 老项目里由旧 UI 生成、没有产物记录的卡片图，仍不进账本（第一次用 `attach_to` 重出后才会建记录）。

---

## 8 执行总览（2026-12-01）

| 项 | 状态 | 回归 |
|---|---|---|
| T1 `canvas_pull` 两阶段提交 | ✅ | smoke-canvas-pull-atomic（10） |
| T2 UI 只强制选中字段 | ✅ | 代码审查 + 语法检查（浏览器待走查） |
| T3 整块 data 回写基线 CAS | ✅ | smoke-canvas-viewbase（14） |
| T4 指纹类型安全（hash v2 + 兼容） | ✅ | smoke-canvas-hash-types（20） |
| T5a 渲染提交合并 | ✅ | smoke-canvas-concurrent-commit（12） |
| T5b 后处理提交合并 | ✅ | concat/upscale/interpolate/regenerate/crop/extract 既有 smoke |
| T6 / T6b entityId 与 expectedId（六 skill） | ✅ | smoke-canvas-entity-id（11）/ entity-id-rollout（23） |
| T7 数据集重绑保护 | ✅ | smoke-canvas-dataset-rebind（8） |
| T8a `canvas_apply` 冲突整批不写 | ✅ | smoke-canvas-apply-atomic（9） |
| T8b 孤儿报告 + dryRun 纯化 | ✅ | smoke-canvas-orphans-dryrun（12） |
| T9 plan 媒体节点 | ✅ | smoke-canvas-media-node（8） |
| T10a `attach_to` + 毁卡防护 | ✅ | smoke-canvas-attach-to（16） |
| T10b UI 生成按钮共用写回 | ✅ | smoke-canvas-generate-route（8） |
| T11 参考图解析 + 失败即报错 | ✅ | smoke-canvas-ref-resolve（10） |
| T12 失效按 builtAt | ✅ | smoke-canvas-stale-builtat（6） |
| T13 门/批准覆盖 entity | ⏳ 待拍板 | 见 §7 的 D1/D2 |
| T13 门/批准覆盖 entity（D1 认产物 · D2 契约门+审计） | ✅ 已拍板并落地 | smoke-canvas-owner-approval（18）/ smoke-canvas-generate-route（9）/ preview-writeback-flows（8） |

**整体回归**：`npm run smoke` 全量通过（EXIT=0，无 `✗`；含 6 个 skill 自测 249 / 429 / 151 / 228 / 159 / 384）。

**未覆盖**：

- 真实 ComfyUI 长任务 / 并发写者压测
- 浏览器端交互（冲突对话框、生成按钮、站位拖动）
- T13 的两个产品决策
