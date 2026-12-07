---
name: h3-image-prompt-writing
description: 把一句简短或含糊的出图需求写成 MiniMax-H3-Image 能稳定吃下的完整画面描述（用途 → 布局 → 主体与动作 → 可见风格 → 光照 → 逐字文字），或把改图需求写成一段参考图编辑描述（源图定义 → 目标概述 → 改动与新内容，含 Picture 与 Subject 编号、保留与转移关系）。覆盖海报、信息图、图表、产品图、UI 界面、角色、场景、分镜与拼版，也覆盖换装、换背景、合并与换风格等既有图改绘。触发词：提示词、提示词增强、提示词优化、扩写 prompt、出图提示词、改图指令、画面描述、h3 图片提示词、H3-Image。
---

# MiniMax-H3-Image 提示词写作（本地适配版）

H3-Image 只吃**一张成品的完整描述**：这张图用来干什么、里面有什么、各自在哪、看起来什么样、上面每一个字写的是什么。本 skill 把一句短需求写成这段描述——文生图（t2i）写成流动段落，参考图编辑（edit，最多 16 张参考图）写成一段只叙述最终状态的描述。**不接 prompt expander**：官方 API 的自动扩写在本地链路不存在，prompt 由你写。

> 规范来源：MiniMax 官方仓库 `MiniMax-H3-Image/skills/h3-image-prompt-writing`（原文：`references/t2i-en.txt`、`references/edit-en.txt`）。本 skill 是本地适配版，规则未改，只补「插件对接」一节。

## 第一步：确认家族（本插件特有，先做）

图片实现由**配置**解析，skill 不能预设。先查 `comfy_list_workflows` 看 `image.text2image` / `image.image2image` 各档实际解析到哪个实现家族（或读设置页「图片档位」）：

| 生效家族 | 用哪个提示词 skill |
|---|---|
| `minimax-h3-image-*` | **本 skill**（完整画面描述 / `<Picture N>` 编辑段落） |
| `qwen-image-21-*` | 改用 `qwen-image-prompt-writing`（八步骨架 / `<imageN>` 属性解耦） |

两套规范**不可混用**：H3 没有负向通道、没有「八步」；Qwen 没有 `Picture`/`Subject` 编号。家族名只用于自己判断与排查，**不要在对话或 prompt 里出现工作流 id**。

## 工作流（官方五步）

1. **判任务。** 没有输入图 → 文生图；用户给了要改 / 要合并 / 要借用的图 → 编辑。写之前先读对应的官方指南与示例：文生图读 `references/t2i-en.txt`，编辑读 `references/edit-en.txt`，并把每张输入图**按给定顺序**看一遍。
2. **规划画面**，顺序固定：用途与交付物 → 整体版式 → 画幅 → 主体与它们在做什么 → 视觉风格 → 画面里的文字。普通空缺自己补齐，短需求就够；用户要你写文案就**写出真文**，示例数据标明「illustrative」，看不到的素材写成具名引用。**只有缺失的事实会让 prompt 写错时才问**（例如用户自己的数字要做图表却没给）。
3. **写 prompt**，按下面「写作规则」+ 对应指南。
4. **自检**，跑「自检」清单（本插件还有 `scripts/check_prompt.mjs` 抓机械错误）。
5. **交付**：官方输出格式是一段 prompt + 一行画幅；本插件把画幅与尺寸交给工具参数（`width`/`height` 或 `area`/`long_side`，见下方「插件对接」），prompt 交给工具落画布。

## 写作规则

### 基础描述

- **先说任务，再说风格。** 开篇讲这张图是什么、用来干什么，然后才是主要人物 / 物体及其状态或动作；风格词排在后面。
- **先版式，后细节。** 交代主体数量、各自位置、视点、留白。内容密就先点名区域再逐区填：「a title across the top; below it, a photo on the left and three short paragraphs on the right」。
- **风格用看得见的东西写。** 颜色、材质、光、纹理——「soft side light, brushed-metal reflections, generous white space」；**不要**用 premium / high-end 这类空话。留下真正有用的细节，删掉互相矛盾的。

### 文字与信息

- **每个出现的字都要引号写全。** 完整原文进引号，保持原语种与原有空格，连带位置、大小层级、换行。用户要你写文案，就写出实际措辞。
- **没有文字就明说。** 文生图加一句「The image contains no text, letters or numbers.」，否则模型会自己加标题、标签、装饰字。编辑里则说「no other lettering is added」，以保住源图文字。
- **数据要准。** 图表、学术图、教学图给准确数值、单位与关系；随时间变化的给时间范围；示例数据标 illustrative，**绝不把编造的数字写成真数据**。

### 参考图与编辑

