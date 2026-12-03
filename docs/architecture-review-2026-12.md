# 架构审查（2026-12）：10 倍增长后的结构性缺口

> 用途：回答「现在的架构形状还能不能继续长」。本文只谈**架构层**——模块边界、真相来源、信任边界、状态一致性、可测试性；单个 bug 只在能证明架构缺陷时才出现。
> 与 [`architecture-review.md`](architecture-review.md)（2026-10-08，`index.js` 1,905 行时的审查）互补：那一份的 9 条结论本文逐条复检，见 §4。
> 与 [`open-issues.md`](open-issues.md) 的分工：本文给结构性判断与最小动作，具体条目修复仍登记在 open-issues。

**审查对象**：工作区 `HEAD` + 未提交改动（审查时：33 个已修改文件 + 2 个未跟踪文件，`+888 −634` 行），`lib/` 23,273 行，`lib/index.js` 13,979 行。本文档自身是审查产物，不计入上述改动。
**审查日期**：2026-12-03。
**方法**：四路并行只读审查（工具契约与门 / 媒体与后处理 / 画布数据层与前端契约 / 架构专项），再对每条高severity结论做**独立复核**；能离线跑的检查全部实跑（见 §7）。

**证据等级**（全文遵守）：
- `实测`：我亲自跑过命令或读过被引用的那段代码并核对行号。
- `读码`：读了代码但未运行；结论依赖静态推理。
- `待复核`：来自单一路径的判断，方向合理但未逐条复现——不要据此直接改代码，先复现。

---

## 1. 结论先行

1. **最结实的一层没变**：`capability` + manifest 契约（81 份 `workflows/*.json`）+ 尺寸/帧数推导纯函数。仍然是"加模型只加一份 JSON"的**真**扩展点，不要动。
2. **最脆弱的是策略层与真相层**：12 道门只装在一条入口上；出厂默认只开 2 道；而散文层（`GUIDANCE`/工具描述）用**无条件**语气承诺"会被 deny"。契约文本与运行态已不一致。
3. **已越过"拆不动"临界点**：`index.js` 10 个月涨 7.3 倍。最大的两块 `makeTools`（3,100 行 / 30 个工具）与 `makeRoutes`（1,317 行）合计占 31%，且**没有任何可单独调用测试的缝**。这个缺口已经用真实代价兑现——`image_crop` 现在 100% 不可用（§5）。

---

## 2. 架构现状

### 2.1 构成

| 维度 | 事实 |
|---|---|
| 宿主半 | `lib/index.js`(13,979) + 24 个同目录模块（共 23,273 行） |
| 浏览器半 | `lib/client.js`(1,959) + `studio/`（`index.html`/`app.js`/`app.css`/`markdown.js`，无构建） |
| 数据面 | 81 份 `workflows/*.json`（manifest 清单）+ `schemas/` |
| 流程面 | `skills/` 10 个 skill（8 份 `gates.json`） |
| 测试面 | `scripts/` 179 个顶层 `.mjs`（262 个文件总计）：37 个需活 ComfyUI、83 个 `smoke-*`、14 个带 `--selftest` |

### 2.2 一次生成的链路

```
工具 / HTTP 路由
  → runRender(index.js:4621)
      解析档位（项目属性，非入参） → resolveTieredManifest → computeManifestSize
    → 上传参考图 → buildGraphFromManifest
    → ComfyUI comfySubmit / comfyWait / comfyDownload
    → persistMedia（落 canvas/<sid>/）
    → commitRenderProject(index.js:958，快照比对合并)
    → 写画布节点
```

### 2.3 状态分布（关键：跨 5 个存储，无事务）

| 层 | 存储 | 谁写 |
|---|---|---|
| 画布 | `canvas/<sid>/project.json`（settings/nodes/approvals/askLedger/audit/datasets） | 所有工具 + HTTP 路由 + post-execute 账本 |
| 媒体 | `canvas/<sid>/*.{png,mp4,wav,html}` | `persistMedia` |
| 资产库 | `.dsh-assets/library.json` | `asset_ingest` / 用户点入库 |
| 插件配置 | `~/.dsh/dsh-short-video-studio.json`、`~/.dsh/dsh-short-video-studio/workflows/` | `/config`、`/workflows`（tokenless，见 §3.4） |
| 系列制片 | `series/production-state.json` | 制片门读取 |
| skill 自有 | `asset.json`、`storyboard.json`、`outline.json`… | 各 skill 脚本 |
| 服务端 | ComfyUI latent 文件 | 续接（`continuity_from`）的真凭据 |
| 内存（进程级） | `writeLocks`、归档定时器、**7 个 deny 计数器 Map**、`_nodeProbe`、随机 token | 各监听器 |

