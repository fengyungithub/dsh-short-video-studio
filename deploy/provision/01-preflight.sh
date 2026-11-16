#!/usr/bin/env bash
# 01-preflight.sh — 记录基线、确认形态（只读）
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
svs_log "preflight: runtime=$SVS_RUNTIME host=$(hostname)"
echo "--- cgroup（判断是否无卡）---"
cat /sys/fs/cgroup/cpu.max 2>/dev/null || true
cat /sys/fs/cgroup/memory.max 2>/dev/null || true
echo "--- 磁盘 ---"
df -h / "$SVS_DATA_DIR" 2>/dev/null || df -h /
echo "--- python ---"
"$SVS_PY" -V 2>&1 || svs_die "找不到 $SVS_PY（AutoDL 基础镜像应是 miniconda3）"
"$SVS_PY" - <<'PY'
import torch
print("torch", torch.__version__, "cuda_built", torch.version.cuda, "cuda_avail", torch.cuda.is_available())
PY
echo "--- GPU ---"
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv 2>/dev/null || echo "无 GPU（无卡模式/CPU 构建）"
echo "--- 平台模型库（Pro 才有）---"
if [ -d /.autodl-model/data ]; then
  echo "HIT /.autodl-model"; du -sh /.autodl-model/data 2>/dev/null || true
else
  echo "MISS /.autodl-model（普通实例正常）"
fi
echo "--- 公共数据 ---"
ls /root/autodl-pub 2>/dev/null | head -5 || true
svs_log "preflight done"
