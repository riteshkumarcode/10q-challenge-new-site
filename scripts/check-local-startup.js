#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — local startup check (Phase 3.1C)
// Runs as frontend/package.json "predev" / "prestart".
//
// Server code resolves its databases at <DATA_STORE_DIR or the current directory>/database/...
// Started from the frontend/ workspace without DATA_STORE_DIR, that is frontend/database/, which
// holds the QUARANTINED login database (identity-policy.json). lib/db-quarantine.ts already refuses
// it at the first database access; this check refuses earlier, before the server starts, with
// instructions. It never opens, creates or modifies a database.
// ==============================================================================
const fs = require('fs');
const path = require('path');

const cwd = process.cwd();
const inFrontendWorkspace = path.basename(cwd).toLowerCase() === 'frontend' && fs.existsSync(path.join(cwd, '..', 'server.js'));
const dataStoreDir = (process.env.DATA_STORE_DIR || '').trim();

if (inFrontendWorkspace && !dataStoreDir) {
  console.error([
    '',
    '[10Q startup] Refusing to start from the frontend/ directory without DATA_STORE_DIR.',
    '  From here the server would resolve frontend/database/10q_auth_dev.db, a QUARANTINED login',
    '  database that must never be used by the application.',
    '',
    '  Start the application from the repository root instead:',
    '    cd ..',
    '    NODE_ENV=development node server.js          (bash)',
    '    $env:NODE_ENV="development"; node server.js  (PowerShell)',
    '',
    '  or set DATA_STORE_DIR explicitly to a dedicated data directory. See LOCAL_DEVELOPMENT.md.',
    '',
  ].join('\n'));
  process.exit(1);
}
