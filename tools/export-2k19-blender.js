#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

/**
 * WWE 2K19 motion -> Blender-importable glTF 2.0 exporter.
 *
 * Input: a decoded YANM .bin (one or more YANM sections) from a 2K19 PAC/HSPC,
 * or the decoded child/entrance/victory forms the repo already understands.
 *
 * Semantics (from animation/tools/decode-2k19-entrance-source.js, the repo's
 * established source decoder):
 *   - rotation words are signed 16-bit half-Euler units: angle = word * PI/65536,
 *     composed around axes Z, Y, X;
 *   - translation words are increments: value += word * scale, anchored at the
 *     four-float [scale, ax, ay, az] quantization record, never multiplied by the
 *     frame delta;
 *   - 0x0204 / 0x2200 are rotation-only, 0x0304 is translation primary +
 *     rotation secondary, 0x2300 is rotation primary + translation secondary;
 *   - compact 0x4300 / 0x5300 records are preserved as raw curves because their
 *     transform semantics are not established by the repo.
 *
 * The exporter samples the decoded curves at the source frame rate (default 60
 * for the measured 2K19 victory corpus), writes per-frame glTF samplers, and
 * never resamples, smooths or squeezes the timeline. The measured source basis
 * is Y-down (ring mat y=0, floor y≈+107, top rope y≈-131), so the default
 * coordinate mode applies a proper 180-degree X rotation to glTF Y-up.
 *
 * Output: glTF 2.0 binary (.glb) with node hierarchy, skin, and animation
 * channels. A JSON IR is emitted on request for the Blender fallback importer.
 *
 * Usage:
 *   node animation/tools/export-2k19-blender.js --in <motion.bin|event.pac> --out <motion.glb>
 *     [--fps 60] [--clip Name] [--skeleton skeleton.json] [--report report.json]
 *     [--ir motion.ir.json] [--coordinates y-down-rh|y-up-rh|z-up-rh|y-up-lh] [--no-skin]
 *     [--placeholder-mesh] [--scale 0.01] [--python python] [--helper AuroraPac19Helper.exe]
 *     [--oodle oo2core_6_win64.dll] [--expect entrance|victory|child] [--keep-work]
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { decode: decodeYanm } = require('./yanm-keyframes');
const semantic = require('./decode-2k19-entrance-source');
const sourceNames = require('./2k19-source-names');
const { decodePacMotion, sniff } = require('./decode-2k19-pac');

const PRODUCT = 'AuroraForge 2K19 motion export';
const VERSION = '1.0.0';
const DEFAULT_FPS = 60;
const COORDINATES = new Set(['y-down-rh', 'y-up-rh', 'z-up-rh', 'y-up-lh']);

/* ------------------------------------------------------------------ */
/* Arguments                                                          */
/* ------------------------------------------------------------------ */

function usage() {
  return [
    'Usage: node animation/tools/export-2k19-blender.js --in <motion.bin|event.pac> --out <motion.glb>',
    '  [--fps 60] [--clip Name] [--skeleton skeleton.json] [--report report.json]',
    '  [--ir motion.ir.json] [--coordinates y-down-rh|y-up-rh|z-up-rh|y-up-lh] [--no-skin]',
    '  [--scale 0.01] [--placeholder-mesh] [--python python] [--helper AuroraPac19Helper.exe]',
    '  [--oodle oo2core_6_win64.dll] [--expect entrance|victory|child] [--keep-work]',
    '',
    'Input may be a decoded YANM .bin (raw YANM or YANMPack) or a 2K19 HSPC/EPK8',
    'event PAC. PAC input needs Python 3 and AuroraPac19Helper.exe; the original',
    'container is never modified.',
  ].join('\n');
}

function parseArgs(argv) {
  const args = {
    fps: DEFAULT_FPS,
    fpsBasis: '2k19-corpus-60',
    clip: null,
    skeleton: null,
    report: null,
    ir: null,
    coordinates: 'y-down-rh',
    scale: 0.01,
    skin: true,
    placeholderMesh: false,
    python: null,
    helper: null,
    oodle: null,
    keepWork: false,
    expect: null,
    input: null,
    output: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--help' || key === '-h') {
      args.help = true;
      continue;
    }
    if (key === '--no-skin') {
      args.skin = false;
      continue;
    }
    if (key === '--placeholder-mesh') {
      args.placeholderMesh = true;
      continue;
    }
    if (key === '--keep-work') {
      args.keepWork = true;
      continue;
    }
    if (!key.startsWith('--')) throw new Error(`unexpected argument ${key}`);
    if (value === undefined) throw new Error(`missing value for ${key}`);
    i += 1;
    if (key === '--in') args.input = value;
    else if (key === '--out') args.output = value;
    else if (key === '--fps') {
      args.fps = Number(value);
      args.fpsBasis = 'user';
    }
    else if (key === '--clip') args.clip = value;
    else if (key === '--skeleton') args.skeleton = value;
    else if (key === '--report') args.report = value;
    else if (key === '--ir') args.ir = value;
    else if (key === '--coordinates') args.coordinates = value;
    else if (key === '--scale') args.scale = Number(value);
    else if (key === '--python') args.python = value;
    else if (key === '--helper') args.helper = value;
    else if (key === '--oodle') args.oodle = value;
    else if (key === '--expect') args.expect = value;
    else throw new Error(`unknown option ${key}`);
  }
  if (args.help) return args;
  if (!args.input || !args.output) throw new Error(usage());
  if (!Number.isFinite(args.fps) || args.fps <= 0 || args.fps > 240) throw new Error('--fps must be 1..240');
  if (!Number.isFinite(args.scale) || args.scale <= 0) throw new Error('--scale must be a positive number');
  if (!COORDINATES.has(args.coordinates)) throw new Error(`--coordinates must be ${[...COORDINATES].join('|')}`);
  if (args.expect !== null && !['entrance', 'victory', 'child'].includes(args.expect)) {
    throw new Error('--expect must be entrance|victory|child');
  }
  if (path.extname(args.output).toLowerCase() !== '.glb') throw new Error('--out must end in .glb');
  return args;
}

/* ------------------------------------------------------------------ */
/* Vector / quaternion / matrix helpers                                */
/* ------------------------------------------------------------------ */

const IDENTITY_QUAT = [0, 0, 0, 1];

