import { NextRequest, NextResponse } from 'next/server';
import { OrderService } from '@/lib/commerce/order-service';
import {
  resolveInternalSecret,
  secretsMatch,
  logInternalSecretErrorOnce,
  INTERNAL_AUTH_MISCONFIGURED_BODY,
} from '@/lib/internal-secrets';

export const dynamic = 'force-dynamic';

// R4 housekeeping: marks pending orders older than 30 minutes as EXPIRED (audited, nothing
// deleted). Optional: checkout and settlement already enforce expiry on their own.
// Same authentication contract as /api/internal/cron/publish-scheduled (CRON_SECRET, fail closed).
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
    const expired = await OrderService.expireStaleOrders('CRON_SWEEP');
    return NextResponse.json({ success: true, expired });
  } catch (err) {
    console.error('[POST /api/internal/cron/expire-orders]', err);
    return NextResponse.json({ success: false, error: 'Expiry sweep failed.' }, { status: 500 });
  }
}
