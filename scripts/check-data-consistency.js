#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — cross-store data consistency check (READ-ONLY, report only)
//
//   node scripts/check-data-consistency.js --sqlite <auth.db> --pglite <dir> --data-dir <dir> [--json out.json]
//
// Compares SQLite authentication, PostgreSQL commerce + learning, the academic catalogue and the
// test-attempt store: student ownership, order references, payment settlement, enrolment status and
// attempt ownership. It never repairs or modifies anything:
//   * SQLite is opened read-only;
//   * the PGlite directory is COPIED to a disposable folder (under the gitignored
//     isolated_acceptance_env/suites/) and only the copy is opened;
//   * JSON stores are only read.
// Output contains record identifiers and counts only — no names, e-mails or other personal data.
// Refuses NODE_ENV=production and any PostgreSQL connection string (no remote databases).
// ==============================================================================
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const repoRoot = path.resolve(__dirname, '..');
const frontendDir = path.join(repoRoot, 'frontend');
const args = process.argv.slice(2);
const get = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };

const ACCESS_STATES = new Set(['ACTIVE', 'PROVISIONED', 'SUSPENDED', 'REVOKED', 'EXPIRED']);
const GRANTING = new Set(['ACTIVE', 'PROVISIONED']);
const SAMPLE = 10;

