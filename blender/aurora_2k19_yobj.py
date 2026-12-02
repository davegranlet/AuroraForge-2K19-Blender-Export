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
            for i in range(vc):
                uvs.append((read_f32(self.data, at + i * 8, self.endian),
                            read_f32(self.data, at + i * 8 + 4, self.endian)))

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


def build_armature(model, scale, name="Aurora_2K19_Armature"):
    arm_data = bpy.data.armatures.new(name)
    arm = bpy.data.objects.new(name, arm_data)
    bpy.context.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    edit = arm_data.edit_bones
    by_index = {}

    for bone in model.bones:
        if is_helper_bone(bone["name"]):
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
    if not helper_indices or not arm_bones:
        return converted

    bone_list = list(arm_bones)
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


def build_meshes(model, arm, scale, animated_names=None):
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
        if material_name in FACE_RIGID_HEAD:
            head_index = name_to_index.get("J_Head")
            if head_index is not None:
                weights = [[(head_index, 1.0)] for _ in positions]
        blender_positions = [(float(p[0]) * scale, float(p[2]) * scale, -float(p[1]) * scale)
                             for p in positions]
        weights = remap_helper_weights(model, weights, blender_positions, arm.data.bones)
        weights = filter_outlier_weights(weights, blender_positions, arm.data.bones)
        mesh = bpy.data.meshes.new("Mesh_%02d" % header["index"])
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
                    layer.data[loop_index].uv = uvs[vertex]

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


def retarget_animation(source, target, model, fps):
    action = find_source_action(source)
    start, end = [int(round(value)) for value in action.frame_range]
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
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = args.fps

    model = Yobj(args.yobj)
    arm = build_armature(model, args.scale)
    source = None
    imported = []
    animated_names = None
    if args.animation:
        source, imported = import_animation(args.animation)
        if source is None:
            raise SystemExit("animation GLB has no armature")
        animated_names = {bone.name for bone in source.data.bones}

    meshes, referenced, fallback_vertices = build_meshes(model, arm, args.scale, animated_names)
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
    }

    if args.animation:
        report["animation"] = retarget_animation(source, arm, model, args.fps)
        remove_import_helpers(imported, None)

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
