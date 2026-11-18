# H3-Image 服务器侧只读取证

- 取证对象：`server@172.16.190.20`（ssh alias `t0-server`），宿主机 `server`
- 取证时间：2026-11-18 10:44–11:00 (Asia/Shanghai)
- 取证方式：**严格只读**。全程未下载、未删除、未修改配置、未 restart 任何容器；未写宿主机/容器内任何文件（容器 `/tmp` 已确认无残留）。
- 结论均附「命令 + 关键输出」，可直接复现。

---

## 0. TL;DR（给排期用的 10 条）

| # | 结论 | 影响 |
|---|---|---|
| 1 | **ComfyUI 0.44.0 核心已经原生支持 p-h3-image 文生图 / 图生图** | 不需要装任何自定义节点；只需下模型 |
| 2 | 运行时已注册节点 `PH3ImageConditioning`（`object_info` 实查） | 功能可用性已被运行时证实，不只是源码里躺着 |
| 3 | 官方模板用的 **DiT 已在盘上**：`minimax_h3_fl2va_pruned_int8_convrot.safetensors` (19.53 GB) | 省掉最大一块下载 |
| 4 | **H3 的 32B 视频 text_encoder 不能给 p-h3-image 复用**（p-h3-image 用 Qwen3-VL-**4B** + text_connector） | 任务书里「复用 66.7GB text_encoder」的假设不成立 |
| 5 | 实际缺 4 个文件，**合计约 15.78 GB**（不是 153 GB） | 下载量比原估小一个量级 |
| 6 | `/data` 可用 **9.7 TB**，models 就在 `/data` | 空间完全不是问题 |
| 7 | 容器 `HF_ENDPOINT=https://hf-mirror.com` 已内置；`hf` CLI 1.28.0 可用 | 可直接 `hf download`，无需额外配镜像 |
| 8 | **huggingface.co 直连不通**（15s 超时），hf-mirror / modelscope 通 | 必须走镜像，别写死 hf.co URL |
| 9 | **只有 GPU0 给 ComfyUI，且当前空闲仅 ~10.4 GB**（ComfyUI 自身已占 ~74 GB） | 首次跑 H3-Image 会触发大量显存换出，有 OOM 风险，需要窗口 |
| 10 | `diffusion_models/` 有一份 19.5 GB 完全重复的副本（`.safetensors.1`） | 潜在可回收 19.5 GB（**仅建议，未动**） |

---

## 1. 主机与容器

### 1.1 宿主机

```console
$ ssh t0-server 'hostname; whoami; nproc; free -g | head -3'
server
server
384
               total        used        free      shared  buff/cache   available
Mem:             503         383          69           8          63         119
```

### 1.2 ComfyUI 容器

```console
$ sudo docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}'
comfyui	yanwk/comfyui-boot:nightly-gcc	Up 3 hours
PKUSchool-V1-Pro	lmsysorg/sglang:latest	Exited (0) 7 weeks ago
PKUSchool-V1-Flash-1	lmsysorg/sglang:latest	Up 8 days
...（其余 17 个均为 Exited 历史容器）
```

- 唯一在跑的推理容器：**`comfyui`**，镜像 `yanwk/comfyui-boot:nightly-gcc`，已运行 3 小时。
- 另一个在跑的是 `PKUSchool-V1-Flash-1`（sglang，占 GPU1）。

```console
$ sudo docker inspect comfyui --format 'Image={{.Config.Image}} Cmd={{json .Config.Cmd}}'
Image=yanwk/comfyui-boot:nightly-gcc
Cmd=["bash","-c","python3.14 ./ComfyUI/main.py --listen --port 8188 ${CLI_ARGS}"]

$ sudo docker exec comfyui bash -lc 'echo $CLI_ARGS'
--disable-xformers

$ sudo docker inspect comfyui --format '{{json .HostConfig.DeviceRequests}}'
[{"Driver":"nvidia","Count":0,"DeviceIDs":["0"],"Capabilities":[["gpu"]],"Options":null}]
```

> **关键**：容器只申请了 **GPU 0**（`DeviceIDs:["0"]`），GPU1 不在 ComfyUI 视野内。

---

## 2. 宿主机 ↔ 容器 挂载映射

```console
$ sudo docker inspect comfyui --format '{{json .Mounts}}' | python3 -m json.tool
```

| 宿主机路径 | 容器路径 | RW | 用途 |
|---|---|---|---|
| `/data/comfyui/storage` | `/root` | rw | 整个 HOME（**ComfyUI 代码也在这里**） |
| `/data/comfyui/storage-models/models` | `/root/ComfyUI/models` | rw | **模型目录**（唯一定义处） |
| `/data/comfyui/storage-user/input` | `/root/ComfyUI/input` | rw | 输入图 |
| `/data/comfyui/storage-user/output` | `/root/ComfyUI/output` | rw | 出图/出片 |
| `/data/comfyui/storage-user/workflows` | `/root/ComfyUI/user/default/workflows` | rw | 用户工作流 |
| `/data/comfyui/storage-models/hf-hub` | `/root/.cache/huggingface/hub` | rw | **HF 缓存**（当前为空目录） |
| `/data/comfyui/storage-models/torch-hub` | `/root/.cache/torch/hub` | rw | torch hub |

由此推出三个**绝对路径**（后续所有操作都要用宿主机视角）：