### 2.4 `index.js` 职责剖面（按文件内分区注释，`实测`）

| 区间 | 职责 |
|---|---|
| 75 | 配置（env > 配置文件 > 默认） |
| 362 | ComfyUI 客户端 |
| 531 | legacy 工作流模板构造（无生产调用点，见 §4 #2） |
| 801 | 画布存储（`loadProject`/`saveProject`/`commitRenderProject`） |
| 1092 | settings + 门基线 + 门统一解析层 |
| 1334 | skill 门声明（`gates.json`）读取与采纳 |
| 1732 | 门的人读定义（`GATE_CATALOG`，配置卡与 ⚙ 面板同源） |
| 2086 | workspace/session 解析 + 归档搬迁 |
| 2426 | 手动资产导入 |
| 2776 | 通用渲染（capability → manifest → 编译图） |
| 3108 / 3414 | 图片尺寸轴 + 档位解析层（约 1,100 行） |
| 4241 | 分档提示词库（约 1,300 行） |
| 5565–6416 | 图片裁切 / 视频超分 / 视频重生成 / 视频补帧 |
| 6417 | pre-ask 自动送达（飞书） |
| 6615 | 人工问询账本（post-execute） |
| 6671–8037 | **门**：H3 / 制片 / 镜头表 / 地理 / 逐镜自检 / 媒体审查 / 配置 |
| 8038 | 创作批准账本 + 批准门（约 600 行） |
| 8637 | **makeTools：30 个工具**（3,100 行） |
| 11720 | **makeRoutes：HTTP 路由**（1,317 行） |
| 13230 | `GUIDANCE` 散文（83 行 / 16.6k 字符 / 7 个 `##` 小节，进 systemPrompt） |
| 13315 | `apply()` 装配 |

**≈18 类职责集中在一个文件**，其中 `makeTools` + `makeRoutes` = 4,417 行（31%）。

---

## 3. 结构性缺口

### 3.1 [P0] 缺一个「策略层」：12 道门只装在一条入口上

**事实**（`读码`）：10 个门挂在 `tools/pre-execute`（`lib/index.js:13642-13673`）。HTTP 生成显式绕开：

```js
// lib/index.js:13113
// HTTP 入口不走 tools/pre-execute：用同一份 configIssuesFor 规则兜底。
const gateIssues = configIssuesFor(await loadProject(root, sessionId), 'image', body)
if (gateIssues.length) throw HttpError(403, '配置门未通过：' + gateIssues.join('；'))
```

视频同理（`13127`）。画布「抽卡」更直接——`tool.execute(...)`（`12434`），连 `configIssuesFor` 都没有。

⇒ **approval / shot / shotTable / h3 / production / review 六道门只对 agent 生效，对用户点按钮不生效。**

**为什么是架构问题**：门的判定逻辑住在监听器闭包里，没有可复用的 `evaluate()`。每加一道门必须在 2–3 个入口各接一次线；漏一处 = 门静默不覆盖，且**没有任何地方能断言"新门对所有入口生效"**。

**最小动作**：把判定从监听器剥离成 `evaluate(ctx, project, args) -> issues[]`；监听器 / HTTP / UI 三处共调一个 `runGates()`。

### 3.2 [P0] 契约文本按「恒定强制」写，运行态默认 10/12 关闭

**事实**（`实测`）：

```js
// lib/index.js:1150
const CONTRACT_GATES = { h3: true, capacity: true }
const FLOW_GATES = ['plan', 'shot', 'config', 'approval', 'production', 'geography', 'space']
```

12 个门 id（`1186`），默认只开 `h3` + `capacity`。而**仓库自带的 8 份 `gates.json` 全部**把 `plan/shot/config/approval/production` 声明为 `false`（`skills/*/gates.json` 实测逐份确认）。

同时，`GUIDANCE` 与工具描述写的是无条件承诺：

