# 下游生成的上下文装配（Context Assembly）设计

> 日期：2026-12-03
> 交互原型：[`prototypes/canvas-v2-prototype.html`](prototypes/canvas-v2-prototype.html)（点「取上下文包」看 packet 长什么样）
> 前置：本文是 [`architecture-evolution-canvas-graph-2026-12.md`](architecture-evolution-canvas-graph-2026-12.md)（画布架构 v2）的配套设计，专答一个问题：
> **生成下游产物时，agent 怎么把它依赖的上游（角色设定、画风、场景锚点…）可靠地放进上下文？**
> 结论先给：**大部分依赖根本不该进上下文——它们应该是声明式的数据流；只有「需要判断」的那一小片才进上下文，而且上下文本身要被算出来、被记账。**

---

## 0. 一句话诊断

今天的三件事被混成了一件：

| 其实是三件事 | 今天怎么做的 | 谁负责 |
|---|---|---|
| ① **确定性搬运**：cast 的脸/发/体型/服装 → intake 的 layers | agent 读 JSON、手工照模板重打一遍 | 模型（最不该） |
| ② **需要判断的取舍**：挑哪几个细节出细节图、背面线索写什么 | agent 读一堆文件后自己决定 | 模型（该） |
| ③ **生成时的最终 prompt**：模板 + 画风锁 + 负面词 | 事先烘焙进数据字段（`art.styled.json`）或由 agent 拼 | 脚本/模型混着 |

三件事混在一起的结果，在 `character-refs` 上看得最清楚：

- `novel-characters` 产出 `cast.json`（`image.prompt` / `image.sheet` / `persona.*`），**明确不出图**；
- `character-refs` 要求「照模板把描述拆进各字段」写 `intake.json`（`skills/character-refs/SKILL.md:101`）；
- 两份数据之间**没有数据边**（`SKILL.md:232`：按 `meta.character` 关联，存储不合并）；
- 于是唯一的防线是 `scripts/sync-check.mjs`：拿 **60% 关键词命中** 猜有没有漏抄（`sync-check.mjs:2-16`）。

**这不是 agent 记性的问题，是契约缺位**：上游字段和下游消费点之间没有声明的边，只能靠「再抄一遍 + 猜抄得全不全」。

---

## 1. 今天的四种上下文来源，各有各的漏

| 来源 | 例子 | 漏在哪 |
|---|---|---|
| **A. 预先复制进数据** | `style-join.mjs` 把画风前缀拼进 `art.json` 的 `image.prompt`，并记 `styleId/styleVersion` | 画风改了要重跑一步；版本号是可选字段，没有哈希，改没改看不出来 |
| **B. agent 临时读文件** | 写 h3Prompt 前自己 `read` cast.json / art.json | 读到多少全凭自觉；读多了爆 token，读少了漏；无法审计「你当时看的是哪一版」 |
| **C. 运行时语义解析（媒体）** | `cut-image` 的 `refSpec` → `resolveKeyframeRefs()` 按角色/场景/道具现解析参考图（`lib/index.js:11740`、`12814-12826`） | **这是全仓唯一做对的一种**：晚绑定、可重放、缺图出声 |
| **D. 散文纪律** | SKILL.md 里「参考角色设定」「画风要一致」 | 靠模型自觉，无法校验，也无法在升级后仍成立 |

**C 和 A 是同一条数据边上的两种极端**：媒体参考做成了「声明意图 + 现解析」，文本参考却做成了「提前抄死」。这个不对称正是本设计要抹平的。

---

## 2. 分层原则：三档，别混

```
┌──────────────────────────────────────────────────────────────┐
│ 档 1  确定性映射（可声明的转换）                                 │
│   cast.face/hair/build/top/bottom/details ──mapper──▶ intake.layers
│   做法：skill 写 mapper（纯函数），插件/脚本执行               │
│   agent：不参与，零 token，失败可定位到字段                      │
├──────────────────────────────────────────────────────────────┤
│ 档 2  需要判断的取舍（模型该干的）                               │
│   「这个角色挑哪 4 个细节」「背面线索写什么」「这镜怎么切」        │
│   做法：canvas_context 给出**定稿所需的最小上游包**（带来源）      │
│   agent：读 packet → 写字段；插件记下它看的是哪一版               │
├──────────────────────────────────────────────────────────────┤
│ 档 3  生成时的最终串（不该让模型搬）                             │
│   模板 + 画风锁 + 负面词 + 参考图                                │
│   做法：服务端按 needs 解析，agent 只给 nodeId                    │
│   产物：prompt 串 + ref_nodes + build.inputs（一次解析三用）      │
└──────────────────────────────────────────────────────────────┘
```

**判据**：能用纯函数从上游算出来的，就**不该**进 agent 上下文。上下文是给判断用的，不是给搬运用的。

