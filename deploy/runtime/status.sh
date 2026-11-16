#!/usr/bin/env bash
set -u
SVS_DATA_DIR="${SVS_DATA_DIR:-/root/autodl-tmp/dsh-svs}"
echo "== 进程 =="
for pat in "ComfyUI/main.py" "dsh/lib/bin.js web" "dsh-svs/edge" "dsh-svs/weightsd"; do
  pgrep -af "$pat" | head -2 || echo "  (未运行) $pat"
done
echo "== 端口 =="
ss -lntp 2>/dev/null | grep -E ':(6006|6008|8188|3090)\b' || echo '  目标端口均未监听'
echo "== 健康 =="
for u in http://127.0.0.1:8188/system_stats http://127.0.0.1:6006/ http://127.0.0.1:6008/; do
  printf '  %-42s %s\n' "$u" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$u" || echo FAIL)"
done
echo "== 磁盘 =="
df -h / /root/autodl-tmp 2>/dev/null | grep -v Filesystem | head -4
[ -d "$SVS_DATA_DIR/models" ] && du -sh "$SVS_DATA_DIR/models" 2>/dev/null
echo "== 日志尾部 =="
for f in comfyui dsh edge; do [ -f "$SVS_DATA_DIR/logs/$f.log" ] && { echo "--- $f"; tail -5 "$SVS_DATA_DIR/logs/$f.log"; }; done
