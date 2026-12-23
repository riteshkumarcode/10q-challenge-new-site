// ==============================================================================
// 10Q CHALLENGE — Phase 3.15: admin / faculty learning analytics (overview, courses, students)
//
// Access (server-enforced, same rule for the UI and for CSV exports):
//   * ADMIN accounts need REPORTS:read AND TEST_ATTEMPTS:read. This admits SUPER_ADMIN,
//     ACADEMIC_MANAGER and STUDENT_SUPPORT. FINANCE_MANAGER and CONTENT_MANAGER are refused:
//     student-learning records are not part of their remit, even though they can read REPORTS.
//   * FACULTY accounts see ONLY the courses a Super Admin assigned to them (faculty-course-scope
//     store; empty by default = nothing). Students are limited to learners of those courses.
//   * Everyone else is refused.
// Genuine data only: the population is role STUDENT minus designated test identities (classified by
// e-mail, never by integer id). Nothing is estimated: a metric without data is null with its basis.
// Read-only, except the faculty scope store, which only a Super Admin can change.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { AuthDb } from '@/lib/auth/database';
import { getCommerceDb } from '@/lib/commerce/db';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readSubjectsFromDb } from '@/lib/db/subjects';
import { readChaptersFromDb } from '@/lib/db/chapters';
import { readTestAttemptsStrict } from '@/lib/db/test-attempts';
import { isDesignatedTestRecord, TEST_DATA_EXCLUSION_NOTE } from '@/lib/identity/test-data';
import { ACCESS_GRANTING_ENROLMENT_SQL, parseProductKey } from '@/lib/commerce/products';
import { LearningProgressService } from '@/lib/learning/progress-service';
import { storeFilePaths } from '@/lib/storage/runtime-store';
import { genuineStudentPopulation } from '@/lib/admin/learning-analytics';
import { chapterLabel } from '../db/question-identity';

export type AnalyticsScope = { kind: 'ALL' } | { kind: 'COURSES'; courseIds: Set<number> };
export interface AnalyticsActor { userId: number; role: string; adminRole?: string | null; scope: AnalyticsScope }

// ------------------------------------------------------------------ faculty scope store
const SCOPE_FILE = 'faculty-course-scope.json';
const scopePaths = () => storeFilePaths(SCOPE_FILE, () => [path.join(process.cwd(), 'data', SCOPE_FILE)]);

export interface FacultyScopeRecord { facultyUserId: number; courseIds: number[]; updatedAt: string; updatedBy: number }

export function readFacultyScopes(): FacultyScopeRecord[] {
  for (const p of scopePaths()) {
    if (fs.existsSync(p)) {
      const v = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (!Array.isArray(v)) throw new Error(`${SCOPE_FILE} is not a JSON array`);
      return v;
    }
  }
  return [];
}

export function writeFacultyScope(facultyUserId: number, courseIds: number[], actorId: number): FacultyScopeRecord {
  const all = readFacultyScopes().filter((r) => Number(r.facultyUserId) !== Number(facultyUserId));
  const rec: FacultyScopeRecord = { facultyUserId: Number(facultyUserId), courseIds: [...new Set(courseIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b), updatedAt: new Date().toISOString(), updatedBy: actorId };
  all.push(rec);
  for (const p of scopePaths()) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
    fs.renameSync(tmp, p);
  }
  return rec;
}

// ------------------------------------------------------------------ access
export function analyticsAccessFor(user: { id: number; role: string; adminRole?: string | null }): AnalyticsActor | null {
  if (user.role === 'ADMIN') {
    if (hasPermission(user.adminRole, 'REPORTS', 'read') && hasPermission(user.adminRole, 'TEST_ATTEMPTS', 'read')) {
      return { userId: user.id, role: user.role, adminRole: user.adminRole ?? null, scope: { kind: 'ALL' } };
    }
    return null;
  }
  if (user.role === 'FACULTY') {
    const rec = readFacultyScopes().find((r) => Number(r.facultyUserId) === Number(user.id));
    return { userId: user.id, role: user.role, scope: { kind: 'COURSES', courseIds: new Set((rec?.courseIds || []).map(Number)) } };
  }
  return null;
}

export async function requireLearningAnalytics(req: NextRequest): Promise<{ ok: true; actor: AnalyticsActor } | { ok: false; response: Response }> {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return { ok: false, response: auth.errorResponse! };
  const actor = analyticsAccessFor(auth.user as any);
  if (!actor) return { ok: false, response: NextResponse.json({ success: false, error: 'Forbidden: learning analytics are not available to your role.' }, { status: 403 }) };
  return { ok: true, actor };
}

