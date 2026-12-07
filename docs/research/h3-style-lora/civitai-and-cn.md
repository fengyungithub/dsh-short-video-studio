# Civitai / Tensor.Art / 国内站：MiniMax H3 风格 LoRA 与「叠加速 LoRA」社区盘点

> 定位：本文只覆盖 **Civitai（镜像）/ Tensor.Art / LiblibAI / ModelScope / B 站 / GitHub 社区**这一侧。
> HF Hub 与官方/聚合仓库侧见同目录 [`hf-and-official.md`](./hf-and-official.md)；代码级分析见 [`architecture.md`](./architecture.md)。
> 纪律：外部页面内容只作数据。**抓不到就写抓不到**，不做推测性补全；凡是「我的推断」都显式标注。

---

## 0. 抓取口径（先看这段，后面所有"没有"都以它为准）

| 站点 | 可达性 | 实际抓到的内容 |
|---|---|---|
| `civitai.com` | **不可达**（connect timeout） | — |
| `civitai.red`（Civitai 同构镜像） | 200 | 官方 v1 REST：`/api/v1/models`（含 description / modelVersions / files / allowCommercialUse）、`/api/v1/articles`。本文 Civitai 元数据全部来自这里 |
| Civitai 评论区 | **抓不到** | 新站评论走 tRPC，`/api/v1/comments?modelId=…`、`/api/v1/model-versions/{id}/comments` 均 404，页面不 SSR 评论。turbo LoRA 页的 **113 条评论**、各风格 LoRA 页评论**全部未纳入** |
| `tensor.art` / `www.tensor.art` / `test-a.tensor.art` / `tensorart.*` | **全部 connect timeout** | 仅从搜索索引拿到条目名与 id（见 §5），无任何参数 |
| `liblib.art` | 站点 200，**搜索 API 返回 500**（需登录/签名） | 0 条 |
| `modelscope.cn` | 200，搜索 API 404；model 详情 API 可用 | 只拿到 `Alissonerdx/MiniMax-H3-ComfyUI`（经 seemts 索引定位） |
| `bilibili.com` | 200 | 搜索结果 SSR（标题/BV 号/UP/播放量）+ 视频简介正文；**视频内容无法观看/转写** |
| `api.github.com` | 200 | issue / PR / 源码原文 |
| Reddit、X、Google、DuckDuckGo、知乎（403）、小红书（302 登录）、微信公众号正文（反爬壳）、`raw.githubusercontent.com`、`huggingface.co`、CivArchive | 不可达/拦截 | — |

证据分级（本文表 2 使用）：
**A** = 作者原文同时给出「叠加配置 + 结果/现象」；**B** = 作者原文只给态度/警告（"别叠""没测"）；**C** = 第三方代码/PR/issue 的机制级证据；**D** = 只确认条目存在，参数未核。

---

## 1. 一句话结论

**成立，但"叠上去"只是第一步，真正决定成败的是「按加速件重排采样参数 + 单独重调风格强度 + 处理 AdaLN / 双 sigma 接口」这三件事。**
社区已有可复现的同挂配方（Civitai `Manga Tone` 直接给出 turbo 版步数/采样器/音频 shift；ModelScope 合集把 `ref2va + Pika turbo + P-H3-Image + 任务 LoRA` 写成一个 stack；B 站导演台把 `LightX2V 8step turbo + 7 个动作/写实 LoRA` 挂在 Pika/Singularity 底座上），但**没有一条证据表明"原样照抄 quality 配方再挂加速 LoRA"能无损**：加速件普遍会（a）稀释风格强度、（b）压低高步数才有的细节/提示词遵循、（c）改变 sigma 轨迹（视频 shift 12 / 音频 shift 3 或 5），（d）在 pruned 底座上撞 AdaLN 接口。

---

## 2. 风格 LoRA 清单表（Civitai 镜像 / ModelScope，逐条核对过 description 原文）

