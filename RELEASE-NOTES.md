# Aurora Forge – WWE 2K19 Motion → Blender 1.3.0

1.3.0 adds **local texture import** on top of the 1.2.0 cloth and hair paths.

## Textures

```powershell
blender --background --python blender/aurora_2k19_yobj.py -- `
  --yobj "00000000.yobj" --hair-yobj "00002715.yobj" `
  --animation "Victory_6100.glb" `
  --textures "C:\extract\ch11202" `
  --out "character-victory-textured.glb"
```

`--textures` accepts a PAC extraction folder containing `0000000A.bin` /
`0000000C.bin` texture packs, a single texture-pack `.bin`, or a folder of
DDS/PNG textures. The importer maps the YOBJ texture names and material slots
to base colour, normal and alpha. `--pack-textures` packs images into `.blend`
output.

Verified on `ch11202`: 2 packs, 33 entries, 18 images, 16 materials, 0
missing. Full textured GLB: 40,885,264 bytes, 249 joints, 2,421 frames, 0
validator errors.

**No game textures are included.** The tool reads files you already own. A
textured GLB/FBX contains game-derived assets; keep it local and do not
redistribute it.

## Cloth

```powershell
blender --background --python blender/aurora_2k19_yobj.py -- `
  --yobj "00000000.yobj" --animation "Victory_6100.glb" `
  --out "character-cloth.glb" `
  --cloth --cloth-meshes 2,3,5,18,19
```

`--list-meshes` prints mesh indices/materials. Selected meshes keep their
`m###` helper weights; all other meshes use the clean 1.1.0 body skin. The
helper chains are anchored to blended body joints and baked as joint
animation.

Verified on `ch10002` + Victory 6100: 44 chains, 118 simulated bones, 2,421
frames, 421-joint GLB (17,923,568 bytes), glTF Validator **0 errors**; a
120-frame FBX re-imports with 421 bones / 23 meshes.

## Hair

```powershell
blender --background --python blender/aurora_2k19_yobj.py -- `
  --yobj "00000000.yobj" --hair-yobj "00002715.yobj" `
  --animation "Victory_6100.glb" `
  --out "character-hair.glb"
```

2K19 hair uses `Hair_bXX` bones parented under `J_Head` and a visible
`M_Hair` mesh in the companion hair YOBJ. The importer pins the 48 root
chains to `J_Head` and solves the child strands; the `S_Hair` driver mesh is
skipped.

Verified on `ch11202` (Jeff Hardy) + `00002715.yobj`: 110 hair bones, 48
roots, 249 total bones, 26 meshes, 37,343 vertices, 2,421 frames, 20,356,508-
byte GLB, glTF Validator **0 errors**; a 120-frame FBX re-imports with 249
bones / 26 meshes.

## Tuning and limits

- `--cloth-stiffness`, `--cloth-damping`, `--cloth-iterations`,
  `--cloth-gravity`; defaults `0.12 / 0.86 / 6 / 0.0`.
- `--hair-stiffness`, `--hair-damping`, `--hair-gravity`; defaults
  `0.10 / 0.88 / 0.0`.
- Cloth is secondary bone motion, not a full mesh-cloth solver; there is no
  self-collision or body collision.
- Hair is a spring approximation of the YCL graph; the YCL point/link and
  collision binding are not decoded yet.
- Cloth mesh selection is character-specific. The verified `ch10002` indices
  are `2,3,5,18,19`; the equivalent indices on `ch11202` are shirt/pants parts
  and are not a safe cloth selection.
- Texture packs use a 32-byte-entry DDS container; `OneTexBin` base-model
  manifests are not decoded yet. Point `--textures` at extracted DDS/PNG files
  for those characters. No game textures are shipped; output is user-local.

## Download

<https://auroraforge.live/blender-export.html>  
Source: <https://github.com/davegranlet/AuroraForge-2K19-Blender-Export>

License: **GPL-3.0-or-later**. No game data is included.
