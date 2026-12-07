---
name: novel-style
description: |
  给一部 AI 短剧定「项目画风」：介质（照片 / 画出来 / 3D）、材质与渲染、人物皮肤质感、世界与年代、色板、三段负面词，
  产出一份 style.json + 画布「项目画风」节点，并可先出「一张场景 + 一张角色」的样片给人看。
  字段按**主体**分组（render / person.skin / place.world），因为人物词混进场景提示词会让场景长出人（实测）。
  四个预置（清代园景写实 / 古典工笔 / 国风插画 / 国风 CG 3D），支持从已有 style.json 复用派生（version+1）与旧版迁移。
  零依赖、零 API key、不出图（样片只出提示词，出图由调用方决定档位）。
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

### Step 0 — 收输入 ⛔ 问清楚再开工

**一次问完四件，每件带默认值**；用户说「你定」就按推断走，并把推断项写进 `notes`。

| # | 问题 | 默认 | 为什么必须问 |
| --- | --- | --- | --- |
| 1 | **介质**：照片写实 / 画出来 / 3D？ | 从描述推断（“CG/3D” → `3d`；“插画/动漫” → `drawn`） | 它决定角色写不写皮肤层、场景禁不禁平面插画 |
| 2 | **人物和场景用同一套质感，还是人物更写实/更唯美？** | 同一套 | 这是上次翻车的地方：皮肤词混进共用层，场景图里长出了人 |
| 3 | **色板倾向**：冷青绿 / 暖金红 / 低饱和水墨 / 其他？ | 按预置 | 色板最主观，不问就只能猜 |
| 4 | 有参考片或参考图吗？ | 无 | 有就按它的质感反推 render/palette |

用户手上已有 `style.json`（老项目、别人的项目）→ `--from` 复用，只改 label 与 version；旧版文件先 `style-migrate`。

### Step 1 — 生成

```bash
# 从预置
node {baseDir}/scripts/style-new.mjs --preset guofeng-cg3d --out <输出目录>/style.json
# 复用别的项目
node {baseDir}/scripts/style-new.mjs --from 老项目/style.json --out <输出目录>/style.json
# 旧版（v2/v3）迁移到 v4
node {baseDir}/scripts/style-migrate.mjs <输出目录>/style.json --in-place
# 看预置
node {baseDir}/scripts/style-new.mjs --list
```

预置：`qing-garden-photo`（照片）· `classical-gongbi`（工笔）· `guofeng-illustration`（国风插画）· `guofeng-cg3d`（国风 CG 3D 电影）。
生成后**直接编辑 style.json 也可以**——它本身就是交付物。

### 字段按「主体」分，不按「消费者」分

| 字段 | 给谁 | 写什么 |
| --- | --- | --- |
| `medium` | 三端 | `photo` / `drawn` / `3d` |
| `render` | **三端共用** | 介质与材质：PBR、织物、木、金属、镜头与调色。**不许写皮肤，也不许写墙** |
| `person.skin` | **只给角色** | 皮肤、毛孔、次表面、脸与发的真实感 |
| `place.world` | **只给场景** | 地点、建筑、植被 |
| `palette` | 三端共用 | 色板 |
| `neg.defect` | 三端 | 画面缺陷（水印、手、过曝） |
| `neg.medium` | 角色恒用；场景看开关 | 介质禁项（插画/照片/3D/塑料皮肤） |
| `neg.scene` | 场景 + 道具 | 禁人、禁剪影、禁手 |
| `rules.sceneUsesMediumNeg` | 场景 | 只有项目锁死介质时才把 `neg.medium` 也给场景 |

**光不进 style**：场景的光由 novel-art 的 `lighting` 状态决定（换时段＝换提示词），角色的光是固定的白底棚拍光（character-refs 自带）。

三端的取用口径（一句话背下来）：**角色 = render + person.skin + palette；场景 = place.world + render + palette；道具 = render + palette。**

### Step 2 — 校验

```bash
node {baseDir}/scripts/style-plan.mjs --style <输出目录>/style.json --check
```

硬错：schema 版本、字段缺失、`medium` 非法、**render 里要的风格被 `neg.medium` 禁掉**。
软警告：`render` 里混进人物词（该挪去 `person.skin`）、混进建筑词（该挪去 `place.world`）、`neg.scene` 为空、`label` 为空。

### Step 2.5 — 先出两段样片提示词（推荐）

```bash
node {baseDir}/scripts/style-sample.mjs <输出目录>/style.json --json
```

打印 `scene` 与 `character` 两段提示词。交给调用方各出一张（快档即可），**人看过再定稿**：

- 场景那张：确认没有人物、材质对、空间像；
- 角色那张：确认皮肤/脸对、服装不串场景。

文字描述风格的成功率远低于看图——样片是这一步唯一可靠的验收方式。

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
| character-refs | `restyle <asset.json> --from-style <style.json>` | render + person.skin + palette（**永不拼 place.world**） |
| novel-art | `node scripts/style-join.mjs art.json style.json --out art.styled.json` | place.world + render + palette；负面词 defect + scene（+ medium，视开关）；自动追加空景守卫 |
| storyboard / video | **不经文本**：画风随关键帧参考图进入视频（关键帧已由场景图/角色图生成）；视频提示词不写画风句 | 关键帧参考图（其源头是 render + palette） |

> **不要**把 `render + palette` 拼进 `h3Prompt`：storyboard 的 `shot-writing.md` 明确「不写画风句」，画风由参考图承担。文本与参考图同时描述风格会互相打架。

### Step 5 — 复用

1. **同项目**：`style.json` 是唯一真相源，画布节点是它的投影；改节点 → `canvas_pull({apply:true})` 回写。
2. **跨项目**：`style-new --from`（version+1），或直接拷文件。
3. **视觉复用（最硬）**：把定稿样片入库成资产库的 `style` 类型（图片），出图时当 `ref_nodes` 用，i2i 锁风格。

### 画布产物

`canvas.json` 是机器可读声明：1 个 `entity` 节点（key `style:project`，group `⓪ 项目画风`，`source.path = profile`）。
可编辑：`render` / `person.skin` / `place.world` / `palette` / `neg.defect` / `neg.medium` / `neg.scene` / `rules.sceneUsesMediumNeg`；
只读：`label` / `medium`（派生）/ `version` / `notes`。
**数据坐标是 style.json**：改卡 → `canvas_pull({apply:true})` 回写文件；改文件 → 重跑 `style-plan` + `canvas_apply`。

### 边界与已知坑

- **不用项目配置卡**：插件 v1.22 起已把 `style` 从项目设置删除（零读取），配置卡只放「怎么交付」。
- **`medium` 只读**：它决定 character-refs 写不写皮肤层，改了要整组重派生 look。
- **人物词绝不能进 `render`**：那是三端共用的层。上次把「subsurface skin / visible pores」写进 render，
  结果场景提示词也在描述皮肤，场景图里直接长出一个前景人物。`style-plan --check` 现在会为此报警告。
- **光不放在 style**：场景有自己的光照状态，角色有固定棚拍光；放一个全局 light 会跟场景的 lighting 打架。
- 改 style.json 后：character-refs 的已有图会因 `lookHash` 变化标过期（重跑 `restyle` 再 `gen`）；novel-art 要重跑 `style-join`。

### 自测

```bash
node {baseDir}/scripts/selftest.mjs
```

覆盖：预置自检、v4 结构门、风格词冲突、分层 lint（人物词/建筑词）、三端投影口径（场景不含 person.skin、角色不含 place.world）、plan 结构、`--from` 复用、v3→v4 迁移、样片提示词。
