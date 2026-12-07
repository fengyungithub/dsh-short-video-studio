# 画布节点规范 v1（待审核）

> 日期：2026-11-30 ｜ 状态：**v1 已落地（v15）** ｜ 视觉样张：`docs/ui/node-spec.html`（可切深色）
> 按钮细则：`docs/ui-button-standard.md` ｜ 架构规则：`docs/canvas-node-rules.md`

## 0. 角色相关产物命名（固定）

| 名称 | 定义 | 来源 |
|---|---|---|
| **设定图** | 16:9 角色设定版面（半身像 + 三视图 + 细节条，一张图） | cast 的 `image.sheet` |
| **参考图集** | character-refs 的多视图/多版本资产（一图一视角） | `asset.json` + layers |
| **形象图** | 单张人物图（半身/四分之三） | cast 的 `image.prompt` |

不再用模糊的「角色图」；画布分组为 `② 角色参考图集`。

## 1. 目标

1. **预览优先**：打开节点先看内容，点「编辑」才进入表单。
2. **类型与编辑态分离**：`kind` 只表达存什么；`fields / editor / layout` 表达怎么改、怎么摆。
3. **动作顺序固定**：生成/重生成 → 替换图片 → AI 修改 → 入库 → 分组/移动 → 删除；删除默认软删除，进回收站。
4. **产物有唯一 owner**：图/视频属于某个 record 或 media 节点，不建同类兄弟节点。

## 2. 节点解剖

| 区域 | 内容 | 规则 |
|---|---|---|
| Header | kind 角标、标题、同步/状态、短 id | 只读；标题是展示名，不是幂等键 |
| Mode row | `编辑` / `保存` / `取消` | 只表达编辑态；不混入生成/删除 |
| Body | fields / 媒体 / page / 平面图 | 由 `fields` + `layout` 决定 |
| Action bar | 生成/重生成、替换图片、AI 修改、入库、分组、↑↓、删除 | 固定顺序；最多一个 primary；删除最右；**详情弹窗中与模式栏一起固定在底部悬浮栏；关闭靠右上角 X / Esc** |

## 3. 类型

| kind | 存什么 | 默认布局 / 编辑态 |
|---|---|---|
| `text` | 单段正文 | inline；点编辑进 textarea |
| `record` | fields + values | `default` / `segment` / `gallery`；form（预览→编辑→保存） |
| `table` | 表格 | inline；单元格编辑第二期 |
| `image` / `video` / `audio` | 媒体产物 | 媒体 + 提示词；生成/重生成 |
| `page` | HTML 页面 | iframe，只读 |
| `stage` / `character` | 兼容复合节点 | 专用交互；新节点迁到 `record + layout` |

## 4. record 的编辑语义

- **预览态**：字段按只读展示；文字/markdown 渲染，图片、列表、版本目录、派生值只读。右上「编辑」。
- **只读 record**（如参考图集：全是 mediaList/list/derived）：不挂编辑模式栏，也不显示「AI 修改」；删除/分组/移动仍可用。
- **编辑态**：可编辑字段才出控件；可连续改多个字段，不自动保存。
- **保存**：一次批量 `POST /canvas/node/<id>/fields`，只提交改动字段；成功后回预览。
- **取消**：丢弃草稿，不写盘。
- **冲突**：409 弹 base/canvas/json 三方；可选「采用 JSON」或「用画布覆盖」，覆盖整批重试。
- **同步标签**：`dirty.length` → `未同步 N`；否则 `已同步 dataset`。

## 5. 动作栏（详情底部悬浮）

详情弹窗里，**模式栏 + 动作栏**放在底部固定区（`.detail-actions`），节点内容区独立滚动——滚到任何位置都能看到/点到按钮；关闭用右上角 X / Esc。卡片墙里不渲染动作。


从左到右：

```
[生成/重生成] [替换图片] [AI 修改] [入库] | [分组输入] [↑] [↓] … [删除]
```

- 最多一个实心 primary；删除永远最右，danger。
- `生成` / `重生成` 由有没有产物决定；`替换图片`只用于 image，避免和顶部「编辑」重名。
- `AI 修改`：先收修改意见，再交给 AI；text/record/table/stage/character 和 image/video 都显示（image/video 只改提示词，不自动重生成）；page 不显示。
- 锚点出图后立即 plan/apply 上画布，即使待确认；确认只控制派生图。
- 参考图集的重出动作**放在每张参考图上**：正面图 = `重出锚点`，其余图 = `重出这张`；锚点未确认时正面图额外出现 `确认锚点`。底部不再有 `重出锚点` / `重建`。
- `↑/↓` icon-only，必须有 `aria-label` + `title`。
- 分组是可输入 + 候选列表，不是按钮。
- **删除默认软删除**：普通节点点删除 → 移入回收站（可恢复）；回收站里的节点再点删除 → 二次确认后彻底删除。回收站提供「恢复」按钮。

