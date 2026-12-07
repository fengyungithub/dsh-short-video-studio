# 插件对接（本地适配说明）

官方指南假设你能直连 MiniMax API、能自己传画幅、能开自动扩写。本插件这三条都不成立，所以这里写清差异：**prompt 怎么写**照官方，**怎么送进模型**照本插件。

## 1. 先确认家族，再选 skill

图片实现由**配置**解析（设置页「图片档位」/ 配置文件的 `preferred`），同一个 `image.text2image` 在不同机器上可能是不同模型。写 prompt 之前先查 `comfy_list_workflows`，看对应能力各档解析到的实现家族：

| 家族 | 提示词规范 | 用哪个 skill |
|---|---|---|
| `minimax-h3-image-*` | 完整画面描述 + `<Picture N>` 编辑段落（本文件） | **h3-image-prompt-writing** |
| `qwen-image-21-*` | 八步骨架 + `<imageN>` 属性解耦 | qwen-image-prompt-writing |
| `pruna*` / `p-h3-image*`（若日后启用） | 同样的 H3 风格，但**要短得多**，见 §8 | 本 skill（长度按 §8 收） |

家族名只用于你自己判断与排障。**对用户、对 prompt、对流程记录都不要出现工作流 id**——换实现是配置面的事。

## 2. 能力与工具映射

| 目的 | 调用 |
|---|---|
| 文生图（无输入图） | `comfy_generate_image(prompt=…, tier=quality, area=… 或 long_side=… 或 width/height, count=…, title=…, group=…)`（本家族**只提供 `quality`**；该档实际落到哪个实现以 `comfy_list_workflows` 为准） |
| 参考图编辑（1–16 张输入图） | `comfy_render(capability='image.image2image', prompt=…, tier=quality, ref_nodes=[节点或资产 id…], area=…, count=…, title=…, group=…)`（`aspect-ratio`：输出 = 画布比例 × 目标面积） |
| 查能力 / 档位 / 默认面积与 native 区间 | `comfy_list_workflows`（每档返回**默认面积（MP）/ native 区间 / policy**，档位名不再表达分辨率） |
| 核对参考图节点存在、是图片 | `canvas_get_node` / `canvas_list_nodes` |
| 落 prompt 文本（可回溯） | `canvas_write_node(kind='text', …)`（多镜复用时 `canvas_write_prompt_bank`） |

**一律走插件工具**：不要「打开 ComfyUI 界面」、不要手搓/改工作流 JSON、不要调用官方 `scripts/generate.py`（它要 MiniMax API key，本地链路没有）。

## 3. 没有负向通道：把规避项翻成正向

H3-Image 是 6 步蒸馏、**cfg=1**：负向分支不进前向，负向提示词**不是被拒绝，而是无效**。所以：

| 想写的（无效） | 要写的（有效） |
|---|---|
| no blur / 不要模糊 | edges are crisp and sharply defined |
| no watermark | the surface is clean and unmarked |
| no extra people | a single figure stands alone in the frame |
| no clutter | generous empty space surrounds the subject |
| avoid plastic look | the material shows fine grain and matte wear |

同时：**不要在 prompt 里出现 `Negative prompt:`、`负面提示词` 这类字段**——模型会把它们当描述读。要「没有某物」，就陈述画面里最终没有什么。

## 4. 比例与尺寸：只走参数

