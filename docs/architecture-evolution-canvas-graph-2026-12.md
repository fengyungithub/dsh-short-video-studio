# 画布优先架构 v2：把「报告的投影」改造成「可构建的图」

> 日期：2026-12-03
> 范围：`lib/` 的画布 / 依赖图 / 写回子系统 + `skills/` 九个 skill 的投影契约
> 方法：Claude Code 独立架构审查（原文留档 [`docs/analysis/claude-arch-raw.md`](analysis/claude-arch-raw.md)）+ 两路取证（skill 契约 / 画布前端）+ 本人逐条复核与实测
> 与既有文档的关系：本文**不重画管线全景**（见 [`skills-pipeline-artifact-graph.md`](skills-pipeline-artifact-graph.md)），只回答一个问题——「render 进画布、可编辑回写、上下游图谱、节点上可见可编辑的依赖」这四件事为什么都没做成，以及换成什么结构才做得成。

---

## 0. 一页结论

### 0.1 四件事其实是同一个缺口

render 进画布、双向可编辑、上下游图谱、节点上可见可编辑的依赖——看起来是四个功能需求，实际上卡在同一个结构缺口上：

> **画布只投影了「值」，没有投影「这个值来自哪一版、由谁生成、又被谁消费」。**

没有「来自哪一版」，失效判定只能退化成比时间戳；没有「谁生成」，报告只能是 HTML 快照；没有「被谁消费」，图谱只能靠 9 个硬编码的参数键反推，而真实项目里这些键多数存的是资产 id / 文件路径，连边都连不上。

### 0.2 实测（不是推断）

| 结论 | 证据 |
|---|---|
| 真实画布上**依赖图是空的** | `canvas/session-97f8401a-0685-468e-87e2-7e201188064e/project.json`：69 节点 / 7 个数据集 / **0 条边 / 0 stale / 0 blocked / 0 个 `builtAt`**；`analyzeProject()` 返回 `ready:69` |
| 8/8 个 skill **关掉了全部创作批准门** | `skills/*/gates.json` 的 `approval / shot / config / plan / production` 一律 `false`，只留 `h3` 契约门 |
| 报告是 **HTML 字符串**，不是画布内容 | 7 个脚本里 `renderHtml()` 从函数头到 `</html>` 合计 **2,898 行**（实测）；画布只把产出的 `.html` 当 iframe 挂成 `page` 节点 |
| 写回有 **7 条通道 / 4 种基线**，其中 4 条不校验并发 | 见 §2.2；`source.baseHash` 从未写入，`applyEditsToJson` 等是死代码 |
| 节点上的依赖 **UI 完全没有** | `studio/app.js` 对 `stale / downstream / upstream / reasons / dependsOn` 零命中；`canvas_graph` 工具定义了但**没注册**（`lib/index.js:11478` vs 返回数组 `11703-11710`） |
| 宿主侧复杂度 | `lib/index.js` 13,979 行；`makeTools()` 3,063 行（8640-11703）；`makeRoutes()` 1,280 行（11905-13185）；10 个 `tools/pre-execute` 监听器（`13642-13669`，多数各自 `loadProject`） |

### 0.3 一句话方案

把画布从「值的缓存」改成 **「构建图 + 视图」**：

1. **一个节点只有一个值来源**：`source`（数据集）/ `content`（画布正文）/ `media`（媒体文件），三选一；
2. **值不落画布**：`params.values` 降级为读取时的投影缓存（可丢、可重建）；
3. **依赖 = 输入指纹**：`params.build.inputs = [{role, ref, sha}]`；失效 = 哈希比对，可逆、可解释；
4. **报告 = 视图数据**：`dataset.report` 的块列表 + 渲染器词表；HTML 降级为导出物；
5. **所有写入走一个 `commit`**：字段保存、节点更新、生成回填、plan 投影、构建记录共用一条路径。

### 0.4 四条要求分别落在哪

| 要求 | 现在的做法 | v2 的落点 |
|---|---|---|
| render 从 HTML 报告变成画布产物 | `renderHtml()` 产 HTML → `page` 节点 iframe | skill 产出 `report` JSON → 画布按渲染器渲染成视图节点；HTML 只用于导出 |
| 进画布要可编辑 + 可回写 | 字段级 CAS 只覆盖 `editable` 字段；7 条通道各写各的 | 统一 `commit`；值不缓存，读时投影；基线只有一个 |
| 上下游图谱 + 失效反馈 | 9 个参数键反推 + `updatedAt` 比较 | `build.inputs` 就是图；失效 = input sha 不等；自动恢复、可解释 |
| 节点上能看到/编辑依赖 | 只有「生成参考（Recipe）」面板，Agent 能看到图 | 节点详情新增「构建说明」四段：配方 / 输入（可编辑）/ 下游 / 失效与建议 |

---

## 1. 现状架构

### 1.1 三份存储、四个派生面

```
                       ┌─────────────────────────────────────────────┐
  skill 脚本            │  S1 project.json（每会话一份）                │
  plan.mjs ──plan.json──▶│  nodes[] settings approvals askLedger        │
      │   canvas_apply   │  datasets{} audit[]                          │
      │                  └──────────────┬──────────────────────────────┘
      │                                 │ 读时投影
      ▼                                 ▼
  S2 dataset JSON  ◀──字段 CAS / 整块回写──▶ 画布 UI（studio/app.js）
  （业务字段的真相）                    │
      │                                 │ 生成
      ▼                                 ▼
  S3 canvas/<sid>/ 媒体文件  ◀────────  comfy_* 工具
```

| 面 | 形态 | 可重建？ |
|---|---|---|
| 配置卡节点 | `settings` 的投影；`loadProject` 每次读都重算正文并把整份 settings 抄进 `params.config` | 可（`lib/index.js:905-911`） |
| `approvals` | 由 `askLedger` + 产物哈希推导后落盘 | 半可（依赖 ask 账本） |
| 依赖图 | `analyzeProject()` 纯函数，不落盘 | 完全可（`lib/graph.js:194-231`） |
| `askLedger` | `tools/post-execute` 写入的问答记录，审批「人答过」的唯一证据 | 不可重建 |

**配置因此有三份副本**：`settings`、配置卡正文、配置卡 `params.config`（`lib/index.js:910`）。

### 1.2 「谁是真相」没有单一规则，是逐路径逐字段的

| 路径 | 谁赢 | 证据 |
|---|---|---|
| `canvas_apply` 建节点 | JSON 是真相 | `lib/canvas-plan.js:239-240` |
| 三方合并 | 画布 dirty 值优先 | `lib/canvas-plan.js:329-334` |
| `view.writeback`（岗位/分镜 cuts） | 画布 `params.data` 整块覆盖 | `lib/index.js:12257-12288` |
| `cut-image` | 画布帧指针覆盖 JSON | `lib/index.js:11854-11869` |
| 生成回填 | 建隐藏 owner 记录 + 写卡片 media 字段 | `lib/index.js:1020-1060` |

这不是「实现细节不一致」，而是**没有一条不变量规定「谁可以写什么」**。于是每加一个入口，就多一套冲突规则。

