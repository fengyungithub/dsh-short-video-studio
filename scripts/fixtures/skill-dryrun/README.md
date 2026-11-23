# skill dry-run 场景（fixtures）

本目录是 `scripts/skill-dryrun.mjs` 的**回归场景库**：每份 JSON 把某个 skill 文本里的一段执行逻辑翻译成「真实工具调用 + 真实门禁 + 假 ComfyUI」的可执行步骤，跑完把「skill 说的」与「工具/门禁实际做的」逐条对账。

- 引擎与场景语义：`scripts/skill-dryrun.mjs`（CLI）、`scripts/skill-dryrun/{runner,checks,scenario,skilldoc,report}.mjs`
- 场景格式自足参考（推荐先读）：`skills/skill-dryrun-debugger/references/scenario-format.md`
- 首次运行的结论与缺陷清单：[`docs/skill-dryrun-first-run.md`](../../../docs/skill-dryrun-first-run.md)

## 1. 现有 fixture

| 文件 | skill | 模型化的路径 | 规模 |
|---|---|---|---|
| `story-minimal.json` | `story-short-generator` | 单片全流程：配置门 → STEP 0 配置 → 简报/大纲 → 角色卡 → **STEP 3.9 美术方向前置（方向卡 `asset_kind='none'` 在角色卡未锁状态下放行——豁免来自声明；反向护栏：漏声明 + 标题含「场景卡」→ 被识别成资产卡并 deny）** → 场景卡（未锁角色卡时 deny，仅指契约卡）→ 道具卡 → 七列镜头表（未锁道具卡时 deny）→ 镜头表自检戳 + shotTable 批准 → 分镜 + storyboard 批准（未批准时 Sxx 视频被拒）→ S01 片段 → 抽帧 → S02（S01 未过自检被拒）→ 自检 pass → S02 续接片段 → 空间对账（漏 `space` 键被工具拒绝 + `space=na`/UNEVIDENCED）→ 拼接（未落 clips 批准被拒）→ 交付清单；另含 H3 六段缺失、新镜未落表两条门负例 | 40 步 / 38 次工具调用 / 9 次预期拒绝 / 11 次假采样 |
| `video-generate-minimal.json` | `video-generate` | 自由流程（输入框手动出片）：配置门 → `canvas_set_state(flow='free')` → 参考图上画布 → r2v 出片 → 抽首帧 → i2v 出片 | 7 步 / 6 次工具调用 / 1 次预期拒绝 / 4 次假采样 |
| `story-ref-variant-fallback.json` | `story-short-generator` | 角色卡版本回归：配置 `characterCardVariant=single`、画布只有单视图卡时，视频请求 `ref_variant='three'` → 不报错、不被配置门拦，**按现有卡回退 + warning**（SKILL.md:292）；同一调用的反证是「配置=单视图却引用三视图卡会被 deny」已过期（见 `docs/skill-dryrun-first-run.md`） | 4 步 / 4 次工具调用 / 2 次假采样 |

**刻意不覆盖**（不要在报告里当作已验证）：

- `story-short-generator` **STEP 3.5 声线**：试镜链路要真实音频（抽声线、听核、入库），假 ComfyUI 只能给静音 WAV，判不了声线一致性。
- **STEP 3.8 + STEP 6 的 `blockout3d`**：3D 白模要 `blockout-3d` skill 的脚本产物（set / 代表帧 / 白模视频 / 场景指纹），mock 里没有 3D 运行时；`ref_videos` 的注入路径本轮也未验证。
- **STEP 6 的 `pencil` 分镜图**：只是分镜文本的可视化变体，对门禁无新增语义（`storyboardMode` 的 `text` 分支已覆盖）。
- **STEP 8 的 `video_refine` / `video_interpolate`**：精修/重生成/非整数倍补帧要吃真实媒体探测，dry-run 里应标 `optional: true`；本轮直接不做（`delivery=native`）。
- **真机观感**：角色一致性、口型、字幕烧录、模型质量一律不可验证（见 §5）。

## 2. 怎么跑

