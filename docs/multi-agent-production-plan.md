# 多 agent 制作流程方案（调研稿）

> 日期：2026-11-10 ｜ 状态：**调研／方案稿，未落地任何代码** ｜ 对象：`story-short-generator`（单片 / 单集拍摄，下称 **SSG**）、`short-drama-series-production`（整季制片，**PROD**）、`short-drama-series-writer`（剧本层，**WRI**）
> 问题：**现在的剧集 / 单片制作流程 skill，哪些环节可以用多 agent 的方式做？怎么做？值不值？**
> 三份事实底稿（本文的取证来源，先读它们再看结论）：
> · [a-ssg-pipeline.md](analysis/multi-agent/a-ssg-pipeline.md) — SSG 逐步可并行性解剖（402 行）
> · [b-series-layer.md](analysis/multi-agent/b-series-layer.md) — 系列层状态机 / 集包契约 / 跨集写冲突面（542 行）
> · [c-code-constraints.md](analysis/multi-agent/c-code-constraints.md) — 代码层硬约束审计：多 agent 到底能写什么（436 行）
>
> 不重复：三 skill 接力全景见 [series-production-flow.md](series-production-flow.md)；人工门清点见 [analysis/flow-and-human-gates.md](analysis/flow-and-human-gates.md)；扩展接法见 [skill-composition-architecture.md](skill-composition-architecture.md)。

---

## 0. 结论速览

**一句话**：多 agent 在这套流程里的价值**不是「渲染更快」**，而是三件事——**延迟隐藏**（GPU 渲一镜 166–397s 的等待窗口里塞进下一镜/下一集的文本工作）、**上下文分流**（958 行 skill + 五六十个画布节点不进主会话）、**独立复核**（审片员不共享生产者的自我确认偏误）。

**六条结论**

| # | 结论 | 依据 |
|---|---|---|
| **C1** | **同画布并行渲染不可行，而且比"慢"更糟**：两个 render 同时在飞会**静默丢画布节点**（各自持开局快照，后完成者整份覆盖，媒体成孤儿）；排队还被计入 15 分钟总超时，超时后 GPU 仍在烧且无法回收 | [c §2.2、§4.2](analysis/multi-agent/c-code-constraints.md) |
| **C2** | 逐镜自检门是**全画布语义**（任一镜 `pending` 挡**所有**新视频生成） | [a §5.2 B11](analysis/multi-agent/a-ssg-pipeline.md)、`lib/index.js:5245-5248` |
| **C3** | **真正能 fan-out 的是「零 GPU + 零门 + 独立节点」的文本层**：逐镜提示词库、集制作包、剧本分集、只读质检。这是**唯一能隐藏 GPU 等待时间**的地方 | [a §6.1](analysis/multi-agent/a-ssg-pipeline.md)、[b §6](analysis/multi-agent/b-series-layer.md) |
| **C4** | 跨会话写同一张画布**技术上无条件可行、不用改一行代码**（`canvas_*` 全部收 `sessionId`，`const sid = args.sessionId \|\| exec.agent.id`，**无归属校验**） | [c §0①、§1.2–1.3](analysis/multi-agent/c-code-constraints.md) |
| **C5** | 但**门挡的是"流程没走到"，不是"另一个 agent 替 Lead 走到了"**：没有活动日志、`approvals.by` 是硬编码字符串、`flow='free'` 一键关四门、`shotGate='off'` 静默降级不留痕 | [c §3.3–3.4](analysis/multi-agent/c-code-constraints.md) |
| **C6** | 人工批准量**不会被 agent 降低，反而会被「按集重算」放大**：`project.approvals` 是 per-session，同一批资产卡每开一集会话都要重批准（≈ 集数 × 资产数） | [b §4.4](analysis/multi-agent/b-series-layer.md) |

**推荐形态**

```
        ┌──────────── Lead（制片人）────────────┐
        │ 唯一画布写者 · 唯一 approvals/selfCheck │
        │ 唯一渲染调用者 · 唯一 series 状态写者    │
        └───────┬──────────┬──────────┬─────────┘
          work order        │          │
    ┌───────────▼──┐ ┌──────▼─────┐ ┌──▼───────────┐
    │ prompt-smith │ │  packager  │ │  verifier    │
    │ 逐镜提示词库 │ │ 集制作包   │ │ 抽帧独立审片 │
    │              │ │            │ │（只读+建议） │
    └──────────────┘ └────────────┘ └──────────────┘
        共享任务板（task-N）+ 文件交接物（大文本不走消息）
```

