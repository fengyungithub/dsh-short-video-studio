---
name: image-generate
description: 把「提示词 + 尺寸/档位/张数 + 可选单张参考图」生成为一张或数张图片，支持文生图（t2i）与参考图生图（i2i 改绘）。适用于「输入框手动生成」这条轻量链路：用户在输入框用 `/image-generate` 斜杠命令加载本 skill、在工具条选参数、写 prompt，发送后由本 skill 解析命令行参数并调度图片生成工具出图并落画布。不适用于完整片型流程（简报/大纲/镜头表/分镜/逐镜交付），那些请用 story-short-generator 或 brand-promo-video-generator。
whenToUse: |
  用户消息以 `/image-generate` 斜杠命令开头（内联 `type/tier/size/count/refs` 参数 + 空行后的 prompt 正文），或用户要求「用输入框手动生成一张图片 / 文生图 / 参考图生图」时使用。档位由注册表决定（一个能力多档，具体见 `comfy_list_workflows`；旧参数 `mode=` 为兼容别名）。
---

# 图片生成（image-generate）

最简单的图片生成流程：解析任务消息里的字段，调用 ComfyUI 图片工具出图，产物落画布并回报结果。支持**文生图（t2i）**与**参考图生图（i2i，FLUX.2 ReferenceLatent 改绘）**。

## 工具映射（本插件工具，已注册）

| 用途 | 用这个工具 |
|---|---|
| 文生图（无参考，FLUX） | `comfy_generate_image`（= capability `image.text2image` 的别名） |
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
/image-generate type=t2i ratio=16:9 size=1344x768 count=2

一只戴草帽的橘猫坐在海边礁石上，黄昏逆光，电影感胶片色调
```

i2i 参考图生图（参考图必须是当前会话画布的图片节点 id）：

```
/image-generate type=i2i tier=quality count=1 refs=c71ee706-7256-4258-9215-4f3e69e31ffe

