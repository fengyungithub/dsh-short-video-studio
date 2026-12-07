# AutoDL 云镜像方案：把 DeepSeek Harness + 本插件 + ComfyUI 装进一台 AutoDL 实例

> 目标：用户租一台 AutoDL GPU 实例、选我们的镜像 → 开机 → **打开一个网址**就能用「画布工作室」出片（图片 Qwen-Image 2.1、视频 MiniMax H3）。
> 难点不在「把环境装进镜像」（那只是体力活），而在三件事：**镜像只有 30GB 且不能导入外部 Docker 镜像**、**权重 88–231GB 进不了镜像**、**AutoDL 普通实例没有开机自启**。本文给出针对这三点的完整设计。
>
> 调研底稿（2026-11-13 实抓，本方案的每个数字都能在这里找到出处）：
> [`research/autodl/01-platform-constraints.md`](research/autodl/01-platform-constraints.md)（平台硬约束）·
> [`research/autodl/02-art-marketplace.md`](research/autodl/02-art-marketplace.md)（Art 上架/公共模型/API）·
> [`research/autodl/03-project-weight-inventory.md`](research/autodl/03-project-weight-inventory.md)（项目权重清单）·
> [`research/autodl/04-weight-delivery.md`](research/autodl/04-weight-delivery.md)（获取通道与加载速度）·
> [`research/autodl/05-legal-risk.md`](research/autodl/05-legal-risk.md)（上架与激励计划的法律风险）·
> [`research/autodl/06-probe-results.md`](research/autodl/06-probe-results.md)（**2026-11-16 实地探针结果**：基础镜像/自启钩子/公共资源/网络实测）

---

## 0. 结论速览

**一句话方案**：做一个 **≈13–18GB 的「环境镜像」**（DSH + 插件 + ComfyUI + 自定义节点 + 网关 + 权重管理器，**不含任何模型权重**），权重放**数据盘**（`/root/autodl-tmp`）由「权重清单 + 按需下载 + LRU 淘汰」子系统管理；用户开机后跑一次 `bash /root/start.sh`（幂等），之后所有操作都在 **6008 端口的统一入口**里完成。

| # | 决策 | 依据（一句话） |
|---|---|---|
| D1 | **镜像不含权重**，权重走数据盘 + 首启/切换时下载 | 普通实例系统盘 **30GB 且不可扩**，H3 一套就 71.29GB（`01` §1.7、`03` §5） |
| D2 | **不做 Dockerfile/CI**，镜像 = 在 AutoDL 实例里跑 `build/*.sh` 后「保存镜像」 | 官方明确「当前 AutoDL 不支持导入自定义镜像」（`01` §1.1） |
| D3 | **默认工作清单 = Qwen-Image 2.1 + MiniMax H3 三档**（不是代码里的 FLUX 默认） | FLUX 一套 74.39GB vs Qwen 17.29GB，**换默认省 57.1GB**；H3 视频默认本就只有 H3 一族 |
| D4 | **两个映射口各给一个服务**：**6006 = ComfyUI（经 token 边缘层）+ 权重控制台**，**6008 = DSH Web（自带 URL token）**；8188/3080/3090 只回环 | 实例只有 6006/6008 两个公网口；用户明确要求两个端口都暴露；DSH 自身带 token 鉴权，ComfyUI 需要边缘层补鉴权 |
| D5 | **不自建任何权重分发渠道**（不建桶、不上传公共库）：先用 **AutoDL 公共资源**（`/root/autodl-pub`、`/.autodl/`），没命中就 **ModelScope → hf-mirror.com** 依次下载 | 你的决定 + 上架合规（我们不做分发者）；ModelScope 是模型官方中国镜像，实测快 ~2.8× |
| D6 | **所有权重只给官方源**（平台公共资源 / hf-mirror），我们既不分发也不托管 | 上架激励计划是现金收益；Qwen 是 research/non-commercial（§9.2、`05`） |
| D7 | 接受「**没有开机自启**」，用 `start.sh`（幂等 + 自检）+ `.bashrc` 守卫兜底；Jupyter 启动钩子列为可选增强 | 普通实例无自启机制，社区同模型镜像也是手动 `bash /root/start.sh`（`01` §5） |
| D8 | 定位 = **个人/科研自用镜像**，不承诺「给客户一个网址」 | 自定义服务协议：仅科研、仅本人、不得转发链接（`01` §4.2、`02` §11） |

**三条必须让用户知道的期望差**

1. 首次开机**不是秒开**：默认 88.58GB 权重。实测 **ModelScope 10MiB/s（无卡 0.5 核）⇒ ≈2.4 小时**；**开卡后（8 核）预计 20–50 分钟**；hf-mirror 实测只有 0.5MiB/s（不可用）。→ 先下图片（≈28 分钟）出卡，视频权重后台并行（§6.3）；**大权重别在无卡模式下**。
2. **24GB 卡只能跑 fast 档**（832×480）。1344×768 建议 ≥32GB（实测峰值 31.3GB），2K 建议 48GB，全部能力要 80GB（`03` §6.2）。
3. 数据盘**默认只给 50GB**，装不下默认清单。镜像 README 第一句就要写「租机时把数据盘开到 **200GB**」。

---

## 1. 目标与非目标

### 1.1 目标（本期）

- **G1 一键可跑**：新用户在 AutoDL 选镜像 → 选卡 → 开机 → 跑一条命令 → 打开 6008 → 有画布、能出图、能出片（H3 带声音）。
- **G2 权重按清单动态供给**：默认清单只下「默认集合」；用户在设置里换工作清单/家族/档位时，**自动增量下载**新的权重，并给出进度。
- **G3 磁盘自治理**：数据盘不足时**按 LRU 淘汰不再需要的权重**（保护当前清单与用户 pin），绝不因为磁盘满而让出片静默失败。
- **G4 尽量快**：首启下载走最快通道、加载走「不重复加载 + 只预热 UNet」、出片按 base 分组（避免 21GB 换入换出）。
- **G5 可上架**：满足 AutoDL Art 镜像上架标准（`/root` 有 Git 仓库 + 能跑通简单代码），并提供 README/许可证/NOTICE。
- **G6 可升级**：换镜像（升级）时**不丢权重、不丢画布/会话**。

### 1.2 非目标

- 不做多租户 SaaS、不做按任务计费的对外 API（自定义服务协议不允许，见 §9.1）。
- 不把权重打进镜像（体积 + license 双重原因）。
- **不自建权重分发渠道**（不建对象存储桶、不往 Art 公共模型库上传、不做镜像仓库）——只消费平台公共资源与公开镜像站。
- 不在本期实现「镜像内 Docker-in-Docker」（AutoDL 容器内不支持 Docker）。
- 不改插件的工具面与清单契约（本期只**新增**权重子系统和部署资产，不改 `comfy_render` 等工具语义）。

---

## 2. 平台事实与硬约束（设计输入）

> 只列**对设计有约束力**的条目，完整表见 `research/autodl/01`。

| 事实 | 数值/口径 | 设计含义 |
|---|---|---|
| 镜像产生方式 | 只能「关机 → 保存镜像」打包**系统盘**；**不支持导入外部 Docker 镜像** | 镜像构建 = 在实例里跑脚本 → 保存；脚本必须可重放（否则环境不可复现） |
| 普通实例系统盘 | **30GB，不可扩容** | 镜像 ≈ ≤30GB；权重绝不能进系统盘 |
| 镜像计费 | **30GB 内免费**，超出 0.01 元/GB/日；**最多 20 个**，按总容量算 | 一个 13–18GB 的镜像**免费**；不要为每次改动存新镜像 |
| 数据盘 | `/root/autodl-tmp`，默认免费 **50GB**，可扩，**0.0066 元/日/GB**（会员价），关机也计费 | 权重住这里；租机时开到 200GB |
| 数据盘与镜像 | 数据盘**不保存进镜像**；**重置系统/更换镜像不影响数据盘** | 这是「升级镜像不丢权重」的依据，也是「权重必须首启下载」的原因 |
| 文件存储 | `/root/autodl-fs`，20GB 免费、0.01 元/GB/日、网络盘「IO 性能一般」、**同地区跨实例共享** | 可放配置/小件/备份，**不做 models 目录** |
| 公共数据 | `/root/autodl-pub` 只读、网络盘「慢」 | 先 `ls` 查有没有我们要的权重，命中就拷到数据盘 |
| 公网端口 | 只有 **6006 / 6008** 被映射；**实名认证即可**用；开其它端口要企业认证 | 统一入口放 6008；ComfyUI 不暴露 |
| 端口地址 | 形如 `https://u39-xxx.nmb2.seetacloud.com:8443`，**未承诺固定** | 地址当易失配置，不要硬编码 |
| 开机自启 | 官方文档层面**没有**；但实测平台带 `/init/bin/customer.cmd.sh` → 会执行 **`/etc/autodl.sh`**（默认不存在，创建后手动调用可生效） | 交付物仍必须带幂等 `start.sh`；`/etc/autodl.sh` 作为真自启候选（待重启验证） |
| 基础镜像（实测） | **miniconda3 / Ubuntu 22.04.5 / Python 3.12.3 / torch 2.12.1+cu130**；`python`/`pip` 不在 PATH；无 node/ffmpeg/aria2 | 不重装 torch；调用用 `/root/miniconda3/bin/python`；node/ffmpeg/aria2 自己装 |
| 无卡模式（实测） | cgroup **0.5 核 / 2GiB**；`nproc`/`free` 显示的是宿主（192 核/386GB），**不能用它判断规格** | 无卡只装环境/探测；**不要用它下大权重**（TLS 是 CPU 瓶颈） |
| 平台公共数据（实测） | `/root/autodl-pub` → `/autodl-pub/data`（fuse 只读），**只有 CV/NLP 数据集**；`/.autodl`（Art 库）**不存在** | 数据级不可依赖 |
| **平台模型库（Pro 实测）** | **`/.autodl-model/data`**：14TB（8.4T 已用）、按 HF 组织分目录、**319MB/s**、只读；含 H3 核心 5 件（ComfyUI 同名），**无 Qwen-Image 2.1 Comfy 版、无 H3 LoRA** | **Pro 上第一优先来源**；镜像要能「有则软链、无则下载」 |
| Pro 的磁盘 | **没有独立数据盘挂载**；系统盘 30G 可扩到 500G（付费，网络存储）。**实测 `/root/autodl-tmp` 在换镜像时保留**（AutoDL 把该目录当持久数据区） | 用户配置/工作区放 `/root/autodl-tmp` 即可跨镜像保留；权重仍建议软链模型库 |
| 管理 API | **普通实例无 API**；Pro 有（含 `start_command`、`image/save`）、弹性部署有（企业） | 「一键起机器跑片」只能走 Pro（但 Pro 无数据盘，见 §11） |
| 无卡模式 | 0.5 核 / 2GB / 0.1 元每小时；同账号同时 1 个；**会释放 GPU** | 可用来「纯下载」，但之后可能抢不回卡 |
| 计费 | 按量开机计费、关机停；关机不预留 GPU；包年包月预留 | 出片完就关机；数据盘缩容到 50GB 以下不再收费 |
| 网络 | 同地区共享带宽 **3–10Gbps**、不限流量 | 从公网拉几十 GB 可行；学术加速 `source /etc/network_turbo` 只覆盖 github/hf 域名 |
| 作品归档 | 关机 15 天释放（数据不可恢复）；主机可能下架 | 产出要有外部副本（网盘 / 用户自己的对象存储 / 本地） |
| Art 上架 | 页头 `+` → 选你账号下已保存的镜像 → 填 GitHub 地址/README/「需使用磁盘(GB)」→ 审核；**审核标准 = `/root` 有对应 Git 仓库且能跑通简单代码** | 镜像里必须有 `git clone` 的仓库 + 一个 smoke 脚本 |
| Art 公共模型库 | 上传的模型挂到**所有用户**实例的 `/.autodl/` 只读路径，`ln -s` 即用；无 license 字段、按 md5 去重 | 可做「零下载」通道，但要对同名第三方文件保持警惕 |
| 激励 | 镜像 0.05 元/小时（原创代码 +0.01、原创算法 +0.02）；应用 0.1 元/小时；满 100 元可提现；6 个月不更新取消资格 | 上架是产品分发与运营动作，不是收入模型 |

---

## 3. 总体架构

```text
AutoDL 实例（1 台 GPU 机器，用户独占）
├── 系统盘 30GB（= 镜像内容）                           ← 保存/升级都走这里
│   ├── /root/ComfyUI                ComfyUI 代码 + custom_nodes + Python 环境（固定版本）
│   ├── /opt/dsh/                    Node 22 + DSH（@deepseek-ai/dsh 固定版本）+ 插件 1.19.0
│   ├── /opt/dsh-svs/                网关 / 权重管理器 / 引导页 / 启动脚本（本方案新增）
│   ├── /opt/dsh-svs/home.default/   DSH 主目录模板（首次开机 seed 到数据盘）
│   └── /root/dsh-short-video-studio 本仓库 git clone（Art 审核要求 + smoke）
│
├── 数据盘 /root/autodl-tmp（200GB，不进镜像，换镜像不丢）   ← 一切"大"和"要留"的东西
│   └── dsh-svs/
│       ├── models/{diffusion_models,text_encoders,vae,loras,pdd_acc,...}  ← ComfyUI 的权重真身
│       ├── home/.dsh/                DSH 会话 / 配置 / 技能 / 插件（软链到 ~/.dsh）
│       ├── workspace/                DSH 工作区（canvas/ 画布工程、成片）
│       ├── downloads/                .part 临时文件（与 models 同卷 → mv 是 rename）
│       ├── weights/{catalog,profiles,state}.json  ← 权重账本
│       └── logs/
│
└── 进程（由 /root/start.sh 拉起，setsid 脱离会话）
    ├── comfyui        127.0.0.1:8188   （--models-directory 指向数据盘）
    ├── dsh-web        0.0.0.0:6008     （画布工作室 UI + Agent；自带 URL token 鉴权）
    ├── weightsd       127.0.0.1:3090   （权重：plan/sync/gc/prewarm + 进度）
    └── edge           0.0.0.0:6006     （边缘层：/ → comfyui:8188，/weights/* → weightsd:3090，统一 token 鉴权）
```

