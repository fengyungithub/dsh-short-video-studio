# MiniMax H3 风格 LoRA：社区盘点 + 「保留加速 LoRA 的多 LoRA 叠加」方案研究

> 调研时间：2026-11-10 · 快照 `fcfb607`（插件 1.19.0）· 本机 ComfyUI **0.44.0**（`localhost:8188`）
> 子报告（本目录）：
> - [`hf-and-official.md`](./hf-and-official.md) — HF Hub / 官方仓 / 聚合清单侧（41 条风格·运动·相机 LoRA + 12 条增强件）
> - [`civitai-and-cn.md`](./civitai-and-cn.md) — Civitai / Tensor.Art / ModelScope / B 站侧（18 条 + 19 条叠加证据）
> - [`architecture.md`](./architecture.md) — 代码级落点分析（file:line、三方案、MVP 步骤、验收清单）
> - [`cinematic-shortlist.md`](./cinematic-shortlist.md) — **「电影感」专项清单**（对应 `cinematic-live-action`，含首推权重与验证顺序）
>
> 证据分级沿用子报告口径：**A**=作者原文给「配置+结果」；**B**=只给态度/警告；**C**=第三方代码/PR/issue 机制证据；**D**=只确认存在、参数未核。

---

## 0. 结论（先看这 6 条）

| # | 问题 | 结论 |
|---|---|---|
| 1 | 社区有 H3 风格 LoRA 吗？ | **有很多，且已成生态**：HF 侧 41 条（风格/美学/质量 22 + 运动/相机/视角 19）、Civitai 侧 18 条、另有 110 条级合集仓库 5 个。但**体积小（68–600 MB）、几乎全是个人单卡小训**，质量方差大。 |
| 2 | 能加进现在的工作流吗？ | **能，而且清单层今天就已经支持**：`modes.<tier>.loras` 本来就是数组，`resolveModel()` 按序串 `LoraLoaderModelOnly`。实测验证见 §3.1（零代码改动即可编译出「加速 + 风格」双 LoRA 链）。 |
| 3 | 能保持原来的加速 LoRA 吗？ | **能**。社区有 9 条正向原话 + 1 条配方级证据表明「风格/运动/相机 LoRA + turbo 蒸馏 LoRA」可同挂；LoraLoaderModelOnly 官方文档亦明写「Multiple LoRA nodes can be linked together」。但**加速件家族分类决定可行性**（见 §4.1：turbo/PDD 可叠，Pika 6 步/SMD 官方禁叠）。 |
| 4 | 最大风险是什么？ | **不是接线，是数值基座**。多张卡片指出：把「在 bf16/fp8 上训的 LoRA 挂到 `int8_convrot`（rotated basis）底座」会**不报错地**加载，然后产出融脸/融肢/物体消失。本项目底座正是 `*_pruned_int8_convrot`。→ 必须做 §6 的「strength=0 归零诊断」。 |
| 5 | 推荐怎么落？ | **C-lite + B2**：选择面复用既有 `settings.style`（7 个 id 已在画布配置、且已在 `BREAKING_FIELDS` ⇒ 换风格自动作废批准），执行面在引擎里注入 `job.extraLoras`（有 `$model` 哨兵就追加链尾，PDD 无哨兵则回退到 `BasicGuider.model` 喂线前）。**阶段一 5 个文件、0 个 workflow JSON、0 行 UI**。 |
| 6 | 现在就该写代码吗？ | **不**。先用 **0 代码 + 3 支候选权重**做完 §6 的三级验证（尤其 int8_convrot 归零诊断），再决定要不要投这 2–3 人日。理由：决定性未知量是「叠上去到底掉不掉画质/音质」，而它**不需要改任何代码就能测**。 |

**一句话**：**技术上早就通了，真正的未知量是「画质/音质代价」；而那个代价可以零代码先测出来。**

---

## 1. 这个特性的定位：风格 LoRA 只能是「第三条增强通道」，不能替代现有 7 套风格

现在的风格是靠两条通道落地的（`architecture.md` §2）：

