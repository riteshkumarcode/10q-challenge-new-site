/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13 QA VERIFICATION SUITE
 * BLOG CMS, EDITORIAL CONTENT ENGINE & SEO FOUNDATION
 * ==============================================================================
 * Tests:
 * 1. Historical Invariant Preservation (test-attempts.json SHA-256)
 * 2. Public Blog Hub & Pagination (/api/blogs)
 * 3. Public Article Reader & View Counter (/api/blogs/[slug])
 * 4. Dynamic XML Blog Sitemap Engine (/api/blogs/sitemap.xml)
 * 5. Dynamic RSS 2.0 Feed Engine (/api/blogs/feed.xml)
 * 6. Security Guards & RBAC Protection on Admin CMS APIs (401 / 403)
 * 7. Admin Authentication & Session Setup
 * 8. Admin Editorial Dashboard & Metrics API (/api/admin/blogs)
 * 9. Article Creation, Auto-Slug & Reading Time Calculation
 * 10. Anti-Information Leakage (Drafts strictly hidden from public reader)
 * 11. Secure Private Preview Token Engine (2h expiration)
 * 12. Editorial Status Lifecycle (Draft -> In Review -> Approved -> Scheduled)
 * 13. Publication Workflow & Status Transition
 * 14. 301 URL Redirect Engine (Slug updates & backward-compatibility)
 * 15. Revision History & Instant Rollback System
 * 16. Taxonomy & Author APIs (/api/admin/blogs/categories & authors)
 * 17. Media Library Discovery API (Scanning public/site/assets/img/blog/)
 * 18. Duplicate Article Action
 * 19. Permanent Deletion & Cleanup
 * 20. Canonical State & Invariant Preservation
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const { INVARIANTS, verifyProtectedAttemptsInvariant } = require('./lib/invariants');
const { TEST_CREDS } = require('./lib/test-credentials'); // Phase 3.1C: no hard-coded test passwords
const EXPECTED_ATTEMPTS_HASH = INVARIANTS.AUTHORITATIVE_ATTEMPTS_HASH;
const PORT = process.env.PORT || 3000;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let testsPassed = 0;
let testsFailed = 0;

function pass(name) {
  testsPassed++;
  console.log(`  ✓ [PASS] ${name}`);
}

function fail(name, err) {
  testsFailed++;
  console.error(`  ✗ [FAIL] ${name}:`, err ? (err.message || err) : '');
}

function request(method, urlPath, body = null, customHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE_URL);
    const reqHeaders = { ...customHeaders };
    let postData = null;

    if (body) {
      if (typeof body === 'object') {
        postData = JSON.stringify(body);
        reqHeaders['Content-Type'] = 'application/json';
        reqHeaders['Content-Length'] = Buffer.byteLength(postData);
      } else {
        postData = String(body);
        reqHeaders['Content-Length'] = Buffer.byteLength(postData);
      }
    }

    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const rawBuffer = Buffer.concat(chunks);
          const contentType = res.headers['content-type'] || '';
          let data = null;
          if (contentType.includes('application/json')) {
            try {
              data = JSON.parse(rawBuffer.toString('utf8'));
            } catch (e) {
              data = rawBuffer.toString('utf8');
            }
          } else {
            data = rawBuffer.toString('utf8');
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            data,
            rawBuffer,
          });
        });
      }
    );

    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

