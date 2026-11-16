#!/usr/bin/env bash
# 11-node.sh — Node 22 到 /opt/dsh/node（不污染系统 node）
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
if [ -x "$SVS_NODE_DIR/bin/node" ] && "$SVS_NODE_DIR/bin/node" -v | grep -q '^v22'; then
  svs_log "node 已存在: $("$SVS_NODE_DIR/bin/node" -v)"; exit 0
fi
mkdir -p /opt/dsh
svs_log "下载 Node v$SVS_NODE_VER"
cd /tmp
curl -fsSL -o node.tar.xz "https://npmmirror.com/mirrors/node/v${SVS_NODE_VER}/node-v${SVS_NODE_VER}-linux-x64.tar.xz"
tar -xf node.tar.xz
rm -rf "$SVS_NODE_DIR"; mv "node-v${SVS_NODE_VER}-linux-x64" "$SVS_NODE_DIR"
rm -f node.tar.xz
export PATH="$SVS_NODE_DIR/bin:$PATH"
"$SVS_NODE_DIR/bin/node" -v
"$SVS_NODE_DIR/bin/npm" config set registry https://registry.npmmirror.com --location=global
echo "npm registry = $("$SVS_NODE_DIR/bin/npm" config get registry)"
"$SVS_NODE_DIR/bin/npm" --version
svs_log "node installed: $SVS_NODE_DIR/bin/node -v"
