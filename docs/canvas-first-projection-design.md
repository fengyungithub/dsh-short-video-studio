# 画布优先：skill 投影与回写机制（研究方案）

> 日期：2026-11-27 ｜ 状态：**P0/P1 已落地（novel-storyboard 试点），P2 待迁移** ｜ 试点：`novel-storyboard`
> 依据：三份代码审计（静态读码 + 小实验），原始笔记见 `.tmp-research/canvas-first/`：
> `skill-audit.md`（skill 侧）、`sync-audit.md`（编辑/回写链路）、`docs-audit.md`（既有决策与未决问题）。
> 本文只回答四件事：**怎么让 skill 稳定产出画布节点、怎么在画布上改、怎么同步回 JSON、skill 与画布各管什么。**

---

## 0. 结论速览

### 0.1 问题不是「没有 canvas_put」，而是链路四段同时断了

| 段 | 设计意图 | 现状 | 直接后果 |
|---|---|---|---|
| **安装** | skill 自带 `canvas.json` + SKILL.md 画布章 | `~/.dsh/skills/novel-*` 里 **6 份 `canvas.json` 全部 MISSING**，SKILL.md 里「画布」**0 次** | Agent 加载的那份 skill 根本不知道画布存在 |
| **投影** | 每个 STEP 结束把产物写成节点 | `canvas.json` **没有任何插件代码读取**；唯一执行器 `scripts/apply-canvas-spec.mjs` 是离线脚本；SKILL.md 的画布章在**文末附录**，不在 STEP 里 | 运行时没有任何一步会调 `canvas_put`；靠 AI 记得，等于靠不住 |
| **编辑** | 人改 `params.values` → 自动回写 | 前端 **`editable` / `values` / `dirty` 全仓 0 命中**；文本编辑只发 `{content}` | 人改的是 `content`，回写读的是 `values`，两条平行线 |
| **回写** | `source` 坐标 + 数据集注册 → 写 JSON | `project.datasets` **没有生产写入口**（`registerDataset` 只 import 从未调用）；`baseHash` 从不写入；多字段节点把**整段 content 写进每个字段** | 回写静默跳过或写错；冲突检测是死代码 |

所以用户看到的现象——**skill 生成了 JSON / report.html，画布上没有节点**——不是某一个 bug，是「声明 → 执行 → 编辑 → 回写」四段都缺了生产级实现。

### 0.2 五个决策（本方案的核心）

- **D1 · 单一真相，两种界面**：JSON 是机读真相（skill 的 validate / render / 生成都读它）；画布是**人读写的那一份视图 + 账本**。`content` 永远只是渲染视图，**不作为回写载体**。
- **D2 · 字段级，而不是节点级**：一个节点可以展示 N 个字段，但**每个可编辑字段各自映射到一个 JSON 坐标**，回写按字段进行；`values` 只是画布侧的当前值（不是第二真相，`base` 记录上次同步基线）。这解决「多字段节点把一段 content 写进所有字段」的硬伤。
- **D3 · skill 产 plan，插件只 apply**：运行时由 **skill 自己的脚本**生成 `canvas-plan.json`（确定性、可测试），插件 `canvas_apply` 只做校验 / 注册数据集 / 幂等 upsert / 差分 / 事务。`canvas.json` 退化为**人读契约 + lint 输入**，插件不做模板引擎、不解析片型 JSON。
- **D4 · 字段级归属 + 三方合并**：人改过的字段归人，skill 重跑不覆盖；skill 改的只读字段归 skill；**两边都改才冲突（409）**，绝不无条件覆盖、也不整条拒绝。用 `baseHash(字段) + rev` 做三方判定。
- **D5 · 节点类型收敛到 5 个基础 + 布局预设**：`text / record / table / media(image|video|audio) / page`。`stage` / `character` 降为 `record` 的布局预设，**不再为每个片型新增 kind**；新需求优先用「字段类型 / 布局 / 报告」表达。

一句话：**skill 生产 plan，画布生产编辑，插件生产一致性。**

### 0.3 验证状态（先说清楚这份方案的证据强度）

- 本文的现状结论来自**静态读码 + 一次纯函数小实验**，不是全链路活实验。其中「`project.datasets` 在真实宿主里为空 → 回写静默跳过」是最关键的一条，**P0 第一件事应是用一个全新会话做活验证**：写 1 个带 `source` 的节点 → 在 UI 改字段 → 看 JSON 是否变化。
- 机制部分（plan / 三方合并 / 字段卡）是设计，**尚未实现**；§6 的 10 条剧本是它的验收标准，每条都可自动断言。
- 审计原文：`.tmp-research/canvas-first/{skill,sync,docs}-audit.md`（临时目录，未提交）。

---

## 1. 现状取证：四段断裂

> 本节只列与「画布优先」直接相关的事实；完整证据链见三份审计。

### 1.1 已经有的东西（不是从零开始）

- 数据层骨架：`lib/dataset.js` 已有 JSON Pointer 读写（`getPath/setPath`）、原子写（`writeDataset`）、数据集注册（`registerDataset`）、脏判定（`dirtyFieldsOf`）、冲突检测（`detectConflicts`）。
- 节点骨架：`canvas_put` 支持 `kind/title/group/content/editable/readonly/values/source/meta/depends_on`，按 `(title, group)` 幂等；`canvas_pull` 能返回 `params.values`。
- 声明骨架：六个自带 skill 有 `canvas.json`，声明的节点数与 `docs/canvas-projection-spec.md` 的 48 个节点**数量对得上**。
- 参考执行器：`scripts/apply-canvas-spec.mjs` 能把声明跑成节点（离线）。

**结论：缺的不是「概念」，是「生产链路」。**

### 1.2 断点 A · 安装面：Agent 加载的 skill 里没有画布

| 事实 | 证据 |
|---|---|
| 已安装副本缺 `canvas.json` | `~/.dsh/skills/novel-{outline,characters,art,script,staging,storyboard}/canvas.json` 全部 MISSING |
| 已安装副本 SKILL.md 不含画布章 | 六份 SKILL.md 里「画布」出现次数 **0**（只有无关的 `skill-dryrun-debugger` 命中） |
| 为什么没同步 | 开发态（有 `.git`）默认跳过同步：`lib/index.js:11326`；老安装戳没有 `contentHash`，一律按「用户改过」保守不覆盖：`lib/index.js:11240-11248` |

⇒ 即使把 SKILL.md 写得再好，**用户机器上加载的仍是旧版**。这是「skill 不产节点」的第一层原因，且与代码质量无关。

### 1.3 断点 B · 投影面：声明没有运行时执行者