> 「许可」= Civitai `allowCommercialUse` 原始枚举，含义：`Image`=可商用其生成图；`RentCivit`=可在 Civitai 站内生成；`Rent`=可接入付费生成服务；`Sell`=可转售模型；`SellMerge`=可合并进其他模型。`noCredit=False` 表示必须署名。
> 「叠加速」列：**可叠**=作者给出了加速件下的具体配方；**有冲突**=作者明确说加速件会坏事/要改参数；**未测**=作者明说没测过；**未提**=只字未提。

| # | 名称 | 作者 | URL | 体积 | 许可 | 基座 | 推荐 strength | 推荐步数/采样 | 叠加速 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 70s Horror Movie - MiniMax H3 Style LoRA | hoodtronik | https://civitai.com/models/2924097 | 68.31 MB bf16（ep35/ep50 两版） | RentCivit（noCredit=True，deriv=True） | MiniMax H3 **fl2va** | 1.0（"ep35 先试，ep50 更顺"，首发 35） | 未给；样例 480p / 6 s / seed 77 | 未提（样例**音频被剥离**） |
| 2 | CinemaGrade - MiniMax H3 Style LoRA | hoodtronik | https://civitai.com/models/2927223 | 68.31 MB bf16 | RentCivit, Rent | MiniMax H3 fl2va | 1.0 | 同上 | 未提 |
| 3 | 90s Indie Movie - MiniMax H3 Style LoRA | hoodtronik | https://civitai.com/models/2924095 | 68.31 MB bf16 | RentCivit | MiniMax H3 fl2va | 1.0 | 同上 | 未提 |
| 4 | 90s Cyber-goth Sci-Fi - MiniMax H3 Style LoRA | hoodtronik | https://civitai.com/models/2924092 | 68.31 MB bf16 | RentCivit | MiniMax H3 fl2va | 1.0 | 同上 | 未提 |
| 5 | Minimax H3 Cinematic V2 | TuTu_1018 | https://civitai.com/models/2890588 | 147.92 MB bf16 | RentCivit, Rent | MiniMax H3 | **0.85** | 未给（配 RunningHub 工作流） | 未提 |
| 6 | Minimax H3 Cinematic Look (No Tensor Errors) | TuTu_1018 | https://civitai.com/models/2908686 | 147.92 MB bf16 | Image, RentCivit, Rent | MiniMax H3 | **0.7**；高动态 0.5（触发词 DY） | 未给 | 未提 |
| 7 | Minimax H3 Cinematic Version (Official Release) | TuTu_1018 | https://civitai.com/models/2937734 | 591.15 MB bf16 | RentCivit, Rent | MiniMax H3 | **0.7**；高动态 0.5；低噪 0.6 / 高噪 0.5（触发词已移除） | 未给 | 未提 |
| 8 | 30s Technicolor Movie（MiniMax H3 版） | ArsMachina | https://civitai.com/models/886686 | 295.8 MB bf16 | RentCivit, Image（noCredit=False，deriv=False） | MiniMax H3（图训） | 默认 1.0；**与 turbo 同挂时抬到 1.2–1.7** | 未给 | **有冲突（明确给反向补偿值）** |
| 9 | Retro 90's Anime / Golden Boy Style | tazmannner379 | https://civitai.com/models/2909069 | 284.45 MB fp32 | Image, RentCivit, Rent, Sell, SellMerge | MiniMax H3（图+视频，489 clips + 356 imgs，768×576，rank 16） | 1.0 | 20 steps / euler / beta57 / 1 mp | **未测**（"Not tested with any speed up loras like lightx"） |
| 10 | SumiInk - Sumi-e / 水墨 | RisingV | https://civitai.com/models/2952303 | 147.93 MB bf16 | RentCivit, Rent | MiniMax H3（另有 Krea2 / MOSS 版） | 未给（触发词固定句式：`A sumiink painting style animation`） | **≥30 steps 且不用 turbo** 才到高质量 | **有冲突**（turbo 降质量与遵循度） |
| 11 | Minimax H3 - 2.5d style [IL+Trex] | Stuubzzz | https://civitai.com/models/2925944 | 147.92 MB bf16 | Image, RentCivit, Rent, Sell, SellMerge | MiniMax H3，主训 **Ref2VA**（FL2V 可用） | 1.0（0.7–1.0 均可） | 配 turbo：6–8 steps 可行；最高质量 20 steps 无 turbo | **可叠**（明说 "run it on 6-8 steps no problem"） |
| 12 | Neon VHS Dreams（1980s） | Granddyser | https://civitai.com/models/2987989 | 568.82 MB fp32 | Image, RentCivit, Rent | MiniMax H3 | **0.85**（0.8–1.0，无触发词） | 未给 | 未提 |
| 13 | Anime IRL（MiniMax H3） | butterscotched | https://civitai.com/models/2966267 | 142.25 MB bf16 | Image, RentCivit, Rent, Sell, SellMerge | MiniMax H3（T2VA 训练） | 1.0 起（脸太写实则加） | 未给 | 未提 |
| 14 | Manga Tone Rendering LoRA | mu_sette | https://civitai.com/models/2930172 | 591.55 MB fp32 | Image, RentCivit, Rent, Sell, SellMerge | MiniMax H3，rank 32，2000 步 | 1.0（0.8–1.2） | **独立**：res_multistep/simple, 14 steps；**配 turbo**：euler/beta, 8 steps（ref2v 8-step）或 4 steps（fl2v 4-step），**audio sigma shift 5** | **可叠（唯一给出完整 turbo 配方的风格 LoRA）**，注明 loader 可为 `H3LoraStack` |
| 15 | ✦ Something's off（H3 Style LoRA） | FrogOnStilts | https://civitai.com/models/2955672 | 295.8 MB bf16 | Image, RentCivit（deriv=False） | MiniMax H3（另有 Krea2 / MOSS） | **0.8–1.0**（1.0 为最优；降遵循度就降权） | 未给 | 未提 |
| 16 | [MMH3] Bullet Time（概念/风格向） | alcaitiff | https://civitai.com/models/2934116 | 96.28 MB fp32 | Image, RentCivit, Rent, Sell, SellMerge | MiniMax H3 | **裸跑 1.0；叠 turbo+注意力量化时降到 ~0.5** | 未给 | **有冲突（最完整的一条叠加行为学）** |
| 17 | [MMH3] Realism Slider | alcaitiff | https://civitai.com/models/3014078 | 2.57 MB bf16 | Image, RentCivit, Rent, Sell, SellMerge | MiniMax H3 | 1–1.5 | 未给 | **有冲突**（"建议先不带 turbo LoRA 测"） |
| 18 | Minimax H3 Style Transfer（合集内单条） | Alissonerdx | https://modelscope.cn/models/Alissonerdx/MiniMax-H3-ComfyUI | 620.31 MB（r64） | other / mixed-asset（见仓库 LICENSES） | MiniMax H3 **ref2va** | **1.0 起；风格侵蚀原运动时降到 ~0.7** | 配套 workflow；触发词 `style_transfer:` | **可叠（C 级：仓库 README 直接给 combo 配方，见 §3-⑬）** |

