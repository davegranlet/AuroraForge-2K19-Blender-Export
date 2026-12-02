# 2K19 character mesh + motion in Blender

`blender/aurora_2k19_yobj.py` builds a skinned WWE 2K19 character from an
extracted YOBJ and attaches an Aurora 2K19 animation `.glb`. It writes a
combined GLB, FBX or `.blend` file.

This is the mesh path. The standalone Node exporter still writes skeleton-only
animation; this script adds the character body, skin weights, materials and
UVs, then retargets the motion onto that body.

## Requirements

- **Blender 4.2 or newer** (tested on 4.5.2 LTS). Blender ships the NumPy
  runtime the script uses.
- A **WWE 2K19 character PAC** extracted to YOBJ, for example with
  `Pac19Tree.exe` or your existing 2K19 PAC extraction tool. The YOBJ is
  normally named `00000000.yobj` and sits beside the character's other PAC
  chunks.
- An Aurora 2K19 motion `.glb` from `tools/export-2k19-blender.js` (the
  71-track Victory/entrance export).

You must own and legally obtain the game files. No game data is included in
this repository.

## Command

```powershell
blender --background --python blender/aurora_2k19_yobj.py -- `
  --yobj "C:\extract\ch10002\00000000.yobj" `
  --animation "C:\export\Victory_6100.glb" `
  --out "C:\export\ch10002-victory.glb"
```

Use `--out ...fbx` for FBX, or `--out ...blend` to save the working Blender
scene. Omit `--animation` to export the character in its bind pose.

Open the resulting GLB/FBX in Blender. The FBX importer starts the action at
frame 1; the timing and frame count are unchanged.

## What is built

- 2K15-2K19 YOBJ/JBOY reader (23 mesh parts in the verified character).
- 89-bone deform rig. The parentless `m###_####` cloth/physics helpers are
  removed from the visible rig; their weight mass is distributed over the two
  nearest body bones so cloth follows the character instead of exploding.
- Per-vertex skin weights, with distant palette-slot outliers rejected and
  small face/kneepad accessories bound rigidly to their dominant bone.
- Original material slots and UV maps. Texture images are **not** included:
  they live in the PAC and must be imported separately.
- Bone-name retarget of the Aurora animation, preserving source frame count,
  60 fps timing and root motion. No resampling, smoothing or time squeezing.
- Output in metres (`--scale 0.01` by default), Y-down bind converted to
  Blender Z-up.

Verified on a real 2K19 character (`ch10002`) and the Victory 6100 motion:

| Item | Value |
| --- | --- |
| Mesh parts | 23 |
| Vertices | 25,026 |
| Triangles | 45,154 |
| Deform bones | 89 |
| Materials | 14 |
| Animation frames | 2,421 at 60 fps |
| Source tracks mapped | 68 / 71 named bones |
| glTF Validator | 0 errors, 23 UV-unused warnings |
| FBX re-import | 89 bones, 23 meshes, action range 1..2421 |

The 23 validator warnings are `UNUSED_OBJECT` for `TEXCOORD_0`: the GLB keeps
UVs but has no texture images assigned, so a validator reports them as unused.
They are intentional.

## Limitations

- **No textures.** Materials and UVs are present; bind PAC textures manually.
- **No cloth simulation.** Loose cloth is approximated by skinning it to the
  body. It will not flow like the in-game physics.
- Face accessories and kneepads are rigid-bound for stability.
- The animation GLB must come from this exporter's skeleton-only path. Its
  node rest transforms are identity and its local rotations are the game's
  absolute local orientations. A generic glTF animation with a different
  rest/bind convention is not a supported input.
- Bone-name matching is required. A motion whose track names were overridden
  with `--skeleton` may not map onto the YOBJ rig.

## Troubleshooting

- **No animation in the output:** make sure the `.glb` has one armature action
  and that the script reports `"mappedBones"` near 68. The three intentionally
  missing source names are `base`, `J_Root` and `J_anim_origin`; root motion is
  taken from `J_Hips`.
- **Character is tiny or huge:** keep `--scale 0.01` unless the YOBJ was
  authored in different units.
- **Blender cannot find the script:** run Blender from any directory but pass
  the full path to `aurora_2k19_yobj.py`.
- **A different character has face pieces in the wrong place:** the face
  material names in `FACE_RIGID_HEAD` / `RIGID_ISLAND_MATERIALS` are tuned to
  the verified 2K19 character family. Other characters fall back to normal
  weights; report the material names if an accessory misbehaves.

## License

GPL-3.0-or-later. The script only reads files the user supplies and writes a
new Blender scene; it does not modify game files.