### 3.1 请求路径

```text
用户浏览器 ──https──> 6008 映射 ──> dsh-web(6008)        DSH 自带 ?token=… → cookie
         └──https──> 6006 映射 ──> edge(6006)
                                    ├── /            → comfyui(8188)   [含 /ws]
                                    └── /weights/*   → weightsd(3090)  [引导页/下载进度]
DSH 进程（服务端） ──http──> 127.0.0.1:8188 （插件 cfg.baseUrl；不经公网、不需要鉴权）
```

**为什么 ComfyUI 单独占 6006、而不是藏在 6008 的子路径**：① 用户要求两个端口都暴露；② ComfyUI 原生 UI 不以子路径部署（frontend 用绝对路径），放 `/comfy/*` 会碎；③ 6006/6008 是两个独立映射，各给一个服务最稳。代价是 ComfyUI 本身**没有鉴权**，所以要加一层 token 边缘层（见 §7.3）。

### 3.2 配置（镜像预置的默认工作清单）

`~/.dsh/dsh-short-video-studio.json`（首次开机 seed 到数据盘）：

```json
{
  "canvasHome": "tab",
  "baseUrl": "http://127.0.0.1:8188",
  "pollMs": 2000,
  "timeoutMs": 900000,
  "preferred": {
    "image.text2image": ["qwen-image-21-t2i"],
    "image.image2image": ["qwen-image-21-i2i"]
  }
}
```

- `preferred` 是**家族优先序**（`lib/index.js:2391-2403`：取第一个在请求档位上有实现的家族），所以这一行就把图片默认从 FLUX 换成 Qwen，三档一起生效；用户在设置页点「设为默认」也会写回这里。
- 视频能力（H3）只有一族，默认即 `minimax-h3-ref2v-{fast,balanced,quality}` / `-i2v-*`，无需配置。
- **故意不配** `tiers` / `pins`：让「默认」= 注册表首选，避免镜像替用户做加速件选择。
- 不预置 LLM API Key（用户自己在 Studio 里填），镜像里不落任何密钥。

---

## 4. 镜像设计

### 4.1 基线选择

| 层 | 选择 | 理由 |
|---|---|---|
| 基础镜像 | AutoDL 官方 **miniconda3** 镜像：**Ubuntu 22.04.5 + Python 3.12.3 + torch 2.12.1+cu130（CUDA 13.0）**（2026-11-16 实测，见 `06` §3） | 已带 torch/CUDA（约 14GB：miniconda 5.7G + /opt/nvidia 1.3G + /usr 7.2G）⇒ **绝不重装 torch**，只叠 ComfyUI 依赖 |
| Python | 基础镜像自带 conda base（**`python`/`pip` 不在 PATH**，必须 `/root/miniconda3/bin/python` 或先 `source /root/miniconda3/etc/profile.d/conda.sh`） | 实测 `command -v python` = not found；每多装一个 Python+torch 就是 +8GB（见 §4.6 风险） |
| Node | **Node 24.19.0**（官方 tarball → `/opt/dsh/node`） | **DSH 官方包 engines 要求 ≥24.9**（22.19 会 EBADENGINE） |
| 反代 | 自写 ~120 行 Node 反代（复用已装 Node，零额外依赖、能透传 WebSocket） | 比装 nginx/caddy 省 100MB+，且启动方式与其它服务统一 |
| 进程管理 | 不用 supervisor/pm2：`start.sh` + `setsid` + 自写 watchdog 循环 | 容器里本来就没有 init，多装一个守护进程只增加「第一下谁拉起来」的层数 |

### 4.2 镜像内容（构建脚本）

> 归属 `deploy/provision/`，全部幂等、可重跑；每个脚本结束打印「本步新增占用」。
> **`00-env.sh` 必做**：`source /root/miniconda3/etc/profile.d/conda.sh && conda activate base`（实测 `python` 不在 PATH），并导出 `SVS_PY=/root/miniconda3/bin/python`、`SVS_PIP="$SVS_PY -m pip"`。
>
> **网络策略（实测）**：学术加速只覆盖 `github.com/githubusercontent/githubassets/huggingface.co` ⇒ GitHub 源码走 `git clone`（19s/65MB），**不要用 `codeload`**（不在名单，60KB/s）；**pip/apt 必须 `env -u http_proxy`**（直连阿里源 11.6MB/s，走代理会卡在解析/下载前）。

| 脚本 | 做什么 | 关键点 |
|---|---|---|
| `00-preflight.sh` | 检查实例形态、`df -h /`、`nvidia-smi`、`ps -p 1`、记录基线已用量 | 顺便采集 §11「待实测」里的平台事实（PID1、rc.local、jupyter 启动命令） |
| `10-system.sh` | `apt-get install -y ffmpeg aria2 git curl jq unzip vim tmux` + 时区/locale + 清 apt 缓存 | **实测基础镜像没有 ffmpeg/aria2**；ffmpeg 是 `video_concat`/补帧抽取的硬依赖（`lib/concat.js`） |
| `11-node.sh` | 安装 Node 22 到 `/opt/dsh/node`，`npm config set registry` 国内镜像 | 不污染系统 node |
| `20-comfy.sh` | **`git clone --branch v0.45.4 --depth 1`**（走学术加速；实测 19s/65MB）→ 核心节点 grep 自检 → `pip install -r requirements.txt`（剔除 torch/torchvision、约束 torch==2.12.1，**pip 显式去代理**） | 见 §4.6；不要用 codeload（不在加速名单，仅 60KB/s） |
| `21-nodes.sh` | 装 **5 个 custom_nodes（全装）** + `comfy-kitchen==0.2.41` + `comfyui-frontend-package==1.58.5` | 逐个 pin commit；**装完必须重启并跑 §4.9 的 class_type 矩阵** |
| `22-patches.sh` | 应用我们自己的补丁（若有）与 `extra_model_paths.yaml` | 把 models 树指向数据盘 |
| `23-sources.sh` | 生成 `/opt/src/`（ComfyUI@commit 的 `git archive` + 我们的 `.patch` + 各节点源码）与 `/opt/dsh-svs/LICENSES/` | GPL-3.0 的对应源码义务；约 100–150MB |
| `30-dsh.sh` | **pnpm 本地安装** `@deepseek-ai/dsh@0.2.2-rc.1` 到 `/opt/dsh/dsh` + 包装脚本；插件用 pnpm 装 | 本机 npm 对 `@deepseek-ai/*` 解包异常（只建 node_modules）⇒ 必须 pnpm；**不改 DSH 源码** |
| `31-home-default.sh` | 生成 `/opt/dsh-svs/home.default/`（`.dsh` 骨架 + 上面的配置 JSON） | 首次开机 seed 到数据盘，之后以数据盘为准 |
| `40-runtime.sh` | 安装 `/opt/dsh-svs/`：`edge.mjs`（token 边缘层）、`weightsd/`、引导页静态资源、`/root/start.sh`、`/root/stop.sh`、`/root/status.sh` | 见 §5/§7 |
| `50-weights-tools.sh` | 安装权重 CLI（`dsh-svs-weights`）与 `catalog.json`/`profiles.json` | 只装**账本**，不装权重 |
| `90-cleanup.sh` | 清 pip/npm 缓存、apt lists、`/root/.cache`、`__pycache__`、示例/测试数据 | 目标：镜像 ≤ 18GB |
| `99-verify.sh` | 自检（见 §4.5），输出机器可读的 PASS/FAIL 清单 | Art 审核 + 我们回归都用它 |
| `build-all.sh` | 顺序执行 + 计时 + 失败即停 | 一次构建约 15–25 分钟 |

**custom_nodes 分层**（按 `03` §7.2：默认三档出片只需 core，其它都是可选能力）：

| 层 | 节点包 | 支撑能力 | 是否默认装 |
|---|---|---|---|
| 必需 | ComfyUI core（含 H3 / Qwen-Image 2.1 / RIFE 补帧 / RelayVSR / SeedVR2 / Music3 原生节点） | 图片 + H3 + 超分 + 补帧 + 音乐 | ✅ |
| 必需 | `comfy-kitchen==0.2.41`（int8 + 窗口注意力内核） | int8_convrot 权重、RelayVSR | ✅ |
| 必需 | ComfyUI-H3-Motion-Context | 链式续接（ctx） | ✅ |
| 必需 | Comfyui_Minimax_h3_latent_Upscaler | 生成内 2K | ✅ |
| 必需 | ComfyUI-Open-H3-Regenerate | 2K 重生成 | ✅（Apache-2.0） |
| 必需 | ComfyUI-MiniMax-H3-PDD-Acc | PDD 8 步加速 | ✅ |
| 必需 | ComfyUI-SolAttn-Ampere | `-sol` 家族 | ✅（Apache-2.0；不设为默认档） |
| 推荐 | ComfyUI-Manager | 用户自行补装节点 | ✅ |

> **按「全部能力都要有」的口径，5 个第三方包默认全装**（合计 <200MB，对 30GB 系统盘无压力），而不是"按需装"——用户切策略时不该先遇到"节点没装"。装节点后必须重启 ComfyUI 才注册（唯一需要重启的场景）。
>
> ⚠️ 装完必须跑 §4.9 的节点矩阵自检：一半以上的漏报来自 `requiresNodes` 不全，**不能靠"列表没置灰"判断装齐**。

### 4.3 目录与软链

```bash
# 系统盘（镜像）
/root/ComfyUI
/opt/dsh/{node,dsh}
/opt/dsh-svs/{edge.mjs,weightsd/,www/,bin/,home.default/,versions.json,LICENSES/,NOTICE-*.txt}
/opt/src/{comfyui-<commit>.tar.gz,*.patch,custom_nodes/*.tar.gz}   # GPL 对应源码与许可

# 数据盘（首启由 bootstrap 建）
/root/autodl-tmp/dsh-svs/{models,home,workspace,downloads,logs,weights}
```

- `~/.dsh` → `/root/autodl-tmp/dsh-svs/home/.dsh`（**软链**）：DSH 的会话/配置/技能全部落数据盘 ⇒ 换镜像升级不丢。
- ComfyUI 的 models 树：**不改源码、不整体软链**，用官方 `extra_model_paths.yaml`（`--extra-model-paths-config`，见 `comfy/cli_args.py:71`）：

```yaml
# /root/ComfyUI/extra_model_paths.yaml
dsh_svs:
    base_path: /root/autodl-tmp/dsh-svs/models
    diffusion_models: diffusion_models
    text_encoders: text_encoders
    clip: text_encoders
    vae: vae
    loras: loras
    checkpoints: diffusion_models
    pdd_acc: pdd_acc
    latent_upscale_models: latent_upscale_models
    frame_interpolation: frame_interpolation
```

> 为什么不全用软链：自定义节点里有几个目录（`pdd_acc`、`latent_upscale_models`、`frame_interpolation`）是**节点自己注册的 folder name**，`extra_model_paths` 用同名 key 更稳；`base_path` 一个变量就能整体换盘。

### 4.4 体积预算（实测基线：目标 ≤22GB，硬上限 30GB）

> ⚠️ **`df -h /` 不能用来量镜像**：实测 overlay 的 `Used` 只反映可写层（52M），镜像层不计。体积验收必须"保存镜像 → 控制台看 `image_size`"（`06` §2）。

| 项 | 实测/估算 | 备注 |
|---|---|---|
| 基础镜像（OS + miniconda3 + torch 2.12.1+cu130 + /opt/nvidia） | **≈14.2 GB** | 实测 `miniconda3 5.7G + /opt/nvidia 1.3G + /usr 7.2G`（`06` §2/§3） |
| ComfyUI 依赖（transformers/accelerate/safetensors/opencv…） | 2–3 GB | **不复装 torch** |
| custom_nodes（5 个第三方包 + Manager） | 0.2–0.4 GB | 纯 Python |
| comfy-kitchen + frontend 包 | 0.3–0.6 GB | 预编译 wheel |
| Node 22 + DSH + 插件 + 依赖 | 0.6–0.9 GB | 全局安装 |
| ffmpeg/aria2/git 等系统包 | 0.3 GB | |
| `/opt/src` + `LICENSES`（GPL 义务） | 0.1–0.2 GB | 源码 tarball |
| 运行时（edge / 权重 CLI / 引导页 / 脚本） | <0.05 GB | 纯 JS |
| **合计** | **≈18–22 GB** | 余量只剩 8–12GB，**必须清 pip/conda 缓存**；超 30GB 就保存不了镜像 |

### 4.5 构建后自检（`99-verify.sh`，也是 Art 审核材料）

