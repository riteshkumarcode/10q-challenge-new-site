'use strict';
// ==============================================================================
// 10Q CHALLENGE — temporary login database for self-seeding auth suites (Phase 3.1C)
// Location: scripts/lib/use-temporary-auth-db.js
//
// Requiring (or importing) this module BEFORE any auth module puts the process in isolated
// test mode on a brand-new SQLite file in a fresh OS temp directory:
//   TEST_DATABASE_MODE=isolated, TEST_ENV_ROOT=<fresh dir>, TEST_SQLITE_PATH=<fresh dir>/10q_auth_suite.db
// The application's own isolated branch (frontend/lib/auth/database.ts + test-env-guard) then
// refuses the development database. Accounts a suite creates exist only in that throw-away file,
// so they can never authenticate against the real application database.
//
// It refuses to run with NODE_ENV=production or when DATA_STORE_DIR / DATABASE_URL is set, so a
// suite cannot be pointed at a persistent store by inherited environment.
// ==============================================================================
const fs = require('fs');
const os = require('os');
const path = require('path');

function useTemporaryAuthDb(name = 'auth-suite') {
  if (process.env.NODE_ENV === 'production') throw new Error('[TEMP AUTH DB] refusing to run with NODE_ENV=production');
  if (process.env.DATA_STORE_DIR) throw new Error('[TEMP AUTH DB] refusing to run with DATA_STORE_DIR set (a persistent data store)');
  if (process.env.DATABASE_URL) throw new Error('[TEMP AUTH DB] refusing to run with DATABASE_URL set');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `10q-${name.replace(/[^a-z0-9-]/gi, '')}-`));
  const sqlitePath = path.join(root, '10q_auth_suite.db');
  process.env.TEST_DATABASE_MODE = 'isolated';
  process.env.TEST_ENV_ROOT = root;
  process.env.TEST_SQLITE_PATH = sqlitePath;
  return { root, sqlitePath };
}

// Side effect on first load so that an ESM suite can `import './lib/use-temporary-auth-db.js'`
// as its first import (evaluated before the auth modules it imports next).
const current = process.env.TEST_SQLITE_PATH && process.env.TEST_DATABASE_MODE === 'isolated' && process.env.TEST_ENV_ROOT
  ? { root: process.env.TEST_ENV_ROOT, sqlitePath: process.env.TEST_SQLITE_PATH }
  : useTemporaryAuthDb(path.basename(process.argv[1] || 'auth-suite', path.extname(process.argv[1] || '')));

module.exports = { useTemporaryAuthDb, current };
