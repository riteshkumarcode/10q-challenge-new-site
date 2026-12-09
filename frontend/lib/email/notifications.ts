// ==============================================================================
// 10Q CHALLENGE — Phase 3.17: transactional notification outbox
//
// Journeys handled here (token-free): PAYMENT_CONFIRMATION, COURSE_ENROLMENT, TEST_SERIES_PURCHASE,
// REFUND_PROCESSED, DOUBT_RESPONSE. (Registration verification and password reset carry single-use
// tokens: they are sent synchronously by lib/auth/account.ts / password-reset.ts and are never
// queued or stored; a retry there means the user requests a new link.)
//
//   * Deduplication: one record per dedupeKey (e.g. payment:<paymentId>:confirmation), so duplicate
//     callbacks, retries and re-settlement never send twice.
//   * Delivery status: QUEUED -> SENDING (lease) -> ACCEPTED_BY_PROVIDER | RETRY_SCHEDULED |
//     FAILED_PERMANENT | EXPIRED; NOT_CONFIGURED while no provider is configured;
//     SUPPRESSED_TEST_IDENTITY for the designated test identity. "Accepted" is NOT "delivered":
//     delivery confirmation needs a provider webhook, which is not configured.
//   * Retries: backoff 1 min, 5 min, 30 min, 2 h, 12 h; at most 5 attempts; nothing older than
//     7 days is sent (EXPIRED). Retries run from POST /api/internal/cron/dispatch-notifications.
//   * Secrets: messages contain no tokens; recipients and bodies are never logged (ids and
//     statuses only). Template values are HTML-escaped; links are built from NEXT_PUBLIC_APP_URL.
//   * Store: notification-outbox.json in the mutable data store (DATA_STORE_DIR), written
//     atomically under an in-process mutex plus a cross-process lock file.
// Enqueueing never throws into business flows (callers use notifySafely).
// ==============================================================================
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { sendEmail, getEmailConfig, publicAppUrl } from '@/lib/email/mailer';
import { storeFilePaths } from '@/lib/storage/runtime-store';
import { isDesignatedTestRecord } from '@/lib/identity/test-data';

export type NotificationKind = 'PAYMENT_CONFIRMATION' | 'COURSE_ENROLMENT' | 'TEST_SERIES_PURCHASE' | 'REFUND_PROCESSED' | 'DOUBT_RESPONSE';
export type NotificationStatus = 'QUEUED' | 'SENDING' | 'ACCEPTED_BY_PROVIDER' | 'RETRY_SCHEDULED' | 'FAILED_PERMANENT' | 'EXPIRED' | 'NOT_CONFIGURED' | 'SUPPRESSED_TEST_IDENTITY';

export interface NotificationRecord {
  id: string;
  kind: NotificationKind;
  dedupeKey: string;
  userId: number;
  to: string;
  data: Record<string, string | number | null>;
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
  leaseUntil: string | null;
  providerMessageId: string | null;
  createdAt: string;
  updatedAt: string;
  acceptedAt: string | null;
}

export const NOTIFICATION_MAX_ATTEMPTS = 5;
export const NOTIFICATION_TTL_MS = 7 * 24 * 3600_000;
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 12 * 3600_000];
const LEASE_MS = 60_000;
const FILE = 'notification-outbox.json';
export const outboxPath = () => storeFilePaths(FILE, () => [path.join(process.cwd(), 'data', FILE)])[0];

