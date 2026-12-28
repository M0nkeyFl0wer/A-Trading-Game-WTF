#!/usr/bin/env python3
"""Build assets/pipeline/blender/base_bust_template.blend in Blender 4.0+.

Generates a clean, stylized, game-ready character bust with:
- Standardized 1:1 framing camera (`BustCamera`) and 3-point studio lighting
- Clean stylized head, brow, eyes, eyelids, nose, continuous curved lips,
  teeth/mouth interior, neck, and tailored trading-floor jacket shoulders
- Exact required morph targets (shape keys) on `CharacterBust`:
    Basis (neutral), confident, nervous, gloating, tilted, mouthOpen
- Clean PBR Principled BSDF materials that export to glTF 2.0 (.glb) and render
  crisply down to 40 px mobile seat thumbnails.

Usage:
    blender --background --python assets/pipeline/blender/build_base_bust.py -- \
        --out assets/pipeline/blender/base_bust_template.blend
"""

from __future__ import annotations

import argparse
import math
import os
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="Generate base_bust_template.blend")
    parser.add_argument(
        "--out",
        default="assets/pipeline/blender/base_bust_template.blend",
        help="Destination .blend path",
    )
    parser.add_argument(
        "--accent",
        default="#6366f1",
        help="Rim-light and tie/accent hex colour (default: DEALER indigo)",
    )
    return parser.parse_args(argv)