### 1.3 七条写回通道、四种基线

| 通道 | 入口 | 基线 | 冲突检测 |
|---|---|---|---|
| A 字段级 CAS | `POST /canvas/node/<id>/fields` | `params.base[key].hash` | ✅ 409 |
| B 整块 CAS | `POST /canvas/node`（entity + `view.writeback`） | `params.viewBase[key]` | ✅ 409 |
| C 单字段自动回写 | `POST /canvas/node`（非 entity） | 无 | ❌ |
| D 单 prompt 回写 | `POST /canvas/writeback-node` | 无 | ❌ |
| E 整段替换 | `POST /canvas/export-dataset` | 无 | ❌ |
| F 批量拉回 | `canvas_pull({apply:true})` | `params.base[key].hash` | ✅ 两阶段 |
| G 帧指针同步 | `syncKeyframePointer` | 无 | ❌ |

四种「基线」表示：

1. `params.base[key] = {hash, rev}` —— 字段级（`lib/canvas-plan.js:243-245`）；
2. `params.viewBase[key] = hash` —— 整块级（`lib/canvas-writeback.js:29-38`）；
3. `params.source.baseHash` —— **从未被写入**，只在 `dirtyFieldsOf` 里读（`lib/dataset.js:239`）；因此 `collectCanvasEdits / applyEditsToJson / detectConflicts` 全是死代码，`lib/index.js:43` 还导入着未使用；
4. `params.source.baseRev` —— 只写不读。

> **结论：基线不自洽。** 同一个「上次同步点」有四种表示，其中一种从未写入、一种只写不读；七条写回通道里有四条完全不校验。

---

## 2. 四件事的现状取证

### 2.1 render：HTML 报告仍是主力，画布只是它的容器

**逐个 skill 的完成度：**

| 档 | 含义 | skill |
|---|---|---|
| A 只挂 iframe | 有 `page` 节点，报告逻辑 100% 仍在 `.mjs` 模板字符串里 | outline / characters / art / script / storyboard |
| B 画布原生渲染 + 仍留 HTML | `theme.json` + `view/*.js` 重画一份，HTML 单独存在 | storyboard（段卡）、staging |
| C 报告不上画布 | 明确拒绝 page 节点（理由都是「同一份数据画两遍」） | staging（`SKILL.md:150`）、character-refs（`SKILL.md:254`） |
| D 无节点 | 视频节点由生成工具建 | novel-video |

> staging 同时属于 B 和 C：它把报告降级成「给人看的默认可视交付」，画布上只保留可拖的站位卡。**这是全仓唯一想清楚的例子**——报告不是产物，视图才是。

**`renderHtml` 的体量（实测：`grep -n "^export function renderHtml"` 到最后一个 `</html>`）：**

| 文件 | `renderHtml` 跨度 | 行数 |
|---|---|---:|
| `skills/novel-staging/scripts/novel-staging.mjs` | 747–1286（含拖拽内联 JS） | 540 |
| `skills/novel-characters/scripts/novel-characters.mjs` | 1070–1590 | 521 |
| `skills/novel-storyboard/scripts/novel-storyboard.mjs` | 1480–1995 | 516 |
| `skills/novel-outline/scripts/novel-outline.mjs` | 1054–1552（含 SVG 时间轴） | 499 |
| `skills/novel-script/scripts/novel-script.mjs` | 578–963 | 386 |
| `skills/novel-art/scripts/novel-art.mjs` | 696–1071 | 376 |
| `skills/character-refs/scripts/character-refs.mjs` | 250–309 | 60 |
| 合计 | | **2,898** |

**A 档不是「迁移完成」，是把整页塞进 iframe。** 数据流仍是 `JSON → renderHtml() → .html → page.file`，没有一行变成节点字段。三个具体代价：

1. **同一份数据两种排版会漂**：staging 的拖拽/几何算法在 `novel-staging.mjs` 的内联脚本（1021-1305）与 `skills/novel-staging/view/stage.js` 各有一份；SKILL.md 自己也承认要「单独拿嵌进页面的那份算法核对」。
2. **报告里的数据对画布不可见**：KPI 带、质量门红绿、节奏带都是 HTML 里的 DOM，图谱看不见、失效传不到、无法被别处引用。
3. **冗余**：报告内嵌 `<script type="application/json" id="outline-data">`（`novel-outline.mjs:1521`）——dataset 本身就是那份 JSON，画布语境下这层纯冗余。

> **要迁的不是「HTML 文件」，是「报告是什么」**：现在报告是「一个字符串产物」，要变成「一份可被渲染的视图数据 + 一组渲染器」。

### 2.2 可编辑 + 回写：值被缓存了两份，谁都能覆盖谁

**静默丢改动的具体路径（挑最硬的 6 条）：**

| # | 路径 | 证据 | 后果 |
|---|---|---|---|
| 1 | `POST /canvas/node` 重建节点时**丢掉 `updatedAt`** | `lib/index.js:12231-12244`（新节点字面量没有该字段） | 改一次标题，节点失去时间戳 → 依赖它的 `upstream-replaced` 判定永久失效（`lib/graph.js:178`） |
| 2 | 文本正文改了，服务端优先取**旧的** `params.values[field]` | `lib/index.js:12289-12300` | 判「没变」→ 清 dirty → 存节点；JSON 未更新，节点与数据集分叉 |
| 3 | `params.source.baseHash` 从未写入 | `lib/dataset.js:239`；`lib/index.js:43` 导入的 `applyEditsToJson` 无调用点 | 整套「指纹兜底」逻辑是死代码 |
| 4 | `viewBase` 在 `unchanged` 分支**之前**不写 | 幂等比较 `9453-9465` 不含 `viewBase`，`9468` 就 `continue`，写 `viewBase` 在 9508 | 老节点重投影再多次也没有整块基线 → 拖站位永远不判冲突 |
| 5 | `canvas_apply` 先把 `dependsOn` 置空再按 plan 重写 | `9486`（`dependsOn: []`）→ `9542-9550` | `canvas_put` 显式声明的边被 apply 擦掉 |
| 6 | dataset 读改写无锁 | `lib/dataset.js:190-205`；`writeLocks` 只保护 `project.json`（`lib/index.js:920`） | 两个并发回写丢一个 |

**「可编辑」的现状也不完整：**

- entity 卡是「两态切换 + 整批提交」：预览 → 编辑 → 保存（`studio/app.js:1001-1157`），不是逐字段自存；
- `json` 类型字段（剧本的 `flow`、分镜的 `spaceRef`）是**裸 textarea + JSON.parse**（`studio/app.js:810-823`）——让人在画布上手改 JSON，是最差的编辑体验；
- `list / media / mediaList` 全部只读；
- staging/storyboard 的 `params.data`（`places` / `cuts`）默认 UI 完全不渲染，只有 `view.theme` 模块能看到。

### 2.3 依赖图：机制写得很对，实测是空的

**实测：**

