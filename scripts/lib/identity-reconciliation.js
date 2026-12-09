// ==============================================================================
// 10Q CHALLENGE — identity reconciliation rules (Phase 3.1A, read-only tooling)
//
// Pure functions: no database or file access. They classify whether two account records, or a
// historical record and an account, refer to the same person. They NEVER treat a matching
// integer ID or a matching e-mail address on its own as proof of identity.
//
// Statuses:
//   CONFIRMED_MATCH            same account record: same e-mail AND same account creation time
//                              AND same password-hash lineage (a copy of the same row)
//   CONFIRMED_DIFFERENT_PERSON distinct account creations sharing nothing but the integer ID:
//                              different e-mail, name, mobile number and password hash
//   AMBIGUOUS                  partial overlap (e.g. same name or mobile, different e-mail),
//                              or not enough fields to decide
//   SOURCE_MISSING             one side has no record (account absent, or reference to an ID
//                              with no account)
//   NEEDS_OWNER_REVIEW         same e-mail but a different account creation (re-created or
//                              re-registered account) — only the owner can decide
// ==============================================================================
'use strict';

const STATUSES = ['CONFIRMED_MATCH', 'CONFIRMED_DIFFERENT_PERSON', 'AMBIGUOUS', 'SOURCE_MISSING', 'NEEDS_OWNER_REVIEW'];

const norm = (v) => (v === null || v === undefined ? '' : String(v).trim().toLowerCase());
const normName = (v) => norm(v).replace(/\s+/g, ' ');
const normMobile = (v) => norm(v).replace(/[^0-9]/g, '').slice(-10);

/** Field-level evidence between two account records (any shape with email/fullName/...). */
function accountEvidence(a, b) {
  const e = {
    sameEmail: !!norm(a.email) && norm(a.email) === norm(b.email),
    sameName: !!normName(a.fullName) && normName(a.fullName) === normName(b.fullName),
    sameMobile: normMobile(a.mobileNumber).length >= 6 && normMobile(a.mobileNumber) === normMobile(b.mobileNumber),
    samePasswordHash: !!a.passwordHash && a.passwordHash === b.passwordHash,
    sameCreatedAt: !!a.createdAt && a.createdAt === b.createdAt,
    sameRole: norm(a.role) === norm(b.role),
  };
  return e;
}

/**
 * Classifies two account records (from two databases or two snapshots).
 * The integer ID is deliberately not an input: callers pair records by ID or by e-mail, and
 * this function decides only from the record contents.
 */
function classifyAccounts(a, b) {
  if (!a || !b) return { status: 'SOURCE_MISSING', evidence: null, reason: 'record present on one side only' };
  const ev = accountEvidence(a, b);
  if (ev.sameEmail && ev.sameCreatedAt && ev.samePasswordHash) {
    return { status: 'CONFIRMED_MATCH', evidence: ev, reason: 'same e-mail, same creation time and same password-hash lineage (copy of the same account row)' };
  }
  if (ev.sameEmail) {
    return { status: 'NEEDS_OWNER_REVIEW', evidence: ev, reason: 'same e-mail but a different account creation (re-created or re-registered); the person may or may not be the same' };
  }
  if (ev.sameName || ev.sameMobile || ev.samePasswordHash) {
    return { status: 'AMBIGUOUS', evidence: ev, reason: 'different e-mail but shared ' + ['sameName', 'sameMobile', 'samePasswordHash'].filter((k) => ev[k]).join(', ') };
  }
  if (!norm(a.email) || !norm(b.email)) {
    return { status: 'AMBIGUOUS', evidence: ev, reason: 'e-mail missing on one side' };
  }
  return { status: 'CONFIRMED_DIFFERENT_PERSON', evidence: ev, reason: 'different e-mail, name, mobile number and password hash: distinct account creations that only share an integer ID' };
}

/**
 * Classifies a historical record (test attempt, doubt, order...) against the account that holds
 * the same integer ID in a given auth database, and against that ID's history across snapshots.
 *   record:  { ownerId, snapshotEmail?, snapshotName?, createdAt? }
 *   account: current account at ownerId in the paired auth DB (or null)
 *   history: [{ source, account|null }] — the same integer ID in other snapshots (optional)
 */
