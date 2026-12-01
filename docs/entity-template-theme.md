# 架构变更：record → entity，节点 template + skill theme

> 状态：**P1–P7 已实施（P5 character 自定义主题未单独实现，character kind 已删）；真实 DSH e2e 待补跑** ｜ 日期：2026-11-30
> 关联：`docs/plans/entity-template-theme-plan.md`、`docs/canvas-node-rules.md`、`docs/canvas-card-view-design.md`
> 目标：把「节点类型」收敛为数据契约；把「节点长什么样、怎么交互」交给 skill 主题包；插件只做默认模板、主题解析、数据持久化和 fallback。

---

## 1. 决策摘要

1. **`record` 更名为 `entity`**。
2. **`form` 不再作为 kind**；它只是 `params.editor='form'` 的编辑态，旧 kind 别名已删除。
3. 节点有**默认 template**（插件按 kind 提供）。
4. skill 可以发布**主题包 theme**，覆盖节点的 template、CSS、交互模块和列表卡。
5. 覆盖是**渐进覆盖 + fallback**，不是「主题缺失就白屏」。
6. `stage` 不再是节点类型；它是：

   ```
   kind=entity + role=staging + view.theme=novel-staging/stage
   ```

7. 插件里 `appendStageCard`、`stage` section、stage 专用回写最终都要删除。
8. 产品尚未发布，**不保留 `record` / `form` 的旧 kind 兼容**；只做一次性数据迁移和测试夹具更新。

---

## 2. 为什么需要这次变更

当前扩展点只有：

- `template.sections: fields | gallery | stage`
- `card.type: mediaCover`
- `layout: string`（CSS class）
- `data`（仅 stage / character 有专用渲染）

问题：

- skill 只能“选模板”，不能真正定义视图；
- `stage` 的拖动、点选、托盘写在插件里；
- `stage` 曾作为 kind 存在，把“视图”混进了“数据契约”；
- 列表缩略图只有一种 `mediaCover`，其他类型只能回退文本；
- 新 skill 想自定义节点，必须改插件代码。

---

## 3. 术语

| 术语 | 含义 | 归属 |
|---|---|---|
| **kind** | 数据形状 + 通用能力 + 持久化通道 | 插件 |
| **role** | 业务语义（staging / character / shot / scene） | skill / 数据 |
| **template** | 声明式布局：sections / fields / card | 插件默认，可被覆盖 |
| **theme** | skill 主题包：template 覆盖 + CSS + client module + 列表卡 | skill |
| **editor** | 编辑态（`form` / `preview`） | 插件 |
| **data** | 主题私有的结构化载荷 | 节点 |

### kind 的职责

- `text`：`content`
- `table`：`content`（表格语法）
- `image` / `video` / `audio`：`media`
- `page`：`page.file`
- `entity`：`fields + values + data + source`

kind 不负责“长什么样”。

### role 的职责

- `staging`：站位
- `character`：角色
- `scene`：场景
- `shot`：镜头
- `report`：报告

role 不参与持久化分派，只用于主题匹配、列表分组、审计。

---

## 4. 目标节点模型

```jsonc
{
  "id": "…",
  "kind": "entity",
  "role": "staging",
  "title": "EP01-S1 站位",

  "fields": [
    { "key": "why", "label": "开场走位", "type": "markdown", "path": "why", "editable": true }
  ],
  "values": { "why": "…" },
  "data": {
    "scene": {},
    "items": [],
    "places": [],
    "extras": 0,
    "extrasWhere": null
  },
  "source": {
    "dataset": "staging",
    "path": "scenes[0]"
  },

  "view": {
    "theme": "novel-staging/stage",
    "version": "1.0.0"
  }
}
```

- `kind` 决定存储与通用能力；
- `role` 决定业务语义；
- `view.theme` 决定显示/交互；
- `data` 由主题解释，插件不解析业务键；
- `source` 是 JSON 回写锚点。

---

## 5. 默认 template

插件维护按 kind 的默认模板：

```js
DEFAULT_TEMPLATES = {
  entity: {
    template: {
      sections: [
        { type: 'fields' }
      ]
    },
    card: { type: 'fields' }
  },
  image: { card: { type: 'mediaCover', field: 'media' } },
  video: { card: { type: 'mediaCover', field: 'media' } },
  page: { card: { type: 'fileName' } }
}
```

默认模板必须能独立工作：

- 主题缺失时显示默认模板；
- 主题 client 加载失败时回退默认模板；
- 列表缩略图有默认卡。

---

## 6. 主题包

### 6.1 位置

