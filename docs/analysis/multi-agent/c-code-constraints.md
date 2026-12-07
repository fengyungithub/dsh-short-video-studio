# 代码层硬约束审计：多 agent 能不能写同一张画布

> 审计对象：`lib/index.js`（8323 行）、`lib/assets.js`、`lib/archive-move.js`、`scripts/*.mjs`；工作树版本 `1.19.0`（`git log -1` = `fcfb607`）。
> 方法：只读 grep + 定点阅读 + 一次 `curl http://localhost:8188/queue` 探活 + 读真实 `<workspace>/canvas/*/project.json`。**除本文件外未修改任何文件**，未发起任何 GPU 渲染。
> 约定：`lib/index.js:3040` 表示当前工作树行号；`assets.js:80` 表示 `lib/assets.js` 第 80 行。
> 本文只回答「代码允许什么 / 挡住什么」，不设计多 agent 架构；架构含义集中在 §8，判断留给 Lead。

---

## 0. 三个红线问题的直接答案

| # | 问题 | 结论 | 一句话证据 |
|---|---|---|---|
| ① | 子 agent 能否读写 Lead 会话的画布 | **能——无条件能**（只要知道 Lead 的 `sessionId` 字符串） | 每个 `canvas_*` / `comfy_*` 工具都有 `sessionId` 入参，实现是 `const sid = args.sessionId \|\| exec?.agent?.id`，**没有任何归属校验**（`lib/index.js:1038-1055` + 全部工具体） |
| ② | 同一 `project.json` 并发写有没有保护 | **有「写不撕裂」保护，没有「不丢更新」保护** ⇒ 并发会静默丢节点 | `saveProject` 原子写（tmp+rename）+ per-`root:sid` 进程内串行（`lib/index.js:691-712`）；但 `loadProject → 改 → saveProject` 整体无锁、无版本号、无 CAS，`project.json` 里**根本没有 rev 字段**（`lib/index.js:666-674`） |
| ③ | 同时发两个 render 会排队还是出错 | **排队**（ComfyUI 服务端 FIFO），但表现为「15 分钟后 timeout + GPU 白烧」，且**两个 render 并发会互相抹掉对方的画布节点** | 客户端只有一个 `POST /prompt` + 轮询 `/history/{id}`（`lib/index.js:337-377`），无信号量、无 `/queue` 感知、无 `/interrupt`；总超时 `GENERATION_TIMEOUT_MS` 默认 15 min（`lib/index.js:81`） |

外加一条与 ① 同等重要的结论：

> **五道 pre-execute 门（config / plan / shot / production / approval）全部是「状态驱动」而不是「调用者驱动」**——门读的是 `project.json` 里的 `approvals` / `params.selfCheck` / 镜头表内容，从不看是谁在调用（门体内 `sid = args.sessionId || exec.agent.id` 之后直接 `loadProject`，无 agent 比对：`lib/index.js:5036-5048`、`5224-5227`、`5384-5388`、`4790-4793`、`5633-5637`）。因此**门挡得住「流程没走到」，挡不住「另一个 agent 替 Lead 走了流程」**。

---

## 1. 画布归属：路径、key 与 sessionId 解析

### 1.1 存储路径与 key

| 事实 | 证据 |
|---|---|
| 持久存储 = `<workspace>/canvas/<sessionId>/project.json` | `lib/index.js:6`（头部注释）、`lib/index.js:84`（`const CANVAS_DIR = 'canvas'`） |
| 路径拼接：`join(root, 'canvas', sessionId)` / `+ '/project.json'` | `lib/index.js:659-664` |
| 项目结构：`{ schemaVersion:1, sessionId, settings, approvals, nodes }` | `lib/index.js:666-674` |
| 媒体与文本导出也落在同一目录：`canvas/<sid>/<nodeId>.<ext>` | `lib/index.js:1362-1367`（`persistMedia`）、`4521-4537`（`exportTextNode`） |
| 读盘无缓存：每次 `loadProject` 都从磁盘读，损坏/缺失一律回落到 `emptyProject` | `lib/index.js:676-689` |
| 真实文件印证：`canvas/e0b06202-…/project.json` 顶层键正好是 `schemaVersion / sessionId / settings / nodes`（62 节点，**无 `rev`**，`approvals` 缺失）、`sessionId` 字段 = 目录名 | 本次审计实测（`python3 -c` 读该文件） |

**磁盘上已存在的坑**：`canvas/` 目录有 **49 个会话目录，两种命名形态并存**（40 个 `session-<uuid>`、9 个裸 `<uuid>`，其中 44 个已有 `project.json`）。插件**从不规范化** `session-` 前缀——`grep -rn "replace(/^session-" lib/` 无任何命中，即 `<uuid>` 与 `session-<uuid>` 是**两张不同的画布**。`scripts/audit-session.mjs:40` 明确记录了 DSH 自身这个历史包袱（「老的是 `<sid>`，新的是 `session-<sid>`」）。⇒ 子 agent 若把 `session-<uuid>` 和 `<uuid>` 混用，会**静默分叉出第二张空画布**，不报错。

### 1.2 `resolveSessionRoot`：sessionId 的解析与「工作区根」的解析是两件事

`lib/index.js:1038-1055`（唯一解析入口，工具面与 HTTP 面各自有一份近似的实现）：

```js
function resolveSessionRoot(ctx, sessionId, workspaceId, exec) {
  const sid = sessionId || exec?.agent?.id       // ← 1039：缺省取【当前 agent 自己的】会话 id
  if (!sid) throw HttpError(400, 'sessionId required')
  if (workspaceId) { const w = ctx.workspaceRegistry.get(workspaceId); if (w) return { sessionId: sid, root: w.path, … } }   // 1042-1045
  const cwd = exec?.agent?.session?.meta?.cwd
  if (cwd) return { sessionId: sid, root: cwd, workspaceId: '' }              // 1047-1048
  for (const w of ctx.workspaceRegistry.list()) if (w.sessionIds.includes(sid)) return …  // 1050-1052
  throw HttpError(404, 'workspace not found for session ' + sid)              // 1054
}
```