function quatMultiply(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function quatNormalize(q) {
  const length = Math.hypot(q[0], q[1], q[2], q[3]);
  return length ? q.map((v) => v / length) : [...IDENTITY_QUAT];
}

function quatConjugate(q) {
  return [-q[0], -q[1], -q[2], q[3]];
}

function coordinateConvertPoint(p, system, scale = 1) {
  let out;
  if (system === 'y-down-rh') out = [p[0], -p[1], -p[2]];
  else if (system === 'z-up-rh') out = [p[0], p[2], -p[1]];
  else if (system === 'y-up-lh') out = [p[0], p[1], -p[2]];
  else out = [p[0], p[1], p[2]];
  return scale === 1 ? out : out.map((value) => value * scale);
}

function coordinateConvertQuat(q, system) {
  // 2K19 clip space is Y-down: +Y points at the arena floor, so a proper
  // 180-degree X rotation makes glTF +Y up and +Z forward.
  if (system === 'y-down-rh') {
    return quatNormalize([q[0], -q[1], -q[2], q[3]]);
  }
  if (system === 'z-up-rh') {
    // Rotation about X by -90 degrees: (x,y,z,w) -> (x,z,-y,w), then renormalize.
    return quatNormalize([q[0], q[2], -q[1], q[3]]);
  }
  if (system === 'y-up-lh') {
    // Reflection through Z: a proper rotation in the mirrored space negates the
    // X/Y vector components (handedness flip).
    return quatNormalize([-q[0], -q[1], q[2], q[3]]);
  }
  return [...q];
}

function quatToMatrix(q) {
  const [x, y, z, w] = quatNormalize(q);
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    0, 0, 0, 1,
  ];
}

function composeTrs(translation, rotation, scale) {
  const m = quatToMatrix(rotation);
  m[0] *= scale[0]; m[1] *= scale[0]; m[2] *= scale[0];
  m[4] *= scale[1]; m[5] *= scale[1]; m[6] *= scale[1];
  m[8] *= scale[2]; m[9] *= scale[2]; m[10] *= scale[2];
  m[12] = translation[0]; m[13] = translation[1]; m[14] = translation[2];
  return m;
}

function multiplyMatrix4(a, b) {
  const out = new Array(16).fill(0);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += a[k * 4 + row] * b[column * 4 + k];
      out[column * 4 + row] = sum;
    }
  }
  return out;
}

// Gauss-Jordan 4x4 inverse (column-major input/output).
function invertMatrix4(matrix) {
  const m = matrix.slice();
  const inv = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let column = 0; column < 4; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 4; row += 1) {
      if (Math.abs(m[row * 4 + column]) > Math.abs(m[pivot * 4 + column])) pivot = row;
    }
    if (Math.abs(m[pivot * 4 + column]) < 1e-10) throw new Error('singular rest transform in skeleton');
    if (pivot !== column) {
      for (let k = 0; k < 4; k += 1) {
        [m[column * 4 + k], m[pivot * 4 + k]] = [m[pivot * 4 + k], m[column * 4 + k]];
        [inv[column * 4 + k], inv[pivot * 4 + k]] = [inv[pivot * 4 + k], inv[column * 4 + k]];
      }
    }
    const divisor = m[column * 4 + column];
    for (let k = 0; k < 4; k += 1) {
      m[column * 4 + k] /= divisor;
      inv[column * 4 + k] /= divisor;
    }
    for (let row = 0; row < 4; row += 1) {
      if (row === column) continue;
      const factor = m[row * 4 + column];
      if (factor === 0) continue;
      for (let k = 0; k < 4; k += 1) {
        m[row * 4 + k] -= factor * m[column * 4 + k];
        inv[row * 4 + k] -= factor * inv[column * 4 + k];
      }
    }
  }
  return inv;
}

/* ------------------------------------------------------------------ */
/* Input / semantic decoding                                           */
/* ------------------------------------------------------------------ */

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function readInput(inputPath, options = {}) {
  const resolved = path.resolve(inputPath);
  if (!fs.existsSync(resolved)) throw new Error(`Input not found: ${resolved}`);
  const buffer = fs.readFileSync(resolved);
  if (buffer.length < 8) throw new Error('input is too small to contain YANM data');
  const info = sniff(buffer);
  if (info.container) {
    const decoded = decodePacMotion(resolved, options);
    return {
      path: resolved,
      buffer: decoded.buffer,
      pac: {
        container: decoded.container,
        kind: decoded.kind,
        sections: decoded.sections,
        trackCounts: decoded.trackCounts,
        entryId: decoded.entryId,
        sourceSha256: decoded.sourceSha256,
        sourceBytes: decoded.sourceBytes,
        workRoot: decoded.workRoot,
      },
    };
  }
  if (info.motion) return { path: resolved, buffer };
  if (info.eventSidecar) {
    throw new Error(
      '0FOP is the event/index sidecar, not motion. Pass the decoded YANM body or the original HSPC event PAC.'
    );
  }
  if (info.intermediate) {
    throw new Error(
      `${info.type} is an intermediate container, not a final motion body. Pass the original .pac or the decoded YANM .bin.`
    );
  }
  throw new Error(
    `Unrecognized input magic "${buffer.subarray(0, 4).toString('latin1')}". Pass a decoded YANM/YANMPack .bin or a 2K19 HSPC/EPK8 event PAC.`
  );
}

function sectionTrackCount(section) {
  return section.tracks.length;
}