```bash
node -e "import('./lib/graph.js').then(({analyzeProject})=>{
  const j=JSON.parse(require('fs').readFileSync(
    'canvas/session-97f8401a-0685-468e-87e2-7e201188064e/project.json','utf8'));
  const g=analyzeProject(j);
  console.log('edges', g.edges.length, 'counts', JSON.stringify(g.counts));
  const k={}; for(const e of g.edges) k[e.kind]=(k[e.kind]||0)+1; console.log('edgeKinds', JSON.stringify(k));
  console.log('nodesWithRefs', j.nodes.filter(n=>Object.keys(n.params||{})
    .some(x=>['ref_nodes','first_frame_node','prompt_node','audio_ref_nodes'].includes(x))).length);
  console.log('builtAt', j.nodes.filter(n=>n.params&&n.params.builtAt).length,
              'configRev', j.nodes.filter(n=>n.params&&n.params.configRev).length);
})"

# 实际输出
# edges 0 counts {"ready":69,"stale":0,"blocked":0}
# edgeKinds {}
# nodesWithRefs 38
# builtAt 0 configRev 39
```

38 个节点确实带 `ref_nodes`，但存的是**资产 id / 文件路径**，不是画布节点 id；`deriveEdges` 只保留「id 存在」的引用，其余静默丢弃（`lib/graph.js:62-66`）。所以图是空的——不是没人看，是**没有边**。

**五个根因：**

| # | 根因 | 证据 |
|---|---|---|
| 1 | **只有 9 个硬编码 params 键能连边** | `lib/graph.js:20-35`；语义上的「抄了上游字段」完全不入图 |
| 2 | **上游必须是 `image/video` 才会触发失效** | `lib/graph.js:101` `CONTENT_KINDS`；改角色卡（entity）→ 下游 100% 不 stale |
| 3 | **用时间戳而不是内容哈希** | `lib/graph.js:172-184`；改回原值不会恢复，切回旧版本仍报旧（`lib/index.js:12688-12691`） |
| 4 | **`dependsOn` 两种方言 + 标题匹配** | `canvas_put` 写节点 id（`4526`），`canvas_apply` 期望 title/entityId/key 再解析（`9542-9549`）；两个 skill 发的正是**标题**（`skills/novel-storyboard/scripts/plan.mjs:168`、`skills/novel-staging/scripts/plan.mjs:208`）——标题一改，边静默消失，无 warning |
| 5 | **`configRev` 只写在 text 与媒体节点上** | `lib/index.js:858`、`5118`；`canvas_apply` 产出的 entity 卡配置变更后不失效 |

另：`ref_nodes` 里的资产库引用（`character:xxx`）、文件路径**不产生任何边**，所以换资产库里的角色图，整张图无感。

### 2.4 节点上「看到并编辑依赖」：UI 零覆盖

| 能力 | 现状 |
|---|---|
| 图计算 | ✅ 齐备（`lib/graph.js`），`canvas_get` 返回 `upstream/downstream/reasons` |
| 图 HTTP 路由 | ❌ 没有。`GET /canvas` 只下发整份 project，UI 拿不到 status |
| `canvas_graph` 工具 | ⚠️ 定义了但**未注册**（`lib/index.js:11478` vs 返回数组 `11703-11710`），错误文案却叫用户去用（`5414`、`10641`） |
| 前端展示 | ❌ `studio/app.js` 对 `stale/blocks/downstream/reasons/dependsOn` **零命中**；没有连线视图、没有失效角标 |
| 编辑依赖 | ❌ 没有路由；也不能复用 `POST /canvas/node`（它整块替换 `params`，`lib/index.js:12228`） |
| 最接近的东西 | 「生成参考（Recipe）」面板（`studio/app.js:1379-1685`）——那是**生成输入**，不是依赖图 |

**所以现在的闭环是：Agent 能问「哪些过期」，但没有人负责「什么时候问」和「问完之后做什么」。**

---

## 3. skill 的设计哲学与三个系统性缺口

### 3.1 九条共同哲学（这套 skill 很一致，值得保留）

| # | 哲学 | 证据 |
|---|---|---|
| 1 | **判断归模型，搬运/派生/校验归脚本** | `skills/novel-outline/SKILL.md:37`「四件模型写、一件脚本算」 |
| 2 | **质量门全是代码，不靠模型自觉** | `novel-outline/SKILL.md:7,144`；六个 skill 同构表述 |
| 3 | **JSON 是唯一真相，画布是投影** | `novel-style/SKILL.md:118`；`novel-characters/canvas.json:5` |
| 4 | **禁止手写节点，一切走 plan.mjs** | 七份 SKILL.md 同一句（如 `novel-outline/SKILL.md:124`） |
| 5 | **人只改该由人拍板的字段，其余只读派生** | `canvas.json` 的 `editable` / `derived` 白名单 |
| 6 | **一张卡 = 一次决定**（一集/一场/一段一卡） | `novel-script/SKILL.md:198`「为什么按场不按集」 |
| 7 | **台账不能靠记忆，必须落文件或校验器** | `novel-outline/SKILL.md:218` |
| 8 | **只标记不删除** | `character-refs/SKILL.md:65-66` |
| 9 | **零依赖、可自测、可单 skill 拷走** | `skills/FORK.md §2`（本 fork 有意打破自包含，换管线一致性；11 处改动仍标「待实施」） |

### 3.2 缺口一：seed 是「读一次写字符串」，抄完即断链

跨 skill 的 26 条依赖边里，**只有 1 条真的会失效**（`character-refs` 的 `lookHash`，`core.mjs:150 / 421-434`）。其余全是「seed 时复制值 → 之后永不回看」：

| 边 | 方式 | 有痕迹吗 |
|---|---|---|
| `outline.characters[].arc` → `cast.persona.arc` | 复制 | ❌ |
| `outline.episodes[].synopsis` → `script` 的 `seedNote` 字符串 | 复制，**要求写完就删** | ❌ 连痕迹都不留 |
| `staging.scenes[].why` → `storyboard.segments[].blocking` | **人/模型手抄** | ❌ |
| `cast.image.sheet` → `character-refs` 各槽 | 手工转写，唯一防线是 60% 关键词命中的 `sync-check.mjs` | ⚠️ 启发式 |
| `art.scenes[].image.rev` → `staging.sceneImageRev` | 只在 schema 文档里存在，全仓无代码写入 | ❌ |

> **投影只投影了值，没投影「值来自哪一版」。** 这是 skill 侧唯一的系统性缺口，也是插件侧图谱落空的另一半原因。

### 3.3 缺口二：报告绕过数据

`renderHtml()` 直接消费 JSON 计算出的 stats / gates，产出 HTML 字符串。于是：

- 报告里的数字**不是数据**，不能被别处引用、不能被门校验、不能参与失效；
- 同一套视觉语言复制了 6 遍（`references/report-style.md` 各一份）；
- 6 个 skill 的报告都是「导出即冻结」的快照，人改了画布它就旧了（`novel-staging/SKILL.md:150` 自己承认）。

### 3.4 缺口三：契约漂移无人兜

`canvas.json` 是**人读契约**，真实定义在 `plan.mjs` 里。只有 `novel-characters` 写了漂移检查（`selftest.mjs:855-884`），其余 8 个的 selftest 里 `canvas.json` 出现 0 次。已发现的漂移：