| 事实 | 证据 |
|---|---|
| 插件从不读 `canvas.json` | `grep -rln 'canvas\.json' lib/ studio/` = **0 命中** |
| 唯一执行器是离线脚本 | `scripts/apply-canvas-spec.mjs`；它有 `--session` 前置条件，靠 `import('../lib/index.js')` 直接调工具，且**直接改写 `project.json` 注册数据集**（`:243-254`） |
| SKILL.md 的画布章在附录 | `novel-outline:146`、`novel-storyboard:161` 等，**没有任何 `### Step` 段落提到画布**；收尾「最终落地」目录树只列 json/md/html |
| 报告节点静默丢失 | `apply-canvas-spec.mjs:141-143` 找不到 HTML 就 `continue`；实跑 48 声明 → **43 节点**，缺的 5 个全是报告 |
| 声明本身有错 | 6 个 skill 里有 **4 个**的 `step` 指向不存在的 STEP（storyboard 写 Step 6/8，实际只有 0–4；另有 1 个步骤号存在但时机错）；执行器也不读 `step` |
| 零测试 | 没有任何测试引用 `canvas.json`；`scripts/skill-check.mjs` 只查 `gates.json`，对缺 `canvas.json` 零意见 |

⇒ 「投影」目前是一条**靠 AI 自觉、靠离线脚本兜底**的旁路，不是机制。

### 1.4 断点 C · 编辑面：画布上没有人能改字段

| 事实 | 证据 |
|---|---|
| 前端从不渲染 `editable` / `values` | `studio/app.js` 里 `editable` / `readonly` / `values` 均 **0 命中**（`dirty` 唯一命中是 CSS class） |
| 文本编辑只发 `content` | `startEdit` → `updateNode(id, { content })`：`studio/app.js:1890-1906` |
| `content` 是多字段的有损合并 | `EP01 梗概`：`content` 是「开场钩子 / 梗概 / 结尾悬念」合并的 markdown，`values` 是 3 个离散字段；**没有解析器能拆回去** |
| 回写按钮只服务图片提示词 | `appendPromptEditor` 仅在 `kind=image && params.prompt` 时挂载：`studio/app.js:503-542`；text/table/stage/character 没有回写入口 |
| 复合节点改的是另一套数据 | `stage` 改 `params.data.places`（`:218-225`）、`character` 改 `params.data.layers/prompt`（`:455-497`），与 `source.fields` 不相交 |

⇒ 即使节点写对了，**人也只能整段改 `content`**，改完既不进 `values`，也不回 JSON。

### 1.5 断点 D · 回写面：数据集悬空 + 多字段写错

| 事实 | 证据 |
|---|---|
| 数据集无生产注册入口 | `registerDataset`（`lib/dataset.js:183`）在 `lib/index.js:43` 被 import，**从未调用**；全仓唯一写入者是离线脚本 |
| 未注册时静默跳过 | `POST /canvas/node` 的自动回写：`const ds = datasetOf(...); if (ds) {…}`，**无 else、无 warning**：`lib/index.js:10693-10695` |
| 按钮回写直接 400 | `/canvas/writeback-node`：`if (!ds) throw HttpError(400, '未知数据集')`：`lib/index.js:10570-10571` |
| `baseHash` 从不写入 | `putNodeInProject` 重建 `source` 只存 `{dataset, path, fields}`：`lib/index.js:4049-4055`；`dirtyFieldsOf` 因 `!baseHash` 永远早退 |
| 多字段回写语义错误 | `applyEditsToJson` 把**同一个 content 写进每个 field**：`lib/dataset.js:251-282`；执行器遇到带点号字段连 `values` 都不生成：`apply-canvas-spec.mjs:174` |
| 冲突检测是死代码 | `detectConflicts` / `collectCanvasEdits` / `applyEditsToJson` 未被业务调用；且 `detectConflicts` 用 `ds.name`（`dataset` 无此键）恒返回空 |
| 现有测试假绿 | `smoke-canvas-api.mjs` 用 `canvas_put(values=...)` 冒充「人改」，恰好绕过缺失的 UI 段 |

**真实分布**：66 个会话中 21 个有 `params.source`，**只有 2 个**注册了 `project.datasets`——其余节点的 `source` 全部悬空。

### 1.6 以 `novel-storyboard` 走一遍（为什么它最适合试点）

真实结构（`skills/novel-storyboard/examples/渡口-storyboard.json`）：

```
episodes[0].segments[0] = {
  id: "E01-01", sceneIndex: 1,
  cuts: [ { seconds, size, camera, characters, props, frame, shot, lens, ... } × 10 ],
  h3Prompt: "How the reference pictures align… [Shot 1] …",
  blocking: "…", soundscape: "…", music: "…"
}
```

声明（`skills/novel-storyboard/canvas.json`）说：每段一个 `text` 节点，`fields=[h3Prompt, blocking, soundscape, music]`，正文里再拼一个只读的 `_cutLines`。

| 环节 | 应该发生 | 实际 |
|---|---|---|
| Step 2 出 JSON | 生成 10 个段节点 + source 坐标 | 没有执行者；AI 看不到画布章 |
| Step 3 validate | 读画布人改后的字段 | `canvas_pull` 只返回旧 `values`，且没人写 `values` |
| Step 4 报告 | 1 个 report 节点 | 离线脚本找不到 HTML 就静默丢；实跑 10 段但没有报告 |
| 编辑 h3Prompt | 字段编辑器 → 写回 `episodes[0].segments[0].h3Prompt` | UI 只能改整段 `content`；改了也不回写 |
| 段卡与视频 | 文档说「段卡 = 视频节点」 | 声明是 `text`，而 `putNodeInProject` **禁止改 kind**，文本卡与视频节点会变成两张 |

⇒ storyboard 同时暴露了**投影、字段、报告、kind 归属**四个问题，是最有代表性的试点。

---

## 2. 边界：skill 与画布各管什么

### 2.1 三层职责（在既有四层架构上细化）

| 层 | 拥有 | 明确不做 |
|---|---|---|
| **skill** | 产物结构（段/切/场）、JSON 真相、业务校验与门、提示词与生成时机、**投影计划（plan）**、派生计算（如 H3 对齐指令） | 不写 `project.json`；不定义节点 kind；不做同步/冲突；不手搓节点 id |
| **画布（插件）** | 节点 schema 与存储、渲染、字段编辑器、编辑传输、**同步引擎（base/rev/冲突）**、依赖与失效、批准账本、导出/送达 | **不解析片型 JSON 的业务含义**；不决定粒度与流程顺序；不判断哪些门该开；不生成业务内容 |
| **契约** | `canvas-plan.json`（运行时）+ `canvas.json`（静态、人读、lint）+ `source` 坐标 + 字段 schema | —— |

