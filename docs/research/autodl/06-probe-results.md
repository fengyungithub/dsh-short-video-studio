# 06 · AutoDL 实地探针结果（2026-11-16 · 宁夏 westb 实例）

> 目的：把方案（[`autodl-cloud-image-plan.md`](../../autodl-cloud-image-plan.md)）里所有「待实测」的数字钉死。
> 实例：`ssh -p 12011 root@connect.westb.seetacloud.com`，**无卡模式**启动，hostname `autodl-container-70824fa969-83bbf2b4`。
> 探针脚本：`/tmp/autodl_probe/probe{1..6}.sh`（只读/无损；速度测试用临时文件并删除；`/etc/autodl.sh` 是唯一写入项，用于验证开机钩子，见 §5）。
> 抓取时间：2026-11-16 17:10–17:20 (+08:00)。

---

## 0. 结论速览（**4 条推翻原假设**）

| # | 原假设 | 实测 | 影响 |
|---|---|---|---|
| 1 | 基础镜像是 PyTorch 2.8/cu128 | **miniconda3 + Python 3.12.3 + torch 2.12.1+cu130 / CUDA 13.0**；`python`/`pip` **不在 PATH**；无 node/ffmpeg/aria2 | §4.1 基线要改写；构建脚本必须走 `/root/miniconda3/bin/python` 或先 activate；**R1 版本走廊风险下降**（cu130 vs 本机 cu132） |
| 2 | `/root/autodl-pub` 可能有 AI 权重（第一优先级来源） | **只有 CV/NLP 数据集**（ImageNet/COCO/KITTI/nuScenes…），`minimax/h3/qwen/wan/flux` **0 命中** | 降级为「机会性探测」；主来源改为 ModelScope |
| 3 | Art 公共模型库 `/.autodl` 可软链 | **`/.autodl` 根本不存在**（挂载只存在于「应用实例」） | Art 级从"第二优先"直接**关闭**（普通容器实例无此路径） |
| 4 | hf-mirror 是可用兜底（9.4MiB/s） | **0.24–0.56 MiB/s**（单流/4 并发都试过）；ModelScope **9.4–11.4 MiB/s** | 源顺序改为 **ModelScope 主、hf-mirror 最后**；首启时间重算 |

另外 3 条重要发现（新能力，不是推翻）：

- **`/etc/autodl.sh` 是平台官方开机钩子候选**：`/init/bin/customer.cmd.sh` 会 `bash /etc/autodl.sh`（默认不存在）；手动调用已验证生效 ⇒ 比 `.bashrc` 守卫干净（**待重启验证是否自动执行**，§5）。
- **数据盘 2.1–2.2 GB/s**（dd direct，256MB）⇒ 「落盘后加载 ≈1–2GB/s」的假设成立。
- **`cg` CLI 可用**（`pip install codewithgpu` 后 `/root/miniconda3/bin/cg` 能 `down`）——只是库里没有我们的文件（`02` §16）。

---

## 1. 实例身份与资源

| 项 | 实测 |
|---|---|
| 时间 / OS | 2026-11-16 17:10 +08:00；**Ubuntu 22.04.5 LTS** |
| 宿主 | `autodl-container-70824fa969-83bbf2b4`，kernel 5.15.0-78 |
| CPU 型号 | **AMD EPYC 9654 96-Core**（宿主） |
| **cgroup CPU** | `cpu.max = 50000 100000` ⇒ **0.5 核** |
| **cgroup 内存** | `memory.max = 2147483648` ⇒ **2 GiB** |
| `nproc` / `free` | **192 / 386GB（宿主视角，误导！）**——判断实例规格只能用 cgroup |
| PID 1 | `bash /init/boot/boot.sh`（**无 systemd**） |
| 出口 IP / 地区 | `116.172.93.210`，中国 宁夏 中卫 联通（`westb`） |
| GPU（无卡模式） | `nvidia-smi` 不存在、`/dev/nvidia*` 不存在；`/opt/nvidia` 1.3GB 库文件在 |
| 端口占用 | 6006 / 6008 / 8188 / 3080 / 3090 **全部空闲**；6006 本地 bind 测试 200 OK |

## 2. 磁盘与 IO

| 项 | 实测 | 含义 |
|---|---|---|
| 系统盘 | overlay 30G，`df` 显示 **used 52M**（只是**可写层**，镜像层不计） | **不能靠 `df -h /` 判断镜像体积**；真实体积要在保存镜像后看 `image_size` |
| 系统盘大件 | `/root/miniconda3` **5.7G**、`/opt/nvidia` **1.3G**、`/usr` **7.2G** | 基础镜像体量 ≈ 12–14GB 的量级（含 torch） |
| 数据盘 | `/dev/md0` **50G xfs** on `/root/autodl-tmp` | 默认 50G，需扩到 200GB |
| **顺序写** | `dd oflag=direct bs=1M count=256` → **2.2 GB/s** | 权重落盘快 |
| **顺序读** | `iflag=direct` → **2.1 GB/s** | 「加载 21GB ≈10–20s」ok |
| 磁盘型号 | 宿主 2×7T SAMSUNG MZQL27T6HBLA + 1×1.7T | NVMe 本地盘 |
| `/root/autodl-fs` | **不存在**（文件存储未挂载） | 方案里"autodl-fs 缓存小件"不可依赖 |
| `/autodl-pub` | `/dev/md0 ro` + `AutoFS:fswestb1 on /autodl-pub/data fuse.autofs` | 平台公共数据，网络挂载 |

## 3. 基础镜像内容（决定构建脚本怎么写）

| 项 | 实测 |
|---|---|
| Python | **`/root/miniconda3/bin/python` = 3.12.3**；`python`/`pip` **不在 PATH**（`command not found`） |
| torch | **2.12.1+cu130 / CUDA 13.0**（已在 base 环境里） |
| conda 环境 | 只有 `base`；`.condarc` 用清华源 |
| pip | 24.0；`/etc/pip.conf` → **阿里云 PyPI 镜像**（`mirrors.aliyun.com`） |
| 预装包 | 330 个站点包（jupyter 全家桶、cuda-toolkit 13.0.2、cryptography 等）；**没有 transformers/accelerate/opencv** |
| node / ffmpeg / aria2c | **都没有**（git 2.34.1、cmake 3.22.1、gcc 11.4 有） |
| `/root` | 只有 `miniconda3`、`autodl-tmp`、`autodl-pub`（软链）、`.bashrc/.condarc/.jupyter` 等；**没有 ComfyUI** |

> 构建含义：`provision` 里**不要装 torch**（会重复下载 + 撑系统盘），改用 `/root/miniconda3/bin/python -m pip`；Node/ffmpeg/aria2 要自己装；ComfyUI 依赖要全装。

## 4. 平台进程与「开机自启」

`ps -ef`（PID 710 = supervisord 的子进程）：

