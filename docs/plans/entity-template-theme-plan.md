# 开发计划：entity + template/theme 重构

> 配套架构文档：[`../entity-template-theme.md`](../entity-template-theme.md)
> 状态：待执行 ｜ 日期：2026-11-30
> 原则：先机械改名，再拆默认模板，再上主题；每一步单独可回滚，不一次性大爆炸。

---

## 0. 总览

| 阶段 | 内容 | 预估 | 可独立验收 |
|---|---|---|---|
| P0 | 契约冻结、迁移清单、测试夹具设计 | 0.5 人日 | 文档 + 清单 |
| P1 | `record` → `entity` 机械改名 | 1–1.5 人日 | 全仓无 `kind=record` |
| P2 | 默认 template registry + 渲染分派 | 1 人日 | 默认视图不变 |
| P3 | theme 清单、loader、CSS/client 路由 | 1.5–2 人日 | 空主题可加载/回退 |
| P4 | staging 迁到 theme，删插件 stage 代码 | 2 人日 | 拖动/托盘/保存全通 |
| P5 | character 迁到 entity + theme | 1.5 人日 | 角色卡不回归 |
| P6 | 删除 stage/character kind、旧兼容、文档 | 1 人日 | 全量 smoke/e2e |
| P7 | 性能/安全/回归/发布检查 | 1 人日 | 发布清单 |

合计约 **8–10 人日**，不含外部 skill 适配。

---

## P0 契约冻结

### 产出

- `docs/entity-template-theme.md`（已完成）
- 本计划
- 迁移清单：所有 `record` / `form` / `stage` / `character` 引用位置
- 测试夹具计划：默认 entity、主题缺失、主题版本不匹配、列表 fallback

### 决策必须冻结

1. kind：`entity` 是唯一结构化类型；`form` 不是 kind。
2. `role` 是否必填：建议可选，theme 匹配失败时用默认模板。
3. theme 解析优先级：
   ```
   node.view.theme > node.template > DEFAULT_TEMPLATES[kind]
   ```
4. client module 只能通过 ctx 读写；禁止直接 fetch 内部 API。
5. 列表卡：theme `card` 或 `thumbnail` module，必须有默认 fallback。
6. 不保留 `record` / `form` 旧 kind 别名；只做一次性迁移。

### 验收

- 文档评审通过；
- 迁移清单覆盖 `lib/`、`studio/`、`skills/*/scripts/plan.mjs`、`scripts/*.mjs`、`docs/`；
- 明确「stage 不是 kind」和「record 不是 kind」。

---

## P1 `record` → `entity` 机械改名

### 范围

- `lib/canvas-api.js`
  - `PUT_KINDS`: `record` → `entity`
  - `LEGACY_KIND_ALIASES`: 不新增 `record` / `form`
  - `COMPOSITE_KINDS` 暂保留 stage/character（P4/P5 再删）
  - 字段类型/白名单不变
- `lib/canvas-plan.js`
  - `canonicalKind` 允许 `entity`
  - 无 source 分支：`kind:'entity'`
  - record 注释改 entity
- `lib/index.js`
  - `isRecordNode` → `isEntityNode`
  - `canonicalKind(...) !== 'record'` → `!== 'entity'`
  - 工具描述：record → entity
  - 生成/回写条件同步
- `studio/app.js`
  - `isRecordNode` / `isForm` 命名改 `isEntity`
  - `node.kind === 'record'` → `entity`
  - 列表/卡片分支同步
- skills：
  - `skills/*/scripts/plan.mjs`：`kind:'record'` → `'entity'`
  - `kind === 'record'` 校验 → `'entity'`
  - selftest 期望同步
- 测试/夹具：
  - `scripts/smoke-canvas-*.mjs`
  - `scripts/preview-canvas.mjs`
- 文档：
  - `docs/canvas-node-rules.md`
  - `docs/canvas-projection-spec.md`
  - `docs/canvas-card-view-design.md`
  - 本计划/架构文档

### 不做

- 不改视图；
- 不引 theme；
- 不删 stage/character；
- 不改 `params.editor='form'`（编辑态）。

### 迁移

- 一次性脚本：当前 `canvas/*/project.json` 中 `kind:'record'` → `'entity'`；
- 不写兼容 alias；
- 旧 `kind:form` 直接视为非法。

### 验收

