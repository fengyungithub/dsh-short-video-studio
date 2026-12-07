# finding 分级与三方归因

> 试运行的价值不在「跑通了」，而在**每次失败恰好归到一个可修的类别**。本文规定：严重级怎么定、code 怎么读、failure 归给谁、修复建议怎么写。
> 场景格式见 `scenario-format.md`；引擎契约见 `docs/skill-dryrun-debugger.md`。

## 1. 严重级阶梯

| 级别 | 定义 | 判据（任一即成立） |
|---|---|---|
| `blocker` | 照 skill 的字面指令执行**必然失败**，或产物根本落不下 | 门拒绝 / 工具报错 / 节点或批准不存在 / 工具名不存在 / 参数非法 |
| `major` | 能跑完，但结果**不是 skill 声称的** | 参数名被静默忽略 / 媒体类别不符 / 期望的错误没出现 / 门该拦没拦 |
| `minor` | 不影响执行，影响可维护性 | `contains` / `warnings` 子串不符 / 覆盖率缺 STEP / 引用与编号不一致 |
| `info` | 观察，不需要动作 | 行为符合契约但值得记一笔（如某能力这次走了 mock 分支） |

**总判定**：`verdict = pass` 当且仅当 `counts.blocker == 0 && counts.major == 0`。`minor` / `info` 不挡 pass，但**都要进报告**——下一轮回归时它们是新 blocker 的前兆。

## 2. `code` 词表（引擎实际会发这些）

| code | 缺省级别 | 典型触发 |
|---|---|---|
| `unknown-tool` | blocker | 工具名不在本插件 28 个注册工具里。 |
| `invalid-args` | blocker | 参数整体不合法（类型错 / 必填缺 / 枚举外），真实宿主会在执行前直接拒绝。 |
| `unknown-arg` | major | 传了工具 schema **不认识**的参数名 —— 工具静默忽略，产物照出、语义丢失。**最值钱的一类**。 |
| `tool-error` | blocker | 工具抛错（不是门拒）。 |
| `unexpected-deny` | blocker | 期望成功，实际被 pre-execute 门拒绝。 |
| `unexpected-deny` | major | 确实被拒了，但**理由不含期望的关键字**（可能是另一道门）——确认是不是同一条门。 |
| `gate-not-enforced` | blocker | 期望被门拒绝，实际放行 —— skill / 文档声称的门没生效，或参数没踩到门的条件。 |
| `expected-error` | major | 期望工具失败（`error` / `ok:false`），实际成功。 |
| `media-mismatch` | major | 期望的媒体类别不符（要 `videos` 出了 `images`）。 |
| `assertion-mismatch` | minor | 宽松断言不符（`error` / `contains` / `warnings` 子串）。 |
| `missing-artifact` | blocker | 该存在的产物不存在。**所有 `checks[]` 失败都归这里**（节点 / 文件 / 批准 / 设置值 / 提示词库段 / 覆盖率缺口 / 该被拒的步骤没被拒）。 |
| `trace-mismatch` | major | 引擎的采样数不变量 `invariant:trace-vs-generation` 不符：工具说成功，但没走到 `/prompt`（或反之）。 |
| `uncovered-step` | info | skill 有 STEP 没被任何场景步骤的 `source` 引用（覆盖率缺口提示，不阻断）。 |
| `scenario-ungrounded` | info | 场景有 `tool` / `user` 步骤没映射到任何 STEP（缺 `source` 或写错编号）。**仅当 skill 有 `## STEP n` 标题时**才发；STEP-less 的 skill 只把未映射步骤记进 `coverage.unmapped`。 |

- **区分 step 级与 check 级**：check 失败的 finding `step` 为空串，正文里会写清哪个 check（`expected` / `actual` 带 check 的字段值）；step 级带步骤 id。
- 覆盖率相关只有 `uncovered-step` / `scenario-ungrounded` 两条提示，且都是 info；要让它**阻断**，就在场景里写 `coverage` check（失败即 blocker 的 `missing-artifact`）。
- `severity` 已被 `expect.severity` 覆盖过的条目，报告里就是覆盖后的值；**不要**再在回复里按缺省级别二次判读。
- 静态检查（`scripts/skill-check.mjs`）的 code 族（如 `unknown-param` / `invalid-enum` / `missing-reference`）以它自己的 `--json` 输出为准；本文只规定「怎么读 severity、怎么归因」。
- 遇到词表外的 code：按它自带的 severity 处理，在报告里原样引用，**不要**改写成词表里的名字。

## 3. 三方归因（核心纪律）

**每一个 failure 恰好属于且仅属于一类**：

| 归因 | 含义 | 处置 |
|---|---|---|
| **(a) SKILL 缺陷** | skill 文本让 agent 做了工具/门会拒绝的事，或**漏了**一步必要动作（没写 `canvas_approve`、没写渲后自检、没让 `title` 带 `Sxx`、参数名抄错）。 | 出 finding + 建议补丁（要用户批准才改）。 |
| **(b) SCENARIO 缺陷** | 场景没照 skill 原文建模：漏了前置步骤、把可选项写成必填、参数名抄错、用错 `source`、`save` 没接上。 | 改场景，**重跑**；不改进 skill。 |
| **(c) 插件缺陷** | 工具/门的行为与它自己的契约矛盾（文档说会做、实际不做，或反之）。 | 出 finding，附契约出处；**不改插件**，交插件维护者。 |

