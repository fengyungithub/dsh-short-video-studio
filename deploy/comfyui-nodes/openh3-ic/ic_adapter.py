"""IC sampler integration for Open-H3-Regenerate-2K-IC (NVlabs/Sana, models/Open-H3-Regenerate-2K/IC).

The upstream IC path needs three pieces the node pack's conditioning nodes (ic_nodes.py, PR #6) do not
provide: the HyperFlow 8-step adapter (merged LoRA + endpoint-aware time embedder), the trained IC sigma
grids, and a video VAE loaded in FP32 for the IC posterior encode.  This module adds them as ordinary
ComfyUI nodes, without patching ComfyUI itself:

  * ``OpenH3ICHyperFlow``        – merges ``minimax_h3_hyperflow_8step_v1.0`` into the Ref2VA base
                                   (block LoRAs + ``time_embedder`` LoRA through comfy.lora, so quantized
                                   checkpoints keep working), builds the endpoint time embedder
                                   (a pre-LoRA copy + its own LoRA) and installs the two-time-embedder
                                   blend ``base(t) + gate * (endpoint(r) - base(t))``.  A diffusion-model
                                   wrapper reads ``transformer_options['sample_sigmas']`` every step and
                                   supplies r = 1 - sigma_next for the generated rows (r = t otherwise).
  * ``OpenH3ICHyperFlowSigmas`` – the trained HyperFlow grid, shifted with the video shift, sliced to the
                                   requested IC sampler (up3 / up4 / hf8).
  * ``OpenH3ICVideoVAELoader``  – the stock H3 video VAE loaded in FP32 (the IC encode contract rejects any
                                   other compute dtype).

The math follows NVlabs/Sana ``1e3c9c2``: ``ref2va_ic/hyperflow.py`` (TwoTimeEmbedder, endpoints, sigmas),
``ref2va_ic/lora.py`` and ``ref2va_ic/sharp.py``.  The endpoint rule is the one in the release: rows whose
timestep is the current 1 - sigma aim at 1 - sigma_next, all other rows keep r = t (they still receive the
endpoint embedder's own, separately adapted weights — that contribution is not zero).
"""
from __future__ import annotations

import copy
import json
import os
import re

import torch

import comfy.lora
import comfy.model_management
import comfy.nested_tensor
import comfy.patcher_extension
import comfy.sd
import comfy.utils
import folder_paths
from safetensors import safe_open

from . import ic_core as ic
from . import regen_core as core

CATEGORY = "MiniMax H3/Open-H3 Regenerate/IC"

_KEY = re.compile(r"^transformer\.(?P<module>.+)\.lora_(?P<matrix>[AB])\.weight$")
_TIME_EMB = {"time_embedder.linear_1": "proj_in", "time_embedder.linear_2": "proj_out"}
_ENDPOINT_EMB = {"endpoint_time_embedder.linear_1": "proj_in", "endpoint_time_embedder.linear_2": "proj_out"}
_CACHE = {}


# ------------------------------------------------------------------ weight-file helpers

def _cache_key(path, *extra):
    return (os.path.abspath(path), os.path.getmtime(path), *extra)


def _read_metadata(path):
    with safe_open(path, framework="pt", device="cpu") as f:
        meta = dict(f.metadata() or {})
    if meta.get("hyperflow") != "true":
        raise ValueError(f"{os.path.basename(path)} is not a HyperFlow weights file (metadata.hyperflow)")
    return meta


def hyperflow_grid(meta):
    """The trained 9-point grid, shifted with the file's own video shift (release: shift 12)."""
    shift = float(meta["hyperflow_video_shift"])
    raw = [float(s) for s in json.loads(meta["hyperflow_sigmas"])]
    return [shift * s / (1.0 + (shift - 1.0) * s) for s in raw]


IC_SCHEDULES = {
    "up3": (5, 3),   # slice start in the 9-point grid, step count
    "up4": (4, 4),
    "hf8": (0, 8),
}


def ic_sigmas(meta, schedule):
    if schedule not in IC_SCHEDULES:
        raise ValueError(f"IC schedule must be one of {sorted(IC_SCHEDULES)}")
    grid = hyperflow_grid(meta)
    start, steps = IC_SCHEDULES[schedule]
    selected = grid[start:]
    if len(selected) != steps + 1:
        raise ValueError(f"HyperFlow grid {len(grid)} points cannot express {schedule}")
    return [float(s) for s in selected]


