# 2K19 motion → Blender exporter

**Status:** complete and verified on synthetic fixtures, the repository's
decoded Victory 6100 body, and a real Blender 4.5.2 LTS import (armature,
71 bones, 497 pose curves, 1,203,237 keyframes, frames 0–2420 at 60 fps).

`animation/tools/export-2k19-blender.js` converts WWE 2K19 YANM motion to a
Blender-importable **glTF 2.0 binary** (`.glb`): node hierarchy, skin, and
animation channels. It reuses the repository's established source decoder
(`decode-2k19-entrance-source.js`) for transform semantics, the structural
parser (`yanm-keyframes.js`) for all six YANM record layouts, and verified
2K19 source names from `2k19-source-names.js`.

## Usage

```powershell
node animation/tools/export-2k19-blender.js `
  --in  <decoded-motion.bin|event.pac> `
  --out <motion.glb> `
  --fps 60 `
  [--clip Name] `
  [--skeleton skeleton.json] `
  [--report motion.report.json] `
  [--ir motion.ir.json] `
  [--coordinates y-down-rh|y-up-rh|z-up-rh|y-up-lh] `
  [--scale 0.01] [--no-skin] [--placeholder-mesh] `
  [--python python] [--helper AuroraPac19Helper.exe] `
  [--oodle oo2core_6_win64.dll] [--expect entrance|victory|child] [--keep-work]
