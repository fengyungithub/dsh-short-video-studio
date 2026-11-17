#!/usr/bin/env bash
# 32-workspace.sh — 镜像内置默认工作区目录 + 让 DSH 首次加载自动进入它。
# 原理：workspace-controller 的 initializeDefault() 在无工作区时由 Web UI 自动调用；
# 容器没有 xdg-user-dir，必须显式给 documentsDirectory，默认目录 = <dir>/deepseek-harness/default-workspace。
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
WS="${SVS_WORKSPACE_DIR:-/root/autodl-tmp/workspace}"
mkdir -p "$WS/deepseek-harness/default-workspace"
cat > "$WS/deepseek-harness/default-workspace/README.md" <<'MD'
# DSH 默认工作区

这是镜像内置的 DeepSeek Harness 工作区。会话里生成的文件、画布导出、脚本都默认落在这里，
重启/换内核不会清空（数据盘实例上位于数据盘）。

- 工作区根：`/root/autodl-tmp/workspace/deepseek-harness/default-workspace`
- 想换目录：设置页 → 工作区，或直接用文件夹选择器添加新工作区
MD
mkdir -p "$SVS_STACK_DIR/defaults"
cat > "$SVS_STACK_DIR/defaults/workspace.patch.yml" <<'YML'
# Your patch layer for this dsh profile, applied after every bundle layer.
# a top-level YAML array of loader patch entries (id-targeted config
# overrides, disables, and insert lists; !!js expressions allowed).

# 容器内没有 xdg-user-dir：显式指定 Documents 目录，让首次加载能自动创建默认工作区
- id: workspace-controller
  config:
    documentsDirectory: /root/autodl-tmp/workspace
YML
svs_log "默认工作区: $WS/deepseek-harness/default-workspace（overlay: $SVS_STACK_DIR/defaults/workspace.patch.yml）"
