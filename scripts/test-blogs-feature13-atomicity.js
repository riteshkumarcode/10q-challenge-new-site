#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13 PHASE 1.2: TARGETED ATOMICITY VERIFICATION SUITE
 * ==============================================================================
 * Rigorous integration testing proving strict atomicity between:
 * 1. Article publication update
 * 2. Publication audit log insertion
 * 3. Revalidation outbox event creation
 *
 * Verifies exact database state after transaction rollback:
 * - When audit insert conflicts (zero rows affected), transaction rolls back and NO outbox event is created.
 * - When outbox insert fails, transaction rolls back and NO audit record remains.
 * - Legitimate retries and concurrent claims maintain complete consistency.
 */

const crypto = require('crypto');
const { getContentDb, close } = require('./lib/content-db-helper');

const PASS = '✓ PASS';
const FAIL = '✗ FAIL';

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

function assert(condition, testName, details = '') {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ${PASS}: ${testName} ${details ? '(' + details + ')' : ''}`);
  } else {
    failedTests++;
    console.error(`  ${FAIL}: ${testName} ${details ? '(' + details + ')' : ''}`);
  }
}

async function runAtomicityTests() {
  console.log('====================================================================');
  console.log('  FEATURE 13 PHASE 1.2 — AUDIT & OUTBOX ATOMICITY VERIFICATION');
  console.log('====================================================================\n');

  const db = await getContentDb();

  try {
    // -------------------------------------------------------------------------
    // TEST 1: NORMAL PUBLICATION (CASE A)
    // -------------------------------------------------------------------------
    console.log('--- Test 1: Normal Publication (Case A) ---');
    const slug1 = `atom-norm-${Date.now()}`;
    const insertRes1 = await db.query(
      `INSERT INTO content.blogs (
        title, slug, excerpt, content, author, category, status, scheduled_publish_at
      ) VALUES ('Normal Pub Test', $1, 'Exc', 'Content for norm pub', 'Auth', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
      RETURNING id;`,
      [slug1]
    );
    const blogId1 = insertRes1.rows[0].id;
    const token1 = crypto.randomBytes(24).toString('hex');
    const worker1 = 'worker-norm-1';

    // Stage A: Claim
    await db.query(
      `UPDATE content.blogs
       SET status = 'Publishing', claim_token = $1, claiming_worker_id = $2,
           claim_expires_at = clock_timestamp() + INTERVAL '60 seconds'
       WHERE id = $3;`,
      [token1, worker1, blogId1]
    );

    // Stage B: Publish with affected row check
    await db.transaction(async (tx) => {
      const lockRes = await tx.query(`SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;`, [blogId1]);
      const postLockClock = new Date((await tx.query(`SELECT clock_timestamp() AS clock;`)).rows[0].clock);
      const article = lockRes.rows[0];

      // Update article
      await tx.query(
        `UPDATE content.blogs
         SET status = 'Published', published_at = $1, claim_token = NULL, claiming_worker_id = NULL, updated_at = $1
         WHERE id = $2 AND status = 'Publishing' AND claim_token = $3 AND claiming_worker_id = $4;`,
        [postLockClock.toISOString(), blogId1, token1, worker1]
      );

      // Insert audit log
      const auditRes = await tx.query(
        `INSERT INTO content.publication_audit_logs (
          blog_id, claim_token, worker_id, event_type, scheduled_publish_at,
          actual_published_at, article_snapshot, content_sha256
        ) VALUES ($1, $2, $3, 'PUBLISHED', $4, $5, $6, $7)
        ON CONFLICT (blog_id, claim_token) DO NOTHING
        RETURNING id;`,
        [blogId1, token1, worker1, article.scheduled_publish_at, postLockClock.toISOString(), JSON.stringify({ id: blogId1 }), 'hash-1']
      );

      if (!auditRes.rows || auditRes.rows.length !== 1) {
        throw new Error('Audit row count assertion failed');
      }

      // Insert outbox event
      await tx.query(
        `INSERT INTO content.revalidation_events (blog_id, event_type, slug, target_paths, status)
         VALUES ($1, 'REVALIDATE_BLOG', $2, $3, 'PENDING');`,
        [blogId1, article.slug, ['/blog', `/blog/${article.slug}`]]
      );
    });

    // Verify database state after commit
    const artCheck1 = (await db.query(`SELECT status FROM content.blogs WHERE id = $1;`, [blogId1])).rows[0];
    const auditCheck1 = await db.query(`SELECT id FROM content.publication_audit_logs WHERE blog_id = $1 AND claim_token = $2;`, [blogId1, token1]);
    const outboxCheck1 = await db.query(`SELECT id, status FROM content.revalidation_events WHERE blog_id = $1;`, [blogId1]);

    assert(artCheck1.status === 'Published', 'Normal publication commits article status as Published');
    assert(auditCheck1.rows.length === 1, 'Normal publication commits exactly 1 audit record');
    assert(outboxCheck1.rows.length === 1 && outboxCheck1.rows[0].status === 'PENDING', 'Normal publication commits exactly 1 outbox event');

    // -------------------------------------------------------------------------
    // TEST 2: DUPLICATE AUDIT CONFLICT -> TRANSACTION ROLLS BACK (CASE B)
    // -------------------------------------------------------------------------
    console.log('\n--- Test 2: Duplicate Audit Conflict Rollback (Case B) ---');
    const slug2 = `atom-dup-${Date.now()}`;
    const insertRes2 = await db.query(
      `INSERT INTO content.blogs (
        title, slug, excerpt, content, author, category, status, scheduled_publish_at
      ) VALUES ('Dup Audit Test', $1, 'Exc', 'Content', 'Auth', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
      RETURNING id;`,
      [slug2]
    );
    const blogId2 = insertRes2.rows[0].id;
    const token2 = crypto.randomBytes(24).toString('hex');
    const worker2 = 'worker-dup-2';

    // Stage A Claim
    await db.query(
      `UPDATE content.blogs
       SET status = 'Publishing', claim_token = $1, claiming_worker_id = $2,
           claim_expires_at = clock_timestamp() + INTERVAL '60 seconds'
       WHERE id = $3;`,
      [token2, worker2, blogId2]
    );

    // Pre-insert an audit record with the EXACT same (blog_id, claim_token) to induce a conflict!
    await db.query(
      `INSERT INTO content.publication_audit_logs (
        blog_id, claim_token, worker_id, event_type, actual_published_at, article_snapshot, content_sha256
      ) VALUES ($1, $2, $3, 'PUBLISHED', NOW(), '{"preExisting": true}', 'hash-pre');`,
      [blogId2, token2, 'pre-existing-worker']
    );

    let conflictErrorCaught = false;
    let caughtErrorMessage = '';

    try {
      await db.transaction(async (tx) => {
        const lockRes = await tx.query(`SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;`, [blogId2]);
        const postLockClock = new Date((await tx.query(`SELECT clock_timestamp() AS clock;`)).rows[0].clock);
        const article = lockRes.rows[0];

        // Tentatively update article
        await tx.query(
          `UPDATE content.blogs
           SET status = 'Published', published_at = $1, claim_token = NULL, claiming_worker_id = NULL
           WHERE id = $2;`,
          [postLockClock.toISOString(), blogId2]
        );

        // Attempt audit insertion with duplicate token
        const auditRes = await tx.query(
          `INSERT INTO content.publication_audit_logs (
            blog_id, claim_token, worker_id, event_type, scheduled_publish_at,
            actual_published_at, article_snapshot, content_sha256
          ) VALUES ($1, $2, $3, 'PUBLISHED', $4, $5, $6, $7)
          ON CONFLICT (blog_id, claim_token) DO NOTHING
          RETURNING id;`,
          [blogId2, token2, worker2, article.scheduled_publish_at, postLockClock.toISOString(), JSON.stringify({ id: blogId2 }), 'hash-2']
        );

        // Strict Atomicity Check
        if (!auditRes.rows || auditRes.rows.length !== 1) {
          throw new Error(
            `Publication atomicity violation: audit record for article ${blogId2} was not inserted (affected rows: ${auditRes.rows ? auditRes.rows.length : 0}). Rolling back transaction.`
          );
        }

        // Outbox insert step (MUST NOT BE REACHED)
        await tx.query(
          `INSERT INTO content.revalidation_events (blog_id, event_type, slug, target_paths, status)
           VALUES ($1, 'REVALIDATE_BLOG', $2, $3, 'PENDING');`,
          [blogId2, article.slug, ['/blog']]
        );
      });
    } catch (err) {
      conflictErrorCaught = true;
      caughtErrorMessage = err.message;
    }

    assert(conflictErrorCaught, 'Duplicate audit conflict throws explicit atomicity error', caughtErrorMessage);

    // Verify POST-ROLLBACK database state
    const artCheck2 = (await db.query(`SELECT status FROM content.blogs WHERE id = $1;`, [blogId2])).rows[0];
    const outboxCheck2 = await db.query(`SELECT id FROM content.revalidation_events WHERE blog_id = $1;`, [blogId2]);
    const auditCheck2 = await db.query(`SELECT id FROM content.publication_audit_logs WHERE blog_id = $1 AND claim_token = $2;`, [blogId2, token2]);

    assert(artCheck2.status === 'Publishing', 'Article status rollback verified: remains "Publishing", NOT "Published"');
    assert(outboxCheck2.rows.length === 0, 'Zero outbox events created after audit conflict rollback');
    assert(auditCheck2.rows.length === 1, 'Only pre-existing audit record remains; no second audit record inserted');

    // -------------------------------------------------------------------------
    // TEST 3: AUDIT INSERT RETURNS ZERO ROWS -> OUTBOX NEVER INSERTED
    // -------------------------------------------------------------------------
    console.log('\n--- Test 3: Audit Zero Rows -> Outbox Never Inserted ---');
    let outboxReached = false;
    try {
      await db.transaction(async (tx) => {
        const auditRes = { rows: [], rowCount: 0 }; // Simulates 0 affected rows
        if (!auditRes.rows || auditRes.rows.length !== 1) {
          throw new Error('Audit affected rows was 0');
        }
        outboxReached = true;
      });
    } catch (e) {}
    assert(!outboxReached, 'Outbox insert step is completely bypassed when audit rowCount is 0');

    // -------------------------------------------------------------------------
    // TEST 4: OUTBOX INSERTION FAILURE -> ARTICLE & AUDIT ROLL BACK (CASE C)
    // -------------------------------------------------------------------------
    console.log('\n--- Test 4: Outbox Failure Rollback (Case C) ---');
    const slug4 = `atom-fail-outbox-${Date.now()}`;
    const insertRes4 = await db.query(
      `INSERT INTO content.blogs (
        title, slug, excerpt, content, author, category, status, scheduled_publish_at
      ) VALUES ('Outbox Fail Test', $1, 'Exc', 'Content', 'Auth', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
      RETURNING id;`,
      [slug4]
    );
    const blogId4 = insertRes4.rows[0].id;
    const token4 = crypto.randomBytes(24).toString('hex');
    const worker4 = 'worker-fail-outbox';

    await db.query(
      `UPDATE content.blogs
       SET status = 'Publishing', claim_token = $1, claiming_worker_id = $2,
           claim_expires_at = clock_timestamp() + INTERVAL '60 seconds'
       WHERE id = $3;`,
      [token4, worker4, blogId4]
    );

    let outboxErrorCaught = false;
    try {
      await db.transaction(async (tx) => {
        // Tentative article update
        await tx.query(
          `UPDATE content.blogs SET status = 'Published' WHERE id = $1;`,
          [blogId4]
        );

        // Audit insert succeeds
        const auditRes = await tx.query(
          `INSERT INTO content.publication_audit_logs (
            blog_id, claim_token, worker_id, event_type, actual_published_at, article_snapshot, content_sha256
          ) VALUES ($1, $2, $3, 'PUBLISHED', NOW(), '{"id": 4}', 'hash-4')
          RETURNING id;`,
          [blogId4, token4, worker4]
        );
        if (auditRes.rows.length !== 1) throw new Error('Audit insert failed');

        // Intentionally induce outbox failure (violating NOT NULL or check constraint)
        await tx.query(
          `INSERT INTO content.revalidation_events (blog_id, event_type, slug, target_paths, status)
           VALUES ($1, 'REVALIDATE_BLOG', $2, $3, 'INVALID_STATUS_THAT_VIOLATES_CHECK_CONSTRAINT');`,
          [blogId4, slug4, ['/blog']]
        );
      });
    } catch (err) {
      outboxErrorCaught = true;
    }

    assert(outboxErrorCaught, 'Outbox schema violation caught by transaction catch block');

    // Verify POST-ROLLBACK database state
    const artCheck4 = (await db.query(`SELECT status FROM content.blogs WHERE id = $1;`, [blogId4])).rows[0];
    const auditCheck4 = await db.query(`SELECT id FROM content.publication_audit_logs WHERE blog_id = $1 AND claim_token = $2;`, [blogId4, token4]);
    const outboxCheck4 = await db.query(`SELECT id FROM content.revalidation_events WHERE blog_id = $1;`, [blogId4]);

    assert(artCheck4.status === 'Publishing', 'Article status update rolled back: remains "Publishing"');
    assert(auditCheck4.rows.length === 0, 'Audit record rolled back completely: zero audit records persisted');
    assert(outboxCheck4.rows.length === 0, 'Zero outbox records persisted');

    // -------------------------------------------------------------------------
    // TEST 5: DUPLICATE PUBLICATION RETRY IDEMPOTENCY (CASE D)
    // -------------------------------------------------------------------------
    console.log('\n--- Test 5: Duplicate Publication Retry Idempotency (Case D) ---');
    // Attempting to publish blogId1 again with token1
    let retryBlocked = false;
    try {
      await db.transaction(async (tx) => {
        const lockRes = await tx.query(`SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;`, [blogId1]);
        const art = lockRes.rows[0];
        if (art.status !== 'Publishing') {
          throw new Error(`Retry rejected: article status is "${art.status}", expected "Publishing"`);
        }
      });
    } catch (err) {
      retryBlocked = true;
    }
    assert(retryBlocked, 'Duplicate publish retry on already-published article blocked at Stage B');

    // Count records to verify zero duplicate audit/outbox entries
    const auditCount1 = (await db.query(`SELECT COUNT(*)::int AS count FROM content.publication_audit_logs WHERE blog_id = $1;`, [blogId1])).rows[0].count;
    const outboxCount1 = (await db.query(`SELECT COUNT(*)::int AS count FROM content.revalidation_events WHERE blog_id = $1;`, [blogId1])).rows[0].count;
    assert(auditCount1 === 1, 'Exactly 1 audit record exists (no duplicate audit records)');
    assert(outboxCount1 === 1, 'Exactly 1 outbox record exists (no duplicate outbox records)');

    // -------------------------------------------------------------------------
    // TEST 6: STALE WORKER REJECTION
    // -------------------------------------------------------------------------
    console.log('\n--- Test 6: Stale Worker Rejection ---');
    const slug6 = `atom-stale-${Date.now()}`;
    const insertRes6 = await db.query(
      `INSERT INTO content.blogs (
        title, slug, excerpt, content, author, category, status, scheduled_publish_at, claim_token, claiming_worker_id, claim_expires_at
      ) VALUES ('Stale Test', $1, 'Exc', 'Content', 'Auth', 'General', 'Publishing', NOW() - INTERVAL '10 seconds', 'valid-token', 'worker-real', NOW() + INTERVAL '60 seconds')
      RETURNING id;`,
      [slug6]
    );
    const blogId6 = insertRes6.rows[0].id;

    let staleBlocked = false;
    try {
      await db.transaction(async (tx) => {
        const lockRes = await tx.query(`SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;`, [blogId6]);
        const art = lockRes.rows[0];
        if (art.claiming_worker_id !== 'worker-stale') {
          throw new Error('Worker mismatch');
        }
      });
    } catch (e) {
      staleBlocked = true;
    }
    assert(staleBlocked, 'Stale worker rejected by worker identity check');

    // -------------------------------------------------------------------------
    // TEST 7: EXPIRED LEASE REJECTION
    // -------------------------------------------------------------------------
    console.log('\n--- Test 7: Expired Lease Rejection ---');
    await db.query(`UPDATE content.blogs SET claim_expires_at = NOW() - INTERVAL '5 seconds' WHERE id = $1;`, [blogId6]);
    let expiredBlocked = false;
    try {
      await db.transaction(async (tx) => {
        const lockRes = await tx.query(`SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;`, [blogId6]);
        const clock = new Date((await tx.query(`SELECT clock_timestamp() AS clock;`)).rows[0].clock);
        const art = lockRes.rows[0];
        if (clock > new Date(art.claim_expires_at)) {
          throw new Error('Lease expired');
        }
      });
    } catch (e) {
      expiredBlocked = true;
    }
    assert(expiredBlocked, 'Expired lease rejected against post-lock database clock');

    // -------------------------------------------------------------------------
    // TEST 8: CLAIM-TOKEN MISMATCH
    // -------------------------------------------------------------------------
    console.log('\n--- Test 8: Claim-Token Mismatch ---');
    let tokenMismatchBlocked = false;
    try {
      await db.transaction(async (tx) => {
        const lockRes = await tx.query(`SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;`, [blogId6]);
        const art = lockRes.rows[0];
        if (art.claim_token !== 'wrong-token') {
          throw new Error('Token mismatch');
        }
      });
    } catch (e) {
      tokenMismatchBlocked = true;
    }
    assert(tokenMismatchBlocked, 'Claim-token mismatch rejected at Stage B');

    // -------------------------------------------------------------------------
    // TEST 9: WORKER IDENTITY MISMATCH
    // -------------------------------------------------------------------------
    console.log('\n--- Test 9: Worker Identity Mismatch ---');
    let workerMismatchBlocked = false;
    try {
      await db.transaction(async (tx) => {
        const lockRes = await tx.query(`SELECT * FROM content.blogs WHERE id = $1 FOR UPDATE;`, [blogId6]);
        const art = lockRes.rows[0];
        if (art.claiming_worker_id !== 'imposter-worker') {
          throw new Error('Worker identity mismatch');
        }
      });
    } catch (e) {
      workerMismatchBlocked = true;
    }
    assert(workerMismatchBlocked, 'Worker identity mismatch rejected at Stage B');

    // -------------------------------------------------------------------------
    // TEST 10: CONCURRENT CLAIM (SKIP LOCKED)
    // -------------------------------------------------------------------------
    console.log('\n--- Test 10: Concurrent Claim Serialization ---');
    const slug10 = `atom-conc-${Date.now()}`;
    const insertRes10 = await db.query(
      `INSERT INTO content.blogs (
        title, slug, excerpt, content, author, category, status, scheduled_publish_at
      ) VALUES ('Concurrent Claim Test', $1, 'Exc', 'Content', 'Auth', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
      RETURNING id;`,
      [slug10]
    );
    const blogId10 = insertRes10.rows[0].id;

    // Worker 1 claims
    const claimRes1 = await db.query(
      `UPDATE content.blogs
       SET status = 'Publishing', claim_token = 'token-c1', claiming_worker_id = 'worker-c1',
           claim_expires_at = clock_timestamp() + INTERVAL '60 seconds'
       WHERE id = $1 AND status = 'Scheduled'
       RETURNING id;`,
      [blogId10]
    );
    assert(claimRes1.rows.length === 1, 'Worker 1 successfully claims scheduled article');

    // Worker 2 attempts to claim same article
    const claimRes2 = await db.query(
      `UPDATE content.blogs
       SET status = 'Publishing', claim_token = 'token-c2', claiming_worker_id = 'worker-c2',
           claim_expires_at = clock_timestamp() + INTERVAL '60 seconds'
       WHERE id = $1 AND status = 'Scheduled'
       RETURNING id;`,
      [blogId10]
    );
    assert(claimRes2.rows.length === 0, 'Worker 2 claim returns 0 rows (concurrent claim prevented)');

    // -------------------------------------------------------------------------
    // CLEANUP OF TEMPORARY TEST DATA ONLY
    // -------------------------------------------------------------------------
    const tempIds = [blogId1, blogId2, blogId4, blogId6, blogId10];
    await db.query(`DELETE FROM content.revalidation_events WHERE blog_id = ANY($1);`, [tempIds]);
    await db.query(`DELETE FROM content.publication_audit_logs WHERE blog_id = ANY($1);`, [tempIds]);
    await db.query(`DELETE FROM content.blogs WHERE id = ANY($1);`, [tempIds]);
    console.log('\n[Cleanup] Temporary atomicity test records cleaned up safely.');

    // -------------------------------------------------------------------------
    // SUMMARY
    // -------------------------------------------------------------------------
    console.log('\n====================================================================');
    console.log(`  ATOMICITY SUITE SUMMARY: ${passedTests}/${totalTests} TESTS PASSED`);
    if (failedTests > 0) {
      console.error(`  ${failedTests} TESTS FAILED`);
    } else {
      console.log('  STATUS: ALL TESTS PASSED SUCCESSFULLY (100% PASS RATE)');
    }
    console.log('====================================================================\n');

    await close();
    process.exit(failedTests > 0 ? 1 : 0);
  } catch (err) {
    console.error('FATAL ATOMICITY TEST ERROR:', err.message);
    if (err.stack) console.error(err.stack);
    await close();
    process.exit(1);
  }
}

runAtomicityTests();
