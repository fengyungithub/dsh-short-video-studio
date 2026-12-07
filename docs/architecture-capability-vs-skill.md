# 能力面与 skill 的耦合体检：以 shuohao-skills 为参照系的架构升级分析

> 本文是一次**取证 + 归因 + 升级方案**的记录，不是最终设计稿。
> 取证对象：`shuohao-skills`（外部仓库，7 个自包含 skill）作为「理想 skill」参照，本插件的 12 个自带 skill 作为「现状」。
> 分析日期：2026-11-23，分支 `shuohao-skills`，基线提交 `38a8462`。

---

## 0. 一句话结论

**漂移的方向是「skill 把能力面的实现细节写进了自己的流程」，但根因不在 skill 写得啰嗦，而在于能力面没有把「模型/实现相关的约束」抽象成可查询的契约——于是 skill 只能靠硬编码去补,而代码又以这些硬编码为存在前提，形成闭环。**

具体地说，有三类问题，严重程度递增：

| 问题 | 现状 | 后果 |
| --- | --- | --- |
| **A. 能力面遗漏约束** | `comfy_list_workflows` 不返回帧数步进、提示词分段要求、时长上限 | 外部 skill 按自己的假设产出，进门才发现不匹配（**定向下游失败**） |
| **B. 门硬编码了某个 skill 的词汇** | 地理门要求「参考锚点/可见墙」；镜头表门要求「七列」；H3 门要求 Ref2VA 六段 | 换一个 skill 就**整片被门拒绝**，而这些门对此类项目本应无辜 |
| **C. 门主动点名具体 skill** | H3 门的拒绝文案写死「加载 h3-prompt-writing」 | 外部 skill 收到无法执行的修复指引，等于**代码替外部 skill 决定它该怎么改** |

---

## 1. 参照系的基线：shuohao-skills 为什么是「干净的」

选它作参照，是因为它在**完全不知道本插件存在**的前提下实现了完整短剧管线——这本身就是一次天然的兼容性测试。

### 1.1 它对插件零依赖

```
grep -rn "canvas_|comfy_generate|comfy_render|画布" skills/*/SKILL.md  →  0 结果
```

7 个 skill 中只有 `character-refs` 提到 ComfyUI，且是作为「用户自己的出图后端」选项之一（与 codex 出图、OpenAI API 并列），不是依赖。

### 1.2 它的自包含是设计出来的，不是碰巧

`AGENTS.md` 第 6 行：

> skill 必须自包含、可单独拷走：不依赖任何第三方 skill（包括官方 skill）。外部方法论学习后内化成本仓库自己的 references 文档，注明学习来源。

**这条约束正是我们缺的。** 它把「方法论复用」和「运行时依赖」分开了：H3 提示词方法论学自官方指南，但内化成 `references/h3-prompt.md`（自带文档），而不是"去加载 h3-prompt-writing skill"。

### 1.3 它的交付物是纯数据契约

每个 skill 都产出一个 `*.json` + Markdown + HTML 报告，脚本是**零依赖的确定性工具**（只用 Node 标准库，无 npm 依赖，不需要 install）。

这意味着：**它的输出可以被任何消费方读取，包括我们的插件。** 理论上 shuohao-skills 的 `storyboard.json` 就应该是本插件的合法输入。

### 1.4 它把「什么是硬门」定义在数据契约里

`novel-storyboard` 有 18 道质量门，全部由脚本确定性检查，**且门检查的是 JSON 结构本身**（节拍全覆盖、每切 2–5 秒、台词装得进分镜、H3 对齐指令逐字对账……），不是"你有没有走我们规定的步骤"。

这是关键区别：

| | shuohao-skills | 本插件 |
| --- | --- | --- |
| 门检查什么 | **产物是否合格** | **流程是否被遵守** |
| 谁来保证 | skill 自带脚本（跟 skill 一起拷走） | 插件代码（全局、无差别） |
| 换 skill 时 | 各管各的门 | 旧门仍在，拦新 skill |

---

## 2. 现状取证：漂移在哪里

### 2.1 工具耦合密度分布不均，且高度集中

统计各 skill 的 SKILL.md 中出现的插件工具名次数：

| skill | 工具提及 | 判定 |
| --- | --- | --- |
| `story-short-generator` | **170** | 🔴 极度耦合 |
| `brand-promo-video-generator` | 61 | 🟠 高 |
| `short-drama-series-production` | 44 | 🟠 高 |
| `image-generate` / `skill-dryrun-debugger` | 18 | 🟡 中（合理：它们就是工具入口） |
| `video-generate` | 17 | 🟡 中（合理） |
| `blockout-3d` / `h3-image-prompt-writing` | 4 | 🟢 低 |
| `h3-prompt-writing` | 2 | 🟢 低 |
| `camera-direction` / `short-drama-series-writer` | **0** | 🟢 干净 |

**结论：方法论类 skill（运镜、提示词写法）已经很干净；流程类 skill 全部重度耦合。**

这符合直觉：方法论不关心谁执行，流程必须关心。但 `story-short-generator` 的 170 次不是"必须关心"的量级——它是把**每一次工具调用、每一个参数、每一个枚举**都写进了流程正文。

