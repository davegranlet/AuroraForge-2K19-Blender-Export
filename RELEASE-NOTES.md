# Aurora Forge – WWE 2K19 Motion → Blender 1.1.0

The 1.1.0 release adds the **skinned character mesh** path.

## What's new

`blender/aurora_2k19_yobj.py` builds a WWE 2K19 character from a PAC extracted
to YOBJ, attaches an Aurora motion `.glb`, and writes a combined **GLB, FBX or
`.blend`** file.

- Reads 2K15-2K19 YOBJ geometry, skeleton, skin weights, materials and UVs.
- Builds an 89-bone deform rig. Parentless cloth helpers are remapped onto the
  body so sleeves and cloth follow the pose instead of exploding.
- Retargets the 71-track Aurora motion by bone name. Source frame count, 60 fps
  timing and root motion are preserved frame-for-frame.
- Writes in metres. No game data is included.

```powershell
blender --background --python blender/aurora_2k19_yobj.py -- `
  --yobj "C:\extract\ch10002\00000000.yobj" `
  --animation "C:\export\Victory_6100.glb" `
  --out "C:\export\ch10002-victory.glb"
```

## Verified

- Real 2K19 character + Victory 6100 motion
- 23 mesh parts, 25,026 vertices, 45,154 triangles, 89 bones
- 2,421 animation frames at 60 fps; 68/71 named source bones mapped
- glTF Validator: **0 errors**, 23 `UNUSED_OBJECT` warnings for retained UVs
- FBX re-imported into Blender 4.5.2: 23 meshes, 89 bones, action range
  1..2421

## Notes

- Textures are **not** included; materials and UVs are preserved for manual
  texturing. The 23 validator warnings are the unused `TEXCOORD_0` attributes.
- Loose cloth is approximated by skinning; there is no runtime cloth physics.
- The motion input must be an Aurora skeleton-only `.glb`; generic glTF clips
  with a different bind convention are not supported.
- 1.0.0 remains available for the skeleton-only animation workflow.

Full instructions: `docs/MESH-WORKFLOW.md`.  
Source and downloads: <https://auroraforge.live/blender-export.html>

License: **GPL-3.0-or-later**. No game data is included.
