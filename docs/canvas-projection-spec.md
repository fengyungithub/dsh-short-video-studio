# 画布投影规格（按制片流程逐 skill 确认）

> 每个 skill 决定何时写、写什么、依赖谁；插件只记类型 / 参数 / 元数据 / 依赖。
>
> **v1.24**：下表的「报告节点」统一改用 `kind: page`（`report` 保留为旧别名，旧节点照常渲染）；
> 结构化产物（分集梗概 / 场次卡 / 段卡）用 `kind: entity`（`form` 是编辑态）（字段级可编辑 + `source` 坐标）。
> 六个 skill 已全部按新机制落地（各自 `scripts/plan.mjs` + `canvas_apply`；当前合计 49 节点，不含 character-refs 参考图集）；`novel-staging` 用 `entity + view.theme=novel-staging/stage`，并且从 P2 起也带一个报告页（`page.report` 数据 + 可选 HTML）；其余用 `entity` + `page`。

## ① novel-outline（改编大纲）
| 节点 | 数量 | 内容 | 可改 |
|---|---|---|---|
| 大纲报告 | 1 | 嵌入 `outline-report.html`（KPI 带 / 关键决策 / 爽点时间轴 / 调度矩阵 / 14 道门） | 只读 |
| 分集梗概 | 6 | 每集：梗概 + 开场钩子 + 结尾悬念 | ✅ |

## ② novel-characters + character-refs（**两个节点**，早期稿的「合并成一卡」作废）
| 节点 | 数量 | 内容 | 可改 |
|---|---|---|---|
| 角色设定（cast） | 每角色 1 | 一句话 + 外貌散文 + 气质 + 音色提示词 + 单张形象提示词 + 设定图提示词 + 设定图 media | ✅ 文字字段；设定图只读 |
| 参考图集（character-refs） | 每角色 1（plan 已实现，待跑 asset） | `front-full` 锚点 + face/side/back/细节视图；每张图带版本、确认、过期状态 | layers 可编辑回写 asset.json；重建交给 character-refs |
| 角色设定报告 | 1 | 嵌入 `cast-report.html` | 只读 |

- **skill 定义是两份产物**：`novel-characters` 明确「本 skill 不出图」，`image.sheet` 只是下游版面指令；`character-refs` 有自己的 `asset.json` + PNG + 视图/版本/确认。
- 两张节点按 `meta.character` 关联；只有 character-refs 真的消费 cast 文字/提示词时才加 `dependsOn`。
- 单体「总览卡」可以作为展示视图，但存储不合并——否则会丢掉参考图集的版本与确认。
- **参考图集 plan 已实现（`skills/character-refs/scripts/plan.mjs`）；渡口还没跑 character-refs，所以画布上暂时只有 4 张 cast 卡。**

## ③ novel-art（美术设定）
| 节点 | 数量 | 内容 | 可改 |
|---|---|---|---|
| 场景卡 | 3 | 设计意图 + 一致性锚点（文本行）+ 光照变体 + 空景提示词 | ✅ |
| 道具卡 | 2 | 戏剧功能 + 锚点 + 状态变体 + 白底提示词 | ✅ |
| 美术报告 | 1 | 嵌入 `art-report.html` | 只读 |

## ④ novel-script（剧本）
| 节点 | 数量 | 内容 | 可改 |
|---|---|---|---|
| 场次卡 | 9（每场 1） | 该场节拍流全文（剧本格式：`（动作）…` / `【角色】「台词」（语气）`） | ✅ |
| 剧本报告 | 1 | 嵌入 `script-report.html`（时长仪表 / 分集剧本 / 按角色台词本） | 只读 |

## ⑤ novel-staging（站位）——新建「站位」节点类型
| 节点 | 数量 | 内容 | 可改 |
|---|---|---|---|
| 站位卡 | 9（每场 1） | 上半：平面图（items 画矩形 + places 画小人，**可拖**）；下半：站位文本 | ✅ 双向同步 |

- 平面图由画布按 `staging.json` 数据自己渲染（不嵌 iframe）
- 几何算法（落点 / 同侧排序 / 方位）**从 novel-staging 移植**，不重写
- 地点物品清单（items）不上画布

## ⑥ novel-storyboard（分镜）
| 节点 | 数量 | 内容 | 可改 |
|---|---|---|---|
| 段卡 = 视频节点 | 10（每段 1） | h3Prompt + 走位 + 环境声 + 音乐 + 该段的 2–4 个切（每切：出图提示词 / 景别 / 运镜 / 时长）+ 视频产物 | ✅ |
| 分镜报告 | 1 | 嵌入 `storyboard-report.html` | 只读 |

- 切**内嵌**在段卡里，不单独建节点
- 段卡**就是视频节点**

## 节点总数

| 层 | 节点 |
|---|---|
| ① outline | 1 + 6 = **7** |
| ② 角色设定（cast） | 4 + 1 = **5**（参考图集另 4 个，待落地） |
| ③ art | 3 + 2 + 1 = **6** |
| ④ script | 9 + 1 = **10** |
| ⑤ staging | 9 + 1 = **10** |
| ⑥ storyboard | 10 + 1 = **11** |
| **合计（当前六 skill）** | **49** |
| **合计（含参考图集节点）** | **53** |
