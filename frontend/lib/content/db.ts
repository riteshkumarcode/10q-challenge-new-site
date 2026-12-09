// ==============================================================================
// 10Q CHALLENGE LMS — FEATURE 13: CONTENT DATABASE CONNECTION LAYER
// Engine: PostgreSQL 16
// Supports: Dedicated external PostgreSQL (via pg.Pool) OR
//           Isolated local PostgreSQL 16 engine (via PGlite)
// Schema: content
// ==============================================================================

import * as path from 'path';
import * as fs from 'fs';
import { selectPostgresEngine } from '../db-engine-policy';
import { mutableStoreRoot, RuntimeStoreUnavailableError } from '../storage/runtime-store';

import { postgresPoolTarget } from '../db-tls';
let pgliteInstance: any = null;
let pgPoolInstance: any = null;
let schemaInitialized = false;
let schemaInitPromise: Promise<void> | null = null;

export interface ContentDbClient {
  query<T = any>(sql: string, params?: any[]): Promise<{ rows: T[]; rowCount: number }>;
  transaction<T>(fn: (client: ContentDbClient) => Promise<T>): Promise<T>;
}

/**
 * Executes a whole multi-statement DDL script. On external PostgreSQL the script is sent as
 * ONE simple-protocol query; node-postgres then resolves to an ARRAY of results, which the
 * row-mapping pool wrapper cannot read (res.rows is undefined). DDL results are unused, so run
 * it on the pool directly. Never split on ';' (scripts may contain $$ blocks).
 */
async function executeContentScript(client: ContentDbClient, sql: string): Promise<void> {
  if (pgliteInstance && typeof pgliteInstance.exec === 'function') {
    await pgliteInstance.exec(sql);
  } else if (pgPoolInstance) {
    await pgPoolInstance.query(sql);
  } else {
    await client.query(sql);
  }
}

/**
 * Ensures the 'content' schema and all required tables exist
 */
export async function ensureContentSchema(client: ContentDbClient): Promise<void> {
  if (schemaInitialized) return;
  // Concurrent first callers share one in-flight initialisation.
  if (schemaInitPromise) return schemaInitPromise;

  schemaInitPromise = (async () => {
  try {
    const check = await client.query(
      `SELECT to_regclass('content.blogs') AS tbl_exists;`
    );
    if (!check.rows[0]?.tbl_exists) {
      // Find migration file
      const candidatePaths = [
        path.join(process.cwd(), 'migrations', 'content', '01_blog_cms_schema.sql'),
        path.join(process.cwd(), '..', 'migrations', 'content', '01_blog_cms_schema.sql'),
        path.join(process.cwd(), 'frontend', 'migrations', 'content', '01_blog_cms_schema.sql'),
      ];
      let migrationSql = '';
      for (const p of candidatePaths) {
        if (fs.existsSync(p)) {
          migrationSql = fs.readFileSync(p, 'utf8');
          break;
        }
      }

      // Phase 4.2: a missing migration file is a packaging defect. Fail visibly (never skip silently).
      if (!migrationSql) {
        throw new Error('Content schema migration migrations/content/01_blog_cms_schema.sql was not found in the application package; content.blogs cannot be created.');
      }
      await executeContentScript(client, migrationSql);
    }

    // Ensure preview tokens table exists even if content.blogs was created earlier
    const tokenCheck = await client.query(
      `SELECT to_regclass('content.blog_preview_tokens') AS tbl_exists;`
    );
    if (!tokenCheck.rows[0]?.tbl_exists) {
      const previewTableSql = `
        CREATE TABLE IF NOT EXISTS content.blog_preview_tokens (
            id SERIAL PRIMARY KEY,
            blog_id INT NOT NULL,
            token_hash VARCHAR(64) NOT NULL UNIQUE,
            created_by VARCHAR(150),
            expires_at TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            revoked_at TIMESTAMPTZ,
            last_used_at TIMESTAMPTZ
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_preview_tokens_hash ON content.blog_preview_tokens(token_hash);
        CREATE INDEX IF NOT EXISTS idx_preview_tokens_blog ON content.blog_preview_tokens(blog_id);
        CREATE INDEX IF NOT EXISTS idx_preview_tokens_validity ON content.blog_preview_tokens(token_hash, expires_at) WHERE revoked_at IS NULL;
      `;
      await executeContentScript(client, previewTableSql);
    }

    // Never mark a schema-less database as initialised (e.g. migration file not found).
    const verify = await client.query(
      `SELECT to_regclass('content.blogs') AS blogs_exists, to_regclass('content.blog_preview_tokens') AS tokens_exists;`
    );
    if (!verify.rows[0]?.blogs_exists || !verify.rows[0]?.tokens_exists) {
      throw new Error('Content schema is incomplete after initialization (content.blogs or content.blog_preview_tokens is missing).');
    }

    schemaInitialized = true;
  } catch (err: any) {
    console.error('[ContentDb] Schema initialization failed:', err.message);
    // Fail closed and allow a later call to retry.
    schemaInitPromise = null;
    throw err;
  }
  })();

  return schemaInitPromise;
}