| 通道 | 载体 | 现状 |
|---|---|---|
| ① 提示词风格锁 | 每次生成的 prompt 尾部（`skills/story-short-generator/references/styles/<id>.md`） | 生效 |
| ② 参考图 | 角色卡/场景卡本身按该风格生成；`style:` 资产是**图片**型锚点 | 生效 |
| ③ LoRA | — | **不存在**；且 `settings.style` 在渲染路径**从不被读取**（全仓仅 `lib/index.js:795` 一处 normalize） |

**为什么不能替代**：本插件内置 7 套风格，社区权重对不上 3 套 ——

| 内置风格 id | 社区可用权重 | 状态 |
|---|---|---|
| `anime-cel` | 2D Anime Style（akhaliq，`2danime`）、INBT Cel Style、Real 2 Anime、Anime 2 Realism | ✅ 覆盖好 |
| `cinematic-live-action` | Cinematic Realism V0.1（`DY`，0.7/高动态 0.5）、fal Realism People（`r34l1sm`）、Cinematic V2（0.85）、Digicam Realism Improve | ✅ 覆盖好 |
| `pixar-3d` | 3D Animation Style（`3dsrx`，0.8/1.0）、Claymation（`claymation`，0.8–1.0） | 🟡 近似（「3D 动画/黏土」≠ 皮克斯），无专版 |
| `ghibli-2d` | STUDIO 1939（`gulliv3r,`，黄金时代手绘）、Looping Sketch Anime（0.75–1.25）、Watercolor（Civitai）、Oil Painting | 🟡 近似（无吉卜力专版） |
| `ink-wash-oriental` | **无专版**；Civitai 有 SumiInk（作者明确说「用 turbo 会降质量，要 ≥30 步无 turbo」）；中文社区的「水墨」作品是**参考图 + prompt** 做出来的，不是 LoRA | ❌ 缺失 |
| `comic-halftone` | **无专版**；Komikku 是后期漫画分格节点，不是风格 LoRA | ❌ 缺失 |
| `guofeng-xianxia` | **无专版** | ❌ 缺失 |

⇒ **产品结论**：风格 LoRA 是**可选的第三条增强**（挑得到权重就挂），不是风格系统的新底座；4/7 有候选、3/7 没有，提示词锁 + 参考图必须继续作为兜底。

---

## 2. 社区清单精要（完整表见两份子报告）

### 2.1 最值得先试的 8 条（按「与本项目的匹配度」排序，不是按热度）