1. `df -h /` 已用 ≤ 22GB（留 8GB 余量）。
2. `curl 127.0.0.1:8188/object_info/<Class>` 命中：`TextEncodeQwenImage21`（Qwen 2.1）、`MiniMaxH3*`（H3 原生节点）。
3. `python -c "import comfy_kitchen"` + 一次 **int8 小图采样**冒烟（验证 int8 内核与 torch 对齐，见 §4.6）。
4. `dsh web` 能在 30 秒内起来并返回 200（只验启动，不跑 Agent）。
5. `weightsd plan --profile default` 能算出 **12 个文件 / 88.58GB** 的清单（不下载）。
6. `/root/dsh-short-video-studio` 是干净 git 仓库，`node scripts/smoke-manifest.mjs` 通过（Art 审核要求「能跑通简单代码」）。
7. `bash /root/start.sh` 后端口齐：**8188（ComfyUI 回环）、3090（weightsd）、6008（DSH）、6006（edge）**；`http://127.0.0.1:6006/` 带 token 返回 200、不带返回 401；`http://127.0.0.1:6006/weights/health` 200。
8. **能力矩阵**：`node /opt/dsh-svs/bin/verify-capabilities.mjs --repo /root/dsh-short-video-studio` → **9 个有清单的 capability 全绿**，无清单的显式标 `no-builtin`（见 §4.9）。
9. **普通镜像等价性**：`docker build` 产物跑同一份 `99-verify.sh` 也全绿（§4.7）。
10. **体积**：`du -shx /` 不能作为镜像体积（overlay 只算可写层）——**保存镜像后在控制台读 `image_size`**，目标 ≤22GB（`06` §2）。

### 4.6 版本走廊与最大构建风险

`03` §7.1 记录本机实测环境是 **torch 2.15.0.dev+cu132 / Python 3.14 / comfy-kitchen ≥0.2.41 / comfyui-frontend 1.58.5**；**2026-11-16 实测 AutoDL 基础镜像是 torch 2.12.1+cu130 / Python 3.12.3**（`06` §3）——比原假设的 2.8+cu128 近得多，R1 风险从「高」降为「中」，但 int8 内核仍必须冒烟：

| 风险 | 现象 | 处理 |
|---|---|---|
| **int8 内核版本错配** | 首个采样步报 `int8_linear() got an unexpected keyword argument 'input_act_weight'`（`docs/workflows-catalog.md` 已记录同一坑） | 在 AutoDL 上试 `comfy-kitchen` 版本阶梯（0.2.41 → 最新）与 torch 2.8/2.9；仍不行则**降级权重形态**：`minimax_h3_*_pruned_fp8_scaled`（19.52GB/个，需 fp8 支持）或 bf16（37.46GB，体积/速度代价大） |
| **新节点依赖 master 特性** | RelayVSR / 2K 需要 PR #17511 之后的 core | core pin 到「含该 PR 的 master commit」；不追最新 HEAD，`versions.json` 记录 commit |

> 结论：**先做 M1 的「最薄可用镜像」（core + Qwen + H3 三档 + 5 个节点 + int8 冒烟），跑通再叠可选能力**。
> 实测环境：AutoDL = torch 2.12.1+cu130 / py3.12.3，本机 = 2.15dev+cu132 / py3.14 ⇒ **版本差已缩小，但 int8 内核必须冒烟**（`06` §8）。

### 4.7 部署形态：AutoDL 镜像 vs 普通 Docker 镜像（**分开做产物，共用脚本**）

**先说结论：两者不能互转，但可以共用同一套 provision 脚本与运行契约。**

| 事实 | 出处 / 影响 |
|---|---|
| AutoDL **不支持导入外部 Docker 镜像**；镜像只能由「关机 → 保存镜像」把**系统盘**打包产生 | 官方 image 页原文（`01` §1.1）⇒ **没有 `docker push` 进 AutoDL 的路** |
| AutoDL 镜像**没有导出成 docker tar 的官方能力**（只有"共享给指定用户 ID"与 Art 上架） | `01` §1.3/§1.5 ⇒ **也没法把 AutoDL 镜像搬去普通云** |
| 普通 Docker 镜像可在任意 registry 分发、任意端口、ENTRYPOINT 自启 | 与 AutoDL 的"无自启、只有 6006/6008"正面冲突 |

**做法：一份 `deploy/provision/`（幂等、参数化），两个薄壳产物。**

```text
deploy/
├── provision/                  # 唯一真相：幂等脚本，RUNTIME=autodl|docker
│   ├── 00-preflight.sh 10-system.sh 11-node.sh 20-comfy.sh 21-nodes.sh
│   ├── 22-patches.sh 23-sources.sh 30-dsh.sh 31-home-default.sh
│   └── 40-runtime.sh 50-weights-tools.sh 90-cleanup.sh 99-verify.sh
├── runtime/                    # 两边共用：edge.mjs、weightsd/、www/、supervise.mjs
├── docker/
│   ├── Dockerfile              # FROM pytorch/pytorch:2.8.0-cuda12.8-cudnn9-runtime
│   ├── entrypoint.sh           # 直接 exec runtime/supervise.mjs（前台）
│   └── compose.yaml            # volumes: ./data:/data；ports: 8188,3080（或 6006,6008）
└── autodl/
    ├── build-all.sh            # 在实例里跑 provision → /root/start.sh → 关机保存镜像
    └── start.sh stop.sh status.sh
```

**关键参数化点**（写进 `provision/00-env.sh`，两边都读）：

| 变量 | AutoDL | Docker | 用途 |
|---|---|---|---|
| `SVS_DATA_DIR` | `/root/autodl-tmp/dsh-svs` | `/data/dsh-svs`（卷） | 权重 / `.dsh` / workspace / 日志 |
| `SVS_COMFY_PORT` | `8188`（回环；对外走 6006 edge） | `8188`（EXPOSE） | ComfyUI |
| `SVS_DSH_PORT` | `6008`（直接对外） | `3080`（EXPOSE） | DSH Web |
| `SVS_EDGE_PORT` | `6006` | 关（不需要边缘层） | token 边缘层 |
| `SVS_AUTOSTART` | `manual`（`start.sh` / `.bashrc` 守卫） | `entrypoint` | 启动方式 |
| `SVS_TORCH` | `skip`（基础镜像已带 torch 2.8/cu128） | `install`（同一版本锁） | 是否装 torch |

**兼容性硬要求**（不做就会"两边各崩一次"）：

1. `provision` 必须**幂等且可重跑**：检测到 torch/comfy-kitchen/custom_nodes 已存在就跳过（AutoDL 基础镜像已带 torch，重复装会撑爆 30GB）。
2. **CUDA/torch 同版本锁**：两侧都锁 `torch 2.8.0+cu128`（或构建时实测通过的组合）+ `comfy-kitchen 0.2.41`；`versions.json` 单份。普通镜像的宿主要求 nvidia driver ≥ 支持 cu128 的版本 + nvidia-container-toolkit。
3. **权重路径只走 `$SVS_DATA_DIR/models`** + `extra_model_paths.yaml`（两边同一份模板），绝不在代码里写死 `/root/autodl-tmp`。
4. **启动契约统一**：`runtime/supervise.mjs` 一个入口，`--profile autodl|docker` 只影响"起哪些端口/是否等数据盘挂载"。AutoDL 用 `setsid` 拉起它；Docker 直接 `exec` 它（PID 1，信号处理正确）。
5. **自检同一套**：`99-verify.sh` 在两种产物上都跑（节点矩阵 + 权重账本 + 端口健康），这样"普通镜像能用"不会变成一句口号。

**不做什么**（明确写下来，避免以后有人去试）：

- 不在 AutoDL 里跑 `docker build`（容器内不支持 Docker，要走裸金属）。
- 不追求"AutoDL 镜像导出成 OCI"或"OCI 导入 AutoDL"——官方都没有这条通道。
- 不为两种形态维护两套 ComfyUI 补丁/两套配置模板。

### 4.8 能力全覆盖：每个 capability 要什么（节点 / 权重 / 是否进镜像）

**口径**：插件声明 12 个 capability，实际有清单的数量**随插件版本变化**——**npm 1.19.0 = 10 个**（含 `video.upscale` / `video.regenerate`）；仓库 refine 分支 = **9 个**（两者并入 `video.refine`）。**镜像装的是 1.19.0，验收按 10/10**；refine 版本发布后切 9/9。其余（`video.text2video`/`audio.tts`）无内置清单，如实说明。

| capability | 内置清单数 | 关键节点（来源） | 权重 profile | 镜像内 |
|---|---|---|---|---|
| `image.text2image` | 8 | core：`UNETLoader`/`TextEncodeQwenImage21`(≥0.37)/FLUX 系 | `image-qwen`(17.29GB) / `image-flux`(74.39GB) | ✅ |
| `image.image2image` | 6 | core：`QwenImage21Cache`/`ReferenceLatent` | `image-qwen` | ✅ |
| `image.crop` | 1 | core：`ImageCrop` | 无 | ✅ |
| `image.from_video` | 1 | core：`LoadVideo`/`GetVideoComponents`/`SaveImage` | 无 | ✅ |
| `video.reference2video` | 31 | core（H3）+ 第三方：`MiniMaxH3MotionContext*`（链式）、`MiniMaxH3PDDAcc*`（PDD）、`SolAttnMiniMaxH3`（-sol）、`MinimaxH3LatentUpscaler3DRefineHandoff`（2K） | `video-h3`(71.29GB) + 可选 | ✅ |
| `video.image2video` | 24 | 同上；`MiniMaxH3AVLatentUpscaleBy` 是 **core ≥0.35** | 同上 | ✅ |
| `video.refine` | 8 | **core**（`ImageUpscaleWithModel`/`RelayVSR`/`SeedVR2`/`ImageCrop`/`LatentUpscaleModelLoader`）+ 第三方 **`ComfyUI-Open-H3-Regenerate`**（`OpenH3Regen*`）+ **`Comfyui_Minimax_h3_latent_Upscaler`** | `post`（realesrgan/relayvsr/seedvr2/open-h3/upscaler） | ✅（节点）+ ⬜（权重按需） |
| `video.interpolate` | 1 | **core ≥0.42.1**：`FrameInterpolationModelLoader` + `FrameInterpolate`（官方 PR #13258）+ `rife_v4.25` 权重 | `post`（rife） | ✅ |
| `audio.music` | 1 | **core**：`MiniMaxMusic3TextEncode`/`EmptyMiniMaxMusic3LatentAudio`/`VAEDecodeAudio`/`SaveAudioAdvanced` | `post`（music3） | ✅ |
| `video.text2video` | **0** | — | — | ❌ 无实现，不承诺 |
| `audio.tts` | **0** | — | — | ❌ 无实现（TTS 走外部/后续） |

**因此"全部能力"需要的第三方节点包 = 5 个**（其余全在 core）：

| # | 包 | 提供 | 必需性 | 许可 |
|---|---|---|---|---|
| 1 | `ComfyUI-H3-Motion-Context`（NikoDemon80） | `MiniMaxH3MotionContext{,LoadLatent,SaveLatent,Trim}` | 链式续接必需 | 待核实（发布前记入 catalog） |
| 2 | `Comfyui_Minimax_h3_latent_Upscaler`（LBH-123-AI） | `MinimaxH3LatentUpscaler3DRefineHandoff`（+ loader） | 生成内 2K 必需 | 待核实 |
| 3 | `ComfyUI-Open-H3-Regenerate`（rdh9616） | `OpenH3Regen*`、`OpenH3LoadRefinedLatent` | 重生成必需 | **Apache-2.0** ✓ |
| 4 | `ComfyUI-MiniMax-H3-PDD-Acc`（Jalen-Brunson） | `MiniMaxH3PDDAccApply/Scheduler` | PDD 加速必需 | 待核实 |
| 5 | `ComfyUI-SolAttn-Ampere`（cicalooo） | `SolAttnMiniMaxH3` | `-sol` 家族（非默认） | **Apache-2.0** ✓ |

> 体积影响：5 个包合计 **<200MB**（都是纯 Python），对 30GB 系统盘无压力。**默认全装**——这样用户切策略时不会"节点没装"；代价是 `-sol` 在 `cudaMallocAsync` + 2K 下有 abort 记录（`docs/minimax-h3-acceleration-lora.md:32`），所以 `-sol` 仍不设为默认档。
>
> ⚠️ **一个命名冲突要实测**：`MiniMaxH3AVLatentUpscaleBy` 在 **core ≥0.35** 已有，而 PDD-Acc 包里也带同名类（`docs/hires-two-pass-upscale.md:17` 说 core 内置；`docs/minimax-h3-acceleration-lora.md:546` 说该包也提供）。两者同时注册时 ComfyUI 会按加载顺序覆盖，构建后必须用 `object_info` 比对一次实现来源，必要时在 PDD 包里改类名或禁用其重载。

**权重口径**：节点全装 ≠ 权重要全下。"全部能力"的权重是 `full` profile（**39 文件 / 231.39GB**，含 FLUX；去掉 FLUX 为 **157.0GB**），仍是**按需下载**——数据盘 400–500GB 才能一次性放下全量。

### 4.9 节点自检：按「图里真实的 class_type」扫，不按 `requiresNodes`

**为什么不能只信 `requiresNodes`**：`03` §7.2.1 统计过，81 份清单里「图里用到但没声明」的类有 100+ 处，例如

| 节点族 | 图里用到 | `requiresNodes` 声明 | 后果 |
|---|---|---|---|
| `MiniMaxH3MotionContext*` | 34 | 17 | 17 份 ctx 清单缺包时**预检不报**，渲染才炸 |
| `SolAttnMiniMaxH3` | 7 | 1 | 6 份 `-sol` 缺包时列表里**不置灰** |
| `MiniMaxH3PDDAcc*` | 12 | 6 | 6 份漏报 |
| `BlockSparseAttention`（core） | 16 | 13 | 3 份漏报 |
| `MinimaxH3LatentUpscaler3DRefineHandoff` | 13 | 11 | 2 份漏报 |