> `lib/index.js:13256`：「未调用时：生成新卡、写七列镜头表、生成 Sxx 视频、video_concat 都会被 pre-execute 门 deny。」

**定性**：skill 侧的 `reason` 是诚实的（novel-* 管线自带 18 道分镜质量门，产物不是七列镜头表，不该被另一套标准否决）。**问题不在默认值，在于契约文本没有"按当前生效门集陈述"的机制**——agent 读到的是保证，运行时得到的是放行。

**最小动作**：systemPrompt 那句改成由 `resolveGatePlan()` 生成当前生效门集摘要；或在 `gatesConfirmed=true` 后注入一行"本项目当前生效：…"。

### 3.3 [P0] 无测试缝：4,417 行最大两块不可单测

**事实**（`实测`）：`makeTools` 3,100 行 / 30 个工具，每个各自手写 try/catch（`ok: false` 在 `index.js` 出现 **90 次**），全仓无 `defineTool` 统一包装；`makeRoutes` 1,317 行。两者都直接闭包引用模块级状态（`writeLocks`、deny Map、`runtime.token`），**无法单独 import**。`_internals`（`13747+`）已膨胀到导出 **约 210 个内部符号**，实质是第二套公开 API。

**为什么是架构问题**：这不是"文件大"。是**没有可替换的缝**——纯函数之外的一切只能靠"真跑 ComfyUI"验证，而 CI 不跑 e2e（§3.8）。§5 给出了这个缺口的实测代价。

**最小动作**：先做**纯搬迁**——`makeTools` → `lib/tools.js`、`makeRoutes` → `lib/routes.js`，只传 `ctx/runtime`，不改一行逻辑。

### 3.4 [P0] `sessionId` 无校验 → 越界写（安全）

**事实**（`实测`）：

```js
// lib/index.js:804
function projectDir(root, sessionId) { return join(root, CANVAS_DIR, sessionId) }

// lib/index.js:2093 resolveSessionRoot
const sid = sessionId || exec?.agent?.id
```

全仓找不到对 `sid` 的白名单或 `inside()` 校验（`grep 'sanitizeSession|SAFE_SID'` 为空）。而每个工具都接受 `args.sessionId`。

**影响**：`sessionId="../../.."` 会把 `project.json`、媒体文件、导出 html 写到工作区外（`mkdir { recursive: true }` 还会建目录）。LLM 可被文档/网页内容注入驱动，不是纯理论风险——同一进程里 `handleMedia` 的读侧有 `realpath` + `inside` 三重校验（`13167`），**写侧完全没有**，这是不对称的。

**最小动作**：`resolveSessionRoot` 入口校验 `/^[A-Za-z0-9._-]+$/` 且拒 `..`；`projectDir` 内加 `inside()` 断言。

### 3.5 [P1] 状态层没有事务边界

**事实**（`实测`）：`await loadProject()` **71 处**，无缓存。`saveProject`（`921`）只把"写"排队（tmp + rename 原子），**不覆盖 load→mutate 区间**，也没有 CAS：

```js
// lib/index.js:921
async function saveProject(root, sessionId, project) {
  const key = root + ':' + sessionId
  // ...只串行化 rename，不串行化调用方各自的 load→mutate
}
```

`commitRenderProject`（`958`）的快照比对**只救了"渲染结束"这一个热路径**；其余 58 处 read-modify-write 仍是裸 last-writer-wins。10 个门每次工具调用各独立读一遍盘。

**具体后果**（`读码`）：并发 `canvas_approve(assets)` 与 `canvas_approve(clips)` 后者覆盖前者；续接序号同理——`allocateChainIndex`（`566`）读 `settings.chainNext`，直到 `4973` 才写回，中间没有预留，两条镜头并行渲染会拿到同一序号 → 续接链串号；`writeDataset` 的 rev 自增同样无锁。

**最小动作**：`saveProject({ expectRev })` 乐观并发（配置面板已有 `expectedRev` 机制，节点写路径没有）；或把整个读改写放进同一把锁。

### 3.6 [P1] 门机制：7 个 Map、6 份阀门、4 个逃生阀、一律 fail-open

**事实**（`实测`）：

