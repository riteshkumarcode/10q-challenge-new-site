// ==============================================================================
// 10Q CHALLENGE — transactional e-mail (no extra dependencies)
//
// Providers (EMAIL_PROVIDER):
//   resend   — https://api.resend.com/emails        (EMAIL_API_KEY, EMAIL_FROM)
//   sendgrid — https://api.sendgrid.com/v3/mail/send (EMAIL_API_KEY, EMAIL_FROM)
//   smtp     — any SMTP server (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM; optional
//              SMTP_SECURE=true|false). Selected by EMAIL_PROVIDER=smtp, or automatically when
//              EMAIL_PROVIDER is empty and SMTP_HOST is set. Host and port are never assumed: all
//              five values are required. Port 465 uses implicit TLS; other ports require STARTTLS.
//              The password is read from the environment only and is never logged or returned.
//   test-outbox — appends messages to EMAIL_TEST_OUTBOX (JSON lines). Allowed ONLY when
//                 TEST_DATABASE_MODE=isolated and NODE_ENV !== 'production'.
// Message bodies can contain single-use links: they are never logged, and provider errors
// are reduced to a status code and a short message before being stored.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import nodemailer from 'nodemailer';

export type EmailProvider = 'resend' | 'sendgrid' | 'smtp' | 'test-outbox';
export interface EmailMessage { to: string; subject: string; text: string; html?: string; /** provider-side de-duplication (Resend Idempotency-Key) */ idempotencyKey?: string }
export type SendResult = { ok: true; providerMessageId: string | null } | { ok: false; error: string };

const isIsolatedTest = () => process.env.TEST_DATABASE_MODE === 'isolated' && process.env.NODE_ENV !== 'production';

export function getEmailConfig(): { configured: boolean; provider: EmailProvider | null; from: string | null; reason?: string; fingerprint: string | null } {
  const explicit = String(process.env.EMAIL_PROVIDER || '').trim().toLowerCase();
  const provider = (explicit || (String(process.env.SMTP_HOST || '').trim() ? 'smtp' : '')) as EmailProvider;
  const from = String((provider === 'smtp' ? process.env.SMTP_FROM || process.env.EMAIL_FROM : process.env.EMAIL_FROM) || '').trim() || null;
  if (!provider) return { configured: false, provider: null, from, reason: 'No e-mail provider is configured (set the SMTP_* variables or EMAIL_PROVIDER).', fingerprint: null };
  if (provider === 'test-outbox') {
    if (!isIsolatedTest()) return { configured: false, provider, from, reason: 'The test outbox is only available in isolated test mode.', fingerprint: null };
    if (!process.env.EMAIL_TEST_OUTBOX) return { configured: false, provider, from, reason: 'EMAIL_TEST_OUTBOX is not set.', fingerprint: null };
  } else if (provider === 'smtp') {
    const smtp = smtpSettings();
    if (!smtp.ok) return { configured: false, provider, from, reason: smtp.reason, fingerprint: null };
  } else if (provider === 'resend' || provider === 'sendgrid') {
    if (!process.env.EMAIL_API_KEY) return { configured: false, provider, from, reason: 'EMAIL_API_KEY is not set.', fingerprint: null };
  } else {
    return { configured: false, provider: null, from, reason: `Unsupported EMAIL_PROVIDER '${provider}'.`, fingerprint: null };
  }
  if (!from || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$|<[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>$/.test(from)) {
    return { configured: false, provider, from, reason: 'EMAIL_FROM must be a valid sender address.', fingerprint: null };
  }
  // Fingerprint identifies the configuration without revealing the key.
  const fingerprint = crypto.createHash('sha256').update(`${provider}|${from}|${process.env.EMAIL_API_KEY || ''}|${process.env.EMAIL_TEST_OUTBOX || ''}|${process.env.SMTP_HOST || ''}|${process.env.SMTP_PORT || ''}|${process.env.SMTP_USER || ''}|${process.env.SMTP_PASSWORD || ''}`).digest('hex').slice(0, 32);
  return { configured: true, provider, from, fingerprint };
}

/** SMTP settings from the environment. Nothing is defaulted: a missing value means "not configured". */
function smtpSettings(): { ok: true; host: string; port: number; secure: boolean; user: string; pass: string } | { ok: false; reason: string } {
  const host = String(process.env.SMTP_HOST || '').trim();
  const portRaw = String(process.env.SMTP_PORT || '').trim();
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASSWORD || '');
  const missing = [!host && 'SMTP_HOST', !portRaw && 'SMTP_PORT', !user && 'SMTP_USER', !pass && 'SMTP_PASSWORD', !String(process.env.SMTP_FROM || process.env.EMAIL_FROM || '').trim() && 'SMTP_FROM'].filter(Boolean);
  if (missing.length) return { ok: false, reason: `SMTP is not configured: ${missing.join(', ')} not set.` };
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host)) return { ok: false, reason: 'SMTP_HOST is not a valid host name.' };
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: 'SMTP_PORT must be a port number.' };
  const secureRaw = String(process.env.SMTP_SECURE || '').trim().toLowerCase();
  const secure = secureRaw === 'true' ? true : secureRaw === 'false' ? false : port === 465;
  return { ok: true, host, port, secure, user, pass };
}

let smtpTransport: { key: string; transport: nodemailer.Transporter } | null = null;
function getSmtpTransport(): nodemailer.Transporter {
  const s = smtpSettings();
  if (!s.ok) throw new Error(s.reason);
  const key = crypto.createHash('sha256').update(`${s.host}|${s.port}|${s.secure}|${s.user}|${s.pass}`).digest('hex');
  if (smtpTransport?.key !== key) {
    smtpTransport = {
      key,
      transport: nodemailer.createTransport({
        host: s.host,
        port: s.port,
        secure: s.secure,
        requireTLS: !s.secure, // never send credentials over an unencrypted connection
        auth: { user: s.user, pass: s.pass },
        tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 20000,
        logger: false,
        debug: false,
      }),
    };
  }
  return smtpTransport.transport;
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
    if (cfg.provider === 'smtp') {
      try {
        const info = await getSmtpTransport().sendMail({ from: cfg.from, to: message.to, subject: message.subject, text: message.text, ...(message.html ? { html: message.html } : {}), ...(message.idempotencyKey ? { messageId: `<${crypto.createHash('sha256').update(message.idempotencyKey).digest('hex').slice(0, 40)}@10q-mailer>` } : {}) });
        return { ok: true, providerMessageId: info?.messageId ? String(info.messageId) : null };
      } catch (err: any) {
        // Only the SMTP response code / a generic reason: never the message, credentials or links.
        const code = Number(err?.responseCode) || null;
        const kind = err?.code === 'EAUTH' ? 'authentication failed' : err?.code === 'ETIMEDOUT' || err?.code === 'ECONNECTION' ? 'could not connect to the SMTP server' : 'the SMTP server rejected the message';
        return { ok: false, error: shortError(null, code ? `${kind} (SMTP ${code})` : kind) };
      }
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
