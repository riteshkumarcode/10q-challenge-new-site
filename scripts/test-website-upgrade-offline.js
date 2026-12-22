#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — website / CMS / mentorship / LMS upgrade: offline checks against the REAL modules
// in a throw-away DATA_STORE_DIR (never the repository data, never production).
//
//   node scripts/test-website-upgrade-offline.js
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-upgrade-'));
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
process.env.DATA_STORE_DIR = ROOT;
process.env.NODE_ENV = 'test';
for (const k of ['EMAIL_PROVIDER', 'EMAIL_FROM', 'EMAIL_API_KEY', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM', 'SMTP_SECURE']) delete process.env[k];

require('./lib/ts-require');
const SEC = require('../frontend/lib/content/security.ts');
const EP = require('../frontend/lib/site/exam-pages.ts');
const MP = require('../frontend/lib/mentorship/programs.ts');
const PK = require('../frontend/lib/commerce/product-keys.ts');
const H = require('../frontend/lib/site/homepage-content.ts');
const MAIL = require('../frontend/lib/email/mailer.ts');
const STATUS = require('../frontend/lib/doubts/student-status.ts');

const results = [];
async function step(id, name, fn) {
  try { await fn(); results.push({ id, name, ok: true }); console.log(`PASS ${id} ${name}`); }
  catch (e) { results.push({ id, name, ok: false, error: e.message }); console.log(`FAIL ${id} ${name}\n     ${String(e.stack).split('\n').slice(0, 3).join('\n     ')}`); }
}
const rejects = async (p, re) => { try { await p; } catch (e) { if (re) assert.match(e.message, re); return e; } throw new Error('expected a rejection'); };
const noExam = () => false;

(async () => {
  // ---------------------------------------------------------------- sanitiser (Part 8)
  await step('U01', 'sanitiser strips scripts, event handlers, javascript: URLs and iframes from other hosts', async () => {
    const out = SEC.sanitizeHtml('<p onclick="x()">Hi<script>alert(1)</script></p><a href="javascript:alert(1)">x</a><img src="x" onerror="y()"><iframe src="https://evil.example/x"></iframe><style>p{}</style>');
    assert.ok(!/script|onclick|onerror|javascript:|evil\.example|<style/i.test(out), out);
    assert.match(out, /<p>Hi<\/p>/);
  });
  await step('U02', 'sanitiser keeps safe formatting, headings, tables, https links and images', async () => {
    const out = SEC.sanitizeHtml('<h2>T</h2><p><strong>b</strong> <em>i</em> <a href="https://10qchallenge.tech/x">l</a></p><table><tbody><tr><td>1</td></tr></tbody></table><img src="/uploads/a.png" alt="a"><ul><li>x</li></ul>');
    for (const t of ['<h2>T</h2>', '<strong>b</strong>', '<em>i</em>', 'href="https://10qchallenge.tech/x"', '<td>1</td>', 'src="/uploads/a.png"', '<li>x</li>']) assert.ok(out.includes(t), t + ' in ' + out);
  });

  // ---------------------------------------------------------------- exam website content (Part 5)
  await step('U03', 'exam page: no record -> built-in defaults, not published; public read never creates the store', async () => {
    const r = EP.getPublishedExamPage(1, 'BITSAT');
    assert.strictEqual(r.published, false);
    assert.strictEqual(r.doc.benefits.length, 6, 'six preparation benefit cards');
    assert.ok(!fs.existsSync(path.join(ROOT, 'data', EP.EXAM_PAGES_STORE)));
  });
  await step('U04', 'exam page: draft is not public until published; publish/unpublish/restore keep history', async () => {
    const base = EP.defaultExamPageDoc('BITSAT');
    const doc = { ...base, hero: { ...base.hero, headline: 'Draft headline' }, introHtml: '<p>Intro<script>x</script></p>' };
    const { record } = await EP.saveExamPageDraft(1, 'BITSAT', doc, 'admin@test');
    assert.ok(!record.draft.introHtml.includes('script'), 'draft is sanitised server-side');
    assert.strictEqual(EP.getPublishedExamPage(1, 'BITSAT').published, false, 'draft alone is not public');
    await EP.publishExamPage(1, 'BITSAT', record.draft, 'admin@test');
    const pub = EP.getPublishedExamPage(1, 'BITSAT');
    assert.strictEqual(pub.published, true);
    assert.strictEqual(pub.doc.hero.headline, 'Draft headline');
    await EP.saveExamPageDraft(1, 'BITSAT', { ...record.draft, hero: { ...record.draft.hero, headline: 'Second draft' } }, 'admin@test');
    assert.strictEqual(EP.getPublishedExamPage(1, 'BITSAT').doc.hero.headline, 'Draft headline', 'editing the draft leaves the live page alone');
    await EP.unpublishExamPage(1, 'BITSAT', 'admin@test');
    assert.strictEqual(EP.getPublishedExamPage(1, 'BITSAT').published, false);
    const rec = EP.getExamPageRecord(1);
    assert.ok(rec.revisions.length >= 4);
    const firstSave = rec.revisions[rec.revisions.length - 1];
    const restored = await EP.restoreExamPageRevision(1, 'BITSAT', firstSave.id, 'admin@test');
    assert.strictEqual(restored.draft.hero.headline, 'Draft headline');
    assert.strictEqual(restored.status, 'UNPUBLISHED', 'restore never publishes');
  });
  await step('U05', 'exam page store is separate from the CBT exam configuration (exams.json untouched)', async () => {
    assert.ok(!fs.existsSync(path.join(ROOT, 'data', 'exams.json')), 'no exam configuration file was written');
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', EP.EXAM_PAGES_STORE), 'utf8'));
    const keys = JSON.stringify(raw);
    for (const k of ['markingScheme', 'durationMinutes', 'negativeMarks', 'questionCount']) assert.ok(!keys.includes(k), k);
  });
  await step('U06', 'exam page: unsafe CTA and image URLs are cleared and block publishing', async () => {
    const base = EP.defaultExamPageDoc('JEE');
    const bad = { ...base, hero: { ...base.hero, image: 'javascript:alert(1)', primaryCta: { label: 'Go', href: 'javascript:alert(1)' } } };
    const { doc, issues } = EP.sanitizeExamPageDoc(bad, 'JEE');
    assert.ok(issues.length >= 1);
    assert.ok(!JSON.stringify(doc).includes('javascript:'));
    await rejects(EP.publishExamPage(2, 'JEE', bad, 'admin@test'), /Fix the highlighted/);
  });

  // ---------------------------------------------------------------- testimonials by exam (Part 3)
  await step('U07', 'testimonial exam matching: explicit tags, "all exams" only when chosen, legacy label fallback', async () => {
    const bits = { slug: 'bitsat', name: 'BITSAT' };
    assert.strictEqual(H.testimonialMatchesExam({ exam: '', examSlugs: ['bitsat'], allExams: false }, bits), true);
    assert.strictEqual(H.testimonialMatchesExam({ exam: 'BITSAT', examSlugs: ['jee'], allExams: false }, bits), false, 'tags win over label');
    assert.strictEqual(H.testimonialMatchesExam({ exam: '', examSlugs: [], allExams: true }, bits), true);
    assert.strictEqual(H.testimonialMatchesExam({ exam: '', examSlugs: [], allExams: false }, bits), false, 'untagged never shows on exam pages');
    assert.strictEqual(H.testimonialMatchesExam({ exam: 'Bitsat', examSlugs: [], allExams: false }, bits), true);
    assert.deepStrictEqual(H.listPublicVideoTestimonials(bits), [], 'no store -> nothing invented');
  });

  // ---------------------------------------------------------------- mentorship (Part 6/7/15)
  const program = (over = {}) => ({ name: 'BITSAT Mentorship 2027', shortDescription: 'Weekly guided mentoring.', fee: 0, enrollmentStatus: 'OPEN', visibility: 'PUBLISHED', seats: 2, ...over });
  let freeId, paidId;
  await step('U08', 'mentorship: create sanitises content; reserved, exam and duplicate slugs refused', async () => {
    const { program: p } = await MP.createProgram(program({ descriptionHtml: '<p>About<script>x()</script></p>', sessions: [{ title: 'S1', meetingUrl: 'http://insecure.example/x' }] }), 'admin@test', noExam);
    freeId = p.id;
    assert.strictEqual(p.slug, 'bitsat-mentorship-2027');
    assert.ok(!p.descriptionHtml.includes('script'));
    assert.strictEqual(p.sessions[0].meetingUrl, '', 'meeting links must be https');
    await rejects(MP.createProgram(program(), 'admin@test', noExam), /already uses this slug/);
    await rejects(MP.createProgram(program({ name: 'BITSAT', slug: 'bitsat' }), 'admin@test', (s) => s === 'bitsat'), /used by an exam page/);
    await rejects(MP.createProgram(program({ slug: 'new', name: 'Reserved' }), 'admin@test', noExam), /reserved|slug/);
  });
  await step('U09', 'mentorship: public shape hides private sessions/resources and audit fields', async () => {
    const p = MP.getProgramById(freeId);
    const pub = MP.toPublicProgram(p, 0);
    for (const k of ['sessions', 'resources', 'createdBy', 'updatedBy']) assert.ok(!(k in pub), k);
    assert.strictEqual(pub.path, '/mentorship/bitsat-mentorship-2027');
    assert.strictEqual(pub.seatsLeft, 2);
    assert.strictEqual(pub.enrolable, true);
  });
  await step('U10', 'mentorship: free enrolment is idempotent and seat-limited (paid seats counted)', async () => {
    const a = await MP.enrolFree(101, freeId, 0);
    const again = await MP.enrolFree(101, freeId, 0);
    assert.strictEqual(a.created, true);
    assert.strictEqual(again.created, false);
    assert.strictEqual(again.enrolment.id, a.enrolment.id);
    assert.strictEqual(MP.activeFreeEnrolmentCount(freeId), 1, 'no duplicate enrolment record');
    await rejects(MP.enrolFree(102, freeId, 1), /seats/, 'one free + one paid seat fills two seats');
    assert.strictEqual(MP.activeFreeEnrolmentCount(freeId), 1);
  });
  await step('U11', 'mentorship: paid, draft, hidden and closed programs cannot be joined for free', async () => {
    const { program: paid } = await MP.createProgram(program({ name: 'JEE Paid Mentorship', fee: 1999, seats: null }), 'admin@test', noExam);
    paidId = paid.id;
    await rejects(MP.enrolFree(103, paidId), /paid/);
    const { program: draft } = await MP.createProgram(program({ name: 'Draft Program', visibility: 'DRAFT' }), 'admin@test', noExam);
    await rejects(MP.enrolFree(103, draft.id), /not available/);
    await MP.updateProgram(draft.id, { ...program({ name: 'Draft Program', visibility: 'PUBLISHED', enrollmentStatus: 'CLOSED' }) }, 'admin@test', noExam);
    await rejects(MP.enrolFree(103, draft.id), /not open/);
    await MP.updateProgram(draft.id, { ...program({ name: 'Draft Program', visibility: 'HIDDEN' }) }, 'admin@test', noExam);
    assert.strictEqual(MP.getPublishedProgramBySlug('draft-program'), null, 'hidden is not public');
    assert.ok(MP.getProgramById(draft.id), 'programs are never deleted');
  });
  await step('U12', 'mentorship: product keys are distinct from course and Test Series keys', async () => {
    assert.strictEqual(PK.mentorshipProductKey(paidId), `MP:${paidId}`);
    assert.deepStrictEqual(PK.parseProductKey(`MP:${paidId}`), { type: 'MENTORSHIP', id: paidId });
    assert.strictEqual(PK.isMentorshipKey(`MP:${paidId}`), true);
    assert.strictEqual(PK.isCourseKey(`MP:${paidId}`), false);
    assert.strictEqual(PK.isTestSeriesKey(`MP:${paidId}`), false);
    assert.strictEqual(PK.isCourseKey('12'), true);
    assert.strictEqual(PK.parseProductKey('MP:abc'), null);
    assert.strictEqual(PK.parseProductKey('MP:0'), null);
  });
  await step('U13', 'mentorship page content: defaults until saved, sanitised on save', async () => {
    const d = MP.getMentorshipPage();
    assert.ok(d && typeof d === 'object');
    const { doc } = await MP.saveMentorshipPage({ ...d, introHtml: '<p>Hello<img src=x onerror=alert(1)></p>' }, 'admin@test');
    assert.ok(!JSON.stringify(doc).includes('onerror'));
  });

  // ---------------------------------------------------------------- SMTP (Part 16)
  await step('U14', 'SMTP: nothing is assumed; missing values keep e-mail "not configured"', async () => {
    assert.strictEqual(MAIL.getEmailConfig().configured, false);
    process.env.SMTP_HOST = 'smtp.example.test';
    const c = MAIL.getEmailConfig();
    assert.strictEqual(c.configured, false);
    assert.strictEqual(c.provider, 'smtp');
    assert.match(c.reason, /SMTP_PORT/);
    assert.match(c.reason, /SMTP_PASSWORD/);
  });
  await step('U15', 'SMTP: a complete configuration is accepted and the password never appears in results', async () => {
    Object.assign(process.env, { SMTP_PORT: '587', SMTP_USER: 'noreply@10qchallenge.in', SMTP_PASSWORD: 'unit-test-not-a-secret-9f2c', SMTP_FROM: 'noreply@10qchallenge.in' });
    const c = MAIL.getEmailConfig();
    assert.strictEqual(c.configured, true, c.reason);
    assert.strictEqual(c.from, 'noreply@10qchallenge.in');
    assert.ok(!JSON.stringify(c).includes('unit-test-not-a-secret'));
    process.env.SMTP_PORT = 'abc';
    const bad = MAIL.getEmailConfig();
    assert.strictEqual(bad.configured, false);
    assert.ok(!JSON.stringify(bad).includes('unit-test-not-a-secret'));
    for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM']) delete process.env[k];
  });
  await step('U16', 'SMTP: password is not present in any source file', async () => {
    const src = fs.readFileSync(path.join(__dirname, '../frontend/lib/email/mailer.ts'), 'utf8');
    assert.ok(!/SMTP_PASSWORD\s*\|\|\s*['"][^'"]+['"]/.test(src), 'no default password');
    assert.ok(!/SMTP_HOST\s*\|\|\s*['"][^'"]+['"]/.test(src), 'no default host');
    assert.ok(!/SMTP_PORT\s*\|\|\s*['"]\d+['"]/.test(src), 'no default port');
  });

  // ---------------------------------------------------------------- dashboard helpers (Part 11/14)
  await step('U17', 'streak days use India time: 23:30 IST and 00:30 IST next day are different days', async () => {
    let D;
    try { D = require('../frontend/lib/learning/study-day.ts'); } catch (e) { throw new Error('could not load dashboard module: ' + e.message); }
    assert.strictEqual(D.studyDay('2026-12-21T18:00:00Z'), '2026-12-21'); // 23:30 IST
    assert.strictEqual(D.studyDay('2026-12-21T19:00:00Z'), '2026-12-22'); // 00:30 IST
    assert.strictEqual(D.shiftDay('2026-03-01', -1), '2026-02-28');
    assert.strictEqual(D.startOfStudyWeek('2026-12-27'), '2026-12-21', 'Sunday belongs to the week starting Monday');
    assert.strictEqual(D.startOfStudyWeek('2026-12-21'), '2026-12-21');
    assert.strictEqual(D.studyDay('nonsense'), null);
  });
  await step('U18', 'achievements are derived only from real counts (nothing earned for a new student)', async () => {
    const A = require('../frontend/components/student/dashboard/DashboardExtras.tsx');
    const none = A.deriveAchievements({ lessonsCompleted: 0, completedTests: 0, longestStreakDays: 0, bestTestPercentage: null, resolvedDoubts: 0, completedCourses: 0 });
    assert.strictEqual(none.filter((a) => a.earned).length, 0);
    const some = A.deriveAchievements({ lessonsCompleted: 10, completedTests: 1, longestStreakDays: 3, bestTestPercentage: 80, resolvedDoubts: 0, completedCourses: 0 });
    assert.deepStrictEqual(some.filter((a) => a.earned).map((a) => a.id), ['first-lesson', 'ten-lessons', 'first-test', 'streak-3', 'score-80']);
    assert.strictEqual(new Set(some.map((a) => a.id)).size, some.length, 'no duplicate awards');
  });
  await step('U19', 'doubt stages: Submitted / Under Review / Answered / Closed', async () => {
    const m = { OPEN: 'Submitted', REOPENED: 'Submitted', ASSIGNED: 'Under Review', IN_PROGRESS: 'Under Review', ANSWERED: 'Answered', RESOLVED: 'Closed' };
    for (const [k, v] of Object.entries(m)) assert.strictEqual(STATUS.studentDoubtLabel(k), v, k);
  });

  // ---------------------------------------------------------------- PDF downloads (Part 13)
  await step('U20', 'student PDF viewers render no download control; admin viewer keeps its setting', async () => {
    const fe = path.join(__dirname, '../frontend');
    for (const f of ['app/(student)/student/courses/[id]/page.tsx', 'app/(student)/student/tests/[paperId]/page.tsx']) {
      const s = fs.readFileSync(path.join(fe, f), 'utf8');
      const viewers = s.match(/<SecurePdfViewer[\s\S]*?\/>/g) || [];
      assert.ok(viewers.length >= 1, f);
      for (const v of viewers) assert.match(v, /allowDownload=\{false\}/, f);
    }
    const admin = fs.readFileSync(path.join(fe, 'app/admin/documents/page.tsx'), 'utf8');
    assert.match(admin, /allowDownload=\{previewDoc\.allowDownload !== false\}/);
  });

  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(__dirname, 'test-website-upgrade-offline-results.json'), JSON.stringify({ at: new Date().toISOString(), passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
