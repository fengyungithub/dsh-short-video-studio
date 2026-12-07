# Skill 试运行调试器（skill dry-run）

> 一句话：把一份 skill 的**执行逻辑**变成可执行场景，在一次性沙箱里用**真插件工具 + 真 pre-execute 门**跑一遍，只有 ComfyUI 采样、ffmpeg 编码与媒体字节是假的。产出一份能归因到「skill 缺陷 / 场景缺陷 / 插件缺陷」的报告。
>
> 面向人的流程在 `skills/skill-dryrun-debugger/SKILL.md`；场景字段在 `skills/skill-dryrun-debugger/references/scenario-format.md`；finding 分级与归因在 `skills/skill-dryrun-debugger/references/findings-and-triage.md`。本文讲**它是什么、怎么接、能证明什么**。

## 1. 它解决什么问题

本插件的 skill 不是散文，是**契约**：它规定 agent 该调哪个工具、传什么参数、按什么顺序推进，而插件用 `tools/pre-execute` 门把这些契约变成代码（配置门 / 创作批准门 / 镜头表一致性门 / 逐镜自检门 / H3 结构化 prompt 门 / 制片门 / 地理门 / 白模门）。于是最多的故障不是「片子难看」，而是：

- skill 让 agent 调一个**参数名不存在**的工具参数 → 工具静默忽略，流程照跑、语义没了；
- skill **漏了一步**（没写 `canvas_approve`、没写渲后自检）→ 后面每一镜都被门拒绝；
- skill 的写法**与门自相矛盾**（`title` 不带 `Sxx`、`length` 与镜头表时长对不上）；
- 插件门**没按文档生效**（plugin bug，skill 没写错）。

这些都能在**不花一次采样**的前提下测出来——因为它们全是「参数 → 画布节点/批准/文件」的数据流，与像素无关。真渲染只用来回答「好不好看」，那是人工抽帧的活，不是这套工具的活。

## 2. 架构

```
node scripts/skill-dryrun.mjs --skill <skill> --scenario <file.json> [--out DIR]
        │
        ├─ skilldoc.mjs    读 skill：front-matter / `## STEP n` 标题 / references / 内容哈希
        ├─ scenario.mjs    读场景：校验结构、${var} 插值、save 记账（失败 = exit 2）
        ├─ runner.mjs      ┌ 起进程内假 ComfyUI（port 0）
        │                  ├ 设环境：DSH_SVS_DRYRUN=1 / DSH_SVS_COMFY_URL=<mock> / DSH_SVS_FFMPEG='' / gates 全开
        │                  ├ import lib/index.js 的 apply(mockCtx) → 拿到**同一份**工具定义 + 全部 pre-execute 监听器
        │                  └ 逐步执行：参数校验 → 按真实顺序跑门 → 真工具 execute → 对账 expect
        ├─ checks.mjs      跨步骤断言：节点 / 批准 / settings / trace / 文件 / 提示词库 / 覆盖 / 隔离
        └─ report.mjs      report.json + report.md + 控制台摘要 → 退出码
```

四件事让结论可信：

| 层 | 真假 | 说明 |
|---|---|---|
| 工具 | **真** | 直接 `apply(mockCtx)` 注册插件自带的工具定义与实现，参数校验、画布落盘、warning 口径全走生产代码。 |
| 门禁 | **真** | 收集 `tools/pre-execute` 监听器，按宿主的真实 waterfall 顺序（`prepend` 先、后注册的 prepend 先跑）执行 —— 报告里的 `gates[]` 就是这次实际装的顺序。 |
| ComfyUI | **假** | 进程内 HTTP server（端口 0）：`/prompt` 收完整 graph，`/history/:id` 立即 completed，`/view` 回按 graph 推导的占位媒体。 |
| 媒体 | **假** | PNG 尺寸真实；MP4 只有容器头（`probeMp4` 能读尺寸/帧数/时长，**没有码流、不可播放**）；WAV 静音。 |
| 工作区 | **一次性** | `<out>/workspace` 里放 `canvas/<sid>/project.json` 与资产库；跑完整个目录可丢。 |

**为什么 mock 就够**：插件对「生成」的判定只依赖 graph 结构、`/prompt` 是否发生、产物文件的尺寸/时长、以及门读到的画布状态——这些都是数据。假媒体把这几项都做对了（尺寸从 graph 推导，所以 `probeMp4`、时长校验、`image_crop` 的矩形都成立），因此门与工具的判定路径是**真的**。

## 3. 能验证 / 不能验证

| 能验证（机械契约） | 不能验证（需要真机 / 人工） |
|---|---|
| 工具名、参数名、枚举值是否真实 | 画面好不好看、构图是否成立 |
| 每道门在「不满足前置」时是否真的拒绝 | 角色像不像、口型对不对、字幕压得准不准 |
| 门拒绝的**理由**是否是 skill 指的那道门 | 模型行为、prompt 的实际表现 |
| 按 skill 顺序执行后，节点 / 批准 / settings 是否真落下 | 真实耗时与成本（报告里的 `durationMs` 只是试运行耗时） |
| prompt 是否满足 H3 结构化段要求 | 生成质量（fast vs quality 的差异） |
| mock 采样次数与「成功生成调用数」是否一致 | ffmpeg 真路径（拼接/抽音轨/重定时的本地二进制分支） |

## 4. CLI 参考

### 4.1 `scripts/skill-dryrun.mjs`

```bash
# 造场景用的两个查询（不执行）
node scripts/skill-dryrun.mjs --skill story-short-generator --list-steps
node scripts/skill-dryrun.mjs --skill story-short-generator --list-tools

