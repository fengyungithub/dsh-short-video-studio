#!/usr/bin/env bash
# link-profile.sh — 让 profile 里的 @deepseek-ai/* 指向 host 安装的**同一份**包。
# 原因：dsh-app-boot 的 bootstrapIncludes 是 WeakMap，按**模块实例**隔离；
#   boot（bin.js）用 host 副本、profile 插件/配置页从 profile/node_modules 加载另一副本时，
#   profile reload（装插件/改配置）会抛 "dsh: profile reload requires the root Include entry"。
# 用法：SVS_PROFILE_DIR=... SVS_DSH_NM=... link-profile.sh
set -u
P="${SVS_PROFILE_DIR:-/root/.dsh/profiles/web}/node_modules/@deepseek-ai"
H="${SVS_DSH_NM:-/opt/dsh/dsh3/node_modules/.pnpm/node_modules}/@deepseek-ai"
[ -d "$P" ] && [ -d "$H" ] || exit 0
n=0
for d in "$H"/*; do
  [ -e "$d" ] || continue
  name=$(basename "$d")
  if [ -e "$P/$name" ] && [ ! -L "$P/$name" ]; then
    rm -rf "$P/$name"
    ln -s "$d" "$P/$name"
    n=$((n+1))
  fi
done
echo "[profile-link] linked=$n"