### 2.2 耦合的三种形态

抽查 `story-short-generator/SKILL.md`：

**(a) 硬编码工具名与参数名**

```
canvas_approve   ×20    canvas_set_state ×15    canvas_get_state ×14
canvas_record_check ×12  video_refine ×11        video_concat ×11
comfy_list_workflows ×10 extract_frame ×9        comfy_generate_video ×8
```

这些本身是**合理的**——工具名是能力面的公开契约。但密度这么高说明能力面的抽象层次不够：一个"出角色卡"的动作需要 skill 记住 `comfy_generate_image(card_variant=..., asset_kind=..., character=..., paired_node_id=..., group=...)` 六个参数和它们的交互。

**(b) 硬编码档位与风格枚举**

```
fast ×90    balanced ×57    quality ×75        （档位）
cinematic-live-action / pixar-3d / ghibli / anime / ink-wash / comic / xianxia  （7 套风格）
```

而工具 schema 里同样写着：

```js
// lib/index.js:7556
style: { type: 'string', description: '视觉风格 id（7 套之一，如 cinematic-live-action / pixar-3d）。' }
```

**同一个枚举在两个地方各自维护。** 更严重的是档位——`comfy_list_workflows` 的注释反复强调"以 comfy_list_workflows 为准，不要预设"，但 skill 里 `fast/balanced/quality` 出现了 222 次，且写死了"fast 832×480、balanced/quality 1344×768"这类**会随实现变化的数字**。

**(c) 硬编码画布分组名**

```
groupOrder=["story planning","character cards","voice auditions","scene art direction",
            "scene cards","prop cards","shot table","text storyboards",
            "shot prompts","shot clips","final delivery"]
```

分组名**没有进代码**（`grep` 无结果），这是好的——插件确实做到了"分组由 skill 定义"。但这 11 个名字在 SKILL.md 里出现多次且必须精确匹配，属于"skill 内部一致性"，不算漂移。

### 2.3 唯一的实质漂移证据：外部 skill 的输出进不了插件

这是本次分析最重要的发现。用 shuohao-skills 的真实产物做端到端测试。

**测试材料**：`skills/novel-storyboard/examples/渡口-storyboard.json`（《渡口》第 1 集完整分镜，10 段 34 切，是该项目自己的质量基准）。

**测试 1：H3 提示词能否过 Ref2VA 门？**

```
段 E01-01 时长 15 秒，h3Prompt 实际含 3 段：
  ✓ overall_soundscape
  ✓ non_diegetic_music
  ✓ integrated_multimodal_description

插件 Ref2VA 门要求的 6 段：
  ✗ subject_definitions    缺失
  ✗ summary                缺失
  ✗ retention_analysis     缺失
  ✗ detailed_description   缺失
```

→ **必然 deny。** 而且这个 deny 会持续到连续 2 次后降级放行（`H3_GATE_MAX_DENIES = 2`），也就是说**前两段视频会被拒，用户看到两串报错，然后门自己放弃。**

**测试 2：段时长能否对上插件的帧网格？**

插件 `length` 参数步进 17 帧（124 帧 ≈ 5s）。上游按整数秒切段：

```
E01-01  15s → 360 帧  ✗ 会吸附到 362 帧 (15.08s)
E01-02  14s → 336 帧  ✗ 会吸附到 328 帧 (13.67s)   ← 差 0.33 秒
E01-03  12s → 288 帧  ✗ 会吸附到 294 帧 (12.25s)
E01-04  11s → 264 帧  ✗ 会吸附到 260 帧 (10.83s)
E01-05  13s → 312 帧  ✗ 会吸附到 311 帧 (12.96s)
E01-06  12s → 288 帧  ✗ 会吸附到 294 帧 (12.25s)
E01-07  11s → 264 帧  ✗ 会吸附到 260 帧 (10.83s)
E01-08  14s → 336 帧  ✗ 会吸附到 328 帧 (13.67s)
E01-09   9s → 216 帧  ✗ 会吸附到 209 帧 (8.71s)
E01-10   8s → 192 帧  ✓

9/10 段无法精确匹配
```

**后果链**：时长漂移 → 上游 H3 提示词里的切点时刻（`Picture 2 … aligns with the 3.00-second mark`）全部错位 → **逐字对账失效** → 音画不同步。而插件的 `comfy_list_workflows` **完全没有告诉调用方"帧数是 17 的步进"这件事**。

这才是真正的漂移：**不是 skill 写错了，是能力面没交代清楚，让一个正确的 skill 必然做错。**

---

## 3. 归因：为什么会漂移

### 3.1 根因一：能力面把「契约」和「实现」混在一起暴露

`comfy_list_workflows` 返回的是：

```
video.reference2video	档位=fast / balanced / quality
  [fast] ✓可用 · 长边 832 · 约 20s · 5 个并列实现
```

它告诉了你**分辨率**和**耗时**，但没告诉你：

- 帧数步进（17）
- 提示词是否要求特定分段结构
- 单段最长时长
- 是否需要参考图、几张

