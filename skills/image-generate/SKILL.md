---
name: image-generate
description: 把「提示词 + 尺寸/档位/张数 + 可选单张参考图」生成为一张或数张图片，支持文生图（t2i）与参考图生图（i2i 改绘）。适用于「输入框手动生成」这条轻量链路：用户在输入框用 `/image-generate` 斜杠命令加载本 skill、在工具条选参数、写 prompt，发送后由本 skill 解析命令行参数并调度图片生成工具出图并落画布。不适用于完整片型流程（简报/大纲/镜头表/分镜/逐镜交付），那些请用 story-short-generator 或 brand-promo-video-generator。
whenToUse: |
  用户消息以 `/image-generate` 斜杠命令开头（内联 `type/tier/size/count/refs` 参数 + 空行后的 prompt 正文），或用户要求「用输入框手动生成一张图片 / 文生图 / 参考图生图」时使用。档位由注册表决定（一个能力多档，具体见 `comfy_list_workflows`；旧参数 `mode=` 为兼容别名）。
---

# 图片生成（image-generate）

最简单的图片生成流程：解析任务消息里的字段，调用 ComfyUI 图片工具出图，产物落画布并回报结果。支持**文生图（t2i）**与**参考图生图（i2i 改绘）**。

## 工具映射（本插件工具，已注册）

| 用途 | 用这个工具 |
|---|---|
| 文生图（无参考） | `comfy_generate_image`（= capability `image.text2image` 的别名） |
| 参考图生图（改绘：换装/改背景/风格迁移/构图微调） | `comfy_render`（capability=`image.image2image` + `ref_nodes`） |
| 通用渲染（指定 capability / tier） | `comfy_render` |
| 查可用能力与档位 | `comfy_list_workflows` |
| 读画布节点 / 列表（核对参考/产物存在） | `canvas_get_node` / `canvas_list_nodes` |
| 需要用户选择时 | `ask_user_question`（选项卡） |

不要写死模型名或工作流：**实现由配置决定**（设置页的「档位选择 / 家族偏好 / 钉实现」），技能只表达能力 + 档位 + 分辨率/画幅 + 创作参数。要换实现请引导用户在设置页改，**不要在对话或流程里出现工作流 id**。

**首次生成可能被配置门拦住**：本项目还没有配置卡时，生成会被拒绝一次（提示先建卡）。按提示调用 `canvas_set_state(flow='free', aspectRatio=…, mode=…, imageTier=…)` 建卡后重试；不要原样重复提交。配置卡可用 `canvas_get_state` 读回，用户也可在画布「⚙ 配置」里改。

## 输入契约（任务消息结构）

发送进会话的任务消息由输入框草稿直接构成，结构为：**`/image-generate` 斜杠命令行（加载本 skill，参数以 `key=value` 内联）+ 一个空行 + 用户 prompt 正文**。示例：

t2i 文生图：

```
/image-generate type=t2i ratio=16:9 area=8.43 count=2

一只戴草帽的橘猫坐在海边礁石上，黄昏逆光，电影感胶片色调
```

> 输入框生成条拼出的 t2i 命令行就是 `type=t2i ratio=<画幅> area=<MP> count=<n>`：**分辨率下拉写的也是 `area=`**（UI 别名 1080p·2.1MP / 1440p·3.7MP / 4K·8.4MP / 5.5K·16.8MP，只是显示；低于该档 native 下限的别名会被灰显）。`ratio=` 只告诉画布按哪个比例反解面积，不是尺寸本身。

i2i 参考图生图（参考图必须是当前会话画布的图片节点 id）：

```
/image-generate type=i2i tier=quality count=1 refs=c71ee706-7256-4258-9215-4f3e69e31ffe

Keep the flying pig exactly as it is, only change the sky from daytime blue to a warm golden sunset
```

| 字段 | 含义 | 示例 |
|---|---|---|
| prompt（空行后的正文） | 画面描述（t2i）或「保留什么、改什么」的改动描述（i2i） | 一只戴草帽的橘猫… |
| `type` | `t2i`（文生图）或 `i2i`（参考图生图） | t2i |
| `tier` | 图片档位 `fast` / `balanced` / `quality`（**该档最终落到哪个实现以 `comfy_list_workflows` 为准**：H3-Image 家族只提供 `quality`——钉/限定到它时 `fast`/`balanced` 会显式报错，只把家族优先序指向它时会回落到别的家族该档） | quality |
| `ratio` | 画面比例（仅 t2i） | 16:9 |
| `size` | 显式宽×高，已 snap32、`x` 分隔（仅 t2i；与 `area`/`long_side` 互斥） | 1344x768 |
| `area` | 目标面积（MP，如 `8.43`；与 `size`/`long_side` 互斥；aspect-ratio 家族的 i2i 也可用） | 8.43 |
| `long_side` | 目标长边（像素，如 `3872`；与 `size`/`area` 互斥） | 3872 |
| `count` | 生成张数（1–4） | 2 |
| `refs` | 画布节点 id（i2i，单个，作 `ref_nodes`） | c71ee706-… |

