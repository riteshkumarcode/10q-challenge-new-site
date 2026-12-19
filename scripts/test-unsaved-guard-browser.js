#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Global unsaved-changes guard + server drafts, in a real browser (headless Chrome
// over CDP). Isolated environments only.
//   ISOLATED_ENV_ROOT=<env> ISOLATED_PORT=<port> [CHROME=<path>] [SHOTS=<dir>] node scripts/test-unsaved-guard-browser.js
// Covers: sidebar link / browser Back intercepted; Stay keeps the input; Discard leaves without
// creating anything; Save Draft & Leave navigates only after the server saved the draft; a failed
// draft save (network blocked) stays on the page with the input intact; the saved draft is offered
// and restored on the next open; refresh / tab close raise the native beforeunload confirmation;
// a clean form leaves without any prompt.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const ROOT = process.env.ISOLATED_ENV_ROOT && fs.realpathSync.native(path.resolve(process.env.ISOLATED_ENV_ROOT));
if (!ROOT) { console.error('[GUARD] ISOLATED_ENV_ROOT is required'); process.exit(2); }
const rel = path.relative(REPO, ROOT);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error('[GUARD] environment must be outside the repository'); process.exit(2); }
if (JSON.parse(fs.readFileSync(path.join(ROOT, 'ISOLATED_HTTP_SUITE_ENV.json'), 'utf8')).purpose !== 'isolated-http-suites') { console.error('[GUARD] not an isolated environment'); process.exit(2); }
const creds = JSON.parse(fs.readFileSync(path.join(ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), 'utf8')).accounts;
const BASE = `http://localhost:${Number(process.env.ISOLATED_PORT || 3005)}`;
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SHOTS = process.env.SHOTS || null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NAME = '[GUARD-SUITE] Unsaved subject';