| PID | 进程 | 备注 |
|---|---|---|
| 1 | `bash /init/boot/boot.sh` | 平台 init（**不是 systemd**） |
| 710 | `/bin/supervisord -c /init/supervisor/supervisor.ini` | 平台自己用 supervisord |
| 725 | `autopanel serve --work-dir=/root/autodl-tmp` | AutoPanel（网盘/公网面板） |
| 730 | `sshd` | SSH |
| 731 | `tensorboard --port **6007**` | **6007 被占**，与 6006/6008 无关 |
| 734/735 | `proxy -c /init/proxy/proxy.ini`（+hot-backup） | 端口映射代理（配置加密，读不出） |
| 736 | `jupyter-lab --config=/init/jupyter/jupyter_config.py` | 监听 **8888**，`base_url=/jupyter/`，token 写死在 config |

**自启相关事实**：

- `systemctl` 不可用（`System has not been booted with systemd`）；`/etc/rc.local` **不存在**。
- **`/init/bin/customer.cmd.sh` 会执行 `bash /etc/autodl.sh`**；`/etc/autodl.sh` 默认**不存在**，我创建后**手动调用 customer.cmd.sh 能执行**（marker 落盘）。
  ⇒ **疑似官方"开机执行脚本"钩子**：我们只要在镜像里放 `/etc/autodl.sh`，就可能实现真自启。**待验证**：需要关机→开机一次，看 `autostart-marker.log` 是否新增（见 §9）。
- `/init` 目录**可写**（root）；`/init/jupyter/jupyter_config.py` 可改（但改平台文件有风险，优先用 `/etc/autodl.sh`）。
- `/root/.bashrc` 第 101 行 `source /etc/autodl-motd` ⇒ 平台会维护 `.bashrc`，我们的 `.bashrc` 守卫要放在末尾并幂等。
- `/init/boot`、`/init/supervisor` 在运行后**不可见**（挂载/隐藏），别指望从里面改东西。

## 5. 平台公共资源：实际有没有货

### 5.1 `/root/autodl-pub`（→ `/autodl-pub/data`，fuse 网络盘，只读）

- 顶层 28 个目录，**全是数据集**：ImageNet 158G、nuScenes 549G、LaSOT 287G、KITTI 133G、TT100K 107G、SemanticKITTI 83G、Vimeo-90k 82G、GOT10k 72G、COCO2017 26G、CelebA 22G …（还有 BERT-Pretrain-Model 一个 NLP 模型）。
- **`minimax` / `h3` / `qwen` / `wan` / `flux` 关键词 0 命中**。
- 另有 `.sys/{tmp,uploads}`（平台内部元数据）。

### 5.2 Art 公共模型库 `/.autodl`

- **不存在**（`ls: cannot access '/.autodl'`）；`mount` 里也没有。
- 与文档一致：`app_model` 页属于「应用」章节，原文「挂载到所有用户**应用实例**容器的 `/.autodl/` 路径下」——**普通容器实例没有这个挂载**。

### 5.3 `cg` CLI（CodeWithGPU）

- `pip install codewithgpu` 后 `/root/miniconda3/bin/cg` 可用；`cg down <model>/<file> -t <dir>` **确实开始下载**（25 秒内建立了目标目录，被 timeout 杀掉）。
- 但 `02` §16 的全量 API 扫描结论：**我们需要的 12 个文件在公共库里 0 命中**（H3 全库无文件）。

## 6. 网络实测（0.5 核无卡模式）

| 通道 | 单流 | 4 并发 | 结论 |
|---|---|---|---|
| **ModelScope**（`api/v1/models/.../repo?...`） | **4.5 MB/s**（16MB/3.7s） | **9.4–11.4 MiB/s**（64MiB/5.6–6.8s） | **唯一可用主通道**；并发提升 ~2.3× |
| hf-mirror（`resolve/main/...`） | **0.24 MB/s**（110s 只拿 27MB） | **0.56 MiB/s**（100s 拿 58/64MiB） | **几乎不可用**（宁夏联通线路/xet 跨境）；降级为最后尝试 |
| 直连 `huggingface.co`（`source /etc/network_turbo` 后走代理 `10.37.1.23:12798`） | **0.77 MB/s**（16MB/21.7s） | 未测 | 比 hf-mirror 好，但仍远慢于 ModelScope |
| GitHub | `https://github.com` **200**，`git ls-remote ComfyUI` 成功 | — | git clone 可行 |
| pip | 阿里云镜像；小包 516KB/≈1s | — | 可用 |

> ⚠️ 这组数字是 **0.5 核 + 2GB** 下的，TLS 加解密是 CPU-bound；**开卡模式（8 核/GPU）必须复测**——按 4 并发的 CPU 瓶颈推算，开卡后 ModelScope 有望到 30–80MB/s，88.58GB 首启可从 2.5h 降到 20–50min。

## 7. 对方案的具体修正（已同步进主文档）

1. **§4.1 基线**：AutoDL 官方 **miniconda3（Python 3.12.3 + torch 2.12.1+cu130）**；不重装 torch；路径用 `/root/miniconda3/bin/python`。
2. **§4.6 版本走廊**：本机 = torch 2.15dev+cu132；AutoDL = 2.12.1+cu130 ⇒ 差距缩小（R1 从"高"降为"中"，仍需 int8 冒烟）。
3. **§5.4 源优先级**：`/root/autodl-pub`（实测无 AI 权重）→ 降为机会性；**ModelScope 升为主通道**；hf-mirror 降为最后；`/.autodl` **关闭**（不存在）。
4. **§6.1 时间预算**：88.58GB 在无卡模式 ModelScope ≈ 2.3h；开卡后待测（预计 20–50min）。
5. **§7.2 自启**：新增**官方钩子 `/etc/autodl.sh`** 作为主路径候选（待重启验证）；`.bashrc` 守卫降为兜底；`/init` 可写但不改平台文件。
6. **§4.4 体积预算**：基础层 ≈ 12–14GB（miniconda 5.7G + /opt/nvidia 1.3G + /usr 7.2G + OS），需要把 ComfyUI+DSH 压在 ≤14GB 才能守住 30GB。
7. **新增风险**：`df -h /` 只反映可写层（52M）⇒ **镜像体积必须用"保存后再看 image_size"来验收**，不能看 df。

## 8. 必须开卡后复测的项（M0 剩余）

1. ModelScope / hf-mirror / GitHub 在 **8 核**下的速率（决定首启时间与是否要"下载卡"）。
2. `nvidia-smi`、驱动版本、**torch 2.12.1+cu130 与 comfy-kitchen 0.2.41 的 int8 兼容性**（R1 的真正验证）。
3. 6006/6008 的外部映射地址 + `/ws` 是否 101（需要控制台「自定义服务」地址）。
4. 保存镜像后的 `image_size`（体积验收）。

## 9. 待验证：`/etc/autodl.sh` 是否随开机自动执行

已在实例上创建 `/etc/autodl.sh`：

```bash
#!/bin/bash
echo "[probe] $(date -Is) autodl.sh executed" >> /root/autodl-tmp/autostart-marker.log
```

