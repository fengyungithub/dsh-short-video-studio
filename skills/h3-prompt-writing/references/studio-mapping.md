# 插件产物 → H3 结构化 prompt 映射表（dsh-short-video-studio 适配层）

> 本文件是 `h3-prompt-writing` skill 的**插件适配层**（dsh-short-video-studio 自研），
> 把画布上的片型产物字段翻译为 H3 官方规范（`base-en.txt` / `ref-en.txt`）要求的结构化字段。
> 官方规范见同目录 `base-en.txt` / `ref-en.txt`（只读引用，勿改）。

## 0. 适用条件（条件启用）

本映射仅在以下条件**全部成立**时应用：

- 调用 `comfy_generate_video` / `comfy_render`，且解析后的工作流 id 前缀为 `minimax-h3-`（即 H3 系工作流，分档后形如 `minimax-h3-ref2v-quality` / `minimax-h3-i2v-fast-pika`——**判前缀，不判具体档位**，档位由 `tier` 解析）；
- 参考图 / 首末帧来自画布节点或资产 id。

其他工作流（Wan / LTX / CogVideoX / SDXL…）**跳过本映射**，由片型 skill 直接自由格式组装 prompt（模型无关）。

## 1. 参考绑定镜（video.reference2video）→ Ref2VA 六段式

输出顺序（见 `ref-en.txt`）：`subject_definitions` → `summary` → `retention_analysis` → `detailed_description` → `overall_soundscape` → `non_diegetic_music`。

| 插件产物 / prompt 元素 | H3 结构化去向 |
|---|---|
| 镜头表 `参考锚点.绑定`（角色卡 / 场景卡 id） | `subject_definitions` 中的 `<Subject N>`：从哪张参考图来 + 外观/环境特征。每个需要单独追踪的内容单元一条 |
| 镜头表 `参考锚点.固定地标 / 人物位置（机位视角） / 光位基线` | `subject_definitions`（环境/角色定义）+ `detailed_description` 各镜空间锚点描述；`retention_analysis` 标注 fully_preserved / partially_preserved / attribute_transfer / weak_reference |
| 镜头表 `镜头描述（每秒指令）` 四象限 | `detailed_description` 的 `[Shot N]` 分镜正文（景别、镜头运动、动作、空间位置、交接）。首个 `[Shot 1]` 无时间戳，后续用 `[Shot N] At MM:SS.mmm, ...` |
| 镜头表 `音频与对白轨.对白` | `detailed_description` 内说话人绑定 `(S1)/(S2)` + `<d>[语言] 台词</d>`。说话人 ID 按目标视频实际发声顺序分配、跨镜复用；`<Subject N> (Sx)` 说话时两者并用 |
| 镜头表 `音频与对白轨.口型` | `detailed_description` 显式写明「mouth-open: 说话人 / mouth-closed: 其余角色」；旁白用官方句式「says in an off-screen voiceover … while his lips remain completely closed」 |
| 镜头表 `音频与对白轨.音效` | `overall_soundscape`（环境音、物理音、非语言人声，1–4 句） |
| 项目简报 BGM 意图 / 情绪音乐 | `non_diegetic_music`（乐器、速度、节奏、动态；无则 `N/A`） |
| 镜头表 `音频与对白轨.BGM` + 项目 `bgmMode` | `bgmMode=in-model` → 逐镜写入 `non_diegetic_music`（本镜 in/out/乐器/速度/对白下压低）；`none` → `N/A`；`separate`（下一期）→ `N/A` |
| 镜头表 `字幕` 字段 | 对白进 `<d>`；**字幕在 `detailed_description` 的 `<d>` 对白附近以英文双引号 on-screen text 声明**（`a Chinese subtitle "字幕原文" is displayed centered at the bottom of the frame`），**不用末尾中文指令**（实测：六段式下末尾/内嵌中文指令均不烧录；英文 on-screen 声明 + quality 档正确烧录） |
| 镜头表 `参考锚点.背景人物` | `detailed_description`：`exactly N` + 坐/站 + 衣色 + 虚化；无则写 `none/empty`（**不要写 `completely empty` 后又写有人**，自相矛盾）。未单独实测 |
| 镜头表 `音频与对白轨.画面文案` | 与字幕同源同法的「画面内文案」写法：英文双引号 + `reading exactly "原文"` + 描边/对比 + 只给结束点；**与 `<d>` 字幕分开**，字幕选 `none` 时仍可单独声明 |
| 签名道具（**无道具卡时**） | `detailed_description`：`<材质> <平面形状> with <唯一识别特征>，not a bottle, not an orb, not a cylinder`。A/B 实测：同一 seed 下从「圆头指状玉条/小瓶」变成「带缺角的矩形玉牌」；极端形状可加 `as thin as a coin` / `held face-on`。**只对无生命道具用否定**；道具已建卡时**不要**用否定去改卡里的形状（会把卡内容掰弯） |

