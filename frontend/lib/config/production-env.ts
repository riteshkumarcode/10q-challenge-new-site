// ==============================================================================
// 10Q CHALLENGE — production environment validation (Phase 4.2)
//
// Pure functions (no I/O, Edge-safe). Every message names the VARIABLE and the rule that failed,
// never the value. Used by instrumentation-node.ts (startup gate, exit 78) and by lib/auth/jwt.ts.
// ==============================================================================

/** Secrets published in this repository (tracked examples, development fallbacks). Never accepted in production. */
const PUBLISHED_SECRET_PATTERNS: RegExp[] = [
  /10QChallenge_SecureKey/i,
  /SuperSecret/i,
];

/** Template / placeholder wording. Long enough that a random secret cannot match by chance. */
const PLACEHOLDER_PATTERNS: RegExp[] = [
  /change[-_ ]?me/i,
  /change[-_ ]?this/i,
  /replace[-_ ]?(me|this|with)/i,
  /placeholder/i,
  /example/i,
  /your[-_ ]?(jwt|secret|key|salt|password|token)/i,
  /generate[-_ ]?(a|with|using)/i,
  /<[^>]*>/,
  /^x{8,}$/i,
];

export const MIN_PRODUCTION_SECRET_LENGTH = 32;

/** Returns a description of why a secret is unacceptable for production, or null when acceptable. */
export function productionSecretProblem(name: string, value: string | undefined): string | null {
  const v = (value ?? '').trim();
  if (!v) return `${name} is not set.`;
  if (v.length < MIN_PRODUCTION_SECRET_LENGTH) return `${name} is shorter than ${MIN_PRODUCTION_SECRET_LENGTH} characters.`;
  if (PUBLISHED_SECRET_PATTERNS.some((re) => re.test(v))) return `${name} matches a secret published in the repository (development or example value).`;
  if (PLACEHOLDER_PATTERNS.some((re) => re.test(v))) return `${name} looks like a template placeholder.`;
  if (new Set(v).size < 10) return `${name} has too little variety of characters to be a generated secret.`;
  return null;
}

const isLoopbackHost = (h: string) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(h);

function httpsOrigin(name: string, value: string | undefined, problems: string[], rehearsal: boolean): URL | null {
  const v = (value ?? '').trim();
  if (!v) { problems.push(`${name} is not set.`); return null; }
  let u: URL;
  try { u = new URL(v); } catch { problems.push(`${name} is not a valid absolute URL.`); return null; }
  const loopback = isLoopbackHost(u.hostname);
  if (rehearsal && !loopback) problems.push('LOCAL_PRODUCTION_REHEARSAL is only permitted with a loopback application URL.');
  if (!rehearsal) {
    if (u.protocol !== 'https:') problems.push(`${name} must use https in production.`);
    if (loopback || /^0\.0\.0\.0$/.test(u.hostname)) problems.push(`${name} must not point to a local address in production.`);
  }
  if (u.pathname !== '/' && u.pathname !== '') problems.push(`${name} must be an origin without a path.`);
  return u;
}

/**
 * All problems with the runtime environment of a production server. Empty array = OK.
 * `buildTimeAppUrl` is the NEXT_PUBLIC_APP_URL value compiled into this build (pass
 * process.env.NEXT_PUBLIC_APP_URL from server code: Next.js inlines it at build time).
 */