- `grep -R "kind: 'record'\\|kind === 'record'\\|kind=record"` 无命中；
- `PUT_KINDS` 只有 `entity`；
- 全量 `npm run smoke` 通过；
- 画布 42 节点均 `kind=entity`；
- `form` 只出现在 `params.editor`。

### 回滚

- 保留一个 git tag / commit；回滚只回 P1；
- 迁移脚本反向跑一次。

---

## P2 默认 template registry

### 目标

插件有统一的默认模板表，不再在每个渲染函数里硬编码。

### 实现

新增：

```js
// lib/default-templates.js 或 studio 内常量
export const DEFAULT_TEMPLATES = {
  entity: { template: { sections: [{ type: 'fields' }] }, card: { type: 'fields' } },
  image: { card: { type: 'mediaCover', field: 'media' } },
  video: { card: { type: 'mediaCover', field: 'media' } },
  audio: { card: { type: 'audio' } },
  page: { card: { type: 'fileName' } },
  text: { card: { type: 'text' } },
  table: { card: { type: 'table' } }
}
```

新增解析：

```js
resolveTemplate(node):
  node.template || DEFAULT_TEMPLATES[node.kind] || {}
```

调用点：

- `appendFormCard` 的 template 参数；
- `nodeThumb` 的 card 参数；
- `canvas_apply` 持久化默认 template（可选：不写回，运行时解析）。

### 验收

- 不传 template 的 entity 仍显示字段表单；
- 图片/视频/页面列表卡不变；
- 现有 42 节点视觉无变化；
- 新增默认模板单元测试。

### 风险

- 默认模板若写回节点，会与 skill 内联模板冲突；建议**运行时兜底，不落盘**。

---

## P3 theme 基础设施

### 目标

skill 可以提供主题包，插件能发现、加载、回退。

### 实现

1. 主题发现：
   - 扫描 `skills/*/theme.json`（已安装目录）；
   - 校验 `id/version/apiVersion/extends`；
   - 主题 id 全局唯一。
2. 静态路由：
   - `GET /skill-theme/<skill>/<file>`
   - 限制在 `skills/<skill>/`；
   - 只允许 `css/js/json`。
3. 解析器：
   ```
   resolveTheme(node):
     theme = registry.get(node.view.theme) || null
     if theme && apiVersion compatible:
       base = DEFAULT_TEMPLATES[node.kind]
       return mergeTheme(base, theme)
     return node.template || base
   ```
4. client loader：
   ```
   mountTheme(host, node, ctx)
   ```
   - 动态 import；
   - 失败 → fallback 默认模板；
   - 记录 warning，不白屏。
5. CSS：
   - theme.css 注入 `<style data-theme="…">`；
   - CSS scope 到 `[data-theme-…]`；
   - unmount 移除。
6. `view` 字段：
   - `canvas-plan` 透传 `view`；
   - `canvas_apply` 存 `node.params.view`；
   - `canvas_put` schema 接受 `view`。
7. 列表：
   - `card` 解析主题覆盖；
   - `thumbnail` module 可选；
   - 失败回退默认 card。

### 验收

- 无 theme 的节点行为不变；
- 缺失 theme / apiVersion 不匹配 / module 404 → 默认模板；
- 两个主题 CSS 不互相污染；
- 主题 client 只能调 ctx；
- 列表 fallback 可用。

### 测试

- 单测：merge/extends/cycle/version；
- 集成：临时 theme 改一个 label/CSS，确认生效；
- 失败：删 theme 文件，确认回退。

---

## P4 staging 迁到 theme

### 目标

`novel-staging` 自己拥有平面图、拖动、点选、托盘、样式。

### 实现

1. 新文件：
   ```
   skills/novel-staging/theme.json
   skills/novel-staging/view/stage.js
   skills/novel-staging/view/stage.css
   ```
2. `stage.js`：
   - 从 `studio/app.js` 的 `appendStageCard` 迁移；
   - 改用 `ctx.node / ctx.patchData / ctx.saveFields / ctx.reload`；
   - 自己实现 `placePoint / stageLine / parseStageLines / 拖动 / 托盘`；
   - 不再引用插件全局函数。
3. plan：
   - `kind:'entity'`, `role:'staging'`
   - `view:{theme:'novel-staging/stage',version:'1.0.0'}`
   - 删除 `layout:'stage'` 与 `template.sections:[{type:'stage'}]`
   - `fields` 保留 `why`。
