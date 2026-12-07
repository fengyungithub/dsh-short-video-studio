# Minimax-h3_Singularity 项目评估（WarmBloodAban）

> 检索时间：2026-11-10 · 来源：HF model card 原文（`README.md`，9,188 B）+ 附带提示词规范（19,775 B）+ 仓库文件树 API
> 直链：https://huggingface.co/WarmBloodAban/Minimax-h3_Singularity · 许可：**apache-2.0**（卡片标注）· base：`MiniMaxAI/MiniMax-H3`
> 热度：**979 likes / 1,089,464 downloads**（本机镜像 API）· 最后更新 **2026-10-23**
> 关联研究：[`research/h3-style-lora/README.md`](h3-style-lora/README.md)（风格 LoRA 与多 LoRA 叠加）

---

## 0. 一句话

**它不是 LoRA，是一款把 H3 官方两套权重「融合 + 深度微调 + 3 天剪枝调优」得到的全量 checkpoint**，主打 HDR 清晰度、远景脸修复、高动态动作（武侠/打斗）、VFX 与运镜遵循；**官方推荐的加速 LoRA 恰好就是本项目 fast 档在用的 `minimax_h3_ref2v_turbo_4step_v0.1`**，所以「换 base 但保留加速件」这条路它是原作者自己验证过的用法。

---

## 1. 它是什么

| 项 | 内容（卡片原话要点） |
|---|---|
| 定位 | **comprehensive fine-tuned fusion model**：融合 `ref`、`fl`、`b25-49` 三类关键检查点后做长时间高步数微调 |
| 后处理 | 为避免训练引入的伪影，花 **3 天**做精确剪枝与权重优化（"clean, sharp, highly dynamic"） |
| 形态 | **全量 diffusion model**（`ref2va` 系），非 LoRA；按 `UNETLoader` 直接加载 |
| 能力面 | T2V / I2V / **Ref2V** / V2V 四种，全部在 ComfyUI 内跑 |
| 许可 | 卡片写 `apache-2.0`；注意它是 H3 的衍生权重，**上游 MiniMax-H3 Community License 的约束仍可能牵连**（商用前自行核） |

## 2. 文件矩阵（选哪个）

| 文件 | 体积 | 定位 |
|---|---|---|
| `..._ref2va_v2_bf16.safetensors` | **66.28 GB** | V2 满血 bf16（最高画质，磁盘/显存压力最大） |
| `..._ref2va_v2_int8.safetensors` | 34.00 GB | V2 非剪枝 int8 |
| `..._ref2va_v2_pruned_int8.safetensors` | **20.97 GB** | **V2 剪枝 int8 —— 与本项目现有 base 同规格，首选** |
| `..._ref2va_v1.3_int8.safetensors` | 34.00 GB | V1.3 非剪枝 int8 |
| `..._ref2va_Pruned_v1.3_int8.safetensors` | 20.97 GB | V1.3 剪枝 int8（想回退/对照时用） |
| `..._ref2va_v1.3_Pruned_w4a8.safetensors` | 11.77 GB | W4A8 低显存版（需对应量化加载路径，本项目未验证） |

