# skill 声明式门控（Skill Gate Manifest）设计稿

> **目标**：让每个 skill 用一份配置文件声明「我要用插件的哪些门」，插件按声明执行；
> 没声明的按现有 flow 画像走。这样外部 skill 不被插件流程门误伤，插件的门也不对它们失效——
> 真正把「流程」还给 skill，把「护栏」留在能力面。
>
> 状态：**决策已拍板（§8）；阶段 1–6 已实施**（阶段 4 用真实《渡口》数据做门测试证；
> 阶段 6 把机制定稿为「项目配置里的门开关 + 多 skill 严格合并 + 手动覆盖」）。
> 本文所有现状数字与代码位置均经实测核对。
>
> ⚠ **2026-11-25 更正**：本文 §1 与 §3.1 把 `h3` / `config` 描述成「常量、不可关、永远开」，
> **与今天的代码不符**——`GATE_IDS`（`lib/index.js:837`）早已包含二者，`validateGatesDeclaration`
> 接受任意 `GATE_IDS` 成员，`resolveGatePlan` 的合并逻辑对所有 id 一视同仁；
> `smoke-skill-gates` 里就有「skill 关掉 config」的用例。
> 另：`GATE_PROFILES`（按 flow 的门画像）已由决策 **D1** 决定**整体删除**
> （见 [refactor-skill-first-architecture.md](refactor-skill-first-architecture.md) §4.3），
> 届时门基线改为「契约门恒开 + 流程门恒关 + skill 声明与手动开关决定」。

---

## 1. 现状清点：插件到底有哪几道门

`tools/pre-execute` 上注册了 **8 个监听器**，其中 **7 道是门**、1 个是送达钩子（不算门）：

| # | 门 | 代码 | 拦截工具 | **开关来源** | 防死循环 | 依赖的项目模型 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | H3 提示词契约门 | `makeH3PromptGateListener` | 视频生成 | 常量 `H3_PROMPT_GATE` + **`gateEnabled(project,'h3')`**（可被声明关掉） | 2 次后降级 | 提示词契约（可声明覆盖） |
| 2 | 镜头表一致性门 | `makePlanGateListener` | 视频生成 | `gateOn('plan')` 按 flow | 2 次 | 七列镜头表 + 镜号 |
| 3 | 逐镜自检门 | `makeShotGateListener` | 视频生成 | `gateOn('shot')` + `settings.shotGate` 强度档 | 2 次 | `params.shot` / `checkFrames` |
| 4 | 配置门（含 3D 白模顺序门） | `makeConfigGateListener`（`prepend`） | 任意生成 / 写节点 | **常量 + `gateEnabled(project,'config')`**（可被声明关掉）+ env | 3 次；顺序门**不降级** | **配置卡**、画布比例、白模蓝图 |
| 5 | 创作批准门 | `makeApprovalGateListener` | 图/视频/渲染/写节点/拼接 | `gateOn('approval')` + env | **无降级（硬门）** | 批准账本（ask 凭据） |
| 6 | 制片门 | `makeProductionGateListener` | 视频生成 | `gateOn('production')` + env | 2 次 | `series/production-state.json` |
| 7 | 地理门 | `makeGeographyGateListener` | 视频生成 | **`settings.geographyGate` 布尔**（不走 profile） | 2 次 | 镜头表「参考锚点」+ 空间地理卡 |
| — | 空间对账门 | 不是监听器，在 `canvas_record_check` 内 | 记录自检 | **`settings.spaceGate` 布尔** | — | 镜头表「续接」列 + `sourceVideo` |
| — | pre-ask 送达 | `makePreAskDeliverListener` | `ask_user_question` | env | — | 画布未送达产物（**不是门**） |

### 1.1 四种互不统一的开关机制

```
（改造前）
常量（不可关）      → h3、config
按 flow 的画像表    → plan、shot、approval、production
独立 settings 布尔  → geographyGate、spaceGate
环境变量            → 各自为政：CONFIG_GATE / APPROVAL_GATE / PRODUCTION_GATE / BLOCKOUT_ORDER_GATE

（今天）
全部走 resolveGatePlan()：flow 画像 → skill 声明严格合并 → 手动覆盖；
h3 / config 也在这套解析里，可被声明关掉。flow 画像本身已决定删除（决策 D1）。
```

现有画像表（`GATE_PROFILES`，`lib/index.js:811`）：

```js
free:      ['h3']
story:     ['h3','plan','shot','config','approval']
series:    ['h3','plan','shot','production','config','approval']
brand:     ['h3','config','shot']
ecommerce: ['h3','config','shot']
```

