# 04 · AutoDL 上「权重获取通道」与「加载速度」调研

> 调研日期：**2026-11-13**。所有 AutoDL 官方口径均为当日抓取 `https://www.autodl.com/docs/<slug>/`；
> 社区/实测证据标了出处与日期。凡是拿不到一手数字的，写成 `量级估计（依据：…）`，不冒充官方原文。
> 本文只负责「权重怎么最快拿到、怎么最快加载」；权重总量精确数字由另一任务给（本文只用 40–80GB 量级）。

---

## 0. 结论先行

1. **AutoDL 的网络盘不能当 models 目录**。官方把 `/root/autodl-pub` 标为「网络盘 / **慢** / 只读」，把 `/root/autodl-fs` 标为「网络盘 / **IO 性能一般**」——这是官方自己写的性能档位，不是猜测。模型目录必须落在**本地盘**（`/root/autodl-tmp` 数据盘，或系统盘但容量不允许）。
2. **官方「强推」的公网网盘不是挂载，是搬砖工具**。AutoPanel 是 Server/Browser 架构的三方网盘客户端，**下载固定落到 `/root/autodl-tmp`**，然后你自己 `mv` 就位。所以「网盘直接当 models 目录」这个问题，在 AutoDL 官方能力里**不成立**（见 §3）。
3. **几十 GB 权重进不了镜像**。`保存镜像` 保存的是**系统盘**，而系统盘只有 **30GB**；数据盘**明确不能保存进镜像**（官方 `env/` 表格）。而且**当前 AutoDL 不支持导入自定义镜像**（官方 `image/`）。⇒ 「AutoDL 云镜像」本项目只能做成「**环境镜像（≤30GB 系统盘）+ 权重首次下发到数据盘**」，不能做成「一个自带几十 GB 权重的 docker image」。
4. **拿权重的推荐通道**：自建 **OSS/S3 桶（AutoPanel 支持 OSS/MinIO/S3）→ 实例** 或 **网盘转存 → AutoPanel 下拉**（官方 5–20MB/s）；开源权重优先 **ModelScope**（社区实测 26MiB/s 级）> **hf-mirror**（社区实测 9.4MiB/s 级）> 直连 HF（常常直接不通）。
5. **加载加速的主战场是「别重复加载」而不是「把盘读更快」**。ComfyUI 的模型缓存在**进程内**（`current_loaded_models` + 节点结果缓存），只要进程不重启、loader 节点命中缓存，第二镜之后**不重新读盘**。本仓库实测：`换 base（ref2va↔fl2va，各 21GB）会重载，i2v 首次跑会多花 ~10–20s`——这就是「一次换 base」的价格量级，也是我们要避免的东西。
6. **page cache 预热在 AutoDL 上有硬上限：实例内存**（按 GPU 倍数分配，常见 32GB/GPU）。权重大于内存时预热等于自欺——会把自己挤进 thrash。40GB 权重想在单卡 32GB 机器上全量预热**做不到**。
7. **无卡模式（¥0.1/h，0.5 核 + 2GB 内存）只能用来「下载落盘」，不能用来「预热」**（2GB 内存装不下任何 page cache），而且官方明说无卡模式**会释放 GPU**，切回来时 GPU 可能已被别人租走。

---

## 1. 事实基础：AutoDL 的存储与网络（官方口径）