### 决策表

| 观察 | 先查 | 若成立 → 归因 |
|---|---|---|
| 步骤被门拒，理由指向「缺少某前置」（未建配置卡 / 资产未批准 / 表未批准 / 分镜未批准 / 上一镜未自检 / prompt 缺 H3 段 / 表里没有该镜） | skill 里**有没有明文要求**那一步。有 → 场景漏了；没有 → skill 漏了。 | 无明文 = **(a)**；有明文但场景没写 = **(b)** |
| 步骤被门拒，理由指向「参数与表/配置不一致」（时长、台词、画幅） | 场景的取值是否**照 skill 的规则**从表/配置推出来的。 | 场景硬编了与 skill 无关的值 = **(b)**；skill 规则本身推不出合法值 = **(a)** |
| 期望 deny 却成功 | 场景的前置是否**真的**把门该拦的条件造出来了（例如资产卡建了没？表内容可解析吗？）。 | 前置没造出来 = **(b)**；前置齐了门仍放行 = **(c)** |
| 期望 ok 却报 `invalid-args` / `unknown-arg` | 参数名/类型对着工具 schema 核（`args` 是否从 SKILL.md 抄来）。 | 抄自 skill 的错误参数名 = **(a)**；作者自己打错 = **(b)** |
| 产物节点不存在 | trace 里那次调用真的发生了吗？参数是不是把它写到别处（`nodeId` 复用、`group` 写错）？ | 调用发生了但没产物 = **(c)**；参数把产物写歪 = **(a)** 或 **(b)** |
| 只有 `trace-mismatch` / `media-mismatch` | 场景期望的媒体类别是否与 skill 指的能力一致（图片工具不会出视频）。 | 期望写错 = **(b)** |
| 步骤 `skipped` 却没标 `optional` | 是否 mock 明确不覆盖（吃真媒体 / 外部二进制后处理）。 | 是 = **(b)**，标 `optional: true` 并写明原因 |

### 证据三件套（缺一不许报 (a) / (c)）

1. **步骤 id**：`S7.2`，以及它在 `report.steps[]` 里的 `status` / `expected` / `actual`（原文引用，不改写）。
2. **skill 行号**：`skills/<skill>/SKILL.md:501` 的原文引用。报 (a) 时这条是硬要求；报 (c) 时换成**插件契约出处**（工具描述、`docs/` 里的门说明）。
3. **为什么不是 (b)**：一句话说明场景是照 skill 原文建模的（引哪一句）。

## 4. 修复建议怎么写

一条能直接执行的建议包含四段。下面是 **(a) 类**的格式模板（`<…>` 是**必须替换**的位置：占位符留在交付里 = 这条 finding 不成立）：

```
### F2 · unexpected-deny · blocker
- 证据：`S7.2` → report.steps[6]：expected="放行（skill 没说这一步会被拦）"，status="denied"，
  actual="<report 里 findings[].actual 的原文，别改写>"
- skill 原文：`skills/<skill>/SKILL.md:<行号>`「<逐字引文>」—— 这一句只要求 <做了什么>，
  **没有**要求 <门要的那一步>。
- 归因：(a) SKILL 缺陷（不是场景问题：场景是照这一句一字不差建模的）。
- 建议补丁（在 <章节/行> 之后插入）：
  > <可直接落进 skill 的一段话：调什么工具、传什么参数、什么时候不允许进入下一步。>
- 预期验收：重跑同一场景，`S7.2` 的 `ok` 由失败转通过；`expect-denied(N1)`、`coverage` 等其它断言不变。
```

示例见 `skills/skill-dryrun-debugger/SKILL.md` §示例（那是 (b) 类：真实跑出来的 `unexpected-deny` 先被 skill 原文否掉，归因从 (a) 改判 (b)）。

规矩：

- **提议替换文本，不要提议「重写这段」**：补丁要能逐字落进 skill。
- **预测验收**：说清修好后**哪一条断言**会由失败转通过（改 skill → 哪步变 ok；改场景 → 哪个 finding 消失）。
- **一条 finding 一个补丁点**；跨多处的根因（如整体漏了人工门）先写成一条汇总 finding，再列各落点。
- 修复后**必须重跑同一场景**，报告 before / after（`counts` 与相关步骤的 `status` 前后对照）。回归失败就回退补丁，不要连改两处再跑。

## 5. 不许用来「消除 finding」的手段

以下做法都不算修复，出现在报告里等于伪造结论：

- 删掉 `checks`、删掉 `expect`、把 `expect.severity` 降级来让 `verdict` 变 pass（除非同时写明「这是已知偏差 + 为什么可接受」，并保留原始 severity 的记录）。
- 把场景改成「skill 的真实行为」而不是「skill 的文字要求」——那等于**让测试服从实现**；(b) 只在场景与 skill 原文不符时成立。
- 把 `optional: true` 加在真正失败的门步骤上。
- 报 (c) 插件缺陷却没有契约出处；报 (a) skill 缺陷却说不出行号。

## 6. 一句话自查

> 我这条 finding，能不能只凭「步骤 id + 报告字段原文 + skill 行号」让另一个工程师在没有我的情况下复核并修掉？不能就还不是 finding，只是观察。
