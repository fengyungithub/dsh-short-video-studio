#!/usr/bin/env python3
"""link-from-library.py — 把平台公共模型库里的文件软链进 ComfyUI models（零下载）。

实测（2026-11-16）：
- Pro/应用实例上 `/.autodl` -> `/.autodl-model/data`（14TB 模型库，只读）
- 库里同时存在两种路径：仓库结构（Comfy-Org/MiniMax-H3/...）与 md5 分桶（7c/40/26/<md5>）
- 我们默认清单的 12 个文件 + i2v-fast LoRA **全部命中**
用法：link-from-library.py [--lib /.autodl] [--models /root/autodl-tmp/dsh-svs/models] [--dry-run]
退出码：0 表示执行完成（有缺失只打印，不失败）；缺失项由 weightsd 下载兜底。
"""
import argparse, os, sys

# target(相对 models/) -> [候选源（相对 lib），按优先级]
MAP = {
    # H3 核心（仓库结构路径）
    "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors": [
        "Comfy-Org/MiniMax-H3/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
        "7c/40/26/7c4026516e59abf14c6d2eea96f5b64d",
    ],
    "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors": [
        "Comfy-Org/MiniMax-H3/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    ],
    "text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors": [
        "Comfy-Org/MiniMax-H3/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    ],
    "vae/minimax_h3_video_vae_fp16.safetensors": [
        "Comfy-Org/MiniMax-H3/vae/minimax_h3_video_vae_fp16.safetensors",
    ],
    "vae/minimax_h3_audio_vae_fp32.safetensors": [
        "Comfy-Org/MiniMax-H3/vae/minimax_h3_audio_vae_fp32.safetensors",
    ],
    # Qwen-Image 2.1（用户上传，md5 分桶）
    "diffusion_models/qwen_image_2.1_int8_convrot.safetensors": [
        "7c/40/26/7c4026516e59abf14c6d2eea96f5b64d",
    ],
    "text_encoders/qwen3vl_8b_int8_convrot.safetensors": [
        "6f/32/f9/6f32f9794879cea9e29830e9262c019c",
    ],
    "vae/qwen_image_2.1_vae_bf16.safetensors": [
        "e9/91/c8/e991c8302f76ed7491244e0a5f0b64db",
    ],
    # H3 turbo LoRA（md5 分桶；含此前"无公开源"的 i2v-fast）
    "loras/minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors": [
        "07/a6/21/07a621b3fa21b234876f867f230dc9fd",
    ],
    "loras/minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors": [
        "77/0c/18/770c18b12a4560787c83d72aeea9b9d6",
    ],
    "loras/minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors": [
        "4b/60/01/4b60019912eca2ffc6f95441c582c3f7",
    ],
    "loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors": [
        "34/96/d1/3496d1ffa7bedbbb2513f541b94dfc27",
    ],
    "loras/minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors": [
        "22/c2/5d/22c25df01d04672b4cce0a80add3a64a",
    ],
}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lib", default=os.environ.get("SVS_LIB_DIR") or "/.autodl")
    ap.add_argument("--models", default=os.environ.get("SVS_DATA_DIR", "/root/autodl-tmp/dsh-svs") + "/models")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    lib = a.lib
    if not os.path.isdir(lib):
        # 兼容：某些形态直接挂 /.autodl-model/data
        alt = "/.autodl-model/data"
        if os.path.isdir(alt):
            lib = alt
        else:
            print(f"[library] 无 {a.lib}（普通实例正常），跳过零下载软链")
            return 0
    linked = skipped = missing = 0
    for target, cands in MAP.items():
        dst = os.path.join(a.models, target)
        if os.path.exists(dst):
            skipped += 1
            continue
        src = next((os.path.join(lib, c) for c in cands if os.path.isfile(os.path.join(lib, c))), None)
        if not src:
            missing += 1
            print(f"[miss] {target}")
            continue
        if a.dry_run:
            print(f"[dry]  {target} <- {src}")
            linked += 1
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        os.symlink(src, dst)
        linked += 1
        print(f"[link] {os.path.getsize(src)/1e9:7.2f}GB {target}")
    print(f"[library] lib={lib} linked={linked} skipped={skipped} missing={missing}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