来源：[`docs/env/`](https://www.autodl.com/docs/env/)（2026-11-13 抓取）

| 路径 | 性质 | 容量 | 官方性能描述 | 备注 |
|---|---|---|---|---|
| 系统盘 `/` | **本地盘** | **30GB** | 快 | 关机不丢；**会进镜像**；迁移实例会搬走 |
| 数据盘 `/root/autodl-tmp` | **本地盘** | **免费 50GB 起，可扩容** | 快（官方原话：「可存放读写 IO 要求高的数据」） | 关机不丢；**不能保存至镜像**；实例释放即清空 |
| 文件存储 `/root/autodl-fs` | **网络盘（共享）** | 免费 20GB，单账号默认上限 200GB | **「IO 性能一般」** | 同地区跨实例共享；inode 上限 20w |
| 公共数据 `/root/autodl-pub` | **网络盘** | 平台投放 | **「慢」** | **只读、不支持写** |
| 公网网盘（AutoPanel） | 三方网盘客户端 | 网盘侧 | **上传下载 5~20MB/s** | 下载**固定落 `/root/autodl-tmp`** |

配套事实（同批文档）：

- **带宽**：`docs/network/` ——「一个地区的带宽约为 **3~10Gbps**，上下行带宽相等」，实例共享、不单独计费。⇒ 单实例实际吞吐远低于这个数，网盘 5–20MB/s 就是落到地面的结果。
- **扩容计费**：`docs/local_disk/` —— 数据盘按 **约 ¥0.0066/日/GB（会员价）**，按当天最高容量计；50GB 以内免费。
- **文件存储计费**：`docs/fs/` —— **¥0.01/GB/日**，20GB 内免费；连续 3 个月未登录或欠费 50 元以上**清空**。
- **数据寿命**：`docs/instance_data/` —— **连续关机 15 天释放实例**，释放后数据清空；重置系统/换镜像**只清系统盘**，数据盘不受影响。
- **镜像**：`docs/save_image/` + `docs/image/` —— 只能保存**系统盘**；**不支持导入自定义镜像**；可共享给指定用户。
- **无卡模式**：`docs/save_money/` —— **0.5 核 / 2GB 内存 / 无 GPU**，统一 **¥0.1/小时**；**会释放 GPU**，正常开机时 GPU 可能已被他人租用（可克隆实例）。
- **HuggingFace**：`docs/huggingface/` —— HF 缓存默认在 `/root/.cache`（吃系统盘），官方建议 `export HF_HOME=/root/autodl-tmp/cache/`。
- **学术加速**：`docs/network_turbo/` —— `source /etc/network_turbo`，只代理 **github.com / githubusercontent.com / githubassets.com / huggingface.co**；官方原文：「不承诺稳定性保证」「如遭遇恶意攻击等，将随时停止该加速服务」。**文档没有公布带宽或限速数字**（只有两张前后对比截图）。
- **压缩格式**：`docs/arc/` —— 官方推荐 **`.tar` 只打包不压缩**（「仅打包不压缩是速度最快、消耗资源最少的打包和解压方式」）。
- **空间不足**：`docs/qa1/` —— 明确列出「不占用系统盘空间」的四个目录：`/root/autodl-tmp`、`/root/autodl-nas`、`/root/autodl-pub`、`/root/autodl-fs`。

> **`/root/autodl-nas` 在 `qa1/` 里出现，但 `env/` 的目录表里没有它。** 老实例（旧版 AutoPanel 网盘挂载形态）可能存在该路径，新实例按 `env/` 的四个目录理解即可。要不要依赖它，见 §3。

### 1.1 数据盘吞吐：没有任何官方数字

官方只说「本地盘 / 快」，**没有给 IOPS 或 MB/s**。社区也没有可信的一手 fio/dd 数据（检索到的多为二手转述或 AI 生成稿）。

- `量级估计（依据：官方定性「本地 SSD」+ 同类云厂商本地 NVMe 数据盘常见档位 + 本仓库本机实测反推）`：
  - **顺序读**：**0.5–2GB/s 量级**（NVMe；共享主机上波动大）
  - **顺序写**：**0.3–1.5GB/s 量级**
  - **随机 4K 读**：**数万–十几万 IOPS 量级**（NVMe，非 SATA）
  - **网络盘 `/root/autodl-fs`**：**数十–数百 MB/s 量级**，且**延迟高一个数量级**（NFS 类）
  - **`/root/autodl-pub`**：比 `fs` 更慢（官方标「慢」），且只读
- 反推依据（见 §4.1）：本仓库实测「21GB base 换载多花 10–20s」⇒ 有效加载吞吐 **≈1–2GB/s**，正好是「本地 NVMe + 部分页缓存」的档位。

**必须实测**（上线前在目标主机跑一遍，10 秒的事）：

```bash
# 顺序写/读（数据盘）
dd if=/dev/zero of=/root/autodl-tmp/.ddtest bs=1M count=8192 oflag=direct 2>&1 | tail -1
dd if=/root/autodl-tmp/.ddtest of=/dev/null bs=1M iflag=direct 2>&1 | tail -1
rm -f /root/autodl-tmp/.ddtest
# 对比：网络盘
dd if=/dev/zero of=/root/autodl-fs/.ddtest bs=1M count=2048 conv=fsync 2>&1 | tail -1
rm -f /root/autodl-fs/.ddtest
# 页缓存外冷读：先 echo 3 > /proc/sys/vm/drop_caches（需 root，AutoDL 容器内可用）
```

---

## 2. 获取通道对比表

> 「典型速度」列：**官方数字**优先；否则给社区实测（标日期）；再否则给 `量级估计`。
> 「能否直接当 models 目录」= 能否让 ComfyUI 的 `--models-directory` 指过去并且**长期**这么跑。

| # | 通道 | 典型速度 | 成本 | 是否持久 | 能否直接当 models 目录 | 适用场景 |
|---|---|---|---|---|---|---|
| 1 | **公网网盘 → AutoPanel**（阿里云盘 / 夸克 / 百度 / **OSS·S3·MinIO**） | **5–20MB/s**（官方） | 阿里云盘需**三方权益包**（官方 2024-07 起限制）；夸克需会员；百度已不推荐（需企业认证）；OSS 走自己桶的流量费（`量级估计` ¥0.2–0.5/GB 外网下行） | 网盘侧持久；实例侧落数据盘（**随实例释放清空**） | ❌ 不是挂载，下载固定落 `/root/autodl-tmp` | **首次发放（几十 GB 一次拉）**、备份、迁移、用户自选家族 |
| 2 | **自建 OSS/S3 桶 + 容器内并发拉**（ossutil / rclone / aria2c -x16） | `量级估计` **30–100MB/s**（同区/优质线路，取决于桶与线路；支持 Range 才能并发） | 存储 + 流量自付 | 桶侧持久（**真正的发布源**） | ❌ 落盘后当目录 | **我们自己的权重分发主力**（可版本化、可脚本化、可校验 sha256） |
| 3 | **ModelScope（魔搭）** | 社区实测 **26.2MiB/s**（2026-11，非 AutoDL 机器，610MiB 文件 23.3s） | 免费 | 拉完即本地 | ❌ 落盘后当目录 | **开源权重首选**（国产模型覆盖好） |
| 4 | **hf-mirror（`HF_ENDPOINT=https://hf-mirror.com`）** | 社区实测 **9.4MiB/s**（同上，靠 64 并发）；**单流仅 2.7MiB/s** | 免费 | 拉完即本地 | ❌ | HF 独有仓库、gated 模型、指定 commit |
| 5 | **直连 huggingface.co** | 社区实测 **返回 000 / 0 字节（25s 超时）** | 免费 | — | — | ❌ 不要指望；必要时开学术加速 |
| 6 | **学术加速（`source /etc/network_turbo`）** | **官方没有公布带宽/限速口径**；只代理 4 个域名（github/\*、huggingface.co） | 免费 | — | ❌ | `git clone`、小文件、兜底；**不承诺稳定**，随时可能停 |
| 7 | **公开数据 `/root/autodl-pub`** | 官方标 **「慢」** | 免费 | 平台侧持久 | ❌ 只读，且慢 | **命中即用**（先 `ls` 查有没有我们要的权重）；用完 `cp` 到数据盘 |
| 8 | **文件存储 `/root/autodl-fs`** | 官方标 **「IO 性能一般」**；`量级估计` 数十–数百 MB/s | 20GB 免费，超出 ¥0.01/GB/日 | ✅ 跨实例共享、实例释放不丢 | ⚠️ **不推荐**（网络盘 + mmap 随机读） | **冷备/跨实例共享**，不做运行时 models 目录 |
| 9 | **保存镜像（系统盘 ≤30GB）** | 恢复镜像后**零下载** | 镜像存储按平台规则 | ✅（随镜像） | ✅（系统盘里的 models 目录天然的） | 环境 + **少量**必跑小件（VAE/量化件/LoRA），**装不下几十 GB** |
| 10 | **scp / FileZilla 从本地直传** | 吃**本地上行**：家宽 10–50Mbps ⇒ **1–6MB/s** | 免费 | 落数据盘 | ❌ | 小增量、LoRA、几 GB 级补丁；40GB 要数小时 |
| 11 | **`git clone` + git-lfs** | 取决于 LFS 源；大文件本质仍是 HTTP | 免费 | 落盘 | ❌ | 代码 + 小权重；**大权重别走 LFS** |
| 12 | **自己 rclone/alist FUSE 挂网盘**（社区 DIY） | 未在官方文档承诺；`量级估计` 随机读退化到 **<50MB/s 且延迟数百 ms** | 网盘会员 | 网盘侧 | ⚠️ 技术上能，**工程上别**（见 §3） | 只适合人工浏览素材，不适合 mmap 权重 |

### 2.1 并发/续传的现实（决定「能不能跑满」）

- **Range 支持是并发的前提**。aria2c `-x16 -s16`、ossutil 分片、rclone `--multi-thread-streams` 都靠 Range；不支持 Range 的源并发无效。
- **HF 侧的「并发开关」已经换过一轮**：社区实测（2026-11）指出 `HF_HUB_ENABLE_HF_TRANSFER=1` 在 `huggingface_hub 2.4.0` **已废弃**，会打印 `The HF_HUB_ENABLE_HF_TRANSFER environment variable is deprecated as hf_transfer is not used anymore. Please use HF_XET_HIGH_PERFORMANCE instead`；`huggingface-cli` 也改名为 `hf`。⇒ **老教程里的 `hf_transfer` 那一套别再写进脚本**。
- **hf-mirror 的断点续传很弱**：社区实测（2026-11）——Xet 通道把分片收在 `HF_HOME` 的 staging 区最后一次拼装，**中途 kill 后 `.incomplete` 是 0 字节，重跑等于从头下**（65.29s vs 全新 64.89s，续传没有发生）。
- **ModelScope 的 HTTP 通道认 Range**：`curl -L -C - "https://www.modelscope.cn/api/v1/models/<repo>/repo?Revision=master&FilePath=<file>"` 可续；`Revision` 写 `master`，写 `main` 会 404。
- **AutoDL 网盘侧**：官方说**阿里云盘和百度网盘支持断点下载**（断点上传在支持中）；**阿里云盘支持秒传**（超大文件上传前要算 Hash，10GB+ 可能几十秒到几分钟，**无卡模式更慢**——官方明写）。
- **`--local-dir` 很重要**：不加时 HF 会在 `snapshots/` 放**软链**指向 `blobs/`，拷到别的机器就是断链；加 `--local-dir` 才是真文件。

### 2.2 落盘 SOP（避免跨卷二次拷贝）

```bash
# 0) 环境变量：缓存放数据盘（官方建议）
export HF_HOME=/root/autodl-tmp/cache
export HF_ENDPOINT=https://hf-mirror.com

# 1) 拉权重（优先魔搭；找不到再 hf-mirror）
modelscope download --model <org/repo> --local_dir /root/autodl-tmp/models/<name>
# 或
hf download <org/repo> --local-dir /root/autodl-tmp/models/<name> --max-workers 8

# 2) 网盘下来的东西本来就在 /root/autodl-tmp ⇒ 同卷 mv 是 rename，0 拷贝
mv /root/autodl-tmp/<downloaded-dir> /root/autodl-tmp/models/<name>

# 3) 校验（safetensors 截断是最常见的坑：前 8 字节是 header 长度）
python - <<'PY'
import json,struct,sys,glob
for p in glob.glob('/root/autodl-tmp/models/**/*.safetensors', recursive=True):
    with open(p,'rb') as f:
        n = struct.unpack('<Q', f.read(8))[0]
    print(f"{n:>10} {p}")
PY
sha256sum /root/autodl-tmp/models/<name>/*.safetensors   # 和源站发布值对一遍
```

> **绝对不要**把权重先下到 `/root/autodl-fs` 或系统盘再 `cp` 到数据盘：那是「下载一遍 + 拷贝一遍」，而且系统盘 30GB 会直接爆。

---

## 3. 「网盘挂载直接当 models 目录」到底现不现实

**结论：不现实，也不必要。**

1. **官方网盘根本不是挂载**（`docs/netdisk/`）：AutoPanel 是「三方网盘客户端（Server/Browser 架构，类比 JupyterLab）」，Server 起在哪台主机就由哪台主机和网盘交互；**下载固定到 `/root/autodl-tmp`**，下载完「可以自行移动」。⇒ 它是**搬砖工具**，没有 POSIX 文件系统语义，谈不上 `--models-directory` 指过去。
2. **唯一官方挂载型存储是 `/root/autodl-fs` 与 `/root/autodl-pub`**，官方自己标了「IO 性能一般」和「慢」。`docs/fs/` 甚至给了推荐用法：「训练时，需要高 IO 性能的数据，**先拷贝到实例本地数据盘**」——这是官方在劝你别直接在上面跑 IO。
3. **ComfyUI 的读权重方式对网络盘不友好**：
   - safetensors 走 **mmap**（默认），首次访问是**大块顺序读**，网络盘勉强；但一旦触发「按层动态换入换出」（`--fast-disk` / 显存不足的 partial load），就变成**反复小随机读**，网络盘的延迟会被放大成灾难。
   - 换句话说：**网络盘能忍「从头读一遍」，忍不了「反复读同一层的不同切片」**。
4. **`/root/autodl-pub` 只读**（官方表格写死「只读、不支持写文件」），连临时文件都写不了，做 models 目录必然出问题。
5. 有人用 **rclone/alist FUSE 挂阿里云盘**当模型库（社区教程存在，如 2025-03 的 AutoDL+阿里云盘部署 SD 模型实践，但那篇的做法是**经 AutoPanel 下载到 `/root/autodl-tmp` 再 `mv`**，不是 FUSE 直挂）。FUSE 上跑 mmap + 多进程读，属于「能跑但每次加载都像在超时边缘」，**不做产品路径**。

**唯一可以接受的「网络盘 + 模型」组合**：把 `autodl-fs` 当**冷备/跨实例共享中转**（20GB 内免费），需要时「一次性 `cp` 到数据盘（几十秒–几分钟）」——不是运行时读。

> 顺带一条历史遗留：`docs/qa1/` 的「不占系统盘」列表里有 **`/root/autodl-nas`**，`docs/env/` 的目录表里没有。这大概是旧版「网盘挂载」形态的残留路径。**不要在新方案里依赖它**（无官方文档、无性能承诺）。

---

## 4. ComfyUI 侧：模型到底会不会每次 prompt 重新 load

### 4.1 结论（源码 + 本仓库实测）

**不会。** ComfyUI 是「进程内模型缓存 + 节点结果缓存」双层结构，**只有在以下情况才会重新读盘**：

| 触发条件 | 会重载吗 | 依据 |
|---|---|---|
| 同一个 prompt 连跑两次 | ❌ 不重载（节点直接命中结果缓存，模型还在 `current_loaded_models`） | `--cache-ram` 是默认缓存模式（`comfy/cli_args.py`） |
| 换了 prompt / seed，但 loader 节点参数没变 | ❌ 不重载（loader 节点命中缓存，ModelPatcher 对象是同一个） | `LoadedModel.__eq__` 是 `self.model is other.model`（**对象身份**） |
| 换了 **base/权重文件**（如 ref2va ↔ fl2va） | ✅ **重载** | 本仓库实测：`docs/minimax-h3-video-benchmark.md` L41「换 base（ref2va↔fl2va，各 21GB）会重载，i2v 首次跑会多花 ~10–20s」 |
| loader 节点参数变了（分辨率无关；**文件路径变了**） | ✅ 重载 | 同上：新 ModelPatcher ⇒ 身份不同 ⇒ `load_models_gpu` 重新 `model_load` |
| **ComfyUI 进程重启**（含换卡、重置实例） | ✅ 从零开始（但页缓存若还在，读盘很快） | 缓存在进程内存里，进程死则清空 |
| `--cache-none` | ✅ **每次跑所有节点** | 官方帮助原文：「Reduced RAM/VRAM usage at the expense of executing every node for each run.」 |
| `--cache-lru N` | ⚠️ 只保 N 个节点结果，超出即重跑 | 官方帮助 |
| 显存不够，被 smart memory 挤掉 | ⚠️ 会 `free_memory` 卸载别的模型；下次用时重载（但通常从 **RAM** 回，不是从盘） | `model_management.free_memory` / `load_models_gpu` |
| `--highvram` | ⚠️ 反向：模型**留在显存**不卸载，切镜不重载，但更容易 OOM | `unet_offload_device()` 在 HIGH_VRAM 时返回 cuda |

**冷/热代价的实测标尺（本仓库，`docs/benchmarks.md` §2/§4）**：

| 实现 | 冷（含加载） | 热 | **加载开销** |
|---|---|---|---|
| 像素 U3 ×2 放大 | 155.7s | **68.1s** | **≈88s** |
| SeedVR2 3B | 483.4s | **187.2s** | **≈296s** |
| H3 base 换载（21GB） | — | — | **≈10–20s** |

⇒ 两条可用的换算：**3B 级小模型首次加载 ≈1.5 分钟**；**21GB 视频 base ≈10–20s（页缓存热 + 本地 NVMe）**。后者正好给 §1.1 的「有效 1–2GB/s」做了反推。

### 4.2 启动参数速查（来自 `comfy/cli_args.py`，master，2026-11-13 抓取）

| 参数 | 含义（官方 help 原文要点） | 对我们的用法 |
|---|---|---|
| `--highvram` | 「By default models will be unloaded to CPU memory after being used. This option keeps them in GPU memory.」 | 显存富裕时减少切镜重载；2K/长片别开（本仓库峰值 57–72GiB 的场景会 OOM） |
| `--lowvram` | 「Doesn't do anything if dynamic vram is enabled. If dynamic vram isn't being used this option makes the text encoders run on the CPU.」 | 基本无意义（新版默认 dynamic vram） |
| `--novram` | 「When lowvram isn't enough.」 | 兜底，极慢 |
| `--gpu-only` | 全部（含 text encoder）常驻 GPU | 同 `--highvram` 的激进版 |
| `--reserve-vram N` / `--vram-headroom N` | 给 OS/其他程序预留 N GB | 与 VAE/解码峰值打架时留安全垫 |
| `--cache-ram [a b]` | **默认缓存模式**：RAM 压力缓存，可给「活跃阈值 / 非活跃 pin 阈值」 | **保持默认** |
| `--cache-classic` | 老式激进缓存 | 不推荐（吃 RAM） |
| `--cache-lru N` | LRU，最多 N 个节点结果 | 内存极紧时用 |
| `--cache-none` | 每次执行所有节点 | **永远不要用在生产**（会让每次 prompt 都重载模型） |
| `--high-ram` | 「Can improve performance slightly on high RAM or on systems where pagefile use is preferred over model loading.」 | 大内存实例（≥64GB）可以考虑 |
| `--disable-mmap` | 「Don't use mmap when loading safetensors.」（默认**用** mmap） | 只做排障；关掉等于每次全量读 |
| `--mmap-torch-files` | 对 ckpt/pt 也 mmap | 有老 ckpt 时开 |
| `--fast-disk` | 「Force disk-backed dynamic loading and offload over unpinned RAM. **Can be faster for users with fast NVME disks.**」 | **AutoDL 本地 NVMe 上值得 A/B**；网络盘上绝对不要开 |
| `--models-directory` / `--base-directory` / `--extra-model-paths-config` | 指定 models 目录 / 基础目录 / 额外路径 yaml | **把 models 指到 `/root/autodl-tmp/models`** 的官方口子 |
| `--async-offload [N]` | 异步权重卸载，Nvidia 上**默认开启** | 保持默认 |

> 默认 vram 行为看 `enables_dynamic_vram()`：**没有显式给 `--highvram/--gpu-only/--novram/--cpu` 时默认启用 dynamic vram**。所以「默认不写任何 vram flag」= 动态按需换入换出，是 AutoDL 上最稳的起点。

---

## 5. 「加载加速」技巧清单

> 每条给 **预期收益 / 代价 / 风险**。收益里的秒数均为 `量级估计`，依据是 §4.1 的三条实测标尺 + §1.1 的吞吐档位。

| # | 技巧 | 预期收益 | 代价 | 风险 |
|---|---|---|---|---|
| 1 | **权重放本地数据盘**（`/root/autodl-tmp/models`，用 `--models-directory` 指过去） | 顺序读 0.5–2GB/s；21GB base 首读 **10–40s** 量级 | 数据盘 50GB 起，超 50GB 按 ¥0.0066/日/GB | 数据盘**无冗余**，实例释放即清空 ⇒ 必须网盘/桶里有源 |
| 2 | **别跨卷搬**：下载落点与 models 目录同卷，就位用 `mv`（rename） | 省掉一次全量拷贝（40GB 省几分钟–十几分钟） | 无 | 从 `fs`/系统盘 `cp` 到 `tmp` = 双倍时间 + 双倍空间 |
| 3 | **ComfyUI 常驻**（守护进程、别每镜重启） | 省掉每次冷加载（3B 级 ≈1.5min，21GB ≈10–20s） | 要管理进程（官方 `docs/daemon/`） | 进程崩了就是全冷启；OOM 会被 kill |
| 4 | **保持默认 `--cache-ram`，禁用 `--cache-none`** | 第二镜起 loader 节点命中缓存，**零读盘** | 占 RAM | RAM 被压满时 ComfyUI 自己会卸载/降级，表现为「莫名变慢」 |
| 5 | **同 base 批量出片**：把同一家族（同一 base 权重）的镜头排在一起跑 | 每次换 base 省 **10–20s**（本仓库实测口径）；一个项目 20 镜 ⇒ 省 3–7 分钟 | 需要调度时按 base 分组（当前按镜头号顺序跑） | 镜头号顺序被打破，审片仍建议按镜头号看 |
| 6 | **page cache 预热**（只预热「本镜真正会用的」文件：base + VAE + text encoder） | 首读从「盘」变「RAM」：21GB 从 10–40s → **5–15s** 量级 | **必须 RAM ≥ 预热总量**；预热本身要读一遍全量（耗一次 IO） | 内存不足时预热反而把别的进程挤进 swap ⇒ **比不预热更慢**；换卡/重启即失效 |
| 7 | **mmap 保持默认开启** | 按需读、不必一次全读进 RAM；配合页缓存天然「预热一次、多次复用」 | 依懒 page cache 命中率 | `--disable-mmap` 会让每次全量读（排障才用） |
| 8 | **`--fast-disk` A/B**（NVMe 上） | 新版 ComfyUI 支持「磁盘直读 + 动态换入」，官方明说 **fast NVMe 上可能更快**（省掉 pinned RAM 中转） | 依赖 NVMe 随机读性能 | **网络盘上开它 = 灾难**；需实测对比 |
| 9 | **`--highvram`（显存富裕时）** | 切镜不重载（模型留显存） | 显存占用高 | 本仓库 2K regenerate 峰值 ≈57GiB、1:1·124 帧·2K 学习式放大峰值 **72.6/79.2GiB（余量仅 6.6GiB）** ⇒ **这些场景别开**，会 OOM |
| 10 | **预热一次（dummy 输出）再让用户上** | 把冷启动成本移到「用户看见之前」 | 占一次 GPU 时间（一次 fast 出图 ≈25s 量级） | 无卡模式**不能**做这件事（没有 GPU）；预热后如果换卡/重启，白预 |
| 11 | **无卡模式只做「下载/落盘」** | ¥0.1/h 拉几十 GB，比带卡 1–2 元/h 便宜一个量级 | 0.5 核 / **2GB 内存**：网盘大文件 Hash 计算更慢（官方明说） | **会释放 GPU**，正常开机时 GPU 可能被别人租走；且 2GB 内存**装不下 page cache**，别指望预热 |
| 12 | **权重放系统盘「蹭」镜像** | 恢复镜像零下载 | 系统盘只有 **30GB**（还要装 OS+Python+ComfyUI+custom_nodes） | 塞几十 GB 直接撑爆系统盘 ⇒ 实例环境坏；**不可行**（除非 ≤几 GB 的小件） |
| 13 | **网络盘当 models 目录** | 无（首读就慢） | — | 官方标「慢/一般」；mmap 随机读会退化到不可用。**不做** |
| 14 | **`.tar` 只打包不压缩** | 解包速度最快、CPU 占用最低（官方推荐） | 包更大（要多占下载带宽/网盘空间） | 无 |

### 5.1 预热脚本思路（可直接抄）

> 前提：实例 RAM ≥ 预热总量 × 1.2。**40GB 权重 + 单卡 32GB 内存 ⇒ 不要全量预热**，只预热当前镜头族的 base + VAE。

```bash
# 方案 A：posix_fadvise(WILLNEED) —— 最省内存语义（内核异步预取，不进用户态缓冲）
python - <<'PY'
import os, glob, sys
targets = glob.glob('/root/autodl-tmp/models/h3/*.safetensors')   # ← 只列本家族
for p in targets:
    fd = os.open(p, os.O_RDONLY)
    os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_WILLNEED)
    os.close(fd)
    print('prefetch queued:', p)
PY

# 方案 B：vmtouch（能装的话最直观，可查命中率）
vmtouch -t /root/autodl-tmp/models/h3
vmtouch -v /root/autodl-tmp/models/h3        # 看 resident/total

# 方案 C：cat 兜底（无任何依赖，但会真的把数据拉过用户态，最慢）
find /root/autodl-tmp/models/h3 -name '*.safetensors' -size +100M -print0 \
  | xargs -0 -n1 -P2 cat > /dev/null

# 验证：预热后看 page cache 命中（RSS/Cached 应接近权重总量）
free -g; grep -E 'Cached|Dirty' /proc/meminfo
```

**启动脚本层面**（ComfyUI）：

```bash
python main.py \
  --listen 0.0.0.0 --port 8188 \
  --models-directory /root/autodl-tmp/models \
  --disable-auto-launch
  # 不加任何 vram flag（默认 dynamic vram）
  # 大内存实例（≥64GB）可加 --high-ram
  # NVMe A/B 时加 --fast-disk
```

---

## 6. 对本项目的含义

> 权重总量另一任务给精确数字；本节只按 **40–80GB 量级**算。

### 6.1 首启要多久

| 阶段 | 做什么 | 时长 | 依据 |
|---|---|---|---|
| A. 环境就位 | 恢复我们的镜像（系统盘） | **分钟级**（无下载） | 官方 `save_image/` |
| B. 权重下发（**一次性**） | 40GB 经 AutoPanel 网盘 **5–20MB/s** | **35min – 2.2h** | 官方数字 |
| B'. 权重下发（备选） | 40GB 经自建 OSS 桶 + 并发 `量级估计` 30–100MB/s | **7min – 22min** | 量级估计（依据：桶 + Range 并发） |
| B''. 权重下发（开源） | 40GB 经 ModelScope 26MB/s / hf-mirror 9.4MB/s | **≈26min / ≈1.2h** | 社区实测 2026-11 |
| C. 首次加载进显存 | 冷盘首读 40GB @0.5–2GB/s | **20–80s** | 量级估计（§1.1） |
| D. 页缓存热后重载 | 21GB base | **10–20s** | 本仓库实测口径 |
| E. 重跑同一镜（同 base） | 命中节点缓存 | **≈0**（只算采样） | ComfyUI 源码 §4.1 |

⇒ **「用户拿到实例到能出第一帧」的瓶颈 100% 在 B 段（网络），不在 C 段（加载）**。这就是为什么权重分发通道的选择比磁盘选型重要得多。

### 6.2 切换家族要多久

| 切换 | 代价 | 说明 |
|---|---|---|
| 同家族换镜头（同 base） | **0**（命中缓存） | 只要 ComfyUI 不重启、`--cache-none` 没开 |
| 换 base（ref2va ↔ fl2va，各 21GB） | **10–20s**（页缓存热）/ **30–60s**（冷盘首读） | 本仓库实测 + 量级估计 |
| 图像族 ↔ 视频族（Qwen-Image 16.1GiB ↔ H3 21GB+） | **30–90s**（两套都已在盘、页缓存部分热）；**几分钟**（要现下） | `docs/workflows-catalog.md` 记 Qwen-Image 三件权重 ≈16.1GiB |
| 用户临时要一个我们没预置的家族 | **受通道限制：10min – 2h** | 走 §2 的通道；这是「用户自选家族」的真实成本 |
| 换卡/重启实例 | 回到 D 段（页缓存清空 ⇒ 回 C 段） | **数据盘内容还在**，不用重下 |

### 6.3 什么进镜像、什么不进

| 内容 | 进镜像？ | 理由 |
|---|---|---|
| DSH + 插件 + ComfyUI + custom_nodes + Python 环境 | ✅ **进** | 系统盘 30GB 装得下（几 GB），且这部分是「配置成本」，最值得固化 |
| `models/` 目录结构、软链接、启动脚本、健康检查 | ✅ 进 | 只有 KB 级，是「把数据盘挂上来」的胶水 |
| H3 base（ref2va / fl2va，各 ~21GB） | ❌ **不进** | 单个就吃满系统盘；数据盘明确不能进镜像 |
| Qwen-Image 三件套（≈16.1GiB） | ❌ 不进 | 同上 |
| 放大/恢复类（U3、SeedVR2 3B、RelayVSR） | ❌ 不进 | 加起来又是几十 GB |
| VAE int8（2.7GB）、LoRA（数百 MB）、小量化件 | ⚠️ **可选进**（若系统盘余量 ≥10GB） | 这些是「必跑小件」，进镜像能省一次下载；但要留足系统盘给 Python 环境 |
| 用户作品/画布/输出 | ❌ 不进 | 数据处理与镜像无关；放数据盘 |

**硬约束再强调一次**（这是本项目做「AutoDL 云镜像」时最容易翻的一条）：

- `保存镜像` 只保存**系统盘**，系统盘 **30GB**；
- **数据盘不能保存进镜像**（官方 `env/` 表格：数据盘「**不能**保存至镜像中」）；
- **当前 AutoDL 不支持导入自定义镜像**（官方 `image/`）——所以我们不能「本地 build 一个 docker image 上传」，只能「在 AutoDL 实例上配好 → 保存镜像 → 自己用或共享给指定用户」。

⇒ **可交付的镜像形态 = 环境镜像（≤30GB）+ 权重分发包（网盘/OSS 桶）+ 首启自动拉取脚本**。这是本文对团队方案最重要的一条输入。

### 6.4 推荐的组合（优先级从高到低）

1. **发布源**：自建 **OSS/MinIO 桶**（官方 AutoPanel 原生支持「阿里云OSS、腾讯COS、MinIO、兼容 S3」），权重按家族打成 `.tar`（不压缩），带 `sha256` 清单。理由：可版本化、可脚本化、AutoPanel 与 `ossutil/aria2c` 两条路都能拉、不依赖第三方网盘会员政策。
2. **兜底源**：同一份包再传一份到**阿里云盘**（需三方权益包）或**夸克**（需会员）——用户没有我们桶的凭证时走这条。
3. **开源权重**：**ModelScope 优先**，`hf-mirror` 备选；脚本里 `HF_HOME` 指向数据盘。
4. **首启体验**：镜像里预置「最小可跑集」（环境 + 启动脚本 + 小 VAE/LoRA），**首帧不依赖下载**；重家族在后台按需拉，并在 UI 上给出「正在下载 X GB，预计 Y 分钟」。
5. **加载**：models 目录指向 `/root/autodl-tmp/models`，默认 dynamic vram，`--cache-ram` 默认，ComfyUI 常驻；**按 base 分组跑镜头**避免反复换载。

---

## 7. 未验证 / 需要实测的清单（别当结论用）

1. **AutoDL 数据盘真实吞吐**（顺序/随机）——本文全是量级估计，必须在目标主机跑 §1.1 的 `dd`。
2. **`/root/autodl-pub` 里是否有我们要的权重**（H3 / Qwen-Image / 放大件）——`ls /root/autodl-pub` 一看就知道，命中就能省一次下载。
3. **自建 OSS 桶在 AutoDL 上的实拉速度**（`量级估计` 30–100MB/s 未验证；受地区共享带宽 3–10Gbps 与桶侧限速共同决定）。
4. **`--fast-disk` 在本项目工作流上的 A/B**（官方只说「can be faster」，没给数字）。
5. **`/root/autodl-nas` 是否还存在**（`qa1/` 提到、`env/` 没列）。
6. **社区给出的 hf-mirror 9.4MiB/s / ModelScope 26.2MiB/s 是在非 AutoDL 机器上测的**，AutoDL 上大概率不同（走学术加速后 hf 侧可能更快或更慢），需要本地复测。
7. **镜像体积上限的精确口径**（另一个任务负责）；本文只用了「系统盘 30GB」这条官方硬数字。

---

## 8. 来源清单

**AutoDL 官方文档**（全部 2026-11-13 抓取）：

- 目录与环境：https://www.autodl.com/docs/env/
- 公网网盘（强推）：https://www.autodl.com/docs/netdisk/
- 公开数据：https://www.autodl.com/docs/public_data/
- 文件存储：https://www.autodl.com/docs/fs/
- 本地数据盘：https://www.autodl.com/docs/local_disk/
- 实例数据保留：https://www.autodl.com/docs/instance_data/
- 下载数据：https://www.autodl.com/docs/down/
- 学术资源加速：https://www.autodl.com/docs/network_turbo/
- 网络（地区带宽）：https://www.autodl.com/docs/network/
- HuggingFace：https://www.autodl.com/docs/huggingface/
- 软件源：https://www.autodl.com/docs/source/
- Github：https://www.autodl.com/docs/git/
- 省钱绝招（无卡模式）：https://www.autodl.com/docs/save_money/
- 系统盘空间不足（不占系统盘的目录）：https://www.autodl.com/docs/qa1/
- 压缩/解压：https://www.autodl.com/docs/arc/
- 保存镜像：https://www.autodl.com/docs/save_image/
- 镜像（不支持导入自定义镜像）：https://www.autodl.com/docs/image/
- 性能篇（无 IO 数字）：https://www.autodl.com/docs/perf/

**ComfyUI 源码**（`master`，2026-11-13 抓取）：

- `comfy/cli_args.py`（缓存/vram/mmap/fast-disk 参数原文）：https://raw.githubusercontent.com/comfyanonymous/ComfyUI/master/comfy/cli_args.py
- `comfy/model_management.py`（`current_loaded_models`、`LoadedModel.__eq__`、`load_models_gpu`、`free_memory`）：https://raw.githubusercontent.com/comfyanonymous/ComfyUI/master/comfy/model_management.py
- `comfy/utils.py`（`load_safetensors` 走 `comfy_aimdo.model_mmap`、`load_torch_file`、`--disable-mmap`）：https://raw.githubusercontent.com/comfyanonymous/ComfyUI/master/comfy/utils.py

**本仓库实测**：

- `docs/benchmarks.md` §2/§4（冷/热：U3 ×2 155.7s→68.1s；SeedVR2 3B 483.4s→187.2s）
- `docs/minimax-h3-video-benchmark.md` L41（「换 base（ref2va↔fl2va，各 21GB）会重载，i2v 首次跑会多花 ~10–20s」）
- `docs/workflows-catalog.md` L12（Qwen-Image 2.1 三件权重 ≈16.1GiB）
- `docs/tier-strategy-design.md` L224（1:1 · 124 帧 · 2K 学习式放大峰值显存 72.6/79.2GiB，余量 6.6GiB）

**社区/实测（标日期）**：

- hf-mirror / ModelScope 下载速率实测（2026-11）：https://fluxbbs.com/hf-mirror-modelscope-model-download-guide/
  - 610MiB：hf-mirror + hf CLI **64.89s（9.4MiB/s，64 并发）**；ModelScope **23.30s（26.2MiB/s）**；hf-mirror 单流 curl 2.7MiB/s；直连 huggingface.co **25s 超时 0 字节**
  - `HF_HUB_ENABLE_HF_TRANSFER` 在 huggingface_hub 2.4.0 已废弃 → `HF_XET_HIGH_PERFORMANCE`
  - hf-mirror 中断后 `.incomplete` 为 0 字节，**不能续传**；ModelScope HTTP 认 Range 可续
  - `--local-dir` 避免 snapshots 软链断链
- AutoDL + 阿里云盘部署 SD 模型实践（2025-03-06，含 AutoPanel 下载落 `/root/autodl-tmp` 再 `mv` 的做法）：https://modelers.csdn.net/699fd5e87bbde9200b9a100e.html
- 「ComfyUI 首次加载慢、二次快属正常」的社区说明（2026-10-23，仅作旁证；主证据用源码 + 本仓库实测）：https://www.ddd.cn/tech/d34777139.html