### 1.1 续接镜（r2v + `continuity_from`）的额外要求

续接镜**仍然是参考绑定镜**（同样六段式），但它的**开局约 1 秒是上一镜结尾的延续**（服务端 latent 已钉住上一镜最后约 22 帧画面 + 1 秒音频），因此：

- `summary` 里点明这是**同场景的连续镜头**（continuation of the previous shot），不要写成全新开场；
- `detailed_description` 的 `[Shot 1]` 起点必须与上一镜结尾的**运动方向、光位、姿态、音量**接得上（从上一镜的动势接着走），不要重新"建立"空间与光线；
- 本镜要有上一镜结尾没有的角色 / 道具 / 字幕登场时，登场安排在**第 1 秒之后**（前 1 秒仍是上一镜画面）；
- `subject_definitions` 照常从角色卡 / 场景卡写：**续接不继承身份**（换装、新角色登场都不影响续接资格，认人永远看参考卡）。

## 2. 首末帧串联镜 / 转场镜（video.image2video）→ I2VA / FL2VA 三段式

> **使用范围**：仅 `brand-promo-video-generator` 等仍使用 i2v 的片型需要本节；
> `story-short-generator` 的**正片镜一律 r2v**（连续镜头用 `continuity_from`，走 §1/§1.1 六段式）；**只有两处**走本节：**跨场景转场镜**（双端锚定：前一场景尾镜末帧 + 下一场景首镜首帧）与**锚点式重渲**（上游末帧 + 下游首帧）。

输出顺序（见 `base-en.txt`）：对齐指令（首行，独占一段）→ `integrated_multimodal_description` → `overall_soundscape` → `non_diegetic_music`。

| 情况 | 对齐指令模板 |
|---|---|
| 只有首帧（I2VA） | `For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.` |
| 首末帧都有（FL2VA） | `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot N) aligns with the S.SS-second mark of the target video.` |

- 首帧画面内容作为 `[Shot 1]` 的起点锚点，描述「先建立图中内容 → 动作推进 → 落点」；FL2VA 描述首末帧之间的连续运动路径，单镜为主。
- 转场镜：只写镜头运动与光线变化，**不写角色动作、不写对白**（对白语义已由片型 skill 的转场规则保证）。

## 3. 全格式通用规则

- 段落用英文书写；**对白 / 歌词 / 画面可见文字保留原语言**，对白放 `<d>[语言] …</d>` 内。
- 对白逐字保留（含标点），不翻译不改写；`<d>` 内只放语言标签与原文。
- 参考标签（`<Subject N>` / `<Picture N>` / `<Video N>` / `<Audio N>`）跨节保持一致，不重复定义。
- **r2v 里被参考的「内容」一律用 `<Subject N>`**；`<Picture N>` 只用于**引用来源图**（可以挂在 `<Subject N>` 的定义句中说明「来自 <Picture 1>」，见 ref-en §2），**不要**把 `<Picture N>` 当成被参考内容的标签。
- 景别、镜头运动（类型 + 幅度 + 速度）、口型纪律全部写进 `detailed_description` / `integrated_multimodal_description`，不留到字段外。
- **运镜子句的唯一来源是镜头表的 `CAM:` 行**（由 `camera-direction` 生成）：本 skill 只把它展开成**一句**英文运动句，放在 `[Shot N]` 的构图之后、动作之前，不另起运镜段落、不写第二个运动、不改写运动语义（运动类型 / 幅度 / 速度原样保留）。`CAM:` 缺失（项目关闭运镜或老项目）时按普通自由描述处理。
- 参考图硬规则：**角色卡按 STEP 0 只出一版**（`single` 或 `three`，不再强制两版、不再裁切派生）；`fast` 用 Pika 系实现（三视图亦可用，需抽帧自检），`balanced` / `quality` 单/三视图皆可。每镜显式传 `ref_variant`，版本缺失按现有卡回退。

### 3.1 提示词库（三档同文，共用 quality）

当前片型策略：先生成本镜的**完整 quality prompt**，再用 `canvas_write_prompt_bank` **逐字复制到 `fast` / `balanced` / `quality` 三段**。三档文本完全一致，换档只改变采样预算，不引入 prompt 差异。