4. 插件删除：
   - `appendStageCard`
   - `appendFormTemplate` 的 `stage` section
   - `POST /canvas/node` 的 stage 特判
   - `stage` CSS（迁到主题）
5. 通用写回：
   - `ctx.patchData(next)` → 插件按 `source.dataset/path` 写回；
   - 不再认 `places/items` 业务键。

### 验收

- 拖动 / 点选 / 坐站 / 朝向；
- 托盘拖入/拖出；
- 下方文字联动；
- 自动保存；
- `staging.json` 的 `places/extras/extrasWhere` 正确回写；
- 列表缩略图显示 `why`；
- 插件无 stage 专用代码；
- `npm run smoke` + staging selftest。

### 风险

- 主题 module 与插件保存 API 的时序；
- 模块加载失败 fallback；
- 拖动 pointer capture 与详情滚动；
- 性能：9 个 module 实例，必要时 detail 才 mount。

---

## P5 character 迁到 entity + theme

### 目标

删除 `character` kind，统一 entity。

### 实现

- `character` 节点 → `entity + role='character' + theme='character/default'`
- `appendCharacterCard` 迁到 `skills/novel-characters/view/character.js` 或 `novel-characters/theme.json`
- 角色卡的双版本（single/three）、参考图集仍是独立 entity/record 资产
- `KIND_ICON` / 动作栏 / 列表卡同步

### 验收

- 角色设定卡视觉/编辑/保存不回归；
- 参考图集主题仍工作；
- 删除 `character` kind 后旧节点迁移；
- `npm run smoke`。

---

## P6 删除旧 kind 与兼容

### 范围

- `PUT_KINDS` 删除 `stage` / `character`；
- `COMPOSITE_KINDS` 删除；
- `nodeCard` 的 stage/character 分支删除；
- `canvas-api` 的旧 kind 校验删除；
- 文档：kind 只列 `text/table/image/video/audio/page/entity`；
- 测试夹具全部迁移。

### 验收

- `grep kind.*stage` 只命中 role/theme/数据；
- `kind='stage'` / `'character'` 被拒绝；
- 画布所有节点为 7 种 kind 之一；
- 全量 smoke/e2e。

---

## P7 回归与发布检查

### 测试矩阵

- 默认模板（无主题）；
- 主题覆盖 template；
- 主题 CSS；
- 主题 client mount/unmount；
- 主题加载失败 fallback；
- 主题版本不匹配；
- 列表缩略图 fallback；
- entity 字段保存 + data 回写；
- staging 拖动/托盘/JSON 回写；
- character 卡；
- 页面/媒体节点回归；
- 多主题 CSS 隔离；
- 性能（9 个 stage 实例打开详情）。

### 发布前

- `npm run smoke`；
- `node scripts/preview-canvas.mjs --assert`；
- 各 skill selftest；
- 真实 DSH 会话 e2e；
- 文档索引更新；
- CHANGELOG。

---

## 迁移清单（代码搜索）

```text
lib/canvas-api.js          PUT_KINDS / LEGACY_KIND_ALIASES / COMPOSITE_KINDS / validatePutNode
lib/canvas-plan.js         canonicalKind / buildNodeSpec / kind 注释
lib/index.js               isRecordNode / canonicalKind !== 'record' / stage 回写 / 工具描述
studio/app.js              isRecordNode / isForm / node.kind === 'record' / appendStageCard / nodeThumb
skills/*/scripts/plan.mjs  kind:'record' / kind === 'record'
skills/*/scripts/selftest.mjs
scripts/smoke-*.mjs
scripts/preview-*.mjs
docs/*.md
```

---

## 不做什么

- 不做线上旧数据兼容（产品未发布）；
- 不做主题市场/远程安装；
- 不做任意第三方 JS 沙箱（只信任已安装 skill）；
- 不在本次改生成能力/工作流。

---

## Definition of Done

1. 全仓只使用 `kind: entity`，无 `record` / `form` / `stage` / `character` kind。
2. 插件无 stage/character 专用渲染分支。
3. `novel-staging` 的拖动/点选/托盘/CSS 全在 `skills/novel-staging/view/`。
4. 无主题、主题加载失败、版本不匹配都能回退默认模板。
5. 列表卡有默认 fallback。
6. 全量 smoke + preview + skill selftest 通过。
7. 架构文档、README 索引、CHANGELOG 更新。