- **prompt 里不写画幅与像素**：`16:9`、`2048×1152`、`4K`、`8K` 都是噪声。官方输出格式里那行 `Aspect ratio: 3:4` 是本插件的 `width`/`height`，**不要塞进 prompt**。
- **档位不决定分辨率**：本家族只提供 `quality`、**单份清单**，默认面积 **8.43 MP**（16:9 → 3872×2176，32 对齐）；要 4.04MP / 16.81MP 就传 `area`。
- **改尺寸用面积或长边**：`area`（MP，如 `area=16.81`）或 `long_side`（px，如 `long_side=5472`）；与显式 `width`/`height` **互斥**（同时给多类报 `size-args-conflict`）。只传一边的宽或高时，另一边按画布比例补。
- **推导尺寸按 native 区间夹取并给 warning**：官方有效区 **4–20 MP**（16 MP 附近最佳）；低于 4MP 会被**放大**夹取、高于 20MP 会缩小夹取——16:9 下 `area=4.04`（2688×1504）就是「能跑但接近质量下限」。显式 `width`/`height` **不夹取**，超区间只 warning（`size-exceeds-native` / `size-below-native`）——如实回报，别声称被改成了别的尺寸。
- 项目级固定：`canvas_set_state(imageCanvas='follow-tier'|'area:<像素>'|'longSide:<像素>')`，默认 `follow-tier`（沿用 8.43MP）。
- **i2i 是 `aspect-ratio`**：输出 = **画布比例 × 目标面积**（可传 `area`），**不是**照抄输入图比例；沿用输入构图时显式给与输入同比例、同尺寸的 `width`/`height`，并在 prompt 里点名「保持构图 / 机位 / 主体位置不变」。
- **本家族没有 `fast` / `balanced` 档**：配置把 `image.text2image` / `image.image2image` **钉或限定**到本家族时，请求 `fast`/`balanced` 会显式报错（不静默跨档）；但如果只是*家族优先序*指向本家族，注册表会**回落到下一个有该档的家族**（这时实际跑的不是 H3-Image，prompt 规范也不该按本 skill 写）——所以每次先 `comfy_list_workflows` 看该档的生效实现。抽卡靠**小 `area`**（如 `area=4.04`）与更少的参考图，不是降档。
- **不要改 `steps`**（保持 6 步：改了只会离开蒸馏网格）；**不要传 `guidance`**（cfg=1，没有 CFG 通道）。

## 5. `<Picture N>` 与 `ref_nodes` 顺序

- `ref_nodes` 的**第 1 张 = `image_1` = 被编辑的那张**，prompt 里就是 `<Picture 1>`；第 2 张起是身份 / 道具 / 材质 / 构图参考，依次对应 `<Picture 2>` ……
- 两者顺序必须一致。用户上传顺序与目标不一致时，**先按目标重排 `ref_nodes`**，再按重排后的顺序编号。
- **上限 16 张**（清单声明 `max: 16`，`image_1`…`image_16`）。超过 16 张要挑：留「要改的图 + 每个缺口一张最干净的参考」，删掉重复角度。
- 编号从 1 开始、连续对应实际传入的张数；不参与改动的图不要编号，也不要写「另外那些参考图」。
- 参考图上**不要有文字标注 / 裁切拼图**：标签会被投影进成片，拼图会同时改变形态与参考语义。多角度需求就分槽传多张原图。

## 6. 零文字与图内文字

- **角色卡 / 场景卡 / 道具卡必写**：`The image contains no text, letters or numbers.`（编辑卡时写 `no other lettering is added`）。这类卡片后续要进视频参考图，卡面上的角色名、`正面/侧面/背面`、`FRONT VIEW`、水印都会被视频模型当成「画面里该有的内容」烙进成片。
- 文字信息放**画布节点标题 / 资产库元数据**，不要印在卡上。
- **要文字的图**（海报、封面、信息图、UI）：逐字引号写全，保持原语种与原有空格，给位置、字重、颜色、相对字号；换行写成 `arranged on two centered lines`，不要往字符串里塞真换行。**绝不把编造的数字写成真数据**（示例数据写 illustrative）。

## 7. 卡类硬规则（本插件沿用）

| 对象 | 写法 | 尺寸 / 裁切 |
|---|---|---|
| 角色卡·三视图 | 纯底、单主体、零文字；1×3 横排正/侧/背全身，每格一个机位 | 16:9；长边随目标面积（默认 8.43MP ⇒ 3872×2176；`area=4.04` ⇒ 2688×1504；`area=16.81` ⇒ 5472×3072） |
| 角色卡·单视图 | 直接 `comfy_generate_image(card_variant=single, area=…)` 生成（比例/面积自由，≥1.35MP）；需要另一版用 i2i 以已有卡为参考派生，**不再用裁切** |
| 场景卡 / 道具卡 | 单视图空镜、无主角、零文字；写清时段与色温 | 跟随画布比例 × 目标面积（默认 8.43MP） |

