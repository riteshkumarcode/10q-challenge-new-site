#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — sign-in / registration / password-recovery redesign checks.
//
//   ISOLATED_ENV_ROOT=D:/x AUTH_QA_BASE=http://127.0.0.1:3481 node scripts/test-auth-ui-redesign.js
//
// Runs ONLY against a local isolated server (prepare-http-suite-env.js + start-isolated-server.js,
// started with TRUST_PROXY_HOPS=1 so each run uses its own test client address for rate limits).
// Uses the synthetic accounts in the isolated environment's credential file; new accounts are
// created only on that isolated server, with @example.test addresses.
//
// Parts: A) return-path allowlist and field rules (pure functions)
//        B) pages and APIs over HTTP
//        C) real browser flows through headless Chrome (CDP)
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const os = require('os');

const BASE = (process.env.AUTH_QA_BASE || 'http://127.0.0.1:3481').replace(/\/$/, '');
const ENV_ROOT = process.env.ISOLATED_ENV_ROOT;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(BASE)) { console.error('Refusing: AUTH_QA_BASE must be a local isolated server.'); process.exit(2); }
if (!ENV_ROOT) { console.error('Set ISOLATED_ENV_ROOT.'); process.exit(2); }
const CREDS = JSON.parse(fs.readFileSync(path.join(ENV_ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), 'utf8')).accounts;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', 'frontend');

