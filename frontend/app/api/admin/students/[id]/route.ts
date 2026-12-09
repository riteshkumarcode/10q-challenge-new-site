import { NextRequest, NextResponse } from 'next/server';
import { productDisplayTitle, productTypeOf } from '@/lib/commerce/products';
import { AuthDb } from '@/lib/auth/database';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { getCommerceDb } from '@/lib/commerce/db';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readTestAttemptsStrict } from '@/lib/db/test-attempts';

export const dynamic = 'force-dynamic';

/** This student's attempts from the authoritative store, or null when it cannot be read. */
function getStudentTestAttempts(studentId: number): { attempts: any[] | null; storeStatus: string } {
  const store = readTestAttemptsStrict();
  if (!store.ok) return { attempts: null, storeStatus: store.reason };
  return { attempts: (store.attempts as any[]).filter((a) => Number(a.studentId) === studentId), storeStatus: 'OK' };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'STUDENTS', 'VIEW_STUDENT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { id } = await params;
  const studentId = Number(id);
  const student = Number.isInteger(studentId) && studentId > 0 ? AuthDb.findUserById(studentId) : null;

  // This module manages student accounts only (administrators are managed under ROLES).
  if (!student || student.role !== 'STUDENT') {
    return NextResponse.json({ success: false, error: 'Student not found.' }, { status: 404 });
  }

  // Get enrolled courses
  let enrollments: any[] = [];
  try {
    const commerceDb = await getCommerceDb();
    const courses = readCoursesFromDb();
    const courseMap = new Map(courses.map((c) => [String(c.id), c]));

    const res = await commerceDb.query(
      `SELECT * FROM commerce.enrollments WHERE user_id = $1 ORDER BY enrolled_at DESC`,
      [studentId]
    );

    enrollments = res.rows.map((r: any) => {
      const course = courseMap.get(String(r.course_id));
      return {
        id: r.id,
        courseId: r.course_id,
        courseTitle: productDisplayTitle(r.course_id, (id) => courseMap.get(id)?.title),
        productType: productTypeOf(r.course_id),
        accessState: r.access_state,
        enrolledAt: r.enrolled_at,
        source: r.enrollment_source,
      };
    });
  } catch (err) {
    console.error('[AdminStudents] Error reading enrollments:', err);
  }

  // Get test attempts
  const { attempts, storeStatus: attemptStoreStatus } = getStudentTestAttempts(studentId);

  return NextResponse.json({
    success: true,
    data: {
      student: {
        id: student.id,
        fullName: student.fullName,
        email: student.email,
        mobileNumber: student.mobileNumber,
        role: student.role,
        targetExam: student.targetExam,
        isActive: student.isActive,
        createdAt: student.createdAt,
        updatedAt: student.updatedAt,
      },
      enrollments,
      attempts,
      attemptStoreStatus,
    },
  });
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'STUDENTS', 'UPDATE_STUDENT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { id } = await params;
  const studentId = Number(id);

  // Only student accounts can be changed here (prevents editing/deactivating administrators).
  const existing = Number.isInteger(studentId) && studentId > 0 ? AuthDb.findUserById(studentId) : null;
  if (!existing || existing.role !== 'STUDENT') {
    return NextResponse.json({ success: false, error: 'Student not found.' }, { status: 404 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  try {
    const { isActive, fullName, mobileNumber, targetExam, revokeSessions } = body || {};
    const profile: { fullName?: string; mobileNumber?: string | null; targetExam?: string | null } = {};
    if (typeof fullName === 'string' && fullName.trim()) profile.fullName = fullName.trim().slice(0, 100);
    if (mobileNumber !== undefined) profile.mobileNumber = mobileNumber ? String(mobileNumber).trim().slice(0, 20) : null;
    if (targetExam !== undefined) profile.targetExam = targetExam ? String(targetExam).trim().slice(0, 50) : null;

    if (Object.keys(profile).length) AuthDb.updateUser(studentId, profile);
    // AuthDb.updateUser ignores isActive; status changes go through setUserActive.
    if (typeof isActive === 'boolean' && isActive !== existing.isActive) AuthDb.setUserActive(studentId, isActive);
    const revoked = revokeSessions === true || isActive === false ? AuthDb.revokeAllUserSessions(studentId) : 0;

    const updated = AuthDb.findUserById(studentId)!;
    AuthDb.logAdminActivity({
      userId: auth.user.id,
      action: 'UPDATE_STUDENT_ACCOUNT',
      module: 'STUDENTS',
      entityId: String(studentId),
      details: JSON.stringify({
        before: { fullName: existing.fullName, mobileNumber: existing.mobileNumber, targetExam: existing.targetExam, isActive: existing.isActive },
        after: { fullName: updated.fullName, mobileNumber: updated.mobileNumber, targetExam: updated.targetExam, isActive: updated.isActive },
        sessionsRevoked: revoked,
      }),
    });

    // Explicit fields only (never the password hash).
    return NextResponse.json({
      success: true,
      data: {
        id: updated.id,
        fullName: updated.fullName,
        email: updated.email,
        mobileNumber: updated.mobileNumber,
        role: updated.role,
        targetExam: updated.targetExam,
        isActive: updated.isActive,
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt,
      },
      sessionsRevoked: revoked,
    });
  } catch (err: any) {
    console.error('[AdminStudents] update failed:', err?.message);
    return NextResponse.json({ success: false, error: 'Could not update the student account.' }, { status: 500 });
  }
}
