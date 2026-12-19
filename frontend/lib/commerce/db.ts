// ==============================================================================
// 10Q CHALLENGE LMS — COMMERCE DATABASE CONNECTION LAYER
// Engine: PostgreSQL 16
// Supports: Dedicated external PostgreSQL (via pg.Pool) OR
//           Isolated local PostgreSQL 16 engine (via PGlite)
// Schema: commerce
// ==============================================================================

import * as path from 'path';
import * as fs from 'fs';
import { assertSafeDatabaseTarget } from '../db-guard';
import { selectPostgresEngine } from '../db-engine-policy';
import { assertCommerceDirNotQuarantined } from '../db-quarantine';
import { mutableStoreRoot } from '../storage/runtime-store';

import { postgresPoolTarget } from '../db-tls';
let pgliteInstance: any = null;
let pgPoolInstance: any = null;
let schemaInitPromise: Promise<void> | null = null;
let schemaInitialized = false;

export interface CommerceDbClient {
  query<T = any>(sql: string, params?: any[]): Promise<{ rows: T[]; rowCount: number }>;
  transaction<T>(fn: (client: CommerceDbClient) => Promise<T>): Promise<T>;
}

function findMigrationFile(relPath: string): string | null {
  const candidates = [
    path.join(process.cwd(), 'migrations', relPath),
    path.join(process.cwd(), '..', 'migrations', relPath),
    path.join(process.cwd(), 'frontend', 'migrations', relPath),
    path.resolve(__dirname, '..', '..', '..', 'migrations', relPath),
    path.resolve(__dirname, '..', '..', 'migrations', relPath),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return c;
    }
  }
  return null;
}

async function executeSqlScript(client: CommerceDbClient, sql: string, rawConnection?: any): Promise<void> {
  if (pgliteInstance && typeof pgliteInstance.exec === 'function') {
    await pgliteInstance.exec(sql);
  } else if (rawConnection) {
    // Same as below, but on the dedicated connection that holds the migration advisory lock.
    await rawConnection.query(sql);
  } else if (pgPoolInstance) {
    // Migration scripts are sent whole as ONE parameterless simple-protocol query, which
    // PostgreSQL executes as a single implicit transaction (all statements or none; the
    // scripts contain no explicit BEGIN/COMMIT). For multi-statement queries node-postgres
    // resolves to an ARRAY of QueryResult objects, which the row-mapping pool wrapper cannot
    // read (res.rows is undefined). DDL results are not needed, so execute on the pool
    // directly; errors still propagate. Never split on ';' — scripts contain $$ blocks.
    await pgPoolInstance.query(sql);
  } else {
    await client.query(sql);
  }
}

/**
 * Helper to verify that every required object (table, sequence, or routine)
 * in a migration set exists in the PostgreSQL catalog.
 */
async function verifyCompleteObjectSet(client: CommerceDbClient, objects: string[]): Promise<boolean> {
  for (const obj of objects) {
    const res = await client.query(
      `SELECT COALESCE(to_regclass($1)::text, to_regproc($1)::text) AS obj_exists;`,
      [obj]
    );
    if (!res.rows[0]?.obj_exists) {
      return false;
    }
  }
  return true;
}

/**
 * Idempotently executes pending commerce and learning schema migrations
 * with full object set validation and version tracking in commerce.schema_migrations.
 *
 * CONCURRENCY NOTICE:
 * - Within a single Node.js process: `schemaInitPromise` serializes all concurrent calls.
 * - Across multiple OS processes (e.g. Passenger scaling workers) on external PostgreSQL:
 *   the whole initialisation sequence (bootstrap, reading migration records, executing
 *   missing migrations, object verification, recording) runs on ONE dedicated pool
 *   connection holding a SESSION-level advisory lock, so only one process migrates at a
 *   time; the others wait, then find the migrations recorded and skip them. A session lock
 *   (not a transaction lock) is used so each migration script keeps its own implicit
 *   all-or-nothing transaction. The lock is always released in `finally`; if unlocking
 *   fails the connection is discarded, which also ends the session and frees the lock.
 * - For PGlite, multi-process access is unsupported by design (no lock is taken).
 */