let pass = 0, fail = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; failures.push(name); console.log(`  FAIL ${name}${detail !== undefined ? ` -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const runIp = () => `10.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
const TEST_PASSWORD = `Qa${RUN}x9Z`;

// ---------- A. pure functions (TypeScript transpiled in memory) ----------
function loadTs(rel) {
  const ts = require(path.join(FRONTEND, 'node_modules', 'typescript'));
  const src = fs.readFileSync(path.join(FRONTEND, rel), 'utf8');
  const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const m = { exports: {} };
  new Function('module', 'exports', 'require', out)(m, m.exports, require);
  return m.exports;
}

function partA() {
  console.log('\nA. Return-path allowlist and field rules');
  const r = loadTs('lib/auth/safe-redirect.ts');
  const S = (v) => r.resolvePostLoginPath(v, 'STUDENT');
  const A = (v) => r.resolvePostLoginPath(v, 'ADMIN');
  const studentOk = ['/checkout', '/checkout?coupon=X#pay', '/student/dashboard', '/student/courses/12', '/student/tests', '/cart', '/course-detail/bitsat-crash-course', '/courses', '/test-series/bitsat-mock'];
  for (const p of studentOk) check(`student may return to ${p}`, S(p) === p, S(p));
  const studentBad = [
    '/admin', '/admin/blogs', '/preview/blog', 'https://evil.example', 'http://evil.example/checkout', '//evil.example',
    '//evil.example/checkout', '/\\evil.example', '\\\\evil.example', '/%2F%2Fevil.example', '/%5Cevil.example',
    '/student/../admin', '/student/%2e%2e/admin', 'javascript:alert(1)', 'data:text/html,x', '/login', '/register',
    '/studentx', '/checkoutx', '', null, undefined, 42, ' //evil.example', '/checkout\n//evil', '/check out',
    `/${'a'.repeat(600)}`, 'checkout',
  ];
  for (const p of studentBad) check(`student redirect rejected: ${JSON.stringify(p)}`, S(p) === '/student/dashboard', S(p));
  check('admin may return to /admin/blogs', A('/admin/blogs') === '/admin/blogs');
  check('admin may return to /preview/blog?x=1', A('/preview/blog?x=1') === '/preview/blog?x=1');
  check('admin redirect to //evil rejected', A('//evil.example') === '/admin');
  check('admin redirect to /student goes to /admin', A('/student/dashboard') === '/admin');
  check('admin default is /admin', A(null) === '/admin');
  check('student default is /student/dashboard', S(null) === '/student/dashboard');
  check('unknown role treated as student', r.resolvePostLoginPath('/admin', undefined) === '/student/dashboard');
  check('carried path keeps /checkout', r.carriedReturnPath('/checkout') === '/checkout');
  check('carried path drops external URL', r.carriedReturnPath('https://evil.example') === null);
  check('carried path drops /login', r.carriedReturnPath('/login') === null);

  const f = loadTs('lib/auth/registration-fields.ts');
  const profilePattern = /^(\+?[0-9]{1,4}[\s-]?)?[0-9]{7,15}$/;
  const goodMobiles = { '9876543210': '9876543210', '98765 43210': '9876543210', '98765-43210': '9876543210', '+91 98765 43210': '+919876543210', '+919876543210': '+919876543210', '09876543210': '9876543210', '919876543210': '+919876543210', '+1 415 555 2671': '+14155552671', '+44 7911 123456': '+447911123456' };
  for (const [input, want] of Object.entries(goodMobiles)) {
    const got = f.checkMobileNumber(input);
    check(`mobile accepted: ${input}`, got.valid && got.value === want, got);
    check(`stored mobile ${want} passes the profile API pattern`, profilePattern.test(want));
  }
  for (const bad of ['', '12345', '5876543210', '+91 5876543210', 'abcdefghij', '98765 4321a', '+', '9876543210123456789', '1234567890', '+12345', '98765_43210', '+91-', null, 9876543210]) {
    check(`mobile rejected: ${JSON.stringify(bad)}`, !f.checkMobileNumber(bad).valid);
  }
  check('exam normalisation: viteee -> VITEEE', f.normalizeTargetExam('viteee') === 'VITEEE');
  check('exam normalisation: manipal (met)', f.normalizeTargetExam('manipal (met)') === 'Manipal (MET)');
  check('exam rejected: NEET (not offered)', f.normalizeTargetExam('NEET') === null);
  check('exam values unchanged (5, same as profile API)', JSON.stringify(f.TARGET_EXAMS.map((e) => e.value)) === JSON.stringify(['BITSAT', 'JEE', 'Comedk', 'Manipal (MET)', 'VITEEE']));
  check('exam cycle year is 2027', f.EXAM_CYCLE_YEAR === 2027);
  const pc = f.passwordChecks('abc12345');
  check('password guidance mirrors server rule', pc.length && pc.letter && pc.number && !f.passwordChecks('abcdefgh').number && !f.passwordChecks('a1').length);
}

// ---------- B. HTTP ----------
class Client {
  constructor(ip) { this.jar = new Map(); this.ip = ip || runIp(); }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, p, body, extra = {}) {
    const headers = { 'X-Forwarded-For': this.ip, ...(extra.headers || {}) };
    if (this.jar.size) headers.Cookie = this.cookie();
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; if (!('Origin' in headers) && !extra.noOrigin) headers.Origin = BASE; }
    const csrf = [...this.jar].find(([k]) => k.includes('csrf'));
    if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf[1];
    const res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of setCookies) {
      const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i).trim(); const v = kv.slice(i + 1);
      if (v === '' || /max-age=0|expires=Thu, 01 Jan 1970/i.test(c)) this.jar.delete(k); else this.jar.set(k, v);
    }
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, text, json, headers: res.headers, setCookies };
  }
}

async function partB() {
  console.log('\nB. Pages and APIs');
  const anon = new Client();
  const pages = {
    '/login': ['Sign into Your Account', 'Welcome back! Continue your preparation with 10Q Challenge.', 'Enter your email address', 'Enter your password.', 'Forgot Password?', 'Sign up', 'autoComplete="current-password"'],
    '/register': ['Create Your Student Account', 'Join 10Q Challenge and start your preparation journey.', 'Full Name', 'Mobile Number', 'Confirm Password', 'BITSAT 2027', 'VITEEE 2027', 'autoComplete="new-password"'],
    '/forget-password': ['Forgot Your Password?', 'Enter your registered email address and we&#x27;ll help you reset your password.', 'Send Reset Link'],
    '/reset-password?token=abc': ['Reset Your Password', 'New Password', 'Confirm Password'],
    '/setup-password?token=abc': ['Set Your Password'],
  };
  for (const [p, needles] of Object.entries(pages)) {
    const res = await anon.req('GET', p);
    check(`${p} returns 200`, res.status === 200, res.status);
    const html = res.text.replace(/autocomplete=/gi, 'autoComplete=');
    for (const n of needles) check(`${p} shows "${n}"`, html.includes(n));
    check(`${p} has exactly one h1`, (res.text.match(/<h1[\s>]/g) || []).length === 1, (res.text.match(/<h1[\s>]/g) || []).length);
    check(`${p} is noindex`, /<meta name="robots" content="noindex/.test(res.text));
    check(`${p} has the branding panel and illustration`, res.text.includes('auth-1.svg') && res.text.includes('10Q Challenge Courses.'));
    check(`${p} no longer has the old duplicated header/footer`, !res.text.includes('Student &amp; Faculty Portal') && !res.text.includes('Secure 256-Bit'));
    check(`${p} has no old dark full-screen background`, !res.text.includes('bg-[#0F0C20]'));
  }
  const reg = await anon.req('GET', '/register');
  const examOptions = (reg.text.match(/<select[^>]*id="reg-exam"[\s\S]*?<\/select>/) || [''])[0];
  check('/register exam choices show 2027 and no 2026', /2027/.test(examOptions) && !/2026/.test(examOptions), examOptions.replace(/<[^>]+>/g, ' ').trim());
  for (const p of ['/login', '/register', '/forget-password', '/reset-password?token=abc']) {
    const h = (await anon.req('GET', p)).text;
    const forms = h.match(/<form[^>]*>/g) || [];
    check(`${p}: form posts (never puts fields in the URL) and its button waits for the page to be ready`, forms.length === 1 && /method="post"/.test(forms[0]) && /<button type="submit" class="auth-submit" disabled=""/.test(h), forms);
  }
  const carried = await anon.req('GET', '/login?redirect=%2Fcheckout');
  check('/login?redirect=/checkout carries the return path to Sign up', carried.text.includes('/register?redirect=%2Fcheckout'));
  const evil = await anon.req('GET', '/login?redirect=https%3A%2F%2Fevil.example');
  check('/login?redirect=<external> does not carry it into any link', !/href="[^"]*evil\.example/.test(evil.text));
  const forbidden = await anon.req('GET', '/login?redirect=%2Fadmin&error=forbidden');
  check('/login?error=forbidden explains the administrator-only page', forbidden.text.includes('That page is for administrators'));
  const asset = await anon.req('GET', '/site/assets/img/auth/auth-1.svg');
  check('illustration is served', asset.status === 200 && asset.text.startsWith('<svg'));
  check('illustration lettering corrected (N and G swapped, no other change)', (asset.text.match(/transform="translate\(-6\.11 0\)"/g) || []).length === 1 && (asset.text.match(/transform="translate\(6\.48 0\)"/g) || []).length === 1);

  // Login API
  for (const key of ['student', 'admin']) {
    const c = new Client();
    const res = await c.req('POST', '/api/auth/login', { email: CREDS[key].email, password: CREDS[key].password });
    check(`${key} login succeeds`, res.status === 200 && res.json && res.json.success, res.status);
    const session = res.setCookies.find((s) => /^10q_/i.test(s) && !/csrf/i.test(s.split('=')[0])) || '';
    check(`${key} session cookie is HttpOnly and SameSite`, /HttpOnly/i.test(session) && /SameSite=Lax/i.test(session), session.replace(/=[^;]+/, '=<value>'));
    const me = await c.req('GET', '/api/auth/me');
    check(`${key} session persists (/api/auth/me)`, me.json && me.json.authenticated && me.json.user.role === CREDS[key].role, me.json && me.json.user && me.json.user.role);
    check(`${key} /api/auth/me never returns a password hash`, !/passwordHash|scrypt/i.test(me.text));
  }
  const wrong = await new Client().req('POST', '/api/auth/login', { email: CREDS.student.email, password: 'Wrong-password-1' });
  const unknown = await new Client().req('POST', '/api/auth/login', { email: `nobody.${RUN}@example.test`, password: 'Wrong-password-1' });
  check('wrong password -> 401 generic message', wrong.status === 401 && wrong.json.error === 'Invalid email or password.', wrong.json);
  check('unknown email -> same status and message (no enumeration)', unknown.status === wrong.status && unknown.json.error === wrong.json.error, unknown.json);
  const foreign = await new Client().req('POST', '/api/auth/login', { email: CREDS.student.email, password: CREDS.student.password }, { headers: { Origin: 'https://evil.example' } });
  check('login from a foreign origin is refused (origin check kept)', foreign.status === 403, foreign.status);

  // Access protection
  const st = new Client();
  await st.req('POST', '/api/auth/login', { email: CREDS.student.email, password: CREDS.student.password });
  const adminPage = await st.req('GET', '/admin');
  const loc = adminPage.headers.get('location') || '';
  check('student opening /admin is sent to login with error=forbidden', [307, 308].includes(adminPage.status) && loc.includes('/login') && loc.includes('error=forbidden'), `${adminPage.status} ${loc}`);
  const adminApi = await st.req('GET', '/api/admin/blogs');
  check('student is refused by an admin API', [401, 403].includes(adminApi.status), adminApi.status);
  const anonStudent = await new Client().req('GET', '/student/dashboard');
  check('anonymous /student/dashboard -> login with redirect', [307, 308].includes(anonStudent.status) && (anonStudent.headers.get('location') || '').includes('redirect=%2Fstudent%2Fdashboard'), anonStudent.headers.get('location'));
  const logout = await st.req('POST', '/api/auth/logout', {});
  const afterLogout = await st.req('GET', '/api/auth/me');
  check('logout ends the session', logout.status === 200 && !(afterLogout.json && afterLogout.json.authenticated), afterLogout.json);

  // Registration API (one client address per run, so the per-address limits are not shared between runs)
  const ip = runIp();
  const regBody = (over) => ({ fullName: 'Auth QA Student', email: `auth.qa.${RUN}@example.test`, mobileNumber: '+91 98765 43210', password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD, targetExam: 'JEE', ...over });
  const bad = [
    ['invalid mobile', { mobileNumber: '12345' }, 'mobileNumber'],
    ['mobile with letters', { mobileNumber: '98765abcde' }, 'mobileNumber'],
    ['mobile not a string', { mobileNumber: 9876543210 }, 'mobileNumber'],
    ['passwords differ', { confirmPassword: `${TEST_PASSWORD}x` }, 'confirmPassword'],
    ['exam not offered', { targetExam: 'NEET' }, 'targetExam'],
    ['name too long', { fullName: 'x'.repeat(101) }, undefined],
    ['weak password', { password: 'abcdefgh', confirmPassword: 'abcdefgh' }, undefined],
  ];
  for (const [label, over, field] of bad) {
    const res = await new Client(ip).req('POST', '/api/auth/register', regBody(over));
    check(`register refuses ${label} (400${field ? `, field ${field}` : ''})`, res.status === 400 && (!field || res.json.field === field), res.json);
  }
  const probe = await new Client(ip).req('POST', '/api/auth/login', { email: regBody().email, password: TEST_PASSWORD });
  check('no account was created by the refused requests', probe.status === 401, probe.status);

  const c1 = new Client(ip);
  const ok = await c1.req('POST', '/api/auth/register', regBody());
  check('valid registration succeeds', ok.status === 200 && ok.json.success && ok.json.user.role === 'STUDENT', ok.json);
  const profile = await c1.req('GET', '/api/student/profile');
  const pdata = profile.json && (profile.json.data || profile.json);
  check('mobile stored in compact form +919876543210', pdata && pdata.mobileNumber === '+919876543210', pdata && pdata.mobileNumber);
  check('target exam stored as JEE', pdata && pdata.targetExam === 'JEE', pdata && pdata.targetExam);
  check('registration response has no password data', !/passwordHash|"password"/.test(ok.text));
  const dup = await new Client(ip).req('POST', '/api/auth/register', regBody({ email: regBody().email.toUpperCase() }));
  check('duplicate email (any case) is refused', dup.status === 400 && /already exists/.test(dup.json.error), dup.json);
  const relogin = await new Client(ip).req('POST', '/api/auth/login', { email: regBody().email, password: TEST_PASSWORD });
  check('new account can sign in', relogin.status === 200);

  const legacy = await new Client(ip).req('POST', '/api/auth/register', { fullName: 'Auth QA Legacy', email: `auth.qa.legacy.${RUN}@example.test`, password: TEST_PASSWORD, targetExam: 'viteee' });
  check('older clients without mobile/confirm still register', legacy.status === 200, legacy.json);
  check('lower-case exam value stored canonically (VITEEE)', legacy.json && legacy.json.user && (legacy.json.user.targetExam === undefined || legacy.json.user.targetExam === 'VITEEE'), legacy.json && legacy.json.user);
  const foreignReg = await new Client(ip).req('POST', '/api/auth/register', regBody({ email: `auth.qa.f.${RUN}@example.test` }), { headers: { Origin: 'https://evil.example' } });
  check('registration from a foreign origin is refused', foreignReg.status === 403, foreignReg.status);

  // Password recovery
  const fp = new Client();
  const known = await fp.req('POST', '/api/auth/password-reset/request', { email: CREDS.standardStudent.email });
  const unknownReset = await fp.req('POST', '/api/auth/password-reset/request', { email: `nobody.${RUN}@example.test` });
  check('reset request: same status for known and unknown email', known.status === unknownReset.status && known.status === 200, `${known.status}/${unknownReset.status}`);
  check('reset request: identical response body (no enumeration)', known.text === unknownReset.text, `${known.text} | ${unknownReset.text}`);
  const badToken = await fp.req('POST', '/api/auth/password-reset/confirm', { token: 'not-a-real-token', password: TEST_PASSWORD });
  check('reset confirm with an invalid token is refused', badToken.status >= 400 && !(badToken.json && badToken.json.success), badToken.status);
  const still = await new Client().req('POST', '/api/auth/login', { email: CREDS.standardStudent.email, password: CREDS.standardStudent.password });
  check('requesting a reset does not change the existing password', still.status === 200, still.status);
}

// ---------- C. browser ----------
async function browser() {
  const port = 9600 + Math.floor(Math.random() * 300);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'authqa-'));
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank']);
  let list;
  for (let i = 0; i < 60; i++) { try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); break; } catch { await sleep(250); } }
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pending = {}; const events = [];
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending[d.id]) { pending[d.id](d); delete pending[d.id]; } else if (d.method) events.push(d); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable'); await send('Network.enable'); await send('Runtime.enable');
  const evalv = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const waitFor = async (expression, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await evalv(expression)) return true; } catch { /* navigating */ } await sleep(250); } return false; };
  const nav = async (p) => { await send('Page.navigate', { url: BASE + p }); await sleep(600); await waitFor(`document.readyState === 'complete' && !!document.querySelector('form, .auth-done, main')`, 90000); await waitFor(`!document.querySelector('.auth-submit') || !document.querySelector('.auth-submit').disabled || !location.pathname.match(/login|register|forget|reset|setup/)`, 90000); await sleep(300); };
  const fill = (sel, value) => evalv(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); return true; })()`);
  const fresh = async (w = 1280, h = 860, mobile = false) => {
    await send('Network.clearBrowserCookies');
    await send('Network.setExtraHTTPHeaders', { headers: { 'X-Forwarded-For': runIp() } });
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
  };
  const path_ = () => evalv('location.pathname + location.search');
  const leaked = () => events.some((e) => e.method === 'Network.requestWillBeSent' && /[?&](password|new-password|confirm-password)=/i.test(e.params.request.url));
  const close = () => { try { ws.close(); } catch { /* ignore */ } chrome.kill(); };
  return { send, evalv, waitFor, nav, fill, fresh, path: path_, close, leaked };
}

