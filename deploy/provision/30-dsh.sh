#!/usr/bin/env bash
# 30-dsh.sh — 全局装 DSH + 本插件（写入 /root/.dsh，随后由 31 移到模板）
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
export PATH="$SVS_NODE_DIR/bin:$PATH"
svs_log "npm i -g @deepseek-ai/dsh@$SVS_DSH_VER"
npm i -g --silent "@deepseek-ai/dsh@$SVS_DSH_VER"
dsh --version 2>/dev/null || true
svs_log "dsh plugin --profile web add dsh-short-video-studio@$SVS_PLUGIN_VER"
dsh plugin --profile web add "dsh-short-video-studio@$SVS_PLUGIN_VER" 2>&1 | tail -5
svs_log "dsh/plugin 安装完成"