> 附赠一份 [`MiniMax_H3_Singularity_Prompt_Writing_Specification_Enhanced_EN.md`](https://huggingface.co/WarmBloodAban/Minimax-h3_Singularity/blob/main/MiniMax_H3_Singularity_Prompt_Writing_Specification_Enhanced_EN.md)（357 行）——**与我们 `h3-prompt-writing` skill 使用的六段式同构**：`id="x..." / subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music`，并额外给了 `Action chain` 与 `Camera chain` 的展开公式。可直接当「我们的 skill 的官方级校验清单」。

## 3. 宣称改进（V1 打的底，V2 加的量）

| 维度 | 宣称 |
|---|---|
| 画质 | 用 HDR 数据集微调，提清晰度、**减少高速运动模糊** |
| 人脸 | **中远景脸修复**：减少面部畸变、模糊、结构塌陷（这条对短剧特写/中景最实用） |
| 质感 | 减少皮肤过度油光与不自然的高光反射，材质更自然 |
| 动态 | 提升运动流畅度与物理冲击，覆盖**剑斗、武术、近战**等复杂序列；V2 扩大动作覆盖面 |
| 特效 | 施法、粒子光晕、魔法战斗类 VFX 优化 |
| 表演 | 微表情与情绪层次更明显 |
| 运镜 | 对腰摇/俯仰/变焦/跟拍等指令响应更好 |
| 提示词 | V2 遵循度更强；**建议 prompt ≤ 5,000 字符**，避免重复与冲突指令 |
| 音频 | V2 **修复 audio reference conditioning**（音频参考可参与调节角色色调） |
| 风格 | V2 强化四类风格渲染：`photorealistic` / `East Asian realism` / `3D CG` / `cinematic CG`——**要求把风格关键词显式写进 prompt** |
| 保留 | 声称保留 H3 原生多模态能力、风格适应性与泛化 |

## 4. 与本项目的关系（重点）

### 4.1 好消息
1. **加速件官方钦定**：卡片「Recommended Acceleration LoRA = `minimax_h3_ref2v_turbo_4step_v0.1`」，正是本项目 `fast` 档在用的那一支 ⇒ 「换 Singularity 当 base + 保留 turbo」是原作者支持的组合，不需要重新博概率。
2. **规格对齐**：V2 剪枝 int8 = **20.97 GB**，与我们现有 `minimax_h3_ref2va_pruned_int8_convrot` 同一规格量级 ⇒ 换 base 只需改 `assets.unet` 一处，图结构不动。
3. **提示词同构**：它的官方规范就是我们已经在写的六段式；我们的 skill 不需要改，还能拿它的 `Action chain / Camera chain` 公式提升镜头描述。
4. **和「风格 LoRA」正交**：换 base 不阻碍挂风格 LoRA；它自带的是「真实感/电影感倾向」，正好与 `cinematic-live-action` 方向一致。

### 4.2 代价与风险
| # | 风险 | 说明 |
|---|---|---|
| R1 | **离开官方权重面** | 现有一切实测数字（fast 28 s/镜、balanced 166–177 s、PDD 184.7 s、Sol-Attn 1.27×…）都建立在官方 base 上；换 base 后**不可直接对比**，需要重跑基线 |
| R2 | **PDD 指纹守卫** | PDD 节点按 fl2va/ref2va 家族做 `partition_check`；Singularity 是 ref2va 系（应能过），但 PDD 权重是在**官方** base 上训的，换成融合 base 后加速是否仍成立 → **必须实测** |
| R3 | **量化基座** | 它是 `int8`（名字里没有 `convrot`），我们的链路与 LoRA 生态围绕 `int8_convrot` 建立；混用量化格式有静默劣化风险（见风格 LoRA 报告的 §4.3 归零诊断） |
| R4 | **风格叠加过饱和** | 它本身已强化 `photorealistic / cinematic CG`，再叠电影感 LoRA 容易过曝/塑料感反噬 → 先单独用它，需要时风格 LoRA 从 0.4 起 |
| R5 | **磁盘与显存** | 首选 20.97 GB；bf16 版 66.28 GB。base 已占 ~19.5 GB 常驻，切换需 `/free` 且影响并发 |
| R6 | **许可牵连** | 卡片写 apache-2.0，但作为 H3 衍生物，上游社区许可（含地域/商用条款）可能仍适用 |
| R7 | **不可与「合并 checkpoint」混为一谈** | 生态里另有 `Singularity-TURBO`（把 turbo 烘进权重）、`PRISM`（Singularity × 10Eros）、TenStrip 的 **Singularity LoRA 提取版**（作者注明 ≤0.5、高 strength 会漂）。这些是不同产物，别混装 |

### 4.3 建议
**作为「一条可选实现（新增清单）」接入，不替换默认 base**：

```jsonc
// 新清单：minimax-h3-ref2v-ctx-quality-singularity.json（从 quality 模板复制）
"assets": { "unet": { "default": "Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors",
                      "env": "DSH_SVS_H3_MODEL_SINGULARITY", "label": "Singularity V2 剪枝 int8" } }
"priority": -90   // 必须 < 0：否则可能被「该档候选首个」隐式选中
```
先只做 `quality` 一档（它走的正是 20 步纯 base 路径，最能体现画质收益）；`fast/balanced` 是否也换，取决于 R2/R3 的实测。

**验证清单（同 seed 对照官方 base）**
1. 中远景人脸：抽 3 帧比结构完整度；
2. 高动态（跑/打）：看拖影、拉丝、肢体形变；
3. 运镜遵循：同 prompt 写"缓慢推近 + 轻微手持"，比镜头是否照做；
4. 音频：对白可辨、噪声地板不升（AV 联生，换 base 会改音轨行为）；
5. 加速件：`fast` 档 + turbo 4step 是否仍正常（这是它官方支持的组合，但要在我们的量化/list 结构里验一次）；
6. 成本：单镜墙钟 + 峰值显存，与官方 base 的对应档位比。

## 5. 生态外延（顺带记录，便于以后选型）

| 产物 | 是什么 | 注意 |
|---|---|---|
| `TenStrip/Minimax-h3_Singularity-Lora` | 从 Singularity 提取的 **LoRA 版**（625 MB–1.19 GB） | 作者标 **≤0.5**、高 strength 会漂；"非官方提取" |
| `RunningHubAI/rh-minimax-h3-singularity-v2-lora-avg-rank-351-bf16` | V2 风格 LoRA（avg rank 351，3.07 GB） | 想「要 Singularity 的味道但不想换 base」时用 |
| `ms13d/Minimax-h3-Singularity-TURBO` | 把 turbo LoRA **静态烘进** Singularity 并重量化 | 烘入后**不能再叠 turbo**；与我们的「保留加速 LoRA」路线相反 |
| `PRISM`（OliviaRossi） | Singularity × 10Eros-Max 融合 | NSFW 取向，与本项目无关 |
| `Justlora/...Subtitle-Control-LoRA` | 去/H3 内嵌字幕的 LoRA | 卡片写**只支持 hybrid 底座（如 Singularity）**，非原版 FL2VA → 若我们用 Singularity 才可能用到它 |

## 6. 未核实项（诚实清单）

1. 卡片**没有给任何基准数字**（无 VBench/同 seed 对照），所有改进都是作者自述。
2. "3 天剪枝与权重优化"没有技术细节（剪了什么、按什么指标）。
3. 未说明 V2 int8（34 GB）与 V2 pruned int8（20.97 GB）的**画质差多少**——13 GB 的差值是"剪枝"还是"量化格式"差别，卡片没说清。
4. 未说明它与 `int8_convrot` / `w4a8` 各自需要哪条加载路径（我们的 ComfyUI 0.44.0 是否原生认 `convrot` 外的 int8 布局，需实测）。
5. 商用条款：apache-2.0 与 H3 Community License 的**叠加效力**未核。

---

## 7. 实测更新（2026-11-10，已跑完）

> 完整报告：[`singularity-h3-ab.md`](singularity-h3-ab.md)。4 臂 × 2 seed，同 prompt / 同参考图 / 同配方，只改 `assets.unet`。

| 结论 | 结果 |
|---|---|
| 只改 `assets.unet` 就能换 base | ✅ 成立 |
| 与官方推荐的 `ref2v_turbo_4step_v0.1` 兼容 | ✅ 成立（4 步档 208 modules patched，正常出片） |
| 显存/耗时代价 | ✅ 无（两者同样 19,995 MB staged；quality 425 vs 435 s、fast 36.4 vs 34.3 s） |
| 「HDR 清晰度 / 远景脸修复」 | ❌ **未证实** —— 高频能量低 23–34%（含噪/去噪两口径一致），视觉更软 |
| 「动态运动增强」 | ❌ **未证实** —— 运动量低 15–41%，「走近三步」被弱化为站定 |
| 「去油光、更自然」 | 🟡 部分成立：高光不外溢、皮肤不油；代价是整体更暗、暗部更压死 |
| 音频 | ⚠️ 环境音**低约 6 dB**（−32.5 vs −26.6 dB），对白相对平衡会变 |

**归因限制**：官方 base 是 `int8_convrot`（旋转量化基），Singularity 是 `int8`（tensorwise），**「更软」可能是量化格式差异而非模型设计**；分离需 bf16 臂（66 GB），本次未做。另外本次 prompt 是静态行走，未压到它宣称最强的打斗/特效场景。

⇒ 结论修正：**不建议作为默认 base**；作为「动作/特效题材」的可选 quality 实现（新增清单，`priority < 0`），并在下一轮用打斗 prompt + bf16 臂复测。