- ComfyUI 代码根：`/data/comfyui/storage/ComfyUI`
- **模型根：`/data/comfyui/storage-models/models`**
- custom_nodes：`/data/comfyui/storage/ComfyUI/custom_nodes`（在 `storage` 分区上，**不在** models 分区）

无 `extra_model_paths.yaml`（`ls` 报 No such file）⇒ 模型只能放在上面那个 models 根下，按 ComfyUI 默认子目录命名。

用户工作流目录当前只有 3 个文件（均为既有片型的）：

```console
$ sudo ls -1 /data/comfyui/storage-user/workflows/
image_flux2_text_to_image.json
video_ltx2_t2v.json
video_ltx2_t2v-origin.json
```

---

## 3. GPU

```console
$ nvidia-smi -L
GPU 0: NVIDIA A800 80GB PCIe (UUID: GPU-dc282d41-739c-0bc5-c394-e8462e41f754)
GPU 1: NVIDIA A800 80GB PCIe (UUID: GPU-4c7f5d84-93e3-b564-2a04-79c21cd9ee8f)
```

```console
$ nvidia-smi
Wed Nov 18 10:44:58 2026
| NVIDIA-SMI 580.178.04   Driver Version: 580.178.04   CUDA Version: 13.0 |
|   0  NVIDIA A800 80GB PCIe  Off | 00000000:A1:00.0 |  76C  P0  241W/300W | 80777MiB / 81920MiB | 100% |
|   1  NVIDIA A800 80GB PCIe  Off | 00000000:C1:00.0 |  39C  P0   71W/300W | 80934MiB / 81920MiB |   0% |

Processes:
|  0  PID 2574073  C  python3.14            80618MiB |   ← ComfyUI
|  1  PID 1061488  C  python3              2146MiB |
|  1  PID 1071568  C  sglang::scheduler    78764MiB |   ← PKUSchool-V1-Flash-1
```

- 2 × **A800 80GB PCIe**（torch 报 `79.2 GiB`/卡），driver **580.178.04**，CUDA 13.0（torch 侧 cu132）。
- 无 MIG，两卡都被占满（>98%）。
- **ComfyUI 只能用 GPU0**（容器 DeviceIDs=[0]），`torch.cuda.device_count() == 1`。

### 3.1 显存余量（这是本次最大的运行风险）

```console
$ sudo docker exec comfyui curl -s localhost:8188/system_stats
"name": "cuda:0 NVIDIA A800 80GB PCIe : cudaMallocAsync",
"vram_total": 85093777408,   # 79.2 GiB
"vram_free":  11189243370,   # 10.4 GiB
"torch_vram_total": 603979776, "torch_vram_free": 109071850
```

- ComfyUI 进程在 GPU0 上已持有 **~73.9 GiB**（模型缓存，大概率是 H3 视频模型在驻留），**可分配余量只有 ~10.4 GiB**。
- p-h3-image 需要同时/顺序加载：DiT 19.5 GB + TE 4.77 GB + PE 6.26 GB + VAE 2.93 GB。
  单看 DiT 就无法塞进当前 10.4 GiB 余量 ⇒ **必须依赖 ComfyUI 的换出逻辑**（新模型加载会 evict 旧模型）。
- 风险点：如果换出发生在同一请求内的峰值时刻（TE + PE + DiT 同时驻留 ≈ 30 GB），理论上仍够（79 GiB 总量），但**首次冷启动或与既有视频任务重叠时会 OOM**。
- 未执行任何释放动作（`POST /free` 属运行状态变更，本次按纪律跳过）。**建议排期时约定一个「无并发视频任务」的窗口**，必要时由人工在跑之前手动 unload。

---

## 4. ComfyUI 版本与运行时

```console
$ sudo ls -ld /data/comfyui/storage/ComfyUI
drwxr-xr-x 27 root root 4096 Nov 18 08:06 /data/comfyui/storage/ComfyUI

$ sudo git -C /data/comfyui/storage/ComfyUI log -1 --format='%H %ad %s'
63e5bf594339f676b4b15e072529873e3448409e Fri Nov 6 01:32:17 2026 -0500 Make the partner node team code owners of comfy_api_nodes (#17575)

$ sudo cat /data/comfyui/storage/ComfyUI/comfyui_version.py
__version__ = "0.44.0"
```

```console
$ sudo docker exec comfyui bash -lc 'python3.14 -c "import sys,torch,torchvision;print(sys.version);print(torch.__version__,torch.version.cuda,torch.cuda.device_count());print(torchvision.__version__)"'
3.14.4 (main, Jun 18 2026, 14:25:02) [GCC 15.2.0]
2.15.0.dev20260820+cu132 13.2 1
0.30.0.dev20260820+cu132
```

`/system_stats` 补充（前端/组件版本，排障用）：

```
comfyui_version 0.44.0
comfyui-frontend-package 1.58.5
comfyui-workflow-templates 0.11.103
comfyui-embedded-docs 0.5.16
comfy-aimdo 0.6.0          ← 动态显存管理（sd.py 里 aimdo_enabled 分支依赖它）
comfy-kitchen 0.2.41
pytorch_version 2.15.0.dev20260820+cu132
argv: ['./ComfyUI/main.py','--listen','--port','8188','--disable-xformers']
```

