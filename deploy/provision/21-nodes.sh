#!/usr/bin/env bash
# 21-nodes.sh — 5 个第三方节点包（全部要装；各自 pin 到 clone 时的 HEAD 并记录）
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
mkdir -p "$SVS_COMFY_DIR/custom_nodes" "$SVS_STACK_DIR"
VERS="$SVS_STACK_DIR/versions.json"
[ -f "$VERS" ] || echo '{}' > "$VERS"
for url in "${SVS_NODES[@]}"; do
  name="$(basename "$url")"
  dst="$SVS_COMFY_DIR/custom_nodes/$name"
  if [ -d "$dst/.git" ]; then
    svs_log "节点已存在: $name"
  else
    svs_log "clone 节点: $name"
    git clone -q --depth 1 "$url" "$dst"
  fi
  sha="$(git -C "$dst" rev-parse HEAD)"
  "$SVS_PY" - "$VERS" "$name" "$url" "$sha" <<'PY'
import json,sys
p,name,url,sha=sys.argv[1:5]
d=json.load(open(p)) if __import__('os').path.exists(p) else {}
d.setdefault('custom_nodes',{})[name]={"url":url,"commit":sha}
json.dump(d,open(p,'w'),indent=2,ensure_ascii=False)
PY
  # 若节点带 requirements，装之（剔除 torch 行）
  if [ -f "$dst/requirements.txt" ]; then
    svs_log "  节点依赖: $name/requirements.txt"
    grep -viE '^(torch|torchvision)[[:space:]]*$' "$dst/requirements.txt" > /tmp/svs-node-req.txt || true
    [ -s /tmp/svs-node-req.txt ] && env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY $SVS_PIP install -q --no-cache-dir -r /tmp/svs-node-req.txt || true
  fi
done
svs_log "节点安装完成（重启 ComfyUI 后才注册）"