**先做哪三个（P0，零代码改造）**：① 逐镜提示词库并行撰写 → ② 独立审片员（抽帧审，只给建议，落账仍归 Lead）→ ③ 整季集制作包工厂（按集 fan-out，有字段级校验器兜底）。

**六条红线**：不并行渲片段、不并发写画布、不并发写 `production-state.json` / `library.json`、不代用户 `canvas_approve`、不用 `flow=free` / `shotGate=off` / HTTP 生成入口抄近路、不让 verifier 落 `selfCheck`。

---

## 1. 调研方法与事实基线

### 1.1 怎么做的

1. 把三个 skill 与全部 references、`schemas/episode-package.schema.json`、`scripts/validate-episode-package.mjs` 读成结构化事实；
2. **一律用 `lib/index.js` 的 pre-execute 门实现校验 skill 散文**——skill 写了但代码没实现 → 标「按纪律，非代码」；代码实现了但 skill 没交代 → 标「口径缺口」；
3. 拿 DSH 自身的多 agent 原语对撞上面的事实，判定「能不能、值不值」。

三份底稿共标出 **23 条「未取证」**（[a §7](analysis/multi-agent/a-ssg-pipeline.md) 10 条、[b §7](analysis/multi-agent/b-series-layer.md) 7 条、[c §9](analysis/multi-agent/c-code-constraints.md) 6 条）。本文结论**只在已取证事实上成立**，涉及未取证的逐条标注。

### 1.2 事实基线

**物理事实（只能适配）**

| # | 事实 | 影响 |
|---|---|---|
| P1 | 单卡本地 ComfyUI，服务端**单执行槽 + FIFO**（实测 `/queue` running=1/pending=0）；插件侧无队列感知、无并发上限、无 `/interrupt` | 渲染并行 ≠ 加速，且排队会烧掉超时预算 |
| P2 | 单镜 fast 24.6s / balanced 166.3s / quality 396.6s（16:9·124 帧）；图片卡 6s(balanced)/45s(quality) | 文本层并行能省的绝对值 = 这些等待窗口 |
| P3 | 单集 ≈70 min（原生）/150 min（1.08 超分）/220 min（2K 重生成）；整季 80 集 ≈93 GPU 小时 | 瓶颈是单卡吞吐，不是编排 |

**代码事实（决定能不能并行写）**

| # | 事实 | 影响 |
|---|---|---|
| C1 | 画布 = `<workspace>/canvas/<sessionId>/project.json` 单文件；`saveProject` 有 **tmp+rename 原子写** + **per-`root:sid` 进程内串行**，**但锁不覆盖「load→改→save」整段**，`project.json` 里**没有 rev 字段** | 写不撕裂，**但会丢更新**；无 CAS、无 FS_STALE、跨进程无保护 |
| C2 | 所有工具收 `sessionId`，解析式 `sid = args.sessionId \|\| exec.agent.id`；`root` 优先 `workspaceId` → 否则**调用者自己的 cwd** | 传 `sessionId` 就能写别人的画布；**同时传 `workspaceId` 才能保证落到对方工作区** |
| C3 | 工具**全局注册**（`ctx.tools.register`，无 agent scope）；宿主有 `restrict()` 能力但插件没用 | 子 agent 能看见并调用全部 `canvas_*` / `comfy_*` |
| C4 | 六道门（h3 / plan / production / config / shot / approval）都是 **global pre-execute 监听器**，判定**只读 `project.json` 状态，不看调用者** | 门对任何 agent 一视同仁；但也意味着「谁替谁走完流程」无从分辨 |
| C5 | `project.approvals` / `settings` / `node.params.selfCheck` 全部 **per-session**；`approvals.by` 是**硬编码字符串**（`'canvas_approve'`），无 agent 归属 | 换会话 = 重新过门；审计无法回答「这刀谁批的」 |
| C6 | deny 降级计数按 `exec.agent.id` 分开记 | **每个新子 agent 自带一份新配额**（2–3 次免费绕过） |

**流程事实（skill 层的真实结构）**

| # | 事实 | 影响 |
|---|---|---|
| F1 | 串行骨架不是数据依赖，是**批准门凭据链**：卡 → 表 → 分镜 → 片段 → 拼接（且批准门**无降级**） | 想并行必须动凭据，不能只动数据 |
| F2 | 镜头表 / 分镜是**单节点内容哈希**批准：改一行 → 整表批准失效 → 后续所有 `Sxx` 渲片段一起 deny | 「边渲边改」自锁，多 agent 尤其容易踩 |
| F3 | 试镜片段也被自动打 `shot=true`（无 group/title 例外），skill 却没要求对它 `record_check` | verdict 档下可能隐形挡住 STEP 4 之后所有视频（**未取证**） |

---

