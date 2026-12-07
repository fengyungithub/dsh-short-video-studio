# DSH 短剧工作室：画布 / 依赖图 / 批准门的架构客观分析

> 只读分析。证据格式 `path:line`。所有行号对应当前工作树。

## 0. 结论摘要

- 持久状态有 **2 个库 + 1 个媒体层**：`project.json`、若干 dataset JSON、`canvas/<sid>/` 媒体文件。另有 3 个派生/证据面（配置卡节点、`approvals`+`askLedger`、依赖图）。
- 「JSON 是真相、画布是投影」只对 **声明了 `source` 且字段 `editable`** 的节点成立；其余节点的画布就是真相。权威是**逐路径、逐字段**的，不是全局规则（`lib/canvas-plan.js:239-240`）。
- 双向同步有 **5 条写回通道、4 种基线表示**，其中只有 3 条做冲突检测。静默丢改动至少 10 条路径。
- 依赖图是**纯内存派生**，边来自 9 个硬编码 params 键（`lib/graph.js:20-35`）；失效判定用**时间戳**，但时间戳在画布编辑时会被删掉（`lib/index.js:12231-12244`）。
- 「上游变→下游失效→建议重生成」这条链在**变更感知、边覆盖、触发器、执行器、审批联动**五处断开；且随包 8 个 skill 全部把 `approval/shot/config/plan/production` 声明为 `false`（`skills/*/gates.json`），整套批准门在官方流程里默认不运行。

---

## 1. 真相源、权威与数据流

### 1.1 持久层

| # | 存储 | 内容 | 权威范围 |
|---|---|---|---|
| S1 | `<ws>/canvas/<sid>/project.json` | `nodes[]`、`settings`、`approvals`、`askLedger`、`datasets{}`、`audit[]` | 画布布局/分组/状态/媒体、配置、审批 |
| S2 | 各 skill 的 dataset JSON（`staging.json` / `storyboard.json` / `art.json` / `asset.json`…） | 业务字段 | `source` + `editable` 声明的字段 |
| S3 | `canvas/<sid>/` 媒体文件 | 图片/视频/音频字节 | 产物本体；节点只存路径 |

证据：`lib/index.js:811-819`（emptyProject 结构）、`lib/index.js:811-833`、`lib/dataset.js:160-205`（datasets 注册表与写回）。

### 1.2 派生 / 证据面

| 面 | 形态 | 是否可重建 |
|---|---|---|
| 配置卡节点 | `settings` 的投影；`loadProject` 每次读都重算正文，并把整份 settings 再抄进 `params.config` | 可（`lib/index.js:905-911`） |
| `approvals` | 由 `askLedger` + 产物哈希推导后**落盘保存** | 半可（需要 ask 账本） |
| 依赖图 | `analyzeProject` 纯函数，任何地方都不落盘 | 完全可（`lib/graph.js:197-231`） |
| `askLedger` | `tools/post-execute` 写入的问答记录，是审批的「人答过」唯一证据 | 不可重建（`lib/index.js:13666-13668`） |

配置因此有 **3 份副本**：`settings`、配置卡正文、配置卡 `params.config`（`lib/index.js:910`）。

### 1.3 数据流

```
skill scripts (plan.mjs)                    UI (studio)
        │ canvas-plan.json                        │
        ▼                                         │
   canvas_apply ──读/注册──► S2 dataset JSON ◄─────┤ /canvas/node/<id>/fields   (字段 CAS)
        │                        ▲                │ /canvas/node               (整块 data)
        │ base/viewBase          │                │ /canvas/writeback-node     (单 prompt)
        ▼                        │                │ /canvas/export-dataset     (整段替换)
   S1 project.json ◄─────────────┘                │ /canvas/node/<id>/cut-image(无基线)
        │  ▲                                      │
        │  └── commitRenderProject（只合并 owned 节点）
        │
        ├──► analyzeProject（内存，调用 4 次：concat / approve / canvas_get / canvas_graph）
        ├──► approvals ◄── canvas_approve ◄── askLedger ◄── tools/post-execute
        └──► settings ──► config card 节点（读取时重算）
```

`canvas_pull(apply:true)` 是另一条 S1→S2 的批量通道（`lib/index.js:9620-9690`）。

