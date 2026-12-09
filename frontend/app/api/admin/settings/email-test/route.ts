import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { recordChangeAudit } from '@/lib/admin/audit';
import { emailReadiness, sendProviderTest } from '@/lib/auth/invitations';

export const dynamic = 'force-dynamic';

// E-mail provider status (Super Admin). Secrets are never returned.
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'SETTINGS', 'VIEW_EMAIL_STATUS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const r = emailReadiness();
  return NextResponse.json({ success: true, ready: r.ready, configured: r.configured, provider: r.provider, reason: r.reason, lastCheck: r.lastCheck });
}

// Send a test message to the signed-in Super Admin's own address and record the result.
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'SETTINGS', 'SEND_TEST_EMAIL');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const r = await sendProviderTest({ id: auth.user.id, email: auth.user.email });
  recordChangeAudit({
    userId: auth.user.id, module: 'SETTINGS', action: 'EMAIL_PROVIDER_TEST', entityType: 'email_provider', entityId: null, operation: 'update',
    result: r.ok ? 'SUCCESS' : 'FAILED', httpStatus: r.ok ? 200 : 502, before: null, after: null, error: r.ok ? null : r.error || null,
  });
  if (!r.ok) return NextResponse.json({ success: false, error: `Test e-mail failed: ${r.error}` }, { status: 502 });
  return NextResponse.json({ success: true, message: `Test e-mail sent to ${auth.user.email}. Student import is now enabled.` });
}
