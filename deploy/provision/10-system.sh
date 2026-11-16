#!/usr/bin/env bash
# 10-system.sh — 系统包（实测基础镜像没有 ffmpeg/aria2）
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
export DEBIAN_FRONTEND=noninteractive
if command -v ffmpeg >/dev/null && command -v aria2c >/dev/null && command -v jq >/dev/null; then
  svs_log "系统包已存在（ffmpeg/aria2c/jq），跳过 apt"; exit 0
fi
svs_log "apt-get update + 系统包（apt 走镜像直连，显式去代理）"
env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY apt-get update -qq
env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY apt-get install -y -qq --no-install-recommends \
  ffmpeg aria2 git curl ca-certificates jq unzip xz-utils vim tmux rsync \
  build-essential pkg-config libgl1 libglib2.0-0 >/dev/null
ln -sf /usr/share/zoneinfo/Asia/Shanghai /etc/localtime || true
rm -rf /var/lib/apt/lists/*
svs_log "system packages:"; for b in ffmpeg aria2c git curl jq rsync; do printf '  %-8s ' "$b"; command -v "$b" || echo MISSING; done
