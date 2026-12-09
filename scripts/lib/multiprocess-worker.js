#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13: MULTI-PROCESS WORKER SUBPROCESS RUNNER
 * ==============================================================================
 * Independent child process runner for PostgreSQL multi-process concurrency testing.
 */

const { Pool } = require('pg');
const crypto = require('crypto');

const DB_URL = process.env.TEST_DATABASE_URL || 'postgresql://test_worker:test_worker_password_local_only@127.0.0.1:55432/feature13_concurrency_test';

const pool = new Pool({
  connectionString: DB_URL,
  connectionTimeoutMillis: 5000,
});

async function main() {
  const args = process.argv.slice(2);
  const action = args[0];
  const payloadStr = args[1] || '{}';
  let payload = {};

  try {
    payload = JSON.parse(payloadStr);
  } catch (e) {
    console.error(JSON.stringify({ success: false, error: 'Failed to parse JSON payload: ' + e.message }));
    process.exit(1);
  }

  const workerId = payload.workerId || `worker-${crypto.randomUUID()}`;

  try {
    if (action === 'claim') {
      const batchSize = payload.batchSize || 1;
      const leaseSeconds = payload.leaseSeconds || 60;
      const token = payload.claimToken || crypto.randomUUID();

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
          claim_expires_at = clock_timestamp() + ($4 || ' seconds')::interval,
          publish_retry_count = b.publish_retry_count + 1,
          updated_at = NOW()
        FROM candidates c
        WHERE b.id = c.id
        RETURNING b.id, b.claim_token, b.claiming_worker_id, b.claim_expires_at, b.publish_retry_count;
      `;

      const res = await pool.query(claimSql, [batchSize, token, workerId, leaseSeconds]);
      console.log(JSON.stringify({
        success: true,
        action: 'claim',
        workerId,
        claimedCount: res.rows.length,
        claims: res.rows
      }));
      process.exit(0);

    } else if (action === 'publish') {
      const { blogId, claimToken } = payload;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Step 2: Lock row
        const lockRes = await client.query('SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;', [blogId]);
        if (lockRes.rows.length === 0) {
          throw new Error(`Article ${blogId} not found under lock`);
        }
        const article = lockRes.rows[0];

        // Step 3: Fetch post-lock clock
        const clockRes = await client.query('SELECT clock_timestamp() AS clock;');
        const postLockClock = new Date(clockRes.rows[0].clock);

        // Step 4: Strict validations
        if (article.status !== 'Publishing') {
          throw new Error(`Validation failed: Status is ${article.status}, expected Publishing`);
        }
        if (article.claim_token !== claimToken) {
          throw new Error(`Validation failed: Claim token mismatch (stale worker). Expected ${article.claim_token}, got ${claimToken}`);
        }
        if (article.claiming_worker_id !== workerId) {
          throw new Error(`Validation failed: Worker mismatch. Owned by ${article.claiming_worker_id}, attempted by ${workerId}`);
        }
        if (postLockClock > new Date(article.claim_expires_at)) {
          throw new Error(`Validation failed: Lease expired at ${article.claim_expires_at}, DB clock is ${postLockClock.toISOString()}`);
        }

        // Step 5: Update to Published
        const updateRes = await client.query(`
          UPDATE content.blogs
          SET status = 'Published',
              published_at = $1,
              claim_token = NULL,
              claiming_worker_id = NULL,
              claim_expires_at = NULL,
              updated_at = $1
          WHERE id = $2 AND status = 'Publishing' AND claim_token = $3 AND claiming_worker_id = $4
          RETURNING id;
        `, [postLockClock.toISOString(), blogId, claimToken, workerId]);

        if (updateRes.rows.length === 0) {
          throw new Error(`Defense-in-depth update failed: 0 rows modified`);
        }

        // Step 6: Insert audit log
        const contentSha = crypto.createHash('sha256').update(article.content || '').digest('hex');
        const snapshot = {
          id: article.id,
          slug: article.slug,
          title: article.title,
          status: 'Published',
          publishedAt: postLockClock.toISOString(),
          workerId
        };

        const auditRes = await client.query(`
          INSERT INTO content.publication_audit_logs (
            blog_id, claim_token, worker_id, event_type, scheduled_publish_at,
            actual_published_at, article_snapshot, content_sha256
          ) VALUES ($1, $2, $3, 'PUBLISHED', $4, $5, $6, $7)
          ON CONFLICT (blog_id, claim_token) DO NOTHING
          RETURNING id;
        `, [blogId, claimToken, workerId, article.scheduled_publish_at, postLockClock.toISOString(), JSON.stringify(snapshot), contentSha]);

        if (!auditRes.rows || auditRes.rows.length !== 1) {
          throw new Error(`Atomicity violation: audit log insert returned ${auditRes.rows ? auditRes.rows.length : 0} rows`);
        }

        // Step 7: Insert outbox revalidation event
        await client.query(`
          INSERT INTO content.revalidation_events (
            blog_id, event_type, slug, target_paths, status
          ) VALUES ($1, 'REVALIDATE_BLOG', $2, $3, 'PENDING');
        `, [blogId, article.slug, ['/blog', `/blog/${article.slug}`]]);

        await client.query('COMMIT');
        console.log(JSON.stringify({
          success: true,
          action: 'publish',
          workerId,
          blogId,
          publishedAt: postLockClock.toISOString()
        }));
        process.exit(0);
      } catch (txErr) {
        await client.query('ROLLBACK');
        console.log(JSON.stringify({
          success: false,
          action: 'publish',
          workerId,
          blogId,
          error: txErr.message
        }));
        process.exit(3);
      } finally {
        client.release();
      }

    } else if (action === 'claim_and_publish') {
      // Complete end-to-end cycle: claim 1, then publish it
      const leaseSeconds = payload.leaseSeconds || 60;
      const token = payload.claimToken || crypto.randomUUID();

      const claimSql = `
        WITH candidates AS (
          SELECT id FROM content.blogs
          WHERE (
            (status = 'Scheduled' AND scheduled_publish_at <= clock_timestamp())
            OR
            (status = 'Publishing' AND claim_expires_at < clock_timestamp() AND publish_retry_count < 5)
          )
          ORDER BY scheduled_publish_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE content.blogs b
        SET
          status = 'Publishing',
          claim_token = $1,
          claiming_worker_id = $2,
          claim_expires_at = clock_timestamp() + ($3 || ' seconds')::interval,
          publish_retry_count = b.publish_retry_count + 1,
          updated_at = NOW()
        FROM candidates c
        WHERE b.id = c.id
        RETURNING b.id, b.claim_token, b.claiming_worker_id, b.claim_expires_at;
      `;

      const claimRes = await pool.query(claimSql, [token, workerId, leaseSeconds]);
      if (claimRes.rows.length === 0) {
        console.log(JSON.stringify({ success: true, action: 'claim_and_publish', workerId, claimedCount: 0 }));
        process.exit(0);
      }

      const claim = claimRes.rows[0];
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const lockRes = await client.query('SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;', [claim.id]);
        const article = lockRes.rows[0];
        const clockRes = await client.query('SELECT clock_timestamp() AS clock;');
        const postLockClock = new Date(clockRes.rows[0].clock);

        if (article.status !== 'Publishing' || article.claim_token !== claim.claim_token || article.claiming_worker_id !== workerId) {
          throw new Error('Lock validation failed');
        }

        await client.query(`
          UPDATE content.blogs
          SET status = 'Published', published_at = $1, claim_token = NULL, claiming_worker_id = NULL, claim_expires_at = NULL, updated_at = $1
          WHERE id = $2 AND status = 'Publishing' AND claim_token = $3 AND claiming_worker_id = $4;
        `, [postLockClock.toISOString(), claim.id, claim.claim_token, workerId]);

        const contentSha = crypto.createHash('sha256').update(article.content || '').digest('hex');
        const auditRes = await client.query(`
          INSERT INTO content.publication_audit_logs (
            blog_id, claim_token, worker_id, event_type, scheduled_publish_at,
            actual_published_at, article_snapshot, content_sha256
          ) VALUES ($1, $2, $3, 'PUBLISHED', $4, $5, $6, $7)
          ON CONFLICT (blog_id, claim_token) DO NOTHING
          RETURNING id;
        `, [claim.id, claim.claim_token, workerId, article.scheduled_publish_at, postLockClock.toISOString(), JSON.stringify({ id: claim.id }), contentSha]);

        if (!auditRes.rows || auditRes.rows.length !== 1) {
          throw new Error('Audit record insertion atomicity violation');
        }

        await client.query(`
          INSERT INTO content.revalidation_events (
            blog_id, event_type, slug, target_paths, status
          ) VALUES ($1, 'REVALIDATE_BLOG', $2, $3, 'PENDING');
        `, [claim.id, article.slug, ['/blog']]);

        await client.query('COMMIT');
        console.log(JSON.stringify({
          success: true,
          action: 'claim_and_publish',
          workerId,
          blogId: claim.id,
          claimedCount: 1,
          published: true
        }));
        process.exit(0);
      } catch (e) {
        await client.query('ROLLBACK');
        console.log(JSON.stringify({ success: false, action: 'claim_and_publish', workerId, blogId: claim.id, error: e.message }));
        process.exit(4);
      } finally {
        client.release();
      }

    } else if (action === 'publish_with_failure') {
      const { blogId, claimToken, failureType } = payload;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const lockRes = await client.query('SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;', [blogId]);
        const article = lockRes.rows[0];
        const clockRes = await client.query('SELECT clock_timestamp() AS clock;');
        const postLockClock = new Date(clockRes.rows[0].clock);

        await client.query(`
          UPDATE content.blogs
          SET status = 'Published', published_at = $1, claim_token = NULL, claiming_worker_id = NULL, claim_expires_at = NULL, updated_at = $1
          WHERE id = $2 AND status = 'Publishing' AND claim_token = $3 AND claiming_worker_id = $4;
        `, [postLockClock.toISOString(), blogId, claimToken, workerId]);

        if (failureType === 'audit_conflict') {
          // Attempt insert where conflicting record exists, resulting in 0 rows returning
          const auditRes = await client.query(`
            INSERT INTO content.publication_audit_logs (
              blog_id, claim_token, worker_id, event_type, actual_published_at, article_snapshot, content_sha256
            ) VALUES ($1, $2, $3, 'PUBLISHED', $4, $5, $6)
            ON CONFLICT (blog_id, claim_token) DO NOTHING
            RETURNING id;
          `, [blogId, claimToken, workerId, postLockClock.toISOString(), JSON.stringify({ id: blogId }), 'fake-sha']);

          if (!auditRes.rows || auditRes.rows.length !== 1) {
            throw new Error(`Injected atomicity failure: audit record conflict affected 0 rows`);
          }
        } else if (failureType === 'sql_syntax_error') {
          await client.query('SELECT * FROM intentional_nonexistent_table_for_rollback_test;');
        }

        await client.query('COMMIT');
        console.log(JSON.stringify({ success: true, action: 'publish_with_failure', workerId, blogId }));
        process.exit(0);
      } catch (err) {
        await client.query('ROLLBACK');
        console.log(JSON.stringify({
          success: false,
          action: 'publish_with_failure',
          workerId,
          blogId,
          error: err.message,
          rolledBack: true
        }));
        process.exit(5);
      } finally {
        client.release();
      }

    } else if (action === 'claim_and_hold') {
      // Claims an article and holds connection / keeps process alive until parent kills it
      const leaseSeconds = payload.leaseSeconds || 2;
      const token = payload.claimToken || crypto.randomUUID();

      const claimSql = `
        WITH candidates AS (
          SELECT id FROM content.blogs
          WHERE (
            (status = 'Scheduled' AND scheduled_publish_at <= clock_timestamp())
            OR
            (status = 'Publishing' AND claim_expires_at < clock_timestamp() AND publish_retry_count < 5)
          )
          ORDER BY scheduled_publish_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE content.blogs b
        SET
          status = 'Publishing',
          claim_token = $1,
          claiming_worker_id = $2,
          claim_expires_at = clock_timestamp() + ($3 || ' seconds')::interval,
          publish_retry_count = b.publish_retry_count + 1,
          updated_at = NOW()
        FROM candidates c
        WHERE b.id = c.id
        RETURNING b.id, b.claim_token, b.claiming_worker_id, b.claim_expires_at;
      `;

      const res = await pool.query(claimSql, [token, workerId, leaseSeconds]);
      // Print claim acquired so parent knows to kill this process
      console.log(JSON.stringify({
        success: true,
        action: 'claim_and_hold',
        workerId,
        claimedCount: res.rows.length,
        claims: res.rows
      }));

      // Stay alive indefinitely or until killed
      const waitMs = payload.waitMs || 60000;
      await new Promise(r => setTimeout(r, waitMs));
      process.exit(0);

    } else {
      console.error(JSON.stringify({ success: false, error: 'Unknown action: ' + action }));
      process.exit(1);
    }
  } catch (err) {
    console.error(JSON.stringify({ success: false, error: err.message }));
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
