#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Dockerfile release check: the production URL must be compiled into the checkout route.
//
// The check (Dockerfile, builder stage) passes when NEXT_PUBLIC_APP_URL appears in
// .next/server/app/api/checkout/create-order/route.js OR in one of the shared chunks that route loads
// (its webpack chunk list `X(0,[ids...])` -> .next/server/chunks/<id>.js). Webpack may move the inlined
// URL into a shared chunk when other routes start sharing modules (seen after commit b8c01bc).
//
// This test extracts the EXACT check line from the Dockerfile and runs it with sh against fixtures.
// Usage: node scripts/test-dockerfile-app-url-check.js      (needs a POSIX sh on PATH, e.g. Git Bash)
// ==============================================================================
const fs = require('fs'); const os = require('os'); const path = require('path'); const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const URL_TECH = 'https://10qchallenge.tech';
let passed = 0, failed = 0;
const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); c ? passed++ : failed++; };

const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8').replace(/\r\n/g, '\n');
const lines = dockerfile.split('\n').filter((l) => l.includes('create-order/route.js') && l.includes('NEXT_PUBLIC_APP_URL'));
check(lines.length === 1, `Dockerfile has exactly one production-URL check line (found ${lines.length})`);
check(!/grep -rq "\$\{NEXT_PUBLIC_APP_URL\}" \/src\/standalone\/\.next\/server\/app\/api\/checkout\/create-order\/route\.js/.test(dockerfile), 'the old route-only grep is gone');
const line = (lines[0] || '').trim().replace(/^&&\s*/, '').replace(/\s*\\$/, '');
check(/test -n "\$\{NEXT_PUBLIC_APP_URL\}"/.test(line) && /grep -Fqs/.test(line), 'check refuses an empty URL and matches it as a fixed string');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '10q-urlcheck-'));
let n = 0;
function run(name, { route, chunks = {}, url = URL_TECH }) {
  const base = path.join(tmp, `case${n++}`, 'standalone');
  const srv = path.join(base, '.next', 'server');
  fs.mkdirSync(path.join(srv, 'app', 'api', 'checkout', 'create-order'), { recursive: true });
  fs.mkdirSync(path.join(srv, 'chunks'), { recursive: true });
  if (route !== null) fs.writeFileSync(path.join(srv, 'app', 'api', 'checkout', 'create-order', 'route.js'), route);
  for (const [id, body] of Object.entries(chunks)) fs.writeFileSync(path.join(srv, 'chunks', `${id}.js`), body);
  const posixBase = base.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (m, d) => `/${d.toLowerCase()}`);
  const cmd = line.split('/src/standalone').join(posixBase);
  const r = spawnSync('sh', ['-c', cmd], { env: { ...process.env, NEXT_PUBLIC_APP_URL: url }, encoding: 'utf8' });
  if (r.error) throw new Error(`cannot run sh: ${r.error.message}`);
  return r.status;
}
const ROUTE = (ids, extra = '') => `${extra};var b=require("../../../../webpack-runtime.js");b.C(a);var c=b.X(0,[${ids.join(',')}],()=>b(b.s=74530));module.exports=c})();`;

try {
  check(run('shared', { route: ROUTE([7266, 1813, 5130]), chunks: { 7266: 'x', 1813: `const u="${URL_TECH}"`, 5130: 'y' } }) === 0, 'URL only in a shared chunk the route loads -> PASS');
  check(run('route', { route: ROUTE([7266], `const appUrl="${URL_TECH}"`), chunks: { 7266: 'x' } }) === 0, 'URL in create-order/route.js itself -> PASS');
  check(run('noids', { route: `module.exports="${URL_TECH}/api/payment/payu-callback"` }) === 0, 'URL in route.js and no chunk list -> PASS');
  check(run('absent', { route: ROUTE([7266, 1813]), chunks: { 7266: 'x', 1813: 'y' } }) !== 0, 'URL absent from route.js and all its chunks -> FAIL');
  check(run('unref', { route: ROUTE([7266]), chunks: { 7266: 'x', 9999: `const u="${URL_TECH}"` } }) !== 0, 'URL only in a chunk the route does NOT load -> FAIL');
  check(run('old', { route: ROUTE([7266]), chunks: { 7266: 'const u="https://10qchallenge.in"' } }) !== 0, 'only the old .in URL compiled in -> FAIL');
  check(run('missingchunk', { route: ROUTE([7266, 4242]), chunks: { 7266: 'x' } }) !== 0, 'listed chunk file missing and URL absent -> FAIL');
  check(run('empty', { route: ROUTE([7266]), chunks: { 7266: 'anything' }, url: '' }) !== 0, 'empty NEXT_PUBLIC_APP_URL -> FAIL');
  check(run('noroute', { route: null, chunks: { 7266: `"${URL_TECH}"` } }) !== 0, 'create-order/route.js missing -> FAIL');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\nResult: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
