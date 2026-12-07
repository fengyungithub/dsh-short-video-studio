# skill dry-run 首次运行报告

> 用 `scripts/skill-dryrun.mjs` 把现有 skill 的执行逻辑跑成可执行场景：**真工具 + 真 pre-execute 门禁 + 假 ComfyUI**，逐条对账「skill 说的」与「工具/门禁实际做的」。
> 本文件只记录**这一轮实际跑出来的**结论（2026-11-20，插件 1.20.0，`story-short-generator` `sha256:c17c8e45…`、`video-generate` `sha256:4f35594f…`）。没建模的能力一律列在 §5，不算已验证。

## 结果

| fixture | skill | verdict | 退出码 | counts | 规模 | 耗时 |
|---|---|---|---|---|---|---|
| `scripts/fixtures/skill-dryrun/story-minimal.json` | `story-short-generator` | **PASS** | **0** | blocker 0 · major 0 · minor 0 · info 1 | 35 步 / 34 次工具调用 / 9 次假采样 / **8 次预期拒绝** / 31 项 checks 全过 | ≈3 s（3176 ms；多次运行 3097–3365 ms，启动占大头；Lead 复测 ~3.1 s） |
| `scripts/fixtures/skill-dryrun/video-generate-minimal.json` | `video-generate` | **PASS** | **0** | 0 · 0 · 0 · 0 | 7 步 / 6 次工具调用 / 4 次假采样 / 1 次预期拒绝 / 9 项 checks 全过 | ≈2.8 s（2824 ms） |
| `scripts/fixtures/skill-dryrun/story-ref-variant-fallback.json` | `story-short-generator` | **PASS** | **0** | 0 · 0 · 0 · 1 | 4 步 / 4 次工具调用 / 2 次假采样 / 5 项 checks 全过 | ≈2.7 s（2739 ms） |

唯一的 `info` 是场景覆盖度缺口（`3.5` 声线、`3.8` 3D 白模未建模，见 §5），不是缺陷。

```bash
node scripts/skill-dryrun.mjs --skill story-short-generator \
  --scenario scripts/fixtures/skill-dryrun/story-minimal.json --out .tmp-skill-dryrun/final-story-minimal
node scripts/skill-dryrun.mjs --skill video-generate \
  --scenario scripts/fixtures/skill-dryrun/video-generate-minimal.json --out .tmp-skill-dryrun/final-video-generate-minimal
node scripts/skill-dryrun.mjs --skill story-short-generator \
  --scenario scripts/fixtures/skill-dryrun/story-ref-variant-fallback.json --out .tmp-skill-dryrun/final-ref-variant
```

8 次预期拒绝（`story-minimal`，每次都命中稳定子串，说明 skill 对门的描述与代码一致）：

| 负例步 | 被哪道门拒 | 证据（report.json） |
|---|---|---|
| `N0.config` 未建配置卡就出角色卡 | `配置门` | `steps[0].status=denied`, `deniedBy=configGateListener`；`checks C21` |
| `N1.scene` 角色卡未锁就出场景卡 | `创作批准门`（第 2 条） | `deniedBy=approvalGateListener`，理由「角色卡还没人工锁定」；`C22` |
| `N5.table` 道具卡未锁就写七列镜头表 | `创作批准门`（第 3 条） | 理由「资产卡还没人工锁定：「铜钥匙道具卡」」；`C23` |
| `N6.video` 分镜未批准就渲 Sxx | `创作批准门`（第 4 条） | 理由「分镜未人工批准」；`C27` |
| `N2.v2-early` S01 未过自检就渲 S02 | `逐镜自检门` | 理由「是本镜的续接来源（selfCheck=pending）」；`C24` |
| `N7.h3` prompt 缺 `retention_analysis` | `H3 结构化 prompt 校验` | 理由「缺失：retention_analysis」；`C29` |
| `N7.plan` 新镜 S03 未落表 | `镜头表一致性门` | 理由「镜头表里没有 S03（新镜 / 拆镜必须先落表再渲）」；`C30` |
| `N8.concat` 片段未落 clips 批准就拼接 | `创作批准门`（第 5 条） | 理由「这些镜头还没有人工片段批准」；`C28` |

