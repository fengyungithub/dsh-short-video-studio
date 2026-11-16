#!/usr/bin/env bash
# 99-verify.sh — 构建后自检（Art 审核 + 回归都用它）
set -uo pipefail
. "$(dirname "$0")/00-env.sh"
PASS=0; FAIL=0
ok(){ printf '  \033[32mPASS\033[0m %s\n' "$*"; PASS=$((PASS+1)); }
no(){ printf '  \033[31mFAIL\033[0m %s\n' "$*"; FAIL=$((FAIL+1)); }
svs_log "1) Python / torch / int8 内核"
"$SVS_PY" - <<'PY' && ok "torch + comfy-kitchen + int8_linear 签名" || no "torch/comfy-kitchen"
import torch, inspect
print("  torch", torch.__version__, "cuda", torch.version.cuda, "avail", torch.cuda.is_available())
import comfy_kitchen as ck
sig = inspect.signature(ck.int8_linear)
assert "input_act_weight" in sig.parameters, "int8_linear 缺 input_act_weight"
print("  comfy-kitchen int8_linear OK")
PY
svs_log "2) ComfyUI 与节点"
[ -d "$SVS_COMFY_DIR" ] && ok "ComfyUI 存在 $(cat "$SVS_COMFY_DIR/.svs-commit" 2>/dev/null | cut -c1-12)" || no "ComfyUI 缺失"
for url in "${SVS_NODES[@]}"; do
  n="$(basename "$url")"; [ -d "$SVS_COMFY_DIR/custom_nodes/$n" ] && ok "节点 $n" || no "节点缺失 $n"
done
svs_log "3) 静态能力矩阵（不依赖 ComfyUI 起服务）"
WF_ROOT="$SVS_REPO_DIR"
[ -d "$WF_ROOT/workflows" ] || WF_ROOT="$SVS_NODE_DIR/lib/node_modules/dsh-short-video-studio"
[ -d "$WF_ROOT/workflows" ] || WF_ROOT="/root/.dsh/profiles/web/node_modules/dsh-short-video-studio"
if [ -d "$WF_ROOT/workflows" ]; then
  "$SVS_NODE_DIR/bin/node" "$SVS_STACK_DIR/bin/verify-capabilities.mjs" --repo "$WF_ROOT" --static && ok "能力矩阵（静态，$WF_ROOT）" || no "能力矩阵（静态）"
else
  echo "  SKIP 未找到 workflows（既无 $SVS_REPO_DIR 也无 npm 全局插件）"
fi
svs_log "4) DSH"
if [ -x "$SVS_NODE_DIR/bin/dsh" ]; then ok "dsh $("$SVS_NODE_DIR/bin/dsh" --version 2>/dev/null | head -1)"; else no "dsh 未安装"; fi
[ -d "$SVS_STACK_DIR/home.default/.dsh" ] && ok "DSH home 模板" || no "DSH home 模板缺失"
svs_log "5) 磁盘（注意：镜像体积要看保存后的 image_size，不看 df）"
df -h / | tail -1
for d in "$SVS_CONDA_ROOT" "$SVS_COMFY_DIR" "$SVS_STACK_DIR" "$SVS_NODE_DIR" /opt/src; do [ -e "$d" ] && du -sh "$d" 2>/dev/null; done
svs_log "6) 运行时文件"
for f in "$SVS_STACK_DIR/bin/svs-start" "$SVS_STACK_DIR/dsh-front.mjs" /root/start.sh /etc/autodl.sh; do [ -e "$f" ] && ok "存在 $f" || no "缺失 $f"; done
printf '\n==== 结果：PASS=%d FAIL=%d ====\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
