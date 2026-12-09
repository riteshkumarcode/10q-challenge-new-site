import { NextRequest, NextResponse } from 'next/server';
import { getClientIp } from '@/lib/auth/client-ip';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { hasPermission, type AdminModule } from '@/lib/auth/permissions';
import { AuthDb } from '@/lib/auth/database';
import { toCsv, type ReportColumn } from '@/lib/admin/reports';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readExamsFromDb } from '@/lib/db/exams';
import { readSubjectsFromDb, readCourseSubjectsFromDb } from '@/lib/db/subjects';
import { readChaptersFromDb } from '@/lib/db/chapters';
import { readTopicsFromDb } from '@/lib/db/topics';
import { readQuestionsFromDb } from '@/lib/db/questions';
import { readTestSeriesFromDb } from '@/lib/db/test-series';
import { recordChangeAudit } from '@/lib/admin/audit';

export const dynamic = 'force-dynamic';

const cols = (keys: string[]): ReportColumn[] => keys.map((k) => ({ key: k, label: k }));

// Each dataset is authorised against its own module (read). Explicit column lists only:
// no password hashes, sessions, tokens or payment secrets are ever exported.
const DATASETS: Record<string, { module: AdminModule; title: string; build: () => { columns: ReportColumn[]; rows: Record<string, unknown>[] } }> = {
  questions: {
    module: 'QUESTIONS', title: 'Question bank',
    build: () => {
      const keys = ['id', 'questionType', 'courseId', 'subjectId', 'chapterId', 'topicId', 'examId', 'questionContent', 'optionA', 'optionB', 'optionC', 'optionD', 'correctOption', 'rangeFrom', 'rangeTo', 'tolerance', 'marks', 'negativeMarks', 'explanation', 'difficulty', 'isActive', 'createdAt', 'updatedAt'];
      return { columns: cols(keys), rows: readQuestionsFromDb() as any[] };
    },
  },
  hierarchy: {
    module: 'QUESTIONS', title: 'Academic hierarchy reference (IDs for imports)',
    build: () => {
      const courses = new Map((readCoursesFromDb() as any[]).map((c) => [Number(c.id), c]));
      const subjects = new Map((readSubjectsFromDb() as any[]).map((s) => [Number(s.id), s]));
      const topics = readTopicsFromDb() as any[];
      const rows: Record<string, unknown>[] = [];
      for (const ch of readChaptersFromDb() as any[]) {
        const base = { courseId: ch.courseId ?? '', courseTitle: courses.get(Number(ch.courseId))?.title ?? '', subjectId: ch.subjectId, subjectName: subjects.get(Number(ch.subjectId))?.subjectName ?? '', chapterId: ch.id, chapterName: ch.chapterName };
        const own = topics.filter((t) => Number(t.chapterId) === Number(ch.id));
        if (own.length === 0) rows.push({ ...base, topicId: '', topicName: '' });
        for (const t of own) rows.push({ ...base, topicId: t.id, topicName: t.topicName });
      }
      return { columns: cols(['courseId', 'courseTitle', 'subjectId', 'subjectName', 'chapterId', 'chapterName', 'topicId', 'topicName']), rows };
    },
  },
  courses: {
    module: 'COURSES', title: 'Courses',
    build: () => ({ columns: cols(['id', 'title', 'slug', 'exam', 'examTag', 'originalPrice', 'discountedPrice', 'isActive', 'createdAt', 'updatedAt']), rows: readCoursesFromDb() as any[] }),
  },
  exams: {
    module: 'EXAMS', title: 'Exams',
    build: () => ({ columns: cols(['id', 'examName', 'slug', 'description', 'isActive', 'createdAt', 'updatedAt']), rows: readExamsFromDb() as any[] }),
  },
  subjects: {
    module: 'SUBJECTS', title: 'Subjects',
    build: () => ({ columns: cols(['id', 'subjectCode', 'subjectName', 'slug', 'isActive', 'createdAt', 'updatedAt']), rows: readSubjectsFromDb() as any[] }),
  },
  'course-subjects': {
    module: 'COURSES', title: 'Course–subject assignments',
    build: () => ({ columns: cols(['courseId', 'subjectId']), rows: readCourseSubjectsFromDb() as any[] }),
  },
  chapters: {
    module: 'CHAPTERS', title: 'Chapters',
    build: () => ({ columns: cols(['id', 'courseId', 'subjectId', 'chapterName', 'slug', 'orderNumber', 'isActive', 'createdAt', 'updatedAt']), rows: readChaptersFromDb() as any[] }),
  },
  topics: {
    module: 'TOPICS', title: 'Topics',
    build: () => ({ columns: cols(['id', 'courseId', 'subjectId', 'chapterId', 'topicName', 'slug', 'orderNumber', 'isActive', 'createdAt', 'updatedAt']), rows: readTopicsFromDb() as any[] }),
  },
  'test-series': {
    module: 'TEST_SERIES', title: 'Test papers',
    build: () => ({
      columns: cols(['id', 'title', 'examTag', 'status', 'durationMinutes', 'price', 'questionCount', 'questionIds', 'createdAt', 'updatedAt']),
      rows: (readTestSeriesFromDb() as any[]).map((t) => ({ ...t, questionCount: Array.isArray(t.questionIds) ? t.questionIds.length : 0, questionIds: Array.isArray(t.questionIds) ? t.questionIds.join(' ') : '' })),
    }),
  },
  students: {
    module: 'STUDENTS', title: 'Students',
    build: () => {
      const rows = AuthDb.getDb()
        .prepare("SELECT id, fullName, email, mobileNumber, targetExam, isActive, createdAt FROM users WHERE role = 'STUDENT' ORDER BY id")
        .all() as any[];
      return { columns: cols(['id', 'fullName', 'email', 'mobileNumber', 'targetExam', 'isActive', 'createdAt']), rows: rows.map((r) => ({ ...r, isActive: Number(r.isActive) === 1 })) };
    },
  },
};

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'OVERVIEW', 'EXPORT_DATA');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const role = auth.user.adminRole ?? null;
  const dataset = req.nextUrl.searchParams.get('dataset');
  const permitted = Object.entries(DATASETS).filter(([, d]) => hasPermission(role, d.module, 'read')).map(([key, d]) => ({ key, title: d.title }));
  if (!dataset) return NextResponse.json({ success: true, datasets: permitted });
  const def = DATASETS[dataset];
  if (!def) return NextResponse.json({ success: false, error: 'Unknown dataset.' }, { status: 400 });
  if (!hasPermission(role, def.module, 'read')) {
    return NextResponse.json({ success: false, error: 'Forbidden: your administrator role cannot export this dataset.' }, { status: 403 });
  }
  try {
    const { columns, rows } = def.build();
    const csv = toCsv(columns, rows);
    // Exports of personal data are audited (who exported what, how many rows) — never the data itself.
    recordChangeAudit({
      userId: auth.user.id, module: def.module, action: 'EXPORT_DATA', entityType: dataset, entityId: null, operation: 'export',
      result: 'SUCCESS', httpStatus: 200, before: null, after: null, extra: { dataset, rowCount: rows.length },
      ipAddress: getClientIp(req), userAgent: req.headers.get('user-agent') || null,
    });
    const date = new Date().toISOString().slice(0, 10);
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="10q-${dataset}-${date}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Row-Count': String(rows.length),
      },
    });
  } catch (err) {
    console.error('[GET /api/admin/data-transfer/export]', err);
    return NextResponse.json({ success: false, error: 'Export failed.' }, { status: 500 });
  }
}
