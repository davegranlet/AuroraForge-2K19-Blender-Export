#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Blender importer for the AuroraForge 2K19 JSON IR (fallback path).

Use this when the glTF importer does not create an armature (for example on a
Blender build that ignores a skin without a real character mesh), or when you
want the raw/unsupported tracks visible as custom properties.

Run with Blender:
  blender --background --python animation/blender_addon/aurora_2k19_ir_import.py -- \
    --ir motion.ir.json [--out motion.blend]

The glTF (.glb) remains the primary deliverable. This importer builds a
preview armature from the IR's per-frame samples; bone rest orientations are
synthetic unless the IR carries a --skeleton file.
"""

import bpy
import json
import math
import sys
from mathutils import Quaternion, Vector

def arg(name, fallback=None):
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if name in argv and argv.index(name) + 1 < len(argv):
        return argv[argv.index(name) + 1]
    return fallback

# glTF is Y-up; Blender is Z-up. The glTF importer performs this conversion;
# the JSON importer must do it explicitly.
def to_blender_point(p):
    return (p[0], -p[2], p[1])

def to_blender_quat(q):
    # q is [x, y, z, w] in glTF Y-up. Rotate the axis into Blender Z-up.
    return Quaternion((q[3], q[0], -q[2], q[1])).normalized()

def main():
    ir_path = arg('--ir')
    out_path = arg('--out')
    if not ir_path:
        print(json.dumps({'ok': False, 'error': 'missing --ir'}))
        sys.exit(2)
    with open(ir_path, encoding='utf-8') as handle:
        ir = json.load(handle)
    if ir.get('schema') != 'aurora-forge-2k19-blender-ir/v1':
        print(json.dumps({'ok': False, 'error': 'unsupported IR schema'}))
        sys.exit(2)

    tracks = ir.get('tracks') or []
    fps = ir.get('fps') or 60
    duration = max((len(track.get('q') or track.get('p') or []) for track in tracks), default=1) - 1
    if duration < 0:
        duration = 0

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = int(fps)
    bpy.ops.object.armature_add(enter_editmode=True, location=(0, 0, 0))
    armature = bpy.context.object
    armature.name = 'Aurora_2K19_Motion'
    armature.data.name = 'Aurora_2K19_Skeleton'
    edit_bones = armature.data.edit_bones
    # Remove the default bone; rebuild from the IR/skeleton.
    for bone in list(edit_bones):
        edit_bones.remove(bone)

    skeleton = ir.get('skeleton') or {}
    bones_source = ir.get('bones') or skeleton.get('bones') or []
    skeleton_bones = {bone['name']: bone for bone in bones_source}
    names = [track.get('name') or f'track_{index:03d}' for index, track in enumerate(tracks)]
    created = {}

    def rest_for(name, index):
        bone = skeleton_bones.get(name)
        if bone:
            return Vector(to_blender_point(bone.get('translation') or [0, 0, 0])), bone.get('parent')
        if name == 'J_Root':
            return Vector((0, 0, 0)), None
        if name == 'J_anim_origin':
            return Vector((0, 0, 0)), 'J_Root'
        return Vector((0, 0, 0)), 'J_Root'

    for index, name in enumerate(names):
        rest, parent = rest_for(name, index)
        bone = edit_bones.new(name)
        bone.head = rest
        bone.tail = rest + Vector((0, 0.05, 0))
        created[name] = bone
    for index, name in enumerate(names):
        _, parent = rest_for(name, index)
        if parent and parent in created and created[parent] != created[name]:
            created[name].parent = created[parent]
    bpy.ops.object.mode_set(mode='POSE')
    armature.animation_data_create()
    action = bpy.data.actions.new(f"{ir.get('clip', {}).get('clip') or 'Aurora_2K19_Motion'}_Action")
    armature.animation_data.action = action

    for index, track in enumerate(tracks):
        name = names[index]
        pose_bone = armature.pose.bones.get(name)
        if not pose_bone:
            continue
        pose_bone.rotation_mode = 'QUATERNION'
        quaternions = track.get('q') or []
        positions = track.get('p') or []
        for frame in range(duration + 1):
            if frame < len(quaternions):
                pose_bone.rotation_quaternion = to_blender_quat(quaternions[frame])
                pose_bone.keyframe_insert('rotation_quaternion', frame=frame + 1, group=name)
            if frame < len(positions):
                pose_bone.location = Vector(to_blender_point(positions[frame]))
                pose_bone.keyframe_insert('location', frame=frame + 1, group=name)
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.context.scene.frame_start = 1
    bpy.context.scene.frame_end = duration + 1

    # Keep unsupported/raw tracks visible for inspection.
    for index, track in enumerate(tracks):
        if track.get('status') == 'raw':
            armature['aurora_raw_' + str(index)] = json.dumps(track.get('raw'))
            armature['aurora_hash_' + str(index)] = str(track.get('hash32') or '')

    if out_path:
        bpy.ops.wm.save_as_mainfile(filepath=out_path)
    report = {
        'ok': True,
        'input': ir_path,
        'out': out_path,
        'bones': len(created),
        'tracks': len(tracks),
        'durationFrames': duration,
        'fps': fps,
        'actions': [action.name],
        'keyframes': sum(len(fcurve.keyframe_points) for fcurve in action.fcurves),
        'limits': ['Preview armature; rest orientation is synthetic unless the IR carries a skeleton.'],
    }
    print(json.dumps(report, indent=2))

main()
