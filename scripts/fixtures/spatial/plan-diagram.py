#!/usr/bin/env python3
"""Draw the camera-sheet floor plan for fixtures/spatial/greybox.obj.

Coordinates match the fixture: x,z in metres, north wall at z=-5 with a
window gap x in [-0.9,0.9]; short wall at z=-3; steps at x in [-4.8,-2.2],
z in [1.2,2.2].  Camera positions/targets mirror spatial-blockout-render.mjs.

Usage:
  python3 scripts/fixtures/spatial/plan-diagram.py [out.png]
"""
import math
import sys
from PIL import Image, ImageDraw, ImageFont

W, H = 1000, 760
SCALE, CX, CY = 35, 500, 360
img = Image.new("RGB", (W, H), "#111111")
d = ImageDraw.Draw(img)
font_path = "/System/Library/Fonts/Supplemental/Arial.ttf"
font = ImageFont.truetype(font_path, 18)
small = ImageFont.truetype(font_path, 14)


def P(x, z):
    return (CX + x * SCALE, CY + z * SCALE)


def line(a, b, color, width=3):
    d.line([P(*a), P(*b)], fill=color, width=width)


def label(x, z, text, color="#e6e6e6", f=small):
    px, py = P(x, z)
    d.text((px, py), text, font=f, fill=color)


def dot(x, z, color="#ffcc00", r=6):
    px, py = P(x, z)
    d.ellipse([px - r, py - r, px + r, py + r], fill=color, outline="#000000")


def arrow(a, b, color="#ffcc00", width=2):
    ax, ay = P(*a)
    bx, by = P(*b)
    d.line([ax, ay, bx, by], fill=color, width=width)
    ang = math.atan2(by - ay, bx - ax)
    L = 10
    d.polygon(
        [
            (bx, by),
            (bx - L * math.cos(ang - 0.4), by - L * math.sin(ang - 0.4)),
            (bx - L * math.cos(ang + 0.4), by - L * math.sin(ang + 0.4)),
        ],
        fill=color,
    )


# floor + side walls
d.rectangle([P(-5, -5), P(5, 5)], fill="#3a3a3a", outline="#888888", width=2)
line((-5, -5), (-5, 5), "#b8b8b8", 5)
line((5, -5), (5, 5), "#b8b8b8", 5)
# north wall with window gap
line((-5, -5), (-0.9, -5), "#e8e8e8", 6)
line((0.9, -5), (5, -5), "#e8e8e8", 6)
# short wall
line((-2.2, -3), (2.2, -3), "#d08a4a", 6)
# steps
for xa, xb, zz in [(-4.8, -2.2, 1.2), (-4.6, -2.4, 1.6), (-4.4, -2.6, 2.0)]:
    p0 = P(xa, zz)
    p1 = P(xb, zz + 0.35)
    d.rectangle([p0[0], p0[1], p1[0], p1[1]], outline="#9ad0ff", width=2)
# labels
label(0, -5.75, "N wall + window (gap x -0.9..0.9)", "#ffffff", font)
label(-1.2, -2.65, "short wall", "#f0b070")
label(-4.9, 2.45, "steps", "#9ad0ff")
label(-4.7, -4.7, "floor", "#c8c8c8")
# cameras: name, position (x,z), target (x,z), color
cams = [
    ("plan", (0, 7), (0, -2), "#ffcc00"),
    ("wide", (8, 9), (0, -2), "#7fd4ff"),
    ("inside", (0, 0.5), (0, -5), "#ff8f8f"),
    ("outside", (0, -7), (0, -3), "#9be89b"),
]
for name, a, b, color in cams:
    arrow(a, b, color, 2)
    dot(*a, color, 6)
    px, py = P(*a)
    d.text((px + 8, py - 8), name, font=small, fill=color)
# title / legend
d.text((30, 24), "Greybox camera sheet (same mesh, 4 cameras)", font=font, fill="#ffffff")
d.text(
    (30, 52),
    "plan (above) / wide 3/4 / inside window / outside window; arrows = camera look-at",
    font=small,
    fill="#bdbdbd",
)
d.text(
    (30, 730),
    "Blue thin = steps; orange = short wall; white thick = N wall with window gap; dots = camera positions (world x,z)",
    font=small,
    fill="#9a9a9a",
)
out = sys.argv[1] if len(sys.argv) > 1 else "/tmp/blockout-render/plan-diagram.png"
img.save(out)
print(f"saved {out}")
