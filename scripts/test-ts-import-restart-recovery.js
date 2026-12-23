#!/usr/bin/env node
/* Server-restart recovery test for the Test Series Excel import (isolated environment only).
 *
 *   1. With the isolated server STOPPED:
 *        ISOLATED_ENV_ROOT=<env> node scripts/test-ts-import-restart-recovery.js crash
 *      An import is started in a separate node process against the environment's data and the process is
 *      killed abruptly (process.exit, no cleanup) after the questions were written and linked to the series:
 *      the journal holds a PENDING record and the stores hold partial data.
 *   2. Start the isolated server (scripts/start-isolated-server.js), then:
 *        ISOLATED_ENV_ROOT=<env> ISOLATED_PORT=<port> node scripts/test-ts-import-restart-recovery.js verify
 *      The server's start-up recovery must have rolled the import back: every store as before the crash, the
 *      journal record ROLLED_BACK with a reason starting "recovery at server start", and the import history shows it.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const assert = require('assert');
const { spawnSync } = require('child_process');

const phase = process.argv[2];
if (phase === 'child') return runChild();
const ROOT = process.env.ISOLATED_ENV_ROOT && fs.realpathSync.native(path.resolve(process.env.ISOLATED_ENV_ROOT));
if (!ROOT || !fs.existsSync(path.join(ROOT, 'ISOLATED_HTTP_SUITE_ENV.json'))) { console.error('ISOLATED_ENV_ROOT must point at an isolated suite environment.'); process.exit(2); }
const DATA = path.join(ROOT, 'data');
const SNAP = path.join(ROOT, 'restart-recovery-snapshot.json');
const storeFile = (name) => [path.join(DATA, 'data', `${name}.json`), path.join(DATA, `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const f = storeFile(name); return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; };
const STORES = ['questions', 'chapters', 'topics', 'test-papers'];
const snap = () => ({ ...Object.fromEntries(STORES.map((n) => [n, readStore(n)])), series: readStore('test-series').map((s) => [s.id, s.questionIds]) });
const portOpen = (port) => new Promise((res) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });

function runChild() {
  // Runs inside the spawned process: env DATA_STORE_DIR is the isolated data directory.
  require('./lib/ts-require');
  const COM = require('../frontend/lib/testseries/import-commit.ts');
  const IMP = require('../frontend/lib/testseries/question-import.ts');
  const a = JSON.parse(process.env.RESTART_ARGS);
  const buf = Buffer.from(a.csv, 'base64');
  const an = IMP.analyse(IMP.readUploadSheets('restart.csv', buf), COM.seriesContext(a.seriesId).ctx);
  if (an.errors.length) { console.error('analysis errors', JSON.stringify(an.errors.slice(0, 3))); process.exit(3); }
  COM.commitImport({ seriesId: a.seriesId, batchId: an.batchId, fileName: 'restart.csv', buf, target: 'bank', canCreateLibrary: true }, 'restart-tester', { crashAt: 'after-questions' })
    .then((r) => { console.error('NO CRASH', JSON.stringify(r).slice(0, 300)); process.exit(4); });
}

(async () => {
  const port = Number(process.env.ISOLATED_PORT || 0);
  if (phase === 'crash') {
    if (port) assert.ok(!(await portOpen(port)), `the server on ${port} must be stopped for the crash phase`);
    const series = readStore('test-series').filter((s) => /\[TS-XLIB-SUITE\] BITSAT A/.test(s.title) && s.status === 'Draft').pop();
    assert.ok(series, 'run test-ts-excel-library-http.js first (needs its BITSAT A draft series)');
    const IMP = (require('./lib/ts-require'), require('../frontend/lib/testseries/question-import.ts'));
    const H = [...IMP.BASE_COLUMNS, 'is_bonus'];
    const t = `[TS-XLIB-SUITE] restart ${Date.now()}`;
    const rows = [{ exam: 'BITSAT', subject: 'Physics', chapter: `${t} chapter`, topic: 'Restart topic', question: `${t} q1`, question_type: 'MCQ', option_a: 'a1', option_b: 'b1', option_c: 'c1', option_d: 'd1', correct_answer: 'A' },
      { exam: 'BITSAT', subject: 'Physics', chapter: '', question: `${t} q2`, question_type: 'MCQ', option_a: 'a2', option_b: 'b2', option_c: 'c2', option_d: 'd2', correct_answer: 'B' }];
    const csv = Buffer.from([H, ...rows.map((o) => H.map((h) => o[h] ?? ''))].map((r) => r.join(',')).join('\r\n') + '\r\n', 'utf8');
    const before = snap();
    const j0 = readStore('ts-question-imports').length;
    const out = spawnSync(process.execPath, [__filename, 'child'], { env: { ...process.env, DATA_STORE_DIR: DATA, NODE_ENV: 'test', RESTART_ARGS: JSON.stringify({ seriesId: series.id, csv: csv.toString('base64') }) }, encoding: 'utf8', timeout: 120000 });
    assert.strictEqual(out.status, 137, `child must be killed: status ${out.status}\n${out.stdout}\n${out.stderr}`);
    const j = readStore('ts-question-imports');
    assert.strictEqual(j.length, j0 + 1);
    const rec = j[j.length - 1];
    assert.strictEqual(rec.status, 'PENDING');
    const partial = readStore('questions').filter((q) => q.importId === rec.importId);
    assert.strictEqual(partial.length, 2, 'partial questions written');
    assert.ok(readStore('chapters').some((c) => c.importId === rec.importId), 'partial chapter written');
    assert.ok(partial.every((q) => readStore('test-series').find((s) => s.id === series.id).questionIds.includes(q.id)), 'partial questions linked to the series');
    fs.writeFileSync(SNAP, JSON.stringify({ importId: rec.importId, seriesId: series.id, before }));
    console.log(`CRASHED import ${rec.importId} (series ${series.id}): PENDING journal record, ${partial.length} questions, 1 chapter, 1 topic left behind. Now start the server and run "verify".`);
    return;
  }
  if (phase === 'verify') {
    assert.ok(port && await portOpen(port), 'ISOLATED_PORT server must be running');
    const s = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
    let rec;
    for (let i = 0; i < 60; i++) { rec = readStore('ts-question-imports').find((b) => b.importId === s.importId); if (rec.status !== 'PENDING') break; await new Promise((r) => setTimeout(r, 1000)); }
    assert.strictEqual(rec.status, 'ROLLED_BACK', `journal status ${rec.status}`);
    assert.match(rec.rollbackReason, /^recovery at server start/);
    assert.ok(!(rec.rollbackErrors || []).length, JSON.stringify(rec.rollbackErrors));
    const now = snap();
    const strip = (ps) => ps.map(({ updatedAt, updatedBy, version, ...p }) => p);
    for (const n of STORES) assert.deepStrictEqual(n === 'test-papers' ? strip(now[n]) : now[n], n === 'test-papers' ? strip(s.before[n]) : s.before[n], `${n} restored`);
    assert.deepStrictEqual(now.series, s.before.series, 'series question lists restored');
    // and the admin history shows it (super admin of the isolated environment)
    const creds = JSON.parse(fs.readFileSync(path.join(ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), 'utf8')).accounts.admin;
    const BASE = `http://localhost:${port}`;
    const jar = new Map();
    const req = async (m, u, body, h = {}) => {
      const r = await fetch(BASE + u, { method: m, headers: { Origin: BASE, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/json' } : {}), ...h }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
      for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); }
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    assert.strictEqual((await req('POST', '/api/auth/login', { email: creds.email, password: creds.password })).status, 200);
    const h = await req('GET', `/api/admin/ts/imports?seriesId=${s.seriesId}`);
    assert.strictEqual(h.status, 200);
    assert.ok(h.json.data.some((b) => b.importId === s.importId && b.status === 'ROLLED_BACK'), 'history shows the rolled-back import');
    console.log(`PASS restart recovery: import ${s.importId} rolled back at server start; questions, chapters, topics, tests and series lists as before the crash; history shows ROLLED_BACK.`);
    return;
  }
  console.error('usage: crash | verify'); process.exit(2);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
