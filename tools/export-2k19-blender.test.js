'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const exporter = require('./export-2k19-blender');
const { decode } = require('./yanm-keyframes');

const { LAYOUTS, buildFixture, buildVictoryFixture } = require('./yanm-synthetic-fixtures');

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurora-2k19-export-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readGlbJson(buffer) {
  const length = buffer.readUInt32LE(12);
  return JSON.parse(buffer.subarray(20, 20 + length).toString('utf8').trimEnd());
}

function accessorFloats(json, glb, index) {
  const accessor = json.accessors[index];
  const view = json.bufferViews[accessor.bufferView];
  const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[accessor.type];
  const start = 20 + bufferJsonLength(glb) + 8 + (view.byteOffset || 0);
  const values = [];
  for (let i = 0; i < accessor.count * components; i += 1) values.push(glb.readFloatLE(start + i * 4));
  return values;
}

function bufferJsonLength(glb) {
  return glb.readUInt32LE(12);
}

/* ------------------------------------------------------------------ */
/* Tests                                                              */
/* ------------------------------------------------------------------ */

test('all six YANM layouts parse and export without dropping a track', () => {
  for (const type of Object.keys(LAYOUTS).map(Number)) {
    const fixture = buildFixture(type);
    const sections = decode(fixture);
    assert.equal(sections.length, 1, `0x${type.toString(16)} section count`);
    assert.equal(sections[0].declaredCount, 2, `0x${type.toString(16)} one track + terminator`);
    assert.equal(sections[0].tracks.length, 1, `0x${type.toString(16)} track count`);
    assert.equal(sections[0].tracks[0].type, type, `0x${type.toString(16)} type`);
  }
});