def _pairs(path, dtype):
    """{module: (A, B, comfy key, qkv slot or None, kind)} for a Diffusers-key HyperFlow / IC LoRA file.

    kind is 'block' (transformer blocks), 'time' (the base time embedder, patched via comfy.lora) or
    'endpoint' (the endpoint time embedder, added to its own copy of the module).
    """
    key = _cache_key(path, dtype, "pairs")
    if key in _CACHE:
        return _CACHE[key]
    from safetensors import safe_open
    pairs = {}
    with safe_open(path, framework="pt", device="cpu") as f:
        names = set(f.keys())
        for name in sorted(k[:-len(".lora_A.weight")] for k in names if k.endswith(".lora_A.weight")):
            if f"{name}.lora_B.weight" not in names:
                raise ValueError(f"{os.path.basename(path)}: missing lora_B for {name}")
            bare = name[len("transformer."):] if name.startswith("transformer.") else name
            a = f.get_tensor(name + ".lora_A.weight").float()
            b = f.get_tensor(name + ".lora_B.weight").float()
            if bare in _TIME_EMB:
                pairs[name] = (a, b, f"diffusion_model.time_embedder.{_TIME_EMB[bare]}.weight", None, "time")
            elif bare in _ENDPOINT_EMB:
                pairs[name] = (a, b, f"diffusion_model.time_embedder.{_ENDPOINT_EMB[bare]}.weight", None, "endpoint")
            else:
                target, slot = core.comfy_target(name)
                if slot == "swiglu":
                    b = core.swap_swiglu_halves(b)
                pairs[name] = (a, b, target, slot, "block")
    _CACHE[key] = pairs
    return pairs


def _lora_dict(pairs, state_dict, strength=1.0):
    """comfy.lora input: {module: (lora_A, lora_B)} plus the module -> weight-key plan."""
    lora, to_load = {}, {}
    for module, (a, b, target, slot, kind) in pairs.items():
        if kind == "endpoint":
            continue
        if target not in state_dict:
            raise ValueError(f"{target} not in the model: connect a MiniMax H3 Ref2VA model ({module})")
        rows = state_dict[target].shape[0]
        if isinstance(slot, int):
            if rows != 3 * b.shape[0]:
                raise ValueError(f"{target}: {rows} rows, LoRA {module} gives {b.shape[0]} per q/k/v")
            dest = (target, (0, slot * b.shape[0], b.shape[0]))
        else:
            if rows != b.shape[0]:
                raise ValueError(f"{target}: {rows} rows, LoRA {module} gives {b.shape[0]}")
            dest = target
        lora[module + ".lora_A.weight"], lora[module + ".lora_B.weight"] = a, b
        to_load[module] = dest
    return lora, to_load


def _add_delta(linear, a, b, scale):
    with torch.no_grad():
        w = linear.weight
        linear.weight = torch.nn.Parameter(
            (w.data.float() + scale * (b.float() @ a.float())).to(w.dtype), requires_grad=False)


# ------------------------------------------------------------------ endpoint time embedder

class _ICContext:
    def __init__(self, gate):
        self.gate = float(gate)
        self.sigma = None
        self.sigma_next = None
        self.endpoint = None

    def set(self, sigma, sigma_next):
        self.sigma, self.sigma_next = float(sigma), float(sigma_next)
        self.endpoint = 1.0 - self.sigma_next


def _blend_embedder(inner, endpoint, ctx):
    class OpenH3ICTimeEmbedder(inner.__class__):
        def forward(self, t):
            base = super().forward(t)
            if ctx.sigma is None:
                return base
            ep = self.__dict__["_open_h3_ic_endpoint"]
            if ep is not None:
                dev = base.device
                if ep.proj_in.weight.device != dev:
                    ep = ep.to(dev)
                    object.__setattr__(self, "_open_h3_ic_endpoint", ep)
                target_t = 1.0 - ctx.sigma
                r = torch.where((t - target_t).abs() < 1e-6, torch.full_like(t, ctx.endpoint), t)
                ep_out = ep(r).to(base.dtype)
                return base + ctx.gate * (ep_out - base)
            return base

    out = copy.copy(inner)
    out.__class__ = OpenH3ICTimeEmbedder
    object.__setattr__(out, "_open_h3_ic_endpoint", endpoint)
    return out


def _endpoint_wrapper(ctx):
    def wrapper(executor, x, timestep, context, transformer_options, **kwargs):
        sigmas = transformer_options.get("sample_sigmas")
        sigma = float(timestep.flatten()[0].item()) / 1000.0
        if sigmas is not None and len(sigmas) > 1:
            sig = sigmas.float()
            i = int((sig - sigma).abs().argmin().item())
            nxt = float(sig[min(i + 1, len(sig) - 1)].item())
        else:
            nxt = 0.0
        ctx.set(sigma, nxt)
        return executor(x, timestep, context, transformer_options, **kwargs)

    return wrapper


# ------------------------------------------------------------------ nodes

def _pick(options, *needles):
    for needle in needles:
        for name in options:
            if needle in name.lower():
                return name
    return options[0] if options else ""


