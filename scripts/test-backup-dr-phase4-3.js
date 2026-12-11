#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 4.3 backup & disaster-recovery verification (DISPOSABLE, SYNTHETIC ONLY).
//
// Builds a brand-new Docker stack (unique project name, new volumes, per-run synthetic credentials in a
// new OS temp directory), seeds realistic SYNTHETIC students / orders / payments / enrolments / doubts /
// attachments / notes / documents through the real application, then exercises
// scripts/backup/tenq-backup.js end to end: backup (cold + hot/encrypted), verification, corruption and
// incompleteness rejection, dry run, full restore into a SEPARATE PostgreSQL server + new volume,
// before/after counts and checksums, application start + login on the restored environment,
// destructive replace (confirm + preserve), interruption recovery, retention and secret hygiene.
//
// Never touches: production, the Hostinger VPS, DNS, real databases, isolated_acceptance_env/,
// acceptance environments or any existing Docker volume. Everything it creates is removed at the end
// (docker compose down -v on its own project) unless --keep is given.
//
// Requirements: Docker, images tenq-app:production and tenq-backup:local, sh + openssl (Git Bash).
// Usage: node scripts/test-backup-dr-phase4-3.js [--keep]
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawnSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TOOL = require('./backup/tenq-backup.js');
const COMPOSE = path.join(ROOT, 'scripts', 'backup', 'test', 'docker-compose.backup-test.yml');
const KEEP = process.argv.includes('--keep');
const STAMP = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const PROJ = `tenq-p43-${STAMP}`;
const P43 = fs.mkdtempSync(path.join(os.tmpdir(), `tenq-p43-${STAMP}-`));
const LOGDIR = path.join(P43, 'logs'); fs.mkdirSync(LOGDIR);
const rnd = (n) => crypto.randomBytes(n).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n);
const SECRETS = { pg: rnd(32), jwt: rnd(64), cron: rnd(40), internal: rnd(40), payuKey: `p43syn${rnd(8)}`, payuSalt: `p43synsalt${rnd(24)}`, backupKey: crypto.randomBytes(32).toString('base64') };

let pass = 0; let fail = 0; const results = [];
function ok(id, name, cond, detail = '') {
  results.push({ id, name, ok: Boolean(cond), detail });
  if (cond) { pass++; console.log(`  PASS [${id}] ${name}${detail ? ' — ' + detail : ''}`); } else { fail++; console.log(`  FAIL [${id}] ${name}${detail ? ' — ' + detail : ''}`); }
}
let logN = 0;
function logOut(label, r) { fs.writeFileSync(path.join(LOGDIR, `${String(++logN).padStart(3, '0')}-${label.replace(/[^a-z0-9-]+/gi, '_').slice(0, 60)}.log`), `exit=${r.status}\n--- stdout\n${r.stdout || ''}\n--- stderr\n${r.stderr || ''}\n`); }

const ENV = { ...process.env, P43_DIR: P43, PGPASSWORD: SECRETS.pg, SYN_PAYU_KEY: SECRETS.payuKey, SYN_PAYU_SALT: SECRETS.payuSalt, MSYS_NO_PATHCONV: '1' };
function dc(args, { label = args.slice(0, 3).join(' '), timeout = 600000, input } = {}) {
  const r = spawnSync('docker', ['compose', '-f', COMPOSE, '--project-name', PROJ, ...args], { env: ENV, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout, input });
  logOut(label, r); return r;
}
function dcBg(args, label) {
  const child = spawn('docker', ['compose', '-f', COMPOSE, '--project-name', PROJ, ...args], { env: ENV });
  let stdout = ''; let stderr = ''; child.stdout.on('data', (d) => { stdout += d; }); child.stderr.on('data', (d) => { stderr += d; });
  return new Promise((res) => child.on('close', (status) => { const r = { status, stdout, stderr }; logOut(label, r); res(r); }));
}
/** Run the backup tool (backup service). extraEnv: { NAME: value } passed with -e (values are not secrets). */
function tool(args, { env = {}, label } = {}) {
  const e = []; for (const [k, v] of Object.entries(env)) e.push('-e', `${k}=${v}`);
  return dc(['run', '--rm', '--no-deps', '-T', ...e, 'backup', ...args], { label: label || `tool ${args.slice(0, 2).join(' ')}` });
}
function sh(script, label) { return dc(['run', '--rm', '--no-deps', '-T', '--entrypoint', 'sh', 'backup', '-c', script], { label: label || 'sh' }); }
function nodeIn(js, args, label) { return dc(['run', '--rm', '--no-deps', '-T', '--entrypoint', '/usr/local/bin/node', 'backup', '-e', js, ...args], { label: label || 'node' }); }
const RESTORE_PG = { PGHOST: 'postgres-restore', PGSSLROOTCERT: '/run/tenq-tls/ca-restore.crt' };
const ENC = { BACKUP_ENCRYPTION_KEY_FILE: '/run/tenq-backup-keys/backup.key' };
const kv = (out, k) => { const m = new RegExp(`^${k}=(.*)$`, 'm').exec(out || ''); return m ? m[1].trim() : null; };

