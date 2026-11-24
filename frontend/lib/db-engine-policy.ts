// ==============================================================================
// 10Q CHALLENGE LMS — FAIL-CLOSED POSTGRESQL ENGINE SELECTION POLICY
// Location: frontend/lib/db-engine-policy.ts
// Used by:  lib/commerce/db.ts (commerce + learning schemas), lib/content/db.ts
//
// Purpose: Production must never silently fall back to the embedded PGlite engine.
// PGlite is single-process only; multiple workers (PM2 cluster / Passenger) writing
// the same PGlite directory lose data.
//
//   DATABASE_URL looks like PostgreSQL ("postgres…", any case/leading space):
//       valid postgres:// or postgresql:// URL -> PostgreSQL (pg.Pool)
//       malformed                              -> throws (ALL environments)
//   NODE_ENV !== 'production' (no/other URL)   -> PGlite                 [unchanged dev/test]
//   production + non-PostgreSQL value          -> throws (always)
//   production + DATABASE_URL missing/blank:
//       ALLOW_PGLITE_IN_PRODUCTION=true        -> PGlite + warning (single-worker staging only)
//       otherwise                              -> throws
//
// Error and log messages never include the DATABASE_URL value.
// Authentication SQLite (lib/auth/database.ts) is intentionally NOT governed here.
// ==============================================================================

export class DatabaseEngineConfigurationError extends Error {
  constructor(message: string) {
    super(`[FAIL-CLOSED DB ENGINE GUARD] ${message}`);
    this.name = 'DatabaseEngineConfigurationError';
  }
}

export type PostgresEngineSelection =
  | { engine: 'postgres'; connectionString: string }
  | { engine: 'pglite' };

const SUPPORTED_PROTOCOLS = new Set(['postgres:', 'postgresql:']);
const warnedComponents = new Set<string>();

/**
 * Returns a short, value-free description of what is wrong with a PostgreSQL URL,
 * or null when it is acceptable. Mirrors the forms the `pg` driver accepts
 * (including "user:pass@/db?host=/socket/dir"), but never resolves relative to a
 * default base host the way the driver does.
 */
export function describePostgresUrlProblem(raw: string): string | null {
  if (/\s/.test(raw)) {
    return 'contains whitespace';
  }
  if (!/^postgres(ql)?:\/\//.test(raw)) {
    return 'unsupported protocol (only lowercase postgres:// and postgresql:// are accepted)';
  }

  let parsed: URL;
  let emptyHostForm = false;
  try {
    parsed = new URL(raw);
  } catch {
    try {
      // Same fallback the pg driver uses for "user:pass@/db" (host supplied via ?host=).
      parsed = new URL(raw.replace('@/', '@___EMPTY_HOST___/'));
      emptyHostForm = true;
    } catch {
      return 'cannot be parsed as a URL';
    }
  }

  if (!SUPPORTED_PROTOCOLS.has(parsed.protocol)) {
    return 'unsupported protocol';
  }
  const hasHost = (!emptyHostForm && parsed.hostname.length > 0) || Boolean(parsed.searchParams.get('host'));
  if (!hasHost) {
    return 'has no host';
  }
  return null;
}

export function selectPostgresEngine(component: string): PostgresEngineSelection {
  const raw = process.env.DATABASE_URL;
  const isBlank = !raw || raw.trim().length === 0;

  if (!isBlank && /^\s*postgres/i.test(raw as string)) {
    const problem = describePostgresUrlProblem(raw as string);
    if (!problem) {
      return { engine: 'postgres', connectionString: raw as string };
    }
    // A value that is clearly meant to be PostgreSQL must never be "repaired" by the
    // driver or replaced by PGlite — in any environment.
    throw new DatabaseEngineConfigurationError(
      `${component}: DATABASE_URL looks like a PostgreSQL connection string but is malformed (${problem}). ` +
        `Refusing to use it and refusing to fall back to PGlite.`
    );
  }

  // Development and test behaviour is unchanged.
  if (process.env.NODE_ENV !== 'production') {
    return { engine: 'pglite' };
  }

  if (!isBlank) {
    throw new DatabaseEngineConfigurationError(
      `${component}: DATABASE_URL is set but is not a PostgreSQL connection string ` +
        `(expected postgres:// or postgresql://). Refusing to fall back to PGlite in production.`
    );
  }

  if (process.env.ALLOW_PGLITE_IN_PRODUCTION === 'true') {
    if (!warnedComponents.has(component)) {
      warnedComponents.add(component);
      console.warn(
        `[DB ENGINE WARNING] ${component}: PGlite explicitly allowed in production via ` +
          `ALLOW_PGLITE_IN_PRODUCTION=true. Safe ONLY with a single application worker ` +
          `(single-operator staging). Never enable this for the live production site.`
      );
    }
    return { engine: 'pglite' };
  }

  throw new DatabaseEngineConfigurationError(
    `${component}: DATABASE_URL is not configured. PostgreSQL is required in production and the ` +
      `PGlite fallback is disabled. (ALLOW_PGLITE_IN_PRODUCTION=true may be set only for ` +
      `single-worker staging.)`
  );
}
