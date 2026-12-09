// ==============================================================================
// 10Q CHALLENGE — guard for LEGACY database-writing tools (owner-approved 2026-12-04)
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
// Explicit opt-in (disposable or development targets only):
//   LEGACY_DB_TOOL_CONFIRM=<tool name>   must equal the tool's name
//   LEGACY_DB_TOOL_TARGET=<directory>    explicit PGlite directory; there is NO default and no fallback
// Always refused: NODE_ENV=production, DATABASE_URL set (a real PostgreSQL server), URL-like
// targets, targets inside backups/ (incident evidence) or DATA_STORE_DIR, targets outside this
// repository's database/ folder and the OS temp folder. Destructive tools accept temp targets only.
// ==============================================================================
const fs = require('fs');
const os = require('os');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');
const DEV_DB = path.join(repoRoot, 'database', 'pg_commerce_dev');

function within(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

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
  const tmp = fs.realpathSync(os.tmpdir());
  const inTemp = within(target, os.tmpdir()) || within(target, tmp);
  if (within(target, path.join(repoRoot, 'backups'))) refuse('targets inside backups/ (incident evidence and recovery candidates) are refused.');
  if (env.DATA_STORE_DIR && within(target, env.DATA_STORE_DIR)) refuse('targets inside DATA_STORE_DIR (a persistent data store) are refused.');
  if (!inTemp && !within(target, path.join(repoRoot, 'database'))) refuse('targets must be in the OS temp folder or this repository\'s database/ folder.');
  if (destructive && !inTemp) refuse(`this tool deletes its target. Only disposable targets in the OS temp folder are accepted (refused: ${target}${target === DEV_DB ? ', the recovered development database' : ''}).`);

  console.log(`[legacy-db-tool-guard] ${tool}: explicit target ${target}${target === DEV_DB ? ' (DEVELOPMENT DATABASE)' : ''}`);
  return { target };
}

module.exports = { guardLegacyDbTool, DEV_DB };
