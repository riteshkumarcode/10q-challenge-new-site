// ==============================================================================
// 10Q CHALLENGE — database quarantine guard (owner-approved, Phase 3.1B)
//
// Authoritative database configuration (confirmed in Phase 3.1B):
//   * production:              <DATA_STORE_DIR>/database/...   (DATA_STORE_DIR is mandatory)
//   * local, `node server.js`: <repository root>/database/...  (working directory = repo root)
// The quarantined frontend login database (frontend/database/10q_auth_dev.db) and its paired older
// commerce directory were only ever selected IMPLICITLY: when the app ran with the frontend/ folder
// as working directory and DATA_STORE_DIR unset (e.g. `next dev` inside frontend/). This guard
// removes them from that implicit fallback. It never deletes, moves or writes them.
//
// Rules (applied before a non-isolated database is opened; isolated test mode is unaffected):
//   1. DATA_STORE_DIR unset and the working directory is the frontend workspace -> refuse.
//   2. The resolved SQLite file is byte-identical to a quarantined login database (size + sha256,
//      so copies such as .next/standalone/database/10q_auth_dev.db are also refused) -> refuse.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import policy from './identity/identity-policy.json';

export class QuarantinedDatabaseError extends Error {
  constructor(message: string) {
    super(`[QUARANTINE GUARD] ${message}`);
    this.name = 'QuarantinedDatabaseError';
  }
}

/** True when `cwd` is the Next.js workspace folder (…/frontend next to the repository's server.js). */
export function isFrontendWorkspaceDir(cwd: string): boolean {
  return path.basename(path.resolve(cwd)).toLowerCase() === 'frontend' && fs.existsSync(path.join(cwd, '..', 'server.js'));
}

function assertNoImplicitFrontendFallback(kind: string): void {
  if (process.env.DATA_STORE_DIR?.trim()) return;
  const cwd = process.cwd();
  if (isFrontendWorkspaceDir(cwd)) {
    throw new QuarantinedDatabaseError(
      `Refusing to open the ${kind} database under '${path.join(cwd, 'database')}': the frontend/ workspace databases are quarantined ` +
        '(conflicting identities). Start the app from the repository root (`node server.js`) or set DATA_STORE_DIR to the directory ' +
        'that contains the authoritative database/ folder.'
    );
  }
}

/** Throws before a quarantined login database could be opened. */
export function assertLoginDbNotQuarantined(dbPath: string): void {
  assertNoImplicitFrontendFallback('login');
  if (!fs.existsSync(dbPath)) return;
  const size = fs.statSync(dbPath).size;
  for (const q of policy.quarantinedLoginDatabases) {
    if (size !== q.sizeBytes) continue;
    const sha = crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');
    if (sha === q.sha256) {
      throw new QuarantinedDatabaseError(
        `Refusing to open '${dbPath}': it is byte-identical to quarantined login database '${q.id}' (${q.originalPath}). ` +
          'For read-only investigation use scripts/inspect-quarantined-login-db.js.'
      );
    }
  }
}

/** Throws before the quarantined older commerce directory could be opened implicitly. */
export function assertCommerceDirNotQuarantined(): void {
  assertNoImplicitFrontendFallback('commerce');
}
