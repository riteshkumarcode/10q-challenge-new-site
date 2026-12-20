#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Test Series platform upgrade: inventory + legacy backfill (re-runnable).
//
//   node scripts/test-series-upgrade.js inventory [--out <file.json>]
//   node scripts/test-series-upgrade.js backfill --operator "<name>" [--confirm]
//   (production: tenq-operator test-series-upgrade <inventory|backfill> ...)
//
// inventory  READ-ONLY. Series / questions / attempts / exams counts, the migration plan (one
//            migrated individual test per series, id = series id; one course bundle per course
//            link), problems that block a series (missing or duplicated questions, a question listed
//            by two series, subject marking overrides the old engine never applied, test id taken),
//            the exam mapping report (examTag -> Exam Master candidates; never auto-mapped), and —
//            with DATABASE_URL — Test Series entitlements per series ("TS:<id>" rows, READ ONLY).
// backfill   Dry run by default. With --confirm: writes ONLY test-papers.json (migrated tests,
//            Published ones with a frozen snapshot built from the same data the previous engine
//            read) and test-series-bundles.json (origin legacy-courseId). Never writes
//            test-series.json, questions.json, test-attempts.json or any database table. Copies the
//            two stores to <DATA_STORE_DIR>/audit/test-series-backfill-<ts>/ first, writes under the
//            application's lock, re-reads and verifies that every other store is byte-identical,
//            appends to audit/operations.log.jsonl. A series with a problem is skipped and reported
//            (exit 3), never guessed. Idempotent: a second run finds nothing to do.
//
// Entitlement counts (enrolments + order items for "TS:<id>" products) are read in a READ ONLY
// transaction over verified TLS. If they cannot be read (no DATABASE_URL, connection/TLS failure,
// schema mismatch, failed query) the result is status UNAVAILABLE and the exit code is 4 — never a
// silent null or zero; --confirm then refuses before writing. --without-database (isolated test
// copies only) reports status NOT_CHECKED instead.
// Rollback: restore the two stores from the audit copy (or delete them: the previous release never
// reads them). Exit codes: 0 ok, 2 refused, 3 problems found (affected series skipped),
// 4 entitlement counts unavailable, 1 error.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..');
const FRONTEND = path.join(REPO, 'frontend');
const TOOL = 'test-series-upgrade/1.0.0';
const PAPERS = 'test-papers.json';
const BUNDLES = 'test-series-bundles.json';
const STORES = ['test-series.json', 'questions.json', 'exams.json', 'courses.json', 'subjects.json', 'chapters.json', 'test-attempts.json',
  'exam-patterns.json', 'marking-schemes.json', PAPERS, BUNDLES, 'test-series-pages.json'];

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a === '--without-database') out.withoutDatabase = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
    else out._.push(a);
  }
  return out;
}
function refuse(msg) { console.log(JSON.stringify({ tool: TOOL, status: 'REFUSED', reason: msg }, null, 2)); process.exit(2); }
async function loadApp(rel) {
  const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND }, interopDefault: true, moduleCache: true });
  return jiti.import(path.join(FRONTEND, rel));
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
/**
 * Duplicate and missing ids, compared as stored. Numeric ids (numbers, or digit-only strings, which the
 * application resolves with Number()) are compared by value; any other text id (attempt ids such as
 * "att_…") is compared exactly as text and never converted. Rows without a usable id are reported by
 * position. Nothing is rewritten: this only reports.
 */
function idIssues(rows) {
  const seen = new Set(), duplicates = [], missingAt = [];
  (rows || []).forEach((r, i) => {
    const id = r ? r.id : undefined;
    if (id === null || id === undefined || (typeof id === 'string' && id.trim() === '') || (typeof id === 'number' && !Number.isFinite(id))) { missingAt.push(i); return; }
    const key = typeof id === 'number' || (typeof id === 'string' && /^\d+$/.test(id.trim())) ? `n:${Number(id)}`
      : typeof id === 'string' ? `s:${id}` : `j:${JSON.stringify(id)}`;
    if (seen.has(key)) duplicates.push(id);
    seen.add(key);
  });
  return { duplicates, missingAt };
}

function fingerprint(store) {
  const fp = {};
  for (const f of STORES) {
    const p = store.jsonStorePaths(f).find((x) => fs.existsSync(x));
    fp[f] = p ? { sha256: sha(fs.readFileSync(p)), bytes: fs.statSync(p).size } : { missing: true };
  }
  return fp;
}

