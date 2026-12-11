#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 4.6 end-to-end deployment-stack rehearsal (Tasks 1, 2, 3, 7).
//
// SYNTHETIC AND DISPOSABLE. A copy of deploy/ is placed in a fresh OS-temp directory with synthetic
// secrets, synthetic private TLS material and a synthetic content freeze, and the REAL production
// compose file is run under the throw-away project name "tenqp46" (volumes tenqp46_*), with the
// acceptance images (tenq-app / tenq-backup / tenq-operator :p46-accept) substituted by a test-only
// override file. Caddy is never started (no host port is published). Every container, volume and
// network of the project is removed at the end. No production host, database, DNS or payment is used.
//
// Proves, in order, the documented deployment sequence:
//   T1  initdb creates the non-superuser application role that owns the database; pg_hba admits only
//       tenq_app -> tenq and tenq_dba over TLS; plain TCP, other roles and other databases are rejected;
//       PostgreSQL publishes no port;
//   T2  every operator command runs in the one-off operator container (internal network, uid 1001,
//       read-only root, no Docker socket): blocklist create/verify, prod-init refuses the superuser URL,
//       dry run writes nothing, confirmed init, backup + verify, marker, health, migrations, migrate
//       gates, password policy, owner-create dry run, non-destructive AND destructive restore (objects
//       recreated as tenq_app; the application restarts healthy on the restored database);
//   app connects only as tenq_app, over TLS; one app container;
//   T3  scheduler: real jobs against the app, non-retryable 401, staleness check; host lock, retries and
//       FAILED_PERMANENT alerting with flock inside a Linux container (stubbed request);
//   T7  compose selects the pre-launch gate by default and the public gate only on TENQ_SITE_MODE=public;
//   no synthetic secret appears in any tool output or container log.
// Usage: node scripts/test-deploy-stack-phase4-6.js        (needs Docker and the three :p46-accept images)
// ==============================================================================
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const P = 'tenqp46';
const IMG = { app: process.env.TENQ_APP_IMAGE || 'tenq-app:p46-accept', backup: process.env.TENQ_BACKUP_IMAGE || 'tenq-backup:p46-accept', operator: process.env.TENQ_OPERATOR_IMAGE || 'tenq-operator:p46-accept' };
const fwd = (p) => p.replace(/\\/g, '/');
const T = fwd(fs.mkdtempSync(path.join(os.tmpdir(), 'p46stack-')));
if (/\s/.test(T)) { console.error(`temp path contains whitespace (${T}); set TMP to a path without spaces`); process.exit(2); }
const D = `${T}/deploy`;
const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');

