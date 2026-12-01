---
name: novel-style
description: |
  给一部 AI 短剧定「项目画风」：介质（照片 / 画出来 / 3D）、渲染质感、世界与年代、色板、光照、两段负面词，
  产出一份 style.json + 画布「项目画风」节点。这是所有图共用的那一层——
  场景侧由 novel-art 拼 world + render + palette，角色侧由 character-refs 派生 look 快照（只用 render + palette + light）。
  三个预置（清代园景写实 / 古典工笔 / 国风插画），支持从已有 style.json 复用派生（version+1）。
  零依赖、零 API key、不出图。
  Use when asked to 定画风、统一风格、项目画风、style.json、风格预设、画风不一致。
allowed-tools:
  - Read
  - Write
  - Bash
---

## novel-style

输入：项目设定（剧名/年代/题材，可省）+ 用户对画风的一句话。输出：`style.json` + 画布节点。

**边界**：不写具体场景/角色的提示词（那是 novel-art / novel-characters），不出图。只管「所有图共用的那一层」。

---

### Step 0 — 收输入 ⛔ 缺了不开工

一次问完三件，不要轮流盘问：

| 参数 | 处理 |
| --- | --- |
| **介质** | 照片写实 / 画出来的 / 3D。决定 character-refs 写不写皮肤层、负面词要不要禁插画 |
| **画风** | 三个预置二选一，或用户自己描述一段 → 折进 `render` + `world` |
| **色板倾向** | 没说就按预置给，标 `inferred` |

用户手上已有 `style.json`（老项目、别人的项目）→ 直接 `--from` 复用，只改 label 与 version。

### Step 1 — 生成

```bash
# 从预置
node {baseDir}/scripts/style-new.mjs --preset qing-garden-photo --out <输出目录>/style.json
# 复用别的项目
node {baseDir}/scripts/style-new.mjs --from 老项目/style.json --out <输出目录>/style.json
# 看预置
node {baseDir}/scripts/style-new.mjs --list
```

预置：`qing-garden-photo`（照片）· `classical-gongbi`（工笔）· `guofeng-illustration`（国风插画）· `guofeng-cg3d`（国风 CG 3D 电影）。
生成后**直接编辑 style.json 也可以**——它本身就是交付物，不是中间产物。

`render` 和 `world` 必须分开写：

- `render`：介质与质感（**角色 + 场景**都用）——「Photographic rendering: …」
- `world`：这世界长什么样（**只给场景**）——「18th-century Qing-era garden household: grey brick walls…」

分不分得清很关键：`render` 里写「灰砖墙」，角色头像也会糊上墙。

### Step 2 — 校验

```bash
node {baseDir}/scripts/style-plan.mjs --style <输出目录>/style.json --check
```

三类硬错：字段缺失、`medium` 非法、**`render` 里要的风格被负面词禁掉**（比如 render 写 `anime illustration`、负面词又禁 `anime`）。
另有三类软警告：措辞与介质不一致、`render` 混进建筑/地面词、`label` 为空。警告要处理，但不能靠删词糊过去。

### Step 3 — 投影到画布

```bash
node {baseDir}/scripts/style-plan.mjs --style <输出目录>/style.json --out <输出目录>/canvas-plan-style.json
```

```js
canvas_apply({ planPath: '<输出目录>/canvas-plan-style.json', dryRun: true })
canvas_apply({ planPath: '<输出目录>/canvas-plan-style.json' })
canvas_get({})   // 断言：⓪ 项目画风 分组恰好 1 个 entity「项目画风」
```

节点由 `style-plan.mjs` 确定性产出（key `style:project`），**不要手写 canvas_put**。
在子目录里跑时 `dataset.path` 按运行时 cwd 写，`canvas_apply` 按工作区根解析——用 `--dataset <工作区相对路径>` 对齐。

### Step 4 — 接下游（三个出口）

| 下游 | 用法 | 取哪几段 |
| --- | --- | --- |
| character-refs | `restyle <asset.json> --from-style <style.json>` | render + palette + light（**永不拼 world**） |
| novel-art | `node scripts/style-join.mjs art.json style.json --out art.styled.json` | world + render + palette；负面词 defect（+ medium，视 `rules.sceneUsesMediumNeg`） |
| storyboard / video | 视频提示词的风格段 | render + palette |

### Step 5 — 复用

1. **同项目**：`style.json` 是唯一真相源，画布节点是它的投影；改节点 → `canvas_pull({apply:true})` 回写。
2. **跨项目**：`style-new --from`（version+1、id 加后缀、内容原样继承），或直接拷文件——它没有外部依赖。
3. **视觉复用（最硬）**：把定稿风格样片入库成资产库的 `style` 类型（图片），出图时当 `ref_nodes` 用，i2i 锁风格，比文字强。

### 画布产物

`canvas.json` 是机器可读声明：1 个 `entity` 节点（key `style:project`，group `⓪ 项目画风`，`source.path = profile`）。
可编辑：`render` / `world` / `palette` / `light` / `neg.defect` / `neg.medium` / `rules.sceneUsesMediumNeg`；
只读：`label` / `medium` / `version` / `notes`。
**数据坐标是 style.json**：改卡 → `canvas_pull({apply:true})` 回写文件；改文件 → 重跑 `style-plan` + `canvas_apply`。

### 边界与已知坑

- **不用项目配置卡**：插件 v1.22 起已把 `style` 从项目设置删除（零读取），配置卡只放「怎么交付」。
- **`medium` 只读**：它决定 character-refs 写不写皮肤层，改了要整组重派生 look。
- **负面词必须两段**：`neg.defect`（画面缺陷，角色+场景都合并）与 `neg.medium`（介质相关）。原因：novel-art 规定「反向词绝不能禁画风词」——只有项目锁死介质时才可以把 medium 段给场景用，开关是 `rules.sceneUsesMediumNeg`。
- 改 style.json 后：character-refs 的已有图会因 `lookHash` 变化标过期（重跑 `restyle` 再 `gen`）；novel-art 要重跑 `style-join`。

### 自测

```bash
node {baseDir}/scripts/selftest.mjs
```

58 项断言，不调模型、不花额度：预置自检、结构门、冲突判据（render 要的不能被禁）、角色/场景两端投影、plan 结构、`--from` 复用与 v2→v3 迁移。