**权威判定没有单一规则**：`buildNodeSpec` 说「JSON 是真相」（`lib/canvas-plan.js:239`），`mergePlanValues` 说「dirty 的画布值优先」（`lib/canvas-plan.js:329-334`），`view.writeback` 说「画布 data 整体覆盖 JSON」（`lib/index.js:12266-12283`），`cut-image` 说「画布帧指针覆盖 JSON」（`lib/index.js:11854-11869`）。

---

## 2. 双向同步：机制、基线、冲突

### 2.1 五条写回通道

| 通道 | 入口 | 基线 | 冲突检测 | 备注 |
|---|---|---|---|---|
| A 字段级 CAS | `POST /canvas/node/<id>/fields` | `params.base[key].hash` | 有（409） | `lib/index.js:12340-12405` |
| B 整块 CAS | `POST /canvas/node`（entity + `view.writeback`） | `params.viewBase[key]` | 有（409） | `lib/index.js:12257-12288` |
| C 单字段自动回写 | `POST /canvas/node`（非 entity） | 无 | **无** | `lib/index.js:12289-12327` |
| D 单 prompt 回写 | `POST /canvas/writeback-node` | 无 | **无** | `lib/index.js:12121-12158` |
| E 整段替换 | `POST /canvas/export-dataset` | 无 | **无** | `lib/index.js:12161-12200` |
| F 批量拉回 | `canvas_pull(apply:true)` | `params.base[key].hash` | 有（两阶段） | `lib/index.js:9620-9690` |
| G 帧指针同步 | `syncKeyframePointer` | 无 | **无** | `lib/index.js:11854-11869` |

### 2.2 四种「基线」表示

1. `params.base[key] = {hash: sha256:v2, rev}` —— 字段级（`lib/canvas-plan.js:243-245`）
2. `params.viewBase[key] = hash` —— 整块级（`lib/canvas-writeback.js:29-38`）
3. `params.source.baseHash` —— **从未被写入**，只在 `dirtyFieldsOf` 里读（`lib/dataset.js:239`）；因此 `collectCanvasEdits / applyEditsToJson / detectConflicts`（`lib/dataset.js:251-334`）全是死代码，`index.js:43` 还导入着未使用
4. `params.source.baseRev` —— 只写不读（`lib/index.js:9684`）

### 2.3 静默丢改动的具体路径

1. **画布改文本正文不回写**：studio 只发 `{id, content}`（`studio/app.js:1194`）；服务端却优先取**旧的** `params.values[field]` 而不是新 content（`lib/index.js:12293`），于是「没变」→ 清 dirty → 存节点。下次 `canvas_apply` 用 JSON 旧值覆盖（`lib/canvas-plan.js:329-331`）。
2. **`canvas_put` 写的 values 无基线**：`putNodeInProject` 只写 `source/values`，不写 `base`（`lib/index.js:4526-4538`；调用处 `9180-9187`）。下次 apply 时 `oldHash` 为空 → 直接用 planVal 覆盖（`lib/canvas-plan.js:329`）。
3. **apply 清掉 `canvas_put` 声明的边**：apply 先传 `dependsOn: []`（`lib/index.js:9486`），第二遍只按 plan 重写（`9550`）；plan 没写依赖 → 边消失。
4. **`viewBase` 永不回填**：幂等比较的 `view()` 不含 `viewBase`（`lib/index.js:9453-9465`），`unchanged` 在写 `viewBase`（`9510`）之前就 `continue`（`9468`）。老节点重投影再多次也没有基线。
5. **`cut-image` 污染基线**：写 JSON 后不刷新 `viewBase`（`lib/index.js:11854-11869`），下一次拖站位会用旧基线判冲突 → 误报 409（`lib/canvas-writeback.js:44-58`）。
6. **`/canvas/node` 整体替换 params**：`params: body.params ?? prev.params`（`lib/index.js:12238`）。任何少发 `source/base/dirty` 的客户端都会静默丢掉同步锚点。
7. **`/canvas/node` 删掉 `updatedAt`**：新节点字面量没有该字段（`lib/index.js:12231-12244`）。改一次标题/正文，节点的 `updatedAt` 就变 `undefined`，下游失效判定随之失效（`lib/graph.js:178`）。
8. **自动回写失败只 warn**：异常被吞掉，节点照样 `saveProject`（`lib/index.js:12324-12327`）。
9. **dataset 读改写无锁、无 CAS**：`readDataset → setPath → writeDataset` 之间没有锁（`lib/dataset.js:173-205`）；`writeLocks` 只保护 `project.json`（`lib/index.js:920`）。两个并发写回 = 丢一个。
10. **apply 的"整批未写入"不包含文件**：`stageMedia/stageReport` 在冲突检查之前就把文件拷进 `canvas/<sid>/`（`lib/index.js:9331`、`9390` vs 冲突返回 `9524`），画布确实没改，文件已落地。

