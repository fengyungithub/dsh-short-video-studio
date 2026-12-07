# 管线提示词拼装与上下文交接

> 日期：2026-12-05 ｜ 对应分支：`review-skill`
> 本文只写**当前代码实际怎么做**。SKILL.md 里的散文规则如果与代码不一致，以本文标出的代码路径为准；两者的差异单独列在 §5。
> 样例：《末班车》（`tmp/review-e2e/末班车/`），2 集 × 45s，2 场景 / 2 角色 / 2 道具 / 36 拍。

## 目录

0. [先分清两种「提示词」](#0-先分清两种提示词)
1. [总表](#1-总表)
2. [逐阶段：上下文怎么来、提示词怎么拼](#2-逐阶段上下文怎么来提示词怎么拼)
3. [字段级交接矩阵](#3-字段级交接矩阵)
4. [最终载荷速查](#4-最终载荷速查)
5. [拼装规则与实测坑](#5-拼装规则与实测坑)
6. [代码锚点](#6-代码锚点)
7. [一句话总结](#7-一句话总结)

---

## 0. 先分清两种「提示词」

管线里有两个完全不同的层，混在一起谈就会得出错误结论。

| 层 | 谁在拼 | 输入 | 输出 | 代码位置 |
|---|---|---|---|---|
| **A. Agent 上下文** | DSH 宿主 + skill 文本，插件**不拼** | systemPrompt `GUIDANCE` + 对话 + `SKILL.md` + `references/*` + 上游 JSON | 模型写出的 `outline.json` / `cast.json` / … | `lib/index.js` 的 `GUIDANCE`；各 skill 目录 |
| **B. 生成模型载荷** | skill 脚本 + 插件 `runRender` + manifest | capability / prompt / refs / width / height / length / seed | ComfyUI graph → 图片/视频 | `lib/index.js:buildRenderGraph`、`lib/manifest.js:buildGraphFromManifest` |

**关键事实：插件不组装 LLM 提示词。** 它只提供三样东西：`GUIDANCE` systemPrompt、Agent 工具、以及让 skill 读写的文件/画布。某个阶段“模型看到了什么”，等于 `GUIDANCE` + 当前对话 + 被加载的 skill 文本 + 模型自己用 Read/Bash 读到的上游文件。没有一条代码把「上游字段 + 模板」拼成一段 LLM prompt。

DSH 的技能选择也只读目录里的 `name + description`（前 500 字）；选中以后由模型自己读 `SKILL.md` 与 `references/*`。插件不会把 SKILL.md 注入 systemPrompt，也不会替模型决定读哪份上游文件。

真正被代码拼装的是 **B 层**：每个 skill 的 `scripts/*.mjs` 生成结构化 JSON，`plan.mjs` 生成画布计划；只有图片/视频生成才把提示词、参考图、尺寸、帧数、种子变成一个 ComfyUI graph。

---

## 1. 总表

| 阶段 | 模型产物 | 模型实际读到的上游 | 是否调用生成模型 | 最终生成载荷 |
|---|---|---|---|---|
| ① novel-outline | `outline.json` | 小说原文 + 用户参数；无上游 | 否 | — |
| ② novel-characters | `cast.json` | 原文 + `seed(outline)` | 否 | `image.prompt` / `image.sheet` 是**给下游的图片提示词**，本阶段不出图 |
| ②b character-refs | `asset.json` + PNG | `cast` 的字段（模型手抄成 intake）+ 画风 | **是**（自带 Qwen/Codex/OpenAI/自定义适配器） | 视图提示词 + 负面词 + ≤3 参考图 + 比例尺寸 + seed |
| 横切 novel-style | `style.json` | 用户四问 + 预置/旧项目 | 否 | 样片两段提示词（场景/角色），出图由调用方决定 |
| ③ novel-art | `art.json` | `seed(outline)` + 原文 + `cast`（禁人名校验） | 否（画布按钮可出图） | 场景/道具 `image.prompt`（style-join 后）+ 负面词；画布按钮才发往模型 |
| ④ novel-script | `script.json` | `seed(outline)` + `art` + `outline` + `cast`（报告） | 否 | — |
| ⑤ novel-staging | `staging.json` | `seed(script)` + `art` + `outline` + 场景图 | 否 | — |
| ⑥ novel-storyboard | `storyboard.json` | `seed(script)` + `art` 场景卡 + `cast` 形象要点 + `staging` 走位 + `outline/cast` 禁人名 | 否（skill 本身不出图） | `frame`（图片提示词）+ `h3Prompt`（视频提示词） |
| ⑥b 关键帧 | `kf-<段号>-<切序>` 图片节点 | 段卡的 `cut.frame` + `cut.characters/sceneIndex/props` | **是** | `frame` + 可选 spaceHint + 角色图集视图 / 场景图 / 道具图 |
| ⑦ novel-video | `video-plan.json` → 视频节点 | `storyboard.json` + `kf-*` 节点 + 项目设置 | **是** | chunk.prompt（或整段 h3Prompt）+ 关键帧 refs + length |
| 拼接 / 抽帧 | 成片 / 帧 | 视频节点 | 否（确定性节点图） | 无提示词 |

---

## 2. 逐阶段：上下文怎么来、提示词怎么拼

### 2.1 ① novel-outline

**模型上下文**
- `SKILL.md` + `references/schema.md`；
- 用户给的小说原文（或一句话题材）；
- 用户参数：集数、单集分钟数、题材、改编模式、偏好。
- **没有上游文件。**

**模型做什么**
模型按 `schema.md` 写 `outline.json`：`adaptation` / `characters` / `scenes` / `props` / `beats` / `episodes`。资产清单、分集节奏、爽点间隔由脚本校验，不由模型计算。没有生成模型调用。

**交接出去的事实**
- `characters[].id/name/tier/arc/role/from` → ② 的角色清单（`tier` 映射 `importance`）；
- `scenes[].id/name/primary/reusePlan`、`props[].id/name/function/beatIds` → ③ 的 seed；
- `episodes[].synopsis/hook/suspense/sceneIds/characterIds/propIds`、`beats[]` → ④ 的 seed；
- 整份 `outline.json` → ⑤ 场景对账、⑥ 禁人名与集号、画布 `outline` 数据集。

---

### 2.2 ② novel-characters

**模型上下文**
- 原文 + `SKILL.md` + `references/roster-pass.md` / `card-pass.md` / `profile-pass.md`；
- `node scripts/novel-characters.mjs seed <outline.json>` 产出的骨架：`id/name/importance/persona.arc` 已填，`aliases/oneLiner/persona.*/image/voice` 留空；
- 分块后的原文（`chunk` 命令；>1 块时模型可并发子代理扫描）。

**模型做什么**
模型填角色画像、形象提示词、音色提示词，`assemble` 成 `cast.json`。**本 skill 不出图。**

**交接出去的提示词（不是本阶段执行）**
- `image.prompt`：单张人物图，英文，禁人名，写族裔/年代/地域；
- `image.sheet`：16:9 三区版面（左半身像 / 右三视图 / 右下细节条），英文，禁人名；
- `voice.prompt`：英文 TTS 音色提示词。
这三段在下游被 character-refs 或画布按钮消费。

---

### 2.3 ②b character-refs

这是整条管线里**唯一自带出图适配器**的 skill。

**输入怎么来**
- `intake.json` 由模型从 `cast.json` 手抄/补全（`sync-check` 对账，不是自动读）；
- 画风：预设（`looks.mjs`）或 `style.json` 的 `render + person.skin + palette`（`restyle --from-style`）。

**view 提示词的拼装顺序**（`scripts/core.mjs:buildPrompt`）
1. 视图取景/几何句：`front-full` 写「正面全身、肩胯脚正对镜头」；`face-front` 写「Zoom in to an extreme close-up…护照照片取景」；`back-full` 写「Rotate the camera 180 degrees…」；细节图写「只拍这个部位，脸不可见」；
2. `look_`：身份/脸/发型/体型/上装/下装/细节/皮肤（drawn 画风不写皮肤层）；
3. `look.style`（项目画风或预设的 style 段）；
4. `look.clean`：纯白背景 + 前左柔光 + 白底棚拍约束；
5. 一致性句：`Keep … exactly the same person as in the reference image: …`。

**负面词**
`BASE_NEG` + `look.neg`（`neg.defect + neg.medium`）+ 视图专属禁项（裁脚、侧身、看镜头、露脸等），去重后使用。

**最终载荷（Qwen 适配器，`scripts/models.mjs:qwenWorkflow`）**
```jsonc
{
  "positive": "视图取景句 + 身份层 + look.style + look.clean",
  "negative": "BASE_NEG + look.neg + 视图禁项",
  "refs": ["anchor.png", "other-view.png"],   // ≤3，LoadImage → TextEncodeQwenImageEditPlus.imageN
  "size": "按视图比例（2:3 / 4:5 / 1:1 …）",
  "seed": 123
}
```
锚点 `front-full` 是纯文生图；派生视图把锚点（必要时加其他视图）作为参考图送进 `TextEncodeQwenImageEditPlus`。**参考图走文本编码器条件，不是 img2img。**

如果走插件的 `--model plugin`：先写请求 JSON（`prompt/negative/width/height/refs/seed`），再由 `comfy_generate_image_request` 消费。插件图片能力**没有独立 negative 槽**，请求里的 `negative` 会被并成：
```
<prompt>\n\nAvoid: <negative>
```
并返回 `negative-merged` warning。

---

### 2.4 横切 novel-style

**模型上下文**
- 用户四问（介质 / 人物与场景是否同质感 / 色板 / 参考片）；
- 预置 `style-new --preset …` 或旧项目 `--from`；
- `style.json` 本身就是交付物，模型可直接编辑。

**模型做什么**
写 `style.json` 的 `profile`。没有生成模型调用。

**样片提示词**（`scripts/style-sample.mjs`）
- 场景：`scenePrefixOf(style)` = `place.world + render + palette`，加固定场景主体句、空景守卫 `Empty scene, no people…`、`No text, no watermark.`
- 角色：`lookFromStyle(style).style` = `render + person.skin + palette`，加固定全身正面主体句、`clean` 白底棚拍句。

**交接出去的三端口径**
| 下游 | 取用 | 落点 |
|---|---|---|
| character-refs | `render + person.skin + palette`（永不拼 `place.world`） | 角色 look |
| novel-art 场景 | `place.world + render + palette` | 场景 `image.prompt` 前缀 |
| novel-art 道具 | `render + palette`（不拼 world） | 道具 `image.prompt` 前缀 |
| storyboard / video | **不经文本**，随关键帧参考图进入 | 视频提示词不写画风句 |

---

### 2.5 ③ novel-art

**模型上下文**
- `seed(outline)`：场景 `id/name/primary/reusePlan`、道具 `id/name/function/beatIds`、出现集与承载爽点已搬好；
- 原文（补齐设计字段：意图、锚点、光照、空间、提示词）；
- `references/scene-pass.md` / `prop-pass.md` / `sheet.md`；
- `cast.json` 只用于 `validate --cast`（禁人名），不参与设计。

**模型做什么**
写 `art.json` 的场景/道具设计字段。没有生成模型调用。

**style-join 的精确拼法**（`scripts/style-join.mjs`）
```text
场景 image.prompt =
  <place.world>. <render>. <palette>
  + " " + 原场景 prompt
  + " " + "Empty scene, no people, no figures, no animals."   // 原 prompt 已有空景句则不重复

道具 image.prompt =
  <render>. <palette> + " " + 原道具 prompt

场景 image.negativePrompt =
  原负面词 + neg.defect + neg.scene + (neg.medium，若 rules.sceneUsesMediumNeg !== false)

道具 image.negativePrompt =
  原负面词 + neg.defect + neg.scene + (neg.medium，同上)
```
拼接后 `art.styled.json` 保留 `__style` 元数据（id / version / prefix / negExtra），原 `art.json` 保持画风中立。

**画布按钮出图时的载荷**（`lib/index.js:/canvas/node/<id>/generate`）
```text
prompt = values[generate.promptField] + "\n\nAvoid: " + values[generate.negativeField]
width/height = plan 里 generate.width/height（当前场景 1344×768、道具 1024×1024）
```
注意：这里**不读项目画幅**，也不读 UI 传来的 tier。

**交接出去的事实**
- 场景 `anchors` / `lighting[].state,prompt` / `space` / `image.prompt` → ⑤ 站位、⑥ 分镜、关键帧；
- 道具 `scale` / `states` / `image.prompt` → ⑥ 分镜、关键帧；
- 整份 `art.json` → 画布 `art` 数据集、报告页。

---

### 2.6 ④ novel-script

**模型上下文**
- `seed(outline)`：每集骨架（`targetSeconds = minutesPerEpisode × 60`、`beatsClaimed`、`sceneIds` 等）；
- 原文；
- `--outline`（角色/爽点对账）、`--art`（场景/光照/道具对账）、`--cast`（报告台词本音色）；
- `references/schema.md` / `script-pass.md`。

**模型做什么**
写每场 `flow`（动作拍与台词行交替）。没有生成模型调用。

**确定性折算**
台词秒数 = 非空白字符数 ÷ `charsPerSecond`（默认 4.5）；动作拍 × `actionSeconds`（默认 2.5）；每集总秒数必须在目标 ±15% 内。

**交接出去的事实**
- `scenes[].sceneId/lighting/characters/props/flow` → ⑤ 站位 seed、⑥ 分镜 seed；
- `flow` 的台词文本 → ⑥ `h3Prompt` 的 `<d>[Chinese] …</d>` 逐字来源；
- `characters` / `props` 集合 → ⑥ 分镜的 `cut.characters` / `cut.props` 上限。

---

### 2.7 ⑤ novel-staging

**模型上下文**
- `seed(script)`：每场 `sceneId/lighting/cast` 已搬好；
- `--art`：地点名、场景图、`space.items`；
- `--outline`：人物名；
- 场景图（人工看过图后写 `readFrom: picture`；没有图时按提示词推算 `readFrom: prompt`）。

**模型做什么**
填 `locations[].items` 与 `scenes[].places`。没有生成模型调用。

**确定性输出**
`blocking` 命令按 `places` 顺序生成开场走位句，例如：
```
林秋坐在最后一排座椅上，面朝北；老陈坐在驾驶座上，面朝北；其余座位空着，没有其他人。
```
这句是 ⑥ 分镜每场第一段 `blocking` 的**人工抄写来源**（storyboard 不自动读 staging.json）。

**交接出去的事实**
- `places`（谁在哪件东西的哪一侧、坐/站、朝向）→ ⑥ `blocking`；
- `locations[].items` → ⑥ 空间对账软门 `--staging`、关键帧 `spaceHint`（经 art 的 `space`）。

---

### 2.8 ⑥ novel-storyboard

**模型上下文**
- `seed(script)`：每场节拍清单、每拍秒数、说话人（确定性）；
- `art.json` 的场景卡：锚点、光照提示词、`space`；
- `cast.json` 的形象要点（让 frame 直呼角色名时知道挂哪张设定图）；
- `staging.blocking`（人工抄进每场第一段）；
- `references/storyboard-pass.md` / `shot-writing.md` / `h3-prompt.md` / `schema.md`；
- `--outline` / `--cast` 只用于 validate 禁人名与报告显示名。

**模型写两条提示词，职责相反**

| 提示词 | 语言 | 写名字 | 含画风 | 用途 |
|---|---|---|---|---|
| `cut.frame` | 中文 | **是**（指向参考图） | 否 | 关键帧图片提示词 |
| `seg.h3Prompt` | 默认英文（`promptLang: zh` 可切） | **否**（通用身份） | 否 | H3 视频提示词 |

`frame` 必须写：主体 + 位置/姿态/朝向 + 动作瞬间 + 光线氛围 + 中文景别词 + 身体朝向（面向镜头/侧身/背向）+ 姿态（坐/站/躺/靠）。只写「坐在」不够，参考图锚点是站姿。

`h3Prompt` 的结构（validate 逐字对账）：
```text
How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark …; Picture 2 … 5.00-second mark ….

integrated_multimodal_description:
[Shot 1] 首格锚定 → 动作 → 运镜 → 对白
[Shot 2] At 00:05.000, the camera cuts to <Picture 2>: …

overall_soundscape: 环境声与动作声

non_diegetic_music: 配器与速度 / N/A
```
- 对齐指令与切点时刻由 `cuts[].seconds` 推导；
- 认领台词逐字进 `<d>[Chinese] …</d>`；
- 每个 `[Shot k]` 的运镜词必须落在自己段落；
- 不写画风句；不写角色名。

**交接出去的事实**
- `cuts[].frame` → 关键帧提示词；
- `cuts[].characters/sceneIndex/props` → 关键帧语义参考（角色图集视图 / 场景图 / 道具图）；
- `seg.h3Prompt` → novel-video 的 chunk 提示词（整段一个 chunk 时原样使用）；
- `blocking/soundscape/music` → 报告与 Seedance 提示词（H3 只用 soundscape/music 字段内容，不另拼）。

---

### 2.9 ⑥b 关键帧（`canvas_generate_keyframe` / 画布按钮）

**输入**
- 段卡节点的 `params.data.cuts[cut_index]`；
- `cut.frame`（可被 `prompt` 覆盖）；
- `refSpec = { characters, props, sceneIndex, closeup }`（`keyframeRefSpecOf`）。

**参考图解析顺序**（`lib/index.js:resolveKeyframeRefs`）
1. 角色：`outline.characters` 的 `C01 → 林秋`；找 `meta.assetType === 'character-refs'` 且 `meta.character === 林秋` 的节点；取 `values.views` 里的 `front-full`（特写优先 `face-front`）；找不到就 warning，不加角色参考。
2. 场景：找 `meta.assetKind === 'scene'` 且 `meta.index === sceneIndex - 1` 的卡；取 `values.image`（refMedia 节点 id 或路径）。
3. 道具：找 `meta.assetKind === 'prop'` 且 `meta.assetId === P01` 的卡；取 `values.image`。
4. 去重、上限 9 张。H3 清单自己声明 `ref_images` max=8，以清单为准。

**最终图片载荷**
```jsonc
{
  "capability": "image.image2image",          // 有 refs；没有 refs 时 image.text2image
  "prompt": "<cut.frame>"                     // 只有 frame 没写姿态/朝向时，才追加 spaceHint
            + "\n\nSeen from the south end at eye height, looking north. Layout: driver seat on the left, far; …",
  "ref_nodes": [
    "canvas/<sid>/<角色锚点>.png",             // 角色图集视图（front-full / face-front）
    "canvas/<sid>/<scene>.png",                // 场景空景
    "canvas/<sid>/<prop>.png"                  // 道具（有则加）
  ],
  "width/height": "按项目 aspectRatio × 图片档位默认面积推导；cut-image 不传显式宽高",
  "seed": "未显式传，随机"
}
```
- 插件图片能力没有 negative 槽，关键帧不发负面词；
- `build.inputs` 记到视图级：`node:<图集>#view:front-full`（角色）+ `node:<场景图>`（场景）；
- 默认 balanced 的 Qwen i2i 对多参考支持不稳；quality 的 MiniMax-H3-Image i2i 才能同时保住身份与场景。工具在解析到 Qwen 且参考 >1 时给 warning。

---

### 2.10 ⑦ novel-video

**模型上下文**
- `storyboard.json`；
- `scripts/plan.mjs` 产出的 `video-plan.json`：每段按 `maxFrames` 拆 chunk，chunk 带 `prompt`、`refs`、`length`；
- `SKILL.md` 的 Step 0 三件事：采纳 gates、把画幅落到项目、确认关键帧已出。

**chunk 提示词的拼装**（`skills/novel-video/scripts/plan.mjs:rewritePrompt`）
- **整段一个 chunk**：原样返回 `seg.h3Prompt`，不重排（validate 已经逐字对账）。
- **拆成多个 chunk**：
  - 多切 chunk：保留多图对齐头，`Picture k` 与 `[Shot k]` 重编号；`[Shot k]`（k≥2）的时间改成相对 chunk 起点的 `At 00:0X.XXX`；
  - 单切 chunk：用 I2VA 单图固定句，并把该切的时间归零；
  - `<Picture n>` 重映射到 chunk 局部编号；引用了不在本 chunk 的图直接抛错；
  - `overall_soundscape` / `non_diegetic_music` 原样带过来；
  - 找不到 `[Shot k]` 直接抛错，不再静默少镜。

**最终视频载荷**
```jsonc
{
  "type": "r2v",
  "capability": "video.reference2video",
  "prompt": "<chunk.prompt>",                 // 或整段 h3Prompt
  "ref_nodes": ["kf-E01-01-0", "kf-E01-01-1"],
  "length": 192,                              // 5 + 17k
  "shot_id": "E01-01-1",
  "width/height": "项目 aspectRatio × 视频档位长边（fast 832 / balanced 1344 / quality 1344）",
  "seed": 42,
  "fps": 24
}
```
插件按 manifest 把 `prompt/width/height/length` 注入 H3 节点，把 refs 上传成 `ref_images.ref_image_${i}`，seed 注入采样器，fps 注入 `CreateVideo`。

H3 门在生成前校验契约：
- 默认（没有声明）按形状兜底：`video.reference2video → minimax-h3-ref2va` 六段式；
- 采纳 `gatesFromSkill='novel-video'` 后是 `minimax-h3-i2va` 三段式，正好匹配 storyboard 产物。
这就是为什么 Step 0 必须采纳门声明。

---

### 2.11 画布按钮路径

| 按钮 | 最终提示词 | 参考图 | 尺寸 | 与 skill 的差异 |
|---|---|---|---|---|
| 关键帧「生成 / 重抽」 | `cut.frame` + 可选 spaceHint | 角色图集视图 + 场景图 + 道具图 | 项目画幅 × 图片档位 | 与 `canvas_generate_keyframe` 同一实现 |
| 场景 / 道具「重出」 | `values[promptField]` + `\n\nAvoid: values[negativeField]` | 无（或已有 owner 产物） | plan 里硬编码 1344×768 / 1024×1024 | 不读项目画幅，UI tier 被忽略 |
| 片段「重渲」 | 节点旧的 `params.prompt` | 节点旧的 `recipe.ref_nodes` | 旧 recipe 的宽高 / length | 不读段卡当前 h3Prompt |
| 报告「导出」 | 用 `report.blocks` 重渲染 HTML | — | — | 与 skill 的 render 不是同一份 |
| 站位拖动 | 无提示词 | — | — | 字段级回写，有冲突基线 |

---

## 3. 字段级交接矩阵

| 下游 | 上游文件/字段 | 交接机制 | 实际用到的字段 |
|---|---|---|---|
| ② 角色 | `outline.characters` | `seed` | `id/name/tier/arc/role/from` |
| ② 角色 | 原文 | 模型阅读 | 外貌、性格、音色证据 |
| ②b 图集 | `cast.characters` | 模型手抄 intake + `sync-check` | `name/oneLiner/persona/image/voice` |
| ②b 图集 | `style.profile` | `restyle --from-style` | `render/person.skin/palette/neg.defect/neg.medium` |
| ③ 美术 | `outline.scenes/props` | `seed` | 场景 `id/name/primary/reusePlan`；道具 `id/name/function/beatIds` |
| ③ 美术 | `cast` | `validate --cast` | 角色名（禁人名检查） |
| ③ 美术 | `style.json` | `style-join.mjs` | 场景 `place.world/render/palette`；道具 `render/palette`；负面词 |
| ④ 剧本 | `outline.episodes/beats/scenes` | `seed` | 分集、爽点、场景、角色、道具 |
| ④ 剧本 | `art.scenes` | `validate --art` | `sceneId/lighting.state/props` |
| ⑤ 站位 | `script.scenes` | `seed` | `sceneId/lighting/characters/props/flow` |
| ⑤ 站位 | `art.scenes` | `seed/validate` | `name/space.items/image` |
| ⑤ 站位 | 场景图 | 模型看图 | `readFrom: picture` + `items[].box` |
| ⑥ 分镜 | `script` | `seed/validate --script` | 每场节拍、每拍秒数、说话人、台词 |
| ⑥ 分镜 | `art.scenes` | 模型阅读 + 报告 | `anchors/lighting/space`（frame 的散文来源） |
| ⑥ 分镜 | `cast` | 模型阅读 + `--cast` 禁人名 | 角色名与形象要点 |
| ⑥ 分镜 | `staging.blocking` | 模型手抄 | 每场第一段 `blocking` |
| ⑥b 关键帧 | `storyboard.cuts` | `keyframeRefSpecOf` | `characters/props/sceneIndex/size/frame` |
| ⑥b 关键帧 | 角色图集 | `resolveKeyframeRefs` | `values.views[front-full / face-front].file` |
| ⑥b 关键帧 | 场景/道具卡 | `resolveKeyframeRefs` | `values.image` |
| ⑦ 视频 | `storyboard` | `plan.mjs` | `segments[].cuts/h3Prompt` |
| ⑦ 视频 | 关键帧节点 | `refs` | `kf-<段号>-<切序>` |
| ⑦ 视频 | 项目设置 | `canvas_set_state` | `aspectRatio` / `video.tier` / `gates` |

---

## 4. 最终载荷速查

### 4.1 `image.text2image`（Qwen 默认）

```jsonc
{
  "prompt": "<英文或中文提示词>",
  "width": 1344,
  "height": 768,
  "seed": 42,
  "steps": 20
}
// graph: TextEncodeQwenImage21(prompt, negative_prompt: "") → KSampler(positive, negative, seed, steps)
//        EmptyLatentImage(width, height) → VAE → SaveImage
// negative_prompt 字段存在但恒为空字符串；插件没有注入它的参数
```

### 4.2 `image.image2image`（Qwen 默认）

```jsonc
{
  "prompt": "<提示词>",
  "refs": ["a.png", "b.png"],     // LoadImage → TextEncodeQwenImage21.images.image_N
  "width": 1344,
  "height": 768,
  "seed": 42
}
// graph: TextEncodeQwenImage21(prompt, negative_prompt: "", vae, image1..N) → KSampler
```

### 4.3 character-refs Qwen 适配器

```jsonc
{
  "positive": "<视图取景 + 身份层 + look.style + look.clean>",
  "negative": "<BASE_NEG + look.neg + 视图禁项>",
  "refs": ["anchor.png"],         // ≤3
  "size": "1056×1584（2:3）/ 1152×1440（4:5）/ 1328×1328（1:1）",
  "seed": 42
}
// graph: CLIPTextEncode(negative)
//        positive = CLIPTextEncode（无 refs）或 TextEncodeQwenImageEditPlus(prompt, image1..3)（有 refs）
//        → KSampler
```

### 4.4 `video.reference2video`（H3）

```jsonc
{
  "prompt": "<I2VA 三段式：对齐指令 + integrated_multimodal_description + soundscape + music>",
  "refs": ["kf0.png", "kf1.png"], // → ref_images.ref_image_0..N（清单 max=8）
  "width": 1344,
  "height": 768,
  "length": 192,                  // 5 + 17k，训练区间 124–362
  "seed": 42,
  "fps": 24
}
```

可选：`ref_audios`（≤3，2–15s）、`ref_videos`（≤3，2–15s）——提示词里要写 `<Audio N>` / `<Video N>` 声明。

### 4.5 `video.image2video`（H3 首末帧）

```jsonc
{
  "prompt": "<I2VA 三段式>",
  "first_frame": "frame0.png",    // LoadImage → ImageScale → MiniMaxH3ImageToVideo.first_frame
  "last_frame": "frame1.png",
  "length": 124
}
```

### 4.6 拼接 / 抽帧

- `video_concat`：**没有提示词**。`LoadVideo → GetVideoComponents → ImageBatch / AudioConcat 左折叠 → CreateVideo(images, fps, audio) → SaveVideo`。
- `extract_frame`：**没有提示词**。`LoadVideo → GetVideoComponents → ImageFromBatch(batch_index) → SaveImage`。
- `image.crop`：**没有提示词**，纯像素裁切。

---

## 5. 拼装规则与实测坑

1. **画风按主体分层，不要混。** 角色 = `render + person.skin + palette`；场景 = `place.world + render + palette`；道具 = `render + palette`。把皮肤词拼进场景，场景图会长出人；把世界词拼进角色，头像会糊上墙。
2. **`frame` 与 `h3Prompt` 的规矩相反。** `frame` 写角色名、中文、要姿态与朝向；`h3Prompt` 禁角色名、默认英文、不写画风。
3. **参考图锚点是站姿。** frame 只写「坐在」会出站姿；必须写「侧身坐、不要面向镜头、不要站着」。frame 已写姿态时，不要再追加 spaceHint。
4. **多参考 i2i 要选实现。** balanced 的 Qwen i2i 会丢角色/复制场景；quality 的 MiniMax-H3-Image i2i 才稳。插件现在会在参考 >1 且解析到 Qwen 时 warning。
5. **H3 契约要显式声明。** 不采纳 `gatesFromSkill` 时默认按 `ref2va` 六段式校验，storyboard 的三段式会被拒。
6. **画幅不是 storyboard.json 的私有字段。** 生成读项目 `settings.aspectRatio`；投影前必须 `canvas_set_state(aspectRatio=…)`。
7. **负面词不是所有入口都有。** 插件图片能力没有 negative 槽；`comfy_generate_image_request` 和画布 generate 路由会把 negative 并成 `\n\nAvoid: …`；character-refs 自己的适配器才有真正的 negative 编码节点。
8. **提示词不进 `build.inputs`。** 视频节点的硬输入只有关键帧媒体指纹；改 h3Prompt 不会让视频 stale（当前已知缺口）。
9. **plan 是快照。** 改了 JSON 必须重跑 `plan.mjs` 再 `canvas_apply`；否则 apply 的是旧值。
10. **画布按钮不是 skill 的同义词。** 关键帧已统一；片段重渲、场景/道具重出、报告导出仍有语义分叉。

---

## 6. 代码锚点

| 关注点 | 文件 | 函数/常量 |
|---|---|---|
| 系统提示词（只写工具契约，不写流程） | `lib/index.js` | `GUIDANCE` |
| 图片/视频/音频 manifest 注入 | `lib/manifest.js` | `buildGraphFromManifest` |
| 生成 job（prompt/宽高/帧数/seed/refs） | `lib/index.js` | `buildRenderGraph`、`runRender` |
| H3 提示词契约与形状兜底 | `lib/capability-contract.js` | `BUILTIN_PROMPT_CONTRACTS`、`resolvePromptContract`、`SHAPE_DEFAULT_CONTRACT` |
| 关键帧语义参考解析 | `lib/index.js` | `keyframeRefSpecOf`、`resolveKeyframeRefs`、`runKeyframeGenerate` |
| 空间布局句 | `lib/index.js` | `spacePromptHint` |
| 角色视图提示词 | `skills/character-refs/scripts/core.mjs` | `lookFromProjectStyle`、`buildPrompt` |
| 角色 Qwen 图 | `skills/character-refs/scripts/models.mjs` | `qwenWorkflow` |
| 画风样片 | `skills/novel-style/scripts/style-sample.mjs` | `samplePrompts` |
| 画风拼进美术 | `skills/novel-art/scripts/style-join.mjs` | `scenePrefixOf`、`joinStyle` |
| 分镜帧/H3 提示词规范 | `skills/novel-storyboard/references/h3-prompt.md`、`shot-writing.md`、`schema.md` | — |
| 分镜投影 | `skills/novel-storyboard/scripts/plan.mjs` | `buildPlan` |
| 视频 chunk 重写 | `skills/novel-video/scripts/plan.mjs` | `rewritePrompt`、`buildVideoPlan` |
| 画布按钮动作 | `studio/app.js`、`lib/index.js` | `runViewAction`、`/canvas/node/:id/cut-image`、`/generate` |

---

## 7. 一句话总结

模型层只负责写结构化 JSON，**没有任何插件代码把上游字段拼成 LLM 提示词**；生成层的拼装全部发生在 `plan.mjs` / `style-join.mjs` / `buildPrompt` / `buildRenderGraph` 里，最终落到 ComfyUI 的是四个标量（prompt、宽高、length、seed）加一组参考图。画风、角色、场景进入视频的路径不是文本，而是**关键帧参考图**。