```js
const h3GateDenies = new Map()          // 6686
const productionGateDenies = new Map()  // 6874
const planGateDenies = new Map()        // 6997
const geographyGateDenies = new Map()   // 7433
const shotGateDenies = new Map()        // 7667
const reviewGateDenies = new Map()      // 7730
const configGateDenies = new Map()      // 7894
```

- **键是 `agentId`，不区分会话**；只在放行时 `delete`，进程内永不回收 ⇒ 同一 agent 换项目继续累计 → 降级比文档更早，且不同项目互相污染。
- **6 处各写一遍** `if (denies > MAX) return next()`，"连续 deny 2 次降级"是 6 份拷贝而非一个策略。
- `DSH_SVS_*` 环境变量 **35 个**，其中 4 个是门逃生阀（`CONFIG_GATE` / `APPROVAL_GATE` / `PRODUCTION_GATE` / `BLOCKOUT_ORDER_GATE`），没有统一的"当前哪些门被关"的自述。
- 每个门注释都写"任何异常都放行" ⇒ 一次 JSON 读失败静默关闭一道门，无留痕。

**待复核**：`reviewGateDenies` 的成功分支没有 `delete`（其余门都有）⇒ 它的"连续 deny"实为"累计 deny"，agent 在会话里累计触发 3 次即永久放行。

**最小动作**：deny 计数并入项目状态或加 session 前缀；降级放行写一条 `audit` 留痕。

### 3.7 [P1] 无迁移层：4 个版本号，0 个 `migrate()`

**事实**（`实测`）：`project.schemaVersion: 1`（`813`）只写不读，`loadProject` 从不检查；`SETTINGS_SCHEMA_VERSION = 3`（已涨 3 次，`1455`）却没有任何迁移函数——兼容靠 `normalizeSettings`（`1495`）里堆叠的 if 分支（`imageTier → image.tier`、`mode → video.tier` 等）；`plan`（`canvas-plan.js:100`）与 `gates`（`1353`）是硬相等拒绝。全仓 `grep "migrate("` 为空。

**为什么是架构问题**：兼容逻辑以分支形式长在 normalize 里，随版本线性增长且**没有版本判据**——写第 4 版时没人说得清哪些分支还能删、哪些老项目会炸。

**最小动作**：立 `migrateProject(p)` 骨架并在 `loadProject` 调用；把 normalize 里的旧键投影挪进 `v1→v2→v3` 的显式迁移步骤。

### 3.8 [P1] 真相源从 2 处涨到 6 处，已出现活漂移

同一件事现在写在：`GUIDANCE`（代码内，83 行 / 16.6k 字符）、`skills/*/SKILL.md`、`README.md`、`USER-MANUAL.md`、`docs/ARCHITECTURE.md`、`gates.json`。

**实测到的漂移**（不是"可能过时"）：

| 漂移 | 甲 | 乙 |
|---|---|---|
| `extract_frame` 签名 | `GUIDANCE:13252` 写 `(video_node, frame_index?, title?, group?, nodeId?)`，无 `purpose` | 实际工具 schema（`10249`）有 `purpose='check'\|'anchor'`（`实测`） |
| 工具覆盖 | `GUIDANCE` 覆盖 28/30 | 漏 `canvas_graph`、`check_shot_plan`（`实测`） |
| 工具数量 | `ARCHITECTURE.md:229` 写 18 个并点名 `canvas_write_node`/`canvas_write_prompt_bank`（前者仅为兼容别名、后者代码中已无）；`:315` 写 13 个 | 实际注册 30 个（`实测`） |
| 废弃参数仍在教 | 工具描述 `8898`/`10124` 教传 `ref_variant` | `runRender:4661` 已忽略（仅 warning） |
| 契约兜底 | `capability-contract.js:50-62` 注释"全部兜底 free" | 紧接 `63-68` 代码"按形状兜底 r2v→六段式" |
| 「双份真相已修复」这个结论本身 | `ARCHITECTURE.md:340` 标 ✅「GUIDANCE 收敛为…**不再写任何流程**…也不出现具体 skill 名」 | `GUIDANCE:13300` 仍是 `## 生产流程` 段；`13235` 仍点名 `character-refs`；描述层 `8644` 也点名该 skill（`实测`） |