- 手动 `bash /init/bin/customer.cmd.sh` → marker **已写入**（钩子链路成立）。
- **还需要一次"关机 → 开机"**：若 marker 新增一行，则 `/etc/autodl.sh` 就是官方自启点，方案 §7.2 可直接从"手动 start.sh"升级为"真自启"；若不执行，退回 `.bashrc` 守卫 + 手动 `start.sh`。

---

## 11. 补充探针：容器实例 Pro（westd，2026-11-16 17:30）

用户提供第二台实例 `ssh -p 34043 root@connect.westd.seetacloud.com`（**容器实例 Pro**，hostname `autodl-pro-7948539d2f01`，宁夏中卫**电信**线路，无卡模式）。这是本轮**最有价值的发现来源**。

### 11.1 实例形态差异（Pro vs 普通）

| 项 | 普通（westb） | **Pro（westd）** |
|---|---|---|
| 系统盘 | overlay 30G | overlay 30G（可扩到 500G，付费） |
| **数据盘** | `/dev/md0 50G` on `/root/autodl-tmp` | **没有**（`/root/autodl-tmp` 只是系统盘上的目录） |
| 公共数据 | `/autodl-pub`（数据集，fuse） | `/autodl-pub` + **`/.autodl-model`（14TB 模型库！）** |
| 驱动 | 无（无卡） | `595.71.05`（`/proc/driver/nvidia/version`），但 `/dev/nvidia*` 不存在 |
| torch | 2.12.1+cu130 | 2.12.1+cu130，`cuda.is_available()=False` |
| cgroup | 0.5 核 / 2GiB | **0.5 核 / 2GiB**（Pro 也可以无卡开机） |

### 11.2 `/.autodl-model`：14TB 平台公共模型库（本次最大发现）

```text
/dev/md0 on /.autodl-model type xfs (ro,...)          # 14T，已用 8.4T
AutoFS:cgpublic2 on /.autodl-model/data type fuse.autofs (ro)
```

- **按 HF 组织分目录**：`Comfy-Org` 614G、`Abiray` 522G、`Lightricks` 487G、`MiniMax` 465G、`Wan-AI` 359G、`black-forest-labs` 345G、`Qwen` 308G、`Kijai` 292G、`lightx2v` 272G、`users` 2.3G…
- **读速**：`dd bs=1M count=32 iflag=direct` = **319 MB/s**（网络盘，但远好于公网下载）。
- **覆盖我们的默认 12 个文件：5 个**（且文件名与 ComfyUI 完全一致）：

| 文件 | 库内路径 | 大小 |
|---|---|---|
| `minimax_h3_ref2va_pruned_int8_convrot.safetensors` | `Comfy-Org/MiniMax-H3/diffusion_models/` | 20G |
| `minimax_h3_fl2va_pruned_int8_convrot.safetensors` | 同上 | 20G |
| `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` | `Comfy-Org/MiniMax-H3/text_encoders/` | 15G |
| `minimax_h3_video_vae_fp16.safetensors` | `Comfy-Org/MiniMax-H3/vae/` | 4.9G |
| `minimax_h3_audio_vae_fp32.safetensors` | 同上 | 578M |

- **缺**：Qwen-Image 2.1 的 Comfy 重打包版（3 个，17.29GB；库里只有 `Qwen/Qwen-Image-2.1` 的 **diffusers 目录式**，以及旧版 `Comfy-Org/Qwen-Image_ComfyUI`）与 H3 的 4 个 turbo LoRA（7.84GB；库里 `Kijai/MiniMax-H3-experimental/loras/` 只有 rank256 的 ref LoRA，`lightx2v` 只有 Wan2.2 蒸馏模型）。
- 额外可用的：H3 `w4a8_mixed`（12.5G/11.7G）、`int8_convrot` 视频 VAE（3.1G）、GGUF（Abiray）、`ComfyUI-MiniMax-H3-Turbo.zip`（**是节点包，不是权重**）。

### 11.3 网络（westd 电信 vs westb 联通）

| 通道 | westb（联通） | **westd（电信）** |
|---|---|---|
| ModelScope 4×16MB | 9.4–11.4 MiB/s | **16.17 MiB/s** |
| hf-mirror 4×16MB | 0.56 MiB/s | **2.57 MiB/s** |
| 直连 HF（network_turbo） | 0.77 MB/s | 未测 |

⇒ **线路差异明显**；ModelScope 仍是唯一可用主通道，hf-mirror 即使"好一点"也只有 2.5MiB/s。

### 11.4 开机钩子复现（第二实例）

- `/etc/autodl.sh` 在 Pro 上**同样默认不存在**；创建后 `bash /init/bin/customer.cmd.sh` 立即执行（marker 落盘）。
- ⇒ 钩子链路在两个产品线上一致，**只剩"开机是否自动跑"未验证**（需要一次关机→开机）。

### 11.5 🔑 R1 的 CPU 侧判定：`comfy-kitchen 0.2.41` 签名正确

在 Pro 实例（Python 3.12.3 / torch 2.12.1+cu130）上 `pip install comfy-kitchen==0.2.41` **成功**，且：

```text
int8_linear(x, weight, weight_scale, bias=None, out_dtype=None, convrot=False,
            convrot_groupsize=256, input_act=None, **input_act_weight**=None,
            input_act_eps=0.0, residual=None, residual_scale=None)
```

**`input_act_weight` 参数存在** ⇒ `workflows-catalog.md` 里记录的那个报错（`int8_linear() got an unexpected keyword argument 'input_act_weight'`）**不会发生**。
还剩 GPU 侧验证：`int8_attention_is_available(torch.device("cuda"))`、`mm_int8` 小张量、真实采样（需要开卡）。

### 11.6 对方案的修正（Pro 模型库改变了权重策略）

1. **新增来源层「平台模型库 `/.autodl-model`」（Pro）→ 优先级最高**：命中即 `ln -s` 进 ComfyUI `models/`，**零下载**。
2. **镜像要自适应**：启动时若 `/.autodl-model/data/Comfy-Org/MiniMax-H3` 存在 → 软链这 5 个文件；否则从 ModelScope 下载。**同一镜像同时服务普通/Pro**。
3. **仍需下载的只剩 25.13GB**：Qwen-Image 2.1（17.29）+ H3 LoRA（7.84）。首启时间从"88.58GB"降到"25.13GB"：无卡 0.5 核 ≈ 26–30min，开卡后预计 5–10min。
4. **Pro 没有数据盘**：权重要么软链到模型库（推荐），要么占系统盘（30G→需扩容）。**Pro 不适合"把 88GB 权重拷到本地"**。
5. **模型库是网络盘（319MB/s）**：首次加载 21GB UNet ≈ 66s（本地盘 10s）；依靠 page cache 第二次约 0。要么接受，要么把常用文件 `cp` 到系统盘（空间换速度）。

---

## 12. M1 构建实测（2026-11-16 19:00，Pro 实例 / 无卡 0.5 核）

### 12.1 学术加速的边界（官方文档 + 实测）

