#!/usr/bin/env bash
# build-all.sh — 在 AutoDL 实例里顺序执行（失败即停，计时）
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/00-env.sh"
svs_need_root
LOG="$SVS_STACK_DIR/build.log"; mkdir -p "$SVS_STACK_DIR"
run(){ name="$1"; shift; svs_log ">>> $name"; s=$(date +%s); ( "$@" ) 2>&1 | tee -a "$LOG"; e=$(date +%s); svs_log "<<< $name $((e-s))s"; }
run preflight      bash "$HERE/01-preflight.sh"
run system         bash "$HERE/10-system.sh"
run node           bash "$HERE/11-node.sh"
run comfyui        bash "$HERE/20-comfy.sh"
run custom_nodes   bash "$HERE/21-nodes.sh"
run model_paths    bash "$HERE/22-model-paths.sh"
run sources        bash "$HERE/23-sources.sh"
run dsh            bash "$HERE/30-dsh.sh"
run home_default   bash "$HERE/31-home-default.sh"
run workspace      bash "$HERE/32-workspace.sh"
run runtime        bash "$HERE/40-runtime.sh"
run cleanup        bash "$HERE/90-cleanup.sh"
run verify         bash "$HERE/99-verify.sh"
svs_log "全部完成。下一步：bash /root/start.sh，然后保存镜像。"
