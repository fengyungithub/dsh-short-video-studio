# 项目模型权重 ↔ AutoDL 公共模型库 映射（2026-11-17）

> 查询方式：`POST https://www.autodl.art/api/v1/application/model/file/search`（登录态 JWT），body `{"page_index":1,"page_size":20,"file_name":"<文件名>","model_repository":""}`；命中含 `instance_path`（`/.autodl/...` 在实例上可直接读）。
> 覆盖：**39 个权重文件，36 个精确命中、2 个库内等价改名、1 个缺失**；默认 profile（12 个文件）全部命中。

## 汇总

| 状态 | 数量 | 说明 |
|---|---|---|
| EXACT | 36 | 公共库文件名与 manifest 默认名完全一致 |
| EQUIV | 2 | 库内有同内容/同用途不同命名 |
| MISS | 1 | 公共库无对应；仅非默认 2K 变体使用 |

## 明细

| 文件 | ComfyUI 目录 | 加载节点 | manifests | 公共库路径 | 大小(GB) | md5 | 上传者 | 状态/备注 |
|---|---|---|---|---|---|---|---|---|
| `Flux_2-Turbo-LoRA_comfyui.safetensors` | loras |  | 3 | `/.autodl/08/b8/82/08b8827ff069523744dcfa1f63e28312` | 2.76 | `08b8827ff069523744dcfa1f63e28312` | nahz202 | EXACT |
| `RealESRGAN_x2.pth` | upscale_models | UpscaleModelLoader.model_name | 1 | `/.autodl/25/6d/67/256d67db03381bde0ab8b4373920127a` | 0.07 | `256d67db03381bde0ab8b4373920127a` | szreaper | EXACT |
| `RealESRGAN_x4.pth` | upscale_models | UpscaleModelLoader.model_name | 1 | `/.autodl/78/ad/8a/78ad8a1126d038d70967009f4f6f78d1` | 0.07 | `78ad8a1126d038d70967009f4f6f78d1` | nahz202 | EXACT |
| `flux2-vae.safetensors` | vae | VAELoader.vae_name | 3 | `/.autodl/black-forest-labs/FLUX.2-dev/ae.safetensors` | 0.34 | `19df84ab70405567459b321e35f23066` | nahz202 | EXACT |
| `flux2_dev_fp8mixed.safetensors` | diffusion_models | UNETLoader.unet_name | 6 | `/.autodl/a5/e7/88/a5e788fe261b411093e6595bd73949ad` | 35.46 | `a5e788fe261b411093e6595bd73949ad` | ArcTable | EXACT |
| `full_encoder_small_decoder.safetensors` | vae | VAELoader.vae_name | 3 | `/.autodl/9e/a0/18/9ea01865431b258e6b8fdb3f2fc62f2b` | 0.25 | `9ea01865431b258e6b8fdb3f2fc62f2b` | zealman | EXACT |
| `minimax_h3_audio_vae_fp32.safetensors` | vae | VAELoader.vae_name | 57 | `/.autodl/Comfy-Org/MiniMax-H3/vae/minimax_h3_audio_vae_fp32.safetensors` | 0.61 | `6360ffe68680322ddcd0c0d0274d63c3` | inksong | EXACT |
| `minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors` | loras |  | 10 | `/.autodl/22/c2/5d/22c25df01d04672b4cce0a80add3a64a` | 1.96 | `22c25df01d04672b4cce0a80add3a64a` | nahz202 | EXACT |
| `minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors` | loras |  | 4 | `/.autodl/6f/3e/07/6f3e07a52a1ab2ce9a525c31f3157a84` | 1.96 | `6f3e07a52a1ab2ce9a525c31f3157a84` | ysw198668 | EXACT |
| `minimax_h3_fl2va_pdd_acc_8step_comfyui.safetensors` | pdd_acc | MiniMaxH3PDDAccApply.pdd_file | 6 | `/.autodl/82/5d/06/825d06645e45b559dd5d5754029b1315` | 1.66 | `825d06645e45b559dd5d5754029b1315` | zealman | EXACT |
| `minimax_h3_fl2va_pruned_int8_convrot.safetensors` | diffusion_models | UNETLoader.unet_name | 27 | `/.autodl/Comfy-Org/MiniMax-H3/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors` | 20.97 | `83dd718b3c343e08435e8c3e8f62cadf` | mmwc | EXACT |
| `minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors` | latent_upscale_models | LatentUpscaleModelLoader.model_name; MinimaxH3LatentUpscaler3DRefineHandoff.mode | 13 | `/.autodl/28/8b/fd/288bfdd07be4e76e06ac05cbac664cdb` | 0.69 | `288bfdd07be4e76e06ac05cbac664cdb` | zealman | EXACT |
| `minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors` | loras |  | 13 | `/.autodl/07/a6/21/07a621b3fa21b234876f867f230dc9fd` | 1.96 | `07a621b3fa21b234876f867f230dc9fd` | ysw198668 | EXACT |
| `minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors` | loras |  | 4 | `/.autodl/77/0c/18/770c18b12a4560787c83d72aeea9b9d6` | 1.96 | `770c18b12a4560787c83d72aeea9b9d6` | zealman | EXACT |
| `minimax_h3_ref2va_pdd_acc_8step_comfyui.safetensors` | pdd_acc | MiniMaxH3PDDAccApply.pdd_file | 6 | `/.autodl/db/8e/4b/db8e4b98cf7adb2df14c7f2ec61aea41` | 1.66 | `db8e4b98cf7adb2df14c7f2ec61aea41` | zealman | EXACT |
| `minimax_h3_ref2va_pruned_int8_convrot.safetensors` | diffusion_models | OpenH3RegenLora.curve_table; UNETLoader.unet_name | 34 | `/.autodl/Comfy-Org/MiniMax-H3/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors` | 20.97 | `2e42aae22efdf12dcf87c478283b3d4a` | inksong | EXACT |
| `minimax_h3_video_vae_fp16.safetensors` | vae | VAELoader.vae_name | 43 | `/.autodl/Comfy-Org/MiniMax-H3/vae/minimax_h3_video_vae_fp16.safetensors` | 5.21 | `1ee197be90b5ed2b684d1f65ad1d9aa1` | inksong | EXACT |
| `minimax_h3_video_vae_int8_convrot.safetensors` | vae | VAELoader.vae_name | 14 | `/.autodl/15/22/fc/1522fc49e094bb75c704ee519582252d` | 2.81 | `1522fc49e094bb75c704ee519582252d` | inksong | EXACT |
| `minimax_music3_dav.safetensors` | vae | VAELoader.vae_name | 1 | `/.autodl/a4/e1/65/a4e1656ad34c0bd588e1af9bb9f19708` | 0.22 | `a4e1656ad34c0bd588e1af9bb9f19708` | xiaolxl | EXACT |
| `minimax_music3_dit_fp16.safetensors` | diffusion_models | UNETLoader.unet_name | 1 | `/.autodl/05/f8/9d/05f89dd243f92ec779f1e2aa57979d99` | 4.91 | `05f89dd243f92ec779f1e2aa57979d99` | xiaolxl | EXACT |
| `minimax_music3_text_encoder_pruned_int8_convrot.safetensors` | text_encoders | CLIPLoader.clip_name | 1 | `/.autodl/88/d6/a8/88d6a88e115eea7ffd317d439a34dad4` | 9.20 | `88d6a88e115eea7ffd317d439a34dad4` | xiaolxl | EXACT |
| `mistral_3_small_flux2_bf16.safetensors` | text_encoders | CLIPLoader.clip_name | 6 | `/.autodl/Comfy-Org/flux2-dev/split_files/text_encoders/mistral_3_small_flux2_bf16.safetensors` | 35.58 | `548c0fc2f58cb0d8b821af0371f6f466` | ArcTable | EXACT |
| `open_h3_regenerate_2k_lora.safetensors` | loras | OpenH3RegenLora.lora_name | 3 | `/.autodl/30/4c/70/304c70793cc3c85af42589591a621cd1` |  | `-` | - | EQUIV：minimax_h3_open_regenerate_2k_refiner_rank_384_bf16.safetensors（等价 refiner） |
| `pika_h3_flex_fl2va_v1_bf16.safetensors` | loras |  | 5 | `/.autodl/4b/03/d4/4b03d411da610a3b6c5f4b361cadc59f` | 1.96 | `4b03d411da610a3b6c5f4b361cadc59f` | fishmanccz | EXACT |
| `pika_h3_flex_ref2va_v1_bf16.safetensors` | loras |  | 9 | `/.autodl/18/b6/39/18b639dd4eefb21d416317698978f296` | 1.96 | `18b639dd4eefb21d416317698978f296` | fishmanccz | EXACT |
| `qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors` | text_encoders | CLIPLoader.clip_name | 2 | `/.autodl/3d/3f/3a/3d3f3a0b0ba34f661417445411d510eb` | 9.47 | `3d3f3a0b0ba34f661417445411d510eb` | nahz202 | EXACT |
| `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` | text_encoders | CLIPLoader.clip_name | 58 | `/.autodl/Comfy-Org/MiniMax-H3/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` | 15.69 | `e3700cf5d92921523fcc0ad37827ec2a` | Rylin | EXACT |
| `qwen3vl_8b_int8_convrot.safetensors` | text_encoders | CLIPLoader.clip_name | 8 | `/.autodl/6f/32/f9/6f32f9794879cea9e29830e9262c019c` | 9.35 | `6f32f9794879cea9e29830e9262c019c` | yunyingmenghai | EXACT |
| `qwen_image_2.1_int8_convrot.safetensors` | diffusion_models | UNETLoader.unet_name | 8 | `/.autodl/7c/40/26/7c4026516e59abf14c6d2eea96f5b64d` | 7.26 | `7c4026516e59abf14c6d2eea96f5b64d` | yunyingmenghai | EXACT |
| `qwen_image_2.1_vae_bf16.safetensors` | vae | VAELoader.vae_name | 8 | `/.autodl/e9/91/c8/e991c8302f76ed7491244e0a5f0b64db` | 0.68 | `e991c8302f76ed7491244e0a5f0b64db` | yunyingmenghai | EXACT |
| `relayvsr_flash_vae_x2_fp32.safetensors` | vae | VAELoader.vae_name | 1 | `/.autodl/60/91/d2/6091d2422003489f5ea71607abebcbf3` | 0.13 | `6091d2422003489f5ea71607abebcbf3` | nahz202 | EXACT |
| `relayvsr_flash_vae_x4_fp32.safetensors` | vae | VAELoader.vae_name | 1 | `/.autodl/30/05/6e/30056e4bb4e241cd31019351788fce85` | 0.13 | `30056e4bb4e241cd31019351788fce85` | nahz202 | EXACT |
| `relayvsr_x2_lightx2v_int8_convrot.safetensors` | diffusion_models | UNETLoader.unet_name | 1 | `/.autodl/27/36/e2/2736e205f4177a57c477fc28a6d281c7` | 5.16 | `2736e205f4177a57c477fc28a6d281c7` | zealman | EXACT |
| `relayvsr_x4_int8_convrot.safetensors` | diffusion_models | UNETLoader.unet_name | 1 | `/.autodl/d7/a7/9b/d7a79b7152cc63aa9bcbc4b56ad339c8` | 5.16 | `d7a79b7152cc63aa9bcbc4b56ad339c8` | nahz202 | EXACT |
| `rife_v4.25.safetensors` | frame_interpolation | FrameInterpolationModelLoader.model_name | 1 | `/.autodl/ed/04/90/ed0490717c203d4aada7765f941becdb` | 0.02 | `ed0490717c203d4aada7765f941becdb` | nahz202 | EXACT |
| `seedvr2_3b_int8_convrot.safetensors` | diffusion_models | UNETLoader.unet_name | 1 | `/.autodl/ba/5a/36/ba5a36bca85a2cea21e866c6a4236b40` | 3.46 | `ba5a36bca85a2cea21e866c6a4236b40` | ysw198668 | EXACT |
| `seedvr2_ema_vae_fp16.safetensors` | vae | VAELoader.vae_name | 1 | `/.autodl/numz/SeedVR2_comfyUI/ema_vae_fp16.safetensors` | 0.50 | `86259c91257ced5b35fc43ac7aba674f` | ysw198668 | EXACT |
| `sharp_curve_branches.safetensors` | loras | OpenH3RegenLora.curve_name | 3 | `-` |  | `-` | - | MISS |
| `sol_h3_vae.safetensors` | vae | VAELoader.vae_name | 11 | `/.autodl/aa/7d/35/aa7d3546485e0482d8a9de2d7a7502e7` |  | `-` | - | EQUIV：minimax_h3_sol_vae_fp16.safetensors（等价，fp16） |

## 说明

- **默认 profile**（H3 核心 5 + Qwen-Image 2.1 3 + H3 4step LoRA）全部 EXACT，见 `link-from-library.py` 的 13 条映射。
- **2K / SolVae / regenerate** 属于非默认变体：`sol_h3_vae` 与 `open_h3_regenerate_2k_lora` 有等价文件（需按原名软链），`sharp_curve_branches.safetensors` 公共库无（OpenH3Regen 的 curve LoRA，缺失只影响 `open-h3-regenerate-2k*` 的非默认路径）。
- FLUX.2 系列（`flux2_dev_fp8mixed` 35.5G、`mistral_3_small_flux2_bf16` 35.6G 等）体积大，仅在 FLUX 能力启用时才需要；默认图片按钮走 Qwen-Image 2.1。
- 上表路径均以 `/.autodl/` 为根，实例上等价于 `/.autodl-model/data/`；可直接 `ln -s` 进 ComfyUI models 子目录。
