import { NextRequest, NextResponse } from 'next/server';
import { getClientIp } from '@/lib/auth/client-ip';
import crypto from 'crypto';
import { AuthDb } from '@/lib/auth/database';
import { hashPassword } from '@/lib/auth/password';
import { checkNewPassword } from '@/lib/auth/password-policy';
import { bootstrapClosedReason } from '@/lib/auth/bootstrap-state';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    // 1. One-time restriction: reject if an active admin already exists
    const adminCount = AuthDb.countAdmins();
    // Phase 4.4: the offline bootstrap marker or a backup-restore record also closes this route
    // permanently (a restored pre-bootstrap backup must never reopen first-time bootstrap).
    if (adminCount > 0 || bootstrapClosedReason(AuthDb.getDatabaseInfo().dbPath)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Administrator bootstrap has already been completed. Bootstrap is permanently closed.',
        },
        { status: 403 }
      );
    }

    // 2. Enforce private setup secret
    const configuredSecret = process.env.SETUP_ADMIN_SECRET;
    if (!configuredSecret || configuredSecret.length < 16) {
      return NextResponse.json(
        {
          success: false,
          error: 'Administrator bootstrap secret is not properly configured on this server.',
        },
        { status: 403 }
      );
    }

    let body;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }

    const providedSecret = req.headers.get('x-setup-secret') || body?.setupSecret;
    if (!providedSecret || typeof providedSecret !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Setup secret is required.' },
        { status: 401 }
      );
    }

    // Constant-time comparison of setup secret
    const secretBuffer = Buffer.from(providedSecret);
    const configuredBuffer = Buffer.from(configuredSecret);
    if (
      secretBuffer.length !== configuredBuffer.length ||
      !crypto.timingSafeEqual(secretBuffer, configuredBuffer)
    ) {
      return NextResponse.json(
        { success: false, error: 'Invalid setup secret.' },
        { status: 401 }
      );
    }

    // 3. Validate administrator credentials
    const { fullName, email, password, mobileNumber } = body || {};

    if (!fullName || typeof fullName !== 'string' || fullName.trim().length < 2) {
      return NextResponse.json({ success: false, error: 'Full name must be at least 2 characters.' }, { status: 400 });
    }

    if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ success: false, error: 'A valid email address is required.' }, { status: 400 });
    }

    const policy = checkNewPassword(password); // Phase 4.4: strength + private reuse blocklist
    if (!policy.valid) {
      return NextResponse.json({ success: false, error: policy.reason, code: policy.code }, { status: policy.status });
    }

    const normalizedEmail = email.trim().toLowerCase();

    // Check if email already registered as student
    const existing = AuthDb.findUserByEmail(normalizedEmail);
    if (existing) {
      return NextResponse.json(
        { success: false, error: 'An account with this email address already exists.' },
        { status: 400 }
      );
    }

    // 4. Hash password securely
    const passwordHash = await hashPassword(password);

    // 5. Create initial administrator. The Super Admin role is assigned EXPLICITLY here: this is
    //    the authorised first-admin initialisation (zero active administrators + valid setup
    //    secret). createUser never defaults an administrator to SUPER_ADMIN on its own.
    const adminUser = AuthDb.createUser({
      fullName: fullName.trim(),
      email: normalizedEmail,
      mobileNumber: mobileNumber?.trim() || null,
      passwordHash,
      role: 'ADMIN',
      adminRole: 'SUPER_ADMIN',
      isActive: true,
    });

    const ip = getClientIp(req);
    AuthDb.logAdminActivity({
      userId: adminUser.id,
      action: 'BOOTSTRAP_INITIAL_ADMIN',
      module: 'AUTH',
      entityId: String(adminUser.id),
      ipAddress: ip,
      details: JSON.stringify({ email: adminUser.email, fullName: adminUser.fullName, adminRole: adminUser.adminRole }),
    });

    return NextResponse.json({
      success: true,
      message: 'Initial administrator successfully initialized. Bootstrap is now permanently closed.',
      admin: {
        id: adminUser.id,
        email: adminUser.email,
        fullName: adminUser.fullName,
        role: adminUser.role,
      },
    });
  } catch (error: any) {
    console.error('[POST /api/auth/bootstrap-admin Error]', error);
    return NextResponse.json(
      { success: false, error: 'Administrator bootstrap encountered an internal error.' },
      { status: 500 }
    );
  }
}
