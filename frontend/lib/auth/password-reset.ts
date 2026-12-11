// ==============================================================================
// 10Q CHALLENGE — password reset (Phase 3.1D)
//
//   * Token: 32 random bytes (base64url). Only its SHA-256 hash is stored. Single use (atomic
//     UPDATE ... WHERE usedAt IS NULL), expires after RESET_TOKEN_TTL_MS, and issuing a new token
//     revokes older ones. Tokens are never logged, audited or returned by any API: they exist
//     only inside the e-mail sent to the account's own mailbox.
//   * The request response is identical whether or not the account exists, is inactive, or the
//     e-mail could be sent (no account enumeration).
//   * A successful reset sets the new password, clears credentialStatus, records
//     passwordChangedAt and revokes (does not delete) every session of the account. It also sets
//     emailVerifiedAt when still empty: the single-use link proves mailbox control (Phase 4.3 G-3).
//   * Deactivated accounts cannot be reset (they stay deactivated).
// ==============================================================================
import crypto from 'crypto';
import { AuthDb } from '@/lib/auth/database';
import { getEmailConfig, sendEmail, publicAppUrl } from '@/lib/email/mailer';

export const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
export const GENERIC_RESET_REQUEST_MESSAGE = 'If an account exists for this e-mail address, a password reset link has been sent to it.';
export const GENERIC_RESET_INVALID_MESSAGE = 'This reset link is invalid or has expired. Request a new one.';

const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

/** Issue a token for an ACTIVE account. Returns the raw token to the caller only (never stored). */
export function issuePasswordResetToken(userId: number, now = Date.now()): string | null {
  const db = AuthDb.getDb();
  const user = db.prepare('SELECT id, isActive FROM users WHERE id = ?').get(userId) as any;
  if (!user || !Number(user.isActive)) return null;
  const token = crypto.randomBytes(32).toString('base64url');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE password_reset_tokens SET revokedAt = ? WHERE userId = ? AND usedAt IS NULL AND revokedAt IS NULL').run(new Date(now).toISOString(), userId);
    db.prepare('INSERT INTO password_reset_tokens (userId, tokenHash, expiresAt, createdAt) VALUES (?, ?, ?, ?)')
      .run(userId, sha256(token), new Date(now + RESET_TOKEN_TTL_MS).toISOString(), new Date(now).toISOString());
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
  return token;
}

/**
 * Handle a reset request. Always resolves to the same public result; whether an e-mail was sent
 * is reported only to the server-side caller (for tests), never to the client.
 */
export async function requestPasswordReset(email: string): Promise<{ message: string; internal: { issued: boolean; delivered: boolean } }> {
  const internal = { issued: false, delivered: false };
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (normalized && normalized.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    const user = AuthDb.findUserByEmail(normalized);
    if (user && user.isActive) {
      const token = issuePasswordResetToken(user.id);
      if (token) {
        internal.issued = true;
        if (getEmailConfig().configured) {
          const link = `${publicAppUrl()}/reset-password?token=${encodeURIComponent(token)}`;
          const result = await sendEmail({
            to: user.email,
            subject: 'Reset your 10Q Challenge password',
            text: `Hello ${user.fullName},\n\nA password reset was requested for your 10Q Challenge account.\nSet a new password using this link (valid for 30 minutes, single use):\n\n${link}\n\nIf you did not request this, you can ignore this e-mail; your password is unchanged.\n`,
          });
          internal.delivered = !!result.ok;
        }
      }
    }
  }
  return { message: GENERIC_RESET_REQUEST_MESSAGE, internal };
}

/** Consume a token and set the new password hash. Every failure returns the same message. */
export function resetPasswordWithToken(token: string, newPasswordHash: string, now = Date.now()): { ok: boolean; status: number; error?: string; userId?: number; revokedSessions?: number; ownerBootstrap?: boolean } {
  const invalid = { ok: false, status: 400, error: GENERIC_RESET_INVALID_MESSAGE };
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return invalid;
  const db = AuthDb.getDb();
  const row = db.prepare('SELECT id, userId, expiresAt, usedAt, revokedAt FROM password_reset_tokens WHERE tokenHash = ?').get(sha256(token)) as any;
  if (!row || row.usedAt || row.revokedAt || new Date(row.expiresAt).getTime() <= now) return invalid;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.userId) as any;
  if (!user || !Number(user.isActive)) return invalid;
  // 2026-12-12 owner bootstrap (scripts/owner-bootstrap-existing-account.js): that setup link was
  // handed over by the server operator, not delivered to the mailbox, so it proves nothing about
  // the mailbox and must not count as e-mail verification.
  const ownerBootstrap = String(user.credentialStatusReason || '').startsWith('OWNER_BOOTSTRAP_OFFLINE');
  let revokedSessions = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const iso = new Date(now).toISOString();
    const mark = db.prepare('UPDATE password_reset_tokens SET usedAt = ? WHERE id = ? AND usedAt IS NULL AND revokedAt IS NULL').run(iso, row.id);
    if (Number(mark.changes) !== 1) { db.exec('ROLLBACK'); return invalid; } // concurrent use
    db.prepare('UPDATE password_reset_tokens SET revokedAt = ? WHERE userId = ? AND id <> ? AND usedAt IS NULL AND revokedAt IS NULL').run(iso, row.userId, row.id);
    db.prepare('UPDATE users SET passwordHash = ?, credentialStatus = NULL, credentialStatusReason = NULL, credentialStatusAt = NULL, passwordChangedAt = ?, updatedAt = ? WHERE id = ?')
      .run(newPasswordHash, iso, iso, row.userId);
    // Phase 4.3 G-3: consuming a single-use link delivered only to the account's own mailbox proves
    // control of that mailbox, so it also counts as e-mail verification. Only fills an empty value
    // (an earlier verification date is kept) and only once the lms_01 column exists.
    const userCols = (db.prepare("PRAGMA table_info('users')").all() as any[]).map((c) => String(c.name));
    if (userCols.includes('emailVerifiedAt') && !ownerBootstrap) {
      db.prepare('UPDATE users SET emailVerifiedAt = COALESCE(emailVerifiedAt, ?) WHERE id = ?').run(iso, row.userId);
    }
    revokedSessions = Number(db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND isRevoked = 0').run(row.userId).changes);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
  return { ok: true, status: 200, userId: Number(row.userId), revokedSessions, ownerBootstrap };
}