这条判据直接回答用户的问题：**「生成角色图时 agent 写提示词要参考角色设定和画风」——角色设定里能映射的部分不该靠「参考」，应该被解析；agent 只需要看那些需要它拍板的部分。**

---

## 3. 机制 A：`needs` 声明（skill 写，插件解析）

节点上新增一份声明，描述「做这件事需要哪些上游」。它由 `plan.mjs` 写出，插件只认识通用形状。

```jsonc
// 节点 params.needs
{
  "version": 1,
  "slots": [
    { "role": "look",     "ref": "dataset:style#render",                    "maxChars": 240, "priority": 1 },
    { "role": "lookNeg",  "ref": "dataset:style#neg.person",                 "maxChars": 160, "priority": 4 },
    { "role": "face",     "ref": "node:cast-01#field:persona.appearance",    "maxChars": 700, "priority": 1 },
    { "role": "wardrobe", "ref": "node:cast-01#field:image.prompt",          "maxChars": 500, "priority": 2 },
    { "role": "prevShot", "ref": "node:seg-02#field:h3Prompt",               "maxChars": 300, "priority": 5, "truncate": "tail" },
    { "role": "ref",      "ref": "asset:character:8f3a…",                    "mode": "attach" }
  ],
  "template": "{{look}} — {{face}} — {{wardrobe}}",
  "negativeTemplate": "{{lookNeg}}"
}
```

要点：

- **`ref` 方言复用现有媒体引用方言**（`node:<id>` / `node:<id>#field:<key>` / `dataset:<name>#<path>` / `asset:<id>`），不发明第二套；
- **`mode: "attach"` 的槽不进文本**，只进 `ref_nodes`（媒体不能当文字读，但能当参考图）；
- **`template` 是可选的**：给了就由插件拼最终串（档 3）；不给就只把内容交给人/agent（档 2）。片型知识留在 skill 里，插件只做 mustache 替换 + 解析 + 预算；
- 槽位可以**指向自己**（`self#field:…`），支持「提示词要包含本卡的其他字段」。

> 为什么放在节点上而不是 `canvas.json`？因为粒度是**每张卡**不同的（这一镜要带上一镜走位，下一镜不用）。`canvas.json` 只声明「这类节点**通常**有哪些槽」，`plan.mjs` 具体化。

---

## 4. 机制 B：`canvas_context` — 作者路径

agent 需要写提示词时调一次：

```jsonc
canvas_context({ nodeId: "cast-01", purpose: "author" })
```

返回（已按优先级与预算裁剪）：

```jsonc
{
  "ok": true,
  "ctxId": "ctx_7f3a91",              // packet 指纹，写回时用
  "at": "2026-12-03T09:40:00Z",
  "packet": {
    "look":     { "sha": "a1b2", "chars": 210, "content": "Photographic, 85mm, muted celadon palette…" },
    "face":     { "sha": "9c4d", "chars": 640, "content": "林黛玉；鹅蛋脸，眉尖微蹙，眼尾略上挑…" },
    "wardrobe": { "sha": "31ee", "chars": 480, "content": "月白立领对襟衫，外罩藕荷比甲…" },
    "lookNeg":  { "sha": "77aa", "chars": 140, "content": "extra fingers, watermark, text…" }
  },
  "attach": [ { "role": "ref", "assetId": "character:8f3a…", "label": "林黛玉 · front-full v3" } ],
  "missing": [],
  "dropped": [ { "role": "prevShot", "chars": 300, "why": "超总预算，按 priority=5 丢弃" } ],
  "render": "<一整段可直接用的文本，带 [role @sha] 标记>"
}
```

**provenance 由服务端记账，不靠 agent 自报**：

1. `canvas_context` 生成 packet 时算 `ctxId = sha(packet)`，并在会话里挂一条短期记录；
2. agent 写字段时带 `ctxId`（`POST …/fields` 的 body 或 `canvas_put` 的一个参数）；
3. 插件把 `authoredWith = { ctxId, at, inputs: [{role, ref, sha}] }` 盖到节点上；
4. 若写字段时**没带 ctxId** → 记 `authoredWith: null` + warning（关键字段可配置成 deny）。

这样「agent 当时看的是哪一版」是**观测事实**，不是它自己说看过。

**软失效**：`authoredWith.inputs[].sha` 与当前值不等 → 标 `prompt-review`（不阻塞生成，但 UI 显示「上游已变，提示词可能不再匹配」+「按新上游重写」按钮）。这与硬失效（`build.inputs`，产物必须重做）分开——见 §7。

---

## 5. 机制 C：生成路径 — agent 不碰上下文

```jsonc
comfy_generate_image({ nodeId: "kf-E01-01-0" })     // 不传 prompt
```

