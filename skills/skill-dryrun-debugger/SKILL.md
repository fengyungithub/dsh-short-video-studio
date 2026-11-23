---
name: skill-dryrun-debugger
description: 调试本插件自带的 skill：先静态检查（scripts/skill-check.mjs），再把 skill 的每个 STEP 降维成一份可执行场景，在一次性沙箱 + 假 ComfyUI 里用**真插件工具、真 pre-execute 门**跑一遍（scripts/skill-dryrun.mjs），把「skill 说这么做、插件门却拒绝」的差异归因成 SKILL 缺陷 / 场景缺陷 / 插件缺陷，并给出带行号证据的修复建议。不真正生成视频、不写用户画布、不评价成片观感。
whenToUse: |
  用户说「调试 skill / 验证 skill 是否正确 / skill 试运行 / dry-run / mock 执行 skill / 不真正生成只验证 / skill 自检 / 改完 skill 后回归」时使用；也用于作者改完 SKILL.md 后确认「按字面执行还能过门」。
  不适用于：真的出片（用 story-short-generator / brand-promo-video-generator / video-generate）、评审成片观感、给插件写新工具或改 scripts/。
---

# Skill 试运行调试器（skill-dryrun-debugger）

> 一句话：把 skill 的纸面步骤**降维成可执行场景**，在一次性沙箱里让**真工具、真门**跑一遍，只有 ComfyUI 采样、ffmpeg 编码与媒体字节是假的。于是「skill 说这么做」与「插件门允许这么做」之间的差，变成一条带证据的 finding。

## 边界（违反任一条，结论作废）

- **不碰真 ComfyUI、不碰用户画布、不产真媒体**：一切经 `--scenario` 进一次性沙箱；`DSH_SVS_DRYRUN=1` 由引擎设，ffmpeg 被关掉。
- **不评价观感**：假 MP4 只有容器头（尺寸/帧数/时长可读、不可播放），假图是纯色 PNG。mock 不验证画质、剧情、角色像不像、真实耗时。
- **不靠削弱断言变绿**：删 `checks` / 删 `expect` / 降 `expect.severity` 都不算修复（见 `references/findings-and-triage.md` §5）。
- **只读脚本**：不改 `scripts/skill-dryrun*`、`scripts/skill-check.mjs`、`lib/`；只调它们。发现引擎行为与契约不符 → 报出来，不要就地改。
- **一次一个 skill**；跨 skill 的引用问题只报「指针失效」，不顺手改别的 skill。

## 运行位置（先做，10 秒）

命令都相对**插件包根**（含 `scripts/skill-dryrun.mjs`）。当前工作区不是包根时，先定位引擎，再在工具里用绝对路径执行（不要 cd 进用户作品目录，也不要复制脚本）：

```bash
ENGINE="scripts/skill-dryrun.mjs"
[ -f "$ENGINE" ] || ENGINE="$(find "$HOME/.dsh/profiles" -maxdepth 7 -path '*node_modules/dsh-short-video-studio/scripts/skill-dryrun.mjs' 2>/dev/null | head -1)"
[ -f "$ENGINE" ] || { echo "找不到 skill-dryrun 引擎：本机需安装 dsh-short-video-studio（含 scripts/），或在插件仓库根运行"; exit 2; }
node "$ENGINE" --skill story-short-generator --list-steps
```

后文所有 `node scripts/...` 都等价于 `node "$ENGINE" ...`。`--out` 缺省落在**当前工作区**的 `.tmp-skill-dryrun/runs/`，不会写插件包目录。

## STEP 0：定范围（一次选项卡问全）

| 要问 | 取值 | 缺省 |
|---|---|---|
| 调哪个 skill | `skills/<name>/`（要有 SKILL.md） | 用户上一句提到的那个 |
| 模式 | `static`（只静态检查）/ `dryrun`（静态 + 试运行） | `dryrun` |
| 要不要落修复 | 只出 finding / 允许我改 SKILL.md（改完重跑回归） | 只出 finding |

**不替用户做「修不修」的决定**：改 SKILL.md 需要这一步的明确授权（写进回复与报告）。一次问完，别边做边问。

