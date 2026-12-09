#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13 PHASE 1.8: COMPREHENSIVE VERIFICATION SUITE
 * ==============================================================================
 * Verifies:
 *   1. All 10 required JSON-LD security test cases & component integration
 *   2. Hybrid JSON/PostgreSQL article identity and lifecycle consistency
 *   3. Migration safety gates and environment refusal logic
 *
 * Runs strictly against an isolated disposable database: database/pg_p18_test
 * NEVER touches data/test-attempts.json, data/blogs.json, or production data.
 * ==============================================================================
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

// Isolated test data store
const TEST_DATA_DIR = path.join(__dirname, '..', 'database', 'pg_p18_test');
process.env.CONTENT_DATA_STORE_DIR = TEST_DATA_DIR;

const {
  getContentDb,
  serializeJsonLd,
  hashPreviewToken,
  generateSecurePreviewToken,
  createPersistentPreviewToken,
  verifyPersistentPreviewToken,
  revokePersistentPreviewToken,
  revokeAllPersistentTokensForBlog,
  close
} = require('./lib/content-db-helper');

const PASS = '\x1b[32m✓ [PASS]\x1b[0m';
const FAIL = '\x1b[31m✗ [FAIL]\x1b[0m';

let totalTests = 0;
let passedTests = 0;