**图片档位口径（契约 v2：档位 ≠ 分辨率）**：图片能力分档（fast / balanced / quality，一档一实现），但**档位只决定实现取舍（步数 / 加速件 / 模型变体）**；尺寸是独立的**分辨率轴**，来源优先级：显式 `width`/`height` → `long_side` → `area` → 项目 `imageCanvas` → 档位默认面积。**三类显式尺寸参数互斥**（`width/height`、`area`、`long_side` 同时给多类报 `size-args-conflict`）。

- **t2i（`image.text2image`）默认面积与 16:9 实际输出**（32 对齐）：

  | 家族 | `fast` | `balanced` | `quality` |
  |---|---|---|---|
  | qwen / flux | 0.59MP → 1024×576 | 1.03MP → 1344×768 | 2.36MP → 2048×1152 |
  | H3-Image（只有 quality，单实现） | — | — | 默认 8.43MP → 3872×2176；`area=4.04` → 2688×1504；`area=16.81` → 5472×3072 |

  - 其它画幅按**同面积反解**（9:16、1:1 的面积守恒）；`area` 单位 **MP**（`area=8.43`），`long_side` 单位像素（`long_side=3872`）。
  - 推导尺寸超出该实现 `native` 区间时**按 32 步夹取并给 warning**（qwen/flux 上限 ≈4.19MP；H3-Image 4–20MP）；显式 `width`/`height` **不夹取**，超区间只 warning（`size-exceeds-native`）。
  - 项目级固定尺寸：`canvas_set_state(imageCanvas='follow-tier'|'area:<像素>'|'longSide:<像素>')`，默认 `follow-tier`（= 沿各档默认面积）。
- **i2i（`image.image2image`）两种 policy**：`follow-input`（qwen/flux，**输出跟随第一张参考图**；传 `area`/`long_side` 会被忽略并给 warning）与 `aspect-ratio`（H3-Image，**输出 = 画布比例 × 面积**，可传 `area`）。命令行里只有 aspect-ratio 家族才带 `area=`。
- 该能力**没有任何家族提供某档**时会显式报错并列出可用档位（不静默跨档）；但**换档可能换家族**：家族优先序会跳过没有该档的家族，落到下一个有该档的家族（`comfy_list_workflows` 是唯一权威）。H3-Image 家族只提供 `quality`（单份清单，默认 8.43MP，尺寸用 `area`/`long_side` 表达）——配置把图片能力**钉/限定**到它时，`fast`/`balanced` 会显式报错。**实现与档位由配置决定**，技能不指定工作流 id。
- **抽卡**用 `fast`（qwen/flux）或 `quality` + 小 `area`（如 `area=4.04`，H3-Image）；**别把档位当分辨率用**——想要大图是调面积，不是升档。

## 流程

1. **解析字段**：从任务消息读出参数头各字段与空行后的 prompt 正文。缺字段用默认值（类型 t2i、比例 16:9、张数 1）；无 prompt 则回报缺什么，不瞎猜。
2. **校验前置**：`canvas_get_node` / `canvas_list_nodes` 核对参考节点存在且为图片节点（i2i 必须有**恰好 1 个** `refs`；多个或缺失都回报「请上传/提供一张参考图节点 id」，不拿其它节点顶替）。参考图硬规则见下。
3. **分辨率（一次只走一条轴）**：
   - t2i：带 `size` → 显式 `width`/`height`（snap32，不夹取、只 warning）；带 `area` → 换算成像素，走面积；带 `long_side` → 走长边；都没带 → 项目 `imageCanvas`，再退回档位默认面积。
   - i2i：`follow-input` 家族尺寸**跟随参考图**（不传 `width/height`/`area`/`long_side`）；`aspect-ratio` 家族按画布比例 × 目标面积（缺省档位默认面积，可带 `area`）。
4. **调用生成**（按类型二选一）：
   - t2i：`comfy_generate_image(prompt, tier=档位, width/height 或 area 或 long_side, count=张数, title='手动 t2i · 比例', group='手动生成')`。
   - i2i：`comfy_render(capability='image.image2image', tier=档位, prompt=改动描述, ref_nodes=[参考节点 id], count=张数, title='手动 i2i · 档位 · 参考改绘', group='手动生成')`。档位取消息 `tier` 字段（缺省 quality，**但先 `comfy_list_workflows` 确认该档实际落到哪个实现**——换档可能换家族）：qwen/flux 可 `fast` 抽卡、`quality` 定稿；只有 `quality` 的家族（H3-Image）抽卡靠小 `area`。
