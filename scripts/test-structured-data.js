#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — public structured-data (JSON-LD) regression test (READ-ONLY, reproducible)
//
//   PUBLIC_QA_BASE=http://localhost:3005 node scripts/test-structured-data.js
//
// Promoted from the Phase 2 acceptance scratch check (26 pages / 8 JSON-LD blocks against the
// isolated acceptance dataset). The page list is built from the live catalogue APIs, so it follows
// the data rather than hard-coded slugs. It verifies:
//   1. every page returns HTTP 200 and every JSON-LD block parses, declares a schema.org @context
//      and has an @type;
//   2. every 10Q-owned URL inside JSON-LD uses the canonical https://10qchallenge.tech (no
//      10qchallenge.com or the old .in site, no www, no http) — the canonical SEO domain;
//   3. pages that must carry structured data do: home, course listing, each course page and each
//      blog article;
//   4. structured prices: each course page's Offer price equals the catalogue selling price
//      (PricingEngine-backed /api/courses) in INR;
//   5. coverage does not silently shrink: at least STRUCTURED_DATA_MIN_PAGES pages (default 25) and
//      STRUCTURED_DATA_MIN_BLOCKS JSON-LD blocks (default 7) — the isolated-dataset baseline.
//      Baseline history: 26 pages / 8 blocks with two public courses; 25 / 7 since Course 1
//      ("bitsat-2026-master-crash-course", testing-only) was archived on 2026-12-04 (owner decision):
//      exactly its course page and that page's one JSON-LD block left the public site. Change these
//      defaults only together with a documented catalogue change;
//   6. the legacy MentorshipDetail.jsx view's JSON-LD uses the canonical domain.
// Sends only GET requests and refuses production hosts. No scratchpad or external dependencies.
// ==============================================================================
const fs = require('fs');
const path = require('path');

const BASE = String(process.env.PUBLIC_QA_BASE || 'http://localhost:3005').replace(/\/$/, '');
if (/10qchallenge\.(in|com|tech)/i.test(BASE)) { console.error('[GUARD] Refusing to run against a production host.'); process.exit(2); }
const MIN_PAGES = Number(process.env.STRUCTURED_DATA_MIN_PAGES || 25); // 26 before the Course 1 archive (see header)
const MIN_BLOCKS = Number(process.env.STRUCTURED_DATA_MIN_BLOCKS || 7); // 8 before the Course 1 archive (see header)
const CANONICAL = 'https://10qchallenge.tech';
const LEGACY_VIEW = path.resolve(__dirname, '..', 'frontend', 'src', 'views', 'MentorshipDetail.jsx');

let passed = 0, failed = 0;
const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); c ? passed++ : failed++; };
const getData = async (p) => { const r = await fetch(BASE + p); if (!r.ok) throw new Error(`${p} -> ${r.status}`); return (await r.json()).data || []; };
// Entity nodes of a JSON-LD document. An @graph wrapper ({ @context, @graph }) is a container, not an
// entity, so only its members are returned (and only they must carry @type).
const nodesOf = (doc) => (Array.isArray(doc) ? doc : [doc]).filter(Boolean).flatMap((d) => (Array.isArray(d['@graph']) ? d['@graph'] : [d]));

(async () => {
  try { await fetch(`${BASE}/robots.txt`); } catch { console.error(`[SKIP] site not reachable at ${BASE}`); process.exit(2); }
  const courses = await getData('/api/courses');
  const exams = await getData('/api/exams');
  const tests = await getData('/api/test-series');
  const blogs = await getData('/api/blogs');
  const mentorHtml = await (await fetch(BASE + '/mentorship')).text();
  const mentorship = [...new Set([...mentorHtml.matchAll(/href="(\/mentorship\/[^"#?]+)"/g)].map((m) => m[1]))];

  const coursePages = courses.map((c) => `/courses/${c.slug}`);
  const blogPages = blogs.slice(0, 3).map((b) => `/blog/${b.slug}`);
  const pages = ['/', '/courses', '/exams', '/test-series', '/mentorship', '/pricing', '/blog', '/about', '/contact', ...mentorship,
    ...coursePages, ...exams.map((e) => `/exam/${e.slug}`), ...tests.slice(0, 3).map((t) => `/test-series/${t.slug}`), ...blogPages];
  const mustHaveLd = new Set(['/', '/courses', ...coursePages, ...blogPages]);

  console.log('1-3. Validity, canonical URLs and required structured data');
  const docsByPage = new Map();
  let blocks = 0;
  for (const p of pages) {
    const res = await fetch(BASE + p);
    const html = await res.text();
    const raw = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    const docs = raw.map((r) => { try { return JSON.parse(r); } catch { return undefined; } });
    docsByPage.set(p, docs.filter(Boolean));
    blocks += raw.length;
    const problems = [];
    if (res.status !== 200) problems.push(`HTTP ${res.status}`);
    if (docs.some((d) => d === undefined)) problems.push('unparseable JSON-LD');
    for (const d of docs.filter(Boolean)) {
      for (const top of Array.isArray(d) ? d : [d]) {
        if (!/^https?:\/\/schema\.org\/?$/.test(String(top && top['@context']))) problems.push('missing schema.org @context');
        if (!nodesOf(top).every((n) => n['@type'])) problems.push('node without @type');
      }
    }
    const own = [...raw.join(' ').matchAll(/https?:\/\/(?:www\.)?10qchallenge\.[a-z]+[^"\s]*/gi)].map((m) => m[0]);
    const bad = own.filter((u) => !(u === CANONICAL || u.startsWith(CANONICAL + '/')));
    if (bad.length) problems.push(`non-canonical: ${[...new Set(bad)].join(', ')}`);
    if (mustHaveLd.has(p) && raw.length === 0) problems.push('expected JSON-LD, found none');
    check(problems.length === 0, `${p}: ${raw.length} block(s), ${own.length} own URL(s)${problems.length ? ' — ' + [...new Set(problems)].join('; ') : ''}`);
  }

  console.log('\n4. Structured prices match the catalogue');
  for (const c of courses) {
    const sell = Number(c.discountedPrice ?? c.price);
    const offers = (docsByPage.get(`/courses/${c.slug}`) || []).flatMap(nodesOf).map((n) => n.offers).filter(Boolean).flatMap((o) => (Array.isArray(o) ? o : [o]));
    check(offers.length > 0 && offers.every((o) => Number(o.price) === sell && o.priceCurrency === 'INR'),
      `/courses/${c.slug}: Offer price = ${sell.toFixed(2)} INR (${offers.map((o) => `${o.price} ${o.priceCurrency}`).join(', ') || 'none'})`);
  }

  console.log('\n5. Coverage');
  check(pages.length >= MIN_PAGES, `${pages.length} pages checked (minimum ${MIN_PAGES}; ${mentorship.length} mentorship plan pages)`);
  check(blocks >= MIN_BLOCKS, `${blocks} JSON-LD blocks found (minimum ${MIN_BLOCKS})`);

  console.log('\n6. Legacy view source');
  const legacy = fs.readFileSync(LEGACY_VIEW, 'utf8');
  check(/sameAs:\s*'https:\/\/10qchallenge\.tech'/.test(legacy) && !/10qchallenge\.(com|in)\b/.test(legacy), 'MentorshipDetail.jsx JSON-LD sameAs = https://10qchallenge.tech, no .com or old .in reference');

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
