'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Synthetic YANM 2K19 fixtures for tests. No game data.
 *
 * buildFixture covers each of the six record layouts. buildVictoryFixture
 * builds a minimal 2-section Victory pair (62 body + 7 facial tracks) with
 * non-zero hips/vector translation so root synthesis can be asserted.
 */

const LAYOUTS = {
  0x0204: { header: 24, flagsField: 8, keysField: 16, stride: 20, delta: 0, quant: false },
  0x0304: { header: 48, flagsField: 8, keysField: 16, stride: 8, delta: 6, secondary: { field: 40, stride: 20, delta: 0 }, quant: true },
  0x2200: { header: 24, flagsField: 16, keysField: 8, stride: 8, delta: 6, quant: false },
  0x2300: { header: 48, flagsField: 16, keysField: 8, stride: 8, delta: 6, secondary: { field: 24, stride: 8, delta: 6 }, quant: true },
  0x4300: { header: 48, flagsField: 16, keysField: 8, stride: 4, delta: 2, secondary: { field: 24, stride: 8, delta: 6 }, quant: true },
  0x5300: { header: 56, flagsField: 24, keysField: 8, stride: 4, delta: 2, secondary: { field: 32, stride: 8, delta: 6 }, quant: true, tertiary: { field: 16, stride: 4, delta: 2 } },
};

function writeKeys(buffer, absolute, frames, packed, stride, deltaOffset) {
  let previous = 0;
  for (let index = 0; index < frames.length; index += 1) {
    const at = absolute + index * stride;
    const delta = frames[index] - previous;
    previous = frames[index];
    let word = 0;
    for (let offset = 0; offset < stride; offset += 2) {
      if (offset === deltaOffset) continue;
      const value = packed[index][word++] ?? 0;
      buffer.writeInt16BE(Math.max(-32768, Math.min(32767, value | 0)), at + offset);
    }
    buffer.writeUInt16BE(delta <= 0x7fff ? delta : delta & 0x7fff, at + deltaOffset);
  }
}

// Multi-track section builder used by the synthetic Victory pair. Every track
// gets its own channel header (frameCount) and key streams; 0x2300 tracks carry
// rotation primary + translation secondary + [scale, anchor] quantization.
function buildSection(trackSpecs, frames) {
  const base = 8;
  const headers = trackSpecs.map((spec) => (spec.type === 0x2300 ? 48 : 24));
  const headerArea = headers.reduce((sum, value) => sum + value, 0);
  const channelOffset = 16 + headerArea;
  let cursor = channelOffset + 16;
  const layout = trackSpecs.map((spec, index) => {
    const primaryOffset = cursor;
    cursor += frames.length * 8;
    let secondaryOffset = null;
    if (spec.type === 0x2300) {
      secondaryOffset = cursor;
      cursor += frames.length * 8;
    }
    return { ...spec, header: headers[index], primaryOffset, secondaryOffset };
  });
  const end = base + cursor;
  const buffer = Buffer.alloc(end);
  buffer.write('YANM', 0, 'ascii');
  buffer.writeUInt32BE(end - base, 4);
  buffer.writeUInt16BE(0x0500, 8);
  buffer.writeUInt16BE(trackSpecs.length + 1, 10); // tracks + terminator
  buffer.writeUInt32BE(0, 12);

  // One shared channel header: parseSection reads only frameCount (+14) and
  // requires the declared length to be 2.
  const channelAbs = base + channelOffset;
  buffer.writeUInt32BE(2, channelAbs + 4);
  buffer.writeUInt16BE(frames[frames.length - 1], channelAbs + 14);

  let cursorAbs = 16;
  for (const track of layout) {
    buffer.writeUInt16BE(track.type, cursorAbs);
    buffer.writeUInt16BE(track.header, cursorAbs + 2);
    buffer.writeUInt32BE(track.hash, cursorAbs + 4);
    buffer.writeUInt32BE(track.primaryOffset, cursorAbs + 8);
    buffer.writeUInt32BE(frames.length, cursorAbs + 12);
    buffer.writeUInt32BE(channelOffset, cursorAbs + 16);
    buffer.writeUInt32BE(2, cursorAbs + 20);
    if (track.type === 0x2300) {
      buffer.writeUInt32BE(track.secondaryOffset, cursorAbs + 24);
      buffer.writeUInt32BE(frames.length, cursorAbs + 28);
      const quant = track.quant || [1, 0, 0, 0];
      quant.forEach((value, index) => buffer.writeFloatBE(value, cursorAbs + 32 + index * 4));
    }
    writeKeys(buffer, base + track.primaryOffset, frames, track.rotation, 8, 6);
    if (track.type === 0x2300) {
      writeKeys(buffer, base + track.secondaryOffset, frames, track.position, 8, 6);
    }
    cursorAbs += track.header;
  }
  return buffer;
}