**这张表就是「哪道门生效」的唯一真相源**——但只有 4 道门真的读它。

---

## 2. 现状问题（三条实测证据）

### 2.1 外部 skill 会被配置门直接拦死

配置门**不走 gateOn，永远开**。实测一个没有配置卡的项目：

```
【无配置卡（flow 未设）】 DENY: 配置门未通过：本项目还没有配置卡：先调用 canvas_set_state(...)
【无配置卡（flow=free）】 DENY: 配置门未通过：本项目还没有配置卡：...
```

连 `flow=free` 也拦。**任何不是按插件项目模型建起来的画布，第一次生成视频就过不去。**

### 2.2 与镜号有关的门对非 `Sxx` 命名「静默跳过」

（已在 `docs/architecture-capability-vs-skill.md` §11 记录并修复了命名侧；
但**「哪些门生效」仍然是 flow 画像说了算，skill 说了不算**。）

### 2.3 skill 想加严也没有入口

反向同样成立：外部 skill 自带更好的分镜纪律时，无法**打开**插件的门来借用
（除非把项目 flow 改成 `story`，而那会连带打开它不想要的批准门）。

---

## 3. 设计目标与不变量

### 目标

| 目标 | 判据 |
| --- | --- |
| skill 能声明「用哪些门」 | 一份文件，插件读它决定 `enabled` |
| 不改门实现就能换策略 | 所有门走同一个解析器 |
| 外部 skill 零误伤 | 声明全关时，任何生成都不被流程门拦 |
| 插件自带 skill 零回归 | 不声明时行为与今天完全一致 |
| 永不静默 | 关掉了哪道门、依据是什么，都能读回来 |
| 拼错不静默放行 | 未知门 id → 明确报错而不是当没写 |

### 不变量（不受声明影响）

- 门自身异常一律放行（现有行为，不改）
- 环境变量逃生阀仍然**最高优先级**（运维级）
- 门的**检查逻辑**不变：这次只改「要不要执行这道门」，不改它查什么

---

## 4. 机制设计

### 4.1 skill 侧的声明文件

放 `skills/<skill-name>/gates.json`（随 skill 一起分发，可单独拷走）：

```json
{
  "schemaVersion": 1,
  "profile": "external",
  "gates": {
    "h3":        { "on": true, "contract": "minimax-h3-i2va" },
    "plan":      { "on": false },
    "shot":      { "on": true, "level": "frames" },
    "config":    { "on": false },
    "approval":  { "on": false },
    "production":{ "on": false },
    "geography": { "on": false },
    "space":     { "on": false }
  },
  "reason": "本 skill 自带分镜质量门（18 道），不依赖插件的七列镜头表与批准账本；保留 H3 契约门与抽帧自检。"
}
```

要点：

- **每个门都是 `{on, ...参数}`**，参数是门自己的强度档（`level` / `contract`），与今天的
  `settings.shotGate`、`promptContract` 合并成一处，不再散落。
- `reason` 是**必填**（人读）。没有理由就关门的配置，评审时无从判断。
- 未列出的门 → **回落到 flow 画像**（不是「默认关」，避免升级后行为突变）。
- `gates` 里的键只接受**已注册的门 id**；未知 id → 拒绝应用并列出合法 id（拼错不能静默）。

### 4.2 项目侧如何采用某份声明

插件不猜「当前哪个 skill 在跑」——那不可靠。改为**项目显式采纳**：

```js
canvas_set_state(gatesFromSkill='novel-storyboard')   // 读 ~/.dsh/skills/<name>/gates.json
canvas_set_state(gatePlan={ ... })                    // 或内联整段声明（调试/临时用）
```

生效结果落进 settings，写进「项目配置」卡：

```jsonc
"gates": {
  "source": "skill:novel-storyboard",   // 或 "inline" / "flow"
  "hash": "sha256:…",                   // 声明文件内容哈希，文件改了要重新采纳
  "resolved": { "h3": true, "plan": false, "shot": true, "config": false, ... },
  "reason": "本 skill 自带分镜质量门……"
}
```

`canvas_get_state()` 直接回读，人和 agent 都能看到「这个项目现在开着哪些门、为什么」。

### 4.3 统一解析器：把四种开关收成一个

```js
/** 唯一入口。所有门都走它，不再各自判断。 */
function gateEnabled(project, gateId) {
  const plan = resolveGatePlan(project)          // 已解析并缓存进 settings
  return Boolean(plan.resolved?.[gateId])
}
```