关键区分（对既有 Q-C 的修正）：

> **「插件不解析 JSON 结构」≠「插件不能寻址」。**
> 插件必须实现 JSON Pointer 的读写（已有），否则回写无从下手；真正的边界是：**插件不需要知道 `episodes[].segments[].h3Prompt` 是什么业务含义，只要按给定路径读写一个值。**

### 2.2 四条不变量

1. **单一真相**：任何字段的值只有一个真相源（JSON）；画布上显示的是视图，不是第二份数据。
2. **字段级归属**：`editable` 字段一旦被人工修改（`dirty`），就归人；`readonly` 字段归 skill；两边都改才冲突。
3. **可逆**：任何投影都能从 JSON 重建；任何人工编辑都能定位到唯一 JSON 坐标；重建不产生重复节点。
4. **可审计**：每次回写记录 `{节点, 字段, 旧值, 新值, 时间, 数据集 rev}`；`project.json` 是账本，不丢节点（孤儿只标记）。

### 2.3 粒度判据（skill 决定，但有预算）

文档说「skill 决定粒度」，但新 skill 接入时缺可执行判据。建议写成四条：

1. **一个节点 = 人一次审阅/决定的最小单元**（一段、一场、一个角色、一份报告）。
2. **一次生成一个节点**：段 / 片段 / 角色图 / 场景图各一个；段内的切、节拍内嵌（不单独建节点）。
3. **派生内容不单独建节点**：切、节拍、对齐指令内嵌在段卡里（只读列表/派生字段）。
4. **节点数预算**：单画布 > 60 个节点时，必须用分组折叠 + 只读汇总（报告/表格）控制首屏长度；预算超了先合并只读项，而不是让 skill 少投影。

> 一句话：**粒度归 skill，画布给预算与折叠手段。** 画布不替 skill 决定「段还是切」，但可以用「一屏能否扫完」否决一个过细的投影。

### 2.4 反模式（本次审计中已经出现过的）

- ❌ 每个片型新增一种 `kind`（`stage`、`character` 已走在这条路上）→ 上传/入库/PDF/送达/分组每个分支都要跟着改。
- ❌ 用 `content` 当回写载体（多字段有损合并，无法拆回）。
- ❌ 用 `(title, group)` 当幂等键（改标题就重复；段号一变换一批新节点）。
- ❌ 让 AI 手写 48 个节点（模板插值、路径拼接、字段名全靠即兴，且无测试）。
- ❌ 插件执行 skill 的模板（`each` / `{{}}` / `_flowLines`）→ 片型知识漏进插件，且与 skill 脚本形成两套执行者。
- ❌ 报告与字段卡双份可编辑（报告只读，改数据只走字段卡）。

---

## 3. 数据与同步模型

### 3.1 节点上的同步元数据

```jsonc
{
  "id": "…", "kind": "record", "title": "E01-01 分镜段", "group": "⑥ 分镜",
  "params": {
    "key": "storyboard:episodes[0].segments[0]",   // 幂等键（稳定，不用 title）
    "source": { "dataset": "storyboard", "path": "episodes[0].segments[0]" },
    "fields": [
      { "key": "h3Prompt", "label": "H3 视频提示词", "type": "markdown",
        "path": "h3Prompt", "editable": true, "rows": 14 },
      { "key": "blocking", "label": "开场走位", "type": "text", "path": "blocking", "editable": true },
      { "key": "cuts", "label": "本段的切", "type": "list", "path": "cuts", "editable": false,
        "item": { "title": "#{{index}} · {{size}} / {{camera}} / {{seconds}}s", "body": "{{frame}}" } },
      { "key": "duration", "label": "总时长", "type": "derived", "editable": false,
        "derive": "sum(cuts[].seconds)" }
    ],
    "values": { "h3Prompt": "…", "blocking": "…" },      // 画布侧当前值（不是第二真相）
    "base":   { "h3Prompt": { "hash": "sha256:…", "rev": 7 },
                "blocking": { "hash": "sha256:…", "rev": 7 } },  // 上次同步基线
    "dirty":  ["h3Prompt"],                               // 人改过、尚未回写的字段
    "layout": "segment"                                   // 布局预设（渲染用）
  }
}
```

约定：

- `fields[].path` 是**相对于 `source.path`** 的 JSON 路径（支持 `persona.appearance` 点号 / `/a/b` 指针）。
- `values` 只存**当前值**；`base` 只存**基线指纹**；`dirty` 只存**字段名**。
- `readonly` / `derived` 字段不进 `values`（或进了也不回写），重投影时无条件刷新。
- 数组/对象字段的 `value` 就是数组/对象本身；**不允许**把它 stringify 后再比较（现有 `String()` 比较会把对象判成「没变」）。

### 3.2 三方合并（替代「画布无条件优先」）

对每个可编辑字段，维护三个值：`base`（上次同步）、`canvas`（画布当前）、`json`（JSON 当前/plan 新值）。

| base↔json | canvas↔base | 判定 | 动作 |
|---|---|---|---|
| 相同 | 相同 | 无变化 | 不动 |
| 相同 | 不同 | **画布改过** | 画布赢：写回 JSON，更新 `base`，清 `dirty` |
| 不同 | 相同 | **JSON/skill 改过** | JSON 赢：刷新画布值，更新 `base` |
| 不同 | 不同且 canvas==json | 两边改成一样 | 视为一致，更新 `base` |
| 不同 | 不同且 canvas!=json | **冲突** | 拒绝自动合并，返回 409 + 三方值，等人工选 |
| `base` 缺失（老节点） | —— | 不可判定 | 有 `dirty` 按画布赢；否则按 JSON 赢，并补 `base` |

这条规则同时解决两个矛盾：

- 既有 Q-E「两边都改 → 拒绝」太粗（会把「人改 A 字段、skill 改 B 字段」也拒掉）；
- v1.23「画布无条件优先」太粗暴（会静默吞掉 skill 的重新生成）。

### 3.3 三条写路径

```
① 投影（skill 重跑）：
   skill 脚本 → canvas-plan.json → canvas_apply
   插件读 JSON + plan，按 §3.2 逐字段合并；dirty 字段保留并写回 JSON；
   干净字段用 plan/JSON 刷新；冲突进返回值，不写盘。

② 人工编辑：
   画布字段编辑器 → PATCH /canvas/node/:id/fields
   { changes:[{field, value}], baseRev }
   插件校验 editable、JSON 路径存在、字段 baseHash 未变；
   变 → 事务写 JSON（rev+1）+ 更新 values/base + 清 dirty；
   不变 → 409 {field, base, canvas, json}。

③ skill 读回（validate 前）：
   canvas_pull({ apply:true })
   把 dirty 字段按 ② 的规则提交，返回最新 values 快照；
   validate / render 读的是「人改后的 JSON」。
```

