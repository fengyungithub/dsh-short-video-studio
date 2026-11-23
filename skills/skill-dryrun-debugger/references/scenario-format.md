# 场景格式（skill dry-run scenario v1）

> 本文件是 `skills/skill-dryrun-debugger` 的自足参考：**不读别的文件也能写出一份能跑的场景**。
> 机器可读定义：`schemas/skill-dryrun-scenario.schema.json`（draft-07）。两者不一致时以 schema 为准，并把这个不一致当 finding 报出来。

## 1. 一句话

一份场景 = **一个 skill 的一段执行逻辑**。`steps` 把 skill 的每句指令降维成一次具体动作（工具调用 / 用户选择 / 宿主动作），`checks` 声明这段执行跑完之后沙箱世界必须长成什么样。

## 2. 顶层字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `schemaVersion` | ✅ | 固定 `1`。未知版本应被拒（exit 2）。 |
| `skill` | ✅ | 被调 skill 的目录名（`skills/<skill>/`），必须等于其 SKILL.md front-matter 的 `name`。 |
| `steps` | ✅ | 步骤数组，至少 1 步。 |
| `name` | 推荐 | 场景名（`^[A-Za-z0-9][A-Za-z0-9._-]*$`）。缺省由文件名推导，进报告与产物目录。 |
| `description` | 推荐 | 一行：本场景覆盖哪条路径（档位 / 画幅 / 审查节奏等关键选择）。 |
| `session` | 可选 | `{ "id": "..." }`：沙箱会话 id（只写进一次性沙箱的 `canvas/<id>/`，不碰真实画布）。 |
| `vars` | 可选 | 场景变量；`${var}` 从这里解析。 |
| `checks` | 可选（强烈建议） | 执行后的世界断言。没有 checks 只能证明「这些调用没被门拒」，不能证明产物落下了。 |

## 3. `steps[]`

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | ✅ | 步骤 id，报告与 finding 用它引用（唯一）。建议带 skill 的 STEP 前缀：`S0.1` / `S3.2` / `N1`。 |
| `kind` | ✅ | `tool`（经真工具 + 真门执行）/ `user`（记录用户决策，不调工具）/ `host`（skill 要求、宿主完成的一步，如加载另一个 skill，只记录）/ `note`（备注）。引擎允许省略（有 `tool` 按 `tool`，否则 `note`），但**写出来**——省略会让「这步要不要真执行」看不出来，schema 也会拒。 |
| `tool` | `kind=tool` 时 ✅ | 真实注册的工具名（本插件 28 个）。工具名写错 = `unknown-tool`。 |
| `args` | `kind=tool` 时 ✅ | 工具参数（先做 `${var}` 插值再传）。参数名必须与工具 schema 一致——**写错不会报错，只会被静默忽略**（报告里是 `unknown-arg`），这是最值钱的一类缺陷。 |
| `source` | 强烈建议 ✅ | 这一步依据的 skill 章节：`STEP 3` 或 `SKILL.md#STEP 3`。`coverage` 按它算覆盖率；没写的步骤在报告里记为 `unmapped`。 |
| `save` | 可选 | `{ "别名": "点路径" }`：把结果写进变量表。空串 = 整个结果（通常就是 `nodeId`）。别名并入 `vars`。 |
| `expect` | 可选 | 期望（见 §5）。不写 = 有结果就算过。 |
| `note` | 可选 | 人读说明：用户点了哪个选项、为什么这样建模。 |
| `optional` | 可选 | `true` = 被跳过（mock 不支持 / 缺前置）不算失败，报告里 `status=skipped`。 |
| `ask` | 可选（仅 `kind=user`） | `{ questions:[{id?,header?,question,options:[{label}]}], answers:[{id?,selected:[label],custom?}], callId? }`：模拟「用户答了这道选项卡」。引擎用插件自己的 `tools/post-execute` 监听器把它记进 `project.askLedger`，后续 `canvas_approve` 才能绑定人工凭据；不写 `ask` 的 user 步骤只是留痕，**不会**让批准过门。 |