- 三段都要满足 H3 结构要求（Ref2VA 六段式 / I2VA·FL2VA 三段式 + 对齐指令），不能因为是 fast 段就省字段。
- 不再为 fast / balanced 另写精简版；对白、字幕、口型纪律、关键动作三档完全一致。
- 升档 / 降档复用同一个 `prompt_node`；工具按 tier 取段，但三段同文，所以不会读到另一套镜头计划。
- 工具本身仍支持三段不同内容；如果以后要恢复按档位变体，只改 skill 策略和对应段即可。

## 4. 与片型 skill 的边界（项目级后缀）

以下内容**不属于**本 skill 的输出，由片型 skill 在 H3 结构之后拼接：

1. **风格锁后缀**（视觉风格关键词串，随片型/项目走）；
2. **字幕 / 画面内文案**：不再用旧式末尾中文指令，**写法全部归本 skill**（权威版：SKILL.md「字幕与画面内文案（唯一权威版）」）——H3 结构化路径内嵌正文对白处（英文双引号 on-screen text），自由格式路径紧随对白 / 文案句、同样四条写法。片型 skill **只引用该节**，不另立简化版、不定义档位 / 实现策略，只提供镜头表 `字幕` / `画面文案` 数据与逐镜自检门；
3. **负向意图**（一句，写在文末，如「不要分镜线稿、不要标签水印、不要真人写实」）。

## 5. 定稿规范与取证入口

**写法规范**（权威版见 SKILL.md「字幕与画面内文案（唯一权威版）」，本节只记要点、**不复述实测矩阵**）：

1. 字幕以英文双引号 on-screen text 声明，**内嵌在 H3 正文的对白处**（Ref2VA 的 `detailed_description` / I2VA·FL2VA 的 `integrated_multimodal_description`）；中文措辞指令（任何位置）不生效；
2. 四条限定词缺一不可：声明紧贴对白句 / `reading exactly "原文"` / 强调描边对比 / **只给结束点**（不给时间窗）；
3. 失败写法（已实测）：给起止时间窗（`from 1.0 seconds to 4.0 seconds`）、台词 1.0s 才起、负面时间约束、中文字幕指令；
4. 容量与排期：单块 ≤16 字（12–13 字逐字精确），≥18 字拆镜；字幕出镜窗按**台词长度**估（实测 2–3s 就消失，比声明的结束点短）；
5. **档位不是硬规则，且要读作「该档解析到的那个实现」**：字幕能力是实现级属性，判定权在逐镜自检门；默认 `quality`，换实现前先按下方入口取证；
6. 画面内文案（标牌 / UI / 品牌文案）与字幕**同源同法**；
7. 口型安全 / 角色一致 / 环境一致 / 音频轨道：六段式与旧格式同级，动作执行六段式略优 → 六段式可作为默认路径。

**取证入口**（实验事实与矩阵**不放在 skill 里**——实现随清单 / 权重增删替换而变，写进 skill 即成过时知识）：

- 实测矩阵（各实现对「对白联动字幕 / 画面内文案」的表现、PDD 字幕实验与边界）：`docs/h3-prompt-integration.md` §5.4；
- 画布实验节点：「A/B 实验结论」「PDD 字幕验证」「综合判断」；
- 在册实现与可用性：`comfy_list_workflows`。

## 6. 试镜 / 声线采样镜头（audition）

试镜镜头的唯一用途是**给用户听、然后抽音轨做 `voice:` 参考**，不是成片镜头。它的 H3 结构与正片镜同源（Ref2VA 六段式），但有三条**加严**：

1. **禁环境音与配乐**：`overall_soundscape: N/A` + `non_diegetic_music: N/A`，并在 `detailed_description` 正文写一句 "The recording is clean and dry: no room tone, no background noise, no music, no sound effects — only the voice."。原因：抽音轨时环境音/配乐会被一起抽进参考样本，污染音色条件。
2. **还没有参考音频**：试镜阶段不要写 `<Audio N>`、也不要传 `audio_ref_nodes`；参考音频是试镜的**产物**（`extract_audio` → `voice:` 资产），不是输入。
3. **单人、单句、口型可见**：一镜一说话人（`(S1)`），台词 8–14 字、中性语气、不要笑声/叹气/拟声词；画面用中性背景 + 中近景，口型清晰可见。语言与后续对白一致。

工具层会校验两者的一致性：传了参考音频却没写 `<Audio N>` 会警告「参考可能只被当环境音」；反过来写了 `<Audio N>` 却没传音频会警告「空绑定」。试镜镜属于**前者不适用**（本来就没有音频输入），所以不要为了消警告去写 `<Audio 1>`。