```

- `--in` accepts a decoded YANM/YANMPack `.bin` **or** a 2K19 HSPC/EPK8 event
  PAC. The input magic is sniffed, not the extension.
- `--fps` defaults to **60** (the measured 2K19 Victory corpus) and accepts 1–240.
  Source frame numbers are never rescaled; only `time = frame / fps` changes.
- `--clip` names the animation; default is the input basename.
- `--coordinates` selects the source basis (default `y-down-rh`, the measured
  2K19 clip space). `--scale` multiplies translations (default `1`; use `0.01`
  for the approximate centimetre→metre conversion).
- `--skeleton` supplies real bone names/hierarchy/rest transforms (JSON below).
- `--report` writes a full JSON report; the CLI also prints the summary.
- `--ir` writes the per-frame JSON IR used by the Blender fallback importer.
- `--no-skin` omits the skin (nodes + object animation only).
- `--placeholder-mesh` adds the schema-strict compatibility variant: a 3-vertex
  triangle weighted to the root joint plus inverse bind matrices. The default is
  the cleaner unreferenced-skin form (see "Output").
- `--python`, `--helper`, `--oodle` override the PAC tool paths; `--expect`
  forces `entrance|victory|child` selection when a PAC contains multiple YANM
  candidates; `--keep-work` leaves the temporary PAC extraction directory.
- Entrance inputs (five body/facial phases) produce one `.glb` per phase named
  `<out>_1.glb` … `<out>_5.glb`; `--report` lists all of them.

Exit codes: `0` success, `1` failure.

## Inputs and layout support

The parser accepts one or more YANM sections and all six record layouts:

| Layout | Meaning | Export status |
|---|---|---|
| `0x0204` | 20-byte keys, rotation primary (with tangents) | semantic |
| `0x0304` | translation primary + rotation secondary + 4-float quantization | semantic |
| `0x2200` | 8-byte keys, rotation primary | semantic |
| `0x2300` | rotation primary + translation secondary + quantization | semantic |
| `0x4300` | compact primary + secondary/quantization | primary rotation + secondary translation |
| `0x5300` | compact primary + secondary/tertiary + quantization | primary rotation + secondary translation + auxiliary tertiary |

Compact records are the ring/rope object-placement family. The 4-byte primary
contains two 8-bit Euler angles followed by the 16-bit delta: byte 0 is the X
angle, byte 1 the Y angle, 256 steps per turn; `q = Ry(byte1) * Rx(byte0)`. The
low byte matches the `.0fop` placement angle exactly (including the `(128,32)`
→ −135° discriminator). The 3-channel secondary stream is the accumulated
position (same `[scale, anchor]` rule as 0x0304/0x2300). The 0x5300 tertiary
stream is preserved as an auxiliary curve; its Z-angle interpretation is
recorded as a warning when nonzero, never silently dropped. Unknown record types
still become a node with the raw track-header hex, id/hash/type and an explicit
"key layout is unknown" warning.

## Transform semantics (source-faithful)

From `decode-2k19-entrance-source.js`, the repo's established source-only decoder:

- **Rotation:** each signed 16-bit word is a half-angle in units of `π/65536`;
  the axes are composed Z, then Y, then X. The exporter converts the decoder's
  `[w,x,y,z]` quaternions to glTF `[x,y,z,w]`.
- **Translation:** each key stores an increment; the value accumulates
  `value += word * scale` from the four-float `[scale, anchorX, anchorY,
  anchorZ]` record. It is **not** multiplied by the frame delta. The first key
  starts at the anchor.
- **Interpolation:** the decoder's exact per-frame evaluation (slerp with the
  0x0204/0x0304 tangent pair, linear position) is sampled at the source frame
  rate. The exporter does not resample, smooth or squeeze: every source frame
  becomes one glTF sampler sample, and the times are `frame / fps`.
- **Root motion:** the 62-track classic body is mapped to the repo's 64-track
  target body (the same mapping used by the validated 2K19→2K20/2K25 work):
  `J_Root` (index 62) and `J_anim_origin` (index 63) are synthesized from the
  source hips/vector tracks; the remaining tracks are the source curves. Root
  travel is preserved as translation channels, not baked or recentered; `J_Root`
  is a child of the `base` scene-root bone, and the Armature node sits above both.
- **Facial:** the seven facial tracks from a Victory/Entrance pair are exported
  as their verified names (`J_Eye_L`, `J_Eye_R`, `J_Jaw`, `J_Tongue1` …
  `J_Tongue4`) with decoded quaternion/position curves.

## Skeleton / bone names

The 2K19 source track id is a verified 32-bit name hash:

```
h = 0; for each case-sensitive ASCII byte: h = ROL32(h, 7) XOR byte
```

`2k19-source-names.js` contains the complete 62-body-track and 7-facial-track
table recovered and verified against all 310 body + 35 facial identifiers in
the measured corpus. Examples:

| Index | Hash32 | Name | Type |
|---|---|---|---|
| 0 | `0c5879e5` | `base` | `0x0204` |
| 1 | `f91a7a26` | `J_Hips` | `0x0304` |
| 4 | `3d185308` | `J_Chest` | `0x0204` |
| 61 | `5c7d3444` | `vector` | `0x2300` |

Synthesized tracks are explicit, never guessed:

- `J_Root` (64-track target slot 62, from hips/vector)
- `J_anim_origin` (target slot 63, inverse vector transform)
- `bone_<hash32>` for a source id with no verified name
- `bone_track_<nnn>` when no hash is available
- `facial_<hash32>` only for an unverified facial id

Default parent relationships are a **documented inferred humanoid ordering** of
the verified names (`base → J_Root → J_Hips → J_Spine1 → …`); the report records
`hierarchySource: "inferred-humanoid-from-verified-2k19-names"`. The repo has no
2K19 skeleton hierarchy or rest-pose asset, so default rest translations are
zero. Use `--skeleton` for a production rig:

```json
{
  "coordinateSystem": "y-down-rh",
  "bones": [
    { "name": "base", "parent": null, "translation": [0,0,0], "rotation": [0,0,0,1] },
    { "name": "J_Root", "parent": "base", "translation": [0,0,0], "rotation": [0,0,0,1] },
    { "name": "J_Hips", "parent": "J_Root", "translation": [0,0,0], "hash32": "f91a7a26" },
    { "name": "J_Spine1", "parent": "J_Hips", "index": 2, "hash32": "0daecc2e" }
  ],
  "trackMap": { "0daecc2e": "J_Spine1" }
}
```

`rotation` is `[x,y,z,w]`; `hash32` is the 8-hex YANM track id; `index` is the
source track index. Tracks that do not map are reported and given a synthetic
bone rather than dropped.

## Coordinate conversion

The measured 2K19 clip space is **Y-down**, not Y-up:

- the ring mat plane is `y = 0`;
- the arena floor / ring base is `y ≈ +106.9 … +107` (the `[0,107,0]` ring-mat
  base bone, *below* the mat);
- the top rope/corner is `y ≈ −131` (above the mat);
- the entrance walk runs from stage `z ≈ +3196` toward the ring `z ≈ −147`, so
  forward is **−Z**.

Cross-checked against native 2K26 273 data, where `J_Root` goes `106.898 → 0`
as the performer climbs from the ramp into the ring. The source and native
anchors agree to ~0.003 units.

The default `--coordinates y-down-rh` therefore applies the proper 180° X
rotation:

```
p_gltf = ( x, -y, -z )
q_gltf = ( qx, -qy, -qz, qw )      // [x,y,z,w]
```

This maps source up `(0,-1,0)` to glTF +Y, source forward `(0,0,-1)` to +Z, the
floor to `y=-107`, and the top rope to `y=+131`. It is a rotation (determinant
+1), not a reflection, so left/right is not mirrored. The tests assert these
physical vectors, the source +90° yaw → glTF −90° yaw, and the rotation
homomorphism `convert(q·v·q⁻¹) = convert(q)·convert(v)·convert(q)⁻¹`.

`y-up-rh` (identity), `z-up-rh` (`[x,z,-y]`, for a Z-up source) and `y-up-lh`
(Z reflection, for a proven left-handed Y-up source) remain available; the
chosen conversion is recorded in the report and IR. The IR stores glTF-space
`p`/`q` so the Blender fallback importer and the `.glb` agree.

`--scale` defaults to `0.01`: the measured 2K19 clip unit is **1 cm**, so glTF
and Blender receive metres (107-unit ring base → 1.07 m; 131-unit top rope →
1.31 m; 174.6-unit foot-to-head skeleton → 1.75 m; 5,045-unit rope square →
5.045 m). The 2K19→2K26 converter keeps game units internally; `--scale 1`
retains those raw units for diagnostic comparison. The report records
`unitScale`.

Coordinate evidence used for the default:

- `animation/workflows/victory-6100-2k19/source-pose-audit/ringmat-coordinates.json`
  — ring-mat base `[0,107,0]`, mat bones at `y≈0`.
- `research/dolph-ziggler-2k19-evidence/outputs/dolph-ziggler-1-2k19/haiku-273/source273-track-metadata.json`
  — source `vector`/`J_Hips` anchors move from floor `y≈106.9` to ring `y=0`.
- `research/dolph-ziggler-2k19-evidence/outputs/dolph-ziggler-1-2k19/parallel-body/native-body-slot-decoded.json`
  — native 2K26 `J_Root` moves `106.898 → 0`, confirming the sign.
- `animation/workflows/victory-6100-2k19/camera-aim-corrected-20261026/CAMERA-FINAL-ANALYSIS.json`
  — Victory root Y is non-positive, reaching −85.7 at the corner (above the mat).

## Output

- `.glb`: glTF 2.0 with `nodes` (bone hierarchy), one **unreferenced** root-level
  `skins[]` entry, `animations` (LINEAR samplers of translation/rotation), and no
  mesh by default. Blender ≥ 3.2 creates an Armature from an unreferenced skin;
  every joint is reachable from the scene and animation channels target the joint
  nodes. This avoids dummy geometry.
  - `--placeholder-mesh` instead attaches a 3-vertex triangle and computed
    inverse bind matrices for schema-strict/older consumers.
  - `--no-skin` emits nodes + object animation only (no Armature in Blender).
- `.ir.json` (optional): schema `aurora-forge-2k19-blender-ir/v1`, per-frame
  `p`/`q` arrays, raw curves, skeleton, fps and coordinate system.
- `.report.json` (optional): every track with `status`, verified name, hash/type,
  frame count, raw/unsupported reasons, inferred hierarchy source, bones,
  animation/skin counts, source SHA-256, output SHA-256 and structural-validation
  stats. For PAC input it also records the container, selected entry, decoded
  section/track counts and original PAC SHA-256. Decoded bodies include a
  `sourceMapping` array (every source track's index/hash/name/type and its
  disposition) plus the synthesized `J_Root`/`J_anim_origin` provenance.

## PAC input

`animation/tools/decode-2k19-pac.js` implements the canonical chain:

```
HSPC PAC
  → Python extract_2k19_pac.py (HSPC directory + Yukes-BPE)
  → AuroraPac19Helper.exe (SHDC/EPK8/PACH/EPAC flatten + ZLIB/OODL)
  → decode each extracted child and select the YANM body