`resolveGatePlan` 的优先级（高 → 低）：

```
1. 环境变量逃生阀（DSH_SVS_*_GATE=off）        ← 运维级，永远最高
2. settings.gates.resolved（采纳自 skill 声明）
3. GATE_PROFILES[flow].includes(gateId)         ← 现有行为，默认路径
4. 门的静态默认（当前都是 false）
```

改造成本：把 `gateOn(settings,id)`、`geographyGateOn`、`spaceGateOn`、`CONFIG_GATE`、
`H3_PROMPT_GATE` 这五类判断替换成 `gateEnabled(project,id)`。
**实测调用点共 8 处**（`gateOn` × 4：plan / shot / approval / production；`geographyGateOn` × 1；
`spaceGateOn` × 1；`CONFIG_GATE` × 1；`H3_PROMPT_GATE` × 1），**1 个新函数**。

### 4.4 门的分类与默认建议

不是所有门都适合让 skill 随便关。分三类：

| 类别 | 门 | 关掉的后果 | 建议 |
| --- | --- | --- | --- |
| **契约门** | h3 提示词契约、地理门 | 产物结构可能不合模型要求 → 白烧采样 | 允许关，但要求声明里给 `contract` 或 `reason` |
| **流程门** | plan、shot、approval、production、space | 失去插件的流程保护；产物仍可能对 | **默认随 skill 声明走** |
| **完整性门** | config（配置卡 / 画布比例 / 白模顺序） | 画布状态可能不自洽 | 允许关，但 `config.on=false` 时插件**不再注入项目级缺省**（尺寸/档位），必须由调用方每次显式给 |

> 这里的分类不是权限控制，而是**让「关掉意味着什么」写清楚**，避免有人以为
> 「关掉 config 门」等于「只是少一道检查」——实际上连带失去配置注入。

### 4.5 与现有 settings 的关系

`shotGate` / `spaceGate` / `geographyGate` / `promptContract` 这几个现有键**保留**，
但降级为「门参数」的快捷写法：

```
canvas_set_state(shotGate='frames')
  ≡ gates.shot = { on: true, level: 'frames' }
```

解析时后者覆盖前者；`canvas_get_state` 里两者都显示，并注明哪个在生效。

---

## 5. 可行性评估

### 5.1 结论：可行，且改造成本低于预期

| 因素 | 评估 |
| --- | --- |
| 已有单一真相源 | ✅ `GATE_PROFILES` + `gateOn()` 已存在，只是没覆盖全部门 |
| 门的注册点集中 | ✅ 全部在 `apply()` 里 8 行 `ctx.on(...)`，可统一包装 |
| 门的检查逻辑不需要动 | ✅ 只改「要不要跑」 |
| 需要跨进程读文件 | ✅ 插件已经在读 `~/.dsh/skills/` 做安装/刷新，有现成的目录扫描 |
| 需要改工具契约 | 🟡 `canvas_set_state` 加 2 个参数（`gatesFromSkill` / `gatePlan`）+ `canvas_get_state` 回读 |
| 需要动 4 种开关 | 🟡 8 处调用点（`gateOn` × 4、`geographyGateOn`、`spaceGateOn`、config 常量、h3 常量） |

### 5.2 主要风险

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| **1. 声明文件与 SKILL.md 不一致** | 文档说要用门、文件说关 | 声明文件里带 `reason`；`skill-check.mjs` 加一项「gates.json 与 SKILL.md 的门描述不冲突」 |
| **2. 全关之后没有任何保护** | 用户以为有护栏 | `canvas_get_state` 明确回显；`gates.json` 全关时安装/采纳阶段打印一行警告 |
| **3. 外部 skill 关掉 config 门后没有默认尺寸/档位** | 每次调用要显式传参 | 文档写清；工具在缺省时给出警告而不是静默用画布默认 |
| **4. 声明文件被改但项目已采纳** | 声明与生效不一致 | 记 `hash`；`canvas_get_state` 检测到 hash 变化时提示「重新采纳」 |
| **5. 门 id 演进（改名/下线）** | 老声明引用不存在的门 | 未知 id → **拒绝应用并列出合法 id**（不静默忽略） |
| **6. 与 flow 画像混淆** | 改配置后行为变了却查不到 | settings 记 `source`（`skill:` / `inline` / `flow`），回读可见 |

### 5.3 与之前几次改动的衔接

这次是前几轮工作的自然收口：

