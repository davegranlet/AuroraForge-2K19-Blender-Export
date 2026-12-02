# Changelog

## 1.3.0 – 2026-12-02

- Added local texture import: `--textures <PAC extraction folder | texture
  pack .bin | DDS/PNG folder>`.
- Parses 2K19 texture packs (`0000000A.bin` / `0000000C.bin`): 32-byte entries
  with embedded DDS, name -> bytes.
- Maps YOBJ texture tables and material slots to base colour, normal and alpha.
- Added hair/eyelash alpha handling and `--pack-textures`.
- No game textures are included in the source or release ZIP; textured output
  is user-local and must not be redistributed.
- Verified on `ch11202`: 2 packs, 33 entries, 18 images, 16 materials, 0
  missing; full textured GLB 40,885,264 bytes, 2,421 frames, 0 validator
  errors.

## 1.2.0 – 2026-12-02

- Added spring-bone cloth for selected garment/accessory meshes:
  `--cloth`, `--cloth-meshes`, `--list-meshes`, stiffness/damping/iterations.
- Cloth chains use blended body anchors and are baked to ordinary joint
  animation; body meshes keep the clean 1.1.0 skin.
- Added 2K19 hair simulation: `--hair-yobj` loads the companion
  `M_Hair`/`Hair_bXX` YOBJ, pins 48 root chains to `J_Head`, solves the child
  strands, and bakes to joint animation.
- Added `yCS_hair` 16-byte UV support and non-finite UV sanitizing.
- Cloth and hair can be enabled together; cloth mesh selection remains
  character-specific.
- Verified cloth on `ch10002` (44 chains / 118 bones) and hair on `ch11202`
  (110 hair bones / 48 roots). Both full 2,421-frame GLBs validate with 0
  errors; both pass FBX re-import.
- Added hair/cloth workflow, acceptance data and limitations.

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
