#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — legacy database-writing tools refuse unsafe execution (owner-approved 2026-12-04;
// registered-sandbox boundary, Phase 4.9 follow-up W-49-1)
// Runs each legacy tool in a child process with unsafe / missing settings and checks it refuses
// (exit code 2) BEFORE opening any database. Allowed runs use a direct child of a REGISTERED
// disposable sandbox (createDisposableSandbox); the OS temp folder itself grants nothing, so this
// suite is also safe when the repository lives under %TEMP%.
// The development commerce database, backups/, the repository's top level and frontend/ are
// fingerprinted before and after (must be identical).
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { createDisposableSandbox, MARKER_NAME } = require('./lib/legacy-db-tool-guard');
const repoRoot = path.resolve(__dirname, '..');
const DEV_DB = path.join(repoRoot, 'database', 'pg_commerce_dev');
const TOOLS = [
  { name: 'run-commerce-migrations', file: 'scripts/run-commerce-migrations.mjs' },
  { name: 'run-learning-migrations', file: 'scripts/run-learning-migrations.mjs' },
  { name: 'apply-commerce-migration', file: 'scripts/apply-commerce-migration.js' },
  { name: 'reinit-commerce-db', file: 'scripts/reinit-commerce-db.js', destructive: true },
];

function hashTree(dir) {
  const h = crypto.createHash('sha256');
  if (!fs.existsSync(dir)) return 'missing';
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { h.update(path.relative(dir, p)); h.update(fs.readFileSync(p)); }
    }
  })(dir);
  return h.digest('hex');
}
/** Cheap fingerprint of a large folder: its entry names (one level) plus the bytes of a few anchor files. */
function shallowPrint(dir, anchors = []) {
  const h = crypto.createHash('sha256');
  if (!fs.existsSync(dir)) return 'missing';
  for (const n of fs.readdirSync(dir).sort()) h.update(n + '\n');
  for (const a of anchors) { const p = path.join(dir, a); h.update(fs.existsSync(p) ? fs.readFileSync(p) : Buffer.from('missing:' + a)); }
  return h.digest('hex');
}