test('semantic layouts decode rotations/translations; compact layouts decode placement and preserve auxiliary curves', () => {
  const cases = [
    [0x0204, 'semantic'],
    [0x0304, 'semantic'],
    [0x2200, 'semantic'],
    [0x2300, 'semantic'],
    [0x4300, 'semantic'],
    [0x5300, 'semantic'],
  ];
  for (const [type, expected] of cases) {
    const compact = type === 0x4300 || type === 0x5300;
    const fixture = buildFixture(type, {
      frames: [0, 10],
      primaryPacked: type === 0x0204
        ? [[0, 0, 8192, 0, 0, 0, 0, 0, 0], [0, 0, 8192, 0, 0, 0, 0, 0, 0]]
        : type === 0x0304
          ? [[0, 0, 0], [2, 4, 6]]
          : type === 0x2200 || type === 0x2300
            ? [[0, 0, 0], [0, 8192, 0]]
            : [[0], [0]],
      secondaryPacked: type === 0x0304 ? [[0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0]] : undefined,
      quant: [0.5, 10, 20, 30],
    });
    const tmp = path.join(os.tmpdir(), `aurora-fixture-${type.toString(16)}-${process.pid}.bin`);
    fs.writeFileSync(tmp, fixture);
    try {
      const clips = exporter.buildClips({ path: tmp, buffer: fixture }, { fps: 60, clip: 'Test' });
      assert.equal(clips.length, 1);
      assert.equal(clips[0].tracks.length, 1);
      assert.equal(clips[0].tracks[0].status, expected, `0x${type.toString(16)} status`);
      if (compact) {
        assert.ok(clips[0].tracks[0].p, 'compact placement decoded');
        assert.ok(clips[0].tracks[0].auxiliary.primary, 'primary auxiliary preserved');
        if (type === 0x5300) assert.ok(clips[0].tracks[0].auxiliary.tertiary, 'tertiary auxiliary preserved');
      } else {
        assert.ok(clips[0].tracks[0].q, 'rotation decoded');
      }
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
});

test('compact 0x5300 decodes primary rotation, secondary placement and tertiary auxiliary', () => {
  const fixture = buildFixture(0x5300, {
    frames: [0, 10],
    primaryPacked: [[64], [64]],
    secondaryPacked: [[0, 0, 0], [2, 4, 6]],
    tertiaryPacked: [[-32768], [0]],
    quant: [0.5, 10, 20, 30],
  });
  const tmp = path.join(os.tmpdir(), `aurora-compact-${process.pid}.bin`);
  fs.writeFileSync(tmp, fixture);
  try {
    const [clip] = exporter.buildClips({ path: tmp, buffer: fixture }, { fps: 60, clip: 'Compact' });
    const track = clip.tracks[0];
    assert.equal(track.status, 'semantic');
    assert.ok(Math.abs(track.q[0][1] - Math.sin(Math.PI / 4)) < 1e-6, 'compact low byte is Y angle');
    assert.ok(Math.abs(track.q[0][3] - Math.cos(Math.PI / 4)) < 1e-6);
    assert.deepEqual(track.p[0], [10, 20, 30]);
    assert.deepEqual(track.p[10], [11, 22, 33]);
    assert.equal(track.auxiliary.primary.keys[0].packed[0], 64);
    assert.equal(track.auxiliary.tertiary.keys[0].packed[0], -32768);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurora-compact-export-'));
    const input = path.join(dir, 'compact.bin');
    const output = path.join(dir, 'compact.glb');
    const reportPath = path.join(dir, 'compact.report.json');
    fs.writeFileSync(input, fixture);
    try {
      exporter.exportMotion({
        input,
        output,
        fps: 60,
        clip: 'Compact',
        skeleton: null,
        report: reportPath,
        ir: null,
        coordinates: 'y-down-rh',
        scale: 1,
        skin: true,
        placeholderMesh: false,
      });
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')).generated[0];
      assert.equal(report.tracks[0].translation, true);
      assert.ok(report.tracks[0].auxiliary.primary.keys.length > 0);
      const json = readGlbJson(fs.readFileSync(output));
      assert.ok(json.nodes.some((node) => node.extras?.aurora?.auxiliary?.primary));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

test('compact high byte is the second 8-bit Euler angle', () => {
  // 0x8020 = byte0 128 (X = 180 degrees), byte1 32 (Y = 45 degrees).
  const fixture = buildFixture(0x4300, {
    frames: [0],
    primaryPacked: [[-32736]],
    tertiaryPacked: null,
    quant: [0.5, 10, 20, 30],
  });
  const tmp = path.join(os.tmpdir(), `aurora-compact-high-${process.pid}.bin`);
  fs.writeFileSync(tmp, fixture);
  try {
    const [clip] = exporter.buildClips({ path: tmp, buffer: fixture }, { fps: 60, clip: 'CompactHigh' });
    const q = clip.tracks[0].q[0];
    const c = Math.cos(Math.PI / 8);
    const s = Math.sin(Math.PI / 8);
    assert.ok(Math.abs(q[0] - c) < 1e-6, `x ${q[0]}`);
    assert.ok(Math.abs(q[1]) < 1e-6, `y ${q[1]}`);
    assert.ok(Math.abs(q[2] + s) < 1e-6, `z ${q[2]}`);
    assert.ok(Math.abs(q[3]) < 1e-6, `w ${q[3]}`);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

test('rotation quantization composes to the expected quaternion', () => {
  const fixture = buildFixture(0x2200, {
    frames: [0],
    primaryPacked: [[0, 8192, 0]],
  });
  const tmp = path.join(os.tmpdir(), `aurora-rotation-${process.pid}.bin`);
  fs.writeFileSync(tmp, fixture);
  try {
    const [clip] = exporter.buildClips({ path: tmp, buffer: fixture }, { fps: 60, clip: 'Rot' });
    const q = clip.tracks[0].q[0];
    // 8192 * PI/65536 = PI/8 half-angle; yaw around Y.
    assert.ok(Math.abs(q[0]) < 1e-6, 'x component');
    assert.ok(Math.abs(q[1] - Math.sin(Math.PI / 8)) < 1e-6, 'y component');
    assert.ok(Math.abs(q[2]) < 1e-6, 'z component');
    assert.ok(Math.abs(q[3] - Math.cos(Math.PI / 8)) < 1e-6, 'w component');
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

test('translation increments use the quantization scale and anchor', () => {
  const fixture = buildFixture(0x0304, {
    frames: [0, 10],
    primaryPacked: [[0, 0, 0], [2, 4, 6]],
    quant: [0.5, 10, 20, 30],
    secondaryPacked: [[0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0]],
  });
  const tmp = path.join(os.tmpdir(), `aurora-translation-${process.pid}.bin`);
  fs.writeFileSync(tmp, fixture);
  try {
    const [clip] = exporter.buildClips({ path: tmp, buffer: fixture }, { fps: 60, clip: 'Pos' });
    assert.deepEqual(clip.tracks[0].p[0], [10, 20, 30]);
    assert.deepEqual(clip.tracks[0].p[10], [11, 22, 33]);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

test('glTF output is structurally valid and carries time, rotation and skin', () => {
  const fixture = buildFixture(0x2200, {
    frames: [0, 10],
    primaryPacked: [[0, 0, 0], [0, 8192, 0]],
  });
  const tmp = path.join(os.tmpdir(), `aurora-glb-${process.pid}`);
  fs.mkdirSync(tmp, { recursive: true });
  const input = path.join(tmp, 'motion.bin');
  const output = path.join(tmp, 'motion.glb');
  const reportPath = path.join(tmp, 'report.json');
  fs.writeFileSync(input, fixture);
  try {
    const result = exporter.exportMotion({
      input,
      output,
      fps: 60,
      clip: 'TestClip',
      skeleton: null,
      report: reportPath,
      ir: path.join(tmp, 'motion.ir.json'),
      coordinates: 'y-up-rh',
      skin: true,
    });
    assert.equal(result.outputs.length, 1);
    const glb = fs.readFileSync(output);
    const validation = exporter.validateGlb(glb);
    assert.equal(validation.ok, true, validation.errors.join('; '));
    const json = readGlbJson(glb);
    assert.equal(json.asset.version, '2.0');
    assert.equal(json.animations.length, 1);
    assert.equal(json.skins.length, 1);
    assert.ok(json.nodes.length >= 3);
    // Default: unreferenced skin (Blender armature) with no placeholder geometry.
    assert.equal(json.meshes, undefined);
    assert.ok(json.nodes.every((node) => node.skin === undefined && node.mesh === undefined));
    const skin = json.skins[0];
    assert.equal(skin.skeleton, 0, 'explicit armature node is the skin skeleton');
    assert.equal(skin.inverseBindMatrices, undefined, 'unreferenced skin omits IBMs');
    assert.ok(skin.joints.length >= 2);
    assert.ok(json.nodes[0].children.includes(skin.joints[0]), 'joints live under the armature node');
    const animation = json.animations[0];
    assert.ok(animation.channels.some((channel) => channel.target.path === 'rotation'));
    assert.ok(animation.channels.every((channel) => skin.joints.includes(channel.target.node)), 'channels target joints');
    const times = accessorFloats(json, glb, animation.samplers[0].input);
    assert.equal(times.length, 11);
    assert.ok(Math.abs(times[10] - 10 / 60) < 1e-6);
    const rotation = accessorFloats(json, glb, animation.samplers[0].output);
    assert.ok(Math.abs(rotation[10 * 4 + 1] - Math.sin(Math.PI / 8)) < 1e-6, 'glTF y quaternion at frame 10');
    assert.ok(fs.existsSync(reportPath));
    assert.ok(fs.existsSync(path.join(tmp, 'motion.ir.json')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('coordinate conversion is documented and testable', () => {
  const defaultArgs = exporter.parseArgs(['--in', 'a.bin', '--out', 'b.glb']);
  assert.equal(defaultArgs.coordinates, 'y-down-rh');
  assert.equal(defaultArgs.fpsBasis, '2k19-corpus-60');
  assert.equal(exporter.parseArgs(['--in', 'a.bin', '--out', 'b.glb', '--fps', '30']).fpsBasis, 'user');
  assert.deepEqual(exporter.coordinateConvertPoint([1, 2, 3], 'y-up-rh'), [1, 2, 3]);
  assert.deepEqual(exporter.coordinateConvertPoint([1, 2, 3], 'y-down-rh'), [1, -2, -3]);
  assert.deepEqual(exporter.coordinateConvertPoint([1, 2, 3], 'z-up-rh'), [1, 3, -2]);
  assert.deepEqual(exporter.coordinateConvertPoint([1, 2, 3], 'y-up-lh'), [1, 2, -3]);
  const zeroClean = (values) => values.map((value) => (value === 0 ? 0 : value));
  // Physical 2K19 vectors: up is -Y, the ring mat is y=0, the arena floor is
  // y=+107 and the top rope is y=-131.
  assert.deepEqual(zeroClean(exporter.coordinateConvertPoint([0, -1, 0], 'y-down-rh')), [0, 1, 0], 'source up -> glTF +Y');
  assert.deepEqual(zeroClean(exporter.coordinateConvertPoint([0, 107, 0], 'y-down-rh')), [0, -107, 0], 'floor below mat');
  assert.deepEqual(zeroClean(exporter.coordinateConvertPoint([0, -131, 0], 'y-down-rh')), [0, 131, 0], 'rope above mat');
  assert.deepEqual(zeroClean(exporter.coordinateConvertPoint([0, 0, -1], 'y-down-rh')), [0, 0, 1], 'source forward -> glTF +Z');
  assert.deepEqual(zeroClean(exporter.coordinateConvertPoint([0, 1, 0], 'z-up-rh')), [0, 0, -1], 'Y forward -> glTF -Z');
  assert.deepEqual(zeroClean(exporter.coordinateConvertPoint([0, 0, 1], 'z-up-rh')), [0, 1, 0], 'Z up -> glTF +Y');
  assert.deepEqual(zeroClean(exporter.coordinateConvertPoint([0, 0, 1], 'y-up-lh')), [0, 0, -1], 'left-handed Z -> mirrored -Z');
  for (const system of ['y-down-rh', 'y-up-rh', 'z-up-rh', 'y-up-lh']) {
    assert.deepEqual(zeroClean(exporter.coordinateConvertQuat([0, 0, 0, 1], system)), [0, 0, 0, 1], `${system} identity`);
  }
  const yaw = [0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)];
  const downYaw = exporter.coordinateConvertQuat(yaw, 'y-down-rh');
  assert.ok(Math.abs(downYaw[1] + Math.sin(Math.PI / 4)) < 1e-12, 'source +90 yaw becomes glTF -90 yaw');
  const q = exporter.coordinateConvertQuat([0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)], 'y-up-rh');
  assert.ok(Math.abs(q[1] - Math.sin(Math.PI / 8)) < 1e-12);

  // A change of basis must be a rotation homomorphism:
  //   convert(q * v * q^-1) == convert(q) * convert(v) * convert(q)^-1
  // for every advertised basis. This is the known-vector proof beyond the
  // three axis vectors above.
  const apply = (quaternion, vector) => {
    const m = exporter.quatToMatrix(quaternion);
    return [
      m[0] * vector[0] + m[4] * vector[1] + m[8] * vector[2],
      m[1] * vector[0] + m[5] * vector[1] + m[9] * vector[2],
      m[2] * vector[0] + m[6] * vector[1] + m[10] * vector[2],
    ];
  };
  const sourceQuaternion = [0.2, 0.3, -0.1, Math.sqrt(1 - 0.04 - 0.09 - 0.01)];
  const sourceVector = [1, 2, 3];
  const sourceRotated = apply(sourceQuaternion, sourceVector);
  for (const system of ['y-down-rh', 'y-up-rh', 'z-up-rh', 'y-up-lh']) {
    const expected = exporter.coordinateConvertPoint(sourceRotated, system);
    const actual = apply(
      exporter.coordinateConvertQuat(sourceQuaternion, system),
      exporter.coordinateConvertPoint(sourceVector, system)
    );
    expected.forEach((value, index) => {
      assert.ok(Math.abs(actual[index] - value) < 1e-9, `${system} component ${index}`);
    });
  }
});

test('non-uniform source deltas keep their frame times and are not resampled', () => {
  const fixture = buildFixture(0x2200, {
    frames: [0, 3, 10],
    primaryPacked: [
      [0, 0, 0],
      [0, 4096, 0],
      [0, 8192, 0],
    ],
  });
  const tmp = path.join(os.tmpdir(), `aurora-deltas-${process.pid}.bin`);
  fs.writeFileSync(tmp, fixture);
  try {
    const [clip] = exporter.buildClips({ path: tmp, buffer: fixture }, { fps: 60, clip: 'Deltas' });
    assert.equal(clip.durationFrames, 10);
    assert.equal(clip.frameCount, 11);
    const times = exporter.timesForClip(clip);
    assert.equal(times.length, 11);
    assert.ok(Math.abs(times[3] - 3 / 60) < 1e-12, 'key at frame 3');
    assert.ok(Math.abs(times[10] - 10 / 60) < 1e-12, 'final key at frame 10');
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

test('synthetic 2K19 Victory pair uses verified names and synthesized root motion', () => {
  const fixture = buildVictoryFixture();
  const tmp = path.join(os.tmpdir(), `aurora-victory-${process.pid}`);
  fs.mkdirSync(tmp, { recursive: true });
  const input = path.join(tmp, 'victory.bin');
  const output = path.join(tmp, 'victory.glb');
  fs.writeFileSync(input, fixture);
  try {
    const [clip] = exporter.buildClips({ path: input, buffer: fixture }, { fps: 60, clip: 'Victory' });
    assert.equal(clip.kind, 'victory');
    assert.equal(clip.durationFrames, 10);
    const byName = new Map(clip.tracks.map((track) => [track.name, track]));
    assert.equal(byName.get('J_Hips').p[0][1], -100);
    assert.equal(byName.get('J_Hips').p[10][1], -100);
    assert.deepEqual(byName.get('J_Root').p[0], [0, 200, 0]);
    assert.deepEqual(byName.get('J_Root').p[10], [1, 202, 3]);
    for (const name of ['base', 'J_Spine1', 'J_Chest', 'J_Head', 'J_Toe_R', 'vector', 'J_Eye_L', 'J_Tongue4']) {
      assert.ok(byName.has(name), `verified name ${name}`);
    }
    assert.ok(![...byName.keys()].some((name) => name.startsWith('bone_')), 'no synthetic body names');

    // Root/origin invariant in the exported glTF basis:
    //   p_origin == rotate(inverse(q_root), -p_root)
    const applyQuat = (quaternion, vector) => {
      const m = exporter.quatToMatrix(quaternion);
      return [
        m[0] * vector[0] + m[4] * vector[1] + m[8] * vector[2],
        m[1] * vector[0] + m[5] * vector[1] + m[9] * vector[2],
        m[2] * vector[0] + m[6] * vector[1] + m[10] * vector[2],
      ];
    };
    const root = byName.get('J_Root');
    const origin = byName.get('J_anim_origin');
    for (const frame of [0, 5, 10]) {
      const qRoot = exporter.coordinateConvertQuat(root.q[frame], 'y-down-rh');
      const pRoot = exporter.coordinateConvertPoint(root.p[frame], 'y-down-rh');
      const qOrigin = exporter.coordinateConvertQuat(origin.q[frame], 'y-down-rh');
      const pOrigin = exporter.coordinateConvertPoint(origin.p[frame], 'y-down-rh');
      const inverse = [-qRoot[0], -qRoot[1], -qRoot[2], qRoot[3]];
      const expected = applyQuat(inverse, pRoot.map((value) => -value));
      expected.forEach((value, index) => {
        assert.ok(Math.abs(pOrigin[index] - value) < 1e-6, `origin frame ${frame} component ${index}`);
      });
      for (let index = 0; index < 4; index += 1) {
        assert.ok(Math.abs(Math.abs(qOrigin[index]) - Math.abs(inverse[index])) < 1e-6, `origin rotation frame ${frame}`);
      }
    }

    exporter.exportMotion({
      input,
      output,
      fps: 60,
      clip: 'Victory',
      skeleton: null,
      report: path.join(tmp, 'report.json'),
      ir: null,
      coordinates: 'y-down-rh',
      scale: 1,
      skin: true,
      placeholderMesh: false,
    });
    const glb = fs.readFileSync(output);
    const validation = exporter.validateGlb(glb);
    assert.equal(validation.ok, true, validation.errors.join('; '));
    assert.equal(validation.stats.joints, clip.tracks.length, '64 body + 7 facial tracks');
    const json = readGlbJson(glb);
    const nodeNames = new Set(json.nodes.map((node) => node.name));
    for (const name of ['J_Root', 'J_anim_origin', 'J_Hips', 'J_Eye_L']) assert.ok(nodeNames.has(name), name);
    assert.equal(json.animations[0].channels.length, (64 + 7) * 2, 'translation + rotation for every track');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('non-neutral source base is preserved as source_base, not silently neutralized', () => {
  const fixture = buildVictoryFixture({ baseRotation: [[0, 0, 0], [0, 8192, 0]] });
  const [clip] = exporter.buildClips({ path: 'synthetic-victory.bin', buffer: fixture }, { fps: 60, clip: 'Base' });
  const base = clip.tracks.find((track) => track.name === 'source_base');
  assert.ok(base, 'source_base track present');
  assert.equal(base.status, 'semantic');
  assert.ok(Math.abs(base.q[10][1] - Math.sin(Math.PI / 8)) < 1e-6);
  assert.equal(clip.sourceMapping[0].disposition, 'preserved-as-source_base');
  assert.equal(clip.tracks.length, 72, '64 body + 7 facial + preserved base');
});

test('verified 2K19 name table matches the ROL32-7-XOR hash', () => {
  const names = require('./2k19-source-names');
  for (const track of [...names.BODY_TRACKS, ...names.FACIAL_TRACKS]) {
    assert.equal(names.sourceHash(track.name), track.hash32, track.name);
  }
  assert.equal(names.sourceHash('J_Root'), 'fa5bf5a1');
  assert.equal(names.sourceHash('J_anim_origin'), '404973e6');
});

test('default Y-down export puts the floor below the ring in glTF and IR', () => {
  const fixture = buildFixture(0x0304, {
    frames: [0, 10],
    primaryPacked: [[0, 0, 0], [0, 2, 0]],
    quant: [1, 0, 100, 0],
    secondaryPacked: [[0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0]],
  });
  const tmp = path.join(os.tmpdir(), `aurora-y-down-${process.pid}`);
  fs.mkdirSync(tmp, { recursive: true });
  const input = path.join(tmp, 'floor.bin');
  const output = path.join(tmp, 'floor.glb');
  const irPath = path.join(tmp, 'floor.ir.json');
  fs.writeFileSync(input, fixture);
  try {
    exporter.exportMotion({
      input,
      output,
      fps: 60,
      clip: 'Floor',
      skeleton: null,
      report: null,
      ir: irPath,
      coordinates: 'y-down-rh',
      scale: 1,
      skin: true,
      placeholderMesh: false,
    });
    const glb = fs.readFileSync(output);
    const json = readGlbJson(glb);
    const animation = json.animations[0];
    const translationSampler = animation.samplers[0];
    const values = accessorFloats(json, glb, translationSampler.output);
    assert.deepEqual(values.slice(0, 3).map((value) => (value === 0 ? 0 : value)), [0, -100, 0]);
    assert.deepEqual(values.slice(30, 33).map((value) => (value === 0 ? 0 : value)), [0, -102, 0]);
    const ir = JSON.parse(fs.readFileSync(irPath, 'utf8'));
    assert.equal(ir.coordinateSystem, 'y-down-rh');
    assert.deepEqual(ir.tracks[0].p[0].map((value) => (value === 0 ? 0 : value)), [0, -100, 0]);
    assert.deepEqual(ir.tracks[0].p[10].map((value) => (value === 0 ? 0 : value)), [0, -102, 0]);
    assert.ok(ir.bones.length >= 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('placeholder-mesh compatibility mode is schema-strict and keeps the same joints', () => {
  const fixture = buildFixture(0x2200, {
    frames: [0, 10],
    primaryPacked: [
      [0, 0, 0],
      [0, 8192, 0],
    ],
  });
  const [clip] = exporter.buildClips({ path: 'synthetic.bin', buffer: fixture }, { fps: 60, clip: 'Mesh' });
  const built = exporter.buildGltf(clip, {
    input: 'synthetic.bin',
    fps: 60,
    clip: 'Mesh',
    coordinates: 'y-up-rh',
    skin: true,
    placeholderMesh: true,
  }, null);
  const validation = exporter.validateGlb(built.glb);
  assert.equal(validation.ok, true, validation.errors.join('; '));
  assert.equal(built.json.meshes.length, 1);
  assert.ok(built.json.skins[0].inverseBindMatrices !== undefined);
  assert.ok(built.json.nodes.some((node) => node.mesh === 0 && node.skin === 0));
  assert.equal(built.json.skins[0].joints.length, 2);
});

test('unknown record types appear in the report with id/hash and an explicit unsupported status', () => {
  const fixture = buildFixture(0x2200, { frames: [0], primaryPacked: [[0, 0, 0]] });
  fixture.writeUInt16BE(0xffff, 16);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurora-unknown-'));
  const tmp = path.join(dir, 'unknown.bin');
  const output = path.join(dir, 'unknown.glb');
  const reportPath = path.join(dir, 'unknown.report.json');
  fs.writeFileSync(tmp, fixture);
  try {
    const [clip] = exporter.buildClips({ path: tmp, buffer: fixture }, { fps: 60, clip: 'Unknown' });
    assert.equal(clip.tracks.length, 1);
    assert.equal(clip.tracks[0].status, 'raw');
    assert.equal(clip.tracks[0].raw.channelHeader, null);
    exporter.exportMotion({
      input: tmp,
      output,
      fps: 60,
      clip: 'Unknown',
      skeleton: null,
      report: reportPath,
      ir: null,
      coordinates: 'y-down-rh',
      scale: 1,
      skin: true,
      placeholderMesh: false,
    });
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')).generated[0];
    assert.equal(report.rawTracks, 1);
    assert.equal(report.tracks[0].status, 'raw');
    assert.equal(report.tracks[0].raw.primary, null);
    assert.ok(report.tracks[0].raw.headerHex.length > 0);
    assert.ok(report.tracks[0].warnings.some((warning) => warning.includes('key layout is unknown')));
    assert.equal(report.tracks[0].raw.channelHeader, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
