# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目

`dsh-short-video-studio` 是一个 **DeepSeek Harness 双面插件**（宿主半 Node + 浏览器半 React）：给每个会话挂一个「画布」视图，把生成请求经能力注册表派发到**本地 ComfyUI**（图片 FLUX、视频 MiniMax H3 音视频），产物落进会话画布；自带一条 skill 管线（大纲 → 角色 → 画风 → 美术 → 剧本 → 站位 → 分镜 → 视频）。模型无关：FLUX/H3 只是内置默认 manifest，换模型 = 加一份 JSON。

版本号在 `package.json`，README 是用户手册级长文，`docs/` 是设计/实验档案（索引见 `docs/README.md`；实测数字的 canonical 口径在 `docs/benchmarks.md`）。`docs/ARCHITECTURE.md` 的已知债一节部分已被 `docs/architecture-review-2026-12.md` 推翻，以新文为准。

## 常用命令

Node `^22.19.0 || >=24`，纯 ESM，**无构建步骤、无运行时依赖**。

### 开发 / 本地安装

```bash
dsh plugin --profile web add file:$PWD   # 以本地源码安装
dsh web                                  # 重启宿主；会话出现「画布」tab
```

- 改宿主半（`lib/index.js` 等）需重启插件/宿主；改画布页（`studio/`）刷新浏览器即可（静态资源 no-cache）。
- 自带 skill 默认在每次启动同步到 `~/.dsh/skills/`；从 git 工作树加载时想关掉自动同步：`DSH_SVS_SKILL_SYNC=auto`（`off` 彻底关）。手动同步：`npm run skills:sync`（`-- --force` 连用户改过的也覆盖）。
- 编辑 `skills/` 后要看到效果，必须让它同步到 `~/.dsh/skills/`（默认重启即同步）。

### 测试

```bash
npm run smoke                             # 发布门：97 个纯 Node 脚本，不需要 ComfyUI
node scripts/smoke-canvas-api.mjs         # 迭代时单跑某一个（每个脚本都独立可跑）
npm run smoke:production                  # 只跑制片门
```

`npm run smoke` 里每个 `scripts/smoke-*.mjs` 都是自包含断言脚本（打印 `ok -` / `✗`，失败退出码非 0）。**改契约就加/扩一个 smoke，并接进 `package.json` 的 `smoke` 链**——这是本仓库的事实测试面。

```bash
node scripts/skill-check.mjs <skill>                    # 静态检查 SKILL.md / 工具名 / 参数 / 枚举 / STEP
node scripts/skill-dryrun.mjs --skill <skill> --list-steps
node scripts/skill-dryrun.mjs --skill <skill> --scaffold > /tmp/s.json
node scripts/skill-dryrun.mjs --skill <skill> --scenario /tmp/s.json   # 真工具 + 真门，假 ComfyUI
node skills/<skill>/scripts/selftest.mjs                # 每个 skill 的确定性质量门自测
```

浏览器走查（`preview-canvas` / `preview-toolbar` / `preview-settings`）需要本机 `puppeteer-core` + Chrome；缺了会显式 SKIP 并退出 0，因此不能把它们当唯一验证。

需要真 ComfyUI（`localhost:8188`）的：`npm run e2e:tier` / `e2e:voice` / `e2e:interpolate`、`scripts/e2e-*.mjs`、`scripts/probe-*.mjs`、`scripts/bench-h3.mjs`。

工作流变体是生成物：`npm run wf:gen`（模板 → `workflows/`）、`npm run wf:verify`。**不要手改 `workflows/minimax-h3-*` 生成文件**，改 `scripts/h3-templates/` 或生成器。

### 发布

```bash
npm version patch                         # 打 vX.Y.Z tag
git push origin main --follow-tags        # CI 跑 npm run smoke → npm publish → 自动 GitHub Release
```

## 架构

### 四层 + 一条正交轴（`docs/refactor-skill-first-architecture.md`）

| 层 | 内容 | 边界 |
|---|---|---|
| L4 skill | `skills/<name>/`：流程唯一真相、产 JSON/报告、声明用哪些门 | 不写死 manifest id/模型名 |
| L3 门基座 | `tools/pre-execute` / `post-execute` 拦截点 + `approvals` / `askLedger` 账本 | 不判断业务顺序；契约门 vs 流程门 |
| L2 画布 | `project.json`：节点、依赖图（读时派生）、失效（现算）、数据集坐标、回写 | 不决定流程、不决定门该不该开 |
| L1 能力 | `CAPABILITIES × TIERS → workflows/*.json`（数据） | 不认识「镜头/段/集/爽点」等片型词汇 |

正交轴：skill 的 JSON 数据（数据集）既可由 skill 渲染成报告，也可投影成画布节点；方向是双向的（`canvas_apply` 投影，`canvas_pull` / 字段回写拉回）。

### 代码地图

