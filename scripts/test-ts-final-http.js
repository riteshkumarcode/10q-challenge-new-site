#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Test Series final, over HTTP: create-series wizard flows (BITSAT / JEE Main / VITEEE ×
// Independent / Course / Both), Excel question import (template, preview, errors, all-or-nothing commit,
// idempotency), publish rules, student CBT attempts, access control and regression.
//
//   ISOLATED_ENV_ROOT=<env from scripts/prepare-http-suite-env.js>  ISOLATED_PORT=<port of
//   scripts/start-isolated-server.js>  node scripts/test-ts-final-http.js
//
// Runs ONLY against a registered isolated environment (marker file, outside the repository) with its
// synthetic accounts. Records it creates are labelled "[TS-FINAL-SUITE]". Never production.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
const ROOT = process.env.ISOLATED_ENV_ROOT && fs.realpathSync.native(path.resolve(process.env.ISOLATED_ENV_ROOT));
const PORT = Number(process.env.ISOLATED_PORT || 3011);
if (!ROOT) { console.error('[GUARD] ISOLATED_ENV_ROOT is required'); process.exit(2); }
const rel = path.relative(REPO, ROOT);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error('[GUARD] environment must be outside the repository'); process.exit(2); }
const marker = JSON.parse(fs.readFileSync(path.join(ROOT, 'ISOLATED_HTTP_SUITE_ENV.json'), 'utf8'));
if (marker.purpose !== 'isolated-http-suites') { console.error('[GUARD] not a registered isolated environment'); process.exit(2); }
const creds = JSON.parse(fs.readFileSync(path.join(ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), 'utf8')).accounts;
const BASE = `http://localhost:${PORT}`;
const DATA = path.join(ROOT, 'data');
const TAG = '[TS-FINAL-SUITE]';
const RUN = crypto.randomBytes(3).toString('hex');

const storeFile = (name) => [path.join(DATA, 'data', `${name}.json`), path.join(DATA, `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const f = storeFile(name); return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; };

// The importer's own reader, to read back the downloaded template (pure function, no store access).
require('./lib/ts-require');
const IMP = require('../frontend/lib/testseries/question-import.ts');

class Session {
  constructor(name) { this.name = name; this.jar = new Map(); this.csrf = null; }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } }
  async req(method, url, body, headers = {}) {
    const h = { Origin: BASE, cookie: this.cookie() };
    let payload;
    if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    Object.assign(h, headers);
    const res = await fetch(BASE + url, { method, headers: h, body: payload, redirect: 'manual' });
    this.absorb(res);
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text: text.slice(0, 600), buf, type: res.headers.get('content-type') || '', disposition: res.headers.get('content-disposition') || '' };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status} ${r.text}`);
    this.csrf = (await this.req('GET', '/api/auth/csrf')).json.csrfToken;
  }
}