let passed = 0; let failed = 0; let transcript = '';
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
function test(name, fn) {
  try { fn(); passed++; console.log(`PASS ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     -> ${String(e.message).slice(0, 900)}`); }
}
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts, env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*', ...(opts.env || {}) } });
  const out = (r.stdout || '') + (r.stderr || '');
  // `docker compose config` (without --quiet) prints the env files' SECRETS resolved: never recorded.
  transcript += opts.record === false ? `\n$ ${cmd} (output not recorded)` : `\n$ ${cmd} ${args.join(' ')}\n${out}`;
  return { code: r.status, out, stdout: r.stdout || '', stderr: r.stderr || '' };
}
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** The pretty-printed JSON document the tool printed last (it starts with "{" at the start of a line). */
const lastJson = (s) => {
  const starts = [...s.matchAll(/(^|\n)\{/g)].map((m) => m.index + m[1].length);
  for (const i of starts) { try { return JSON.parse(s.slice(i).trim()); } catch { /* try the next */ } }
  return null;
};

// ---- synthetic secrets -------------------------------------------------------------------------
const S = {
  dba: crypto.randomBytes(24).toString('hex'), app: crypto.randomBytes(24).toString('hex'),
  jwt: crypto.randomBytes(36).toString('base64'), cron: crypto.randomBytes(36).toString('base64'), reval: crypto.randomBytes(36).toString('base64'),
};
const SECRET_VALUES = Object.values(S);

// ---- workspace ---------------------------------------------------------------------------------
function copy(rel) { const src = path.join(REPO, 'deploy', rel); const dst = `${D}/${rel}`; fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.cpSync(src, dst, { recursive: true }); }
['docker-compose.production.yml', 'Caddyfile', 'caddy', 'postgres', 'operator/tenq-operator-host.sh', 'scheduler', 'scripts/generate-pg-tls.sh', 'env/app.env.example', 'env/postgres.env.example', 'env/backup.env.example', 'env/caddy.env.example'].forEach(copy);
fs.writeFileSync(`${D}/env/app.env`, [
  'APP_URL=https://10qchallenge.tech', `DATABASE_URL=postgresql://tenq_app:${S.app}@postgres:5432/tenq`,
  `JWT_SECRET=${S.jwt}`, `CRON_SECRET=${S.cron}`, `INTERNAL_REVALIDATION_SECRET=${S.reval}`, 'PAYU_ENV=sandbox', ''].join('\n'));
fs.writeFileSync(`${D}/env/postgres.env`, ['POSTGRES_DB=tenq', 'POSTGRES_USER=tenq_dba', `POSTGRES_PASSWORD=${S.dba}`,
  'POSTGRES_INITDB_ARGS=--auth-local=scram-sha-256 --auth-host=scram-sha-256', `TENQ_APP_DB_PASSWORD=${S.app}`, ''].join('\n'));
fs.writeFileSync(`${D}/env/backup.env`, 'BACKUP_ENCRYPTION_KEY_FILE=/run/tenq-backup-keys/backup.key\nBACKUP_REQUIRE_ENCRYPTION=true\n');
fs.writeFileSync(`${D}/docker-compose.p46test.yml`, `# TEST ONLY: acceptance images instead of building\nservices:\n  app:\n    image: ${IMG.app}\n    pull_policy: never\n  backup:\n    image: ${IMG.backup}\n    pull_policy: never\n`);
for (const d of ['config', 'backups', 'keys', 'content/export', 'jobs']) fs.mkdirSync(`${T}/${d}`, { recursive: true });
for (const f of fs.readdirSync(path.join(REPO, 'frontend', 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(REPO, 'frontend', 'data', f), `${T}/content/export/${f}`);
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
fs.writeFileSync(`${T}/content/manifest.json`, JSON.stringify({ files: Object.fromEntries(fs.readdirSync(`${T}/content/export`).map((f) => [f, sha(`${T}/content/export/${f}`)])) }, null, 2));

const COMPOSE_ENV = { TENQ_CONFIG_DIR: `${T}/config`, TENQ_BACKUP_DIR: `${T}/backups`, TENQ_BACKUP_KEY_DIR: `${T}/keys` };
const dc = (...a) => run('docker', ['compose', '-f', `${D}/docker-compose.production.yml`, '-f', `${D}/docker-compose.p46test.yml`, '--project-name', P, ...a], { env: COMPOSE_ENV });
const OPENV = { TENQ_OPERATOR_CONF: `${T}/none.conf`, TENQ_REPO_DIR: T, TENQ_PROJECT: P, TENQ_OPERATOR_IMAGE: IMG.operator, TENQ_CONFIG_DIR: `${T}/config`, TENQ_BACKUP_DIR: `${T}/backups`, TENQ_BACKUP_KEY_DIR: `${T}/keys`, TENQ_CONTENT_DIR: `${T}/content` };
const op = (args, env = {}) => run('sh', [`${D}/operator/tenq-operator-host.sh`, ...args], { env: { ...OPENV, ...env } });
const PGC = `${P}-postgres-1`; const APPC = `${P}-app-1`;
const sqlDba = (db, sql) => { const r = run('docker', ['exec', '-e', `PGPASSWORD=${S.dba}`, PGC, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'tenq_dba', '-d', db, '-tAc', sql]); if (r.code !== 0) throw new Error(`psql: ${r.stderr}`); return r.stdout.trim(); };
const tcp = (conn, pw) => run('docker', ['exec', '-e', `PGPASSWORD=${pw}`, PGC, 'psql', '-X', conn, '-tAc', 'select current_user']);
const health = (c) => (run('docker', ['inspect', '-f', '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}', c]).stdout || '').trim();
function waitHealthy(c, secs) { for (let i = 0; i < secs; i += 3) { const h = health(c); if (h === 'healthy') return true; if (h === 'unhealthy' || h === 'exited') return false; sleep(3000); } return false; }
const INIT_ARGS = ['--data-dir', '/data', '--operator', 'P46 Synthetic Operator', '--owner-approval', 'SYNTHETIC-P46-APPROVAL', '--expect-db-name', 'tenq', '--expect-db-owner', 'tenq_app'];
const CONTENT_ARGS = ['--content-source', '/content/export', '--content-manifest', '/content/manifest.json'];
const ownedByOtherThanApp = (db) => sqlDba(db, `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('commerce','learning','content','identity') AND pg_get_userbyid(c.relowner) <> 'tenq_app'`)
  + '/' + sqlDba(db, `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('commerce','learning','content','identity') AND pg_get_userbyid(p.proowner) <> 'tenq_app'`)
  + '/' + sqlDba(db, `SELECT count(*) FROM pg_namespace WHERE nspname IN ('commerce','learning','content','identity') AND pg_get_userbyid(nspowner) <> 'tenq_app'`);

function cleanup() {
  dc('--profile', 'backup', 'down', '-v', '--remove-orphans');
  for (const v of [`${P}_restore_check`, `${P}_preserve`]) run('docker', ['volume', 'rm', '-f', v]);
}

let backup1; let backup2;
try {
  for (const [k, v] of Object.entries(IMG)) assert(run('docker', ['image', 'inspect', v]).code === 0, `${k} image ${v} missing`);
  cleanup(); // a previous aborted run of THIS disposable project only

  console.log('\n== T7: compose selects the access gate ==');
  test('default TENQ_SITE_MODE mounts the PRE-LAUNCH gate; "public" mounts the public gate; only caddy publishes ports', () => {
    const cfg = (mode) => JSON.parse(run('docker', ['compose', '-f', `${D}/docker-compose.production.yml`, '--project-name', P, 'config', '--format', 'json'], { record: false, env: { ...COMPOSE_ENV, ...(mode ? { TENQ_SITE_MODE: mode } : {}) } }).stdout);
    const gate = (c) => c.services.caddy.volumes.find((v) => v.target === '/etc/caddy/gate.caddy').source;
    const def = cfg(null);
    assert(/gate-prelaunch\.caddy$/.test(gate(def)), gate(def));
    assert(/gate-public\.caddy$/.test(gate(cfg('public'))), 'public mode');
    const published = Object.entries(def.services).filter(([, s]) => (s.ports || []).length).map(([n]) => n);
    assert(JSON.stringify(published) === '["caddy"]', `services publishing ports: ${published}`);
  });

  console.log('\n== T1: PostgreSQL role architecture ==');
  test('private TLS material generated (SAN postgres)', () => {
    const r = run('sh', [`${D}/scripts/generate-pg-tls.sh`, `${D}/tls`, 'postgres', '30']);
    assert(r.code === 0 && /DNS:postgres/.test(r.out), r.out);
  });
  // Linux Docker Engine honours "create_host_path: false" (a missing bind source is an error). Docker
  // Desktop for Windows creates missing bind sources through its file-sharing layer whatever the flag,
  // so on a Windows test host this check is reported, not asserted; it is part of the Linux VM
  // rehearsal (runbook A-4). The runbook's ordering (blocklist before "up") and the operator wrapper's
  // regular-file check are the controls that do not depend on Docker.
  test('fail closed: a missing blocklist file or an unknown TENQ_SITE_MODE stops container creation (Linux Engine)', () => {
    const r = dc('up', '--no-start');
    const created = fs.existsSync(`${T}/config/password-blocklist.json`);
    const c = run('docker', ['compose', '-f', `${D}/docker-compose.production.yml`, '-f', `${D}/docker-compose.p46test.yml`, '--project-name', P, 'create', '--no-deps', 'caddy'], { env: { ...COMPOSE_ENV, TENQ_SITE_MODE: 'publik' } });
    const created2 = fs.existsSync(`${D}/caddy/gate-publik.caddy`);
    dc('down', '-v', '--remove-orphans');
    for (const p of [`${T}/config/password-blocklist.json`, `${D}/caddy/gate-publik.caddy`]) { try { if (fs.statSync(p).isDirectory()) fs.rmdirSync(p); } catch { /* absent */ } }
    if (process.platform === 'win32') {
      console.log(`     NOTE (Docker Desktop for Windows): up without blocklist rc=${r.code}, path created=${created}; unknown site mode rc=${c.code}, path created=${created2}. Not asserted on this host; asserted on Linux.`);
      // the wrapper's own guard must still refuse a directory in place of the blocklist
      fs.mkdirSync(`${T}/config/password-blocklist.json`);
      const g = op(['health']);
      fs.rmdirSync(`${T}/config/password-blocklist.json`);
      assert(g.code === 2 && /not a regular file/.test(g.out), `operator wrapper did not refuse a directory blocklist: ${g.out}`);
      return;
    }
    assert(r.code !== 0 && !created, `up --no-start without the blocklist: rc=${r.code}, path created=${created}`);
    assert(c.code !== 0 && !created2, `unknown site mode: rc=${c.code}, path created=${created2}`);
  });
  test('password-blocklist (operator, network none) created BEFORE the stack, outside the checkout; verified; never overwritten', () => {
    const c = op(['password-blocklist', '--out', '/run/tenq-config/password-blocklist.json']); assert(c.code === 0, c.out);
    const v = op(['password-blocklist', '--verify', '/run/tenq-config/password-blocklist.json']); assert(v.code === 0, v.out);
    assert(op(['password-blocklist', '--out', '/run/tenq-config/password-blocklist.json']).code !== 0, 'existing blocklist overwritten');
  });
  test('stack created without starting the app; PostgreSQL healthy; data volume prepared for uid 1001', () => {
    assert(dc('up', '--no-start').code === 0, 'up --no-start');
    assert(dc('start', 'postgres').code === 0, 'start postgres');
    assert(waitHealthy(PGC, 120), `postgres ${health(PGC)}`);
    assert(/created/.test(run('docker', ['inspect', '-f', '{{.State.Status}}', APPC]).stdout), 'app container is not in state "created"');
    const r = run('docker', ['run', '--rm', '-v', `${P}_app_data:/data`, 'node:24-bookworm-slim', 'sh', '-c', 'chown 1001:1001 /data && chmod 0750 /data && stat -c "%u %a" /data && ls -A /data | wc -l']);
    assert(/1001 750\s+0/.test(r.stdout), r.out);
  });
  test('initdb: tenq_app is LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS and owns database tenq + schema public', () => {
    assert(sqlDba('tenq', "SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname='tenq_app'") === 'f|f|f|f|f|t');
    assert(sqlDba('tenq', "SELECT rolsuper FROM pg_roles WHERE rolname='tenq_dba'") === 't');
    assert(sqlDba('tenq', "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='tenq'") === 'tenq_app');
    assert(sqlDba('tenq', "SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='public'") === 'tenq_app');
    assert(sqlDba('tenq', "SELECT has_database_privilege('public', 'tenq', 'CONNECT')") === 'f', 'PUBLIC may connect to tenq');
    assert(sqlDba('tenq', 'SHOW ssl') === 'on');
    assert(!/TENQ_APP_DB_PASSWORD|PASSWORD '/.test(run('docker', ['logs', PGC]).out), 'initdb logged the password statement');
  });
  test('pg_hba: tenq_app -> tenq over TLS OK; tenq_app -> postgres, plain TCP and unknown roles REJECTED', () => {
    const ok = tcp('host=127.0.0.1 sslmode=require user=tenq_app dbname=tenq', S.app);
    assert(ok.code === 0 && ok.stdout.trim() === 'tenq_app', ok.out);
    assert(tcp('host=127.0.0.1 sslmode=require user=tenq_app dbname=postgres', S.app).code !== 0, 'tenq_app reached database postgres');
    assert(tcp('host=127.0.0.1 sslmode=disable user=tenq_app dbname=tenq', S.app).code !== 0, 'plain TCP accepted');
    sqlDba('postgres', "CREATE ROLE p46_intruder LOGIN PASSWORD 'p46-intruder-synthetic'");
    assert(tcp('host=127.0.0.1 sslmode=require user=p46_intruder dbname=tenq', 'p46-intruder-synthetic').code !== 0, 'unknown role accepted');
    sqlDba('postgres', 'DROP ROLE p46_intruder');
  });
  test('documented break-glass psql (DATABASE_ROLES.md §7/§8): container env + \\getenv, no password on any command line', () => {
    const r = run('docker', ['compose', '-f', `${D}/docker-compose.production.yml`, '-f', `${D}/docker-compose.p46test.yml`, '--project-name', P, 'exec', '-T', 'postgres', 'sh', '-c',
      'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -tA'], { env: COMPOSE_ENV, input: "\\getenv app_pw TENQ_APP_DB_PASSWORD\nSELECT length(:'app_pw'), current_user;\n" });
    assert(r.code === 0 && r.stdout.trim() === `${S.app.length}|tenq_dba`, r.out);
  });
  test('no PostgreSQL port is published on the host', () => {
    assert(run('docker', ['port', PGC]).stdout.trim() === '', 'postgres publishes a port');
  });

  console.log('\n== T2: operator container ==');
  test('operator: help runs with no network; the container never gets the Docker socket', () => {
    const r = op(['help']); assert(r.code === 0 && /owner-replace/.test(r.out), r.out);
    const src = fs.readFileSync(`${D}/operator/tenq-operator-host.sh`, 'utf8');
    assert(!/docker\.sock/.test(src.replace(/^#.*$/gm, '')), 'wrapper mounts the Docker socket');
  });
  test('prod-init preflight REFUSES a superuser DATABASE_URL (tenq_dba)', () => {
    const SU = `${T}/su`; fs.mkdirSync(`${SU}/deploy/env`, { recursive: true }); fs.cpSync(`${D}/tls`, `${SU}/deploy/tls`, { recursive: true });
    fs.writeFileSync(`${SU}/deploy/env/app.env`, fs.readFileSync(`${D}/env/app.env`, 'utf8').replace(`tenq_app:${S.app}`, `tenq_dba:${S.dba}`));
    const r = op(['init', 'preflight', ...INIT_ARGS], { TENQ_REPO_DIR: SU });
    assert(r.code === 2 && /superuser/i.test(r.out), r.out);
  });
  test('prod-init dry run (all): every check passes, nothing written', () => {
    const r = op(['init', 'all', ...INIT_ARGS, ...CONTENT_ARGS]);
    assert(r.code === 0, r.out);
    assert(run('docker', ['run', '--rm', '-v', `${P}_app_data:/data:ro`, 'node:24-bookworm-slim', 'sh', '-c', 'ls -A /data | wc -l']).stdout.trim() === '0', 'dry run wrote to /data');
  });
  test('prod-init --confirm needs the typed token', () => {
    const r = op(['init', 'all', ...INIT_ARGS, ...CONTENT_ARGS, '--confirm']);
    assert(r.code === 2 && /TENQ_INIT_CONFIRM/.test(r.out), r.out);
  });
  test('prod-init confirmed (all) as tenq_app: 10 migrations, 0 coupons, schemas owned by tenq_app', () => {
    const r = op(['init', 'all', ...INIT_ARGS, ...CONTENT_ARGS, '--confirm'], { TENQ_INIT_CONFIRM: `INIT-tenq-${today}` });
    assert(r.code === 0, r.out.slice(-3000));
    assert(sqlDba('tenq', 'SELECT count(*) FROM commerce.schema_migrations') === '10');
    assert(sqlDba('tenq', 'SELECT count(*) FROM commerce.coupons') === '0');
    assert(ownedByOtherThanApp('tenq') === '0/0/0', `objects not owned by tenq_app: ${ownedByOtherThanApp('tenq')}`);
  });
  test('backup layout + encryption key; backup (operator, as tenq_dba) records databaseOwner; verify passes', () => {
    const k = run('docker', ['run', '--rm', '--user', '1001:1001', '--network', 'none', '-v', `${T}/keys:/k`, '--entrypoint', 'node', IMG.operator, '/opt/tenq/scripts/backup/tenq-backup.js', 'keygen', '--out', '/k/backup.key']);
    assert(k.code === 0, k.out);
    assert(op(['backup', 'init']).code === 0, 'backup init');
    const b = op(['backup', 'backup', '--protect', '--label', 'post-initialization']);
    backup1 = (/BACKUP_ID=(\S+)/.exec(b.out) || [])[1];
    assert(b.code === 0 && backup1, b.out.slice(-2000));
    const v = op(['backup', 'verify', '--backup', backup1]); assert(v.code === 0, v.out.slice(-2000));
    const manifests = fs.readdirSync(`${T}/backups/backups/${backup1}`);
    assert(manifests.includes('COMPLETE'), 'COMPLETE missing');
    const m = JSON.parse(fs.readFileSync(`${T}/backups/backups/${backup1}/manifest.json`, 'utf8'));
    const pgc = m.components && (m.components.postgres || Object.values(m.components).find((x) => x && x.databaseOwner !== undefined));
    assert(pgc && pgc.databaseOwner === 'tenq_app', `manifest databaseOwner: ${JSON.stringify(pgc && pgc.databaseOwner)}`);
  });
  test('initialization marker: dry run, then confirmed against the verified backup', () => {
    const args = ['init', 'marker', ...INIT_ARGS, '--backup-dir', `/backups/backups/${backup1}`];
    assert(op(args).code === 0, 'marker dry run');
    const r = op([...args, '--confirm'], { TENQ_INIT_CONFIRM: `INIT-tenq-${today}` }); assert(r.code === 0, r.out.slice(-2000));
    const again = op(['init', 'preflight', ...INIT_ARGS]); assert(again.code === 2 && /ALREADY_INITIALIZED|already initiali/i.test(again.out), again.out.slice(-800));
  });
  test('owner-create dry run (application stopped): plan only, no e-mail address printed, nothing written', () => {
    const before = run('docker', ['run', '--rm', '-v', `${P}_app_data:/data:ro`, 'node:24-bookworm-slim', 'sha256sum', '/data/database/10q_auth_dev.db']).stdout;
    const r = op(['owner-create', '--db', '/data/database/10q_auth_dev.db', '--email', 'owner@tenq-synthetic-p46.in', '--full-name', 'Synthetic Owner', '--operator', 'P46 Synthetic Operator']);
    assert(r.code === 0 && /FIRST_ADMIN/.test(r.out), r.out);
    const after = run('docker', ['run', '--rm', '-v', `${P}_app_data:/data:ro`, 'node:24-bookworm-slim', 'sha256sum', '/data/database/10q_auth_dev.db']).stdout;
    assert(before === after, 'dry run changed the login database');
  });

  console.log('\n== application ==');
  test('app starts healthy only now; ONE app container; connects ONLY as tenq_app, over TLS', () => {
    assert(dc('up', '-d', '--no-deps', 'app').code === 0, 'up app');
    assert(waitHealthy(APPC, 240), `app ${health(APPC)}: ${run('docker', ['logs', '--tail', '40', APPC]).out}`);
    assert(dc('ps', '-q', 'app').stdout.trim().split('\n').filter(Boolean).length === 1, 'app instances');
    const users = sqlDba('tenq', "SELECT string_agg(DISTINCT usename, ',') FROM pg_stat_activity WHERE datname='tenq' AND client_addr IS NOT NULL");
    assert(users === 'tenq_app', `remote users on tenq: ${users}`);
    assert(sqlDba('tenq', "SELECT bool_and(s.ssl) FROM pg_stat_ssl s JOIN pg_stat_activity a USING (pid) WHERE a.usename='tenq_app'") === 't', 'non-TLS app connection');
    assert(sqlDba('tenq', 'SELECT count(*) FROM commerce.schema_migrations') === '10', 'app applied extra migrations');
  });
  test('operator health (app running): HEALTHY, non-superuser owner, TLS, 0 pending, 0 coupons, publicId present', () => {
    const r = op(['health']); const j = lastJson(r.stdout);
    assert(r.code === 0 && j && j.result === 'HEALTHY', r.out.slice(-2500));
    const pg = j.checks.postgres;
    assert(pg.role === 'tenq_app' && pg.superuser === false && pg.owner === 'tenq_app' && pg.tls === true && pg.migrationsApplied === 10 && pg.migrationsPending.length === 0 && Number(pg.coupons) === 0, JSON.stringify(pg));
    assert(j.checks.authStore.publicIdColumn === true, JSON.stringify(j.checks.authStore));
  });
  test('operator migrations / migrate: refusals without backup id or token; dry run; confirmed run audited', () => {
    const m = lastJson(op(['migrations']).stdout); assert(m && m.pending.length === 0 && m.superuser === false, JSON.stringify(m));
    assert(op(['migrate', '--operator', 'P46']).code === 2, 'migrate without --backup-id accepted');
    assert(op(['migrate', '--operator', 'P46', '--backup-id', 'tenq-20200101T000000Z-000000']).code === 2, 'migrate with an unknown backup accepted');
    const dry = op(['migrate', '--operator', 'P46', '--backup-id', backup1]); assert(dry.code === 0 && /dryRun/.test(dry.out), dry.out);
    assert(/TENQ_MIGRATE_CONFIRM/.test(op(['migrate', '--operator', 'P46', '--backup-id', backup1, '--confirm']).out), 'confirm without token accepted');
    const c = op(['migrate', '--operator', 'P46', '--backup-id', backup1, '--confirm'], { TENQ_MIGRATE_CONFIRM: `MIGRATE-tenq-${today}` });
    assert(c.code === 0, c.out);
    const audit = run('docker', ['run', '--rm', '-v', `${P}_app_data:/data:ro`, 'node:24-bookworm-slim', 'cat', '/data/audit/operations.log.jsonl']).stdout;
    assert(/"action":"MIGRATE"/.test(audit), 'no audit line');
  });
  test('operator password-policy: OK with the retired digests', () => {
    const r = op(['password-policy']); assert(r.code === 0 && /"result": "OK"/.test(r.out), r.out);
  });

  console.log('\n== T3: scheduler (real jobs against the running app) ==');
  const JOBENV = { TENQ_REPO_DIR: T, TENQ_PROJECT: P, TENQ_JOBS_LOG: `${T}/jobs/jobs.log`, TENQ_JOBS_STATE: `${T}/jobs/state`, TENQ_JOBS_LOCKDIR: `${T}/jobs/lock`, TENQ_JOBS_RETRY_DELAYS: '1', ...COMPOSE_ENV };
  const job = (j, env = {}) => run('sh', [`${D}/scheduler/tenq-jobs.sh`, j], { env: { ...JOBENV, ...env } });
  test('check before any run: exit 4 (never succeeded)', () => { assert(job('check').code === 4); });
  test('expire-orders, dispatch-notifications, publish-scheduled: exit 0, heartbeat written, summary logged', () => {
    for (const j of ['expire-orders', 'dispatch-notifications', 'publish-scheduled']) {
      const r = job(j); assert(r.code === 0, `${j}: ${r.out} ${fs.existsSync(JOBENV.TENQ_JOBS_LOG) ? fs.readFileSync(JOBENV.TENQ_JOBS_LOG, 'utf8').slice(-600) : ''}`);
      assert(fs.existsSync(`${T}/jobs/state/${j}.ok`), `${j} heartbeat`);
    }
    const log = fs.readFileSync(JOBENV.TENQ_JOBS_LOG, 'utf8');
    assert(/expire-orders ok attempt=1 \{"http":200,"success":true,"expired":0\}/.test(log), log);
  });
  test('re-running a job is idempotent (second run also ok, nothing expired)', () => {
    assert(job('expire-orders').code === 0);
    assert(/expire-orders ok attempt=1 \{"http":200,"success":true,"expired":0\}\s*$/.test(fs.readFileSync(JOBENV.TENQ_JOBS_LOG, 'utf8')));
  });
  test('check after the runs: exit 0', () => { assert(job('check').code === 0); });
  test('wrong secret -> 401 -> NOT retried, exit 3, alert logged without the secret', () => {
    const r = job('expire-orders', { TENQ_JOBS_EXEC: `docker compose -f ${D}/docker-compose.production.yml --project-name ${P} exec -T -e CRON_SECRET=p46-wrong-secret-value-000000000000 app` });
    const log = fs.readFileSync(JOBENV.TENQ_JOBS_LOG, 'utf8');
    assert(r.code === 3 && /ALERT expire-orders not retryable/.test(log) && !/attempt=2/.test(log.split('not retryable')[0].slice(-200)), `${r.code} ${log.slice(-500)}`);
  });
  test('stale heartbeat -> check exit 4', () => {
    fs.writeFileSync(`${T}/jobs/state/dispatch-notifications.ok`, String(Math.floor(Date.now() / 1000) - 7200));
    assert(job('check').code === 4);
  });
  test('internal cron routes are never reachable through Caddy (404 rule present for /api/internal/*)', () => {
    assert(/@internal path \/api\/internal\/\* \/api\/health\/ready\s+respond @internal 404/.test(fs.readFileSync(`${D}/Caddyfile`, 'utf8')));
  });

  console.log('\n== T3: scheduler lock / retry / alert semantics with flock (Linux container, stubbed request) ==');
  fs.writeFileSync(`${T}/jobs/stub.sh`, [
    '#!/bin/sh',
    '# stub for "docker compose exec -T app": ignores "node -e <js> <job> <path>"; behaviour from STUB_MODE',
    'n=$(cat /w/count 2>/dev/null || echo 0); n=$((n+1)); echo $n > /w/count',
    'case "$STUB_MODE" in',
    '  slow) sleep 4; echo \'{"http":200,"success":true,"expired":0}\'; exit 0;;',
    '  flaky) if [ $n -lt 3 ]; then echo \'{"error":"ECONNREFUSED"}\'; exit 1; fi; echo \'{"http":200,"success":true}\'; exit 0;;',
    '  down) echo \'{"error":"ECONNREFUSED"}\'; exit 1;;',
    '  permanent) echo \'{"http":200,"success":true,"examined":1,"results":{"FAILED_PERMANENT":1}}\'; exit 0;;',
    'esac', ''].join('\n'));
  const lx = (script) => run('docker', ['run', '--rm', '--network', 'none', '-v', `${D}/scheduler/tenq-jobs.sh:/s/tenq-jobs.sh:ro`, '-v', `${T}/jobs/stub.sh:/s/stub.sh:ro`, 'node:24-bookworm-slim', 'sh', '-c',
    `set -u; mkdir -p /w; export TENQ_JOBS_LOG=/w/log TENQ_JOBS_STATE=/w/state TENQ_JOBS_LOCKDIR=/w/lock TENQ_JOBS_EXEC="sh /s/stub.sh" TENQ_JOBS_RETRY_DELAYS="1 1"; command -v flock >/dev/null && echo HAS_FLOCK; ${script}`]);
  test('flock present; overlapping runs of the same job: the second is SKIPPED, the stub runs once', () => {
    const r = lx('STUB_MODE=slow sh /s/tenq-jobs.sh expire-orders & sleep 1; STUB_MODE=slow sh /s/tenq-jobs.sh expire-orders; echo second=$?; wait; echo count=$(cat /w/count); cat /w/log');
    assert(/HAS_FLOCK/.test(r.out) && /second=0/.test(r.out) && /count=1/.test(r.out) && /skipped: previous run still active/.test(r.out), r.out);
  });
  test('different jobs do not block each other', () => {
    const r = lx('STUB_MODE=slow sh /s/tenq-jobs.sh expire-orders & sleep 1; STUB_MODE=slow sh /s/tenq-jobs.sh publish-scheduled; wait; echo count=$(cat /w/count)');
    assert(/count=2/.test(r.out), r.out);
  });
  test('transient failure retried with backoff and recovers (attempt=3); permanent outage -> exit 1 + ALERT after 3 attempts', () => {
    const r1 = lx('STUB_MODE=flaky sh /s/tenq-jobs.sh dispatch-notifications; echo rc=$?; cat /w/log');
    assert(/rc=0/.test(r1.out) && /dispatch-notifications ok attempt=3/.test(r1.out), r1.out);
    const r2 = lx('STUB_MODE=down sh /s/tenq-jobs.sh expire-orders; echo rc=$?; echo count=$(cat /w/count); cat /w/log');
    assert(/rc=1/.test(r2.out) && /count=3/.test(r2.out) && /ALERT expire-orders FAILED after 3 attempt/.test(r2.out), r2.out);
  });
  test('notifications reaching FAILED_PERMANENT raise an ALERT even though the run succeeded', () => {
    const r = lx('STUB_MODE=permanent sh /s/tenq-jobs.sh dispatch-notifications; echo rc=$?; cat /w/log');
    assert(/rc=0/.test(r.out) && /ALERT dispatch-notifications: notifications reached FAILED_PERMANENT/.test(r.out), r.out);
  });

  console.log('\n== T1/T2: restore under the role split ==');
  test('second backup (after the marker, app running) + verify', () => {
    const b = op(['backup', 'backup', '--protect', '--label', 'post-start']);
    backup2 = (/BACKUP_ID=(\S+)/.exec(b.out) || [])[1];
    assert(b.code === 0 && backup2, b.out.slice(-1500));
    assert(op(['backup', 'verify', '--backup', backup2]).code === 0, 'verify');
  });
  test('non-destructive restore into a NEW volume + NEW database: objects owned by tenq_app; restore record written', () => {
    const r = op(['--restore-volume', `${P}_restore_check`, 'backup', 'restore', '--backup', backup2, '--data-target', '/restore', '--pg-target-db', 'tenq_restore_check']);
    assert(r.code === 0, r.out.slice(-2500));
    assert(sqlDba('postgres', "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='tenq_restore_check'") === 'tenq_app', 'restored database owner');
    assert(ownedByOtherThanApp('tenq_restore_check') === '0/0/0', `restored objects not owned by tenq_app: ${ownedByOtherThanApp('tenq_restore_check')}`);
    assert(sqlDba('tenq_restore_check', 'SELECT count(*) FROM commerce.schema_migrations') === '10');
    const ls = run('docker', ['run', '--rm', '-v', `${P}_restore_check:/r:ro`, 'node:24-bookworm-slim', 'ls', '/r/database']).stdout;
    assert(new RegExp(`RESTORED_FROM_BACKUP_${backup2}\\.json`).test(ls), ls);
    // RESTORE_GUIDE.md §3 optional application check: tenq_app may open a tenq_restore_* copy (TLS) ...
    const rc = tcp('host=127.0.0.1 sslmode=require user=tenq_app dbname=tenq_restore_check', S.app);
    assert(rc.code === 0 && rc.stdout.trim() === 'tenq_app', `tenq_app cannot open the restore copy: ${rc.out}`);
    // ... but no other database outside "tenq" / "tenq_restore_*"
    sqlDba('postgres', 'CREATE DATABASE tenq_other_p46 OWNER tenq_app');
    assert(tcp('host=127.0.0.1 sslmode=require user=tenq_app dbname=tenq_other_p46', S.app).code !== 0, 'tenq_app reached a non-restore database');
    sqlDba('postgres', 'DROP DATABASE tenq_other_p46');
    sqlDba('postgres', 'DROP DATABASE tenq_restore_check');
  });
  test('restore refuses a superuser as owner (--pg-owner tenq_dba)', () => {
    const r = op(['--restore-volume', `${P}_restore_check2`, 'backup', 'restore', '--backup', backup2, '--data-target', '/restore', '--pg-target-db', 'tenq_restore_su', '--pg-owner', 'tenq_dba']);
    run('docker', ['volume', 'rm', '-f', `${P}_restore_check2`]);
    assert(r.code !== 0 && /superuser/i.test(r.out), r.out.slice(-1200));
    assert(sqlDba('postgres', "SELECT count(*) FROM pg_database WHERE datname='tenq_restore_su'") === '0', 'database created despite refusal');
  });
  test('DESTRUCTIVE restore over the live data + database (app stopped), live data preserved first; app restarts healthy as tenq_app', () => {
    assert(dc('stop', 'app').code === 0, 'stop app');
    const r = op(['--live-data', '--preserve-volume', `${P}_preserve`, 'backup', 'restore', '--backup', backup2, '--data-target', '/data-live', '--pg-target-db', 'tenq', '--replace', '--preserve-to', '/preserve', '--confirm', backup2]);
    assert(r.code === 0, r.out.slice(-2500));
    assert(sqlDba('postgres', "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='tenq'") === 'tenq_app', 'live database owner after restore');
    assert(ownedByOtherThanApp('tenq') === '0/0/0', `objects not owned by tenq_app after restore: ${ownedByOtherThanApp('tenq')}`);
    assert(sqlDba('tenq', "SELECT has_database_privilege('public', 'tenq', 'CONNECT')") === 'f', 'PUBLIC CONNECT restored');
    const pres = run('docker', ['run', '--rm', '-v', `${P}_preserve:/p:ro`, 'node:24-bookworm-slim', 'sh', '-c', 'ls -A /p | wc -l']).stdout.trim();
    assert(Number(pres) > 0, 'nothing preserved');
    assert(dc('start', 'app').code === 0, 'start app');
    assert(waitHealthy(APPC, 240), `app after restore: ${health(APPC)}`);
    const j = lastJson(op(['health']).stdout); assert(j && j.result === 'HEALTHY', JSON.stringify(j && j.problems));
  });
  test('after a restore, first-time bootstrap is CLOSED (restore record); recovery is the only route', () => {
    assert(dc('stop', 'app').code === 0, 'stop app');
    const r = op(['owner-create', '--db', '/data/database/10q_auth_dev.db', '--email', 'owner@tenq-synthetic-p46.in', '--full-name', 'Synthetic Owner', '--operator', 'P46 Synthetic Operator']);
    assert(r.code === 2 && /bootstrap already completed/.test(r.out), r.out);
    assert(dc('start', 'app').code === 0, 'start app');
  });

  console.log('\n== secrets ==');
  test('no synthetic secret appears in any tool output, job log or container log', () => {
    const logs = run('docker', ['logs', APPC]).out + run('docker', ['logs', PGC]).out + (fs.existsSync(JOBENV.TENQ_JOBS_LOG) ? fs.readFileSync(JOBENV.TENQ_JOBS_LOG, 'utf8') : '');
    const hay = transcript.replace(/^\$ .*$/gm, '') + logs; // command lines are the harness's own (env files hold the secrets)
    const leaked = Object.entries(S).filter(([, v]) => hay.includes(v)).map(([k]) => k);
    assert(leaked.length === 0, `leaked: ${leaked.join(', ')}`);
  });
  test('operator image: no env file, TLS key, database or blocklist baked in; runs as uid 1001', () => {
    const r = run('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'sh', IMG.operator, '-c', 'id -u; find / -xdev \\( -name "*.env" -o -name "server.key" -o -name "ca.key" -o -name "*.db" -o -name "password-blocklist.json" \\) -not -path "/proc/*" -not -path "*/node_modules/*" 2>/dev/null | head']);
    const lines = r.stdout.trim().split('\n');
    assert(lines[0] === '1001' && lines.length === 1, r.out);
  });
} finally {
  cleanup();
  const left = run('docker', ['ps', '-a', '--filter', `name=${P}-`, '-q']).stdout.trim() + run('docker', ['volume', 'ls', '-q', '--filter', `name=${P}_`]).stdout.trim();
  console.log(left ? `WARNING: leftovers of project ${P}: ${left}` : `cleanup: project ${P} removed (containers, volumes, network)`);
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
