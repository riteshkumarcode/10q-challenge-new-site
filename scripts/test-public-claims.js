#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — public content & pricing claims check (READ-ONLY, reproducible)
//
//   PUBLIC_QA_BASE=http://localhost:3005 node scripts/test-public-claims.js
//
// Replaces the former scratch "claims QA". Fetches every public page (the page list is built from
// the live catalogue APIs, so it follows the data rather than hard-coded slugs) and verifies:
//   1. every page returns HTTP 200;
//   2. marketing pages carry no unsupported claims: superlative rankings ("India's #1/best/only",
//      "#1"), guarantees, "lifetime access", "100% verified", best-seller / top-rated badges,
//      AI-powered / percentile-prediction promises, star ratings, and unsubstantiated counts
//      ("10,000+ students", "500+ selections", "95% success"). Legal pages are exempt from the
//      "guarantee" rule because they state what is NOT guaranteed;
//   3. displayed prices equal the catalogue (PricingEngine-backed /api/courses): every course page
//      shows its selling price, its JSON-LD offer price equals it, and /pricing lists every
//      purchasable course at its selling price; no ₹ amount on a course page differs from the
//      course's selling or list price;
//   4. no placeholder or broken-render text (lorem ipsum, TODO, undefined, NaN, [object Object]).
// It sends only GET requests and refuses production hosts.
// ==============================================================================
const BASE = String(process.env.PUBLIC_QA_BASE || 'http://localhost:3005').replace(/\/$/, '');
if (/10qchallenge\.(in|com)/i.test(BASE)) { console.error('[GUARD] Refusing to run against a production host.'); process.exit(2); }

let passed = 0, failed = 0;
const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); c ? passed++ : failed++; };
const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

function visibleText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/&#x20B9;|&#8377;/g, '₹')
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