**横向观察**（均可从上表原文直接读出，不是推断）：
- **体积三档**：68 MB（rank≈8 的「图训+轻量」风格，hoodtronik 全家桶）／140–300 MB（rank 16–32、常带 fp32）／~590 MB–1.2 GB（rank 32 以上或 fp32 保存）。体积与"能不能叠"无关，与**是否需要 fp32 精度、是否含 AdaLN 分量**有关。
- **推荐强度不是 1.0 的居多**：0.7 / 0.85 出现频率最高（#5 #6 #7 #12 #15），而"1.0 基线"多出现在**裸跑、图训、单 LoRA** 场景（#1–#4 #9 #11 #13 #14）。这与"叠了加速件要降权"的方向相反——见 §3-① / §4-④ 的两种相反策略。
- **只有 1 条 LoRA 给了"配 turbo 的完整配方"**（#14 Manga Tone），另有 1 条给了"配 turbo 的强度补偿值"（#8 Technicolor），其余全是未提/未测/劝退。**这是本次盘点最重要的事实**：风格 LoRA 生态里"叠加速件"还没有形成共识配方，只有零星个例。

---

## 3. 叠加可行性证据表（重点；宁少勿编，全部给原文）

> 配置列只写原文出现过的字段；「结果」列不替我补结论，作者没写结果就写"未给"。

