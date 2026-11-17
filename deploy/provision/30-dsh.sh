#!/usr/bin/env bash
# 30-dsh.sh — 安装官方 @deepseek-ai/dsh + 本插件（不改任何 DSH 源码）
# 注意：① DSH 要求 Node ≥24.9（镜像用 24.19）；② 本机 npm 对 @deepseek-ai/* 作用域包解包异常
#       （只建 node_modules 不落 package.json），因此改用 pnpm 本地安装 + 包装脚本。
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
export PATH="$SVS_NODE_DIR/bin:$PATH"
export no_proxy="${no_proxy:+$no_proxy,}npmmirror.com,registry.npmmirror.com,cdn.npmmirror.com"
npm config set registry https://registry.npmmirror.com --location=global

if ! command -v pnpm >/dev/null 2>&1; then
  svs_log "npm i -g pnpm"
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY npm i -g --no-audit --no-fund pnpm
fi
pnpm config set registry https://registry.npmmirror.com >/dev/null 2>&1 || true

DSH_ROOT="${SVS_DSH_DIR:-/opt/dsh/dsh}"
mkdir -p "$DSH_ROOT"
printf %s '{"name":"dsh-runtime","private":true,"dependencies":{"@deepseek-ai/dsh":"'"$SVS_DSH_VER"'"}}' > "$DSH_ROOT/package.json"
svs_log "pnpm i --prod（官方 @deepseek-ai/dsh@$SVS_DSH_VER）"
( cd "$DSH_ROOT" && env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY pnpm i --prod )
cat > "$SVS_NODE_DIR/bin/dsh" <<WRAP
#!/bin/sh
exec $SVS_NODE_DIR/bin/node $DSH_ROOT/node_modules/@deepseek-ai/dsh/lib/bin.js "\$@"
WRAP
chmod +x "$SVS_NODE_DIR/bin/dsh"
svs_log "dsh $(dsh --version 2>/dev/null | head -1)"
if ! dsh plugin --profile web list 2>/dev/null | grep -q dsh-short-video-studio; then
  svs_log "dsh plugin --profile web add dsh-short-video-studio@$SVS_PLUGIN_VER"
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY \
    dsh plugin --profile web add "dsh-short-video-studio@$SVS_PLUGIN_VER" 2>&1 | tail -5
fi
"$SVS_STACK_DIR/bin/link-profile.sh" 2>/dev/null || \
  SVS_PROFILE_DIR="$HOME/.dsh/profiles/web" SVS_DSH_NM="${SVS_DSH_DIR:-/opt/dsh/dsh3}/node_modules/.pnpm/node_modules" bash "$(dirname "$0")/../runtime/link-profile.sh" || true
svs_log "dsh/plugin 完成"
