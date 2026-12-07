# 提示词归属（prompt 属于产物节点）

> 版本：v1.26（2026-12-02）｜ 取代旧文档「分档提示词库（prompt bank）」
> 结论：**提示词存在 `image` / `video` 节点自己的 `params.prompt` 里，不再自动建文本节点。**
> 决策与取证见 [`plans/storyboard-video-ref-node-plan.md`](plans/storyboard-video-ref-node-plan.md) §13（D7–D9）。

---

## 1. 为什么改

旧实现（v1.25 及以前）每生成一个视频，都会额外建一个 `kind=text` 的提示词节点：

- `params.promptBank = true`、`params.promptFor = <视频节点 id>`、标题「<镜名> 提示词（分档）」；
- 视频节点同时还存一份 `params.prompt` —— **提示词有两份**；
- 在卡片上改提示词只改前者（[`studio/app.js`](../studio/app.js) 的 `appendPromptEditor`），
  文本节点正文要等下一次重生成才同步 ⇒ 两份会分叉；
- 画布 UI 早就按「提示词并入产物卡」做了（CHANGELOG「画布改成卡片墙」），
  **数据层还在建文本节点**，两套设计并存。

实测事故（session `15ab2214…`，2026-12-02 09:30）：在视频卡上改提示词点「重生成」后，
参考图、镜号、片段归属、自检结论全部丢失（当时重生成端点还读错了键名 `refNodes` vs `ref_nodes`）。
那次事故同时促成了 D8（recipe 重放）与 D9（重渲合并 + 版本）。

## 2. 现在的契约

### 2.1 唯一真相源

```
image / video 节点
  params.prompt    ← 卡片里编辑的就是它
  params.recipe    ← 生成时的完整输入快照（重放用）
  params.versions  ← 抽卡历史（[{v, media, seed, tier, at, promptSha, recipe}]），currentVersion 指当前
```

### 2.2 文本节点通道（可选，不再自动创建）

| 场景 | 写法 |
|---|---|
| 默认（推荐） | 只传 `prompt`，或对已有节点传 `nodeId`（不传 prompt，工具读回节点自己的提示词） |
| 要一份共享/外部维护的提示词 | 传 `prompt_node: <文本节点 id>`，工具按正文读、生成后回写 |
| 明确要新建文本节点 | `persist_prompt: true` |

返回的 `promptNodeId` 只有走了这条通道才非空。

### 2.3 重渲 / 换档 / 抽卡

| 动作 | 行为 |
|---|---|
| 换档重渲（同 `nodeId` + 新 `tier`） | 提示词不动；按 `params.recipe` 重放参考/首末帧/音频/续接/镜号 |
| 卡片上改词 → 抽卡 | 新 take 进 `versions[]`；旧片保留，可切回 |
| 传 `nodeId` 不传 prompt | 读回该节点 `params.prompt`（不再沿 `prompt_node` 找文本节点） |

### 2.4 版本与切版

- 每次抽卡新增一条 `versions[]`（保留最近 24 条），文件不删；
- `currentVersion` 指当前版本；画布详情里可切版（`POST /canvas/node/<id>/version`），
  **只换 `media` 与 recipe 快照，不重生成**。

## 3. 存量迁移

```
node scripts/migrate-prompt-bank.mjs --workspace <root> --session <sid> [--apply] [--backfill-recipe]
```

| 情况 | 处理 |
|---|---|
| 文本节点正文 == 产物 `params.prompt` | 软删文本节点（`params.deprecated` + `mergedInto`） |
| 产物没有提示词、文本节点有 | 用正文回填 `params.prompt`，再软删 |
| 两份不一致 | 以产物 `params.prompt` 为准（那才是实际生成用的），旧正文转存 `params.promptHistory[]`，再软删 |
| `promptFor` 缺失 / 指向已删节点 | 只报告（孤儿），不动 |

`--backfill-recipe`：给 D8 之前的 image/video 节点补 `params.recipe`，让「抽卡」能按原参数重放
（不补的话老节点重放会退化成纯文本生成）。默认 dry-run。

## 4. 相关工具与端点

| 入口 | 说明 |
|---|---|
| `comfy_generate_video` / `comfy_generate_image` / `comfy_render` | `prompt` / `prompt_node` / `persist_prompt`，行为见 §2 |
| `canvas_write_prompt` / `canvas_get_prompt` | 读写文本节点（显式使用的那条通道） |
| `POST /canvas/node/<id>/generate` | 卡片「抽卡」：**按 recipe 重放**，`body.prompt` 覆盖提示词 |
| `POST /canvas/node/<id>/version` | 切抽卡版本 |
| `GET/POST /canvas/node/<id>/refs` | 参考区（见 plan §14） |
| `node scripts/migrate-prompt-bank.mjs` | 存量迁移 |

## 5. 已知限制

- 卡片编辑提示词后、**在点抽卡之前**，`params.recipeDirty` 只是提示「产物早于当前参考/提示词」，
  不会自动作废片段批准（产物没变）。
- `canvas_write_prompt` 仍然可用，但**不再被自动调用**；skill 若需要「一份提示词喂多个镜头」，
  可显式传 `prompt_node`。
- 旧节点没有 `recipe` 时走 `recipeFromNode()` 回退推断（参考图/形状/镜号能从散落参数恢复，
  但 `width/height` 与 `prompt_contract` 无法恢复，重放时按当前项目设置推导）。
