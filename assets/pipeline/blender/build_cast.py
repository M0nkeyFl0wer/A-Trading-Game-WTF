#!/usr/bin/env python3
"""Build all 5 distinct stylized character busts (.blend) from the shared rig standard.

Generates per-character .blend files under `assets/pipeline/blender/characters/`:
  - dealer.blend  (black suit, indigo bowtie, sleek hair, calm market-maker tells)
  - bull.blend    (broad shoulders, emerald jacket, swept auburn hair, loud tells)
  - bear.blend    (dark-rimmed glasses, trim beard, charcoal blazer + crimson turtleneck)
  - whale.blend   (broad jaw, silver swept hair, tinted sunglasses, navy suit + cyan tie)
  - rookie.blend  (youthful rounder head, tousled hair, amber hoodie + neck headphones, huge tells)

Every generated mesh uses the exact Track 1 contract:
  - Mesh name: `CharacterBust`, <= 15,000 tris
  - Shape keys: Basis (neutral), confident, nervous, gloating, tilted, mouthOpen
  - Shared `BustCamera` + 3-point lighting with character accent rim light

Usage:
    blender --background --python assets/pipeline/blender/build_cast.py -- \
        [--only dealer,bull] [--out-dir assets/pipeline/blender/characters]
"""

from __future__ import annotations

import argparse
import math
import os
import sys
from pathlib import Path
from typing import Any

import bmesh
import bpy
from mathutils import Euler, Vector

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from build_base_bust import (  # noqa: E402
    add_capsule_strip,
    add_cylinder,
    add_uv_sphere,
    clear_scene,
    make_material,
    setup_camera_and_lighting,
)

CAST_SPECS: dict[str, dict[str, Any]] = {
    "dealer": {
        "accent": "#6366f1",
        "skin": "#e3b396",
        "hair": "#1e293b",
        "jacket": "#111827",
        "shirt": "#f8fafc",
        "lips": "#b56a5d",
        "tell_scale": 0.80,
        "head_scale": (0.260, 0.282, 0.335),
        "shoulder_scale": (0.58, 0.27, 0.29),
        "eye_scale": 1.0,
        "brow_thickness": 0.017,
        "neckwear": "bowtie",
        "hair_style": "sleek",
        "glasses": None,
        "beard": False,
        "headphones": False,
    },
    "bull": {
        "accent": "#22c55e",
        "skin": "#dda37e",
        "hair": "#6b3118",
        "jacket": "#14532d",
        "shirt": "#f8fafc",
        "lips": "#ad6354",
        "tell_scale": 1.15,
        "head_scale": (0.280, 0.292, 0.330),
        "shoulder_scale": (0.65, 0.30, 0.31),
        "eye_scale": 1.02,
        "brow_thickness": 0.023,
        "neckwear": "tie",
        "hair_style": "spiky",
        "glasses": None,
        "beard": False,
        "headphones": False,
    },
    "bear": {
        "accent": "#ef4444",
        "skin": "#ebd0be",
        "hair": "#475569",
        "jacket": "#1f2937",
        "shirt": "#991b1b",
        "lips": "#b8746a",
        "tell_scale": 0.92,
        "head_scale": (0.252, 0.280, 0.342),
        "shoulder_scale": (0.56, 0.26, 0.29),
        "eye_scale": 0.96,
        "brow_thickness": 0.020,
        "neckwear": "turtleneck",
        "hair_style": "parted",
        "glasses": "analyst",
        "beard": True,
        "headphones": False,
    },
    "whale": {
        "accent": "#06b6d4",
        "skin": "#d6a98b",
        "hair": "#cbd5e1",
        "jacket": "#0f172a",
        "shirt": "#e2e8f0",
        "lips": "#a86458",
        "tell_scale": 0.72,
        "head_scale": (0.292, 0.300, 0.332),
        "shoulder_scale": (0.68, 0.31, 0.32),
        "eye_scale": 0.95,
        "brow_thickness": 0.022,
        "neckwear": "tie",
        "hair_style": "swept_back",
        "glasses": "shades",
        "beard": False,
        "headphones": False,
    },
    "rookie": {
        "accent": "#f59e0b",
        "skin": "#f0c6ab",
        "hair": "#7c4528",
        "jacket": "#b45309",
        "shirt": "#1e293b",
        "lips": "#c6776a",
        "tell_scale": 1.30,
        "head_scale": (0.268, 0.278, 0.312),
        "shoulder_scale": (0.53, 0.25, 0.27),
        "eye_scale": 1.18,
        "brow_thickness": 0.017,
        "neckwear": "hoodie",
        "hair_style": "tousled",
        "glasses": None,
        "beard": False,
        "headphones": True,
    },
}


