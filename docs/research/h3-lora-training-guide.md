# 训自己的 MiniMax-H3 LoRA：可执行路线（2026-11）

> 适用对象：本项目（`ref2va_pruned_int8_convrot` base / shift 12·3 / BasicGuider 无 CFG / 4·8·20 步三档）。
> 依据：SimpleTuner 官方 H3 文档、Fizgig v4.2.0 的 H3 块图（实测）、AI-Toolkit、DiffSynth-Studio、社区 LoRA 卡片的真实配方。
> 关联：[`h3-style-lora/README.md`](h3-style-lora/README.md)（风格 LoRA 生态 + 多 LoRA 叠加）、[`singularity-h3-ab.md`](singularity-h3-ab.md)（换 base 的实测）。

---

## 0. 先看这 5 条（决定成败的不是工具，是这五件事）

| # | 事实 | 后果 |
|---|---|---|
| 1 | **训练 base 必须与你推理用的量化格式一致**。SimpleTuner 的官方 H3 示例 flavour 就是 `convrot-int8` | 用 convrot-int8 训、在 `pruned_int8_convrot` 上跑 —— 我们天然对齐；用 bf16 训再挂到 int8 上会「不报错地变糊」（见风格 LoRA 报告 §4.3） |
| 2 | **H3 是 CFG 蒸馏模型，训练会把蒸馏行为训跑** | SimpleTuner 提供 `h3_drift`（冻结 base 参考 pass + 惩罚偏离），社区示例默认开启；关掉它 → 你的 LoRA 在 CFG=1 推理链上会「漂」 |
| 3 | **块选择决定你训的是「像」还是「味」**（Fizgig 实测块图） | 风格：`0-3, 6-47`；身份/长相/声音：`20-49`；声音：核心 `38-48`；**0-19 是脆弱共享机械，训身份时别碰** |
| 4 | **shift 必须 12/3**（视频/音频两套） | 与我们的推理完全一致；SimpleTuner 官方也强制 video 12 / audio 3（并明确纠正了其全局默认 3.0） |
| 5 | **「能加载」≠「参考条件参与过训练」** | 想提升 ref2v 一致性要**真 Ref2VA 训练**（参考图/视频进 dataset，DiffSynth 路线）；市面上多数「ref2v LoRA」其实只训了 FL2VA，推理时能挂但没吃过参考条件 |

---

## 1. 先决定训什么（四类目标，数据量与收益完全不同）

| 目标 | 训哪些块 | 数据量（社区实证） | 时长/步数 | 对本项目的价值 |
|---|---|---|---|---|
| **① 风格（Style）** | `0-3, 6-47` | **150–300 条** 1–3 s 片段或静帧（hoodtronik：150 张 Krea2 图，主体各不相同、50% 人物、每条 caption 都带电影镜头词汇） | rank 8–16，50 epochs / 2000 步 | ⭐ **最高**：7 套内置风格里 **水墨 / 半调美漫 / 国风仙侠 3 套没有社区权重**，自己训才能补上 |
| **② 角色（Character/Likeness）** | `20-49`（0–19 别碰或极低 LR） | **30–80 条**同一人多角度/多机位片段 | rank 32–64，3000 步 | 中：与现有「三视图角色卡」机制重叠，但在**远景脸/长片一致性**上更强（角色卡是推理期锁，LoRA 是权重锁） |
| **③ 运动/运镜（Motion/Camera）** | 全块（`0-49`）常规 LR | 100–300 条带明确动作/运镜的片段 | rank 16，2000–3000 步 | 中高：打斗、手持、推轨；社区已有（wushu / yunjing / spatial-physics），可先买现成的 |
| **④ 音色/声音（Voice）** | 核心 `38-48`，宽松 `34-49` | 说话片段（需 A/V 对齐） | rank 16–32 | 低（先用 `audio_ref_nodes` 声线参考更划算） |

**建议顺序**：① 一支风格（水墨或国风仙侠）→ 验证整条流水线 → 再决定要不要做角色 LoRA。

---

## 2. 工具链选型