| 漂移 | 契约 | 代码 |
|---|---|---|
| staging layout | `canvas.json:25` `"stage"` | `plan.mjs:202` `"default"` |
| staging/storyboard 的 `view.theme` | 未声明 | `plan.mjs:209-213` 有 |
| character-refs kind | 注释写 `record` | `plan.mjs:114` `entity` |

### 3.5 哪些依赖天生要人工（不要试图全自动）

- `synopsis`（散文梗概）→ 它是给人看的，不进提示词；
- `art.summary`（设计意图）、`cast.persona.appearance`（外貌散文）→ 不进出图提示词；
- `aliases / importance / tier` → 只用于检索分档；
- 门参数（`thresholds` / `maxSegmentSeconds` / `lang`）→ 改门不改产物。

**规则：只有「会进提示词 / 进参考图 / 进时长」的字段才产生硬失效边。** 其余走软边（信息性），否则画布会天天红。

---

## 4. 结构性判断：为什么现在这套「加不动」

不是功能缺，是**一个节点被迫同时扮演五种东西**：

```
node = 值缓存（params.values）       ← 与 dataset 重复
     + 数据坐标（params.source）      ← 指向 dataset
     + 同步基线（params.base/viewBase）← 4 种表示
     + 构建配方（params.recipe/ref_nodes）← 又一套引用方言
     + 产物本体（media / content / page）
```

后果链条：

1. 因为值在两边都有 → 需要「基线 + 三方合并 + dirty」→ 有 4 种基线、7 条通道；
2. 因为配方和依赖是两套东西（`recipe` vs `dependsOn`）→ 图不知道生成用了什么；
3. 因为产物没有「输入指纹」→ 失效只能比时间戳 → 改回原值不恢复、entity 上游不传播；
4. 因为这个节点要同时被别人读（渲染）、被别人写（编辑）、被别人引用（图）、被别人生成（recipe）→ 任何一条路径改动都要照顾其余四条。

再加两件事：`lib/index.js` 13,979 行（工具 3,063 行、路由 1,280 行，10 个 pre-execute 监听器多数各自 `loadProject`），所有门 `catch → next()`（fail-open），`loadProject` 解析失败返回空项目（`lib/index.js:914-915`，损坏一次就被写盘覆盖成空）。

> **判断：这不是靠补丁能收敛的形态，需要一次不变量级别的替换。** 下面给出的方案刻意保持「skill 仍是真相源、画布仍是投影」这条主心骨——要换的是**投影的内容**。

---

## 5. 新架构：三条不变量 + 三层

### 5.1 三条不变量

**I1 · 一个节点只有一个值来源。**

```
node = source(node) | content(node) | media(node)     三选一
```

- `source`：值在 dataset JSON 里，节点只是**视图**（今天的 entity/text-with-source）；
- `content`：值就在画布（今天的自由文本节点、提示词节点）；
- `media`：值是文件（image / video / audio / page 导出）。

禁止「既有 source 又有画布可写副本」。今天 `params.values` + `params.source` 并存正是矛盾的来源。

**I2 · 值不落画布，读时投影。**

`params.values` 从「可写的第二份真相」降级为「服务端在 `GET /canvas` 时用 dataset 填充的只读缓存」。因此：

- `dirty` 标记消失（改了就直接写 JSON）；
- 三方合并消失（`lib/canvas-plan.js:303-340` 整段可删）;
- `canvas_pull` 消失（它存在的唯一理由是「人改了缓存但还没回写」）；
- 基线只剩一个：**读取时的 dataset `sha` / 节点 `rev`**。

**I3 · 依赖 = 输入指纹。**

```jsonc
"params": {
  "build": {
    "v": 1,
    "at": 1733212800000,
    "recipeHash": "sha256:…",          // 能力 + 提示词 + 参数（与 build.inputs 分开）
    "inputs": [
      { "role": "prompt",      "ref": "node:<id>#field:h3Prompt", "sha": "sha256:…" },
      { "role": "first_frame", "ref": "node:<id>",                "sha": "sha256:…" },
      { "role": "style",       "ref": "dataset:style#render",     "sha": "sha256:…" },
      { "role": "identity",    "ref": "node:<图集>#view:front-full", "sha": "sha256:…" }
    ],
    "output": { "sha": "sha256:…", "media": "canvas/<sid>/…" }
  }
}
```

失效不是「谁比谁新」，而是 **重算 `resolveSha(ref)`，与 `build.inputs[].sha` 比**。对容器产物（参考图集），`ref` 指向**视图**而不是节点——见 §5.9。

> 这套机制在仓库里**已经被验证过一次**：`character-refs` 的 `lookHash` / `layersHash` / `staleCodes()`（`skills/character-refs/scripts/core.mjs:150, 427-428, 545`）就是字段级指纹失效，端到端跑通。v2 只是把它从「一个 skill 的私有实现」提升成「画布通用机制」。

### 5.2 节点模型 v2

```jsonc
{
  "id": "…",
  "kind": "value | artifact",           // 7 种收敛成 2 类
  "renderer": "card|gallery|stage|segment|metrics|table|timeline|matrix|gates|doc",
  "title": "E01-01 分镜段",
  "group": "⑥ 分镜",
  "order": 12,
  "status": "ready",
  "rev": 7,                              // 节点级乐观锁（新）

  // I1：下面三条**每条节点只出现一条**（这里并列只为展示三种形态）
  "source": { "dataset": "storyboard", "path": "episodes[0].segments[0]" },   // 形态 A
  "content": "…",                                                             // 形态 B
  "media": "canvas/<sid>/xxx.mp4",                                            // 形态 C

  // value 节点的字段 schema（值不在这里）
  "fields": [ { "key": "h3Prompt", "type": "markdown", "path": "h3Prompt", "editable": true } ],

  // artifact 节点的构建记录（I3）
  "build": { /* 见上 */ },

  // 只读派生结果（可丢）
  "derived": { "duration": 7.5 },
  "stale": { "computedAt": "…", "reasons": [] }
}
```

**kind 收敛的理由**：今天 `text/table/entity/page/image/video/audio` 七种，渲染分支在 `studio/app.js` 与 `lib/index.js` 各写一遍。收敛后：

| 新 kind | 覆盖旧 kind | 判据 |
|---|---|---|
| `value` | text / table / entity | 值在 dataset 或画布正文 |
| `artifact` | image / video / audio / page | 值是文件；`media` 的扩展名决定子类型 |

`renderer` 取代「kind 承担渲染语义」；未知 renderer 一律退化成 `doc`（预格式化文本），保证向前兼容。

### 5.3 失效引擎 v2

