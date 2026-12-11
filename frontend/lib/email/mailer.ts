// ==============================================================================
// 10Q CHALLENGE — transactional e-mail (no extra dependencies)
//
// Providers (EMAIL_PROVIDER):
//   resend   — https://api.resend.com/emails        (EMAIL_API_KEY, EMAIL_FROM)
//   sendgrid — https://api.sendgrid.com/v3/mail/send (EMAIL_API_KEY, EMAIL_FROM)
//   test-outbox — appends messages to EMAIL_TEST_OUTBOX (JSON lines). Allowed ONLY when
//                 TEST_DATABASE_MODE=isolated and NODE_ENV !== 'production'.
// Message bodies can contain single-use links: they are never logged, and provider errors
// are reduced to a status code and a short message before being stored.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export type EmailProvider = 'resend' | 'sendgrid' | 'test-outbox';
export interface EmailMessage { to: string; subject: string; text: string; html?: string; /** provider-side de-duplication (Resend Idempotency-Key) */ idempotencyKey?: string }
export type SendResult = { ok: true; providerMessageId: string | null } | { ok: false; error: string };

const isIsolatedTest = () => process.env.TEST_DATABASE_MODE === 'isolated' && process.env.NODE_ENV !== 'production';

export function getEmailConfig(): { configured: boolean; provider: EmailProvider | null; from: string | null; reason?: string; fingerprint: string | null } {
  const provider = String(process.env.EMAIL_PROVIDER || '').trim().toLowerCase() as EmailProvider;
  const from = String(process.env.EMAIL_FROM || '').trim() || null;
  if (!provider) return { configured: false, provider: null, from, reason: 'EMAIL_PROVIDER is not set.', fingerprint: null };
  if (provider === 'test-outbox') {
    if (!isIsolatedTest()) return { configured: false, provider, from, reason: 'The test outbox is only available in isolated test mode.', fingerprint: null };
    if (!process.env.EMAIL_TEST_OUTBOX) return { configured: false, provider, from, reason: 'EMAIL_TEST_OUTBOX is not set.', fingerprint: null };
  } else if (provider === 'resend' || provider === 'sendgrid') {
    if (!process.env.EMAIL_API_KEY) return { configured: false, provider, from, reason: 'EMAIL_API_KEY is not set.', fingerprint: null };
  } else {
    return { configured: false, provider: null, from, reason: `Unsupported EMAIL_PROVIDER '${provider}'.`, fingerprint: null };
  }
  if (!from || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$|<[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>$/.test(from)) {
    return { configured: false, provider, from, reason: 'EMAIL_FROM must be a valid sender address.', fingerprint: null };
  }
  // Fingerprint identifies the configuration without revealing the key.
  const fingerprint = crypto.createHash('sha256').update(`${provider}|${from}|${process.env.EMAIL_API_KEY || ''}|${process.env.EMAIL_TEST_OUTBOX || ''}`).digest('hex').slice(0, 32);
  return { configured: true, provider, from, fingerprint };
}

const shortError = (status: number | null, msg: string) => `${status ? `HTTP ${status}: ` : ''}${msg.replace(/\s+/g, ' ').slice(0, 200)}`;

export async function sendEmail(message: EmailMessage): Promise<SendResult> {
  const cfg = getEmailConfig();
  if (!cfg.configured || !cfg.provider || !cfg.from) return { ok: false, error: cfg.reason || 'E-mail is not configured.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(message.to)) return { ok: false, error: 'Recipient address is invalid.' };
  try {
    if (cfg.provider === 'test-outbox') {
      const file = path.resolve(String(process.env.EMAIL_TEST_OUTBOX));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (process.env.EMAIL_TEST_FAIL_TO && message.to.toLowerCase() === process.env.EMAIL_TEST_FAIL_TO.toLowerCase()) {
        return { ok: false, error: 'Simulated delivery failure (test outbox).' };
      }
      const id = crypto.randomUUID();
      if (message.idempotencyKey && fs.existsSync(file) && fs.readFileSync(file, 'utf-8').split('\n').some((l) => l.includes(`"idempotencyKey":${JSON.stringify(message.idempotencyKey)}`))) {
        return { ok: true, providerMessageId: null }; // same idempotency key: a provider would not send it twice
      }
      fs.appendFileSync(file, JSON.stringify({ id, from: cfg.from, ...message, at: new Date().toISOString() }) + '\n', 'utf-8');
      return { ok: true, providerMessageId: id };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      if (cfg.provider === 'resend') {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          signal: controller.signal,
          headers: { Authorization: `Bearer ${process.env.EMAIL_API_KEY}`, 'Content-Type': 'application/json', ...(message.idempotencyKey ? { 'Idempotency-Key': message.idempotencyKey.slice(0, 256) } : {}) },
          body: JSON.stringify({ from: cfg.from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
        });
        const body: any = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: shortError(res.status, String(body?.message || body?.name || 'Provider rejected the message.')) };
        return { ok: true, providerMessageId: body?.id ? String(body.id) : null };
      }
      const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        signal: controller.signal,
        headers: { Authorization: `Bearer ${process.env.EMAIL_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: message.to }] }],
          from: { email: cfg.from.replace(/^.*<|>$/g, '') },
          subject: message.subject,
          content: [{ type: 'text/plain', value: message.text }, ...(message.html ? [{ type: 'text/html', value: message.html }] : [])],
        }),
      });
      if (!res.ok) {
        const body: any = await res.json().catch(() => ({}));
        return { ok: false, error: shortError(res.status, String(body?.errors?.[0]?.message || 'Provider rejected the message.')) };
      }
      return { ok: true, providerMessageId: res.headers.get('x-message-id') };
    } finally {
      clearTimeout(timer);
    }
  } catch (err: any) {
    return { ok: false, error: shortError(null, err?.name === 'AbortError' ? 'Provider request timed out.' : 'Could not reach the e-mail provider.') };
  }
}

export function publicAppUrl(): string {
  return String(process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://10qchallenge.tech').replace(/\/$/, '');
}
