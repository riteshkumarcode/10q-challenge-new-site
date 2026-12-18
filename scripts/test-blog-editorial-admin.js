#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — blog editorial fields + article preview (admin HTTP tests, ISOLATED server only).
//
//   ISOLATED_ENV_ROOT=D:/env BLOG_QA_BASE=http://localhost:3471 node scripts/test-blog-editorial-admin.js
//
// Writes to the isolated environment's blog store only (refuses non-local servers and requires
// the isolated environment's synthetic credentials). Covers: saving editorial fields the way the
// admin editor does, public rendering (takeaways, author, reviewer, Updated, callouts, JSON-LD),
// SEO / content / cover preserved, server-side validation, script injection, removal, the admin
// render-preview API (auth), token preview, draft → publish.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');

const BASE = (process.env.BLOG_QA_BASE || '').replace(/\/$/, '');
const ROOT = process.env.ISOLATED_ENV_ROOT || '';
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(BASE)) { console.error('BLOG_QA_BASE must be a local isolated server.'); process.exit(2); }
const credsFile = path.join(ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json');
if (!ROOT || !fs.existsSync(credsFile)) { console.error('ISOLATED_ENV_ROOT must be an isolated environment (synthetic credentials file).'); process.exit(2); }
const accounts = JSON.parse(fs.readFileSync(credsFile, 'utf8')).accounts;

let passed = 0;
const failures = [];
const check = (name, cond, detail = '') => { if (cond) passed++; else failures.push(`${name}${detail ? ` — ${detail}` : ''}`); };

// A logged-in session: cookie jar + CSRF token (mutations need x-csrf-token).
async function login(key) {
  const acct = accounts[key];
  const jar = new Map();
  const absorb = (res) => { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } };
  const sess = { jar, absorb, csrf: null };
  const res = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", Origin: BASE }, body: JSON.stringify({ email: acct.email, password: acct.password }) });
  if (res.status !== 200) throw new Error(`login ${key}: ${res.status}`);
  absorb(res);
  sess.csrf = (await call(sess, "GET", "/api/auth/csrf")).json.csrfToken;
  return sess;
}
async function call(sess, method, url, body) {
  const headers = { Origin: BASE };
  if (sess) { headers.cookie = [...sess.jar].map(([k, v]) => `${k}=${v}`).join("; "); if (sess.csrf && method !== "GET") headers["x-csrf-token"] = sess.csrf; }
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(BASE + url, { method, redirect: "manual", headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (sess) sess.absorb(res);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, text, json };
}
// React separates adjacent text nodes with <!-- --> in server HTML; drop them for matching.
const page = async (slug) => { const r = await call(null, "GET", `/blog-detail/${slug}`); r.text = r.text.replace(/<!-- -->/g, ""); return r; };
const ld = (html, type) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).find((x) => x['@type'] === type);
const meta = (html) => ({
  title: (html.match(/<title>([\s\S]*?)<\/title>/) || [])[1],
  description: (html.match(/<meta name="description" content="([^"]*)"/) || [])[1],
  canonical: (html.match(/<link rel="canonical" href="([^"]*)"/) || [])[1],
});
const prose = (html) => (html.match(/<div id="blog-article-body" class="blog-prose">([\s\S]*?)<\/div><footer class="blog-endmatter"/) || [])[1] || '';

// The payload the admin editor builds from a loaded record (app/admin/blogs/page.tsx handleOpenEdit → handleSubmit).
function editorPayload(b, editorial) {
  const p = {
    title: b.title.trim(), slug: b.slug.trim(), excerpt: (b.excerpt || '').trim() || b.title.trim(),
    content: b.content, author: (b.author || '').trim(), authorId: b.authorId || undefined, category: (b.category || '').trim(),
    readTime: b.readTime, coverImage: b.coverImage || '', coverImageAlt: (b.coverImageAlt || '').trim(),
    coverImageCaption: (b.coverImageCaption || '').trim() || undefined, tags: b.tags, status: b.status,
    scheduledPublishAt: b.scheduledPublishAt || undefined,
    seo: {
      seoTitle: b.seo?.seoTitle || b.title, metaDescription: b.seo?.metaDescription || b.excerpt,
      focusKeyword: b.seo?.focusKeyword || undefined, canonicalUrl: b.seo?.canonicalUrl || `https://10qchallenge.tech/blog-detail/${b.slug}`,
      robotsIndex: b.seo?.robotsIndex !== false, robotsFollow: b.seo?.robotsFollow !== false,
      ogTitle: b.seo?.ogTitle || b.title, ogDescription: b.seo?.ogDescription || b.excerpt,
      ogImage: b.seo?.ogImage || b.coverImage || '', twitterCard: b.seo?.twitterCard || 'summary_large_image',
    },
    editorial,
    revisionSummary: 'Updated via CMS (Published)',
  };
  return JSON.parse(JSON.stringify(p));
}