```

Selection scores the decoded section layout: 10 interleaved body/facial sections
(entrance) > 2 sections 62+7 (victory) > one 62-track section (child). Camera,
ring and companion children are rejected by their track counts, not by filename.
Only ZLIB/BPE-only PACs avoid Oodle; an OODL child requires
`--oodle "<WWE 2K19 folder>\oo2core_6_win64.dll"`.

The original PAC is read-only; work happens in a temporary directory and is
removed unless `--keep-work`. If Python or the helper is missing, the error names
the exact tool and path. A synthetic HSPC→SHDC→ZLIB→YANM test exercises the full
chain with no game data.

## Verification evidence

Synthetic tests:

```powershell
node --test animation/tools/export-2k19-blender.test.js animation/tools/decode-2k19-pac.test.js
```

20 tests pass (15 exporter + 5 PAC):

1. all six record layouts parse without dropping a track (terminator included);
2. semantic vs compact-placement status per layout;
3. compact 0x5300 decodes primary rotation (low/high 8-bit Euler bytes), secondary placement and tertiary auxiliary;
4. rotation quantization → expected quaternion (`8192 * π/65536`);
5. translation increments → anchor + `packed*scale`;
6. structural glTF validation, time accessors, skin, channels, report/IR;
7. coordinate known vectors plus rotation-homomorphism proof;
8. non-uniform delta times are preserved at `frame/fps`;
9. synthetic 62+7 Victory pair with verified names and synthesized root motion;
10. verified name table reproduces every ROL32-7-XOR id;
11. non-neutral source base preserved as `source_base`, not silently neutralized;
12. compact rotation/placement export translation, rotation and auxiliary extras; unknown types report id/hash/type;
13. default Y-down floor/ring conversion in glTF and IR;
14. placeholder-mesh compatibility mode;
15. PAC sniffing;
16. motion-layout classification;
17. full synthetic HSPC→SHDC→ZLIB→YANM decode through Python + helper;
18. PAC Victory selection plus semantic root motion through the exporter;
19. exporter accepts a synthetic HSPC end to end.

No game data is used in tests. `node --test animation/tools/yanm-keyframes.test.js`
remains the parser regression suite.

Repository sample acceptance (read-only, output kept in temp because it contains
game animation data). Metadata-only record:
`animation/tools/evidence/2k19-export/` (`ACCEPTANCE.json`, Blender result,
Khronos validator report, export metadata). Final local build:
`animation/workflows/victory-6100-2k19/blender-build-20261201/`.

- Input: `animation/workflows/victory-6100-2k19/source-intake-20261023/victory/6100.bin`
- Input size/SHA-256: 647,584 bytes / `77a731b53476229c0a1b9a58230647e041631bb47f7a7f430ed373e73cc5e6e6`
- Result: 2,421 samples, 71/71 tracks semantic, 0 raw, 2,420 frames at 60 fps
  (40.333 s), roots `base` only, 71 joints, 1 animation, 1 skin, default
  `y-down-rh` conversion and `unitScale: 0.01`; root Y is 0 on the mat and rises
  to 0.851 m at the corner (above the mat in glTF).
- Output `.glb`: 4,862,032 bytes, SHA-256
  `eaf1b32e4c3270619ec9cab97fe3055fc817ad414a7856740df8ea79443ae831`.
- Khronos glTF Validator 2.0: **0 errors, 0 warnings, 1 information**
  (`/skins/0` "may be unused" — the intentional Blender armature mechanism).

## Blender

Verified with an official portable **Blender 4.5.2 LTS** build downloaded to the
C: temp directory (D: was not accessed):

```powershell
blender --background --python animation/tools/verify-blender-import.py -- `
  --in <name>.glb --json-out <name>.blender.json --fps 60 --frames 2421
```

