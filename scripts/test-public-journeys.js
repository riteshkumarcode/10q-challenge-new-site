#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — public user journeys in a real browser (reproducible)
//
//   PUBLIC_QA_BASE=http://localhost:3005 node scripts/test-public-journeys.js
//   (optional) CHROME_PATH=<path to chrome.exe>
//
// Replaces the former scratch "cdp-journeys". Drives headless Chrome over the DevTools protocol
// (no extra dependencies) through the public journeys:
//   1. Home renders without uncaught exceptions.
//   2. Courses: search filters the catalogue.
//   3. Enrol from a course card -> /checkout with exactly that course at its catalogue price.
//   4. Enrol from the course detail page -> /checkout with exactly that course.
//   5. Exam navigation: /exams -> an exam page.
//   6. Test series navigation: /test-series -> a test detail page.
//   7. Blog: /blog -> an article.
//   8. Contact form: the POST to /api/contact is INTERCEPTED in the browser and answered locally,
//      so nothing is stored; the request payload and the success message are verified.
// Course data comes from the live public API, so the test follows the catalogue. Uses a throwaway
// Chrome profile; refuses production hosts.
// ==============================================================================
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = String(process.env.PUBLIC_QA_BASE || 'http://localhost:3005').replace(/\/$/, '');
if (/10qchallenge\.(in|com)/i.test(BASE)) { console.error('[GUARD] Refusing to run against a production host.'); process.exit(2); }
const CHROME = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const DEBUG_PORT = 9400 + Math.floor(Math.random() * 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); c ? passed++ : failed++; };
const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