`checkAvailability` 只遍历 `requiresNodes`（`lib/index.js:2211-2224`），数组为空直接判"可用" ⇒ **"预检没报缺节点" ≠ "装齐了"**。

**自检设计（构建期 + 每次启动都跑）**

1. 扫 `workflows/*.json` 的 `graph`，收集每个 capability 的 **全部 class_type**（当前共 **75 个唯一类**：core 58 + 第三方 17）。
2. 对每个类 `GET /object_info/<class>`（插件同款探针思路，`lib/index.js:2158-2185`）：非空对象 = 已注册；`{}` = 缺。
3. 输出矩阵：`capability × tier → OK / 缺哪些类`，写 `$DATA/capabilities.json`；`start.sh` 启动时打印摘要，缺项直接给"装哪个包"的提示。
4. **白名单**：`OpenH3SaveRefinedLatent`（28 份 balanced 清单里的旁路节点）**允许缺失**——runner 会自动摘除该节点并告警（`lib/index.js:3285-3295`），不能把它算成失败。
5. 同步修清单：把上表漏声明的类补进 `requiresNodes`（Phase 2 的 PR），让 `comfy_list_workflows` 的置灰也变准。

**落地文件**：`deploy/runtime/verify-capabilities.mjs`（已随 `40-runtime.sh` 装到 `/opt/dsh-svs/bin/`；构建期由 `99-verify.sh` 调、运行期可加 `--comfy` 再探、CI 也调）。验收标准 = **有清单的 capability 全绿**（1.19.0 为 10/10），无清单的显式标 `no-builtin`。

> **2026-11-16 活体探测结果**（96GB 卡）：**8/10 绿**；`video.reference2video` / `video.image2video` 只缺 `MinimaxH3LatentUpscaler3DRefineHandoff`（**仅 `-2k` 变体用**，上游节点包 HEAD 只提供 `MinimaxH3LatentUpscaler3D`）。默认三档不受影响（fast 已真机出片）。这是**已知缺口**，不阻塞 M1。

---

## 5. 权重子系统（本方案的核心）

### 5.1 设计原则

1. **清单是唯一真相**：权重需求不手写，全部从 `workflows/*.json` 的 `assets` 反推（`gen-weight-catalog` 在构建时生成）。
2. **文件名即键**：插件的 `DSH_SVS_*` 只能覆盖**文件名**、不能改目录（`03` §7.3），所以 catalog 以文件名为 key，目录由 catalog 决定。
3. **状态可审计**：每个文件有 size / sha256 / 来源 / 下载时间 / 最近使用时间；磁盘紧张时按账本淘汰。
4. **失败要显式**：缺权重 → 拒绝出片 + 给出「差哪些、多大、点哪里下」，绝不静默换实现或跑到一半报 ComfyUI 的模糊错误。
5. **不替用户做 license 决定**：不可再分发的权重，首次下载前要用户勾选同意。

### 5.2 账本：`catalog.json` / `profiles.json` / `state.json`

`catalog.json`（构建时生成，随镜像走，可热更新到数据盘）：

```jsonc
{
  "version": 1,
  "generatedFrom": "workflows/*.json @ 1.19.0",
  "files": {
    "minimax_h3_ref2va_pruned_int8_convrot.safetensors": {
      "dir": "diffusion_models",
      "bytes": 20964000000,                      // 精确值构建时从上游 API/本地文件取
      "sha256": "9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779",
      //  ↑ 构建时从 HF LFS 元数据取（API 的 lfs.sha256），用于"任何来源都必须能校验"
      "license": { "id": "minimax-h3-community-1.0", "acceptRequired": true,
                   "notice": "NOTICE-minimax-h3.txt" },
      "sources": [
        { "kind": "autodl-pub", "file": "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "priority": 10 },
        { "kind": "modelscope", "repo": "Comfy-Org/MiniMax-H3",
          "path": "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
          "url": "https://www.modelscope.cn/api/v1/models/Comfy-Org/MiniMax-H3/repo?Revision=master&FilePath=diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
          "priority": 40 },
        { "kind": "hf-mirror",  "url": "https://hf-mirror.com/Comfy-Org/MiniMax-H3/resolve/main/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors", "priority": 50 }
      ],
      "usedBy": [
        { "workflow": "minimax-h3-ref2v-fast", "capability": "video.reference2video", "tier": "fast" },
        { "workflow": "minimax-h3-ref2v-balanced", "capability": "video.reference2video", "tier": "balanced" }
      ]
    }
  }
}
```

`profiles.json`（人写的策略层）：

```jsonc
{
  "image-qwen":  { "label": "图片 · Qwen-Image 2.1", "include": ["family:qwen-image-21-t2i","family:qwen-image-21-i2i"] },
  "video-h3":    { "label": "视频 · H3 三档（ref2v + i2v）", "include": ["family:minimax-h3-ref2v","family:minimax-h3-i2v"] },
  "default":     { "label": "默认（图片 + 视频）", "include": ["profile:image-qwen","profile:video-h3"] },
  "post":        { "label": "+ 后处理（超分/补帧/音乐）", "include": ["profile:default","family:video-upscale","family:video-interpolate","workflow:minimax-music3"] },
  "image-flux":  { "label": "FLUX（代码默认，+74.4GB）", "include": ["family:flux-text2image","family:flux2-img2img"] },
  "full":        { "label": "全量（231.39GB）", "include": ["*"] }
}
```

`state.json`（数据盘，运行期写）：

```jsonc
{
  "files": { "<file>": { "status": "ready|partial|missing", "bytes": 0, "sha256": "…",
                         "downloadedAt": "…", "lastUsedAt": "…", "pinned": false, "profile": "default" } },
  "activeProfile": "default",
  "lastGc": { "at": "…", "freedBytes": 0, "evicted": ["…"] }
}
```

**体积（`03` §5.2，十进制 GB）**

| profile | 文件数 | 体积 | 数据盘建议 |
|---|---|---|---|
| `image-qwen` | 3 | 17.29 | 50GB 够起步 |
| `video-h3` | 9 | 71.29 | 150GB |
| **`default`（Qwen + H3）** | **12** | **88.58** | **200GB** |
| `post`（+ 像素超分/补帧/音乐） | 12 + 后处理件 | ≈102 | 200GB |
| 代码默认（FLUX + H3） | 14 | 145.68 | 250GB |
| `full` | 39 | 231.39 | 400–500GB |

### 5.3 解析：从「用户选了什么」到「要下哪些文件」

```text
配置(~/.dsh/dsh-short-video-studio.json: preferred/tiers/pins/strategies)
  + 用户清单目录(~/.dsh/dsh-short-video-studio/workflows/*.json)
        │
        ▼  loader（复用 lib/index.js 的注册表逻辑；或等价的纯 JSON 复算）
   每个 capability × tier 实际选中的 manifest 集合 S
        │
        ▼  union(manifest.assets[*].resolvedFileName)  ← env > assetOverrides > default（lib/manifest.js:516）
   需要集合 R（文件名集合）
        │
        ├─ 与 state.json 比对 → 缺集 D（missing/partial）
        └─ 计算 needsBytes = Σ catalog[D].bytes，freeBytes = statfs(数据盘)
```

**只算「该档实际会加载的文件」**：`03` §3.3 指出有 4 个「声明了但图里没用到」的死槽（例如 quality 清单里的 fast LoRA）。catalog 生成时按「清单 → 图中真实引用的 `$assets.<key>`」过滤，避免白下 2–4GB。

**触发时机**

| 时机 | 行为 | 用户可见 |
|---|---|---|
| 首次开机 | `bootstrap` 引导页 → 用户选 profile → `sync` | 进度条（总/单文件/速度/剩时） |
| 设置页改「家族/档位/策略」 | 配置文件 mtime 变化 → `weightsd` 重算 → 差异 `sync`（后台） | 顶部「正在准备新权重 3/5 · 12%」 |
| 导入自定义 workflow JSON | 同上（多一个「未知文件」告警） | 同上 |
| 每次渲视频前 | 插件侧 **pre-execute 检查**（可选，见 §5.7） | 缺则 deny 并给下载入口，不占着卡空跑 |
| 磁盘水位下降 | `gc`（见 §5.5） | 静默 + 日志 |

### 5.4 下载器

```text
同时下载的文件数 ≤3；单文件连接数 ≤8
for file in D:
    若 license.acceptRequired 且用户未接受 → 抛 LICENSE_GATE（引导页弹窗）
    for src in sources.sorted(priority):
        ├─ autodl-pub / art-public 命中 →
        │     校验 size + sha256；通过则 cp 到 models/<dir>/（或 ln -s，视 §6.2 吞吐实测）
        └─ hf-mirror →
             curl -L -C - --retry 5 --retry-delay 5 --max-time 600 \
                  -o downloads/<file>.part <url>
             每 120s 字节数没增长 → 判定 stalled → 杀掉重连（最多 5 次，退避）
             遇 429 → 指数退避 + 降并发，再试同一源
    每个源都失败 → 记 lastError，继续下一个文件（不阻塞整批）
    校验 size + sha256 → mv（同卷 rename）到 models/<dir>/<file> → 写 state
结束后：GET /object_info 刷新一次（见 §5.6）
```

**选源优先级**

> **分发政策（已定）**：镜像零权重；**我们不自建分发渠道**（不建 OSS 桶、不往 Art 公共模型库上传、不做镜像仓库）。
> 权重只从**平台公共资源**取，没命中就用 **hf-mirror.com**。`catalog.sources` 里**不出现任何我们控制的存储**。

| 优先级 | 通道 | 何时用 | 校验 |
|---|---|---|---|
| 5 | **`/.autodl` = `/.autodl-model/data`（平台模型库，Pro/应用实例）** | **2026-11-16 实测：14TB，读 319MB/s；默认清单 + i2v-fast LoRA 共 13/13 命中 ⇒ 0 下载**（`06` §15）。库内有仓库结构与 md5 分桶两种路径 | `link-from-library.py` 启动时软链；不占空间、不淘汰；普通实例无此挂载则回落 ModelScope |
| 10 | `/root/autodl-pub`（平台公共数据） | 首启扫一次（深度 ≤3、超时 20s），**文件名命中**才用。**实测只有 CV/NLP 数据集，AI 权重 0 命中**（`06` §5.1） | sha256 必须等于 catalog；不符跳过并告警 |
| 20 | Art 公共模型库 `/.autodl/...` | **实测普通容器实例根本没有这个挂载**（`/.autodl` 不存在，`06` §5.2）⇒ **关闭**，仅当用户手工填了路径才尝试 | 身份键 md5 + size + 路径存在 |
| 40 | **ModelScope（默认主通道）** | **12/12 覆盖、sha256 与 HF 一致**；0.5 核下 4 并发实测 **9.4–11.4 MiB/s**（`06` §6） | 认 Range；`Revision=master`；并发 4–8 |
| 50 | hf-mirror.com | 仅在 ModelScope 缺文件时尝试。**实测 0.24–0.56 MiB/s（基本不可用）** | 会 429；`curl -L -C -` 可续传但意义有限 |
| 80 | `source /etc/network_turbo` + 直连 HF | 两条都不可用时。**实测 0.77 MB/s**（走 `10.37.1.23:12798` 代理） | 只代理 github/hf 域名，不承诺稳定 |
| 90 | 用户自己用网盘 / AutoPanel / `cg` | 全都不通（人工兜底）；`cg` CLI 实测可用但库里没有我们的文件 | 用户行为，不是我们的渠道 |

**hf-mirror 的实测要点（写进下载器注释）**

- `https://hf-mirror.com/<repo>/resolve/main/<path>` 会 302 到 xet CAS，**实测支持 Range**（`curl -L -C -` 可续传；`206 Partial Content`）。
- 但 **`hf` CLI 的 Xet 通道不能续传**（中断后 `.incomplete` 为 0 字节）⇒ 下载器**按文件走 curl/aria2，不用 `hf` CLI**。
- **会限流**：连续请求实测返回 **429**（`content-length: 317` 的短包）⇒ 必须指数退避（1s→2s→4s…上限 60s）+ 降并发（单文件 ≤8 连接、同时 ≤3 个文件）。
- `HF_HUB_ENABLE_HF_TRANSFER` 已废弃（改 `HF_XET_HIGH_PERFORMANCE`），但既然不用 `hf` CLI，这条只作备注。

**ModelScope 的实测要点**

- URL 形态：`https://www.modelscope.cn/api/v1/models/<repo>/repo?Revision=master&FilePath=<path>`；`Revision` 必须写 **`master`**（写 `main` 会 404）。
- 302 到 `cdn-lfs-cn-1.modelscope.cn` 的签名地址，**实测支持 Range**（`206`、`accept-ranges: bytes`）⇒ 同样用 `curl -L -C -` 续传。
- **sha256 与 HF 逐字节一致**（抽查 `minimax_h3_audio_vae_fp32` = `8e505d95…`，两站相同）⇒ catalog 里**只存一份 sha256**，两个源共用。
- 文件列表 API：`/api/v1/models/<repo>/repo/files?Revision=master&Root=<dir>`（**只返回单层**，要递归逐层走；返回 `Sha256` + `Size`，可直接用来建账）。
- 不需登录即可下载公共仓库；大文件仍是普通 HTTP（无秒传），所以**并发/续传策略与 hf-mirror 同一套**。

### 5.5 磁盘自治理（不足就淘汰旧权重）

**水位线**（`weightsd` 默认值，可配）：

| 量 | 值 | 含义 |
|---|---|---|
| `RESERVE` | 30GB | 永远留给「输出视频 + 画布媒体 + 临时文件」 |
| `LOW_WATER` | 40GB | 低于此值触发一次 `gc` |
| `EVICT_ORDER` | 非当前 profile → 非 pinned → `lastUsedAt` 最旧 → 同 age 下**大小降序**（先删大的） | 尽快腾出空间 |

