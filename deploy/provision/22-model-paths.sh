#!/usr/bin/env bash
# 22-model-paths.sh — 权重目录指向数据盘（extra_model_paths.yaml）
set -euo pipefail
. "$(dirname "$0")/00-env.sh"
svs_need_root
mkdir -p "$SVS_DATA_DIR"/models/{diffusion_models,text_encoders,vae,loras,checkpoints,pdd_acc,latent_upscale_models,frame_interpolation,upscale_models}
cat > "$SVS_COMFY_DIR/extra_model_paths.yaml" <<YAML
# 由 deploy/provision/22-model-paths.sh 生成
dsh_svs:
    base_path: $SVS_DATA_DIR/models
    diffusion_models: diffusion_models
    text_encoders: text_encoders
    clip: text_encoders
    vae: vae
    loras: loras
    checkpoints: checkpoints
    pdd_acc: pdd_acc
    latent_upscale_models: latent_upscale_models
    frame_interpolation: frame_interpolation
    upscale_models: upscale_models
YAML
svs_log "extra_model_paths.yaml -> $SVS_DATA_DIR/models"
