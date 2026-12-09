#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — generate / verify the private password reuse blocklist (Phase 4.4)
//
//   node scripts/password-blocklist.js --out /data/config/password-blocklist.json
//   node scripts/password-blocklist.js --out <file> --extra-hashes <file with one SHA-256 hex per line>
//   node scripts/password-blocklist.js --verify <file>
//
// The file holds SHA-256 digests only (never a plaintext password). It always includes the
// retired shared credential(s) listed in scripts/assign-admin-role.js (RETIRED_PASSWORD_SHA256).
// The application reads it from PASSWORD_BLOCKLIST_FILE (frontend/lib/auth/password-policy.ts);
// in production that variable is required, otherwise every password-setting path refuses (503).
// The output must be outside the repository, must not exist yet (never overwritten) and is
// written with mode 0600. Nothing secret is printed: only counts and the file path.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { RETIRED_PASSWORD_SHA256 } = require('./assign-admin-role');

const FORMAT = '10q-password-blocklist/1';
const REPO = path.resolve(__dirname, '..');
const HEX = /^[0-9a-f]{64}$/;

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') o.out = argv[++i];
    else if (a === '--extra-hashes') o.extra = argv[++i];
    else if (a === '--verify') o.verify = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

function validate(doc) {
  const problems = [];
  if (!doc || doc.format !== FORMAT) problems.push(`format must be ${FORMAT}`);
  if (!doc || doc.algorithm !== 'sha256') problems.push('algorithm must be sha256');
  if (!doc || !Array.isArray(doc.hashes) || doc.hashes.length === 0) problems.push('hashes must be a non-empty array');
  else if (!doc.hashes.every((h) => typeof h === 'string' && HEX.test(h))) problems.push('every hash must be 64 lower-case hex characters');
  return problems;
}

function buildBlocklist({ extraHashes = [] } = {}) {
  const bad = extraHashes.filter((h) => !HEX.test(h));
  if (bad.length) throw new Error(`${bad.length} extra hash line(s) are not 64 lower-case hex characters`);
  const hashes = [...new Set([...RETIRED_PASSWORD_SHA256, ...extraHashes])].sort();
  return { format: FORMAT, algorithm: 'sha256', createdAt: new Date().toISOString(), note: 'Private password reuse blocklist (SHA-256 digests only). Do not commit or publish.', hashes };
}

function writeBlocklist(out, opts) {
  const file = path.resolve(out);
  const rel = path.relative(REPO, file);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error('the blocklist file must be outside the repository');
  const doc = buildBlocklist(opts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 1) + '\n', { flag: 'wx', mode: 0o600 });
  return { file, count: doc.hashes.length };
}

module.exports = { FORMAT, buildBlocklist, writeBlocklist, validate };

if (require.main === module) {
  try {
    const a = parseArgs(process.argv.slice(2));
    if (a.verify) {
      const problems = validate(JSON.parse(fs.readFileSync(path.resolve(a.verify), 'utf8')));
      if (problems.length) { console.error(`INVALID: ${problems.join('; ')}`); process.exit(1); }
      console.log('VALID blocklist');
    } else if (a.out) {
      const extra = a.extra ? fs.readFileSync(path.resolve(a.extra), 'utf8').split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean) : [];
      const r = writeBlocklist(a.out, { extraHashes: extra });
      console.log(`written ${r.file} (${r.count} digests, mode 0600). Set PASSWORD_BLOCKLIST_FILE to this path.`);
    } else {
      console.error('usage: --out <file> [--extra-hashes <file>] | --verify <file>'); process.exit(2);
    }
  } catch (e) {
    console.error(`[password-blocklist] REFUSED: ${e.code === 'EEXIST' ? 'the output file already exists (never overwritten)' : e.message}`);
    process.exit(2);
  }
}