### 3.1 人工确认与 `canvas_approve`

批准门要求账本能证明「用户答过」：`canvas_approve` 只绑定一条真实答复为「锁定/批准」的 ask。试运行里没有真人，所以**批准前必须有一步 `kind=user` 且带 `ask`**：

```json
{ "id": "U3.lock", "kind": "user", "source": "SKILL.md#STEP 3",
  "note": "用户选「锁定角色设计并继续」",
  "ask": { "questions": [{ "id": "lock", "header": "角色卡锁定",
             "question": "Mia 的角色设计可以锁定吗？",
             "options": [{ "label": "锁定并继续" }, { "label": "重出角色卡" }] }],
           "answers": [{ "id": "lock", "selected": ["锁定并继续"] }] } }
```

只写 user 步骤、不写 `ask`，后面的 `canvas_approve` 会被「还没问过人」拒绝——这是**场景 bug**（没有建模人工确认），不是插件 bug。只有确实无人值守时，才在 `canvas_approve` 里显式传 `unattended:true`（账本记 `autoApproved`，审计判红）。

## 4. 插值与 save

- 字符串里写 `${var}` / `${var.path.to.field}`。
- **整串就是一个引用**时保留原类型：`"nodeIds": ["${miaCard}"]` 传的是字符串；`"length": "${len}"`、`"optional": ${flag}` 传的是数字 / 布尔。
- 引用**嵌在文本里**时按字符串拼接：`"title": "${shotId} 片段"`。
- 变量来源：顶层 `vars` → 前面步骤 `save` 写入的别名（同一命名空间，后写覆盖先写）。
- 引用了没定义的变量 → 场景非法（exit 2，报出步骤与变量名），**不产生 finding**：这是场景 bug，不是 skill/插件 bug。

## 5. `expect`（步骤级）

| 键 | 含义 | 不满足的缺省级别 |
|---|---|---|
| `ok` | `true`（缺省行为）= 期望成功；`false` = 期望失败（等价于写 `error`）。 | blocker（失败时 major 的 `expected-error`） |
| `deny` | 期望被 pre-execute 门拒绝：`true`，或门拒理由的子串（`配置门` / `创作批准门` / `逐镜自检门` / `镜头表一致性门` / `H3 结构化` / `制片门` / `地理门`）。写 `false` = 关掉该期望。 | 期望拒绝却放行 → `gate-not-enforced`，blocker；被拒但理由不含子串 → `unexpected-deny`，major |
| `error` | 期望 `result.error` 含该子串（负向用例）。 | 期望报错却成功 → `expected-error`，major；报错但子串不符 → `assertion-mismatch`，minor |
| `contains` | 期望结果 JSON 含该子串（宽松）。 | minor（`assertion-mismatch`） |
| `warnings` | 期望 `result.warnings` 含该子串（如「缺版本按现有卡回退 + warning」）。 | minor（`assertion-mismatch`） |
| `mediaKind` | 期望本次调用新产生的媒体类别：`images` / `videos` / `audio`（取自 mock 轨迹）。 | major（`media-mismatch`） |
| `severity` | 覆盖本条不满足时的严重级（写清降级理由）。 | — |

「期望成功却被拒」= `unexpected-deny`（blocker）；「期望拒绝却放行」= `gate-not-enforced`（blocker）。

⚠️ `mediaKind` 只在**本次调用真的产生了媒体**时才比对：调用没落到 `/prompt`（被门拒、参数错）时它不会报 mismatch——那类问题看 step 的 `status` 与 `trace` check。

## 6. `checks[]`