## STEP 1：静态检查（零风险，先跑）

```bash
node scripts/skill-check.mjs story-short-generator          # 人类可读
node scripts/skill-check.mjs story-short-generator --json   # 进报告
```

退出码：`0` 干净（只有 info/minor）、`1` 有 blocker/major、`2` 用法错（参数或路径不对，先修命令）。先按严重级排，再按类别归因——**这三类几乎总是真缺陷**（不是排版问题）：

| 类别 | 为什么是硬伤 |
|---|---|
| 未知工具名 / 参数名不在工具 schema 里 | 前者那一步永远不会发生；后者**工具层静默忽略**——调用成功、产物照出、语义丢失（本项目 #1 失败模式）。 |
| 枚举值非法 | 如 `shotGate='hard'`、`mode='hd'`；工具会显式报错或落回缺省，两者都不是 skill 想表达的。 |
| 引用的 references 文件不存在 | 指针失效：agent 读到死链后只能瞎猜。 |

静态检查的错误码以 `--json` 输出为准（不要按本文别名改写）。静态结论不依赖沙箱，可以单独交付。

## STEP 2：造场景 = mock 掉 skill 的执行逻辑

**这就是「mock 掉执行逻辑而不真做」的具体做法**：skill 的每一句都是自然语言指令（「调 `canvas_set_state` 建配置卡」「渲完一镜先自检」「写七列镜头表」）。把每句**降维**成一次具体调用——`tool` + `args` + `expect`——skill 的执行逻辑就变成机器可读数据。引擎拿这份数据喂给**真的工具处理函数和真的门**，只把最外层（采样、编码、字节）换成假的。所以你验证的是「**指令落不落得下去**」，不是「片子好不好看」。

先拿准确的 STEP 标题（不要手打猜测，覆盖率会掉）：

```bash
node scripts/skill-dryrun.mjs --skill story-short-generator --list-steps
```

**快路径**：`--skill <skill> --scaffold > scenario.json` 直接拿到「每个 STEP 一个 note 步 + 起步 checks」的骨架，再把每个 note 填成 `tool` / `user` 步；填 `args` 时用 `--list-tools`（不需要 `--skill`）抄准确参数名与枚举（参数名写错被静默忽略，是静态检查最常抓的失败模式）。

造场景的六条硬规矩：

1. **一句指令 = 一步**。别把「出卡并批准」挤成一步；门被拒时你要能指到具体动作。`kind`：`tool`（真执行）/ `user`（记录用户选择）/ `host`（加载其它 skill 这类宿主步，只记录）/ `note`。
2. **每步都写 `source`**，抄 STEP 标题原文（`STEP 5.5` 就写 `STEP 5.5`）。没写 = 报告里 `unmapped`。
3. **取值必须来自 skill 自己的 STEP 0 选项**。skill 只给 `fast/balanced/quality` 三档，场景别自创 `hd`；skill 说单视图，就别在场景里选三视图。场景里的取值是「这个 skill 允许的选择」的具体化，不是你的偏好。
4. **happy path + 每道它声称强制执行的门至少一条期望拒绝**。只有 happy path 的试运行证明不了门还在：

   | skill 依赖的门 | 用哪一步踩它 |
   |---|---|
   | 配置门 | 未 `canvas_set_state` 就 `comfy_generate_image` / `comfy_generate_video` |
   | 创作批准门 | 资产未 `canvas_approve(target='assets')` 就写七列镜头表，或渲 `Sxx` |
   | 逐镜自检门 | 上一镜渲完没 `canvas_record_check(nodeId=…, verdict='pass')` 就渲下一镜 |
   | 镜头表一致性门 | `title` 带 `Sxx` 但表里没这行；`length/24` 与表时长差 >1s；台词不逐字 |
   | H3 结构化 prompt 门 | r2v 缺六段（`subject_definitions` / `summary` / `retention_analysis` / `detailed_description` / `overall_soundscape` / `non_diegetic_music`），i2v 缺三段 + 对齐指令 |
   | 制片门 / 地理门 / 白模门 | 仅当 skill 依赖；按对应 reference 的前置造条件 |