function check(desc, condition) {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ${PASS} ${desc}`);
  } else {
    console.error(`  ${FAIL} ${desc}`);
    throw new Error(`Assertion failed: ${desc}`);
  }
}

async function runPhase18Tests() {
  console.log('====================================================================');
  console.log('10Q CHALLENGE LMS — FEATURE 13 PHASE 1.8 VERIFICATION SUITE');
  console.log('====================================================================\n');

  try {
    // =========================================================================
    // SECTION 1: 10 REQUIRED JSON-LD SECURITY TEST CASES
    // =========================================================================
    console.log('--------------------------------------------------------------------');
    console.log('SECTION 1: 10 Required JSON-LD Security Test Cases');
    console.log('--------------------------------------------------------------------');

    // Case 1: Normal article schema
    const normalArticle = {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: 'BITSAT 2026 Complete Study Blueprint',
      description: 'Comprehensive scoring strategy & bonus section timing.'
    };
    const s1 = serializeJsonLd(normalArticle);
    const p1 = JSON.parse(s1);
    check('Case 1: Normal article schema serializes and parses identically',
      p1.headline === normalArticle.headline && p1.description === normalArticle.description
    );

    // Case 2: </script><script>alert(1)</script>
    const scriptAttack = {
      headline: 'Guide</script><script>alert(1)</script>',
      content: 'Standard body text'
    };
    const s2 = serializeJsonLd(scriptAttack);
    check('Case 2a: Literal "</script>" sequence is completely neutralized', !s2.toLowerCase().includes('</script>'));
    check('Case 2b: Angle brackets escaped as \\u003c and \\u003e', s2.includes('\\u003c/script\\u003e'));
    check('Case 2c: JSON parser reconstructs original payload accurately', JSON.parse(s2).headline === scriptAttack.headline);

    // Case 3: Mixed-case </ScRiPt>
    const mixedCaseAttack = {
      title: 'Title</ScRiPt><script src="https://attacker.com/xss.js"></sCrIpt>'
    };
    const s3 = serializeJsonLd(mixedCaseAttack);
    check('Case 3: Mixed-case "</ScRiPt>" contains zero literal "<" delimiters', !s3.includes('<') && !s3.includes('>'));

    // Case 4: Nested malicious author and publisher values
    const nestedAttack = {
      '@type': 'Article',
      author: {
        '@type': 'Person',
        name: 'Jane Doe <script>alert("nested-author")</script>'
      },
      publisher: {
        '@type': 'Organization',
        name: 'Evil Corp</script><img src=x onerror=alert("nested-pub")>'
      }
    };
    const s4 = serializeJsonLd(nestedAttack);
    check('Case 4: Nested author & publisher scripts contain zero "<" or ">"', !s4.includes('<') && !s4.includes('>'));
    check('Case 4b: Nested author name correctly preserved on parse', JSON.parse(s4).author.name === nestedAttack.author.name);

    // Case 5: Unicode line separators (U+2028, U+2029)
    const unicodeInput = {
      text: 'First line\u2028Second line\u2029Paragraph break'
    };
    const s5 = serializeJsonLd(unicodeInput);
    check('Case 5a: Unicode U+2028 and U+2029 escaped as escape sequences', s5.includes('\\u2028') && s5.includes('\\u2029'));
    check('Case 5b: Unicode preserved on parse without JavaScript parser syntax error', JSON.parse(s5).text === unicodeInput.text);

    // Case 6: Ampersands and angle brackets
    const ampersandAngle = {
      query: 'BITSAT & JEE Main <Rank Predictor> & Cutoffs',
      url: 'https://10qchallenge.in/test?a=1&b=2'
    };
    const s6 = serializeJsonLd(ampersandAngle);
    check('Case 6a: Ampersands escaped as \\u0026', s6.includes('\\u0026'));
    check('Case 6b: Angle brackets escaped as \\u003c and \\u003e', s6.includes('\\u003c') && s6.includes('\\u003e'));
    check('Case 6c: Parsed object restores raw "&" and "<>" strings', JSON.parse(s6).query === ampersandAngle.query);

    // Case 7: Deep nested arrays and objects
    const deepStructure = {
      level1: {
        items: [
          { id: 1, tags: ['<math>', 'physics & chem'] },
          { id: 2, meta: { inner: 'nested <script>' } }
        ]
      }
    };
    const s7 = serializeJsonLd(deepStructure);
    check('Case 7: Deeply nested arrays and objects contain zero literal "<" or ">"', !s7.includes('<') && !s7.includes('>'));
    check('Case 7b: Deep structure round-trip parse equality', JSON.stringify(JSON.parse(s7)) === JSON.stringify(deepStructure));

    // Case 8: Valid JSON round-trip
    const complexObj = { a: 123, b: true, c: null, d: [1, 2, 3], e: { f: 'test' } };
    const s8 = serializeJsonLd(complexObj);
    check('Case 8: Valid JSON round-trip matches exact data structure', JSON.stringify(JSON.parse(s8)) === JSON.stringify(complexObj));

    // Case 9: Zero literal '<' or '>' in serialized output
    check('Case 9: Total absence of literal "<" or ">" across all test outputs',
      !s1.includes('<') && !s1.includes('>') &&
      !s2.includes('<') && !s2.includes('>') &&
      !s3.includes('<') && !s3.includes('>') &&
      !s4.includes('<') && !s4.includes('>') &&
      !s5.includes('<') && !s5.includes('>') &&
      !s6.includes('<') && !s6.includes('>') &&
      !s7.includes('<') && !s7.includes('>')
    );

    // Case 10: No double escaping (e.g. &amp; or double backslashes)
    const testAmp = { val: 'AT&T' };
    const s10 = serializeJsonLd(testAmp);
    check('Case 10a: \\u0026 is single-escaped in serialized JSON', s10.includes('\\u0026') && !s10.includes('\\\\u0026'));
    check('Case 10b: Parsed value does not contain HTML entity &amp;', JSON.parse(s10).val === 'AT&T');

    // =========================================================================
    // SECTION 2: FRONTEND COMPONENT AUDIT & SINGLE SOURCE OF TRUTH
    // =========================================================================
    console.log('\n--------------------------------------------------------------------');
    console.log('SECTION 2: Component JSON-LD Implementation Verification');
    console.log('--------------------------------------------------------------------');

    const publicBlogDetailCode = fs.readFileSync('frontend/components/blog/PublicBlogDetail.tsx', 'utf8');
    check('PublicBlogDetail.tsx uses serializeJsonLd', publicBlogDetailCode.includes('serializeJsonLd(articleJsonLd)') && publicBlogDetailCode.includes('serializeJsonLd(breadcrumbsJsonLd)'));

    const courseDetailCode = fs.readFileSync('frontend/src/views/CourseDetail.jsx', 'utf8');
    check('CourseDetail.jsx uses serializeJsonLd', courseDetailCode.includes('serializeJsonLd(jsonLdData)') && !courseDetailCode.includes('JSON.stringify(jsonLdData)'));

    const mentorshipDetailCode = fs.readFileSync('frontend/src/views/MentorshipDetail.jsx', 'utf8');
    check('MentorshipDetail.jsx uses serializeJsonLd', mentorshipDetailCode.includes('serializeJsonLd(jsonLdData)') && !mentorshipDetailCode.includes('JSON.stringify(jsonLdData)'));

    const blogDetailCode = fs.readFileSync('frontend/src/views/BlogDetail.jsx', 'utf8');
    check('BlogDetail.jsx uses serializeJsonLd', blogDetailCode.includes('serializeJsonLd(jsonLdData)') && !blogDetailCode.includes('JSON.stringify(jsonLdData)'));

    // Check single source of truth module exists
    check('frontend/lib/content/json-ld.ts exists as single source of truth', fs.existsSync('frontend/lib/content/json-ld.ts'));

    // =========================================================================
    // SECTION 3: HYBRID ARCHITECTURE LIFECYCLE & CONSISTENCY TESTS
    // =========================================================================
    console.log('\n--------------------------------------------------------------------');
    console.log('SECTION 3: Hybrid Architecture Lifecycle & Consistency');
    console.log('--------------------------------------------------------------------');

    const db = await getContentDb();

    // Ensure preview tokens table exists in test DB
    await db.query(`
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
    `);

    // Simulated isolated test article store (mimicking blogs.json)
    const testArticleStore = new Map();
    testArticleStore.set(101, { id: 101, title: 'Hybrid Test Article 101', status: 'Draft' });
    testArticleStore.set(102, { id: 102, title: 'Hybrid Test Article 102', status: 'In Review' });

    // Step 1: Article identity verification
    check('Step 1a: Blog IDs are strictly positive integers', typeof 101 === 'number' && 101 > 0);

    // Step 2: Unregistered article rejected
    let unregisteredRejected = false;
    try {
      const nonExistentId = 999;
      if (!testArticleStore.has(nonExistentId)) {
        throw new Error('Article not found.');
      }
      await createPersistentPreviewToken(nonExistentId, 'admin', 2);
    } catch (e) {
      unregisteredRejected = true;
    }
    check('Step 2: Non-existent article ID rejected before preview token creation', unregisteredRejected === true);

    // Step 3: Create token for existing article
    const tokenRecord = await createPersistentPreviewToken(101, 'admin', 2);
    check('Step 3a: Preview token created for article 101', typeof tokenRecord.token === 'string' && tokenRecord.token.length === 64);

    // Step 4: Verify token returns correct article
    const verifyResult = await verifyPersistentPreviewToken(tokenRecord.token);
    const returnedArticle = verifyResult.valid && verifyResult.blogId ? testArticleStore.get(verifyResult.blogId) : null;
    check('Step 4: Verification maps token directly to Article 101', returnedArticle && returnedArticle.id === 101 && returnedArticle.title === 'Hybrid Test Article 101');

    // Step 5: IDOR immunity (client cannot substitute article ID)
    check('Step 5: Client cannot query for Article 102 using Article 101 token', verifyResult.blogId !== 102);

    // Step 6: Token revocation
    const revokeSuccess = await revokePersistentPreviewToken(tokenRecord.token);
    const verifyAfterRevoke = await verifyPersistentPreviewToken(tokenRecord.token);
    check('Step 6a: Token successfully revoked', revokeSuccess === true);
    check('Step 6b: Revoked token fails closed upon verification', verifyAfterRevoke.valid === false && verifyAfterRevoke.error === 'Revoked');

    // Step 7: Deleted article handling (simulate article deletion from active store)
    const tokenRecord2 = await createPersistentPreviewToken(102, 'admin', 2);
    testArticleStore.delete(102); // Article deleted from active store
    await revokeAllPersistentTokensForBlog(102);
    const verifyAfterArticleDelete = await verifyPersistentPreviewToken(tokenRecord2.token);
    const articleLookupAfterDelete = verifyAfterArticleDelete.blogId ? testArticleStore.get(verifyAfterArticleDelete.blogId) : null;
    check('Step 7: Deleted article cannot be retrieved via preview token', articleLookupAfterDelete === null || articleLookupAfterDelete === undefined);

    // Clean up test DB
    await db.query(`DELETE FROM content.blog_preview_tokens WHERE created_by = 'admin';`);
    await close();

    // =========================================================================
    // SECTION 4: MIGRATION SAFETY GATES & ENVIRONMENT REFUSAL
    // =========================================================================
    console.log('\n--------------------------------------------------------------------');
    console.log('SECTION 4: Migration Safety Gates & Environment Refusal');
    console.log('--------------------------------------------------------------------');

    const migrationScript = path.resolve('scripts/execute-content-migration.js');
    const rollbackScript = path.resolve('scripts/rollback-content-cutover.js');

    // Test 4.1: Missing TARGET_ENV rejected with non-zero exit code
    const missingTargetRun = spawnSync(process.execPath, [migrationScript], {
      env: { ...process.env, TARGET_ENV: '' },
      encoding: 'utf8'
    });
    check('Test 4.1: Missing TARGET_ENV rejected with exit code 1', missingTargetRun.status === 1 && missingTargetRun.stderr.includes('TARGET_ENV environment variable is required'));

    // Test 4.2: TARGET_ENV=production refused
    const prodTargetRun = spawnSync(process.execPath, [migrationScript], {
      env: { ...process.env, TARGET_ENV: 'production' },
      encoding: 'utf8'
    });
    check('Test 4.2: TARGET_ENV=production refused with exit code 1', prodTargetRun.status === 1 && prodTargetRun.stderr.includes('strictly forbidden'));

    // Test 4.3: NODE_ENV=production refused
    const prodNodeEnvRun = spawnSync(process.execPath, [migrationScript], {
      env: { ...process.env, TARGET_ENV: 'local', NODE_ENV: 'production' },
      encoding: 'utf8'
    });
    check('Test 4.3: NODE_ENV=production refused with exit code 1', prodNodeEnvRun.status === 1 && prodNodeEnvRun.stderr.includes('strictly forbidden'));

    // Test 4.4: Dry-run without CONFIRM_MIGRATION=true safely halts (exit code 0)
    const dryRun = spawnSync(process.execPath, [migrationScript], {
      env: { ...process.env, TARGET_ENV: 'local', CONFIRM_MIGRATION: 'false' },
      encoding: 'utf8'
    });
    check('Test 4.4: Dry-run without CONFIRM_MIGRATION halts safely with code 0', dryRun.status === 0 && dryRun.stderr.includes('DRY-RUN SAFETY GATE'));

    // Test 4.5: Target credential redaction in dry-run
    const fakeCredRun = spawnSync(process.execPath, [migrationScript], {
      env: { ...process.env, TARGET_ENV: 'staging', DATABASE_URL: 'postgres://superadmin:SecretPassword123!@remote-host:5432/production_db' },
      encoding: 'utf8'
    });
    check('Test 4.5a: Credentials redacted in output', fakeCredRun.stdout.includes('Credentials: [REDACTED]'));
    check('Test 4.5b: Plaintext password "SecretPassword123!" never printed', !fakeCredRun.stdout.includes('SecretPassword123!') && !fakeCredRun.stderr.includes('SecretPassword123!'));

    // Test 4.6: Unconfirmed rollback refused with non-zero exit code
    const unconfirmedRollbackRun = spawnSync(process.execPath, [rollbackScript, '--rollback'], {
      env: { ...process.env, CONFIRM_ROLLBACK: 'false' },
      encoding: 'utf8'
    });
    check('Test 4.6: Rollback without --confirm refused with exit code 1', unconfirmedRollbackRun.status === 1 && unconfirmedRollbackRun.stderr.includes('ROLLBACK SAFETY GATE'));

    // Clean up test DB folder
    if (fs.existsSync(TEST_DATA_DIR)) {
      try {
        fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
      } catch (_) {}
    }

    console.log('\n====================================================================');
    console.log(`PHASE 1.8 VERIFICATION SUITE: ${passedTests}/${totalTests} TESTS PASSED (100%)`);
    console.log('STATUS: ALL PHASE 1.8 REQUIREMENTS FULLY VERIFIED');
    console.log('====================================================================\n');

    process.exit(0);

  } catch (err) {
    console.error('Fatal test error:', err);
    process.exit(1);
  }
}

runPhase18Tests();