```js
// 纯函数；不落盘；O(inputs)，无递归、无线性查找
function stalenessOf(node, project) {
  const out = []
  const build = node.params?.build
  if (!build) return [{ code: 'unbuilt', detail: '没有构建记录（老节点或手写节点）' }]

  for (const input of build.inputs || []) {
    const cur = resolveSha(input.ref, project)        // node#field → hashValueV2(value)；媒体 → 文件 sha
    if (!cur.ok)           out.push({ code: 'input-missing', role: input.role, ref: input.ref, detail: cur.reason })
    else if (cur.sha !== input.sha) out.push({ code: 'input-changed', role: input.role, ref: input.ref,
                                               detail: `${input.role} 已变更（旧 ${short(input.sha)} → 新 ${short(cur.sha)}）`,
                                               suggest: { kind: 'rebuild', nodeId: node.id } })
  }

  // 破坏性配置：沿用 configHistory，但按 build.at 比较（不是 rev 大小）
  const later = (project.settings?.meta?.configHistory || []).filter(h => h.at > build.at)
  if (later.length) out.push({ code: 'config-changed', detail: `之后有破坏性变更：${later.at(-1).fields.join('/')}` })

  return out
}

// 三态，且区分「我该重建」与「我上游该重建」
stale   = 自己有 input-changed / config-changed / input-missing
blocked = 自己没有原因，但某个 input 指向的节点是 stale/blocked
ready   = 都没有
```

三个关键性质（都是现在缺的）：

1. **可逆**：上游改回原值 → sha 相等 → 自动回到 ready（现在的时间戳做不到，`lib/graph.js:172-184`）；
2. **精确**：只有真正被消费的字段会触发（现在 `CONTENT_KINDS` 导致 entity 上游永不传播，`lib/graph.js:101`）；
3. **不误伤**：上游 stale 但内容未变时，下游是 `blocked` 而不是 `stale`——不会出现「改一个字，整条链全红」。

**老节点迁移**：没有 `build` 的节点标 `unbuilt`（显示为「未知」而不是「健康」）。这一条比什么都重要——今天的实测里 69 个节点全部报 `ready`，是**假健康**。

### 5.4 render v2：报告变成「视图数据 + 渲染器」

**数据侧**：skill 把已经算好的 stats / gates 写进 dataset 的 `report` 段，不再拼 HTML。

```jsonc
// outline.json
"report": {
  "version": 1,
  "title": "改编大纲",
  "blocks": [
    { "type": "metrics",  "title": "关键指标", "items": [ {"label": "集数", "value": 6}, … ] },
    { "type": "timeline", "title": "爽点时间轴", "axis": [1, 6], "marks": [ … ] },
    { "type": "table",    "title": "分集梗概", "columns": [ … ], "rows": [ … ] },
    { "type": "gates",    "title": "质量门", "items": [ {"id": 1, "ok": true, "detail": "…"} ] }
  ]
}
```

**渲染器词表（闭集，插件实现）**：

| renderer | 用途 | 现有对应物 |
|---|---|---|
| `metrics` | KPI 带 | outline / storyboard 的 `.kpis` |
| `table` | 分集梗概表 / 生成批次单 / 配音对齐单 | 各报告的表 |
| `timeline` | 爽点时间轴 / 分镜节奏带 | outline 的 SVG 时间轴、storyboard 的 rhythm |
| `matrix` | 调度矩阵 | outline |
| `gallery` | 参考图集 / 分镜图墙 | character-refs、storyboard 主分镜图 |
| `gates` | 质量门红绿 | 各 skill 的 `gateReport()` |
| `doc` | 自由 Markdown 段落（兜底） | — |

**两个渲染器，一份数据**：

- 画布渲染器（`studio/app.js` 的 `renderBlock`）；
- 导出渲染器（一个共享的 `reportHtml(report)`，供「下载报告 / 发给飞书」用）。

这样做的收益是**结构性的**：

- 6 份 `report-style.md` + 2,898 行模板 → 1 份渲染器 + JSON；
- 报告里的数字**就是数据**，能被门读、能被图谱引用、能随上游失效；
- 「双击就能开」的能力靠导出物保留（插件生成自包含 HTML）。

**节点粒度**：一份报告 = 一个 `value` 节点（`renderer: 'doc'` 或复合），但**质量门单独成卡**（`renderer: 'gates'`，放「健康」分组）——门是每轮都要看的东西，不该埋在报告里。

### 5.5 写路径 v2：一个 commit

```
POST /canvas/commit
{ "op": { "type": "fields|node|build|apply|ack", … }, "expectedRev": 7 }
→ 200 { ok, rev, node /* 已投影 */, changes[] }
→ 409 { code: "conflict", conflicts: [...] }
```

`commit` 的固定动作序列：

1. 读 dataset + node（单次）；
2. 校验 `expectedRev`（节点级）/ dataset `sha`（字段级）；
3. 按 I1 判定写入目标（dataset 或 node）；
4. 写 dataset（tmp+rename）→ 写 project → **任一失败回滚另一侧**（用内存副本）；
5. 产出 `changes[]`（`{nodeId, field?, kind}`），供审计与「谁让谁失效」的解释；
6. 返回**已投影**的节点（值从 dataset 现读）。

七条旧通道全部变成 `commit` 的薄包装。`canvas_pull` 退化为「报告有无未提交改动」（正常情况下恒为 0）。

### 5.6 节点级依赖面板

节点详情新增「构建说明」四段（复用现有 refs 面板骨架 `studio/app.js:1379-1685`）：

| 段 | 内容 | 可编辑 |
|---|---|---|
| **配方** | capability / 提示词 / 参数 / 档位 / seed | ✅ 改 → `recipeDirty=true`（已有机制） |
| **输入** | `build.inputs` 逐条：`role · 引用 · 内容指纹 · 产出时版本` | ✅ 硬边：加/删即改配方，标「需重建」；软边：直接改 |
| **下游** | 反向边列表，点击定位节点 | ❌ 只读（下游是算出来的，不是声明的） |
| **失效与建议** | 每条 reason + 「重建」「让 AI 重做」「忽略（记审计）」 | ✅ 动作 |

**硬边 vs 软边**必须分开，否则会退化成灾难：

- **硬边**（`build.inputs`，带 sha）：产物真的消费了它。人改它 = 改配方 → 产物变「待重建」，不是「失效」；
- **软边**（`dependsOn`，无 sha）：信息性/顺序性依赖（如「段卡参考了这张场景卡」）。人可自由编辑，不影响产物。

UI 落点（已核对现有实现）：

- 路由：新增 `GET /canvas/graph`（薄壳调 `analyzeProject`）与 `POST /canvas/node/<id>/deps`（只改 `dependsOn` 数组，不碰 `params` 整块）；
- 角标：`nodeThumb` 现只有 5 种角标（`studio/app.js:2900-2910`），加 `stale/blocked` 两色，CSS 抄 `.ref-badge.dirty`（`app.css:1129-1130`）；
- 刷新：`load()` 顺带取一次图；follow 轮询已有 2.5s 定时器（`studio/app.js:3709`），复用即可，**不要为拿状态再拉整份 project**（69 节点已 385KB）。

> **「这些输入怎么进 agent 的上下文」是另一个问题**，单列在 [`context-assembly-design.md`](context-assembly-design.md)：能映射的不进上下文（脚本直接搬）、要判断的发带指纹的 packet、生成串由服务端按 `needs` 解析——同一份声明同时产出图的边、失效判定与本次上下文。

### 5.7 门与批准怎么接上