这些恰恰是**下游 skill 必须知道才能产出合规产物**的约束。因为能力面没说，skill 只能靠人肉试验（"fast 832×480"就是这么来的），于是数字被写进 skill 正文，成为随实现变动的硬编码。

**证据**：skill 里写着：

> **同一条链内首遍尺寸必须一致**（≈同档：`fast` 832×480、`balanced`/`quality` 1344×768）

这是从实测中反推出来的规则，被写成了 skill 的知识。一旦换实现（比如 `minimax-h3-ref2v-ctx-2k` 系列），这句话就错了，而 skill 不会自动跟着改。

### 3.2 根因二：门检查「流程词汇」，而非「产物性质」

看地理门的要求：

```
reason: `地理门未通过：… 修法：补「参考锚点」里的墙位字段，
        或把地标写进绑定场景卡的可见清单（canvas_write_node 更新「空间地理卡」）`
```

「参考锚点」「空间地理卡」「可见清单」——这些都是 `story-short-generator` 的词汇。一个用 shuohao-skills 的 `novel-staging` 排站位的项目，**根本没有"参考锚点"这个概念**（它有 `staging.json` 的俯仰平面坐标），门一旦开启就永远过不去。

镜头表一致性门同理，它按 title 里的 `Sxx` 去画布七列镜头表里找行——外部 skill 产出的分镜结构完全不同，找不到行就会 deny。

### 3.3 根因三：门替外部 skill 做了决定

H3 门最典型：

```js
reason: `H3 结构化 prompt 校验未通过，缺失：${missing}。
         请调用 skill 工具加载 h3-prompt-writing，
         按它的 references/studio-mapping.md 把本镜 prompt 重写为 ${expect} 后重新调用。`
```

一个用 shuohao-skills 的项目被拒时，会收到「去加载 h3-prompt-writing」的指令。这条指令对它是**错误的**——它的 H3 提示词是自己 `references/h3-prompt.md` 的规范，质量可能比 `h3-prompt-writing` 更高（它有 18 道门逐字对账）。

**代码在这里扮演了一个它不该扮演的角色：标准制定者。**

---

## 4. 升级方案

原则：**能力面负责"能不能跑"，skill 负责"好不好看"。** 门的地位下降为"能力面的前提条件"，而不是"流程的合规检查"。

### 4.1 P0：能力面暴露完整约束（补 A 类问题）

`comfy_list_workflows` 增加**机器可读的约束描述**，让 skill 不靠猜：

```js
{
  capability: 'video.reference2video',
  tiers: {
    balanced: {
      available: true,
      delivery: { longSide: 1344 },
      timing: {
        frameStep: 17,          // ← 新增：帧数必须是 5 + 17k
        fps: 24,
        maxFrames: 362,         // ← 新增：单段上限
        minFrames: 5,
      },
      promptContract: {         // ← 新增：提示词结构要求
        id: 'minimax-h3-ref2va',
        requiredSections: ['subject_definitions', 'summary', 'retention_analysis',
                           'detailed_description', 'overall_soundscape', 'non_diegetic_music'],
        reference: '@document/minimax-h3-ref2va',   // ← 指向插件自带的规范文档
      },
      references: { maxImages: 9, maxVideos: 3, maxAudios: 3 },
    },
  },
}
```

这样外部 skill 可以在**产出前**查询约束，而不是产出后被门打回。

配套提供一个**预检工具**（纯函数、不渲染、不花钱）：

```js
check_shot_plan({ shots: [...], capability: 'video.reference2video', tier: 'balanced' })
// → { ok: false, issues: [
//      { field: 'E01-02.length', value: 336, message: '帧数 336 不在 5+17k 网格上，最近可用 328 / 345' },
//      { field: 'E01-01.prompt', message: '缺少 subject_definitions 段（minimax-h3-ref2va 契约）' },
//    ] }
```

**这就是把"门"从"执行前打回"变成"执行前自查"**，而且是不消耗采样额度的。

### 4.2 P0：门改为「性质校验」，不再检查流程词汇

把门的判定依据从"你符不符合我的流程"换成"这个产物符不符合能力面契约"：

| 门 | 现状 | 改为 |
| --- | --- | --- |
| H3 结构化门 | 硬编码 Ref2VA 六段 | 从 `promptContract.requiredSections` 读取——**契约变了门自动跟着变**，且外部 skill 可用 `promptContract` 声明自己的规范（注册表可插拔） |
| 地理门 | 要求「参考锚点/可见墙」 | 改为可选的能力：只有项目声明了 `geographyModel` 才启用 |
| 镜头表门 | 按 `Sxx` 找七列表 | 改为读 `planProvider` 声明的数据源；无声明则跳过 |

关键改动是**门不再点名具体 skill**。拒绝文案改为：

```js
// 现在
`…请调用 skill 工具加载 h3-prompt-writing，按它的 references/studio-mapping.md 重写…`

// 改为
`…缺失段：${missing}。本能力要求的提示词契约见 ${promptContract.id}
 （可用 comfy_list_workflows 查询全文）。若你的 skill 有自己的规范，
 请在 project.json 声明 promptContract 覆盖。`
```

### 4.3 P1：把 skill 定义的"流程词汇"变成声明而非代码