// Two-int4 advisory-lock key: namespace '10QC' (0x31305143) + id 1 = commerce schema migrations.
// Two-key and single-bigint advisory locks occupy distinct key spaces in PostgreSQL, so this
// cannot collide with single-key locks used elsewhere (e.g. payment-ID settlement locks).
const COMMERCE_MIGRATION_LOCK_NAMESPACE = 0x31305143;
const COMMERCE_MIGRATION_LOCK_ID = 1;

export async function ensureCommerceSchema(baseClient: CommerceDbClient): Promise<void> {
  if (schemaInitialized) return;
  if (schemaInitPromise) return schemaInitPromise;

  schemaInitPromise = (async () => {
    let client: CommerceDbClient = baseClient;
    let lockConnection: any = null;
    let lockHeld = false;
    try {
      // 0. Cross-process serialisation (external PostgreSQL only).
      if (pgPoolInstance && !pgliteInstance) {
        lockConnection = await pgPoolInstance.connect();
        await lockConnection.query('SELECT pg_advisory_lock($1, $2);', [
          COMMERCE_MIGRATION_LOCK_NAMESPACE,
          COMMERCE_MIGRATION_LOCK_ID,
        ]);
        lockHeld = true;
        const conn = lockConnection;
        // Every migration query below runs on the locked session (single statements only).
        client = {
          async query(sql: string, params?: any[]) {
            const res = await conn.query(sql, params);
            return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
          },
          async transaction() {
            throw new Error('Transactions are not supported on the migration lock connection.');
          },
        };
      }

      // 1. Ensure commerce schema and migrations tracking table exist
      await executeSqlScript(
        client,
        `
        CREATE SCHEMA IF NOT EXISTS commerce;
        CREATE TABLE IF NOT EXISTS commerce.schema_migrations (
            version VARCHAR(128) PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        `,
        lockConnection
      );

      // 2. Fetch already applied versions
      const appliedResult = await client.query<{ version: string }>(
        `SELECT version FROM commerce.schema_migrations;`
      );
      const appliedSet = new Set(appliedResult.rows.map((r) => r.version));

      // 3. Sequential ordered migrations with exhaustive required object manifests
      const migrations: Array<{
        version: string;
        relPath: string;
        requiredObjects: string[];
      }> = [
        {
          version: '01_init_commerce_schema',
          relPath: path.join('commerce', '01_init_commerce_schema.sql'),
          requiredObjects: [
            'commerce.orders',
            'commerce.payment_attempts',
            'commerce.payments',
            'commerce.enrollments',
            'commerce.payment_anomalies',
            'commerce.enrollment_payment_orders',
          ],
        },
        {
          version: '02_settlement_procedure',
          relPath: path.join('commerce', '02_settlement_procedure.sql'),
          requiredObjects: [
            'commerce.settle_payment_authoritative',
          ],
        },
        {
          version: '03_orders_coupons_settlement_schema',
          relPath: path.join('commerce', '03_orders_coupons_settlement_schema.sql'),
          requiredObjects: [
            'commerce.order_items',
            'commerce.coupons',
            'commerce.coupon_redemptions',
            'commerce.refunds',
            'commerce.payment_events',
            'commerce.gateway_settlements',
          ],
        },
        {
          version: '04_invoices_schema',
          relPath: path.join('commerce', '04_invoices_schema.sql'),
          requiredObjects: [
            'commerce.invoice_number_seq',
            'commerce.invoices',
          ],
        },
        {
          version: '05_init_learning_schema',
          relPath: path.join('learning', '01_init_learning_schema.sql'),
          requiredObjects: [
            'learning.student_topic_progress',
            'learning.student_content_progress',
            'learning.student_learning_events',
            'learning.student_course_activity',
          ],
        },
        {
          version: '06_doubts_and_notes_schema',
          relPath: path.join('learning', '02_doubts_and_notes_schema.sql'),
          requiredObjects: [
            'learning.student_doubts',
            'learning.doubt_replies',
            'learning.doubt_assignments',
            'learning.student_notes',
          ],
        },
        {
          version: '07_enrolment_corrections',
          relPath: path.join('commerce', '05_enrolment_corrections.sql'),
          requiredObjects: [
            'commerce.enrollment_corrections',
            'commerce.student_access_notices',
            'commerce.forbid_enrollment_correction_change',
            'commerce.guard_access_notice_update',
          ],
        },
        {
          // Owner-approved entitlement lifecycle (Rule 1 new entitlement after revocation,
          // chargeback won/lost corrections). Replaces settlement step 7.
          version: '08_entitlement_lifecycle',
          relPath: path.join('commerce', '06_entitlement_lifecycle.sql'),
          requiredObjects: [
            'commerce.uq_enrollment_user_course_current',
            'commerce.idx_enrollments_user_course',
          ],
        },
        {
          // Owner-approved order lifecycle (R4 one pending order + 30-minute expiry, late
          // payments recorded as RECEIVED_LATE with reconciliation cases, A3 cancelled orders).
          version: '09_order_lifecycle',
          relPath: path.join('commerce', '07_order_lifecycle.sql'),
          requiredObjects: [
            'commerce.uq_orders_one_pending_per_student_course',
            'commerce.payment_reconciliation_cases',
            'commerce.pending_order_ttl',
            'commerce.expire_pending_orders',
          ],
        },
        {
          // Phase 4.3, owner direction D-13 option A: permanent student UUID (users.publicId)
          // next to every integer student reference. Additive, nullable, no backfill; enrolments,
          // invoices and coupon redemptions inherit the order's value through a BEFORE INSERT
          // trigger (covers the stored settlement procedures).
          version: '10_student_uuid',
          relPath: path.join('commerce', '08_student_uuid.sql'),
          requiredObjects: [
            'commerce.idx_orders_student_uuid',
            'commerce.idx_enrollments_student_uuid',
            'learning.idx_doubts_student_uuid',
            'commerce.inherit_student_uuid_from_order',
          ],
        },
        {
          // Owner-approved 2026-12-12: Super Admin Test Enrollment (OWNER_TEST source, no order,
          // payment or invoice). Constraint supersets plus a read-only marker view.
          version: '11_owner_test_enrollment',
          relPath: path.join('commerce', '09_owner_test_enrollment.sql'),
          requiredObjects: [
            'commerce.owner_test_enrollments',
          ],
        },
        {
          // Academic libraries upgrade: topic progress unique per (user, course, chapter, topic) so a
          // topic reused in several courses keeps independent progress. Additive: no row changes.
          version: '12_topic_progress_context',
          relPath: path.join('learning', '03_topic_progress_context.sql'),
          requiredObjects: [
            'learning.uq_student_topic_context',
          ],
        },
      ];

      for (const mig of migrations) {
        if (appliedSet.has(mig.version)) {
          // Verify that all required objects actually exist even if recorded
          const allExist = await verifyCompleteObjectSet(client, mig.requiredObjects);
          if (allExist) {
            continue;
          }
          console.warn(`[CommerceDb] Migration ${mig.version} was recorded but objects are missing. Re-applying.`);
        } else {
          // If not recorded in schema_migrations, check if all objects exist from prior legacy setup
          const allExist = await verifyCompleteObjectSet(client, mig.requiredObjects);
          if (allExist) {
            await client.query(
              `INSERT INTO commerce.schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING;`,
              [mig.version]
            );
            appliedSet.add(mig.version);
            continue;
          }
        }

        const filePath = findMigrationFile(mig.relPath);
        if (filePath && fs.existsSync(filePath)) {
          const sql = fs.readFileSync(filePath, 'utf8');
          await executeSqlScript(client, sql, lockConnection);

          // Verify all required objects exist after running the migration
          const verified = await verifyCompleteObjectSet(client, mig.requiredObjects);
          if (!verified) {
            throw new Error(`[CommerceDb] Migration ${mig.version} executed but failed complete object set verification.`);
          }

          await client.query(
            `INSERT INTO commerce.schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING;`,
            [mig.version]
          );
          appliedSet.add(mig.version);
        } else {
          console.warn(`[CommerceDb] Migration file not found: ${mig.relPath}`);
        }
      }

      schemaInitialized = true;
    } catch (err: any) {
      console.error('[CommerceDb] Schema initialization warning/error:', err.message);
      schemaInitPromise = null;
      throw err;
    } finally {
      if (lockConnection) {
        let releaseError: any = undefined;
        if (lockHeld) {
          try {
            await lockConnection.query('SELECT pg_advisory_unlock($1, $2);', [
              COMMERCE_MIGRATION_LOCK_NAMESPACE,
              COMMERCE_MIGRATION_LOCK_ID,
            ]);
          } catch (unlockErr: any) {
            // Discard the connection: ending the session releases the advisory lock.
            releaseError = unlockErr instanceof Error ? unlockErr : new Error(String(unlockErr));
            console.error('[CommerceDb] Failed to release migration advisory lock; discarding connection:', releaseError.message);
          }
        }
        lockConnection.release(releaseError);
      }
    }
  })();

  return schemaInitPromise;
}