| 路径 | 职责 |
|---|---|
| `lib/index.js` | 宿主半全部：配置、ComfyUI 客户端、渲染编排、注册表解析、画布存储/路由、32 个 Agent 工具、GUIDANCE、skill 安装、归档搬迁、`_internals` 测试出口。文件 ~14k 行，按注释锚点/grep 找位置 |
| `lib/manifest.js` | 契约引擎：`CAPABILITIES`、`TIERS`、`validateManifest`、注入原语（`scalar` / `image` / `video` / `audio`）、`$assets` 占位、`$model` 哨兵、`buildGraphFromManifest` |
| `lib/client.js` | 浏览器半：只注册一个「画布的家」（`canvasHome` = `tab` 或 `sidebar`）、ComfyUI 设置页、主题桥 |
| `studio/` | 自包含画布页（index.html + app.js + app.css + markdown.js），无构建、无框架依赖；14 类节点详情渲染器 |
| 画布 v2 模块 | `canvas-api.js`（节点校验/字段）、`canvas-plan.js`（plan 校验/投影）、`dataset.js`（JSON 数据集 + 指纹）、`projection.js`、`graph.js`（派生边/失效）、`store.js`（rev/冲突的纯逻辑）、`writeback.js`、`build.js`（`params.build.inputs` 指纹）、`context.js`（上下文装配） |
| 媒体后处理 | `concat.js`（ffmpeg 优先，无则 ComfyUI 节点左折叠）、`upscale.js`、`regenerate.js`、`refine.js` + `refine-targets.js` |
| 其他 | `assets.js`（跨会话资产库）、`report-render.js` / `report-export.js`（报告 blocks + HTML 导出）、`archive-move.js`（归档搬迁）、`convert.js`（ComfyUI 导出 → manifest） |
| `workflows/` | 81 份工作流 manifest（数据）；H3 一个 json = 一个档位实现 |
| `scripts/` | 200+ 冒烟/e2e/生成/bench 脚本；`scripts/h3-templates/` 是 H3 清单的手写源 |
| `schemas/` | manifest / 剧本包 / dry-run 场景的权威 JSON Schema |

### 一次生成的路径

```
Agent 工具（comfy_generate_video / comfy_render）
 → runRender：resolveSessionRoot → getRegistry → resolveManifest / 档位解析
 → 上传参考（画布节点媒体或 asset id）→ buildGraphFromManifest（$assets/注入/LoRA）
 → POST /prompt → 轮询 /history → 下载 → persistMedia 到 canvas/<sid>/
 → 写节点 params（tier/implementation/seed/width/height/refs + build.inputs 指纹）
 → studio 刷新可见
```

- 生成能力按 `CAPABILITIES`（`image.text2image`、`video.reference2video`、`video.refine`…）解析；档位 `fast/balanced/quality` 是**项目配置**，不是工具参数。
- 注册表优先级：内置 `workflows/` < 用户 `~/.dsh/dsh-short-video-studio/workflows/`（同名遮蔽）< `assetOverrides` / 环境变量。
- 拼接不是模型能力，刻意不进注册表：`video_concat` 按环境选 ffmpeg 或 ComfyUI 节点链路。

### 画布数据模型（`docs/canvas-node-rules.md`、`docs/canvas-projection-spec.md`）

- 存储：`<workspace>/canvas/<sessionId>/project.json`（原子写 + per-session 写锁）；媒体只伺服 `canvas/<sid>/` 内的路径；跨会话资产在 `<root>/.dsh-assets/library.json`。
- `kind` 只说明**存什么**：`text` / `table` / `entity` / `image` / `video` / `audio` / `page`。`form` 只是 `params.editor`，不是 kind；`report` 是 `page` 的旧别名。
- 四套关系不要混：`params.source {dataset,path}` 是数据坐标；`params.dependsOn` 是消费关系；媒体字段/`assetId` 是产物归属；`node.group` 是展示分组。
- 依赖边**读时派生**（`lib/graph.js:deriveEdges`，优先 `params.build.inputs`），`project.json` 不存 edges；失效 `ready/stale/blocked/unknown` 也是纯函数现算，**只标记不删除**。
- 写入正在收敛到 `POST /canvas/commit`（v2 P3）：带 `expectedRev` 时冲突返回 409，不做 last-writer-wins；`lib/store.js` 是这套事务语义的纯逻辑。字段回写走 `POST /canvas/node/:id/fields`，其余旧通道逐步并入。
- 详情页类型（14 类）是 **UI 分类**，来自 `params.view.kind` / `role` / `assetType` / `theme`，不新增存储 kind（实施记录：`docs/plans/canvas-detail-views-plan.md`）。

### skill 管线（L4）

自带 10 个 skill：`novel-outline → novel-characters / character-refs → novel-style → novel-art → novel-script → novel-staging → novel-storyboard → novel-video`，外加 `skill-dryrun-debugger`。前 7 个是从 `shuohao-skills` fork 的副本并已分叉，上游关系与改动清单见 `skills/FORK.md`。