四条分支的后果必须分开看：

1. **不传 `sessionId`** → `sid = exec.agent.id` = **调用者自己**。子 agent 得到的是自己的画布（新文件、空画布、首次写入才建目录）。
2. **传 Lead 的 `sessionId`，不传 `workspaceId`** → `sid` = Lead 的，但 `root` 取**调用者自己的 cwd**（1047-1048 优先于 1050-1052）。同 workspace 的队友（DSH Team 共用同一工作目录）= 落到**同一个 `project.json`**；不同 workspace 的调用者 = 静默写到「我这边 workspace 下的 `canvas/<Lead-sid>/`」，**分叉而不报错**。
3. **传 Lead 的 `sessionId` + Lead 的 `workspaceId`** → `root` 直接来自 registry（1042-1045），**无条件命中 Lead 的真实工作区**。这是「跨工作区写别人画布」的完整通路。
4. 只有**都不传且找不到归属**才 404（1054）——这是全函数**唯一**的错误分支，且与权限无关。

**结论 ①：工具层没有任何 `sid !== exec.agent.id` 的拒绝逻辑。** 逐个工具的 `execute` 全是同一行模式：

| 工具 | `sid` 取值行 | `resolveSessionRoot` 行 |
|---|---|---|
| `comfy_generate_image` | `5705`（经 `runRender`） | `3039` |
| `comfy_generate_video` | `5763`（经 `runRender`） | `3039` |
| `canvas_list_nodes` | `5787` | `5788` |
| `canvas_write_node` | `5816` | `5817` |
| `canvas_get_node` | `5885` | `5886` |
| `canvas_write_prompt_bank` | `5927` | `5928` |
| `canvas_get_prompt` | `6013` | — |
| `canvas_group_nodes` | `6056` | — |
| `canvas_reorder` | `6086` | — |
| `canvas_get_state` | `6129` | — |
| `canvas_set_state` | `6203` | `6204` |
| `comfy_render` | `6340` / `6413` | `3039` |
| `canvas_record_check` | `6530` | `6531` |
| `canvas_approve` | `6624` | `6625` |
| `asset_to_canvas` | `7105` | `7106` |
| `asset_ingest` | `7156` | `7157` |

（同一行模式也出现在 `extract_frame` / `image_crop` / `extract_audio` / `video_*` / `asset_list` 的 `sessionId` + `workspaceId` 入参声明里：`5692`、`5740`、`5777`、`5805`、`5875`、`5914`、`5994`、`6045`、`6075`、`6110`、`6180`、`6236`、`6293`、`6363`、`6402`、`6462`、`6514`、`6597`、`6714`、`6754`、`6845`、`6905`、`7052`、`7094`、`7143`。）

### 1.3 工具的可见性：注册是全局的，没有 per-agent 收窄

- `apply(hostCtx)` 里 `tools.map((t) => ctx.tools.register(t))`，**没有传 agent scope**（`lib/index.js:8086-8090`）。
- DSH 宿主契约：`register()`「Register **globally** or in the calling agent scope」（`~/.npm/_npx/f673c03deb29bef1/node_modules/@deepseek-ai/dsh-tools/lib/types/index.d.ts`，`register(definition, options?)` 注释）。插件在插件上下文（不是 agent scope）里注册 ⇒ **profile 内所有 agent / 子会话都能看到 `canvas_*` 工具**。
- 宿主**确实**支持按 agent 收窄（`restrict(filter)` 与 `ResolvedToolSet.view(scope)`：「another scope is never admitted」），插件**没有用**。⇒ 如果要做「子 agent 只读」，机制在宿主侧已经存在，只是没启。

### 1.4 子 agent 的实际行为矩阵

| 子 agent 动作 | 结果 |
|---|---|
| `canvas_list_nodes()`（不传参） | 读**自己的**画布（多半不存在 → `emptyProject`，`lib/index.js:678`）——**不是 Lead 的画布** |
| `canvas_write_node(sessionId=<Lead-sid>, …)` | **写进 Lead 的 `project.json`**，与 Lead 自己写的完全同构（同 group / 同 order 空间 / 同 approvals 账本） |
| `comfy_generate_video(sessionId=<Lead-sid>, …)` | 在 Lead 的画布里**新增片段节点、写提示词库节点、消耗 Lead 的 GPU 队列**，五道门照样对它生效（门只看状态） |
| `canvas_approve(target=…, sessionId=<Lead-sid>)` | **直接给 Lead 的画布写批准凭据**——门的关键放行凭据可被任意会话代写 |
| `canvas_set_state(sessionId=<Lead-sid>, flow='free')` | **一口气关掉 plan / shot / approval / production 四道门**（见 §3.4） |
| 传错 sid 形态（`session-X` vs `X`） | 静默建第二张空画布（§1.1） |

**唯一带「归属」语义的两处，都不是写权限校验**：

- pre-ask 自动送达只送**自己**的未送达产物：`const sid = agent.id`（`lib/index.js:4633-4634`）——队友调 `ask_user_question` 只会推它自己画布里的产物。
- HTTP 面：`/api/*` 除 `tokenless` 的白名单段外要求 `x-dsh-svs-token` 头（`lib/index.js:7393`、`7761-7763`）。但这个 token 会被**无鉴权的静态入口**下发：`handleStatic` 读 `studio/index.html` 时把 `__DSH_SVS_TOKEN_VALUE__` 替换成真 token（`lib/index.js:7748`），而 `GET /dsh-short-video-studio/` 本身不做任何校验（`8141-8144`）。⇒ 本机任何能发 HTTP 的进程都能拿到 token，**token 是 CSRF 级防护，不是会话隔离**。

---

## 2. 并发写保护：原子但不隔离

### 2.1 有的保护（两条）

