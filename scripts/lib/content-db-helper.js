// ==============================================================================
// 10Q CHALLENGE LMS — SCRIPTS CONTENT DB & SCHEDULER DRIVER (NODE COMMONJS)
// ==============================================================================

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

let pgliteInstance = null;
let pgPoolInstance = null;
let schemaInitialized = false;

async function getContentDb() {
  const databaseUrl = process.env.DATABASE_URL;

  if (databaseUrl && databaseUrl.startsWith('postgres')) {
    if (!pgPoolInstance) {
      const { Pool } = require('pg');
      const isLocalhost = databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1');
      let sslConfig = false;
      if (!isLocalhost) {
        const caCert = process.env.DATABASE_SSL_CA || (process.env.PGSSLROOTCERT && fs.existsSync(process.env.PGSSLROOTCERT) ? fs.readFileSync(process.env.PGSSLROOTCERT, 'utf8') : null);
        sslConfig = {
          rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
          ...(caCert ? { ca: caCert } : {})
        };
      }
      pgPoolInstance = new Pool({
        connectionString: databaseUrl,
        ssl: sslConfig,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000,
      });
    }

    const client = {
      async query(sql, params) {
        const res = await pgPoolInstance.query(sql, params);
        return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
      },
      async transaction(fn) {
        const conn = await pgPoolInstance.connect();
        try {
          await conn.query('BEGIN');
          const txClient = {
            async query(sql, params) {
              const res = await conn.query(sql, params);
              return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
            },
            async transaction() { throw new Error('Nested transactions not supported'); }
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
      }
    };
    await ensureSchema(client);
    return client;
  }

  // Local PGlite mode
  if (!pgliteInstance) {
    const { PGlite } = require('@electric-sql/pglite');
    const baseDir = process.env.CONTENT_DATA_STORE_DIR || process.env.DATA_STORE_DIR || process.cwd();
    const dataDir = path.join(baseDir, 'database', 'pg_content_dev');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    pgliteInstance = new PGlite(dataDir);
  }

  const db = pgliteInstance;
  const client = {
    async query(sql, params) {
      const res = await db.query(sql, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    },
    async transaction(fn) {
      return await db.transaction(async (tx) => {
        const txClient = {
          async query(sql, params) {
            const res = await tx.query(sql, params);
            return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
          },
          async transaction() { throw new Error('Nested transactions not supported'); }
        };
        return await fn(txClient);
      });
    }
  };

  await ensureSchema(client);
  return client;
}

async function ensureSchema(client) {
  if (schemaInitialized) return;
  try {
    const check = await client.query(`SELECT to_regclass('content.blogs') AS tbl_exists;`);
    if (!check.rows[0]?.tbl_exists) {
      const candidatePaths = [
        path.join(process.cwd(), 'migrations', 'content', '01_blog_cms_schema.sql'),
        path.join(__dirname, '..', '..', 'migrations', 'content', '01_blog_cms_schema.sql'),
      ];
      let migrationSql = '';
      for (const p of candidatePaths) {
        if (fs.existsSync(p)) {
          migrationSql = fs.readFileSync(p, 'utf8');
          break;
        }
      }

      if (migrationSql) {
        if (pgliteInstance && typeof pgliteInstance.exec === 'function') {
          await pgliteInstance.exec(migrationSql);
        } else {
          await client.query(migrationSql);
        }
      }
    }

    const tokenCheck = await client.query(`SELECT to_regclass('content.blog_preview_tokens') AS tbl_exists;`);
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
      if (pgliteInstance && typeof pgliteInstance.exec === 'function') {
        await pgliteInstance.exec(previewTableSql);
      } else {
        await client.query(previewTableSql);
      }
    }

    schemaInitialized = true;
  } catch (err) {
    console.warn('[content-db-helper] Schema check notice:', err.message, err.stack);
  }
}

async function executeSchedulerCycle(workerId, batchSize = 10) {
  const db = await getContentDb();
  const token = crypto.randomBytes(24).toString('hex');
  const result = {
    workerId,
    timestamp: new Date().toISOString(),
    claimedCount: 0,
    publishedCount: 0,
    failedCount: 0,
    expiredLeasesRecovered: 0,
    errors: []
  };

  // 1. Poison Reaper
  await db.query(`
    UPDATE content.blogs
    SET status = 'Failed', claim_token = NULL, claiming_worker_id = NULL, claim_expires_at = NULL, updated_at = NOW()
    WHERE status = 'Publishing' AND claim_expires_at < clock_timestamp() AND publish_retry_count >= 5;
  `);

  // 2. Count expired recovered
  const expRes = await db.query(`
    SELECT COUNT(*)::int AS count FROM content.blogs
    WHERE status = 'Publishing' AND claim_expires_at < clock_timestamp() AND publish_retry_count < 5;
  `);
  result.expiredLeasesRecovered = expRes.rows[0]?.count || 0;

  // 3. Stage A Claim
  const claimSql = `
    WITH candidates AS (
      SELECT id FROM content.blogs
      WHERE (
        (status = 'Scheduled' AND scheduled_publish_at <= clock_timestamp())
        OR
        (status = 'Publishing' AND claim_expires_at < clock_timestamp() AND publish_retry_count < 5)
      )
      ORDER BY scheduled_publish_at ASC
      LIMIT $1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE content.blogs b
    SET
      status = 'Publishing',
      claim_token = $2,
      claiming_worker_id = $3,
      claim_expires_at = clock_timestamp() + INTERVAL '60 seconds',
      publish_retry_count = b.publish_retry_count + 1,
      updated_at = NOW()
    FROM candidates c
    WHERE b.id = c.id
    RETURNING b.id, b.claim_token, b.claiming_worker_id, b.claim_expires_at;
  `;

  const claimRes = await db.query(claimSql, [batchSize, token, workerId]);
  result.claimedCount = claimRes.rows.length;

  // 4. Stage B Publish for each claim
  for (const claim of claimRes.rows) {
    try {
      await db.transaction(async (tx) => {
        // Lock row
        const lockRes = await tx.query(`SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;`, [claim.id]);
        if (lockRes.rows.length === 0) throw new Error(`Article ${claim.id} not found under lock`);

        const article = lockRes.rows[0];

        // Post-lock clock
        const clockRes = await tx.query(`SELECT clock_timestamp() AS post_lock_clock;`);
        const postLockClock = new Date(clockRes.rows[0].post_lock_clock);

        if (article.status !== 'Publishing') throw new Error(`Invalid status "${article.status}"`);
        if (article.claim_token !== claim.claim_token) throw new Error(`Stale claim token`);
        if (article.claiming_worker_id !== workerId) throw new Error(`Claim worker mismatch`);
        if (postLockClock > new Date(article.claim_expires_at)) throw new Error(`Lease expired`);

        const contentSha = crypto.createHash('sha256').update(article.content || '').digest('hex');
        const seoObj = typeof article.seo === 'string' ? JSON.parse(article.seo) : (article.seo || {});
        const words = (article.content || '').split(/\s+/).filter(Boolean).length;

        const snapshot = {
          id: article.id,
          slug: article.slug,
          title: article.title,
          status: 'Published',
          scheduledPublishAt: article.scheduled_publish_at ? new Date(article.scheduled_publish_at).toISOString() : null,
          publishedAt: postLockClock.toISOString(),
          authorId: article.author_id || null,
          authorName: article.author,
          categoryId: null,
          categorySlug: article.category.toLowerCase().replace(/\s+/g, '-'),
          canonicalUrl: seoObj.canonicalUrl || `https://10qchallenge.tech/blog/${article.slug}`,
          tagsCount: Array.isArray(article.tags) ? article.tags.length : 0,
          wordCount: words,
          readTimeMinutes: Math.max(1, Math.ceil(words / 200)),
          seoTitle: seoObj.seoTitle || article.title,
          seoDescription: seoObj.metaDescription || article.excerpt,
          contentSha256: contentSha,
          fullContent: article.content,
          tags: Array.isArray(article.tags) ? article.tags : [],
          coverImage: article.cover_image || undefined,
          snapshotCreatedAt: postLockClock.toISOString()
        };

        // Update article
        await tx.query(`
          UPDATE content.blogs
          SET status = 'Published', published_at = $1, claim_token = NULL, claiming_worker_id = NULL, claim_expires_at = NULL, updated_at = $1
          WHERE id = $2 AND status = 'Publishing' AND claim_token = $3 AND claiming_worker_id = $4;
        `, [postLockClock.toISOString(), article.id, claim.claim_token, workerId]);

        // Insert audit log
        const auditRes = await tx.query(`
          INSERT INTO content.publication_audit_logs (
            blog_id, claim_token, worker_id, event_type, scheduled_publish_at,
            actual_published_at, article_snapshot, content_sha256
          ) VALUES ($1, $2, $3, 'PUBLISHED', $4, $5, $6, $7)
          ON CONFLICT (blog_id, claim_token) DO NOTHING
          RETURNING id;
        `, [article.id, claim.claim_token, workerId, article.scheduled_publish_at, postLockClock.toISOString(), JSON.stringify(snapshot), contentSha]);

        // Strict Atomicity Enforcement: Audit insertion must affect exactly one row
        if (!auditRes.rows || auditRes.rows.length !== 1) {
          throw new Error(
            `Publication atomicity violation: audit record for article ${article.id} was not inserted (affected rows: ${auditRes.rowCount ?? 0}). Rolling back transaction.`
          );
        }

        // Insert outbox event
        const targetPaths = ['/blog', `/blog/${article.slug}`, `/blog-detail/${article.slug}`];
        await tx.query(`
          INSERT INTO content.revalidation_events (blog_id, event_type, slug, target_paths, status)
          VALUES ($1, 'REVALIDATE_BLOG', $2, $3, 'PENDING');
        `, [article.id, article.slug, targetPaths]);
      });
      result.publishedCount++;
    } catch (err) {
      result.failedCount++;
      result.errors.push(`Article ${claim.id}: ${err.message}`);
    }
  }

  return result;
}

async function processOutbox(workerId, batchSize = 10) {
  const db = await getContentDb();
  const token = crypto.randomBytes(24).toString('hex');
  const claimSql = `
    WITH candidates AS (
      SELECT id FROM content.revalidation_events
      WHERE (
        status = 'PENDING'
        OR (status = 'RETRYABLE_FAILED' AND (claim_expires_at IS NULL OR claim_expires_at < clock_timestamp()))
        OR (status = 'CLAIMED' AND claim_expires_at < clock_timestamp())
      ) AND retry_count < max_retries
      ORDER BY created_at ASC
      LIMIT $1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE content.revalidation_events r
    SET status = 'CLAIMED', claim_token = $2, claiming_worker_id = $3, claim_expires_at = clock_timestamp() + INTERVAL '30 seconds'
    FROM candidates c
    WHERE r.id = c.id
    RETURNING r.*;
  `;
  const res = await db.query(claimSql, [batchSize, token, workerId]);
  let delivered = 0;
  let failed = 0;

  for (const event of res.rows) {
    try {
      // Simulate or execute local revalidation
      await db.query(`
        UPDATE content.revalidation_events
        SET status = 'DELIVERED', claim_token = NULL, claiming_worker_id = NULL, claim_expires_at = NULL, processed_at = NOW()
        WHERE id = $1;
      `, [event.id]);
      delivered++;
    } catch (err) {
      failed++;
      await db.query(`
        UPDATE content.revalidation_events
        SET retry_count = retry_count + 1,
            status = CASE WHEN retry_count + 1 >= max_retries THEN 'DEAD_LETTER' ELSE 'RETRYABLE_FAILED' END,
            last_error = $1
        WHERE id = $2;
      `, [err.message, event.id]);
    }
  }

  return { processed: res.rows.length, delivered, failed };
}

function generateWorkerIdentity(prefix = 'worker') {
  return `${prefix}-${crypto.randomUUID()}`;
}

async function close() {
  schemaInitialized = false;
  if (pgliteInstance) {
    await pgliteInstance.close();
    pgliteInstance = null;
  }
  if (pgPoolInstance) {
    await pgPoolInstance.end();
    pgPoolInstance = null;
  }
}

function serializeJsonLd(data) {
  if (data === null || data === undefined) return '{}';
  const jsonString = JSON.stringify(data);
  return jsonString
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function hashPreviewToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return '';
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

function generateSecurePreviewToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

async function createPersistentPreviewToken(blogId, createdBy = 'Administrator', expiresInHours = 2) {
  if (!blogId || typeof blogId !== 'number' || blogId <= 0) {
    throw new Error('Valid positive blogId is required for preview token generation.');
  }
  const rawToken = generateSecurePreviewToken(32);
  const tokenHash = hashPreviewToken(rawToken);
  const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);
  const db = await getContentDb();
  await db.query(`
    INSERT INTO content.blog_preview_tokens (blog_id, token_hash, created_by, expires_at, created_at)
    VALUES ($1, $2, $3, $4, NOW());
  `, [blogId, tokenHash, createdBy, expiresAt.toISOString()]);
  return { token: rawToken, tokenHash, expiresAt: expiresAt.toISOString() };
}

async function verifyPersistentPreviewToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return { valid: false, error: 'Empty token' };
  try {
    const tokenHash = hashPreviewToken(rawToken);
    const db = await getContentDb();
    const res = await db.query(`
      SELECT id, blog_id, expires_at, revoked_at
      FROM content.blog_preview_tokens
      WHERE token_hash = $1
      LIMIT 1;
    `, [tokenHash]);
    if (res.rows.length === 0) return { valid: false, error: 'Not found' };
    const row = res.rows[0];
    if (row.revoked_at !== null && row.revoked_at !== undefined) return { valid: false, error: 'Revoked' };
    if (Date.now() > new Date(row.expires_at).getTime()) return { valid: false, error: 'Expired' };
    await db.query(`UPDATE content.blog_preview_tokens SET last_used_at = NOW() WHERE id = $1;`, [row.id]).catch(() => {});
    return { valid: true, blogId: row.blog_id };
  } catch (e) {
    return { valid: false, error: e.message };
  }
}

async function revokePersistentPreviewToken(rawToken) {
  if (!rawToken) return false;
  const tokenHash = hashPreviewToken(rawToken);
  const db = await getContentDb();
  const res = await db.query(`
    UPDATE content.blog_preview_tokens
    SET revoked_at = NOW()
    WHERE token_hash = $1 AND revoked_at IS NULL
    RETURNING id;
  `, [tokenHash]);
  return res.rows.length > 0;
}

async function revokeAllPersistentTokensForBlog(blogId) {
  const db = await getContentDb();
  const res = await db.query(`
    UPDATE content.blog_preview_tokens
    SET revoked_at = NOW()
    WHERE blog_id = $1 AND revoked_at IS NULL
    RETURNING id;
  `, [blogId]);
  return res.rowCount ?? res.rows.length;
}

module.exports = {
  getContentDb,
  executeSchedulerCycle,
  processOutbox,
  generateWorkerIdentity,
  serializeJsonLd,
  hashPreviewToken,
  generateSecurePreviewToken,
  createPersistentPreviewToken,
  verifyPersistentPreviewToken,
  revokePersistentPreviewToken,
  revokeAllPersistentTokensForBlog,
  close
};
