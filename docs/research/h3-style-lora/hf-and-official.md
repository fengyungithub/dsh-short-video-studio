# MiniMax-H3 风格类 LoRA 盘点（HF Hub + 官方/聚合仓库侧）

- 抓取日期：**2026-11-10**（全部 URL 的抓取日期同此）
- 范围：Hugging Face 与官方/作者仓库侧的 **风格 / 美学 / 质量 / 运动 / 相机** 类 H3 LoRA，以及「非风格但也非加速」的增强/转换件（因为多 LoRA 叠加同样会撞上它们）
- 不在范围：加速（turbo / PDD / DMAD / SMD / PTD / Pika Flex / HyperFlow / TaoMate）本身——只在「能否叠加」这一列里作为被叠对象出现

## 0. 抓取口径（先看这段，后面所有「未公开」都以它为准）

1. **本机无法直连 huggingface.co**（`curl https://huggingface.co/api/models` 20 s 超时、000），因此通过 **hf-mirror.com**（HF 镜像，同一套 `/api/models` 与 `/resolve/main/README.md`）读取 API 与 model card；文中「直链」一律写**上游 huggingface.co 地址**，便于直接打开。
2. 体积取自镜像 API 的 `siblings[].size`（字节 ÷ 10⁶，四舍五入到 0.1 MB），**是单文件体积**；仓库总大小另注。聚合清单里常见的「148 MB / 155 MB」是同一文件在不同四舍五入下的写法。
3. 基座变体判定优先级：model card 正文 > card 的 `base_model` / 文件名 > 仓库名。**卡片没写就写「未公开」**，只有一个例外：仓库名/文件名本身逐字写了 `fl2va` / `ref2va`（如 `Minimax-H3-ref2v_Anime_2_Realism`），此时标注「按仓库名判定」。
4. 「可叠加速 LoRA」一列**只收原话**。卡片没提 → 「未提及」；提了但只是「4–6 步能出片」这类使用示范 → 标注「使用示范，非兼容声明」，不升格为兼容证据。
5. 「pruned 专版」= 仓库里存在文件名或卡片明确标注 pruned 的权重；只说明「训练于 pruned 底座」而没单发 pruned 权重的，写「无（训练于 pruned 底座）」。

---

## 1. 一句话结论

HF 侧 H3 风格/美学 LoRA 数量很大（本文逐条记录 **41 条风格/运动/相机 LoRA**（表 2 + 表 3）**与 12 条增强/转换件**（表 4），另有若干百条级合集仓库），但**只有 9 条**给出了「可与加速 LoRA 共存/叠加」的可引原话（其中 **5 条直接点名 turbo、1 条要求 turbo 必须保持 live**），且**没有任何一条是在「本项目底座 pruned_int8_convrot + 4step/8step turbo 或 PDD」这个具体组合下给配方的**；更关键的是，多张卡片反过来指出「**int8_convrot 底座本身**才是最容易翻车的一环」——所以「能不能叠」不是主要风险，「叠在哪个量化底座上」才是。

---

## 2. 主表 · 风格 / 美学 / 质量类（按可生产性排序）

排序依据（依次比较）：① 有原话级别的叠加证据；② 有完整可复现的采样配方（步数/cfg/shift/sampler/strength）而非只给触发词；③ 卡片明确覆盖 pruned / int8 底座；④ 有 model card 且有已发布检查点。

### A 级：有原话叠加证据 + 配方可复现

| 名称 | 作者 | 直链 | 体积 | 许可 | 基座变体 | 推荐配方（原文） | 可叠加速 LoRA（原话） | pruned 专版 |
|---|---|---|---|---|---|---|---|---|
| **vh5tape（VHS 80s）** | KennethFal | https://huggingface.co/KennethFal/vh5tape-vhs-lora-minimax-h3 | 131.2 MB ×2（`vh5tape.safetensors`、`vh5tape-comfyui.safetensors`） | other（MiniMax H3 Community License） | **FL2VA** | BasicGuider（**不是** CFGGuider，H3 是 CFG 蒸馏）、`res_multistep`+`simple`、**≈20 步**、**shift video 12 / audio 3**、strength **1.0**（可用 0.7–1.2）、480P / 4:3 最对味 | **有**：「**Stacking with a turbo LoRA:** drop this one to **0.4–0.6** — the two perturbations add, and 4-step turbo has little headroom. (The `turbo_mode` checkbox occupies its own LoRA slot; add a second `LoraLoaderModelOnly` for this one.)」 | 无 —— 且**明确禁止** int8_convrot：见下方警示 |
| **Spatial Physics** | Jojocodex | https://huggingface.co/Jojocodex/minimax-h3-spatial-physics-lora | 155.1 MB（2 文件：`..._clean_3000_pruned` / `..._v2_1000_pruned`） | apache-2.0 | 未公开（卡片只写 pruned 底座） | LoraLoader，strength **0.8–1.0**；训练：ai-toolkit、rank 16、512 px、90 帧@24fps | **有**：「与 MiniMax-H3 Turbo 加速 LoRA 兼容，可叠加使用。」（原文中文） | **有**（两个文件均 `_pruned`） |
| **Looping Sketch Anime** | Inner-Reflections | https://huggingface.co/Inner-Reflections/MiniMax-H3-Looping-Sketch-Anime | 596.4 MB | 未声明 | 未公开（`base_model` 列 MiniMaxAI + Comfy-Org，未指变体） | LoRA strength **0.75–1.25**；固定风格 prompt（手绘描边 + 平涂 + 白描边） | **有**：「Lora Strength between 0.75 and 1.25 for most applications, **if using with a turbo LORA you might want to increase strength further**.」 | 无 |
| **Facial Realism CloseUp** | prithivMLmods | https://huggingface.co/prithivMLmods/MiniMax-H3-Facial-Realism-CloseUp | 74.6 MB（`...cp2000`） | other（community） | 未公开 | rank 16、2000 步；推荐 checkpoint 1800/2000 | **有（使用示范，非兼容声明）**：「The results are generated using **4–6 steps with MiniMax-H3 [Fast] + MiniMax-H3-Facial-Realism-CloseUp (LoRA)**.」 | 无 |
| **Insta / TikTok Aesthetics** | vpakarinen | https://huggingface.co/vpakarinen/insta-tiktok-aesthetics-h3-lora | 155.1 MB（v2）/ 310.2 MB（v1） | apache-2.0 | 未公开（T2V/I2V） | 720×1280、weight **0.4–0.8**、steps **15–30** | **有（通用多 LoRA，未点名 turbo）**：「**Pro Tip: use this with other LoRA to add more style**」 | 无 |
| **Claymation Style** | akhaliq | https://huggingface.co/akhaliq/MiniMax-H3-Claymation-Style-LoRA | 155.1 MB ×9（卡片：每 250 步存一次，step 250–2000 共 8 个 + 最终权重） | other（community） | **FL2VA** | trigger `claymation`、strength **0.8–1.0**、作为 **model-only LoRA 挂在 `minimax_h3_fl2va_pruned_int8_convrot`** 上、ai-toolkit rank 16、2,000 步 | 未提及（只说明加载方式） | **无专版，但推荐底座就是 `pruned_int8_convrot`** |
| **Anime 2D Style** | akhaliq | https://huggingface.co/akhaliq/MiniMax-H3-Anime-2D-Style-LoRA | 155.1 MB ×8（卡片：step 250–1750 + final 2000） | other（community） | **FL2VA** | trigger `2danime`、strength **0.8–1.0**、同样挂在 `minimax_h3_fl2va_pruned_int8_convrot`、rank 16、2,000 步 | 未提及 | **同上（pruned_int8_convrot 底座）** |
| **Real 2 Anime** | akhaliq | https://huggingface.co/akhaliq/Minimax-H3-ref2v_Real_2_Anime | 155.1 MB（含 250 步级检查点共 20 文件） | other（community） | **Ref2VA** | trigger `r2anime style`；**strength 1.0 起，1.25–1.5 加强，>2.0 身份崩**；demo：124 帧 @24fps、1024×576、**20 步**、pruned ref2va NF4 管线 | 未提及（只写「Attach as a model-only LoRA… do not merge」） | 无（ref2va 侧） |