```js
/** 原子写 project.json（临时文件 + rename），带 per-session 串行化。 */
const writeLocks = new Map()                                  // 692：模块级（进程内）
async function saveProject(root, sessionId, project) {
  const key = root + ':' + sessionId
  const prev = writeLocks.get(key) || Promise.resolve()       // 695-699：per-(root,sid) 串行链
  …
  const tmp = join(dir, '.project.' + randomUUID() + '.tmp')
  await writeFile(tmp, JSON.stringify(project, null, 2), 'utf8')
  await rename(tmp, file)                                     // 705-707：tmp + rename = 读者永远看不到半个 JSON
}
```

| 性质 | 结论 | 证据 |
|---|---|---|
| 写撕裂（半个 JSON） | **不会**：tmp+rename 原子替换 | `lib/index.js:691-712` |
| 同 key 的两次 `saveProject` | 串行（进程内 Promise 链） | `lib/index.js:695-700` |
| 跨进程（两个 DSH 实例同 workspace） | **完全无保护**：`writeLocks` 是模块级 `Map`，进程间不共享；全仓库无 `flock` / lockfile / `O_EXCL`（`grep -rn "flock\|lockfile\|proper-lockfile\|O_EXCL" lib/` 零命中） | `lib/index.js:692` |

### 2.2 没有的保护（这是要命的部分）

| 缺什么 | 证据 | 后果 |
|---|---|---|
| **`load → 改 → save` 之间不加锁** | 每个写工具都是 `loadProject(...)` 拿到整份对象，改完 `saveProject(...)` 整份覆盖：`5818→5860`、`6532→6568`、`6626→6685`、`7426→7467`、`1431→1447`、`1465→1509`、`1524→1545` | 两个调用交叉 ⇒ **后写覆盖前写，整份 `project.json` 回退到旧快照 + 只有自己那一处改动** |
| **项目级没有版本号 / 无 CAS / 无 FS_STALE** | `emptyProject` 只有 `schemaVersion/sessionId/settings/approvals/nodes`（`666-674`）；`loadProject` 不与 mtime 或 revision 比对（`676-689`） | 丢失更新**不可检出**，事后也没有任何痕迹 |
| **配置乐观并发只覆盖「配置」** | `applyProjectConfig` 支持 `expectedRev` → `CONFIG_REV_CONFLICT`（`961-970`）；但 `canvas_set_state` **不传** `expectedRev`（`6201-6213`），只有浏览器存配置时传（`7410`，409 在 `7413`） | 节点 / 批准 / 自检 **全部 last-write-wins** |

**同类竞态还有一处（更容易踩）**：`extract_frame` 一次调用会写两次盘——`runRender` 内一次（`3491`，落图片节点），返回后它自己再 `loadProject → 往来源镜头的 params.checkFrames push → saveProject`（`6419-6430`）。两个 agent 同时抽同一镜的帧时，后写覆盖前写 ⇒ 只留一张 `checkFrames`。后果是「抽帧节点不存在」这种看着莫名其妙的报错：`canvas_record_check` 校验 `frames` 里每个 id 必须真的在 `project.nodes` 里（`6537-6541`），而另一个 agent 的抽帧节点已被覆盖掉。

**最小可复现语义（代码推导）**：两个 agent 同时渲两个 **不同 `nodeId`** 的镜头——

1. 都在 `runRender` 开头 `loadProject`（`lib/index.js:3040`）拿到同一份无这两个节点的快照；
2. 各自跑几分钟 GPU（`3297`/`3550` 轮询），各自把新节点 push 进自己的内存对象；
3. 先完成者 `saveProject`（`3491`）落盘；
4. 后完成者用**它那份更早的快照**再 `saveProject` ⇒ **先完成者的节点在 `project.json` 里消失**，但它的 `.mp4` 文件还躺在 `canvas/<sid>/` 里（`3260` 的 `filename_prefix` 已按 `sessionId/nodeId` 命名）⇒ **孤儿媒体 + 画布缺镜**。
5. `writeLocks` 只保证第 3、4 步不撕裂，**不阻止第 4 步覆盖**。

这个竞态仓库自己已有记载（可作旁证，非我结论）：

- `docs/ARCHITECTURE.md:159`：「**原子写**（tmp + rename）+ **per-session 写锁**（串行化并发）」——只承诺 save 层。
- `docs/right-sidebar-canvas-research.md:164`：「锁只串行化 **save**，`load → save` 之间未加锁 → 理论上有丢失更新的窗口 … **既有问题**」（该文档引用的旧行号 `609-630` 对应现在的 `691-712`）。

### 2.3 资产库比画布更弱

`lib/assets.js:80-83`：

```js
export function saveLibrary(root, lib) {
  mkdirSync(assetDir(root), { recursive: true })
  writeFileSync(assetFile(root), JSON.stringify({ version: 1, assets: … }, null, 2), 'utf8')   // 直接覆盖，非原子
}
```

- **没有 tmp+rename、没有锁、没有 rev**；`registerAsset → saveLibrary`（`assets.js:263`）。
- 两个 `asset_ingest` 并发 ⇒ 极端情况下 library.json 被写成短写/交错内容，且 `loadLibrary` 解析失败时**静默回落到空库**（`assets.js:67-78`，catch 返回 `emptyLibrary()`）⇒ *库看起来「没了」，实际文件还在但内容坏*。这是比画布更危险的一类失败（不可察觉 + 无备份）。

---

## 3. 五道代码门 + 配置门 + breakingRev

### 3.1 门组开关（重要：门是被 flow 决定开不开的）

```js
const GATE_PROFILES = {
  free:    ['h3'],
  story:   ['h3','plan','shot','config','approval'],
  series:  ['h3','plan','shot','production','config','approval'],
  brand:   ['h3','config','shot'],
  ecommerce:['h3','config','shot'],
}                                                     // lib/index.js:730-736
function gateOn(settings, id) { … GATE_PROFILES[flow].includes(id) }   // 739-742
const BREAKING_FIELDS = new Set(['flow','aspectRatio','duration','audioMode','delivery',
  'characterCardVariant','voicePlan','subtitles','language','style','bgmMode'])   // 743-746
```

六道门在 `apply()` 里以 `tools/pre-execute` 监听器形态注册，全部 `global: true`（**跨 agent 生效，不限某个 agent scope**）：

