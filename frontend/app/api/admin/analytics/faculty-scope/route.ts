// Phase 3.15: which courses each FACULTY account may see in learning analytics. Super Admin only:
// gated on the ROLES module (Super Admin only in lib/auth/permissions.ts; declared explicitly so the
// admin-route RBAC check can verify it). Empty / missing = the faculty member sees nothing.
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { AuthDb } from '@/lib/auth/database';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readFacultyScopes, writeFacultyScope } from '@/lib/admin/learning-insights';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'ROLES', 'VIEW_FACULTY_ANALYTICS_SCOPE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const faculty = AuthDb.getDb().prepare(`SELECT id, fullName, email FROM users WHERE role = 'FACULTY' ORDER BY id`).all() as any[];
  const scopes = readFacultyScopes();
  return NextResponse.json({ success: true, data: faculty.map((u) => ({ facultyUserId: Number(u.id), name: u.fullName, email: u.email, courseIds: scopes.find((s) => Number(s.facultyUserId) === Number(u.id))?.courseIds || [] })) });
}

export async function PUT(req: NextRequest) {
  const auth = await requireAdmin(req, 'ROLES', 'SET_FACULTY_ANALYTICS_SCOPE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const body = await req.json().catch(() => null);
  const facultyUserId = Number(body?.facultyUserId);
  const courseIds: number[] = Array.isArray(body?.courseIds) ? body.courseIds.map(Number) : [];
  const u = AuthDb.getDb().prepare('SELECT id, role FROM users WHERE id = ?').get(facultyUserId) as any;
  if (!u || u.role !== 'FACULTY') return NextResponse.json({ success: false, error: 'facultyUserId must be a FACULTY account.' }, { status: 400 });
  const known = new Set((readCoursesFromDb() as any[]).map((c) => Number(c.id)));
  const bad = courseIds.filter((c) => !known.has(c));
  if (bad.length) return NextResponse.json({ success: false, error: `Unknown course id(s): ${bad.join(', ')}` }, { status: 400 });
  return NextResponse.json({ success: true, data: writeFacultyScope(facultyUserId, courseIds, auth.user.id) });
}
