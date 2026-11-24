import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { SchedulerService } from '@/lib/content/scheduler-service';
import { RevalidationService } from '@/lib/content/revalidation-service';
import {
  resolveInternalSecret,
  secretsMatch,
  logInternalSecretErrorOnce,
  INTERNAL_AUTH_MISCONFIGURED_BODY,
} from '@/lib/internal-secrets';

export const dynamic = 'force-dynamic';

function verifyCronAuth(req: NextRequest, cronSecret: string): boolean {
  const authHeader = req.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7) : '';
  const customHeader = req.headers.get('x-cron-secret');

  // Constant-time comparison; either header may carry the secret (unchanged contract).
  const bearerOk = secretsMatch(token, cronSecret);
  const headerOk = secretsMatch(customHeader, cronSecret);
  return bearerOk || headerOk;
}

export async function POST(req: NextRequest) {
  let cronSecret: string;
  try {
    cronSecret = resolveInternalSecret('CRON_SECRET');
  } catch (err) {
    // Fail closed: never run the scheduler without a valid configured secret.
    logInternalSecretErrorOnce(err);
    return NextResponse.json(INTERNAL_AUTH_MISCONFIGURED_BODY, { status: 500 });
  }

  if (!verifyCronAuth(req, cronSecret)) {
    return NextResponse.json({ success: false, error: 'Unauthorized: invalid cron credentials.' }, { status: 401 });
  }

  try {
    const workerId = `api-cron-${crypto.randomUUID()}`;
    const schedulerResult = await SchedulerService.executeSchedulerCycle(workerId);

    // Optionally process outbox immediately
    let outboxResult = null;
    const { searchParams } = new URL(req.url);
    if (searchParams.get('revalidate') === 'true') {
      outboxResult = await RevalidationService.processOutbox(workerId);
    }

    return NextResponse.json({
      success: true,
      scheduler: schedulerResult,
      outbox: outboxResult,
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return POST(req);
}