**关键点**：`canvas_pull` 必须能**写**，不能只读——否则 validate 永远校验的是投影时的旧快照。建议保留只读模式（`apply:false`）给「预览」。

### 3.4 结构性变化（增删、重排、孤儿）

| 变化 | 处理 |
|---|---|
| 新增段/场/角色 | plan 里出现新 `key` → 建节点（`action:created`） |
| 删除段/场 | plan 里消失 → 节点标 `params.orphaned=true`、`status='stale'`，**不删**；列表折叠到「作废」区 |
| 重排 | plan 的 `order` 只作用于本计划的节点；不动其他节点 |
| 改标题 | `key` 不变 → 原地更新标题，不产生新节点 |
| 报告 HTML 缺失 | **报错**（`ok:false`），不再静默 `continue`；除非 plan 显式 `optional:true` |
| 数据集文件被外部改写 | 用 `sha256` 检测；clean 字段跟随，dirty 字段进冲突 |

**第一期不做结构编辑**：画布只改字段值，不提供「新增/删除段」按钮。结构变更必须走 skill（重新生成 plan），否则「段/切」的业务约束（时长、节拍认领）会被绕开。

### 3.5 批准与失效

- 批准对象从「整份表/整条片子」细化为 **`{dataset, rev, fieldsHash}`**：任何可编辑字段被改 → 对应批准失效（`stale` 角标），需要重新确认。
- 这比现在的「按 content 哈希」准确：改一个标点也会失效，但改只读派生字段不会。
- `project.json` 是账本：节点 / 批准 / 审计 / `base` 都持久化；成片只是产物。

---

## 4. 画布应提供的基础节点类型

### 4.1 五个基础类型 + 媒体子类

| kind | 是什么（存什么） | 编辑态 | `source` 语义 | 典型用途 |
|---|---|---|---|---|
| `text` | 单正文（markdown） | `inline`（整段） | 回写锚点（`fields` 恰好 1 个） | 简报、说明、报告文字、审核意见 |
| `record` | **结构化记录**（fields + values） | `form`（按字段） | 回写锚点（每字段一个坐标） | 角色卡、场景卡、道具卡、分集梗概、场次卡、段卡 |
| `table` | 表格 | `inline`；单元格第二期 | 失效锚点 | 镜头表、汇总表、批次单 |
| `image` / `video` / `audio` | 媒体产物 | 提示词字段（可选） | 失效锚点（无正文） | 角色图、分镜图、片段、BGM |
| `page` | HTML 嵌入（iframe） | 只读 | 无 | skill 的报告、评审页 |

**编辑态与类型正交**：

- `form` 只是 `record` 的默认编辑态（`params.editor = "form"`），**不是节点类型**；没有 fields 的节点用 inline 编辑，有 fields 的节点用表单编辑。
- `record` 节点的 `content` 只是**导出视图**（给 PDF / 飞书 / 复制用），由 plan 里的 `render` 或插件按字段拼接生成；**永远不作为回写载体**。改数据只走字段。
- `text` 节点的正文就是它唯一的可编辑字段：`content` ↔ `values.content`（投影时同步），回写仍走字段协议，不靠解析 `content`。

**复合节点归位**：

- `stage`（站位） = `record` + `layout:"map"`（字段是 `places`，平面图由 layout 渲染）。
- `character` = `record` + `layout:"gallery"`（字段是 `views` 媒体列表 + 分层字段）。
- 两者保留为**兼容 kind**（已有节点不迁移），新节点一律用 `record + layout`，避免再扩散 kind。

### 4.2 字段编辑器类型（画布的编辑原语）

| type | 控件 | 值类型 | 可回写 |
|---|---|---|---|
| `text` | 单行/多行输入 | string | ✅ |
| `markdown` | 多行 + 预览 | string | ✅ |
| `number` | 数字框 | number | ✅ |
| `select` | 下拉（枚举在 plan 里声明） | string | ✅ |
| `toggle` | 开关 | boolean | ✅ |
| `lines` | 逐行编辑（一行一项） | string[] | ✅ |
| `list` | 只读行渲染（item 模板） | object[] | 第一期 ❌，第二期结构化表格 |
| `media` / `mediaList` | 图片/视频槽 | string / string[] | 由生成流程写，不手填 |
| `derived` | 只读文本 | 计算值 | ❌ |

**规则**：`type` 未知 → 一律只读渲染 + 「不支持编辑」提示，**不猜**。数组字段（`cuts`、`flow`）第一期只读；第二期给 `list` 配逐行编辑器（改一行 → 回写该元素），**不允许**用一个大 textarea 改整个数组。

### 4.3 布局预设（渲染层，不是新 kind）

| layout | 视觉 | 复用 |
|---|---|---|
| `default` | 字段纵向排列 | 段卡、梗概 |
| `map` | 平面图 + 字段 | 站位 |
| `gallery` | 媒体网格 + 字段 | 角色卡、场景卡 |
| `segment` | 提示词大区 + 切列表 + 只读指标（时长/镜头数） | 分镜段卡 |
| `report` | 整块 iframe | 报告 |

布局只决定「字段怎么摆」，不改变存储与同步；新增布局不需要改同步引擎。

### 4.4 为什么不做「每个片型一个 kind」

`stage` / `character` 已经证明代价：每个新 kind 都要在后端 `PUT_KINDS`、`putNodeInProject`、前端渲染、上传、入库、PDF 导出、飞书送达、分组折叠各写一遍。而它们的共同点只是「字段 + 布局 + 媒体槽」——用 `record` + `layout` 就能表达。

**判据**：只有当一种节点需要**全新的存储形态或交互范式**（如 3D 预览、时间轴拖拽）时，才考虑新增 kind；否则用字段类型 / 布局 / 报告。

**不新增的 kind**：`group`（分组是节点元数据）、`comment`（审核意见 = `text` + `meta.kind='comment'`）、`list`（= `record` 的 `list` 字段）、`timeline`（= `record` 的 `layout`）。

### 4.5 storyboard 段卡：`record`，视频作为字段

文档里「段卡 = 视频节点」与声明里的 `text` 冲突，而 `putNodeInProject` 禁止改 kind。本方案的归属：

