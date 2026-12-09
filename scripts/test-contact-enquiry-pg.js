#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — CONTACT ENQUIRIES ON REAL POSTGRESQL (disposable instance)
// Verifies the content DB layer + content.contact_enquiries on a REAL, EMPTY
// PostgreSQL database (the production path), which PGlite-based tests cannot cover.
//
//   CONTACT_PG_ADMIN_URL=postgresql://<user>:<pw>@127.0.0.1:<port>/postgres \
//     node scripts/test-contact-enquiry-pg.js
//
// Safety: host must be 127.0.0.1/localhost; only databases named contactpg_* are
// created/dropped; rate-limit SQLite and data dirs live in a deleted temp root.
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync, spawn } = require('child_process');
const frontendDir = path.resolve(__dirname, '..', 'frontend');
const pg = require(require.resolve('pg', { paths: [frontendDir] }));

const CASE = process.env.CONTACT_PG_CASE;

async function child() {
  // jiti on Windows: one module instance per file (see test-payu-security-p22.js).
  const Module = require('module');
  const slots = new Map();
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(e.name)) continue;
      for (const k of [p, p.split(path.sep).join('/')]) Object.defineProperty(Module._cache, k, { configurable: true, enumerable: true, get() { return slots.get(p); }, set(v) { slots.set(p, v); } });
    }
  })(path.join(frontendDir, 'lib'));
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
  const load = (rel) => jiti.import(path.join(frontendDir, rel));
  const { NextRequest } = await load('node_modules/next/server.js');
  const contact = await load('app/api/contact/route.ts');
  const { closeContentDb } = await load('lib/content/db.ts');
  const res = await contact.POST(new NextRequest('http://localhost:3000/api/contact', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', 'x-real-ip': `192.0.2.${Math.floor(Math.random() * 200) + 1}` },
    body: JSON.stringify({ name: 'PG Test', email: `pg${Date.now()}${Math.random().toString(36).slice(2, 6)}@example.com`, message: 'Testing enquiry storage on real PostgreSQL.', consent: true, website: '', elapsedMs: 5000 }),
  }));
  const body = await res.json().catch(() => ({}));
  console.log(`CHILD_RESULT ${JSON.stringify({ status: res.status, success: body.success === true, reference: body.reference || null, error: body.error || null })}`);
  try { await closeContentDb(); } catch {}
  process.exit(0);
}

async function runner() {
  const ADMIN = process.env.CONTACT_PG_ADMIN_URL || '';
  let u; try { u = new URL(ADMIN); } catch { console.error('[GUARD] CONTACT_PG_ADMIN_URL invalid'); process.exit(2); }
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) { console.error('[GUARD] host must be local'); process.exit(2); }
  const dbUrl = (n) => { const x = new URL(ADMIN); x.pathname = `/${n}`; return x.toString(); };
  const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
  console.log(`Contact enquiries on real PostgreSQL ${(await admin.query('SHOW server_version')).rows[0].server_version}`);
  const root = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), '10q-contact-pg-'));
  const created = [];
  let pass = 0, fail = 0;
  const ok = (c, m) => { if (c) { pass++; console.log(`  PASS  ${m}`); } else { fail++; console.log(`  FAIL  ${m}`); } };
  const envFor = (db, extra = {}) => {
    const e = { ...process.env };
    for (const k of Object.keys(e)) if (/^(DATABASE_URL|DATA_STORE_DIR|CONTENT_DATA_STORE_DIR|TEST_|ALLOW_PGLITE|CONTACT_PG_ADMIN_URL)/.test(k)) delete e[k];
    const sub = fs.mkdtempSync(path.join(root, 'w-'));
    return { ...e, CONTACT_PG_CASE: 'child', NODE_ENV: 'test', ...(db ? { DATABASE_URL: dbUrl(db) } : {}), DATA_STORE_DIR: path.join(sub, 'ds'), TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: sub, TEST_SQLITE_PATH: path.join(sub, 'auth.db'), ...extra };
  };
  const runChild = (env) => {
    const r = spawnSync(process.execPath, [__filename], { cwd: frontendDir, env, encoding: 'utf8', timeout: 180000 });
    const m = (r.stdout || '').match(/CHILD_RESULT (.*)/);
    return m ? JSON.parse(m[1]) : { status: -1, error: (r.stdout + r.stderr).split('\n').filter((l) => !/^\s+at /.test(l)).slice(-4).join(' | ') };
  };
  try {
    await admin.query('DROP DATABASE IF EXISTS contactpg_fresh WITH (FORCE)'); await admin.query('CREATE DATABASE contactpg_fresh'); created.push('contactpg_fresh');
    const r1 = runChild(envFor('contactpg_fresh'));
    ok(r1.status === 201 && r1.success && /^ENQ-/.test(r1.reference || ''), `EMPTY database: first enquiry initialises the content schema and is saved (status ${r1.status}${r1.error ? ', ' + r1.error : ''})`);
    const c = new pg.Client({ connectionString: dbUrl('contactpg_fresh') }); await c.connect();
    const t = (await c.query(`SELECT to_regclass('content.contact_enquiries')::text t, to_regclass('content.blogs')::text b, to_regclass('content.blog_preview_tokens')::text p`)).rows[0];
    ok(Boolean(t.t && t.b && t.p), 'content schema (blogs, preview tokens) and contact_enquiries table exist');
    const r2 = runChild(envFor('contactpg_fresh'));
    ok(r2.status === 201 && r2.success, 'second process on the initialised database: idempotent, saved');
    const cnt = Number((await c.query('SELECT COUNT(*)::int n FROM content.contact_enquiries')).rows[0].n);
    ok(cnt === 2, `exactly the 2 saved enquiries are stored (${cnt})`);
    const cols = (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='content' AND table_name='contact_enquiries' ORDER BY ordinal_position`)).rows.map((r) => r.column_name);
    ok(cols.join(',') === 'id,reference,name,email,phone,topic,message,source_path,ip_hash,user_agent,status,created_at', `table columns as designed (${cols.length})`);
    await c.end();

    // Concurrent first use by several processes on another EMPTY database.
    await admin.query('DROP DATABASE IF EXISTS contactpg_conc WITH (FORCE)'); await admin.query('CREATE DATABASE contactpg_conc'); created.push('contactpg_conc');
    const outs = await Promise.all(Array.from({ length: 4 }, () => new Promise((resolve) => {
      const p = spawn(process.execPath, [__filename], { cwd: frontendDir, env: envFor('contactpg_conc') });
      let o = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d));
      p.on('close', () => { const m = o.match(/CHILD_RESULT (.*)/); resolve(m ? JSON.parse(m[1]) : { status: -1 }); });
    })));
    const okN = outs.filter((o) => o.status === 201).length;
    console.log(`  INFO  4 simultaneous first enquiries on an empty database: ${okN}/4 saved; statuses=${JSON.stringify(outs.map((o) => o.status))}`);
    const after = runChild(envFor('contactpg_conc'));
    ok(after.status === 201, 'after a concurrent first start, the next enquiry is saved (converges; no corruption)');

    // Production without a database configured: fail safely (no false success).
    const r3 = runChild(envFor(null, { NODE_ENV: 'production' }));
    ok(r3.status === 500 && !r3.success && !r3.reference, `production without DATABASE_URL: safe 500, nothing claimed (status ${r3.status})`);
  } finally {
    for (const d of created) { try { await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); } catch {} }
    await admin.end();
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  }
  console.log(`\nResult: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

if (CASE === 'child') child().catch((e) => { console.log(`CHILD_RESULT ${JSON.stringify({ status: -1, error: e.message })}`); process.exit(1); });
else runner().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