def hex_to_linear_rgb(hex_color: str) -> tuple[float, float, float]:
    h = hex_color.strip().lstrip("#")
    if len(h) != 6:
        raise ValueError(f"Expected 6-digit hex color, got {hex_color!r}")
    srgb = [int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]

    def to_lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (to_lin(srgb[0]), to_lin(srgb[1]), to_lin(srgb[2]))


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_material(
    name: str,
    color_hex: str,
    roughness: float = 0.5,
    metallic: float = 0.0,
    emission_hex: str | None = None,
    emission_strength: float = 0.0,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    r, g, b = hex_to_linear_rgb(color_hex)
    bsdf.inputs["Base Color"].default_value = (r, g, b, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emission_hex and emission_strength > 0.0:
        er, eg, eb = hex_to_linear_rgb(emission_hex)
        bsdf.inputs["Emission Color"].default_value = (er, eg, eb, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def _assign_faces(bm: bmesh.types.BMesh, verts: list[bmesh.types.BMVert], mat_index: int) -> None:
    vert_set = {v for v in verts if v.is_valid}
    for f in bm.faces:
        if all(v in vert_set for v in f.verts):
            f.material_index = mat_index
            f.smooth = True


def add_uv_sphere(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    scale: tuple[float, float, float],
    mat_index: int,
    u_segments: int = 24,
    v_segments: int = 16,
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> list[bmesh.types.BMVert]:
    ret = bmesh.ops.create_uvsphere(bm, u_segments=u_segments, v_segments=v_segments, radius=1.0)
    verts = ret["verts"]
    mat = (
        Matrix.Translation(Vector(center))
        @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
    )
    bmesh.ops.transform(bm, matrix=mat, verts=verts)
    _assign_faces(bm, verts, mat_index)
    return verts


def add_cylinder(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    radius1: float,
    radius2: float,
    depth: float,
    mat_index: int,
    segments: int = 20,
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
) -> list[bmesh.types.BMVert]:
    ret = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius1,
        radius2=radius2,
        depth=depth,
    )
    verts = ret["verts"]
    mat = (
        Matrix.Translation(Vector(center))
        @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
    )
    bmesh.ops.transform(bm, matrix=mat, verts=verts)
    _assign_faces(bm, verts, mat_index)
    return verts


def add_capsule_strip(
    bm: bmesh.types.BMesh,
    points: list[tuple[float, float, float]],
    radius_y: float,
    radius_z: float,
    mat_index: int,
    ring_segments: int = 10,
) -> list[bmesh.types.BMVert]:
    """Create a smooth continuous tubular strip along 3D control points (great for brows & lips)."""
    rings: list[list[bmesh.types.BMVert]] = []
    all_verts: list[bmesh.types.BMVert] = []
    n_pts = len(points)

    for i, pt in enumerate(points):
        p = Vector(pt)
        # Taper softly at the ends for natural organic corners
        t = i / max(1, n_pts - 1)
        taper = 0.55 + 0.45 * math.sin(t * math.pi)
        ry = radius_y * taper
        rz = radius_z * taper

        ring: list[bmesh.types.BMVert] = []
        for s in range(ring_segments):
            ang = (2.0 * math.pi * s) / ring_segments
            vy = p.y + math.cos(ang) * ry
            vz = p.z + math.sin(ang) * rz
            v = bm.verts.new((p.x, vy, vz))
            ring.append(v)
            all_verts.append(v)
        rings.append(ring)

    # Connect rings with quads
    for i in range(n_pts - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for s in range(ring_segments):
            sn = (s + 1) % ring_segments
            f = bm.faces.new((r0[s], r1[s], r1[sn], r0[sn]))
            f.material_index = mat_index
            f.smooth = True

    # Cap both ends smoothly
    f_start = bm.faces.new(list(reversed(rings[0])))
    f_start.material_index = mat_index
    f_start.smooth = True
    f_end = bm.faces.new(rings[-1])
    f_end.material_index = mat_index
    f_end.smooth = True

    return all_verts


def build_bust_mesh(accent_hex: str) -> bpy.types.Object:
    """Build a single stylized bust mesh with stable BMVert groups for shape keys.

    Coordinate convention (Blender):
      +X = character's left (viewer's right when facing -Y)
      -Y = front of face (camera looks from -Y toward +Y; glTF exports +Z forward)
      +Z = up (eyes at Z ≈ 0.34, top of head Z ≈ 0.62, base of bust Z ≈ -0.44)
    """
    bm = bmesh.new()

    # Material slots:
    # 0 = Skin, 1 = Hair/Brow, 2 = Jacket, 3 = Shirt, 4 = Accent/Tie,
    # 5 = EyeWhite, 6 = Pupil/MouthInterior, 7 = Lips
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
        "torso": [],
    }

    def tag(name: str, verts: list[bmesh.types.BMVert]) -> None:
        groups_verts[name].extend(verts)

    # --- Torso / Tailored Trading-Floor Jacket ---
    shoulders = add_uv_sphere(
        bm, (0.0, 0.04, -0.34), (0.60, 0.28, 0.30), mat_index=2, u_segments=32, v_segments=18
    )
    for v in shoulders:
        if v.co.z < -0.45:
            v.co.z = -0.45
    tag("torso", shoulders)

    # Smooth V-neck shirt front & sculpted collar
    shirt = add_cylinder(
        bm, (0.0, -0.15, -0.25), radius1=0.14, radius2=0.11, depth=0.30,
        mat_index=3, segments=20, scale=(1.1, 0.55, 1.0),
    )
    collar_pts_l = [(0.04, -0.17, -0.14), (0.10, -0.15, -0.10), (0.14, -0.05, -0.08)]
    collar_pts_r = [(-0.14, -0.05, -0.08), (-0.10, -0.15, -0.10), (-0.04, -0.17, -0.14)]
    collar_l = add_capsule_strip(bm, collar_pts_l, radius_y=0.032, radius_z=0.036, mat_index=3, ring_segments=10)
    collar_r = add_capsule_strip(bm, collar_pts_r, radius_y=0.032, radius_z=0.036, mat_index=3, ring_segments=10)
    tag("torso", shirt + collar_l + collar_r)

    # Smooth jacket lapels
    lapel_l = add_cylinder(
        bm, (0.16, -0.18, -0.27), radius1=0.075, radius2=0.055, depth=0.34,
        mat_index=2, segments=16, rot_euler=(0.08, 0.24, -0.18), scale=(1.0, 0.45, 1.0),
    )
    lapel_r = add_cylinder(
        bm, (-0.16, -0.18, -0.27), radius1=0.075, radius2=0.055, depth=0.34,
        mat_index=2, segments=16, rot_euler=(0.08, -0.24, 0.18), scale=(1.0, 0.45, 1.0),
    )
    tag("torso", lapel_l + lapel_r)

    # Tie (character accent color)
    tie_knot = add_uv_sphere(bm, (0.0, -0.225, -0.16), (0.045, 0.032, 0.040), mat_index=4, u_segments=14, v_segments=10)
    tie_blade = add_cylinder(
        bm, (0.0, -0.232, -0.31), radius1=0.055, radius2=0.032, depth=0.26,
        mat_index=4, segments=14, scale=(1.0, 0.35, 1.0),
    )
    tag("torso", tie_knot + tie_blade)

    # Neck
    neck = add_cylinder(bm, (0.0, 0.01, -0.02), radius1=0.132, radius2=0.114, depth=0.25, mat_index=0, segments=22)
    tag("torso", neck)

    # --- Sculpted Stylized Head (single continuous mesh with smooth jaw taper) ---
    head = add_uv_sphere(bm, (0.0, 0.0, 0.31), (0.265, 0.285, 0.335), mat_index=0, u_segments=36, v_segments=24)
    for v in head:
        z_rel = v.co.z - 0.31
        # Smooth V-taper toward chin without any seam
        if z_rel < 0.0:
            t = min(1.0, abs(z_rel) / 0.335)
            x_taper = 1.0 - 0.42 * (t ** 1.35)
            v.co.x *= x_taper
            if v.co.y < 0.0:
                # Subtle forward chin projection
                v.co.y -= 0.028 * math.sin(t * math.pi)
        # Subtle cheekbone fullness
        if -0.08 < z_rel < 0.04 and v.co.y < -0.04:
            v.co.x *= 1.04
    tag("head", head)

    # Ears
    ear_l = add_uv_sphere(bm, (0.255, 0.02, 0.295), (0.042, 0.060, 0.088), mat_index=0, u_segments=14, v_segments=10)
    ear_r = add_uv_sphere(bm, (-0.255, 0.02, 0.295), (0.042, 0.060, 0.088), mat_index=0, u_segments=14, v_segments=10)
    tag("head", ear_l + ear_r)

    # Smooth stylized nose (rounded teardrop bridge)
    nose = add_uv_sphere(
        bm, (0.0, -0.275, 0.265), (0.036, 0.055, 0.068),
        mat_index=0, u_segments=16, v_segments=12, rot_euler=(-0.18, 0.0, 0.0),
    )
    tag("head", nose)

    # --- Clean Stylized Hair Cap (smooth sculpted dome + side sweep, zero overlap jaggies) ---
    hair_dome = add_uv_sphere(bm, (0.0, 0.025, 0.39), (0.282, 0.300, 0.275), mat_index=1, u_segments=32, v_segments=20)
    for v in hair_dome:
        # Clean diagonal hairline across forehead
        hairline = 0.445 + 0.055 * math.sin(v.co.x * 4.5 + 0.4)
        if v.co.y < -0.02 and v.co.z < hairline:
            v.co.z = hairline
        # Keep sides tidy above ears
        if abs(v.co.x) > 0.20 and v.co.z < 0.34:
            v.co.z = 0.34
    hair_quiff = add_uv_sphere(
        bm, (0.05, -0.11, 0.565), (0.21, 0.16, 0.095),
        mat_index=1, u_segments=20, v_segments=12, rot_euler=(0.14, -0.10, 0.15),
    )
    tag("hair", hair_dome + hair_quiff)

    # --- Eyes (crisp sclera + dark pupil + subtle catchlight look) ---
    eye_y = -0.232
    eye_z = 0.342
    eye_x = 0.102

    sclera_l = add_uv_sphere(bm, (eye_x, eye_y, eye_z), (0.054, 0.038, 0.050), mat_index=5, u_segments=18, v_segments=12)
    sclera_r = add_uv_sphere(bm, (-eye_x, eye_y, eye_z), (0.054, 0.038, 0.050), mat_index=5, u_segments=18, v_segments=12)
    pupil_l = add_uv_sphere(bm, (eye_x, eye_y - 0.031, eye_z), (0.027, 0.017, 0.029), mat_index=6, u_segments=14, v_segments=10)
    pupil_r = add_uv_sphere(bm, (-eye_x, eye_y - 0.031, eye_z), (0.027, 0.017, 0.029), mat_index=6, u_segments=14, v_segments=10)
    tag("eye_l", sclera_l + pupil_l)
    tag("eye_r", sclera_r + pupil_r)

    # Smooth curved upper eyelids
    lid_pts_l = [(eye_x - 0.058, eye_y - 0.008, eye_z + 0.038), (eye_x, eye_y - 0.028, eye_z + 0.054), (eye_x + 0.058, eye_y - 0.004, eye_z + 0.038)]
    lid_pts_r = [(-eye_x - 0.058, eye_y - 0.004, eye_z + 0.038), (-eye_x, eye_y - 0.028, eye_z + 0.054), (-eye_x + 0.058, eye_y - 0.008, eye_z + 0.038)]
    lid_l = add_capsule_strip(bm, lid_pts_l, radius_y=0.022, radius_z=0.016, mat_index=0, ring_segments=10)
    lid_r = add_capsule_strip(bm, lid_pts_r, radius_y=0.022, radius_z=0.016, mat_index=0, ring_segments=10)
    tag("eyelid_l", lid_l)
    tag("eyelid_r", lid_r)

    # --- Expressive Curved Eyebrows (readable silhouette at 40px) ---
    brow_pts_l = [
        (0.038, -0.264, 0.422),
        (0.075, -0.272, 0.432),
        (0.118, -0.264, 0.430),
        (0.165, -0.238, 0.418),
    ]
    brow_pts_r = [
        (-0.165, -0.238, 0.418),
        (-0.118, -0.264, 0.430),
        (-0.075, -0.272, 0.432),
        (-0.038, -0.264, 0.422),
    ]
    brow_l = add_capsule_strip(bm, brow_pts_l, radius_y=0.018, radius_z=0.018, mat_index=1, ring_segments=10)
    brow_r = add_capsule_strip(bm, brow_pts_r, radius_y=0.018, radius_z=0.018, mat_index=1, ring_segments=10)
    tag("brow_l", brow_l)
    tag("brow_r", brow_r)

    # --- Smooth Continuous Stylized Mouth + Hidden Interior & Teeth ---
    mouth_cavity = add_uv_sphere(bm, (0.0, -0.240, 0.145), (0.075, 0.025, 0.022), mat_index=6, u_segments=16, v_segments=10)
    tag("head", mouth_cavity)

    teeth = add_uv_sphere(bm, (0.0, -0.246, 0.152), (0.062, 0.014, 0.013), mat_index=5, u_segments=14, v_segments=8)
    tag("teeth", teeth)

    n_lip = 9
    upper_pts: list[tuple[float, float, float]] = []
    lower_pts: list[tuple[float, float, float]] = []
    for i in range(n_lip):
        t = (i / (n_lip - 1)) * 2.0 - 1.0  # -1..1
        lx = t * 0.082
        ly = -0.270 + (t * t) * 0.026
        cupid = 0.004 * math.cos(t * math.pi * 1.5)
        upper_pts.append((lx, ly, 0.155 + cupid))
        lower_pts.append((lx, ly, 0.141 - 0.003 * (1.0 - t * t)))

    upper_lip = add_capsule_strip(bm, upper_pts, radius_y=0.013, radius_z=0.010, mat_index=7, ring_segments=10)
    lower_lip = add_capsule_strip(bm, lower_pts, radius_y=0.013, radius_z=0.010, mat_index=7, ring_segments=10)
    tag("mouth_upper", upper_lip)
    tag("mouth_lower", lower_lip)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    # CRITICAL: Update vertex indices ONCE after ALL geometry ops are finished
    bm.verts.ensure_lookup_table()
    bm.verts.index_update()
    groups: dict[str, list[int]] = {
        name: sorted({v.index for v in vlist if v.is_valid})
        for name, vlist in groups_verts.items()
    }

    mesh = bpy.data.meshes.new("CharacterBustMesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("CharacterBust", mesh)
    bpy.context.collection.objects.link(obj)

    # Attach PBR materials
    materials = [
        make_material("Mat_Skin", "#e6b89c", roughness=0.56),
        make_material("Mat_Hair", "#1e293b", roughness=0.42),
        make_material("Mat_Jacket", "#1e293b", roughness=0.60, metallic=0.05),
        make_material("Mat_Shirt", "#f1f5f9", roughness=0.52),
        make_material("Mat_Accent", accent_hex, roughness=0.35, metallic=0.15, emission_hex=accent_hex, emission_strength=0.16),
        make_material("Mat_EyeWhite", "#f8fafc", roughness=0.18),
        make_material("Mat_DarkFeature", "#0f172a", roughness=0.22),
        make_material("Mat_Lips", "#b86b5e", roughness=0.45),
    ]
    for mat in materials:
        obj.data.materials.append(mat)

    # Create Basis + 5 required morph targets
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
        )
    )
    head_pivot = Vector((0.0, 0.0, 0.04))
    brow_l_pivot = Vector((0.102, -0.264, 0.428))
    brow_r_pivot = Vector((-0.102, -0.264, 0.428))

    # 1. confident: subtle chin lift, asymmetric raised brow, cool smirk
    sk_conf = make_key("confident")
    translate_group(sk_conf, groups["brow_l"], Vector((0.0, 0.0, 0.026)))
    rotate_group_around(sk_conf, groups["brow_l"], brow_l_pivot, Euler((0.0, 0.14, 0.0), "XYZ"))
    translate_group(sk_conf, groups["brow_r"], Vector((0.0, 0.0, -0.008)))
    translate_group(sk_conf, groups["eyelid_l"] + groups["eyelid_r"], Vector((0.0, 0.0, -0.016)))
    for idx in groups["mouth_upper"] + groups["mouth_lower"]:
        p = sk_conf.data[idx].co
        lift = max(0.0, (p.x + 0.03) * 0.28) + (p.x * p.x) * 1.4
        sk_conf.data[idx].co = Vector((p.x * 1.06, p.y, p.z + lift))
    rotate_group_around(sk_conf, head_all, head_pivot, Euler((0.08, 0.0, -0.07), "XYZ"))

    # 2. nervous: worried /\ inner brows raised, wide eyes glancing sideways, downturned mouth
    sk_nerv = make_key("nervous")
    rotate_group_around(sk_nerv, groups["brow_l"], brow_l_pivot, Euler((0.0, 0.36, 0.0), "XYZ"))
    rotate_group_around(sk_nerv, groups["brow_r"], brow_r_pivot, Euler((0.0, -0.36, 0.0), "XYZ"))
    translate_group(sk_nerv, groups["brow_l"] + groups["brow_r"], Vector((0.0, 0.0, 0.022)))
    translate_group(sk_nerv, groups["eyelid_l"] + groups["eyelid_r"], Vector((0.0, 0.0, 0.018)))
    translate_group(sk_nerv, groups["eye_l"] + groups["eye_r"], Vector((0.015, 0.0, 0.005)))
    for idx in groups["mouth_upper"] + groups["mouth_lower"]:
        p = sk_nerv.data[idx].co
        droop = -(p.x * p.x) * 3.0 - 0.006
        sk_nerv.data[idx].co = Vector((p.x * 0.88, p.y, p.z + droop))
    rotate_group_around(sk_nerv, head_all, head_pivot, Euler((-0.07, 0.05, 0.05), "XYZ"))

    # 3. gloating: broad toothy grin, happy squinted eyes, forward lean
    sk_gloat = make_key("gloating")
    translate_group(sk_gloat, groups["brow_l"] + groups["brow_r"], Vector((0.0, 0.0, 0.030)))
    translate_group(sk_gloat, groups["eyelid_l"] + groups["eyelid_r"], Vector((0.0, 0.0, -0.024)))
    for idx in groups["mouth_upper"]:
        p = sk_gloat.data[idx].co
        sk_gloat.data[idx].co = Vector((p.x * 1.24, p.y - 0.005, p.z + 0.012 + (p.x * p.x) * 3.8))
    for idx in groups["mouth_lower"]:
        p = sk_gloat.data[idx].co
        sk_gloat.data[idx].co = Vector((p.x * 1.20, p.y - 0.005, p.z - 0.022 + (p.x * p.x) * 4.4))
    translate_group(sk_gloat, groups["teeth"], Vector((0.0, -0.014, 0.002)))
    translate_group(sk_gloat, head_all, Vector((0.0, -0.035, 0.012)))
    rotate_group_around(sk_gloat, head_all, head_pivot, Euler((0.07, 0.0, 0.0), "XYZ"))

    # 4. tilted: steep angry \/ brows, intense glare, open grimace/scowl
    sk_tilt = make_key("tilted")
    rotate_group_around(sk_tilt, groups["brow_l"], brow_l_pivot, Euler((0.0, -0.44, 0.0), "XYZ"))
    rotate_group_around(sk_tilt, groups["brow_r"], brow_r_pivot, Euler((0.0, 0.44, 0.0), "XYZ"))
    translate_group(sk_tilt, groups["brow_l"] + groups["brow_r"], Vector((0.0, -0.008, -0.028)))
    translate_group(sk_tilt, groups["eyelid_l"] + groups["eyelid_r"], Vector((0.0, 0.0, 0.015)))
    for idx in groups["mouth_upper"]:
        p = sk_tilt.data[idx].co
        sk_tilt.data[idx].co = Vector((p.x * 1.08, p.y, p.z + 0.014 - (p.x * p.x) * 3.4))
    for idx in groups["mouth_lower"]:
        p = sk_tilt.data[idx].co
        sk_tilt.data[idx].co = Vector((p.x * 1.06, p.y, p.z - 0.024 - (p.x * p.x) * 2.2))
    rotate_group_around(sk_tilt, head_all, head_pivot, Euler((-0.10, -0.04, 0.0), "XYZ"))

    # 5. mouthOpen: clean vertical mouth opening for ElevenLabs audio lip-sync
    sk_mouth = make_key("mouthOpen")
    for idx in groups["mouth_upper"]:
        p = sk_mouth.data[idx].co
        center_w = max(0.0, 1.0 - abs(p.x) / 0.095)
        sk_mouth.data[idx].co = Vector((p.x * 0.94, p.y, p.z + 0.010 * center_w))
    for idx in groups["mouth_lower"]:
        p = sk_mouth.data[idx].co
        center_w = max(0.0, 1.0 - abs(p.x) / 0.095)
        sk_mouth.data[idx].co = Vector((p.x * 0.92, p.y, p.z - 0.044 * center_w - 0.006))
    translate_group(sk_mouth, groups["teeth"], Vector((0.0, -0.008, 0.003)))

    return obj


def setup_camera_and_lighting(accent_hex: str) -> None:
    scene = bpy.context.scene

    # Dark slate studio world matching apps/web dark UI
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    r, g, b = hex_to_linear_rgb("#0f172a")
    bg.inputs["Color"].default_value = (r, g, b, 1.0)
    bg.inputs["Strength"].default_value = 0.7

    # Camera: 85mm portrait lens framing head & shoulders, eyes on upper third
    cam_data = bpy.data.cameras.new("BustCamera")
    cam_data.lens = 85.0
    cam_data.clip_start = 0.1
    cam_data.clip_end = 50.0
    cam_obj = bpy.data.objects.new("BustCamera", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = Vector((0.0, -2.55, 0.24))
    direction = Vector((0.0, 0.0, 0.20)) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam_obj

    def add_area_light(
        name: str,
        location: tuple[float, float, float],
        target: tuple[float, float, float],
        energy: float,
        size: float,
        color_hex: str,
    ) -> None:
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.energy = energy
        ldata.size = size
        ldata.color = hex_to_linear_rgb(color_hex)
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = Vector(location)
        d = Vector(target) - lobj.location
        lobj.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()

    add_area_light("KeyLight", (-1.5, -1.8, 1.3), (0.0, 0.0, 0.25), energy=95.0, size=1.4, color_hex="#fff5e6")
    add_area_light("FillLight", (1.8, -1.4, 0.5), (0.0, 0.0, 0.20), energy=38.0, size=1.8, color_hex="#cbd5e1")
    add_area_light("RimLight", (1.1, 1.6, 1.1), (0.0, 0.0, 0.30), energy=150.0, size=1.0, color_hex=accent_hex)

    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.use_denoising = False
    scene.cycles.samples = 32
    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    vt_items = [i.identifier for i in scene.view_settings.bl_rna.properties["view_transform"].enum_items]
    scene.view_settings.view_transform = "AgX" if "AgX" in vt_items else "Filmic"


def main() -> None:
    args = parse_args()
    out_path = Path(args.out).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    clear_scene()
    obj = build_bust_mesh(args.accent)
    setup_camera_and_lighting(args.accent)

    tri_count = sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)
    key_names = [k.name for k in obj.data.shape_keys.key_blocks]
    print(f"[build_base_bust] mesh={obj.name} tris={tri_count} shape_keys={key_names}")

    bpy.ops.wm.save_as_mainfile(filepath=str(out_path))
    print(f"[build_base_bust] saved -> {out_path} ({os.path.getsize(out_path)} bytes)")


if __name__ == "__main__":
    main()
