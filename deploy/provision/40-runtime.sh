#!/usr/bin/env bash
# 40-runtime.sh — 安装运行时（start/stop/status/edge/verify）与开机钩子
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/00-env.sh"
svs_need_root
mkdir -p "$SVS_STACK_DIR"/{bin,www,logs}
cp "$HERE/../runtime/start.sh"     "$SVS_STACK_DIR/bin/svs-start"
cp "$HERE/../runtime/status.sh"    "$SVS_STACK_DIR/bin/svs-status"
cp "$HERE/../runtime/edge.mjs"     "$SVS_STACK_DIR/edge.mjs"          # 可选：token 门
cp "$HERE/../runtime/dsh-front.mjs" "$SVS_STACK_DIR/dsh-front.mjs"
cp "$HERE/../runtime/verify-capabilities.mjs" "$SVS_STACK_DIR/bin/verify-capabilities.mjs"
cp "$HERE/../runtime/link-from-library.py" "$SVS_STACK_DIR/bin/link-from-library.py"
chmod +x "$SVS_STACK_DIR/dsh-front.mjs"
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
# .bashrc 幂等守卫（2026-11-16 实测 /etc/autodl.sh 开机不会被执行 ⇒ 用登录钩子兜底）
GUARD='# dsh-svs autostart guard (idempotent)\nif [ -x /opt/dsh-svs/bin/svs-start ] && ! pgrep -f "dsh-svs/dsh-front" >/dev/null 2>&1; then nohup setsid /opt/dsh-svs/bin/svs-start >>/root/autodl-tmp/dsh-svs/logs/boot.log 2>&1 & fi'
grep -q 'dsh-svs autostart guard' /root/.bashrc 2>/dev/null || printf "\n$GUARD\n" >> /root/.bashrc
# 官方钩子位置也写一份（当前实测不会被执行；留着不影响）
cat > /etc/autodl.sh <<'SH'
#!/bin/bash
# 由 dsh-short-video-studio 镜像安装：开机拉起工作台（幂等）
if [ -x /opt/dsh-svs/bin/svs-start ]; then
  nohup setsid /opt/dsh-svs/bin/svs-start >>/root/autodl-tmp/dsh-svs/logs/boot.log 2>&1 &
fi
SH
chmod +x /etc/autodl.sh
svs_log "runtime 安装完成"