def build_character_bust(char_id: str, spec: dict[str, Any]) -> bpy.types.Object:
    bm = bmesh.new()

    # Material slots:
    # 0=Skin, 1=Hair, 2=Jacket, 3=Shirt/Inner, 4=Accent,
    # 5=EyeWhite, 6=DarkFeature, 7=Lips, 8=Frame/Metal, 9=Lens
    groups_verts: dict[str, list[bmesh.types.BMVert]] = {
        "head": [],
        "hair": [],
        "brow_l": [],
        "brow_r": [],
        "eye_l": [],
        "eye_r": [],
        "eyelid_l": [],
        "eyelid_r": [],
        "mouth_upper": [],
        "mouth_lower": [],
        "teeth": [],
        "props_head": [],
        "torso": [],
    }

    def tag(name: str, verts: list[bmesh.types.BMVert]) -> None:
        groups_verts[name].extend(verts)

    sh_sx, sh_sy, sh_sz = spec["shoulder_scale"]
    hx, hy, hz = spec["head_scale"]

    # --- Torso / Outfit ---
    shoulders = add_uv_sphere(
        bm, (0.0, 0.04, -0.34), (sh_sx, sh_sy, sh_sz), mat_index=2, u_segments=32, v_segments=16
    )
    for v in shoulders:
        if v.co.z < -0.45:
            v.co.z = -0.45
    tag("torso", shoulders)

    neckwear = spec["neckwear"]
    if neckwear == "turtleneck":
        tneck = add_cylinder(
            bm, (0.0, 0.01, -0.07), radius1=0.148, radius2=0.136, depth=0.16, mat_index=3, segments=22
        )
        chest = add_cylinder(
            bm, (0.0, -0.15, -0.26), radius1=0.145, radius2=0.125, depth=0.28,
            mat_index=3, segments=20, scale=(1.1, 0.55, 1.0),
        )
        lapel_l = add_cylinder(
            bm, (0.17, -0.18, -0.27), radius1=0.075, radius2=0.055, depth=0.34,
            mat_index=2, segments=14, rot_euler=(0.08, 0.24, -0.18), scale=(1.0, 0.45, 1.0),
        )
        lapel_r = add_cylinder(
            bm, (-0.17, -0.18, -0.27), radius1=0.075, radius2=0.055, depth=0.34,
            mat_index=2, segments=14, rot_euler=(0.08, -0.24, 0.18), scale=(1.0, 0.45, 1.0),
        )
        # Crimson pocket square accent
        pocket = add_uv_sphere(bm, (0.28, -0.22, -0.32), (0.055, 0.025, 0.032), mat_index=4, u_segments=12, v_segments=8)
        tag("torso", tneck + chest + lapel_l + lapel_r + pocket)
    elif neckwear == "hoodie":
        tee = add_cylinder(
            bm, (0.0, -0.14, -0.26), radius1=0.14, radius2=0.12, depth=0.28,
            mat_index=3, segments=18, scale=(1.05, 0.52, 1.0),
        )
        hood_ring = add_capsule_strip(
            bm,
            [
                (-0.18, -0.13, -0.12),
                (-0.20, 0.04, -0.07),
                (0.0, 0.16, -0.04),
                (0.20, 0.04, -0.07),
                (0.18, -0.13, -0.12),
            ],
            radius_y=0.065,
            radius_z=0.055,
            mat_index=2,
            ring_segments=10,
        )
        # Hoodie drawstrings
        str_l = add_cylinder(bm, (0.075, -0.23, -0.27), 0.011, 0.011, 0.22, mat_index=5, segments=8)
        str_r = add_cylinder(bm, (-0.075, -0.23, -0.27), 0.011, 0.011, 0.22, mat_index=5, segments=8)
        tag("torso", tee + hood_ring + str_l + str_r)
    else:
        shirt = add_cylinder(
            bm, (0.0, -0.15, -0.25), radius1=0.14, radius2=0.11, depth=0.30,
            mat_index=3, segments=20, scale=(1.1, 0.55, 1.0),
        )
        collar_l = add_capsule_strip(
            bm, [(0.04, -0.17, -0.14), (0.10, -0.15, -0.10), (0.14, -0.05, -0.08)],
            radius_y=0.032, radius_z=0.035, mat_index=3, ring_segments=10,
        )
        collar_r = add_capsule_strip(
            bm, [(-0.14, -0.05, -0.08), (-0.10, -0.15, -0.10), (-0.04, -0.17, -0.14)],
            radius_y=0.032, radius_z=0.035, mat_index=3, ring_segments=10,
        )
        lapel_l = add_cylinder(
            bm, (0.17, -0.18, -0.27), radius1=0.078, radius2=0.055, depth=0.34,
            mat_index=2, segments=14, rot_euler=(0.08, 0.24, -0.18), scale=(1.0, 0.45, 1.0),
        )
        lapel_r = add_cylinder(
            bm, (-0.17, -0.18, -0.27), radius1=0.078, radius2=0.055, depth=0.34,
            mat_index=2, segments=14, rot_euler=(0.08, -0.24, 0.18), scale=(1.0, 0.45, 1.0),
        )
        tag("torso", shirt + collar_l + collar_r + lapel_l + lapel_r)

        if neckwear == "bowtie":
            knot = add_uv_sphere(bm, (0.0, -0.228, -0.155), (0.032, 0.024, 0.030), mat_index=4, u_segments=12, v_segments=8)
            wing_l = add_uv_sphere(
                bm, (0.068, -0.225, -0.155), (0.064, 0.022, 0.046),
                mat_index=4, u_segments=12, v_segments=8, rot_euler=(0.0, 0.18, 0.0),
            )
            wing_r = add_uv_sphere(
                bm, (-0.068, -0.225, -0.155), (0.064, 0.022, 0.046),
                mat_index=4, u_segments=12, v_segments=8, rot_euler=(0.0, -0.18, 0.0),
            )
            tag("torso", knot + wing_l + wing_r)
        else:
            tie_knot = add_uv_sphere(bm, (0.0, -0.225, -0.16), (0.045, 0.032, 0.040), mat_index=4, u_segments=12, v_segments=8)
            tie_blade = add_cylinder(
                bm, (0.0, -0.232, -0.31), radius1=0.056, radius2=0.032, depth=0.26,
                mat_index=4, segments=14, scale=(1.0, 0.35, 1.0),
            )
            tag("torso", tie_knot + tie_blade)

    if spec["headphones"]:
        cup_l = add_uv_sphere(bm, (0.18, -0.15, -0.11), (0.055, 0.075, 0.075), mat_index=8, u_segments=14, v_segments=10)
        cup_r = add_uv_sphere(bm, (-0.18, -0.15, -0.11), (0.055, 0.075, 0.075), mat_index=8, u_segments=14, v_segments=10)
        pad_l = add_uv_sphere(bm, (0.155, -0.16, -0.11), (0.035, 0.060, 0.060), mat_index=4, u_segments=12, v_segments=8)
        pad_r = add_uv_sphere(bm, (-0.155, -0.16, -0.11), (0.035, 0.060, 0.060), mat_index=4, u_segments=12, v_segments=8)
        band = add_capsule_strip(
            bm,
            [(-0.18, -0.11, -0.10), (-0.17, 0.05, -0.05), (0.0, 0.13, -0.03), (0.17, 0.05, -0.05), (0.18, -0.11, -0.10)],
            radius_y=0.022,
            radius_z=0.022,
            mat_index=8,
            ring_segments=8,
        )
        tag("torso", cup_l + cup_r + pad_l + pad_r + band)

    # Neck
    neck = add_cylinder(bm, (0.0, 0.01, -0.02), radius1=0.132, radius2=0.114, depth=0.25, mat_index=0, segments=20)
    tag("torso", neck)

    # --- Head ---
    head = add_uv_sphere(bm, (0.0, 0.0, 0.31), (hx, hy, hz), mat_index=0, u_segments=34, v_segments=22)
    jaw_taper = 0.26 if char_id in ("whale", "bull") else 0.42
    for v in head:
        z_rel = v.co.z - 0.31
        if z_rel < 0.0:
            t = min(1.0, abs(z_rel) / hz)
            v.co.x *= 1.0 - jaw_taper * (t ** 1.35)
            if v.co.y < 0.0:
                v.co.y -= 0.026 * math.sin(t * math.pi)
        if -0.08 < z_rel < 0.04 and v.co.y < -0.04:
            v.co.x *= 1.04
    tag("head", head)

    ear_l = add_uv_sphere(bm, (hx * 0.96, 0.02, 0.295), (0.042, 0.060, 0.086), mat_index=0, u_segments=12, v_segments=8)
    ear_r = add_uv_sphere(bm, (-hx * 0.96, 0.02, 0.295), (0.042, 0.060, 0.086), mat_index=0, u_segments=12, v_segments=8)
    nose = add_uv_sphere(
        bm, (0.0, -hy * 0.96, 0.265), (0.036, 0.054, 0.066),
        mat_index=0, u_segments=14, v_segments=10, rot_euler=(-0.18, 0.0, 0.0),
    )
    tag("head", ear_l + ear_r + nose)

    # Trim analyst beard for BEAR (sits below lower lip so mouth tells remain fully visible)
    if spec["beard"]:
        beard = add_uv_sphere(bm, (0.0, -0.055, 0.085), (hx * 0.72, hy * 0.70, 0.115), mat_index=1, u_segments=20, v_segments=14)
        for v in beard:
            if v.co.z > 0.122:
                v.co.z = 0.122
        tag("head", beard)

    # --- Hair Styles (strong per-character silhouette at 40px) ---
    hair_style = spec["hair_style"]
    hair_dome = add_uv_sphere(bm, (0.0, 0.025, 0.39), (hx * 1.07, hy * 1.06, hz * 0.82), mat_index=1, u_segments=28, v_segments=18)
    for v in hair_dome:
        hairline = 0.445 + 0.045 * math.sin(v.co.x * 4.2 + 0.4)
        if v.co.y < -0.02 and v.co.z < hairline:
            v.co.z = hairline
        if abs(v.co.x) > hx * 0.78 and v.co.z < 0.34:
            v.co.z = 0.34
    hair_parts = list(hair_dome)

    if hair_style == "sleek":
        hair_parts += add_uv_sphere(
            bm, (0.04, -0.10, 0.565), (0.21, 0.16, 0.085),
            mat_index=1, u_segments=18, v_segments=12, rot_euler=(0.14, -0.10, 0.14),
        )
    elif hair_style == "spiky":
        # Dynamic upward trading-floor energy spikes (framed cleanly inside 1:1 square)
        for sx, sy, sz, rot_y in [(-0.11, -0.09, 0.57, -0.25), (0.0, -0.12, 0.59, 0.0), (0.12, -0.08, 0.57, 0.28), (0.05, -0.02, 0.58, 0.12)]:
            hair_parts += add_cylinder(
                bm, (sx, sy, sz), radius1=0.068, radius2=0.015, depth=0.14,
                mat_index=1, segments=12, rot_euler=(-0.28, rot_y, 0.0),
            )
    elif hair_style == "parted":
        hair_parts += add_uv_sphere(bm, (-0.11, -0.09, 0.555), (0.16, 0.15, 0.085), mat_index=1, u_segments=16, v_segments=10)
        hair_parts += add_uv_sphere(bm, (0.12, -0.09, 0.545), (0.14, 0.14, 0.075), mat_index=1, u_segments=16, v_segments=10)
    elif hair_style == "swept_back":
        hair_parts += add_uv_sphere(
            bm, (0.0, 0.03, 0.585), (0.26, 0.24, 0.105),
            mat_index=1, u_segments=20, v_segments=12, rot_euler=(0.22, 0.0, 0.0),
        )
        # Distinguished side temples
        hair_parts += add_uv_sphere(bm, (hx * 0.94, -0.02, 0.42), (0.05, 0.12, 0.12), mat_index=1, u_segments=12, v_segments=8)
        hair_parts += add_uv_sphere(bm, (-hx * 0.94, -0.02, 0.42), (0.05, 0.12, 0.12), mat_index=1, u_segments=12, v_segments=8)
    elif hair_style == "tousled":
        # Messy youthful fringe tufts
        for tx, ty, tz, rx, ry in [
            (-0.14, -0.15, 0.53, 0.25, -0.3),
            (-0.04, -0.19, 0.55, 0.35, -0.1),
            (0.07, -0.18, 0.55, 0.30, 0.15),
            (0.16, -0.13, 0.52, 0.20, 0.35),
            (0.0, -0.02, 0.60, 0.0, 0.0),
        ]:
            hair_parts += add_uv_sphere(
                bm, (tx, ty, tz), (0.10, 0.09, 0.075),
                mat_index=1, u_segments=14, v_segments=10, rot_euler=(rx, ry, 0.0),
            )
    tag("hair", hair_parts)

    # --- Eyes & Eyelids ---
    eye_scale = spec["eye_scale"]
    eye_y = -hy * 0.82
    eye_z = 0.342
    eye_x = hx * 0.385

    sclera_l = add_uv_sphere(bm, (eye_x, eye_y, eye_z), (0.052 * eye_scale, 0.036, 0.049 * eye_scale), mat_index=5, u_segments=16, v_segments=12)
    sclera_r = add_uv_sphere(bm, (-eye_x, eye_y, eye_z), (0.052 * eye_scale, 0.036, 0.049 * eye_scale), mat_index=5, u_segments=16, v_segments=12)
    pupil_l = add_uv_sphere(bm, (eye_x, eye_y - 0.030, eye_z), (0.027 * eye_scale, 0.017, 0.029 * eye_scale), mat_index=6, u_segments=14, v_segments=10)
    pupil_r = add_uv_sphere(bm, (-eye_x, eye_y - 0.030, eye_z), (0.027 * eye_scale, 0.017, 0.029 * eye_scale), mat_index=6, u_segments=14, v_segments=10)
    tag("eye_l", sclera_l + pupil_l)
    tag("eye_r", sclera_r + pupil_r)

    lid_l = add_capsule_strip(
        bm,
        [(eye_x - 0.056, eye_y - 0.008, eye_z + 0.038 * eye_scale), (eye_x, eye_y - 0.028, eye_z + 0.053 * eye_scale), (eye_x + 0.056, eye_y - 0.004, eye_z + 0.038 * eye_scale)],
        radius_y=0.022, radius_z=0.016, mat_index=0, ring_segments=8,
    )
    lid_r = add_capsule_strip(
        bm,
        [(-eye_x - 0.056, eye_y - 0.004, eye_z + 0.038 * eye_scale), (-eye_x, eye_y - 0.028, eye_z + 0.053 * eye_scale), (-eye_x + 0.056, eye_y - 0.008, eye_z + 0.038 * eye_scale)],
        radius_y=0.022, radius_z=0.016, mat_index=0, ring_segments=8,
    )
    tag("eyelid_l", lid_l)
    tag("eyelid_r", lid_r)

    # --- Glasses / Shades Props ---
    glasses = spec["glasses"]
    if glasses in ("analyst", "shades"):
        gy = eye_y - 0.055
        is_shades = glasses == "shades"
        ring_r = 0.072 if is_shades else 0.068
        glass_verts: list[bmesh.types.BMVert] = []
        for sign in (1.0, -1.0):
            cx = sign * eye_x
            # Rim loop around eye
            rim_pts = []
            for k in range(13):
                ang = (2.0 * math.pi * k) / 12
                rim_pts.append((cx + math.cos(ang) * ring_r, gy, eye_z + math.sin(ang) * (ring_r * 0.78)))
            glass_verts += add_capsule_strip(bm, rim_pts, radius_y=0.010, radius_z=0.010, mat_index=8, ring_segments=6)
            if is_shades:
                glass_verts += add_uv_sphere(
                    bm, (cx, gy + 0.004, eye_z), (ring_r * 0.94, 0.008, ring_r * 0.72),
                    mat_index=9, u_segments=14, v_segments=8,
                )
            # Temple arms back to ears
            glass_verts += add_capsule_strip(
                bm,
                [(cx + sign * ring_r, gy, eye_z + 0.01), (sign * hx * 0.95, 0.0, eye_z)],
                radius_y=0.008, radius_z=0.008, mat_index=8, ring_segments=6,
            )
        # Bridge
        glass_verts += add_capsule_strip(
            bm, [(-eye_x + ring_r * 0.9, gy, eye_z + 0.01), (0.0, gy - 0.008, eye_z + 0.015), (eye_x - ring_r * 0.9, gy, eye_z + 0.01)],
            radius_y=0.009, radius_z=0.009, mat_index=8, ring_segments=6,
        )
        tag("props_head", glass_verts)

    # --- Eyebrows ---
    bt = spec["brow_thickness"]
    brow_y = -hy * 0.94
    brow_z = 0.432 if glasses else 0.425
    brow_l = add_capsule_strip(
        bm,
        [(0.038, brow_y, brow_z), (0.076, brow_y - 0.008, brow_z + 0.010), (0.120, brow_y, brow_z + 0.008), (0.168, brow_y + 0.025, brow_z - 0.004)],
        radius_y=bt, radius_z=bt, mat_index=1, ring_segments=8,
    )
    brow_r = add_capsule_strip(
        bm,
        [(-0.168, brow_y + 0.025, brow_z - 0.004), (-0.120, brow_y, brow_z + 0.008), (-0.076, brow_y - 0.008, brow_z + 0.010), (-0.038, brow_y, brow_z)],
        radius_y=bt, radius_z=bt, mat_index=1, ring_segments=8,
    )
    tag("brow_l", brow_l)
    tag("brow_r", brow_r)

    # --- Continuous Curved Mouth + Teeth ---
    mouth_y = -hy * 0.95
    mouth_cavity = add_uv_sphere(bm, (0.0, mouth_y + 0.030, 0.145), (0.074, 0.024, 0.022), mat_index=6, u_segments=14, v_segments=8)
    tag("head", mouth_cavity)
    teeth = add_uv_sphere(bm, (0.0, mouth_y + 0.024, 0.152), (0.060, 0.014, 0.013), mat_index=5, u_segments=12, v_segments=8)
    tag("teeth", teeth)

    n_lip = 9
    upper_pts, lower_pts = [], []
    for i in range(n_lip):
        t = (i / (n_lip - 1)) * 2.0 - 1.0
        lx = t * 0.082
        ly = mouth_y + (t * t) * 0.026
        cupid = 0.004 * math.cos(t * math.pi * 1.5)
        upper_pts.append((lx, ly, 0.155 + cupid))
        lower_pts.append((lx, ly, 0.141 - 0.003 * (1.0 - t * t)))

    upper_lip = add_capsule_strip(bm, upper_pts, radius_y=0.013, radius_z=0.010, mat_index=7, ring_segments=8)
    lower_lip = add_capsule_strip(bm, lower_pts, radius_y=0.013, radius_z=0.010, mat_index=7, ring_segments=8)
    tag("mouth_upper", upper_lip)
    tag("mouth_lower", lower_lip)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.verts.ensure_lookup_table()
    bm.verts.index_update()
    groups: dict[str, list[int]] = {
        name: sorted({v.index for v in vlist if v.is_valid})
        for name, vlist in groups_verts.items()
    }

    mesh = bpy.data.meshes.new(f"{char_id}_BustMesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("CharacterBust", mesh)
    bpy.context.collection.objects.link(obj)

    accent = spec["accent"]
    materials = [
        make_material("Mat_Skin", spec["skin"], roughness=0.56),
        make_material("Mat_Hair", spec["hair"], roughness=0.44),
        make_material("Mat_Jacket", spec["jacket"], roughness=0.60, metallic=0.05),
        make_material("Mat_Shirt", spec["shirt"], roughness=0.52),
        make_material("Mat_Accent", accent, roughness=0.34, metallic=0.15, emission_hex=accent, emission_strength=0.20),
        make_material("Mat_EyeWhite", "#f8fafc", roughness=0.18),
        make_material("Mat_DarkFeature", "#0f172a", roughness=0.22),
        make_material("Mat_Lips", spec["lips"], roughness=0.45),
        make_material("Mat_Frame", "#0f172a", roughness=0.25, metallic=0.65),
        make_material("Mat_ShadesLens", "#091826", roughness=0.08, metallic=0.45, emission_hex=accent, emission_strength=0.10),
    ]
    for mat in materials:
        obj.data.materials.append(mat)

    # Shape keys scaled by per-character tell expressiveness
    ts = float(spec["tell_scale"])
    basis = obj.shape_key_add(name="Basis", from_mix=False)
    basis.interpolation = "KEY_LINEAR"

    def make_key(name: str) -> bpy.types.ShapeKey:
        sk = obj.shape_key_add(name=name, from_mix=False)
        sk.value = 0.0
        sk.slider_min = 0.0
        sk.slider_max = 1.0
        return sk

    def rotate_group_around(sk: bpy.types.ShapeKey, indices: list[int], pivot: Vector, euler: Euler) -> None:
        rot = euler.to_matrix()
        for idx in indices:
            p = sk.data[idx].co
            sk.data[idx].co = pivot + rot @ (p - pivot)

    def translate_group(sk: bpy.types.ShapeKey, indices: list[int], delta: Vector) -> None:
        for idx in indices:
            sk.data[idx].co = sk.data[idx].co + delta

    head_all = sorted(
        set(
            groups["head"]
            + groups["hair"]
            + groups["brow_l"]
            + groups["brow_r"]
            + groups["eye_l"]
            + groups["eye_r"]
            + groups["eyelid_l"]
            + groups["eyelid_r"]
            + groups["mouth_upper"]
            + groups["mouth_lower"]
            + groups["teeth"]
            + groups["props_head"]
        )
    )
    head_pivot = Vector((0.0, 0.0, 0.04))
    brow_l_pivot = Vector((eye_x, brow_y, brow_z + 0.006))
    brow_r_pivot = Vector((-eye_x, brow_y, brow_z + 0.006))

    # 1. confident
    sk_conf = make_key("confident")
    translate_group(sk_conf, groups["brow_l"], Vector((0.0, 0.0, 0.025 * ts)))
    rotate_group_around(sk_conf, groups["brow_l"], brow_l_pivot, Euler((0.0, 0.14 * ts, 0.0), "XYZ"))
    translate_group(sk_conf, groups["brow_r"], Vector((0.0, 0.0, -0.008 * ts)))
    translate_group(sk_conf, groups["eyelid_l"] + groups["eyelid_r"], Vector((0.0, 0.0, -0.015 * ts)))
    for idx in groups["mouth_upper"] + groups["mouth_lower"]:
        p = sk_conf.data[idx].co
        lift = (max(0.0, (p.x + 0.03) * 0.28) + (p.x * p.x) * 1.4) * ts
        sk_conf.data[idx].co = Vector((p.x * (1.0 + 0.06 * ts), p.y, p.z + lift))
    rotate_group_around(sk_conf, head_all, head_pivot, Euler((0.08 * ts, 0.0, -0.07 * ts), "XYZ"))

    # 2. nervous
    sk_nerv = make_key("nervous")
    rotate_group_around(sk_nerv, groups["brow_l"], brow_l_pivot, Euler((0.0, 0.36 * ts, 0.0), "XYZ"))
    rotate_group_around(sk_nerv, groups["brow_r"], brow_r_pivot, Euler((0.0, -0.36 * ts, 0.0), "XYZ"))
    translate_group(sk_nerv, groups["brow_l"] + groups["brow_r"], Vector((0.0, 0.0, 0.022 * ts)))
    translate_group(sk_nerv, groups["eyelid_l"] + groups["eyelid_r"], Vector((0.0, 0.0, 0.018 * ts)))
    translate_group(sk_nerv, groups["eye_l"] + groups["eye_r"], Vector((0.015 * ts, 0.0, 0.005 * ts)))
    for idx in groups["mouth_upper"] + groups["mouth_lower"]:
        p = sk_nerv.data[idx].co
        droop = (-(p.x * p.x) * 3.0 - 0.006) * ts
        sk_nerv.data[idx].co = Vector((p.x * 0.90, p.y, p.z + droop))
    rotate_group_around(sk_nerv, head_all, head_pivot, Euler((-0.07 * ts, 0.05 * ts, 0.05 * ts), "XYZ"))

    # 3. gloating
    sk_gloat = make_key("gloating")
    translate_group(sk_gloat, groups["brow_l"] + groups["brow_r"], Vector((0.0, 0.0, 0.028 * ts)))
    translate_group(sk_gloat, groups["eyelid_l"] + groups["eyelid_r"], Vector((0.0, 0.0, -0.022 * ts)))
    for idx in groups["mouth_upper"]:
        p = sk_gloat.data[idx].co
        sk_gloat.data[idx].co = Vector((p.x * (1.0 + 0.22 * ts), p.y - 0.005, p.z + (0.012 + (p.x * p.x) * 3.6) * ts))
    for idx in groups["mouth_lower"]:
        p = sk_gloat.data[idx].co
        sk_gloat.data[idx].co = Vector((p.x * (1.0 + 0.18 * ts), p.y - 0.005, p.z + (-0.022 + (p.x * p.x) * 4.2) * ts))
    translate_group(sk_gloat, groups["teeth"], Vector((0.0, -0.014, 0.002)))
    translate_group(sk_gloat, head_all, Vector((0.0, -0.032 * ts, 0.010 * ts)))
    rotate_group_around(sk_gloat, head_all, head_pivot, Euler((0.07 * ts, 0.0, 0.0), "XYZ"))

    # 4. tilted
    sk_tilt = make_key("tilted")
    rotate_group_around(sk_tilt, groups["brow_l"], brow_l_pivot, Euler((0.0, -0.42 * ts, 0.0), "XYZ"))
    rotate_group_around(sk_tilt, groups["brow_r"], brow_r_pivot, Euler((0.0, 0.42 * ts, 0.0), "XYZ"))
    translate_group(sk_tilt, groups["brow_l"] + groups["brow_r"], Vector((0.0, -0.008, -0.026 * ts)))
    translate_group(sk_tilt, groups["eyelid_l"] + groups["eyelid_r"], Vector((0.0, 0.0, 0.015 * ts)))
    for idx in groups["mouth_upper"]:
        p = sk_tilt.data[idx].co
        sk_tilt.data[idx].co = Vector((p.x * 1.08, p.y, p.z + (0.013 - (p.x * p.x) * 3.2) * ts))
    for idx in groups["mouth_lower"]:
        p = sk_tilt.data[idx].co
        sk_tilt.data[idx].co = Vector((p.x * 1.06, p.y, p.z + (-0.022 - (p.x * p.x) * 2.2) * ts))
    rotate_group_around(sk_tilt, head_all, head_pivot, Euler((-0.09 * ts, -0.04 * ts, 0.0), "XYZ"))

    # 5. mouthOpen (uniform lip-sync opening across all characters)
    sk_mouth = make_key("mouthOpen")
    for idx in groups["mouth_upper"]:
        p = sk_mouth.data[idx].co
        cw = max(0.0, 1.0 - abs(p.x) / 0.095)
        sk_mouth.data[idx].co = Vector((p.x * 0.94, p.y, p.z + 0.010 * cw))
    for idx in groups["mouth_lower"]:
        p = sk_mouth.data[idx].co
        cw = max(0.0, 1.0 - abs(p.x) / 0.095)
        sk_mouth.data[idx].co = Vector((p.x * 0.92, p.y, p.z - 0.044 * cw - 0.006))
    translate_group(sk_mouth, groups["teeth"], Vector((0.0, -0.008, 0.003)))

    return obj


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    argv = argv[argv.index("--") + 1 :] if "--" in argv else []
    parser = argparse.ArgumentParser(description="Build 5 character .blend busts")
    parser.add_argument("--out-dir", default="assets/pipeline/blender/characters")
    parser.add_argument("--only", default="", help="Comma-separated subset of character ids")
    return parser.parse_args(argv)


def main() -> None:
    args = parse_args()
    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    selected = [s.strip().lower() for s in args.only.split(",") if s.strip()] if args.only else list(CAST_SPECS.keys())
    for cid in selected:
        if cid not in CAST_SPECS:
            raise SystemExit(f"Unknown character id: {cid!r}")
        spec = CAST_SPECS[cid]
        clear_scene()
        obj = build_character_bust(cid, spec)
        setup_camera_and_lighting(spec["accent"])
        tri_count = sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)
        blend_path = out_dir / f"{cid}.blend"
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
        print(f"[build_cast] {cid}: tris={tri_count} -> {blend_path} ({os.path.getsize(blend_path)} bytes)")


if __name__ == "__main__":
    main()