`https://www.autodl.com/docs/network_turbo/`：代理只覆盖 **`github.com` / `githubusercontent.com` / `githubassets.com` / `huggingface.co`**（「不承诺稳定性」），`source /etc/network_turbo` 后 `https_proxy=http://10.37.1.23:12798`。

| 目标 | 是否走代理 | 实测 |
|---|---|---|
| `github.com`（git clone） | ✅ | **ComfyUI v0.45.4 clone 19s / 65MB** |
| `codeload.github.com`（tarball） | ❌ **不在名单** | **60–85 KB/s**（同一份源码，差 ~40 倍） |
| `mirrors.aliyun.com`（pip/apt） | ❌（`no_proxy` 里显式加） | pip 直连 **11.6 MB/s** |
| `huggingface.co`（直连） | ✅ | 0.77 MB/s（仍不如 ModelScope） |

**结论**：GitHub 源码必须走 `git clone`（别用 codeload）；**pip/apt 必须显式去掉代理**（`env -u http_proxy -u https_proxy`），否则 pip 会卡在下载前。

### 12.2 0.5 核上的 pip 特征

- 现象：pip 进程 0% CPU、无 socket、site-packages 长时间不增长。
- 原因：**在回溯解析 `scipy` 的几十个版本**（ComfyUI requirements 未 pin scipy；dry-run 80s 后仍在挑，最终选 `scipy-1.18.1`）。
- 结论：慢在**依赖解析**而不是网络；0.5 核下解析 ≈3–5 分钟，之后才开始下载（磁盘 `/` 从 1.0G → 2.2G 可观测）。
- 优化建议（后续）：在 constraints 里 pin `numpy/scipy/Pillow` 等大包版本，减少回溯。

### 12.3 ComfyUI 版本选点（实测）

- 选 **tag `v0.45.4`（`2aa4d535a76e4b6acf6a94f263bc482430c396dd`）**。
- 核心节点核对（`grep comfy_extras`）：`RelayVSRConditioning`（nodes_wan.py）、`FrameInterpolate`（nodes_frame_interpolation.py）、`MiniMaxMusic3TextEncode`（nodes_minimax_music.py）、`TextEncodeQwenImage21`（nodes_qwen.py）、`MiniMaxH3ReferenceToVideo`（nodes_minimax_h3.py）**全部存在**。
- `MiniMaxH3MotionContext` 不在 core（第三方 `ComfyUI-H3-Motion-Context`），符合预期。

### 12.4 构建脚本已按上述事实修正

- `20-comfy.sh`：`git clone --branch v0.45.4 --depth 1`（走代理）+ 核心节点 grep 自检；pip 三步都 `env -u http_proxy …`。
- `10-system.sh`：ffmpeg/aria2c/jq 已存在则跳过 apt；apt 也去代理。
- `00-env.sh`：默认 `source /etc/network_turbo`（`SVS_NET_TURBO=0` 可关），并把 `modelscope.cn / aliyun.com / mirrors.* / npmmirror.com` 加进 `no_proxy`。

---

## 13. M1 首次构建结果（2026-11-16 19:27–19:40，Pro 无卡实例）

### 13.1 环境构建：13/13 PASS

`99-verify.sh` 输出（全部通过）：

| 检查 | 结果 |
|---|---|
| torch 2.12.1+cu130 / comfy-kitchen / `int8_linear` 含 `input_act_weight` | ✅ |
| ComfyUI `2aa4d535a76e`（v0.45.4） | ✅ |
| 5 个第三方节点目录（ctx / 2K / OpenH3 / PDD / SolAttn） | ✅ ×5 |
| dsh 0.2.2-rc.1 + home 模板 | ✅ |
| runtime 文件（svs-start / edge.mjs / /root/start.sh / /etc/autodl.sh） | ✅ |

### 13.2 静态能力矩阵：npm 1.19.0 = 10/10 全绿

用 `verify-capabilities.mjs --repo <插件安装目录> --static`：

```
OK audio.music / image.crop / image.from_video / image.image2image / image.text2image
OK video.image2video / video.interpolate / video.reference2video / video.regenerate / video.upscale
INFO 无内置清单：video.text2video, audio.tts
```

> 注意版本差异：**npm 上的 1.19.0 仍是 10 个能力（含 upscale/regenerate）**；仓库分支（refine 契约）是 **9 个能力（upscale+regenerate 合并为 video.refine）**。镜像装的是 1.19.0，所以验收口径以"10/10"为准；等 refine 版本发布再切 9/9。

### 13.3 关键限制：2GB 无卡内存跑不了 ComfyUI

- `start.sh` 已自动检测 CUDA 并加 `--cpu`（日志 `Device: cpu`，启动成功）。
- 但 ComfyUI 在导入 torch/transformers/节点后 **被 OOM killer 杀掉**（cgroup `memory.max=2GiB`；dsh/edge 也一起被挤掉，6006/6008 无监听）。
- 结论：**无卡模式只适合装环境 + 静态校验**；起服务、能力探测、int8 冒烟都必须开卡（1 卡 = 8 核/32G 起）。

### 13.4 构建期踩到的坑（已修进脚本）

| 坑 | 现象 | 修法 |
|---|---|---|
| codeload 不走学术加速 | 60KB/s | 改 `git clone --branch v0.45.4`（19s/65MB） |
| pip 走代理 | 卡在下载前 | `env -u http_proxy` 直连阿里源 |
| pip 回溯 scipy | 0.5 核解析 3–5 分钟 | constraints 钉 `scipy==1.18.1` |
| 模板 media 包太大 | 下载数百 MB | 默认跳过 `comfyui-workflow-templates*`（`SVS_SKIP_TEMPLATES=0` 可开） |
| npm 走 npmjs + 代理 MITM | `SELF_SIGNED_CERT_IN_CHAIN` | registry 改 npmmirror + 去代理 |
| `dsh plugin` 需要 pnpm | `spawn pnpm ENOENT` | 先 `npm i -g pnpm` |
| `pkill -f` 自伤 | 命令把自己杀了 | 用 `[b]uild-all` 之类的括号技巧或按 PID |

---

## 14. First light：H3 fast 真机出片（2026-11-16 20:06–20:15）

开卡后实例：**RTX PRO 6000 Blackwell 96GB**、driver 580.95.05、cgroup **22 核 / 110 GiB**、torch 2.12.1+cu130 `cuda_available=True`。

### 14.1 零下载权重 + 一次成功

- 从 `/.autodl-model/data/Comfy-Org/MiniMax-H3/` **软链** 5 个核心文件（2 UNet + CLIP + 2 VAE，63.45GB，0 下载）。
- 只下载了 **`minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors`（1.96GB）**：直连 ModelScope ≈10MB/s，约 3 分钟（**不要走学术加速代理**，会掉到 2.3MB/s）。
- 用插件 manifest 编译图（`buildGraphFromManifest` + scalar 注入），提交 ComfyUI `/prompt`：