function loadStores(store) {
  const out = {};
  for (const f of STORES) out[f] = store.readJsonArray(f); // strict: a corrupted store aborts
  return out;
}

/** examTag -> Exam Master candidates (case/space-insensitive containment). Reported, never applied. */
function examMapping(series, exams) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const tags = [...new Set(series.map((s) => s.examTag))];
  return tags.map((tag) => {
    const t = norm(tag);
    const cands = exams.filter((e) => { const n = norm(e.examName); return n && t && (n === t || n.includes(t) || t.includes(n)); }).map((e) => ({ id: e.id, examName: e.examName }));
    return { examTag: tag, series: series.filter((s) => s.examTag === tag).map((s) => s.id), candidates: cands, status: cands.length === 1 ? 'SINGLE_CANDIDATE' : cands.length ? 'AMBIGUOUS' : 'NO_MATCH', applied: false };
  });
}

/**
 * Test Series entitlement counts, READ ONLY, on an open pg-compatible client (the caller owns the
 * transaction). The schema is checked first; a missing table/column, or any failed query, THROWS —
 * a count is never turned into null or zero. A returned 0 is a verified zero.
 *
 * Order items: the commerce engine stores products as product_type + product_id (order-service.ts:
 * product_type 'TEST_SERIES' for product_id "TS:<id>"); historical rows backfilled by migration 03
 * carry product_type 'COURSE' with the order's original course_id, so a legacy Test Series line may
 * appear as COURSE + "TS:<id>". A line counts when EITHER marker says Test Series; the key format is
 * the one parseProductKey() accepts (^TS:\d{1,9}$ after trimming). Course lines ("12"), other text,
 * "TS:" with no/non-digit id and other product types are not counted. Inconsistent rows are reported.
 */