| 门 | 监听器 | 注册行 | 触发工具 |
|---|---|---|---|
| H3 prompt 结构门 | `makeH3PromptGateListener` | `8101` | 视频生成（契约门，不走 `gateOn`） |
| 镜头表一致性门 | `makePlanGateListener` | `8105` | 视频生成 |
| 制片门 | `makeProductionGateListener` | `8109` | 视频生成 |
| 配置门 | `makeConfigGateListener` | `8112`（`prepend: true`，**最先跑**） | 图片/视频/后处理/音乐 |
| 逐镜自检门 | `makeShotGateListener` | `8116` | 视频生成 |
| 创作批准门 | `makeApprovalGateListener` | `8120` | 出图 / 写七列表 / 渲 Sxx / 拼接 |

### 3.2 逐门判定条件（行号级）

**A. 配置门**（`configIssuesFor`：`5316-5370`；listener：`5376-5406`）

| 规则 | 条件 | 行 |
|---|---|---|
| R12 未建卡 | `settings.configured !== true` → deny 并 `return`（其余规则不再看） | `5320-5323` |
| R1 画幅 | 显式 `width+height` 与 `settings.aspectRatio` 偏差 >1% | `5324-5332` |
| R2 | `tier==='fast'` 且引用三视图（`ref_variant==='three'` 或 `ref_nodes` 指向 `cardVariant==='three'`） | `5339-5343`（判定函数 `threeViewRefIds`：`5304-5313`） |
| R3 | 非 fast 且 `settings.characterCardVariant==='single'` 却引用三视图（three→single 回退放行） | `5344-5346` |
| R6 | 镜头表节点的 `params.configRev < settings.breakingRev` | `5347-5352` |
| R9 | 参考卡 `params.configRev < breakingRev` | `5353-5359` |
| R8 | `video_concat` 的输入片段 rev 过期 | `5361-5368` |
| 逃生阀 | `DSH_SVS_CONFIG_GATE=off` | `5380` |
| 防死循环 | 同 agent 连续 deny > `CONFIG_GATE_MAX_DENIES`(=3) → 放行 | `5281-5283`、`5395-5398` |

**B. 镜头表一致性门**（`5032-5147`；阀值 `4877-4882`）

| 检查 | 条件 | 行 |
|---|---|---|
| 触发面 | 有七列表（`findShotPlan`：`5002`）才生效；解析不出表头 → 放行 | `5050-5051`、`4961-4964` |
| 豁免 | 标题含 `转场/→/->/锚点` 跳过 | `5054` |
| 行匹配 | 标题（或 `prompt_node` 标题，或重渲节点挂的提示词库标题）里的 `Sxx` | `5055-5061`、`4925-4928` |
| 缺行 | 表里没有该 `Sxx` → deny（新镜/拆镜必须先落表） | `5063-5064` |
| 画幅 | 显式 `w/h` 与项目比例偏差 >3% | `5070-5073`、`4881` |
| fast×三视图 | fast 档 `ref_variant==='three'` 或 `ref_nodes` 含三视图卡 | `5076-5087` |
| 声线 | 表 `模式=dialogue` 且 `声线参考` 非 none，但没传 `audio_ref_nodes` | `5089-5094` |
| 时长 | `length/24` 与表 `durationSec` 差 >1.0s | `5096-5101`、`4879` |
| 台词/字幕 | prompt 必须**逐字包含**表里的 `对白` / `字幕`（normalize 后） | `5111-5125` |
| 软提醒 | 传了 `audio_ref_nodes` 但 prompt 无 `<Audio N>` → 仅 warn | `5126-5128` |
| 防死循环 | 同 agent 连续 deny > 2 → 放行 | `5135-5139` |

**C. 逐镜自检门 shotGate**（`5214-5268`）

| 行为 | 条件 | 行 |
|---|---|---|
| 强度 | `settings.shotGate ∈ off / frames / verdict`（缺省 verdict） | `5175-5178`、`752` |
| `verdict` 档 | 所有 `params.shot===true` 的镜头都必须 `selfCheck.status==='pass'` | `5181-5197`、`5231-5248` |
| `frames` 档 | 只要有 `params.checkFrames` 非空 | `5196` |
| 续接来源 | `continuity_from` 指向的镜头必须已过门 | `5237-5241` |
| **重渲豁免** | `args.nodeId` 等于被挡镜头 ⇒ 跳过它（修片本就该重渲） | `5243-5247` |
| 老镜豁免 | 无 `params.shot` 的历史节点不参与 | `5167`、`5181-5183` |
| 防死循环 | 同 agent 连续 deny > 2 → 放行 | `5171`、`5253-5257` |
| 凭据工具 | `canvas_record_check` 要求 pass 至少有一张 `extract_frame` 图片节点作证据 | `6542-6546` |

**D. 制片门**（`4776-4865`）

| 检查 | 条件 | 行 |
|---|---|---|
| 激活 | `flow` 的 profile 含 `production`（= series）**且** `join(root,'series','production-state.json')` 存在 | `4794-4796` |
| ① stage | `ep.stage ∈ shotlist/clips/final/delivered` | `4809-4811`、`4759` |
| ② G-P | `ep.gate.package.status === 'approved'` | `4813-4816` |
| ③ 版本 | `package.md` 机读块 `packageVersion` / `scriptVersion` 与 state 相等 | `4817-4828` |
| ④ library | `assetMode=library` 时资产全 `locked/deprecated`，且 `ref_nodes` 指向的节点必须带 `params.assetId` | `4830-4848` |
| 逃生阀 / 降级 | `DSH_SVS_PRODUCTION_GATE=off`；同 agent 连续 deny > 2 → 放行 | `4779`、`4854-4857` |

**E. 创作批准门**（ledger `5426-5620`；listener `5626-5663`）

四道判定函数，全部**只看 `project.approvals` 与内容哈希**：

