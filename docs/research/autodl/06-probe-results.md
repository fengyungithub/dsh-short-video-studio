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
