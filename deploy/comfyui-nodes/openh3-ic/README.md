# Open-H3-Regenerate-2K-IC · ComfyUI 适配补丁

本目录把 NVIDIA 的 **Open-H3-Regenerate-2K-IC**（[NVlabs/Sana `sol-engine` · `models/Open-H3-Regenerate-2K/IC`](https://github.com/NVlabs/Sana/tree/sol-engine/models/Open-H3-Regenerate-2K/IC)）
接进本插件的 `video.refine`（`strategy="regenerate"`），清单 `workflows/open-h3-regenerate-2k-ic.json`。

IC 与上一代 Open-H3-Regenerate-2K 的差别：草稿**作为 Ref2VA 的参考视频留在上下文里**，基座换成
**full Ref2VA int8**（带 `time_embedder`），采样走 **HyperFlow 8 步适配器**的训练网格（默认 `up3`
从 σ0.834942 起 3 步），LoRA 是 **IC rank-384** + **LMS Sharp v1.0**，CFG 1。

## 两个部分

| 部分 | 位置 | 说明 |
|---|---|---|
| 条件节点（上游 IC 分支） | `rdh9616/ComfyUI-Open-H3-Regenerate` 的 `clawcus/t4-...` 分支（pin `e86e3aa`） | `OpenH3ICPrepareDraft` / `OpenH3ICEncode` / `OpenH3ICTargetLatent`。upstream `main` 还没有 IC（PR #6/#7 未合并），所以必须 pin 分支 |
| 采样适配器（本仓库） | 本目录 `ic_adapter.py` → 拷进节点包 | `OpenH3ICHyperFlow` / `OpenH3ICHyperFlowSigmas` / `OpenH3ICVideoVAELoader` |

`deploy/provision/21-nodes.sh` 会：fetch 上游 IC 分支 → checkout `svs-ic` → 把 `ic_adapter.py` 拷进节点包 →
在节点包 `__init__.py` 末尾注册三个新节点。**改完必须重启 ComfyUI**（节点只在启动时注册）。

## 三个节点

- **Open-H3 IC · HyperFlow 8-step Adapter**（`OpenH3ICHyperFlow`，MODEL → MODEL）
  1. 把 HyperFlow 文件的块 LoRA（rank 256，scale 1）经 `comfy.lora` 合进 Ref2VA 基座（int8 量化权重也能用，
     不直接改量化权重）；
  2. `time_embedder.linear_1/2`（→ ComfyUI 的 `proj_in/proj_out`）也从 LoRA patch 走；
  3. 复制一份**未打 LoRA 的** `time_embedder`，加上 `endpoint_time_embedder.linear_1/2` 的增量，作为 endpoint 嵌入；
  4. 把 `diffusion_model.time_embedder` 换成二次时间嵌入 `base(t) + gate·(endpoint(r) − base(t))`（gate 读文件元数据，release 是 0.25）；
  5. 注册 `DIFFUSION_MODEL` wrapper：每步从 `transformer_options["sample_sigmas"]` 找当前 σ 的下一个 σ，
     令目标视频行的 `r = 1 − σ_next`，其它行 `r = t`（上游 `ref2va_ic/hyperflow.py::endpoints` 的规则）。
     注意：与上游一样**按不同 timestep 映射**，所以和目标任务共享 t 的 Qwen 上下文行也共享 endpoint。
- **Open-H3 IC · HyperFlow Sigmas**（`OpenH3ICHyperFlowSigmas`，→ SIGMAS）
  读文件元数据里的 9 点 raw 网格，用文件自带的 video shift（12）变换后切片：
  `up3 = [0.834942, 0.696852, 0.468753, 0]`（release 默认）、`up4`、`hf8`。
  **不要**用上一代的 shift-6 重生成网格（旧网格与 IC 训练分布不兼容）。
- **Open-H3 IC · Video VAE (FP32)**（`OpenH3ICVideoVAELoader`，→ VAE）
  IC 的草稿编码要求 FP32 算术（上游对 logvar 做 [-30,20] clamp 后取后验样本），ComfyUI 默认 fp16 VAE 会被
  `OpenH3ICEncode` 拒绝；这个加载器把库存 H3 视频 VAE 以 `dtype=torch.float32` 加载。**生产 ComfyUI 不需要**
  为它加 `--fp32-vae`（那只影响标准 VAELoader 的全局行为）。

## 权重（IC manifest 的 assets 槽）

| 槽 | 文件（`models/` 下） | 来源 |
|---|---|---|
| `unet` | `diffusion_models/minimax_h3_ref2va_int8_convrot.safetensors` | Comfy-Org/MiniMax-H3 `5447222`（**full** int8，34 GB；pruned 版没有 `time_embedder`，不能用） |
| `hyperflow_lora` | `loras/minimax_h3_hyperflow_8step_v1.0.safetensors` | Efficient-Large-Model/Open-H3-Regenerate-2K-IC `54a7104` |
| `ic_lora` | `loras/open_h3_regenerate_2k_ic_merged_lora.safetensors` | 本地合并产物（见下） |
| `sharp_curves` | `loras/sharp_curve_branches_ic.safetensors` | 本地合并产物（见下） |
| `curve_table` | `diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors` | 只读 32 KB `adaln_t_table`（上一代就有） |
| `vae_decode` | `vae/sol_h3_vae.safetensors` | = 上游 `vae_fast/fast_h3_vae_noncausal_24l`（sha256 `8658f1e8…`） |
| `video_vae` / `audio_vae` / `clip` / `latent_upscaler` | 沿用现役文件 | `minimax_h3_video_vae_fp16` / `minimax_h3_audio_vae_fp32` / `qwen3vl_32b_minimax_h3_nvfp4_awq` / `minimax_h3_latent_upscaler_3d_conv_v1_bf16` |

### 合并 IC LoRA + Sharp（CPU，一次）

上游 `merge_lora.py` 把 IC LoRA（rank 384）与 LMS Sharp v1.0 的线性部分沿 rank 轴拼接、strength 折进 B，
并把 Sharp 的 50 条 AdaLN 曲线分支单独写成曲线文件。需要上游 `config.json` 与 `lora/` 两个文件：

```bash
# 目录: /root/ic-merge（挂载卷内），config.json + lora/{ic,sharp} 指向已下载权重
docker exec comfyui bash -c 'cd /root/ic-merge && python3.14 merge_lora.py --weights /root/ic-merge'
# 产物:
#   lora/open_h3_regenerate_2k_ic_merged_lora.safetensors   -> models/loras/open_h3_regenerate_2k_ic_merged_lora.safetensors
#   lora/sharp_curve_branches.safetensors                   -> models/loras/sharp_curve_branches_ic.safetensors（必须改名，别覆盖上一代的 sharp_curve_branches）
#   lora/MERGE_VERIFY.json（matvec 相对误差；实测 4.0e-16，312 模块 rank 448）
```

## 清单与限制（`workflows/open-h3-regenerate-2k-ic.json`）

- **1080p / 2K 网格**（landscape）：上游 IC 条件节点只实现了 2K 的 `Target Latent`（硬校验 `[1,24,37,90,160]`），
  本补丁加了 `OpenH3ICTargetLatentGrid`（任意 16px 网格，音频静音与分辨率无关），清单声明 1080p（图内 1920×1088
  裁 1080）与 2K（2560×1440）。
- **没有 4K**：4K 图内 3840×2176 的 token 是 2K 的 2.27×，2K 实测整卡 ≈70/80 GiB ⇒ 单卡 80GB 放不下；
  上游 4K 走 8×H100 FSDP。要 4K 交付请 IC 出 2K 再用 `video_refine(strategy="preserve")`。
- **竖屏不是 IC 配置**：草稿先被 cover 裁到 1344×768；`OpenH3ICTargetLatentGrid` 对竖屏目标显式报错。
- **113–124 真实帧 / 24fps**：`OpenH3ICPrepareDraft` 把 121–124 帧补齐到 124，`OpenH3RegenFinish` 按真实帧数裁回；
  更短的片段请用超分（preserve）或上一代重生成。
- **必须有提示词**：IC 会把生成本草稿的 H3 prompt 拼在固定增强指令后（`Scene description: …`），可为空字符串。
- **音轨从不经过采样器**：编码静音只占音频行；交付时接回源音轨（不足自动补静音）。
- **会改内容**：身份 / 口型可能漂移，产物必须抽帧核对。
- **与上游的 RNG 差异**：native 参考噪声用 CPU RNG、上游用 GPU generator；同 seed 不代表逐位相同输出。