## 2. 时间去哪了：这里的「并行」要重新定义

单片 90s（约 16–20 镜）的墙钟拆解（按 skill 实测值推算，balanced 档）：

| 阶段 | 单次成本 | 次数 | 小计 | 能否并行 |
|---|---|---|---|---|
| 文本层（简报/大纲/表/分镜/提示词库/交付清单） | 0 GPU | 20+ 次 LLM 往返 | **未取证** | ✅ 可 fan-out |
| 图片卡（角色/场景/道具） | 6s(balanced)/45s(quality) | 6–12 张 | 36s–9min | ⚠️ 结构可并行，**被批准门压成 1** |
| 视频片段 | 166s(balanced)/397s(quality) | 16–20 | **44–132 min** | ❌ 全画布自检门 + GPU 串行 + 丢节点 |
| 抽帧 + 自检 + 落账 | 未取证 | 每镜 1 组 | 与渲染同量级的人工注意力 | ✅ 可交给 verifier |
| 拼接 / 后处理 | 超分 2.2–2.6 s/帧、补帧 10.5s/镜、重生成 541.5s/镜 | 1 / 每镜 | 20–90 min | ⚠️ 后处理不受门约束但必须重跑 concat |

**关键推论**：文本层的墙钟在 GPU 面前很小，**但它的排布位置决定 GPU 有没有空转**。所以：

> **多 agent 要解决的不是 width（同时渲更多镜），而是 depth（GPU 永不等待文本）。**
> 正确形态是「渲染循环（串行）与文本生产（并行）重叠」，而不是「先写完 20 个提示词再开始渲」。

本文的 P0/P1 全部围绕这一点。

---

## 3. DSH 多 agent 原语：能用的四个，两个有硬限制

| 原语 | 能力 | 硬限制 | 在制作流程里的定位 |
|---|---|---|---|
| `spawn_teammate`（fresh/fork） | 具名、持久、可复用会话；**共享 cwd**；可 `send_message` 中途 steer | **`maxDepth` 默认 1** ⇒ teammate **不能再派 teammate**；`maxActiveSubagents` 默认 **8**；成员列表**不回传 session id** | 「工人」；架构必须 **2 层扁平** |
| 任务板（`team_task_*`，CAS revision） | 共享任务、依赖、写作用域声明 | 只协调，**不锁文件** | 派活 / 交接 / 断点续跑的真相源 |
| `workflow`（JS 编排：`agent()`/`pipeline()`/`parallel()` + schema） | 一次 fan-out N 个，**只回最终 JSON，子 agent 工作不进父上下文** | 运行内自包含、不可中途 steer | **批量文本产线**（20 个提示词库 / 50 个集包） |
| `ralph` | 新鲜 agent 循环迭代 | 每轮无对话种子 | 本轮**不用**（不需要盲目重试） |

**两个必须写进设计的细节**：

1. `spawn_teammate` 的结果**不含成员 session id**，而 `canvas_*` 的 `sessionId` 是显式入参 ⇒ 「让工人写 Lead 的画布」的唯一办法是 **Lead 把自己的 `sessionId`（`$DSH_SESSION_ID`）+ `workspaceId` 写进 work order**。
2. 工人用 `canvas_list_nodes()` 不传参时读的是**它自己的空画布**（新手最常见的错），work order 里必须写明「所有画布调用都要带 `sessionId` 与 `workspaceId`」。

---

## 4. 候选环节分级

分级判据（缺一不可）：① **写面**是否天然隔离（一产物一节点 / 一集一文件）；② 是否需要**全局统计量**才能判定；③ 是否有**代码门兜底**。

### 4.1 P0 — 现在就能做，零代码改造

#### P0-1 逐镜提示词库并行撰写 ★最高性价比

- **为什么最干净**：全流程**唯一**同时满足「0 GPU」「每镜一个独立 text 节点」「**不被任何 pre-execute 门拦截**」三个条件的环节（[a §1.3 缺口 1、§6.1](analysis/multi-agent/a-ssg-pipeline.md)）。单元数 = 镜数（16–26），产物身份明确（`SXX 提示词（分档）`）。
- **怎么切**：Lead 渲第 N 镜的同时，prompt-smith 写第 N+1…N+4；或一次性 `workflow` fan-out 全片。
- **必须传递的约束**（漏一条就返工）：
  1. 台词 / 字幕必须与镜头表**逐字一致**，否则该镜在一致门被 deny（`lib:5113-5125`）；
  2. **三档同文**（fast/balanced/quality 写同一份 quality 文本）；
  3. H3 结构化段名格式是**硬门**（段名行必须 `段名:`，`lib:4723-4724`）；
  4. 镜头表 / 分镜一旦被改，已写的提示词全部作废重写（内容哈希批准）。
