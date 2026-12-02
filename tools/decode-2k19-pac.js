'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Decode a WWE 2K19 PAC/HSPC event container to a decoded YANM body.
 *
 * The repository has no in-process PAC decoder. The canonical chain is:
 *   1. Python: extract_2k19_pac.py parses HSPC and decompresses Yukes BPE.
 *   2. AuroraPac19Helper.exe parses SHDC (and EPK8/PACH/EPAC), flattens the
 *      children and decompresses ZLIB/OODL.
 *   3. This module selects the child whose bytes parse as a 2K19 body
 *      (10 interleaved body/facial sections for an entrance, 2 for a victory,
 *      or one 62-track section for a child motion), then returns those bytes.
 *
 * The original PAC is only read. Work happens in a temp directory that is
 * removed unless keepWork is set.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { decode } = require('./yanm-keyframes');

const PYTHON_EXTRACTOR = path.join(__dirname, 'extract_2k19_pac.py');
const DEFAULT_HELPER = path.resolve(
  __dirname,
  '../../umbrella-app/app/tools/pac19-helper/AuroraPac19Helper.exe'
);

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sniff(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4) return { type: 'short', container: false, motion: false };
  const magic = bytes.subarray(0, 4).toString('latin1');
  if (magic === 'HSPC' || magic === 'SHDC' || magic === 'EPK8' || magic === 'EPAC' || magic === 'PACH') {
    return { type: magic, container: true, motion: false };
  }
  if (magic === 'BPE ' || magic.startsWith('BPE')) return { type: 'BPE', container: false, intermediate: true, motion: false };
  if (magic === 'ZLIB' || magic === 'OODL') return { type: magic, container: false, intermediate: true, motion: false };
  if (magic === '0FOP') return { type: '0FOP', container: false, intermediate: true, motion: false, eventSidecar: true };
  if (magic === 'YANM') return { type: 'YANM', container: false, motion: true };
  if (bytes.length >= 0x28 && bytes.subarray(0x24, 0x28).toString('latin1') === 'root') {
    return { type: 'YANMPack', container: false, motion: true };
  }
  return { type: 'unknown', container: false, motion: false };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: options.maxBuffer || 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) {
    const error = new Error(`${options.label || command} could not run: ${result.error.message}`);
    error.code = result.error.code;
    throw error;
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(`${options.label || command} failed${detail ? `: ${detail}` : ` (exit ${result.status})`}`);
  }
  return result.stdout;
}

function resolvePython(explicit) {
  const candidates = [];
  if (explicit) candidates.push({ command: explicit, prefix: [] });
  if (process.env.AURORA_PYTHON) candidates.push({ command: process.env.AURORA_PYTHON, prefix: [] });
  candidates.push({ command: 'python', prefix: [] }, { command: 'py', prefix: ['-3'] });
  for (const candidate of candidates) {
    try {
      run(candidate.command, [...candidate.prefix, '--version'], { label: `${candidate.command} --version` });
      return candidate;
    } catch {
      // try the next interpreter
    }
  }
  throw new Error(
    'Python 3 is required to decode WWE 2K19 BPE animation containers. ' +
      'Install Python 3 and ensure "python" is on PATH, or pass --python <path>. ' +
      `Tried: ${candidates.map((candidate) => candidate.command).join(', ')}.`
  );
}

function resolveFile(explicit, envName, fallback, label, hint) {
  const candidate = explicit || process.env[envName] || fallback;
  if (!candidate) throw new Error(`${label} was not found. ${hint || ''}`.trim());
  const resolved = path.resolve(candidate);
  if (!fs.existsSync(resolved)) throw new Error(`${label} was not found at ${resolved}. ${hint || ''}`.trim());
  return resolved;
}