门禁链顺序（`report.gates`，deny 归因靠它）：`config → preAskDeliver → h3 → plan → geography → production → shot → approval`。

---

## 1. 发现（skill 侧）

严重度按「会不会让人写错生产流程」判：本轮**没有 blocker / major** —— 两份 skill 的主干流程、8 条门禁、门禁话术都对得上代码。下面 5 条是**文档与实现漂移**，全部属于 `minor`（照文中写不会出错，但会误导读者对门的预期）。

| # | 严重度 | 类型 | 位置（原文） | skill 说 | 工具/门禁实际 | 证据 | 建议 patch |
|---|---|---|---|---|---|---|---|
| F1 | minor | skill 文档漂移 | `skills/story-short-generator/SKILL.md:241` | 「插件每次生成时按配置注入缺省值并在生成前做硬门控（**未建卡 / 画幅 / 角色卡版本**）」 | 配置门**不再**校验角色卡版本（`lib/index.js:6103`「R2/R3 已下线」）。配置 `characterCardVariant=single` + 只有单视图卡 + 请求 `ref_variant='three'` → 放行 | `story-ref-variant-fallback.json`：`S7.v1.status=ok`，`warnings=["角色卡「Mia 角色卡·单视图」没有可用的 three 版配对，按原卡使用"]` | 把这行括号里的「**未建卡 / 画幅 / 角色卡版本**」改成「**未建卡 / 画幅 / blockout3d 顺序（STEP 3.8）**」——配置门现在真正校验的是 `blockout3d` 下先写镜头表/先出场景卡（`lib/index.js:6176` 场景卡顺序门 + `lib/index.js:6874` 写表顺序门）；角色卡版本按同文件 `:717` 与 `:292` 的口径（偏好 + 缺版本回退 warning）另行说明 |
| F2 | minor | skill 文档过期 | `skills/story-short-generator/SKILL.md:274` | 「生成任何卡片前先 `canvas_get_state()` 确认 `aspectRatio`…**没写过 state 时按缺省 16:9 出图——9:16 项目会拿到横版场景卡（L1 实测）**」 | 这个失败模式**已经不可能发生**：配置门在 `configured !== true` 时直接拒绝任何图片/视频生成，所以「没写过 state」根本出不了卡 | `story-minimal.json` `N0.config`：`status=denied`，理由「本项目还没有配置卡：先调用 canvas_set_state(…) 建卡…再生成」；`C21` | 改成「生成前**必须**已有配置卡（配置门会拦），所以只需核对卡里的 `aspectRatio` / 图片档位是否正确；没有「缺省 16:9 兜底」这回事」 |
| F3 | minor | skill 漏项（与工具枚举不一致） | `skills/story-short-generator/SKILL.md:1038` | 「账本按 **4 个 target** 记账（`assets` / `shotTable` / `storyboard` / `clips`）」 | 工具接受 **5 个** target：`lib/index.js:6283` `APPROVAL_TARGETS = ['assets','shotTable','storyboard','blockout','clips']`；同一 skill 的 `:594` 又在用 `canvas_approve(target='blockout')` | 代码核对（`lib/index.js:6283`）+ `SKILL.md:594`「通过 → `canvas_approve(target='blockout', nodeIds=[…])` 落账」 | 在批准账本表里补一行 `blockout`（白模视频已人工看过；`blockout3d` 模式下 Sxx 生成前必需），或注明「第 5 个 target 见 STEP 6.2」 |
| F4 | minor | skill 可审计性 | `skills/video-generate/SKILL.md` 全文 | 以「流程」1–6 段描述动作（`:52-62`），没有 `## STEP n` 标题 | 引擎按 STEP 标题算覆盖度，所以本 skill 的覆盖度恒为「无 STEP 可对账」，场景步骤全部记 `unmapped`（报告里不产生噪音，但也**没有任何步骤级对账证据**） | `--list-steps` 输出「（没有解析到 `## STEP n` 标题）」；`report.coverage.skillSteps=[]` | 把流程 1–6 步改成 `## STEP 1：解析字段` … `## STEP 6：失败不盲重试`（纯标题重排，不改内容）；之后本 fixture 的 `source` 就能逐段对账 |
| F5 | minor | skill 未交代门组差异 | `skills/video-generate/SKILL.md:25` | 「按提示调用 `canvas_set_state(flow='free', aspectRatio=…, mode=…, imageTier=…)` 建卡」 | `flow='free'` 的门组**只开 H3 + 配置门**（`lib/index.js:795` `GATE_PROFILES.free = ['h3']`，配置门是硬门不走 gateOn）。所以同一项目出第二段**不会**被逐镜自检门/批准门/镜头表一致性门拦；而一旦项目是 `flow='story'`（同一项目被片型流程接手，或用户改配置），同一调用会被 `逐镜自检门` 直接拒 | 对照两处实测：`video-generate-minimal.json` `S5.clip2.status=ok`（flow=free）；`story-minimal.json` `N2.v2-early.status=denied`（flow=story，同一调用形状 + 未记录自检） | 在 `:25` 后补一句：「配置卡的 `flow` 决定流程门：`free` 只开 H3 与配置门；切成 `story`/`series` 后，同一项目里出第二段会先要 `extract_frame` + `canvas_record_check(pass)`」 |

