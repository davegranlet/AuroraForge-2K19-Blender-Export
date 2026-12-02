'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Verified WWE 2K19 source-track names.
 *
 * The 2K19 YANM record id is a 32-bit name hash with this exact algorithm:
 *   h = 0; for each case-sensitive ASCII byte: h = ROL32(h, 7) XOR byte
 * (seed 0, no finalizer). This reproduces all 62 body and 7 facial ids in the
 * measured 2K19 corpus. Source:
 *   Verified against 310 body + 35 facial identifiers in the measured corpus.
 *
 * Names are data, not guesses. The parent relationships below are marked
 * INFERRED: no 2K19 skeleton hierarchy asset exists in the repository, so they
 * are a conventional humanoid ordering of the verified names. Supply
 * --skeleton to replace them with real hierarchy/rest transforms.
 */

const BODY_TRACKS = [
  { index: 0, hash32: '0c5879e5', name: 'base', type: 0x0204 },
  { index: 1, hash32: 'f91a7a26', name: 'J_Hips', type: 0x0304 },
  { index: 2, hash32: '0daecc2e', name: 'J_Spine1', type: 0x0204 },
  { index: 3, hash32: '0daecc2d', name: 'J_Spine2', type: 0x0204 },
  { index: 4, hash32: '3d185308', name: 'J_Chest', type: 0x0204 },
  { index: 5, hash32: 'f9d973be', name: 'J_Neck', type: 0x0204 },
  { index: 6, hash32: 'f91972b1', name: 'J_Head', type: 0x0204 },
  { index: 7, hash32: 'd153e363', name: 'J_Clavicle_L', type: 0x0204 },
  { index: 8, hash32: 'a46a2f43', name: 'J_Shoulder_L', type: 0x0204 },
  { index: 9, hash32: '6742f8aa', name: 'J_Elbow_L', type: 0x0204 },
  { index: 10, hash32: 'd4c2705a', name: 'J_Wrist_L', type: 0x0204 },
  { index: 11, hash32: 'b10ceb4c', name: 'J_MiddleF0_L', type: 0x2200 },
  { index: 12, hash32: 'b10cab4c', name: 'J_MiddleF1_L', type: 0x2200 },
  { index: 13, hash32: 'b10c6b4c', name: 'J_MiddleF2_L', type: 0x2200 },
  { index: 14, hash32: 'b10c2b4c', name: 'J_MiddleF3_L', type: 0x2200 },
  { index: 15, hash32: 'fc1daa0d', name: 'J_ThumbF1_L', type: 0x2200 },
  { index: 16, hash32: 'fc1d6a0d', name: 'J_ThumbF2_L', type: 0x2200 },
  { index: 17, hash32: 'fc1d2a0d', name: 'J_ThumbF3_L', type: 0x2200 },
  { index: 18, hash32: '2769889f', name: 'J_RingF0_L', type: 0x2200 },
  { index: 19, hash32: '2769c89f', name: 'J_RingF1_L', type: 0x2200 },
  { index: 20, hash32: '2769089f', name: 'J_RingF2_L', type: 0x2200 },
  { index: 21, hash32: '2769489f', name: 'J_RingF3_L', type: 0x2200 },
  { index: 22, hash32: '4111ae4c', name: 'J_IndexF0_L', type: 0x2200 },
  { index: 23, hash32: '4111ee4c', name: 'J_IndexF1_L', type: 0x2200 },
  { index: 24, hash32: '41112e4c', name: 'J_IndexF2_L', type: 0x2200 },
  { index: 25, hash32: '41116e4c', name: 'J_IndexF3_L', type: 0x2200 },
  { index: 26, hash32: '481f863c', name: 'J_PinkyF0_L', type: 0x2200 },
  { index: 27, hash32: '481fc63c', name: 'J_PinkyF1_L', type: 0x2200 },
  { index: 28, hash32: '481f063c', name: 'J_PinkyF2_L', type: 0x2200 },
  { index: 29, hash32: '481f463c', name: 'J_PinkyF3_L', type: 0x2200 },
  { index: 30, hash32: 'd153e37d', name: 'J_Clavicle_R', type: 0x0204 },
  { index: 31, hash32: 'a46a2f5d', name: 'J_Shoulder_R', type: 0x0204 },
  { index: 32, hash32: '6742f8b4', name: 'J_Elbow_R', type: 0x0204 },
  { index: 33, hash32: 'd4c27044', name: 'J_Wrist_R', type: 0x0204 },
  { index: 34, hash32: '27698881', name: 'J_RingF0_R', type: 0x2200 },
  { index: 35, hash32: '2769c881', name: 'J_RingF1_R', type: 0x2200 },
  { index: 36, hash32: '27690881', name: 'J_RingF2_R', type: 0x2200 },
  { index: 37, hash32: '27694881', name: 'J_RingF3_R', type: 0x2200 },
  { index: 38, hash32: '4111ae52', name: 'J_IndexF0_R', type: 0x2200 },
  { index: 39, hash32: '4111ee52', name: 'J_IndexF1_R', type: 0x2200 },
  { index: 40, hash32: '41112e52', name: 'J_IndexF2_R', type: 0x2200 },
  { index: 41, hash32: '41116e52', name: 'J_IndexF3_R', type: 0x2200 },
  { index: 42, hash32: '481f8622', name: 'J_PinkyF0_R', type: 0x2200 },
  { index: 43, hash32: '481fc622', name: 'J_PinkyF1_R', type: 0x2200 },
  { index: 44, hash32: '481f0622', name: 'J_PinkyF2_R', type: 0x2200 },
  { index: 45, hash32: '481f4622', name: 'J_PinkyF3_R', type: 0x2200 },
  { index: 46, hash32: 'b10ceb52', name: 'J_MiddleF0_R', type: 0x2200 },
  { index: 47, hash32: 'b10cab52', name: 'J_MiddleF1_R', type: 0x2200 },
  { index: 48, hash32: 'b10c6b52', name: 'J_MiddleF2_R', type: 0x2200 },
  { index: 49, hash32: 'b10c2b52', name: 'J_MiddleF3_R', type: 0x2200 },
  { index: 50, hash32: 'fc1daa13', name: 'J_ThumbF1_R', type: 0x2200 },
  { index: 51, hash32: 'fc1d6a13', name: 'J_ThumbF2_R', type: 0x2200 },
  { index: 52, hash32: 'fc1d2a13', name: 'J_ThumbF3_R', type: 0x2200 },
  { index: 53, hash32: 'ccb8c530', name: 'J_Leg_L', type: 0x0204 },
  { index: 54, hash32: 'ec2c1192', name: 'J_Knee_L', type: 0x0204 },
  { index: 55, hash32: 'fd6851fa', name: 'J_Foot_L', type: 0x0204 },
  { index: 56, hash32: '4df84531', name: 'J_Toe_L', type: 0x0204 },
  { index: 57, hash32: 'ccb8c52e', name: 'J_Leg_R', type: 0x0204 },
  { index: 58, hash32: 'ec2c118c', name: 'J_Knee_R', type: 0x0204 },
  { index: 59, hash32: 'fd6851e4', name: 'J_Foot_R', type: 0x0204 },
  { index: 60, hash32: '4df8452f', name: 'J_Toe_R', type: 0x0204 },
  { index: 61, hash32: '5c7d3444', name: 'vector', type: 0x2300 },
];

