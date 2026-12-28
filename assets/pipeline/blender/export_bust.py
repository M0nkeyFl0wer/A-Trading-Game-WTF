#!/usr/bin/env python3
"""Headless Blender 4.0 Draco .glb exporter, 5-expression renderer & validator.

Dual-mode script:
1) Inside Blender (`blender --background <char>.blend --python export_bust.py -- ...`):
   - Resets all morph targets to 0 and exports `bust.glb` (with Draco if available).
   - Validates the exported `.glb` binary against strict budgets & morph-target contract.
   - Renders all 5 canonical tell expressions (`neutral`, `confident`, `nervous`,
     `gloating`, `tilted`) as camera-locked 1:1 PNGs ready for `pack-assets.mjs`.

2) Standalone Python (`python3 export_bust.py --validate-only path/to/bust.glb`):
   - Validates any `.glb` file without requiring Blender (CI / unit test friendly).
"""

from __future__ import annotations

import argparse
import json
import os
import struct
import sys
from pathlib import Path
from typing import Any

EXPRESSIONS: tuple[str, ...] = ("neutral", "confident", "nervous", "gloating", "tilted")
REQUIRED_MORPH_TARGETS: tuple[str, ...] = ("confident", "nervous", "gloating", "tilted", "mouthOpen")

MAX_GLB_BYTES = 2 * 1024 * 1024  # 2 MiB
MAX_TRIANGLES = 15_000
MAX_TEXTURE_DIM = 1024

GLB_MAGIC = 0x46546C67  # b"glTF"
GLB_CHUNK_JSON = 0x4E4F534A  # b"JSON"
GLB_CHUNK_BIN = 0x004E4942  # b"BIN\0"


# ---------------------------------------------------------------------------
# Pure-Python glTF 2.0 (.glb) binary validator (zero external dependencies)
# ---------------------------------------------------------------------------

