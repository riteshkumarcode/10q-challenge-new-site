#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.17: PayU configuration readiness check (read-only, no network)
//
// Checks an environment (the current process env, or --env-file <file>) WITHOUT printing any
// secret: values are reported only as SET / MISSING / SANDBOX_DEFAULT / PLACEHOLDER and a length.
// It never contacts PayU, never initiates a payment and never enables live mode.
//
//   node scripts/check-payu-readiness.js [--env-file <file>] [--target development|acceptance|production]
// Exit code 0 = no blocking finding for the target; 1 = blocking findings (listed).
// ==============================================================================
'use strict';
const fs = require('fs');

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const target = (opt('--target') || 'production').toLowerCase();
let env = { ...process.env };
if (opt('--env-file')) {
  env = {};
  for (const line of fs.readFileSync(opt('--env-file'), 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const SANDBOX_KEY = 'gtKFFx';
const SANDBOX_SALT = '4R38IvwiV57FwVpsgOvTXBdLE4tHUXFW';
const PLACEHOLDERS = /^(YourPayU|changeme|xxx|todo|placeholder)/i;
const describe = (v, sandboxValue) => (!v ? 'MISSING' : v === sandboxValue ? 'SANDBOX_DEFAULT' : PLACEHOLDERS.test(v) ? 'PLACEHOLDER' : `SET (length ${v.length})`);
const findings = [];
const add = (level, item, detail) => findings.push({ level, item, detail });

const payuEnv = String(env.PAYU_ENV || '').toLowerCase();
const key = env.PAYU_MERCHANT_KEY || '', salt = env.PAYU_MERCHANT_SALT || '';
const appUrl = env.NEXT_PUBLIC_APP_URL || env.APP_URL || '';
const urls = { payment: env.PAYU_PAYMENT_URL || '', verify: env.PAYU_POST_SERVICE_URL || '' };

if (target === 'production') {
  if (payuEnv !== 'production') add('BLOCKING', 'PAYU_ENV', `is "${payuEnv || 'unset'}"; live payments need PAYU_ENV=production (owner action — not enabled by this project)`);
  for (const [name, v, sb] of [['PAYU_MERCHANT_KEY', key, SANDBOX_KEY], ['PAYU_MERCHANT_SALT', salt, SANDBOX_SALT]]) {
    const d = describe(v, sb);
    if (!d.startsWith('SET')) add('BLOCKING', name, `${d}: a live merchant ${name.endsWith('KEY') ? 'key' : 'salt'} from the PayU dashboard is required`);
  }
  if (urls.payment && /test\.payu\.in/.test(urls.payment)) add('BLOCKING', 'PAYU_PAYMENT_URL', 'points to the sandbox');
  if (urls.verify && /test\.payu\.in|127\.0\.0\.1|localhost/.test(urls.verify)) add('BLOCKING', 'PAYU_POST_SERVICE_URL', 'points to the sandbox or a local stub');
  if (!/^https:\/\//.test(appUrl)) add('BLOCKING', 'NEXT_PUBLIC_APP_URL', 'must be the public https origin (used for surl/furl callback URLs)');
  if (env.NODE_ENV !== 'production') add('BLOCKING', 'NODE_ENV', 'must be production');
  if (!env.CRON_SECRET || env.CRON_SECRET.length < 32) add('BLOCKING', 'CRON_SECRET', 'needed by the pending-order expiry and notification dispatch jobs (>= 32 chars)');
  if (env.TEST_DATABASE_MODE) add('BLOCKING', 'TEST_DATABASE_MODE', 'must not be set in production');
} else {
  if (payuEnv === 'production') add('BLOCKING', 'PAYU_ENV', `production PayU is not allowed for the ${target} environment`);
  if (key && key !== SANDBOX_KEY && target === 'acceptance' && !/test\.payu\.in|127\.0\.0\.1|localhost/.test(urls.verify || 'test.payu.in')) add('BLOCKING', 'PAYU_POST_SERVICE_URL', 'acceptance must verify against the sandbox or the local verify stub');
  if (!key) add('INFO', 'PAYU_MERCHANT_KEY', 'unset: the sandbox test key is used (sandbox only)');
}
if (appUrl && !/^https?:\/\/[^/]+$/.test(appUrl.replace(/\/$/, ''))) add('WARN', 'NEXT_PUBLIC_APP_URL', 'should be an origin without a path');

const report = {
  target,
  configuration: {
    PAYU_ENV: payuEnv || 'unset',
    PAYU_MERCHANT_KEY: describe(key, SANDBOX_KEY),
    PAYU_MERCHANT_SALT: describe(salt, SANDBOX_SALT),
    PAYU_PAYMENT_URL: urls.payment ? new URL(urls.payment).host : 'default (env-dependent)',
    PAYU_POST_SERVICE_URL: urls.verify ? new URL(urls.verify).host : 'default (env-dependent)',
    callbackUrl: appUrl ? `${appUrl.replace(/\/$/, '')}/api/payment/payu-callback` : 'unknown (NEXT_PUBLIC_APP_URL unset)',
  },
  codeControls: [
    'request hash sha512(key|txnid|amount|productinfo|firstname|email|udf1..udf10|salt) — lib/commerce/payu.ts generatePaymentHash',
    'callback reverse-hash check (with additionalCharges variant) — verifyCallbackHash',
    'server-to-server verify_payment before settlement; browser success never settles — verifyCallbackEndToEnd',
    'amount (to the paisa), currency INR, txnid <-> payment attempt <-> order binding, status=success',
    'duplicate callbacks idempotent; delayed callbacks after expiry recorded RECEIVED_LATE + reconciliation case',
    'failed / tampered callbacks recorded as anomalies, no access',
    'refunds recorded with full-refund revocation; gateway refund execution is MANUAL in the PayU dashboard (no refund API call)',
    'reconciliation: gateway_settlements + payment_reconciliation_cases + admin reconciliation page',
  ],
  tests: ['scripts/test-payu-security-p22.js', 'scripts/test-payu-crossorder-race-p22.js', 'scripts/test-lms-acceptance-journeys.js (stubbed verify API)'],
  liveStatus: 'NOT ACTIVATED (owner action). Real sandbox round-trip: BLOCKED — no owner-supplied sandbox merchant credentials.',
  findings,
};
console.log(JSON.stringify(report, null, 2));
process.exit(findings.some((f) => f.level === 'BLOCKING') ? 1 : 0);