**算法**

```text
need = Σ(D) + RESERVE
free = statfs(dataDisk).free
if free >= need: download
else:
  evictable = state.files where status==ready
              and not in R                 (不是当前清单需要的)
              and not pinned               (用户 pin 的)
              and not downloading
  sort evictable by (lastUsedAt asc, bytes desc)
  for f in evictable:
      unlink(f); state[f].status = "missing"; freed += f.bytes
      if free + freed >= need: break
  if free + freed < need:
      → 拒绝下载，返回结构化错误：
        { code: "DISK_FULL", needBytes, freeBytes, shortfallBytes,
          actions: ["改选更小的 profile", "把数据盘扩容到 X GB", "清理 workspace/output"] }
```

**保护规则**

- **当前 profile 的文件永不淘汰**（否则下一次出片又要下）。
- 正在被 ComfyUI 加载/正在下载的文件不删（Linux `unlink` 天生安全，但会让「缓存命中」失效，没必要）。
- **输出目录也吃数据盘**：`workspace/` 与 `ComfyUI/output` 都指向数据盘，必须有「成片配额」——建议 `weightsd` 顺带做 `workspace` 的容量统计与提示（不自动删用户作品，只告警 + 给清理命令）。

**触发点**：每次 `sync` 前、每次下载完成前（预留空间）、每天一次定时（`start.sh` 拉起后起一个 24h 循环）。

### 5.6 与 ComfyUI 的联动

| 问题 | 事实 | 方案 |
|---|---|---|
| 下载完要重启吗？ | **不需要**。权重是运行时按需 `load`；ComfyUI 的目录列表缓存会在目录 mtime 变化后失效 | 下载完做一次 `GET /object_info` 刷新即可（多数情况下什么都不用做） |
| 已加载的模型会不会因为文件被删而崩？ | 不会：模型已读进内存/显存；Linux 允许 unlink 已打开文件 | 淘汰随时安全；只是**下次**要重下 |
| 换 base 的代价 | 21GB 重载；实测「i2v 首次比后续多 10–20s」（`03` §6.1） | 流程侧建议**按 base 分组跑镜**（ref2v 一组、i2v 一组），一组内省 10–20s/镜 |
| 新装 custom_node | 节点只在 **ComfyUI 启动时**注册 | 唯一需要重启的场景：由 `weightsd` 装完可选节点后调用 `restart-comfy`（`start.sh --restart comfyui`） |
| 模型下拉没刷新 | 极少数版本缓存较顽固 | 兜底：`POST /weights/refresh-comfy` → 重启 ComfyUI（幂等脚本，3 秒） |

**存在性检查**（比 `fs.existsSync` 更可靠）：读 `GET /object_info/<Loader>` 的 `input.required.<slot>[0]` 下拉列表，看目标文件名是否在内。这与插件自己的 `probeNodeClass`（`lib/index.js:2158-2185`）同一套思路，能顺带发现「节点没装」和「文件放错目录」。

### 5.7 与插件的集成（最小改动）

- **Phase 1（不改插件）**：`weightsd` 独立运行；引导页/设置页给下载入口；插件完全不知道 weightsd 存在。**M1–M3 只做这个**。
- **Phase 2（可选，推荐）**：插件新增一个 pre-execute 门（与既有 config/approval 门同构）：
  - 配置 `DSH_SVS_WEIGHTS_URL=http://127.0.0.1:3090`；
  - 渲 `video.*` / `image.*` 前 `GET /weights/require?files=...`；
  - 缺 → `deny` 并返回「缺 2 个文件 / 44GB，已在后台下载，进度见 /weights」；
  - 渲成功后 `POST /weights/touch`（更新 `lastUsedAt`，供 LRU）。
  这条门能让「用户切了家族直接出片」从「跑一半 ComfyUI 报错」变成「一句话说清要等多久」。

### 5.8 用户视角的「切换工作清单」时序

```text
用户：设置页 → ComfyUI → 视频 → 策略「PDD 加速」→ 保存
  ① 插件把 tiers 写进 ~/.dsh/dsh-short-video-studio.json
  ② weightsd 检测到 mtime 变化（1s 轮询）
  ③ 重算 R：新增 pdd_acc 相关文件（体积以 catalog 为准），少了不再被引用的 8 步 LoRA
  ④ 磁盘检查：free 充足 → 后台下载；不足 → 先 gc 淘汰上月用的 FLUX（74GB）
  ⑤ 顶部横幅：「准备 PDD 权重 1/2 · 1.2GB/2.4GB · 8MB/s · 剩 3 分钟」
  ⑥ 完成 → 横幅消失 → 用户直接点「生成」，一次成功
```


### 5.9 Art 公共模型库现状（2026-11-13 匿名 API 实测）

> 底稿：[`research/autodl/02-art-marketplace.md`](research/autodl/02-art-marketplace.md) §16。
>
> **2026-11-16 实地复核（`06` §5.2）**：普通容器实例里 **`/.autodl` 根本不存在**（Art 的挂载只给「应用实例」）⇒ 这一级对我们是**关闭**状态；`/root/autodl-pub` 也实测只有数据集。

| 指标 | 实测值 |
|---|---|
| 条目 / 文件 / 总容量 | **2,971 条 / 13,666 个文件 / 28.52 TB**（唯一 md5 **8,289** —— 约 39% 是重复） |
| 空壳条目 | **81 条**（有 README、`file_list` 为空） |
| 我们默认清单的命中 | **0 / 12**：H3 全库**一个文件都没有**（`ref2va` / `fl2va` / `convrot` 在 13,666 个文件名里 0 命中）；`qwen_image_2.1_int8_convrot`、`qwen3vl_8b_int8_convrot` 也 0 命中 |
| 唯一「相关」条目 | `MiniMax-H3-Image`（`cc_ckd`，2026-11-11）**README 里声称**有 `qwen3vl_32b_minimax_h3_nvfp4_awq`（含 size + sha256），但 `file_list` 是 `[]` |
| 图像侧可用性 | 旧 Qwen-Image（`qwen_image_bf16` 38GB / `fp8_e4m3fn_scaled` 19GB）、Wan 395 文件、Hunyuan 53、LTX 51 —— **但不是我们 Qwen-Image 2.1 的 int8 版本** |

**取用规则（可直接实现）**

- 路径 = `/.autodl/{md5[0:2]}/{md5[2:4]}/{md5[4:6]}/{md5}`（32 位小写 hex），**由 md5 唯一决定** ⇒ 匿名就能探测，不需要登录、也不需要条目 id。
- 但文件列表 API 要**先有 md5**：我们手上只有 HF 的 sha256，**没有 md5** ⇒ 第一版做不到「按 md5 探测」（除非在构建机或首次下载后补算 md5 写回 catalog）。所以 Art 这一级**默认关闭**，只在用户手填路径时启用。
- 元数据可信度差：`source_addr` 只有 41% 非空、readme 97% 但仅 2 条含 sha256、43 条提 license；**平台没有校验入口**。同名不同内容极普遍（826 个文件名有多种 md5；`flux1-fill-dev` 3 种 md5 全是 22.17GB、`wan2.1_i2v_480p_14B_bf16` 2 种 md5 全是 30.54GB）⇒ **只比名字/大小都不够，必须 md5**。
- 需登录的接口：`before_download`、`public_file/list`（才有 `instance_path`/`reference_count`）、`capacity` ——我们的 `weightsd` **不依赖它们**。

**结论**：Art 公共模型库**不能作为默认来源**（我们这批没有）；保留为「用户手填路径」的机会性通道，并在 README 写明「若自行使用公共库条目，请自担同名不同物风险」。**真正可用的梯队是：`/root/autodl-pub`（待首启探测）→ ModelScope → hf-mirror。**


---

## 6. 权重怎么最快拿到、最快加载

### 6.1 通道对比（`04` §2 的结论版）

| 通道 | 典型速度 | 是否我们的渠道 | 用在哪 |
|---|---|---|---|
| **`/.autodl-model/data`（Pro 模型库）** | **319 MB/s 实测**；14TB，8.4T 已用 | ❌ 平台 | **第一优先**：H3 核心 5 件零下载（`ln -s`） |
| **`/root/autodl-pub`**（平台公共数据） | fuse 网络盘；**实测只有数据集** | ❌ 平台 | 机会性探测（AI 权重 0 命中） |
| **Art 公共模型库 `/.autodl/`** | 普通实例**未挂载**（实测不存在） | ❌ 他人上传 | 关闭（仅用户手填路径） |
| **hf-mirror.com** | **0.24–0.56 MiB/s（本机实测，基本不可用）** | ❌ 第三方镜像 | 最后尝试（会 429） |
| `source /etc/network_turbo` + 直连 HF | **0.77 MB/s（实测）** | ❌ 平台 | 兜底（仅 github/hf 域名） |
| **ModelScope** | **9.4–11.4 MiB/s（0.5 核 4 并发实测）**；开卡后待测（预计更高） | ❌ 模型官方中国镜像 | **默认主下载通道**（认 Range；`Revision=master`） |
| 网盘 / AutoPanel | 5–20MB/s（官方） | ❌ 用户自己 | 用户人工兜底 |
| `/root/autodl-fs`（20GB 免费，网络盘） | 「IO 一般」 | ❌ 用户空间 | 用户**自己**跨实例缓存小件（CLIP/VAE/LoRA），不做 models 目录 |
| 直连 huggingface.co | **不通**（25s 超时 0 字节） | — | 别指望 |

> **为什么 ModelScope 是主通道**：托管同一批文件（三个仓库都在）、sha256 与 HF 一致；**2026-11-16 在宁夏无卡实例实测 9.4–11.4 MiB/s（4 并发）**，而 hf-mirror 只有 0.24–0.56 MiB/s。它**不是我们的分发渠道**（官方镜像），符合"不做渠道"的约束。

**首启时间预算**（按实测；0.5 核无卡模式 / 开卡待测）

| profile | 体积 | **ModelScope 无卡实测 10MiB/s** | ModelScope 开卡（预计 30–80MB/s） | hf-mirror（实测 0.5MiB/s） |
|---|---|---|---|---|
| `image-qwen` | 17.29GB | **≈28 min** | ≈4–10 min | ≈9 h（不可用） |
| **`default`** | **88.58GB** | **≈2.4 h** | **≈20–50 min** | ≈46 h（不可用） |
| `full` | 231.39GB | ≈6.3 h | ≈50 min–2 h | ≈5 天（不可用） |

> **结论（重要）**：① **不要在无卡模式下载大权重**——0.5 核下 TLS 是瓶颈；② 开卡后（8 核/GPU）必须复测，按 CPU 瓶颈推算可到 30–80MB/s；③ **hf-mirror 在本实例基本不可用**，别再把它当兜底写进承诺。

**Pro/应用场景（有 `/.autodl`）**：**13/13 全部零下载**（H3 核心 63.45GB + Qwen 2.1 17.29GB + 5 个 LoRA 9.8GB），首启只需 `start.sh` 的一次软链（秒级）。普通实例没有这个挂载，仍按 ModelScope 下载（`image-qwen` ≈28min / `default` ≈2.4h，0.5 核）。

### 6.2 「快」的四层手段（按收益排序）

1. **命中平台公共资源就是 0 下载**（§6.1 第一优先级）：能省掉 2.6–4.9 小时。但 `autodl-pub` 里有什么**不由我们控制**，所以它是"抽奖"，不能写进交付承诺——首启只做探测与上报。
2. **把 hf-mirror 的工程做到位**：多文件并发（≤3）+ 单文件 ≤8 连接 + `curl -L -C -` 断点续传（已实测 206）+ 429 指数退避 + stall 看门狗 + 完成后 sha256 校验；**不用 `hf` CLI**（Xet 通道断点归零）。
3. **公共模型库软链（零下载）**：`ln -s /.autodl/<hash>` 即用——但那是**别人上传**的文件，必须 sha256 匹配；且**必须先实测挂载吞吐**（`04` §3：网络盘随机读会放大延迟）：
   ```bash
   mount | grep -i autodl                 # 看 /.autodl 是不是 fuse/网络挂载
   dd if=/.autodl/<hash> of=/dev/null bs=8M count=256 iflag=direct   # 顺序读
   dd if=/.autodl/<hash> of=/dev/null bs=4k count=100000 iflag=direct # 随机读（更接近 mmap 换页）
   ```
   判定：顺序读 ≥1GB/s → 直接软链；<200MB/s → **`cp` 到数据盘再用**（一次性成本换稳定出片）。
4. **落盘后加载 ≈1–2GB/s**（21GB 换 base 实测 10–20s），所以「下到本地盘」永远比「每次远程读」强。
5. **不重复加载**：ComfyUI 的模型缓存按**对象身份**命中（`04` §4.1，源码核实），同一 base 连续出片是 0 加载成本。⇒ 流程建议「按 base 分组出镜」（§5.6）。

### 6.3 首启体验（渐进式，不让用户干等）