现在"七列镜头表""空间地理卡""参考锚点"这些词散落在代码的拒绝文案里。应改为**由 skill 在 `canvas_set_state` 时声明自己的词汇表**：

```js
canvas_set_state({
  vocabulary: {
    shotTableColumns: ['镜号', '景别', '运镜', '时长', '台词', '提示词', '续接'],
    geographyCardTitle: '空间地理卡',
    shotIdPattern: '^S\\d{2}$',
  },
})
```

门读这些声明来定位数据，而不是硬编码。这样 shuohao-skills 的项目只要声明 `shotIdPattern: '^E\\d{2}-\\d{2}$'` 就能复用计划门。

**这是本次分析里我认为价值最高的改动**：它让"门"从**流程的守卫**变成**能力的护栏**，两者解耦。

### 4.4 P1：skill 与插件的关系改为「输入/输出契约」

参照 shuohao-skills 的做法，把 skill 的产出定义为**纯数据契约**，插件只消费数据：

```
skill 产出 storyboard.json  →  插件读取（不关心是谁产的）
                          └→  每段的 cuts/h3Prompt/duration 转成 shot plan
                          └→  check_shot_plan 预检
                          └→  逐段生成 → 拼接
```

这意味着需要一个**通用的分镜数据契约**（比现在的七列镜头表更通用）：集 → 段 → 切，段有时长与提示词，切有构图字段。这恰好就是 shuohao-skills 的 `storyboard.json` 形状。

### 4.5 P2：内置 skill 瘦身

`story-short-generator` 的 170 次工具提及应压缩到方法论层：

- 保留：步骤顺序、什么算做好、失败梯度、用户确认时机
- 移出：具体参数组合（由能力面 schema + 示例给）、档位数字（由 `comfy_list_workflows` 给）、帧数计算（由 `check_shot_plan` 给）

目标是把流程 skill 从"操作手册"变成"导演手册"。参考 shuohao-skills——它的 `novel-storyboard` 有 190 行 SKILL.md + 2135 行确定性脚本，脚本承担了所有确定性计算，SKILL.md 只讲**为什么这么做**。

---

## 5. 验证计划

本分支的目的就是验证「不同 skill 驱动插件能力」是否可行。建议按这个顺序：

| 阶段 | 做什么 | 通过标准 |
| --- | --- | --- |
| **V1** | 用 shuohao-skills 的 `渡口-storyboard.json` 作为输入，把第 1 段转成插件 shot plan，跑 `check_shot_plan` | 能列出全部不兼容点（帧网格 9/10 段、提示词契约 4 段缺失），零渲染 |
| **V2** | 实现 `promptContract` 可插拔 + `check_shot_plan`，让外部 skill 声明自己的 H3 规范 | 带自定义契约的项目，H3 门零 deny 通过 |
| **V3** | 用一个 shuohao 分镜段真实生成一次视频 | 时长与提示词切点对得上，无需人工改 prompt |
| **V4** | 把 shuohao-skills 的一两个 skill 移植到插件侧，测量 SKILL.md 行数变化 | 流程 skill 工具提及数下降 ≥ 50% |

---

## 6. 附件：本次取证的可复现命令

```bash
# 上游输出 vs Ref2VA 六段契约
cd ~/Workspace/shuohao-skills/skills/novel-storyboard
node -e "const d=require('./examples/渡口-storyboard.json');console.log([...d.episodes[0].segments[0].h3Prompt.matchAll(/^([a-z_]+):/gm)].map(m=>m[1]))"

# 段时长 vs 17 帧网格
node -e "const d=require('./examples/渡口-storyboard.json');
d.episodes[0].segments.forEach(s=>{const f=Math.round(s.cuts.reduce((a,c)=>a+c.seconds,0)*24);
console.log(s.id, f, f===(Math.round((f-5)/17)*17+5)?'OK':'OFF')})"

# 本插件 skill 的工具耦合密度
cd ~/Workspace/short-video/dsh-short-video-studio
for f in skills/*/SKILL.md; do echo -n "$(basename $(dirname $f)) ";
grep -oE "comfy_[a-z_]+|canvas_[a-z_]+|extract_[a-z_]+|video_[a-z_]+" "$f" | wc -l; done

# 门里硬编码的流程词汇
grep -nE "reason: \`[^\`]*(镜头表|分镜|角色卡|场景卡|参考锚点)" lib/index.js

# 门点名 skill
grep -n "reason: \`" lib/index.js | grep -i skill
```

---

## 7. V1 实证结果（已完成）

用 `渡口-storyboard.json`（shuohao-skills 自己的质量基准，1 集 10 段 34 切）跑通预检，零渲染、零成本。

**工具**：`scripts/check-shot-plan.mjs` + `lib/shot-plan-check.js`

```bash
node scripts/check-shot-plan.mjs --plan <storyboard.json> [--capability <能力>] [--tier <档位>]
node scripts/check-shot-plan.mjs --selftest     # 25 项
```

### 7.1 结果：19 个 error，两个独立根因

