#!/usr/bin/env python3
"""
scripts/spatial-probe.py — 地标模板匹配探针（P2 研究项，**辅助证据**）。

它给的是「上一镜末帧 vs 本镜首帧，同一个地标跑到哪了」的一个可复现读数：
多尺度 `cv2.matchTemplate` 在两张静帧里各找一次地标模板的最佳位置，
输出归一化中心/框、归一化位移与尺度比。

**它不是 pass/fail 判据**：模板缺失、地标被裁、重复纹理、光照突变都会让它失效；
门 3 的空间结论仍由人工六问（design §3.5）+ canvas_record_check 决定。
这里只在两侧最佳 score 都 ≥ 0.5 时把证据标成 `EVIDENCED`，否则 `UNEVIDENCED`
（缺证据，不是「通过」）。

用法：
  # 用独立地标模板
  python3 scripts/spatial-probe.py --prev prev.png --next next.png --template landmark.png
  # 临时审计：直接从上一镜末帧裁一块当模板
  python3 scripts/spatial-probe.py --prev prev.png --next next.png --crop 0.40,0.30,0.55,0.55
  # 机器可读
  python3 scripts/spatial-probe.py --prev a.png --next b.png --template t.png --json
  # 自检（合成两张图 + 已知位移/缩放，断言方向与量级）
  python3 scripts/spatial-probe.py --selftest

退出码：0 = 两侧都命中（EVIDENCED）；1 = 至少一侧 < 0.5（UNEVIDENCED，缺证据）；
        2 = 用法/读图/匹配错误。

`--crop x0,y0,x1,y1`：四个值都 ≤ 1 时按归一化比例解释，否则按像素解释；
crop 模式下 prev 的位置直接取裁切框（自匹配），只在 next 上做多尺度搜索。
"""

import argparse
import json
import math
import os
import sys

import cv2
import numpy as np

BANNER = "辅助证据，不构成 pass/fail 判定"
SCORE_MIN = 0.5
MIN_TEMPLATE_SIDE = 8


class ProbeError(Exception):
    pass


# ─────────────────────────────── 基础 IO ───────────────────────────────

def imread_any(path):
    """读图（np.fromfile + imdecode，绕开非 ASCII 路径在部分平台上的坑）。"""
    if not os.path.exists(path):
        raise ProbeError(f"文件不存在：{path}")
    data = np.fromfile(path, dtype=np.uint8)
    if data.size == 0:
        raise ProbeError(f"文件为空：{path}")
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise ProbeError(f"解不出图像（不是常见图片格式？）：{path}")
    return img


def to_gray(img):
    if img.ndim == 2:
        return img
    return cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)


# ─────────────────────────────── 参数解析 ───────────────────────────────

def parse_scales(text):
    """`0.4:1.8:0.1`（起:止:步，含端点）或 `0.5,0.75,1.0`。"""
    text = (text or "").strip()
    if not text:
        text = "0.4:1.8:0.1"
    if "," in text:
        vals = [float(x) for x in text.split(",") if x.strip()]
    else:
        parts = text.split(":")
        if len(parts) not in (2, 3):
            raise ProbeError(f"--scales 格式应为 起:止:步 或 逗号列表，得到：{text}")
        start, stop = float(parts[0]), float(parts[1])
        step = float(parts[2]) if len(parts) == 3 else 0.1
        if step <= 0 or stop < start:
            raise ProbeError(f"--scales 区间非法：{text}")
        n = int(round((stop - start) / step)) + 1
        vals = [round(start + i * step, 4) for i in range(max(n, 1))]
    vals = [v for v in vals if v > 0]
    if not vals:
        raise ProbeError("--scales 没有正数档位")
    return vals