**最小动作**：`scripts/smoke-tool-registry.mjs` 已断言"GUIDANCE 点名的工具都已注册"——扩成断言**参数集一致**；`ARCHITECTURE.md` 的工具表从 `makeTools` 生成而不是手写。**注意**：`ARCHITECTURE.md §7` 的 ✅ 结论要先降级为"部分修复"，否则文档会持续宣称一个未达成的收敛。

### 3.9 [P1] 批准凭据的粒度与主体匹配偏松

**待复核**（来自单一路径，方向与代码结构一致）：

- `assets` 的主体匹配中每张卡会附加**类别正则**（`角色卡|场景卡|道具卡`），`subjectOk` 任一命中即通过 ⇒ "批准角色卡 A"的问询可作为 B 的凭据（`ASK_SUBJECT_KEYWORDS`，`8177`）。
- `storyboard` 关键词 `/分镜/` 会被"分镜表"命中 ⇒ 一次人工确认跨 target 复用（`shotTable` ↔ `storyboard`）。
- `sameCardTitle` 去掉尾部 `v\d+` ⇒ "场景卡 v2"被当作同一张卡，走 sameIdentity 快路径跳过锁定（`8434`）。
- `asset_kind='none'` 由 agent 自报 ⇒ 可自我豁免资产批准门（`8463`）。这是设计上的自证问题：判断"要不要锁"的依据来自被判断者。
- `reviewedByHuman` 用 `createdAt` 判"确认晚于产物"，而同 `nodeId` 重渲保留 `createdAt`（`5208`）⇒ 重出后的新内容仍被旧的"通过"覆盖。

**为什么是架构问题**：这是"人工批准"这条信任边界的**判据质量**问题，不是某个正则写错。四条里任意一条成立，门的语义就从"人确认过"退化成"人说过话"。

### 3.10 [P1] 嵌入页把 token 交给同源子帧

**事实**（`实测`）：`lib/client.js:217` sandbox = `allow-downloads allow-forms allow-modals allow-popups allow-same-origin allow-scripts`；`studio/index.html:23` 把 `__DSH_SVS_TOKEN__` 写成父页全局。page 节点 HTML 由 skill/agent 生成、拷进 `canvas/<sid>/` 后**同源**加载。

⇒ iframe 内脚本可读父页 token，拥有整个画布的写权限（改任意节点、导出/重写数据集）。`allow-same-origin` + `allow-scripts` 同时给，sandbox 实际等于关闭。

**最小动作**：page iframe 去掉 `allow-same-origin`；回写改 `postMessage` + 父页校验 `event.source`。

### 3.11 [P1] 归档合并按「字节大小相同」判定同一文件并删源

**事实**（`实测`）：

```js
// lib/archive-move.js:152
if (!sStat.isDirectory() && !dStat.isDirectory() && sStat.size === dStat.size) {
  await unlink(s)
  stats.deduped++
  continue
}
```

`dirsIdentical`（`89-94`）也只比路径集合与大小。

**影响**：两个不同版本的 `project.json` 只要字节数相同（同 schema、同字段数、改一句话即可），源文件被直接删除，**不可逆**。

**最小动作**：改内容哈希比对；冲突时保留 `.dup-` 副本而不是删。

### 3.12 [P2] 其余结构性缺口

| 缺口 | 事实（`实测`/`读码`） | 代价 |
|---|---|---|
| 两条画布写入路径并存 | `canvas_put`(`8988`) 直接 upsert；`canvas_apply`(`9222`)/`canvas_pull`(`9571`) 走 plan 投影（幂等键、字段基线、`depends_on` 语义不同）。二者全部注册 | skill 作者无法判断用哪套；同名双节点风险 |
| 契约演进半套 | 废弃参数"忽略 + warning"（`ref_variant`/`tier`/`mode`），`characterCardVariant` 是**静默 delete**（`1529`） | 调用方无法从 schema 判断参数有效性 |
| 外部假设散落 | `baseUrl` 集中（`89`/`124`，对）；但输出键 `images/videos/gifs`、`/object_info` 探测、latent 节点名、manifest 的 class_type 全绑 ComfyUI | "换后端"≠改一个 URL |
| 无 `npm test`，CI 只在打 tag | 179 个脚本、`smoke` 聚合链存在，但 `.github/workflows/` 只有 `npm-publish.yml`（tag 触发） | 回归在发版前才失败 |
| 一处自测已红 | `node scripts/skill-check.mjs --selftest` = **25/26**，失败项引用 `canvas_write_node`/`canvas_write_prompt_bank`（`skills/skill-dryrun-debugger/SKILL.md:170,196`） | 加 `npm test` 的第一天就是红的 |
| 门参数被静默丢弃 | `canvas_set_state` schema 声明 `shotGate`(`9956`)/`spaceGate`(`9962`)/`geographyGate`(`9973`)，execute 白名单（`10043`）**不转发**；而 deny 文案教用户"`canvas_set_state(geographyGate=false)`"（`7484`） | 用户照提示操作 → 静默 no-op，门还在 |

