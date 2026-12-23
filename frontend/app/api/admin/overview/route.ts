import { NextRequest, NextResponse } from 'next/server';
import { visibleRecords } from '@/lib/testseries/import-visibility';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readExamsFromDb } from '@/lib/db/exams';
import { readSubjectsFromDb } from '@/lib/db/subjects';
import { readChaptersFromDb } from '@/lib/db/chapters';
import { readTopicsFromDb } from '@/lib/db/topics';
import { readQuestionsFromDb } from '@/lib/db/questions';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import {
  studentsSummary, enrolmentSummary, commerceSummary, doubtsSummary, testActivitySummary, contentPipelineSummary, enquiriesSummary,
} from '@/lib/admin/operations-summary';

export const dynamic = 'force-dynamic';

// Dashboard data from real records only. Operational sections are included only when the
// caller's role may read the underlying module (same matrix the module APIs enforce).
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'OVERVIEW', 'GET_STATS');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }
  const role = auth.user.adminRole;
  const can = (module: string) => hasPermission(role, module, 'read');

  try {
    const counts = {
      courses: readCoursesFromDb().length,
      exams: readExamsFromDb().length,
      subjects: readSubjectsFromDb().length,
      chapters: visibleRecords(readChaptersFromDb()).length,
      topics: visibleRecords(readTopicsFromDb()).length,
      questions: visibleRecords(readQuestionsFromDb()).length,
    };

    const [students, enrolments, commerce, doubts, tests, content, enquiries] = await Promise.all([
      can('STUDENTS') ? studentsSummary() : null,
      can('ENROLLMENTS') ? enrolmentSummary() : null,
      can('ORDERS') ? commerceSummary() : null,
      can('DOUBTS') ? doubtsSummary() : null,
      can('TEST_ATTEMPTS') ? testActivitySummary() : null,
      can('BLOGS') || can('TEST_SERIES') ? contentPipelineSummary({ blogs: can('BLOGS'), tests: can('TEST_SERIES') }) : null,
      can('ENQUIRIES') ? enquiriesSummary() : null,
    ]);

    return NextResponse.json({
      success: true,
      data: {
        counts,
        operations: { students, enrolments, commerce, doubts, tests, content, enquiries },
        generatedAt: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    console.error('[GET /api/admin/overview Exception]', error?.message);
    return NextResponse.json({ success: false, error: 'Failed to retrieve overview statistics.' }, { status: 500 });
  }
}