// ------------------------------------------------------------------ templates
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const inr = (v: unknown) => `₹${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const safeId = (v: unknown) => String(v ?? '').replace(/[^A-Za-z0-9:_-]/g, '');

export function renderNotification(kind: NotificationKind, d: Record<string, any>): { subject: string; text: string; html: string } {
  const app = publicAppUrl();
  let subject: string, lines: string[], link: { href: string; label: string };
  switch (kind) {
    case 'PAYMENT_CONFIRMATION':
      subject = `Payment received: ${d.orderNumber}`;
      lines = [`We have received and verified your payment of ${inr(d.amount)} for ${d.productTitle}.`, `Order: ${d.orderNumber}`, 'Your invoice is available in your account.'];
      link = { href: `${app}/student/orders`, label: 'View your orders and invoice' };
      break;
    case 'COURSE_ENROLMENT':
      subject = `You are enrolled: ${d.productTitle}`;
      lines = [`Your enrolment in ${d.productTitle} is active. You can start learning now.`];
      link = { href: `${app}/student/courses/${safeId(d.courseId)}`, label: 'Open the classroom' };
      break;
    case 'TEST_SERIES_PURCHASE':
      subject = `Test series unlocked: ${d.productTitle}`;
      lines = [`Your purchase of ${d.productTitle} is confirmed. The test is now available in your account.`];
      link = { href: `${app}/student/tests`, label: 'Go to your tests' };
      break;
    case 'REFUND_PROCESSED':
      subject = `Refund processed: ${d.orderNumber}`;
      lines = [`A refund of ${inr(d.amount)} for order ${d.orderNumber} has been processed (reference ${d.refundReference}).`,
        d.fullRefund ? 'Access granted by this order has ended.' : 'This was a partial refund; your access is unchanged.',
        'Refunds normally reach the original payment method within 5–7 working days.'];
      link = { href: `${app}/student/orders`, label: 'View your orders' };
      break;
    case 'DOUBT_RESPONSE':
      subject = 'Your doubt has a new answer';
      lines = [`Faculty replied to your doubt "${d.doubtTitle}".`];
      link = { href: `${app}/student/doubts?doubtId=${safeId(d.doubtId)}`, label: 'Read the answer' };
      break;
    default:
      throw new Error('unknown notification kind');
  }
  const footer = 'You are receiving this because of activity on your 10Q Challenge account. If this was not you, contact support.';
  const text = `${lines.join('\n')}\n\n${link.label}: ${link.href}\n\n${footer}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a">${lines.map((l) => `<p>${esc(l)}</p>`).join('')}<p><a href="${esc(link.href)}">${esc(link.label)}</a></p><p style="color:#64748b;font-size:12px">${esc(footer)}</p></div>`;
  return { subject, text, html };
}