```text
开机 → bash /root/start.sh（30s：起 ComfyUI + DSH + weightsd + edge）
     → 打开 6008 → 引导页先做「资源探测」（10–30s）
        - 扫 /.autodl-model/data（Pro）：H3 核心命中即软链（0 下载，省 63.45GB）
        - 扫 /root/autodl-pub（深度≤3）：命中多少（实测无 AI 权重）
        - 读 state.json：本地已有多少
     → 第一步（必选，阻塞出图）：image-qwen 17.29GB
        ModelScope（实测 10–16MiB/s）→ ≈18–28 min（0.5 核）；开卡后 5–10 min
        完成后立刻能用：角色卡 / 场景卡 / 分镜图（流程 STEP 1–5 只需图片）
     → 第二步（后台，不阻塞）：video-h3
        Pro：H3 核心 5 件软链 /.autodl-model（0 下载）+ 仅下 4 个 LoRA（7.84GB）
        普通：全量 71.29GB 从 ModelScope 下（≈1.2–2h 无卡 / 开卡 20–40min），与写剧本并行
     → 首次点「生成视频」时：
        就绪 → 直接跑；没就绪 → deny + 「还差 43GB / 约 2 小时（后台下载中 62%）」
     → 全部就绪后自动 prewarm（只预热当前 base 的 UNet，≈21GB，见下）→ 进 Studio
```

> **这不是妥协，而是和流程对齐**：`story-short-generator` 的 STEP 1–5（简报 → 大纲 → 角色卡 → 场景卡 → 镜头表 → 分镜）**只出图片**，视频要到 STEP 6 才第一次跑。也就是说视频权重的 2.5–5 小时下载窗口，天然被"人写剧本、Agent 生成卡片"这段时间覆盖掉了。产品上要做的是**把这个并行讲清楚**，而不是假装能秒开。

**预热（page cache）的现实边界**：单卡实例内存通常 **32GB/GPU**（`01` §6.1），而 UNet 20.97GB + CLIP 15.69GB = 36.66GB **装不下**。所以：

| 预热对象 | 大小 | 建议 |
|---|---|---|
| 当前 profile 的 UNet（ref2va 或 fl2va） | 20.97GB | ✅ 预热（`posix_fadvise(WILLNEED)`，最省内存语义） |
| CLIP | 15.69GB | ❌ 不预热（会和 UNet 抢 page cache） |
| VAE / LoRA（合计 <8GB） | <8GB | ✅ 顺手预热 |

```bash
# 预热实现（无第三方依赖）
python3 - <<'PY'
import os
paths = ["/root/autodl-tmp/dsh-svs/models/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors"]
for p in paths:
    fd = os.open(p, os.O_RDONLY)
    os.posix_fadvise(fd, 0, os.fstat(fd).st_size, os.POSIX_FADV_WILLNEED)
    os.close(fd)
PY
```

**ComfyUI 启动参数**（构建时固化在 `start.sh`）：

| 参数 | 用不用 | 理由 |
|---|---|---|
| `--models-directory /root/autodl-tmp/dsh-svs/models` | ✅ | 权重整体落数据盘（`cli_args.py:264`） |
| `--highvram` | ❌ | 2K 场景会 OOM（`04` §4.2）；默认动态 vram 更稳 |
| `--cache-none` | ❌ | 官方语义是「每次跑都重跑每个节点」，生产禁用 |
| `--fast-disk` | ⚠️ A/B | 对本地 NVMe 可能更快；**网络盘上绝对不开** |
| `--reserve-vram 1` | 视卡型 | 小卡（24GB）留余量给 VAE 解码 |

**无卡模式下载**：0.1 元/小时确实便宜，但 2GB 内存下 aria2 与 hash 校验都慢，且**关机再开 GPU 可能被抢走**（`01` §6.3）。方案：**默认不用**；只对「已确认本机 GPU 空闲/包月实例」开放 `--no-gpu-download` 选项，并在 UI 明确风险。

### 6.4 出片期的加载节奏（给用户的可预期性）

| 场景 | 加载成本 | 说明 |
|---|---|---|
| 同 base 连续出镜（如全 ref2v） | ≈0 | 模型缓存命中 |
| 第一次跑某个 base | 10–20s | 21GB 冷读（数据盘本地） |
| ref2v ↔ i2v 交替 | 每次 10–20s | 两个 base 不能共存（VRAM 不够时） |
| 冷机第一镜 | + prewarm 时间（或无 prewarm 时的一次冷读） | 引导页提示「预热中」 |

---

## 7. 运行编排（没有开机自启怎么办）

### 7.1 `start.sh`（幂等 + 自检）

```bash
#!/usr/bin/env bash
# /root/start.sh —— 开机后执行一次。幂等：重复执行不会起第二份。
set -u
BASE=/root/autodl-tmp/dsh-svs
mkdir -p "$BASE"/{logs,downloads,models,workspace}

ensure_home() {   # 首启：把镜像里的 .dsh 模板 seed 到数据盘，并软链
  [ -d "$BASE/home/.dsh" ] || cp -a /opt/dsh-svs/home.default/.dsh "$BASE/home/.dsh"
  ln -sfn "$BASE/home/.dsh" /root/.dsh
}

start() {  # start <name> <pgrep-pat> <cmd...>
  local name=$1 pat=$2; shift 2
  pgrep -f "$pat" >/dev/null 2>&1 && { echo "[skip] $name"; return 0; }
  nohup setsid "$@" >>"$BASE/logs/$name.log" 2>&1 &
  echo "[ok] $name pid=$!"
}

ensure_home
start comfyui "ComfyUI/main.py" /root/miniconda3/bin/python /root/ComfyUI/main.py \
      --listen 127.0.0.1 --port 8188 \
      --models-directory "$BASE/models" \
      --output-directory "$BASE/workspace/comfy-output"
start dsh     "dsh/lib/bin.js web .*--port 6008" /opt/dsh/node/bin/node /opt/dsh/dsh/lib/bin.js web --port 6008 --no-open
start weightsd "dsh-svs/weightsd" /opt/dsh/node/bin/node /opt/dsh-svs/weightsd.mjs
start edge     "dsh-svs/edge"     /opt/dsh/node/bin/node /opt/dsh-svs/edge.mjs --port 6006

# 自检（Art 审核与用户排障都靠它）
sleep 5
printf "%-46s %s\n" "comfyui 8188" "$(curl -fsS -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8188/system_stats || echo FAIL)"
printf "%-46s %s\n" "weightsd 3090" "$(curl -fsS -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3090/health || echo FAIL)"
# 6006 / 6008 未带 token 时返回 401 即为「服务在听」；带 token 的 URL 从日志里取
for u in http://127.0.0.1:6006/ http://127.0.0.1:6008/ ; do
  printf '%-46s %s\n' "$u" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$u" || echo FAIL)"
done
grep -m1 "dsh web:" "$BASE/logs/dsh.log" || true   # 这条带 token 的 URL 就是入口
echo "➜ 6008 = DSH：把 DSH 日志里带 ?token= 的 URL 换成控制台的 6008 地址打开"
echo "➜ 6006 = ComfyUI/权重控制台：打开 <6006 地址>/?t=$(cat "$BASE/edge.token")"
echo "  （地址在控制台「自定义服务」里复制；也可 ssh -CNg -L 6006:127.0.0.1:6006 -L 6008:127.0.0.1:6008 ...）"
```

### 7.2 开机自启：`/etc/autodl.sh` 官方钩子（实测发现，待重启验证）

**2026-11-16 探针发现**：平台自带 `/init/bin/customer.cmd.sh`，内容是

```bash
#!/bin/bash
echo "### /etc/autodl.sh run log file ###" > /tmp/autodl.sh.log
bash /etc/autodl.sh >> /tmp/autodl.sh.log 2>&1
if [ -e "/init/boot/common.sh" ]; then source /init/boot/common.sh; fi
```

`/etc/autodl.sh` **默认不存在**（所以没人用），但**我们手动创建后调用 customer.cmd.sh 能执行**（marker 落盘，`06` §5）。⇒ 这就是官方预留的"开机执行脚本"位置。

| 方案 | 做法 | 状态 |
|---|---|---|
| ~~候选~~（**已验证不成立**） | 镜像里放 `/etc/autodl.sh` | ❌ **2026-11-16 实测：关机→开卡→开机后 marker 未新增 ⇒ 开机不会执行** |
| **主路径** | `/root/.bashrc` 幂等守卫（`pgrep -f dsh-svs/edge` 不存在则 `setsid /opt/dsh-svs/bin/svs-start`） | ✅ 已实现（开任意终端/SSH 即拉起；不改平台文件） |
| 兜底 1 | README/JupyterLab 首页写「先跑 `bash /root/start.sh`」；`status.sh` 看健康 | ✅ 必做（不依赖任何钩子） |

| 不采用 | 改 `/init/jupyter/jupyter_config.py` 加 server extension | ❌ 改平台文件、升级镜像会被覆盖，收益不如 `/etc/autodl.sh` |
| 仅 Pro/弹性部署 | `start_command` / `cmd` 真自启 | ❌ 本期不定（Pro 无数据盘，见 §11） |

> 注意：`/root/.bashrc` 第 101 行是平台注入的 `source /etc/autodl-motd`，说明平台会维护 `.bashrc`；我们的守卫**只追加在末尾**，不覆盖平台片段。

### 7.3 端口矩阵与边缘层（两个映射口都给出去）

**事实约束**：实例无独立公网 IP，**只有 6006 / 6008 两个端口被映射**（`01` §4.1）；实名认证即可用（企业认证是"开其它端口"才要）；映射地址随实例、**未承诺固定**。

| 容器内监听 | 公网映射 | 承载 | 鉴权 | WebSocket | 说明 |
|---|---|---|---|---|---|
| **6006** | ✅ | `edge` 边缘层 → ComfyUI(8188) + weightsd(3090) | **token**（`?t=…` → cookie；也接受 `Authorization: Bearer`） | ✅ `/ws` 透传 | 用户可直接用 ComfyUI 原生 UI；`/weights/` 是引导页与下载进度 |
| **6008** | ✅ | DSH Web（`dsh web --port 6008`） | **DSH 自带**：启动时打印 `?<token>=…` 的 URL，首次访问换 cookie | ✅ DSH 自有通道 | 启动日志里那条带 token 的 URL 就是入口 |
| 8188 | ❌ | ComfyUI（回环） | — | — | 插件 `baseUrl` 指向它（服务端直连，不过公网） |
| 3080 | ❌ | 不用（若改走反代则 DSH 听回环 3080） | — | — | 保留为备用拓扑 |
| 3090 | ❌ | weightsd | — | — | 只给 DSH 服务端 / `edge` / CLI 调 |

**为什么 DSH 能直接对外、ComfyUI 不能**（源码核实）：

- DSH Web 有内置鉴权：`dsh-client-connection` 的 `authenticatedUrl()` 把 `launchToken` 作为 query 参数拼进 URL（`url.searchParams.set(TOKEN_QUERY, this.launchToken)`），首次访问换取 cookie，之后请求校验 cookie，否则返回 401；`dsh web` 启动时会打印这条带 token 的 URL。所以 **6008 直连是安全的**（token 即口令，重启即换）。
- ComfyUI **没有任何鉴权**（社区通用做法是在前面挂 nginx basic auth）。所以 6006 必须经过 `edge`：
  - 校验 `?t=<token>` 或 `Authorization: Bearer <token>`（token 由 `start.sh` 生成，写 `$DATA/edge.token`，权限 600）；
  - 通过后 `Set-Cookie`（HttpOnly）→ 302 到干净路径，之后的静态资源/API/WS 都凭 cookie；
  - `/weights/*` 走同一鉴权后反代到 3090。
- token 泄漏的最小暴露面：ComfyUI 只能跑图（消耗 GPU），不碰用户文件；**真丢了就重启 `edge` 换 token**（`start.sh --rotate-token`）。

**拓扑选择**（都已验证可行，默认 A）：

| 方案 | 6006 | 6008 | 适用 |
|---|---|---|---|
| **A（默认）** | ComfyUI + 权重控制台（edge 鉴权） | DSH Web | 满足"两个端口都暴露"，最少组件 |
| B | 留空 | 单一网关：`/` → DSH、`/comfy/*` → ComfyUI、`/weights/*` → weightsd | 只想开一个口时；代价是 ComfyUI UI 在子路径下会碎（API 仍可用） |
| C | ComfyUI 直连（不鉴权） | DSH Web | 只在"完全自用、URL 不外泄"时；不推荐 |

**对外拓扑（最终）**：ComfyUI 只听 `127.0.0.1:8188`、DSH 只听 `127.0.0.1:8080`；**一个 Node 网关** `gateway.mjs` 同时监听 `0.0.0.0:6006`（DSH，代做 token/cookie、剥 Origin、WS 每次换凭证）与 `0.0.0.0:6008`（ComfyUI 透传）。DSH 保持官方原样，所有适配都在网关里。

**端口稳定性与外部地址形态**：6006/6008 的**地址**随实例、未承诺跨开关机不变 ⇒ 不要写进配置/前端；每次从控制台「自定义服务」复制，或走 SSH 隧道。实测（2026-11-16）：

- **6006 = `https://u<sn>-<uuid>.westd.seetacloud.com:8443/`**（`?t=<edge.token>` → cookie）
- **6008 = `https://uu<sn>-<uuid>.westd.seetacloud.com:8443/`**（**双 u 主机名**；`?token=<launch token>` → cookie）
- 两者**外部端口都是 8443**，容器内才是 6006/6008；不要按容器端口拼外部 URL。
- **DSH launch token 每次启动都变** ⇒ 必须从 `logs/dsh.log` 最后一条取；`status.sh` 会打印现成模板。edge token 稳定、可 `--rotate-token`。

**协议**：映射协议可选 TCP/HTTP（官方口径；协议字段只在弹性部署 API 暴露，网页版能否切 TCP **未找到官方说明**）。默认选 **HTTP**；若实测 `/ws` 升级失败，兜底：① 换 TCP；② 走 SSH 隧道（纯 TCP，WS 必通）；③ DSH 侧退化轮询。

### 7.4 健康与自愈