- **风险**：与 verifier 职责重叠（prompt 错 → 渲错 → 审片才发现）。交付前应过一次「逐字比对镜头表」的机械检查。

#### P0-2 独立审片员（verifier）

- **为什么值得**：门 3 的六项自检（`plan/character/lipsync/subtitle/contamination/audio/style`）由**生产者自己**做；交给一个**没参与生成**的 agent，是对确认偏误最便宜的对冲（[a §4](analysis/multi-agent/a-ssg-pipeline.md)）。
- **边界（必须钉死）**：
  - verifier 唯一的**写**是 `extract_frame`（证据必须落在同一张画布上，走写租约）；其余全只读；
  - 输出**只出建议**：结构化 JSON `{verdict, checks, notes, evidence}`，**不写 `selfCheck`**；
  - `canvas_record_check` **由 Lead 落账**（它写全画布放行凭据，且**没有身份记载**——见 §6.8）；
  - `audio` 项 AI 不能听 → 恒写 `na`，留给人工听核。
- **收益**：一次「渲完 → 抽 3 帧 → 逐项核对」是渲染循环里唯一**必须串行的人工注意力**，挪给 verifier 等于把 GPU 空转窗口填满。
- **注意**：verifier 的抽帧节点若写进 Lead 画布，也是**写**（走令牌，见 §5.2）。

#### P0-3 整季集制作包工厂（series）

- **为什么最干净的一刀**：输入全只读（`episodes/epNNN.md` + `episode-directory.md` 该行 + `series/bible.md`），输出是**每集一个文件** `series/episodes/epNNN/package.md`，有字段级校验器兜底（25 条 error 级检查 + 13 类 warning，见 [b §2.8](analysis/multi-agent/b-series-layer.md)）。
- **怎么切**：`workflow` 按集 fan-out，每集一个 packager；交付前**自己跑一遍** `validate-episode-package.mjs` 并把结果贴进产物。
- **风险**：① 包里 `params` 必须与圣经 §1 一致，**而校验器读不到 state/bible** ⇒ 会静默漂移（Lead 要在 work order 里把 13 项参数抄成常量块）；② `targetSeconds`/`shotBudget` 来自镜头预算公式，不同 agent 会算出不同预算；③ 回写 `production-state.episodes[ep]` 会撞整文件覆盖 —— **state 永远只由 Lead 写**。

#### P0-4 剧本层只读质检并行（`/review` + `/compliance`）

- 纯只读，最安全：`/review N` 读该集 md 出报告、`/compliance` 逐集检查（[b §3.4、§6.3](analysis/multi-agent/b-series-layer.md)）。
- **唯一写面**是 `compliance-report.md`（全局单文件）⇒ **逐集检查并行、汇总单写者**。

### 4.2 P1 — 需要一点协议，不用改插件

#### P1-1 渲染管线流水（producer-consumer）★本文主推形态

Lead 串行渲镜（受门约束），同时：prompt-smith 生产 N+1 镜提示词库；verifier 审 N-1 镜帧；packager 建下一集的包。

**这是把 §2 的「GPU 等待」变成「LLM 工时」的唯一办法**，也是本方案相对现状的**主要加速来源**。

#### P1-2 资产卡「草稿层并行 + 串行锁定」

结构上角色 A/B 互不读对方产物，但批准门①把并行压成 1（[a §3.2](analysis/multi-agent/a-ssg-pipeline.md)）。折中：**并行出草稿（不进画布正式账）→ Lead 逐张串行重出 / 锁定**。注意 skill 明确「抽卡产物不得直接锁定」，并行只省试错时间，不省定稿串行。

#### P1-3 链首并行提交

链与链之间无 latent 依赖，可先后提交多个链首。但受全画布自检门约束（提交前所有镜必须已 pass）+ 并发渲染会丢节点 ⇒ **串行提交、串行渲**。等 Phase 2 的 `shotGate` per-shot 改造后才真正打开。

### 4.3 P2 — 有条件，代价高（不建议先做）

#### 整季「集并行」（episode farm）

| 项 | 事实 |
|---|---|
| 天然隔离 | 每集画布（per-session）、`package.md`、`series/delivery/epNNN/`、`episodes/epNNN.md` |
| 全局单写者（会撞） | `series/production-state.json`（整文件 last-writer-wins；`next` 同时是「进度游标」与「集定位键」）、`series/bible.md` §6 台账、`.dsh-assets/library.json`（**非原子写，解析失败静默回落空库**） |
| 人工代价 | `project.approvals` per-session ⇒ **资产批准量 ≈ 集数 × 资产数** |
| 物理代价 | 单卡 GPU；`PROD:388` 明写「不要在同一条机器上并发多集」 |
| 净收益 | 只有文本层与审批重叠，**且把人工卡数量乘上集数** |