Keep the flying pig exactly as it is, only change the sky from daytime blue to a warm golden sunset
```

| 字段 | 含义 | 示例 |
|---|---|---|
| prompt（空行后的正文） | 画面描述（t2i）或「保留什么、改什么」的改动描述（i2i） | 一只戴草帽的橘猫… |
| `type` | `t2i`（文生图）或 `i2i`（参考图生图） | t2i |
| `tier` | **仅 i2i**：`quality`（成片）/ `fast`（调试）。注意图片能力目前是**未分档清单**（清单未声明 `tier`），见下「图片档位口径」 | quality |
| `ratio` | 画面比例（仅 t2i） | 16:9 |
| `size` | 显式宽×高，已 snap32、`x` 分隔（仅 t2i） | 1344x768 |
| `count` | 生成张数（1–4） | 2 |
| `refs` | 画布节点 id（i2i，单个，作 `ref_nodes`） | c71ee706-… |

**图片档位口径（与视频同一套）**：图片能力已并入统一档位体系（fast / balanced / quality，一档一清单）：

- **t2i（`image.text2image`）**：`comfy_generate_image(..., tier=档位)`。档位决定**长边**（fast 1024 / balanced 1344 / quality 2048，缺省 quality）；实际尺寸 = **画布 aspectRatio × 该档长边**（snap32），显式 `width/height` 可覆盖，**只传一边时另一边按画布比例推导**。**抽卡迭代用 fast/balanced，定稿才用 quality**（quality 单张成本显著更高）。
- **i2i（`image.image2image`）**：`comfy_render(capability='image.image2image', tier=档位, ...)`。档位决定**参考图重采样预算**（fast 768 / balanced 1056 / quality 2048，可出 2K 改绘）；**输出尺寸跟随参考图**，不传 width/height（传了会收到「该参数未生效」的警告）。
- 请求该能力没有的档会**显式报错并列出可用档位**（与视频一致，不静默换档）。**实现由配置决定**，技能不指定工作流 id。

## 流程

1. **解析字段**：从任务消息读出参数头各字段与空行后的 prompt 正文。缺字段用默认值（类型 t2i、比例 16:9、张数 1）；无 prompt 则回报缺什么，不瞎猜。
2. **校验前置**：`canvas_get_node` / `canvas_list_nodes` 核对参考节点存在且为图片节点（i2i 必须有**恰好 1 个** `refs`；多个或缺失都回报「请上传/提供一张参考图节点 id」，不拿其它节点顶替）。参考图硬规则见下。
3. **分辨率**：
   - t2i：传消息里的 `尺寸`（`width`/`height`）时以它为准（snap32）；没带就交给档位推导（画布比例 × 该档长边）。
   - i2i：**尺寸跟随参考图**（按档位预算等比缩放），不传 width/height。
4. **调用生成**（按类型二选一）：
   - t2i：`comfy_generate_image(prompt, tier=档位, width=…, height=…, count=张数, title='手动 t2i · 比例', group='手动生成')`。
   - i2i：`comfy_render(capability='image.image2image', tier=档位, prompt=改动描述, ref_nodes=[参考节点 id], count=张数, title='手动 i2i · 档位 · 参考改绘', group='手动生成')`。档位取消息 `tier` 字段（缺省 quality）；调试/挑构图用 `fast`（768 预算、20 步），定稿用 `quality`（2048 预算）。
5. **回报结果**：工具已把产物写回画布；回复里给出图片节点标题、媒体相对路径与「画布」tab 入口，一句话说明用了哪个能力与档位。工具返回若带 `warnings`（如某参数未生效、交付尺寸与推导值不同）**必须如实说明**，不要复述一个没生效的档位或尺寸。
6. **失败不盲重试**：失败先简化改动描述 / 换档位（fast↔quality）/ 换参考图再重试；同一请求不要原样重复提交。

## 提示词建议

- t2i：中文描述亦可，英文长描述通常更稳；包含主体、动作、环境光、镜头/画幅、风格材质关键词。
- i2i：英文描述通常更稳，格式「Keep/保留 X exactly as it is, only 改动 Y…」。明确「保留什么、改什么、别加什么（no extra characters / no text）」，避免模型添加新角色或文字。
- 多张（count>1）用于挑图：prompt 不变，种子由工作流内部随机。
- 画布/资产库已有角色卡、场景卡想照着出图时：选 i2i 路径，参考图用资产 id 或画布节点 id，**单张整图传入**——三视图卡就喂那张三视图卡本身，不要再另拼一张。
- **手动建角色卡走「先三视图、再裁正面」**：先出三视图横排（16:9，`card_variant=three`），再 `image_crop(image_node=<三视图节点>, panel=0, panels=3, card_variant=single, paired_node_id=<三视图节点>)` 裁正面格当单视图——**裁切不重绘，两版同源像素、身份按构造一致**。尺寸：三视图 `fast` 1024×576 / `balanced` 1344×768 / `quality` 2048×1152；单视图 = 正面格 341×576 / 448×768 / 682×1152。后续视频引用版本由 STEP 0 用户选择（`fast` 只能单视图；后者可选单视图或三视图，见 `story-short-generator` 的参考图契约）。别再按旧 2:3 尺寸单独生成单视图。
- **出图前先确认生效家族**：`comfy_list_workflows` 看 `image.text2image` / `image.image2image` 各档解析到的实现家族（或读设置页「图片档位」），再按家族选提示词 skill——两套规范不通用，别混写。
- **按家族选提示词 skill**：家族是 `minimax-h3-image-*` ⇒ `h3-image-prompt-writing`（完整画面描述 / `<Picture N>` 编辑段落、无负向通道、比例不进 prompt）；家族是 `qwen-image-21-*` ⇒ `qwen-image-prompt-writing`（八步骨架 / `<imageN>` 属性解耦）。两者都带机械检查器 `scripts/check_prompt.mjs`。

## 参考图硬规则（i2i 同样遵守）

- **形态**：**视频链路**（`ref_nodes` 进视频生成）的形态风险与档位强相关——`fast` 档只传单视图，`balanced` / `quality` 档可用多视图卡（角色卡先出三视图、再裁正面格当单视图，见 `story-short-generator` 的参考图契约）。**i2i 改绘本身不受该门禁约束**：喂**同形态的单张整图**即可（单视图卡就喂单视图，三视图卡就整张喂三视图）。**不要临时拼接多张图**——拼图会同时改变改绘目标与后续参考图形态。
- **图内零文字**：参考图上的角色名/标注/水印会被模型保留或转印；文字只写画布节点标题或资产库元数据。
- i2i 是「以图作图」：描述里写明哪些特征要保留（否则可能被改），要移除什么（否则可能被保留）。

## 与片型 skill 的边界

本 skill 只承担「手动生成图片」（文生图 / 参考图改绘），不产出简报/大纲/角色卡/镜头表，不做逐镜编排。需要完整短剧/动画/品牌片流程时，交给 `story-short-generator` 或 `brand-promo-video-generator`。
