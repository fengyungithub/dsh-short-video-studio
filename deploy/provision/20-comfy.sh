#!/usr/bin/env bash
# 20-comfy.sh — ComfyUI 安装（git clone tag，走学术加速；实测 19s/65MB）
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
STAMP="$SVS_COMFY_DIR/.svs-tag"
WANT="$SVS_COMFY_TAG"
if [ -n "$SVS_COMFY_REF" ]; then WANT="sha:$SVS_COMFY_REF"; fi

if [ -d "$SVS_COMFY_DIR" ] && [ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$WANT" ]; then
  svs_log "ComfyUI 已是 $WANT，跳过"
else
  svs_log "clone ComfyUI ($WANT)  [proxy=${https_proxy:-none}]"
  rm -rf "$SVS_COMFY_DIR"
  if [ -n "$SVS_COMFY_REF" ]; then
    git clone -q --filter=blob:none --no-checkout https://github.com/comfyanonymous/ComfyUI.git "$SVS_COMFY_DIR"
    git -C "$SVS_COMFY_DIR" fetch -q --depth 1 origin "$SVS_COMFY_REF"
    git -C "$SVS_COMFY_DIR" checkout -q FETCH_HEAD
  else
    git clone -q --depth 1 --branch "$SVS_COMFY_TAG" https://github.com/comfyanonymous/ComfyUI.git "$SVS_COMFY_DIR"
  fi
  echo "$WANT" > "$STAMP"
fi
SHA="$(git -C "$SVS_COMFY_DIR" rev-parse HEAD)"
echo "$SHA" > "$SVS_COMFY_DIR/.svs-commit"
svs_log "ComfyUI@$SHA（$WANT）就绪"
# 核心节点自检（缺了就别往下装）
for k in RelayVSRConditioning FrameInterpolate MiniMaxMusic3TextEncode TextEncodeQwenImage21 MiniMaxH3ReferenceToVideo; do
  grep -rq "$k" "$SVS_COMFY_DIR/comfy_extras" "$SVS_COMFY_DIR/nodes.py" 2>/dev/null || svs_die "ComfyUI 缺核心节点 $k（tag 太旧？）"
done

# 依赖：剔除 torch/torchvision（基础镜像已有），约束 torch 不被升级
constraints=/tmp/svs-constraints.txt
# torch 固定；scipy 钉到已验证版本，避免 0.5 核上回溯几十个版本（实测解析 3–5 分钟）
printf 'torch==%s\nscipy==1.18.1\n' "$SVS_TORCH_PIN" > "$constraints"
grep -viE '^(torch|torchvision)[[:space:]]*$' "$SVS_COMFY_DIR/requirements.txt" > /tmp/svs-comfy-req.txt
# 模板/文档包（media-assets 很大，只服务"模板浏览器"）默认跳过；要 UI 模板时 SVS_SKIP_TEMPLATES=0
if [ "${SVS_SKIP_TEMPLATES:-1}" = "1" ]; then
  grep -viE '^comfyui-(workflow-templates|embedded-docs)' /tmp/svs-comfy-req.txt > /tmp/svs-comfy-req2.txt
  mv /tmp/svs-comfy-req2.txt /tmp/svs-comfy-req.txt
  svs_log "跳过 comfyui-workflow-templates / embedded-docs（省 ~数百 MB）"
fi
svs_log "pip install ComfyUI requirements（不含 torch/torchvision，约束 torch==$SVS_TORCH_PIN；pip 直连国内源）"
# pip 走国内镜像，必须绕开学术加速代理（实测：直连 11.6MB/s，走代理会卡住）
env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY \
  $SVS_PIP install -q --no-cache-dir -c "$constraints" -r /tmp/svs-comfy-req.txt
env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY \
  $SVS_PIP install -q --no-cache-dir --no-deps torchvision 2>/dev/null || true
env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY \
  $SVS_PIP install -q --no-cache-dir --no-deps "comfy-kitchen==$SVS_KITCHEN_VER" 2>/dev/null || true
svs_log "comfy deps done"