def parse_crop(text, img_w, img_h):
    """`x0,y0,x1,y1`；全部 ≤ 1 视为归一化，否则视为像素。返回像素框 (x0,y0,x1,y1)。"""
    try:
        vals = [float(x) for x in text.split(",")]
    except ValueError:
        raise ProbeError(f"--crop 需要 4 个数字，得到：{text}")
    if len(vals) != 4:
        raise ProbeError(f"--crop 需要 4 个数字，得到：{text}")
    if all(0 <= v <= 1 for v in vals):
        x0, y0, x1, y1 = vals[0] * img_w, vals[1] * img_h, vals[2] * img_w, vals[3] * img_h
        mode = "normalized"
    else:
        x0, y0, x1, y1 = vals
        mode = "pixels"
    x0, x1 = sorted((x0, x1))
    y0, y1 = sorted((y0, y1))
    x0, y0 = max(0, int(round(x0))), max(0, int(round(y0)))
    x1, y1 = min(img_w, int(round(x1))), min(img_h, int(round(y1)))
    if x1 - x0 < MIN_TEMPLATE_SIDE or y1 - y0 < MIN_TEMPLATE_SIDE:
        raise ProbeError(f"--crop 太窄（{x1 - x0}×{y1 - y0}），至少 {MIN_TEMPLATE_SIDE}px 一边")
    return (x0, y0, x1, y1), mode


# ─────────────────────────────── 匹配核心 ───────────────────────────────

def match_multiscale(gray_img, gray_tpl, scales):
    """多尺度模板匹配；返回最佳一档的归一化框/中心 + score + scale。"""
    ih, iw = gray_img.shape[:2]
    th0, tw0 = gray_tpl.shape[:2]
    if float(gray_tpl.std()) < 1e-4:
        raise ProbeError("模板无有效纹理（灰度标准差≈0），模板匹配无意义")
    best = None
    tried = 0
    for sc in scales:
        tw = int(round(tw0 * sc))
        th = int(round(th0 * sc))
        if tw < MIN_TEMPLATE_SIDE or th < MIN_TEMPLATE_SIDE or tw > iw or th > ih:
            continue
        interp = cv2.INTER_AREA if sc < 1 else cv2.INTER_LINEAR
        tpl = cv2.resize(gray_tpl, (tw, th), interpolation=interp)
        res = cv2.matchTemplate(gray_img, tpl, cv2.TM_CCOEFF_NORMED)
        res = np.nan_to_num(res, nan=-1.0, posinf=1.0, neginf=-1.0)
        _, score, _, loc = cv2.minMaxLoc(res)
        tried += 1
        if best is None or score > best["score"]:
            x, y = int(loc[0]), int(loc[1])
            best = {
                "score": float(score),
                "scale": float(sc),
                "x": x / iw,
                "y": y / ih,
                "w": tw / iw,
                "h": th / ih,
                "cx": (x + tw / 2.0) / iw,
                "cy": (y + th / 2.0) / ih,
                "size_px": [tw, th],
                "top_left_px": [x, y],
            }
    if best is None:
        raise ProbeError(f"所有 scale 都放不下：模板 {tw0}×{th0} vs 画面 {iw}×{ih}")
    best["scales_tried"] = tried
    return best


def crop_result(prev_box, img_w, img_h):
    x0, y0, x1, y1 = prev_box
    pw, ph = x1 - x0, y1 - y0
    return {
        "score": 1.0,
        "score_is_self": True,
        "scale": 1.0,
        "x": x0 / img_w,
        "y": y0 / img_h,
        "w": pw / img_w,
        "h": ph / img_h,
        "cx": (x0 + x1) / 2.0 / img_w,
        "cy": (y0 + y1) / 2.0 / img_h,
        "size_px": [pw, ph],
        "top_left_px": [x0, y0],
        "provenance": "crop-from-prev",
    }