### record 的生成描述（插件通用能力）

record 可以带 `generate`，插件渲染「生成 / 重生成」，后端生成图片后写回 media 字段：

```jsonc
"generate": {
  "label": "生成场景图",
  "promptField": "prompt",
  "negativeField": "negativePrompt",
  "targetField": "image",
  "width": 1344,
  "height": 768,
  "tier": "quality"
}
```

- `promptField` / `negativeField` 指向 record 的 `values`；
- `targetField` 必须是该节点的 `media` 字段；
- 生成产物写回 record，不把 record 换成 image 节点；
- plan 没给 media 值时，重投会保留已生成的 media。

### gallery 的每项 action（插件通用能力）

`mediaList` 字段可带 `actions`，插件只按描述渲染，不认具体 skill：

```jsonc
{
  "key": "views",
  "type": "mediaList",
  "actions": [
    {
      "id": "reroll-anchor",
      "label": "重出锚点",
      "when": { "view": "front-full" },
      "inputs": [{ "key": "seed", "label": "seed（留空 = 随机）", "type": "number" }],
      "run": { "type": "agent", "prompt": "…{{seedText}}…{{seedArg}}…" }
    }
  ]
}
```

- `when` 支持相等、`{not:…}`、`{truthy:…}`；
- `inputs` 生成弹窗字段；
- `run.type = "agent"` 时，插件只做 `{{变量}}` 插值并 `askAi`，不执行具体命令；
- 未知 `run.type` 不渲染，避免死按钮。
- skill 负责「数据是什么 + 每项动作的文案/prompt」；插件负责「怎么排、怎么点」。

## 5.5 列表卡模板（card）

技能不仅决定详情长什么样，也决定**列表里怎么显示**。plan 节点可带：

```jsonc
"card": {
  "type": "mediaCover",
  "field": "views",
  "coverWhen": { "view": "front-full" },
  "subtitle": "{{count}} 视图 · {{coverLabel}} v{{coverCurrent}}",
  "badges": [{ "text": "待确认", "when": { "coverConfirmed": false } }]
}
```

插件只实现 `mediaCover`：按 `coverWhen` 从 `mediaList`/`media` 选封面，渲染标题、副标题和角标；字段没有媒体时回退文本缩略。

场景卡/道具卡可写 `card: {type:'mediaCover', field:'image'}`：有场景图就显示图，没有就显示原文字卡。

角色参考图集在列表里建议：

- **封面 = 正面全身锚点**（不是随便第一张）；
- **副标题 = `4 视图 · 正面全身（锚点）v3`**；
- **角标 = 待确认 / 过期**（按状态出现）；
- 点卡进详情看全部视图；列表不堆四张缩略图。

## 6. 状态

| 状态 | 展示 | 行为 |
|---|---|---|
| ready | 默认 | — |
| pending / generating | header + 按钮「生成中…」 | 按钮禁用，不隐藏 |
| failed | header 红色 + error line | 可 AI 修改 / 重生成 |
| stale | warning 角标 | 只标记不删除；重渲后回 ready |
| 回收站 | 卡片降饱和 + 回收站角标 | 点「恢复」回主线；再次删除才彻底删除 |
| 未同步 / 已同步 | record header 小标签 | 字段级 true source |

## 7. 视觉

- 字号：节点标题 13 / 字段标签 12 / 正文 13 / 按钮 12.5 / id 11 mono。
- 行高：正文 1.65；按钮 20px。
- 圆角：卡片 14 / 控件 8 / 弹窗 12。
- 间距：4 / 8 / 12 / 16；按钮间距 8；组间 1px 分割线。
- 高度：模式栏按钮 28px；操作栏 30px；图标 30×30。
- 颜色只用语义 token（bg/panel/panel-2/border/text/muted/accent/warn/danger/ok），不写死色值。
- 窄屏：动作栏允许换行；删除保持右对齐并在最后一行；分组/移动可换行。

## 8. 落地顺序

1. record：预览/编辑/保存（已完成）。
2. image：把「编辑」改为「替换图片」，生成按钮 primary（已完成）。
3. text/table：顶部补编辑态（保存/取消）（已完成）。
4. page/stage/character：补通用动作栏（已完成）。
5. 统一 `btn-warn` / `btn-danger` / `.btn-icon` 样式；`preview-canvas` 加断言（已完成）。

静态样张：`docs/ui/node-spec.html`（浅色/深色可切）。