| 指标 | 实测 |
|---|---|
| 配置 | `minimax-h3-ref2v-fast`，832×480，56 帧，24fps，4 步 |
| **耗时** | **87.2s**（`Prompt executed in 85.09s`） |
| 产物 | `svs-smoke_00001_.mp4` 1.3MB；**h264 832×480 2.33s + aac 音频 2.325s** |
| 模型加载 | 20GB UNet 从 `/.autodl-model` 读到显存（日志 `Model storage policy ...`），LoRA 正常挂载（16 节点含 1 个 Lora 节点） |

产物：[`assets/h3-fast-smoke.mp4`](assets/h3-fast-smoke.mp4)。

### 14.2 R1（int8）最终判定：通过

```text
int8_attention_available: True
quantize_int8_rowwise → int8 int8；mm_int8(int8,int8) → int32 ✅
H3 真实 int8_convrot 采样 4 步成功（更强证据）
```

> 之前 `mm_int8(bf16,bf16)` 报 AssertionError 是**用法错误**（它要 int8 输入），不是内核问题。

### 14.3 能力矩阵（活体探测）

`verify-capabilities.mjs --comfy http://127.0.0.1:8188`：

| 结果 | capability |
|---|---|
| ✅ 8 个 | audio.music / image.crop / image.from_video / image.image2image / image.text2image / video.interpolate / video.regenerate / video.upscale |
| ❌ 2 个 | video.reference2video / video.image2video —— 只缺 `MinimaxH3LatentUpscaler3DRefineHandoff`（**-2k 变体**用） |

原因：上游 `Comfyui_Minimax_h3_latent_Upscaler`（HEAD `f34cadb`）只提供 `MinimaxH3LatentUpscaler3D` / `...Node2D`，**没有 `...3DRefineHandoff`**。该节点只被 `priority<0` 的 `-2k` 变体引用，**默认三档不受影响**（fast 已实测出片）。

### 14.4 开机自启：`/etc/autodl.sh` 实测**不会执行**

- 关机 → 开卡 → 开机后，`/root/autostart-marker.log` **仍是 1 行**（只有我们手动调用那次）。
- 结论：`/init/bin/customer.cmd.sh → /etc/autodl.sh` 这条链路**不会在开机时被触发**（或触发条件未知）。自启主路径改为 **`/root/.bashrc` 幂等守卫**（已写入实例：`pgrep -f dsh-svs/edge` 不存在则 `setsid svs-start`），并保留 README 的「开机后跑 `bash /root/start.sh`」。

### 14.5 端口与体积

| 项 | 实测 |
|---|---|
| 8188（ComfyUI） | 200 |
| 6006（edge） | **401**（无 token）→ 带上 `?t=` 后 200 |
| 6008（DSH） | **401**（无 token）→ 日志里带 `?token=` 的 URL 可用 |
| 可写层占用 | **5.4GB**（miniconda 7.0G / dsh 1.2G / ComfyUI 135M / src 38M / runtime 37M + LoRA 1.9G + 产物） |
| 预计镜像 | 基础层 ~14G + 增量 ~5G ⇒ **~19GB**（待保存后看 `image_size` 确认） |

---

## 15. 公共模型库实测：13/13 零下载（Pro 实例，2026-11-16 21:5x）

用登录态 API `https://www.autodl.art/api/v1/application/model/file/search`（用户 token，仅本地 `/tmp` 保存、不入库）逐个搜索并落到实例上验证：

### 15.1 `/.autodl` 是本地库的软链

```text
/.autodl -> ../../.autodl-model/data     （Pro 实例；14TB 模型库，只读）
```

库里同时有两种路径：

- **仓库结构**：`Comfy-Org/MiniMax-H3/diffusion_models/...`（H3 核心 5 件都在）
- **md5 分桶**：`7c/40/26/<md5>`（用户上传；Qwen-Image 2.1 三件套、H3 各 LoRA 都在）

### 15.2 我们默认清单 + 之前"无源"的 i2v-fast LoRA：**13/13 命中**

| 文件 | 库内路径 | 大小 |
|---|---|---|
| H3 `ref2va_pruned_int8_convrot` / `fl2va_pruned_int8_convrot` | `Comfy-Org/MiniMax-H3/diffusion_models/…` | 20.97GB ×2 |
| H3 `qwen3vl_32b_minimax_h3_nvfp4_awq` | `Comfy-Org/MiniMax-H3/text_encoders/…` | 15.69GB |
| H3 `video_vae_fp16` / `audio_vae_fp32` | `Comfy-Org/MiniMax-H3/vae/…` | 5.21 / 0.61GB |
| Qwen `qwen_image_2.1_int8_convrot` | `7c/40/26/7c4026516e59abf14c6d2eea96f5b64d` | 7.26GB |
| Qwen `qwen3vl_8b_int8_convrot` | `6f/32/f9/6f32f9794879cea9e29830e9262c019c` | 9.35GB |
| Qwen `qwen_image_2.1_vae_bf16` | `e9/91/c8/e991c8302f76ed7491244e0a5f0b64db` | 0.68GB |
| H3 `ref2v_turbo_4step` / `ref2v_turbo_8step_768p` | `07/a6/21/…` / `77/0c/18/…` | 1.96GB ×2 |
| H3 `fl2v_turbo_4step_768p` / `fl2v_turbo_8step` | `4b/60/01/…` / `34/96/d1/…` | 1.96GB ×2 |
| **H3 `fl2v_lightx2v_turbo_4step_v0.1_comfy`（此前判定无公开源）** | `22/c2/5d/22c25df01d04672b4cce0a80add3a64a` | 1.96GB |

⇒ **默认 profile 在 Pro/应用实例上 = 0 下载**（`06` 之前按 ModelScope 估的 25.13GB/88.58GB 都不需要）。

### 15.3 已固化为启动步骤

- `deploy/runtime/link-from-library.py`：按上表软链（幂等；库不存在自动跳过）。
- `start.sh` 启动前自动执行 → 日志 `[library] lib=/.autodl linked=0 skipped=13 missing=0`。
- 普通实例没有 `/.autodl`（只有 `/root/autodl-pub` 数据集）⇒ 自动回落到 ModelScope 下载。

### 15.4 外部端口（实测与容器端口不同）

| 项 | 实测 |
|---|---|
| 用户给的 `https://<host>:6006/` | **connection refused**（6006 是容器内端口） |
| 真实外部端口 | **`https://<host>:8443/`**（`nc` 只有 8443 open） |
| 无 token | 401 |
| `?t=<edge.token>` | 302 + `Set-Cookie` |
| 带 cookie 再访问 | **200** |
| `/healthz` | `{"ok":true,"comfy":"127.0.0.1:8188","weights":"127.0.0.1:3090"}` |

**6006 与 6008 是「同一端口、不同主机名」**（实测 2026-11-16）：

| 服务 | 外部地址 | 无 token | 带 token | 带 cookie |
|---|---|---|---|---|
| 6006 ComfyUI | `https://u1282418-….westd.seetacloud.com:8443/` | 401 | `?t=<edge.token>` → 302 | 200 |
| 6008 DSH | `https://**uu**1282418-….westd.seetacloud.com:8443/`（**双 u**） | 401 | `?token=<launch token>` → 303 | 200 |

