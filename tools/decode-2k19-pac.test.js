'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const pac = require('./decode-2k19-pac');
const { buildVictoryFixture } = require('./yanm-synthetic-fixtures');

function buildYanm() {
  const frames = [0, 10];
  const stride = 8;
  const base = 8;
  const track = 16;
  const header = 24;
  const channelAbs = track + header;
  const channelRel = channelAbs - base;
  const keysAbs = channelAbs + 16;
  const keysRel = keysAbs - base;
  const end = keysAbs + frames.length * stride;
  const buffer = Buffer.alloc(end);
  buffer.write('YANM', 0, 'ascii');
  buffer.writeUInt32BE(end - base, 4);
  buffer.writeUInt16BE(0x0500, 8);
  buffer.writeUInt16BE(2, 10);
  buffer.writeUInt32BE(0, 12);
  buffer.writeUInt16BE(0x2200, track);
  buffer.writeUInt16BE(header, track + 2);
  buffer.writeUInt32BE(0x12345678, track + 4);
  buffer.writeUInt32BE(keysRel, track + 8);
  buffer.writeUInt32BE(frames.length, track + 12);
  buffer.writeUInt32BE(channelRel, track + 16);
  buffer.writeUInt32BE(2, track + 20);
  buffer.writeUInt32BE(2, channelAbs + 4);
  buffer.writeUInt16BE(10, channelAbs + 14);
  buffer.writeUInt16BE(0, keysAbs + 6);
  buffer.writeUInt16BE(10, keysAbs + stride + 6);
  return buffer;
}

function wrapZlib(raw) {
  const payload = zlib.deflateSync(raw);
  const out = Buffer.alloc(16 + payload.length);
  out.write('ZLIB', 0, 'ascii');
  out[4] = 0x30;
  out[5] = 0x12;
  out.writeUInt32LE(payload.length, 8);
  out.writeUInt32LE(raw.length, 12);
  payload.copy(out, 16);
  return out;
}

function buildShdc(child) {
  const table = 0x40;
  const data = 0x80;
  const buffer = Buffer.alloc(data + child.length);
  buffer.write('SHDC', 0, 'ascii');
  buffer.writeUInt32LE(1, 0x0c); // header type 1: direct table offset
  buffer.writeUInt32LE(table, 0x1c);
  buffer.writeUInt32LE(0x10, 0x20); // one 16-byte entry
  buffer.writeUInt32LE(0x11111111, table);
  buffer.writeUInt32LE(data, table + 4);
  buffer.writeBigUInt64LE(BigInt(child.length), table + 8);
  child.copy(buffer, data);
  return buffer;
}

function buildHspc(child) {
  const table = 0x1800;
  const dataOffset = 0x2000;
  const sizeBlocks = Math.ceil(child.length / 0x100);
  const buffer = Buffer.alloc(dataOffset + sizeBlocks * 0x100);
  buffer.write('HSPC', 0, 'ascii');
  buffer.writeUInt32LE(0x800, 0x18); // name area length
  buffer.writeUInt32LE(1, 0x38); // one entry
  buffer.write('00000001', 0x800, 'ascii');
  buffer.writeUInt32LE(dataOffset / 0x800, table); // offset blocks
  buffer.writeUInt32LE(sizeBlocks, table + 4);
  buffer.writeUInt32LE(0, table + 8);
  child.copy(buffer, dataOffset);
  return buffer;
}

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurora-2k19-pac-test-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('sniff separates motion, containers and intermediates', () => {
  assert.equal(pac.sniff(Buffer.from('HSPC')).type, 'HSPC');
  assert.equal(pac.sniff(Buffer.from('HSPC')).container, true);
  assert.equal(pac.sniff(Buffer.from('SHDC')).container, true);
  assert.equal(pac.sniff(Buffer.from('EPK8')).container, true);
  assert.equal(pac.sniff(Buffer.from('YANM')).motion, true);
  assert.equal(pac.sniff(Buffer.from('BPE ')).intermediate, true);
  assert.equal(pac.sniff(Buffer.from('ZLIB')).intermediate, true);
  assert.equal(pac.sniff(Buffer.from('0FOP')).eventSidecar, true);
  const pack = Buffer.alloc(0x28);
  pack.write('root', 0x24, 'ascii');
  assert.equal(pac.sniff(pack).type, 'YANMPack');
});