(async () => {
  const login = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE }, body: JSON.stringify({ email: creds.admin.email, password: creds.admin.password }) });
  assert.strictEqual(login.status, 200, 'admin login');
  const jar = login.headers.getSetCookie().map((c) => { const [kv] = c.split(';'); const i = kv.indexOf('='); return [kv.slice(0, i).trim(), kv.slice(i + 1)]; });
  const cookieHeader = jar.map(([k, v]) => `${k}=${v}`).join('; ');
  const api = async (url) => (await fetch(BASE + url, { headers: { cookie: cookieHeader } })).json();

  const port = 9400 + Math.floor(Math.random() * 400);
  const prof = fs.mkdtempSync(path.join(require('os').tmpdir(), 'guard-prof-'));
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--window-size=1366,900', 'about:blank']);
  const results = [];
  try {
    let list; for (let i = 0; i < 60; i++) { try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); break; } catch { await sleep(250); } }
    const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let id = 0; const pend = {}; const listeners = [];
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; } else if (d.method) listeners.forEach((l) => l(d)); };
    const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
    const evalJs = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300)); return r.result.result.value; };
    const waitFor = async (expr, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await evalJs(expr).catch(() => false)) return true; await sleep(200); } throw new Error('timeout: ' + expr); };
    const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(s.result.data, 'base64')); };
    const step = async (sid, title, fn) => { try { await fn(); results.push('PASS'); console.log(`PASS ${sid} ${title}`); } catch (e) { results.push('FAIL'); console.log(`FAIL ${sid} ${title}\n     ${String(e.message).slice(0, 400)}`); await shot('FAIL-' + sid); } };

    await send('Page.enable'); await send('Network.enable'); await send('Runtime.enable');
    for (const [name, value] of jar) await send('Network.setCookie', { name, value, url: BASE });
    let dialog = null;
    listeners.push((d) => { if (d.method === 'Page.javascriptDialogOpening') dialog = d.params; });

    const clickText = (txt) => evalJs(`(() => { const el = [...document.querySelectorAll('button, a')].find((b) => b.textContent.trim().includes(${JSON.stringify(txt)})); if (!el) return false; el.click(); return true; })()`);
    const typeInto = (placeholder, value) => evalJs(`(() => { const el = document.querySelector('input[placeholder=${JSON.stringify(placeholder)}]'); if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const modalShown = `!!document.getElementById('unsaved-title') && document.getElementById('unsaved-title').textContent === 'You have unsaved changes.'`;
    const nameValue = `(document.querySelector('input[placeholder="e.g. Physics"]') || {}).value`;
    const openDirtyForm = async () => {
      await send('Page.navigate', { url: BASE + '/admin/subjects' });
      await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Add New Subject'))`, 60000);
      await sleep(600);
      assert.ok(await clickText('Add New Subject'), 'open create form');
      await waitFor(`!!document.querySelector('input[placeholder="e.g. Physics"]')`);
      await sleep(500);
      assert.ok(await typeInto('e.g. Physics', NAME), 'type name');
      // A real (trusted) click gives the page user activation, which browsers require before they
      // show the beforeunload confirmation.
      const box = await evalJs(`(() => { const r = document.querySelector('input[placeholder="e.g. Physics"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
      await sleep(900); // guard polls dirtiness (sentinel) every 400 ms
    };
    const sidebarLink = `(() => { const a = [...document.querySelectorAll('a[href="/admin/exams"]')][0]; if (!a) return false; a.click(); return true; })()`;

    await step('G1', 'sidebar link while dirty: modal with the exact title/body/buttons; Stay keeps the input', async () => {
      await openDirtyForm();
      assert.ok(await evalJs(sidebarLink), 'sidebar link present');
      await waitFor(modalShown, 5000);
      const body = await evalJs(`document.querySelector('[aria-labelledby="unsaved-title"]')?.textContent || document.body.textContent`);
      assert.ok(body.includes('Your changes have not been saved. Would you like to save them as a draft before leaving?'), 'body text');
      for (const b of ['Save Draft & Leave', 'Discard Changes', 'Stay on This Page']) assert.ok(body.includes(b), 'button ' + b);
      await shot('guard-modal-desktop');
      assert.ok(await clickText('Stay on This Page'));
      await sleep(500);
      assert.ok(!(await evalJs(modalShown)), 'modal closed');
      assert.strictEqual(await evalJs('location.pathname'), '/admin/subjects');
      assert.strictEqual(await evalJs(nameValue), NAME, 'input kept');
    });

    await step('G2', 'browser Back while dirty is intercepted; Stay keeps the page and input', async () => {
      await evalJs('history.back()');
      await waitFor(modalShown, 5000);
      assert.ok(await clickText('Stay on This Page'));
      await sleep(600);
      assert.strictEqual(await evalJs('location.pathname'), '/admin/subjects');
      assert.strictEqual(await evalJs(nameValue), NAME);
    });

    await step('G3', 'refresh while dirty raises the native beforeunload confirmation (dismissed -> stays)', async () => {
      dialog = null;
      const reload = send('Page.reload');
      for (let i = 0; i < 40 && !dialog; i++) await sleep(150);
      assert.ok(dialog && dialog.type === 'beforeunload', 'beforeunload dialog: ' + JSON.stringify(dialog));
      await send('Page.handleJavaScriptDialog', { accept: false });
      await reload;
      await sleep(600);
      assert.strictEqual(await evalJs(nameValue), NAME, 'input still there');
    });

    await step('G4', 'Discard Changes leaves without creating the record or a draft', async () => {
      assert.ok(await evalJs(sidebarLink));
      await waitFor(modalShown, 5000);
      assert.ok(await clickText('Discard Changes'));
      await waitFor(`location.pathname === '/admin/exams'`, 20000);
      const subs = await api('/api/admin/subjects');
      assert.ok(!subs.data.some((s) => s.subjectName === NAME), 'no subject created');
      const d = await api('/api/admin/drafts?entityType=subject&entityKey=new');
      assert.strictEqual(d.draft, null, 'no draft saved');
    });

    await step('G5', 'failed draft save (network blocked): stays on the page, input kept, clear error', async () => {
      await openDirtyForm();
      await send('Fetch.enable', { patterns: [{ urlPattern: '*api/admin/drafts*', requestStage: 'Request' }] });
      const onPause = (d) => { if (d.method === 'Fetch.requestPaused') send('Fetch.failRequest', { requestId: d.params.requestId, errorReason: 'InternetDisconnected' }); };
      listeners.push(onPause);
      assert.ok(await evalJs(sidebarLink));
      await waitFor(modalShown, 5000);
      assert.ok(await clickText('Save Draft & Leave'));
      await waitFor(`document.body.textContent.includes('NOT saved to the server') || document.body.textContent.includes('could not be saved')`, 10000);
      await shot('guard-save-failed');
      assert.strictEqual(await evalJs('location.pathname'), '/admin/subjects', 'stayed');
      assert.ok(await evalJs(modalShown), 'modal still open');
      listeners.splice(listeners.indexOf(onPause), 1);
      await send('Fetch.disable');
      assert.ok(await clickText('Stay on This Page'));
      await sleep(400);
      assert.strictEqual(await evalJs(nameValue), NAME, 'input kept');
      const d = await api('/api/admin/drafts?entityType=subject&entityKey=new');
      assert.strictEqual(d.draft, null, 'nothing claimed as saved');
    });

    await step('G6', 'Save Draft & Leave navigates only after the server saved the draft', async () => {
      assert.ok(await evalJs(sidebarLink));
      await waitFor(modalShown, 5000);
      assert.ok(await clickText('Save Draft & Leave'));
      await waitFor(`location.pathname === '/admin/exams'`, 20000);
      const d = await api('/api/admin/drafts?entityType=subject&entityKey=new');
      assert.ok(d.draft && d.draft.data.subjectName === NAME, 'draft on server: ' + JSON.stringify(d).slice(0, 200));
      const subs = await api('/api/admin/subjects');
      assert.ok(!subs.data.some((s) => s.subjectName === NAME), 'record NOT created by saving a draft');
    });

    await step('G7', 'the saved draft is offered on the next open and restored on request', async () => {
      await send('Page.navigate', { url: BASE + '/admin/subjects' });
      await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Add New Subject'))`, 60000);
      await sleep(500);
      assert.ok(await clickText('Add New Subject'));
      await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Restore draft'))`, 10000);
      await shot('guard-restore-offer');
      assert.strictEqual(await evalJs(nameValue), '', 'not applied without consent');
      assert.ok(await clickText('Restore draft'));
      await sleep(500);
      assert.strictEqual(await evalJs(nameValue), NAME, 'restored');
      assert.ok(await evalJs(`document.body.textContent.includes('Draft saved on the server')`), 'status shows a server-saved draft');
    });

    await step('G8', 'closing the editor with Cancel while dirty asks; a clean form closes without prompting', async () => {
      assert.ok(await typeInto('e.g. Physics', NAME + ' edited'));
      await sleep(500);
      assert.ok(await clickText('Cancel'));
      await waitFor(modalShown, 5000);
      assert.ok(await clickText('Discard Changes'));
      await sleep(500);
      assert.ok(!(await evalJs(`!!document.querySelector('input[placeholder="e.g. Physics"]')`)), 'editor closed');
      const d = await api('/api/admin/drafts?entityType=subject&entityKey=new');
      assert.ok(d.draft, 'Discard never deletes a saved draft');
      // clean form: open and leave via the sidebar without any modal
      assert.ok(await clickText('Add New Subject'));
      await sleep(800);
      assert.ok(await clickText('Not now'), 'dismiss draft offer');
      await sleep(300);
      assert.ok(await evalJs(sidebarLink));
      await waitFor(`location.pathname === '/admin/exams'`, 20000);
      assert.ok(!(await evalJs(modalShown)), 'no prompt for a clean form');
    });

    await step('G9', 'after leaving, Back returns to the previous page normally (no stuck history entry)', async () => {
      await evalJs('history.back()');
      await waitFor(`location.pathname === '/admin/subjects'`, 20000);
      assert.ok(!(await evalJs(modalShown)));
    });
  } finally {
    try { chrome.kill(); } catch {}
    await sleep(500);
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
    // remove the suite's own draft (isolated environment)
    try {
      const csrf = (await (await fetch(BASE + '/api/auth/csrf', { headers: { cookie: cookieHeader } })).json()).csrfToken;
      await fetch(BASE + '/api/admin/drafts?entityType=subject&entityKey=new', { method: 'DELETE', headers: { cookie: cookieHeader, Origin: BASE, 'x-csrf-token': csrf } });
    } catch {}
  }
  const failed = results.filter((r) => r === 'FAIL').length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