### B 级：配方齐全，但叠加只字未提

| 名称 | 作者 | 直链 | 体积 | 许可 | 基座变体 | 推荐配方（原文） | 可叠加速 LoRA（原话） | pruned 专版 |
|---|---|---|---|---|---|---|---|---|
| **Realism People（r34l1sm）** | fal | https://huggingface.co/fal/MiniMax-H3-Realism-People-LoRA | 131.2 MB | other（community） | 未公开（T2V/I2V/R2V 通用） | trigger `r34l1sm`；scale **1.0**（0.6–0.8 更轻）；rank 32、1500 步、高分辨率桶 | 未提及（只写「Any inference stack that can apply a LoRA to H3 will take it」） | 无 |
| **STUDIO 1939** | suryatmodulus / lovis93（镜像） | https://huggingface.co/suryatmodulus/studio-1939-old-animation-lora-minimax-h3 | light 65.6 MB（rank 16）/ strong 262.4 MB（rank 64） | 未声明（lovis93 为 other） | 未公开 | prompt 以 **`gulliv3r,`** 开头；scale **1.0**（0.4–0.8 混现代风格）；prompt expansion **off**；21:9 / 16:9 / 4:3 均可 | 未提及（fal 端点用 `"loras": [{...}]` 数组，示例只有 1 条） | 无 |
| **Better Human Motion** | vpakarinen | https://huggingface.co/vpakarinen/better-human-motion-h3-lora | 310.2 MB | apache-2.0 | 未公开（T2V/I2V） | 720×1280、weight **0.4–0.8**、steps **20–30**（1280@30 步最佳） | 未提及 | 无 |
| **3D Animation Style（3dsrx）** | SOLRICKS | https://huggingface.co/SOLRICKS/3D-Animation-Style-MiniMax-H3 | 298.3 MB（rank16 / step 1250） | other | 未公开 | trigger `3dsrx`；strength **0.8**（人物，保 prompt 遵从）/ **1.0**（动物/场景） | 未提及 | 无 |
| **PinkFluffyBunny** | SexGod1979 | https://huggingface.co/SexGod1979/PinkFluffyBunny-MiniMax-H3 | 2.48 GB（pruned r128）/ 2.24 GB（unpruned r256）/ 4.48 GB（unpruned r512） | apache-2.0 | **FL2VA**（按文件名） | 「Maximum pink achieved at **0.5 str on pruned int8 model**. Use the `h3_fl2va_pruned_int8_convrot.safetensors` model.」 | 未提及 | **有**（rank128 pruned 专版） |
| **Cinematic Realism V0.1（DY）** | orangesouth | https://huggingface.co/orangesouth/MinimaxH3CinematicRealism | 310.0 MB | 未公开（仓库无 README） | 未公开 | 触发词 **DY**；「模型强度建议 **0.7**，高动态片段建议调低到 **0.5**」（来自仓库内 `注意事项.txt`）；需 ComfyUI-Easy-Use + KJNodes | 未提及 | 无 |
| **Anime 2 Realism（LumiReal）** | LiseTY | https://huggingface.co/LiseTY/Minimax-H3-ref2v_Anime_2_Realism | 310.2 MB | other（community） | **Ref2VA**（按仓库名） | 只给三套 caption 模板（自然真人 / 精修 cosplay / 精致电影），**无步数/strength** | 未提及 | 无 |

### C 级：有卡但缺配方，或只有 fal 端点配方

| 名称 | 作者 | 直链 | 体积 | 许可 | 基座变体 | 配方 | 可叠加速 | pruned 专版 |
|---|---|---|---|---|---|---|---|---|
| **Singularity（LoRA 提取）** | TenStrip | https://huggingface.co/TenStrip/Minimax-h3_Singularity-Lora | 655.3 MB（64-fro95）/ 1.28 GB（128spect-fro95） | other（community） | 未公开（提取自 hybrid pruned checkpoint） | 「Use **0.5 or lower** to taste」；「spectral dampening… may capture unintended ref/fl signatures that double down and can cause **drift at high strengths**」 | 未提及 | 无（提取自 pruned 底座） |
| **PixelTune v3** | ij | https://huggingface.co/ij/PixelTune-MiniMax-H3-LoRA | 620.3 MB（`step_01000`） | other（community） | **FL2VA**（测试底座 `minimax_h3_fl2va_pruned_bf16`） | strength 1.0；4× 最近邻网格（128×128 → 512×512）；**rank 32 / α 32、Comfy QKV 布局**；1,000 步实验版（计划 5,000 步） | 未提及（并警告「Do not assume compatibility with a differently ordered QKV base」） | 无（训练/测试于 pruned **bf16**） |
| **16Bit Pixel** | KennethFal | https://huggingface.co/KennethFal/16bit-pixel-lora-minimax-h3 | 131.2 MB（`16bit-pixel.safetensors`，5,000 步） | other（community） | 未公开 | 权重原样给出，**作者声明支持路径是 fal 端点**，本地配方未公开 | 未提及 | 无 |
| **retro-toon-70s / low-poly / hand-drawn** | KennethFal | https://huggingface.co/KennethFal/retro-toon-70s-lora-minimax-h3 · https://huggingface.co/KennethFal/low-poly-lora-minimax-h3 · https://huggingface.co/KennethFal/hand-drawn-lora-minimax-h3 | retro-toon 131.2 MB / low-poly 131.2 MB / hand-drawn 262.4 MB（rank 32） | other（community） | 未公开 | 同上：fal 端点（`minimax/h3-max/lora-gallery/*`）为支持路径，本地无配方；retro-toon / low-poly 样例为 768P 单条直出（16:9 / 4:3） | 未提及 | 无 |
| **B / Spicy / V** | DIE2025 | https://huggingface.co/DIE2025/MiniMaxH3Loras | 310.2 MB ×3 | 未公开（仓库无卡片） | 未公开 | 无（无 README） | 未提及 | 无 |
| **Image Restyle** | witcherderivia | https://huggingface.co/witcherderivia/minimax-h3-image-restyle | 298.3 MB ×3（base / 7000 / 8000） | apache-2.0 | 未公开（`pipeline_tag: image-to-image`） | 卡片只有一句「Inference code and usage instructions **To be released**」 | 未提及 | 无 |
| **neph1 电影质感系列**（1980s Horror v2 / 1950s Sci-Fi / 1980s Sci-Fi / 1950s Western / 1970s Blaxploitation / 1980s Fantasy） | neph1 | https://huggingface.co/neph1/1980s_horror_movies_lora_minimax_h3_v2 · https://huggingface.co/neph1/1950sScifiMinimaxH3 · https://huggingface.co/neph1/1980s_scifi_movies_minimax_h3 · https://huggingface.co/neph1/1950s_western_movies_h3 · https://huggingface.co/neph1/1970s_blaxploitation_movies_minimax_h3 · https://huggingface.co/neph1/1980s_fantasy_movies_minimax_h3 | 各 310.2 MB（单文件） | other（community） | 未公开 | 卡片只声明 `base_model: MiniMaxAI/MiniMax-H3` 与许可，**无 strength / 步数**；v2 无触发词（`instance_prompt: null`） | 未提及 | 无 |

