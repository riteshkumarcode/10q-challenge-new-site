#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — blog article page checks (every published article).
//
//   BLOG_QA_BASE=http://localhost:3471 BLOG_QA_DATA=D:/env/data/data/blogs.json \
//   [BLOG_QA_REFERENCE=https://10qchallenge.tech] node scripts/test-blog-detail.js
//
// Read-only HTTP GETs. BLOG_QA_BASE must be a local/isolated server (production hosts are
// refused); BLOG_QA_REFERENCE (optional) is only read, to compare title / description / canonical
// with the live site. Checks per article: 200, one H1, unique ids, TOC ↔ heading ids, TOC hidden
// without headings, author/date policy, no fabricated credentials, JSON-LD (BlogPosting,
// BreadcrumbList, FAQPage only for visible FAQs), cover image, SEO parity, internal links/images.
// ==============================================================================
'use strict';
const fs = require('fs');

const BASE = (process.env.BLOG_QA_BASE || '').replace(/\/$/, '');
const REF = (process.env.BLOG_QA_REFERENCE || '').replace(/\/$/, '');
const DATA = process.env.BLOG_QA_DATA || '';
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(BASE)) { console.error('BLOG_QA_BASE must be a local isolated server (http://localhost:<port>).'); process.exit(2); }
if (!DATA || !fs.existsSync(DATA)) { console.error('BLOG_QA_DATA must point at the blogs.json of that isolated server.'); process.exit(2); }

