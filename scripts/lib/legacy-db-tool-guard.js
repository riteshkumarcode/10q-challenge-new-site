// ==============================================================================
// 10Q CHALLENGE — guard for LEGACY database-writing tools (owner-approved 2026-12-04;
// sandbox registration added in Phase 4.9 follow-up, W-49-1)
//
// These old scripts wrote straight into database/pg_commerce_dev and bypassed the migration
// registry (frontend/lib/commerce/db.ts -> commerce.schema_migrations). They are kept for
// history but REFUSE TO RUN by default.
//
// Supported workflow (no legacy tool needed):
//   * Schema changes: add a versioned file under migrations/ and register it in
//     frontend/lib/commerce/db.ts. The application applies pending migrations once, in registry
//     order, records them in commerce.schema_migrations, and (on PostgreSQL) holds an advisory
//     lock. Never rename or re-run migration files by hand.
//   * Verification: run the isolated suites (they create disposable databases), or point
//     ENTITLE_PG_URL / ORDER_PG_URL at a disposable local PostgreSQL.
//
// Explicit opt-in:
//   LEGACY_DB_TOOL_CONFIRM=<tool name>   must equal the tool's name
//   LEGACY_DB_TOOL_TARGET=<directory>    explicit PGlite directory; there is NO default and no fallback
//
// Authorization boundary (W-49-1): a REGISTERED DISPOSABLE SANDBOX, never a folder's location.
//   A sandbox is a directory created by createDisposableSandbox(). It holds a marker file
//   (MARKER_NAME) that records the sandbox's own real path and a random nonce. A target is
//   disposable only when it is a DIRECT CHILD of such a sandbox, reached without links or
//   junctions, and the sandbox lies outside this repository. Being inside the OS temp folder
//   grants nothing: an unregistered temp directory, the temp folder itself and a repository that
//   happens to live under %TEMP% are all refused.
//
// Always refused: NODE_ENV=production, DATABASE_URL set (a real PostgreSQL server), URL-like
// targets, targets inside backups/ (incident evidence) or DATA_STORE_DIR, and anything that is
// neither a registered sandbox child nor (non-destructive tools only) inside this repository's
// database/ folder. Destructive tools accept registered sandbox children ONLY, so the
// development database can never be deleted by them.
// ==============================================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const repoRoot = path.resolve(__dirname, '..', '..');
const DEV_DB = path.join(repoRoot, 'database', 'pg_commerce_dev');
const MARKER_NAME = '.10q-disposable-db-sandbox.json';
const MARKER_KIND = '10q-legacy-db-disposable-sandbox';

