// ==============================================================================
// 10Q CHALLENGE — designated TEST identities (owner-approved, Phase 3.1B)
//
// Records belonging to a designated test identity are PRESERVED unchanged (never deleted,
// reassigned or edited) but EXCLUDED from genuine student analytics and from identity backfill.
//
// Classification uses the record's own e-mail snapshot (studentEmail / billing e-mail), never the
// integer student ID alone: a reusable integer must not decide that a real student's records are
// test data, nor that test data is a real student's.
// ==============================================================================
import policy from './identity-policy.json';

const norm = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

const TEST_EMAILS: ReadonlySet<string> = new Set(policy.designatedTestIdentities.map((t) => norm(t.email)));

/** True when the record's e-mail snapshot belongs to a designated test identity. */
export function isDesignatedTestRecord(record: { studentEmail?: unknown; billingEmail?: unknown; billing_email?: unknown } | null | undefined): boolean {
  if (!record) return false;
  const email = norm(record.studentEmail) || norm(record.billingEmail) || norm(record.billing_email);
  return !!email && TEST_EMAILS.has(email);
}

export const TEST_DATA_EXCLUSION_NOTE =
  'Records of designated test identities are excluded from these statistics. They are preserved unchanged in the source records.';
