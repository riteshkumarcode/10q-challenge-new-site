// ==============================================================================
// 10Q CHALLENGE — account self-service (Student LMS completion, Workstream 1.4)
//
//   * Change password: current password required; strength policy; passwordChangedAt recorded;
//     every OTHER session of the account is revoked (kept as evidence, never deleted); the
//     current session stays valid. Failures are rate-limited per account.
//   * Sessions: a user lists and revokes ONLY their own sessions. Raw session ids are never
//     returned; each session is addressed by an opaque handle (SHA-256 prefix of its id).
//   * E-mail verification: token (32 random bytes, SHA-256 stored, 24 h, single use, e-mail
//     snapshot bound). Needs the auth schema extension in scripts/migrate-auth-lms.js, which is an
//     explicit owner step: it is NEVER applied automatically when the app opens a database. Until
//     it is applied the feature reports MIGRATION_PENDING. Delivery status is reported honestly
//     (SENT / NOT_CONFIGURED / FAILED); a link is never claimed as delivered when it was not.
//     Verification is not (yet) required for login: that is an owner business decision.
// ==============================================================================
import crypto from 'crypto';
import { AuthDb } from '@/lib/auth/database';
import { verifyPassword, hashPassword } from '@/lib/auth/password';
import { checkNewPassword } from '@/lib/auth/password-policy';
import { checkRateLimit, recordFailedAttempt, clearRateLimit, consumeRateLimit } from '@/lib/auth/rateLimiter';
import { getEmailConfig, sendEmail, publicAppUrl } from '@/lib/email/mailer';

const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
export const sessionHandle = (sessionId: string) => sha256(`session-handle:${sessionId}`).slice(0, 24);

type Result<T = {}> = ({ ok: true; status: number } & T) | { ok: false; status: number; code: string; error: string };
const fail = (status: number, code: string, error: string) => ({ ok: false as const, status, code, error });

// ---------------------------------------------------------------- change password
export async function changePassword(
  userId: number, currentSessionId: string, currentPassword: unknown, newPassword: unknown
): Promise<Result<{ revokedSessions: number }>> {
  const key = `pwchange:${userId}`;
  const rate = checkRateLimit(key, 5, 15 * 60 * 1000);
  if (!rate.allowed) return fail(429, 'RATE_LIMITED', `Too many attempts. Try again in ${rate.retryAfterSeconds} seconds.`);
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
    return fail(400, 'PASSWORD_REQUIRED', 'Current and new password are required.');
  }
  const user = AuthDb.findUserById(userId);
  if (!user || !user.isActive) return fail(401, 'UNAUTHORIZED', 'Account not available.');
  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    recordFailedAttempt(key);
    return fail(400, 'CURRENT_PASSWORD_INCORRECT', 'The current password is incorrect.');
  }
  if (newPassword === currentPassword) return fail(400, 'PASSWORD_UNCHANGED', 'The new password must be different from the current password.');
  const policy = checkNewPassword(newPassword); // Phase 4.4: strength + private reuse blocklist
  if (!policy.valid) return fail(policy.status, policy.code, policy.reason);
  const hash = await hashPassword(newPassword);
  const db = AuthDb.getDb();
  let revoked = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const iso = new Date().toISOString();
    db.prepare('UPDATE users SET passwordHash = ?, passwordChangedAt = ?, updatedAt = ? WHERE id = ?').run(hash, iso, iso, userId);
    revoked = Number(db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND sessionId <> ? AND isRevoked = 0').run(userId, currentSessionId).changes);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
  clearRateLimit(key);
  return { ok: true, status: 200, revokedSessions: revoked };
}

// ---------------------------------------------------------------- sessions
export function listOwnSessions(userId: number, currentSessionId: string) {
  const rows = AuthDb.getDb().prepare(
    'SELECT sessionId, createdAt, expiresAt, ipAddress, userAgent FROM user_sessions WHERE userId = ? AND isRevoked = 0 AND expiresAt > ? ORDER BY createdAt DESC'
  ).all(userId, new Date().toISOString()) as any[];
  return rows.map((r) => ({
    handle: sessionHandle(r.sessionId),
    current: r.sessionId === currentSessionId,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    ipAddress: r.ipAddress || null,
    userAgent: r.userAgent ? String(r.userAgent).slice(0, 200) : null,
  }));
}

