#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE LMS — PHASE 2.1: INTERNAL SECRET HARDENING TESTS
//
// Exercises the REAL route handlers
//   app/api/internal/cron/publish-scheduled/route.ts
//   app/api/internal/cache/revalidate-outbox/route.ts
// plus lib/internal-secrets.ts and lib/content/revalidation-service.ts (via jiti).
//
// Isolation:
//  - Each scenario runs in its own child process with a clean environment.
//  - Content data lives in a disposable PGlite dir inside a fresh OS temp root
//    (production scenarios use the explicit ALLOW_PGLITE_IN_PRODUCTION opt-in).
//    The runner deletes the root at the end. Repository databases are never opened.
//  - `next/cache` is aliased to a recording stub (revalidatePath needs the Next runtime).
//  - The only network traffic is to a local bridge server on 127.0.0.1.
//  - Secrets are random per run; the runner fails if any appears in child output.
//
// Usage: node scripts/test-internal-secrets-p21.js
// ==============================================================================

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const frontendDir = path.resolve(__dirname, '..', 'frontend');
const CASE = process.env.P21_CASE;

// ------------------------------------------------------------------------------
// Child-side helpers
// ------------------------------------------------------------------------------
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        -> ${err && err.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

// Spy on crypto.timingSafeEqual before any module under test is loaded.
const nodeCrypto = require('crypto');
const realTimingSafeEqual = nodeCrypto.timingSafeEqual;
const tseCalls = [];
nodeCrypto.timingSafeEqual = function (a, b) { tseCalls.push([a.length, b.length]); return realTimingSafeEqual(a, b); };

// Capture console output so tests can assert no secret is logged.
const captured = [];
for (const level of ['log', 'warn', 'error', 'info']) {
  const orig = console[level].bind(console);
  console[level] = (...args) => { captured.push(args.map(String).join(' ')); orig(...args); };
}

function loader() {
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), {
    alias: { '@': frontendDir, 'next/cache': path.join(process.env.P21_ROOT, 'next-cache-stub.cjs') },
    interopDefault: true,
    moduleCache: true,
  });
  return (rel) => jiti.import(path.join(frontendDir, rel));
}

const CRON = process.env.P21_CRON_SECRET;
const REVAL = process.env.P21_REVAL_SECRET;
const DEV_CRON = 'dev-cron-secret-10q';
const DEV_REVAL = 'dev-reval-secret-key-10q';

async function ctx() {
  const load = loader();
  const { NextRequest } = await load('node_modules/next/server.js');
  const cron = await load('app/api/internal/cron/publish-scheduled/route.ts');
  const reval = await load('app/api/internal/cache/revalidate-outbox/route.ts');
  const secrets = await load('lib/internal-secrets.ts');
  const security = await load('lib/content/security.ts');
  const cronReq = (headers = {}, { method = 'POST', query = '' } = {}) =>
    new NextRequest(`http://localhost:3000/api/internal/cron/publish-scheduled${query}`, { method, headers });
  const signedRevalReq = (body, secret, { ts = Date.now().toString(), sig, headers = {} } = {}) => {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    const signature = sig !== undefined ? sig : security.generateHmacSignature(`${ts}:${raw}`, secret);
    const h = { 'content-type': 'application/json', ...headers };
    if (ts !== null) h['x-internal-timestamp'] = ts;
    if (signature !== null) h['x-internal-signature'] = signature;
    return new NextRequest('http://localhost:3000/api/internal/cache/revalidate-outbox', { method: 'POST', headers: h, body: raw });
  };
  return { load, NextRequest, cron, reval, secrets, security, cronReq, signedRevalReq };
}

function dbOpened() {
  const d = path.join(process.env.DATA_STORE_DIR, 'database');
  return fs.existsSync(d) && fs.readdirSync(d).length > 0;
}
async function json(res) { return { status: res.status, body: await res.json() }; }
function noSecretIn(text) {
  for (const s of [CRON, REVAL]) if (s && String(text).includes(s)) return false;
  return true;
}