| 类型 | 数量 | 说明 |
| --- | --- | --- |
| `duration-off-grid` | **9/10 段** | 帧网格对不上，平均漂移 **0.319 秒**，最大 **0.625 秒** |
| `prompt-sections-missing` | **10/10 段** | 走 r2v 路径时缺 4 段；走 i2v 路径则完全合规 |

逐段漂移：

```
E01-01  360 帧 → 362 帧 (+0.625s)     E01-06  288 帧 → 294 帧 (+0.458s)
E01-02  336 帧 → 345 帧 (+0.333s)     E01-07  264 帧 → 277 帧 (+0.167s)
E01-03  288 帧 → 294 帧 (+0.458s)     E01-08  336 帧 → 345 帧 (+0.333s)
E01-04  264 帧 → 277 帧 (+0.167s)     E01-09  216 帧 → 226 帧 (+0.292s)
E01-05  312 帧 → 328 帧 (+0.042s)     E01-10  192 帧 ✓
```

### 7.2 新发现：问题比我原先判断的更深

原分析 §3.2 说「门检查流程词汇而非产物性质」。V1 暴露出一个更精确的形态：

**分镜图是参考图（`Picture 1..N` 锚定切点）→ 语义上就是 r2v；但 shuohao 的提示词结构是 3 段式 → 结构上像 i2v。**

插件的 H3 门**只看 `capability` 不看语义**：

```js
// lib/index.js:5398-5400
const isI2V = capability === 'video.image2video'
const required = isI2V ? H3_I2V_SECTIONS : H3_REF2V_SECTIONS
```

于是同一份完全正确的提示词：

- 走 `video.image2video` → 零 prompt 错误
- 走 `video.reference2video` → 10 段全拒

**而 shuohao 的分镜图用法恰恰是 r2v 语义。** 也就是说：它的产物在语义上最该走的那条路径，恰好是插件会拒绝它的那条。这个矛盾不是靠改 skill 能解决的——**是「能力形状」与「提示词契约」两个维度被代码错误地绑定在了一起。**

### 7.3 对升级方案的修正

原方案 §4.2 提议「门从 `promptContract.requiredSections` 读取」——方向对，但不够。V1 表明还需要：

**把「视频形状」（r2v / i2v）与「提示词契约」解耦成两个独立维度。**

```
视频形状    = 输入怎么给（参考图绑定 / 首末帧串联 / 纯文本）
提示词契约  = 提示词怎么写（Ref2VA 六段 / I2VA 三段 / 自定义）
```

当前代码把前者当成了后者的选择依据（`isI2V → required`），这是硬耦合。正确做法：

```js
// 每个项目/每次调用声明自己的提示词契约，不随形状变
promptContract: 'minimax-h3-i2va'   // 形状 r2v + 三段式契约 = 合法组合
```

这样 shuohao 的项目只需声明一次 `promptContract: 'minimax-h3-i2va'`，就能用 r2v 形状（参考图绑定）而保持它自己的三段式提示词。

### 7.4 帧网格这条：需要能力面补机读字段

V1 证实了 §4.1 的核心判断。`comfy_list_workflows` 目前返回：

```
video.reference2video  [balanced] ✓可用 · 长边 1344 · 约 166s · 11 个并列实现
```

**没有 `frameStep: 17` / `minFrames: 5` / `maxFrames: 362`。** 外部 skill 不知道网格，就只能按整数秒切段，于是 90% 的段必然漂移。

这也解释了为什么插件自己的 skill 要写「同一条链内首遍尺寸必须一致（fast 832×480…）」——**当能力面不提供约束时，skill 只能靠实测反推再硬编码。** 补上机读字段，这些硬编码就可以从 skill 里删掉。

### 7.5 一个副产品：验证了预检工具本身

`check-shot-plan.mjs --selftest` 的 25 项断言里，有 2 项是**与插件真实实现交叉验证**的：

```js
// 逐帧对比 1–400 帧，本模块的 snapDuration 必须与 lib/index.js 的 snapLengthToGrid 同结果
for (let fr = 1; fr <= 400; fr++) {
  const mine = snapDuration(fr / 24, timing).snapped
  const theirs = snapLengthToGrid(fr, [17, 5])
  ...
}
```

这项测试在编写过程中**真的抓到了一次 bug**：我最初用「就近取整」，而插件实际是「向上取整」（`lib/index.js:546` 的 `snapLengthToGrid` 用 `Math.ceil`）。两个实现会给出不同的吸附结果，导致预检报告低估漂移。修掉之后逐帧一致。

**这正说明了方案的价值**：预检工具如果不与真实实现绑定，它自己就会成为新的漂移源。`check_shot_plan` 落地时必须带这种 cross-check。

---

## 8. V2 实施结果（已完成）

### 8.1 改了什么

| 改动 | 位置 | 解决的问题 |
| --- | --- | --- |
| 新增 `lib/capability-contract.js` | 纯函数，无 I/O | 契约与形状两个维度的统一解析入口 |
| H3 门改用契约解析 | `lib/index.js` 门逻辑 | 不再 `isI2V → required` 硬绑 |
| `promptContract` 进项目设置 | `canvas_set_state` / `get_state` | 项目可声明自己的提示词规范 |
| `prompt_contract` 进工具参数 | `comfy_generate_video` / `comfy_render` | 单次调用可覆盖 |
| 注册表暴露 `timing` | `describeTierMatrix` / `tierInfo` | 帧网格不再只藏在实现里 |
| 预检工具改为从清单推导 | `check-shot-plan.mjs` | 不再照抄数字，换实现自动跟上 |
| 拒绝文案不再点名 skill | H3 门 | 代码不再替外部 skill 定标准 |