```
一个段 = 一个 record 节点（key=storyboard:…，layout=segment）
  ├─ fields: h3Prompt / blocking / soundscape / music（可编辑）
  ├─ fields: cuts（只读列表）、duration（派生）
  ├─ fields: clip（media，视频产物生成后回填；渲染在卡内）
  └─ 不新增视频节点：避免「文本卡 + 视频卡」两张
```

**理由**：用户在画布上审的是「这一段」，视频是它的产物属性；一张卡 = 一个审阅单元。若未来需要视频独立参与拼接/资产库，可由 `clip` 字段携带节点/资产引用，而不是复制一张卡。

**落地注意**：现有 `comfy_generate_video` 总是新建视频节点。P0/P1 先允许「段卡 + 视频节点」并存，用 `dependsOn` 关联并在段卡内嵌播放；P2 再让生成工具识别「目标段卡的 `clip` 字段」，把产物挂上去，不再新建卡。

---

## 5. skill 如何写画布

### 5.1 两种契约，职责分清

| 契约 | 谁读 | 何时 | 内容 |
|---|---|---|---|
| `skills/<name>/canvas.json` | 人、skill 自测、`skill-check` | 开发/评审期 | **静态声明**：本 skill 有哪些节点、标题模板、字段 schema、source 模板、报告 globs、对应 STEP |
| `<输出目录>/canvas-plan.json` | 插件 `canvas_apply` | 每次运行、每个 STEP | **运行时产物**：已解析好的节点数组（values/source/fields 全部具体化） |

**插件不执行 `canvas.json` 的模板**。模板/派生逻辑在 skill 脚本里（它已经知道 `cuts` 怎么渲染、`h3Prompt` 怎么对齐），插件只消费 plan。这样只有**一个执行者**，且它可以被 skill 的 selftest 覆盖。

> 这与既有 Q-C「插件不解析 JSON 结构」一致，并补上了缺口：**解析归 skill，寻址归插件。**

> **对外部 skill 同样成立**：第三方 / 工作区里的 skill 只要能产出 `canvas-plan.json` 并调用 `canvas_apply`，就能接入画布，不需要内置到插件；插件只依赖 plan schema，不认识任何片型。

**为什么不让 AI 手写节点**（现状做法）：

| | AI 手写 `canvas_put` | 脚本产 plan |
|---|---|---|
| 48 个节点 | 每个 4 字段 + 路径 + values，数千 token，易漏易错 | 一次生成，纯函数 |
| 重跑幂等 | 靠模型记得 key/标题 | `key` 保证 |
| 错误发现 | 无（写错字段名也成功） | schema + 路径校验 + golden 测试 |
| 成本 | 每次生成都烧 token | 一次性实现，之后零模型成本 |

> 结论：**AI 只负责「调一次 apply + 核对数量」，不负责渲染 plan。**

### 5.2 `canvas-plan.json` 草案（storyboard 节选）

```jsonc
{
  "schemaVersion": 1,
  "skill": "novel-storyboard",
  "dataset": { "name": "storyboard", "path": "渡口-短剧/渡口-storyboard.json" },
  "groupOrder": ["⑥ 分镜", "⑥ 分镜报告"],
  "nodes": [
    {
      "key": "storyboard:episodes[0].segments[0]",
      "kind": "record",
      "layout": "segment",
      "title": "E01-01 分镜段",
      "group": "⑥ 分镜",
      "source": { "path": "episodes[0].segments[0]" },
      "fields": [
        { "key": "h3Prompt", "label": "H3 视频提示词", "type": "markdown", "path": "h3Prompt", "editable": true, "rows": 14 },
        { "key": "blocking", "label": "开场走位", "type": "text", "path": "blocking", "editable": true },
        { "key": "soundscape", "label": "环境声", "type": "text", "path": "soundscape", "editable": true },
        { "key": "music", "label": "音乐", "type": "text", "path": "music", "editable": true },
        { "key": "cuts", "label": "本段的切（只读）", "type": "list", "path": "cuts", "editable": false,
          "item": { "title": "#{{index}} · {{size}} / {{camera}} / {{seconds}}s", "body": "{{frame}}" } },
        { "key": "duration", "label": "总时长", "type": "derived", "editable": false, "derive": "sum(cuts[].seconds)" }
      ],
      "values": { "h3Prompt": "…", "blocking": "…", "soundscape": "…", "music": "…" },
      "dependsOn": ["scene:渡口-1", "character:C01"],
      "meta": { "episode": 1, "segment": "E01-01", "sceneIndex": 1 }
    },
    {
      "key": "storyboard:report",
      "kind": "report",
      "title": "⑥ 分镜报告",
      "group": "⑥ 分镜报告",
      "report": { "globs": ["*storyboard*-report.html", "reports/storyboard.html"], "height": 1200 },
      "meta": { "readonly": true }
    }
  ]
}
```

规则：

- `key` 必须稳定且唯一；插件优先按 `key` upsert，缺省才退回 `(title, group)` 并给 warning。
- `source.path` 必须能解析到对象；`fields[].path` 必须存在（或显式 `create:true`）。
- 报告节点找不到 HTML → `canvas_apply` 返回失败，不静默丢。
- `dependsOn` 用稳定引用（`key` 或数据集坐标），插件解析成节点 id 建边。

### 5.3 `canvas_apply` 的语义

```
canvas_apply({ planPath | plan, dryRun? })
  ① 读 plan，校验 schema / kind / 字段类型 / 路径 / 报告文件存在
  ② 注册数据集（不存在则建；存在则比对 sha256，不覆盖 JSON 内容）
  ③ 逐节点按 key upsert；计算每字段的 baseHash
  ④ 按 §3.2 三方合并：
       dirty 字段 → 保留并写回 JSON（画布赢）
       clean 字段 → 用 plan/JSON 刷新（JSON 赢）
       两边都改 → 冲突，不写盘
  ⑤ 事务提交：JSON 一次原子写 + project.json 一次原子写
  ⑥ 返回 diff：{created, updated, unchanged, conflicts, orphaned, warnings}
```

- **dry-run** 必做：先给「将创建 10 / 更新 2 / 冲突 1」的预览，人确认后再落盘。
- **幂等**：同一份 plan 跑两次 → 第二次全部 `unchanged`，零新节点。
- **批处理**：一次 plan 一次事务，不按 20 个节点切批（避免半成品画布）。
- **失败可回滚**：先写临时文件 + rename；任一步失败不落 `project.json`。

**工具面（对 skill / AI 暴露的最小集）**：

