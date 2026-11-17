#!/usr/bin/env python3
"""link-from-library.py — 把平台公共模型库里的文件软链进 ComfyUI models（零下载）。

实测（2026-11-17）：Pro/应用实例上 `/.autodl` -> `/.autodl-model/data`（14TB 只读库），
库里同时有仓库结构（Comfy-Org/...）与 md5 分桶（7c/40/26/<md5>）两种路径。

覆盖：项目 manifests 用到的 39 个权重中 38 个可零下载（36 精确名 + 2 库内等价改名）；
仅 `loras/sharp_curve_branches.safetensors` 公共库缺失（只影响 open-h3-regenerate-2k* 非默认路径）。
映射来源与明细见 docs/research/autodl/weight-map.md。

用法：link-from-library.py [--lib /.autodl] [--models /root/autodl-tmp/dsh-svs/models] [--dry-run]
退出码：0 表示执行完成（有缺失只打印，不失败）；缺失项由 weightsd 下载兜底。
"""
import argparse, os, sys

# target(相对 models/) -> [候选源（相对 lib），按优先级]
MAP = {
    "diffusion_models/flux2_dev_fp8mixed.safetensors": ["a5/e7/88/a5e788fe261b411093e6595bd73949ad"],
    "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors": ["Comfy-Org/MiniMax-H3/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors"],
    "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors": ["Comfy-Org/MiniMax-H3/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors"],
    "diffusion_models/minimax_music3_dit_fp16.safetensors": ["05/f8/9d/05f89dd243f92ec779f1e2aa57979d99"],
    "diffusion_models/qwen_image_2.1_int8_convrot.safetensors": ["7c/40/26/7c4026516e59abf14c6d2eea96f5b64d"],
    "diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors": ["27/36/e2/2736e205f4177a57c477fc28a6d281c7"],
    "diffusion_models/relayvsr_x4_int8_convrot.safetensors": ["d7/a7/9b/d7a79b7152cc63aa9bcbc4b56ad339c8"],
    "diffusion_models/seedvr2_3b_int8_convrot.safetensors": ["ba/5a/36/ba5a36bca85a2cea21e866c6a4236b40"],
    "frame_interpolation/rife_v4.25.safetensors": ["ed/04/90/ed0490717c203d4aada7765f941becdb"],
    "latent_upscale_models/minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors": ["28/8b/fd/288bfdd07be4e76e06ac05cbac664cdb"],
    "loras/Flux_2-Turbo-LoRA_comfyui.safetensors": ["08/b8/82/08b8827ff069523744dcfa1f63e28312"],
    "loras/minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors": ["22/c2/5d/22c25df01d04672b4cce0a80add3a64a"],
    "loras/minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors": ["6f/3e/07/6f3e07a52a1ab2ce9a525c31f3157a84"],
    "loras/minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors": ["07/a6/21/07a621b3fa21b234876f867f230dc9fd"],
    "loras/minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors": ["77/0c/18/770c18b12a4560787c83d72aeea9b9d6"],
    "loras/open_h3_regenerate_2k_lora.safetensors": ["30/4c/70/304c70793cc3c85af42589591a621cd1"],
    "loras/pika_h3_flex_fl2va_v1_bf16.safetensors": ["4b/03/d4/4b03d411da610a3b6c5f4b361cadc59f"],
    "loras/pika_h3_flex_ref2va_v1_bf16.safetensors": ["18/b6/39/18b639dd4eefb21d416317698978f296"],
    "pdd_acc/minimax_h3_fl2va_pdd_acc_8step_comfyui.safetensors": ["82/5d/06/825d06645e45b559dd5d5754029b1315"],
    "pdd_acc/minimax_h3_ref2va_pdd_acc_8step_comfyui.safetensors": ["db/8e/4b/db8e4b98cf7adb2df14c7f2ec61aea41"],
    "text_encoders/minimax_music3_text_encoder_pruned_int8_convrot.safetensors": ["88/d6/a8/88d6a88e115eea7ffd317d439a34dad4"],
    "text_encoders/mistral_3_small_flux2_bf16.safetensors": ["Comfy-Org/flux2-dev/split_files/text_encoders/mistral_3_small_flux2_bf16.safetensors"],
    "text_encoders/qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors": ["3d/3f/3a/3d3f3a0b0ba34f661417445411d510eb"],
    "text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors": ["Comfy-Org/MiniMax-H3/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"],
    "text_encoders/qwen3vl_8b_int8_convrot.safetensors": ["6f/32/f9/6f32f9794879cea9e29830e9262c019c"],
    "upscale_models/RealESRGAN_x2.pth": ["25/6d/67/256d67db03381bde0ab8b4373920127a"],
    "upscale_models/RealESRGAN_x4.pth": ["78/ad/8a/78ad8a1126d038d70967009f4f6f78d1"],
    "vae/flux2-vae.safetensors": ["black-forest-labs/FLUX.2-dev/ae.safetensors"],
    "vae/full_encoder_small_decoder.safetensors": ["9e/a0/18/9ea01865431b258e6b8fdb3f2fc62f2b"],
    "vae/minimax_h3_audio_vae_fp32.safetensors": ["Comfy-Org/MiniMax-H3/vae/minimax_h3_audio_vae_fp32.safetensors"],
    "vae/minimax_h3_video_vae_fp16.safetensors": ["Comfy-Org/MiniMax-H3/vae/minimax_h3_video_vae_fp16.safetensors"],
    "vae/minimax_h3_video_vae_int8_convrot.safetensors": ["15/22/fc/1522fc49e094bb75c704ee519582252d"],
    "vae/minimax_music3_dav.safetensors": ["a4/e1/65/a4e1656ad34c0bd588e1af9bb9f19708"],
    "vae/qwen_image_2.1_vae_bf16.safetensors": ["e9/91/c8/e991c8302f76ed7491244e0a5f0b64db"],
    "vae/relayvsr_flash_vae_x2_fp32.safetensors": ["60/91/d2/6091d2422003489f5ea71607abebcbf3"],
    "vae/relayvsr_flash_vae_x4_fp32.safetensors": ["30/05/6e/30056e4bb4e241cd31019351788fce85"],
    "vae/seedvr2_ema_vae_fp16.safetensors": ["numz/SeedVR2_comfyUI/ema_vae_fp16.safetensors"],
    "vae/sol_h3_vae.safetensors": ["aa/7d/35/aa7d3546485e0482d8a9de2d7a7502e7"],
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
