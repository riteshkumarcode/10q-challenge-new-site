#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13: REAL POSTGRESQL MULTI-PROCESS TEST HARNESS
 * ==============================================================================
 * Genuine multi-process concurrency verification across independent Node.js
 * child processes connecting to an isolated PostgreSQL 16 database.
 *
 * Scenarios verified:
 *   Test A: Simultaneous claim contention (5 concurrent child processes)
 *   Test B: Concurrent publication (single leaseholder authorization)
 *   Test C: Lease expiration and recovery
 *   Test D: Stale worker fencing after reclamation
 *   Test E: 1:1:1 Audit and Outbox consistency under high contention
 *   Test F: Transaction failure injection & rollback
 *   Test G: Worker process crash (SIGKILL) & lease recovery
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const { Pool } = require('pg');

const TEST_DB_URL = process.env.TEST_DATABASE_URL || 'postgresql://test_worker:test_worker_password_local_only@127.0.0.1:55432/feature13_concurrency_test';
const WORKER_SCRIPT = path.resolve(__dirname, 'lib', 'multiprocess-worker.js');

function checkTcpPort(targetHost, targetPort) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(2000);
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('timeout', () => { socket.destroy(); resolve(false); });
    socket.on('error', () => { socket.destroy(); resolve(false); });
    socket.connect(targetPort, targetHost);
  });
}

function spawnWorker(action, payload = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER_SCRIPT, action, JSON.stringify(payload)], {
      env: { ...process.env, TEST_DATABASE_URL: TEST_DB_URL },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    child.on('close', (code, signal) => {
      let data = null;
      try {
        data = JSON.parse(stdout.trim());
      } catch (e) {
        // Not JSON
      }
      resolve({ code, signal, stdout: stdout.trim(), stderr: stderr.trim(), data });
    });
  });
}