结论：**基线不自洽**。同一个「上次同步点」有 4 种可选表示，其中 1 种从未写入、1 种只写不读；7 条写回通道里有 4 条完全不校验。

---

## 3. 依赖图与失效

### 3.1 边从哪来

- 只有 `node.params` 的 9 个键（`lib/graph.js:20-35`）：`dependsOn / ref_nodes / ref_owners / ref_video_nodes / first_frame_node / last_frame_node / audio_ref_nodes / prompt_node / continuity_from / sources`。
- `deriveEdges` 对每个键做「id 存在才连边」，否则静默丢弃（`lib/graph.js:62-66`）。
- **两套 `depends_on` 方言**：`canvas_put` 要求节点 id 原样写入（`lib/index.js:4526`、文档 `9012`）；`canvas_apply` 期望 title / entityId / key 并在第二遍解析（`lib/index.js:9542-9549`）；skill 的 plan 发的正是标题（`skills/novel-storyboard/scripts/plan.mjs:168`、`skills/novel-staging/scripts/plan.mjs:208`）。任何一条对不上，边就没了，且没有 warning。
- 同一逻辑还有第三份实现：`edgesOfDependsOn`（`lib/canvas-api.js:154-166`），无人调用。

### 3.2 判定形态

- **纯函数、不落盘**：`analyzeProject` 只读 `project`（`lib/graph.js:197-231`）。设计上「上游改回原值即自动恢复」写在注释里（`lib/graph.js:27-31`），但实现是时间戳比较（`lib/graph.js:172-183`），做不到。

### 3.3 不可靠的判定（含反例）

| 反例 | 代码位置 | 后果 |
|---|---|---|
| 角色卡 / 场景卡是 `entity`，不在 `CONTENT_KINDS` | `lib/graph.js:101`、`172` | 换一张角色图 → 引用它的分镜/视频**不失效** |
| 画布编辑删除 `updatedAt` | `lib/index.js:12231-12244` → `lib/graph.js:178` | 改过标题的上游永远不再触发 `upstream-replaced` |
| 版本切回原图仍判失效 | `lib/index.js:12688-12691` | 与「内容不变就恢复 ready」的设计承诺相反 |
| `configRev` 只写在 text 与媒体节点 | `lib/index.js:858`、`5118` | `canvas_apply` 产出的 entity 卡配置变更后不失效 |
| 同名不同义：`node.params.configRev = settings.rev`，`approvals.configRev = settings.breakingRev` | `lib/index.js:5118` vs `8152-8153` | 「configRev 比大小」在两个子系统里含义不同 |
| 图用 `configHistory` 台账，配置门用 `rev < breakingRev` | `lib/graph.js:126-142` vs `lib/index.js:7956-7960` | 同一问题两套判据，可给出不同答案 |
| 上游是 text（`prompt_node`）永不触发 | `lib/graph.js:172` | 改共享提示词库 → 已生成视频不变 stale |
| 环内被截断的结果被 memo 化 | `lib/graph.js:158-167`、`214` | 环上的节点可能拿到不完整的 reasons |
| 每条边做一次线性查找 | `lib/graph.js:145-147` | O(V·E)，大画布上每次工具调用都要重算（4 个调用点各算一次：`5402`、`10628`、`9771`、`11538`） |

此外：`ref_nodes` 里的资产库引用（`character:fox`、`voice:`、裸文件路径）**不产生任何边**（`lib/graph.js:62-66`），所以更换资产库里的角色参考图，整张图无感。

---

## 4. 「上游变了 → 下游失效 → 建议重生成」缺哪几段