# 骨架 → 填成真实场景 → 跑
node scripts/skill-dryrun.mjs --skill story-short-generator --scaffold > /tmp/story-30s.json
node scripts/skill-dryrun.mjs --skill story-short-generator --scenario /tmp/story-30s.json
node scripts/skill-dryrun.mjs --skill story-short-generator --scenario /tmp/story-30s.json --json --out .tmp-skill-dryrun/story
```

| 参数 | 说明 |
|---|---|
| `--skill <name\|path>` | skill 名（先找插件包内 `skills/<name>`，再找 `~/.dsh/skills/<name>`）或目录路径。 |
| `--scenario <file>` | 场景 JSON（v1）。 |
| `--out <dir>` | 产物目录。缺省 `.tmp-skill-dryrun/runs/<YYYYmmddHHMMSS>-<skill>-<scenario>`。**只清理自己创建的目录**：目录非空且缺 `.skill-dryrun-sandbox` 标记 → 拒跑（exit 2）；同一 `--out` 重跑会先清空 `workspace/`、`mock/`、旧报告，保证结论不被上次状态污染。 |
| `--force-clean` | 破例清理「存在但没有沙箱标记」的 `--out` 目录（**危险**：连里面已有的 `workspace/`、`mock/` 一起删）。缺省行为是拒绝，只在确认那是废弃目录时用。 |
| `--session <id>` | 覆盖沙箱 sessionId（缺省取 `scenario.session.id`，再缺省按 skill+场景名推导）。 |
| `--json` | 只把 `report.json` 打到 stdout（CI 用）。 |
| `--quiet` | 不打印 mock 启动行与进度。 |
| `--no-keep` | 跑完删沙箱（**报告一起删**；要留存就自己传 `--out`）。 |
| `--list-steps` | 只打印 skill 的 `## STEP n` 标题（`id` / 行号 / 标题），不执行。造场景前先跑它。 |
| `--list-tools` | 打印全部注册工具的 `名称<TAB>参数:标记`（必填带 `*`、枚举写 `[a\|b]`，如 `type:*[r2v\|i2v]string`），不执行。**不需要 `--skill`**。写 `args` 前用它抄**准确**的参数名与枚举。 |
| `--scaffold` | 按 skill 的 `## STEP n` 在 stdout 打印一份场景骨架（每个 STEP 一个 `note` 步 + `no-real-comfy` / `coverage` 起步 checks），重定向成文件再逐条填。不执行；也要 `--skill`。 |
| `--help` | 用法。 |

退出码：`0` = pass（无 blocker/major）；`1` = 有 findings；`2` = 用法 / 场景 / 环境错误（含变量未定义、`--out` 不是沙箱、skill 找不到）。

**运行位置**：脚本随插件包分发，不在用户工作区里。cwd 不是插件包根时，用绝对路径执行引擎（skill 里给了定位片段）：

```bash
ENGINE="$(find "$HOME/.dsh/profiles" -maxdepth 7 -path '*node_modules/dsh-short-video-studio/scripts/skill-dryrun.mjs' 2>/dev/null | head -1)"
node "$ENGINE" --skill story-short-generator --list-steps
```

`--out` 缺省落在**当前工作区**，所以从任何目录运行都不会写脏插件包。

### 4.2 `scripts/skill-check.mjs`（静态，零执行）

```bash
node scripts/skill-check.mjs skill-dryrun-debugger
node scripts/skill-check.mjs story-short-generator --json
node scripts/skill-check.mjs --selftest
```