- **给输入图命名。** 按提供顺序写作 `<Picture 1>`、`<Picture 2>`……
- **给每张参考图一个角色。** 说清它贡献什么、什么必须保持一致、什么可以变。只借颜色，就说明形状与材质不借。
- **把「变」与「不变」分开写。** 先用位置或特征定位目标，再写它变成什么、改动范围到哪，最后点名被保住的东西：「the cup on the left becomes blue; its shape, material, position and size stay the same」。
- **描述最终结果。** 说清是移动、复制、替换还是移除，以及移除后那个位置被什么填上。文字或数据变化时，给完整的新内容，并说明原版式与图表结构是否保留。
- **一轮只干一件事。** 多轮编辑里点名本轮用哪张图、改什么、保什么；**别用**「上一轮那张」这类指代。
- **拼版按行列写。** 写「2 rows and 3 columns」或「3×3 (rows × columns)」，不要写「2×3」；不规则版式直接描述（「3 panels on top and 2 below」），单格用「row 2, column 1」。

## 输出格式

官方格式：prompt 放进 text 代码块，后面跟画幅。

````text
```text
<the prompt>
```

Aspect ratio: 3:4
````

- 描述用**英文**；**画面里出现的文字保持它自己的语言**。
- 文生图是**一个或多个流动段落**；编辑是**一整段**，顺序为：源图定义 → 目标概述与每张源图的关系 → 改动与新内容。
- 画幅是宽:高，官方允许 1:3 到 3:1。用户给了就用；超出范围用最近的允许值并说明；没给就按版式选。编辑若沿用输入构图，用输入图的比例。
- 用户要选项时，最多给三版**明显不同**的 prompt，各自带画幅。
- **本插件差异**：`Aspect ratio:` 这一行**不要写进 prompt**，比例走工具参数 `width` / `height` 或画布 `aspectRatio`（见 `references/plugin-integration.md`）。

## 自检（交付前）

- [ ] 画面里出现的每个字都逐字引号写出、拼写与给定一致；没要文字时已明确声明无文字。
- [ ] 数量、位置、左右、前后景、人与物的接触关系都与需求一致。
- [ ] 数值、单位、标签正确且完整。
- [ ] 每张参考图都有角色，被保留的东西都点了名。
- [ ] 画幅与版式匹配（本插件：比例在参数里，不在描述里）。
- [ ] 凡是「什么看起来高级」之类的空话，都换成了可见细节。

机械检查（比例行泄漏、指令语气、质量词、引号配平、卡类误带文字、编辑段落结构）：

```bash
node scripts/check_prompt.mjs <prompt-file|-> --mode t2i|edit|card [--json] [--strict]
node scripts/check_prompt.mjs --self-test
```

**error 必须修；warning 逐条判**——故意为之就放过，漏了就补。

## 插件对接（本插件必读）

- **调用工具**：文生图 `comfy_generate_image(prompt=…, tier=quality, area=… 或 long_side=… 或 width/height, …)`；参考图编辑 `comfy_render(capability='image.image2image', prompt=…, ref_nodes=[…], tier=quality, …)`。**本家族只提供 `quality` 一档**（6 步蒸馏配方固定，分辨率由 `area` 决定）：把该能力钉/限定到本家族时，请求 `fast`/`balanced` 会**显式报错**；只把家族优先序指向它时会**回落到别的家族的该档**（那时实际不是 H3-Image）——先用 `comfy_list_workflows` 确认该档的生效实现。**一律走插件工具**，不要打开 ComfyUI 界面、不要手搓工作流。
- **尺寸是独立轴，档位不决定分辨率**：本家族只有 `quality` 一档、**单份清单**，默认面积 **8.43MP**（16:9 → 3872×2176）。想要别的尺寸给 `area`（MP）/ `long_side`（px），与 `width`/`height` 互斥；原生区间 4–20MP，推导尺寸出界会被夹取并 warning——**别把档位当分辨率用**（也没有别的档可升）。
- **没有负向提示词**（cfg=1）：所有规避项必须写进正向描述。
- **比例只走参数**：描述里不写 `16:9`、`2048×1152`、`4K`。
- **`<Picture N>` 顺序 = `ref_nodes` 顺序**，`Picture 1` 是**被编辑的那张**，上限 16 张。
- **卡类**（角色卡 / 场景卡 / 道具卡）必写零文字声明；单视图一律从三视图裁，不单独文生图。
- **长度按家族**：官方家族吃得下 400–500 词的完整描述；Pruna 家族（日后若启用）要更短。
- 细节、尺寸口径与失败处理见 `references/plugin-integration.md`。

## 参考

| 文件 | 内容 |
|---|---|
| `references/t2i-en.txt` | 官方文生图写作指南（原样搬运，含场景接触与数据看板两个完整示例） |
| `references/edit-en.txt` | 官方参考图编辑指南（源图定义 / 关系表 / 改动补全，含两个完整示例） |
| `references/plugin-integration.md` | 本地适配：家族路由、无负向正向改写、`<Picture N>` ↔ `ref_nodes`、16 张上限、卡类规则、尺寸与档位、工具调用 |
| `references/examples.md` | 本地示例：好/坏对照（T2I、卡类三视图、编辑），供 `--self-test` 回归 |
| `scripts/check_prompt.mjs` | 机械规则检查器（见「自检」） |