export async function getContentDb(): Promise<ContentDbClient> {
  // Fail closed: throws in production unless PostgreSQL (or an explicit PGlite opt-in) is configured.
  const selection = selectPostgresEngine('ContentDb');
  const databaseUrl = selection.engine === 'postgres' ? selection.connectionString : undefined;

  // 1. If external PostgreSQL connection string is provided, use pg.Pool
  if (databaseUrl && databaseUrl.startsWith('postgres')) {
    if (!pgPoolInstance) {
      const { Pool } = await import('pg');
      // Re-check after the await: concurrent first calls must share one pool.
      if (!pgPoolInstance) {
      // Phase 4.2: verified TLS for every non-loopback host (see lib/db-tls.ts).
      const tlsTarget = postgresPoolTarget(databaseUrl);
      pgPoolInstance = new Pool({
        connectionString: tlsTarget.connectionString,
        ssl: tlsTarget.ssl,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000,
      });
      }
    }

    const client: ContentDbClient = {
      async query(sql: string, params?: any[]) {
        const res = await pgPoolInstance.query(sql, params);
        return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
      },
      async transaction<T>(fn: (client: ContentDbClient) => Promise<T>): Promise<T> {
        const conn = await pgPoolInstance.connect();
        try {
          await conn.query('BEGIN');
          const txClient: ContentDbClient = {
            async query(sql: string, params?: any[]) {
              const res = await conn.query(sql, params);
              return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
            },
            async transaction() {
              throw new Error('Nested transactions not supported.');
            },
          };
          const result = await fn(txClient);
          await conn.query('COMMIT');
          return result;
        } catch (err) {
          await conn.query('ROLLBACK');
          throw err;
        } finally {
          conn.release();
        }
      },
    };

    await ensureContentSchema(client);
    return client;
  }

  // 2. Otherwise, use isolated local PostgreSQL 16 engine via PGlite
  if (!pgliteInstance) {
    const { PGlite } = await import('@electric-sql/pglite');
    // Re-check after the await: concurrent first calls must never open more than one
    // PGlite engine on the same data directory.
    if (!pgliteInstance) {
    // Phase 3.1E: one authoritative storage root. Production requires DATA_STORE_DIR (throws
    // otherwise); a CONTENT_DATA_STORE_DIR override must equal it in production.
    const storeRoot = mutableStoreRoot('content (PGlite)');
    const override = process.env.CONTENT_DATA_STORE_DIR?.trim();
    if (override && process.env.NODE_ENV === 'production' && storeRoot && path.resolve(override) !== storeRoot) {
      throw new RuntimeStoreUnavailableError('CONTENT_DATA_STORE_DIR differs from DATA_STORE_DIR; production uses one storage root.');
    }
    const baseDir = override || storeRoot || process.cwd();
    const dataDir = path.join(baseDir, 'database', 'pg_content_dev');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    pgliteInstance = new PGlite(dataDir);
    }
  }

  const db = pgliteInstance;

  const client: ContentDbClient = {
    async query(sql: string, params?: any[]) {
      const res = await db.query(sql, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    },
    async transaction<T>(fn: (client: ContentDbClient) => Promise<T>): Promise<T> {
      return await db.transaction(async (tx: any) => {
        const txClient: ContentDbClient = {
          async query(sql: string, params?: any[]) {
            const res = await tx.query(sql, params);
            return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
          },
          async transaction() {
            throw new Error('Nested transactions not supported.');
          },
        };
        return await fn(txClient);
      });
    },
  };

  await ensureContentSchema(client);
  return client;
}

export async function closeContentDb(): Promise<void> {
  schemaInitialized = false;
  schemaInitPromise = null;
  if (pgliteInstance) {
    await pgliteInstance.close();
    pgliteInstance = null;
  }
  if (pgPoolInstance) {
    await pgPoolInstance.end();
    pgPoolInstance = null;
  }
}