def probe_arrays(prev_bgr, next_bgr, tpl_bgr, scales, prev_box=None):
    """给定两张图 + 模板（或 prev 的裁切框），产出证据读数。纯函数，自检直接调它。"""
    gp, gn, gt = to_gray(prev_bgr), to_gray(next_bgr), to_gray(tpl_bgr)
    ih_p, iw_p = gp.shape[:2]
    ih_n, iw_n = gn.shape[:2]
    if prev_box is not None:
        prev_res = crop_result(prev_box, iw_p, ih_p)
    else:
        prev_res = match_multiscale(gp, gt, scales)
        prev_res["provenance"] = "template-file"
        prev_res["score_is_self"] = False
    next_res = match_multiscale(gn, gt, scales)
    next_res["provenance"] = "template-file"
    next_res["score_is_self"] = False

    dx = next_res["cx"] - prev_res["cx"]
    dy = next_res["cy"] - prev_res["cy"]
    ratio = next_res["scale"] / prev_res["scale"]
    low = []
    if prev_res["score"] < SCORE_MIN:
        low.append(f"prev score {prev_res['score']:.3f} < {SCORE_MIN:.2f}")
    if next_res["score"] < SCORE_MIN:
        low.append(f"next score {next_res['score']:.3f} < {SCORE_MIN:.2f}")
    return {
        "prev_size": [iw_p, ih_p],
        "next_size": [iw_n, ih_n],
        "template_size": [gt.shape[1], gt.shape[0]],
        "scales": scales,
        "frames": {"prev": prev_res, "next": next_res},
        "delta": {
            "dx": dx,
            "dy": dy,
            "scale_ratio": ratio,
            "dist": math.hypot(dx, dy),
        },
        "verdict": "UNEVIDENCED" if low else "EVIDENCED",
        "unevidenced_reason": "；".join(low) if low else "",
        "min_score": SCORE_MIN,
        "note": BANNER,
    }


# ─────────────────────────────── 输出 ───────────────────────────────

def fmt_score(frame):
    return "自主匹配" if frame.get("score_is_self") else f"{frame['score']:.3f}"


def render_human(result, args):
    out = [BANNER]
    out.append(f"prev  {args.prev}  {result['prev_size'][0]}×{result['prev_size'][1]}  · 模板来源 "
               f"{'crop-from-prev' if result['frames']['prev']['provenance'] == 'crop-from-prev' else args.template}")
    out.append(f"next  {args.next}  {result['next_size'][0]}×{result['next_size'][1]}")
    w, h = result["template_size"]
    sc = result["scales"]
    out.append(f"模板 {w}×{h} · scale 网格 {sc[0]:.2f}→{sc[-1]:.2f}（{len(sc)} 档）")
    for name in ("prev", "next"):
        f = result["frames"][name]
        out.append(
            f"{name} 命中：score {fmt_score(f)} @ scale {f['scale']:.2f} · "
            f"center ({f['cx']:.3f}, {f['cy']:.3f}) · box (x {f['x']:.3f}, y {f['y']:.3f}, "
            f"w {f['w']:.3f}, h {f['h']:.3f})"
        )
    d = result["delta"]
    out.append(
        f"delta：dx {d['dx']:+.3f} · dy {d['dy']:+.3f} · scale 比率 {d['scale_ratio']:.3f} · "
        f"归一化距离 {d['dist']:.3f}"
    )
    if result["verdict"] == "EVIDENCED":
        out.append(f"结论：EVIDENCED（两侧 score ≥ {result['min_score']:.2f}，位置/尺度差可读）")
    else:
        out.append(f"结论：UNEVIDENCED（{result['unevidenced_reason']}）——缺证据，不是 pass")
    out.append("注意：地标被裁 / 重复纹理 / 遮挡 / 光照突变都会让本读数失效；不判定 pass/fail。")
    return "\n".join(out)


# ─────────────────────────────── 自检 ───────────────────────────────

