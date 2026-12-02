# Aurora Forge — WWE 2K19 Motion → Blender 1.0.0

Standalone exporter that turns a decoded WWE 2K19 YANM motion `.bin` into a
Blender-importable **glTF 2.0 `.glb`**.

## Download

- **Website:** <https://auroraforge.live/blender-export.html>
- **Windows portable ZIP** (includes Node runtime):
  `AuroraForge-2K19-Blender-Export-1.0.0.zip`
- **Full source:** this repository.

## Quick start

1. Extract the ZIP.
2. Get a decoded 2K19 `.bin` with the free Aurora Forge app:
   <https://auroraforge.live/downloads/2-series/windows> →
   **Animation Converter → Extract 2K19 animations only**.
3. Drag the `.bin` onto **`Export-2K19-To-Blender.cmd`**.
4. Open `output\<name>.glb` in Blender (set Frame Rate to 60 first).

The export contains the skeleton animation, not a character mesh.

## What it preserves

- Source frame count and timing, no resampling
- Root motion and every source track
- Verified 2K19 body/facial names
- `0x4300`/`0x5300` placement rotation + translation + auxiliary
- Full JSON report and per-frame IR

## Verification

- 37 automated tests across the exporter, PAC pipeline, parser and decoder
- Victory 6100: 71/71 semantic tracks, 2,421 samples at 60 fps
- Khronos glTF Validator: 0 errors, 0 warnings
- Blender 4.5.2 LTS: 71 bones, 497 pose curves, 1,203,237 keyframes

License: **GPL-3.0-or-later**. No game data is included.