- §11 把**镜号**从语法变成数据（已做）
- 本次把**门的选择权**从 flow 画像变成 skill 声明（设计）
- 两步合起来才是「skill 决定流程，能力面只提供护栏」

---

## 6. 实施计划

### 阶段 1：统一解析器（无行为变化）

1. 新增 `resolveGatePlan(project)` / `gateEnabled(project, id)`
2. 把 8 处开关判断换成 `gateEnabled`，`GATE_PROFILES` 作为默认来源
3. 全量 `npm run smoke` 必须**零差异**（这是本期唯一验收标准）

### 阶段 2：声明文件与采纳入口

1. `canvas_set_state(gatesFromSkill | gatePlan)` + `canvas_get_state` 回读
2. 声明文件校验（schemaVersion / 合法 id / reason 必填）
3. 项目配置卡显示「门：采纳自 <skill>（3 开 / 5 关）」

### 阶段 3：门分类落地 + 兼容打磨

1. `config.on=false` 时停用项目级缺省注入，并在缺省处给警告
2. `shotGate` / `spaceGate` / `geographyGate` / `promptContract` 兼容映射
3. `skill-check.mjs` 增加声明文件一致性检查

### 阶段 4：真实项目验证

1. 给 `novel-storyboard` 写一份 `gates.json`（全关流程门 + 保留 h3 契约）
2. 用它的 `渡口-storyboard.json` 跑真实 e2e：**不做任何 canvas_set_state(flow=story)、无配置卡、无镜头表**，直接出片
3. 对照：同一项目若声明 `plan.on=true` 且没有镜头表 → 应被拒（证明门是**可选**不是**消失**）

---

## 7. 验收标准

| # | 断言 | 方式 |
| --- | --- | --- |
| 1 | 不声明时行为与今天完全一致 | 全量 smoke 零差异 |
| 2 | 声明 `config:false` 后，无配置卡也能生成 | 端到端门跑 |
| 3 | 声明全关后，7 道门都不拦 | 参数化 e2e：逐门各一条 deny 用例，关闭后放行 |
| 4 | 声明 `plan:true` 但没有镜头表 | 应放行（无表不判断），有表但镜号不在表里应拒绝 |
| 5 | 未知门 id | 拒绝应用 + 列出合法 id |
| 6 | `reason` 缺失 | 拒绝应用 |
| 7 | 环境变量 `=off` 仍压过声明 `on:true` | 优先级用例 |
| 8 | `canvas_get_state` 能读回 source / resolved / reason | 接口断言 |
| 9 | 声明文件 hash 变化 | 提示重新采纳 |

---

## 8. 已拍板的决策

> 以下 5 条已由使用者确认，实现按此执行。

| # | 问题 | **决定** | 实现含义 |
| --- | --- | --- | --- |
| 1 | 声明文件放哪 | **`skills/<name>/gates.json`，随 skill 走** | 插件从 skill 目录读；集中式 `~/.dsh/gate-profiles/` 不做 |
| 2 | 采纳时机 | **自动采纳 + 首次弹一次选项卡确认** | 首次 `gatesFromSkill` 后项目记 `confirmed:false`；首个生成请求前由 agent 问一次，确认后写 `confirmed:true` 才放行 |
| 3 | 全关二次确认 | **不确认，只打印警告** | 全 `false` 时启动/采纳各打一行醒目警告，不阻断 |
| 4 | 是否允许加严 | **允许** | skill 可以打开插件默认不给它的门（如 brand 流里打开 plan/approval） |
| 5 | `h3` 门与 `promptContract` | **合并成一个概念** | 两者统一为「提示词契约」：`gates.h3 = { on, contract }`；`promptContract` 成为它的兼容写法 |

### 8.1 由决策 5 带来的简化

原来有两条轴（门开不开 / 契约是什么），合并后只剩一条：

```
gates.h3 = { on: true,  contract: 'minimax-h3-i2va' }   ← 开且校验这个契约
gates.h3 = { on: false }                                ← 不校验（等价旧的 contract='free'）
```

`settings.promptContract` 保留为**兼容写法**，解析时映射成 `gates.h3`，回读时两个都显示并注明谁在生效。

### 8.2 由决策 2 带来的实现约束（重要）

「首次弹一次选项卡确认」**不能由插件自己弹**——`ask_user_question` 是 agent 的工具。
插件能做的是**把未确认变成一个硬前置**：

```jsonc
// project.settings.gates
{ "source": "skill:novel-storyboard", "confirmed": false, "hash": "sha256:…" }
```