- `weightsd` 兼做 watchdog：每 60s 检查 8188/3080/3090 是否在听，挂了就 `start.sh --restart <svc>`（最多 3 次/小时，防抖）。
- 日志统一 `$BASE/logs/{comfyui,dsh,weightsd,edge}.log`，`status.sh` 打印最近 20 行 + 磁盘水位 + 两个公网口的就绪状态。

---

## 8. 数据生命周期与升级

| 事件 | 系统盘（镜像） | 数据盘 | 权重 | 画布/会话 |
|---|---|---|---|---|
| 关机 → 开机 | 保留 | 保留 | 保留 | 保留 |
| **更换镜像（升级）** | **清空 → 回到新镜像内容** | **保留** | **保留** | **保留**（`~/.dsh` 与 workspace 都在数据盘） |
| 重置系统 | 清空 | 保留 | 保留 | 保留 |
| 升降配置（换卡） | 保留 | 保留 | 保留 | 保留 |
| 释放实例 / 连续关机 15 天 | 清空 | 清空 | 清空 | 清空 |
| 主机下架 | 清空 | 清空 | 清空 | 清空 |

**升级流程**（我们发版）：

```text
① 在构建机上改 deploy/ 脚本 → 起一台实例跑 build-all.sh → 99-verify.sh 全绿
② 关机 → 保存镜像（新版本名）→ 控制台换镜像给「测试实例」→ 复测（数据盘不动，权重不重下）
③ Art 上架新版本（每个版本独立过审）→ 更新 README 的版本表
```

**备份建议**（写进 README）：作品与权重都不是「唯一副本」——`workspace/` 定期 `rclone`/网盘到外部；权重可由 catalog 随时重建，不需要备份。

---

## 9. 安全与合规（必须显式写进 README）

### 9.1 平台红线：自定义服务只能自用

《实例自定义服务补充协议》：自定义服务**仅限科研目的**、**仅本人使用**、**不得向任何第三方转发链接**、需实名认证；平台会检测对外暴露内容，违规即封号停服。

⇒ 本镜像的定位是**「给每个用户自己开一台机器自己用」**，不是「我们托管一个大家点的网址」。两条推论：

1. 上架 Art 的镜像里**不能**写「把你的 6008 链接发给客户」这类指引。
2. 要做对外服务/代运营，只能走企业认证 + 平台商务，或改用 Pro/弹性部署的合规形态（§11）。

### 9.2 权重许可（逐条确认过原文）

| 权重 | 许可 | 可否随镜像/公共库分发 | 必须做什么 |
|---|---|---|---|
| **MiniMax H3**（`Comfy-Org/MiniMax-H3`，非 gated） | **MiniMax H3 Community License**（2026-08-02） | 法律上可再分发（条件见 §III），但**我们选择不分发**（只给官方源）⇒ §III 的随附义务不在我们身上 | 仍需：README/Studio 显示「Powered by MiniMax H3」；首次下载给协议链接；商用年收入 >2000 万美元须向 MiniMax 取授权（届时是我们的事） |
| **Qwen-Image 2.1**（`Comfy-Org/Qwen-Image-2.1`） | **Qwen Research License**（`license_name: qwen-research`，2026-09-20） | ⚠️ **仅非商用**；我们不分发，但镜像是「默认指向它」且参与激励（现金）⇒ 仍有「诱导非商用模型商用」的剩余风险 | 首次下载弹许可确认；README/引导页显著提示「仅研究/评估，非商用」；商用另取许可或切 `image-commercial` profile |
| FLUX 2 dev（代码默认图片实现） | FLUX dev 系通常非商用（以实际许可为准） | ⚠️ 同上风险 | 我们不默认分发；`image-flux` profile 需用户自选 |
| PDD / Pika / SolAttn / SeedVR2 / RelayVSR / RIFE / Music3 | 第三方，各自许可 | 我们不分发（同政策） | 逐个记录 license 到 catalog，只给官方源/hf-mirror；不明者不纳入默认 profile |

**落地要求**：

1. catalog 每项有 `license` + `sha256`；**我们不做出分发者**，所以统一 `ourDistribution=false`，`sources` 只允许 `autodl-pub` / `art-public`（他人上传）/ `hf-mirror`；`acceptRequired` 按许可要求设置（Qwen、H3 都是 true）。
2. 首次下载不可再分发权重前弹**许可确认**（原文链接 + 勾选），并把用户接受记录写进 `state.json`（时间戳）。
3. 数据盘落 `LICENSES/` 与 `NOTICE-*.txt`（H3 与 Qwen 原文各一份），README 里写明出处与限制。
4. **地域提示**：H3 许可排除 EU/UK/KR/US，README 里明确「本镜像面向中国大陆实例使用」，引导页做一次「确认不在排除地域」的勾选。
5. **我们不做出分发者**：本镜像参与激励计划（现金收益），因此**任何权重都不经我们的存储**（不建桶、不上传公共库、不进镜像）；catalog 里只有 `autodl-pub` / `art-public`（他人上传，强校验）/ `hf-mirror` 三类源。用户是「从官方源下载」的行为主体。

### 9.3 上架与激励计划的风险（摘要）

> 完整评估见 [`research/autodl/05-legal-risk.md`](research/autodl/05-legal-risk.md)（含许可原文摘录、风险矩阵、上线前 checklist、要书面问平台的 6 个问题）。

**结论：有风险，可控——前提是三条硬约束不破**：① 镜像零权重；② **我们不自建任何分发渠道**（权重只从平台公共资源 / hf-mirror 取）；③ GPL-3.0 组件（ComfyUI / Manager）的**对应源码与许可随镜像提供**（`/opt/src/` + `LICENSES/`）。

| 风险 | 等级 | 一句话 | 关键动作 |
|---|---|---|---|
| Qwen 研究许可 × 激励现金收益 | 🟠 中（政策后降级） | 我们不分发权重；剩余是"默认指向非商用模型 + 现金收益" | 首次下载许可确认、README 非商用提示、可切 `image-commercial` profile |
| H3 社区许可地域排除 | 🟡 中低（政策后降级） | 我们不分发 ⇒ §V.4 不针对我们；剩用户侧义务 | README/引导页地域声明 + 使用确认；不主动推向海外 |
| GPL-3.0 分发义务 | 🟠 中 | **不受政策影响**：分发 ComfyUI 二进制须给"对应源码"、不得附加限制 | `/opt/src/`（`git archive` + 补丁）、`LICENSES/`、README 写源码位置 |
| 平台"授权担保 + 单方下架 + 追回奖励" | 🟠 中 | **审核通过 ≠ 合规**；审核不校验许可 | 留档来源清单与许可；README 写清"镜像不含权重、不自建渠道" |
| 自定义服务「仅科研、仅本人、不得转发」 | 🟠 中 | 文档若教用户对外分享即违规 | README 明确 6008 仅本人使用 |
| 下载慢 / hf-mirror 429 / 断流 | 🟠 中 | 88.58GB 要 2.6–4.9h | 断点续传 + 退避 + 先图后视频并行（§6.3） |
| 激励税务 / 主体 | 🟢 低金额 | 现金奖励需申报或开票 | 统一发布主体；向平台书面确认结算与代扣 |
| 「自发布自消费 / 刷时长」 | 🟢 明确违规 | 激励规则二.5 | 不做任何挂机/刷时长设计 |

**上架前必须逐项打勾**（详见 `05` §4）：镜像内无 `*.safetensors`；39 个权重全部有 `license` + `sha256`；`catalog.sources` 里没有任何我们要维护的存储；`/opt/src/` 与 `LICENSES/` 就位；README 含地域/非商用/自用定位/权重来源；Studio 显示 "Powered by MiniMax H3"；许可确认落 `state.json`；发布主体与提现账户一致。

### 9.4 其它

- **API Key 不落镜像**：DSH 的 LLM Key 由用户在 Studio 里填，存 `~/.dsh`（数据盘），构建脚本断言镜像里没有 `sk-` 字符串。
- **内容合规**：镜像 README 引用模型 AUP（禁违法内容/侵权/冒用真人）；生成物建议加 AI 标识（H3 许可也鼓励）。
- **端口暴露最小化**：只有 6008；ComfyUI 与 weightsd 只听 `127.0.0.1`。
- **依赖供应链**：custom_nodes 全部 pin commit；`versions.json` 可审计；可选的第三方节点默认不装。

---

## 10. 成本模型

| 项 | 单价（官方） | 本方案用量 | 费用 |
|---|---|---|---|
| 镜像存储 | 30GB 内免费；超出 0.01 元/GB/日 | 13–18GB | **0** |
| 数据盘 | 50GB 内免费；超出 0.0066 元/日/GB（会员） | `default` 建议 200GB | (200−50)×0.0066 ≈ **1.0 元/日** |
| 无卡模式 | 0.1 元/小时 | 仅「纯下载」场景 | 0.1 元/小时 |
| GPU 按量 | 以控制台实时价为准（`01` §6.4） | 出片时长 | 见下 |
| 公共模型库 | 无计费证据（不占镜像额度） | 可选 | 0 |

**每部 90 秒短剧（20 镜）的 GPU 成本估算**（按本仓库 estSeconds）：

```text
balanced 1344×768 单镜 ≈ 400s（estSeconds，含模型常驻后）
20 镜 × 400s ≈ 8000s ≈ 2.2 小时
成本 = 卡时单价 × 2.2h + 数据盘 1 元/日
（24GB 卡只能 fast 档；48GB 卡可跑 2K 与超分）
```

> 结论：**数据盘与镜像几乎不花钱，成本全在卡时**；所以「让 GPU 少等权重」就是省钱——下载时先关 GPU（或选择无卡模式，注意抢卡风险）、按 base 分组出镜、出完就关机。

---

## 11. 备选形态对照（为什么选「普通容器实例 + 自建镜像」）

| 形态 | 优点 | 致命点 | 结论 |
|---|---|---|---|
| **A. 普通容器实例 + 我们的镜像**（本方案） | 有本地 NVMe 数据盘、便宜、社区标准做法 | 无自启、无 API | ✅ **本期主线** |
| B. 瘦客户端：本地 DSH + 云上 ComfyUI | 不用把 DSH 塞进镜像（镜像更小）、用户在自己电脑上写提示词更顺 | 需要把 ComfyUI 暴露到公网（协议风险）、媒体上传走公网（慢）、用户要装 Node | ⚠️ **推荐作为「进阶模式」文档给出**：插件本来就支持 `baseUrl` 指向远端 |
| C. 容器实例 Pro + `start_command` | 真自启、有管理 API、系统盘可扩到 500GB；**实测有 `/.autodl-model` 14TB 模型库（319MB/s）**，H3 核心零下载；**`/root/autodl-tmp` 跨镜像保留** | 无独立数据盘挂载；系统盘是网络存储 | ✅ **可作为「免下载」形态**：镜像自适应软链，用户数据放 `/root/autodl-tmp` 即可持久 |
| D. 弹性部署（企业） | 真正托管、API 化 | 仅企业、数据盘固定 50GB、停止即释放 | ❌ 本期不做 |
| E. Art 托管 ComfyUI API | 零运维 | 只能用它登记好的工作流与参数白名单，**跑不了我们的清单/链式续接** | ❌ 只能当降级对照 |

---

## 12. 风险登记册

| # | 风险 | 概率/影响 | 缓解 |
|---|---|---|---|
| R1 | int8 内核与 AutoDL 的 torch 2.12.1+cu130 不匹配（§4.6） | **低-中**（CPU 侧已验：`int8_linear` 签名含 `input_act_weight`）/ 高 | 只剩 GPU 侧：`int8_attention_is_available(cuda)` + 小张量 + 真实采样 |
| R17 | **`/.autodl` 只在 Pro/应用实例**（普通实例无挂载）；条目由用户上传、可能下架/改名 | 已确认（Pro 13/13）/ 普通实例需下载 | 启动自适应（有则链、无则下）；按 md5/仓库路径双候选；不写「必然零下载」的承诺 |
| R18 | **Pro 无独立数据盘挂载**，但 `/root/autodl-tmp` 跨镜像保留（非官方文档口径，按实测） | 已确认（用户实测） | 配置/工作区放 `/root/autodl-tmp`；`~/.dsh` 用**绝对**软链指过去；换镜像后若 profile 版本不兼容需重置/迁移 |
| R19 | **DSH 要求 Node ≥24.9**，且本机 npm 对 `@deepseek-ai/*` 解包异常 | 已确认 | 镜像升 Node 24.19；DSH 用 pnpm 本地安装 + wrapper |
| R2 | 6008 的 HTTP 映射不支持 WebSocket | 中 / 中 | 网关优先透传；SSH 隧道兜底；DSH 侧可退化轮询 |
| R3 | 无自启导致「打开 6008 是空白的」 | 高 / 低（体验摩擦） | `.bashrc` 守卫 + Jupyter 首页 README + `status.sh`；Jupyter 扩展待实测 |
| R4 | 数据盘默认 50GB 装不下 → 下载到一半失败 | 高 / 中 | 引导页/README 第一步就要求 200GB；`weightsd` 预检 + `DISK_FULL` 结构化报错 |
| R5 | 公共模型库里有同名不同内容的第三方文件 | 中 / 高（错权重） | **只用我们自己上传的 `/.autodl/<hash>`**，路径写死在 catalog；每次校验 sha256 |
| R6 | Qwen-Image 2.1 是研究许可，商用用户踩线 | 中 / 中 | README + 引导页显式提示；商用建议换有商用许可的模型；不把它打进镜像 |
| R7 | AutoDL 跨地区首次拉镜像慢（每次新建实例） | 中 / 低 | 镜像 ≤18GB；同一直播间/地区建实例；创建时设 3 分钟定时关机省钱 |
| R8 | 会话/画布在系统盘被换镜像清空 | 低 / 高（丢作品） | `~/.dsh` 与 workspace 全在数据盘（软链），§8 |
| R9 | 主机下架 / 15 天释放 | 低 / 高 | README 提示定期把 `workspace/` 备份到网盘 / 用户自己的对象存储 |
| R10 | 第三方节点（PDD/SolAttn）稳定性 | 中 / 中 | 全装但不设默认档；pin commit；`-sol` 在 2K + cudaMallocAsync 下有 abort 记录 |
| R13 | **双产物漂移**：AutoDL 镜像与普通 Docker 镜像越改越不一致 | 中 / 中 | 单一 `deploy/provision/` + `versions.json`；CI 同时跑两条 `99-verify.sh`；Docker 侧只允许差异在 entrypoint/端口/数据目录 |
| R14 | **6006 暴露的 ComfyUI 无鉴权**：URL 泄漏即可白跑 GPU | 中 / 中 | 6006 前置 `edge` token 层（`?t=` → cookie）；`start.sh --rotate-token`；README 不贴链接 |
| R15 | **镜像逼近 30GB**：实测基础层就 14.2GB，叠加后 ≈18–22GB | 中 / 高（超了就存不了） | 不重装 torch；清 pip/conda 缓存；`99-verify.sh` 断言；保存前 `du -sh` 复核 |
| R16 | **hf-mirror 在本实例基本不可用**（0.24–0.56 MiB/s） | 已确认 / 中 | 主通道 ModelScope；hf-mirror 只作最后尝试；文档不承诺 hf-mirror 速度 |
| R11 | **下载是唯一的慢变量**：ModelScope ≈1–2h / hf-mirror 2.5–5h（88.58GB），期间 429/断流/限速 | 中 / 中（用户以为坏了） | 双源梯队（ModelScope→hf-mirror）+ 断点续传 + stall 重连 + 进度可见；**先下图片（15–30min）**，视频后台并行；deny 文案给剩余量 |
| R12 | **平台公共资源没货**：`autodl-pub` 实测只有数据集（AI 权重 0 命中）；`/.autodl` 普通实例**未挂载**；Art 库我们这批 0/12 | **已确认** | 不把「命中」写进承诺；两级都关闭；主路径 ModelScope |

