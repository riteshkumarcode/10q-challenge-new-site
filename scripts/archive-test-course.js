#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — archive a testing-only course (development / isolated data only)
//
//   node scripts/archive-test-course.js --course 1 --data-dir <dir> [--data-dir <dir2>] [--apply] [--backup-dir <dir>]
//        [--reason "Testing-only data"]
//
// * Default is a DRY RUN: prints the dependency report and changes nothing.
// * --apply sets ONLY the course's isActive=false (+ archivedAt / archiveReason) in each given
//   data directory. It never deletes the course and never cascades: chapters, topics, videos,
//   documents, doubts, orders, payments, enrolments and attempts are left exactly as they are.
// * isActive=false is the application's existing archive state: the course disappears from public
//   listings/search/sitemaps and PricingEngine refuses checkout and new enrolment.
// * Refuses NODE_ENV=production, refuses directories outside this repository, and writes a
//   timestamped backup of every file it changes. Idempotent.
// ==============================================================================
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const all = (flag) => args.reduce((acc, a, i) => (a === flag && args[i + 1] ? [...acc, args[i + 1]] : acc), []);

function main() {
  if (process.env.NODE_ENV === 'production') { console.error('[GUARD] Refusing to run with NODE_ENV=production.'); process.exit(2); }
  const courseId = String(get('--course') || '');
  const dirs = all('--data-dir').map((d) => path.resolve(d));
  const apply = args.includes('--apply');
  // Optional: write backups here (e.g. a gitignored backups/ folder) instead of next to the data file.
  const backupDir = get('--backup-dir') ? path.resolve(get('--backup-dir')) : null;
  if (backupDir && !(backupDir + path.sep).startsWith(repoRoot + path.sep)) { console.error(`[GUARD] backup dir ${backupDir} is outside the repository; refusing.`); process.exit(2); }
  const reason = String(get('--reason') || 'Testing-only data; archived so it cannot be listed, searched, purchased or newly enrolled.');
  if (!/^\d+$/.test(courseId) || dirs.length === 0) {
    console.error('Usage: node scripts/archive-test-course.js --course <id> --data-dir <dir> [--data-dir <dir>] [--apply] [--reason "..."]');
    process.exit(2);
  }
  for (const d of dirs) {
    if (!(d + path.sep).startsWith(repoRoot + path.sep)) { console.error(`[GUARD] ${d} is outside the repository; refusing.`); process.exit(2); }
    if (!fs.existsSync(path.join(d, 'courses.json'))) { console.error(`[GUARD] ${d} has no courses.json.`); process.exit(2); }
  }

  const report = [];
  for (const d of dirs) {
    const read = (f) => { const p = path.join(d, f); try { return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : []; } catch { return []; } };
    const courses = read('courses.json');
    const course = courses.find((c) => String(c.id) === courseId);
    if (!course) { report.push({ dir: d, found: false }); continue; }
    const count = (f) => read(f).filter((r) => String(r && r.courseId) === courseId).length;
    report.push({
      dir: d, found: true, title: course.title, slug: course.slug, isActive: course.isActive !== false,
      dependencies: {
        chapters: count('chapters.json'), topics: count('topics.json'), questions: count('questions.json'), videos: count('videos.json'),
        documents: count('documents.json'), courseSubjectLinks: count('course-subjects.json'), doubts: count('doubts.json'),
        couponsRestrictedToCourse: read('coupons.json').filter((c) => (c.applicableCourses || []).map(String).includes(courseId)).length,
      },
    });
  }
  console.log(JSON.stringify({ mode: apply ? 'APPLY' : 'DRY_RUN', courseId, report }, null, 2));
  if (!apply) { console.log('Dry run only. Nothing was changed. Re-run with --apply to archive.'); return; }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const d of dirs) {
    const file = path.join(d, 'courses.json');
    const raw = fs.readFileSync(file, 'utf8');
    const courses = JSON.parse(raw);
    const idx = courses.findIndex((c) => String(c.id) === courseId);
    if (idx < 0) { console.log(`${d}: course not present — skipped.`); continue; }
    if (courses[idx].isActive === false) { console.log(`${d}: already archived — no change.`); continue; }
    const backup = backupDir ? path.join(backupDir, `${path.relative(repoRoot, d).split(path.sep).join('__')}__courses.json.bak-${stamp}`) : `${file}.bak-${stamp}`;
    if (backupDir) fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(backup, raw, 'utf8');
    courses[idx] = { ...courses[idx], isActive: false, archivedAt: new Date().toISOString(), archiveReason: reason, updatedAt: new Date().toISOString() };
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(courses, null, 2).replace(/\n/g, eol), 'utf8');
    fs.renameSync(tmp, file);
    console.log(`${d}: course #${courseId} archived (backup: ${path.relative(repoRoot, backup)}).`);
  }
}

main();