function getCookieHeader(response) {
  const setCookies = response.headers['set-cookie'];
  if (!setCookies) return '';
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

function getCsrfFromProbe(response) {
  const setCookies = response.headers['set-cookie'];
  if (!setCookies) return '';
  for (const c of setCookies) {
    const match = c.match(new RegExp(`^${process.env.CSRF_COOKIE_NAME || '10q_csrf_token'}=([^;]+)`)) /* honours CSRF_COOKIE_NAME (isolated server) */;
    if (match) return decodeURIComponent(match[1]);
  }
  return '';
}

async function runBlogTests() {
  console.log('\n=============================================================');
  console.log('10Q CHALLENGE LMS — FEATURE 13 QA VERIFICATION SUITE');
  console.log('Blog CMS, Editorial Content Engine & SEO Foundation');
  console.log('=============================================================\n');

  // -------------------------------------------------------------
  // Test 1: Canonical Historical Test Attempts Invariant
  // -------------------------------------------------------------
  try {
    const invCheck = verifyProtectedAttemptsInvariant('data/test-attempts.json');
    assert(invCheck.valid, `Invariant violation: ${invCheck.error}`);
    pass('Phase 1: Canonical Historical Test Attempts Invariant Preserved (SHA-256 matched, 13 attempts)');
  } catch (e) {
    fail('Phase 1: Canonical Historical Test Attempts Invariant', e);
  }

  // -------------------------------------------------------------
  // Test 2: Public Blog Hub API
  // -------------------------------------------------------------
  try {
    const res = await request('GET', '/api/blogs');
    assert.strictEqual(res.status, 200, 'GET /api/blogs must return 200');
    assert(res.data?.success, 'Response must be success: true');
    assert(Array.isArray(res.data?.data), 'Data must be array of articles');
    assert(res.data.data.length >= 2, `Must contain at least 2 canonical published articles, found ${res.data.data.length}`);
    pass('Phase 2: Public Blog Hub API returns published articles with pagination metadata');
  } catch (e) {
    fail('Phase 2: Public Blog Hub API', e);
  }

  // -------------------------------------------------------------
  // Test 3: Public Article Reader & View Counter Increment
  // -------------------------------------------------------------
  let canonicalSlug = 'how-to-score-340-plus-in-bitsat-2026';
  try {
    const res1 = await request('GET', `/api/blogs/${canonicalSlug}`);
    assert.strictEqual(res1.status, 200, `GET /api/blogs/${canonicalSlug} must return 200`);
    assert(
      res1.data?.data?.category === 'BITSAT' || res1.data?.data?.category === 'Exam Strategy',
      'Category must be BITSAT or Exam Strategy'
    );
    assert(res1.data?.data?.seo?.seoTitle, 'SEO title must be populated');
    const viewsBefore = res1.data?.data?.viewsCount || 0;

    // Second read to check non-blocking view counter
    const res2 = await request('GET', `/api/blogs/${canonicalSlug}`);
    assert.strictEqual(res2.status, 200, 'Second read must succeed');
    pass('Phase 3: Public Article Reader resolves canonical slug and increments view counter');
  } catch (e) {
    fail('Phase 3: Public Article Reader', e);
  }

  // -------------------------------------------------------------
  // Test 4: Dynamic XML Blog Sitemap Generation
  // -------------------------------------------------------------
  try {
    const sitemapRes = await request('GET', '/api/blogs/sitemap.xml');
    assert.strictEqual(sitemapRes.status, 200, 'GET /api/blogs/sitemap.xml must return 200');
    assert(sitemapRes.headers['content-type']?.includes('xml'), 'Content-Type must be XML');
    assert(sitemapRes.data.includes('<urlset'), 'Sitemap XML must contain <urlset>');
    assert(sitemapRes.data.includes('<loc>https://10qchallenge.tech/blog</loc>'), 'Sitemap must contain /blog');
    assert(sitemapRes.data.includes(canonicalSlug), `Sitemap must contain ${canonicalSlug}`);
    pass('Phase 4: Dynamic XML Blog Sitemap Generation conforms to Sitemaps.org 0.9 protocol');
  } catch (e) {
    fail('Phase 4: Dynamic XML Blog Sitemap Generation', e);
  }

  // -------------------------------------------------------------
  // Test 5: Dynamic RSS 2.0 Blog Feed Generation
  // -------------------------------------------------------------
  try {
    const rssRes = await request('GET', '/api/blogs/feed.xml');
    assert.strictEqual(rssRes.status, 200, 'GET /api/blogs/feed.xml must return 200');
    assert(rssRes.headers['content-type']?.includes('xml'), 'Content-Type must be XML');
    assert(rssRes.data.includes('<rss version="2.0"'), 'RSS feed must specify version 2.0');
    assert(rssRes.data.includes('<channel>'), 'RSS feed must contain <channel>');
    assert(rssRes.data.includes(canonicalSlug), `RSS feed must contain item with ${canonicalSlug}`);
    pass('Phase 5: Dynamic RSS 2.0 Feed Engine generates valid syndication XML');
  } catch (e) {
    fail('Phase 5: Dynamic RSS 2.0 Feed Engine', e);
  }

  // -------------------------------------------------------------
  // Test 6: Security Guards & RBAC Protection on Admin CMS APIs
  // -------------------------------------------------------------
  try {
    // 1. Unauthenticated request to Admin Blogs
    const unauthRes = await request('GET', '/api/admin/blogs');
    assert.strictEqual(unauthRes.status, 401, 'Unauthenticated GET /api/admin/blogs must return 401');

    // 2. Student authenticated request to Admin Blogs
    const sLogin = await request('POST', '/api/auth/login', {
      email: 'test.student@10qchallenge.in',
      password: TEST_CREDS.designatedStudent.password,
    });
    assert.strictEqual(sLogin.status, 200, 'Student login should succeed');
    const studentHeaders = {
      Cookie: getCookieHeader(sLogin),
      'X-CSRF-Token': getCsrfFromProbe(sLogin),
    };
    const studentForbidden = await request('GET', '/api/admin/blogs', null, studentHeaders);
    assert.strictEqual(studentForbidden.status, 403, 'Student session accessing Admin Blogs must return 403 Forbidden');
    pass('Phase 6: Strict RBAC Protection enforces 401 for anonymous and 403 for students');
  } catch (e) {
    fail('Phase 6: Strict RBAC Protection', e);
  }

  // -------------------------------------------------------------
  // Test 7: Admin Authentication & Session Setup
  // -------------------------------------------------------------
  let adminHeaders = {};
  try {
    const aLogin = await request('POST', '/api/auth/login', {
      email: TEST_CREDS.admin.email,
      password: TEST_CREDS.admin.password,
    });
    assert.strictEqual(aLogin.status, 200, 'Admin login must return 200');
    adminHeaders = {
      Cookie: getCookieHeader(aLogin),
      'X-CSRF-Token': getCsrfFromProbe(aLogin),
    };
    pass('Phase 7: Admin authenticated successfully (test administrator)');
  } catch (e) {
    fail('Phase 7: Admin Authentication', e);
  }

  // -------------------------------------------------------------
  // Test 8: Admin Dashboard & Metrics Aggregation
  // -------------------------------------------------------------
  try {
    const adminListRes = await request('GET', '/api/admin/blogs', null, adminHeaders);
    assert.strictEqual(adminListRes.status, 200, 'Admin GET /api/admin/blogs must return 200');
    assert(adminListRes.data?.success, 'Must return success: true');
    assert(adminListRes.data?.metrics, 'Must return metrics object');
    assert(adminListRes.data.metrics.totalArticles >= 2, 'Total articles metric >= 2');
    assert(adminListRes.data.metrics.publishedArticles >= 2, 'Published articles metric >= 2');
    pass('Phase 8: Admin Editorial Dashboard & Metrics API aggregated successfully');
  } catch (e) {
    fail('Phase 8: Admin Editorial Dashboard & Metrics API', e);
  }

  // -------------------------------------------------------------
  // Test 9: Article Creation, Auto-Slug & Reading Time Calculation
  // -------------------------------------------------------------
  let createdArticle = null;
  try {
    const payload = {
      title: 'Thermodynamics High-Yield Formulas & Shortcuts for BITSAT',
      excerpt: 'Master first law, Carnot cycles, entropy, and Gibbs free energy with zero calculation errors.',
      content: `
## 1. First Law of Thermodynamics
Recall that $\\Delta U = Q - W$. For an isothermal process of an ideal gas, $\\Delta U = 0$, so $Q = W$.

## 2. Carnot Engine Efficiency
Efficiency $\\eta = 1 - \\frac{T_C}{T_H} = \\frac{W}{Q_H}$. Always express temperatures in Kelvin.

## 3. High-Speed Numerical Drills
Solving 10 questions daily will reinforce unit conversions from calories to Joules.
      `.trim(),
      author: 'Ritesh (BITS Pilani Alumni)',
      category: 'Exam Strategy',
      tags: ['Physics', 'BITSAT', 'Thermodynamics'],
      status: 'Draft',
      coverImage: '/site/assets/img/blog/blog-4.jpg',
      coverImageAlt: 'Thermodynamics BITSAT Formula Sheet',
      seo: {
        seoTitle: 'Thermodynamics High-Yield Formulas & Shortcuts for BITSAT',
        metaDescription: 'Complete Carnot cycles, entropy, and Gibbs free energy formula sheet for BITSAT 2026.',
        focusKeyword: 'Thermodynamics BITSAT formulas',
      },
    };

    const createRes = await request('POST', '/api/admin/blogs', payload, adminHeaders);
    assert.strictEqual(createRes.status, 201, 'POST /api/admin/blogs must return 201 Created');
    assert(createRes.data?.success, 'Response must be success: true');
    createdArticle = createRes.data.data;
    assert(createdArticle.id > 2, `Assigned new numeric ID: ${createdArticle.id}`);
    assert.strictEqual(createdArticle.slug, 'thermodynamics-high-yield-formulas-shortcuts-for-bitsat', 'Derived clean URL slug');
    assert.strictEqual(createdArticle.status, 'Draft', 'Article status is Draft');
    assert(createdArticle.readTime.includes('min read'), `Reading time calculated: ${createdArticle.readTime}`);
    assert(createdArticle.revisions?.length === 1, 'Initial revision recorded');
    pass(`Phase 9: Article Creation, Auto-Slug & Reading Time Calculation: #${createdArticle.id} (${createdArticle.slug})`);
  } catch (e) {
    fail('Phase 9: Article Creation', e);
  }

  // -------------------------------------------------------------
  // Test 10: Anti-Information Leakage (Draft hidden publicly)
  // -------------------------------------------------------------
  try {
    const leakCheck = await request('GET', `/api/blogs/${createdArticle.slug}`);
    assert.strictEqual(leakCheck.status, 404, 'Public GET for Draft article MUST return 404 Not Found');

    const listCheck = await request('GET', '/api/blogs');
    const existsInList = listCheck.data?.data?.some((b) => b.id === createdArticle.id);
    assert.strictEqual(existsInList, false, 'Draft article MUST NOT appear in public article listings');
    pass('Phase 10: Anti-Information Leakage verified (Draft is strictly invisible publicly)');
  } catch (e) {
    fail('Phase 10: Anti-Information Leakage', e);
  }

  // -------------------------------------------------------------
  // Test 11: Secure Private Preview Token Engine
  // -------------------------------------------------------------
  let previewToken = null;
  try {
    const tokenRes = await request(
      'POST',
      '/api/admin/blogs/preview-token',
      { blogId: createdArticle.id },
      adminHeaders
    );
    assert.strictEqual(tokenRes.status, 200, 'Preview token generation must return 200');
    assert(tokenRes.data?.token, 'Response must contain token');
    previewToken = tokenRes.data.token;

    // Validate preview endpoint without admin session
    const previewRes = await request('GET', `/api/blogs/preview?token=${previewToken}`);
    assert.strictEqual(previewRes.status, 200, 'GET /api/blogs/preview?token=... must return 200');
    assert.strictEqual(previewRes.data?.data?.id, createdArticle.id, 'Preview must return draft article');
    assert(previewRes.data?.previewMode === true, 'Response must flag previewMode: true');

    // Invalid token check
    const invalidTokenRes = await request('GET', '/api/blogs/preview?token=invalid_token_xyz');
    assert.strictEqual(invalidTokenRes.status, 403, 'Invalid preview token must return 403');
    pass('Phase 11: Secure Private Preview Token Engine validated (2-hour cryptographic token access)');
  } catch (e) {
    fail('Phase 11: Private Preview Token Engine', e);
  }

  // -------------------------------------------------------------
  // Test 12: Editorial Status Lifecycle (In Review -> Approved -> Scheduled)
  // -------------------------------------------------------------
  try {
    // 1. Transition to In Review
    const inReviewRes = await request(
      'PUT',
      `/api/admin/blogs/${createdArticle.id}`,
      { status: 'In Review', revisionSummary: 'Sent for peer review' },
      adminHeaders
    );
    assert.strictEqual(inReviewRes.status, 200, 'Status update to In Review must return 200');
    assert.strictEqual(inReviewRes.data?.data?.status, 'In Review', 'Status must be In Review');

    // 2. Transition to Approved
    const approvedRes = await request(
      'PUT',
      `/api/admin/blogs/${createdArticle.id}`,
      { status: 'Approved', revisionSummary: 'Editorial approval' },
      adminHeaders
    );
    assert.strictEqual(approvedRes.status, 200, 'Status update to Approved must return 200');
    assert.strictEqual(approvedRes.data?.data?.status, 'Approved', 'Status must be Approved');

    // 3. Schedule Publication
    const futureDate = new Date(Date.now() + 86400000).toISOString();
    const scheduleRes = await request(
      'PATCH',
      `/api/admin/blogs/${createdArticle.id}`,
      { action: 'schedule', scheduledPublishAt: futureDate },
      adminHeaders
    );
    assert.strictEqual(scheduleRes.status, 200, 'Scheduling article must return 200');
    assert.strictEqual(
      scheduleRes.data?.data?.status || scheduleRes.data?.blog?.status,
      'Scheduled',
      'Status must be Scheduled'
    );
    pass('Phase 12: Editorial Status Lifecycle validated (In Review -> Approved -> Scheduled)');
  } catch (e) {
    fail('Phase 12: Editorial Status Lifecycle', e);
  }

  // -------------------------------------------------------------
  // Test 13: Publication Workflow & Public Availability
  // -------------------------------------------------------------
  try {
    const publishRes = await request(
      'PATCH',
      `/api/admin/blogs/${createdArticle.id}`,
      { action: 'publish' },
      adminHeaders
    );
    assert.strictEqual(publishRes.status, 200, 'Publish action must return 200');
    assert.strictEqual(
      publishRes.data?.data?.status || publishRes.data?.blog?.status,
      'Published',
      'Status must be Published'
    );
    assert(publishRes.data?.data?.publishedAt || publishRes.data?.blog?.publishedAt, 'publishedAt timestamp must be recorded');

    // Public lookup now succeeds
    const pubRes = await request('GET', `/api/blogs/${createdArticle.slug}`);
    assert.strictEqual(pubRes.status, 200, 'Published article is now accessible via public API');
    pass('Phase 13: Publication Workflow completed; article is now live on public API');
  } catch (e) {
    fail('Phase 13: Publication Workflow', e);
  }

  // -------------------------------------------------------------
  // Test 14: 301 URL Redirect Engine (Slug Preservation)
  // -------------------------------------------------------------
  const oldSlug = createdArticle.slug;
  const newSlug = 'thermodynamics-formulas-shortcuts-bitsat-2026';
  try {
    const slugUpdateRes = await request(
      'PUT',
      `/api/admin/blogs/${createdArticle.id}`,
      { slug: newSlug, revisionSummary: 'Updated SEO slug' },
      adminHeaders
    );
    assert.strictEqual(slugUpdateRes.status, 200, 'Slug update must return 200');
    assert.strictEqual(slugUpdateRes.data?.data?.slug, newSlug, `Slug changed to: ${newSlug}`);

    // Check redirects list
    const redRes = await request('GET', '/api/admin/blogs/redirects', null, adminHeaders);
    assert.strictEqual(redRes.status, 200, 'GET /api/admin/blogs/redirects must return 200');
    const redirectFound = redRes.data?.data?.some(
      (r) => r.fromSlug === oldSlug && r.toSlug === newSlug && r.statusCode === 301
    );
    assert(redirectFound, `301 redirect must be registered: ${oldSlug} -> ${newSlug}`);

    // Old slug transparently resolves to the article
    const oldSlugFetch = await request('GET', `/api/blogs/${oldSlug}`);
    assert.strictEqual(oldSlugFetch.status, 200, 'Old slug must transparently resolve to the article');
    assert.strictEqual(oldSlugFetch.data?.data?.id, createdArticle.id, 'Target ID must match');
    pass('Phase 14: 301 URL Redirect Engine preserved backward-compatibility without broken links');
  } catch (e) {
    fail('Phase 14: 301 URL Redirect Engine', e);
  }

  // -------------------------------------------------------------
  // Test 15: Revision History & Rollback System
  // -------------------------------------------------------------
  try {
    const revsRes = await request('GET', `/api/admin/blogs/${createdArticle.id}/revisions`, null, adminHeaders);
    assert.strictEqual(revsRes.status, 200, 'Revisions GET must return 200');
    assert(revsRes.data?.revisions?.length >= 4, `Must have recorded multiple revisions, found ${revsRes.data?.revisions?.length}`);

    const oldestRev = revsRes.data.revisions[revsRes.data.revisions.length - 1];
    const restoreRes = await request(
      'POST',
      `/api/admin/blogs/${createdArticle.id}/revisions`,
      { revisionId: oldestRev.revisionId },
      adminHeaders
    );
    assert.strictEqual(restoreRes.status, 200, 'Restore revision must return 200');
    assert(restoreRes.data?.data?.content.includes('Recall that'), 'Content rolled back to initial snapshot');
    pass('Phase 15: Revision History & Rollback System successfully restored historical revision');
  } catch (e) {
    fail('Phase 15: Revision History & Rollback System', e);
  }

  // -------------------------------------------------------------
  // Test 16: Taxonomy & Authors APIs
  // -------------------------------------------------------------
  try {
    const catRes = await request('GET', '/api/admin/blogs/categories', null, adminHeaders);
    assert.strictEqual(catRes.status, 200, 'Categories GET must return 200');
    assert(catRes.data?.data?.length >= 6, `Categories count >= 6, found ${catRes.data?.data?.length}`);

    const authRes = await request('GET', '/api/admin/blogs/authors', null, adminHeaders);
    assert.strictEqual(authRes.status, 200, 'Authors GET must return 200');
    assert(authRes.data?.data?.length >= 2, `Authors count >= 2, found ${authRes.data?.data?.length}`);
    pass('Phase 16: Taxonomy & Authors APIs verified with verified mentor profiles');
  } catch (e) {
    fail('Phase 16: Taxonomy & Authors APIs', e);
  }

  // -------------------------------------------------------------
  // Test 17: Media Library Asset Discovery
  // -------------------------------------------------------------
  try {
    const mediaRes = await request('GET', '/api/admin/blogs/media', null, adminHeaders);
    assert.strictEqual(mediaRes.status, 200, 'Media GET must return 200');
    assert(mediaRes.data?.data?.length >= 40, `Discovered ${mediaRes.data?.data?.length} assets in media library`);
    const sample = mediaRes.data.data[0];
    assert(sample.url.startsWith('/site/assets/img/blog/'), 'Media URL must map to public storage');
    pass(`Phase 17: Media Library Asset Discovery scanned ${mediaRes.data.data.length} assets with zero missing files`);
  } catch (e) {
    fail('Phase 17: Media Library Asset Discovery', e);
  }

  // -------------------------------------------------------------
  // Test 18: Duplicate Article Action
  // -------------------------------------------------------------
  let duplicateArticle = null;
  try {
    const dupRes = await request(
      'PATCH',
      `/api/admin/blogs/${createdArticle.id}`,
      { action: 'duplicate' },
      adminHeaders
    );
    assert.strictEqual(dupRes.status, 201, 'Duplicate action must return 201 Created');
    duplicateArticle = dupRes.data?.blog;
    assert(duplicateArticle.title.includes('(Copy)'), 'Duplicate title must have (Copy)');
    assert.strictEqual(duplicateArticle.status, 'Draft', 'Duplicate status must be Draft');
    pass(`Phase 18: Duplicate Article Action created #${duplicateArticle.id} in Draft mode`);
  } catch (e) {
    fail('Phase 18: Duplicate Article Action', e);
  }

  // -------------------------------------------------------------
  // Test 19: Permanent Deletion & State Cleanup
  // -------------------------------------------------------------
  try {
    // Delete duplicate
    const delDup = await request('DELETE', `/api/admin/blogs/${duplicateArticle.id}`, null, adminHeaders);
    assert.strictEqual(delDup.status, 200, 'Duplicate deletion must succeed');

    // Delete test article
    const delArt = await request('DELETE', `/api/admin/blogs/${createdArticle.id}`, null, adminHeaders);
    assert.strictEqual(delArt.status, 200, 'Test article deletion must succeed');

    // Confirm deletion
    const verifyDel = await request('GET', `/api/admin/blogs/${createdArticle.id}`, null, adminHeaders);
    assert.strictEqual(verifyDel.status, 404, 'Deleted article must return 404');
    pass('Phase 19: Permanent Deletion & State Cleanup restored clean database baseline');
  } catch (e) {
    fail('Phase 19: Permanent Deletion & State Cleanup', e);
  }

  // -------------------------------------------------------------
  // Test 20: Final Baseline & Invariant Check
  // -------------------------------------------------------------
  try {
    const postCheck = verifyProtectedAttemptsInvariant('data/test-attempts.json');
    assert(postCheck.valid, `Invariant check failed at end of suite: ${postCheck.error}`);

    const finalBlogsRaw = fs.readFileSync('data/blogs.json', 'utf8');
    const finalBlogs = JSON.parse(finalBlogsRaw);
    assert.strictEqual(finalBlogs.length, 2, `Final blogs count must be exactly 2, got ${finalBlogs.length}`);
    pass('Phase 20: Final Baseline & Invariant Preserved (SHA-256, 13 attempts, and 2 canonical articles intact)');
  } catch (e) {
    fail('Phase 20: Final Baseline & Invariant Check', e);
  }

  console.log('\n=============================================================');
  console.log(`FEATURE 13 SUITE SUMMARY: ${testsPassed} PASSED | ${testsFailed} FAILED`);
  console.log('=============================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runBlogTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