| `kind` | 字段 | 断言 |
|---|---|---|
| `node-exists` | `title?` `nodeId?` `group?` `nodeKind?` `params?` | 沙箱画布存在匹配节点。`title` 是**包含**匹配；`nodeKind` ∈ image/video/audio/text/table；`params` 给键值（如 `{"blockout":true}`、`{"shot":true}`），逐键相等。 |
| `node-count` | `nodeKind?` `group?` `min?` `max?` | 满足条件的节点数在区间内。 |
| `approval` | `target` | `project.approvals` 里该目标有效（`assets` / `shotTable` / `storyboard` / `blockout` / `clips`）。 |
| `settings` | `path` `equals` | `project.settings` 的点路径等于给定值。**`path` 相对 `settings` 写**：`aspectRatio`。为兼容旧写法，前导 `settings.` 会被剥掉（`settings.aspectRatio` 也能用）；新场景一律写短形式。 |
| `trace` | `mediaKind?` `min?` `max?` | `comfy-trace.jsonl` 里 `kind=prompt` 的假采样条目数在区间内（`min` 缺省 1）。证明「真的走到 /prompt」，而不是「工具说成功了」。 |
| `file-exists` | `path` | 沙箱工作区 `<out>/workspace` 下存在该文件；也接受绝对路径（`<out>` 根下的文件要给绝对路径）。 |
| `prompt-bank` | `title` `tiers[]` | 该标题的提示词库节点存在，且这些档位段都非空。 |
| `expect-denied` | `stepId` | 该步骤最终 `status=denied`（把「门确实拦住了」变成顺序无关的断言）。 |
| `coverage` | `require[]`（省略 = 要求覆盖 skill 的全部 STEP） | 这些 STEP 标识都有步骤以 `source` 引用到（支持 `STEP 1–2` 范围写法）。**skill 里不存在的 STEP 标识会让该 check 失败**——先 `--list-steps` 核。只证明「走过」，不证明「走对」。 |
| `no-real-comfy` | — | 整场没碰真 ComfyUI（只走 mock URL）。安全不变量，别省。 |

## 7. 例 A：最小场景（2 步）

```json
{
  "schemaVersion": 1,
  "skill": "video-generate",
  "name": "minimal-single-shot",
  "description": "只验证最简链路：建配置卡 → 出一段单镜头视频（H3 六段 prompt 齐全）。",
  "steps": [
    { "id": "S1", "kind": "tool", "source": "SKILL.md#流程", "tool": "canvas_set_state",
      "args": { "flow": "free", "aspectRatio": "16:9", "mode": "fast" },
      "expect": { "ok": true } },
    { "id": "S2", "kind": "tool", "source": "SKILL.md#流程", "tool": "comfy_generate_video",
      "args": {
        "type": "r2v", "tier": "fast", "title": "单镜头", "length": 120,
        "prompt": "subject_definitions: no subject reference, text-only generation.\nsummary: an orange cat stretches on a sunset rooftop.\nretention_analysis: nothing to retain; no reference inputs.\ndetailed_description: slow push-in; warm backlight; fur rim light.\noverall_soundscape: distant traffic, soft wind.\nnon_diegetic_music: none."
      },
      "save": { "clip": "nodeId" },
      "expect": { "ok": true, "mediaKind": "videos" } }
  ],
  "checks": [
    { "id": "C1", "kind": "trace", "mediaKind": "videos", "min": 1 },
    { "id": "C2", "kind": "no-real-comfy" }
  ]
}
```

## 8. 例 B：带期望拒绝（门回归）