function classifyHistoricalRecord(record, account, history = []) {
  if (!account) return { status: 'SOURCE_MISSING', reason: `no account with ID ${record.ownerId} in the paired login database` };
  const email = norm(record.snapshotEmail);
  if (!email) {
    return { status: 'NEEDS_OWNER_REVIEW', reason: 'record carries no e-mail snapshot; ownership rests on the integer ID alone' };
  }
  if (email !== norm(account.email)) {
    return { status: 'CONFIRMED_DIFFERENT_PERSON', reason: 'record e-mail snapshot differs from the e-mail of the account now holding this ID' };
  }
  // Same e-mail. Was this ID ever held by a different account creation in any snapshot?
  const lineage = history.filter((h) => h.account);
  const conflicting = lineage.filter((h) => classifyAccounts(h.account, account).status !== 'CONFIRMED_MATCH');
  if (conflicting.length) {
    return { status: 'AMBIGUOUS', reason: `e-mail matches, but ID ${record.ownerId} belonged to a different account creation in: ${conflicting.map((h) => h.source).join(', ')}` };
  }
  if (record.createdAt && account.createdAt && new Date(record.createdAt).getTime() < new Date(account.createdAt).getTime()) {
    return { status: 'NEEDS_OWNER_REVIEW', reason: 'record is older than the account that now holds the ID (account may have been re-created)' };
  }
  if (record.snapshotName && normName(record.snapshotName) !== normName(account.fullName)) {
    return { status: 'CONFIRMED_MATCH', reason: 'e-mail snapshot matches and the account lineage is unbroken (display name differs — name changes are allowed)', nameDiffers: true };
  }
  return { status: 'CONFIRMED_MATCH', reason: 'e-mail snapshot matches the account and the account lineage is unbroken in every available snapshot' };
}

/** A record may be mapped automatically only when confirmed; everything else is quarantined. */
const isSafelyMappable = (status) => status === 'CONFIRMED_MATCH';

// ---- Phase 3.1B: owner-approved policy (frontend/lib/identity/identity-policy.json) ----------
const POLICY = require('../../frontend/lib/identity/identity-policy.json');

const recordKey = (source, table, recordId) => `${source}|${table}|${recordId}`;
const QUARANTINED_RECORD_KEYS = new Set(POLICY.quarantinedRecords.map((r) => recordKey(r.source, r.table, r.recordId)));
const QUARANTINED_DB_SHA = new Set(POLICY.quarantinedLoginDatabases.map((d) => d.sha256));
const TEST_EMAILS = new Set(POLICY.designatedTestIdentities.map((t) => norm(t.email)));

/**
 * Decides whether a historical record may EVER be proposed for identity backfill.
 * Pure: it only returns a decision; nothing is written anywhere.
 *   record: { source, table, recordId, ownerId, snapshotEmail?, createdAt? }
 *   ctx:    { loginDbSha256, account (current holder of ownerId in that DB), history? }
 * Returns { eligible: boolean, decision, status?, reason }.
 *   decision: ELIGIBLE | QUARANTINED_RECORD | QUARANTINED_IDENTITY_SOURCE | EXCLUDED_TEST_DATA | NOT_CONFIRMED
 */
function planHistoricalBackfill(record, ctx) {
  if (QUARANTINED_RECORD_KEYS.has(recordKey(record.source, record.table, record.recordId))) {
    return { eligible: false, decision: 'QUARANTINED_RECORD', reason: 'record is on the owner-approved quarantine list; no automatic ownership assignment' };
  }
  if (!ctx || !ctx.loginDbSha256 || QUARANTINED_DB_SHA.has(ctx.loginDbSha256)) {
    return { eligible: false, decision: 'QUARANTINED_IDENTITY_SOURCE', reason: 'the paired login database is quarantined or unidentified; its accounts cannot receive historical records' };
  }
  if (TEST_EMAILS.has(norm(record.snapshotEmail)) || (ctx.account && TEST_EMAILS.has(norm(ctx.account.email)))) {
    return { eligible: false, decision: 'EXCLUDED_TEST_DATA', reason: 'designated test identity: preserved, excluded from backfill and analytics' };
  }
  const c = classifyHistoricalRecord(record, ctx.account || null, ctx.history || []);
  if (!isSafelyMappable(c.status)) return { eligible: false, decision: 'NOT_CONFIRMED', status: c.status, reason: c.reason };
  return { eligible: true, decision: 'ELIGIBLE', status: c.status, reason: c.reason };
}

module.exports = { STATUSES, accountEvidence, classifyAccounts, classifyHistoricalRecord, isSafelyMappable, planHistoricalBackfill, POLICY };