| 段 | 现状 | 缺口 |
|---|---|---|
| ① 变更感知 | 只看 `image/video` 的 `updatedAt`（`lib/graph.js:172-178`） | entity 字段、媒体字段、dataset JSON 重写都不产生信号（`lib/canvas-media.js:78-106`、`lib/index.js:12388-12400`）。图根本不读 dataset |
| ② 边覆盖 | 9 个硬编码 ref 键 | 语义参考不入图：`cut-image` 解析出角色/场景/道具后直接生成，不写 `dependsOn`（`lib/index.js:12828-12846`），`ensureImageNode` 也没有依赖参数（`lib/canvas-media.js:146-176`） |
| ③ 触发器 | 只有 4 个工具调用点（`5402/10628/9771/11538`） | 没有写钩子、没有画布 UI、没有会话提示；studio 对 stale 零渲染（`studio/app.js` 中无 `stale` 命中） |
| ④ 建议内容 | `canvas_graph` 只回 `status/reason`（`lib/index.js:11500-11560`） | 没有「重生成这批节点」的可执行计划/工具；`skills/*/SKILL.md` 里 `canvas_graph` 出现 0 次 |
| ⑤ 执行器 | `video_regenerate` 一次一个节点（`lib/index.js:10881`） | 无批量 stale 重生成；只能靠模型自己循环 |
| ⑥ 审批联动 | `approvalIsCurrent('clips')` 只查 `nodeIds + proof`（`lib/index.js:8384-8386`） | 节点 stale 后旧批准仍「当前」；版本切到另一 take 也不作废批准（`lib/index.js:12688-12692`） |
| ⑦ 一致性出口 | concat 拦 stale（`lib/index.js:5402-5416`）、approve 拦 stale（`10628-10646`） | 两处各写一遍判定；其余出口（导出、送达）不看 |

一句话：图**能回答"现在哪些过期"**，但**没有人负责"什么时候问"和"问完之后做什么"**。

---

## 5. 结构性问题

### 5.1 复杂度热点

- `lib/index.js` **13,979 行**：配置系统、10 个 pre-execute 监听器、8 道门、审批账本、30 个工具、44 个 HTTP 路由、渲染管线、归档搬迁全在一个文件。
- `makeTools()` 一个函数 **3,063 行**（`lib/index.js:8640-11703`），30 个工具定义平铺。
- `makeRoutes()` **1,280 行**（`lib/index.js:11905-13185`），路由分支靠 `if (action === …)` 顺序匹配。
- `apply()` 装配 **10 个全局 pre-execute 监听器**（`lib/index.js:13642-13665`），每次工具调用每个监听器各 `loadProject` 一次。

### 5.2 重复真相 / 重复实现

- `canvas_get` 与 `canvas_graph` 是同一实现的两份（`lib/index.js:9726-9800` vs `11479-11570`，都调 `analyzeProject`）。
- 三种「边」定义（`lib/graph.js:20`、`lib/canvas-api.js:154`、`lib/index.js:9542`）。
- 三种「配置是否变了」定义（`lib/graph.js:126`、`lib/index.js:7956`、`lib/index.js:8152`）。
- 四个「基线」表示（见 §2.2），其中一个死的。
- 五个「写回 JSON」入口，各写各的冲突规则（见 §2.1）。

### 5.3 没有事务的地方

- `project.json` 与 dataset JSON 是两次独立原子写（`lib/index.js:920-947`、`lib/dataset.js:190-205`）。`/fields` 先写 dataset 再存 project（`lib/index.js:12397-12402`）；后者失败 → JSON 变了、画布没变，无补偿。
- 只有渲染路径有合并提交 `commitRenderProject`（`lib/index.js:958-1005`，8 个调用点）；其余 ~20 处路由是「读整份 → 改 → 写整份」（`lib/index.js:12154-12939`），没有 `expectedRev`。唯一带乐观锁的是配置（`lib/index.js:1884-1890`、`12105`）。两个标签页 + 一个 30s 渲染 = 必然覆盖。
- `canvas_apply` 的「整批不写」只覆盖节点，不覆盖已落地的媒体/报告文件（§2.3 #10）。

### 5.4 耦合与失效模式