| 工具 | 方向 | 用途 |
|---|---|---|
| `canvas_apply({planPath, dryRun})` | skill → 画布 → JSON | 投影 + 三方合并；唯一的写节点入口 |
| `canvas_pull({dataset?, apply?})` | 画布 → JSON → skill | 校验/重跑前把人改字段落盘并取快照 |
| `canvas_get({group?, nodeId?})` | 读 | 核对节点数/标题/source/冲突状态 |
| `PATCH /canvas/node/:id/fields` | 画布 UI → JSON | 字段保存（内部路由，不暴露给 AI） |

> 现有 `canvas_put` 保留为底层写入口（手工调试 / 迁移用），**skill 流程只允许调 `canvas_apply`**，避免再次出现「AI 手搓节点」。

**与批准门的关系**：`canvas_apply` 是**投影**，不是生成，也不是批准。现有资产/镜头表/片段批准门约束的是「生成与定稿」，**不应拦截投影**；否则 10 段一次性投影会被「逐张卡批准」卡死。需要人确认的仍然是：生成角色图 / 渲视频 / 改表后重批。

### 5.4 步骤内嵌：以 storyboard 为例

| STEP（真实编号） | 动作 | 验收 |
|---|---|---|
| Step 2 逐集分段切镜（`SKILL.md:84`） | 脚本生成 `canvas-plan.json` → `canvas_apply` | `canvas_get` 看到 10 个段卡，标题/分组/source 正确 |
| Step 3 校验（`:101`） | `canvas_pull({apply:true})` → validate → 失败项标到节点 `params.issues` | 人改的 h3Prompt 已进 JSON，validate 用的是新值 |
| Step 4 输出与汇报（`:117`） | plan 追加报告节点 → `canvas_apply` | 报告节点存在；HTML 缺失时 apply 报错而不是静默 |

实际调用（Skill 脚本 + AI 各一步）：

```bash
# ① 脚本：JSON + plan（确定性，可被 selftest 快照）
node {baseDir}/scripts/novel-storyboard.mjs plan \
  --json 渡口-短剧/渡口-storyboard.json \
  --out  渡口-短剧/canvas-plan.json
```

```js
// ② AI：先 dry-run 看 diff，再落盘，最后核对
canvas_apply({ planPath: '渡口-短剧/canvas-plan.json', dryRun: true })
canvas_apply({ planPath: '渡口-短剧/canvas-plan.json' })
canvas_get({ group: '⑥ 分镜' })            // 断言 10 个节点
canvas_pull({ dataset: 'storyboard', apply: true })  // Step 3 前
```

**每个 STEP 的收尾固定三行**（写进 SKILL.md 正文，不是附录）：

```md
**画布**：本步产物落画布 —— 生成 `canvas-plan.json`，调 `canvas_apply`；
核对 `canvas_get` 的节点数/标题；不匹配即修复后重跑（不要手写节点）。
```

### 5.5 重跑与人工编辑

- skill 重跑前：`canvas_pull({apply:true})`，把人工改动先落到 JSON。
- skill 脚本默认**不重算已存在的可编辑字段**（把它们当输入），只重算派生/只读字段；需要重算时显式 `--reset=fields`。
- 插件在 `canvas_apply` 时仍按 §3.2 兜底：发现两边都改 → 冲突，不静默覆盖。
- 冲突解决三选一：采纳画布 / 采纳 JSON / 手工合并；解决后重跑 apply。

### 5.6 SKILL.md 必须写的六件事

1. **触发条件**与产物清单（含「画布节点」一行）。
2. **每个 STEP 结尾**的 `canvas_apply` 指令（不是文末附录）。
3. **节点粒度**：一个节点对应哪个审阅单元（段/场/角色/集）。
4. **字段表**：字段名、类型、可编辑性、对应 JSON 路径。
5. **重跑语义**：哪些字段保留人工编辑、哪些重算、冲突怎么办。
6. **验收**：`canvas_get` 的节点数/标题断言。

### 5.7 自测与 CI

- `skill-check.mjs` 扩展：`canvas.json` 的每个 `step` 必须存在；`source`/`fields` 必须能在样例 JSON 里解析；`editable` 字段必须有编辑器类型；报告 globs 必须命中（样例目录）；节点数与 spec 对账。
- skill 自己的 selftest 增加：plan 生成器的 golden 测试（输入样例 JSON → 输出 plan 快照，10 段 / 字段齐全 / key 唯一）。
- 插件 smoke：`canvas_apply` 幂等、dry-run、冲突 409、数据集注册、报告缺失报错、数组字段不误判。
- 干跑：`skill-dryrun` 跑 storyboard 全流程，断言 apply 被调用且节点数正确。

---

## 6. `novel-storyboard` 端到端验收剧本

> 这条剧本同时是 P0/P1 的验收标准；每条都可自动断言。

0. **先做一次活实验（P0 之前，半小时）**：全新会话 → `canvas_put` 写 1 个带 `source` 的节点 → 在 UI 改正文 → `git diff` 那个 JSON。
   **期望**：确认「不改」；再手工把 `datasets` 写进 `project.json` 后重复一次，确认「改」——以此证明断点确实是「注册 + content→values」，而不是别的。这条实验做完，再动代码。
1. 清空会话画布 → 跑 Step 2（样例 `渡口-storyboard.json`）→ `canvas_apply`。
   **期望**：10 个 `record` 段卡 + 0 个报告；每卡 4 个可编辑字段 + 只读 cuts；`project.datasets.storyboard` 已注册。
2. 再跑一次同样的 plan。
   **期望**：10 个 `unchanged`，0 新建。
3. 在画布改 `E01-01` 的 `h3Prompt` → 保存。
   **期望**：`storyboard.json` 的 `episodes[0].segments[0].h3Prompt` 变化；`datasets.rev +1`；节点 `dirty` 清空、`base` 更新。
4. 跑 Step 3 validate。
   **期望**：validate 读到新 h3Prompt；若对齐指令与切点不一致，报错定位到该段。
5. 手改 JSON 的 `blocking`（模拟 skill 重跑）再 `canvas_apply` 旧 plan。
   **期望**：`blocking` 刷新为 JSON 新值；`h3Prompt` 保持人工值（dirty 保留/写回）。
6. 同时改画布 `h3Prompt` 和 JSON `h3Prompt` → `canvas_apply`。
   **期望**：返回 1 个 conflict，不覆盖任何一方；画布显示三方 diff。
7. Step 4 生成报告 → `canvas_apply`。
   **期望**：1 个 report 节点；故意删掉 HTML 再跑 → `ok:false` 且错误明确。
8. 删掉 JSON 里的 `E01-10` → `canvas_apply`。
   **期望**：该节点标 `orphaned`，不删除，折叠到作废区。
