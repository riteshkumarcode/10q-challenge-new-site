// ==============================================================================
// 10Q CHALLENGE — admin learning & video analytics (Student LMS completion, WS5 / WS7, R14)
//
// Genuine data only:
//   * population = accounts with role STUDENT (ADMIN and FACULTY accounts are never counted);
//   * designated test identities (identity-policy.json, classified by the ACCOUNT's e-mail, never by
//     an integer id alone) are excluded and the number excluded is reported;
//   * only access-granting enrolments to Course Master courses (test-series products are reported
//     separately);
//   * nothing is estimated or back-filled: a metric without data is null / 0 with its basis stated.
// Read-only. Callers gate it with requireAdmin('REPORTS', ...).
// ==============================================================================
import { AuthDb } from '@/lib/auth/database';
import { getCommerceDb } from '@/lib/commerce/db';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readVideosFromDb } from '@/lib/db/videos';
import { readDocumentsFromDb } from '@/lib/db/documents';
import { readTestAttemptsStrict } from '@/lib/db/test-attempts';
import { isDesignatedTestRecord, TEST_DATA_EXCLUSION_NOTE } from '@/lib/identity/test-data';
import { ACCESS_GRANTING_ENROLMENT_SQL, isTestSeriesKey, parseProductKey } from '@/lib/commerce/products';
import { resolveContentCourseId, videoProgressIdentifiers } from '@/lib/learning/content-binding';

export interface Population { studentIds: Set<number>; excludedTestIdentities: number; excludedStaff: number }