### 8.2 契约解析优先级

```
调用参数 prompt_contract  >  项目设置 promptContract  >  清单 promptContract  >  按形状兜底
        (call)                    (project)                (manifest)         (shape-default)
```

最后一级"按形状兜底"就是旧行为，保证零回归——不声明任何东西的项目，行为与改动前完全一致。

拼错契约 id **不会静默当 free 放行**，而是明确报错并列出可用契约（拼写错误是这类配置最常见的失败形态）。

### 8.3 V1 的问题已修复

对同一份 shuohao `渡口-storyboard.json`：

```
修复前（默认契约 ref2va）    错误 19  →  10 个提示词错误 + 9 个时长错误
修复后（声明 i2va）         错误  9  →   0 个提示词错误 + 9 个时长错误
```

**提示词这一半彻底解决了。** 剩下的 9 个全是时长，属于下一节的新发现。

### 8.4 新发现：连"正确"的 skill 也会超出实现能力

解决了提示词问题后，剩下的时长错误分成两类：

```
duration-over-max  4 段    ← E01-01(15s) E01-02(14s) E01-05(13s) E01-08(14s)
duration-off-grid  5 段    ← E01-03 E01-04 E01-06 E01-07 E01-09
```

`duration-over-max` 是**这次才暴露出来的**：shuohao 的 `params.maxSegmentSeconds` 默认 15 秒（H3 官方口径），但这个实现的清单声明 `constraints.maxDurationFrames: 310`，即 **12.92 秒**。

也就是说：

> **一个完全按官方口径写对的 skill，在这个具体实现上仍然有 40% 的段拍不出来。**

这不是 skill 的错，也不该让 skill 去猜。**正确的做法是让 skill 在使用前查询能力面。** 这正是 `timing` 字段存在的意义：

```js
comfy_list_workflows()
// → [balanced] ✓可用 · 长边 1344 · 约 166s · 11 个并列实现
//      ↳ 帧数 = 5 + 17k ≤ 310（24fps） · 提示词契约 minimax-h3-ref2va
```

skill 读到 `maxFrames: 310` 就知道单段上限是 12.92 秒，不必再用 15 秒这个会随实现变动的数字。

### 8.5 一个必须说明的边界

`comfy_list_workflows` 的 **tool 文本输出**在本会话里看不到新字段——因为本会话加载的是 `~/.dsh` 里已安装的插件副本，不是工作区代码。数据层已验证（`describeTierMatrix` 的每组档位描述都带 `timing` 与 `promptContract`），重新安装插件后文本层即生效。

这不是缺陷，但**验证方式要说清楚**：本次 V2 的正确性由 `scripts/smoke-capability-contract.mjs`（41 项）保证，而不是靠肉眼读工具输出。

### 8.6 回归

```
smoke-capability-contract          41 通过 / 0 失败   ← 新增
check-shot-plan --selftest         25 通过 / 0 失败
smoke-tier-resolution             112 通过 / 0 失败
smoke-video-shape                  31 通过 / 0 失败
smoke-config-card                  32 通过 / 0 失败
smoke-approval-gate                57 通过 / 0 失败
smoke-audit-session                69 通过 / 0 失败
其余 20+ 个门/画布/资源 smoke        全部 OK
verify-h3-variants                 214 通过 / 8 失败  ← 改动前后相同，既有遗留
```

`verify-h3-variants` 的 8 个失败在本次改动**之前就存在**（用 `git stash` 在基线上复跑，结果一致），与本次无关，且 CHANGELOG 已记录。

---

## 9. V3 端到端验证（用试运行，非真实渲染）

### 9.1 为什么不是真实渲染

ComfyUI 在本机没有运行（`:8188` 无监听），真实生成做不了。改用插件自带的 `skill-dryrun`：
**真插件工具 + 真 `tools/pre-execute` 门 + 进程内假 ComfyUI**。对「门逻辑是否正确」这个问题，
它比真实渲染更精准——真实渲染只能告诉你出没出片，试运行能告诉你**门在哪一步、因为什么放行或拒绝**。

### 9.2 场景：`contract-decoupling`

`scripts/fixtures/skill-dryrun/contract-decoupling.json`

用外部 skill 的提示词形态（三段式 + 参考图绑定）驱动插件，逐条验证解耦：

| 步骤 | 形状 | 契约 | 期望 | 结果 |
| --- | --- | --- | --- | --- |
| S5.1 | r2v | 未声明 → 兜底 ref2va | 拒绝（缺 4 段） | ✅ 拒绝 |
| S5.2 | r2v | 项目声明 i2va | **放行并出片** | ✅ 放行 |
| S5.3 | r2v | 调用覆盖为 ref2va | 拒绝（优先级生效） | ✅ 拒绝 |
| S5.4 | r2v | 调用声明 free | 放行 | ✅ 放行 |
| S5.5 | r2v | 拼错 id | 拒绝并列出可用契约 | ✅ 拒绝 |