test('motion-layout classifier accepts only the measured 2K19 body shapes', () => {
  assert.equal(pac.isMotionLayout([{ tracks: new Array(62) }, { tracks: new Array(7) }]), 'victory');
  assert.equal(
    pac.isMotionLayout(Array.from({ length: 10 }, (_, index) => ({ tracks: new Array(index % 2 === 0 ? 62 : 7) }))),
    'entrance'
  );
  assert.equal(pac.isMotionLayout([{ tracks: new Array(62) }]), 'child');
  assert.equal(pac.isMotionLayout([{ tracks: new Array(2) }]), null);
  assert.equal(pac.isMotionLayout([{ tracks: new Array(62) }, { tracks: new Array(7) }, { tracks: new Array(3) }]), null);
});

test('full synthetic HSPC -> SHDC -> ZLIB -> YANM decode (Python + helper)', {
  skip: (() => {
    if (!fs.existsSync(pac.DEFAULT_HELPER)) return 'AuroraPac19Helper.exe is not built';
    try {
      pac.resolvePython();
      return false;
    } catch {
      return 'Python 3 is not on PATH';
    }
  })(),
}, () => {
  const yanm = buildYanm();
  const shdc = buildShdc(wrapZlib(yanm));
  const hspc = buildHspc(shdc);
  withTempDir((dir) => {
    const input = path.join(dir, '06100.pac');
    fs.writeFileSync(input, hspc);
    const decoded = pac.decodePacMotion(input);
    assert.equal(decoded.container, 'HSPC');
    assert.equal(decoded.kind, 'generic');
    assert.equal(decoded.sections, 1);
    assert.equal(decoded.trackCounts[0], 1);
    assert.equal(decoded.buffer.length, yanm.length);
    assert.deepEqual(decoded.buffer, yanm);
    assert.equal(decoded.sourceBytes, hspc.length);
  });
});

test('PAC input selects a synthetic Victory body and preserves semantic root motion', {
  skip: (() => {
    if (!fs.existsSync(pac.DEFAULT_HELPER)) return 'AuroraPac19Helper.exe is not built';
    try {
      pac.resolvePython();
      return false;
    } catch {
      return 'Python 3 is not on PATH';
    }
  })(),
}, () => {
  const exporter = require('./export-2k19-blender');
  const victory = buildVictoryFixture();
  const hspc = buildHspc(buildShdc(wrapZlib(victory)));
  withTempDir((dir) => {
    const input = path.join(dir, '06100.pac');
    const output = path.join(dir, '06100.glb');
    const reportPath = path.join(dir, '06100.report.json');
    fs.writeFileSync(input, hspc);
    const decoded = pac.decodePacMotion(input);
    assert.equal(decoded.kind, 'victory');
    assert.equal(decoded.sections, 2);
    assert.deepEqual(decoded.trackCounts, [62, 7]);
    exporter.exportMotion({
      input,
      output,
      fps: 60,
      clip: 'PacVictory',
      skeleton: null,
      report: reportPath,
      ir: null,
      coordinates: 'y-down-rh',
      scale: 1,
      skin: true,
      placeholderMesh: false,
    });
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    const generated = report.generated[0];
    assert.equal(generated.kind, 'victory');
    assert.equal(generated.sourceKind, 'pac');
    assert.equal(generated.pac.kind, 'victory');
    assert.equal(generated.trackCount, 71);
    assert.equal(generated.semanticTracks, 71);
  });
});

test('exporter accepts a synthetic HSPC end to end', {
  skip: (() => {
    if (!fs.existsSync(pac.DEFAULT_HELPER)) return 'AuroraPac19Helper.exe is not built';
    try {
      pac.resolvePython();
      return false;
    } catch {
      return 'Python 3 is not on PATH';
    }
  })(),
}, () => {
  const exporter = require('./export-2k19-blender');
  const yanm = buildYanm();
  const hspc = buildHspc(buildShdc(wrapZlib(yanm)));
  withTempDir((dir) => {
    const input = path.join(dir, '06100.pac');
    const output = path.join(dir, '06100.glb');
    const reportPath = path.join(dir, '06100.report.json');
    fs.writeFileSync(input, hspc);
    exporter.exportMotion({
      input,
      output,
      fps: 60,
      clip: 'PacTest',
      skeleton: null,
      report: reportPath,
      ir: null,
      coordinates: 'y-down-rh',
      scale: 1,
      skin: true,
      placeholderMesh: false,
    });
    assert.ok(fs.existsSync(output));
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    const generated = report.generated[0];
    assert.equal(generated.sourceKind, 'pac');
    assert.equal(generated.pac.container, 'HSPC');
    assert.equal(generated.trackCount, 1);
    assert.equal(generated.validation.animations, 1);
  });
});

