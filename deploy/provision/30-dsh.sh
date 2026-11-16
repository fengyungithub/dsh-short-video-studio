#!/usr/bin/env bash
# 30-dsh.sh — 全局装 DSH + 本插件（npm 走 npmmirror 直连；学术加速代理会 MITM 证书，必须绕开）
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
export PATH="$SVS_NODE_DIR/bin:$PATH"
export no_proxy="${no_proxy:+$no_proxy,}npmmirror.com,registry.npmmirror.com,cdn.npmmirror.com"
npm config set registry https://registry.npmmirror.com --location=global
svs_log "npm registry = $(npm config get registry)"
if ! command -v dsh >/dev/null 2>&1; then
  svs_log "npm i -g @deepseek-ai/dsh@$SVS_DSH_VER"
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY \
    npm i -g --no-audit --no-fund "@deepseek-ai/dsh@$SVS_DSH_VER"
fi
command -v dsh >/dev/null || svs_die "dsh 未安装成功"
svs_log "dsh $(dsh --version 2>/dev/null | head -1)"
# DSH 的插件管理器会 spawn pnpm；镜像里没有，先装
if ! command -v pnpm >/dev/null 2>&1; then
  svs_log "npm i -g pnpm（dsh plugin 依赖）"
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY \
    npm i -g --no-audit --no-fund pnpm
fi
pnpm config set registry https://registry.npmmirror.com >/dev/null 2>&1 || true
svs_log "pnpm $(pnpm --version 2>/dev/null)"
if ! dsh plugin --profile web list 2>/dev/null | grep -q dsh-short-video-studio; then
  svs_log "dsh plugin --profile web add dsh-short-video-studio@$SVS_PLUGIN_VER"
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY \
    dsh plugin --profile web add "dsh-short-video-studio@$SVS_PLUGIN_VER" 2>&1 | tail -5
fi
svs_log "dsh/plugin 安装完成"