/** Revoke one own session by handle, or every other own session with handle 'others'. */
export function revokeOwnSession(userId: number, currentSessionId: string, handle: unknown): Result<{ revoked: number }> {
  if (typeof handle !== 'string' || !/^(others|[a-f0-9]{24})$/.test(handle)) return fail(400, 'INVALID_HANDLE', 'A valid session handle is required.');
  const db = AuthDb.getDb();
  if (handle === 'others') {
    const n = Number(db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND sessionId <> ? AND isRevoked = 0').run(userId, currentSessionId).changes);
    return { ok: true, status: 200, revoked: n };
  }
  const own = db.prepare('SELECT sessionId FROM user_sessions WHERE userId = ? AND isRevoked = 0').all(userId) as any[];
  const target = own.find((r) => sessionHandle(r.sessionId) === handle);
  if (!target) return fail(404, 'SESSION_NOT_FOUND', 'Session not found.'); // includes other users' sessions
  db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE sessionId = ? AND userId = ?').run(target.sessionId, userId);
  return { ok: true, status: 200, revoked: 1 };
}

// ---------------------------------------------------------------- e-mail verification
export const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const GENERIC_VERIFY_INVALID = 'This verification link is invalid or has expired. Request a new one from your profile.';

export function verificationSchemaReady(): boolean {
  const db = AuthDb.getDb();
  const cols = (db.prepare("PRAGMA table_info('users')").all() as any[]).map((c) => c.name);
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'email_verification_tokens'").get();
  return cols.includes('emailVerifiedAt') && !!table;
}

export function emailVerificationStatus(userId: number): { schemaReady: boolean; verified: boolean | null; verifiedAt: string | null } {
  if (!verificationSchemaReady()) return { schemaReady: false, verified: null, verifiedAt: null };
  const row = AuthDb.getDb().prepare('SELECT emailVerifiedAt FROM users WHERE id = ?').get(userId) as any;
  return { schemaReady: true, verified: !!row?.emailVerifiedAt, verifiedAt: row?.emailVerifiedAt || null };
}

export async function requestEmailVerification(userId: number): Promise<Result<{ emailStatus: 'SENT' | 'NOT_CONFIGURED' | 'FAILED'; alreadyVerified?: boolean }>> {
  if (!verificationSchemaReady()) return fail(503, 'MIGRATION_PENDING', 'E-mail verification is not available yet (database migration pending).');
  const user = AuthDb.findUserById(userId);
  if (!user || !user.isActive) return fail(401, 'UNAUTHORIZED', 'Account not available.');
  const db = AuthDb.getDb();
  const st = db.prepare('SELECT emailVerifiedAt FROM users WHERE id = ?').get(userId) as any;
  if (st?.emailVerifiedAt) return { ok: true, status: 200, emailStatus: 'NOT_CONFIGURED', alreadyVerified: true };
  const rate = consumeRateLimit(`verify_req:${userId}`, 3, 60 * 60 * 1000);
  if (!rate.allowed) return fail(429, 'RATE_LIMITED', `Too many verification e-mails requested. Try again in ${rate.retryAfterSeconds} seconds.`);
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE email_verification_tokens SET revokedAt = ? WHERE userId = ? AND usedAt IS NULL AND revokedAt IS NULL').run(new Date(now).toISOString(), userId);
    db.prepare('INSERT INTO email_verification_tokens (userId, email, tokenHash, expiresAt, createdAt) VALUES (?, ?, ?, ?, ?)')
      .run(userId, user.email.toLowerCase(), sha256(token), new Date(now + VERIFY_TOKEN_TTL_MS).toISOString(), new Date(now).toISOString());
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
  if (!getEmailConfig().configured) return { ok: true, status: 202, emailStatus: 'NOT_CONFIGURED' };
  const link = `${publicAppUrl()}/verifymail/${encodeURIComponent(token)}`;
  const sent = await sendEmail({
    to: user.email,
    subject: 'Verify your 10Q Challenge e-mail address',
    text: `Hello ${user.fullName},\n\nConfirm this e-mail address for your 10Q Challenge account (link valid for 24 hours, single use):\n\n${link}\n\nIf you did not create an account, you can ignore this e-mail.\n`,
  });
  return { ok: true, status: 202, emailStatus: sent.ok ? 'SENT' : 'FAILED' };
}

export function confirmEmailVerification(token: unknown, now = Date.now()): Result<{ userId: number }> {
  const invalid = fail(400, 'INVALID_TOKEN', GENERIC_VERIFY_INVALID);
  if (!verificationSchemaReady()) return fail(503, 'MIGRATION_PENDING', 'E-mail verification is not available yet (database migration pending).');
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return invalid;
  const db = AuthDb.getDb();
  const row = db.prepare('SELECT id, userId, email, expiresAt, usedAt, revokedAt FROM email_verification_tokens WHERE tokenHash = ?').get(sha256(token)) as any;
  if (!row || row.usedAt || row.revokedAt || new Date(row.expiresAt).getTime() <= now) return invalid;
  const user = db.prepare('SELECT id, email, isActive FROM users WHERE id = ?').get(row.userId) as any;
  // The token is bound to the e-mail it was sent to: a changed address is never marked verified.
  if (!user || !Number(user.isActive) || String(user.email).toLowerCase() !== String(row.email)) return invalid;
  db.exec('BEGIN IMMEDIATE');
  try {
    const iso = new Date(now).toISOString();
    const mark = db.prepare('UPDATE email_verification_tokens SET usedAt = ? WHERE id = ? AND usedAt IS NULL AND revokedAt IS NULL').run(iso, row.id);
    if (Number(mark.changes) !== 1) { db.exec('ROLLBACK'); return invalid; }
    db.prepare('UPDATE users SET emailVerifiedAt = COALESCE(emailVerifiedAt, ?), updatedAt = ? WHERE id = ?').run(iso, iso, row.userId);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
  return { ok: true, status: 200, userId: Number(row.userId) };
}