| 名称 | 直链 | 体积 | 基座 | 推荐配方 | 为什么排这里 |
|---|---|---|---|---|---|
| **Jojocodex Camera Motion** | [HF](https://huggingface.co/Jojocodex/minimax-h3-Camera-Motion-lora) | 155 MB ×2（`_pruned`） | 未公开（作者要求 **pruned + int8 + convrot** 底座） | strength 0.8–1.0 | **唯一明确要求与我们同款量化底座**的一支；权重本身是 pruned 版 |
| **Jojocodex Spatial Physics** | [HF](https://huggingface.co/Jojocodex/minimax-h3-spatial-physics-lora) | 155 MB（2 文件均 `_pruned`） | 未公开 | strength 0.8–1.0，rank16 | 原话「与 MiniMax-H3 Turbo 加速 LoRA **兼容，可叠加使用**」+ pruned 权重 |
| **akhaliq Real 2 Anime** | [HF](https://huggingface.co/akhaliq/Minimax-H3-ref2v_Real_2_Anime) | 155 MB | **Ref2VA**（与我们 ref2v 同变体） | `r2anime style` 领句；strength 1.0（1.25–1.5 加强，>2.0 身份崩）；demo 1024×576 / 124f / **20 步** | 同变体 + 明确「model-only、never merged」+ 给了 20 步基准 |
| **TuTu_1018 电影感 V1.0（剪枝通用）** | [Civitai](https://civitai.com/models/2937713) | 296 MB | 未公开（声明**剪枝通用**） | 0.7（高动态 0.5）；**无触发词** | **唯一声明剪枝底座通用**，且宣称抑制自动切镜/肢体变形/高动态拖影 → 详见 [`cinematic-shortlist.md`](./cinematic-shortlist.md) |
| **akhaliq 2D Anime Style** | [HF](https://huggingface.co/akhaliq/MiniMax-H3-Anime-2D-Style-LoRA) | 155 MB | FL2VA | `2danime`；0.8–1.0；**挂 `fl2va_pruned_int8_convrot`** | 训练底座就是 **int8_convrot** ⇒ 归零诊断的最佳样本 |
| **mu_sette Manga Tone** | [Civitai](https://civitai.com/models/2930172) | 592 MB fp32 | 未公开（rank32/2000 步） | 独立：res_multistep/simple 14 步；**配 turbo：euler/beta 8 步（ref2v）或 4 步（fl2v）+ audio sigma shift 5** | **唯一给了完整 turbo 配方的风格 LoRA**（A 级） |
| **KennethFal vh5tape** | [HF](https://huggingface.co/KennethFal/vh5tape-vhs-lora-minimax-h3) | 131 MB ×2（含 `-comfyui`） | FL2VA | ≈20 步、shift 12/3、strength 1.0（**叠 turbo 时降到 0.4–0.6**） | 叠加行为描述最细的一条；同时是 int8_convrot 警告的来源 |
| **JOKER141 Motion Continuity Repair** | [HF](https://huggingface.co/JOKER141/MiniMax-H3-General-Motion-Continuity-Repair) | 155 MB ×2 | 未公开 | 单独 ≈0.9；配 Combat 0.5–0.7；二采 0.2–0.3 | 与本项目「硬切 + 逐镜」痛点直接相关（修亚秒级掉链/突然慢动作） |
| **akhaliq Claymation** | [HF](https://huggingface.co/akhaliq/MiniMax-H3-Claymation-Style-LoRA) | 155 MB（8 检查点） | FL2VA | `claymation`；0.8–1.0；挂 `fl2va_pruned_int8_convrot` | 同上，int8_convrot 训练底座样本；⚠️ 卡片自述「训于静帧，质感会迁移、逐格节奏不会」 |

> 其余值得知道的名字：Civitai 的 Cinematic V2 / Cinematic Look（0.7–0.85）、Bullet Time（**叠 turbo 要降到 ~0.5**）、Technicolor（**叠 turbo 要抬到 1.2–1.7**）、SumiInk（**明确劝退 turbo**）；HF 的 Looping Sketch Anime（叠 turbo 要**抬**强度）、STUDIO 1939、Insta/TikTok Aesthetics、Facial Realism CloseUp（「4–6 步 Fast + 本 LoRA」使用示范）。
> 合集仓库（浏览用，未逐条核）：`EllaPriest45/MinimaxH3_Styles`（110 条）、`EllaPriest45/MinimaxH3_Actions`（359 条动作/表情）、`Alex995647/loras-minimax-h3`、`Alissonerdx/Minimax-H3-ComfyUI`（ref2va 编辑类全家桶，许可逐资产不同）。

### 2.2 生态现状的三个硬事实

1. **没有一条是「为短剧生产」训的**：全是单卡个人小训，68 MB（rank≈8 图训）→ 600 MB 为主，质量方差大，绝大多数没给视频级参数。
2. **叠加还没形成共识配方**：18 条 Civitai 风格 LoRA 里只有 **1 条**给了完整 turbo 配方（Manga Tone），1 条给了强度补偿（Technicolor），其余是「未测 / 未提 / 劝退」。Civitai 上**没有任何一篇**「风格 LoRA × 加速 LoRA」的专项实测文章。
3. **强度方向是两套相反处方**（不矛盾，要按症状分）：风格被 turbo 稀释 → **抬**（1.2–1.7）；结构/脸崩/morphing → **降**（~0.5）。

---

## 3. 现状：清单层早就支持多 LoRA（本人实测，非推测）

### 3.1 结构性验证（零代码改动，脚本见附录 A）

用真实 `buildGraphFromManifest()` 编译「加了一条风格 LoRA」的 Pika 清单，输出：

```
LORA 1000 {"model":["1",0],          "lora_name":"pika_h3_flex_ref2va_v1_bf16.safetensors","strength_model":1}
LORA 1001 {"model":["1000",0],       "lora_name":"h3_style_claymation.safetensors","strength_model":0.7}
guider.model -> ["2b",0]
```

⇒ **只需在清单里多写一条 `modes.<tier>.loras`，链就自动串起来**（加速在前、风格在后，各自独立 strength），`validateManifest` 通过。

### 3.2 但有一个会「静默失效」的坑（本次实测发现）

同一份逻辑套到 **PDD 清单**上：`validateManifest` **通过**、`buildGraphFromManifest` **不报错**、**LoRA 节点数 0** —— 因为 PDD 家族 10 份清单整份图**没有 `$model` 哨兵**（`2.model = ["1",0]` 硬连线），而 `resolveModel()` 在无哨兵时直接 `return null`（`lib/manifest.js:618`）。**配置了但完全没进图，且不告警。**

这直接决定了实现方案：**不能靠「在 JSON 里加一条 loras」**，否则 PDD/2K 家族会安静地不生效。

### 3.3 五条模型链路的接线（决定风格 LoRA 插在哪）

| 家族 | 模型链 | `$model` 哨兵 | 风格 LoRA 落点 |
|---|---|---|---|
| 标准 fast / balanced / quality | `1 → [加速] → 2 SigmaShift → 7 guider` | ✅ 节点 2 的 `model` | 与加速同链，加速在前 |
| 原生块稀疏 / solattn | `1 → [加速] → 2 → 2b BlockSparseAttention → 7` | ✅ 节点 2 | 同上 |
| **Pika（6 步 DMD）** | `1 → [pika] → 2b → 7`（**无 SigmaShift**） | ✅ 节点 2b | 可叠，但 Pika 官方**禁止再叠 turbo**（见 §4.2） |
| **PDD（8 步蒸馏节点）** | `1 → 2 SigmaShift → 2a PDD → 2b → 7` | ❌ **无** | 必须改连线**或**走引擎回退（推荐后者） |
| 重生成 `regen2k` | `… → 9 → 15 guider` | ❌ 无 | 另一条能力路径；**唯一会「洗掉」风格的交付路线** |

---

## 4. 叠加可行性：机制层结论

### 4.1 关键：先把「加速件」分类，再谈能不能叠

| 加速件家族 | 本质 | 与风格 LoRA 共存？ | 证据 |
|---|---|---|---|
| **lightx2v turbo 4/8 步**（本项目 fast / balanced） | 蒸馏 LoRA，改的是采样轨迹 + 部分时间嵌入 | **可叠**（社区 5+ 条原话；本项目 fast 档就挂在 int8_convrot 上跑通了） | A：vh5tape「drop to 0.4–0.6」；spatial-physics「兼容可叠加」；CrossView「8 steps with the DMD 8-step turbo LoRA」配方；Looping Sketch「可抬强度」 |
| **alibaba-pai PDD Acc 8 步**（本项目 balanced 备选） | **时间嵌入/step-table 类**蒸馏（不是普通 LoRA，节点自持 head bank） | **证据为零**（无人组合过）；机制上「普通风格 LoRA 可叠」有间接支持 | C：awesome 清单「time-embedding LoRAs (DMAD, PDD-style turbo) do not fit — **plain style/character LoRAs stack fine**」 |
| **Pika H3 Flex 6 步 DMD** | 固定 lcm + 固定 sigma 串的 DMD 蒸馏 | **官方禁叠 turbo/Lightning**；风格 LoRA 未表态 | B：本项目 `pika-h3-flex-assessment.md` §9 已记「互斥」 |
| **SMD / Lightning 蒸馏** | on-policy 蒸馏 | **明确禁叠** | 「⚠️ Do not stack H3 Lightning or Turbo LoRAs on top」 |
| **8-step 全量 transformer（AdaLN 表烘进权重）** | 整模型 | 风格可叠、时间嵌入类不可 | 「plain style/character LoRAs stack fine」 |

⇒ **可实现范围**：`fast(turbo4)` / `balanced(turbo8)` / `quality(纯 base 20 步)` **都可以**；PDD 需实测（§6-Q3）；Pika 档建议不挂。

### 4.2 风格 LoRA 的「训练域」与我们的档位错配

社区风格 LoRA 绝大多数在**全量轨迹（20–30 步）**上训，而 turbo 是 4/8 步蒸馏轨迹 —— 低步数下风格只剩「色彩/质感偏移」，运动与细节被蒸馏先验接管（C 级：Civitai 3 条作者自述「≥30 步不用 turbo 才到高质量」「20 步无 turbo 最佳」）。

| 我们的档位 | 步数 / 采样 | 对风格 LoRA 的适配性 |
|---|---|---|
| `fast` | 4 步 / 832×480 / 544p 域 | **最差**（训练域外 × 蒸馏轨迹 + 分辨率域外）→ **建议不挂** |
| `balanced` | 8 步 / 1344×768 / 768p 域，shift 6/3 | 中（Manga Tone 给了这个档的现成配方思路） |
| `quality` | 20 步 / 1344×768 / 纯 base，无 LoRA | **最好**（与社区训练域一致）→ **首个落地档** |

### 4.3 反向证据（必须正视）

1. **数值基座风险（最高优先级）**：vh5tape 卡片明写 `*_int8_convrot`/nvfp4/w4a8 是 rotated basis，LoRA「loads without any error and then produces warped faces, melting limbs and disappearing objects」，并给了 **strength=0 归零诊断法**；NaughtyTimes 卡片说 pruned 底座丢了 `adaln_proj` → 依赖它的 LoRA 变弱。
   **反例（所以不是绝对禁忌）**：Claymation / 2D Anime（训于 `fl2va_pruned_int8_convrot`）、Camera Motion / Spatial Physics（发 pruned 权重、要求 pruned+int8+convrot 底座）、CrossView（训于 INT8 ConvRot）、360 Orbit（训于 pruned int8 ConvRot）→ 判据应是**「它的训练底座是否与我们同款量化格式」**。
2. **AdaLN 接口**：pruned 底座把 2688 维 time-embedder 换成共享 8 维表；加速 LoRA 的 AdaLN 分量不能直接相加，多适配器合成必须共用固定表（`optimize_table:false`），带音频训练的 LoRA 还会撞 `final_layer.audio_out`（32 vs 5376）。→ 说明**「能加载」≠「语义正确」**，必须看图。
3. **视频/音频双 sigma**：video shift 12 / audio shift 3（风格侧配方有写 5 的）；音频是最先坏、且**画面不报警**的一环。✅ 我们架构里 `MiniMaxH3SigmaShift` 本来就把 video/audio shift 分开设置，这一条我们是先天正确的。
4. **采样器绑定**：「叠 LoRA」实际等于「叠 LoRA + 改采样链」；只换权重不换采样器是最常见的「看起来没生效」。Pika 档还额外锁死 lcm + 固定 sigma 串。
5. **运动类互叠会打架**：「Stacking with Combat Base V2 / Motion Continuity Fix / other strong motion LoRAs may introduce conflicting motion priors」。→ 同时最多一支配件类 LoRA。

---

## 5. 实现方案：C-lite + B2

### 5.1 三方案对比（详见 `architecture.md` §3）

| 维度 | A. 每风格一份清单 JSON | B1. 声明 `style_lora` 资产槽 | **B2. 引擎注入 `job.extraLoras`（推荐）** |
|---|---|---|---|
| 改 JS | 否 | 是 | **是（2 文件 ~60–90 行）** |
| 改 JSON | 是（7 风格 × 变体 ≈ 14 份起，全覆盖 ≈210 份） | 是（42 模板 + 55 产物 + 2 处断言） | **否** |
| 改 UI | 否 | 否（资产槽自动渲染） | **否** |
| 风格 × 加速件组合 | **互斥**（策略每档只能选一个实现） | 可叠 | **自由叠加** |
| 单镜 override | 不支持 | 不支持 | 支持（工具参数） |
| 换风格是否作废旧批准 | **不作废**（走本机 cfg，混版风险） | 不作废 | **作废**（复用 `settings.style`，在 `BREAKING_FIELDS` 里） |
| 回归风险 | 中（要改 `verify-h3-variants`） | 中 | **低（无风格时编译图逐节点不变）** |

> A 保留作**兜底**：某个风格 LoRA 训练域与现有 shift/分辨率天然不兼容、必须独立配图时走它。

### 5.2 阶段一 MVP（5 个文件、0 JSON、0 UI）

| 文件 | 改什么 |
|---|---|
| `lib/manifest.js` | `resolveModel()` 支持 `job.extraLoras`：有哨兵→追加链尾；无哨兵→回退到 `BasicGuider.model` 喂线前插节点并重定向；`file` 空或 `strength<=0` **不建节点**；都找不到→**抛错**（fail-closed） |
| `lib/index.js` | `getCfg()` 加 `styleLoras` 映射；`resolveStyleLora()`（显式参数 > 项目 `settings.style` > 无）；`buildRenderGraph` 透传；`runRender` 记账（`styleId/styleLora/styleLoraStrength`）+ 告警；工具加 `style_lora` / `style_lora_strength` / `style`（**不进 required**） |
| `scripts/smoke-style-lora.mjs`（新） | 8 个纯图编译用例（标准/Pika/PDD 回退/空槽=基线逐节点相等/strength 落值/全部清单注入不抛错） |
| `scripts/e2e-tier-render.mjs`（改） | 加 `--style-lora` / `--style-strength` / `--style`，两臂同 seed 对照 |
| 本文档 | — |

**验收硬标准**：`smoke-manifest` / `verify-h3-variants` / `smoke-tier-resolution` / `smoke-tools` / `smoke-config-gate` / `smoke-shot-gate` / `smoke-approval-gate` **全部零改动全绿**。任一条要改 ⇒ 方案滑向了 A/B1，应回退。

### 5.3 配置形状（阶段一唯一新增的「库」）

```jsonc
// ~/.dsh/dsh-short-video-studio.json
{
  "styleLoras": {
    "anime-cel":             { "file": "h3_style_anime2d_v1.safetensors", "strength": 0.70,
                               "base": "fl2va_int8_convrot", "steps": 20, "note": "akhaliq/2D-Anime-2D, card 0.8–1.0" },
    "cinematic-live-action": { "file": "h3_style_cinematicrealism_v01.safetensors", "strength": 0.65, "note": "触发词 DY，高动态段 0.5" },
    "ink-wash-oriental":     { "file": "", "note": "未找到专版权重：留空 = 不挂，退回提示词锁" }
  }
}
```
- 未配置映射但 `settings.style` 非空 → **warning**（不报错，存量项目不能因此变红）。
- 风格 LoRA 的库只能落配置文件/清单槽：资产库的 `style` 是**图片**类型，没有 lora 类型（`lib/assets.js:27,31-34`），不能复用 `asset_list`/`asset_ingest`。

### 5.4 阶段二（按需，不要提前做）

① 设置页映射编辑器（`lib/client.js` +~40 行）；② 声明 `style_lora` 资产槽（97 JSON + 2 处断言）；③ **`delivery=regen2k` 必须透传风格**（`lib/index.js:4138/4150`），否则 2K 成片比草稿少一整个风格 —— 未接前，带风格项目应禁用该路线。

---

## 6. 验证计划（**建议在写代码之前先做这个**）

### Q1（0 成本、决定性）strength=0 归零诊断 — 判「数值基座」是否容得下这条 LoRA

对每支候选权重：**同 seed / 同 prompt / 同参考图**，跑两臂 ——
`A: turbo 加速 LoRA（现状）` vs `B: turbo + 风格 LoRA @ strength 0.0`。
- B 与 A **像素级基本一致** → 该 LoRA 与本 base 的加载/合并路径干净，可以继续。
- B **就糊/变形/融脸** → 是「量化→合并→重量化」往返损伤，**直接放弃该权重**（与风格无关，抬/降 strength 都救不了）。

> 依据：vh5tape 卡片原文给出的诊断法。这是**唯一**能在不投入代码的前提下，判定「整条路线对这个 base 是否成立」的实验。手工做只需在 ComfyUI 里多插一个 `LoraLoaderModelOnly`（strength 0）。

### Q2（单镜 A/B）strength 扫描 × 档位
- 臂：`0 / 0.4 / 0.6 / 0.8 / 1.0` × `quality(20步)` 与 `balanced(8步)`；Pika 档单独一臂（预期劝退）。
- 固定：同 seed、同 prompt、**单视图角色卡**、`length=124`、同 ratio。
- 指标（照 `docs/minimax-h3-acceleration-lora.md:285-291` 口径）：① 单镜墙钟（`Prompt executed in`）② 峰值显存 ③ 首/中/末帧像素 diff ④ **音轨**（`extract_audio` 抽音：对白可辨、噪声地板不升）⑤ 字幕可读性（`burned-in` 镜）⑥ `checks.style` 逐臂落 pass/fail。
- 通过线（建议）：达到「风格可辨」的最低 strength 且音轨主观不降、字幕仍可读、单镜耗时增幅 **< 10%**。

### Q3（机制未知项）PDD 路径能否叠风格
用引擎回退插入点（LoRA 落在 `2a PDD → 2b → guider` 的末端），`partition_check=error` 跑一镜：
- 不报错且画质正常 → PDD 与风格可共存，`10.sigmas` 仍取 `2a`（PDD 训练网格）不受影响。
- 报指纹/分区错 → 改成「插在 `SigmaShift` 之前」（`2.model → ["$model",0]`，每份 PDD 清单 1 字段）。

### Q4（整片一致性）一条续接链内必须同风格
链式续接用上一镜 latent 逐帧钉住；引擎**不校验** LoRA 一致性 ⇒ 一镜挂了、一镜没挂会在接缝处风格跳变，且门 3 只看单镜抽帧。规则：**项目级选风格（天然一致）**；若做单镜 override，必须禁止跨风格续接。

### 建议的首轮候选（3 支，合计 ~465 MB，全部是 pruned 权重且底座要求与我们同款）

| # | 权重 | 用途 | 为什么选它 |
|---|---|---|---|
| 1 | `Jojocodex/minimax-h3-Camera-Motion-lora`（`_pruned`） | Q1 归零诊断（机制最干净） | 作者明确要求 **pruned + int8 + convrot** 底座 |
| 2 | `Jojocodex/minimax-h3-spatial-physics-lora`（`_pruned`） | Q2 强度扫描（有叠加原话） | 原话「与 Turbo 兼容，可叠加使用」 |
| 3 | `akhaliq/Minimax-H3-Anime-2D-Style-LoRA` 或 `akhaliq/Minimax-H3-ref2v_Real_2_Anime` | 真实「风格」样本（前者训于 int8_convrot，后者与 ref2va 同变体） | 底座/变体至少命中一个 |

> 权重需放到 ComfyUI 主机的 `models/loras/`（本机 `localhost:8188` 的 0.44.0 实例）；当前该目录**没有任何风格 LoRA**（已用 `/object_info/LoraLoaderModelOnly` 枚举确认）。

---

## 7. 风险与「明确不要做」

| # | 风险 / 反模式 | 处理 |
|---|---|---|
| R1 | `int8_convrot` × bf16 训练的 LoRA → 静默融脸 | Q1 归零诊断；优先选「训练底座 = pruned int8_convrot」的权重 |
| R2 | AdaLN 接口不兼容（多适配器/带音频训练） | 优先选「model-only、不 merge」的权重；带 `audio_out` 的会直接报维度错（可快速识别） |
| R3 | 加速件稀释风格 / 结构崩坏 | 两套处方分开用：读不出来→抬（≤1.7）；崩坏→降（≥0.5） |
| R4 | 音频劣化且画面不报警 | Q2 必听音轨；保留 video/audio 双 shift 独立可配 |
| R5 | 显存（base 已 ~19.5 GB，再叠 2–3 个 GB 级 LoRA） | 只挂 1 支风格件；同时最多一支配件类（运动/相机）LoRA |
| R6 | 把风格做成清单槽位刷 97 JSON | 不要（方案 B1 放阶段二） |
| R7 | 给 `fast` 档挂风格 | 不要（4 步 + 544p 双域外）；首个落地档 = `quality` |
| R8 | 给 `Pika` 档挂 turbo/风格 | 不建议（官方禁叠 turbo、锁死 lcm + 固定 sigma） |
| R9 | 带风格项目用 `regen2k` | **禁止**，直到透传落地（会洗掉风格） |
| R10 | 同时挂多支强运动 LoRA（wushu + combat + gunfu…） | 不要（社区明确警告 motion prior 冲突） |
| R11 | 许可 | H3 base 受 MiniMax-H3 Community License；社区风格 LoRA 许可各异（Civitai `allowCommercialUse` 多为 `RentCivit`）→ 商用前逐条核，并把来源/许可写进配置 `note` |

---

## 8. 空白与未决（诚实清单）

1. **零证据**：没有任何风格 LoRA 卡片提到 **PDD** 或 **Pika Flex**；也没有「`pruned_int8_convrot` + PDD + 风格 LoRA」三者组合的任何案例 → Q3 只能自己测。
2. **英文社区一手实测缺失**：Reddit / X / Civitai 评论区（tRPC）本次全不可达，靠作者自述 + B 站 + GitHub issue 顶住。
3. **Tensor.Art 全站不可达**（仅 4 个条目名+id，参数全未核）；LiblibAI 搜索 API 500、ModelScope 站内搜索 404。
4. **本地未做生成实测**：权重不在本机（`models/loras/` 无风格 LoRA），本文的画质/音质结论**全部来自作者原话与机制证据**，不是我们的实测。
5. **7 套风格里 3 套没有社区权重**（水墨 / 半调美漫 / 国风仙侠）。
6. **风格三通道如何对齐**（提示词锁 / 参考图 / LoRA）没有机制保证；三者不一致会出现「角色卡是皮克斯、视频是真人」→ 必须先端到端跑通 1 个风格再谈规模化。

---

## 附录 A · 本次的结构性验证（可复现）

```
# 1) 双 LoRA 链能否编译（Pika 清单 + 一条风格 LoRA）→ 通过
LORA 1000 {"model":["1",0],"lora_name":"pika_h3_flex_ref2va_v1_bf16.safetensors","strength_model":1}
LORA 1001 {"model":["1000",0],"lora_name":"h3_style_claymation.safetensors","strength_model":0.7}
guider.model -> ["2b",0]

# 2) PDD 清单 + 一条风格 LoRA → 通过校验、不报错、但 LoRA 节点数 = 0（静默失效）
== minimax-h3-ref2v-ctx-balanced-pdd-solattn.json validate true | loraNodes 0 []
== minimax-h3-ref2v-ctx-balanced-pika-solattn-solvae.json validate true | loraNodes 1 []
```
（脚本为临时探针，未入库；核心断言已写进 `architecture.md` §6.1 的 8 个用例。）

## 附录 B · 本机环境事实
- ComfyUI **0.44.0**（`/system_stats`），Linux / 540 GB RAM。
- `models/loras/` 现有 15 个文件，**全部是加速/其他模型**（lightx2v 4step/8step、fl2v 8step、PDD Acc-8Step、pika flex ×2、Flux turbo、LTX ×2、wan2.2 ×2 等），**没有任何 H3 风格 LoRA**。
- 本项目 H3 base 为 `*_pruned_int8_convrot`（ref2va / fl2va 各一），VAE 走 int8_convrot，故 §6-Q1 的归零诊断是**必做前置**。
