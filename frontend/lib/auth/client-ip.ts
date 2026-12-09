// ==============================================================================
// 10Q CHALLENGE — trusted client IP resolution (R6, Student LMS completion)
//
// X-Forwarded-For is a comma-separated list; each proxy APPENDS the address it received the request
// from. A client can put anything at the LEFT of the list, so the leftmost entry must never be
// trusted. With N trusted reverse proxies in front of the app, the client address is the N-th entry
// from the RIGHT.
//
//   TRUST_PROXY_HOPS   number of trusted reverse proxies (default: 1 in production, 0 otherwise).
//                      0 = no proxy: forwarding headers are ignored entirely.
//
// Owner deployment item: TRUST_PROXY_HOPS must match the real hosting topology (Hostinger: one
// reverse proxy in front of the Node process -> 1). If it is set too high, clients can spoof their
// address; if it is set too low, every visitor shares the proxy's address in rate limits.
// ==============================================================================
import { isIP } from 'net';

export function trustedProxyHops(): number {
  const raw = process.env.TRUST_PROXY_HOPS?.trim();
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0 && n <= 5) return n;
  }
  return process.env.NODE_ENV === 'production' ? 1 : 0;
}

/** Client IP for rate limiting and audit logs. Never the client-controlled leftmost XFF entry. */
export function getClientIp(req: { headers: { get(name: string): string | null } }): string {
  const hops = trustedProxyHops();
  if (hops === 0) return 'direct';
  const chain = (req.headers.get('x-forwarded-for') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const candidate = chain.length >= hops ? chain[chain.length - hops] : null;
  if (candidate) {
    const clean = candidate.replace(/^\[|\]$/g, '').replace(/:\d+$/, (m) => (isIP(candidate) ? m : ''));
    if (isIP(clean)) return clean;
  }
  // A single trusted proxy that sets X-Real-IP itself (overwriting any client value).
  const real = req.headers.get('x-real-ip')?.trim();
  if (hops === 1 && real && isIP(real)) return real;
  return 'unknown';
}
