// Phase 4.2 — readiness probe: persistent storage writable, authentication database (SQLite) usable,
// PostgreSQL reachable (SELECT 1, bounded by a timeout), password blocklist usable (Phase 4.7). The response carries only "ok"/"fail" per
// check: no paths, host names, versions, error messages or configuration values. Details go to the
// server log as an error class/code only. The reverse proxy does not expose this route publicly.
import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const TIMEOUT_MS = 3000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

function logFailure(check: string, err: any) {
  const kind = err?.code || err?.name || 'Error';
  console.error(`[health/ready] ${check} check failed (${String(kind).slice(0, 40)})`);
}

async function checkStorage(): Promise<boolean> {
  const dir = process.env.DATA_STORE_DIR?.trim();
  if (!dir) return process.env.NODE_ENV !== 'production';
  const probe = path.join(path.resolve(dir), `.ready-probe-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(probe, 'ok', { flag: 'wx' });
    return fs.readFileSync(probe, 'utf8') === 'ok';
  } finally {
    try { fs.unlinkSync(probe); } catch { /* already gone */ }
  }
}

async function checkSqlite(): Promise<boolean> {
  const { AuthDb } = await import('@/lib/auth/database');
  const row = AuthDb.getDb().prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
  return row?.ok === 1;
}

async function checkPostgres(): Promise<boolean> {
  const { getCommerceDb } = await import('@/lib/commerce/db');
  const db = await getCommerceDb();
  const r = await db.query<{ ok: number }>('SELECT 1 AS ok');
  return Number(r.rows[0]?.ok) === 1;
}

// Phase 4.7: the password reuse blocklist is a mandatory security control. While it is unusable every
// password-setting path refuses (503), so the instance is NOT ready. Only the reason code is logged.
async function checkPasswordPolicy(): Promise<boolean> {
  const { blocklistReadiness } = await import('@/lib/auth/password-policy');
  const r = blocklistReadiness();
  if (!r.ok) throw Object.assign(new Error('password policy unavailable'), { code: r.reason });
  return true;
}

async function run(name: string, fn: () => Promise<boolean>): Promise<'ok' | 'fail'> {
  try { return (await withTimeout(fn(), TIMEOUT_MS)) ? 'ok' : 'fail'; }
  catch (e) { logFailure(name, e); return 'fail'; }
}

export async function GET() {
  const [storage, auth_db, database, password_policy] = await Promise.all([
    run('storage', checkStorage), run('auth_db', checkSqlite), run('database', checkPostgres),
    run('password_policy', checkPasswordPolicy),
  ]);
  const ready = storage === 'ok' && auth_db === 'ok' && database === 'ok' && password_policy === 'ok';
  return NextResponse.json(
    { status: ready ? 'ok' : 'unavailable', checks: { storage, auth_db, database, password_policy } },
    { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
}