5. **节点 id 顺着 `save` / `${var}` 流**，不要手抄 id；要按标题定位就写 `checks`，别在 `args` 里猜。
6. **断言进 `checks`**（产物节点 / 批准 / 设置 / mock 轨迹 / 提示词库 / 覆盖率 / `no-real-comfy`）。一个场景至少要有 `no-real-comfy`，不然「没碰真 ComfyUI」只是口头保证。

完整字段、插值规则、expect 与 check 词表、两个可跑示例：`references/scenario-format.md`（自足）。

## STEP 3：跑、读、判

```bash
node scripts/skill-dryrun.mjs --skill story-short-generator --scenario /tmp/story-30s.json
node scripts/skill-dryrun.mjs --skill story-short-generator --scenario /tmp/story-30s.json --json --out /tmp/dryrun-story
```

产物（`<out>` 缺省由引擎给，实际路径见 `report.sandbox.root`）：

| 文件 | 用途 |
|---|---|
| `report.json` | 机器读：`verdict` / `counts` / `steps[]` / `checks[]` / `coverage` / `findings[]` / `stats` / `limitations` |
| `report.md` | 人读摘要（交付用这份） |
| `comfy-trace.jsonl` | mock 的每次采样/上传轨迹（`trace` check 数它） |
| `workspace/canvas/<sid>/project.json` | 沙箱画布真相：节点、`settings`、`approvals` |

退出码：`0` pass、`1` 有 findings、`2` 用法或场景非法（先修场景，别当 skill 缺陷）。

判读三条：

- **deny 只有在步骤写了 `expect.deny`（或有 `expect-denied` check）时才算证据**；意外 deny 一律是 finding。
- `verdict: pass` 只说明**机械契约**走通了（`counts.blocker==0 && counts.major==0`），不说明 skill 写得好。
- 先看 `coverage.uncovered` / `unmapped`：漏了 STEP 的试运行不该拿来下结论。

## STEP 4：三方归因（核心纪律）

每个 failure 恰好属于一类，**报 (a) 或 (c) 必须带证据三件套**（步骤 id + `report` 字段原文 + skill 行号；报 (c) 换成插件契约出处）：

| 归因 | 判据 | 处置 |
|---|---|---|
| (a) SKILL 缺陷 | skill 让 agent 做门会拒绝的事，或**漏了**必要动作（没写 `canvas_approve`、没写渲后自检、`title` 不带 `Sxx`、参数名抄错） | 出 finding + 建议补丁（需授权才改） |
| (b) SCENARIO 缺陷 | 场景没照 skill 原文建模（漏前置、把可选项写成必填、参数名自己打错、`source` 写错） | 改场景、**重跑**，不改进 skill |
| (c) 插件缺陷 | 工具/门行为与它自己的契约矛盾 | 出 finding 交插件维护者，**不改插件** |

决策表、证据写法、常见误判（尤其「门前置没造出来却报门没生效」）：`references/findings-and-triage.md`。

## STEP 5：报告（+ 可选修复）

先给 findings 表，一行一条：`severity | code | 步骤 id | 一句话 | 归因`。每条正文按固定四段写：证据 → skill 原文（`file:line` + 引文）→ 归因 → **建议补丁（可逐字落进 skill 的替换文本）**，再写「预期验收：修好后哪个断言由失败转通过」。

用户授权后才改 SKILL.md：**一次只改一条 finding**，改完重跑**同一份场景**，报告 before/after（`counts` 与相关步骤 `status` 前后对照）。回归失败就回退，不要连改两处再跑。不 commit、不发布。

## STEP 6：交付

- 报告路径（`<out>/report.md`、`report.json`）+ 场景文件路径。
- **已验证**：静态契约、门是否按契约拒/放、产物节点与批准是否真落下、设置的取值。
- **未验证**（每次都要写）：观感 / 模型行为 / 真实耗时 / 假媒体不可播放 / 依赖真 ffmpeg 的后处理走 mock 链路 / 标了 `optional: true` 被跳过的那几步。
- 不宣称「这个 skill 没问题了」「这条片子能看」。**绿色试运行只证明机械契约**。