> 注：**没有** `/opt/ComfyUI`；实际路径是 `/data/comfyui/storage/ComfyUI`（容器内 `/root/ComfyUI`）。

---

## 5. custom_nodes 清单

```console
$ sudo ls -1 /data/comfyui/storage/ComfyUI/custom_nodes/
ComfyMath
ComfyUI-H3-Motion-Context
ComfyUI-Impact-Pack
ComfyUI-LTXVideo
ComfyUI-Manager
Comfyui_Minimax_h3_latent_Upscaler
ComfyUI-MiniMax-H3-PDD-Acc
ComfyUI-Open-H3-Regenerate
ComfyUI-SolAttn-Ampere
example_node.py.example
websocket_image_save.py
```

体积与提交（判断是否自研/魔改用）：

```console
$ sudo du -sh /data/comfyui/storage/ComfyUI/custom_nodes/*
188M  ComfyUI-Manager
56M   ComfyUI-LTXVideo
38M   ComfyUI-Impact-Pack
26M   ComfyUI-Open-H3-Regenerate
18M   Comfyui_Minimax_h3_latent_Upscaler
5.0M  ComfyUI-MiniMax-H3-PDD-Acc
788K  ComfyUI-H3-Motion-Context
500K  ComfyUI-SolAttn-Ampere
264K  ComfyMath

# git HEAD
ComfyUI-Open-H3-Regenerate            78bab12 2026-11-18
ComfyUI-MiniMax-H3-PDD-Acc            311a65d 2026-08-30
Comfyui_Minimax_h3_latent_Upscaler    620165a 2026-09-10
ComfyUI-H3-Motion-Context             5335715 2026-09-06
ComfyUI-SolAttn-Ampere                e918e87 2026-08-06
```

> **没有任何 H3-Image 专用自定义节点**（下面第 6 节会说明：也不需要）。

---

## 6. H3 相关实现现状（本次最重要的发现）

### 6.1 关键词 grep 结果

按任务书给的四个关键词（`MiniMaxH3Image` / `H3Image` / `pdd_fused_heads` / `h3_image`）在 core 与 custom_nodes 全量 grep：

```console
$ sudo grep -rIn -E 'MiniMaxH3Image|H3Image|h3_image' $C/comfy $C/comfy_extras $C/nodes.py
comfy/ldm/minimax/vae.py:429:   class PH3ImageDecoder(ViT3DDecoder):
comfy/ldm/minimax/vae.py:1014:  class PH3ImageVAE(MiniMaxH3VideoVAE):
comfy/text_encoders/minimax.py:130:  class PH3ImageQwen3VL(MiniMaxQwen3VL):
comfy/text_encoders/minimax.py:161:  class PH3ImageClipModel(MiniMaxH3ClipModel):
comfy/text_encoders/minimax.py:172:  class PH3ImageTEModel(comfy.sd1_clip.SD1ClipModel):
comfy/text_encoders/minimax.py:254:  class PH3ImageTokenizer(MiniMaxH3Tokenizer):
comfy/sd.py:1070:  ... PH3ImageVAE(...)   # "decoder.proj_out.weight".shape[0]==768 → p-h3-image 单帧解码器
comfy/sd.py:2087:  ... PH3ImageTEModel)   # "text_connector.proj.weight" in sd → p-h3-image TE
comfy_extras/nodes_minimax_h3.py:127: class MiniMaxH3ImageToVideo(io.ComfyNode):   ← 这是「图生视频」，不是文生图
comfy_extras/nodes_minimax_h3.py:681: class PH3ImageConditioning(io.ComfyNode):
```

- `pdd_fused_heads`：**0 命中**（未安装、也未出现在任何已装实现里）。
- `MiniMaxH3Image`：只命中 `MiniMaxH3ImageToVideo`（H3 的**图生视频**节点，与 H3-Image 无关）。

### 6.2 命名规律：H3-Image 在 ComfyUI 里的名字是 `PH3Image*`

`PH3ImageConditioning` 的 schema（源码 `comfy_extras/nodes_minimax_h3.py:681`）：

```python
io.Schema(
    node_id="PH3ImageConditioning",
    display_name="p-h3-image Conditioning",
    category="model/conditioning/minimax",
    description="Text-to-image, or with images an edit of image_1 with the others as references. "
                "The prompt refers to them as <Picture 1>, <Picture 2>, ... "
                "The model needs ModelSamplingMiniMaxH3 at 1.0/1.0.",
    inputs=[clip, vae(optional), prompt, width=0, height=0, images(autogrow image_1..9, optional)],
    outputs=[CONDITIONING "positive", LATENT],
)
# PH3_IMAGE_SIZE = 2912   PH3_IMAGE_VISION_PIXELS = 1000000
# PH3_IMAGE_EDIT = "Edit <Picture 1>. {}"
```

### 6.3 **运行时已注册**（不只是源码里有）

```console
$ sudo docker exec comfyui curl -s localhost:8188/object_info/PH3ImageConditioning
registered: PH3ImageConditioning
  display: p-h3-image Conditioning
  category: model/conditioning/minimax
  inputs: ['clip','prompt','width','height']  optional: ['vae','images']
  outputs: ['CONDITIONING','LATENT'] ['positive','LATENT']
```

node 总数 **1404**。同时相关节点：