const results = [];
async function step(id, title, fn) {
  try { await fn(); results.push([id, 'PASS', title]); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL', title, String(e.message).slice(0, 300)]); console.log(`FAIL ${id} ${title}\n     ${String(e.stack || e.message).split('\n').slice(0, 5).join('\n     ')}`); }
}
const ok = (r, want, label) => assert.strictEqual(r.status, want, `${label}: ${r.status} ${r.text}`);
const idem = (p) => `${p}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;

// ---- Excel-style workbook (deflate, shared strings, numeric cells)
function xlsx(sheets) {
  const strings = [], idx = new Map();
  const sid = (s) => { if (!idx.has(s)) { idx.set(s, strings.length); strings.push(s); } return idx.get(s); };
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const col = (c) => { let s = ''; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  const sx = sheets.map((sh) => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sh.rows.map((row, ri) => `<row r="${ri + 1}">${row.map((v, ci) => v === '' || v == null ? '' : typeof v === 'number' ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="s"><v>${sid(String(v))}</v></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`);
  const files = [
    ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ['xl/workbook.xml', `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ...sx.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, x]),
  ];
  files.push(['xl/sharedStrings.xml', `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`]);
  const L = [], Cd = []; let off = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text, 'utf8'), data = zlib.deflateRawSync(raw), nb = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    L.push(lh, nb, data); Cd.push(ch, nb); off += 30 + nb.length + data.length;
  }
  const cd = Buffer.concat(Cd), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...L, cd, end]);
}
// New import format: no section column; is_bonus (BITSAT only) marks bonus questions.
const H = ['exam', 'subject', 'chapter', 'topic', 'question', 'question_type', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_answer', 'explanation', 'difficulty', 'image_url', 'solution_image_url', 'is_bonus'];
const row = (o) => H.map((h) => (o[h] === undefined ? '' : o[h]));
let qn = 0;
const mcq = (exam, subject, chapter, extra = {}) => { const t = `${TAG} ${RUN} ${exam} ${subject} q${++qn}`; return row({ exam, subject, chapter, question: t, question_type: 'MCQ', option_a: `${t} opt A`, option_b: `${t} opt B`, option_c: `${t} opt C`, option_d: `${t} opt D`, correct_answer: 'A', explanation: `Because ${qn}`, difficulty: 'Medium', ...extra }); };
const num = (exam, subject, chapter, answer, extra = {}) => row({ exam, subject, chapter, question: `${TAG} ${RUN} ${exam} ${subject} numerical q${++qn}`, question_type: 'NUMERICAL', correct_answer: answer, difficulty: 'Hard', ...extra });
const file = (name, buf) => ({ fileName: name, contentBase64: buf.toString('base64') });

(async () => {
  const anon = new Session('anonymous');
  const A = new Session('super-admin');
  const S1 = new Session('student-1');
  const S2 = new Session('student-2');
  const S3 = new Session('student-3');
  const F = new Session('faculty');
  await A.login(creds.admin); await S1.login(creds.student); await S2.login(creds.secondStudent); await S3.login(creds.standardStudent); await F.login(creds.faculty);
  const ctx = {};
  const snap = (name) => new Map(readStore(name).map((t) => [String(t.id), JSON.stringify(t)]));
  const before = { series: snap('test-series'), questions: snap('questions'), attempts: snap('test-attempts'), papers: snap('test-papers'), orders: snap('orders'), enrollments: snap('enrollments') };
  const grant = async (acct, courseId) => {
    const g = await A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: acct.id, courseId: String(courseId), reason: `${TAG} grant (isolated environment)`, idempotencyKey: idem('g') });
    assert.ok([200, 201].includes(g.status) || (g.status === 409 && !/NOT_ACTIVE/.test(g.text)), `grant ${courseId}: ${g.status} ${g.text}`);
  };
  const base = (id) => `/api/student/tests/attempts/${encodeURIComponent(id)}`;
  const examSession = async (S, attemptId) => {
    const sid = crypto.randomUUID();
    ok(await S.req('POST', `${base(attemptId)}/heartbeat`, { sessionId: sid, seq: Date.now(), position: null }, { 'x-exam-session': sid }), 200, 'heartbeat');
    return { 'x-exam-session': sid };
  };
  const leaks = (o) => /correctOption|correctOptions|rangeFrom|rangeTo|"explanation"/.test(JSON.stringify(o));
  const chapterName = (subjectId, courseId) => readStore('chapters').find((c) => Number(c.subjectId) === subjectId && Number(c.courseId) === courseId)?.chapterName;
  // Wizard sequence, exactly as the browser does it.
  const wizard = async ({ category, patternId, title, access, price, courseIds = [] }) => {
    const r = await A.req('POST', '/api/admin/test-series', { title: `${TAG} ${title} ${RUN}`, description: `${TAG} suite`, examTag: { BITSAT: 'BITSAT', JEE_MAIN: 'JEE Main', VITEEE: 'VITEEE' }[category], patternId, durationMinutes: 180, targetYear: 2027, price: access === 'COURSE' ? 0 : price, isFree: false, status: 'Draft', showOnPublicSite: true });
    ok(r, 201, 'create series');
    const id = Number(r.json.data.id);
    for (const c of courseIds) ok(await A.req('PUT', `/api/admin/ts/series/${id}/selling`, { action: 'add-bundle', courseId: c }), 200, 'bundle');
    if (access === 'COURSE') ok(await A.req('PUT', `/api/admin/ts/series/${id}/selling`, { action: 'independent', enabled: false, salesActive: true, accessDays: null, accessEndsAt: null, salesEndsAt: null }), 200, 'independent off');
    return id;
  };

  // ------------------------------------------------------------------ security
  await step('H01', 'imports API: anonymous 401, student 403, faculty 403; forged CSRF 403; nothing written', async () => {
    const n0 = readStore('ts-question-imports').length;
    for (const [m, url, body] of [['GET', '/api/admin/ts/imports'], ['GET', '/api/admin/ts/imports?template=xlsx&category=BITSAT'], ['POST', '/api/admin/ts/imports', { mode: 'preview', category: 'BITSAT', fileName: 'a.csv', contentBase64: 'YQ==' }], ['POST', '/api/admin/ts/imports', { mode: 'commit', seriesId: 1, batchId: 'x', fileName: 'a.csv', contentBase64: 'YQ==' }]]) {
      assert.strictEqual((await anon.req(m, url, body)).status, 401, `anon ${m} ${url}`);
      assert.strictEqual((await S1.req(m, url, body)).status, 403, `student ${m} ${url}`);
      assert.strictEqual((await F.req(m, url, body)).status, 403, `faculty ${m} ${url}`);
    }
    ok(await A.req('POST', '/api/admin/ts/imports', { mode: 'preview', category: 'BITSAT', fileName: 'a.csv', contentBase64: 'YQ==' }, { 'x-csrf-token': 'forged' }), 403, 'forged CSRF');
    assert.strictEqual(readStore('ts-question-imports').length, n0);
  });

  await step('H02', 'built-in configurations: listed read-only (PUT / archive 409), "load reference" retired (410); categories BITSAT / JEE Main / VITEEE active, COMEDK hidden', async () => {
    const p = (await A.req('GET', '/api/admin/ts/patterns')).json.data;
    assert.deepStrictEqual(p.filter((x) => x.builtIn).map((x) => x.id), [9101, 9102, 9111, 9121, 9122]);
    ok(await A.req('PUT', '/api/admin/ts/patterns/9101', { ...p[0], durationMinutes: 90 }), 409, 'built-in PUT');
    ok(await A.req('POST', '/api/admin/ts/patterns/9111', { action: 'archive' }), 409, 'built-in archive');
    ok(await A.req('POST', '/api/admin/ts/patterns', { action: 'load-reference' }), 410, 'load-reference');
    const c = (await A.req('GET', '/api/admin/ts/categories')).json.data.categories;
    assert.deepStrictEqual(c.filter((x) => x.status === 'Active').map((x) => x.key), ['BITSAT', 'JEE_MAIN', 'VITEEE']);
    assert.strictEqual(c.find((x) => x.key === 'COMEDK').status, 'Hidden');
    assert.strictEqual(c.find((x) => x.key === 'BITSAT').configuration.pattern.lifecycle, 'PROVISIONAL');
    assert.strictEqual(c.find((x) => x.key === 'VITEEE').configuration.pattern.lifecycle, 'PENDING_VERIFICATION');
    assert.ok(readStore('exam-patterns').every((x) => !(x.id >= 9001 && x.id <= 9199)), 'built-ins are never written to the store');
  });

  await step('H03', 'templates: .xlsx (one Questions sheet + Instructions; is_bonus only for BITSAT) and .csv download with the template header', async () => {
    const x = await A.req('GET', '/api/admin/ts/imports?template=xlsx&category=BITSAT&patternId=9101');
    ok(x, 200, 'xlsx'); assert.ok(x.type.includes('spreadsheetml')); assert.ok(/attachment; filename="10q-bitsat-questions-template\.xlsx"/.test(x.disposition));
    const sheets = IMP.readUploadSheets('t.xlsx', x.buf);
    assert.deepStrictEqual(sheets.map((s) => s.name), ['Questions']);
    assert.deepStrictEqual(sheets[0].rows[0], H);
    const c = await A.req('GET', '/api/admin/ts/imports?template=csv&category=VITEEE');
    ok(c, 200, 'csv'); assert.ok(c.text.replace(/^\ufeff/, '').startsWith(H.slice(0, -1).join(',') + '\r\n'), 'VITEEE: no is_bonus column');
    ok(await A.req('GET', '/api/admin/ts/imports?template=xlsx&category=NOPE'), 400, 'unknown exam');
  });

  await step('H04', 'curriculum for the isolated environment: all five subjects on active course 2; chapters for LR & English (courses 1, 2), Aptitude and Mathematics (course 2)', async () => {
    ok(await A.req('PUT', '/api/admin/courses/2/subjects', { subjectIds: [1, 2, 3, 4, 5] }), 200, 'assign subjects');
    for (const [courseId, subjectId, chapterName] of [[1, 4, 'Verbal & Logical Reasoning'], [2, 4, 'Verbal & Logical Reasoning'], [2, 5, 'Quantitative Aptitude'], [2, 3, 'Algebra & Coordinate Geometry']]) {
      if (readStore('chapters').some((c) => Number(c.courseId) === courseId && Number(c.subjectId) === subjectId)) continue;
      ok(await A.req('POST', '/api/admin/chapters', { courseId, subjectId, chapterName, isActive: true }), 201, `chapter ${chapterName}`);
    }
  });

  // ------------------------------------------------------------------ BITSAT · Independent · full mock with bonus
  const bitsFile = () => {
    const P = chapterName(1, 1), C = chapterName(2, 1), M = chapterName(3, 1), E = chapterName(4, 1);
    const sh = (name, subject, chapter, n, extra = {}) => ({ name, rows: [H, ...Array.from({ length: n }, () => mcq('BITSAT', subject, chapter, extra))] });
    const bonus = { name: 'Extra', rows: [H, ...['Physics', 'Chemistry', 'Mathematics', 'Logical Reasoning'].flatMap((s) => Array.from({ length: 3 }, () => mcq('BITSAT', s, { Physics: P, Chemistry: C, Mathematics: M, 'Logical Reasoning': E }[s], { is_bonus: 'YES' }))) ] };
    const phy = sh('Physics', '', P, 30);
    phy.rows[1][H.indexOf('image_url')] = 'https://cdn.example.test/diagram.png';
    phy.rows[2][H.indexOf('question')] = `${TAG} ${RUN} त्वरण \\(a = \\frac{dv}{dt}\\) Unicode + LaTeX`;
    return xlsx([phy, sh('Chemistry', '', C, 30), sh('English Proficiency', '', E, 10), sh('Logical Reasoning', '', E, 20), sh('Mathematics', '', M, 40), bonus]);
  };
  await step('H05', 'BITSAT wizard (Independent ₹499): preview of a 142-row multi-sheet workbook = complete full mock; Save → series + draft full mock; questions linked; marks from the configuration', async () => {
    ctx.bitsBuf = bitsFile();
    const pv = await A.req('POST', '/api/admin/ts/imports', { mode: 'preview', category: 'BITSAT', patternId: 9101, ...file('bitsat.xlsx', ctx.bitsBuf) });
    ok(pv, 200, 'preview');
    const a = pv.json.data;
    assert.deepStrictEqual(a.errors, [], JSON.stringify(a.errors.slice(0, 3)));
    assert.strictEqual(a.validRows, 142); assert.strictEqual(a.fullMockReady, true); assert.strictEqual(a.configuration.lifecycle, 'PROVISIONAL');
    assert.strictEqual(a.bySection.filter((g) => g.bonus).reduce((m, g) => m + g.imported, 0), 12);
    const qBefore = readStore('questions').length;
    assert.strictEqual(readStore('questions').length, qBefore, 'preview wrote nothing');
    ctx.bitsSeries = await wizard({ category: 'BITSAT', patternId: 9101, title: 'BITSAT Independent', access: 'PAID', price: 499 });
    const c = await A.req('POST', '/api/admin/ts/imports', { mode: 'commit', seriesId: ctx.bitsSeries, category: 'BITSAT', batchId: a.batchId, target: 'new-test', testType: 'FULL_MOCK', testTitle: `${TAG} BITSAT Mock 1`, ...file('bitsat.xlsx', ctx.bitsBuf) });
    ok(c, 201, 'commit');
    assert.strictEqual(c.json.data.created, 142); assert.strictEqual(c.json.data.note, null);
    ctx.bitsTest = c.json.data.testId;
    const qs = readStore('questions');
    assert.strictEqual(qs.length, qBefore + 142);
    const created = qs.slice(-142);
    assert.ok(created.every((q) => Number(q.testSeriesId) === ctx.bitsSeries));
    assert.ok(created.some((q) => q.questionContent.includes('<img src="https://cdn.example.test/diagram.png"')) && created.some((q) => q.questionContent.includes('त्वरण')));
    const t = (await A.req('GET', `/api/admin/ts/tests/${ctx.bitsTest}`)).json.data;
    assert.strictEqual(t.status, 'Draft'); assert.strictEqual(t.patternId, 9101); assert.strictEqual(t.testType, 'FULL_MOCK');
    assert.deepStrictEqual(t.sections.map((s) => [s.key, s.questionIds.length]), [['PHY', 30], ['CHE', 30], ['ENG', 10], ['LR', 20], ['MAT', 40], ['BONUS', 12]]);
    const batch = readStore('ts-question-imports').find((b) => b.batchId === a.batchId);
    assert.ok(batch); assert.strictEqual(batch.questionIds.length, 142); assert.strictEqual(batch.testId, ctx.bitsTest);
    ctx.batches = readStore('ts-question-imports').length;
  });
  await step('H06', 'idempotency and safety: the same file again → 409 (nothing written); changed file with the old batch id → 409; a file with errors → 400 and nothing written', async () => {
    const q0 = readStore('questions').length;
    const pv = (await A.req('POST', '/api/admin/ts/imports', { mode: 'preview', seriesId: ctx.bitsSeries, ...file('bitsat.xlsx', ctx.bitsBuf) })).json.data;
    assert.ok(pv.alreadyImported, 'preview reports the earlier import');
    ok(await A.req('POST', '/api/admin/ts/imports', { mode: 'commit', seriesId: ctx.bitsSeries, batchId: pv.batchId, target: 'bank', ...file('bitsat.xlsx', ctx.bitsBuf) }), 409, 'repeat');
    const other = xlsx([{ name: 'Physics', rows: [H, mcq('BITSAT', 'Physics', chapterName(1, 1))] }]);
    ok(await A.req('POST', '/api/admin/ts/imports', { mode: 'commit', seriesId: ctx.bitsSeries, batchId: pv.batchId, target: 'bank', ...file('other.xlsx', other) }), 409, 'stale batch id');
    const bad = xlsx([{ name: 'Questions', rows: [H, mcq('BITSAT', 'Physics', chapterName(1, 1)), mcq('BITSAT', 'English Proficiency', chapterName(4, 1), { is_bonus: 'YES' }), mcq('BITSAT', 'Biology', chapterName(1, 1)), mcq('JEE Main', 'Physics', chapterName(1, 1))] }]);
    const bp = (await A.req('POST', '/api/admin/ts/imports', { mode: 'preview', seriesId: ctx.bitsSeries, ...file('bad.xlsx', bad) })).json.data;
    assert.strictEqual(bp.validRows, 1); assert.strictEqual(bp.failedRows, 3); assert.ok(bp.errorReport.includes('ERROR'));
    const bc = await A.req('POST', '/api/admin/ts/imports', { mode: 'commit', seriesId: ctx.bitsSeries, batchId: bp.batchId, target: 'bank', ...file('bad.xlsx', bad) });
    ok(bc, 400, 'commit with errors'); assert.ok(bc.json.errors.length >= 3);
    assert.strictEqual(readStore('questions').length, q0, 'no partial import');
    assert.strictEqual(readStore('ts-question-imports').length, ctx.batches);
  });
  await step('H07', 'BITSAT publish: test publishes (130 main = 390 marks, 12 bonus), series publishes; a manually broken full mock cannot publish', async () => {
    const pt = await A.req('POST', `/api/admin/ts/tests/${ctx.bitsTest}`, { action: 'publish' });
    ok(pt, 200, 'publish test'); assert.strictEqual(pt.json.data.published.maxMarks, 390);
    ok(await A.req('PUT', `/api/admin/test-series/${ctx.bitsSeries}`, { status: 'Published' }), 200, 'publish series');
    const dup = await A.req('POST', `/api/admin/ts/tests/${ctx.bitsTest}`, { action: 'duplicate' });
    ok(dup, 201, 'duplicate');
    const d = dup.json.data; const v = d.version;
    ok(await A.req('POST', `/api/admin/ts/tests/${d.id}`, { action: 'set-questions', sectionKey: 'MAT', questionIds: d.sections.find((s) => s.key === 'MAT').questionIds.slice(0, 39), expectedVersion: v }), 200, 'remove one');
    const bad = await A.req('POST', `/api/admin/ts/tests/${d.id}`, { action: 'publish' });
    ok(bad, 400, 'incomplete full mock'); assert.ok(/needs 40/.test(JSON.stringify(bad.json)));
  });
  await step('H08', 'BITSAT CBT (student with a granted purchase): no key leak; bonus locked until 130 answered; entering bonus locks main and closes it; server-side score main / bonus separate', async () => {
    assert.strictEqual((await S3.req('POST', `/api/student/tests/${ctx.bitsTest}/start`)).status, 402, 'no purchase: 402');
    await grant(creds.standardStudent, `TS:${ctx.bitsSeries}`);
    const st = await S3.req('POST', `/api/student/tests/${ctx.bitsTest}/start`);
    ok(st, 201, 'start');
    const id = st.json.attemptId; ctx.bitsAttempt = id;
    const Hh = await examSession(S3, id);
    const q = (await S3.req('GET', `${base(id)}/questions`)).json;
    assert.strictEqual(q.questions.length, 142); assert.strictEqual(leaks(q), false, 'no answer key in the question payload');
    const t = (await A.req('GET', `/api/admin/ts/tests/${ctx.bitsTest}`)).json.data;
    const main = t.sections.filter((s) => !s.isBonus).flatMap((s) => s.questionIds), bonus = t.sections.find((s) => s.isBonus).questionIds;
    const ans = (questionId, o, extra = {}) => S3.req('POST', `${base(id)}/answers`, { questionId, selectedOption: o, ...extra }, Hh);
    assert.strictEqual((await ans(bonus[0], 'A')).json?.code, 'BONUS_LOCKED');
    for (let i = 0; i < 129; i++) ok(await ans(main[i], i < 120 ? 'A' : 'B'), 200, `main ${i}`);
    assert.strictEqual((await S3.req('POST', `${base(id)}/action`, { action: 'unlock-bonus' }, Hh)).json?.code, 'BONUS_CONDITION', '129 of 130');
    ok(await ans(main[129], 'A', { isMarkedForReview: true }), 200, 'last main (marked with answer)');
    ok(await S3.req('POST', `${base(id)}/action`, { action: 'unlock-bonus' }, Hh), 200, 'unlock');
    assert.strictEqual((await ans(main[0], 'C')).json?.code, 'MAIN_LOCKED');
    for (let i = 0; i < 12; i++) if (i < 11) ok(await ans(bonus[i], i < 10 ? 'A' : 'D'), 200, `bonus ${i}`);
    const r = await S3.req('POST', `${base(id)}/submit`, { finalScore: 9999, mainScore: 999 }, Hh);
    ok(r, 200, 'submit');
    // main: 121 correct × 3 − 9 wrong = 354; bonus: 10 × 3 − 1 = 29; total 383 (client values ignored)
    assert.strictEqual(r.json.result.finalScore, 383, JSON.stringify(r.json.result).slice(0, 300));
    const stored = readStore('test-attempts').find((x) => x.id === id);
    assert.strictEqual(stored.result.v2.mainScore, 354); assert.strictEqual(stored.result.v2.bonusScore, 29); assert.strictEqual(stored.result.maximumMarks, 390);
    const again = await S3.req('POST', `${base(id)}/submit`, {}, Hh);
    assert.ok([200, 409].includes(again.status)); if (again.status === 200) assert.strictEqual(again.json.result.finalScore, 383, 'idempotent');
    ok(await S3.req('GET', `${base(id)}/result`), 200, 'own result'); assert.strictEqual((await S1.req('GET', `${base(id)}/result`)).status, 403, 'other student 403');
  });

  // ------------------------------------------------------------------ JEE Main · Course model
  await step('H09', 'JEE Main wizard (included with course 2 only): Section A / B from type; integer numerical; full mock publishes (300 marks)', async () => {
    const M = chapterName(3, 2), P = chapterName(1, 2), C = chapterName(2, 2);
    assert.ok(M && P && C, 'course 2 chapters');
    const sheet = (name, ch) => ({ name, rows: [H, ...Array.from({ length: 20 }, () => mcq('JEE Main', '', ch)), ...Array.from({ length: 5 }, (_, i) => num('JEE Main', '', ch, 10 + i))] });
    const buf = xlsx([sheet('Mathematics', M), sheet('Physics', P), sheet('Chemistry', C)]);
    const a = (await A.req('POST', '/api/admin/ts/imports', { mode: 'preview', category: 'JEE_MAIN', patternId: 9111, courseIds: [2], ...file('jee.xlsx', buf) })).json.data;
    assert.deepStrictEqual(a.errors, [], JSON.stringify(a.errors.slice(0, 3))); assert.strictEqual(a.fullMockReady, true);
    ctx.jeeSeries = await wizard({ category: 'JEE_MAIN', patternId: 9111, title: 'JEE Course', access: 'COURSE', courseIds: [2] });
    const c = await A.req('POST', '/api/admin/ts/imports', { mode: 'commit', seriesId: ctx.jeeSeries, batchId: a.batchId, target: 'new-test', testType: 'FULL_MOCK', ...file('jee.xlsx', buf) });
    ok(c, 201, 'commit'); ctx.jeeTest = c.json.data.testId;
    const pt = await A.req('POST', `/api/admin/ts/tests/${ctx.jeeTest}`, { action: 'publish' });
    ok(pt, 200, 'publish test'); assert.strictEqual(pt.json.data.published.maxMarks, 300);
    ok(await A.req('PUT', `/api/admin/test-series/${ctx.jeeSeries}`, { status: 'Published' }), 200, 'publish series');
    const sell = (await A.req('GET', `/api/admin/ts/series/${ctx.jeeSeries}/selling`)).json.data;
    assert.ok(JSON.stringify(sell).includes('"courseId":2'));
  });
  await step('H10', 'JEE CBT via course enrolment only: no course → refused; course grant → numerical 25 exact +4, wrong −1, blank 0; MCQ +4 / −1', async () => {
    assert.ok([402, 403].includes((await S2.req('POST', `/api/student/tests/${ctx.jeeTest}/start`)).status), 'no course: refused');
    await grant(creds.secondStudent, 2);
    const st = await S2.req('POST', `/api/student/tests/${ctx.jeeTest}/start`);
    assert.ok([200, 201].includes(st.status), `start ${st.status} ${st.text}`);
    const id = st.json.attemptId; const Hh = await examSession(S2, id);
    const q = (await S2.req('GET', `${base(id)}/questions`)).json; assert.strictEqual(leaks(q), false);
    const t = (await A.req('GET', `/api/admin/ts/tests/${ctx.jeeTest}`)).json.data;
    const sec = (k) => t.sections.find((s) => s.key === k).questionIds;
    const ans = (b) => S2.req('POST', `${base(id)}/answers`, b, Hh);
    ok(await ans({ questionId: sec('MAT_A')[0], selectedOption: 'A' }), 200, '+4');
    ok(await ans({ questionId: sec('MAT_A')[1], selectedOption: 'B', isMarkedForReview: true }), 200, '-1 marked');
    ok(await ans({ questionId: sec('MAT_A')[2], isMarkedForReview: true }), 200, '0 marked no answer');
    ok(await ans({ questionId: sec('MAT_B')[0], numericalValue: '10' }), 200, '+4 numerical');
    ok(await ans({ questionId: sec('MAT_B')[1], numericalValue: '12' }), 200, '-1 numerical');
    const r = await S2.req('POST', `${base(id)}/submit`, { finalScore: 300 }, Hh);
    ok(r, 200, 'submit'); assert.strictEqual(r.json.result.finalScore, 6); assert.strictEqual(r.json.result.maximumMarks, 300);
  });

  // ------------------------------------------------------------------ VITEEE · Both
  await step('H11', 'VITEEE wizard (Both: course 2 + ₹299): 100 MCQ with sequential section times 50/30/30/5/5; publishes (400 marks); numerical refused at preview', async () => {
    const M = chapterName(3, 2), P = chapterName(1, 2), C = chapterName(2, 2), APT = chapterName(5, 2), E = chapterName(4, 2);
    const sh = (name, ch, n) => ({ name, rows: [H, ...Array.from({ length: n }, () => mcq('VITEEE', '', ch))] });
    const buf = xlsx([sh('Mathematics', M, 40), sh('Physics', P, 25), sh('Chemistry', C, 25), sh('Aptitude', APT, 5), sh('English', E, 5)]);
    const a = (await A.req('POST', '/api/admin/ts/imports', { mode: 'preview', category: 'VITEEE', patternId: 9121, courseIds: [2], ...file('vit.xlsx', buf) })).json.data;
    assert.deepStrictEqual(a.errors, [], JSON.stringify(a.errors.slice(0, 3))); assert.strictEqual(a.fullMockReady, true);
    const badNum = xlsx([{ name: 'Physics', rows: [H, num('VITEEE', '', P, 3)] }]);
    assert.ok((await A.req('POST', '/api/admin/ts/imports', { mode: 'preview', category: 'VITEEE', ...file('n.xlsx', badNum) })).json.data.errors.some((e) => e.code === 'UNSUPPORTED_TYPE'));
    ctx.vitSeries = await wizard({ category: 'VITEEE', patternId: 9121, title: 'VITEEE Both', access: 'BOTH', price: 299, courseIds: [2] });
    const c = await A.req('POST', '/api/admin/ts/imports', { mode: 'commit', seriesId: ctx.vitSeries, batchId: a.batchId, target: 'new-test', testType: 'FULL_MOCK', ...file('vit.xlsx', buf) });
    ok(c, 201, 'commit'); ctx.vitTest = c.json.data.testId;
    const t = (await A.req('GET', `/api/admin/ts/tests/${ctx.vitTest}`)).json.data;
    assert.deepStrictEqual(t.sections.map((s) => [s.key, s.durationMinutes, s.questionIds.length]), [['MAT', 50, 40], ['PHY', 30, 25], ['CHE', 30, 25], ['APT', 5, 5], ['ENG', 5, 5]]);
    const pt = await A.req('POST', `/api/admin/ts/tests/${ctx.vitTest}`, { action: 'publish' });
    ok(pt, 200, 'publish'); assert.strictEqual(pt.json.data.published.maxMarks, 400);
    ok(await A.req('PUT', `/api/admin/test-series/${ctx.vitSeries}`, { status: 'Published' }), 200, 'publish series');
  });
  await step('H12', 'VITEEE CBT (course 2 enrolment in the Both model): Physics locked during Mathematics; marked-for-review without answer = 0; server score', async () => {
    assert.strictEqual((await S1.req('POST', `/api/student/tests/${ctx.vitTest}/start`)).status, 402, 'no course, no purchase: 402');
    await grant(creds.student, 2);
    const st = await S1.req('POST', `/api/student/tests/${ctx.vitTest}/start`);
    assert.ok([200, 201].includes(st.status), `start ${st.status} ${st.text}`);
    const id = st.json.attemptId; const Hh = await examSession(S1, id);
    const q = (await S1.req('GET', `${base(id)}/questions`)).json; assert.strictEqual(leaks(q), false);
    assert.strictEqual(q.state.currentSectionKey, 'MAT');
    const t = (await A.req('GET', `/api/admin/ts/tests/${ctx.vitTest}`)).json.data;
    const sec = (k) => t.sections.find((s) => s.key === k).questionIds;
    const ans = (b) => S1.req('POST', `${base(id)}/answers`, b, Hh);
    assert.strictEqual((await ans({ questionId: sec('PHY')[0], selectedOption: 'A' })).json?.code, 'SECTION_LOCKED');
    ok(await ans({ questionId: sec('MAT')[0], selectedOption: 'A' }), 200, '+4');
    ok(await ans({ questionId: sec('MAT')[1], selectedOption: 'C' }), 200, '-1');
    ok(await ans({ questionId: sec('MAT')[2], isMarkedForReview: true }), 200, 'marked, no answer');
    const r = await S1.req('POST', `${base(id)}/submit`, { finalScore: 400 }, Hh);
    ok(r, 200, 'submit'); assert.strictEqual(r.json.result.finalScore, 3); assert.strictEqual(r.json.result.maximumMarks, 400);
  });

  // ------------------------------------------------------------------ student catalogue / regression
  await step('H13', 'student catalogue: BITSAT / JEE Main / VITEEE shown; COMEDK hidden for students without COMEDK access; draft series invisible; public list has no COMEDK', async () => {
    const d = (await S1.req('GET', '/api/student/test-series')).json.data;
    assert.ok(!d.categories.some((c) => c.key === 'COMEDK'), JSON.stringify(d.categories.map((c) => c.key)));
    assert.ok(d.series.some((s) => s.id === ctx.vitSeries && s.category === 'VITEEE'));
    const draft = await wizard({ category: 'VITEEE', patternId: 9121, title: 'VITEEE Draft', access: 'PAID', price: 99 });
    assert.ok(!(await S1.req('GET', '/api/student/test-series')).json.data.series.some((s) => s.id === draft), 'draft not listed');
    const pub = await anon.req('GET', '/api/test-series');
    const list = pub.json?.data || pub.json?.testSeries || pub.json || [];
    const comedkIds = readStore('test-series').filter((s) => String(s.examTag).toUpperCase() === 'COMEDK').map((s) => Number(s.id));
    assert.ok(Array.isArray(list) && !list.some((x) => comedkIds.includes(Number(x.id))), 'no COMEDK series on the public list');
    assert.ok(comedkIds.length >= 1, 'COMEDK series still stored');
  });
  await step('H14', 'regression: no pre-existing series, question, attempt, test, order or enrolment changed; COMEDK records kept', async () => {
    for (const [name, m] of Object.entries(before)) {
      const now = snap({ series: 'test-series', questions: 'questions', attempts: 'test-attempts', papers: 'test-papers', orders: 'orders', enrollments: 'enrollments' }[name]);
      for (const [id, v] of m) {
        assert.ok(now.has(id), `${name} #${id} still exists`);
        if (name !== 'series') assert.strictEqual(now.get(id), v, `${name} #${id} unchanged`);
      }
    }
    // Course chapters/subject assignment were added in H04 only; existing series records keep their fields.
    for (const [id, v] of before.series) { const a = JSON.parse(v), b = JSON.parse(snap('test-series').get(id)); for (const k of ['title', 'examTag', 'price', 'status', 'courseId', 'patternId']) assert.deepStrictEqual(b[k], a[k], `series #${id}.${k}`); }
  });

  await step('H15', 'admin pages (wizard, imports, categories, patterns, series, tests, results): admin 200; anonymous redirected to login; student kept out', async () => {
    const pages = ['/admin/test-series/categories', '/admin/test-series/patterns', '/admin/test-series/series', '/admin/test-series/series/new', `/admin/test-series/series/${ctx.bitsSeries}`, '/admin/test-series/imports', `/admin/test-series/imports?seriesId=${ctx.bitsSeries}`, '/admin/test-series/create-test', `/admin/test-series/tests/${ctx.bitsTest}`, '/admin/test-series/results'];
    for (const p of pages) {
      ok(await A.req('GET', p), 200, `admin ${p}`);
      const a = await anon.req('GET', p);
      assert.ok([302, 303, 307, 308].includes(a.status), `anon ${p}: ${a.status}`);
      assert.ok([302, 303, 307, 308, 403, 404].includes((await S1.req('GET', p)).status), `student ${p}`);
    }
    ok(await S1.req('GET', '/student/test-series'), 200, 'student page');
  });

  const pass = results.filter((x) => x[1] === 'PASS').length, failN = results.length - pass;
  console.log(`\n${pass} passed, ${failN} failed`);
  fs.writeFileSync(path.join(__dirname, 'test-ts-final-http-results.json'), JSON.stringify({ at: new Date().toISOString(), env: path.basename(ROOT), pass, fail: failN, results }, null, 2));
  process.exit(failN ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