| 工具 | H3 支持度 | 与我们的匹配点 | 短板 |
|---|---|---|---|
| **SimpleTuner**（推荐） | ✅ 官方 H3 页 + VRAM preset **24/32/48/80G** + `h3_drift` + 联合 AV 训练 + CP(Ulysses) | `model_flavour: convrot-int8` **正好是我们的 base 格式**；shift 12/3 官方强制；`musubi_blocks_to_swap` 省显存 | 不声称支持真 Ref2VA（只 FL2VA/视频/联合 AV） |
| **Fizgig v4.2.0** | ✅ 专为「训 H3 LoRA」的工作台：Style 预设、50 块滑杆、Profiler、rank 压缩（SVD）、LoRA Royale 进化选块 | **块图是实测的**；hoodtronik 那套「rank 8 / lr 2e-4 / blocks 0-3,6-47 / 50 epochs」就是它的 Style 预设 | 桌面工作台形态，批处理/自动化不如 CLI |
| **AI-Toolkit**（ostris） | ✅ 走 `minimax_h3_training_adapter`；消费级卡友好（量化、layer offload、磁盘缓存） | 生态大、配置简单；社区多数 H3 风格 LoRA 用它（Jojocodex rank16/512px/90 帧、akhaliq rank16/2000 步） | **拒绝独立参考音频/音频 sidecar**；真 Ref2VA 弱 |
| **DiffSynth-Studio** | ✅ **真 Ref2VA** 路线（NF4/pruned、四类参考映射、DeCFG preset adapter） | 唯一能「让参考条件真的进训练」的路线 → 想强化 ref2v 一致性选它 | 依赖更重、上游主要暴露联合 AV loss |
| **h3-multimodal-lora-training**（社区工程层） | ✅ 包住上面三家，做「十步证据链」：权利台账 → 数据契约 → 审计 → 实验锁 → smoke → 选 checkpoint → 推理验证 | **与本项目「证据优先」的文化一致**，可当 SOP 模板 | 只是外壳，不替代训练器 |

---

## 3. 硬约束（每条都能单独毁掉一支 LoRA）

1. **shift**：video `12.0` / audio `3.0`（SimpleTuner 显式纠正其全局默认 3.0 的坑）。
2. **CFG 蒸馏**：验证用 `validation_guidance: 1.0`、`validation_disable_unconditional: true`；开 `h3_drift`（`loss_weight 0.5 / sft 1.0 / video 1.0 / audio 1.0`）。LoRA 学不到概念 → 降 `loss_weight`；验证开始丢蒸馏行为 → 升。
3. **帧率/音频**：视频固定 **24 fps**；音频 **32 kHz 立体声**；帧数与尺寸要按 H3 网格（我们的推理是 `17k+5` 帧、32 对齐），训练侧的 bucket 要与推理侧**同一网格**。
4. **VAE tiling 必须开**（SimpleTuner 强制 256 tile / 64 overlap）——不开会出现严重偏色与半调伪影。
5. **量化格式一致**：训 `convrot-int8` → 推理 `pruned_int8_convrot`；训 bf16 → 推理必须 bf16/fp8。
6. **数学约定**（社区文档）：`x_sigma=(1-sigma)*x0+sigma*noise`、模型输入 `t=1-sigma`、目标 `x0-noise`；视频与音频用**同一 base 噪声水平**映射到各自 schedule，别各采各的 timestep。
7. **pruned 与 AdaLN**：`pruned` base 只有 8 维 `adaln_t_table` + 逐块投影。在**满血** base 上训出带 2688 维 AdaLN 的 LoRA，挂到 pruned 上要「bake 成 complete pruned LoRA」（ComfyUI-MiniMaxH3 加载器会要求）；社区卡片的 `no-adaln` 命名就是这件事。
8. **不要复用加速 LoRA 的配方**：turbo/DMD 的 rank、shift、loss 是另一套目标 —— 拿它的超参训风格 LoRA 会得到一支「画质变钝的加速件」。

---

## 4. 数据准备 SOP（风格 LoRA，以「水墨」为例）

1. **来源**：三类混合最好 —— ① 自己的 H3/图片模型产出（见 §8 自举法）② 授权素材（水墨动画、宣纸质感实拍）③ 公开数据集筛子集。**记录 rights_id**，商用项目必须能追溯。
2. **切分**：1–3 s 一段（H3 原生 22 帧节奏 + 我们推理 124 帧都在这个区间）；24 fps；分辨率按 bucket（480p / 704p / 768p），**32 对齐**。
3. **去重与防泄漏**：按来源/主体切分 train/val，**不要按相邻帧切**（同一镜头相邻帧进两侧 = val 失效）。
4. **多样性**：主体全部不同（hoodtronik：150 张里"every subject unique"）、**约 50% 人物**（否则脸上会塌）、场景/光比/构图都要变；风格 LoRA 别喂同一角色。
5. **Caption**：用 H3 六段式（`subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music`），长度≤5,000 字符；**风格词放显式位置**（Singularity 与 TuTu 的卡片都强调这一点）；描述"看到/听到的变化 + 时间结构"，不要写"高质量、8k、杰作"这类口号。
6. **触发词**：短、独特、与语义无关（`sumi_ink_v1`）；正式版可以取消触发词（TuTu 的「电影感 V1.0」就是），但**取消前必须验证无触发词也能稳定复现**。
7. **审计**：A/V 偏移、削波、静音、帧网格、尺寸、时长逐条过（社区工程层把这步做成了硬门）。