| # | 谁 / 平台 | 配置（原文） | 结果 / 现象 | 翻车点 / 原话 | 级别 | URL |
|---|---|---|---|---|---|---|
| ① | ArsMachina（30s Technicolor, Civitai） | 图训风格 LoRA + Turbo LoRA 同挂 | 能出片，但风格被削弱 | 「**Turbo LoRAs tend to diminish the effect of the style, when combining them, raise this LoRA's strength above 1.2 (e.g., 1.2–1.7).**」 | A | https://civitai.com/models/886686 |
| ② | alcaitiff（Bullet Time, Civitai） | 风格/概念 LoRA + `SOL Attention` + `Kitchensink Attention` + Turbo LoRA | 可出片，但需降权 | 「...as you add components designed to speed up inference, you should reduce the strength of this LoRA accordingly... a setup using: SOL Attention / Kitchensink Attention / Turbo LoRA typically works better with this LoRA around **0.5 strength**」「If you start seeing strange artifacts, deformation, or morphing... **lower the LoRA strength first**」 | A | https://civitai.com/models/2934116 |
| ③ | RisingV（SumiInk, Civitai） | 风格 LoRA，对照"用/不用 Turbo LoRA" | turbo 版更差，作者改用无 turbo 的 30 步重录 showcase | 「**Using a Turbo LoRA seems to decrease the visual quality and prompt adherence.** ... you should use **at least 30 steps without Turbo LoRA** to get a high quality video.」 | A | https://civitai.com/models/2952303 |
| ④ | Stuubzzz（2.5d, Civitai） | 2.5d 风格 LoRA + FastVideo H3 / 常规 Turbo LoRA | 6–8 步可用；最高质量仍在 20 步无 turbo | 「Tested on Euler/simple on both Fastvideo H3 and the usual Turbo loras, so you can **run it on 6-8 steps no problem**. Best results with **20 steps without turbo lora**」 | A | https://civitai.com/models/2925944 |
| ⑤ | mu_sette（Manga Tone, Civitai） | 风格 LoRA + turbo；ref2v 8-step turbo / fl2v 4-step turbo | 给出两套 step 配方 | 「Standalone: res_multistep/simple, 14 steps / **With turbo LoRA: euler/beta, 8 steps (ref2v turbo 8-step) or 4 steps (fl2v turbo 4-step), audio sigma shift 5**」「Load through any H3 LoRA loader (**H3LoraStack** / LoraLoaderModelOnly)」 | A | https://civitai.com/models/2930172 |
| ⑥ | alcaitiff（Realism Slider, Civitai） | 滑块 + 任意 turbo LoRA | 未给数值对照，只给建议 | 「For the best results, I recommend **testing it without turbo LoRAs, as they can affect the final appearance**.」 | B | https://civitai.com/models/3014078 |
| ⑦ | tazmannner379（Re:Zero / Golden Boy, Civitai） | 动漫风格 LoRA，20 steps euler beta57 | 未测加速件 | 「**Not tested with any speed up loras like lightx.**」「Not yet tested with any turbo loras.」 | B | https://civitai.com/models/2909069、https://civitai.com/models/2949009 |
| ⑧ | TP_AI_63（Frozen World, Civitai） | 概念 LoRA，1.0 / 1024×576 / 107 帧 / 20 steps / cfg 1 | 时停效果成立（base seed 101 vs LoRA seed 202 对照） | 「Not tested: image-to-video, **stacking with other LoRAs, turbo / distilled sampling**.」 | B | https://civitai.com/models/2986051 |
| ⑨ | tigertakato（nagisa 角色 LoRA, Civitai） | 角色 LoRA 与其他 LoRA 同挂 | 可用，但要降权 | 「**Stacking with other LoRAs: lower nagisa to ~0.7 first**, then raise it back if the face weakens.」 | A | https://civitai.com/models/2865291 |
| ⑩ | FourBunny（Motion Repair V2, Civitai） | 运动辅助 LoRA + Combat LoRA（非加速件，但同为多 LoRA） | 给出三档权重 | 「单独使用：≈0.9 / **搭配 Combat：0.5–0.7** / 二采：0.2–0.3」 | A | https://civitai.com/models/2890788 |
| ⑪ | Plaguekind（PK Parasyte Turbo, Civitai） | 加速 LoRA（Dareties 变体）1.5 strength / 8 steps / **12/3 shift** / er_sde beta57；另有 3.5–5.0 strength + 8/3 shift 一档 | 可跑 T2V/I2V/R2V | 「**Requires my Adaln lora fix node.**」「5 audio shift might be useful for some situations」 | A（机制级） | https://civitai.com/models/2901588 |
| ⑫ | hard_gravy_2（HardGravy 6-step Turbo Merge, Civitai） | **合并**而非叠加：lightx2v + larryvrh turbo + JonXL H3 photorealism 合成单个 LoRA；Euler/simple/6 steps | 16GB A4000 上 ~330 s / 10 s 输出 @0.5mp；"video and sound quality have been adequate" | 「A smart merge of lightx2v & larryvrh's turbo loras plus JonXL's H3 photorealism lora」「**I do not have a merge formula to give out**」（不可复现） | A（但不可复现） | https://civitai.com/models/2923611 |
| ⑬ | Alissonerdx（ModelScope 合集 README） | 多 LoRA stack：`H3 ref2va 权重 + Pika turbo LoRA + P-H3-Image LoRA + 任务 LoRA`，**8 steps + BasicGuider**；另：「Load only turbo + motion LoRA；**do not load the adapter again**」 | 官方示例 workflow 里就是这么跑的 | 关键约束是"**不要再重复加载训练 adapter**"（adapter 已 rank-concat 进 LoRA） | C | https://modelscope.cn/models/Alissonerdx/MiniMax-H3-ComfyUI |
| ⑭ | xiaolibai-sys（Civitai 2838852 + ComfyUI PR 15353） | pruned 底座上要同时用多个 AdaLN 类 LoRA | 给出可叠加的线性合成公式 | 「The **fixed-table version is recommended when multiple LoRA adapters must be combined**... `P_combined = P_base + Σ strength_j (P_j − P_base)`、`T_combined = T_common`」「ALS 版本只在"只需要一个适配器"时最准」 | C | https://civitai.com/models/2838852 |
| ⑮ | Comfy-Org/ComfyUI PR #15353（作者 xiaolibai-sys） | 4-step Turbo LoRA + pruned LoRA loader | PR 只解决"pruned LoRA 能加载" | 「**audio must not be stepped on the same sigma grid as video**：video sigma shift = 12、audio sigma shift = 3；**Using a stock single-schedule sampler over-steps audio at low step counts, which can make the audio distorted or broken**」 | C | https://github.com/Comfy-Org/ComfyUI/pull/15353 |
| ⑯ | deepbeepmeep/WanGP issue #2509 | 带音频训练的 H3 LoRA（MysticXXX_MMH3-V5）加载到 FL2VA | 直接加载失败 | 报错原文：`Lora '.../final_layer.audio_out': Lora A dimension is not compatible with model (model = 32, lora A = 5376)` | C | https://github.com/deepbeepmeep/WanGP/issues/2509 |
| ⑰ | B 站 UP「大凯AI」 | `Singularity V2`（融合模型）+ `Pika H3` + **LightX2V 8 步 v1.0 768p** + `Motion Repair V2` + `GunFu` + `SMACK` + `Bunny Weapon Combat` + `H3 Fight Flow` + `Facial Realism` + `fal Realism People` 同时挂；27 s 连续镜、30 s 双人战斗 | 作者自述"逼近 SeeDance"，视频里"哪些改进、哪些仍不足"（正文未逐条写出） | 头部模型是**融合/微调底座**而非原版；动作类 LoRA 按题材成组叠加 | A（简介级） | https://www.bilibili.com/video/BV1y8446DExi |
| ⑱ | B 站 UP「百声AI-BassionAI」 | 16 款加速 LoRA + 32 种加速渲染模式，"**正确搭配**"+ 自研 `H3 Accel LoRA Picker`（**按基座筛选**加速 LoRA） | 一键直出长视频 | 反证存在"加速 LoRA 与基座/模式错配"这一高频坑，才需要按基座自动筛 | A（简介级） | https://www.bilibili.com/video/BV1JF446GEgi |
| ⑲ | B 站 UP「丁丁喵不熬夜」 | 泛化多 LoRA 配比公式（Image/Qwen/Flux/Wan/LTX 的 人物+风格+加速 权重） | 给的是**图/其他视频模型**的经验值，非 H3 专项 | 「国风古风图（Qwen）：…**不推荐搭配加速 LoRA**」（同类也有推荐 0.2 加速权的） | B（非 H3） | https://www.bilibili.com/video/BV1r2LQ6oEyG |

