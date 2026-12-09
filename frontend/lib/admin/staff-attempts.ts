// ==============================================================================
// 10Q CHALLENGE — staff and test attempts in student performance statistics
//
// Owner-approved 2026-12-04:
//   * Attempts made by ADMIN accounts are EXCLUDED from student performance statistics.
//     Classified by the account's current role in the auth database, at read time.
//   * Phase 3.1B: attempts of designated TEST identities (lib/identity/identity-policy.json) are
//     also EXCLUDED. Classified by the attempt's own e-mail snapshot, never by integer ID alone.
// Excluded attempts are never deleted, reassigned or modified: the attempt store, attempt lists,
// attempt detail and audit records keep them unchanged.
// ==============================================================================
import { AuthDb } from '@/lib/auth/database';
import { isDesignatedTestRecord, TEST_DATA_EXCLUSION_NOTE } from '@/lib/identity/test-data';

/** IDs of ADMIN accounts (read-only lookup). */
export function adminAccountIds(): Set<number> {
  const rows = AuthDb.getDb().prepare("SELECT id FROM users WHERE role = 'ADMIN'").all() as Array<{ id: number }>;
  return new Set(rows.map((r) => Number(r.id)));
}

/**
 * Split attempts into those counted in student statistics, staff (ADMIN) attempts and attempts of
 * designated test identities. Staff classification takes precedence.
 */
export function partitionStaffAttempts<T extends { studentId?: unknown; studentEmail?: unknown }>(
  attempts: T[],
  adminIds: Set<number> = adminAccountIds()
): { student: T[]; staff: T[]; test: T[] } {
  const student: T[] = [];
  const staff: T[] = [];
  const test: T[] = [];
  for (const a of attempts) {
    if (adminIds.has(Number(a.studentId))) staff.push(a);
    else if (isDesignatedTestRecord(a)) test.push(a);
    else student.push(a);
  }
  return { student, staff, test };
}

export const STAFF_EXCLUSION_NOTE = 'Attempts by ADMIN accounts are excluded from these statistics. They are preserved unchanged in the attempt records.';
export { TEST_DATA_EXCLUSION_NOTE };
