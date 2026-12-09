// ==============================================================================
// 10Q CHALLENGE — student invitations (bulk import with e-mailed password setup)
//
// Rules:
//   * An imported student account is created INACTIVE with an unusable password marker;
//     it activates only when the student sets a password through the invitation link.
//   * The invitation token is 32 random bytes (base64url). Only its SHA-256 hash is stored.
//     Tokens are single-use and expire 24 hours after issue. Re-issuing revokes older tokens.
//   * Tokens are never logged, audited, or returned by any API. They exist only inside the
//     e-mail that is sent to the student.
//   * Bulk import is disabled until an e-mail provider is configured AND a test message has
//     been delivered successfully with the current configuration.
//   * Import never assigns course entitlement.
// ==============================================================================
import crypto from 'crypto';
import { AuthDb } from '@/lib/auth/database';
import { getEmailConfig, sendEmail, publicAppUrl } from '@/lib/email/mailer';

export const INVITATION_TTL_MS = 24 * 60 * 60 * 1000;
export const UNUSABLE_PASSWORD_PREFIX = 'INVITATION_PENDING$';

const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const nowIso = () => new Date().toISOString();

export function emailReadiness(): { ready: boolean; configured: boolean; provider: string | null; reason: string | null; lastCheck: any | null } {
  const cfg = getEmailConfig();
  if (!cfg.configured || !cfg.fingerprint) {
    return { ready: false, configured: false, provider: cfg.provider, reason: cfg.reason || 'E-mail is not configured.', lastCheck: null };
  }
  const last = AuthDb.getDb()
    .prepare('SELECT status, error, checkedAt FROM email_provider_checks WHERE configFingerprint = ? ORDER BY id DESC LIMIT 1')
    .get(cfg.fingerprint) as any;
  if (!last) return { ready: false, configured: true, provider: cfg.provider, reason: 'Send a test e-mail successfully before importing students.', lastCheck: null };
  if (last.status !== 'SUCCESS') return { ready: false, configured: true, provider: cfg.provider, reason: 'The last test e-mail failed. Fix the configuration and send another test.', lastCheck: last };
  return { ready: true, configured: true, provider: cfg.provider, reason: null, lastCheck: last };
}

