import { NextRequest, NextResponse } from 'next/server';
import { getClientIp } from '@/lib/auth/client-ip';
import { validateOrigin } from '@/lib/auth/serverAuth';
import { checkRateLimit, recordFailedAttempt } from '@/lib/auth/rateLimiter';
import { normaliseContactInput, validateContactInput } from '@/lib/site/contact-validation';
import { saveEnquiry } from '@/lib/site/enquiries';

export const dynamic = 'force-dynamic';

const HOUR = 60 * 60 * 1000;
const MAX_BODY_BYTES = 10 * 1024;
const MIN_FILL_MS = 2500;

function clientIp(req: NextRequest): string {
  return getClientIp(req);
}

/** Public contact enquiry. Persists the enquiry; does NOT send email (no provider configured). */
export async function POST(req: NextRequest) {
  // Same-site submissions only (blocks cross-site form spam).
  if (!validateOrigin(req)) {
    return NextResponse.json({ success: false, error: 'Request origin not allowed.' }, { status: 403 });
  }

  const raw = await req.text().catch(() => '');
  if (!raw || raw.length > MAX_BODY_BYTES) {
    return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 });
  }
  let body: any;
  try { body = JSON.parse(raw); } catch {
    return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 });
  }

  const ip = clientIp(req);
  const ipKey = `contact:ip:${ip}`;

  // Spam protection: honeypot field and minimum time spent on the form.
  const elapsed = Number(body?.elapsedMs);
  if ((typeof body?.website === 'string' && body.website.trim() !== '') || !Number.isFinite(elapsed) || elapsed < MIN_FILL_MS) {
    recordFailedAttempt(ipKey, HOUR);
    return NextResponse.json({ success: false, error: 'Your enquiry could not be accepted. Please try again.' }, { status: 400 });
  }

  const input = normaliseContactInput(body);
  const errors = validateContactInput(input);
  if (Object.keys(errors).length) {
    return NextResponse.json({ success: false, error: 'Please correct the highlighted fields.', fieldErrors: errors }, { status: 422 });
  }

  const emailKey = `contact:email:${input.email}`;
  const ipLimit = checkRateLimit(ipKey, 5, HOUR);
  const emailLimit = checkRateLimit(emailKey, 3, HOUR);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    const retry = Math.max(ipLimit.retryAfterSeconds, emailLimit.retryAfterSeconds);
    return NextResponse.json(
      { success: false, error: `Too many enquiries. Please try again in ${Math.ceil(retry / 60)} minute(s).` },
      { status: 429, headers: { 'Retry-After': String(retry) } }
    );
  }

  try {
    const referer = req.headers.get('referer');
    let sourcePath: string | null = null;
    try { sourcePath = referer ? new URL(referer).pathname : null; } catch { sourcePath = null; }
    const { reference } = await saveEnquiry(input, { ip, userAgent: req.headers.get('user-agent') || '', sourcePath });
    recordFailedAttempt(ipKey, HOUR);
    recordFailedAttempt(emailKey, HOUR);
    return NextResponse.json({ success: true, reference }, { status: 201 });
  } catch (err: any) {
    console.error('[POST /api/contact] failed to persist enquiry:', err?.message);
    return NextResponse.json({ success: false, error: 'We could not save your enquiry right now. Please try again shortly.' }, { status: 500 });
  }
}