---

## 5. 三套可直接抄的配方模板

### 模板 A · 风格（首选）
```jsonc
{
  "model_family": "minimaxh3", "model_flavour": "convrot-int8", "model_type": "lora",
  "mixed_precision": "bf16", "base_model_precision": "no_change",
  "flow_schedule_shift": 12.0, "audio_flow_schedule_shift": 3.0,
  "distillation_method": "h3_drift",                       // 保 CFG 蒸馏行为
  "distillation_config": { "h3_drift": { "loss_weight": 0.5, "sft_loss_weight": 1.0,
                                         "balance": "token", "video_weight": 1.0, "audio_weight": 1.0 } },
  "minimax_h3_target_mode": "video",                       // 纯视觉风格：跳过音频 VAE
  "lora_rank": 16, "lora_alpha": 16,                       // 社区实证 8–16 足够；hoodtronik 用 8
  "learning_rate": 2e-4, "optimizer": "adamw", "lr_scheduler": "constant", "lr_warmup_steps": 0,
  "train_batch_size": 1, "gradient_accumulation_steps": 4,
  "resolution": "704", "validation_guidance": 1.0, "validation_disable_unconditional": true,
  "num_train_epochs": 20, "checkpointing_steps": 250,
  "target_blocks": "0-3,6-47"                              // Fizgig 实测风格块；跳过 4-5 与 48-49
}
```

### 模板 B · 角色/长相
```jsonc
{ "lora_rank": 32, "lora_alpha": 32, "target_blocks": "20-49",
  "learning_rate": 1e-4, "num_train_epochs": 25,
  "minimax_h3_target_mode": "av",          // 声音跟着人脸一起进；不要就设 video
  "note": "0-19 是脆弱共享机械，不碰或 ≤2e-5；数据 30–80 条同人多机位" }
```

### 模板 C · 运动/运镜
```jsonc
{ "lora_rank": 16, "lora_alpha": 16, "target_blocks": "0-49",
  "learning_rate": 1e-4, "num_train_epochs": 15,
  "minimax_h3_target_mode": "video",
  "note": "数据必须有清晰的动作链/运镜语言；caption 写 action chain + camera chain" }
```

> 参照真实社区值：`rank 16 / 512 px / 90 帧 @24fps`（ai-toolkit，Jojocodex）；`rank 16 / 2000 步 / 每 250 存检查点`（akhaliq）；`rank 16 / α16 / 3000 步 / 除 adaln_proj 外 208 模块`（360 Orbit）；`rank 8 / lr 2e-4 / blocks 0-3,6-47 / 50 epochs`（hoodtronik，即 Fizgig Style 预设）；`2700 条 1–3 s 片段 / rank 16 / **不训音频**`（Cinematic Fantasy）。

---

## 6. 训练后处理（比训练本身更容易翻车）

1. **选 checkpoint 不是选最后一个**：社区共识「后期检查点常常退化」。按 **base 保留度 + 伪影底线 + 风格强度** 打分，早停。
2. **强度曲线**：0.4 / 0.6 / 0.8 / 1.0 各跑一镜；风格被加速件稀释 → 往上抬（社区有 1.2–1.7 的案例）；结构/脸崩 → 往下压（~0.5）。
3. **归零诊断（必做）**：`LoRA strength = 0` 与「不挂 LoRA」同 seed 对照 —— 若 0 强度就已变糊，说明量化→合并往返有问题，别指望调强度救。
4. **压缩与修块**：Fizgig 的 **Extract（SVD rank 压缩）** 与 **Repair Studio（50 块滑杆）** 可在不重训的前提下修过曝/过强/块失衡。
5. **bake（仅当要固定乘）**：`pruned` 场景下带 AdaLN 分量的 LoRA 需要先 bake 才能挂；但注意 —— 加速件**不能** bake（社区明确「keep the turbo LoRA live, do not fuse」，fuse 会丢约 1/3 的 AdaLN 调制）。

---