## 示例：一个真实 finding（story-short-generator STEP 7）

`story-short-generator` 的逐镜循环：场景**漏了** skill 要求的渲后自检（渲完 S01 直接渲 S02），8 步——用来看工具抓不抓得到这种建模错误：

```json
{
  "schemaVersion": 1,
  "skill": "story-short-generator",
  "name": "story-30s-per-shot",
  "description": "STEP 0 规格 → 角色卡 → 资产批准 → 七列镜头表 → 表批准 → S01/S02 各一镜（逐镜审查）。",
  "session": { "id": "dryrun-story-selfcheck" },
  "vars": {
    "plan": "shot-table self-check: passed at 2026-11-20T09:00:00+08:00\n\n| 镜头编号 | 镜头描述 | 音频与对白轨 | 剧本依据 | 续接 | 参考锚点 | 道具 |\n|---|---|---|---|---|---|---|\n| S01（5s） | 中景：Mia 在窗边回头 | 模式: silent；对白: —；字幕: —；声线参考: — | B01 | — | — | — |\n| S02（5s） | 近景：Mia 抬头看光 | 模式: silent；对白: —；字幕: —；声线参考: — | B02 | 硬切 | — | — |",
    "h3": "subject_definitions: <Subject 1> = Mia：黑色短发，米色风衣（来自角色卡）。\nsummary: Mia 在窗边回头，左侧暖光。\nretention_analysis: 保留脸型/发型/风衣；不保留参考图背景。\ndetailed_description: 中景，缓慢推近；窗外暖光斑虚化。\noverall_soundscape: 室内安静，远处车流。\nnon_diegetic_music: 极轻钢琴，无节拍。"
  },
  "steps": [
    { "id": "S0.1", "kind": "user", "source": "STEP 0", "note": "用户选：皮克斯感 3D / 9:16 / 30s / fast / 单视图 / 逐镜审查" },
    { "id": "S0.2", "kind": "tool", "source": "STEP 0", "tool": "canvas_set_state",
      "args": { "flow": "story", "aspectRatio": "9:16", "duration": "30 秒", "mode": "fast", "imageTier": "balanced", "style": "pixar-3d", "characterCardVariant": "single", "reviewMode": "per-shot" },
      "expect": { "ok": true } },
    { "id": "S3.1", "kind": "tool", "source": "STEP 3", "tool": "comfy_generate_image",
      "args": { "prompt": "single full-body character sheet, plain background, no text, no labels", "tier": "balanced",
                "title": "Mia 角色卡·单视图", "character": "Mia", "card_variant": "single", "group": "character cards" },
      "save": { "miaCard": "nodeId" }, "expect": { "ok": true, "mediaKind": "images" } },
    { "id": "S3.2", "kind": "tool", "source": "STEP 3", "tool": "canvas_approve",
      "args": { "target": "assets", "nodeIds": ["${miaCard}"], "note": "用户在锁定选项卡上确认" },
      "expect": { "ok": true } },
    { "id": "S5.1", "kind": "tool", "source": "STEP 5", "tool": "canvas_write_node",
      "args": { "kind": "table", "title": "七列镜头表", "group": "shot table", "content": "${plan}" },
      "save": { "planNode": "nodeId" }, "expect": { "ok": true } },
    { "id": "S5.2", "kind": "tool", "source": "STEP 5", "tool": "canvas_approve",
      "args": { "target": "shotTable", "nodeId": "${planNode}", "note": "用户确认镜头表" },
      "expect": { "ok": true } },
    { "id": "S7.1", "kind": "tool", "source": "STEP 7", "tool": "comfy_generate_video",
      "args": { "type": "r2v", "tier": "fast", "title": "S01 片段", "length": 124,
                "ref_nodes": ["${miaCard}"], "ref_variant": "single", "prompt": "${h3}" },
      "save": { "clip1": "nodeId" }, "expect": { "ok": true, "mediaKind": "videos" } },
    { "id": "S7.2", "kind": "tool", "source": "STEP 7", "tool": "comfy_generate_video",
      "args": { "type": "r2v", "tier": "fast", "title": "S02 片段", "length": 124,
                "ref_nodes": ["${miaCard}"], "ref_variant": "single", "prompt": "${h3}" },
      "expect": { "ok": true, "mediaKind": "videos" } }
  ],
  "checks": [
    { "id": "C1", "kind": "approval", "target": "assets" },
    { "id": "C2", "kind": "approval", "target": "shotTable" },
    { "id": "C3", "kind": "node-exists", "title": "S01 片段", "nodeKind": "video" },
    { "id": "C4", "kind": "trace", "mediaKind": "videos", "min": 2 },
    { "id": "C5", "kind": "coverage", "require": ["STEP 0", "STEP 3", "STEP 5", "STEP 7"] },
    { "id": "C6", "kind": "no-real-comfy" }
  ]
}
```