const TS_KEY_SQL = `btrim(product_id) ~ '^TS:[0-9]{1,9}$'`;
const REQUIRED_COLUMNS = {
  'commerce.enrollments': ['course_id', 'enrollment_source', 'settlement_status', 'access_state'],
  'commerce.order_items': ['product_type', 'product_id'],
};
async function countTestSeriesEntitlements(c) {
  for (const [table, cols] of Object.entries(REQUIRED_COLUMNS)) {
    const [schema, name] = table.split('.');
    const have = new Set((await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`, [schema, name])).rows.map((r) => r.column_name));
    if (!have.size) throw new Error(`SCHEMA_MISMATCH: table ${table} not found; entitlement counts unavailable.`);
    const missing = cols.filter((x) => !have.has(x));
    if (missing.length) throw new Error(`SCHEMA_MISMATCH: ${table} has no column(s) ${missing.join(', ')}; entitlement counts unavailable.`);
  }
  const bySeries = (await c.query(`SELECT course_id, enrollment_source, settlement_status, access_state, COUNT(*)::int AS n FROM commerce.enrollments WHERE course_id LIKE 'TS:%' GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`)).rows;
  const o = (await c.query(`SELECT
      COUNT(*) FILTER (WHERE product_type = 'TEST_SERIES' OR ${TS_KEY_SQL})::int AS total,
      COUNT(*) FILTER (WHERE product_type = 'TEST_SERIES' AND ${TS_KEY_SQL})::int AS typed,
      COUNT(*) FILTER (WHERE product_type IS DISTINCT FROM 'TEST_SERIES' AND ${TS_KEY_SQL})::int AS key_only,
      COUNT(*) FILTER (WHERE product_type = 'TEST_SERIES' AND NOT ${TS_KEY_SQL})::int AS type_only,
      COUNT(*)::int AS all_items
    FROM commerce.order_items`)).rows[0];
  if (!o || [o.total, o.typed, o.key_only, o.type_only, o.all_items].some((n) => !Number.isInteger(n))) throw new Error('order-item count returned no usable number; entitlement counts unavailable.');
  const orderBySeries = (await c.query(`SELECT btrim(product_id) AS product_id, product_type, COUNT(*)::int AS n FROM commerce.order_items WHERE product_type = 'TEST_SERIES' OR ${TS_KEY_SQL} GROUP BY 1,2 ORDER BY 1,2`)).rows;
  return {
    status: 'VERIFIED',
    testSeriesEnrolmentRows: bySeries.reduce((m, r) => m + r.n, 0), bySeries,
    testSeriesOrderItems: o.total,
    orderItems: { testSeries: o.total, typedAndKeyed: o.typed, legacyKeyOnly: o.key_only, typeWithoutTsKey: o.type_only, allProducts: o.all_items, bySeries: orderBySeries },
  };
}

/** Never throws: { status: 'VERIFIED', ... } or { status: 'UNAVAILABLE', error } / { status: 'NOT_CHECKED' }. */
async function entitlementStatus(withoutDatabase) {
  if (withoutDatabase) return { status: 'NOT_CHECKED', reason: '--without-database given (isolated test copies only); counts were not read.' };
  try { return await entitlementInventory(); } catch (e) { return { status: 'UNAVAILABLE', error: e.message }; }
}

async function entitlementInventory() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL not set; entitlement counts unavailable (use --without-database only on isolated copies).');
  const { Client } = require(path.join(FRONTEND, 'node_modules', 'pg'));
  // Same TLS policy as the application and the other operator tools (lib/db-tls.ts): verify-full
  // against PGSSLROOTCERT; certificate verification cannot be switched off in production.
  const { postgresPoolTarget, databaseHost, isLoopbackDatabaseHost } = await loadApp('lib/db-tls.ts');
  const target = postgresPoolTarget(url);
  const c = new Client(target);
  await c.connect();
  try {
    await c.query('BEGIN READ ONLY');
    const tls = (await c.query('SELECT COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS ssl')).rows[0].ssl === true;
    if (!tls && !isLoopbackDatabaseHost(databaseHost(url))) throw new Error('connection is not TLS-encrypted; refusing to read.');
    const readOnly = (await c.query('SHOW transaction_read_only')).rows[0].transaction_read_only === 'on';
    if (!readOnly) throw new Error('transaction is not read-only; refusing to read.');
    const connection = { tls, certificateVerified: !!(target.ssl && target.ssl.rejectUnauthorized && target.ssl.ca), readOnlyTransaction: readOnly };
    const counts = await countTestSeriesEntitlements(c);
    await c.query('ROLLBACK');
    return { ...counts, connection };
  } finally { await c.end().catch(() => {}); }
}

async function main() {
  const a = args(process.argv.slice(2));
  const cmd = a._[0];
  if (cmd !== 'inventory' && cmd !== 'backfill') refuse('usage: test-series-upgrade <inventory|backfill> [--operator "<name>"] [--confirm] [--out file]');
  const dataDir = process.env.DATA_STORE_DIR && process.env.DATA_STORE_DIR.trim();
  if (!dataDir || !path.isAbsolute(dataDir) || !fs.existsSync(dataDir)) refuse('DATA_STORE_DIR must point at the existing data store.');
  const store = await loadApp('lib/academic/json-store.ts');
  for (const f of ['test-series.json', 'questions.json']) {
    if (!store.jsonStorePaths(f).some((p) => fs.existsSync(p))) refuse(`${f} not found under DATA_STORE_DIR (${dataDir}); refusing to report on what may be the wrong directory.`);
  }
  const papersLib = await loadApp('lib/testseries/papers.ts');
  const sellingLib = await loadApp('lib/testseries/selling.ts');
  const s = loadStores(store);
  const counts = Object.fromEntries(STORES.map((f) => [f, s[f].length]));
  const ids = Object.fromEntries(STORES.map((f) => [f, idIssues(s[f])]));
  const duplicates = Object.fromEntries(Object.entries(ids).filter(([, v]) => v.duplicates.length).map(([f, v]) => [f, v.duplicates]));
  const missingIds = Object.fromEntries(Object.entries(ids).filter(([, v]) => v.missingAt.length).map(([f, v]) => [f, v.missingAt]));
  const plan = (cur) => {
    const p = papersLib.planLegacyPapers(cur['test-series.json'], cur['questions.json'], cur[PAPERS]);
    const blocked = new Set(p.problems.map((x) => x.seriesId).filter(Boolean));
    const bundles = sellingLib.planLegacyBundles(cur['test-series.json'].filter((x) => !blocked.has(Number(x.id))), cur[BUNDLES]);
    return { papers: p.create.filter((x) => !blocked.has(x.seriesId)), bundles, problems: p.problems };
  };
  const p1 = plan(s);
  const attempts = s['test-attempts.json'];
  const attemptSummary = { total: attempts.length, byStatus: attempts.reduce((m, x) => ((m[x.status] = (m[x.status] || 0) + 1), m), {}), engineV2: attempts.filter((x) => x.v2).length, paperIdsWithoutSeries: [...new Set(attempts.map((x) => Number(x.paperId)))].filter((id) => !s['test-series.json'].some((t) => Number(t.id) === id) && !s[PAPERS].some((t) => Number(t.id) === id)) };

  if (cmd === 'inventory') {
    const out = {
      tool: TOOL, status: 'OK', mode: 'READ_ONLY', at: new Date().toISOString(), dataDir, counts, duplicateIds: duplicates, missingIds, fingerprint: fingerprint(store),
      series: s['test-series.json'].map((t) => ({ id: t.id, examTag: t.examTag, status: t.status, courseId: t.courseId ?? null, price: t.price, isFree: !!t.isFree, questions: (t.questionIds || []).length, markingScheme: t.markingScheme || null, independentSale: t.independentSale || null })),
      plan: { tests: p1.papers.map((x) => ({ id: x.id, seriesId: x.seriesId, status: x.status, questions: x.sections[0].questionIds.length, marking: x.legacyMarking })), bundles: p1.bundles.map((b) => ({ seriesId: b.seriesId, courseId: b.courseId })) },
      problems: p1.problems,
      examMapping: examMapping(s['test-series.json'], s['exams.json']),
      attempts: attemptSummary,
      entitlements: await entitlementStatus(a.withoutDatabase),
    };
    const text = JSON.stringify(out, null, 2);
    if (a.out) {
      const target = path.resolve(a.out);
      if (target.startsWith(path.resolve(dataDir) + path.sep)) refuse('--out must be outside the data store.');
      fs.writeFileSync(target, text);
    }
    console.log(text);
    process.exit(exitCode(out.entitlements, p1.problems));
  }

  const operator = String(a.operator || '').trim();
  if (operator.length < 2) refuse('--operator "<name>" is required.');
  if (Object.keys(duplicates).length) refuse(`duplicate ids in ${Object.keys(duplicates).join(', ')}; resolve before backfilling.`);
  if (Object.keys(missingIds).length) refuse(`rows without an id in ${Object.keys(missingIds).join(', ')}; resolve before backfilling.`);
  const entBefore = await entitlementStatus(a.withoutDatabase);
  const summary = { tests: p1.papers.length, bundles: p1.bundles.length };
  if (!a.confirm) {
    console.log(JSON.stringify({ tool: TOOL, status: 'DRY_RUN', plan: summary, problems: p1.problems, counts, entitlements: entBefore, note: 'Nothing written. Re-run with --confirm to write migrated tests and bundles.' }, null, 2));
    process.exit(exitCode(entBefore, p1.problems));
  }
  if (entBefore.status === 'UNAVAILABLE') {
    console.log(JSON.stringify({ tool: TOOL, status: 'REFUSED', reason: 'entitlement counts unavailable; nothing written.', entitlements: entBefore }, null, 2));
    process.exit(4);
  }
  if (!summary.tests && !summary.bundles) {
    console.log(JSON.stringify({ tool: TOOL, status: 'NOTHING_TO_DO', counts, problems: p1.problems }, null, 2));
    process.exit(p1.problems.length ? 3 : 0);
  }
  const before = fingerprint(store);
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const auditDir = path.join(dataDir, 'audit', `test-series-backfill-${ts}`);
  fs.mkdirSync(auditDir, { recursive: true });
  for (const f of [PAPERS, BUNDLES]) {
    const p = store.jsonStorePaths(f).find((x) => fs.existsSync(x));
    fs.writeFileSync(path.join(auditDir, f), p ? fs.readFileSync(p) : '[]');
  }
  fs.writeFileSync(path.join(auditDir, 'fingerprint-before.json'), JSON.stringify(before, null, 2));

  const written = await store.mutateJsonStores([PAPERS, BUNDLES], (rows) => {
    // Re-plan under the lock with the freshest rows.
    const fresh = plan({ ...s, [PAPERS]: rows[PAPERS], [BUNDLES]: rows[BUNDLES] });
    const papers = rows[PAPERS];
    for (const p of fresh.papers) {
      const snap = papersLib.legacySnapshotFor(p, s['questions.json']);
      papers.push(snap ? { ...p, published: snap } : p);
    }
    const bundles = rows[BUNDLES];
    let id = store.nextId(bundles);
    for (const b of fresh.bundles) bundles.push({ ...b, id: id++ });
    return { rows: { [PAPERS]: papers, [BUNDLES]: bundles }, result: { tests: fresh.papers.length, bundles: fresh.bundles.length, publishedSnapshots: fresh.papers.filter((p) => p.status === 'Published').length } };
  }, (file, rows) => {
    if (new Set(rows.map((r) => Number(r.id))).size !== rows.length) throw new Error(`validation: duplicate ids in ${file}`);
    if (file === PAPERS) for (const r of rows.filter((x) => x.legacy)) if (Number(r.id) !== Number(r.seriesId)) throw new Error(`validation: migrated test ${r.id} must equal its series id`);
    if (file === BUNDLES) {
      const seen = new Set();
      for (const r of rows) { const k = `${r.seriesId}:${r.courseId}`; if (seen.has(k)) throw new Error(`validation: duplicate bundle ${k}`); seen.add(k); }
    }
  });

  const after = fingerprint(store);
  const changedOther = STORES.filter((f) => f !== PAPERS && f !== BUNDLES && JSON.stringify(before[f]) !== JSON.stringify(after[f]));
  const s2 = loadStores(store);
  const p2 = plan(s2);
  const legacy = s2[PAPERS].filter((x) => x.legacy);
  // every migrated Published test must reproduce the old engine's question list and marks exactly
  const mismatch = [];
  for (const t of legacy) {
    const series = s2['test-series.json'].find((x) => Number(x.id) === Number(t.seriesId));
    const ids = (series && series.questionIds || []).map(Number);
    if (JSON.stringify(ids) !== JSON.stringify(t.sections[0].questionIds)) mismatch.push({ testId: t.id, issue: 'question list differs' });
    if (t.status === 'Published' && ids.length && !t.published) mismatch.push({ testId: t.id, issue: 'published without snapshot' });
  }
  const verify = { otherStoresUnchanged: changedOther.length === 0, changedOther, remaining: { tests: p2.papers.length, bundles: p2.bundles.length }, migratedTests: legacy.length, bundles: s2[BUNDLES].length, mismatch };
  const ok = verify.otherStoresUnchanged && !verify.remaining.tests && !verify.remaining.bundles && !mismatch.length;
  fs.writeFileSync(path.join(auditDir, 'fingerprint-after.json'), JSON.stringify(after, null, 2));
  const line = { at: new Date().toISOString(), tool: TOOL, op: 'test-series-backfill', operator, written, verify, auditDir, ok };
  fs.mkdirSync(path.join(dataDir, 'audit'), { recursive: true });
  fs.appendFileSync(path.join(dataDir, 'audit', 'operations.log.jsonl'), JSON.stringify(line) + '\n');
  const entAfter = await entitlementStatus(a.withoutDatabase);
  const strip = (e) => ({ rows: e.testSeriesEnrolmentRows, bySeries: e.bySeries, orderItems: e.orderItems });
  const verified = entBefore.status === 'VERIFIED' && entAfter.status === 'VERIFIED';
  const entitlements = { before: entBefore, after: entAfter, unchanged: verified ? JSON.stringify(strip(entBefore)) === JSON.stringify(strip(entAfter)) : null };
  console.log(JSON.stringify({ tool: TOOL, status: ok ? 'APPLIED' : 'VERIFY_FAILED', written, verify, entitlements, problems: p1.problems, auditDir, rollback: `restore ${PAPERS} and ${BUNDLES} from ${auditDir} (or delete both; the previous release never reads them)` }, null, 2));
  process.exit(!ok ? 1 : entAfter.status === 'UNAVAILABLE' ? 4 : entitlements.unchanged === false ? 1 : (p1.problems.length ? 3 : 0));
}

/** 4 = entitlement counts unavailable (overrides 3: the preview is not trustworthy without them). */
function exitCode(ent, problems) { return ent && ent.status === 'UNAVAILABLE' ? 4 : problems.length ? 3 : 0; }

if (require.main === module) main().catch((e) => { console.error(JSON.stringify({ tool: TOOL, status: 'ERROR', error: e.message })); process.exit(1); });
module.exports = { idIssues, countTestSeriesEntitlements, entitlementStatus };