**结论**：集并行**能省编排时间，赔的是人工确认与状态一致性**。要做必须配三件事：state 单写者（Lead）、`next` 拆字段（需改代码）、批准批量合并。**留到 Phase 2 之后**。

### 4.4 永久红线

| 红线 | 原因 |
|---|---|
| agent 代替用户 `canvas_approve` | 批准门语义是「**用户已人工确认**」；`approvals.by` 又无 agent 归属，代批等于把门变橡皮章且审计失真 |
| 并发渲片段（同一画布） | 丢节点 + 孤儿媒体 + 排队烧超时 GPU（[c §2.2、§4.2](analysis/multi-agent/c-code-constraints.md)） |
| 并发写 `production-state.json` / `library.json` | 前者是**所有 series 门的唯一输入**，后者连原子写都没有；后者写坏会「看起来库没了」 |
| 嵌套农场（director → 镜头工） | DSH `maxDepth=1`，做不到 |
| 用 `flow='free'` / `shotGate='off'` / `POST /api/generate/*` 抄近路 | 一键关四门 / 静默降门不留痕 / 绕过四门（[c §3.4](analysis/multi-agent/c-code-constraints.md)） |
| verifier 落 `selfCheck` 或终审角色一致性 | `selfCheck` 是全画布放行凭据；LLM 看图只能给建议，终审仍是人 |

---

## 5. 推荐架构

### 5.1 角色表（扁平 2 层，≤5 人）

| 角色 | 会话 | 写什么 | 读什么 | 关键约束 |
|---|---|---|---|---|
| **Lead（制片人）** | 主会话 | **画布全部写入**、`approvals`、`selfCheck`、`production-state.json`、`bible.md`、**全部渲染调用** | 全部 | 唯一持写租约；唯一 `canvas_approve` / `canvas_record_check` / `canvas_set_state` |
| **prompt-smith** | 子会话 | 提示词库（持租约时直接写节点，否则交文件） | 镜头表 / 分镜 / 逐字台词 | 三档同文、段名格式、逐字台词 |
| **verifier（审片员）** | 子会话 | 结构化 JSON 报告（+ 抽帧节点） | 片段、角色卡 | 不落 `selfCheck`、不判终审 |
| **packager（系列）** | 子会话 | `package.md`（每集一文件） | 剧本 + 目录 + 圣经 | 自跑校验器；不碰 state |
| **auditor（可选）** | 子会话 | 报告 | 全季交付物 | 只读；汇总单写者 |

### 5.2 画布写租约（本方案的核心机制）

**问题**：`saveProject` 的锁只包住写盘，`loadProject → 改 → saveProject` 这段是裸的、无 rev、无 CAS（[c §2.2](analysis/multi-agent/c-code-constraints.md)）。

**注意**：技术上**不需要**租约也能写（[c §0①](analysis/multi-agent/c-code-constraints.md) 说得很清楚：无条件可行）。租约是**为了不丢更新**——这是工程选择，不是权限限制。

**协议（三条，不用写代码）**：

1. **默认只有 Lead 写画布**。工人产**文件草稿**，Lead 用一个 turn 批量灌入。
2. 必须让工人写时：**令牌 + 交棒**——`send_message(to=X, "画布令牌给你，写完这 5 个节点回我")`；X 写完 `send_message(to=lead, "归还")`。**同一时刻只有一个持有者**。
3. **渲染进行中禁止任何其他写者**：渲染工具自己在开头 `loadProject`、结尾 `saveProject`，中途别人的写入会被它的旧快照覆盖。

> 代价只是一次消息往返（毫秒级），相对 166–397s 的渲染窗口可以忽略。

### 5.3 两种拓扑

**单片（90s，16–20 镜）**

```mermaid
flowchart LR
  A[Lead: STEP0-2 简报/大纲] --> B[Lead: 角色/场景卡 串行锁定]
  B --> C[Lead: 七列表 + 5.5 自检]
  C --> D[Lead: 文本分镜]
  D --> E{{"渲染循环（串行·唯一写者）"}}
  P[prompt-smith] -. 提示词库 N+1..N+4 .-> E
  V[verifier] -. 审片建议（不落账）.-> E
  E --> F[Lead: record_check 落账]
  F --> E
  F --> G[Lead: concat + 终检]
```

**整季（50–80 集）**