// ---------------------------------------------------------------------------------- fact collectors
function psql(service, db, sql, label) {
  const user = 'tenq_app';
  const r = dc(['exec', '-T', '-e', 'PGPASSWORD', service, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-At', '-U', user, '-d', db, '-c', sql], { label: label || `psql ${service} ${db}` });
  if (r.status !== 0) throw new Error(`psql ${service}/${db} failed: ${r.stderr.slice(0, 400)}`);
  return r.stdout.trim();
}
const PG_FACTS_SQL = `SELECT table_schema||'.'||table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*)::text||'':''||md5(coalesce(string_agg(x::text, ''|'' order by x::text), '''')) as c from %I.%I x', table_schema, table_name), false, true, '')))[1]::text FROM information_schema.tables WHERE table_type='BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1`;
function pgFacts(service, db) { return Object.fromEntries(psql(service, db, PG_FACTS_SQL, `pgfacts ${service} ${db}`).split('\n').filter(Boolean).map((l) => l.split('|'))); }
const SQLITE_FACTS_JS = `const {DatabaseSync}=require('node:sqlite');const c=require('crypto');const db=new DatabaseSync(process.argv[1],{readOnly:true});const o={integrity:Object.values(db.prepare('PRAGMA integrity_check').get())[0],tables:{}};for(const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()){const rows=db.prepare('SELECT * FROM "'+name+'"').all().map(r=>JSON.stringify(r)).sort();o.tables[name]=rows.length+':'+c.createHash('sha256').update(rows.join('\\n')).digest('hex').slice(0,16);}console.log('SQLITE='+JSON.stringify(o));`;
function sqliteFacts(file) { const r = nodeIn(SQLITE_FACTS_JS, [file], 'sqlite facts'); const v = kv(r.stdout, 'SQLITE'); if (!v) throw new Error('sqlite facts failed: ' + r.stderr.slice(0, 300)); return JSON.parse(v); }
const FILES_JS = `const fs=require('fs'),p=require('path'),c=require('crypto');const b=process.argv[1];const o={};(function w(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);if(e.isDirectory())w(f);else if(e.isFile())o[p.relative(b,f).split(p.sep).join('/')]=c.createHash('sha256').update(fs.readFileSync(f)).digest('hex');}})(b);console.log('FILES='+JSON.stringify(o));`;
function fileFacts(dir) { const r = nodeIn(FILES_JS, [dir], `files ${dir}`); const v = kv(r.stdout, 'FILES'); if (!v) throw new Error('file facts failed: ' + r.stderr.slice(0, 300)); return JSON.parse(v); }
const capturable = (files) => Object.fromEntries(Object.entries(files).filter(([k]) => TOOL.classify(k) && TOOL.classify(k) !== 'unsupported'));
function diffMaps(a, b) { const d = []; for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) d.push(`${k}: ${a[k]} != ${b[k]}`); return d; }

// ---------------------------------------------------------------------------------- environment setup
function makePng() {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td)); return Buffer.concat([len, td, cr]); };
  const w = 16, h = 16; const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = x * 16; raw[o + 1] = y * 16; raw[o + 2] = 128; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function setup() {
  console.log(`Disposable environment: project ${PROJ}, config dir ${P43}`);
  for (const [dir, host] of [['tls', 'postgres'], ['tls-restore', 'postgres-restore']]) {
    const r = spawnSync('sh', [path.join(ROOT, 'deploy', 'scripts', 'generate-pg-tls.sh'), path.join(P43, dir).split(path.sep).join('/'), host], { env: ENV, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`TLS generation failed: ${r.stderr}`);
  }
  const pgEnv = (db) => `POSTGRES_DB=${db}\nPOSTGRES_USER=tenq_app\nPOSTGRES_PASSWORD=${SECRETS.pg}\nPOSTGRES_INITDB_ARGS=--auth-local=scram-sha-256 --auth-host=scram-sha-256\n`;
  fs.writeFileSync(path.join(P43, 'postgres.env'), pgEnv('tenq'), { mode: 0o600 });
  fs.writeFileSync(path.join(P43, 'postgres-restore.env'), pgEnv('tenq_bootstrap'), { mode: 0o600 });
  const appEnv = (host) => [
    'APP_URL=https://10qchallenge.tech', `DATABASE_URL=postgresql://tenq_app:${SECRETS.pg}@${host}:5432/tenq`, `JWT_SECRET=${SECRETS.jwt}`,
    `CRON_SECRET=${SECRETS.cron}`, `INTERNAL_REVALIDATION_SECRET=${SECRETS.internal}`, 'PAYU_ENV=sandbox', `PAYU_MERCHANT_KEY=${SECRETS.payuKey}`,
    `PAYU_MERCHANT_SALT=${SECRETS.payuSalt}`, 'PAYU_POST_SERVICE_URL=http://payu-stub:8099/merchant/postservice.php?form=2', ''].join('\n');
  fs.writeFileSync(path.join(P43, 'app.env'), appEnv('postgres'), { mode: 0o600 });
  fs.writeFileSync(path.join(P43, 'app-restored.env'), appEnv('postgres-restore'), { mode: 0o600 });
  // Phase 4.4: the production startup gate requires the private password reuse blocklist (digests only).
  require('./password-blocklist').writeBlocklist(path.join(P43, 'config', 'password-blocklist.json'), {});
  fs.chmodSync(path.join(P43, 'config', 'password-blocklist.json'), 0o644); // read by the unprivileged container user via a read-only bind mount
  fs.mkdirSync(path.join(P43, 'keys')); fs.writeFileSync(path.join(P43, 'keys', 'backup.key'), SECRETS.backupKey + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(P43, 'keys', 'wrong.key'), crypto.randomBytes(32).toString('base64') + '\n', { mode: 0o600 });
  fs.mkdirSync(path.join(P43, 'seed-files')); fs.writeFileSync(path.join(P43, 'seed-files', 'synthetic-diagram.png'), makePng());
  // Content store: the repository's published content (read-only source) + SYNTHETIC files.
  const store = path.join(P43, 'store'); fs.mkdirSync(store);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'init-content-store.js'), '--source', path.join(ROOT, 'data'), '--target', store, '--operator', 'p43-backup-test', '--confirm'], { encoding: 'utf8' });
  logOut('init-content-store', r); if (r.status !== 0) throw new Error('init-content-store failed: ' + r.stderr.slice(0, 400));
  const put = (rel, buf) => { const f = path.join(store, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); };
  put('storage/documents/p43-synthetic-handout.pdf', Buffer.from('%PDF-1.4\n% P43 synthetic private handout\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'));
  put('storage/documents/p43-synthetic-formulas.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(200 * 1024), Buffer.from('\n%%EOF\n')]));
  put('uploads/courses/p43-synthetic-cover.png', makePng());
  // SYNTHETIC lesson bound to course 2 (the repository content binds every video to archived course 1),
  // so that video progress can be recorded through the real API. Disposable store copy only.
  const vf = path.join(store, 'data', 'videos.json'); const vids = JSON.parse(fs.readFileSync(vf, 'utf8'));
  const chapters = JSON.parse(fs.readFileSync(path.join(store, 'data', 'chapters.json'), 'utf8')); const ch5 = chapters.find((c) => Number(c.courseId) === 2);
  vids.push({ ...vids[vids.length - 1], id: 9043, title: 'P43 synthetic lesson', provider: 'VIMEO', providerVideoId: 'p43synthetic', vimeoVideoId: 'p43synthetic', courseId: 2, courseTitle: '', chapterId: ch5.id, chapter: ch5.chapterName, topicId: null, topicName: '', durationMinutes: 10, status: 'Published' });
  fs.writeFileSync(vf, JSON.stringify(vids, null, 2));
  // Exclusion fixtures: temporary / probe files must never be captured.
  put('data/courses.json.tmp.4242.deadbeef', Buffer.from('{"partial":'));
  put('storage/documents/.write-probe-p43', Buffer.from('probe'));
  // Phase 4.4: the login store is initialized exactly as tenq-prod-init's auth phase does it (the
  // application schema routine, then lms_01 via scripts/migrate-auth-lms.js). Production now refuses
  // to create accounts without users.publicId, so an app-created store without lms_01 is not a valid
  // production volume.
  const authInit = spawnSync(process.execPath, ['-e', `
    const path = require('path');
    const { createJiti } = require(${JSON.stringify(path.join(ROOT, 'frontend', 'node_modules', 'jiti'))});
    const jiti = createJiti(${JSON.stringify(path.join(ROOT, 'frontend', 'package.json'))}, { alias: { '@': ${JSON.stringify(path.join(ROOT, 'frontend'))} }, interopDefault: true });
    jiti.import(${JSON.stringify(path.join(ROOT, 'frontend', 'lib', 'auth', 'database.ts'))}).then((m) => {
      m.AuthDb.countAdmins(); m.closeSqliteDb();
      const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(path.join(process.env.DATA_STORE_DIR, 'database', '10q_auth_dev.db'));
      d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close();
    }).catch((e) => { console.error(e.message); process.exit(1); });`],
  { encoding: 'utf8', cwd: P43, env: { ...ENV, NODE_ENV: 'production', DATA_STORE_DIR: store, TEST_DATABASE_MODE: '', TEST_SQLITE_PATH: '', DATABASE_URL: '' } });
  logOut('auth-store-init', authInit); if (authInit.status !== 0) throw new Error('auth store init failed: ' + (authInit.stderr || '').slice(-400));
  const authDb = path.join(store, 'database', '10q_auth_dev.db');
  const lms = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'migrate-auth-lms.js'), '--db', authDb, '--apply', '--backup-dir', path.join(P43, 'auth-init-backup')], { encoding: 'utf8' });
  logOut('migrate-auth-lms', lms); if (lms.status !== 0) throw new Error('lms_01 failed: ' + (lms.stderr || lms.stdout).slice(-400));
  for (const s of ['-wal', '-shm']) if (fs.existsSync(authDb + s)) fs.rmSync(authDb + s);
}