9. 改 `canvas.json` 的 `step` 为不存在的 STEP → `skill-check`。
   **期望**：CI 报 blocker（防止再次写出 Step 6/8）。
10. 安装链路：新装/升级后 `~/.dsh/skills/novel-storyboard/canvas.json` 存在，SKILL.md 含画布章。
    **期望**：老安装戳能被识别并升级（或给出明确提示）。

---

## 7. 分阶段落地

### 7.0 「以画布为主」的四级成熟度（每一级都能独立上线）

| 级别 | 人怎么用画布 | 机器怎么用 JSON | 对应期 |
|---|---|---|---|
| **L0 只读一览** | 画布上看节点、点开报告；不能改 | skill 照旧读写 JSON；投影只做展示 | P0 |
| **L1 字段编辑** | 在画布改字段，自动回写；冲突可见 | validate / render 读回写后的 JSON | P1 |
| **L2 画布为主** | 审阅、改词、批准都在画布完成；报告降级为导出/分享 | skill 重跑先 pull，人工字段不覆盖 | P2 |
| **L3 结构编辑** | 画布上增删/重排段与切（仍走 skill 校验） | plan 差分处理结构变化 | P3（按需） |

**迁移原则**：每一级都向后兼容——老画布节点照常渲染；新机制按 plan 逐 skill 接入；`stage`/`character` 保持兼容不改。

### 7.1 分期与验收

| 期 | 范围 | 改动面 | 验收 |
|---|---|---|---|
| **P0 · 投影闭环（2–3 天）** | plan schema + `canvas_apply`（校验/注册/幂等/diff/事务）+ storyboard plan 生成器；`record` 节点只读渲染（字段文本 + 只读列表） | `lib/` 新增 plan 应用器；`skills/novel-storyboard/scripts/` 新增 `plan` 子命令；`canvas.json` 修正 step/字段 | §6 的 1、2、8、9 条 |
| **P1 · 编辑回写（4–6 天）** | `record` 字段编辑器（text/markdown/select/number）+ `PATCH fields` + 三方合并/409 + `canvas_pull(apply)` | `studio/app.js` / `app.css`、`lib/index.js` 路由、`lib/dataset.js` | §6 的 3、4、5、6 条 |
| **P2 · 全量迁移（1–2 周）** | 其余 5 个 skill 的 plan 生成器 + 报告节点 + 孤儿/失效 + 批准指纹；画布章搬进 STEP；`skill-check` 扩展 | `skills/*`、`scripts/skill-check.mjs`、`lib/index.js` | 每 skill 的 §6 同构剧本；48 节点全量 |
| **P3 · 画布优先（按需）** | 结构编辑（增删/重排）、`list` 结构化编辑器、时间轴布局、审计视图、协作 | 较大 | 另立方案 |

**安装面修复（与 P0 并行）**：

- 老安装戳升级策略：`contentHash` 缺失时，允许「整目录替换 + 备份」，而不是永远 `keptUserEdited`。
- 开发态同步：给显式 `--sync-skills` 或环境变量，别让开发机永远落后。
- `skill-check` 对缺 `canvas.json` 的 skill 报 warning（不是 blocker，允许纯脚本 skill）。

---

## 8. 风险与待拍板

### 8.1 风险

| 风险 | 缓解 |
|---|---|
| 节点爆炸（48→100+） | 卡片墙 + 分组折叠；一个审阅单元一个节点；报告/汇总只读折叠 |
| 双真相漂移 | 三方合并 + 每次 apply 的 diff + 审计日志；`base` 落盘 |
| skill 脚本变复杂 | plan 生成器是纯函数（JSON→plan），golden 测试；模板归 skill，插件不掺和 |
| AI 不按流程走 | 每 STEP 内嵌指令 + 收尾 `canvas_get` 断言 + skill-check；不依赖「记得」 |
| 报告与字段卡双份 | 报告只读、只做导出/分享；改数据只走字段卡 |
| 数组字段编辑 | 第一期只读；第二期逐行编辑器，禁止整段 textarea |
| 老项目迁移 | `key` 缺失时按 `(title, group)` 匹配一次并补 `key`；孤儿只标不删；`schemaVersion` 增量 |

### 8.2 待拍板（建议在 P0 前定）

1. **`record` 的命名**：叫 `record`（数据记录）还是 `card` / `entity`？（`form` 只作为 `editor` 取值，不再参与命名）
2. **plan 的生成者**：skill 脚本（本方案）vs 插件执行 `canvas.json` 模板（省 skill 代码，但插件要长模板引擎）。建议前者。
3. **`canvas_pull` 是否默认写盘**：`apply:true` 显式写 vs 永远只读 + 单独 `canvas_commit`。建议前者，减少一次调用。
4. **结构编辑的范围**：第一期不做增删段；若用户强需求，先做「删除段」并让 skill 重算，而不是画布直接改数组。
5. **段卡的视频归属**：`record` 内嵌 `clip` 字段（本方案）vs 独立视频节点 + `dependsOn`。建议前者，避免两张卡；若视频要独立入库/拼接，用引用字段。
6. **旧 kind 迁移**：`stage`/`character` 保留兼容，新节点走 `record + layout`；是否在 P2 提供一次性迁移脚本。

---

## 9. 常见异议（Q&A）

**Q1：既然要「画布为主」，为什么不干脆废掉 JSON，把数据都存在节点里？**
A：脚本（validate / render / export / 生成）读的是 JSON，且它可 diff、可版本化、可脱离画布跑。废掉 JSON 等于把 skill 的执行引擎绑死在画布服务上。本方案是「JSON 机读真相 + 画布人读界面」，不是「二选一」。

**Q2：为什么不把 `canvas.json` 做成统一 DSL，让插件直接执行？**
A：`_cutLines`、H3 对齐指令、`flow` 渲染这些派生逻辑是片型知识，放进插件会让插件重新认识「段/切/场」，并产生「插件执行器 + skill 脚本」两套执行者。plan 让**解析归 skill、寻址归插件**，只有一套执行者，且能被 skill 的 selftest 覆盖。

**Q3：为什么不让用户直接改报告 iframe，再回写？**
A：报告是渲染产物，改 HTML 再反解析回 JSON 很脆（表格/富文本/格式一改就断）。字段卡是**唯一编辑面**，报告只读、只做导出与分享。

**Q4：48 个节点会不会把画布撑爆？**
A：会，如果不做折叠。卡片墙 + 分组 + 只读汇总（报告/表格）已在做；§2.3 给了节点预算（>60 就必须折叠）。另外「派生内容不建节点」把切/节拍压在段卡里。