const blogs = JSON.parse(fs.readFileSync(DATA, 'utf8')).filter((b) => b.status === 'Published');
const failures = [];
const fail = (slug, msg) => failures.push(`${slug}: ${msg}`);
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const text = (html) => decode(html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ');
const norm = (s) => s.replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase();

async function get(url, opts = {}) {
  const res = await fetch(url, { redirect: 'manual', ...opts });
  return { status: res.status, body: opts.method === 'HEAD' ? '' : await res.text(), headers: res.headers };
}
function meta(html) {
  const t = (html.match(/<title>([\s\S]*?)<\/title>/) || [])[1];
  const d = (html.match(/<meta name="description" content="([^"]*)"/) || [])[1];
  const c = (html.match(/<link rel="canonical" href="([^"]*)"/) || [])[1];
  return { title: t && decode(t), description: d && decode(d), canonical: c };
}

const linkStatus = new Map();
async function checkUrl(u) {
  if (linkStatus.has(u)) return linkStatus.get(u);
  const p = get(BASE + u).then((r) => r.status).catch(() => 0);
  linkStatus.set(u, p);
  return p;
}

(async () => {
  const stats = { articles: blogs.length, withToc: 0, noToc: 0, faqPage: 0, tables: 0, covers: 0, links: 0 };
  const faqSlugs = [];
  const pager = new Map();
  for (const b of blogs) {
    const path = `/blog-detail/${b.slug}`;
    const r = await get(BASE + path);
    if (r.status !== 200) { fail(b.slug, `HTTP ${r.status}`); continue; }
    const html = r.body;
    const article = (html.match(/<article class="blog-article"[\s\S]*?<\/article>/) || [''])[0];
    const prose = (html.match(/<div id="blog-article-body" class="blog-prose">([\s\S]*?)<\/div><footer class="blog-endmatter"/) || [])[1];
    if (!article || prose === undefined) { fail(b.slug, 'article markup not found'); continue; }

    // One H1, it is the title.
    const h1s = html.match(/<h1[\s>]/g) || [];
    if (h1s.length !== 1) fail(b.slug, `${h1s.length} H1 elements`);
    if (!html.includes('id="blog-title"')) fail(b.slug, 'title H1 missing');

    // Unique ids across the page.
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
    if (dup.length) fail(b.slug, `duplicate ids: ${[...new Set(dup)].join(', ')}`);

    // TOC ↔ headings.
    const headingIds = [...prose.matchAll(/<h[23] id="([^"]+)"/g)].map((m) => m[1]);
    const bareHeadings = (prose.match(/<h[23]>/g) || []).length;
    if (bareHeadings) fail(b.slug, `${bareHeadings} H2/H3 without id`);
    const tocNavs = [...html.matchAll(/<nav class="blog-toc"[\s\S]*?<\/nav>/g)].map((m) => m[0]);
    if (headingIds.length) {
      stats.withToc++;
      if (tocNavs.length !== 2) fail(b.slug, `expected mobile + sidebar TOC, found ${tocNavs.length}`);
      for (const nav of tocNavs) {
        const targets = [...nav.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
        if (targets.join('|') !== headingIds.join('|')) fail(b.slug, 'TOC entries do not match the H2/H3 headings');
      }
    } else {
      stats.noToc++;
      if (tocNavs.length || html.includes('blog-toc-mobile')) fail(b.slug, 'TOC shown for an article without headings');
    }

    // Author / dates / no fabricated credentials.
    const byline = (article.match(/<div class="blog-byline">([\s\S]*?)<\/div><\/div>/) || [''])[0];
    const bylineText = text(byline);
    const expectedAuthor = (b.editorial && b.editorial.author && b.editorial.author.name) || (b.author && b.author.trim()) || '10Q Challenge Editorial Team';
    if (!bylineText.includes(`By ${expectedAuthor}`)) fail(b.slug, `byline author missing (${bylineText.slice(0, 80)})`);
    if (/Updated/.test(bylineText) && !(b.editorial && b.editorial.contentUpdatedAt)) fail(b.slug, 'Updated date shown without an explicit content update');
    if (!/Published \d{1,2} \w+ \d{4}/.test(bylineText)) fail(b.slug, 'published date missing');
    if (/BITS Pilani Alumni|Mentored|shield|Verified Expert/i.test(text(article).slice(0, 4000) + byline)) fail(b.slug, 'unverified author claim / badge text');
    if (html.includes('blog-authorbox') && !(b.editorial && b.editorial.author && b.editorial.author.bio)) fail(b.slug, 'author bio box without an entered bio');

    // JSON-LD.
    const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => { try { return JSON.parse(m[1]); } catch { return null; } });
    if (ld.some((x) => x === null)) fail(b.slug, 'invalid JSON-LD');
    if (ld.some((x) => x && /&[a-z][a-z0-9]*;|&#\d+;/i.test(JSON.stringify(x)))) fail(b.slug, 'undecoded HTML entity in JSON-LD');
    const posting = ld.find((x) => x && x['@type'] === 'BlogPosting');
    const crumbs = ld.find((x) => x && x['@type'] === 'BreadcrumbList');
    const faq = ld.find((x) => x && x['@type'] === 'FAQPage');
    if (!posting) fail(b.slug, 'BlogPosting missing');
    else {
      if (posting.headline !== b.title) fail(b.slug, 'headline differs from title');
      const pub = new Date(b.publishedAt).toISOString();
      if (posting.datePublished !== pub) fail(b.slug, `datePublished ${posting.datePublished} != ${pub}`);
      if (!(b.editorial && b.editorial.contentUpdatedAt) && posting.dateModified !== posting.datePublished) fail(b.slug, 'dateModified differs from datePublished without an explicit update');
      if (posting.author && posting.author.name !== expectedAuthor) fail(b.slug, 'JSON-LD author differs from byline');
      if (b.coverImage && !posting.image) fail(b.slug, 'JSON-LD image missing');
      if (posting.mainEntityOfPage['@id'] !== posting.url || !posting.url.endsWith(path)) fail(b.slug, 'JSON-LD url mismatch');
    }
    if (!crumbs || crumbs.itemListElement.length < 3) fail(b.slug, 'BreadcrumbList missing');
    if (faq) {
      stats.faqPage++; faqSlugs.push(b.slug);
      const visible = norm(text(prose));
      for (const q of faq.mainEntity) {
        if (!visible.includes(norm(q.name))) fail(b.slug, `FAQ question not visible: ${q.name.slice(0, 60)}`);
        if (!visible.includes(norm(q.acceptedAnswer.text))) fail(b.slug, `FAQ answer not visible for: ${q.name.slice(0, 60)}`);
      }
      if (faq.mainEntity.length < 2) fail(b.slug, 'FAQPage with fewer than 2 questions');
    }

    const prev = (article.match(/<a href="\/blog-detail\/([^"]+)" rel="prev"/) || [])[1] || null;
    const next = (article.match(/<a href="\/blog-detail\/([^"]+)" rel="next"/) || [])[1] || null;
    pager.set(b.slug, { prev, next });
    if (prev === b.slug || next === b.slug) fail(b.slug, "pager links to itself");
    const related = [...html.matchAll(/<section class="blog-related"[\s\S]*?<\/section>/g)].map((x) => x[0]).join("");
    if (related.includes(`href="${path}"`)) fail(b.slug, "related articles include the article itself");

    // Cover image, tables wrapped.
    if (b.coverImage) {
      stats.covers++;
      if (!article.includes('<figure class="blog-cover">')) fail(b.slug, 'cover image not rendered');
    }
    const tables = (prose.match(/<table>/g) || []).length;
    if (tables) stats.tables++;
    if ((prose.match(/<div class="blog-table"[^>]*><table>/g) || []).length !== tables) fail(b.slug, 'table without scroll container');

    // Content text unchanged: every word sequence of the stored content is in the page.
    const storedWords = norm(text(String(b.content || ''))).split(' ');
    const pageText = norm(text(prose));
    for (let i = 0; i < storedWords.length; i += 400) {
      const chunk = storedWords.slice(i, i + 12).join(' ');
      if (chunk && !pageText.includes(chunk)) { fail(b.slug, `content text missing near: "${chunk}"`); break; }
    }

    // SEO parity with the reference (live) site.
    const m = meta(html);
    if (!m.canonical || !m.canonical.endsWith(path)) fail(b.slug, `canonical ${m.canonical}`);
    if (REF) {
      const lr = await get(REF + path);
      if (lr.status !== 200) fail(b.slug, `reference HTTP ${lr.status}`);
      else {
        const lm = meta(lr.body);
        for (const k of ['title', 'description', 'canonical']) if (lm[k] !== m[k]) fail(b.slug, `${k} differs from reference: "${m[k]}" vs "${lm[k]}"`);
      }
    }

    // Internal links and images (unique, checked once).
    const hrefs = [...article.matchAll(/<a [^>]*href="(\/[^"#]*)/g)].map((x) => decode(x[1]));
    const srcs = [...html.matchAll(/<img [^>]*src="(\/[^"]+)"/g)].map((x) => decode(x[1]));
    for (const u of [...new Set([...hrefs, ...srcs])]) {
      stats.links++;
      const s = await checkUrl(u);
      if (![200, 301, 302, 307, 308].includes(s)) fail(b.slug, `link ${u} → ${s}`);
    }
  }

  // Previous / next: one chain through all articles, newest to oldest, by publication date.
  const order = [...blogs].sort((a, b) => (new Date(b.publishedAt) - new Date(a.publishedAt)) || (b.id - a.id)).map((b) => b.slug);
  order.forEach((slug, i) => {
    const p = pager.get(slug); if (!p) return;
    const want = { prev: order[i + 1] || null, next: order[i - 1] || null };
    if (p.prev !== want.prev || p.next !== want.next) fail(slug, `pager ${JSON.stringify(p)} expected ${JSON.stringify(want)}`);
  });
  console.log(JSON.stringify({ ...stats, uniqueUrlsChecked: linkStatus.size, faqArticles: faqSlugs.length }, null, 2));
  if (failures.length) {
    console.log(`\nFAIL (${failures.length})`);
    for (const f of failures) console.log(' - ' + f);
    process.exit(1);
  }
  console.log(`\nPASS: ${blogs.length} published articles`);
})().catch((e) => { console.error(e); process.exit(1); });