// ---------------------------------------------------------------------------------- main
async function main() {
  setup();
  console.log('\n== Stack start');
  let r = dc(['up', '-d', '--wait', 'postgres', 'postgres-restore'], { label: 'up postgres' });
  if (r.status !== 0) throw new Error('postgres start failed: ' + r.stderr.slice(-800));
  // Seed the new app data volume with the content store, owned by the application uid.
  r = dc(['run', '--rm', '--no-deps', '-T', '--user', '1001:1001', '-v', `${path.join(P43, 'store')}:/src:ro`, '--entrypoint', 'sh', 'app', '-c', 'cp -R /src/. /data/ && ls -A /data'], { label: 'seed volume' });
  if (r.status !== 0) throw new Error('volume seed failed: ' + r.stderr.slice(-800));
  r = dc(['up', '-d', '--wait', 'app'], { label: 'up app' });
  if (r.status !== 0) throw new Error('app start failed: ' + r.stderr.slice(-800) + dc(['logs', 'app']).stdout.slice(-3000));

  console.log('== Synthetic data via the real application (register, checkout, PayU callback, doubts, notes, contact)');
  r = dc(['run', '--rm', '--use-aliases', '-T', '-e', 'SYN_PAYU_KEY', '-e', 'SYN_PAYU_SALT', 'payu-stub'], { label: 'seed' });
  const seed = JSON.parse(kv(r.stdout, 'SEED_RESULT') || 'null');
  if (!seed) throw new Error('seeder failed: ' + r.stderr.slice(-1500));
  fs.writeFileSync(path.join(P43, 'seed-result.json'), JSON.stringify(seed, null, 1));
  const creds = seed.students.map(({ email, password }) => ({ email, password }));
  const orders = psql('postgres', 'tenq', "SELECT status, count(*) FROM commerce.orders GROUP BY 1 ORDER BY 1").split('\n');
  const enrolN = +psql('postgres', 'tenq', 'SELECT count(*) FROM commerce.enrollments');
  const payN = +psql('postgres', 'tenq', "SELECT count(*) FROM commerce.payments");
  const doubtN = +psql('postgres', 'tenq', 'SELECT count(*) FROM learning.student_doubts');
  const noteN = +psql('postgres', 'tenq', 'SELECT count(*) FROM learning.student_notes');
  const contactN = +psql('postgres', 'tenq', 'SELECT count(*) FROM content.contact_enquiries');
  ok('SEED', 'synthetic data created through the application', seed.errors.length === 0 && enrolN === 3 && payN >= 3 && doubtN === 2 && noteN === 4 && contactN === 1 && seed.attachments === 2 && seed.progress === 2,
    `orders ${orders.join(',')}; enrolments ${enrolN}; payments ${payN}; doubts ${doubtN}; notes ${noteN}; contact ${contactN}; attachments ${seed.attachments}; progress ${seed.progress}; errors ${JSON.stringify(seed.errors)}`);
  const orderTotal = orders.reduce((n, l) => n + +l.split('|')[1], 0);
  ok('SEED', 'pending and failed orders exist besides the paid ones', orders.includes('PAID|3') && orderTotal === 5 && orders.length >= 2, orders.join(','));

  // Consistency probe tables (test schema only) used to prove snapshot consistency under concurrent writes.
  psql('postgres', 'tenq', `CREATE SCHEMA p43_probe; CREATE TABLE p43_probe.a(id bigserial PRIMARY KEY, at timestamptz DEFAULT clock_timestamp()); CREATE TABLE p43_probe.b(id bigserial PRIMARY KEY, at timestamptz DEFAULT clock_timestamp());
    CREATE PROCEDURE p43_probe.churn(secs int) LANGUAGE plpgsql AS $$ DECLARE t0 timestamptz := clock_timestamp(); BEGIN
      WHILE clock_timestamp() < t0 + make_interval(secs => secs) LOOP INSERT INTO p43_probe.a DEFAULT VALUES; PERFORM pg_sleep(0.004); INSERT INTO p43_probe.b DEFAULT VALUES; COMMIT; END LOOP; END $$;`);

  console.log('\n== Backup root');
  r = tool(['init']); ok('SETUP', 'backup root initialised on its own volume (separate from DATA_STORE_DIR)', r.status === 0, r.stdout.trim().split('\n').pop());
  r = tool(['init'], { env: { BACKUP_ROOT: '/data/backups' } }); ok('SETUP', 'backup root inside the data directory refused', r.status === 2, (r.stderr.match(/REFUSED.*/) || [''])[0]);
  r = tool(['status']); ok('SETUP', 'status is UNHEALTHY (exit 4) when no backup exists yet', r.status === 4 && /STATUS=UNHEALTHY no complete backup/.test(r.stdout));

  // ---------------------------------------------------------------- T1 cold (quiesced) backup + live facts
  console.log('\n== T1 full backup (application stopped = quiesced, plaintext)');
  dc(['stop', 'app'], { label: 'stop app' });
  const liveFiles = fileFacts('/data');
  const livePg = pgFacts('postgres', 'tenq');
  const liveSqlite = sqliteFacts('/data/database/10q_auth_dev.db');
  r = tool(['backup', '--tier', 'daily', '--label', 'p43-cold']);
  const A = kv(r.stdout, 'BACKUP_ID');
  ok('T1', 'full backup completes (PostgreSQL + SQLite + JSON + files)', r.status === 0 && TOOL.ID_RE.test(A || ''), `${A}; ${(r.stdout.match(/backup COMPLETE.*/) || [''])[0]}`);
  const mA = JSON.parse(sh(`cat /backups/backups/${A}/manifest.json`, 'cat manifest A').stdout);
  const comps = new Set(mA.files.map((f) => f.component));
  ok('T1', 'manifest records every component, schemas, migrations, app version, timestamps and id', ['postgres', 'sqlite', 'content-json', 'student-files', 'content-files'].every((c) => comps.has(c)) && mA.schema.postgresSchemas.join() === 'commerce,content,learning,p43_probe' && mA.schema.postgresMigrations.length === 10 && /* Phase 4.3: + 10_student_uuid */ mA.application.version && mA.startedAt && mA.completedAt && mA.backupId === A,
    `components ${[...comps].join(',')}; schemas ${mA.schema.postgresSchemas.join(',')}; migrations ${mA.schema.postgresMigrations.length}; tables ${mA.schema.postgresTables.length}`);
  ok('T1', 'no orphan user references between PostgreSQL / student JSON and the SQLite accounts', !mA.warnings.some((w) => /without a SQLite account/.test(w)), JSON.stringify(mA.warnings));
  const capturedPaths = new Set(mA.files.map((f) => f.path.replace(/^data\//, '')));
  ok('T1', 'temporary / probe files and build artefacts are not captured', !capturedPaths.has('data/courses.json.tmp.4242.deadbeef') && !capturedPaths.has('storage/documents/.write-probe-p43') && ![...capturedPaths].some((p) => /node_modules|\.next\//.test(p)));
  ok('T1', 'every capturable live file is in the backup', Object.keys(capturable(liveFiles)).every((k) => capturedPaths.has(k)), `${capturedPaths.size} files`);
  ok('T1', 'uploaded documents, course uploads and doubt attachments are captured', ['storage/documents/p43-synthetic-handout.pdf', 'storage/documents/p43-synthetic-formulas.pdf', 'uploads/courses/p43-synthetic-cover.png'].every((p) => capturedPaths.has(p)) && [...capturedPaths].filter((p) => p.startsWith('storage/doubt_attachments/')).length === 2);

  // ---------------------------------------------------------------- T2/T3 hot backup under concurrent writes (encrypted)
  console.log('\n== T2/T3 hot backup while PostgreSQL and SQLite are being written (encrypted, protected)');
  r = dc(['up', '-d', '--wait', 'app'], { label: 'restart app' });
  const pgWriter = dcBg(['exec', '-T', '-e', 'PGPASSWORD', 'postgres', 'psql', '-X', '-U', 'tenq_app', '-d', 'tenq', '-c', 'CALL p43_probe.churn(40)'], 'pg writer');
  const loginChurn = dcBg(['run', '--rm', '-T', '-e', 'SEED_MODE=churn', '-e', `SEED_CREDS=${JSON.stringify(creds)}`, '-e', 'CHURN_SECONDS=40', 'payu-stub'], 'sqlite churn');
  await new Promise((res) => setTimeout(res, 6000));
  const bPromise = dcBg(['run', '--rm', '--no-deps', '-T', '-e', `BACKUP_ENCRYPTION_KEY_FILE=${ENC.BACKUP_ENCRYPTION_KEY_FILE}`, 'backup', 'backup', '--tier', 'manual', '--protect', '--label', 'p43-hot-encrypted'], 'backup hot');
  const rb = await bPromise; const [rw, rc] = await Promise.all([pgWriter, loginChurn]);
  const B = kv(rb.stdout, 'BACKUP_ID');
  ok('T2', 'hot encrypted backup completes while writers are active', rb.status === 0 && TOOL.ID_RE.test(B || ''), `${B}; pg writer exit ${rw.status}; login churn ${(rc.stdout.match(/CHURN_RESULT=.*/) || ['?'])[0]}`);
  const mB = JSON.parse(sh(`cat /backups/backups/${B}/manifest.json`, 'cat manifest B').stdout);
  const pa = mB.components.postgres.rowCounts['p43_probe.a']; const pb = mB.components.postgres.rowCounts['p43_probe.b'];
  const liveA = +psql('postgres', 'tenq', 'SELECT count(*) FROM p43_probe.a');
  ok('T2', 'PostgreSQL snapshot is transactionally consistent (paired rows equal in the dump; writer continued after the snapshot)', pa > 0 && pa === pb && liveA > pa, `dump a=${pa} b=${pb}; live a after=${liveA}`);
  const sqB = mB.components.sqlite['database/10q_auth_dev.db'];
  ok('T3', 'SQLite captured with the online backup API during concurrent logins (integrity verified at capture)', sqB && sqB.rowCounts.user_sessions > liveSqlite.tables.user_sessions.split(':')[0] * 1 && !/integrity/.test(rb.stderr), `user_sessions in hot backup ${sqB && sqB.rowCounts.user_sessions} (cold ${liveSqlite.tables.user_sessions.split(':')[0]})`);
  ok('T2', 'encrypted backup: AES-256-GCM, key id recorded, payload unreadable without the key', mB.encryption.algorithm.startsWith('AES-256-GCM') && /^[0-9a-f]{16}$/.test(mB.encryption.keyId) && mB.files.every((f) => f.stored.endsWith('.enc')) && sh(`grep -rl 'p43.alpha' /backups/backups/${B}/payload; true`, 'grep enc').stdout.trim() === '' && sh(`grep -rl 'p43.alpha' /backups/backups/${A}/payload; true`, 'grep plain').stdout.trim() !== '');
  ok('T2', 'protected marker written for the protected backup', sh(`test -f /backups/backups/${B}/PROTECTED && echo yes`, 'protected?').stdout.trim() === 'yes');

  // ---------------------------------------------------------------- T6 checksum validation
  console.log('\n== T6 checksum validation');
  r = tool(['verify', '--backup', A]); ok('T6', 'verify: plaintext backup OK (manifest, SHA256SUMS, COMPLETE, every file)', r.status === 0 && /VERIFY_OK/.test(r.stdout), (r.stdout.match(/verify .*/) || [''])[0]);
  r = tool(['verify', '--backup', B], { env: ENC }); ok('T6', 'verify: encrypted backup OK (incl. manifest HMAC with the key)', r.status === 0 && /VERIFY_OK/.test(r.stdout), (r.stdout.match(/verify .*/) || [''])[0]);
  r = sh(`cd /backups/backups/${A} && sha256sum -c SHA256SUMS`, 'sha256sum -c'); ok('T6', 'independent check: sha256sum -c SHA256SUMS passes with standard tools', r.status === 0 && !/FAILED/.test(r.stdout), `${(r.stdout.match(/: OK/g) || []).length} OK lines`);
  r = tool(['verify', '--backup', B]); ok('T6', 'encrypted backup cannot be verified/restored without the key (refused)', r.status === 2 && /Encryption key required/.test(r.stderr));
  r = tool(['verify', '--backup', B], { env: { BACKUP_ENCRYPTION_KEY_FILE: '/run/tenq-backup-keys/wrong.key' } }); ok('T6', 'wrong key detected (key id differs)', r.status === 3 && /key id differs/.test(r.stdout));
  r = tool(['status', '--deep']); ok('T6', 'status --deep without the key: UNHEALTHY (latest encrypted backup cannot be verified)', r.status === 4 && /could not be verified: Encryption key required/.test(r.stdout));
  r = tool(['status', '--deep'], { env: ENC }); ok('T6', 'status --deep: healthy, latest backup verified', r.status === 0 && /STATUS=OK/.test(r.stdout), (r.stdout.match(/STATUS=.*/) || [''])[0]);

  // ---------------------------------------------------------------- T7 corrupted backups
  console.log('\n== T7 corrupted-backup rejection');
  const copy = (src, name) => sh(`rm -rf /backups/${name} && cp -a /backups/backups/${src} /backups/${name}`, `copy ${name}`);
  copy(A, 'tamper-byte'); sh(`f=$(ls /backups/tamper-byte/payload/data/storage/documents/*.pdf | head -1); printf 'X' | dd of="$f" bs=1 seek=20 conv=notrunc 2>/dev/null`, 'flip byte');
  r = tool(['verify', '--backup', '/backups/tamper-byte']); ok('T7', 'one flipped byte in a document is detected', r.status === 3 && /CORRUPTED \(checksum\)/.test(r.stdout));
  r = tool(['restore', '--backup', '/backups/tamper-byte', '--data-target', '/content-restore/t7', '--pg-target-db', 'tenq_t7'], { env: RESTORE_PG });
  ok('T7', 'restore of a corrupted backup refused; nothing written; no database created', r.status === 2 && /failed verification/.test(r.stderr) && sh('ls -A /content-restore', 'ls').stdout.trim() === '' && psql('postgres-restore', 'tenq_bootstrap', "SELECT count(*) FROM pg_database WHERE datname='tenq_t7'") === '0');
  copy(A, 'tamper-dump'); sh(`truncate -s -100 /backups/tamper-dump/payload/postgres/database.dump`, 'truncate dump');
  r = tool(['verify', '--backup', '/backups/tamper-dump']); ok('T7', 'truncated PostgreSQL dump is detected (size)', r.status === 3 && /CORRUPTED \(size\)/.test(r.stdout));
  copy(A, 'tamper-manifest'); sh(`sed -i 's/"bytes": \\([0-9]\\)/"bytes": 9\\1/' /backups/tamper-manifest/manifest.json`, 'edit manifest');
  r = tool(['verify', '--backup', '/backups/tamper-manifest']); ok('T7', 'edited manifest is detected (COMPLETE / SHA256SUMS mismatch)', r.status === 3 && /manifest\.json (does not match|checksum mismatch)/.test(r.stdout));
  copy(B, 'tamper-hmac'); sh(`cd /backups/tamper-hmac && sed -i 's/"label": "p43-hot-encrypted"/"label": "p43-hot-forged"/' manifest.json && m=$(sha256sum manifest.json | cut -d' ' -f1) && sed -i "s/^[0-9a-f]*  manifest.json$/$m  manifest.json/" SHA256SUMS && s=$(sha256sum SHA256SUMS | cut -d' ' -f1) && node -e "const f='COMPLETE',fs=require('fs');const c=JSON.parse(fs.readFileSync(f));c.manifestSha256='$m';c.sumsSha256='$s';fs.writeFileSync(f,JSON.stringify(c)+'\\n')"`, 'forge manifest');
  r = tool(['verify', '--backup', '/backups/tamper-hmac'], { env: ENC }); ok('T7', 'consistently forged manifest (checksums recomputed) is still detected by the HMAC', r.status === 3 && /HMAC\) failed/.test(r.stdout));
  copy(B, 'tamper-enc'); sh(`f=$(ls /backups/tamper-enc/payload/data/database/*.enc); printf 'Z' | dd of="$f" bs=1 seek=100 conv=notrunc 2>/dev/null`, 'flip enc byte');
  r = tool(['restore', '--backup', '/backups/tamper-enc', '--data-target', '/content-restore/t7b', '--pg-target-db', 'tenq_t7b'], { env: { ...RESTORE_PG, ...ENC } });
  ok('T7', 'corrupted encrypted file refused before any restore', r.status === 2 && /failed verification/.test(r.stderr) && sh('ls -A /content-restore', 'ls').stdout.trim() === '');

  // ---------------------------------------------------------------- T8 incomplete backups
  console.log('\n== T8 incomplete-backup rejection');
  copy(A, 'incomplete-marker'); sh('rm /backups/incomplete-marker/COMPLETE', 'rm COMPLETE');
  r = tool(['verify', '--backup', '/backups/incomplete-marker']); ok('T8', 'missing COMPLETE marker = INCOMPLETE', r.status === 3 && /INCOMPLETE: COMPLETE marker missing/.test(r.stdout));
  copy(A, 'incomplete-file'); sh('rm /backups/incomplete-file/payload/data/database/10q_auth_dev.db', 'rm sqlite');
  r = tool(['verify', '--backup', '/backups/incomplete-file']); ok('T8', 'missing SQLite file = MISSING', r.status === 3 && /MISSING: payload\/data\/database\/10q_auth_dev\.db/.test(r.stdout));
  r = tool(['restore', '--backup', '/backups/incomplete-file', '--data-target', '/content-restore/t8', '--pg-target-db', 'tenq_t8'], { env: RESTORE_PG });
  ok('T8', 'restore of an incomplete backup refused', r.status === 2 && /failed verification/.test(r.stderr) && sh('ls -A /content-restore', 'ls').stdout.trim() === '');
  copy(A, 'incomplete-component'); nodeIn(`const fs=require('fs');const d='/backups/incomplete-component';const m=JSON.parse(fs.readFileSync(d+'/manifest.json'));m.files=m.files.filter(f=>f.component!=='sqlite');fs.writeFileSync(d+'/manifest.json',JSON.stringify(m));`, [], 'drop component');
  r = tool(['verify', '--backup', '/backups/incomplete-component']); ok('T8', 'backup lacking a required component (SQLite accounts) = INCOMPLETE', r.status === 3 && /INCOMPLETE: component sqlite missing/.test(r.stdout));
  copy(A, 'future-schema'); nodeIn(`const fs=require('fs');const d='/backups/future-schema';const m=JSON.parse(fs.readFileSync(d+'/manifest.json'));m.schema.postgresMigrations.push('10_future_migration');fs.writeFileSync(d+'/manifest.json',JSON.stringify(m));`, [], 'future schema');
  r = tool(['verify', '--backup', '/backups/future-schema']); ok('T8', 'backup from a newer schema version = INCOMPATIBLE', r.status === 3 && /INCOMPATIBLE: backup has schema migrations unknown/.test(r.stdout));

  // ---------------------------------------------------------------- refusals of unsafe restore requests
  console.log('\n== Restore safety refusals');
  r = tool(['restore', '--backup', A, '--data-target', '/content-restore/x', '--pg-target-db', 'tenq_x', '--components', 'sqlite'], { env: RESTORE_PG });
  ok('SAFE', 'identity-partial restore (SQLite accounts without PostgreSQL) refused', r.status === 2 && /can only be restored together/.test(r.stderr));
  r = tool(['restore', '--backup', A, '--data-target', '/content-restore/x', '--pg-target-db', 'tenq_x', '--components', 'postgres'], { env: RESTORE_PG });
  ok('SAFE', 'financial-only restore (PostgreSQL without accounts) refused', r.status === 2 && /can only be restored together/.test(r.stderr));
  r = tool(['restore', '--backup', A, '--pg-target-db', 'tenq_x'], { env: RESTORE_PG }); ok('SAFE', 'restore without an explicit data target refused', r.status === 2 && /--data-target/.test(r.stderr));
  r = tool(['restore', '--backup', A, '--data-target', '/data', '--pg-target-db', 'tenq_x'], { env: RESTORE_PG }); ok('SAFE', 'restore onto the live data directory refused without --replace', r.status === 2 && /live data directory/.test(r.stderr));
  r = tool(['restore', '--backup', A, '--data-target', '/content-restore/x', '--pg-target-db', 'tenq'], { env: {} });
  ok('SAFE', 'restore into the existing (live) database refused', r.status === 2 && /already exists/.test(r.stderr));
  r = tool(['restore', '--backup', A, '--data-target', '/content-restore/x', '--pg-target-db', 'Tenq; DROP'], { env: RESTORE_PG }); ok('SAFE', 'unsafe database identifier refused', r.status === 2);

  // ---------------------------------------------------------------- T9 dry run
  console.log('\n== T9 dry run');
  r = tool(['restore', '--backup', A, '--data-target', '/restore', '--pg-target-db', 'tenq', '--dry-run', '--report', '/backups/reports/p43-dry-run.json'], { env: RESTORE_PG });
  const dryReport = JSON.parse(sh('cat /backups/reports/p43-dry-run.json', 'cat dry').stdout || '{}');
  ok('T9', 'dry run verifies and plans, writes nothing (target empty, database not created), report written', r.status === 0 && /RESTORE_RESULT=DRY_RUN_OK/.test(r.stdout) && sh('ls -A /restore', 'ls').stdout.trim() === '' && psql('postgres-restore', 'tenq_bootstrap', "SELECT count(*) FROM pg_database WHERE datname='tenq'") === '0' && dryReport.result === 'DRY_RUN_OK',
    (r.stdout.match(/plan: .*/) || [''])[0]);

  // ---------------------------------------------------------------- T10 full restore into isolated environment
  console.log('\n== T10 full restore into a NEW volume + SEPARATE PostgreSQL server');
  r = tool(['restore', '--backup', A, '--data-target', '/restore', '--pg-target-db', 'tenq', '--report', '/backups/reports/p43-restore-A.json'], { env: RESTORE_PG });
  const repA = JSON.parse(sh('cat /backups/reports/p43-restore-A.json', 'cat rep').stdout || '{}');
  ok('T10', 'full restore completed and self-verified (checksums, row counts, migrations, SQLite integrity, JSON records)', r.status === 0 && repA.result === 'RESTORED_AND_VERIFIED', JSON.stringify(repA.checks || {}).slice(0, 300));
  r = tool(['restore', '--backup', B, '--data-target', '/content-restore/hot', '--pg-target-db', 'tenq_hot'], { env: { ...RESTORE_PG, ...ENC } });
  ok('T10', 'encrypted hot backup restores into another new database and directory', r.status === 0 && /RESTORE_RESULT=RESTORED_AND_VERIFIED/.test(r.stdout));
  const hotA = +psql('postgres-restore', 'tenq_hot', 'SELECT count(*) FROM p43_probe.a'); const hotB = +psql('postgres-restore', 'tenq_hot', 'SELECT count(*) FROM p43_probe.b');
  ok('T2', 'restored hot snapshot: paired rows still equal (no torn transaction)', hotA === hotB && hotA === pa, `a=${hotA} b=${hotB}`);
  const hotSq = sqliteFacts('/content-restore/hot/database/10q_auth_dev.db');
  ok('T3', 'restored hot SQLite: integrity_check ok, row counts equal to the manifest', hotSq.integrity === 'ok' && Object.entries(sqB.rowCounts).every(([t, n]) => +hotSq.tables[t].split(':')[0] === n));

  // ---------------------------------------------------------------- T4/T5/T11 before/after comparison
  console.log('\n== T4/T5/T11 before/after counts and checksums');
  const resPg = pgFacts('postgres-restore', 'tenq');
  const pgDiff = diffMaps(livePg, resPg);
  ok('T11', 'PostgreSQL: every table identical (row count + md5 of all rows) between source and restore', pgDiff.length === 0 && Object.keys(livePg).length >= 35, `${Object.keys(livePg).length} tables compared; ${pgDiff.slice(0, 3).join('; ')}`);
  const resSqlite = sqliteFacts('/restore/database/10q_auth_dev.db');
  ok('T11', 'SQLite: integrity ok; every table identical (row count + hash of all rows)', resSqlite.integrity === 'ok' && diffMaps(liveSqlite.tables, resSqlite.tables).length === 0, JSON.stringify(resSqlite.tables));
  const resFiles = fileFacts('/restore');
  // SQLite files are compared by content (row hashes above), not bytes: the online backup API rewrites header counters.
  const noDb = (m) => Object.fromEntries(Object.entries(m).filter(([k]) => !k.startsWith('database/')));
  const fileDiff = diffMaps(noDb(capturable(liveFiles)), noDb(resFiles));
  const jsonN = Object.keys(resFiles).filter((k) => /^(data\/)?[^/]+\.json$/.test(k)).length;
  ok('T4', 'JSON stores restored byte-identical (content + student JSON)', jsonN >= 15 && Object.keys(capturable(liveFiles)).filter((k) => k.endsWith('.json')).every((k) => resFiles[k] === liveFiles[k]), `${jsonN} JSON files`);
  ok('T5', 'documents, course uploads and doubt attachments restored byte-identical', ['storage/documents/p43-synthetic-handout.pdf', 'storage/documents/p43-synthetic-formulas.pdf', 'uploads/courses/p43-synthetic-cover.png'].every((k) => resFiles[k] && resFiles[k] === liveFiles[k]) && Object.keys(resFiles).filter((k) => k.startsWith('storage/doubt_attachments/')).every((k) => resFiles[k] === liveFiles[k]) && Object.keys(resFiles).filter((k) => k.startsWith('storage/doubt_attachments/')).length === 2);
  ok('T11', 'file set: restored == captured live files exactly (nothing missing, nothing extra, excluded temp files absent; SQLite compared by rows)', fileDiff.length === 0 && Object.keys(resFiles).includes('database/10q_auth_dev.db') && !resFiles['data/courses.json.tmp.4242.deadbeef'], `${Object.keys(resFiles).length} files; ${fileDiff.slice(0, 3).join('; ')}`);
  const rel = (svc) => psql(svc, 'tenq', `SELECT count(*) FILTER (WHERE o.status='PAID' AND p.id IS NOT NULL AND e.id IS NOT NULL)||'/'||count(*) FILTER (WHERE o.status='PAID') FROM commerce.orders o LEFT JOIN commerce.payments p ON p.order_id=o.id LEFT JOIN commerce.enrollments e ON e.order_id=o.id`);
  ok('T11', 'relationships intact after restore: every PAID order still has its payment and enrolment', rel('postgres') === rel('postgres-restore') && /^3\/3$/.test(rel('postgres-restore')), rel('postgres-restore'));

  // ---------------------------------------------------------------- T12 application on the restored environment
  console.log('\n== T12 application start + health + login on the restored environment');
  r = dc(['--profile', 'restored', 'up', '-d', '--wait', 'app-restored'], { label: 'up app-restored' });
  ok('T12', 'application starts on the restored volume + database and becomes healthy (/api/health/ready)', r.status === 0, r.status === 0 ? 'healthy' : r.stderr.slice(-400));
  r = dc(['run', '--rm', '-T', '-e', 'SEED_MODE=probe', '-e', 'APP_BASE=http://app-restored:3000', '-e', `SEED_CREDS=${JSON.stringify(creds)}`, 'payu-stub'], { label: 'probe restored' });
  const probe = JSON.parse(kv(r.stdout, 'PROBE_RESULT') || 'null');
  fs.writeFileSync(path.join(P43, 'probe-restored.json'), JSON.stringify(probe, null, 1));
  const byEmail = (e) => probe && probe.users.find((u) => u.email.startsWith(`p43.${e}.`));
  ok('T12', 'every synthetic student logs in on the restored platform and sees only their own identity', probe && probe.users.length === 5 && probe.users.every((u) => u.login === 200 && u.me === true), probe && JSON.stringify(probe.users.map((u) => [u.login, u.me])));
  ok('T12', 'restored entitlements and learning data visible to the right students (alpha: course 2 + doubt + notes; gamma: no access)', probe && byEmail('alpha').doubts === 1 && byEmail('alpha').notes === 2 && byEmail('beta').doubts === 1 && byEmail('gamma').doubts === 0,
    probe && JSON.stringify(probe.users.map((u) => ({ e: u.email.split('.')[1], courses: u.courseIds, d: u.doubts, n: u.notes }))));
  ok('T12', 'wrong password still refused on the restored platform', probe && [400, 401].includes(probe.wrongPassword), String(probe && probe.wrongPassword));

  // ---------------------------------------------------------------- destructive replace (disposable restored env only)
  console.log('\n== Destructive restore safeguards (on the DISPOSABLE restored environment only)');
  const sessBefore = sqliteFacts('/restore/database/10q_auth_dev.db').tables.user_sessions;
  r = tool(['restore', '--backup', A, '--data-target', '/restore', '--pg-target-db', 'tenq'], { env: RESTORE_PG });
  ok('REPLACE', 'restore over an existing environment refused without --replace', r.status === 2 && /not empty/.test(r.stderr));
  r = tool(['restore', '--backup', A, '--data-target', '/restore', '--pg-target-db', 'tenq', '--replace', '--preserve-to', '/preserve', '--confirm', 'yes'], { env: RESTORE_PG });
  ok('REPLACE', '--replace without the exact backup id as confirmation refused', r.status === 2 && /requires --confirm/.test(r.stderr));
  r = tool(['restore', '--backup', A, '--data-target', '/restore', '--pg-target-db', 'tenq', '--replace', '--confirm', A], { env: RESTORE_PG });
  ok('REPLACE', '--replace without --preserve-to refused', r.status === 2 && /preserve-to/.test(r.stderr));
  // Deterministic "application connected" state: hold one session open on the target database.
  const holder = dcBg(['exec', '-T', '-e', 'PGPASSWORD', 'postgres-restore', 'psql', '-X', '-U', 'tenq_app', '-d', 'tenq', '-c', 'SELECT pg_sleep(25)'], 'hold connection');
  await new Promise((res) => setTimeout(res, 3000));
  r = tool(['restore', '--backup', A, '--data-target', '/restore', '--pg-target-db', 'tenq', '--replace', '--preserve-to', '/preserve', '--confirm', A], { env: RESTORE_PG });
  await holder;
  ok('REPLACE', '--replace refused while the application is connected to the target database', r.status === 2 && /active connection/.test(r.stderr) && sh('ls -A /preserve', 'ls').stdout.trim() === '');
  dc(['--profile', 'restored', 'stop', 'app-restored'], { label: 'stop app-restored' });
  r = tool(['restore', '--backup', A, '--data-target', '/restore', '--pg-target-db', 'tenq', '--replace', '--preserve-to', '/preserve', '--confirm', A, '--report', '/backups/reports/p43-replace.json'], { env: RESTORE_PG });
  const rep = JSON.parse(sh('cat /backups/reports/p43-replace.json', 'cat rep').stdout || '{}');
  const keptDb = rep.checks && rep.checks.preservedDatabase;
  const preservedSess = sqliteFacts('/preserve/database/10q_auth_dev.db').tables.user_sessions;
  const afterSess = sqliteFacts('/restore/database/10q_auth_dev.db').tables.user_sessions;
  ok('REPLACE', 'confirmed replace: previous data preserved first (directory moved, database renamed), then restored and verified', r.status === 0 && rep.result === 'RESTORED_AND_VERIFIED' && /^tenq_pre_restore_\d{14}$/.test(keptDb || '') && psql('postgres-restore', 'tenq_bootstrap', `SELECT count(*) FROM pg_database WHERE datname='${keptDb}'`) === '1' && preservedSess === sessBefore && afterSess === liveSqlite.tables.user_sessions,
    `preserved db ${keptDb}; sessions preserved ${preservedSess} / restored ${afterSess}`);
  r = dc(['--profile', 'restored', 'up', '-d', '--wait', 'app-restored'], { label: 'up app-restored 2' });
  ok('REPLACE', 'application healthy again after the replace', r.status === 0);
  dc(['--profile', 'restored', 'stop', 'app-restored'], { label: 'stop app-restored 2' });

  // ---------------------------------------------------------------- content-only restore
  r = tool(['restore', '--backup', A, '--data-target', '/content-restore/content-only', '--components', 'content']);
  const co = fileFacts('/content-restore/content-only');
  ok('SAFE', 'content-only restore brings back content JSON + content files and NO identity/student data', r.status === 0 && /RESTORED_AND_VERIFIED/.test(r.stdout) && !co['database/10q_auth_dev.db'] && !Object.keys(co).some((k) => k.startsWith('storage/doubt_attachments/') || /test-attempts\.json|doubts\.json/.test(k)) && co['data/courses.json'] === liveFiles['data/courses.json'], `${Object.keys(co).length} files`);

  r = tool(['restore', '--backup', A, '--data-target', '/restore', '--components', 'content', '--replace', '--preserve-to', '/preserve/content', '--confirm', A]);
  ok('SAFE', 'content-only restore can never --replace a directory (would strip accounts / student data)', r.status === 2 && /not allowed with --components content/.test(r.stderr) && sqliteFacts('/restore/database/10q_auth_dev.db').integrity === 'ok');

  // ---------------------------------------------------------------- T13 interruption and recovery
  console.log('\n== T13 backup interruption and recovery');
  for (const at of ['after-postgres', 'after-sqlite', 'before-complete']) {
    r = tool(['backup'], { env: { TENQ_BACKUP_TEST_FAIL_AT: at } });
    ok('T13', `interruption ${at}: backup fails, nothing appears in backups/, lock released`, r.status === 1 && /backup FAILED/.test(r.stdout) && sh('test -e /backups/.backup.lock && echo LOCKED; true', 'lock?').stdout.trim() === '');
  }
  const partial = sh('ls /backups/.staging', 'ls staging').stdout.trim().split('\n').filter(Boolean);
  r = tool(['status']); ok('T13', 'status reports the incomplete backups as UNHEALTHY (exit 4)', r.status === 4 && /incomplete backup\(s\) in staging/.test(r.stdout), `${partial.length} partial(s)`);
  r = tool(['verify', '--backup', `/backups/.staging/${partial[0]}`]); ok('T13', 'a partial (staging) backup never verifies', r.status === 3 && /INCOMPLETE: backup is still in staging/.test(r.stdout));
  r = tool(['restore', '--backup', `/backups/.staging/${partial[0]}`, '--data-target', '/content-restore/t13', '--pg-target-db', 'tenq_t13'], { env: RESTORE_PG }); ok('T13', 'a partial backup can never be restored', r.status === 2);
  sh(`printf '{"pid":1,"host":"x","at":"${new Date().toISOString()}"}' > /backups/.backup.lock`, 'fresh lock');
  r = tool(['backup']); ok('T13', 'a concurrent (locked) backup is refused', r.status === 2 && /holds the lock/.test(r.stderr));
  r = tool(['backup', '--break-stale-lock']); ok('T13', 'a recent lock is not broken even with --break-stale-lock', r.status === 2);
  sh(`printf '{"pid":1,"host":"x","at":"2026-01-01T00:00:00.000Z"}' > /backups/.backup.lock`, 'stale lock');
  r = tool(['backup', '--break-stale-lock', '--label', 'p43-after-interruption']); const C = kv(r.stdout, 'BACKUP_ID');
  ok('T13', 'recovery: next backup (breaking the stale lock) completes and verifies', r.status === 0 && C && tool(['verify', '--backup', C]).status === 0, C);
  r = tool(['status']); ok('T13', 'status lists the complete backups and still flags the kept partials', /COMPLETE/.test(r.stdout) && r.status === 4);

  // ---------------------------------------------------------------- T14 retention
  console.log('\n== T14 retention');
  // Unit: explicit plan.
  const d = (s) => ({ id: `tenq-${s.replace(/\D/g, '').slice(0, 8)}T010000Z-aaaaaa`, completedAt: s, complete: true, protected: false });
  const unit = [d('2026-12-08T01:00:00Z'), d('2026-12-07T01:00:00Z'), d('2026-11-01T01:00:00Z'), { ...d('2025-01-05T01:00:00Z'), protected: true }, d('2025-01-04T01:00:00Z'), { ...d('2024-06-01T01:00:00Z'), complete: false }];
  const plan = TOOL.retentionPlan(unit, { daily: 1, weekly: 1, monthly: 2 });
  const keepIds = plan.filter((x) => x.keep).map((x) => x.completedAt.slice(0, 10));
  ok('T14', 'retention plan (daily 1 / weekly 1 / monthly 2): newest + monthly kept, protected and incomplete kept, expired deleted', JSON.stringify(keepIds) === JSON.stringify(['2026-12-08', '2026-11-01', '2025-01-05', '2024-06-01']), JSON.stringify(plan.map((x) => [x.completedAt.slice(0, 10), x.keep, x.reason])));
  // Integration: synthetic dated backups in the real backup root.
  const gen = `const fs=require('fs');const out=[];const mk=(t,o={})=>{const id='tenq-'+t.toISOString().replace(/[-:]/g,'').replace(/\\.\\d+Z$/,'Z')+'-'+(o.p?'bbbbbb':o.inc?'cccccc':'aaaaaa');const dd='/backups/backups/'+id;fs.mkdirSync(dd+'/payload',{recursive:true});fs.writeFileSync(dd+'/manifest.json',JSON.stringify({format:1,backupId:id,completedAt:t.toISOString(),totals:{bytes:1}}));if(!o.inc)fs.writeFileSync(dd+'/COMPLETE','{}');if(o.p)fs.writeFileSync(dd+'/PROTECTED','x');out.push(id);};const now=Date.parse('2026-12-07T02:00:00Z');for(let i=0;i<40;i++)mk(new Date(now-i*864e5));for(let m=2;m<=18;m++)mk(new Date(Date.UTC(2026,11-m,15,2)));mk(new Date(Date.UTC(2024,0,10,2)),{p:1});mk(new Date(Date.UTC(2023,5,10,2)),{p:1});mk(new Date(Date.UTC(2024,2,10,2)),{inc:1});console.log('GEN='+out.length);`;
  r = nodeIn(gen, [], 'gen fake backups'); const genN = +kv(r.stdout, 'GEN');
  const listIds = () => sh('ls /backups/backups', 'ls backups').stdout.trim().split('\n').filter(Boolean);
  const before = listIds(); const staged = sh('ls /backups/.staging', 'ls staging').stdout.trim();
  r = tool(['prune']); const delLines = r.stdout.split('\n').filter((l) => l.startsWith('DELETE')).map((l) => l.split(/\s+/)[1]);
  ok('T14', 'prune without --apply is a dry run (nothing deleted)', r.status === 0 && /DRY RUN/.test(r.stdout) && listIds().length === before.length, `${delLines.length} would be deleted of ${before.length}`);
  r = tool(['prune', '--apply']); const after = listIds();
  const gone = before.filter((x) => !after.includes(x));
  const protectedIds = before.filter((x) => /-bbbbbb$/.test(x)).concat(B);
  ok('T14', 'prune --apply deletes exactly the planned expired backups', r.status === 0 && gone.length === delLines.length && gone.every((x) => delLines.includes(x)) && gone.length > 0, `deleted ${gone.length}, kept ${after.length}`);
  ok('T14', 'protected backups (incl. the protected real backup) are never deleted', protectedIds.every((x) => after.includes(x)), protectedIds.join(','));
  ok('T14', 'incomplete backups and staging partials are never deleted', after.some((x) => /-cccccc$/.test(x)) && sh('ls /backups/.staging', 'ls staging').stdout.trim() === staged);
  const completeAfter = after.filter((x) => !/-cccccc$/.test(x));
  const days = new Set(completeAfter.map((x) => x.slice(5, 13)));
  ok('T14', 'kept set matches policy: newest per day for 7 days, per week for 5 weeks, per month for 12 months, + protected', completeAfter.length <= 7 + 5 + 12 + protectedIds.length && [...days].length >= 7 && after.includes(C), `${completeAfter.length} complete kept (generated ${genN})`);
  r = tool(['verify', '--backup', B], { env: ENC }); ok('T14', 'protected real backup still verifies after pruning', r.status === 0);
  ok('T14', 'tamper / test copies outside backups/ untouched by prune', sh('ls -d /backups/tamper-byte /backups/incomplete-marker', 'ls tamper').status === 0);

  // ---------------------------------------------------------------- consistency of KNOWN_MIGRATIONS + secret hygiene
  console.log('\n== Migration registry + secret hygiene');
  const dbts = fs.readFileSync(path.join(ROOT, 'frontend', 'lib', 'commerce', 'db.ts'), 'utf8');
  const appMigs = [...dbts.matchAll(/version:\s*'(\d\d_[a-z0-9_]+)'/g)].map((m) => m[1]);
  ok('META', 'tool KNOWN_MIGRATIONS equals the application migration registry (frontend/lib/commerce/db.ts)', JSON.stringify(appMigs) === JSON.stringify(TOOL.KNOWN_MIGRATIONS), appMigs.join(','));
  const meta = sh('for f in /backups/backups/*/manifest.json /backups/backups/*/COMPLETE /backups/backups/*/SHA256SUMS /backups/reports/*.json; do cat "$f"; echo; done', 'cat all meta').stdout;
  const logs = fs.readdirSync(LOGDIR).map((f) => fs.readFileSync(path.join(LOGDIR, f), 'utf8')).join('\n');
  const leaks = Object.entries(SECRETS).filter(([, v]) => meta.includes(v) || logs.includes(v)).map(([k]) => k);
  ok('META', 'no password, JWT secret, PayU key/salt, internal secret or encryption key in any manifest, report or tool log', leaks.length === 0 && meta.length > 1000, leaks.length ? `LEAKED: ${leaks.join(',')}` : `${meta.length} bytes of manifests/reports and ${logs.length} bytes of logs scanned`);
  ok('META', 'manifests record only host / database name / sslmode for PostgreSQL (no user, no password)', JSON.stringify(mA.source) === JSON.stringify({ dataDir: '/data', postgres: { host: 'postgres', database: 'tenq', sslmode: 'verify-full' } }), JSON.stringify(mA.source));
}

main().catch((e) => { fail++; console.log(`  FAIL [FATAL] ${e.message}`); }).finally(() => {
  fs.writeFileSync(path.join(P43, 'results.json'), JSON.stringify({ project: PROJ, pass, fail, results }, null, 1));
  if (!KEEP) { const r = dc(['--profile', 'restored', '--profile', 'seed', '--profile', 'tools', 'down', '-v', '--remove-orphans'], { label: 'down' }); console.log(`\nDisposable stack removed (docker compose down -v): exit ${r.status}`); }
  else console.log(`\n--keep: stack ${PROJ} left running; remove with: docker compose -f ${COMPOSE} --project-name ${PROJ} --profile restored --profile seed --profile tools down -v`);
  // Synthetic secrets are not kept on disk after the run.
  for (const f of ['postgres.env', 'postgres-restore.env', 'app.env', 'app-restored.env', 'keys/backup.key', 'keys/wrong.key', 'tls/ca.key', 'tls/server.key', 'tls-restore/ca.key', 'tls-restore/server.key']) { try { fs.rmSync(path.join(P43, f), { force: true }); } catch {} }
  console.log(`Evidence (logs, results.json): ${P43}`);
  console.log(`\nPhase 4.3 backup/DR: ${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
});
