#!/usr/bin/env bash
# 00-env.sh — 所有 provision 脚本的公共环境（被 source，不单独执行）
set -u

# ---- 运行形态 ----
export SVS_RUNTIME="${SVS_RUNTIME:-autodl}"        # autodl | docker

# ---- Python（AutoDL 基础镜像：miniconda3，python 不在 PATH）----
export SVS_CONDA_ROOT="${SVS_CONDA_ROOT:-/root/miniconda3}"
if [ -f "$SVS_CONDA_ROOT/etc/profile.d/conda.sh" ]; then
  # shellcheck disable=SC1091
  . "$SVS_CONDA_ROOT/etc/profile.d/conda.sh"
  conda activate base 2>/dev/null || true
fi
export SVS_PY="${SVS_PY:-$SVS_CONDA_ROOT/bin/python}"
export SVS_PIP="${SVS_PIP:-$SVS_PY -m pip}"
# torch 已在基础镜像里（实测 2.12.1+cu130）；禁止 pip 升级它
export SVS_TORCH_PIN="${SVS_TORCH_PIN:-2.12.1}"

# ---- 目录 ----
export SVS_DATA_DIR="${SVS_DATA_DIR:-/root/autodl-tmp/dsh-svs}"
export SVS_WORKSPACE_DIR="${SVS_WORKSPACE_DIR:-/root/autodl-tmp/workspace}"
export SVS_COMFY_DIR="${SVS_COMFY_DIR:-/root/ComfyUI}"
export SVS_STACK_DIR="${SVS_STACK_DIR:-/opt/dsh-svs}"
export SVS_NODE_DIR="${SVS_NODE_DIR:-/opt/dsh/node}"
export SVS_SRC_DIR="${SVS_SRC_DIR:-/opt/src}"

# ---- 端口（AutoDL：6006 对外 ComfyUI/权重控制台，6008 对外 DSH；内部 8188/3090）----
# 2026-11-16 用户指定拓扑：6006=DSH（无 token），6008=ComfyUI（无鉴权）；DSH 内部 8080
export SVS_COMFY_PORT="${SVS_COMFY_PORT:-8188}"           # ComfyUI 内部（127.0.0.1）
export SVS_COMFY_PUBLIC_PORT="${SVS_COMFY_PUBLIC_PORT:-6008}"  # 网关对外 ComfyUI
export SVS_DSH_PORT="${SVS_DSH_PORT:-8080}"               # DSH 内部（127.0.0.1）
export SVS_DSH_PUBLIC_PORT="${SVS_DSH_PUBLIC_PORT:-6006}"      # 网关对外 DSH
export SVS_WEIGHTS_PORT="${SVS_WEIGHTS_PORT:-3090}"

# ---- 版本锁（改这里 = 改镜像版本）----
export SVS_COMFY_TAG="${SVS_COMFY_TAG:-v0.45.4}"   # 实测含 RelayVSR/FrameInterpolate/Music3/Qwen2.1/H3
export SVS_COMFY_REF="${SVS_COMFY_REF:-}"            # 可选：指定 SHA 覆盖 tag
export SVS_KITCHEN_VER="0.2.41"
export SVS_NODE_VER="${SVS_NODE_VER:-24.19.0}"
export SVS_DSH_VER="${SVS_DSH_VER:-0.2.2-rc.1}"
export SVS_PLUGIN_VER="${SVS_PLUGIN_VER:-1.19.0}"
export SVS_REPO_URL="${SVS_REPO_URL:-https://github.com/fengyungithub/dsh-short-video-studio}"
export SVS_REPO_DIR="${SVS_REPO_DIR:-/root/dsh-short-video-studio}"

# ---- 五个第三方节点包（全部要装：超分/补帧/音乐是 core，这五个是 ctx/2K/重生成/PDD/-sol）----
export SVS_NODES=(
  "https://github.com/NikoDemon80/ComfyUI-H3-Motion-Context"
  "https://github.com/LBH-123-AI/Comfyui_Minimax_h3_latent_Upscaler"
  "https://github.com/rdh9616/ComfyUI-Open-H3-Regenerate"
  "https://github.com/Jalen-Brunson/ComfyUI-MiniMax-H3-PDD-Acc"
  "https://github.com/cicalooo/ComfyUI-SolAttn-Ampere"
)

# 学术加速（AutoDL 的 /etc/network_turbo）：默认开启（GitHub 直连很慢），SVS_NET_TURBO=0 可关
if [ "${SVS_NET_TURBO:-1}" = "1" ] && [ -f /etc/network_turbo ]; then
  set +e; . /etc/network_turbo >/dev/null 2>&1; set -e
  # 直连更快的域名不走代理（ModelScope / 阿里云 pip / npmmirror）
  export no_proxy="${no_proxy:+$no_proxy,}modelscope.cn,aliyuncs.com,aliyun.com,mirrors.aliyun.com,mirrors.tuna.tsinghua.edu.cn,pypi.tuna.tsinghua.edu.cn,npmmirror.com,registry.npmmirror.com,localhost,127.0.0.1"
fi

# 让 npm/npx 的 `#!/usr/bin/env node` 能找到我们装的 Node
export PATH="$SVS_NODE_DIR/bin:$PATH"
export LANG=C LC_ALL=C

svs_log()  { printf '\n[%s] %s\n' "$(date +%H:%M:%S)" "$*"; }
svs_die()  { printf '\n[FATAL] %s\n' "$*" >&2; exit 1; }
svs_need_root() { [ "$(id -u)" = "0" ] || svs_die "需要 root"; }
svs_have() { command -v "$1" >/dev/null 2>&1; }
