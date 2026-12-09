#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — legacy database-writing tools refuse unsafe execution (owner-approved 2026-12-04)
// Runs each legacy tool in a child process with unsafe / missing settings and checks it refuses
// (exit code 2) BEFORE opening any database. The only allowed run uses a fresh OS-temp target.
// The development commerce database and backups/ are hashed before and after (must be identical).
// No tool is ever pointed at the development database except to verify that it is refused.
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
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

const devBefore = hashTree(DEV_DB);
const backupsBefore = hashTree(path.join(repoRoot, 'backups'));
const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-legacy-guard-'));

console.log('\nLegacy database-writing tools');
for (const t of TOOLS) {
  const confirm = { LEGACY_DB_TOOL_CONFIRM: t.name };
  const tmpTarget = path.join(tmpParent, `${t.name}-db`);
  test(`${t.name}: refuses by default (no confirmation)`, () => { const r = run(t); assert(refused(r, 'refused by default'), `${r.code} ${r.out.slice(0, 300)}`); });
  test(`${t.name}: refuses NODE_ENV=production`, () => { const r = run(t, { ...confirm, NODE_ENV: 'production', LEGACY_DB_TOOL_TARGET: tmpTarget }); assert(refused(r, 'NODE_ENV=production'), r.out.slice(0, 300)); });
  test(`${t.name}: refuses when DATABASE_URL is set (real PostgreSQL / production)`, () => { const r = run(t, { ...confirm, DATABASE_URL: 'postgresql://user:pw@db.example.invalid:5432/prod', LEGACY_DB_TOOL_TARGET: tmpTarget }); assert(refused(r, 'DATABASE_URL'), r.out.slice(0, 300)); });
  test(`${t.name}: refuses without an explicit target (no default, no fallback)`, () => { const r = run(t, confirm); assert(refused(r, 'no default target'), r.out.slice(0, 300)); });
  test(`${t.name}: refuses URL targets, backups/ (incident evidence) and paths outside database/ or temp`, () => {
    for (const target of ['postgresql://u:p@127.0.0.1:5432/x', path.join(repoRoot, 'backups', 'recovery_candidates'), path.join(repoRoot, 'frontend')]) {
      const r = run(t, { ...confirm, LEGACY_DB_TOOL_TARGET: target });
      assert(refused(r), `${target}: ${r.code} ${r.out.slice(0, 200)}`);
    }
  });
  test(`${t.name}: wrong confirmation value is refused`, () => { const r = run(t, { LEGACY_DB_TOOL_CONFIRM: 'yes', LEGACY_DB_TOOL_TARGET: tmpTarget }); assert(refused(r), r.out.slice(0, 300)); });
  if (t.destructive) {
    test(`${t.name}: destructive tool refuses the recovered development database even with confirmation`, () => {
      const r = run(t, { ...confirm, LEGACY_DB_TOOL_TARGET: DEV_DB });
      assert(refused(r, 'OS temp folder'), r.out.slice(0, 300));
    });
  }
}
test('allowed only with confirmation + explicit disposable temp target (run-commerce-migrations on a fresh temp directory)', () => {
  const target = path.join(tmpParent, 'positive-db');
  const r = run(TOOLS[0], { LEGACY_DB_TOOL_CONFIRM: 'run-commerce-migrations', LEGACY_DB_TOOL_TARGET: target });
  assert(r.out.includes('[legacy-db-tool-guard] run-commerce-migrations: explicit target') && !r.out.includes('[REFUSED]'), r.out.slice(0, 300));
  assert(fs.existsSync(target), 'temp target not created');
  console.log(`        (tool exit code ${r.code}; legacy alphabetical runner on a fresh directory)`);
});
test('the development commerce database is byte-identical after all runs', () => assert(hashTree(DEV_DB) === devBefore, 'development database changed'));
test('backups/ (incident evidence, recovery candidates) are byte-identical after all runs', () => assert(hashTree(path.join(repoRoot, 'backups')) === backupsBefore, 'backups changed'));
try { fs.rmSync(tmpParent, { recursive: true, force: true }); } catch {}
console.log(`\nResult: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
