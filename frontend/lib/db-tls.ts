// ==============================================================================
// 10Q CHALLENGE — PostgreSQL TLS policy (Phase 4.2). Shared by the commerce/learning and content pools.
//
//  * The TLS decision uses the PARSED host name (previously the whole URL was searched for "localhost",
//    so a database or user name containing it disabled TLS for a remote server).
//  * Loopback host  -> no TLS (local development), unless DATABASE_SSL=require.
//  * Any other host -> TLS with certificate AND host-name verification (rejectUnauthorized: true),
//    trusting DATABASE_SSL_CA (PEM text) or the PEM file at PGSSLROOTCERT, else the system CA store.
//  * SSL query parameters in DATABASE_URL (sslmode, ssl, sslrootcert, ...) are REMOVED before the URL is
//    handed to pg: node-postgres lets them override the ssl option (sslmode=no-verify would silently
//    disable verification). The production startup gate also refuses them.
//  * DATABASE_SSL_REJECT_UNAUTHORIZED=false is honoured only outside production.
// ==============================================================================
import fs from 'fs';

export const SSL_URL_PARAMS = ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'sslpassword', 'uselibpqcompat', 'sslnegotiation'];

export function databaseHost(databaseUrl: string): string {
  try { return new URL(databaseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return ''; }
}

export function isLoopbackDatabaseHost(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
}

export function stripSslUrlParams(databaseUrl: string): string {
  try {
    const u = new URL(databaseUrl);
    let changed = false;
    for (const k of [...u.searchParams.keys()]) {
      if (SSL_URL_PARAMS.includes(k.toLowerCase())) { u.searchParams.delete(k); changed = true; }
    }
    return changed ? u.toString() : databaseUrl;
  } catch { return databaseUrl; }
}

export function postgresPoolTarget(databaseUrl: string): { connectionString: string; ssl: false | { rejectUnauthorized: boolean; ca?: string; servername?: string } } {
  const host = databaseHost(databaseUrl);
  const connectionString = stripSslUrlParams(databaseUrl);
  const forceTls = (process.env.DATABASE_SSL || '').trim().toLowerCase() === 'require';
  if (isLoopbackDatabaseHost(host) && !forceTls) return { connectionString, ssl: false };
  const caCert =
    process.env.DATABASE_SSL_CA ||
    (process.env.PGSSLROOTCERT && fs.existsSync(process.env.PGSSLROOTCERT) ? fs.readFileSync(process.env.PGSSLROOTCERT, 'utf8') : null);
  const rejectUnauthorized = !(process.env.NODE_ENV !== 'production' && process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'false');
  return { connectionString, ssl: { rejectUnauthorized, ...(caCert ? { ca: caCert } : {}) } };
}