### 关于「PinkCherry / AfterMidnight / NaughtyTimes」（SexGod1979 其余三条）

这三条**不是纯 LoRA** 或卡片过弱，单列以免误用：

- **PinkCherry**：实为「把风格烘进合并全量 checkpoint」（beta 0.6 / v1 final，19.53–61.7 GB），仓库真实 id 是 `SexGod1979/PinkCherry-NSFW_MiniMax-H3`（清单里的 `PinkCherry_MiniMax-H3` 会 301 到这里）→ 不是可叠加的 LoRA 形态。
- **AfterMidnight**（1.11 GB / 4.77 GB 总）：Ref2VA NSFW 家族；卡片写「This lora is for the reference to video (ref2va model)」→ 基座 **Ref2VA**，许可 apache-2.0，配方未给。
- **NaughtyTimes**（148/568 MB 级，rank 64）：**对本项目最有信息量的一条反向证据** ——「It was trained on the **unpruned** base model (**wont likely work properly on pruned model**). … the pruned version has the **adaln proj stripped away** which I trained specifically, thus the pruned version is likely not nearly as good」。真实仓库 id 为 `SexGod1979/NaughtyTimes-MiniMax-H3`（连字符，清单里的下划线版本 404）。

---

## 3. 运动 / 相机 / 视角类表