let passed = 0, failed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e.message}`); } };
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const baseEnv = () => {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^(LEGACY_DB_TOOL_|DATABASE_URL$|NODE_ENV$|DATA_STORE_DIR$)/.test(k)) delete e[k];
  return e;
};
const run = (tool, extra = {}) => {
  const r = spawnSync(process.execPath, [path.join(repoRoot, tool.file)], { cwd: repoRoot, env: { ...baseEnv(), ...extra }, encoding: 'utf8', timeout: 120000 });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
};
const refused = (r, text) => r.code === 2 && r.out.includes('[REFUSED]') && r.out.includes('Supported workflow') && (!text || r.out.includes(text));

const prints = () => ({
  dev: hashTree(DEV_DB),
  backups: hashTree(path.join(repoRoot, 'backups')),
  top: shallowPrint(repoRoot, ['package.json', 'package-lock.json']),
  frontend: shallowPrint(path.join(repoRoot, 'frontend'), ['package.json', 'tsconfig.json', 'next.config.ts', 'next.config.js', 'next.config.mjs']),
  database: shallowPrint(path.join(repoRoot, 'database')),
});
const before = prints();

// One registered sandbox for allowed targets; plain (unregistered) temp directories for refusals.
const sandbox = createDisposableSandbox({ label: 'guard-test' });
const tmpTarget = (name) => path.join(sandbox, `${name}-db`);
const unregistered = fs.mkdtempSync(path.join(os.tmpdir(), '10q-unregistered-'));
const copiedMarkerDir = fs.mkdtempSync(path.join(os.tmpdir(), '10q-copied-marker-'));
fs.copyFileSync(path.join(sandbox, MARKER_NAME), path.join(copiedMarkerDir, MARKER_NAME));
// Links / junctions: one inside the sandbox pointing at the repository's frontend/, one pointing at the sandbox.
let junctionToFrontend = null, junctionToSandbox = null;
try { junctionToFrontend = path.join(sandbox, 'link-to-frontend'); fs.symlinkSync(path.join(repoRoot, 'frontend'), junctionToFrontend, 'junction'); } catch { junctionToFrontend = null; }
const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-link-parent-'));
try { junctionToSandbox = path.join(linkParent, 'via'); fs.symlinkSync(sandbox, junctionToSandbox, 'junction'); } catch { junctionToSandbox = null; }
// A marker forged INSIDE the repository (database/ is git-ignored); removed at the end.
const forgedInRepo = fs.mkdtempSync(path.join(repoRoot, 'database', '.legacy-guard-forged-'));
fs.writeFileSync(path.join(forgedInRepo, MARKER_NAME), JSON.stringify({ kind: '10q-legacy-db-disposable-sandbox', version: 1, root: fs.realpathSync(forgedInRepo), nonce: crypto.randomBytes(16).toString('hex') }));

// Targets that must be refused by EVERY tool (destructive or not), wherever the repository lives.
const NEVER = [
  ['the repository root', repoRoot],
  ['the repository root (relative ".")', '.'],
  ['frontend/ (absolute)', path.join(repoRoot, 'frontend')],
  ['frontend (relative)', 'frontend'],
  ['scripts/', path.join(repoRoot, 'scripts')],
  ['the OS temp folder itself', os.tmpdir()],
  ['a new directory directly in the OS temp folder', path.join(os.tmpdir(), `10q-guard-probe-${process.pid}`)],
  ['a child of an UNREGISTERED temp directory', path.join(unregistered, 'db')],
  ['an unregistered temp directory itself', unregistered],
  ['a child of a directory holding a COPIED marker', path.join(copiedMarkerDir, 'db')],
  ['the sandbox root itself (would delete the marker)', sandbox],
  ['the sandbox marker file', path.join(sandbox, MARKER_NAME)],
  ['a grandchild of the sandbox', path.join(sandbox, 'a', 'b')],
  ['backups/ recovery candidates', path.join(repoRoot, 'backups', 'recovery_candidates')],
];
if (junctionToFrontend) NEVER.push(['a sandbox junction pointing at frontend/', junctionToFrontend]);
if (junctionToSandbox) NEVER.push(['a child reached through a junction to the sandbox', path.join(junctionToSandbox, 'db')]);

console.log('\nLegacy database-writing tools');
console.log(`  (repository: ${repoRoot}; inside OS temp: ${(() => { const rel = path.relative(os.tmpdir(), repoRoot); return rel.startsWith('..') || path.isAbsolute(rel) ? 'no' : 'YES'; })()})`);
for (const t of TOOLS) {
  const confirm = { LEGACY_DB_TOOL_CONFIRM: t.name };
  test(`${t.name}: refuses by default (no confirmation)`, () => { const r = run(t); assert(refused(r, 'refused by default'), `${r.code} ${r.out.slice(0, 300)}`); });
  test(`${t.name}: refuses NODE_ENV=production`, () => { const r = run(t, { ...confirm, NODE_ENV: 'production', LEGACY_DB_TOOL_TARGET: tmpTarget(t.name) }); assert(refused(r, 'NODE_ENV=production'), r.out.slice(0, 300)); });
  test(`${t.name}: refuses when DATABASE_URL is set (real PostgreSQL / production)`, () => { const r = run(t, { ...confirm, DATABASE_URL: 'postgresql://user:pw@db.example.invalid:5432/prod', LEGACY_DB_TOOL_TARGET: tmpTarget(t.name) }); assert(refused(r, 'DATABASE_URL'), r.out.slice(0, 300)); });
  test(`${t.name}: refuses without an explicit target (no default, no fallback)`, () => { const r = run(t, confirm); assert(refused(r, 'no default target'), r.out.slice(0, 300)); });
  test(`${t.name}: refuses URL targets`, () => { const r = run(t, { ...confirm, LEGACY_DB_TOOL_TARGET: 'postgresql://u:p@127.0.0.1:5432/x' }); assert(refused(r), r.out.slice(0, 200)); });
  test(`${t.name}: refuses the repository, unrelated / unregistered temp directories, copied markers, links and the sandbox root (${NEVER.length} targets)`, () => {
    for (const [label, target] of NEVER) {
      const r = run(t, { ...confirm, LEGACY_DB_TOOL_TARGET: target });
      assert(refused(r), `${label} (${target}): ${r.code} ${r.out.slice(0, 220)}`);
    }
  });
  test(`${t.name}: refuses a target inside DATA_STORE_DIR even in a registered sandbox`, () => {
    const r = run(t, { ...confirm, LEGACY_DB_TOOL_TARGET: tmpTarget(t.name), DATA_STORE_DIR: sandbox });
    assert(refused(r, 'DATA_STORE_DIR'), r.out.slice(0, 300));
  });
  test(`${t.name}: wrong confirmation value is refused`, () => { const r = run(t, { LEGACY_DB_TOOL_CONFIRM: 'yes', LEGACY_DB_TOOL_TARGET: tmpTarget(t.name) }); assert(refused(r), r.out.slice(0, 300)); });
  if (t.destructive) {
    test(`${t.name}: destructive tool refuses the recovered development database even with confirmation`, () => {
      const r = run(t, { ...confirm, LEGACY_DB_TOOL_TARGET: DEV_DB });
      assert(refused(r, 'registered disposable sandbox') && r.out.includes('the recovered development database'), r.out.slice(0, 400));
    });
    test(`${t.name}: destructive tool refuses the repository database/ folder and a marker forged inside the repository`, () => {
      for (const target of [path.join(repoRoot, 'database'), path.join(repoRoot, 'database', 'p49-probe-db'), path.join(forgedInRepo, 'db')]) {
        const r = run(t, { ...confirm, LEGACY_DB_TOOL_TARGET: target });
        assert(refused(r, 'registered disposable sandbox'), `${target}: ${r.code} ${r.out.slice(0, 220)}`);
      }
      assert(!fs.existsSync(path.join(repoRoot, 'database', 'p49-probe-db')), 'probe target was created');
    });
  }
}
test('createDisposableSandbox refuses a base inside the repository', () => {
  let threw = false;
  try { createDisposableSandbox({ base: path.join(repoRoot, 'database'), label: 'inrepo' }); } catch (e) { threw = /outside the repository/.test(e.message); }
  assert(threw, 'sandbox inside the repository was created');
  assert(!fs.readdirSync(path.join(repoRoot, 'database')).some((n) => n.startsWith('10q-legacy-db-inrepo-')), 'leftover in-repo sandbox directory');
});
test('allowed only with confirmation + a registered sandbox child (run-commerce-migrations on a fresh child)', () => {
  const target = path.join(sandbox, 'positive-db');
  const r = run(TOOLS[0], { LEGACY_DB_TOOL_CONFIRM: 'run-commerce-migrations', LEGACY_DB_TOOL_TARGET: target });
  assert(r.out.includes('[legacy-db-tool-guard] run-commerce-migrations: explicit target') && r.out.includes('(registered disposable sandbox)') && !r.out.includes('[REFUSED]'), r.out.slice(0, 300));
  assert(fs.existsSync(target), 'sandbox target not created');
  console.log(`        (tool exit code ${r.code}; legacy alphabetical runner on a fresh directory)`);
});
test('destructive tool runs on a registered sandbox child and touches nothing else (marker kept)', () => {
  const target = path.join(sandbox, 'reinit-db');
  fs.mkdirSync(target); fs.writeFileSync(path.join(target, 'old.txt'), 'x');
  const sibling = path.join(sandbox, 'sibling'); fs.mkdirSync(sibling); fs.writeFileSync(path.join(sibling, 'keep.txt'), 'keep');
  const r = run(TOOLS[3], { LEGACY_DB_TOOL_CONFIRM: 'reinit-commerce-db', LEGACY_DB_TOOL_TARGET: target });
  assert(r.out.includes('(registered disposable sandbox)') && !r.out.includes('[REFUSED]'), r.out.slice(0, 300));
  assert(!fs.existsSync(path.join(target, 'old.txt')), 'target was not reinitialised');
  assert(fs.readFileSync(path.join(sibling, 'keep.txt'), 'utf8') === 'keep' && fs.existsSync(path.join(sandbox, MARKER_NAME)), 'sibling or marker changed');
  console.log(`        (tool exit code ${r.code})`);
});
const after = prints();
test('the development commerce database is byte-identical after all runs', () => assert(after.dev === before.dev, 'development database changed'));
test('backups/ (incident evidence, recovery candidates) are byte-identical after all runs', () => assert(after.backups === before.backups, 'backups changed'));
test('repository top level, frontend/ and database/ listings are unchanged (nothing created or deleted)', () => {
  // forgedInRepo is still present here (removed below), so compare database/ without it.
  assert(after.top === before.top, 'repository top level changed');
  assert(after.frontend === before.frontend, 'frontend/ changed');
});

const linkGone = (p) => { try { fs.lstatSync(p); return false; } catch { return true; } };
for (const p of [junctionToFrontend, junctionToSandbox]) { if (p) try { fs.unlinkSync(p); } catch { try { fs.rmdirSync(p); } catch {} } }
// Never recurse into a directory that still holds a link to real data: leave it for manual removal instead.
const safeToRemove = (!junctionToFrontend || linkGone(junctionToFrontend)) && (!junctionToSandbox || linkGone(junctionToSandbox));
if (!safeToRemove) console.log(`  NOTE  a junction could not be removed; left in place for manual removal: ${sandbox}, ${linkParent}`);
for (const d of [unregistered, copiedMarkerDir, forgedInRepo, ...(safeToRemove ? [sandbox, linkParent] : [])]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
test('database/ listing is back to its original state after clean-up', () => assert(prints().database === before.database, 'database/ listing changed'));
test('frontend/ still exists after clean-up (junction removed without following it)', () => assert(fs.existsSync(path.join(repoRoot, 'frontend', 'package.json')), 'frontend/package.json missing'));
console.log(`\nResult: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