(async () => {
  if (!CHROME) { console.error('[SKIP] Chrome not found (set CHROME_PATH).'); process.exit(2); }
  try { await fetch(`${BASE}/robots.txt`); } catch { console.error(`[SKIP] site not reachable at ${BASE}`); process.exit(2); }
  const courses = ((await (await fetch(`${BASE}/api/courses`)).json()).data || []);
  if (!courses.length) { console.error('No public courses to test.'); process.exit(1); }
  const course = courses[courses.length - 1];
  const sell = Number(course.discountedPrice ?? course.price);

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), '10q-journeys-'));
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, `--remote-debugging-port=${DEBUG_PORT}`, 'about:blank'], { stdio: 'ignore' });
  const cleanup = async () => { try { chrome.kill(); } catch {} await sleep(400); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} };
  try {
    let target;
    for (let i = 0; i < 60 && !target; i++) { try { target = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`, { method: 'PUT' })).json(); } catch { await sleep(250); } }
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let id = 0; const pending = new Map(); const exceptions = []; const intercepted = [];
    const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    ws.addEventListener('message', async (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result || m.error); pending.delete(m.id); return; }
      if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text || '').split('\n')[0]);
      if (m.method === 'Fetch.requestPaused') {
        const r = m.params.request;
        if (r.method === 'POST' && /\/api\/contact(\?|$)/.test(r.url)) {
          intercepted.push(r.postData || '');
          const body = Buffer.from(JSON.stringify({ success: true, reference: 'ENQ-JOURNEY-TEST' })).toString('base64');
          send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body });
        } else {
          send('Fetch.continueRequest', { requestId: m.params.requestId });
        }
      }
    });
    const ev = async (x) => (await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result?.value;
    const waitFor = async (x, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(x)) return true; await sleep(250); } return false; };
    const go = async (p) => { await send('Page.navigate', { url: BASE + p }); await waitFor(`document.readyState === 'complete'`); await sleep(1500); };
    const clearCart = () => ev(`(() => { for (const k of Object.keys(localStorage)) if (/cart/i.test(k)) localStorage.removeItem(k); return true; })()`);
    const cartItems = () => ev(`(() => { const k = Object.keys(localStorage).find((x) => /cart/i.test(x) && !/coupon/i.test(x)); try { return k ? JSON.parse(localStorage.getItem(k)) : []; } catch { return null; } })()`);
    await send('Page.enable'); await send('Runtime.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/contact*', requestStage: 'Request' }] });
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    console.log('1. Home');
    exceptions.length = 0;
    await go('/');
    check(await ev(`document.querySelectorAll('h1').length === 1`) && exceptions.length === 0, `home renders one h1 without exceptions${exceptions.length ? ' — ' + exceptions.join(' | ') : ''}`);

    console.log('2. Courses search');
    await go('/courses');
    check(await waitFor(`!!document.querySelector('#course-search')`, 20000), 'course search box present');
    const before = await ev(`[...document.querySelectorAll('button')].filter((b) => b.textContent.trim().startsWith('Enroll')).length`);
    const term = String(course.title).split(' ')[0];
    await ev(`(() => { const i = document.querySelector('#course-search'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(term)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await sleep(1200);
    const titles = await ev(`[...document.querySelectorAll('button')].filter((b) => b.textContent.trim().startsWith('Enroll')).map((b) => b.closest('.group')?.querySelector('h2')?.textContent || '')`);
    check(titles.length >= 1 && titles.length <= before && titles.every((t) => t.toLowerCase().includes(term.toLowerCase())), `search "${term}" shows only matching courses (${titles.length}/${before})`);
    await ev(`(() => { const i = document.querySelector('#course-search'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);

    console.log('3. Enrol from a course card');
    await clearCart();
    await go('/courses');
    const clicked = await ev(`(() => { const b = [...document.querySelectorAll('button')].filter((x) => x.textContent.trim().startsWith('Enroll')).find((x) => (x.closest('.group')?.querySelector('h2')?.textContent || '') === ${JSON.stringify(course.title)}); if (!b) return false; b.click(); return true; })()`);
    check(clicked, `Enroll button found on the "${course.title}" card`);
    check(await waitFor(`location.pathname === '/checkout'`, 20000), 'navigates to /checkout');
    let items = await cartItems();
    check(Array.isArray(items) && items.length === 1 && String(items[0].courseId) === String(course.id) && Number(items[0].price) === sell, `cart holds exactly course #${course.id} at ${sell} (${JSON.stringify(items)})`);
    check(await waitFor(`document.body.innerText.includes(${JSON.stringify(course.title)}) && document.body.innerText.includes(${JSON.stringify(inr(sell))})`, 15000), `checkout shows the course and ${inr(sell)}`);

    console.log('4. Enrol from the course detail page');
    await clearCart();
    await go(`/courses/${course.slug}`);
    const enrolled = await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Enrol(l)? now/i.test(x.textContent.trim())); if (!b) return false; b.click(); return true; })()`);
    check(enrolled, '"Enroll Now" button found on the detail page');
    check(await waitFor(`location.pathname === '/checkout'`, 20000), 'navigates to /checkout');
    items = await cartItems();
    check(Array.isArray(items) && items.length === 1 && String(items[0].courseId) === String(course.id), 'cart holds exactly that course');

    console.log('5-7. Exam, test series and blog navigation');
    for (const [list, prefix] of [['/exams', '/exam/'], ['/test-series', '/test-series/'], ['/blog', '/blog-detail/']]) {
      exceptions.length = 0;
      await go(list);
      const href = await ev(`(() => { const a = [...document.querySelectorAll('a[href^="${prefix}"]')].map((x) => x.getAttribute('href')).find((h) => h.length > ${prefix.length} && !/\\/(category|author)\\//.test(h)); return a || null; })()`);
      check(!!href, `${list} links to a detail page (${href})`);
      if (href) {
        await ev(`document.querySelector('a[href="${href}"]').click()`);
        const arrived = await waitFor(`location.pathname === ${JSON.stringify(href.split('?')[0])} && document.querySelectorAll('h1').length >= 1`, 20000);
        check(arrived && exceptions.length === 0, `${href} opens with a heading${exceptions.length ? ' — ' + exceptions.join(' | ') : ''}`);
      }
    }

    console.log('8. Contact form (request intercepted; nothing stored)');
    await go('/contact');
    const filled = await ev(`(() => {
      const set = (sel, v) => { const el = document.querySelector(sel); if (!el) return false; const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; };
      const ok = set('#name', 'Journey Test') && set('#email', 'journey.test@example.com') && set('#message', 'Please share the BITSAT 2026 batch schedule. (automated journey test)');
      const c = document.querySelector('input[name="consent"]'); if (c && !c.checked) c.click();
      return ok && !!c;
    })()`);
    check(filled, 'contact form fields filled');
    await sleep(3500); // the form rejects submissions made too quickly (anti-spam timer)
    await ev(`(() => { const b = document.querySelector('form button[type="submit"]'); if (b) b.click(); return !!b; })()`);
    check(await waitFor(`/We have received your enquiry/.test(document.body.innerText) && /ENQ-JOURNEY-TEST/.test(document.body.innerText)`, 15000), 'success message with the reference is shown');
    const payload = (() => { try { return JSON.parse(intercepted[0] || '{}'); } catch { return {}; } })();
    check(intercepted.length === 1 && payload.email === 'journey.test@example.com' && payload.consent === true, `exactly one POST /api/contact intercepted with the entered data (${intercepted.length})`);

    ws.close();
  } finally {
    await cleanup();
  }
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