function spawnWorkerProcess(action, payload = {}) {
  const child = spawn(process.execPath, [WORKER_SCRIPT, action, JSON.stringify(payload)], {
    env: { ...process.env, TEST_DATABASE_URL: TEST_DB_URL },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  return child;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runMultiProcessHarness() {
  console.log('====================================================================');
  console.log('  10Q CHALLENGE LMS — FEATURE 13 MULTI-PROCESS CONCURRENCY HARNESS');
  console.log('  Target: PostgreSQL 16 (127.0.0.1:55432 / feature13_concurrency_test)');
  console.log('====================================================================\n');

  console.log('1. Checking dedicated PostgreSQL 16 test environment (127.0.0.1:55432)...');
  const isAvailable = await checkTcpPort('127.0.0.1', 55432);

  if (!isAvailable) {
    console.error('\n[X] Dedicated PostgreSQL test port (127.0.0.1:55432) is NOT reachable.');
    console.error('    Please start the test container:');
    console.error('      docker compose -p 10q-feature13-pgtest -f docker-compose.feature13-test.yml up -d\n');
    process.exit(1);
  }

  const pool = new Pool({ connectionString: TEST_DB_URL, max: 20 });
  const testResults = [];

  try {
    const client = await pool.connect();
    const verRes = await client.query('SELECT version(), current_database(), current_user;');
    console.log('[OK] Connected to PostgreSQL:');
    console.log('     Version:  ', verRes.rows[0].version.split('\n')[0]);
    console.log('     Database: ', verRes.rows[0].current_database);
    console.log('     User:     ', verRes.rows[0].current_user);

    // Apply or refresh schema
    const schemaSql = fs.readFileSync(path.resolve('migrations/content/01_blog_cms_schema.sql'), 'utf8');
    await client.query(schemaSql);
    console.log('[OK] Database schema initialized/verified.\n');

    // =========================================================================
    // TEST A: Simultaneous Claim Contention (5 Concurrent OS Processes)
    // =========================================================================
    console.log('--------------------------------------------------------------------');
    console.log('TEST A: Simultaneous Claim Contention (5 Concurrent OS Processes)');
    console.log('--------------------------------------------------------------------');
    {
      const testIds = [];
      for (let i = 0; i < 5; i++) {
        const res = await client.query(`
          INSERT INTO content.blogs (title, slug, excerpt, content, author, category, status, scheduled_publish_at)
          VALUES ('Test A Article ${i}', 'test-a-slug-${Date.now()}-${i}', 'Excerpt', 'Content body', 'Author', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
          RETURNING id;
        `);
        testIds.push(res.rows[0].id);
      }
      console.log(`  Seeded 5 scheduled articles: [${testIds.join(', ')}]`);

      // Spawn 5 workers simultaneously
      const workerPromises = [];
      for (let i = 0; i < 5; i++) {
        const workerId = `worker-a-${i + 1}-${crypto.randomUUID()}`;
        workerPromises.push(spawnWorker('claim', { workerId, batchSize: 1, leaseSeconds: 60 }));
      }

      const results = await Promise.all(workerPromises);
      let totalClaimed = 0;
      const claimedArticleIds = new Set();
      const workerClaimCounts = {};

      results.forEach((r, idx) => {
        const claims = r.data?.claims || [];
        totalClaimed += claims.length;
        claims.forEach(c => {
          claimedArticleIds.add(c.id);
          workerClaimCounts[c.claiming_worker_id] = (workerClaimCounts[c.claiming_worker_id] || 0) + 1;
        });
      });

      console.log(`  Child processes finished. Total claimed: ${totalClaimed}/5`);
      console.log(`  Distinct articles claimed: ${claimedArticleIds.size}/5`);

      const dbCheck = await client.query('SELECT id, status, claiming_worker_id FROM content.blogs WHERE id = ANY($1);', [testIds]);
      const allPublishing = dbCheck.rows.every(r => r.status === 'Publishing' && r.claiming_worker_id);

      const pass = totalClaimed === 5 && claimedArticleIds.size === 5 && allPublishing;
      console.log(`  [VERDICT] Test A: ${pass ? 'PASS' : 'FAIL'} (0 duplicate claims across 5 processes)`);
      testResults.push({ name: 'Test A: Simultaneous claim contention (5 child processes)', passed: pass });

      // Clean up
      await client.query('DELETE FROM content.blogs WHERE id = ANY($1);', [testIds]);
    }

    // =========================================================================
    // TEST B: Concurrent Publication (Single Leaseholder Authorization)
    // =========================================================================
    console.log('\n--------------------------------------------------------------------');
    console.log('TEST B: Concurrent Publication (Single Leaseholder Authorization)');
    console.log('--------------------------------------------------------------------');
    {
      const insRes = await client.query(`
        INSERT INTO content.blogs (title, slug, excerpt, content, author, category, status, scheduled_publish_at)
        VALUES ('Test B Article', 'test-b-slug-${Date.now()}', 'Excerpt', 'Content body', 'Author', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
        RETURNING id;
      `);
      const blogId = insRes.rows[0].id;
      const worker1 = `worker-b1-${crypto.randomUUID()}`;
      const worker2 = `worker-b2-${crypto.randomUUID()}`;

      // Worker 1 claims
      const claimRes = await spawnWorker('claim', { workerId: worker1, batchSize: 1, leaseSeconds: 60 });
      const claimToken1 = claimRes.data?.claims[0]?.claim_token;
      console.log(`  Worker 1 (${worker1.substring(0, 18)}...) claimed article ${blogId} with token ${claimToken1.substring(0, 8)}...`);

      // Worker 2 attempts unauthorized publish with fake token
      const fakeToken = crypto.randomUUID();
      const unauthRes = await spawnWorker('publish', { workerId: worker2, blogId, claimToken: fakeToken });
      console.log(`  Worker 2 unauthorized publish attempt: Code=${unauthRes.code}, Error="${unauthRes.data?.error || unauthRes.stderr}"`);

      // Worker 1 executes authorized publish
      const authRes = await spawnWorker('publish', { workerId: worker1, blogId, claimToken: claimToken1 });
      console.log(`  Worker 1 authorized publish attempt: Code=${authRes.code}, Success=${authRes.data?.success}`);

      // Verify DB
      const dbRes = await client.query('SELECT status, published_at FROM content.blogs WHERE id = $1;', [blogId]);
      const isPublished = dbRes.rows[0]?.status === 'Published' && dbRes.rows[0]?.published_at !== null;
      const worker2Rejected = unauthRes.code !== 0;
      const worker1Succeeded = authRes.code === 0 && authRes.data?.success === true;

      const pass = isPublished && worker2Rejected && worker1Succeeded;
      console.log(`  [VERDICT] Test B: ${pass ? 'PASS' : 'FAIL'} (Unauthorized worker rejected; valid leaseholder published)`);
      testResults.push({ name: 'Test B: Concurrent publication (single leaseholder authorization)', passed: pass });

      // Clean up
      await client.query('DELETE FROM content.revalidation_events WHERE blog_id = $1;', [blogId]);
      await client.query('DELETE FROM content.publication_audit_logs WHERE blog_id = $1;', [blogId]);
      await client.query('DELETE FROM content.blogs WHERE id = $1;', [blogId]);
    }

    // =========================================================================
    // TEST C: Lease Expiration and Recovery
    // =========================================================================
    console.log('\n--------------------------------------------------------------------');
    console.log('TEST C: Lease Expiration and Recovery');
    console.log('--------------------------------------------------------------------');
    {
      const insRes = await client.query(`
        INSERT INTO content.blogs (title, slug, excerpt, content, author, category, status, scheduled_publish_at)
        VALUES ('Test C Article', 'test-c-slug-${Date.now()}', 'Excerpt', 'Content body', 'Author', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
        RETURNING id;
      `);
      const blogId = insRes.rows[0].id;
      const worker1 = `worker-c1-${crypto.randomUUID()}`;
      const worker2 = `worker-c2-${crypto.randomUUID()}`;

      // Worker 1 claims with 1 second lease
      const claim1 = await spawnWorker('claim', { workerId: worker1, batchSize: 1, leaseSeconds: 1 });
      console.log(`  Worker 1 claimed article ${blogId} with 1-second lease. Retry count: ${claim1.data?.claims[0]?.publish_retry_count}`);

      // Wait 1.5 seconds for lease to expire
      console.log('  Waiting 1500ms for lease expiration...');
      await sleep(1500);

      // Worker 2 attempts claim
      const claim2 = await spawnWorker('claim', { workerId: worker2, batchSize: 1, leaseSeconds: 60 });
      console.log(`  Worker 2 claim attempt: Claimed ${claim2.data?.claimedCount} article(s)`);

      const recoveredClaim = claim2.data?.claims?.find(c => c.id === blogId);
      const isRecovered = !!recoveredClaim && recoveredClaim.claiming_worker_id === worker2;
      const retryCount = recoveredClaim?.publish_retry_count;
      console.log(`  Recovery details: Worker=${recoveredClaim?.claiming_worker_id.substring(0, 18)}..., Retry count=${retryCount}`);

      const pass = isRecovered && retryCount === 2;
      console.log(`  [VERDICT] Test C: ${pass ? 'PASS' : 'FAIL'} (Expired lease cleanly reclaimed by subsequent worker)`);
      testResults.push({ name: 'Test C: Lease expiration and recovery', passed: pass });

      // Clean up
      await client.query('DELETE FROM content.blogs WHERE id = $1;', [blogId]);
    }

    // =========================================================================
    // TEST D: Stale Worker Fencing After Reclamation
    // =========================================================================
    console.log('\n--------------------------------------------------------------------');
    console.log('TEST D: Stale Worker Fencing After Reclamation');
    console.log('--------------------------------------------------------------------');
    {
      const insRes = await client.query(`
        INSERT INTO content.blogs (title, slug, excerpt, content, author, category, status, scheduled_publish_at)
        VALUES ('Test D Article', 'test-d-slug-${Date.now()}', 'Excerpt', 'Content body', 'Author', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
        RETURNING id;
      `);
      const blogId = insRes.rows[0].id;
      const worker1 = `worker-d1-${crypto.randomUUID()}`;
      const worker2 = `worker-d2-${crypto.randomUUID()}`;

      // Worker 1 claims with 1 second lease
      const claim1 = await spawnWorker('claim', { workerId: worker1, batchSize: 1, leaseSeconds: 1 });
      const staleToken = claim1.data?.claims[0]?.claim_token;
      console.log(`  Worker 1 acquired claim with 1s lease: Token=${staleToken.substring(0, 8)}...`);

      // Wait 1.5 seconds
      await sleep(1500);

      // Worker 2 reclaims
      const claim2 = await spawnWorker('claim', { workerId: worker2, batchSize: 1, leaseSeconds: 60 });
      const validToken = claim2.data?.claims?.find(c => c.id === blogId)?.claim_token;
      console.log(`  Worker 2 reclaimed article: New Token=${validToken.substring(0, 8)}...`);

      // Stale Worker 1 attempts to publish with old token
      const staleRes = await spawnWorker('publish', { workerId: worker1, blogId, claimToken: staleToken });
      console.log(`  Stale Worker 1 publish attempt: Code=${staleRes.code}, Error="${staleRes.data?.error || staleRes.stderr}"`);

      // Valid Worker 2 publishes
      const validRes = await spawnWorker('publish', { workerId: worker2, blogId, claimToken: validToken });
      console.log(`  Valid Worker 2 publish attempt: Code=${validRes.code}, Success=${validRes.data?.success}`);

      // Verify DB audit record belongs to Worker 2
      const auditRes = await client.query('SELECT worker_id FROM content.publication_audit_logs WHERE blog_id = $1;', [blogId]);
      const auditedWorker = auditRes.rows[0]?.worker_id;

      const staleRejected = staleRes.code !== 0;
      const validSucceeded = validRes.code === 0 && validRes.data?.success === true;
      const auditMatchesWorker2 = auditedWorker === worker2;

      const pass = staleRejected && validSucceeded && auditMatchesWorker2;
      console.log(`  [VERDICT] Test D: ${pass ? 'PASS' : 'FAIL'} (Stale worker fenced; audit record matches legitimate worker)`);
      testResults.push({ name: 'Test D: Stale worker fencing after reclamation', passed: pass });

      // Clean up
      await client.query('DELETE FROM content.revalidation_events WHERE blog_id = $1;', [blogId]);
      await client.query('DELETE FROM content.publication_audit_logs WHERE blog_id = $1;', [blogId]);
      await client.query('DELETE FROM content.blogs WHERE id = $1;', [blogId]);
    }

    // =========================================================================
    // TEST E: 1:1:1 Audit and Outbox Consistency Under High Contention
    // =========================================================================
    console.log('\n--------------------------------------------------------------------');
    console.log('TEST E: 1:1:1 Audit and Outbox Consistency Under High Contention');
    console.log('--------------------------------------------------------------------');
    {
      const testIds = [];
      for (let i = 0; i < 3; i++) {
        const res = await client.query(`
          INSERT INTO content.blogs (title, slug, excerpt, content, author, category, status, scheduled_publish_at)
          VALUES ('Test E Article ${i}', 'test-e-slug-${Date.now()}-${i}', 'Excerpt', 'Content body ${i}', 'Author', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
          RETURNING id;
        `);
        testIds.push(res.rows[0].id);
      }
      console.log(`  Seeded 3 scheduled articles: [${testIds.join(', ')}]`);

      // 3 independent processes race to claim and publish
      const workerPromises = [];
      for (let i = 0; i < 3; i++) {
        const workerId = `worker-e-${i + 1}-${crypto.randomUUID()}`;
        workerPromises.push(spawnWorker('claim_and_publish', { workerId, leaseSeconds: 60 }));
      }

      const results = await Promise.all(workerPromises);
      results.forEach((r, idx) => {
        console.log(`  Worker ${idx + 1}: Code=${r.code}, Published=${r.data?.published}, Article=${r.data?.blogId}`);
      });

      // Verify DB consistency
      const blogsRes = await client.query('SELECT id, status FROM content.blogs WHERE id = ANY($1) AND status = \'Published\';', [testIds]);
      const auditsRes = await client.query('SELECT id, blog_id, claim_token, worker_id FROM content.publication_audit_logs WHERE blog_id = ANY($1);', [testIds]);
      const outboxRes = await client.query('SELECT id, blog_id, status FROM content.revalidation_events WHERE blog_id = ANY($1);', [testIds]);

      console.log(`  Database verification:`);
      console.log(`    Published blogs:      ${blogsRes.rows.length}/3`);
      console.log(`    Audit log records:    ${auditsRes.rows.length}/3`);
      console.log(`    Outbox events:        ${outboxRes.rows.length}/3`);

      // Verify 1:1:1 invariant per article
      let exact1to1 = true;
      for (const id of testIds) {
        const matchingAudits = auditsRes.rows.filter(a => a.blog_id === id);
        const matchingOutbox = outboxRes.rows.filter(o => o.blog_id === id);
        if (matchingAudits.length !== 1 || matchingOutbox.length !== 1) {
          exact1to1 = false;
        }
      }

      const pass = blogsRes.rows.length === 3 && auditsRes.rows.length === 3 && outboxRes.rows.length === 3 && exact1to1;
      console.log(`  [VERDICT] Test E: ${pass ? 'PASS' : 'FAIL'} (Exact 1:1:1 invariant across blogs, audit logs, and outbox)`);
      testResults.push({ name: 'Test E: 1:1:1 Audit and Outbox consistency under high contention', passed: pass });

      // Clean up
      await client.query('DELETE FROM content.revalidation_events WHERE blog_id = ANY($1);', [testIds]);
      await client.query('DELETE FROM content.publication_audit_logs WHERE blog_id = ANY($1);', [testIds]);
      await client.query('DELETE FROM content.blogs WHERE id = ANY($1);', [testIds]);
    }

    // =========================================================================
    // TEST F: Transaction Failure Injection & Rollback
    // =========================================================================
    console.log('\n--------------------------------------------------------------------');
    console.log('TEST F: Transaction Failure Injection & Rollback');
    console.log('--------------------------------------------------------------------');
    {
      const insRes = await client.query(`
        INSERT INTO content.blogs (title, slug, excerpt, content, author, category, status, scheduled_publish_at)
        VALUES ('Test F Article', 'test-f-slug-${Date.now()}', 'Excerpt', 'Content body', 'Author', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
        RETURNING id;
      `);
      const blogId = insRes.rows[0].id;
      const workerId = `worker-f-${crypto.randomUUID()}`;

      // Worker claims
      const claimRes = await spawnWorker('claim', { workerId, batchSize: 1, leaseSeconds: 60 });
      const claimToken = claimRes.data?.claims[0]?.claim_token;
      console.log(`  Worker claimed article ${blogId} with token ${claimToken.substring(0, 8)}...`);

      // Pre-insert conflicting audit record to trigger atomicity violation (0 rows returned)
      await client.query(`
        INSERT INTO content.publication_audit_logs (blog_id, claim_token, worker_id, event_type, actual_published_at, article_snapshot, content_sha256)
        VALUES ($1, $2, 'pre-existing-worker', 'PUBLISHED', NOW(), '{}', 'fake-sha');
      `, [blogId, claimToken]);
      console.log(`  Injected conflicting audit record for (blog_id=${blogId}, claim_token=${claimToken.substring(0, 8)}...)`);

      // Worker attempts publish with failure injection
      const failRes = await spawnWorker('publish_with_failure', {
        workerId,
        blogId,
        claimToken,
        failureType: 'audit_conflict'
      });
      console.log(`  Publication with failure injection: Code=${failRes.code}, Error="${failRes.data?.error || failRes.stderr}"`);

      // Verify DB state: Article must NOT be Published; outbox must have 0 records
      const blogCheck = await client.query('SELECT status, published_at FROM content.blogs WHERE id = $1;', [blogId]);
      const outboxCheck = await client.query('SELECT COUNT(*)::int AS count FROM content.revalidation_events WHERE blog_id = $1;', [blogId]);

      const articleNotPublished = blogCheck.rows[0]?.status === 'Publishing' && blogCheck.rows[0]?.published_at === null;
      const zeroOutboxEvents = outboxCheck.rows[0]?.count === 0;
      const rollbackOccurred = failRes.data?.rolledBack === true;

      const pass = articleNotPublished && zeroOutboxEvents && rollbackOccurred;
      console.log(`  Database verification: Status=${blogCheck.rows[0]?.status}, PublishedAt=${blogCheck.rows[0]?.published_at}, OutboxCount=${outboxCheck.rows[0]?.count}`);
      console.log(`  [VERDICT] Test F: ${pass ? 'PASS' : 'FAIL'} (Transaction rolled back completely on atomicity violation; no dirty state)`);
      testResults.push({ name: 'Test F: Transaction failure injection & rollback', passed: pass });

      // Clean up
      await client.query('DELETE FROM content.revalidation_events WHERE blog_id = $1;', [blogId]);
      await client.query('DELETE FROM content.publication_audit_logs WHERE blog_id = $1;', [blogId]);
      await client.query('DELETE FROM content.blogs WHERE id = $1;', [blogId]);
    }

    // =========================================================================
    // TEST G: Worker Process Crash (SIGKILL) & Lease Recovery
    // =========================================================================
    console.log('\n--------------------------------------------------------------------');
    console.log('TEST G: Worker Process Crash (SIGKILL) & Lease Recovery');
    console.log('--------------------------------------------------------------------');
    {
      const insRes = await client.query(`
        INSERT INTO content.blogs (title, slug, excerpt, content, author, category, status, scheduled_publish_at)
        VALUES ('Test G Article', 'test-g-slug-${Date.now()}', 'Excerpt', 'Content body', 'Author', 'General', 'Scheduled', NOW() - INTERVAL '10 seconds')
        RETURNING id;
      `);
      const blogId = insRes.rows[0].id;
      const worker1 = `worker-g1-${crypto.randomUUID()}`;
      const worker2 = `worker-g2-${crypto.randomUUID()}`;

      // Start Worker 1 process which claims with 2s lease and holds
      console.log(`  Spawning Worker 1 child process to claim article ${blogId} with 2s lease...`);
      const child = spawnWorkerProcess('claim_and_hold', {
        workerId: worker1,
        leaseSeconds: 2,
        waitMs: 60000
      });

      let claimOutput = '';
      await new Promise((resolve) => {
        child.stdout.on('data', (d) => {
          claimOutput += d.toString();
          if (claimOutput.includes('"action":"claim_and_hold"')) {
            resolve();
          }
        });
      });

      console.log(`  Worker 1 acquired claim. Sending immediate SIGKILL to PID ${child.pid}...`);
      child.kill('SIGKILL');

      const killResult = await new Promise((resolve) => {
        child.on('close', (code, signal) => resolve({ code, signal }));
      });
      console.log(`  Worker 1 terminated by OS. Signal: ${killResult.signal || 'SIGKILL'}`);

      // Wait 2500ms for 2s lease to expire
      console.log('  Waiting 2500ms for lease expiration and TCP connection teardown...');
      await sleep(2500);

      // Recovery worker spawns to claim and publish
      console.log(`  Spawning Recovery Worker 2 (${worker2.substring(0, 18)}...) to reclaim and publish...`);
      const recoveryRes = await spawnWorker('claim_and_publish', { workerId: worker2, leaseSeconds: 60 });
      console.log(`  Recovery Worker result: Code=${recoveryRes.code}, Published=${recoveryRes.data?.published}`);

      // Verify DB state
      const blogCheck = await client.query('SELECT status, published_at FROM content.blogs WHERE id = $1;', [blogId]);
      const auditCheck = await client.query('SELECT worker_id FROM content.publication_audit_logs WHERE blog_id = $1;', [blogId]);
      const outboxCheck = await client.query('SELECT status FROM content.revalidation_events WHERE blog_id = $1;', [blogId]);

      const isPublished = blogCheck.rows[0]?.status === 'Published';
      const auditWorkerMatches = auditCheck.rows[0]?.worker_id === worker2;
      const outboxPending = outboxCheck.rows[0]?.status === 'PENDING';

      const pass = isPublished && auditWorkerMatches && outboxPending;
      console.log(`  Database verification: Status=${blogCheck.rows[0]?.status}, AuditWorker=${auditCheck.rows[0]?.worker_id.substring(0, 18)}..., OutboxStatus=${outboxCheck.rows[0]?.status}`);
      console.log(`  [VERDICT] Test G: ${pass ? 'PASS' : 'FAIL'} (Abruptly killed worker lease expired and recovered cleanly by next process)`);
      testResults.push({ name: 'Test G: Worker process crash (SIGKILL) & lease recovery', passed: pass });

      // Clean up
      await client.query('DELETE FROM content.revalidation_events WHERE blog_id = $1;', [blogId]);
      await client.query('DELETE FROM content.publication_audit_logs WHERE blog_id = $1;', [blogId]);
      await client.query('DELETE FROM content.blogs WHERE id = $1;', [blogId]);
    }

    // =========================================================================
    // SUMMARY
    // =========================================================================
    console.log('\n====================================================================');
    console.log('  FEATURE 13 REAL POSTGRESQL MULTI-PROCESS CONCURRENCY TEST SUMMARY');
    console.log('====================================================================');
    let allPassed = true;
    testResults.forEach((t, i) => {
      const statusStr = t.passed ? '[PASS]' : '[FAIL]';
      console.log(`  ${statusStr} ${t.name}`);
      if (!t.passed) allPassed = false;
    });
    console.log('--------------------------------------------------------------------');
    console.log(`  OVERALL MULTI-PROCESS VERDICT: ${allPassed ? 'ALL TESTS PASSED (7/7)' : 'FAILURES DETECTED'}`);
    console.log('====================================================================\n');

    client.release();
    await pool.end();

    if (!allPassed) {
      process.exit(1);
    }
    process.exit(0);

  } catch (err) {
    console.error('Fatal harness error:', err);
    process.exit(1);
  }
}

runMultiProcessHarness();