**Q5：字段级 409 会不会太吵？**
A：只有**同一个字段**两边都改才冲突；人改 A、skill 改 B 会自动合并。冲突是保护的代价，不是常态。

---

## 10. 落地记录（2026-11-27）

### 10.1 已实现

| 项 | 落点 | 行为 |
|---|---|---|
| `canvas_apply` 工具 | `lib/index.js` + `lib/canvas-plan.js` | 校验 plan、注册数据集、按 `params.key` 幂等 upsert、字段基线 `base`、三方合并、dryRun diff、报告缺失显式失败 |
| `record` 节点 | `lib/canvas-api.js` / `studio/app.js` | 字段 schema 渲染；text/markdown/number/select/toggle/lines 可编辑；list/derived/media 只读；segment 双栏布局 |
| `page` 节点 | `lib/canvas-api.js` / `studio/app.js` | `report` 归一为 `page`（旧节点/旧参数继续可读）；内容寻址拷贝，重投影不产生新文件 |
| 字段级回写 | `POST /canvas/node/<id>/fields` | 只写 `editable` 字段；`baseHash` 不一致返回 409（base/canvas/json 三方值）；force 显式覆盖；审计记录 |
| skill 读回 | `canvas_pull({apply:true})` | 把 dirty 字段写回 JSON，冲突整批不写 |
| 数组字段 | `json` 字段类型 | 结构化数组（剧本 `flow`）用 JSON 文本编辑，保存前 parse；`cuts` 仍只读 |
| 站位回写 | `POST /canvas/node`（stage） | 拖动/坐站/朝向改 `params.data` 时同步回 staging.json 的 places/why |
| 媒体卡 | `studio/app.js` | 无媒体 → 提示词 +「生成」；有媒体 → 媒体 + 折叠提示词 +「重生成」；按钮调 `POST /canvas/node/<id>/generate` |
| storyboard plan | `skills/novel-storyboard/scripts/plan.mjs` | 10 个段卡 + 1 个报告页；`music` 等可选字段按数据实际存在才声明 |
| 安装链路 | `syncBundledSkills` | 旧版无 `contentHash` 的安装戳：备份到 `~/.dsh/skills/.backup/` 后升级，不再永远拿不到新 skill |

### 10.2 测试

- `node scripts/smoke-canvas-apply.mjs`：22 项（投影 / 幂等 / 回写 / 冲突 / 报告缺失 / page 别名）
- `node scripts/smoke-canvas-fields.mjs`：19 项（真实 HTTP `/fields`：保存 / 409 / force / 非法字段 / stage 回写 / json 字段）
- `node scripts/smoke-canvas-projections.mjs`：36 项（六 skill 全量 48 节点 / 幂等 / pull 回写）
- `scripts/preview-canvas.mjs --assert`：140 项（含 record 预览/编辑/保存模式）
- `npm run smoke`：全量通过。

### 10.3 还没做（P2/P3）

- ~~其余 5 个 skill 的 plan 生成器与画布章迁移~~ **已完成**（六 skill 全量 48 节点）。
- `list` / 数组字段的逐行编辑器（`cuts` 仍只读；`flow` 已有 `json` 字段可编辑）。
- 结构编辑（画布增删段/切）与批准指纹绑定。
- `canvas_apply` 与创作批准门的正式关系（当前投影不触发批准门）。
- 安装端默认 `skillSync` 在开发态仍关闭；需要 `DSH_SVS_SKILL_SYNC=on` 或手动 `npm run skills:sync` 才会把新版 skill 推到 `~/.dsh/skills`（旧戳会先备份到 `~/.dsh/skills/.backup/`）。

## 附录 A · 关键证据索引

| 结论 | 位置 |
|---|---|
| 安装副本缺 canvas.json / 画布章 | `~/.dsh/skills/novel-*/`（实测）；`lib/index.js:11326`、`11240-11248` |
| canvas.json 无运行时读取 | `grep -rln 'canvas\.json' lib/ studio/` = 0 |
| 数据集无注册入口 | `lib/dataset.js:183`；`lib/index.js:43`（仅 import） |
| 回写静默跳过 / 400 | `lib/index.js:10693-10695`、`10570-10571` |
| source 不写 base | `lib/index.js:4049-4055` |
| 多字段写错 | `lib/dataset.js:251-282`；`apply-canvas-spec.mjs:174` |
| UI 无字段编辑器 | `studio/app.js` 中 `editable`/`values` 0 命中；`:1890-1906`、`:503-542` |
| 报告节点静默丢失 | `apply-canvas-spec.mjs:141-143`（实跑 43/48） |
| storyboard 声明与文档冲突 | `skills/novel-storyboard/canvas.json:11`；`docs/canvas-projection-spec.md:45-49` |
| 数据层既有函数 | `lib/dataset.js:206-220`、`163-180`、`290-313` |

## 附录 B · `canvas-plan.json` 最小 schema（草案）

```jsonc
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "required": ["schemaVersion", "skill", "dataset", "nodes"],
  "properties": {
    "schemaVersion": { "const": 1 },
    "skill": { "type": "string" },
    "dataset": {
      "type": "object",
      "required": ["name", "path"],
      "properties": { "name": { "type": "string" }, "path": { "type": "string" } }
    },
    "groupOrder": { "type": "array", "items": { "type": "string" } },
    "nodes": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["key", "kind", "title", "group"],
        "properties": {
          "key": { "type": "string" },
          "kind": { "enum": ["text", "record", "table", "image", "video", "audio", "page", "stage", "character"] },
          "title": { "type": "string" },
          "group": { "type": "string" },
          "layout": { "type": "string" },
          "source": {
            "type": "object",
            "required": ["path"],
            "properties": { "path": { "type": "string" } }
          },
          "fields": {
            "type": "array",
            "items": {
              "type": "object",
              "required": ["key", "type", "path"],
              "properties": {
                "key": { "type": "string" },
                "label": { "type": "string" },
                "type": { "enum": ["text", "markdown", "number", "select", "toggle", "lines", "list", "media", "mediaList", "derived"] },
                "path": { "type": "string" },
                "editable": { "type": "boolean" },
                "rows": { "type": "integer" },
                "options": { "type": "array" },
                "item": { "type": "object" },
                "derive": { "type": "string" }
              }
            }
          },
          "values": { "type": "object" },
          "report": {
            "type": "object",
            "properties": { "globs": { "type": "array", "items": { "type": "string" } }, "height": { "type": "integer" }, "optional": { "type": "boolean" } }
          },
          "dependsOn": { "type": "array", "items": { "type": "string" } },
          "meta": { "type": "object" }
        }
      }
    }
  }
}
```
