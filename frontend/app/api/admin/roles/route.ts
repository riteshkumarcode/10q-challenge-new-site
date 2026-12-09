import { NextRequest, NextResponse } from 'next/server';
import { AuthDb } from '@/lib/auth/database';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { hashPassword } from '@/lib/auth/password';
import { checkNewPassword } from '@/lib/auth/password-policy';
import {
  ADMIN_ROLES, ADMIN_ROLE_LABELS, ADMIN_ROLE_DESCRIPTIONS, isAdminRole, permissionsForRole,
} from '@/lib/auth/permissions';

export const dynamic = 'force-dynamic';

// Administrator accounts & roles. The ROLES module is Super Admin only (lib/auth/permissions.ts),
// enforced by requireAdmin on every method below.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function audit(actorId: number, action: string, entityId: number, details: Record<string, unknown>) {
  AuthDb.logAdminActivity({ userId: actorId, action, module: 'ROLES', entityId: String(entityId), details: JSON.stringify(details) });
}

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'ROLES', 'VIEW_ROLES');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const db = AuthDb.getDb();
  const admins = db
    .prepare(
      `SELECT u.id, u.fullName, u.email, u.mobileNumber, u.role, u.adminRole, u.isActive, u.createdAt, u.updatedAt,
              COUNT(s.sessionId) AS activeSessionsCount, MAX(s.createdAt) AS lastSessionAt
         FROM users u
         LEFT JOIN user_sessions s ON s.userId = u.id AND s.isRevoked = 0 AND s.expiresAt > ?
        WHERE u.role = 'ADMIN'
        GROUP BY u.id
        ORDER BY u.id ASC`
    )
    .all(new Date().toISOString()) as any[];

  return NextResponse.json({
    success: true,
    currentUserId: auth.user.id,
    roles: ADMIN_ROLES.map((r) => ({ value: r, label: ADMIN_ROLE_LABELS[r], description: ADMIN_ROLE_DESCRIPTIONS[r], permissions: permissionsForRole(r) })),
    data: admins.map((a) => ({
      id: Number(a.id),
      fullName: a.fullName,
      email: a.email,
      mobileNumber: a.mobileNumber,
      role: a.role,
      adminRole: a.adminRole,
      adminRoleLabel: isAdminRole(a.adminRole) ? ADMIN_ROLE_LABELS[a.adminRole as keyof typeof ADMIN_ROLE_LABELS] : 'Unassigned',
      isActive: Boolean(a.isActive),
      activeSessionsCount: Number(a.activeSessionsCount || 0),
      lastSessionAt: a.lastSessionAt || null,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      permissions: permissionsForRole(a.adminRole),
    })),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'ROLES', 'CREATE_ADMIN');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 }); }
  const fullName = String(body?.fullName || '').trim();
  const email = String(body?.email || '').trim().toLowerCase();
  const password = String(body?.password || '');
  const mobileNumber = body?.mobileNumber ? String(body.mobileNumber).trim().slice(0, 20) : null;
  const adminRole = body?.adminRole;

  if (!fullName || fullName.length > 100) return NextResponse.json({ success: false, error: 'Full name is required (max 100 characters).' }, { status: 400 });
  if (!EMAIL_RE.test(email) || email.length > 254) return NextResponse.json({ success: false, error: 'A valid email address is required.' }, { status: 400 });
  if (!isAdminRole(adminRole)) return NextResponse.json({ success: false, error: `Role must be one of: ${ADMIN_ROLES.join(', ')}.` }, { status: 400 });
  const policy = checkNewPassword(password); // Phase 4.4: strength + private reuse blocklist
  if (!policy.valid) return NextResponse.json({ success: false, error: policy.reason, code: policy.code }, { status: policy.status });
  if (AuthDb.findUserByEmail(email)) return NextResponse.json({ success: false, error: 'A user with this email already exists.' }, { status: 409 });

  try {
    const created = AuthDb.createUser({
      fullName, email, mobileNumber, passwordHash: await hashPassword(password), role: 'ADMIN', adminRole, isActive: true,
    });
    audit(auth.user.id, 'CREATE_ADMIN_ACCOUNT', created.id, { email: created.email, adminRole });
    const { passwordHash: _omit, ...safe } = created;
    void _omit;
    return NextResponse.json({ success: true, data: { ...safe, permissions: permissionsForRole(adminRole) } }, { status: 201 });
  } catch (err) {
    console.error('[Admin Roles] create failed:', (err as Error).message);
    return NextResponse.json({ success: false, error: 'Could not create the administrator account.' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  const auth = await requireAdmin(req, 'ROLES', 'UPDATE_ADMIN');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 }); }
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'Administrator ID required.' }, { status: 400 });

  const target = AuthDb.findUserById(id);
  if (!target || target.role !== 'ADMIN') return NextResponse.json({ success: false, error: 'Administrator not found.' }, { status: 404 });

  const wantsRole = body?.adminRole !== undefined;
  const wantsStatus = typeof body?.isActive === 'boolean';
  const isSelf = target.id === auth.user.id;

  if (wantsRole && !isAdminRole(body.adminRole)) {
    return NextResponse.json({ success: false, error: `Role must be one of: ${ADMIN_ROLES.join(', ')}.` }, { status: 400 });
  }
  if (isSelf && ((wantsRole && body.adminRole !== target.adminRole) || (wantsStatus && body.isActive === false))) {
    return NextResponse.json({ success: false, error: 'You cannot change your own role or deactivate your own account.' }, { status: 403 });
  }
  // The last active Super Admin can be neither demoted nor deactivated.
  const losesSuper = target.adminRole === 'SUPER_ADMIN' && target.isActive &&
    ((wantsRole && body.adminRole !== 'SUPER_ADMIN') || (wantsStatus && body.isActive === false));
  if (losesSuper && AuthDb.countActiveAdminsWithRole('SUPER_ADMIN') <= 1) {
    return NextResponse.json({ success: false, error: 'At least one active Super Admin must remain.' }, { status: 409 });
  }

  const before = { fullName: target.fullName, mobileNumber: target.mobileNumber, adminRole: target.adminRole, isActive: target.isActive };
  try {
    const profile: { fullName?: string; mobileNumber?: string | null } = {};
    if (typeof body?.fullName === 'string' && body.fullName.trim()) profile.fullName = body.fullName.trim().slice(0, 100);
    if (body?.mobileNumber !== undefined) profile.mobileNumber = body.mobileNumber ? String(body.mobileNumber).trim().slice(0, 20) : null;
    if (Object.keys(profile).length) AuthDb.updateUser(id, profile);
    if (wantsRole && body.adminRole !== target.adminRole) AuthDb.setAdminRole(id, body.adminRole);
    if (wantsStatus && body.isActive !== target.isActive) AuthDb.setUserActive(id, body.isActive);

    // Access changes take effect immediately: end the account's sessions.
    const accessChanged = (wantsRole && body.adminRole !== target.adminRole) || (wantsStatus && body.isActive === false);
    const revoked = accessChanged || body?.revokeSessions === true ? AuthDb.revokeAllUserSessions(id) : 0;

    const updated = AuthDb.findUserById(id)!;
    const after = { fullName: updated.fullName, mobileNumber: updated.mobileNumber, adminRole: updated.adminRole, isActive: updated.isActive };
    audit(auth.user.id, 'UPDATE_ADMIN_ACCOUNT', id, { before, after, sessionsRevoked: revoked });
    const { passwordHash: _omit, ...safe } = updated;
    void _omit;
    return NextResponse.json({ success: true, data: { ...safe, permissions: permissionsForRole(updated.adminRole) }, sessionsRevoked: revoked });
  } catch (err) {
    console.error('[Admin Roles] update failed:', (err as Error).message);
    return NextResponse.json({ success: false, error: 'Could not update the administrator account.' }, { status: 500 });
  }
}