def selftest():
    rng = np.random.default_rng(20261118)
    failures = []
    checks = []

    def check(cond, label, detail=None):
        checks.append(label)
        if not cond:
            failures.append((label, detail))

    H, W = 360, 640
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    base = np.dstack([xx / W * 200.0, yy / H * 200.0, np.full_like(xx, 90.0)]).astype(np.int16)
    base = np.clip(base + rng.integers(-5, 6, base.shape, dtype=np.int16), 0, 255).astype(np.uint8)

    # 地标：高对比 + 不对称 + 唯一噪声，保证 TM_CCOEFF_NORMED 有单一峰
    lh, lw = 84, 112
    land = np.full((lh, lw, 3), 18, np.uint8)
    cv2.rectangle(land, (2, 2), (lw - 3, lh - 3), (245, 245, 245), 3)
    for k in range(-lh, lw, 16):
        cv2.line(land, (k, lh - 3), (k + lh, 3), (210, 210, 210), 2)
    cv2.circle(land, (lw // 3, lh // 2), 12, (30, 170, 240), -1)
    cv2.rectangle(land, (int(lw * 0.62), int(lh * 0.16)), (int(lw * 0.86), int(lh * 0.44)), (230, 120, 40), -1)
    land = np.clip(land.astype(np.int16) + rng.integers(-18, 19, land.shape, dtype=np.int16), 0, 255).astype(np.uint8)

    def paste(canvas, patch, cx, cy, scale=1.0):
        ph, pw = patch.shape[:2]
        if scale != 1.0:
            patch = cv2.resize(patch, (max(1, int(round(pw * scale))), max(1, int(round(ph * scale)))),
                               interpolation=cv2.INTER_LINEAR)
        ph, pw = patch.shape[:2]
        x = int(round(cx * canvas.shape[1] - pw / 2))
        y = int(round(cy * canvas.shape[0] - ph / 2))
        canvas[y:y + ph, x:x + pw] = patch
        return (x, y, x + pw, y + ph)

    prev = base.copy()
    next_img = base.copy()
    box_prev = paste(prev, land, 0.30, 0.35, 1.0)
    paste(next_img, land, 0.62, 0.50, 1.3)

    scales = parse_scales("0.4:1.8:0.1")
    res = probe_arrays(prev, next_img, land, scales)
    f = res["frames"]
    d = res["delta"]
    check(res["verdict"] == "EVIDENCED", "① 合成对判 EVIDENCED", res["verdict"])
    check(abs(f["prev"]["cx"] - 0.30) < 0.02 and abs(f["prev"]["cy"] - 0.35) < 0.02,
          "① prev 中心命中真值 (0.30, 0.35)", (f["prev"]["cx"], f["prev"]["cy"]))
    check(abs(f["next"]["cx"] - 0.62) < 0.02 and abs(f["next"]["cy"] - 0.50) < 0.02,
          "① next 中心命中真值 (0.62, 0.50)", (f["next"]["cx"], f["next"]["cy"]))
    check(d["dx"] > 0.2, "① dx 方向/量级正确（> +0.20，真值 +0.32）", d["dx"])
    check(d["dy"] > 0.08, "① dy 方向正确（> +0.08，真值 +0.15）", d["dy"])
    check(d["scale_ratio"] > 1.05, "① scale 比率 > 1（真值 1.3）", d["scale_ratio"])

    # ② --crop 路径：直接从 prev 裁模板，prev 位置取裁切框
    x0, y0, x1, y1 = box_prev
    tpl_crop = prev[y0:y1, x0:x1].copy()
    res2 = probe_arrays(prev, next_img, tpl_crop, scales, prev_box=box_prev)
    check(res2["frames"]["prev"]["provenance"] == "crop-from-prev", "② crop 模式 prev 来源标记正确")
    check(res2["verdict"] == "EVIDENCED" and res2["delta"]["dx"] > 0.2,
          "② crop 模式仍能读出右移", (res2["verdict"], res2["delta"]["dx"]))

    # ③ 不相关模板 → UNEVIDENCED（缺证据，不是 pass）
    noise = rng.integers(0, 256, (64, 64, 3), dtype=np.uint8)
    res3 = probe_arrays(prev, next_img, noise, scales)
    check(res3["verdict"] == "UNEVIDENCED", "③ 无关模板判 UNEVIDENCED", res3["verdict"])
    check(bool(res3["unevidenced_reason"]), "③ UNEVIDENCED 带原因", res3["unevidenced_reason"])

    # ④ 纯色模板 → ProbeError（不是硬跑）
    flat = np.full((40, 40, 3), 120, np.uint8)
    try:
        probe_arrays(prev, next_img, flat, scales)
        check(False, "④ 纯色模板应报 ProbeError")
    except ProbeError:
        check(True, "④ 纯色模板报 ProbeError")

    if failures:
        print(f"❌ selftest 失败 {len(failures)}/{len(checks)}")
        for label, detail in failures:
            print(f"  - {label}" + (f"\n    {detail!r}" if detail is not None else ""))
        return 1
    print(f"✅ selftest 通过（{len(checks)} 项断言）")
    print("① 合成位移/缩放方向与量级 · ② --crop 路径 · ③ 无关模板 UNEVIDENCED · ④ 纯色模板报错")
    return 0


# ─────────────────────────────── CLI ───────────────────────────────

USAGE = f"""用法：
  python3 scripts/spatial-probe.py --prev a.png --next b.png --template landmark.png [--scales 0.4:1.8:0.1] [--json]
  python3 scripts/spatial-probe.py --prev a.png --next b.png --crop x0,y0,x1,y1 [--json]
  python3 scripts/spatial-probe.py --selftest
  python3 scripts/spatial-probe.py --help

说明：
  多尺度 cv2.matchTemplate 在两张静帧里定位同一个地标，输出归一化中心/框、score、
  dx/dy（归一化）与尺度比。{BANNER}。

  --template 与 --crop 二选一；--crop 的四值全 ≤ 1 时按归一化比例，否则按像素。

退出码：0=EVIDENCED；1=UNEVIDENCED（至少一侧 score < {SCORE_MIN}）；2=用法/读图/匹配错误。"""


def main(argv=None):
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument("--prev")
    ap.add_argument("--next")
    ap.add_argument("--template")
    ap.add_argument("--crop")
    ap.add_argument("--scales", default="0.4:1.8:0.1")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--help", "-h", action="store_true")
    args = ap.parse_args(argv)

    if args.help:
        print(USAGE)
        return 0
    if args.selftest:
        return selftest()

    if not args.prev or not args.next:
        print(f"缺少 --prev / --next\n\n{USAGE}", file=sys.stderr)
        return 2
    if bool(args.template) == bool(args.crop):
        print(f"--template 与 --crop 必须二选一\n\n{USAGE}", file=sys.stderr)
        return 2

    try:
        scales = parse_scales(args.scales)
        prev = imread_any(args.prev)
        nxt = imread_any(args.next)
        if args.crop:
            prev_box, crop_mode = parse_crop(args.crop, prev.shape[1], prev.shape[0])
            x0, y0, x1, y1 = prev_box
            tpl = prev[y0:y1, x0:x1].copy()
        else:
            crop_mode = ""
            prev_box = None
            tpl = imread_any(args.template)
        if tpl.shape[0] > prev.shape[0] or tpl.shape[1] > prev.shape[1]:
            raise ProbeError(
                f"模板 {tpl.shape[1]}×{tpl.shape[0]} 比 prev 画面 {prev.shape[1]}×{prev.shape[0]} 还大"
            )
        result = probe_arrays(prev, nxt, tpl, scales, prev_box=prev_box)
        result["crop_mode"] = crop_mode
        result["inputs"] = {"prev": args.prev, "next": args.next, "template": args.template, "crop": args.crop}
    except ProbeError as e:
        print(f"❌ {e}", file=sys.stderr)
        return 2

    if args.json:
        print(f"{BANNER}（stderr 提示，stdout 只输出 JSON）", file=sys.stderr)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(render_human(result, args))
    return 0 if result["verdict"] == "EVIDENCED" else 1


if __name__ == "__main__":
    sys.exit(main())
