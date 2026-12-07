# 更新日志

> 完整历史（按版本倒序）。README 只保留最近两个版本；更早版本见本文件。
> 历史条目中的实测数字是当次测量的原始记录，条件（冷/热、源片、目标）未统一时以 [`docs/benchmarks.md`](docs/benchmarks.md) 的口径表为准。

> 更早版本的完整变更见 [GitHub Releases](https://github.com/fengyungithub/dsh-short-video-studio/releases)（每次打 `v*` tag 自动生成）。

## 2.0.0-alpha.1 — 定位重置：从「自带短剧生产线」到「通用画布底座」

> 一句话：1.x 是「插件自带一条短剧生产线」；2.0 把生产线从插件里**摘出去**——插件只做**通用底座**（画布 + 能力注册表 + 门 + skill 契约），流程全部由可替换的 skill 提供。这一版因此**不是功能累加**，工具面、画布数据模型、项目配置、自带 skill 四层同时变，按 semver 只能走大版本。

**版本号口径**：本条说的是 **npm 包版本 `2.0.0-alpha.1`**。下文代码注释里出现的 `v1.21` / `v1.23` / `v1.26` 是**项目配置的契约口径**（迁移老项目时用得上的决策编号），与包版本是两条轴，不要混。

**发布通道**：`alpha` dist-tag。`latest` 在 2.0 转正前保持 `1.19.0`，1.x 线继续收 `1.19.x` hotfix；装法见 README「2.0 升级指引」。

**号段说明**：`2.0.0-alpha.1` 是 2.0 线的**首发号**。之前本地试打过 `alpha.2` / `alpha.3` 的 tag，但**从未推到远端、也从未发布到 npm**（`npm view dsh-short-video-studio versions` 里没有任何预发布版本），且那两个 tag 指向的提交里 `package.json` 还是 alpha.1——推上去只会重发同一号，已删除。CI 现在会在发布前校验 `tag == v<package.json version>`，避免 tag 名与实际发出的号再次脱节。

### 破坏面（升级前必读）

- **Agent 工具面**：28 → 35。新增 `canvas_put` / `canvas_apply` / `canvas_get` / `canvas_pull` / `canvas_graph` / `canvas_context` / `canvas_export_report` / `canvas_generate_keyframe` / `comfy_generate_image_request` / `check_shot_plan` / `video_refine`；下线 `canvas_write_node` / `canvas_group_nodes` / `canvas_reorder` / `canvas_write_prompt_bank`。
- **1.x 兼容别名**：前三个保留同名工具（参数映射到 `canvas_put` / `canvas_set_state` + 一次 warning，只保留一个 minor 版本）；`canvas_write_prompt_bank` **不转发**——它的语义已反转（提示词不再分档），硬转发会静默丢分段，改为返回定向报错 + `migrate-prompt-bank` 迁移指引。
- **画布数据模型**：新增 `lib/canvas-api.js` / `store.js` / `graph.js` / `projection.js` / `writeback.js` / `build.js` / `context.js`。`kind` 收敛为 `text` / `table` / `entity` / `image` / `video` / `audio` / `page`（`form` 降级为 `params.editor`，`report` 为 `page` 别名）；依赖边读时派生、失效现算，`project.json` 不存 edges。
- **项目配置**：`schemaVersion 3`。档位从「能力参数」变成「项目属性」——`image.tier` / `video.tier` 配一次，工具面不再接受 `tier`；新增 `gates` 门域与 `aspectRatio` 跨域画幅。旧平铺键仍兼容并给 warning。
- **自带 skill**：8 个全换成 10 个（`novel-outline` / `novel-characters` / `novel-style` / `novel-art` / `novel-script` / `novel-staging` / `novel-storyboard` / `novel-video` / `character-refs` / `skill-dryrun-debugger`）。旧 skill 目录按安装戳**孤儿回收**清掉；手改过的保留并提示。
- **能力下线（不是重构）**：`short-drama-series-writer` / `short-drama-series-production` 的系列圣经 / 集制作包 / 资产台账、`image-generate` / `video-generate` 的斜杠轻链路、`brand-promo-video-generator` 在 2.0 **无对应实现**，需要就留在 `1.19.x`。

### 升级兼容

- **读兼容**：`loadProject` 对老 `project.json` 容错（补 `approvals` / `askLedger`、`nodes` 非数组兜底）；`normalizeSettings` 把已删除的片型 `flow` 冻结成 inline 门声明，门集保持不变。
- **写兼容需手动迁移**：`scripts/migrate-canvas-v2.mjs`（`ref_nodes` → `build.inputs`、重复产物只标 deprecated）、`migrate-prompt-bank.mjs`（分档提示词库 → 产物节点 `params.prompt`，含 `--backfill-recipe` 补可重放配方）、`migrate-keyframes.mjs`（存量分镜图 → `kf-<段号>-<切序>` 节点与 `cuts[i].keyframeId`）。三者默认 dry-run，均不删节点、不删文件。步骤见 README「2.0 升级指引」。

### 发布链路

- CI 按版本号自动分流发布通道：`vX.Y.Z` → `latest`；`vX.Y.Z-<pre>` → `alpha`，GitHub Release 自动标 Pre-release。稳定版发布前会校验线上 `latest` 不高于待发版本，防止把 `latest` 往回指。
- 试运行引擎（`skill-dryrun`）改为**沙箱配置**：`DSH_SVS_CONFIG` 指向 `<out>/svs-config.json`（内容取场景的 `preset.config`，缺省 `{}`），不再读运行者本机的 `~/.dsh/dsh-short-video-studio.json`。此前 fixture 里「接 S01 的续接镜」依赖开发机配置钉过的链式实现：干净机器上默认档全是非链式实现（`docs/shot-chain-continuity.md` §67 的刻意设计），于是报「上一镜没有链式序号」并连带 5 条断言失败（CI 103/109）。两个 fixture 现在显式钉链式实现；场景 schema 补 `preset` 字段（此前 `preset.project` 一直在用却不在 schema 里）。

---

> 以下条目是 **2.0 开发期的逐项记录**（`review-skill` 分支，未单独发布），随 `2.0.0-alpha.1` 一并交付。它们叙述的是能力怎么长出来的，不是已发布版本的变更日志。

### Unreleased — 分镜帧写回缺口修复（取证 session-b0897a05）

> 一句话：分镜图「生成了但段卡看不到」不是写回坏了，是**出图没走 `canvas_generate_keyframe`**——`~/.dsh/skills` 里的 `novel-storyboard` 副本没同步（安装戳与内容哈希不符，被当「用户改过」跳过），模型只看到工具、没看到流程，于是用 `comfy_generate_image` 手工出了 4 张散图，段卡 `cuts[].picture` 一个都没写。

- **GUIDANCE / 工具描述**：新增关键帧契约——分镜段的关键帧只走 `canvas_generate_keyframe`，手工出的图只是独立 image 节点、不回写段卡指针；`canvas_generate_keyframe` 新增 `segment_id`（如 `E01-01`）入参，不必先查段卡 UUID。
- **`canvas_generate_keyframe` 返回值修复**：`segment_id` 路径下回查段卡用了未解析的 nodeId，`result.node` 变成 `undefined`，宿主按「value is not lossless JSON」把整次调用判错（图已生成、指针也已回写，但用户看到报错）；改用解析后的段卡 id 回查，并补 smoke 断言（含 JSON 往返）。同时把 `references` / `refSpec` / `synced` / `node` 的 `output.schema` 改成可空（`oneOf: [{type:'object'},{type:'null'}]`）——失败分支与调用方显式传 `refs` 时这几个字段本来就是 null，硬写 `object` 会被宿主判 `must be an object`；`smoke-tools` 的空参数失败分支校验纳入本工具。
- **引用解析（`lib/build.js`）**：修 `#字段[i]` 简写被前缀误吃（`#views[0]` 被解析成 `view:'s[0]'`，build.inputs 记 unresolved、依赖指纹静默丢失）；`#data.<path>` 规范化不再丢路径；data 槽指向媒体时按文件字节取指纹；引用头支持 entityId / plan key（`lib/graph.js` 派生边同步折算）。
- **报告内嵌图（`lib/report-inline.js`）**：画布 iframe 的报告 HTML 以 `inline=1` 伺服，服务端把相对 `src` 重写成 `/api/media?ref=…`（`stageReport` 记录原位置 `source` 供解析）；下载 / 打印仍走原文件，不污染导出物。
- **skill 分发**：`npm run skills:sync -- --force` 刷新 `~/.dsh/skills/novel-storyboard`，安装戳内容哈希与源一致；「出帧 → `canvas_generate_keyframe`」这条流程现在真的能到模型手里。
- **数据修复**：session-b0897a05 的 E01-01 两张手工图收编为 `kf-E01-01-0` / `kf-E01-01-1`（f1 的 3 次重抽进版本条），回写段卡 `cuts[].picture` + `keyframeId` 与 `storyboard.json`，散图标 auxiliary；`check-keyframes` 0 漂移。
- **测试**：`smoke-build-inputs` 补简写 / entityId / data 指纹用例；`smoke-keyframe-route` 补 `segment_id` 路径；新增 `smoke-report-inline`（纯函数 + 媒体路由 inline 分支）并入 `npm run smoke`。

### Unreleased — 项目级硬配置 v1.23（档位收归项目，能力面不再暴露 tier）

> 一句话：**档位不是能力的参数，是项目的属性**。项目配置一次定好 `image.tier` / `video.tier`（默认都是 `balanced`），之后所有生成 / 后处理 / 预检都读它；工具面不再有 `tier` / `mode` / `ref_variant` / `prompt_contract`。方案与拍板记录：[`docs/plans/project-config-convergence.md`](docs/plans/project-config-convergence.md)。

- **settings v3**：`{ schemaVersion:3, aspectRatio, image:{tier,canvas}, video:{tier,delivery,subtitles,promptContract}, gates }`；旧平铺键（`mode` / `imageTier` / `imageCanvas` / `delivery` / `subtitles` / `promptContract` / `storyboardMode`）读取时投影并删除，写入时仍兼容且给改名 warning。
- **唯一读入口**：新增 `generationProfileOf()` / `promptContractOf()` / `storyboardModeOf()`；`runRender`、三个后处理 runner、`check_shot_plan` 全部改读它们。
- **能力面收口**：9 个工具删除 `tier`；视频/渲染工具删除 `ref_variant` / `prompt_contract`；`canvas_set_state` 改为 `image:{…}` / `video:{…}`，删除 `characterCardVariant` / `maxSegmentSeconds`。旧调用传 `tier` 会被**忽略并 warning**（Phase B 的 schema 删除已同步完成）。
- **重放语义**：`recipe` 不再记 `tier` / `ref_variant` / `prompt_contract`；重放按当前项目配置解析，与节点上的产物戳不同时给 warning（产物 `params.tier` 只作诊断）。
- **分镜模式移进门域**：`storyboardMode` 不再写 `settings` 顶层，改存 `gates.storyboard`（skill 声明 + 用户手动覆盖）；4 处顺序/白模门与配置卡/面板改读 `storyboardModeOf()`；`gates.json` 新增可选 `storyboard:{mode}` 声明。
- **提示词契约**：项目声明优先，缺省按视频形状兜底（r2v → 六段式 / i2v → 三段式），不再一律 `free`；逐次覆盖删除。
- **门**：`video_concat` 新增 R15 混档（默认 deny，`allowMixed` 逃生）与 R16 交付路线未落实（默认 deny，`allowUnrefined` 逃生）；`image.canvas` 统一为非破坏（修正说明与 `BREAKING_FIELDS` 不一致）。
- **兼容**：`characterCardVariant` / `ref_variant` / `maxSegmentSeconds` 删除；`mode` 只在 HTTP / 直接 execute 层保留别名映射（schema 不再声明）。
- **插件 systemPrompt**：GUIDANCE 全面改为「项目档位」口径（工具签名、失败梯度、参考图规则、配置卡说明）。
- **测试**：新增 `scripts/smoke-config-convergence.mjs`（99 断言：v3 形状 / 迁移 / 嵌套合并 / 破坏性语义 / 工具 schema / 单一读入口 / gates.json storyboard）；更新 config-card / prompt-bank / skill-dryrun / capability-contract / blockout-gate / client-settings / panel / toolbar / tools 等既有断言；`npm run smoke` 全绿。

### Unreleased — 分镜帧独立成节点（C 方案：一切一 image 节点）

> 来源：本项目画布上 5 次真实抽卡只留下 2 张、2 张成了无人引用的孤儿、且段卡 `values.cuts` 与 `data.cuts` 长期分叉——因为「帧」只是 `cuts[i].picture` 一个路径字符串，没有版本、没有配方、生成完还要把节点删掉。方案见 [`docs/plans/storyboard-keyframe-shape-plan.md`](docs/plans/storyboard-keyframe-shape-plan.md)（2026-12-02 拍板：B1=C / B2=保留指针 / B3=24 版 / B4=全做）。

- **帧节点（`lib/canvas-media.js`）**：新增 `keyframeNodeId()`（`kf-<段号>-<切序>`，skill 侧可确定性计算、不依赖 uuid）、`ensureImageNode()`（按 id upsert，绝不建第二个）、`ensureGroupOrder()`（把分组插到指定位置）。
- **cut-image 端点重写**：改为「确保帧节点存在 → `comfy_generate_image(nodeId=…)` 追加版本」，因此每次抽卡都进 `params.versions[]`（24 版）+ `recipe`/`seed`，**不再删节点、不再删文件**；同时把 `cuts[i].picture` + `cuts[i].keyframeId` 写进画布 `data`、`values.cuts` 快照与 `storyboard.json`（只写语义字段，剔掉前端派生的 `index`/`start`）。尺寸不再写死 1344×768（走项目 `aspectRatio` + 档位默认面积）。
- **不静默降级**：参考图推导缺角色图/场景图/道具图时返回 `warnings`；没有任何参考时响应里显式标 `capability: image.text2image`。
- **video-plan 引用改节点 id（`skills/novel-video/scripts/plan.mjs`）**：chunk 新增 `refs: ["kf-E01-01-0", …]`（与插件的 id 规则逐字一致）与 `segments[].segmentEntityId`；`pictureRefs` 保留为导出/兼容字段。生成时 `ref_nodes: chunk.refs`，不再「把路径物化成节点」。
- **段卡帧角标**：`view/segment.js` 每切显示 `f<i>`（有帧）/ `f<i> · 待出帧`，`title` 提示帧节点 id；版本切换在 `⑥ 分镜图` 的帧节点卡上（studio 已有版本下拉）。
- **新增工具脚本**：`scripts/migrate-keyframes.mjs`（存量 picture → 帧节点，幂等，默认 dryRun）、`scripts/check-keyframes.mjs`（一致性门：`cut.picture === 节点.media`、`cut.keyframeId === 节点.id`）、`scripts/gc-canvas-media.mjs`（孤儿媒体回收，默认只读）。
- **测试**：新增 `scripts/smoke-keyframes.mjs`（7 组断言：id 规范两侧一致 / upsert 不重复 / 分组插入 / 迁移计划与冲突 / 迁移+一致性门 / 引用解析 / 孤儿识别），已并入 `npm run smoke`；`skills/novel-video/scripts/selftest.mjs` 补 `refs` 断言，并修好它一直指向不存在路径的样例（`demo/` 与 `tmp/demo/` 都认）。
- **本项目实跑**：`migrate-keyframes --apply` 在会话 `ada3f5ad` 上补出 `kf-E01-01-0` / `kf-E01-01-1` 两个帧节点与 `⑥ 分镜图` 分组，`check-keyframes` 0 漂移。

### Unreleased — EP01-S01 示例：台词与分镜重建

- 按「只重建 EP01-S01」的范围，改写该场 10 句台词（每句长度 ≤ 原句，保证切点/时长不变），并逐条同步到分镜 H3 提示词的 `<d>` 块（按旧句匹配替换，避免命中错片）；`④ 剧本` / `⑥ 分镜` 已重新投影。
- 校验：`novel-script` 全量通过（667.3s / 720s）；S01 25 拍被恰好一次连续认领；`h3-dialogue` 逐字门绿。EP01 仍余两条门（S04 整场无分镜、时长 78s/120s）——`EP01-S04` 不在本次范围。

### Unreleased — 空间一致性：H3 空间锁句（P2.2）

- **`spaceLine`（空间锁句）**：由场景卡 `space` 派生一句英文空间描述（`Spatial lock: the camera sits at the south end at eye height, looking north; … item side, depth …`），逐字插入 H3 提示词的 `integrated_multimodal_description` 之后（不动对齐行与 `[Shot k]` 切点）。
- **段卡只读 `spaceLine`** + **第 20 道软门 `space-lock`**：段上写了 `spaceLine` 就必须逐字出现在 H3 提示词里；`space:check` 把它纳入端到端报告。
- 示例 12 段全部写入；H3 结构 / 语言 / 台词三道硬门保持绿；顺带修正 S01 提示词里与 `space.plan` 矛盾的方位措辞（柳枝、草坡）。

### Unreleased — 空间一致性：生成注入 + 侧别校验 + 换版检测

- **关键帧生成注入 `space`（P2.1）**：`cut-image` 端点把场景卡的 `space` 投影成英文空间提示（`Seen from the south end at eye height, looking north. Layout: cracked-ice pebble path ahead, near; …`）拼进生成用提示词；节点记 `meta.spaceHint` / `meta.promptFrame`，作者写的 `cut.frame` 不被改写。
- **侧别投影校验（门 ②，软）**：`expectedActorSide(space, item, worldSide, yaw)`；`space-consistency` 会核对 `spaceRef.actors[].screenSide` 与「站位 + 场景卡 space + yaw」是否一致，不一致点名。
- **场景图换版检测（P0.6）**：`staging.locations[].sceneImageRev` 与 art `image.rev` 不一致 → `space:check` 提示「站位是按旧图认的」。
- **blocking 由 spaceRef 派生**：12 段改成「谁在画面左/中/右、近/中/远景、站/坐、朝哪、在哪个物品旁」；段级 blocking = 主视角下的人物关系，镜头级反打仍由 cuts 的 `composition/cameraPosition` 表达。
- 补 S02/S03 四个锚点的空间位置（不可站的不许站）；`smoke-keyframe-route` 37→40 项。

### Unreleased — 空间一致性：依赖边 + 分镜 spaceRef

- **`canvas_apply` 的 `depends_on` 支持 entityId**：解析顺序改为 稳定 entityId → plan key → 标题；plan 之间可以用业务 ID 串依赖。
- **三级依赖链**：`novel-staging` 的站位卡依赖其场景卡（按标题 `${id} ${name}`），`novel-storyboard` 的段卡依赖本场站位卡（按标题 `EP01-S1 站位`）——改场景空间/站位会让下级节点标 stale。本项目已形成 `③ S01 → ⑤ EP01-S1 站位 → ⑥ E01-01 分镜段`。
- **段卡新增只读 `spaceRef`**：`{sceneId, camera:{yaw}, actors:[{id, screenSide, depth, posture, facing, item}]}`，由站位 + 场景卡 `space` 推导（sceneId / 主视角 yaw / 段内所有人 + 相对主视角的画面侧与景深）；`novel-storyboard` 的 plan 会把它写进 `data` 并在段卡上只读展示。
- 示例数据：12 段全部补 `spaceRef`；S02–S04 的 22 条 `alt` 对齐到提示词原文。

### Unreleased — 空间一致性：通用工具与示例数据

- **`novel-art.mjs space-sentence <yaw>`**：打印 yaw 对应的固定视角句（`Seen from the south end at eye height, looking north.`）——任何项目都能直接拿到、贴进空景提示词。
- **`scripts/check-space-consistency.mjs`（`npm run space:check`）**：项目无关的端到端自检，一次跑完①美术 `space` 结构与视角句/大纲漏项、②站位 `enterAt` 与编项、③分镜首拍同框 vs 站位；只把「空间相关」的失败算硬错误（剧本节拍/时长等不属于本自检），软提示单列，退出码 0/1/2。
- **示例数据（宝钗扑蝶）重建**：S01 补「草坡」锚点并写进英文提示词（剧本/分镜用到、美术原来漏画）；4 个场景写 `space`（yaw 0 + 尺度参照 + items 取自该地点认图清单）；站位删掉编造的「短竹丛」，坠儿改站「冰裂纹卵石路」东侧并补 `enterAt=3`；③ 场景卡 / ⑤ 站位已重新投影到画布。

### Unreleased — 空间一致性（场景图 ↔ 站位 ↔ 分镜）P0

> 来源：两轮实测——站位/分镜/场景图三份空间描述互不校验。方案见 [`docs/plans/space-consistency-plan.md`](docs/plans/space-consistency-plan.md)。

- **场景卡新增 `space`（空间真相源）**：`camera.yaw`（0/90/180/270）+ `scaleRef` + `items[]`（俯视 `plan`，与站位同一套坐标）。`novel-art` 新增门 `space`：yaw 合法、items 与 anchors 同名、`plan` 合法、`alt` 英文名非空，且**空景提示词必须含由 yaw 派生的视角句**（`Seen from the south end at eye height, looking north.`）。缺 `space` 只提示不阻断（老项目兼容）。提供 `spaceViewPhrase()` / `spaceItemScreen()` 纯函数。
- **漏项软门 `space-terms`**：给 `--outline` 时扫描大纲里的空间名词（草坡/竹丛/石阶…），场景卡全篇没提就提示——本项目立刻报出「S01 大纲提到草坡，场景卡没有」。
- **站位新增 `enterAt`（第几拍进画面）**：seed 预填、形状门校验（正整数；开场不在的人不许写）；给 `--script` 时与剧本首次出现拍对账（`firstBeatOfScene`）。解决「后来才出场的人被排成开场就在」。
- **编项门 `space-items`**：站位里用到的物品名必须在场景卡 `space.items ∪ anchors` 里；按图认的（`readFrom: picture`）硬拦，按提示词推算的降级为软提示——本项目报出「短竹丛不在场景卡」。
- **分镜接入站位**：`--staging` 输入；新增第 19 道**软门 `space-consistency`**（本场首拍同框 == 站位开场在场且 `enterAt<=首拍`，点名缺谁/多谁）；`spaceRef` 结构校验；`worldSideToScreen(worldSide, yaw)` 作为唯一世界→画面换算函数（18 例单测）。
- 三份 skill 文档同步（`scene-pass.md` / `schema.md` / `SKILL.md`）；自测：art 166 / staging 171 / storyboard 409 全绿。

### Unreleased — 分镜帧的参考规则 + 段卡去图

> 承接上一条（分镜帧独立成 `image` 节点）。用户反馈两件事：段卡里不该再显示分镜图；分镜图该吃哪些参考（角色/场景/道具）要看得见、且生成时真的传给图像模型。

- **段卡不再显示图片**：`skills/novel-storyboard/view/segment.js` 只留一行状态 `f<i> · 已出帧 / 待出帧`（`title` 提示帧节点 id）；抽卡中的 spinner 遮罩改成状态文字。分镜图去新增的 `⑥ 分镜图` 分组看（版本/配方/重抽都在帧节点卡上）。
- **参考规则（语义优先）**：`keyframeRefSpecOf(cut, data)` 从分镜数据推出「该挂哪些资产」——`cut.characters` → 角色参考图集（**特写优先 `face-front`，其余 `front-full`，每人一张锚点**，避免参考过载）、段 `sceneIndex` → 场景卡 `values.image`（空景）、`cut.props` → 道具卡 `values.image`；`resolveKeyframeRefs()` 再按画布**当前**状态解析成文件。规则放在 `lib/canvas-media.js`，插件与迁移脚本共用同一套。
- **缺什么必须出声**：不再静默跳过缺图；`warnings` 里逐条写（`场景 S01 场景图未出，本帧没有场景参考`），没有任何参考时响应显式标 `capability: image.text2image`。
- **节点上看得见**：帧节点落 `meta.refSpec`（语义来源）与 `meta.references`（本次解析：角色名/视图/场景 id/道具 id + 文件；缺图项 `file: null`）。画布详情「生成参考（Recipe）」区新增一行 `参考来源：角色 薛宝钗（front-full）· 场景 S01 · 道具 P01`，缺图标 `⚠ 无图`；老帧节点没存过 `references` 时 `GET /refs` 按 `refSpec` 现场解析一次。
- **重抽按当前画布重新解析**：帧节点重抽（`POST /canvas/node/<id>/generate`）时，若 `meta.refSpec` 在且人没手改参考（`recipeDirty`），就用它重新解析 refs——场景图/道具图后来补上、角色卡换版，重抽会自动吃到。
- **指针同步**：帧节点是产物真相源，段卡 `cuts[i].picture` 只是指针；帧节点重抽后回写指针（画布 `data`/`values` 快照 + `storyboard.json`）。新增 `migrate-keyframes --sync-pointers` 修历史漂移——本项目实跑修了 2 条（帧节点已到 v2，指针还停在 v1）。
- 测试：`smoke-keyframe-route` 28 → **37 项**（三张参考齐全、特写取 `face-front`、缺场景图 warning、`references.scene.file=null`、补图后 `/generate` 重新解析、指针跟随新图）。

### Unreleased — 媒体引用方言 + 提示词归产物 + 抽卡配方/版本/参考区

> 来源：session `15ab2214…` 的实测事故——生成一个镜头花了 5 次工具调用（2 次调用不存在的 `canvas_add_media`、1 次把分镜帧包装成节点、1 次事后补 meta），且卡片上改提示词重生成会丢掉参考图/镜号/自检结论。方案见 [`docs/plans/storyboard-video-ref-node-plan.md`](docs/plans/storyboard-video-ref-node-plan.md)。

- **引用方言（`lib/refs.js`）**：`ref_nodes` / `first_frame_node` / `last_frame_node` / `audio_ref_nodes` / `ref_video_nodes` 现在接受画布节点 id、`节点id#字段`、`节点id#字段[i]`（mediaList）、`节点id#data.<路径>`（如 `#data.cuts.0.picture`）、entityId 写法、资产 id、以及**工作区文件路径**（`canvas/<sid>/x.png`、`frames/E01-01/f1.png`、绝对路径、`file:` 前缀）。裸文件名一律拒绝（同名文件会静默指错图）。解析失败带原因 + 候选。
- **引用溯源**：节点参数新增 `ref_files` / `ref_owners` / `ref_dialect`；`lib/graph.js` 增 `ref_owners` 边——文件引用也能反查 owner、进依赖图。
- **提示词归产物（D7）**：`persist_prompt` 默认 false，不再自动建「XX 提示词（分档）」文本节点；提示词就是媒体节点自己的 `params.prompt`。重渲免 prompt 时读节点自己的提示词（旧行为是读一个可能过期的文本节点）。`prompt_node` 通道保留（显式传才用）。新增 `scripts/migrate-prompt-bank.mjs`（`--apply` / `--backfill-recipe`）迁移存量。
- **抽卡配方（D8）**：生成时把完整输入存成 `params.recipe`；`POST /canvas/node/<id>/generate` 改为**按 recipe 重放**（旧实现只重放 prompt + 一个写错键名的 `refNodes`，等于每次重生成都丢参考图/形状/镜号）。老节点无 recipe 时用 `recipeFromNode` 回退推断。
- **版本与重渲合并（D9）**：每次抽卡进 `params.versions[]`（保留 24 条）+ `currentVersion`；同 nodeId 重渲改为**合并**（保留 `meta` / `dependsOn` / `shotId` / `character` / `cardVariant` / `pairedNodeId`），不再整体替换。
- **参考区与切版本（D10）**：新增 `GET/POST /canvas/node/<id>/refs`（槽位解析、label、失效引用红 chip、`<Picture N>` 对账提示；**槽位按节点类型裁剪**——图片节点只有 `ref_nodes`，首/末帧/参考视频/音频/续接只属于视频，历史脏槽位标 `notApplicable` 可删）、`POST /canvas/node/<id>/version`（切版本不重生成）、`POST /canvas/node/<id>/refs-upload`、`/media?ref=`；画布详情新增「生成参考（Recipe）」区（缩略图、删/加、形状禁用）+ 抽卡版本选择器，卡片墙新增 `🔗N` 角标。
- **`canvas_put` 允许只改元数据**：带 `nodeId`、不传 path 时沿用已有媒体（此前 `canvas_put({nodeId, meta})` 直接失败——会话里那次「补 segmentKey」的调用其实是红的，错误还被汇总文案吞了）；失败时逐条列出原因。
- 新增测试：`smoke-ref-dialect`（41）、`smoke-ref-integration`（28）、`smoke-ref-route`（29）、`smoke-migrate-prompt-bank`（17）；`smoke-prompt-bank` 按新语义改写；`preview-canvas` 增参考区/版本/角标断言（158）。
- **skill 同步改默认开启**：`skillSyncDecision()` 未设置时不再「开发态不同步」，改为**默认同步**（`DSH_SVS_SKILL_INSTALL=off` 仍最优先；`DSH_SVS_SKILL_SYNC=auto` 保留旧的按加载方式判定，`off` 彻底关闭）。手改过的副本仍只提示不覆盖；旧戳先备份到 `~/.dsh/skills/.backup/`。`smoke-skill-sync` 补「未设置 → apply() 默认装 skills」的端到端断言。
- **提示词/注册表对齐（D6）**：`canvas_add_media` 确认无效，从系统提示词 / README / USER-MANUAL / 设计文档里删除；顺带清掉提示词里其它已下线工具名（`canvas_write_node` / `canvas_group_nodes` / `canvas_reorder` / `canvas_write_prompt`），改为 `canvas_put` 写法。新增 `scripts/smoke-tool-registry.mjs`（24 项）：提示词里出现的工具名必须都在注册表里、已下线工具不得再出现。

### Unreleased — 画布写入契约：回写原子性与字段级冲突

- **`canvas_pull({apply:true})` 改两阶段提交**：先全量预检（读数据集 + 逐字段比对 `baseHash`），有任何冲突就**整批不写**；`applied` 只在写盘成功后累计，冲突项带上 `dataset`。修掉「一个字段冲突、另一个字段已落盘，却返回 ok:false（未写入）」的旧行为。
- **修正回写落点**：字段 `path` 是**相对 `source.path`** 的，回写必须落在该节点对应的数据对象上；旧实现直接写到数据根，会污染顶层键。
- **UI 字段冲突只强制选中的那一个**：`saveEdits` 不再对整批 `changes` 传 `force`；「采用 JSON」改为 force 写回现值以刷新服务端 `baseHash`，避免同一冲突反复出现。
- 新增 `scripts/smoke-canvas-pull-atomic.mjs`（10 项）：冲突整批不写 / `applied` 为空 / 冲突带 dataset / 冲突消失后两字段都写回。
- 新增 `docs/canvas-write-contract-review-and-plan.md`：画布写入契约审查结论、目标架构与 P0/P1/P2 整改计划。
- **整块 `data` 回写加基线 CAS**（分镜 `cuts`、站位 `places/extras/why`）：`canvas_apply` 投影时写 `node.params.viewBase`；`POST /canvas/node` 回写前比对，冲突返回 409 且**不保存 project**（避免画布已改、JSON 未写），写数据库失败显式 500 不再 `console.warn`。新增 `lib/canvas-writeback.js`（`viewBaseOf` / `viewConflicts`）与 `scripts/smoke-canvas-viewbase.mjs`（14 项，直接调 `handleApi`）。
- `_internals` 增加 `makeRoutes`，供路由层测试使用已知 token 调 `handleApi`。
- **`canvas_apply` 冲突时整批不写**：保存前检查冲突，有冲突直接返回（`created/updated` 归零，不 `saveProject`），修掉「返回 ok:false 说未写入、实际已写了一半」。新增 `scripts/smoke-canvas-apply-atomic.mjs`（9 项）。
- **渲染提交合并（并发保护）**：新增 `commitRenderProject`——`runRender` 结束时不直接写旧快照，而是比对磁盘：没变走快路径；变了以磁盘为基底，只覆盖本次拥有的节点（渲染节点 / 提示词节点 / 配对节点）并镜像批准失效，`settings.chainNext` 取较大值，其它并发改动保留。合并时回一条 warning。新增 `scripts/smoke-canvas-concurrent-commit.mjs`（12 项）。
- **长任务统一提交合并**：拼接 / 超分 / 重生成 / 补帧 / 抽音轨 / 裁切全部改走 `commitRenderProject`（`ownedIds = [nodeId]`，裁切额外带配对节点），不再整份覆盖并发编辑。
- **字段基线类型安全（hash v2）**：新增 `hashValueV2`（`'1'` ≠ `1`、`'true'` ≠ `true`）+ `baseMatches`（兼容 v1 旧基线，比较时按前缀选算法）。投影与回写写 v2；`mergePlanValues` 用 `legacyHash` 与老基线比较并保留旧格式，避免动到存量 `params.base`。新增 `scripts/smoke-canvas-hash-types.mjs`（20 项）。
- **稳定业务 ID（entityId）+ 数据身份断言（expectedId）**：plan 可声明 `entityId` 与 `source.expectedId/expectedIdField`；`canvas_apply` 认领顺序改为 entityId → key → 标题/分组 → 数据坐标，写前断言「这一格仍是那个对象」，不匹配即冲突且整批不写。novel-art / novel-characters 已声明。新增 `scripts/smoke-canvas-entity-id.mjs`（11 项）。
- 修复两个 skill 的过时自测断言（`record`→`entity`；站位改断言 `view.theme`），`novel-characters`（429 项）与 `novel-staging`（159 项）自测恢复全绿。
- **数据集重绑保护**：`canvas_apply` 发现同名数据集指向另一个文件时默认冲突、整批不写（`plan.dataset.rebind: true` 才允许），避免同会话换作品时旧节点串数据。新增 `scripts/smoke-canvas-dataset-rebind.mjs`（8 项）。
- **plan 支持媒体节点**：`buildNodeSpec` 认识 `image/video/audio`（`path`/`media`），`canvas_apply` 把媒体落地到 `canvas/<sid>/` 并写进节点；幂等比较带上 `node.media`，重投不再误判 updated。新增 `scripts/smoke-canvas-media-node.mjs`（8 项）。
- **生成到 owner（`attach_to`）**：`comfy_generate_image` 新增 `attach_to: { nodeId, field, item }`——生成结果直接写回卡片媒体字段，渲染节点标辅助产物（不显示为散图）；`nodeId` 指向 entity/text 等非媒体节点时直接拒绝，避免把整张卡替换成图片（毁卡）。novel-art / novel-characters 的 SKILL 已写明用法。新增 `scripts/smoke-canvas-attach-to.mjs`（16 项）。
- **参考图解析支持卡片字段 + 失败即报错**：`ref_nodes` 现在可以直接引用卡片媒体字段（`media` / `mediaList`，优先 `front-full`/`face-front`），也可写 `卡片id#字段`；解析不出来的参考不再静默跳过，而是抛 `ref-unresolved`（首帧/末帧同理）——避免 r2v 变成零参考生成却无提示。新增 `scripts/smoke-canvas-ref-resolve.mjs`（10 项）。
- **失效判定改用 `builtAt`**：`commitRenderProject` 给产物节点记录生成时刻，`graph.js` 用它代替下游 `createdAt` 比较——同 nodeId 重渲后不再永久 stale。新增 `scripts/smoke-canvas-stale-builtat.mjs`（6 项）。
- **孤儿报告 + dryRun 纯化**：`canvas_apply` 返回 `orphans`（本数据集里已不在本次 plan 中的节点，只报告不删除）；`canvas_put` 的 `dryRun` 只校验文件存在、不再提前拷贝媒体/报告。新增 `scripts/smoke-canvas-orphans-dryrun.mjs`（12 项）。
- **稳定业务 ID 铺满六个 skill**：outline / cast / art / script / staging / storyboard 的 plan 都声明 `entityId` 与 `source.expectedId`；场景类用「集号 + 地点 + 该集内第几次」，避开 sceneId 本身重复（同一取景地多场）。数组重排后节点 id 与内容不再互换。新增 `scripts/smoke-canvas-entity-id-rollout.mjs`（23 项）。
- **画布「生成」按钮与 agent 共用写回**：`POST /canvas/node/<id>/generate` 的 entity 分支改为传 `attach_to` 给生成工具，由 `attachMediaToOwner` 写回卡片；渲染节点标辅助产物而不是删除（可追溯、与 charrefs 一致）。新增 `scripts/smoke-canvas-generate-route.mjs`（8 项）。
- 画布写入契约整改第一批（T1–T12）全部落地并有回归；`npm run smoke` 全量通过。整改计划与 T13 决策点见 `docs/canvas-write-contract-review-and-plan.md`。
- **T13 拍板落地（认产物 + 契约门 + 审计）**：`attach_to` 写回时创建/更新隐藏**产物记录**（`media-<card>-<field>`，image + auxiliary + assetKind + owner），重出即作废该记录批准；`canvas_approve(target='assets', nodeIds=[卡片])` 自动展开为记录；`unapprovedCards` 把有未批准产物的卡片计为待批准。UI 生成写 `project.audit` 的 `ui-generate`（op / tier / targetField），可与 agent 调用区分。新增 `scripts/smoke-canvas-owner-approval.mjs`（18 项）。
- 新增真浏览器走查 `scripts/preview-writeback-flows.mjs`（8 项）：字段冲突只强制选中字段、卡片「抽卡」后缩略图显示生成结果。运行需要本地 `puppeteer-core`（不在项目依赖里）。

### Unreleased — 角色参考图集「一产物一 owner」写回（默认不留散图）

- `comfy_generate_image_request` **默认不在画布上留可见卡**：owner 按请求 id 的 `<角色>` 自动解析（`charrefs:<角色>` / 「<角色> 参考图集」，也可显式 `target_node_id` / `field`），图写进该节点 `values[field]`，本次渲染节点标辅助产物（不上画布）。**找不到 owner 也不建散图**：只返回文件并给 warning（先 `plan --allow-empty` 建图集）。
- 新增 `standalone: true`：只有明确要「临时单张图、不进图集」时才建独立可见 image 卡。
- 同一条 render 现在回传并显示 `implementation` / `tier` 与 `warnings`（`negative-merged` 不再隐身）。
- 新增 `lib/canvas-media.js`：`pickMediaField` / `writeMediaIntoNode`（按 `view/key/id/slot` 原地更新 mediaList 项、同步 `views.length` 派生）/ `markWritebackSource`。
- character-refs：`plan.mjs` 支持 `--allow-empty`（先建空图集）；SKILL.md / canvas.json 写明「每角色 1 个图集节点、出图自动写回、不建散卡、收尾断言节点数 == 角色数」。
- `scripts/smoke-canvas-charrefs.mjs` 补 15 项：空图集、默认仍拦空视图、mediaList 原地更新/追加、派生同步、工具参数与描述。
- 真机 e2e（本机 ComfyUI · fast 档）：空图集 → 出图自动写回 → `canvas_list_nodes` 只剩图集节点（`hiddenAux=1`）→ `standalone` 才出可见卡。

### Unreleased — cut 抽卡引用/加载/放大

- cut-image 自动解析：cut.characters→outline 姓名→参考图集 anchor、sceneIndex→场景图、props→道具图，并附开场走位。
- cut 抽卡加遮罩 loading、禁用按钮；完成后恢复。
- 新生成/已有的 cut 图都支持点击放大。
- v50。

### Unreleased — 分镜段 A 方案首版

- `novel-storyboard/segment` 主题：时间轴 + cut 横卡 + 分镜图占位 + cut 抽卡。
- segment 是 entity；cuts 留在 data，不拆节点。
- cut 抽卡走 `/canvas/node/<id>/cut-image`，写回 `cuts[i].picture` + storyboard.json。
- 编辑态支持改 frame/shot/imagePrompt 和 H3/走位/环境声/音乐。
- 列表/详情切到主题视图。
- v49。

### Unreleased — 分镜段上限默认 10s + 画布设置

- novel-storyboard DEFAULT_PARAMS.maxSegmentSeconds 15 → 10。
- 画布项目配置新增 `maxSegmentSeconds`（数字，1–60，默认 10），参与配置卡/设置面板/breaking 失效。
- 示例《渡口》显式保留 `params.maxSegmentSeconds=15` 作为旧 fixture。
- 更新 schema/SKILL/selftest；preview 配置面板字段 8→9。
- UI 资源 v51。

### Unreleased — novel-video V0/V1

- 新增 `skills/novel-video`：storyboard → video-plan.json。
- 按 cut 边界拆 H3 chunk；fast 303 / balanced-quality 277 帧上限。
- 重写每个 chunk 的 H3 prompt：Shot 重编号、Picture 重映射、时间戳归零。
- 产出 segmentKey / planId / pictureRefs / length，供 V2 生成使用。
- selftest 覆盖 E01-01 243+124 拆段。
- V2–V6（生成/自检/拼接/主题/迁移）待接。

### Unreleased — 修复主题清单路由 404

- `GET /api/canvas/theme` 之前误写成 `action === '/theme'`，客户端请求 `/canvas/theme` 一直 404。
- 修正为 `/canvas/theme`；主题 loader 才能拿到 manifest。
- v48。

### Unreleased — 主题节点恢复 record 编辑/保存工具栏

- 主题节点统一底部「编辑 / 保存 / 取消」，与普通 entity 一致。
- theme 接收 `ctx.editing`；站位默认只读，编辑后才显示拖动/托盘/文本框。
- 修复编辑态组件不出现的问题。
- v47。

### Unreleased — P7 回归与清理

- 删除未引用的 `appendCharacterCard` 死代码。
- 全量回归：smoke 182、preview 150 全绿。
- 真实 DSH 会话 e2e 待重启后补跑。
- UI 资源 v46。

### Unreleased — P5/P6：删除 stage/character kind，收敛 7 种基础类型

- `PUT_KINDS` 只剩 text/table/image/video/audio/page/entity。
- canvas-plan / validatePutNode 删除 stage/character 复合分支。
- 前端移除 character 专用分支；当前无 character 节点。
- 文档去掉 stage/character kind 表项。
- P7 回归：npm run smoke 182 项、preview 150 项通过。
- UI 资源 v45。

### Unreleased — P4 staging 迁移到 skill theme

- `novel-staging/theme.json` + `view/stage.js` + `view/stage.css`：拖动/点选/托盘/文本全部归 skill。
- plan 输出 `view.theme=novel-staging/stage`，默认 template 只保留 why 字段。
- 插件删除 `appendStageCard`、stage section、stage CSS；改为通用 view.writeback。
- 画布 9 张站位卡已切到主题视图。
- v44；npm run smoke 全绿。

### Unreleased — P3 theme 基础设施

- view 描述持久化（canvas-plan / canvas_apply）。
- 新增 `GET /canvas/theme?id=skill/theme` 主题清单路由。
- 新增 `/skill-theme/<skill>/<file>` 静态资源路由（仅 css/js/json，限制在 skill 目录）。
- 前端 theme loader：manifest → CSS → dynamic import → mount(ctx)；失败回退默认 entity 模板。
- 尚未迁移 staging 主题（P4）。
- UI 资源 v43。

### Unreleased — record→entity P1 + P2 默认模板注册表

- P1：`record` 机械改名为 `entity`；`form` 旧 kind 别名彻底删除，仅保留 `params.editor='form'`。
- P2：前端新增 `DEFAULT_TEMPLATES` 与 `nodeTemplateOf/nodeCardOf`；显式 params > kind 默认 > 通用 fallback。
- 当前默认值为 null，视觉/交互零变化，为 P3 theme 覆盖做准备。
- 当前画布 37 个结构化节点已迁移为 entity。
- UI 资源 v42。

### Unreleased — 锚点生成后立即上画布

- 不等 confirm：锚点一出来就 plan/apply，画布显示待确认版本。
- 确认只控制派生图生成，不阻止节点投影。
- 陆行远 v1 已按此规则投到画布（1 视图、待确认）。

### Unreleased — 参考图集详情改为图在上、文字在下

- template.sections 顺序改为：gallery（4 列）→ layers 字段 → 版本记录。
- 首屏先看图，设定描述和版本历史下移，突出图像。
- 只改 skill 模板，不改插件渲染器。

### Unreleased — 版本选择 + 编辑此图（第 3/4 步）

- `character-refs select <asset> <view> <version>`：把旧版本设为 current。
- plan 每张图增加「选版本」「编辑此图」；都走 `run.type='skill'` 直出。
- 后端 action 支持：`select`（重投影）、`edit`（i2i：当前图为参考 + 修改意见 → 新版本）。
- UI 画廊渲染器支持 skill 动作；输入支持 textarea（修改意见）。
- UI 资源 v35。

### Unreleased — layers 改动后版本记录标「待重出」（第 2 步）

- plan 的 catalog 用 `staleReasons` 计算真实过期，输出 `stale` / `staleText`。
- 字段保存后若改变了 character-refs layers，先把 catalog 标「待重出」；无改动不标。
- 下次 plan/apply 用真实 stale 刷新。
- 只改 skill/plan 与字段路由，不改卡片布局。

### Unreleased — 去掉站位「还原」按钮

- 站位卡只保留自动保存状态，不再提供还原按钮。
- UI 资源 v41。

### Unreleased — 站位托盘拖入/拖出，去掉缩放

- 删除 − / + / 缩放复位；平面图固定填满宽度。
- 场外 chip 可拖进平面移入（也保留点击移入）；场内 token 拖到托盘即移出。
- 参考 staging-report 的 drag/lifted/tray 逻辑。
- UI 资源 v40。

### Unreleased — 站位卡回归 record 编辑/保存

- `why` 改为可编辑字段，record 自带「编辑 / 保存」出现。
- 去掉重复的自定义「保存」；保留自动保存与「还原」。
- 拖动/坐站/朝向仍自动回写 staging.json。
- UI 资源 v39。

### Unreleased — 站位卡保存/还原 + staging.json 回写

- record+layout=stage 的拖动/坐站/朝向也回写 staging.json（之前只认 kind=stage）。
- 站位卡增加「保存」「还原」和保存状态；缩放复位改名「缩放复位」。
- 手工编辑下方站位文本：change 自动保存，也可点「保存」强制同步。
- UI 资源 v38。

### Unreleased — 站位拖动后下方文字联动

- 拖动/移出后本地更新 places、重画平面图、刷新 textarea（参考 staging-report 的 drawScene）。
- 不再只发 API + load 导致详情文本停在旧值。
- UI 资源 v37。

### Unreleased — 站位卡拖动修复

- pointerdown 重建 token 后重新取节点，避免 dragEl 指向已脱离 DOM 的旧 token。
- 加 pointer capture；pointermove/up 改挂在 document 上。
- 详情里限制平面图高度，底部 token 不再被动作栏挡住。
- UI 资源 v36。

### Unreleased — 参考图集单图抽卡直出（第 1 步）

- plan 的 reroll action 改为 `run.type='skill'`（character-refs / reroll）。
- 新增 `POST /canvas/node/<id>/action`：gen --model plugin → request tool → record → plan/apply。
- UI 每张图「抽卡」直接调后端，不再弹 seed 后交给 Agent；seed 可选。
- 实测胡二爷 face-front：v1 → v2，catalog 更新。
- v34。

### Unreleased — 抽卡完成后关闭详情，避免按钮停留在「抽卡中…」

- `load()` 只重绘画布，不重绘已打开的详情；成功后先关闭详情再 reload。
- 失败仍保留详情并恢复按钮文案。
- UI 资源 v33。

### Unreleased — 抽卡后 reload 自动重试

- `/canvas` 瞬时失败时自动重试 3 次（350ms 间隔），不再直接显示「加载失败」。
- 手动刷新仍可用作兜底。
- UI 资源 v32。

### Unreleased — 抽卡 loading 与回写反馈

- 点「抽卡」后：目标 media 区域显示遮罩 + 转圈「抽卡中…」。
- 详情内其它按钮/操作暂时禁用，完成后 reload；失败恢复并提示。
- 成功后后端写回 `generate.targetField`（record）或节点 media。
- UI 资源 v31。

### Unreleased — 列表卡由 skill 的 card 模板决定

- 场景卡/道具卡/角色设定卡声明 `card: {type:'mediaCover', field:'image'|'sheet'}`。
- 有媒体显示封面，没有媒体回退文字缩略；插件不再按 kind 猜。
- `mediaCover` 支持单个 media 路径（不只是 mediaList）。
- UI 资源 v30。

### Unreleased — 媒体默认置顶且可点击放大

- record 没有模板时，`media`/`mediaList` 字段自动排到最前；场景卡/道具卡的图在详情顶部。
- `formMediaElement` 图片点击开灯箱；视频加放大按钮；背景/✕/Esc 关闭。
- UI 资源 v29。

### Unreleased — record 卡支持生成/重生成媒体

- plan 可声明 `generate`：promptField → targetField（media）。
- 场景卡/道具卡加 `image` media 字段和生成按钮；角色设定卡加「生成/重生成设定图」。
- 后端 `/canvas/node/<id>/generate` 支持 record：生成后写回 media 字段，删临时 image 节点，不替换 record。
- `canvas_apply` 重投时保留 plan 未提供、但画布已生成的 record media。
- UI 资源 v28。

### Unreleased — 角色产物命名与分组统一

- 固定命名：设定图（image.sheet）/ 参考图集（character-refs）/ 形象图（image.prompt）。
- 画布分组 `② 角色图` 改为 `② 角色参考图集`；沈知微、陆行远节点已重投。
- 文档补命名规则，避免再把版面图当参考图。

### Unreleased — 角色设定图真正内嵌

- 原因：`image.sheet` 只是提示词；plan 只有在 `images/<slug>-sheet.png` 存在时才填 `sheet` media，之前一张都没生成。
- 用 `comfy_generate_image_request` 生成沈知微设定图，落 `demo/渡口/images/沈知微-sheet.png`；cast plan 自动内嵌。
- 角色设定卡模板改为：设定图 → 文字字段 → 只读字段；图在上。
- 修复 plan 校验把 media values（`sheet`）误判为「values 与可编辑字段不一致」。
- 其余三人还没有 `images/<slug>-sheet.png`，所以仍无设定图。
- `novel-characters` 自测 / `npm run smoke` 全绿。

### Unreleased — character-refs 默认走插件能力，不再依赖 config.local.json

- `DEFAULT_CONFIG.anchorModel/deriveModel = "plugin"`、`confirmAnchor = true`；无配置文件也配置完整。
- `gen` 在 plugin 模式下只写 `_requests/*.json`，由插件能力出图。
- 新增 `comfy_generate_image_request`：消费请求 JSON，支持 `ref_files` 工作区参考图、精确 width/height、seed；负面词并入 prompt 并 warning。
- 画布重出指令改为 `gen --model plugin` → request tool → `record` → plan/apply。
- `config --show` 明确提示「内置默认，无需 config.local.json」。
- `character-refs` 自测 234 项。

### Unreleased — 版本记录去重

- 版本目录不再重复「当前 vN」（图上 caption 已有）和派生图「未确认」（没有这个门）。
- 改为「版本记录」：每行只显示版本历史；锚点行追加「｜锚点已确认 / 待确认」。
- 数据里仍保留 current / confirmedText，供其他调用，不展示。
- smoke-canvas-charrefs 23 项。

### Unreleased — 派生图不再显示「未确认」

- `confirm` 只对锚点 front-full 有意义；派生图没有确认门。
- catalog 状态改为：锚点「已确认 / 待确认」，派生图「已生成」。
- 不新增派生图确认按钮；避免制造不存在的状态。
- `smoke-canvas-charrefs` 23 项。

### Unreleased — 列表卡显示也由 skill 模板规定

- plan 节点新增 `card`（`mediaCover`）：选封面图、副标题、角标条件。
- 插件 `nodeThumb` 通用渲染 mediaCover；参考图集列表用正面全身锚点做封面，显示「4 视图 · 正面全身（锚点）v3」，待确认时出角标。
- 详情 `template.sections` 支持 fields / gallery；参考图集 5 个 layers + 4 列画廊 + 版本目录。
- 封面改为 object-fit: contain，避免竖图被裁成黑边。
- UI 资源 v27；smoke-canvas-charrefs 21 项。

### Unreleased — 参考图集动作改为 plan 声明，插件通用渲染

- skill 的 plan 在 `views` 字段声明 `actions`（reroll-anchor / reroll-view / confirm-anchor），含 `when`、`inputs`、`run.type=agent` 与 prompt 模板。
- 插件删除 `assetType === 'character-refs'` 特判和写死的 `front-full` 逻辑，改为通用 `appendMediaGallery`：按 `when` 过滤、按 inputs 弹窗、只做模板插值交给 Agent。
- 其他 skill 的图集只要声明 `mediaList.actions` 即可复用；未知 action type 不渲染。
- `canvas-plan` 保留字段 `actions`；smoke-canvas-charrefs 19 项。
- UI 资源 v26。

### Unreleased — 重出后立即回画布

- 参考图「重出锚点」「重出这张」的 Agent 指令改为：出图后立即 plan + canvas_apply。
- 锚点重出回画布时显示新版本待确认，但不自动 confirm；派生视图直接切到新版本。
- 修复「asset.json 已出 v3、画布还显示 v2」的投影滞后。
- UI 资源 v25。

### Unreleased — 参考图点击放大

- 参考图集里的图片可点击开灯箱；点背景 / ✕ / Esc 关闭。
- 缩略图 cursor 改为 zoom-in，键盘 Enter/Space 也能打开。
- UI 资源 v24。

### Unreleased — 参考图集操作移到每张图上

- 移除详情底部的 `重出锚点` / `重建`。
- 每张参考图下方直接给按钮：正面 = `重出锚点`，其余 = `重出这张`；锚点未确认时正面额外显示 `确认锚点`。
- 底部只保留 `编辑` / `AI 修改` / 分组 / ↑↓ / 删除。
- UI 资源 v23。

### Unreleased — 参考图集 UI：重出锚点 / 确认锚点

- 参考图集底部新增 `重出锚点`：弹窗可选 seed，交给 Agent 跑 character-refs `gen front-full`；先看图，不自动确认。
- 锚点未确认时显示 `确认锚点`：交给 Agent 跑 `confirm` 并重出派生图。
- 保留 `重建`（只补过期/缺失）与 `编辑`（layers 回写）。
- UI 资源 v22。

### Unreleased — 角色设定内嵌设定图；参考图集可编辑/重建

- cast 卡改名 **角色设定**（标题/分组/报告），不再叫「角色卡」。
- 角色设定卡增加 `image.sheet` 提示词 + `sheet` media 槽位：同目录 `images/<slug>-sheet.png` 存在时自动内嵌；prompt 与 media 同卡。
- 参考图集 plan 增加 `source: layers`：face/hair/build/skin/backCue 可在画布编辑并写回 `asset.json`；views/catalog 仍只读。
- 参考图集新增「重建」动作：交给 AI 跑 character-refs（check → gen → 重跑 plan），不把参考图集并进角色设定。
- `canvas_apply` 不再写入 undefined values，修复带空 media 槽位的 plan 重投被误判为 updated。
- UI 资源 v21。

### Unreleased — 只读 record 不挂编辑/AI 修改

- 参考图集这类 record 全是 mediaList/list/derived，没有可编辑字段：不再显示「编辑」，也不显示「AI 修改」。
- 仍保留删除/分组/↑↓ 等通用动作；asset.json 仍是脚本真相源。
- UI 资源 v20；preview-canvas 保持 156 项。

### Unreleased — 详情移除底部「关闭」，动作栏继续悬浮

- 详情底部只保留模式栏和动作栏；关闭统一用右上角 X / Esc，避免重复入口。
- 动作栏允许换行，避免窄窗口下「入库」等按钮被挤出可视区。
- 入库仍只对 image / video / audio / text / table 显示（EP01 梗概是 record，本来就不入库）；record / page 不提供。
- UI 资源 v19；`preview-canvas --assert` 156 项。

### Unreleased — 「重做」改为「AI 修改」

- 按钮语义：先收修改意见，再交给 AI；不再用一句空泛的「重做」。
- 弹窗：`让 AI 修改「节点」/「提示词」` + 意见 textarea + 取消 / 交给 AI；Cmd/Ctrl+Enter 提交。
- 显示范围：text / record / table / stage / character / image / video；page 不显示；audio 暂不显示。
- image/video 的 AI 修改只改提示词，不自动重生成；改完再点「重生成」。
- `preview-canvas` 153 项（含 AI 修改对话框）；UI 资源 v18。

### Unreleased — 详情按钮移入底部悬浮栏

- 节点详情里，模式栏（编辑/保存/取消）与动作栏（生成/重做/入库/分组/↑↓/删除）整体移到弹窗底部，与「关闭」同一固定区域；内容区独立滚动，按钮始终可见。
- 卡片墙不渲染动作；详情的按钮由 `syncDetailActions` 在每次模式切换后重新挂载。
- UI 资源 v17；`preview-canvas --assert` 150 项（含“动作在 footer、不在节点内”断言）。

### Unreleased — 删除统一为软删除，回收站取代「作废」区

- 动作栏只保留一个「删除」：普通节点点删除 → **软删除**（`params.deprecated`），移入**回收站**，可点「恢复」回主线。
- 回收站里的节点再点「删除」才二次确认彻底删除；硬删除仍不可恢复。
- 原「作废 / 否定（可还原）」lane 改名「回收站（可恢复）」；状态角标、顶栏计数、提示文案同步。
- 删除按钮仍是最右 danger；作废按钮和 `btn-warn` 动作退出动作栏。
- UI 资源 v16；`preview-canvas` 增加「只有一个删除、没有作废」断言。

### Unreleased — 节点动作栏按统一规范落地

- 固定顺序：生成/重生成 → 替换图片 → 重做 → 入库 → 作废 → 分组 → ↑↓ → 删除。
- image 的「编辑」改名「替换图片」，不再和顶部编辑态重名；生成/重生成保持唯一 primary。
- text/table 改为顶部模式栏「预览 → 编辑 → 保存/取消」，底部不再有第二个「编辑」。
- page / stage / character 补通用动作栏；page 提供下载。
- 作废用 `btn-warn`、删除用 `btn-danger` 且永远最右；↑↓ 改 icon-only 并带 `aria-label`。
- UI 资源 v15；`preview-canvas --assert` 146 项（含文本模式栏 / 替换图片 / stage/character 动作栏）。

### Unreleased — record 卡默认预览，编辑/保存显式化

- 打开记录卡是**预览态**：文字/图片/列表/派生值只读展示，不再直接铺输入框。
- 点「编辑」进入编辑态，可同时改多个字段；「保存」一次批量提交 `/fields`（只带改动字段），「取消」丢弃草稿。
- 保存后回到预览态；409 冲突仍按字段弹出 base/canvas/json 三方选择，选「用画布值覆盖」会整批重试。
- 资源版本 `v14` 强制加载新 UI；`preview-canvas --assert` 扩到 140 项（预览无输入框 / 编辑出现控件 / 保存回预览 / 只发一次批量请求）。

### Unreleased — 画布附件落地：record 的 media/mediaList 自动拷进 canvas/<sid>/

**问题**：character-refs 的参考图集节点只有文字、没有图——因为 `asset.json` 的图在 `demo/<项目>/...`，而画布媒体路由只伺服 `canvas/<sid>/`，`<img>` 拿到 403。

**修法**：`canvas_apply` 投影 `media` / `mediaList` 字段时，把源文件拷贝进 `canvas/<sid>/`（稳定命名），并把节点 `values` 改写成画布可伺服路径；`asset.json` 仍保留原路径作为真相源。character-refs plan 重投后，4 个视图从 403 变为可显示。

**测试**：`smoke-canvas-charrefs` 增加「values.views 指向 canvas/<sid>/ 且文件存在」断言（15 项）。

### Unreleased — character-refs 参考图集节点（两个节点模型落地）

**背景**：角色卡（cast 文字设定）和参考图集（asset.json + 多视图/版本）是两个 skill 的两份产物，不应合并。

- 新增 `skills/character-refs/scripts/plan.mjs`：每份 `asset.json` → **一个 `record` 参考图集节点**（`layout:"gallery"`、无 JSON source、`mediaList` 当前版本 + `catalog` 版本目录）。
- 新增 `canvas.json`：声明 `② 角色图` 分组、plan 块、与 cast 卡按 `meta.character` 关联（不合并）。
- SKILL.md Step 5 后加画布步骤：`plan.mjs → canvas_apply`；重出/升档后重跑 plan，同一 key 原地更新。
- 插件支持 `record` 的「无 source + mediaList/list/derived 字段」：附件字段不再要求 JSON path。
- 删除画布上 4 个临时 image「定妆图」节点；渡口尚未跑 character-refs，故暂无参考图集节点。
- 新增 `smoke-canvas-charrefs`（14）：1 节点 / mediaList 当前版本 / catalog 版本 / 幂等 / 加版原地更新。

### Unreleased — 节点类型收敛：`form` 退为编辑态，新增 `record`

**设计修正**：`form` 是节点的编辑态，不是节点类型。`kind` 现在只回答「节点存的是什么」：

- `text` / `table` / `record` / `image|video|audio` / `page`；
- `params.editor`（`form` / `inline`，缺省按 fields 推断）+ `params.layout` 决定怎么编辑/展示；
- `record` 是结构化记录（fields + values），角色卡/场景卡/道具卡/分集梗概/场次卡/段卡都用它；
- `stage` / `character` 暂保留兼容 kind，新节点统一用 `record + layout`；
- 旧 `form` kind 作为写入门面值保留，读入归一为 `record`；`canvas_apply` 会原地迁移现有节点，不新建。

**连带**：六个 skill 的 plan/canvas.json/SKILL.md 全部改为 `record`；前端按 `fields` 渲染表单，不再看 kind；`record` 卡补了通用动作栏，图片/视频的「生成/重生成」进入节点动作区。

**测试**：六 skill 全量 48 节点投影 + 幂等 + pull 回写仍通过；真实 project 预览显示 `record` 字段卡与 image 卡按钮齐全。

### Unreleased — 画布优先落地：`canvas_apply` / `form` 字段卡 / `page` 节点 / 字段级回写

**用户问题**：skill 会生成 JSON / report.html，但画布上没有节点；画布上也没法改字段、改完也不回原始数据。

**这一版落地的机制**（详见 `docs/canvas-first-projection-design.md`）：

- **`canvas_apply`**：读 skill 产出的 `canvas-plan.json` → 校验 / 注册数据集 / 按稳定 `key` 幂等 upsert / 算字段基线。重跑同一 plan 全 `unchanged`；dryRun 先看 diff；报告 HTML 缺失显式失败。
- **`form` 节点**：字段级 schema + `values` / `base` / `dirty` / `derived`。段卡、场次卡、分集梗概等结构化产物用它；`list`（切）、`derived`（总时长）只读，文本类字段可直接改。
- **`page` 节点**：原 `report` 收敛为 `page`（旧 kind / 旧 `params.report` 兼容，写入归一为 page）；「报告」只是页面的一种用途。
- **字段级回写**：`POST /canvas/node/<id>/fields` 只写 `editable` 字段，按 `baseHash` 检测冲突（409 返回 base/canvas/json 三方值），`force` 显式覆盖；`canvas_pull({apply:true})` 在校验前把 dirty 字段写回 JSON。
- **媒体卡**：无媒体时显示提示词 +「生成」；有媒体时显示媒体 + 折叠提示词 +「重生成」，按钮直连生成工具（`POST /canvas/node/<id>/generate`）。
- **storyboard 试点**：`skills/novel-storyboard/scripts/plan.mjs` 产 10 段卡 + 1 报告页；SKILL.md 的画布动作进真实 Step 2/3/4，不再手写 `canvas_put`。
- **安装链路**：旧版无 `contentHash` 的 skill 安装戳不再永远「保守不覆盖」——先备份到 `~/.dsh/skills/.backup/` 再升级（否则新画布契约永远到不了用户机器）。

**测试**：新增 `smoke-canvas-apply`（22）/ `smoke-canvas-fields`（19）/ `smoke-canvas-projections`（36）；`preview-canvas --assert` 135 项；`npm run smoke` 全量通过。

**迁移**：outline / art / characters / script / staging 五个 skill 已全部走 plan + canvas_apply（六 skill 合计 48 节点）；剧本 `flow` 用 `json` 字段编辑；staging 的拖动/坐站/朝向即时回写 staging.json。

**还没做**：数组逐行编辑器、结构编辑、批准指纹绑定（P2/P3）。

### Unreleased — `content.some` 的真根因：`output.render` 返回裸字符串

**症状**：`canvas_put` / `canvas_apply` 等工具调用后报
`Error: content.some is not a function`，看起来像"工具坏了"——但节点其实**早就写进 project.json 了**。

**排查走过的弯路**（记录下来免得下次重走）：
1. 怀疑 Node 版本（DSH 要 `^24.22.3`，本机 24.19.0）→ 升级后**仍然报错**
2. 怀疑"工具内部再调工具"污染了 PTC 返回值 → 抽成纯函数后**仍然报错**
3. 怀疑 schema 类型数组不被宿主支持 → 修了 `node: ['object','null']`，是另一个真 bug，但不是这个

**真根因**：工具的 `output.render` 返回了**裸字符串**。宿主把 render 的返回值原样塞进消息的
`content` 字段，传输层紧接着做 `msg.content.some(...)`——字符串没有 `.some`，于是在**下一轮请求
组装时**崩掉。所以症状是"报错但操作成功"。

**修法**：render 必须返回内容块数组 `[{ type: 'text', text: '…' }]`（本仓库的 `text()` 助手）。

**新增 `scripts/smoke-render-contract.mjs`**（167 项）：遍历全部工具的 `output.render`，
断言**直接**返回内容块数组。此前 `smoke-tools` 会宽容地把字符串包成 `[{type:'text'}]` 再断言——
等于替违约的工具兜底，而真实宿主不会兜底。现在**返回字符串 = 判红**。

### Unreleased — 画布投影机制：skill 用 canvas.json 声明，逐步写入 + 双向同步

> 用户指出的核心问题：**"不是一次性投影，而是 skill 执行过程中逐个写入画布"**
> "建立插件层机制，让 skill 决定什么内容写画布，这是一套规则，非针对单个会话"

**先纠正一个错误**：我先写的 `scripts/project-shuohao.mjs` 硬编码了《渡口》的数据结构——
换个项目就不通。那不是机制，是一次性脚本。已删除。

**机制（对照 `gates.json` 的形态）：**

```
skills/<name>/canvas.json    ← skill 声明「我的产物里哪些上画布、数据坐标是什么」
skills/<name>/SKILL.md       ← 加「画布产物」段落：何时写、写什么、怎么带 source
        ↓ 执行者是 skill 流程里的 AI，在每一步调 canvas_put
canvas_put({ nodes:[{ ..., source:{dataset,path,fields} }] })
        ↓ 人在画布上改 values
POST /canvas/node            ← **自动**按 source 坐标写回 skill 的 JSON
```

**`canvas.json` 是一套通用规则**（与项目无关）：

```json
{ "schemaVersion": 1, "skill": "novel-outline", "dataset": "outline",
  "units": [{
    "id": "episode-brief", "step": "Step 5",
    "each": "episodes",
    "title": "EP{{ep|pad2}} 梗概", "group": "① 大纲",
    "source": { "path": "episodes[{{i}}]", "fields": ["hook","synopsis","suspense"] },
    "render": "**开场钩子**：{{hook}}\n\n**梗概**：{{synopsis}}\n\n**结尾悬念**：{{suspense}}"
  }] }
```

**六个 skill 全部声明完毕**（node 数合计 48）：

| skill | 节点 | 关键设计 |
| --- | --- | --- |
| novel-outline | 7 = 报告 1 + 分集梗概 6 | 梗概可改（hook/synopsis/suspense） |
| novel-characters | 5 = 角色卡 4 + 报告 1 | **与 character-refs 合并**；外形用分层（可改）+ 散文（只读）；图后填 |
| novel-art | 6 = 场景 3 + 道具 2 + 报告 1 | 锚点/光照用文本行 |
| novel-script | 10 = 每场 1 + 报告 1 | **按场不按集**（回写要精确到 scenes[j]） |
| novel-staging | 9 = 每场 1 | `stage` 复合节点：平面图可拖 + 文本可改，双向同步 |
| novel-storyboard | 11 = 每段 1 + 报告 1 | **切内嵌在段里**（段=一次生成） |

**插件新增：**

- `canvas_put` 支持 `source: {dataset, path, fields}` —— **数据坐标是双向同步的锚点**
- `POST /canvas/node` **自动回写**：`params.values` 一改就按坐标写回 JSON（**画布无条件优先**，用户定的）
- 两种**复合节点**：`stage`（站位，平面图渲染 + 拖拽）与 `character`（角色卡，图组 + 分层字段）
- `scripts/apply-canvas-spec.mjs`：**读规格执行**的通用器（不硬编码任何项目），用于验证与批量补写

**实测**：48 个节点全部写入画布；改「EP01 梗概」的结尾悬念 → 自动写回
`outline.json` 的 `episodes[0].suspense` ✓

### Unreleased — 配置面板与顶栏同步到新配置域

**问题**：后端删了 7 个配置项、合并了门存储，但**前端字段列表是硬编码的**，所以 UI 还是旧样子——
面板仍列出「总时长 / 音频模式 / 视觉风格 / 审查节奏」，顶栏仍显示「时长 90 秒 · 音频 dialogue-led · 审查 逐镜」，
而这些值**后端已经不接受、也不生效**。用户看到的是一份假的配置界面。

**修法**：
- `CONFIG_FIELD_DEFS` 从 18 项改为 **8 项**，与后端 `SETTINGS_DEFAULTS` 一一对应
- 补上 `imageCanvas`（后端一直有效，但 UI 从没给过入口）
- `CONFIG_BREAKING` 与后端 `BREAKING_FIELDS` 对齐
- **顶栏**从「时长/音频/审查/自检/空间对账/地理门」改为只显示确实有效的项
  （画幅 / 档位 / rev / 角色卡 / 图审 / 视频审 / 3D 白模）

**这次是同类型问题第二次出现**（第一次是门清单硬编码在前端），说明**前端硬编码一份后端字段表**这件事本身是错的。
本次只做到「同步」，没有根治——根治需要后端把字段定义也下发给前端（像 `gateCatalog` 那样）。

**验证**：`preview-config-panel` 21 项通过（新增「面板字段数 = 8」「不再有总时长」「不再有视觉风格」
「有图片画布」「门开关在独立区块」「12 道门」）；全量 `npm run smoke` EXIT=0。

### Unreleased — 配置域划分：项目只管「怎么交付」，新增两个媒体审查门

**审计结论**：18 个配置项里有 **7 个零读取**——只出现在定义 / 校验 / 配置卡渲染，
从未被任何行为逻辑读过。用户以为设置了，实际什么都没发生。

**删除（v1.22）**：`duration` / `audioMode` / `reviewMode` / `voicePlan` / `language` /
`style` / `bgmMode`。这些信息**本来就在 skill 的 JSON 里**，删了不会丢：

| 删掉的配置 | 信息实际在哪 |
| --- | --- |
| `duration` | `outline.params.minutesPerEpisode` + `script.episodes[].targetSeconds` |
| `audioMode` | `storyboard` 每段的 `soundscape` / `music`（已写进提示词） |
| `voicePlan` | `cast.characters[].voice.prompt` |
| `language` | 各 JSON 的 `lang` |
| `style` | `art.scenes[].image.tags` / `cast.characters[].image.tags` |
| `bgmMode` | `storyboard` 每段的 `seg.music` |
| `reviewMode` | 见下（改成了真正的门） |

**项目配置只剩 8 项**（都是「怎么交付」）：`aspectRatio` / `mode` / `imageTier` /
`imageCanvas` / `delivery` / `characterCardVariant` / `subtitles` / `storyboardMode`。

**新增两个媒体审查门**（`imageReview` / `videoReview`，默认关）：
生成后要求**人**看过确认，才允许下一步。与逐镜自检门（`shot`）分工不同——
`shot` 是 **AI 抽帧自检**（技术护栏，凭据 `canvas_record_check(pass)`），
审查门是 **人看片**（创作判断，凭据 `askLedger` 里针对该产物的「通过」答复）。

顺序天然成立（两个门都在 pre-execute 拦"下一步"）：
**生成 → AI 自检 → 人确认 → 才能生成下一个**。

**门存储合并**：`shotGate` / `spaceGate` / `geographyGate` 三个老字段**迁移进
`settings.gates.manual` 后删除**。改动前门有两套存储（老字段 + `gates.manual`），
两边互不知道对方——在配置面板关掉 shot 门，`resolveGatePlan` 那边的 `shot` 门仍然是原值。

`shotGate` 三档简化为两档：废弃 `frames`（只抽帧不看结论，等于少写一条审计记录），
`off` 与 `frames` 都表示不拦。

**过程中被 dryrun 工具抓到的真问题**：fixture 的 `S0.state` 传了 7 个已删参数，
而工具会**静默忽略**——`skill-dryrun` 报 `major: 参数不是该工具声明的参数（会被静默忽略）`，
这正是"删配置"的真实风险，工具替我们发现了。

全量 `npm run smoke` **EXIT=0**。

### Unreleased — 画布三件套（canvas_put / pull / get）+ 提示词不分档

> 用户定的架构原则：**skill 决定何时写、写什么、顺序、依赖谁；插件只规定节点类型、
> 写入参数、记录元数据与依赖关系。** 有了依赖关系就能聚合节点（媒体 + 提示词 = 一张卡）。

**工具从 35 个收敛到 26 个**

| 旧（已下线） | 新 |
| --- | --- |
| `canvas_apply` / `canvas_write_node` / `canvas_add_media` / `canvas_embed_report` / `canvas_write_prompt_bank` / `canvas_pair_prompt` / `canvas_group_nodes` / `canvas_reorder` | **`canvas_put`**（唯一写入入口） |
| `canvas_import_dataset` / `canvas_export_dataset` | 废弃（方向反了：插件读 skill 的 JSON） |
| `canvas_graph` | 并入 **`canvas_get`** |
| 读类 5 个 | **`canvas_get`** + `canvas_list_nodes` |

**`canvas_put` 的设计**：`kind`（text/table/image/video/audio/report）、`depends_on`（**skill 显式声明依赖**，
不再从生成参数反推）、`editable` / `readonly`（哪些字段人能改、哪些脚本维护）、`meta`（任意元数据）。
按 (title, group) 幂等 upsert；自动把媒体/报告拷进 `canvas/<sid>/`。

**`canvas_pull`**：把画布上**人改过的 editable 字段**拉回给 skill。skill 跑校验前调用它，拿人最新的值。
`readonly` 字段永远不会被人手改污染——**两边写入者的交集为空，所以不需要冲突检测**。

**提示词不分档**（用户指定）：`prompt_node` 指向的节点正文**就是提示词**，不再写
`## fast / ## balanced / ## quality` 三段。换档只变采样、不换提示词。
存量旧格式仍能读（按 tier 取段 + 一次性提示），不会让人白跑。

**新增 `lib/canvas-api.js`**：`canvas_put` 的纯函数层（校验 / 载荷落地 / 字段分区），可单测。

**测试**：新增 `smoke-canvas-api`（33 项）；`smoke-skill-dryrun` 109/109；
全量 `npm run smoke` **EXIT=0**。

### Unreleased — 画布粒度重构：阅读 / 资产 / 工具三层

> 用户指出：阅读类报告（outline / cast / art / script）可以整份嵌进一个节点；
> **资产类（角色卡、场景卡、分镜卡、片段）应详细列出，并且和提示词放在一张卡里**
> （可编辑、可回写、可重复生成）；staging 报告要**嵌套且可拖拽**，改动写回同步。

**新粒度：117 → 18 个节点**（同样的数据，结构清晰得多）

| 层 | 形态 | 节点数 |
| --- | --- | --- |
| **阅读** | 每份 report.html **嵌入 1 个节点**（iframe，可直接滚动阅读） | 5 |
| **工具** | staging 报告嵌套 + 可拖拽 + 改完自动回写 | 1 |
| **资产卡** | 产物（图/视频）**与提示词合一张卡**，可编辑可回写可重出 | 每张资产 1 个 |

**新增 `canvas_embed_report`**：把工作区里的 HTML 拷进 `canvas/<sid>/` 并建嵌入节点。
为什么必须拷：画布只伺服 `canvas/` 内的文件（防越界），报告放别处 iframe 会 403。
嵌入后报告里的交互（staging 拖拽）**照常可用**。

**资产卡**：媒体节点带 `params.prompt` / `promptLabel` / `source` 后，
画布在该卡内渲染「可编辑提示词区 + 回写按钮」。改提示词 → 点回写 → 只写
`source.fields` 声明的那个键（支持 `image.prompt` 这类点号嵌套）。

**staging 回写打通**：报告「导出」→ `postMessage` → 画布 `POST /canvas/export-dataset`
→ 按**场次补丁**合并进 `staging.json`（不做整份覆盖，避免盖掉别处的手改）。

**修掉两个问题**：
- `canvas_apply` 带 `source` 但数据集未登记时会静默失败 → 现在**按 `datasetJsonPath` 自动登记**，
  登记不上就明确进 warnings
- 原诊断有误：`canvas_export_dataset` 失败时**错误信息本来就有**（"未知数据集：xxx（先用
  canvas_import_dataset 登记）"），是我测试脚本只打了 `ok`/`applied` 漏掉了 `error`

**实测**：资产卡改「E01-01-f1」的提示词 → 回写只动
`episodes[0].segments[0].cuts[0].frame`，其他 33 个切原样不变。

### Unreleased — 提示词与生成物配对（`canvas_pair_prompt`）

**问题**：媒体节点（图片/视频）**没有正文**，人没法直接改它的提示词。之前提示词是独立的文本节点，
两者在画布上毫无关联——改完提示词，看不出它对应哪张图；看到一张图，也找不到它用的提示词。

**修法**：新增 `canvas_pair_prompt`，把提示词文本节点与媒体节点**双向配对**：

| 节点 | 记录 | 用途 |
| --- | --- | --- |
| 媒体节点（图/视频/音频） | `params.promptNode = <文本节点id>` | 从产物找回它用的提示词 |
| 提示词文本节点 | `params.promptFor = <媒体节点id>` | 从提示词找回它的产物 |

**标题约定自动配对**（不传 `promptNodeId` 时）：
`E01-01-f1 分镜图` ↔ `E01-01-f1 出图提示词`；`E01-01 片段` ↔ `E01-01 提示词`。

**实测**：E01-01 的 4 张分镜图与 4 个出图提示词**全部按约定配上**（4/4，零未配）。
配对后提示词节点**仍保留 `params.source`**（回写锚点没丢）：
改「E01-01-f1 出图提示词」→ 回写 `storyboard.json` 的 `episodes[0].segments[0].cuts[0].frame` ✓

### Unreleased — 产物真正投影到画布（改造 B）+ staging 补丁导出

> 来源：用户指出「画布上的产物很多阶段都没有体现，更别说用户可以编辑、双向同步」。
> 核查属实：此前画布上 20 个节点里 16 个是手写的测试报告，6 份 JSON **一个都没真正投影**。

**粒度：按「人真正想改什么」定，不按 JSON 结构定**（Q-A 的落地形态）

| 层 | 形态 | 例子 | 可编辑 |
| --- | --- | --- | --- |
| L1 通读视图 | 一实体一节点，`params.readOnly` | 角色卡、分集通读、爽点表 | ❌ 只读 |
| L2 可编辑单元 | **一段创作文字一个节点**，`content` = 该字段原文 | `oneLiner` / `appearance` / `hook` / `synopsis` / `anchors` | ✅ 回写 |
| 提示词 | 与生成物配对（`params.promptFor`），媒体节点无 content | `h3Prompt` / `frame` | ✅ 回写 |

**实测的教训**：第一版按「一个对象一个节点」把多字段拼成排版文本，回写时**整段文本被写进第一个
字段，把 JSON 写坏**（`role` 变成了整张角色卡）。Q-B 原本只对提示词节点规定「content 只存字段原文，
一字不多」——把它推广到多字段节点时不成立。**一个节点只能承载一个字段，回写才机械可靠。**

**结果**：117 个节点（12 个只读通读视图 + 105 个可编辑单元），覆盖 6 份 JSON 的全部创作字段。
双向同步实测：改 `EP01 开场钩子` 与 `沈知微 · 一句话` → 回写只动这两个字段，
其余字段长度与内容原样（`synopsis` 88 字不变、`role` 仍是"女主"）。

**staging 双形态（Q-K + 用户定的 C 方案）**：报告节点内嵌 `staging-report.html` 可拖拽，
文本节点按场次可改值。为避免互相覆盖，报告导出改为**按场次的补丁格式**
（`{kind:'staging.patch', scenes:[改过的场次]}`）+ 画布内嵌时走 `postMessage`，
不再整份覆盖。改了 `novel-staging` 的源码（不是产物），99 项自测仍全过。

**新增 `scripts/gen-projection.mjs`**：按上述粒度从 6 份 JSON 生成节点清单（幂等，按标题 upsert）。

### Unreleased — i2i 全面改为 aspect-ratio；character-refs 出图收归插件

> 来源：做「8 个 skill 全量测试」时发现的两件事——① `character-refs` 自己直连 ComfyUI，
> 绕过了插件的档位/容量门/依赖图/回写；② 换成插件出图后，**参考图比例锁死了输出比例**
> （「参考图 2:3、要 4:5 的大头照」做不到）。

**根因**：`policy`（输出尺寸口径）此前被当成**实现家族的固有属性**——
qwen/flux 的 i2i 全是 `follow-input`（输出跟随参考图），只有 H3-Image 是 `aspect-ratio`。
但按 `docs/analysis/image-tier-resolution-contract.md` §3.2 的设计，**档位（步数/耗时）与尺寸口径是两个正交维度**。

**修法（改工作流图结构，不是改配置）**：

| 家族 | 原结构 | 新结构 |
| --- | --- | --- |
| qwen i2i | `KSampler.latent_image ← TextEncodeQwenImage21` 第 3 路（参考图 latent） | `← EmptySD3LatentImage(width, height)`；`resolution=0` = 参考图保留原尺寸 |
| flux2 i2i | `ImageScaleToTotalPixels(megapixels)` | `ImageScale(width, height, crop=center)` |

生成的 6 份清单（qwen/flux × 三档）现在都是 `policy: aspect-ratio` + `width/height` 注入点，
目标面积由原参考图预算换算而来（fast 0.5–0.59MP / balanced 1.0–1.12MP / quality 2.0–4.19MP）。

**实测**：
- 参考图 2:3 → 出 4:5 大头照 = **1152×1440**（改造前只会出 608×960）
- 参考图 2:3 → 出 1:1 细节图 = **1344×1344**（改造前做不到）

**character-refs 出图收归插件**：
- 新增 `--model plugin` 适配器：**不直连 ComfyUI**，把 `{prompt, negative, ratio, width, height, refs, seed}`
  写成请求文件（`_requests/*.json`）——**不含模型名、档位、工作流、ComfyUI 地址**
- 新增 `record` 子命令：把插件出的图登记成版本，跑检查门
- 请求里带**精确 width/height**（2:3→1056×1584、4:5→1152×1440、1:1→1328×1328），
  因为插件按画布比例推导尺寸，而角色参考图的比例与影片画幅无关
- `plugin` 模式跳过「初次设置」校验（模型由插件配置决定，skill 不该要模型名）

**测试**：`smoke-manifest` 的 i2i 断言从「必须 follow-input」改为「必须 aspect-ratio 且可注入宽高」
（80 项换成新语义，新增两条图结构断言）。全量 `npm run smoke` EXIT=0。

### Unreleased — 门的清单收归后端唯一下发（配置面板不再漂）

**问题（用户从画布 UI 发现的）**：「⚙ 配置」面板里的门开关**与后端实际在跑的门不是一回事**——
前端 `studio/app.js` 硬编码了一份 8 道旧门的清单，而后端期 1 之后已经是 10 道
（新增 `capacity`，`plan` 改名 `shotTable`）。连带三处旧文案：
「按**七**镜头表对账」（`plan` 本就是某家 skill 的私货）、「要求配置卡」（`config` 现在默认关）。

**根因**：同一份门清单在前后端各维护一份 = 必然漂。这正是重构要消灭的那类问题。

**修法（方案 B：结构修）**：
- 后端新增 **`GATE_CATALOG`**（`id / zh / kind / note / default`），成为门的**唯一人读定义**；
  `GATE_IDS_ZH` / `GATE_NOTES` 改为从它派生，不再单独维护
- `GET /canvas/state` 与 `canvas_get_state` 都下发 `gateCatalog`（**agent 与面板同源**）
- `studio/app.js` 删掉硬编码清单，只渲染后端下发的；行内标注 **`[契约门]` / `[流程门]`** 与「缺省开」
- **配置卡**的门区块也改为按 `GATE_CATALOG` 渲染，来源文案「片型画像」→「契约门（恒开）/ 缺省基线」

**顺带修掉一个真 bug**：门别名 `plan ↔ shotTable` 的同步**只做了单向**（别名→正式名）。
用户在面板上勾 `shotTable` 时 `plan` 留在旧值，两行显示不一致，而按 `plan` 判定的代码读到的是错的。
已修成双向，并加回归断言（`smoke-gate-plan` §[3.5]，4 项）。

**测试**：`preview-config-panel` 19 项（门行数改为断言"= 后端下发的门数"，新增"契约/流程分得开"
"缺省开的门被标出来"两条）。全量 `npm run smoke` EXIT=0。

### Unreleased — 数据集投影与回写（重构期 3）

> 依据 [`docs/refactor-skill-first-architecture.md`](docs/refactor-skill-first-architecture.md) §5 + 决策 **D2 / Q-A…Q-E**。
> 一句话：**JSON 是真相，画布是投影，两者双向可回写。** 解决的是实跑里已经出过的事故——
> 画布上提示词被人工改到 v3，而 `storyboard.json` 还是 v2，下次 `render` 把人的修改盖掉。

**新增 `lib/dataset.js`**（JSON Pointer 读写 + 稳定指纹 + 脏判定 + 回写）：
- 路径两种写法等价：`episodes[0].segments[1].h3Prompt` 与标准 `/episodes/0/segments/1/h3Prompt`
- 越界 / 缺键明确报错，**不凭空造数组元素**
- 对象指纹与键序无关（`hashValue`）

**`project.datasets` 注册表**：`{ jsonPath, rev, sha256 }`；写回是原子的（tmp + rename），成功 rev +1。

**新增工具**：

| 工具 | 作用 |
| --- | --- |
| `canvas_import_dataset` | 登记 JSON + 把指定格子**投影**成画布节点。重投影按 `(dataset,path)` **原地更新**，不产生重复 |
| `canvas_export_dataset` | 把画布上「人改过」的字段**回写**进 JSON。`dryRun` 只算不写 |

**`canvas_apply` 加可选 `source:{dataset,path,fields}`**：插件**不解析 JSON 结构**，只搬运路径
（决策 Q-C）。带 `source` 的节点优先按数据坐标 upsert——标题会变，坐标不会。

**决策落地对照**：
- **Q-A 分层**：节点级 `path` + 字段级 `dirty`（不是"一格一个节点"，否则节点数会爆）
- **Q-B 内容**：提示词节点 content **只存 `h3Prompt` 原文**，一字不多（人工批注另开节点）
- **Q-C 来源**：调用方给路径，插件纯搬运
- **Q-D 脏判定 a+b**：编辑接口置 `dirty` + `baseHash` 指纹兜底（两条都验过）
- **Q-E 冲突**：只做单边；画布与 JSON 都改过 → **拒绝回写并列出冲突**

**修掉一个真 bug**：`canvas_write_node` 每次**新建**节点对象再替换，会**静默丢掉节点原有的
`params`**——有了 `source` 之后这就是"回写链断掉"。期 3 之前不可见（没有跨调用的 params 依赖）。
已修：重建时继承上一版 params。

**测试**：新增 `smoke-dataset`（17 项：投影幂等 / 回写 / dirty 清空 / 指纹兜底 / dryRun /
媒体节点 source 作为失效锚点）；smoke 链 62 → 63 步。全量 `npm run smoke` EXIT=0。

### Unreleased — 依赖图与失效现算（重构期 2）

> 依据 [`docs/refactor-skill-first-architecture.md`](docs/refactor-skill-first-architecture.md) §6 + 决策 **D6**。
> 立场全部照抄 `character-refs` 的既有做法：**边是派生索引、失效是纯函数、只标记不删除**。

**新增 `lib/graph.js`**（纯函数，无 I/O）：

| 导出 | 作用 |
| --- | --- |
| `deriveEdges(nodes)` | 从 `params` 派生边表，9 种 kind：`ref` / `video-ref` / `frame` / `audio-ref` / `prompt` / `continuity` / `concat` 等。指向不存在节点的引用、自引用都会被丢弃 |
| `staleness(node, ctx)` | 单节点失效原因（纯函数） |
| `analyzeProject(project)` | 整图三态：`ready` / `stale`（自己该重出）/ `blocked`（只因上游失效） |

**失效判据**（全部现算，不落盘）：
- `config-changed` — 本节点生成之后发生过**破坏性**配置变更
- `upstream-restale` — 任一上游失效 → 连带
- `upstream-replaced` — 上游内容被重做（`updatedAt` 变新）

**新增配置台账** `settings.meta.configHistory`：每次破坏性变更追加 `{rev, at, fields}`。
原因：`configRev < breakingRev` **是错判据**——节点记的是"我生成时的配置 rev"，而 `breakingRev`
是"最近一次破坏性变更的 rev"且不复位，破坏**之后**生成的节点也会满足这个条件。有了台账才能问
"那次变更在本节点生成时发生了吗"。老项目没有台账 → 保守判 `ready`（不凭空说它过期）。

**新增工具 `canvas_graph`**（只读）：全图汇总（边数 / 三态计数 / 失效列表）与单节点查询
（上下游 + 失效原因）。回答"哪些要重出"。

**两处守卫**：
- `canvas_approve(target='clips')`：**失效片段不能批准**（新增 `allowStale`，默认 `false`）
- `video_concat`：**含失效片段拒绝拼接**（新增 `allowStale`）。
  ⚠ 守卫放在**素材解析之前**——否则会被"媒体文件不存在"抢先，用户看到次要错误而不是真正原因

**验证**：对实跑那份 96 节点 / 14 段 / 1 成片的 project.json 重建图 → **143 条边**
（ref 115 / prompt 14 / concat 14），成片节点正确找回 14 个来源，**误标率 0%**。

**测试**：新增 `smoke-graph`（29 项，纯函数）+ `smoke-graph-guards`（15 项，真实装配下的三处守卫）；
smoke 链 60 → 62 步。全量 `npm run smoke` EXIT=0。

### Unreleased — 删除片型 flow；门基线改为常量（重构期 1）

> 依据 [`docs/refactor-skill-first-architecture.md`](docs/refactor-skill-first-architecture.md) 决策 **D1**。
> 结论先行：**片型 flow 只有一项真实职责（缺省门画像），而画像的每一行都能被 `gates.json` 表达**，
> 五个值里 `brand` 与 `ecommerce` 逐字相同 —— 它本质是某家 skill 的私货被当成了项目缺省。

**删除**：`GATE_PROFILES` / `inferFlow()`（按结构猜片型）/ `FLOW_VALUES` / `canvas_set_state(flow=…)`
/ 配置卡与 studio 的「片型」行 / `flow` 移出 `BREAKING_FIELDS`（改门组合不该让产物失效）。

**门基线改为常量**：

```
契约门（恒开）  h3        提示词结构
               capacity  帧数上下限 / 网格（新增，见下）
流程门（恒关）  plan(shotTable) / shot / config / approval / production / geography / space
来源优先级：      手动开关 > 多 skill 严格合并（OR）> 常量基线
```

**老项目迁移**：读到的历史 `settings.flow` **冻结成一份 inline 门声明**（`migrated:<flow>`），
门集与删除前**逐位相同**；迁移幂等；未知 flow 值按 free 处理不静默丢门。
注：`free` 那行要补 `config`——旧基线里 config 是恒开的，照抄字面值会让老 free 项目行为退化。

**同源的三个收敛**（都是「不猜、不替 skill 决定」）：

| 项 | 旧行为 | 新行为 |
| --- | --- | --- |
| `h3` 缺省契约 | 按形状猜（r2v→ref2va 六段式，i2v→i2va 三段式） | **一律 `free`**：谁声明谁负责。V1 实证里 shuohao 的 I2VA 三段式被六段式全部拒绝，就是猜的代价 |
| `shotTable` | 门叫 `plan`（story-short-generator 时代的叫法） | **正式名 `shotTable`，`plan` 保留为别名**（两者任一开即开，老声明不报错） |
| `capacity`（新增） | `length` 只做网格**向上取整**，不查上下限 | **运行期硬校验**：超 `maxDurationFrames` / 低于 `minFrames` 直接拒绝并给「最近可用帧数」。放在任何副作用之前（不上传、不建节点、不烧采样） |

> `capacity` 的网格上限要**网格化**：H3 是 `5+17k`，而清单写 `maxDurationFrames: 310`
> （310 = 5 + 17×17.94，本身不在网格上），所以可用上限 = ≤310 的最大网格点 = **294 帧**。

**测试**：
- 重写 `smoke-config-profile`：从「flow 字段持久化 / 结构推断」改为「基线 + 声明表达力 + 迁移保真 + flow 已删」
- 重写 `smoke-gate-plan`：旧规则对照改为「迁移后与旧规则逐位一致」（192 组合）
- `smoke-shot-gate` / `space-gate` / `geography-gate` / `approval-gate` / `config-gate` / `plan-gate`
  / `plan-dialogue` / `production-gate`：原先靠 `flow: 'story'` 间接开门，现在**显式声明**
  （这正是 D1 想要的：门由 skill 声明，不由片型推断）
- `smoke-skill-control`（skill-dryrun 的 40 步 fixture）：`gatePlan` 显式声明原 story 门集；
  `N0.config` 从「未建卡被拒」的负例改为记录基线行为（config 门缺省关是本决策的目标，不是回归），
  负例价值移到内联 `expected-deny` 场景（新增场景级 `preset.project` 预置初始画布）
- `smoke-capability-contract` / `check-shot-plan --selftest`：形状兜底断言改为 `free`
- `preview-config-panel`：顶栏不再显示「片型」，面板字段 18 → 17

**顺带修复（既有问题，非本次引入）**：`skill-dryrun` 的 40 步全流程 fixture **此前一直跑不通**，
靠「fixture 失败 → 回退到内联最小场景」静默掩盖（原始夹具 + 原始 skill 同样 exit 2）。
根因三处：两个 `kind: user` 步骤缺 `ask` → `canvas_approve` 无回执可绑；
6 处 `canvas_approve` 只能绑同一个 ask（违反「主体匹配 + 晚于产物」）；
一条 deny 期望写的是旧文案。已全部修复，**现在 fixture 真跑通**：46 步 / 33 检查 / `verdict: pass`。

全量 `npm run smoke` EXIT=0。

### Unreleased — skill 层换血：11 个自带 skill 下线，改挂 shuohao 管线（重构期 0）

> 依据 [`docs/refactor-skill-first-architecture.md`](docs/refactor-skill-first-architecture.md) 决策 D3/D4/D7/D8。
> 方向：插件只留「能力 + 分档配置 + 门基座 + 画布」，流程全部交给 skill。

**下线 11 个自带 skill**（先逐字节归档到 `docs/archive/bundled-skills-v1.20/`，见那里 README 的取回方法）：
`story-short-generator` / `short-drama-series-production` / `short-drama-series-writer` /
`brand-promo-video-generator` / `image-generate` / `video-generate` / `h3-prompt-writing` /
`h3-image-prompt-writing` / `qwen-image-prompt-writing` / `camera-direction` / `blockout-3d`。

**新随包分发 7 个 skill**：`novel-outline` / `novel-characters` / `novel-art` / `novel-script` /
`novel-staging` / `novel-storyboard` / `character-refs`（来自 shuohao-skills @ `8af10e0`，
当前与上游逐字节一致）。`skill-dryrun-debugger` 保留。

> ⚠️ **老用户注意**：`~/.dsh/skills/` 里那 11 个目录带本插件的版本戳，升级后会在启动时被
> **孤儿回收自动删除**（既有机制，动机是"下线时清掉旧目录，否则新旧触发词打架"）。
> 不想被回收：`DSH_SVS_SKILL_REFRESH=off` 重启，或 `rm ~/.dsh/skills/<名字>/.dsh-studio-manifest`
> （无戳目录永不删除）。
>
> ⚠️ **`~/.claude/skills/` 下的同名 skill 不受影响**——插件不碰那个目录。若两个根同时有
> `character-refs` 等，模型会看到两份，建议自行清理。

**只留工具、不留说明书**（决策 D8「方法论归档，工具保留」）：
`scripts/blockout-*.mjs`、`scripts/spatial-*.mjs`、`scripts/topview-doctor.mjs`、`scripts/cam-to-topview.mjs`
全部保留，`npm run blockout:*` / `spatial:*` 照常可用；`settings.storyboardMode` 字段保留。

**测试**：
- 删除 `smoke-skill-contract.mjs`（~80 条断言专门读已下线 skill 的文本）与 `smoke-image-prompt-skill.mjs`
- `smoke-capability-contract` 里 3 条「skill 无 MP 硬编码」改为查 GUIDANCE（能力面唯一落点）
- `smoke-skill-gates` §[8] 从「N 家片型 skill 声明与 flow 画像一致」改为「七份 gates.json 都在、
  都合法、**门集与 note 一致**（`reason` 逐份不同是设计如此）」
- `smoke-skill-sync` 的「装出来的是本仓库的 skill」改为按目录集合比对（与具体名字解耦）

**文档**：GUIDANCE 的 skill 指针改为 shuohao 管线；`USER-MANUAL` 第 5/6 章加变更提示；
`docs/skill-gate-manifest-design.md` 更正「`h3`/`config` 是常量不可关」的过期说法。

新增 `skills/FORK.md`：记录本副本相对上游的立场（明确是 fork、接受分叉）与 11 处待实施的
拍板点强绑定的施工清单。

### Unreleased — 门开关进项目配置；多 skill 冲突取严格

> 机制定稿（替换阶段 2 的「单来源采纳」）：**用户手动开关 > 多 skill 严格合并 > flow 画像**。
> 单一来源「后写覆盖」在多 skill 管线里会让门集随加载顺序漂移；严格合并保证不会因为换了
> 一个宽松的 skill 就把护栏悄悄关掉，真要放宽由用户在配置里显式勾掉。

- `settings.gates` 改为 `{ sources, manual, confirmed, mergedSig }`；旧结构自动迁移
- `resolveGatePlan()`：flow 基线 → **严格合并（任一声明要开就开）** → 手动覆盖
- 确认只在「**净损失**」时要求（合并结果关掉了 flow 本来开着的门）；
  纯加严或结果等价 → 自动确认，不打扰用户；合并结果变化才作废旧确认
- **项目配置卡**新增「门开关」区块：每道门一行，显示开关 / 来源 / 一句话说明
- **画布「⚙ 配置」面板**新增 8 个门开关勾选框，写 `gateOverrides`；
  新增 `GET /canvas/state` 让面板读回服务端解析结果（前端不重算合并规则）
- 新工具参数 `gateOverrides: { <门id>: true|false|null }`（null = 清除手动设置）

测试：`smoke-skill-gates` 66 项（新增「多 skill 冲突取严格」整组：一方关一方开 → 开、
只有一份声明说的门按它、没人说的回落画像、手动压过声明、清除手动后回到合并结果）；
`preview-config-panel` 17 项（新增门开关区块 8 行 / 显示解析结果 / 勾掉后保存带
gateOverrides）。全量 smoke EXIT=0，主题测试 34 项通过。

### Unreleased — 修镜头表门的 3 个误判（由 session-388ff2a7 的真实拒绝反推）

> 用会话记录（`~/.dsh/sessions/.../session.v4.jsonl.zstd`）逐条核对那次测试里的门拒绝：
> 文案命中 14 处，其中 2 处是 `bash` 读到源码不是真拒绝 → **12 次真实拒绝**。
> 批准门 6 次、配置门 2 次判定正确；**镜头表门 4 次里有 3 次是误判**，代价是 agent 把
> 「无语（…）」「成片统一叠加」这类备注整段塞进了提示词、并把 promptContract 设成 free
> 放弃了 H3 结构——**门逼着产出降级**。

- **`isNoneRef` 容忍括号注释**：真实表格写成 `声线参考: none（text-only，不锁声线）`，
  旧实现只认精确 `none` → 被当成"有真声线参考"误拒。改为先剥括号（与 `cleanPlanDialogue` 对齐）
- **`cleanPlanDialogue` 剥每一处说话人前缀**（不只第一个）并归一 `/` `|` `／` 分隔符：
  旧实现留着句中的人名，而 H3 契约**禁止 prompt 出现角色名** → 「逐字」要求的是规范上
  不允许出现的字符串，几乎永远无法满足
- **台词/字幕只在能无歧义解析时才逐字对账**：新增 `planDialogueForCheck()`——
  单元格是 `无台词/无语/无对白` 或制作备注（统一叠加 / 留到成片 / 后期…）时**跳过**，
  不再逼 agent 把备注塞进提示词
- **改按句对账**：新增 `dialogueSegments()` / `missingDialogueSegments()`。整段子串匹配
  永远不成立（每句台词各自在一个 `<d>` 块里，中间隔着标记），改为逐句检查、点出缺哪句
- **字幕检查按项目设置门控**：只在 `settings.subtitles==='burned-in'` 时查；
  项目不烧字幕时把字幕文本塞进 prompt 反而会诱导模型在画面里写字（`smoke-plan-gate` 同步更新）
- 新增 `smoke-plan-dialogue`（21 项，用那次会话的**原始表格行**做夹具）：
  三种曾被误拒的调用现在放行，且**真缺一句时仍拒**（防止把门改松成橡皮章）

另外**核实了门声明的读取链路**（`smoke-skill-gates` [9] 新增 5 项断言）：
工作区里存在 `skills/<name>/gates.json` 时，**不调用 `gatesFromSkill` 就不会被读**
（`source` 仍是 `flow`、`config` 仍按画像开着、配置门照样拦）；显式采纳后声明才生效。
⇒ 这不是 bug 而是契约：插件不认识"当前哪个 skill 在跑"。为把决策 2 的"自动采纳"落地，
GUIDANCE 补了一条：**加载 skill 后若它带 `gates.json`，立刻 `canvas_set_state(gatesFromSkill=…)`**。

### Unreleased — 自带 skill 的门声明 + 确认规则细化

- **三份 `gates.json` 随 skill 分发**：`story-short-generator`（story 画像 + 额外打开
  production，一份声明覆盖单片与连载委托两条流程）、`short-drama-series-production`
  （与 series 完全一致）、`brand-promo-video-generator`（与 brand 完全一致，显式关掉
  plan/approval 因为它自带六列镜头表与硬确认卡）。三者都不声明 geography/space——
  那是项目级开关，skill 不替用户决定。
- **不给轻量入口与方法论 skill 写**：`video-generate` / `image-generate` 能在任何项目里用，
  带声明会覆盖宿主项目的门策略；纯文本 skill 不触发生成，声明无意义。已落成断言。
- **确认规则细化**（写自带声明时暴露的问题）：原规则「采纳即需确认」会让与 flow 等价的声明
  每次都弹一次，纯摩擦。改为**只有「关掉 flow 本来会开的门」才需人工确认**；等价或纯加严
  自动确认并记账（`autoConfirmed` + `autoReason`），`canvas_get_state` 回读
  `needsConfirm` / `autoConfirmed`，状态不悬空。
- 测试：`smoke-skill-gates` 33 → 48 项，新增「自带 skill 的声明与 flow 画像不得漂移」
  （防 GATE_PROFILES 改了而 json 没跟着改）与「这六个 skill 不该带 gates.json」。全量 smoke EXIT=0。

### Unreleased — skill 声明式门控（阶段 2–4）

> 设计见 `docs/skill-gate-manifest-design.md`。阶段 1（统一解析层）已在前一个提交完成。

- **声明文件**：`skills/<name>/gates.json`，格式 `{ schemaVersion:1, gates:{<门id>:{on,...}}, reason }`
  - 校验从严：未知门 id 报错并列出合法 id、`on` 必须布尔、`reason` 必填、路径穿越被挡
  - 读取顺序：工作区 → `~/.dsh/skills` → 插件自带；内容哈希进 settings
- **采纳入口**：`canvas_set_state(gatesFromSkill='<skill>' | gatePlan={…} | gatesConfirmed=true)`
  - 采纳后 `confirmed:false`；新增 prepend 监听器让**首个生成被拒一次**，文案列出开/关清单 +
    reason + 可执行步骤（先 ask 用户、再 `gatesConfirmed=true`）。插件不自己弹选项卡
  - 声明里 `h3.contract` 同时写成 `promptContract`（决策 5：两个概念合并）
  - 全关时打一行醒目警告，不阻断（决策 3）
- **解析**：`resolveGatePlan` 支持声明覆盖，**既能关也能打开插件默认不给的门**（决策 4）；
  `canvas_get_state` 回读解析后结果（source / confirmed / reason / resolved / params / hash / file）
- **静态检查**：`skill-check.mjs` 增加 `gates.json` 校验（含「关掉 ≥6 道门」时的提示）
- **不做**：`config.on=false` 不停用项目级缺省注入——注入本来就只对有配置卡的项目生效，
  再按门停注入会造成「有配置卡却不用」的怪状态

测试：`smoke-skill-gates`（33 项，已并入 `npm run smoke`），含**真实 shuohao-skills
《渡口》E01-10** 的门测试证：无配置卡 / 无镜头表 / flow 不设 + 标题「E01-10 片段」
（插件不认识的命名）+ 它原始的三段式提示词 → 全部流程门放行；并用「把契约改错后立刻被拒」
做反证，证明放行不是因为门被关掉。全量 smoke EXIT=0。

### Unreleased — 门控统一入口（阶段 1，行为零变化）

> 为「skill 声明式门控」铺路（设计稿 `docs/skill-gate-manifest-design.md`）。
> 此前门有 4 种互不统一的开关来源：常量（h3/config）、flow 画像表（plan/shot/
> approval/production）、独立 settings 布尔（geographyGate/spaceGate）、环境变量各打各的。
> 要支持 skill 声明，得先让所有门过同一个入口。

- 新增 `resolveGatePlan(project)` / `gateEnabled(project, id)` 与门 id 白名单 `GATE_IDS`
- **8 处开关调用点全部收口**：`gateOn` ×4（plan/shot/approval/production）、
  `geographyGateOn`、`spaceGateOn`（在 canvas_record_check 内）、`CONFIG_GATE`、`H3_PROMPT_GATE`
- 期一的解析**逐位复刻旧规则**：h3/config 仍恒开、流程门仍按 flow、geography/space 仍读布尔。
  这一期不改任何门的检查逻辑，也不改「哪道门生效」
- 顺带：`resolveContractForGate` 接受已加载的 project，省掉 h3 门里一次重复读盘

测试：`smoke-gate-plan`（13 项，已并入 `npm run smoke`）——用**旧规则函数**做对照，
覆盖 7 种 flow 值 × 4 种开关组合 × 8 道门 = **224 个组合逐一比对**；外加
「未知 id 不因拼错而放行」「解析是纯函数」「异常输入不抛」。
全量 smoke EXIT=0（零回归）。

### Unreleased — 门不再决定命名：镜号成为数据而非语法

> 反馈「用 shuohao-skills 时被强制必须用 Sxxx 命名」。核实结论：**没有这样一道门**
> （`E01-10 片段` 实测四种情形都不被拒），但更糟——跟镜号相关的门**静默跳过**非 `Sxx` 标题，
> 而且 `E01-01` 那样的镜头表连解析都解析不出来（整表变普通表格，不报错）。

贯彻原则：**怎么命名由 skill 决定，门不决定命名。**

- **镜头表解析**：「镜头编号」单元格原文即镜号，只去时长后缀（`S03 / 5s` → `S03`）；
  不再要求 `S\d+`。`E01-10` / `镜头-12` / `A1` 都能成为镜号（保留 `S3`→`S03` 归一，避免同镜两写法）
- **新增工具参数 `shot_id`**（`comfy_generate_video` / `comfy_render`）→ 写 `params.shotId`；
  命名完全自由，门按它精确对账
- **门的解析统一走 `resolveShotId()`**：显式 `shot_id` > 表内镜号出现在标题里 > 兼容 `Sxx`；
  都取不到按「无镜号」放行（试镜 / 单条生成不拦）
- **E01 命名的项目从此获得与 Sxx 同等的保护**（镜头表门 / 批准门 / 地理门都生效）
- 边界：标题里出现**表里没有**的镜号时无法判断（没有格式可依），放行——
  新流程应显式传 `shot_id`，这条已写进 skill 与工具描述
- 测试：新增 `smoke-shot-id`（29 项，含四条端到端门断言 + 老 Sxx 零回归），已并入 `npm run smoke`

### Unreleased — skill 同步可关闭，开发态默认不同步

> 问题：插件从**仓库工作树**加载时（开发本插件），每次重启都把仓库里的 skills 推到
> `~/.dsh/skills`；随后继续改仓库 skill，下次启动就撞上「内容与安装记录不符（你改过），
> 本次未覆盖」——既刷屏，又让开发中的 skill 永远不同步。此前只有一个
> `DSH_SVS_SKILL_INSTALL=off`，但那是给试运行用的，不适合当日常开发默认。

- 新增 **`DSH_SVS_SKILL_SYNC=auto|on|off`**（启动环境变量；配置文件等价键 `skillSync`），缺省 `auto`
  - `auto` = **从 git 工作树加载就不同步**，安装态（npm/插件目录）照常同步
  - `on` 强制同步 / `off` 永不同步
  - 旧开关 `DSH_SVS_SKILL_INSTALL=off` 仍**最优先**（试运行与离线测试继续用它）
- 跳过时**在启动日志里说明原因**，不再静默——静默会让人以为同步坏了；
  不想看这行设 `DSH_SVS_SKILL_QUIET=on`
- 测试：新增 `smoke-skill-sync`（15 项，已并入 `npm run smoke`），覆盖默认策略、
  四个显式取值、非法值回落、老开关优先级、配置文件生效，以及**端到端断言
  `apply()` 在 off 时确实不建 `~/.dsh/skills`、on 时确实装出本仓库的 skill**

### Unreleased — 画布改成卡片墙（点击展开详情）

> 问题：节点全宽竖排，实测 63 个画布 / 1907 个节点，单画布最多 162 节点 13 组。
> 图片没有高度上限、视频全挂 controls、文本整篇渲染在列表里——162 节点 ≈ 162 屏，
> 想确认「12 张角色卡出齐没」只能逐屏滚。

- **卡片墙为唯一列表**：分组网格，缩略图 + 标题 + 角标；竖屏项目缩略图比例跟随画幅
  （不再左右黑边）。实测 101 节点画布：60,410px → 6,132px（**9.9×**）
- **单行横滑排列**：每组一行、组内左右滑，原生 `overflow-x` + `scroll-snap`；
  实测 → **3,728px（16.2×）**。顶栏切换，按会话记忆
- **点击展开详情**：内容**就是原来那张全宽卡片**（编辑 / 重做 / 入库 / 下载 / 作废 /
  上下移 / 删除全部原样可用），不存在两套渲染路径；Esc 关闭
- **提示词不再单列**：每镜一份（不分档位），并入产物卡；卡片给 2 行摘要，详情看全文
- **组头可折叠**（按会话记忆）；新的 `canvas_write_prompt_bank(prompt=…)` 单份写入
  路径，解析器把无分段正文当作 raw，换档只变采样
- 画布图片懒加载、视频卡不挂 controls（419 个播放器会拖垮页面）、文本卡不跑 markdown

测试：`preview-canvas` 91 → 113 项（新增排列切换 / 折叠 / 提示词并入 / 详情 / Esc /
懒加载 / 不挂 controls / 文本不渲染 markdown）；`smoke-prompt-bank` 补单份写入 7 项；
`smoke-canvas-theme` 增加「运行时布局变量」白名单（`--thumb-ar/--card-min/--card-w`
是布局参数不是主题色）并断言 app.js 确实设置它们。全量 smoke EXIT=0。

### Unreleased — 自检抽帧不再上画布

> 问题：每镜自检抽 1–3 帧，实测 1907 个画布节点里 image 占 962（50%），其中大量是自检帧。
> 它们不是交付内容，却和产物混在一起，把卡片墙和节点计数都撑大了。

- **`extract_frame` 新增 `purpose`**：`'check'`（缺省）= 自检证据 → **只落文件、不进画布**；
  `'anchor'` = 首/末帧锚点 → 建画布节点（续接镜、转场镜必须用）
- **辅助产物机制**：自检帧标 `params.auxiliary`，从画布展示、`canvas_list_nodes`、未送达收集、
  节点计数里排除；`includeAux: true` 可显式取回。节点仍在 project.json 里——自检门与跨镜
  空间对账门要靠它记住 `sourceVideo`，删了就断证
- **画布 topbar 加「显示自检帧」开关**（缺省关，按会话记忆），人工核对证据时展开
- **skill 同步**：转场镜的两处锚点抽帧显式传 `purpose='anchor'`；自检抽帧说明默认不进画布
- 测试：新增 `smoke-aux-frames`（21 项），已并入 `npm run smoke`

### Unreleased — 移除 PDF 导出与 puppeteer 依赖

> 问题：每个文本/表格节点写入时都跑一次 HTML→PDF（puppeteer-core + 本机 Chrome），单节点 3–4s。
> 一个可选交付形态，换来一个几十 MB 的运行时依赖，且拖慢每一次写节点。

- **`lib/pdf.js` 删除**：连带 `detectPdfTool` / `htmlToPdf` 与三档兜底链（puppeteer → Chrome CLI → soffice → cupsfilter）全部移除
- **`exportTextNode` 改为只写 .html**：零依赖，直接 `writeFile`。节点 `file` 字段从 `<id>.pdf` 变为 `<id>.html`
- **`package.json` 移除 `puppeteer-core`**：`dependencies` 清空（本插件现在零运行时依赖）
- **`smoke-pdf` → `smoke-text-export`**：改测 .html 导出链路（20 项断言：文件存在、是完整 HTML、markdown 渲染、表格渲染、`exportFiles:false` 跳过、无 PDF 残留）
- **`TEXT_NODE_EXPORT_PDF` → `TEXT_NODE_EXPORT_DELIVERABLE`**：名字不再暗示格式
- 文档（README / USER-MANUAL / channel-delivery）同步：飞书送达的文本产物从 PDF 变 HTML

### Unreleased — 批准账本硬化：账本必须能证明「人答过」

> 问题：`canvas_approve` 的账本只有 `by:'canvas_approve'` 一个来源，没有 ask 引用、没有渠道签名——门只防「忘了调工具」，不防「没问过人」。实测会话：策略切到 `never` 后 AI 自批 4 次（note 甚至写「用户已关闭交互确认，由 AI 代为落账」），插件照收；审计 A1 只数 `ask_user_question` 调用、不校验答案，无视频时 A2/A3/A5 真空判 ✓，给出 6/8 的错觉。另有覆盖写 bug：`assets` 批准整表覆盖，批第二张卡时把刚批过的第一张挤出账本，deny 文案还把它伪装成「先出锁定选项卡」。设计稿：[`docs/open-issues.md`](docs/open-issues.md) 的批准账本条目。

- **`canvas_approve` 绑定人工问询凭据**：新增 `tools/post-execute` 监听器，把每次 `ask_user_question` 的**已答复结果**（问题 / 选项 / 用户选择）落进 `project.askLedger`；`canvas_approve` 现在必须绑定一条「主体匹配 + 答复为锁定/批准 + 晚于这一版产物」的 ask，否则拒绝，并分流说明是「没问过人 / 问了没答 / 答的不是批准 / 确认早于这一版」。`askId` 可选（模型看不到自己的 callId，缺省自动绑定最近一条；显式传入会校验存在性与主体）。`unattended:true` 是**唯一自批通道**：账本记 `autoApproved`，`audit:session --strict` 判红并 exit 2。
- **`assets` / `clips` / `blockout` 改合并写**：逐节点记 `nodeAsks`（各自绑定的 ask），批第二张卡不再挤掉第一张；重出卡 / 换媒体只摘掉该节点的凭据，其余保留。顺带修掉 `canvas_add_media` 换卡时整表清空批准的同类问题。
- **批准有效性新增「人工凭据」维度**：`approvalIsCurrent` / `approvedAssetIds` 要求每个节点都有 `nodeAsks` 凭据；旧账本（无 askId/nodeAsks）判为「账本不完整」，按提示重新出一次选项卡即可恢复——**不需要重做产物**。节点新增 `updatedAt`：重出卡 / 换媒体会刷新它，**旧确认不能给重出后的新画面背书**（否则「确认后再重出」能借旧 ask 蒙过门）。
- **deny 文案分流**（`approvalPatchHint`）：区分 missing（没问过人）/ stale（配置版本变了）/ no-proof（旧账本或自批）/ 内容或节点集合变了，不再把账本损坏伪装成「没问过人」。
- **审计器硬化**：A1/A2 改为「ask 已答复且选择为批准」；无对应产物时改 SKIP（打印 `-`、不计入分母）；新增 A7「批准账本有人工凭据」（读 `canvas/<sid>/project.json`，逐 target 核 askId/nodeAsks 是否落在本会话且答复为批准；`autoApproved` 判红）；`--strict` 对 critical 项 exit 2；保留「找不到会话 exit 2」与 `--json`。
- **`canvas_get_state`**：`approvals` 摘要新增 `autoApproved` / `hasAskProof`，一眼看出账本是不是靠自批撑起来的。
- **试运行（dry-run）同步支持人工确认**：`user` 步骤可带 `ask`（问题 + 用户选择），引擎用插件自己的 `tools/post-execute` 监听器落进 `project.askLedger`，后续 `canvas_approve` 在沙箱里走**同一套**人证校验；不写 `ask` 的 user 步骤只留痕、不会让批准过门。`scenario-format.md` / JSON Schema 同步；`smoke-skill-dryrun` 108→112（新增 1b 组断言）。
- **CAM / 白模脚本**：`parseCam` 接受 `Static` 的 5/6 token（幅度/速度可省，返回值用 `implicit` 标出补项；非 Static 仍要 7 token，报错同时给两条示例）；`blockout:still` 渲染后读回实际帧尺寸，与请求不一致时 stderr 告警并把 `requested` / `actual` / `warnings` 写进输出（不再静默交付被夹小的图）。
- **测试**：`smoke-approval-gate` 42→57（无 ask 拒绝自批、pending 不记账、重出答复拒绝、合并写、旧账本/确认过早文案、unattended 标记、显式 askId 校验）；`smoke-audit-session` 11→69（覆盖答案校验 / SKIP 不计分母 / `--strict` / A7）；`blockout-cams` selftest 16→37、`blockout-still` 4→17。`smoke-blockout-gate` 补 ask 账本 fixture。

### Unreleased — 场景卡创作空间松绑：美术方向前置（STEP 3.9）+ 配方 v2 + `asset_kind`

> 问题：`blockout3d` 下场景卡从白模代表帧 i2i 派生，几何一致了，但配方把改动范围限成 retexture（"Change only the surface and light"）、一张广角代表帧通吃全场带来景别污染、卡一进批准账本改卡就贵——三条叠起来，成片场景死板。取证还发现：几何权威本来就不在卡上（`<Video 1>` 白模 + 地理卡蓝图 + geographyGate/spaceGate 三重锁定），卡是冗余的第二道锁；且 `image.image2image` 是 policy=follow-input——**卡的实际分辨率被代表帧钳制**，quality 图片档对卡不生效。设计稿：[`docs/scene-card-creative-freedom-plan.md`](docs/scene-card-creative-freedom-plan.md)。
> 做法：几何锁还给几何通道，创作自由前置到批准之前。

- **新增 `asset_kind` 入参**（`comfy_generate_image` / `comfy_render` 图片能力）：`character|scene|prop` = 契约产物（进 `approvals.assets`）；**`none` = 非契约产物**（美术方向卡、色彩脚本等）——不进批准账本、不受逐张锁定批准门约束、不入库。显式声明优先于标题/分组正则（措辞不再是门契约）；重出同一 nodeId 漏传时继承该节点上次声明（params 记账 + 回写不翻转）。`scripts/smoke-approval-gate.mjs` +12 断言（30→42）。
- **story 新增 STEP 3.9 美术方向前置**：新建场景卡前每场出 **4 张 fast t2i 方向卡**（`asset_kind='none'`，两轴差异：时段×天气光态 / 美术浓度；**禁止 i2i**——实验 2 实测构图压不住源图）→ 对比板 4 选 1（可混合，上限 1 轮；可跳过）→「美术方向定稿」文本 → STEP 4 定稿卡的 ART DIRECTION 段逐字来源。成本 ~24s/场，对照一次改卡连锁重渲（balanced ~166s/镜）。分组新增 `scene art direction`（story 十一个分组；production / runbook / single-film-mode / USER-MANUAL 同步）。委托模式并入 G-A 总览卡的附加问题，不新增人工卡。
- **`blockout-3d` §7 配方 v2**：HARD LOCK 正面清单（只锁建筑构件与开口）+ ART DIRECTION 带最低数量的必交付任务（材质 ≥3 / 光源 ≥3 / 陈设 ≥4）+ 灰调"点名 + 正向替代"；写明放松前提（该镜必须传白模 `ref_videos`，L1 无白模仍锁死）。**story STEP 4 自检新增第 3 项「美术交付完整度」**（防"合格但死板"退化成橡皮章）。
- **代表帧尺寸修复**：`blockout:still` 的 `--width/--height` 从写死 1344×768 改为**按 STEP 0 图片档位默认目标面积 × 画布比例反解**（balanced≈1.03MP、quality≈2.36MP）——i2i 跟随参考图，不修这条 quality 档永远到不了卡上。`blockout-3d` §3.3 拆分白模视频尺寸（逐像素同档位）与代表帧尺寸（图片档位面积口径）。
- **dryrun fixture 扩到 40 步**：STEP 3.9 五步（含反向护栏：**同一未锁状态下 `asset_kind='none'` 放行、漏声明+标题含「场景卡」deny**——豁免来自声明不来自措辞，经真 pre-execute 门验证）+ checks C33–C35。
- 已知遗留（非本次改动引入，`npm run smoke` 可见）：`verify-h3-variants` 3 项失败——多数 balanced 清单没有 `OpenH3SaveRefinedLatent`（仅 5 个 solattn/solvae 清单有）；与本次无关，B 方案交接照常按 handoff=video 回退。

### Unreleased — Skill 自动调试工具：试运行（dry-run）+ 假 ComfyUI

> 问题：skill 是纯文本契约，改完不知道「按字面执行还能不能过门」；真跑一遍要烧采样。于是「参数名写错被静默忽略」「漏了 `canvas_approve`」「门没按文档生效」这几类坏法，只能等真渲染才暴露。
> 做法：把 skill 的每个 STEP **降维成场景 JSON**（一句指令 = 一次具体工具调用 / 用户选择），在一次性沙箱里用**真插件工具 + 真 pre-execute 门**跑一遍；只把 ComfyUI 采样、ffmpeg 编码、媒体字节换成假的。

- **新增 `scripts/skill-dryrun.mjs` + `scripts/skill-dryrun/`**：场景装载/校验（`${var}` 插值、`save` 记账、exit 2 报场景错）、按真实 waterfall 顺序跑全部 `tools/pre-execute` 门、复刻宿主的参数校验（required / 类型 / 枚举；`additionalProperties` 开放的未知参数单独记 `unknown-arg`）、逐步骤对账 `expect`、跨步骤 `checks`（节点 / 批准 / settings / trace / 文件 / 提示词库 / 覆盖 / 隔离）、覆盖度（`## STEP n` ↔ `source`）、`report.json` + `report.md`。CLI：`--list-steps` / `--list-tools` / `--scaffold` / `--json` / `--out` / `--force-clean`；退出码 0 pass、1 有 blocker/major、2 用法或场景错。
- **新增 `scripts/lib/mock-comfy-core.mjs`**：把实验用假 ComfyUI 抽成可复用内核——`/prompt` 收完整 graph，`/history` 立即 completed，`/view` 返回**按 graph 推导**的假媒体（PNG 真尺寸；MP4 有 ftyp+moov，`probeMp4` 能读出宽高/帧数/时长/音轨；WAV 静音），上传落盘并回真实文件名（`LoadVideo.file` 对得上），端口 0 避免冲突。`scripts/experiment/mock-comfy.mjs` 改为薄 CLI（行为与 trace 格式不变，`npm run experiment:selftest` 仍 7/7 变异杀死）。
- **新增 `scripts/skill-check.mjs`**（静态、零执行）：front-matter / `meta.yaml` 必备键 / manifest；工具名与参数名对照真实注册表（未知工具给最近名提示）；字面调用里的枚举；`references/` 死链（跨 skill 引用降为 info）；STEP 重复与跳号；描述预算与触发词；`--json` / `--selftest`（28 项）。全仓 13 个 skill 无 blocker/major，单 skill < 160ms。
- **新增 `skills/skill-dryrun-debugger/`**：agent 侧流程（STEP 0 定范围 → 静态检查 → 造场景 → 试运行 → **三方归因**（skill bug / 场景 bug / 插件 bug）→ 报告与可选修复 → 回归），含 `references/scenario-format.md`（字段 / 插值 / expect / check 词表 / 两个可跑示例）与 `references/findings-and-triage.md`（严重级、finding code、决策表、补丁写法）。插件启动时随其它自带 skill 一起分发。
- **新增 `schemas/skill-dryrun-scenario.schema.json`、`docs/skill-dryrun-debugger.md`、`scripts/fixtures/skill-dryrun/`（story 35 步全流程 + video 最小 + 角色卡版本回退回归）、`docs/skill-dryrun-first-run.md`**（首次运行结论：5 条 skill 文档漂移、5 道批准门/计划门/H3 门/spaceGate 的实测正面结论、本轮不验证清单）。
- **隔离从纪律变成可断言**：`DSH_SVS_DRYRUN=1` 关闭本地 ffmpeg 探测（假 MP4 没有码流）与文本节点 PDF/HTML 导出（puppeteer 每个节点 3–4s，交付件不属于门禁正确性）；`DSH_SVS_SKILL_INSTALL=off` 让试运行不碰 `~/.dsh/skills`；`--out` 落在当前工作区且只清理带 `.skill-dryrun-sandbox` 标记的目录。`no-real-comfy` check 自证「URL 指向进程内假 server + ffmpeg 被关」。
- **测试**：`scripts/smoke-skill-dryrun.mjs` 105 条断言（happy / 未知工具 / 未知参数 / 非法枚举 / 缺必填 / 门未生效 / 期望拒绝 / 覆盖失败 / exit 2 / `--json` 纯净 / 隔离 / 假媒体 probe / optional 降级 / 并发），已并入 `npm run smoke`；实测 story 全流程 fixture 3.5s（35 步 / 9 次假采样 / 8 次门禁拒绝），video fixture 3.0s，回归套件 12.4s。

### Unreleased — Topview 依赖解析与 `topview:doctor`

> 回答「Topview Builder 是否全局安装、怎么调用」：此前脚本默认裸调 `topview-3d-cli`，只有当前仓库的 `.tmp-topview/venv` 能跑；换工作区 / 清理临时目录后必然找不到。

- **新增 `lib/topview.js`**：CLI 解析顺序 `TOPVIEW_CLI` → `PATH` → `~/.local/share/topview-3d-cli/venv/bin/`（Windows `%LOCALAPPDATA%`）→ 仓库 `.tmp-topview/venv/bin/`；`director-cli`（相机 bake）解析 `TOPVIEW_DIRECTOR_CLI` → 仓库 `.tmp-topview/.../editor/packages/director-cli/cli.mjs`。显式 env 指向不存在的文件会报错，不静默回退。
- **`npm run topview:doctor`**：打印解析到的 CLI / director-cli 路径与来源、CLI 版本、官方 `doctor --json`（Python / Node / runtime / assets / Playwright / Chromium / pnpm）；支持 `--json` 与 `--selftest`（11 项）。
- **六个 blockout 脚本改用解析器**：不再假设 `topview-3d-cli` 在 PATH；`blockout:cams` 的 `bake` 也走解析器。只有 CLI、没有 director-cli 时，场景 / 代表帧 / 白模视频仍可用，相机运镜不可用（脚本会显式报错）。
- **文档**：`blockout-3d` skill §2 给出共享安装、`TOPVIEW_CLI` / `TOPVIEW_DIRECTOR_CLI` 与软链写法；USER-MANUAL 同步说明。安装需**完整 checkout**（`scripts/install.sh`），pip 包不含 Node bake。
- **测试**：`topview-doctor --selftest` 11 项并入 `npm run smoke` 链。

### Unreleased — 修复新会话绕过 STEP 3.8、先生成场景卡（blockout3d 顺序）

> 实测会话 `session-279f640c`：配置是 `blockout3d`，但 agent 在 08:59 先生成了 3 张场景卡，09:02 才补「空间地理卡」——走回了旧流程。

- **根因 1（skill 漏项）**：单片规格卡清单只有 13 项，**漏了 `storyboardMode`**；agent 未问用户、默认写了 `text`，随后直接进 STEP 4。用户后来在画布「⚙ 配置」改成 `blockout3d`，但 agent 没有重读 state。
- **根因 2（无进门复核）**：STEP 3.8 / 4 / 5 / 6 没有「先 `canvas_get_state()` 复核」的硬要求；用户中途改配置后，agent 仍沿用 STEP 0 的旧决定。
- **skill 修复**：单片规格卡 13 → **14 项**，新增「分镜模式（必须问，不许 AI 默认）」；STEP 3.8 / 4 / 5 / 6 进门先读 `storyboardMode` 并按当前值分支；STEP 4 发现 `blockout3d` 但 3.8 未完成 → **停下回 3.8**；说明「只改 state 文字不算切换」。
- **插件修复**：新增 **R13 · blockout3d 顺序门**——`storyboardMode='blockout3d'` 且「空间地理卡」里没有 ```json 3D 蓝图（`boxes/cylinders/actors`）时：① **场景卡图片生成直接 deny**（配置门，硬门，不走「连续 deny 3 次降级」）；② **写七列镜头表直接拒绝**（`canvas_write_node` 返回错误），避免绕过 3.8 继续推进。两处都给出 STEP 3.8 的修法；逃生阀 `DSH_SVS_BLOCKOUT_ORDER_GATE=off`（或整体 `DSH_SVS_CONFIG_GATE=off`）。
- **测试**：`smoke-blockout-gate` 新增顺序门 9 项（场景卡 7 + 镜头表 2）；`smoke-config-gate` 33 项（含硬门 5 项）；`smoke-skill-contract` 新增「14 张规格卡 / 分镜模式 / 进门读配置」3 项，当前 **89 通过 / 0 失败**。

### Unreleased — 3D 白模能力拆分为 `blockout-3d` skill · 契约、lint 与执行闭环（P0+P1+P2）

> 3D 白模从「story 正文里的一串命令」抽成独立的能力 skill：片型流程仍归 `story-short-generator`（SSG），3D 的构建 / 检查 / 产物契约归 `blockout-3d`。SSG 只保留加载点与门。

- **新增 `skills/blockout-3d/`**：能力型 skill（frontmatter + meta.yaml），拥有 3D 蓝图契约（含 `staging` 机位）、建场（先 set、后 cast）、无人物代表帧、CAM → 相机与运镜、逐镜白模视频、数值 / 视觉检查、产物字段（`params.blockout / shotId / documentSha256 / sceneSeq`）、失效链与失败降级。明确**不拥有**镜头表、人工门、批准、tier 与画布 / 生成工具契约。
- **官方知识 vendor（只读）**：`references/official/` 收录 `layout / add-character / add-prop / asset-selection / pose / camera / checks / edit / doctor-browser` 9 份 + `NOTICE.md`（上游 0.1.8、Apache-2.0、CC-BY 署名）。**不收录**官方 `SKILL.md` / `generate.md` / `video-prompt.md`（阶段边界与外呼生成和本插件门冲突）。
- **`blockout:build` 支持 set / cast 分阶段**：新增 `--no-actors`（只建墙 / 开口 / 地标 / 道具 + 鸟瞰）与 `--only-actors`（只加人物 + 姿势），让「代表帧必须无人物」可执行；`--no-actors` 与 `--only-actors` 互斥，自测从 29 增至 31 项。
- **SSG 瘦身**：STEP 3.8 / STEP 4 的 L2 / STEP 6.0–6.1 改为「加载 `blockout-3d` + 本步判据」，移除内联命令与 bake 坑；工具表改指向新 skill。SSG 正文净减约 1.7 KB，3D 规则单源到新 skill。L2 补上实验 2 结论（灰调不外泄；真正的风险是卡把景别带进生成）。
- **P1 契约 lint**：`smoke-skill-contract` 新增 26 条断言——SSG 有显式加载点且不再内联 `npm run blockout:` / `topview-3d-cli` / bake 坑；新 skill 必备章节、路由词、描述长度、正文行数、meta 版本与来源、降级声明齐全；黑名单禁止实现名 / 工作流 id / 门号 / `canvas_*` / `comfy_*` / 七列复述；9 份 vendor 与 NOTICE 在位，且未收录会冲突的三份。当前 **87 通过 / 0 失败**。
- **流程位置不变**：分镜模式仍由 STEP 0 的 `storyboardMode` 决定；白模批准仍由插件门账（`canvas_approve(target='blockout')`）承担；片型 skill 不新增人工门。
- **P2 执行闭环（2026-11-20）**：
  - **本地媒体 → 画布**：新增工具 `canvas_add_media`（工作区内图片 / 视频 / 音频 → 同 kind 画布节点，默认拷贝进 `canvas/<sid>/`；`params` 可带 `blockout/shotId/documentSha256`）。带路径越界 / 扩展名 / 512MB / kind 不一致校验；替换节点会失效对应批准（blockout / clips / assets）。`smoke-canvas-media` 19 项。
  - **`staging` 机位落地**：`lib/blockout.js` 解析 `lens/height/from/lookAt`，生成 `cam-staging`（`from` 支持 `[x,z]` 或八方位；`lookAt` 支持地标 id / `[x,y,z]`，未知 id 给 warning）；`blockout:build` 自动带该相机。自测 31 → 47 项。
  - **代表帧脚本**：`npm run blockout:still`（渲 `cam-staging` 单帧；`--out` 落盘），配合 `canvas_add_media` 一键登记为 `role=scene_plate`。
  - **人物根位移**：`npm run blockout:actors`（`<nodeId>:<x0>,<z0>:<x1>,<z1>:<yaw0>,<yaw1>:<start>-<end>:<easing>` → `director.fcurves.set` 的 x/z + yaw 曲线；`linear/bezier`；带 `expectedSceneSequence`）。自测 22 项；实测 `document apply` 后 `sceneSequence+1`、首末帧人物位置改变。
  - **检查门**：`npm run blockout:check`（`evaluate` + `inspect views`，分级阻断：非有限 / scale 非正 / 道具穿地 / `MESH_BELOW_GROUND` / render 失败 / blank / stale；地板共面与 `ORIGIN_OUTSIDE_FRUSTUM` 只 warning），输出带 `sceneSequence` 与 `documentSha256` 的 JSON 报告；`blockout:film --check-report` 校验 `ok / project / sceneSequence / documentSha256` 后才渲（过期报告被拒；`--session` 生产渲染不带报告直接拒绝）。自测 13 + 25 项。
  - **场景指纹**：`lib/blockout.js` 新增 `documentFingerprint`（对 `document get` 的 `{sceneSequence, document, fcurves}` 做 sha256）；`blockout:check` / `still` / `film` 三处输出同一个 sha，写进节点 params 后批准才能区分重渲前后。
  - **skill 同步**：§4.2 改用 `blockout:still` + `canvas_add_media`；§4.5 先 `blockout:check` 再 `blockout:film --check-report`；§4.6 改用 `blockout:actors`；§6 产物契约写明登记方式；「已知缺口」收缩为动作库 / 蓝图 schema / 像素级无人物判定。
- **剩余缺口**：动作库（肢体动画）、蓝图独立 JSON Schema、代表帧「无人物」的像素级硬判定——已写进新 skill 的「剩余缺口」。

### Unreleased — `story-short-generator` 3.13.0 · 多镜循环实测与 skill 流程修正

> 3 镜实测跑通「蓝图 → 场景 → 白模 → 确认 → 生成 → 拼接」，并据此修正 skill 流程文本。

- **STEP 6.2 改用一键脚本** `npm run blockout:cams`（add_camera → bake → **重定向成精确米数** → apply）。原文本指引手工 bake，实测两个坑：① `distance` 是相对倍率不是米（×3.9）且相机沿视线会掉高，`mid` 幅度写 1.4 实际推 5.3m **穿进人物**；② **提前结束 clip 相机会弹回基础位姿**（3.6s 后画面瞬回起点），`settle` 必须靠「clip 覆盖全镜 + 关键帧 70% 收住」。`cam-to-topview` 降级为「只查参数/自测」。
- **多镜循环实测结论**：P0 链审计抓到 2 处**计划层**措辞不可比（S01「同一位置」vs S02「距窗 1.1m」）；门 3 自检抓到 1 处**生成层**偏离（S03 相机穿过人物、窗后身影正对镜头）→ 加 prompt 构图锁后同 nodeId 重渲通过。两层各管各的，没有互相掩盖。
- **已知限制**：Topview 无动作库，人物只能静态姿势 + 整体位移 ⇒ 镜头表 `IN → OUT` 的位置字段必须与白模一致（否则 P0 判 field-change），"走过去"只能由相机推近表达。
- **待办**：`brand-promo-video-generator` / `short-drama-series-production` 尚未接入 `storyboardMode=blockout3d`；skill 流程仍未在新会话里由 agent 自主走通一次。

### Unreleased — 3D 白模视频作为第一路径 · `ref_videos` · `storyboardMode=blockout3d`

> **本版重点**：把「3D 白模视频」做成可分镜模式、可批准、可拦截的一等产物，并补上它进生成所需的最后一块地基——插件此前**完全不支持** `ref_videos`。A/B/AB 三臂实测显示：同一灰盒下，参考视频路线（A）在**人物接地**上明显优于 depth 控制（B），两者叠加（AB）反而最差——因为语义冲突的条件会互相污染。

#### 生成能力

- **参考视频 `ref_videos`（新）**：`comfy_generate_video` / `comfy_render` 接受 `ref_video_nodes`（画布视频节点或 `clip:` 资产）。清单原语 `inject: video` 支持 `via: node`，`ref_videos` 的输入是 **IMAGE 帧序列**，因此由清单声明 `LoadVideo → preprocess[GetVideoComponents] → ref_videos.ref_video_N`；28 份 ref2v 清单统一加该注入点（max 3）。
- 校验：≤3 段、每段 2–15s（**以文件实测时长为准**——白模视频是抽样渲帧后补帧的，节点的 `frames` 是取样数不是时长）；与 `first_frame_node` / `last_frame_node` 互斥（i2v 无该注入点）；prompt 未写 `<Video N>` 时 warning。
- 实测：`e2e-ref-video` balanced 124 帧 295s → 1344×768 / 6.7MB，构图完全跟随白模。

#### 3D 白模路径

- **分镜模式** `storyboardMode = text | pencil | blockout3d`（默认 `text`，历史项目零回归）；`canvas_set_state` / ⚙ 配置 / 顶栏摘要可见。
- **`lib/cam.js`**：CAM 行（`camera-direction` 的 7 token）→ Topview 相机与运镜参数。焦段→垂直 fov、景别→机位距离、高度→相机 y、运动→内置预设（20 → 18 有对应，`RollCW/RollCCW` 诚实降级）、幅度→位移、收尾→运动占镜头比例。`npm run spatial:cam`。
- **`lib/blockout.js` + `scripts/blockout-build.mjs`**：地理卡里的 3D 蓝图（json 围栏块）→ Topview `node batch`；自动补**鸟瞰检视机位**并按官方公式反解高度。`npm run blockout:build`。
- **`scripts/blockout-film.mjs`**：按每批 ≤9 帧（Topview 硬上限）渲帧 → 反解编码帧率 → 24fps mp4。`npm run blockout:film`。
- **批准与门**：`canvas_approve(target='blockout')`（只接受 `params.blockout=true` 且带镜头号的视频）；`storyboardMode=blockout3d` 时 Sxx 生成前要求本镜白模节点 + 白模批准，**批准哈希覆盖 `documentSha256 + sceneSeq`**——改了场景没重渲，旧批准自动作废。

#### skill

- `story-short-generator` STEP 6 加第三个分镜模式与 6.0–6.4 循环（蓝图 → 建场景 → CAM → 渲白模 → 自检 → 门 2.6 确认），并明确「改的是计划不是白模」；STEP 7 补 `ref_video_nodes` 用法（`<Video 1>` 声明 + Reference lock、与首末帧互斥、参考视频是软约束）。

#### 测试

新增 `smoke-ref-video` 20 / `smoke-blockout-gate` 30 / `cam-to-topview --selftest` 28 / `blockout-build --selftest` 29 / `blockout-film --selftest` 20；`e2e-ref-video` 与 `e2e-blockout-loop` 真调 ComfyUI 跑通（295s / 镜）。

#### 文档

`docs/blockout3d-first-path-design.md`（§11 CAM 映射、§12 Topview 五段流程拆解、§13 场景构建时机、§14 落地记录）。

> **已知未做**：场景卡从 3D 派生（L2）、多镜完整循环、40 对盲测 pilot、AddGuide 帧锚点。
> **基线遗留**：`smoke-regenerate` 的 3 项失败在基线 `b93f79c` 上同样存在（上一轮清单刷新去掉了 latent 存盘节点但测试未同步），非本版引入。

### Unreleased — 跨镜空间自检（位置漂移）· `spaceGate`（P0/P1/P2）· `story-short-generator` 3.12.0

> **本版重点**：修一个结构性问题——每镜只跟**自己的计划**比，没有任何一步拿「上一镜实际末帧」去对「本镜实际首帧」，所以「上一镜人在台阶上、下一镜突然在台阶下」时两镜都能 pass。方案不是加更强的图分析，而是补**可对账的空间状态**与**一次成对自检**；生成能力不变。

- **P0（skill 文案，0 行生成代码）**：`story-short-generator` 镜头表表头新增 `space:` 词典与 `space-checkpoints`；`参考锚点.人物位置` 扩成 `IN → OUT`（层级/站立面、点名地标相对区域、朝向、手持道具）；STEP 5.5 第 4/6 项就地扩写（仍 14 项）；STEP 6 空间锚点卡；STEP 7 prompt 起点写 `IN`、末秒写 `OUT`（正向陈述）；门 3 第 1 项加**跨镜空间对账**六问（支撑面 / 地标序 / 踏步数 / 朝向 / 景深 / 机位高度）、三态结论（一致 / 计划内变化 / 计划外跳变）与 `UNEVIDENCED` 规则；修复梯度 R0–R5（重剪 → 改续接 → 首帧锚定 → 锚点重渲 → 改表 → 转场）；STEP 8 终检加 `空间对账：<对数> 对 / <计划外跳变> 例（已修 <K>）`。品牌片六列与系列集制作包同步轻量适配（不改 schema / 不加列）。
- **P1（代码门，默认关）**：`RECORD_CHECK_KEYS += 'space'`；新增项目设置 `spaceGate`（默认 `false`，`canvas_set_state` / ⚙ 配置 / 配置卡三处可见）；`parseShotTableContent` 读「续接」列 → `continuityIntent`；`extract_frame` 给帧节点写 `sourceVideo / frameIndex / shotId`；`canvas_record_check` 在 `spaceGate` 开启且同场景 `接 S0x` / `硬切` 镜判 `pass` 时，强制要求 `checks.space` + `frames` 里有出自上一镜的抽帧（记 `params.selfCheck.spacePair`），`space='na'` 必须 notes 写 `UNEVIDENCED`。历史项目零回归（关闭即旧行为；`起链` / `锚定` / 转场镜豁免）。
- **P2（审计脚本，不作 pass/fail 权威）**：`scripts/spatial-ledger.mjs` 只读镜头表文字计划，逐对分类 match / zone-change / field-change / missing / reset（`--json` / `--selftest`）；`scripts/spatial-probe.py` 多尺度地标模板匹配，任一侧 score < 0.5 报 `UNEVIDENCED`（`--selftest`）。Perspective Fields / DUSt3R 仍为研究项。
- **测试**：新增 `scripts/smoke-space-gate.mjs`（47 项）；`smoke-shot-gate` 56 / `smoke-plan-gate` 39 / `smoke-config-card` 32 / `smoke-skill-contract` 61 / `preview-config-panel` 11 全绿；`spatial-ledger --selftest` 15 / `spatial-probe --selftest` 11。
- **文档**：[`docs/position-drift-selfcheck-design.md`](docs/position-drift-selfcheck-design.md)（现状取证 / 状态机 / 六问 / 修复梯度 / 落地记录；含 40 对盲测 pilot 设计，尚未执行——`spaceGate` 建议先对新项目开启）。

### Unreleased — 运镜设计 skill `camera-direction`（按节拍与情绪设计运镜）· `story-short-generator` 3.11.0

> **本版重点**：社区的「运镜」资料把**名词层**做透了（运动类型 / 景别 / 机位 / 焦段词表遍地都是），但**决策层**几乎不存在——要么是 5 行「情绪→镜头」查表，要么是把情境 ID 锁死的漫剧爽感公式，换一部戏就废。本版新增能力 skill **`camera-direction`**：读一行镜头表（beat / 叙事功能 / 情绪 + 强度 / 空间 / 新增信息 / 时长 / 续接 / 档位 / 风格 / 画幅），按**三层确定性流程**推出全部镜头参数，输出**可机检的 `CAM:` 行** + 一句对齐 H3 官方词表的英文运动句 + 一句动机。框架内默认开启、**不加第八列、不加新人工门**，可整片关闭。

#### skill 本体（`skills/camera-direction/` · v1.0.0）

- **两种模式**：① **独立模式**——用户丢一段戏 / 一句情绪 / 一个已有 prompt，直接出运镜方案（不碰画布、不调生成工具）；② **框架内模式**——片型 skill 在镜头表阶段委托，按行产出写回的 `CAM:` 行。
- **输入契约**（`beat` / `function` / `emotion`+`intensity` / `space` / `info` / `duration` / `continuity` / `tier` / `style` / `aspect`）：缺 `info` 或缺 `duration` 时**不许猜**——回问或标 `assumed` 并在输出里注明。
- **L1 读戏**：把 beat 翻成 `INTENT = {function, arousal, valence, dominance, intimacy, info_state, focus}`—— arousal / valence / dominance / intimacy **四轴**（情绪强度是连续轴 1–5，不是离散情境 ID）加信息状态与焦点。
- **L2 选参数**：先把叙事功能映射到主运动（12 类 function → 运动候选），再由四轴细调幅度 / 速度 / 景别 / 焦段 / 机位；**时长-运动相容**表（多长的镜能承载多大变化率）与覆盖模式（对白 / 动作 / 揭示 / 转场）、竖屏 9:16 专节。
- **L3 修冲突（九条硬规则）**：一镜一主动运动、景别阶梯（禁连续同景别同机位）、时长相容、180° 轴、链内连续（续接镜的起幅必须接上一镜落幅）、档位 / 风格 / 竖屏约束、`Static` 占比下限与 `large+fast` 仅限情绪峰值等。
- **输出**：`CAM: MCU·85mm·eye·PushIn·small·slow·settle | why: B02 她确认名字，逼近=认知收拢`——token 行可机检，`why` 强制引用 beat；英文句只用**一句**（模型会跟随句首那个运动词，叠两层会融）。
- **词表对齐 H3 官方 §4.3**（`h3-prompt-writing/references/base-en.txt`）：13 个运动类型 × 幅度 2 档 × 速度 2 档，写自然英文动作句而不是标签堆；`dolly ≠ zoom`（推有视差、变焦没有）、一镜只留一个运动、负向词在 H3 里不可靠等工程注意事项也收进 references。
- **references 5 份**：`vocabulary.md`（受控词表与同义辨析）、`emotion-map.md`（轴 → 参数，开篇即声明「这不是情绪查表，是赋值表」）、`coverage.md`（对白 / 动作 / 揭示 / 转场覆盖）、`style-camera.md`（七套风格 × 运镜约束）、`examples.md`。
- **自检 E1–E6 与降级阶梯**：**E1 一镜一主运动 / E2 景别阶梯 / E3 动机闭合（`why` 含本镜 beat）/ E4 时长相容 / E5 链内连续 / E6 档位·风格·竖屏**——落在片型 skill 的镜头表自检里跑，失败按阶梯降幅度 / 降速度 / 换运动，**不重复提交同一请求**。

#### 集成（`story-short-generator` 3.9.0 → 3.11.0）

- **STEP 5 委托**：填镜头表前加载一次，`CAM:` 写进「镜头描述」单元格**第二行**（`剧本依据` 之后、`Per-Second Directives` 之前）；七列结构不变。
- **STEP 5.5 加六项运镜检查**（E1–E6），与既有十四项**打同一个自检戳**，不新增人工确认卡。
- **分镜不另写一版**：空间锚点卡后的「镜头语法」必须与表格 `CAM:` 行**逐字一致**；`h3-prompt-writing` 只决定这句放在 `[Shot N]` 的哪、怎么断句，**不改运动语义**，也不许在 `detailed_description` 里另起运镜段落或写第二个运动。
- **开关**：项目简报写 `camera: camera-direction@<ver>` 与表头 provenance；关掉时写 `camera: none`，退回散文级运镜要求（不停线、不降级生产）；**旧版插件里没有该 skill 时自动跳过 CAM 行**，不阻塞生产。没有独立 `state` 字段承载它——项目简报是唯一开关（改开关会让 `shotTable` 与下游批准失效，需重跑 STEP 5 / 5.5）。

#### 实测（2026-11-18，11 镜）

- **方法**：每镜抽首 / 末帧人工核对；另用 OpenCV Farneback 光流在 320×180 上每 4 帧估计**背景运动**（避开主体），取中位数 |dx|/|dy|——静机位应 ≈0.00，机位运动显著 >0。这是「运镜到底动没动」的客观代理，不是画质评分。
- **A/B（3 拍 × 2 臂 · 同 seed=7701 · balanced · 124 帧）**：散文臂中位光流 **≈0.00**；CAM 臂三条全部被执行——B01 `PushIn·small·slow` dx 0.02→0.35 / dy 0.02→0.34；B02 `TiltDown·small·slow` dy −0.60→−1.72（首帧胸以上 → 末帧筐与照片占主体）；B03 `PullOut·large·slow` dy −0.08→−0.72、dx ±0.33（后移+下移，空厨房收尾）。**6/6 自检通过，失败率未劣化**。
- **竖屏 9:16（fast · text-only · 3 镜）**：`PushIn·small·slow` 与 `PedestalUp·small·slow` 成立；**`TruckR·large·fast` 的失败模式不是「出画」而是「空间被重造」**（窗从左跑到右、厨房整体换了一套）⇒ E6 改为直接拒 `Truck/Pan·large`；降幅成 `small+slow` 后布局一致、主体留画内。
- **风格（fast · text-only · 9:16 · 2 镜）**：水墨 + `PushIn·small·slow` 质感成立、无书法题款；水墨 + `ShakeStrong` 背景光流 |dx|=0.84（对照 0.00）且质感未破 ⇒ 原「禁 Shake」降为「慎用」。
- **局限照实**：A/B 只有 3 对；风格只测水墨；光流只能证明「机位动了」，**不能证明运动好看 / 平滑**（审美仍需人看片）；未测续接链内的运镜（本实验全用硬切隔离变量）。
- 调研与设计全文：[`docs/camera-direction-design.md`](docs/camera-direction-design.md)（470 行：英 / 中社区调研逐条判断、三层流程、E1–E6、A/B 方法与局限）。

### Unreleased — 角色卡单版化 + fast 参考图规则按实测收敛

- 角色卡按 STEP 0 选择**只出一版**（single / three），不再强制两版、不再用 `image_crop` 派生单视图；需要另一版时用 i2i 派生。
- **`fast` 不再禁止三视图**；同时**废弃非 Pika 的 ref2v fast 清单**（`ref2v-fast` / `-ctx-fast` / `-ctx-fast-solvae`）——实测：Pika fast 三视图 3/3 单角色，非 Pika fast 3/4 出现多角色副本。
- 门禁：删除 `fast+三视图` 的三处硬拦截（normalize、镜头表门、配置门 R2/R3、resolver 抛错）；`characterCardVariant` / `ref_variant` 变偏好，缺版本按现有卡回退 + warning。
- **文案统一（2026-11-18）**：代码门下线后，skill 正文 / `asset-catalog.md` / `reference-image-contract.md` / 七套风格文件 / `short-drama-series-production` / `lib/index.js` 的工具契约文案仍残留「fast 强制单视图 / G-ref 不通过就停线 / 两版裁切」；现统一为「`fast` 可用 `three`（Pika 系），多主体参考图渲后抽帧自检，**不停线、不出选项卡、不 deny**」，并清掉「每个角色先出三视图再裁单视图」的旧描述。另删除死代码 `threeViewRefIds()` 与 `canvas_set_state` 的假警告（原文声称会自动改单视图，实际没有赋值）。
- 冒烟：manifest / render / tools / plan-gate / config-gate / tier-resolution / skill-contract 全绿。

### Unreleased — 图片「档位 × 分辨率」契约 v2（面积语义 + native 夹取 + 输入框分辨率选择）

> **本版重点**：把**分辨率**从档位里剥离成独立轴。档位只表达「用哪种实现取舍（步数/加速件）」，尺寸由 `area`（MP）/ `long_side`（px）/ 项目 `imageCanvas` / 清单 `native` 区间决定；超出实现原生区间自动夹取并给 warning。**视频本期不动**（档位含分辨率是模型网格属性，且链式续接要求同链采样尺寸一致）。

- 引擎：`computeManifestSize` 支持 longSide / area / imageCanvas / native 夹取（minArea、maxArea、preferredArea），解析顺序「显式 w/h → long_side → area → imageCanvas → modes[t].area → modes[t].longSide → resolution.default」；夹取只作用于推导尺寸，显式 w/h 只 warning。`comfy_render` / `comfy_generate_image` 新增 `area`(MP) 与 `long_side`(px)，与 width/height **互斥**（同时给报错 `size-args-conflict`）。项目设置新增 `imageCanvas`：`follow-tier`（默认）/ `area:<pixels>` / `longSide:<px>`。
- 清单：**H3-Image 收敛为 quality 单清单 + 面积轴**（`minimax-h3-image-{t2i,i2i}-quality`，默认 8.4MP，别名 2.7K / 4K / 5.5K）；qwen/flux 的 t2i 迁移为面积语义（0.59 / 1.03 / 2.36MP，16:9 输出与旧版一致），i2i 显式标 `follow-input`。
- UI：输入框出图生成条新增「分辨率」下拉（别名 + 面积双显示，实时 W×H）；给低于 native 下限的档位灰显提示。
- 行为：`follow-input` 家族（qwen/flux i2i）收到 `area`/`long_side` 时 **warning 并忽略**（输出仍跟随参考图）；H3 方形/4:3 不再产生 29.9MP / 22.4MP 的超限尺寸（自动夹到 native 区间）。
- 文档：契约见 `docs/analysis/image-tier-resolution-contract.md`；角色卡/场景卡新增**硬规格**（单主体 / 纯底 / 零文字 / 禁拼图 / 单视图取三视图正面格 / 元数据必填），写入 USER-MANUAL 与片型 skill 的自检步骤。**尺寸底线按可达性写**：qwen/flux `quality` 单视图 682×1152（≈0.79MP，已覆盖视频 1344 长边的 ref 预算）、H3-Image 4.2MP 896×1504 均可用；要短边 ≥1024 需 H3-Image 8.4MP（1290×2176）或显式宽高（超 native 只 warning）。
- 配置门（ISSUE-004）：R1「显式宽高必须等于画布比例」对**卡片类图片**放行（带 `card_variant` / `character`，或 1:1 方形）——9:16 项目从此能正常生成 16:9 三视图与 1:1 道具卡；其余图片与全部视频仍要求等于画布比例。`smoke-config-gate` 补 3 项断言（28 项全过）。
- skills 适配（v2）：`image-generate`（分辨率轴 = `area`/`long_side`/`imageCanvas`，档位≠分辨率，H3-Image 仅 `quality`，卡片尺寸与自检）、`story-short-generator` 3.10.0 → 3.11.0（STEP 3 双版本尺寸表 + `asset-catalog` / `single-film-mode` 面积口径 + 卡片硬规格）、`brand-promo-video-generator` / `short-drama-series-production`（卡片规格、单视图尺寸；H3-Image 只提供 `quality`——钉/限定到该家族时 imageTier 必须 quality，仅家族优先序指向它时会回落到别的家族该档）、`qwen-image-prompt-writing` / `h3-image-prompt-writing`（档位→面积口径、follow-input / aspect-ratio、H3-Image 只有 quality 档）。规则一律以 `comfy_list_workflows` 的默认面积 / native 区间 / policy 为准，并如实回报夹取与忽略 warning。

### Unreleased — 新增 MiniMax-H3-Image 图片家族（t2i / i2i · 4 / 8 / 16 MP）· `h3-image-prompt-writing` skill

> **已被上方「图片档位 × 分辨率契约 v2」取代（保留接入过程记录）**：H3-Image 最终收敛为 `quality` **单清单**、默认面积 8.43MP，4.04 / 16.81MP 走 `area` 覆盖——下文的三档六清单描述是当时的中间形态。

> **本版重点**：接入 **MiniMax-H3-Image**（33.1B DiT，原生 ~16MP、6 步蒸馏、CFG=1）作为图片能力的**并列实现**——`image.text2image` / `image.image2image` 各三档，换档只改**输出面积**（≈4 / 8 / 16 MP）。默认图片家族**不变**（`preferred` 未动，仍是现配置的 qwen；仓库无配置时按 id 升序落到 FLUX），切到 H3-Image 是**配置面**的事（设置页「图片档位」或 `preferred` 顺序）。**前置：ComfyUI ≥ v0.45.0**（`MiniMaxH3ImageConditioning` 是 0.45.0 新增节点），旧版会在 `comfy_list_workflows` 里如实标「缺节点」而不是跑错。

#### 清单（6 份，纯数据面）

- 新增 `workflows/minimax-h3-image-t2i-{fast,balanced,quality}.json` 与 `workflows/minimax-h3-image-i2i-{fast,balanced,quality}.json`（生成器 `scripts/make-image-variants.mjs` 从 `scripts/image-templates/` 派生，**勿手改产物**）。
- **三档只差面积**（`modes.<tier>.longSide`，32 对齐）：`fast` **2688**（16:9 = 2688×1504 ≈ 4.04 MP）、`balanced` **3872**（3872×2176 ≈ 8.43 MP）、`quality` **5472**（5472×3072 ≈ 16.8 MP，官方 16:9 口径）。三份都声明 `aspectRatios: ["16:9","9:16","1:1","4:3","3:4"]`；尺寸照旧 = 画布比例 × 档位长边，显式 `width`/`height` 可覆盖。
- **步数固定 6**：6 步是权重里 `pdd_sigmas` 烘死的蒸馏网格，抬降步数只会偏离配方（官方模板与教程都只给 6 步）。`cfg=1` ⇒ **没有负向提示词**（负向分支不进前向），规避项必须写进正向 prompt。
- **没有 EmptyLatentImage**：`MiniMaxH3ImageConditioning` 同时产出 conditioning（输出 0）与 LATENT（输出 1，24 通道 / 16× 下采样），`width`/`height` 是它的输入 ⇒ 注入点从「latent 节点」改成这个节点；负向用 `ConditioningZeroOut(positive)` 占位。
- **一份 checkpoint 通吃 t2i 与 edit**：i2i 只是多接 `images.image_1…image_16`（`image_1` = 被编辑图，其余作身份/道具/材质/构图参考），prompt 用 `<Picture 1>…<Picture 16>` 指代；**参考图上限 16**（清单 `max: 16`，官方口径；节点 autogrow 到 100 不算承诺）。**i2i 必须接 `vae`**（节点用它把参考图编码成 reference latents）。
- **i2i 输出画幅 = 画布比例 × 本档长边**（显式 `width`/`height` 可覆盖）：官方模板在尺寸留空时跟随 `image_1`，面积上限只有 ≈5.6 MP，**到不了 8 / 16 MP 档**，所以清单强制注入尺寸。代价是输出画幅跟画布而不是严格沿用输入图。
- `estSeconds` 按 A800 80GB 实测回填：t2i **6 / 12 / 28s**（4/8/16MP，暖机），i2i **46 / 57 / 81s**（2 张参考图，成本主要是参考图 VAE 编码）。

#### 权重与版本依赖

- 新增下载只有 **DiT 20.98 GB + 图像 VAE 1.17 GB**；文本编码器**复用 H3 视频的同一颗 Qwen3-VL-32B**（`qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`，15.69 GB，`CLIPLoader type=minimax`），不必为图片链路再下一份。资产槽 `unet` / `clip` / `vae` 可用 `DSH_SVS_H3IMAGE_UNET` / `_CLIP` / `_VAE` 覆盖；加载失败时的备选是 int8 版文本编码器（`qwen3vl_32b_minimax_h3_int8_convrot`）。
- **ComfyUI 路线不需要** `pdd_fused_heads` / `pdd_config` / tokenizer / processor（Comfy-Org 重打包版已烘进单文件）；**不接 prompt expander**（不下载 PE 权重），prompt 由新 skill 写。
- `requiresNodes` 声明 `MiniMaxH3ImageConditioning` / `ConditioningZeroOut`：低版本 ComfyUI 上该实现如实置灰，不会静默换档。

#### 工具面

- **`comfy_generate_image` 支持 `ref_nodes`**：传了参考图就按 `image.image2image` 解析，不传仍是 `image.text2image`（`comfy_render` 行为不变）。多图改绘从此与 t2i 同一入口，不必再记 capability。
- 修 **图片档位 UI drift**：图片条的档位下拉与尺寸提示改为读注册表的**分档矩阵**（此前 i2i 档位下拉读「未分档清单的 mode 轴」⇒ 永远「档位读取中…」；t2i 尺寸提示回落硬编码 1344）。
- `scripts/smoke-manifest.mjs` 的图片家族断言纳入新家族（6 份清单都做结构校验）。

#### 提示词 skill

- 新增 **`h3-image-prompt-writing`**（随插件安装到 `~/.dsh/skills/`，官方 MiniMax 指南的本地适配版）：官方五步工作流 + 写作规则 + 输出格式 + 插件对接节（能力/家族路由、无负向、比例只走参数、`<Picture N>` 与 `ref_nodes` 顺序、16 张上限、零文字规则、三视图/单视图卡注意）。
- **路由**：图片实现由配置解析，`minimax-h3-image-*` 家族用本 skill，`qwen-image-21-*` 家族仍用 `qwen-image-prompt-writing`；`image-generate` 与 qwen skill 头部各加一句路由说明。
- 未搬运官方 `scripts/generate.py`（走 MiniMax API 需 key）；本地渲染统一走 `comfy_generate_image` / `comfy_render`。

#### 文档

- README / USER-MANUAL / 本文件 / `docs/workflows-catalog.md` 四处同步：图片家族表、档位表（4 / 8 / 16 MP）、附录 B 图片清单、权重与 env、工具参数、skill 表。
- 取证与方案留档：`docs/analysis/h3-image/`（`PLAN.md` / `comfy.md` / `server.md` / `plugin.md`）。

### Unreleased — 统一精修契约 v1.1：`video_refine` 单一调用面 · 命名目标分辨率 · 交付画质路由 · 成片 conform

> **本版重点**：把「**尺寸从哪来**」从实现细节提升为契约的一等公民。此前「超分」与「重生成」是两个工具、两条能力，**尺寸语义完全不同**（超分跟源片推、重生成跟清单常量），调用方必须记住「我在用哪一类」；1080p 更是「重生成能精确、超分只能 1088」。本版收敛成一个工具 **`video_refine`** + 一个能力 **`video.refine`**：调用面只说**目标分辨率**（`target`）+ **口径**（`fit`）+ **策略**（`strategy`），实现由配置解析——**同一个调用换清单不改语义**。

#### 调用面（工具 `video_refine` · 能力 `video.refine`）

- **`target`**：`720p` / `1080p` / `1440p` / `2k` / `4k`（或精确框 `1920x1080`、倍率 `2x` / `4x`）；缺省用实现默认，不猜。旧参数 `target_width` 等价于 `target={width}`（按该宽收敛、高跟源比例）。
- **`fit`**：`keep`（缺省，**保比例零裁切**——1.75:1 源要 1080p ⇒ `1920×1088`）/ `cover`（精确框 `1920×1080`，居中裁 ≤8 px）。`1920×1088` 不是偷懒，是 H3 VAE 16× + DiT `patch_size=(1,2,2)` 的 **32 网格必然**（`1080/32=33.75` 不在网格上）。
- **`strategy`**：`preserve`（缺省，**只放大、不改内容**）/ `regenerate`（**会重画**：需 `prompt`、源片 24fps、帧数在该清单声明的训练域内（默认 121–362；IC 版 113–124）、`handoff=auto|latent|video`）。**不自动跨类**——选超分清单就只超分，要重画必须显式传。
- **旧工具与旧能力保留一个 minor 版本**：`video_upscale` / `video_regenerate` 的参数表与 output schema 不变（实现为别名）。**精修类不走 `comfy_render`**——`comfy_render(capability='video.refine' | 'video.upscale' | 'video.regenerate')` 会返回指路错误（输入是画布上已有的视频，不是 prompt），必须调对应专用工具传 `video_node`。
- **配置门纳入后处理**：精修与生成一样过配置门（`project.settings` 的配置卡）。

#### 清单契约：三个正交维度

- 新增 **`refine` 块**：`output.sizing`（`factor` 源 × N / `target` 按目标渲染 / `grid` 固定命名网格）= **尺寸从哪来**；`redraw` = **会不会重画**；`chunking`（`caller` 逐帧独立可外层切 / `internal` 自带跨帧时间窗）= **显存归谁管**。网格实现另声明 `output.grids`（1080p / 1440p / 2k / 4k）与 `output.crop`（`graph` = 注入 `ImageCrop` 裁 / `builtin` = 实现内部裁 / `none` = 不能裁）。
- **与旧 `upscale` / `regenerate` 块双向互斥**；`refine` 清单**不得**声明 `resolutionLock`；注入点 `params.*.to.node` 必须在图里真实存在（加载期 fail-closed）。旧的 `upscale.sizing` / `short-side` 语义迁移期仍可读（归一化为 `target` + `shortSideOnly`）。校验 18 条断言。
- **尺寸链闭合**：新增 `lib/refine-targets.js`（命名目标表 + `parseTargetRequest`）与 `lib/refine.js`（`planRefine` 纯函数）——`target → sizing → delivery` 在**一个纯函数**里算完，目标表是**唯一真相源**（109 条断言）；`runUpscale` / `runRegenerate` 都改走 `planRefine`，解析器按 `strategy` 过滤候选。

#### 迁移与几何（grid 交付不再写死在图里）

- **preserve 5 份**（`video-upscale-x2` / `-x4` / `-seedvr2-3b` / `-relayvsr-x2` / `-relayvsr-x4`）与 **regenerate 4 份**（`open-h3-regenerate-2k` / `-solattn` / `-ic` / `-ic-solattn`）+ 1 份 latent 入口（`internal`）全部迁到 `video.refine`。
- **grid 类交付从「图里写死 crop」改成注入裁切**（`output.crop='graph'`）+ `OpenH3RegenFinish.crop` 支持 `none` ⇒ **新增 1440p / 4k 网格只是目标表加一行，不必再加一份图**。真机几何探针 9 断言（`ImageCrop` 注入、`Finish.crop=none` + 注入裁切换 1088→1080）通过。
- 重画产物带 `needsReview=true`：**不进逐镜自检门**（后处理不阻塞连拍），交付时仍要 `extract_frame` 抽帧核对身份 / 口型 / 构图 / 画面文字（skill 侧要求，不是代码强制）。

#### 交付画质路由（`settings.delivery` 第一次有代码消费）

- 目标优先级 **工具参数 > 项目配置卡 `delivery` > 实现默认**；配置卡 / 设置页 / 集制作包 schema 同步改标签：`native` / `upscale1080`（keep 1088 短边 / cover 精确 1080）/ `upscale2k`（短边 1440）/ `upscale4k`（短边 2160）/ `regen1080`（会重画）/ `regen2k` / `fps48`。`delivery` 变动会作废下游批准（破坏性配置字段）。
- 内置 skill 全量适配 1080p 精修与重生成（开场「交付规格」卡与 STEP 7 的 `video_refine` 用法）。

#### 成片统一尺寸（D5）

- `video_concat(conform='1080p'|'2k'|'1920x1080')`：按「**保比例铺满 + 居中裁**」统一到精确框（只裁不拉伸，需本机 ffmpeg）；混尺寸拼接先 **warning 不阻断**，成片阶段裁一次。
- `conform` 只接受命名目标或精确框——传倍率 / 单边会**显式报错**；无 ffmpeg 时显式报错「conform 需要本机 ffmpeg（纯节点链路没有缩放+裁切后处理）」。

#### 验收

- 1080p **四臂真机 e2e 全绿**：A `keep`（1920×1088）/ B `cover`（1920×1080）/ C SeedVR2 放大 / D `regenerate` 重画。
- `smoke-tier-resolution`、`smoke-concat-ffmpeg`（conform）等接入 `npm run smoke`；short-side e2e 契约同步更新。
- 契约全文（D1–D6 决策记录、三层边界、迁移与验收）：[`docs/unified-refine-contract.md`](docs/unified-refine-contract.md)。

### v1.20.0 — Open-H3-Regenerate-2K-IC：Ref2VA 上下文重生成（新实现 `open-h3-regenerate-2k-ic`）

> **本版重点**：上游发布 **Open-H3-Regenerate-2K-IC**——草稿不再只是「被放大的 latent」，而是**作为 Ref2VA 的参考视频留在上下文里**，用 **HyperFlow 8 步适配器**的训练网格（默认 `up3` σ0.834942 起 3 步）重画。本版把它做成 `video.refine`（`strategy="regenerate"`）下的**并列实现**，并补上上游节点包缺的采样适配器。

- **清单** `workflows/open-h3-regenerate-2k-ic.json`（24 节点 · `capability=video.refine` · `priority -35` · 非 internal，**1080p + 2K 两张网格**）：
  `LoadVideo → OpenH3ICPrepareDraft（124 帧 / 1344×768）→ OpenH3ICEncode（FP32 VAE 后验样本 + Qwen 11 帧视觉 + 参考块）→ latent ×2 → OpenH3ICTargetLatentGrid（视频 mask=1 / 编码静音音频 mask=0，任意 16px 网格）→ full Ref2VA int8 + HyperFlow + IC+Sharp 合并 LoRA → SamplerCustomAdvanced（euler，up3）→ 快解码 → 裁回真实帧数 + 接回源音轨`。
- **新节点**（本地 `deploy/` 目录里的 `comfyui-nodes/openh3-ic/ic_adapter.py`，随同目录 `provision/21-nodes.sh` 自动打进节点包；**该目录不入库，需自备**）：
  - `OpenH3ICHyperFlow`：HyperFlow 块 LoRA 经 `comfy.lora` 合并（**int8 量化基座也能用**，不直接改量化权重）+ `time_embedder` LoRA；复制未打 LoRA 的时间嵌入、叠加 `endpoint_time_embedder` 增量，安装二次时间嵌入 `base(t)+gate·(endpoint(r)−base(t))`；`DIFFUSION_MODEL` wrapper 每步从 `transformer_options["sample_sigmas"]` 求 `r = 1−σ_next`（目标行；其余行 `r=t`，与上游按 timestep 映射一致）。
  - `OpenH3ICHyperFlowSigmas`：读文件元数据的 9 点 raw 网格 × video shift 12，切 `up3` / `up4` / `hf8`（实测 `up3 = 0.834942, 0.696852, 0.468753, 0`）。
  - `OpenH3ICVideoVAELoader`：同一份 H3 视频 VAE 以 **FP32** 加载（IC 的草稿后验采样要求 FP32；生产 ComfyUI **不需要** `--fp32-vae`）。
- **节点包 pin**：`rdh9616/ComfyUI-Open-H3-Regenerate` @ `clawcus/t4-ship-ic-example-workflows-pinned-weight`（`e86e3aa`，IC 条件节点；上游 `main` 尚未合并 PR #6/#7）+ 本仓库补丁。
- **权重**（镜像 `hf-mirror.com`，进 docker 挂载卷 `models/`）：full **Ref2VA int8 34 GB**（`minimax_h3_ref2va_int8_convrot`，**必须带 `time_embedder`**，pruned 版不行）、HyperFlow 8 步 2.8 GB、IC+Sharp 合并 LoRA 9.7 GB + 50 条曲线 1.2 GB（上游 `merge_lora.py` 本地生成，matvec 相对误差 4.0e-16 / 312 模块 rank 448）、快解码器复用 `sol_h3_vae`，视频/音频 VAE、Qwen3-VL NVFP4 CLIP、latent 放大器沿用现役文件。
- **实测（A800 80GB · 121 帧 · up3 · 上游验证输入 U06）**：**1080p 1920×1080 整轮 510.2 s（整卡 ≈65/80 GiB）**、**2K 2560×1440 整轮 1000.3 s（冷启）/ 920.3 s（复跑，≈70/80 GiB）**（均含 34 GB 基座加载 / FP32 草稿编码 / 3 步采样 / 快解码）。同草稿 2K 比上一代 dense C 版（549.7 s）**慢约 1.8×**，仍比 `-ctx-quality-2k`（2120.9 s）快 2.1×。与上游发布的 `U06-ic.mp4`（caption/seed 未知，非同条件）1:1 目检：身份 / 构图 / 光照一致、细节更清楚。
- **Sol-Attn 变体** `workflows/open-h3-regenerate-2k-ic-solattn.json`（`priority -36`，不改隐式默认）：与 dense IC 逐字相同，只在 `OpenH3RegenLora` 与 `BasicGuider` 之间插原生 `BlockSparseAttention(sol-attn, tau=1.0, start_percent=0.2, min_tokens=12288, extra_tokens=256, sink_conditioning=exact_kv_and_rows)`。作用在注意力层、与 IC 的 Ref2VA packed layout 同一套 ⇒ 条件节点与端点适配零改动。**实测（A800 80GB · 121 帧 · U06）**：1080p **270.1 s**（dense 510.2 s ⇒ **1.89×**）、2K **460.2 s**（dense 920.3 s 复跑 / 1000.3 s 冷启 ⇒ **≈2.0×**）；与 dense 同 seed/同输入 2K 输出 **PSNR Y 43.49 dB、SSIM Y 0.9895 / All 0.9916**，1:1 目检无可见差。
- **分辨率**：上游 IC 支持 1080p / 2k / 4k，但上游 ComfyUI 条件节点只实现了 2K（`ic_core.validate_pair` 硬校验 `[1,24,37,90,160]`）；本仓库补了 `OpenH3ICTargetLatentGrid`（任意 16px 网格）⇒ 清单支持 **1080p 1920×1080（图内 1088 行裁 4+4）与 2K 2560×1440**。**不提供 4K**：4K 图内 3840×2176 的 token 是 2K 的 2.27×，2K 实测整卡已 ≈70/80 GiB（激活≈36 GiB + 34 GB int8 基座），单卡 80GB 放不下；上游 4K 依赖 8×H100 FSDP。要 4K 交付请 IC 出 2K 再 `video_refine(strategy="preserve")`（SeedVR2/RelayVSR，内容不变）。
- **边界（显式报错，不静默）**：竖屏不是 IC 配置（草稿先被 cover 裁到 1344×768，`OpenH3ICTargetLatentGrid` 对竖屏目标显式报错）、**113–124 真实帧 / 24fps**、必须给提示词；**会改内容**，产物仍要 `extract_frame` 抽帧核身份/口型。
- **文档与装法**：[`docs/video-regenerate.md`](docs/video-regenerate.md) §12 · 节点补丁与打包脚本在本地 `deploy/`（`comfyui-nodes/openh3-ic/`，不入库）。

### v1.19.0 — 创作批准门（approval gate）· 审计补卡片检查

> **修复**：角色卡锁定、场景卡锁定、镜头表批准、分镜批准、门 3 片段批准此前只是 SKILL.md 里的文字纪律，agent 跳过完全合法（实测会话 `ff621764`：6 张角色卡前后 0 次 ask，`audit:session` 仍 7/7）。本版把「用户已人工批准」落成 `project.approvals`，并在推进下一步前做代码硬校验。

- **新工具 `canvas_approve(target=assets|shotTable|storyboard|clips, nodeIds?, nodeId?, note?)`**：把用户的锁定/批准落账。`shotTable` 要求表顶已有 `shot-table self-check: passed` 戳；`clips` 要求片段已 `canvas_record_check(pass)`。
- **创作批准门（`tools/pre-execute`，story/series）**：出新角色卡前其他角色卡必须已批；出场景/道具卡前角色卡必须已批；写七列镜头表前资产卡必须全批；Sxx 视频前资产/镜头表/分镜必须已批；`video_concat` 前所有输入镜头必须在 `approvals.clips`。**没有连续 deny 降级**；逃生阀 `DSH_SVS_APPROVAL_GATE=off`。
- **失效规则**：批准绑定 `settings.breakingRev` 与内容哈希；重出卡 / 改表 / 改分镜 / 重渲片段会失效对应批准，破坏性配置变更清空全部批准。
- **`canvas_get_state` 返回 `approvals` 摘要**；门组新增 `approval`，并删掉声明了但从未实现的 `deliver` 死字段。
- **`audit:session` 修复**：单片模式不再 SKIP A1/A2，改为检查角色卡/场景卡确认、镜头表+分镜 ask 在首个 Sxx 视频之前；`--session` 同时识别裸 id 与 `session-` 前缀，显式 sid 找不到时 exit 2（不再静默审计最新会话）；新增 `scripts/smoke-audit-session.mjs`。

### v1.18.0 — 会话归档搬迁画布目录 · Open-H3 重生成 Sol-Attn 变体（2026-11-09）

> **本版重点：归档会话时画布不再原地积压**——配置 `archiveRoot` 后，DSH 里归档会话会把该会话的 `<工作区>/canvas/<sessionId>`（`project.json` + 全部图片/视频/音频）整体搬到归档路径（本地盘 / 外置盘 / NAS），取消归档再搬回；**不配置则与旧版本完全一致**。
>
> **另一项（可选、不改默认）**：`video.regenerate` 新增 Sol-Attn 变体 `open-h3-regenerate-2k-solattn`（2K 整轮 **2.50×**），`priority: -31`，需在设置页显式选用。

#### 会话归档 → 画布目录搬迁（`archiveRoot`）

- **背景**：DSH 的「归档会话」只写一个标记（`~/.dsh/storages/workspace.json` 的 `archivedSessionIds`），**不搬不删工作区文件**；画布媒体因此长期留在工作区。本版补上搬迁。
- **行为**：归档 → `<工作区>/canvas/<sessionId>` → `<archiveRoot>/<sessionId>/`；取消归档 → 搬回原位置。插件启动 8 秒后自动对账，设置页「立即同步归档」可手动补搬（把已归档但仍在工作区的搬出去、已取消归档但仍在归档区的搬回来）。
- **不丢数据**：跨盘（NAS / 外置盘）`rename` 失败自动退化为「拷到 `<目标>.partial-*` → 改名就位 → 删源」，中断时源目录原样保留；目标已有同名不同内容文件改名 `.dup-<时间>` 保留，**绝不覆盖**；崩溃后重放按内容一致去重；归档/取消归档均幂等。
- **竞态**：按 sessionId 串行，执行前复核 registry 现状；「归档 → 立刻取消归档」不会把刚回迁的画布再搬走；归档留 2s 稳定等待、搬后复查 3s，避开「停止并归档」的取消时序。
- **回迁体验**：`GET /canvas` 在「已取消归档但回迁未落位」时等待完成再返回，避免读到空工程（大工程从 NAS 回迁需几秒到几十秒）。
- **索引**：归档区 `.dsh-svs-archive-index.json` 记录来源工作区 / 标题 / 时间 / 大小；工作区被删后仍可兜底定位。
- **设置页**：ComfyUI → 归档 新增 `归档路径 archiveRoot`（系统目录选择器「浏览…」+ 手输）、路径探测（不存在 / 不可写）、归档区份数与最近操作、「立即同步归档」。
- **注意**：① 该路径属于**本机插件配置**，对所有工作区生效；② 改归档路径**不会**自动迁移旧归档区里的内容；③ 「浏览…」弹的是 DSH 原生对话框（`osascript` + `NSOpenPanel`），其标准文案按调用方 app bundle 选语言，**中文系统下也会显示英文**（DSH 实现所致，插件无法改其语言）；④ `archiveRoot` 留空＝不迁移，行为与旧版本完全一致。
- **配置**：`archiveRoot`（环境变量 `DSH_SVS_ARCHIVE_ROOT` 可覆盖；`DSH_SVS_ARCHIVE_SETTLE_MS` 调稳定等待）。

#### `video.regenerate`：Sol-Attn 变体（2K 整轮 2.50×）

- **清单**：`workflows/minimax-h3-regenerate-2k-solattn.json`——与 dense 版逐字相同，只在 `OpenH3RegenLora` 与 `BasicGuider` 之间插原生 `BlockSparseAttention`（sol-attn，`tau=1.0`、`start_percent=0.2`、`min_tokens=12288`）；`priority: -31`，**不改隐式默认**，设置页可显式选用。
- **实测（本机 80GB · 124 帧 · 2560×1440 · 同草稿/同 prompt/同 seed）**：3 步采样 **506.2s → 176.9s（2.86×）**，整轮 **549.7s → 220.2s（2.50×）**；`tau=1.3` 再降至 149.7s / 193.9s（3.38× / 2.84×）。
- **质量**：与 dense 输出 PSNR Y 31.2 dB / SSIM 0.930，闪烁代理 7.20 vs 7.37（没有变抖），1:1 目检无可见差；快解码器（`sol_h3_vae`）19.2s vs 原版 VAE 54.1s（2.82×）。
- 细节与复现见 [`docs/video-regenerate.md`](docs/video-regenerate.md) §11。

#### 测试 / 文档

- 新增 `scripts/smoke-archive-move.mjs`（**78 项**：迁移 / 回迁 / 幂等 / 冲突 / 崩溃重放 / 跨盘语义 / 事件联动 / 竞态 / 对账 / 路径边界），并入 `npm run smoke`。
- `scripts/smoke-client-settings.mjs` 新增 6 项：设置页「浏览…」选择、自动保存、无系统选择器环境降级。
- `scripts/smoke-regenerate.mjs` 改为**不读本机配置**（此前用户把 `video.regenerate` 的 quality 档选成 Sol-Attn 变体后，"默认仍是 dense" 的断言会失败），发布门与本机状态解耦。
- README 与 USER-MANUAL 更新（配置键 `archiveRoot` + 新增 3.5 节「会话归档与画布搬迁」）。
- 全量 `npm run smoke` 通过（与 CI 发布门同一条链路）。

### v1.17.0 — Open-H3 Regenerate 2K · RelayVSR 超分 · balanced 自动存 draft latent（2026-11-07）

> **本版重点：社区加速 / 放大技术全部「可选化」**——Pika H3 Flex 6 步、PDD 8 步、Sol-Attn 块稀疏、SeedVR2 3B、RelayVSR ×2/×4、Open-H3 Regenerate 2K、RIFE 补帧都已在注册表里，可在设置页「＋ 新增策略 / 逐档下拉」选用；**全部不改变既有默认**（`priority<0` / `internal`），缺节点 / 缺权重会如实置灰。速查表见 [社区加速与放大技术](#社区加速与放大技术2026-11-重点)。
>
> **升级须知**：① 新能力 `video.regenerate` 需自装 `ComfyUI-Open-H3-Regenerate` 节点包与对应权重（base **FL2VA** + 合并 LoRA）；② RelayVSR 需 ComfyUI 含 PR #17511 且 `comfy-kitchen ≥ 0.2.41`；③ 28 份 balanced 视频清单都新增了一个**旁路** `OpenH3SaveRefinedLatent`（可选依赖：缺包时 runner 自动摘除 + 告警，balanced 照常出片）。

#### 新能力：视频重生成 `video.regenerate`（Open-H3 Regenerate）

- **是什么**：画布上**已有的 768p 片段** + 提示词 → latent 3D 放大 → **σ0.909 起 3 步 Euler（CFG=1）** 在**目标网格**上**重画**；交付 **1080p 1920×1080** / **2K 2560×1440**（竖屏自动翻转），帧数与源片一致、**源音轨原样接回**（音频 mask σ=0，从不经过采样器）。**会改内容，不是超分**——身份 / 口型可能漂，产物必须抽帧核对。
- **契约**：清单声明 `regenerate.targets`（`graph` 32 对齐与实际渲染网格 / `delivery` 裁切后的交付尺寸，1080p 渲 1088 行再裁回）+ 训练域护栏（24fps、121–362 帧、必须有提示词）；校验器 fail-closed。图 23 节点：`PrepareDraft → VAEEncode → LatentUpscale → RefineLatent → SamplerCustomAdvanced(3 步) → Finish(裁帧/接回原音轨)`。
- **latent 交接**：28 份 balanced 清单渲染时**顺手存 draft latent**（旁路节点，不影响出片）；`video_regenerate(handoff='auto'|'latent'|'video')` 缺省 `auto`——源节点有可用 latent（文件在服务端、121–362 帧、不大于目标网格）就走 latent，否则退回视频入口并在 `handoffReason` 说明；显式 `latent` 不满足**直接报错**，不静默退。
- **实测（本机 · 124 帧 · 2K）**：**557.3s**（≈9.3min，显存峰值 ≈57GiB）——对照 `-ctx-quality-2k` 的 **2120.9s** 为 **3.8×**、`-ctx-quality-pdd2-2k` 的 1277.8s 为 **2.3×**。B 方案（latent 交接）同草稿同 seed 精修 **540.3s vs 557.2s**（快 3.0%，端到端约 4.5%），但 1:1 眼判差异很小 ⇒ B 的精修清单保持 `internal` 实验件，不替换 C。
- **短剧系列**：`delivery=regen2k`（9:16 交付 **1440×2560**，≈+150 min/集，≈3.2× 原生；**整季同一路线、不混**）；样片集对照卡新增「2K 重生成」一臂。
- 文档：[`docs/video-regenerate.md`](docs/video-regenerate.md)（契约 / 图 / 护栏 / A/B / 装法）· 调研 [`docs/research/open-h3-regenerate-2k.md`](docs/research/open-h3-regenerate-2k.md)。

#### 新超分实现：RelayVSR ×2 / ×4

- **接入**：`video-upscale-relayvsr-x2` / `-x4` 两份清单（Comfy-Org 重打包权重，ComfyUI **原生支持**，不需要自定义节点包）。结构 = 每 15 帧抽一帧过一次**一步 Wan2.2 5B 参考分支**（无文本条件）→ `VSRDecode` 的 Flash 解码器逐帧结合「低清帧 + keyframe latent」输出；音轨不进模型。`x2`（lightx2v 版）与 `x4`（原生 4×）是**两套权重** ⇒ 两份平级清单；自带因果窗口 + int8 K/V cache ⇒ `chunking="internal"`。
- **依赖**：ComfyUI ≥ PR #17511 + `comfy-kitchen ≥ 0.2.41`。权重：`relayvsr_x2_lightx2v_int8_convrot.safetensors` / `relayvsr_x4_int8_convrot.safetensors`（`models/diffusion_models/`，各 5.16 GB）与 `relayvsr_flash_vae_x2_fp32.safetensors` / `relayvsr_flash_vae_x4_fp32.safetensors`（`models/vae/`，各 128 MB）。
- **实测（124 帧 · 1344×768 · 含权重加载）**：×2 → 2688×1536 **25.3s**；×4 → 5376×3072 **83.4s**。同会话对照：像素 U3 ×2 **68.1s**、SeedVR2 3B **187.2s** ⇒ RelayVSR ×2 是像素链路的 **1/2.7**、SeedVR2 的 **1/7.4**。
- **画质（自校准尺子，2K 网格）**：有效宽 **2117（×1.575）**、平坦区闪烁 **1.057**、锐度 192.7；像素 U3 ×2 是 2218 / 0.958 / 193.9，SeedVR2 是 2654 / 1.045 / 311.3 ⇒ RelayVSR 是「**便宜 + 干净**」的一档（1:1 眼判招牌边缘振铃更少），**不是细节最多**。

#### 社区加速与放大（本版重点整理）

- **Pika H3 Flex 6 步**：ref2v **178.8 → 135.9s**、i2v **173.6 → 132.2s**（**1.30–1.32×**），叠原生块稀疏 **84.4s**；两个 1.82GB LoRA 放 `models/loras/`，策略里选 `…-balanced-pika`。
- **PDD 8 步蒸馏**：8 步拿到 20 步以上细节（锐度 +10.3% / +7.9%）：ref2v 184.7s / i2v 178.8s；叠 Sol **137.3 / 134.1s**。
- **Sol-Attn 块稀疏**：成片档 1.27× / 1.25×、balanced 1.23×；fast / 480p 仅 1.03× 且高频 −13.8% ⇒ 低档不要开。
- **SeedVR2 3B**：2K 187.2s（同会话复测）；细节最多、平坦区带颗粒 ⇒ `video.upscale` 的 quality 并列实现。
- **RIFE 补帧**：48fps 124 帧 768×1344 **10.5s**；逐镜补、成片不补。

#### 文档 / 测试

- 新增 `scripts/smoke-regenerate.mjs`（129 项）并接入 `npm run smoke`；新增 `docs/video-regenerate.md`、`docs/research/open-h3-regenerate-2k.md`。
- [`docs/video-upscale.md`](docs/video-upscale.md) 新增 §6.6（RelayVSR 结构 / 依赖 / 实测 / 装法）；README 新增「社区加速与放大技术」速查表。
- 全量 `npm run smoke` 通过（与 CI 发布门同一条链路）。自带 skill 升版：`story-short-generator` **3.9.0**（开场交付规格新增「逐镜重生成 2K / 生成内放大 / 48fps」组合）、`short-drama-series-production` **0.3.0**（`delivery=regen2k`）。

### v1.16.0 — Pika H3 Flex 6 步 · Sol-H3-VAE 解码变体（2026-11-06）

> **升级须知**：本版只**新增**实现，不动既有任何默认。新清单全部 `priority < 0`（不做隐式默认，必须在设置页「＋ 新增策略」里显式挑），所以不下载权重也不会影响你现在的流程。
> 要用需自备两个 Pika 适配器（各 1.82 GB）放 `ComfyUI/models/loras/`；Sol-H3-VAE 变体另需 `sol_h3_vae.safetensors`（6.1 GB）放 `models/vae/`，且 **ComfyUI ≥ 0.44.0**（低版本 `VAELoader` 不认识该权重）。

#### Pika H3 Flex 6 步（ref2v / i2v 的 balanced 并列实现）

- **是什么**：Pika 在 MiniMax H3 上后训练的 **6 步蒸馏**版本，两个 LoRA 适配器（`fl2va` / `ref2va`）跑在同一批 base 上，不是新架构。采样配方固定为 `lcm` + `ManualSigmas`（7 个 sigma = 6 步）+ `BasicGuider`、LoRA `strength_model = 1.0`；**不能接 `MiniMaxH3SigmaShift`、不能叠 turbo / Lightning LoRA**（官方明确会破坏输出）⇒ 与现有 8 步 balanced 是**互斥选择**。
- **新增 12 份清单 + 6 份模板**：ref2v 9 份（`-balanced-pika`、`-ctx-balanced-pika`、`-ctx-balanced-pika-solattn`、`-ctx-balanced-pika-solattn-solvae`、`-fast-pika`、`-fast-pika-solvae`、`-ctx-fast-solvae`、`-ctx-fast-pika-solattn`、`-ctx-fast-pika-solattn-solvae`）、i2v 3 份（`-balanced-pika`、`-ctx-balanced-pika`、`-ctx-balanced-pika-solattn`）。模板在 `scripts/h3-templates/minimax-h3-pika-*.json`，由 `make-h3-variants.mjs` 生成清单。
- **实测（本机 80GB · 1344×768 · 124 帧 · 同 prompt 同 seed）**：ref2v **178.8s → 135.9s**、i2v **173.6s → 132.2s**，即 **1.30–1.32×**，四次重复稳定（8 步 173.4–178.8s / Pika 133.4–136.1s）。叠**原生块稀疏**再快 1.5×（84.4s），但 ref2v 上帧锐度 −11%（i2v 未掉）。
- **中文内嵌字幕：逐字烧出**（2 张角色卡 × 5/14/15 字台词共 3 例，含中文标点），与 PDD 同级；现有 lightx2v 8 步是整段不烧。**但出镜窗由模型决定且随台词长度变化**：短句 2–3s 退场、长句挂到片尾，不跟 prompt 声明的结束点走。
- **链式续接可用**：起链 126.6s / 续接 163.1s，接缝 PSNR **31.0 dB**。
- **fast 档 Pika 4 步**（`-fast-pika`）是**实验实现**：官方只发 6 步 schedule，4 步 sigma（`1.0, 0.948025, 0.8, 0.452381, 0.0`）由 6 步曲线线性插值得来，整镜 ~20s。
- **配置键**：`models.h3PikaLora` / `models.h3PikaFlLora`（env `DSH_SVS_H3_LORA_PIKA` / `DSH_SVS_H3_LORA_FL_PIKA`）；在设置页把某档选成 `…-balanced-pika` 即可。

#### Sol-H3-VAE 解码器变体（`-solvae`）

- **是什么**：NVIDIA 蒸馏的 H3 **纯解码器**（24 层非因果，1.62B），替换原 36 层 decoder。**只能解码**——直接改 `assets.vae` 会在 encode 处报 `'MiniMaxH3VideoVAE' object has no attribute 'quant_conv'`；变体的做法是**另加一个 VAELoader 只喂 `VAEDecode`**（节点 `4b` + 资产槽 `vae_decode`），编码链路仍用 `int8_convrot`。
- **实测**：`VAEDecode` **9.90s → 5.37s（1.84×）**，整镜 −5.7%（balanced 1344）/ −10.5%（标准 fast 832）——**收益由采样占比决定**，短镜与 fast 档更划算。画质 PSNR 41.9 dB(Y)、SSIM 0.985，音轨逐字节相同，无时间偏移。
- **代价**：+6.1 GB 常驻、不能 tile（整片解码，显存随片长/分辨率涨）。配置键 `models.h3SolVae`（env `DSH_SVS_H3_SOL_VAE`）。
- **A/B 两个坑**（写进文档了）：① ComfyUI 按节点输入哈希缓存，同 seed 重跑会**跳过采样**，端到端对比必须换新 seed；② 两臂**编码 VAE 必须一致**，否则采样缓存失效、整镜对比失真。

#### 为什么不做成默认

注册表的可用性预检只查**节点**、不查**权重文件**。把 Pika 设成 balanced 默认，会让没下那两个 1.8 GB LoRA 的环境直接渲染失败；所以它定位为「装了就能在策略里选」的可选实现，默认仍是 8 步。

#### 其它

- `lib/index.js`：两个族的资产表登记 `lora_pika` / `vae_decode`；新增 id 进 `H3_REF2V_IDS` / `H3_I2V_IDS`（否则 `smoke-tier-resolution` 的「每份清单都有 assetOverrides 继承入口」会红）。
- `scripts/smoke-voice-ref.mjs` 的清单计数断言改为**结构断言**（「要么完整声明 `ref_audios`，要么属于 2K / hires 家族」），新增实现不再让它变红。
- `scripts/bench-h3.mjs` 支持打印 `ManualSigmas` / 无 `SigmaShift` 的配方。
- 新增文档：[`docs/research/pika-h3-flex-assessment.md`](docs/research/pika-h3-flex-assessment.md)（落地评估 · A/B · 字幕 · OOM 复现）、[`docs/research/sol-h3-vae-ab.md`](docs/research/sol-h3-vae-ab.md)（节点级计时与三档对比）；`docs/h3-prompt-integration.md` §5.4 补实现级字幕矩阵与新窗口结论。

### v1.15.0 — 短剧制片门 · 集制作包 beat 契约 · Qwen 提示词 skill（2026-11-06）

> 自 `1.14.1` 起的五个批次合并发布。**升级须知**：① 系列模式新增**制片门**（默认开启，`DSH_SVS_PRODUCTION_GATE=off` 可关；只验留痕）；② 新建集制作包必须有 `beats[]` 且每镜 `beatId`（旧包只告警），`targetSeconds` 下限 60 → **30**；③ 新增 `qwen-image-prompt-writing` skill 与两个 `qwen-image-21-t2i-pe-*` 清单；④ `story-short-generator` 升到 **3.8.0**、`short-drama-series-production` 升到 **0.2.0**，自带 skill 会在插件加载时自动刷新到 `~/.dsh/skills/`。

#### 短剧制片门 + 集制作包 beat 契约 + 两处渲染修复（2026-11-06）

- **新增「短剧制片门」**（`lib/index.js` 的 `makeProductionGateListener`，`tools/pre-execute`，**只在工作区有 `series/production-state.json` 时激活**，单片项目零影响）：每镜生成前校验本集 `stage` 已到 `shotlist` 及以后、方案卡（G-P）批准留痕、集制作包与 state 的 `packageVersion`/`scriptVersion` 一致、`assetMode=library` 时资产全部 `locked` 且参考图都带 `params.assetId`。它验的是**留痕**，真实性由新增的 `npm run audit:session` 从会话记录核对；`DSH_SVS_PRODUCTION_GATE=off` 可关。冒烟 `scripts/smoke-production-gate.mjs`（12 项）。
- **集制作包新增 `beats[]` + 每镜 `beatId`**（schema + `validate-episode-package.mjs`）：这是「每个 beat 至少被 1 镜覆盖」的**唯一机械证据**——剧集模式原本没有编号可回指，只能自创 B01…，漏拍一个反转节拍不会被任何检查发现。校验器把「镜缺 `beatId` / `beatId` 不在清单 / 某 beat 无镜覆盖」判错（旧包无 `beats[]` 只告警）。同时 `targetSeconds` 下限 60→30（低于 60 必须在圣经 + state 显式声明例外）。
- **修复「拼接永远走不到 ComfyUI 兜底」**：`runConcat` 用带 `roots` 的探测能选中 ffmpeg 后端，而 `ffmpegConcat` 内部又做了一次**只看 PATH**的无参探测 ⇒ 抛 `concat-no-ffmpeg`，兜底不可达。改为由调用方把探测到的 bin 传进去（回归 `scripts/smoke-concat-ffmpeg.mjs`）。
- **参考音频接受 `canvas:` 前缀**：镜头表按规范写 `canvas:<音频节点 id>`，而工具以前只认裸节点 id ⇒ 门永远比对不上、只能手改两边。
- **镜头表 `画面文案` 升为独立子字段**：它此前会被并进 `字幕`，字幕门把「门牌 / 招牌文字」当成要逐字核的字幕。
- **skill 修订**：`story-short-generator` **3.8.0**（`length` 是请求帧不是交付帧、续接头只在采样期存在且交付已裁掉、`段名:` 行格式、字幕核验留痕 `<N> 帧 / <M> 例`、抽帧不可判读写 `na`、转场镜 ≥73 帧、场景卡按物理场景一张）；`short-drama-series-production` **0.2.0**（S-STEP 0 改为 A/B/C 三套餐 + 微调、样片集删掉「三档成本实测」换成声线听核矩阵、阶段 C 的委托边界与防死循环声明、时长回写改双向、集间硬切写进交付清单）。
- **新增 `qwen-image-21-t2i-pe-{balanced,quality}` 两个清单**：出图图里串了官方 PE 改写器，可以直接用一句短需求生成（skill 与规则见下一条 11-03 条目）。
- **实验与调研**（`docs/experiments/`）：L1 干跑 3 臂（抓到 15 个真问题、12 个已修）、L2 真机 8 镜 + 拼接零重编码、L3 6/6 故障注入全部被拦；装置在 `experiment/` + `scripts/experiment/`（`npm run experiment:selftest`）。另加阿里云 FC GPU 价格 / 运行时可行性调研与 `scripts/fc-cost-model.mjs` 成本模型。

#### 新增 `qwen-image-prompt-writing` skill（2026-11-03）

- **来源**：Qwen 官方 `Qwen-Image-2.1/prompt_rewrite` 的 PE-T2I / PE-I2I `system_prompt.txt`（Qwen Research License）。规则原文未改，只做本地化、工具映射与示例化。
- **内容**：八步骨架（拆题/定画幅/开篇/盘点/走画面/定文字/光照句/单一收尾）、改图属性解耦、画幅决策表（扩图 / 全景 / 三视图 / 多图画布）、五条硬事实（`cfg=1` 无负向提示词、比例不进 prompt、禁质量词、RGBA 固定句柄、图内文字原语种）。
- **检查器**：`skills/qwen-image-prompt-writing/scripts/check_prompt.mjs`（`t2i` / `edit` / `card` 三模式，`--json` / `--strict`，`--self-test` 回归 `references/examples.md` 的完整长度示例）；契约冒烟 `scripts/smoke-image-prompt-skill.mjs` 已并入 `npm run smoke`。
- **与 10-27 决定的关系**：当时「明确不做 7.0.1 Prompt Lint」指的是**视频侧的 hook 门禁**（与门 3 / 失败阶梯重复）；本次是**图片侧 skill 内的离线自查**，不接 `tools/pre-execute`、不 deny、不进片型流程。
- **明确不做**：不加 hook 门禁、不改 `lib/index.js`、不给 prompt 加新字段。

#### 分镜 / prompt 门控最小补丁（A/B 实测后收敛）（2026-10-27）

- **两轮 A/B 结论**（画布 `AB 实验` 组，记录节点 `ea2c7380…`，对照图 `e2e-out/ab/`）：
  - **卡里已有的内容，prompt 否定会换来镜头内形变**：S01 天刑台场景卡本来是玉柱 + 台座，prompt 写 `no pedestal / plain timber post` 后，前 1/3 仍是玉柱、后 2/3 被掰成木柱，台座只削弱未消失。
  - **卡里没有的道具，形状 + 唯一特征 + 三条否定确实有效**：同 seed 下 `a small jade plaque` 出圆头指状玉条/小瓶；补 `flat rectangular + chipped corner + not a bottle/orb/cylinder` 后出带缺角的矩形玉牌（再加 `thin as a coin / face-on` 仅边际改善，且会把镜头推成特写）。
- **落地（最小集，不加新门）**：`story-short-generator` STEP 5.5 扩到**十四项**（第 13 项对白容量、第 14 项**资产—设定一致性**：卡里有台座就按台座写，禁止用 prompt 否定卡内容）；STEP 5 新增**签名道具写法**与 `背景人物` / `画面文案` 两个数据字段（非门禁）；STEP 7 渲染前新增**分镜标记残留复查**；提示词库建议写 provenance（必须放 `note` 区，写进 `## quality` 会被当 prompt 发出）；`h3-prompt-writing` 映射表补三行并澄清 `<Picture N>` 只作来源引用。
- **明确不做**：STEP 6.5 十一项门（与 STEP 6 章节结构重复）、7.0 映射表（与 studio-mapping 重复）、7.0.1 Prompt Lint（与门 3 / 失败阶梯 0.5 重复）、镜头表加两列（七列是契约名）、`≤3 refs` 写成硬限制（`refs.max` = 8，≤3 只是未验证的安全区）。
- 细节见 [`docs/min-patch-prompt-gating.md`](docs/min-patch-prompt-gating.md)。

#### 角色卡改「先三视图、裁正面当单视图」（2026-10-27）

**🎯 两版身份一致性从"两次生成碰运气"变成"按构造成立"**

- **新增能力 `image.crop` + 工具 `image_crop`**：ComfyUI `ImageCrop` 纯像素裁切（`LoadImage → ImageCrop → SaveImage`），**无提示词、无采样器、1:1 像素不缩放**。参数 `image_node`（画布图片节点 id 或图片资产 id）+ `panel`/`panels`（按竖条均分；三视图 ⇒ `panel=0, panels=3` 取正面）或显式 `x/y/width/height`，矩形自动夹进源图边界；可带 `character` / `card_variant` / `paired_node_id` 写角色卡双版本元数据。未分档（唯一实现），`comfy_render(capability='image.crop')` 同一条路径。
- **`story-short-generator` STEP 3 顺序反转**：先出**三视图横排**（16:9、1×3 正/侧/背、全身含脚）→ 自检三视图本体 → `image_crop(panel=0, panels=3)` 裁**正面格当单视图** → 核裁切边界。旧的「两版各自文生图 + 同 seed + 文本锁 + 并排比对」废弃（同 seed 不保证跨画幅一致，实测会出现换发型 / 加配饰）。
- **尺寸**：三视图 `fast` 1024×576 · `balanced` 1344×768 · `quality` 2048×1152；单视图 = 正面格（三视图宽的 1/3）`fast` 341×576 · `balanced` 448×768 · `quality` 682×1152（比例 ≈0.59）。代价：单视图分辨率约为整张 1/3（quality ≈0.79MP，低于旧 2:3 的 1344×2016）；收益：人物占画面比例更大，且**两版必然同源**。**不要再按旧 2:3 尺寸单独生成单视图**。
- **自检口径**：三视图本体查「恰好三格 / 同一角色 / 正侧背可辨 / 全身含脚 / 无分隔线 / 零文字」；单视图查「正面 / 单主体 / 左右边缘无相邻格残留 / 零文字」；三视图不过 ⇒ 重出三视图再重裁，单视图不过 ⇒ 只调裁切矩形。
- **改设定的纪律**：改角色设定只能改三视图，改完必须**重新裁一次单视图**（复用同一 nodeId）并保持 `pairedNodeId` 双向有效。
- **旧资产兼容**：库里已有的 2:3 独立单视图卡继续合法可用（全档）；只有单视图不必回填三视图；只有三视图时先裁一版单视图即可。
- **验证**：`scripts/smoke-crop.mjs`（39 项：矩形收敛 / 清单编译 / 工具面 / 尺寸口径）+ `scripts/e2e-crop.mjs` 真机（三视图 2048×1152 → 正面格 **682×1152**；配对双向、复用 nodeId 重裁不堆节点）。
- **落点**：`lib/manifest.js`、`workflows/image-crop.json`、`lib/index.js`（`computeCropRect` / `runCrop` / `image_crop` / `comfy_render` 分支 / systemPrompt）、`skills/story-short-generator`（SKILL.md STEP 3 + §1.1 + 5.5 第 11 项 + 重生成纪律、`references/{asset-catalog,reference-image-contract,style-selection,single-film-mode}.md`、7 份 `styles/*.md`）、`short-drama-series-production`、`image-generate` / `video-generate` / `h3-prompt-writing` 口径同步。

#### 图片档位默认 balanced · 系列资产台账（2026-10-26）

- **图片档位默认从 `quality` 改为 `balanced`**（单片与连续短剧一致）：文生图长边 1344，≈6s/张；`quality`（2048，≈45s/张）改为按需选择，不再默认。`fast` 仍只用于抽卡。
- **系列资产三层**：资产库（唯一身份权威）/ 系列台账（asset id 索引）/ 每集画布（临时副本）；集制作包加 `params.assetMode=draft|library`，EP01 draft、EP02 起 library。
- **`asset_ingest` 工具**：系列模式下用户批准「入库清单」后由 AI 登记资产（审计字段 / 默认拒绝覆盖 / 幂等）；`asset_ingest` 需重启 DSH 后出现在工具列表。
- **H3 自带 BGM（本期）**：新增 `bgmMode=none|in-model`；镜头表 `BGM` 子字段 → H3 `non_diegetic_music`；实验见 `docs/research/h3-inmodel-bgm-experiment.md`，方案见 `docs/research/h3-inmodel-bgm-plan.md`。
- **修复 `extract_frame` / `extract_audio` 路由**：`extract_frame` 不再被通用 prompt 门禁拦截（`image.from_video` 免 prompt）；`extract_audio` 重新把 `exec` 传给会话解析，不传 `sessionId` 也能用当前会话。与「本机是否有 ffmpeg」无关（ffmpeg 只决定抽音轨后端）。

### v1.14.0 — 声线参考 + BGM + 短剧系列化（2026-10-23）

**✨ 声线一致性：参考音频（H3 Ref2VA `<Audio N>`）**

- 视频参考生成新增 `audio_ref_nodes`（`comfy_generate_video` / `comfy_render`）：≤3 段、每段 2–15s、总 ≤15s、单文件 ≤15MB；支持画布音频节点 / 画布视频节点（自动取音轨）/ `voice:` 资产 / `clip:` 资产。
- 只在 `type='r2v'` 生效且必须同时传 `ref_nodes`；i2v、2K、hires 实现**显式拒跑**（`audio-ref-shape` / `audio-ref-unsupported`），不做静默降级。
- prompt 守卫：传了音频却没写 `<Audio N>`（会被当环境音）、或写了 `<Audio N>` 却没传音频（空绑定），都会给出明确 warning。
- 新增 `extract_audio`：从画布视频节点抽音轨（有 ffmpeg 走 ffmpeg，否则 ComfyUI `LoadVideo → GetVideoComponents → SaveAudio`），产物可直接作声线参考。
- 资产库新增 **`voice` 类型 / `audio` 载体**：音频节点可入库、可 `asset_to_canvas` 物化回画布、可跨会话复用；`asset_list(type='voice')` 可查。
- 时长校验优先读 WAV 头（本机没有 ffprobe 也能校验 2–15s），其余格式降级 ffprobe / 警告。

**✨ 背景音乐：`audio.music` + MiniMax Music 3**

- 新工具 `comfy_generate_music(prompt, duration, lyrics?, seed?, steps?, cfg?)`，产物直接是画布音频节点（44.1kHz 立体声）。
- 新增内置清单 `minimax-music3`（`audio.music`，未分档）：`prompt → caption`、`duration → max_duration`（秒，1–360）、`lyrics` / `seed` / `steps` / `cfg` 注入；纯器乐把 `lyrics` 留空并在 prompt 写 instrumental。
- 能力面新增 `audio.music`，`comfy_render` 可直接按能力调用；音频能力跳过分辨率推导（没有画面尺寸）。

**✨ 画布与资产：音频上传 / 声线分组**

- 画布顶栏「＋ 上传素材」支持图片与音频（wav/mp3/m4a/aac/flac/ogg/opus，单文件 ≤24MB）；纯音频上传默认归 `voice refs` 组，卡片仍可改分组。
- 资产库对话框新增「音频」类型；入库覆盖**四类载体**：图片 / 视频 / 音频 / 文本（kind = image / video / audio / text）。
- 媒体上传路由同时接受图片与音频；`asset_to_canvas` 音频资产 → 画布 audio 节点。

**✨ 短剧系列化（组合式）**

- 新增 `short-drama-series-production`（v0.1.1）：系列圣经 → 集制作包（8 列镜头意图 + 本集资产清单 + 预填参数）→ 委托 `story-short-generator` 的 STEP 3–8 → 每集交付 / 资产台账 / 成本闸门；默认 90s / 9:16 / 中文 / 无字幕 / balanced / 单视图 / batch。
- 剧本层 `short-drama-series-writer` 收编进仓库（自 `0xsline/short-drama`，MIT，v0.2.0）：选题、分集目录、单集剧本与导出，只出文本。
- `story-short-generator` v3.6.1：STEP 0 新增**片型门**（短视频故事 / 连续短剧）——选连续短剧时按「画布 → 资产库 → 工作区」三级查剧本，有集制作包直接从 STEP 3 生产，缺包则转 series skill 补齐；并新增**声线试镜**（STEP 3.5：试镜片段 → `extract_audio` → `voice:` 资产，对白镜带 `audio_ref_nodes`）。

**📝 文档 / 测试**

- 新增调研与设计文档：`docs/research/h3-audio-consistency.md` · `h3-audio-local.md` · `h3-audio-web.md` · `voice-generation-models.md` · `music-generation-models.md` · `audio-capability-roadmap.md` · `audition-voice-pipeline.md` · `docs/h3-voice-consistency-plan.md` · `docs/short-drama-series-integration-research.md`。
- 新增冒烟 `scripts/smoke-music.mjs` / `scripts/smoke-voice-ref.mjs` 并接入 `npm run smoke`；新增真机端到端 `scripts/e2e-voice-ref.mjs`（`npm run e2e:voice`）。
- README / ARCHITECTURE / H3 映射表同步参考音频、试镜规则与 BGM 能力。

**已知限制**：参考音频只支持 r2v 的非 2K / 非 hires 实现；BGM 目前只产独立音轨，loudnorm / 对白 ducking / loop 尚未自动化。

### v1.13.0 — 资产库重命名与不透明 id + 画面内字幕开关（2026-10-23）

**✨ 资产库：重命名 / 不透明 id / 同类型显示名唯一**

- **入库 id 改为不透明随机 id**：新入库资产 id 形如 `character:<16 位 hex>`，入库时生成、**永久不变**；显示名与 id 彻底解耦（老库的可读 id `character:luna` 保留不动，不做迁移，历史引用继续有效）。
- **重命名只改显示名**：资产库对话框新增「重命名」；id、库文件、各会话画布上的 `params.assetId` / `params.model`、文本节点与历史对话里的引用**全部不受影响**，不需要迁移。
- **同类型内显示名唯一**：同类型同名再次入库 = 更新同一资产（沿用原 id、保留 `createdAt`）；重命名撞名返回 409（不同状态也算重名）；不同类型可以同名。
- **state 退到历史字段**：入库 / 重命名界面不再提供「状态」输入；老资产带的值只在分组标题里只读展示，不参与重名判定、不影响任何行为。
- **落点**：`lib/assets.js`（`newAssetId` / `renameAsset` / `findAssetByLabel` / 显示名解析）、`lib/index.js`（`POST /api/assets/rename`、入库按名更新、`asset_list` 输出可读字段）、`studio/app.js`（重命名弹窗、卡片 id / 名字行）、`docs/ARCHITECTURE.md`、`USER-MANUAL.md` 第 11 章。

**✨ 故事短片 skill：STEP 0 新增「画面内字幕」开关（v3.5.0）**

- 开场新增字幕选择：`burned-in` 要字幕（默认）/ `none` 不要字幕（对白照常发声、`<d>` 说话人绑定照写，但不写字幕声明，成片无字幕）。
- 选择贯通镜头表 `字幕` 列、逐镜 prompt 组装、门 3 自检与终检；`audioMode=silent` 时自动 `none`、免问。本流程没有后期字幕轨，改开关要重写受影响镜的提示词并重渲。
- **落点**：`story-short-generator` 的 SKILL.md / meta.yaml（v3.5.0）、插件 systemPrompt 口径。

**📝 文档 / 测试**

- README / USER-MANUAL / ARCHITECTURE 同步资产 id 模型、重命名语义、字幕开关。
- 冒烟：`smoke-assets` 145 项（不透明 id / 同名更新 / 老库兼容 / 重命名 / 唯一性）、`preview-canvas` 91 项（重命名弹窗只有显示名、请求体不含 state、id 不变）。

### v1.12.0 — 角色卡双版本 + 提示词库 + 资产名 + 参考图选择器（2026-10-22）

**✨ 角色卡：每个角色固定出「单视图 + 三视图」两版**

- **出卡规则**：每个角色都出 `single` 单视图正面全身（2:3、纯底、零文字）与 `three` 三视图横排（16:9、正 / 侧 / 背 1×3、纯底、零文字）；两版共享同一份角色设定与风格锁，用 `character` / `cardVariant` / `pairedNodeId` 配对（`comfy_generate_image` 新增 `character` / `card_variant` / `paired_node_id` 参数，两节点互记配对 id）。
- **视频引用版本由 STEP 0 用户选择**：`canvas_set_state(characterCardVariant='single'|'three')`；`fast` 只能 `single`，`balanced`·`quality` 可选 `single` 或 `three`。`comfy_generate_video` 的 `ref_variant` 只接受显式 `single` / `three`（不再有 `auto`），每镜按 state + 当次 tier 传入。**非 fast 档若自检发现参考图形态类污染**（多角色副本 / 参考图版面或文字被投影 / 环境材质被替换）→ **传 `ref_variant=single` 重渲本镜**（同 prompt / 同 seed 优先），再走 prompt 失败阶梯。
- **自检**：两版都查（单视图单主体、三视图恰好三格同一角色），并新增**跨版本一致性**核对（脸 / 发型 / 身材 / 服饰主色 / 签名道具）。
- **落点**：`story-short-generator` v3.4.0（STEP 0/3/5/5.5/7/门 3/重渲纪律）、`reference-image-contract.md`、`image-generate` / `video-generate` / `h3-prompt-writing` 的口径与插件 systemPrompt。

**✨ 视频提示词分档持久化（prompt bank）**

- **每镜一份画布文本节点**（group `shot prompts`，标题如「S01 提示词（分档）」），用 `canvas_write_prompt_bank` 写入 `fast` / `balanced` / `quality` 三段；**三档写同一份完整 quality 提示词（逐字一致）**，换档只变采样。工具本身仍支持三段不同内容。
- **生成时传 `prompt_node`**：`comfy_generate_video` / `comfy_render` 按本次 `tier` 读对应段；缺该档自动回退最近较低档（没有则较高档）并在 `warnings` 说明。生成后工具把本次实际 prompt **回写该档段**，所以每次生成的提示词都落在画布上。
- **升档重渲**：复用同一个 `prompt_node` + 新 `tier`（或同一视频 `nodeId` 重渲且不传 prompt，工具会读回该镜提示词库）——不重写、不手抄旧 prompt。
- **只传 `prompt` 也兼容**：视频工具会自动创建 / 更新提示词库节点并返回 `promptNodeId`（`persist_prompt:false` 可关闭），后续升档用该 id。
- **新增工具**：`canvas_write_prompt_bank` / `canvas_get_prompt`；`comfy_generate_video` / `comfy_render` 新增 `prompt_node` / `persist_prompt` / `prompt_group`，视频工具另加 `ref_variant`（显式 `single` / `three`，由 STEP 0 用户选择驱动；fast 只能 single）。H3 结构化质检门同步支持从 `prompt_node` 取段校验。
- **落点**：`lib/index.js`（prompt bank 解析 / 回退 / 自动持久化 / 工具 / 质检门）、`story-short-generator` v3.4.0、`brand-promo-video-generator` v1.3.0、`video-generate` v1.2.0、`docs/prompt-bank.md`、`scripts/smoke-prompt-bank.mjs`。

**✨ 提示词库策略更新（全档位共用 quality，同日追加）**

- **策略变更**：每个镜头的 `fast` / `balanced` / `quality` 三段**都写同一份完整 quality 提示词（逐字一致）**；换档只改变采样预算，不再更换 prompt。
- **写入方式**：先写一份 quality prompt，再用 `canvas_write_prompt_bank` 原样复制到三段；不再为 fast / balanced 另写精简版。
- **工具不变**：`prompt_node` 仍按 tier 取段，三段同文时读到的都是同一份 quality 文本；缺档回退机制保留，正常流程不会触发。
- **旧库迁移**：已有三档不同文案的 `SXX 提示词（分档）`，先读 quality 段，再用 `canvas_write_prompt_bank(nodeId=…, prompts={fast:q, balanced:q, quality:q})` 统一；Skill 已把这一步写进流程。
- **依据与边界**：1 seed pilot 显示“全档同文”不会崩，但 fast 档会出现构图拉宽、人物变小，quality 档的表演落点也可能偏移；因此这是**流程策略选择**，不是“全档更优”的保证。生产仍以门 3 自检的动作/走位/景别为准。


**✨ 资产库命名支持中文**

- `slugifyName` / `normalizeAssetId` 从「只允许小写英文/数字」改为允许 **Unicode 字母/数字（含中文）** + `. _ -`：中文标题不再被吃掉，`POST /assets` 可直接登记 `character:小狐狸` 这类资产 id；文件名为 `character-小狐狸.png`，跨会话 `asset_to_canvas` / `ref_nodes` / `/media` 均按 URL 编码正常工作。
- 画布入库表单的默认名与提示同步改成「中文 / 英文 / 拼音都可以」；非法名（如含冒号）仍返回 400 并说明规则。

**✨ 输入框图片 / 视频参考图支持从画布与资产库选取**

- 「🎨 图片 · 图生图参考图」与「🎬 视频 · r2v 参考图 / i2v 首末帧」的「＋」现在打开统一选择器：**从画布已有图片节点、资产库图片资产、本地文件**三处取图。
- 画布节点是**引用**：移除时不删除原画布卡；资产库图片会先物化到画布，移除时只删这份物化副本；本地文件仍按原逻辑上传落画布。
- 资产库选择器只列图片类资产（角色 / 场景 / 风格锚点），视频 / 文本资产不会出现在参考图列表里。

### v1.11.0 — 片段审查节奏可选：逐镜审查 / 批量审查（2026-10-12）

**✨ `story-short-generator` v3.2.0 · 新增开场选项：门 3 的人工确认时机可配**

- **STEP 0 新增「片段审查节奏」选项卡**（第 8 项）：`per-shot` **逐镜审查**（**默认推荐**——每渲完一镜 AI 自检 + 人工确认，确认通过才渲下一镜；坏镜头当场发现、返工不连锁）/ `batch` **批量审查**（全部正片 + 转场镜渲完、自检全过后出**一张批量审查卡**一次批准；人力往返最少，代价是坏镜头晚发现，且**续接链上的重渲会成串**）。
- **AI 自检在两种模式下都逐镜执行、不许推迟**——批量审查省的只是「人工确认次数」，不是「自检次数」。门 3 自检第 3 项（口型 / 字幕字准）不过关时，两种模式都**当场**弹单镜处置卡，不压到批量卡里；「同一镜连续 3 次失败」的求助门同样保留。
- **持久化**：`canvas_set_state` 新增 `reviewMode`（`per-shot` | `batch`，缺省 `per-shot`），画布头部显示「审查 逐镜 / 批量」；STEP 7 渲染前 `canvas_get_state` 读回，**中途可改**（改 state 即生效，已渲片段不重做）。
- **批量模式的纪律**：批准以**整卡**为单位（不接受部分批准——要改就重渲选定镜，然后**只列受影响片段**重出批量卡）；片段收集、转场镜、拼接、重渲连锁纪律都按 `reviewMode` 分支描述。
- **未改动 `brand-promo-video-generator`**：品牌片当前没有逐镜人工门（片段后一次确认），本次不动，两侧口径保持各自现状。
- **落点**：`story-short-generator` 的 SKILL.md（STEP 0 / 1 / 7 渲染前的门 / 门 3 / 转场镜 / 片段收集 / STEP 8 拼接 / 选项卡纪律 / 重渲连锁纪律）与 `meta.yaml`；插件 `canvas_set_state` 工具 schema、画布头部元信息。

### v1.10.0 — 角色卡形态分档：单视图 / 三视图横排随视频档位（2026-10-10）

**✨ `story-short-generator` v3.1.0 · 规则变更：角色卡默认形态跟着项目视频档位走**

- **`fast`** → **单视图正面全身**（一图一人）；**`balanced` / `quality`** → **三视图横排**（正 / 侧 / 背全身，1×3，纯底、零文字）。判定键是 STEP 0 选定、`canvas_set_state(mode=…)` 持久化的**视频档位**（不是图片档位——图片档位只决定采样尺寸）。
- **`fast` 档的形态门禁 G-ref 不变**，仍按**每次调用实际传入的 `tier`** 判定；**混合档位下最常见的踩线点**是非 `fast` 项目里把某镜临时降到 `fast`——该镜要么升档、要么临时补一张单视图。
- **只改角色卡**：场景卡、道具卡**不随档位改形态**（仍单视图）——多视图对这两类资产在非 `fast` 档没有实测依据。
- **卡片画幅**：单视图 2:3 竖版（`fast` 672×1024 · `balanced` 896×1344 · `quality` 1344×2016）；三视图 16:9 横版（`fast` 1024×576 · `balanced` 1344×768 · `quality` 2048×1152）。尺寸按图片档位长边推导，32 对齐。
- **依据**：`fast` 档多主体参考图必漏（角色卡 4 身体 → 成片 5 个实例）；`balanced` 档角色卡、`quality` 档三视图实测均**只出 1 个角色**，且「档位 vs 实现」混淆已由钉实现实验拆开（差异跟档位 / 采样配置，不跟实现家族）。完整矩阵见 [`reference-image-contract.md`](skills/story-short-generator/references/reference-image-contract.md)。
- **待补证**（已登记在契约 §4）：`balanced` 档的三视图横排、`quality` 档的角色卡布局尚未单独实测——按多主体 + 纯底 + 零文字的共性外推。
- **落点**：`story-short-generator` 的 SKILL.md（STEP 0 / 3 / 4 / 4.5 / 5.5 / 7、参考图形态与档位节）、`references/{asset-catalog,reference-image-contract,style-selection}.md`、7 份 `references/styles/*.md`、`meta.yaml`；`image-generate` / `video-generate` / `h3-prompt-writing` 的口径同步；插件 systemPrompt 的「参考图硬规则」同步。

### v1.9.0 — skill 改名 `story-short-generator` · 七套视觉风格 · 道具卡 · 参考图形态门禁（2026-10-08）

**⚠️ 破坏性变更：自带 skill 改名**

- `3d-animation-short-generator` → **`story-short-generator`**（目录名与 frontmatter `name:` 同步改）。原因：新增**电影真人写实 / 吉卜力 2D 手绘**等风格后，「3D」已名不符实。
- **升级后一般无需手动清理**：`syncBundledSkills` 新增**孤儿回收**——目标端带本插件安装戳、但源 bundle 里已无同名目录的 skill 会被自动删除。安全底线：**无安装戳的目录（非本插件安装）永不删**；**你改过的副本默认也不删**，只提示（`DSH_SVS_SKILL_REFRESH=force` 才强删）。
- 如果你**改过**旧 skill 副本（或在别处装过同名 skill）：确认不需要后手动 `rm -rf ~/.dsh/skills/3d-animation-short-generator`。

**✨ `story-short-generator` v3.0.0**

- **七套内置视觉风格**（STEP 0 可选，默认 `pixar-3d` = 旧行为）：皮克斯感 3D / 电影真人写实 / 吉卜力 2D 手绘 / 日式二次元赛璐璐 / 水墨东方古风 / 欧美漫画半调 / **国风仙侠 3D**（`guofeng-xianxia`，仙侠 / 修真 / 玄幻）。**一风格一文件**（`references/styles/<id>.md`，8 段固定模板，含可直接复制的英文风格锁后缀），选型指引与换风格纪律在 `references/style-selection.md`。原全局写死的风格锁（含「不要写实真人摄影」——与真人风格直接冲突）已按风格拆分。
- **风格锁后缀按产物取用（抽卡实测换来的规则）**：后缀拆成 **锁 A 渲染基调**（无角色词也无场景物件词，通用）/ **锁 B 角色与表演**（角色卡 + 视频）/ **锁 C 环境与氛围**（场景卡 + 视频）。**污染是双向的**——角色词会让空场景冒出人物（`anime-cel` / `ink-wash-oriental` / `comic-halftone` 的场景卡均复现），环境词会让纯底角色卡长出松树石台与光束（`guofeng-xianxia` 复现）。⇒ 场景卡/道具卡不带 B，角色卡不带环境段。
- **新增道具卡**（STEP 4.5 + 画布分组 `prop cards`）：签名道具单独建卡并可进 `ref_nodes`，避免形状 / 材质逐镜漂移。**收编为单视图单件**（`film-assets` 的多视图道具卡不适合本流程的参考绑定）。资产库无 `prop` 类型，入库推荐归到 `scene`（id 形如 `scene:prop-<name>`）。
- **参考图形态门禁 G-ref（仅 `fast` 档）**：实测确认「多主体参考图出副本」是 **`fast` 档特有**现象——`fast` 档下角色卡出 5 个、一图两身体出 3 个、三视图让环境被换材质、设定图被投影成墙纸；**`balanced` / `quality` 档全部只出 1 个角色**（同一 prompt、同一 seed）。故 `fast` 档强制「单主体 / 单视图 / 零文字 / 无拼图」，不通过则不出图、给四个出路。完整矩阵与结论强度见 `skills/story-short-generator/references/reference-image-contract.md`（**「档位 vs 实现」混淆已在随后一轮钉实现实验中拆开——差异跟档位/采样配置，不跟实现家族；每格 N 仍小，属方向性证据**）。
- **新增资产目录** `references/asset-catalog.md`（角色卡 / 场景卡 / 道具卡 / 风格锚点 / 片段 / 文本：形态规范、生成要求、自检项、入库限制）。
- **图片档位独立于视频档位，默认 `quality`**（2026-10-26 起默认改为 `balanced`；本条为 v3.0.0 历史记录）：STEP 0 新增「图片档位」选项卡（与「生成档位（视频）」分开）。图片默认走 **`quality`**（长边 2048）——卡片是全程复用的身份 / 环境锚点，细节不够会连带重做镜头表、分镜与已渲片段。`balanced` / `fast` 只用于抽卡试构图，**其产物不得直接锁定**（锁定前须用选定档位重出定稿）。原「生成档位」一项现在明确为**视频档位**。
- 镜头表自检门从**十项扩到十一项**（第 11 项：按当前档位的参考图形态合规）；门 3 自检新增第 6 项（风格一致）；终检新增道具一致性与风格一致性。

**📝 文档 / 其它**

- 插件 systemPrompt 的「参考图硬规则」改为**档位限定**表述（原文把 `fast` 档的结论当成了普适规则）。
- [`docs/three-view-experiment.md`](docs/three-view-experiment.md) **追加**「补记：档位维度」——原实验全程只跑 `fast`（`mode=fast`、4 步 Lightning LoRA、832×480），结论**未被推翻**，只是缺档位维度。
- README 实战要点 1–3 同步档位限定；`scripts/smoke-skill-install.mjs` 新增 4 组孤儿回收用例（含「无戳目录永不删」安全底线）。

### v1.8.1 — 仓库不再跟踪 pnpm 本地缓存（2026-09-29）

> **包内容零变化**：本版只动仓库卫生（`.gitignore` + 取消跟踪），`lib` / `studio` / `skills` / `workflows` / `schemas` 与 v1.8.0 完全一致，升级无行为影响。

**📝 文档/其它**

- 仓库不再跟踪 **`.pnpm-store/`**：pnpm 在本机默认把 store 建在**项目根**（`.pnpm-store/v10`），这个 31 MB / 2315 个内容寻址文件的纯下载缓存因 `.gitignore` 漏配规则被一次 `git add -A` 误入库、并随 v1.8.0 推到远端。本版补上忽略规则并 `git rm -r --cached`，磁盘缓存与 `node_modules` 原样保留。
- 顺带说明为什么此前没被发现：`package.json` 的 `files` 白名单本就不含它，npm tarball 一直是干净的——污染只在仓库体积（`.git` 里 25.6 MB）。历史清理需重写历史 + force push，本版未做。

### v1.8.0 — 统一档位与工具面（图片并入 tier · 不再接受 `workflow=`）· Qwen-Image 2.1 接入 · 超分尺寸契约（2026-09-24）

> ⚠️ **破坏性变更**：① `comfy_render(workflow=…)` / `video_upscale(workflow=…)` 会**报错并指路**——实现改由配置决定（`preferred` 家族序 / `tiers` 档位选择 / `pins` 钉实现）；② 图片清单 id 由 `flux-text2image` 变为 `flux-text2image-{fast,balanced,quality}`（一档一清单）；③ 旧参数 `mode=` 已移除，档位一律用 `tier=`。

**✨ 新增**

- **Qwen-Image 2.1 接入**（文生图 + 图生图，各三档共 6 份清单）：官方模板图结构（`UNETLoader → TextEncodeQwenImage21 → KSampler`，i2i 多一层 `QwenImage21Cache`），需要 ComfyUI ≥ v0.37.0；原生 2K（1:1 2048² / 16:9 2752×1536 / 9:16 1536×2752 实测 63–65s，int8 三件套 ≈16.1 GiB）。i2i 参考图可传 **10 张**，`ref_nodes` 按 1 起的槽位 `images.image_N` 映射。
- **图片与视频统一到同一套档位体系**：图片能力从「未分档 + `mode` 轴」并入 `tier`（`fast` / `balanced` / `quality`，一档一清单、`group` = 家族）。图片长边 1024 / 1344 / **2048**（t2i），i2i 按档注入**参考图重采样预算** 768 / 1056 / **2048** ⇒ **i2i 首次能出 2K 改绘**。
- **清单由模板生成**：`scripts/image-templates/*.json`（4 个家族）→ `scripts/make-image-variants.mjs` → 12 份 `workflows/<家族>-<档位>.json`；`--check` **已进冒烟链**（产物与模板漂移即失败）。
- **配置面「钉实现」`pins`** + **`preferred` 升级为家族序**：`pins["image.text2image"]="qwen-image-21-t2i"`（家族名或实现 id，跨档冲突会报错）；原有 `preferred: ["qwen-image-21-t2i"]` 这类**家族名写法零改动继续生效**。
- **视频超分尺寸契约**：`upscale.sizing`（`factor` = 交付 = 源 × 倍率；`short-side` = 交付由实现的目标短边推导，`target_width` 变成**让模型按目标渲染**）与 `upscale.chunking`（`caller` 可被外层分块 / `internal` 自带跨帧时间窗、外层不切）；**SeedVR2 实现 `video-upscale-seedvr2-3b` 随包发布**（v1.7.0 文档提到过、当时未随包）。
- **设置页**：**默认只列策略与名称**，档位表单点该策略的「编辑档位」才展开（内置默认那条＝一次配齐逐档实现，保存为逐档显式选择；另有「恢复跟随首选」）；后端新增 `effective` 矩阵，设置页标题/摘要/表单预填与实际执行**同源**。

**🐛 修复**

- **删除「按 mode 名隐式挑实现」路径**——它是「同一请求被悄悄换成另一个模型」的根因（实测踩过：漏传 `workflow` 时落到了别的模型）；未分档能力现在只按 `preferred` / 候选序取一个，并**明确告警忽略请求档位**。
- **交付尺寸如实记账**：产物落盘后读真实像素回填节点 `width`/`height`（i2i 不再把名义 1344×768 记成交付尺寸），与首遍尺寸不同时另记 `graphWidth`/`graphHeight`。
- **未支持参数显式告警**：调用方传了、实现没有注入点的参数进 `warnings`（工具返回 + 节点 `params.warnings`），不再静默丢弃（如 Qwen 清单的 `guidance`、i2i 的 `width`/`height`）。
- **只传一边宽高不再被静默忽略**：另一边按画布比例推导（此前只有 `width && height` 同时给才生效）。
- **图片分辨率跟随画布比例**：图片清单改用 `policy: "aspect-ratio"`（此前 `explicit` 下画布 9:16 对图片无效，竖版必须每次显式传宽高）。

**📝 文档/其它**

- 新增 [`docs/unified-tier-tool-design.md`](docs/unified-tier-tool-design.md)（统一档位与工具面的设计定稿 + 决策记录 + 滚动状态）与 [`docs/open-issues.md`](docs/open-issues.md)（登记已查证但暂不实施的问题，首个条目＝ 3d skill 的角色卡/场景卡未定义档位与尺寸）。
- README 全面同步：去掉 `workflow=` / `mode=` 旧口径，补图片档位表与「工具面只认 capability + tier」契约。
- 冒烟链加入 `variants:check`；新增 `npm run e2e:tier`（真机跑 t2i/i2i/video 三能力并核对记账）；设置页走查支持 `--edit-builtin` / `--block=<capability>` 局部截图。

### v1.7.0 — 两阶段放大（hires / >2K）· 视频超分（U3）· `resolutionLock`（2026-09-23）

**✨ 新增**

- **视频补帧 `video.interpolate`（VFI）**：新能力 + 新工具 `video_interpolate(video_node, target_fps?, multiplier?)`。输入是画布上**已有的视频节点**，RIFE 整数倍补帧（×2–×16），音轨直通、分辨率不变；**D2 尾部补齐**让母版帧数 = 源帧数 × 倍率、时长严格等于源。非整数倍目标（24→60、24→30）先出整数倍母版，再由 **ffmpeg 抽取**到目标帧率（`ffmpeg` 解析顺序：env → 配置 `ffmpegPath` → **PATH（全局安装）** → 从工作区/插件包根逐级向上找 `tools/ffmpeg`；全局装了就直接用，要钉版本用前两项显式指定）。`video_concat` 新增**帧率一致性守卫**（混帧率拼接会半速播放且不报错，现在直接拒绝）并记录 `fps/width/height/length`。权重 `rife_v4.25.safetensors`（21.6 MB，ComfyUI `models/frame_interpolation/`）。实测 124 帧 768×1344：×2 **10.5s**、×5 **21.0s**。详见 [`docs/video-interpolate.md`](docs/video-interpolate.md)。
- **视频超分 `video.upscale`（U3）**：新能力 + 新工具 `video_upscale(video_node, …)`。输入是**画布上已有的视频节点**（不是提示词），逐帧 CNN ×2 / ×4，**音轨原样带回**（全程不经过模型，也不占 H3 的 token）。内置像素链路 `video-upscale-x2`（`RealESRGAN_x2.pth`）/ `video-upscale-x4`（`RealESRGAN_x4.pth`），模型走资产槽 `upscale_x2` / `upscale_x4`（**换权重必须换同倍率的**，倍率写死在权重里）；另有**扩散式**的 `video-upscale-seedvr2-3b`（SeedVR2，ComfyUI 原生支持、无需自定义节点；**交付尺寸直接喂模型**所以 `target_width` 真驱动；`priority=-20` 不做隐式默认；实测 124 帧 2K **483.4s** vs U3 的 **69.0s**，细节更多但平坦区会注入细颗粒）。交付尺寸 = **源尺寸 × factor**，可用 `target_width` 收敛（按 32 对齐）；**比例永远跟源片**——H3 族是 1.75:1，所以 4032 宽对应 **4032×2304**，不是 16:9 的 3840×2160。逐帧独立 ⇒ 代价线性、**天然可分块**，长片按 `ImageFromBatch` + `TrimAudioDuration` 切块再拼回（**不需要 ffmpeg**）。实测 124 帧：原生→×4→4032 **241.3s**；U1 的 2K→×2→4032 **261.6s**；248 帧 5376 一次过 **551.4s**（无 OOM）。详见 [`docs/video-upscale.md`](docs/video-upscale.md)。
- **两阶段潜空间放大（hires）**：`minimax-h3-ref2v-hires` / `minimax-h3-i2v-hires`（仅 `quality`，`priority: -50`）。**开源版 H3 原生上限就是 768p**，往更高直接采样会出复制伪影 ⇒ 首遍 **896×512** 解运动/构图/声音 → 视频 latent **×1.5** → 二遍 **denoise 0.35** 重建细节，交付 **1344×768 带声音**（音频 latent 全程未被放大、二遍不进音频分支）。模板由 `scripts/make-hires-template.mjs` 从 ref2v/i2v 两个 base 各自派生，两阶段尾段逐字节一致。详见 [`docs/hires-two-pass-upscale.md`](docs/hires-two-pass-upscale.md)。
- **>2K：学习式潜空间放大 + 链式续接**：`minimax-h3-{ref2v,i2v}-ctx-{quality,quality-pdd2,balanced,fast}-2k`（8 份在役；`-balanced-pdd-2k` 一对已弃用）。hires 的插值放大器只能把首遍**拉回**原生 768p，要**超过**原生上限，放大器必须在 latent 空间真造细节 —— 用 `MinimaxH3LatentUpscaler3DRefineHandoff`（`custom_nodes.Comfyui_Minimax_h3_latent_Upscaler`，权重 `minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors`，本机已装）做 ×2 放大 + 低 σ（denoise 0.3）精修。**首遍尺寸不锁**（`resolutionLock: { scale: 2 }`）：图内目标尺寸是算术模板 `"${width * 2}"`，跟着画布比例 × 档位长边走 ⇒ **16:9 / 9:16 / 1:1 都支持**——16:9 交付 **2688×1536**（`fast` **1664×960**）、9:16 交付 **1536×2688**（`fast` **960×1664**）、1:1 交付 **2688×2688**（`fast` 1664×1664，像素量为 16:9 的 **1.78×**，最重）。`priority: -60`、各档一份清单、`maxDurationFrames: 124`（精修在 ≈500k token 上超线性）。跨比例**不能**链式续接（判据是首遍尺寸一致）。⚠️ **1:1 显存余量薄**：`fast` 档 124 帧实测峰值 72.6/79.2 GiB（余量 6.6 GiB）且另有一次被中断 ⇒ 1:1 尽量压帧数；高分辨率档的 1:1（2688×2688）未实测。详见 [`docs/learned-latent-upscale-2k.md`](docs/learned-latent-upscale-2k.md)。
- **`resolutionLock` 清单字段**（两种形态）：① **图锁定** `{ graph, scale, note }` —— 首遍尺寸是图结构的一部分，不能被显式 `width`/`height` 或画布 `aspectRatio` 覆盖（hires 族用这种，只支持 16:9）；② **只锁倍率** `{ scale, note }` —— 首遍照常推导，交付 = 首遍 × scale（2K 族用这种，支持任意比例）。两种形态都**交付 = 首遍 × `scale`**，并**强制带一条 `warnings`** 如实说明首遍与交付的关系（不静默）。`video.upscale` 则相反：尺寸跟着输入视频走，**必须**声明尺寸来源（`upscale.sizing` + `factor` / `shortSide`）且**不得**声明 `resolutionLock`（两者语义互斥，校验器会拒）；`sizing='short-side'` 时还必须留 `params.out_short_side` 注入点，且 `upscale.chunking` 决定显存归谁管（`caller` / `internal`）。契约见 [`docs/tier-strategy-design.md`](docs/tier-strategy-design.md) §2。另新增 `constraints.maxDurationFramesByRatio`（如 `{"1:1": 56}`，**只声明不强制**：渲染不被拦，供 UI/文档/排障提示）——`maxDurationFrames` 是单一数字，表达不了「同一实现在某些比例下余量更小」，所以给 1:1 单独留了个结构化出处；只对实测过的档声明，未实测的不编数字。校验器对比例键做 fail-closed（写错会被判非法，否则静默失效）。

**🔧 修正**

- **「两阶段放大不能与链式续接叠用」是错的**：正确判据是「**同一条链内首遍尺寸一致**」。放大发生在链式存档**之后**（`MiniMaxH3MotionContextSaveLatent` 读的是首遍采样器输出）⇒ 链上流动的永远是首遍 latent，**交付尺寸不参与续接**——一条链里可以有「首遍相同、交付不同」的镜（`-ctx-quality` 1344×768 接 `-ctx-quality-2k` 2688×1536），首遍不同则显式拒跑。runner 按此实现（`chainGraphMismatch`，纯函数）。
- **PDD 清单补 `MiniMaxH3PDDAccApply` 依赖声明**：`minimax-h3-i2v-ctx-balanced-pdd` 及其模板此前漏声明该第三方节点，缺节点时可用性预检会**假装可用**。现已在 `requiresNodes` 补上（缺节点如实置灰，不静默回退）。

**✅ 验证**

- 新增 `scripts/smoke-hires-lock.mjs`（`resolutionLock` 语义 + 插值/学习式两阶段图结构 + 通用契约块：枚举所有带锁的实现）、`scripts/e2e-hires.mjs`、`scripts/e2e-upscale.mjs`、`scripts/smoke-upscale.mjs`、`scripts/probe-2k.mjs`、`scripts/probe-2k-aspect.mjs`（画幅比例出片探针，独立进程直连 ComfyUI 以绕开插件的模块缓存）、`scripts/probe-pdd-sigmas.mjs`、`scripts/analyze-2k-detail.mjs`、`scripts/compare-crops.py`。
- `scripts/smoke-tier-resolution.mjs` **109 断言**、`scripts/verify-h3-variants.mjs` **154 断言**（各份单档清单的 id/档位/尺寸/可编译性），全部通过。
- 新增实测报告：[`docs/2k-pdd-ab-verdict.md`](docs/2k-pdd-ab-verdict.md)（2K + PDD 的 56/124 帧 A/B：全长 **2.02×**、画质持平且判据略优、**音轨逐样本相同**）。
- **画幅比例实机出片**（`fast` 档，产物尺寸从 mp4 box 直读，不信工具自报）：**9:16 → 960×1664 带音轨，638.5s**（首遍 480×832；像素量与 16:9 相同 ⇒ 解比例零代价，耗时落在 `estSeconds` 口径上）；**1:1 → 1664×1664 带音轨，992.8s**（22 / 56 / 124 帧都出片）。⚠️ 1:1 峰值显存 72.6/79.2 GiB（余量仅 6.6 GiB，另有一次运行被中断），且耗时是 `estSeconds` 的 **1.6×**——`estSeconds` 是 16:9 · 124 帧口径，UI 原样显示、**不按帧数或画幅修正**；高分辨率档的 1:1（2688×2688）与 9:16 未实测。

### v1.6.0 — 资产库支持三种载体 · 可删除（2026-09-18）

**✨ 新增 / 改进**

- **入库不再只管图片**：此前只有 `kind === 'image'` 的节点才有「入库」按钮，视频片段、镜头表、分镜文档、提示词这些同样值得跨会话复用的产物只能干看着。现在 **图片 / 视频 / 文本 / 表格** 节点都有「入库」按钮（生成失败、已作废的节点也照有——入库只看节点类型，不看生成状态）。
- **载体（kind）与语义类别（type）拆成两个正交维度**：`type` 决定资产库里的分组与用途（角色 / 场景 / 风格锚点 / 视频片段 / 文本），`kind` 由 type 推导（`character|scene|style → image`、`clip → video`、`text → text`）并决定**怎么存、怎么取回、能不能当 ref 参考图**。两个直接收益：
  - 入库表单的**类型下拉按节点载体收窄**——视频节点只给「视频片段」，文本节点只给「文本」，图片节点仍是「角色 / 场景 / 风格锚点」。服务端还会再校验一遍（比如「视频节点 + 角色卡」直接 400 并说明允许的类型），避免库里出现语义错位的记录——agent 拿到一条 `character:xxx` 会当成参考图去驱动生成，必然失败。
  - `resolveAssetImagePath` 现在**硬性只认 image**，视频/文本资产永远不会被当成 `ref_nodes` 图片传给 ComfyUI；视频/文本要走 `/media?asset=` 时改走 `resolveAssetPath`（此前该路由只认图片，视频资产会 404）。
- **文本资产不落文件，存正文**：入库 `text`/`table` 节点时保存 `text` + `title` + `nodeKind`，取回画布时按 `nodeKind` **还原成 text 还是 table**——表格类资产取回来仍是表格，不会退化成纯文本。
- **资产库可删除**（对话框每张卡片新增「删除」，二次确认）：删除索引的同时**清理库文件**，但有两个安全边界——① 仅当库里没有别的记录引用同一文件时才删（同图多状态/多名字的情况不会误删）；② **画布上已取用的副本不受影响**（它们是各自独立的文件），确认文案里写明了这一点。删除接口是 `DELETE /api/assets?id=…`，返回 `fileDeleted` 说明是否连带删了文件。
- **对话框按载体渲染缩略图**：图片用 `<img>`，视频用 `<video>`（右上角挂「🎬 视频」角标，取不到时回落成「🎬 视频缺失」），文本资产不请求图片、直接把正文摘要显示在缩略图位（6 行截断）。
- **顺带修掉一个 500**：入库名不合法（如含冒号的名字）时 `normalizeAssetId` 抛的是普通 `Error`，路由没转成 `HttpError`，前端拿到的是 500 而不是带原因的 400。（中文名已从「非法」改为合法，见 v1.12.0。）

**🎨 走查中量出来并修掉的两处**

- **「＋ 加入画布」被挤成两行**：加上「删除」按钮后卡片里两个按钮共 144px，实测卡片宽 172.5px 时主按钮只剩 92.5px，文案折成 2 行（截图走查发现，随后改为量 `Range.getClientRects()` 的行数断言）。把资产网格最小列宽 168px → **190px**（主按钮 154px）并加 `white-space: nowrap`，两套主题下按钮都是单行。
- **缩略图占位文字在浅色主题不达 AA**：`.thumb .missing` 借用 `--muted`，而缩略图底色两套主题都是纯黑——浅色主题的 `--muted`（`#5c6470`）压黑底实测只有 **3.51:1**。新增与主题无关的 `--media-fg`（`#aab2bf`，黑底上 ~9:1）。这是**存量问题**，只是此前没有测到资产库对话框。

**✅ 验证**

- 新增 `scripts/smoke-assets.mjs`（**77 项**）：隔离 HOME/配置/skill 目录后 `apply()` 起**真路由**，对 `handleApi`/`handleMedia` 发真请求——覆盖三种载体的入库、非法组合（视频+角色卡、audio 节点、空文本节点、非法名）分别落到 4xx、`GET /assets` 给老记录补 `kind`、视频资产 `/media` 的 content-type 与字节、`to-canvas` 三种产物化（视频→video 节点、文本→text、表格→table）、删除（含**共享文件不误删**、最后一条引用才删文件、文件本就不存在时不报假的 `fileDeleted`）、以及 v1.4 旧库（只有 `{type, image}`）的兼容与覆盖登记不残留旧字段。
- `scripts/preview-canvas.mjs` **46 → 82 项**：新增真浏览器交互段——打开资产库对话框核对三种载体的缩略图分支、分组、按钮与危险色，**开着对话框切浅/深主题**并复测对比度，点删除走确认→确认后列表与分组同步消失（并断言真的发出了 `DELETE`）；再逐个节点核对「入库」按钮的有无与三个下拉的选项集合；正文可滚动、滚到底最后一张卡完整可见；按钮行数与截断用 Range 行盒实测。
- 两个新截图：`e2e-out/ui/canvas-asset-library{,-light}.png`、`canvas-asset-register.png`。

### v1.5.0 — 画布跟随 DSH 浅色/深色 · 顶栏文案与布局（2026-09-18）

**✨ 新增 / 改进**

- **画布页现在跟随 DSH 的浅色/深色**（自动，无开关）：读 `ui-theme` 的 `active.colorScheme`，所以「跟随系统」和自定义主题的浅/深都能正确识别。此前画布页只有一套深色调色板，浅色应用里会是一整块深色。
- **首屏不闪**：宿主把当前浅/深写进 iframe 的 `?theme=`（进 `src`，只读一次，不会因主题变化触发 iframe 重载而丢滚动位置）；随后主题变化走 `postMessage` 实时下发，iframe `onLoad` 时再补发一次兜底。宿主没装主题服务时**不猜**，让画布页按 `prefers-color-scheme` 自己兜底。
- **两套调色板写全**：`studio/app.css` 的 `:root`（浅，默认）/ `:root[data-theme="dark"]` 变量名完全对等，低透明度底色一律用 `color-mix()` 从语义色派生（DSH 自身也是这个写法）。`color-scheme` 两套都声明，原生下拉/滚动条/复选框跟着变。
- **顶栏改为响应式三块布局**：A 品牌 / B 工程参数（画幅·时长·音频·档位·节点数）/ C 按钮。**宽栏一行 A B C**（B 吃掉中间剩余空间，C 靠右）；**窄栏竖直 A B C**（各占一行）。断点 960px。此前参数那串不定长文本（节点多的工程能到 60+ 字）与按钮挤在同一行，窄栏（右侧面板 ~360px）会把按钮推到不可预期的位置。
- **画布品牌文案**：`🎬 短剧画布` → **`🎬 短视频画布`**（本页文档标题、iframe 无障碍名、右栏引导页胶囊、设置页提示一并同步）。标签页仍叫「画布」。
- **顺带修掉两处「只有浅色」的角落**：iframe 内自绘的确认/入库模态框原先是写死的白色内联样式（深色主题下会跳出一块白板），改走调色板并收敛为 `.svs-modal*` 类；深色主题的 `--border` 由 `#2e3342` 微调到 `#363c4d`（原值压在 `--panel-2` 上只有 1.18:1，chip 的 1px 边框几乎看不见）。
- **验证**：新增 `scripts/smoke-canvas-theme.mjs`（28 项，纯 Node：调色板对等 / 调色板之外零颜色字面量 / 每个 `var()` 都有定义 / 首屏时序 / WCAG 对比度 + 边框可分）与 `scripts/preview-canvas.mjs`（46 项，真浏览器：起 stub 服务喂一份覆盖每种节点类型/状态/分区的样例工程，两套主题各量一遍实际合成像素的对比度，**宽栏 1100 + 窄栏 360 两档**断言 A B C 的横/竖两种排法、按钮不越界、无横向滚动，并断言 postMessage 切换、非法取值不误改、无 `?theme=` 时跟随系统偏好）。两者均已进 `npm run smoke`。
- **顺带修掉走查工具的一个洞**：`scripts/lib/ui-probe.mjs` 的 `parseColor` 不认识 `color-mix()` 在计算样式里的形态 `color(srgb 0.05 0.42 0.28 / 0.12)`（通道是 0–1 而非 0–255），会把半透明底静默算错——正是它让「chip 底色」这类元素此前的对比度检查形同空跑。

**📝 待办**

- README 里 [`examples/harness-dialogue-2.png`](examples/harness-dialogue-2.png) 是重命名前的界面截图，顶栏仍显示「短剧画布」，需在运行中的 DSH 里重新截一张。

### v1.4.0 — 画布可挂右侧栏（`canvasHome`）· 边看对话边生成（2026-09-18）

**✨ 新增 / 改进**

- **画布的家变成插件级配置项 `canvasHome`**（设置页 **ComfyUI → 界面**）：`"tab"`（默认，与「对话」并列的视图标签页）或 `"sidebar"`（**右侧栏**标签页）。挂右栏后对话与画布同屏，「跟随最新」自动滚动**第一次真正可用**（此前切到对话会卸载画布 iframe），并且能浮动成可拖拽缩放的面板——这是视图标签页给不了的能力。
- **互斥由结构保证**：插件启动时**只注册选中的那一个家**，所以任何时刻只可能有一个 studio iframe 实例，不存在两个实例抢同一份工程的状态问题（原先设想的「挂载期互斥守卫」不需要了）。代价是**改完需刷新页面**（启动时读一次），设置页写明并给了「立即刷新」按钮。
- **入口照抄宿主原生做法**（`ui-sidebar-files`）：右栏折叠时从会话标题栏右上角的展开按钮进入，在引导页点「短视频画布」胶囊（`guide[].order=5`，排在「工作区文件」「新建终端」之前）。不自造输入框按钮等非原生控件。
- **一份实现、两个家**：两个挂载点复用同一个 `CanvasView`，iframe 的 `postMessage` 桥（`ask-ai` → `inputActions.setDraft`）、工程数据、生成能力、Agent 工具全都与「家」无关。右侧栏服务走 `ctx.inject` **软注入**，宿主禁用右侧栏插件时浏览器半照常加载。
- 新增离线冒烟 `scripts/smoke-canvas-home.mjs`（65 项，v1.5.0 起扩到 90 项）：断言两种配置下的席位注册**互斥**、胶囊定义、配置不可用时回落默认家、右侧栏缺席不抛异常，以及设置页下拉/提示/保存。**它在实现期抓到一个真 bug**：正文席位必须以**实现 id** 为 key（shell 用 `entryKey: definition.id ?? tab.kind` 派发），写成 kind 会静默派发不到、正文退化成「此标签页不可用」。

**📝 文档 / 其它**

- 新增 [`docs/right-sidebar-canvas-research.md`](docs/right-sidebar-canvas-research.md)：DSH 右侧栏扩展点全量调研（三种外挂方式、逐项可行性、官方「不做」清单的影响、实现草图、版本门槛、风险表），含两条被否决的备选路线及其否决理由（运行时「一键换家」按钮；输入框自造入口）。
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 补展示层的「画布的家」分支与配置项说明。

### v1.3.0 — 形状契约 · 链式续接落地（含 i2v）· skill 版本戳（2026-09-15）

**✨ 新增 / 改进**

- **视频形状 `type` 必填**（`r2v` 参考绑定 / `i2v` 首末帧串联）：形状与参数冲突**直接报错并给修法**，此前是静默丢弃参数；`comfy_generate_video` / `comfy_render` / `POST /generate/video` 共用同一张真值表，校验在**上传参考图之前**完成（非法请求零副作用）。视频节点现在记 `params.type`，画布可辨识转场镜 / 锚点式重渲。
- **链式续接（`continuity_from`）全面落地**：同场景续接镜把上一镜的**服务端 latent 逐帧钉进本镜**、**音频从接缝继续**（实测接缝画面差 2.6–7.0，无续接对照 32–68；响度台阶稳定变好）。四档覆盖矩阵全绿，附录含测量口径与已知坑。
- **i2v 也有链式实现**（组「MiniMax H3 首末帧·链式续接」，4 份清单）：模板由 `scripts/make-h3-ctx-templates.mjs` 从普通 i2v 模板**派生**（可复现）。**实测行为契约**：链式 i2v 里 `first_frame_node` **会被丢弃**（钉住的 head 已决定开头约 22 帧）、`last_frame_node` **保留** ⇒ 转场镜「续接上一场景尾镜 + 末帧锚定下一场景首镜」成为当前最优解，锚点式重渲也不再脱离续接链。**fast 档已端到端实测**（链路索引、22 帧 + 1.000s 音频上下文、裁剪与尾对齐补零、非链式反例拒跑全部通过）。
- **续接变成规划期的一等公民**：`story-short-generator` v2.3.0 的镜头表从六列扩到**七列**（新增「续接」列：`起链` / `接 S0x` / `锚定 S0x↔S0y`），自检门扩到**十项**（续接链闭合性、续接可行性）；正片镜走 r2v + 续接，i2v 收敛为「转场镜 / 锚点式重渲」两处专用能力。
- **自带 skill 版本戳刷新**：安装时复制到 `~/.dsh/skills/` 的每个副本带 `.dsh-studio-manifest`（插件版本 + 内容 sha256）；内容没被你改过就**随插件升级自动刷新**，改过就**只提示、不覆盖**（`DSH_SVS_SKILL_REFRESH=off|force` 可关/强制）。

**📝 文档 / 其它**

- 新增 [`docs/shot-chain-continuity.md`](docs/shot-chain-continuity.md)（机制验证矩阵、档位 × 加速件覆盖矩阵、i2v 实测、测量口径与已知坑、复现命令）与 [`docs/video-shape-contract.md`](docs/video-shape-contract.md)（形状真值表、片型对照、i2v ctx 状态与待补项）；[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 补 skill 安装语义（五种情形 + 环境变量 + 回归入口）。
- **仍待补（已在文档记录）**：i2v 链式续接的 balanced / balanced-pdd / quality 三档实测、i2v 续接的**对照重设**（现有对照与上一镜同 seed + 同首帧，会把"同种子趋同"混进音频指标）、接缝的**人工听核**、跨形状续接的端到端实跑。

### v1.2.2 — 字幕写法单源 · I2V/Ref2V 选型文档（2026-09-14）

**✨ 新增 / 改进**

- **字幕与画面内文案的写法收归单一权威**：`h3-prompt-writing` 该节升级为「字幕与画面内文案（唯一权威版）」，四条定稿写法 + 失败写法 + 容量阈值 + 档位口径集中一处；`story-short-generator` / `brand-promo-video-generator` **只引用、不复述**（原先各自带一份简化版，漏限定词会导致字幕整段不烧，属已实测缺陷）。画面内文案与字幕**同源同法**（标牌 / UI / 品牌文案同理）。
- **适用面扩到「声明支持字幕的实现」**：H3 走结构化内嵌路径（Ref2VA 的 `detailed_description`、I2VA·FL2VA 的 `integrated_multimodal_description`），非 H3 走自由格式路径（英文引号逐字声明紧随对白 / 文案句，**不用末尾中文指令**）；两条路径的四条写法一致。
- **档位口径写清**：字幕能力是**实现级属性**，判定权在逐镜自检门；**没有「某档必须出字幕」的硬规则**（默认 `quality`，同档换实现前先按取证入口验证）。
- **新增选型参考文档** [`docs/i2v-vs-ref2v-and-model-comparison.md`](docs/i2v-vs-ref2v-and-model-comparison.md)：I2V 与 Ref2V 的机制差别、角色一致性 / 分辨率 / 时长 / 速度 / 音频与字幕 / 部署成本逐维对照（LTX-2.5 vs MiniMax H3）、按镜头类型的选型建议与未验证清单。**该文不属于插件契约**（插件侧只说能力、保持模型无关）。

**📝 文档 / 其它**

- 修正 `docs/tier-strategy-design.md` 中指向旧节名的两处失效引用（节名已改）。
- 公开文档不再出现测试机器的型号与显存数字（延续 v1.2.1 的口径）；技术前提（架构、无 FP8 路径、无 nvcc）全部保留。
- 本版为**技能 + 文档**版本：接口、档位契约与工作流清单零变化。

### v1.2.1 — 文档（2026-09-14）

- 公开文档不再点名测试机器（README / skill / docs 一致），耗时数字保留但注明**只作量级参考**、随硬件与版本浮动；docs 里的实验报告改按架构描述（sm_80 单卡），技术前提（架构、无 FP8 路径、无 nvcc）全部保留。
- 这一版是**纯文档版本**：为了让 npm 页面渲染到清理后的 README 而发布。

### v1.2.0 — 档位契约 · 策略模型 · PDD 8 步（2026-09-14）

**✨ 新增 / 改进**

- **受控三档 `tier`（`fast` / `balanced` / `quality`）**：一个工作流 json = 一个档位实现（`group` = 家族），`comfy_generate_image(tier=…)` / `comfy_generate_video(tier=…)` / `comfy_render(tier=…)`。**工具面不接受 `workflow=`**（实现由配置解析）。请求**不存在的档位显式报错并列出可用档位**（不静默换档）；分辨率＝清单声明的长边 × 画布比例推导（只传一边宽高时另一边按比例补出来）。
- **视频清单从 2 份扩到 18 份**：参考生成（ref2v）与首末帧生成（i2v）各有 `fast` / `balanced` / `balanced-sol` / `quality` / `quality-sol`，外加每条能力的抽帧与内部诊断清单——档位与加速实现可以按能力自由组合。
- **策略＝每能力一条内置默认 + 你自己命名并组合的策略**：设置页「＋ 新增策略」起名 + 逐档挑实现（**挑 ≥1 档即可**，可跨清单组合），支持重命名 / **编辑档位** / 删除。**策略声明它提供哪些档位**：没挑的档位在设置页逐档区与工具条都不出现，**显式**请求会报错（不回退到别的实现），**不指定档位**时按该策略自身最靠前的档解析。
- **PDD 8 步蒸馏（可选，需自装第三方节点包与权重）**：`nfe=8` 就拿到成片档以上的细节量——ref2v **184.7s**、i2v **178.8s**（同条件 20 步成片档 394.4s / 392.4s，帧锐度还高 +10.3% / +7.9%），叠加 Sol-Attn 后 **137.3s / 134.1s**。落地为四个普通清单，**不做隐式默认**（`priority<0`，缺节点时如实置灰）。
- **设置页能力×档位矩阵**：逐档下拉按家族分组、带实测耗时与「缺哪个节点」标记，不可用实现置灰；策略单选 + 策略管理（新增/重命名/编辑档位/删除）。
- **i2v 改用 FL2VA base**（修正原先"用 Ref2VA base 跑 i2v"的跨变体错配），新增独立配置键 `models.h3FlUnet` / `models.h3FlFastLora`（env `DSH_SVS_H3_MODEL_FL` / `DSH_SVS_H3_LORA_FL_FAST`），旧键只作用于 ref2v。

**⚠️ 升级须知**

- 旧视频清单 id `minimax-h3-ref2v` / `minimax-h3-i2v` 已拆成上表里的单档清单；配置中指向旧 id 的 `preferred` **不再决定视频档位**（改由 `tiers` / 策略决定），但旧 **asset id 仍按继承规则生效**（`assetOverrides` 不必改）。
- i2v 换 base 需额外下载 FL2VA 权重（+21GB 左右）；不想多下可用配置钉回旧组合，见下方「版本兼容」。
- 视频默认档是 **`quality`（20 步，最慢最贵）**，技能与手工调用建议显式传 `tier=`。
- 新的策略模型要**重启插件**（或导入/删除任意清单触发注册表重载）后才会出现在设置页。

**📝 文档**

- 新增 [`docs/tier-strategy-design.md`](docs/tier-strategy-design.md)（档位/策略契约全文，含"策略声明它提供哪些档位"的解析语义）与 [`docs/minimax-h3-video-benchmark.md`](docs/minimax-h3-video-benchmark.md)（A/B 实测）；[`docs/minimax-h3-acceleration-lora.md`](docs/minimax-h3-acceleration-lora.md) §9.9 收录 PDD 复核（含先前"不可用"结论及其两个成因的更正）。

---