| 名称 | 作者 | 直链 | 体积 | 许可 | 基座变体 | 推荐配方（原文） | 可叠加速 LoRA（原话） | pruned 专版 |
|---|---|---|---|---|---|---|---|---|
| **CrossView Warp v1** | Cseti | https://huggingface.co/Cseti/MiniMax-H3_Ref2VA-LoRA-CrossView-Warp_v1 | 596.5 MB（step 3500） | other（community） | **Ref2VA** | 124 帧；0.5 MP → 1.5 MP 两段；**`res_multistep`、8 步 + DMD 8-step turbo LoRA**；**shift 12 video / 3 audio**；LoRA strength **0.8**；trigger `crossview`；rank 32/α 32，训练底 **INT8 ConvRot** | **有（配方级）**：表格原话「Sampler / steps：`res_multistep`, **8 steps with the DMD 8-step turbo LoRA**」 | 无（训练底座 INT8 ConvRot） |
| **Wushu Action v8 / v7（E3）** | Jojocodex | https://huggingface.co/Jojocodex/wushu-action-v7-minimax-h3-fl2va-ref2va-lora | 596.5 MB（v8 5000 步；v7 1000/2000 步各一） | other（community） | **FL2VA**（文件名 `fl2va`；仓库名写 fl2va-ref2va） | KSampler：sampler **euler（只用这个）**、steps **25**（**turbo 底模 4–8**）、**cfg 1.0（>1 必出坏图）**；LoraLoader strength **0.8–1.0**；trigger `wushu_action`；训练底「unpruned full int8-convrot DiT + bf16 Qwen3-VL TE」 | **有（间接）**：步骤表里「steps 25；**turbo 底模 4–8**」 | 无（作者已移除 pruned 底座版本：「之前 PRUNED 底座的训练的模型我都移除了」） |
| **Wushu Action（老仓库）** | Jojocodex | https://huggingface.co/Jojocodex/minimax-h3-wushu-action-lora | 155.1 MB ×3（`*_fl2va_no-adaln`：v4/2000、v5/3000、KungFu/4500） | apache-2.0 | **FL2VA**（文件名） | 「Wushu-Action-LoRA **0.5** 的强度搭配 **0.3** 强度 spatial-physics-lora，打斗的效果会更好」 | **有（含翻车点）**：「个人在测试中 **4步和8步加速LORA 偶尔会有画面糊**的情况。」 | 文件名为 `no-adaln`，**不是** `_pruned`（聚合清单写成 `_pruned`，与仓库实际不符） |
| **Camera Motion（含 Yunjing 重定向）** | Jojocodex | https://huggingface.co/Jojocodex/minimax-h3-Camera-Motion-lora | 155.1 MB ×2（v1/1000、v1/3000，均 `_pruned`） | apache-2.0 | 未公开 | `strength_model` **0.8–1.0**；「底膜用 MiniMax-H3 视频工作流（**pruned + int8 + convrot** 版本）」；附 `camera_motion_Prompt Library.md` | 未提及 | **有**（两个权重都 `_pruned`） |
| **360 Orbit** | pablodawson | https://huggingface.co/pablodawson/MiniMax-H3-360-Orbit-LoRA | 155.1 MB（`minimax_h3_flf2v_lora_v1`） | other（community） | **FL2VA**（pruned，Comfy-Org int8 ConvRot repack） | 28 步；**guidance none（H3 guidance-distilled，无 CFG/负向）**；strength **1.0**；rank 16/α 16、除 `adaln_proj` 外 208 模块、3,000 步 | 未提及 | 训练底座即 pruned int8 ConvRot（无单独 pruned 权重） |
| **ORB360 / CardSpin** | MATLOWAI | https://huggingface.co/MATLOWAI/MiniMax-H3-ORB360-CardSpin | 596.5 MB（step1500）/ 596.4 MB（cardspin v1/v2） | other（community） | **Ref2VA** | ComfyUI 标准 **Load LoRA（model only, strength 1.0）**；1024×768、124 帧、**20 步**、seed 20260926；rank 32 | 未提及 | 无 |
| **Combat Base V2** | JOKER141 | https://huggingface.co/JOKER141/MiniMax-H3-Combat-Base-V2 | 155.1 MB（`H3_Combat_V2`） | other（HF 元数据） | 未公开 | **采样器敏感**：`res_multistep` 或 `euler`，「Other sampler / scheduler combinations may produce noticeably blurrier or softer results」；触发词：无 / `prfight2` / `prfight2, prfin1`；prompt 结构「动作 → 对白」 | 未提及 | 无 |
| **Motion Continuity Repair** | JOKER141 | https://huggingface.co/JOKER141/MiniMax-H3-General-Motion-Continuity-Repair | 155.1 MB ×2（v1/v2） | other（HF 元数据） | 未公开 | strength **≈0.9 单用 / 0.5–0.7 配 Combat / 0.2–0.3 用于 stage-2 refine**；触发词 `bunny_crisp_motion` 可选 | 未提及 | 无 |
| **Weapon Combat** | JOKER141 | https://huggingface.co/JOKER141/MiniMax-H3-Weapon-Combat-LoRA | 155.1 MB（`Bunny_weapon_combatV1`） | other（HF 元数据） | 未公开（卡片涉及 FL2VA/REF2VA 两路放大流程） | trigger `BUNNY 🐇` | **反向证据**：「**Stacking with Combat Base V2, Motion Continuity Fix, or other strong motion LoRAs may introduce conflicting motion priors and reduce stability.**」 | 无 |
| **GunFu** | JOKER141 | https://huggingface.co/JOKER141/MiniMaxH3-GunFu-Gunfight-LORA | 155.1 MB | other（HF 元数据） | 未公开 | trigger `BUNNY 🐇`、起点 **0.9**，配 Combat Base V2（0.5）+ Motion Continuity Repair（0.3） | 未提及（是「三个运动 LoRA 互叠」的正面示范，但作者对 Weapon Combat 又给了冲突警告） | 无 |
| **Motion Enhancer 8-step / 4-step** | rzgar | https://huggingface.co/rzgar/minimax-h3_fl2v_8Step_motion_enhancer | 1.96 GB（8-step）/ 1.38 GB（4-step） | apache-2.0 | **FL2VA**（另有 ref2va 姊妹仓 https://huggingface.co/rzgar/minimax-h3_ref2va_8Step_motion_enhancer） | 「An 8-step LoRA for the MiniMax-H3 FL2VS video model, **built on top of the vanilla LightX2V 8-step LoRA**」——即加速已被烘进权重；**无 strength / 无触发词** | **已烘入**（不是「并存叠加」，而是把 turbo 与运动合并成单文件；这正是本项目「保留加速 + 加风格」的另一条路线） | 无 |
| **Motion Adapter（de-rope）** | MATLOWAI | https://huggingface.co/MATLOWAI/MiniMax-H3-Motion-Adapter | 63.1 MB（17 个步进检查点） | **mit** | 未公开（fl2va 训练，卡片称可迁到 Ref2VA） | 仅用于 ComfyUI-MAINodes 的 de-rope pass；`LoraLoaderModelOnly` at **strength 1.0**；rank 16、375 步 | 未提及（「…turbo LoRAs does not apply here」） | 无 |
| **Handheld Shaky Cam** | neph1 | https://huggingface.co/neph1/minimax_h3_handheld_shaky_camera | 77.6 MB（`handheld_h3_100`） | other（community） | 未公开 | 无配方（卡片只有 base_model 与许可）；聚合清单注「no trigger word / 一镜只用一支相机 LoRA」 | 未提及 | 无 |
| **Third Person View** | WarmBloodAban | https://huggingface.co/WarmBloodAban/Minimax_H3_LoRAs | 620.3 MB（`Minimax-h3_Third_person_view`） | apache-2.0 | **Ref2VA**（卡片写 Base Model: MiniMax-H3 **INT8 Reference** Model） | **LoRA Weight 0.6–0.85（0.7 起）**；第三人称/越肩/游戏 HUD 视角 | 未提及 | 无 |
| **Turnaround / Five View** | matlod | https://huggingface.co/matlod/minimax-h3-turnaround | 63.1 MB ×3（five_view 512_s400_instruct / 512_s1500 / 1024cont_s600） | other（`license_name: minimax`） | **Ref2VA**（`ref2va_pruned` 分区） | rank 16、attention-only（50 块 qkv/out，100 模块）；**strength 1.0 保旋转，≈0.7 换指令跟随**；28 步出 5 视图 | 未提及 | 无（训练于 `ref2va_pruned`） |
| **VBVR I2V** | LiconStudio | https://huggingface.co/LiconStudio/MiniMax-H3-VBVR | 149.2 MB（`H3-Licon-VBVR-I2V`） | **apache-2.0** | **FL2VA**（卡片对比表以 FL2VA 原版为参照） | 无触发词；用于 I2V 提升物体一致性与动作逻辑（少复制/穿模/穿插） | 未提及 | 无 |
| **VR180 SBS** | rehan-fal | https://huggingface.co/rehan-fal/minimax-h3-vr180-sbs-lora | 131.2 MB | other（community） | 未公开（fal 端点） | trigger `vr180sbs` + 布局句；21:9、768P、5 s、scale **1.0**；2500 步训练 | **反向证据**：「the **8-step `minimax/h3-max` LoRA route degrades it**, so stay on `minimax/h3`.」 | 无 |
| **Equi360** | shamanic | https://huggingface.co/shamanic/minimax-h3-equi360-lora | 131.2 MB（step2500） | other（minimax-community-license） | **FL2VA** | trigger `equirect360`；起始 scale **1.0**；21:9、768P、5 s、prompt expansion off；rank 32、2500 步 | 未提及 | 无 |
| **360 Equirect** | rehan-fal | https://huggingface.co/rehan-fal/minimax-h3-360-equirect-lora | 131.2 MB ×2（v1 / alt-896×384） | other（community） | 未公开 | trigger `eqr360` + 布局句；strength **0.75**（聚合清单；卡片为 fal 端点参数） | 未提及 | 无 |

---

## 4. 增强 / 转换类（非风格、非加速，但多 LoRA 叠加一定会遇到）