Result on the Victory 6100 export:

- `ok: true`
- one armature, `Victory_6100_Armature`, with **71 bones**
  (`base`, `J_Root`, `J_Hips`, …, `J_Eye_L`, `J_Tongue4`)
- one active action, `Victory_6100`
- **497 pose-bone F-curves** (71 × 7: translation + quaternion components)
- **1,203,237 keyframes**
- action frame range `0 … 2420` at 60 fps (2,421 frames / 40.333 s)
- no mesh object and no import error

glTF stores time in seconds, so set the Blender scene FPS to the exporter FPS
before importing (the verify script does this via `--fps`). The JSON fallback
importer sets the scene FPS itself.

The JSON fallback importer was also verified headlessly on a synthetic 11-frame
Victory IR: **71 bones, 71 tracks, 5,467 keyframes**, action `IRTest_Action`.

Scripts:

- `animation/blender_addon/README-IMPORT.md` — import steps for the `.glb` and
  the JSON fallback.
- `animation/tools/verify-blender-import.py` — the headless check used above.
- `animation/blender_addon/aurora_2k19_ir_import.py` — fallback importer that
  builds the armature/action from the IR.

The exporter's `validateGlb` runs on every export: GLB chunks, buffer/accessor
bounds, node/mesh/skin references, unique joints, inverse-bind shape, and
animation target/accessor types. The Khronos validator result above is the
independent check.