未确认时，**首次生成请求被拒一次**，deny 文案给出可执行步骤：
「本项目门策略采纳自 `<skill>`（3 开 / 5 关，理由：…）。先用 `ask_user_question` 向用户确认，
用户同意后调用 `canvas_set_state(gatesConfirmed=true)`」。

这条与既有「批准账本」同构：**门只在有人的答复后才放行**。

---

## 9. 附：本次清点用到的可复现命令

```bash
# 1) 列全部 pre-execute 监听器
grep -n "ctx.on('tools/pre-execute'" lib/index.js

# 2) 各门的开关来源
grep -n "gateOn(project.settings\|gateOn(projectForProfile.settings" lib/index.js
grep -n "function geographyGateOn\|function spaceGateOn\|const CONFIG_GATE\|const H3_PROMPT_GATE\|const SHOT_GATE\|const PLAN_GATE" lib/index.js

# 3) 复现「无配置卡被拦」
node /tmp/probe-noconfig.mjs        # 见文中 2.1 的输出
```

---

## 10. 实施记录

### 阶段 1（已完成）

- 新增 `resolveGatePlan(project)` / `gateEnabled(project, id)` / `GATE_IDS`（`lib/index.js`）
- **8 处开关调用点全部收口**，逐一替换：`gateOn` ×4、`geographyGateOn`、`spaceGateOn`、
  `CONFIG_GATE`、`H3_PROMPT_GATE`
- 解析结果**逐位复刻改造前的规则**（h3/config 恒开、流程门按 flow、geography/space 读布尔）
- `resolveContractForGate` 接受已加载的 project，消掉 h3 门里一次的重复读盘
- 验收：`smoke-gate-plan` 用**旧规则函数做对照**，把 7 种 flow × 4 种开关 × 8 道门
  = **224 个组合逐一比对**，全部一致；全量 smoke EXIT=0

### 阶段 2（已完成）

- `validateGatesDeclaration()`：schemaVersion=1 / 未知门 id 报错 / `on` 必须布尔 /
  `gates` 非空 / **`reason` 必填**
- `readSkillGates()` / `findSkillGatesFile()`：工作区优先、其次 `~/.dsh/skills`、再次插件自带；
  路径穿越（`../`）被挡；内容哈希进 settings
- `canvas_set_state(gatesFromSkill | gatePlan | gatesConfirmed)`：
  - `gatesFromSkill` 读文件并校验，失败**抛错不落盘**
  - 声明里 `h3.contract` 同时写成 `promptContract`（决策 5 的合并）
  - 全关时给一行警告（决策 3：不二次确认）
  - 采纳后 `confirmed:false`
- `resolveGatePlan()` 支持声明覆盖：**既能关，也能打开插件默认不给的门**（决策 4）
- 新增监听器 `makeGateAdoptionListener`（`prepend`）：声明未确认时**首个生成被拒一次**，
  文案列出开/关清单与 reason，并给出「ask → `gatesConfirmed=true`」的可执行步骤
- `canvas_get_state` 回读 `gates: { source, flow, confirmed, reason, resolved, params,
  declaration, hash, file }`——**回读解析后结果**，不是只回显声明

### 阶段 3（部分完成）

- ✅ `skill-check.mjs` 增加 `gates.json` 静态检查（解析失败 / schemaVersion / 未知 id /
  `on` 类型 / 缺 reason / 关掉 ≥6 道门时提示确认）
- ⏭ `config.on=false` **没有**停用项目级缺省注入，理由：注入本来只对 `settings.configured===true`
  （有配置卡）的项目生效；没有配置卡时天然不注入。再按「门关了就停注入」会造成
  「有配置卡却不用」的怪状态，收益为负

### 阶段 6：画布配置项 + 多 skill 严格合并（已完成，模型修正）

使用者的思路把机制定稿为三层（**替换**了阶段 2 的「单来源采纳」）：

```
① 用户手动开关（项目配置面板上的勾选框）  ← 最高优先，永远能一票否决
② 已采纳 skill 声明的「严格合并」        ← 冲突时以严格的为准（任一要开就开）
③ flow 画像默认                          ← 没有任何声明提到该门时用它
```

**为什么这么改**：单一来源「后写覆盖」在多 skill 管线里会让门集随加载顺序漂移。
一条管线会同时用到多个 skill（例如规划用 A、分镜用 B），严格合并保证**不会因为换了
一个宽松的 skill 就把护栏悄悄关掉**；真要放宽，由用户在项目配置里显式勾掉。

