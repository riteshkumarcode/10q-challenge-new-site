// ==============================================================================
// 10Q CHALLENGE — first-administrator bootstrap state (Phase 4.4)
//
// The offline bootstrap (scripts/create-owner-admin.js + assign-admin-role.js) writes
// BOOTSTRAP_COMPLETED.json next to the login database; a restore by scripts/backup/tenq-backup.js
// writes RESTORED_FROM_BACKUP_<backupId>.json there. Either file permanently closes FIRST-TIME
// bootstrap on that data directory, including through the legacy HTTP route
// /api/auth/bootstrap-admin, so a restored old backup (even one taken before any administrator
// existed) can never reopen it. An unreadable marker counts as present (fail closed).
// Same rules as scripts/lib/bootstrap-marker.js (kept in step by scripts/test-bootstrap-dr-phase4-4.js).
// ==============================================================================
import fs from 'fs';
import path from 'path';

export const BOOTSTRAP_MARKER_NAME = 'BOOTSTRAP_COMPLETED.json';
export const RESTORE_RECORD_RE = /^RESTORED_FROM_BACKUP_[A-Za-z0-9_-]+\.json$/;
/** Phase 4.6: written by scripts/replace-owner-admin.js (pre-launch owner replacement). */
export const REPLACEMENT_RECORD_RE = /^BOOTSTRAP_REPLACEMENT_[A-Za-z0-9_-]+\.json$/;

/** Reason first-time bootstrap is closed for the database at dbPath, or null when it is still open. */
export function bootstrapClosedReason(dbPath: string): string | null {
  if (!dbPath) return 'login database path unknown';
  const dir = path.dirname(path.resolve(dbPath));
  if (fs.existsSync(path.join(dir, BOOTSTRAP_MARKER_NAME))) return 'bootstrap marker present';
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  if (names.some((n) => RESTORE_RECORD_RE.test(n))) return 'data restored from a backup';
  if (names.some((n) => REPLACEMENT_RECORD_RE.test(n))) return 'owner replaced before launch';
  return null;
}