// ------------------------------------------------------------------ store (mutex + lock file)
let chain: Promise<unknown> = Promise.resolve();
function readAll(): NotificationRecord[] {
  const p = outboxPath();
  if (!fs.existsSync(p)) return [];
  const v = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!Array.isArray(v)) throw new Error(`${FILE} is not a JSON array`);
  return v;
}
async function withOutbox<T>(fn: (all: NotificationRecord[]) => { result: T; write: boolean }): Promise<T> {
  const run = async () => {
    const p = outboxPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const lock = `${p}.lock`;
    const start = Date.now();
    for (;;) {
      try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch {
        try { if (Date.now() - fs.statSync(lock).mtimeMs > 30_000) fs.rmSync(lock, { force: true }); } catch {}
        if (Date.now() - start > 10_000) throw new Error('notification outbox is locked');
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    try {
      const all = readAll();
      const { result, write } = fn(all);
      if (write) { const tmp = `${p}.tmp.${process.pid}.${Date.now()}`; fs.writeFileSync(tmp, JSON.stringify(all, null, 2)); fs.renameSync(tmp, p); }
      return result;
    } finally { fs.rmSync(lock, { force: true }); }
  };
  const next = chain.then(run, run);
  chain = next.catch(() => undefined);
  return next as Promise<T>;
}

// ------------------------------------------------------------------ API
export async function enqueueNotification(input: { kind: NotificationKind; userId: number; to: string; dedupeKey: string; data: Record<string, string | number | null> }): Promise<{ record: NotificationRecord; duplicate: boolean }> {
  const now = new Date().toISOString();
  return withOutbox<{ record: NotificationRecord; duplicate: boolean }>((all) => {
    const existing = all.find((r) => r.dedupeKey === input.dedupeKey);
    if (existing) return { result: { record: existing, duplicate: true }, write: false };
    const rec: NotificationRecord = {
      id: crypto.randomUUID(), kind: input.kind, dedupeKey: input.dedupeKey, userId: Number(input.userId), to: String(input.to || '').trim(), data: input.data,
      status: isDesignatedTestRecord({ studentEmail: input.to }) ? 'SUPPRESSED_TEST_IDENTITY' : 'QUEUED',
      attempts: 0, lastError: null, nextAttemptAt: now, leaseUntil: null, providerMessageId: null, createdAt: now, updatedAt: now, acceptedAt: null,
    };
    all.push(rec);
    return { result: { record: rec, duplicate: false }, write: true };
  });
}

const DUE: NotificationStatus[] = ['QUEUED', 'RETRY_SCHEDULED', 'NOT_CONFIGURED', 'SENDING'];

/** Claim and send one record (lease prevents two processes sending it at the same time). */
async function dispatchRecord(id: string, nowMs: number): Promise<NotificationStatus | null> {
  const claimed = await withOutbox<NotificationRecord | null>((all) => {
    const r = all.find((x) => x.id === id);
    if (!r || !DUE.includes(r.status)) return { result: null, write: false };
    if (r.status === 'SENDING' && r.leaseUntil && Date.parse(r.leaseUntil) > nowMs) return { result: null, write: false };
    if (r.nextAttemptAt && Date.parse(r.nextAttemptAt) > nowMs && r.status !== 'SENDING') return { result: null, write: false };
    if (nowMs - Date.parse(r.createdAt) > NOTIFICATION_TTL_MS) { r.status = 'EXPIRED'; r.updatedAt = new Date(nowMs).toISOString(); return { result: null, write: true }; }
    if (!getEmailConfig().configured) {
      const changed = r.status !== 'NOT_CONFIGURED';
      r.status = 'NOT_CONFIGURED'; r.lastError = getEmailConfig().reason || 'E-mail is not configured.'; r.updatedAt = new Date(nowMs).toISOString();
      return { result: null, write: changed };
    }
    r.status = 'SENDING'; r.leaseUntil = new Date(nowMs + LEASE_MS).toISOString(); r.attempts += 1; r.updatedAt = new Date(nowMs).toISOString();
    return { result: { ...r }, write: true };
  });
  if (!claimed) return null;
  const msg = renderNotification(claimed.kind, claimed.data);
  const res = await sendEmail({ to: claimed.to, ...msg, idempotencyKey: claimed.dedupeKey });
  return withOutbox<NotificationStatus>((all) => {
    const r = all.find((x) => x.id === id)!;
    const at = new Date().toISOString();
    r.leaseUntil = null; r.updatedAt = at;
    if (res.ok) { r.status = 'ACCEPTED_BY_PROVIDER'; r.providerMessageId = res.providerMessageId; r.acceptedAt = at; r.lastError = null; r.nextAttemptAt = null; }
    else if (r.attempts >= NOTIFICATION_MAX_ATTEMPTS) { r.status = 'FAILED_PERMANENT'; r.lastError = res.error; r.nextAttemptAt = null; }
    else { r.status = 'RETRY_SCHEDULED'; r.lastError = res.error; r.nextAttemptAt = new Date(nowMs + BACKOFF_MS[Math.min(r.attempts - 1, BACKOFF_MS.length - 1)]).toISOString(); }
    console.log(`[notifications] ${r.id} ${r.kind} -> ${r.status} (attempt ${r.attempts})`); // no recipient, no body
    return { result: r.status, write: true };
  });
}

export async function dispatchPendingNotifications(opts: { nowMs?: number; limit?: number } = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const ids = readAll().filter((r) => DUE.includes(r.status)).slice(0, opts.limit ?? 50).map((r) => r.id);
  const out: Record<string, number> = {};
  for (const id of ids) { const s = await dispatchRecord(id, nowMs); if (s) out[s] = (out[s] || 0) + 1; }
  return { examined: ids.length, results: out };
}

/** Enqueue + immediate best-effort dispatch. Never throws into the calling business flow. */
export async function notifySafely(input: Parameters<typeof enqueueNotification>[0]): Promise<NotificationStatus | 'ERROR'> {
  try {
    if (!input.to) return 'ERROR';
    const { record, duplicate } = await enqueueNotification(input);
    if (duplicate || record.status === 'SUPPRESSED_TEST_IDENTITY') return record.status;
    return (await dispatchRecord(record.id, Date.now())) || readAll().find((r) => r.id === record.id)?.status || 'QUEUED';
  } catch (e: any) {
    console.error(`[notifications] enqueue/dispatch failed for ${input.kind}: ${String(e?.message || e).slice(0, 120)}`);
    return 'ERROR';
  }
}

export function listNotifications(filter: { userId?: number; kind?: NotificationKind } = {}): Omit<NotificationRecord, 'to'>[] {
  return readAll().filter((r) => (!filter.userId || r.userId === filter.userId) && (!filter.kind || r.kind === filter.kind))
    .map(({ to, ...r }) => ({ ...r, toMasked: to.replace(/^(.{1,2}).*(@.*)$/, '$1***$2') } as any));
}