- 所有门 `catch { return next() }`（`lib/index.js:6725/6774/6856/6976/7486/7601/7806/7863/8031/8630`）——**fail-open**：任何异常、字段改名、磁盘抖动都静默放行。
- `loadProject` 解析失败直接返回空项目（`lib/index.js:914-915`）：project.json 一旦损坏，所有门看到「空画布」而放行，下一次写盘把损坏文件覆盖成空项目。
- 逃生阀是进程环境变量（`DSH_SVS_APPROVAL_GATE=off`、`DSH_SVS_CONFIG_GATE=off`，`lib/index.js:8597`、`7980`），不是项目状态，无法审计。
- 门的实际开关由 skill 声明决定，而随包 **8/8 个 `gates.json` 把 `approval/shot/config/plan/production` 全设为 `false`**（`skills/character-refs/gates.json:10-23` 等），合并语义是「任一开就开」（`lib/index.js:1210-1214`）。因此官方管线里只剩 `h3` 契约门；GUIDANCE 里「不 canvas_approve 就会被 deny」的说法与默认行为相反（`lib/index.js:10504` vs `skills/*/gates.json`）。
- 评审门的排除条件写错字段名：`!n.params?.aux`（`lib/index.js:7783`），实际标记是 `params.auxiliary`（`lib/canvas-media.js:113`、`lib/index.js:1029`）。辅助产物会被当成待审图片堵住生成。

---

## 6. 最值得做的 3 个较大架构改动

### 改动 1：用「输入指纹」替换时间戳与 ref 键枚举（provenance 化）

每个产物节点落一份不可变的 `provenance = { recipeHash, configHash, inputs: [{role, refId, contentSha}] }`，其中 `contentSha` 是**消费时刻上游内容的指纹**（媒体文件哈希 / 字段值 v2 哈希）。失效 = 对每个 input 重算 `contentSha` 并比较；图表退化成 O(E)，不需要递归、不需要 `configHistory`、不需要 9 个硬编码键。

**为什么现在这套撑不住**：`updatedAt` 会被一次画布编辑删掉（`lib/index.js:12231-12244`）；版本切回同一内容仍报 stale（`12688-12691`）；entity 字段与 dataset 重写根本不产生时间戳信号（`lib/canvas-media.js:78-106`）。时间戳无法表达「我消费的是哪一版内容」，这是判定不可靠的根因。

### 改动 2：单向化 + 操作日志，消灭「四基线五通道」

选定 dataset JSON 为业务唯一真相；画布不再持有 `values` 作为可写副本，而是持有一份**字段级 op-log / LWW 寄存器**（`{field, value, observedRev}`），提交时与 dataset 的 `rev` 做一次合并，成功即丢弃 op。基线不再是哈希字段，而是「提交时观察到的 dataset rev + 节点 rev」。所有入口（fields / block / export / cut-image / pull）收敛成同一个 `commit(op)`。

**为什么现在这套撑不住**：5 条通道里 4 条无冲突检测（`lib/index.js:12121/12161/12289/11854`），4 种基线互不同步（§2.2），`viewBase` 永不回填（`9453-9468`），并发写 dataset 无锁（`lib/dataset.js:190`）。每加一个写入口就要重新实现一遍冲突规则，已经实现错了 4 次。

### 改动 3：kernel 化拆分 + 声明式门引擎（fail-closed）

把 `index.js` 拆成 `store`（唯一的 project/dataset 事务 API，带 per-node rev）、`graph`（纯）、`render`（已由 manifest 驱动，保持）、`gates`（门是数据 + 一个执行器，而不是 10 个监听器）、`http`（薄壳）。门执行器默认 **fail-closed**：判定异常 → deny + 提示，而不是放行；显式关闭必须写进项目状态（可审计），不能靠环境变量。

**为什么现在这套撑不住**：13,979 行单文件、`makeTools` 3,063 行（`8640-11703`）、10 个监听器各自 `loadProject`（`13642-13665`）、全部 `catch → next()`（`8031` 等）、损坏文件退化成空项目（`914`）、30 个工具里 `canvas_get`/`canvas_graph` 已是重复实现（`9726`/`11479`）。门的行为无法被单测覆盖，只能靠 60+ 个 smoke 脚本逐个盯着；而 skill 一句 `"approval": {"on": false}` 就能让整层失效，没有任何告警。