```bash
# 两个 fixture（退出码 0 = pass）
node scripts/skill-dryrun.mjs --skill story-short-generator \
  --scenario scripts/fixtures/skill-dryrun/story-minimal.json \
  --out .tmp-skill-dryrun/fixtures-story

node scripts/skill-dryrun.mjs --skill video-generate \
  --scenario scripts/fixtures/skill-dryrun/video-generate-minimal.json \
  --out .tmp-skill-dryrun/fixtures-video

# 角色卡版本回归（小场景，~3 s）
node scripts/skill-dryrun.mjs --skill story-short-generator \
  --scenario scripts/fixtures/skill-dryrun/story-ref-variant-fallback.json \
  --out .tmp-skill-dryrun/fixtures-ref-variant
```

- **`--out` 必须指向临时目录**（`.tmp-skill-dryrun/...`）：沙箱会清空 `<out>/workspace` 与 `<out>/mock`。不要指到仓库根。
- `--json` 只把 `report.json` 打到 stdout（适合喂给下游断言）；`--quiet` 不打印 mock 启动行。
- 退出码：`0` = 无 blocker/major；`1` = 有阻断项；`2` = 用法/场景/环境错误（场景 JSON 不合法、变量未定义、skill 找不到）。

单次运行约 3 s（启动占大头：35 步的 `story-minimal` 也只要 ~3 s）；`canvas_write_node` 的 PDF 导出在 dry-run 下被关闭（见 §5）。

## 3. 怎么读报告

每次运行在 `--out` 下生成：

```
<out>/report.json        机器可读（报告的唯一真相源）
<out>/report.md          人读版（发现表 / 步骤对账 / 检查项 / 覆盖率 / 门禁链 / 局限）
<out>/workspace/         throwaway 工作区（canvas/<session>/project.json、mock 媒体）
<out>/mock/comfy-trace.jsonl   假 ComfyUI 的 /prompt · /upload · /view 轨迹
```

`report.json` 关键字段：

| 字段 | 含义 |
|---|---|
| `verdict` | 只看 `blocker` + `major`：两者都为 0 才是 `pass`。`minor` / `info` 不阻断但必须出现在 `findings` 里。 |
| `counts` | `{blocker, major, minor, info}` |
| `steps[]` | 每步 `status`：`ok` / `denied`（pre-execute 门拒绝）/ `error`（工具返回 `ok:false` 或参数不合法）/ `skipped`（`optional:true` 且没跑通）。`expected`/`actual`/`deniedBy`/`result` 是归因用的。 |
| `checks[]` | 场景 `checks[]` 的执行结果 + 一条引擎不变量 `invariant:trace-vs-generation`（成功生成调用数必须等于 `/prompt` 次数）。 |
| `findings[]` | 对账出的问题，带 `severity` / `code` / `step` / `skillRef` / `expected` / `actual` / `fix`。 |
| `coverage` | skill 的 STEP 标题 ↔ 场景步骤的 `source`；`uncovered` 是没建模的 STEP，`unmapped` 是 `source` 对不上任何 STEP 的步骤。 |
| `gates[]` | 本次实际执行的门禁顺序（deny 归因靠它：先命中的门赢）。 |
| `stats` | `mockPrompts` / `mockUploads` / `toolCalls` / `denies` / `byKind`。 |

常见 finding code：`gate-not-enforced`（期望 deny 却成功）、`unexpected-deny`（期望成功却被拒）、`invalid-args` / `unknown-arg`（参数名/类型写错——宿主会静默忽略未知参数）、`missing-artifact`（checks 断言失败）、`trace-mismatch`（说成功但没采样）、`uncovered-step` / `scenario-ungrounded`（覆盖度）。

## 4. 怎么写一份新场景