function within(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const realpath = (p) => (fs.realpathSync.native || fs.realpathSync)(p);
const isFsRoot = (p) => samePath(path.parse(p).root.replace(/[\\/]+$/, ''), p.replace(/[\\/]+$/, ''));

/**
 * Create and register a new disposable sandbox. `base` only says WHERE it is created (default: the
 * OS temp folder); it is not an authorization. Returns the sandbox's real path. Targets for the
 * legacy tools are direct children of it, e.g. path.join(sandbox, 'db').
 */
function createDisposableSandbox({ base = os.tmpdir(), label = 'sandbox' } = {}) {
  const safeLabel = String(label).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'sandbox';
  const root = realpath(fs.mkdtempSync(path.join(base, `10q-legacy-db-${safeLabel}-`)));
  if (within(root, realpath(repoRoot))) {
    fs.rmdirSync(root);
    throw new Error(`a disposable sandbox must be outside the repository (${root})`);
  }
  const marker = { kind: MARKER_KIND, version: 1, root, nonce: crypto.randomBytes(16).toString('hex'), createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(root, MARKER_NAME), JSON.stringify(marker, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return root;
}

/** { ok: true, root } when `target` is a direct child of a registered sandbox; otherwise { ok: false, reason }. */
function registeredSandboxFor(target) {
  const no = (reason) => ({ ok: false, reason });
  const parent = path.dirname(target);
  if (samePath(parent, target)) return no('a filesystem root is never a sandbox');
  let st;
  try { st = fs.lstatSync(parent); } catch { return no('its parent directory does not exist (no registered sandbox)'); }
  if (st.isSymbolicLink() || !st.isDirectory()) return no('its parent is a link, junction or not a directory');
  let rp;
  try { rp = realpath(parent); } catch { return no('its parent cannot be resolved'); }
  if (!samePath(rp, path.resolve(parent))) return no('the path goes through a link or junction');
  if (isFsRoot(rp)) return no('a drive or filesystem root is never a sandbox');
  if (samePath(rp, realpath(os.tmpdir()))) return no('the OS temp folder itself is not a sandbox');
  if (within(rp, realpath(repoRoot)) || within(repoRoot, rp)) return no('a sandbox can neither be inside the repository nor contain it');
  let marker;
  try {
    const mst = fs.lstatSync(path.join(rp, MARKER_NAME));
    if (!mst.isFile()) return no('the sandbox marker is not a regular file');
    marker = JSON.parse(fs.readFileSync(path.join(rp, MARKER_NAME), 'utf8'));
  } catch { return no(`its parent is not a registered disposable sandbox (no valid ${MARKER_NAME})`); }
  if (!marker || marker.kind !== MARKER_KIND || marker.version !== 1) return no('the sandbox marker has the wrong kind or version');
  if (typeof marker.root !== 'string' || !samePath(path.resolve(marker.root), rp)) return no('the sandbox marker belongs to a different directory (copied or moved marker)');
  if (!/^[0-9a-f]{32}$/.test(String(marker.nonce || ''))) return no('the sandbox marker has no valid nonce');
  if (path.basename(target) === MARKER_NAME) return no('the sandbox marker itself is not a target');
  if (fs.existsSync(target) || isDanglingLink(target)) {
    const t = fs.lstatSync(target);
    if (t.isSymbolicLink()) return no('the target is a link or junction');
    if (!t.isDirectory()) return no('the target exists and is not a directory');
    if (!samePath(path.dirname(realpath(target)), rp)) return no('the target resolves outside the sandbox');
  }
  return { ok: true, root: rp };
}
function isDanglingLink(p) { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } }

/** Returns { target } when allowed; otherwise prints the reason and exits with code 2. */
function guardLegacyDbTool({ tool, purpose, destructive = false, env = process.env }) {
  const refuse = (reason) => {
    console.error(`\n[REFUSED] ${tool}: ${reason}`);
    console.error(`  Purpose (legacy): ${purpose}`);
    console.error('  This legacy tool writes directly to a commerce database and bypasses the migration registry.');
    console.error('  Supported workflow: register migrations in frontend/lib/commerce/db.ts; the application applies');
    console.error('  them once, in order, and records them in commerce.schema_migrations. For verification use the');
    console.error('  isolated test suites (disposable databases). See scripts/lib/legacy-db-tool-guard.js.\n');
    process.exit(2);
  };

  if (String(env.NODE_ENV || '').toLowerCase() === 'production') refuse('NODE_ENV=production. Production databases are never a valid target.');
  if (env.DATABASE_URL) refuse('DATABASE_URL is set (a real PostgreSQL server, possibly production). Unset it; this tool only targets local PGlite directories.');
  if (env.LEGACY_DB_TOOL_CONFIRM !== tool) refuse(`refused by default. To run it, set LEGACY_DB_TOOL_CONFIRM=${tool} and an explicit LEGACY_DB_TOOL_TARGET.`);
  const raw = String(env.LEGACY_DB_TOOL_TARGET || '').trim();
  if (!raw) refuse('LEGACY_DB_TOOL_TARGET is required. There is no default target and no fallback.');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) refuse('URL targets are refused. Give a local PGlite directory.');

  const target = path.resolve(raw);
  if (within(target, path.join(repoRoot, 'backups'))) refuse('targets inside backups/ (incident evidence and recovery candidates) are refused.');
  if (env.DATA_STORE_DIR && within(target, env.DATA_STORE_DIR)) refuse('targets inside DATA_STORE_DIR (a persistent data store) are refused.');

  const sandbox = registeredSandboxFor(target);
  const devNote = samePath(target, DEV_DB) ? ', the recovered development database' : '';
  if (destructive) {
    if (!sandbox.ok) refuse(`this tool deletes its target. Only a direct child of a registered disposable sandbox is accepted; the OS temp folder grants nothing (refused: ${target}${devNote}: ${sandbox.reason}).`);
  } else if (!sandbox.ok) {
    const inDevDatabaseDir = within(target, path.join(repoRoot, 'database')) && !samePath(target, path.join(repoRoot, 'database'));
    if (!inDevDatabaseDir) refuse(`targets must be a direct child of a registered disposable sandbox, or inside this repository's database/ folder (refused: ${target}: ${sandbox.reason}).`);
  }

  console.log(`[legacy-db-tool-guard] ${tool}: explicit target ${target}${samePath(target, DEV_DB) ? ' (DEVELOPMENT DATABASE)' : ''}${sandbox.ok ? ' (registered disposable sandbox)' : ''}`);
  return { target };
}

module.exports = { guardLegacyDbTool, createDisposableSandbox, registeredSandboxFor, DEV_DB, MARKER_NAME };