| 阶段 | deny 条件 | 行 |
|---|---|---|
| 出图 / 出新卡 | 同类未锁的卡挂起（角色卡：其它角色；场景/道具：先角色卡后同类）——**同角色/同标题重出放行** | `5517-5552`（`sameCardTitle` 在 `5511-5514`） |
| 写七列表 | 仍有未锁的资产卡 | `5555-5559`，listener 侧只认 `kind==='table'` 且 `parseShotTableContent` 命中 | `5647-5649` |
| 渲 Sxx | 资产卡未全批准 / 镜头表未批准 / 分镜未批准（各自独立一条 issue；无镜头号的试镜片段不参与） | `5562-5583` |
| `video_concat` | 输入镜头里有未在 `approvals.clips` 里的 | `5586-5598` |
| 批准有效性 | `ap.configRev === settings.breakingRev`；镜头表/分镜还要**内容哈希相等**；assets 还要**卡片集合全含** | `5471-5490` |
| **无降级** | 批准门**没有**连续 deny 放行（注释明说「批准是显式一次调用」） | `5423`、`5624`、`5656-5659` |
| 逃生阀 | `DSH_SVS_APPROVAL_GATE=off` | `5630` |
| 镜头表批准前置 | 表内容必须含 `shot-table self-check: passed` 戳 | `6652-6654` |
| 片段批准前置 | `shotGate≠off` 时该镜必须 `selfCheck.status==='pass'` | `6672-6678` |

### 3.3 `breakingRev` 失效机制：什么操作会作废已有批准

| 触发 | 效果 | 行 |
|---|---|---|
| 改 `BREAKING_FIELDS` 中任一字段（flow / aspectRatio / duration / audioMode / delivery / characterCardVariant / voicePlan / subtitles / language / style / bgmMode） | `next.breakingRev = next.rev`，且 `project.approvals = {}`（**清空全部**） | `992-994`、`1008-1010` |
| 改非破坏性字段（mode / imageTier / reviewMode / **shotGate** / groupOrder） | 只 `rev+1`；**批准保留、breakingRev 不动** | `743-746` 的集合不含它们；`990-1006` |
| `canvas_write_node` 改七列表内容（哈希变） | 删 `approvals.shotTable` | `5849-5852` |
| `canvas_write_node` 改标题含「分镜」的 text 内容 | 删 `approvals.storyboard` | `5853-5856` |
| 渲染出**图片**且是资产卡 | 把该卡 id 从 `approvals.assets.nodeIds` 移除（空了就删键） | `3418-3425` |
| 渲染出**视频**且是镜头节点 | 把该节点 id 从 `approvals.clips.nodeIds` 移除 | `3427-3430`；另有 `invalidateClipApproval`：`5600-5606` |
| 拼接 / 超分产物 | 也顺手剔 assets 批准 | `3813-3817` |
| 重渲片段（自检重置） | `params.selfCheck` 被重写为 pending（`3376` 注释 + 渲染节点重建） | `3376` |

**批准记录里没有任何 agent 归属**：`entry = { at, configRev, nodeIds|nodeId, hash, by: 'canvas_approve', note }`（`6645`/`6656`/`6664`/`6682`）。`by` 是硬编码字符串，不是 agent id。同理自检记录 `by: 'canvas_record_check'`（`6566`）。⇒ **多 agent 场景下无法回答「这刀是谁批的」**（除非 Lead 自己在 `note` 里写）。

### 3.4 门的四个「旁路面」（对多 agent 架构最重要的一节）

| # | 旁路 | 具体做法 | 证据 |
|---|---|---|---|
| 1 | **改 flow 一键降门** | `canvas_set_state(flow='free')` ⇒ `GATE_PROFILES.free = ['h3']` ⇒ plan / shot / production / approval **四门全关**（config 门不受 `gateOn` 约束，仍生效）。副作用：flow 是 breaking 字段 ⇒ 清空全部批准 | `730-742`、`6205-6212`、`799` |
| 2 | **静默降 selfCheck 强度** | `canvas_set_state(shotGate='off')` ⇒ 自检门整段 `return next()`；且 `shotGate` **不在** `BREAKING_FIELDS` ⇒ **不作废任何批准、不 bump breakingRev、无任何痕迹** | `743-746`、`5229-5230`、`787` |
| 3 | **环境变量 / 配置层关总闸** | `DSH_SVS_APPROVAL_GATE=off`、`DSH_SVS_CONFIG_GATE=off`、`DSH_SVS_PRODUCTION_GATE=off`（进程 env，需 bash 能力）；常量为 `const` 需改代码 | `5630`、`5380`、`4779`、`5426`、`5281`、`5170`、`4877`、`4656` |
| 4 | **HTTP 生成入口绕过四门** | `POST /api/generate/{image,video}` 只调 `configIssuesFor`（**只过配置门**），随后直接 `runRender`，**不经过** `tools/pre-execute` ⇒ plan / shot / production / approval 四门全部不生效 | `7682-7705`（注释自认：「HTTP 入口不走 tools/pre-execute：用同一份 configIssuesFor 规则兜底」`7686`） |

再加两条「配额」细节，对分工设计有直接后果：

- **deny 降级计数按 `exec.agent.id` 分开记**：`h3GateDenies`(`4661`)、`productionGateDenies`(`4760`)、`planGateDenies`(`4883`)、`shotGateDenies`(`5172`)、`configGateDenies`(`5283`)。⇒ 新起的子 agent **自带一份新的 deny 配额**（2–3 次），「连续 deny 后降级放行」在多 agent 下等于「每个 agent 各有一次免费的绕过机会」。批准门无降级，是唯一例外。
- **所有门在任何异常时 `return next()` 放行**：`4742-4744`、`4862-4864`、`5134-5136`、`5265-5267`、`5403-5405`、`5660-5662`。⇒ 门读盘失败 / `resolveSessionRoot` 抛错也会变成「放行」。（`resolveSessionRoot` 在 `exec.agent` 缺失时抛 400，但门体在 try 内 ⇒ 放行。）

---

## 4. GPU / 渲染串行性