### 同时要修的是插件（不是 skill，供 Lead 排期）

| # | 位置 | 说明 |
|---|---|---|
| P1 | ~~`lib/index.js:9051` + `:9367`~~ | **已修（Lead）**：与 F1 同源的插件侧过期说法已改——GUIDANCE 现在写「未建卡 / 显式 width/height 与画幅不一致 / blockout3d 下先写镜头表」并**明说角色卡版本不再是契约门**（缺版本按现有卡回退 + warning，fast 也可用三视图）。`story-ref-variant-fallback.json` 作为该行为的回归 fixture 保留。 |

## 2. 实测「对得上」的部分（明确的正面结论）

这些不是空话——每条都有一步工具调用或一项 check 作为证据；**不要为了写报告去改它们**：

- **5 道批准门全部生效且话术精确**：卡 → 表 → Sxx（含分镜前置）→ 片段 → 拼接。skill `:1052`（门 4「资产 / 镜头表 / 分镜」）、`:932`（「任一输入镜头未落 `clips` 就 deny」）、`:861`（「未进批准账本的镜头，`video_concat` 会直接 deny」）与实测完全一致。
- **镜头表一致性门**：skill `:719`「新镜 / 拆镜必须先把行写进镜头表再渲，否则会被判『镜头表没有该镜』」→ `N7.plan` 原话命中。
- **H3 结构化**：skill `:776 / :780`「正片镜 → Ref2VA 六段式；段名行必须 `段名:` 形式」→ 六段齐全的 prompt 通过、缺一段被拒（`N7.h3`）。
- **逐镜自检门 + 续接前置**：skill `:849`「未 pass 的镜头会被 pre-execute 门挡在下一镜之前」→ `N2.v2-early` 命中，且理由明确指出「是本镜的**续接来源**」（比「最近一镜」更准）。
- **多帧自检的留痕格式**：skill `:842–847` 的 `checks` 七键 + `space` 键全部被工具接受；`verdict=pass` 与 `fail` 冲突时工具会拒绝（本轮未构造该负例，见 §5）。
- **`spaceGate`**：skill `:845`「pass 时必须给 `space`，`frames` 里要有出自上一镜的抽帧，`space=na` 必须在 notes 写 UNEVIDENCED」→ 三条硬约束逐条命中：漏 `space` 键被工具拒（`N7.check-nospace.status=error`，理由「空间对账门未通过：S02 是同场景 续接 镜…」）、带上一镜末帧 + `space=na` + `UNEVIDENCED` 通过（`S7.check2`），且工具落了 `params.selfCheck.spacePair`（上一镜节点 id ↔ 抽帧节点 id）。
- **`SKILL.md:818` 的「占位帧不得写 pass」**：本报告的场景正是这种情况（mock 帧是纯色占位），两份 fixture 的 `checks` 全部写 `na`（`S7.check1/check2`）——skill 把「实验装置里 mock 帧全是占位图、写成 pass 会让整道门变橡皮图章」写进纪律，实测工具接受全 `na` 的 pass，纪律可执行。
- **成片帧数（续接裁剪 + 拼接求和）**：S01 `params.length=124`→`probeMp4.frames=124`；S02（续接）`length=136 / sampledLength=158`→**136**；`拼接成片 params.length=260`→**260**，`duration=10.833s`（= 260/24）。与 `SKILL.md:794`「124 → 136 帧」的口径一致。
- **角色卡版本回退 + warning**（`SKILL.md:292`「按现有卡回退并 warning（不再报错）」）：`story-ref-variant-fallback.json` 原话命中 warning。
- **批准失效的两条铁律**（临时探针，未入库，见 §6 复现说明）：`canvas_record_check(pass)` + `canvas_approve(clips)` 之后**用同一 nodeId 重渲**该镜 → `project.approvals.clips` 整条消失、`selfCheck.status` 回到 `pending`（对应 `:849`、`:861`）；随后 `canvas_set_state(aspectRatio='16:9')`（破坏性配置）→ `breakingRev` 1→2、`approvals={}` 全清（对应 `:1058`）。
- **卡片 1:1 例外**：skill `:401`「道具卡用显式 `width` = `height`」→ 9:16 项目里传 `1024×1024` 不会被配置门的画幅检查拦（`S4.5.prop.status=ok`）。
- **`groupOrder`**：`:263` 声明的十个分组名被原样持久化（`settings.groupOrder`），道具卡/场景卡/分镜/提示词库/片段/交付全部落到对应分组（`checks C1–C8`）。