export async function sendProviderTest(admin: { id: number; email: string }): Promise<{ ok: boolean; error?: string }> {
  const cfg = getEmailConfig();
  if (!cfg.configured || !cfg.provider || !cfg.fingerprint) return { ok: false, error: cfg.reason || 'E-mail is not configured.' };
  const result = await sendEmail({
    to: admin.email,
    subject: '10Q Challenge: e-mail delivery test',
    text: 'This is a test message from the 10Q Challenge admin panel. E-mail delivery is working.',
  });
  AuthDb.getDb()
    .prepare('INSERT INTO email_provider_checks (provider, configFingerprint, status, error, checkedBy, checkedAt) VALUES (?, ?, ?, ?, ?, ?)')
    .run(cfg.provider, cfg.fingerprint, result.ok ? 'SUCCESS' : 'FAILED', result.ok ? null : result.error, admin.id, nowIso());
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

function issueInvitationRow(db: any, userId: number, createdBy: number): string {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('UPDATE student_invitations SET revokedAt = ? WHERE userId = ? AND usedAt IS NULL AND revokedAt IS NULL').run(nowIso(), userId);
  db.prepare('INSERT INTO student_invitations (userId, tokenHash, expiresAt, createdAt, createdBy) VALUES (?, ?, ?, ?, ?)')
    .run(userId, sha256(token), new Date(now + INVITATION_TTL_MS).toISOString(), new Date(now).toISOString(), createdBy);
  return token;
}

async function deliver(userId: number, token: string): Promise<{ ok: boolean; error?: string }> {
  const db = AuthDb.getDb();
  const user = db.prepare('SELECT fullName, email FROM users WHERE id = ?').get(userId) as any;
  const inv = db.prepare('SELECT id FROM student_invitations WHERE tokenHash = ?').get(sha256(token)) as any;
  const link = `${publicAppUrl()}/setup-password?token=${encodeURIComponent(token)}`;
  const result = await sendEmail({
    to: user.email,
    subject: 'Set up your 10Q Challenge account',
    text: `Hello ${user.fullName},\n\nAn account has been created for you on 10Q Challenge.\nSet your password using this link (valid for 24 hours, single use):\n\n${link}\n\nIf you did not expect this e-mail, you can ignore it.\n`,
  });
  db.prepare('UPDATE student_invitations SET deliveryStatus = ?, deliveryError = ?, deliveryAttempts = deliveryAttempts + 1, lastDeliveryAt = ? WHERE id = ?')
    .run(result.ok ? 'SENT' : 'FAILED', result.ok ? null : result.error, nowIso(), inv.id);
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

export interface StudentImportRow { fullName: string; email: string; mobileNumber?: string | null; targetExam?: string | null }
export interface RowError { row: number; error: string }

/** Validate rows (all-or-nothing). Returns row errors; never writes. */
export function validateStudentRows(rows: StudentImportRow[]): RowError[] {
  const db = AuthDb.getDb();
  const errors: RowError[] = [];
  const seen = new Map<string, number>();
  rows.forEach((r, i) => {
    const row = i + 1;
    const name = String(r.fullName || '').trim();
    const email = String(r.email || '').trim().toLowerCase();
    if (name.length < 2 || name.length > 120) errors.push({ row, error: 'fullName is required (2–120 characters).' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) { errors.push({ row, error: 'A valid email is required.' }); return; }
    if (r.mobileNumber && !/^[0-9+\-\s]{7,20}$/.test(String(r.mobileNumber))) errors.push({ row, error: 'mobileNumber must contain 7–20 digits.' });
    if (r.targetExam && String(r.targetExam).length > 64) errors.push({ row, error: 'targetExam is too long.' });
    if (seen.has(email)) errors.push({ row, error: `Duplicate email: same as row ${seen.get(email)}.` });
    else seen.set(email, row);
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) errors.push({ row, error: 'An account with this email already exists.' });
  });
  return errors;
}

/**
 * Create the accounts and invitations in ONE SQLite transaction (all-or-nothing), then send
 * the e-mails. Delivery failures do not undo the accounts: they are recorded per invitation
 * and can be resent.
 */
export async function importStudentsWithInvitations(rows: StudentImportRow[], admin: { id: number }) {
  const db = AuthDb.getDb();
  const created: Array<{ userId: number; email: string; token: string }> = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    const now = nowIso();
    // Phase 4.4: every imported account gets its permanent publicId in the same INSERT (inside this
    // transaction); a failure rolls the whole import back.
    const withPublicId = AuthDb.newAccountPublicId() !== null;
    const insert = withPublicId
      ? db.prepare('INSERT INTO users (fullName, email, mobileNumber, passwordHash, role, adminRole, targetExam, isActive, createdAt, updatedAt, publicId) VALUES (?, ?, ?, ?, ?, NULL, ?, 0, ?, ?, ?)')
      : db.prepare('INSERT INTO users (fullName, email, mobileNumber, passwordHash, role, adminRole, targetExam, isActive, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, NULL, ?, 0, ?, ?)');
    for (const r of rows) {
      const email = String(r.email).trim().toLowerCase();
      const values: any[] = [String(r.fullName).trim(), email, r.mobileNumber ? String(r.mobileNumber).trim() : null, UNUSABLE_PASSWORD_PREFIX + crypto.randomBytes(24).toString('hex'), 'STUDENT', r.targetExam ? String(r.targetExam).trim() : null, now, now];
      if (withPublicId) values.push(AuthDb.newAccountPublicId());
      const res = insert.run(...values);
      const userId = Number(res.lastInsertRowid);
      created.push({ userId, email, token: issueInvitationRow(db, userId, admin.id) });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  let sent = 0, failed = 0;
  for (const c of created) {
    const r = await deliver(c.userId, c.token);
    if (r.ok) sent++; else failed++;
  }
  return { createdCount: created.length, userIds: created.map((c) => c.userId), sent, failed };
}

/** Re-issue an invitation for a pending (never activated) imported student. */
export async function resendInvitation(userId: number, admin: { id: number }): Promise<{ ok: boolean; status: number; error?: string; delivered?: boolean }> {
  const db = AuthDb.getDb();
  const user = db.prepare('SELECT id, role, isActive, passwordHash FROM users WHERE id = ?').get(userId) as any;
  if (!user || user.role !== 'STUDENT') return { ok: false, status: 404, error: 'Student not found.' };
  if (!String(user.passwordHash).startsWith(UNUSABLE_PASSWORD_PREFIX)) return { ok: false, status: 409, error: 'This student has already set a password.' };
  if (!db.prepare('SELECT 1 FROM student_invitations WHERE userId = ?').get(userId)) return { ok: false, status: 409, error: 'This student was not created by an invitation import.' };
  const token = issueInvitationRow(db, userId, admin.id);
  const r = await deliver(userId, token);
  return { ok: true, status: 200, delivered: r.ok, error: r.ok ? undefined : r.error };
}

/** Accept an invitation: set the password and activate the account (single use, 24 h). */
export function acceptInvitation(token: string, passwordHash: string): { ok: boolean; status: number; error?: string; userId?: number } {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return { ok: false, status: 400, error: 'This link is invalid or has expired.' };
  const db = AuthDb.getDb();
  const inv = db.prepare('SELECT id, userId, expiresAt, usedAt, revokedAt FROM student_invitations WHERE tokenHash = ?').get(sha256(token)) as any;
  // One generic message for every failure: never reveal whether a token existed.
  const invalid = { ok: false, status: 400, error: 'This link is invalid or has expired. Ask the institute to send a new invitation.' };
  if (!inv || inv.usedAt || inv.revokedAt || new Date(inv.expiresAt).getTime() <= Date.now()) return invalid;
  const user = db.prepare('SELECT id, role, passwordHash FROM users WHERE id = ?').get(inv.userId) as any;
  if (!user || user.role !== 'STUDENT' || !String(user.passwordHash).startsWith(UNUSABLE_PASSWORD_PREFIX)) return invalid;
  db.exec('BEGIN IMMEDIATE');
  try {
    const now = nowIso();
    const mark = db.prepare('UPDATE student_invitations SET usedAt = ? WHERE id = ? AND usedAt IS NULL AND revokedAt IS NULL').run(now, inv.id);
    if (Number(mark.changes) !== 1) { db.exec('ROLLBACK'); return invalid; } // concurrent use
    db.prepare('UPDATE student_invitations SET revokedAt = ? WHERE userId = ? AND id <> ? AND usedAt IS NULL AND revokedAt IS NULL').run(now, inv.userId, inv.id);
    db.prepare('UPDATE users SET passwordHash = ?, isActive = 1, updatedAt = ? WHERE id = ?').run(passwordHash, now, inv.userId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { ok: true, status: 200, userId: Number(inv.userId) };
}

export function listInvitations(opts: { status?: string; page?: number; pageSize?: number } = {}) {
  const db = AuthDb.getDb();
  const pageSize = Math.min(100, Math.max(1, opts.pageSize || 25));
  const page = Math.max(1, opts.page || 1);
  const where: string[] = ['i.id = (SELECT MAX(id) FROM student_invitations x WHERE x.userId = i.userId)'];
  const params: any[] = [];
  const s = String(opts.status || '').toUpperCase();
  if (s === 'FAILED') where.push("i.deliveryStatus = 'FAILED' AND i.usedAt IS NULL");
  else if (s === 'PENDING') where.push("i.usedAt IS NULL AND u.isActive = 0");
  else if (s === 'ACCEPTED') where.push('i.usedAt IS NOT NULL');
  const sqlWhere = `WHERE ${where.join(' AND ')}`;
  const total = (db.prepare(`SELECT COUNT(*) c FROM student_invitations i JOIN users u ON u.id = i.userId ${sqlWhere}`).get(...params) as any).c;
  const rows = db.prepare(
    `SELECT i.userId, u.fullName, u.email, u.isActive, i.createdAt, i.expiresAt, i.usedAt, i.revokedAt, i.deliveryStatus, i.deliveryError, i.deliveryAttempts, i.lastDeliveryAt
     FROM student_invitations i JOIN users u ON u.id = i.userId ${sqlWhere} ORDER BY i.id DESC LIMIT ? OFFSET ?`
  ).all(...params, pageSize, (page - 1) * pageSize) as any[];
  const now = Date.now();
  return {
    total, page, pageSize,
    data: rows.map((r) => ({
      userId: r.userId, fullName: r.fullName, email: r.email,
      state: r.usedAt ? 'ACCEPTED' : new Date(r.expiresAt).getTime() <= now ? 'EXPIRED' : 'PENDING',
      createdAt: r.createdAt, expiresAt: r.expiresAt, acceptedAt: r.usedAt,
      deliveryStatus: r.deliveryStatus, deliveryError: r.deliveryError, deliveryAttempts: r.deliveryAttempts, lastDeliveryAt: r.lastDeliveryAt,
    })),
  };
}