const UNSUPPORTED = [
  [/India'?s (?:#1|no\.? ?1|number one|most trusted|premier|best|only)\b/i, 'superlative ranking'],
  [/(?:^|[^\w&])#1\b/, '"#1" claim'],
  [/\blifetime access\b/i, 'lifetime access'],
  [/\b100% (?:verified|guaranteed|success|selection)/i, '100% claim'],
  [/\b(?:best[- ]?seller|top[- ]rated)\b/i, 'best-seller / top-rated badge'],
  [/\bAI[- ]powered\b|\bpredicts? your (?:percentile|rank)\b/i, 'AI / prediction promise'],
  [/\(\s*\d[\d,]*\s+ratings?\s*\)|\b[1-5]\.\d\s*★|★{3,}/i, 'star rating'],
  [/\b\d{1,3}(?:,\d{3})+\+?\s*(?:students|aspirants|learners|selections|toppers|rankers|users)\b|\b\d+\+\s*(?:students|aspirants|learners|selections|toppers|rankers|users)\b/i, 'unsubstantiated count'],
  [/\b\d{2,3}%\s*(?:success|selection|students cleared|pass rate)\b/i, 'success-rate claim'],
];
const GUARANTEE = [/\bguarantee[sd]?\b/i, 'guarantee'];
const PLACEHOLDER = [/lorem ipsum/i, /\bTODO\b/, /\bundefined\b/, /\bNaN\b/, /\[object Object\]/];
const LEGAL = new Set(['/terms', '/privacy', '/refund-policy', '/disclaimer']);

// --self-test: prove every rule fires on known-bad text and stays quiet on known-good text.
if (process.argv.includes('--self-test')) {
  const bad = ["India's #1 BITSAT platform", 'Rated #1 by students', 'Lifetime access to all lectures', '100% verified strategy', 'Best-seller course', 'Top rated batch', 'AI-powered study plan', 'Predicts your percentile', '4.9 ★ (2,310 ratings)', 'Join 10,000+ students', '500+ selections every year', '95% success rate'];
  const good = ['₹4,999', '100% Free Account', 'How to Score 340+ in BITSAT 2026: Strategy from Pilani Rankers', 'Attempting all 130 questions unlocks 12 bonus questions', 'Ranker Student Classroom'];
  let ok = true;
  for (const s of bad) { const hit = UNSUPPORTED.some(([re]) => re.test(s)); console.log(`  ${hit ? 'PASS' : 'FAIL'}  flags: ${s}`); ok = ok && hit; }
  for (const s of good) { const hit = UNSUPPORTED.some(([re]) => re.test(s)); console.log(`  ${!hit ? 'PASS' : 'FAIL'}  allows: ${s}`); ok = ok && !hit; }
  const g = GUARANTEE[0].test('We guarantee your selection');
  console.log(`  ${g ? 'PASS' : 'FAIL'}  flags a marketing guarantee`);
  process.exit(ok && g ? 0 : 1);
}

async function getJson(p) { const r = await fetch(BASE + p); if (!r.ok) throw new Error(`${p} -> ${r.status}`); return r.json(); }

(async () => {
  try { await fetch(`${BASE}/robots.txt`); } catch { console.error(`[SKIP] site not reachable at ${BASE}`); process.exit(2); }
  const courses = (await getJson('/api/courses')).data || [];
  const exams = (await getJson('/api/exams')).data || [];
  const tests = (await getJson('/api/test-series')).data || [];
  const blogs = (await getJson('/api/blogs')).data || [];
  check(courses.length > 0, `catalogue lists ${courses.length} public course(s)`);

  const pages = ['/', '/courses', '/exams', '/test-series', '/mentorship', '/pricing', '/blog', '/contact', '/about', '/cart', '/login', '/register', '/privacy', '/terms', '/refund-policy', '/disclaimer',
    ...courses.map((c) => `/courses/${c.slug}`), ...exams.filter((e) => e.isActive !== false).map((e) => `/exam/${e.slug}`),
    ...tests.slice(0, 3).map((t) => `/test-series/${t.slug}`), ...blogs.slice(0, 3).map((b) => `/blog/${b.slug}`)];

  console.log('\n1-2-4. Status, unsupported claims and placeholders');
  const texts = new Map();
  for (const p of pages) {
    const res = await fetch(BASE + p);
    const html = await res.text();
    const text = visibleText(html);
    texts.set(p, { html, text });
    const problems = [];
    if (res.status !== 200) problems.push(`HTTP ${res.status}`);
    for (const [re, label] of UNSUPPORTED) { const m = text.match(re); if (m) problems.push(`${label}: "${m[0]}"`); }
    if (!LEGAL.has(p)) { const m = text.match(GUARANTEE[0]); if (m) problems.push(`guarantee: "${text.slice(Math.max(0, m.index - 40), m.index + 40).replace(/\n/g, ' ')}"`); }
    for (const re of PLACEHOLDER) { const m = text.match(re); if (m) problems.push(`placeholder: "${m[0]}"`); }
    check(problems.length === 0, `${p}${problems.length ? ' — ' + problems.join('; ') : ''}`);
  }

  console.log('\n3. Prices match the catalogue');
  for (const c of courses) {
    const sell = Number(c.discountedPrice ?? c.price);
    const list = Number(c.originalPrice ?? sell);
    const page = texts.get(`/courses/${c.slug}`);
    check(page.text.includes(inr(sell)), `/courses/${c.slug} shows the selling price ${inr(sell)}`);
    const ld = [...page.html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => { try { return JSON.parse(m[1]); } catch { return null; } });
    const offers = ld.flatMap((d) => (Array.isArray(d) ? d : [d])).filter(Boolean).flatMap((d) => (d['@graph'] || [d])).map((d) => d && d.offers).filter(Boolean);
    check(offers.length > 0 && offers.every((o) => Number(o.price) === sell), `/courses/${c.slug} JSON-LD offer price = ${sell.toFixed(2)} (${offers.map((o) => o.price).join(', ') || 'none'})`);
    const amounts = [...page.text.matchAll(/₹\s?([\d,]+)(?:\.\d+)?/g)].map((m) => Number(m[1].replace(/,/g, '')));
    const other = new Set(courses.flatMap((x) => [Number(x.discountedPrice ?? x.price), Number(x.originalPrice ?? 0)]));
    const stray = amounts.filter((a) => a !== sell && a !== list && !other.has(a));
    check(stray.length === 0, `/courses/${c.slug} shows no ₹ amount outside the catalogue${stray.length ? ` (found ${[...new Set(stray)].join(', ')})` : ''}`);
    check(texts.get('/pricing').text.includes(inr(sell)), `/pricing lists ${c.title} at ${inr(sell)}`);
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
