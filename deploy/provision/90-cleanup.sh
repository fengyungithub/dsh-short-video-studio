#!/usr/bin/env bash
# 90-cleanup.sh — 清缓存，给 30GB 系统盘留空间
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
svs_log "清理 pip/conda/apt 缓存"
$SVS_PIP cache purge 2>/dev/null || true
rm -rf /root/.cache/pip /root/.cache/uv 2>/dev/null || true
[ -x "$SVS_CONDA_ROOT/bin/conda" ] && "$SVS_CONDA_ROOT/bin/conda" clean -afy >/dev/null 2>&1 || true
apt-get clean 2>/dev/null || true
rm -rf /var/lib/apt/lists/* /tmp/svs-*.txt /tmp/node.tar.xz 2>/dev/null || true
find /root/ComfyUI /opt/dsh-svs -name '__pycache__' -type d -prune -exec rm -rf {} + 2>/dev/null || true
svs_log "大件占用："; du -sh "$SVS_CONDA_ROOT" "$SVS_COMFY_DIR" "$SVS_STACK_DIR" "$SVS_NODE_DIR" /opt/src 2>/dev/null | sort -h