```mermaid
flowchart LR
  L[Lead: 圣经/目录/state] --> PK[packager ×N<br/>集制作包工厂]
  PK --> EP[每集：EP 会话（一次一集，串行）]
  EP --> L
  L --> D[交付包 + 台账]
  PK -. 校验器 .-> PK
```

关键：**集仍串行**（GPU + 批准量），并行只发生在**包工厂**与**每集内部的文本/审片**。

---

## 6. 关键机制与踩坑清单

### 6.1 交接物用文件，不用消息
`send_message` 只传「指针 + 摘要」（work order、任务 id、文件路径）。大文本走**文件或任务板描述**——消息进上下文会吃掉主会话预算，而这正是多 agent 想省的东西。

### 6.2 每个工人必须收到「自足的 work order」
`spawn` 是空对话（`dsh-subagent-spawn-in-process`：子 agent 以空对话开始，任务提示词必须自足）。work order 必带：目标产物路径、格式约束、**硬门清单**、**画布调用必须带的 `sessionId`/`workspaceId`**、以及该环节的 skill 原文摘录。

### 6.3 别让 5 个工人各读一遍 958 行 skill
每人都 `skill` 加载一次 = 958 行 × N 进各自上下文与账单。做法：Lead 在 work order 里**摘录该环节规则段**（通常 30–80 行）；全篇 skill 只有 Lead 需要读。

### 6.4 门凭据只允许一个写者
`canvas_approve`、`canvas_record_check`、`canvas_set_state`：**只有 Lead**。理由不是权限（代码不拦），而是**可审计性**——`approvals.by` 与 `selfCheck.by` 都是硬编码字符串，多写者之后无法回答「这刀谁批的」。

### 6.5 内容哈希自锁，多 agent 会放大它
渲染期间**冻结镜头表与分镜**。改动排队到本集渲完统一处理，并预期触发一次全量重批。

### 6.6 连续 deny 降级：多 agent 的免费后门
所有非批准门都在同 agent 连续 2–3 次 deny 后**静默放行**，且计数**按 agent id 分开记** ⇒ 换一个 agent 重试 = 送一份新配额。规则：**有 deny 就回 Lead 修，不换 agent 重试**；deny 原因原样带回。

### 6.7 失败处理
- 工人卡住：`wait_agent` → `list_agents` → `interrupt_agent`（仅 Lead）；
- 工人产出不合格：**改 work order 重派**，不要让 Lead 顺手改（那会把并行收益吃回去）；
- 渲染失败：按 skill 的失败梯度（改锚点 / 缩时长 / 降档 / 简化动作），**不要并发换 agent 重试**。

### 6.8 信任模型：门挡流程，不挡人
这是本次调研最需要被决策者看到的一条：

- 任何会话都能写任何 `sessionId` 的画布，也能**替 Lead 写批准与自检**（无身份记载）；
- `flow='free'` 一键关 plan/shot/production/approval 四门（副作用只是清空批准）；
- `shotGate='off'` **不在 `BREAKING_FIELDS`** ⇒ 关掉自检门**不作废任何批准、不留任何痕迹**；
- `POST /api/generate/*` 只过配置门，**绕过其余四门**；
- 所有门在异常时 `return next()` 放行。

⇒ **五道门在「团队都诚实」时有用，在「有一个 agent 想抄近路」时几乎无用。** 所以方案必须依赖：① 团队规矩（§4.4 红线）；② Lead 在 `approvals.note` 里手写 agent 名与依据（唯一的归属来源）；③ 用 `scripts/audit-session.mjs` 做**不可伪造痕迹**的抽查（它是仓库里唯一「不信任 state、去查 transcript」的机制）。

---

## 7. 落地路线图

### Phase 0（本周可做，零代码改造）— 单片跑通
1. 在 SSG 加一节「多 agent 协作（可选）」：**Lead / prompt-smith / verifier** 三角色、写租约协议、work order 模板；
2. 写 `workflow` 脚本 `shot-prompts.js`：输入镜头表行 → fan-out 写 N 份提示词库草稿 → 返回 `[{shotId, path}]`；
3. verifier 抽取协议：`extract_frame` ×3（首/中/末 + 说话窗）→ `read_image` → 固定 JSON schema（七项 checks）；
4. **度量**：同一条 90s 单片，A（现状串行）/ B（P0 流水）各跑一次，记 `GPU 墙钟 / LLM 墙钟 / 人工卡次数 / 重渲镜数`。

### Phase 1（系列层，零代码改造）— 包工厂
5. `workflow` 脚本 `package-factory.js`：按集 fan-out 建包 + 自跑 `validate-episode-package.mjs`，输出缺陷清单；
6. 「13 项生产参数」做成 work order 常量块（防漂移）；
7. **不并发写 state** —— Lead 收结果后逐集 `write`。

