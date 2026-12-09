import { NextRequest, NextResponse } from 'next/server';
import { AuthDb } from '@/lib/auth/database';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { getCommerceDb } from '@/lib/commerce/db';
import { readTestAttemptsStrict } from '@/lib/db/test-attempts';

export const dynamic = 'force-dynamic';

/** Attempt counts per student from the authoritative store, or null when it cannot be read. */
function getStudentAttemptsCounts(): { counts: Map<number, number> | null; storeStatus: string } {
  const store = readTestAttemptsStrict();
  if (!store.ok) return { counts: null, storeStatus: store.reason };
  const counts = new Map<number, number>();
  for (const a of store.attempts as any[]) {
    const sid = Number(a.studentId);
    if (sid) counts.set(sid, (counts.get(sid) || 0) + 1);
  }
  return { counts, storeStatus: 'OK' };
}

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'STUDENTS', 'LIST_STUDENTS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { searchParams } = new URL(req.url);
  const search = (searchParams.get('search') || '').trim().slice(0, 100) || undefined;
  // Only Super Admins may list non-student accounts through this module.
  const requestedRole = (searchParams.get('role') || 'STUDENT').toUpperCase();
  const role = auth.user.adminRole === 'SUPER_ADMIN' && ['STUDENT', 'ADMIN', 'FACULTY', 'ALL'].includes(requestedRole) ? requestedRole : 'STUDENT';
  const statusParam = searchParams.get('status');
  const isActive = statusParam === 'ACTIVE' ? true : statusParam === 'INACTIVE' ? false : undefined;
  // Validated server-side pagination (defaults keep the previous first-page behaviour).
  const pageSize = Math.min(Math.max(parseInt(searchParams.get('pageSize') || '50', 10) || 50, 1), 200);
  const page = Math.max(parseInt(searchParams.get('page') || '1', 10) || 1, 1);

  const { users, total } = AuthDb.listUsers({
    role,
    search,
    isActive,
    limit: pageSize,
    offset: (page - 1) * pageSize,
  });

  // Query enrolled course counts from commerce.enrollments
  const enrollmentCounts = new Map<number, number>();
  try {
    const commerceDb = await getCommerceDb();
    const res = await commerceDb.query(`
      SELECT user_id, COUNT(*) as count 
      FROM commerce.enrollments 
      WHERE access_state IN ('ACTIVE', 'PROVISIONED')
      GROUP BY user_id
    `);
    res.rows.forEach((r: any) => {
      enrollmentCounts.set(Number(r.user_id), Number(r.count));
    });
  } catch (err) {
    console.error('[AdminStudents] Failed to query commerce.enrollments:', err);
  }

  // Query test attempts count
  const { counts: attemptsCounts, storeStatus: attemptStoreStatus } = getStudentAttemptsCounts();

  // Query latest session for each user
  const sqlite = AuthDb.getDb();
  const sessionStmt = sqlite.prepare(`
    SELECT userId, MAX(createdAt) as lastLogin 
    FROM user_sessions 
    GROUP BY userId
  `);
  const sessionRows = (sessionStmt.all() as any[]) || [];
  const lastLoginMap = new Map<number, string>();
  sessionRows.forEach((r) => lastLoginMap.set(Number(r.userId), r.lastLogin));

  const enriched = users.map((u) => ({
    id: u.id,
    fullName: u.fullName,
    email: u.email,
    mobileNumber: u.mobileNumber,
    role: u.role,
    targetExam: u.targetExam || 'General',
    isActive: u.isActive,
    enrolledCoursesCount: enrollmentCounts.get(u.id) || 0,
    testsAttemptedCount: attemptsCounts ? attemptsCounts.get(u.id) || 0 : null,
    lastLogin: lastLoginMap.get(u.id) || u.createdAt,
    createdAt: u.createdAt,
  }));

  // Summary across ALL student accounts (not just this page), from the actual records.
  const studentIds = (sqlite.prepare("SELECT id, isActive FROM users WHERE role = 'STUDENT'").all() as any[]) || [];
  const summary = {
    totalStudents: studentIds.length,
    activeStudents: studentIds.filter((r) => Number(r.isActive) === 1).length,
    studentsWithActiveEnrolment: studentIds.filter((r) => (enrollmentCounts.get(Number(r.id)) || 0) > 0).length,
    totalTestAttempts: attemptsCounts ? studentIds.reduce((acc, r) => acc + (attemptsCounts.get(Number(r.id)) || 0), 0) : null,
    attemptStoreStatus,
  };

  return NextResponse.json({
    success: true,
    data: enriched,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    summary,
  });
}