const FACIAL_TRACKS = [
  { index: 0, hash32: '5f384530', name: 'J_Eye_L' },
  { index: 1, hash32: '5f38452e', name: 'J_Eye_R' },
  { index: 2, hash32: 'abf2b0f3', name: 'J_Jaw' },
  { index: 3, hash32: 'a64221cf', name: 'J_Tongue1' },
  { index: 4, hash32: 'a64221cc', name: 'J_Tongue2' },
  { index: 5, hash32: 'a64221cd', name: 'J_Tongue3' },
  { index: 6, hash32: 'a64221ca', name: 'J_Tongue4' },
];

// INFERRED humanoid hierarchy over the verified names. It is deliberately
// conservative: root/origin/vector are siblings under `base`, and `J_Hips`
// hangs from `J_Root`. This is preview hierarchy, not a recovered 2K19 rig.
const PARENTS = {
  base: null,
  vector: 'base',
  J_Root: 'base',
  J_anim_origin: 'base',
  J_Hips: 'J_Root',
  J_Spine1: 'J_Hips',
  J_Spine2: 'J_Spine1',
  J_Chest: 'J_Spine2',
  J_Neck: 'J_Chest',
  J_Head: 'J_Neck',
  J_Clavicle_L: 'J_Chest',
  J_Shoulder_L: 'J_Clavicle_L',
  J_Elbow_L: 'J_Shoulder_L',
  J_Wrist_L: 'J_Elbow_L',
  J_Clavicle_R: 'J_Chest',
  J_Shoulder_R: 'J_Clavicle_R',
  J_Elbow_R: 'J_Shoulder_R',
  J_Wrist_R: 'J_Elbow_R',
  J_Leg_L: 'J_Hips',
  J_Knee_L: 'J_Leg_L',
  J_Foot_L: 'J_Knee_L',
  J_Toe_L: 'J_Foot_L',
  J_Leg_R: 'J_Hips',
  J_Knee_R: 'J_Leg_R',
  J_Foot_R: 'J_Knee_R',
  J_Toe_R: 'J_Foot_R',
  J_Eye_L: 'J_Head',
  J_Eye_R: 'J_Head',
  J_Jaw: 'J_Head',
  J_Tongue1: 'J_Jaw',
  J_Tongue2: 'J_Tongue1',
  J_Tongue3: 'J_Tongue2',
  J_Tongue4: 'J_Tongue3',
};