### 4.1 客户端形态：一次 POST + 轮询，没有任何并发控制

| 环节 | 实现 | 证据 |
|---|---|---|
| 提交 | `POST {baseUrl}/prompt`，body `{prompt: graph, client_id: …}`，返回 `prompt_id` | `lib/index.js:337-353` |
| 等待 | 每 `POLL_INTERVAL_MS`（默认 2000ms）`GET /history/{prompt_id}` | `lib/index.js:356-377`、`80` |
| 超时 | `GENERATION_TIMEOUT_MS` 默认 `15 * 60 * 1000`，**从提交时刻起算**（`const deadline = Date.now() + GENERATION_TIMEOUT_MS`） | `lib/index.js:81`、`357-360` |
| 下载 | `GET /view?filename=…` | `lib/index.js:400-409` |
| 上传 | `POST /upload/image`（`overwrite: 'true'`） | `lib/index.js:412-422` |
| 队列感知 | **无**：`grep -rn "interrupt\|/queue\|maxConcurrent" lib/*.js` **零命中**（无队列查询、无中断、无并发上限/信号量）；`grep -n "并发" lib/*.js` 只命中 `saveProject` 与归档搬迁的串行注释 | — |
| 取消 | `comfyWait(promptId, signal)` 支持 `signal.aborted`，但**所有渲染路径的 `opts.signal` 从未被赋值**（工具 `execute` 只 spread `args` + `exec`，`exec.signal` 仅在 `deliverPending` 里用给 `send_file`：`4604`）⇒ 工具被取消/超时后，轮询抛出，**ComfyUI 上的任务继续跑**，且没有 `/interrupt` 去回收 GPU | `356-360`、`4604`、`5703-5710` |
| 输出命名 | `filename_prefix = 'canvas/<sessionId>/<nodeId>'`（ComfyUI 侧） | `lib/index.js:3260` |

### 4.2 同时发两个 render 会发生什么

**代码层事实**：插件完全不管并发——两个 `comfySubmit` 各自拿到独立 `prompt_id`，各自轮询，互不阻塞、互不报错。

**服务端事实（实测，非推断）**：本机 ComfyUI 在线（`http://localhost:8188`，`system_stats.comfyui_version = 0.44.0`），`GET /queue` 返回结构 `{"queue_running":[…], "queue_pending":[…]}`，审计时刻实测 **running=1 / pending=0**（正有一个 `relayvsr` 超分任务在跑）。⇒ ComfyUI 自身是**单执行槽 + FIFO 队列**。

**由此推出的结论（高置信，未做双请求压测——那会占用本机唯一 GPU）**：

1. 第二个 `POST /prompt` **不会报错**（返回 200 + `prompt_id`），进 `queue_pending`，等第一个跑完再执行。**是排队，不是冲突**。
2. 排队时间**计入 15 分钟超时**（`357-360` 的 deadline 从提交起算）：若前一个任务跑 12 分钟，本任务提交后等 12 分钟才开始，很可能还没跑完就 `timeout: ComfyUI 生成超时`——**表现为「超时」，实际是排队**，而且这时撤销请求并**不能**停掉已经开始的 GPU 计算（无 `/interrupt`）。
3. 两个 render 并发真正危险的不是 GPU，是**画布**：见 §2.2 的丢失更新——两个 render 各自持有一份 `runRender` 开头的快照（`3040`），后完成者整份覆盖（`3491`）⇒ 前一个的镜头节点消失（媒体文件成孤儿）。
4. 若两个 render 打到**同一个 `nodeId`**（两个 agent 同时重渲同一镜）：ComfyUI 侧 `filename_prefix` 相同，两个任务都写 `canvas/<sid>/<nodeId>` 前缀；画布侧两份 save 互相覆盖，最终只留一个，且落盘者与媒体文件可能不是同一份产物。
5. 参考图上传用 `overwrite: 'true'` + `basename(abs)`（`lib/index.js:2798`、`3542`、`412-422`）：同名参考图（如资产库物化的 `asset-<id>.png`）在「A 上传 → B 上传覆盖同名 → A 执行」的窗口里可能被换成同内容的另一个文件；同内容时无害，跨会话同名不同内容时不可控。**归属：低风险，未取证是否真实发生。**

---

## 5. 跨会话共享 vs 按会话隔离（多 agent 分工的真实边界）

| 资源 | 位置 | 作用域 | 谁能写 / 备注 |
|---|---|---|---|
| 画布项目 | `<ws>/canvas/<sid>/project.json` | **按会话隔离**（但见 §1：sid 可任填） | 任意 agent（传 sid）；原子写但无 CAS |
| 画布媒体 | `<ws>/canvas/<sid>/<file>` | 按会话隔离 | 同上（`persistMedia`：`1362-1367`） |
| 文本节点导出 | `<ws>/canvas/<sid>/<nodeId>.{pdf,html}` | 按会话隔离 | `4521-4537` |
| 送达暂存 | `<ws>/.delivery/<sid>/` | 按会话隔离，发完即删 | `4546`、`4562-4574` |
| **资产库索引** | `<ws>/.dsh-assets/library.json` | **跨会话共享（工作区级）** | `assets.js:5-6`、`26`、`51-53`、`67-83`；**非原子写**（`80-83`） |
| **资产库文件** | `<ws>/.dsh-assets/images/` | 跨会话共享 | 图片/视频/音频都放这里（目录名历史包袱）；`assetFilename()`：`assets.js:56` |
| **系列层状态** | `<ws>/series/production-state.json` | **跨会话共享**，**且跨 agent 是所有门的输入** | 插件只读（`4795`）；写入由主会话/skill 用文件工具做（`skills/short-drama-series-production/SKILL.md:204/211/275/333`）；`inferFlow` 也靠它判 `series`（`771`） |
| 集制作包 | `<ws>/series/episodes/<ep>/package.md` | 跨会话共享 | 制片门读机读块（`4818-4828`）；`scripts/validate-episode-package.mjs` + `schemas/episode-package.schema.json` 校验 |
| 归档区 + 索引 | `<archiveRoot>/<sid>/…` + `<archiveRoot>/.dsh-svs-archive-index.json` | 跨会话共享 | `archive-move.js:18`、`26`；索引写有 tmp+rename + per-key 串行（`archive-move.js:243-272`）；搬迁按 sessionId 串行（`lib/index.js:1253-1280`） |
| 插件配置（全局） | `~/.dsh/dsh-short-video-studio.json`（或 `DSH_SVS_CONFIG`） | **跨工作区全局** | `lib/index.js:68`、`103`；`POST /api/config` `tokenless` 可写（`7279-7302`，`7297` 直接 `writeFileSync`，无原子写） |
| 用户工作流清单 | `~/.dsh/dsh-short-video-studio/workflows/*.json` | 全局 | `1698`、`7375-7386` |
| 宿主 skill 目录 | `~/.dsh/skills/` | 全局 | `8031`（`syncBundledSkills`） |
| ComfyUI input / output | ComfyUI 自己的目录 | **全局单槽** | 唯一 GPU 资源；队列见 §4 |
| 会话 transcript | `~/.dsh/sessions/<ws>/<sid>/session.v4.jsonl.zstd` | 按会话隔离，**只读** | `scripts/audit-session.mjs:5`、`38-39`；审计用它证明「人真的被问过」（生产门自认只验留痕：`lib/index.js:4756`） |

