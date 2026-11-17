#!/usr/bin/env bash
# svs-start — 拓扑（2026-11-16 用户指定）：
#   6006 (0.0.0.0) = DSH 画布（dsh-front 代做 token 交换；浏览器不需要 token）
#   6008 (0.0.0.0) = ComfyUI Web（无鉴权，直接暴露）
#   8080 (127.0.0.1) = DSH 内部监听；3090 = weightsd（仅本机）
# 用法：svs-start [--stop|--status|--restart <pat>]
set -u
SVS_STACK_DIR="${SVS_STACK_DIR:-/opt/dsh-svs}"
SVS_DATA_DIR="${SVS_DATA_DIR:-/root/autodl-tmp/dsh-svs}"
case "$SVS_DATA_DIR" in /*) ;; *) SVS_DATA_DIR="/$SVS_DATA_DIR" ;; esac
SVS_PY="${SVS_PY:-/root/miniconda3/bin/python}"
SVS_COMFY_DIR="${SVS_COMFY_DIR:-/root/ComfyUI}"
SVS_NODE_DIR="${SVS_NODE_DIR:-/opt/dsh/node}"
SVS_COMFY_PORT="${SVS_COMFY_PORT:-8188}"          # ComfyUI 内部（127.0.0.1）
SVS_COMFY_PUBLIC_PORT="${SVS_COMFY_PUBLIC_PORT:-6008}"  # 网关对外 ComfyUI
SVS_DSH_PORT="${SVS_DSH_PORT:-8080}"              # DSH 内部（127.0.0.1）
SVS_DSH_PUBLIC_PORT="${SVS_DSH_PUBLIC_PORT:-6006}"      # 网关对外 DSH
SVS_WEIGHTS_PORT="${SVS_WEIGHTS_PORT:-3090}"
LOGS="$SVS_DATA_DIR/logs"
DSH_TOKEN_FILE="$SVS_DATA_DIR/dsh.token"

# 防并发启动（.bashrc 守卫 + 手动可能同时触发）
if command -v flock >/dev/null 2>&1; then
  exec 9>/tmp/svs-start.lock
  flock -n 9 || { echo "[skip] 另一个 start.sh 正在运行"; exit 0; }
fi

mkdir -p "$LOGS" "$SVS_DATA_DIR"/{models,workspace/comfy-output,downloads,home}
WS_DIR="${SVS_WORKSPACE_DIR:-/root/autodl-tmp/workspace}/deepseek-harness/default-workspace"
mkdir -p "$WS_DIR"
[ -f "$WS_DIR/README.md" ] || printf '# DSH 默认工作区\n\n这是镜像内置的 DeepSeek Harness 工作区：会话产物、画布导出、脚本默认落在这里。\n\n- 工作区根：%s\n- 想换目录：设置页 → 工作区，或用文件夹选择器添加新工作区\n' "$WS_DIR" > "$WS_DIR/README.md"
DSH_HOME_LINK="$SVS_DATA_DIR/home/.dsh"
mkdir -p "$SVS_DATA_DIR/home"
if [ ! -d "$DSH_HOME_LINK" ]; then
  if [ -d "$SVS_STACK_DIR/home.default/.dsh" ]; then cp -a "$SVS_STACK_DIR/home.default/.dsh" "$DSH_HOME_LINK"; else mkdir -p "$DSH_HOME_LINK"; fi
fi
if [ ! -L /root/.dsh ] || [ ! -e /root/.dsh ] || [ "$(readlink /root/.dsh)" != "$DSH_HOME_LINK" ]; then
  rm -f /root/.dsh
  ln -sfn "$DSH_HOME_LINK" /root/.dsh
fi
[ -x /root/start.sh ] || { printf '#!/usr/bin/env bash\nexec bash %s/bin/svs-start "$@"\n' "$SVS_STACK_DIR" > /root/start.sh; chmod +x /root/start.sh; }

is_up(){ pgrep -f "$1" >/dev/null 2>&1; }
start(){ local name=$1 pat=$2; shift 2; if is_up "$pat"; then echo "[skip] $name"; return 0; fi; nohup setsid "$@" >>"$LOGS/$name.log" 2>&1 & echo "[ok] $name pid=$!"; }
wait_http(){ local url=$1 secs=${2:-60} want=${3:-200} i=0; while [ $i -lt "$secs" ]; do code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$url" || true); [ "$code" = "$want" ] && { echo "[ready] $url -> $code"; return 0; }; sleep 1; i=$((i+1)); done; echo "[warn] $url 未在 ${secs}s 内返回 $want（当前 ${code:-none}）"; return 1; }

case "${1:-}" in
  --stop)
    for pat in "ComfyUI/main.py" "lib/bin.js web" "dsh-svs/gateway" "dsh-svs/weightsd"; do pkill -f "$pat" 2>/dev/null && echo "[stop] $pat"; done
    exit 0;;
  --status) exec "$SVS_STACK_DIR/bin/svs-status";;
  --restart) shift; pkill -f "$1" 2>/dev/null; sleep 1; exec "$0";;
esac

# 平台公共库可用时优先软链（零下载；普通实例无此挂载会自动跳过）
if [ -x "$SVS_PY" ] && [ -f "$SVS_STACK_DIR/bin/link-from-library.py" ]; then
  "$SVS_PY" "$SVS_STACK_DIR/bin/link-from-library.py" >>"$LOGS/library.log" 2>&1 || true
fi

export PATH="$SVS_NODE_DIR/bin:$PATH"
# profile 的 @deepseek-ai/* 指回 host 同一份（防 dsh-app-boot 双实例 → profile reload 报 root Include）
[ -x "$SVS_STACK_DIR/bin/link-profile.sh" ] && "$SVS_STACK_DIR/bin/link-profile.sh" >>"$LOGS/library.log" 2>&1 || true

# 清理残留 DSH：只在「8080 不健康」时做，避免把正在跑会话的 DSH 杀掉
DSH_HEALTHY=0
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$SVS_DSH_PORT/" || true)
[ "$code" = "401" ] && DSH_HEALTHY=1
if [ "$DSH_HEALTHY" = "0" ]; then
  for p in $(pgrep -f "lib/bin.js web" 2>/dev/null); do kill "$p" 2>/dev/null; done
  sleep 1
fi

# 无卡模式（无 CUDA）时 ComfyUI 必须显式 --cpu
CUDA_OK=$("$SVS_PY" -c "import torch;print(1 if torch.cuda.is_available() else 0)" 2>/dev/null || echo 0)
COMFY_CPU_FLAG=""; [ "$CUDA_OK" = "0" ] && { COMFY_CPU_FLAG="--cpu"; echo "[info] 未检测到 CUDA，ComfyUI 以 --cpu 启动"; }

start comfyui "ComfyUI/main.py" "$SVS_PY" "$SVS_COMFY_DIR/main.py" $COMFY_CPU_FLAG \
  --listen 127.0.0.1 --port "$SVS_COMFY_PORT" \
  --extra-model-paths-config "$SVS_COMFY_DIR/extra_model_paths.yaml" \
  --output-directory "$SVS_DATA_DIR/workspace/comfy-output"
if [ "$DSH_HEALTHY" = "1" ]; then echo "[skip] dsh（已在运行）"; else
  DSH_PATCH_ARGS=()
  [ -f "$SVS_STACK_DIR/defaults/workspace.patch.yml" ] && DSH_PATCH_ARGS=(--patch "$SVS_STACK_DIR/defaults/workspace.patch.yml")
  start dsh      "dsh/lib/bin.js" "$SVS_NODE_DIR/bin/dsh" --profile web "${DSH_PATCH_ARGS[@]}" --port "$SVS_DSH_PORT" --no-open
fi
[ -f "$SVS_STACK_DIR/weightsd.mjs" ] && start weightsd "dsh-svs/weightsd" "$SVS_NODE_DIR/bin/node" "$SVS_STACK_DIR/weightsd.mjs" --port "$SVS_WEIGHTS_PORT"

# 从 DSH 日志里抓 launch token，交给 dsh-front 代做 cookie 交换
rm -f "$DSH_TOKEN_FILE"
# 用 303 校验出「当前进程真正有效」的 token（日志里可能残留旧进程的 token）
for i in $(seq 1 60); do
  for tok in $(grep -h "dsh web:" "$LOGS/dsh.log" 2>/dev/null | sed 's/.*token=//' | tail -5); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$SVS_DSH_PORT/?token=$tok" || true)
    if [ "$code" = "303" ] || [ "$code" = "302" ]; then
      printf '%s' "$tok" > "$DSH_TOKEN_FILE"; chmod 600 "$DSH_TOKEN_FILE"; break 2
    fi
  done
  sleep 1
done
[ -s "$DSH_TOKEN_FILE" ] || echo "[warn] 未抓到 DSH launch token，6006 可能 502"
start gateway "dsh-svs/gateway" "$SVS_NODE_DIR/bin/node" "$SVS_STACK_DIR/gateway.mjs" \
  --dsh-port "$SVS_DSH_PUBLIC_PORT" --dsh-upstream "127.0.0.1:$SVS_DSH_PORT" \
  --comfy-port "$SVS_COMFY_PUBLIC_PORT" --comfy-upstream "127.0.0.1:$SVS_COMFY_PORT" \
  --token-file "$DSH_TOKEN_FILE" --token-log "$LOGS/dsh.log"

sleep 2
wait_http "http://127.0.0.1:$SVS_COMFY_PUBLIC_PORT/system_stats" 120 200
wait_http "http://127.0.0.1:$SVS_DSH_PUBLIC_PORT/" 30 200
echo
echo "➜ 6006 = DSH 画布（网关，无 token）：<控制台 6006 地址>/"
echo "➜ 6008 = ComfyUI Web（网关，无鉴权）：<控制台 6008 地址>/"
echo "➜ 本机自检：bash /root/status.sh"