class OpenH3ICHyperFlow:
    @classmethod
    def INPUT_TYPES(cls):
        loras = folder_paths.get_filename_list("loras")
        return {"required": {
            "model": ("MODEL",),
            "hyperflow_lora": (loras, {"default": _pick(loras, "hyperflow"),
                                       "tooltip": "lora/minimax_h3_hyperflow_8step_v1.0.safetensors: block LoRAs are "
                                                  "merged through comfy.lora; time/endpoint embedders get the "
                                                  "two-time-embedder treatment."}),
            "lora_dtype": (["bf16", "fp32"], {"default": "bf16",
                                              "tooltip": "RAM copy of the rank-256 factors: bf16 ~1.4 GB."}),
        }}

    RETURN_TYPES = ("MODEL", "STRING")
    RETURN_NAMES = ("model", "report")
    FUNCTION = "apply"
    CATEGORY = CATEGORY
    DESCRIPTION = ("Installs the HyperFlow 8-step adapter on a MiniMax H3 Ref2VA model: merges its LoRAs, builds the "
                   "endpoint time embedder and the per-step endpoint rule (r = 1 - sigma_next for generated rows). "
                   "Does not change the IC conditioning nodes.")

    def apply(self, model, hyperflow_lora, lora_dtype):
        path = folder_paths.get_full_path_or_raise("loras", hyperflow_lora)
        meta = _read_metadata(path)
        dtype = torch.bfloat16 if lora_dtype == "bf16" else torch.float32
        pairs = _pairs(path, dtype)
        state_dict = model.model.state_dict()
        lora, to_load = _lora_dict(pairs, state_dict)
        patches = comfy.lora.load_lora(lora, to_load)
        m = model.clone()
        applied = m.add_patches(patches, 1.0)

        rank = int(meta["lora_rank"])
        scale = float(meta["lora_alpha"]) / rank
        endpoint = copy.deepcopy(m.get_model_object("diffusion_model.time_embedder"))
        found = 0
        for module, (a, b, target, slot, kind) in pairs.items():
            if kind != "endpoint":
                continue
            proj = target.rsplit(".", 2)[-2]
            linear = getattr(endpoint, proj)
            if tuple(linear.weight.shape) != (b.shape[0], a.shape[1]):
                raise ValueError(f"{module}: {tuple(b.shape)} @ {tuple(a.shape)} does not fit {proj} "
                                 f"{tuple(linear.weight.shape)}")
            _add_delta(linear, a, b, scale)
            found += 1
        if found != 2:
            raise ValueError(f"{os.path.basename(path)}: expected 2 endpoint embedder linears (4 factors), found {found}")

        ctx = _ICContext(float(meta["hyperflow_gate"]))
        inner = m.get_model_object("diffusion_model.time_embedder")
        m.add_object_patch("diffusion_model.time_embedder", _blend_embedder(inner, endpoint, ctx))
        m.add_wrapper_with_key(comfy.patcher_extension.WrappersMP.DIFFUSION_MODEL, "open_h3_ic_endpoint",
                               _endpoint_wrapper(ctx))

        grid = hyperflow_grid(meta)
        report = (f"HyperFlow: {len(pairs)} modules, {len(applied)} weight patches, gate {ctx.gate:g}, "
                  f"rank {rank} scale {scale:g}, endpoint embedder 2 linears (4 factors); "
                  f"grid {len(grid)} points (shift {float(meta['hyperflow_video_shift']):g})")
        print("[Open-H3 IC] " + report)
        return (m, report)


class OpenH3ICHyperFlowSigmas:
    @classmethod
    def INPUT_TYPES(cls):
        loras = folder_paths.get_filename_list("loras")
        return {"required": {
            "hyperflow_lora": (loras, {"default": _pick(loras, "hyperflow"),
                                       "tooltip": "The same HyperFlow file the adapter node reads: the sigma grid is "
                                                  "the file's trained grid, not the legacy regenerate grid."}),
            "schedule": (["up3", "up4", "hf8"], {"default": "up3",
                                                 "tooltip": "up3: upscaler -> 3 steps from sigma 0.835 (release "
                                                            "default). up4: from 0.923. hf8: 8 steps from noise."}),
        }}

    RETURN_TYPES = ("SIGMAS",)
    FUNCTION = "sigmas"
    CATEGORY = CATEGORY
    DESCRIPTION = "The trained HyperFlow sigma grid sliced to the IC sampler (up3 / up4 / hf8)."

    def sigmas(self, hyperflow_lora, schedule):
        meta = _read_metadata(folder_paths.get_full_path_or_raise("loras", hyperflow_lora))
        return (torch.tensor(ic_sigmas(meta, schedule), dtype=torch.float32),)