## 3. 场景自身的简化（不是 skill 缺陷，读结论时要知道）

- **`绑定` 列写卡片标题/版本，不写节点 id**：`vars.table` 被两处（负例 `N5.table` 与正式 `S5.table`）复用，而引擎的 `${var}` 是**单趟插值**（变量值里再写 `${card}` 不会展开）。真正的 id 绑定在视频调用里用 `ref_nodes: ["${card}", "${sceneCard}"]` 表达；计划门也不读该字段。真实 skill 生产时该列应写节点 id。
- **每镜只抽 2 帧**（S01 首帧、S02 首帧 + S01 末帧），skill `:817` 要求首/中/末。占位帧无法判读，帧数不影响流程结论；`spaceGate` 的成对帧要求已按 skill 建模。
- **`checks` 全 `na`**：见上（`SKILL.md:818`）。
- **固定时间戳**：`shot-table self-check: passed at 2026-11-20T09:30:00+08:00`（门只匹配 `shot-table self-check: passed`），保证可重复。
- **不建声线、不做 3D 白模、不生成铅笔图、不走精修/补帧**（§5）。

## 4. 引擎 / mock 的问题（本轮上报并处理）

| # | 状态 | 说明 |
|---|---|---|
| E1 | **已修（Lead）** | `canvas_write_node` 原本每次真的拉 Chrome 渲 PDF（当时的 `lib/index.js:6842` 直连 `exportTextNode`，约 3.5–3.7 s/节点）。原 `story-minimal` 16.5–21 s 且抖动，主要耗时就是这个交付副作用。现在导出走 `textExportEnabled()`（`lib/index.js:5056`，调用点 `lib/index.js:6858`）：`DSH_SVS_DRYRUN=1` 或 `DSH_SVS_TEXT_EXPORT=off/0/false` 时关闭，**同一 fixture 降到约 3–7 s**，15 s 预算达成。（这也是给离线 CI 的逃生阀：`DSH_SVS_TEXT_EXPORT=off` 关掉全局文本导出。） |
| E2 | **已修（Lead）** | **续接镜「裁掉继承帧」曾在 mock 里没模拟**（节点记 136、文件 158 帧 → 拼接记 282）。现在 mock 按 `context_length` 裁剪续接段、拼接图按各段求和：同一次运行里 S01 124→124、S02 136→**136**、拼接 260→**260**（`probeMp4` 实测，duration 10.833 s）。⇒ dry-run **可以**验收交付帧数口径；但**时长只到帧数口径**（mock 的 duration = frames/fps），真实播放时长、音轨拼接与音画同步仍不可验证。 |