(async () => {
  const admin = await login('admin');
  const student = await login('student');
  const list = (await call(admin, 'GET', '/api/admin/blogs')).json.data;
  const target = list.find((b) => b.status === 'Published' && b.legacySource && /<h2/.test(b.content) && b.coverImage);
  const noCover = list.find((b) => b.status === 'Published' && b.legacySource && !b.coverImage);
  const before = (await call(admin, 'GET', `/api/admin/blogs/${target.id}`)).json.data;
  const pubBefore = await page(target.slug);
  const metaBefore = meta(pubBefore.text);
  const proseBefore = prose(pubBefore.text);
  check('public page before edit 200', pubBefore.status === 200);
  check('no editorial on the imported record', before.editorial === undefined);

  // ---- 1. Save editorial fields exactly as the editor does.
  const firstH2 = (proseBefore.match(/<h2 id="([^"]+)">/) || [])[1];
  const secondH2At = proseBefore.indexOf('<h2', proseBefore.indexOf(`<h2 id="${firstH2}">`) + 5);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const editorial = {
    keyTakeaways: ['First takeaway for testing.', 'Second takeaway with <b>tags</b> removed.'],
    author: { name: 'Test Author', designation: 'Physics Faculty', bio: 'Synthetic bio for the isolated test.', image: '' },
    reviewer: { name: 'Test Reviewer', designation: '', image: '' },
    contentUpdatedAt: yesterday,
    callouts: [{ type: 'exam-update', title: 'Dates confirmed', text: 'Synthetic callout text.', afterHeadingId: firstH2 }],
  };
  const save = await call(admin, 'PUT', `/api/admin/blogs/${target.id}`, editorPayload(before, editorial));
  check('editor save with editorial fields → 200', save.status === 200, save.text.slice(0, 200));
  const after = (await call(admin, 'GET', `/api/admin/blogs/${target.id}`)).json.data;
  check('takeaways stored as plain text', JSON.stringify(after.editorial.keyTakeaways) === JSON.stringify(['First takeaway for testing.', 'Second takeaway with tags removed.']));
  for (const k of ['content', 'slug', 'title', 'excerpt', 'coverImage', 'coverImageAlt', 'publishedAt', 'category', 'author', 'readTime']) {
    check(`record ${k} unchanged by the save`, JSON.stringify(after[k]) === JSON.stringify(before[k]));
  }
  for (const k of ['seoTitle', 'metaDescription', 'canonicalUrl', 'robotsIndex', 'robotsFollow', 'ogImage']) {
    check(`record seo.${k} unchanged`, JSON.stringify(after.seo[k]) === JSON.stringify(before.seo[k]));
  }

  const pub = await page(target.slug);
  const html = pub.text;
  check('public page 200 after save', pub.status === 200);
  check('title / description / canonical unchanged', JSON.stringify(meta(html)) === JSON.stringify(metaBefore), JSON.stringify(meta(html)));
  check('key takeaways rendered', html.includes('Key takeaways') && html.includes('First takeaway for testing.'));
  check('author + designation in byline', /By <strong>Test Author<\/strong>, Physics Faculty/.test(html));
  check('reviewer in byline', html.includes('Reviewed by <strong>Test Reviewer</strong>'));
  check('Updated date shown', /Updated <time dateTime="[^"]+">/.test(html));
  check('author bio box shown', html.includes('About Test Author') && html.includes('Synthetic bio for the isolated test.'));
  const p2 = prose(html);
  const calloutAt = p2.indexOf('blog-callout--exam-update');
  const h1At = p2.indexOf(`<h2 id="${firstH2}">`);
  const nextH2 = p2.indexOf('<h2', h1At + 5);
  check('callout placed at the end of the chosen section', calloutAt > h1At && (secondH2At < 0 || calloutAt < nextH2), `${h1At} ${calloutAt} ${nextH2}`);
  check('callout label', p2.includes('Exam update: Dates confirmed'));
  check('article content otherwise unchanged', p2.replace(/<aside class="blog-callout[\s\S]*?<\/aside>/g, '') === proseBefore);
  const posting = ld(html, 'BlogPosting');
  check('JSON-LD author is the entered person', posting.author['@type'] === 'Person' && posting.author.name === 'Test Author' && posting.author.jobTitle === 'Physics Faculty');
  check('JSON-LD editor = reviewer', posting.editor && posting.editor.name === 'Test Reviewer');
  check('JSON-LD dateModified = content update date', posting.dateModified.slice(0, 10) === yesterday && posting.datePublished === new Date(before.publishedAt).toISOString());

  // ---- 2. Validation (server-side) — each rejected, nothing written.
  const bad = [
    ['future date', { ...editorial, contentUpdatedAt: '2099-01-01' }],
    ['impossible date', { ...editorial, contentUpdatedAt: '2026-02-31' }],
    ['callout with unknown section format', { ...editorial, callouts: [{ type: 'tip', text: 'x', afterHeadingId: '../x' }] }],
    ['callout without type', { ...editorial, callouts: [{ type: 'bogus', text: 'x', afterHeadingId: firstH2 }] }],
    ['javascript: image', { ...editorial, author: { ...editorial.author, image: 'javascript:alert(1)' } }],
    ['bio without name', { ...editorial, author: { name: '', bio: 'Claims without a name' } }],
    ['too many takeaways', { ...editorial, keyTakeaways: Array.from({ length: 11 }, (_, i) => `T${i}`) }],
  ];
  for (const [name, ed] of bad) {
    const r = await call(admin, 'PUT', `/api/admin/blogs/${target.id}`, { editorial: ed });
    check(`rejected: ${name}`, r.status === 400 && r.json && r.json.error, `${r.status} ${r.text.slice(0, 120)}`);
  }
  const afterBad = (await call(admin, 'GET', `/api/admin/blogs/${target.id}`)).json.data;
  check('rejected saves wrote nothing', JSON.stringify(afterBad.editorial) === JSON.stringify(after.editorial) && afterBad.updatedAt === after.updatedAt);

  // ---- 3. Script injection is neutralised.
  const xss = await call(admin, 'PUT', `/api/admin/blogs/${target.id}`, { editorial: { ...editorial, keyTakeaways: ['<script>alert(1)</script>Safe', '<img src=x onerror=alert(1)>Two'], callouts: [{ type: 'tip', title: '<b onclick=x>T</b>', text: '<script>bad()</script>"quoted" & <i>text</i>', afterHeadingId: firstH2 }] } });
  check('injection payload saved as text', xss.status === 200, xss.text.slice(0, 120));
  const xh = (await page(target.slug)).text;
  check('no injected script / handlers rendered', !/<script>alert|<script>bad|onerror=|onclick=/.test(xh.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '')));
  check('callout text escaped', /&quot;quoted&quot; &amp; text|"quoted" &amp; text/.test(xh));

  // ---- 4. Updates without the editorial key keep it; null removes it.
  const keep = await call(admin, 'PUT', `/api/admin/blogs/${target.id}`, { tags: before.tags });
  const kept = (await call(admin, 'GET', `/api/admin/blogs/${target.id}`)).json.data;
  check('update without editorial keeps it', keep.status === 200 && !!kept.editorial && kept.editorial.callouts.length === 1);
  const clear = await call(admin, 'PUT', `/api/admin/blogs/${target.id}`, editorPayload(before, null));
  const cleared = (await call(admin, 'GET', `/api/admin/blogs/${target.id}`)).json.data;
  check('editorial null removes it', clear.status === 200 && cleared.editorial === undefined);
  const back = (await page(target.slug)).text;
  check('page back to Editorial Team, no Updated', back.includes('By <strong>10Q Challenge Editorial Team</strong>') && !/Updated <time/.test(back));
  check('dateModified back to datePublished', (() => { const p = ld(back, 'BlogPosting'); return p.dateModified === p.datePublished; })());
  check('content identical after the round trip', prose(back) === proseBefore);

  // ---- 5. Article without a cover keeps having none after an editor save.
  if (noCover) {
    const nb = (await call(admin, 'GET', `/api/admin/blogs/${noCover.id}`)).json.data;
    const r = await call(admin, 'PUT', `/api/admin/blogs/${noCover.id}`, editorPayload(nb, null));
    const na = (await call(admin, 'GET', `/api/admin/blogs/${noCover.id}`)).json.data;
    check('no-cover article stays without cover', r.status === 200 && !na.coverImage && na.content === nb.content, String(na.coverImage));
  }

  // ---- 6. Admin render-preview API (same pipeline, unsaved fields, auth).
  const fields = { id: target.id, title: 'Unsaved title', content: '<h2>Alpha</h2><p>One</p><table><tr><td>x</td></tr></table><h2>Beta</h2><p>Two</p>', excerpt: 'E', tags: [], editorial: { callouts: [{ type: 'warning', text: 'Careful', afterHeadingId: 'alpha' }] } };
  const anon = await call(null, 'POST', '/api/admin/blogs/render-preview', fields);
  check('render-preview requires login', anon.status === 401 || anon.status === 403, String(anon.status));
  const stu = await call(student, 'POST', '/api/admin/blogs/render-preview', fields);
  check('render-preview refuses students', stu.status === 401 || stu.status === 403, String(stu.status));
  const rp = await call(admin, 'POST', '/api/admin/blogs/render-preview', fields);
  const v = rp.json && rp.json.view;
  check('render-preview returns rendered HTML', rp.status === 200 && v && v.contentHtml.includes('<h2 id="alpha">') && v.contentHtml.includes('<div class="blog-table"'), rp.text.slice(0, 200));
  check('render-preview places callout', v && /id="alpha">Alpha<\/h2><p>One<\/p><div class="blog-table"[\s\S]*<aside class="blog-callout blog-callout--warning"[\s\S]*<h2 id="beta">/.test(v.contentHtml));
  check('render-preview lists H2 sections', JSON.stringify(rp.json.sections) === JSON.stringify([{ id: 'alpha', text: 'Alpha' }, { id: 'beta', text: 'Beta' }]));
  check('render-preview wrote nothing', (await call(admin, 'GET', `/api/admin/blogs/${target.id}`)).json.data.title === before.title);
  const pv = await call(admin, 'GET', '/preview/blog');
  check('admin preview page loads for admin', pv.status === 200);
  const pva = await call(null, 'GET', '/preview/blog');
  check('admin preview page guarded', [302, 303, 307, 308, 401, 403].includes(pva.status), String(pva.status));

  // ---- 7. Draft with editorial → token preview (same design) → publish.
  const slug = `qa-editorial-draft-${Date.now()}`;
  const created = await call(admin, 'POST', '/api/admin/blogs', { title: 'QA editorial draft', slug, excerpt: 'Draft excerpt', content: '<h2>Intro</h2><p>Hello draft.</p><h2>FAQs</h2><h3>Is this a test?</h3><p>Yes it is.</p><h3>Is it isolated?</h3><p>Yes, isolated.</p>', category: 'BITSAT', tags: ['QA'], status: 'Draft', coverImage: '', editorial: { keyTakeaways: ['Draft takeaway'] } });
  check('create draft with editorial → 2xx', created.status < 300 && created.json && created.json.success, created.text.slice(0, 200));
  const draft = created.json && (created.json.data || created.json.blog);
  check('new article has no seeded author', draft && (draft.author || '') === '', draft && draft.author);
  check('draft not public', (await page(slug)).status === 404);
  const tok = await call(admin, 'POST', '/api/admin/blogs/preview-token', { blogId: draft.id });
  const tp = await call(null, 'GET', tok.json.previewUrl);
  check('token preview renders the article design', tp.status === 200 && tp.text.includes('class="blog-page"') && tp.text.includes('Draft takeaway') && tp.text.includes('Preview'));
  check('token preview is noindex', /<meta name="robots" content="noindex, nofollow"/.test(tp.text));
  const badTok = await call(null, 'GET', '/blog/preview?token=invalid');
  check('invalid token shows the not-valid message', badTok.status === 200 && badTok.text.includes('Preview link not valid') && !badTok.text.includes('Draft takeaway'));
  const publish = await call(admin, 'PATCH', `/api/admin/blogs/${draft.id}`, { action: 'publish' });
  check('publish → 200', publish.status === 200, publish.text.slice(0, 120));
  const live = await page(slug);
  check('published article public with the new design', live.status === 200 && live.text.includes('Draft takeaway') && live.text.includes('By <strong>10Q Challenge Editorial Team</strong>'));
  check('FAQPage emitted for visible H3 FAQs', (() => { const f = ld(live.text, 'FAQPage'); return f && f.mainEntity.length === 2 && f.mainEntity[0].acceptedAnswer.text === 'Yes it is.'; })());

  console.log(`passed ${passed}, failed ${failures.length}`);
  for (const f of failures) console.log(' - FAIL ' + f);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