- **质量门结果 = `gates` 视图节点**：`gateReport()` 的输出写进 `report.blocks`，画布渲染成红绿卡。门从此可见、可追踪、可被引用。
- **批准指纹 = `build.output.sha`**：批准「这一版产物」而不是「这个节点 id + configRev」。产物重出 → sha 变 → 批准自动失效（现在的 `approvalIsCurrent('clips')` 只看 `nodeIds + proof`，`lib/index.js:8384-8386`）。
- **skill 不能单方面关闭代码门**：现在 8/8 个 `gates.json` 把 `approval/production` 设为 `false`，等于整套创作批准门在官方流程里不跑。建议改成：skill 只能声明「本门对该 skill 不适用」，项目级门由项目状态决定；关闭必须写进 `settings.gatesOverride`（可审计），不能靠环境变量。
- **fail-closed**：门判定异常 → deny + 说明。逃生阀写项目状态，不写进程环境变量（今天是 `DSH_SVS_APPROVAL_GATE=off`，`lib/index.js:8601`；另有 `DSH_SVS_CONFIG_GATE=off`，`7997`）。

### 5.8 节点粒度：数据卡与产物卡

「一个节点还是两个节点」不是风格问题，而是**两种值来源不能混在一个 `params` 里**（I1）。画布上只有两类节点：

| | 数据卡（value） | 产物卡（artifact） |
|---|---|---|
| 回答的问题 | **要什么**：意图、参数、文字 | **生成了什么**：文件、版本 |
| 值的来源 | dataset JSON（`source`） | 媒体文件（`media`） |
| 可编辑 | 文字/结构化字段，回写 JSON | 无业务字段；「配方」（prompt/ref/seed/tier）只读，通过重新生成改 |
| 版本 | 无（dataset rev） | 有（`versions[]` / `currentVersion`） |
| 批准单位 | 卡被「锁定」 | 产物被「批准」（绑定 `build.output.sha`） |
| 典型 | 角色设定、场景卡、场次卡、分镜段、集卡 | 参考图集、场景图、关键帧、片段 |

**三条规则：**

- **R1 数据卡不持有媒体。** 所有「图」都是**视图引用**（见 §5.9），不是本地副本。
- **R2 产物是「集合」，不要求 1:1。** 一个数据卡拥有 **0..N** 个产物节点，判据不是数量，而是**数据源**：产物由这份数据生成、且只由它生成，就归它。
  - 角色设定 → 1 张参考图集；场景卡 → 1 张场景图；分镜段 → **每切 1 张关键帧 + 1 段片段**（N+1）。
  - 产物卡不承载业务文字——它的 `prompt/layers` 只描述「怎么做出来」。
  - **拆 owner 的理由只有一个：换了数据源**（另一段分镜、另一个角色、另一场戏）。分镜段的关键帧与片段虽然分属 `⑥ 分镜` 与 `⑦ 视频` 两个**分组**，owner 仍然是同一个分镜段——分组是审阅批次，不是归属。
- **R3 分组按审阅批次，不按数据/产物分类。** 同一阶段的「数据卡 → 产物卡」同组、数据卡在前：`② 角色（设定卡 + 图集）`、`③ 美术（场景卡 + 场景图）`、`⑥ 分镜（段卡 + 关键帧）`。只有当产物需要**独立批准或独立交付**时才拆组——`⑦ 视频片段` 与 `⑥ 分镜段` 是两次审阅，所以分开；参考图集是角色的一部分，不拆。

**真实数据里的反例（这正是要修的）：**

| 现象 | 证据 | 后果 |
|---|---|---|
| 角色设定卡声明了 `sheet: media` 字段，但**从未有值** | `cast.params.fields` 有 `sheet:media`，`values.sheet` 不存在 | 字段是空承诺：它本来就不该由设定卡生成 |
| 场景 S01 的图有**三份表示** | `scene.values.image` = `a2fd82af…png`；image 节点 `id=a2fd82af…`（meta 为空）；image 节点 `id=media-<entityId>-image` | 改图时不知道改哪份，批准也不知道批准哪份 |
| 关键帧的 `ref_nodes` 存**文件路径** | `ref_nodes: ["canvas/…/front-full.v9.png", …]`；`ref_owners: [图集 id, 场景 id, 道具 id]` | 文件路径不指向节点，图里连不出边；换版本后无法判断是否同一张 |

### 5.9 视图引用：上游是「一张图」，不是「一个节点」

一个设定卡要的图，不是「某个节点」，而是**某个产物节点里的一张视图**。

```jsonc
// build.inputs 的一条
{
  "role": "identity",
  "ref": "node:f16c24fe#view:front-full",   // 图集节点 · 视图
  "sha": "sha1:9c4d21"                        // 引用时刻的内容指纹
}
```

**为什么必须带 `#view`：**

- 参考图集有 4 个视图（front-full / face-front / side-full / back-full），每个**有自己的版本与确认状态**；
- 分镜关键帧只用其中**一张**——真实数据里 `kf.meta.references.characters[0] = { name:'薛宝钗', view:'front-full', file:'…v9.png' }`；
- 若引用整个节点：换了大头照也会把关键帧标失效，**过度失效**；若引用文件路径：又丢失「哪个视图、哪一版」，**无法解释**。

**规则：**

1. **失效粒度 = 视图。** 只有被引用视图的 `(version, sha)` 变了才失效；同一图集其他视图变化不算。
2. **UI 显示到视图。** 上游 chip 写 `薛宝钗 参考图集 · front-full v9`；点击打开图集并**选中该视图**；图集的下游反查写「front-full 被 3 个节点引用」。
3. **一个节点可引用同一图集的多个视图**（例：关键帧同时引用正面与侧面做一致性），每条是独立输入。
4. **图集是容器产物，视图不是节点。** 拆成 4 个 image 节点会丢失「哪张是锚点 / 哪张确认了 / 这一套属于谁」；合并进设定卡又会回到 v1「值与产物混在一个 params」的病。所以：**一个图集节点，内部两层**——`layers`（可编辑的渲染参数）+ `views`（产物 mediaList：file/current/versions/confirmed）。

**设定卡引用产物的方式统一如下：**

| 设定卡 | 引用的产物 | 引用形式 | 不再有 |
|---|---|---|---|
| 角色设定 | 参考图集 | `#view:front-full`（设定图就是锚点视图） | `sheet: media` 字段 |
| 场景卡 | 场景图 | 整个产物（单视图） | `values.image` 路径字段 |
| 道具卡 | 道具图 | 整个产物（单视图） | `values.image` 路径字段 |
| 分镜段 | 关键帧（每切一张） | 整节点（`cuts[i].keyframeId`） | `cuts[i].picture` 路径 |
| 分镜段 / 场景 | 片段 / 关键帧 | 整节点（单视图产物） | `ref_files` 路径数组 |

> 这张表就是「角色设定不单独出图」的一般化：**设定卡只描述，产物卡才持有字节**；设定卡上的图永远是引用。

### 5.10 边的编辑规则

节点详情里的上游分三类，可编辑性完全不同：