> **DSH token 每次启动都会变**（launch token），必须从 `logs/dsh.log` 最后一条 `dsh web:` 取；`status.sh` 现在直接打印「<控制台地址> + 当前 token」模板。edge token 相对稳定（存在 `edge.token`，可 `--rotate-token` 轮换）。
>
> 多人共享同一实例的链接违反《实例自定义服务补充协议》（仅科研、仅本人、不得转发）；外网用户的正确姿势是**各自租实例、各自取 token**。

### 15.5 出图/出片复测（GPU 恢复后）

| 任务 | 结果 |
|---|---|
| `qwen-image-21-t2i-fast` 1024×1024 / 20 步 | **33.1s** → [assets/qwen21-t2i-smoke.png](assets/qwen21-t2i-smoke.png) |
| `minimax-h3-ref2v-balanced` 832×480 / 56 帧 / 8 步 | **81.2s** → [assets/h3-balanced-smoke.mp4](assets/h3-balanced-smoke.mp4)（并落 draft latent，说明旁路节点正常） |
| `minimax-h3-ref2v-fast` 832×480 / 56 帧 / 4 步 | 87.2s → [assets/h3-fast-smoke.mp4](assets/h3-fast-smoke.mp4) |

---

## 16. 拓扑切换：6006=DSH（无 token）/ 6008=ComfyUI（无鉴权）（2026-11-16）

用户要求互换端口、两边都不要 token、都 `0.0.0.0`。

**关键事实**：DSH **没有**关闭浏览器鉴权的开关（源码 `dsh-client-connection` 的 `BrowserAuth` 强制 `?token=` → 签名 cookie；401 是设计）。所以「浏览器无 token」只能用**透明代做交换**：

```text
浏览器 ──► 0.0.0.0:6006  dsh-front.mjs ──► 127.0.0.1:8080  dsh web
                │  启动时用 launch token 请求 /?token=… 拿到 Set-Cookie
                └─ 之后每个请求自动带该 cookie；上游 401 时重新交换并重试一次
浏览器 ──► 0.0.0.0:6008  ComfyUI（--listen 0.0.0.0，无鉴权）
```

| 容器端口 | 服务 | 外部地址（实测形态） |
|---|---|---|
| 6006 | `dsh-front` → DSH | `https://u<sn>-<uuid>.westd.seetacloud.com:8443/`（**无 token**） |
| 6008 | ComfyUI | `https://uu<sn>-<uuid>.westd.seetacloud.com:8443/`（**无鉴权**） |

- 新增 `deploy/runtime/dsh-front.mjs`；`start.sh` 先起 DSH(8080)，从 `dsh.log` 抓 launch token 写 `dsh.token`，再起 `dsh-front(6006)`；ComfyUI 改 `--listen 0.0.0.0 --port 6008`。
- 风险提示：这两个端口现在是**完全开放**的（任何拿到 URL 的人都能用你的 GPU / 画布）；平台协议要求「仅本人使用、不得转发」，请勿外传。

**2026-11-16 22:1x 实测（无卡模式，只起 DSH）**：

| 检查 | 结果 |
|---|---|
| `https://u…:8443/`（外网，无 token） | 302 → `/?token=…` → 303 → **200**（`<title>DeepSeek Harness`） |
| 静态资源 `/assets/index-*.js` | 200（text/javascript） |
| `GET /connect`（无 token） | front 自动补 token → 302 `./api/remote.mux` + v2 cookie |
| `WS /api/remote.mux`（带 cookie） | **101 Switching Protocols**（外网 nginx 映射支持 WS） |
| 刷新（已有 v2 cookie 再开 `/`） | 302 → token → 303 → **200**（多一次跳转，可接受） |
| `/healthz` | 200 |

> **最终设计（浏览器完全不持有 DSH cookie）**：front 启动时在服务端换好 **v1（首页）与 v2（/api、WS）** 两个 cookie，按路径注入，`Set-Cookie` 一律不发给浏览器；`/connect` 直接回 302 `/api/remote.mux`。这样绕开了 DSH「v1/v2 同名 cookie 互挤」的问题（实测：浏览器带 v1 调 `/api/directoryPicker/list` 会 401）。
>
> 最终外网实测（不带任何 token/cookie）：`/` → **200**；`POST /api/directoryPicker/list` → **200**（返回 `/root` 目录）；`WS /api/remote.mux` → **101**；静态资源 **200**。
>
> **三个已修的真实故障**：
> 1. **多个 DSH 并存**（`EADDRINUSE 8080`）→ token 文件与监听进程不一致 ⇒ 401。修：`start.sh` 加 `flock` + 启动前清理残留 `dsh web`。
> 2. **v1/v2 cookie 同名互挤**（浏览器带 v1 调 `/api` 必 401）→ 修：front 服务端持有两个 cookie、按路径注入、`Set-Cookie` 不下发。
> 3. **Origin 校验 403**：DSH `isTrustedApiRequest` 要求 `Origin` 的 host 等于 Host（127.0.0.1:8080），浏览器发外域 Origin ⇒ 403。修：front 对上游**剥掉 `Origin`/`Referer`**、`Sec-Fetch-Site` 强制 `same-origin`。
> 4. **WS 凭证单次占用**：`/connect` 每凭证只允许一条 WS（`ownsSocket` → 409）。修：**每次 WS 升级现调 `/connect` 换新凭证**（HTTP API 用缓存的 v2）。
>
> 修完后外网（带浏览器同款 `Origin`/`Referer`、无任何 token/cookie）：`/` 200、`POST /api/directoryPicker/list` 200（返回 `/root`）、`WS /api/remote.mux` 101、连续两条 WS 均 101。ComfyUI(6008) 需 GPU 才能验证（2GB 无卡会 OOM）。

---

## 17. 最终形态：DSH 官方原样 + 单网关（2026-11-16 22:4x）

### 17.1 DSH 还原为官方包（未改源码）

| 项 | 结论 |
|---|---|
| **Node 版本** | DSH `engines` 要求 **>=24.9.0**；镜像原来装 22.19（npm 只警告、能装但不可靠）⇒ 升级到 **24.19.0** |
| 安装方式 | **pnpm 本地安装**：`/opt/dsh/dsh/{package.json,node_modules}` + `/opt/dsh/node/bin/dsh` 包装脚本；**未改任何 DSH 源文件** |
| 为什么不用 npm -g | 本机 npm 11 对 `@deepseek-ai/*` 作用域包解包异常：只建出 `node_modules/`、不落 `package.json`/`bin`（`npm ls -g` 显示 `@deepseek-ai/dsh@` 空版本） |
| 插件 | `dsh plugin --profile web add dsh-short-video-studio@1.19.0`（pnpm） |
| 校验 | `dsh --version` → **0.2.2-rc.1**；`node_modules/@deepseek-ai/dsh/lib/bin.js` 存在 |

### 17.2 网关 `gateway.mjs`（单文件、零依赖、双入口）

