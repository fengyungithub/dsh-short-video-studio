# 画布优先 · 未解决问题清单

> 日期：2026-11-27 ｜ 对应提交：`63fcdd8`（机制）、`6058545`（六 skill 迁移）
> 状态：六个 skill 已能投影（48 节点），但下面这些是**还没做/没验证**的，不要当成已完成。
> 每条给「影响 / 现状 / 下一步 / 验收」。

---

## P0 · 上生产前必须解决

### P0-1 真实宿主活实验还没做
- **影响**：所有 `canvas_apply` / 字段回写测试都是「脚本构造宿主 + 真插件代码」，不是运行中的 DSH 会话；宿主注入的 `workspaceRegistry` / 路由 / 工具注册可能与测试夹具不同。
- **现状**：单测/冒烟覆盖了数据层与 HTTP 路由，但 `canvas_apply` 作为**宿主工具**调用一次还没验过。
- **下一步**：在运行中的 DSH 里对真实会话跑：`canvas_apply({ planPath, dryRun:true })` → 正式 apply → 画布改字段 → `canvas_pull({apply:true})`。
- **验收**：真实会话里节点出现、JSON 被写回、重启后仍在。

### P0-2 批准指纹没有绑定字段
- **影响**：`canvas_approve(target='assets'|'storyboard'|...)` 目前仍按旧的 content 哈希/人工确认；record 节点改字段不会让对应批准失效，可能「批准过的分镜被改过还显示已批准」。
- **现状**：字段写入有 `audit`，但 `project.approvals` 没接字段哈希。
- **下一步**：批准指纹 = `{dataset, rev, 被批准节点/字段的 hash 集合}`；字段写入 / `canvas_apply` 冲突解决后重算；失效时 UI 角标 + 重新批准。
- **验收**：改一个已批准的 `h3Prompt` → 对应批准立刻失效；只改只读派生字段不失效。

### P0-3 旧画布迁移只覆盖一种情形
- **影响**：旧节点可能重复/丢编辑。当前只做了「按 `source.path` 认领」和「`text`→`record` 升级」；没有 `source` 的旧节点、非 storyboard 的旧 kind、旧 `report` 之外的结构都没有迁移路径。
- **现状**：新 plan 重投时，同 `source.path` 会原地升级；无 `source` 的旧节点仍会与 plan 节点并存。
- **下一步**：迁移工具/预检（列出无 source 的同名节点、给出合并/作废选项）；或首次 apply 时按标题做一次显式确认。
- **验收**：真实老会话（如 `.tmp-canvas-backup-*`）投影后节点数 == 48，无重复。

---

## P1 · 影响日常使用

### P1-1 `record` 卡动作栏（record 已修，stage/character 仍未接）
- **影响**：record 卡（段卡/场次卡/角色卡等）在画布详情里没有「删除 / 分组 / 上移 / 下移 / 作废」，只能靠 API 或 AI。
- **现状**：`record` 已修（`ba8b20a` 起渲染字段后走通用动作栏，含删除/分组/上下移/作废）；`stage` / `character` 仍提前 return，没有动作栏。
- **下一步**：把通用动作栏抽成 `appendNodeActions(card,node)`，stage/character 也调用。
- **验收**：record 卡详情有删除/分组/上下移/作废，且不破坏字段编辑。

### P1-2 数组字段编辑只是第一版
- **影响**：`cuts` 仍只读；`flow` 用 `json` 文本域直接改 JSON，没有逐行/结构化编辑器，也没有字段级 schema 校验（只在前端 parse JSON）。
- **现状**：`json` 字段能保存任意数组/对象；坏 JSON 会被前端拦住，但结构不合业务 schema 要等 skill `validate`。
- **下一步**：`list` + row editor（增删行、字段级控件）；`json` 保存前可选调用 skill 的 schema/validator；错误定位到字段。
- **验收**：不改 JSON 文本也能增删一句台词/一个切；非法结构在字段旁提示。

### P1-3 冲突解决只有单字段入口
- **影响**：字段保存的 409 有画布内三方弹窗；但 `canvas_apply` 批量冲突只返回清单，画布上没有解决入口，AI 只能重跑或 force。
- **现状**：apply 冲突跳过该节点并 `ok:false`；UI 没有「查看冲突 / 采纳画布 / 采纳 JSON」面板。
- **下一步**：冲突写进节点 `params.conflicts`，画布显示角标 + 解决面板；解决后重跑 apply。
- **验收**：两边都改时画布上能逐字段选边，选完 apply `unchanged`。

### P1-4 结构编辑缺失，旧 plan 能回滚画布改动
- **影响**：画布不能增删段/切/场；staging 的拖动改动如果拿**旧 plan** 重投会被回滚（文档已警告）。
- **现状**：plan 的 `data`/`values` 是整卡真相；结构化增删没有 API。
- **下一步**：结构编辑走「skill 重算 + plan diff」；旧 plan 检测（plan 与 JSON hash 不一致时拒绝 apply 或提示先 pull）。
- **验收**：旧 plan 重投不会静默回滚；增删段有明确入口。

