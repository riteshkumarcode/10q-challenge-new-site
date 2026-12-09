// ==============================================================================
// 10Q CHALLENGE — permanent student identity for PostgreSQL writes (Phase 4.3, D-13 option A)
//
// Every commerce / learning row that belongs to a student carries the student's integer user id
// (store-local, legacy) AND student_uuid = users.publicId (UUIDv7, issued once by the auth module
// at registration; migration 10_student_uuid). This helper is the single place writers obtain it.
//
//   * The UUID is read from the AUTH STORE for the given account. It is never derived from an
//     e-mail address, never generated here, and never taken from client input.
//   * It returns null when the auth store has no publicId column (lms_01 not applied, e.g. older
//     development stores) or the account has none (historical accounts are never backfilled
//     here). Writers then store NULL: behaviour is identical to before the migration.
//   * Lookup failures never block the student's action (logged, NULL stored); the production
//     verification checks that new rows carry a value.
// ==============================================================================
import { AuthDb } from '../auth/database';
import { isUuidV7 } from './uuidv7';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The permanent UUID of an account, or null when the auth store has none for it. */
export function resolveStudentUuid(userId: number | string | null | undefined): string | null {
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) return null;
  try {
    const publicId = AuthDb.findUserById(id)?.publicId ?? null;
    if (!publicId) return null;
    // UUIDv7 is what the auth module issues; any other well-formed UUID is still accepted so a
    // value written by an approved future import is not silently dropped.
    return isUuidV7(publicId) || UUID_RE.test(publicId) ? publicId.toLowerCase() : null;
  } catch (e: any) {
    console.error('[student-uuid] lookup failed; row stored without student_uuid:', e?.message);
    return null;
  }
}
