#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Academic libraries, placements, 4-level resources, ordering, drafts: HTTP suite.
//
//   1. ISOLATED_ENV_ROOT=<env> node scripts/test-academic-libraries.js --seed   (server NOT running)
//   2. ISOLATED_ENV_ROOT=<env> ISOLATED_PORT=<port> node scripts/test-academic-libraries.js
//
// Runs ONLY against a registered isolated environment (marker file, outside the repository) with
// its synthetic accounts. Records it creates are labelled "[ACAD-SUITE]".
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
const ROOT = process.env.ISOLATED_ENV_ROOT && fs.realpathSync.native(path.resolve(process.env.ISOLATED_ENV_ROOT));
const PORT = Number(process.env.ISOLATED_PORT || 3005);
if (!ROOT) { console.error('[GUARD] ISOLATED_ENV_ROOT is required'); process.exit(2); }
const rel = path.relative(REPO, ROOT);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error('[GUARD] environment must be outside the repository'); process.exit(2); }
const marker = JSON.parse(fs.readFileSync(path.join(ROOT, 'ISOLATED_HTTP_SUITE_ENV.json'), 'utf8'));
if (marker.purpose !== 'isolated-http-suites') { console.error('[GUARD] not a registered isolated environment'); process.exit(2); }
const creds = JSON.parse(fs.readFileSync(path.join(ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), 'utf8')).accounts;
const BASE = `http://localhost:${PORT}`;
const DATA = path.join(ROOT, 'data');
const TAG = '[ACAD-SUITE]';
const storeFile = (name) => [path.join(DATA, 'data', `${name}.json`), path.join(DATA, `${name}.json`)].find((p) => fs.existsSync(p)) || path.join(DATA, 'data', `${name}.json`);
const readStore = (name) => { const f = storeFile(name); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; };
const writeStore = (name, rows) => fs.writeFileSync(storeFile(name), JSON.stringify(rows, null, 2));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const hashStore = (name) => (fs.existsSync(storeFile(name)) ? sha(fs.readFileSync(storeFile(name))) : 'missing');
const VIDEO_IDS = Array.from({ length: 12 }, (_, i) => 1001 + i);

// ------------------------------------------------------------------ seed (server must be stopped)
if (process.argv.includes('--seed')) {
  const courses = readStore('courses');
  if (courses.some((c) => c.id === 3)) { console.log('seed: already present'); process.exit(0); }
  const base = courses.find((c) => c.id === 2);
  const now = new Date().toISOString();
  courses.push({ ...base, id: 3, title: `${TAG} Course 3`, slug: 'acad-suite-course-3', isActive: true, subjectIds: [1, 2], createdAt: now, updatedAt: now });
  writeStore('courses', courses);
  const cs = readStore('course-subjects');
  let csId = Math.max(0, ...cs.map((r) => r.id));
  cs.push({ id: ++csId, courseId: 3, subjectId: 1, displayOrder: 1, createdAt: now, updatedAt: now });
  cs.push({ id: ++csId, courseId: 3, subjectId: 2, displayOrder: 2, createdAt: now, updatedAt: now });
  writeStore('course-subjects', cs);
  const videos = readStore('videos');
  const v4 = videos.find((v) => v.id === 4);
  for (const [i, id] of VIDEO_IDS.entries()) {
    videos.push({ ...v4, id, title: `${TAG} Video ${String(i + 1).padStart(2, '0')}`, providerVideoId: String(900000000 + id), vimeoVideoId: String(900000000 + id),
      courseId: undefined, subjectId: undefined, chapterId: undefined, topicId: undefined, displayOrder: i + 1, status: 'Published', createdAt: now, updatedAt: now });
  }
  writeStore('videos', videos);
  console.log('seed: course 3 (subjects 1, 2); library videos 1001-1012');
  process.exit(0);
}

class Session {
  constructor(name) { this.name = name; this.jar = new Map(); this.csrf = null; }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } }
  async req(method, url, body) {
    const h = { Origin: BASE, cookie: this.cookie() };
    let payload;
    if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    const res = await fetch(BASE + url, { method, headers: h, body: payload, redirect: 'manual' });
    this.absorb(res);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text: text.slice(0, 700) };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status} ${r.text}`);
    this.csrf = (await this.req('GET', '/api/auth/csrf')).json.csrfToken;
  }
}

const results = [];
async function step(id, title, fn) {
  try { await fn(); results.push([id, 'PASS']); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL']); console.log(`FAIL ${id} ${title}\n     ${String(e.stack || e.message).split('\n').slice(0, 5).join('\n     ')}`); }
}
const key = (p) => `${p}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])).toString();

module.exports = { Session, step, results, readStore, hashStore, storeFile, creds, BASE, TAG, key, q, VIDEO_IDS };
// Test cases live in test-academic-libraries.cases.js (kept separate for size).
if (require.main === module) require('./test-academic-libraries.cases.js');