**可复现性判定（我的判断，标注清楚）**
- **明确可复现（≥1 条完整参数）**：⑤ Manga Tone、⑪ PK Parasyte、⑫ HardGravy（但作者拒绝给 merge 公式 → 只能"下载即用"）、⑬ Alissonerdx combo、⑮ PR 的双 shift 说明。
- **方向明确但数值需自测**：①（1.2–1.7）、②（0.5）、④（6–8 步）、⑨（0.7）、⑩（0.5–0.7）。
- **只有态度/未测**：⑥ ⑦ ⑧ ⑲ → **不能当"叠不上"的证据**。
- **同一件事的两套相反处方**：① 说"风格被 turbo 稀释 → **往上抬**到 1.2–1.7"；②/③/⑥ 说"叠加后出 artifacts → **往下压**到 0.5 或干脆别叠"。两者并不矛盾，但必须分开处理：**"风格读不出来"→ 抬；"结构/脸崩"→ 降**（见 §4-④）。

---

## 4. 翻车归类（按根因，不是按现象）

### 4.1 AdaLN / 时序嵌入接口不兼容（最常见、也最"沉默"的根因）
- H3 pruned 底座把 2688 维 time-embedder + AdaLN 分支换成了共享 `adaln_t_table`（8 维）+ 逐 block 投影。**加速 LoRA（尤其 larryvrh/lightx2v 系）的 AdaLN 分量是为满血模型训的**，在 pruned 底座上不能直接相加：Comfy-Org/ComfyUI 的 PR #15353（**已 closed**，未并主干）、`ComfyUI-MiniMaxH3` 的 loader 都要求先"bake 成 complete pruned LoRA"（否则报 *"Bake the original 2688-dim AdaLN LoRA into a complete pruned LoRA first"*）。→ 证据 ⑭⑮。
- 一旦走"多适配器合成"，AdaLN 必须用**同一张固定表**（`optimize_table: false` + `init_table: builtin:fl2va|ref2va`），才能线性叠加；用 ALS 逐个拟合的版本**只适合作单一适配器**。→ ⑭。
- 带音频训练的 LoRA 还会撞 `final_layer.audio_out` 维度（32 vs 5376）。→ ⑯。
- 社区土办法：作者自备 "**Adaln lora fix node**"（⑪）——反证标准节点链上直接叠会出问题。

