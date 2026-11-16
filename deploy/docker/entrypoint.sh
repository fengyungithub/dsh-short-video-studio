#!/usr/bin/env bash
# 容器前台入口：拉起服务后守在前台（AutoDL 版由 /root/start.sh 用 setsid 起）
set -u
export SVS_DATA_DIR="${SVS_DATA_DIR:-/data/dsh-svs}"
mkdir -p "$SVS_DATA_DIR"/{models,logs,workspace}
/opt/dsh-svs/bin/svs-start
echo "[entrypoint] services started; tailing..."
exec tail -f "$SVS_DATA_DIR/logs/comfyui.log" "$SVS_DATA_DIR/logs/dsh.log" 2>/dev/null
