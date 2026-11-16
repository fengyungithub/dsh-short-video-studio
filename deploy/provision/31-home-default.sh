#!/usr/bin/env bash
# 31-home-default.sh — 把构建期 /root/.dsh 收成模板，并写入默认配置
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
TPL="$SVS_STACK_DIR/home.default/.dsh"
mkdir -p "$(dirname "$TPL")"
if [ -d /root/.dsh ] && [ ! -d "$TPL" ]; then
  svs_log "把 /root/.dsh 收进模板 $TPL"
  cp -a /root/.dsh "$TPL"
  rm -rf /root/.dsh
fi
mkdir -p "$TPL"
# 默认工作清单：图片 = Qwen-Image 2.1（覆盖代码默认的 FLUX），视频 = H3（唯一家族）
cat > "$TPL/dsh-short-video-studio.json" <<'JSON'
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
JSON
svs_log "模板就绪: $TPL"