**这份场景一次性证明了四件事**：解耦生效、项目声明生效、调用参数优先级生效、拼错不静默。

### 9.3 试运行抓到的三个问题（全部是场景/文档问题，不是插件问题）

第一版场景跑出 `blocker=3 major=1`。逐个归因后：

1. **i2va 契约要求对齐指令** —— 我的夹具只写了三个字段段，漏了官方固定句。**门是对的，夹具是错的**。已补。
2. **拒绝文案变了** —— 期望关键字还写着旧的「H3 结构化」，实际文案已是「提示词契约校验未通过」。**这是 V2 改动的预期后果**，改期望即可。
3. **防死循环计数器干扰了测试顺序** —— 这个是真问题，见下节。

### 9.4 新发现：防死循环计数器让门不可靠

```js
// lib/index.js:5459-5461
const denies = (h3GateDenies.get(key) || 0) + 1
h3GateDenies.set(key, denies)
if (denies > H3_GATE_MAX_DENIES) return next()   // ← 静默放行
```
（`H3_GATE_MAX_DENIES = 2`，计数器 **per-agent**）

后果：**同一个 agent 只要连续两次因提示词结构被拒，第三次起门就永久失效**，而且：

- 放行时**不给任何警告**（不是 warning，是完全静默）
- 计数器只在**一次成功通过**时才清零（`h3GateDenies.delete`）
- 如果 skill 系统性地产出坏提示词（正是最需要门的时候），那就永远等不到那次成功——门从此形同虚设

这在 V1 里就出现过：shuohao 的 10 段如果按顺序跑，前 2 段被拒，**后 8 段会全部静默放行出片**。
用户看到的是「两串报错，然后一切正常」，实际后 8 段都是不合规的。

这不是 V2 引入的，是既有设计。但它是**"门假装在工作"最典型的形态**，和本次分析的整个主题（门不该成为摆设）直接相关，建议单独立项修：

- 降级放行时**必须**产出 warning（至少让调用方知道门没生效）
- 计数器应按**调用方 skill** 而不是 agent 计，且带时间窗（如 10 分钟内）
- 或者干脆去掉降级：结构问题改成 warning 而非 deny，让调用方自己决定

### 9.5 回归

```
skill-dryrun --scenario contract-decoupling    ✓ PASS（blocker=0 major=0 minor=0）
```

场景已进 fixtures，可用 `node scripts/skill-dryrun.mjs --skill story-short-generator --scenario scripts/fixtures/skill-dryrun/contract-decoupling.json` 复跑。

---

## 10. V4：工具化预检 + 瘦身原型

### 10.1 新增工具 `check_shot_plan`

V1 的 `scripts/check-shot-plan.mjs` 只是取证脚本（agent 调不到）。V4 把它提升为正式工具：

```js
check_shot_plan({
  shots: [{ id, durationSec | seconds | length, prompt }],
  capability?, tier?, promptContract?
})
```

纯计算，**不渲染、不花钱、不写画布**。检查三项：

1. 每段时长是否落在帧网格上（不在网格上会被吸附 → 切点时刻错位）
2. 是否超过单段帧数上限
3. 提示词是否满足当前契约的必需段

约束全部来自 `comfy_list_workflows` 的 `timing` / `promptContract`，工具里不写死任何数字。

**这是瘦身的安全网**：skill 删掉「832×480、步进 17」之后，靠跑这个工具确认自己没做错。

### 10.2 试运行又抓到一个 API 语义错误

第一版工具用 `ok` 同时表示两件事，场景立刻报 blocker：

```
[blocker] S5.0-precheck 按 skill 的写法执行，工具报错
  实际：返回错误：(无 error 字段)
```

**根因**：预检发现计划有问题时返回 `ok: false`，调用方无法区分「计划有错」和「工具坏了」，
逐镜自检门也会把它误判成执行失败。

改为两个字段：

```
ok     = 这次预检跑成功了没有（参数对不对、能力解析出来没有）
valid  = 计划本身合不合格（帧网格、上限、提示词段）
```

这是**试运行第二次纠正我的设计**（首次是 V3 的契约夹具）。它证明这套 dryrun 基础设施能
在改动进入真实渲染之前抓住契约层面的错误。

### 10.3 瘦身原型

`docs/skill-slimming-prototype.md` 拿 `story-short-generator` 第 243–245 行做 before/after：

| | before | after |
| --- | --- | --- |
| 篇幅 | ~330 字 | ~130 字（−61%） |
| `832×480` / `1344×768` | 硬编码，换实现即错 | 查询得到 |
| 帧数网格 | 写在别处（第 936 行有 `17k+5` / 124–362）——**不是没写，是写散了** | 查询得到，单点权威 |
| 单段时长上限 | 同上处 | 查询得到 |
| 工具报错行为 | 复述一遍 | 删掉（schema 已有） |