export async function getCommerceDb(): Promise<CommerceDbClient> {
  // Fail closed: throws in production unless PostgreSQL (or an explicit PGlite opt-in) is configured.
  const selection = selectPostgresEngine('CommerceDb');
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
    const poolClient: CommerceDbClient = {
      async query(sql: string, params?: any[]) {
        const res = await pgPoolInstance.query(sql, params);
        return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
      },
      async transaction<T>(fn: (client: CommerceDbClient) => Promise<T>): Promise<T> {
        const client = await pgPoolInstance.connect();
        try {
          await client.query('BEGIN');
          const txClient: CommerceDbClient = {
            async query(sql: string, params?: any[]) {
              const res = await client.query(sql, params);
              return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
            },
            async transaction() {
              throw new Error('Nested transactions not supported.');
            },
          };
          const result = await fn(txClient);
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
      },
    };
    await ensureCommerceSchema(poolClient);
    return poolClient;
  }

  // 2. Otherwise, use isolated local PostgreSQL 16 engine via PGlite
  if (!pgliteInstance) {
    const { PGlite } = await import('@electric-sql/pglite');
    // Re-check after the await: concurrent first calls must never open more than one
    // PGlite engine on the same data directory.
    if (!pgliteInstance) {
    const isIsolatedMode = process.env.TEST_DATABASE_MODE === 'isolated';
    let dataDir: string;

    if (isIsolatedMode) {
      const testPgliteDir = process.env.TEST_PGLITE_DIR;
      if (!testPgliteDir) {
        throw new Error('[FAIL-CLOSED DB GUARD] TEST_DATABASE_MODE=isolated requires TEST_PGLITE_DIR to be specified.');
      }
      assertSafeDatabaseTarget(testPgliteDir, 'pglite');
      dataDir = path.resolve(testPgliteDir);
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
    } else {
      // Phase 3.1B: never fall back to the quarantined frontend/ commerce directory (lib/db-quarantine.ts).
      assertCommerceDirNotQuarantined();
      // Phase 3.1D: production PGlite requires DATA_STORE_DIR outside build output (throws otherwise).
      const baseDir = mutableStoreRoot('commerce (PGlite)') ?? process.cwd();
      dataDir = path.join(baseDir, 'database', 'pg_commerce_dev');
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
    }

    pgliteInstance = new PGlite(dataDir);
    }
    await pgliteInstance.waitReady;
  }

  const db = pgliteInstance;

  const pgliteClient: CommerceDbClient = {
    async query(sql: string, params?: any[]) {
      const res = await db.query(sql, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    },
    async transaction<T>(fn: (client: CommerceDbClient) => Promise<T>): Promise<T> {
      return await db.transaction(async (tx: any) => {
        const txClient: CommerceDbClient = {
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
  await ensureCommerceSchema(pgliteClient);
  return pgliteClient;
}

export async function closeCommerceDb(): Promise<void> {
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