| 名称 | 作者 | 直链 | 体积 | 许可 | 基座/方向 | 是什么（原文要点） | 与本项目的关系 |
|---|---|---|---|---|---|---|---|
| **Ref Patch** | lihaoyun6 | https://huggingface.co/lihaoyun6/MiniMax-H3-Ref-Patch | 148 MB | apache-2.0 | fl2va → 模拟 ref2va | 抽出 `adaln_proj` / `condition_proj` / `video_patch_proj` / `audio_patch_proj` / `final_layer.*_out` **112 个 key** 的差值做成 patch，「use ~140MB of data to make fl2va mimic the behavior and output quality of ref2va to some extent」；**需要专用节点** ComfyUI-MiniMaxH3_Ref-Patch | 不是 DiT LoRA，走自己的 loader；作者称目标就是模拟 Kijai 的 ref LoRA |
| **Kijai ref LoRA（rank 256）** | Kijai | https://huggingface.co/Kijai/MiniMax-H3-experimental/blob/main/loras/minimax_h3_ref_lora_rank_256_bf16.safetensors | 2.58 GB | 未声明 | fl2va ↔ ref2va 差值 | 「ref lora is the difference between fl2va and ref2va, **completely experimental, I don't even know if it has a use case** at this point.」 | 与风格 LoRA 无关，但会占 LoRA 槽 / 影响 shift 与身份 |
| **pruned FL2VA↔Ref2VA delta LoRAs** | ethanfel | https://huggingface.co/ethanfel/MiniMax-H3-Pruned-Ref2VA-Delta-LoRAs-Experimental | 2.41–9.36 GB | other（community） | pruned fl2va ↔ pruned ref2va | 「Highly experimental, **mechanically extracted** adapters… randomized-SVD approximations… **not trained as LoRAs and have not been generation-tested**」；给出必须匹配的 pruned **bf16** 底座与 SHA-256 | 说明「变换类 LoRA」目前只能吃 pruned **bf16**，不是 int8_convrot |
| **Pruned Ref-Delta Fused r1024（checkpoint）** | diffusers-modular（ComfyUI 转换：xmarre） | https://huggingface.co/diffusers-modular/MiniMax-H3-Pruned-Ref-Delta-Fused-r1024 | 40.24 GB（仓库总） | other（community） | pruned fl2va + rank1024 的 ref2va 差值 | 把 delta 融进权重；并给出**多 adapter 并存**的明确做法：「### Few-step generation — **keep the turbo LoRA live**」「**Do not fuse it.** … Left live it costs ~7–15% wall time」 | 本项目「风格 LoRA 是否也必须保持 live、不能 fuse」的直接先例 |
| **Wuli 8-step rank-256 LoRA extract** | sandpies | https://huggingface.co/sandpies/Wuli-MiniMax-H3-Turbo-ComfyUI | 2.57 GB | 见仓库 | FL2VA | 「The rank-256 LoRA extract … is **approximate** — it captures only about **half of the update**」 | 加速侧近似提取的实证，说明 rank 压缩会丢一半 |
| **训练适配器 V1/V2** | ostris | https://huggingface.co/ostris/minimax_h3_training_adapter | 2.39 GB（仓库总） | 未声明 | Ref2VA（训练用） | 7 个未文档化的蒸馏训练适配器；Alissonerdx 的做法是把 adapter 与 LoRA **rank 精确拼接后 SVD 到 99% 能量**，并注明「**Load only turbo + motion LoRA; do not load the adapter again**」 | 说明「adapter + LoRA + turbo」三件套在社区已被合并成一个文件；本项目若引入风格 LoRA，也要考虑是否重复加载 |
| **RAVEN Streaming LoRA** | mvp-lab | https://huggingface.co/mvp-lab/MiniMax-H3-RAVEN-Streaming-LoRA | 5.06 GB | other（community） | 未公开（base MiniMaxAI/MiniMax-H3） | 把 H3 变成**因果流式**生成器（academic preview，纹理未训透） | 与风格无关，但属于「同一 LoRA 槽的高风险占用」 |
| **NTT v2** | adehong | https://huggingface.co/adehong/minimax-h3-ntt-lora | 7.85 GB（仓库总） | 未公开 | 未公开 | 无 model card（镜像上 README 缺失），聚合清单写「no model card — purpose and triggers undocumented」 | 无法评估 |
| **CWM System-Chat** | NTU-yiwen | https://huggingface.co/NTU-yiwen/awm-minimax-h3-new1344-lora-checkpoints | 11.93 GB（仓库总） | 未公开 | **Ref2VA**（1344×768 q4 System-Chat 实验） | 5 个研究用适配器，「inference + LoRA warm-start only」；卡片明写「MiniMax-H3 Ref2VA base model is not included」 | 研究件 |
| **LineartAnime** | DiffSynth-Studio | https://huggingface.co/DiffSynth-Studio/MiniMax-H3-LoRA-LineartAnime | 1.26 GB（`model.safetensors`） | apache-2.0 | **Ref2VA**（示例管线用 `MiniMax-H3-NF4` 的 `minimax-h3-ref2va-nf4`） | 动画线稿视频 → 上色后的动画成片（Ref2VA 视频参考工作流）；示例推理：**1344×768、90 帧、20 步、seed 42**；训练走 DiffSynth-Studio；**卡片未提任何加速 LoRA** | 可作「风格迁移 + 身份保持」的参考实现；与 turbo 的共存未验证 |
| **SolarRenderer / LMS / Character Swap / Motion Transfer** | Alissonerdx | https://huggingface.co/Alissonerdx/Minimax-H3-ComfyUI | 26.39 GB（仓库总，24 个 safetensors） | **mixed-asset-licenses**（自有 LICENSES.md） | **Ref2VA** | 一整套 ref2va 编辑 LoRA（character swap `body_swap:`、motion transfer FFP、live wallpaper、SolarRenderer 4-step）+ 工作流；SolarRenderer 有 4 步加速版 | 与本项目同样「编辑/一致性」诉求最接近的整套方案；许可逐资产不同，需单独核对 |
| **Subtitle Control** | Justlora | https://huggingface.co/Justlora/MinimaxH3-Subtitle-Control-LoRA | 62.6 MB（聚合清单） | apache-2.0（清单） | hybrid（FL1–25 + REF26–50） | 聚合清单写「Built for the H3 hybrid base, e.g. Singularity — **not stock FL2VA**」 | **镜像上 404，未能核验**（见第 7 节） |

### 合集仓库（浏览指针，未逐条枚举）

- **EllaPriest45/MinimaxH3_Styles** — https://huggingface.co/EllaPriest45/MinimaxH3_Styles —— 聚合清单写「110 style LoRAs（anime / digicam / adult 等），255 文件、29.5 GB」，仓库 README 只有一句「this whole repositery is just a backup of interesting stuff from Civitai… All credit to the original artists」。**未逐一核验**。
- **Alex995647/loras-minimax-h3** — https://huggingface.co/Alex995647/loras-minimax-h3 —— 聚合清单写「`CATALOG.md` 索引 110 条（63.54 GB）、live tree 417 个权重目录，每个 `info.txt` 标原作者」。镜像上 `dl=0/likes=20`，**未逐一核验**。
- **Hearmeman/minimax-h3-loras**、**nikdevs/minimax-h3-loras**、**lynaNSFW/minimaxH3_Collection**、**EllaPriest45/MinimaxH3_Actions**（359 个动作/表情 LoRA，含强度与触发词笔记）、**EllaPriest45/MinimaxH3_Characters**：均为混合/成人向合集，**未逐条核验**。

---

## 5. 「可叠加速 LoRA」证据集中（原话 + 出处）