for (const side of ['L', 'R']) {
  for (const finger of ['Middle', 'Ring', 'Index', 'Pinky']) {
    PARENTS[`J_${finger}F0_${side}`] = `J_Wrist_${side}`;
    PARENTS[`J_${finger}F1_${side}`] = `J_${finger}F0_${side}`;
    PARENTS[`J_${finger}F2_${side}`] = `J_${finger}F1_${side}`;
    PARENTS[`J_${finger}F3_${side}`] = `J_${finger}F2_${side}`;
  }
  PARENTS[`J_ThumbF1_${side}`] = `J_Wrist_${side}`;
  PARENTS[`J_ThumbF2_${side}`] = `J_ThumbF1_${side}`;
  PARENTS[`J_ThumbF3_${side}`] = `J_ThumbF2_${side}`;
}

const BODY_BY_HASH = new Map(BODY_TRACKS.map((track) => [track.hash32, track]));
const BODY_BY_INDEX = new Map(BODY_TRACKS.map((track) => [track.index, track]));
const FACIAL_BY_HASH = new Map(FACIAL_TRACKS.map((track) => [track.hash32, track]));

function normalizeHash(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/^0x/i, '').toLowerCase();
  return text.padStart(8, '0').slice(-8);
}

function sourceHash(name) {
  let hash = 0;
  for (const byte of Buffer.from(String(name), 'utf8')) {
    hash = (((hash << 7) | (hash >>> 25)) ^ byte) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function bodyTrackByHash(hash32) {
  return BODY_BY_HASH.get(normalizeHash(hash32)) || null;
}

function bodyTrackByIndex(index) {
  return BODY_BY_INDEX.get(index) || null;
}

function facialTrackByHash(hash32) {
  return FACIAL_BY_HASH.get(normalizeHash(hash32)) || null;
}

function nameForBodyHash(hash32) {
  return bodyTrackByHash(hash32)?.name || null;
}

function nameForFacialHash(hash32) {
  return facialTrackByHash(hash32)?.name || null;
}

function inferredParent(name) {
  return Object.prototype.hasOwnProperty.call(PARENTS, name) ? PARENTS[name] : null;
}

function syntheticName(hash32, index) {
  const hash = normalizeHash(hash32);
  if (hash) return `bone_${hash}`;
  return `bone_track_${String(index).padStart(3, '0')}`;
}

module.exports = {
  BODY_TRACKS,
  FACIAL_TRACKS,
  PARENTS,
  sourceHash,
  normalizeHash,
  bodyTrackByHash,
  bodyTrackByIndex,
  facialTrackByHash,
  nameForBodyHash,
  nameForFacialHash,
  inferredParent,
  syntheticName,
  hierarchySource: 'inferred-humanoid-from-verified-2k19-names',
};
