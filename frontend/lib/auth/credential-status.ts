// ==============================================================================
// 10Q CHALLENGE — credential status (Phase 3.1D)
//
// users.credentialStatus:
//   NULL            normal account
//   RESET_REQUIRED  the password is known to be exposed; the owner of the mailbox must reset it
//   COMPROMISED     the password is known to be exposed; the account is not expected to be reset
//                   (test / automation accounts), it is normally also deactivated
//
// While a status is set:
//   * password login is refused with the SAME generic response as a wrong password (no oracle
//     that the exposed password was correct);
//   * every existing session is rejected at validation time (validateSessionAndUser), even
//     before the sessions are revoked; revoked sessions are kept as evidence, never deleted;
//   * only a successful password reset (lib/auth/password-reset.ts) clears it, and only for an
//     ACTIVE account.
// ==============================================================================
import crypto from 'crypto';
import { AuthDb } from '@/lib/auth/database';

export const CREDENTIAL_STATUSES = ['RESET_REQUIRED', 'COMPROMISED'] as const;
export type CredentialStatus = (typeof CREDENTIAL_STATUSES)[number];
export const isCredentialStatus = (v: unknown): v is CredentialStatus => typeof v === 'string' && (CREDENTIAL_STATUSES as readonly string[]).includes(v);

/** Prefix of a password hash that can never verify (verifyPassword requires the scrypt format). */
export const NEUTRALISED_PASSWORD_PREFIX = 'CREDENTIAL_REVOKED$';

/** True when the account must not authenticate with its password or use any session. */
export function isCredentialBlocked(user: { credentialStatus?: string | null } | null | undefined): boolean {
  return !!user && user.credentialStatus != null && String(user.credentialStatus).trim() !== '';
}

/**
 * Mark an account's credential as exposed (application-side API; the offline operator tool is
 * scripts/remediate-exposed-credentials.js). In one transaction: set the status, neutralise the
 * password hash, revoke (not delete) every open session and revoke open reset tokens. Appends an
 * audit entry. Never touches learning, payment or other records.
 */
export function markCredentialExposed(userId: number, status: CredentialStatus, reason: string, actor: { id: number; ip?: string | null }): { ok: boolean; revokedSessions: number } {
  if (!isCredentialStatus(status)) throw new Error('invalid credential status');
  const db = AuthDb.getDb();
  const now = new Date().toISOString();
  let revokedSessions = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const user = db.prepare('SELECT id, passwordHash FROM users WHERE id = ?').get(userId) as any;
    if (!user) { db.exec('ROLLBACK'); return { ok: false, revokedSessions: 0 }; }
    const oldHashFingerprint = crypto.createHash('sha256').update(String(user.passwordHash)).digest('hex').slice(0, 16);
    db.prepare('UPDATE users SET credentialStatus = ?, credentialStatusReason = ?, credentialStatusAt = ?, passwordHash = ?, updatedAt = ? WHERE id = ?')
      .run(status, reason.slice(0, 200), now, NEUTRALISED_PASSWORD_PREFIX + crypto.randomBytes(24).toString('hex'), now, userId);
    revokedSessions = Number(db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND isRevoked = 0').run(userId).changes);
    db.prepare('UPDATE password_reset_tokens SET revokedAt = ? WHERE userId = ? AND usedAt IS NULL AND revokedAt IS NULL').run(now, userId);
    db.exec('COMMIT');
    AuthDb.logAdminActivity({
      userId: actor.id, action: 'CREDENTIAL_MARKED_EXPOSED', module: 'STUDENTS', entityId: String(userId), ipAddress: actor.ip ?? null, userAgent: null,
      // Never the password or hash: only a short fingerprint of the replaced hash as evidence.
      details: JSON.stringify({ kind: 'CHANGE', entityType: 'user', operation: 'update', result: 'SUCCESS', after: { credentialStatus: status }, revokedSessions, replacedHashFingerprint: oldHashFingerprint, reason: reason.slice(0, 200) }),
    });
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
  return { ok: true, revokedSessions };
}