| 边 | 谁写 | 新增 | 删除 | 替换 | 生效方式 |
|---|---|---|---|---|---|
| **硬边** `build.inputs` | 生成时按配方记录 | ❌ 只能从**配方槽位**里选 | ⚠️ 等于改配方 | ✅ 换视图/换节点 | 标「配方已改」，重建后生效 |
| **软边** `dependsOn` | plan / 人 | ✅ 任意节点 | ✅ | ✅ | 立即（只影响图与提示） |
| **建议边** | v2 推断 | — | ✅ 忽略 | ✅ 采纳为软边 | 采纳后变软边 |

**为什么硬边不能自由增删：**

硬边是「这次生成**实际消耗**了什么」的事实记录。人可以改变事实（重新配置参考图、换首帧、换种子，然后重建），但不能只改记录——否则 `build.inputs` 就成了谎言，失效判定与「为什么这版长这样」全部失真。

**UI 约束（原型已实现）：**

- 硬边 chip 带锁标记，点开只能「跳转」或「去配方面板替换」；直接删会进「配方已改」状态并提示重建；
- 软边 chip 带 `×`，可删；关系条末尾有「＋ 软边」选择器；
- 「建议边」可勾选显示，采纳后写入 `dependsOn`（软边）、不写 `build.inputs`。

### 5.11 为什么不合并成一个节点（两条被否掉的路）

| 方案 | 吸引力 | 为什么否掉 |
|---|---|---|
| **一个节点，数据 + 产物两层**（角色设定卡自带设定图、场景卡自带图） | 少一半节点 | 回到 v1 的病：值与产物混在同一个 `params`，版本/确认/锚点无处安放；一张图有两个 owner，改哪份说不清 |
| **把图集拆成 4 个 image 节点** | 复用媒体节点 | 丢失图集级状态（锚点、确认、版本目录）；一个角色变 4+ 个节点，审阅时无法「一眼看一套」 |

选定：**数据卡 + 容器产物卡**。数据卡只描述，产物卡持有字节与版本，图集在产物卡内部用 `views` 表达多视图，其他节点用 `#view` 引用其中一张。

---

## 6. 迁移路线（每阶段都可独立验收、可回退）

### P0 · 先修「假健康」和「看不见」（2–3 天，风险极低）

| # | 动作 | 位置 | 验收 |
|---|---|---|---|
| 1 | `POST /canvas/node` 保留 `updatedAt/createdAt/rev` | `lib/index.js:12231-12244` | 改标题后下游仍能判失效 |
| 2 | 修「正文改了但取值优先用旧 values」 | `lib/index.js:12289-12300` | 改正文 → JSON 真的变 |
| 3 | `unchanged` 分支补写 `viewBase` | `lib/index.js:9453-9508` | 老画布拖一次站位能判冲突 |
| 4 | 删死代码：`applyEditsToJson/collectCanvasEdits/detectConflicts`（保留 `dirtyFieldsOf`）、`edgesOfDependsOn`、未注册的 `canvasGraphTool`（或注册它） | `lib/index.js:43`、`lib/canvas-api.js:154`、`lib/index.js:11478` | 无未使用导入；错误文案不再指向不存在的工具 |
| 5 | 两处 `dependsOn` 从标题改成 `entityId` | `skills/novel-staging/scripts/plan.mjs:208`、`skills/novel-storyboard/scripts/plan.mjs:168` | 改标题边不断 |
| 6 | 新增 `GET /canvas/graph` + 节点失效角标 | 新路由；`studio/app.js:2900` | 画布上能看见红点 |
| 7 | 老节点无 `build` 时标 `unbuilt`，不再报 `ready` | `lib/graph.js:194-231` | 实测项目从 `ready:69` 变成「69 未知」，不再假健康 |

> P0 不引入新概念，只把「已经写了但没生效」的机制修活，并让失效状态第一次出现在画布上。

### P1 · 引入 `build.inputs`，图真正活起来（约 1 周）

| # | 动作 | 验收 |
|---|---|---|
| 8 | 生成路径（`commitRenderProject`）写 `build`：`recipeHash` + 各参考槽的 `{role, ref, sha}` | 新渲的片段能回答「我用了哪一版首帧」 |
| 9 | `ref_nodes` / `first_frame_node` / `prompt_node` / `audio_ref_nodes` / `continuity_from` 统一解析成 `build.inputs`（复用现有 `refs.js` 解析器） | 真实项目边数从 0 涨到 >0 |
| 10 | 失效引擎切换：有 `build` 走哈希，无 `build` 走旧时间戳（标记 `legacy`） | 改回原值 → 自动恢复 |
| 11 | skill 侧 `provenance`：`seed` 记录抄了上游哪个 `sha`；`plan.mjs` 透传成 `build.inputs`（先做 script→storyboard、art→staging 两条） | 改剧本一句台词 → 相关段卡标红 |
| 12 | `POST /canvas/node/<id>/deps` + 软边编辑 UI | 节点上能看到/编辑 `dependsOn` |

### P1.5 · 视图引用迁移（与 P1 并行，1 周）

| # | 动作 | 验收 |
|---|---|---|
| 12b | 统一引用结构：`ref_nodes`（文件路径）+ `ref_owners`（节点 id）+ `meta.references.view` → `{ref:"node:<id>#view:<view>", sha}`；生成时只写这一种 | 关键帧的上游是「图集 · front-full」，不是一段路径；换视图能判失效、换别的视图不影响 |
| 12c | 数据卡去掉媒体字段：`cast.sheet`、`scene.values.image`、`cuts[].picture` 改为视图引用 | 角色设定不再声明空媒体字段；场景卡不再持有副本 |
| 12d | 收敛重复产物：`values.image` + `id=文件名` + `media-<entity>-image` 只留一个产物节点，其余归档 | 真实项目里 S01/S02/S03 各少 2 个节点，P01 少 3 个（体检项归零） |
| 12e | 关系 UI 显示视图与版本；图集下游反查「front-full 被 3 个节点引用」 | 点上游 chip 打开图集并选中该视图 |

### P2 · render 进画布（1–2 周，收益最大）

| # | 动作 | 验收 |
|---|---|---|
| 13 | skill 增写 `report.blocks`（数据），`renderHtml` 改为「读 blocks 渲染」或直接删 | 同一份 JSON 能画布渲染 + 导出 HTML |
| 14 | 插件实现 7 个 renderer + `reportHtml()` 导出器 | 报告节点不再是 iframe |
| 15 | 5 个有 `page` 节点的 skill（outline / characters / art / script / storyboard）换成 `value` 节点（`renderer=gates/doc/…`）；`page` 只保留「导出物」 | 真实画布上的 `page` 节点从 4 降到 0（导出物按需生成） |
| 16 | 质量门独立成卡（`renderer=gates`，健康分组） | 画布上一眼看到哪道门红 |

### P3 · 收敛写路径与拆文件（2 周+）