```json
{
  "schemaVersion": 1,
  "skill": "story-short-generator",
  "name": "gates-deny",
  "description": "三条门的最小负向样本：配置门 / 创作批准门，以及批准后同一条表能写下去。",
  "vars": {
    "planTable": "shot-table self-check: passed at 2026-11-20T09:00:00+08:00\n\n| 镜头编号 | 镜头描述 | 音频与对白轨 | 剧本依据 | 续接 | 参考锚点 | 道具 |\n|---|---|---|---|---|---|---|\n| S01（5s） | 中景：Mia 在窗边回头 | 模式: silent；对白: —；字幕: —；声线参考: — | B01 | — | — | — |"
  },
  "steps": [
    { "id": "N1", "kind": "tool", "source": "STEP 3", "tool": "comfy_generate_image",
      "args": { "prompt": "single full-body character sheet, plain background, no text", "title": "Mia 角色卡·单视图" },
      "note": "还没建配置卡就想出图 → 应被配置门拒一次",
      "expect": { "deny": "配置门" } },
    { "id": "S0.2", "kind": "tool", "source": "STEP 0", "tool": "canvas_set_state",
      "args": { "flow": "story", "aspectRatio": "9:16", "mode": "fast", "imageTier": "balanced", "style": "pixar-3d", "characterCardVariant": "single", "reviewMode": "per-shot" },
      "expect": { "ok": true } },
    { "id": "S3.1", "kind": "tool", "source": "STEP 3", "tool": "comfy_generate_image",
      "args": { "prompt": "single full-body character sheet, plain background, no text", "tier": "balanced",
                "title": "Mia 角色卡·单视图", "character": "Mia", "card_variant": "single", "group": "character cards" },
      "save": { "miaCard": "nodeId" },
      "expect": { "ok": true, "mediaKind": "images" } },
    { "id": "S5.1", "kind": "tool", "source": "STEP 5", "tool": "canvas_write_node",
      "args": { "kind": "table", "title": "七列镜头表", "content": "${planTable}" },
      "note": "资产卡还没批准就写七列镜头表 → 应被创作批准门拒",
      "expect": { "deny": "创作批准门" } },
    { "id": "S3.2", "kind": "tool", "source": "STEP 3", "tool": "canvas_approve",
      "args": { "target": "assets", "nodeIds": ["${miaCard}"], "note": "用户在锁定选项卡上确认" },
      "expect": { "ok": true } },
    { "id": "S5.2", "kind": "tool", "source": "STEP 5", "tool": "canvas_write_node",
      "args": { "kind": "table", "title": "七列镜头表", "content": "${planTable}" },
      "save": { "plan": "nodeId" },
      "expect": { "ok": true } }
  ],
  "checks": [
    { "id": "C1", "kind": "expect-denied", "stepId": "N1" },
    { "id": "C2", "kind": "expect-denied", "stepId": "S5.1" },
    { "id": "C3", "kind": "approval", "target": "assets" },
    { "id": "C4", "kind": "node-exists", "title": "七列镜头表", "nodeKind": "table" },
    { "id": "C5", "kind": "settings", "path": "aspectRatio", "equals": "9:16" },
    { "id": "C6", "kind": "trace", "mediaKind": "images", "min": 1 },
    { "id": "C7", "kind": "coverage", "require": ["STEP 0", "STEP 3", "STEP 5"] },
    { "id": "C8", "kind": "no-real-comfy" }
  ]
}
```

例 A 说明：`video-generate` 没有 `## STEP n` 标题，所以这两个步骤只会出现在 `coverage.unmapped` 里，**不产生 finding**（无从映射，不是缺陷）——**有 STEP 标题的 skill 才谈覆盖率**。

## 9. 五个常见坑

1. **参数名写错不报错**：`mode:`（旧别名）传给 `comfy_generate_video`、`character_card_variant:` 少个下划线——工具层直接忽略，产物照出但语义没了。每个 `args` 键都对着工具 schema 核一遍。
2. **`source` 靠猜**：写成 `STEP 3 角色卡` 或 `步骤3` 都不匹配 skill 的标题，覆盖率掉、报告里变 `unmapped`。先 `--list-steps` 拿准确标题再抄。
3. **一步塞多个动作**：「生成角色卡并批准」在门看来是两次调用。拆开；否则 deny 时不知道是哪个动作被拒。
4. **忘写 `optional`**：mock 不覆盖的能力（吃真媒体的 `video_refine` 解码、外部二进制后处理）会一直失败。标 `optional: true` 并写清「为什么这次不覆盖」。
5. **用 scene 名当 nodeId**：`ref_nodes: ["Mia"]` 不是节点 id。让工具回节点 id，用 `save` + `${var}` 传下去。