// ------------------------------------------------------------------ filters
export interface AnalyticsFilters { from: Date; to: Date; courseId?: number; subjectId?: number; examTag?: string; q?: string; page: number; pageSize: number }

export function parseFilters(sp: URLSearchParams): AnalyticsFilters {
  const to = sp.get('to') && !Number.isNaN(Date.parse(sp.get('to')!)) ? new Date(Date.parse(sp.get('to')!) + (/T/.test(sp.get('to')!) ? 0 : 86_399_999)) : new Date();
  const from = sp.get('from') && !Number.isNaN(Date.parse(sp.get('from')!)) ? new Date(sp.get('from')!) : new Date(to.getTime() - 30 * 86_400_000);
  const int = (k: string) => { const n = Number(sp.get(k)); return Number.isInteger(n) && n > 0 ? n : undefined; };
  return {
    from, to, courseId: int('courseId'), subjectId: int('subjectId'),
    examTag: (sp.get('exam') || '').trim().slice(0, 40) || undefined,
    q: (sp.get('q') || '').trim().slice(0, 100).toLowerCase() || undefined,
    page: int('page') || 1, pageSize: Math.min(100, int('pageSize') || 25),
  };
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const UNRESOLVED = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ANSWERED', 'REOPENED'];

// ------------------------------------------------------------------ dataset
async function dataset(actor: AnalyticsActor, f: AnalyticsFilters) {
  const pop = genuineStudentPopulation();
  const db = await getCommerceDb();
  const allCourses = readCoursesFromDb() as any[];
  const courses = allCourses.filter((c) =>
    (actor.scope.kind === 'ALL' || actor.scope.courseIds.has(Number(c.id))) &&
    (!f.courseId || Number(c.id) === f.courseId) &&
    (!f.examTag || String(c.exam || c.examTag || '').toLowerCase() === f.examTag.toLowerCase()));
  const courseIds = new Set(courses.map((c) => Number(c.id)));
  const ids = [...pop.studentIds];

  const enrolRows = ids.length ? (await db.query(`SELECT e.user_id, e.course_id, e.enrolled_at FROM commerce.enrollments e WHERE e.user_id = ANY($1::bigint[]) AND ${ACCESS_GRANTING_ENROLMENT_SQL}`, [ids])).rows : [];
  const enrolments: { userId: number; courseId: number; enrolledAt: string }[] = [];
  for (const r of enrolRows) {
    const p = parseProductKey(r.course_id);
    if (p && p.type === 'COURSE' && courseIds.has(p.id)) enrolments.push({ userId: Number(r.user_id), courseId: p.id, enrolledAt: r.enrolled_at });
  }
  const studentSet = new Set(enrolments.map((e) => e.userId));
  const sids = [...studentSet];
  const users = new Map<number, any>();
  if (sids.length) {
    const rows = AuthDb.getDb().prepare(`SELECT id, fullName, email, createdAt FROM users WHERE id IN (${sids.map(() => '?').join(',')})`).all(...sids) as any[];
    for (const u of rows) users.set(Number(u.id), u);
  }
  const [events, progress, doubts] = sids.length ? await Promise.all([
    db.query(`SELECT user_id, course_id, event_type, content_type, content_identifier, subject_id, chapter_id, event_at, metadata->>'kind' AS kind FROM learning.student_learning_events WHERE user_id = ANY($1::bigint[]) AND event_at BETWEEN $2 AND $3 ORDER BY event_at DESC`, [sids, f.from, f.to]),
    db.query(`SELECT user_id, course_id, content_type, content_identifier, status, completed_at, last_activity_at FROM learning.student_content_progress WHERE user_id = ANY($1::bigint[])`, [sids]),
    db.query(`SELECT id, student_id, course_id, subject_id, chapter_id, title, status, created_at FROM learning.student_doubts WHERE student_id = ANY($1::bigint[]) AND status = ANY($2::text[])`, [sids, UNRESOLVED]),
  ]).then((rs) => rs.map((r) => r.rows)) : [[], [], []];
  const inCourse = (cid: any) => courseIds.has(Number(cid));
  // Watch-ledger rows (Phase 3.18 bookkeeping, refreshed by every position report) are not activity.
  const ev = (events as any[]).filter((e) => inCourse(e.course_id) && e.kind !== 'WATCH_LEDGER');
  const prog = (progress as any[]).filter((p) => inCourse(p.course_id));
  const dbt = (doubts as any[]).filter((d) => inCourse(d.course_id) && (!f.subjectId || Number(d.subject_id) === f.subjectId));

  // Course progress (authoritative summaries from the progress service).
  const summaries = new Map<string, any>();
  for (const e of enrolments) {
    try { summaries.set(`${e.userId}:${e.courseId}`, await LearningProgressService.getStudentCourseProgressSummary(e.userId, e.courseId)); } catch { /* course without curriculum */ }
  }

  // Tests: genuine students in scope; date range on startedAt; exam filter on the attempt's examTag.
  const store = readTestAttemptsStrict();
  const attempts = (store.ok ? (store as any).attempts : []).filter((a: any) =>
    studentSet.has(Number(a.studentId)) && !isDesignatedTestRecord(a) &&
    Date.parse(a.startedAt) >= f.from.getTime() && Date.parse(a.startedAt) <= f.to.getTime() &&
    (!f.examTag || String(a.examTag || '').toLowerCase() === f.examTag.toLowerCase()));
  const subjects = new Map((readSubjectsFromDb() as any[]).map((s) => [Number(s.id), s.subjectName]));
  const chapters = new Map((readChaptersFromDb() as any[]).map((c) => [Number(c.id), c.chapterName]));
  return { pop, courses, courseIds, enrolments, studentSet, users, ev, prog, dbt, summaries, attempts, attemptStore: store.ok ? 'OK' : (store as any).reason || 'UNAVAILABLE', subjects, chapters };
}

type DS = Awaited<ReturnType<typeof dataset>>;

/** Subject / chapter accuracy from evaluated question details + the attempt's question snapshot. */
function performance(attempts: any[], ds: DS, subjectId?: number) {
  const subj = new Map<number, { attempted: number; correct: number }>();
  const chap = new Map<number, { subjectId: number; attempted: number; correct: number }>();
  for (const a of attempts) {
    if (a.status !== 'COMPLETED' || !a.result?.questionDetails) continue;
    for (const q of a.result.questionDetails) {
      const snap = a.questionSnapshots?.[String(q.questionId)];
      if (!snap) continue;
      const sId = Number(snap.subjectId), cId = Number(snap.chapterId);
      if (subjectId && sId !== subjectId) continue;
      if (q.evaluationStatus === 'UNATTEMPTED') continue;
      const ok = q.evaluationStatus === 'CORRECT' ? 1 : 0;
      const s = subj.get(sId) || { attempted: 0, correct: 0 }; s.attempted++; s.correct += ok; subj.set(sId, s);
      const c = chap.get(cId) || { subjectId: sId, attempted: 0, correct: 0 }; c.attempted++; c.correct += ok; chap.set(cId, c);
    }
  }
  return {
    subjectWise: [...subj.entries()].map(([id, v]) => ({ subjectId: id, subject: ds.subjects.get(id) || `Subject #${id}`, attempted: v.attempted, correct: v.correct, accuracy: pct(v.correct, v.attempted) })).sort((a, b) => a.subjectId - b.subjectId),
    chapterWise: [...chap.entries()].map(([id, v]) => ({ chapterId: id, chapter: chapterLabel(id, ds.chapters.get(id)), subjectId: v.subjectId, attempted: v.attempted, correct: v.correct, accuracy: pct(v.correct, v.attempted) })).sort((a, b) => a.chapterId - b.chapterId),
  };
}

const scorePct = (a: any) => (a.result && Number(a.result.maximumMarks) > 0 ? (Number(a.result.finalScore) / Number(a.result.maximumMarks)) * 100 : null);

function distribution(attempts: any[]) {
  const b = { '<25%': 0, '25-50%': 0, '50-75%': 0, '>=75%': 0 } as Record<string, number>;
  for (const a of attempts) { const s = scorePct(a); if (s === null) continue; b[s < 25 ? '<25%' : s < 50 ? '25-50%' : s < 75 ? '50-75%' : '>=75%']++; }
  return b;
}

// ------------------------------------------------------------------ views
export async function overview(actor: AnalyticsActor, f: AnalyticsFilters) {
  const ds = await dataset(actor, f);
  const active = new Set(ds.ev.map((e: any) => Number(e.user_id)));
  const videoRows = ds.prog.filter((p: any) => p.content_type === 'VIDEO');
  const completedTests = ds.attempts.filter((a: any) => a.status === 'COMPLETED');
  const scores = completedTests.map(scorePct).filter((s: any) => s !== null) as number[];
  const completedCourses = [...ds.summaries.values()].filter((s: any) => s.totalTopics > 0 && s.courseCompletionPercentage >= 100).length;
  return {
    generatedAt: new Date().toISOString(),
    filters: { from: f.from.toISOString(), to: f.to.toISOString(), courseId: f.courseId ?? null, subjectId: f.subjectId ?? null, exam: f.examTag ?? null },
    scope: actor.scope.kind === 'ALL' ? 'ALL_COURSES' : `ASSIGNED_COURSES(${[...actor.scope.courseIds].join(',') || 'none'})`,
    note: `${TEST_DATA_EXCLUSION_NOTE} ADMIN and FACULTY accounts are never counted as learners. Enrolment figures are the current state; activity, tests and performance use the selected date range.`,
    population: { genuineStudents: ds.pop.studentIds.size, excludedTestIdentities: ds.pop.excludedTestIdentities, excludedStaffAccounts: ds.pop.excludedStaff },
    totals: {
      genuineEnrolledStudents: ds.studentSet.size,
      activeStudents: active.size,
      courseEnrolments: ds.enrolments.length,
      courseCompletions: completedCourses,
      courseCompletionRate: pct(completedCourses, ds.summaries.size),
      videosStarted: videoRows.length,
      videosCompleted: videoRows.filter((p: any) => p.status === 'COMPLETED').length,
      videoCompletionRate: pct(videoRows.filter((p: any) => p.status === 'COMPLETED').length, videoRows.length),
      testParticipants: new Set(ds.attempts.map((a: any) => Number(a.studentId))).size,
      testParticipationRate: pct(new Set(ds.attempts.map((a: any) => Number(a.studentId))).size, ds.studentSet.size),
      completedTests: completedTests.length,
      averageTestScorePercent: scores.length ? Math.round((scores.reduce((t, s) => t + s, 0) / scores.length) * 10) / 10 : null,
      unresolvedDoubts: ds.dbt.length,
    },
    courseEngagement: ds.courses.map((c) => {
      const learners = ds.enrolments.filter((e) => e.courseId === Number(c.id)).map((e) => e.userId);
      return { courseId: Number(c.id), title: c.title, enrolled: learners.length, active: new Set(ds.ev.filter((e: any) => Number(e.course_id) === Number(c.id)).map((e: any) => Number(e.user_id))).size };
    }),
    ...performance(ds.attempts, ds, f.subjectId),
    unresolvedDoubtsByStatus: UNRESOLVED.map((s) => ({ status: s, count: ds.dbt.filter((d: any) => d.status === s).length })),
    recentActivity: ds.ev.filter((e: any) => e.kind !== 'WATCH_LEDGER').slice(0, 20).map((e: any) => ({ at: e.event_at, studentId: Number(e.user_id), student: ds.users.get(Number(e.user_id))?.fullName || `Student #${e.user_id}`, courseId: Number(e.course_id), event: e.event_type, content: e.content_type ? `${e.content_type} ${e.content_identifier}` : null })),
    attemptStore: ds.attemptStore,
  };
}

export async function courseAnalytics(actor: AnalyticsActor, f: AnalyticsFilters) {
  const ds = await dataset(actor, f);
  const rows = ds.courses.map((c) => {
    const cid = Number(c.id);
    const learners = new Set(ds.enrolments.filter((e) => e.courseId === cid).map((e) => e.userId));
    const sums = [...learners].map((u) => ds.summaries.get(`${u}:${cid}`)).filter(Boolean) as any[];
    const vids = ds.prog.filter((p: any) => Number(p.course_id) === cid && p.content_type === 'VIDEO');
    const att = ds.attempts.filter((a: any) => learners.has(Number(a.studentId)));
    return {
      courseId: cid, title: c.title, exam: c.exam || c.examTag || null, status: c.isActive === false ? 'archived' : 'active',
      enrolledStudents: learners.size,
      activeLearners: new Set(ds.ev.filter((e: any) => Number(e.course_id) === cid).map((e: any) => Number(e.user_id))).size,
      completedChapters: sums.reduce((t, s) => t + Number(s.completedChapters || 0), 0),
      averageProgressPercent: sums.length ? Math.round((sums.reduce((t, s) => t + Number(s.courseCompletionPercentage || 0), 0) / sums.length) * 10) / 10 : null,
      videosStarted: vids.length, videosCompleted: vids.filter((p: any) => p.status === 'COMPLETED').length,
      testParticipants: new Set(att.map((a: any) => Number(a.studentId))).size,
      performanceDistribution: distribution(att.filter((a: any) => a.status === 'COMPLETED')),
    };
  });
  return { generatedAt: new Date().toISOString(), note: 'Test participation counts this course\'s enrolled students who took any test in the date range (tests are not linked to a single course).', rows };
}

function studentRow(ds: DS, uid: number) {
  const u = ds.users.get(uid) || {};
  const ens = ds.enrolments.filter((e) => e.userId === uid);
  const sums = ens.map((e) => ds.summaries.get(`${uid}:${e.courseId}`)).filter(Boolean) as any[];
  const vids = ds.prog.filter((p: any) => Number(p.user_id) === uid && p.content_type === 'VIDEO');
  const last = [ds.ev.find((e: any) => Number(e.user_id) === uid)?.event_at, ...ds.prog.filter((p: any) => Number(p.user_id) === uid).map((p: any) => p.last_activity_at)].filter(Boolean).map((d: any) => new Date(d).getTime());
  const att = ds.attempts.filter((a: any) => Number(a.studentId) === uid);
  return {
    studentId: uid, name: u.fullName || `Student #${uid}`, email: u.email || null,
    enrolledCourses: ens.map((e) => ({ courseId: e.courseId, title: ds.courses.find((c) => Number(c.id) === e.courseId)?.title || `Course #${e.courseId}` })),
    averageProgressPercent: sums.length ? Math.round((sums.reduce((t, s) => t + Number(s.courseCompletionPercentage || 0), 0) / sums.length) * 10) / 10 : null,
    lastLearningActivity: last.length ? new Date(Math.max(...last)).toISOString() : null,
    videosCompleted: vids.filter((p: any) => p.status === 'COMPLETED').length, videosStarted: vids.length,
    testsTaken: att.length, unresolvedDoubts: ds.dbt.filter((d: any) => Number(d.student_id) === uid).length,
  };
}

export async function studentList(actor: AnalyticsActor, f: AnalyticsFilters) {
  const ds = await dataset(actor, f);
  let rows = [...ds.studentSet].map((uid) => studentRow(ds, uid));
  if (f.q) rows = rows.filter((r) => r.name.toLowerCase().includes(f.q!) || String(r.email || '').toLowerCase().includes(f.q!) || String(r.studentId) === f.q);
  rows.sort((a, b) => (b.lastLearningActivity || '').localeCompare(a.lastLearningActivity || '') || a.studentId - b.studentId);
  const total = rows.length;
  return { generatedAt: new Date().toISOString(), total, page: f.page, pageSize: f.pageSize, pages: Math.max(1, Math.ceil(total / f.pageSize)), rows: rows.slice((f.page - 1) * f.pageSize, f.page * f.pageSize), allRows: rows };
}

export async function studentDetail(actor: AnalyticsActor, f: AnalyticsFilters, studentId: number) {
  const ds = await dataset(actor, f);
  if (!ds.studentSet.has(studentId)) return null; // not a genuine learner in the caller's scope
  const att = ds.attempts.filter((a: any) => Number(a.studentId) === studentId);
  return {
    ...studentRow(ds, studentId),
    courseProgress: ds.enrolments.filter((e) => e.userId === studentId).map((e) => {
      const s = ds.summaries.get(`${studentId}:${e.courseId}`);
      return { courseId: e.courseId, title: ds.courses.find((c) => Number(c.id) === e.courseId)?.title, enrolledAt: e.enrolledAt, progressPercent: s ? s.courseCompletionPercentage : null, completedChapters: s ? s.completedChapters : null, totalChapters: s ? s.totalChapters : null, lastActivityAt: s ? s.lastActivityAt : null };
    }),
    testHistory: att.map((a: any) => ({ attemptId: a.id, paperId: a.paperId, paperTitle: a.paperTitle, examTag: a.examTag, startedAt: a.startedAt, status: a.status, submittedAt: a.submittedAt || null, score: a.result ? a.result.finalScore : null, maximumMarks: a.result ? a.result.maximumMarks : null, accuracy: a.result ? a.result.accuracy : null })),
    ...performance(att, ds, f.subjectId),
    unresolvedDoubtList: ds.dbt.filter((d: any) => Number(d.student_id) === studentId).map((d: any) => ({ id: d.id, courseId: d.course_id, title: d.title, status: d.status, createdAt: d.created_at })),
  };
}

// ------------------------------------------------------------------ CSV
const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(rows: any[], columns: { key: string; label: string; map?: (r: any) => unknown }[]): string {
  return [columns.map((c) => csvCell(c.label)).join(','), ...rows.map((r) => columns.map((c) => csvCell(c.map ? c.map(r) : r[c.key])).join(','))].join('\r\n') + '\r\n';
}