| # | 动作 | 验收 |
|---|---|---|
| 17 | `commit` 唯一入口，7 条通道变薄包装 | 删掉 3 种基线、`dirty`、`canvas_pull` 主逻辑 |
| 18 | `values` 从存储改为读时投影 | `project.json` 里不再有 `params.values` |
| 19 | `lib/index.js` 拆 `store / graph / gates / http / tools` | 单文件 < 3k 行；图谱与门可单测 |
| 20 | 门执行器 fail-closed + 可审计逃生阀 | 异常不再静默放行 |

**每阶段的回退保证**：P0 是修 bug；P1 只新增字段（`build`），旧判定仍在；P2 的 renderer 与 `page` 并存（`page` 继续可渲染）；P3 的 `values` 投影保持线上 wire shape 不变（客户端零改动）。

---

## 7. 被否掉的三条激进路线（以及为什么）

| 路线 | 吸引力 | 否决理由 |
|---|---|---|
| **全事件溯源**（canvas 变 op-log，project.json 变物化视图） | 审计/撤销/多端合并天然解决 | 需要重写 ~20 个「读整份→改→写整份」路由；project.json 已经是 385KB，op-log 会先撞上文件膨胀；收益主要在协同，而当前是单用户本地 |
| **每字段 CRDT** | 并发编辑零冲突 | 这是本地单人创作工具，冲突不是主要矛盾；CRDT 元数据会让「谁改了什么」更难读，与「可解释的失效」目标相反 |
| **纯函数派生画布**（节点完全由 dataset + 构建记录算出，不可写） | 最干净 | 会杀掉「人直接改画布」这个核心体验（本仓库的立身之本）；而且 `staging` 拖动这类交互本质就是写操作 |

**取中间路线**：I1/I2/I3 三条不变量已经把 80% 的复杂度砍掉，同时保留可编辑；只吸收事件溯源里「changes 事件」（用于审计与解释），不做全量 op-log。

---

## 8. 验收指标（可量化，别用「感觉好多了」）

| 指标 | 现在 | 目标 |
|---|---|---|
| 真实 69 节点项目的依赖边数 | 0 | ≥ 40（覆盖 26 条跨阶段边的主要部分） |
| 无 `build` 的节点被标为「健康」的数量 | 69（假健康） | 0（标 `unbuilt`） |
| 「改上游一行 → 下游标红」的延迟 | 不发生 | 保存后立刻（< 1s） |
| 改回原值 → 自动恢复 | 不发生 | 100% |
| 写回通道数 / 基线种类 | 7 / 4 | 1 / 1 |
| 静默丢改动的可复现路径 | 6+ | 0（每条有回归用例） |
| 报告渲染代码量 | 2,898 行（7 份重复） | 1 份渲染器 + JSON |
| 画布上可见的失败信号 | 无 | 失效角标 + 原因 + 建议动作 |
| `lib/index.js` 行数 | 13,979 | < 3,000（P3 后） |

---

## 9. 未决问题（需要拍板）

1. **`values` 投影要不要彻底移除？** 本文建议「读时投影、线上 wire shape 不变」。若担心 `GET /canvas` 变慢（要读全部 dataset），可加 `?datasets=0` 的轻量模式给轮询用。**需确认：单次读取 7 个 JSON（最大 < 1MB）是否可接受。**
2. **硬边允许人编辑到什么程度？** 建议「加/删参考 = 改配方 → 标需重建」，但**不允许**人手工伪造 `sha`（否则失效机制失效）。
3. **批准指纹换成 `build.output.sha` 后，旧批准怎么办？** 建议旧批准一律视为「未绑定产物」→ 要求重新批准（破坏性变更记一次 `configHistory`）。
4. **skill 的 `gates.json` 语义是否要改？** 本文建议改成「只能声明不适用，不能关闭项目级门」。这会影响 8 个 skill 的现有声明，需要一次批量改动。
5. **报告节点粒度**：一份报告一个节点（可能很长），还是每个 block 一个节点？本文建议「一份报告一个 + 门单独一张」，但需要在 100+ 节点画布上验证可读性。

---

## 10. 与既有文档的关系、证据与复现

- 管线全景与字段矩阵：[`skills-pipeline-artifact-graph.md`](skills-pipeline-artifact-graph.md)（本文不重复）
- 管线缺口清单：[`skills-pipeline-gap-analysis.md`](skills-pipeline-gap-analysis.md)
- 投影规范：[`canvas-projection-spec.md`](canvas-projection-spec.md)、[`canvas-first-projection-design.md`](canvas-first-projection-design.md)
- 架构审查（2026-12，宿主侧结构问题）：[`architecture-review-2026-12.md`](architecture-review-2026-12.md)
- 上下文装配（下游怎么拿到上游内容）：[`context-assembly-design.md`](context-assembly-design.md)
- **交互原型（双击即开）**：
  - [`prototypes/canvas-v4-loop.html`](prototypes/canvas-v4-loop.html) — **闭环验证（当前版）**：`tmp/red-chamber` 真实产物，70 节点 / 88 硬边；编辑 → 精确影响面 → 指纹失效 → 拓扑重建 → 批准失效 → 重新批准；I1/I2/I3 实时自测
  - [`prototypes/canvas-v3-realdata.html`](prototypes/canvas-v3-realdata.html) — 真实会话数据：硬/软边图谱、详情内可跳转关系条、媒体改词抽卡
  - [`prototypes/canvas-v2-realdata.html`](prototypes/canvas-v2-realdata.html) — 真实数据版：14 种节点详情页、剧本行内编辑、可拖站位
  - [`prototypes/canvas-v2-prototype.html`](prototypes/canvas-v2-prototype.html) — 虚构数据：失效级联 / 依赖面板 / 上下文包 / 图谱
- Claude Code 独立审查原文：[`analysis/claude-arch-raw.md`](analysis/claude-arch-raw.md)

**复现本文的实测：**

```bash
# 1. 真实画布上的依赖图（0 边）
node -e "import('./lib/graph.js').then(({analyzeProject})=>{
  const j=JSON.parse(require('fs').readFileSync('canvas/session-97f8401a-0685-468e-87e2-7e201188064e/project.json','utf8'));
  const g=analyzeProject(j); console.log('edges',g.edges.length,'counts',g.counts);
})"

# 2. skill 报告渲染代码量（2,898 行）
for f in skills/*/scripts/*.mjs; do
  s=$(grep -n "^export function renderHtml" "$f" | head -1 | cut -d: -f1)
  [ -z "$s" ] && continue
  e=$(grep -n "</html>" "$f" | tail -1 | cut -d: -f1)
  echo "$((e-s+1))  $f"
done

# 3. 门声明
for f in skills/*/gates.json; do echo -n "$f "; node -e "console.log(JSON.stringify(require('./$f').gates))"; done

# 4. 画布 UI 是否有失效展示
grep -c "stale\|downstream\|dependsOn" studio/app.js   # → 0
```

---

## 11. 一句话总结

> 这套系统已经具备「契约驱动的生成 + 确定性投影 + 代码门」三件好东西，缺的只有一件：**投影只投影了值，没投影值的来历**。
> 补上 `build.inputs`（字段 + 哈希），把报告从 HTML 字符串变成视图数据，再把七条写通道收敛成一条 `commit`——四件看起来彼此独立的需求会一起落地，代码量反而下降。