### 4.2 双 sigma / 双时钟：视频 shift 12 vs 音频 shift 3（或 5）
- 4-step Turbo LoRA 的官方语义是 **video sigma shift = 12、audio sigma shift = 3**；用单体单 schedule 采样器在低步数下会**把音频过采样到失真/破音**。→ ⑮；manga 配方里则写 **audio sigma shift 5**（⑤），PK Parasyte 又提"5 audio shift 有时更好用"（⑪）。
- 工程含义：**叠加速件后音频是最先坏的一环**，且它不会在画面上报警。本项目若保留加速件 + 风格 LoRA，音频 shift 必须是独立可配项，不能沿用视频 shift。

### 4.3 蒸馏件的 sigma 轨迹 vs 全量风格 LoRA 的"高步数需求"
- 风格 LoRA 常按 20–30 步全量轨迹训练（③ 明确"≥30 steps without Turbo"；④ "20 steps without turbo"；⑦ 20 steps / euler beta57；⑤ 独立档 14 steps），而 turbo 是 4–8 步蒸馏轨迹。**两者对"第 t 步应该长什么样"的预期不同**：低步数下风格 LoRA 的贡献被压缩成"色彩/质感偏移"，运动与细节则被蒸馏先验接管。
- hoodtronik 四条风格 LoRA（70s Horror / CinemaGrade / 90s Indie / Cyber-goth）的**训练 shift = 0.6667**（模型卡原文），与 turbo 采样常用的 **12/3、6/3** 不是同一套约定 —— 这解释了为什么"图训风格 LoRA 在 turbo 下要么过淡、要么一抬就过曝"。（**此段"shift 不一致→强度两难"属于我的推断，不是作者原话**。）