> 只有下面这些是可引用的**明确表述**；本文件其它「未提及」条目不构成否定证据，只说明卡片没写。

| # | 来源 | 原话 | 性质 |
|---|---|---|---|
| 1 | KennethFal/vh5tape（HF card） | 「**Stacking with a turbo LoRA:** drop this one to **0.4–0.6** — the two perturbations add, and 4-step turbo has little headroom. (The `turbo_mode` checkbox occupies its own LoRA slot; add a second `LoraLoaderModelOnly` for this one.)」 | **最强**：给了共存方式（第二个 LoraLoaderModelOnly）、strength 下调幅度、以及副作用（4-step turbo 会磨掉胶片颗粒） |
| 2 | Jojocodex/spatial-physics（HF card，中文） | 「## 加速适配」小节原文：「与 MiniMax-H3 Turbo 加速 LoRA **兼容，可叠加使用**。」 | **明确兼容**，但没给叠加后的 strength 补偿值 |
| 3 | Jojocodex/wushu-action 老仓（HF card，中文） | 「个人在测试中 **4步和8步加速LORA偶尔会有画面糊**的情况。Wushu-Action-LoRA **0.5** 的强度搭配 **0.3** 强度 spatial-physics-lora，打斗的效果会更好。」 | **带翻车点**：明确 4/8 步加速下偶发糊帧；同时给出双风格/运动 LoRA 的 strength 组合 |
| 4 | Cseti/CrossView-Warp v1（HF card 表格） | 「Sampler / steps：`res_multistep`, **8 steps with the DMD 8-step turbo LoRA**」＋「Sigma shift：12 video / 3 audio」＋「LoRA strength：0.8」 | **配方级**：风格/相机 LoRA 0.8 + 8 步 DMD turbo + shift 12/3，训练底座 INT8 ConvRot |
| 5 | Inner-Reflections/Looping-Sketch（HF card） | 「…**if using with a turbo LORA you might want to increase strength further**.」 | 明确共存，且方向与 #1 相反（这里要**提高**风格强度） |
| 6 | prithivMLmods/Facial-Realism-CloseUp（HF card） | 「The results are generated using **4–6 steps with MiniMax-H3 [Fast] + MiniMax-H3-Facial-Realism-CloseUp (LoRA)**.」 | 使用示范（Fast 4–6 步 + 风格 LoRA 同时挂） |
| 7 | vpakarinen/insta-tiktok-aesthetics（HF card） | 「**Pro Tip: use this with other LoRA to add more style**」 | 通用多 LoRA 建议，未点名加速件 |
| 8 | diffusers-modular/MiniMax-H3-Pruned-Ref-Delta-Fused-r1024（HF card） | 「### Few-step generation — **keep the turbo LoRA live**」「**Do not fuse it.** … Left live it costs ~7–15% wall time.」 | 加速 LoRA 必须保持 live（不能 fuse 进权重），否则丢掉 1/3 的 AdaLN 调制 |
| 9 | Alissonerdx/Minimax-H3-ComfyUI（HF card） | 「**Load only turbo + motion LoRA; do not load the adapter again.**」 | turbo + 运动 LoRA 同时挂载的实操约束 |
| 10 | wildminder/awesome-minimax-H3（Wuli-Art 8-step 段） | 「time-embedding LoRAs (DMAD, PDD-style turbo) **do not fit** — **plain style/character LoRAs stack fine**.」 | 区分「时间嵌入类 turbo LoRA」与「普通风格 LoRA」的兼容性 |
| 11 | rehan-fal/vr180-sbs（HF card，**反向**） | 「the **8-step `minimax/h3-max` LoRA route degrades it**, so stay on `minimax/h3`.」 | 反例：某些几何/相机类风格在 8 步加速路线上会退化 |
| 12 | JOKER141/Weapon-Combat（HF card，**反向**） | 「Stacking with Combat Base V2, Motion Continuity Fix, or **other strong motion LoRAs may introduce conflicting motion priors and reduce stability**.」 | 反例：多个「强运动先验」LoRA 互叠会冲突 |
| 13 | wildminder/awesome-minimax-H3（SMD 段，**反向**） | 「⚠️ **Do not stack H3 Lightning or Turbo LoRAs on top.**」 | 反例：SMD 蒸馏件与 turbo/lightning 不共存 |

**引文对应的 card 原文 URL（全部 2026-11-10 抓取）**

- vh5tape → https://huggingface.co/KennethFal/vh5tape-vhs-lora-minimax-h3/raw/main/README.md
- spatial-physics → https://huggingface.co/Jojocodex/minimax-h3-spatial-physics-lora/raw/main/README.md
- wushu-action（老仓）→ https://huggingface.co/Jojocodex/minimax-h3-wushu-action-lora/raw/main/README.md
- CrossView Warp → https://huggingface.co/Cseti/MiniMax-H3_Ref2VA-LoRA-CrossView-Warp_v1/raw/main/README.md
- Looping Sketch → https://huggingface.co/Inner-Reflections/MiniMax-H3-Looping-Sketch-Anime/raw/main/README.md
- Facial Realism CloseUp → https://huggingface.co/prithivMLmods/MiniMax-H3-Facial-Realism-CloseUp/raw/main/README.md
- Insta/TikTok → https://huggingface.co/vpakarinen/insta-tiktok-aesthetics-h3-lora/raw/main/README.md
- Fused r1024 → https://huggingface.co/diffusers-modular/MiniMax-H3-Pruned-Ref-Delta-Fused-r1024/raw/main/README.md
- Alissonerdx → https://huggingface.co/Alissonerdx/Minimax-H3-ComfyUI/raw/main/README.md
- VR180 SBS → https://huggingface.co/rehan-fal/minimax-h3-vr180-sbs-lora/raw/main/README.md
- Weapon Combat → https://huggingface.co/JOKER141/MiniMax-H3-Weapon-Combat-LoRA/raw/main/README.md
- 聚合清单（Wuli/SMD 段）→ https://raw.githubusercontent.com/wildminder/awesome-minimax-H3/main/README.md

**读法**：13 条里有 9 条正向、4 条反向，且四条反向分别命中「几何/相机类风格」「强运动类风格」「SMD 蒸馏件」「8 步加速路线」，正好覆盖本项目最可能踩的坑。**没有任何一条**涉及 `pruned_int8_convrot` 底座 + `PDD Acc-8Step`（本项目 balanced 档）的组合——这是本任务最重要的空白。

---

## 6. 关键约束补充（比「能不能叠」更致命的一环：量化底座）

多张卡片把「风格 LoRA + int8_convrot」写成**明确不兼容**或**会静默劣化**：