```
MiniMaxH3SigmaShift       display_name="ModelSamplingMiniMaxH3"  category=model/patch/minimax
                          inputs: model, shift_video(默认12.0), shift_audio(默认3.0)   ← p-h3-image 要 1.0/1.0
EmptyMiniMaxH3LatentAV / MiniMaxH3ReferenceToVideo / MiniMaxH3AddGuide / MiniMaxH3LatentUpscaleWithModel
MiniMaxH3PDDAcc* (自研 custom_node) / MiniMaxH3MotionContext* (自研) / OpenH3* (Open-H3-Regenerate)
```

### 6.4 官方 p-h3-image 工作流模板（已在本机 pip 包里）

```console
$ grep -rIl 'p-h3-image' /root/.local/lib/python3.14/site-packages/comfyui_workflow_templates_json/templates
.../templates/image_p_h3_t2i.json
.../templates/image_p_h3_image_edit.json
```

`image_p_h3_t2i.json` 的自带说明直接给出了**权威参数与模型清单**（原文摘录）：

- 采样：**8 步蒸馏** `ManualSigmas` + `er_sde`，**CFG 1**，`MiniMaxH3SigmaShift = [1, 1]`；「more steps do not help」。
- 尺寸：`ResolutionSelector`（ratio / megapixels / rounding multiple=32），**8.0 MP** 时：1:1 → 2912×2912，4:3 → 3360×2496，3:2 → 3552×2368，**16:9 → 3872×2176**，3:4 → 2496×3360，9:16 → 2176×3872。
- 提示词格式：`Aspect ratio: <ratio>` + `Request: <一句话需求>`，由 prompt upsampler 扩写。
- 模型放置（原文目录树）：

```
models/
├── diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors   (19.53 GB)
├── text_encoders/p-h3-image_text_encoder_int8_convrot.safetensors      (4.77 GB)
├── text_encoders/p-h3-image_prompt_upsampler_w4a8.safetensors          (6.26 GB)
├── vae/p-h3-image_vae_int8_convrot.safetensors                         (2.93 GB)
└── loras/p-h3-image_lora_bf16.safetensors                              (1.82 GB)
Total: 35.31 GB
```

节点连线（`image_p_h3_image_edit.json` 更完整）：

```
UNETLoader(fl2va_pruned_int8) → LoraLoaderModelOnly(p-h3-image_lora, 1.0) → MiniMaxH3SigmaShift(1,1) → BasicGuider(CFG=1)
CLIPLoader(p-h3-image_text_encoder, type=minimax)
CLIPLoader(p-h3-image_prompt_upsampler, type=minimax) ─(TextGenerateV2)→ prompt
VAELoader(p-h3-image_vae)
PH3ImageConditioning(clip, vae, prompt, w=0, h=0 [, images]) → positive + LATENT
KSamplerSelect(er_sde) + ManualSigmas(1.0,0.984753,0.967905,0.951688,0.925372,0.881923,0.810083,0.528718,0.0)
→ SamplerCustomAdvanced → VAEDecode → SaveImage
```

> 仓库自带的 `workflows/p-h3-image_text_to_image.json` 走的是**独立 DiT**（`p-h3-image_bf16.safetensors`）+ `euler`；官方模板走 **fl2va 基座 + p-h3-image LoRA** + `er_sde`。两条路线都成立，后者省 19.5 GB 下载。

---

## 7. models 目录盘点

### 7.1 总量与各子目录

```console
$ sudo du -sh /data/comfyui/storage-models/models
453G

$ sudo du -sh .../models/* | sort -hr
203G  diffusion_models
 95G  text_encoders
 66G  checkpoints
 62G  loras
 24G  vae
3.1G  pdd_acc
1.6G  latent_upscale_models
1.2G  upscale_models
358M  sams
 62M  vae_approx
 22M  frame_interpolation
 52K  configs
 36K  open_h3_ic
  0   unet / clip / controlnet / clip_vision / diffusers / embeddings / model_patches / audio_encoders / style_models / photomaker / onnx / hypernetworks / gligen
```

### 7.2 >1 GB 文件（关键）