export function productionEnvironmentProblems(
  env: Record<string, string | undefined>,
  buildTimeAppUrl?: string,
): string[] {
  const problems: string[] = [];
  // Local production-mode rehearsal (acceptance harness on 127.0.0.1 over http). Honoured ONLY when both the
  // compiled and runtime application URLs are loopback addresses, so it can never relax a real deployment
  // (the production image is compiled with https://10qchallenge.tech and the gate then refuses the flag).
  const rehearsal = (env.LOCAL_PRODUCTION_REHEARSAL ?? '').trim().toLowerCase() === 'true';

  if (!(env.DATA_STORE_DIR ?? '').trim()) problems.push('DATA_STORE_DIR is not set.');

  // Phase 4.4: the private password reuse blocklist (lib/auth/password-policy.ts) is mandatory, so a
  // retired credential can never authenticate on a production server. Presence / form only (this
  // module does no I/O); the file itself is validated by tenq-prod-init preflight and at first use.
  const blocklist = (env.PASSWORD_BLOCKLIST_FILE ?? '').trim();
  if (!blocklist) problems.push('PASSWORD_BLOCKLIST_FILE is not set (create it with scripts/password-blocklist.js).');
  else if (!blocklist.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(blocklist)) problems.push('PASSWORD_BLOCKLIST_FILE must be an absolute path.');

  const dbUrl = (env.DATABASE_URL ?? '').trim();
  if (!dbUrl) problems.push('DATABASE_URL is not set.');
  else if (!/^postgres(ql)?:\/\//i.test(dbUrl)) problems.push('DATABASE_URL must be a postgres:// connection URL.');
  else {
    // PostgreSQL TLS (lib/db-tls.ts): verification may not be weakened in production.
    let host = '';
    let params: string[] = [];
    try { const u = new URL(dbUrl); host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase(); params = [...u.searchParams.keys()].map((k) => k.toLowerCase()); } catch { problems.push('DATABASE_URL could not be parsed.'); }
    if (params.some((k) => ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'sslpassword', 'uselibpqcompat', 'sslnegotiation'].includes(k))) {
      problems.push('DATABASE_URL must not carry SSL parameters (sslmode, ssl, sslrootcert, ...); TLS is configured by the application with full verification.');
    }
    if ((env.DATABASE_SSL_REJECT_UNAUTHORIZED ?? '').trim().toLowerCase() === 'false') {
      problems.push('DATABASE_SSL_REJECT_UNAUTHORIZED=false is not permitted in production (certificate verification cannot be disabled).');
    }
    const loopback = host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
    const forceTls = (env.DATABASE_SSL ?? '').trim().toLowerCase() === 'require';
    if ((!loopback || forceTls) && !(env.DATABASE_SSL_CA ?? '').trim() && !(env.PGSSLROOTCERT ?? '').trim()) {
      problems.push('A trusted CA for the PostgreSQL server certificate is required (DATABASE_SSL_CA or PGSSLROOTCERT).');
    }
  }

  const jwtName = env.JWT_SECRET ? 'JWT_SECRET' : 'JWT_SECRET (or SESSION_SECRET)';
  const jwtProblem = productionSecretProblem(jwtName, env.JWT_SECRET || env.SESSION_SECRET);
  if (jwtProblem) problems.push(jwtProblem);

  for (const name of ['CRON_SECRET', 'INTERNAL_REVALIDATION_SECRET']) {
    // In a loopback rehearsal an ABSENT internal secret is allowed (each internal route still fails closed);
    // a weak or placeholder value is refused in every case.
    if (rehearsal && !(env[name] ?? '').trim()) continue;
    const p = productionSecretProblem(name, env[name]);
    if (p) problems.push(p);
  }

  // Canonical application URL: compiled into the build AND supplied at runtime; they must agree.
  const built = buildTimeAppUrl !== undefined ? httpsOrigin('NEXT_PUBLIC_APP_URL (compiled into the build)', buildTimeAppUrl, problems, rehearsal) : null;
  const runtime = httpsOrigin('APP_URL', env.APP_URL, problems, rehearsal);
  // (In a loopback rehearsal both are loopback by construction; the port may differ per harness run.)
  if (built && runtime && !rehearsal && built.origin !== runtime.origin) {
    problems.push('APP_URL does not match the NEXT_PUBLIC_APP_URL compiled into this build. Rebuild the image with the production URL.');
  }

  // Payment mode must be explicit; live credentials required for live mode.
  const payuEnv = (env.PAYU_ENV ?? '').trim().toLowerCase();
  if (!payuEnv) problems.push('PAYU_ENV is not set (must be "production" or "sandbox").');
  else if (!['production', 'sandbox', 'test'].includes(payuEnv)) problems.push('PAYU_ENV has an invalid value (must be "production" or "sandbox").');
  else if (payuEnv === 'production') {
    const key = (env.PAYU_MERCHANT_KEY ?? '').trim();
    const salt = (env.PAYU_MERCHANT_SALT ?? '').trim();
    if (!key || key === 'gtKFFx' || PLACEHOLDER_PATTERNS.some((re) => re.test(key)) || /YourPayU/i.test(key)) problems.push('PAYU_MERCHANT_KEY is missing or is a sandbox/placeholder value while PAYU_ENV=production.');
    if (!salt || salt === '4R38IvwiV57FwVpsgOvTXBdLE4tHUXFW' || PLACEHOLDER_PATTERNS.some((re) => re.test(salt)) || /YourPayU/i.test(salt)) problems.push('PAYU_MERCHANT_SALT is missing or is a sandbox/placeholder value while PAYU_ENV=production.');
    for (const name of ['PAYU_PAYMENT_URL', 'PAYU_POST_SERVICE_URL']) {
      if ((env[name] ?? '').includes('test.payu.in')) problems.push(`${name} points to the PayU sandbox while PAYU_ENV=production.`);
    }
  }

  // Single-process deployment only (JSON stores, SQLite sessions and the outbox lease assume one writer).
  if (env.NODE_APP_INSTANCE !== undefined && env.NODE_APP_INSTANCE !== '0') {
    problems.push('Multiple application instances detected (NODE_APP_INSTANCE). Run exactly one process.');
  }

  return problems;
}
