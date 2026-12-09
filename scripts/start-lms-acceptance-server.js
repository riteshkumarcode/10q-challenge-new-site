#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — WS12: start the production standalone build against the NEW acceptance env
//
//   WS12_PG_URL=postgresql://...@127.0.0.1:<port>/lmsacc_<name> \
//     node scripts/start-lms-acceptance-server.js --env <dir created by prepare-lms-acceptance-env.js>
//
// NODE_ENV=production, real PostgreSQL (disposable lmsacc_* database), DATA_STORE_DIR = <env>/store,
// working directory = <env>/runtime (outside the application), TRUST_PROXY_HOPS=0 (direct, no proxy).
// No e-mail provider is configured (deliveries are reported NOT_CONFIGURED, never claimed as sent).
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const i = process.argv.indexOf('--env');
const envDir = i >= 0 ? path.resolve(process.argv[i + 1]) : null;
if (!envDir || !fs.existsSync(path.join(envDir, 'env.json'))) { console.error('[GUARD] --env <acceptance env dir> is required'); process.exit(2); }
const cfg = JSON.parse(fs.readFileSync(path.join(envDir, 'env.json'), 'utf8'));
const pg = process.env.WS12_PG_URL || '';
let u; try { u = new URL(pg); } catch { console.error('[GUARD] WS12_PG_URL required'); process.exit(2); }
if (!['127.0.0.1', 'localhost'].includes(u.hostname) || u.pathname.slice(1) !== cfg.database) { console.error('[GUARD] WS12_PG_URL must be the local database recorded in env.json'); process.exit(2); }

const serverJs = path.join(REPO, 'standalone', 'server.js');
if (!fs.existsSync(serverJs)) { console.error('[GUARD] standalone build missing; run npm run build in frontend/'); process.exit(2); }
const runtime = path.join(envDir, 'runtime');
fs.mkdirSync(runtime, { recursive: true });

const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
  NODE_ENV: 'production', PORT: String(cfg.port), HOSTNAME: '127.0.0.1',
  DATA_STORE_DIR: cfg.store, DATABASE_URL: pg,
  JWT_SECRET: fs.readFileSync(path.join(envDir, 'jwt.secret'), 'utf8').trim(),
  NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${cfg.port}`, APP_URL: `http://127.0.0.1:${cfg.port}`,
  TRUST_PROXY_HOPS: '0',
  PAYU_MERCHANT_KEY: 'ws12_acceptance_key', PAYU_MERCHANT_SALT: 'ws12_acceptance_salt', PAYU_ENV: 'test',
  // Phase 4.2: loopback production-mode rehearsal (startup gate accepts http://127.0.0.1 only with this flag).
  LOCAL_PRODUCTION_REHEARSAL: 'true',
  // Server-to-server verify_payment goes to a LOOPBACK stub run by the journey runner (the real PayU
  // endpoint needs merchant credentials; external, not available here).
  PAYU_POST_SERVICE_URL: 'http://127.0.0.1:47205/merchant/postservice.php?form=2',
};
// Phase 3.20: optional per-environment CRON_SECRET (<env>/cron.secret, generated, 0600, never printed).
// Without it every internal cron route stays fail-closed (500), which the journeys also verify.
if (fs.existsSync(path.join(envDir, 'cron.secret'))) env.CRON_SECRET = fs.readFileSync(path.join(envDir, 'cron.secret'), 'utf8').trim();
console.log(`[WS12] starting ${serverJs} on 127.0.0.1:${cfg.port} (NODE_ENV=production, store=${cfg.store}, db=${cfg.database})`);
const child = spawn(process.execPath, [serverJs], { cwd: runtime, env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
