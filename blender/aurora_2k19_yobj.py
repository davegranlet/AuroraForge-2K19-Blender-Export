#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Import a WWE 2K19 YOBJ character and optionally attach Aurora motion.

Usage:
  blender --background --python aurora_2k19_yobj.py -- \
    --yobj character.yobj [--animation motion.glb] [--out model.glb|model.blend|model.fbx]

The parser covers the 2K15-2K19 YOBJ/JBOY layout used by 2K19 character PACs.
It builds the skinned mesh, armature, vertex groups and materials. If an
Aurora 2K19 animation .glb is supplied, the motion is retargeted onto the model
armature by bone name, preserving source timing and root motion.

This is a mesh-preview/authoring aid. It does not modify game files.
"""

import argparse
import json
import math
import os
import struct
import sys
import tempfile
from collections import defaultdict

import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector


# YOBJ is Y-down. Blender is Z-up. This is applied to both mesh and skeleton.
AXIS = Matrix(((1.0, 0.0, 0.0, 0.0),
               (0.0, 0.0, 1.0, 0.0),
               (0.0, -1.0, 0.0, 0.0),
               (0.0, 0.0, 0.0, 1.0)))


def read_u32(data, offset, endian):
    return struct.unpack_from(endian + "I", data, offset)[0]


def read_i32(data, offset, endian):
    return struct.unpack_from(endian + "i", data, offset)[0]


def read_f32(data, offset, endian):
    return struct.unpack_from(endian + "f", data, offset)[0]


def read_u16(data, offset, endian):
    return struct.unpack_from(endian + "H", data, offset)[0]


def read_name(data, offset, length):
    raw = data[offset:offset + length]
    return raw.split(b"\0", 1)[0].decode("ascii", "replace").strip()


def is_helper_bone(name):
    """m###_#### cloth/physics deformers are not part of the visible rig."""
    return len(name) > 1 and name[0] == "m" and name[1].isdigit()


class Yobj:
    START = 8
    MESH_STRIDE = 184
    BONE_STRIDE = 80
    MATERIAL_STRIDE = 32

    def __init__(self, path):
        self.path = path
        self.data = open(path, "rb").read()
        magic = self.data[:4]
        if magic == b"JBOY":
            self.endian = ">"
        elif magic == b"YOBJ":
            be = read_u32(self.data, 4, ">")
            le = read_u32(self.data, 4, "<")
            self.endian = ">" if abs(len(self.data) - be) < abs(len(self.data) - le) else "<"
        else:
            raise ValueError("not a YOBJ/JBOY file: %s" % magic)
        self.version = read_u32(self.data, 0x10, self.endian)
        self.mesh_count = read_u32(self.data, 0x18, self.endian)
        self.mesh_table = read_u32(self.data, 0x1C, self.endian) + self.START
        self.bone_count = read_u32(self.data, 0x20, self.endian)
        self.skeleton = read_u32(self.data, 0x28, self.endian) + self.START
        self.materials = read_u32(self.data, 0x30, self.endian) + self.START
        self.material_count = read_u32(self.data, 0x34, self.endian)
        self.texture_names = self._read_texture_names()
        self.material_texture_indices = self._read_material_texture_indices()
        self.palette = self._read_bone_palette()
        self.bones = self._read_bones()
        self.bone_world = self._bone_world_matrices()

    def _read_bone_palette(self):
        offset = read_u32(self.data, 0x54, self.endian)
        if not offset:
            return []
        at = offset + self.START
        if at + 8 > len(self.data):
            return []
        count = read_u32(self.data, at, self.endian)
        if not count or count > 10000:
            return []
        data_at = read_u32(self.data, at + 4, self.endian) + self.START
        if data_at + count * 4 > len(self.data):
            return []
        return [read_u32(self.data, data_at + i * 4, self.endian) for i in range(count)]

    def _read_bones(self):
        bones = []
        for i in range(self.bone_count):
            at = self.skeleton + i * self.BONE_STRIDE
            bones.append({
                "index": i,
                "name": read_name(self.data, at, 16),
                "position": tuple(read_f32(self.data, at + 16 + c * 4, self.endian) for c in range(3)),
                "rotation": tuple(read_f32(self.data, at + 32 + c * 4, self.endian) for c in range(3)),
                "parent": read_i32(self.data, at + 48, self.endian),
                "tail": tuple(read_f32(self.data, at + 64 + c * 4, self.endian) for c in range(3)),
            })
        return bones

    def _bone_world_matrices(self):
        world = [None] * self.bone_count
        visiting = set()

        def resolve(index):
            if world[index] is not None:
                return world[index]
            if index in visiting:
                return Matrix.Identity(4)
            bone = self.bones[index]
            local = (Matrix.Translation(Vector(bone["position"]))
                     @ Euler(bone["rotation"], "XYZ").to_matrix().to_4x4())
            parent = bone["parent"]
            if 0 <= parent < self.bone_count and parent != index:
                visiting.add(index)
                world[index] = resolve(parent) @ local
                visiting.discard(index)
            else:
                world[index] = local
            return world[index]

        for i in range(self.bone_count):
            resolve(i)
        return world

    def material_names(self):
        names = []
        for i in range(self.material_count):
            at = self.materials + i * self.MATERIAL_STRIDE
            names.append(read_name(self.data, at, 16) or ("Material_%d" % i))
        return names

    def _read_texture_names(self):
        offset = read_u32(self.data, 0x2C, self.endian)
        if not offset:
            return []
        start = offset + self.START
        end = self.materials
        if end <= start:
            return []
        names = []
        for at in range(start, end, 16):
            name = read_name(self.data, at, 16)
            if name:
                names.append(name)
        return names

    def _read_material_texture_indices(self):
        indices = []
        for i in range(self.material_count):
            at = self.materials + i * self.MATERIAL_STRIDE + 16
            extras = [read_u32(self.data, at + j * 4, self.endian) for j in range(4)]
            indices.append(extras[2])
        return indices

    def mesh_headers(self):
        for i in range(self.mesh_count):
            at = self.mesh_table + i * self.MESH_STRIDE
            yield {
                "index": i,
                "vertex_count": read_u32(self.data, at + 0x00, self.endian),
                "face_sections": read_u32(self.data, at + 0x04, self.endian),
                "used_bones": read_u32(self.data, at + 0x08, self.endian),
                "palette": [read_u32(self.data, at + 0x0C + j * 4, self.endian) for j in range(20)],
                "weight_count": read_u32(self.data, at + 0x5C, self.endian),
                "material": read_u32(self.data, at + 0x60, self.endian),
                "vertex_raw": read_u32(self.data, at + 0x68, self.endian),
                "weight_raw": read_u32(self.data, at + 0x6C, self.endian),
                "uv_raw": read_u32(self.data, at + 0x70, self.endian),
                "normal_raw": read_u32(self.data, at + 0x74, self.endian),
                "shader": read_name(self.data, at + 0x7C, 8),
                "face_count": read_u32(self.data, at + 0x90, self.endian),
                "face_raw": read_u32(self.data, at + 0x9C, self.endian),
            }

    def mesh_geometry(self, header):
        vc = header["vertex_count"]
        frame_table = header["vertex_raw"] + self.START
        frame0 = read_u32(self.data, frame_table, self.endian) + self.START
        stride = 28
        positions = np.empty((vc, 3), dtype=np.float64)
        for i in range(vc):
            at = frame0 + i * stride
            positions[i, 0] = read_f32(self.data, at, self.endian)
            positions[i, 1] = read_f32(self.data, at + 4, self.endian)
            positions[i, 2] = read_f32(self.data, at + 8, self.endian)

        uvs = []
        if header["uv_raw"]:
            at = header["uv_raw"] + self.START
            # Hair shaders (yCS_hair) use two 8-byte UV layers per vertex.
            uv_stride = 16 if "hair" in header.get("shader", "").lower() else 8
            for i in range(vc):
                uvs.append((read_f32(self.data, at + i * uv_stride, self.endian),
                            read_f32(self.data, at + i * uv_stride + 4, self.endian)))

        wc = header["weight_count"]
        weights = []
        if header["weight_raw"] and wc:
            at = header["weight_raw"] + self.START
            raw_index = np.zeros((vc, wc), dtype=np.int64)
            raw_weight = np.zeros((vc, wc), dtype=np.float64)
            for i in range(vc):
                for j in range(wc):
                    slot = at + (i * wc + j) * 8
                    # Bone index is always little-endian uint32.
                    raw_index[i, j] = struct.unpack_from("<I", self.data, slot)[0]
                    raw_weight[i, j] = read_f32(self.data, slot + 4, self.endian)
            weights = self._resolve_weights(positions, raw_index, raw_weight, header)

        faces = []
        if header["face_raw"]:
            face_at = header["face_raw"] + self.START
            index_count = read_u32(self.data, face_at + 4, self.endian)
            data_raw = read_u32(self.data, face_at + 8, self.endian)
            strip_at = data_raw + self.START
            strip = [read_u16(self.data, strip_at + k * 2, self.endian) for k in range(index_count)]
            faces = triangle_strip(strip)

        return positions, uvs, weights, faces

    def _resolve_weights(self, positions, raw_index, raw_weight, header):
        """Map per-vertex palette slots to skeleton bone indices.

        Some 2K17+ meshes pack the palette slot into bytes 1-2 of the u32
        (byte 0 is a flag). Some meshes encode slots relative to a slice of
        the global palette (the engine's "Start boneSet"). Both are resolved
        here, using the same geometry-based offset rule as the reference parser.
        """
        palette = self.palette
        n_bones = self.bone_count
        active = raw_weight > 1e-6
        if palette:
            if active.any():
                max_active = int(raw_index[active].max())
                if max_active >= len(palette):
                    raw_index = (raw_index >> 8) & 0xFFFF
            offset = self._best_palette_offset(positions, raw_index, raw_weight, active)
        else:
            offset = 0

        resolved = []
        for i in range(raw_index.shape[0]):
            row = []
            for j in range(raw_index.shape[1]):
                weight = float(raw_weight[i, j])
                if weight < 1e-6:
                    continue
                index = int(raw_index[i, j])
                if palette:
                    index += offset
                    if index >= len(palette):
                        continue
                    bone = palette[index]
                else:
                    bone = index
                if bone == 0xFFFFFFFF or not (0 <= bone < n_bones):
                    continue
                row.append((int(bone), weight))
            row.sort(key=lambda item: item[1], reverse=True)
            row = row[:4]
            total = sum(weight for _bone, weight in row)
            if total > 1e-9:
                row = [(bone, weight / total) for bone, weight in row]
            resolved.append(row)
        return resolved

    def _best_palette_offset(self, positions, raw_index, raw_weight, active):
        palette = self.palette
        if not palette or not active.any():
            return 0
        dominant = raw_index[np.arange(raw_index.shape[0]), np.argmax(np.where(active, raw_weight, -1.0), axis=1)]
        keep = (dominant != 0xFFFFFFFF) & active.any(axis=1)
        dominant = dominant[keep]
        pos = positions[keep]
        if len(dominant) == 0:
            return 0
        if len(dominant) > 600:
            sample = np.linspace(0, len(dominant) - 1, 600).astype(np.int64)
            dominant = dominant[sample]
            pos = pos[sample]
        max_dom = int(dominant.max())
        palette_len = len(palette)
        if max_dom >= palette_len:
            return 0
        bone_pos = np.array([m.translation[:] for m in self.bone_world], dtype=np.float64)
        pal = np.asarray(palette, dtype=np.int64)

        def median_bind(offset):
            global_index = offset + dominant
            ok = global_index < palette_len
            if not ok.any():
                return 1e18
            bone = pal[global_index[ok]]
            ok2 = (bone >= 0) & (bone < self.bone_count)
            if not ok2.any():
                return 1e18
            delta = pos[ok][ok2] - bone_pos[bone[ok2]]
            return float(np.median(np.linalg.norm(delta, axis=1)))

        base = median_bind(0)
        best = base
        best_offset = 0
        for offset in range(1, max(1, palette_len - max_dom)):
            value = median_bind(offset)
            if value < best:
                best = value
                best_offset = offset
        if best_offset != 0 and best < 20.0 and best < base * 0.5:
            return best_offset
        return 0