| 来源 | 原话 | 对本项目的影响 |
|---|---|---|
| KennethFal/vh5tape | 「Use a **non-pruned, non-rotated** base：✅ `minimax_h3_fl2va_bf16` ✅ `minimax_h3_fl2va_pruned_fp8_scaled`；❌ `*_int8_convrot`, `nvfp4`, `w4a8` —— these store weights in a **rotated / quantized basis**. The LoRA **loads without any error and then produces warped faces, melting limbs and disappearing objects**. **The default checkpoint in the official ComfyUI H3 tutorial is `minimax_h3_fl2va_pruned_int8_convrot` — you must change it.** (Not specific to this LoRA — **MiniMax-H3 LoRAs in general are made for fp16/fp8 bases**.)」 | 本项目 base 正是 `pruned_int8_convrot`；这一条直接命中。并给出诊断法：「on a quantized base, load the LoRA at **strength 0.0** and compare to no-LoRA — if output degrades even at 0.0, the damage is the quantize→merge→requantize round-trip on your base checkpoint」 |
| SexGod1979/NaughtyTimes | 「trained on the **unpruned** base model (**wont likely work properly on pruned model**)… the pruned version has the **adaln proj stripped away** which I trained specifically」 | pruned 底座丢 AdaLN 分支 → 依赖 adaln 训练的 LoRA 会变弱 |
| 反向（支持 int8_convrot） | akhaliq Claymation/Anime2D：「attach as a model-only LoRA in ComfyUI on the `minimax_h3_fl2va_pruned_int8_convrot` weights」；pablodawson 360 Orbit：训练底座 = pruned int8 ConvRot；Cseti CrossView：训练底 = INT8 ConvRot；PinkFluffyBunny：「Use the `h3_fl2va_pruned_int8_convrot.safetensors` model」 | 说明并非绝对禁忌：**训练于 int8_convrot 且声明 live adapter 的作者是支持的**；风险集中在「在 bf16/fp8 上训完再挂到 int8_convrot 上」 |

**给后续分析的判据**：判断某支风格 LoRA 能不能进本项目，先看它**训练底座**是否 int8_convrot（或作者是否明确支持），再看它有没有「与 turbo 共存」的原话。两条都满足的目前只有 Cseti CrossView（但它是相机/新视角，不是风格）与 Jojocodex 系列（spatial-physics / camera-motion，pruned 底座 + 明确叠加声明）。

---

## 7. 无法核实 / 只有传闻

| 条目 | 状态 | 依据 |
|---|---|---|
| **Yunjing**（聚合清单：310 MB · 620 MB，「trigger `yunjing`；stacks with Turbo」） | **无法核实** | `https://huggingface.co/Jojocodex/minimax-h3-yunjing-lora` 在镜像 API 上返回 **301 → `Jojocodex/minimax-h3-Camera-Motion-lora`**，而该仓库只有 `camera_motion_h3_lora_v1_{1000,3000}_pruned.safetensors` 两个文件，**没有任何 yunjing 权重**；全站搜 `yunjing` 无其它 H3 仓库。→ 「Yunjing 独立权重」与「stacks with Turbo」都只有聚合清单一面之词 |
| **Wushu Action「Load `_pruned` at 0.8–1.0」** | **与仓库实况不符** | 老仓库实际文件名是 `*_fl2va_no-adaln`（v4/v5/KungFu），无 `_pruned` 后缀；作者在 v7 卡片里另说「之前 PRUNED 底座的训练的模型**我都移除了**」 |
| **PinkFluffyBunny「strongest at 0.5 on the pruned int8 build」（清单）** | **已核实，非传闻**，但需注意它是 **2.48 GB 的 rank128 大文件**，不是常见 150 MB 级 | card：「Maximum pink achieved at 0.5 str on pruned int8 model」 |
| **Subtitle Control（Justlora）** | **无法核实** | 镜像 `/api/models/Justlora/MinimaxH3-Subtitle-Control-LoRA` 返回 `Repository not found`（可能为门控/已删/未镜像）。清单里的「62.6 MB、Apache-2.0、仅支持 hybrid base」**未经我核验** |
| **PinkCherry 的 LoRA 身份** | **不是 LoRA** | 实为合并 checkpoint（19.53–61.7 GB），清单把它列在 LoRA 表内易误读 |
| **NaughtyTimes 的清单链接** | **链接失效** | 清单用 `SexGod1979/NaughtyTimes_MiniMax-H3`（下划线）→ 镜像 404；真实 id 为 `SexGod1979/NaughtyTimes-MiniMax-H3`（连字符） |
| **PinkCherry 的清单链接** | **链接失效** | 清单用 `SexGod1979/PinkCherry_MiniMax-H3` → 301 到 `SexGod1979/PinkCherry-NSFW_MiniMax-H3` |
| **NTT v2（adehong）** | **只有权重，无说明** | 镜像上 `/resolve/main/README.md` 404；仅 `api` 元数据（7.85 GB、4 文件）。清单写「no model card — purpose and triggers undocumented」与我一致 |
| **AnimateDiff Style（Charlietooth/Animatediff_style_Minimax_H3）** | **有卡但零参数** | 卡片只有触发词 `animatediff_style` 与示例 prompt，明写「Results may vary depending on the prompt, LoRA strength, generation settings, and workflow」→ 无 strength / 无步数 / 无基座变体。**它不在聚合清单里**，是我在 HF 广搜时补到的 |
| **「PDD/Pika Flex + 风格 LoRA」** | **零证据** | 全库扫遍：没有任何风格 LoRA 卡片提到 PDD（Parallel Decoding Distillation）或 Pika Flex；只有 Pika Flex 被合并进 checkpoint（PRISM 的 `PikaFlex 0.85/1.00` 命名）与「Pika 与 turbo 互斥」的已知结论 |
| **「风格 LoRA + pruned_int8_convrot + PDD 8step」** | **零证据（本项目最关键空白）** | 无任何作者组合过该三者；Cseti 用的是 DMD 8-step + INT8 ConvRot 底座（不含 PDD） |

---

## 8. 漏检声明