### Phase 2（插件侧改造，改动都很小，解锁更大并行）

| 改动 | 位置 | 解锁什么 |
|---|---|---|
| **画布写租约 / rev + CAS**：`project.json` 加 `rev`，写前比对、冲突重读重放 | `lib/index.js:666-712` | 工人可直接写同一画布而不再丢节点 |
| **`approvals.by` / `selfCheck.by` 记 agent id**（现在是硬编码字符串） | `lib:6566`、`lib:6645/6656/6664/6682` | 多 agent 可审计「谁批的」 |
| **`shotGate` 改 per-shot 或加 `window` 档**（只挡被依赖的镜） | `lib:5214-5268` | 链首并行提交真正可用 |
| **`shotGate` 进 `BREAKING_FIELDS`**（现在是静默降门） | `lib:743-746` | 「偷偷关自检」变可见 |
| **`production-state.json` 拆字段 + 写锁**（`next` → `nextStage`/`currentEpisode`） | `lib:4776-4865` | 集并行不再互相踩 |
| **`library.json` 原子写**（tmp+rename） | `lib/assets.js:80-83` | 消除「库看起来没了」 |
| **ComfyUI `/interrupt` + 队列感知**（排队时间不计入超时） | `lib:337-377` | 超时不再白烧 GPU |

### Phase 3（可选）— 编排脚本化
把 Phase 0/1 的三角色固化成 `workflow` 脚本集（`shot-prompts` / `package-factory` / `episode-review`）。日常仍用 teammate + 任务板（`workflow` 只回最终 JSON、中途不可 steer）。

---

## 8. 度量方案

| 指标 | 现状基线 | 目标 | 采集方式 |
|---|---|---|---|
| 端到端墙钟 | 单集 70 min（原生） | −15%~25%（文本层被 GPU 等待吸收） | 会话时间戳 / `costMinutes` |
| 渲染间隙 | 未知（渲染之间夹着 LLM 往返） | < 30s | 渲染调用时间戳差 |
| 人工卡次数 | 单集 3 张（系列）/ 单片 ~6 张 | **不增加**（硬约束） | `ask_user_question` 计数 |
| 重渲镜数 / 总镜数 | 未取证 | 不上升 | `rework` 字段 |
| Lead 上下文峰值 | 未取证 | 下降（文本层外移） | 会话 token |
| 门被降级放行次数 | 0 | **0**（出现即记录） | `audit-session` |
| 画布丢节点次数 | 0 | **0** | `canvas_list_nodes` 与孤儿媒体比对 |

**A/B 方法**：同一条 90s 单片脚本跑 A/B，固定 seed 与档位，比较墙钟与重渲率；样本 ≥3 条（单条噪声来自抽卡）。

---

## 9. 风险与回退

| 风险 | 触发条件 | 回退 |
|---|---|---|
| 画布丢节点 | 两个写者重叠 / 渲染期间有人写 | 立即停写，`canvas_list_nodes` 与 `canvas/<sid>/` 媒体比对找孤儿；从快照恢复；租约协议写进 skill 正文 |
| 批准被并发失效 | 工人改了镜头表/分镜 | 渲完再改；已失效就重跑 5.5 并重批 |
| 门被降级放行 | 多 agent 撞门 / 换 agent 重试 | 有 deny 就回 Lead 修；不换 agent |
| 成本翻倍 | 每个工人都读全量 skill | work order 摘录；只让 Lead 读全篇 |
| 产出不同步 | 工人在旧版镜头表上工作 | work order 里钉住表的内容哈希 / 版本号，交付时校验 |
| 人工卡变多（集并行） | 每集会话都要重批资产 | 先只让 1–2 集并行；批准按集批量合并 |
| 审计失真 | 多 agent 代批 | 只在 Lead 落账；`approvals.note` 写 agent 名与依据 |

---

## 10. 两个可直接用的模板

### 10.1 work order（派活文本，`spawn_teammate` / `send_message` 都用它）

```markdown
【任务】写 S07–S12 六镜的分档提示词库草稿，落文件，不碰画布。
【画布】Lead sessionId=<sid>；workspaceId=<wid>。
        若需读画布：canvas_list_nodes({sessionId:"<sid>", workspaceId:"<wid>"})
        **不传参读到的是你自己的空画布**。
【输入】镜头表节点 id=<nodeId>（只读）。权威台词逐字抄自表中「对白/字幕」列。
【硬门（违反会被代码门 deny）】
  1) 台词/字幕必须与表内**逐字一致**；
  2) 三档（fast/balanced/quality）写**同一份**完整 quality 文本，逐字一致；
  3) H3 段名行格式必须是 `段名:`（冒号结尾）；
  4) 不准自创 Sxx 编号；新镜必须先由 Lead 落表。
【产物】/tmp/shot-prompts/S07.md … S12.md（每文件含三段）
【自检】交付前用 diff 比对「表内台词」与「提示词内台词」，逐镜列出差异，无差异再回。
【禁止】不调 comfy_*、不调 canvas_approve、不调 canvas_set_state、不调 canvas_record_check。
```

