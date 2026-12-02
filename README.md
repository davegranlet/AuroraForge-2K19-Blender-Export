# Aurora Forge — WWE 2K19 Motion → Blender

This is the standalone **WWE 2K19 motion exporter**. It turns a decoded
WWE 2K19 YANM motion `.bin` into a **glTF 2.0 `.glb`** that Blender imports
directly.

Version 1.1.0 added the **skinned character mesh path**: build the 2K19 body
from an extracted YOBJ, attach the motion, and write a combined GLB, FBX or
`.blend`. Version 1.2.0 added optional **spring-bone cloth** and **2K19 hair**
(`Hair_bXX` / `M_Hair`). Version 1.3.0 adds **local texture import** from the
user's own extracted PAC packs (`0000000A.bin` / `0000000C.bin`) or DDS/PNG
folders.

> **The motion exporter produces `.glb`, not `.fbx`.** Blender imports the
> `.glb` natively. The mesh importer can write `.glb`, `.fbx`, or `.blend`
> directly.

## Download

- **Exporter:** <https://auroraforge.live/blender-export.html>
- **Source code:** <https://github.com/davegranlet/AuroraForge-2K19-Blender-Export>
- **Free Aurora Forge app / 2K19 extraction:** <https://auroraforge.live/downloads/2-series/windows>

The Windows ZIP includes a portable Node runtime, so there is nothing else to
install.

## Quick start

### 1. Get a decoded 2K19 motion file

The exporter starts from a decoded YANM `.bin`, not a raw game PAC.

1. Install the free **Aurora Forge Stable** app:
   <https://auroraforge.live/downloads/2-series/windows>
2. Open **Animation Converter**.
3. Choose **Extract 2K19 animations only**.
4. Select your WWE 2K19 game folder and an output folder.
5. The app writes decoded entrance/victory `.bin` files.

### 2. Export to Blender

1. Download and unzip this exporter.
2. Drag a decoded `.bin` onto **`Export-2K19-To-Blender.cmd`**.
3. The exporter writes:
   - `output\<name>.glb`
   - `output\<name>.report.json`
   - `output\<name>.ir.json`

You can also double-click the `.cmd` and paste the full path to the `.bin`.

### 3. Open it in Blender

1. Open **Blender 4.5 LTS** (4.2+ works).
2. In **Output Properties**, set **Frame Rate** to **60**.
3. **File → Import → glTF 2.0 (.glb/.gltf)**.
4. Select `output\<name>.glb`.
5. Select the imported armature and press **Space**.

The export contains the **skeleton animation**, not a character body mesh.
You will see bones moving. To make the bones easier to see:

- Select the armature.
- **Object Data Properties → Viewport Display**.
- Enable **In Front** and choose **Octahedral** or **Stick**.

## Character mesh + motion

The mesh path builds the actual 2K19 character instead of an empty skeleton.

```powershell
blender --background --python blender/aurora_2k19_yobj.py -- `
  --yobj "C:\extract\ch10002\00000000.yobj" `
  --animation "C:\export\Victory_6100.glb" `
  --out "C:\export\ch10002-victory.glb"
```

Use `--out ...fbx` for FBX or `--out ...blend` for a Blender scene. Omit
`--animation` for the bind-pose character. The script needs a 2K19 character
PAC already extracted to YOBJ and an Aurora motion `.glb`.

What it does:

- Reads 2K15-2K19 YOBJ geometry, skin weights, skeleton, materials and UVs.
- Builds an 89-bone deform rig; parentless cloth helpers are remapped onto the
  body so sleeves and cloth follow the pose.
- Retargets the 71-track Aurora motion by bone name, preserving 60 fps timing
  and root motion frame-for-frame.
- Writes combined GLB/FBX/`.blend` output in metres.

Version 1.2.0 added:

- **Cloth spring mode** (`--cloth --cloth-meshes ...`): per-mesh helper chains
  with blended body anchors, baked into joint animation.
- **Hair mode** (`--hair-yobj 00002715.yobj`): loads the character's
  `M_Hair` mesh and solves the `Hair_bXX` tree with roots pinned to `J_Head`.
- Combined cloth+hair output when both flags are supplied.

Version 1.3.0 adds:

- **Local texture import** (`--textures <extracted PAC folder or DDS folder>`):
  reads the user's texture packs, maps base colour, normal and alpha, and
  embeds them in the GLB.
- `--pack-textures` for packed `.blend` output.
- `yCS_hair` 16-byte UV handling and texture-name/material-slot mapping.

Verified: body rig 23 mesh parts / 25,026 vertices / 89 bones; cloth
`ch10002` 44 chains / 118 bones / 421 joints; hair `ch11202` 110 hair bones /
48 roots / 249 joints; textured hair GLB 40,885,264 bytes with 18 images.
All GLBs are 2,421 frames and validate with **0 errors**; FBX re-imports with
the mesh and action. **No game textures are shipped in this repository or the
release ZIP**; the tool reads user-local files and the output must not be
redistributed.

Full instructions, limitations and troubleshooting:
[`docs/MESH-WORKFLOW.md`](docs/MESH-WORKFLOW.md).

## What it preserves

- Source frame count and timing (no resampling, smoothing, or squeezing)
- Root motion and every source track
- Rotations and translations from the established 2K19 decoder
- Verified 2K19 bone names
- `0x4300`/`0x5300` ring/rope placement (rotation + translation + auxiliary)
- Per-frame JSON IR and a full report for auditing

Default export is 60 fps, Y-down→glTF Y-up, and metres (`1 unit = 1 cm`).
Command-line overrides are documented in `docs/TECHNICAL.md`.

## Advanced: PAC input

A raw 2K19 PAC can also be passed to the exporter, but PAC decoding needs
Python 3 and `AuroraPac19Helper.exe`. The normal user path is the Aurora Forge
app extraction above.

## Source and license

This repository contains the full source, tests, synthetic fixtures, Blender
verification script, and the JSON-IR fallback importer.

License: **GPL-3.0-or-later**. No game data is included.
