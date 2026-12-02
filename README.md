# Aurora Forge — WWE 2K19 Motion → Blender

This is the standalone **WWE 2K19 animation exporter**. It turns a decoded
WWE 2K19 YANM motion `.bin` into a **glTF 2.0 `.glb`** that Blender imports
directly.

> **It produces `.glb`, not `.fbx`.** Blender imports the `.glb` natively. If
> your pipeline needs FBX, import the `.glb` and use **File → Export → FBX**.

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
