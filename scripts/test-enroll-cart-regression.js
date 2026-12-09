#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — ENROL → CART → CHECKOUT REGRESSION (real browser, real React)
//
// Drives the public website in headless Chrome over the DevTools protocol (no extra
// dependencies) and verifies the "Enroll" hand-off to checkout, including the
// stale-state defect where enrolling in a course that is already in the cart left
// the checkout empty.
//
//   1. Start the site from the repository root:   NODE_ENV=development node server.js   (see LOCAL_DEVELOPMENT.md)
//   2. Run:              node scripts/test-enroll-cart-regression.js
//
// Env: ENROLL_TEST_BASE (default http://localhost:3000), CHROME_PATH.
// Read-only for the server: it only reads pages; the cart lives in the browser's
// localStorage of a throwaway profile that is deleted afterwards. No payment is made.
// Exit codes: 0 pass, 1 failures, 2 environment unavailable (server/Chrome).
// ==============================================================================
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = (process.env.ENROLL_TEST_BASE || 'http://localhost:3000').replace(/\/$/, '');
const CHROME = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
const CART_KEY = '10q_cart_items_fresh_v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  (${detail})` : ''}`); }
};

async function main() {
  try { await fetch(`${BASE}/robots.txt`); } catch { console.error(`[SKIP] site not reachable at ${BASE}`); process.exit(2); }
  if (!CHROME) { console.error('[SKIP] Chrome not found (set CHROME_PATH)'); process.exit(2); }

  // Two published courses from the public catalogue, with their server-rendered prices.
  const list = await (await fetch(`${BASE}/api/courses`)).json();
  const courses = (list.data || []).filter((c) => c && c.slug && c.isActive !== false).slice(0, 2);
  if (courses.length < 2) { console.error('[SKIP] need at least two published courses'); process.exit(2); }
  const [A, B] = courses.map((c) => ({ id: Number(c.id), slug: String(c.slug), title: String(c.title) }));

  const port = 9500 + Math.floor(Math.random() * 300);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), '10q-enroll-'));
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' });
  const cleanup = async () => { chrome.kill(); await sleep(400); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} };

  try {
    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
      try { target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json(); } catch { await sleep(200); }
    }
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let id = 0; const pending = new Map(); const listeners = []; const exceptions = [];
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
      else if (m.method) listeners.forEach((l) => l(m));
    });
    listeners.push((m) => { if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails.exception?.description?.split('\n')[0]); });
    const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;
    await send('Page.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    const waitFor = async (expr, timeoutMs = 20000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) { if (await ev(expr)) return true; await sleep(150); }
      return false;
    };
    const go = async (p) => {
      await send('Page.navigate', { url: BASE + p });
      // Wait until React has hydrated the page (event handlers attached).
      await waitFor(`document.readyState === 'complete' && [...document.querySelectorAll('button')].some(b => Object.keys(b).some(k => k.startsWith('__reactProps')))`);
    };
    const cart = async () => JSON.parse((await ev(`localStorage.getItem(${JSON.stringify(CART_KEY)})`)) || '[]');
    // Wait for the checkout to render the persisted cart (provider loads it after mount).
    const checkoutText = async () => {
      await waitFor(`location.pathname === '/checkout' && !/No Items in Checkout/.test(document.body.innerText) && /Total/i.test(document.body.innerText)`, 8000);
      return ev('document.body.innerText');
    };
    const expectedPrice = async (c) => {
      const html = await (await fetch(`${BASE}/courses/${c.slug}`)).text();
      const m = html.match(/aria-label="Enrolment"[\s\S]*?(₹[\d,]+(?:\.\d+)?)/);
      return m ? m[1] : null;
    };
    const priceA = await expectedPrice(A);
    const priceB = await expectedPrice(B);
    ok(Boolean(priceA && priceB), `server-rendered prices found (${A.slug}: ${priceA}, ${B.slug}: ${priceB})`);

    // Click "Enroll" for a course: on its detail page, or on its card in the catalogue.
    const enrollOnDetail = async (c, clicks = 1) => {
      await go(`/courses/${c.slug}`);
      await ev(`(() => { const b = [...document.querySelectorAll('aside[aria-label=Enrolment] button')].find(x => /Enroll Now/.test(x.textContent)); for (let i = 0; i < ${clicks}; i++) b.click(); })()`);
      return waitFor(`location.pathname === '/checkout'`);
    };
    const enrollOnCard = async (c) => {
      await go('/courses');
      await ev(`(() => { const h = [...document.querySelectorAll('main h2')].find(x => x.textContent.trim() === ${JSON.stringify(c.title)}); h.closest('.group').querySelector('button').click(); })()`);
      return waitFor(`location.pathname === '/checkout'`);
    };
    const assertCheckout = async (label, c, price) => {
      const items = await cart();
      ok(items.length === 1 && items[0].courseId === c.id, `${label}: cart holds exactly one item, course ${c.id}`, JSON.stringify(items.map((i) => i.courseId)));
      const text = await checkoutText();
      ok(text.includes(c.title), `${label}: checkout shows "${c.title}"`);
      ok(Boolean(price) && text.includes(price.replace('₹', '')), `${label}: checkout shows ${price}`);
      ok(!/No Items in Checkout/.test(text), `${label}: checkout is not the empty state`);
      ok(!/Your Learning Cart/.test(text), `${label}: side-cart drawer is not open over checkout`);
    };

    console.log('\n1. Empty cart -> Enroll course A (catalogue card)');
    await go('/courses');
    await ev(`localStorage.removeItem(${JSON.stringify(CART_KEY)})`);
    ok(await enrollOnCard(A), 'navigates to /checkout');
    await assertCheckout('S1', A, priceA);

    console.log('\n2. Cart already contains A -> Enroll A again (the stale-state defect)');
    ok((await cart()).some((i) => i.courseId === A.id), 'precondition: A is already in the cart');
    ok(await enrollOnDetail(A), 'navigates to /checkout');
    await assertCheckout('S2 detail page', A, priceA);
    ok(await enrollOnCard(A), 'card Enroll with A already in cart navigates to /checkout');
    await assertCheckout('S2 catalogue card', A, priceA);

    console.log('\n3. Cart contains A -> Enroll course B');
    ok(await enrollOnDetail(B), 'navigates to /checkout');
    await assertCheckout('S3', B, priceB);

    console.log('\n4. Repeated Enroll clicks on the same course');
    ok(await enrollOnDetail(A, 3), 'triple click navigates to /checkout');
    await assertCheckout('S4', A, priceA);

    console.log('\n5. Refresh and navigation keep a consistent checkout');
    // Record whether the empty state is ever painted while the reloaded checkout boots.
    const watcher = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__emptySeen=false;new MutationObserver(()=>{if(document.body&&/No Items in Checkout/.test(document.body.innerText))window.__emptySeen=true;}).observe(document,{subtree:true,childList:true,characterData:true});`,
    });
    await send('Page.reload', { ignoreCache: true });
    await waitFor(`document.readyState === 'complete'`);
    await assertCheckout('S5 after reload', A, priceA);
    ok((await ev('window.__emptySeen')) === false, 'S5 after reload: "No Items in Checkout" never flashes while the saved cart loads');
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: watcher.identifier });
    await go('/courses');
    await go('/checkout');
    await assertCheckout('S5 after navigating away and back', A, priceA);

    ok(exceptions.length === 0, 'no uncaught page exceptions', JSON.stringify(exceptions.slice(0, 3)));
    ws.close();
  } finally {
    await cleanup();
  }
  console.log(`\nResult: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