插件按该节点的 `needs` 现场解析：

1. 解析所有 `text` 槽 → 按 `template` 拼最终 prompt（缺 `template` 时用「空行分隔 + 段落名」兜底）；
2. 解析所有 `attach` 槽 → `ref_nodes`（复用 `resolveKeyframeRefs` 的语义解析器，它是现成的）；
3. 提交生成；
4. 把这次解析的**全部输入**写进 `build.inputs`（含每个槽的 `role / ref / sha`）——**同一份声明，三种用途**：图的边、失效判定、本次上下文。

**agent 的 token 成本 ≈ 0**，而且不可能漏抄：prompt 不是它拼的。

> 这一条同时解决了「10 个镜头要传 10 次同样的画风/角色」的浪费：解析发生在服务端，agent 只发 10 个 nodeId。

**兼容**：仍允许 `prompt` 显式传入（覆盖解析结果），但会记 `promptSource: 'agent'` + `authoredWith`；两者都没给则报错（今天的「没有提示词」错误保留）。

---

## 6. 预算、裁剪与去重

上下文不是越多越好，尤其档 2（agent 读的那份）。

| 规则 | 默认值 | 说明 |
|---|---|---|
| 单槽上限 | 由 `maxChars` 给 | 缺省 400 |
| 总预算 | 4,000 chars | 可按 `purpose` 调（`author` 宽、`generate` 不限——不进 agent） |
| 超预算顺序 | 按 `priority` 升序丢 | 丢掉的记进 `dropped`，**必须出声**，不静默截断 |
| 截断方式 | `truncate: "head"`（缺省）/ `"tail"` | 长提示词看结尾用 tail |
| 去重 | 同 `ref+sha` 只出现一次 | 多角色共享画风时省一半 |
| 媒体槽 | 不占字符预算 | 只进 `attach` |

再加一条**可解释性**要求：`render` 里每段都带来源标记（`[face @9c4d]`）。agent 引用上游原话时不必猜，人也看得出这段是谁的。

---

## 7. 与失效体系的关系：三种边、三种后果

| 边 | 谁写 | 变了的后果 | 阻塞生成？ |
|---|---|---|---|
| `build.inputs`（硬边） | 生成时由解析器写 | 产物**必须重做**（`stale`） | 是（成片/批准拦截） |
| `authoredWith`（软边） | 写字段时由 ctxId 写 | 提示词**可能不再匹配**（`prompt-review`） | 否，只提示 |
| `dependsOn`（信息边） | plan/skill 声明 | 无（只影响图的可读性） | 否 |

**为什么提示词是软边**：提示词是模型判断的产物，上游变了不代表它一定错（可能只是无关字段变了）。硬拦会把人逼疯；不提示又会悄悄漂。软边 + 一键「按新上游重写」是唯一不惹人厌的做法。

**例外**：当提示词里含**逐字引用**（如 H3 的 `<d>` 台词块、`spaceLine` 空间锁句）时，该槽应声明 `verbatim: true`——变了一律升为硬失效，因为逐字要求不容漂。

---

## 8. 校验：packet 与提示词契约逐段对账

`promptContract` 已经定义了视频提示词的必需段（`minimax-h3-ref2va` 六段、`minimax-h3-i2va` 三段，`lib/capability-contract.js:29-50`）。packet 的槽名可以**直接映射到契约段**：

```jsonc
"needs": {
  "sections": {
    "subject_definitions": ["cast", "look"],
    "summary": ["shotBrief"],
    "retention_analysis": ["refNotes"],
    "detailed_description": ["shotBody"],
    "overall_soundscape": ["soundscape"],
    "non_diegetic_music": ["music"]
  }
}
```

于是门可以从「检查段标题在不在」升级成「**检查每段的来源指纹**」：

- 某段没有来源 → 说明是 agent 现编的（允许，但标记）；
- 某段来源的 sha 与 `build.inputs` 不符 → 说明提示词是拿旧上下文写的（`prompt-review`）；
- 逐字段可解释：这一句来自哪张卡的哪个字段的哪一版。

---

## 9. 端到端例子：角色参考图（用户提的原例）

### 今天

```
agent 读 cast.json（全文）→ 按 intake 模板重打 <角色>-intake.json
  → sync-check.mjs（60% 关键词命中）→ new --look <画风>
  → 逐视图 generate（buildPrompt 在 skill 里拼）→ 版本登记
```
漏点：抄漏字段（只能靠关键词猜）、画风靠 `--look` 手传、哪一版 cast 写的没记录。

### v2