关键洞察：**before 里缺的恰恰是帧网格与时长上限**——这两个正是 V1 实证中导致 9/10 段漂移的原因。
瘦身不是单纯删字，是**把「不知道就编」换成「知道才写」**。

全量估算：1115 行 → 约 650–700 行（−40%），工具提及 170 → 约 60。

### 10.4 为什么没有直接动 skill

三个前置里还差一个：**删掉数字后的可验证性**。

现在有了 `check_shot_plan`，但还没有"逐段瘦身 + 每段一条 dryrun 断言"的守护。
`story-short-generator` 有 11 个 STEP、7 套风格、多道门——一次性重写的回归风险远大于收益。
建议按 `docs/skill-slimming-prototype.md` §5 的顺序：先工具化（✅ 本次完成），
再逐段瘦身 + 逐段加场景，最后才动 STEP 0 的枚举。

### 10.5 回归

```
smoke-capability-contract   59 通过（+18：工具注册 / schema / 真实 execute / ok-valid 语义）
smoke-tools                294 通过（工具数 28 → 29，schema 全部合法）
smoke-tier-resolution      112 通过
smoke-video-shape           31 通过
smoke-config-card           32 通过
smoke-config-gate           33 通过
smoke-approval-gate         57 通过
smoke-shot-gate             56 通过
smoke-prompt-bank           通过
skill-dryrun contract-decoupling  ✓ PASS（9 步，含 precheck）
```

---

## 11. 门不再决定命名（已实现）

### 11.1 触发：一次实测

用户反馈：用 shuohao-skills 跑时「被强制必须用 Sxxx 命名」。核实后结论分两半：

**没有「必须叫 Sxx」的门**——实测 `E01-10 片段` 在四种情形下都不被拒绝。
**但有更糟的行为：静默跳过。** 所有跟镜号相关的门都靠标题里的 `S\d+` 触发：

| 门 | 原判据 | `E01` 命名 |
| --- | --- | --- |
| 逐镜自检门 | `params.shot` | 同等生效 |
| 空间对账门 | `params.sourceVideo` | 同等生效 |
| 镜头表一致性门 | 标题 `S\d+` | **完全跳过** |
| 创作批准门 | 标题 `S\d+` | **完全跳过** |
| 地理门 | 标题 `S\d+` | **完全跳过** |
| 镜头表解析 | 行首 `S\d+` | **整表解析为 null，不报错** |

最后一条最硬：shuohao 风格的 `E01-01` 镜头表**根本不会被当成镜头表**，静默退化成普通表格。

### 11.2 改法：镜号是数据，不是语法

贯彻一条原则——**怎么命名由 skill 决定，门不决定命名**：

- **`parseShotTableContent`**：「镜头编号」单元格原文就是镜号，只去时长后缀
  （`S03 / 5s` → `S03`）。不再要求 `S\d+`，也不校验格式——`E01-10` / `镜头-12` / `A1` 都成立。
  唯一保留的归一化是 `S3` → `S03`（既有习惯，避免同镜两种写法算成两镜）。
- **新增工具参数 `shot_id`**（`comfy_generate_video` / `comfy_render`）：本镜在镜头表里的那一行的
  镜头编号，写进 `params.shotId`。**命名完全自由**。
- **门的解析统一走 `resolveShotId()`**，三条来源按可靠度递减：
  1. 显式 `shot_id` —— 最可靠，skill 说了算
  2. 镜头表里某个镜号**出现在标题里**（任意格式；长的先匹配，`S10` 不会被 `S1` 抢走）
  3. 兼容：标题里的 `Sxx`（老 skill 习惯，零回归）
  三者都取不到 → 按「无镜号」放行（试镜片段、单条生成不该被拦）。

### 11.3 效果对比

| 场景 | 改前 | 改后 |
| --- | --- | --- |
| `E01-10 片段` + E01 镜头表 | 静默跳过全部门 | **命中镜头表/批准门**（同等保护） |
| 完全自由的标题 + `shot_id='E01-01'` | 静默跳过 | 命中 |
| `shot_id='E01-99'`（表里没有） | — | **明确拒绝**「没有 E01-99」 |
| `S01 片段`（老项目） | 命中 | 命中（不变） |
| 无镜号片段（试镜） | 放行 | 放行（不变） |

### 11.4 一条必须说清的边界

标题里出现**表里没有的**镜号（如 `E01-99 片段` 而表里只有 `E01-01`）时，门无法判断
「E01-99 是不是镜号」——没有格式可依，猜就会重新引入格式假设。所以这种情况**放行**。

这不是漏洞，而是契约的一部分：**新流程应当显式传 `shot_id`**，把 id 当数据交给门；
靠标题推断只是兼容便利。这条已写进 `story-short-generator` 的镜头表小节与工具描述。

### 11.5 测试

`scripts/smoke-shot-id.mjs`（29 项，已并入 `npm run smoke`）：规范化不校验格式 /
三种自由命名都能解析 / `resolveShotId` 三条来源与优先级 / 端到端四条（E01 保护、
自由标题 + shot_id、id 不在表里、无镜号放行）/ 老 Sxx 项目零回归 / 工具契约暴露 `shot_id`。