### 10.2 verifier 的返回契约（固定 schema）

```json
{
  "shotId": "S07",
  "nodeId": "<video node id>",
  "frames": ["<img id 首>", "<img id 中>", "<img id 末>"],
  "verdict": "pass | fail",
  "checks": {
    "plan": "pass|fail|na",
    "character": "pass|fail|na",
    "lipsync": "pass|fail|na",
    "subtitle": "pass|fail|na",
    "contamination": "pass|fail|na",
    "audio": "na",
    "style": "pass|fail|na"
  },
  "notes": "一句话说明；fail 时必须给出可执行修法（改锚点/改台词/降档/重渲）",
  "evidence": "每帧对应看到的具体特征（不写「看起来不错」）"
}
```

> Lead 收到后：`verdict=pass` → `canvas_record_check(pass, frames=..., checks=...)`；`fail` → 按 `notes` 的修法重渲本镜（**复用 nodeId**，不受门限制）。

---

## 11. 附录：证据索引

| 主题 | 出处 |
|---|---|
| STEP 0–8 全表 / 门 × 触发矩阵 | [a §1](analysis/multi-agent/a-ssg-pipeline.md) |
| 步间依赖 D/W/N、可交错 / 必须串行、内容哈希自锁 | [a §2](analysis/multi-agent/a-ssg-pipeline.md) |
| 单步内部并行度与成本 | [a §3](analysis/multi-agent/a-ssg-pipeline.md) |
| 门 3 位置与阻塞、per-shot vs batch | [a §4](analysis/multi-agent/a-ssg-pipeline.md) |
| 不可并行清单（画布 / 门凭据 / GPU / 语义连锁） | [a §5](analysis/multi-agent/a-ssg-pipeline.md) |
| PROD 六阶段、stage 七态、制片门 5 项 | [b §1](analysis/multi-agent/b-series-layer.md) |
| 集制作包字段级契约、校验器实检项 | [b §2](analysis/multi-agent/b-series-layer.md) |
| 剧本层 fan-out 面与三个不变量 | [b §3](analysis/multi-agent/b-series-layer.md) |
| 跨集写冲突矩阵、`next` 双语义 | [b §4](analysis/multi-agent/b-series-layer.md) |
| 台账与样片集闸门 | [b §5](analysis/multi-agent/b-series-layer.md) |
| 画布归属 / sessionId 解析 / 无归属校验 | [c §1](analysis/multi-agent/c-code-constraints.md) |
| 写锁与丢更新、library 非原子写 | [c §2](analysis/multi-agent/c-code-constraints.md) |
| 六道门判定、breakingRev、四个旁路 | [c §3](analysis/multi-agent/c-code-constraints.md) |
| ComfyUI 单槽 FIFO、15 min 超时、无 /interrupt | [c §4](analysis/multi-agent/c-code-constraints.md) |
| 共享 vs 隔离资源表 | [c §5、§7](analysis/multi-agent/c-code-constraints.md) |
| DSH 多 agent 原语 | `@deepseek-ai/dsh-experimental-tool-agent-team`、`dsh-tool-workflow`、`dsh-subagent-spawn-in-process` 的 README |

**最关键的 6 条未取证（做方案时必须回填）**

| # | 待核 | 为什么重要 |
|---|---|---|
| 1 | 并发写画布是否真丢节点（代码可推，未实测） | 决定写租约是「保险」还是「必需」 |
| 2 | 子 agent 的 `cwd` 是否恒等于 Lead 的 `cwd` | 决定传 `sessionId` 够不够，还是必须同时传 `workspaceId` |
| 3 | 两个 render 并发的端到端实测（排队时间 / 是否超时 / 是否丢节点） | 决定「并行渲染」是否永远排除 |
| 4 | ComfyUI 排队时间是否真的把 15 min 预算烧穿 | 决定长片/2K 路线是否要预留队列预算 |
| 5 | 试镜片段 `shot=true` 是否在真实会话里挡住后续视频 | 决定 STEP 3.5 能否与 STEP 4 交错 |
| 6 | 宿主是否给长工具调用设了上限（会否在 15 min 前掐断渲染） | 决定 quality 档 397s × 队列的安全性 |