每个 skill 的固定形状：

- `SKILL.md`：流程、门控、失败梯度（插件对流程零认知）。
- `scripts/<name>.mjs`：确定性校验 + 质量门；`scripts/selftest.mjs` 是回归。
- `scripts/plan.mjs`：**画布投影的唯一运行时执行者**，产 `canvas-plan.json`。
- `canvas.json`：人读契约 + lint 输入。**插件不执行这里的模板**，AI 也不手写节点。
- `gates.json`：管线 7 个 skill 的门集与 `note` 必须一致（`reason` 逐份写，不参与比对；`smoke-skill-gates` 校验）。门声明按「任一 skill 要开就开」（OR）合并；没有门集的 skill（`skill-dryrun-debugger`）不得带这个文件。
- `theme.json` + `view/*.js|css`：需要自管编辑器的节点（剧本、分镜段、站位）才用；主题资产按 `theme.json` 的 `version` 做缓存戳，改 JS/CSS 时记得升版。

投影链路：`plan.mjs → canvas_apply`（按稳定 key 幂等 upsert；人改过的字段靠 baseHash 防覆盖；同字段两边都改报冲突）。回写链路：画布改字段 → `canvas_pull({apply:true})` / `POST /fields` → 写回 skill JSON。

门的解析层级：手动开关 > 多 skill 声明严格合并 > 常量基线。门 id 共 12 个；`h3` / `capacity` 是契约门（与片型无关），其余是流程门（`shotTable` / `shot` / `config` / `approval` / `production` / `geography` / `space` / `imageReview` / `videoReview`）。批准门要求每条批准绑定一条真实的 `ask_user_question` 答复（`project.askLedger`），AI 不能自批。

## 硬约束

1. **流程只在 skill**。`GUIDANCE`（`lib/index.js`）只写工具契约 + 硬约束 + skill 指针；不要在插件代码或 GUIDANCE 里复述流程、片型或具体 skill 名。
2. **能力词汇，不写模型/工作流 id**。skill 与 prompt 里不出现 `minimax-h3-ref2v-quality` 这类实现 id；换实现是配置面的事。
3. **一个节点 = 一个审阅单元**，不是一条数据记录。派生内容（切、锚点、节拍、计数）是父节点的字段，不拆节点。
4. **一产物一 owner**。生成图写回 owner 节点的 media 字段（`comfy_generate_image_request` 已实现），不要新建同类兄弟卡。
5. **edges / stale 不落盘**。不要给 `project.json` 加 `edges`，也不要手动「取消失效」——条件恢复后自然回 ready。
6. **媒体要进 `canvas/<sid>/` 才能被画布伺服**。投影外部文件时先拷贝并改写路径，否则 403/空白。
7. **不加运行时依赖、不加 bundler、不引构建**。`studio/` 必须保持自包含；宿主半刻意零 `@deepseek-ai/*` import（工具用原生 ToolDefinition，服务走注入 `ctx`）。
8. **主题双调色板变量必须完全对等**，调色板块之外零颜色字面量（`smoke-canvas-theme` 强制）；低透明度底色用 `color-mix()` 从语义色派生。
9. **所有可写路由要 token**（`x-dsh-svs-token`；`/media` 走 query）；文件路径一律走 `safeRelative` → `resolve` → `inside` → `realpath` 五步校验。新增路由照此办理。
10. **不要直接编辑 `~/.dsh/skills/` 里的已安装副本**：它们带内容哈希戳，改过后插件永不自动升级该副本。改本仓库 `skills/`，再 `npm run skills:sync`。
11. **改契约/行为就补测试**：新增或扩 `scripts/smoke-*.mjs` 并接进 `npm run smoke`；改 skill 还要跑 `skill-check` + 该 skill 的 `selftest`；改 `gates.json` 注意管线各份的门集与 `note` 必须一致。
12. 注释、日志、UI 文案、文档以中文为主；提交信息用 `feat(scope): …` / `fix(scope): …` 的中文短句。

## 已实测的环境事实（避免重复踩坑）

- H3 的 `length` 走 **17k+5 网格**且训练区间 **124–362**；`fast` 长边 832、`quality` 1344。
- 参考图里**不能有任何文字**（会被视频模型烙进画面）；多视图拼成一张图会生成多个角色副本。
- 本机可能没有 ffmpeg：拼接会自动退化到 ComfyUI 节点链路（`LoadVideo → GetVideoComponents → ImageBatch/AudioConcat → CreateVideo → SaveVideo`）。
- 浏览器类脚本缺 `puppeteer-core`/Chrome 时 SKIP，不代表 UI 已被验证。
- `lib/index.js` 的 `_internals` 是测试专用出口：新增纯函数想被 smoke 覆盖时从这里暴露，而不是把 IO 抽出来。
