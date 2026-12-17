// ==============================================================================
// Student access to PDFs attached to videos / test series (PDF Library assignments).
// A PDF is reachable ONLY through a destination the student can already use:
//   VIDEO        signed in + active settled course enrolment + video Published + video inside the
//                requested course (same rules as video playback) + assignment exists + PDF Published.
//   TEST_SERIES  signed in + paper Published + availability window opened + test-series access (course
//                enrolment for a course-linked series, purchase / grant, explicit free — the start
//                route's rule, lib/commerce/test-series-access.ts) or an attempt in progress
//                + assignment exists + PDF Published.
// Guessing a document id or file name never grants access: the file is served only by these routes
// (or the admin preview), never from a public URL.
// ==============================================================================
import { NextResponse } from 'next/server';
import { hasPermission } from '@/lib/auth/permissions';
import { LearningProgressService } from '@/lib/learning/progress-service';
import { resolveContentCourseId } from '@/lib/learning/content-binding';
import { AcademicHierarchyValidator } from '@/lib/learning/validation';
import { readVideosFromDb } from '@/lib/db/videos';
import { placementKey, resolvePlacement } from '@/lib/library/placements';
import { getTestSeriesById } from '@/lib/db/test-series';
import { getActiveAttemptForStudent } from '@/lib/db/test-attempts';
import { decideTestStartAccess } from '@/lib/commerce/products';

type Denied = { ok: false; response: NextResponse };
const deny = (status: number, error: string): Denied => ({ ok: false, response: NextResponse.json({ success: false, error }, { status }) });

const isStaff = (user: any, module: string) => user?.role === 'ADMIN' && hasPermission(user?.adminRole ?? null, module, 'read');

export function parsePositiveId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function checkVideoAttachmentAccess(
  user: any,
  courseId: number,
  videoId: number,
  assignmentId: number | null = null
): Promise<{ ok: true; isStaff: boolean } | Denied> {
  if (!AcademicHierarchyValidator.getCourses().some((c: any) => Number(c.id) === courseId)) return deny(404, `Course #${courseId} does not exist.`);
  const staff = isStaff(user, 'VIDEOS');
  if (!staff && !(await LearningProgressService.isStudentEligibleForCourse(user.id, courseId))) {
    return deny(403, 'Forbidden: You do not have an active settled enrollment for this course.');
  }
  const video = readVideosFromDb().find((v) => Number(v.id) === videoId);
  if (!video || (!staff && video.status !== 'Published')) return deny(404, `Video #${videoId} not found or unavailable.`);
  if (assignmentId) {
    // Reusable library: the video reached through one of its assignment placements in this course.
    if (!resolvePlacement('VIDEO', placementKey(videoId, assignmentId), courseId).ok) return deny(403, `Video does not belong to Course #${courseId}.`);
  } else if (resolveContentCourseId(video) !== courseId) return deny(403, `Video does not belong to Course #${courseId}.`);
  return { ok: true, isStaff: staff };
}

export async function checkTestSeriesAttachmentAccess(user: any, paperId: number): Promise<{ ok: true; isStaff: boolean } | Denied> {
  const paper = getTestSeriesById(paperId);
  const staff = isStaff(user, 'TEST_SERIES');
  if (!paper || (!staff && paper.status !== 'Published')) return deny(404, 'Test paper not found or currently unavailable.');
  if (!staff && paper.startDate) {
    const start = new Date(paper.startDate).getTime();
    if (!isNaN(start) && start > Date.now()) return deny(403, 'This test series has not opened yet; its study material becomes available when it opens.');
  }
  const decision = await decideTestStartAccess(user, paper, hasPermission(user?.adminRole ?? null, 'TEST_SERIES', 'update'));
  if (!decision.allowed && !getActiveAttemptForStudent(user.id, paperId)) {
    if (decision.code === 'COURSE_ENROLMENT_REQUIRED') {
      return { ok: false, response: NextResponse.json({ success: false, error: 'COURSE_ENROLMENT_REQUIRED', message: 'This test series is included in a course. Enrol in the course to open its study material.' }, { status: 403 }) };
    }
    if (decision.code !== 'PURCHASE_REQUIRED') return deny(403, 'This test series is not available.');
    return { ok: false, response: NextResponse.json({ success: false, error: 'PURCHASE_REQUIRED', message: 'Purchase this test series to open its study material.' }, { status: 402 }) };
  }
  return { ok: true, isStaff: staff };
}
