import { NextRequest, NextResponse } from 'next/server';
import { adminFor, audit, readJson, bad } from '@/lib/academic/api';
import { assignSubjectsToCourse, readCourseSubjectsFromDb, readSubjectsFromDb } from '@/lib/db/subjects';
import { readCoursesFromDb, updateCourse } from '@/lib/db/courses';
import { chapterPlacementsForCourse } from '@/lib/academic/placements';
import { activeAssignments } from '@/lib/library/assignment-store';

export const dynamic = 'force-dynamic';

const posInt = (v: unknown) => Number.isInteger(Number(v)) && Number(v) > 0;

/** Keep the legacy course.subjectIds list in step with course-subjects.json (same ids, relationship order). */
async function syncLegacySubjectIds(courseId: number, actor: string) {
  const ids = readCourseSubjectsFromDb()
    .filter((r) => Number(r.courseId) === courseId)
    .sort((a, b) => (Number(a.displayOrder) || 1e9) - (Number(b.displayOrder) || 1e9) || Number(a.id) - Number(b.id))
    .map((r) => Number(r.subjectId));
  const course = readCoursesFromDb().find((c) => Number(c.id) === courseId);
  const current = Array.isArray(course?.subjectIds) ? course!.subjectIds!.map(Number) : [];
  if (current.length === ids.length && current.every((v, i) => v === ids[i])) return;
  const r = await updateCourse(courseId, { subjectIds: ids }, actor);
  if (!r.success) throw new Error(r.error || 'The course subject list could not be updated.');
}

/** Assign one subject to one course (no duplicates; existing rows keep their id and order). */
export async function POST(req: NextRequest) {
  const a = await adminFor(req, 'COURSES', 'ASSIGN_SUBJECT');
  if (!a.ok) return a.response;
  const body = await readJson(req);
  const courseId = Number(body?.courseId), subjectId = Number(body?.subjectId);
  if (!posInt(courseId) || !posInt(subjectId)) return bad('courseId and subjectId are required.');
  const course = readCoursesFromDb().find((c) => Number(c.id) === courseId);
  if (!course) return bad(`Course #${courseId} not found.`, 404);
  const subject: any = readSubjectsFromDb().find((s) => Number(s.id) === subjectId);
  if (!subject) return bad(`Subject #${subjectId} not found.`, 404);
  if (subject.archived) return bad(`Subject '${subject.subjectName}' is archived; restore it first.`, 409);
  const current = readCourseSubjectsFromDb().filter((r) => Number(r.courseId) === courseId).map((r) => Number(r.subjectId));
  if (current.includes(subjectId)) return bad(`'${subject.subjectName}' is already assigned to '${course.title}'.`, 409);
  try {
    const r = await assignSubjectsToCourse(courseId, [...current, subjectId]);
    if (!r.success) return bad(r.error || 'Assignment failed.', 500);
    await syncLegacySubjectIds(courseId, a.actor);
    audit(req, { userId: a.user.id, module: 'COURSES', action: 'ASSIGN_SUBJECT', entityType: 'course-subject', entityId: courseId, operation: 'create', status: 200, after: { courseId, subjectId } });
    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error('[POST /api/admin/academic/course-subjects]', err);
    return bad(err?.message || 'Assignment failed.', 500);
  }
}

/** Remove one subject from one course (the Subject Master is never deleted). */
export async function DELETE(req: NextRequest) {
  const a = await adminFor(req, 'COURSES', 'UNASSIGN_SUBJECT');
  if (!a.ok) return a.response;
  const sp = new URL(req.url).searchParams;
  const courseId = Number(sp.get('courseId')), subjectId = Number(sp.get('subjectId'));
  if (!posInt(courseId) || !posInt(subjectId)) return bad('courseId and subjectId are required.');
  const current = readCourseSubjectsFromDb().filter((r) => Number(r.courseId) === courseId).map((r) => Number(r.subjectId));
  if (!current.includes(subjectId)) return bad('That subject is not assigned to this course.', 404);
  const chapters = chapterPlacementsForCourse(courseId).filter((p) => p.subjectId === subjectId).length;
  const res = [...activeAssignments('VIDEO'), ...activeAssignments('DOCUMENT')].filter((x) => Number(x.courseId) === courseId && Number(x.subjectId) === subjectId && !x.chapterId).length;
  if (chapters || res) {
    return bad(`Remove what is placed under this subject in this course first: ${[chapters ? `${chapters} chapter(s)` : '', res ? `${res} subject-level resource(s)` : ''].filter(Boolean).join(', ')}.`, 409);
  }
  try {
    const r = await assignSubjectsToCourse(courseId, current.filter((s) => s !== subjectId));
    if (!r.success) return bad(r.error || 'Removal failed.', 500);
    await syncLegacySubjectIds(courseId, a.actor);
    audit(req, { userId: a.user.id, module: 'COURSES', action: 'UNASSIGN_SUBJECT', entityType: 'course-subject', entityId: courseId, operation: 'delete', status: 200, after: { courseId, subjectId } });
    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error('[DELETE /api/admin/academic/course-subjects]', err);
    return bad(err?.message || 'Removal failed.', 500);
  }
}