function tryDecoded(input) {
  const sections = decodeYanm(input.buffer);
  const counts = sections.map(sectionTrackCount);
  // The classic semantic decoders take a path. For PAC input the decoded body
  // lives in memory, so materialize it only for the duration of this call.
  let decodePath = input.path;
  let temporary = null;
  let fallbackReason = null;
  if (input.pac || !fs.existsSync(input.path)) {
    temporary = path.join(os.tmpdir(), `aurora-2k19-decoded-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    fs.writeFileSync(temporary, input.buffer);
    decodePath = temporary;
  }
  try {
    if (sections.length === 2 && counts[0] === 62 && counts[1] === 7) {
      return { kind: 'victory', decoded: semantic.decodeVictory(decodePath), sections };
    }
    if (sections.length === 10 && counts.every((count, index) => count === (index % 2 === 0 ? 62 : 7))) {
      return { kind: 'entrance', decoded: semantic.decodeEntrance(decodePath), sections };
    }
    if (sections.length === 1 && counts[0] === 62) {
      return { kind: 'child', decoded: semantic.decodeChildSection(input.buffer), sections };
    }
  } catch (error) {
    // The classic decoder refuses compact/unknown records. Fall through to the
    // generic per-track export, which preserves those tracks as raw curves and
    // reports them instead of dropping the whole clip.
    fallbackReason = error.message;
  } finally {
    if (temporary) fs.rmSync(temporary, { force: true });
  }
  return { kind: 'generic', sections, fallbackReason };
}

function hashHex(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString(16).padStart(16, '0');
  if (typeof value === 'number' && Number.isFinite(value)) return (value >>> 0).toString(16).padStart(8, '0');
  const text = String(value).replace(/^0x/i, '').toLowerCase();
  return text.padStart(text.length <= 8 ? 8 : 16, '0');
}

function semanticTrack(index, track, duration, hash32, type = null) {
  const result = {
    index,
    hash32: hash32 ? hashHex(hash32) : null,
    type: type === null ? null : `0x${(type >>> 0).toString(16).padStart(4, '0')}`,
    status: 'raw',
    p: null,
    q: null,
    auxiliary: null,
    raw: null,
    warnings: [],
  };
  if (track && track.supported && track.timelineMatches) {
    try {
      const compact = track.type === 0x4300 || track.type === 0x5300;
      const rotation = compact ? null : track.type === 0x0304 ? track.secondary : track.primary;
      const translation = compact
        ? track.secondary
        : track.type === 0x0304
          ? track.primary
          : track.type === 0x2300
            ? track.secondary
            : null;
      if (compact && track.primary) {
        const q = compactRotationFrames(track.primary, duration, track.tertiary);
        // The compact decoder returns [w,x,y,z]; glTF stores [x,y,z,w].
        result.q = q.map((quaternion) => [quaternion[1], quaternion[2], quaternion[3], quaternion[0]]);
        if (track.tertiary && track.tertiary.keys.some((key) => (key.packed[0] & 0xffff) !== 0)) {
          result.warnings.push('tertiary decoded provisionally as a Z angle (structural hypothesis; no .0fop/native validation)');
        }
      } else if (rotation && rotation.keys.length) {
        // The repo decoder returns [w, x, y, z]; glTF stores [x, y, z, w].
        result.q = semantic.rotationFrames(rotation, duration).map((q) => [q[1], q[2], q[3], q[0]]);
      }
      if (translation && track.quantizationCandidates) {
        result.p = semantic.positionFrames(translation, track.quantizationCandidates, duration);
      }
      if (compact) {
        // 2K19 compact records are ring/rope object placement: the 3-channel
        // secondary stream is the position; primary/tertiary are auxiliary
        // scalar curves (the source YANM placement channel has no rotation
        // counterpart; .0fop carries the constant object angle). Preserve both
        // scalar streams verbatim rather than dropping them.
        result.auxiliary = {
          primary: track.primary ? summarizeTimeline(track.primary) : null,
          tertiary: track.tertiary ? summarizeTimeline(track.tertiary) : null,
        };
      }
      result.status = result.q || result.p ? 'semantic' : 'raw';
    } catch (error) {
      result.status = 'raw';
      result.q = null;
      result.p = null;
      result.warnings.push(error.message);
    }
  }
  if (result.status === 'raw') {
    if (track && !track.supported) {
      result.warnings.push(
        `unsupported record type ${result.type}; key layout is unknown, so only the id/hash/type is reportable`
      );
    }
    result.raw = {
      primary: track?.primary ? summarizeTimeline(track.primary) : null,
      secondary: track?.secondary ? summarizeTimeline(track.secondary) : null,
      tertiary: track?.tertiary ? summarizeTimeline(track.tertiary) : null,
      quantizationCandidates: track?.quantizationCandidates ?? null,
      channelHeader: track?.channelHeader ?? null,
      headerHex: track?.headerHex ?? null,
    };
  }
  return result;
}

function summarizeTimeline(timeline) {
  return {
    stride: timeline.stride,
    totalFrames: timeline.totalFrames,
    keys: timeline.keys.map((key) => ({
      frame: key.frame,
      delta: key.delta,
      deltaFlags: key.deltaFlags,
      packed: key.packed.slice(),
    })),
  };
}

// 2K19 compact records pack two 8-bit Euler angles into the int16 that the
// structural parser exposes as packed[0]. Byte 0 is the X angle, byte 1 the Y
// angle, 256 steps per turn. The low byte matches the .0fop placement angle
// exactly; the high byte is proven by the (128,32) -> -135 degree sample.
const COMPACT_STEP = (Math.PI * 2) / 256;

function axisQuaternion(axis, angle) {
  const half = angle / 2;
  const q = [Math.cos(half), 0, 0, 0];
  q[axis + 1] = Math.sin(half);
  return q;
}

function compactAngles(packedValue) {
  const value = packedValue & 0xffff;
  return {
    x: ((value >>> 8) & 0xff) * COMPACT_STEP,
    y: (value & 0xff) * COMPACT_STEP,
  };
}

function sampleAngles(timeline, frame) {
  const keys = timeline.keys;
  if (!keys.length) return 0;
  let index = 0;
  while (index + 1 < keys.length && keys[index + 1].frame <= frame) index += 1;
  const a = keys[index];
  const b = keys[Math.min(index + 1, keys.length - 1)];
  const ta = (a.packed[0] & 0xffff) & 0xff;
  const tb = (b.packed[0] & 0xffff) & 0xff;
  const t = a.frame === b.frame ? 0 : Math.max(0, Math.min(1, (frame - a.frame) / (b.frame - a.frame)));
  return (ta * (1 - t) + tb * t) * COMPACT_STEP;
}

function compactRotationFrames(timeline, duration, tertiary) {
  const keys = timeline.keys.map((key) => {
    const angles = compactAngles(key.packed[0]);
    return { ...key, q: semantic.multiply(axisQuaternion(1, angles.y), axisQuaternion(0, angles.x)) };
  });
  for (let index = 1; index < keys.length; index += 1) {
    keys[index].q = compactAlign(keys[index].q, keys[index - 1].q);
  }
  const out = [];
  let index = 0;
  for (let frame = 0; frame <= duration; frame += 1) {
    while (index + 1 < keys.length && keys[index + 1].frame <= frame) index += 1;
    const a = keys[index];
    const b = keys[Math.min(index + 1, keys.length - 1)];
    const t = a.frame === b.frame ? 0 : Math.max(0, Math.min(1, (frame - a.frame) / (b.frame - a.frame)));
    let q = semantic.slerp(a.q, b.q, t);
    if (tertiary) {
      const z = sampleAngles(tertiary, frame);
      if (z !== 0) q = semantic.multiply(axisQuaternion(2, z), q);
    }
    if (out.length) q = compactAlign(q, out[out.length - 1]);
    out.push(q);
  }
  return out;
}

function compactAlign(q, reference) {
  let dot = 0;
  for (let index = 0; index < 4; index += 1) dot += q[index] * reference[index];
  return dot < 0 ? q.map((value) => -value) : q;
}

function genericSectionToClip(section, index, fps) {
  const duration = section.tracks.reduce((max, track) => Math.max(max, track.frameCount ?? 0), 0);
  const tracks = section.tracks.map((track, trackIndex) => {
    const result = semanticTrack(trackIndex, track, duration, track.hash, track.type);
    const compact = track.type === 0x4300 || track.type === 0x5300;
    result.name =
      (compact ? null : sourceNames.nameForBodyHash(track.hash)) ||
      (section.tracks.length === 62 ? sourceNames.bodyTrackByIndex(trackIndex)?.name : null) ||
      (compact ? `compact_${result.hash32 || String(trackIndex).padStart(3, '0')}` : sourceNames.syntheticName(track.hash, trackIndex));
    return result;
  });
  return {
    name: `section_${index}`,
    durationFrames: duration,
    frameCount: duration + 1,
    fps,
    tracks,
  };
}

function decodedBodyName(decoded, index) {
  if (index === 62) return 'J_Root';
  if (index === 63) return 'J_anim_origin';
  if (index === 0) return 'base';
  if (index === 1) return 'J_Hips';
  const source = decoded.sourceTracks?.[index];
  if (source) {
    const verified = sourceNames.nameForBodyHash(source.hash32);
    if (verified) return verified;
  }
  const byIndex = sourceNames.bodyTrackByIndex(index);
  if (byIndex) return byIndex.name;
  return source ? sourceNames.syntheticName(source.hash32, index) : sourceNames.syntheticName(null, index);
}

function isNeutralCurve(track) {
  if (!track) return true;
  const quaternions = track.q || [];
  const positions = track.p || [];
  const identity = quaternions.every(
    (q) => Math.abs(q[0]) < 1e-7 && Math.abs(q[1]) < 1e-7 && Math.abs(q[2]) < 1e-7 && Math.abs(Math.abs(q[3]) - 1) < 1e-7
  );
  const origin = positions.every(
    (point) => Math.abs(point[0]) < 1e-7 && Math.abs(point[1]) < 1e-7 && Math.abs(point[2]) < 1e-7
  );
  return identity && origin;
}

function decodedClip(decoded, name, fps, kind, sections = {}) {
  const duration = decoded.durationFrames;
  const bodyTracks = sections.body?.tracks || [];
  const facialTracks = sections.facial?.tracks || [];
  const tracks = (decoded.body || []).map((track, index) => {
    const source = decoded.sourceTracks?.[index];
    const sourceType = bodyTracks[index]?.type;
    const result = {
      index,
      hash32: source ? hashHex(source.hash32) : null,
      type: Number.isInteger(sourceType) ? `0x${sourceType.toString(16).padStart(4, '0')}` : null,
      sourceIndex: source ? source.index : null,
      name: decodedBodyName(decoded, index),
      status: 'semantic',
      p: track.p,
      q: track.q.map((q) => [q[1], q[2], q[3], q[0]]),
      raw: null,
      warnings: [],
      provenance: track.provenance || null,
    };
    return result;
  });

  // Source track 0 is the scene base; buildTargetBody deliberately neutralizes
  // it in slot 0. If the source base actually carries motion, preserve it as a
  // separate source_base bone rather than silently dropping its curve.
  let preservedSourceBase = false;
  if (bodyTracks[0] && decoded.sourceTracks?.[0]) {
    const base = semanticTrack(0, bodyTracks[0], duration, bodyTracks[0].hash, bodyTracks[0].type);
    if (base.status !== 'semantic' || !isNeutralCurve(base)) {
      base.index = tracks.length;
      base.name = 'source_base';
      base.sourceIndex = 0;
      base.warnings.push('source base motion preserved separately; target base is the neutral scene root');
      tracks.push(base);
      preservedSourceBase = true;
    }
  }

  for (const facial of decoded.facial || []) {
    const sourceType = facialTracks[facial.index]?.type;
    tracks.push({
      index: tracks.length,
      hash32: hashHex(facial.hash32),
      type: Number.isInteger(sourceType) ? `0x${sourceType.toString(16).padStart(4, '0')}` : 'facial',
      name:
        sourceNames.nameForFacialHash(facial.hash32) ||
        `facial_${hashHex(facial.hash32)}`,
      status: 'semantic',
      p: facial.p,
      q: facial.q.map((q) => [q[1], q[2], q[3], q[0]]),
      raw: null,
      warnings: [],
    });
  }

  const sourceMapping = (decoded.sourceTracks || []).map((source, index) => ({
    index,
    hash32: hashHex(source.hash32),
    name:
      sourceNames.nameForBodyHash(source.hash32) ||
      sourceNames.bodyTrackByIndex(index)?.name ||
      sourceNames.syntheticName(source.hash32, index),
    type: Number.isInteger(bodyTracks[index]?.type)
      ? `0x${bodyTracks[index].type.toString(16).padStart(4, '0')}`
      : null,
    frames: source.q?.length ?? 0,
    disposition:
      index === 0
        ? preservedSourceBase
          ? 'preserved-as-source_base'
          : 'neutralized-scene-root (measured source curve is identity)'
        : index === 1
          ? 'folded-into-J_Root-and-J_Hips'
          : 'passed-through',
  }));

  return {
    name,
    kind,
    durationFrames: duration,
    frameCount: duration + 1,
    fps,
    tracks,
    sourceMapping,
    synthesized: [
      { name: 'J_Root', targetSlot: 62, source: 'hips.x/z and vector.y, vector rotation' },
      { name: 'J_anim_origin', targetSlot: 63, source: 'inverse vector transform of J_Root' },
    ],
  };
}

function buildClips(input, args) {
  const result = tryDecoded(input);
  if (result.kind === 'victory') {
    return [decodedClip(
      result.decoded,
      args.clip || path.basename(input.path, path.extname(input.path)),
      args.fps,
      'victory',
      { body: result.sections[0], facial: result.sections[1] }
    )];
  }
  if (result.kind === 'child') {
    return [decodedClip(
      result.decoded,
      args.clip || path.basename(input.path, path.extname(input.path)),
      args.fps,
      'child',
      { body: result.sections[0] }
    )];
  }
  if (result.kind === 'entrance') {
    return result.decoded.phases.map((phase, phaseIndex) =>
      decodedClip(
        { ...phase, sourceTracks: phase.sourceTracks || [], body: phase.body, facial: phase.facial },
        `${args.clip || path.basename(input.path, path.extname(input.path))}_phase${phase.phase}`,
        args.fps,
        'entrance',
        { body: result.sections[phaseIndex * 2], facial: result.sections[phaseIndex * 2 + 1] }
      )
    );
  }
  return result.sections.map((section, index) => ({
    ...genericSectionToClip(section, index, args.fps),
    decodeFallback: result.fallbackReason || null,
  }));
}

/* ------------------------------------------------------------------ */
/* Skeleton                                                           */
/* ------------------------------------------------------------------ */

function normalizeRotation(value) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)) {
    throw new Error('skeleton rotation must be four finite numbers [x, y, z, w]');
  }
  return quatNormalize(value);
}

function normalizeSkeleton(file) {
  const json = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  const bones = Array.isArray(json.bones) ? json.bones : null;
  if (!bones) throw new Error('skeleton must contain a bones array');
  const names = new Set();
  const normalized = bones.map((bone, index) => {
    if (!bone || typeof bone.name !== 'string' || !bone.name) throw new Error(`skeleton bone ${index} has no name`);
    if (names.has(bone.name)) throw new Error(`duplicate skeleton bone ${bone.name}`);
    names.add(bone.name);
    const translation = bone.translation || [0, 0, 0];
    const scale = bone.scale || [1, 1, 1];
    if (!Array.isArray(translation) || translation.length !== 3 || !translation.every(Number.isFinite)) {
      throw new Error(`skeleton bone ${bone.name} translation must be three finite numbers`);
    }
    if (!Array.isArray(scale) || scale.length !== 3 || !scale.every(Number.isFinite)) {
      throw new Error(`skeleton bone ${bone.name} scale must be three finite numbers`);
    }
    return {
      name: bone.name,
      hash32: bone.hash32 === undefined ? null : hashHex(bone.hash32),
      index: Number.isInteger(bone.index) ? bone.index : null,
      parent: bone.parent || null,
      translation,
      rotation: normalizeRotation(bone.rotation || IDENTITY_QUAT),
      scale,
    };
  });
  for (const bone of normalized) {
    if (bone.parent && !names.has(bone.parent)) throw new Error(`skeleton bone ${bone.name} has missing parent ${bone.parent}`);
  }
  return { bones: normalized, trackMap: json.trackMap || {}, coordinateSystem: json.coordinateSystem || null };
}

function mapTrackToBone(track, skeleton, fallbackIndex) {
  if (!skeleton) return null;
  const map = skeleton.trackMap || {};
  const keys = Object.keys(map);
  if (track.hash32) {
    const match = keys.find((key) => hashHex(key) === track.hash32);
    if (match) return skeleton.bones.find((bone) => bone.name === map[match]) || null;
  }
  const byHash = skeleton.bones.find((bone) => bone.hash32 && track.hash32 && bone.hash32 === track.hash32);
  if (byHash) return byHash;
  const byIndex = skeleton.bones.find((bone) => bone.index === fallbackIndex);
  if (byIndex) return byIndex;
  const byOrder = skeleton.bones[fallbackIndex];
  return byOrder || null;
}

function defaultRig(clip) {
  const names = new Set(clip.tracks.map((track) => track.name));
  const fallbackRoot = names.has('J_Root')
    ? 'J_Root'
    : names.has('base')
      ? 'base'
      : 'Aurora_2K19_Root';
  const bones = [];
  const byName = new Map();
  const add = (name, track = null) => {
    if (byName.has(name)) {
      if (track) byName.get(name).track = track;
      return byName.get(name);
    }
    const known = Object.prototype.hasOwnProperty.call(sourceNames.PARENTS, name);
    let parent = known ? sourceNames.inferredParent(name) : fallbackRoot;
    if (!known && name === fallbackRoot) parent = null;
    if (parent === name) parent = null;
    if (parent && !byName.has(parent)) add(parent);
    const bone = {
      name,
      parent,
      translation: [0, 0, 0],
      rotation: [...IDENTITY_QUAT],
      scale: [1, 1, 1],
      track,
      hierarchy: parent === null ? 'root' : 'inferred-humanoid',
    };
    bones.push(bone);
    byName.set(name, bone);
    return bone;
  };
  add(fallbackRoot);
  for (const track of clip.tracks) add(track.name, track);
  return { bones, hierarchySource: sourceNames.hierarchySource };
}

function buildRig(clip, skeleton) {
  const rig = skeleton ? { bones: skeleton.bones.map((bone) => ({ ...bone })) } : defaultRig(clip);
  const byName = new Map(rig.bones.map((bone) => [bone.name, bone]));
  const trackBones = [];
  for (let index = 0; index < clip.tracks.length; index += 1) {
    const track = clip.tracks[index];
    let bone = mapTrackToBone(track, skeleton, index);
    if (!bone) bone = byName.get(track.name);
    if (!bone) {
      bone = { name: track.name, parent: rig.bones.length ? rig.bones[0].name : null, translation: [0, 0, 0], rotation: [...IDENTITY_QUAT], scale: [1, 1, 1] };
      rig.bones.push(bone);
      byName.set(bone.name, bone);
    }
    trackBones.push(bone);
  }
  // Ensure every track has a unique bone name; if the map collided, keep the
  // first and report the collision rather than silently overwriting animation.
  const seen = new Map();
  for (let index = 0; index < trackBones.length; index += 1) {
    const bone = trackBones[index];
    if (seen.has(bone.name)) {
      const unique = `${bone.name}_${index}`;
      const clone = { ...bone, name: unique };
      rig.bones.push(clone);
      byName.set(unique, clone);
      trackBones[index] = clone;
      clip.tracks[index].warnings.push(`bone name ${bone.name} was already used; renamed ${unique}`);
    } else {
      seen.set(bone.name, index);
    }
  }
  return { rig, trackBones };
}

/* ------------------------------------------------------------------ */
/* glTF 2.0                                                           */
/* ------------------------------------------------------------------ */

class GltfBuilder {
  constructor() {
    this.json = {
      asset: { version: '2.0', generator: `${PRODUCT} ${VERSION}` },
      scene: 0,
      scenes: [{ nodes: [] }],
      nodes: [],
      animations: [],
      accessors: [],
      bufferViews: [],
      buffers: [],
    };
    this.chunks = [];
    this.byteLength = 0;
  }

  addBufferView(buffer, target) {
    const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    const offset = this.byteLength;
    const padding = (4 - (offset % 4)) % 4;
    if (padding) {
      this.chunks.push(Buffer.alloc(padding));
      this.byteLength += padding;
    }
    const view = { buffer: 0, byteOffset: this.byteLength, byteLength: data.length };
    if (target) view.target = target;
    this.json.bufferViews.push(view);
    this.chunks.push(data);
    this.byteLength += data.length;
    return this.json.bufferViews.length - 1;
  }

  addAccessor(values, componentType, type, extra = {}) {
    const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    if (!components) throw new Error(`bad accessor type ${type}`);
    let buffer;
    if (componentType === 5126) {
      buffer = Buffer.alloc(values.length * 4);
      values.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
    } else if (componentType === 5121) {
      buffer = Buffer.from(values);
    } else if (componentType === 5123) {
      buffer = Buffer.alloc(values.length * 2);
      values.forEach((value, index) => buffer.writeUInt16LE(value, index * 2));
    } else {
      throw new Error(`unsupported accessor component ${componentType}`);
    }
    const view = this.addBufferView(buffer, extra.target);
    const accessor = { bufferView: view, componentType, count: values.length / components, type };
    if (extra.min) accessor.min = extra.min;
    if (extra.max) accessor.max = extra.max;
    this.json.accessors.push(accessor);
    return this.json.accessors.length - 1;
  }

  addNode(node) {
    this.json.nodes.push(node);
    return this.json.nodes.length - 1;
  }

  toGlb() {
    this.json.buffers = [{ byteLength: this.byteLength }];
    let jsonText = JSON.stringify(this.json);
    const jsonBuffer = Buffer.from(jsonText, 'utf8');
    const jsonPadding = (4 - (jsonBuffer.length % 4)) % 4;
    const jsonChunk = Buffer.concat([jsonBuffer, Buffer.alloc(jsonPadding, 0x20)]);
    const binPadding = (4 - (this.byteLength % 4)) % 4;
    const binChunk = Buffer.concat([...this.chunks, Buffer.alloc(binPadding)]);
    const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
    const out = Buffer.alloc(total);
    out.writeUInt32LE(0x46546c67, 0); // glTF
    out.writeUInt32LE(2, 4);
    out.writeUInt32LE(total, 8);
    out.writeUInt32LE(jsonChunk.length, 12);
    out.writeUInt32LE(0x4e4f534a, 16); // JSON
    jsonChunk.copy(out, 20);
    let offset = 20 + jsonChunk.length;
    out.writeUInt32LE(binChunk.length, offset);
    out.writeUInt32LE(0x004e4942, offset + 4); // BIN
    binChunk.copy(out, offset + 8);
    return out;
  }
}

function timesForClip(clip) {
  const times = [];
  for (let frame = 0; frame <= clip.durationFrames; frame += 1) times.push(frame / clip.fps);
  return times;
}

function buildGltf(clip, args, skeleton) {
  const { rig, trackBones } = buildRig(clip, skeleton);
  const builder = new GltfBuilder();
  const times = timesForClip(clip);
  const timeAccessor = builder.addAccessor(times, 5126, 'SCALAR', {
    min: [times[0] ?? 0],
    max: [times[times.length - 1] ?? 0],
  });

  // Blender creates an Armature from any root-level skins[] entry. An explicit
  // non-joint Armature node above the joints makes the armature root
  // deterministic (Blender otherwise uses the joints' deepest common ancestor)
  // and keeps every joint reachable from the scene, not an orphan collection.
  let armatureNode = null;
  if (args.skin) {
    armatureNode = builder.addNode({
      name: `${clip.name}_Armature`,
      translation: [0, 0, 0],
      rotation: [...IDENTITY_QUAT],
      scale: [1, 1, 1],
    });
  }

  // Nodes in skeleton order, then any synthetic bones.
  const nodeByBone = new Map();
  for (const bone of rig.bones) {
    const translation = coordinateConvertPoint(bone.translation, args.coordinates, args.scale);
    const rotation = coordinateConvertQuat(bone.rotation, args.coordinates);
    const node = {
      name: bone.name,
      translation,
      rotation,
      scale: bone.scale,
    };
    nodeByBone.set(bone.name, builder.addNode(node));
  }
  for (const bone of rig.bones) {
    if (!bone.parent) continue;
    const parent = rig.bones.find((candidate) => candidate.name === bone.parent);
    if (!parent) continue;
    const parentNode = builder.json.nodes[nodeByBone.get(parent.name)];
    if (!parentNode.children) parentNode.children = [];
    parentNode.children.push(nodeByBone.get(bone.name));
  }
  const roots = rig.bones.filter((bone) => !bone.parent).map((bone) => nodeByBone.get(bone.name));
  if (armatureNode !== null) {
    builder.json.nodes[armatureNode].children = roots.length ? roots : [nodeByBone.get(rig.bones[0].name)];
    builder.json.scenes[0].nodes = [armatureNode];
  } else {
    builder.json.scenes[0].nodes = roots.length ? roots : [0];
  }

  // Animation channels: one sampler per track path.
  const samplers = [];
  const channels = [];
  const trackReport = [];
  for (let index = 0; index < clip.tracks.length; index += 1) {
    const track = clip.tracks[index];
    const bone = trackBones[index];
    const nodeIndex = nodeByBone.get(bone.name);
    const node = builder.json.nodes[nodeIndex];
    const record = {
      index: track.index,
      name: track.name,
      hash32: track.hash32,
      type: track.type,
      status: track.status,
      warnings: track.warnings.slice(),
      frames: track.q?.length ?? track.p?.length ?? 0,
    };
    if (track.status !== 'semantic' || (!track.q && !track.p)) {
      node.extras = { ...(node.extras || {}), aurora: { hash32: track.hash32, type: track.type, status: track.status, raw: track.raw, auxiliary: track.auxiliary || null } };
      if (track.raw) record.raw = track.raw;
      if (track.auxiliary) record.auxiliary = track.auxiliary;
      trackReport.push(record);
      continue;
    }
    if (track.p && track.p.length === clip.durationFrames + 1) {
      const values = [];
      for (const point of track.p) {
        const converted = coordinateConvertPoint(point, args.coordinates, args.scale);
        values.push(converted[0], converted[1], converted[2]);
      }
      const accessor = builder.addAccessor(values, 5126, 'VEC3');
      const sampler = { input: timeAccessor, output: accessor, interpolation: 'LINEAR' };
      samplers.push(sampler);
      channels.push({ sampler: samplers.length - 1, target: { node: nodeIndex, path: 'translation' } });
      record.translation = true;
    }
    if (track.q && track.q.length === clip.durationFrames + 1) {
      const values = [];
      for (const quaternion of track.q) {
        const converted = coordinateConvertQuat(quaternion, args.coordinates);
        values.push(converted[0], converted[1], converted[2], converted[3]);
      }
      const accessor = builder.addAccessor(values, 5126, 'VEC4');
      const sampler = { input: timeAccessor, output: accessor, interpolation: 'LINEAR' };
      samplers.push(sampler);
      channels.push({ sampler: samplers.length - 1, target: { node: nodeIndex, path: 'rotation' } });
      record.rotation = true;
    }
    if (track.auxiliary) {
      node.extras = { ...(node.extras || {}), aurora: { hash32: track.hash32, type: track.type, auxiliary: track.auxiliary } };
      record.auxiliary = track.auxiliary;
    }
    trackReport.push(record);
  }
  if (channels.length) {
    builder.json.animations.push({
      name: clip.name,
      samplers,
      channels,
      extras: {
        aurora: {
          source: { file: path.basename(args.input), sha256: null },
          fps: clip.fps,
          fpsBasis: args.fpsBasis || 'user',
          durationFrames: clip.durationFrames,
          coordinateSystem: args.coordinates,
          unitScale: args.scale,
        },
      },
    });
  }

  // Blender builds an Armature from every root-level skins[] entry, even when no
  // node references the skin (Blender >= 3.2). The default is therefore an
  // unreferenced skin with no mesh and no inverse bind matrices: the node TRS is
  // the bind pose, Blender uses it for the armature rest pose, and no dummy
  // geometry is needed. --placeholder-mesh restores the schema-strict variant
  // (tiny triangle weighted to the root joint, with computed IBMs) for consumers
  // that require skin.mesh or Blender < 3.2.
  if (args.skin) {
    const joints = rig.bones.map((bone) => nodeByBone.get(bone.name));
    const skin = { name: `${clip.name}_skeleton`, joints };
    if (armatureNode !== null) skin.skeleton = armatureNode;

    if (args.placeholderMesh) {
      const globalMatrices = new Map();
      for (const bone of rig.bones) {
        const local = composeTrs(
          coordinateConvertPoint(bone.translation, args.coordinates, args.scale),
          coordinateConvertQuat(bone.rotation, args.coordinates),
          bone.scale
        );
        const parentMatrix = bone.parent ? globalMatrices.get(bone.parent) : null;
        globalMatrices.set(bone.name, parentMatrix ? multiplyMatrix4(parentMatrix, local) : local);
      }
      const inverseBind = [];
      for (const bone of rig.bones) inverseBind.push(...invertMatrix4(globalMatrices.get(bone.name)));
      skin.inverseBindMatrices = builder.addAccessor(inverseBind, 5126, 'MAT4');
      const positions = [0, 0, 0, 0.001, 0, 0, 0, 0.001, 0];
      const positionAccessor = builder.addAccessor(positions, 5126, 'VEC3', {
        min: [0, 0, 0],
        max: [0.001, 0.001, 0],
      });
      const jointValues = [];
      const weightValues = [];
      for (let vertex = 0; vertex < 3; vertex += 1) {
        jointValues.push(0, 0, 0, 0);
        weightValues.push(1, 0, 0, 0);
      }
      const jointsAccessor = builder.addAccessor(jointValues, 5121, 'VEC4');
      const weightsAccessor = builder.addAccessor(weightValues, 5126, 'VEC4');
      builder.json.meshes = [{
        name: `${clip.name}_placeholder`,
        primitives: [{ attributes: { POSITION: positionAccessor, JOINTS_0: jointsAccessor, WEIGHTS_0: weightsAccessor }, mode: 4 }],
        extras: { aurora_placeholder: true },
      }];
      const meshNode = builder.addNode({ name: `${clip.name}_placeholder`, mesh: 0, skin: 0 });
      builder.json.scenes[0].nodes.push(meshNode);
    }
    builder.json.skins = [skin];
  }

  const glb = builder.toGlb();
  return {
    glb,
    json: builder.json,
    rig: rig.bones.map((bone) => ({
      name: bone.name,
      parent: bone.parent,
      translation: coordinateConvertPoint(bone.translation, args.coordinates, args.scale),
      rotation: coordinateConvertQuat(bone.rotation, args.coordinates),
      scale: bone.scale,
    })),
    report: {
      clip: clip.name,
      kind: clip.kind || 'generic',
      fps: clip.fps,
      fpsBasis: args.fpsBasis || 'user',
      durationFrames: clip.durationFrames,
      durationSeconds: clip.durationFrames / clip.fps,
      coordinateSystem: args.coordinates,
      unitScale: args.scale,
      tracks: trackReport,
      trackCount: clip.tracks.length,
      semanticTracks: clip.tracks.filter((track) => track.status === 'semantic').length,
      rawTracks: clip.tracks.filter((track) => track.status !== 'semantic').length,
      sourceMapping: clip.sourceMapping || null,
      synthesized: clip.synthesized || null,
      decodeFallback: clip.decodeFallback || null,
      bones: rig.bones.map((bone) => bone.name),
      boneCount: rig.bones.length,
      rootBones: rig.bones.filter((bone) => !bone.parent).map((bone) => bone.name),
      hierarchySource: skeleton ? 'supplied-skeleton' : (rig.hierarchySource || sourceNames.hierarchySource),
      nameSource: 'verified-2k19-rol32-7-xor',
      animations: builder.json.animations.length,
      skins: builder.json.skins?.length || 0,
      skinMode: args.skin ? (args.placeholderMesh ? 'placeholder-mesh' : 'unreferenced-skin') : 'nodes-only',
      meshes: builder.json.meshes?.length || 0,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Validation                                                         */
/* ------------------------------------------------------------------ */

function validateGlb(buffer) {
  const errors = [];
  if (!Buffer.isBuffer(buffer) || buffer.length < 20) return { ok: false, errors: ['GLB shorter than header'] };
  if (buffer.readUInt32LE(0) !== 0x46546c67) errors.push('bad GLB magic');
  if (buffer.readUInt32LE(4) !== 2) errors.push('GLB version is not 2');
  if (buffer.readUInt32LE(8) !== buffer.length) errors.push('GLB length mismatch');
  const jsonLength = buffer.readUInt32LE(12);
  const jsonType = buffer.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a) errors.push('first chunk is not JSON');
  if (20 + jsonLength > buffer.length) errors.push('JSON chunk exceeds file');
  let json = null;
  try {
    json = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8').replace(/\0+$/, '').trimEnd());
  } catch (error) {
    errors.push(`JSON chunk parse failed: ${error.message}`);
  }
  if (json) {
    if (json.asset?.version !== '2.0') errors.push('asset.version is not 2.0');
    if (!Array.isArray(json.buffers) || !json.buffers.length) errors.push('no buffers');
    const bufferLength = json.buffers?.[0]?.byteLength ?? 0;
    for (const [index, view] of (json.bufferViews || []).entries()) {
      if ((view.byteOffset ?? 0) + view.byteLength > bufferLength) errors.push(`bufferView ${index} exceeds buffer`);
    }
    for (const [index, accessor] of (json.accessors || []).entries()) {
      const view = json.bufferViews?.[accessor.bufferView];
      if (!view) {
        errors.push(`accessor ${index} has no bufferView`);
        continue;
      }
      const componentSize = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[accessor.componentType];
      const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[accessor.type];
      if (!componentSize || !components) {
        errors.push(`accessor ${index} has an unsupported type`);
        continue;
      }
      const needed = (accessor.byteOffset || 0) + accessor.count * components * componentSize;
      if (needed > view.byteLength) errors.push(`accessor ${index} exceeds its bufferView`);
    }
    for (const [nodeIndex, node] of (json.nodes || []).entries()) {
      if (node.skin !== undefined && node.mesh === undefined) errors.push(`node ${nodeIndex} references a skin without a mesh`);
      if (node.mesh !== undefined && !json.meshes?.[node.mesh]) errors.push(`node ${nodeIndex} references a missing mesh`);
      if (node.skin !== undefined && !json.skins?.[node.skin]) errors.push(`node ${nodeIndex} references a missing skin`);
    }
    for (const [skinIndex, skin] of (json.skins || []).entries()) {
      if (!Array.isArray(skin.joints) || skin.joints.length === 0) {
        errors.push(`skin ${skinIndex} has no joints`);
        continue;
      }
      if (new Set(skin.joints).size !== skin.joints.length) errors.push(`skin ${skinIndex} has duplicate joints`);
      for (const joint of skin.joints) {
        if (!json.nodes?.[joint]) errors.push(`skin ${skinIndex} references a missing joint ${joint}`);
      }
      if (skin.skeleton !== undefined && !json.nodes?.[skin.skeleton]) {
        errors.push(`skin ${skinIndex} references a missing skeleton node`);
      }
      if (skin.inverseBindMatrices !== undefined) {
        const accessor = json.accessors?.[skin.inverseBindMatrices];
        if (!accessor) errors.push(`skin ${skinIndex} has a missing inverse-bind accessor`);
        else if (accessor.type !== 'MAT4' || accessor.componentType !== 5126) {
          errors.push(`skin ${skinIndex} inverse-bind accessor is not MAT4 float`);
        } else if (accessor.count < skin.joints.length) {
          errors.push(`skin ${skinIndex} has fewer inverse-bind matrices than joints`);
        }
      }
    }
    for (const [animationIndex, animation] of (json.animations || []).entries()) {
      for (const [channelIndex, channel] of animation.channels.entries()) {
        if (!json.nodes?.[channel.target?.node]) errors.push(`animation ${animationIndex} channel ${channelIndex} targets a missing node`);
        const sampler = animation.samplers[channel.sampler];
        if (!sampler) errors.push(`animation ${animationIndex} channel ${channelIndex} has no sampler`);
        if (sampler && !json.accessors[sampler.input]) errors.push(`animation ${animationIndex} sampler input missing`);
        if (sampler && !json.accessors[sampler.output]) errors.push(`animation ${animationIndex} sampler output missing`);
        if (channel.target?.path === 'rotation' && sampler) {
          const accessor = json.accessors?.[sampler.output];
          if (accessor && accessor.type !== 'VEC4') errors.push(`animation ${animationIndex} rotation output is not VEC4`);
        }
        if (channel.target?.path === 'translation' && sampler) {
          const accessor = json.accessors?.[sampler.output];
          if (accessor && accessor.type !== 'VEC3') errors.push(`animation ${animationIndex} translation output is not VEC3`);
        }
      }
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    stats: json
      ? {
          nodes: json.nodes?.length || 0,
          meshes: json.meshes?.length || 0,
          animations: json.animations?.length || 0,
          skins: json.skins?.length || 0,
          joints: json.skins?.[0]?.joints?.length || 0,
        }
      : null,
  };
}

/* ------------------------------------------------------------------ */
/* Main                                                               */
/* ------------------------------------------------------------------ */

function exportMotion(args) {
  const input = readInput(args.input, args);
  const skeleton = args.skeleton ? normalizeSkeleton(args.skeleton) : null;
  const coordinateSystem = skeleton?.coordinateSystem || args.coordinates;
  if (skeleton?.coordinateSystem && skeleton.coordinateSystem !== args.coordinates) {
    args = { ...args, coordinates: skeleton.coordinateSystem };
  }
  const clips = buildClips(input, args);
  if (!clips.length) throw new Error('no YANM clips were produced');
  const outputs = [];
  for (let index = 0; index < clips.length; index += 1) {
    const clip = clips[index];
    const outPath = clips.length === 1 ? args.output : args.output.replace(/\.glb$/i, `_${index + 1}.glb`);
    const built = buildGltf(clip, args, skeleton);
    const validation = validateGlb(built.glb);
    if (!validation.ok) throw new Error(`glTF validation failed: ${validation.errors.join('; ')}`);
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outPath), built.glb);
    const irPath = clips.length === 1
      ? args.ir
      : (args.ir ? args.ir.replace(/\.json$/i, `_${index + 1}.json`) : null);
    if (irPath) {
      const ir = {
        schema: 'aurora-forge-2k19-blender-ir/v1',
        product: `${PRODUCT} ${VERSION}`,
        source: {
          file: path.basename(input.path),
          kind: input.pac ? 'pac' : 'yanm',
          sha256: sha256(input.buffer),
          bytes: input.buffer.length,
          pac: input.pac || null,
        },
        fps: clip.fps,
        fpsBasis: args.fpsBasis || 'user',
        coordinateSystem: args.coordinates,
        unitScale: args.scale,
        clip: built.report,
        tracks: clip.tracks.map((track) => ({
          index: track.index,
          name: track.name,
          hash32: track.hash32,
          type: track.type,
          status: track.status,
          p: track.p ? track.p.map((point) => coordinateConvertPoint(point, args.coordinates, args.scale)) : null,
          q: track.q ? track.q.map((quaternion) => coordinateConvertQuat(quaternion, args.coordinates)) : null,
          auxiliary: track.auxiliary || null,
          raw: track.raw,
          rawSpace: track.raw ? 'source' : null,
          warnings: track.warnings,
        })),
        bones: built.rig,
        skeleton: skeleton || null,
      };
      fs.mkdirSync(path.dirname(path.resolve(irPath)), { recursive: true });
      fs.writeFileSync(path.resolve(irPath), `${JSON.stringify(ir)}\n`);
    }
    outputs.push({
      output: path.resolve(outPath),
      bytes: built.glb.length,
      sha256: sha256(built.glb),
      ir: irPath ? path.resolve(irPath) : null,
      report: {
        ...built.report,
        sourceFile: path.basename(input.path),
        sourceKind: input.pac ? 'pac' : 'yanm',
        sourceSha256: input.pac?.sourceSha256 || sha256(input.buffer),
        motionSha256: sha256(input.buffer),
        pac: input.pac || null,
        validation: validation.stats,
      },
    });
  }
  if (args.report) {
    fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
    fs.writeFileSync(path.resolve(args.report), `${JSON.stringify({ schema: 'aurora-forge-2k19-export-report/v1', product: `${PRODUCT} ${VERSION}`, generated: outputs.map((entry) => entry.report), outputs }, null, 2)}\n`);
  }
  return { outputs };
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      process.stdout.write(`${usage()}\n`);
      process.exitCode = 0;
    } else {
      const result = exportMotion(args);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
  } catch (error) {
    process.stderr.write(`${PRODUCT} export failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  parseArgs,
  exportMotion,
  buildGltf,
  buildClips,
  validateGlb,
  coordinateConvertPoint,
  coordinateConvertQuat,
  quatToMatrix,
  invertMatrix4,
  composeTrs,
  timesForClip,
};