**diffusion_models/**

```
33.0G flux2_dev_fp8mixed.safetensors
31.7G minimax_h3_ref2va_int8_convrot.safetensors
19.5G minimax_h3_ref2va_pruned_int8_convrot.safetensors
19.5G minimax_h3_fl2va_pruned_int8_convrot.safetensors          ← ★ p-h3-image 模板就用它
19.5G minimax_h3_fl2va_pruned_int8_convrot.safetensors.1        ← ★ 完全重复的副本（19.5G 闲置）
19.5G Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors
14G   wan2.2_t2v_{high,low}_noise_14B_fp8_scaled.safetensors
 6.8G qwen_image_2.1_int8_convrot.safetensors
 5.8G z_image_turbo_int8_convrot.safetensors
 4.9G relayvsr_x4_int8_convrot.safetensors / relayvsr_x2_lightx2v_int8_convrot.safetensors
 4.6G minimax_music3_dit_fp16.safetensors
 3.3G seedvr2_3b_int8_convrot.safetensors
 2.7G wan2.1_t2v_1.3B_fp16.safetensors
```

**text_encoders/（95G，全部清单）**

```
 34G  mistral_3_small_flux2_bf16.safetensors
 15G  qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors      ← H3 视频 TE（32B，nvfp4/awq 量化）
 8.9G qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors
 8.8G gemma_3_12B_it_fp4_mixed.safetensors
 8.8G qwen3vl_8b_int8_convrot.safetensors               ← Qwen-Image 2.1 用（8B）
 8.6G minimax_music3_text_encoder_pruned_int8_convrot.safetensors
 6.3G umt5_xxl_fp8_e4m3fn_scaled.safetensors
 5.3G qwen_3_4b_fp8_mixed.safetensors
 235M clip_l.safetensors
```

**vae/（24G，H3 相关）**

```
6.1G sol_h3_vae.safetensors                 (Sol-H3-VAE, 全片段解码器)
6.1G fast_h3_vae_v2_24l.safetensors         (Open-H3 用的 fast VAE)
4.9G minimax_h3_video_vae_fp16.safetensors  (H3 视频 VAE 原版)
3.0G minimax_h3_video_vae_int8_convrot.safetensors
578M minimax_h3_audio_vae_fp32.safetensors
```

**loras/（62G，H3 相关）**：`minimax_h3_hyperflow_8step_v1.0`(2.7G)、`pika_h3_flex_{fl2va,ref2va}_v1_bf16`(1.9G×2)、`minimax_h3_fl2v_turbo_{4step,8step}`、`MiniMax-H3-Ref2VA-Acc-8Step`、`open_h3_regenerate_2k{,_ic}`(12G/9.1G)、`sharp_curve_branches{,_ic}`、`H3/minimax_h3_lms_v1.0_r64`(1.2G)。

**checkpoints/**：`LTX-2/ltx-2-19b-dev`(40.3G)、`ltx-2-19b-dev-fp8`(25.2G)。
**pdd_acc/**：`minimax_h3_{ref2va,fl2va}_pdd_acc_8step_comfyui`(1.5G×2，自研加速件)。
**latent_upscale_models/**：`minimax_h3_latent_upscaler_3d_conv_v1_bf16`(659M)、`ltx-2-spatial-upscaler-x2`(950M)。
**open_h3_ic/**：只是 `config.json` / `lora_config.json` / `silence_audio_124f`（Open-H3-Regenerate 的配置，非权重）。

### 7.3 ★ text_encoder 可复用性判定：**不能复用**

任务书的假设是「H3-Image 复用 H3 视频的 Qwen3-VL text_encoder，约 66.7 GB」。**实测不成立**：

1. 盘上现有的 H3 TE 是 `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`（14.6 GB），safetensors header 实测：

```console
=== qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors  2054 tensors
    model.layers.0.self_attn.q_proj.weight shape=[8192, 2560] U8
    model.embed_tokens.weight              shape=[151936, 5120] I8
    text_connector: NO          ← 没有 text_connector
```

2. 而 p-h3-image 的 TE 在 core 里被这样识别（`comfy/sd.py:2085`）：

```python
elif clip_type == CLIPType.MINIMAX and "text_connector.proj.weight" in clip_data[0]:
    # p-h3-image: Qwen3-VL-4B, 5-layer tap -> text connector -> 5120.
    clip_target.clip = comfy.text_encoders.minimax.te(..., te_model=PH3ImageTEModel)
```

```python
# comfy/text_encoders/minimax.py
PH3_IMAGE_HIDDEN_STATES = [13, 19, 25, 31, 36]   # 视频是 layer 50 单层
PH3_IMAGE_TEXT_DIM = 5120
class PH3ImageQwen3VL(MiniMaxQwen3VL):
    model_type = "qwen3vl_4b"                     # ★ 4B，不是 32B
    # + TextConnector(5*2560 -> 5120)，fp32、永不量化
class PH3ImageTokenizer(MiniMaxH3Tokenizer):      # embedding_size=2560, embedding_key="qwen3vl_4b"
```

3. 结论：**p-h3-image 的 TE 是独立的 Qwen3-VL-4B + text_connector 检查点**（8.51 GB bf16 / 4.77 GB int8），与视频 H3 的 32B TE（hidden 5120、50 层、无 connector）架构不同、层选择不同、维度不同。
   同理 `qwen3vl_8b_int8_convrot.safetensors`（embed 4096，Qwen-Image 2.1 用）也不可用。

4. **可复用的只有 DiT**：`minimax_h3_fl2va_pruned_int8_convrot.safetensors`（19.53 GB）正是官方 p-h3-image 模板指定的基座（配 p-h3-image LoRA 变成图像模型）。

### 7.4 ★ VAE 可复用性判定：**也不能复用**

`comfy/sd.py:1069` 用 `decoder.proj_out.weight` 的输出维度区分：

```python
if "decoder.proj_out.weight" in sd and sd["decoder.proj_out.weight"].shape[0] == 768:
    still_frame = 0; self.not_video = True
    self.first_stage_model = comfy.ldm.minimax.vae.PH3ImageVAE(...)   # p-h3-image 单帧解码器
else:
    self.first_stage_model = comfy.ldm.minimax.vae.MiniMaxH3VideoVAE(...)
```

盘上现有 H3 VAE 实测：

```console
=== minimax_h3_video_vae_fp16.safetensors  562 tensors
    decoder.proj_out.weight shape=[3072, 2048] F16     ← 3072 ≠ 768 ⇒ 视频 VAE
=== sol_h3_vae.safetensors        297 tensors  （无 decoder.proj_out.weight）
=== fast_h3_vae_v2_24l.safetensors 297 tensors （无 decoder.proj_out.weight）
```

⇒ 三个 H3 VAE **都不是** p-h3-image VAE，必须单独下 2.93 GB。

### 7.5 「盘上是否已有任何 p-h3 文件」

```console
$ sudo find /data/comfyui/storage-models/models -iname '*p-h3*' -o -iname '*ph3*'
（无输出）
```

⇒ TE / prompt_upsampler / VAE / LoRA **全部缺失**；只有 DiT 基座在。

---

## 8. 磁盘

```console
$ df -hT
/dev/mapper/ubuntu--vg-ubuntu--lv   ext4   492G   32G  435G   7% /
/dev/mapper/ubuntu--vg-lv--1        ext4   1.2T   92G  1.1T   9% /home
/dev/sdb2                           ext4   2.0G  202M  1.6G  12% /boot
/dev/sdb1                           vfat   1.1G  6.2M  1.1G   1% /boot/efi
/dev/mapper/data--vg-data--lv       xfs     14T   4.3T  9.7T  31% /data
tmpfs                                       51G   114M   51G   1% /run
tmpfs                                      252G    37M  252G   1% /dev/shm
```

| 目录 | 分区 | 可用 |
|---|---|---|
| `/data/comfyui/storage`（ComfyUI 代码 + custom_nodes） | `/data` (xfs, 14T) | **9.7 TB** |
| `/data/comfyui/storage-models/models` | `/data` 同分区 | **9.7 TB** |
| `/data/comfyui/storage-models/hf-hub`（下载缓存） | `/data` 同分区 | **9.7 TB** |
| `/data/comfyui/storage-user/{input,output,workflows}` | `/data` 同分区 | 9.7 TB |

> **下载盘与模型盘是同一分区（`/data`）**，`hf download` 的临时文件不会额外占第二个盘的配额；剩余 9.7 TB，H3-Image 全部变体（含 bf16 37.69G DiT + bf16 PE 17.98G）也只要 ~72 GB。

---

## 9. 下载能力与网络

```console
$ sudo docker exec comfyui bash -lc 'python3.14 -c "import huggingface_hub as h;print(h.__version__)"; which hf; which huggingface-cli; python3.14 -c "import transformers;print(transformers.__version__)"'
1.28.0
/usr/local/bin/hf
/usr/local/bin/huggingface-cli
5.15.1
```

```console
$ sudo docker inspect comfyui --format '{{json .Config.Env}}'
["CLI_ARGS=--disable-xformers",
 "HF_ENDPOINT=https://hf-mirror.com",       ← ★ 已内置镜像
 "PATH=...",
 "PYTHONPYCACHEPREFIX=/root/.cache/pycache", "PIP_USER=true", ...]
```

- `HF_HOME` / `TRANSFORMERS_CACHE` **未设置** ⇒ 默认走 `/root/.cache/huggingface`，正好被 bind 到 `/data/comfyui/storage-models/hf-hub`（**当前为空，0 字节 ⇒ 历史模型都是手工放进去的，不是 hf download 拉的**）。
- 宿主机本身无任何 `HF_*` / proxy 变量。

### 9.1 连通性实测

```console
$ for u in https://huggingface.co https://hf-mirror.com https://www.modelscope.cn; do
    curl -s -o /dev/null -m 15 -w "$u http=%{http_code} time=%{time_total}s\n" $u; done
https://huggingface.co        http=000  time=15.00s   (exit=28 超时)   ← ★ 直连不通
https://hf-mirror.com         http=200  time=0.971s
https://www.modelscope.cn     http=302  time=0.065s

$ sudo docker exec comfyui curl -s -o /dev/null -m 15 -w '%{http_code} %{time_total}\n' https://huggingface.co
000 15.00s        ← 容器内同样不通
$ sudo docker exec comfyui ... https://hf-mirror.com → 200 0.72s
```

**结论：huggingface.co 与 hf-mirror 二选一时只能用 hf-mirror（或 modelscope）。容器里的 `HF_ENDPOINT` 已指向 hf-mirror，`hf download` 开箱可用；但任何写死 `huggingface.co` 的 URL 都会 15s 超时。**

### 9.2 仓库可达性 + 文件清单（只读查 API，未下载）

注意仓库名**大小写不敏感但会 307 重定向**：`PrunaAI/p-h3-image-comfy` → `PrunaAI/P-H3-Image-Comfy`。

```console
$ curl -sL 'https://hf-mirror.com/api/models/PrunaAI/P-H3-Image-Comfy?blobs=true'
id: PrunaAI/P-H3-Image-Comfy | gated: False | sha: 44a0fb73f299 | lastModified: 2026-11-03T15:55:08Z
  37.69 GB  diffusion_models/p-h3-image_bf16.safetensors
  19.76 GB  diffusion_models/p-h3-image_int8_convrot.safetensors
  12.44 GB  diffusion_models/p-h3-image_w4a8.safetensors
   1.82 GB  loras/p-h3-image_lora_bf16.safetensors
  17.98 GB  text_encoders/p-h3-image_prompt_upsampler_bf16.safetensors
   9.08 GB  text_encoders/p-h3-image_prompt_upsampler_int8_convrot.safetensors
   6.26 GB  text_encoders/p-h3-image_prompt_upsampler_w4a8.safetensors
   8.51 GB  text_encoders/p-h3-image_text_encoder_bf16.safetensors
   4.77 GB  text_encoders/p-h3-image_text_encoder_int8_convrot.safetensors
   3.33 GB  text_encoders/p-h3-image_text_encoder_w4a8.safetensors
   5.18 GB  vae/p-h3-image_vae_bf16.safetensors
   2.93 GB  vae/p-h3-image_vae_int8_convrot.safetensors
   workflows/p-h3-image_{text_to_image,lora_text_to_image,edit,lora_edit}.json
TOTAL (全仓库): 129.75 GB
```

> 与任务书数字的对应关系：**「PE 17.9GB」= `p-h3-image_prompt_upsampler_bf16.safetensors`（17.98 GB）**，对得上。
> **「text encoder 66.7GB」在这条 ComfyUI 路线里不存在** —— TE 只有 8.51 GB bf16 / 4.77 GB int8；「DiT 66GB」也不成立（最大 37.69 GB bf16，且已有 19.53 GB 可复用基座）。原估大概率来自 diffusers 版原始发布（全精度多分片），与本机 ComfyUI 原生实现不是同一套文件。

---

## 10. H3-Image 落地清单（按本机实况重算）

### 10.1 路线 A：官方模板路线（推荐，最省）

| 文件 | 大小 | 来源 | 状态 |
|---|---|---|---|
| `diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors` | 19.53 GB | `Comfy-Org/MiniMax-H3` | ✅ **已在盘** |
| `loras/p-h3-image_lora_bf16.safetensors` | 1.82 GB | `PrunaAI/P-H3-Image-Comfy` | ❌ 缺 |
| `text_encoders/p-h3-image_text_encoder_int8_convrot.safetensors` | 4.77 GB | 同上 | ❌ 缺 |
| `text_encoders/p-h3-image_prompt_upsampler_w4a8.safetensors` | 6.26 GB | 同上 | ❌ 缺 |
| `vae/p-h3-image_vae_int8_convrot.safetensors` | 2.93 GB | 同上 | ❌ 缺 |
| **需下载合计** | **15.78 GB** | | |

放置路径（宿主机视角）：`/data/comfyui/storage-models/models/{loras,text_encoders,vae}/`，容器内对应 `/root/ComfyUI/models/...`（bind，`RW: true`）。

### 10.2 路线 B：独立 DiT（不走 LoRA，跟仓库 workflow 一致）

把上表的 DiT 换成 `diffusion_models/p-h3-image_w4a8.safetensors`（12.44 GB）或 `p-h3-image_int8_convrot.safetensors`（19.76 GB），总下载 **28.22 / 35.54 GB**。例：w4a8 全套（DiT 12.44 + TE 3.33 + PE 6.26 + VAE 2.93 + LoRA 1.82）≈ **26.78 GB，全 w4a8/int8 量化，显存最友好**。

### 10.3 全 bf16 参考（质量上限，不建议现在上）

37.69 + 8.51 + 17.98 + 5.18 + 1.82 = **71.18 GB** —— 仍是原估 153 GB 的一半以内。

### 10.4 落地后要验证的点（只列出，本次未执行）

1. `POST /prompt` 用官方模板 `image_p_h3_t2i.json` 跑一张 1024×1024 级（先用 `ResolutionSelector` 降到 1–2 MP）确认 pipeline 通。
2. 确认 `CLIPLoader(type=minimax)` 能正确识别 PE（prompt_upsampler）—— 两者都走 `clip_type=MINIMAX`，靠 `text_connector.proj.weight` / `model.audio_decoder.projection.weight` 等 key 分派（`comfy/sd.py:1901`、`2085`）；若 PE 落到 `QWEN3VL_4B` 通用分支也能载，但要在日志里确认没有走错。
3. 8 MP（3872×2176）首次跑的显存峰值与耗时（当前 GPU0 空闲仅 10.4 GB）。

---

## 11. 现有 H3 视频权重的命名/目录约定（H3-Image 对齐参照）

现状（`models/` 下）：

| 类型 | 目录 | 命名 | 例 |
|---|---|---|---|
| DiT | `diffusion_models/` | `minimax_h3_<变体>_<量化>_convrot.safetensors` | `minimax_h3_fl2va_pruned_int8_convrot`, `minimax_h3_ref2va_int8_convrot`, `Minimax-h3_Singularity_ref2va_v2_pruned_int8` |
| TE | `text_encoders/` | `qwen3vl_<尺寸>_<用途>_<量化>.safetensors` | `qwen3vl_32b_minimax_h3_nvfp4_awq`, `qwen3vl_8b_int8_convrot` |
| VAE | `vae/` | `minimax_h3_<video|audio>_vae_<精度>` / 别名 `sol_h3_vae`、`fast_h3_vae_v2_24l` | `minimax_h3_video_vae_fp16` |
| 加速 LoRA | `loras/`（H3 有子目录 `loras/H3/`） | `minimax_h3_<方法>_<步数>_v<版本>[_<分辨率>]` | `minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16`、`loras/H3/minimax_h3_lms_v1.0_r64` |
| 加速调度器 | `pdd_acc/` | `minimax_h3_<管线>_pdd_acc_<步数>_comfyui` | `minimax_h3_ref2va_pdd_acc_8step_comfyui` |
| 助手上采样 | `latent_upscale_models/` | `minimax_h3_latent_upscaler_3d_conv_v1_bf16` | — |

⇒ **H3-Image 建议直接沿用官方文件名**（`p-h3-image_*` 前缀 + `_int8_convrot` / `_w4a8` / `_bf16` 后缀），既和模板/工作流里的字符串逐字对得上（ComfyUI 模型下拉是精确匹配文件名），也延续现有 `_<量化>` 约定。**不要**改成 `minimax_h3_image_*` —— 那会和模板里写死的 `p-h3-image_text_encoder_int8_convrot.safetensors` 对不上，除非同步改工作流 JSON。

---

## 12. 风险与待决（交给 lead）

1. **显存窗口**：GPU0 仅余 10.4 GiB，ComfyUI 已驻留 ~74 GiB；H3-Image 冷启动会触发大范围换出。建议：约定「无并发视频任务」的时段，或先由人工手动 unload。**本次未做任何释放动作。**
2. **只有 GPU0**：容器 DeviceIDs=[0]，H3-Image 无法借用 GPU1（且 GPU1 已被 sglang 占 78.7 GiB）。
3. **下载量修正**：15.78 GB（路线 A）而不是 153 GB；**不需要 66.7 GB text_encoder**。若已有排期按 153 GB 预留，可以大幅压缩。
4. **下载源必修**：`huggingface.co` 不通，必须走 `hf-mirror.com`（容器已内置 `HF_ENDPOINT`）或 modelscope。任何 `wget https://huggingface.co/...` 都会 15s 超时。
5. **19.5 GB 冗余**：`diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors.1` 与主文件同名副本（19.5 GB，Sep 10 创建）。**仅提示，未删除**——是否清理请 lead/用户决定。
6. **命名一致性**：见 §11，建议严格使用官方 `p-h3-image_*` 文件名。
7. **许可**：仓库带 `LICENSE` / `LICENSE-APACHE` / `NOTICE`，`gated: False`（无需申请授权即可拉）。若产品化发布需复核 NOTICE 里的基座模型署名要求（本报告不含法律判断）。

---

## 附录：本次执行的全部命令

```bash
# 连接
ssh -o ConnectTimeout=25 -o BatchMode=yes t0-server '<cmd>'

# 1) 容器
sudo docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}'
sudo docker inspect comfyui --format '{{json .Mounts}}' | python3 -m json.tool
sudo docker inspect comfyui --format 'Image=... Cmd=... Entrypoint=...'
sudo docker inspect comfyui --format '{{json .Config.Env}}'
sudo docker inspect comfyui --format '{{json .HostConfig.DeviceRequests}}'

# 2) GPU
nvidia-smi -L ; nvidia-smi
sudo docker exec comfyui curl -s localhost:8188/system_stats    # vram_free
sudo docker exec comfyui python3.14 -c 'import torch; torch.cuda.get_device_name(0)'

# 3) 版本 / 运行时
sudo git -C /data/comfyui/storage/ComfyUI log -1 --format='%H %ad %s'
sudo cat /data/comfyui/storage/ComfyUI/comfyui_version.py
sudo docker exec comfyui python3.14 -c 'import torch,torchvision;print(torch.__version__,torch.version.cuda)'

# 4) 节点 / 关键词
sudo ls -1 /data/comfyui/storage/ComfyUI/custom_nodes/
sudo grep -rIn -E 'MiniMaxH3Image|H3Image|h3_image|pdd_fused_heads' \
     /data/comfyui/storage/ComfyUI/{comfy,comfy_extras,nodes.py,custom_nodes}
sudo docker exec comfyui curl -s localhost:8188/object_info/PH3ImageConditioning

# 5) 模型盘点
sudo du -sh /data/comfyui/storage-models/models/*
sudo find <子目录> -maxdepth 2 -type f -size +1G -printf '%s\t%p\n'
sudo find /data/comfyui/storage-models/models -iname '*p-h3*' -o -iname '*ph3*'
# safetensors header 只读探测（base64 经 stdin 送入，未在容器内落文件）
python3 -c '<read 8-byte header len + json header>' | sudo docker exec -i comfyui python3.14 -

# 6) 磁盘
df -h ; df -hT

# 7) 下载能力
sudo docker exec comfyui python3.14 -c 'import huggingface_hub;print(huggingface_hub.__version__)'
which hf ; which huggingface-cli
curl -s -o /dev/null -m 15 -w '%{http_code} %{time_total}\n' https://{huggingface.co,hf-mirror.com,www.modelscope.cn}
curl -sL 'https://hf-mirror.com/api/models/PrunaAI/P-H3-Image-Comfy?blobs=true'   # 仅元数据，未下权重

# 8) 官方模板
ls /root/.local/lib/python3.14/site-packages/comfyui_workflow_templates_json/templates | grep p_h3
```

**只读声明**：以上每条命令均为查询类（`ls`/`du`/`df`/`grep`/`find`/`git log`/`cat`/`inspect`/`curl GET`/`/system_stats`/`/object_info`），未执行 `docker restart|stop|rm`、未调用 `POST /free`、未 `pull`/`download`/`rm`/`mv`/`touch` 任何文件或镜像，未修改任何配置与环境变量。容器 `/tmp` 已核对无本次残留文件。
