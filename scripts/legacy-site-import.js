#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — legacy website content import (10qchallenge.in -> 10qchallenge.tech)
//
//   node scripts/legacy-site-import.js --operator "<name>" [--confirm]
//   (production: tenq-operator legacy-site-import --operator "<name>" [--confirm])
//
// Reads migrations/legacy-site/bundle.json (built from the old site's public content) and adds:
//   * blogs.json                 one Published article per old /blog-detail/<slug> (original slug)
//   * legacy-course-pages.json   one public page per old /course-detail/<slug> (original slug)
//
// Never touches courses, test series, questions, attempts, videos, PDFs, enrolments, payments or
// any other store. Never deletes or overwrites a record it did not create:
//   * slug free                         -> CREATE
//   * same legacy record, same source   -> UNCHANGED (idempotent re-run)
//   * same legacy record, source changed-> SKIPPED_SOURCE_CHANGED (reported; admin edits are kept)
//   * slug used by another record       -> CONFLICT (reported, nothing written for it)
// Without --confirm: prints the plan and writes NOTHING. With --confirm: copies the current files
// into <DATA_STORE_DIR>/audit/legacy-site-import-<ts>/, writes atomically, re-reads through the
// application's own readers and appends an audit line to <DATA_STORE_DIR>/audit/operations.log.jsonl.
// Exit codes: 0 ok, 2 refused, 1 error.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..');
const FRONTEND = path.join(REPO, 'frontend');
const TOOL = 'legacy-site-import/1.0.0';
const BUNDLE = path.join(REPO, 'migrations', 'legacy-site', 'bundle.json');

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
  }
  return out;
}
function refuse(msg) { console.log(JSON.stringify({ tool: TOOL, status: 'REFUSED', reason: msg }, null, 2)); process.exit(2); }
async function loadApp(rel) {
  const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND }, interopDefault: true, moduleCache: false });
  return jiti.import(path.join(FRONTEND, rel));
}
function writeAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(data, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

(async () => {
  const a = args(process.argv.slice(2));
  const operator = String(a.operator || '').trim();
  if (operator.length < 2) refuse('--operator "<name>" is required.');
  const dataDir = process.env.DATA_STORE_DIR && process.env.DATA_STORE_DIR.trim();
  if (!dataDir || !path.isAbsolute(dataDir) || !fs.existsSync(dataDir)) refuse('DATA_STORE_DIR must point at the existing data store.');
  if (!fs.existsSync(BUNDLE)) refuse(`bundle not found: ${BUNDLE}`);
  const bundleRaw = fs.readFileSync(BUNDLE, 'utf8');
  const bundle = JSON.parse(bundleRaw);
  if (bundle.format !== 'tenq-legacy-site-bundle/1') refuse('unexpected bundle format');
  const bundleSha = crypto.createHash('sha256').update(bundleRaw).digest('hex');

  const RS = await loadApp('lib/storage/runtime-store.ts');
  const B = await loadApp('lib/db/blogs.ts');
  const C = await loadApp('lib/db/courses.ts');
  const L = await loadApp('lib/site/legacy-pages.ts');

  // Target files exactly as the application resolves them (refuses on a canonical/legacy conflict).
  const target = (file) => {
    const s = RS.inspectPersistentStore(dataDir, file);
    if (s.state === 'conflict') refuse(`${file}: canonical and legacy copies differ (${s.paths.join(', ')}); resolve first.`);
    return s.paths.length ? s.paths : [RS.persistentStoreCandidates(dataDir, file)[0]];
  };
  const blogFiles = target('blogs.json');
  const pageFiles = target(L.LEGACY_COURSE_PAGES_STORE);

  const blogs = B.readBlogsFromDb();               // strict: a corrupted store stops the import
  const pages = L.readLegacyCoursePages();
  const courses = C.readCoursesFromDb();
  const now = new Date().toISOString();
  const by = `legacy-site-import (${operator})`;

  // ---- blogs ------------------------------------------------------------------------------------
  let nextBlogId = blogs.reduce((m, b) => Math.max(m, Number(b.id) || 0), 0) + 1;
  const blogPlan = [];
  const newBlogs = [];
  for (const b of bundle.blogs) {
    const existing = blogs.find((x) => x.slug === b.slug);
    if (existing) {
      const mine = existing.legacySource && Number(existing.legacySource.legacyId) === b.legacyId;
      if (!mine) { blogPlan.push({ slug: b.slug, action: 'CONFLICT', reason: `slug already used by blog #${existing.id}` }); continue; }
      blogPlan.push({ slug: b.slug, action: existing.legacySource.contentSha256 === b.source.contentSha256 ? 'UNCHANGED' : 'SKIPPED_SOURCE_CHANGED', id: existing.id });
      continue;
    }
    const id = nextBlogId++;
    blogPlan.push({ slug: b.slug, action: 'CREATE', id });
    newBlogs.push({
      id,
      title: b.title,
      slug: b.slug,
      excerpt: b.excerpt,
      content: b.content,
      author: '',
      category: b.category,
      readTime: b.readTime,
      ...(b.coverImage ? { coverImage: b.coverImage, coverImageAlt: b.coverImageAlt } : {}),
      tags: [],
      status: 'Published',
      publishedAt: b.publishedAt || now,
      viewsCount: 0,
      seo: b.seo,
      revisions: [],
      createdAt: b.publishedAt || now,
      updatedAt: now,
      updatedBy: by,
      legacySource: { site: bundle.source, legacyId: b.legacyId, url: b.source.url, oldTitleTag: b.source.oldTitleTag, contentSha256: b.source.contentSha256, importedAt: now, bundleSha256: bundleSha },
    });
  }

  // ---- course pages -----------------------------------------------------------------------------
  const pagePlan = [];
  const newPages = [];
  for (const p of bundle.coursePages) {
    if (p.lmsCourseId && !courses.some((c) => Number(c.id) === Number(p.lmsCourseId))) refuse(`${p.slug}: mapped LMS course #${p.lmsCourseId} does not exist`);
    const clash = courses.find((c) => String(c.slug) === p.slug);
    if (clash) { pagePlan.push({ slug: p.slug, action: 'CONFLICT', reason: `slug equals LMS course #${clash.id}` }); continue; }
    const existing = pages.find((x) => x.slug === p.slug);
    if (existing) {
      const same = existing.legacyId === p.legacyId && existing.source && existing.source.contentSha256 === p.source.contentSha256;
      pagePlan.push({ slug: p.slug, action: existing.legacyId !== p.legacyId ? 'CONFLICT' : same ? 'UNCHANGED' : 'SKIPPED_SOURCE_CHANGED' });
      continue;
    }
    pagePlan.push({ slug: p.slug, action: 'CREATE', lmsCourseId: p.lmsCourseId });
    newPages.push({ ...p, status: 'Published', source: { ...p.source, site: bundle.source, importedAt: now, bundleSha256: bundleSha }, createdAt: now, updatedAt: now, updatedBy: by });
  }

  const count = (plan) => plan.reduce((m, x) => ((m[x.action] = (m[x.action] || 0) + 1), m), {});
  const summary = { blogs: count(blogPlan), coursePages: count(pagePlan) };
  const nothingToDo = !newBlogs.length && !newPages.length;
  const report = { tool: TOOL, bundleSha256: bundleSha, targets: { blogs: blogFiles, coursePages: pageFiles }, existingBefore: { blogs: blogs.length, coursePages: pages.length }, summary, blogPlan, coursePagePlan: pagePlan, bundleIssues: bundle.issues };
  if (!a.confirm || nothingToDo) {
    console.log(JSON.stringify({ ...report, mode: a.confirm ? 'CONFIRM' : 'DRY_RUN', status: nothingToDo ? 'NOTHING_TO_IMPORT' : 'DRY_RUN_OK' }, null, 2));
    return;
  }

  // ---- write (backup -> atomic write -> read back) ---------------------------------------------
  const stamp = now.replace(/[:.]/g, '-');
  const auditDir = path.join(dataDir, 'audit', `legacy-site-import-${stamp}`);
  fs.mkdirSync(auditDir, { recursive: true, mode: 0o700 });
  for (const f of [...blogFiles, ...pageFiles]) if (fs.existsSync(f)) fs.copyFileSync(f, path.join(auditDir, path.basename(path.dirname(f)) + '__' + path.basename(f)));
  fs.writeFileSync(path.join(auditDir, 'plan.json'), JSON.stringify(report, null, 2));
  // Existing records are written back exactly as stored (raw), never in their normalised form.
  if (newBlogs.length) { const raw = RS.readStoreArrayStrict(blogFiles); for (const f of blogFiles) writeAtomic(f, [...raw, ...newBlogs]); }
  if (newPages.length) { const raw = RS.readStoreArrayStrict(pageFiles); for (const f of pageFiles) writeAtomic(f, [...raw, ...newPages]); }

  const blogsAfter = B.readBlogsFromDb();
  const pagesAfter = L.readLegacyCoursePages();
  const ok = blogsAfter.length === blogs.length + newBlogs.length
    && pagesAfter.length === pages.length + newPages.length
    && blogs.every((b) => JSON.stringify(blogsAfter.find((x) => x.id === b.id)) === JSON.stringify(b))
    && newBlogs.every((b) => blogsAfter.some((x) => x.slug === b.slug && x.status === 'Published'));
  const line = { at: now, tool: TOOL, operator, bundleSha256: bundleSha, created: { blogs: newBlogs.length, coursePages: newPages.length }, auditDir, verified: ok };
  fs.appendFileSync(path.join(dataDir, 'audit', 'operations.log.jsonl'), JSON.stringify(line) + '\n');
  console.log(JSON.stringify({ ...report, mode: 'CONFIRM', status: ok ? 'IMPORTED' : 'IMPORTED_VERIFY_FAILED', auditDir, after: { blogs: blogsAfter.length, coursePages: pagesAfter.length } }, null, 2));
  if (!ok) process.exit(1);
})().catch((e) => { console.error(JSON.stringify({ tool: TOOL, status: 'ERROR', error: String(e && e.stack || e) })); process.exit(1); });