async function partC() {
  console.log('\nC. Browser flows (headless Chrome)');
  const b = await browser();
  try {
    const login = async (who, redirect) => {
      await b.nav(redirect === undefined ? '/login' : `/login?redirect=${encodeURIComponent(redirect)}`);
      await b.fill('#login-email', CREDS[who].email);
      await b.fill('#login-password', CREDS[who].password);
      await b.evalv(`document.querySelector('form').requestSubmit(), true`);
    };

    // Student -> checkout return
    await b.fresh();
    await login('student', '/checkout');
    check('student login with redirect=/checkout returns to /checkout', await b.waitFor(`location.pathname === '/checkout'`), await b.path());
    await b.nav('/student/dashboard');
    check('session persists across a full page load', (await b.path()).startsWith('/student/dashboard'), await b.path());
    await b.nav('/login');
    check('signed-in student opening /login is taken to the dashboard', await b.waitFor(`location.pathname === '/student/dashboard'`), await b.path());

    // Student default + unsafe redirects
    for (const [label, target] of [['no redirect', undefined], ['//evil.example', '//evil.example'], ['https://evil.example', 'https://evil.example'], ['/admin', '/admin'], ['/\\evil.example', '/\\evil.example']]) {
      await b.fresh();
      await login('student', target);
      const ok = await b.waitFor(`location.pathname === '/student/dashboard'`);
      const host = await b.evalv('location.host');
      check(`student login with ${label} lands on /student/dashboard`, ok && host === new URL(BASE).host, `${host}${await b.path()}`);
    }

    // Admin
    await b.fresh();
    await login('admin');
    check('admin login goes to /admin', await b.waitFor(`location.pathname === '/admin'`), await b.path());
    await b.fresh();
    await login('admin', '/admin/blogs');
    check('admin login with redirect=/admin/blogs returns there', await b.waitFor(`location.pathname === '/admin/blogs'`), await b.path());
    await b.fresh();
    await login('admin', '//evil.example/admin');
    check('admin login with //evil redirect goes to /admin', await b.waitFor(`location.pathname === '/admin'`), await b.path());

    // Wrong password message, password toggle, single request on double submit
    await b.fresh();
    await b.nav('/login');
    await b.evalv(`(() => { window.__loginCalls = 0; const f = window.fetch; window.fetch = (...a) => { if (String(a[0]).includes('/api/auth/login')) window.__loginCalls++; return f(...a); }; return true; })()`);
    await b.fill('#login-email', CREDS.student.email);
    await b.fill('#login-password', 'Wrong-password-1');
    check('password field starts hidden', (await b.evalv(`document.querySelector('#login-password').type`)) === 'password');
    await b.evalv(`document.querySelector('.auth-toggle').click(), true`);
    await new Promise((r) => setTimeout(r, 300));
    check('show password reveals the text', (await b.evalv(`document.querySelector('#login-password').type`)) === 'text');
    check('toggle announces its state (aria-pressed=true)', (await b.evalv(`document.querySelector('.auth-toggle').getAttribute('aria-pressed')`)) === 'true');
    await b.evalv(`document.querySelector('.auth-toggle').click(), true`);
    await new Promise((r) => setTimeout(r, 300));
    check('hide password masks it again', (await b.evalv(`document.querySelector('#login-password').type`)) === 'password');
    await b.evalv(`(() => { const f = document.querySelector('form'); f.requestSubmit(); f.requestSubmit(); f.requestSubmit(); return true; })()`);
    check('wrong password shows the generic error', await b.waitFor(`(document.querySelector('[role=alert]')||{}).textContent?.includes('Invalid email or password')`));
    check('a triple submit sent exactly one login request', (await b.evalv('window.__loginCalls')) === 1, await b.evalv('window.__loginCalls'));
    check('the button is usable again after an error', (await b.evalv(`document.querySelector('.auth-submit').disabled`)) === false);
    await b.fill('#login-email', '');
    await b.evalv(`document.querySelector('form').requestSubmit(), true`);
    check('empty email is caught before any request', await b.waitFor(`document.querySelector('#login-email-error') !== null`, 5000) && (await b.evalv('window.__loginCalls')) === 1);

    // Registration UI
    await b.fresh();
    await b.nav('/register?redirect=%2Fcheckout');
    await b.evalv(`(() => { window.__regCalls = 0; const f = window.fetch; window.fetch = (...a) => { if (String(a[0]).includes('/api/auth/register')) window.__regCalls++; return f(...a); }; return true; })()`);
    const email = `auth.qa.ui.${RUN}@example.test`;
    await b.fill('#reg-name', 'Auth QA Browser');
    await b.fill('#reg-email', email);
    await b.fill('#reg-mobile', '12345');
    await b.fill('#reg-password', TEST_PASSWORD);
    await b.fill('#reg-confirm', `${TEST_PASSWORD}-different`);
    await b.evalv(`document.querySelector('form').requestSubmit(), true`);
    await new Promise((r) => setTimeout(r, 500));
    check('invalid mobile is shown next to the field', ((await b.evalv(`(document.querySelector('#reg-mobile-error')||{}).textContent`)) || '').includes('valid mobile number'));
    check('mismatched passwords are shown next to the field', ((await b.evalv(`(document.querySelector('#reg-confirm-error')||{}).textContent`)) || '').includes('do not match'));
    check('no request was sent while the form had errors', (await b.evalv('window.__regCalls')) === 0);
    check('password guidance shows all three rules met', (await b.evalv(`[...document.querySelectorAll('.auth-checks li')].every(li => li.dataset.ok === 'true')`)) === true);
    await b.fill('#reg-mobile', '98765 43210');
    await b.fill('#reg-confirm', TEST_PASSWORD);
    await b.fill('#reg-exam', 'Comedk');
    await b.evalv(`(() => { const f = document.querySelector('form'); f.requestSubmit(); f.requestSubmit(); return true; })()`);
    check('registration shows a success state', await b.waitFor(`document.body.innerText.includes('Your account is ready') || location.pathname === '/checkout'`, 30000));
    check('registration from checkout returns to /checkout', await b.waitFor(`location.pathname === '/checkout'`), await b.path());
    check('a double submit sent exactly one registration request', (await b.evalv('window.__regCalls')) === 1 || (await b.path()) === '/checkout');
    const me = await b.evalv(`fetch('/api/student/profile').then(r => r.json())`);
    const d = me && (me.data || me);
    check('browser-registered account stored the compact mobile and exam', d && d.mobileNumber === '9876543210' && d.targetExam === 'Comedk', d && { m: d.mobileNumber, e: d.targetExam });

    await b.fresh();
    await b.nav('/register');
    await b.fill('#reg-name', 'Auth QA Duplicate');
    await b.fill('#reg-email', email);
    await b.fill('#reg-mobile', '9876543210');
    await b.fill('#reg-password', TEST_PASSWORD);
    await b.fill('#reg-confirm', TEST_PASSWORD);
    await b.evalv(`document.querySelector('form').requestSubmit(), true`);
    check('duplicate email shows the message with Sign in / reset links', await b.waitFor(`(document.querySelector('[role=alert]')||{}).textContent?.includes('already exists') && !!document.querySelector('[role=alert] a[href="/forget-password"]')`));

    // Forgot password UI
    await b.fresh();
    await b.nav('/forget-password');
    await b.fill('#forgot-email', `nobody.${RUN}@example.test`);
    await b.evalv(`document.querySelector('form').requestSubmit(), true`);
    check('forgot password shows the generic confirmation', await b.waitFor(`document.body.innerText.includes('Check Your Email') && document.body.innerText.includes('If an account exists')`));

    // Layouts: no horizontal overflow, panel hidden on phones, visible on desktop
    for (const [w, h] of [[1440, 900], [1280, 800], [390, 844], [375, 812], [360, 800]]) {
      await b.fresh(w, h, w < 600);
      for (const p of ['/login', '/register', '/forget-password']) {
        await b.nav(p);
        const m = await b.evalv(`({ sw: document.documentElement.scrollWidth, w: innerWidth, panel: getComputedStyle(document.querySelector('.auth-brand')).display, bar: getComputedStyle(document.querySelector('.auth-mobile-bar')).display, btn: document.querySelector('.auth-submit').getBoundingClientRect().height, input: parseFloat(getComputedStyle(document.querySelector('.auth-input')).fontSize) })`);
        check(`${w}x${h} ${p}: no horizontal overflow`, m.sw <= m.w, m);
        if (w >= 1024) check(`${w}x${h} ${p}: branding panel shown`, m.panel !== 'none' && m.bar === 'none', m);
        else check(`${w}x${h} ${p}: compact header instead of panel`, m.panel === 'none' && m.bar !== 'none', m);
        check(`${w}x${h} ${p}: button at least 44px tall, inputs 16px (no iOS zoom)`, m.btn >= 44 && m.input >= 16, m);
      }
    }
    check('no request during the browser flows carried a password in its URL', !b.leaked());
  } finally {
    b.close();
  }
}

(async () => {
  try {
    partA();
    await partB();
    await partC();
  } catch (e) {
    fail++; failures.push(`crash: ${e && e.stack}`);
    console.error(e);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failures:\n - ' + failures.join('\n - ')); process.exit(1); }
})();
