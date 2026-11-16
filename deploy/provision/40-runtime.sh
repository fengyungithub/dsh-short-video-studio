#!/usr/bin/env bash
# 40-runtime.sh — 安装运行时（start/stop/status/edge/verify）与开机钩子
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/00-env.sh"
svs_need_root
mkdir -p "$SVS_STACK_DIR"/{bin,www,logs}
cp "$HERE/../runtime/start.sh"     "$SVS_STACK_DIR/bin/svs-start"
cp "$HERE/../runtime/status.sh"    "$SVS_STACK_DIR/bin/svs-status"
cp "$HERE/../runtime/edge.mjs"     "$SVS_STACK_DIR/edge.mjs"
cp "$HERE/../runtime/verify-capabilities.mjs" "$SVS_STACK_DIR/bin/verify-capabilities.mjs"
chmod +x "$SVS_STACK_DIR/bin/"*
# /root 入口（README 里让人跑这个）
cat > /root/start.sh <<'SH'
#!/usr/bin/env bash
exec /opt/dsh-svs/bin/svs-start "$@"
SH
cat > /root/status.sh <<'SH'
#!/usr/bin/env bash
exec /opt/dsh-svs/bin/svs-status
SH
chmod +x /root/start.sh /root/status.sh
# 官方开机钩子候选（实测 /init/bin/customer.cmd.sh 会执行它；待重启验证）
cat > /etc/autodl.sh <<'SH'
#!/bin/bash
# 由 dsh-short-video-studio 镜像安装：开机拉起工作台（幂等）
if [ -x /opt/dsh-svs/bin/svs-start ]; then
  nohup setsid /opt/dsh-svs/bin/svs-start >>/root/autodl-tmp/dsh-svs/logs/boot.log 2>&1 &
fi
SH
chmod +x /etc/autodl.sh
svs_log "runtime 安装完成"