5. **回报结果**：工具已把产物写回画布；回复里给出图片节点标题、媒体相对路径与「画布」tab 入口，一句话说明用了哪个能力与档位，并报**实际交付尺寸**（以工具返回的 `width`×`height` 为准）。工具返回若带 `warnings`（如夹取、某参数未生效、follow-input 忽略面积）**必须如实说明**，不要复述一个没生效的档位或尺寸。
6. **失败不盲重试**：失败先简化改动描述 / 调面积或换档位（注意换档可能换家族、尺寸随之变）/ 换参考图再重试；同一请求不要原样重复提交。

## 提示词建议

- t2i：中文描述亦可，英文长描述通常更稳；包含主体、动作、环境光、镜头/画幅、风格材质关键词。
- i2i：英文描述通常更稳，格式「Keep/保留 X exactly as it is, only 改动 Y…」。明确「保留什么、改什么、别加什么（no extra characters / no text）」，避免模型添加新角色或文字。
- 多张（count>1）用于挑图：prompt 不变，种子由工作流内部随机。
- 画布/资产库已有角色卡、场景卡想照着出图时：选 i2i 路径，参考图用资产 id 或画布节点 id，**单张整图传入**——三视图卡就喂那张三视图卡本身，不要再另拼一张。
- **角色卡按 STEP 0 选择只出一版**：`card_variant=three` 出 16:9 三视图横排，或 `card_variant=single` 出一图一人正面全身竖版（比例/面积自由，推荐 2:3 / 3:4、≥1.35MP）。**不再强制两版、不再用 `image_crop` 裁单视图**；需要另一版时用 i2i 以已有卡为参考派生。尺寸走面积口径（`area` / `long_side`），视频引用版本由 STEP 0 选择，缺失版本按现有卡回退。
- **卡片硬规格（出图后自检，不合格重出）**：单主体、纯底、**零文字**（含标题 / 水印 / 编号）、禁多格拼图与拼贴。卡只做身份 / 环境锚定，不承担海报排版。**给视频当参考时尺寸要够**：视频 ref 预算是 1344 长边（≈1.03MP），qwen/flux `quality` 单视图 682×1152、H3-Image `area=4.04` 的 896×1504 已可用；要短边 ≥1024 就用 H3-Image 默认 8.43MP（1290×2176），qwen/flux 只能显式 `width=3072, height=1728`（超 native 仅 warning，非常规推荐）。
- **出图前先确认生效家族**：`comfy_list_workflows` 看 `image.text2image` / `image.image2image` 各档解析到的实现家族（或读设置页「图片档位」），再按家族选提示词 skill——两套规范不通用，别混写。
- **给视频用的卡按「实际喂的版本」判面积**：`fast` 只喂**单视图**（预算 0.40MP）、`balanced`/`quality` 喂**三视图**（预算 1.03MP），`match` 只缩不放。⇒ fast 用 qwen·flux quality 的单视图（0.79MP）够；balanced/quality 用三视图（qwen·flux quality 2.36MP）也够；**i2v 首帧**才需要 ≥1.03MP（qwen·flux quality 单视图 0.79MP 不够，H3 4.04 单视图 1.35MP 够）。详见 `story-short-generator` 的「卡片面积 ↔ 视频档位」。
- **按家族选提示词 skill**：家族是 `minimax-h3-image-*` ⇒ `h3-image-prompt-writing`（完整画面描述 / `<Picture N>` 编辑段落、无负向通道、比例不进 prompt）；家族是 `qwen-image-21-*` ⇒ `qwen-image-prompt-writing`（八步骨架 / `<imageN>` 属性解耦）。两者都带机械检查器 `scripts/check_prompt.mjs`。

## 参考图硬规则（i2i 同样遵守）

- **形态**：**视频链路**（`ref_nodes` 进视频生成）的形态风险与档位强相关——`fast` 档用 Pika 系实现（三视图亦可，需抽帧自检），`balanced` / `quality` 档可用多视图卡（角色卡按 STEP 0 只出一版，见 `story-short-generator` 的参考图契约）。**i2i 改绘本身不受该门禁约束**：喂**同形态的单张整图**即可（单视图卡就喂单视图，三视图卡就整张喂三视图）。**不要临时拼接多张图**——拼图会同时改变改绘目标与后续参考图形态。
- **图内零文字**：参考图上的角色名/标注/水印会被模型保留或转印；文字只写画布节点标题或资产库元数据。
- i2i 是「以图作图」：描述里写明哪些特征要保留（否则可能被改），要移除什么（否则可能被保留）。

## 与片型 skill 的边界

本 skill 只承担「手动生成图片」（文生图 / 参考图改绘），不产出简报/大纲/角色卡/镜头表，不做逐镜编排。需要完整短剧/动画/品牌片流程时，交给 `story-short-generator` 或 `brand-promo-video-generator`。