async function main() {
  if (process.env.NODE_ENV === 'production') { console.error('[GUARD] Refusing to run with NODE_ENV=production.'); process.exit(2); }
  const sqlitePath = get('--sqlite') && path.resolve(get('--sqlite'));
  const pgliteDir = get('--pglite') && path.resolve(get('--pglite'));
  const dataDir = get('--data-dir') && path.resolve(get('--data-dir'));
  if (!sqlitePath || !pgliteDir || !dataDir) { console.error('Usage: --sqlite <auth.db> --pglite <dir> --data-dir <dir> [--json out.json]'); process.exit(2); }
  for (const p of [sqlitePath, pgliteDir, dataDir]) if (!fs.existsSync(p)) { console.error(`[GUARD] not found: ${p}`); process.exit(2); }

  // ---------------- SQLite (read-only) ----------------
  const { DatabaseSync } = require('node:sqlite');
  const auth = new DatabaseSync(sqlitePath, { readOnly: true });
  const users = new Map(auth.prepare('SELECT id, role, isActive FROM users').all().map((u) => [Number(u.id), u]));
  const userEmail = new Map(auth.prepare('SELECT id, email FROM users').all().map((u) => [Number(u.id), String(u.email).toLowerCase()]));
  auth.close();
  const isStudent = (id) => users.has(Number(id)) && users.get(Number(id)).role === 'STUDENT';

  // ---------------- JSON stores (read) ----------------
  const readJson = (f) => { for (const p of [path.join(dataDir, f), path.join(dataDir, 'data', f)]) if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8')); return null; };
  const courses = readJson('courses.json') || [];
  const courseIds = new Set(courses.map((c) => String(c.id)));
  const papers = new Set((readJson('test-series.json') || []).map((t) => Number(t.id)));
  const attempts = readJson('test-attempts.json');

  // ---------------- PGlite (disposable copy) ----------------
  const suites = path.join(repoRoot, 'isolated_acceptance_env', 'suites');
  fs.mkdirSync(suites, { recursive: true });
  const copy = fs.mkdtempSync(path.join(suites, 'consistency-'));
  fs.cpSync(pgliteDir, path.join(copy, 'pg'), { recursive: true, filter: (src) => path.basename(src) !== 'postmaster.pid' });
  const { createRequire } = require('module');
  const req = createRequire(path.join(frontendDir, 'package.json'));
  const { PGlite } = await import(pathToFileURL(req.resolve('@electric-sql/pglite')).href);
  const db = new PGlite(path.join(copy, 'pg'));
  const q = async (sql) => (await db.query(sql)).rows;
  const has = async (t) => Boolean((await q(`SELECT to_regclass('${t}') t`))[0].t);

  const findings = [];
  const add = (area, check, rows, severity, note) => {
    const ids = rows.map((r) => (typeof r === 'object' ? r.id ?? JSON.stringify(r) : r));
    findings.push({ area, check, severity, count: rows.length, sample: ids.slice(0, SAMPLE), note: note || null });
  };

  const orders = (await has('commerce.orders')) ? await q('SELECT id, order_number, user_id, course_id, status, net_payable_amount FROM commerce.orders') : [];
  const payments = (await has('commerce.payments')) ? await q('SELECT id, order_id, amount, settlement_status FROM commerce.payments') : [];
  const enrols = (await has('commerce.enrollments')) ? await q('SELECT id, order_id, user_id, course_id, settlement_status, enrollment_source, access_state FROM commerce.enrollments') : [];
  const refunds = (await has('commerce.refunds')) ? await q('SELECT id, order_id, amount, status FROM commerce.refunds') : [];
  const invoices = (await has('commerce.invoices')) ? await q('SELECT id, order_id, user_id, final_amount FROM commerce.invoices') : [];
  const orderById = new Map(orders.map((o) => [String(o.id), o]));
  const settledByOrder = new Map();
  for (const p of payments) if (p.settlement_status === 'SETTLED') settledByOrder.set(String(p.order_id), (settledByOrder.get(String(p.order_id)) || 0) + Number(p.amount));

  // Commerce: ownership and references
  add('commerce', 'orders whose user_id has no account in SQLite', orders.filter((o) => !users.has(Number(o.user_id))), 'HIGH', 'Order belongs to an ID with no authentication account.');
  add('commerce', 'orders owned by a non-student account', orders.filter((o) => users.has(Number(o.user_id)) && !isStudent(o.user_id)), 'MEDIUM');
  add('commerce', 'orders for a course missing from the catalogue', orders.filter((o) => !courseIds.has(String(o.course_id))), 'MEDIUM');
  add('commerce', 'payments referencing a missing order', payments.filter((p) => !orderById.has(String(p.order_id))), 'HIGH');
  add('commerce', 'SETTLED payment amount differs from the order net payable', payments.filter((p) => p.settlement_status === 'SETTLED' && orderById.has(String(p.order_id)) && Math.abs(Number(p.amount) - Number(orderById.get(String(p.order_id)).net_payable_amount)) > 0.009), 'HIGH');
  add('commerce', 'orders marked PAID / refunded without a SETTLED payment', orders.filter((o) => ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'REFUND_REQUESTED'].includes(o.status) && !settledByOrder.has(String(o.id))), 'HIGH');
  add('commerce', 'SETTLED payment whose order is not in a paid state', payments.filter((p) => p.settlement_status === 'SETTLED' && orderById.has(String(p.order_id)) && !['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'REFUND_REQUESTED'].includes(orderById.get(String(p.order_id)).status)), 'MEDIUM');
  add('commerce', 'confirmed refunds exceeding the settled amount of their order', [...new Set(refunds.filter((r) => r.status === 'CONFIRMED').map((r) => String(r.order_id)))].filter((oid) => refunds.filter((r) => String(r.order_id) === oid && r.status === 'CONFIRMED').reduce((s, r) => s + Number(r.amount), 0) - (settledByOrder.get(oid) || 0) > 0.009), 'HIGH');
  add('commerce', 'invoices whose order is missing or owned by another user', invoices.filter((i) => !orderById.has(String(i.order_id)) || Number(orderById.get(String(i.order_id)).user_id) !== Number(i.user_id)), 'HIGH');
  add('commerce', 'invoice final amount differs from the settled payment', invoices.filter((i) => settledByOrder.has(String(i.order_id)) && Math.abs(Number(i.final_amount) - settledByOrder.get(String(i.order_id))) > 0.009), 'MEDIUM');

  // Enrolments
  add('enrolment', 'enrolments whose user_id has no account in SQLite', enrols.filter((e) => !users.has(Number(e.user_id))), 'HIGH', 'Access is keyed to an ID with no account; a recreated account could inherit it.');
  add('enrolment', 'enrolments for a course missing from the catalogue', enrols.filter((e) => !courseIds.has(String(e.course_id))), 'MEDIUM');
  add('enrolment', 'unknown access_state values', enrols.filter((e) => !ACCESS_STATES.has(e.access_state)), 'MEDIUM');
  add('enrolment', 'order-based enrolment whose order belongs to another student or course', enrols.filter((e) => e.order_id && orderById.has(String(e.order_id)) && (Number(orderById.get(String(e.order_id)).user_id) !== Number(e.user_id) || String(orderById.get(String(e.order_id)).course_id) !== String(e.course_id))), 'HIGH');
  add('enrolment', 'COMMERCE_ORDER enrolment without a SETTLED payment for its order', enrols.filter((e) => e.enrollment_source === 'COMMERCE_ORDER' && !settledByOrder.has(String(e.order_id))), 'HIGH');
  add('enrolment', 'SETTLED payments with no enrolment for that student and course (paid, no access record)', payments.filter((p) => p.settlement_status === 'SETTLED' && orderById.has(String(p.order_id)) && !enrols.some((e) => Number(e.user_id) === Number(orderById.get(String(p.order_id)).user_id) && String(e.course_id) === String(orderById.get(String(p.order_id)).course_id))), 'HIGH');
  add('enrolment', 'unverified historical enrolments (quarantined for review; access preserved)', enrols.filter((e) => e.settlement_status === 'UNVERIFIED_HISTORICAL'), 'INFO', 'Expected under the agreed rules; listed for the review queue, not an error.');
  add('enrolment', 'complimentary grants (Super Admin, no order)', enrols.filter((e) => e.enrollment_source === 'COMPLIMENTARY_GRANT'), 'INFO');
  add('enrolment', 'enrolments currently granting access', enrols.filter((e) => GRANTING.has(e.access_state)), 'INFO');

  // Learning
  for (const [table, col] of [['learning.student_content_progress', 'user_id'], ['learning.student_topic_progress', 'user_id'], ['learning.student_course_activity', 'user_id'], ['learning.student_doubts', 'student_id'], ['learning.student_notes', 'user_id']]) {
    if (!(await has(table))) continue;
    const rows = await q(`SELECT id, ${col} AS owner${table.endsWith('notes') || table.endsWith('doubts') || table.endsWith('progress') || table.endsWith('activity') ? ', course_id' : ''} FROM ${table}`).catch(() => []);
    add('learning', `${table}: owner has no account in SQLite`, rows.filter((r) => !users.has(Number(r.owner))), 'HIGH');
    add('learning', `${table}: course missing from the catalogue`, rows.filter((r) => r.course_id !== undefined && r.course_id !== null && !courseIds.has(String(r.course_id))), 'LOW');
  }

  // Attempts
  if (!Array.isArray(attempts)) {
    add('attempts', 'test-attempt store missing or not a list', [attempts === null ? 'missing' : 'malformed'], 'HIGH');
  } else {
    const idCounts = attempts.reduce((m, a) => m.set(a.id, (m.get(a.id) || 0) + 1), new Map());
    add('attempts', 'duplicate attempt IDs', [...idCounts].filter(([, n]) => n > 1).map(([id]) => id), 'HIGH');
    add('attempts', 'attempts whose studentId has no account in SQLite', attempts.filter((a) => !users.has(Number(a.studentId))), 'HIGH', 'A newly created account with this ID would see these attempts.');
    add('attempts', 'attempts owned by a non-student account', attempts.filter((a) => users.has(Number(a.studentId)) && !isStudent(a.studentId)), 'MEDIUM');
    add('attempts', 'attempt studentEmail differs from the owning account e-mail', attempts.filter((a) => a.studentEmail && userEmail.has(Number(a.studentId)) && String(a.studentEmail).toLowerCase() !== userEmail.get(Number(a.studentId))), 'HIGH', 'Ownership by ID and by recorded e-mail disagree.');
    add('attempts', 'attempts for a test paper missing from the catalogue', attempts.filter((a) => !papers.has(Number(a.paperId))), 'LOW');
    add('attempts', 'COMPLETED attempts without a result', attempts.filter((a) => a.status === 'COMPLETED' && !a.result), 'MEDIUM');
    add('attempts', 'unknown attempt status', attempts.filter((a) => !['IN_PROGRESS', 'COMPLETED', 'ABANDONED'].includes(a.status)), 'MEDIUM');
  }

  await db.close();
  try { fs.rmSync(copy, { recursive: true, force: true }); } catch {}

  const summary = {
    sources: { sqlite: sqlitePath, pglite: pgliteDir, dataDir },
    totals: { accounts: users.size, students: [...users.values()].filter((u) => u.role === 'STUDENT').length, orders: orders.length, payments: payments.length, settledPayments: payments.filter((p) => p.settlement_status === 'SETTLED').length, enrolments: enrols.length, refunds: refunds.length, invoices: invoices.length, attempts: Array.isArray(attempts) ? attempts.length : null, courses: courseIds.size },
    problems: findings.filter((f) => f.severity !== 'INFO' && f.count > 0),
    information: findings.filter((f) => f.severity === 'INFO'),
    clean: findings.filter((f) => f.severity !== 'INFO' && f.count === 0).map((f) => `${f.area}: ${f.check}`),
  };
  const out = get('--json');
  if (out) fs.writeFileSync(out, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => { console.error('consistency check failed:', e.message); process.exit(1); });
