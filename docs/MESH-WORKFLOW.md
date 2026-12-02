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
- Optional for hair: the character's hair YOBJ from the same PAC, normally
  `00002715.yobj` (the companion with `M_Hair`/`S_Hair` materials and
  `Hair_bXX` bones).
- Optional for textures: the character's extracted texture pack
  (`0000000A.bin` / `0000000C.bin`) or a folder of DDS/PNG textures.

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

## Cloth secondary motion

The mesh importer can add spring-bone cloth to selected garment meshes. It is
opt-in and per-mesh because a character's body and cloth often share one YOBJ;
simulating every helper chain would distort the body.

1. List the mesh indices and materials:
   ```powershell
   blender --background --python blender/aurora_2k19_yobj.py -- `
     --yobj "00000000.yobj" --list-meshes
   ```
2. Pick the garment/accessory meshes and run:
   ```powershell
   blender --background --python blender/aurora_2k19_yobj.py -- `
     --yobj "00000000.yobj" --animation "Victory_6100.glb" `
     --out "ch10002-victory-cloth.glb" `
     --cloth --cloth-meshes 2,3,5,18,19
   ```

`--cloth` keeps the `m###` helper bones only on the selected meshes. Every
other mesh keeps the clean 1.1.0 body skin. The selected helper chains are
grouped from the `mNNN_SSCC` name layout, anchored to a blended set of nearby
`J_` bones, and simulated as Verlet springs with distance constraints. The
result is baked into ordinary joint animation, so it works in the exported
GLB/FBX and in downstream engines.

Verified on the ch10002 character + Victory 6100:

| Item | Value |
| --- | --- |
| Selected meshes | 2, 3, 5, 18, 19 |
| Simulated chains | 44 |
| Simulated helper bones | 118 |
| Frames | 2,421 at 60 fps |
| Output bones | 421 |
| GLB | 17,923,568 bytes |
| Validator | 0 errors, 23 UV-unused warnings |
| FBX test (120 frames) | 421 bones, 23 meshes, action 1..120 |

Tuning:

```powershell
--cloth-stiffness 0.12   # lower = more lag
--cloth-damping 0.86     # lower = more oscillation
--cloth-iterations 6     # distance-constraint passes
--cloth-gravity 0.0      # metres/frame^2; 0 keeps the bind silhouette
```

Lower stiffness increases motion but may detach props. The verified default is
`0.12 / 0.86 / 6 / 0.0`.

This is **secondary bone motion, not a full mesh-cloth solver**. There is no
self-collision or body collision, and the selected list is character-specific.
A character with a coat, cape or loose sleeves needs its own `--cloth-meshes`
selection. The Blender Cloth + Alembic path is the next step for true mesh
collision.

## Hair simulation

2K19 hair is a separate YOBJ/skeleton in the character PAC, not the `m###`
cloth helpers. It uses `Hair_bXX` bones parented under `J_Head`, plus a visible
`M_Hair` mesh. The mesh importer can load the hair YOBJ on top of the body
YOBJ and solve the hair tree with the same spring baker.

```powershell
blender --background --python blender/aurora_2k19_yobj.py -- `
  --yobj "00000000.yobj" `
  --hair-yobj "00002715.yobj" `
  --animation "Victory_6100.glb" `
  --out "ch11202-victory-hair.glb"
```

The hair YOBJ is the extracted companion file whose material table contains
`M_Hair`/`S_Hair`. Only `M_Hair` is imported; the `S_Hair` simulation-driver
mesh is skipped. The body YOBJ must contain the same `Hair_bXX` bone names
(most 2K19 hair characters do; the bald `ch10002` does not).

How it works:

- Hair roots (`Hair_b00` … `Hair_bXX`, normally 48 chains) are pinned to the
  animated `J_Head` transform.
- Child hair bones are parent-anchored spring particles with distance
  constraints. Only the strands sway; the root stays on the skull.
- The result is baked as ordinary joint animation, so it exports in GLB/FBX.
- `yCS_hair` meshes use the game's 16-byte hair UV layout; the importer reads
  the first UV layer and sanitizes non-finite values.

Verified on `ch11202` (Jeff Hardy) body + `00002715.yobj` hair:

| Item | Value |
| --- | --- |
| Hair bones | 110 |
| Hair roots | 48 at `J_Head` |
| Total bones | 249 |
| Meshes / vertices | 26 / 37,343 |
| Frames | 2,421 at 60 fps |
| GLB | 20,356,508 bytes |
| Validator | 0 errors, 26 UV-unused warnings |
| FBX test (120 frames) | 249 bones, 26 meshes, action 1..120 |

Tuning:

```powershell
--hair-stiffness 0.10   # lower = more sway
--hair-damping 0.88     # lower = more oscillation
--hair-gravity 0.0      # metres/frame^2; 0 preserves the bind
```

This is a spring approximation of the YCL hair graph. The YCL point/link table
and collision binding are not decoded yet, and there is no head/body
collision. Long-hair characters need their own visual check and tuning.

Cloth and hair can be enabled together, but cloth mesh selection is
character-specific. The verified cloth selection on `ch10002` is
`2,3,5,18,19`; the same indices on `ch11202` are shirt/pants parts and tear
under the current spring solver. For a hair character, hair-only is the safe
default until its garment meshes are tuned.

## Textures from your own game files

The importer can read 2K19 texture packs from your own extracted PAC and wire
them into the Blender materials. **No game textures are included in this
repository or the release ZIP.** The tool only reads files you already have.

```powershell
blender --background --python blender/aurora_2k19_yobj.py -- `
  --yobj "00000000.yobj" --hair-yobj "00002715.yobj" `
  --animation "Victory_6100.glb" `
  --textures "C:\extract\ch11202" `
  --out "character-victory-textured.glb"
```

`--textures` accepts:

- a character PAC extraction folder containing `0000000A.bin` /
  `0000000C.bin` texture packs;
- a single texture-pack `.bin`;
- a folder of `.dds`, `.png`, `.tga` or `.jpg` files named after the texture
  slots.

The importer reads the texture names from the YOBJ, maps the material slots
(`M_Head` → `head_mr`/`head_n`, `M_Body` → `all_color_mr`/`all_n`,
`M_Hair` → `hair`/`hair_n`, etc.), loads the DDS entries, and connects base
colour, normal and alpha. Hair and eyelash materials are set to alpha-hashed.

Verified on `ch11202` + `00002715.yobj`:

| Item | Value |
| --- | --- |
| Texture packs | 2 (`0000000A.bin`, `0000000C.bin`) |
| Available texture entries | 33 |
| Images used | 18 |
| Materials textured | 16 |
| Missing | 0 |
| Full GLB | 40,885,264 bytes, 249 joints, 2,421 frames |
| Validator | 0 errors, 52 generated-tangent warnings |

The validator warnings are `MESH_PRIMITIVE_GENERATED_TANGENT_SPACE`: normal
maps are present but tangents are regenerated by the viewer. Blender and FBX
do not need exported tangents.

Some characters keep textures in a `OneTexBin` manifest rather than a
`0000000A.bin` pack. That format is not decoded yet; extract those DDS files
with your existing texture tool and point `--textures` at the folder.

**Do not redistribute the textured GLB/FBX.** It contains assets derived from
the game. Keep it local, the same way you keep the extracted character mesh.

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