## Contracts

- **Compact records are resolved.** `0x4300`/`0x5300` decode the 4-byte primary
  as two 8-bit Euler angles (X high byte, Y low byte) and the secondary stream as
  translation; the tertiary stream is preserved as an auxiliary curve. No
  compact transform remains uninterpreted.
- **Rig:** verified bone names and parent hierarchy are always emitted. The
  default rest armature is a motion scaffold because the repository/pipeline has
  no 2K19 bind asset; `--skeleton` supplies a production bind. The established
  2K19→2K26 converter likewise writes motion into target templates rather than
  reconstructing a source bind. No bone name is guessed.
- **Timing:** source YANM stores frame indices, not fps. The default is 60 fps,
  matching the converter's target `.clips` (60.0 at `0x0C`) and the measured
  2K19 273 frame-for-frame match; `--fps` overrides and the report records
  `fpsBasis`. Source frames are never resampled or squeezed.
- **Units:** the measured 2K19 clip unit is 1 cm; the default `--scale 0.01`
  writes metres for glTF/Blender. `--scale 1` retains raw game units for
  diagnostic comparison with the 2K19→2K26 converter, which itself copies game
  units 1:1.
- **Interpolation:** glTF LINEAR quaternion interpolation is used for the
  per-frame samples; the source's tangent-pair evaluation is already baked into
  those samples.
- **Coordinates:** the 2K19 source is Y-down right-handed by the measured
  floor→ring/rope evidence; `--coordinates` can override a sample that proves a
  different basis.
- No game files, loaders, services or generated copies are touched by this tool.