实现要点：

- `settings.gates = { sources: [...], manual: {...}, confirmed, mergedSig }`
  - `sources` 按 id upsert（`skill:<name>` / `inline`）；旧结构自动迁移
  - `manual` 是手动开关；`mergedSig` 是合并结果指纹
- `resolveGatePlan()` 依次算：flow 基线 → 严格合并（OR）→ 手动覆盖
- **确认只在「净损失」时要求**：合并结果关掉了 flow 本来开着的门才拦一次；
  纯加严、或结果等价 → 自动确认（`autoConfirmed`），不打扰用户
- **合并结果变了**（新 skill 加入 / 手动开关改动）→ 之前的确认作废，需要再看一眼；
  结果没变则不重置
- **项目配置卡**新增「门开关」区块：每道门一行，显示当前开关、来源、一句话说明；
  未确认时给出醒目提示
- **画布「⚙ 配置」面板**新增门开关勾选区（8 行），勾选写 `gateOverrides`；
  `GET /canvas/state` 供面板读回**服务端解析结果**（前端不重算合并规则）
- 工具参数：`gateOverrides: { <门id>: true|false|null }`，`null` = 清除手动设置

测试：`smoke-skill-gates` 扩到 66 项，新增「多 skill 冲突取严格」整组
（plan 一方关一方开 → 开；只有一份声明说的门 → 按它；没人说的门 → 回落画像；
手动关掉压过声明；清除手动后回到合并结果）。`preview-config-panel` 加 4 项：
门开关区块 8 行、显示解析结果、勾掉后保存请求带 `gateOverrides`。

### 阶段 5：自带 skill 的声明（已完成）

三份 `gates.json` 随 skill 分发：

| skill | 声明 | 与 flow 画像 |
| --- | --- | --- |
| `story-short-generator` | h3 plan shot config approval **production** | 与 `story` 等价 + 额外打开 production（单片下该门因无 state 文件而空转，连载委托模式下才真正生效——一份声明覆盖两条流程） |
| `short-drama-series-production` | h3 plan shot config approval production | 与 `series` **完全一致** |
| `brand-promo-video-generator` | h3 config shot（显式关 plan/approval/production） | 与 `brand` **完全一致**；显式关是因为它有自己的一套「六列镜头表 + 硬确认卡」 |

`geography` / `space` **三份都不声明**——它们是项目级开关（默认关），skill 不替用户决定。

#### 为什么不给其它 skill 写

- **轻量入口**（`video-generate` / `image-generate`）：它们能在**任何**项目里用，
  一旦带声明就会覆盖宿主项目的门策略（例如在 story 项目里关掉 plan），弊大于利。
- **纯文本 / 方法论**（`camera-direction` / `h3-prompt-writing` / `qwen-image-prompt-writing` /
  `short-drama-series-writer` / `blockout-3d` / `skill-dryrun-debugger`）：它们不触发生成，
  声明没有意义。

这条落成了断言（`smoke-skill-gates` [8]）：**这六个 skill 不该有 gates.json**，
防止以后有人顺手加一个然后把宿主项目的门关掉。

#### 新增的确认规则（由这次实施暴露）

写自带声明时发现：如果声明与 flow 默认**等价**，每次采纳都会弹一次确认——纯摩擦，而且会让用户
不信任这套机制。所以细化成：

> **只有「关掉 flow 画像本来会开的门」才需要人工确认。**
> 等价、或纯「加严」（把默认不开的门打开）→ 自动确认，并把依据写进账本
> （`autoConfirmed: true` + `autoReason`）。

这与决策 2（首次确认）和决策 4（允许加严）一致：加严只增加保护，不该付摩擦成本。
`canvas_get_state().gates` 同时回读 `needsConfirm` 与 `autoConfirmed`，状态不悬空。

### 阶段 4（已完成，门测试证）

`smoke-skill-gates` 的 [7] 用**真实 shuohao-skills 的《渡口》E01-10** 做证：

- 全新项目：**无配置卡、无镜头表、flow 不设**
- 采纳 `novel-storyboard` 的声明（h3 开 + 契约 `minimax-h3-i2va`，其余七道关）
- 标题用 **`E01-10 片段`**（插件完全不认识的命名）
- 提示词用它的原始三段式 + 对齐指令
- 结果：**全部流程门放行**
- **反证**：把声明里的契约改成 `ref2va`，同一份 prompt 立刻被 H3 门拒——
  证明「放行」不是因为门被关掉，而是因为门按声明在正确工作