---

## 4. 旧审查（2026-10）9 条复检

| # | 旧结论 | 现在 | 证据 |
|---|---|---|---|
| 1.1 | 三视图/单视图矛盾 | **已修复** | GUIDANCE 已改单版，无三视图强制 |
| 1.2 | GUIDANCE 与 SKILL.md 双份真相（P0） | **被放大成结构性风险** | 真相源 2 → 6 处；GUIDANCE 83 行 / 16.6k 字符在代码里（7 个小节，含「## 生产流程」），且已有实测漂移（§3.8） |
| 2 | ~160 行 legacy 死代码 | **被放大** | `runImageGeneration`(2608)/`runVideoGeneration`(2654)/3 个 builder(541/687/750) 全在；`_internals` 导出 ~210 符号 |
| 3 | `index.js` 8 职责 / 1,905 行（P1） | **被放大成结构性风险** | 13,979 行 / ≈18 类职责 / 最大两块 4,417 行零测试缝 |
| 4 | 无 `npm test` + CI（P1） | **部分修复，仍成立** | 有 ~60 个 script 但无 `test`；CI 仅 tag 触发 publish；纯逻辑部分实测健康（§7） |
| 5 | tokenless 路由信任边界（P2） | **仍成立** | `/config`、`/archive`、`/workflows`、`/canvas/theme` 仍无 token；`POST /workflows` 仍写可执行图并 `reloadRegistry()` |
| 6 | `schemaVersion` 有字段无迁移（P2） | **部分修复** | settings 有 v3 兼容分支；`project` 仍只写不读、无 `migrate()` |
| 7a | 入库用 `window.prompt`（P2） | **已修复** | 已表单化 |
| 7b | 设置页资产字段硬编码（P2） | **已修复** | 已按 `sel.assets` 动态渲染 |

---

## 5. 实证：一个 P0 如何穿过所有防线

`image_crop` 现在**必然抛 `ReferenceError`**，且是在**已提交 ComfyUI、已落盘之后**才炸：

```js
// lib/index.js:5724-5738
if (opts.paired_node_id) {
  const pairId = String(opts.paired_node_id)   // 块级作用域：出了 if 就不可见
  // ...
}
await commitRenderProject(root, sessionId, project, projectSnapshotText, [nodeId, pairId].filter(Boolean))
```

它穿过防线的完整路径，就是 §3.3 缺口的成本清单（全部 `实测`）：

1. `node --check lib/index.js` 通过 —— 语法合法，静态检查抓不到。
2. `scripts/smoke-crop.mjs` 只测纯函数 `computeCropRect` + 工具是否注册，**从不执行 `runCrop`**。
3. 唯一真跑 `runCrop` 的是 `scripts/e2e-crop.mjs`（`91`/`99`/`110`/`134`）——**需要活的 ComfyUI**。
4. CI 只在打 tag 时跑 smoke；**e2e 从不进 CI**。
5. ⇒ 用户拿到的是"上传成功、任务已提交，然后报一个与根因无关的错"，磁盘留下孤儿裁切图。

**这正是把 `makeTools` 搬出 `index.js` 的价值**：不是审美，是让"工具 handler 能否被独立调用一次"成为可能。

同源的一条：`archive-move` 按 size 删源文件（§3.11）—— 也是纯逻辑、也可单测，但因为没有测试缝而只能靠 e2e 覆盖，同样没人发现。

---

## 6. 建议

### 6.1 三条最值得先做