class OpenH3ICVideoVAELoader:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "vae_name": (folder_paths.get_filename_list("vae"), {
                "tooltip": "Stock MiniMax H3 video VAE. The IC encode contract needs FP32 arithmetic."}),
        }}

    RETURN_TYPES = ("VAE",)
    FUNCTION = "load"
    CATEGORY = CATEGORY
    DESCRIPTION = "Loads the H3 video VAE in FP32 for the IC draft-posterior encode."

    def load(self, vae_name):
        path = folder_paths.get_full_path_or_raise("vae", vae_name)
        sd, metadata = comfy.utils.load_torch_file(path, return_metadata=True)
        vae = comfy.sd.VAE(sd=sd, metadata=metadata, dtype=torch.float32)
        vae.vae_dtype = torch.float32
        vae.working_dtypes = [torch.float32]
        return (vae,)


class OpenH3ICTargetLatentGrid:
    """IC AV target latent for any 16-px grid (1080p / 2K), unlike the upstream 2K-only node.

    The upstream ``OpenH3ICTargetLatent`` hard-codes a 2560x1440 target (``ic_core.validate_pair``); the reference
    implementation itself supports 1080p / 2k / 4k. This node keeps the same contract (video mask 1, encoded-silence
    audio mask 0, 207 hops for 124 frames) but derives the target grid from the upscaled latent, so 1080p works.
    The reference latent must stay the 1344x768 draft (48x84); portrait targets are not an IC configuration.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "reference_latent": ("LATENT", {"tooltip": "The 1344x768 draft latent (48x84) — the Ref2VA reference rows."}),
            "target_latent": ("LATENT", {"tooltip": "The upscaled target latent (e.g. 1080p -> 68x120, 2K -> 90x160)."}),
            "audio_vae": ("VAE", {"tooltip": "H3 audio VAE (32000 Hz), encodes the fixed silence."}),
            "schedule": (["up3", "up4", "hf8"], {"default": "up3"}),
        }}

    RETURN_TYPES = ("LATENT",)
    FUNCTION = "build"
    CATEGORY = CATEGORY
    DESCRIPTION = ("IC target latent on any 16-px grid: up3/up4 keep the upscaled latent for sampler re-noising, hf8 "
                   "starts from pure noise; audio rows are encoded silence with denoise mask 0.")

    def build(self, reference_latent, target_latent, audio_vae, schedule):
        if schedule not in ("up3", "up4", "hf8"):
            raise ValueError("IC schedule must be up3, up4 or hf8")
        reference = reference_latent["samples"]
        if getattr(reference, "is_nested", False):
            reference = reference.tensors[0]
        target = target_latent["samples"]
        if getattr(target, "is_nested", False):
            target = target.tensors[0]
        ic.validate_video_latent(reference, "reference")
        ic.validate_video_latent(target, "target")
        if tuple(reference.shape[-2:]) != (48, 84):
            raise ValueError("IC reference must be the 1344x768 draft latent (48x84)")
        if int(target.shape[-2]) > int(target.shape[-1]):
            raise ValueError("IC targets are landscape only: the upstream draft is cover-cropped to 1344x768, and "
                             "portrait output is not a validated IC configuration (feed a 16:9 draft)")
        if int(getattr(audio_vae, "audio_sample_rate", 0)) != 32000:
            raise ValueError("IC needs the MiniMax H3 32000 Hz audio VAE to encode silence")
        audio_t = round(ic.FRAMES / 24 * 40)
        length = audio_t * 800
        sound = audio_vae.encode(torch.zeros(1, length, 2))
        if (sound.ndim != 4 or sound.shape[:3] != (1, 32, 2) or sound.shape[-1] < audio_t or
                not torch.isfinite(sound).all()):
            raise ValueError(f"IC audio VAE must yield finite [1, 32, 2, >=207] silence; got {tuple(sound.shape)}")
        sound = sound[..., :audio_t].to(device=target.device, dtype=torch.float32).contiguous()
        video = torch.zeros_like(target) if schedule == "hf8" else target
        latent = {"samples": comfy.nested_tensor.NestedTensor((video, sound)),
                  "noise_mask": comfy.nested_tensor.NestedTensor((torch.ones_like(video), torch.zeros_like(sound)))}
        return (latent,)

NODE_CLASS_MAPPINGS = {
    "OpenH3ICHyperFlow": OpenH3ICHyperFlow,
    "OpenH3ICHyperFlowSigmas": OpenH3ICHyperFlowSigmas,
    "OpenH3ICVideoVAELoader": OpenH3ICVideoVAELoader,
    "OpenH3ICTargetLatentGrid": OpenH3ICTargetLatentGrid,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "OpenH3ICHyperFlow": "Open-H3 IC · HyperFlow 8-step Adapter",
    "OpenH3ICHyperFlowSigmas": "Open-H3 IC · HyperFlow Sigmas",
    "OpenH3ICVideoVAELoader": "Open-H3 IC · Video VAE (FP32)",
    "OpenH3ICTargetLatentGrid": "Open-H3 IC · Target Latent (1080p / 2K grid)",
}
