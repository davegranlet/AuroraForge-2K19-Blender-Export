#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Blender verification for the AuroraForge 2K19 glTF exporter.

Run with Blender:
  blender --background --python animation/tools/verify-blender-import.py -- \
    --in motion.glb [--json-out report.json] [--frames 2421] [--fps 60]

The script imports the .glb, then asserts:
  - at least one armature was created from the root-level skin,
  - an action exists with pose-bone keyframes,
  - the frame range is non-empty (and matches --frames when supplied),
and prints a JSON summary. It never modifies the input.
"""

import bpy
import json
import sys


def arg(name, fallback=None):
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if name in argv and argv.index(name) + 1 < len(argv):
        return argv[argv.index(name) + 1]
    return fallback


def action_fcurves(action):
    """Return F-curves for legacy and Blender 4.4+ layered/slotted actions."""
    curves = list(getattr(action, 'fcurves', []))
    if curves:
        return curves
    seen = set()
    for layer in getattr(action, 'layers', []):
        for strip in getattr(layer, 'strips', []):
            bags = list(getattr(strip, 'channelbags', []))
            if not bags and hasattr(strip, 'channelbag'):
                for slot in getattr(action, 'slots', []):
                    try:
                        bag = strip.channelbag(slot)
                    except Exception:
                        bag = None
                    if bag:
                        bags.append(bag)
            for bag in bags:
                for curve in getattr(bag, 'fcurves', []):
                    if curve.as_pointer() not in seen:
                        seen.add(curve.as_pointer())
                        curves.append(curve)
    return curves


def main():
    input_path = arg('--in')
    json_out = arg('--json-out')
    expected_frames = arg('--frames')
    fps = int(arg('--fps', '60'))
    if not input_path:
        print(json.dumps({'ok': False, 'error': 'missing --in'}))
        sys.exit(2)

    # Start from an empty scene so the assertions only see the import. glTF
    # stores seconds, so the scene FPS determines the imported frame numbers;
    # match the exporter's source FPS to keep one key per source frame.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = fps
    bpy.ops.import_scene.gltf(filepath=input_path)

    armatures = [obj for obj in bpy.data.objects if obj.type == 'ARMATURE']
    animated = []
    for obj in bpy.data.objects:
        action = obj.animation_data.action if obj.animation_data else None
        if action:
            animated.append({
                'name': obj.name,
                'type': obj.type,
                'action': action.name,
                'frames': list(action.frame_range),
            })

    actions = []
    pose_curves = 0
    keyframes = 0
    for action in bpy.data.actions:
        curves = action_fcurves(action)
        action_pose_curves = sum(1 for curve in curves if curve.data_path.startswith('pose.bones['))
        pose_curves += action_pose_curves
        keyframes += sum(len(curve.keyframe_points) for curve in curves)
        actions.append({
            'name': action.name,
            'frames': list(action.frame_range),
            'curves': len(curves),
            'poseCurves': action_pose_curves,
        })

    bones = []
    for armature in armatures:
        bones.append({
            'object': armature.name,
            'bones': len(armature.data.bones),
            'names': [bone.name for bone in armature.data.bones][:12],
        })

    frame_ranges = [action['frames'] for action in actions]
    if frame_ranges:
        bpy.context.scene.frame_start = int(min(frames[0] for frames in frame_ranges))
        bpy.context.scene.frame_end = int(max(frames[1] for frames in frame_ranges))
    expected_ok = True
    if expected_frames:
        expected = int(expected_frames)
        expected_ok = any(abs(frames[1] - frames[0]) + 1 == expected for frames in frame_ranges)

    report = {
        'ok': bool(armatures and actions and keyframes > 0 and pose_curves > 0 and expected_ok),
        'input': input_path,
        'objects': len(bpy.data.objects),
        'armatures': [obj.name for obj in armatures],
        'bones': bones,
        'animated': animated,
        'actions': actions,
        'keyframes': keyframes,
        'poseCurves': pose_curves,
        'frameRanges': frame_ranges,
        'expectedFrames': int(expected_frames) if expected_frames else None,
        'fps': fps,
        'sceneFrameRange': [bpy.context.scene.frame_start, bpy.context.scene.frame_end],
        'limits': [
            'Blender glTF import creates an armature from a root-level skins[] entry; the exporter default is an unreferenced skin with no mesh.',
            'If this report has animated objects but no armature, re-export with --placeholder-mesh or use aurora_2k19_ir_import.py.',
        ],
    }
    print(json.dumps(report, indent=2))
    if json_out:
        with open(json_out, 'w', encoding='utf-8') as handle:
            json.dump(report, handle, indent=2)
    if not report['ok']:
        sys.exit(1)


main()