| 序 | 动作 | 为什么排这里 |
|---|---|---|
| 1 | **纯搬迁** `makeTools` → `lib/tools.js`、`makeRoutes` → `lib/routes.js`（零行为改动，跑通 `npm run smoke` 即收） | ROI 最高、风险最低（只移动）；搬完才有地方挂单测 |
| 2 | **抽 `runGates()`**，三个入口共用一份判定 | 当前 6 道门只覆盖 agent；先修覆盖，再加门 |
| 3 | **`npm test` + push 触发 `test:fast`**（先跑纯逻辑子集；顺手修 `skill-check` 那个红项） | `smoke` 已存在、纯逻辑部分实测 56/56 全绿，成本几乎为零；这是前两条不腐烂的前提 |

**插队建议**（都是一行到几行的修）：`sessionId` 白名单校验（§3.4，P0 越界写）、`pairId` 作用域（§5，P0 功能不可用）、`canvas_set_state` 白名单补三个 gate 键（§3.12，否则 deny 文案在骗人）。

### 6.2 明确不该改（旧审查第 9 节仍然成立）

1. **不重写 manifest 契约层** —— 仍是全项目最好的一层，"加模型即加 JSON"依然成立。
2. **不拆 `project.json` 为 per-node 文件** —— 问题在"跨存储无事务"，不在分片粒度。
3. **不给 `studio/` 加构建步骤** —— 无 bundler 是它能被 `dsh plugin add` 直接装的前提之一。
4. **拆分时不同时改行为** —— 先纯搬迁再改逻辑；14k 行规模下这条比 1,905 行时更重要。
5. **不把门的判定下放回 skill** —— 代码强制门是相对"纯散文纪律"的核心进步；要修的是入口覆盖与装配方式，不是把门交回去。

---

## 7. 本次实际跑过的检查（可复现）

```bash
# 离线自测：9/9 通过
for s in scene:dsl:selftest shot:plan:selftest shot:check:selftest spatial:selftest \
         spatial:cam:selftest blockout:build:selftest blockout:film:selftest \
         blockout:check:selftest topview:doctor:selftest; do npm run --silent "$s"; done

# 隔离化 smoke（用 mkdtemp 的 56 个）：56/56 通过
for f in $(grep -ln mkdtemp scripts/smoke-*.mjs); do timeout 15 node "$f" || echo "FAIL $f"; done

# 图片变体一致性：通过
npm run --silent variants:check

# skill 契约检查：25/26 —— 有一处红
node scripts/skill-check.mjs --selftest    # exit 1
node scripts/skill-check.mjs skills/skill-dryrun-debugger   # 2 个 MAJOR unknown-tool
```

**结论**：纯逻辑测试面**是健康的**（56/56 + 9/9）。缺的不是测试，是**聚合入口与触发时机**——所以"加 `npm test`"这件事的成本比想象中低得多，但它必须先修掉 `skill-check` 那个红项才能变绿。

---

## 8. 待复核清单（建议先复现，再动手改）

- [ ] 批准凭据主体匹配可复用（§3.9，四条子项）
- [ ] `reviewGateDenies` 成功路径不重置计数（§3.6）
- [ ] 片段批准门可被"未打 `params.shot` 标记"的片段绕过（读码方向一致，未复现）
- [ ] `asset_kind='none'` 可自我豁免资产门（§3.9）
- [ ] `chainNext` 并行渲染撞号（§3.5）
- [ ] `concat` 重编码救不了混分辨率（错误信息不指向 `conform`）
- [ ] `reviewGateDenies` 之外的 6 个 Map 在长会话下的内存增长（未实测规模）
- [ ] `probeMp4` 整文件 `readFileSync` 在 4K 长片下的实际峰值内存

---

## 9. 与其它文档的关系

- [`architecture-review.md`](architecture-review.md)：2026-10 版审查。本文是其**增长后复检**，§4 逐条给出结论。旧文档保留作历史记录。
- [`open-issues.md`](open-issues.md)：具体缺陷登记（含 ISSUE-009 的跨存储不一致实测）。本文 §3 的结构性判断应逐步落成那里的具体条目。
- [`ARCHITECTURE.md`](ARCHITECTURE.md)：作者自述的架构。**注意其工具清单与 skill 名已过时**（§3.8），修复前不要作为事实来源。
- [`skill-gate-manifest-design.md`](skill-gate-manifest-design.md)：门声明式化（`gates.json`）的设计稿。本文 §3.1/§3.6 是它未覆盖到的部分——**入口覆盖**与**装配层**。
