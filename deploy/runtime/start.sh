#!/usr/bin/env bash
# svs-start —— 幂等启动：ComfyUI(8188) + DSH(6008) + edge(6006) [+ weightsd(3090) 若装了]
# 用法：svs-start [--stop|--status|--restart <name>|--rotate-token]
set -u
SVS_STACK_DIR="${SVS_STACK_DIR:-/opt/dsh-svs}"
SVS_DATA_DIR="${SVS_DATA_DIR:-/root/autodl-tmp/dsh-svs}"
SVS_PY="${SVS_PY:-/root/miniconda3/bin/python}"
SVS_COMFY_DIR="${SVS_COMFY_DIR:-/root/ComfyUI}"
SVS_NODE_DIR="${SVS_NODE_DIR:-/opt/dsh/node}"
SVS_COMFY_PORT="${SVS_COMFY_PORT:-8188}"
SVS_DSH_PORT="${SVS_DSH_PORT:-6008}"
SVS_EDGE_PORT="${SVS_EDGE_PORT:-6006}"
SVS_WEIGHTS_PORT="${SVS_WEIGHTS_PORT:-3090}"
LOGS="$SVS_DATA_DIR/logs"
TOKEN_FILE="$SVS_DATA_DIR/edge.token"

mkdir -p "$LOGS" "$SVS_DATA_DIR"/{models,workspace/comfy-output,downloads,home}
[ -e /root/.dsh ] || { mkdir -p "$SVS_DATA_DIR/home"; [ -d "$SVS_STACK_DIR/home.default/.dsh" ] && cp -a "$SVS_STACK_DIR/home.default/.dsh" "$SVS_DATA_DIR/home/.dsh" || mkdir -p "$SVS_DATA_DIR/home/.dsh"; }
[ -L /root/.dsh ] || ln -sfn "$SVS_DATA_DIR/home/.dsh" /root/.dsh

is_up(){ pgrep -f "$1" >/dev/null 2>&1; }
start(){ # start <name> <pgrep> <cmd...>
  local name=$1 pat=$2; shift 2
  if is_up "$pat"; then echo "[skip] $name"; return 0; fi
  nohup setsid "$@" >>"$LOGS/$name.log" 2>&1 &
  echo "[ok] $name pid=$!"
}
wait_http(){ # wait_http <url> <secs> <期望码>
  local url=$1 secs=${2:-30} want=${3:-200} i=0
  while [ $i -lt "$secs" ]; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$url" || true)
    [ "$code" = "$want" ] && { echo "[ready] $url -> $code"; return 0; }
    sleep 1; i=$((i+1))
  done
  echo "[warn] $url 未在 ${secs}s 内返回 $want（当前 ${code:-none}）"; return 1
}

case "${1:-}" in
  --stop)
    for pat in "ComfyUI/main.py" "dsh/lib/bin.js web" "dsh-svs/edge" "dsh-svs/weightsd"; do pkill -f "$pat" 2>/dev/null && echo "[stop] $pat"; done
    exit 0;;
  --status) exec "$SVS_STACK_DIR/bin/svs-status";;
  --rotate-token) "$SVS_PY" -c "import secrets;open('$TOKEN_FILE','w').write(secrets.token_urlsafe(24))"; chmod 600 "$TOKEN_FILE"; echo "[ok] token rotated"; pkill -f "dsh-svs/edge" 2>/dev/null; sleep 1; exec "$0";;
  --restart) shift; pkill -f "$1" 2>/dev/null; sleep 1; exec "$0";;
esac

# 平台公共模型库可用时优先软链（零下载；普通实例无此挂载会自动跳过）
if [ -x "$SVS_PY" ] && [ -f "$SVS_STACK_DIR/bin/link-from-library.py" ]; then
  "$SVS_PY" "$SVS_STACK_DIR/bin/link-from-library.py" >>"$LOGS/library.log" 2>&1 || true
fi

[ -f "$TOKEN_FILE" ] || { "$SVS_PY" -c "import secrets;open('$TOKEN_FILE','w').write(secrets.token_urlsafe(24))"; chmod 600 "$TOKEN_FILE"; }

export PATH="$SVS_NODE_DIR/bin:$PATH"
# 无卡模式（无 CUDA）时 ComfyUI 必须显式 --cpu，否则 torch.cuda 初始化直接抛错
CUDA_OK=$("$SVS_PY" -c "import torch;print(1 if torch.cuda.is_available() else 0)" 2>/dev/null || echo 0)
COMFY_CPU_FLAG=""; [ "$CUDA_OK" = "0" ] && { COMFY_CPU_FLAG="--cpu"; echo "[info] 未检测到 CUDA，ComfyUI 以 --cpu 启动"; }
start comfyui  "ComfyUI/main.py" "$SVS_PY" "$SVS_COMFY_DIR/main.py" $COMFY_CPU_FLAG \
  --listen 127.0.0.1 --port "$SVS_COMFY_PORT" \
  --extra-model-paths-config "$SVS_COMFY_DIR/extra_model_paths.yaml" \
  --output-directory "$SVS_DATA_DIR/workspace/comfy-output"
start dsh      "dsh/lib/bin.js web" "$SVS_NODE_DIR/bin/dsh" web --port "$SVS_DSH_PORT" --no-open
[ -f "$SVS_STACK_DIR/weightsd.mjs" ] && start weightsd "dsh-svs/weightsd" "$SVS_NODE_DIR/bin/node" "$SVS_STACK_DIR/weightsd.mjs" --port "$SVS_WEIGHTS_PORT"
start edge     "dsh-svs/edge" "$SVS_NODE_DIR/bin/node" "$SVS_STACK_DIR/edge.mjs" \
  --port "$SVS_EDGE_PORT" --comfy "127.0.0.1:$SVS_COMFY_PORT" --weights "127.0.0.1:$SVS_WEIGHTS_PORT" --token-file "$TOKEN_FILE"

sleep 2
wait_http "http://127.0.0.1:$SVS_COMFY_PORT/system_stats" 90 200
wait_http "http://127.0.0.1:$SVS_EDGE_PORT/" 30 401
grep -m1 "dsh web:" "$LOGS/dsh.log" 2>/dev/null || echo "[info] DSH 入口 URL 见 $LOGS/dsh.log（形如 dsh web: http://…?<token>=…）"
echo
echo "➜ 6008（DSH）：把上面那条 dsh web URL 的主机部分换成控制台「自定义服务」的 6008 地址"
echo "➜ 6006（ComfyUI/权重控制台）：<6006 地址>/?t=$(cat "$TOKEN_FILE" 2>/dev/null)"
echo "➜ 本机自检：bash /root/status.sh"
