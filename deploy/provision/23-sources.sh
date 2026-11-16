#!/usr/bin/env bash
# 23-sources.sh — GPL 对应源码与许可证（ComfyUI 是 GPL-3.0）
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
mkdir -p "$SVS_SRC_DIR" "$SVS_STACK_DIR/LICENSES"
cd "$SVS_SRC_DIR"
sha="$(cat "$SVS_COMFY_DIR/.svs-commit" 2>/dev/null || git -C "$SVS_COMFY_DIR" rev-parse HEAD)"
if [ ! -f "comfyui-$sha.tar.gz" ]; then
  if [ -d "$SVS_COMFY_DIR/.git" ]; then
    git -C "$SVS_COMFY_DIR" archive --format=tar.gz -o "$SVS_SRC_DIR/comfyui-$sha.tar.gz" HEAD
  else
    tar -czf "$SVS_SRC_DIR/comfyui-$sha.tar.gz" -C "$SVS_COMFY_DIR" --exclude=.svs-commit .
  fi
fi
cp "$SVS_COMFY_DIR/LICENSE" "$SVS_STACK_DIR/LICENSES/ComfyUI-GPL-3.0.txt"
# 第三方节点源码 + 许可
for url in "${SVS_NODES[@]}"; do
  name="$(basename "$url")"; d="$SVS_COMFY_DIR/custom_nodes/$name"
  [ -d "$d" ] || continue
  nsha="$(git -C "$d" rev-parse HEAD)"
  [ -f "$name-$nsha.tar.gz" ] || git -C "$d" archive --format=tar.gz -o "$SVS_SRC_DIR/$name-$nsha.tar.gz" HEAD
  for f in LICENSE LICENSE.txt LICENSE.md COPYING; do [ -f "$d/$f" ] && cp "$d/$f" "$SVS_STACK_DIR/LICENSES/$name-$f"; done
done
svs_log "源码 tarball: $(du -sh "$SVS_SRC_DIR" | cut -f1)；许可目录: $SVS_STACK_DIR/LICENSES"