## 5. 本轮**没有**验证的东西（不要当成通过）

- **STEP 3.5 声线**（试镜 → 抽声线 → 听核 → 入库）：需要真实音频；mock 只有静音 WAV，`audio_ref_nodes` / `<Audio N>` / 声线一致性一条都没跑。场景覆盖度里 `3.5` 是缺口。
- **STEP 3.8 + STEP 6 `blockout3d`**（3D 蓝图 → 代表帧 → 白模视频 → `ref_video_nodes` → `target='blockout'` 批准）：需要 `blockout-3d` 的脚本产物，mock 没有 3D 运行时；`3.8` 是缺口。
- **`pencil` 分镜图、`storyboardMode` 切换后的乱序校验**。
- **STEP 8 的 `video_refine`（超分/重生成）与 `video_interpolate`（补帧）**：吃真实媒体探测，本轮按 `delivery=native` 完全没做；成片级 `conform` 也没做。
- **`batch` 审查模式**（本轮只建模 `per-shot`）；同理 `shotGate=frames|off`、`spaceGate=false`、`geographyGate=true` 的变体未跑。
- **`canvas_record_check` 的两条负例**：`verdict=pass` + `checks.xxx=fail` 的拒绝、`frames` 拿别镜帧充数被挡——代码里有，本轮未构造。
- **转场镜**（`type='i2v'` + 首末帧 + 可选 `continuity_from`）、**锚点式重渲**、**重渲的续接链连锁**：只验证了「重渲会让该镜 clips 批准失效 / selfCheck 归 pending」，没验证下游顺次重渲。
- **真机观感**：角色一致性、口型、字幕烧录/无字幕、参考图污染、模型质量——dry-run 的帧是纯色占位图，一律不可判。
- **真机 ffmpeg 路径**：`DSH_SVS_DRYRUN=1` 强制关 ffmpeg，拼接/抽音轨走的是 ComfyUI 纯节点链路；**成片时长只到帧数口径**（mock 的 duration 由 frames/fps 推导），真实播放时长、音轨波形与音画同步不可验证。
- **真实媒体体积 / `send_file` 20 MiB 上限**、飞书自动送达。

## 6. 复现与后续

- 三个 fixture 的运行命令见文首；单份报告在 `<out>/report.md`（人读）与 `<out>/report.json`（机器读）。
- 「批准失效」两条探针的复现方式（未入库，避免 fixture 越长越难读）：
  1. 起一条单镜头流程（`set_state` → 角色卡 → `approve(assets)` → 七列镜头表 → `approve(shotTable)` → 提示词库 → S01 片段 → 抽帧 → `canvas_record_check(pass)` → `approve(clips)`），再用**同一 `nodeId`** 重渲 S01：期望 `project.approvals.clips` 消失、`selfCheck.status='pending'`；
  2. 在批准齐全后 `canvas_set_state(aspectRatio='16:9')`：期望 `breakingRev` +1、`approvals={}`。
- 后续建议（按性价比）：
  1. 修 F1/F2/F3（纯文档，5 分钟，避免读者按过期说法设计流程；P1 已由 Lead 修掉）：F1 建议把这行的「角色卡版本」换成「blockout3d 顺序（STEP 3.8）」，F2 删掉「缺省 16:9 出图」的过期警告，F3 在账本表补 `blockout`；
  2. 给 `video-generate` 加 STEP 标题（F4），并把 `flow` 与门组的关系写清（F5）；
  3. 下一轮场景补 **`batch` 审查 + `spaceGate=false` + 转场镜** 与 **声线链路**（需要 mock 支持音频参考/真实 WAV 时长校验后再做）；
  4. （已由 Lead 完成）mock 已按 `context_length` 裁剪继承帧、拼接图按段求和；下一步可考虑把「音轨拼接长度」也做成可断言项。