```
① 确定性映射（零 agent）
   character-refs plan.mjs 声明 mapper：cast.characters[i] → intake.layers
   { face ← persona.appearance, hair ← image.prompt(hair 段), top/bottom ← ..., look ← dataset:style }
   → intake.json 由脚本生成，每个字段带 source: {file, path, sha}
   → sync-check 从「60% 关键词」升级成「sha 全等」（同一个脚本，判定换掉）

② 需要判断的取舍（packet）
   canvas_context({ nodeId:"charrefs:林黛玉" , purpose:"author" })
   → packet = { look, face, hair, build, skin, top, bottom, backCueHint }
   agent 只决定：挑哪 4 个细节、背面线索怎么写
   → 写回时带 ctxId → authoredWith 记账

③ 生成（服务端解析）
   comfy_generate_image({ nodeId:"charrefs:林黛玉", view:"face-front" })
   → 插件按 needs 解析 prompt（含画风锁、负面词）+ attach 锚点图
   → build.inputs = [look@sha, face@sha, ..., anchor@sha]
```

改一行 cast 的 `persona.appearance`：①的重跑会产出新 intake；③的 `build.inputs` 对不上 → 图集标 `stale`；②的 `authoredWith` 对不上 → 提示词标 `prompt-review`。

---

## 10. 失败模式清单（设计时就要定行为）

| 情况 | 行为 |
|---|---|
| 必需槽位解析不到（字段被删） | `missing[]` + 报错（不静默省略）；`required: false` 的槽可缺 |
| 上游节点被删 | `ref-unresolved` + 候选列表（复用现有引用解剖器） |
| 同一角色两个版本（single/three） | 槽位可带 `variant`；缺省按卡的 `pairedNodeId` |
| 预算裁掉了必需槽 | 若槽 `required: true` → 整体失败并说明；否则 `dropped[]` 出声 |
| agent 不取 packet 直接写 | `authoredWith: null` + warning（关键字段可 deny） |
| 生成的 prompt 与 packet 不一致（人手工改了 prompt） | 记 `promptSource:'manual'` + 保留 `authoredWith`，不覆盖 |
| 槽位引用了自己（循环） | 解析时检测环，报错并列出环 |
| 文本含媒体引用语法（误当路径） | 不解析，按纯文本处理（只解析 `ref` 字段，不扫正文） |

---

## 11. 落地顺序

| 阶段 | 动作 | 验收 |
|---|---|---|
| P0 | `resolveContext(project, root, nodeId)` 纯函数：只读解析 + 预算 + `missing/dropped`；先不做工具面 | 单测覆盖 8 种 ref 方言与 8 种失败模式 |
| P0 | `cut-image` 里已有的语义解析抽成公用 `resolveRef()`，`resolveKeyframeRefs` 改为调用它 | 行为不变（回归测试） |
| P1 | `canvas_context` 工具（author）+ `ctxId` 写回记账 | 改 cast 一行 → 角色图卡出现 `prompt-review` |
| P1 | 生成路径：`comfy_generate_image({nodeId})` 按 `needs` 解析并写 `build.inputs` | 同一节点连生两次，prompt 逐字相同（可复现） |
| P2 | `character-refs` 的 intake 由 mapper 生成；`sync-check` 换 sha 判定 | 不再出现「60% 命中」判据 |
| P2 | 契约段 ←→ 槽位映射 + 门升级为逐段指纹对账 | 某段来源缺失/过期能被门点名 |
| P3 | 其余 skill 补 `needs`（场景卡、分镜段、视频镜） | 画布上「构建说明」的输入段全部来自声明 |

---

## 12. 未决问题

1. **`ctxId` 的有效期**：一次会话内永久，还是 TTL（如 30 分钟）？建议 TTL + 重取免费，避免「三天前看过的上下文」被当成刚看过。
2. **`template` 放哪**：节点上（每卡可改）还是 skill 侧（全局）？建议节点上存**编译后的最终模板**，skill 侧只是生成它的源头，避免运行时要找 skill 目录。
3. **媒体槽要不要进 packet 的 `render`**：agent 看不到图，只给 label/路径；但人看得到。建议 `render` 里列 `[ref: 林黛玉 front-full v3]`，不给路径。
4. **多轮对话里 packet 会不会过期**：同一 node 两次 `canvas_context` 的 `ctxId` 不同是正常的（上游变了）；要不要在返回里给 `changedSince` 提示？建议给。
5. **`needs` 与 `generate` 块是否合并**：目前 `params.generate` 已经有 `promptField/negativeField/targetField`。建议 `needs` 作为 `generate` 的一个子键（`generate.needs`），减少顶层字段。

---

## 13. 一句话总结

> **别让 agent 去「凑上下文」。** 能映射的上游用 mapper 直接搬（档 1），需要判断的才发一个带来源指纹的 packet（档 2），最终生成串由服务端按声明解析（档 3）。
> 判断标准只有一条：**这一步需要模型做判断吗？** 不需要的，就不该出现在上下文里。