---

## 13. 待实测清单

**已完成（2026-11-16，见 [`research/autodl/06-probe-results.md`](research/autodl/06-probe-results.md)）**

| # | 项 | 结果 |
|---|---|---|
| 1 | PID1 / systemd / rc.local | PID1=`bash /init/boot/boot.sh`；systemd 不可用；`/etc/rc.local` 不存在 |
| 2 | 平台自启钩子 | **发现 `/etc/autodl.sh`**（由 `/init/bin/customer.cmd.sh` 调用；创建后手动验证生效） |
| 3 | 基础镜像 | miniconda3 + py3.12.3 + **torch 2.12.1+cu130**；python 不在 PATH；无 node/ffmpeg/aria2 |
| 4 | 磁盘 IO | 数据盘 **2.2GB/s 写 / 2.1GB/s 读**（xfs, /dev/md0） |
| 5 | 平台公共资源 | `autodl-pub` 只有数据集；`/.autodl` **不存在**；`cg` CLI 可用但库里无我们的文件 |
| 6 | 网络（无卡 0.5 核） | **ModelScope 9.4–11.4MiB/s（4 并发）**；hf-mirror 0.24–0.56（不可用）；直连 HF 0.77MB/s |
| 7 | 端口 | 6006/6008/8188/3080/3090 全空闲；6006 本地 bind 200 |
| 8 | 系统盘度量陷阱 | `df` 只反映可写层（52M）⇒ 体积验收必须看保存后的 `image_size` |
| 9 | **Pro 的 `/.autodl-model`** | 14TB 模型库、**319MB/s**；H3 核心 **5/12** 命中（零下载） |
| 10 | **Pro 网络（电信）** | ModelScope 4×16MB **16.17 MiB/s**；hf-mirror 2.57 MiB/s |
| 11 | **R1 CPU 侧** | `comfy-kitchen==0.2.41` 安装成功，`int8_linear` 签名**含 `input_act_weight`** ⇒ 已知报错不会发生 |
| 12 | 开机钩子（第二实例复现） | Pro 上 `/etc/autodl.sh` 同样默认不存在、手动调用生效 |

**仍需开卡 / 重启验证（M0 剩余）**

1. **`/etc/autodl.sh` 是否随开机自动执行**：marker 已在实例上布好（`/root/autodl-tmp/autostart-marker.log`），关机→开机后看是否新增。
2. **开卡（8 核/GPU）后的下载速率**：ModelScope 是否到 30–80MB/s（决定首启时间能否压到 20–50min）。
3. **int8 冒烟**：torch 2.12.1+cu130 + comfy-kitchen 0.2.41（Qwen 1 张 512×512；H3 1 镜 56 帧 fast）。
4. **6006/6008 外部映射地址 + `/ws` 是否 101**（需控制台「自定义服务」地址）。
5. **保存镜像后的 `image_size`**（体积验收，目标 ≤22GB）。

---

## 14. 里程碑与验收

| 里程碑 | 内容 | 交付物 | 验收 |
|---|---|---|---|
| **M0 调研** | 平台/上架/权重/通道四份报告 + 本方案 | `docs/research/autodl/*` + 本文 | 每个数字有出处 ✅ |
| **M1 薄镜像** | provision 00–40 + 99 自检；core + Qwen + H3 三档 + 5 个节点包 | `deploy/provision/*`、`deploy/runtime/*`、`deploy/docker/*`、`deploy/smoke/*` | ✅ 环境 13/13 PASS；✅ H3 fast 87.2s / H3 balanced 81.2s / **Qwen-Image 2.1 33.1s**；✅ 13/13 零下载软链；✅ 外部 8443（401→302→200）；剩下：保存镜像看 `image_size` + 新实例复测 |
| **M2 权重子系统** | catalog 生成器 + profiles + `weightsd`（plan/sync/gc/prewarm）+ 引导页 | `deploy/autodl/weightsd/*`、`scripts/gen-weight-catalog.mjs` | `sync --profile image-qwen` 从 hf-mirror 下完并出图；故意把盘占满 → `gc` 自动腾空间并继续 |
| **M3 运行时体验** | `edge`（token + WS 透传）+ 6006/6008 双入口 + `start.sh/status.sh/stop.sh` + watchdog + `.bashrc` 守卫 | `deploy/autodl/runtime/*` | 6008 走通「引导页 → 出片 → 下载成片」；6006 带 token 打开 ComfyUI UI；不带 token 返回 401；拔掉终端不断服务 |
| **M4 源与下载器** | `catalog.sources`（autodl-pub / art-public / ModelScope / hf-mirror）+ 断点续传 / 429 退避 / stall 看门狗 + sha256 校验 + LICENSE/NOTICE | `deploy/autodl/weightsd/downloader.mjs` | 全新实例：图片 15–30 分钟（ModelScope）可用；全量 1–2 小时走通；hf-mirror 兜底 3–5 小时；**拔网线重跑能续传** |
| **M5 上架 Art** | README（含权重清单/许可/磁盘要求）、截图、`需使用磁盘(GB)=250`、审核提交 | Art 镜像条目 | 审核通过；陌生用户按 README 能独立跑通 |
| **M6 增强（可选）** | 插件侧权重门（§5.7）、Jupyter 自启扩展、`image-flux`/`full` profile、Pro API 自动化 | 插件 PR + 脚本 | 缺权重时 deny 文案可读；自启扩展在 3 次开关机中稳定 |

**端到端验收（Definition of Done）**

1. 新用户：租实例（数据盘 200GB，卡 ≥32GB）→ 选镜像 → 开机 → `bash /root/start.sh` → 打开 6008 → 引导页选 `default`：① 图片权重就绪（15–30 分钟）后出 1 张角色卡；② 视频权重后台下完（1–2 小时）后出 1 镜 balanced 1344×768 带声音视频 → 拼成片。**全程不碰命令行之外的配置**；中途关掉浏览器/断网后重开能续。
2. 磁盘压力：人为把数据盘填到只剩 10GB → 切 profile → 自动淘汰旧权重并下载成功，不崩。
3. 换清单：设置页切到 `image-flux` → 自动下载 74.39GB（或提示磁盘不足并给方案）。
4. 升级：保存新镜像 → 换镜像 → 数据盘权重与会话仍在，`start.sh` 直接可用。
5. 合规：README 含 H3/Qwen 许可与 NOTICE、地域提示、自用定位说明。

---

## 15. 附录

### 15.1 默认清单的权重（`default` profile，12 个文件 / 88.58GB）

> 2026-11-13 实测核对：**12 个文件在 ModelScope 上全部存在，且 sha256 与 HF 逐字节一致**。上游仓库是**三个**（不是两个）：`Comfy-Org/Qwen-Image-2.1`、`Comfy-Org/MiniMax-H3`、`lightx2v/Minimax-h3-Turbo`。

| # | 文件 | 目录 | 体积(GB) | 上游仓库 | sha256（前 16） | ModelScope |
|---|---|---|---|---|---|---|
| 1 | `qwen_image_2.1_int8_convrot.safetensors` | diffusion_models | 7.26 | `Comfy-Org/Qwen-Image-2.1` | `cb74113cb03faecd` | ✅ |
| 2 | `qwen3vl_8b_int8_convrot.safetensors` | text_encoders | 9.35 | 同上 | `8bfd0f6e12abf2d2` | ✅ |
| 3 | `qwen_image_2.1_vae_bf16.safetensors` | vae | 0.68 | 同上 | `bb21f7473051e1ac` | ✅ |
| 4 | `minimax_h3_ref2va_pruned_int8_convrot.safetensors` | diffusion_models | 20.97 | `Comfy-Org/MiniMax-H3` | `9255f52b6677845a` | ✅ |
| 5 | `minimax_h3_fl2va_pruned_int8_convrot.safetensors` | diffusion_models | 20.97 | 同上 | `e889202c41dafb67` | ✅ |
| 6 | `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` | text_encoders | 15.69 | 同上 | `35a88d51044231fe` | ✅ |
| 7 | `minimax_h3_video_vae_fp16.safetensors` | vae | 5.21 | 同上 | `7c1f131492e7edda` | ✅ |
| 8 | `minimax_h3_audio_vae_fp32.safetensors` | vae | 0.61 | 同上 | `8e505d95dd1561d4` | ✅ |
| 9 | `minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors` | loras | 1.96 | 同上 | `5b9ab5ade15d0775` | ✅ |
| 10 | `minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors` | loras | 1.96 | **`lightx2v/Minimax-h3-Turbo`** | `6a56f41ab4229c9d` | ✅ |
| 11 | `minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors` | loras | 1.96 | `Comfy-Org/MiniMax-H3` | `c396a9a06f58399e` | ✅ |
| 12 | `minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors` | loras | 1.96 | 同上 | `2339acdf19bfe123` | ✅ |

> **一个已知缺口（会影响默认清单）**：i2v `fast` 档引用 `minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors`，**HF、ModelScope、Kijai 三个仓库都没有这个 `_comfy` 变体**（只有非 comfy 的 `minimax_h3_fl2v_turbo_4step_v0.1.safetensors`，1.38GB，键名不兼容）。
> 在"零权重 + 不做渠道"下有三条路：
> ① **默认 profile 不安装 i2v-fast**（仍可用 ref2v-fast + i2v balanced/quality），catalog 里把该文件标 `unavailable` 并给明确提示——**本期推荐**，零改代码；
> ② 改 `minimax-h3-i2v-fast` 清单指向 `..._v1.0_768p_comfyui_bf16`（ModelScope/HF 都有），但 shift/steps 是结构性配对，必须重跑 A/B 才能改默认；
> ③ 用户自己提供该文件（`assetOverrides` / 放到 models 目录），镜像给校验与提示。

### 15.2 常用命令

```bash
bash /root/start.sh                     # 开机后第一件事（幂等）
bash /root/status.sh                    # 端口/磁盘/日志摘要
bash /root/stop.sh                      # 停全部服务（关机前建议跑）

dsh-svs-weights status                  # 当前 profile、已装/缺失、磁盘水位
dsh-svs-weights plan --profile default  # 只算不下（看要下多少）
dsh-svs-weights sync --profile default  # 下载缺失（带进度）
dsh-svs-weights gc --force              # 手动淘汰（默认会自动触发）
dsh-svs-weights prewarm --base ref2va   # 预热 UNet 到 page cache

node scripts/verify-capabilities.mjs --comfy http://127.0.0.1:8188   # 能力 × 节点 矩阵
bash /root/start.sh --rotate-token      # 轮换 6006 边缘层 token
```


### 15.3 相关文档

- 平台：<https://www.autodl.com/docs/>（`env`/`image`/`local_disk`/`port`/`daemon`/`instance_pro`/`save_money`/`price`）
- 社区镜像/公共模型：<https://www.autodl.art/docs/>（`image`/`app_model`/`comfyui_api`/`reward_rule`/`agreements`）
- 同类镜像（同模型 H3，可借鉴其 `start.sh`/下载脚本思路）：<https://github.com/Rwmankai/AutoDLUseMINIMAXH3>
- 本仓库：`docs/workflows-catalog.md`（清单明细）、`docs/tier-strategy-design.md`（档位语义）、`docs/workflow-contract.md`（manifest 契约）、`docs/research/sol-h3-api-platform-plan.md`（另一条云上部署路线：阿里云 FC GPU）