### P1-6 角色视觉流程约束（设定图 / 参考图集）
- **影响**：设定图没有审核状态；参考图集 intake 手工拆；改 cast 视觉字段不会让两者 stale；视频没有校验参考图集锚点确认；sheet 可能被误当 ref_nodes。
- **现状**：设定图/参考图集各自能生成，但只是软关联。
- **需求**：见 [requirements/character-visual-pipeline.md](requirements/character-visual-pipeline.md) 的 R1–R5。
- **验收**：改 `image.sheet` → 两产物标脏；锚点未确认 → 视频拒绝；sheet 传 ref_nodes → 拒绝。
### P1-5 依赖/失效传播没接到字段
- **影响**：改了角色卡/场景卡，下游段卡/镜头不会标 stale；`canvas_get` 的失效图基本没用起来。
- **现状**：`depends_on` 能建边，但字段变更不触发失效；plan 只在投影时算。
- **下一步**：字段级依赖声明（哪些字段被下游消费）+ 写入后沿边标 stale；画布显示角标。
- **验收**：改场景卡光照 → 相关段卡显示 stale。

---

## P2 · 架构/清理

### P2-1 `page` / `report` 过渡没收尾
- **影响**：文档、工具描述、旧脚本里仍有 `report`；用户会看到两个词。
- **现状**：新写入归一 `page`，旧节点兼容；`docs/canvas-projection-spec.md` 已加说明，但 README/USER-MANUAL/部分脚本未清。
- **下一步**：全仓 grep `report` 清理；保留一处「旧别名」说明。
- **验收**：新文档/工具描述不再出现 report（除兼容说明）。

### P2-2 多 skill 同画布的边界
- **影响**：project / canvas 可以同时跑多个 skill；`groupOrder` 合并、同 `dataset` 名、同 `key`、节点数 100+ 的折叠/搜索都没验证。
- **现状**：`key` 带 skill 前缀（`outline:`/`cast:`…），dataset 名不同；groupOrder 是追加合并。
- **下一步**：多 skill 同画布冒烟；节点数 >60 的折叠/搜索验证；同名 dataset 冲突策略。
- **验收**：一条龙 48 节点同画布可读、可定位、无 key 冲突。

### P2-3 staging 两套实现漂移
- **影响**：`staging-report.html` 里有一套拖拽/几何算法，画布 `stage` 卡里又有一套；改一边另一边会漂。
- **现状**：画布 stage 卡已能拖、能回写；报告仍是独立 HTML。
- **下一步**：二选一：报告只读导出（不再提供拖拽），或加对拍测试锁定两套行为。
- **验收**：同一份 staging.json 在两边的 `places` 结果一致。

### P2-4 character-refs 没画布契约（两个节点，不合并）
- **影响**：角色设定（cast）和参考图集（character-refs）是两份独立产物，但画布只有 cast 卡，参考图集没有节点；手工出的定妆图只是临时 image。
- **现状**：`novel-characters` 明确不出图；`character-refs` 有 `asset.json` + 多视图 + 版本 + 确认 + 过期判定，还未接画布 plan。
- **下一步**：character-refs 的 plan 已实现（每份 asset.json → 一个「参考图集」节点），还差在渡口跑出 asset.json 后 apply（`record + layout:"gallery"` + `mediaList` 视图，或兼容 `character`）；与 cast 卡按 `meta.character` 关联，不合并。cast 卡只保留文字/提示词。
- **验收**：同屏能看到 cast 卡（文字）和参考图集卡（多视图/版本），改 cast 提示词能让参考图集按 dependsOn 标过期，但不会把图塞回 cast 卡。

### P2-5 审计/可观测性不足
- **影响**：字段写入有 `project.audit`；`canvas_apply` 投影、冲突解决、批准失效没有完整审计；出问题只能看 project.json。
- **下一步**：apply/解决冲突/批准失效都写 audit；`canvas_get` 或设置页能看最近操作。
- **验收**：一次投影 + 一次回写 + 一次冲突解决可完整追溯。

### P2-6 安装/分发仍有坑
- **影响**：开发态默认不同步；旧备份 `.backup` 会堆积；用户机器上的 skill 副本可能落后。
- **现状**：已加 `npm run skills:sync`；旧版无哈希会备份后升级。
- **下一步**：开发态提示更明显；备份清理策略；发布前校验安装副本含 plan.mjs/canvas.json。
- **验收**：新装/升级后 `~/.dsh/skills/*/scripts/plan.mjs` 存在，SKILL.md 含 canvas_apply。

---

## 验证缺口（不是功能，是测试）

- 并发：两个会话同时 apply / 字段保存；`saveProject` 有 per-session 锁，但跨进程无锁。
- 外部改 JSON：skill 脚本重写 JSON 与画布脏字段并发；目前靠 hash 冲突，未做压测。
- 跨平台：Windows 路径分隔符、大小写文件系统、`rename` 原子性。
- 性能：单画布 48/100/200 节点的首屏、轮询、字段保存延迟。
- 真实 ComfyUI：生成按钮（image/video）只验了 400 分支，未验真实生成并回填节点。

---

## 建议顺序

1. P0-1 活实验（半天）→ 2. P1-3 冲突面板 + P0-2 批准指纹（1–2 天）→ 3. P1-1 动作栏 + P1-2 数组编辑（2–3 天）→ 4. P1-4/5 结构与失效（1 周）→ 5. P2 清理。
