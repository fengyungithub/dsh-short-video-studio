# Singularity vs 官方 base：单镜 A/B 实测（2026-11-10）

> 模型：`WarmBloodAban/Minimax-h3_Singularity` V2 剪枝 int8（**20.97 GB**，`hf-mirror.com` 下载，字节数与上游一致：20,967,647,456）
> 环境：ComfyUI **0.44.0**（`/data/comfyui`，容器 `comfyui`）· 与另一位用户的作业并发（本机 load avg 10–24）
> 脚本：[`scripts/experiment-singularity-ab.mjs`](../../scripts/experiment-singularity-ab.mjs) · 产物：[`experiment-out/singularity-ab/`](../../experiment-out/singularity-ab/)（gitignored）
> 结论先行：**能换、零显存/速度代价、官方推荐的 turbo 加速件确实兼容；但「HDR 清晰度 / 远景脸修复 / 动态增强」这三项宣称在本测试中都没有被证实——画面反而一致地更软、更暗、更静，运动更少。**

---

## 1. 问题与方法

要回答四件事：① 换 base 会不会破坏现有工作流与加速件；② 是否付出显存/耗时代价；③ model card 的宣称（HDR 清晰度、远景脸修复、动态增强、运镜遵循）是否成立；④ 值不值得进生产。

**只改一个变量**：`assets.unet`。其余全部相同 —— 同一份 prompt（H3 六段式，含中远景 → 走近 → 收中景的 dolly-in、明确光比与环境音）、同一组参考图（角色卡 3D 国风男 + 山涧场景卡）、同 seed、同采样配方、同长度（124 帧 / 5.17 s）。

| 臂 | base | 档位配方 |
|---|---|---|
| **A** | 官方 `minimax_h3_ref2va_pruned_int8_convrot` | quality：20 步 / 1344×768 / res_multistep / shift 12·3 / 无 LoRA |
| **B** | **Singularity V2 剪枝 int8** | 同 A |
| **C** | 官方 base | fast：4 步 / 832×480 / + `minimax_h3_ref2v_turbo_4step_v0.1` |
| **D** | **Singularity V2 剪枝 int8** | 同 C |

A/B 跑两个 seed（`20261110`、`777777`）看方差；C/D 各一个 seed（4 步档只为验「加速件是否仍生效」）。

计时取 **ComfyUI `/history` 的 `execution_start→execution_success` 时间戳**（不含排队等待，因为机器上还有别人的作业）。

---

## 2. 结果

### 2.1 工程指标

| 臂 | 执行耗时 | 模型 staged 显存 | LoRA patches | 结果 |
|---|---|---|---|---|
| A 官方 quality | **435.0 s** | 19,995 MB | 0 | 正常 |
| B Singularity quality | **425.0 s**（−2.3%） | 19,995 MB | 0 | 正常 |
| C 官方 fast | **34.3 s** | 19,995 MB | 208 | 正常 |
| D Singularity fast | **36.4 s**（+6.1%） | 19,995 MB | 208 | 正常 |

- **显存零代价**：两者 `Model MiniMaxH3 prepared for dynamic VRAM loading. 19995MB Staged` 完全一致。
- **加速件兼容**：D 臂 208 个模块被 turbo LoRA patch（与社区「turbo LoRA 在 pruned base 上打 208/259 模块」吻合），4 步正常出片、音轨正常 —— **model card 官方推荐的 `ref2v_turbo_4step_v0.1` 与 Singularity 确实能一起用**。
- **无量化加载告警**：日志显示 `Detected mixed precision quantization / Native ops: convrot_w4a4, asym_w4a8_int8, int8_tensorwise, w6a8_int8`，Singularity 的 `int8`（非 convrot）是**原生支持路径**，没有 missing/unexpected key 报错。
- 运行期整卡占用峰值 **80,995 MiB / 81,920 MiB**（含并存 TE 14,956 MB 与两个 VAE），属「贴顶但未 OOM」。

### 2.2 客观画质/音频指标（仅同分辨率内可比）

| 指标 | A 官方（s1 / s2） | B Singularity（s1 / s2） | 方向 |
|---|---|---|---|
| `sharp`（Laplacian 方差，含噪） | 151.4 / 138.4 | **99.8 / 92.4** | **−34% / −33%** |
| `sharp_dn`（3×3 中值去噪后） | 89.6 / 80.1 | **69.2 / 60.6** | −23% / −24% |
| `hf`（FFT 高频能量占比） | 0.235 / 0.200 | 0.203 / 0.200 | 略低 / 持平 |
| `lum`（平均亮度） | 114.4 / 110.9 | **99.7 / 86.4** | 更暗 −15 / −24 |
| `contrast`（亮度 std） | 64.9 / 61.2 | 72.5 / 63.8 | 不一（s1 更高、s2 持平） |
| `clip_hi`（≥250 过曝面积 %） | 0.0 / 0.0 | 0.0 / 0.0 | **无差异**（都不爆） |
| `clip_lo`（≤5 暗部压死 %） | 0.31 / 1.20 | **1.50 / 2.30** | 暗部更压死 |
| `motion`（相邻帧差） | 15.5 / 13.0 | **9.1 / 11.0** | **运动更少** |
| 音轨 `mean_volume` | −26.6 / −25.8 dB | **−32.5 / −31.9 dB** | **低 ~6 dB** |
| 音轨 `max_volume` | −14.4 / −10.4 dB | −11.6 / −11.4 dB | 峰值相近 |