def triangle_strip(indices):
    result = []
    i = 0
    n = len(indices)
    while i < n - 2:
        a, b = indices[i], indices[i + 1]
        if a == 0xFFFF or b == 0xFFFF:
            i += 1
            continue
        winding = 1
        i += 2
        while i < n:
            c = indices[i]
            if c == 0xFFFF:
                i += 1
                break
            if a != b and b != c and c != a:
                result.append((a, b, c) if winding > 0 else (a, c, b))
            a, b = b, c
            winding = -winding
            i += 1
    return result


def nearest_bone_for_point(point, bones, allowed):
    best_name = None
    best_distance = 1e18
    for bone in bones:
        if bone.name not in allowed:
            continue
        distance = (point - bone.head_local).length_squared
        if distance < best_distance:
            best_distance = distance
            best_name = bone.name
    return best_name


def build_armature(model, scale, name="Aurora_2K19_Armature", include_helpers=False, hair_parentless=False):
    arm_data = bpy.data.armatures.new(name)
    arm = bpy.data.objects.new(name, arm_data)
    bpy.context.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    edit = arm_data.edit_bones
    by_index = {}

    for bone in model.bones:
        if is_helper_bone(bone["name"]) and not include_helpers:
            continue
        world = AXIS @ model.bone_world[bone["index"]]
        world.translation *= scale
        eb = edit.new(bone["name"] or ("Bone_%d" % bone["index"]))
        eb.use_deform = True
        eb.matrix = world
        tail_world = AXIS @ Vector(bone["tail"])
        length = (tail_world * scale - world.translation).length
        if length > 1e-4:
            eb.length = length
        elif eb.length < 1e-4:
            eb.length = 0.05
        by_index[bone["index"]] = eb

    for bone in model.bones:
        if is_helper_bone(bone["name"]):
            # Helper/cloth bones stay parentless; their world transforms are
            # driven directly by the spring solver.
            continue
        if hair_parentless and bone["name"].startswith("Hair_b"):
            # Hair chains are solved in world space and baked directly.
            continue
        parent = bone["parent"]
        while 0 <= parent < model.bone_count and is_helper_bone(model.bones[parent]["name"]):
            parent = model.bones[parent]["parent"]
        if 0 <= parent < model.bone_count and parent != bone["index"]:
            by_index[bone["index"]].parent = by_index[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    return arm


def create_materials(model):
    materials = []
    for name in model.material_names():
        mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            bsdf.inputs["Base Color"].default_value = (0.72, 0.72, 0.72, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.62
        materials.append(mat)
    return materials


MATERIAL_TEXTURE_BASE = {
    "M_Head": "head",
    "M_Body": "all_color",
    "M_Hair": "hair",
    "M_EYE": "eye",
    "M_transB_eyesha": "eyelash",
    "M_Shoes": "shoes",
    "M_Tops": "tops",
    "M_Bottoms": "bottoms",
    "M_Pierce": "pierce",
    "M_Underwear": "all_color",
    "M_L_Kneepad": "all_color",
    "M_R_Kneepad": "all_color",
    "M_Head_Caruncle": "head",
    "M_LowHead": "head",
    "M_LowEyeSh": "eyelash",
    "M_MouthBag": "head",
    "M_Teeth": "head",
    "M_Tongue": "head",
}


def parse_texture_pack(path):
    """Read a 2K19 texture pack (`count`, 32-byte entries, embedded DDS)."""
    try:
        data = open(path, "rb").read()
    except OSError:
        return {}
    if len(data) < 20 or data[:8] == b"OneTexBin":
        return {}
    count = struct.unpack_from("<I", data, 0)[0]
    if not 0 < count < 4096:
        return {}
    sources = {}
    for index in range(count):
        at = 16 + index * 32
        if at + 32 > len(data):
            break
        name = data[at:at + 16].split(b"\0", 1)[0].decode("latin1", "replace").strip()
        if not name or data[at + 16:at + 20] != b"dds\0":
            continue
        size, offset = struct.unpack_from("<II", data, at + 20)
        if size < 128 or offset + size > len(data):
            continue
        if data[offset:offset + 4] != b"DDS ":
            continue
        sources[name.lower()] = data[offset:offset + size]
    return sources


def collect_texture_sources(path):
    sources = {}
    packs = 0
    if os.path.isfile(path):
        lower = path.lower()
        if lower.endswith(".bin"):
            found = parse_texture_pack(path)
            if found:
                sources.update(found)
                packs += 1
        elif lower.endswith((".dds", ".png", ".tga", ".jpg", ".jpeg")):
            sources[os.path.splitext(os.path.basename(path))[0].lower()] = path
    elif os.path.isdir(path):
        for root, _dirs, files in os.walk(path):
            for filename in files:
                full = os.path.join(root, filename)
                lower = filename.lower()
                if lower.endswith(".bin"):
                    found = parse_texture_pack(full)
                    if found:
                        sources.update(found)
                        packs += 1
                elif lower.endswith((".dds", ".png", ".tga", ".jpg", ".jpeg")):
                    sources[os.path.splitext(filename)[0].lower()] = full
    return sources, packs


def load_texture_image(name, source, cache_dir, non_color=False):
    if isinstance(source, (bytes, bytearray)):
        safe = "".join(char if char.isalnum() or char in "-_." else "_" for char in name)
        path = os.path.join(cache_dir, safe + ".dds")
        with open(path, "wb") as handle:
            handle.write(source)
    else:
        path = source
    image = bpy.data.images.load(path, check_existing=False)
    image.name = "TEX_" + name
    image.colorspace_settings.name = "Non-Color" if non_color else "sRGB"
    return image


def material_texture_names(model, index):
    name = model.material_names()[index]
    base = MATERIAL_TEXTURE_BASE.get(name)
    if not base:
        texture_index = model.material_texture_indices[index]
        if 0 <= texture_index < len(model.texture_names):
            base = model.texture_names[texture_index]
        if not base:
            base = name[2:] if name.startswith("M_") else name
    base = base.lower()
    if base.startswith("swtbm_"):
        base = base[6:]
    bases = [base, base + "_mr", base + "_color", base + "_d", base + "_albedo"]
    normal_bases = [base, base.replace("_mr", "")]
    if base == "all_color":
        normal_bases.append("all")
    normals = []
    for normal_base in normal_bases:
        normals.extend([normal_base + "_n", normal_base + "_normal"])
    return bases, normals


def apply_textures(model, sources, cache_dir, applied, image_cache):
    applied_materials = []
    missing = []
    for index, name in enumerate(model.material_names()):
        if name in applied:
            continue
        material = bpy.data.materials.get(name)
        if material is None or not material.use_nodes:
            continue
        bases, normals = material_texture_names(model, index)
        base_name = next((candidate for candidate in bases if candidate in sources), None)
        if base_name is None:
            missing.append(name)
            continue
        image = image_cache.get(base_name)
        if image is None:
            try:
                image = load_texture_image(base_name, sources[base_name], cache_dir)
                image_cache[base_name] = image
            except Exception:
                missing.append(name)
                continue
        tree = material.node_tree
        bsdf = tree.nodes.get("Principled BSDF")
        if bsdf is None:
            continue
        texture = tree.nodes.new("ShaderNodeTexImage")
        texture.name = "BaseColor_" + base_name
        texture.label = base_name
        texture.image = image
        texture.location = (-380, 180)
        tree.links.new(texture.outputs["Color"], bsdf.inputs["Base Color"])
        if name in {"M_Hair", "M_transB_eyesha"}:
            tree.links.new(texture.outputs["Alpha"], bsdf.inputs["Alpha"])
            try:
                material.blend_method = "HASHED"
            except Exception:
                pass
            try:
                material.surface_render_method = "DITHERED"
            except Exception:
                pass
        normal_name = next((candidate for candidate in normals if candidate in sources), None)
        if normal_name:
            normal_image = image_cache.get(normal_name)
            if normal_image is None:
                try:
                    normal_image = load_texture_image(normal_name, sources[normal_name],
                                                      cache_dir, non_color=True)
                    image_cache[normal_name] = normal_image
                except Exception:
                    normal_image = None
            if normal_image is not None:
                normal_texture = tree.nodes.new("ShaderNodeTexImage")
                normal_texture.name = "Normal_" + normal_name
                normal_texture.label = normal_name
                normal_texture.image = normal_image
                normal_texture.location = (-380, -260)
                normal_map = tree.nodes.new("ShaderNodeNormalMap")
                normal_map.location = (-160, -260)
                tree.links.new(normal_texture.outputs["Color"], normal_map.inputs["Color"])
                tree.links.new(normal_map.outputs["Normal"], bsdf.inputs["Normal"])
        material["aurora_base_texture"] = base_name
        if normal_name:
            material["aurora_normal_texture"] = normal_name
        applied.add(name)
        applied_materials.append(name)
    return applied_materials, missing


# Small rigid face parts whose single-bone weights are easily mis-resolved by
# the palette-offset heuristic. They should ride the head, not an eye or tongue.
FACE_RIGID_HEAD = {
    "M_MouthBag",
    "M_LowHead",
    "M_Head_Caruncle",
    "M_transB_eyesha",
    "M_LowEyeSh",
    "M_Teeth",
}

# Rigid props: each connected island follows the single bone that carries most
# of its weight. Prevents a kneepad or boot bridging both legs when the pose
# separates them.
RIGID_ISLAND_MATERIALS = FACE_RIGID_HEAD | {
    "M_L_Kneepad",
    "M_R_Kneepad",
    "M_EYE",
    "M_Tongue",
}


def connected_components(mesh):
    parent = list(range(len(mesh.vertices)))

    def find(index):
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for edge in mesh.edges:
        a, b = edge.vertices
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra
    groups = {}
    for index in range(len(mesh.vertices)):
        groups.setdefault(find(index), []).append(index)
    return list(groups.values())


def rigidify_islands(mesh, weights):
    for component in connected_components(mesh):
        totals = {}
        for vertex_index in component:
            for name, weight in weights[vertex_index]:
                totals[name] = totals.get(name, 0.0) + weight
        if not totals:
            continue
        bone_name = max(totals.items(), key=lambda item: item[1])[0]
        for vertex_index in component:
            weights[vertex_index] = [(bone_name, 1.0)]
    return weights


def convert_weight_names(model, rows):
    names = [bone["name"] for bone in model.bones]
    return [[(names[index], weight) for index, weight in row] for row in rows]


def remap_helper_weights(model, rows, positions, arm_bones):
    """Move cloth/helper weight mass onto the nearest body bones.

    The m### bones are parentless runtime cloth/physics deformers. Keeping them
    in an offline rig tears cloth apart as soon as neighbouring helpers follow
    different joints. Distribute their weight over the two nearest real bones
    instead, so each cloth piece deforms with the body.
    """
    names = [bone["name"] for bone in model.bones]
    converted = [[(names[index], weight) for index, weight in row] for row in rows]
    helper_indices = [i for i, row in enumerate(converted)
                      if any(is_helper_bone(name) for name, _weight in row)]
    bone_list = [bone for bone in arm_bones if not is_helper_bone(bone.name)]
    if not helper_indices or not bone_list:
        return converted
    heads = np.array([tuple(bone.head_local) for bone in bone_list], dtype=np.float64)
    tails = np.array([tuple(bone.tail_local) for bone in bone_list], dtype=np.float64)
    vectors = tails - heads
    lengths2 = np.maximum((vectors * vectors).sum(axis=1), 1e-12)
    points = np.array([positions[i] for i in helper_indices], dtype=np.float64)
    nearest = {}
    chunk = 512
    for start in range(0, len(points), chunk):
        block = points[start:start + chunk]
        relative = block[:, None, :] - heads[None, :, :]
        t = np.clip((relative * vectors[None, :, :]).sum(axis=2) / lengths2[None, :], 0.0, 1.0)
        closest = heads[None, :, :] + t[:, :, None] * vectors[None, :, :]
        distances = np.linalg.norm(block[:, None, :] - closest, axis=2)
        order = np.argsort(distances, axis=1)[:, :2]
        for row_index in range(block.shape[0]):
            first, second = int(order[row_index, 0]), int(order[row_index, 1])
            da = float(distances[row_index, first])
            db = float(distances[row_index, second])
            wa = 1.0 / (da + 0.02) ** 2
            wb = 1.0 / (db + 0.02) ** 2
            total = wa + wb
            nearest[helper_indices[start + row_index]] = [
                (bone_list[first].name, wa / total),
                (bone_list[second].name, wb / total),
            ]

    result = []
    for vertex_index, row in enumerate(converted):
        helper_mass = sum(weight for name, weight in row if is_helper_bone(name))
        kept = [(name, weight) for name, weight in row if not is_helper_bone(name)]
        if helper_mass > 1e-9 and vertex_index in nearest:
            kept.extend((name, helper_mass * share) for name, share in nearest[vertex_index])
        total = sum(weight for _name, weight in kept)
        if total > 1e-9:
            kept = [(name, weight / total) for name, weight in kept]
        result.append(kept)
    return result


def bone_segment_distance(point, bone):
    head = bone.head_local
    tail = bone.tail_local
    segment = tail - head
    length2 = segment.length_squared
    if length2 < 1e-12:
        return (point - head).length
    t = max(0.0, min(1.0, (point - head).dot(segment) / length2))
    return (point - (head + segment * t)).length


def filter_outlier_weights(rows, positions, arm_bones):
    """Drop influences from bones implausibly far from the vertex.

    A handful of palette-slot weights resolve to a distant limb (for example a
    hand vertex carrying a neck influence). They are invisible in the bind pose
    but tear the mesh into spikes as soon as the animation moves. Keep every
    vertex on at least its nearest bone.
    """
    by_name = {bone.name: bone for bone in arm_bones}
    bone_list = list(arm_bones)
    result = []
    for vertex_index, row in enumerate(rows):
        point = Vector(positions[vertex_index])
        scored = []
        for name, weight in row:
            bone = by_name.get(name)
            if bone is None or weight <= 1e-9:
                continue
            scored.append((bone_segment_distance(point, bone), name, weight))
        if not scored or min(item[0] for item in scored) > 0.25:
            nearest = min(bone_list, key=lambda bone: bone_segment_distance(point, bone))
            result.append([(nearest.name, 1.0)])
            continue
        scored.sort(key=lambda item: item[0])
        nearest_distance = scored[0][0]
        limit = max(0.35, nearest_distance * 2.5)
        kept = [(name, weight) for distance, name, weight in scored if distance <= limit]
        if not kept:
            kept = [(scored[0][1], scored[0][2])]
        total = sum(weight for _name, weight in kept)
        result.append([(name, weight / total) for name, weight in kept])
    return result


def build_meshes(model, arm, scale, animated_names=None, cloth_mode=False, cloth_meshes=None, mesh_prefix="Mesh", include_materials=None):
    materials = create_materials(model)
    material_names = model.material_names()
    name_to_index = {bone["name"]: bone["index"] for bone in model.bones}
    objects = []
    referenced = set()
    fallback_vertices = 0

    for header in model.mesh_headers():
        positions, uvs, weights, faces = model.mesh_geometry(header)
        if len(positions) == 0 or not faces:
            continue
        material_index = header["material"]
        material_name = material_names[material_index] if 0 <= material_index < len(material_names) else ""
        if include_materials is not None and material_name not in include_materials:
            continue
        if material_name in FACE_RIGID_HEAD:
            head_index = name_to_index.get("J_Head")
            if head_index is not None:
                weights = [[(head_index, 1.0)] for _ in positions]
        blender_positions = [(float(p[0]) * scale, float(p[2]) * scale, -float(p[1]) * scale)
                             for p in positions]
        use_cloth = cloth_mode and (not cloth_meshes or header["index"] in cloth_meshes)
        if use_cloth:
            weights = convert_weight_names(model, weights)
        else:
            weights = remap_helper_weights(model, weights, blender_positions, arm.data.bones)
        weights = filter_outlier_weights(weights, blender_positions, arm.data.bones)
        mesh = bpy.data.meshes.new("%s_%02d" % (mesh_prefix, header["index"]))
        mesh.from_pydata(blender_positions, [], faces)
        mesh.validate()
        mesh.update()
        if material_name in RIGID_ISLAND_MATERIALS:
            weights = rigidify_islands(mesh, weights)
        obj = bpy.data.objects.new(mesh.name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.parent = arm
        modifier = obj.modifiers.new("Armature", "ARMATURE")
        modifier.object = arm

        if uvs:
            layer = mesh.uv_layers.new(name="UVMap")
            for poly in mesh.polygons:
                for loop_index in poly.loop_indices:
                    vertex = mesh.loops[loop_index].vertex_index
                    u, v = uvs[vertex]
                    if not math.isfinite(u):
                        u = 0.0
                    if not math.isfinite(v):
                        v = 0.0
                    layer.data[loop_index].uv = (u, v)

        if 0 <= material_index < len(materials):
            mesh.materials.append(materials[material_index])

        groups = {}
        unweighted = []
        for vertex_index, row in enumerate(weights):
            row = [(name, weight) for name, weight in row
                   if name in arm.data.bones and weight > 1e-9]
            if not row:
                unweighted.append(vertex_index)
                continue
            merged = {}
            for name, weight in row:
                merged[name] = merged.get(name, 0.0) + weight
            total = sum(merged.values())
            for name, weight in merged.items():
                referenced.add(name)
                group = groups.get(name)
                if group is None:
                    group = obj.vertex_groups.get(name) or obj.vertex_groups.new(name=name)
                    groups[name] = group
                group.add([vertex_index], weight / total, "REPLACE")

        if unweighted:
            allowed = {bone.name for bone in arm.data.bones
                       if bone.name.startswith("J_") and (not animated_names or bone.name in animated_names)}
            for vertex_index in unweighted:
                point = Vector(blender_positions[vertex_index])
                name = nearest_bone_for_point(point, arm.data.bones, allowed)
                if name is None:
                    continue
                group = groups.get(name)
                if group is None:
                    group = obj.vertex_groups.get(name) or obj.vertex_groups.new(name=name)
                    groups[name] = group
                group.add([vertex_index], 1.0, "REPLACE")
                referenced.add(name)
                fallback_vertices += 1

        objects.append(obj)

    return objects, referenced, fallback_vertices


def import_animation(path):
    before = set(bpy.data.objects.keys())
    bpy.ops.import_scene.gltf(filepath=path)
    imported = [bpy.data.objects[name] for name in set(bpy.data.objects.keys()) - before]
    armature = next((obj for obj in imported if obj.type == "ARMATURE"), None)
    return armature, imported


def find_source_action(source):
    if not source or not source.animation_data or not source.animation_data.action:
        raise ValueError("animation GLB has no armature action")
    return source.animation_data.action


def retarget_animation(source, target, model, fps, max_frames=0):
    action = find_source_action(source)
    start, end = [int(round(value)) for value in action.frame_range]
    if max_frames:
        end = min(end, start + max_frames - 1)
    source_bones = {bone.name: bone for bone in source.data.bones}
    target_bones = {bone.name: bone for bone in target.data.bones}
    mapped = [name for name in source_bones if name in target_bones]
    mapped.sort(key=lambda name: len(target_bones[name].parent_recursive))
    missing = [name for name in source_bones if name not in target_bones]

    target_rest_arm = {}
    target_rest_local = {}
    for name, bone in target_bones.items():
        target_rest_arm[name] = (target.matrix_world @ bone.matrix_local).to_quaternion()
    # Raw YOBJ bind rotations. Blender's root bone rest bakes in the Y-up ->
    # Z-up conversion, but child bones cancel it; use the source space for all.
    for bone in model.bones:
        target_rest_local[bone["name"]] = Euler(bone["rotation"], "XYZ").to_quaternion()

    scene = bpy.context.scene
    scene.render.fps = fps
    target.animation_data_create()

    # Sample source poses first. Frames are source frames, never resampled.
    samples = {name: [] for name in mapped}
    root_name = "J_Hips" if "J_Hips" in mapped else None
    root_offsets = []
    source_root_start = None
    previous = {}

    for frame in range(start, end + 1):
        scene.frame_set(frame)
        bpy.context.view_layer.update()
        for name in mapped:
            # The Aurora GLB stores the game's absolute local bone orientations
            # in glTF Y-up; the YOBJ bind is Y-down. Conjugating by 180 degrees
            # about X puts the quaternion in the model's local frame.
            raw = source.pose.bones[name].rotation_quaternion
            source_local = Quaternion((raw.w, raw.x, -raw.y, -raw.z))
            basis = target_rest_local[name].inverted() @ source_local
            basis.normalize()
            prev = previous.get(name)
            if prev is not None and basis.dot(prev) < 0.0:
                basis.negate()
            previous[name] = basis
            samples[name].append(tuple(basis))

        if root_name:
            pose = source.matrix_world @ source.pose.bones[root_name].matrix
            if source_root_start is None:
                source_root_start = pose.translation.copy()
            root_offsets.append(pose.translation - source_root_start)

    # Reuse the imported action's OBJECT slot. A freshly created action gets a
    # legacy UNSPECIFIED slot, which Blender's glTF exporter ignores.
    target.animation_data.action = action
    object_slot = next((slot for slot in action.slots if slot.target_id_type == "OBJECT"), None)
    if object_slot is not None:
        target.animation_data.action_slot = object_slot
    action.name = action.name + "_on_2K19_Model"
    for fcurve in list(action.fcurves):
        action.fcurves.remove(fcurve)
    target_action = action
    frames = list(range(start, end + 1))
    for name in mapped:
        path = 'pose.bones["%s"].rotation_quaternion' % name
        for index in range(4):
            fcurve = target_action.fcurves.new(path, index=index, action_group=name)
            fcurve.keyframe_points.add(len(frames))
            co = []
            for frame, quat in zip(frames, samples[name]):
                co.extend((frame, quat[index]))
            fcurve.keyframe_points.foreach_set("co", co)
            fcurve.update()

    for other in list(bpy.data.actions):
        if other is not target_action:
            bpy.data.actions.remove(other)

    if root_name:
        rest_rotation = target_rest_arm[root_name]
        path = 'pose.bones["%s"].location' % root_name
        for index in range(3):
            fcurve = target_action.fcurves.new(path, index=index, action_group=root_name)
            fcurve.keyframe_points.add(len(frames))
            co = []
            for frame, offset in zip(frames, root_offsets):
                local = rest_rotation.inverted() @ offset
                co.extend((frame, local[index]))
            fcurve.keyframe_points.foreach_set("co", co)
            fcurve.update()

    target_action.use_fake_user = True
    scene.frame_start = start
    scene.frame_end = end
    return {
        "action": target_action.name,
        "frames": len(frames),
        "start": start,
        "end": end,
        "mappedBones": len(mapped),
        "missingBones": missing,
        "rootBone": root_name,
    }


def build_cloth_chains(model, arm, referenced):
    """Group `mNNN_SSCC` helper bones into their authored chains.

    The four suffix digits are [pad][segment][pad][chain]. A chain is therefore
    all bones with the same prefix and last digit, ordered by the second digit.
    """
    groups = defaultdict(list)
    for bone in model.bones:
        name = bone["name"]
        if not is_helper_bone(name) or name not in arm.data.bones or name not in referenced:
            continue
        parts = name.split("_", 1)
        if len(parts) == 2 and len(parts[1]) == 4 and parts[1].isdigit():
            segment = int(parts[1][1])
            chain_id = int(parts[1][3])
            groups[(parts[0], chain_id)].append((segment, name))
        else:
            groups[(name, 0)].append((0, name))
    chains = []
    for _key, items in groups.items():
        items.sort(key=lambda item: item[0])
        names = [name for _segment, name in items]
        if names:
            chains.append(names)
    return chains


def nearest_anchors(point, arm, animated_names, count=3):
    candidates = [bone for bone in arm.data.bones
                  if bone.name.startswith("J_") and (not animated_names or bone.name in animated_names)]
    if not candidates:
        candidates = [bone for bone in arm.data.bones if bone.name.startswith("J_")]
    if not candidates:
        return []
    scored = sorted(((bone.head_local - point).length, bone.name) for bone in candidates)[:count]
    weights = [1.0 / (distance + 0.02) ** 2 for distance, _name in scored]
    total = sum(weights)
    return [(name, weight / total) for (distance, name), weight in zip(scored, weights)]


def simulate_cloth(model, arm, referenced, animated_names, fps,
                   stiffness=0.12, damping=0.86, iterations=6, gravity=0.0):
    """Simulate the parentless m### chains and bake them into the action.

    Each chain is anchored to the nearest animated J_ bone. The anchor's rigid
    delta supplies a moving target for every helper; a Verlet spring adds lag,
    overshoot and damping while distance constraints preserve each strand's
    rest length. This is secondary motion, not full mesh collision cloth.
    """
    if not arm.animation_data or not arm.animation_data.action:
        return {"skipped": "no action"}
    action = arm.animation_data.action
    start, end = [int(round(value)) for value in action.frame_range]
    chains = build_cloth_chains(model, arm, referenced)
    if not chains:
        return {"chains": 0, "bones": 0}

    scene = bpy.context.scene
    rest_mat = {}
    rest_pos = {}
    rest_rot = {}
    rest_dir = {}
    rest_len = {}
    anchors = {}
    for chain in chains:
        for name in chain:
            bone = arm.data.bones[name]
            rest_mat[name] = bone.matrix_local.copy()
            rest_pos[name] = bone.matrix_local.translation.copy()
            rest_rot[name] = bone.matrix_local.to_quaternion()
        for index, name in enumerate(chain):
            if len(chain) > 1:
                if index < len(chain) - 1:
                    direction = rest_pos[chain[index + 1]] - rest_pos[name]
                else:
                    direction = rest_pos[name] - rest_pos[chain[index - 1]]
                if direction.length < 1e-8:
                    direction = Vector((0.0, 1.0, 0.0))
                rest_dir[name] = direction.normalized()
            else:
                rest_dir[name] = Vector((0.0, 1.0, 0.0))
        rest_len[chain[0]] = [
            (rest_pos[chain[index + 1]] - rest_pos[chain[index]]).length
            for index in range(len(chain) - 1)
        ]
        for name in chain:
            anchors[name] = nearest_anchors(rest_pos[name], arm, animated_names)

    state = {}
    previous_state = {}
    samples = defaultdict(list)
    previous_quat = {}
    rigid = stiffness >= 0.999 and damping <= 0.001

    for frame in range(start, end + 1):
        scene.frame_set(frame)
        bpy.context.view_layer.update()
        for chain in chains:
            root_weights = anchors.get(chain[0]) or []
            if root_weights:
                primary_delta = (arm.pose.bones[root_weights[0][0]].matrix
                                 @ arm.data.bones[root_weights[0][0]].matrix_local.inverted())
            else:
                primary_delta = Matrix.Identity(4)
            target = []
            for name in chain:
                weighted = anchors.get(name) or []
                point = Vector((0.0, 0.0, 0.0))
                for anchor_name, weight in weighted:
                    anchor_delta = (arm.pose.bones[anchor_name].matrix
                                    @ arm.data.bones[anchor_name].matrix_local.inverted())
                    point += (anchor_delta @ rest_pos[name]) * weight
                if not weighted:
                    point = rest_pos[name].copy()
                target.append(point)

            if frame == start or rigid:
                positions = [point.copy() for point in target]
                old_positions = [point.copy() for point in positions]
            else:
                positions = [point.copy() for point in state[chain[0]]]
                old_positions = [point.copy() for point in positions]
                new_positions = [point.copy() for point in positions]
                new_positions[0] = target[0].copy()
                previous = previous_state[chain[0]]
                for index in range(1, len(chain)):
                    velocity = positions[index] - previous[index]
                    new_positions[index] = (positions[index]
                                            + velocity * damping
                                            + (target[index] - positions[index]) * stiffness)
                    new_positions[index].z -= gravity
                for _iteration in range(iterations):
                    for index in range(len(chain) - 1):
                        offset = new_positions[index + 1] - new_positions[index]
                        distance = offset.length
                        if distance < 1e-8:
                            continue
                        correction = (distance - rest_len[chain[0]][index]) / distance
                        if index == 0:
                            new_positions[index + 1] -= offset * correction
                        else:
                            new_positions[index] += offset * (correction * 0.5)
                            new_positions[index + 1] -= offset * (correction * 0.5)
                positions = new_positions

            state[chain[0]] = [point.copy() for point in positions]
            previous_state[chain[0]] = [point.copy() for point in old_positions]

            for index, name in enumerate(chain):
                if len(chain) > 1:
                    if index < len(chain) - 1:
                        sim_direction = positions[index + 1] - positions[index]
                    else:
                        sim_direction = positions[index] - positions[index - 1]
                    if sim_direction.length < 1e-8:
                        sim_direction = rest_dir[name].copy()
                    else:
                        sim_direction.normalize()
                    rotation = rest_dir[name].rotation_difference(sim_direction)
                    world_rotation = rotation @ rest_rot[name]
                else:
                    world_rotation = primary_delta.to_quaternion() @ rest_rot[name]
                desired = Matrix.Translation(positions[index]) @ world_rotation.to_matrix().to_4x4()
                basis = rest_mat[name].inverted() @ desired
                location = basis.translation.copy()
                quat = basis.to_quaternion()
                quat.normalize()
                previous = previous_quat.get(name)
                if previous is not None and quat.dot(previous) < 0.0:
                    quat.negate()
                previous_quat[name] = quat
                samples[name].append((location, quat))

    frames = list(range(start, end + 1))
    for name, values in samples.items():
        for index in range(3):
            fcurve = action.fcurves.new('pose.bones["%s"].location' % name,
                                        index=index, action_group=name)
            fcurve.keyframe_points.add(len(frames))
            co = []
            for frame, (location, _quat) in zip(frames, values):
                co.extend((frame, location[index]))
            fcurve.keyframe_points.foreach_set("co", co)
            fcurve.keyframe_points.foreach_set("interpolation", [1] * len(frames))
            fcurve.update()
        for index in range(4):
            fcurve = action.fcurves.new('pose.bones["%s"].rotation_quaternion' % name,
                                        index=index, action_group=name)
            fcurve.keyframe_points.add(len(frames))
            co = []
            for frame, (_location, quat) in zip(frames, values):
                co.extend((frame, quat[index]))
            fcurve.keyframe_points.foreach_set("co", co)
            fcurve.keyframe_points.foreach_set("interpolation", [1] * len(frames))
            fcurve.update()

    return {
        "chains": len(chains),
        "bones": len(samples),
        "frames": len(frames),
        "stiffness": stiffness,
        "damping": damping,
        "iterations": iterations,
        "gravity": gravity,
        "rigid": rigid,
    }


def build_hair_hierarchy(model, arm, referenced):
    model_bones = {bone["name"]: bone for bone in model.bones}
    names = [bone.name for bone in arm.data.bones
             if bone.name.startswith("Hair_b") and bone.name in referenced]
    if not names:
        return [], {}
    hair_set = set(names)
    parent = {}
    for name in names:
        bone = model_bones.get(name)
        parent_name = None
        if bone is not None:
            index = bone["parent"]
            if 0 <= index < len(model.bones):
                parent_name = model.bones[index]["name"]
        if parent_name not in hair_set:
            parent_name = "J_Head"
        parent[name] = parent_name

    def depth(name, seen=()):
        value = parent.get(name)
        if value is None or value == "J_Head" or value in seen:
            return 0
        return 1 + depth(value, seen + (name,))

    names.sort(key=depth)
    return names, parent


def simulate_hair(model, arm, referenced, animated_names, fps,
                  stiffness=0.10, damping=0.88, iterations=1, gravity=0.0):
    """Solve the Hair_bXX tree as parent-anchored spring bones and bake it.

    The 2K19 hair rig has ~48 chains rooted directly at J_Head. Every hair bone
    is a particle with a spring toward the rigid target implied by its parent;
    the distance constraint keeps the strand length. This reproduces the
    secondary hair motion without decoding the YCL point/link table.
    """
    if not arm.animation_data or not arm.animation_data.action:
        return {"skipped": "no action"}
    if "J_Head" not in arm.data.bones:
        return {"skipped": "J_Head missing"}
    action = arm.animation_data.action
    start, end = [int(round(value)) for value in action.frame_range]
    names, parent = build_hair_hierarchy(model, arm, referenced)
    if not names:
        return {"skipped": "no Hair_bXX weights"}

    scene = bpy.context.scene
    head_rest = arm.data.bones["J_Head"].matrix_local
    rest_mat = {}
    rest_pos = {}
    rest_rot = {}
    rest_len = {}
    for name in names:
        bone = arm.data.bones[name]
        rest_mat[name] = bone.matrix_local.copy()
        rest_pos[name] = bone.matrix_local.translation.copy()
        rest_rot[name] = bone.matrix_local.to_quaternion()
        parent_name = parent[name]
        base = rest_pos[parent_name] if parent_name in rest_pos else head_rest.translation
        rest_len[name] = (rest_pos[name] - base).length

    positions = {}
    previous = {}
    world_rot = {}
    samples = defaultdict(list)
    previous_quat = {}
    rigid = stiffness >= 0.999 and damping <= 0.001

    for frame in range(start, end + 1):
        scene.frame_set(frame)
        bpy.context.view_layer.update()
        head_pose = arm.pose.bones["J_Head"].matrix
        head_pose_rot = head_pose.to_quaternion()
        head_rest_rot = head_rest.to_quaternion()
        head_delta = head_pose @ head_rest.inverted()

        for name in names:
            parent_name = parent[name]
            if parent_name == "J_Head" or parent_name not in rest_pos:
                parent_position = head_pose.translation
                parent_rotation = head_pose_rot
                parent_rest_rotation = head_rest_rot
                rest_reference = head_rest.translation
                target = head_delta @ rest_pos[name]
            else:
                parent_position = positions[parent_name]
                parent_rotation = world_rot[parent_name]
                parent_rest_rotation = rest_rot[parent_name]
                parent_delta_rotation = parent_rotation @ parent_rest_rotation.inverted()
                rest_reference = rest_pos[parent_name]
                target = parent_position + parent_delta_rotation @ (rest_pos[name] - rest_pos[parent_name])

            is_root = parent_name == "J_Head" or parent_name not in rest_pos
            if frame == start or rigid or is_root:
                position = target.copy()
                old_position = position.copy()
            else:
                velocity = positions[name] - previous[name]
                position = positions[name] + velocity * damping + (target - positions[name]) * stiffness
                position.z -= gravity
                offset = position - parent_position
                distance = offset.length
                if distance > 1e-8:
                    position -= offset * ((distance - rest_len[name]) / distance)
                old_position = positions[name].copy()

            positions[name] = position
            previous[name] = old_position

            rest_direction = rest_pos[name] - rest_reference
            sim_direction = position - parent_position
            if rest_direction.length < 1e-8 or sim_direction.length < 1e-8:
                rotation = parent_rotation @ parent_rest_rotation.inverted()
            else:
                rotation = rest_direction.normalized().rotation_difference(sim_direction.normalized())
            world_rotation = rotation @ rest_rot[name]
            world_rot[name] = world_rotation
            desired = Matrix.Translation(position) @ world_rotation.to_matrix().to_4x4()
            basis = rest_mat[name].inverted() @ desired
            location = basis.translation.copy()
            quat = basis.to_quaternion()
            quat.normalize()
            previous_value = previous_quat.get(name)
            if previous_value is not None and quat.dot(previous_value) < 0.0:
                quat.negate()
            previous_quat[name] = quat
            samples[name].append((location, quat))

    frames = list(range(start, end + 1))
    for name, values in samples.items():
        for index in range(3):
            fcurve = action.fcurves.new('pose.bones["%s"].location' % name,
                                        index=index, action_group=name)
            fcurve.keyframe_points.add(len(frames))
            co = []
            for frame, (location, _quat) in zip(frames, values):
                co.extend((frame, location[index]))
            fcurve.keyframe_points.foreach_set("co", co)
            fcurve.keyframe_points.foreach_set("interpolation", [1] * len(frames))
            fcurve.update()
        for index in range(4):
            fcurve = action.fcurves.new('pose.bones["%s"].rotation_quaternion' % name,
                                        index=index, action_group=name)
            fcurve.keyframe_points.add(len(frames))
            co = []
            for frame, (_location, quat) in zip(frames, values):
                co.extend((frame, quat[index]))
            fcurve.keyframe_points.foreach_set("co", co)
            fcurve.keyframe_points.foreach_set("interpolation", [1] * len(frames))
            fcurve.update()

    roots = sum(1 for name in names if parent[name] == "J_Head")
    return {
        "bones": len(samples),
        "roots": roots,
        "frames": len(frames),
        "stiffness": stiffness,
        "damping": damping,
        "iterations": iterations,
        "gravity": gravity,
        "rigid": rigid,
    }


def remove_import_helpers(imported, keep):
    for obj in imported:
        if obj is keep:
            continue
        data = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        if isinstance(data, bpy.types.Armature) and data.users == 0:
            bpy.data.armatures.remove(data)
        elif isinstance(data, bpy.types.Mesh) and data.users == 0:
            bpy.data.meshes.remove(data)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--yobj", required=True)
    parser.add_argument("--animation")
    parser.add_argument("--out")
    parser.add_argument("--scale", type=float, default=0.01)
    parser.add_argument("--fps", type=int, default=60)
    parser.add_argument("--report")
    parser.add_argument("--cloth", action="store_true")
    parser.add_argument("--cloth-stiffness", type=float, default=0.12)
    parser.add_argument("--cloth-damping", type=float, default=0.86)
    parser.add_argument("--cloth-iterations", type=int, default=6)
    parser.add_argument("--cloth-gravity", type=float, default=0.0)
    parser.add_argument("--max-frames", type=int, default=0)
    parser.add_argument("--cloth-meshes", default="")
    parser.add_argument("--list-meshes", action="store_true")
    parser.add_argument("--hair-yobj")
    parser.add_argument("--hair-stiffness", type=float, default=0.10)
    parser.add_argument("--hair-damping", type=float, default=0.88)
    parser.add_argument("--hair-iterations", type=int, default=1)
    parser.add_argument("--hair-gravity", type=float, default=0.0)
    parser.add_argument("--textures")
    parser.add_argument("--pack-textures", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = args.fps

    model = Yobj(args.yobj)
    hair_model = Yobj(args.hair_yobj) if args.hair_yobj else None
    arm = build_armature(
        model, args.scale,
        include_helpers=args.cloth,
        hair_parentless=bool(hair_model),
    )
    source = None
    imported = []
    animated_names = None
    if args.animation:
        source, imported = import_animation(args.animation)
        if source is None:
            raise SystemExit("animation GLB has no armature")
        animated_names = {bone.name for bone in source.data.bones}

    cloth_meshes = {int(value) for value in args.cloth_meshes.split(",") if value.strip().isdigit()}
    if args.cloth and not cloth_meshes and not args.list_meshes:
        raise SystemExit("--cloth requires --cloth-meshes (comma-separated indices; use --list-meshes)")
    meshes, referenced, fallback_vertices = build_meshes(
        model, arm, args.scale, animated_names,
        cloth_mode=args.cloth, cloth_meshes=cloth_meshes or None,
    )
    hair_meshes = []
    hair_referenced = set()
    hair_fallback = 0
    if hair_model is not None:
        if not any(bone.name.startswith("Hair_b") for bone in arm.data.bones):
            raise SystemExit("body armature has no Hair_bXX bones for --hair-yobj")
        hair_meshes, hair_referenced, hair_fallback = build_meshes(
            hair_model, arm, args.scale, animated_names,
            mesh_prefix="Hair", include_materials={"M_Hair"},
        )
        meshes.extend(hair_meshes)
    report = {
        "yobj": os.path.abspath(args.yobj),
        "version": model.version,
        "sourceBones": model.bone_count,
        "bones": len(arm.data.bones),
        "meshes": len(meshes),
        "vertices": sum(len(obj.data.vertices) for obj in meshes),
        "triangles": sum(len(obj.data.polygons) for obj in meshes),
        "materials": model.material_count,
        "palette": len(model.palette),
        "scale": args.scale,
        "fps": args.fps,
        "fallbackVertices": fallback_vertices,
        "hairSourceBones": hair_model.bone_count if hair_model is not None else 0,
        "hairMeshes": len(hair_meshes),
        "meshInfo": [
            {
                "index": int(obj.name.split("_")[1]) if "_" in obj.name else -1,
                "name": obj.name,
                "material": obj.data.materials[0].name if obj.data.materials else "",
                "vertices": len(obj.data.vertices),
            }
            for obj in meshes
        ],
    }

    if args.list_meshes:
        print("AURORA_MESHES " + json.dumps(report["meshInfo"]))
        return

    if args.textures:
        sources, pack_count = collect_texture_sources(args.textures)
        if sources:
            cache_dir = tempfile.mkdtemp(prefix="auroraforge-textures-")
            applied = set()
            image_cache = {}
            texture_report = {
                "source": os.path.abspath(args.textures),
                "packs": pack_count,
                "available": len(sources),
                "images": [],
                "materials": [],
                "missing": [],
            }
            for texture_model in [model] + ([hair_model] if hair_model is not None else []):
                materials, missing = apply_textures(
                    texture_model, sources, cache_dir, applied, image_cache)
                texture_report["materials"].extend(materials)
                texture_report["missing"].extend(missing)
            texture_report["images"] = sorted(image_cache.keys())
            report["textures"] = texture_report
            if args.pack_textures:
                bpy.ops.file.pack_all()
        else:
            report["textures"] = {
                "source": os.path.abspath(args.textures),
                "packs": 0,
                "available": 0,
                "materials": [],
                "missing": ["no DDS texture packs found"],
            }

    if args.animation:
        report["animation"] = retarget_animation(source, arm, model, args.fps, args.max_frames)
        if args.cloth:
            report["cloth"] = simulate_cloth(
                model, arm, referenced, animated_names, args.fps,
                stiffness=args.cloth_stiffness,
                damping=args.cloth_damping,
                iterations=args.cloth_iterations,
                gravity=args.cloth_gravity,
            )
        if hair_model is not None:
            report["hair"] = simulate_hair(
                hair_model, arm, hair_referenced, animated_names, args.fps,
                stiffness=args.hair_stiffness,
                damping=args.hair_damping,
                iterations=args.hair_iterations,
                gravity=args.hair_gravity,
            )
        remove_import_helpers(imported, None)
    elif args.cloth or hair_model is not None:
        report["cloth"] = {"skipped": "cloth simulation requires --animation"} if args.cloth else {"skipped": "not requested"}
        if hair_model is not None:
            report["hair"] = {"skipped": "hair simulation requires --animation"}

    if args.out:
        out = os.path.abspath(args.out)
        os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
        ext = os.path.splitext(out)[1].lower()
        if ext == ".blend":
            bpy.ops.wm.save_as_mainfile(filepath=out)
        elif ext == ".fbx":
            bpy.ops.object.select_all(action="DESELECT")
            for obj in meshes:
                obj.select_set(True)
            arm.select_set(True)
            bpy.context.view_layer.objects.active = arm
            bpy.ops.export_scene.fbx(
                filepath=out,
                use_selection=True,
                bake_anim=True,
                add_leaf_bones=False,
                bake_anim_use_all_bones=True,
                bake_anim_step=1,
                bake_anim_simplify_factor=0.0,
            )
        else:
            bpy.ops.object.select_all(action="DESELECT")
            for obj in meshes:
                obj.select_set(True)
            arm.select_set(True)
            bpy.context.view_layer.objects.active = arm
            bpy.ops.export_scene.gltf(
                filepath=out,
                export_format="GLB",
                export_skins=True,
                export_animations=bool(args.animation),
                export_animation_mode="ACTIONS",
                export_optimize_animation_size=True,
                export_optimize_animation_keep_anim_armature=True,
                use_selection=True,
            )
        report["out"] = out

    if args.report:
        with open(args.report, "w", encoding="utf-8") as handle:
            json.dump(report, handle, indent=2)
    print("AURORA_YOBJ_IMPORT " + json.dumps(report))
    if not meshes:
        raise SystemExit("no meshes were imported")


main()
