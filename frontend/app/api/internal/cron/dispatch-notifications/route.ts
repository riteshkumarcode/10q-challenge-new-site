import { NextRequest, NextResponse } from 'next/server';
import { dispatchPendingNotifications } from '@/lib/email/notifications';
import {
  resolveInternalSecret,
  secretsMatch,
  logInternalSecretErrorOnce,
  INTERNAL_AUTH_MISCONFIGURED_BODY,
} from '@/lib/internal-secrets';

export const dynamic = 'force-dynamic';

// Phase 3.17: retries due transactional notifications (backoff, max 5 attempts, 7-day expiry).
// Same authentication contract as the other internal cron routes (CRON_SECRET, fail closed).
// The response carries counts only (no recipients, no message content).
export async function POST(req: NextRequest) {
  let cronSecret: string;
  try {
    cronSecret = resolveInternalSecret('CRON_SECRET');
  } catch (err) {
    logInternalSecretErrorOnce(err);
    return NextResponse.json(INTERNAL_AUTH_MISCONFIGURED_BODY, { status: 500 });
  }
  const authHeader = req.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7) : '';
  if (!secretsMatch(token, cronSecret) && !secretsMatch(req.headers.get('x-cron-secret'), cronSecret)) {
    return NextResponse.json({ success: false, error: 'Unauthorized: invalid cron credentials.' }, { status: 401 });
  }
  try {
    return NextResponse.json({ success: true, ...(await dispatchPendingNotifications()) });
  } catch (err) {
    console.error('[POST /api/internal/cron/dispatch-notifications]', (err as any)?.message);
    return NextResponse.json({ success: false, error: 'Notification dispatch failed.' }, { status: 500 });
  }
}