## 7. 上线验收（接进本项目门的顺序）

1. **结构验证**：把 `modes.<tier>.loras` 里加一条（或用将来的 `job.extraLoras`），确认编译图多一个 `LoraLoaderModelOnly`、加速件仍在链上、PDD 清单**不静默丢弃**（见风格 LoRA 报告 §3.2）。
2. **单镜 A/B**：同 seed / prompt / 参考图，`0 / 0.5 / 0.7` 三档 × `quality`，指标按项目口径（墙钟、显存、`sharp`、`motion`、音轨 RMS、字幕可读性）。
3. **链内一致性**：链式续接的一条链**必须同风格**（引擎不校验 LoRA 一致性，接缝会跳变）。
4. **交付链**：`upscale / fps48 / concat` 保风格；**`regen2k` 会洗掉**（`runRegenerate` 不带 loras）。
5. **许可**：H3 base 受 MiniMax-H3 Community License；自训 LoRA 的授权取决于**你的训练数据**，比权重许可更容易踩雷。

---

## 8. 本机可行性（2× A800 80GB）

| 项 | 现状与建议 |
|---|---|
| GPU | GPU0 = ComfyUI（常驻 ~80 GB，动态加载）；GPU1 = sglang（78.5 GB）→ **训练必须排期**，不能与推理同时跑 |
| 显存档 | 训 H3 LoRA **至少预留 80 GB 单卡**（SimpleTuner 有 24/32/48/80G preset；24G 走 RamTorch + `musubi_blocks_to_swap`，但吞吐会塌） |
| 磁盘 | `/data` 余 9.9 TB；bf16 base 66 GB、convrot-int8 21 GB、数据 + cache 另算 |
| 软件 | nvcc/CUDA Toolkit 在容器里没装（历史记录：Sage 编译不了）→ 训练环境建议**独立容器/venv**，别和 ComfyUI 容器抢 |
| 时间预算 | 社区**没有公开的 H3 LoRA 吞吐数字**。**不要信任何"s/step"估算**：先跑 **50–300 步 smoke**，记录 s/step、GPU/RAM 峰值、NaN/OOM，再外推总时长 |

### 自举法（省钱且效果稳的路子）

hoodtronik 的实际做法值得抄：**用别的模型先生成数据集，再用 H3 训** —— 他生成 150 张 Krea2 图片（主体全不同、每条 caption 带电影镜头词汇）去训 H3 风格 LoRA。
映射到本项目：用已有的 **Qwen-Image 2.1 / FLUX 2** 出 150–300 张目标风格静帧（我们有完整的 `comfy_generate_image` 链路），筛掉差的 → 训 H3 风格 LoRA → 得到「不依赖提示词就能稳定出该风格」的视频权重。对缺权重的 **水墨 / 半调美漫 / 国风仙侠** 三套特别合适。

---

## 9. 本项目建议路线（三步）

1. **先训一支风格 LoRA**（水墨或国风仙侠，`0-3,6-47`、rank 16、lr 2e-4、h3_drift 开、video-only）→ 用 150 张自举静帧起步，看 20 epochs 内的检查点曲线。
2. **把它接进「风格 = 第三条通道」**：项目级 `settings.style` → `styleLoras` 映射 → `job.extraLoras`（与风格 Lora 研究里的 C-lite+B2 同一个落点），这样训出来的权重能被 7 套风格体系直接调用。
3. **角色 LoRA 按需**：只有当「三视图角色卡 + 参考图」在远景/长片一致性上不够时再训；块用 `20-49`，别碰 `0-19`。

## 10. 常见翻车清单

| 现象 | 根因 |
|---|---|
| LoRA 能加载但画面「糊/融脸」 | 训练/推理**量化格式不一致**（bf16 训 → int8 跑），或 pruned/full 错配 |
| LoRA 很弱 | rank 太低 + 块选错（例如给风格只训 48-49）；或 lr 用了 1e-4 太保守（Fizgig 实测风格要 2e-4） |
| 过曝/塑料感反噬 | strength 太高；或同时挂了另一支「写实/电影感」权重 |
| 音轨变差/破音 | 训了 AV 但数据里 A/V 不同步；或推理侧 audio shift 没跟 video 分开 |
| 长镜头断/自动切镜 | 训练数据里没有长镜；H3 的这个毛病要么用长镜数据训，要么靠 prompt + 运镜 LoRA |
| 挂上后加速档变糊 | 风格 LoRA 与 4 步蒸馏轨迹冲突 —— 限定只在 quality（20 步）档用 |