def _png_dimensions(data: bytes) -> tuple[int, int] | None:
    if len(data) >= 24 and data[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack(">II", data[16:24])
        return (w, h)
    return None


def _jpeg_dimensions(data: bytes) -> tuple[int, int] | None:
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        return None
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        if marker in (0xC0, 0xC1, 0xC2):
            h, w = struct.unpack(">HH", data[i + 5 : i + 9])
            return (w, h)
        if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
            i += 2
            continue
        seg_len = struct.unpack(">H", data[i + 2 : i + 4])[0]
        i += 2 + seg_len
    return None


def _webp_dimensions(data: bytes) -> tuple[int, int] | None:
    if len(data) < 30 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return None
    chunk = data[12:16]
    if chunk == b"VP8X":
        w = 1 + int.from_bytes(data[24:27], "little")
        h = 1 + int.from_bytes(data[27:30], "little")
        return (w, h)
    if chunk == b"VP8 " and len(data) >= 30:
        w, h = struct.unpack("<HH", data[26:30])
        return (w & 0x3FFF, h & 0x3FFF)
    if chunk == b"VP8L" and len(data) >= 25:
        bits = struct.unpack("<I", data[21:25])[0]
        w = (bits & 0x3FFF) + 1
        h = ((bits >> 14) & 0x3FFF) + 1
        return (w, h)
    return None


def _image_dimensions(data: bytes) -> tuple[int, int] | None:
    return _png_dimensions(data) or _jpeg_dimensions(data) or _webp_dimensions(data)


def parse_glb(glb_path: Path) -> tuple[dict[str, Any], bytes]:
    raw = glb_path.read_bytes()
    if len(raw) < 20:
        raise ValueError(f"GLB file too small ({len(raw)} bytes): {glb_path}")
    magic, version, length = struct.unpack_from("<III", raw, 0)
    if magic != GLB_MAGIC:
        raise ValueError(f"Invalid GLB magic 0x{magic:08x} in {glb_path}")
    if version != 2:
        raise ValueError(f"Unsupported glTF version {version} (expected 2)")
    if length > len(raw):
        raise ValueError(f"Truncated GLB: header declares {length} bytes, file has {len(raw)}")

    offset = 12
    gltf_json: dict[str, Any] | None = None
    bin_chunk = b""

    while offset + 8 <= length:
        chunk_len, chunk_type = struct.unpack_from("<II", raw, offset)
        offset += 8
        chunk_data = raw[offset : offset + chunk_len]
        offset += chunk_len
        if chunk_type == GLB_CHUNK_JSON:
            gltf_json = json.loads(chunk_data.decode("utf-8"))
        elif chunk_type == GLB_CHUNK_BIN:
            bin_chunk = chunk_data

    if gltf_json is None:
        raise ValueError(f"GLB missing JSON chunk: {glb_path}")
    return gltf_json, bin_chunk


def validate_glb(
    glb_path: Path,
    max_bytes: int = MAX_GLB_BYTES,
    max_triangles: int = MAX_TRIANGLES,
    max_texture_dim: int = MAX_TEXTURE_DIM,
    required_morphs: tuple[str, ...] = REQUIRED_MORPH_TARGETS,
) -> dict[str, Any]:
    """Validate a .glb against Track 1 budgets and morph-target contract.

    Returns a summary dict on success; raises ValueError with all violations otherwise.
    """
    errors: list[str] = []
    if not glb_path.is_file():
        raise ValueError(f"GLB file not found: {glb_path}")

    size_bytes = glb_path.stat().st_size
    if size_bytes > max_bytes:
        errors.append(f"GLB size {size_bytes} bytes exceeds budget of {max_bytes} bytes")

    gltf, bin_chunk = parse_glb(glb_path)
    accessors = gltf.get("accessors", [])
    meshes = gltf.get("meshes", [])
    if not meshes:
        errors.append("GLB contains no meshes")

    total_tris = 0
    found_morphs: set[str] = set()

    for mesh in meshes:
        target_names = mesh.get("extras", {}).get("targetNames", [])
        if isinstance(target_names, list):
            found_morphs.update(str(n) for n in target_names)
        for prim in mesh.get("primitives", []):
            mode = prim.get("mode", 4)  # 4 = TRIANGLES
            if "indices" in prim:
                idx_acc = accessors[prim["indices"]]
                count = int(idx_acc.get("count", 0))
            else:
                pos_idx = prim.get("attributes", {}).get("POSITION")
                count = int(accessors[pos_idx].get("count", 0)) if pos_idx is not None else 0

            if mode == 4:
                total_tris += count // 3
            elif mode in (5, 6):  # TRIANGLE_STRIP / TRIANGLE_FAN
                total_tris += max(0, count - 2)

            targets = prim.get("targets", [])
            if targets and target_names and len(targets) != len(target_names):
                errors.append(
                    f"Mesh {mesh.get('name', '?')!r}: primitive has {len(targets)} morph targets "
                    f"but extras.targetNames lists {len(target_names)}"
                )

    if total_tris == 0:
        errors.append("GLB has 0 triangles")
    elif total_tris > max_triangles:
        errors.append(f"Triangle count {total_tris} exceeds budget of {max_triangles}")

    missing_morphs = [m for m in required_morphs if m not in found_morphs]
    if missing_morphs:
        errors.append(
            f"Missing required morph targets: {missing_morphs} (found: {sorted(found_morphs)})"
        )

    # Check embedded image dimensions if any
    buffer_views = gltf.get("bufferViews", [])
    textures_checked = 0
    for img in gltf.get("images", []):
        if "bufferView" in img and bin_chunk:
            bv = buffer_views[img["bufferView"]]
            start = int(bv.get("byteOffset", 0))
            end = start + int(bv.get("byteLength", 0))
            dims = _image_dimensions(bin_chunk[start:end])
            if dims:
                textures_checked += 1
                w, h = dims
                if w > max_texture_dim or h > max_texture_dim:
                    errors.append(
                        f"Embedded texture {img.get('name', '?')!r} is {w}x{h}, exceeds {max_texture_dim}px"
                    )

    if errors:
        raise ValueError("GLB validation failed:\n  - " + "\n  - ".join(errors))

    return {
        "path": str(glb_path),
        "bytes": size_bytes,
        "triangles": total_tris,
        "morphTargets": sorted(found_morphs),
        "dracoCompressed": "KHR_draco_mesh_compression" in gltf.get("extensionsUsed", []),
        "texturesChecked": textures_checked,
    }


# ---------------------------------------------------------------------------
# Blender headless export & 5-expression render
# ---------------------------------------------------------------------------

def _has_draco_library() -> bool:
    """Detect whether Blender's glTF addon has libextern_draco.so available."""
    try:
        from io_scene_gltf2.io.com import gltf2_io_draco_compression_extension as draco_ext

        return bool(draco_ext.dll_exists(quiet=True))
    except Exception:
        return False


def _find_bust_object(bpy_mod: Any, name: str | None = None) -> Any:
    if name:
        obj = bpy_mod.data.objects.get(name)
        if obj is None or obj.type != "MESH":
            raise RuntimeError(f"Mesh object {name!r} not found in blend file")
        return obj
    if "CharacterBust" in bpy_mod.data.objects:
        return bpy_mod.data.objects["CharacterBust"]
    mesh_objs = [o for o in bpy_mod.data.objects if o.type == "MESH" and o.data.shape_keys]
    if len(mesh_objs) == 1:
        return mesh_objs[0]
    raise RuntimeError(
        "Could not uniquely locate bust mesh object (expected 'CharacterBust' or a single mesh with shape keys)"
    )


def _reset_shape_keys(obj: Any) -> None:
    if not obj.data.shape_keys:
        return
    for kb in obj.data.shape_keys.key_blocks:
        if kb.name != "Basis":
            kb.value = 0.0


def export_and_render_in_blender(args: argparse.Namespace) -> None:
    import bpy

    out_dir = Path(args.out_dir).resolve() / args.id
    out_dir.mkdir(parents=True, exist_ok=True)

    bust = _find_bust_object(bpy, args.mesh_name)
    _reset_shape_keys(bust)

    # Select only mesh objects for clean glTF export (exclude studio lights/camera)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            obj.select_set(True)
    bpy.context.view_layer.objects.active = bust

    glb_path = out_dir / "bust.glb"
    use_draco = (not args.no_draco) and _has_draco_library()
    if not args.no_draco and not use_draco:
        print("[export_bust] note: libextern_draco.so unavailable in this Blender build; exporting uncompressed .glb")

    bpy.ops.export_scene.gltf(
        filepath=str(glb_path),
        export_format="GLB",
        use_selection=True,
        export_apply=False,  # preserve shape keys!
        export_morph=True,
        export_morph_normal=True,
        export_normals=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_draco_mesh_compression_enable=use_draco,
    )

    summary = validate_glb(
        glb_path,
        max_bytes=args.max_bytes,
        max_triangles=args.max_triangles,
        max_texture_dim=args.max_texture_dim,
    )
    print(f"[export_bust] GLB valid: {json.dumps(summary)}")

    if args.skip_renders:
        return

    scene = bpy.context.scene
    if scene.camera is None:
        cam = bpy.data.objects.get("BustCamera")
        if cam is None:
            raise RuntimeError("No active camera found in scene (expected BustCamera)")
        scene.camera = cam

    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.use_denoising = False
    scene.cycles.samples = args.samples
    scene.render.resolution_x = args.size
    scene.render.resolution_y = args.size
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"

    key_blocks = bust.data.shape_keys.key_blocks if bust.data.shape_keys else {}

    for expr in EXPRESSIONS:
        _reset_shape_keys(bust)
        if expr != "neutral":
            if expr not in key_blocks:
                raise RuntimeError(f"Missing shape key {expr!r} on {bust.name!r}")
            key_blocks[expr].value = 1.0
        bpy.context.view_layer.update()

        png_path = out_dir / f"{expr}.png"
        scene.render.filepath = str(png_path)
        bpy.ops.render.render(write_still=True)
        print(f"[export_bust] rendered {expr} -> {png_path} ({os.path.getsize(png_path)} bytes)")

    _reset_shape_keys(bust)


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = argv[1:]

    parser = argparse.ArgumentParser(description="Export & validate bust.glb + render 5 expression stills")
    parser.add_argument("--validate-only", type=Path, help="Validate an existing .glb file without Blender")
    parser.add_argument("--id", default="template", help="Character id (dealer|bull|bear|whale|rookie|template)")
    parser.add_argument("--out-dir", default="assets/raw", help="Raw output parent directory")
    parser.add_argument("--mesh-name", default=None, help="Explicit bust mesh object name")
    parser.add_argument("--size", type=int, default=512, help="Square render resolution in pixels")
    parser.add_argument("--samples", type=int, default=32, help="Cycles samples per expression render")
    parser.add_argument("--skip-renders", action="store_true", help="Export and validate .glb only")
    parser.add_argument("--no-draco", action="store_true", help="Disable Draco even if available")
    parser.add_argument("--max-bytes", type=int, default=MAX_GLB_BYTES)
    parser.add_argument("--max-triangles", type=int, default=MAX_TRIANGLES)
    parser.add_argument("--max-texture-dim", type=int, default=MAX_TEXTURE_DIM)
    return parser.parse_args(argv)


def main() -> None:
    args = parse_args()
    if args.validate_only is not None:
        try:
            summary = validate_glb(
                args.validate_only,
                max_bytes=args.max_bytes,
                max_triangles=args.max_triangles,
                max_texture_dim=args.max_texture_dim,
            )
            print(json.dumps(summary, indent=2))
        except ValueError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            sys.exit(1)
        return

    export_and_render_in_blender(args)


if __name__ == "__main__":
    main()