```text
0.0.0.0:6006 ──► 127.0.0.1:8080  DSH
   · 服务端持有 v1/v2 cookie，按路径注入；浏览器零 token/零 cookie
   · 剥 Origin/Referer（否则 DSH isTrustedApiRequest 403）、Sec-Fetch-Site=same-origin
   · GET /connect → 302 /api/remote.mux；每次 WS 现换新凭证（凭证单 WS，复用会 409）
   · 401/409 自动重换 cookie 并重试一次
0.0.0.0:6008 ──► 127.0.0.1:8188  ComfyUI（纯透传，HTTP+WS，无鉴权）
```

- ComfyUI 只监听 `127.0.0.1:8188`，不再直接对外；`start.sh` 起 `gateway` 一个进程即可。
- 旧文件 `dsh-front.mjs` / `edge.mjs` 已删除，避免多进程抢 6006。

### 17.3 实测（外网，无任何 token/cookie）

| 入口 | 检查 | 结果 |
|---|---|---|
| `u…:8443`（6006 DSH） | `/` | **200** |
| | `POST /api/directoryPicker/list`（带 Origin） | **200**（返回 `/root`） |
| | `WS /api/remote.mux`（带 Origin） | **101** |
| `uu…:8443`（6008 ComfyUI） | `/`（用临时 dummy upstream 验证透传） | **200** |
| | `/healthz` | `{"ok":true,"service":"comfyui","upstream":"127.0.0.1:8188"}` |

> 无卡模式起不了真 ComfyUI（2GB OOM），6008 的真实链路等开卡后复测（`/system_stats`、`/object_info`）。
>
> **网关必须"先监听、cookie 懒加载"**：早期版本在启动时 `await ensure(v1/v2)`，当 `dsh.token` 与当前 DSH 进程不一致（DSH 重启过）时会阻塞 120s 且不监听，外部表现为 **404**（nginx 找不到上游）。已改为先 `listen`，cookie 在请求时懒加载 + 401 自动重换。

---

## 18. 官方直出实测（`--public-url` + `--trusted-host`，AutoDL）结论：**不可用**

> 2026-11-17 实测，DSH 0.2.2-rc.1，容器 `hostname -i` 返回 `127.0.0.1`（无独立 Pod IP）。

启动命令（官方推荐形态）：

```sh
dsh web --host 127.0.0.1 --port 6006 --no-open \
  --public-url https://u<...>.westd.seetacloud.com:8443/ \
  --trusted-host u<...>.westd.seetacloud.com
```

| 检查（外网 8443） | 结果 | 说明 |
|---|---|---|
| `GET /` 无 token | **401** | 符合预期 |
| `GET /?token=` | **303 + Set-Cookie** | cookie 的 `authority` 是**外网域名**（`u...`，**无端口**）⇒ 平台 nginx 保留了主机名但**剥掉了端口** |
| 带 cookie `GET /` | **200** | 首页/静态资源可用 |
| `GET /connect?token=` | **302 + v2 cookie** | 正常 |
| `POST /api/*`（带 v2 + 浏览器 Origin） | **403** | ← 卡点 |
| `WS /api/remote.mux`（带 v2 + 浏览器 Origin） | **403** | ← 卡点 |

**根因**：DSH `isTrustedApiRequest` 要求 `Origin` 的 authority 等于 `Host`。浏览器发 `Origin: https://u...:8443`，而平台代理转发的 `Host` 是 `u...`（端口被剥）⇒ 不等 ⇒ 403。对照实验：

```text
Origin: https://u...:8443  → 403
Origin: https://u...        → 200
无 Origin                    → 200
```

**结论**：在 AutoDL 的端口映射代理下，官方“反代 + trusted-host”模式**只能跑到首页，API/WS 必 403**；除非平台改为保留 `Host: host:port`（用户不可配）。因此镜像**保留网关**（`gateway.mjs`）：把 Host 归一化到 `127.0.0.1:8080`、剥 `Origin`/`Referer`、服务端代换 cookie——这是当前唯一可用路径。若将来平台保留端口，可切回官方直出（网关只留 6008 透传）。

**顺带修掉的两个真实 bug**：
1. `start.sh` 清 DSH 的模式写成了 `dsh web`，匹配不到真实 cmdline `…/dsh/lib/bin.js web` ⇒ 多个 DSH 并存、token 混乱；改为 `lib/bin.js web`。
2. 日志里残留旧进程 token（文件写的是旧 token）⇒ 网关换不到 cookie、6006 卡住；`start.sh` 改为**用 `?token=` 返回 303 校验**后再写 `dsh.token`，网关同时支持 `--token-log` 多候选兜底。

---

## 19. Web UI 打不开的根因与修复（2026-11-17）

现象：外网 6006 首页 200，但浏览器白屏/无法使用；抓包发现 `/plugins/??@deepseek-ai/...` **404**。

根因链：
1. **DSH 0.2.2-rc.1（npm `latest`）的 web dist 用 dev 风格 `/plugins/??` 组合 URL 加载插件客户端**，但该实例里 `dsh-client-modules` 的宿主路由（`PLUGIN_ROUTE="/plugins"`）没有被挂上 → 全部 404。
2. 环境里 **npm 11 对 `@deepseek-ai/*` 作用域包解包异常**（只建 `node_modules`、不落 `package.json`），导致全局安装残缺；pnpm 本地安装又缺 profile 的 bundle 包。
3. profile 里的 `@deepseek-ai/dsh-base`/`dsh-web-app` 是 **0.0.1-rc.1（与 0.2.2 不兼容）**，安装被 DSH 拒绝。

修复：
- DSH 升 **0.2.2-rc.3**（`next`），用 **pnpm hoisted** 装到 `/opt/dsh/dsh3`；
- profile 装匹配版本 `@deepseek-ai/dsh-base@0.2.2-rc.3` / `dsh-web-app@0.2.2-rc.3`（pnpm 需 `--config.dangerously-allow-all-builds=true`，否则 `ERR_PNPM_IGNORED_BUILDS`）；
- 网关增加 **`/plugins` shim**：把 `GET /plugins/??pkgA/client.js,pkgB/client.js` 解析为各包 `lib/client.browser.js`（或 `lib/client.js`）并拼接返回；`/plugins/<pkg>/<file>` 从包目录取文件。等价 Vite combo，绕开缺失的宿主路由。

验证（外网 8443）：
| 检查 | 结果 |
|---|---|
| `/` | 200（41184B） |
| `GET /plugins/??…`（首个 combo） | **200 / 5,296,781B** |
| `/assets/index-*.js` | 200 |
| `POST /api/directoryPicker/list` | 200 |
| `WS /api/remote.mux` | 101 |

---

## 20. 浏览器实测：WebSocket `gateway/interactions-forbidden` → 修复（2026-11-17）

用 headless Chromium 打开页面后：HTML/资源/API 全 200，但页面一直「Reconnecting…」，控制台每几秒 `[connection] connection lost, retry #N`。抓 WS 帧后定位：

