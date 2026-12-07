# 「电影感」类 H3 LoRA 专项清单（网络检索 + 卡片核对）

> 检索时间：2026-11-10 · 数据源：Civitai 镜像 API（`civitai.red/api/v1`，扫了 H3 全站按下载量前 100 条）、HF 镜像 API（`hf-mirror.com`）、作者原仓说明文件
> 所属总报告：[`README.md`](./README.md) · 对应内置风格 id：**`cinematic-live-action`**
> 注意：Civitai 官方站 `civitai.com` 本机不可达，元数据取自同构镜像 `civitai.red`；直链仍写 `civitai.com`。

---

## 0. 一句话

「电影感」是 H3 风格 LoRA **最拥挤、也最成熟的一个品类**（本机扫到 20+ 条相关条目，5 条以上下载量 3000–19000）。**首推 TuTu_1018 的「电影感 lora V1.0 正式版（剪枝与非剪枝通用）」**——它是唯一**明确声明剪枝底座通用**、**无触发词**、且宣称直接针对「自动切镜 / 肢体变形 / 高动态拖影」的一支；但它对 `int8_convrot` 与 `ref2va` 都没有声明，必须按总报告 §6 做归零诊断。

---

## 1. 四个「家族」先分清（它们的取向完全不同）

| 家族 | 代表 | 它在解决什么 | 对你的价值 |
|---|---|---|---|
| **① 真实电影质感（去塑料感）** | TuTu_1018（电影感 V1/V2/Look） | 光比、色彩层次、肤质、景深、氛围；宣称顺带稳定肢体、抑制自动切镜与拖影 | ⭐ **最匹配 `cinematic-live-action`**，也最贴短剧痛点 |
| **② 胶片/年代复刻** | 70s Horror、90s Indie、CinemaGrade（hoodtronik）、30s Technicolor、1980s Horror/Scifi、Nostalgic Cinema、Dark Cinematic | 特定影片年代/类型的色彩与颗粒 | 只适合特定题材，别当通用电影感 |
| **③ 写实人物/皮肤** | fal Realism People（550 likes）、Realism Slider（2.6 MB 滑块）、Facial Realism CloseUp、Photoreal Image Generator | 人脸真实度、皮肤高光、去油光 | 可与①叠加，但**同时只加一支** |
| **④ 电影感构图/多机位（非 LoRA）** | ethanfel `H3_Cinematic_Multishot_Coverage` | 一次生成 8 个机位的剪辑覆盖 | 不是 LoRA，但机制可抄（见 §5） |

---

## 2. 候选表（按「与本项目的匹配度」排序）