具体尺寸**以 `comfy_list_workflows` 的默认面积 / native 区间 + 工具返回的产物实际像素为准**——实现不同、`area` 不同都会变，不要在 prompt 或流程里写死；推导尺寸被夹取时如实转述 warning。

## 8. 提示词长度按家族

- **官方 H3 家族**：吃得下完整长描述，**400–500 词**是正常量级（官方示例 200–350 词也成立）；密集版面更长，安静主体可以更短。
- **Pruna 家族（若日后启用）**：官方文档明确**过长的 prompt 反而更差**。压到「这是什么图 + 一个场景 + 引号文字 + 光线」即可，删掉堆砌的质感与细节。
- **qwen 家族**：换 `qwen-image-prompt-writing`，别拿 H3 写法套（八步骨架与 `Picture` 编号不通用）。

密度纪律与家族无关：**薄需求不换薄描述**——短需求意味着你在替用户发明画面的大部分。

## 9. 产物落画布

- 工具已把图片写进画布并返回节点 id 与媒体相对路径；**prompt 本身也落成文本节点**（`canvas_write_node(kind='text')`，标题写清用途，如「S03 场景卡 prompt」），否则无法回溯重渲。
- 回报用户：图片节点标题、媒体路径、用了哪个能力与档位、以及工具返回的 `warnings`（例如某参数未生效）——**照实说，不要复述一个没生效的尺寸或档位**。

## 10. 失败梯度（不要原样重试）

1. **家族不对**：先确认是不是选错了 skill（H3 写法喂 qwen，或反过来）。
2. **文字糊 / 拼错**：逐字加引号 + 补位置/字重/相对字号；仍不行就把文字换成更短的字面量。
3. **构图偏 / 主体缺失**：先补布局句（区域点名），再调 `area` 或显式 `width`/`height`；卡片类检查是否写了单主体与纯底。
4. **参考图身份漂 / 出现角色副本**：减少参考图数量（只留 `Picture 1` + 最关键的 1 张），并逐张写明角色与「必须保持一致」的部分。
5. **OOM / 超时**：降 **`area`**（16.81 → 8.43 → 4.04MP），或缩小显式尺寸；该家族**没有 `fast` 档可降**，不要靠重试同一请求。
6. **改了像没改**：把改动强度写成可见结果（颜色 / 材质 / 范围），并把保留范围收窄到真正不动的部分。

## 11. 与本仓库其它 skill 的边界

本 skill **只写 prompt**（文生图 / 参考图编辑），不跑片型流程：简报、大纲、角色卡编排、镜头表、分镜、逐镜视频交给 `story-short-generator` / `brand-promo-video-generator`；手动单图生成走 `image-generate`（它会按家族路由到本 skill 或 qwen 那个）。

## 运维口径（A800 实测，2026-11）

- **i2i 慢在参考图编码，不在采样**：2 张参考图时 4.04MP 也要 ~46s，8.43MP ~57s，16.81MP ~81s（节点内部按 vision 短边 1024 / VAE 短边 1024–2048 编码每张参考图）。参考图越多、目标面积越大越慢；能少传就少传，能先缩到 1024–1536 短边就先缩。
- **t2i 很快**：4.04MP ~6s、8.43MP ~12s、16.81MP ~28s（暖机）。**抽卡没有 `fast` 可以降**——用 `area=4.04` 连抽，定稿再抬到 `area=8.43` 或 `16.81`。
- **改图会重排构图**：本插件按「画布比例 × 目标面积」注入尺寸，模型会在新画布上重新排版——同一张图改光色时，16:9 输出可能比输入更接近中景。**要严格保构图，显式传与输入图同比例、同尺寸的 `width`/`height`**，并在 prompt 里点名「保持构图 / 机位 / 主体位置不变」。