**分工边界的三个直接后果**：

1. **只有 `project.json` 是按会话隔离的，而它同时是「任意 sid 可写」的** ⇒ **隔离不是权限隔离，只是默认值**。
2. **`series/production-state.json` 与 `.dsh-assets/library.json` 是真正的单点共享写**，比画布更不适合并行写：一个是所有制片门的输入，一个连原子写都没有。
3. **GPU 是全局单槽** ⇒ 无论怎么切 agent，渲染吞吐上限就是一条 ComfyUI 队列。

---

## 6. 现有脚本里可复用的「多 agent 质检」机制

| 机制 | 位置 | 可复用点 |
|---|---|---|
| **门 listener 全部导出为纯函数**（可离线喂假 exec） | `_internals`：`makeConfigGateListener`(`8214`)、`configIssuesFor`(`8216`)、`gateOn`(`8219`)、`makeProductionGateListener`(`8275`)、`makeApprovalGateListener`(`8277`)、`approvalSummary`/`approvalIsCurrent`(`8280-8281`)、`makeShotGateListener`(`8286`)、`makeH3PromptGateListener`(`8305`)、`makePlanGateListener`(`8310`) | 写「多 agent 行为一致性」回归时不用起 DSH：构造 `exec = { name, arguments, agent: {id} }` 直接调 listener，就能验证「A 会话写的状态能不能放行 B 会话的调用」 |
| 五份门冒烟已覆盖正/反路径与降级 | `scripts/smoke-config-gate.mjs`、`smoke-plan-gate.mjs`、`smoke-shot-gate.mjs`、`smoke-production-gate.mjs`、`smoke-approval-gate.mjs`（各自 header 列出覆盖项，含「连续 deny 降级」「逃生阀 off」） | 直接扩一个「跨 agent 代写批准 / 改 flow 关四门」的用例族即可 |
| **会话审计（读 transcript 证明「问过没问过」）** | `scripts/audit-session.mjs`：多帧 zstd 解帧（`78-90`）、断言 A1–A6（头注释 `8-18`，实现 `127-190`）、显式 sid 找不到就 `exit 2` 不退回最新（`59-75`、`96-97`） | 这是仓库里**唯一**「不信任 state、去查不可伪造痕迹」的机制 ⇒ 多 agent 质检要做「谁批的」时，它是唯一可用的底座（但要自己加 agent 维度） |
| 集制作包 schema 校验 | `scripts/validate-episode-package.mjs` + `schemas/episode-package.schema.json` | 制片门只验片段留痕，包结构由它验；并行产包时可在合并前跑它当门 |
| 工具定义契约冒烟 | `scripts/smoke-tools.mjs`（按宿主 register 契约校验 output 缺失 / schema 越界——真宿主里这类错误表现为「插件整个不加载」） | 若为多 agent 新增工具（如「只读画布视图」），必须过它 |
| 档位/实现解析矩阵 | `scripts/smoke-tier-resolution.mjs`（358 行） | 并发/排队实验时用它算清「不同 tier 的实测耗时」，才能给队列算预算 |

---

## 7. 结论表：资源 × 共享/隔离 × 并发安全 × 谁能写

| 资源 | 共享 / 隔离 | 并发安全 | 谁能写 |
|---|---|---|---|
| `canvas/<sid>/project.json`（节点、settings、approvals、selfCheck） | 按会话隔离（**sid 可由调用方任填**） | ⚠️ 写不撕裂（tmp+rename）；**读改写无锁、无 rev ⇒ 丢更新**；跨进程无保护；无 FS_STALE | 任意 agent：`canvas_write_node` / `canvas_record_check` / `canvas_approve` / `canvas_set_state` / 所有 `comfy_*` 渲染 / `image_crop` / `extract_frame` / `asset_to_canvas` / HTTP `/api/canvas/*` |
| `canvas/<sid>/` 媒体 | 按会话隔离 | ✅ 文件名含 uuid/nodeId，不互撞；孤儿文件不会被自动清理 | 同渲染工具 + 上传/替换端点（`7637-7680`） |
| `.dsh-assets/library.json` | **跨会话（工作区级）** | ❌ **非原子 `writeFileSync`、无锁、无 rev**；解析失败静默回落到空库 | 任意 agent：`asset_ingest`（需批准节点正文含 `asset-ingest-approved`，`7161-7163`）+ HTTP `POST /api/assets` 入库路径（`7541-7600`） |
| `.dsh-assets/images/` | 跨会话 | ✅ 文件名由 assetId 派生，同名即同资产 | 入库路径 |
| `series/production-state.json` | **跨会话共享** | ❌ 插件不管写（主会话用文件工具写），无版本、无锁；**它是制片门的唯一输入** | 任何有文件写能力的 agent（含子 agent，因为它只是工作区文件） |
| `canvas/` 之外的 `.delivery/<sid>/` | 按会话隔离 | ✅ 发完即删 | pre-ask 钩子（只写自己 sid，`4633-4634`） |
| `~/.dsh/dsh-short-video-studio.json` | **全局（跨工作区）** | ❌ `writeFileSync` 直接覆盖（`7297`） | `POST /api/config`（**tokenless**）；人工编辑 |
| `~/.dsh/skills/` | 全局 | 安装走 `syncBundledSkills`（版本戳比对） | 插件启动时 |
| ComfyUI（GPU） | **全局单槽** | ⚠️ 服务端 FIFO 排队；插件无队列感知、无并发上限、无取消；15 min 总超时把排队算进去 | 任意 agent 的渲染调用 |
| 会话 transcript | 按会话隔离，只读 | ✅ | 宿主 |