1. **先拿 STEP 标题**：`node scripts/skill-dryrun.mjs --skill <name> --list-steps`。`source` 必须能对上其中一项（`STEP 3` / `STEP 5.5`；范围写 `STEP 1–2` 会同时覆盖 1 和 2）。**对不上 = 覆盖度记 `unmapped`，报告里就少了「这步走的是 skill 哪一段」的证据**。没有 STEP 标题的 skill（如 `video-generate`）只能写章节名（`SKILL.md#流程`），此时 `coverage.skillSteps` 为空、不会报未覆盖——这是 skill 侧的可审计性缺口，不是场景写错。
2. **一步只做一个动作**。生成与批准要拆开（门只认调用），否则 deny 时无法归因。用户点选项卡用 `kind: "user"`，加载别的 skill 用 `kind: "host"`，纯说明用 `kind: "note"`。
3. **负例写 `expect.deny`**，值是门禁理由里的**稳定子串**：`配置门` / `创作批准门` / `逐镜自检门` / `镜头表一致性门` / `H3 结构化` / `制片门` / `地理门`。工具自身报错（不是门拒绝）用 `expect.error`。
4. **节点 id 用 `save` + `${var}` 流下去**，不要手写/猜 id。`save: {"card": "nodeId"}` 空串取整个结果。
5. **`${var}` 是单趟插值**：`vars` 里存了 `${card}` 这种嵌套引用**不会**再展开。所以把「含节点 id 的表格正文」直接写在 `args.content` 里（插值一次即完成），或先用 `save` 把 id 存成变量、再在文本里嵌 `${card}`。
6. **checks 的字段名是契约**：`node-exists` 用 `title`/`nodeId`/`nodeKind`/`group`/`params`；`node-count` 用 `nodeKind`/`group`/`min`/`max`（**没有 `kind`**）；`file-exists.path` 相对 `<out>/workspace`；check 自己的 `id` 与节点 id 无关。
7. **确定性**：不写随机种子、不写 `Date.now()`；时间戳写成固定串（如 `shot-table self-check: passed at 2026-11-20T09:30:00+08:00`——门只匹配 `shot-table self-check: passed`）。
8. **mock 不支持的能力标 `optional: true`**，并在报告/文档里说明「未验证」，不要让它变成假的 blocker。

## 5. dry-run 的边界（写进结论时别越界）

- 假 ComfyUI 只保证**流程 / 参数 / 门禁**正确：图片是真尺寸纯色 PNG，MP4 只有容器头（可被 `probeMp4` 读出尺寸/帧数，但不可播放），音频是静音 WAV。**观感 / 角色一致性 / 口型 / 字幕烧录 / 模型质量不可验证**。
- `DSH_SVS_DRYRUN=1` 下**本地 ffmpeg 被强制关闭**：拼接、抽音轨、重定时都走 ComfyUI 纯节点链路，**真机 ffmpeg 路径未覆盖**。
- **文本节点的 PDF/HTML 导出在 dry-run 下关闭**（`DSH_SVS_DRYRUN=1` 时 `textExportEnabled()` 返回 false；也可显式 `DSH_SVS_TEXT_EXPORT=off`）。不关的话每次 `canvas_write_node` 会真的拉 Chrome 渲 PDF，约 3.5–4s/节点——那是交付侧代价，和门禁无关。
- **成片帧数可以验收，但只到帧数口径**：mock 已按 `context_length` 模拟「续接镜裁掉继承帧」、拼接图按各段求和——S01 `124→124`、S02 `136→136`（`sampledLength=158`）、`拼接成片 260→260`，`probeMp4.frames` 与节点 `params.length` 一致。**但 mock 的时长是 `frames/fps` 推导的**：真实播放时长、音轨波形与音画同步不在验证范围。
- **占位帧 → `canvas_record_check` 的 `checks` 写 `na`**：`skills/story-short-generator/SKILL.md:818` 明确规定「抽帧不可判读时写 na，不得写 pass 冒充已核」。两份 fixture 都按这条写（`spaceGate` 开时 `space=na` + notes 里 `UNEVIDENCED`）。
- 场景通过 **≠** skill 在任意输入下都正确：只证明被建模的这条路径成立。

## 6. 门禁顺序（deny 归因用）

`config → preAskDeliver → h3 → plan → geography → production → shot → approval`

同一调用被多道门命中时，**报的是最先命中的那道**。例如「S02 在 S01 未过自检时渲」：即便资产/镜头表也没批，报告里仍然只出现 `逐镜自检门`（shot 在 approval 之前）。写负例时期望值要与这个顺序一致。