> ⚠️ 跨分辨率不可比：fast 臂（832×480）的 Laplacian 天然高（C 365.1 / D 237.9），只能 C↔D 对比；结论方向与 quality 一致（D 比 C 低 35%）。

### 2.3 视觉判断（同 seed 对照）

- `compare-wide-qual.png` / `compare-wide-qual-s777777.png`：官方 base 是**暖调、高光溢出、太阳 flare 明显、红草饱和**的「HDR 美人照」；Singularity 是**冷调、无 flare、雾更重、整体更暗更软**的「克制自然」。
- `compare-closeup-qual.png`：官方 base 面部**更锐、更亮**但偏「AI 塑料感」；Singularity 面部**更柔**，且**身份有轻微漂移**（脸更窄、表情不同）——两个 seed 都能看到这个取向。
- 构图：Singularity 的「走近三步再停」被弱化为**站定**，dolly-in 幅度更小 → 与 `motion` 指标一致。

---

## 3. 结论：哪些宣称成立

| model card 宣称 | 本测试结果 |
|---|---|
| 与官方推荐的 `ref2v_turbo_4step_v0.1` 兼容 | ✅ **成立**（D 臂 208 patches、4 步出片正常） |
| 换 base 不动工作流 | ✅ **成立**（只改 `assets.unet` 一个字段） |
| 「HDR 图像质量 / 清晰度提升」 | ❌ **未证实**：同一 seed 下高频能量反而低 23–34%（含噪/去噪两个口径一致），视觉更软 |
| 「中远景人脸修复」 | ❌ **未证实**：特写脸更软，且身份相似度略降（主观） |
| 「动态运动 / 物理冲击增强」 | ❌ **未证实**：运动量低 15–41%；「走近」被弱化为站定 |
| 「去掉油光、更自然」 | 🟡 **部分成立**：高光不再外溢、皮肤不那么油；但代价是整体变暗、暗部更压死 |
| 「保留原生音视频能力」 | ✅ 音频轨在；但 ⚠️ **环境音电平低约 6 dB**，与对白的相对平衡会变 |
| 「运镜遵循更好」 | 🟡 无法单独判定（本次只有一个 dolly-in；需要专门臂） |

### 必须说明的归因限制

**「更软」不能直接归因于模型本身**：官方 base 是 `int8_convrot`（带旋转的量化基），Singularity 是 `int8`（tensorwise，无旋转）。ComfyUI 两条都原生支持，但**量化格式差异本身就会改变高频细节**。要分离「模型设计」与「量化格式」，需要 Singularity **bf16**（66 GB，下载 ~45 min、显存需 ~66 GB 与 TE 并存）做第三个 control 臂 —— 本次未做。

同理，本次 prompt 是**静态行走 + 缓慢推近**，没有压到它宣称最强的「剑斗/武术/高动态动作/粒子特效」，所以对它最擅长的场景**本轮不构成否定证据**。

---

## 4. 对项目的建议

1. **暂不作为默认 base**：在 quality 档上，它的唯一可测优势是「高光不外溢、皮肤不油」，代价是细节、运动与音频电平。对短剧（对白 + 情绪特写）而言，**细节与身份稳定性优先**，官方 base 更稳。
2. **保留为一条可选实现**：新建清单（`assets.unet` 指向 Singularity，`priority < 0` 防隐式选中），只挂 `quality` 一档，供「动作/武侠/特效」题材按需切换 —— 这正是它宣称的强项区。
3. **下一轮值得做的三件事**（按性价比）：
   - ① 用**打斗 / 快速运镜** prompt 复测同一组臂（这才压到它的强项）；
   - ② bf16 臂分离「模型 vs 量化」；
   - ③ 用它的官方六段式 prompt 规范（`Action chain / Camera chain` 公式）重写 prompt，排除「prompt 风格不适配」的干扰。
4. **音轨要单独处理**：换 base 后环境音电平降 ~6 dB，若成片直接拼接会与官方 base 的镜头电平不一致 → 需在拼接前做响度对齐（或整片只用一个 base）。

---

## 5. 复现

```bash
# 权重（服务器上执行，写入容器可见的 models 卷）
sudo -n curl -L -o /data/comfyui/storage-models/models/diffusion_models/Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors \
  https://hf-mirror.com/WarmBloodAban/Minimax-h3_Singularity/resolve/main/Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors

# 四臂（同 seed）
node scripts/experiment-singularity-ab.mjs --arms=A,B,C,D
# 第二 seed 只跑 quality 对
node scripts/experiment-singularity-ab.mjs --arms=A,B --seed=777777
```

产物：`experiment-out/singularity-ab/`（6 个 mp4 + 5 张对比/联系表 + `metrics.json`）。

## 6. 附：本次未覆盖

- 未测 `v2_int8`（34 GB）与 `bf16`（66 GB）两个更高精度版本 —— 无法排除「软=量化格式」。
- 未测 `v1.3` 版本，未测 PDD 加速节点与 Singularity 的组合（PDD 权重是在官方 base 上训的，指纹守卫结果未知）。
- 只用了一个题材、一个 prompt、两个 seed；身份相似度为肉眼判断，未用 face embedding 量化。
- 并发环境：机器上有另一位用户的作业，执行耗时可能含轻微调度抖动（已用 execution 时间戳尽量隔离）。
