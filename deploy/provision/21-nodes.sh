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

# ---- Open-H3-Regenerate：pin 到 IC 分支 + 打入 IC 采样适配补丁 ----
# upstream main 还没有 IC 采样集成（PR #6/#7 未合并）：条件节点在 IC 分支上，HyperFlow endpoint
# 适配器与 IC sigma 网格在 deploy/comfyui-nodes/openh3-ic/ic_adapter.py（本仓库维护）。
OH3="$SVS_COMFY_DIR/custom_nodes/ComfyUI-Open-H3-Regenerate"
OH3_IC_REF="${SVS_OPENH3_IC_REF:-clawcus/t4-ship-ic-example-workflows-pinned-weight}"
OH3_IC_SHA="${SVS_OPENH3_IC_SHA:-e86e3aac3354}"
if [ -d "$OH3/.git" ]; then
  if git -C "$OH3" fetch -q --depth 1 origin "refs/heads/$OH3_IC_REF:refs/remotes/origin/ic-t4" 2>/dev/null; then
    git -C "$OH3" checkout -q -B svs-ic origin/ic-t4 2>/dev/null \
      || git -C "$OH3" checkout -q -B svs-ic "$OH3_IC_SHA" 2>/dev/null || true
    svs_log "Open-H3-Regenerate pinned: $(git -C "$OH3" rev-parse --short HEAD)（IC 分支）"
    "$SVS_PY" - "$VERS" "$OH3" <<'PY'
import json, subprocess, sys
p, dst = sys.argv[1:3]
d = json.load(open(p)) if __import__('os').path.exists(p) else {}
d.setdefault('custom_nodes', {}).setdefault('ComfyUI-Open-H3-Regenerate', {})['commit'] = \
    subprocess.check_output(['git', '-C', dst, 'rev-parse', 'HEAD']).decode().strip()
d['custom_nodes']['ComfyUI-Open-H3-Regenerate']['ic_branch'] = True
json.dump(d, open(p, 'w'), indent=2, ensure_ascii=False)
PY
  else
    svs_log "  ⚠ Open-H3-Regenerate IC 分支 fetch 失败（保持已有 HEAD）"
  fi
  IC_ADAPTER="$SVS_REPO_DIR/deploy/comfyui-nodes/openh3-ic/ic_adapter.py"
  if [ -f "$IC_ADAPTER" ]; then
    cp "$IC_ADAPTER" "$OH3/ic_adapter.py"
    if ! grep -q "ic_adapter" "$OH3/__init__.py"; then
      cat >> "$OH3/__init__.py" <<'PY'

from .ic_adapter import NODE_CLASS_MAPPINGS as IC_ADAPTER_NODES, NODE_DISPLAY_NAME_MAPPINGS as IC_ADAPTER_NAMES

NODE_CLASS_MAPPINGS.update(IC_ADAPTER_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(IC_ADAPTER_NAMES)
PY
    fi
    svs_log "Open-H3 IC 适配节点已打入: ic_adapter.py"
  else
    svs_log "  ⚠ 未找到 deploy/comfyui-nodes/openh3-ic/ic_adapter.py（IC 能力会缺节点）"
  fi
fi