为篇幅，上面把 prompt 内联了；**真实场景按 skill 原文还要 `canvas_write_prompt_bank` + `prompt_node`**，这里只演示门链路。

真跑输出（`report.json` 节选）：

```json
{
  "verdict": "fail",
  "counts": { "blocker": 2, "major": 0, "minor": 0, "info": 1 },
  "steps": [{ "id": "S7.1", "status": "ok" }, { "id": "S7.2", "status": "denied", "expected": "ok", "severity": "blocker" }],
  "findings": [
    { "severity": "blocker", "code": "missing-artifact", "step": "", "title": "采样次数不符",
      "expected": "", "actual": "实际 1 次", "fix": "同因：S7.2 被拦下没渲，所以只有 1 次采样（C4）" },
    { "severity": "blocker", "code": "unexpected-deny", "step": "S7.2", "skillRef": "STEP 7",
      "title": "按 skill 的写法执行，却被门禁拒绝", "expected": "放行（skill 没说这一步会被拦）",
      "actual": "逐镜自检门未通过：「S01 片段」(…) 是最近一镜（selfCheck=pending，抽帧=0）…",
      "fix": "多半是 skill 漏了前置步骤（建配置卡 / 批准资产 / 抽帧自检 / 写镜头表）；对照门禁理由补步骤，而不是关掉门" }
  ]
}
```

两个 blocker 是**同一根因的两面**：根因是 `S7.2` 被逐镜自检门拒（`unexpected-deny`），`C4 trace(videos,min=2)` 只是副作用——报 finding 时报根因。

**先查 skill 原文再归因**：`skills/story-short-generator/SKILL.md:842` 明确写了「每镜自检结束后立刻 `canvas_record_check(nodeId=…, verdict=…, frames=…)`」。所以这不是 skill 缺陷，而是场景漏了 skill 要求的两步 → **(b) SCENARIO 缺陷**：插 `S7.1.5 extract_frame` + `S7.1.6 canvas_record_check(nodeId=本镜, verdict='pass', frames=[…])` 后**重跑同一场景**，`verdict=pass`，两个 blocker 一起消失。

> 这就是三方归因的价值：deny 第一眼总像「skill 写错了」，先问「我的场景照 skill 写了吗」。若 skill 原文**确实**没那一句，同一组证据就归 **(a)**，按 `references/findings-and-triage.md` §4 的模板写四段：`F1 · unexpected-deny · blocker` — 证据（`S7.2` + `report.steps[].actual` 原文）/ skill 原文（`file:line` + 引文，指出缺哪句）/ 归因 (a) / 建议补丁（插入的逐字文本）/ 预期验收（哪条断言由失败转通过）。

## 指针

- 场景格式（字段 / 插值 / expect / check / 示例）：`references/scenario-format.md`
- 分级、code 词表、三方归因决策表、修复建议模板：`references/findings-and-triage.md`
- 架构、隔离保证、CLI 与报告字段、能验证什么/不能：`docs/skill-dryrun-debugger.md`
- 机器可读场景 schema：`schemas/skill-dryrun-scenario.schema.json`
