# deploy/ — 镜像构建与运行时（AutoDL + 普通 Docker 共用一份 provision）

> 方案与实测数字见 [`../docs/autodl-cloud-image-plan.md`](../docs/autodl-cloud-image-plan.md) 与 [`../docs/research/autodl/06-probe-results.md`](../docs/research/autodl/06-probe-results.md)。

## 目录

```
deploy/
├── provision/        # 幂等安装脚本（AutoDL 与 Docker 共用）
│   ├── 00-env.sh         参数与版本锁（只 source）
│   ├── 01-preflight.sh   基线记录（目录 / torch / GPU / 模型库）
│   ├── 10-system.sh      ffmpeg / aria2 / git …（实测镜像没有）
│   ├── 11-node.sh        Node 22 → /opt/dsh/node
│   ├── 20-comfy.sh       ComfyUI@63e5bf59 + 依赖（不重装 torch）
│   ├── 21-nodes.sh       5 个第三方节点（ctx / 2K / 重生成 / PDD / -sol）
│   ├── 22-model-paths.sh extra_model_paths.yaml → 数据盘
│   ├── 23-sources.sh     GPL 对应源码 + LICENSES
│   ├── 30-dsh.sh         dsh@0.2.2-rc.1 + 插件@1.19.0
│   ├── 31-home-default.sh 把 .dsh 收成模板 + 默认工作清单(Qwen/H3)
│   ├── 40-runtime.sh     start/status/edge/verify + /etc/autodl.sh 开机钩子
│   ├── 90-cleanup.sh     清缓存
│   ├── 99-verify.sh      构建后自检（int8 签名 / 节点 / 能力矩阵 / 体积）
│   └── build-all.sh      顺序执行
├── runtime/          # 运行时（被 40-runtime.sh 拷到 /opt/dsh-svs）
│   ├── start.sh      幂等启动（--stop/--status/--restart/--rotate-token）
│   ├── status.sh     进程/端口/健康/磁盘/日志
│   ├── edge.mjs      6006 边缘层：token 鉴权 + 反代 ComfyUI + /weights + WS
│   └── verify-capabilities.mjs  按图内 class_type 核对能力×节点
└── docker/           # 普通 Docker 产物（同一套 provision）
    ├── Dockerfile
    └── entrypoint.sh
```

## 在 AutoDL 实例上构建（M1）

```bash
# 前提：实例是 miniconda3 基础镜像（实测 torch 2.12.1+cu130），数据盘 ≥50GB
git clone https://github.com/fengyungithub/dsh-short-video-studio /root/dsh-short-video-studio
cd /root/dsh-short-video-studio/deploy/provision
bash build-all.sh          # 约 15–30 分钟（无卡模式更慢）
bash /root/start.sh        # 起 ComfyUI(8188) + DSH(6008) + edge(6006)
bash /root/status.sh
```

然后：

1. 控制台「自定义服务」复制 **6008** 地址 → 把 DSH 日志里 `dsh web: http://127.0.0.1:6008/?<token>=…` 的主机换成该地址；
2. **6006** 地址 + `/?t=$(cat /root/autodl-tmp/dsh-svs/edge.token)` 打开 ComfyUI/权重控制台；
3. 关机 → 控制台「保存镜像」。**体积看保存后的 `image_size`（目标 ≤22GB），不要看 `df`。**

## 普通 Docker

```bash
docker build -f deploy/docker/Dockerfile -t dsh-svs:0.1 .
docker run --gpus all -p 8188:8188 -p 6008:6008 -p 6006:6006 -v $PWD/data:/data dsh-svs:0.1
```

注意：`BASE_IMAGE` 必须自带 torch 2.12.1+cu130（与 AutoDL 对齐）；若 tag 不存在，改用 `nvidia/cuda:13.0.0-runtime-ubuntu22.04` 并自行 `pip install torch --index-url https://download.pytorch.org/whl/cu130`。

## 已知待办（M1 之后）

- `weightsd`（权重账本/下载/淘汰/预热）尚未实现 —— `start.sh` 已留好 3090 位置与 `/weights/*` 路由。
- `/.autodl-model`（Pro）软链尚未接入 `weightsd`；M1 只验证"环境 + 节点 + 端口"。
- `/etc/autodl.sh` 开机自动执行**未验证**（需一次关机→开机）。
