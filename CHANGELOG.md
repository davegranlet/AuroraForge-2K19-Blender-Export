# Changelog

## 1.1.0 – 2026-12-02

- Added `blender/aurora_2k19_yobj.py`: a self-contained 2K15-2K19 YOBJ
  character importer for Blender.
- Builds skinned meshes, an 89-bone deform rig, materials, UVs and vertex
  groups from a 2K19 character PAC extracted to YOBJ.
- Retargets Aurora 2K19 motion onto the character by bone name, preserving
  source frame count, 60 fps timing and root motion.
- Writes combined GLB, FBX or `.blend` output in metres.
- Cloth/helper `m###_####` weight mass is remapped onto the body rig; distant
  palette-slot outliers are rejected; face and kneepad accessories are
  rigid-bound for stability.
- Added `docs/MESH-WORKFLOW.md` and `docs/MESH-ACCEPTANCE.json`.
- Verified on a real character: 23 meshes, 25,026 vertices, 45,154 triangles,
  89 bones, 2,421 animation frames; glTF Validator 0 errors; FBX re-import
  validated.

## 1.0.0 – 2026-12-02

- First public release of the standalone WWE 2K19 → Blender exporter.
- glTF 2.0 `.glb` output with skeleton hierarchy, skin, and per-frame animation.
- Six YANM record layouts supported.
- `0x4300`/`0x5300` compact records decoded as placement rotation + translation;
  tertiary stream preserved as an auxiliary curve.
- Verified 2K19 body and facial names.
- Y-down source → glTF Y-up conversion; 1 unit = 1 cm, default output in metres.
- 60 fps source timing preserved frame-for-frame.
- JSON IR and full export report for auditing.
- Blender 4.5.2 import verification and JSON-IR fallback importer.
- 37 automated tests across exporter, PAC pipeline, parser, and decoder.
