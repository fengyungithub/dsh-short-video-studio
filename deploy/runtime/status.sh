#!/usr/bin/env bash
set -u
SVS_DATA_DIR="${SVS_DATA_DIR:-/root/autodl-tmp/dsh-svs}"
COMFY_PORT="${SVS_COMFY_PORT:-6008}"
DSH_FRONT_PORT="${SVS_DSH_FRONT_PORT:-6006}"
echo "== 进程 =="
for pat in "ComfyUI/main.py" "dsh/lib/bin.js web" "dsh-svs/dsh-front" "dsh-svs/weightsd"; do
  pgrep -af "$pat" | head -1 || echo "  (未运行) $pat"
done
echo "== 健康 =="
for u in "http://127.0.0.1:$COMFY_PORT/system_stats" "http://127.0.0.1:$DSH_FRONT_PORT/" "http://127.0.0.1:$DSH_FRONT_PORT/healthz"; do
  printf '  %-46s %s\n' "$u" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$u" || echo FAIL)"
done
echo "== 拓扑（外网地址从控制台「自定义服务」复制）=="
echo "  6006 = DSH 画布（无 token，本机已透明换 cookie）"
echo "  6008 = ComfyUI Web（无鉴权，直接可访问）"
echo "== 磁盘 =="
df -h / /root/autodl-tmp 2>/dev/null | grep -v Filesystem | head -3
[ -d "$SVS_DATA_DIR/models" ] && du -sh "$SVS_DATA_DIR/models" 2>/dev/null
echo "== 日志尾部 =="
for f in comfyui dsh dsh-front; do [ -f "$SVS_DATA_DIR/logs/$f.log" ] && { echo "--- $f"; tail -3 "$SVS_DATA_DIR/logs/$f.log"; }; done