| 参数 | 说明 |
|---|---|
| `<skill-dir-or-name>` | 位置参数（不是 `--skill`）。 |
| `--json` | 打一个 JSON 对象到 stdout。 |
| `--quiet` | 人类报告：省略 info 与逐节明细。 |
| `--selftest` | 跑内置断言（临时 fixture，跑完删除）。 |

退出码：`0` 只有 info/minor、`1` 有 blocker/major、`2` 用法或解析失败。

检查项（9 组，全部基于文件文本，不调模型、不写文件）：front-matter（`name` 必须等于目录名）/ `meta.yaml` 必备键 / `.dsh-studio-manifest` 是否存在（外部 skill 缺失只提示）/ 工具名对照真实注册表（`unknown-tool`）/ 字面调用里的参数名与枚举（`unknown-param`、`invalid-enum`）/ `references/` 路径存在性（`missing-reference`）/ STEP 标题重复与跳号（`duplicate-step`、`step-gap`）/ 跨 skill 指针（`dead-skill-reference`）/ 未使用的 reference 文件（`unreferenced-reference`）。

## 5. 场景格式（速览）

完整定义与两个可跑示例：`skills/skill-dryrun-debugger/references/scenario-format.md`；机器可读 schema：`schemas/skill-dryrun-scenario.schema.json`。

```json
{
  "schemaVersion": 1,
  "skill": "<skill 目录名>",
  "steps": [
    { "id": "S3.1", "kind": "tool", "source": "STEP 3", "tool": "comfy_generate_image",
      "args": { "prompt": "…", "title": "Mia 角色卡·单视图" },
      "save": { "card": "nodeId" },
      "expect": { "ok": true, "mediaKind": "images" } }
  ],
  "checks": [{ "id": "C1", "kind": "no-real-comfy" }]
}
```

必填只有 `schemaVersion`（=1）/ `skill` / `steps`；`name` 缺省取文件名。

## 6. 给一个新 skill 加场景

1. `node scripts/skill-check.mjs <skill>` —— 先把静态问题清掉（参数名写错会静默忽略，别带病试运行）。
2. `node scripts/skill-dryrun.mjs --skill <skill> --list-steps` —— 抄准确的 STEP 标题，`source` 用它们；也可以直接 `--scaffold > scenario.json` 拿骨架再填。
3. 读 skill 的 STEP 0：把**它给用户的选择**具体化成 `vars`（风格 / 画幅 / 档位 / 审查节奏）。不要发明 skill 没给的取值。
4. 按执行顺序写 `steps`：一句指令一步；工具回 id 就 `save`，后面 `${var}` 引用；`title` 用 skill 规定的产物名（`Sxx 片段`、`Mia 角色卡·单视图`）。
5. 给它声称强制的每道门各写一条**期望拒绝**（见 SKILL.md 的门对照表），并配 `expect-denied` check。
6. 写 `checks`：至少 `no-real-comfy`；再按 skill 的关键产物加 `node-exists` / `approval` / `settings` / `prompt-bank` / `trace` / `coverage`。
7. `--json` 跑，看 `findings` 与 `coverage`；有 finding 按 `references/findings-and-triage.md` 归因，别急着改场景或 skill。

## 7. `report.json` 字段

| 字段 | 含义 |
|---|---|
| `schemaVersion` / `tool` / `version` | 报告格式（1）/ `skill-dryrun` / 插件版本。 |
| `skill` `{name,path,hash}` | 被调 skill；`hash` 是内容哈希（判回归用）。 |
| `scenario` `{name,path,hash}` | 场景；`hash` 是场景文件的 **sha256 内容哈希**（前 16 位，带 `sha256:` 前缀）。skill 与 scenario 两个 hash 都可用作回归指纹。 |
| `startedAt` / `durationMs` | 起跑时间 / 试运行耗时（不是渲染耗时）。 |
| `sandbox` `{root,workspace,sessionId}` | 一次性沙箱位置。 |
| `verdict` / `counts` | `pass` 当且仅当 `blocker==0 && major==0`；`counts` 含 blocker/major/minor/info。 |
| `gates` `[{order,name}]` | 本次实际注册的 `tools/pre-execute` 监听器与真实顺序（门 + 投递钩子），用来解释「为什么这条拒因先出现」。 |
| `steps[]` | `{id,kind,source,tool,note,expected,optional,status,actual,severity,message,mediaKind,deniedBy,result}`；`status` ∈ `ok`/`denied`/`error`/`skipped`。 |
| `checks[]` | `{id,kind,status,detail}`，`status` ∈ `pass`/`fail`/`skip`；含引擎自动加的 `invariant:trace-vs-generation`。 |
| `coverage` | `{skillSteps:[{id,title,line,coveredBy}],uncovered:[],unmapped:[]}`。 |
| `findings[]` | `{severity,code,title,step,skillRef,expected,actual,fix}`，按 severity 降序、再按 step 排。 |
| `stats` | `{mockPrompts,mockUploads,toolCalls,denies,byKind}`（`byKind` 是假产物的类别计数）。 |
| `scenarioWarnings` | 场景装载期的警告（如场景声明的 skill 与 `--skill` 不一致）。 |
| `limitations[]` | 本次运行**不能**证明什么（见 §9）。 |