function helperRequest(helper, request, label) {
  const requestPath = path.join(os.tmpdir(), `aurora-pac19-request-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  try {
    fs.writeFileSync(requestPath, JSON.stringify(request));
    const stdout = run(helper, [requestPath], { label, maxBuffer: 128 * 1024 * 1024 });
    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
    try {
      return JSON.parse(line);
    } catch {
      throw new Error(`${label} returned unreadable JSON: ${stdout.slice(0, 500)}`);
    }
  } finally {
    fs.rmSync(requestPath, { force: true });
  }
}

function isMotionLayout(sections) {
  const counts = sections.map((section) => section.tracks.length);
  if (sections.length === 2 && counts[0] === 62 && counts[1] === 7) return 'victory';
  if (sections.length === 10 && counts.every((count, index) => count === (index % 2 === 0 ? 62 : 7))) return 'entrance';
  if (sections.length === 1 && counts[0] === 62) return 'child';
  return null;
}

function scoreCandidate(buffer) {
  let sections;
  try {
    sections = decode(buffer);
  } catch {
    return null;
  }
  const kind = isMotionLayout(sections);
  const counts = sections.map((section) => section.tracks.length);
  const score = kind === 'entrance' ? 3000 : kind === 'victory' ? 2000 : kind === 'child' ? 1000 : 100 + sections.length;
  return {
    buffer,
    kind: kind || 'generic',
    sections: sections.length,
    trackCounts: counts,
    score: score + sections.reduce((sum, section) => sum + section.tracks.length, 0) / 1000,
  };
}

function chooseCandidate(candidates, expected) {
  const parsed = candidates
    .map((candidate) => ({ ...candidate, parsed: scoreCandidate(candidate.buffer) }))
    .filter((candidate) => candidate.parsed);
  if (!parsed.length) return null;
  const preferred = expected ? parsed.filter((candidate) => candidate.parsed.kind === expected) : [];
  const pool = preferred.length ? preferred : parsed;
  pool.sort((a, b) => b.parsed.score - a.parsed.score || b.buffer.length - a.buffer.length);
  return pool[0];
}

function decodePacMotion(pacPath, options = {}) {
  const resolved = path.resolve(pacPath);
  if (!fs.existsSync(resolved)) throw new Error(`Input not found: ${resolved}`);
  const source = fs.readFileSync(resolved);
  const info = sniff(source);
  if (!info.container) throw new Error(`${resolved} is ${info.type}, not a PAC/HSPC container`);

  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aurora-2k19-pac-'));
  const archives = [];
  const directCandidates = [];

  try {
    if (info.type === 'HSPC') {
      const python = resolvePython(options.python);
      run(python.command, [...python.prefix, PYTHON_EXTRACTOR, resolved, workRoot], {
        label: '2K19 HSPC/BPE extraction (extract_2k19_pac.py)',
      });
      const manifestPath = path.join(workRoot, 'manifest.json');
      if (!fs.existsSync(manifestPath)) throw new Error('extract_2k19_pac.py did not write manifest.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      for (const entry of manifest.entries || []) {
        if (entry.unpacked_type === 'SHDC' && entry.unpacked_file) {
          archives.push(path.join(workRoot, entry.unpacked_file));
        } else if (entry.unpacked_type === 'YANM' || entry.unpacked_type === 'YANMPack') {
          if (entry.unpacked_file) directCandidates.push(path.join(workRoot, entry.unpacked_file));
        } else if (entry.stored_type === 'SHDC') {
          const stem = `${String(entry.index).padStart(2, '0')}_${entry.name}`;
          const stored = path.join(workRoot, `${stem}.stored.bin`);
          if (fs.existsSync(stored)) archives.push(stored);
        }
      }
      if (!archives.length) throw new Error('No SHDC container was found in the HSPC archive.');
    } else {
      archives.push(resolved);
    }

    if (!archives.length && !directCandidates.length) throw new Error('No SHDC container or direct YANM motion was found in the PAC archive.');
    let helper = null;
    if (archives.length) {
      helper = resolveFile(
        options.helper,
        'AURORA_PAC19_HELPER',
        DEFAULT_HELPER,
        'AuroraPac19Helper.exe',
        'Build it with "cd umbrella-app; npm run build:pac19-helper" or pass --helper <path>.'
      );
    }
    const extracted = [];
    for (const file of directCandidates) {
      if (!fs.existsSync(file)) continue;
      extracted.push({ buffer: fs.readFileSync(file), file, entryId: `manifest:${path.basename(file)}`, type: 'direct' });
    }
    for (const archive of archives) {
      const inspected = helperRequest(helper, { action: 'inspect', archivePath: archive }, 'PAC inspect');
      const entries = Array.isArray(inspected.Entries) ? inspected.Entries : [];
      const leaves = entries.filter(
        (entry) =>
          entry &&
          entry.Extractable !== false &&
          entry.Id &&
          !['SHDC', 'HSPC', 'EPAC', 'EPK8', 'PACH', 'BPE'].includes(entry.Type)
      );
      if (!leaves.length) continue;
      const needsOodle = leaves.some((entry) => entry.Type === 'OODL');
      let oodle = null;
      if (needsOodle) {
        oodle = resolveFile(
          options.oodle,
          'AURORA_OODLE_DLL',
          process.env.AURORA_WWE2K19_DIR ? path.join(process.env.AURORA_WWE2K19_DIR, 'oo2core_6_win64.dll') : null,
          'WWE 2K19 Oodle library',
          'This PAC contains OODL payloads. Pass --oodle "<WWE 2K19 folder>\\oo2core_6_win64.dll".'
        );
      }
      const extractDir = path.join(workRoot, `extract-${extracted.length}`);
      fs.mkdirSync(extractDir, { recursive: true });
      const request = {
        action: 'extract',
        archivePath: archive,
        outputRoot: extractDir,
        entryIds: leaves.map((entry) => entry.Id),
        overwrite: true,
      };
      if (oodle) request.oodlePath = oodle;
      const result = helperRequest(helper, request, 'PAC extract');
      for (const item of result.Results || []) {
        const file = path.join(extractDir, item.File);
        if (!fs.existsSync(file)) continue;
        const buffer = fs.readFileSync(file);
        extracted.push({ buffer, file, entryId: item.Id, type: 'extracted' });
      }
    }
    if (!extracted.length) throw new Error('PAC extraction produced no candidate motion files.');

    const chosen = chooseCandidate(extracted, options.expect);
    if (!chosen) {
      const details = extracted
        .map((candidate) => {
          try {
            const sections = decode(candidate.buffer);
            return `${candidate.entryId}: ${sections.length} sections [${sections.map((section) => section.tracks.length).join(',')}]`;
          } catch {
            return `${candidate.entryId}: not YANM`;
          }
        })
        .join('; ');
      throw new Error(`No YANM/YANMPack motion body was found in the PAC. Candidates: ${details || 'none'}.`);
    }

    const buffer = chosen.parsed.buffer;
    return {
      buffer,
      sourcePath: resolved,
      sourceSha256: sha256(source),
      sourceBytes: source.length,
      container: info.type,
      kind: chosen.parsed.kind,
      sections: chosen.parsed.sections,
      trackCounts: chosen.parsed.trackCounts,
      entryId: chosen.entryId || null,
      workRoot: options.keepWork ? workRoot : null,
    };
  } finally {
    if (!options.keepWork) fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

module.exports = {
  sniff,
  resolvePython,
  isMotionLayout,
  scoreCandidate,
  chooseCandidate,
  decodePacMotion,
  PYTHON_EXTRACTOR,
  DEFAULT_HELPER,
};