```
skills/<skill>/theme.json
skills/<skill>/view/*.css
skills/<skill>/view/*.js
```

### 6.2 清单

```jsonc
{
  "schemaVersion": 1,
  "id": "novel-staging/stage",
  "version": "1.0.0",
  "extends": "entity.default",
  "match": { "kind": "entity", "role": "staging" },
  "template": {
    "sections": [
      { "type": "stage" }
    ]
  },
  "card": {
    "type": "module",
    "entry": "view/stage-thumb.js"
  },
  "css": "view/stage.css",
  "client": "view/stage.js",
  "apiVersion": 1
}
```

### 6.3 解析优先级

```
node.view.theme
  > node.template（显式内联覆盖）
  > DEFAULT_TEMPLATES[kind]
```

- theme 可 `extends` 另一个 theme；
- 禁止循环继承；
- 主题版本固定到节点，避免 skill 升级后旧节点行为漂移。

### 6.4 覆盖规则

- `template.sections`：整体替换，或按 section `key` 覆盖；
- `card`：整体替换；
- `css` / `client`：追加；
- 不深度 merge 字段 schema；
- 主题不能改 kind 的持久化通道。

---

## 7. Client module 契约

```js
// skills/novel-staging/view/stage.js
export default {
  mount(host, ctx) {
    // 主题自己的 DOM / CSS / 拖动 / 点选 / 托盘
    return () => { /* unmount */ }
  }
}
```

`ctx`：

```js
{
  node,
  role,
  data,              // 只读快照
  fields,
  patchData(next),   // 写 params.data + source JSON
  saveFields(values),// 写 fields + source JSON
  reload(),
  toast(text),
  request(path, init) // 只允许插件白名单 API
}
```

规则：

- module 不得直接 `fetch` 画布内部路由；
- module 不得直接写 project.json；
- module 不得修改 `kind` / `source`；
- CSS 必须 scope 到主题容器；
- 主题不得依赖全局 DOM 选择器。

---

## 8. 列表卡

- 默认：`DEFAULT_TEMPLATES[kind].card`；
- 主题可覆盖 `card`；
- 主题 `card.type='module'` 时加载缩略图 module；
- module 加载失败 → 默认卡；
- 列表卡不得依赖主题 client module 的副作用。

---

## 9. 持久化

### entity

- `fields`：`POST /canvas/node/<id>/fields`；
- `values`：字段值；
- `data`：`POST /canvas/node` 的通用 `patchData`；
- `source`：`dataset + path` 写回 JSON。

### 主题

- 不直接写 JSON；
- 只调 `ctx.patchData` / `ctx.saveFields`；
- 插件按 `source` 写回，不认 `places/items`。

### stage 专用代码

删除：

- `appendStageCard`
- `appendFormTemplate` 的 `stage` section
- `POST /canvas/node` 的 `record + layout=stage` 特判
- `stage` / `character` kind 分支

---

## 10. 迁移

| 旧 | 新 |
|---|---|
| `kind: record` | `kind: entity` |
| `kind: form` | 非法；`editor='form'` |
| `kind: stage` | `kind: entity, role:'staging', view.theme:'novel-staging/stage'` |
| `kind: character` | `kind: entity, role:'character', view.theme:'character/default'` |
| `layout: stage` | `view.theme` |
| `template.sections: [{type:'stage'}]` | theme 的 `template.sections` |

产品未发布：

- 不保留 `record` / `form` 的 kind 别名；
- 只提供一次性迁移脚本和测试夹具更新；
- 旧画布项目在开发环境迁移，不承诺线上兼容。

---

## 11. 安全与版本

- 主题只从已安装 skill 目录加载；
- 静态资源路由限制在 `skills/<skill>/`；
- client module 只允许 `import` 主题目录内文件；
- 主题 `apiVersion` 不匹配 → 不加载，回退默认模板；
- 节点记录 `view.version`，升级需显式迁移；
- 所有主题 action 仍走插件工具/路由，不直接访问文件系统。

---

## 12. 风险

| 风险 | 处理 |
|---|---|
| 主题 module 加载失败导致白屏 | 默认 template fallback |
| CSS 污染画布 | scope + CSS 变量 |
| skill 主题越权 | ctx 白名单、禁止直接 fetch/写盘 |
| 列表卡依赖 client | 单独 thumbnail module + fallback |
| 旧节点行为漂移 | 节点固定 theme version |
| 重命名面大 | 先机械改名，再迁 theme；分阶段验收 |
| 多 skill 主题冲突 | 节点只引用一个 theme；项目不全局挂 theme |
