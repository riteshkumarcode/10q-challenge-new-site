// ==============================================================================
// 10Q CHALLENGE LMS — FAIL-CLOSED INTERNAL ENDPOINT SECRETS
// Location: frontend/lib/internal-secrets.ts
// Used by:  app/api/internal/cron/publish-scheduled/route.ts      (CRON_SECRET)
//           app/api/internal/cache/revalidate-outbox/route.ts     (INTERNAL_REVALIDATION_SECRET, verify)
//           lib/content/revalidation-service.ts                   (INTERNAL_REVALIDATION_SECRET, sign)
//
// Production (NODE_ENV=production): the secret must be configured, non-blank,
// at least MIN_INTERNAL_SECRET_LENGTH characters, and must not equal the public
// development default. Otherwise InternalSecretConfigurationError is thrown and
// callers fail closed. No secret is ever generated at runtime.
//
// Development / test: the configured value is used; if absent, the historical
// development default keeps local cron/revalidation working (unchanged behaviour).
// Those defaults are public and are refused in production.
//
// Error and log messages name the variable only — never its value.
// ==============================================================================

import crypto from 'crypto';

export type InternalSecretName = 'CRON_SECRET' | 'INTERNAL_REVALIDATION_SECRET';

export const MIN_INTERNAL_SECRET_LENGTH = 32;

// Public, development-only defaults (refused in production).
const DEVELOPMENT_DEFAULTS: Record<InternalSecretName, string> = {
  CRON_SECRET: 'dev-cron-secret-10q',
  INTERNAL_REVALIDATION_SECRET: 'dev-reval-secret-key-10q',
};

export class InternalSecretConfigurationError extends Error {
  constructor(message: string) {
    super(`[FAIL-CLOSED INTERNAL SECRET GUARD] ${message}`);
    this.name = 'InternalSecretConfigurationError';
  }
}

export function resolveInternalSecret(name: InternalSecretName): string {
  const configured = process.env[name] || '';

  if (process.env.NODE_ENV === 'production') {
    if (configured.trim().length === 0) {
      throw new InternalSecretConfigurationError(`${name} is not configured. The internal endpoint is disabled until it is set.`);
    }
    if (Object.values(DEVELOPMENT_DEFAULTS).includes(configured)) {
      throw new InternalSecretConfigurationError(`${name} equals a public development default. Configure a unique production secret.`);
    }
    if (configured.trim().length < MIN_INTERNAL_SECRET_LENGTH) {
      throw new InternalSecretConfigurationError(
        `${name} is shorter than ${MIN_INTERNAL_SECRET_LENGTH} characters.`
      );
    }
    return configured;
  }

  return configured || DEVELOPMENT_DEFAULTS[name];
}

/**
 * Constant-time comparison of a client-supplied secret with the expected secret.
 * Buffer lengths are checked first (timingSafeEqual requires equal lengths); on a
 * length mismatch a same-length dummy comparison keeps the work comparable.
 */
export function secretsMatch(provided: string | null | undefined, expected: string): boolean {
  if (typeof provided !== 'string' || provided.length === 0 || !expected) return false;
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    crypto.timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

const loggedConfigErrors = new Set<string>();

/** Logs a configuration error once per message (messages never contain secret values). */
export function logInternalSecretErrorOnce(error: unknown): void {
  if (error instanceof InternalSecretConfigurationError && !loggedConfigErrors.has(error.message)) {
    loggedConfigErrors.add(error.message);
    console.error(error.message);
  }
}

/** Safe, value-free response body for a misconfigured internal endpoint. */
export const INTERNAL_AUTH_MISCONFIGURED_BODY = {
  success: false,
  error: 'Server misconfiguration: internal endpoint authentication is not configured.',
} as const;