| 现象 | 原因 |
|---|---|
| WS 握手 `101`，随后服务端发 `{"type":"error","code":"gateway/interactions-forbidden"}` | 网关给 WS 现铸的 `/connect` 凭证**没带 `interactions=answer`**，peer 变成 `none`，事件流被拒 |
| 修了参数后 WS 变 `401` | 网关里 `timeout()` helper 未定义，`freshV2()` 抛错 → 回退到启动时铸的旧 v2（interactions=none） |

修复：
- 网关维护 `interactions`（默认 `answer`，由浏览器 `/connect?interactions=` 更新），`freshV2()` 铸凭证时带上；
- 补 `const timeout = () => AbortSignal.timeout?.(4000)`。

**浏览器最终验证**（1280×720，`/browse`）：控制台 **无消息**、页面文本无 `Reconnecting`，侧边栏（Workspaces/Sessions）、输入框、Preview Notice 全部正常渲染。

---

## 21. `dsh: profile reload requires the root Include entry` 的成因与修复（2026-11-17）

**错误来源**（`@deepseek-ai/dsh-app-boot`）：

```js
function recompose(ctx, patches, binName, ...) {
  const entry = bootstrapIncludes.get(ctx);
  if (entry === void 0) throw new Error(`${binName}: profile reload requires the root Include entry`);
```

- `bootstrapIncludes` 是 **WeakMap**，只在 `mountRootInclude()`（启动时）写入，key 是 **root Cordis context**，作用域是**该模块实例**。
- 触发 `recompose` 的路径：`dsh-hmr`（profile patch 变更热重载）与 `dsh-config-editor`（Plugins 页安装/开关插件、写配置）。

**为什么会 miss**：同一进程里存在**两份 `dsh-app-boot` 模块实例**——boot 的 `bin.js` 用 host 安装副本；profile 里的 bundle（我们手工 pnpm 装进 `~/.dsh/profiles/web/node_modules`，共 258 个 `@deepseek-ai/*`）用 profile 副本。两份 realpath 不同 → Node 视为两个模块 → 两个 WeakMap。boot 写 A 份，reload 读 B 份 → 报错。

**修复**：`deploy/runtime/link-profile.sh` 把 profile 的 `node_modules/@deepseek-ai/*` 全部**软链到 host 的 `.pnpm/node_modules`**（同一 realpath ⇒ 同一模块实例）；`start.sh` 启动前、`30-dsh.sh` 安装插件后各执行一次（幂等）。

**实测**：Plugins 页把「Voice input」开关打开 → `cordis.patch.yml` 正常写入、无 `root Include` 报错；插件客户端 `client.js` 也 200（gateway `/plugins` shim 增加 profile 根解析）。

---

## 23. 换镜像 v0.3 后 DSH 起不来：`~/.dsh` 相对软链断链（2026-11-17）

现象：换 `dsh-svs-autodl-v0.3` 重启后，8080 不监听、外网 8443 返回 404（网关还在，但上游死了）。

根因：镜像里的 `~/.dsh` 是**相对路径软链**：

```text
readlink /root/.dsh  ->  ./root/autodl-tmp-1349/dsh-svs/home/.dsh
```

它相对 `/root` 解析成 `/root/root/autodl-tmp-1349/...`（不存在）⇒ DSH 启动时 `mkdir /root/.dsh/profiles/web` 报 `ENOENT` 退出。旧 `start.sh` 只判断 `[ -e ]` / `[ -L ]`，断链时既不补建也不修链。

修复（已写回 `deploy/runtime/start.sh`）：
- 数据目录强制绝对路径；`~/.dsh` 统一重建为绝对软链；
- 若 `~/.dsh` 是**断链**或指向别处 → `rm -f` 后 `ln -sfn` 到 `$SVS_DATA_DIR/home/.dsh`；
- 缺失 `/root/start.sh` 时自动补；
- DSH 进程匹配从 `dsh/lib/bin.js web` 改为 `dsh/lib/bin.js`（新命令行是 `bin.js --profile web`）；
- 热更后验证：`8080=401`、`6006=200/ready`、`6008=200`。

> **补充（2026-11-17 用户实测）**：`/root/autodl-tmp` 在换镜像时保留（相当于数据区），所以 v0.3 里看到的旧会话是**实例持久数据**，不是被烘进镜像。v0.3 的启动失败纯粹是镜像内 `~/.dsh` 被写成**相对软链**（`./root/autodl-tmp-1349/...`），新系统盘上的坏链指不到保留的数据。v0.4 已修为绝对链接 + 断链自愈。

---

## 24. 外网点「登录」失败：DSH 账号登录只接受 loopback（2026-11-17）

现象：通过 `https://u…weste…:8443/` 打开后点 Sign in，UI 报 “Could not sign in / Could not complete the operation”。

根因（实测）：`dsh-deepseek-account-platform` 的 `loginOrigin()` 白名单只接受 `http://localhost:<port>` / `http://127.0.0.1:<port>` / `http://[::1]:<port>`；其它 origin 直接抛 `PlatformAuthError("protocol")`。

| `account/startSignIn` 的 `callbackOrigin` | 返回 |
|---|---|
| `https://u…weste…:8443`（浏览器实际 origin） | `{"ok":false,"error":{"code":"gateway/internal","message":"account: protocol"}}` |
| `http://127.0.0.1:8080` | `{"ok":true,"value":{"status":"signed-out","attempt":{...}}}` |

⇒ **账号登录在云平台映射域名下无法使用**，不是网络/镜像问题。

替代方案：
1. **Add API Key**（推荐，外网可用）：设置里填 DeepSeek API Key，模型走 API 计费，不需要账号登录。
2. **SSH 隧道走 localhost 登录**（要用账号余额/订阅时）：
   ```bash
   ssh -p <port> -L 8080:127.0.0.1:8080 root@<host>
   # 取当前 token
   grep "dsh web:" /root/autodl-tmp/dsh-svs/logs/dsh.log | tail -1
   # 本地浏览器打开 http://127.0.0.1:8080/?token=<token> 再点 Sign in
   ```
   OAuth 回调也回到 localhost:8080，经隧道完成。
3. 不要尝试用网关改写 `callbackOrigin`：authorize URL 的 `redirect_uri` 仍是 localhost，浏览器最终会被重定向到本机 8080，外网仍失败。

## 10. 复现命令

```bash
# 本机执行
sshpass -f /tmp/autodl_probe/pw ssh -p 12011 root@connect.westb.seetacloud.com 'bash -s' < /tmp/autodl_probe/probe1.sh
# probe1: 身份/资源/磁盘/自启事实/公共数据/IO/网络/端口
# probe2: conda/torch、/init 结构、6006 本机绑定、并发下载
# probe3: hf-mirror 并发、平台 /init/bin、预装包、pip 源速度
# probe4: customer.cmd.sh、平台进程、proxy.ini、cg CLI、ModelScope 8 并发
# probe5: /etc/autodl.sh、supervisor、cg 真身、hf 计时
# probe6: 学术加速直连、钩子手动验证、cg down、ModelScope 精确计时
```