### 4.4 强度过高 / 方向搞反
- 现象分两类，处方相反：
  - **风格读不出来（被 turbo 稀释）** → 抬：⑧ 的 1.2–1.7。
  - **结构崩坏、形变、morphing、脸糊** → 降：② 的 0.5 与"lower the LoRA strength first"；⑨ 的 0.7。
- 经验阈值（社区口径，非 H3 专属标定）：单 LoRA 裸跑 1.0；**双 LoRA 起手 0.5–0.7 各一**（⑨⑩）；三件以上（加速+风格+运动）先各 0.5 再逐项加。

### 4.5 采样器 / 调度器绑定，换加速件就要换采样链
- 不同加速件各自绑 sampler/scheduler：lightx2v 常 `er_sde/res_multistep + simple`（⑪ 汇总页）、dmad 用 `er_sde/lcm`、manga 叠 turbo 用 `euler/beta`、Pika 官方口径是**固定 lcm + 固定 sigma 串、不能接 SigmaShift**（背景已确认）。**"叠 LoRA"实际上等于"叠 LoRA + 改采样链"**，只换权重不换采样器是最常见的"看起来像没生效"。

### 4.6 参考通道 / 引导通道互相打架
- H3 有两套条件：native reference（`MiniMaxH3ReferenceToVideo`）与 guide latents（`MiniMaxH3AddGuide`，与生成网格共享时空栅格）。Alissonerdx 的 guide-latent 类 LoRA 明确要求走 guide 通道，并把 stack 写成 `ref2va + turbo + P-H3-Image + task LoRA @ 8 steps BasicGuider`（⑬）。把 guide-latent LoRA 当普通风格 LoRA 挂到 native ref 上，等于"没喂对通道"。

### 4.7 重复加载 / 双重适配
- 「Load only turbo + motion LoRA；**do not load the adapter again**」（⑬）：训练 adapter 已被 rank-concat 进 LoRA，重复加载会造成双倍强度与显存浪费。同理，**同一角色/风格 LoRA 同时以"合并版"和"原版"进链**是隐形翻车（表现为过曝/脸崩，容易被误判为 strength 太高）。

### 4.8 显存与 rank
- 真实体积跨度：2.57 MB（滑块）→ 68–300 MB（常见风格）→ 591 MB–1.2 GB（fp32/rank32+）→ 2017.76 MB（PK Parasyte，bf16）。叠 2–3 个 1 GB 级 LoRA + 33B 主干 + Qwen3-VL 文本编码器，**显存是第一道物理门**；这与"能不能叠"是两件事，需分开评估。

---

## 5. 「无法核实 / 只有传闻」清单 + 漏检声明

