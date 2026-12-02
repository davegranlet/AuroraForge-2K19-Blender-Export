# Blender import — AuroraForge 2K19 motion export

Two paths, in order of preference:

## 1. glTF 2.0 (primary)

1. Export:
   ```powershell
   node tools/export-2k19-blender.js `
     --in  <decoded-2k19-motion.bin|event.pac> `
     --out <name>.glb `
     --fps 60 `
     --ir  <name>.ir.json `
     --report <name>.report.json
   ```
   PAC input automatically runs `extract_2k19_pac.py` and
   `AuroraPac19Helper.exe`; see `docs/TECHNICAL.md`.
2. In Blender: set **Scene Properties → Output → Frame Rate** to the exporter
   FPS (usually 60), then **File → Import → glTF 2.0 (.glb/.gltf)** and select
   `<name>.glb`. glTF stores seconds, so this makes one imported keyframe per
   source frame. (The JSON fallback sets the FPS itself.)
3. Select the imported **Armature** (named `<clip>_Armature`) and press **Space**;
   the action is named after the clip.
4. The default file contains **no mesh**. Blender ≥ 3.2 creates an Armature from
   the root-level `skins[]` entry even though no node references it; the joints
   are the bone nodes and the animation channels target them.
   - If your Blender build ignores an unused skin, re-export with
     `--placeholder-mesh`. That adds a 3-vertex triangle weighted to the root and
     computed inverse bind matrices. It has no visible silhouette and is tagged
     `extras.aurora_placeholder = true`.
5. Verify headlessly:
   ```powershell
   blender --background --python tools/verify-blender-import.py -- `
     --in <name>.glb --json-out <name>.blender.json --fps 60 --frames <durationFrames+1>
   ```

Expected: one armature, one action, non-zero keyframes, one key per source
frame at the chosen scene FPS, and no errors. If Blender reports animated
objects but **no armature**, use path 2.

## 2. JSON IR fallback (armature built by script)

Use when a Blender build/setting ignores a skin without a real character mesh,
or when you need the raw/unsupported tracks as custom properties.

```powershell
blender --background --python blender/aurora_2k19_ir_import.py -- `
  --ir <name>.ir.json --out <name>.blend
```

The importer builds an armature named `Aurora_2K19_Motion`, an action with
quaternion/location keys at frames `1 .. duration+1`, and stores every raw
track on the armature as `aurora_raw_<n>` / `aurora_hash_<n>`.

## Skeleton names

Without `--skeleton`, names come from the verified 2K19 32-bit track-id table
(`h = ROL32(h, 7) XOR byte`, exact case):

- `base` (source track 0)
- `J_Hips`, `J_Spine1`, `J_Spine2`, `J_Chest`, `J_Neck`, `J_Head`
- `J_Clavicle_L/R`, `J_Shoulder_L/R`, `J_Elbow_L/R`, `J_Wrist_L/R`
- finger chains `J_MiddleF0_L` … `J_PinkyF3_R`, `J_ThumbF1_L` … `J_ThumbF3_R`
- `J_Leg_L/R`, `J_Knee_L/R`, `J_Foot_L/R`, `J_Toe_L/R`
- `vector` (source track 61)
- synthesized `J_Root` and `J_anim_origin`
- facial `J_Eye_L`, `J_Eye_R`, `J_Jaw`, `J_Tongue1` … `J_Tongue4`

Unresolved ids become `bone_<hash32>` / `bone_track_<nnn>`; unresolved facial
ids become `facial_<hash32>`. No name is guessed.

Parent relationships default to a documented inferred humanoid ordering because
the repository has no 2K19 skeleton hierarchy/rest-pose asset. Rest translations
are therefore zero in the default rig. Supply a skeleton JSON for a production
rig:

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

`rotation` is `[x, y, z, w]`; `hash32` is the YANM track id (8 hex digits);
`index` is the source track index. Unknown tracks that do not map are reported
and given a synthetic bone rather than dropped.

## Coordinate systems

The exporter's default is `y-down-rh`: the measured 2K19 clip space has the ring
mat at `y=0`, the arena floor/ring base at `y≈+107` (so +Y points down) and the
top rope at `y≈−131`. The exporter applies a 180° X rotation:

```
p_gltf = (x, -y, -z)
q_gltf = (qx, -qy, -qz, qw)
```

Blender's glTF importer then converts Y-up to Blender's Z-up automatically;
the JSON IR already stores glTF-space values and the JSON importer performs the
same Y-up→Z-up conversion explicitly (`(x,y,z) → (x,-z,y)`).

`--coordinates z-up-rh` and `y-up-lh` are available only when a skeleton/sample
proves a different source basis; the report records the chosen conversion.
`--scale` defaults to `0.01`: the measured 2K19 clip unit is 1 cm, so glTF and
Blender receive metres (107-unit ring base → 1.07 m; 174.6-unit foot-to-head
skeleton → 1.75 m). Pass `--scale 1` to retain raw game units.

## Verified run

Blender 4.5.2 LTS was downloaded as the official portable build to the C: temp
directory (D: was not accessed) and the Victory 6100 export imported successfully:

- one armature, 71 bones, action `Victory_6100`
- 497 pose-bone F-curves, 1,203,237 keyframes
- frame range 0–2420 at 60 fps
- no mesh and no import error (the unreferenced skin produced the armature)

The JSON fallback was also verified on a synthetic 11-frame Victory IR:
71 bones, 71 tracks, 5,467 keyframes, action `IRTest_Action`.

Re-run the check with:

```powershell
blender --background --python tools/verify-blender-import.py -- `
  --in <name>.glb --json-out <name>.blender.json --fps 60 --frames <durationFrames+1>
```