---

## 8. 对「多 agent 写同一张画布」的代码层判断

1. **技术可行性：完全可行，而且不需要改代码。** 子 agent 传 `sessionId=<Lead sid>` 就能与 Lead 操作同一份 `project.json`；工具是全局注册的（`8086-8090`），门是状态驱动的（§3.2）。**唯一的硬门槛是「谁知道 sid」**——插件不提供「列出可用会话」的能力（`canvas_list_nodes` 等全是按 sid 取），所以 sid 必须由 Lead 显式下传。
2. **但「安全」在两个位置同时失守，且都不是配置能补的**：
   - **归属失守**：任何会话可写任何 sid 的画布，也能**代替 Lead 写批准与自检结论**（`canvas_approve` / `canvas_record_check` 无身份记载，`6645`/`6566`）⇒ 五道门在「多个 agent 都诚实」时有用，在「有一个 agent 想抄近路」时几乎无用（flow=free 一键降门、shotGate=off 静默降门、HTTP 生成绕过四门）。
   - **并发失守**：画布层没有可用的「并行写」语义——`load→save` 整份覆盖 + 无 rev ⇒ **并行 = 丢节点**，而丢的偏偏是花了 GPU 的产物节点。
3. **因此代码层允许的形态是有边界的**：
   - **允许**：多个 agent 对同一画布**串行**写（一次只有一个在写，其余等待/只读）；渲染也可以因此自然串行。
   - **不允许（会静默错）**：两个 agent 同时对同一 sid 做「读-改-写」；两个 render 同时在飞（GPU 排队能扛，画布丢节点扛不住）。
   - **需要自己补的**（代码里没有现成的）：① 写事务/租约（谁在写谁持锁，粒度到 sid）；② 批准与自检的**归属字段**（把 `by` 从硬编码改成 agent id）；③ 排队预算（拿 `smoke-tier-resolution.mjs` 的实测耗时长 × 队列长度算 15 min 超时够不够）。
4. **`production-state.json` 与 `library.json` 比画布更适合「单一写者」**：前者是所有 series 门的输入、后者连原子写都没有。若要用多 agent，这两个文件应指定唯一写者（协议层），不要并行写。

---

## 9. 未取证（不猜）

| 项 | 为什么没定论 |
|---|---|
| 「两个 render 同时提交」的端到端实测 | 本机只有一块 GPU 且当时有任务在跑（`/queue` running=1），发起压测会干扰真实生产，故只做了队列端点结构探活 + 代码推导（§4.2） |
| 宿主是否给长时间工具调用设了上限（会不会在 15 min 之前先掐断渲染） | 存在 `@deepseek-ai/dsh-tool-call-timeout-policy` 包（「A tool declares `timeoutMs`」），但插件工具定义未声明 `timeoutMs`，宿主的默认值未查证 |
| 子 agent 的 `exec.agent.session.meta.cwd` 是否恒等于 Lead 的 cwd | 插件依赖这个字段做 root 解析（`1047-1048`）；Team 环境下共享工作目录是会话上下文给出的前提，但未在插件侧取证 |
| `sessionId` 形态的真实生成规则（DSH 何时用裸 uuid、何时用 `session-` 前缀） | 磁盘上两种并存（`canvas/` 40 + 9，`~/.dsh/sessions/` 亦然），插件不做规范化；当前最新会话是 `session-<uuid>` |
| 上传参考图同名覆盖（`overwrite:'true'`）在并发下是否真会造成错图 | 需要构造跨会话同名不同内容的场景才能验证（§4.2 第 5 条） |
| `asset_ingest` 并发写坏的 `library.json` 有无自动恢复 | `loadLibrary` 解析失败静默返回空库（`assets.js:67-78`），未见任何备份/修复路径 |

---

### 附：本文引用的关键行号索引

| 主题 | 行号 |
|---|---|
| 画布路径 / project 结构 | `6`、`84`、`659-664`、`666-674`、`676-689` |
| 原子写 + 写锁 | `691-712` |
| 配置乐观并发 | `961-970`、`7410-7418` |
| sessionId 解析 | `1038-1055` |
| 门组 / breaking 字段 | `730-746`、`799`、`992-1010` |
| 配置门 | `5281-5284`、`5316-5370`、`5376-5406` |
| 镜头表门 | `4877-4882`、`4961-5000`、`5032-5147` |
| 自检门 | `5170-5197`、`5214-5268`、`6496-6578` |
| 制片门 | `4758-4759`、`4776-4865` |
| 批准门 / 账本 | `5426-5620`、`5626-5663`、`6619-6701` |
| ComfyUI 客户端 | `323-422`、`80-81`、`3260` |
| 渲染读改写窗口 | `3040` → `3491` |
| HTTP 生成旁路 | `7257-7269`、`7393`、`7682-7705`、`7740-7751`、`7761-7763` |
| 工具注册（全局） | `8086-8090`、`8096-8120` |
| 资产库 | `assets.js:26`、`51-53`、`67-83`、`224-263`、`lib/index.js:7115-7243` |
| 归档 | `archive-move.js:18`、`223-272`、`lib/index.js:1253-1280` |