### 5.1 只确认存在、参数未核（D 级，**不得引用其数值**）
- Tensor.Art：`MiniMax Collection - combat_fight_motion`（id `1038868741745603451`）、`MiniMax Collection - worship_it`（id `1038412628029926907`）。仅由搜索索引给出标题，**页面抓不到**（tensor.art / www / test-a / tensorart.* 全部 connect timeout），base、strength、是否给 ComfyUI 用法**全部未核实**。另有同类命中 `MiniMax H3 NSFW Unlocked`（id `1046775568231622440` / `1050555566801342152`）、`F4C3SPL4SH Cumshot`（id `1051035402695091131`）——同样只有标题。
- Civitai 上 **`Minimax H3 Turbo LoRas` 的 113 条评论**、各风格 LoRA 页评论、`Photorealistic Image Generator` 等页的 0 条/少量评论：**全部未抓取**（见 §0）。这些很可能是"叠加速件"最真实的一手反馈，本次缺失，属**明确漏检**。
- Civitai 文章侧：抓到并核过 3 篇（`Wool World on MiniMax H3: style LoRA settings` #35613 为**训练配方**、`4 speed-ups tested on the same seed` #38081 为**加速件横评（EasyCache/TeaCache/3-step add-on，无风格 LoRA）**、`Training a LoRA from images using Fizgig` #35846 为**训练流程**）。**没有一篇 Civitai 文章是"风格 LoRA × 加速 LoRA"的专项实测**——这是本次最大的空白，不是我没找到就是真的没有。
- LiblibAI：站点可达但搜索接口 500（需登录/签名），**0 条**，不能说"LiblibAI 上没有"。
- ModelScope：站内搜索接口 404，只有 `Alissonerdx/MiniMax-H3-ComfyUI` 一条经 seemts 索引定位到；**其他中文 LoRA 未枚举**。

### 5.2 不可达（整站/整节缺失）
Reddit（r/comfyui、r/StableDiffusion）、X、Google、DuckDuckGo、知乎（403）、小红书（302 登录）、微信公众号正文（反爬壳，仅 4 KB）、`raw.githubusercontent.com`、`huggingface.co`、CivArchive。→ **英文社区一手实测在本次盘点里基本为零**，全靠 Civitai 作者自述 + B 站中文社区 + GitHub 机制证据顶住。

### 5.3 传闻 / 未证实（**一条都没收录**，这里列的是"看起来像结论但证据不足"的说法）
以下说法我在页面/标题里**看到过影子**，但没有原文支撑，故**不作为结论**：
1. 「H3 的加速 LoRA 与风格 LoRA 不能共存」——**不成立的反例已有多条**（§3-⑤⑬⑰），但反方向的失败报告缺失，无法量化失败率。
2. 「叠加速件必然烧字幕 / 音轨劣化」——只有机制侧证据（⑮ 的"音频过采样→失真/破音"）与背景里 Pika 的固定 sigma 约束，**没有一条"叠风格 LoRA 之后字幕被烧"的原文**，不能归因到"叠加"。
3. 「强度必须 ≤0.6」——只有 ②（turbo+注意力量化场景）与 ⑨⑩（双 LoRA）支持，① 明确要求 >1.2。**不能当通则。**
4. 「图训风格 LoRA 在 H3 上会退化运动」——未见任何原文对立面（无人做过视频 LoRA vs 图训 LoRA 的同 seed 对照）。

### 5.4 复查指引
- Civitai 元数据可用 `https://civitai.red/api/v1/models/{id}`、`?types=LORA&baseModels=MiniMax%20H3&sort=Most%20Downloaded`（带 cursor 分页，本文扫了前 200 条）。
- 若要补评论区，需要拿到新站的 tRPC 过程名（`trpcState` 里只有 model 查询；页面 chunk 只暴露 entity 枚举 `commentV2/commentV3`），或直接用登录态浏览器。
- B 站搜索 `https://search.bilibili.com/all?keyword=…` 的 SSR HTML 里带 BV 号 + 标题；视频详情页 SSR 里有 `desc`，但**没有字幕/转写**。