## 8. 隔离保证

- **网络**：`DSH_SVS_COMFY_URL` 指向进程内假 server（`127.0.0.1:<随机端口>`），真 ComfyUI 从头到尾不被访问；`no-real-comfy` check 会自证 URL 与 ffmpeg 状态。
- **ffmpeg**：`DSH_SVS_DRYRUN=1` + `DSH_SVS_FFMPEG=''`，`detectFfmpeg({force:true})` 必须返回 `null`（假 MP4 没有码流，真 ffmpeg 会炸）；拼接 / 抽音轨走 ComfyUI 纯节点链路。
- **文件**：工作区是临时/指定目录，画布与资产库都在里面；只动 `<out>`，且拒绝对「非自己创建的目录」动手。
- **技能安装**：`DSH_SVS_SKILL_REFRESH=off`、`DSH_SVS_SKILL_INSTALL=off` —— 试运行不会刷新/安装 skill。
- **配置**：`DSH_SVS_CONFIG` 指向 `<out>/svs-config.json`，内容取场景的 `preset.config`（缺省 `{}`）——**不读运行者本机的 `~/.dsh/dsh-short-video-studio.json`**。那份文件里的档位钉选/策略决定「某档解析到哪个实现」，会让同一个场景在开发机通过、在干净机器上挂（实测：干净安装下三档默认全是非链式实现——`shot-chain-continuity.md` §67 的刻意设计——于是续接镜报「上一镜没有链式序号」）。场景需要链式实现时自己钉：`preset.config.tiers['video.reference2video'].fast = '<链式实现 id>'`。
- **门禁**：**不关**。试运行的意义就是让门真跑；关掉门等于自证清白。
- **用户画布**：不读不写——沙箱 `project.json` 是唯一真相。

## 9. 限制与已知边界

引擎会把**前五条**写进报告的 `limitations[]`，交付时必须原样转述；**后两条**是引擎行为（不在 `limitations[]` 里），同样要讲清：

- 只保证流程 / 参数 / 门禁正确；产物是占位媒体（PNG 尺寸真、MP4 只有容器头、WAV 静音）。
- 观感、角色一致性、口型、字幕烧录、模型质量无法验证。
- ffmpeg 被强制关闭：拼接 / 抽音轨 / 重定时的**真机 ffmpeg 路径未覆盖**。
- 需要真实媒体探测的实现（精修 / 重生成 / 非整数倍补帧）可能不可用 —— 把这些步骤标 `optional: true` 并在报告里说明。
- 场景是「skill 文本」的人工翻译：**场景通过 ≠ skill 在任意输入下都正确**，只证明被建模的这条路径成立。
- `kind` 为 `user` / `host` / `note` 的步骤**只留痕不执行**：它们证明「场景走到了」（覆盖率），不证明宿主真的做了。
- `expect.mediaKind` 的两种失败都会报：产物类别不符（`videos` ≠ `images`），以及**该步 `status=ok` 却完全没有 `/prompt`**（路由到不产媒体的实现）。被门拒绝 / 报错的步骤不重复报 media mismatch（门禁 finding 已经说明原因）。

## 10. 相关文件

| 文件 | 作用 |
|---|---|
| `skills/skill-dryrun-debugger/SKILL.md` | agent 执行流程（STEP 0–6）+ 内嵌可跑场景示例 |
| `skills/skill-dryrun-debugger/references/scenario-format.md` | 场景字段 / 插值 / expect / check / 示例 |
| `skills/skill-dryrun-debugger/references/findings-and-triage.md` | 严重级、code 词表、三方归因、补丁写法 |
| `schemas/skill-dryrun-scenario.schema.json` | 场景 JSON Schema（draft-07） |
| `scripts/skill-dryrun.mjs` + `scripts/skill-dryrun/` | 试运行引擎 |
| `scripts/skill-check.mjs` | 静态检查 |
| `scripts/lib/mock-comfy-core.mjs` | 假 ComfyUI 内核（与实验 CLI 共用） |