1. **HF 直连不可用**：`https://huggingface.co/models?search=MiniMax-H3` 在本机 20 s 超时（`000`），改用 `hf-mirror.com` 的同构 API。镜像索引可能滞后于上游（本文所有 `lastModified` 最晚到 **2026-11-09**，与抓取日相差 ≤1 天，判断为基本同步）。
2. **搜索被截断**：`/api/models?search=MiniMax-H3&limit=1000` **正好返回 1000 条**（触顶），说明该搜索词下仓库数 ≥1000，**无法全量枚举**；`search=minimax h3 lora` 返回 209 条、`search=minimax-h3-lora` 同样 209 条。本文条目主要来自：① 聚合清单原文逐条核对；② 上述两个搜索的前 209 条；③ 1000 条里 id 含 style/anime/cinematic/retro 等关键词的 77 条。**在此之外的仓库（尤其只用作者名、无 "lora" 字样的）可能漏检。**
3. **未覆盖**：`RunningHubAI/*` 有 60+ 条镜像（多为把他人权重重命名的 `…safetensors-lora` 形式），未逐条核对，只挑了 `singularity-v2`、`digicam-realism-improve`、`five-view` 等有独立意义的几条；`ComfyCloudModel/MinimaxH3-Loras`、`Teddooo/Minimaxh3loras`、`iamgroot1212/minimax-h3-loras`、`sintecs/minimax_h3_loras`、`nikdevs/minimax-h3-loras`、`MachineDelusions/Minimax-H3-LoRAs`、`nobodyatalliguess/minimax-h3-loras`、`unequaldesire/minimax-h3-loras`、`matheus58457/minimax-h3-loras`、`SicariusSicariiStuff/Minimax_H3_LoRAs`、`kaibara/MiniMax_H3_lora`、`yichengup/MiniMax-H3-LoRAs`、`elliotcareydev/minimax-h3-loras`、`Oushiiriru/minimax-h3-lora`、`cjab05/MiniMaxH3Lora`、`KENIC-1/Comfy-Org-MiniMax-H3-loras`、`A20labs/MiniMax-H3-Acc-LoRAs` 等**数十个无描述/无卡片的合集仓库未逐一核验**（多数为纯转存）。
4. **官方仓库侧**：`MiniMaxAI/MiniMax-H3` 的 model card **完全没有 LoRA 训练/叠加/许可细分说明**（只有 CFG-distilled 说明与 Community License 链接）；`Comfy-Org/MiniMax-H3` 的 README 只是文件树 + 许可，其 `loras/` 目录下仅 5 个加速件（lightx2v fl2v 4/8step、ref2v 4step v0.1、**pika_h3_flex_fl2va_v1**、**pika_h3_flex_ref2va_v1**，各 1.96 GB）——**官方两仓均未提供任何风格类 LoRA，也未对「多 LoRA 叠加」表态**。
5. **未做的验证**：本文**不包含任何本地实测**（未下载权重、未跑 ComfyUI）。所有「可叠」结论均来自作者原话；「未提及」不等于「不可用」。
6. 体积为字节/10⁶ 的四舍五入值，与聚合清单的 MiB 写法会有 3–5% 差异（例：`155.1 MB` ↔ 清单 `148 MB`）。

---

## 9. 附：本文核对过的仓库清单（便于复查）

风格/美学（30）：`KennethFal/vh5tape-vhs-lora-minimax-h3`、`KennethFal/16bit-pixel-lora-minimax-h3`、`KennethFal/retro-toon-70s-lora-minimax-h3`、`KennethFal/low-poly-lora-minimax-h3`、`KennethFal/hand-drawn-lora-minimax-h3`、`Jojocodex/minimax-h3-spatial-physics-lora`、`Inner-Reflections/MiniMax-H3-Looping-Sketch-Anime`、`prithivMLmods/MiniMax-H3-Facial-Realism-CloseUp`、`prithivMLmods/MiniMax-H3-I2V-Anime-Motion-LoRA`、`prithivMLmods/MiniMax-H3-Rough-2D-Cartoon-Illustration`、`vpakarinen/insta-tiktok-aesthetics-h3-lora`、`vpakarinen/better-human-motion-h3-lora`、`akhaliq/MiniMax-H3-Claymation-Style-LoRA`、`akhaliq/MiniMax-H3-Anime-2D-Style-LoRA`、`akhaliq/Minimax-H3-ref2v_Real_2_Anime`、`fal/MiniMax-H3-Realism-People-LoRA`、`suryatmodulus/studio-1939-old-animation-lora-minimax-h3`、`lovis93/studio-1939-old-animation-lora-minimax-h3`、`SOLRICKS/3D-Animation-Style-MiniMax-H3`、`SexGod1979/PinkFluffyBunny-MiniMax-H3`、`SexGod1979/PinkCherry-NSFW_MiniMax-H3`、`SexGod1979/NaughtyTimes-MiniMax-H3`、`SexGod1979/AfterMidnight-MiniMax-H3-NSFW`、`orangesouth/MinimaxH3CinematicRealism`、`LiseTY/Minimax-H3-ref2v_Anime_2_Realism`、`TenStrip/Minimax-h3_Singularity-Lora`、`ij/PixelTune-MiniMax-H3-LoRA`、`DIE2025/MiniMaxH3Loras`、`witcherderivia/minimax-h3-image-restyle`、`neph1/*`（6 条 + handheld 1 条）
运动/相机（16）：`Cseti/MiniMax-H3_Ref2VA-LoRA-CrossView-Warp_v1`、`Jojocodex/wushu-action-v7-minimax-h3-fl2va-ref2va-lora`、`Jojocodex/minimax-h3-wushu-action-lora`、`Jojocodex/minimax-h3-Camera-Motion-lora`、`pablodawson/MiniMax-H3-360-Orbit-LoRA`、`MATLOWAI/MiniMax-H3-ORB360-CardSpin`、`MATLOWAI/MiniMax-H3-Motion-Adapter`、`JOKER141/MiniMax-H3-Combat-Base-V2`、`JOKER141/MiniMax-H3-General-Motion-Continuity-Repair`、`JOKER141/MiniMax-H3-Weapon-Combat-LoRA`、`JOKER141/MiniMaxH3-GunFu-Gunfight-LORA`、`rzgar/minimax-h3_fl2v_8Step_motion_enhancer`、`rzgar/minimax-h3_ref2va_8Step_motion_enhancer`、`rehan-fal/minimax-h3-vr180-sbs-lora`、`rehan-fal/minimax-h3-360-equirect-lora`、`shamanic/minimax-h3-equi360-lora`
增强/转换（11）：`lihaoyun6/MiniMax-H3-Ref-Patch`、`Kijai/MiniMax-H3-experimental`、`Kijai/MiniMax-H3_comfy`、`ethanfel/MiniMax-H3-Pruned-Ref2VA-Delta-LoRAs-Experimental`、`diffusers-modular/MiniMax-H3-Pruned-Ref-Delta-Fused-r1024`、`ostris/minimax_h3_training_adapter`、`ostris/minimax_h3_ref2va_jacked_lora`、`mvp-lab/MiniMax-H3-RAVEN-Streaming-LoRA`、`adehong/minimax-h3-ntt-lora`、`NTU-yiwen/awm-minimax-h3-new1344-lora-checkpoints`、`Alissonerdx/Minimax-H3-ComfyUI`
官方/加速基线（仅用于对照）：`MiniMaxAI/MiniMax-H3`、`Comfy-Org/MiniMax-H3`、`lightx2v/Minimax-h3-Turbo`、`alibaba-pai/MiniMax-H3-Acc-LoRAs`、`sandpies/Wuli-MiniMax-H3-Turbo-ComfyUI`、`TenStrip/10Eros-Max`

聚合清单原文：https://raw.githubusercontent.com/wildminder/awesome-minimax-H3/main/README.md （273,004 字节，逐条核对；其 LoRA 表在 README 第 954–1210 行、RefMods 1210–1213、Collections 1213–1230）