// ------------------------------------------------------------------------------
// Scenarios
// ------------------------------------------------------------------------------
const scenarios = {
  // Auth rejection paths in production with strong secrets configured (no DB needed).
  async 'prod-auth'() {
    const c = await ctx();
    await test('2 cron: incorrect secret (same length) -> 401, scheduler not executed', async () => {
      const wrong = CRON.slice(0, -1) + (CRON.endsWith('a') ? 'b' : 'a');
      for (const h of [{ authorization: `Bearer ${wrong}` }, { 'x-cron-secret': wrong }]) {
        const r = await json(await c.cron.POST(c.cronReq(h)));
        assert(r.status === 401 && r.body.success === false, `expected 401, got ${r.status}`);
      }
      assert(!dbOpened(), 'scheduler/DB must not run for rejected requests');
    });
    await test('6 cron: missing / malformed authentication -> 401 (POST and GET)', async () => {
      for (const h of [{}, { authorization: 'Bearer' }, { authorization: 'Bearer ' }, { authorization: `Basic ${CRON}` }, { authorization: CRON }, { 'x-cron-secret': '' }]) {
        for (const method of ['POST', 'GET']) {
          const res = method === 'POST' ? await c.cron.POST(c.cronReq(h)) : await c.cron.GET(c.cronReq(h, { method: 'GET' }));
          assert(res.status === 401, `headers ${JSON.stringify(Object.keys(h))} ${method}: expected 401, got ${res.status}`);
        }
      }
      assert(!dbOpened(), 'no DB access for unauthenticated requests');
    });
    await test('7 unequal-length secrets rejected safely (no throw; timingSafeEqual only sees equal lengths)', async () => {
      tseCalls.length = 0;
      for (const v of ['x', CRON + 'x', CRON.slice(0, 10), CRON + CRON]) {
        const r = await c.cron.POST(c.cronReq({ authorization: `Bearer ${v}`, 'x-cron-secret': v }));
        assert(r.status === 401, `length ${v.length}: expected 401`);
      }
      assert(tseCalls.length > 0, 'timingSafeEqual must be invoked');
      assert(tseCalls.every(([a, b]) => a === b), `unequal-length buffers reached timingSafeEqual: ${JSON.stringify(tseCalls)}`);
    });
    await test('8 timing-safe comparison is used for both cron headers', async () => {
      tseCalls.length = 0;
      await c.cron.POST(c.cronReq({ authorization: 'Bearer nope' }));
      const afterBearerOnly = tseCalls.length;
      tseCalls.length = 0;
      await c.cron.POST(c.cronReq({ authorization: 'Bearer nope', 'x-cron-secret': 'nope' }));
      assert(afterBearerOnly >= 1 && tseCalls.length >= 2, `expected timingSafeEqual per header (got ${afterBearerOnly}, ${tseCalls.length})`);
      assert(c.secrets.secretsMatch(CRON, CRON) === true && c.secrets.secretsMatch(CRON + ' ', CRON) === false, 'secretsMatch semantics');
      assert(c.secrets.secretsMatch(null, CRON) === false && c.secrets.secretsMatch('', CRON) === false, 'empty/null never match');
    });
    await test('8b source: no ordinary string equality against secrets; no hardcoded fallbacks in routes/service', async () => {
      const files = ['app/api/internal/cron/publish-scheduled/route.ts', 'app/api/internal/cache/revalidate-outbox/route.ts', 'lib/content/revalidation-service.ts'];
      for (const f of files) {
        const src = fs.readFileSync(path.join(frontendDir, f), 'utf8');
        assert(!/dev-cron-secret-10q|dev-reval-secret-key/.test(src), `${f} still contains a hardcoded fallback`);
        assert(!/={2,3}\s*(cronSecret|secret)\b|\b(cronSecret|secret)\s*={2,3}/.test(src), `${f} compares a secret with ==/===`);
        assert(!/process\.env\.(CRON_SECRET|INTERNAL_REVALIDATION_SECRET)\s*\|\|/.test(src), `${f} has an env || fallback`);
      }
    });
    await test('2r revalidate: missing headers / bad / junk-suffixed / stale / dev-default signatures -> 401; revalidatePath not called', async () => {
      globalThis.__revalidated = [];
      const body = { targetPaths: ['/blog'] };
      const raw = JSON.stringify(body);
      const ts = Date.now().toString();
      const good = c.security.generateHmacSignature(`${ts}:${raw}`, REVAL);
      const cases = [
        c.signedRevalReq(body, REVAL, { ts: null }),
        c.signedRevalReq(body, REVAL, { sig: null }),
        c.signedRevalReq(body, REVAL, { sig: '00'.repeat(32) }),
        c.signedRevalReq(body, REVAL, { ts, sig: good + 'zz' }),                 // previously accepted (hex parser ignores junk)
        c.signedRevalReq(body, REVAL, { ts, sig: good.slice(0, 62) }),
        c.signedRevalReq(body, REVAL, { ts: String(Date.now() - 6 * 60 * 1000) }),
        c.signedRevalReq(body, DEV_REVAL),                                       // old fallback secret
        c.signedRevalReq(body, REVAL + 'x'),
      ];
      for (const [i, req] of cases.entries()) {
        const r = await c.reval.POST(req);
        assert(r.status === 401, `case ${i}: expected 401, got ${r.status}`);
      }
      assert(globalThis.__revalidated.length === 0, 'no path may be revalidated for unauthenticated requests');
    });
    await test('1r/10 revalidate: valid signature -> 200, paths revalidated; request/response contract unchanged', async () => {
      globalThis.__revalidated = [];
      const r = await json(await c.reval.POST(c.signedRevalReq({ targetPaths: ['/blog', '/blog/a-post', 'not-a-path', 5] }, REVAL)));
      assert(r.status === 200 && r.body.success === true, `expected 200, got ${r.status} ${JSON.stringify(r.body)}`);
      assert(JSON.stringify(r.body.revalidatedPaths) === JSON.stringify(['/blog', '/blog/a-post']), `paths: ${JSON.stringify(r.body.revalidatedPaths)}`);
      assert(JSON.stringify(globalThis.__revalidated) === JSON.stringify(['/blog', '/blog/a-post']), 'revalidatePath calls mismatch');
      const bad = await c.reval.POST(c.signedRevalReq({ targetPaths: [] }, REVAL));
      assert(bad.status === 400, `empty targetPaths: expected 400, got ${bad.status}`);
      const badJson = await c.reval.POST(c.signedRevalReq('{not json', REVAL));
      assert(badJson.status === 400, `invalid JSON with valid signature: expected 400, got ${badJson.status}`);
      const upper = Date.now().toString();
      const rawU = JSON.stringify({ targetPaths: ['/x'] });
      const sigU = c.security.generateHmacSignature(`${upper}:${rawU}`, REVAL).toUpperCase();
      assert((await c.reval.POST(c.signedRevalReq(rawU, REVAL, { ts: upper, sig: sigU }))).status === 200, 'uppercase hex signature remains accepted');
    });
    await test('12 no secret value in any response body or log line', async () => {
      const res = await c.cron.POST(c.cronReq({ authorization: 'Bearer wrong' }));
      assert(noSecretIn(await res.text()), 'cron response leaked a secret');
      assert(captured.every(noSecretIn), 'a log line contained a secret');
    });
  },

  // 3/4/5. Production misconfiguration: missing / blank / weak / dev-default secrets.
  async 'prod-misconfig'() {
    const c = await ctx();
    const variants = [
      ['3 missing', undefined],
      ['4 blank', ''],
      ['4 whitespace', '                                        '],
      ['5 short', 'short-secret'],
      ['5 31 chars', 'a'.repeat(31)],
      ['5 dev cron default', DEV_CRON],
      ['5 dev reval default', DEV_REVAL],
    ];
    for (const [label, value] of variants) {
      await test(`${label}: both endpoints fail closed with a safe 500 (even with the old dev secret presented)`, async () => {
        if (value === undefined) { delete process.env.CRON_SECRET; delete process.env.INTERNAL_REVALIDATION_SECRET; }
        else { process.env.CRON_SECRET = value; process.env.INTERNAL_REVALIDATION_SECRET = value; }
        globalThis.__revalidated = [];
        const presented = value || DEV_CRON;
        for (const h of [{ authorization: `Bearer ${presented}` }, { 'x-cron-secret': presented }, { authorization: `Bearer ${DEV_CRON}` }]) {
          const r = await json(await c.cron.POST(c.cronReq(h)));
          assert(r.status === 500 && r.body.success === false && /misconfiguration/i.test(r.body.error), `cron: expected safe 500, got ${r.status} ${JSON.stringify(r.body)}`);
          if (value) assert(!JSON.stringify(r.body).includes(value), 'response must not echo the configured value');
        }
        const rv = await json(await c.reval.POST(c.signedRevalReq({ targetPaths: ['/blog'] }, value || DEV_REVAL)));
        assert(rv.status === 500 && /misconfiguration/i.test(rv.body.error), `revalidate: expected safe 500, got ${rv.status}`);
        assert(globalThis.__revalidated.length === 0, 'nothing may be revalidated');
        assert(!dbOpened(), 'scheduler/DB must not run');
      });
    }
    await test('3s signer: processOutbox throws before claiming events (no DB opened)', async () => {
      delete process.env.INTERNAL_REVALIDATION_SECRET;
      const { RevalidationService } = await c.load('lib/content/revalidation-service.ts');
      let err = null;
      try { await RevalidationService.processOutbox('p21-worker'); } catch (e) { err = e; }
      assert(err && err.name === 'InternalSecretConfigurationError', `expected config error, got ${err && err.name}`);
      assert(!dbOpened(), 'outbox must not be claimed');
    });
    await test('5b boundary: exactly 32-char secret is accepted as configuration (wrong token -> 401, not 500)', async () => {
      process.env.CRON_SECRET = 'b'.repeat(32);
      const r = await c.cron.POST(c.cronReq({ authorization: 'Bearer wrong' }));
      assert(r.status === 401, `expected 401, got ${r.status}`);
    });
    await test('12 config errors logged without secret values; each message logged once', async () => {
      const cfg = captured.filter((l) => l.includes('FAIL-CLOSED INTERNAL SECRET GUARD'));
      assert(cfg.length > 0, 'config error should be logged');
      assert(new Set(cfg).size === cfg.length, 'each distinct config message logged once');
      for (const v of ['short-secret', 'a'.repeat(31), DEV_CRON, DEV_REVAL]) assert(cfg.every((l) => !l.includes(v)), 'log leaked configured value');
    });
  },

  // 1/9/10. Full authorised chain in production mode on disposable data.
  async 'prod-e2e'() {
    const c = await ctx();
    const { getContentDb, closeContentDb } = await c.load('lib/content/db.ts');
    const db = await getContentDb();
    const seed = async (slug) => {
      const r = await db.query(
        `INSERT INTO content.blogs (title, slug, excerpt, content, author, category, status, scheduled_publish_at)
         VALUES ($1, $2, 'P2.1 disposable excerpt', 'P2.1 disposable content body', 'P21 Test', 'Testing', 'Scheduled', NOW() - INTERVAL '1 minute')
         RETURNING id;`,
        [`P21 ${slug}`, slug]
      );
      return r.rows[0].id;
    };

    // Local bridge: forwards processOutbox's signed HTTP call into the real route handler.
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const nreq = new c.NextRequest(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      const out = await c.reval.POST(nreq);
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(await out.text());
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    process.env.NEXT_PUBLIC_APP_URL = `http://127.0.0.1:${server.address().port}`;

    try {
      await test('1/9 cron: correct Bearer secret -> 200; due scheduled article is published', async () => {
        const id = await seed(`p21-bearer-${Date.now()}`);
        const r = await json(await c.cron.POST(c.cronReq({ authorization: `Bearer ${CRON}` })));
        assert(r.status === 200 && r.body.success === true, `expected 200, got ${r.status} ${JSON.stringify(r.body)}`);
        assert(r.body.outbox === null, 'outbox must not run without ?revalidate=true (unchanged)');
        const s = await db.query('SELECT status FROM content.blogs WHERE id = $1;', [id]);
        assert(s.rows[0].status === 'Published', `article status ${s.rows[0].status}`);
        const ev = await db.query('SELECT COUNT(*)::int AS n FROM content.revalidation_events WHERE blog_id = $1;', [id]);
        assert(ev.rows[0].n >= 1, 'publishing must enqueue a revalidation event');
      });
      await test('1/9/10 cron: correct x-cron-secret via GET + ?revalidate=true -> outbox signed, verified by the real route, delivered', async () => {
        globalThis.__revalidated = [];
        const id = await seed(`p21-chain-${Date.now()}`);
        const r = await json(await c.cron.GET(c.cronReq({ 'x-cron-secret': CRON }, { method: 'GET', query: '?revalidate=true' })));
        assert(r.status === 200 && r.body.success === true, `expected 200, got ${r.status} ${JSON.stringify(r.body)}`);
        assert(r.body.outbox && r.body.outbox.delivered >= 1 && r.body.outbox.failed === 0, `outbox: ${JSON.stringify(r.body.outbox)}`);
        assert(globalThis.__revalidated.length >= 1 && globalThis.__revalidated.every((p) => p.startsWith('/')), `revalidated: ${JSON.stringify(globalThis.__revalidated)}`);
        const st = await db.query(`SELECT status FROM content.revalidation_events WHERE blog_id = $1;`, [id]);
        assert(st.rows.length >= 1 && st.rows.every((x) => x.status === 'DELIVERED'), `event statuses: ${JSON.stringify(st.rows)}`);
      });
      await test('10 signer/verifier mismatch is rejected and the event is marked failed (not delivered)', async () => {
        globalThis.__revalidated = [];
        await seed(`p21-mismatch-${Date.now()}`);
        await c.cron.POST(c.cronReq({ authorization: `Bearer ${CRON}` }));
        const { RevalidationService } = await c.load('lib/content/revalidation-service.ts');
        const out = await RevalidationService.processOutbox('p21-mismatch', 10, undefined, 'x'.repeat(48));
        assert(out.processed >= 1 && out.delivered === 0 && out.failed === out.processed, `outbox: ${JSON.stringify(out)}`);
        assert(globalThis.__revalidated.length === 0, 'nothing may be revalidated with a wrong signature');
        const st = await db.query(`SELECT status FROM content.revalidation_events WHERE status IN ('RETRYABLE_FAILED','DEAD_LETTER');`);
        assert(st.rows.length >= 1, 'rejected deliveries must be recorded as failed (existing retry behaviour)');
      });
      await test('12 no secret value in logs during the authorised chain', async () => {
        assert(captured.every(noSecretIn), 'a log line contained a secret');
      });
    } finally {
      await new Promise((r) => server.close(r));
      await closeContentDb();
    }
  },

  // 11. Development without configured secrets keeps working with the dev defaults.
  async 'dev-defaults'() {
    const c = await ctx();
    const { closeContentDb } = await c.load('lib/content/db.ts');
    await test('11 development: dev cron default accepted (200), wrong secret 401', async () => {
      const ok = await json(await c.cron.POST(c.cronReq({ authorization: `Bearer ${DEV_CRON}` })));
      assert(ok.status === 200 && ok.body.success === true, `expected 200, got ${ok.status} ${JSON.stringify(ok.body)}`);
      assert((await c.cron.POST(c.cronReq({ authorization: 'Bearer wrong' }))).status === 401, 'wrong secret must be 401');
    });
    await test('11 development: revalidation signed with the dev default -> 200', async () => {
      globalThis.__revalidated = [];
      const r = await c.reval.POST(c.signedRevalReq({ targetPaths: ['/blog'] }, DEV_REVAL));
      assert(r.status === 200 && globalThis.__revalidated[0] === '/blog', `expected 200, got ${r.status}`);
    });
    await test('11 no production leakage: same process switched to NODE_ENV=production refuses the dev defaults', async () => {
      process.env.NODE_ENV = 'production';
      const r = await c.cron.POST(c.cronReq({ authorization: `Bearer ${DEV_CRON}` }));
      assert(r.status === 500, `expected 500 in production, got ${r.status}`);
      const rv = await c.reval.POST(c.signedRevalReq({ targetPaths: ['/blog'] }, DEV_REVAL));
      assert(rv.status === 500, `expected 500 in production, got ${rv.status}`);
      process.env.NODE_ENV = 'development';
    });
    await test('11 development: a configured secret is honoured (dev default then rejected)', async () => {
      process.env.CRON_SECRET = 'dev-configured-secret';
      assert((await c.cron.POST(c.cronReq({ authorization: `Bearer ${DEV_CRON}` }))).status === 401, 'dev default must not override a configured secret');
      delete process.env.CRON_SECRET;
    });
    await closeContentDb();
  },
};

// ------------------------------------------------------------------------------
// Runner
// ------------------------------------------------------------------------------
const plan = [
  { name: 'prod-auth', env: { NODE_ENV: 'production', SECRETS: 1 } },
  { name: 'prod-misconfig', env: { NODE_ENV: 'production' } },
  { name: 'prod-e2e', env: { NODE_ENV: 'production', SECRETS: 1, ALLOW_PGLITE_IN_PRODUCTION: 'true' } },
  { name: 'dev-defaults', env: { NODE_ENV: 'development' } },
];

function runRunner() {
  const root = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), '10q-p21-secrets-'));
  fs.writeFileSync(path.join(root, 'next-cache-stub.cjs'),
    `globalThis.__revalidated = globalThis.__revalidated || [];\n` +
    `module.exports = { revalidatePath(p) { globalThis.__revalidated.push(p); }, revalidateTag() {} };\n`);
  const cronSecret = 'p21-cron-' + crypto.randomBytes(24).toString('hex');
  const revalSecret = 'p21-reval-' + crypto.randomBytes(24).toString('hex');

  console.log('10Q Phase 2.1 — Internal Secret Hardening Tests');
  console.log(`Disposable root: ${root}\n`);
  let totalPass = 0, totalFail = 0;
  for (const sc of plan) {
    const caseDir = path.join(root, sc.name);
    fs.mkdirSync(caseDir, { recursive: true });
    // Phase 3.1E: production requires an EXISTING persistent store (it is never created implicitly).
    fs.mkdirSync(path.join(caseDir, 'data_store'), { recursive: true });
    const env = { ...process.env };
    for (const k of ['DATABASE_URL', 'DATA_STORE_DIR', 'CONTENT_DATA_STORE_DIR', 'TEST_DATABASE_MODE', 'ALLOW_PGLITE_IN_PRODUCTION', 'CRON_SECRET', 'INTERNAL_REVALIDATION_SECRET', 'NEXT_PUBLIC_APP_URL']) delete env[k];
    Object.assign(env, { NODE_ENV: sc.env.NODE_ENV, P21_CASE: sc.name, P21_ROOT: root, DATA_STORE_DIR: path.join(caseDir, 'data_store') });
    if (sc.env.ALLOW_PGLITE_IN_PRODUCTION) env.ALLOW_PGLITE_IN_PRODUCTION = 'true';
    if (sc.env.SECRETS) { env.CRON_SECRET = cronSecret; env.INTERNAL_REVALIDATION_SECRET = revalSecret; }
    env.P21_CRON_SECRET = cronSecret;
    env.P21_REVAL_SECRET = revalSecret;

    console.log(`[${sc.name}] NODE_ENV=${env.NODE_ENV}${sc.env.SECRETS ? ' (strong secrets configured)' : ' (secrets not configured)'}`);
    const child = spawnSync(process.execPath, [__filename], { cwd: frontendDir, env, encoding: 'utf8', timeout: 300000 });
    const out = `${child.stdout || ''}${child.stderr || ''}`;
    const lines = out.split(/\r?\n/).filter((l) => /^\s+(PASS|FAIL)\s/.test(l) || /^\s+->/.test(l));
    lines.forEach((l) => console.log(l));
    const p = lines.filter((l) => /^\s+PASS\s/.test(l)).length;
    const f = lines.filter((l) => /^\s+FAIL\s/.test(l)).length;
    totalPass += p; totalFail += f;
    if (child.status !== 0 && f === 0) {
      totalFail++;
      console.log(`  FAIL  child exited ${child.status} without a reported failure:\n${out.split(/\r?\n/).filter((l) => !/^\s+at /.test(l)).slice(-15).join('\n')}`);
    }
    if (out.includes(cronSecret) || out.includes(revalSecret)) {
      totalFail++;
      console.log('  FAIL  12 child output (stdout/stderr) contained a secret value');
    }
  }
  let removed = false;
  try { fs.rmSync(root, { recursive: true, force: true }); removed = !fs.existsSync(root); } catch (e) { console.log(`[cleanup] ${e.message}`); }
  console.log(`\nResult: ${totalPass} passed, ${totalFail} failed`);
  console.log(`Disposable root removed: ${removed}`);
  process.exit(totalFail === 0 && removed ? 0 : 1);
}

if (CASE) {
  const root = process.env.P21_ROOT && path.resolve(process.env.P21_ROOT);
  if (!root || !root.startsWith(path.resolve(os.tmpdir())) || !path.resolve(process.env.DATA_STORE_DIR || '').startsWith(root)) {
    console.error('[P21 TEST GUARD] DATA_STORE_DIR must be inside the disposable temp root.');
    process.exit(2);
  }
  const fn = scenarios[CASE];
  if (!fn) { console.error(`unknown case ${CASE}`); process.exit(2); }
  fn().then(() => process.exit(failed === 0 ? 0 : 1)).catch((e) => { console.error('FATAL', e && e.stack); process.exit(1); });
} else {
  runRunner();
}