export function genuineStudentPopulation(): Population {
  const rows = AuthDb.getDb().prepare('SELECT id, email, role FROM users').all() as any[];
  const studentIds = new Set<number>();
  let excludedTestIdentities = 0, excludedStaff = 0;
  for (const r of rows) {
    if (r.role !== 'STUDENT') { excludedStaff++; continue; }
    if (isDesignatedTestRecord({ studentEmail: r.email })) { excludedTestIdentities++; continue; }
    studentIds.add(Number(r.id));
  }
  return { studentIds, excludedTestIdentities, excludedStaff };
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

export async function learningAnalytics() {
  const pop = genuineStudentPopulation();
  const ids = [...pop.studentIds];
  const db = await getCommerceDb();
  const courses = readCoursesFromDb() as any[];

  const enrol = ids.length
    ? (await db.query(`SELECT e.user_id, e.course_id FROM commerce.enrollments e WHERE e.user_id = ANY($1::bigint[]) AND ${ACCESS_GRANTING_ENROLMENT_SQL}`, [ids])).rows
    : [];
  const courseLearners = new Map<string, Set<number>>();
  const testSeriesBuyers = new Map<number, Set<number>>();
  for (const r of enrol) {
    const p = parseProductKey(r.course_id);
    if (!p || p.type === 'MENTORSHIP') continue;
    if (p.type === 'TEST_SERIES') { if (!testSeriesBuyers.has(p.id)) testSeriesBuyers.set(p.id, new Set()); testSeriesBuyers.get(p.id)!.add(Number(r.user_id)); continue; }
    const k = String(p.id);
    if (!courseLearners.has(k)) courseLearners.set(k, new Set());
    courseLearners.get(k)!.add(Number(r.user_id));
  }

  const progress = ids.length
    ? (await db.query(`SELECT user_id, course_id, content_type, content_identifier, status FROM learning.student_content_progress WHERE user_id = ANY($1::bigint[])`, [ids])).rows
    : [];
  const activity = ids.length
    ? (await db.query(
        `SELECT course_id,
                COUNT(DISTINCT user_id) FILTER (WHERE event_at >= NOW() - INTERVAL '7 days')::int AS a7,
                COUNT(DISTINCT user_id) FILTER (WHERE event_at >= NOW() - INTERVAL '30 days')::int AS a30
           FROM learning.student_learning_events WHERE user_id = ANY($1::bigint[]) AND COALESCE(metadata->>'kind', '') <> 'WATCH_LEDGER' GROUP BY course_id`, [ids])).rows
    : [];
  const act = new Map(activity.map((a: any) => [String(a.course_id), a]));

  const videos = (readVideosFromDb() as any[]).filter((v) => !v.status || v.status === 'Published');
  const videoRows = videos.map((v) => {
    const keys = new Set(videoProgressIdentifiers(v));
    const rows = progress.filter((p: any) => p.content_type === 'VIDEO' && keys.has(String(p.content_identifier)));
    const started = new Set(rows.map((p: any) => Number(p.user_id))).size;
    const completed = new Set(rows.filter((p: any) => p.status === 'COMPLETED').map((p: any) => Number(p.user_id))).size;
    const courseId = resolveContentCourseId(v);
    const eligible = courseId ? courseLearners.get(String(courseId))?.size || 0 : 0;
    return { videoId: Number(v.id), title: v.title, courseId, durationMinutes: Number(v.durationMinutes || 0) || null, eligibleLearners: eligible, started, completed, completionRateOfStarted: pct(completed, started), reachOfEligible: pct(started, eligible) };
  });

  const documents = (readDocumentsFromDb() as any[]).filter((d) => (!d.status || d.status === 'Published') && !d.libraryOnly);
  const docRows = documents.map((d) => {
    const rows = progress.filter((p: any) => p.content_type === 'PDF' && (String(p.content_identifier) === String(d.id) || String(p.content_identifier) === String(d.fileUrl)));
    return { documentId: Number(d.id), title: d.title, courseId: resolveContentCourseId(d), opened: new Set(rows.map((p: any) => Number(p.user_id))).size, completed: new Set(rows.filter((p: any) => p.status === 'COMPLETED').map((p: any) => Number(p.user_id))).size };
  });

  const courseRows = courses.map((c) => {
    const learners = courseLearners.get(String(c.id)) || new Set<number>();
    const cVideos = videoRows.filter((v) => v.courseId === Number(c.id));
    const cProg = progress.filter((p: any) => Number(p.course_id) === Number(c.id) && learners.has(Number(p.user_id)));
    const completedItems = cProg.filter((p: any) => p.status === 'COMPLETED').length;
    const a = act.get(String(c.id));
    return {
      courseId: Number(c.id), title: c.title, status: c.isActive === false ? 'archived' : 'active',
      activeLearners: learners.size, activeLast7Days: a ? a.a7 : 0, activeLast30Days: a ? a.a30 : 0,
      publishedVideos: cVideos.length, contentCompletions: completedItems,
    };
  });

  // Test attempts: genuine students only (attempt e-mail snapshot also checked).
  const store = readTestAttemptsStrict();
  const attempts = store.ok ? (store as any).attempts.filter((a: any) => pop.studentIds.has(Number(a.studentId)) && !isDesignatedTestRecord(a)) : [];
  const byPaper = new Map<number, any>();
  for (const a of attempts) {
    const k = Number(a.paperId);
    if (!byPaper.has(k)) byPaper.set(k, { paperId: k, title: a.paperTitle, attempts: 0, completed: 0, students: new Set<number>(), scoreSum: 0, scored: 0 });
    const t = byPaper.get(k);
    t.attempts++; t.students.add(Number(a.studentId));
    if (a.status === 'COMPLETED') { t.completed++; const s = Number(a.result?.finalScore); if (Number.isFinite(s)) { t.scoreSum += s; t.scored++; } }
  }
  const tests = [...byPaper.values()].map((t) => ({
    paperId: t.paperId, title: t.title, attempts: t.attempts, completed: t.completed, uniqueStudents: t.students.size,
    averageScore: t.scored ? Math.round((t.scoreSum / t.scored) * 10) / 10 : null,
    purchasers: testSeriesBuyers.get(t.paperId)?.size || 0,
  }));

  return {
    generatedAt: new Date().toISOString(),
    population: { genuineStudents: ids.length, excludedTestIdentities: pop.excludedTestIdentities, excludedStaffAccounts: pop.excludedStaff },
    note: `${TEST_DATA_EXCLUSION_NOTE} ADMIN and FACULTY accounts are never counted as learners.`,
    attemptStore: store.ok ? 'OK' : (store as any).reason || 'UNAVAILABLE',
    courses: courseRows,
    videos: videoRows,
    documents: docRows,
    tests,
  };
}
