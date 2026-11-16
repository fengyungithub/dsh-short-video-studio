#!/usr/bin/env bash
# 20-comfy.sh — ComfyUI@pin + 依赖（不重装 torch）
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
if [ -d "$SVS_COMFY_DIR/.git" ]; then
  svs_log "ComfyUI 已存在，校验 commit"
  git -C "$SVS_COMFY_DIR" cat-file -e "$SVS_COMFY_REF^{commit}" 2>/dev/null || git -C "$SVS_COMFY_DIR" fetch -q --depth 1 origin "$SVS_COMFY_REF"
  git -C "$SVS_COMFY_DIR" checkout -q "$SVS_COMFY_REF"
else
  svs_log "clone ComfyUI@$SVS_COMFY_REF"
  mkdir -p "$SVS_COMFY_DIR"
  git -C "$SVS_COMFY_DIR" init -q
  git -C "$SVS_COMFY_DIR" remote add origin https://github.com/comfyanonymous/ComfyUI.git
  git -C "$SVS_COMFY_DIR" fetch -q --depth 1 origin "$SVS_COMFY_REF"
  git -C "$SVS_COMFY_DIR" checkout -q FETCH_HEAD
fi
svs_log "ComfyUI HEAD: $(git -C "$SVS_COMFY_DIR" rev-parse HEAD)"

# 装依赖：剔除 torch/torchvision（基础镜像已有），加约束防止被升级
constraints=/tmp/svs-constraints.txt
printf 'torch==%s\n' "$SVS_TORCH_PIN" > "$constraints"
grep -viE '^(torch|torchvision)[[:space:]]*$' "$SVS_COMFY_DIR/requirements.txt" > /tmp/svs-comfy-req.txt
# 注：保留 torchsde（小包，依赖已装的 torch）
svs_log "pip install ComfyUI requirements（不含 torch/torchvision，约束 torch==$SVS_TORCH_PIN）"
$SVS_PIP install -q --no-cache-dir -c "$constraints" -r /tmp/svs-comfy-req.txt
# torchvision：ComfyUI 部分节点会 import；装一个 no-deps 的兼容版本（失败不阻塞）
$SVS_PIP install -q --no-cache-dir --no-deps torchvision 2>/dev/null || true
$SVS_PIP install -q --no-cache-dir --no-deps "comfy-kitchen==$SVS_KITCHEN_VER" 2>/dev/null || true
svs_log "comfy deps done"