| # | 名称 | 作者 / 直链 | 体积 | 强度（原话） | 触发词 | 基座 | 剪枝/int8 声明 | 叠加速件声明 |
|---|---|---|---|---|---|---|---|---|
| **1** | **电影感 lora V1.0 正式版（剪枝与非剪枝通用）** | TuTu_1018 · [Civitai 2937713](https://civitai.com/models/2937713) | 295.8 MB | **0.7**（高动态 0.5；低噪 0.6 / 高噪 0.5） | **无**（正式版取消 `DY`） | 未公开（仅标 MiniMax H3） | ✅ 文件名明写「**剪枝与非剪枝通用**」 | 未提 |
| 2 | 电影感 lora 1.0 正式版（非剪枝版） | TuTu_1018 · [Civitai 2937734](https://civitai.com/models/2937734) | 591.1 MB | 同上 | 无 | 未公开 | ❌ 未声明（体积大 1 倍，疑含额外分量） | 未提 |
| 3 | Cinematic Look / 真实电影质感 V0.1（解决张量报错） | TuTu_1018 · [Civitai 2908686](https://civitai.com/models/2908686) · [HF 镜像 `kirk86413/cinema-h3`](https://huggingface.co/kirk86413/cinema-h3) · [HF 原仓 `orangesouth/MinimaxH3CinematicRealism`](https://huggingface.co/orangesouth/MinimaxH3CinematicRealism) | 147.9 MB | **0.7**，高动态降到 **0.5** | `DY` | 未公开 | ❌ 未声明（HF 原仓附 `注意事项.txt`：「模型强度建议0.7，高动态片段建议调低到0.5，触发词：DY」） | 未提 |
| 4 | Cinematic V2（`H3电影感V2.0`） | TuTu_1018 · [Civitai 2890588](https://civitai.com/models/2890588) | 147.9 MB | **0.85** | 无 | 未公开 | ❌ | 未提 |
| 5 | CinemaGrade | hoodtronik · [Civitai 2927223](https://civitai.com/models/2927223) · HF 镜像 `RunningHubAI/rh-cinemagrade-style-h3-ep50-lora` | 68.3 MB ×2（ep35 柔 / ep50 强） | **1.0** | `cinemagradestyle`（放句首） | **fl2va** | ❌ | 未提（作者自述「EXPERIMENTAL，只测过页面上那几条样例」） |
| 6 | Realism People | fal · [HF](https://huggingface.co/fal/MiniMax-H3-Realism-People-LoRA) · [Civitai 2994195](https://civitai.com/models/2994195) | 125–131 MB | **1.0**（0.6–0.8 更轻） | `r34l1sm` | 未公开（T2V/I2V/R2V 通用） | ❌ | 未提（「任何能给 H3 挂 LoRA 的推理栈都能用」） |
| 7 | Realism Slider（滑块） | alcaitiff · [Civitai 3014078](https://civitai.com/models/3014078) | **2.6 MB** | **1–1.5**（负值反方向） | 无 | 未公开 | ❌ | ⚠️ **反向**：「For best results, I recommend testing it **without turbo LoRAs**, as they can affect the final appearance」 |
| 8 | Dark Cinematic Video | FuenfFingerFaultier · [Civitai 2771200](https://civitai.com/models/2771200) | 295.8 MB | 未给 | `cinematic` / `close-up shot` / `vampire` 等 | 未公开 | ❌ | 未提 |
| 9 | 30s Technicolor Movie | ArsMachina · [Civitai 886686](https://civitai.com/models/886686) | 295.8 MB | 默认 1.0；**叠 turbo 时抬到 1.2–1.7** | 无 | 图训 | ❌ | ✅ **正向**（唯一给 turbo 补偿值的） |
| 10 | Cinematic Fantasy | Nugus · [Civitai 2957855](https://civitai.com/models/2957855) | 142.3 MB（rank16） | 未给 | 无 | 未公开 | ❌ | 未提；**音轨未训练**（视频 only，2700 条 1–3 s 素材） |

> 另有 `70s Horror Movie` / `90s Indie Movie` / `CinemaGrade` 同作者 hoodtronik 全家桶（各 68 MB，fl2va，rank 8，训练 shift 0.6667）；`Nostalgic Cinema`（80/90s，触发 `r3tr0sks`，文案是 z-image-turbo 教程）；`1980s Horror / Scifi / Fantasy`、`1950s Scifi/Western`、`1970s Blaxploitation`（neph1 系列，各 296 MB，无配方）；`Photoreal Image Generator`（JonXL，569 MB，**图生成向**，0.9 + cfg 1，40 步建议，可配 FL2VA 或 REF2VA 双底座）。

---

## 3. 首推的理由与代价

**选 #1（电影感 V1.0 正式版 · 剪枝通用）的原因**

1. **唯一对「剪枝底座」有明确声明**：文件名与文案都写「剪枝与非剪枝通用」——这直接对应我们最大的风险点（`pruned_int8_convrot`）。但它只覆盖「pruned」这半边，**没有覆盖 int8_convrot 的 rotated basis**。
2. **无触发词**：即挂即用，不污染提示词（我们的提示词已经被 H3 六段式结构化占满，多一个触发词就多一个被当成画面内容的隐患）。
3. **强度语义清楚且给了两档**：常规 0.7 / 高动态 0.5 —— 正好对应本项目「对白镜 vs 打斗追逐镜」两类镜头。
4. **宣称的三项改进正对短剧痛点**：抑制 H3 在长镜头里**自动切镜 / 镜头突然跳转**、稳定肢体、改善跑步打斗追逐的**拉丝拖影**。若成立，等于顺手缓解我们「一镜到底不连贯」和「硬切拼接」的老问题。

**代价与不确定（必须实测，不要信文案）**

- 基座变体未公开：本项目 ref2v 走 **ref2va**、i2v 走 **fl2va**；LoRA 大概率训在 fl2va 上，跨变体能跑但不保证。
- 未声明的 int8_convrot 兼容性 → **必做 strength=0 归零诊断**（总报告 §6-Q1）。
- 「改善自动切镜」是作者主张，不是实测结论；我们自己的片子里自动切镜是不是主要问题也要先确认。
- Civitai 许可为 `RentCivit`（可商用其**生成图**，不含权重重分发）；商用前逐条核。

---

## 4. 落地方式（零代码阶段）

不改任何代码，只把权重放进 ComfyUI 主机 `models/loras/`，然后：

```jsonc
// ~/.dsh/dsh-short-video-studio.json  （阶段一等 MVP 落地后才生效）
"styleLoras": {
  "cinematic-live-action": {
    "file": "电影感loraV1.0正式版_剪枝与非剪枝通用.safetensors",
    "strength": 0.7,
    "note": "TuTu_1018 Civitai 2937713；高动态镜降到 0.5；无触发词"
  }
}
```

**在 MVP 落地前**，可以用「设置页 → ComfyUI → 资产覆盖」的手工路径先验：给目标清单挂两次 `LoraLoaderModelOnly`（一次加速、一次电影感）——但那只能临时排障，不能当产品方案（每清单 id 各填一次）。

**三档建议**：`quality`（20 步纯 base）先试 → 通过后试 `balanced`（8 步 + turbo8）→ **`fast` 不挂**（4 步 + 544p 双域外）。

---

## 5. 附加发现：一条可直接抄的「电影感构图」机制（不是 LoRA）

[`ethanfel/H3_Cinematic_Multishot_Coverage`](https://huggingface.co/ethanfel/H3_Cinematic_Multishot_Coverage)（HF，50 likes，2026-08-24，MiniMax-H3 Community License）

- 把**一张场景照片**当语义参考，一次 H3 生成里让模型做**8 个机位的真实剪辑切换**（用 native H3 shot syntax + 精确切点时间戳），再从每镜稳定中心抽帧，拼 4×2 机位联系表。
- 只用原生节点：`MiniMaxH3ReferenceToVideo` + `MiniMaxH3SigmaShift` + 标准采样/图像节点，**无自定义节点**；124 帧 @24fps。
- **对我们的价值**：这是「一条 prompt 出多机位覆盖」的工程做法，与 `h3-prompt-writing` skill 的镜头语法天然合流——比逐镜生成再硬切更省，且切点在模型内部完成。值得单独做一次可行性验证（它不含权重，纯 workflow JSON）。

---

## 6. 建议的验证顺序（每步都给了判据）

| 步 | 做什么 | 判据 |
|---|---|---|
| 1 | 下 #1（295.8 MB），放 `models/loras/`，确认 `/object_info/LoraLoaderModelOnly` 里能看到文件名 | 名字出现 |
| 2 | **strength=0 归零诊断**：同 seed 两臂 `turbo` vs `turbo + 电影感@0.0` | 两臂基本一致 → 继续；变糊/融脸 → 放弃该权重 |
| 3 | 强度扫描 `0.5 / 0.7 / 0.9`，`quality` 档，对白镜 + 高动态镜各一 | 风格可辨且脸不崩、肢体正常；高动态镜用 0.5 |
| 4 | 听音轨 + 看原生字幕 | 对白可辨、噪声地板不升、字幕仍可读（H3 是 AV 联生，trunk LoRA 会波及音频） |
| 5 | 计入成本：单镜墙钟 / 峰值显存 | 耗时增幅 **< 10%** 才考虑常挂 |
| 6 | `balanced`（8 步 + turbo8）重复 3–4 | 若明显劣于 quality，则限定只在 quality 档使用 |

---

## 7. 同品类里「明确不要选」的

| 条目 | 为什么 |
|---|---|
| Realism Slider（3014078） | 作者原话建议**不带 turbo 测**，方向与本项目相反 |
| 任何「合并 checkpoint」形态（如 PinkCherry、`T0ddy/...-turbo8-realism`） | 不是可叠加 LoRA，换整模型 = 放弃档位体系 |
| 年代复刻类（70s/80s/90s/1950s…） | 色彩取向强绑定题材，做通用电影感会伤项目一致性 |
| `Cinematic Fantasy`（2957855） | **音轨未训练**，与本项目「对白直出」前提冲突 |
| 同时再叠一支运动类（wushu/combat/gunfu） | 社区明确警告多支强运动先验互叠会降低稳定性 |