function buildVictoryFixture(options = {}) {
  const frames = [0, 10];
  const identity = frames.map(() => [0, 0, 0]);
  const bodyTracks = [];
  for (let index = 0; index < 62; index += 1) {
    if (index === 0) {
      bodyTracks.push({
        type: 0x2200,
        hash: 0x0c5879e5,
        rotation: options.baseRotation || identity,
      });
    } else if (index === 1) {
      bodyTracks.push({
        type: 0x2300,
        hash: 0x10000001,
        rotation: identity,
        position: [[0, 0, 0], [1, 2, 3]],
        quant: [1, 0, 100, 0],
      });
    } else if (index === 61) {
      bodyTracks.push({
        type: 0x2300,
        hash: 0x10000002,
        rotation: identity,
        position: [[0, 0, 0], [0, 2, 0]],
        quant: [1, 0, 200, 0],
      });
    } else {
      bodyTracks.push({
        type: 0x2200,
        hash: 0x20000000 + index,
        rotation: identity,
      });
    }
  }
  const facialTracks = [];
  const facialHashes = [0x5f384530, 0x5f38452e, 0xabf2b0f3, 0xa64221cf, 0xa64221cc, 0xa64221cd, 0xa64221ca];
  for (let index = 0; index < 7; index += 1) {
    facialTracks.push({
      type: 0x2300,
      hash: facialHashes[index],
      rotation: identity,
      position: [[0, 0, 0], [0, 0, 0]],
      quant: [0.5, 10, 20, 30],
    });
  }
  const body = buildSection(bodyTracks, frames);
  const facial = buildSection(facialTracks, frames);
  return Buffer.concat([body, facial]);
}

function buildFixture(type, options = {}) {
  const layout = LAYOUTS[type];
  if (!layout) throw new Error(`no fixture layout for 0x${type.toString(16)}`);
  const frames = options.frames || [0, 10];
  const primaryPacked = options.primaryPacked || frames.map(() => new Array(layout.stride === 20 ? 9 : layout.stride === 8 ? 3 : 1).fill(0));
  const secondaryPacked = options.secondaryPacked || (layout.secondary ? frames.map(() => new Array(layout.secondary.stride === 20 ? 9 : 3).fill(0)) : null);
  const tertiaryPacked = options.tertiaryPacked || (layout.tertiary ? frames.map(() => [0]) : null);
  const frameCount = frames[frames.length - 1];
  const hash = options.hash === undefined ? 0x12345678 : options.hash;

  const root = 0;
  const base = root + 8;
  const track = root + 16;
  const channelAbs = track + layout.header;
  const channelRel = channelAbs - base;
  const keysAbs = channelAbs + 16;
  const keysRel = keysAbs - base;
  const secondaryAbs = layout.secondary ? keysAbs + frames.length * layout.stride : 0;
  const tertiaryAbs = layout.tertiary ? secondaryAbs + frames.length * layout.secondary.stride : 0;
  const end = layout.tertiary ? tertiaryAbs + frames.length * layout.tertiary.stride : layout.secondary ? secondaryAbs + frames.length * layout.secondary.stride : keysAbs + frames.length * layout.stride;
  const buffer = Buffer.alloc(end);

  buffer.write('YANM', 0, 'ascii');
  buffer.writeUInt32BE(end - base, 4);
  buffer.writeUInt16BE(0x0500, 8);
  buffer.writeUInt16BE(2, 10); // one track + terminator
  buffer.writeUInt32BE(0, 12);

  buffer.writeUInt16BE(type, track);
  buffer.writeUInt16BE(layout.header, track + 2);
  buffer.writeUInt32BE(hash, track + 4);
  buffer.writeUInt32BE(channelRel, track + layout.flagsField);
  buffer.writeUInt32BE(2, track + layout.flagsField + 4);
  buffer.writeUInt32BE(keysRel, track + layout.keysField);
  buffer.writeUInt32BE(frames.length, track + layout.keysField + 4);
  if (layout.secondary) {
    buffer.writeUInt32BE(secondaryAbs - base, track + layout.secondary.field);
    buffer.writeUInt32BE(frames.length, track + layout.secondary.field + 4);
  }
  if (layout.tertiary) {
    buffer.writeUInt32BE(tertiaryAbs - base, track + layout.tertiary.field);
    buffer.writeUInt32BE(frames.length, track + layout.tertiary.field + 4);
  }
  if (layout.quant) {
    const quantAt = type === 0x0304 ? track + 24 : type === 0x5300 ? track + 40 : track + (type === 0x2300 || type === 0x4300 ? 32 : 24);
    const quant = options.quant || [0.5, 10, 20, 30];
    quant.forEach((value, index) => buffer.writeFloatBE(value, quantAt + index * 4));
  }
  buffer.writeUInt32BE(2, channelAbs + 4); // channel header length
  buffer.writeUInt16BE(frameCount, channelAbs + 14);

  writeKeys(buffer, keysAbs, frames, primaryPacked, layout.stride, layout.delta);
  if (layout.secondary && secondaryPacked) writeKeys(buffer, secondaryAbs, frames, secondaryPacked, layout.secondary.stride, layout.secondary.delta);
  if (layout.tertiary && tertiaryPacked) writeKeys(buffer, tertiaryAbs, frames, tertiaryPacked, layout.tertiary.stride, layout.tertiary.delta);
  return buffer;
}

module.exports = { LAYOUTS, buildFixture, buildSection, buildVictoryFixture };
